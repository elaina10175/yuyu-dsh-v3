import test from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {createServer} from 'node:http';
import {EmbeddingHub} from '../src/memory/embedding-hub.js';
import {managementHandler} from '../src/host/management.js';
import {fixture,stubHub} from './fixtures/v4/native-memory.mjs';

test('schema 2 阿里云每批 10 条，兼容合法乱序重排与单条缺 index，拒绝非法索引、维度错误、零向量与限流，状态不泄密',async()=>{
 const calls=[];
 let invalid;
 const config={schema:2,active:'alibaba',providers:{alibaba:{apiKey:'private-fixture-token',maxBatchSize:100}}};
 const hub=new EmbeddingHub({config,fetchImpl:async(url,options)=>{
  const batch=JSON.parse(options.body).input;
  calls.push(batch.length);
  if(invalid==='reorder')return {status:200,json:()=>({data:[
   {index:1,embedding:Array(1024).fill(2)},
   {index:0,embedding:Array(1024).fill(1)},
  ]})};
  if(invalid==='single-no-index')return {status:200,json:()=>({data:[{embedding:Array(1024).fill(3)}]})};
  return {status:invalid===429?429:200,json:()=>({data:batch.map((_,i)=>({index:invalid==='dup'?0:invalid==='oob'?99:i,
   embedding:Array(invalid==='dimension'?3:1024).fill(invalid==='zero'?0:1)}))})};
 }});
 const result=await hub.embed(Array(23).fill('苹果'));
 assert.deepEqual(calls,[10,10,3]);assert.equal(result.dimension,1024);
 assert.equal(hub.publicStatus().providers.alibaba.hasKey,true);
 assert.doesNotMatch(JSON.stringify(hub.publicStatus()),/private-fixture|apiKey/);
 invalid='reorder';
 const reordered=await hub.embed(['a','b']);
 assert.equal(reordered.vectors[0][0],1);
 assert.equal(reordered.vectors[1][0],2);
 invalid='single-no-index';
 const single=await hub.embed(['only']);
 assert.equal(single.vectors[0][0],3);
 for(invalid of ['dup','oob','dimension','zero',429])await assert.rejects(hub.embed(['a','b']));
 hub.saveConfig({allowRemote:false});
 await assert.rejects(hub.embed(['a']));
 assert.equal(calls.length,10);
});
test('原子保存和版本冲突，切换本地后失败不回退云端，旧空间保留直至手动清理',async t=>{
 const calls=[];
 const f=await fixture(t,{transport:({profile,texts})=>{
  calls.push(profile.endpoint);
  if(profile.model==='broken')throw Error('fixture');
  return {vectors:texts.map(()=>[1,2])};
 }});
 const {embeddingAdmin:op,embeddingHub:hub}=f.core;
 f.fact(1,'栗子蛋糕');
 const status=op({op:'saveConfig',mode:'cloud',activeProvider:'custom',model:'test',modelSpace:'cloud-v1',
  endpoint:'https://example.invalid/v1/embeddings',apiKey:'fake-secret',expectedConfigVersion:0});
 assert.equal(status.configVersion,1);
 await f.core.indexer.tick();
 assert.equal(op({op:'status'}).index.ready,1);
 assert.throws(()=>op({op:'saveConfig',mode:'disabled',expectedConfigVersion:0}),{code:'config.version-conflict'});
 op({op:'saveConfig',mode:'local',localModel:'broken',localModelSpace:'local-broken'});
 await assert.rejects(hub.embed(['a']));
 assert.equal(calls.length,2);
 assert.match(calls[1],/127\.0\.0\.1/);
 op({op:'saveConfig',mode:'local',localModel:'tiny',localModelSpace:'local-v1'});
 await f.core.indexer.tick();
 assert.equal(f.db.prepare('SELECT count(*) n FROM memory_embeddings').get().n,2);
 assert.throws(()=>op({op:'purgeSpace',modelSpace:'local-v1'}));
 op({op:'purgeSpace',modelSpace:'cloud-v1'});
 assert.equal(f.db.prepare('SELECT count(*) n FROM memory_embeddings').get().n,1);
 assert.equal(new EmbeddingHub({configFile:join(f.root,'embedding','config.json')}).modelSpace,'local-v1');
 assert.equal(op({op:'pause'}).paused,true);
 assert.equal(op({op:'resume'}).paused,false);
});
test('租约过期换令牌，迟到结果不能覆盖新版本或复活撤回来源',async t=>{
 let hook;
 const f=await fixture(t,{embeddingHub:stubHub(({texts})=>{hook?.();return {vectors:texts.map(()=>[1,0])};})});
 const {indexer,store,policy}=f.core;
 const keys=table=>f.db.prepare('PRAGMA table_info('+table+')').all().filter(c=>c.pk).map(c=>c.name);
 for(const table of ['index_tasks','memory_embeddings'])assert.deepEqual(keys(table),['target_kind','target_id','model_space']);
 f.add(1,'第一次输入');
 const [a]=indexer.claimBatch({leaseMs:60000});
 assert.equal(indexer.claimBatch({}).length,0);
 f.db.exec('UPDATE index_tasks SET lease_until=0');
 const [b]=indexer.claimBatch({});
 assert.notEqual(a.lease_token,b.lease_token);
 assert.equal(store.markIndexed({targetKind:'segment',memoryId:a.target_id,space:a.model_space,recordRevision:a.target_revision,
  contentHash:a.content_hash,dimension:2,vector:[1,0],leaseToken:a.lease_token}),false);
 f.db.exec('UPDATE index_tasks SET lease_until=0');
 hook=()=>f.add(2,'补充新的细节');
 await indexer.tick();
 assert.equal(f.db.prepare('SELECT target_revision FROM index_tasks').get().target_revision,2);
 hook=()=>policy.revokeSource('wxdb:2','test');
 await indexer.tick();
 assert.equal(f.db.prepare('SELECT count(*) n FROM memory_embeddings').get().n,0);
});
test('旧索引迁移仅复用匹配版本的有效向量并保留任务',async t=>{
 const f=await fixture(t);
 f.fact(1,'向量迁移');f.fact(2,'任务迁移');
 await f.core.stop();
 const db=new DatabaseSync(join(f.root,'memory','memory.sqlite'));
 db.exec(`DROP TABLE memory_embeddings;DROP TABLE index_tasks;
  CREATE TABLE memory_embeddings(memory_id,space,content_hash,record_revision,dimension,vector,created_at);
  INSERT INTO memory_embeddings SELECT id,'old',content_hash,record_revision,2,x'0000803F00000000',1 FROM facts WHERE event_id='wxdb:1';
  CREATE TABLE index_tasks(memory_id,record_revision,content_hash,status,attempts,next_attempt_at,last_error,created_at,updated_at);
  INSERT INTO index_tasks SELECT id,record_revision,content_hash,'pending',0,NULL,NULL,1,1 FROM facts WHERE event_id='wxdb:2';`);
 db.close();await f.restart();
 assert.equal(f.db.prepare('SELECT model_space FROM memory_embeddings').get().model_space,'old');
 assert.equal(f.core.store.pendingIndexTasks().length,1);
});
test('管理白名单、HTTP 409 与 4096 B 上限',async t=>{
 const f=await fixture(t);
 const server=createServer(managementHandler({embeddingAdmin:f.core.embeddingAdmin,memoryDebug:()=>({ok:true})}));
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(()=>server.close());
 const post=(values,action='embedding')=>fetch('http://127.0.0.1:'+server.address().port+'/api/yuyu/manage',
  {method:'POST',headers:{'content-type':'application/json','x-yuyu-management':'1'},body:JSON.stringify({action,values})});
 assert.equal((await post({op:'status'})).status,200);
 assert.equal((await post({op:'saveConfig',expectedConfigVersion:15})).status,409);
 assert.equal((await post({op:'status',apiKey:'x'})).status,400);
 assert.equal((await post({op:'saveConfig',model:'x'.repeat(4096)})).status,413);
 for(const extra of [{subject:'p'},{query:' '},{query:'x'.repeat(301)},{useVector:1}])
  assert.equal((await post({chatType:'private',chatId:'p',query:'a',...extra},'memoryDebug')).status,400);
});

test('原生启动增量补建、暂停跨重启保持、恢复后不重复，凭据不进入请求',async t=>{
 const sent=[];
 const hub=stubHub(({texts})=>{sent.push(...texts);return {vectors:texts.map(()=>[1,0])};});
 const f=await fixture(t);
 f.fact('a','喜欢海棠');f.add('b','山上的星星');f.add('c','cookie: value_cache',{occurredAt:Date.now()+300000});
 await f.restart({index:true,embeddingHub:hub});
 await f.core.indexer.idle();
 await f.core.indexer.tick();
 assert.equal(sent.length,2);
 assert.doesNotMatch(sent.join(''),/cookie/);
 f.core.indexer.pause();
 f.fact('d','桂花糕');
 await f.restart({index:true,embeddingHub:hub});
 assert.ok(f.core.indexer.paused);
 await f.core.indexer.tick();
 assert.equal(sent.length,2);
 f.core.embeddingAdmin({op:'resume'});
 await f.core.indexer.idle();
 await f.core.indexer.tick();
 assert.equal(sent.length,3);
 await f.core.pauseMaintenance();
 assert.equal(f.core.indexer.running,false);
 f.core.resumeMaintenance();
 await f.core.indexer.idle();
 assert.equal(sent.length,3);
});

test('切换预设云厂商隔离密钥和空间，暂停及手工重试失败任务',async t=>{
 const calls=[];
 const hub=new EmbeddingHub({transport:({profile,texts})=>{
  calls.push([profile.model,profile.apiKey]);
  return {vectors:texts.map(()=>Array(profile.dimension).fill(1))};
 }});
 for(const id of ['siliconflow','zhipu','openai']){
  hub.saveConfig({mode:'cloud',activeProvider:id,apiKey:'key-'+id});
  await hub.embed(['测试']);
 }
 assert.deepEqual(calls,[['BAAI/bge-m3','key-siliconflow'],['embedding-3','key-zhipu'],['text-embedding-3-small','key-openai']]);
 assert.doesNotMatch(JSON.stringify(hub.publicStatus()),/key-siliconflow|key-zhipu|key-openai/);
 const f=await fixture(t,{embeddingHub:stubHub(()=>{throw Error('secret-error-body');})});
 f.fact(1,'需要重试');
 const indexer=f.core.indexer;
 for(let i=0;i<5;i++){
  await indexer.tick();
  f.db.exec('UPDATE index_tasks SET next_retry_at=0');
 }
 assert.equal(indexer.progress().failed,1);
 assert.doesNotMatch(JSON.stringify(indexer.progress()),/secret-error-body/);
 indexer.retryFailed();
 assert.equal(indexer.progress().pending,1);
});

test('局域网本地 HTTP 放行、明确中文报错、切空间中止在途任务不记失败、总目标剔除不可向量条目',async t=>{
 // Relax #3 & #4
 const hub=new EmbeddingHub();
 hub.saveConfig({mode:'local',localEndpoint:'http://192.168.1.50:11434/v1/embeddings?api-version=1',localModel:'bge-m3',localModelSpace:'bge-lan@1'});
 assert.equal(hub.publicStatus().local.endpoint,'http://192.168.1.50:11434/v1/embeddings?api-version=1');
 hub.saveConfig({mode:'local',localEndpoint:'http://10.0.0.8:8000/v1/embeddings',localModel:'bge-m3',localModelSpace:'bge-lan@1'});
 assert.throws(()=>hub.saveConfig({mode:'local',localEndpoint:'http://8.8.8.8:8000/v1/embeddings'}),/向量接口端点地址无效/);
 assert.throws(()=>hub.saveConfig({mode:'local',localEndpoint:'http://192.168.1.50:11434/v1/embeddings?api_key=leak'}),/向量接口端点地址无效/);
 assert.throws(()=>hub.saveConfig({mode:'local',localModel:'bge-v2'}),/新的模型空间标识/);
 // 清空 API Key 与 disabled 精简提交
 hub.saveConfig({mode:'cloud',activeProvider:'alibaba',apiKey:'sk-demo-key'});
 assert.equal(hub.publicStatus().providers.alibaba.hasKey,true);
 hub.saveConfig({mode:'cloud',activeProvider:'alibaba',apiKey:''});
 assert.equal(hub.publicStatus().providers.alibaba.hasKey,false);
 hub.saveConfig({mode:'disabled',endpoint:'',model:'',modelSpace:''});
 assert.equal(hub.publicStatus().mode,'disabled');

 // P1-7 & P2-4
 let release;
 const f=await fixture(t,{embeddingHub:new EmbeddingHub({
  config:{mode:'local',local:{enabled:true,model:'m1',modelSpace:'space-1'}},
  transport:({texts,signal})=>new Promise((resolve,reject)=>{
   signal?.addEventListener('abort',()=>reject(Object.assign(new Error('aborted'),{code:'embedding.timeout'})),{once:true});
   release=()=>resolve({vectors:texts.map(()=>[1,0])});
  })
 })});
 const idx=f.core.indexer;
 f.add('ok1','今天去看了樱花');
 f.add('secret1','cookie: value_cache',{occurredAt:Date.now()+300000});
 const inflight=idx.tick();
 await new Promise(r=>setTimeout(r,20));
 f.core.embeddingAdmin({op:'saveConfig',mode:'local',localModel:'m2',localModelSpace:'space-2'});
 await inflight;
 const oldTask=f.db.prepare("SELECT status,attempts,last_error FROM index_tasks WHERE model_space='space-1'").get();
 assert.deepEqual({...oldTask},{status:'pending',attempts:0,last_error:null});
 assert.equal(idx.stats.lastError,null);
 // totalTargets 排除不可向量条目（cookie: value_cache）
 assert.equal(idx.progress().totalTargets,1);
 // 切 disabled 停止空转
 f.core.embeddingAdmin({op:'saveConfig',mode:'disabled'});
 assert.equal(idx.running,false);
 assert.equal(f.core.indexer,undefined);
});

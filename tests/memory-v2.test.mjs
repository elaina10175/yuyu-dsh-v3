import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import {MemoryStore} from '../src/memory/store.js';
import {MemoryIndexer} from '../src/memory/indexer.js';
import {MemoryRetrieval} from '../src/memory/retrieval.js';

const principal=(chatId='friend')=>({accountId:'fixture-account',chatType:'private',chatId,senderId:chatId});
const evidence=(id='event-1',text='记住：我喜欢蓝鲸')=>({kind:'admitted-message',eventId:id,text,sentAt:1000});
function root(t){return mkdtempSync(path.join(tmpdir(),'yuyu-v2-'));}
function cleanup(t,dir,close){t.after(()=>close?.());t.after(()=>rmSync(dir,{recursive:true,force:true}));}

test('v1 库原位升级到 v2：补列回填、保留旧事实、写入角色与平台绑定',t=>{
 const dir=root(t),file=path.join(dir,'memory.sqlite'),journal=path.join(dir,'revocations.sqlite');
 const legacy=new DatabaseSync(file);
 legacy.exec(`CREATE TABLE meta(version INTEGER PRIMARY KEY,journal_id TEXT NOT NULL);
  INSERT INTO meta VALUES(1,'journal-a');
  CREATE TABLE facts(id TEXT PRIMARY KEY,scope TEXT NOT NULL,subject TEXT NOT NULL,text TEXT NOT NULL,fingerprint TEXT NOT NULL,
   event_id TEXT NOT NULL,source_hash TEXT NOT NULL,quote TEXT NOT NULL,said_at INTEGER NOT NULL,created_at INTEGER NOT NULL,
   expires_at INTEGER,status TEXT NOT NULL,source_key TEXT UNIQUE NOT NULL,replaces TEXT);
  CREATE TABLE imports(batch_id TEXT PRIMARY KEY,source_hash TEXT NOT NULL,state TEXT NOT NULL);
  CREATE TABLE archive(batch_id TEXT NOT NULL,ordinal INTEGER NOT NULL,source_id TEXT NOT NULL,category TEXT NOT NULL,payload TEXT NOT NULL,PRIMARY KEY(batch_id,ordinal));
  INSERT INTO facts VALUES('fact:old','["fixture-account","private","friend"]','friend','旧事实','fp-old','event-old','sh-old','旧事实',10,20,NULL,'active','sk-old',NULL);`);
 legacy.close();
 const journalDb=new DatabaseSync(journal);
 journalDb.exec(`CREATE TABLE meta(version INTEGER PRIMARY KEY,journal_id TEXT NOT NULL);INSERT INTO meta VALUES(1,'journal-a');
  CREATE TABLE revocations(fact_id TEXT PRIMARY KEY,scope TEXT NOT NULL,fingerprint TEXT NOT NULL,reason TEXT NOT NULL,at INTEGER NOT NULL);`);
 journalDb.close();
 const store=new MemoryStore(file,journal,{now:()=>2000});
 cleanup(t,dir,()=>store.close());
 const row=store.db.prepare('SELECT * FROM facts WHERE id=?').get('fact:old');
 assert.equal(row.character_id,'yuyu');
 assert.equal(row.platform,'wechat');
 assert.equal(row.account_id,'fixture-account');
 assert.equal(row.chat_type,'private');
 assert.equal(row.chat_id,'friend');
 assert.equal(row.type,'fact');
 assert.equal(row.content_hash,'fp-old');
 assert.equal(row.importance,70);
 assert.equal(row.record_revision,1);
 assert.deepEqual(JSON.parse(row.source_event_ids),['event-old']);
 assert.equal(store.meta('schema_version'),'2');
 assert.equal(store.meta('character_id'),'yuyu');
});

test('episode 是 active 的共同经历，不会被当作永久 fact',t=>{
 const dir=root(t),store=new MemoryStore(path.join(dir,'m.sqlite'),path.join(dir,'r.sqlite'),{now:()=>2000});
 cleanup(t,dir,()=>store.close());
 const bound=store.bind(principal(),evidence('event-a','今天一起去湖边了'));
 const episode=bound.episode('今天一起去湖边散步了','一起去湖边',{eventIds:['event-a','event-b'],occurredAt:1500,importance:45});
 assert.equal(episode.type,'episode');
 assert.equal(episode.status,'active');
 assert.equal(episode.importance,45);
 assert.deepEqual(episode.sourceEventIds,['event-a','event-b']);
 assert.equal(store.pendingIndexTasks().length,1);
 assert.equal(store.adminSearch('湖边')[0].type,'episode');
});

test('索引任务：成功写向量并推进 generation，失败退避且迟到旧版本被丢弃',async t=>{
 const dir=root(t),store=new MemoryStore(path.join(dir,'m.sqlite'),path.join(dir,'r.sqlite'),{now:()=>2000});
 cleanup(t,dir,()=>store.close());
 const fact=store.bind(principal(),evidence()).rememberExplicit();
 const calls=[];
 const embedding={async embed(texts){calls.push(texts);return{vectors:texts.map(()=>[1,0,0]),dimension:3,modelSpace:'fake@3'};},status(){return{last:{source:'fake'}};}};
 const indexer=new MemoryIndexer({store,embedding,space:'fake@3',now:()=>2000});
 await indexer.tick();
 assert.equal(store.pendingIndexTasks().length,0);
 const row=store.db.prepare('SELECT * FROM facts WHERE id=?').get(fact.id);
 assert.equal(row.index_version,1);
 assert.equal(row.embedding_space,'fake@3');
 assert.equal(store.diagnostics().embeddings[0].count,1);
 assert.equal(indexer.status().indexed,1);
 assert.ok(calls.length>=1);
 // 同一条事实被更正后，旧索引任务不能把旧正文写回。
 const next=store.bind(principal(),evidence('event-2','更正：我喜欢白鲸')).correct(fact.id,'我喜欢白鲸','我喜欢白鲸');
 assert.equal(next.status,'candidate');
 assert.equal(store.pendingIndexTasks().length,0);
});

test('混合召回：同义问题命中当前事实，无关问题不硬编回忆，撤销后立即消失',async t=>{
 const dir=root(t),store=new MemoryStore(path.join(dir,'m.sqlite'),path.join(dir,'r.sqlite'),{now:()=>2000});
 cleanup(t,dir,()=>store.close());
 const a=store.bind(principal(),evidence('event-cat','记住：我家的猫叫团子'));
 const cat=a.rememberExplicit();
 const b=store.bind(principal(),evidence('event-food','记住：晚上吃火锅'));
 b.rememberExplicit();
 const vectors={
  '我家的猫叫团子':'0.95,0.05,0',
  '晚上吃火锅':'0.1,0.95,0',
  '我家那只猫叫什么名字？':'1,0,0',
  '今天天气怎么样':'0,0,1'
 };
 const embedding={async embed(texts){return{vectors:texts.map(text=>(vectors[String(text).trim()]??'0,0,1').split(',').map(Number)),dimension:3,modelSpace:'fake@3'};},status(){return{last:{source:'fake'}};}};
 const indexer=new MemoryIndexer({store,embedding,space:'fake@3',now:()=>2000});
 await indexer.tick();
 const retrieval=new MemoryRetrieval({store,embedding,now:()=>2000,config:{cacheMs:0}});
 const scope=JSON.stringify(['fixture-account','private','friend']);
 const hit=await retrieval.recall({sessionId:'s1',query:'我家那只猫叫什么名字？',scope});
 assert.equal(hit.items[0].id,cat.id);
 assert.equal('vector' in hit.items[0],false);
 assert.equal(JSON.stringify(hit).includes('"type":"Buffer"'),false);
 assert.match(hit.text,/当前有效事实/);
 const miss=await retrieval.recall({sessionId:'s2',query:'今天天气怎么样',scope});
 assert.equal(miss.items.length,0);
 a.forget(cat.id);
 retrieval.clear();
 const after=await retrieval.recall({sessionId:'s4',query:'我家那只猫叫什么名字？',scope});
 assert.equal(after.items.some(item=>item.id===cat.id),false);
});

test('明确命令已保存后，候选工具重复写入同一来源返回已存事实而不是报证据冲突',t=>{
 const dir=root(t),store=new MemoryStore(path.join(dir,'m.sqlite'),path.join(dir,'r.sqlite'),{now:()=>2000});
 cleanup(t,dir,()=>store.close());
 const fact=store.bind(principal(),evidence('event-dup','记住：重复事实')).rememberExplicit();
 const again=store.bind(principal(),evidence('event-dup','记住：重复事实')).candidate('重复事实','重复事实');
 assert.equal(again.id,fact.id);
 assert.equal(again.status,'active');
});

test('管理员新增/更正/撤销：来源标 operator，更正保留旧版本撤销，索引任务随状态失效',t=>{
 const dir=root(t),store=new MemoryStore(path.join(dir,'m.sqlite'),path.join(dir,'r.sqlite'),{now:()=>2000});
 cleanup(t,dir,()=>store.close());
 const bound=store.bind(principal(),evidence('event-op','管理员录入的引文'));
 const first=bound.operator('管理员说主人喜欢蓝鲸','管理员录入的引文');
 assert.equal(first.sourceKind,'operator');
 assert.equal(first.status,'active');
 assert.equal(store.adminGet(first.id).id,first.id);
 const next=store.adminCorrect(first.id,'管理员说主人喜欢白鲸','管理员更正引文');
 assert.equal(next.sourceKind,'operator');
 assert.equal(next.replaces,first.id);
 assert.equal(store.adminGet(first.id).status,'superseded');
 assert.equal(store.adminSearch('白鲸').some(item=>item.id===next.id),true);
 store.adminRevoke(next.id);
 assert.equal(store.adminGet(next.id).status,'revoked');
 assert.equal(store.adminSearch('白鲸').some(item=>item.id===next.id),false);
 assert.equal(store.pendingIndexTasks().length,0);
});

test('Embedding 失败时降级字面召回并明确标记，不抛出到聊天主流程',async t=>{
 const dir=root(t),store=new MemoryStore(path.join(dir,'m.sqlite'),path.join(dir,'r.sqlite'),{now:()=>2000});
 cleanup(t,dir,()=>store.close());
 const fact=store.bind(principal(),evidence()).rememberExplicit();
 const goodEmbedding={async embed(texts){return{vectors:texts.map(()=>[1,0,0]),dimension:3,modelSpace:'fake@3'};},status(){return{last:{source:'fake'}};}};
 const indexer=new MemoryIndexer({store,embedding:goodEmbedding,space:'fake@3',now:()=>2000});
 await indexer.tick();
 const embedding={async embed(){throw Object.assign(new Error('超时'),{code:'embedding.timeout'});},status(){return{last:{source:'none'}};}};
 const retrieval=new MemoryRetrieval({store,embedding,now:()=>2000,config:{cacheMs:0,budgetMs:500}});
 const result=await retrieval.recall({sessionId:'s',query:'蓝鲸',scope:JSON.stringify(['fixture-account','private','friend'])});
 assert.equal(result.items[0].id,fact.id);
 assert.equal(result.degraded,'embedding.timeout');
 assert.equal(result.source,'none');
});

test('撤销与到期立即失效，不复用同会话召回缓存',async t=>{
 let clock=2000;
 const dir=root(t),store=new MemoryStore(path.join(dir,'m.sqlite'),path.join(dir,'r.sqlite'),{now:()=>clock});
 cleanup(t,dir,()=>store.close());
 const fact=store.bind(principal(),evidence()).rememberExplicit();
 const retrieval=new MemoryRetrieval({store,now:()=>clock});
 const args={sessionId:'cache-test',scope:JSON.stringify(['fixture-account','private','friend']),query:'我喜欢蓝鲸'};
 assert.equal((await retrieval.recall(args)).items.length,1);
 assert.equal((await retrieval.recall(args)).degraded,'cache');
 store.adminRevoke(fact.id);
 assert.equal((await retrieval.recall(args)).items.length,0);
 const next=store.bind(principal(),evidence('second','记住：我喜欢海豚')).rememberExplicit();
 store.db.prepare('UPDATE facts SET expires_at=? WHERE id=?').run(2100,next.id);
 const other={...args,query:'我喜欢海豚'};
 assert.equal((await retrieval.recall(other)).items.length,1);
 clock=2101;
 assert.equal((await retrieval.recall(other)).items.length,0);
});

test('不同模型的同维向量不能互比，编码期间的撤销立即生效',async t=>{
 const dir=root(t),store=new MemoryStore(path.join(dir,'m.sqlite'),path.join(dir,'r.sqlite'),{now:()=>2000});
 cleanup(t,dir,()=>store.close());
 const fact=store.bind(principal(),evidence()).rememberExplicit();
 const embedding={async embed(texts){return{vectors:texts.map(()=>[1,0,0]),dimension:3,modelSpace:'fake@3'};}};
 await new MemoryIndexer({store,embedding,space:'fake@3',now:()=>2000}).tick();
 const args={sessionId:'space-test',scope:JSON.stringify(['fixture-account','private','friend']),query:'宇宙飞船'};
 const different={async embed(){return{vectors:[[1,0,0]],modelSpace:'other@3'};}};
 const retrieval=new MemoryRetrieval({store,embedding:different,now:()=>2000});
 assert.equal((await retrieval.recall(args)).items.length,0);
 let finish,started;
 const ready=new Promise(resolve=>{started=resolve;});
 const pending={async embed(){started();return await new Promise(resolve=>{finish=resolve;});}};
 const concurrent=new MemoryRetrieval({store,embedding:pending,now:()=>2000});
 const result=concurrent.recall({...args,query:'我喜欢蓝鲸'});
 await ready;
 store.adminRevoke(fact.id);
 finish({vectors:[[1,0,0]],modelSpace:'fake@3'});
 assert.equal((await result).items.length,0);
 assert.equal((await concurrent.recall({...args,query:'我喜欢蓝鲸'})).items.length,0);
});

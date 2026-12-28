import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer,request} from 'node:http';
import {mkdirSync,readdirSync,mkdtempSync,rmSync,readFileSync,writeFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {managementHandler,assetHandler,PANEL_ASSETS,apply as applyManagement} from '../src/host/management.js';
import {backupPausedRuntime} from '../src/host/local-backup.js';
async function httpFixture(t){
 const calls=[],service={managementSnapshot:()=>({state:'ready',peers:[{name:'fixture',chatType:'private'}]}),async listModels(){calls.push({action:'models'});return{available:true,defaultRoute:{provider:'p1',model:'m1'},providers:[{id:'p1',name:'Provider 1',models:[{id:'m1',name:'Model 1'}]}]};},async setRunning(value){calls.push(value);},searchMemory:query=>[{text:query}],async backupLocal(){return{saved:true};},async configure(values){calls.push(values);return{state:'ready',restarted:true};},async resetChat(chatType,chatId){calls.push({chatType,chatId});return{chatType,chatId,unbound:1,archived:1};},async setChatModel(chatType,chatId,selection){calls.push({action:'chatModel',chatType,chatId,selection});return{ok:true,chatType,chatId,defaultModel:selection,modelSelection:selection,appliedToSession:true,pendingSession:false};}};
 const server=createServer(managementHandler(service));await new Promise(r=>server.listen(0,'127.0.0.1',r));
 t.after(()=>new Promise(r=>{server.closeAllConnections();server.close(r);}));
 const url='http://127.0.0.1:'+server.address().port;
 const post=(body,headers={})=>fetch(url+'/api/yuyu/manage',{method:'POST',headers:{'content-type':'application/json','x-yuyu-management':'1',...headers},body:JSON.stringify(body)});
 return{post,calls,url,service};
}
test('配置接口兼容两种版本位置，拒绝非整数并透传版本冲突',async context=>{
 const {post,service}=await httpFixture(context);
 service.configure=async values=>{
  assert.equal(values.expectedConfigVersion,1);
  throw Object.assign(new Error('配置已由其他操作更新，请刷新后再保存'),{code:'config.version-conflict'});
 };
 for(const body of [{values:{mediaEnabled:false},expectedConfigVersion:1},{values:{mediaEnabled:false,expectedConfigVersion:1}}]){
  const response=await post({action:'configure',...body});
  assert.equal(response.status,409);
  assert.equal((await response.json()).code,'config.version-conflict');
 }
 assert.equal((await post({action:'configure',values:{expectedConfigVersion:'1'}})).status,400);
});
test('管理入口拒绝跨站、自定义 Host、缺失标记及模型传入的范围参数',async t=>{
 const {post,calls,url}=await httpFixture(t);
 for(const headers of [{origin:'https://evil.example'},{'x-yuyu-management':'0'}])assert.equal((await post({action:'pause'},headers)).status,403);
 const wrongHost=await new Promise((resolve,reject)=>{const req=request(url+'/api/yuyu/manage',{method:'POST',headers:{host:'evil.example','content-type':'application/json','x-yuyu-management':'1'}},res=>{res.resume();res.on('end',()=>resolve(res.statusCode));});req.on('error',reject);req.end(JSON.stringify({action:'pause'}));});assert.equal(wrongHost,403);
 assert.equal((await post({action:'search',query:'资料',chatId:'other'})).status,400);assert.deepEqual(calls,[]);
});
test('管理入口只提供固定状态、启停和当前范围检索，不接受任意方法',async t=>{
 const {post,calls,url}=await httpFixture(t);assert.equal((await fetch(url)).status,403);
 assert.equal((await(await post({action:'status'})).json()).state,'ready');
 await post({action:'pause'});await post({action:'resume'});assert.deepEqual(calls,[false,true]);
 assert.deepEqual((await(await post({action:'search',query:'蓝鲸'})).json()).items,[{text:'蓝鲸'}]);
 assert.equal((await post({action:'search',query:'蓝鲸',values:{scopeMode:'all'}})).status,200);
 assert.equal((await post({action:'search',query:'蓝鲸',values:{scopeMode:'invalid'}})).status,400);
 assert.equal((await post({action:'search',query:'蓝鲸',values:{chatId:'other'}})).status,400);
 assert.equal((await post({action:'arbitrary'})).status,400);assert.equal((await post({action:'backup'})).status,200);
 assert.equal((await post({action:'configure',values:{mediaEnabled:false}})).status,200);assert.deepEqual(calls.at(-1),{mediaEnabled:false});
});
test('管理请求体有界，超限不触发启停',async t=>{
 const {post,calls}=await httpFixture(t);assert.equal((await post({action:'pause',query:'x'.repeat(5000)})).status,413);assert.deepEqual(calls,[]);
});
test('面板能只重置一个聊天，缺参数或非法类型被拒绝',async t=>{
 const {post,calls}=await httpFixture(t);
 assert.equal((await post({action:'resetChat',values:{chatType:'group'}})).status,400);
 assert.equal((await post({action:'resetChat',values:{chatType:'all',chatId:'x'}})).status,400);
 assert.equal((await post({action:'resetChat'})).status,400);
 assert.deepEqual(calls,[]);
 const result=await post({action:'resetChat',values:{chatType:'group',chatId:'10000000002@chatroom'}});
 assert.equal(result.status,200);
 assert.deepEqual(await result.json(),{chatType:'group',chatId:'10000000002@chatroom',unbound:1,archived:1});
 assert.deepEqual(calls,[{chatType:'group',chatId:'10000000002@chatroom'}]);
});
test('管理端 HTTP：chatModel 参数校验严格并转发规范化默认模型',async t=>{
 const {post,calls}=await httpFixture(t);
 for(const values of [
  null,
  {},
  {chatType:'group',mode:'auto'},
  {chatType:'all',chatId:'x',mode:'auto'},
  {chatType:'private',chatId:'wxid_1',mode:'invalid'},
  {chatType:'private',chatId:'wxid_1',mode:'auto',provider:'google'},
  {chatType:'private',chatId:'wxid_1',mode:'auto',model:'gemini-3.8-flash'},
  {chatType:'private',chatId:'wxid_1',mode:'auto',reasoningEffort:'low'},
  {chatType:'private',chatId:'wxid_1',mode:'custom',provider:'',model:'m1'},
  {chatType:'private',chatId:'wxid_1',mode:'custom',provider:'google',model:'   '},
  {chatType:'private',chatId:'wxid_1',mode:'custom',provider:'google',model:'auto'},
  {chatType:'private',chatId:'wxid_1',mode:'custom',provider:'google',model:'gemini-3.8-flash',reasoningEffort:'bad effort!'},
  {chatType:'private',chatId:'wxid_1',mode:'custom',provider:'google',model:'gemini-3.8-flash',extra:true},
 ]){
  assert.equal((await post({action:'chatModel',values})).status,400,JSON.stringify(values));
 }
 assert.deepEqual(calls,[]);
 const r1=await post({action:'chatModel',values:{chatType:'private',chatId:' wxid_1 ',mode:'custom',provider:' google ',model:' gemini-3.8-flash ',reasoningEffort:'low'}});
 assert.equal(r1.status,200);
 const r2=await post({action:'chatModel',values:{chatType:'group',chatId:'123@chatroom',mode:'custom',provider:'deepseek',model:'deepseek-chat',reasoningEffort:''}});
 assert.equal(r2.status,200);
 const r3=await post({action:'chatModel',values:{chatType:'group',chatId:'123@chatroom',mode:'auto'}});
 assert.equal(r3.status,200);
 assert.deepEqual(calls,[
  {action:'chatModel',chatType:'private',chatId:'wxid_1',selection:{provider:'google',model:'gemini-3.8-flash',reasoningEffort:'low'}},
  {action:'chatModel',chatType:'group',chatId:'123@chatroom',selection:{provider:'deepseek',model:'deepseek-chat'}},
  {action:'chatModel',chatType:'group',chatId:'123@chatroom',selection:null},
 ]);
});
test('暂停后四库备份可读，保留撤销日志，损坏或缺失核心库不报成功',async t=>{
 const root=mkdtempSync(path.join(tmpdir(),'yuyu-admin-backup-'));
 try{
  for(const name of ['host.sqlite','transport.sqlite','memory.sqlite','revocations.sqlite']){const db=new DatabaseSync(path.join(root,name));db.exec('CREATE TABLE proof(value TEXT);INSERT INTO proof VALUES (\'fixture\')');db.close();}
  const result=await backupPausedRuntime(root,path.join(root,'snapshot'));assert.equal(result.saved,true);
  const manifest=JSON.parse(readFileSync(path.join(result.folder,'manifest.json'),'utf8'));assert.equal(manifest.files.length,4);
  const restored=new DatabaseSync(path.join(result.folder,'memory.sqlite'),{readOnly:true});assert.equal(restored.prepare('SELECT value FROM proof').get().value,'fixture');restored.close();
  rmSync(path.join(root,'transport.sqlite'));
  mkdirSync(path.join(root,'persona'));
  writeFileSync(path.join(root,'persona','voice.md'),'fixture');
  const local=await backupPausedRuntime(root,path.join(root,'local'),root,path.join(root,'persona'));
  assert.deepEqual(JSON.parse(readFileSync(path.join(local.folder,'manifest.json'))).files,['host.sqlite','memory.sqlite','revocations.sqlite','persona']);
  assert.equal(readFileSync(path.join(local.folder,'persona','voice.md'),'utf8'),'fixture');
  writeFileSync(path.join(root,'revocations.sqlite'),'corrupt');await assert.rejects(backupPausedRuntime(root,path.join(root,'bad')));
  assert.ok(!readdirSync(root).some(name=>name.startsWith('bad')));
  await assert.rejects(backupPausedRuntime(path.join(root,'missing'),path.join(root,'none')));
 }finally{rmSync(root,{recursive:true,force:true});}
});

test('日记管理入口支持写公私双本、强制重写与写作时机设置，并校验参数',async t=>{
 const calls=[];
 const service={
  managementSnapshot:()=>({state:'ready'}),
  async diaryAdmin(action,values){calls.push({action,values});return {date:values.date??'2026-11-25',action};},
 };
 const server=createServer(managementHandler(service));await new Promise(r=>server.listen(0,'127.0.0.1',r));
 t.after(()=>new Promise(r=>{server.closeAllConnections();server.close(r);}));
 const url='http://127.0.0.1:'+server.address().port;
 const post=body=>fetch(url+'/api/yuyu/manage',{method:'POST',headers:{'content-type':'application/json','x-yuyu-management':'1'},body:JSON.stringify(body)});
 assert.equal((await post({action:'diary',values:{op:'write',date:'2026-11-24',book:'invalid'}})).status,400);
 assert.equal((await post({action:'diary',values:{op:'write',date:'',book:'both'}})).status,400);
 assert.equal((await post({action:'diary',values:{op:'write',date:'2026-11-24',book:'private',force:'yes'}})).status,400);
 assert.deepEqual(calls,[]);
 const rBoth=await post({action:'diary',values:{op:'write',date:'2026-11-24',book:'both'}});
 assert.equal(rBoth.status,200);
 const rForce=await post({action:'diary',values:{op:'write',date:'2026-11-24',book:'public',force:true}});
 assert.equal(rForce.status,200);
 const rTime=await post({action:'diary',values:{op:'time',time:'23:05',mode:'same-day'}});
 assert.equal(rTime.status,200);
 assert.equal(calls.length,3);
 assert.equal(calls[0].values.book,'both');
 assert.equal(calls[1].values.force,true);
 assert.equal(calls[2].values.mode,'same-day');
 const model=values=>post({action:'diary',values:{op:'model',...values}});
 for(const fields of [{mode:'bad'},{mode:'auto',extra:true},{mode:'custom',provider:3,model:'m'},
   {mode:'custom',provider:'p',model:'x'.repeat(257)},{mode:'custom',provider:'p',model:' '}]){
   assert.equal((await model(fields)).status,400);
 }
 assert.equal(calls.length,3);
 assert.equal((await model({mode:'custom',provider:'google-free',model:'gemini'})).status,200);
 assert.equal(calls.at(-1).action,'model');
 assert.equal((await model({mode:'auto'})).status,200);
});

test('管理端 HTTP：models 返回 listModels 目录',async t=>{
 const{post,calls}=await httpFixture(t);
 const res=await post({action:'models'});
 assert.equal(res.status,200);
 const body=await res.json();
 assert.equal(body.available,true);
 assert.deepEqual(body.defaultRoute,{provider:'p1',model:'m1'});
 assert.equal(body.providers[0].models[0].id,'m1');
 assert.equal(calls.at(-1).action,'models');
});

test('3.3.0 管理端 HTTP & createMemoryAdmin：人物档案列表/详情、只读旧备注导入与成长 resolve/mute/wrong-person 闭环',async t=>{
 const {post,calls}=await (async()=>{
  const seen=[];
  const srv=createServer(managementHandler({
   managementSnapshot:()=>({state:'ready'}),
   async memoryAdmin(op,values){seen.push({kind:'memory',op,values});return{ok:true,op};},
   async growthAdmin(op,values){seen.push({kind:'growth',op,values});return{ok:true,op};},
  }));
  await new Promise(r=>srv.listen(0,'127.0.0.1',r));
  t.after(()=>new Promise(r=>{srv.closeAllConnections();srv.close(r);}));
  const u='http://127.0.0.1:'+srv.address().port;
  return{
   calls:seen,
   post:body=>fetch(u+'/api/yuyu/manage',{method:'POST',headers:{'content-type':'application/json','x-yuyu-management':'1'},body:JSON.stringify(body)}),
  };
 })();
 assert.equal((await post({action:'memory',values:{op:'people'}})).status,200);
 assert.equal((await post({action:'memory',values:{op:'person',uid:'u1'}})).status,200);
 assert.equal((await post({action:'memory',values:{op:'importLegacyNote',id:1,scope:'["a","private","u1"]'}})).status,200);
 assert.equal((await post({action:'growth',values:{op:'mute',id:'g1'}})).status,200);
 assert.equal((await post({action:'growth',values:{op:'resolve',id:'g2'}})).status,200);
 assert.equal(calls.length,5);

 const {MemoryStore}=await import('../src/memory/store.js');
 const {GrowthJournal}=await import('../src/memory/growth.js');
 const {IdentityService}=await import('../src/core/identity.js');
 const {MemoryPolicy}=await import('../src/core/policy.js');
 const {createMemoryAdmin}=await import('../src/core/memory-admin.js');
 const {renderPersonCards}=await import('../src/memory/person-card.js');
 const dir=mkdtempSync(path.join(tmpdir(),'yuyu-admin-330-'));
 const store=new MemoryStore(path.join(dir,'memory.sqlite'),path.join(dir,'revocations.sqlite'));
 const identity=new IdentityService(store.journal);
 const policy=new MemoryPolicy({store,identity});
 identity.bindOwner({channel:'wechat',accountId:'acct',subjectId:'owner',actorId:'op',reason:'test'});
 identity.registerCoopanion({accountId:'pet-acct',epoch:'pet-gen',subjectId:'pet-user'});
 identity.bindOwner({channel:'coopanion',accountId:'pet-acct',subjectId:'pet-user',actorId:'op',reason:'test'});
 const growth=new GrowthJournal(store);
 t.after(()=>{store.close();rmSync(dir,{recursive:true,force:true});});

 store.seePerson({uid:'owner',nickname:'主人'});
 store.addPersonNote('owner','冬天喜欢热可可',{kind:'pref'});
 const legacyBefore=store.personNotes('owner');
 assert.equal(legacyBefore.length,1);
 const peers=[
  {chatType:'private',chatId:'owner',displayName:'主人',isMaster:true},
  {chatType:'group',chatId:'100@chatroom',displayName:'饭友群',groupMode:'regular',replying:true},
 ];
 const admin=createMemoryAdmin({
  memoryStore:store,growth,
  registry:{list:()=>peers,has:(tp,id)=>peers.some(p=>p.chatType===tp&&p.chatId===id),get:id=>peers.find(p=>p.chatId===id)??null},
  config:{accountId:'acct',generation:'gen',memoryGroupEnabled:true},
 });
 assert.throws(()=>admin.memoryAdmin('importLegacyNote',{
  id:legacyBefore[0].id,scope:JSON.stringify(['acct','group','100@chatroom']),visibility:'owner-unified',
 }),/仅主人的私聊范围/);

 const imported=admin.memoryAdmin('importLegacyNote',{
  id:legacyBefore[0].id,scope:JSON.stringify(['acct','private','owner']),visibility:'owner-unified',
 });
 assert.equal(imported.imported.visibility,'owner-unified');
 assert.equal(imported.imported.text,'冬天喜欢热可可');
 assert.equal(store.personNotes('owner').length,1);
 const detail=admin.memoryAdmin('person',{uid:'owner'});
 assert.equal(detail.uid,'owner');
 assert.equal(detail.isOwner,true);
 assert.equal(detail.legacyNotes[0].imported,true);
 assert.ok(detail.previews.some(pv=>/【关于TA】[\s\S]*热可可/u.test(pv.text)));

 const privateScope=JSON.stringify(['acct','private','owner']);
 const groupScope=JSON.stringify(['acct','group','100@chatroom']);
 store.addPersonNote('owner','夏天喜欢喝冰柠檬茶',{kind:'pref'});
 store.addPersonNote('owner','饭友群约好一起徒步',{kind:'note'});
 const idFor=text=>store.personNotes('owner').find(note=>note.text===text).id;
 const privateId=idFor('夏天喜欢喝冰柠檬茶');
 const groupId=idFor('饭友群约好一起徒步');
 const privateImport=admin.memoryAdmin('importLegacyNote',{id:privateId,scope:privateScope});
 const groupImport=admin.memoryAdmin('importLegacyNote',{id:groupId,scope:groupScope});
 assert.equal(privateImport.imported.scope,privateScope);
 assert.equal(privateImport.imported.visibility,'private');
 assert.equal(groupImport.imported.scope,groupScope);
 assert.equal(groupImport.imported.visibility,'group');
 const desktop=identity.coopanion({accountId:'pet-acct',epoch:'pet-gen'});
 const desktopCard=renderPersonCards({store,growth,policy,destination:desktop,scope:desktop.scope,targets:['pet-user']});
 assert.match(desktopCard,/热可可/u);
 assert.doesNotMatch(desktopCard,/冰柠檬茶|一起徒步/u);
 const privateCard=admin.memoryAdmin('person',{uid:'owner'}).previews.find(pv=>pv.scope===privateScope).text;
 assert.match(privateCard,/冰柠檬茶/u);
 assert.doesNotMatch(privateCard,/一起徒步/u);

 const retry=store.tx(()=>admin.memoryAdmin('importLegacyNote',{id:privateId,scope:privateScope,visibility:'owner-unified'}));
 assert.equal(retry.alreadyImported,true);
 assert.deepEqual(retry.imported,privateImport.imported);
 assert.equal(retry.person.uid,'owner');
 assert.equal(store.db.prepare('SELECT count(*) n FROM growth_entries WHERE text=?').get(privateImport.imported.text).n,1);
 assert.equal(store.db.prepare('SELECT growth_id FROM legacy_note_imports WHERE note_id=?').get(privateId).growth_id,privateImport.imported.id);

 admin.growthAdmin('archive',{id:privateImport.imported.id});
 assert.equal(admin.memoryAdmin('person',{uid:'owner'}).legacyNotes.find(note=>note.id===privateId).imported,false);
 assert.notEqual(admin.memoryAdmin('importLegacyNote',{id:privateId,scope:privateScope}).imported.id,privateImport.imported.id);

 store.addPersonNote('owner','喜欢旅行时拍风景',{kind:'pref'});
 const failedId=idFor('喜欢旅行时拍风景');
 const currentRevision=policy.revision;
 store.db.exec(`CREATE TRIGGER fail_import BEFORE INSERT ON legacy_note_imports
   BEGIN SELECT RAISE(ABORT, 'mapping write failed'); END`);
 store.tx(()=>{
  assert.throws(()=>admin.memoryAdmin('importLegacyNote',{id:failedId,scope:privateScope}),/mapping write failed/);
  assert.equal(store.db.prepare('SELECT count(*) n FROM growth_entries WHERE text=?').get('喜欢旅行时拍风景').n,0);
 });
 store.db.exec('DROP TRIGGER fail_import');
 assert.equal(policy.revision,currentRevision);
 store.db.exec('BEGIN IMMEDIATE');
 try{
  assert.equal(admin.memoryAdmin('importLegacyNote',{id:failedId,scope:privateScope}).imported.text,'喜欢旅行时拍风景');
 }finally{store.db.exec('ROLLBACK');}
 assert.equal(store.db.prepare('SELECT growth_id FROM legacy_note_imports WHERE note_id=?').get(failedId),undefined);
 assert.equal(store.db.prepare('SELECT count(*) n FROM growth_entries WHERE text=?').get('喜欢旅行时拍风景').n,0);
 const recovered=store.tx(()=>{
  const result=admin.memoryAdmin('importLegacyNote',{id:failedId,scope:privateScope});
  assert.equal(policy.revision,currentRevision);
  return result;
 });
 assert.equal(recovered.imported.text,'喜欢旅行时拍风景');
 assert.notEqual(policy.revision,currentRevision);
});

test('调度故障时管理状态仍透传只读诊断和摘要策略',async t=>{
 const {post,service}=await httpFixture(t);
 const snapshot={state:'dispatcher-error',ownerConflict:true,rollingSummary:{active:false,skipped:true,reason:'未开启会话轮转'},
   deliveryTraces:[{category:'unknown',canResend:false,steps:['receive','scope','model','send','receipt'].map(step=>({step}))}]};
 service.managementSnapshot=()=>snapshot;
 assert.deepEqual(await (await post({action:'status'})).json(),snapshot);
});

test('导出重试走专用操作，拒绝陈旧版本并隐藏异常凭据',async t=>{
  const {service,post}=await httpFixture(t);
  service.managementSnapshot=()=>({configVersion:4});
  service.biliAdmin=op=>({op});
  assert.deepEqual(await (await post({action:'bili',values:{op:'retryExport'}})).json(),{op:'retryExport'});
  for(const action of ['bili','diary','replying'])assert.equal((await post({action,expectedConfigVersion:3,values:{}})).status,409);
  service.listModels=()=>{throw Error('Bearer secret-xyz AIzaFakeKey123456 wxid_secret_user 123456@chatroom https://host/path?key=abc C:\\Users\\Alice\\secret.db');};
  const response=await post({action:'models'});
  assert.equal(response.status,400);
  assert.doesNotMatch(await response.text(),/secret|AIza|wxid|chatroom|Alice|abc/);
});

test('静态 WebP 资产路由仅放行白名单本机同源 GET/HEAD，且卸载后路由清零', async t => {
  assert.equal(PANEL_ASSETS.length, 10);
  assert.ok(PANEL_ASSETS.includes('happy.webp') && PANEL_ASSETS.includes('memory-jars.webp'));

  // 1. 非白名单文件名直接抛出拒绝
  assert.throws(() => assetHandler('../secret.webp'), /未知面板资源文件/u);

  // 2. 启动 HTTP 验证 GET / HEAD / 405 / 403
  const handler = assetHandler('happy.webp');
  const server = createServer(handler);
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => new Promise(r => { server.closeAllConnections(); server.close(r); }));
  const url = 'http://127.0.0.1:' + server.address().port;

  const okGet = await fetch(url + '/api/yuyu/assets/happy.webp');
  assert.equal(okGet.status, 200);
  assert.equal(okGet.headers.get('content-type'), 'image/webp');
  assert.equal(okGet.headers.get('x-content-type-options'), 'nosniff');
  const buf = Buffer.from(await okGet.arrayBuffer());
  assert.equal(buf.subarray(0, 4).toString('ascii'), 'RIFF');
  assert.equal(buf.subarray(8, 12).toString('ascii'), 'WEBP');

  const okHead = await fetch(url + '/api/yuyu/assets/happy.webp', { method: 'HEAD' });
  assert.equal(okHead.status, 200);
  assert.equal((await okHead.arrayBuffer()).byteLength, 0);

  const badMethod = await fetch(url + '/api/yuyu/assets/happy.webp', { method: 'POST' });
  assert.equal(badMethod.status, 405);

  const badOrigin = await fetch(url + '/api/yuyu/assets/happy.webp', { headers: { origin: 'https://evil.example' } });
  assert.equal(badOrigin.status, 403);

  const badReferer = await fetch(url + '/api/yuyu/assets/happy.webp', { headers: { referer: 'https://evil.example/page' } });
  assert.equal(badReferer.status, 403);

  const badHost = await new Promise((resolve, reject) => {
    const req = request(url + '/api/yuyu/assets/happy.webp', { method: 'GET', headers: { host: 'evil.example' } }, res => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    });
    req.on('error', reject);
    req.end();
  });
  assert.equal(badHost, 403);

  // 3. apply(ctx) 注册管理接口 + 全部 10 个精确资产路由，卸载 effect 后归零
  const registered = new Set();
  const cleanups = [];
  applyManagement({
    yuyu: { managementSnapshot: () => ({}) },
    webServer: {
      register(route) {
        registered.add(route.path);
        return () => registered.delete(route.path);
      },
    },
    effect(fn) { cleanups.push(fn()); },
  });
  assert.equal(registered.size, 1 + PANEL_ASSETS.length);
  assert.ok(registered.has('/api/yuyu/manage') && registered.has('/api/yuyu/assets/memory-jars.webp'));
  for (const dispose of cleanups) dispose();
  assert.equal(registered.size, 0);
});

test('人物档案 HTTP 白名单、参数边界和真实 memoryAdmin 整理、编辑、回滚、备注与合并闭环', async t => {
  const { post, service } = await httpFixture(t);
  const { MemoryStore } = await import('../src/memory/store.js');
  const { createMemoryAdmin } = await import('../src/core/memory-admin.js');
  const { openPersonDossier } = await import('../src/memory/person-dossier.js');
  const dir = mkdtempSync(path.join(tmpdir(), 'dossier-http-'));
  const store = new MemoryStore(path.join(dir, 'memory.sqlite'), path.join(dir, 'revocations.sqlite'));
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }); });
  const uid = 'owner', config = { accountId: 'acct', generation: 'gen', memoryGroupEnabled: true };
  const chats = [{ chatId: uid, chatType: 'private', isMaster: true }, { chatId: 'g@chatroom', chatType: 'group', groupMode: 'regular', replying: true }];
  const registry = { list: () => chats, get: id => chats.find(c => c.chatId === id) };
  store.seePerson({ uid, nickname: '昵称' });
  store.seePerson({ uid: 'alt' });
  const summary = '嘴硬心软爱半夜打游戏的主人';
  const impression = '每次说只玩一局，等到天亮了还在给新人带路。我才没偷偷记着他这点小习惯呢。';
  const hostDbFile = path.join(dir, 'host.sqlite');
  const db = new DatabaseSync(hostDbFile);
  db.exec('CREATE TABLE inbox(event_id TEXT,payload TEXT,state TEXT)');
  db.prepare("INSERT INTO inbox VALUES ('history',?,'received')").run(JSON.stringify({ ...config,
    eventId: 'history', chatId: 'g@chatroom', chatType: 'group', kind: 'text', text: '今天带新人打游戏', senderId: uid, sentAt: 1000 }));
  db.close();
  const personDossier = openPersonDossier({ core: { store }, hostDbFile, withAuthorizedChats: run => run({ config, chats }),
    write: async () => ({ summary, impression, privateImpression: '', usedPublic: [1], usedPrivate: [] }) });
  const admin = createMemoryAdmin({ memoryStore: store, registry, config, personDossier });
  let called = 0;
  service.memoryAdmin = (op, values) => { called++; return admin.memoryAdmin(op, values); };
  const send = values => post({ action: 'memory', values });
  for (const values of [{ op: 'dossierDelete' }, { op: 'dossierStatus', scope: 'forged' },
    { op: 'dossierRefresh', uid, force: 'yes' }, { op: 'dossierModel', mode: 'custom' },
    { op: 'dossierConfig', minNewMessages: 101 }, { op: 'dossierConfig', mode: 'auto' },
    { op: 'dossierConfig', dailyMaxCalls: 101 }, { op: 'dossierConfig', minAutoIntervalMinutes: -1 },
    { op: 'dossierEdit', uid, summary, impression, expectedRevision: -1 },
    { op: 'dossierLock', uid, locked: true, expectedCanonicalUid: '__self__' },
    { op: 'dossierRollback', uid, expectedRevision: 1.25 },
    { op: 'dossierColdStart', limit: 31 }, { op: 'dossierEdit', uid, summary, impression: '短' },
    { op: 'dossierLock', uid, locked: 0 }, { op: 'dossierRollback', uid, versionId: -1 },
    { op: 'personRemark', uid, remark: '字'.repeat(41) }, { op: 'personMerge', aliasUid: uid, canonicalUid: uid },
    { op: 'personUnmerge', aliasUid: '__self__' }]) assert.equal((await send(values)).status, 400);
  assert.equal(called, 0);
  const run = async values => {
    const response = await send(values);
    const data = await response.json();
    assert.equal(response.status, 200, JSON.stringify(data));
    return data;
  };
  assert.equal((await run({ op: 'dossierStatus' })).enabled, true);
  assert.equal((await run({ op: 'dossierModel', mode: 'custom', provider: 'p', model: 'm' })).effectiveRoute.model, 'm');
  const quota = await run({ op: 'dossierConfig', dailyMaxCalls: 8, minAutoIntervalMinutes: 9 });
  assert.equal(quota.autoCallsToday, 0);
  assert.equal(quota.dailyMaxCalls, 8);
  const legacy = await run({ op: 'dossierConfig', enabled: false, minNewMessages: 5, cooldownHours: 3 });
  assert.equal(legacy.enabled, false);
  assert.equal(legacy.config.dailyMaxCalls, 8);
  assert.equal((await run({ op: 'dossierRefresh', uid })).dossier.summary, summary);
  assert.equal((await run({ op: 'dossierEdit', uid, summary: '这是手写印象', impression })).dossier.locked, true);
  assert.equal((await run({ op: 'dossierRefresh', uid })).status, 'locked');
  assert.equal((await send({ op: 'dossierLock', uid, locked: false, expectedRevision: 1 })).status, 400);
  assert.equal((await run({ op: 'dossierLock', uid, locked: false, expectedRevision: 2, expectedCanonicalUid: uid })).dossier.locked, false);
  assert.equal((await send({ op: 'dossierRollback', uid, expectedRevision: 2 })).status, 400);
  assert.equal((await run({ op: 'dossierRollback', uid })).dossier.summary, summary);
  assert.equal((await run({ op: 'personRemark', uid, remark: '小鹿' })).person.remark, '小鹿');
  assert.equal((await send({ op: 'personMerge', aliasUid: uid, canonicalUid: 'alt' })).status, 400);
  await run({ op: 'personMerge', aliasUid: 'alt', canonicalUid: uid, note: '同一个人' });
  const people = await run({ op: 'people' });
  assert.equal(people.items.length, 1);
  assert.equal(people.items[0].familiarityLabel, '主人');
  assert.equal(people.items[0].hasDossier, true);
  assert.equal(people.aliasCount, 1);
  await run({ op: 'personUnmerge', aliasUid: 'alt' });
  assert.equal((await run({ op: 'people' })).items.length, 2);
  assert.equal((await run({ op: 'dossierColdStart', limit: 1 })).total, 1);
  await personDossier.idle();
});

test('backupLocal 先阻止新写，再等待日记与人物整理两条在途队列后复制数据库', { timeout:15000 }, async t => {
  const { apply } = await import('../src/host/index.js');
  const { Diary } = await import('../src/memory/diary.js');
  const { openPersonDossier } = await import('../src/memory/person-dossier.js');
  const { mkdirSync } = await import('node:fs');
  const root = mkdtempSync(path.join(tmpdir(), 'backup-queues-'));
  const local = (...parts) => path.join(root,...parts);
  const cleanup = [], diaryGate = Promise.withResolvers(), writing = Promise.withResolvers();
  const waiting = Promise.withResolvers(), started = Promise.withResolvers();
  t.after(async () => {
    diaryGate.resolve();
    writing.resolve();
    for (const close of cleanup.reverse()) await close();
    rmSync(root, { recursive:true, force:true });
  });
  const config = { version:1, mode:'test-private', paused:true, accountId:'bot', generation:'epoch', pythonPath:'mock',
    dbRoot:'db', accountDirectory:'test', keysFile:'none', peers:[], memoryEnabled:true, memoryBackend:'surfcore' };
  mkdirSync(local('yuyu-v3','runtime'), { recursive:true });
  writeFileSync(local('yuyu-v3','bridge.local.json'), JSON.stringify(config));
  const transport = new DatabaseSync(local('yuyu-v3','runtime','transport.sqlite'));
  transport.exec('CREATE TABLE data(v INTEGER)');
  transport.close();
  let service, engine;
  const provider = { version:1, open:async ({ openEngine, legacyDirectory, config }) => {
    engine = await openEngine({ directory:legacyDirectory, config, index:false, narrative:{
      flush(){}, batch:fn => fn(), addFact(){}, search:() => [], get:() => null } });
    return engine;
  } };
  await apply({ dshHomePath:local, workspaceRegistry:{ create:async path => ({ path,id:'ws' }) },
    effect:fn => cleanup.push(fn()), provide:(name,value) => { if (name === 'yuyu') service = value; },
    get:key => key === 'surfcore.yuyu.memory.v1' ? provider : null, on(){} });
  t.mock.method(Diary.prototype, 'idle', () => { waiting.resolve(); return diaryGate.promise; });
  engine.dialogue.record({ channel:'wechat', accountId:'bot', epoch:'epoch', conversationId:'friend', speakerId:'friend',
    eventId:'wxdb:sample', role:'user', occurredAt:1000, text:'周末一起打游戏' }, { archiveOnly:true });
  // 整理器跨实例单飞，实际写入同一个待备份的 store。
  const worker = openPersonDossier({ core:engine, withAuthorizedChats:run => run({ config,
    chats:[{ chatType:'private', chatId:'friend', replying:true }] }), write:async () => {
      started.resolve();
      await writing.promise;
      return { summary:'周末爱陪队友打游戏的朋友', impression:'每次说自己不太会玩，最后总能耐心陪新手走完所有关卡，明明自己也很想通关。',
        privateImpression:'', usedPrivate:[1], usedPublic:[] };
    } });
  const pending = worker.synthesize('friend', { manual:true });
  await started.promise;
  const backup = service.backupLocal();
  await waiting.promise;
  assert.throws(() => service.memoryAdmin('dossierColdStart', {}), /备份/u);
  diaryGate.resolve();
  assert.equal(await Promise.race([backup.then(() => 'finished'), new Promise(r => setTimeout(() => r('waiting'), 80))]), 'waiting');
  writing.resolve();
  assert.equal((await pending).status, 'ready');
  const { folder } = await backup;
  const saved = new DatabaseSync(path.join(folder,'memory.sqlite'), { readOnly:true });
  try { assert.equal(saved.prepare('SELECT status FROM person_dossiers WHERE uid=?').get('friend').status, 'ready'); }
  finally { saved.close(); }
});

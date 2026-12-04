import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer,request} from 'node:http';
import {mkdtempSync,rmSync,readFileSync,writeFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {managementHandler} from '../src/host/management.js';
import {backupPausedRuntime} from '../src/host/local-backup.js';
async function httpFixture(t){
 const calls=[],service={managementSnapshot:()=>({state:'ready',peers:[{name:'fixture',chatType:'private'}]}),async listModels(){calls.push({action:'models'});return{available:true,defaultRoute:{provider:'p1',model:'m1'},providers:[{id:'p1',name:'Provider 1',models:[{id:'m1',name:'Model 1'}]}]};},async setRunning(value){calls.push(value);},searchMemory:query=>[{text:query}],async backupLocal(){return{saved:true};},async configure(values){calls.push(values);return{state:'ready',restarted:true};},async resetChat(chatType,chatId){calls.push({chatType,chatId});return{chatType,chatId,unbound:1,archived:1};}};
 const server=createServer(managementHandler(service));await new Promise(r=>server.listen(0,'127.0.0.1',r));
 t.after(()=>new Promise(r=>{server.closeAllConnections();server.close(r);}));
 const url='http://127.0.0.1:'+server.address().port;
 const post=(body,headers={})=>fetch(url+'/api/yuyu/manage',{method:'POST',headers:{'content-type':'application/json','x-yuyu-management':'1',...headers},body:JSON.stringify(body)});
 return{post,calls,url};
}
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
 const result=await post({action:'resetChat',values:{chatType:'group',chatId:'10000000001@chatroom'}});
 assert.equal(result.status,200);
 assert.deepEqual(await result.json(),{chatType:'group',chatId:'10000000001@chatroom',unbound:1,archived:1});
 assert.deepEqual(calls,[{chatType:'group',chatId:'10000000001@chatroom'}]);
});
test('暂停后四库备份可读，保留撤销日志，损坏或缺失核心库不报成功',async t=>{
 const root=mkdtempSync(path.join(tmpdir(),'yuyu-admin-backup-'));
 try{
  for(const name of ['host.sqlite','transport.sqlite','memory.sqlite','revocations.sqlite']){const db=new DatabaseSync(path.join(root,name));db.exec('CREATE TABLE proof(value TEXT);INSERT INTO proof VALUES (\'fixture\')');db.close();}
  const result=await backupPausedRuntime(root,path.join(root,'snapshot'));assert.equal(result.saved,true);
  const manifest=JSON.parse(readFileSync(path.join(result.folder,'manifest.json'),'utf8'));assert.equal(manifest.files.length,4);
  const restored=new DatabaseSync(path.join(result.folder,'memory.sqlite'),{readOnly:true});assert.equal(restored.prepare('SELECT value FROM proof').get().value,'fixture');restored.close();
  writeFileSync(path.join(root,'revocations.sqlite'),'corrupt');await assert.rejects(backupPausedRuntime(root,path.join(root,'bad')));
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

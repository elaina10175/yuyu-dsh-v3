import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,unlinkSync} from 'node:fs';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {IdentityService} from '../src/core/identity.js';
import {MemoryPolicy} from '../src/core/policy.js';
import {createMemoryAdmin} from '../src/core/memory-admin.js';
import {MemoryStore} from '../src/memory/store.js';
const principal=(chatId='friend',chatType='private',senderId=chatId,accountId='fixture-account')=>({accountId,chatType,chatId,senderId});
const evidence=(id='event-1',text='记住：我喜欢蓝鲸')=>({kind:'admitted-message',eventId:id,text,sentAt:1000});
function fixture(t){const root=mkdtempSync(path.join(tmpdir(),'yuyu-memory-')),file=path.join(root,'memory.sqlite'),journal=path.join(root,'revocations.sqlite');let store=new MemoryStore(file,journal,{now:()=>2000});t.after(()=>{store?.close();rmSync(root,{recursive:true,force:true});});return{root,file,journal,get store(){return store;},close(){store.close();store=null;}};}
test('显式和管理纠错允许同指纹替换，写入撤销失败则两库回滚',context=>{
 const {store}=fixture(context);
 const bound=store.bind(principal(),evidence('first','记住：我喜欢  牛奶'));
 const original=bound.rememberExplicit();
 const corrected=store.bind(principal(),evidence('fix','更正：我喜欢  牛奶 => 我喜欢 牛奶')).correctExplicit(original.id);
 assert.equal(bound.get(original.id),null);
 assert.equal(bound.get(corrected.id).text,'我喜欢 牛奶');
 const next=store.adminCorrect(corrected.id,'我喜欢　牛奶','我喜欢　牛奶');
 assert.equal(bound.get(next.id).text,'我喜欢　牛奶');
 store.db.exec("CREATE TRIGGER stop_update BEFORE UPDATE ON facts BEGIN SELECT RAISE(ABORT,'test rollback'); END");
 assert.throws(()=>store.adminCorrect(next.id,'我喜欢豆浆','我喜欢豆浆'),/test rollback/);
 assert.equal(bound.get(next.id).text,'我喜欢　牛奶');
 assert.equal(store.db.prepare('SELECT COUNT(*) AS total FROM facts').get().total,3);
});

test('不同账号、私聊和群范围均不可搜索或按 ID 越界读取',t=>{
 const {store}=fixture(t),a=store.bind(principal(),evidence()),fact=a.rememberExplicit();
 for(const scope of [principal('other'),principal('group','group','friend'),principal('friend','private','friend','other-account')]){
  const bound=store.bind(scope,evidence());assert.equal(bound.get(fact.id),null);assert.deepEqual(bound.search('蓝鲸'),[]);assert.throws(()=>bound.forget(fact.id));
 }
 assert.equal(a.search('蓝鲸')[0].id,fact.id);assert.equal(a.search('蓝鲸',{maxCharacters:2}).length,0);
});
test('明确原文命令幂等，模型推断为候选且没有召回；证据冲突不覆盖',t=>{
 const {store}=fixture(t),a=store.bind(principal(),evidence());assert.deepEqual(a.rememberExplicit(),a.rememberExplicit());
 assert.throws(()=>store.bind(principal(),evidence('event-1','记住：我喜欢蓝鲸\n实际原文被更改')).candidate('我喜欢蓝鲸','我喜欢蓝鲸'),/证据冲突/);
 const inference=store.bind(principal(),evidence('event-2','我今天心情不错')).candidate('她总是很乐观','今天心情不错');
 assert.equal(inference.status,'candidate');assert.deepEqual(a.search('乐观'),[]);
 assert.throws(()=>store.bind(principal(),evidence('event-3','我说过别的话')).rememberExplicit());
 assert.throws(()=>store.bind(principal(),evidence('event-2','我今天心情不错')).candidate('她总是很乐观','不存在的引文'));
});
test('他人不能更正或忘记群内同名人物的事实',t=>{
 const {store}=fixture(t),a=store.bind(principal('group','group','person-a'),evidence()),fact=a.rememberExplicit();
 const b=store.bind(principal('group','group','person-b'),evidence());assert.throws(()=>b.forget(fact.id));assert.throws(()=>b.correct(fact.id,'不同','蓝鲸'));assert.equal(a.search('蓝鲸').length,1);
});
test('更正停止旧事实召回，新摘要保持候选；缺失引文不会撤销旧事实',t=>{
 const {store}=fixture(t),a=store.bind(principal(),evidence()),fact=a.rememberExplicit();
 const next=store.bind(principal(),evidence('event-2','更正：我喜欢白鲸'));
 assert.throws(()=>next.correct(fact.id,'我喜欢白鲸','不存在'));assert.equal(a.search('蓝鲸').length,1);
 const candidate=next.correct(fact.id,'我喜欢白鲸','我喜欢白鲸');assert.equal(candidate.replaces,fact.id);assert.equal(candidate.status,'candidate');
 assert.equal(a.get(fact.id),null);assert.deepEqual(a.search('蓝鲸'),[]);assert.deepEqual(a.search('白鲸'),[]);
});
test('撤销日志先落盘，即使主库更新失败，已有句柄仍立即拒绝召回',t=>{
 const {store}=fixture(t),a=store.bind(principal(),evidence()),fact=a.rememberExplicit();
 store.db.exec("CREATE TRIGGER fail_update BEFORE UPDATE ON facts BEGIN SELECT RAISE(FAIL,'fixture disk failure');END;");
 assert.throws(()=>a.forget(fact.id));assert.equal(a.get(fact.id),null);assert.deepEqual(a.search('蓝鲸'),[]);
});
test('恢复遗忘前的备份仍应用当前撤销日志，同内容换事件重新提炼也拒绝',async t=>{
 const f=fixture(t),a=f.store.bind(principal(),evidence()),fact=a.rememberExplicit(),saved=path.join(f.root,'before.sqlite');
 await f.store.backup(saved);assert.equal(a.forget(fact.id).contextResetRequired,true);assert.equal(a.forget(fact.id).revoked,true);
 const restored=new MemoryStore(saved,f.journal,{now:()=>3000});
 try{const b=restored.bind(principal(),evidence('reimport'));assert.equal(b.get(fact.id),null);assert.deepEqual(b.search('蓝鲸'),[]);assert.throws(()=>b.rememberExplicit(),/撤销/);}finally{restored.close();}
});
test('现有库缺少撤销日志或接错另一份日志时拒绝打开',t=>{
 const f=fixture(t);f.store.bind(principal(),evidence()).rememberExplicit();f.close();
 const other=path.join(f.root,'other.sqlite'),otherJournal=path.join(f.root,'other-revocations.sqlite');new MemoryStore(other,otherJournal).close();
 assert.throws(()=>new MemoryStore(f.file,otherJournal),/不匹配/);unlinkSync(f.journal);assert.throws(()=>new MemoryStore(f.file,f.journal),/缺少/);
});
test('旧资料重复暂存幂等，作废资料不激活，撤回批次不影响新事实',t=>{
 const {store}=fixture(t),batch={batchId:'legacy-a',sourceSha256:'a'.repeat(64),records:[{sourceId:'old',category:'invalidated',text:'旧错误'},{sourceId:'maybe',category:'pending',text:'未核对'}]};
 assert.equal(store.stageLegacy(batch).staged,2);assert.equal(store.stageLegacy(batch).duplicate,true);
 assert.throws(()=>store.stageLegacy({...batch,records:[]}));
 assert.throws(()=>store.stageLegacy({...batch,batchId:'bad',records:[{category:'active'}]}));
 const a=store.bind(principal(),evidence());a.rememberExplicit();store.rollbackImport('legacy-a');assert.equal(a.search('蓝鲸').length,1);assert.equal(store.db.prepare('SELECT count(*) n FROM facts').get().n,1);
});
test('备份拒绝覆盖当前主库和独立撤销日志',async t=>{
 const f=fixture(t);await assert.rejects(f.store.backup(f.file));await assert.rejects(f.store.backup(f.journal));
});

test('管理检索、列表、详情、更正和遗忘统一标注来源且不扩大可见范围',t=>{
 const {store}=fixture(t),chatId='wxid_private',chat={chatType:'private',chatId,displayName:chatId};
 const registry={list:()=>[chat],get:id=>id===chatId?chat:null,has:(type,id)=>type==='private'&&id===chatId};
 const config={accountId:'fixture-account',peers:[{isMaster:true},{isMaster:true}]};
 const {memoryAdmin:admin,searchMemory}=createMemoryAdmin({memoryStore:store,registry,config});
 const {item}=admin('add',{chatId,text:'喜欢蓝鲸'});
 const {items:[{scope}],ownerConflict}=admin('scopes');
 assert.equal(ownerConflict,true);
 const list=admin('list',{scope}),search=admin('search',{query:'蓝鲸'});
 assert.ok(list.ownerConflict&&search.ownerConflict);
 const check=(row,kind,canCorrect=true)=>{
   assert.doesNotMatch(JSON.stringify(row),/wxid_|@chatroom/);
   const {sourceLabel,visibilityLabel,sourceKindLabel,updatedAt}=row;
   assert.deepEqual([sourceLabel,visibilityLabel,sourceKindLabel,updatedAt,row.canCorrect],
     ['已授权私聊','仅当前私聊可见',kind,2000,canCorrect]);
 };
 for(const row of [item,list.items[0],search.items[0],searchMemory('蓝鲸')[0],admin('get',{id:item.id}).item])check(row,'面板录入');
 const corrected=admin('correct',{id:item.id,text:'喜欢海豚'}).item;
 check(corrected,'主人更正');
 check(admin('get',{id:item.id}).item,'面板录入',false);
 assert.equal(admin('get',{id:item.id}).item.text,'[已更正替代]');
 const forgotten=admin('forget',{id:corrected.id}).item;
 check(forgotten,'主人更正',false);
 assert.equal(admin('get',{id:corrected.id}).item.quote,'[已遗忘]');
 assert.ok(forgotten.revoked&&!('text' in forgotten));
 assert.throws(()=>admin('list',{scope:JSON.stringify([config.accountId,'private','other'])}),/授权/);
});

test('已开启群、桌宠和主人共享的来源与可见性分别标注',t=>{
 const {store}=fixture(t),chat={chatType:'group',chatId:'42@chatroom',displayName:'读书群',groupMode:'regular'};
 const registry={list:()=>[chat],get:()=>chat,has:(type,id)=>type==='group'&&id===chat.chatId};
 const config={accountId:'fixture-account',memoryGroupEnabled:true};
 const {memoryAdmin:admin}=createMemoryAdmin({memoryStore:store,registry,config});
 const group=store.bind(principal(chat.chatId,'group','wxid_member'),evidence()).candidate('蓝鲸','蓝鲸');
 const identity=new IdentityService(store.journal);
 new MemoryPolicy({store,identity});
 const installation={accountId:'pet-acct',epoch:'pet-epoch'};
 identity.registerCoopanion(installation);
 const destination=identity.coopanion(installation);
 const pet=store.bind({...principal('desktop-private','desktop',destination.subjectId,installation.accountId),destination},
   evidence('pet')).operator('蓝鲸','蓝鲸');
 const get=id=>admin('get',{id}).item;
 const row=get(group.id);
 assert.deepEqual([row.sourceLabel,row.visibilityLabel,row.sourceKindLabel],['群聊 · 读书群','仅本群可见','归纳候选']);
 assert.doesNotMatch(JSON.stringify(row),/wxid_|@chatroom/);
 assert.equal(get(pet.id).sourceLabel,'桌宠');
 assert.equal(get(pet.id).visibilityLabel,'仅桌宠可见');
 store.db.prepare("UPDATE facts SET visibility='owner-unified' WHERE id=?").run(pet.id);
 assert.equal(get(pet.id).visibilityLabel,'主人私聊与桌宠可见');
 config.memoryGroupEnabled=false;
 assert.throws(()=>get(group.id),/群记忆/);
 assert.deepEqual(admin('search',{scopeMode:'group'}).items,[]);
});

test('面板更正替代同范围所有等价旧行，默认列表仅返回新行',t=>{
  const {store}=fixture(t);
  const a=store.bind(principal(),evidence('a','记住：我住在Ａ区')).rememberExplicit();
  const b=store.bind(principal(),evidence('b','记住：我住在A区')).rememberExplicit();
  const next=store.adminCorrect(a.id,'我住在B区','我住在B区');
  for(const row of [a,b])assert.equal(store.adminGet(row.id).status,'superseded');
  assert.deepEqual(store.adminList(JSON.stringify(['fixture-account','private','friend'])).map(r=>r.id),[next.id]);
  assert.equal(store.adminList(JSON.stringify(['fixture-account','private','friend']),{includeRevoked:true}).length,3);
});

test('旧库归属错误字节不变，升级中途故障回滚列与版本，再次挂载成功',async t=>{
  const {DatabaseSync}=await import('node:sqlite');
  const {readFileSync}=await import('node:fs');
  const fx=fixture(t);
  fx.store.db.exec("ALTER TABLE facts DROP COLUMN about; UPDATE settings SET value='1' WHERE key='schema_version'; CREATE TRIGGER reject_version BEFORE UPDATE ON settings WHEN NEW.key='schema_version' BEGIN SELECT RAISE(ABORT,'migration injected'); END");
  fx.close();
  const bytes=readFileSync(fx.file);
  for(const options of [{characterId:'other'},{platform:'other'}]){
    assert.throws(()=>new MemoryStore(fx.file,fx.journal,options),/拒绝挂载/);
    assert.deepEqual(readFileSync(fx.file),bytes);
  }
  assert.throws(()=>new MemoryStore(fx.file,fx.journal),/migration injected/);
  const db=new DatabaseSync(fx.file);
  assert.ok(!db.prepare('PRAGMA table_info(facts)').all().some(r=>r.name==='about'));
  assert.equal(db.prepare("SELECT value FROM settings WHERE key='schema_version'").get().value,'1');
  db.exec('DROP TRIGGER reject_version');
  db.close();
  for(let i=0;i<2;i++){
    const store=new MemoryStore(fx.file,fx.journal);
    assert.ok(store.db.prepare('PRAGMA table_info(facts)').all().some(r=>r.name==='about'));
    store.close();
  }
});

test('同指纹更正已提交但会话重建失败，重放只修复会话',async t=>{
  const {Ledger}=await import('../src/delivery/ledger.js');
  const {MemoryCoordinator}=await import('../src/memory/coordinator.js');
  const {root,store}=fixture(t);
  const ledger=new Ledger(path.join(root,'host.sqlite'));
  try{
    store.bind(principal(),evidence('wxdb:first','记住：我住在Ａ区')).rememberExplicit();
    const event={...principal(),version:1,generation:'g',eventId:'wxdb:fix',sourceCursor:'cursor',kind:'text',sentAt:2000,text:'更正：我住在Ａ区 => 我住在A区'};
    ledger.receive([event]);
    ledger.db.prepare('INSERT INTO conversation_bindings VALUES (?,?,?,?,?,?,?)').run('key',event.accountId,'g','private','friend','w','old');
    let crash=true;
    const prepare=()=>{
      const c=new MemoryCoordinator({store,ledger,workspace:{id:'w'},accountId:event.accountId,generation:'g',
        signal:new AbortController().signal,sessions:{async createInWorkspace(){if(crash)throw Error('crash');return 'new';}}});
      return c.prepare(event,'key',c.binding('key'));
    };
    await assert.rejects(prepare(),/crash/);
    crash=false;
    assert.equal((await prepare()).memoryResult,'corrected');
    assert.equal(ledger.db.prepare('SELECT status FROM memory_operations').get().status,'done');
    assert.equal(store.db.prepare("SELECT count(*) n FROM facts WHERE event_id='wxdb:fix'").get().n,1);
  }finally{ledger.close();}
});

test('可见性标签跟随主人共享策略和显式受众，授权正文保留',t=>{
  const {store}=fixture(t),chat={chatType:'private',chatId:'friend',isMaster:true};
  const registry={get:()=>chat,list:()=>[chat],has:()=>true};
  const {memoryAdmin:admin}=createMemoryAdmin({memoryStore:store,registry,config:{accountId:'fixture-account'}});
  const identity=new IdentityService(store.journal);
  let ownerUnified=false;
  const policy=new MemoryPolicy({store,identity,memorySharing:()=>({ownerUnified,trustedChats:[]})});
  const fact=store.bind(principal(),evidence('wxdb:fact')).rememberExplicit();
  const item=()=>admin('get',{id:fact.id}).item;
  assert.equal(item().visibilityLabel,'仅当前私聊可见');
  ownerUnified=true;
  assert.equal(item().visibilityLabel,'主人跨端可见（受共享策略）');
  for(const [kind,label] of [['public','公开记忆（允许跨端使用）'],['explicit-set','仅指定联系人可见'],['conversation','仅当前会话可见（已锁定）']]){
    policy.setAudience(fact.id,{kind,ids:kind==='explicit-set'?['person:a']:[]},{actorId:'operator',reason:'test'});
    assert.equal(item().visibilityLabel,label);
    assert.equal(item().text,fact.text);
    assert.equal(item().quote,fact.quote);
  }
});

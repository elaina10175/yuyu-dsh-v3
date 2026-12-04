import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,unlinkSync} from 'node:fs';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {MemoryStore} from '../src/memory/store.js';
const principal=(chatId='friend',chatType='private',senderId=chatId,accountId='fixture-account')=>({accountId,chatType,chatId,senderId});
const evidence=(id='event-1',text='记住：我喜欢蓝鲸')=>({kind:'admitted-message',eventId:id,text,sentAt:1000});
function fixture(t){const root=mkdtempSync(path.join(tmpdir(),'yuyu-memory-')),file=path.join(root,'memory.sqlite'),journal=path.join(root,'revocations.sqlite');let store=new MemoryStore(file,journal,{now:()=>2000});t.after(()=>{store?.close();rmSync(root,{recursive:true,force:true});});return{root,file,journal,get store(){return store;},close(){store.close();store=null;}};}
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

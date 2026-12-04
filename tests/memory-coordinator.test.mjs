import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {Ledger} from '../src/delivery/ledger.js';
import {MemoryStore} from '../src/memory/store.js';
import {MemoryCoordinator} from '../src/memory/coordinator.js';
function fixture(t){
 const root=mkdtempSync(path.join(tmpdir(),'yuyu-memory-reset-')),ledger=new Ledger(path.join(root,'host.sqlite')),store=new MemoryStore(path.join(root,'memory.sqlite'),path.join(root,'revocations.sqlite'));
 t.after(()=>{store.close();ledger.close();rmSync(root,{recursive:true,force:true});});
 const event=(id,text)=>({version:1,eventId:'wxdb:'+id,accountId:'account',generation:'epoch',chatType:'private',chatId:'peer',senderId:'peer',sourceCursor:id,sentAt:1000,kind:'text',text});
 ledger.db.prepare('INSERT INTO conversation_bindings VALUES (?,?,?,?,?,?,?)').run('binding','account','epoch','private','peer','workspace','old-session');
 let created=0;const memory=new MemoryCoordinator({store,ledger,sessions:{async createInWorkspace(){return'new-session-'+(++created);}},workspace:{id:'workspace'},accountId:'account',generation:'epoch',signal:new AbortController().signal});
 return{ledger,store,memory,event,get created(){return created;},binding:()=>memory.binding('binding')};
}
test('重建绑定后写完成状态失败，重试沿用已建新会话并完成撤销',async t=>{
 const f=fixture(t),remember=f.event('remember','记住：我喜欢蓝鲸'),forget=f.event('forget','忘记：我喜欢蓝鲸');
 f.ledger.receive([remember,forget]);await f.memory.prepare(remember,'binding',f.binding());
 f.ledger.db.exec("CREATE TRIGGER fail_done BEFORE UPDATE ON memory_operations WHEN NEW.status='done' BEGIN SELECT RAISE(FAIL,'fixture crash gap');END;");
 await assert.rejects(f.memory.prepare(forget,'binding',f.binding()));assert.equal(f.created,1);assert.equal(f.memory.hasPending(forget.eventId),true);
 f.ledger.db.exec('DROP TRIGGER fail_done');const resumed=await f.memory.prepare(forget,'binding',f.binding());
 assert.equal(f.created,1);assert.equal(resumed.binding.session_id,'new-session-1');assert.ok(!resumed.promptText.includes('蓝鲸'));
 assert.deepEqual(f.store.bind({accountId:'account',chatType:'private',chatId:'peer',senderId:'peer'}).search('蓝鲸'),[]);
});
test('私聊混合召回按条复核，保留原始对话和事实，丢弃已失效的条目',t=>{
 const f=fixture(t);
 const event=f.event('current','还记得周五的事吗？');
 f.ledger.receive([event]);
 f.ledger.db.prepare('INSERT INTO event_work(event_id,session_id,request_id,created_at,expires_at) VALUES (?,?,?,?,?)')
  .run(event.eventId,'old-session','current',1000,2000);
 f.store.policy={revision:'fixture:1',resolveWechat:()=>({scope:JSON.stringify(['account','private','peer'])})};
 f.memory.retrieval={
  reference:item=>item.id==='expired'?null:['wxdb:prior'],
  render:({current,old})=>[...current,...old].map(item=>item.text).join('\n'),
 };
 f.memory.recalls.set('old-session',{policyRevision:'fixture:1',items:[
  {id:'fact:1',type:'fact',text:'固定约定'},
  {id:'yuyu-dialogue:2',type:'episode',text:'原始对话'},
  {id:'expired',type:'episode',text:'已经撤回的旧事'},
 ]});
 const result=f.memory.context('old-session');
 assert.match(result,/固定约定/u);
 assert.match(result,/原始对话/u);
 assert.doesNotMatch(result,/已经撤回/u);
});
test('存在执行中或结果未知的回复时先等待，不能抢占动作或承诺完成遗忘',async t=>{
 const f=fixture(t),old=f.event('old','旧消息'),forget=f.event('forget','忘记：旧事实');f.ledger.receive([old,forget]);
 f.ledger.enqueue({eventId:old.eventId,sessionId:'old-session',turnId:'turn',texts:['旧回复'],expiresAt:Date.now()+600000});
 f.ledger.db.prepare("UPDATE outbox SET status='unknown'").run();
 const result=await f.memory.prepare(forget,'binding',f.binding());assert.equal(result.deferred,true);assert.equal(f.created,0);assert.equal(f.memory.hasPending(forget.eventId),false);
});
test('明确更正只保存新原文，旧内容停止召回，重复命令不再创建会话',async t=>{
 const f=fixture(t),remember=f.event('remember','记住：我喜欢蓝鲸'),correct=f.event('correct','更正：我喜欢蓝鲸 => 我喜欢白鲸');
 f.ledger.receive([remember,correct]);await f.memory.prepare(remember,'binding',f.binding());
 const result=await f.memory.prepare(correct,'binding',f.binding());assert.equal(result.memoryResult,'corrected');
 const bound=f.store.bind({accountId:'account',chatType:'private',chatId:'peer',senderId:'peer'});assert.equal(bound.search('白鲸').length,1);assert.equal(bound.search('蓝鲸').length,0);
 await f.memory.prepare(correct,'binding',f.binding());assert.equal(f.created,1);
});
test('已撤销内容的记住和无变化更正给出明确未保存结果，不中断运行时',async t=>{
 const f=fixture(t),a=f.event('remember','记住：我喜欢蓝鲸'),b=f.event('forget','忘记：我喜欢蓝鲸'),c=f.event('again','记住：我喜欢蓝鲸'),d=f.event('same','更正：我喜欢白鲸 => 我喜欢白鲸');
 f.ledger.receive([a,b,c,d]);await f.memory.prepare(a,'binding',f.binding());await f.memory.prepare(b,'binding',f.binding());
 assert.equal((await f.memory.prepare(c,'binding',f.binding())).memoryResult,'revoked-content-rejected');assert.equal((await f.memory.prepare(d,'binding',f.binding())).memoryResult,'unchanged');
});

test('3.3.1 MemoryCoordinator.prepare: 私聊【刚才在别处聊过】已展示的事件自动从【相关记忆】排重，且透传 excludeEventIds',async t=>{
 const f=fixture(t);
 const ev=f.event('p-cur','刚说的那家咖啡店叫什么？');
 f.ledger.receive([ev]);
 f.store.policy={resolveWechat:()=>({scope:JSON.stringify(['account','private','peer'])})};
 let seenExclude=null;
 f.memory.retrieval={
  recentCrossChannel:()=>({items:[{sourceEventId:'wxdb:bridge-1',sourceEventIds:['wxdb:bridge-1','wxdb:bridge-origin']}],text:'【刚才在别处聊过】\n- 蓝瓶咖啡'}),
  async recall(opts){
   seenExclude=opts.excludeEventIds;
   return{text:'',items:[]};
  },
 };
 await f.memory.prepare(ev,'binding',f.binding(),{excludeEventIds:new Set(['wxdb:talk-1'])});
 assert.equal(seenExclude instanceof Set,true);
 assert.equal(seenExclude.has('wxdb:talk-1'),true);
 assert.equal(seenExclude.has('wxdb:bridge-1'),true);
 assert.equal(seenExclude.has('wxdb:bridge-origin'),true);
});

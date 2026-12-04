import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {MemoryStore} from '../src/memory/store.js';
import {MemoryGateway} from '../src/memory/gateway.js';
import {Ledger} from '../src/delivery/ledger.js';
test('模型入口只接受当前持久入站轮次：试聊、错工作区/代际/会话均拒绝',()=>{
 const root=mkdtempSync(path.join(tmpdir(),'yuyu-memory-gateway-')),ledger=new Ledger(path.join(root,'host.sqlite')),store=new MemoryStore(path.join(root,'memory.sqlite'),path.join(root,'revocations.sqlite'));
 try{
  const event={version:1,eventId:'wxdb:'+'a'.repeat(64),accountId:'fixture-account',generation:'epoch-a',chatType:'private',chatId:'friend',senderId:'friend',sourceCursor:'cursor',sentAt:1000,kind:'text',text:'记住：我喜欢蓝鲸'};
  ledger.receive([event]);ledger.db.prepare('INSERT INTO conversation_bindings VALUES (?,?,?,?,?,?,?)').run('binding',event.accountId,event.generation,event.chatType,event.chatId,'workspace','session');
  ledger.db.prepare('INSERT INTO event_work(event_id,session_id,request_id,created_at,expires_at) VALUES (?,?,?,?,?)').run(event.eventId,'session','request',1000,2000);
  const config={store,ledger,accountId:event.accountId,generation:event.generation,workspaceId:'workspace'},gateway=new MemoryGateway(config);
  const turn=gateway.forTurn('session','request'),fact=turn.rememberExplicit();assert.equal(turn.search('蓝鲸')[0].id,fact.id);
  assert.equal(turn.forget,undefined);assert.equal(turn.correct,undefined);
  for(const args of [['trial','request'],['session','other-request']])assert.throws(()=>gateway.forTurn(...args));
  for(const changed of [{generation:'epoch-b'},{workspaceId:'ordinary'},{accountId:'other-account'}])assert.throws(()=>new MemoryGateway({...config,...changed}).forTurn('session','request'));
  ledger.db.prepare("UPDATE conversation_bindings SET chat_id='other'").run();assert.throws(()=>gateway.forTurn('session','request'));assert.throws(()=>turn.search('蓝鲸'),/失效/);
 }finally{store.close();ledger.close();rmSync(root,{recursive:true,force:true});}
});

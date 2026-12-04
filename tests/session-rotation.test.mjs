// 会话轮转：聊太久换会话，旧会话保留；默认关闭时行为不变。
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {Ledger} from '../src/delivery/ledger.js';
import {TextDispatcher} from '../src/harness/text-dispatcher.js';
import {normalizeSessionRotation,sessionNeedsRotation,digestTurns,buildReplay,estimateContextTokens} from '../src/harness/session-rotation.js';

test('会话轮转默认关闭，未知键和越界值直接报错',()=>{
  assert.deepEqual(normalizeSessionRotation(),{enabled:false,maxTurns:24,maxChars:60000,summaryEvery:30});
  assert.equal(normalizeSessionRotation({enabled:true,maxTurns:'12'}).maxTurns,12);
  assert.throws(()=>normalizeSessionRotation({enabled:true,unknow:1}),/未知的会话轮转配置/);
  assert.throws(()=>normalizeSessionRotation({enabled:1}),/enabled 必须是布尔值/);
  assert.throws(()=>normalizeSessionRotation({maxTurns:0}),/maxTurns 必须在 1–200/);
  assert.throws(()=>normalizeSessionRotation({maxChars:999}),/maxChars 必须在 1000–400000/);
  assert.throws(()=>normalizeSessionRotation({summaryEvery:201}),/summaryEvery 必须在 1–200/);
});

test('轮转判断：刚好到上限不换，超了才换；关掉永不换',()=>{
  const on=normalizeSessionRotation({enabled:true,maxTurns:24,maxChars:1000});
  assert.equal(sessionNeedsRotation({turns:24,chars:999},on),null);
  assert.equal(sessionNeedsRotation({turns:25,chars:999},on),'turns');
  assert.equal(sessionNeedsRotation({turns:1,chars:1001},on),'chars');
  assert.equal(sessionNeedsRotation({turns:99,chars:99999},{...on,enabled:false}),null);
});

test('摘要带时间和第三人称，开场补课分两段且空段不出现',()=>{
  const digest=digestTurns([
    {at:Date.UTC(2026,0,1,4,5),user:'今天好困，想早点睡',reply:'那就去睡吧'},
    {at:Date.UTC(2026,0,1,4,6),user:'你呢',reply:''},
  ],{maxChars:200});
  assert.match(digest,/^\d\d:\d\d 对方说「今天好困，想早点睡」，她回「那就去睡吧」；\d\d:\d\d 对方说「你呢」$/u);
  assert.equal(buildReplay({}),'');
  const replay=buildReplay({summary:'那时她说困了要睡',history:'A：在吗'});
  assert.match(replay,/【之前聊过的（只是背景，不要逐条复述）】\n那时她说困了要睡/u);
  assert.match(replay,/【开场补课：这是这个群刚才的发言，最后一条之后才是现在要回的】\nA：在吗/u);
});

function fixture(t,{sessionRotation,groupContextTurns=0,groupContextChars=900}={}){
  const dir=mkdtempSync(path.join(tmpdir(),'yuyu-rotate-'));
  const ledger=new Ledger(path.join(dir,'host.sqlite'));
  t.after(()=>ledger.close());
  const counter={n:0};
  const submitted=[];
  const fed=new Set();
  const owned=new Set();
  const sessions={
    async createInWorkspace(){const id='session-'+(++counter.n);owned.add(id);return id;},
    async belongsTo(sessionId){return owned.has(sessionId);},
    async final(sessionId,requestId){
      if(!fed.has(requestId))return {status:'absent'};
      return {status:'ready',turnId:`turn-${requestId}`,text:'在'};
    },
    async submit({requestId,text}){submitted.push(text);fed.add(requestId);},
  };
  const now=()=>1_000_000;
  const dispatcher=new TextDispatcher({
    ledger,sessions,groupSessions:sessions,regularGroupSessions:sessions,
    workspace:{id:'ws'},accountId:'account',generation:'epoch',
    peers:[{chatType:'group',chatId:'123@chatroom',displayName:'全家桶',focusPolicy:'background-only',groupMode:'regular'}],
    signal:new AbortController().signal,now,replyTtlMs:600000,maxAgeMs:60000,
    groupContextTurns,groupContextChars,sessionRotation,
  });
  return {ledger,dispatcher,submitted,owned};
}
const event=(id,over={})=>({
  version:1,eventId:'wxdb:'+id,accountId:'account',generation:'epoch',chatType:'group',
  chatId:'123@chatroom',senderId:'wxid_friend',sourceCursor:id,sentAt:999000,
  kind:'text',text:'今天谁在',mentionedSelf:true,...over});

test('超过轮数上限就换新会话，开场补课带上最近群消息，旧轮次留在旧会话',async t=>{
  const {ledger,dispatcher,submitted,owned}=fixture(t,{sessionRotation:{enabled:true,maxTurns:1,maxChars:60000,summaryEvery:30}});
  ledger.receive([event('r1')]);await dispatcher.tick();await dispatcher.tick(); // 第 1 轮
  ledger.db.prepare("UPDATE outbox SET status='confirmed' WHERE event_id='wxdb:r1'").run();
  ledger.receive([event('r2')]);await dispatcher.tick();await dispatcher.tick(); // 第 2 轮
  ledger.db.prepare("UPDATE outbox SET status='confirmed' WHERE event_id='wxdb:r2'").run();
  const before=ledger.db.prepare('SELECT session_id FROM conversation_bindings').get().session_id;
  assert.equal(ledger.sessionUsage(before).turns,2);
  ledger.receive([event('r3')]);
  await dispatcher.tick(); // 2 轮 > 1，换会话后提交
  const after=ledger.db.prepare('SELECT session_id FROM conversation_bindings').get().session_id;
  assert.notEqual(after,before);
  assert.equal(owned.size,2);
  assert.equal(ledger.sessionUsage(before).turns,2);
  assert.equal(ledger.sessionUsage(after).turns,1);
  assert.match(submitted[2],/【之前聊过的（只是背景，不要逐条复述）】\n\d\d:\d\d 对方说「今天谁在」，她回「在」/u);
  assert.match(submitted[2],/【开场补课：这是这个群刚才的发言，最后一条之后才是现在要回的】/u);
  assert.match(submitted[2],/今天谁在/u);
  await dispatcher.tick(); // r3 进入 ready
  assert.equal(ledger.db.prepare("SELECT COUNT(*) AS n FROM outbox WHERE event_id='wxdb:r3'").get().n,1);
});

test('轮转关掉时不换会话，正文里没有开场补课',async t=>{
  const {ledger,dispatcher,submitted,owned}=fixture(t,{sessionRotation:{enabled:false,maxTurns:1,maxChars:60000,summaryEvery:30}});
  for(const id of ['s1','s2','s3']){
    ledger.receive([event(id)]);
    await dispatcher.tick();await dispatcher.tick();
  }
  assert.equal(owned.size,1);
  assert.equal(submitted.length,3);
  assert.doesNotMatch(submitted[2],/开场补课/u);
});

test('预算不够时把更早的群消息压成一行，而不是直接丢掉',async t=>{
  const rows=Array.from({length:4},(_,index)=>event('q'+index,{text:'很长的一段群聊内容'.repeat(6)}));
  const {ledger,dispatcher}=fixture(t,{sessionRotation:{enabled:true},groupContextTurns:4,groupContextChars:40});
  ledger.receive(rows);
  const text=dispatcher.groupHistory('123@chatroom',{turns:4,chars:40});
  assert.match(text,/【更早的对话（已压缩）】/u);
  const off=fixture(t,{sessionRotation:{enabled:false},groupContextTurns:4,groupContextChars:40});
  off.ledger.receive(rows.map(row=>({...row})));
  const plain=off.dispatcher.groupHistory('123@chatroom',{turns:4,chars:40});
  assert.doesNotMatch(plain,/更早的对话/u);
});

test('上下文 token 估算与 maxContextTokens 轮转及收尾交接重灌',()=>{
  assert.equal(estimateContextTokens({turns:10,chars:1000}),2450);
  assert.equal(estimateContextTokens({turns:10,chars:1000,tokens:42000}),42000);
  const cfg=normalizeSessionRotation({enabled:true,maxTurns:200,maxChars:400000,maxContextTokens:50000});
  assert.equal(sessionNeedsRotation({turns:5,chars:20000,tokens:50001},cfg),'tokens');
  assert.equal(sessionNeedsRotation({turns:5,chars:20000,tokens:50001},{...cfg,maxContextTokens:0}),null);
  const handoff=buildReplay({summary:'聊过猫',closureSummary:'先晚安了',nextOpening:'明天问猫条到了没'});
  assert.match(handoff,/上段收尾：先晚安了[\s\S]*下次接法：明天问猫条到了没/u);
});

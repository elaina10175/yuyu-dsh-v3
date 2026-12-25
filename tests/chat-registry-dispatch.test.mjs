// dev.63：一个微信聊天一个 DSH 会话。
// 这里锁住自动发现链路的四条约定：
//   1. 登记簿里有、但没建过会话的聊天，第一条消息就把它建成 DSH 会话；
//   2. 会话标题按聊天名命名（宿主侧 rename）；
//   3. 新聊天默认不回应：消息标 ignored，但会话照样建好；
//   4. 面板逐条打开后才开始生成回复。
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {Ledger} from '../src/delivery/ledger.js';
import {ChatRegistry} from '../src/delivery/chat-registry.js';
import {TextDispatcher} from '../src/harness/text-dispatcher.js';

const now=()=>1_000_000;
const event=(id,over={})=>({
  version:1,eventId:'wxdb:'+id,accountId:'account',generation:'epoch',chatType:'private',
  chatId:'wxid_new',senderId:'wxid_new',sourceCursor:id,sentAt:now()-1000,
  kind:'text',text:'在吗',...over,
});

function fixture(t,{seeds=[],discovered=[]}={}){
  const dir=mkdtempSync(path.join(tmpdir(),'yuyu-registry-'));
  const ledger=new Ledger(path.join(dir,'host.sqlite'));
  const registry=new ChatRegistry({ledger,accountId:'account',generation:'epoch',seeds});
  registry.upsertDiscovered(discovered);
  let counter=0;
  const created=[];
  const renamed=[];
  const submitted=[];
  // 第一轮返回 absent（调度器据此 submit），submit 之后才给 ready——和真实宿主一致。
  const fed=new Set();
  const sessionsFor=preset=>({
    preset,
    async createInWorkspace(){const id=preset+'-session-'+(++counter);created.push({preset,sessionId:id});return id;},
    async belongsTo(){return true;},
    async final(sessionId,requestId){
      if(!fed.has(requestId))return {status:'absent'};
      return {status:'ready',turnId:'turn-'+preset,text:'收到'};
    },
    async submit({requestId,text}){submitted.push({preset,requestId,text});fed.add(requestId);},
  });
  const dispatcher=new TextDispatcher({
    ledger,sessions:sessionsFor('yuyu-v3'),groupSessions:sessionsFor('yuyu-v3-group-test'),
    regularGroupSessions:sessionsFor('yuyu-v3-group'),
    workspace:{id:'ws'},accountId:'account',generation:'epoch',peers:[],registry,
    renameSession:async(sessionId,title)=>{renamed.push({sessionId,title});},
    signal:new AbortController().signal,now,replyTtlMs:600000,maxAgeMs:60000,
  });
  t.after(()=>{ledger.close();rmSync(dir,{recursive:true,force:true});});
  return {ledger,registry,dispatcher,created,renamed,submitted};
}

const bindings=ledger=>ledger.listBindings('account','epoch');
const inboxState=(ledger,id)=>ledger.db.prepare('SELECT state FROM inbox WHERE event_id=?').get('wxdb:'+id)?.state;

test('新发现的私聊默认不回应，但照样建出以聊天名命名的会话',async t=>{
  const {ledger,dispatcher,created,renamed,submitted}=fixture(t,{discovered:[
    {chatId:'wxid_new',chatType:'private',displayName:'新朋友'},
  ]});
  ledger.receive([event('n1')]);
  await dispatcher.tick();
  assert.equal(inboxState(ledger,'n1'),'ignored');
  assert.equal(submitted.length,0,'默认不回不应提交任何回合');
  assert.equal(created.length,1,'一个聊天要有一个会话');
  assert.equal(created[0].preset,'yuyu-v3','私聊走私聊 preset');
  assert.deepEqual(bindings(ledger).map(row=>[row.chat_id,row.session_id]),[['wxid_new',created[0].sessionId]]);
  assert.deepEqual(renamed,[{sessionId:created[0].sessionId,title:'新朋友'}]);
});

test('打开回应之后同一条聊天开始生成回复，且不会重复建会话',async t=>{
  const {ledger,registry,dispatcher,created,submitted}=fixture(t,{discovered:[
    {chatId:'wxid_new',chatType:'private',displayName:'新朋友'},
  ]});
  registry.setReplying('private','wxid_new',true);
  ledger.receive([event('n2')]);
  // 第一轮：建会话 + 提交回合；第二轮：拿到 ready 入队。
  await dispatcher.tick();
  await dispatcher.tick();
  assert.equal(created.length,1);
  assert.equal(submitted.length,1);
  assert.equal(submitted[0].preset,'yuyu-v3');
  assert.equal(ledger.db.prepare("SELECT count(*) n FROM conversation_bindings").get().n,1,'重跑不能建第二个会话');
});

test('发现上报晚于消息：就地补登记，会话不漏建',async t=>{
  const {ledger,registry,dispatcher,created,renamed}=fixture(t);
  ledger.receive([event('late',{chatName:'迟到的人'})]);
  await dispatcher.tick();
  // 登记簿里立刻出现这条聊天，默认不回。
  const chat=registry.get('wxid_new');
  assert.ok(chat,'消息先到时也要登记');
  assert.equal(chat.replying,false);
  assert.equal(created.length,1);
  assert.deepEqual(renamed.map(r=>r.title),['迟到的人']);
  assert.equal(inboxState(ledger,'late'),'ignored');
});

test('群聊走常规群 preset，建出来的会话同样按群名命名',async t=>{
  const {ledger,dispatcher,created,renamed}=fixture(t,{discovered:[
    {chatId:'555@chatroom',chatType:'group',displayName:'遛鱼',groupMode:'regular'},
  ]});
  ledger.receive([event('g1',{chatType:'group',chatId:'555@chatroom',senderId:'wxid_friend',mentionedSelf:false})]);
  await dispatcher.tick();
  assert.equal(created.length,1);
  assert.equal(created[0].preset,'yuyu-v3-group','常规群用常规群 preset');
  assert.deepEqual(renamed,[{sessionId:created[0].sessionId,title:'遛鱼'}]);
});

test('没有登记簿时保持老行为：不认识的聊天既不建会话也不改状态之外的东西',async t=>{
  const dir=mkdtempSync(path.join(tmpdir(),'yuyu-legacy-'));
  const ledger=new Ledger(path.join(dir,'host.sqlite'));
  const created=[];
  const dispatcher=new TextDispatcher({
    ledger,sessions:{async createInWorkspace(){created.push(1);return 's1';},async final(){return {status:'ready',turnId:'t',text:'x'};}},
    workspace:{id:'ws'},accountId:'account',generation:'epoch',
    peers:[{chatType:'private',chatId:'wxid_known',displayName:'认识的',focusPolicy:'background-only'}],
    signal:new AbortController().signal,now,replyTtlMs:600000,maxAgeMs:60000,
  });
  t.after(()=>{ledger.close();rmSync(dir,{recursive:true,force:true});});
  ledger.receive([event('x1',{chatId:'wxid_unknown',senderId:'wxid_unknown'})]);
  await dispatcher.tick();
  assert.equal(ledger.db.prepare('SELECT state FROM inbox').get().state,'ignored');
  assert.equal(created.length,0,'老模式不为白名单外的聊天建会话');
  assert.equal(ledger.db.prepare('SELECT count(*) n FROM conversation_bindings').get().n,0);
});

test('删掉或明确降级旧主人后重新发现，不恢复身份且取消未执行任务', t => {
  const ledger = new Ledger(':memory:');
  t.after(() => ledger.close());
  const peer = (chatId, isMaster = true) => ({chatType:'private', chatId, isMaster});
  for (const explicit of [true, false]) {
    const binding = {accountId:'account', generation:String(explicit)};
    const seed = seeds => new ChatRegistry({...binding, ledger, seeds, now});
    seed([peer('A')]);
    const eventId = 'proactive:greeting:' + explicit;
    ledger.receiveProactive(event(eventId, {...binding, eventId, chatId:'A', origin:'proactive', senderId:'account',
      proactiveKind:'morning-greeting', sourceCursor:eventId}));
    ledger.enqueue({eventId, sessionId:'s', turnId:eventId, texts:['早安'], expiresAt:now()+5000});
    const leased = ledger.claim('account',now(),1000,binding.generation);
    const peers = explicit ? [peer('A',false),peer('B')] : [peer('B')];
    const registry = seed(peers);
    registry.upsertDiscovered([peer('A')]);
    assert.deepEqual(seed(peers).list().filter(p=>p.isMaster).map(p=>p.chatId), ['B']);
    assert.equal(ledger.status(leased.command_id).status,'cancelled');
    assert.throws(()=>ledger.executing(leased.command_id,leased.lease_id,now()),/租约失效/);
    assert.equal(ledger.claim('account',now(),1000,binding.generation),null);
    assert.equal(ledger.origin(leased.command_id).chatId,'A');
  }
});

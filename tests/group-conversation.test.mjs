import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Ledger } from '../src/delivery/ledger.js';
import { WechatMemoryBoundary } from '../src/adapters/wechat/memory-boundary.js';
import { TextDispatcher } from '../src/harness/text-dispatcher.js';
import { IdentityService } from '../src/core/identity.js';
import { MemoryPolicy } from '../src/core/policy.js';
import { MemoryStore } from '../src/memory/store.js';
import { DialogueArchive } from '../src/memory/dialogue.js';

test('连续群聊读取本群最近100条，并提供12条新消息与4条已读前文',t=>{
  const dir=mkdtempSync(path.join(tmpdir(),'yuyu-conversation-'));
  const ledger=new Ledger(path.join(dir,'host.sqlite'));
  const transportFile=path.join(dir,'transport.sqlite');
  const transport=new DatabaseSync(transportFile);
  t.after(()=>{transport.close();ledger.close();});
  transport.exec('CREATE TABLE observations(source_id TEXT PRIMARY KEY,payload TEXT,hash TEXT)');
  const id=n=>'wxdb:'+n.toString(16).padStart(64,'0');
  const policy={revision:'policy-1:1',resolveWechat:event=>event,authorizeSameConversationSource:()=>true,sourceIsRevoked:()=>false};
  const boundary=new WechatMemoryBoundary({ledger,policy,accountId:'account',generation:'epoch',transportFile});
  const insert=transport.prepare('INSERT INTO observations VALUES (?, ?, ?)');
  for(let n=1;n<=120;n++)insert.run(id(n),JSON.stringify({sourceId:id(n),accountId:'account',generation:'epoch',chatId:'group@chatroom',chatType:'group',
    disposition:'text',sourceType:'文本',senderId:'member-'+n%3,sentAt:n*1000,text:'发言-'+n,sourceCursor:JSON.stringify({shard:'fixture',localId:n})}),'fixture');
  insert.run(id(999),JSON.stringify({accountId:'account',generation:'epoch',chatId:'other@chatroom',chatType:'group',sourceType:'文本',disposition:'text',sentAt:120000,text:'别的群'}),'fixture');
  const dispatcher=new TextDispatcher({ledger,sessions:{},workspace:{id:'ws'},accountId:'account',generation:'epoch',
    peers:[{chatId:'group@chatroom',chatType:'group',groupMode:'regular',replying:true}],signal:new AbortController().signal,
    boundary,groupChat:{enabled:true,continuous:true},now:()=>122000});
  boundary.recordSession('session');
  boundary.track(id(201),'session',[id(104),id(105),id(106),id(107)]);
  const sources=new Set();
  const snapshot=dispatcher.conversationSnapshot('group@chatroom',{beforeSentAt:121000,sessionId:'session',sourceIds:sources});
  assert.equal(sources.size,16);
  assert.match(snapshot,/发言-120/);
  assert.match(snapshot,/发言-104/);
  assert.doesNotMatch(snapshot,/发言-1\D|别的群/);
  assert.equal(dispatcher.conversationRows('group@chatroom').length,100);
  const event={version:1,eventId:id(200),accountId:'account',generation:'epoch',chatId:'group@chatroom',chatType:'group',senderId:'member-1',sentAt:121000,text:'当前问题',kind:'text',sourceCursor:JSON.stringify({shard:'fixture',localId:200})};
  ledger.receive([event]);
  ledger.db.prepare('INSERT INTO event_work(event_id,session_id,request_id,created_at,expires_at) VALUES (?,?,?,?,?)').run(event.eventId,'session','request',121000,200000);
  boundary.recordTurn(event.eventId,policy.revision);
  const page=dispatcher.groupRecent('session',{offset:90,limit:10});
  assert.equal(page.items.length,10);
  assert.equal(page.hasMore,false);
  assert.match(page.items[0].text,/发言-21/);
  assert.equal(boundary.dependencies(event.eventId).length,10);
  assert.throws(()=>dispatcher.groupRecent('different-session',{}),/来源已失效/);
});

test('常规群按需查同群记忆，预算为零时不自动带人物卡',async t=>{
  const ledger=new Ledger(':memory:');
  t.after(()=>ledger.close());
  const now=100_000;
  const accountId='account',generation='epoch',chatId='group@chatroom';
  const peer={chatId,chatType:'group',groupMode:'regular',replying:true,members:{member:'群友甲'}};
  const recalled=[];
  const revoked=new Set();
  const boundary=new WechatMemoryBoundary({ledger,accountId,generation,policy:{
    revision:'current:1',resolveWechat:event=>event,authorizeSameConversationSource:()=>true,sourceIsRevoked:id=>revoked.has(id),
  }});
  const id=n=>'wxdb:'+String(n).padStart(64,'0');
  const event=(n,text,chat=chatId)=>({version:1,accountId,generation,chatId:chat,chatType:'group',
    senderId:'member',eventId:id(n),sourceCursor:JSON.stringify({shard:'fixture',localId:n}),kind:'text',sentAt:now,text,
    mentionedSelf:n===4});
  const source=(event,text)=>({platform:'wechat',accountId,chatType:'group',chatId:event.chatId,
    subject:event.senderId,sourceEventId:event.eventId,text});
  const own=event(1,'本群周五画画'),foreign=event(2,'别群的计划','other@chatroom'),removed=event(3,'撤回的安排');
  const active=event(4,'@羽羽 你还记得我们之前约的什么吗？');
  revoked.add(removed.eventId);
  ledger.receive([own,foreign,removed,active]);
  ledger.db.prepare("UPDATE inbox SET state='ignored'").run();
  ledger.db.prepare("UPDATE inbox SET state='processing' WHERE event_id=?").run(active.eventId);
  ledger.db.prepare('INSERT INTO event_work(event_id,session_id,request_id,created_at,expires_at) VALUES (?,?,?,?,?)')
    .run(active.eventId,'session','request',now,now+5000);
  ledger.db.prepare('INSERT INTO conversation_bindings VALUES (?,?,?,?,?,?,?)')
    .run('binding',accountId,generation,'group',chatId,'ws','session');
  boundary.recordSession('session');boundary.recordTurn(active.eventId,boundary.revision);
  const memory={
    personCardText(){return '旧版自动人物卡';},
    async recallForGroup(_event,_session,options){
      recalled.push(options);
      return {items:[source(own,own.text),source(foreign,foreign.text),source(removed,removed.text),source(active,active.text)]};
    },
  };
  const session={activeTurn:(_session,request,call)=>request==='request'&&call.id==='real-call'?'1':null};
  const dispatcher=new TextDispatcher({ledger,regularGroupSessions:session,workspace:{id:'ws'},accountId,generation,
    peers:[peer],boundary,memory,memoryGroup:true,memoryGroupRecallCharacters:0,historyRecall:true,groupToolReplies:true,
    crossTalk:{mode:'off'},signal:new AbortController().signal,now:()=>now});
  assert.doesNotMatch(dispatcher.turnBody(event(8,'今天好冷'),true),/旧版自动人物卡|本群相关记忆/u);
  assert.equal(recalled.length,0);
  const call={id:'real-call',name:'yuyu_group_recall'};
  assert.throws(()=>dispatcher.groupAction('other-session','recall',{query:'周五'},call),/没有可操作/u);
  const result=await dispatcher.groupAction('session','recall',{query:'周五'},call);
  assert.equal(recalled[0].scopeOnly,true);
  assert.equal(recalled[0].archive,true);
  assert.equal(result.text,'【本群旧事】\n- 群友甲：本群周五画画');
  assert.deepEqual(boundary.dependencies(active.eventId).map(proof=>proof.sourceEventId),[own.eventId]);
});

const groupId='batch@chatroom';
const accountId='account',generation='epoch';
function batchEvent(n,sentAt,text,over={}){
  return {version:1,accountId,generation,chatId:'friend',chatType:'private',senderId:'friend',
    eventId:'wxdb:'+n.toString(16).padStart(64,'0'),sourceCursor:JSON.stringify({shard:'fixture',localId:n,sortSeq:String(n)}),
    sentAt,kind:'text',text,...over};
}
function batchFixture(t,{continuous=false,groupChat={}}={}){
  const dir=mkdtempSync(path.join(tmpdir(),'yuyu-batch-'));
  const file=path.join(dir,'host.sqlite');
  const turns=new Map();
  let now=100_000,ledger,dispatcher,controller,createdSessions=0;
  const reply='我看了你前面那几句话，我觉得可以先把第一件事做完，这样后面的步骤会好安排一些。'
    +'如果你待会还有空，也可以把第二件事的细节一并发我，我帮你看看哪里需要提前准备。'
    +'等我们把需要准备的东西列清楚，再一起约时间就比较容易了。';
  function restart(){
    controller?.abort();
    ledger?.close();
    ledger=new Ledger(file);
    controller=new AbortController();
    const boundary=new WechatMemoryBoundary({ledger,accountId,generation,policy:{
      revision:'1',resolveWechat:event=>event,authorizeSameConversationSource:()=>true,sourceIsRevoked:()=>false,
    }});
    const peerSessions={
      async createInWorkspace(){return 'session-'+(++createdSessions);},
      async final(_sessionId,requestId){return turns.get(requestId)?.final??{status:'absent'};},
      async submit(request){
        const turnId='turn-'+(turns.size+1);
        turns.set(request.requestId,{...request,final:{status:'ready',turnId,text:reply}});
        if(request.text.includes('【本轮操作】'))dispatcher.groupAction(request.sessionId,'send',{text:reply},{id:'send'});
      },
      activeTurn(_sessionId,requestId){return turns.get(requestId)?.final.turnId;},
    };
    dispatcher=new TextDispatcher({ledger,accountId,generation,workspace:{id:'ws'},signal:controller.signal,
      sessions:peerSessions,regularGroupSessions:peerSessions,now:()=>now,batchReplies:true,deferGroupContext:true,
      groupToolReplies:true,sparseGroupCapture:true,boundary,crossTalk:{mode:'off'},groupChat:{continuous,maxBubbles:3,...groupChat},
      peers:[{chatId:'friend',chatType:'private',replying:true},{chatId:groupId,chatType:'group',groupMode:'regular',replying:true}]});
  }
  restart();
  t.after(()=>{controller.abort();ledger.close();rmSync(dir,{recursive:true,force:true});});
  return {
    turns,restart,get ledger(){return ledger;},get dispatcher(){return dispatcher;},get createdSessions(){return createdSessions;},
    async tick(at){now=at;await dispatcher.tick();},
    receive(at,...events){now=at;ledger.receive(events,at);},
    admit(at,event){now=at;return dispatcher.groupAdmission.admit([event]);},
  };
}

test('私聊 1.5 秒合并三句，重启和事件重投不新开回合，窗口后的消息另起一轮',async t=>{
  const f=batchFixture(t);
  const events=[batchEvent(1,100_000,'我刚办完事'),batchEvent(2,100_500,'等会去取快递'),batchEvent(3,101_000,'你晚点有空吗')];
  f.receive(100_000,events[0]);
  f.receive(100_500,events[1]);
  f.restart();
  f.receive(101_000,events[1],events[2]);
  await f.tick(101_499);
  assert.equal(f.turns.size,0);
  f.receive(101_500,batchEvent(4,101_500,'还有一件新鲜事'));
  await f.tick(101_500);
  const [first]=f.turns.values();
  assert.match(first.text,/我刚办完事\n等会去取快递\n你晚点有空吗/u);
  assert.doesNotMatch(first.text,/还有一件新鲜事/u);
  assert.deepEqual(JSON.parse(f.ledger.db.prepare('SELECT batch_source_ids FROM event_work').get().batch_source_ids),events.slice(1).map(e=>e.eventId));
  f.restart();
  await f.tick(101_501);
  assert.equal(f.turns.size,1);
  assert.equal(f.ledger.db.prepare('SELECT count(*) n FROM outbox').get().n,3);
  await f.tick(103_000);
  assert.equal(f.turns.size,2);
  assert.equal(f.createdSessions,1);
});

test('私聊遇到明显的记忆命令和图片时单独提交',async t=>{
  const f=batchFixture(t);
  f.receive(100_000,batchEvent(1,100_000,'晚上好'));
  f.receive(101_000,batchEvent(2,101_000,'记住：晚上八点开会'));
  f.receive(102_000,batchEvent(3,102_000,'[图片]',{kind:'image',media:{error:'fixture'}}));
  await f.tick(104_000);
  await f.tick(104_001);
  await f.tick(104_002);
  await f.tick(104_003);
  await f.tick(104_004);
  const submitted=[...f.turns.values()].map(turn=>turn.text);
  assert.equal(submitted.length,3);
  assert.match(submitted[0],/【现在】[\s\S]*\n\n晚上好$/u);
  assert.match(submitted[1],/【现在】[\s\S]*\n\n记住：晚上八点开会$/u);
  assert.match(submitted[2],/【现在】[\s\S]*\n\n\[图片\]$/u);
  for(const text of submitted)assert.doesNotMatch(text,/对方连发的消息/u);
  assert.doesNotMatch(submitted[0],/记住：晚上八点开会|\[图片\]/u);
  assert.doesNotMatch(submitted[1],/晚上好|\[图片\]/u);
  assert.doesNotMatch(submitted[2],/晚上好|记住：晚上八点开会/u);
});

test('稀疏群在 2.2 秒窗内合并消息，窗内 @ 升级主消息，补充文字不单独触发',async t=>{
  const f=batchFixture(t,{groupChat:{enabled:true,freeChatChance:1}});
  const group=(n,at,text,extra={})=>batchEvent(n,at,text,{chatId:groupId,chatType:'group',senderId:'member',...extra});
  const active=group(1,100_000,'我有一件事情想和大家说一下',{groupTrigger:'sample'});
  const supplement=group(2,100_600,'其实我刚刚想起来，还有一段没说');
  const direct=group(3,101_200,'@羽羽 这件事你觉得怎么样',{groupTrigger:'mention',mentionedSelf:true});
  const late=group(4,102_200,'@羽羽 另一个问题',{groupTrigger:'mention',mentionedSelf:true});
  assert.equal(f.dispatcher.groupAdmission.batchWindow(groupId),null);
  assert.equal(f.dispatcher.groupAdmission.includes(supplement),false);
  assert.deepEqual(f.admit(100_000,active),[active.eventId]);
  f.receive(100_000,active);
  const context={...supplement,groupTrigger:'context',groupAnchorId:active.eventId};
  assert.deepEqual(f.dispatcher.groupAdmission.batchWindow(groupId),{anchorId:active.eventId,sentAt:100_000,until:102_200});
  assert.equal(f.dispatcher.groupAdmission.includes(context),true);
  f.receive(100_600,context);
  assert.deepEqual(f.admit(101_200,direct),[direct.eventId]);f.receive(101_200,direct);
  await f.tick(102_199);
  assert.equal(f.turns.size,0);
  assert.deepEqual(f.admit(102_200,late),[late.eventId]);f.receive(102_200,late);
  await f.tick(102_200);
  const work=f.ledger.db.prepare('SELECT event_id,batch_source_ids FROM event_work').get();
  assert.equal(work.event_id,direct.eventId);
  assert.deepEqual(JSON.parse(work.batch_source_ids),[active.eventId,supplement.eventId]);
  const [first]=f.turns.values();
  assert.match(first.text,/我有一件事情[^\n]+\n[^\n]+其实我刚刚想起来[^\n]+\n[^\n]+点名你，请优先回答[^\n]+这件事你觉得怎么样/u);
  assert.doesNotMatch(first.text,/另一个问题/u);
  await f.tick(102_201);
  assert.equal(f.ledger.db.prepare('SELECT count(*) n FROM outbox').get().n,3);
  await f.tick(103_199);
  assert.equal(f.turns.size,1);
  await f.tick(103_200);
  assert.equal(f.turns.size,2);
  assert.equal(f.createdSessions,1);
});

test('连续群聊经真实 MemoryPolicy 读取现场并合并 @ 后的追发消息，支持 wait 工具续等',async t=>{
  const dir=mkdtempSync(path.join(tmpdir(),'yuyu-continuous-real-policy-'));
  const ledger=new Ledger(path.join(dir,'host.sqlite'));
  const transportFile=path.join(dir,'transport.sqlite');
  const transport=new DatabaseSync(transportFile);
  const store=new MemoryStore(path.join(dir,'memory.sqlite'),path.join(dir,'revocations.sqlite'),{now:()=>100_000});
  t.after(()=>{store.close();transport.close();ledger.close();rmSync(dir,{recursive:true,force:true});});
  transport.exec('CREATE TABLE observations(source_id TEXT PRIMARY KEY,payload TEXT,hash TEXT)');

  const identity=new IdentityService(store.journal);
  const policy=new MemoryPolicy({store,identity});
  const boundary=new WechatMemoryBoundary({ledger,policy,accountId,generation,transportFile});
  let now=100_500;
  const turns=new Map();
  let createdSessions=0;
  const peerSessions={
    async createInWorkspace(){return 'session-'+(++createdSessions);},
    async final(_sessionId,requestId){
      const turn=turns.get(requestId);
      return turn?{status:'pending',turnId:turn.turnId}:{status:'absent'};
    },
    async submit(request){
      const turnId='turn-'+(turns.size+1);
      turns.set(request.requestId,{...request,turnId});
    },
    activeTurn(_sessionId,requestId){return turns.get(requestId)?.turnId??null;},
  };
  const peer={chatId:groupId,chatType:'group',groupMode:'regular',replying:true,members:{member:'群友甲'}};
  const dispatcher=new TextDispatcher({
    ledger,accountId,generation,workspace:{id:'ws'},signal:new AbortController().signal,
    sessions:peerSessions,regularGroupSessions:peerSessions,now:()=>now,
    batchReplies:true,deferGroupContext:true,groupToolReplies:true,sparseGroupCapture:true,
    boundary,crossTalk:{mode:'off'},groupChat:{enabled:true,continuous:true,maxBubbles:3},
    peers:[peer],
  });

  const makeMsg=(localId,sentAt,text,extra={})=>({
    version:1,accountId,generation,chatId:groupId,chatType:'group',senderId:'member',
    eventId:'wxdb:'+localId.toString(16).padStart(64,'0'),
    sourceCursor:JSON.stringify({shard:'message\\message_0.db',localId,sortSeq:String(sentAt)}),
    sentAt,kind:'text',text,...extra,
  });
  const insertObs=transport.prepare('INSERT INTO observations VALUES (?, ?, ?)');
  const putObs=msg=>insertObs.run(msg.eventId,JSON.stringify({
    version:1,sourceId:msg.eventId,accountId,generation,chatId:groupId,chatType:'group',
    disposition:'text',sourceType:'文本',senderId:msg.senderId,sentAt:msg.sentAt,text:msg.text,
    sourceCursor:msg.sourceCursor,shard:'message\\message_0.db',localId:JSON.parse(msg.sourceCursor).localId,
    sortSeq:String(msg.sentAt),
  }),'fixture');

  const earlier=makeMsg(8,95_000,'刚才在说晚饭吃什么');
  const sameSecondEarlier=makeMsg(9,100_000,'同秒更早那句别混进来');
  const mention=makeMsg(10,100_000,'@羽羽 帮我看下',{groupTrigger:'mention',mentionedSelf:true});
  const followup=makeMsg(11,101_000,'还有第二句补充信息');
  for(const msg of [earlier,sameSecondEarlier,mention,followup])putObs(msg);

  now=100_500;
  assert.deepEqual(dispatcher.groupAdmission.admit([mention]),[mention.eventId]);
  ledger.receive([mention],100_500);

  now=101_499;
  await dispatcher.tick();
  assert.equal(turns.size,0);

  now=101_500;
  await dispatcher.tick();
  assert.equal(turns.size,1);

  const [first]=turns.values();
  assert.match(first.text,/【群聊现场】[\s\S]*刚才在说晚饭吃什么/u);
  assert.match(first.text,/【同一轮群消息，按发送顺序】[\s\S]*@羽羽 帮我看下[\s\S]*还有第二句补充信息/u);
  assert.doesNotMatch(first.text,/同秒更早那句别混进来/u);

  const work=ledger.db.prepare('SELECT session_id,batch_source_ids FROM event_work WHERE event_id=?').get(mention.eventId);
  assert.deepEqual(JSON.parse(work.batch_source_ids),[followup.eventId]);
  const proofs=boundary.dependencies(mention.eventId);
  assert.ok(Array.isArray(proofs));
  assert.ok(proofs.some(p=>p.sourceEventId===followup.eventId));

  const late=makeMsg(12,104_000,'又想到一条晚到的补充');
  putObs(late);
  now=104_500;
  const waited=await dispatcher.groupAction(work.session_id,'wait',{seconds:1},{id:'wait-call',name:'yuyu_group_wait'});
  assert.equal(waited.items.length,1);
  assert.equal(waited.items[0].eventId,late.eventId);
  assert.equal(waited.items[0].text,'又想到一条晚到的补充');
  assert.equal('sourceCursor' in waited.items[0],false);

  const waitedAgain=await dispatcher.groupAction(work.session_id,'wait',{seconds:1},{id:'wait-call',name:'yuyu_group_wait'});
  assert.deepEqual(waitedAgain.items,[]);
});

test('批处理默认等待时间保留未说完句子的延长窗口', async () => {
  const { looksLikeUnfinished, computeBatchWaitMs } = await import('../src/harness/batch-collector.js');
  const { groupBatchWait } = await import('../src/harness/group-capture.js');
  assert.equal(looksLikeUnfinished('@羽羽'), true);
  assert.equal(looksLikeUnfinished('@羽羽 等一下，'), true);
  assert.equal(looksLikeUnfinished('@羽羽 帮我看下'), false);
  assert.equal(looksLikeUnfinished('@羽羽 另一个问题'), false);
  assert.equal(computeBatchWaitMs({ chatType: 'private', text: 'Fixture question?' }), 1500);
  assert.equal(computeBatchWaitMs({ chatType: 'private', text: 'Synthetic message,' }), 3000);
  assert.equal(computeBatchWaitMs({ chatType: 'group', text: 'Fixture question?' }), 2200);
  assert.equal(computeBatchWaitMs({ chatType: 'group', mentionedSelf: true, text: '@fixture' }), 3000);
  assert.equal(computeBatchWaitMs({ chatType: 'group', mentionedSelf: true, text: '@fixture Test question?' }), 1000);
  assert.equal(groupBatchWait(false), 2200);
  assert.equal(groupBatchWait(true), 1000);
  assert.equal(groupBatchWait(true, true), 3000);
});

function continuousRegressionFixture(t, options = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'yuyu-cont-fix-'));
  const ledger = new Ledger(path.join(dir, 'host.sqlite'));
  const controller = new AbortController();
  const transportFile = path.join(dir, 'transport.sqlite');
  const transport = new DatabaseSync(transportFile);
  const store = new MemoryStore(path.join(dir, 'memory.sqlite'), path.join(dir, 'revocations.sqlite'), { now: () => 100_000 });
  t.after(() => { controller.abort(); store.close(); transport.close(); ledger.close(); rmSync(dir, { recursive: true, force: true }); });
  transport.exec('CREATE TABLE observations(source_id TEXT PRIMARY KEY,payload TEXT,hash TEXT)');
  let now = 100_000;
  const turns = new Map();
  let createdSessions = 0;
  const identity = new IdentityService(store.journal);
  const policy = new MemoryPolicy({ store, identity });
  const boundary = new WechatMemoryBoundary({ ledger, policy, accountId, generation, transportFile });
  const peerSessions = {
    async createInWorkspace() { return 'session-' + (++createdSessions); },
    async final(_sessionId, requestId) {
      const turn = turns.get(requestId);
      if (!turn) return { status: 'absent' };
      return turn.final ?? { status: 'pending', turnId: turn.turnId };
    },
    async submit(request) {
      const turnId = 'turn-' + (turns.size + 1);
      turns.set(request.requestId, { ...request, turnId });
    },
    async repairHistory(_sid, plan) {
      return plan?.preserve ? plan.requests.filter(r => r.safe).flatMap(r => r.requestIds) : [];
    },
    activeTurn(_sessionId, requestId) { return turns.get(requestId)?.turnId ?? null; },
  };
  const peer = { chatId: groupId, chatType: 'group', groupMode: 'regular', replying: true, members: { member: '群友甲', member2: '群友乙' } };
  const dispatcher = new TextDispatcher({
    ledger, accountId, generation, workspace: { id: 'ws' }, signal: controller.signal,
    sessions: peerSessions, regularGroupSessions: peerSessions, now: () => now,
    batchReplies: true, deferGroupContext: true, groupToolReplies: true, sparseGroupCapture: true,
    boundary, crossTalk: { mode: 'off' }, groupChat: { enabled: true, continuous: true, maxBubbles: 3 },
    closure: { enabled: true, cooldownMs: 600_000, requireNoOpenQuestion: true },
    peers: [peer, { chatId: 'friend', chatType: 'private', replying: true }],
    ...options,
  });
  const makeMsg = (localId, sentAt, text, extra = {}) => ({
    version: 1, accountId, generation, chatId: groupId, chatType: 'group', senderId: 'member',
    eventId: 'wxdb:' + localId.toString(16).padStart(64, '0'),
    sourceCursor: JSON.stringify({ shard: 'message\\message_0.db', localId, sortSeq: String(sentAt) }),
    sentAt, kind: 'text', text, ...extra,
  });
  const insertObs = transport.prepare('INSERT OR REPLACE INTO observations VALUES (?, ?, ?)');
  const putObs = msg => insertObs.run(msg.eventId, JSON.stringify({
    version: 1, sourceId: msg.eventId, accountId, generation, chatId: groupId, chatType: 'group',
    disposition: msg.kind === 'pat' ? 'pat' : msg.isSelf ? 'self' : 'text',
    sourceType: msg.kind === 'pat' ? '拍一拍' : '文本',
    senderId: msg.senderId, sentAt: msg.sentAt, text: msg.text,
    ...(msg.mentionedSelf === true ? { mentionedSelf: true } : {}),
    ...(msg.quoteToSelf === true ? { isQuote: true, quoteToSelf: true } : {}),
    sourceCursor: msg.sourceCursor, shard: 'message\\message_0.db',
    localId: JSON.parse(msg.sourceCursor).localId, sortSeq: String(msg.sentAt),
  }), 'fixture');
  return {
    ledger, transport, boundary, dispatcher, turns, makeMsg, putObs, peer, identity, policy, store,
    get now() { return now; },
    set now(value) { now = value; },
    async tick(at) { now = at; await dispatcher.tick(); },
    admit(at, ...events) { now = at; return dispatcher.groupAdmission.admit(events); },
  };
}

test('群工具提交到入箱只在轻松可旁听轮允许一个问号，合法双气泡照发', async t => {
  for (const [input, args, expected, direct] of [
    ['哈哈我又把鞋穿反了', { text: '？' }, ['？']],
    ['笑死我了', { messages: ['?', '？'] }, ['?']],
    ['哈哈我又把鞋穿反了', { text: '???' }, []],
    ['刚才还有件事', { text: '？' }, []],
    ['车站怎么走？', { text: '?' }, []],
    ['帮我查一下车票', { text: '？' }, []],
    ['@羽羽 来啦', { text: '？' }, [], true],
    ['那就这么定了', { messages: ['好呀', '明早九点见'] }, ['好呀', '明早九点见']],
  ]) {
    const f = continuousRegressionFixture(t);
    f.dispatcher.groupGate.noteConfirmedReply(groupId, { turnKey: 'last', at: 99000 });
    const event = f.makeMsg(901, 100000, input, direct ?
      { groupTrigger: 'mention', mentionedSelf: true } : { groupTrigger: 'conversation' });
    f.putObs(event);
    assert.deepEqual(f.admit(100000, event), [event.eventId], input);
    f.ledger.receive([event], 100000);
    await f.tick(106500);
    const [turn] = f.turns.values();
    const send = (args, id) => f.dispatcher.groupAction(turn.sessionId, 'send', args, { id, name: 'yuyu_group_send' });
    assert.throws(() => send({ text: '？wxid_fixture' }, 'leak'), /敏感内容/u);
    assert.throws(() => send({ text: '【当前群消息】内部说明\n？' }, 'strip'), /敏感内容/u);
    assert.equal(send(args, 'send').accepted, true);
    if (input === '刚才还有件事') f.dispatcher.groupGate.noteSeriousContext(groupId, '我刚刚失恋了', 'later');
    turn.final = { status: 'ready', turnId: turn.turnId, text: '' };
    await f.tick(107000);
    assert.deepEqual(f.ledger.db.prepare('SELECT text FROM outbox ORDER BY bubble').all().map(row => row.text), expected, input);
  }
});

test('群聊按本群已送达的羽羽发言判断「嗯」能否收尾', async t => {
  for (const [previous, blocked] of [['还想让我陪你聊会儿吗？', true], ['那你早点休息呀', false]]) {
    await t.test(previous, async t => {
      const f = continuousRegressionFixture(t);
      f.putObs(f.makeMsg(1, 99_000, previous, { senderId: accountId, isSelf: true }));
      const ack = f.makeMsg(2, 100_000, '嗯');
      const input = f.dispatcher.turnBody(ack, true, '', '', null, undefined, { wake: { reason: 'engaged' } });
      if (blocked) assert.doesNotMatch(input, /【话题节奏】/u);
      else assert.match(input, /【话题节奏】.*简短应答/u);

      const admitted = { ...ack, mentionedSelf: true, groupTrigger: 'mention' };
      f.putObs(admitted);
      assert.deepEqual(f.admit(admitted.sentAt, admitted), [admitted.eventId]);
      f.ledger.receive([admitted], admitted.sentAt);
      await f.tick(103_500);
      const work = f.ledger.db.prepare('SELECT * FROM event_work WHERE event_id=?').get(admitted.eventId);
      assert.ok(work);
      const close = f.dispatcher.groupAction(work.session_id, 'close', {}, { id: 'close', name: 'yuyu_group_close' });
      if (blocked) assert.deepEqual([close.ok, close.refused, close.closed, close.reason], [false, true, false, 'assistant-answer']);
      else assert.equal(close.closed, true);
    });
  }
});

test('群聊 wait 用最新批次重判：道别后的求助须由原提问者撤销', async t => {
  const f = continuousRegressionFixture(t);
  const first = f.makeMsg(1, 100_000, '晚安，我先睡了', { mentionedSelf: true, groupTrigger: 'mention' });
  f.putObs(first);
  f.admit(first.sentAt, first);
  f.ledger.receive([first], first.sentAt);
  await f.tick(103_500);
  const work = f.ledger.db.prepare('SELECT * FROM event_work WHERE event_id=?').get(first.eventId);
  const waitFor = async msg => {
    const waiting = f.dispatcher.groupAction(work.session_id, 'wait', { seconds: 1 },
      { id: 'wait-' + msg.eventId, name: 'yuyu_group_wait' });
    f.now = msg.sentAt;
    f.putObs(msg);
    const result = await waiting;
    assert.deepEqual(result.items.map(item => item.eventId), [msg.eventId]);
    assert.equal(result.closureHint, '');
    return result.closeBlocked;
  };
  const close = id => f.dispatcher.groupAction(work.session_id, 'close', {}, { id, name: 'yuyu_group_close' });
  assert.equal(await waitFor(f.makeMsg(2, 104_000, '先睡了，不过帮我查一下明天几点集合？')), true);
  assert.equal(close('question').reason, 'open-question');
  assert.equal(await waitFor(f.makeMsg(3, 104_500, '不用了', { senderId: 'member2' })), true);
  assert.equal(close('other-speaker').reason, 'open-question');
  assert.equal(await waitFor(f.makeMsg(4, 105_000, '不用查了')), false);
  assert.equal(close('original-speaker').closed, true);
});

test('Fix 1a: 发气泡与处理期间非 @ 续聊可排队等待发完后再合批，不抢后续准入且跳过已读来源', async t => {
  const f = continuousRegressionFixture(t);
  f.dispatcher.groupGate.noteConfirmedReply(groupId, { turnKey: 'warmup', at: 99_000 });
  const m1 = f.makeMsg(1, 100_000, '@羽羽 在不在', { groupTrigger: 'mention', mentionedSelf: true });
  f.putObs(m1);
  assert.deepEqual(f.admit(100_000, m1), [m1.eventId]);
  f.ledger.receive([m1], 100_000);
  await f.tick(103_000);
  assert.equal(f.turns.size, 1);

  const w1 = f.ledger.db.prepare('SELECT * FROM event_work WHERE event_id=?').get(m1.eventId);
  f.dispatcher.groupAction(w1.session_id, 'send', { text: '在呢怎么了' }, { id: 's1', name: 'yuyu_group_send' });
  const turn1 = [...f.turns.values()][0];
  f.turns.set(turn1.requestId, { ...turn1, final: { status: 'ready', turnId: turn1.turnId, text: '' } });
  const fakeSessions = f.dispatcher.regularGroupSessions;
  fakeSessions.final = async (_sid, reqId) => f.turns.get(reqId)?.final ?? { status: 'absent' };
  await f.tick(103_500);
  assert.equal(f.ledger.db.prepare("SELECT status FROM outbox WHERE event_id=?").get(m1.eventId).status, 'pending');

  // 发气泡期间（pending outbox），非 @ 续聊 msg2 必须被准入且只占位，msg3 折叠进观察表
  const m2 = f.makeMsg(2, 104_000, '我想问一下刚才那个问题', { groupTrigger: 'conversation' });
  const m3 = f.makeMsg(3, 105_000, '就是昨晚说到的方案', { groupTrigger: 'conversation' });
  f.putObs(m2); f.putObs(m3);
  assert.deepEqual(f.admit(104_000, m2), [m2.eventId]);
  f.ledger.receive([m2], 104_000);
  assert.deepEqual(f.admit(105_000, m3), [], '已有一条 pending received 准入时折叠后续非直接消息');

  // 发送期间即使过了 6 秒批窗（若仍在 outbox hold 内），也不会提前叠加发送
  await f.tick(106_000);
  assert.equal(f.turns.size, 1, 'outbox 未发完时不叠发非 @ 续聊');

  // 再晚到一条已单独准入但更靠后的 msg4（t=112_000），不能被 m2 抢走
  const alreadyRead = f.makeMsg(99, 104_200, '上一轮已消费过的观察');
  f.putObs(alreadyRead);
  f.boundary.track(m1.eventId, w1.session_id, [alreadyRead.eventId]);

  // 确认 m1 气泡发出，让 msg2 解锁并在同一会话派出
  const claimed = f.ledger.claim(accountId, 106_500);
  f.ledger.executing(claimed.command_id, claimed.lease_id, 106_600);
  f.ledger.result({
    commandId: claimed.command_id, leaseId: claimed.lease_id, status: 'confirmed',
    evidence: { kind: 'observed-self-message', messageId: 'wxdb:' + 'e'.repeat(64), accountId, generation, chatId: groupId, chatType: 'group', text: '在呢怎么了', observedAt: 106_700 },
  }, 106_700);

  await f.tick(110_500);
  assert.equal(f.turns.size, 2);
  const turn2 = [...f.turns.values()][1];
  assert.match(turn2.text, /我想问一下刚才那个问题[\s\S]*就是昨晚说到的方案/u);
  assert.doesNotMatch(turn2.text, /上一轮已消费过的观察/u);
});

test('Fix 1b: yuyu_group_wait 去重并防止吸收 @ 后误 skip/dive/close', async t => {
  const f = continuousRegressionFixture(t);
  const fakeSessions = f.dispatcher.regularGroupSessions;
  fakeSessions.final = async (_sid, reqId) => f.turns.get(reqId)?.final ?? { status: 'absent' };

  const m1 = f.makeMsg(10, 100_000, '大家好呀', { groupTrigger: 'conversation', senderId: 'member' });
  // 先让羽羽处于连续群聊互动窗口内（confirmed reply 激活 engagedUntil）
  f.dispatcher.groupGate.noteConfirmedReply(groupId, { turnKey: 'init', at: 99_000 });
  f.putObs(m1);
  assert.deepEqual(f.admit(100_000, m1), [m1.eventId]);
  f.ledger.receive([m1], 100_000);
  await f.tick(106_500);
  assert.equal(f.turns.size, 1);

  const w1 = f.ledger.db.prepare('SELECT * FROM event_work WHERE event_id=?').get(m1.eventId);
  // m2 已在 inbox(received)，m3 是后来单独进来的 @ 点名
  const m2 = f.makeMsg(11, 107_000, '顺带补一句普通话', { groupTrigger: 'conversation' });
  const m3 = f.makeMsg(12, 107_500, '@羽羽 直接点名问你', { groupTrigger: 'mention', mentionedSelf: true });
  f.putObs(m2); f.putObs(m3);
  assert.deepEqual(f.admit(107_000, m2), [m2.eventId]);
  assert.deepEqual(f.admit(107_500, m3), [m3.eventId]);
  f.ledger.receive([m2, m3], 107_500);

  f.now = 108_000;
  const wRes = await f.dispatcher.groupAction(w1.session_id, 'wait', { seconds: 1 }, { id: 'cw-1', name: 'yuyu_group_wait' });
  assert.deepEqual(wRes.items.map(i => i.eventId), [m2.eventId, m3.eventId]);
  assert.equal(f.ledger.db.prepare('SELECT state FROM inbox WHERE event_id=?').get(m2.eventId).state, 'skipped');
  assert.equal(f.ledger.db.prepare('SELECT state FROM inbox WHERE event_id=?').get(m3.eventId).state, 'skipped');
  const updatedWork = f.ledger.db.prepare('SELECT batch_source_ids FROM event_work WHERE event_id=?').get(m1.eventId);
  assert.deepEqual(JSON.parse(updatedWork.batch_source_ids), [m2.eventId, m3.eventId]);

  // 吸收了 @ 点名后，close / skip / dive 都必须被拒绝
  for (const [kind, args] of [['close', { summary: '结束' }], ['skip', {}], ['dive', {}]]) {
    const refused = f.dispatcher.groupAction(w1.session_id, kind, args, { id: 'c-' + kind, name: 'yuyu_group_' + kind });
    assert.equal(refused.ok, false);
    assert.equal(refused.refused, true);
  }

  // 完成第一轮发送后，m2/m3 已被 skipped，后续 tick 绝不重复触发第二轮
  f.dispatcher.groupAction(w1.session_id, 'send', { text: '收到啦这就看' }, { id: 'cs-1', name: 'yuyu_group_send' });
  const turn1 = [...f.turns.values()][0];
  f.turns.set(turn1.requestId, { ...turn1, final: { status: 'ready', turnId: turn1.turnId, text: '' } });
  await f.tick(109_000);
  await f.tick(115_000);
  assert.equal(f.turns.size, 1);
  assert.equal(f.ledger.db.prepare("SELECT status FROM outbox WHERE event_id=?").get(m1.eventId).status, 'pending');
});

test('Fix 1c & Fix 2: continuous 8 秒节流只拦 skipped，且 pat/直接点名穿透 outbox 与校验契约完整', async t => {
  const f = continuousRegressionFixture(t);
  // validateEvent / receive 拍一拍校验
  assert.throws(() => f.ledger.receive([
    f.makeMsg(22, 102_000, '错配', { kind: 'pat', patKind: 'bad', groupTrigger: 'pat', mentionedSelf: false }),
  ]), /无效拍一拍类型/u);
  assert.throws(() => f.ledger.receive([
    f.makeMsg(23, 102_000, '错触发', { kind: 'pat', patKind: 'call', groupTrigger: 'mention', mentionedSelf: true }),
  ]), /无效群消息触发类型/u);

  // 私聊拍一拍单独入站校验
  const privDir = mkdtempSync(path.join(tmpdir(), 'yuyu-priv-pat-'));
  const privLedger = new Ledger(path.join(privDir, 'host.sqlite'));
  t.after(() => { privLedger.close(); rmSync(privDir, { recursive: true, force: true }); });
  assert.doesNotThrow(() => privLedger.receive([
    f.makeMsg(21, 102_000, '拍一拍私聊', { chatType: 'private', chatId: 'friend', senderId: 'friend', kind: 'pat', patKind: 'call', groupTrigger: undefined }),
  ], 102_000));

  // 先让一个非 @ 消息进入 processing -> skipped（模拟模型主动跳过），触发 8s 静默冷却
  const s1 = f.makeMsg(30, 100_000, '有人吗', { groupTrigger: 'conversation' });
  f.dispatcher.groupGate.noteConfirmedReply(groupId, { turnKey: 'engage', at: 99_000 });
  f.putObs(s1);
  assert.deepEqual(f.admit(100_000, s1), [s1.eventId]);
  f.ledger.receive([s1], 100_000);
  await f.tick(106_000);
  const sw = f.ledger.db.prepare('SELECT session_id FROM event_work WHERE event_id=?').get(s1.eventId);
  f.dispatcher.groupAction(sw.session_id, 'skip', {}, { id: 'skip-1', name: 'yuyu_group_skip' });
  const tSkip = [...f.turns.values()].find(turn => turn.text.includes('有人吗'));
  f.turns.set(tSkip.requestId, { ...tSkip, final: { status: 'ready', turnId: tSkip.turnId, text: '' } });
  const fakeSessions = f.dispatcher.regularGroupSessions;
  fakeSessions.final = async (_sid, reqId) => f.turns.get(reqId)?.final ?? { status: 'absent' };
  await f.tick(106_500);
  assert.equal(f.ledger.db.prepare('SELECT state FROM inbox WHERE event_id=?').get(s1.eventId).state, 'skipped');

  // skipped 后 8 秒内（admitted_at=100_000，所以 107_000 < 108_000），非 @ 应被 8 秒节流拒收，而 pat 不受阻
  f.now = 107_000;
  const blocked = f.makeMsg(31, 107_000, '再问一句', { groupTrigger: 'conversation' });
  assert.deepEqual(f.admit(107_000, blocked), []);
  const pat0 = f.makeMsg(20, 107_000, '群友 拍了拍 羽羽', { kind: 'pat', patKind: 'call', groupTrigger: 'pat', mentionedSelf: false });
  f.putObs(pat0);
  assert.deepEqual(f.admit(107_000, pat0), [pat0.eventId]);
  assert.equal(f.dispatcher.groupAdmission.batchWindow(groupId), null, 'pat 锚点不开 non-continuous 文本聚合窗');
  f.ledger.receive([pat0], 107_000);
  await f.tick(107_100);
  assert.equal(f.turns.size, 2);
  const wPat0 = f.ledger.db.prepare('SELECT session_id FROM event_work WHERE event_id=?').get(pat0.eventId);
  f.dispatcher.groupAction(wPat0.session_id, 'send', { text: '拍我干嘛' }, { id: 'send-pat0', name: 'yuyu_group_send' });
  const tPat0 = [...f.turns.values()][1];
  f.turns.set(tPat0.requestId, { ...tPat0, final: { status: 'ready', turnId: tPat0.turnId, text: '' } });
  await f.tick(107_200);
  assert.equal(f.ledger.db.prepare("SELECT status FROM outbox WHERE event_id=?").get(pat0.eventId).status, 'pending');

  // pat0 为 outbox-created（未 skipped），即使才过 1 秒也不触发 8 秒静默节流；且非 @ 文本先入队后，新来的 pat 仍应立即插队穿透 outbox
  const tOld = f.makeMsg(32, 108_100, '先到的闲聊', { groupTrigger: 'conversation' });
  f.putObs(tOld);
  assert.deepEqual(f.admit(108_200, tOld), [tOld.eventId]);
  f.ledger.receive([tOld], 108_200);
  const pat = f.makeMsg(24, 109_000, '另一人 拍了拍 你', { kind: 'pat', patKind: 'call', groupTrigger: 'pat', mentionedSelf: false });
  f.putObs(pat);
  assert.deepEqual(f.admit(109_050, pat), [pat.eventId]);
  f.ledger.receive([pat], 109_050);
  await f.tick(109_100);
  assert.equal(f.turns.size, 3, 'pat 绕过 sendingOutbox 和先到的非直接文本立即派发');
  const patTurn = [...f.turns.values()][2];
  assert.match(patTurn.text, /对方刚刚拍了拍你/u);
});

test('异步 turnText 窗口提前置为 processing 不阻断后续准入，边界失效时完整回滚', async t => {
  const f = continuousRegressionFixture(t);
  f.dispatcher.groupGate.noteConfirmedReply(groupId, { turnKey: 'warmup', at: 99_000 });
  const m1 = f.makeMsg(41, 100_000, '@羽羽 看下状态', { groupTrigger: 'mention', mentionedSelf: true });
  f.putObs(m1);
  assert.deepEqual(f.admit(100_000, m1), [m1.eventId]);
  f.ledger.receive([m1], 100_000);

  const origTurnText = f.dispatcher.turnText.bind(f.dispatcher);
  let markEntered;
  let releaseTurnText;
  const entered = new Promise(resolve => { markEntered = resolve; });
  const gate = new Promise(resolve => { releaseTurnText = resolve; });
  f.dispatcher.turnText = async (event, base, opts) => {
    markEntered();
    await gate;
    return origTurnText(event, base, opts);
  };

  const tickPromise = f.tick(106_000);
  await entered;
  assert.equal(f.ledger.db.prepare('SELECT state FROM inbox WHERE event_id=?').get(m1.eventId).state, 'processing');
  const wPaused = f.ledger.db.prepare('SELECT input_text FROM event_work WHERE event_id=?').get(m1.eventId);
  assert.ok(wPaused);
  assert.equal(wPaused.input_text, null);

  // turnText 未返回期间，已在互动窗口的非 @ 续聊仍可准入并等待。
  const m2 = f.makeMsg(42, 106_200, '顺便再问一句', { groupTrigger: 'conversation' });
  f.putObs(m2);
  assert.deepEqual(f.admit(106_200, m2), [m2.eventId]);
  f.ledger.receive([m2], 106_200);

  releaseTurnText();
  await tickPromise;
  f.dispatcher.turnText = origTurnText;
  assert.equal(f.turns.size, 1);
  assert.ok(f.ledger.db.prepare('SELECT input_text FROM event_work WHERE event_id=?').get(m1.eventId).input_text);

  const w1 = f.ledger.db.prepare('SELECT session_id FROM event_work WHERE event_id=?').get(m1.eventId);
  f.dispatcher.groupAction(w1.session_id, 'send', { text: '这就来' }, { id: 's-a1', name: 'yuyu_group_send' });
  const t1 = [...f.turns.values()][0];
  f.turns.set(t1.requestId, { ...t1, final: { status: 'ready', turnId: t1.turnId, text: '' } });
  await f.tick(107_000);
  f.ledger.db.prepare("UPDATE outbox SET status='confirmed' WHERE event_id=?").run(m1.eventId);
  await f.tick(120_000);
  assert.equal(f.turns.size, 2, 'turnText 窗口期间准入的 m2 在主回合结束后正常派发');

  const w2 = f.ledger.db.prepare('SELECT session_id FROM event_work WHERE event_id=?').get(m2.eventId);
  f.dispatcher.groupAction(w2.session_id, 'send', { text: '答完啦' }, { id: 's-a2', name: 'yuyu_group_send' });
  const t2 = [...f.turns.values()][1];
  f.turns.set(t2.requestId, { ...t2, final: { status: 'ready', turnId: t2.turnId, text: '' } });
  await f.tick(121_000);
  f.ledger.db.prepare("UPDATE outbox SET status='confirmed' WHERE event_id=?").run(m2.eventId);

  // await turnText 期间若策略版本失效，必须回滚 event_work、inbox、absorbed 与 turns 痕迹
  const m3 = f.makeMsg(43, 130_000, '@羽羽 再看一次', { groupTrigger: 'mention', mentionedSelf: true });
  const m4 = f.makeMsg(44, 130_500, '同批附属句', { groupTrigger: 'conversation' });
  f.putObs(m3); f.putObs(m4);
  assert.deepEqual(f.admit(130_000, m3), [m3.eventId]);
  f.ledger.receive([m3], 130_000);
  f.dispatcher.turnText = async (event, base, opts) => {
    f.identity.change('test.bump', { actorId: 'core', reason: 'test' }, () => {});
    return origTurnText(event, base, opts);
  };
  await f.tick(136_000);
  assert.equal(f.turns.size, 2, '边界失效时禁止提交陈旧回合');
  assert.equal(f.ledger.db.prepare('SELECT * FROM event_work WHERE event_id=?').get(m3.eventId), undefined);
  assert.equal(f.ledger.db.prepare('SELECT state FROM inbox WHERE event_id=?').get(m3.eventId).state, 'received');
  assert.equal(f.ledger.db.prepare('SELECT * FROM absorbed_group_events WHERE parent_event_id=?').get(m3.eventId), undefined);
  assert.equal(f.ledger.db.prepare('SELECT * FROM core_wechat_turns WHERE event_id=?').get(m3.eventId), undefined);

  f.dispatcher.turnText = origTurnText;
  await f.tick(137_000);
  assert.equal(f.turns.size, 3, '下一轮重建会话后恢复派发 m3');
});

test('跨进程迟到入站吸收去重、跳过已获准同伴以及父失败只挽救未撤回已获准子事件', async t => {
  const f = continuousRegressionFixture(t);
  f.dispatcher.groupGate.noteConfirmedReply(groupId, { turnKey: 'e0', at: 99_000 });
  const m1 = f.makeMsg(51, 100_000, '@羽羽 第一轮', { groupTrigger: 'mention', mentionedSelf: true });
  f.putObs(m1);
  assert.deepEqual(f.admit(100_000, m1), [m1.eventId]);
  f.ledger.receive([m1], 100_000);
  await f.tick(106_000);

  // Part 1: #waitForGroup 先从 observation 吸收 m2，/events 后到时必须直接落为 skipped
  const m2 = f.makeMsg(52, 106_200, '迟到入站的补充', { groupTrigger: 'conversation' });
  f.putObs(m2);
  assert.deepEqual(f.admit(106_200, m2), [m2.eventId]);
  const w1 = f.ledger.db.prepare('SELECT session_id FROM event_work WHERE event_id=?').get(m1.eventId);
  f.now = 106_300;
  const wRes = await f.dispatcher.groupAction(w1.session_id, 'wait', { seconds: 1 }, { id: 'w-r1', name: 'yuyu_group_wait' });
  assert.deepEqual(wRes.items.map(i => i.eventId), [m2.eventId]);
  assert.ok(f.ledger.db.prepare('SELECT 1 FROM absorbed_group_events WHERE event_id=? AND parent_event_id=?').get(m2.eventId, m1.eventId));
  f.ledger.receive([m2], 106_500);
  assert.equal(f.ledger.db.prepare('SELECT state FROM inbox WHERE event_id=?').get(m2.eventId).state, 'skipped');

  f.dispatcher.groupAction(w1.session_id, 'send', { text: '好的看完了' }, { id: 's-r1', name: 'yuyu_group_send' });
  const t1 = [...f.turns.values()][0];
  f.turns.set(t1.requestId, { ...t1, final: { status: 'ready', turnId: t1.turnId, text: '' } });
  await f.tick(107_000);
  f.ledger.db.prepare("UPDATE outbox SET status='confirmed' WHERE event_id=?").run(m1.eventId);
  await f.tick(120_000);
  assert.equal(f.turns.size, 1, '已吸收后迟到的 /events 绝不再触发第二轮');

  // Part 2: #batchLines 不吸收已在 group_capture_grants 的在途同伴 g2，但会吸收未获准背景 u2 并在其迟到入站时标 skipped
  const g1 = f.makeMsg(53, 130_000, '@羽羽 看下一批', { groupTrigger: 'mention', mentionedSelf: true });
  const u2 = f.makeMsg(54, 130_300, '未获准的背景插话', { groupTrigger: 'conversation' });
  const g2 = f.makeMsg(55, 130_600, '@羽羽 已获准还在路上', { groupTrigger: 'mention', mentionedSelf: true });
  f.putObs(g1); f.putObs(u2); f.putObs(g2);
  assert.deepEqual(f.admit(130_000, g1), [g1.eventId]);
  assert.deepEqual(f.admit(130_600, g2), [g2.eventId]);
  f.ledger.receive([g1], 130_000);
  await f.tick(136_000);
  assert.equal(f.ledger.db.prepare('SELECT 1 FROM absorbed_group_events WHERE event_id=?').get(g2.eventId), undefined, '已获准同伴不得被 #batchLines 提前吞掉');
  assert.ok(f.ledger.db.prepare('SELECT 1 FROM absorbed_group_events WHERE event_id=? AND parent_event_id=?').get(u2.eventId, g1.eventId));
  f.ledger.receive([u2, g2], 136_200);
  assert.equal(f.ledger.db.prepare('SELECT state FROM inbox WHERE event_id=?').get(u2.eventId).state, 'skipped');
  assert.equal(f.ledger.db.prepare('SELECT state FROM inbox WHERE event_id=?').get(g2.eventId).state, 'received');

  const wG1 = f.ledger.db.prepare('SELECT session_id FROM event_work WHERE event_id=?').get(g1.eventId);
  f.dispatcher.groupAction(wG1.session_id, 'send', { text: '行' }, { id: 's-g1', name: 'yuyu_group_send' });
  const tG1 = [...f.turns.values()][1];
  f.turns.set(tG1.requestId, { ...tG1, final: { status: 'ready', turnId: tG1.turnId, text: '' } });
  await f.tick(136_500);
  f.ledger.db.prepare("UPDATE outbox SET status='confirmed' WHERE event_id=?").run(g1.eventId);
  await f.tick(145_000);
  assert.equal(f.turns.size, 3, '未被吞掉的 g2 正常触发下一轮');

  // Part 3: fail() 挽救未撤回已获准子事件（同时跳过已撤回与已出站情况）
  const f2 = continuousRegressionFixture(t);
  const p1 = f2.makeMsg(61, 100_000, '@羽羽 救我', { groupTrigger: 'mention', mentionedSelf: true });
  const c1 = f2.makeMsg(62, 100_500, '@羽羽 还有c1', { groupTrigger: 'mention', mentionedSelf: true });
  const c2 = f2.makeMsg(63, 100_600, '@羽羽 还有c2', { groupTrigger: 'mention', mentionedSelf: true });
  f2.putObs(p1); f2.putObs(c1); f2.putObs(c2);
  assert.deepEqual(f2.admit(100_000, p1, c1, c2), [p1.eventId, c1.eventId, c2.eventId]);
  f2.ledger.receive([p1, c1, c2], 100_000);
  await f2.tick(106_000);
  assert.equal(f2.ledger.db.prepare('SELECT state FROM inbox WHERE event_id=?').get(c1.eventId).state, 'skipped');
  assert.equal(f2.ledger.db.prepare('SELECT state FROM inbox WHERE event_id=?').get(c2.eventId).state, 'skipped');

  f2.policy.revokeWechatSource(c2.eventId);
  f2.dispatcher.fail(p1.eventId, 'native-session-error', 'group');
  assert.equal(f2.ledger.db.prepare('SELECT state FROM inbox WHERE event_id=?').get(p1.eventId).state, 'failed');
  assert.equal(f2.ledger.db.prepare('SELECT state FROM inbox WHERE event_id=?').get(c1.eventId).state, 'received');
  assert.equal(f2.ledger.db.prepare('SELECT state FROM inbox WHERE event_id=?').get(c2.eventId).state, 'skipped', '已撤回子事件不放回待处理');
  assert.equal(f2.ledger.db.prepare('SELECT * FROM absorbed_group_events WHERE parent_event_id=?').get(p1.eventId), undefined);

  await f2.tick(107_000);
  assert.equal(f2.turns.size, 2, '挽救后的 c1 立即补发回合');
  const c3 = f2.makeMsg(64, 107_200, '@羽羽 再补一条', { groupTrigger: 'mention', mentionedSelf: true });
  f2.putObs(c3);
  assert.deepEqual(f2.admit(107_200, c3), [c3.eventId]);
  f2.ledger.receive([c3], 107_200);
  const wC1 = f2.ledger.db.prepare('SELECT session_id FROM event_work WHERE event_id=?').get(c1.eventId);
  f2.now = 107_300;
  await f2.dispatcher.groupAction(wC1.session_id, 'wait', { seconds: 1 }, { id: 'w-unk', name: 'yuyu_group_wait' });
  assert.equal(f2.ledger.db.prepare('SELECT state FROM inbox WHERE event_id=?').get(c3.eventId).state, 'skipped');
  f2.ledger.enqueue({ eventId: c1.eventId, sessionId: wC1.session_id, turnId: 't-unk', texts: ['已出站'], expiresAt: 200_000 });
  f2.ledger.db.prepare("UPDATE outbox SET status='unknown',executed_at=107500 WHERE event_id=?").run(c1.eventId);
  f2.dispatcher.fail(c1.eventId, 'late-fail', 'group');
  assert.equal(f2.ledger.db.prepare('SELECT state FROM inbox WHERE event_id=?').get(c3.eventId).state, 'skipped', '父事件已有 unknown 出站时不重放子事件');
});

test('groupAction / finishGroupAction 防误吞：pat 拒收尾、定论后禁 wait、吸 @ 删陈旧 skip 且禁复读跳过、遇记忆命令停批', async t => {
  const f = continuousRegressionFixture(t);
  const pat = f.makeMsg(71, 100_000, '群友甲 拍了拍 你', { kind: 'pat', patKind: 'call', groupTrigger: 'pat', mentionedSelf: false });
  f.putObs(pat);
  assert.deepEqual(f.admit(100_000, pat), [pat.eventId]);
  f.ledger.receive([pat], 100_000);
  await f.tick(101_000);
  const wPat = f.ledger.db.prepare('SELECT session_id FROM event_work WHERE event_id=?').get(pat.eventId);
  const closePat = f.dispatcher.groupAction(wPat.session_id, 'close', { summary: '结束' }, { id: 'cl-pat', name: 'yuyu_group_close' });
  assert.equal(closePat.ok, false);
  assert.equal(closePat.refused, true);

  f.dispatcher.groupAction(wPat.session_id, 'send', { text: '干嘛拍我' }, { id: 'sd-pat', name: 'yuyu_group_send' });
  assert.throws(() => f.dispatcher.groupAction(wPat.session_id, 'wait', { seconds: 1 }, { id: 'wt-after', name: 'yuyu_group_wait' }), /本轮已有结论，请结束回合/u);
  const tPat = [...f.turns.values()][0];
  f.turns.set(tPat.requestId, { ...tPat, final: { status: 'ready', turnId: tPat.turnId, text: '' } });
  await f.tick(101_500);
  f.ledger.db.prepare("UPDATE outbox SET status='confirmed' WHERE event_id=?").run(pat.eventId);

  // 非直接回合吸收 @ 后：就算 actions 里有陈旧 skip 也要清除重问；直接回复禁止被复读守卫跳过
  f.dispatcher.groupGate.noteConfirmedReply(groupId, { turnKey: 'k-stay', at: 101_500 });
  const t0 = f.makeMsg(72, 110_000, '先闲聊一句', { groupTrigger: 'conversation' });
  f.putObs(t0);
  assert.deepEqual(f.admit(110_000, t0), [t0.eventId]);
  f.ledger.receive([t0], 110_000);
  await f.tick(125_000);
  const w0 = f.ledger.db.prepare('SELECT session_id,request_id FROM event_work WHERE event_id=?').get(t0.eventId);
  const t0Turn = [...f.turns.values()][1];

  const tDirect = f.makeMsg(73, 125_200, '@羽羽 点你名了', { groupTrigger: 'mention', mentionedSelf: true });
  f.putObs(tDirect);
  assert.deepEqual(f.admit(125_200, tDirect), [tDirect.eventId]);
  f.ledger.receive([tDirect], 125_200);
  f.now = 125_500;
  await f.dispatcher.groupAction(w0.session_id, 'wait', { seconds: 1 }, { id: 'wt-d1', name: 'yuyu_group_wait' });
  f.ledger.db.prepare('INSERT INTO wechat_group_actions VALUES (?,?,?,?,?,?)').run(t0.eventId, w0.request_id, w0.session_id, t0Turn.turnId, 'skip', '');
  f.turns.set(t0Turn.requestId, { ...t0Turn, final: { status: 'ready', turnId: t0Turn.turnId, text: '' } });
  await f.tick(126_000);
  assert.equal(f.ledger.db.prepare('SELECT state FROM inbox WHERE event_id=?').get(t0.eventId).state, 'processing');
  assert.equal(f.ledger.db.prepare('SELECT * FROM wechat_group_actions WHERE request_id=?').get(w0.request_id), undefined);
  const w0Retry = f.ledger.db.prepare('SELECT request_id FROM event_work WHERE event_id=?').get(t0.eventId);
  assert.notEqual(w0Retry.request_id, w0.request_id);

  // submit retry turn and test guardReplies repeat=false for absorbed direct call
  await f.tick(126_100);
  const t0RetryTurn = f.turns.get(w0Retry.request_id);
  f.dispatcher.noteSaid(groupId, ['干嘛拍我']);
  f.dispatcher.groupAction(w0.session_id, 'send', { text: '干嘛拍我' }, { id: 'sd-d1', name: 'yuyu_group_send' });
  f.turns.set(w0Retry.request_id, { ...t0RetryTurn, final: { status: 'ready', turnId: t0RetryTurn.turnId, text: '' } });
  await f.tick(126_200);
  assert.equal(f.ledger.db.prepare('SELECT status,text FROM outbox WHERE event_id=?').get(t0.eventId).text, '干嘛拍我', '吸收了直接 @ 后 repeat-guard 不允许跳过');
  f.ledger.db.prepare("UPDATE outbox SET status='confirmed' WHERE event_id=?").run(t0.eventId);

  // wait 遇到「记住：…」记忆命令必须停在前一条，命令保留在 inbox received
  const fMem = continuousRegressionFixture(t);
  fMem.dispatcher.groupGate.noteConfirmedReply(groupId, { turnKey: 'warmup', at: 139_000 });
  const mMain = fMem.makeMsg(74, 140_000, '@羽羽 看这里', { groupTrigger: 'mention', mentionedSelf: true });
  fMem.putObs(mMain);
  assert.deepEqual(fMem.admit(140_000, mMain), [mMain.eventId]);
  fMem.ledger.receive([mMain], 140_000);
  await fMem.tick(146_000);
  const wMain = fMem.ledger.db.prepare('SELECT session_id FROM event_work WHERE event_id=?').get(mMain.eventId);
  const mBefore = fMem.makeMsg(75, 146_500, '先补一句', { groupTrigger: 'conversation' });
  const mMem = fMem.makeMsg(76, 146_600, '记住：明天八点开会', { groupTrigger: 'conversation' });
  fMem.putObs(mBefore); fMem.putObs(mMem);
  assert.deepEqual(fMem.admit(146_500, mBefore), [mBefore.eventId]);
  fMem.ledger.receive([mBefore], 146_500);
  fMem.now = 146_700;
  const wMem = await fMem.dispatcher.groupAction(wMain.session_id, 'wait', { seconds: 1 }, { id: 'wt-mem', name: 'yuyu_group_wait' });
  assert.deepEqual(wMem.items.map(i => i.eventId), [mBefore.eventId]);
  assert.equal(fMem.ledger.db.prepare('SELECT 1 FROM absorbed_group_events WHERE event_id=?').get(mMem.eventId), undefined);
  assert.deepEqual(fMem.admit(146_750, mMem), [mMem.eventId]);
  fMem.ledger.receive([mMem], 146_750);
  assert.equal(fMem.ledger.db.prepare('SELECT state FROM inbox WHERE event_id=?').get(mMem.eventId).state, 'received');
});

test('细节守护：skipped_at 节流、同秒 nextEvent 排序、promoted 截断与近过期 capUntil 及 pat 校验与记忆隔离', async t => {
  // 1) skipped_at 决定 8s 冷却，新 pat 清除旧 skip 冷却
  const f = continuousRegressionFixture(t);
  f.dispatcher.groupGate.noteConfirmedReply(groupId, { turnKey: 'e1', at: 99_000 });
  const s1 = f.makeMsg(81, 100_000, '慢跳过的闲聊', { groupTrigger: 'conversation' });
  f.putObs(s1);
  assert.deepEqual(f.admit(100_000, s1), [s1.eventId]);
  f.ledger.receive([s1], 100_000);
  await f.tick(112_500);
  const wS1 = f.ledger.db.prepare('SELECT session_id FROM event_work WHERE event_id=?').get(s1.eventId);
  f.dispatcher.groupAction(wS1.session_id, 'skip', {}, { id: 'sk-1', name: 'yuyu_group_skip' });
  const tS1 = [...f.turns.values()][0];
  f.turns.set(tS1.requestId, { ...tS1, final: { status: 'ready', turnId: tS1.turnId, text: '' } });
  await f.tick(120_000);
  assert.equal(f.ledger.db.prepare('SELECT skipped_at FROM event_work WHERE event_id=?').get(s1.eventId).skipped_at, 120_000);
  assert.deepEqual(f.admit(124_000, f.makeMsg(82, 124_000, '还在 skipped_at 8s 内', { groupTrigger: 'conversation' })), [], '慢跳过后按 skipped_at 计时 8 秒');
  const bPass = f.makeMsg(83, 128_500, '超过 8s 放行', { groupTrigger: 'conversation' });
  assert.deepEqual(f.admit(128_500, bPass), [bPass.eventId]);

  const fReset = continuousRegressionFixture(t);
  fReset.dispatcher.groupGate.noteConfirmedReply(groupId, { turnKey: 'e1b', at: 99_000 });
  const rSkip = fReset.makeMsg(84, 100_000, '先跳过', { groupTrigger: 'conversation' });
  fReset.putObs(rSkip); fReset.admit(100_000, rSkip); fReset.ledger.receive([rSkip], 100_000);
  await fReset.tick(112_500);
  const wRS = fReset.ledger.db.prepare('SELECT session_id FROM event_work WHERE event_id=?').get(rSkip.eventId);
  fReset.dispatcher.groupAction(wRS.session_id, 'skip', {}, { id: 'sk-r', name: 'yuyu_group_skip' });
  const tRS = [...fReset.turns.values()][0];
  fReset.turns.set(tRS.requestId, { ...tRS, final: { status: 'ready', turnId: tRS.turnId, text: '' } });
  await fReset.tick(120_000);
  const patReset = fReset.makeMsg(85, 122_000, '甲 拍了拍 你', { kind: 'pat', patKind: 'call', groupTrigger: 'pat', mentionedSelf: false });
  fReset.putObs(patReset);
  assert.deepEqual(fReset.admit(122_000, patReset), [patReset.eventId]);
  fReset.ledger.receive([patReset], 122_000);
  await fReset.tick(122_100);
  const wPR = fReset.ledger.db.prepare('SELECT session_id FROM event_work WHERE event_id=?').get(patReset.eventId);
  fReset.dispatcher.groupAction(wPR.session_id, 'send', { text: '怎么了' }, { id: 'sd-r', name: 'yuyu_group_send' });
  const tPR = [...fReset.turns.values()][1];
  fReset.turns.set(tPR.requestId, { ...tPR, final: { status: 'ready', turnId: tPR.turnId, text: '' } });
  await fReset.tick(122_200);
  assert.deepEqual(fReset.admit(123_000, fReset.makeMsg(86, 123_000, '新 pat 已清冷却', { groupTrigger: 'conversation' })).length, 1);

  // 2) #batchLines 同秒 nextEvent compareMessages 比较：同秒早于 nextEvent 的进入，nextEvent 及之后的不越界
  const fSame = continuousRegressionFixture(t);
  const x1 = fSame.makeMsg(91, 200_000, '@羽羽 同秒主句', { groupTrigger: 'mention', mentionedSelf: true });
  const x2 = fSame.makeMsg(92, 200_000, '同秒前面背景', { groupTrigger: 'context' });
  const x3 = fSame.makeMsg(93, 200_000, '记住：同秒下一轮命令', { groupTrigger: 'mention', mentionedSelf: true });
  const x4 = fSame.makeMsg(94, 200_000, '同秒后续不准越界', { groupTrigger: 'context' });
  fSame.putObs(x1); fSame.putObs(x2); fSame.putObs(x3); fSame.putObs(x4);
  assert.deepEqual(fSame.admit(200_000, x1, x3), [x1.eventId, x3.eventId]);
  fSame.ledger.receive([x1, x3], 200_000);
  await fSame.tick(206_000);
  const sameTurn = [...fSame.turns.values()][0];
  assert.match(sameTurn.text, /同秒前面背景/u);
  assert.doesNotMatch(sameTurn.text, /同秒下一轮命令/u);
  assert.doesNotMatch(sameTurn.text, /同秒后续不准越界/u);

  // 3) #replyBatch promoted primary 使用 primary 截止时间 + 近 maxAgeMs 滞后消息用 capUntil 抢发不超时丢弃
  const fCap = continuousRegressionFixture(t, { maxAgeMs: 10_000 });
  fCap.dispatcher.groupGate.noteConfirmedReply(groupId, { turnKey: 'e2', at: 99_000 });
  const n1 = fCap.makeMsg(101, 100_000, '先到的闲聊', { groupTrigger: 'conversation' });
  const d1 = fCap.makeMsg(102, 104_000, '@羽羽 提权', { groupTrigger: 'mention', mentionedSelf: true });
  fCap.putObs(n1); fCap.putObs(d1);
  assert.deepEqual(fCap.admit(100_000, n1), [n1.eventId]);
  assert.deepEqual(fCap.admit(104_000, d1), [d1.eventId]);
  fCap.ledger.receive([n1, d1], 104_000);
  await fCap.tick(107_200);
  assert.equal(fCap.turns.size, 1, 'promoted primary 按 d1 的 3 秒截断及时派发，不被 n1 12 秒窗拖延');

  const fCap2 = continuousRegressionFixture(t, { maxAgeMs: 10_000 });
  const oldMsg = fCap2.makeMsg(103, 100_000, '@羽羽 压线补救', { groupTrigger: 'mention', mentionedSelf: true });
  fCap2.putObs(oldMsg);
  assert.deepEqual(fCap2.admit(108_000, oldMsg), [oldMsg.eventId]);
  fCap2.ledger.receive([oldMsg], 108_000);
  await fCap2.tick(108_600);
  assert.equal(fCap2.turns.size, 1, '晚入队的临近 maxAgeMs 消息被 capUntil 收紧并按时发出而非过期');

  // 4) ledger validateEvent 拒绝非 pat 事件携带 patKind + dialogue 不把 pat 记入 self_growth_exchanges
  assert.throws(() => f.ledger.receive([f.makeMsg(104, 100_000, '错配', { patKind: 'call' })]), /仅拍一拍事件允许 patKind/u);
  let selfExchangeCalls = 0;
  const archive = new DialogueArchive({ store: f.store, policy: f.policy });
  archive.onSelfExchange = () => { selfExchangeCalls++; };
  archive.recordWechatReply(
    {
      accountId, generation, chatType: 'group', chatId: groupId, senderId: 'member',
      eventId: 'wxdb:' + '9'.repeat(64), sentAt: 100_000, kind: 'pat', patKind: 'call', text: '群友 拍了拍 你',
    },
    { kind: 'observed-self-message', messageId: 'wxdb:' + '8'.repeat(64), observedAt: 101_000, text: '干嘛' },
  );
  assert.equal(selfExchangeCalls, 0);
});

test('群工具发送与现场快照拦截 Qwen XML 工具标签碎片且不吞群友玩梗', async t => {
  const f = continuousRegressionFixture(t);
  const m1 = f.makeMsg(111, 100_000, '@羽羽 看下这把', { groupTrigger: 'mention', mentionedSelf: true });
  f.putObs(m1);
  assert.deepEqual(f.admit(100_000, m1), [m1.eventId]);
  f.ledger.receive([m1], 100_000);
  await f.tick(106_000);

  const w1 = f.ledger.db.prepare('SELECT session_id,request_id FROM event_work WHERE event_id=?').get(m1.eventId);
  assert.throws(
    () => f.dispatcher.groupAction(w1.session_id, 'send', { text: '</text>\n</function>' }, { id: 'sd-bad', name: 'yuyu_group_send' }),
    /正文包含内部说明/u,
  );
  assert.throws(
    () => f.dispatcher.groupAction(w1.session_id, 'send', { text: '<text>[SKIP]</text>' }, { id: 'sd-skip', name: 'yuyu_group_send' }),
    /正文包含内部说明/u,
  );

  f.dispatcher.groupAction(
    w1.session_id,
    'send',
    { text: '复苏怪配鞭子抽，纯纯给对面打工呢\n</text>\n</function>\n</tool_call>' },
    { id: 'sd-158', name: 'yuyu_group_send' },
  );
  const t1 = [...f.turns.values()][0];
  f.turns.set(t1.requestId, { ...t1, final: { status: 'ready', turnId: t1.turnId, text: '' } });
  await f.tick(106_500);

  const out1 = f.ledger.db.prepare('SELECT bubble,text FROM outbox WHERE event_id=? ORDER BY bubble').all(m1.eventId);
  assert.deepEqual(out1.map(r => r.text), ['复苏怪配鞭子抽，纯纯给对面打工呢']);
  f.ledger.db.prepare("UPDATE outbox SET status='confirmed' WHERE event_id=?").run(m1.eventId);

  // 验证历史遗留未清洗 action.text 经由 #finishGroupAction + filterReplyBubbles 兜底时仍只入队 1 条干净气泡
  const m2 = f.makeMsg(112, 120_000, '@羽羽 又来了', { groupTrigger: 'mention', mentionedSelf: true });
  f.putObs(m2);
  assert.deepEqual(f.admit(120_000, m2), [m2.eventId]);
  f.ledger.receive([m2], 120_000);
  await f.tick(126_000);
  const w2 = f.ledger.db.prepare('SELECT session_id,request_id FROM event_work WHERE event_id=?').get(m2.eventId);
  const t2 = [...f.turns.values()][1];
  f.ledger.db.prepare('INSERT INTO wechat_group_actions VALUES (?,?,?,?,?,?)')
    .run(m2.eventId, w2.request_id, w2.session_id, t2.turnId, 'send', '……行，复读机环节\n</text>\n</function>');
  f.turns.set(t2.requestId, { ...t2, final: { status: 'ready', turnId: t2.turnId, text: '' } });
  await f.tick(126_500);

  const out2 = f.ledger.db.prepare('SELECT bubble,text FROM outbox WHERE event_id=? ORDER BY bubble').all(m2.eventId);
  assert.deepEqual(out2.map(r => r.text), ['……行，复读机环节']);
  f.ledger.db.prepare("UPDATE outbox SET status='confirmed' WHERE event_id=?").run(m2.eventId);

  // 现场快照与 recent 读取：过滤自己已外发的裸 </function> / </text>，但完整保留群友玩的梗「@羽羽 </reboot>」
  const insertObs = f.transport.prepare('INSERT OR REPLACE INTO observations VALUES (?, ?, ?)');
  const insertOutbox = f.ledger.db.prepare(`INSERT INTO outbox(command_id,event_id,account_id,chat_id,session_id,turn_id,bubble,text,focus_policy,expires_at,status)
    VALUES (?,?,?,?,?,?,0,?,'background-only',?,'confirmed')`);
  const insertEvidence = f.ledger.db.prepare('INSERT INTO send_evidence(account_id,generation,message_id,command_id) VALUES (?,?,?,?)');
  const putRow = (n, sentAt, text, { self = false } = {}) => {
    const id = 'wxdb:' + n.toString(16).padStart(64, '0');
    const cursor = JSON.stringify({ shard: 'message\\message_0.db', localId: n, sortSeq: String(sentAt) });
    insertObs.run(id, JSON.stringify({
      version: 1, sourceId: id, accountId, generation, chatId: groupId, chatType: 'group',
      disposition: self ? 'self' : 'text', sourceType: '文本',
      senderId: self ? accountId : 'member', sentAt, text: self ? `${accountId}:\n${text}` : text,
      sourceCursor: cursor, shard: 'message\\message_0.db', localId: n, sortSeq: String(sentAt),
    }), 'fixture');
    if (self) {
      const cmdId = 'cmd-self-' + n;
      insertOutbox.run(cmdId, m2.eventId, accountId, groupId, w2.session_id, 't-self-' + n, text, 300_000);
      insertEvidence.run(accountId, generation, id, cmdId);
    }
  };
  putRow(113, 130_000, '</text>', { self: true });
  putRow(114, 131_000, '</function>', { self: true });
  putRow(115, 132_000, '@羽羽 </reboot>');
  putRow(116, 133_000, '行了行了，复制粘贴怪', { self: true });

  f.now = 200_000;
  // Confirm raw boundary rows actually include all 3 self observations before sanitization filters out </text> and </function>.
  const rawSelfRows = f.dispatcher.conversationRows(groupId, 200_000, null, false, { includeSelf: true }).filter(r => r.isSelf);
  assert.deepEqual(rawSelfRows.map(r => r.text), ['行了行了，复制粘贴怪', '</function>', '</text>']);

  const snapshot = f.dispatcher.conversationSnapshot(groupId, { beforeSentAt: 200_000, sessionId: w2.session_id });
  assert.match(snapshot, /行了行了，复制粘贴怪/u);
  assert.match(snapshot, /@羽羽 <\/reboot>/u);
  assert.doesNotMatch(snapshot, /<\/text>|<\/function>/u);

  const recent = f.dispatcher.groupRecent(w2.session_id, { offset: 0, limit: 10 });
  const recentTexts = recent.items.map(item => item.text);
  assert.ok(recentTexts.includes('行了行了，复制粘贴怪'));
  assert.ok(recentTexts.includes('@羽羽 </reboot>'));
  assert.equal(recentTexts.some(t => /<\/text>|<\/function>/u.test(t)), false);
});

test('自主插话允许显式 skip，禁止 dive/close，续聊尾巴（engaged）仍允许自然收尾或跳过', async t => {
  // 1) model-wake：提示词明确可旁听、持久化 wake_reason、拒绝 dive/close（含重启后从 DB 恢复），旁观敷衍词触发重试而非沉默
  const f = continuousRegressionFixture(t);
  const mModel = f.makeMsg(201, 100_000, '今天晚饭吃寿喜锅还是麻辣烫呀', { groupTrigger: 'sample' });
  f.putObs(mModel);
  f.now = 100_000;
  assert.equal(f.dispatcher.groupAdmission.admitObserved(mModel, 'model-wake'), true);
  f.ledger.receive([mModel], 100_000);
  await f.tick(106_500);
  assert.equal(f.turns.size, 1);

  const [turnModel] = f.turns.values();
  assert.match(turnModel.text, /yuyu_group_skip/);
  assert.doesNotMatch(turnModel.text, /yuyu_group_dive|yuyu_group_close/);

  const wModel = f.ledger.db.prepare('SELECT session_id,request_id,wake_reason FROM event_work WHERE event_id=?').get(mModel.eventId);
  assert.equal(wModel.wake_reason, 'model-wake');

  // 清空内存 wakeReasons（模拟恢复/跨事件循环），验证仅凭持久化列 + 准入表仍硬拒 dive / close
  f.dispatcher.wakeReasons.clear();
  for (const kind of ['dive', 'close']) {
    const refused = await f.dispatcher.groupAction(
      wModel.session_id,
      kind,
      kind === 'close' ? { reason: 'done', summary: 's', nextOpening: 'n' } : {},
      { id: 'refuse-' + kind, name: 'yuyu_group_' + kind },
    );
    assert.equal(refused.ok, false);
    assert.equal(refused.refused, true);
    assert.equal(refused.reason, 'proactive-wake-must-reply');
  }

  // 提交纯旁观套话（「我当观众就好」）绝不能发进群或静默跳过，应退回带可选旁听提示的重试轮
  f.dispatcher.groupAction(wModel.session_id, 'send', { text: '我当观众就好' }, { id: 'sd-spectator', name: 'yuyu_group_send' });
  f.turns.set(turnModel.requestId, { ...turnModel, final: { status: 'ready', turnId: turnModel.turnId, text: '' } });
  await f.tick(107_000);
  assert.equal(f.ledger.db.prepare('SELECT count(*) n FROM outbox WHERE event_id=?').get(mModel.eventId).n, 0);
  const wRetry = f.ledger.db.prepare('SELECT request_id,input_text FROM event_work WHERE event_id=?').get(mModel.eventId);
  assert.match(wRetry.request_id, /:group-tool-retry$/);
  assert.match(wRetry.input_text, /yuyu_group_skip/);

  await f.tick(107_200);
  const retryTurn = [...f.turns.values()][1];
  f.dispatcher.groupAction(wModel.session_id, 'send', { messages: ['那肯定寿喜锅呀', '蘸无菌蛋超香'] }, { id: 'sd-real', name: 'yuyu_group_send' });
  f.turns.set(retryTurn.requestId, { ...retryTurn, final: { status: 'ready', turnId: retryTurn.turnId, text: '' } });
  await f.tick(107_500);
  const outModel = f.ledger.db.prepare('SELECT text FROM outbox WHERE event_id=? ORDER BY bubble').all(mModel.eventId);
  assert.deepEqual(outModel.map(r => r.text), ['那肯定寿喜锅呀', '蘸无菌蛋超香']);
  f.ledger.db.prepare("UPDATE outbox SET status='confirmed' WHERE event_id=?").run(mModel.eventId);

  // 2) free-chat（概率抽中唤醒）：仍可以 send
  const fFree = continuousRegressionFixture(t, {
    groupChat: { enabled: true, continuous: true, freeChatChance: 1, cooldownSec: 0, maxBubbles: 3 },
    random: () => 0,
  });
  const mFree = fFree.makeMsg(202, 200_000, '周末去爬山还是逛漫展呢', { groupTrigger: 'sample' });
  fFree.putObs(mFree);
  assert.deepEqual(fFree.admit(200_000, mFree), [mFree.eventId]);
  fFree.ledger.receive([mFree], 200_000);
  await fFree.tick(206_500);
  assert.equal(fFree.turns.size, 1);
  const [turnFree] = fFree.turns.values();
  assert.match(turnFree.text, /yuyu_group_skip/);
  const wFree = fFree.ledger.db.prepare('SELECT session_id,wake_reason FROM event_work WHERE event_id=?').get(mFree.eventId);
  assert.equal(wFree.wake_reason, 'free-chat');
  fFree.dispatcher.groupAction(wFree.session_id, 'send', { text: '想去逛漫展凑个热闹' }, { id: 'free-send', name: 'yuyu_group_send' });
  fFree.turns.set(turnFree.requestId, { ...turnFree, final: { status: 'ready', turnId: turnFree.turnId, text: '' } });
  await fFree.tick(207_000);
  assert.equal(fFree.ledger.db.prepare('SELECT text FROM outbox WHERE event_id=?').get(mFree.eventId).text, '想去逛漫展凑个热闹');
  fFree.ledger.db.prepare("UPDATE outbox SET status='confirmed' WHERE event_id=?").run(mFree.eventId);

  // 3) engaged 续聊尾巴：方案 A 保留 yuyu_group_skip 与 yuyu_group_close 出口，群友只回「哈哈确实」时可体面停下
  fFree.dispatcher.groupGate.noteConfirmedReply(groupId, { turnKey: 'e-tail', at: 207_000 });
  const mTail = fFree.makeMsg(203, 210_000, '哈哈确实挺热闹的', { groupTrigger: 'conversation' });
  fFree.putObs(mTail);
  assert.deepEqual(fFree.admit(210_000, mTail), [mTail.eventId]);
  fFree.ledger.receive([mTail], 210_000);
  await fFree.tick(216_500);
  assert.equal(fFree.turns.size, 2);
  const turnTail = [...fFree.turns.values()][1];
  assert.match(turnTail.text, /yuyu_group_skip/);
  assert.match(turnTail.text, /yuyu_group_close/);
  const wTail = fFree.ledger.db.prepare('SELECT session_id,wake_reason FROM event_work WHERE event_id=?').get(mTail.eventId);
  assert.equal(wTail.wake_reason, 'engaged');
  const tailClose = await fFree.dispatcher.groupAction(wTail.session_id, 'close', {
    reason: 'short-ack', summary: '聊了周末去漫展', nextOpening: '问问买了啥周边',
  }, { id: 'tail-close', name: 'yuyu_group_close' });
  assert.equal(tailClose.closed, true);
  fFree.turns.set(turnTail.requestId, { ...turnTail, final: { status: 'ready', turnId: turnTail.turnId, text: '' } });
  await fFree.tick(217_000);
  assert.equal(fFree.ledger.db.prepare('SELECT state FROM inbox WHERE event_id=?').get(mTail.eventId).state, 'skipped');
  assert.equal(fFree.ledger.db.prepare('SELECT reason FROM event_work WHERE event_id=?').get(mTail.eventId).reason, 'conversation-closed');
});

test('自主模型和随机轮只允许显式旁听，漏调工具重试，过期时保留已并入的直叫', async t => {
  for (const mode of ['model-wake', 'free-chat', 'missing', 'expired', 'direct', 'incomplete']) {
    const f = continuousRegressionFixture(t);
    const msg = f.makeMsg(701, 100_000, '今晚的星星可真亮', { groupTrigger: 'sample' });
    f.putObs(msg);
    const reason = mode === 'free-chat' ? mode : 'model-wake';
    f.dispatcher.groupAdmission.admitObserved(msg, reason);
    f.dispatcher.groupGate.noteTopicWake(groupId, { eventId: msg.eventId, reason });
    f.ledger.receive([msg], 100_000);
    await f.tick(106_000);
    const [turn] = f.turns.values();
    const work = () => f.ledger.db.prepare('SELECT * FROM event_work WHERE event_id=?').get(msg.eventId);
    const act = (kind, args = {}) => f.dispatcher.groupAction(turn.sessionId, kind, args, { id: kind, name: 'yuyu_group_' + kind });
    if (mode === 'direct') {
      f.now = 107_000;
      f.putObs(f.makeMsg(702, f.now, '@羽羽 你能看到吗', { mentionedSelf: true, senderId: 'member2' }));
      assert.equal((await act('wait', { seconds: 1 })).items.length, 1);
    }
    if (mode === 'incomplete') f.ledger.db.prepare('UPDATE event_work SET batch_source_ids=?').run('["missing"]');
    if (['model-wake', 'free-chat'].includes(mode)) {
      assert.equal(act('dive').refused, true);
      assert.equal(act('close').refused, true);
      assert.equal(act('skip').accepted, true);
    } else if (mode !== 'missing') {
      if (mode !== 'expired') assert.equal(act('skip').refused, true);
      act('send', { text: '窗外能看见几颗星星' });
    }
    turn.final = { status: 'ready', turnId: turn.turnId, text: '' };
    const required = ['direct', 'incomplete'].includes(mode);
    await f.tick(required || mode === 'expired' ? 146_000 : 108_000);
    assert.equal(f.ledger.db.prepare('SELECT count(*) n FROM outbox').get().n, Number(required), mode);
    if (mode === 'missing') assert.match(work().request_id, /group-tool-retry/);
    else if (!required) {
      assert.equal(work().reason, mode === 'expired' ? 'autonomous-expired-before-enqueue' : 'group-tool-skip');
      assert.equal(f.dispatcher.groupGate.stats().perChat[groupId].engaged, false);
    }
  }
});

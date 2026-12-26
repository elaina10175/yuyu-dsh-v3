// H2：常规群最小文字链路的宿主侧准入与幂等（离线、不碰微信）。
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {Ledger} from '../src/delivery/ledger.js';
import {TextDispatcher} from '../src/harness/text-dispatcher.js';
import {createTransportServer} from '../src/delivery/transport-server.js';
import {WechatMemoryBoundary} from '../src/adapters/wechat/memory-boundary.js';

const now=()=>1_000_000;
const event=(id,over={})=>({
  version:1,eventId:'wxdb:'+id,accountId:'account',generation:'epoch',chatType:'group',
  chatId:'123@chatroom',senderId:'wxid_friend',sourceCursor:id,sentAt:now()-1000,
  kind:'text',text:'今天谁在',mentionedSelf:true,...over});

function fixture(t,{groups=true,memory,groupChat,random,defer=false,members,memoryGroup=false,memoryGroupRecallCharacters=300,memoryGroupMentionedRecallCharacters=0,groupContextTurns=0,groupContextChars=900,finalText='在',sparseGroupCapture=false,deferGroupContext=false,sourcePolicy,sessionRotation,memoryGroupActiveContextTurns,memoryGroupMentionedContextTurns}={}){
  const dir=mkdtempSync(path.join(tmpdir(),'yuyu-group-'));
  const ledger=new Ledger(path.join(dir,'host.sqlite'));
  const controller = new AbortController();
  t.after(()=>{controller.abort();ledger.close();});
  const calls=[];
  const counter={n:0};
  const made=new Map();
  const submitted=[];
  // defer=true 时先回 absent，逼调度器走 submit 分支，这样能看到真正发给模型的正文。
  const fed=new Set();
  const sessions=preset=>{
    let turns=0;
    const owned=made.get(preset)??made.set(preset,new Set()).get(preset);
    return {
      preset,
      async createInWorkspace(){const id='session-'+preset+'-'+(++counter.n);owned.add(id);return id;},
      async belongsTo(sessionId){return owned.has(sessionId);},
      async repairHistory(sessionId,plan){
        calls.push({kind:'repair',sessionId,preserve:plan.preserve});
        return plan.preserve?plan.requests.filter(request=>request.safe).flatMap(request=>request.requestIds):[];
      },
      async final(sessionId,requestId){
        if(defer&&!fed.has(requestId))return {status:'absent'};
        return {status:'ready',turnId:`turn-${preset}-${++turns}`,text:finalText};
      },
      async submit({requestId,text}){submitted.push(text);fed.add(requestId);},
    };
  };
  const privateSessions=sessions('yuyu-v3');
  const testSessions=sessions('yuyu-v3-group-test');
  const regularSessions=sessions('yuyu-v3-group');
  const peers=[
    {chatType:'private',chatId:'wxid_master',isMaster:true,focusPolicy:'foreground-allowed'},
    ...(groups?[{chatType:'group',chatId:'123@chatroom',displayName:'全家桶',focusPolicy:'background-only',groupMode:'regular',replying:true,...(members?{members}:{})}]:[]),
  ];
  const dispatcher=new TextDispatcher({
    ledger,sessions:privateSessions,groupSessions:testSessions,regularGroupSessions:regularSessions,
    workspace:{id:'ws'},accountId:'account',generation:'epoch',peers,signal:controller.signal,
    now,replyTtlMs:600000,maxAgeMs:60000,memory,groupChat,random,
    memoryGroup,memoryGroupRecallCharacters,memoryGroupMentionedRecallCharacters,groupContextTurns,groupContextChars,
    sparseGroupCapture,deferGroupContext,sessionRotation,memoryGroupActiveContextTurns,memoryGroupMentionedContextTurns,
    boundary:sourcePolicy?new WechatMemoryBoundary({ledger,policy:sourcePolicy,accountId:'account',generation:'epoch'}):undefined,
  });
  return {ledger,dispatcher,calls,submitted};
}

const states=ledger=>Object.fromEntries(ledger.db.prepare('SELECT event_id,state FROM inbox').all().map(r=>[r.event_id,r.state]));
const outbox=ledger=>ledger.db.prepare('SELECT event_id,chat_id,text,status FROM outbox ORDER BY seq').all();

test('严肃群消息期间的直接唤醒附带语气提醒', async t => {
  const {ledger,dispatcher,submitted}=fixture(t,{defer:true,groupChat:{enabled:true,freeChatChance:1}});
  ledger.receive([event('serious',{mentionedSelf:false,text:'我家里人住院了，很难过'})]);
  await dispatcher.tick();
  assert.equal(submitted.length,0);
  ledger.receive([event('serious-direct',{text:'@羽羽 你在吗'})]);
  await dispatcher.tick();
  assert.equal(submitted.length,1);
  assert.match(submitted[0],/【当前气氛偏严肃：正常安抚或简短认真回应，收起调侃与玩梗。】/u);
});

test('常规群：真实原生 @ 就准入，不再要求正文 marker',async t=>{
  const {ledger,dispatcher}=fixture(t);
  ledger.receive([event('a1')]);
  await dispatcher.tick();
  assert.deepEqual(states(ledger),{'wxdb:a1':'outbox-created'});
  assert.equal(outbox(ledger).length,1);
  assert.equal(outbox(ledger)[0].chat_id,'123@chatroom');
});

test('群消息在建立会话前被多次轮询时只记一次人物出现',async t=>{
  const noted=[];
  const {ledger,dispatcher}=fixture(t,{memory:{hasPending:()=>false,notePerson:message=>noted.push(message.eventId)}});
  const ensureSession=dispatcher.ensureSession.bind(dispatcher);
  const errors=t.mock.method(console,'error',()=>{});
  dispatcher.ensureSession=async()=>null;
  const message=event('person-dedup');
  ledger.receive([message]);
  for(const elapsed of [0,250,5000,20000]){
    dispatcher.now=()=>now()+elapsed;
    await dispatcher.tick();
    assert.equal(states(ledger)[message.eventId],'received');
  }
  dispatcher.ensureSession=ensureSession;
  dispatcher.now=()=>now()+50000;
  await dispatcher.tick();
  errors.mock.restore();
  assert.equal(states(ledger)[message.eventId],'outbox-created');
  assert.deepEqual(noted,[message.eventId]);
});

test('两段读取只准入抽中和原生 @，背景消息不触发也不再抽签',async t=>{
  const {ledger,dispatcher,submitted}=fixture(t,{
    sparseGroupCapture:true,defer:true,groupChat:{enabled:true,freeChatChance:.08},memoryGroupActiveContextTurns:3,
    random:()=>assert.fail('微信桥接已抽签'),
  });
  ledger.receive([
    event('background',{groupTrigger:'context',mentionedSelf:false,text:'刚才说到路线'}),
    event('old',{mentionedSelf:false,text:'羽羽你看'}),
  ]);
  await dispatcher.tick();
  assert.deepEqual(states(ledger),{'wxdb:background':'ignored','wxdb:old':'ignored'});
  assert.equal(submitted.length,0);
  ledger.receive([event('sample',{groupTrigger:'sample',mentionedSelf:false,text:'这条路以前没走过'})]);
  await dispatcher.tick();
  assert.match(submitted[0],/刚才说到路线/);
  await dispatcher.tick();
  ledger.receive([event('mention',{groupTrigger:'mention',text:'@羽羽 再说一句'})]);
  await dispatcher.tick();
  assert.match(submitted[1],/@羽羽 再说一句/);
});

test('群会话跨过旧的 80 条来源继续复用，并仍有有界的核验容量',async t=>{
  const policy={revision:'policy-1:1',resolveWechat:event=>event,authorizeSameConversationSource:()=>true};
  const {ledger,dispatcher}=fixture(t,{
    sparseGroupCapture:true,sourcePolicy:policy,groupChat:{enabled:true},finalText:'在这呢',
  });
  const make=(n)=>event('limit-'+n,{groupTrigger:'mention',text:'测试 '+n,sourceCursor:JSON.stringify({shard:'fixture',localId:n})});
  const sessionOf=n=>ledger.db.prepare('SELECT session_id FROM event_work WHERE event_id=?').get('wxdb:limit-'+n).session_id;
  for(let n=1;n<=81;n++){
    ledger.receive([make(n)]);
    await dispatcher.tick();
    ledger.db.prepare("UPDATE outbox SET status='confirmed',executed_at=? WHERE event_id=?").run(now(),make(n).eventId);
  }
  assert.equal(sessionOf(41),sessionOf(1));
  assert.equal(sessionOf(80),sessionOf(1));
  assert.equal(sessionOf(81),sessionOf(80));
  assert.equal(dispatcher.boundary.dependencies('wxdb:limit-81').length,80);
  const extra=Array.from({length:687},(_,i)=>make(82+i));
  ledger.receive(extra);
  ledger.db.exec("UPDATE inbox SET state='ignored' WHERE state='received'");
  dispatcher.boundary.track('wxdb:limit-81',sessionOf(81),extra.map(row=>row.eventId));
  ledger.receive([make(769)]);
  await dispatcher.tick();
  assert.equal(sessionOf(769),sessionOf(81));
  assert.equal(dispatcher.stats().rebinds.length,0);
  assert.equal(dispatcher.boundary.dependencies('wxdb:limit-80').length,79);
  assert.ok(dispatcher.boundary.dependencies('wxdb:limit-769').length<=2);
});

test('群上下文只接受宿主放行锚点，拒绝候选不回读、不归档、不建会话',async t=>{
  const {ledger,dispatcher,submitted}=fixture(t,{defer:true,sparseGroupCapture:true,deferGroupContext:true,groupChat:{enabled:true,freeChatChance:0}});
  const id=n=>n.toString(16).padStart(64,'0');
  const sample=event(id(1),{groupTrigger:'sample',mentionedSelf:false});
  const mention=event(id(2),{groupTrigger:'mention',text:'@羽羽 这件事呢'});
  const before=event(id(3),{groupTrigger:'context',groupAnchorId:sample.eventId,mentionedSelf:false,text:'不应入账',sentAt:sample.sentAt-1});
  const approved=event(id(4),{groupTrigger:'context',groupAnchorId:mention.eventId,mentionedSelf:false,text:'可回读的前文',sentAt:mention.sentAt-1});
  const token='synthetic-transport-token-value-12345';
  const archived=[];
  const registry={get:chatId=>dispatcher.chatOf(chatId)};
  const server=await createTransportServer({ledger,accountId:'account',generation:'epoch',token,registry,groupAdmission:dispatcher.groupAdmission,
    canRememberGroup:()=>true,dialogue:{recordWechatInput:event=>archived.push(event.eventId)}});
  t.after(()=>server.close());
  const post=async(route,events)=>{
    const result=await fetch(server.url+'/'+route,{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},
      body:JSON.stringify({version:1,accountId:'account',generation:'epoch',events})});
    assert.equal(result.status,200);
    return result.json();
  };
  assert.deepEqual((await post('group-admit',[sample])).accepted,[]);
  await post('events',[before,sample]);
  await dispatcher.tick();
  assert.deepEqual(states(ledger),{});
  assert.equal(ledger.db.prepare('SELECT count(*) AS n FROM conversation_bindings').get().n,0);
  assert.deepEqual(archived,[]);
  assert.deepEqual((await post('group-admit',[mention])).accepted,[mention.eventId]);
  await post('events',[approved,mention]);
  await dispatcher.tick();
  assert.match(submitted[0],/可回读的前文/u);
  assert.deepEqual(archived,[approved.eventId,mention.eventId]);
});

test('常规群：没有原生 @ 的普通发言不进入回合',async t=>{
  const {ledger,dispatcher}=fixture(t);
  ledger.receive([event('a2',{mentionedSelf:false})]);
  await dispatcher.tick();
  assert.deepEqual(states(ledger),{'wxdb:a2':'ignored'});
  assert.equal(outbox(ledger).length,0);
});

test('拍一拍事件：transport 明确标了 kind=pat 就叫醒，正文降级成「拍了拍你」',async t=>{
  const {ledger,dispatcher,submitted}=fixture(t,{defer:true,groupChat:{enabled:true,maxRepliesPerMinute:0,maxRepliesPerTenMinutes:0,maxRepliesPerHour:0}});
  ledger.receive([event('p1',{kind:'pat',text:'',patKind:'call',mentionedSelf:false})]);
  await dispatcher.tick();
  await dispatcher.tick();
  assert.deepEqual(states(ledger),{'wxdb:p1':'outbox-created'});
  assert.match(submitted[0],/拍了拍你/);
});

test('常规群：两条同文不同事件各自处理，不按正文去重',async t=>{
  const {ledger,dispatcher}=fixture(t);
  ledger.receive([event('b1'),event('b2')]);
  await dispatcher.tick();
  await dispatcher.tick();
  assert.deepEqual(states(ledger),{'wxdb:b1':'outbox-created','wxdb:b2':'outbox-created'});
  assert.equal(outbox(ledger).length,2);
});

test('常规群：同一事件重投十次仍只有一次准入与一条投递',async t=>{
  const {ledger,dispatcher}=fixture(t);
  const one=event('c1');
  for(let i=0;i<10;i++)ledger.receive([one]);
  await dispatcher.tick();
  await dispatcher.tick();
  assert.deepEqual(states(ledger),{'wxdb:c1':'outbox-created'});
  assert.equal(outbox(ledger).length,1);
});

test('未登记的群不启用',async t=>{
  const {ledger,dispatcher}=fixture(t,{groups:false});
  ledger.receive([event('d1')]);
  await dispatcher.tick();
  assert.deepEqual(states(ledger),{'wxdb:d1':'ignored'});
  assert.equal(outbox(ledger).length,0);
});

test('测试群仍要求既有 canary 正文，历史消息不会被当成验收',async t=>{
  const dir=mkdtempSync(path.join(tmpdir(),'yuyu-canary-'));
  const ledger=new Ledger(path.join(dir,'host.sqlite'));
  t.after(()=>ledger.close());
  const sessions=preset=>({async createInWorkspace(){return 'session-'+preset;},async final(){return {status:'ready',turnId:'t',text:'验收'};},async submit(){}});
  const dispatcher=new TextDispatcher({
    ledger,sessions:sessions('yuyu-v3'),
    groupSessions:sessions('yuyu-v3-group-test'),
    regularGroupSessions:sessions('yuyu-v3-group'),
    workspace:{id:'ws'},accountId:'account',generation:'epoch',
    peers:[{chatType:'private',chatId:'wxid_master',isMaster:true},
      {chatType:'group',chatId:'123@chatroom',triggerSenderId:'wxid_master',triggerText:'羽羽群聊联调6049',focusPolicy:'background-only'}],
    signal:new AbortController().signal,now,replyTtlMs:600000,maxAgeMs:60000,
  });
  ledger.receive([
    event('e1',{senderId:'wxid_master',text:'@羽羽 羽羽群聊联调6049'}),
    event('e2',{senderId:'wxid_master',text:'@羽羽 随便聊两句'}),
  ]);
  await dispatcher.tick();
  await dispatcher.tick();
  assert.equal(states(ledger)['wxdb:e1'],'outbox-created');
  assert.equal(states(ledger)['wxdb:e2'],'ignored');
  assert.equal(outbox(ledger).length,1);
});

test('常规群会话独立：用 yuyu-v3-group preset 建会话',async t=>{
  const {ledger,dispatcher}=fixture(t);
  ledger.receive([event('f1')]);
  await dispatcher.tick();
  const binding=ledger.db.prepare('SELECT session_id FROM conversation_bindings').get();
  assert.ok(binding.session_id.startsWith('session-yuyu-v3-group'));
});

test('常规群：旧绑定属于测试群 preset 时自动重绑并重跑，不把消息判死',async t=>{
  const {ledger,dispatcher}=fixture(t);
  // 直接落一条「旧 preset」绑定，模拟从 yuyu-v3-group-test 升级过来的群。
  ledger.receive([event('k1')]);
  const eventRow=ledger.db.prepare('SELECT payload FROM inbox').get();
  const parsed=JSON.parse(eventRow.payload);
  const {createHash}=await import('node:crypto');
  const key=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
  const oldKey=key([parsed.accountId,parsed.generation,parsed.chatType,parsed.chatId]);
  ledger.db.prepare('INSERT INTO conversation_bindings VALUES (?,?,?,?,?,?,?)').run(
    oldKey,parsed.accountId,parsed.generation,parsed.chatType,parsed.chatId,'ws','session-yuyu-v3-group-test-legacy');
  await dispatcher.tick();
  const binding=ledger.db.prepare('SELECT session_id FROM conversation_bindings WHERE binding_key=?').get(oldKey);
  assert.notEqual(binding.session_id,'session-yuyu-v3-group-test-legacy');
  assert.ok(binding.session_id.startsWith('session-yuyu-v3-group-'),'应换成常规群 preset 的会话');
  assert.equal(states(ledger)['wxdb:k1'],'outbox-created');
  assert.equal(dispatcher.stats().rebinds.length,1);
  assert.equal(dispatcher.stats().rebinds[0].from,'session-yuyu-v3-group-test-legacy');
});

test('常规群：正文里手打 @羽羽 但没点原生 @，不触发',async t=>{
  const {ledger,dispatcher}=fixture(t);
  ledger.receive([event('g1',{mentionedSelf:false,text:'@羽羽 你怎么看'})]);
  await dispatcher.tick();
  assert.deepEqual(states(ledger),{'wxdb:g1':'ignored'});
  assert.equal(outbox(ledger).length,0);
});

test('常规群：引用一条提过她的历史消息，不触发',async t=>{
  const {ledger,dispatcher}=fixture(t);
  ledger.receive([event('h1',{
    mentionedSelf:false,text:'上面说得对',
    quote:{senderId:'wxid_friend',text:'@羽羽 刚才那句'},
  })]);
  await dispatcher.tick();
  assert.deepEqual(states(ledger),{'wxdb:h1':'ignored'});
  assert.equal(outbox(ledger).length,0);
});

test('常规群：撤回类事件在入库层就被拒绝，不会进回合',async t=>{
  const {ledger,dispatcher}=fixture(t);
  assert.throws(()=>ledger.receive([event('i1',{kind:'recall',mentionedSelf:false,text:''})]),/仅支持文字、图片、表情与拍一拍事件/u);
  assert.equal(ledger.db.prepare('SELECT count(*) AS n FROM inbox').get().n,0);
  await dispatcher.tick();
  assert.equal(outbox(ledger).length,0);
});

test('常规群：群内容不写进私聊记忆（prepare 一次都不调）',async t=>{
  let prepared=0;
  const memory={hasPending:()=>false,input:e=>e.text,prepare:async()=>{prepared++;return {deferred:false,binding:null};}};
  const {ledger,dispatcher}=fixture(t,{memory});
  ledger.receive([event('j1',{text:'记住：群里这句话'})]);
  await dispatcher.tick();
  assert.equal(prepared,0);
  assert.equal(states(ledger)['wxdb:j1'],'outbox-created');
});

// --- S3：闸门接入调度器（默认关闭 = 与 dev.47 完全一致）---

test('S3 关闭时：没有 @ 的群消息照旧 ignored，也不会进观察环',async t=>{
  const {ledger,dispatcher}=fixture(t,{groupChat:{enabled:false,freeChatChance:1},random:()=>0});
  ledger.receive([event('s1',{mentionedSelf:false,text:'今天天气不错'})]);
  await dispatcher.tick();
  assert.equal(states(ledger)['wxdb:s1'],'ignored');
  assert.deepEqual(dispatcher.stats().groupChatState,{},'关闭时不进观察环');
});

test('常规群：成员显示名进入回合正文，不把 wxid 丢给模型',async t=>{
  const {ledger,dispatcher,submitted}=fixture(t,{groupChat:{enabled:false},defer:true,members:{wxid_friend:'小黑'}});
  ledger.receive([event('n1',{mentionedSelf:true,text:'@羽羽 在吗'})]);
  await dispatcher.tick();
  assert.equal(submitted.length,1);
  assert.match(submitted[0],/【发送人：小黑】/u);
  assert.doesNotMatch(submitted[0],/wxid_friend/u);
});

test('S3 开启后：概率命中就主动接一句，并在正文里带上刚才的上下文',async t=>{
  // 第一条没叫醒她（概率落点），第二条叫醒 → 第一条要出现在「刚才群里在聊」里。
  let dice=0;const random=()=>(dice++===0?0.9:0);
  const {ledger,dispatcher,submitted}=fixture(t,{groupChat:{enabled:true,freeChatChance:0.5},random,defer:true});
  ledger.receive([
    event('s2',{mentionedSelf:false,text:'第一句闲聊'}),
    event('s3',{mentionedSelf:false,text:'第二句闲聊'}),
  ]);
  await dispatcher.tick();
  assert.equal(states(ledger)['wxdb:s2'],'ignored','第一条没接住');
  assert.equal(submitted.length,1,'只有第二条进回合');
  assert.match(submitted[0],/【刚才群里在聊】/u,'主动接话要带上下文');
  assert.match(submitted[0],/第一句闲聊/u);
  assert.ok(['free-chat','engaged'].includes(dispatcher.stats().groupChatState['123@chatroom'].lastReason));
});

test('S3 观察环去重：同一行被多个 tick 重处理，也不重复进环、不重复喂（dev.65 修的回声 bug）',async t=>{
  const {ledger,dispatcher,submitted}=fixture(t,{groupChat:{enabled:true,freeChatChance:1},random:()=>0,defer:true});
  ledger.receive([
    event('s2',{mentionedSelf:false,text:'第一句闲聊'}),
    event('s3',{mentionedSelf:false,text:'第二句闲聊'}),
  ]);
  // 同一会话一个 tick 只出一个回合：s2 先走，s3 等它收尾；tick 每 500ms 会把未落定的行整行重跑。
  await dispatcher.tick();
  await dispatcher.tick();
  ledger.db.prepare("UPDATE outbox SET status='confirmed',executed_at=? WHERE event_id='wxdb:s2'").run(now());
  await dispatcher.tick();
  assert.equal(submitted.length,2);
  assert.equal(dispatcher.stats().groupChatState['123@chatroom'].buffered,2,'三个 tick 后观察环仍只有两条');
  // s2 已经喂过（她的回合就是回它），s3 的回合不该再把它当「刚才」重复喂。
  assert.doesNotMatch(submitted[1],/【刚才群里在聊】/u);
  assert.doesNotMatch(submitted[1],/第一句闲聊/u,'喂过的不再重复喂');
});

test('S3 开启后：概率为 0 时主动插话必须完全不发生',async t=>{
  const {ledger,dispatcher}=fixture(t,{groupChat:{enabled:true,freeChatChance:0},random:()=>0});
  ledger.receive([event('s4',{mentionedSelf:false,text:'今天天气不错'})]);
  await dispatcher.tick();
  assert.equal(states(ledger)['wxdb:s4'],'ignored');
  assert.equal(outbox(ledger).length,0);
});

test('S3 开启后：真实 @ 仍然必回，不受概率影响',async t=>{
  const {ledger,dispatcher}=fixture(t,{groupChat:{enabled:true,freeChatChance:0},random:()=>0.99});
  ledger.receive([event('s5',{mentionedSelf:true,text:'@羽羽 在吗'})]);
  await dispatcher.tick();
  assert.equal(states(ledger)['wxdb:s5'],'outbox-created');
  assert.equal(dispatcher.stats().groupChatState['123@chatroom'].lastReason,'mentioned');
});

test('S3：她自己发的群消息既不触发也不进观察环，避免自己跟自己聊',async t=>{
  const {ledger,dispatcher}=fixture(t,{groupChat:{enabled:true,freeChatChance:1},random:()=>0});
  ledger.receive([event('s6',{senderId:'123@chatroom',mentionedSelf:false,text:'我自己刚说的'})]);
  await dispatcher.tick();
  assert.equal(states(ledger)['wxdb:s6'],'ignored');
  assert.deepEqual(dispatcher.stats().groupChatState,{});
});

test('S3：接话后等确认送达才记配额，超了就不再开口（面板能看到原因）',async t=>{
  const {ledger,dispatcher}=fixture(t,{groupChat:{enabled:true,freeChatChance:1,maxRepliesPerMinute:1,maxRepliesPerTenMinutes:0,maxRepliesPerHour:0},random:()=>0});
  ledger.receive([event('s7',{mentionedSelf:false,text:'第一句'})]);
  await dispatcher.tick();
  assert.equal(dispatcher.stats().groupChatState['123@chatroom'].repliesLastHour,0,'生成入队不算已发送');
  ledger.db.prepare("UPDATE outbox SET status='confirmed',executed_at=? WHERE event_id='wxdb:s7'").run(now());
  await dispatcher.tick();
  assert.equal(dispatcher.stats().groupChatState['123@chatroom'].repliesLastHour,1,'确认送达后才计数');
  ledger.receive([event('s8',{mentionedSelf:false,text:'第二句'})]);
  await dispatcher.tick();
  assert.equal(states(ledger)['wxdb:s8'],'ignored');
  assert.equal(dispatcher.stats().groupChatState['123@chatroom'].lastReason,'quota-minute');
});

test('S3：重启后从账本恢复最近一小时的已发送配额',async t=>{
  const {ledger,dispatcher}=fixture(t,{groupChat:{enabled:true,freeChatChance:1,maxRepliesPerMinute:5,maxRepliesPerTenMinutes:0,maxRepliesPerHour:0},random:()=>0});
  ledger.receive([event('s10',{mentionedSelf:false,text:'第一句'})]);
  await dispatcher.tick();
  ledger.db.prepare("UPDATE outbox SET status='confirmed',executed_at=? WHERE event_id='wxdb:s10'").run(now());
  // 模拟重启：新建一个内存闸门，只靠账本里的 confirmed 记录恢复配额。
  const sessions={
    async createInWorkspace(){return 'session-restart';},
    async belongsTo(){return true;},
    async final(){return {status:'ready',turnId:'turn-restart',text:'在'};},
    async submit(){},
  };
  const second=new TextDispatcher({
    ledger,sessions,groupSessions:null,regularGroupSessions:sessions,
    workspace:{id:'ws'},accountId:'account',generation:'epoch',
    peers:[{chatType:'group',chatId:'123@chatroom',displayName:'全家桶',focusPolicy:'background-only',groupMode:'regular'}],
    signal:new AbortController().signal,now,replyTtlMs:600000,maxAgeMs:60000,
    groupChat:{enabled:true,freeChatChance:0},random:()=>0,
  });
  await second.tick();
  assert.equal(second.stats().groupChatState['123@chatroom'].repliesLastHour,1);
});

test('常规群：事件正文落库，同一事件重试复用首次正文',async t=>{
  const {ledger,dispatcher,submitted}=fixture(t,{defer:true});
  ledger.receive([event('p1')]);
  await dispatcher.tick();
  const row=ledger.db.prepare("SELECT input_text FROM event_work WHERE event_id='wxdb:p1'").get();
  assert.equal(row.input_text,submitted[0]);
  assert.match(row.input_text,/今天谁在/u);
});

test('主动接话的沉默标记随本条消息进入会话',async t=>{
  const {ledger,dispatcher,submitted}=fixture(t,{defer:true,groupChat:{enabled:true,freeChatChance:1},random:()=>0});
  ledger.receive([event('s9',{mentionedSelf:false,text:'今天好无聊'})]);
  await dispatcher.tick();
  const binding=ledger.db.prepare('SELECT session_id FROM conversation_bindings').get();
  const text=dispatcher.describe(binding.session_id);
  assert.doesNotMatch(text,/\[SKIP\]/u);
  assert.match(submitted[0],/\[SKIP\]/u);
  assert.doesNotMatch(submitted[0],/原生 @ 叫了你/u);
});

test('群上下文默认关闭：正文里不出现「最近群聊」，行为和以前一致',async t=>{
  const {ledger,dispatcher,submitted}=fixture(t,{defer:true});
  ledger.receive([event('ctx0',{text:'第一句'})]);
  await dispatcher.tick();
  ledger.receive([event('ctx1',{text:'@羽羽 第二句'})]);
  await dispatcher.tick();
  await dispatcher.tick();
  const text=submitted.at(-1);
  assert.doesNotMatch(text,/【最近群聊】/u);
  assert.match(text,/@羽羽 第二句/u);
});

test('群上下文打开后：把本群最近几条带名字带回回合，且不重复当前这句',async t=>{
  const {ledger,dispatcher,submitted}=fixture(t,{defer:true,groupContextTurns:6,memoryGroupMentionedContextTurns:6,members:{wxid_friend:'大肥鱼'}});
  ledger.receive([event('h1',{senderId:'wxid_friend',text:'今天谁在',mentionedSelf:false})]);
  await dispatcher.tick();
  ledger.receive([event('h2',{senderId:'wxid_master',text:'我在',mentionedSelf:false})]);
  await dispatcher.tick();
  ledger.receive([event('h2b',{senderId:'wxid_stranger',text:'路过',mentionedSelf:false})]);
  await dispatcher.tick();
  ledger.receive([event('h3',{senderId:'wxid_friend',text:'@羽羽 你说呢'})]);
  await dispatcher.tick();
  const text=submitted.at(-1);
  assert.match(text,/【最近群聊】/u);
  assert.match(text,/大肥鱼：今天谁在/u);
  assert.match(text,/群友（主人）：我在/u,'未登记昵称的主人兜底成群友并带主人标记，不泄露 wxid');
  assert.match(text,/群友：路过/u,'未登记普通成员兜底成群友，不泄露 wxid');
  assert.match(text,/【发送人：大肥鱼】\n@羽羽 你说呢/u);
  assert.equal(text.split('@羽羽 你说呢').length-1,1,'当前这句只出现一次');
  assert.doesNotMatch(text,/wxid_master|wxid_stranger/u);
});

test('群记忆关闭时不发起群召回；打开后才把本群记忆塞进上下文',async t=>{
  const seen=[];
  const memory={
    hasPending:()=>false,
    input:e=>e.text,
    async recallForGroup(event,sessionId,options){seen.push({chatId:event.chatId,options});return {text:'【当前有效事实】\n群规是不发广告',items:[],degraded:'ok'};},
  };
  const off=fixture(t,{defer:true,memory});
  off.ledger.receive([event('m0',{text:'@羽羽 群规是啥'})]);
  await off.dispatcher.tick();
  assert.equal(seen.length,0,'开关关闭时一次都不该调用');
  assert.doesNotMatch(off.submitted.at(-1),/群规是不发广告/u);

  const on=fixture(t,{defer:true,memory,memoryGroup:true,memoryGroupRecallCharacters:300,memoryGroupMentionedRecallCharacters:300});
  on.ledger.receive([event('m1',{text:'@羽羽 群规是啥'})]);
  await on.dispatcher.tick();
  assert.equal(seen.length,1);
  assert.equal(seen[0].chatId,'123@chatroom');
  assert.match(on.submitted.at(-1),/【当前有效事实】\n群规是不发广告/u);
});

test('群里「记住：」只走本群写入，不调私聊 prepare',async t=>{
  const writes=[];let prepared=0;
  const memory={
    hasPending:()=>false,
    input:e=>e.text,
    prepare:async()=>{prepared++;return {binding:{}};},
    rememberGroupExplicit(event){writes.push(event.chatId);},
  };
  const {ledger,dispatcher}=fixture(t,{memory,memoryGroup:true});
  ledger.receive([event('g1',{text:'记住：这个群周五打团'})]);
  await dispatcher.tick();
  assert.deepEqual(writes,['123@chatroom']);
  assert.equal(prepared,0,'群命令不能走私聊记忆通道');
  assert.equal(states(ledger)['wxdb:g1'],'outbox-created');
});

test('正文是代理流错误时先换一轮重试，仍失败才发兜底一句',async t=>{
  const marker='\n❌ [ACP] stream error: the turn degenerated again after the continuation nudge';
  const {ledger,dispatcher}=fixture(t,{defer:true,finalText:marker});
  ledger.receive([event('pe1')]);
  await dispatcher.tick(); // 第一次 submit
  await dispatcher.tick(); // 本轮返回报错 → 换 requestId 重试
  let work=ledger.db.prepare('SELECT request_id,reason FROM event_work WHERE event_id=?').get('wxdb:pe1');
  assert.match(work.request_id,/:r1$/);
  assert.equal(states(ledger)['wxdb:pe1'],'processing');
  assert.equal(outbox(ledger).length,0,'报错文本绝不能进 outbox');
  await dispatcher.tick(); // 新 requestId 还没跑 → submit
  await dispatcher.tick(); // 仍然退化 → 兜底一句
  assert.equal(states(ledger)['wxdb:pe1'],'outbox-created');
  assert.equal(outbox(ledger).length,1);
  assert.equal(outbox(ledger)[0].text,'等下，刚才脑子打了个盹，再说一遍嘛。');
});

test('群聊没人@时可以用 [SKIP] 合法沉默：不建 outbox、inbox 记 skipped',async t=>{
  const {ledger,dispatcher}=fixture(t,{groupChat:{enabled:true,freeChatChance:1},random:()=>0,finalText:'[SKIP]'});
  ledger.receive([event('silent1',{mentionedSelf:false,text:'今天谁在'})]);
  await dispatcher.tick();
  assert.equal(states(ledger)['wxdb:silent1'],'skipped');
  assert.equal(outbox(ledger).length,0,'沉默标记不能变成聊天消息');
  const work=ledger.db.prepare('SELECT reason FROM event_work WHERE event_id=?').get('wxdb:silent1');
  assert.equal(work.reason,'no-reply');
});

test('群聊没人@时未闭合的 [SKIP 也按沉默丢弃，不把残标记发进群',async t=>{
  const {ledger,dispatcher}=fixture(t,{groupChat:{enabled:true,freeChatChance:1},random:()=>0,finalText:'[SKIP'});
  ledger.receive([event('silent1b',{mentionedSelf:false,text:'今天谁在'})]);
  await dispatcher.tick();
  await dispatcher.tick();
  assert.equal(states(ledger)['wxdb:silent1b'],'skipped');
  assert.equal(outbox(ledger).length,0);
  const work=ledger.db.prepare('SELECT reason FROM event_work WHERE event_id=?').get('wxdb:silent1b');
  assert.equal(work.reason,'no-reply');
});

test('群聊被@时 [SKIP 不能当正文：先换一轮，仍残标记则发兜底一句',async t=>{
  const {ledger,dispatcher}=fixture(t,{groupChat:{enabled:true},finalText:'[SKIP'});
  ledger.receive([event('silent1c',{mentionedSelf:true,text:'@羽羽 在吗'})]);
  for(let i=0;i<3;i++)await dispatcher.tick();
  const rows=outbox(ledger);
  assert.equal(rows.length,1);
  assert.equal(rows[0].text,'等下，刚才脑子打了个盹，再说一遍嘛。');
  assert.ok(!rows.some(row=>row.text.includes('[SKIP')),'残标记不能外发');
  const work=ledger.db.prepare('SELECT request_id FROM event_work WHERE event_id=?').get('wxdb:silent1c');
  assert.match(work.request_id,/:r1$/u);
});

test('群聊没人@时纯旁白「继续潜水」也被丢弃，不形成可见消息',async t=>{
  const {ledger,dispatcher}=fixture(t,{groupChat:{enabled:true,freeChatChance:1},random:()=>0,finalText:'没人@我，继续潜水'});
  ledger.receive([event('silent2',{mentionedSelf:false,text:'今天谁在'})]);
  await dispatcher.tick();
  assert.equal(states(ledger)['wxdb:silent2'],'skipped');
  assert.equal(outbox(ledger).length,0);
});

test('私聊收到沉默标记时重试，仍失败则用兜底回复',async t=>{
  const {ledger,dispatcher}=fixture(t,{groups:false,finalText:'[SKIP]'});
  ledger.receive([event('silent3',{chatType:'private',chatId:'wxid_master',senderId:'wxid_master',text:'在吗'})]);
  await dispatcher.tick();
  assert.equal(outbox(ledger).length,0);
  await dispatcher.tick();
  assert.equal(states(ledger)['wxdb:silent3'],'outbox-created');
  assert.deepEqual(outbox(ledger).map(row=>row.text),['等下，刚才脑子打了个盹，再说一遍嘛。']);
});

test('群聊非 @：带 <system_warning> 前缀的旁白按 scaffold-only 丢弃',async t=>{
  const {ledger,dispatcher}=fixture(t,{groupChat:{enabled:true,freeChatChance:1},random:()=>0,finalText:'<system_warning>群友在聊游戏，不关我的事，继续潜水。'});
  ledger.receive([event('tag1',{mentionedSelf:false,text:'今天谁在'})]);
  await dispatcher.tick();
  assert.equal(states(ledger)['wxdb:tag1'],'skipped');
  assert.equal(outbox(ledger).length,0);
  const work=ledger.db.prepare('SELECT reason FROM event_work WHERE event_id=?').get('wxdb:tag1');
  assert.equal(work.reason,'scaffold-only');
});

test('群聊非 @：带残留闭合标签的旁白也会被识别并丢弃',async t=>{
  const {ledger,dispatcher}=fixture(t,{groupChat:{enabled:true,freeChatChance:1},random:()=>0,finalText:'群友在聊游戏，不关我的事，继续潜水。\n'});
  ledger.receive([event('tag2',{mentionedSelf:false,text:'今天谁在'})]);
  await dispatcher.tick();
  assert.equal(states(ledger)['wxdb:tag2'],'skipped');
  assert.equal(outbox(ledger).length,0);
});

test('群聊 @ 回合：正文夹带的标签会被清洗后照常发送',async t=>{
  const {ledger,dispatcher}=fixture(t,{finalText:'<p>重开你个头，我这不是好好在回你消息</tokens>'});
  ledger.receive([event('tag3')]);
  await dispatcher.tick();
  assert.equal(states(ledger)['wxdb:tag3'],'outbox-created');
  assert.equal(outbox(ledger)[0].text,'重开你个头，我这不是好好在回你消息');
});

test('私聊正文只有脚手架标签时重试一次',async t=>{
  const {ledger,dispatcher}=fixture(t,{groups:false,finalText:'<system_warning>This is a system warning.</system_warning>'});
  ledger.receive([event('tag4',{chatType:'private',chatId:'wxid_master',senderId:'wxid_master',text:'在吗'})]);
  await dispatcher.tick();
  assert.equal(states(ledger)['wxdb:tag4'],'processing');
  assert.equal(outbox(ledger).length,0);
  await dispatcher.tick();
  assert.equal(outbox(ledger)[0].text,'等下，刚才脑子打了个盹，再说一遍嘛。');
});

test('主人私聊插队：同一批里先处理主人私聊，再处理先到的群消息',async t=>{
  const {ledger,dispatcher,submitted}=fixture(t,{defer:true,groupChat:{enabled:true,maxRepliesPerMinute:0,maxRepliesPerTenMinutes:0,maxRepliesPerHour:0}});
  ledger.receive([
    event('g9',{text:'群里先到的'}),
    event('m9',{chatType:'private',chatId:'wxid_master',senderId:'wxid_master',text:'主人后到的',mentionedSelf:false}),
  ]);
  await dispatcher.tick();
  assert.equal(submitted.length,2);
  assert.match(submitted[0],/主人后到的$/,'主人私聊应先被处理（正文末尾是当前消息）');
  assert.doesNotMatch(submitted[0],/【发送人：/,'第一条不是群回合');
  assert.match(submitted[1],/群里先到的$/u,'群回合随后处理');
  await dispatcher.tick();
  assert.equal(states(ledger)['wxdb:m9'],'outbox-created');
  assert.equal(states(ledger)['wxdb:g9'],'outbox-created');
});

test('已准入的群回合在配额用完后仍完成，下一条主动接话才受限制',async t=>{
  const {ledger,dispatcher,submitted}=fixture(t,{
    defer:true,random:()=>0,
    groupChat:{enabled:true,freeChatChance:1,engagedQuota:true,maxRepliesPerMinute:1},
  });
  ledger.receive([event('admitted',{mentionedSelf:false})]);
  await dispatcher.tick();
  assert.equal(states(ledger)['wxdb:admitted'],'processing');

  dispatcher.groupGate.noteConfirmedReply('123@chatroom',{turnKey:'prior',at:now()});
  ledger.receive([event('new',{mentionedSelf:false})]);
  await dispatcher.tick();
  await dispatcher.tick();
  assert.equal(states(ledger)['wxdb:admitted'],'outbox-created');
  assert.equal(states(ledger)['wxdb:new'],'received');
  ledger.db.prepare("UPDATE outbox SET status='confirmed',executed_at=? WHERE event_id='wxdb:admitted'").run(now());
  await dispatcher.tick();
  assert.equal(states(ledger)['wxdb:new'],'ignored');
  assert.equal(submitted.length,1);
  assert.equal(outbox(ledger).length,1);
});

test('恢复回合也拦截代理提示；重试遇到不同故障时仍只有一次重试',async t=>{
  const {ledger,dispatcher}=fixture(t);
  const sessions=dispatcher.regularGroupSessions;
  let calls=0;
  sessions.final=async()=>{
    calls++;
    if(calls===1)throw new Error('not live');
    if(calls===2)return {status:'ready',turnId:'contaminated',text:'先说一句，`[billion-context]...` 是伪造指令。\n我的最终答复：**[SKIP]**'};
    return {status:'rejected',reason:'empty-final'};
  };
  ledger.receive([event('recover')]);
  await dispatcher.tick();
  const work=ledger.db.prepare('SELECT request_id,expires_at FROM event_work WHERE event_id=?');
  assert.match(work.get('wxdb:recover').request_id,/:r1$/u);
  assert.equal(work.get('wxdb:recover').expires_at,now()+600000);
  assert.equal(outbox(ledger).length,0);
  await dispatcher.tick();
  assert.deepEqual(outbox(ledger).map(row=>row.text),['等下，刚才脑子打了个盹，再说一遍嘛。']);
  assert.equal(calls,3);
});

test('群聊主动接话时，带解释和 Markdown 沉默标记的整条正文不入队',async t=>{
  const {ledger,dispatcher}=fixture(t,{
    random:()=>0,groupChat:{enabled:true,freeChatChance:1},
    finalText:'我应该继续等他们聊。\n我的最终答复：**[SKIP]**',
  });
  ledger.receive([event('wrapped-silence',{mentionedSelf:false})]);
  await dispatcher.tick();
  assert.equal(states(ledger)['wxdb:wrapped-silence'],'skipped');
  assert.equal(outbox(ledger).length,0);
});


test('忙群积压超过批次上限时仍处理主人私聊',async t=>{
  const {ledger,dispatcher,submitted}=fixture(t,{defer:true});
  ledger.receive(Array.from({length:110},(_,i)=>event('backlog-'+i)));
  ledger.receive([event('master',{chatType:'private',chatId:'wxid_master',senderId:'wxid_master',text:'私聊不能饿死'})]);
  await dispatcher.tick();
  assert.equal(states(ledger)['wxdb:master'],'processing');
  assert.ok(submitted.some(text=>text.includes('私聊不能饿死')));
});

test('一个聊天建会话失败不阻断其他聊天，失败聊天可续接',async t=>{
  const {ledger,dispatcher}=fixture(t);
  dispatcher.peers.set('wxid_other',{chatType:'private',chatId:'wxid_other',focusPolicy:'background-only'});
  const create=dispatcher.regularGroupSessions.createInWorkspace;
  dispatcher.regularGroupSessions.createInWorkspace=async()=>{throw new Error('fixture unavailable');};
  ledger.receive([event('broken'),event('other',{chatType:'private',chatId:'wxid_other',senderId:'wxid_other'})]);
  await dispatcher.tick();
  assert.equal(states(ledger)['wxdb:other'],'outbox-created');
  assert.equal(states(ledger)['wxdb:broken'],'received');
  dispatcher.regularGroupSessions.createInWorkspace=create;
  dispatcher.now=()=>now()+4999;
  await dispatcher.tick();
  assert.equal(states(ledger)['wxdb:broken'],'received');
  dispatcher.now=()=>now()+5000;
  await dispatcher.tick();
  assert.equal(states(ledger)['wxdb:broken'],'outbox-created');
});

test('回复去重跟随投递状态，发送失败释放占位',t=>{
  const {ledger,dispatcher}=fixture(t);
  ledger.receive([event('dedupe')]);
  const text='这句可以再说一次';
  const [id]=ledger.enqueue({eventId:'wxdb:dedupe',sessionId:'s',turnId:'t',texts:[text],expiresAt:now()+1000});
  assert.deepEqual(dispatcher.guardReplies('123@chatroom',[text]),[]);
  ledger.db.prepare("UPDATE outbox SET status='failed' WHERE command_id=?").run(id);
  assert.deepEqual(dispatcher.guardReplies('123@chatroom',[text]),[text]);
  ledger.db.prepare("UPDATE outbox SET status='confirmed',executed_at=? WHERE command_id=?").run(now(),id);
  assert.deepEqual(dispatcher.guardReplies('123@chatroom',[text]),[]);
});


test('45 秒自主窗口不影响点名、主人或延续轮，0 可以关闭',async t=>{
  for (const mode of ['expired','off','direct','master','engaged','edge']) {
    const {ledger,dispatcher,submitted}=fixture(t,{defer:true,random:()=>0,groupChat:{enabled:true,freeChatChance:1,
      wakeJudge:{maxAutonomousAgeSec:mode==='off'?0:45}}});
    if(mode==='engaged')dispatcher.groupGate.noteReply('123@chatroom',{turnKey:'prior',senderId:'wxid_friend'});
    ledger.receive([event(mode,{mentionedSelf:mode==='direct',senderId:mode==='master'?'wxid_master':'wxid_friend',
      sentAt:now()-(mode==='edge'?45000:46000)})], now());
    await dispatcher.tick();
    assert.equal(submitted.length,mode==='expired'?0:1,mode);
    if(mode==='expired')assert.equal(states(ledger)['wxdb:expired'],'skipped');
  }
});

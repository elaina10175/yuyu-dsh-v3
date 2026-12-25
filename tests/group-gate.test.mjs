// S3：常规群接话闸门（离线、不碰微信）。
// 口径见 HANDOFF §12.5：@ 必回、概率插话可关、配额、互动窗口、「在跟别人聊」不接。
import test from 'node:test';
import assert from 'node:assert/strict';
import {DEFAULT_GROUP_CHAT,createGroupGate,detectSeriousContext,normalizeGroupChat} from '../src/harness/group-gate.js';

// 可控时钟：让配额/窗口这些时间相关的判断变成确定的算术。
const clock=(start=1_000_000)=>{const box={t:start};const read=()=>box.t;read.advance=ms=>{box.t+=ms;};read.set=value=>{box.t=value;};return read;};
// 可控随机：不靠概率碰运气。
const dice=sequence=>{let i=0;return()=>sequence[Math.min(i++,sequence.length-1)];};

const open=(over={})=>createGroupGate({settings:{...DEFAULT_GROUP_CHAT,enabled:true,...over},personaNames:['羽羽'],now:clock(),random:dice([0.99])});

test('识别严肃话题和明确的停止玩笑请求，跳过明显玩梗', () => {
  for (const text of ['先说正事吧', '刚收到住院通知', '家里人去世了', '我失恋了，很难过', '帮我想想怎么办',
    '笑死，先别开玩笑', '紧急求助：家人失联', '不是开玩笑，家人正在抢救，紧急求助', '哈哈，出大事了']) {
    assert.equal(detectSeriousContext(text), true, text);
  }
  for (const text of ['哈哈我要崩溃了', '笑死，出大事了狗头', '我开玩笑呢，说正事', '晚饭吃了什么',
    '救命啊笑死', '救命啊这图太抽象', '求助推荐鼠标', '求助推荐个鼠标']) {
    assert.equal(detectSeriousContext(text), false, text);
    const gate = open();
    gate.noteIncoming('g', { text });
    assert.equal(gate.seriousContext('g'), false, text);
  }
});

test('严肃冷却期间无 @ 点名仍受静默、收尾和配额约束', () => {
  const named = { senderId: 'a', text: '羽羽，你怎么看' };
  const check = (gate, reason, wake = false) => {
    gate.noteSeriousContext('g', '先说正事');
    assert.deepEqual(gate.decide('g', named), { wake, reason, seriousContext: true });
  };
  check(open({ requireAt: false }), 'named', true);
  check(open({ requireAt: false, quiet: true }), 'quiet');
  const silent = open({ requireAt: false });
  silent.decide('g', { text: '羽羽闭嘴' });
  check(silent, 'silence');
  check(createGroupGate({ settings: { enabled: true, requireAt: false }, now: clock(),
    closureCheck: () => ({ active: true }) }), 'closure-cooldown');
  for (const [setting, reason] of [
    ['maxRepliesPerMinute', 'quota-minute'], ['maxRepliesPerTenMinutes', 'quota-ten-minutes'],
    ['maxRepliesPerHour', 'quota-hour'], ['globalRepliesPerMinute', 'quota-global'],
  ]) {
    const gate = open({ requireAt: false, engagedQuota: false, [setting]: 1 });
    gate.noteReply('g', { senderId: named.senderId });
    gate.noteConfirmedReply('g', { turnKey: 'confirmed' });
    check(gate, reason);
  }
  const cold = open({ requireAt: false, coldReplyPer10Min: 1 });
  check(cold, 'named', true);
  cold.noteConfirmedReply('g', { turnKey: 'cold-reply' });
  check(cold, 'cold-limit');
  const soft = createGroupGate({ settings: { enabled: true, requireAt: false }, now: clock(),
    localFilter: { maxSoftPerMinute: 1 } });
  check(soft, 'named', true);
  check(soft, 'local-filter:soft-rate-limit');
});

test('严肃冷却刷新三分钟，压制所有软唤醒且允许显式呼叫', () => {
  const now = clock();
  const gate = createGroupGate({
    settings: { enabled: true, freeChatChance: 1, wakeJudge: { mode: 'rules+model' } },
    now, random: () => 0,
  });
  gate.noteReply('g', { senderId: 'a', turnKey: 'previous' });
  gate.noteIncoming('g', { eventId: 'serious', text: '不是开玩笑，家人正在抢救，紧急求助' });
  const quiet = { wake: false, reason: 'serious-cooldown', seriousContext: true };
  assert.deepEqual(gate.decide('g', { senderId: 'a', text: '你怎么看' }), quiet);
  assert.deepEqual(gate.decide('g', { senderId: 'b', text: '羽羽觉得呢' }), quiet);
  assert.deepEqual(gate.decide('g', { senderId: 'b', text: '今天晚上吃什么', sampled: true }), quiet);
  assert.deepEqual(gate.decide('g', { senderId: 'b', text: '我们今天晚上去哪' }), quiet);
  assert.equal(gate.canRunTopicJudge('g').reason, 'serious-cooldown');
  for (const [reason, call] of Object.entries({
    mentioned: { mentionedSelf: true }, directed: { directed: true }, pat: { patKind: 'call' }, master: { senderIsMaster: true },
  })) {
    assert.deepEqual(gate.decide('g', { senderId: 'owner', ...call }), { wake: true, reason, seriousContext: true });
  }
  assert.equal(gate.decide('other-group', { text: '普通群聊话题' }).seriousContext, false);
  now.advance(60_000);
  gate.noteActivity('g', { eventId: 'serious-2', text: '我很难过' });
  now.advance(179_999);
  gate.noteIncoming('g', { eventId: 'serious-2', text: '我很难过' });
  assert.deepEqual(gate.decide('g', { text: '今天晚上吃什么' }), quiet);
  now.advance(1);
  assert.deepEqual(gate.decide('g', { eventId: 'soft', text: '今天晚上吃什么', senderId: 'b' }),
    { wake: false, ask: true, reason: 'model-wake-pending', seriousContext: false });
});
test('默认关闭：没有 @ 一律不接，行为与 S3 前一致',()=>{
  const gate=createGroupGate({settings:undefined,now:clock(),random:dice([0])});
  assert.deepEqual(gate.settings(),DEFAULT_GROUP_CHAT);
  assert.deepEqual(gate.decide('g',{senderId:'a',text:'随便聊聊'}),{wake:false,reason:'disabled', seriousContext: false});
  assert.deepEqual(gate.decide('g',{senderId:'a',text:'@羽羽 在吗',mentionedSelf:true}),{wake:true,reason:'mentioned', seriousContext: false});
});

test('连续群聊在送达后观察五分钟，其他群友可接话，旁听不延长窗口',()=>{
  const now=clock();
  const gate=createGroupGate({settings:{enabled:true,continuous:true,engagedMinutes:5,freeChatChance:0,maxRepliesPerMinute:0,maxRepliesPerTenMinutes:0,maxRepliesPerHour:0},now,random:()=>1});
  gate.noteConfirmedReply('g',{turnKey:'first',at:now()});
  now.advance(240000);
  assert.equal(gate.decide('g',{senderId:'other',text:'这个话题我也想说两句'}).reason,'engaged');
  now.advance(61000);
  assert.equal(gate.decide('g',{senderId:'other',text:'还有人吗'}).wake,false);
  gate.noteConfirmedReply('g',{turnKey:'new',at:now()});
  assert.equal(gate.decide('g',{senderId:'third',text:'接着刚才的话题'}).wake,true);
});

test('被真实 @ 必回，哪怕静默关着、哪怕配额已经用光',()=>{
  const gate=open({quiet:true,maxRepliesPerMinute:1});
  gate.noteReply('g',{senderId:'a',turnKey:'t1'});
  assert.deepEqual(gate.decide('g',{senderId:'b',text:'@羽羽 帮我看看',mentionedSelf:true}),{wake:true,reason:'mentioned', seriousContext: false});
});

test('默认互动窗口：同一群友在 3 分钟内续聊会接，窗口外不接',()=>{
  const now=clock();
  const gate=createGroupGate({settings:{...DEFAULT_GROUP_CHAT,enabled:true},now,random:dice([0.99])});
  gate.noteIncoming('g',{senderId:'a',senderName:'甲',text:'羽羽在吗'});
  gate.noteReply('g',{senderId:'a',turnKey:'t1'});
  now.advance(3*60_000-1);
  assert.deepEqual(gate.decide('g',{senderId:'a',text:'那你说怎么办'}),{wake:true,reason:'engaged', seriousContext: false});
  now.advance(3*60_000+1);
  assert.equal(gate.decide('g',{senderId:'a',text:'那你说怎么办'}).wake,false);
});

test('概率插话：random 低于阈值才接，设为 0 就永不主动开口',()=>{
  const yes=createGroupGate({settings:{...DEFAULT_GROUP_CHAT,enabled:true,freeChatChance:0.1},now:clock(),random:dice([0.05])});
  assert.deepEqual(yes.decide('g',{senderId:'a',text:'今天天气不错'}),{wake:true,reason:'free-chat', seriousContext: false});
  const never=createGroupGate({settings:{...DEFAULT_GROUP_CHAT,enabled:true,freeChatChance:0},now:clock(),random:dice([0])});
  assert.deepEqual(never.decide('g',{senderId:'a',text:'今天天气不错'}),{wake:false,reason:'not-addressed', seriousContext: false});
});

test('配额：每分钟/十分钟/每小时各自生效，0 表示不限',()=>{
  const now=clock();
  const gate=createGroupGate({settings:{...DEFAULT_GROUP_CHAT,enabled:true,freeChatChance:1,maxRepliesPerMinute:2,maxRepliesPerTenMinutes:3,maxRepliesPerHour:0},now,random:dice([0])});
  gate.noteReply('g',{senderId:'a',turnKey:'t1'});
  gate.noteReply('g',{senderId:'a',turnKey:'t2'});
  assert.deepEqual(gate.decide('g',{senderId:'b',text:'继续聊'}),{wake:false,reason:'quota-minute', seriousContext: false});
  now.advance(61_000);
  assert.equal(gate.decide('g',{senderId:'b',text:'继续聊'}).reason,'free-chat','一分钟的额度恢复后还能接');
  now.advance(1000);
  gate.noteReply('g',{senderId:'c',turnKey:'t3'});
  gate.noteReply('g',{senderId:'c',turnKey:'t4'});
  // 再等一分钟，让「每分钟」这一档恢复，十分钟累计仍在拦。
  now.advance(61_000);
  assert.deepEqual(gate.decide('g',{senderId:'d',text:'继续聊'}),{wake:false,reason:'quota-ten-minutes', seriousContext: false});
});

test('同一轮只记一次配额：turnKey 重复不重复计数',()=>{
  const gate=open({maxRepliesPerMinute:1});
  gate.noteReply('g',{senderId:'a',turnKey:'same'});
  gate.noteReply('g',{senderId:'a',turnKey:'same'});
  assert.equal(gate.stats().perChat.g.repliesLastHour,1);
});

test('确认送达记账：同一 turnKey 只算一次，时间取真实送达时间',()=>{
  const now=clock();
  const gate=open({maxRepliesPerMinute:2,freeChatChance:1});
  gate.noteConfirmedReply('g',{turnKey:'t1',at:now()});
  gate.noteConfirmedReply('g',{turnKey:'t1',at:now()});
  assert.equal(gate.stats().perChat.g.repliesLastHour,1);
  now.advance(60_000);
  assert.equal(gate.decide('g',{senderId:'b',text:'继续聊'}).reason,'free-chat','额度按送达时间恢复');
});

test('「在跟别人聊」不接：说了第三人且没带「你」，或者点了别的群成员的名字',()=>{
  const now=clock();
  const gate=createGroupGate({settings:{...DEFAULT_GROUP_CHAT,enabled:true,freeChatChance:1},now,random:dice([0])});
  gate.noteIncoming('g',{senderId:'a',senderName:'甲',text:'先这样'});
  assert.deepEqual(gate.decide('g',{senderId:'a',text:'他刚才说那个不行'}),{wake:false,reason:'talking-to-others', seriousContext: false});
  gate.noteIncoming('g',{senderId:'b',senderName:'小赵',text:'在的'});
  assert.deepEqual(gate.decide('g',{senderId:'a',text:'小赵你说呢'}),{wake:false,reason:'talking-to-others', seriousContext: false});
  // 带了「你」就是在跟她说话，不算在跟别人聊。
  assert.equal(gate.decide('g',{senderId:'a',text:'他刚才说的那句话你觉得呢'}).wake,true);
});

test('静默开关：关掉后除了 @ 谁都不接',()=>{
  const gate=open({quiet:true,freeChatChance:1});
  assert.deepEqual(gate.decide('g',{senderId:'a',text:'随便说点'} ),{wake:false,reason:'quiet', seriousContext: false});
});

test('刚才群里在聊：只带她没听过的那几条，喂过就不再重复',()=>{
  const now=clock();
  const gate=createGroupGate({settings:{...DEFAULT_GROUP_CHAT,enabled:true},now,random:dice([0.99])});
  const s1=gate.noteIncoming('g',{senderId:'a',senderName:'甲',text:'第一句'});
  gate.markFed('g',s1);
  gate.noteIncoming('g',{senderId:'b',senderName:'乙',text:'第二句'});
  const s3=gate.noteIncoming('g',{senderId:'c',senderName:'丙',text:'第三句'});
  const context=gate.missedContext('g',s3);
  assert.match(context,/【刚才群里在聊】/u);
  assert.match(context,/乙：第二句/u);
  assert.doesNotMatch(context,/第一句/u,'已经喂过的不再重复');
  assert.doesNotMatch(context,/第三句/u,'当前这条不算「刚才」');
  gate.markFed('g',s3);
  assert.equal(gate.missedContext('g',null),'','全部喂过之后不再拼上下文');
});

test('观察环幂等：同一 eventId 重复记只进环一次（tick 每 500ms 会重处理未落定的行）',()=>{
  const gate=open();
  const s1=gate.noteIncoming('g',{eventId:'e1',senderId:'a',senderName:'甲',text:'第一句'});
  for(let i=0;i<5;i++)assert.equal(gate.noteIncoming('g',{eventId:'e1',senderId:'a',senderName:'甲',text:'第一句'}),s1,'重复调用返回原序号');
  assert.equal(gate.stats().perChat.g.buffered,1,'重复记不重复进环');
  const s2=gate.noteIncoming('g',{eventId:'e2',senderId:'b',senderName:'乙',text:'第二句'});
  assert.equal(s2,s1+1,'不同 eventId 正常递增');
  assert.equal(gate.stats().perChat.g.buffered,2);
  // 不传 eventId 的旧调用（测试/其他路径）保持原行为：每次都记。
  gate.noteIncoming('g',{senderId:'c',senderName:'丙',text:'无id'});
  gate.noteIncoming('g',{senderId:'c',senderName:'丙',text:'无id'});
  assert.equal(gate.stats().perChat.g.buffered,4);
});

test('静默：被明确要求别说了之后十分钟内只压闲聊，@ 仍必回',()=>{
  const now=clock();
  const gate=createGroupGate({settings:{...DEFAULT_GROUP_CHAT,enabled:true},now,random:dice([0.99])});
  assert.deepEqual(gate.decide('g',{senderId:'a',text:'羽羽别说了'}),{wake:false,reason:'silence', seriousContext: false});
  now.advance(60_000);
  assert.deepEqual(gate.decide('g',{senderId:'a',text:'今天吃什么'}),{wake:false,reason:'silence', seriousContext: false});
  assert.deepEqual(gate.decide('g',{senderId:'a',text:'@羽羽 你在吗',mentionedSelf:true}),{wake:true,reason:'mentioned', seriousContext: false});
  now.advance(11*60_000);
  assert.equal(gate.decide('g',{senderId:'a',text:'今天吃什么'}).wake,false);
});

test('主人绕过闲聊闸门：静音、概率、配额都不拦，但被 @ 的理由仍是 mentioned',()=>{
  const gate=open({quiet:true,freeChatChance:0});
  assert.deepEqual(gate.decide('g',{senderId:'master',text:'在吗',senderIsMaster:true}),{wake:true,reason:'master', seriousContext: false});
  assert.deepEqual(gate.decide('g',{senderId:'master',text:'@羽羽 在吗',mentionedSelf:true,senderIsMaster:true}),{wake:true,reason:'mentioned', seriousContext: false});
});

test('单发问号：没在聊、也不是刚说完就不接；刚说完 90 秒内可以接',()=>{
  const now=clock();
  const gate=createGroupGate({settings:{...DEFAULT_GROUP_CHAT,enabled:true},now,random:dice([0.99])});
  assert.deepEqual(gate.decide('g',{senderId:'a',text:'？'}),{wake:false,reason:'question-mark', seriousContext: false});
  gate.noteReply('g',{senderId:'a',turnKey:'t1'});
  assert.deepEqual(gate.decide('g',{senderId:'a',text:'？'}),{wake:true,reason:'engaged', seriousContext: false});
});

test('续聊也受配额限制；engagedQuota 关掉后续聊放行',()=>{
  const strict=createGroupGate({settings:{...DEFAULT_GROUP_CHAT,enabled:true,maxRepliesPerMinute:1,engagedQuota:true},now:clock(),random:dice([0.99])});
  strict.noteReply('g',{senderId:'a',turnKey:'t1'});
  assert.deepEqual(strict.decide('g',{senderId:'a',text:'继续说'}),{wake:false,reason:'quota-minute', seriousContext: false});
  const loose=createGroupGate({settings:{...DEFAULT_GROUP_CHAT,enabled:true,maxRepliesPerMinute:1,engagedQuota:false},now:clock(),random:dice([0.99])});
  loose.noteReply('g',{senderId:'a',turnKey:'t1'});
  assert.deepEqual(loose.decide('g',{senderId:'a',text:'继续说'}),{wake:true,reason:'engaged', seriousContext: false});
});

test('全局每分钟上限：所有群加起来到量后，新的群也不主动开口',()=>{
  const gate=open({globalRepliesPerMinute:2,maxRepliesPerMinute:0,maxRepliesPerTenMinutes:0,maxRepliesPerHour:0,freeChatChance:0});
  gate.noteConfirmedReply('a',{turnKey:'t1'});
  gate.noteConfirmedReply('b',{turnKey:'t2'});
  assert.deepEqual(gate.decide('c',{senderId:'x',text:'大家好'}),{wake:false,reason:'quota-global', seriousContext: false});
});

test('主动接话单独计数：十分钟内主动开口到上限后，只能靠 @ 或主人叫醒',()=>{
  const gate=open({freeChatChance:1,coldReplyPer10Min:1});
  assert.deepEqual(gate.decide('g',{senderId:'a',text:'今天天气不错'}),{wake:true,reason:'free-chat', seriousContext: false});
  gate.noteConfirmedReply('g',{turnKey:'t1'});
  assert.deepEqual(gate.decide('g',{senderId:'b',text:'是啊挺好的'}),{wake:false,reason:'cold-limit', seriousContext: false});
  assert.deepEqual(gate.decide('g',{senderId:'b',text:'@羽羽 你说呢',mentionedSelf:true}),{wake:true,reason:'mentioned', seriousContext: false});
});

test('拍一拍与点名说两句：transport 明确给了字段才叫醒',()=>{
  const gate=open({});
  assert.deepEqual(gate.decide('g',{senderId:'a',patKind:'call'}),{wake:true,reason:'pat', seriousContext: false});
  assert.deepEqual(gate.decide('g',{senderId:'a',directed:true}),{wake:true,reason:'directed', seriousContext: false});
});

test('配置规范化：越界与未知键直接报错，不静默夹取',()=>{
  assert.throws(()=>normalizeGroupChat({freeChatChance:2}),/groupChat\.freeChatChance 超出 0—1/u);
  assert.throws(()=>normalizeGroupChat({enabled:'yes'}),/groupChat\.enabled 必须是布尔值/u);
  assert.throws(()=>normalizeGroupChat({maxRepliesPerHour:1.5}),/必须是整数/u);
  assert.throws(()=>normalizeGroupChat({wat:true}),/groupChat 不接受 wat/u);
  assert.deepEqual(normalizeGroupChat({enabled:true,engagedMinutes:6}),{...DEFAULT_GROUP_CHAT,enabled:true,engagedMinutes:6});
});

test('Bug 4 (3.2.4): 10 分钟群活跃统计突破 40 条观察环上限、去重且按窗过期',()=>{
  const now=clock(10_000_000);
  const gate=createGroupGate({
    settings:{...DEFAULT_GROUP_CHAT,enabled:true,freeChatChance:1},
    groupPolicy:{enabled:true,smallGroupMaxMembers:20,activeMessagesPer10Min:45},
    now,
    random:dice([0]),
  });
  for(let i=0;i<45;i++){
    gate.noteActivity('g',{eventId:`e-${i}`,sentAt:now()});
    gate.noteActivity('g',{eventId:`e-${i}`,sentAt:now()});
    if(i<2)gate.noteIncoming('g',{eventId:`e-${i}`,senderId:'u1',senderName:'甲',text:`句${i}`,sentAt:now()});
  }
  assert.equal(gate.stats().perChat.g.recentCount10Min,45);
  assert.equal(gate.decide('g',{senderId:'u2',text:'大家在吗',memberCount:4}).reason,'large-group-quiet');
  now.advance(600_001);
  assert.equal(gate.stats().perChat.g.recentCount10Min,0);
  assert.equal(gate.decide('g',{senderId:'u2',text:'大家在吗',memberCount:4}).reason,'free-chat');
});

test('Bug 6 (3.2.4): engaged 与 followup 与 free-chat 共享 maxSoftPerMinute 限速，@ 仍免检',()=>{
  const now=clock(20_000_000);
  const gate=createGroupGate({
    settings:{...DEFAULT_GROUP_CHAT,enabled:true,continuous:false,engagedMinutes:5,freeChatChance:0},
    localFilter:{enabled:true,dryRun:false,minTextChars:2,maxSoftPerMinute:1,recentNoiseWindowMs:0},
    personaNames:['羽羽'],
    now,
    random:dice([0.99]),
  });
  gate.noteReply('g',{senderId:'a',turnKey:'t1'});
  assert.deepEqual(gate.decide('g',{senderId:'a',text:'那下一步怎么做'}),{wake:true,reason:'engaged', seriousContext: false});
  assert.deepEqual(gate.decide('g',{senderId:'a',text:'你快看看吧'}),{wake:false,reason:'local-filter:soft-rate-limit', seriousContext: false});
  // 不同人只走 followup 时同样受软限流计费
  assert.deepEqual(gate.decide('g',{senderId:'b',text:'羽羽觉得呢'}),{wake:false,reason:'local-filter:soft-rate-limit', seriousContext: false});
  assert.deepEqual(gate.decide('g',{senderId:'c',text:'@羽羽 看下这个',mentionedSelf:true}),{wake:true,reason:'mentioned', seriousContext: false});
  now.advance(61_000);
  assert.deepEqual(gate.decide('g',{senderId:'b',text:'羽羽觉得呢'}),{wake:true,reason:'followup', seriousContext: false});
  assert.deepEqual(gate.decide('g',{senderId:'b',text:'羽羽再帮我瞧瞧'}),{wake:false,reason:'local-filter:soft-rate-limit', seriousContext: false});
});

test('自主窗口兼容缺省、关闭和严格整数边界，明确严肃事件优先于笑声', () => {
  assert.equal(normalizeGroupChat({ wakeJudge: {} }).wakeJudge.maxAutonomousAgeSec, 45);
  for (const value of [0, 600]) assert.equal(normalizeGroupChat({ wakeJudge: { maxAutonomousAgeSec: value } }).wakeJudge.maxAutonomousAgeSec, value);
  for (const value of [-1, 601, 1.5, '45', null]) assert.throws(() => normalizeGroupChat({ wakeJudge: { maxAutonomousAgeSec: value } }));
  for (const word of ['住院', '去世', '抢救', '急诊', '出事']) assert.equal(detectSeriousContext('哈哈家里有人' + word + '了'), true);
  assert.equal(detectSeriousContext('哈哈我崩溃了'), false);
});

test('旁听回滚只影响本轮临时互动，不倒退判断预算和真实发言', () => {
  const gate = open({ continuous: true, wakeJudge: { mode: 'rules+model', minIntervalSec: 30 } });
  gate.noteTopicJudgeCall('g', 'one');
  gate.noteTopicWake('g', { eventId: 'one', senderId: 'a' });
  assert.equal(gate.undoTopicWake('g', 'other'), false);
  assert.equal(gate.undoTopicWake('g', 'one'), true);
  assert.equal(gate.canRunTopicJudge('g').reason, 'model-wake-throttled');
  assert.equal(gate.stats().perChat.g.engaged, false);
  gate.noteTopicWake('g', { eventId: 'two' });
  gate.noteConfirmedReply('g', { turnKey: 'real' });
  assert.equal(gate.undoTopicWake('g', 'two'), false);
  assert.equal(gate.stats().perChat.g.engaged, true);
});

test('仅可静默自主回合按原始入站计时，45 秒边界与零窗口不入队',async t=>{
  const {Ledger}=await import('../src/delivery/ledger.js');
  const {TextDispatcher}=await import('../src/harness/text-dispatcher.js');
  for(const [reason,age,seconds,extra,ttl] of [
    ['free-chat',44000,45,{},1000],['model-wake',44000,45,{},1000],
    ['free-chat',45000,45,{},null],['model-wake',100,0,{},null],
    ['engaged',46000,45,{},60000],['followup',46000,45,{},60000],
    ['model-wake',46000,45,{mentionedSelf:true},60000],['free-chat',46000,45,{senderId:'owner'},60000],
    ['free-chat',46000,45,{kind:'pat',patKind:'call'},60000],
    ['model-wake',46000,45,{isQuote:true,quoteToSelf:true,quotedSenderId:'a',quotedSourceId:'wxdb:'+'a'.repeat(64)},60000]]){
    const ledger=new Ledger(':memory:');
    t.after(()=>ledger.close());
    const now=clock(), group={chatId:'g@chatroom',chatType:'group',groupMode:'regular',replying:true};
    const sessions={async belongsTo(){return true;},async createInWorkspace(){return 's';},
      async final(){return {status:'ready',turnId:'turn',text:'明天一起去吧'};}};
    const dispatcher=new TextDispatcher({ledger,accountId:'a',generation:'epoch',sessions,regularGroupSessions:sessions,now,
      workspace:{id:'w'},peers:[group,{chatType:'private',chatId:'owner',isMaster:true}],signal:new AbortController().signal,
      replyTtlMs:60000,maxAgeMs:120000,random:()=>0,groupChat:{enabled:true,freeChatChance:1,wakeJudge:{maxAutonomousAgeSec:seconds}}});
    const e={version:1,eventId:'wxdb:fixture',accountId:'a',generation:'epoch',chatType:'group',chatId:group.chatId,senderId:'friend',
      sourceCursor:'1',sentAt:now()-age,kind:'text',text:'明天去吃面怎么样',mentionedSelf:false,...extra};
    ledger.receive([e],now());
    ledger.db.prepare("UPDATE inbox SET state='processing'").run();
    ledger.db.prepare('INSERT INTO event_work(event_id,session_id,request_id,created_at,expires_at,input_text,wake_reason) VALUES (?,?,?,?,?,?,?)')
      .run(e.eventId,'s','request',now(),now()+60000,'测试',reason);
    const {createHash}=await import('node:crypto');
    const key=createHash('sha256').update(JSON.stringify(['a','epoch','group',group.chatId])).digest('hex');
    ledger.db.prepare('INSERT INTO conversation_bindings VALUES (?,?,?,?,?,?,?)').run(key,'a','epoch','group',group.chatId,'w','s');
    await dispatcher.tick();
    const row=ledger.db.prepare('SELECT expires_at FROM outbox').get();
    assert.equal(row?.expires_at,ttl===null?undefined:now()+ttl,JSON.stringify([reason,age,seconds,extra]));
    if(ttl===1000)assert.equal(ledger.claim('a',now()+ttl),null);
  }
});

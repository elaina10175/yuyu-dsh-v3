// dev.80：两段式接话闸门——规则先筛，拿不准的才问模型，且绝不阻塞 tick（离线）。
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {Ledger} from '../src/delivery/ledger.js';
import {TextDispatcher} from '../src/harness/text-dispatcher.js';
import {DEFAULT_GROUP_CHAT,DEFAULT_WAKE_JUDGE,createGroupGate,normalizeGroupChat,normalizeWakeJudge} from '../src/harness/group-gate.js';
import {createWakeJudge, isWakeJudgeErrorReason} from '../src/harness/wake-judge.js';

const clock = (start = 1_000_000) => { const box = {t: start}; const read = () => box.t; read.advance = ms => { box.t += ms; }; return read; };
const dice = sequence => { let i = 0; return () => sequence[Math.min(i++, sequence.length - 1)]; };

test('wakeJudge 规范化：默认 rules，越界与未知键直接报错', () => {
  const groupDefaults = normalizeGroupChat({});
  assert.equal(groupDefaults.wakeJudge.mode, 'rules');
  assert.deepEqual(groupDefaults, DEFAULT_GROUP_CHAT);
  assert.equal(groupDefaults.engagedMinutes, 3);
  assert.equal(groupDefaults.coldReplyPer10Min, 1);
  const defaults = normalizeWakeJudge(undefined);
  assert.deepEqual(defaults, DEFAULT_WAKE_JUDGE);
  assert.equal(defaults.minChars, 4);
  assert.equal(defaults.minIntervalSec, 120);
  assert.equal(defaults.maxPerHourPerChat, 6);
  assert.equal(defaults.burstTriggerCount, 5);
  assert.equal(normalizeWakeJudge({}).model, 'qwen3.8-flash');
  assert.throws(() => normalizeWakeJudge({mode: 'model'}), /rules 或 rules\+model/u);
  assert.throws(() => normalizeWakeJudge({minChars: 0}), /超出 1—50/u);
  assert.throws(() => normalizeWakeJudge({timeoutMs: 60}), /超出 1000—30000/u);
  assert.throws(() => normalizeWakeJudge({unknown: 1}), /不接受 unknown/u);
  assert.throws(() => normalizeWakeJudge({model: ''}), /model 必须是非空字符串/u);
  assert.throws(() => normalizeGroupChat({lifeState: 'yes'}), /lifeState 必须是布尔值/u);
  // 面板保存是「已有配置 + 提交项」的浅合并，模型名要能单独改。
  const merged = normalizeGroupChat({...normalizeGroupChat({wakeJudge: {mode: 'rules+model'}}), wakeJudge: {...normalizeGroupChat({}).wakeJudge, maxPerHourPerChat: 3}});
  assert.equal(merged.wakeJudge.maxPerHourPerChat, 3);
  assert.equal(merged.wakeJudge.model, 'qwen3.8-flash');
});

test('topic judge asks for a clear public opening and preserves the strict JSON schema', async () => {
  let prompt;
  const judge = createWakeJudge({
    persona: '测试角色',
    llmRunner: async ({system}) => {
      prompt = system;
      return {ok: true, text: '{"wake":true,"pick":2,"reason":"公开发问"}'};
    },
  });
  const result = await judge.judgeTopic({
    burst: [{text: '合成消息一'}, {text: '大家想试试折纸吗？'}],
  });
  assert.equal(result.wake, true);
  assert.equal(result.pick, 2);
  assert.match(prompt, /「测试角色」/u);
  assert.ok(prompt.includes('只输出一行严格 JSON：{"wake":true或false,"pick":1到消息数的整数,"reason":"12字以内理由"}。'));
  assert.match(prompt, /明确向群友开放的问句或话题、能自然接住的梗或调侃/u);
  for (const signal of ['例行闲聊', '勉强找话搭腔', '两人来回对话', '顺口一提无需回应']) {
    assert.ok(prompt.includes(signal), signal);
  }
  assert.doesNotMatch(prompt, /拿不准一律选 false/u);
});

test('rules 模式：提到第三人仍然直接不接，行为和 dev.79 一致', () => {
  const gate = createGroupGate({settings: {...DEFAULT_GROUP_CHAT, enabled: true, freeChatChance: 1}, now: clock(), random: dice([0])});
  gate.noteIncoming('g', {senderId: 'a', senderName: '甲', text: '先这样'});
  assert.deepEqual(gate.decide('g', {eventId: 'e1', senderId: 'a', text: '他刚才说那个不行'}), {wake: false, reason: 'talking-to-others', seriousContext: false});
});

test('rules+model 模式：第三人称不再一票否决，改为交给模型（返回 ask，不发请求）', () => {
  const gate = createGroupGate({
    settings: {...DEFAULT_GROUP_CHAT, enabled: true, freeChatChance: 0, wakeJudge: {mode: 'rules+model'}},
    now: clock(), random: dice([0.99]),
  });
  const verdict = gate.decide('g', {eventId: 'e1', senderId: 'a', text: '他刚才说那个不行'});
  assert.equal(verdict.wake, false);
  assert.equal(verdict.reason, 'model-wake-pending');
  assert.equal(verdict.ask, true);
});

test('rules+model：点名别的群成员仍然是硬拦，两种模式都保留', () => {
  const gate = createGroupGate({
    settings: {...DEFAULT_GROUP_CHAT, enabled: true, wakeJudge: {mode: 'rules+model'}},
    now: clock(), random: dice([0.99]),
  });
  gate.noteIncoming('g', {senderId: 'b', senderName: '小赵', text: '在的'});
  assert.deepEqual(gate.decide('g', {eventId: 'e2', senderId: 'a', text: '小赵你说呢'}), {wake: false, reason: 'talking-to-others', seriousContext: false});
  assert.equal(gate.decide('g', {eventId: 'e3', senderId: 'b', text: '今天这个方案我觉得还行'}).reason, 'model-wake-pending');
});

test('rules+model：太短/太长不烧模型调用', () => {
  const gate = createGroupGate({
    settings: {...DEFAULT_GROUP_CHAT, enabled: true, wakeJudge: {mode: 'rules+model', minChars: 4, maxChars: 10}},
    now: clock(), random: dice([0.99]),
  });
  assert.equal(gate.decide('g', {eventId: 'a', senderId: 'x', text: '在吗'}).reason, 'too-short');
  assert.equal(gate.decide('g', {eventId: 'b', senderId: 'x', text: '这句话确实有点太长了不适合问模型'}).reason, 'too-long');
});

test('rules+model：同一群限频——间隔没到就问不到模型', () => {
  const now = clock();
  const gate = createGroupGate({
    settings: {...DEFAULT_GROUP_CHAT, enabled: true, wakeJudge: {mode: 'rules+model', minIntervalSec: 90, maxPerHourPerChat: 8}},
    now, random: dice([0.99]),
  });
  assert.equal(gate.decide('g', {eventId: 'e1', senderId: 'x', text: '今天谁在说话呢'}).reason, 'model-wake-pending');
  now.advance(1000);
  assert.equal(gate.decide('g', {eventId: 'e2', senderId: 'x', text: '今天谁在说话呢'}).reason, 'model-wake-throttled');
  now.advance(90_000);
  assert.equal(gate.decide('g', {eventId: 'e3', senderId: 'x', text: '今天谁在说话呢'}).reason, 'model-wake-pending');
});

test('wakeJudge 判读：先认「不接」再认「接」，拿不准当不接', async () => {
  const reply = content => async () => ({ok: true, status: 200, json: async () => ({choices: [{message: {content}}]})});
  const build = content => createWakeJudge({apiKey: 'sk-test', fetchImpl: reply(content), now: clock()});
  assert.equal((await build('接').judge({text: '羽羽你说呢'})).wake, true);
  assert.equal((await build('不接').judge({text: '他刚才说那个不行'})).wake, false);
  assert.equal((await build('不接 因为她没被叫').judge({text: '随便'})).wake, false, '带解释时「不接」优先');
  assert.equal((await build('嗯…').judge({text: '随便'})).wake, false, '读不出结论就当不接');
  for(const value of ['拒绝接话','接不了','无须接话','接？','可以接，也可以不接','接着看下文']){
    assert.equal((await build(value).judge({text:'随便'})).wake,false,value);
  }
  assert.equal((await build('**接**。').judge({text:'羽羽你说呢'})).wake,true);
});

test('接话判断采用配置的长度上限，较长消息末尾的称呼进入模型输入',async()=>{
  let body;
  const judge=createWakeJudge({apiKey:'test-key',maxChars:160,fetchImpl:async(_url,init)=>{
    body=JSON.parse(init.body);
    return {ok:true,json:async()=>({choices:[{message:{content:'接'}}]})};
  }});
  const text='今天要讨论的事情'.repeat(12)+'羽羽你觉得呢';
  await judge.judge({text});
  assert.ok(body.messages[1].content.endsWith(text));
});

test('wakeJudge：没有 key 直接降级，不发请求', async () => {
  let called = 0;
  const judge = createWakeJudge({apiKey: '', fetchImpl: async () => { called++; return {ok: true}; }});
  const result = await judge.judge({text: '羽羽在吗'});
  assert.equal(result.wake, false);
  assert.equal(result.reason, 'model-wake-no-key');
  assert.equal(called, 0);
});

test('wakeJudge：网络失败/超时一律按不接，不抛异常', async () => {
  const boom = createWakeJudge({apiKey: 'sk-test', fetchImpl: async () => { throw Object.assign(new Error('boom'), {name: 'AbortError'}); }});
  assert.deepEqual((await boom.judge({text: '在吗'})).wake, false);
  const bad = createWakeJudge({apiKey: 'sk-test', fetchImpl: async () => ({ok: false, status: 500, json: async () => null})});
  const result = await bad.judge({text: '在吗'});
  assert.equal(result.wake, false);
  assert.match(result.reason, /model-wake/u);
});

function fixture(t, {wakeJudge, groupChat} = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'yuyu-wake-'));
  const ledger = new Ledger(path.join(dir, 'host.sqlite'));
  t.after(() => ledger.close());
  const submitted = [];
  const fed = new Set();
  const sessions = {
    async createInWorkspace() { return 'session-group'; },
    async belongsTo() { return true; },
    async final(sessionId, requestId) {
      if (!fed.has(requestId)) return {status: 'absent'};
      return {status: 'ready', turnId: 'turn-1', text: '在'};
    },
    async submit({requestId, text}) { submitted.push(text); fed.add(requestId); },
  };
  const dispatcher = new TextDispatcher({
    ledger, sessions, groupSessions: null, regularGroupSessions: sessions,
    workspace: {id: 'ws'}, accountId: 'account', generation: 'epoch',
    peers: [{chatType: 'group', chatId: '123@chatroom', displayName: '全家桶', focusPolicy: 'background-only', groupMode: 'regular'}],
    signal: new AbortController().signal, now: () => 1_000_000, replyTtlMs: 600000, maxAgeMs: 600000,
    groupChat, wakeJudge, random: () => 0.99,
  });
  return {ledger, dispatcher, submitted};
}

const event = (id, over = {}) => ({
  version: 1, eventId: 'wxdb:' + id, accountId: 'account', generation: 'epoch', chatType: 'group',
  chatId: '123@chatroom', senderId: 'wxid_friend', sourceCursor: id, sentAt: 1_000_000 - 1000,
  kind: 'text', text: '今天谁在', mentionedSelf: false, ...over,
});

test('调度器：模型段没回来时消息留在 received，不标 ignored', async t => {
  const pending = new Promise(() => {});
  const wakeJudge = {judge: () => pending};
  const {ledger, dispatcher} = fixture(t, {wakeJudge, groupChat: {enabled: true, freeChatChance: 0, wakeJudge: {mode: 'rules+model'}}});
  ledger.receive([event('w1', {text: '他刚才说那个不行呢'})]);
  await dispatcher.tick();
  const row = ledger.db.prepare("SELECT state FROM inbox WHERE event_id='wxdb:w1'").get();
  assert.equal(row.state, 'received', '还在等模型时不能判死');
});

test('调度器：模型判中后下一轮进回合，并把理由记成 model-wake', async t => {
  const wakeJudge = {judge: async () => ({wake: true, reason: 'model-wake'})};
  const {ledger, dispatcher, submitted} = fixture(t, {wakeJudge, groupChat: {enabled: true, freeChatChance: 0, wakeJudge: {mode: 'rules+model'}}});
  ledger.receive([event('w2', {text: '他刚才说那个不行呢'})]);
  await dispatcher.tick();
  await dispatcher.tick();
  await new Promise(resolve => setTimeout(resolve, 0));
  await dispatcher.tick();
  const row = ledger.db.prepare("SELECT state FROM inbox WHERE event_id='wxdb:w2'").get();
  assert.equal(row.state, 'outbox-created');
  // 第二轮 tick 会把同一条重新 decide 一遍，这时她已经和这个人「在聊」了，
  // 面板理由会从 model-wake 变成 engaged——这是既有行为（概率接话也一样），不是这次改动引入的。
  assert.ok(['model-wake', 'engaged'].includes(dispatcher.stats().groupChatState['123@chatroom'].lastReason));
  assert.equal(dispatcher.wakeVerdicts.get('wxdb:w2').wake, true, '判中结论必须落到缓存里');
  assert.match(submitted.at(-1), /他刚才说那个不行呢/u, '判中后的回合里带着这条正文');
});

test('调度器：模型判不接时消息按 ignored 收尾，不进回合', async t => {
  const wakeJudge = {judge: async () => ({wake: false, reason: 'model-wake-refused'})};
  const {ledger, dispatcher} = fixture(t, {wakeJudge, groupChat: {enabled: true, freeChatChance: 0, wakeJudge: {mode: 'rules+model'}}});
  ledger.receive([event('w3', {text: '他刚才说那个不行呢'})]);
  await dispatcher.tick();
  await new Promise(resolve => setTimeout(resolve, 0));
  await dispatcher.tick();
  const row = ledger.db.prepare("SELECT state FROM inbox WHERE event_id='wxdb:w3'").get();
  assert.equal(row.state, 'ignored');
});

test('调度器：rules 模式下根本不创建模型请求（wakeJudge 为 null）', async t => {
  const {ledger, dispatcher} = fixture(t, {wakeJudge: null, groupChat: {enabled: true, freeChatChance: 0}});
  ledger.receive([event('w4', {text: '他刚才说那个不行呢'})]);
  await dispatcher.tick();
  const row = ledger.db.prepare("SELECT state FROM inbox WHERE event_id='wxdb:w4'").get();
  assert.equal(row.state, 'ignored');
});

test('3.3.5 isWakeJudgeErrorReason 与单条 rules+model 故障概率兜底边界', () => {
  for (const code of ['model-wake-failed', 'model-wake-timeout', 'model-wake-no-key', 'model-wake-bad-response', 'model-wake-unclear', 'model-wake-http-500']) {
    assert.equal(isWakeJudgeErrorReason(code), true, code);
  }
  for (const okCode of ['model-wake', 'model-wake-refused', 'empty-burst', '']) {
    assert.equal(isWakeJudgeErrorReason(okCode), false, okCode);
  }

  const now = clock();
  const verdicts = new Map();
  const gate = createGroupGate({
    now,
    random: () => 0.05,
    groupPolicy: {enabled: true, smallGroupMaxMembers: 22, activeMessagesPer10Min: 40},
    settings: {
      ...DEFAULT_GROUP_CHAT, enabled: true, continuous: false, freeChatChance: 0.2,
      coldReplyPer10Min: 10, wakeJudge: {mode: 'rules+model', minChars: 2, minIntervalSec: 0, maxPerHourPerChat: 24, timeoutMs: 2000},
    },
    wakeVerdict: id => verdicts.get(id),
  });

  // 正常 model-wake-refused 绝不走概率兜底
  verdicts.set('e-refuse', {wake: false, reason: 'model-wake-refused'});
  assert.deepEqual(gate.decide('g1', {eventId: 'e-refuse', senderId: 'u1', text: '今天吃啥呀'}), {wake: false, reason: 'model-wake-refused', seriousContext: false});

  // 接口失败 / 乱码只在未点第三人称且非大群安静时按 freeChatChance 兜底成 free-chat
  verdicts.set('e-fail-3p', {wake: false, reason: 'model-wake-failed'});
  assert.deepEqual(gate.decide('g1', {eventId: 'e-fail-3p', senderId: 'u1', text: '他刚才说那个不行'}), {wake: false, reason: 'model-wake-failed', seriousContext: false});

  verdicts.set('e-unclear', {wake: false, reason: 'model-wake-unclear'});
  assert.deepEqual(gate.decide('g1', {eventId: 'e-unclear', senderId: 'u2', text: '周末想出去逛逛'}), {wake: true, reason: 'free-chat', seriousContext: false});

  // 超时（stale askTimes）同样走一次概率兜底，若大群安静则阻断
  assert.equal(gate.decide('g1', {eventId: 'e-stale', senderId: 'u3', text: '晚上开黑不', memberCount: 3}).reason, 'model-wake-pending');
  now.advance(5000);
  assert.deepEqual(gate.decide('g1', {eventId: 'e-stale', senderId: 'u3', text: '晚上开黑不', memberCount: 3}), {wake: true, reason: 'free-chat', seriousContext: false});

  verdicts.set('e-large', {wake: false, reason: 'model-wake-timeout'});
  assert.deepEqual(gate.decide('g2', {eventId: 'e-large', senderId: 'u4', text: '大家晚上吃什么', memberCount: 50}), {wake: false, reason: 'large-group-quiet', seriousContext: false});
});

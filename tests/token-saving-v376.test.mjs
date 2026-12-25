import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { apply as applyAgent } from '../src/agent/index.js';
import { registerReminders, hasReminderIntent } from '../src/agent/reminders.js';
import { createOwnerRemindersStore } from '../src/harness/owner-reminders.js';
import { NativeSessions, normalizeModelSelection, selectionFromEvents } from '../src/harness/sessions.js';
import { RECOMMENDED_SESSION_ROTATION } from '../src/harness/session-rotation.js';
import { TextDispatcher } from '../src/harness/text-dispatcher.js';
import { Ledger } from '../src/delivery/ledger.js';
import { applyCapabilityConfig } from '../src/host/config-schema.js';
import { createTokenUsageStore, recordChatTokenUsage } from '../src/host/token-usage.js';

test('v3.7.6 Bili 压缩解耦：preset-yuyu-v3 不再声明 compressionOwner: billion-context', () => {
  const patchText = readFileSync(new URL('../cordis.patch.yml', import.meta.url), 'utf8');
  const start = patchText.indexOf('- id: preset-yuyu-v3');
  const end = patchText.indexOf('- id: preset-yuyu-v3-group-test');
  assert.ok(start >= 0 && end > start, '应能定位 preset-yuyu-v3 区块');
  const block = patchText.slice(start, end);
  assert.doesNotMatch(block, /compressionOwner\s*:\s*billion-context/u);
  assert.match(block, /privateConversation\s*:\s*true/u);
});

test('v3.7.6 前缀缓存稳定化：有 context API 时 yuyu:owner-reminders 静态不变，时钟移至 runtime context', t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'yuyu-rem-cache-'));
  const ledger = new Ledger(path.join(dir, 'host.sqlite'));
  t.after(() => { ledger.close(); rmSync(dir, { recursive: true, force: true }); });
  let now = Date.UTC(2026, 11, 10, 0, 0, 1);
  const reminders = createOwnerRemindersStore(ledger.db, { now: () => now });
  const sections = new Map();
  const contexts = new Map();
  registerReminders({
    yuyu: {
      ownerReminderContext: id => id === 'owner-s' ? { accountId: 'acc', chatId: 'owner', reminders, sourceEventId: 'wxdb:1' } : null,
    },
    tools: { register() {} },
    systemPrompt: {
      section: item => sections.set(item.name, item),
      context: item => contexts.set(item.name, item),
    },
  });
  const staticBefore = sections.get('yuyu:owner-reminders').text({ agent: { id: 'owner-s' } });
  const timeBefore = contexts.get('yuyu:owner-reminders-time').text({ agent: { id: 'owner-s' } });
  now += 43_000;
  const staticAfter = sections.get('yuyu:owner-reminders').text({ agent: { id: 'owner-s' } });
  const timeAfter = contexts.get('yuyu:owner-reminders-time').text({ agent: { id: 'owner-s' } });

  assert.equal(staticBefore, staticAfter, '静态提醒规则跨时间必须字节级一致以命中前缀缓存');
  assert.doesNotMatch(staticBefore, /\d{2}:\d{2}:\d{2}/u, '静态 section 不应包含秒级时间戳');
  assert.equal(contexts.get('yuyu:owner-reminders-time').required, true);
  assert.notEqual(timeBefore, timeAfter, '动态时间 context 应实时更新');
  assert.match(timeAfter, /北京时间.*UTC\+08:00/u);
});

test('v3.7.7 提醒时钟按需注入：平时闲聊不注入秒级时钟避免重复快照，提及提醒/定时才注入', t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'yuyu-rem-intent-'));
  const ledger = new Ledger(path.join(dir, 'host.sqlite'));
  t.after(() => { ledger.close(); rmSync(dir, { recursive: true, force: true }); });
  const now = Date.UTC(2026, 11, 10, 0, 0, 1);
  const reminders = createOwnerRemindersStore(ledger.db, { now: () => now });
  let sourceText = '哈哈今天下班好累呀';
  const contexts = new Map();
  registerReminders({
    yuyu: {
      ownerReminderContext: () => ({ accountId: 'acc', chatId: 'owner', reminders, sourceEventId: 'wxdb:1', sourceText }),
    },
    tools: { register() {} },
    systemPrompt: {
      section() {},
      context: item => contexts.set(item.name, item),
    },
  });
  const readTime = () => contexts.get('yuyu:owner-reminders-time').text({ agent: { id: 'owner-s' } });

  assert.equal(hasReminderIntent('哈哈今天下班好累呀'), false);
  assert.equal(hasReminderIntent('晚上吃什么比较好'), false);
  assert.equal(readTime(), '', '平时闲聊不应注入秒级时钟');

  for (const msg of ['10分钟后叫我喝水', '明天早上8点提醒我开会', '帮我取消刚才那个提醒', '看看还有几个闹钟']) {
    sourceText = msg;
    assert.equal(hasReminderIntent(msg), true, `应识别提醒意图：${msg}`);
    assert.match(readTime(), /北京时间.*UTC\+08:00/u, `提及提醒时应注入北京时间：${msg}`);
  }
});

test('v3.7.6 成长系统瘦身（方向 A）：关闭实时成长工具时保留 yuyu:growth 只读上下文但省去 3 工具与长规则', () => {
  const base = {
    version: 1, mode: 'test-private', accountId: 'acc', generation: 'g1',
    pythonPath: 'python', dbRoot: 'db', accountDirectory: 'acct', keysFile: 'keys', peers: [],
  };
  const cfg = applyCapabilityConfig(base, { memoryGrowthToolsEnabled: false });
  assert.equal(cfg.memoryGrowthToolsEnabled, false);
  assert.throws(() => applyCapabilityConfig(base, { memoryGrowthToolsEnabled: 'nope' }), /实时成长工具开关/);

  for (const groupConversation of [false, true]) {
    const tools = new Map();
    const sections = new Map();
    const contexts = new Map();
    applyAgent({
      yuyu: {
        growthEnabled: true,
        growthToolsEnabled: false,
        growthContext: () => '【已有成长背景】',
        growthForSession() {},
        groupRelation() {},
        ownerReminderContext() {},
      },
      systemPrompt: {
        section: s => sections.set(s.name, s),
        context: c => contexts.set(c.name, c),
      },
      tools: { register: tool => tools.set(tool.name, tool), schemas: () => [...tools.values()], guard() {}, restrict() {} },
      on() {}, effect() {},
    }, { groupConversation });

    assert.equal(contexts.has('yuyu:growth'), true, '仍应保留只读 yuyu:growth 上下文注入');
    assert.equal(sections.has('yuyu:growth-guide'), false, '关闭实时写入工具时不应注入 yuyu:growth-guide');
    assert.equal(tools.has('yuyu_growth_observe'), false);
    assert.equal(tools.has('yuyu_growth_boundary'), false);
    assert.equal(tools.has('yuyu_group_relation'), false);
  }

  // 显式开启 growthToolsEnabled 时应正常恢复注册
  const toolsOn = new Map();
  const sectionsOn = new Map();
  applyAgent({
    yuyu: {
      growthEnabled: true,
      growthToolsEnabled: true,
      growthContext: () => '',
      growthForSession() {},
      groupRelation() {},
    },
    systemPrompt: { section: s => sectionsOn.set(s.name, s), context() {} },
    tools: { register: tool => toolsOn.set(tool.name, tool), schemas: () => [...toolsOn.values()], guard() {}, restrict() {} },
    on() {}, effect() {},
  }, { groupConversation: true });
  assert.equal(sectionsOn.has('yuyu:growth-guide'), true);
  assert.equal(toolsOn.has('yuyu_growth_observe'), true);
  assert.equal(toolsOn.has('yuyu_growth_boundary'), true);
  assert.equal(toolsOn.has('yuyu_group_relation'), true);
});

test('v3.7.6 会话模型继承：NativeSessions 读取冷/热会话模型并优先通过 agent.model.select 写入且不污染全局默认', async () => {
  assert.deepEqual(RECOMMENDED_SESSION_ROTATION, { enabled: true, maxTurns: 20, maxChars: 40000, summaryEvery: 30 });
  assert.deepEqual(normalizeModelSelection({ provider: 'google', model: 'gemini-3.8-flash', reasoningEffort: 'low' }),
    { provider: 'google', model: 'gemini-3.8-flash', reasoningEffort: 'low' });
  assert.equal(normalizeModelSelection({ provider: 'google', model: '' }), null);

  const selectedCalls = [];
  let globalSelectCalled = false;
  let flushed = false;
  const freshAgent = {
    session: { id: 's-new' },
    model: { select: sel => selectedCalls.push(sel) },
  };
  const agents = new Map([['s-new', freshAgent]]);
  const coldEvents = [
    { type: 'request/header', data: { header: { config: { provider: 'dashscope', model: 'qwen3.8-flash' } } } },
    { type: 'model/selection', data: { provider: 'google', model: 'gemini-3.8-flash', reasoningEffort: 'low' } },
  ];
  assert.deepEqual(selectionFromEvents(coldEvents), { provider: 'google', model: 'gemini-3.8-flash', reasoningEffort: 'low' });

  const ctx = {
    agents,
    sessions: { get: id => id === 's-new' ? freshAgent.session : null, async flush() { flushed = true; } },
    sessionController: {
      async inspect(id) {
        if (id === 's-old') return { meta: { agentPreset: 'yuyu-v3' }, events: coldEvents };
        throw new Error('not found');
      },
      async selectModel() { globalSelectCalled = true; },
    },
    llm: {
      async resolveCallConfig(sel) {
        if (sel.model === 'deleted-model') throw new Error('model unavailable');
      },
    },
    logger: { warn() {} },
  };
  const ns = new NativeSessions(ctx);
  const ac = new AbortController();

  const ok = await ns.inheritModelSelection('s-old', 's-new', ac.signal);
  assert.equal(ok, true);
  assert.deepEqual(selectedCalls, [{ provider: 'google', model: 'gemini-3.8-flash', reasoningEffort: 'low' }]);
  assert.equal(flushed, true);
  assert.equal(globalSelectCalled, false, '不应调用会修改全局默认模型的 sessionController.selectModel');

  // 不可用模型安全跳过不抛错
  const skipped = await ns.applyModelSelection('s-new', { provider: 'google', model: 'deleted-model' }, ac.signal);
  assert.equal(skipped, false);
});

test('v3.7.6 会话轮转：启用后私聊超轮数自动轮转并把旧会话模型继承到新会话', async t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'yuyu-rot-inherit-'));
  const ledger = new Ledger(path.join(dir, 'host.sqlite'));
  t.after(() => { ledger.close(); rmSync(dir, { recursive: true, force: true }); });

  let nextId = 0;
  const models = new Map();
  const turns = new Map();
  const sessions = {
    preset: 'yuyu-v3',
    async createInWorkspace() {
      const id = 'sess-' + (++nextId);
      if (id === 'sess-1') models.set(id, { provider: 'google', model: 'gemini-3.8-flash', reasoningEffort: 'low' });
      return id;
    },
    async readModelSelection(id) { return models.get(id) ?? null; },
    async applyModelSelection(id, sel) { models.set(id, sel); return true; },
    async belongsTo() { return true; },
    async submit(req) { turns.set(req.requestId, { ...req, turnId: 't-' + turns.size }); },
    async final(_id, reqId) {
      const item = turns.get(reqId);
      return item ? { status: 'ready', turnId: item.turnId, text: '好呀' } : { status: 'absent' };
    },
  };

  let now = 1_796_800_000_000;
  const peer = { chatType: 'private', chatId: 'owner_1', displayName: '主人', alias: 'owner', isMaster: true, focusPolicy: 'background-only', replying: true };
  const dispatcher = new TextDispatcher({
    ledger, sessions, workspace: { id: 'ws' },
    accountId: 'acc', generation: 'g1', peers: [peer],
    sessionRotation: { enabled: true, maxTurns: 1, maxChars: 40000, summaryEvery: 30 },
    crossTalk: { mode: 'off' },
    inboundCoalesceMs: 0,
    signal: new AbortController().signal,
    now: () => now,
  });

  const mk = (n, text) => ({
    version: 1, accountId: 'acc', generation: 'g1', chatType: 'private', chatId: 'owner_1', senderId: 'owner_1',
    eventId: 'wxdb:' + n.toString(16).padStart(64, '0'),
    sourceCursor: String(n), sentAt: now, kind: 'text', text,
  });

  ledger.receive([mk(1, '第一轮')], now);
  await dispatcher.tick(); await dispatcher.tick();
  now += 5000;
  ledger.receive([mk(2, '第二轮')], now);
  await dispatcher.tick(); await dispatcher.tick();
  now += 5000;
  ledger.receive([mk(3, '第三轮触发轮转')], now);
  await dispatcher.tick(); await dispatcher.tick();

  const binding = ledger.db.prepare('SELECT session_id FROM conversation_bindings WHERE chat_id=?').get('owner_1');
  assert.equal(binding.session_id, 'sess-2', '私聊超过 maxTurns=1 后应轮转到新会话 sess-2');
  assert.deepEqual(models.get('sess-2'), { provider: 'google', model: 'gemini-3.8-flash', reasoningEffort: 'low' }, '新会话必须继承旧会话模型');
});

test('v3.7.6 Token 统计修复：recordChatTokenUsage 优先读 ownEvents/header 并识别 message.source 中的 provider/model', () => {
  const db = new DatabaseSync(':memory:');
  const store = createTokenUsageStore(db, { now: () => Date.UTC(2026, 11, 9, 12, 0, 0) });
  const ctx = {
    sessionProjections: {
      stateOf() { throw new Error('should not throw or break chat usage recording'); },
    },
  };
  const session = {
    id: 'session-gemini-1',
    header: { agentPreset: 'yuyu-v3-group' },
    ownEvents: () => [],
    requestHeader: () => null,
  };
  recordChatTokenUsage(ctx, store, session, {
    type: 'assistant/message',
    seq: 42,
    time: Date.UTC(2026, 11, 9, 11, 59, 0),
    data: {
      message: { source: { provider: 'google', model: 'gemini-3.8-flash' } },
      usage: { inputTokens: 1200, cacheReadTokens: 8800, outputTokens: 150, totalTokens: 10150 },
    },
  });
  const row = db.prepare("SELECT bucket, provider, model, calls, total_tokens FROM token_usage_daily WHERE bucket='chat'").get();
  assert.deepEqual({ ...row }, {
    bucket: 'chat',
    provider: 'google',
    model: 'gemini-3.8-flash',
    calls: 1,
    total_tokens: 10150,
  });
  db.close();
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Ledger } from '../src/delivery/ledger.js';
import { ChatRegistry } from '../src/delivery/chat-registry.js';
import { WechatMemoryBoundary } from '../src/adapters/wechat/memory-boundary.js';
import { groupCaptureAdmission } from '../src/harness/group-capture.js';
import { createGroupGate } from '../src/harness/group-gate.js';
import { createWakeJudge, parseTopicVerdict, stripThinkingAndFences } from '../src/harness/wake-judge.js';
import { DEFAULT_GROUP_OBSERVER, GroupObserver, normalizeGroupObserver } from '../src/harness/group-observer.js';
import { TextDispatcher } from '../src/harness/text-dispatcher.js';
import { listDshModels, resolveDshRoute, streamDshText } from '../src/host/dsh-models.js';
import { applyCapabilityConfig, validateBridgeConfig } from '../src/host/config-schema.js';
import { extractGroupMemories, parseExtractJson } from '../src/memory/group-extractor.js';

const ACCOUNT = 'wxid_yuyu';
const EPOCH = 'epoch-3217';
const GROUP_ID = '888888@chatroom';
const FRIEND_A = 'wxid_friend_a';
const FRIEND_B = 'wxid_friend_b';
const wxId = n => 'wxdb:' + n.toString(16).padStart(64, '0');

test('group summaries use the new defaults and require 16 idle messages or 35 active messages', async t => {
  const ledger = new Ledger(':memory:');
  t.after(() => ledger.close());
  const { summaryMinMessages, summaryIdleSec, summaryMinIntervalSec, summaryMaxChars } = DEFAULT_GROUP_OBSERVER;
  assert.deepEqual(
    { summaryMinMessages, summaryIdleSec, summaryMinIntervalSec, summaryMaxChars },
    { summaryMinMessages: 35, summaryIdleSec: 300, summaryMinIntervalSec: 600, summaryMaxChars: 160 },
  );
  assert.deepEqual(normalizeGroupObserver(), DEFAULT_GROUP_OBSERVER);

  const counts = [15, 16, 34, 35];
  const peers = counts.map(count => ({
    chatId: `fixture-group-${count}`, chatType: 'group', groupMode: 'regular', replying: true,
  }));
  let now = 1_000_000;
  const end = now - 1;
  const messages = new Map(peers.map(({ chatId }, index) => [chatId,
    Array.from({ length: counts[index] }, (_, i) => ({
      eventId: wxId(counts[index] * 100 + i), senderId: 'fixture-speaker',
      sentAt: end - i, text: `合成消息第${i + 1}条`,
    })),
  ]));
  const boundary = {
    revision: 'fixture-policy',
    recentGroupMessages: chatId => messages.get(chatId),
    canRead: () => true,
    sourcesExist: () => true,
  };
  const observer = new GroupObserver({
    ledger, boundary, registry: { list: () => peers },
    accountId: 'fixture-account', generation: 'fixture-epoch',
    config: { summaryEnabled: true },
    groupGate: createGroupGate(),
    summarizeRunner: async () => ({ ok: true, text: '合成'.repeat(100) }),
    now: () => now,
  });
  const summaries = () => ledger.db.prepare(
    'SELECT chat_id, length(summary) AS chars FROM wechat_group_topic_summaries ORDER BY chat_id',
  ).all().map(row => [row.chat_id, row.chars]);
  const expected = indexes => indexes.map(index => [peers[index].chatId, 160]);

  await observer.tick();
  assert.deepEqual(summaries(), expected([3]));
  now = end + 300_000 - 1;
  await observer.tick();
  assert.deepEqual(summaries(), expected([3]));
  now++;
  await observer.tick();
  assert.deepEqual(summaries(), expected([1, 2, 3]));

  const chatId = peers.at(-1).chatId;
  const newEnd = end + 600_000;
  const moreMessages = Array.from({ length: 35 }, (_, i) => ({
    eventId: wxId(3600 + i), senderId: 'fixture-speaker',
    sentAt: newEnd - i, text: `合成的后续消息第${i + 1}条`,
  }));
  messages.set(chatId, [...moreMessages, ...messages.get(chatId)]);
  now = newEnd;
  await observer.tick();
  assert.equal(observer.topicContext(chatId).updatedAt, end + 1);
  now++;
  await observer.tick();
  assert.equal(observer.topicContext(chatId).updatedAt, now);
});

test('group turn summaries dedupe by session, survive retry and restart, and reset with session history', async t => {
  const ledger = new Ledger(':memory:');
  t.after(() => ledger.close());
  const accountId = 'fixture-account';
  const generation = 'fixture-epoch';
  const peer = { chatId: 'fixture-group', chatType: 'group', groupMode: 'regular' };
  const sessionId = 'fixture-session';
  const bindingKey = createHash('sha256').update(JSON.stringify([accountId, generation, peer.chatType, peer.chatId])).digest('hex');
  const sourceId = wxId(20);
  const policy = { revision: 'fixture-policy', sourceIsRevoked: () => false };
  const boundary = new WechatMemoryBoundary({ ledger, policy, accountId, generation });
  boundary.sourcesExist = ids => ids.every(id => id === sourceId);
  const now = 1_000_000;
  const groupObserver = new GroupObserver({ ledger, boundary, accountId, generation, config: { summaryEnabled: true }, now: () => now });
  const createDispatcher = () => new TextDispatcher({
    ledger, boundary, accountId, generation, groupObserver, peers: [peer],
    sessions: {}, workspace: { id: 'fixture-workspace' },
    groupChat: { enabled: true, continuous: true }, memoryGroupActiveContextTurns: 2,
    signal: new AbortController().signal, now: () => now,
  });
  const saveTopic = summary => ledger.db.prepare(`
    INSERT INTO wechat_group_topic_summaries(binding_key,chat_id,summary,source_ids,policy_revision,updated_at)
    VALUES (?,?,?,?,?,?) ON CONFLICT(binding_key) DO UPDATE SET summary=excluded.summary
  `).run(bindingKey, peer.chatId, summary, JSON.stringify([sourceId]), policy.revision, now);
  const event = n => ({
    version: 1, eventId: wxId(n), sourceCursor: String(n), accountId, generation,
    chatType: peer.chatType, chatId: peer.chatId, senderId: 'fixture-speaker',
    kind: 'text', text: `合成的当前消息第${n}条`, sentAt: now - 500 + n,
  });
  const recordTurn = (message, input) => {
    ledger.receive([message]);
    ledger.db.prepare('INSERT INTO event_work(event_id,session_id,request_id,created_at,expires_at,input_text) VALUES (?,?,?,?,?,?)')
      .run(message.eventId, sessionId, `fixture-request-${message.eventId}`, now, now + 600_000, input);
  };
  const renderTurn = (dispatcher, message, reason = 'active', id = sessionId) =>
    dispatcher.turnBody(message, true, '', '', id, new Set(), { wake: { reason } });
  const summaryHeader = /【群聊话题梗概】/u;
  const first = event(1);
  const second = event(2);
  const third = event(3);
  const dispatcher = createDispatcher();

  saveTopic('合成梗概：大家在讨论纸飞机。');
  const originalTopic = groupObserver.topicContext(peer.chatId);
  assert.equal(originalTopic.updatedAt, now);
  assert.equal(groupObserver.topicContext(peer.chatId).fingerprint, originalTopic.fingerprint);
  const firstBody = renderTurn(dispatcher, first, 'engaged');
  assert.match(firstBody, summaryHeader);
  assert.match(renderTurn(dispatcher, first, 'engaged'), summaryHeader);
  assert.match(renderTurn(dispatcher, second), summaryHeader);
  assert.equal(dispatcher.injectedTopicSummaries.has(sessionId), false);
  assert.match(renderTurn(dispatcher, second, 'active', 'fixture-other-session'), summaryHeader);

  recordTurn(first, firstBody);
  assert.doesNotMatch(renderTurn(dispatcher, second), summaryHeader);
  const restarted = createDispatcher();
  assert.doesNotMatch(renderTurn(restarted, second), summaryHeader);
  assert.match(renderTurn(restarted, first), summaryHeader);

  const updatedSummary = '合成梗概：大家改聊纸风车。';
  saveTopic(updatedSummary);
  const updatedTopic = groupObserver.topicContext(peer.chatId);
  assert.notEqual(updatedTopic.fingerprint, originalTopic.fingerprint);
  assert.doesNotMatch(renderTurn(dispatcher, second, 'engaged'), summaryHeader);
  const secondBody = renderTurn(dispatcher, second);
  assert.ok(secondBody.includes(updatedTopic.text));
  assert.match(renderTurn(dispatcher, second), summaryHeader);
  recordTurn(second, secondBody);
  assert.doesNotMatch(renderTurn(dispatcher, third), summaryHeader);

  await dispatcher.clearSessionHistory({
    binding: { session_id: sessionId }, sessions: { repairHistory: async () => [] }, peer, event: third,
  });
  assert.equal(dispatcher.injectedTopicSummaries.has(sessionId), false);
  assert.equal(groupObserver.topicContext(peer.chatId), null);
  saveTopic(updatedSummary);
  assert.match(renderTurn(dispatcher, third, 'engaged'), summaryHeader);
  assert.match(renderTurn(createDispatcher(), third), summaryHeader);
});

test('group observer yields between eligible peers and stops before the next peer on abort', async t => {
  const ledger = new Ledger(':memory:');
  t.after(() => ledger.close());
  const controller = new AbortController();
  const peers = ['fixture-group-a', 'fixture-group-b', 'fixture-group-c']
    .map(chatId => ({ chatId, chatType: 'group', groupMode: 'regular', replying: true }));
  const timeline = [];
  let abortBetweenPeers = false;
  const boundary = {
    recentGroupMessages(chatId) {
      timeline.push(chatId);
      if (chatId === peers[0].chatId) setImmediate(() => {
        timeline.push('event loop');
        if (abortBetweenPeers) controller.abort();
      });
      return [];
    },
  };
  const observer = new GroupObserver({
    ledger, boundary, registry: { list: () => peers },
    accountId: 'fixture-account', generation: 'fixture-epoch',
    config: { summaryEnabled: true },
    groupGate: createGroupGate({ settings: { wakeJudge: { mode: 'rules' } } }),
    summarizeRunner: () => assert.fail('empty groups should skip summarization'),
    now: () => 1_000_000,
    signal: controller.signal,
  });

  await Promise.all([observer.tick(), observer.tick()]);
  assert.deepEqual(timeline, [peers[0].chatId, 'event loop', peers[1].chatId, peers[2].chatId]);
  assert.equal(observer.stats().metrics.summaryFailures, 0);

  timeline.length = 0;
  abortBetweenPeers = true;
  await observer.tick();
  assert.deepEqual(timeline, [peers[0].chatId, 'event loop']);
});

test('两群先完成实时判题，群 A 摘要和提炼挂起时仍在同一轮依次补跑', { timeout: 5000 }, async t => {
  const ledger = new Ledger(':memory:');
  t.after(() => ledger.close());
  const peers = ['A', 'B'].map(displayName => ({
    displayName, chatId: 'fixture-' + displayName, chatType: 'group', groupMode: 'regular', replying: true,
  }));
  let now = 1000000;
  const rows = new Map();
  const timeline = [], timings = [];
  const summary = Promise.withResolvers(), extraction = Promise.withResolvers();
  const summaryStarted = Promise.withResolvers(), extractionStarted = Promise.withResolvers();
  const observer = new GroupObserver({
    ledger, registry: { list: () => peers }, accountId: ACCOUNT, generation: EPOCH, now: () => now,
    boundary: {
      revision: 'fixture', canRead: () => true, sourcesExist: () => true,
      recentGroupMessages: id => (rows.get(id) ?? []).toReversed(),
      groupMessagesAfter: (id, { afterSentAt }) => rows.get(id).filter(row => row.sentAt > afterSentAt),
    },
    groupGate: createGroupGate({ settings: { enabled: true, continuous: true, wakeJudge: { mode: 'rules+model' } } }),
    groupAdmission: groupCaptureAdmission({ ledger, now: () => now, maxAgeMs: 180000,
      decide: () => null, peerFor: id => peers.find(peer => peer.chatId === id) }),
    growth: {}, memoryGroupEnabled: true,
    config: { summaryEnabled: true, summaryMinMessages: 6, memoryExtractEnabled: true, memoryExtractMinMessages: 8 },
    telemetry: { recordGroupObserverTiming: sample => timings.push(sample) },
    wakeJudge: { judgeTopic: async ({ chatName }) => {
      timeline.push('judge-' + chatName);
      return { wake: false, reason: 'skip' };
    } },
    summarizeRunner: async () => {
      timeline.push('summary-start');
      summaryStarted.resolve();
      await summary.promise;
      timeline.push('summary-end');
      return { ok: true, text: '大家在讨论周末的去处。' };
    },
    extractRunner: async () => {
      timeline.push('extract-start');
      extractionStarted.resolve();
      await extraction.promise;
      timeline.push('extract-end');
      return { ok: true, text: '{"people":[],"episode":null}' };
    },
  });
  await observer.tick(); // 首次启用只播撒记忆游标。
  now += 30000;
  peers.forEach(({ chatId }, i) => rows.set(chatId, Array.from({ length: i ? 1 : 8 }, (_, j) => ({
    eventId: wxId(i * 100 + j + 1), senderId: FRIEND_A, sentAt: now - 10000 + j,
    text: '大家周末想去什么地方玩呀' + j,
  }))));
  const tick = observer.tick();
  try {
    await Promise.race([summaryStarted.promise, tick]);
    assert.deepEqual(timeline, ['judge-A', 'judge-B', 'summary-start']);
    const overlapping = observer.tick();
    summary.resolve();
    await Promise.race([extractionStarted.promise, tick]);
    assert.deepEqual(timeline.slice(3), ['summary-end', 'extract-start']);
    extraction.resolve();
    await Promise.all([tick, overlapping]);
  } finally {
    summary.resolve();
    extraction.resolve();
    await tick;
  }
  assert.deepEqual(timeline, ['judge-A', 'judge-B', 'summary-start', 'summary-end', 'extract-start', 'extract-end']);
  const { metrics } = observer.stats();
  assert.deepEqual([metrics.judgeChecks, metrics.summariesBuilt, metrics.extractRuns], [2, 1, 1]);
  assert.deepEqual(timings.map(Object.keys), [
    ['judgeMs', 'judgeQueueWaitMs'], ['judgeMs', 'judgeQueueWaitMs'], ['summarizeMs'], ['extractMs'],
  ]);
  assert.ok(timings.flatMap(Object.values).every(ms => Number.isFinite(ms) && ms >= 0));
});

test('后台群提炼要求模型明确返回 people 数组和 episode 对象或 null', () => {
  for (const json of ['null', '[]', '[{"people":[],"episode":null}]', '{}', '{"people":[]}',
    '{"episode":null}', '{"people":{},"episode":null}', '{"people":[],"episode":[]}', '{"people":[],"episode":false}']) {
    assert.deepEqual(parseExtractJson(json), { ok: false, error: 'invalid-schema' }, json);
  }
  assert.deepEqual(parseExtractJson('缺少 JSON'), { ok: false, error: 'invalid-json' });
  assert.deepEqual(parseExtractJson('{"people":[],"episode":null}'), { ok: true, people: [], episode: null });
  assert.deepEqual(parseExtractJson('{"people":[],"episode":{}}'), { ok: true, people: [], episode: {} });
});

test('真实群观察器在 80 条门槛下最多送出 36 条，按权限变化重读并幂等重试存储故障', async t => {
  const { MemoryStore } = await import('../src/memory/store.js');
  const { GrowthJournal } = await import('../src/memory/growth.js');
  const { IdentityService } = await import('../src/core/identity.js');
  const { MemoryPolicy } = await import('../src/core/policy.js');
  const dir = mkdtempSync(path.join(tmpdir(), 'yuyu-extract-retry-'));
  const ledger = new Ledger(':memory:');
  const transportFile = path.join(dir, 'transport.sqlite');
  const transport = new DatabaseSync(transportFile);
  const store = new MemoryStore(path.join(dir, 'memory.sqlite'), path.join(dir, 'revocations.sqlite'));
  t.after(() => { store.close(); transport.close(); ledger.close(); rmSync(dir, { recursive: true, force: true }); });
  const policy = new MemoryPolicy({ store, identity: new IdentityService(store.journal) });
  const growth = new GrowthJournal(store);
  const boundary = new WechatMemoryBoundary({ ledger, policy, accountId: ACCOUNT, generation: EPOCH, transportFile });
  const peer = { chatId: GROUP_ID, chatType: 'group', groupMode: 'regular', replying: true };
  const registry = new ChatRegistry({ ledger, accountId: ACCOUNT, generation: EPOCH, seeds: [peer] });
  let now = Date.parse('2026-11-28T16:00:00+08:00');
  transport.exec('CREATE TABLE observations(source_id TEXT PRIMARY KEY,payload TEXT,hash TEXT)');
  const insertObs = transport.prepare('INSERT INTO observations VALUES (?,?,?)');
  const addObs = (n, text = `群聊消息第${n}条`, senderId = FRIEND_A) => {
    const eventId = wxId(n);
    insertObs.run(eventId, JSON.stringify({
      sourceId: eventId, accountId: ACCOUNT, generation: EPOCH, chatId: GROUP_ID, chatType: 'group',
      disposition: 'text', sourceType: '文本', senderId, sentAt: now - 20_000 + n * 100,
      text, sourceCursor: JSON.stringify({ shard: 'msg', localId: n }),
    }), 'hash-' + n);
  };

  let mode = 'revision';
  const prompts = [];
  const summary = '两位群友交流了木工雕刻和阳台种植的经验';
  const runner = async req => {
    prompts.push(req.userText);
    if (mode === 'revision') policy.invalidate('test-model-revision');
    if (mode === 'invalid') return { ok: true, text: '{"entries":[]}' };
    if (mode === 'timeout') return { ok: false, error: 'timeout' };
    return { ok: true, text: JSON.stringify({
      people: [
        { speakerIndex: 1, kind: 'fact', topic: 'wood.work', text: '阿强喜欢周末做木工雕刻', quote: '我喜欢周末做木工雕刻' },
        { speakerIndex: 2, kind: 'fact', topic: 'garden.plants', text: '阿珍喜欢在阳台种番茄', quote: '我喜欢在阳台种番茄' },
      ],
      episode: { summary, sourceIndices: mode === 'retry' ? [2, 1] : [1, 2] },
    }) };
  };
  const observe = growth.observeFromBackground.bind(growth);
  const growthCalls = [];
  growth.observeFromBackground = (source, item) => {
    growthCalls.push(source.eventId);
    const saved = observe(source, item);
    if (mode === 'mid-revision') policy.invalidate('test-between-writes');
    return saved;
  };
  const observer = new GroupObserver({
    ledger, boundary, registry, accountId: ACCOUNT, generation: EPOCH,
    config: { summaryEnabled: false, memoryExtractEnabled: true, memoryExtractMinMessages: 80, memoryExtractIdleSec: 3600 },
    growth, memoryStore: store, memoryGroupEnabled: true,
    groupGate: createGroupGate({ settings: { enabled: true, continuous: true, wakeJudge: { mode: 'rules' } } }),
    extractRunner: runner, now: () => now,
  });
  const cursor = () => ledger.db.prepare('SELECT upto_event_id FROM wechat_group_memory_cursors').get().upto_event_id;
  const job = () => ledger.db.prepare('SELECT attempts,status,last_error FROM wechat_group_memory_jobs').get();
  const people = () => store.db.prepare('SELECT subject,occurrences FROM growth_entries ORDER BY subject').all().map(row => ({ ...row }));
  const episodes = () => store.db.prepare("SELECT * FROM facts WHERE source_kind='group-observer-episode'").all();

  addObs(1);
  await observer.tick();
  assert.equal(cursor(), wxId(1));
  for (let n = 2; n <= 5; n++) {
    addObs(n);
    policy.revokeSource(wxId(n), 'core');
  }
  addObs(6, '我喜欢周末做木工雕刻');
  addObs(7, '我喜欢在阳台种番茄', FRIEND_B);
  for (let n = 8; n <= 84; n++) addObs(n);
  await observer.tick();
  assert.equal(prompts.length, 0, '79 条可读消息尚未达到 80 条门槛');
  addObs(85);

  for (let i = 0; i < 3; i++) await observer.tick();
  assert.equal(prompts.length, 3);
  assert.equal(prompts[0].split('\n').filter(line => /^\[\d+\]/u.test(line)).length, 36);
  assert.equal(cursor(), wxId(1));
  assert.equal(observer.metrics.extractRuns, 0);
  assert.equal(observer.metrics.extractFailures, 0);
  assert.equal(job(), undefined);
  assert.deepEqual(growthCalls, []);

  mode = 'invalid';
  await observer.tick();
  assert.equal(cursor(), wxId(1));
  assert.equal(job().attempts, 1);
  assert.equal(job().last_error, 'invalid-schema');
  await observer.tick();
  assert.equal(prompts.length, 4, '结构错误进入退避');

  now += 120_000;
  mode = 'mid-revision';
  await observer.tick();
  assert.equal(cursor(), wxId(1));
  assert.equal(job().attempts, 1, '权限变化不计入毒丸失败次数');
  assert.deepEqual(growthCalls, [wxId(6)]);
  assert.deepEqual(people(), [{ subject: FRIEND_A, occurrences: 1 }]);
  assert.equal(episodes().length, 0, '权限改变后停止写入剩余人物和经历');

  mode = 'storage';
  store.db.exec(`CREATE TRIGGER fail_growth BEFORE INSERT ON growth_entries WHEN NEW.subject='${FRIEND_B}'
    BEGIN SELECT RAISE(ABORT, 'growth storage failed'); END`);
  await observer.tick();
  assert.equal(cursor(), wxId(1));
  assert.equal(job().attempts, 2);
  assert.equal(job().last_error, 'storage-error');
  assert.equal(observer.metrics.extractFailures, 2);
  assert.equal(observer.metrics.extractRuns, 0);
  assert.equal(episodes().length, 1);
  store.db.exec('DROP TRIGGER fail_growth');

  now += 240_000;
  mode = 'retry';
  await observer.tick();
  assert.equal(cursor(), wxId(41), '成功后游标停在本次 36 条的最后一条');
  assert.equal(job().attempts, 0);
  assert.equal(observer.metrics.extractRuns, 1);
  assert.deepEqual(people(), [{ subject: FRIEND_A, occurrences: 1 }, { subject: FRIEND_B, occurrences: 1 }]);
  assert.equal(episodes().length, 1, '交换引用顺序和锚点后仍识别为同一段经历');
  assert.deepEqual(JSON.parse(episodes()[0].source_event_ids), [wxId(6), wxId(7)]);

  store.db.exec(`CREATE TRIGGER fail_episode BEFORE INSERT ON facts
    BEGIN SELECT RAISE(ABORT, 'episode storage failed'); END`);
  const batch = boundary.groupMessagesAfter(GROUP_ID, { afterEventId: wxId(5), limit: 2 });
  const result = await extractGroupMemories({
    peer, batch, boundary, accountId: ACCOUNT, revisionAtStart: boundary.revision, store,
    runner: async () => ({ ok: true, text: JSON.stringify({
      people: [], episode: { summary: '群友详细分享木工雕刻入门要准备的几种工具', sourceIndices: [1, 2] },
    }) }),
  });
  assert.equal(result.ok, false);
  assert.equal(result.status, 'storage-error');
  assert.match(result.storageErrors[0], /episode storage failed/u);
  assert.equal(episodes().length, 1);

  mode = 'timeout';
  now += 3_600_000;
  await observer.tick();
  assert.equal(cursor(), wxId(41));
  now += 120_000;
  await observer.tick();
  assert.equal(cursor(), wxId(41));
  now += 240_000;
  await observer.tick();
  assert.equal(job().status, 'skipped-poisoned');
  assert.equal(job().last_error, 'timeout');
  assert.equal(cursor(), wxId(77));
  assert.equal(observer.metrics.extractRuns, 1);
});

function mockDshCtx({ defaultSelection = { provider: 'deepseek-account', model: 'deepseek-chat' }, providers = [], modelsByProvider = {}, infoByRoute = {}, onStream } = {}) {
  const services = {
    agentDefaultModel: { currentSelection: () => defaultSelection },
    llm: {
      listProviders: () => providers,
      listModels: async id => modelsByProvider[id] ?? [],
      resolveModelInfo: async (p, m) => infoByRoute[`${p}/${m}`] ?? null,
      async *stream(req) {
        if (onStream) {
          yield* onStream(req);
          return;
        }
        yield { type: 'reasoning-delta', text: 'hidden' };
        yield { type: 'text-delta', text: 'ok' };
        yield { type: 'finish', reason: { kind: 'stop' } };
      },
    },
  };
  return { get: name => services[name] ?? null };
}

test('3.2.17 dsh-models：listDshModels、resolveDshRoute 与 streamDshText 行为准确', async () => {
  const emptyCatalog = await listDshModels({ get: () => null });
  assert.equal(emptyCatalog.available, false);
  assert.deepEqual(emptyCatalog.providers, []);

  let capturedReq = null;
  const ctx = mockDshCtx({
    defaultSelection: { provider: 'deepseek-account', model: 'deepseek-chat' },
    providers: [
      { id: 'deepseek-account', name: 'DeepSeek' },
      { id: 'openrouter', name: 'OpenRouter' },
    ],
    modelsByProvider: {
      'deepseek-account': [{ id: 'deepseek-chat', name: 'DeepSeek Chat' }],
      openrouter: [{ id: 'orcarouter/auto', name: 'Orca Auto' }, { id: 'qwen/qwen3-8b', name: 'Qwen3 8B' }],
    },
    infoByRoute: { 'openrouter/qwen/qwen3-8b': { reasoning: { efforts: [{ id: 'off' }, { id: 'high' }] } } },
    async *onStream(req) {
      capturedReq = req;
      yield { type: 'reasoning-delta', text: '内部推理不输出' };
      yield { type: 'text-delta', text: '{"wake":true,' };
      yield { type: 'text-delta', text: '"pick":1}' };
      yield { type: 'finish', reason: { kind: 'stop' } };
    },
  });

  const catalog = await listDshModels(ctx);
  assert.equal(catalog.available, true);
  assert.deepEqual(catalog.defaultRoute, { provider: 'deepseek-account', model: 'deepseek-chat' });
  assert.equal(catalog.providers.length, 2);
  assert.equal(catalog.providers[1].models[0].id, 'orcarouter/auto');

  assert.deepEqual(await resolveDshRoute(ctx, { provider: 'openrouter', model: 'qwen/qwen3-8b' }), {
    provider: 'openrouter', model: 'qwen/qwen3-8b',
  });
  assert.deepEqual(await resolveDshRoute(ctx, { provider: '', model: 'auto' }), {
    provider: 'deepseek-account', model: 'deepseek-chat',
  });
  assert.deepEqual(await resolveDshRoute(ctx, { provider: '', model: 'orcarouter/auto' }), {
    provider: 'openrouter', model: 'orcarouter/auto',
  });

  const res = await streamDshText(ctx, {
    provider: 'openrouter',
    model: 'qwen/qwen3-8b',
    system: 'sys',
    userText: 'hi',
    disableReasoning: true,
  });
  assert.equal(res.ok, true);
  assert.equal(res.text, '{"wake":true,"pick":1}');
  assert.equal(capturedReq.reasoningEffort, 'off');
  assert.equal(capturedReq.purpose, 'compaction');
});

test('3.2.17 wake-judge：解析思考标签与话题 JSON verdict，支持 llmRunner 路由', async () => {
  assert.equal(stripThinkingAndFences('<think>abc</think>\n```json\n{"wake":true}\n```'), '{"wake":true}');
  assert.deepEqual(parseTopicVerdict('<thought>hm...</thought>{"wake":true,"pick":2,"reason":"讨论晚饭"}', 3), {
    wake: true, pick: 2, reason: 'model-wake', note: '讨论晚饭',
  });
  assert.deepEqual(parseTopicVerdict('{"wake":true,"pick":99}', 3).pick, 3);
  assert.equal(parseTopicVerdict('{"wake":false,"reason":"两人在私聊"}', 3).wake, false);
  assert.equal(parseTopicVerdict('模棱两可的废话', 3).reason, 'model-wake-unclear');

  const judge = createWakeJudge({
    persona: '羽羽',
    provider: 'openrouter',
    model: 'qwen/qwen3-8b',
    llmRunner: async req => {
      assert.equal(req.provider, 'openrouter');
      assert.equal(req.model, 'qwen/qwen3-8b');
      return { ok: true, text: '{"wake":true,"pick":2,"reason":"接梗合适"}', route: { provider: 'openrouter', model: 'qwen/qwen3-8b' }, ms: 42 };
    },
  });
  const verdict = await judge.judgeTopic({
    chatName: '测试群',
    summary: '刚刚在聊今天下班吃什么',
    recent: [{ name: '小明', text: '饿死了' }],
    burst: [{ senderName: '小红', text: '你们吃火锅还是烧烤' }, { senderName: '小明', text: '叫上羽羽一起参谋' }],
  });
  assert.equal(verdict.wake, true);
  assert.equal(verdict.pick, 2);
  assert.equal(judge.stats.accepted, 1);
  assert.equal(judge.stats.lastRoute, 'openrouter/qwen/qwen3-8b');
});

test('3.2.17 GroupObserver：burst 话题判别唤醒 + 滚动话题梗概 fail-closed 失效与去重', async t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'yuyu-obs-'));
  const ledger = new Ledger(path.join(dir, 'host.sqlite'));
  const transportFile = path.join(dir, 'transport.sqlite');
  const transport = new DatabaseSync(transportFile);
  transport.exec('CREATE TABLE observations(source_id TEXT PRIMARY KEY,payload TEXT,hash TEXT)');
  t.after(() => { transport.close(); ledger.close(); rmSync(dir, { recursive: true, force: true }); });

  let revision = 'policy-1:1';
  const revoked = new Set();
  const policy = {
    get revision() { return revision; },
    resolveWechat: ev => ev,
    authorizeSameConversationSource: () => true,
    sourceIsRevoked: id => revoked.has(id),
  };
  const boundary = new WechatMemoryBoundary({ ledger, policy, accountId: ACCOUNT, generation: EPOCH, transportFile });
  const registry = new ChatRegistry({
    ledger, accountId: ACCOUNT, generation: EPOCH,
    seeds: [{ chatId: GROUP_ID, chatType: 'group', displayName: '快乐老家', groupMode: 'regular', replying: true, members: { [FRIEND_A]: '小明', [FRIEND_B]: '小红' } }],
  });
  const groupGate = createGroupGate({
    settings: {
      enabled: true, continuous: true, freeChatChance: 0.5,
      wakeJudge: { mode: 'rules+model', provider: 'openrouter', model: 'qwen/qwen3-8b', burstSettleSec: 4, burstTriggerCount: 4, minChars: 2, minIntervalSec: 1 },
    },
  });
  const groupAdmission = groupCaptureAdmission({
    ledger, now: () => now, maxAgeMs: 600_000, decide: () => null, peerFor: id => registry.get(id),
  });

  let now = Date.parse('2026-11-28T12:00:00+08:00');
  const deferred = groupGate.decide(GROUP_ID, {
    eventId: wxId(999), senderId: FRIEND_B, text: '随便聊点什么呀', mentionedSelf: false, deferModelWake: true,
  });
  assert.deepEqual(deferred, { wake: false, reason: 'deferred-to-topic-judge', seriousContext: false });
  assert.equal(groupGate.canRunTopicJudge(GROUP_ID, { memberCount: 2, nowMs: now }).allow, true, 'deferModelWake 不得提前占用话题判题冷却/次数配额');

  const insertObs = transport.prepare('INSERT INTO observations VALUES (?, ?, ?)');
  const addObs = (idx, senderId, text, offsetMs) => {
    const id = wxId(idx);
    insertObs.run(id, JSON.stringify({
      sourceId: id, accountId: ACCOUNT, generation: EPOCH, chatId: GROUP_ID, chatType: 'group',
      disposition: 'text', sourceType: '文本', senderId, sentAt: now + offsetMs,
      text, sourceCursor: JSON.stringify({ shard: 'msg', localId: idx }),
    }), 'h' + idx);
    return id;
  };

  // 先塞入 6 条较早的对话（超出 maxAgeMs 窗口，仅用于后台滚动话题梗概）
  const earlyIds = [];
  for (let i = 1; i <= 6; i++) {
    earlyIds.push(addObs(i, i % 2 ? FRIEND_A : FRIEND_B, `早先讨论午饭第 ${i} 句，火锅还是烤肉`, -700_000 + i * 1000));
  }
  // 再塞入 2 条新冒出的消息（一条点名别人应被排除，一条公共问题）
  addObs(10, FRIEND_A, '@小红 你觉得火锅店远吗', -6000);
  const pickTargetId = addObs(11, FRIEND_B, '大家觉得午饭到底吃火锅还是烧烤呀', -5000);

  let judgeCalls = 0;
  let summaryCalls = 0;
  let wakeNotified = 0;
  const wakeJudge = createWakeJudge({
    llmRunner: async () => {
      judgeCalls++;
      return { ok: true, text: '{"wake":true,"pick":1,"reason":"公共话题"}', route: { provider: 'p', model: 'm' }, ms: 15 };
    },
  });

  const observer = new GroupObserver({
    ledger, boundary, registry, accountId: ACCOUNT, generation: EPOCH,
    maxAgeMs: 600_000,
    config: { summaryEnabled: true, summaryMinMessages: 6, summaryIdleSec: 30, summaryMinIntervalSec: 30, summaryMaxChars: 200 },
    groupGate, groupAdmission, wakeJudge,
    summarizeRunner: async () => {
      summaryCalls++;
      return { ok: true, text: '大家中午在纠结吃火锅还是烧烤。', route: { provider: 'p', model: 's' }, ms: 20 };
    },
    onWake: () => { wakeNotified++; },
    now: () => now,
  });

  await observer.tick();

  assert.equal(summaryCalls, 1, '满足条数后应生成后台话题梗概');
  assert.equal(judgeCalls, 1, '停顿超过 burstSettleSec 后应调用话题判定小模型');
  assert.equal(wakeNotified, 1, '判定为 true 后应立即唤醒一次 dispatcher');

  const inboxRow = ledger.db.prepare('SELECT payload, state FROM inbox WHERE event_id=?').get(pickTargetId);
  assert.ok(inboxRow, '应将小模型选中的观察消息 admtObserved 写入 inbox');
  assert.equal(inboxRow.state, 'received');
  const grantRow = ledger.db.prepare('SELECT reason FROM group_capture_grants WHERE event_id=?').get(pickTargetId);
  assert.equal(grantRow.reason, 'model-wake');

  // topicContext 去重：若 visibleEventIds 已覆盖所有 source_ids，则不再重复注入梗概
  assert.ok(observer.topicContext(GROUP_ID, { visibleEventIds: new Set([pickTargetId]) })?.text.includes('吃火锅还是烧烤'));
  const allSavedIds = new Set(JSON.parse(ledger.db.prepare('SELECT source_ids FROM wechat_group_topic_summaries').get().source_ids));
  assert.equal(observer.topicContext(GROUP_ID, { visibleEventIds: allSavedIds }), null, '现场已包含全部源消息时不重复注入梗概');

  // fail-closed：源消息撤回后立刻销毁并返回 null
  const firstSrc = [...allSavedIds][0];
  revoked.add(firstSrc);
  assert.equal(observer.topicContext(GROUP_ID), null, '有源消息撤回后必须清空梗概');
  assert.equal(ledger.db.prepare('SELECT count(*) AS n FROM wechat_group_topic_summaries').get().n, 0);

  // 重新生成后，策略版本变更也必须 fail-closed
  revoked.delete(firstSrc);
  now += 60_000;
  await observer.tick();
  assert.ok(observer.topicContext(GROUP_ID), '应再次生成梗概');
  revision = 'policy-1:2';
  assert.equal(observer.topicContext(GROUP_ID), null, 'policy revision 变更后必须作废旧梗概');
});

test('3.2.17 TextDispatcher：持续群聊注入【群聊话题梗概】、可配置现场条数与唤醒回溯识图', async t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'yuyu-td3217-'));
  const ledger = new Ledger(path.join(dir, 'host.sqlite'));
  const transportFile = path.join(dir, 'transport.sqlite');
  const transport = new DatabaseSync(transportFile);
  transport.exec('CREATE TABLE observations(source_id TEXT PRIMARY KEY,payload TEXT,hash TEXT)');
  const imgFile = path.join(dir, 'meme.png');
  writeFileSync(imgFile, Buffer.from('\x89PNG\r\n\x1a\nfake'));
  t.after(() => { transport.close(); ledger.close(); rmSync(dir, { recursive: true, force: true }); });

  const policy = { revision: 'policy-1:1', resolveWechat: ev => ev, authorizeSameConversationSource: () => true, sourceIsRevoked: () => false };
  const boundary = new WechatMemoryBoundary({ ledger, policy, accountId: ACCOUNT, generation: EPOCH, transportFile });
  const nowMs = Date.parse('2026-11-28T15:00:00+08:00');
  const insertObs = transport.prepare('INSERT INTO observations VALUES (?, ?, ?)');
  for (let i = 1; i <= 10; i++) {
    const id = wxId(i);
    insertObs.run(id, JSON.stringify({
      sourceId: id, accountId: ACCOUNT, generation: EPOCH, chatId: GROUP_ID, chatType: 'group',
      disposition: 'text', sourceType: '文本', senderId: FRIEND_A, sentAt: nowMs - (15 - i) * 5000,
      text: `历史第${i}句`, sourceCursor: JSON.stringify({ shard: 'm', localId: i }),
    }), 'h' + i);
  }
  const imgObsId = wxId(99);
  insertObs.run(imgObsId, JSON.stringify({
    sourceId: imgObsId, accountId: ACCOUNT, generation: EPOCH, chatId: GROUP_ID, chatType: 'group',
    disposition: 'media', sourceType: '图片', kind: 'image', senderId: FRIEND_B, sentAt: nowMs - 2000,
    text: '[图片]', media: { path: imgFile, mimeType: 'image/png', sizeBytes: 12 },
    sourceCursor: JSON.stringify({ shard: 'm', localId: 99 }),
  }), 'h99');

  const fakeObserver = {
    config: normalizeGroupObserver({ summaryEnabled: true, snapshotUnreadTurns: 8, retroactiveVision: true, topicGapMinutes: 30 }),
    topicContext: () => ({ text: '【群聊话题梗概】（早于现场的近期背景）\n大家在聊周末漫展计划。', sourceIds: new Set([wxId(1)]) }),
    stats: () => ({ config: {}, metrics: {}, wakeJudge: {} }),
  };

  let visionCalls = 0;
  const dispatcher = new TextDispatcher({
    ledger, sessions: {}, workspace: { id: 'ws' }, accountId: ACCOUNT, generation: EPOCH, boundary,
    peers: [{ chatId: GROUP_ID, chatType: 'group', displayName: '二次元水群', groupMode: 'regular', replying: true, members: { [FRIEND_A]: '阿强', [FRIEND_B]: '阿珍' } }],
    groupChat: { enabled: true, continuous: true, lifeState: false },
    memoryGroup: true,
    memoryGroupMentionedContextTurns: 12,
    memoryGroupActiveContextTurns: 12,
    groupContextChars: 6000,
    groupContextBudgetChars: 6000,
    groupObserver: fakeObserver,
    groupObserverConfig: fakeObserver.config,
    vision: {
      augment: async event => {
        visionCalls++;
        assert.equal(event.chatType, 'group');
        return { text: '一张猫猫喝奶茶的表情包' };
      },
    },
    crossTalk: { mode: 'off' },
    signal: new AbortController().signal,
    now: () => nowMs,
  });

  const wakeEvent = {
    version: 1, accountId: ACCOUNT, generation: EPOCH, chatType: 'group', chatId: GROUP_ID,
    senderId: FRIEND_A, eventId: wxId(100), sourceCursor: JSON.stringify({ shard: 'm', localId: 100 }),
    sentAt: nowMs, kind: 'text', text: '你们看刚才那张图哈哈哈', mentionedSelf: false, groupTrigger: 'sample',
  };

  const turnText = await dispatcher.turnText(wakeEvent);
  assert.equal(visionCalls, 1, '连续旁听非 @ 唤醒时应回溯识别最近 5 分钟的群图片');
  assert.match(turnText, /一张猫猫喝奶茶的表情包/u);

  const body = dispatcher.turnBody(wakeEvent, true, '', turnText, 's1', new Set());
  assert.ok(body.includes('【群聊话题梗概】'), 'turnBody 应注入话题梗概');
  assert.ok(body.indexOf('【群聊话题梗概】') < body.indexOf('【群聊现场】'), '梗概应排在【群聊现场】前面');
  assert.doesNotMatch(body, /历史第1句/u, 'snapshotUnreadTurns=8 时应截断更早的历史');
  assert.match(body, /历史第10句/u);
});

test('3.2.17 config-schema：groupObserver 与 wakeJudge 新增字段校验', () => {
  const base = {
    version: 1, mode: 'test-private', memoryEnabled: true, mediaEnabled: true,
    accountId: 'wxid_fixture', generation: 'g1', pythonPath: 'C:/python/python.exe',
    dbRoot: 'C:/db', accountDirectory: 'wxid_fixture_dir', keysFile: 'C:/keys.json',
    peers: [{ chatType: 'private', chatId: 'wxid_fixture', displayName: '示例主人', alias: 'fixture', focusPolicy: 'foreground-allowed' }],
  };
  const next = applyCapabilityConfig(base, {
    groupObserver: {
      summaryEnabled: true,
      provider: 'openrouter',
      model: 'orcarouter/auto',
      snapshotUnreadTurns: 18,
      retroactiveVision: false,
      topicGapMinutes: 45,
    },
  });
  assert.equal(next.groupObserver.summaryEnabled, true);
  assert.equal(next.groupObserver.snapshotUnreadTurns, 18);
  assert.equal(next.groupObserver.retroactiveVision, false);
  assert.equal(next.groupObserver.topicGapMinutes, 45);
  assert.throws(() => applyCapabilityConfig(base, { groupObserver: { snapshotUnreadTurns: 99 } }), /超出 8—30/u);

  const fullCfg = validateBridgeConfig({
    ...base,
    groupChat: {
      continuous: true,
      wakeJudge: { mode: 'rules+model', provider: 'deepseek-account', model: 'deepseek-chat', burstSettleSec: 5, burstTriggerCount: 6 },
    },
    groupObserver: { summaryEnabled: true, provider: 'openrouter', model: 'qwen/qwen3-8b' },
  });
  const patch = maxAutonomousAgeSec => applyCapabilityConfig(fullCfg, { groupChat: { wakeJudge: { maxAutonomousAgeSec } } });
  assert.equal(patch(0).groupChat.wakeJudge.maxAutonomousAgeSec, 0);
  assert.equal(patch(600).groupChat.wakeJudge.provider, 'deepseek-account');
  for (const value of [601, -1, '2', 3.5]) assert.throws(() => patch(value));
  assert.equal(fullCfg.groupChat.wakeJudge.provider, 'deepseek-account');
  assert.equal(fullCfg.groupChat.wakeJudge.burstSettleSec, 5);
  assert.equal(fullCfg.groupObserver.summaryEnabled, true);
  assert.equal(fullCfg.groupObserver.model, 'qwen/qwen3-8b');
});

test('3.3.2 GroupObserver & group-extractor: 顺序翻页游标、首开不回溯历史、空结果推进、失败退避、日上限与宿主反幻觉 fail-closed', async t => {
  const { MemoryStore } = await import('../src/memory/store.js');
  const { GrowthJournal } = await import('../src/memory/growth.js');
  const { IdentityService } = await import('../src/core/identity.js');
  const { MemoryPolicy } = await import('../src/core/policy.js');
  const dir = mkdtempSync(path.join(tmpdir(), 'yuyu-extract-332-'));
  const ledger = new Ledger(path.join(dir, 'host.sqlite'));
  const transportFile = path.join(dir, 'transport.sqlite');
  const transport = new DatabaseSync(transportFile);
  transport.exec('CREATE TABLE observations(source_id TEXT PRIMARY KEY,payload TEXT,hash TEXT)');
  let now = Date.parse('2026-11-28T16:00:00+08:00');
  const store = new MemoryStore(path.join(dir, 'memory.sqlite'), path.join(dir, 'revocations.sqlite'), { now: () => now });
  const identity = new IdentityService(store.journal);
  let policyInvalidated = 0;
  const policy = new MemoryPolicy({ store, identity, crossTalk: { mode: 'off' }, onInvalidate: () => { policyInvalidated++; } });
  const growth = new GrowthJournal(store, { now: () => now });
  t.after(() => { store.close(); transport.close(); ledger.close(); rmSync(dir, { recursive: true, force: true }); });

  const boundary = new WechatMemoryBoundary({ ledger, policy, accountId: ACCOUNT, generation: EPOCH, transportFile });
  const registry = new ChatRegistry({
    ledger, accountId: ACCOUNT, generation: EPOCH,
    seeds: [{ chatId: GROUP_ID, chatType: 'group', displayName: '夜间小分队', groupMode: 'regular', replying: true, members: { [FRIEND_A]: '阿强', [FRIEND_B]: '阿珍' } }],
  });
  const groupGate = createGroupGate({ settings: { enabled: true, continuous: true, wakeJudge: { mode: 'rules' } } });
  const groupAdmission = groupCaptureAdmission({ ledger, now: () => now, maxAgeMs: 600_000, decide: () => null, peerFor: id => registry.get(id) });

  const insertObs = transport.prepare('INSERT INTO observations VALUES (?, ?, ?)');
  const addObs = (idx, senderId, text, offsetMs, extra = {}) => {
    const id = wxId(idx);
    insertObs.run(id, JSON.stringify({
      sourceId: id, accountId: ACCOUNT, generation: EPOCH, chatId: GROUP_ID, chatType: 'group',
      disposition: extra.isSelf ? 'self' : 'text', sourceType: '文本', senderId, sentAt: now + offsetMs,
      text, sourceCursor: JSON.stringify({ shard: 'msg', localId: idx }),
      ...(extra.isSelf ? { shard: 'msg', localId: idx } : {}),
    }), 'h' + idx);
    return id;
  };

  // 1) 开启之前就存在于群里的旧消息（#1..#3），首轮启用仅播撒游标，不回溯爆刷旧历史
  addObs(1, FRIEND_A, '上周的老梗聊过', -3600_000);
  addObs(2, FRIEND_B, '前天的旧消息', -1800_000);
  const seedId = addObs(3, FRIEND_A, '刚刚那条截止消息', -10_000);

  let mode = 'normal';
  let extractCalls = 0;
  const seenBatches = [];
  const observer = new GroupObserver({
    ledger, boundary, registry, accountId: ACCOUNT, generation: EPOCH,
    growth, memoryStore: store, memoryGroupEnabled: true,
    config: {
      summaryEnabled: false,
      memoryExtractEnabled: true,
      memoryExtractMinMessages: 8,
      memoryExtractIdleSec: 120,
      memoryExtractMinIntervalSec: 120,
      memoryExtractMaxDailyCalls: 4,
    },
    groupGate, groupAdmission,
    extractRunner: async req => {
      extractCalls++;
      seenBatches.push(req.userText);
      if (mode === 'normal') {
        return {
          ok: true,
          route: { provider: 'openrouter', model: 'qwen/qwen3-8b' },
          text: JSON.stringify({
            people: [
              // 合法第一条：阿强（序号 1）明确说了「我最喜欢喝乌龙茶」
              { speakerIndex: 1, kind: 'fact', topic: 'pref.drink', text: '阿强喜欢喝乌龙茶', quote: '我最喜欢喝乌龙茶' },
              // 幻觉：quote 不在该消息原话里 -> 拦截
              { speakerIndex: 2, kind: 'fact', topic: 'fake.quote', text: '阿珍喜欢爬山', quote: '并不存在的原话' },
              // 自说或越界序号 -> 拦截（序号 3 是羽羽自己）
              { speakerIndex: 3, kind: 'fact', topic: 'self.fake', text: '羽羽喜欢熬夜', quote: '我也觉得' },
            ],
            episode: { summary: '阿强和阿珍在群里讨论奶茶和乌龙茶口味', sourceIndices: [1, 2] },
          }),
        };
      }
      if (mode === 'empty') {
        return { ok: true, route: { provider: 'openrouter', model: 'qwen/qwen3-8b' }, text: '{"people":[],"episode":null}' };
      }
      if (mode === 'fail') {
        return { ok: false, error: 'timeout' };
      }
      if (mode === 'bad-json') {
        return { ok: true, text: '我不知道怎么输出 JSON' };
      }
      if (mode === 'secret-revoked') {
        return {
          ok: true,
          text: JSON.stringify({
            people: [{ speakerIndex: 1, kind: 'fact', topic: 'secret.pw', text: '密码是 1234', quote: '别告诉别人，我家密码是1234' }],
            episode: { summary: '群友在讨论密码', sourceIndices: [1] },
          }),
        };
      }
      return { ok: true, text: '{"people":[],"episode":null}' };
    },
    now: () => now,
  });

  // 首轮 tick：仅初始化游标在 seedId，不动老历史
  await observer.tick();
  assert.equal(extractCalls, 0);
  const seeded = ledger.db.prepare('SELECT upto_event_id FROM wechat_group_memory_cursors').get();
  assert.equal(seeded.upto_event_id, seedId);

  // 新增 8 条消息（恰好达 minMessages=8），第 3 条为有发送回执的自身回复
  now += 200_000;
  const e4 = addObs(4, FRIEND_A, '其实我最喜欢喝乌龙茶，越冰越好', -5000);
  addObs(5, FRIEND_B, '我一般喝四季春加奶盖', -4000);
  const e6 = addObs(6, ACCOUNT, '我也觉得无糖乌龙茶最解腻', -3000, { isSelf: true });
  ledger.receive([{
    version: 1, eventId: e4, accountId: ACCOUNT, generation: EPOCH,
    chatType: 'group', chatId: GROUP_ID, senderId: FRIEND_A,
    sourceCursor: JSON.stringify({ shard: 'msg', localId: 4 }),
    sentAt: now - 5000, kind: 'text', text: '其实我最喜欢喝乌龙茶，越冰越好',
  }], now);
  ledger.db.prepare(
    `INSERT INTO outbox(command_id,event_id,account_id,chat_id,session_id,turn_id,bubble,text,focus_policy,expires_at,status)
     VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
  ).run('cmd-self-6', e4, ACCOUNT, GROUP_ID, 'sess-obs-1', 'turn-6', 0, '我也觉得无糖乌龙茶最解腻', 'background-only', now + 60_000, 'confirmed');
  ledger.db.prepare(
    'INSERT INTO send_evidence(account_id,generation,message_id,command_id) VALUES(?,?,?,?)',
  ).run(ACCOUNT, EPOCH, e6, 'cmd-self-6');
  for (let i = 7; i <= 11; i++) addObs(i, FRIEND_A, `顺聊第${i}句`, -3000 + i * 100);

  const policyRevBefore = policyInvalidated;
  await observer.tick();
  assert.equal(extractCalls, 1);
  assert.equal(policyInvalidated, policyRevBefore, '后台旁听提炼不得触发全局 policy.invalidate');

  const gRows = store.db.prepare("SELECT * FROM growth_entries WHERE subject=? AND topic='pref.drink'").all(FRIEND_A);
  assert.equal(gRows.length, 1);
  assert.equal(gRows[0].text, '阿强喜欢喝乌龙茶');
  assert.equal(store.db.prepare("SELECT count(*) n FROM growth_entries WHERE topic IN ('fake.quote','self.fake')").get().n, 0);

  const epRows = store.db.prepare("SELECT * FROM facts WHERE type='episode' AND source_kind='group-observer-episode'").all();
  assert.equal(epRows.length, 1);
  assert.match(epRows[0].text, /^【群聊经历】/u);

  // 测试 user-rejection 防重燃：若用户点「记错人了」，后续后台提炼相同内容不再重建
  growth.admin('wrong-person', { id: gRows[0].id });
  const tryRejected = growth.observeFromBackground({
    accountId: ACCOUNT, chatType: 'group', chatId: GROUP_ID, senderId: FRIEND_A,
    eventId: e4, text: '其实我最喜欢喝乌龙茶，越冰越好', sentAt: now,
  }, { kind: 'fact', topic: 'pref.drink', text: '阿强喜欢喝乌龙茶', quote: '我最喜欢喝乌龙茶' });
  assert.equal(tryRejected.rejected, true);

  // 2) 空结果（纯水聊）：仍推进游标，不再重复喂那批消息
  now += 200_000;
  mode = 'empty';
  let waterLast = '';
  for (let i = 12; i <= 19; i++) waterLast = addObs(i, FRIEND_B, `哈哈水聊${i}`, -2000 + i * 50);
  await observer.tick();
  assert.equal(extractCalls, 2);
  assert.equal(ledger.db.prepare('SELECT upto_event_id FROM wechat_group_memory_cursors').get().upto_event_id, waterLast);

  // 3) 失败退避：第 1 次失败不推进游标，设 next_retry_at，退避期内不再烧调用
  now += 200_000;
  mode = 'fail';
  for (let i = 20; i <= 27; i++) addObs(i, FRIEND_A, `待重试消息${i}`, -2000 + i * 50);
  await observer.tick();
  assert.equal(extractCalls, 3);
  assert.equal(ledger.db.prepare('SELECT upto_event_id FROM wechat_group_memory_cursors').get().upto_event_id, waterLast);
  const job1 = ledger.db.prepare('SELECT status,attempts,next_retry_at FROM wechat_group_memory_jobs').get();
  assert.equal(job1.status, 'retry');
  assert.equal(job1.attempts, 1);

  now += 30_000; // 仍在 120s 退避内
  await observer.tick();
  assert.equal(extractCalls, 3, '退避期内不应再次调用模型');

  // 4) 第 4 次调用命中日上限（maxDailyCalls = 4）：超过第 4 次后当天不再触发
  now += 200_000;
  mode = 'bad-json';
  await observer.tick();
  assert.equal(extractCalls, 4);
  now += 300_000;
  await observer.tick();
  assert.equal(extractCalls, 4, '达到每日总上限后当日停跑');

  // 5) 跨天重置上限，测试秘密词与已撤回消息 fail-closed
  now += 86_400_000;
  mode = 'secret-revoked';
  const secId = addObs(30, FRIEND_A, '别告诉别人，我家密码是1234', -1000);
  addObs(31, FRIEND_B, '别告诉别人，我家密码是1234', -950);
  let lastSecBatchId = '';
  for (let i = 32; i <= 39; i++) lastSecBatchId = addObs(i, FRIEND_B, `后续水群${i}`, -900 + i * 10);
  const beforeSecCount = store.db.prepare("SELECT count(*) n FROM growth_entries WHERE topic='secret.pw'").get().n;
  const beforeSecEpCount = store.db.prepare("SELECT count(*) n FROM facts WHERE type='episode' AND source_kind='group-observer-episode'").get().n;
  // 把 cursor 推进到 secId 之前，直接检验该批（idx 30 已撤回被可读层剔除，idx 31 未撤回由宿主秘密词拦截）
  ledger.db.prepare('UPDATE wechat_group_memory_cursors SET upto_sent_at=?,upto_event_id=?,last_run_at=0').run(now - 2000, wxId(27));
  ledger.db.prepare('UPDATE wechat_group_memory_jobs SET next_retry_at=0,attempts=0').run();
  policy.revokeSource(secId, 'test');
  await observer.tick();
  assert.equal(store.db.prepare("SELECT count(*) n FROM growth_entries WHERE topic='secret.pw'").get().n, beforeSecCount);
  assert.equal(store.db.prepare("SELECT count(*) n FROM facts WHERE type='episode' AND source_kind='group-observer-episode'").get().n, beforeSecEpCount);
  assert.equal(observer.stats().metrics.dailyCallsToday, 1);

  // 6) 连续失败 3 次（含第 3 次退避耗尽）应跳过毒丸批次并推进游标，防止永久卡死
  now += 200_000;
  mode = 'fail';
  let poisonLastId = '';
  for (let i = 40; i <= 47; i++) poisonLastId = addObs(i, FRIEND_A, `毒丸消息${i}`, -900 + i * 10);
  assert.equal(ledger.db.prepare('SELECT upto_event_id FROM wechat_group_memory_cursors').get().upto_event_id, lastSecBatchId);
  await observer.tick(); // attempt 1 -> backoff 120s
  now += 130_000;
  await observer.tick(); // attempt 2 -> backoff 240s
  now += 250_000;
  await observer.tick(); // attempt 3 -> skip poisoned slice & advance cursor
  assert.equal(ledger.db.prepare('SELECT upto_event_id FROM wechat_group_memory_cursors').get().upto_event_id, poisonLastId);
  assert.equal(observer.stats().metrics.dailyCallsToday, 4);
});

test('3.3.5 wakeJudge 调松、活跃小群放行、空判不烧光小时额度，及故障概率兜底与 3 次连错熔断', async t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'yuyu-obs335-'));
  const ledger = new Ledger(path.join(dir, 'host.sqlite'));
  const transportFile = path.join(dir, 'transport.sqlite');
  const transport = new DatabaseSync(transportFile);
  transport.exec('CREATE TABLE observations(source_id TEXT PRIMARY KEY,payload TEXT,hash TEXT)');
  t.after(() => { transport.close(); ledger.close(); rmSync(dir, { recursive: true, force: true }); });

  const policy = {
    revision: 'policy-1:1',
    resolveWechat: ev => ev,
    authorizeSameConversationSource: () => true,
    sourceIsRevoked: () => false,
  };
  const boundary = new WechatMemoryBoundary({ ledger, policy, accountId: ACCOUNT, generation: EPOCH, transportFile });
  const registry = new ChatRegistry({
    ledger, accountId: ACCOUNT, generation: EPOCH,
    seeds: [{ chatId: GROUP_ID, chatType: 'group', displayName: '快乐老家', groupMode: 'regular', replying: true, members: { [FRIEND_A]: '小明', [FRIEND_B]: '小红' } }],
  });

  let now = Date.parse('2026-11-28T20:00:00+08:00');
  let dice = 0.05;
  const groupGate = createGroupGate({
    now: () => now,
    random: () => dice,
    groupPolicy: { enabled: true, smallGroupMaxMembers: 22, activeMessagesPer10Min: 4 },
    settings: {
      enabled: true, continuous: true, freeChatChance: 0.2, cooldownSec: 0, coldReplyPer10Min: 10,
      maxRepliesPerMinute: 10, maxRepliesPerTenMinutes: 20, maxRepliesPerHour: 40,
      wakeJudge: { mode: 'rules+model', provider: 'p', model: 'm', burstSettleSec: 4, burstTriggerCount: 3, minChars: 2, minIntervalSec: 1, maxPerHourPerChat: 3 },
    },
  });
  const groupAdmission = groupCaptureAdmission({
    ledger, now: () => now, maxAgeMs: 600_000, decide: () => null, peerFor: id => registry.get(id),
  });

  // 1) 活跃小群即使 10 分钟消息达到 activeMessagesPer10Min（tier='large'），canRunTopicJudge 仍允许问小模型，但盲抽兜底应被大群策略拦截
  for (let i = 1; i <= 5; i++) {
    groupGate.noteActivity(GROUP_ID, { eventId: wxId(1000 + i), sentAt: now });
  }
  assert.equal(groupGate.canRunTopicJudge(GROUP_ID, { memberCount: 3, nowMs: now }).allow, true);
  assert.equal(groupGate.canRunTopicJudge(GROUP_ID, { memberCount: 3, nowMs: now }).tier, 'large');
  assert.equal(groupGate.shouldSuppressFreeChat(GROUP_ID, { memberCount: 3, nowMs: now }), true);

  // 超过 10 分钟活跃窗口恢复成 small 群后测试空判、提示词与故障熔断
  now += 610_000;
  assert.equal(groupGate.shouldSuppressFreeChat(GROUP_ID, { memberCount: 3, nowMs: now }), false);

  const insertObs = transport.prepare('INSERT INTO observations VALUES (?, ?, ?)');
  const addObs = (idx, senderId, text, sentAtMs) => {
    const id = wxId(idx);
    insertObs.run(id, JSON.stringify({
      sourceId: id, accountId: ACCOUNT, generation: EPOCH, chatId: GROUP_ID, chatType: 'group',
      disposition: 'text', sourceType: '文本', senderId, sentAt: sentAtMs,
      text, sourceCursor: JSON.stringify({ shard: 'msg', localId: idx }),
    }), 'h' + idx);
    return id;
  };

  let judgeMode = 'refuse';
  let capturedSystem = '';
  let judgeCalls = 0;
  const wakeJudge = createWakeJudge({
    llmRunner: async req => {
      judgeCalls++;
      capturedSystem = req.system;
      if (judgeMode === 'refuse') return { ok: true, text: '{"wake":false,"reason":"点对点私聊"}', ms: 10 };
      if (judgeMode === 'fail') return { ok: false, error: 'network', ms: 10 };
      if (judgeMode === 'unclear') return { ok: true, text: '模型抽风没按JSON输出', ms: 10 };
      return { ok: true, text: '{"wake":true,"pick":1,"reason":"顺口接梗"}', ms: 10 };
    },
  });

  const observer = new GroupObserver({
    ledger, boundary, registry, accountId: ACCOUNT, generation: EPOCH,
    maxAgeMs: 600_000,
    config: { summaryEnabled: false },
    groupGate, groupAdmission, wakeJudge,
    now: () => now,
    random: () => dice,
  });

  // 2) 连续 4 次正常拒接（model-wake-refused）：检验提示词、概率兜底和 maxPerHourPerChat=2 的计数
  for (let round = 1; round <= 4; round++) {
    addObs(10 + round, FRIEND_A, `今天晚饭吃啥呀${round}`, now - 5000);
    await observer.tick();
    now += 2000;
  }
  assert.equal(judgeCalls, 4, '空判 model-wake-refused 不得把 maxPerHourPerChat=2 耗尽');
  assert.match(capturedSystem, /明确向群友开放的问句或话题/);
  assert.doesNotMatch(capturedSystem, /拿不准一律选 false/);
  assert.equal(observer.stats().metrics.judgeFallbackWakes, 0, '正常拒接绝不触发概率兜底');
  assert.equal(ledger.db.prepare('SELECT count(*) n FROM inbox').get().n, 0);

  // 3) 整波出错（第 1 次 fail + 第 2 次 unclear），每次只按整波掷一次骰子，未中不发，命中后以 free-chat 入队且跳过第三人称模糊句
  judgeMode = 'fail';
  dice = 0.99; // 大于 freeChatChance=0.2，应不中
  const thirdPartyId = addObs(21, FRIEND_A, '他刚才说那个东西真的好离谱', now - 5000);
  const publicId = addObs(22, FRIEND_B, '周末终于能睡个懒觉了', now - 4500);
  await observer.tick();
  assert.equal(judgeCalls, 5);
  assert.equal(observer.judgeFailureStreak, 1);
  assert.equal(ledger.db.prepare('SELECT count(*) n FROM inbox').get().n, 0);

  now += 2000;
  judgeMode = 'unclear';
  dice = 0.05; // 命中 0.2 兜底，但只选不含第三人称模糊指代的 publicId2
  const publicId2 = addObs(23, FRIEND_B, '今晚想吃火锅还是烧烤啊', now - 5000);
  addObs(24, FRIEND_A, '他昨天还说不去来着', now - 4500);
  await observer.tick();
  assert.equal(judgeCalls, 6);
  assert.equal(observer.judgeFailureStreak, 2);
  assert.equal(observer.stats().metrics.judgeFallbackWakes, 1);
  assert.equal(ledger.db.prepare('SELECT reason FROM group_capture_grants WHERE event_id=?').get(publicId2).reason, 'free-chat');
  assert.equal(ledger.db.prepare('SELECT state FROM inbox WHERE event_id=?').get(publicId2).state, 'received');
  assert.equal(ledger.db.prepare('SELECT 1 FROM inbox WHERE event_id=?').get(thirdPartyId), undefined);

  // 清掉 inbox/grant 与 engaged 窗口以继续测第 3 次连错开熔断
  ledger.db.exec('DELETE FROM inbox; DELETE FROM group_capture_grants;');
  now += 10 * 60_000; // 超过互动窗口

  // 4) 第 3 次连错触发 5 分钟熔断：熔断期间不调模型直接走概率兜底；5 分钟后半开探针成功则复位熔断
  judgeMode = 'fail';
  dice = 0.99;
  addObs(25, FRIEND_A, '又到周五了真开心', now - 5000);
  await observer.tick();
  assert.equal(judgeCalls, 7);
  assert.equal(observer.judgeFailureStreak, 3);
  assert.ok(observer.judgeCircuitOpenUntil > now);

  now += 2000;
  dice = 0.05;
  const duringCircuitId = addObs(26, FRIEND_B, '晚上一起打游戏不', now - 5000);
  await observer.tick();
  assert.equal(judgeCalls, 7, '5 分钟熔断期内不得继续调用小模型');
  assert.equal(observer.stats().metrics.judgeCircuitSkips, 1);
  assert.equal(observer.stats().metrics.judgeFallbackWakes, 2);
  assert.equal(ledger.db.prepare('SELECT reason FROM group_capture_grants WHERE event_id=?').get(duringCircuitId).reason, 'free-chat');

  // 推进过 5 分钟熔断期 + engaged 窗口，探测恢复（此处用 wake=true 成功触发 topicWakeTimes=1）
  ledger.db.exec('DELETE FROM inbox; DELETE FROM group_capture_grants;');
  now += 9 * 60_000;
  judgeMode = 'accept';
  const recoveredId = addObs(27, FRIEND_A, '新出的动画大家看了吗', now - 5000);
  await observer.tick();
  assert.equal(judgeCalls, 8, '过熔断冷却期后应试探恢复小模型调用');
  assert.equal(observer.judgeFailureStreak, 0);
  assert.equal(observer.judgeCircuitOpenUntil, 0);
  assert.equal(ledger.db.prepare('SELECT reason FROM group_capture_grants WHERE event_id=?').get(recoveredId).reason, 'model-wake');

  // 此时 1 小时内已有 3 次真实唤醒（fallback 2 次 + model-wake 1 次），继续唤醒应受 maxPerHourPerChat=3 限频拦截
  ledger.db.exec('DELETE FROM inbox; DELETE FROM group_capture_grants;');
  now += 9 * 60_000;
  assert.equal(groupGate.canRunTopicJudge(GROUP_ID, { memberCount: 3, nowMs: now }).reason, 'model-wake-throttled');
});

test('自主选择按被选中消息计龄，限频只越过过期前缀，模型与随机兜底返回时重检', async t => {
  for (const mode of ['model', 'fallback', 'off', 'cooldown', 'cancel']) {
    const ledger = new Ledger(':memory:');
    t.after(() => ledger.close());
    let now = 1_000_000;
    const peer = { chatId: GROUP_ID, chatType: 'group', groupMode: 'regular', replying: true };
    const gate = createGroupGate({ now: () => now, settings: { enabled: true, continuous: true, freeChatChance: 1,
      wakeJudge: { mode: 'rules+model', minIntervalSec: 1, maxAutonomousAgeSec: mode === 'off' ? 0 : 45 } } });
    const rows = [mode === 'cooldown' || mode === 'off' ? 51_000 : 44_500, 5_000].map((age, i) => ({
      eventId: wxId(i+1), senderId: i ? FRIEND_B : FRIEND_A, sourceCursor: String(i+1), sentAt: now-age,
      text: i ? '周末打算去哪里' : '好想吃一碗面啊',
    }));
    if (mode === 'fallback') rows.pop();
    if (mode === 'cancel') rows.forEach(row => { row.text = '算了不用了'; });
    const calls = [];
    const observer = new GroupObserver({ ledger, accountId: ACCOUNT, generation: EPOCH, now: () => now, random: () => 0,
      groupGate: gate, registry: { list: () => [peer] }, config: { summaryEnabled: false },
      boundary: { recentGroupMessages: () => rows.toReversed(), canRead: () => true },
      groupAdmission: groupCaptureAdmission({ ledger, now: () => now, maxAgeMs: 180000, decide: () => null, peerFor: () => peer }),
      wakeJudge: { judgeTopic: async ({ burst }) => {
        calls.push(burst.map(item => item.eventId));
        now += 1000;
        return mode === 'fallback' ? { wake: false, reason: 'model-wake-failed' } : { wake: true, pick: 1 };
      } },
    });
    if (mode === 'cooldown') {
      gate.noteTopicJudgeCall(GROUP_ID, 'prior', now);
      await observer.tick();
      assert.equal(observer.judgeCursors.get(GROUP_ID).eventId, rows[0].eventId);
      assert.equal(observer.stats().metrics.lastJudgeBlock, 'model-wake-throttled');
      now += 1100;
    }
    await observer.tick();
    assert.equal(calls.length, mode === 'cancel' ? 0 : 1);
    const found = ledger.db.prepare('SELECT event_id FROM inbox').get();
    assert.equal(found?.event_id, mode === 'off' ? wxId(1) : mode === 'cooldown' ? wxId(2) : undefined, mode);
    if (mode === 'model' || mode === 'fallback') assert.match(observer.stats().metrics.lastJudgeBlock, /expired/);
  }
});

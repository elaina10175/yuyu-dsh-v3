import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import * as zlib from 'node:zlib';
import { Ledger } from '../src/delivery/ledger.js';
import { streamDshText } from '../src/host/dsh-models.js';
import { apply } from '../src/host/index.js';
import { backfillYuyuSessions, captureStreamUsage, createTokenUsageStore, normalizeTokenUsage, recordChatTokenUsage, readSurfcoreBiliUsage } from '../src/host/token-usage.js';

const DAY = 86_400_000;
const now = Date.parse('2026-11-28T16:30:00Z');
const usage = { inputTokens: 20, cacheReadTokens: 10, cacheWriteTokens: 5, outputTokens: 7, totalTokens: 42 };

async function tempDir(t) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'yuyu-token-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

test('normalizes DSH and provider usage, including underreported and total-only usage', () => {
  assert.deepEqual(normalizeTokenUsage(usage), usage);
  assert.deepEqual(normalizeTokenUsage({
    prompt_tokens: '20', prompt_cache_hit_tokens: 10, cacheCreationInputTokens: 5, completion_tokens: 7, total_tokens: 33,
  }), { ...usage, inputTokens: 5, totalTokens: 33 });
  assert.deepEqual(normalizeTokenUsage({ promptTokens: 20, cachedInputTokens: 10, completionTokens: 7, totalTokens: 50 }),
    { ...usage, inputTokens: 10, cacheWriteTokens: 0, totalTokens: 50 });
  assert.deepEqual(normalizeTokenUsage({ ...usage, inputTokens: 35 }), usage);
  assert.deepEqual(normalizeTokenUsage({ inputTokens: 784, cacheReadTokens: 4096, outputTokens: 110, totalTokens: 4990 }),
    { inputTokens: 784, cacheReadTokens: 4096, cacheWriteTokens: 0, outputTokens: 110, totalTokens: 4990 });
  assert.deepEqual(normalizeTokenUsage({ total_tokens: 4, outputTokens: -1 }),
    { inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, totalTokens: 4 });
  for (const invalid of [null, {}, { totalTokens: -1 }, { inputTokens: true }, { inputTokens: Infinity }]) {
    assert.equal(normalizeTokenUsage(invalid), null);
  }
});

test('DeepSeek prompt totals include cache hits, with or without an explicit miss count', t => {
  const ledger = new Ledger(':memory:');
  t.after(() => ledger.close());
  const store = createTokenUsageStore(ledger.db, { now: () => now });
  const raw = { prompt_tokens: 10000, prompt_cache_hit_tokens: 9000, completion_tokens: 200, total_tokens: 10200 };
  const expected = { inputTokens: 1000, cacheReadTokens: 9000, cacheWriteTokens: 0, outputTokens: 200, totalTokens: 10200 };
  for (const sample of [raw, { ...raw, prompt_cache_miss_tokens: 1000 }]) {
    assert.deepEqual(normalizeTokenUsage(sample), expected);
    store.record({ bucket: 'chat', usage: sample });
  }
  assert.equal(normalizeTokenUsage({ ...raw, prompt_cache_miss_tokens: 0 }).inputTokens, 0);
  const { today } = store.summary();
  assert.equal(today.cacheHitRate, 90);
  assert.equal(today.totalTokens, 20400);
});

test('migrates host.sqlite, deduplicates across restarts and prunes old seen rows', async t => {
  const file = path.join(await tempDir(t), 'host.sqlite');
  const first = new Ledger(file);
  const entry = { bucket: 'chat', provider: 'p', model: 'm', usage, sessionId: 's1', seq: 1, at: now };
  try {
    assert.equal(first.db.prepare("SELECT 1 FROM sqlite_master WHERE name='token_usage_daily'").get(), undefined);
    assert.deepEqual(createTokenUsageStore(first.db, { now: () => now }).record(entry), { recorded: true, duplicate: false });
  } finally { first.close(); }

  const second = new Ledger(file);
  try {
    let time = now;
    const store = createTokenUsageStore(second.db, { now: () => time });
    assert.deepEqual(store.record({ ...entry, model: 'different' }), { recorded: false, duplicate: true });
    assert.equal(store.record({ ...entry, sessionId: 's2' }).recorded, true);
    assert.equal(store.summary({ surfcoreDir: path.dirname(file) }).today.totalTokens, 84);
    time += 15 * DAY;
    store.record({ bucket: 'background', usage });
    assert.equal(second.db.prepare('SELECT count(*) AS count FROM token_usage_seen').get().count, 0);
    assert.equal(second.db.prepare("SELECT calls FROM token_usage_daily WHERE bucket='chat'").get().calls, 2);
  } finally { second.close(); }
});

test('seven Beijing calendar days include zero days and a weighted cache rate', async t => {
  const directory = await tempDir(t);
  const ledger = new Ledger(':memory:');
  t.after(() => ledger.close());
  const store = createTokenUsageStore(ledger.db);
  store.record({ bucket: 'chat', usage, at: now });
  store.record({ bucket: 'background', usage: { outputTokens: 7 }, at: now });
  store.record({ bucket: 'chat', usage: { totalTokens: 7 }, at: Date.parse('2026-11-28T15:59:59Z') });
  store.record({ bucket: 'background', usage: { inputTokens: 7 }, at: now - 6 * DAY });
  store.record({ bucket: 'chat', usage, at: now - 7 * DAY });
  const result = store.summary({ now, surfcoreDir: directory });
  assert.equal(result.todayDay, '2026-11-29');
  assert.deepEqual(result.today, {
    ...usage, outputTokens: 14, totalTokens: 49, calls: 2, cacheHitRate: 28.6,
    chat: { inputTokens: 20, cacheReadTokens: 10, outputTokens: 7, totalTokens: 42, calls: 1 },
    background: { inputTokens: 0, cacheReadTokens: 0, outputTokens: 7, totalTokens: 7, calls: 1 },
  });
  const { series, ...totals } = result.last7Days;
  assert.deepEqual(totals, { totalTokens: 63, inputTokens: 27, cacheReadTokens: 10, outputTokens: 14, calls: 4, avgPerDay: 9 });
  assert.deepEqual(series.map(item => [item.day, item.chatTokens, item.backgroundTokens]), [
    ['2026-11-23', 0, 7], ['2026-11-24', 0, 0], ['2026-11-25', 0, 0], ['2026-11-26', 0, 0],
    ['2026-11-27', 0, 0], ['2026-11-28', 7, 0], ['2026-11-29', 42, 7],
  ]);
  assert.equal(store.summary({ now: now + DAY, surfcoreDir: directory }).today.cacheHitRate, null);
});

test('B站用量只读，日文件缺失、跨日或损坏时可读取同日状态', async t => {
  const directory = await tempDir(t);
  const opts = { surfcoreDir: directory, todayDay: '2026-11-29' };
  const daily = path.join(directory, 'token-usage-daily.json');
  const state = path.join(directory, 'token-usage-state.json');
  const empty = { available: false, day: opts.todayDay, tokens: 0, cost: 0 };
  assert.deepEqual(readSurfcoreBiliUsage(opts), empty);
  await writeFile(daily, '{"day":"2026-11-28","bili":{"tokens":99}}');
  await writeFile(state, '{broken');
  assert.deepEqual(readSurfcoreBiliUsage(opts), empty);
  const saved = '{"day":"2026-11-29","categories":{"bili":{"tokens":1200,"cost":0.021}}}';
  await writeFile(state, saved);
  assert.deepEqual(readSurfcoreBiliUsage(opts), { available: true, day: opts.todayDay, tokens: 1200, cost: 0.021 });
  assert.equal(await readFile(state, 'utf8'), saved);
  await writeFile(daily, '{"day":"2026-11-29","bili":{"tokens":1300,"cost":0.03}}');
  assert.equal(readSurfcoreBiliUsage(opts).tokens, 1300);
});

test('zstd 会话按真实时间和归属回填，实时事件与历史记录共用去重键', async t => {
  if (typeof zlib.zstdCompressSync !== 'function') return t.skip('Node zstd unavailable');
  const directory = await tempDir(t);
  const ledger = new Ledger(':memory:');
  t.after(() => ledger.close());
  const store = createTokenUsageStore(ledger.db, { now: () => now });
  const provider = 'route-provider', model = 'route-model';
  const at = Date.parse('2026-11-28T15:55:00Z');
  const assistant = (seq, time = at) => ({ type: 'assistant/message', time, seq, data: { usage } });
  const pack = async (id, events, raw = false) => {
    const sub = path.join(directory, 'workspace', id);
    await mkdir(sub, { recursive: true });
    await writeFile(path.join(sub, 'session.v4.jsonl.zstd'), raw ? 'broken' :
      zlib.zstdCompressSync(Buffer.from(events.map(event => JSON.stringify(event)).join('\n'))));
  };
  const header = { type: 'request/header', data: { header: { config: { provider, model } } } };
  await pack('trial', [{ id: 'trial', agentPreset: 'yuyu-v3' }, header, assistant(1), assistant(2), assistant(3, now - 8 * DAY), assistant(4, now + DAY)]);
  await pack('unrelated', [{ id: 'unrelated', agentPreset: 'other' }, assistant(1)]);
  ledger.db.prepare('INSERT INTO conversation_bindings VALUES (?,?,?,?,?,?,?)').run('key', 'account', 'epoch', 'group', 'chat', 'workspace', 'bound');
  await pack('bound', [{ id: 'bound', agentPreset: 'other' }, header, assistant(1)]);
  await pack('unbound-group', [{ id: 'unbound-group', agentPreset: 'yuyu-v3-group' }, header, assistant(1)]);
  await pack('unbound-group-test', [{ id: 'unbound-group-test', agentPreset: 'yuyu-v3-group-test' }, header, assistant(1)]);
  await pack('work', [{ id: 'work', agentPreset: 'yuyu-work' }, header, assistant(1), assistant(2)]);
  await pack('bad', [], true);
  store.record({ bucket: 'chat', sessionId: 'trial', seq: 1, usage, provider, model, at });
  recordChatTokenUsage({}, store, { id: 'work', header: { agentPreset: 'yuyu-work' }, requestHeader: () => ({config:{provider,model}}) }, assistant(1));
  let paused = true;
  const { promise: waiting, resolve: reachedPause } = Promise.withResolvers();
  const backfill = backfillYuyuSessions({ store, sessionsDir: directory, now, isPaused() {
    reachedPause();
    return paused;
  } });
  await waiting;
  assert.equal(ledger.db.prepare('SELECT sum(calls) AS calls FROM token_usage_daily').get().calls, 2);
  paused = false;
  await backfill;
  await backfillYuyuSessions({ store, sessionsDir: directory, now });
  assert.deepEqual({ ...ledger.db.prepare("SELECT day, provider, model, calls, total_tokens FROM token_usage_daily WHERE bucket='chat'").get() },
    { day: '2026-11-28', provider, model, calls: 5, total_tokens: 210 });
  assert.deepEqual({ ...ledger.db.prepare("SELECT day,calls,total_tokens FROM token_usage_daily WHERE bucket='background'").get() },
    { day: '2026-11-28', calls: 2, total_tokens: 84 });
  assert.equal(store.hasBinding('unbound-group'), false);
  assert.deepEqual(ledger.db.prepare("SELECT session_id FROM token_usage_seen WHERE session_id LIKE 'unbound-%' ORDER BY session_id")
    .all().map(row => row.session_id), ['unbound-group', 'unbound-group-test']);
});

test('stream usage merges cumulative fields and updates partial finish, reporting once per request', async () => {
  const finish = { outputTokens: 11 };
  const reported = [];
  const llm = { async *stream({ model }) {
    yield { type: 'text-delta', text: 'ok', usage };
    yield { type: 'finish', reason: { kind: 'stop' }, usage: model === 'm' ? finish : {} };
  } };
  const yuyu = { recordTokenUsage: data => reported.push(data) };
  const ctx = { get: name => name === 'yuyu' ? yuyu : llm };
  assert.deepEqual((await streamDshText(ctx, { provider: 'p', model: 'm' })).usage, { ...usage, ...finish });
  assert.deepEqual((await streamDshText({ get: name => name === 'yuyu' ? undefined : llm, yuyu },
    { provider: 'p', model: 'm2' })).usage, usage);
  assert.deepEqual(reported, [
    { bucket: 'background', provider: 'p', model: 'm', usage: { ...usage, ...finish } },
    { bucket: 'background', provider: 'p', model: 'm2', usage },
  ]);
  const meter = captureStreamUsage({ yuyu }, { provider: 'p', model: 'zero' });
  meter.observe({ usage });
  meter.observe({ type: 'finish', usage: { completion_tokens: 0, prompt_cache_hit_tokens: 0 } });
  meter.record();
  meter.record();
  assert.equal(reported.length, 3);
  assert.deepEqual(normalizeTokenUsage(reported.at(-1).usage), {
    inputTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 5, outputTokens: 0, totalTokens: 42,
  });
});

test('宿主在微信运行时关闭时仍采集羽羽会话与后台用量并返回面板汇总', async t => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'yuyu-token-host-'));
  const effects = [];
  t.after(async () => {
    for (const stop of effects.reverse()) await stop();
    await rm(home, { recursive: true, force: true });
  });
  const listeners = [];
  let facade;
  await apply({
    dshHomePath: (...segments) => path.join(home, ...segments),
    workspaceRegistry: { create: async directory => ({ id: 'w', path: directory }) },
    effect: fn => effects.push(fn()),
    provide: (name, service) => { if (name === 'yuyu') facade = service; },
    on: (name, callback) => { if (name === 'session/event') listeners.push(callback); },
    get: () => null,
  });
  const event = { type: 'assistant/message', data: { usage }, time: Date.now(), seq: 2 };
  for (const listener of listeners) {
    listener({ id: 'general', header: { agentPreset: 'other' } }, event);
    listener({ id: 'yuyu', header: { agentPreset: 'yuyu-v3-test' } }, event);
    listener({ id: 'yuyu', header: { agentPreset: 'yuyu-v3-test' } }, event);
  }
  facade.recordTokenUsage({ bucket: 'background', usage });
  const { today } = facade.managementSnapshot().tokenUsage;
  assert.equal(today.calls, 2);
  assert.equal(today.chat.totalTokens, 42);
  assert.equal(today.background.totalTokens, 42);
});

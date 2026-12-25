import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { apply as applyAgent } from '../src/agent/index.js';
import { COMPRESSION_TOOLS } from '../src/agent/compression.js';
import { registerWebSearch, WEB_SEARCH_NOTICE } from '../src/agent/web-search.js';
import { DEFAULT_WEB_SEARCH, normalizeWebSearchConfig } from '../src/host/config-schema.js';
import { apply as applyHost } from '../src/host/index.js';

const MCP_SEARCH = 'mcp__web-search-safe__web_search';
const user = rpcId => ({ source: { kind: 'user', rpcId }, content: 'fixture' });

function fixture({ groupConversation, yuyu, apply = registerWebSearch } = {}) {
  const tools = new Map();
  const hooks = new Map();
  const sections = new Map();
  const masks = new Set();
  const stats = [];
  let guard;
  const config = { ...DEFAULT_WEB_SEARCH };
  const ctx = {
    yuyu: yuyu ?? {
      webSearchConfig: () => config,
      sessionKind: id => id === 'fixture-group' ? 'group' : 'private',
      recordWebSearchStats: delta => stats.push(delta),
      describeSession: () => '',
    },
    on(name, fn) {
      const listeners = hooks.get(name) ?? new Set();
      listeners.add(fn);
      hooks.set(name, listeners);
      return () => listeners.delete(fn);
    },
    effect() {},
    systemPrompt: { section: entry => sections.set(entry.name, entry), context() {} },
    tools: {
      register(tool) { tools.set(tool.name, tool); return () => tools.delete(tool.name); },
      get: name => tools.get(name),
      schemas: () => [...tools.values()].filter(tool => [...masks].every(mask => mask.allow?.includes(tool.name) ?? !mask.deny.includes(tool.name))),
      restrict(mask) { masks.add(mask); return () => masks.delete(mask); },
      guard(fn) { guard = fn; },
    },
  };
  apply(ctx, { groupConversation });
  return {
    ctx, config, stats, sections,
    step: async (id, messages) => {
      for (const step of hooks.get('agent/pre-step') ?? []) await step({ agent: { id }, messages }, () => undefined);
    },
    call: (query, id = 'fixture-private', signal) => tools.get('yuyu_web_search').execute({ query }, { agent: { id }, signal }),
    mcp: execute => tools.set(MCP_SEARCH, { name: MCP_SEARCH, execute }),
    change: () => { for (const fn of hooks.get('tools/change') ?? []) fn(); },
    guard: (name, id) => guard({ name, agent: { id } }),
  };
}

test('webSearch validates strict keys, booleans and integer boundaries', () => {
  assert.deepEqual(normalizeWebSearchConfig(), DEFAULT_WEB_SEARCH);
  assert.equal(Object.isFrozen(DEFAULT_WEB_SEARCH), true);
  for (const invalid of [null, [], 'on', { unknown: true }, { enabled: 0 }, { allowPrivate: 'false' }, { allowGroup: null }]) {
    assert.throws(() => normalizeWebSearchConfig(invalid), /webSearch/u);
  }
  for (const [key, min, max] of [['maxCallsPerTurn', 1, 2], ['maxResultChars', 400, 4000], ['timeoutMs', 3000, 30000]]) {
    for (const invalid of [min - 1, max + 1, min + 0.25, String(min)]) assert.throws(() => normalizeWebSearchConfig({ [key]: invalid }), new RegExp(key));
    for (const valid of [min, max]) assert.equal(normalizeWebSearchConfig({ [key]: valid })[key], valid);
  }
});

test('the outer tool guard denies inherited and internal tools during proactive turns only', () => {
  const f = fixture({ apply(ctx) {
    ctx.yuyu.isProactiveTurn = id => id === 'fixture-proactive';
    applyAgent(ctx);
  } });
  for (const name of ['yuyu_web_search', 'yuyu_read_link', 'yuyu_bili_read', 'memory_search', 'growth_search',
    'yuyu_private_send', 'yuyu_group_send', 'decompress', 'synthetic_inherited_tool']) {
    assert.match(f.guard(name, 'fixture-proactive'), /主动触发.*禁止调用工具.*\[SKIP\]/u);
  }
  assert.equal(f.guard('yuyu_web_search', 'fixture-reactive'), undefined);
  assert.match(f.guard('synthetic_inherited_tool', 'fixture-reactive'), /工具/u);
});

test('agent isolates inherited and late MCP tools in both schemas and execution', async () => {
  const fetch = 'mcp__web-search-safe__web_fetch';
  const late = 'mcp__snowluma__fixture';
  const execution = { execute: () => ({ text: 'public fixture' }) };
  const f = fixture({ apply(ctx) {
    for (const name of [MCP_SEARCH, fetch, 'run_code', ...COMPRESSION_TOOLS]) ctx.tools.register({ name, ...execution });
    applyAgent(ctx, { compressionOwner: 'billion-context' });
  } });
  assert.deepEqual(f.ctx.tools.schemas().map(tool => tool.name).sort(), [...COMPRESSION_TOOLS, 'yuyu_read_link', 'yuyu_web_search'].sort());
  f.ctx.tools.register({ name: late, ...execution });
  f.change();
  f.change();
  assert.deepEqual(f.ctx.tools.schemas().map(tool => tool.name).sort(), [...COMPRESSION_TOOLS, 'yuyu_read_link', 'yuyu_web_search'].sort());
  for (const name of [MCP_SEARCH, fetch, late, 'run_code']) assert.match(f.guard(name), /工具/u);
  assert.equal(f.guard('yuyu_web_search'), undefined);
  assert.equal((await f.call('fixture query')).ok, true);
});

test('search budget persists through tool steps, missing pre-step history and concurrent calls, then resets on a new user turn', async () => {
  const f = fixture();
  let complete;
  f.mcp(() => new Promise(resolve => { complete = resolve; }));
  const first = user('fixture-turn-a');
  await f.step('fixture-private', [first]);
  const pending = f.call('fixture query');
  assert.equal((await f.call('fixture second')).limited, true);
  complete({ text: 'fixture result' });
  assert.equal((await pending).ok, true);
  f.mcp(() => 'short fixture');
  await f.step('fixture-private', [{ ...first }, { source: { kind: 'tool' } }]);
  assert.equal((await f.call('fixture third')).limited, true);
  await f.step('fixture-private', []);
  assert.equal((await f.call('fixture fourth')).limited, true);
  assert.equal((await f.call('other session', 'fixture-group')).ok, true);
  await f.step('fixture-private', [user('fixture-turn-b')]);
  assert.equal((await f.call('new turn')).ok, true);
  assert.equal(f.stats.filter(x => x.calls).length, 3);
  assert.equal(f.stats.filter(x => x.blocked).length, 3);
});

test('live scope switches affect tools and prompt, and sanitation precedes consuming a call', async () => {
  const f = fixture();
  const prompt = f.sections.get('yuyu:web-search');
  assert.equal(prompt.order, 10310);
  assert.equal(prompt.interpolate, false);
  f.config.allowGroup = false;
  assert.equal((await f.call('fixture', 'fixture-group')).blocked, true);
  assert.equal(prompt.text({ agent: { id: 'fixture-group' } }), '');
  assert.match(prompt.text({ agent: { id: 'fixture-private' } }), /简短口语/u);
  f.config.allowPrivate = false;
  assert.equal((await f.call('fixture')).blocked, true);
  f.config.allowPrivate = true;
  const queries = [];
  f.mcp(({ query }) => { queries.push(query); return 'fixture result'; });
  assert.deepEqual(await f.call('[CQ:fixture]\u0000  '), { ok: false, error: '搜索词不能为空' });
  assert.equal((await f.call(` alpha[ CQ ] [CQ:test,key=example] \u0000\t beta ${'z'.repeat(110)}`)).ok, true);
  assert.equal(queries[0], `alpha[ CQ ] beta ${'z'.repeat(83)}`);
  assert.equal(queries[0].length, 100);
  f.config.enabled = false;
  assert.equal(prompt.text(), '');
  const groupPreset = fixture({ groupConversation: true });
  groupPreset.config.allowGroup = false;
  assert.equal((await groupPreset.call('fixture')).blocked, true);
});

test('sanitized MCP summary is framed and strictly capped, with dedicated fallback and combined cancellation', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture();
  f.config.maxResultChars = 400;
  f.config.timeoutMs = 3000;
  assert.match((await f.call('fixture')).error, /暂不可用/u);
  assert.equal(f.stats.at(-1).failed, 1);
  await f.step('fixture-private', [user('fixture-timeout')]);
  let receivedSignal;
  f.mcp((_args, { signal }) => { receivedSignal = signal; return new Promise(() => {}); });
  const timed = f.call('fixture');
  await Promise.resolve();
  t.mock.timers.tick(3000);
  assert.match((await timed).error, /超时/u);
  assert.equal(receivedSignal.aborted, true);
  assert.match(f.stats.at(-1).lastError, /超时/u);
  await f.step('fixture-private', [user('fixture-abort')]);
  const parent = new AbortController();
  const cancelled = f.call('fixture', 'fixture-private', parent.signal);
  await Promise.resolve();
  parent.abort(new Error('synthetic upstream reason'));
  assert.match((await cancelled).error, /取消/u);
  assert.equal(receivedSignal.aborted, true);
  await f.step('fixture-private', [user('fixture-search')]);
  f.mcp(() => ({ content: [{ type: 'image', data: 'fixture image' }, { type: 'text', text: JSON.stringify({ results: [
    { title: '测试标题', snippet: '星'.repeat(600), url: 'https://example.invalid/' },
  ] }) }] }));
  const result = await f.call('fixture');
  assert.equal(result.text.length, 400);
  assert.ok(result.text.startsWith(`${WEB_SEARCH_NOTICE}\n测试标题：`));
  assert.deepEqual(f.ctx.tools.get('yuyu_web_search').output.render({}, result), [{ type: 'text', text: result.text }]);
  assert.equal(f.stats.at(-1).lastError, null);
});

test('host reports independent telemetry counters and timestamps through its facade and management snapshot', async t => {
  const home = await mkdtemp(path.join(tmpdir(), 'yuyu-web-fixture-'));
  let facade;
  const cleanups = [];
  t.after(async () => {
    for (const cleanup of cleanups.reverse()) await cleanup();
    await rm(home, { recursive: true, force: true });
  });
  await applyHost({
    dshHomePath: (...parts) => path.join(home, ...parts),
    workspaceRegistry: { create: async directory => ({ id: 'fixture-workspace', path: directory }) },
    effect: install => cleanups.push(install()),
    provide: (name, value) => { if (name === 'yuyu') facade = value; },
    get: () => null, on: () => {},
  });
  const f = fixture({ yuyu: facade });
  assert.deepEqual(facade.webSearchConfig(), DEFAULT_WEB_SEARCH);
  assert.equal(facade.webSearchStats().calls, 0);
  assert.equal((await f.call('fixture')).ok, false);
  assert.match(facade.webSearchStats().lastError, /暂不可用/u);
  assert.equal((await f.call('fixture')).limited, true);
  await f.step('fixture-private', [user('fixture-new')]);
  f.mcp(() => ({ title: 'fixture', snippet: 'short' }));
  assert.equal((await f.call('fixture')).ok, true);
  const stats = facade.webSearchStats();
  assert.deepEqual({ calls: stats.calls, ok: stats.ok, failed: stats.failed, blocked: stats.blocked }, { calls: 2, ok: 1, failed: 1, blocked: 1 });
  assert.ok(stats.lastAt > 0 && stats.lastMs >= 0);
  assert.equal(stats.lastError, null);
  assert.deepEqual(facade.managementSnapshot().webSearch.stats, stats);
});

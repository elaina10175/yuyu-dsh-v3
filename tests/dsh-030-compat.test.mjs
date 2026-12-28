import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as zlib from 'node:zlib';

import { NativeSessions } from '../src/harness/sessions.js';
import { selectBoundTurn } from '../src/harness/final-reply.js';
import { configureCompression } from '../src/agent/compression.js';
import { apply as applyAgent } from '../src/agent/index.js';
import { installYuyuCuaIsolation } from '../src/host/dsh-compat.js';
import { backfillYuyuSessions, createTokenUsageStore } from '../src/host/token-usage.js';
import { Ledger } from '../src/delivery/ledger.js';
import { createBiliApi } from '../src/bili/bili-api.js';
import { createBiliStorage } from '../extensions/bilibili/storage.js';
import { createBiliScheduler } from '../extensions/bilibili/scheduler.js';

const okSignal = { throwIfAborted() {} };

test('DSH 0.3.0 NativeSessions: uses sessions.get and sessionQuery.observeSession without sessionController.inspect', async () => {
  let disposed = 0;
  const liveSession = {
    id: 'live-1',
    header: { agentPreset: 'yuyu-v3', cwd: '/w' },
    inheritedEventCount: 0,
    snapshotEvents: () => [{ type: 'model/selection', data: { provider: 'deepseek', model: 'deepseek-chat' } }],
  };
  const ctx = {
    agents: { get: () => undefined },
    sessions: { get: id => id === 'live-1' ? liveSession : undefined },
    sessionController: {}, // no .inspect()!
    sessionQuery: {
      async observeSession(id, opts) {
        assert.equal(opts.projectionMode, 'none');
        if (id === 'missing') {
          const err = new Error('not found');
          err.code = 'SESSION_QUERY_SESSION_NOT_FOUND';
          throw err;
        }
        return {
          header: { agentPreset: 'yuyu-v3', cwd: '/disk' },
          inheritedEventCount: 1,
          events: [{ type: 'model/selection', data: { provider: 'openai', model: 'gpt-5' } }],
          [Symbol.dispose]() { disposed += 1; },
        };
      },
    },
  };

  const sessions = new NativeSessions(ctx, { preset: 'yuyu-v3' });
  const liveSnap = await sessions.inspect('live-1', okSignal);
  assert.equal(liveSnap.meta.agentPreset, 'yuyu-v3');
  assert.equal(liveSnap.events.length, 1);

  const diskSnap = await sessions.inspect('disk-1', okSignal);
  assert.equal(diskSnap.meta.cwd, '/disk');
  assert.equal(disposed, 1, 'observeSession handle must be disposed');

  const model = await sessions.readModelSelection('disk-1', okSignal);
  assert.deepEqual(model, { provider: 'openai', model: 'gpt-5' });
  assert.equal(disposed, 2);

  await assert.rejects(() => sessions.inspect('missing', okSignal), err => err.code === 'session/not-found');
  assert.equal(await sessions.belongsTo('missing', okSignal), false);
  ctx.sessionQuery.observeSession = async () => { throw Error('storage offline'); };
  await assert.rejects(sessions.belongsTo('disk-1', okSignal), /storage offline/);
});

test('DSH 0.3.0 compression: uses tools.getAll / visible without tools.schemas and tolerates run_code restrict error', () => {
  const restrictedMasks = [];
  const allTools = [{ name: 'mcp_foo' }, { name: 'run_code' }, { name: 'yuyu_web_search' }];
  const ctx = {
    tools: {
      get: () => undefined,
      getAll: () => allTools,
      restrict(mask) {
        if (mask.deny?.includes('run_code')) {
          throw new Error('tools.restrict() cannot name reserved PTC program entry "run_code"');
        }
        restrictedMasks.push(mask);
        return () => {};
      },
      guard() {},
    },
    on() { return () => {}; },
    effect() {},
  };

  configureCompression(ctx, null, ['yuyu_web_search']);
  assert.equal(restrictedMasks.length, 1);
  assert.deepEqual(restrictedMasks[0], { deny: ['mcp_foo'] });

  // Also works when only tools.visible() exists (no getAll, no schemas)
  const visMasks = [];
  const visCtx = {
    tools: {
      get: () => undefined,
      visible: () => new Map([['ext_other', {}], ['yuyu_web_search', {}]]),
      restrict(mask) { visMasks.push(mask); return () => {}; },
      guard() {},
    },
    on() { return () => {}; },
    effect() {},
  };
  configureCompression(visCtx, null, ['yuyu_web_search']);
  assert.deepEqual(visMasks, [{ deny: ['ext_other'] }]);
});

test('Cordis 严格代理拒绝未注入属性时仍能识别三个聊天 preset 并隔离 CUA', () => {
  const passed = [];
  const tools = { register(tool) { passed.push(tool.name); } };
  const systemPrompt = { section(def) { passed.push(def.name); } };
  const denied = () => { throw Error('cannot get property "session" without inject'); };
  const strict = new Proxy({}, { get: denied });
  let contextReads = 0;
  const cordis = new Proxy({ fiber: {}, reflect: {} }, {
    get() { contextReads++; denied(); },
  });
  installYuyuCuaIsolation({ tools, systemPrompt, agentPresets: { composedPreset: denied } });
  function register(caller) {
    tools.register.call(caller, { name: 'cua' });
    systemPrompt.section.call(caller, { name: 'computer-use:dsh-cua' });
  }
  for (const agentPreset of ['yuyu-v3', 'yuyu-v3-group', 'yuyu-v3-group-test', 'yuyu-work']) {
    const callerCtx = new Proxy({
      [Symbol('cordis')]: cordis, [Symbol('strict')]: strict,
      get [Symbol('inaccessible')]() { return denied(); },
      get parent() { return denied(); },
      scope: { parent: { ctx: { [Symbol('agent')]: { ctx: {}, session: { header: { agentPreset } } } } } },
    }, { getPrototypeOf: denied });
    assert.doesNotThrow(() => register({ ctx: callerCtx }));
  }
  assert.equal(contextReads, 0);
  assert.deepEqual(passed, ['cua', 'computer-use:dsh-cua']);
  assert.doesNotThrow(() => register(strict));
  assert.equal(passed.length, 4);
});

test('DSH 0.3.0 CUA isolation: blocks CUA tools/prompt/pre-step for Yuyu chat presets only, leaving yuyu-work and standard intact', async () => {
  const included = [];
  const registered = [];
  const sections = [];
  const preStepHooks = [];
  const cleanups = [];

  const yuyuPresetCtx = { parent: null, id: 'yuyu-preset' };
  const yuyuChildCtx = { parent: yuyuPresetCtx, id: 'yuyu-child' };
  const workPresetCtx = { parent: null, id: 'work-preset' };
  const stdPresetCtx = { parent: null, id: 'std-preset' };

  const tools = {
    include(registry) { included.push({ ctx: this.ctx, entries: registry.getAll() }); return () => {}; },
    register(tool) { registered.push({ ctx: this.ctx, name: tool.name }); return () => {}; },
  };
  const systemPrompt = {
    section(def) { sections.push({ ctx: this.ctx, name: def.name }); return () => {}; },
  };
  const agentPresets = {
    composedPreset(c) {
      if (c === yuyuPresetCtx) return 'yuyu-v3';
      if (c === workPresetCtx) return 'yuyu-work';
      if (c === stdPresetCtx) return 'standard';
      return undefined;
    },
  };
  const rootCtx = {
    tools,
    systemPrompt,
    agentPresets,
    inject(deps, fn) { fn(rootCtx); },
    on(event, fn) { if (event === 'agent/pre-step') preStepHooks.push(fn); return () => {}; },
    effect(fn) { cleanups.push(fn()); },
  };

  installYuyuCuaIsolation(rootCtx);

  const cuaRegistry = { getAll: () => [{ name: 'cua_run_code' }] };
  const normalRegistry = { getAll: () => [{ name: 'normal_tool' }] };

  // Yuyu chat child scope: blocked for CUA, allowed for normal tools & non-CUA sections
  tools.include.call({ ctx: yuyuChildCtx }, cuaRegistry);
  tools.include.call({ ctx: yuyuChildCtx }, normalRegistry);
  tools.register.call({ ctx: yuyuChildCtx }, { name: 'cua' });
  tools.register.call({ ctx: yuyuChildCtx }, { name: 'yuyu_memory' });
  systemPrompt.section.call({ ctx: yuyuChildCtx }, { name: 'computer-use:dsh-cua', text: 'cua' });
  systemPrompt.section.call({ ctx: yuyuChildCtx }, { name: 'yuyu:persona', text: 'hi' });

  // yuyu-work and standard: CUA must remain fully intact
  tools.include.call({ ctx: workPresetCtx }, cuaRegistry);
  tools.register.call({ ctx: stdPresetCtx }, { name: 'cua' });
  systemPrompt.section.call({ ctx: workPresetCtx }, { name: 'computer-use:dsh-cua', text: 'cua' });

  assert.equal(included.length, 2);
  assert.deepEqual(included.map(x => [x.ctx.id, x.entries[0].name]), [
    ['yuyu-child', 'normal_tool'],
    ['work-preset', 'cua_run_code'],
  ]);
  assert.deepEqual(registered.map(x => [x.ctx.id, x.name]), [
    ['yuyu-child', 'yuyu_memory'],
    ['std-preset', 'cua'],
  ]);
  assert.deepEqual(sections.map(x => [x.ctx.id, x.name]), [
    ['yuyu-child', 'yuyu:persona'],
    ['work-preset', 'computer-use:dsh-cua'],
  ]);

  // pre-step strips CUA sources for Yuyu agent (both before and after next()), leaves work agent untouched
  const released = { source: { kind: 'cua-inputs-released' } };
  const yuyuPayload = {
    agent: { ctx: yuyuPresetCtx, session: { header: { agentPreset: 'yuyu-v3' } } },
    messages: [{ source: { kind: 'user', rpcId: 'r1' } }, { source: { kind: 'ptc-mode' } }, released],
  };
  let seenInNext;
  const yuyuDecision = await preStepHooks[0](yuyuPayload, async () => {
    seenInNext = [...yuyuPayload.messages];
    return {
      kind: 'enter',
      messages: [...yuyuPayload.messages, { source: { kind: 'cua-activity' } }, { source: { kind: 'cua-held-inputs' } }, released],
    };
  });
  assert.equal(seenInNext.length, 1);
  assert.deepEqual(yuyuDecision.messages.map(m => m.source.kind), ['user']);

  const workPayload = {
    agent: { ctx: workPresetCtx, session: { header: { agentPreset: 'yuyu-work' } } },
    messages: [{ source: { kind: 'user', rpcId: 'r2' } }, { source: { kind: 'ptc-mode' } }, released],
  };
  const workDecision = await preStepHooks[0](workPayload, async () => ({
    kind: 'enter',
    messages: [...workPayload.messages],
  }));
  assert.deepEqual(workDecision.messages.map(m => m.source.kind), ['user', 'ptc-mode', 'cua-inputs-released']);

  // Cleanup restores original methods cleanly
  for (const fn of cleanups) fn?.();
});

test('DSH 0.3.0 agent scaffolding shadows computer-use:dsh-cua and selectBoundTurn treats CUA sources as benign', () => {
  const sections = new Map();
  applyAgent({
    yuyu: { describeSession: () => '' },
    systemPrompt: { section: s => sections.set(s.name, s), context() {} },
    tools: { register() {}, get() {}, getAll: () => [], guard() {}, restrict() {} },
    on() {},
    effect() {},
  });
  assert.equal(sections.get('computer-use:dsh-cua')?.text, '');

  const events = [
    { type: 'turn/start', data: { turn: 1 } },
    { type: 'user/message', data: { source: { kind: 'user', rpcId: 'req-1' }, content: [{ type: 'text', text: 'hi' }] } },
    { type: 'user/message', data: { source: { kind: 'ptc-mode' }, content: [{ type: 'text', text: 'ptc' }] } },
    { type: 'user/message', data: { source: { kind: 'cua-activity' }, content: [{ type: 'text', text: 'cua' }] } },
    { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
  ];
  const bound = selectBoundTurn(events, 'req-1');
  assert.equal(bound.status, 'ready');
});

test('token-usage backfill supports session.v5.jsonl.zstd without hardcoding v4', async t => {
  if (typeof zlib.zstdCompressSync !== 'function') return;
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'yuyu-tok-v5-'));
  const ledger = new Ledger(':memory:');
  t.after(async () => {
    ledger.close();
    await fs.rm(dir, { recursive: true, force: true });
  });
  const now = Date.parse('2026-12-25T12:00:00Z');
  const sessionFolder = path.join(dir, 'ws-1', 'sess-v5');
  await fs.mkdir(sessionFolder, { recursive: true });
  const lines = [
    JSON.stringify({ sessionId: 'sess-v5', agentPreset: 'yuyu-v3', config: { provider: 'deepseek', model: 'deepseek-chat' } }),
    JSON.stringify({ type: 'assistant/message', seq: 2, time: now - 1000, data: { usage: { inputTokens: 100, outputTokens: 25, totalTokens: 125 } } }),
  ].join('\n');
  await fs.writeFile(path.join(sessionFolder, 'session.v5.jsonl.zstd'), zlib.zstdCompressSync(Buffer.from(lines, 'utf8')));

  const store = createTokenUsageStore(ledger.db, { now: () => now });
  await backfillYuyuSessions({ store, sessionsDir: dir, now });
  assert.equal(store.summary({ now }).today.totalTokens, 125);
});

test('bili-api retries -352 with WBI signing and caches mixin key for subsequent dynamic polls', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'yuyu-bili-wbi-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const cfgPath = path.join(dir, 'bili.config.json');
  const credPath = path.join(dir, 'yuyu-credentials.json');
  await fs.writeFile(cfgPath, JSON.stringify({ self: { mid: '123456', name: 'yuyu' }, owner: { mid: '999999', name: 'owner' } }));
  await fs.writeFile(credPath, JSON.stringify({ sessdata: 'tok', bili_jct: 'csrf', buvid3: 'buv', mid: '123456' }));

  const calls = [];
  const api = createBiliApi({
    configPath: cfgPath,
    credentialsPath: credPath,
    fetchImpl: async (url, init) => {
      calls.push({ path: url.pathname, wRid: url.searchParams.get('w_rid'), ua: init.headers['user-agent'] });
      if (url.pathname === '/x/web-interface/nav') {
        return {
          ok: true,
          json: async () => ({
            // Bilibili returns wbi_img even when nav reports -101 (guest/unauthenticated).
            code: -101,
            message: '账号未登录',
            data: {
              isLogin: false,
              wbi_img: {
                img_url: 'https://i0.hdslb.com/bfs/wbi/7cd084941338484aae1ad9425b84077c.png',
                sub_url: 'https://i0.hdslb.com/bfs/wbi/4932caff0ff746eab6f01bf08b70ac45.png',
              },
            },
          }),
        };
      }
      if (url.pathname === '/x/polymer/web-dynamic/v1/feed/space') {
        if (!url.searchParams.get('w_rid')) {
          return { ok: true, json: async () => ({ code: -352, message: '-352' }) };
        }
        return {
          ok: true,
          json: async () => ({
            code: 0,
            data: {
              items: [{
                id_str: '1280368074964336649',
                type: 'DYNAMIC_TYPE_WORD',
                modules: { module_author: { mid: 123456, pub_ts: 1798000000 }, module_dynamic: { desc: { text: '测试动态' } } },
              }],
            },
          }),
        };
      }
      throw new Error('unexpected route ' + url.pathname);
    },
  });

  const first = await api.fetchMyDynamics();
  assert.equal(first.ok, true);
  assert.equal(first.items.length, 1);
  assert.equal(calls.length, 3, 'first call: unsigned -352 -> nav -> signed retry');
  assert.match(calls[0].ua, /Mozilla\/5\.0/u);
  assert.ok(calls[2].wRid && /^[a-f0-9]{32}$/u.test(calls[2].wRid));

  const second = await api.fetchMyDynamics();
  assert.equal(second.ok, true);
  assert.equal(calls.length, 4, 'second call reuses cached WBI key directly in 1 request');
  assert.ok(calls[3].wRid);
});

test('bilibili scheduler migrates legacy SurfCore v2 whale-listen.json without resetting cursor to 0', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'yuyu-bili-listen-'));
  const storage = createBiliStorage({ dataDir: dir });
  t.after(async () => {
    storage.close();
    await fs.rm(dir, { recursive: true, force: true });
  });
  storage.writeState('whale-listen.json', {
    version: 2,
    lastSeen: 1798127181,
    sources: {
      reply: { lastSeen: 1797346395, seenIds: ['1224837389787144'] },
      at: { lastSeen: 1798127181, seenIds: ['1231387164155909'] },
    },
  });

  let seenStopBefore = null;
  const scheduler = createBiliScheduler({
    storage,
    auth: {
      getYuyuCredentials: () => ({ sessdata: 'tok', bili_jct: 'csrf', mid: '123' }),
      readAccountSummary: () => ({ loggedIn: true, mid: '123' }),
    },
    tools: {
      quotaToday: () => ({ total: 0, comment: 0, reply: 0, ta: 0 }),
      async fetchCommentInbox({ stopBeforeSec }) {
        seenStopBefore = stopBeforeSec;
        return {
          ok: true,
          items: [
            { kind: 'at', id: '1231387164155909', atSec: 1798127181, who: 'u', source: 'old', business: 1, oid: '1' },
          ],
        };
      },
    },
    getExtConfig: () => ({ enabled: true, interactEnabled: false, commentListenEnabled: true }),
    tickIntervalMs: 0,
  });
  try {
    const res = await scheduler.listenNow({ force: true });
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.equal(res.skipped, undefined);
    assert.equal(seenStopBefore, 1797346395, 'use the earlier source cursor for the shared cutoff');
    assert.equal(res.checked, 0, 'legacy v2 seenIds must prevent reprocessing old items');
    const migrated = storage.readState('whale-listen.json');
    assert.equal(migrated.replyCursorSec, 1797346395);
    assert.equal(migrated.atCursorSec, 1798127181);
    assert.equal(migrated.lastCursorSec, 1797346395);
    assert.ok(migrated.seenIds.includes('1224837389787144'));
    assert.ok(migrated.seenIds.includes('1231387164155909'));
  } finally {
    await scheduler.stop();
  }
});

test('cordis.patch.yml preset-yuyu-work is synced to DSH 0.3.0-rc.5 without removed list-agents or broken baseUrl resolve', () => {
  const patch = readFileSync(new URL('../cordis.patch.yml', import.meta.url), 'utf8');
  assert.doesNotMatch(patch, /dsh-tool-subagent-control\/list-agents/u);
  assert.doesNotMatch(patch, /modelSelectionSettings/u);
  assert.doesNotMatch(patch, /createRequire\(baseUrl\)\.resolve\('@deepseek-ai\/dsh-agent-preset/u);
  assert.match(patch, /@deepseek-ai\/dsh-tool-document/u);
  assert.match(patch, /@deepseek-ai\/dsh-tool-cordis/u);
});

test('adversarial review regressions: preset switch, scope.parent.ctx, outer-shim dispose, visible() array, abort dispose, incomplete WBI', async t => {
  // 1. Preset switch (header=yuyu-v3, composedPreset=yuyu-work) must NOT block CUA,
  //    scope.parent.ctx without .parent must be recognized, and outer wrapper after dispose must pass through.
  const registered = [];
  const preStepHooks = [];
  const cleanups = [];
  const yuyuPresetCtx = { id: 'yuyu-preset' };
  const yuyuScopeChild = { scope: { parent: { ctx: yuyuPresetCtx } }, id: 'yuyu-scope-child' };
  const switchedWorkCtx = { id: 'switched-work' };
  const tools = {
    register(tool) { registered.push(tool.name); return () => {}; },
  };
  const rootCtx = {
    tools,
    agentPresets: {
      composedPreset: c => c === yuyuPresetCtx ? 'yuyu-v3' : c === switchedWorkCtx ? 'yuyu-work' : undefined,
    },
    inject: (_deps, fn) => fn(rootCtx),
    on: (ev, fn) => { if (ev === 'agent/pre-step') preStepHooks.push(fn); return () => {}; },
    effect: fn => { cleanups.push(fn()); },
  };
  installYuyuCuaIsolation(rootCtx);
  // Simulate outer shim wrapping tools.register after yuyu-v3
  const wrappedByYuyu = tools.register;
  tools.register = function outer(tool) { return wrappedByYuyu.call(this, tool); };

  // scope.parent.ctx child should be blocked while active
  tools.register.call({ ctx: yuyuScopeChild }, { name: 'cua' });
  assert.deepEqual(registered, []);

  // Switched agent (header=yuyu-v3 but composed=yuyu-work) must NOT be stripped
  const switchedPayload = {
    agent: { ctx: switchedWorkCtx, session: { header: { agentPreset: 'yuyu-v3' } } },
    messages: [{ source: { kind: 'user', rpcId: 'r1' } }, { source: { kind: 'ptc-mode' } }],
  };
  const dec = await preStepHooks[0](switchedPayload, async () => ({ kind: 'enter', messages: [...switchedPayload.messages] }));
  assert.deepEqual(dec.messages.map(m => m.source.kind), ['user', 'ptc-mode']);

  // After dispose, even through outer shim wrapper, yuyu guard must become a pure pass-through
  for (const fn of cleanups) fn?.();
  tools.register.call({ ctx: yuyuScopeChild }, { name: 'cua' });
  assert.deepEqual(registered, ['cua']);

  // 2. compression.js: tools.visible() returning an array and skipRunCode avoiding repeated throw-and-retry
  const masks = [];
  let restrictCalls = 0;
  let changeCb;
  const arrTools = [{ name: 'bash' }, { name: 'run_code' }, { name: 'yuyu_web_search' }];
  configureCompression({
    tools: {
      get: () => undefined,
      visible: () => arrTools,
      restrict(mask) {
        restrictCalls += 1;
        if (mask.deny?.includes('run_code')) throw new Error('reserved PTC program entry "run_code"');
        masks.push(mask);
        return () => {};
      },
      guard() {},
    },
    on(ev, fn) { if (ev === 'tools/change') changeCb = fn; return () => {}; },
    effect() {},
  }, null, ['yuyu_web_search']);
  assert.deepEqual(masks, [{ deny: ['bash'] }]);
  assert.equal(restrictCalls, 2);
  arrTools.push({ name: 'extra_mcp' });
  changeCb();
  assert.deepEqual(masks, [{ deny: ['bash'] }, { deny: ['bash', 'extra_mcp'] }]);
  assert.equal(restrictCalls, 3, 'skipRunCode must prevent throwing on run_code again');

  // 3. sessions.js: abort race during observeSession must reject and still dispose handle
  let obsDisposed = 0;
  const ac = new AbortController();
  const ns = new NativeSessions({
    agents: { get: () => undefined },
    sessions: { get: () => undefined },
    sessionController: {},
    sessionQuery: {
      async observeSession() {
        ac.abort(new Error('aborted-during-observe'));
        return {
          header: { agentPreset: 'yuyu-v3', cwd: '/w' },
          events: [],
          [Symbol.dispose]() { obsDisposed += 1; },
        };
      },
    },
  });
  await assert.rejects(() => ns.inspect('s-abort', ac.signal), /aborted-during-observe/);
  assert.equal(obsDisposed, 1);

  // 4. bili-api.js: incomplete WBI key (missing sub_url) must NOT be accepted or cached
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'yuyu-bili-badwbi-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await fs.writeFile(path.join(dir, 'bili.config.json'), JSON.stringify({ self: { mid: '123456' } }));
  await fs.writeFile(path.join(dir, 'yuyu-credentials.json'), JSON.stringify({ sessdata: 'tok', bili_jct: 'csrf', buvid3: 'buv', mid: '123456' }));
  let feedCalls = 0;
  const badApi = createBiliApi({
    configPath: path.join(dir, 'bili.config.json'),
    credentialsPath: path.join(dir, 'yuyu-credentials.json'),
    fetchImpl: async url => {
      if (url.pathname === '/x/web-interface/nav') {
        return { ok: true, json: async () => ({ code: 0, data: { wbi_img: { img_url: 'https://i0.hdslb.com/bfs/wbi/7cd084941338484aae1ad9425b84077c.png', sub_url: '' } } }) };
      }
      feedCalls += 1;
      return { ok: true, json: async () => ({ code: -352, message: '-352' }) };
    },
  });
  const badRes = await badApi.fetchMyDynamics();
  assert.equal(badRes.ok, false);
  assert.equal(feedCalls, 1, 'incomplete WBI key must not trigger a bogus signed retry');
});

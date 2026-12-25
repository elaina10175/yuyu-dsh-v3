import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Ledger } from '../src/delivery/ledger.js';
import { ChatRegistry } from '../src/delivery/chat-registry.js';
import { NativeSessions } from '../src/harness/sessions.js';
import { TextDispatcher } from '../src/harness/text-dispatcher.js';
import { listDshModels } from '../src/host/dsh-models.js';
import { apply } from '../src/host/index.js';

test('3.10.2 Ledger 增量迁移：旧 schema_version=6 补齐 default_model 且 seed/discover 不覆盖用户选择', t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'yuyu-chat-model-mig-'));
  const file = path.join(dir, 'host.sqlite');
  let ledger;
  t.after(() => {
    try { ledger?.close(); } catch {}
    rmSync(dir, { recursive: true, force: true });
  });

  const legacy = new DatabaseSync(file);
  legacy.exec(`
    CREATE TABLE schema_version(version INTEGER PRIMARY KEY);
    INSERT INTO schema_version VALUES (6);
    CREATE TABLE chats(
      account_id TEXT NOT NULL, generation TEXT NOT NULL, chat_type TEXT NOT NULL, chat_id TEXT NOT NULL,
      display_name TEXT NOT NULL, alias TEXT, is_master INTEGER NOT NULL DEFAULT 0,
      focus_policy TEXT NOT NULL DEFAULT 'background-only', group_mode TEXT, members TEXT,
      trigger_text TEXT, trigger_sender_id TEXT,
      replying INTEGER NOT NULL DEFAULT 0, source TEXT NOT NULL DEFAULT 'discovered',
      summary TEXT, summary_upto INTEGER, summary_at INTEGER,
      discovered_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
      PRIMARY KEY(account_id, generation, chat_type, chat_id)
    );
    INSERT INTO chats VALUES ('acc','g1','private','owner_1','主人','master',1,'background-only',NULL,NULL,NULL,NULL,1,'configured',NULL,NULL,NULL,1000,1000);
  `);
  legacy.close();

  ledger = new Ledger(file);
  assert.equal(ledger.db.prepare('SELECT version FROM schema_version').get().version, 6);
  assert.ok(ledger.db.prepare('PRAGMA table_info(chats)').all().some(col => col.name === 'default_model'));
  assert.equal(ledger.getChatDefaultModel('acc', 'g1', 'private', 'owner_1'), null);

  assert.throws(() => ledger.setChatDefaultModel('acc', 'g1', 'private', 'owner_1', { provider: 'google', model: '' }), TypeError);
  const chosen = { provider: 'google', model: 'gemini-3.8-flash', reasoningEffort: 'low' };
  ledger.setChatDefaultModel('acc', 'g1', 'private', 'owner_1', chosen, 2000);
  assert.deepEqual(ledger.getChatDefaultModel('acc', 'g1', 'private', 'owner_1'), chosen);

  const registry = new ChatRegistry({
    ledger,
    accountId: 'acc',
    generation: 'g1',
    seeds: [{ chatType: 'private', chatId: 'owner_1', displayName: '新主人昵称', alias: 'master', isMaster: true }],
  });
  registry.upsertDiscovered([{ chatType: 'private', chatId: 'owner_1', displayName: '发现昵称' }]);
  assert.deepEqual(registry.get('owner_1').defaultModel, chosen, 'seed 与自动发现不应覆盖已选默认模型');

  assert.equal(registry.setDefaultModel('private', 'owner_1', null), true);
  assert.equal(registry.get('owner_1').defaultModel, null);
});

test('3.10.2 NativeSessions.applyModelSelection：allowGlobalFallback=false 绝不回退到全局 selectModel', async () => {
  let globalCalls = 0;
  const selected = [];
  const liveAgent = { session: { id: 'live-1' }, model: { select: sel => selected.push(sel) } };
  const ctx = {
    agents: new Map([['live-1', liveAgent]]),
    sessions: { get: () => null, async flush() {} },
    sessionController: { async selectModel() { globalCalls += 1; } },
  };
  const ns = new NativeSessions(ctx);

  assert.equal(await ns.applyModelSelection('live-1', { provider: 'google', model: 'gemini-3.8-flash' }, undefined, { allowGlobalFallback: false }), true);
  assert.deepEqual(selected, [{ provider: 'google', model: 'gemini-3.8-flash' }]);
  assert.equal(globalCalls, 0);

  assert.equal(await ns.applyModelSelection('missing-1', { provider: 'google', model: 'gemini-3.8-flash' }, undefined, { allowGlobalFallback: false }), false);
  assert.equal(globalCalls, 0, '缺少 agent 且 allowGlobalFallback=false 时严禁调用全局 selectModel');

  assert.equal(await ns.applyModelSelection('missing-1', { provider: 'google', model: 'gemini-3.8-flash' }), true);
  assert.equal(globalCalls, 1, '默认 allowGlobalFallback=true 保留原有回退行为');
});

test('3.10.2 listDshModels 透出 reasoningEfforts 并保留 defaultRoute 兼容结构', async () => {
  const ctx = {
    get: name => ({
      agentDefaultModel: { currentSelection: () => ({ provider: 'google', model: 'gemini-3.8-flash', reasoningEffort: 'low' }) },
      llm: {
        listProviders: () => [{ id: 'google', name: 'Google' }],
        listModels: async () => [
          { id: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash', reasoning: { efforts: [{ id: 'low' }, { id: 'high' }] } },
          { id: 'gemini-3.6-flash', name: 'Gemini 3.6 Flash' },
        ],
        resolveModelInfo: async (_p, m) => m === 'gemini-3.6-flash' ? { reasoning: { efforts: ['off', { id: 'medium' }, 'off'] } } : null,
      },
    }[name] ?? null),
  };
  const catalog = await listDshModels(ctx);
  assert.deepEqual(catalog.defaultRoute, { provider: 'google', model: 'gemini-3.8-flash', reasoningEffort: 'low' });
  assert.deepEqual(catalog.providers[0].models, [
    { id: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash', reasoningEfforts: ['low', 'high'] },
    { id: 'gemini-3.6-flash', name: 'Gemini 3.6 Flash', reasoningEfforts: ['off', 'medium'] },
  ]);
});

test('3.10.2 TextDispatcher.ensureSession 应用会话默认模型，maybeRotate 在读取为空时回退 default_model', async t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'yuyu-dispatch-model-'));
  const ledger = new Ledger(path.join(dir, 'host.sqlite'));
  t.after(() => { ledger.close(); rmSync(dir, { recursive: true, force: true }); });

  const peer = { chatType: 'private', chatId: 'owner_1', displayName: '主人', alias: 'owner', isMaster: true, focusPolicy: 'background-only', replying: true };
  const registry = new ChatRegistry({ ledger, accountId: 'acc', generation: 'g1', seeds: [peer] });
  const pinned = { provider: 'google', model: 'gemini-3.8-flash', reasoningEffort: 'low' };
  registry.setDefaultModel('private', 'owner_1', pinned);

  let nextId = 0;
  const applied = [];
  const sessions = {
    preset: 'yuyu-v3',
    async createInWorkspace() { return 'sess-' + (++nextId); },
    async readModelSelection() { return null; },
    async applyModelSelection(id, sel, _sig, opts) { applied.push({ id, sel, opts }); return true; },
    async belongsTo() { return true; },
  };
  const dispatcher = new TextDispatcher({
    ledger, sessions, workspace: { id: 'ws' },
    accountId: 'acc', generation: 'g1', peers: registry.list(),
    sessionRotation: { enabled: true, maxTurns: 1, maxChars: 40000, summaryEvery: 30 },
    signal: new AbortController().signal,
    now: () => 1_796_800_000_000,
  });

  const binding = await dispatcher.ensureSession(registry.get('owner_1'));
  assert.equal(binding.session_id, 'sess-1');
  assert.deepEqual(applied, [{ id: 'sess-1', sel: pinned, opts: { allowGlobalFallback: false } }]);

  for (const n of [1, 2]) {
    const eid = 'wxdb:' + String(n).padStart(64, '0');
    ledger.receive([{
      version: 1, accountId: 'acc', generation: 'g1', chatType: 'private', chatId: 'owner_1', senderId: 'owner_1',
      eventId: eid, sourceCursor: String(n), sentAt: 1_796_800_000_000 + n * 1000, kind: 'text', text: '嗨' + n,
    }], 1_796_800_000_000 + n * 1000);
    ledger.db.prepare('INSERT INTO event_work(event_id,session_id,request_id,created_at,expires_at,input_text) VALUES (?,?,?,?,?,?)')
      .run(eid, 'sess-1', 'req-' + n, 1_796_800_000_000 + n * 1000, 1_796_800_060_000, '嗨' + n);
  }

  const bindingKey = createHash('sha256').update(JSON.stringify(['acc', 'g1', 'private', 'owner_1'])).digest('hex');
  const rotated = await dispatcher.maybeRotate({
    binding, bindingKey, sessions, peer: registry.get('owner_1'),
    event: { chatType: 'private', chatId: 'owner_1', eventId: 'wxdb:' + '3'.padStart(64, '0'), sentAt: 1_796_800_005_000 },
  });
  assert.equal(rotated.session_id, 'sess-2');
  assert.deepEqual(applied.at(-1), { id: 'sess-2', sel: pinned, opts: { allowGlobalFallback: false } });
});

test('3.10.2 宿主门面暂停态 setChatModel：校验聊天与模型、不污染全局默认并透出到 snapshot', async t => {
  const home = mkdtempSync(path.join(tmpdir(), 'yuyu-paused-model-'));
  const cleanups = [];
  t.after(async () => {
    for (const stop of cleanups.reverse()) await stop();
    rmSync(home, { recursive: true, force: true });
  });

  const yuyuDir = path.join(home, 'yuyu-v3');
  const dataDir = path.join(yuyuDir, 'runtime');
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(path.join(yuyuDir, 'bridge.local.json'), JSON.stringify({
    version: 1, mode: 'test-private', accountId: 'wxid_bot', generation: 'gen-1',
    pythonPath: 'python', dbRoot: 'db', accountDirectory: 'acc', keysFile: 'keys.json',
    paused: true, memoryEnabled: false,
    peers: [{ chatType: 'private', chatId: 'owner_wx', displayName: '主人', alias: 'master', focusPolicy: 'background-only', isMaster: true }],
    groups: [{ chatType: 'group', chatId: '10001@chatroom', displayName: '待建群', focusPolicy: 'background-only', groupMode: 'regular' }],
  }, null, 2));

  const ledger = new Ledger(path.join(dataDir, 'host.sqlite'));
  new ChatRegistry({ ledger, accountId: 'wxid_bot', generation: 'gen-1' });
  const ownerKey = createHash('sha256').update(JSON.stringify(['wxid_bot', 'gen-1', 'private', 'owner_wx'])).digest('hex');
  ledger.db.prepare('INSERT INTO conversation_bindings VALUES (?,?,?,?,?,?,?)')
    .run(ownerKey, 'wxid_bot', 'gen-1', 'private', 'owner_wx', 'w1', 's-owner');
  ledger.close();

  const selectedCalls = [];
  let globalSelectCalls = 0;
  let currentLive = null;
  const liveAgent = {
    session: { id: 's-owner' },
    model: {
      select: sel => { currentLive = sel; selectedCalls.push(sel); },
      recordedSelection: () => currentLive,
    },
  };
  let facade;
  const ctx = {
    dshHomePath: (...parts) => path.join(home, ...parts),
    workspaceRegistry: { create: async p => ({ id: 'w1', path: p }) },
    agents: new Map([['s-owner', liveAgent]]),
    sessions: { get: () => null, async flush() {} },
    sessionController: { async selectModel() { globalSelectCalls += 1; } },
    llm: {
      async resolveCallConfig(sel) {
        if (sel.model === 'gone-model') throw new Error('unavailable');
      },
    },
    effect: fn => { cleanups.push(fn()); },
    provide: (name, value) => { if (name === 'yuyu') facade = value; },
    get: name => name === 'agentDefaultModel' ? { currentSelection: () => ({ provider: 'deepseek', model: 'deepseek-chat' }) } : null,
    on: () => {},
  };
  await apply(ctx, { workspacePath: path.join(home, 'workspace') });

  await assert.rejects(facade.setChatModel('private', 'unknown', { provider: 'google', model: 'gemini-3.8-flash' }), /登记簿/);
  await assert.rejects(facade.setChatModel('private', 'owner_wx', { provider: 'google', model: 'gone-model' }), /不可用/);

  const setGroup = await facade.setChatModel('group', '10001@chatroom', { provider: 'google', model: 'gemini-3.6-flash' });
  assert.deepEqual(setGroup, {
    ok: true, chatType: 'group', chatId: '10001@chatroom',
    defaultModel: { provider: 'google', model: 'gemini-3.6-flash' },
    modelSelection: { provider: 'google', model: 'gemini-3.6-flash' },
    appliedToSession: false, pendingSession: true,
  });

  const setOwner = await facade.setChatModel('private', 'owner_wx', { provider: 'google', model: 'gemini-3.8-flash', reasoningEffort: 'low' });
  assert.equal(setOwner.appliedToSession, true);
  assert.equal(setOwner.pendingSession, false);
  assert.equal(globalSelectCalls, 0);
  assert.deepEqual(selectedCalls, [{ provider: 'google', model: 'gemini-3.8-flash', reasoningEffort: 'low' }]);

  const snap = facade.managementSnapshot();
  const ownerPeer = snap.peers.find(p => p.chatId === 'owner_wx');
  const groupPeer = snap.peers.find(p => p.chatId === '10001@chatroom');
  assert.equal(ownerPeer.sessionId, 's-owner');
  assert.deepEqual(ownerPeer.defaultModel, { provider: 'google', model: 'gemini-3.8-flash', reasoningEffort: 'low' });
  assert.deepEqual(ownerPeer.modelSelection, { provider: 'google', model: 'gemini-3.8-flash', reasoningEffort: 'low' });
  assert.deepEqual(groupPeer.defaultModel, { provider: 'google', model: 'gemini-3.6-flash' });

  const cleared = await facade.setChatModel('private', 'owner_wx', null);
  assert.equal(cleared.defaultModel, null);
  assert.equal(cleared.appliedToSession, true);
  assert.deepEqual(cleared.modelSelection, { provider: 'deepseek', model: 'deepseek-chat' });
  assert.equal(globalSelectCalls, 0);
});

test('3.10.3 Cordis 严格代理回归：直接访问 ctx.llm 抛错时通过 ctx.get("llm") 与 resolveAgent().agent 正常切模型', async t => {
  const home = mkdtempSync(path.join(tmpdir(), 'yuyu-strict-cordis-'));
  const cleanups = [];
  t.after(async () => {
    for (const stop of cleanups.reverse()) await stop();
    rmSync(home, { recursive: true, force: true });
  });

  const yuyuDir = path.join(home, 'yuyu-v3');
  const dataDir = path.join(yuyuDir, 'runtime');
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(path.join(yuyuDir, 'bridge.local.json'), JSON.stringify({
    version: 1, mode: 'test-private', accountId: 'wxid_bot', generation: 'gen-1',
    pythonPath: 'python', dbRoot: 'db', accountDirectory: 'acc', keysFile: 'keys.json',
    paused: true, memoryEnabled: false,
    peers: [{ chatType: 'private', chatId: 'owner_wx', displayName: '主人', alias: 'master', focusPolicy: 'background-only', isMaster: true }],
  }, null, 2));

  const ledger = new Ledger(path.join(dataDir, 'host.sqlite'));
  new ChatRegistry({ ledger, accountId: 'wxid_bot', generation: 'gen-1' });
  const ownerKey = createHash('sha256').update(JSON.stringify(['wxid_bot', 'gen-1', 'private', 'owner_wx'])).digest('hex');
  ledger.db.prepare('INSERT INTO conversation_bindings VALUES (?,?,?,?,?,?,?)')
    .run(ownerKey, 'wxid_bot', 'gen-1', 'private', 'owner_wx', 'w1', 's-cold');
  ledger.close();

  const selectedCalls = [];
  let resolveConfigCalls = 0;
  let globalSelectCalls = 0;
  let currentLive = null;
  const coldAgent = {
    session: { id: 's-cold' },
    model: {
      select: sel => { currentLive = sel; selectedCalls.push(sel); },
      recordedSelection: () => currentLive,
    },
  };
  const llmService = {
    async resolveCallConfig() { resolveConfigCalls += 1; },
  };
  const rawCtx = {
    dshHomePath: (...parts) => path.join(home, ...parts),
    workspaceRegistry: { create: async p => ({ id: 'w1', path: p }) },
    agents: new Map(),
    sessions: { get: () => null, async flush() {} },
    sessionController: {
      async resolveAgent(id) { return id === 's-cold' ? { agent: coldAgent } : { error: new Error('not found') }; },
      async selectModel() { globalSelectCalls += 1; },
    },
    effect: fn => { cleanups.push(fn()); },
    provide: (name, value) => { if (name === 'yuyu') facade = value; },
    get: name => {
      if (name === 'llm') return llmService;
      if (name === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'deepseek', model: 'deepseek-chat' }) };
      return null;
    },
    on: () => {},
  };
  let facade;
  const strictCtx = new Proxy(rawCtx, {
    get(target, prop, receiver) {
      if (prop === 'llm') throw new Error('cannot get property "llm" without inject');
      return Reflect.get(target, prop, receiver);
    },
  });

  const ns = new NativeSessions(strictCtx);
  const directOk = await ns.applyModelSelection('s-cold', { provider: 'google', model: 'gemini-3.8-flash', reasoningEffort: 'low' }, undefined, { allowGlobalFallback: false });
  assert.equal(directOk, true);
  assert.equal(resolveConfigCalls, 1);
  assert.equal(globalSelectCalls, 0);
  assert.deepEqual(selectedCalls, [{ provider: 'google', model: 'gemini-3.8-flash', reasoningEffort: 'low' }]);

  await apply(strictCtx, { workspacePath: path.join(home, 'workspace') });
  const res = await facade.setChatModel('private', 'owner_wx', { provider: 'google', model: 'gemini-3.6-flash', reasoningEffort: 'medium' });
  assert.equal(res.ok, true);
  assert.equal(res.appliedToSession, true);
  assert.equal(res.pendingSession, false);
  assert.equal(resolveConfigCalls, 3);
  assert.equal(globalSelectCalls, 0);
  assert.deepEqual(selectedCalls.at(-1), { provider: 'google', model: 'gemini-3.6-flash', reasoningEffort: 'medium' });
  const ownerPeer = facade.managementSnapshot().peers.find(p => p.chatId === 'owner_wx');
  assert.deepEqual(ownerPeer.defaultModel, { provider: 'google', model: 'gemini-3.6-flash', reasoningEffort: 'medium' });
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Ledger } from '../src/delivery/ledger.js';
import { ChatRegistry } from '../src/delivery/chat-registry.js';
import { createTransportServer } from '../src/delivery/transport-server.js';
import { WechatMemoryBoundary } from '../src/adapters/wechat/memory-boundary.js';
import { TextDispatcher } from '../src/harness/text-dispatcher.js';
import { TelemetryTracker } from '../src/host/telemetry.js';
import { IdentityService } from '../src/core/identity.js';
import { MemoryPolicy } from '../src/core/policy.js';
import { MemoryStore } from '../src/memory/store.js';
import { MemoryRetrieval } from '../src/memory/retrieval.js';
import { MemoryCoordinator } from '../src/memory/coordinator.js';
import { PersonaService } from '../src/agent/persona-service.js';

test('全链路集成：真实政策边界 + 群分层/漏斗 + 收尾冷却不拦@ + 紧凑人设 + /claim结构化故障遥测', async t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'yuyu-core-integ-'));
  const ledger = new Ledger(path.join(dir, 'host.sqlite'));
  const transportFile = path.join(dir, 'transport.sqlite');
  const transportDb = new DatabaseSync(transportFile);
  transportDb.exec('CREATE TABLE observations(source_id TEXT PRIMARY KEY,payload TEXT,hash TEXT)');
  const store = new MemoryStore(path.join(dir, 'memory.sqlite'), path.join(dir, 'revocations.sqlite'), { now: () => 500_000 });
  const identity = new IdentityService(store.journal);
  const policy = new MemoryPolicy({ store, identity });

  let now = 500_000;
  const telemetry = new TelemetryTracker({ file: path.join(dir, 'telemetry.jsonl'), now: () => now });

  const personaDir = path.join(dir, 'persona');
  const personaService = new PersonaService({
    localDir: personaDir,
    service: () => ({
      snapshot: () => ({
        ok: true,
        characterId: 'yuyu',
        revision: 'rev-1',
        text: '【完整人设】我是羽羽，冷静小自恋的魔女。\n\n【语气层】短句、自然。',
        core: '【完整人设】我是羽羽，冷静小自恋的魔女。',
        tone: '【语气层】短句、自然。',
        sceneText: '群聊里简短接话。',
        layers: ['core', 'tone', 'scene'],
        truncated: false,
        style: { emojiLevel: '关', privateMaxChars: 180, groupMaxChars: 100 },
      }),
    }),
  });

  const accountId = 'acc', generation = 'gen';
  const registry = new ChatRegistry({
    ledger,
    accountId,
    generation,
    seeds: [
      { chatType: 'private', chatId: 'master_1', displayName: '主人', isMaster: true, focusPolicy: 'foreground-allowed', replying: true },
      { chatType: 'group', chatId: 'small@chatroom', displayName: '小群', focusPolicy: 'background-only', groupMode: 'regular', replying: true, members: { u1: '小明' } },
      { chatType: 'group', chatId: 'large@chatroom', displayName: '大群', focusPolicy: 'background-only', groupMode: 'regular', replying: true },
    ],
  });
  const boundary = new WechatMemoryBoundary({ ledger, policy, accountId, generation, transportFile });

  const turns = new Map();
  let sSeq = 0;
  let nextHandler = null;
  const sessions = {
    preset: 'yuyu-v3-group',
    async createInWorkspace() { return 'sess-' + (++sSeq); },
    async belongsTo() { return true; },
    async final(_sid, requestId) {
      const item = turns.get(requestId);
      return item ? (item.final ?? { status: 'pending', turnId: item.turnId }) : { status: 'absent' };
    },
    async submit(req) {
      const turnId = 'turn-' + (turns.size + 1);
      const item = { ...req, turnId, final: null };
      turns.set(req.requestId, item);
      if (nextHandler) await nextHandler(item);
    },
    activeTurn(_sid, requestId) { return turns.get(requestId)?.turnId ?? null; },
  };

  const dispatcher = new TextDispatcher({
    ledger,
    sessions,
    regularGroupSessions: sessions,
    workspace: { id: 'ws' },
    accountId,
    generation,
    peers: [],
    registry,
    boundary,
    persona: personaService,
    telemetry,
    groupChat: { enabled: true, continuous: true, freeChatChance: 1, maxBubbles: 3, engagedMinutes: 8 },
    groupPolicy: { enabled: true, smallGroupMaxMembers: 8, activeMessagesPer10Min: 12, overrides: { 'large@chatroom': 'large' } },
    localFilter: { enabled: true, dryRun: false, minTextChars: 2, maxSoftPerMinute: 4 },
    closure: { enabled: true, cooldownMs: 10 * 60_000, requireNoOpenQuestion: true },
    groupToolReplies: true,
    privateToolReplies: true,
    sparseGroupCapture: true,
    deferGroupContext: true,
    batchReplies: true,
    crossTalk: { mode: 'off' },
    signal: new AbortController().signal,
    now: () => now,
  });

  const token = 'synthetic-integ-transport-token-123456';
  const server = await createTransportServer({
    ledger,
    accountId,
    generation,
    token,
    registry,
    boundary,
    groupAdmission: dispatcher.groupAdmission,
    onDeliveryEvent: ev => telemetry.record({ type: 'delivery', ...ev }),
    now: () => now,
  });

  t.after(async () => {
    await server.close();
    store.close();
    transportDb.close();
    ledger.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const makeGroup = (idN, chatId, text, over = {}) => ({
    version: 1,
    accountId,
    generation,
    chatType: 'group',
    chatId,
    senderId: 'u1',
    eventId: 'wxdb:' + idN.toString(16).padStart(64, '0'),
    sourceCursor: JSON.stringify({ shard: 'msg', localId: idN }),
    sentAt: now,
    kind: 'text',
    text,
    ...over,
  });

  // 1. Local filter blocks junk soft sample in small group; large group suppresses soft sample -> only mention passes!
  const junkSample = makeGroup(1, 'small@chatroom', '666', { groupTrigger: 'sample', mentionedSelf: false });
  assert.deepEqual(dispatcher.groupAdmission.admit([junkSample]), []);
  assert.equal(dispatcher.stats().groupChatState['small@chatroom'].lastReason, 'local-filter:junk');

  const largeSoft = makeGroup(2, 'large@chatroom', '大家晚上好呀', { groupTrigger: 'sample', mentionedSelf: false });
  assert.deepEqual(dispatcher.groupAdmission.admit([largeSoft]), []);
  assert.equal(dispatcher.stats().groupChatState['large@chatroom'].lastReason, 'large-group-quiet');

  // 2. Real mention in large group wakes with compact persona layer!
  const largeMention = makeGroup(3, 'large@chatroom', '@羽羽 你看这个', { groupTrigger: 'mention', mentionedSelf: true });
  assert.deepEqual(dispatcher.groupAdmission.admit([largeMention]), [largeMention.eventId]);
  ledger.receive([largeMention], now);
  nextHandler = async turn => {
    dispatcher.groupAction(turn.sessionId, 'send', { messages: ['收到啦', '我看看'] }, { id: 'c1', name: 'yuyu_group_send' });
    turn.final = { status: 'ready', turnId: turn.turnId, text: '' };
  };
  now += 3000;
  await dispatcher.tick();
  await dispatcher.tick();
  const largeOut = ledger.db.prepare('SELECT text FROM outbox WHERE event_id=? ORDER BY bubble').all(largeMention.eventId);
  assert.deepEqual(largeOut.map(r => r.text), ['收到啦', '我看看']);

  // 3. Natural close in small group creates closure cooldown (blocks soft wakes) but real @ bypasses cooldown & reopens!
  now += 10_000;
  const smallAck = makeGroup(4, 'small@chatroom', '好嘞先这样吧', { groupTrigger: 'sample', mentionedSelf: false });
  assert.deepEqual(dispatcher.groupAdmission.admit([smallAck]), [smallAck.eventId]);
  ledger.receive([smallAck], now);
  nextHandler = async turn => {
    const res = dispatcher.groupAction(turn.sessionId, 'close', { summary: '小群约定完事' }, { id: 'c-cl', name: 'yuyu_group_close' });
    assert.equal(res.closed, true);
    turn.final = { status: 'ready', turnId: turn.turnId, text: '' };
  };
  now += 6000;
  await dispatcher.tick();
  await dispatcher.tick();

  now += 20_000;
  const blockedByClosure = makeGroup(5, 'small@chatroom', '今天天气不错哦', { groupTrigger: 'sample', mentionedSelf: false });
  assert.deepEqual(dispatcher.groupAdmission.admit([blockedByClosure]), []);
  assert.equal(dispatcher.stats().groupChatState['small@chatroom'].lastReason, 'closure-cooldown');

  const reopenByMention = makeGroup(6, 'small@chatroom', '@羽羽 又有一件事', { groupTrigger: 'mention', mentionedSelf: true });
  assert.deepEqual(dispatcher.groupAdmission.admit([reopenByMention]), [reopenByMention.eventId]);
  ledger.receive([reopenByMention], now);
  nextHandler = async turn => {
    assert.match(turn.text, /【上一段收尾】.*小群约定完事/u);
    dispatcher.groupAction(turn.sessionId, 'send', { messages: ['说来听听'] }, { id: 'c-s2', name: 'yuyu_group_send' });
    turn.final = { status: 'ready', turnId: turn.turnId, text: '' };
  };
  now += 3000;
  await dispatcher.tick();
  await dispatcher.tick();
  const reopenOut = ledger.db.prepare('SELECT text FROM outbox WHERE event_id=? ORDER BY bubble').all(reopenByMention.eventId);
  assert.deepEqual(reopenOut.map(r => r.text), ['说来听听']);

  // 4. Verify PersonaService compact mode works cleanly when tone exists
  const compactSess = personaService.beginTurn('large-compact', 'wechat-group', 't-compact', { mode: 'compact' });
  assert.equal(compactSess.mode, 'compact');
  assert.doesNotMatch(compactSess.text, /【完整人设】/u);
  assert.match(compactSess.text, /【语气层】/u);

  // 5. Simulate /claim failure when a tracked source dependency cannot be proven -> verifies structured outbox.result JSON + telemetry failure entry!
  ledger.db.prepare('INSERT INTO core_wechat_sources VALUES (?,?)').run(largeMention.eventId, 'wxdb:' + 'f'.repeat(64));
  const claimRes = await fetch(server.url + '/claim', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    body: JSON.stringify({ version: 1, accountId, generation }),
  });
  assert.equal(claimRes.status, 200);
  assert.equal((await claimRes.json()).command, null);
  const droppedRow = ledger.db.prepare("SELECT status,result FROM outbox WHERE event_id=? AND bubble=0").get(largeMention.eventId);
  assert.equal(droppedRow.status, 'failed');
  assert.equal(JSON.parse(droppedRow.result).code, 'memory-boundary-check-failed');

  const sum = telemetry.summary(now);
  assert.ok(sum.wakes.total >= 3);
  assert.ok(sum.outcomes.closed >= 1);
  assert.ok(sum.outcomes.failed >= 1);
  assert.ok(sum.localFilter.dropped >= 1);
});

test('Fix 1: 群收尾摘要随来源撤回与旧表迁移 fail-closed，maybeRotate 不泄漏已撤回摘要', async t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'yuyu-closure-rev-'));
  const legacyFile = path.join(dir, 'legacy-host.sqlite');
  const legacyDb = new DatabaseSync(legacyFile);
  legacyDb.exec(`
    CREATE TABLE conversation_closure(
      binding_key TEXT PRIMARY KEY,
      chat_type TEXT NOT NULL,
      chat_id TEXT NOT NULL,
      closed_at INTEGER NOT NULL,
      cooldown_until INTEGER,
      reason TEXT,
      summary TEXT,
      next_opening TEXT,
      reopened_at INTEGER,
      reopen_reason TEXT
    );
    INSERT INTO conversation_closure VALUES('legacy-key','group','g1@chatroom',1000,999999,'done','旧秘密收尾','旧开场',NULL,NULL);
    PRAGMA user_version=6;
  `);
  legacyDb.close();

  const migratedLedger = new Ledger(legacyFile);
  const cols = migratedLedger.db.prepare('PRAGMA table_info(conversation_closure)').all().map(c => c.name);
  assert.equal(migratedLedger.db.prepare('PRAGMA user_version').get().user_version, 6);
  for (const col of ['event_id', 'policy_revision', 'session_id', 'source_ids']) {
    assert.ok(cols.includes(col), '迁移后应包含列 ' + col);
  }
  migratedLedger.close();

  const ledger = new Ledger(path.join(dir, 'host.sqlite'));
  const transportFile = path.join(dir, 'transport.sqlite');
  const tdb = new DatabaseSync(transportFile);
  tdb.exec('CREATE TABLE observations(source_id TEXT PRIMARY KEY,payload TEXT,hash TEXT)');
  const store = new MemoryStore(path.join(dir, 'm.sqlite'), path.join(dir, 'r.sqlite'), { now: () => 500_000 });
  const identity = new IdentityService(store.journal);
  const policy = new MemoryPolicy({ store, identity });
  const accountId = 'acc', generation = 'gen';
  const registry = new ChatRegistry({
    ledger, accountId, generation,
    seeds: [
      { chatType: 'group', chatId: 'g1@chatroom', displayName: '小群1', focusPolicy: 'background-only', groupMode: 'regular', replying: true, members: { u1: '小明' } },
      { chatType: 'group', chatId: 'g2@chatroom', displayName: '小群2', focusPolicy: 'background-only', groupMode: 'regular', replying: true, members: { u1: '小红' } },
    ],
  });
  const boundary = new WechatMemoryBoundary({ ledger, policy, accountId, generation, transportFile });
  let now = 500_000, sSeq = 0, nextHandler = null;
  const turns = new Map();
  const sessions = {
    preset: 'yuyu-v3-group',
    async createInWorkspace() { return 'sess-' + (++sSeq); },
    async belongsTo() { return true; },
    async repairHistory() { return []; },
    async final(_sid, requestId) { const i = turns.get(requestId); return i ? (i.final ?? { status: 'pending', turnId: i.turnId }) : { status: 'absent' }; },
    async submit(req) { const turnId = 'turn-' + (turns.size + 1); const i = { ...req, turnId, final: null }; turns.set(req.requestId, i); if (nextHandler) await nextHandler(i); },
    activeTurn(_sid, requestId) { return turns.get(requestId)?.turnId ?? null; },
  };
  const dispatcher = new TextDispatcher({
    ledger, sessions, regularGroupSessions: sessions, workspace: { id: 'ws' },
    accountId, generation, peers: [], registry, boundary,
    groupChat: { enabled: true, continuous: true, freeChatChance: 1, maxBubbles: 3, engagedMinutes: 8 },
    closure: { enabled: true, cooldownMs: 600_000, requireNoOpenQuestion: true },
    sessionRotation: { enabled: true, maxTurns: 1, maxChars: 60_000, summaryEvery: 1 },
    groupToolReplies: true,
    sparseGroupCapture: false,
    crossTalk: { mode: 'off' },
    signal: new AbortController().signal,
    now: () => now,
  });

  t.after(() => {
    store.close();
    tdb.close();
    ledger.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const mk = (idN, chatId, text, over = {}) => ({
    version: 1, accountId, generation, chatType: 'group', chatId, senderId: 'u1',
    eventId: 'wxdb:' + idN.toString(16).padStart(64, '0'),
    sourceCursor: JSON.stringify({ shard: 'msg', localId: idN }),
    sentAt: now, kind: 'text', text, ...over,
  });

  // Case 1: Close g1, then revoke closed message BEFORE reopening -> next turn must fail closed and NOT see summary!
  const m1 = mk(1, 'g1@chatroom', '@羽羽 先说到这吧，周六暗号老鹰', { mentionedSelf: true });
  ledger.receive([m1], now);
  nextHandler = async turn => {
    const res = dispatcher.groupAction(turn.sessionId, 'close', { summary: '群友约了周六暗号老鹰', nextOpening: '问问老鹰暗号准备得咋样' }, { id: 'c1', name: 'yuyu_group_close' });
    assert.equal(res.closed, true);
    turn.final = { status: 'ready', turnId: turn.turnId, text: '' };
  };
  now += 1000; await dispatcher.tick(); await dispatcher.tick();

  policy.revokeWechatSource(m1.eventId);

  now += 2000;
  const m2 = mk(2, 'g1@chatroom', '@羽羽 我又来了', { mentionedSelf: true });
  ledger.receive([m2], now);
  let m2Text = '';
  nextHandler = async turn => {
    m2Text = turn.text;
    dispatcher.groupAction(turn.sessionId, 'send', { text: '在呢' }, { id: 'c2', name: 'yuyu_group_send' });
    turn.final = { status: 'ready', turnId: turn.turnId, text: '' };
  };
  await dispatcher.tick(); await dispatcher.tick();
  assert.doesNotMatch(m2Text, /【上一段收尾】|老鹰暗号/u);

  // Case 2: Legacy unverified row on g1 (no event_id / policy_revision) must also fail closed!
  ledger.recordClosure({
    bindingKey: ledger.db.prepare("SELECT binding_key FROM conversation_bindings WHERE chat_id='g1@chatroom'").get().binding_key,
    chatType: 'group', chatId: 'g1@chatroom', closedAt: now, cooldownUntil: null,
    summary: '无溯源的遗留收尾', nextOpening: '遗留开场',
  });
  now += 1000;
  const m3 = mk(3, 'g1@chatroom', '@羽羽 再看看', { mentionedSelf: true });
  ledger.receive([m3], now);
  let m3Text = '';
  nextHandler = async turn => {
    m3Text = turn.text;
    dispatcher.groupAction(turn.sessionId, 'send', { text: '好' }, { id: 'c3', name: 'yuyu_group_send' });
    turn.final = { status: 'ready', turnId: turn.turnId, text: '' };
  };
  await dispatcher.tick(); await dispatcher.tick();
  assert.doesNotMatch(m3Text, /无溯源的遗留收尾|遗留开场/u);

  // Case 3: g2 builds 2 turns so maybeRotate triggers; verified closure is folded when unrevoked, blocked when revoked!
  const g2a = mk(10, 'g2@chatroom', '@羽羽 第一句', { mentionedSelf: true });
  ledger.receive([g2a], now);
  nextHandler = async turn => {
    dispatcher.groupAction(turn.sessionId, 'send', { text: '一' }, { id: 'c10', name: 'yuyu_group_send' });
    turn.final = { status: 'ready', turnId: turn.turnId, text: '' };
  };
  now += 1000; await dispatcher.tick(); await dispatcher.tick();

  const g2b = mk(11, 'g2@chatroom', '@羽羽 好嘞晚安', { mentionedSelf: true });
  ledger.receive([g2b], now);
  nextHandler = async turn => {
    dispatcher.groupAction(turn.sessionId, 'close', { summary: '小群2秘密收尾' }, { id: 'c11', name: 'yuyu_group_close' });
    turn.final = { status: 'ready', turnId: turn.turnId, text: '' };
  };
  now += 1000; await dispatcher.tick(); await dispatcher.tick();

  // Revoke g2b before next turn rotates g2 (maxTurns=1 -> usage.turns=2 > 1)
  policy.revokeWechatSource(g2b.eventId);
  now += 1000;
  const g2c = mk(12, 'g2@chatroom', '@羽羽 早', { mentionedSelf: true });
  ledger.receive([g2c], now);
  let g2cText = '';
  nextHandler = async turn => {
    g2cText = turn.text;
    dispatcher.groupAction(turn.sessionId, 'send', { text: '早' }, { id: 'c12', name: 'yuyu_group_send' });
    turn.final = { status: 'ready', turnId: turn.turnId, text: '' };
  };
  await dispatcher.tick(); await dispatcher.tick();
  assert.doesNotMatch(g2cText, /小群2秘密收尾|【上一段收尾】/u);
});

test('Fix 4 & 5: 群聊连发「问句+嗯嗯」拒绝 yuyu_group_close，关闭自然收尾后硬拒绝并隐去提示', async t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'yuyu-grp-c30-'));
  const ledger = new Ledger(path.join(dir, 'host.sqlite'));
  const accountId = 'acc', generation = 'gen';
  let now = 500_000, sSeq = 0, nextHandler = null;
  const turns = new Map();
  const sessions = {
    preset: 'yuyu-v3-group',
    async createInWorkspace() { return 'sess-' + (++sSeq); },
    async belongsTo() { return true; },
    async final(_sid, requestId) { const i = turns.get(requestId); return i ? (i.final ?? { status: 'pending', turnId: i.turnId }) : { status: 'absent' }; },
    async submit(req) { const turnId = 'turn-' + (turns.size + 1); const i = { ...req, turnId, final: null }; turns.set(req.requestId, i); if (nextHandler) await nextHandler(i); },
    activeTurn(_sid, requestId) { return turns.get(requestId)?.turnId ?? null; },
  };
  const peers = [
    { chatType: 'group', chatId: 'g@chatroom', displayName: '测试群', focusPolicy: 'background-only', groupMode: 'regular', replying: true, members: { u1: '甲' } },
    { chatType: 'group', chatId: 'g-disabled@chatroom', displayName: '关闭收尾群', focusPolicy: 'background-only', groupMode: 'regular', replying: true, members: { u1: '甲' } },
  ];
  t.after(() => { ledger.close(); rmSync(dir, { recursive: true, force: true }); });

  const mk = (idN, text, over = {}) => ({
    version: 1, accountId, generation, chatType: 'group', chatId: 'g@chatroom', senderId: 'u1',
    eventId: 'wxdb:' + idN.toString(16).padStart(64, '0'),
    sourceCursor: JSON.stringify({ shard: 'msg', localId: idN }),
    sentAt: now, kind: 'text', text, groupTrigger: 'sample', mentionedSelf: false, ...over,
  });

  // 1. Batched [question, ack] refuses yuyu_group_close
  const d1 = new TextDispatcher({
    ledger, sessions, regularGroupSessions: sessions, workspace: { id: 'ws' },
    accountId, generation, peers, groupToolReplies: true, batchReplies: true, sparseGroupCapture: true, deferGroupContext: true,
    groupChat: { enabled: true, continuous: false, freeChatChance: 1, maxBubbles: 3, engagedMinutes: 8 },
    closure: { enabled: true, requireNoOpenQuestion: true },
    crossTalk: { mode: 'off' }, signal: new AbortController().signal, now: () => now,
  });
  const m1 = mk(1, '明天几点去？');
  const m2 = mk(2, '嗯嗯', { sentAt: now + 10, groupTrigger: 'context', groupAnchorId: m1.eventId });
  assert.deepEqual(d1.groupAdmission.admit([m1]), [m1.eventId]);
  ledger.receive([m1], now);
  ledger.receive([m2], now + 10);
  ledger.db.prepare("UPDATE inbox SET state='ignored' WHERE event_id=?").run(m2.eventId);
  now += 20_000;
  let closeRes = null;
  let turnMessagesSeen = '';
  nextHandler = async turn => {
    turnMessagesSeen = turn.text;
    assert.doesNotMatch(turn.text, /yuyu_group_close/u);
    closeRes = d1.groupAction(turn.sessionId, 'close', { reason: 'done' }, { id: 'c1', name: 'yuyu_group_close' });
    d1.groupAction(turn.sessionId, 'send', { text: '两点半呀' }, { id: 'c2', name: 'yuyu_group_send' });
    turn.final = { status: 'ready', turnId: turn.turnId, text: '' };
  };
  await d1.tick(); await d1.tick();
  assert.match(turnMessagesSeen, /明天几点去？[\s\S]*嗯嗯/u);
  assert.equal(closeRes?.refused, true);
  assert.equal(closeRes?.reason, 'open-question');

  // 2. Disabled closure hard-refuses yuyu_group_close & omits from describe()
  const d2 = new TextDispatcher({
    ledger, sessions, regularGroupSessions: sessions, workspace: { id: 'ws' },
    accountId, generation, peers, groupToolReplies: true, sparseGroupCapture: true, deferGroupContext: true,
    groupChat: { enabled: true, continuous: true, freeChatChance: 1, maxBubbles: 3, engagedMinutes: 8 },
    closure: { enabled: false },
    crossTalk: { mode: 'off' }, signal: new AbortController().signal, now: () => now,
  });
  now += 1000;
  const m3 = mk(3, '好嘞今天先这样吧', { chatId: 'g-disabled@chatroom' });
  assert.deepEqual(d2.groupAdmission.admit([m3]), [m3.eventId]);
  ledger.receive([m3], now);
  let disabledRes = null;
  nextHandler = async turn => {
    assert.doesNotMatch(d2.describe(turn.sessionId), /yuyu_group_close/u);
    disabledRes = d2.groupAction(turn.sessionId, 'close', { reason: 'bye' }, { id: 'c3', name: 'yuyu_group_close' });
    d2.groupAction(turn.sessionId, 'send', { text: '拜拜' }, { id: 'c4', name: 'yuyu_group_send' });
    turn.final = { status: 'ready', turnId: turn.turnId, text: '' };
  };
  await d2.tick(); await d2.tick();
  assert.equal(disabledRes?.refused, true);
  assert.equal(disabledRes?.reason, 'closure-disabled');
});

test('Fix 1/3/4 (core.31): 图片收尾不阻断下一条文字/claim，撤回原消息立即解除冷却，重复回执不双计遥测', async t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'yuyu-c31-integ-'));
  const ledger = new Ledger(path.join(dir, 'host.sqlite'));
  const transportFile = path.join(dir, 'transport.sqlite');
  const tdb = new DatabaseSync(transportFile);
  tdb.exec('CREATE TABLE observations(source_id TEXT PRIMARY KEY,payload TEXT,hash TEXT)');
  const store = new MemoryStore(path.join(dir, 'm.sqlite'), path.join(dir, 'r.sqlite'), { now: () => 500_000 });
  const policy = new MemoryPolicy({ store, identity: new IdentityService(store.journal) });

  let now = 500_000;
  const telemetry = new TelemetryTracker({ file: path.join(dir, 'telemetry.jsonl'), now: () => now });
  const accountId = 'acc', generation = 'gen';
  const registry = new ChatRegistry({
    ledger, accountId, generation,
    seeds: [
      { chatType: 'private', chatId: 'master_1', displayName: '主人', isMaster: true, focusPolicy: 'foreground-allowed', replying: true },
      { chatType: 'group', chatId: 'g@chatroom', displayName: '核验群', focusPolicy: 'background-only', groupMode: 'regular', replying: true, members: { u1: '甲', u2: '乙' } },
    ],
  });
  const boundary = new WechatMemoryBoundary({ ledger, policy, accountId, generation, transportFile });
  const turns = new Map();
  let sSeq = 0, nextHandler = null;
  const sessions = {
    preset: 'yuyu-v3',
    async createInWorkspace() { return 'sess-' + (++sSeq); },
    async belongsTo() { return true; },
    async repairHistory() { return []; },
    async final(_sid, requestId) { const i = turns.get(requestId); return i ? (i.final ?? { status: 'pending', turnId: i.turnId }) : { status: 'absent' }; },
    async submit(req) { const turnId = 'turn-' + (turns.size + 1); const i = { ...req, turnId, final: null }; turns.set(req.requestId, i); if (nextHandler) await nextHandler(i); },
    activeTurn(_sid, requestId) { return turns.get(requestId)?.turnId ?? null; },
  };
  const dispatcher = new TextDispatcher({
    ledger, sessions, regularGroupSessions: sessions, workspace: { id: 'ws' },
    accountId, generation, peers: [], registry, boundary, telemetry,
    groupChat: { enabled: true, continuous: false, freeChatChance: 1, maxBubbles: 3, engagedMinutes: 8 },
    closure: { enabled: true, cooldownMs: 20 * 60_000, requireNoOpenQuestion: true },
    groupToolReplies: true, privateToolReplies: true, sparseGroupCapture: true, deferGroupContext: true, batchReplies: true,
    crossTalk: { mode: 'off' }, signal: new AbortController().signal, now: () => now,
  });
  const token = 'synthetic-c31-integ-transport-token-123456';
  const server = await createTransportServer({
    ledger, accountId, generation, token, registry, boundary,
    groupAdmission: dispatcher.groupAdmission,
    onDeliveryEvent: ev => telemetry.record({ type: 'delivery', ...ev }),
    now: () => now,
  });
  t.after(async () => {
    await server.close();
    store.close();
    tdb.close();
    ledger.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const post = (route, body) => fetch(server.url + route, {
    method: 'POST',
    headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    body: JSON.stringify({ version: 1, accountId, generation, ...body }),
  }).then(async r => ({ status: r.status, data: await r.json() }));

  // 1. Fix 1: Image turn closes private conversation; next text turn must NOT inherit unprovable image dep & must claim cleanly!
  const imgEvt = {
    version: 1, accountId, generation, chatType: 'private', chatId: 'master_1', senderId: 'master_1',
    eventId: 'wxdb:' + (1).toString(16).padStart(64, '0'),
    sourceCursor: JSON.stringify({ shard: 'msg', localId: 1 }),
    sentAt: now, kind: 'image', text: '[图片]', media: { error: 'fixture' },
  };
  ledger.receive([imgEvt], now);
  nextHandler = async turn => {
    const res = dispatcher.privateAction(turn.sessionId, 'close', { reason: 'img-end', summary: '看了张猫咪图', nextOpening: '问问猫名' }, { id: 'c1', name: 'yuyu_private_close' });
    assert.equal(res.closed, true);
    turn.final = { status: 'ready', turnId: turn.turnId, text: '' };
  };
  now += 1000; await dispatcher.tick(); await dispatcher.tick();

  const txtEvt = {
    version: 1, accountId, generation, chatType: 'private', chatId: 'master_1', senderId: 'master_1',
    eventId: 'wxdb:' + (2).toString(16).padStart(64, '0'),
    sourceCursor: JSON.stringify({ shard: 'msg', localId: 2 }),
    sentAt: now, kind: 'text', text: '今天天气不错',
  };
  ledger.receive([txtEvt], now);
  now += 5000;
  let txtPrompt = '';
  nextHandler = async turn => {
    txtPrompt = turn.text;
    dispatcher.privateAction(turn.sessionId, 'send', { text: '确实挺暖和的' }, { id: 'c2', name: 'yuyu_private_send' });
    turn.final = { status: 'ready', turnId: turn.turnId, text: '' };
  };
  await dispatcher.tick(); await dispatcher.tick();
  assert.doesNotMatch(txtPrompt, /【上一段收尾】|猫咪图|问问猫名/u);
  const trackedDeps = ledger.db.prepare('SELECT source_id FROM core_wechat_sources WHERE event_id=?').all(txtEvt.eventId).map(r => r.source_id);
  assert.equal(trackedDeps.includes(imgEvt.eventId), false, '图片主事件不得进入下一轮出站依赖');

  const claimed = await post('/claim', {});
  assert.equal(claimed.status, 200);
  assert.equal(claimed.data.command?.text, '确实挺暖和的');
  const cmd1 = claimed.data.command;

  // 2. Fix 4: Duplicate receipt delivery (confirmed) increments telemetry only ONCE!
  const exec1 = await post('/executing', { commandId: cmd1.commandId, leaseId: cmd1.leaseId });
  assert.equal(exec1.status, 200);
  const receiptBody = {
    receipt: {
      commandId: cmd1.commandId,
      leaseId: cmd1.leaseId,
      status: 'confirmed',
      evidence: {
        kind: 'observed-self-message',
        messageId: 'wxdb:' + (99).toString(16).padStart(64, '0'),
        accountId, generation, chatType: 'private', chatId: 'master_1',
        text: '确实挺暖和的', observedAt: now + 50,
      },
    },
  };
  const r1 = await post('/receipts', receiptBody);
  const r2 = await post('/receipts', receiptBody);
  assert.equal(r1.status, 200);
  assert.equal(r1.data.duplicate, false);
  assert.equal(r2.status, 200);
  assert.equal(r2.data.duplicate, true);
  assert.equal(telemetry.summary(now).outcomes.confirmed, 1);
  assert.equal(telemetry.summary(now).outcomes.sent, 1);

  // Duplicate failed receipt also counts failed only ONCE
  const txtEvt2 = {
    version: 1, accountId, generation, chatType: 'private', chatId: 'master_1', senderId: 'master_1',
    eventId: 'wxdb:' + (3).toString(16).padStart(64, '0'),
    sourceCursor: JSON.stringify({ shard: 'msg', localId: 3 }),
    sentAt: now, kind: 'text', text: '再发一句',
  };
  ledger.receive([txtEvt2], now);
  now += 5000;
  nextHandler = async turn => {
    dispatcher.privateAction(turn.sessionId, 'send', { text: '好的呀' }, { id: 'c3', name: 'yuyu_private_send' });
    turn.final = { status: 'ready', turnId: turn.turnId, text: '' };
  };
  await dispatcher.tick(); await dispatcher.tick();
  const cmd2 = (await post('/claim', {})).data.command;
  assert.equal(cmd2?.text, '好的呀');
  await post('/executing', { commandId: cmd2.commandId, leaseId: cmd2.leaseId });
  const failBody = { receipt: { commandId: cmd2.commandId, leaseId: cmd2.leaseId, status: 'failed' } };
  const f1 = await post('/receipts', failBody);
  const f2 = await post('/receipts', failBody);
  assert.equal(f1.data.duplicate, false);
  assert.equal(f2.data.duplicate, true);
  assert.equal(telemetry.summary(now).outcomes.failed, 1);

  // 3. Fix 3: Group closure cooldown must clear immediately once closed source is revoked!
  now += 10_000;
  const makeGrp = (idN, senderId, text, over = {}) => ({
    version: 1, accountId, generation, chatType: 'group', chatId: 'g@chatroom', senderId,
    eventId: 'wxdb:' + idN.toString(16).padStart(64, '0'),
    sourceCursor: JSON.stringify({ shard: 'msg', localId: idN }),
    sentAt: now, kind: 'text', text, groupTrigger: 'sample', mentionedSelf: false, ...over,
  });
  const gClose = makeGrp(20, 'u1', '好嘞先各自忙吧');
  assert.deepEqual(dispatcher.groupAdmission.admit([gClose]), [gClose.eventId]);
  ledger.receive([gClose], now);
  let closedCalled = false;
  nextHandler = async turn => {
    const res = dispatcher.groupAction(turn.sessionId, 'close', { summary: '群聊收尾' }, { id: 'cg-cl', name: 'yuyu_group_close' });
    assert.equal(res.closed, true);
    closedCalled = true;
    turn.final = { status: 'ready', turnId: turn.turnId, text: '' };
  };
  now += 20_000; await dispatcher.tick(); await dispatcher.tick();
  assert.equal(closedCalled, true);

  now += 20_000;
  const blocked = makeGrp(21, 'u1', '顺便聊聊晚饭吃什么');
  assert.deepEqual(dispatcher.groupAdmission.admit([blocked]), []);
  assert.equal(dispatcher.stats().groupChatState['g@chatroom'].lastReason, 'closure-cooldown');

  policy.revokeWechatSource(gClose.eventId);
  now += 1000;
  const afterRevoke = makeGrp(22, 'u1', '换个话题聊聊晚饭吧');
  assert.deepEqual(dispatcher.groupAdmission.admit([afterRevoke]), [afterRevoke.eventId]);
  assert.notEqual(dispatcher.stats().groupChatState['g@chatroom'].lastReason, 'closure-cooldown');

  // 4. Fix 2 end-to-end in group batch: u1 asks + u2 says 不用了 -> refuses close!
  now += 20 * 60_000;
  const qU1 = makeGrp(30, 'u1', '明天几点去？');
  const rU2 = makeGrp(31, 'u2', '不用了', { sentAt: now + 10, groupTrigger: 'context', groupAnchorId: qU1.eventId });
  assert.deepEqual(dispatcher.groupAdmission.admit([qU1]), [qU1.eventId]);
  ledger.receive([qU1], now);
  ledger.receive([rU2], now + 10);
  ledger.db.prepare("UPDATE inbox SET state='ignored' WHERE event_id=?").run(rU2.eventId);
  now += 20_000;
  let crossSpeakerClose = null;
  nextHandler = async turn => {
    crossSpeakerClose = dispatcher.groupAction(turn.sessionId, 'close', { reason: 'done' }, { id: 'c-x', name: 'yuyu_group_close' });
    dispatcher.groupAction(turn.sessionId, 'send', { text: '明天两点半呀' }, { id: 'c-xs', name: 'yuyu_group_send' });
    turn.final = { status: 'ready', turnId: turn.turnId, text: '' };
  };
  await dispatcher.tick(); await dispatcher.tick();
  assert.equal(crossSpeakerClose?.refused, true);
  assert.equal(crossSpeakerClose?.reason, 'open-question');
});

test('Fix P2 (3.2.3): yuyu_group_wait 等待期间读到新提问或点名，yuyu_group_close 必须拒绝收尾', async t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'yuyu-grp-wait-close-'));
  const ledger = new Ledger(path.join(dir, 'host.sqlite'));
  const transportFile = path.join(dir, 'transport.sqlite');
  const tdb = new DatabaseSync(transportFile);
  tdb.exec('CREATE TABLE observations(source_id TEXT PRIMARY KEY,payload TEXT,hash TEXT)');
  const store = new MemoryStore(path.join(dir, 'm.sqlite'), path.join(dir, 'r.sqlite'), { now: () => 500_000 });
  const policy = new MemoryPolicy({ store, identity: new IdentityService(store.journal) });

  let now = 500_000;
  const accountId = 'acc', generation = 'gen';
  const registry = new ChatRegistry({
    ledger, accountId, generation,
    seeds: ['g1@chatroom', 'g2@chatroom', 'g3@chatroom'].map(chatId => ({
      chatType: 'group', chatId, displayName: chatId, focusPolicy: 'background-only', groupMode: 'regular', replying: true,
      members: { u1: '甲', u2: '乙', u3: '丙' },
    })),
  });
  const boundary = new WechatMemoryBoundary({ ledger, policy, accountId, generation, transportFile });
  const turns = new Map();
  let sSeq = 0, nextHandler = null;
  const sessions = {
    preset: 'yuyu-v3-group',
    async createInWorkspace() { return 'sess-' + (++sSeq); },
    async belongsTo() { return true; },
    async repairHistory() { return []; },
    async final(_sid, requestId) { const i = turns.get(requestId); return i ? (i.final ?? { status: 'pending', turnId: i.turnId }) : { status: 'absent' }; },
    async submit(req) { const turnId = 'turn-' + (turns.size + 1); const i = { ...req, turnId, final: null }; turns.set(req.requestId, i); if (nextHandler) await nextHandler(i); },
    activeTurn(_sid, requestId) { return turns.get(requestId)?.turnId ?? null; },
  };
  const dispatcher = new TextDispatcher({
    ledger, sessions, regularGroupSessions: sessions, workspace: { id: 'ws' },
    accountId, generation, peers: [], registry, boundary,
    groupChat: { enabled: true, continuous: true, freeChatChance: 1, maxBubbles: 3, engagedMinutes: 8 },
    closure: { enabled: true, cooldownMs: 600_000, requireNoOpenQuestion: true },
    groupToolReplies: true, sparseGroupCapture: true, deferGroupContext: true,
    crossTalk: { mode: 'off' }, signal: new AbortController().signal, now: () => now,
  });
  t.after(() => { store.close(); tdb.close(); ledger.close(); rmSync(dir, { recursive: true, force: true }); });

  const eid = n => 'wxdb:' + n.toString(16).padStart(64, '0');
  const makeGrp = (idN, chatId, senderId, text, over = {}) => ({
    version: 1, accountId, generation, chatType: 'group', chatId, senderId,
    eventId: eid(idN),
    sourceCursor: JSON.stringify({ shard: 'msg', localId: idN }),
    sentAt: now, kind: 'text', text, groupTrigger: 'sample', mentionedSelf: false, ...over,
  });
  const putObs = (idN, chatId, senderId, text, sentAt, extra = {}) => {
    const payload = {
      sourceId: eid(idN), accountId, generation, chatType: 'group', chatId, senderId,
      disposition: 'text', sourceType: '文本',
      sourceCursor: JSON.stringify({ shard: 'msg', localId: idN }),
      sentAt, text, ...extra,
    };
    tdb.prepare('INSERT INTO observations VALUES (?,?,?)').run(eid(idN), JSON.stringify(payload), 'h' + idN);
  };

  // Turn 1: non-question m1 waits -> u2 asks a new question m2 -> close MUST refuse; u3 says 不用了 -> STILL refuses!
  const m1 = makeGrp(101, 'g1@chatroom', 'u1', '好嘞先这样吧');
  assert.deepEqual(dispatcher.groupAdmission.admit([m1]), [m1.eventId]);
  ledger.receive([m1], now);
  let closeRefuse1 = null, closeRefuse2 = null;
  nextHandler = async turn => {
    putObs(102, 'g1@chatroom', 'u2', '等等，明天几点去？', now + 50);
    now += 100;
    const w1 = await dispatcher.groupAction(turn.sessionId, 'wait', { seconds: 1 }, { id: 'cw1', name: 'yuyu_group_wait' });
    assert.equal(w1.items.length, 1);
    assert.equal(w1.items[0].text, '等等，明天几点去？');

    closeRefuse1 = dispatcher.groupAction(turn.sessionId, 'close', { reason: 'done', summary: 'ended' }, { id: 'cc1', name: 'yuyu_group_close' });

    putObs(103, 'g1@chatroom', 'u3', '不用了', now + 50);
    now += 100;
    const w2 = await dispatcher.groupAction(turn.sessionId, 'wait', { seconds: 1 }, { id: 'cw2', name: 'yuyu_group_wait' });
    assert.equal(w2.items.length, 1);

    closeRefuse2 = dispatcher.groupAction(turn.sessionId, 'close', { reason: 'done', summary: 'ended' }, { id: 'cc2', name: 'yuyu_group_close' });
    dispatcher.groupAction(turn.sessionId, 'send', { text: '明天两点半集合' }, { id: 'cs1', name: 'yuyu_group_send' });
    turn.final = { status: 'ready', turnId: turn.turnId, text: '' };
  };
  await dispatcher.tick(); await dispatcher.tick();
  assert.equal(closeRefuse1?.refused, true);
  assert.equal(closeRefuse1?.reason, 'open-question');
  assert.equal(closeRefuse2?.refused, true);
  assert.equal(closeRefuse2?.reason, 'open-question');
  assert.equal(ledger.db.prepare('SELECT text FROM outbox WHERE event_id=?').get(m1.eventId).text, '明天两点半集合');
  assert.equal(dispatcher.groupWaitedMessages.size, 0, '回合完成后应清理 groupWaitedMessages');

  // Turn 2: wait sees u2 ask + u2 retract same speaker -> close succeeds and cleans up!
  now += 5000;
  const m4 = makeGrp(201, 'g2@chatroom', 'u1', '行吧那散了');
  assert.deepEqual(dispatcher.groupAdmission.admit([m4]), [m4.eventId]);
  ledger.receive([m4], now);
  let closeRetracted = null;
  nextHandler = async turn => {
    putObs(202, 'g2@chatroom', 'u2', '帮我看下', now + 50);
    now += 100;
    await dispatcher.groupAction(turn.sessionId, 'wait', { seconds: 1 }, { id: 'cw3', name: 'yuyu_group_wait' });
    putObs(203, 'g2@chatroom', 'u2', '算了', now + 50);
    now += 100;
    await dispatcher.groupAction(turn.sessionId, 'wait', { seconds: 1 }, { id: 'cw4', name: 'yuyu_group_wait' });
    closeRetracted = dispatcher.groupAction(turn.sessionId, 'close', { reason: 'retracted', summary: '已撤回' }, { id: 'cc3', name: 'yuyu_group_close' });
    turn.final = { status: 'ready', turnId: turn.turnId, text: '' };
  };
  await dispatcher.tick(); await dispatcher.tick();
  assert.equal(closeRetracted?.closed, true);
  assert.equal(dispatcher.groupWaitedMessages.size, 0);

  // Turn 3: wait sees quoteToSelf=true direct call even without '?' -> close MUST refuse!
  now += 5000;
  const m7 = makeGrp(301, 'g3@chatroom', 'u1', '我先下了');
  assert.deepEqual(dispatcher.groupAdmission.admit([m7]), [m7.eventId]);
  ledger.receive([m7], now);
  let quoteRefuse = null;
  nextHandler = async turn => {
    putObs(302, 'g3@chatroom', 'u2', '你刚才那句不错', now + 50, {
      isQuote: true, quotedSourceId: eid(99), quotedSenderId: accountId, quoteToSelf: true,
    });
    now += 100;
    await dispatcher.groupAction(turn.sessionId, 'wait', { seconds: 1 }, { id: 'cw5', name: 'yuyu_group_wait' });
    quoteRefuse = dispatcher.groupAction(turn.sessionId, 'close', { reason: 'done', summary: 'bye' }, { id: 'cc4', name: 'yuyu_group_close' });
    dispatcher.groupAction(turn.sessionId, 'send', { text: '哈哈谢谢' }, { id: 'cs2', name: 'yuyu_group_send' });
    turn.final = { status: 'ready', turnId: turn.turnId, text: '' };
  };
  await dispatcher.tick(); await dispatcher.tick();
  assert.equal(quoteRefuse?.refused, true);
  assert.equal(quoteRefuse?.reason, 'open-question');
  assert.equal(dispatcher.groupWaitedMessages.size, 0);
});

test('Bug 1/2/4 & Perf 2 (3.2.4): observation 真实@保留、wait 优先级8条不截丢、早筛活跃计入降档与来源批量校验', async t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'yuyu-324-integ-'));
  const ledger = new Ledger(path.join(dir, 'host.sqlite'));
  const transportFile = path.join(dir, 'transport.sqlite');
  const tdb = new DatabaseSync(transportFile);
  tdb.exec('CREATE TABLE observations(source_id TEXT PRIMARY KEY,payload TEXT,hash TEXT)');
  const store = new MemoryStore(path.join(dir, 'm.sqlite'), path.join(dir, 'r.sqlite'), { now: () => 500_000 });
  const policy = new MemoryPolicy({ store, identity: new IdentityService(store.journal) });

  let now = 500_000;
  const accountId = 'acc', generation = 'gen';
  const registry = new ChatRegistry({
    ledger, accountId, generation,
    seeds: ['g1@chatroom', 'g2@chatroom', 'g3@chatroom'].map(chatId => ({
      chatType: 'group', chatId, displayName: chatId, focusPolicy: 'background-only', groupMode: 'regular', replying: true,
      members: { u1: '甲', u2: '乙', u3: '丙' },
    })),
  });
  const boundary = new WechatMemoryBoundary({ ledger, policy, accountId, generation, transportFile });
  const turns = new Map();
  let sSeq = 0, nextHandler = null;
  const sessions = {
    preset: 'yuyu-v3-group',
    async createInWorkspace() { return 'sess-' + (++sSeq); },
    async belongsTo() { return true; },
    async repairHistory() { return []; },
    async final(_sid, requestId) { const i = turns.get(requestId); return i ? (i.final ?? { status: 'pending', turnId: i.turnId }) : { status: 'absent' }; },
    async submit(req) { const turnId = 'turn-' + (turns.size + 1); const i = { ...req, turnId, final: null }; turns.set(req.requestId, i); if (nextHandler) await nextHandler(i); },
    activeTurn(_sid, requestId) { return turns.get(requestId)?.turnId ?? null; },
  };
  const dispatcher = new TextDispatcher({
    ledger, sessions, regularGroupSessions: sessions, workspace: { id: 'ws' },
    accountId, generation, peers: [], registry, boundary,
    groupChat: { enabled: true, continuous: true, freeChatChance: 0.5, maxBubbles: 3, engagedMinutes: 8 },
    groupPolicy: { enabled: true, smallGroupMaxMembers: 20, activeMessagesPer10Min: 6 },
    closure: { enabled: true, cooldownMs: 600_000, requireNoOpenQuestion: true },
    groupToolReplies: true, sparseGroupCapture: true, deferGroupContext: true,
    crossTalk: { mode: 'off' }, signal: new AbortController().signal, now: () => now,
  });
  t.after(() => { store.close(); tdb.close(); ledger.close(); rmSync(dir, { recursive: true, force: true }); });

  const eid = (n, hi = '0') => 'wxdb:' + hi.repeat(16) + n.toString(16).padStart(48, '0');
  const makeGrp = (idN, chatId, senderId, text, over = {}, hi = '0') => ({
    version: 1, accountId, generation, chatType: 'group', chatId, senderId,
    eventId: eid(idN, hi),
    sourceCursor: JSON.stringify({ shard: 'msg', localId: idN }),
    sentAt: now, kind: 'text', text, groupTrigger: 'sample', mentionedSelf: false, ...over,
  });
  const putObs = (idN, chatId, senderId, text, sentAt, extra = {}, hi = '0') => {
    const id = eid(idN, hi);
    const payload = {
      sourceId: id, accountId, generation, chatType: 'group', chatId, senderId,
      disposition: 'text', sourceType: '文本',
      sourceCursor: JSON.stringify({ shard: 'msg', localId: idN }),
      sentAt, text, ...extra,
    };
    tdb.prepare('INSERT INTO observations VALUES (?,?,?)').run(id, JSON.stringify(payload), 'h' + idN);
    return id;
  };

  // Bug 1: recentGroupMessages 仅在 payload.mentionedSelf===true 时透出 mentionedSelf，且 wait 期间收到真实@（无问号）阻断收尾
  const obsTrue = putObs(402, 'g1@chatroom', 'u2', '@羽羽 看下通知', now - 10, { mentionedSelf: true });
  const obsFalse = putObs(403, 'g1@chatroom', 'u3', '@羽羽 手敲不算', now - 5);
  const recent = boundary.recentGroupMessages('g1@chatroom', now + 100);
  assert.equal(recent.find(r => r.eventId === obsTrue)?.mentionedSelf, true);
  assert.equal('mentionedSelf' in recent.find(r => r.eventId === obsFalse), false);
  // Perf 2: sourcesExist 单次连接检查全存在/部分缺失
  assert.equal(boundary.sourcesExist([obsTrue, obsFalse]), true);
  assert.equal(boundary.sourcesExist([obsTrue, eid(9999)]), false);

  const m1 = makeGrp(1, 'g1@chatroom', 'u1', '行吧先散了');
  assert.deepEqual(dispatcher.groupAdmission.admit([m1]), [m1.eventId]);
  ledger.receive([m1], now);
  let waitMentionClose = null;
  nextHandler = async turn => {
    putObs(404, 'g1@chatroom', 'u2', '@羽羽 顺便帮忙看下群公告', now + 50, { mentionedSelf: true });
    now += 100;
    const w = await dispatcher.groupAction(turn.sessionId, 'wait', { seconds: 1 }, { id: 'cw-b1', name: 'yuyu_group_wait' });
    assert.equal(w.items[0].mentionedSelf, true);
    waitMentionClose = dispatcher.groupAction(turn.sessionId, 'close', { reason: 'done', summary: 'ended' }, { id: 'cc-b1', name: 'yuyu_group_close' });
    dispatcher.groupAction(turn.sessionId, 'send', { text: '收到我这就看' }, { id: 'cs-b1', name: 'yuyu_group_send' });
    turn.final = { status: 'ready', turnId: turn.turnId, text: '' };
  };
  await dispatcher.tick(); await dispatcher.tick();
  assert.equal(waitMentionClose?.refused, true);
  assert.equal(waitMentionClose?.reason, 'open-question');

  // Bug 2: wait 批量超过 8 条时，早期高优真实@消息不得被 slice(-8) 裁掉
  now += 5000;
  const m2 = makeGrp(2, 'g2@chatroom', 'u1', '我先歇会');
  assert.deepEqual(dispatcher.groupAdmission.admit([m2]), [m2.eventId]);
  ledger.receive([m2], now);
  let selectedWaitItems = null, bug2Close = null;
  nextHandler = async turn => {
    putObs(501, 'g2@chatroom', 'u2', '@羽羽 先看看这条重要通知', now + 10, { mentionedSelf: true });
    for (let i = 2; i <= 10; i++) {
      putObs(500 + i, 'g2@chatroom', 'u3', `闲聊第${i}条`, now + i * 10);
    }
    now += 200;
    const w = await dispatcher.groupAction(turn.sessionId, 'wait', { seconds: 1 }, { id: 'cw-b2', name: 'yuyu_group_wait' });
    selectedWaitItems = w.items;
    bug2Close = dispatcher.groupAction(turn.sessionId, 'close', { reason: 'done', summary: 'ended' }, { id: 'cc-b2', name: 'yuyu_group_close' });
    dispatcher.groupAction(turn.sessionId, 'send', { text: '看到通知啦' }, { id: 'cs-b2', name: 'yuyu_group_send' });
    turn.final = { status: 'ready', turnId: turn.turnId, text: '' };
  };
  await dispatcher.tick(); await dispatcher.tick();
  assert.equal(selectedWaitItems?.length, 8);
  assert.ok(selectedWaitItems?.some(it => it.text.includes('先看看这条重要通知') && it.mentionedSelf === true));
  assert.equal(bug2Close?.refused, true);

  // Bug 4: 被抽样早筛跳过的普通群聊消息，仍计入 10 分钟活跃量并驱动小群升大群降频
  now += 5000;
  for (let i = 1; i <= 5; i++) {
    const droppedSample = makeGrp(600 + i, 'g3@chatroom', 'u1', `早筛消息${i}`, {}, 'f');
    assert.deepEqual(dispatcher.groupAdmission.admit([droppedSample]), []);
  }
  const sixthPassesDraw = makeGrp(606, 'g3@chatroom', 'u2', '第6条看会不会被大群安静挡下', {}, '0');
  assert.deepEqual(dispatcher.groupAdmission.admit([sixthPassesDraw]), []);
  const g3Stats = dispatcher.groupGate.stats().perChat['g3@chatroom'];
  assert.equal(g3Stats.recentCount10Min, 6);
  assert.equal(g3Stats.tier, 'large');
});

test('Option C (3.2.5): 微信主人私聊携带桌宠近期动态，信任群按开关互通跨端记忆，普通群严格隔离', async t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'yuyu-325-optc-'));
  const ledger = new Ledger(path.join(dir, 'host.sqlite'));
  const transportFile = path.join(dir, 'transport.sqlite');
  const tdb = new DatabaseSync(transportFile);
  tdb.exec('CREATE TABLE observations(source_id TEXT PRIMARY KEY,payload TEXT,hash TEXT)');
  let now = 10_000_000;
  const store = new MemoryStore(path.join(dir, 'm.sqlite'), path.join(dir, 'r.sqlite'), { now: () => now });
  const identity = new IdentityService(store.journal, { now: () => now });
  const sharing = {
    ownerUnified: true,
    ownerRecentBridge: true,
    ownerRecentHours: 4,
    ownerRecentItems: 4,
    trustedChats: ['g_trusted@chatroom'],
  };
  const policy = new MemoryPolicy({ store, identity, crossTalk: { mode: 'off' }, memorySharing: () => sharing });
  const retrieval = new MemoryRetrieval({ store, now: () => now });

  const accountId = 'acc', generation = 'gen';
  identity.ensureWechatOwner({ accountId, subjectId: 'owner_wx' });
  identity.registerCoopanion({ accountId: 'desk-1', epoch: 'epoch-1', subjectId: 'desk-user' });
  identity.bindOwner({ channel: 'coopanion', accountId: 'desk-1', subjectId: 'desk-user', actorId: 'test', reason: 'opt-c' });
  const desktopDest = identity.coopanion({ accountId: 'desk-1', epoch: 'epoch-1' });

  // 存入：1) 桌宠非敏感事实  2) 桌宠保密口令  3) 陌生好友私聊事实
  store.bind({ accountId: 'desk-1', chatType: 'desktop', chatId: 'desktop-private', senderId: 'desk-user', destination: desktopDest },
    { kind: 'admitted-message', eventId: 'coopanion:' + JSON.stringify(['desk-1', 'epoch-1', 'd-ok']), text: '记住：桌宠刚调试好夜景灯光', sentAt: now - 30_000 }).rememberExplicit();
  store.bind({ accountId: 'desk-1', chatType: 'desktop', chatId: 'desktop-private', senderId: 'desk-user', destination: desktopDest },
    { kind: 'admitted-message', eventId: 'coopanion:' + JSON.stringify(['desk-1', 'epoch-1', 'd-sec']), text: '记住：保密，桌宠口令是 998877', sentAt: now - 20_000 }).rememberExplicit();
  store.bind({ accountId, chatType: 'private', chatId: 'stranger_wx', senderId: 'stranger_wx' },
    { kind: 'admitted-message', eventId: 'wxdb:' + 'a'.repeat(64), text: '记住：陌生人暗恋夜景灯光', sentAt: now - 10_000 }).rememberExplicit();

  const registry = new ChatRegistry({
    ledger, accountId, generation,
    seeds: [
      { chatType: 'private', chatId: 'owner_wx', displayName: '主人', alias: 'master', isMaster: true, focusPolicy: 'background-only', replying: true },
      { chatType: 'group', chatId: 'g_trusted@chatroom', displayName: '核心熟人群', focusPolicy: 'background-only', groupMode: 'regular', replying: true, members: { u1: '甲' } },
      { chatType: 'group', chatId: 'g_normal@chatroom', displayName: '普通路人群', focusPolicy: 'background-only', groupMode: 'regular', replying: true, members: { u1: '乙' } },
    ],
  });
  const boundary = new WechatMemoryBoundary({ ledger, policy, accountId, generation, transportFile });
  const workspace = { id: 'ws' };
  const turns = new Map();
  let sSeq = 0, nextHandler = null;
  const sessions = {
    preset: 'yuyu-v3-group',
    async createInWorkspace() { return 'sess-' + (++sSeq); },
    async belongsTo() { return true; },
    async repairHistory() { return []; },
    async final(_sid, requestId) { const i = turns.get(requestId); return i ? (i.final ?? { status: 'pending', turnId: i.turnId }) : { status: 'absent' }; },
    async submit(req) { const turnId = 'turn-' + (turns.size + 1); const i = { ...req, turnId, final: null }; turns.set(req.requestId, i); if (nextHandler) await nextHandler(i); },
    activeTurn(_sid, requestId) { return turns.get(requestId)?.turnId ?? null; },
  };
  const memory = new MemoryCoordinator({ store, ledger, sessions, workspace, accountId, generation, signal: new AbortController().signal, retrieval, boundary });
  const dispatcher = new TextDispatcher({
    ledger, sessions, groupSessions: sessions, regularGroupSessions: sessions, workspace,
    accountId, generation, peers: [], registry, boundary, memory, memoryGroup: true,
    memoryGroupMentionedRecallCharacters: 400, historyRecall: true,
    groupChat: { enabled: true, continuous: false, freeChatChance: 0, maxBubbles: 1 },
    groupToolReplies: true, privateToolReplies: true, sparseGroupCapture: true, deferGroupContext: true,
    crossTalk: { mode: 'off' }, signal: new AbortController().signal, now: () => now,
  });
  t.after(() => { store.close(); tdb.close(); ledger.close(); rmSync(dir, { recursive: true, force: true }); });

  const eid = n => 'wxdb:' + n.toString(16).padStart(64, '0');
  // 1) 主人微信私聊说一句完全不相干的「好困啊」-> 必须自动带出桌宠近期「夜景灯光」，且不泄密/不带陌生人
  const pm = { version: 1, accountId, generation, chatType: 'private', chatId: 'owner_wx', senderId: 'owner_wx',
    eventId: eid(1), sourceCursor: JSON.stringify({ shard: 'msg', localId: 1 }), sentAt: now, kind: 'text', text: '好困啊' };
  ledger.receive([pm], now);
  let privatePromptText = '';
  nextHandler = async turn => {
    privatePromptText = turn.text;
    dispatcher.privateAction(turn.sessionId, 'send', { text: '早点休息' }, { id: 'p1', name: 'yuyu_private_send' });
    turn.final = { status: 'ready', turnId: turn.turnId, text: '' };
  };
  await dispatcher.tick(); await dispatcher.tick();
  assert.match(privatePromptText, /【刚才在别处聊过】/u);
  assert.match(privatePromptText, /桌宠刚调试好夜景灯光/u);
  assert.doesNotMatch(privatePromptText, /998877|陌生人/u);

  // 2) 信任全通群 @羽羽 查「夜景灯光」 -> 带出 [桌宠] 夜景灯光，且系统描述允许引用来源，依然拦截口令与陌生人
  now += 2000;
  const tg = { version: 1, accountId, generation, chatType: 'group', chatId: 'g_trusted@chatroom', senderId: 'u1',
    eventId: eid(2), sourceCursor: JSON.stringify({ shard: 'msg', localId: 2 }), sentAt: now, kind: 'text',
    groupTrigger: 'mention', text: '@羽羽 夜景灯光弄完没', mentionedSelf: true };
  assert.deepEqual(dispatcher.groupAdmission.admit([tg]), [tg.eventId]);
  ledger.receive([tg], now);
  let trustedPrompt = '', trustedDesc = '';
  nextHandler = async turn => {
    trustedPrompt = turn.text;
    trustedDesc = dispatcher.describe(turn.sessionId);
    dispatcher.groupAction(turn.sessionId, 'send', { text: '弄完啦' }, { id: 'tg1', name: 'yuyu_group_send' });
    turn.final = { status: 'ready', turnId: turn.turnId, text: '' };
  };
  await dispatcher.tick(); await dispatcher.tick();
  assert.match(trustedPrompt, /\[桌宠\].*桌宠刚调试好夜景灯光/u);
  assert.doesNotMatch(trustedPrompt, /998877|陌生人/u);
  assert.match(trustedDesc, /信任记忆全通/u);

  // 3) 普通路人群同样问「夜景灯光」 -> 严守隔离，不带任何跨端回忆
  now += 2000;
  const ng = { version: 1, accountId, generation, chatType: 'group', chatId: 'g_normal@chatroom', senderId: 'u1',
    eventId: eid(3), sourceCursor: JSON.stringify({ shard: 'msg', localId: 3 }), sentAt: now, kind: 'text',
    groupTrigger: 'mention', text: '@羽羽 夜景灯光弄完没', mentionedSelf: true };
  assert.deepEqual(dispatcher.groupAdmission.admit([ng]), [ng.eventId]);
  ledger.receive([ng], now);
  let normalPrompt = '';
  nextHandler = async turn => {
    normalPrompt = turn.text;
    dispatcher.groupAction(turn.sessionId, 'send', { text: '嗯哼' }, { id: 'ng1', name: 'yuyu_group_send' });
    turn.final = { status: 'ready', turnId: turn.turnId, text: '' };
  };
  await dispatcher.tick(); await dispatcher.tick();
  assert.doesNotMatch(normalPrompt, /桌宠刚调试好夜景灯光|998877|陌生人/u);

  // Bug 2 (3.2.6): 上述 pm 与 tg 均引用了桌宠 d-ok（coopanion:）；撤回 d-ok 后，两端依附与会话必须 fail-closed，而普通群不受影响
  const ownerBind = ledger.db.prepare("SELECT session_id FROM conversation_bindings WHERE chat_id='owner_wx'").get();
  const trustedBind = ledger.db.prepare("SELECT session_id FROM conversation_bindings WHERE chat_id='g_trusted@chatroom'").get();
  const normalBind = ledger.db.prepare("SELECT session_id FROM conversation_bindings WHERE chat_id='g_normal@chatroom'").get();
  const dOkEventId = 'coopanion:' + JSON.stringify(['desk-1', 'epoch-1', 'd-ok']);
  assert.ok(ledger.db.prepare('SELECT 1 FROM core_external_sources WHERE event_id=? AND source_id=?').get(pm.eventId, dOkEventId));
  assert.ok(ledger.db.prepare('SELECT 1 FROM core_external_sources WHERE event_id=? AND source_id=?').get(tg.eventId, dOkEventId));

  policy.revokeSource(dOkEventId, 'coopanion');
  assert.equal(boundary.dependencies(pm.eventId), null);
  assert.equal(boundary.dependencies(tg.eventId), null);
  assert.equal(boundary.sessionCurrent(ownerBind.session_id), false);
  assert.equal(boundary.sessionCurrent(trustedBind.session_id), false);
  assert.equal(boundary.repairPlan(ownerBind.session_id).requests.find(r => r.eventId === pm.eventId)?.safe, false);
  assert.equal(boundary.repairPlan(trustedBind.session_id).requests.find(r => r.eventId === tg.eventId)?.safe, false);
  assert.equal(boundary.repairPlan(normalBind.session_id).requests.find(r => r.eventId === ng.eventId)?.safe, true);
});

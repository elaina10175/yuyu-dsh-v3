import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Ledger } from '../src/delivery/ledger.js';
import { IdentityService } from '../src/core/identity.js';
import { MemoryPolicy } from '../src/core/policy.js';
import { MemoryStore } from '../src/memory/store.js';
import { GrowthJournal, initGrowthSchema } from '../src/memory/growth.js';
import { analyzeGrowthPreference } from '../src/memory/growth-preference.js';
import { renderPersonCards } from '../src/memory/person-card.js';
import { DialogueArchive } from '../src/memory/dialogue.js';
import { MemoryRetrieval, wechatShareCandidates } from '../src/memory/retrieval.js';
import { MemoryCoordinator } from '../src/memory/coordinator.js';
import { openMemoryEngine } from '../src/memory/engine.js';
import { WechatMemoryBoundary } from '../src/adapters/wechat/memory-boundary.js';
import { createProactiveOutreach } from '../src/harness/proactive-outreach.js';
import { assessConversationClosure } from '../src/harness/conversation-closure.js';
import { DEFAULT_BILI_BRIDGE, DEFAULT_PROACTIVE } from '../src/host/config-schema.js';

const DAY_MS = 86_400_000;

test('P0-1/P0-2/P1-1: 多气泡被动回访不杀第二气泡、同轮改口不自杀、且旧版 3 列 core_wechat_growth_deps 回退兼容', () => {
  const ledger = new Ledger(':memory:');
  const db = new DatabaseSync(':memory:');
  initGrowthSchema(db);
  const base = Date.parse('2026-12-07T10:00:00+08:00');
  let at = base;
  const revoked = new Set();
  const store = { db, now: () => at, tx: fn => fn(), afterCommit: fn => fn() };
  const growth = new GrowthJournal(store, { now: () => at });
  const policy = { store, revision: 'r1', sourceIsRevoked: id => revoked.has(id) };
  const boundary = new WechatMemoryBoundary({ ledger, policy, accountId: 'acc', generation: 'gen' });

  // 1) 回退兼容：旧版 3.5.2 不带列名的 3 值 INSERT 必须成功，且 outbox_event 索引存在、schema_version 仍为 6
  assert.doesNotThrow(() => {
    ledger.db.prepare('INSERT OR REPLACE INTO core_wechat_growth_deps VALUES (?,?,?)').run('wxdb:compat', 'g:compat', 1);
  });
  assert.equal(ledger.db.prepare('SELECT version FROM schema_version').get().version, 6);
  const indexes = ledger.db.prepare("PRAGMA index_list('outbox')").all().map(r => r.name);
  assert.ok(indexes.includes('outbox_event'));

  const scope = JSON.stringify(['acc', 'private', 'owner']);
  const makeEvent = (id, text) => ({
    version: 1, accountId: 'acc', generation: 'gen', chatType: 'private', chatId: 'owner',
    senderId: 'owner', eventId: id, kind: 'text', sourceCursor: JSON.stringify({ shard: 'm0', localId: 1 }),
    sentAt: at, text,
  });
  const makeTurn = e => ({ scope, principal: e, event: e });

  // 2) 多气泡被动回复：第 1 条确认送达并标记已问后，同一轮第 2 条气泡仍允许发送，但另一独立回合被拦截
  const orig = makeEvent('wxdb:0', '我明天下午要试讲');
  const thread = growth.observe(makeTurn(orig), { kind: 'thread', topic: 'lesson', quote: orig.text, text: '明天下午要试讲' });
  at += 2 * DAY_MS;

  const e1 = makeEvent('wxdb:1', '这两天总算忙完了');
  const e2 = makeEvent('wxdb:other', '顺便聊聊别的');
  boundary.recordSession('s1');
  boundary.recordTurn(e1.eventId, 'r1');
  boundary.recordTurn(e2.eventId, 'r1');
  const deps1 = [];
  growth.contextForTurn(makeTurn(e1), { growthDeps: deps1 });
  boundary.trackGrowthDeps(e1.eventId, deps1);
  boundary.trackGrowthDeps(e2.eventId, deps1);
  ledger.receive([e1, e2], at);
  ledger.enqueue({
    eventId: e1.eventId, sessionId: 's1', turnId: 't1',
    texts: ['昨天那场试讲顺利吗？', '文件已经整理好了。'], expiresAt: at + 60_000,
  });
  const claimed1 = ledger.claim('acc', at, 30_000, 'gen');
  ledger.executing(claimed1.command_id, claimed1.lease_id, at);
  const proof1 = {
    ...e1, messageId: 'wxdb:' + 'a'.repeat(64), kind: 'observed-self-message',
    text: claimed1.text, observedAt: at,
  };
  assert.equal(boundary.canReply(e1.eventId), true);
  ledger.result({ commandId: claimed1.command_id, leaseId: claimed1.lease_id, status: 'confirmed', evidence: proof1 }, at);
  boundary.recordThreadFollowup(e1, proof1, claimed1.command_id);

  assert.equal(boundary.canReply(e1.eventId), true, '同一轮第 2 条气泡不应被自己的第 1 条气泡误杀');
  assert.equal(boundary.canReply(e2.eventId), false, '另一独立待发回合应被已问状态拦截');

  // 3) 同轮改口不自杀，但仍拦截较早排队回复，以及后续再被其他回合/管理员改动时拦截
  const f1 = makeEvent('wxdb:f1', '我喜欢周末去河边骑自行车');
  growth.observe(makeTurn(f1), { kind: 'fact', topic: 'cycling', quote: f1.text, text: '喜欢周末去河边骑自行车' });
  const queuedOld = makeEvent('wxdb:q1', '周末去哪玩');
  const depsOld = [];
  growth.contextForTurn(makeTurn(queuedOld), { growthDeps: depsOld });
  boundary.recordTurn(queuedOld.eventId, 'r1');
  boundary.trackGrowthDeps(queuedOld.eventId, depsOld);

  const f2 = makeEvent('wxdb:f2', '我不喜欢周末去河边骑自行车了');
  const deps2 = [];
  growth.contextForTurn(makeTurn(f2), { growthDeps: deps2 });
  boundary.recordTurn(f2.eventId, 'r1');
  boundary.trackGrowthDeps(f2.eventId, deps2);
  assert.equal(boundary.canReply(f2.eventId), true);

  // 同轮 f2 调用 observe 归档旧偏好
  growth.observe(makeTurn(f2), { kind: 'fact', topic: 'cycling', quote: f2.text, text: '不喜欢周末去河边骑自行车' });
  assert.equal(boundary.canReply(f2.eventId), true, '同轮改口不应误杀本轮回复');
  assert.equal(boundary.canReply(queuedOld.eventId), false, '早先排队的旧回复仍必须被拦截');

  // 若管理员随后修改旧项（清除 last_actor_event_id），f2 也会被拦截
  growth.admin('restore', { id: deps2[0].growthId, stage: 'stable' });
  assert.equal(boundary.canReply(f2.eventId), false);

  db.close();
  ledger.close();
});

test('P1-2/P1-3/P1-5: 超过 120 条分享全量遗忘、大小写/URL 遗忘、无词指代召回及 Legacy/SurfCore Coordinator 正确放进相关旧事', async t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'yuyu-share-review-'));
  let cleanupEngine = null;
  let cleanupLedger = null;
  t.after(async () => {
    await cleanupEngine?.stop();
    cleanupLedger?.close();
    rmSync(dir, { recursive: true, force: true });
  });

  // A) >120 条分享 + 小写 BV + 完整链接遗忘
  const db = new DatabaseSync(':memory:');
  db.exec(`ATTACH ':memory:' AS revocations;
    CREATE TABLE revocations.revocations(fact_id,scope,fingerprint,reason,at);
    CREATE TABLE revocations.core_revoked_sources(event_id TEXT PRIMARY KEY);
    CREATE TABLE main.revocations(fact_id,scope,fingerprint,reason,at);
    CREATE TABLE facts(id,scope,subject,text,type,status,event_id,source_event_ids);`);
  const identity = new IdentityService(db);
  identity.ensureWechatOwner({ accountId: 'acc', subjectId: 'owner' });
  const fakeStore = { db, now: () => 2000 };
  const policy = new MemoryPolicy({ store: fakeStore, identity, memorySharing: { trustedChats: ['g1@chatroom'] } });
  const dialogue = new DialogueArchive({ store: fakeStore, policy });
  const baseShare = { version: 1, accountId: 'acc', generation: 'gen', chatId: 'owner', chatType: 'private', origin: 'proactive', proactiveKind: 'bili-share' };
  const ownerDest = identity.wechat({ ...baseShare, senderId: 'owner', eventId: 'wxdb:in' });
  const groupDest = identity.wechat({ ...baseShare, chatId: 'g1@chatroom', chatType: 'group', senderId: 'other', eventId: 'wxdb:gin' });

  for (let i = 0; i < 125; i++) {
    dialogue.recordWechatShare(baseShare, {
      kind: 'observed-self-message', observedAt: 1000 + i,
      text: `这个配乐好绝 https://www.bilibili.com/video/BV1aa411c7mD #${i}`,
      messageId: 'wxdb:' + i.toString(16).padStart(64, '0'),
    });
  }
  // 使用小写 BV 链接执行遗忘，应覆盖全部 125 条（含最早第 0 条）
  dialogue.forgetWechatShares(ownerDest, 'https://www.bilibili.com/video/bv1aa411c7md');
  const firstRow = db.prepare('SELECT content_hash FROM dialogue_messages WHERE occurred_at=1000').get();
  assert.equal(dialogue.wechatShareReference(ownerDest, { id: 'wxdb:' + '0'.repeat(64), contentHash: firstRow.content_hash, recordRevision: 1 }), null);

  // 无具体词指代问句召回（正文不含汉字“视频”）
  const share1Id = 'wxdb:' + 'b'.repeat(64);
  const share2Id = 'wxdb:' + 'c'.repeat(64);
  dialogue.recordWechatShare(baseShare, {
    kind: 'observed-self-message', observedAt: 5000,
    text: '这个配乐好绝，听完脑子里全是画面 https://www.bilibili.com/video/BV1ab23cd45e',
    messageId: share1Id,
  });
  dialogue.recordWechatShare(baseShare, {
    kind: 'observed-self-message', observedAt: 6000,
    text: '讲分镜那段节奏很舒服 https://www.bilibili.com/video/BV1xy89zw12q',
    messageId: share2Id,
  });
  for (const q of ['你发的那个我看了', '你上次发的那个', '你上次发的那个视频我看了', '你发的那个配乐视频真不错']) {
    const found = wechatShareCandidates(dialogue, ownerDest, q);
    assert.ok(found.length >= 1, `期望命中分享候选: ${q}`);
    assert.equal(wechatShareCandidates(dialogue, groupDest, q).length, 0, `群聊绝不能召回私聊分享: ${q}`);
  }
  db.close();

  // B) Legacy 后端经 MemoryCoordinator.context() 验证：分享与普通事实均正常进入【相关旧事】/【当前有效事实】且不互相拖垮，prepare 不混入 proactive prompt
  const engine = await openMemoryEngine({
    directory: dir,
    config: { accountId: 'acc', masterIds: ['owner'] },
    backend: 'legacy',
    index: false,
  });
  cleanupEngine = engine;
  engine.identity.ensureWechatOwner({ accountId: 'acc', subjectId: 'owner' });
  const ledger = new Ledger(path.join(dir, 'host.sqlite'));
  cleanupLedger = ledger;
  const ownerScope = JSON.stringify(['acc', 'private', 'owner']);
  const nowMs = Date.now();
  const evShare = {
    version: 1, accountId: 'acc', generation: 'gen', chatType: 'private', chatId: 'owner',
    senderId: 'acc', eventId: 'proactive:bili-share:2026-12-03:BV1ab23cd45e:owner',
    origin: 'proactive', proactiveKind: 'bili-share', kind: 'text', sourceCursor: 'proactive:test', sentAt: nowMs - 3_600_000,
    text: '内部选题指令：绝不能混入 recent queryText',
  };
  ledger.receiveProactive(evShare, nowMs - 3_600_000);
  const shareMsgId = 'wxdb:' + 'd'.repeat(64);
  engine.dialogue.recordWechatShare(evShare, {
    kind: 'observed-self-message', observedAt: nowMs - 3_500_000,
    text: '这个配乐好绝 https://www.bilibili.com/video/BV1ab23cd45e',
    messageId: shareMsgId,
  });
  const evIn = {
    version: 1, accountId: 'acc', generation: 'gen', chatType: 'private', chatId: 'owner',
    senderId: 'owner', eventId: 'wxdb:' + 'e'.repeat(64), kind: 'text',
    sourceCursor: JSON.stringify({ shard: 'm0', localId: 9 }), sentAt: nowMs,
    text: '你发的那个我看了',
  };
  ledger.receive([evIn], nowMs);
  const coordinator = new MemoryCoordinator({
    store: engine.store, ledger, retrieval: engine.retrieval, accountId: 'acc', generation: 'gen',
    workspace: { id: 'ws1' },
  });
  const binding = { account_id: 'acc', generation: 'gen', chat_type: 'private', chat_id: 'owner', workspace_id: 'ws1', session_id: 'sess-1' };
  const prep = await coordinator.prepare(evIn, 'k1', binding);
  assert.ok(prep.recall.items.some(item => item.id === shareMsgId), 'legacy recall 应命中无词指代分享');
  assert.equal(prep.recall.old.some(item => item.id === shareMsgId), true);

  // 注入 context() 应通过 legacy 复核并输出在【相关旧事】
  ledger.db.prepare('INSERT INTO conversation_bindings(binding_key,account_id,generation,chat_type,chat_id,workspace_id,session_id) VALUES (?,?,?,?,?,?,?)')
    .run('k1', 'acc', 'gen', 'private', 'owner', 'ws1', 'sess-1');
  ledger.db.prepare('INSERT INTO event_work(event_id,session_id,request_id,created_at,expires_at) VALUES (?,?,?,?,?)')
    .run(evIn.eventId, 'sess-1', 'req-1', nowMs, nowMs + 99_000);
  const ctx = coordinator.context('sess-1');
  assert.ok(ctx.includes('【相关旧事】') && ctx.includes('这个配乐好绝'), `legacy context 应包含已送达分享，实际:\n${ctx}`);
  assert.equal(ctx.includes('内部选题指令'), false);

  // 撤回该分享后，context() 立即不再注入
  engine.policy.revokeSource(shareMsgId, 'recalled');
  assert.equal(coordinator.context('sess-1').includes('这个配乐好绝'), false);
});

test('P1-4/P2-2: 第三人称摘要正常写入、亲属与 ASCII 引号转述拦截、rollback 恢复时间列与通用 topic 不互覆', () => {
  const thirdPerson = analyzeGrowthPreference('他现在不喜欢周末去河边骑自行车', '我现在不喜欢周末去河边骑自行车了');
  assert.equal(thirdPerson.rejected, undefined);
  assert.equal(thirdPerson.records[0].meta.polarity, 'negative');

  const taco = analyzeGrowthPreference('TA喜欢吃taco', '我喜欢吃taco');
  assert.equal(taco.rejected, undefined);

  const mom = analyzeGrowthPreference('不喜欢周末去河边骑车', '我妈不喜欢周末去河边骑车');
  assert.equal(mom.rejected, true);

  const asciiQuote = analyzeGrowthPreference('周末经常去骑车', '我朋友说:"我喜欢骑车，我周末经常去"');
  assert.equal(asciiQuote.rejected, true);

  const db = new DatabaseSync(':memory:');
  initGrowthSchema(db);
  let at = Date.parse('2026-12-07T10:00:00+08:00');
  const store = { db, now: () => at, tx: fn => fn(), afterCommit: fn => fn() };
  const growth = new GrowthJournal(store, { now: () => at });
  const scope = JSON.stringify(['acc', 'private', 'owner']);
  const turn = (id, text) => ({
    scope,
    principal: { senderId: 'owner' },
    event: { eventId: id, kind: 'text', chatType: 'private', chatId: 'owner', senderId: 'owner', sentAt: at, text },
  });

  // 通用 topic 下的两个不同中性显式事实不应互相覆盖
  const n1 = growth.observe(turn('wxdb:n1', '我住在杭州'), { kind: 'fact', topic: 'profile.note', quote: '我住在杭州', text: '住在杭州' });
  const n2 = growth.observe(turn('wxdb:n2', '我在做前端开发'), { kind: 'fact', topic: 'profile.note', quote: '我在做前端开发', text: '在做前端开发' });
  assert.equal(db.prepare("SELECT COUNT(*) c FROM growth_entries WHERE topic='profile.note' AND stage='stable'").get().c, 2);
  assert.notEqual(n1.id, n2.id);

  // rollback 恢复挂念的时间列（event_at / time_precision / followup_until / schedule_revision）
  const t1 = growth.observe(turn('wxdb:t1', '我明天下午要试讲'), { kind: 'thread', topic: 'demo', quote: '我明天下午要试讲', text: '明天下午要试讲' });
  const before = db.prepare('SELECT * FROM growth_entries WHERE id=?').get(t1.id);
  at += 3600_000;
  growth.observe(turn('wxdb:t2', '改周五上午试讲了'), { kind: 'thread', topic: 'demo', quote: '改周五上午试讲了', text: '改周五上午试讲' });
  const afterReschedule = db.prepare('SELECT * FROM growth_entries WHERE id=?').get(t1.id);
  assert.notEqual(afterReschedule.event_at, before.event_at);
  assert.equal(afterReschedule.schedule_revision, 2);

  growth.admin('rollback', { id: t1.id, revision: before.revision });
  const rolled = db.prepare('SELECT * FROM growth_entries WHERE id=?').get(t1.id);
  assert.equal(rolled.event_at, before.event_at);
  assert.equal(rolled.time_precision, before.time_precision);
  assert.equal(rolled.followup_until, before.followup_until);
  assert.equal(rolled.schedule_revision, before.schedule_revision);
  db.close();
});

test('P1-6/P2-1/P2-2: ownerPendingKind 拦截 thread-followup 并发、改期后不被旧 expired 锁死、人物卡截断保留 followupSchedule、requireNoOpenQuestion 生效', async t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'yuyu-proactive-review-'));
  const ledger = new Ledger(path.join(dir, 'host.sqlite'));
  t.after(() => {
    ledger.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const at = Date.parse('2026-12-09T11:00:00+08:00');
  const owner = { chatId: 'owner', chatType: 'private', isMaster: true, replying: true, displayName: '主人' };

  // 1) thread-followup 在 inbox.state='proactive' 时，triggerShare 必须被 busy 拦住
  const pendingFollowup = {
    version: 1, accountId: 'acc', generation: 'gen', chatType: 'private', chatId: 'owner',
    senderId: 'acc', eventId: 'proactive:thread-followup:growth:1:u1',
    origin: 'proactive', proactiveKind: 'thread-followup', kind: 'text', sourceCursor: 'proactive:test', sentAt: at - 1000, text: 'prompt',
  };
  ledger.receiveProactive(pendingFollowup, at - 1000);
  ledger.db.prepare('INSERT INTO event_work(event_id,session_id,request_id,created_at,expires_at) VALUES (?,?,?,?,?)')
    .run(pendingFollowup.eventId, 's1', 'r1', at - 1000, at + 60_000);

  let shareSent = false;
  const outreach = createProactiveOutreach({
    dataDir: dir, ledger, accountId: 'acc', generation: 'gen', chats: () => [owner],
    config: () => ({ ...DEFAULT_PROACTIVE, threadFollowupEnabled: true, dailyOwnerCap: 1, minIdleMinutes: 30 }),
    biliConfig: () => DEFAULT_BILI_BRIDGE,
    dispatch: async () => ({ accepted: true }),
    biliDynamics: { async load() {}, status: () => ({}), async poll() { return { ok: true }; }, preview: () => ({ candidates: [] }) },
    biliShare: {
      async load() {}, async reconcile() {}, status: () => ({}),
      async send() { shareSent = true; return { accepted: true }; },
      async select() { return null; }, async preview() { return { candidates: [] }; },
    },
    now: () => at,
  });
  await outreach.load();
  const shareRes = await outreach.triggerShare();
  assert.equal(shareSent, false);
  assert.equal(shareRes.outcomes[0].reason, 'busy');

  // 2) 日程 1 的 expired(executed_at!=null) 不应锁死改期后的日程 2
  const sched1Event = {
    version: 1, accountId: 'acc', generation: 'gen', chatType: 'private', chatId: 'owner',
    senderId: 'acc', eventId: 'proactive:thread-followup:growth:demo:old',
    origin: 'proactive', proactiveKind: 'thread-followup', kind: 'text', sourceCursor: 'proactive:test', sentAt: at - 2 * DAY_MS, text: 'old',
    growthDeps: [{ growthId: 'growth:demo', revision: 1, followupSchedule: 1 }],
  };
  ledger.receiveProactive(sched1Event, at - 2 * DAY_MS);
  ledger.db.prepare(`INSERT INTO outbox(command_id,event_id,account_id,chat_id,session_id,turn_id,bubble,text,focus_policy,expires_at,status,executed_at)
    VALUES ('cmd-old',?,'acc','owner','s1','t1',0,'问候','background-only',?,'expired',?)`)
    .run(sched1Event.eventId, at - DAY_MS, at - 2 * DAY_MS + 1000);
  ledger.db.prepare("DELETE FROM event_work WHERE event_id=?").run(pendingFollowup.eventId);

  const outreach2 = createProactiveOutreach({
    dataDir: dir, ledger, accountId: 'acc', generation: 'gen', chats: () => [owner],
    config: () => ({ ...DEFAULT_PROACTIVE, threadFollowupEnabled: true, dailyOwnerCap: 2, minIdleMinutes: 30 }),
    biliConfig: () => DEFAULT_BILI_BRIDGE,
    dispatch: async () => ({ accepted: true }),
    biliDynamics: { async load() {}, status: () => ({}), async poll() { return { ok: true }; }, preview: () => ({ candidates: [] }) },
    biliShare: { async load() {}, async reconcile() {}, status: () => ({}), async send() { return { skipped: true }; }, async select() { return null; }, async preview() { return { candidates: [] }; } },
    threadFollowups: () => [{
      id: 'growth:demo', revision: 3, text: '周五上午试讲', followupUntil: at + DAY_MS,
      sourceIds: ['wxdb:orig'], dependency: { growthId: 'growth:demo', revision: 3, followupSchedule: 2 },
    }],
    now: () => at,
  });
  await outreach2.load();
  const preview = await outreach2.previewOutreach();
  assert.equal(preview.skipped, false);
  assert.equal(preview.candidates[0].source, '主人私聊挂念回访');

  // 3) 人物卡首条超长截断分支必须保留 followupSchedule
  const gdb = new DatabaseSync(':memory:');
  gdb.exec('CREATE TABLE facts(id TEXT PRIMARY KEY, event_id TEXT, source_event_ids TEXT)');
  initGrowthSchema(gdb);
  let gat = Date.parse('2026-12-07T10:00:00+08:00');
  const gstore = { db: gdb, now: () => gat, tx: fn => fn(), afterCommit: fn => fn() };
  const growth = new GrowthJournal(gstore, { now: () => gat });
  const scope = JSON.stringify(['acc', 'private', 'owner']);
  const longText = '明天下午要参加一个超级重要而且准备了很久的专业课公开试讲演练活动';
  growth.observe({
    scope, principal: { senderId: 'owner' },
    event: { eventId: 'wxdb:long', kind: 'text', chatType: 'private', chatId: 'owner', senderId: 'owner', sentAt: gat, text: '我' + longText },
  }, { kind: 'thread', topic: 'longlesson', quote: '我' + longText, text: longText });
  gat += 2 * DAY_MS;
  const deps = [];
  const card = renderPersonCards({
    store: gstore, growth, scope, targets: ['owner'], maxChars: 34, growthDeps: deps,
  });
  assert.ok(card.includes('…'));
  assert.equal(deps.length, 1);
  assert.equal(deps[0].followupSchedule, 1);
  gdb.close();

  // 4) assessConversationClosure 遵守 requireNoOpenQuestion=false
  const res = assessConversationClosure({
    kind: 'private',
    messages: [{ text: '嗯' }],
    lastAssistantMessage: '还想让我陪你聊会儿吗？',
    config: { requireNoOpenQuestion: false },
  });
  assert.equal(res.verdict, 'can_close');
});

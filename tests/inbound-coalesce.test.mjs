import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { Ledger } from '../src/delivery/ledger.js';
import { createTransportServer } from '../src/delivery/transport-server.js';
import { WechatMemoryBoundary } from '../src/adapters/wechat/memory-boundary.js';
import { TextDispatcher } from '../src/harness/text-dispatcher.js';
import { NativeSessions } from '../src/harness/sessions.js';
import { GrowthJournal } from '../src/memory/growth.js';
import { MemoryStore } from '../src/memory/store.js';

const accountId = 'account';
const generation = 'epoch';
const groupId = 'test@chatroom';
const start = 100_000;
const groupText = { chatType: 'group', chatId: groupId, groupTrigger: 'conversation' };
const directText = { ...groupText, groupTrigger: 'mention', mentionedSelf: true };

function fixture(t, { beforeStartup, withBoundary = true, transportFile, ...options } = {}) {
  const controller = new AbortController();
  const ledger = new Ledger(':memory:');
  t.after(() => { controller.abort(); ledger.close(); });
  const revoked = new Set();
  const policy = {
    revision: 'policy:1',
    sourceIsRevoked: id => revoked.has(id),
    revokeWechatSource: id => { revoked.add(id); policy.revision = 'policy:2'; },
    resolveWechat: event => event,
    authorizeSameConversationSource: () => true,
  };
  const boundary = withBoundary ? new WechatMemoryBoundary({ ledger, policy, accountId, generation, transportFile }) : null;
  const turns = new Map();
  let sessionCount = 0;
  const sessions = {
    async createInWorkspace() { return 'session-' + (++sessionCount); },
    async final(_session, requestId) {
      const turn = turns.get(requestId);
      return turn ? turn.final ?? { status: 'pending' } : { status: 'absent' };
    },
    async submit(request) {
      turns.set(request.requestId, { ...request, turnId: 'turn-' + (turns.size + 1) });
    },
    async repairHistory() { return []; },
    activeTurn(_session, requestId) { return turns.get(requestId)?.turnId; },
  };
  let now = start;
  const message = (n, text, extra = {}) => ({
    version: 1, accountId, generation, eventId: 'wxdb:' + n.toString(16).padStart(64, '0'),
    chatType: 'private', chatId: 'friend', senderId: 'friend', kind: 'text', text, sentAt: now,
    sourceCursor: JSON.stringify({ shard: 'msg', localId: n }),
    ...extra,
  });
  if (beforeStartup) ledger.receive([message(90, '重启补投的旧消息')], now);
  const dispatcher = new TextDispatcher({
    ledger, accountId, generation, boundary, transportFile, sessions, regularGroupSessions: sessions,
    workspace: { id: 'ws' }, signal: controller.signal, now: () => now,
    peers: [
      { chatType: 'private', chatId: 'friend', replying: true },
      { chatType: 'private', chatId: 'other', replying: true },
      { chatType: 'private', chatId: 'owner', isMaster: true, replying: true },
      { chatType: 'group', chatId: groupId, groupMode: 'regular', replying: true },
    ],
    groupChat: { enabled: true, continuous: true, cooldownSec: 0, maxBubbles: 3 },
    batchReplies: true, groupToolReplies: true, deferGroupContext: true,
    crossTalk: { mode: 'off' },
    inboundCoalesceMs: 4000, inboundCoalesceMaxWaitMs: 8000,
    ...options,
  });
  const state = event => ledger.db.prepare('SELECT state FROM inbox WHERE event_id=?').get(event.eventId).state;
  const work = event => ledger.db.prepare('SELECT * FROM event_work WHERE event_id=?').get(event.eventId);
  return {
    ledger, revoked, policy, boundary, turns, dispatcher, controller, message, state, work,
    now: () => now,
    async tick(at) { now = start + at; await dispatcher.tick(); },
    receive(at, n, text, extra) {
      now = start + at;
      const event = message(n, text, extra);
      if (event.chatType === 'group') assert.deepEqual(dispatcher.groupAdmission.admit([event]), [event.eventId]);
      ledger.receive([event], now);
      return event;
    },
    finish(event, final = {}) {
      const turn = turns.get(work(event).request_id);
      turn.final = { status: 'ready', turnId: turn.turnId, text: '好，我一起看。', ...final };
      return turn;
    },
  };
}

test('删除绑定的 DSH 会话后，下一条消息重建绑定并进入新会话', async t => {
  const f = fixture(t, { inboundCoalesceMs: 0, batchReplies: false });
  const peer = { chatId: 'friend', chatType: 'private' };
  const old = await f.dispatcher.ensureSession(peer);
  const native = new NativeSessions({ sessionQuery: { observeSession: async () => null } });
  f.dispatcher.sessionsFor(peer).belongsTo = native.belongsTo.bind(native);
  const event = f.receive(0, 1, '回来了吗？');
  await f.tick(0);
  const [fresh] = f.ledger.listBindings(accountId, generation);
  assert.notEqual(fresh.session_id, old.session_id);
  assert.equal(f.work(event).session_id, fresh.session_id);
});

test('聊天准备失败按绑定退避 5/15/30 秒，其他聊天照常，成功后清除', async t => {
  const f = fixture(t, { inboundCoalesceMs: 0, batchReplies: false });
  t.mock.method(console, 'error', () => {});
  const ensure = f.dispatcher.ensureSession.bind(f.dispatcher);
  const attempts = [];
  f.dispatcher.ensureSession = peer => {
    if (peer.chatId === 'friend') {
      attempts.push(f.now() - start);
      if (attempts.length <= 4) throw Error('broken preset');
    }
    return ensure(peer);
  };
  const first = f.receive(0, 1, '帮我看看？');
  await f.tick(0);
  const other = f.receive(250, 2, '你在吗？', { chatId: 'other', senderId: 'other' });
  await f.tick(250);
  assert.ok(f.work(other));
  assert.equal(f.state(first), 'received');
  for (const at of [4999, 5000, 19999, 20000, 49999, 50000, 79999, 80000]) await f.tick(at);
  assert.deepEqual(attempts, [0, 5000, 20000, 50000, 80000]);
  assert.ok(f.work(first));
  assert.equal(f.dispatcher.preparationFailures.size, 0);
});

test('失败事件离开队头后，同一聊天的新消息立即重试，无需空队列轮询', async t => {
  const f = fixture(t, { inboundCoalesceMs: 0, batchReplies: false });
  t.mock.method(console, 'error', () => {});
  t.mock.method(f.dispatcher, 'ensureSession', () => { throw Error('broken preset'); }, { times: 1 });
  const old = f.receive(0, 1, '在吗？');
  await f.tick(0);
  assert.equal([...f.dispatcher.preparationFailures.values()][0].eventId, old.eventId);
  const fresh = f.receive(100, 2, '回来了吗？');
  f.ledger.db.prepare("UPDATE inbox SET state='ignored' WHERE event_id=?").run(old.eventId);
  await f.tick(100);
  assert.ok(f.work(fresh));
  assert.equal(f.dispatcher.preparationFailures.size, 0);
});

test('待处理事件清空后，新消息无需等待上一次准备失败的退避', async t => {
  const f = fixture(t, { inboundCoalesceMs: 0, batchReplies: false });
  t.mock.method(console, 'error', () => {});
  const ensure = f.dispatcher.ensureSession;
  f.dispatcher.ensureSession = () => { throw Error('broken preset'); };
  f.receive(0, 1, '在吗？');
  await f.tick(0);
  f.ledger.db.exec("UPDATE inbox SET state='ignored'");
  // Even when the next queue page is full, this binding no longer has pending events.
  for (let n = 10; n < 110; n++) f.receive(100, n, '其他聊天', { chatId: 'unknown-' + n });
  await f.tick(250);
  f.dispatcher.ensureSession = ensure;
  const fresh = f.receive(500, 2, '回来了吗？');
  await f.tick(500);
  assert.ok(f.work(fresh));
});

async function transport(t, f) {
  const token = 'inbound-coalesce-fixture-token-00000000';
  const server = await createTransportServer({
    ledger: f.ledger, accountId, generation, token, boundary: f.boundary, now: f.now,
  });
  t.after(() => server.close());
  return async (action, body = {}) => {
    const response = await fetch(server.url + '/' + action, {
      method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ version: 1, accountId, generation, ...body }),
    });
    assert.equal(response.status, 200);
    return response.json();
  };
}

function observationStore(t) {
  const dir = mkdtempSync(join(tmpdir(), 'yuyu-coalesce-observations-'));
  const transportFile = join(dir, 'transport.sqlite');
  const observations = new DatabaseSync(transportFile);
  t.after(() => { observations.close(); rmSync(dir, { recursive: true, force: true }); });
  observations.exec('CREATE TABLE observations(source_id TEXT PRIMARY KEY, payload TEXT NOT NULL)');
  const insert = observations.prepare('INSERT INTO observations VALUES (?,?)');
  return {
    transportFile,
    observe(event, overrides) {
      insert.run(event.eventId, JSON.stringify({ ...event, sourceId: event.eventId,
        sourceType: '文本', disposition: 'text', ...overrides }));
    },
  };
}

test('运行时气泡上限同时约束群聊工具、会话描述和模型提示', async t => {
  for (const maxBubbles of [1, 3]) {
    await t.test(String(maxBubbles), async t => {
      const f = fixture(t, { groupChat: { enabled: true, continuous: true, maxBubbles } });
      const event = f.receive(0, 1, '@羽羽 帮我看看', { ...directText, senderId: 'alice' });
      await f.tick(4000);
      const work = f.work(event);
      const hint = maxBubbles === 1 ? /只传 1 条简洁回复/u : /1 到 3 条短气泡/u;
      const descriptions = [f.dispatcher.describe(work.session_id), f.turns.get(work.request_id).text];
      for (const text of descriptions) {
        assert.match(text, hint);
        if (maxBubbles === 1) assert.doesNotMatch(text, /1 到 [23]|两三条/u);
      }
      const send = texts => f.dispatcher.groupAction(work.session_id, 'send', { messages: texts },
        { id: event.eventId, name: 'yuyu_group_send' });
      if (maxBubbles === 1) assert.throws(() => send(['先看这里', '再看那边']), /messages 请传 1 到 1/u);
      assert.equal(send(['先看这里', '再看那边', '我等你'].slice(0, maxBubbles)).accepted, true);
    });
  }
});

test('连续群聊四秒内吸收旁听群友，并为主人非 @ 发言保留必回轮次', async t => {
  const { transportFile, observe } = observationStore(t);
  const f = fixture(t, { transportFile });
  f.dispatcher.groupGate.noteConfirmedReply(groupId, { turnKey: 'warmup', at: start - 1000 });
  const first = f.receive(0, 1, '一起看看这个路线', { ...groupText, senderId: 'alice' });
  await f.tick(0);
  await f.tick(1000);
  const other = f.message(2, '路口正在修路', { ...groupText, senderId: 'bob' });
  assert.deepEqual(f.dispatcher.groupAdmission.admit([other]), []);
  observe(other);
  const owner = f.receive(1100, 3, '我想走另外一条路', { ...groupText, senderId: 'owner' });
  assert.equal(f.dispatcher.groupAdmission.reason(owner), 'master');
  await f.tick(4000);
  const firstInput = f.turns.get(f.work(first).request_id).text;
  assert.match(firstInput, /【同一轮群消息，按发送顺序】[\s\S]*一起看看这个路线[\s\S]*路口正在修路/u);
  assert.deepEqual(JSON.parse(f.work(first).batch_source_ids), [other.eventId]);
  f.finish(first, { text: '' });
  await f.tick(4001);
  await f.tick(5100);
  const ownerWork = f.work(owner);
  assert.match(f.turns.get(ownerWork.request_id).text, /我想走另外一条路/u);
  for (const kind of ['skip', 'dive', 'close']) {
    const result = f.dispatcher.groupAction(ownerWork.session_id, kind, {}, { id: kind, name: 'yuyu_group_' + kind });
    assert.equal(result.reason, 'master-reply-required');
  }
  finishGroup(f, owner);
  await f.tick(5101);
  assert.deepEqual(statuses(f, owner), ['pending']);
});

test('连续群聊 12 条同期文本保留锚点和最新八条有效观测，按发送顺序展示', async t => {
  const { transportFile, observe } = observationStore(t);
  const f = fixture(t, { transportFile });
  const first = f.receive(0, 1, '@羽羽 帮忙看下面几条进展', { ...directText, senderId: 'alice' });
  const messages = Array.from({ length: 11 }, (_, i) => f.message(i + 2, `「同期发言-${i + 2}」`, {
    ...groupText, senderId: 'member-' + i, sentAt: start + (i + 1) * 250,
  }));
  for (const message of messages.toReversed()) observe(message);
  const revoked = f.message(13, '「已撤回的更新」', { ...groupText, senderId: 'bob', sentAt: start + 3000 });
  observe(revoked);
  f.revoked.add(revoked.eventId);
  await f.tick(4000);
  const work = f.work(first);
  const input = f.turns.get(work.request_id).text;
  assert.match(input, /帮忙看下面几条进展/u);
  assert.doesNotMatch(input, /「同期发言-[234]」|已撤回的更新/u);
  assert.deepEqual([...input.matchAll(/「同期发言-(\d+)」/gu)].map(match => Number(match[1])), [5, 6, 7, 8, 9, 10, 11, 12]);
  assert.deepEqual(JSON.parse(work.batch_source_ids), messages.slice(-8).map(message => message.eventId));
});

function finishGroup(f, event, texts = ['这一轮发完了']) {
  const work = f.work(event);
  assert.equal(f.dispatcher.groupAction(work.session_id, 'send', { messages: texts },
    { id: 'send-' + event.eventId, name: 'yuyu_group_send' }).accepted, true);
  return f.finish(event, { text: '' });
}

function confirmGroup(f, command, at) {
  f.ledger.result({ commandId: command.command_id, leaseId: command.lease_id, status: 'confirmed',
    evidence: { kind: 'observed-self-message', messageId: 'proof-' + command.command_id, accountId, generation,
      chatId: command.chat_id, chatType: 'group', text: command.text, observedAt: at } }, at);
}

const statuses = (f, event) => f.ledger.db.prepare('SELECT status FROM outbox WHERE event_id=? ORDER BY bubble')
  .all(event.eventId).map(row => row.status);

test('33 秒内四位群友发言，处理与发送期间的三条追发只启动一轮', async t => {
  const { transportFile, observe } = observationStore(t);
  const f = fixture(t, { transportFile });
  f.dispatcher.groupGate.noteConfirmedReply(groupId, { turnKey: 'warmup', at: start - 1000 });
  const first = f.receive(0, 1, '@羽羽 先看下这个', { ...directText, senderId: 'alice' });
  observe(first);
  await f.tick(4000);
  const b = f.message(2, '先看车站旁边那家', { ...groupText, senderId: 'bob', sentAt: start + 9000 });
  const c = f.message(3, '那家今天开得比较晚', { ...groupText, senderId: 'chloe', sentAt: start + 18_000 });
  observe(b);
  observe(c);
  // 连续采集会从较新的候选开始准入。早一点的观测也要进同一轮。
  const anchor = f.receive(18_000, 3, c.text, { ...groupText, senderId: c.senderId });
  const pm = f.receive(19_000, 4, '另外一个会话照常推进');
  await f.tick(23_000);
  assert.equal(f.state(anchor), 'received');
  assert.equal(f.state(pm), 'processing');
  assert.equal(f.turns.size, 2);

  finishGroup(f, first);
  await f.tick(24_000);
  const sent = f.ledger.claim(accountId, f.now(), 30_000, generation);
  f.ledger.executing(sent.command_id, sent.lease_id, f.now());
  const d = f.message(5, '要不改到地铁口集合', { ...groupText, senderId: 'dave', sentAt: start + 33_000 });
  observe(d);
  await f.tick(33_000);
  assert.equal(f.state(anchor), 'received');
  assert.equal(f.turns.size, 2);
  confirmGroup(f, sent, start + 33_100);
  await f.tick(33_101);
  assert.equal(f.turns.size, 3);
  assert.deepEqual(JSON.parse(f.work(anchor).batch_source_ids), [b.eventId, d.eventId]);
  const input = f.turns.get(f.work(anchor).request_id).text;
  assert.match(input, /先看车站旁边那家[\s\S]*那家今天开得比较晚[\s\S]*要不改到地铁口集合/u);
  finishGroup(f, anchor, ['那就地铁口见吧']);
  await f.tick(33_102);
  assert.deepEqual(statuses(f, anchor), ['pending']);
  assert.equal(f.turns.size, 3);
});

test('在生成中的群回合结束前，后到的 @ 等待，随后优先于非直叫消息', async t => {
  const f = fixture(t);
  f.dispatcher.groupGate.noteConfirmedReply(groupId, { turnKey: 'warmup', at: start - 1000 });
  const first = f.receive(0, 1, '@羽羽 先答这一条', { ...directText, senderId: 'alice' });
  await f.tick(4000);
  const ordinary = f.receive(5000, 2, '我等下再问', { ...groupText, senderId: 'bob' });
  const direct = f.receive(6000, 3, '@羽羽 这个优先', { ...directText, senderId: 'chloe' });
  await f.tick(9000);
  assert.equal(f.turns.size, 1);
  assert.equal(f.state(direct), 'received');
  finishGroup(f, first);
  await f.tick(9001);
  await f.tick(9002);
  assert.equal(f.state(direct), 'processing');
  assert.equal(f.state(ordinary), 'received');
  assert.deepEqual(statuses(f, first), ['pending']);
});

test('前序回合仍在生成时，后到的 @ 等到安全边界即可提交且不超龄', async t => {
  const f = fixture(t, { maxAgeMs: 8000, replyTtlMs: 60_000 });
  const first = f.receive(0, 1, '@羽羽 第一题', { ...directText, senderId: 'alice' });
  await f.tick(4000);
  const urgent = f.receive(4500, 2, '@羽羽 这一条要先处理', { ...directText, senderId: 'bob' });
  await f.tick(8499);
  assert.equal(f.state(urgent), 'received');
  assert.equal(f.turns.size, 1);
  await f.tick(8500);
  assert.equal(f.state(first), 'processing');
  assert.equal(f.state(urgent), 'processing');
  assert.match(f.turns.get(f.work(urgent).request_id).text, /这一条要先处理/u);
  assert.equal(f.dispatcher.inboundTimer, null);
});

test('超龄、撤回和未准入的 group_deferred 不会维持重查定时器', async t => {
  for (const stillProcessing of [true, false]) {
    await t.test(stillProcessing ? 'processing' : 'finished', async t => {
      const f = fixture(t, { maxAgeMs: 8000, replyTtlMs: 60_000 });
      const first = f.receive(0, 1, '@羽羽 第一轮', { ...directText, senderId: 'alice' });
      await f.tick(4000);
      const expired = f.receive(5000, 2, '@羽羽 超龄', { ...directText, senderId: 'bob' });
      const revoked = f.receive(5500, 3, '@羽羽 撤回', { ...directText, senderId: 'chloe' });
      const denied = f.message(4, '这条没有准入', { ...groupText, senderId: 'dave' });
      f.ledger.receive([denied], f.now());
      f.revoked.add(revoked.eventId);
      if (!stillProcessing) finishGroup(f, first);
      await f.tick(13_000);
      assert.deepEqual([f.state(expired), f.state(revoked), f.state(denied)], ['expired', 'failed', 'ignored']);
      assert.equal(f.dispatcher.inboundTimer, null);
      assert.equal(f.turns.size, 1);
    });
  }
});

test('跨发送者攒批以事务吸收已入站的消息，生成失败后恢复附件', async t => {
  const f = fixture(t);
  const first = f.receive(0, 1, '@羽羽 先看这条', { ...directText, senderId: 'alice' });
  await f.tick(4000);
  const next = f.receive(5000, 2, '@羽羽 还有第一处', { ...directText, senderId: 'bob' });
  const child = f.receive(10_000, 3, '@羽羽 我来补第二处', { ...directText, senderId: 'chloe' });
  finishGroup(f, first);
  await f.tick(10_001);
  const sent = f.ledger.claim(accountId, f.now(), 30_000, generation);
  f.ledger.executing(sent.command_id, sent.lease_id, f.now());
  confirmGroup(f, sent, f.now());
  await f.tick(10_002);
  assert.deepEqual(JSON.parse(f.work(next).batch_source_ids), [child.eventId]);
  assert.equal(f.state(child), 'skipped');
  assert.deepEqual(f.boundary.dependencies(next.eventId).map(proof => proof.sourceEventId), [first.eventId, child.eventId]);
  f.finish(next, { status: 'rejected', reason: 'test-failure' });
  await f.tick(10_003);
  assert.equal(f.state(next), 'failed');
  assert.equal(f.state(child), 'received');
  assert.equal(f.ledger.db.prepare('SELECT 1 FROM absorbed_group_events WHERE event_id=?').get(child.eventId), undefined);
});

test('在途配额覆盖生成和多泡队列，确认首泡后只记同一轮，取消会释放配额', async t => {
  const f = fixture(t, { groupChat: { enabled: true, continuous: true, maxBubbles: 3, maxRepliesPerMinute: 2, engagedQuota: true } });
  const peer = f.dispatcher.chatOf(groupId);
  const decision = () => f.dispatcher.decideGroupCapture(f.message(99, '没有点名的接话', { ...groupText, senderId: 'other' }), peer);
  const first = f.receive(0, 1, '@羽羽 试一下配额', { ...directText, senderId: 'alice' });
  await f.tick(4000);
  assert.equal(decision(), null);
  assert.notEqual(f.dispatcher.groupGate.stats().perChat[groupId].lastReason, 'engaged');
  assert.equal(f.dispatcher.groupGate.stats().perChat[groupId].repliesLastHour, 0);
  f.dispatcher.groupGate.noteConfirmedReply(groupId, { turnKey: 'warmup', at: start - 1000 });
  assert.equal(decision(), null);
  assert.equal(f.dispatcher.groupGate.stats().perChat[groupId].lastReason, 'quota-minute');

  finishGroup(f, first, ['先把这个看完', '待会帮你核对一下']);
  await f.tick(4001);
  assert.deepEqual(statuses(f, first), ['pending', 'pending']);
  assert.equal(decision(), null);
  f.ledger.db.prepare("UPDATE inbox SET state='processing' WHERE event_id=?").run(first.eventId);
  await f.tick(60_000);
  assert.equal(decision(), 'engaged', '同一事件同时有 work 和 outbox 时只占一个名额');
  f.ledger.db.prepare("UPDATE inbox SET state='outbox-created' WHERE event_id=?").run(first.eventId);
  const lease = f.ledger.claim(accountId, f.now(), 30_000, generation);
  f.ledger.executing(lease.command_id, lease.lease_id, f.now());
  confirmGroup(f, lease, f.now());
  assert.equal(decision(), 'engaged', '确认首泡后，待发的第二泡没有重复占配额');
  assert.equal(f.dispatcher.groupGate.stats().perChat[groupId].repliesLastHour, 2);

  const fresh = fixture(t, { groupChat: { enabled: true, continuous: true, maxBubbles: 3, maxRepliesPerMinute: 2, engagedQuota: true } });
  fresh.dispatcher.groupGate.noteConfirmedReply(groupId, { turnKey: 'warmup', at: start - 1000 });
  const active = fresh.receive(0, 1, '要不看看这个', { ...groupText, senderId: 'alice' });
  await fresh.tick(4000);
  finishGroup(fresh, active, ['我找到了结果', '这里还有个细节']);
  await fresh.tick(4001);
  const decide = () => fresh.dispatcher.decideGroupCapture(fresh.message(99, '顺便再看这条', { ...groupText, senderId: 'bob' }), peer);
  assert.equal(decide(), null);
  assert.equal(fresh.dispatcher.groupGate.stats().perChat[groupId].lastReason, 'quota-minute');
  assert.equal(fresh.ledger.cancelStaleGroupDraft(active.eventId, { now: fresh.now(), isStale: () => true }), true);
  assert.equal(decide(), 'engaged');
});

test('翻篇撤稿保护首泡、直叫和已吸收来源', async t => {
  for (const phase of ['before-enqueue', 'pending', 'leased', 'executing', 'confirmed', 'unknown', 'direct']) {
    await t.test(phase, async t => {
      const { transportFile, observe } = observationStore(t);
      const f = fixture(t, { transportFile });
      f.dispatcher.groupGate.noteConfirmedReply(groupId, { turnKey: 'warmup', at: start - 1000 });
      const old = f.receive(0, 1, '先聊老话题', { ...(phase === 'direct' ? directText : groupText), senderId: 'alice' });
      const absorbed = f.message(2, '老话题再补一句', { ...groupText, senderId: 'alice', sentAt: start + 1000 });
      observe(old);
      observe(absorbed);
      await f.tick(4000);
      assert.deepEqual(JSON.parse(f.work(old).batch_source_ids), [absorbed.eventId]);
      finishGroup(f, old, ['上一件先这么办', '后头补个小细节']);
      if (phase !== 'before-enqueue') await f.tick(4001);
      let first;
      if (['leased', 'executing', 'confirmed', 'unknown'].includes(phase)) {
        first = f.ledger.claim(accountId, f.now(), 30_000, generation);
        if (phase !== 'leased') f.ledger.executing(first.command_id, first.lease_id, f.now());
        if (phase === 'confirmed') confirmGroup(f, first, f.now());
        if (phase === 'unknown') f.ledger.result({ commandId: first.command_id, leaseId: first.lease_id, status: 'unknown' }, f.now());
      }

      const newer = f.receive(5000, 3, '换个话题说晚饭', { ...groupText, senderId: 'bob' });
      observe(newer);
      observe(f.message(4, '自己发的话不算', { ...groupText, senderId: accountId }), { disposition: 'self' });
      observe(f.message(5, '这条只是图片', { ...groupText, senderId: 'chloe' }), { disposition: 'media', sourceType: '图片' });
      if (phase !== 'before-enqueue') {
        await f.tick(5500);
        assert.equal(f.state(old), 'outbox-created', '同一条跨库只算一次，自己和图片不算');
      }
      const later = f.message(6, '我也想问吃什么', { ...groupText, senderId: 'chloe', sentAt: start + 6000 });
      observe(later);
      await f.tick(6500);
      const cancellable = ['before-enqueue', 'pending', 'leased'].includes(phase);
      if (cancellable) {
        assert.equal(f.state(old), 'cancelled');
        assert.equal(f.work(old).reason, 'stale-group-topic');
        assert.deepEqual(statuses(f, old), phase === 'before-enqueue' ? [] : ['cancelled', 'cancelled']);
        assert.equal(f.ledger.cancelStaleGroupDraft(old.eventId, { now: f.now(), isStale: () => true }), false);
        if (first) assert.throws(() => f.ledger.executing(first.command_id, first.lease_id, f.now()), /租约失效/u);
        await f.tick(6501);
        assert.equal(f.state(newer), 'processing');
        assert.deepEqual(JSON.parse(f.work(newer).batch_source_ids), [later.eventId]);
        f.boundary.finishRepair(f.work(old).session_id, f.boundary.repairPlan(f.work(old).session_id), [], f.policy.revision);
        f.ledger.receive([absorbed], f.now());
        assert.equal(f.state(absorbed), 'skipped');
      } else {
        assert.deepEqual(statuses(f, old), [phase === 'direct' ? 'pending' : phase, 'pending']);
        assert.equal(f.state(old), 'outbox-created');
        assert.equal(f.state(newer), 'received');
      }
    });
  }
});

test('撤稿后可用仍符合群准入的观测消息接管一轮', async t => {
  const { transportFile, observe } = observationStore(t);
  const f = fixture(t, { transportFile });
  f.dispatcher.groupGate.noteConfirmedReply(groupId, { turnKey: 'warmup', at: start - 1000 });
  const old = f.receive(0, 1, '老话题先搁着', { ...groupText, senderId: 'alice' });
  await f.tick(4000);
  finishGroup(f, old);
  await f.tick(4001);
  const earlier = f.message(2, '大家想吃面吗', { ...groupText, senderId: 'bob', sentAt: start + 5000 });
  const latest = f.message(3, '我想吃牛肉面', { ...groupText, senderId: 'chloe', sentAt: start + 6000, mentionedSelf: false });
  observe(earlier);
  observe(latest);
  await f.tick(6500);
  assert.deepEqual(statuses(f, old), ['cancelled']);
  assert.equal(f.state(latest), 'processing');
  assert.deepEqual(JSON.parse(f.work(latest).batch_source_ids), [earlier.eventId]);
  assert.equal(f.ledger.receive([latest], f.now())[0].duplicate, true);
  assert.equal(f.turns.size, 2);
});

test('Node 撤回 prepare 中的租约，Python spool 立即放行同群 @ 回复', { timeout: 15_000 }, async t => {
  const { transportFile, observe } = observationStore(t);
  const f = fixture(t, { transportFile });
  const token = 'cancelled-lease-roundtrip-fixture-token';
  const server = await createTransportServer({ ledger: f.ledger, accountId, generation, token, boundary: f.boundary, now: f.now });
  t.after(() => server.close());
  f.dispatcher.groupGate.noteConfirmedReply(groupId, { turnKey: 'warmup', at: start - 1000 });
  const first = f.receive(0, 1, '沿着原来的话题继续聊', { ...groupText, senderId: 'alice' });
  await f.tick(4000);
  finishGroup(f, first);
  await f.tick(4001);
  const python = resolve('../whale-girl-3.4.6-full/runtime/python/python.exe');
  const child = spawn(python, ['tests/fixtures/cancelled-lease-roundtrip.py', server.url,
    join(dirname(transportFile), 'sender.sqlite'), accountId, generation], {
    windowsHide: true, env: { ...process.env, YUYU_FIXTURE_TOKEN: token }, stdio: ['pipe', 'pipe', 'pipe'],
  });
  t.after(() => { if (child.exitCode === null) child.kill(); });
  const done = once(child, 'close');
  const lines = createInterface({ input: child.stdout });
  const output = [];
  let error = '';
  child.stderr.setEncoding('utf8').on('data', chunk => { error += chunk; });
  let urgent;
  for await (const line of lines) {
    if (line !== 'preparing') { output.push(line); continue; }
    assert.deepEqual(statuses(f, first), ['leased']);
    observe(f.message(2, '大家换个话题，讨论晚饭', { ...groupText, senderId: 'bob', sentAt: start + 5000 }));
    urgent = f.receive(6000, 3, '@羽羽 现在有个急事', { ...directText, senderId: 'chloe' });
    observe(urgent);
    await f.tick(6001);
    assert.deepEqual(statuses(f, first), ['cancelled']);
    finishGroup(f, urgent, ['我在，先说急事']);
    await f.tick(6002);
    child.stdin.end('resume\n');
  }
  const [code] = await done;
  assert.equal(code, 0, error);
  assert.deepEqual(JSON.parse(output.join('\n')), { urgentSource: urgent.eventId, writes: ['我在，先说急事'], actions: 1 });
  assert.deepEqual(statuses(f, urgent), ['confirmed']);
  assert.deepEqual(statuses(f, first), ['cancelled']);
});

test('已被吸收的主人非 @ 发言保护普通草稿，后来翻篇仍不撤稿', async t => {
  const { transportFile, observe } = observationStore(t);
  const f = fixture(t, { transportFile });
  f.dispatcher.groupGate.noteConfirmedReply(groupId, { turnKey: 'warmup', at: start - 1000 });
  const first = f.receive(0, 1, '还是看看原来的路线', { ...groupText, senderId: 'alice' });
  const owner = f.message(2, '我同意沿原路线走', { ...groupText, senderId: 'owner', sentAt: start + 1000 });
  // The owner is present in the transport observations even if no separate inbound row was uploaded.
  observe(owner);
  await f.tick(4000);
  assert.deepEqual(JSON.parse(f.work(first).batch_source_ids), [owner.eventId]);
  finishGroup(f, first);
  await f.tick(4001);
  const leased = f.ledger.claim(accountId, f.now(), 30_000, generation);
  for (const [n, text] of [[3, '换个话题，今晚点什么'], [4, '那就点火锅吧']]) {
    observe(f.message(n, text, { ...groupText, senderId: 'bob', sentAt: start + 2000 + n * 1000 }));
  }
  await f.tick(6500);
  assert.equal(f.state(first), 'outbox-created');
  assert.deepEqual(statuses(f, first), ['leased']);
  assert.equal(f.ledger.executing(leased.command_id, leased.lease_id, f.now()).executing, true);
});

test('私聊 4 秒静默合为一轮，别的会话独立推进且重复入站不会另开轮', async t => {
  const f = fixture(t);
  const other = f.receive(0, 1, '另一个会话先到了', { chatId: 'other', senderId: 'other' });
  await f.tick(0);
  const first = f.receive(3000, 2, '帮我看一下明天的天气');
  await f.tick(4000);
  assert.equal(f.turns.size, 1);
  assert.ok(f.work(other));
  assert.equal(f.state(first), 'received');
  const second = f.receive(6200, 3, '只要看下午就行');
  await f.tick(10_199);
  assert.equal(f.turns.size, 1);
  await f.tick(10_200);
  assert.equal(f.turns.size, 2);
  assert.deepEqual(JSON.parse(f.work(first).batch_source_ids), [second.eventId]);
  assert.equal(f.state(second), 'skipped');
  const turn = f.finish(first);
  assert.match(turn.text, /帮我看一下明天的天气[\s\S]*只要看下午就行/u);
  assert.deepEqual(f.boundary.dependencies(first.eventId).map(proof => proof.sourceEventId), [second.eventId]);
  await f.tick(10_201);
  assert.deepEqual(f.ledger.db.prepare('SELECT text FROM outbox WHERE event_id=?').all(first.eventId).map(row => row.text), ['好，我一起看。']);
  f.ledger.receive([first, second], f.now());
  await f.tick(20_000);
  assert.equal(f.turns.size, 2);
});

test('连续追加时 8 秒到期就提交，重启前的积压立即按旧账本恢复', async t => {
  const f = fixture(t, { beforeStartup: true });
  await f.tick(0);
  assert.equal(f.turns.size, 1);
  const first = f.receive(0, 1, '甲的第一句', { chatId: 'other', senderId: 'other' });
  const others = [3000, 6000, 7900].map((at, index) =>
    f.receive(at, index + 2, '甲的补充' + index, { chatId: 'other', senderId: 'other' }));
  await f.tick(7999);
  assert.equal(f.turns.size, 1);
  await f.tick(8000);
  assert.equal(f.turns.size, 2);
  assert.deepEqual(JSON.parse(f.work(first).batch_source_ids), others.map(event => event.eventId));
});

test('正好九条时立即提交满批，之后到达的消息单独等待', async t => {
  const f = fixture(t);
  const events = Array.from({ length: 9 }, (_, i) => f.receive(i * 100, i + 1, '连续补充第 ' + (i + 1) + ' 句'));
  await f.tick(800);
  assert.equal(f.turns.size, 1);
  assert.deepEqual(JSON.parse(f.work(events[0]).batch_source_ids), events.slice(1).map(event => event.eventId));
  const next = f.receive(900, 10, '下一批的开头');
  f.finish(events[0]);
  await f.tick(901);
  assert.equal(f.state(next), 'received');
});

test('群聊不会跨过仅写入观测表的其他人发言或同一人发的图片', async t => {
  for (const [sourceType, withBoundary] of [['文本', true], ['图片', false]]) {
    await t.test(sourceType, async t => {
      const { transportFile, observe } = observationStore(t);
      const f = fixture(t, { transportFile, withBoundary });
      const group = { chatType: 'group', chatId: groupId, senderId: 'alice', groupTrigger: 'mention', mentionedSelf: true };
      const first = f.receive(0, 1, '@羽羽 前半句', group);
      // 微信可能给这一秒的三条消息同一个 sentAt，仍按来源游标分开。
      const next = f.receive(1000, 3, '@羽羽 后半句', { ...group, sentAt: first.sentAt });
      const between = f.message(2, '插话', { ...group, sentAt: first.sentAt });
      observe(between, {
        sourceType,
        senderId: sourceType === '文本' ? 'bob' : group.senderId,
        disposition: sourceType === '文本' ? 'text' : 'media',
      });
      await f.tick(1000);
      assert.equal(f.turns.size, 1);
      assert.equal(f.work(first).batch_source_ids, null);
      assert.equal(f.state(next), 'received');
      assert.doesNotMatch(f.turns.get(f.work(first).request_id).text, /后半句/u);
    });
  }
});

test('群聊在不同发送者处截断，失败后的同人附件恢复', async t => {
  const f = fixture(t);
  const group = { chatType: 'group', chatId: groupId, senderId: 'member', groupTrigger: 'mention', mentionedSelf: true };
  const first = f.receive(0, 1, '@羽羽 先看这句', group);
  const second = f.receive(2000, 2, '@羽羽 我接着补一句', group);
  const third = f.receive(2100, 3, '@羽羽 我是另一个人', { ...group, senderId: 'member2' });
  await f.tick(2100);
  assert.deepEqual(JSON.parse(f.work(first).batch_source_ids), [second.eventId]);
  assert.equal(f.state(third), 'received');
  f.finish(first, { status: 'rejected', reason: 'test-failure' });
  await f.tick(2101);
  assert.equal(f.state(second), 'received');
});

test('群聊拍一拍可以越过仍在静默窗口中的普通文本', async t => {
  const f = fixture(t);
  const group = { chatType: 'group', chatId: groupId, senderId: 'member', groupTrigger: 'mention', mentionedSelf: true };
  const first = f.receive(0, 1, '@羽羽 还没说完', group);
  const pat = f.receive(1000, 2, '拍了拍羽羽', { ...group, kind: 'pat', groupTrigger: 'pat', patKind: 'call' });
  await f.tick(1000);
  assert.equal(f.state(first), 'received');
  assert.ok(f.work(pat));
  assert.equal(f.work(pat).batch_source_ids, null);
});

test('输入准备时附件撤回会整轮回滚，只恢复仍有效的入站', async t => {
  const f = fixture(t);
  const first = f.receive(0, 1, '开头');
  const removed = f.receive(1000, 2, '已被撤回的补充');
  const surviving = f.receive(2000, 3, '还有效的补充');
  const turnText = f.dispatcher.turnText.bind(f.dispatcher);
  f.dispatcher.turnText = async (...args) => {
    f.revoked.add(removed.eventId);
    return turnText(...args);
  };
  await f.tick(6000);
  assert.equal(f.turns.size, 0);
  assert.equal(f.work(first), undefined);
  assert.equal(f.state(first), 'received');
  assert.equal(f.state(removed), 'skipped');
  assert.equal(f.state(surviving), 'received');
  assert.equal(f.ledger.db.prepare('SELECT count(*) AS n FROM absorbed_group_events').get().n, 0);
  await f.tick(6001);
  assert.deepEqual(f.boundary.dependencies(first.eventId).map(proof => proof.sourceEventId), [surviving.eventId]);
});

test('话题梗概只在输入和会话来源提交后记为已注入', async t => {
  for (const failure of ['turnText', 'policy-rollback', 'rememberTurnSources']) {
    await t.test(failure, async t => {
      const topic = { fingerprint: 'fixture-topic', text: '【群聊话题梗概】前面在讨论纸飞机。', sourceIds: [] };
      const f = fixture(t, {
        groupObserver: { config: { summaryEnabled: true }, topicContext: () => topic },
        memoryGroupActiveContextTurns: 2,
      });
      const first = f.receive(0, 1, '@羽羽 这一轮会中断', { ...directText, senderId: 'alice' });
      const turnText = f.dispatcher.turnText.bind(f.dispatcher);
      const remember = f.boundary.rememberTurnSources.bind(f.boundary);
      f.dispatcher.turnText = async (event, body, options) => {
        assert.ok(body.includes(topic.text));
        assert.equal(f.dispatcher.injectedTopicSummaries.size, 0);
        if (failure === 'turnText') throw new Error('fixture input failed');
        if (failure === 'policy-rollback') f.policy.revision = 'policy:2';
        return turnText(event, body, options);
      };
      if (failure === 'rememberTurnSources') {
        f.boundary.rememberTurnSources = (...args) => {
          remember(...args);
          throw new Error('fixture source commit failed');
        };
      }
      await f.tick(4000);
      assert.equal(f.work(first)?.input_text ?? null, null);
      assert.equal(f.dispatcher.injectedTopicSummaries.size, 0);
      assert.equal(f.turns.size, 0);
      f.dispatcher.turnText = turnText;
      f.boundary.rememberTurnSources = remember;
      f.revoked.add(first.eventId);
      await f.tick(4001);
      f.dispatcher.groupGate.noteConfirmedReply(groupId, { turnKey: 'warmup', at: start + 4000 });
      const next = f.receive(5000, 2, '接着聊纸飞机吧', { ...groupText, senderId: 'bob' });
      assert.equal(f.dispatcher.groupAdmission.reason(next), 'engaged');
      await f.tick(9000);
      const work = f.work(next);
      assert.ok(f.turns.get(work.request_id).text.includes(topic.text));
      assert.deepEqual(f.dispatcher.injectedTopicSummaries.get(work.session_id), { eventId: next.eventId, key: topic.fingerprint });
      const later = f.message(3, '@羽羽 再说一句', { ...directText, senderId: 'bob' });
      assert.ok(!f.dispatcher.turnBody(later, true, '', '', work.session_id, new Set()).includes(topic.text));
    });
  }
});

test('Session Repair 取消未发送的回复并恢复合批附件', async t => {
  const f = fixture(t);
  const first = f.receive(0, 1, '第一句');
  const second = f.receive(1000, 2, '安全补充');
  await f.tick(5000);
  f.finish(first);
  await f.tick(5001);
  const { session_id: sessionId } = f.work(first);
  assert.equal(f.state(second), 'skipped');
  const plan = f.boundary.repairPlan(sessionId);
  f.boundary.finishRepair(sessionId, plan, [], f.policy.revision);
  assert.equal(f.ledger.db.prepare('SELECT status FROM outbox').get().status, 'cancelled');
  assert.equal(f.state(second), 'received');
});

test('Session Repair 保留合法结束回合的吸收记录和子消息去重', async t => {
  for (const [chatType, action, reason] of [
    ['group', 'skip', 'group-tool-skip'],
    ['group', 'dive', 'group-dive'],
    ['group', 'close', 'conversation-closed'],
    ['private', 'close', 'conversation-closed'],
  ]) {
    await t.test(chatType + ' ' + action, async t => {
      const group = chatType === 'group';
      const { transportFile, observe } = group ? observationStore(t) : {};
      const f = fixture(t, { transportFile, privateToolReplies: true, closure: { enabled: true } });
      if (group) f.dispatcher.groupGate.noteConfirmedReply(groupId, { turnKey: 'warmup', at: start - 1000 });
      const extra = group ? { chatType, chatId: groupId, senderId: 'member', groupTrigger: 'conversation' } : {};
      const first = f.receive(0, 1, '今天的事都做完了', extra);
      const second = group ? f.message(2, '我先下线啦', { ...extra, sentAt: start + 1000 })
        : f.receive(1000, 2, '我先下线啦');
      if (group) observe(second);
      await f.tick(5000);
      const { session_id: sessionId, request_id: requestId, batch_source_ids: batchIds } = f.work(first);
      assert.deepEqual(JSON.parse(batchIds), [second.eventId]);
      if (group) {
        assert.deepEqual(f.dispatcher.groupAdmission.admit([second]), [second.eventId]);
        f.ledger.receive([second], f.now());
      }
      assert.equal(f.state(second), 'skipped');
      const result = f.dispatcher[group ? 'groupAction' : 'privateAction'](sessionId, action, { reason: '话题已结束' },
        { id: 'end', name: `yuyu_${chatType}_${action}` });
      assert.equal(result.accepted, true);
      f.finish(first, { text: '' });
      await f.tick(5001);
      assert.equal(f.state(first), 'skipped');
      assert.equal(f.work(first).reason, reason);
      assert.equal(f.ledger.db.prepare('SELECT count(*) AS n FROM outbox').get().n, 0);
      f.policy.revision = 'policy:tightened';
      const plan = f.boundary.repairPlan(sessionId);
      assert.ok(plan.requests.some(request => request.requestIds.includes(requestId)));
      f.boundary.finishRepair(sessionId, plan, [], f.policy.revision);
      assert.equal(f.state(second), 'skipped');
      assert.equal(f.ledger.db.prepare('SELECT parent_event_id FROM absorbed_group_events WHERE event_id=?')
        .get(second.eventId).parent_event_id, first.eventId);
      assert.equal(f.ledger.receive([second], f.now())[0].duplicate, true);
      await f.tick(10_000);
      assert.equal(f.turns.size, 1);
    });
  }
});

test('父事件运行前撤回时仍释放其未撤回的附件', async t => {
  for (const skipped of [false, true]) {
    await t.test(skipped ? '修复已标记撤回并跳过的轮次' : '调度时发现撤回', async t => {
      const f = fixture(t);
      const first = f.receive(0, 1, '会被撤回的第一句');
      const second = f.receive(1000, 2, '安全补充');
      await f.tick(5000);
      assert.equal(f.state(second), 'skipped');
      f.policy.revokeWechatSource(first.eventId);
      if (skipped) {
        const { session_id: sessionId } = f.work(first);
        f.ledger.skip(first.eventId, 'memory-source-changed', f.now());
        f.boundary.finishRepair(sessionId, f.boundary.repairPlan(sessionId), [], f.policy.revision);
      } else {
        await f.tick(5001);
      }
      assert.equal(f.work(first).reason, 'memory-source-changed');
      assert.equal(f.state(second), 'received');
    });
  }
});

test('静默窗口不阻止既有 outbox 被领取，未执行的回复过期时释放附件', async t => {
  const f = fixture(t, { replyTtlMs: 600 });
  const first = f.receive(0, 1, '第一句');
  const second = f.receive(1000, 2, '安全补充');
  await f.tick(5000);
  f.finish(first);
  await f.tick(5001);
  const next = f.receive(5002, 3, '这一句等待下一轮');
  await f.tick(5002);
  assert.equal(f.state(next), 'received');
  const command = f.ledger.claim(accountId, f.now(), 100, generation);
  assert.equal(command.event_id, first.eventId);
  assert.equal(f.ledger.claim(accountId, start + 5601, 100, generation, null, () => false), null);
  assert.equal(f.ledger.status(command.command_id).status, 'expired');
  assert.equal(f.state(second), 'received');
});

test('执行授权后报告来源变化，仅在整轮未发送时重跑安全的合批消息', async t => {
  for (const [name, withBoundary, count, confirmed] of [
    ['单泡未发送', true, 1, false],
    ['双泡均未发送', true, 2, false],
    ['双泡首泡已确认', true, 2, true],
    ['关闭记忆边界仍恢复安全附件', false, 1, false],
  ]) {
    await t.test(name, async t => {
      const f = fixture(t, { withBoundary });
      const first = f.receive(0, 1, '第一句');
      const changed = f.receive(1000, 2, '后来变化的补充');
      const safe = f.receive(2000, 3, '还有另一句补充');
      await f.tick(6000);
      const bubbles = ['好，我先把前面那段看完。', '晚一点再看看最后的补充。'].slice(0, count);
      f.finish(first, { text: bubbles.join('\n\n') });
      await f.tick(6001);
      const statuses = () => f.ledger.db.prepare('SELECT status FROM outbox WHERE event_id=? ORDER BY bubble')
        .all(first.eventId).map(row => row.status);
      assert.deepEqual(statuses(), bubbles.map(() => 'pending'));
      const post = await transport(t, f);
      let { command } = await post('claim');
      assert.equal(command.focusPolicy, 'background-only');
      assert.deepEqual(command.memorySources.map(proof => proof.sourceEventId), [changed.eventId, safe.eventId]);
      await post('executing', { commandId: command.commandId, leaseId: command.leaseId });
      if (confirmed) {
        await post('receipts', { receipt: { commandId: command.commandId, leaseId: command.leaseId, status: 'confirmed',
          evidence: { kind: 'observed-self-message', messageId: f.message(10, '').eventId, accountId, generation,
            chatId: first.chatId, chatType: first.chatType, text: command.text, observedAt: f.now() } } });
        await f.tick(6451);
        ({ command } = await post('claim'));
        assert.equal(command.text, bubbles[1]);
        await post('executing', { commandId: command.commandId, leaseId: command.leaseId });
      }
      const { commandId, leaseId } = command;
      await post('receipts', { receipt: { commandId, leaseId, status: 'failed',
        evidence: { kind: 'changed-memory-source', sourceEventId: changed.eventId } } });
      assert.equal(f.state(changed), 'skipped');
      assert.equal(f.state(safe), confirmed ? 'skipped' : 'received');
      assert.deepEqual(statuses(), confirmed ? ['confirmed', 'failed'] : count === 2 ? ['failed', 'cancelled'] : ['failed']);
      const retried = withBoundary && !confirmed;
      assert.equal(f.state(first), retried ? 'received' : 'outbox-created');
      assert.equal(Boolean(f.work(first)), !retried);
      assert.equal((await post('claim')).command, null);
      await f.tick(7000);
      assert.equal(f.turns.size, confirmed ? 1 : 2);
      if (retried) {
        assert.match(f.work(first).request_id, /:source-retry$/u);
        assert.equal(f.work(changed), undefined);
      } else if (!withBoundary) {
        assert.ok(f.work(safe));
      }
    });
  }
});

test('图片和拍一拍的成长观察保留文字回复能力，旧记录中的非文本来源也不会污染边界', async t => {
  const f = fixture(t);
  const dir = mkdtempSync(join(tmpdir(), 'yuyu-coalesce-growth-'));
  const store = new MemoryStore(join(dir, 'memory.sqlite'), join(dir, 'revocations.sqlite'), { now: f.now });
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }); });
  store.policy = { ...f.policy, authorizeGrowth: () => true };
  const growth = new GrowthJournal(store, { now: f.now });
  const turn = event => ({ event, principal: event, destination: event, scope: JSON.stringify([accountId, 'private', event.chatId]) });
  const input = { kind: 'boundary', topic: 'boundary.nickname', text: '不喜欢这个外号', quote: '以后别叫我这个外号' };
  const image = f.receive(0, 1, input.quote, { kind: 'image', media: { error: 'fixture' } });
  const pat = f.receive(100, 2, input.quote, { kind: 'pat', patKind: 'call' });
  for (const event of [image, pat]) {
    assert.equal(growth.observe(turn(event), input).saved, false);
  }
  assert.equal(store.db.prepare('SELECT count(*) AS n FROM growth_entries').get().n, 0);

  // Seed a record in the shape written by older releases.
  const written = growth.observe(turn({ ...image, kind: 'text' }), input);
  assert.ok(written.id);
  assert.equal(store.db.prepare('SELECT event_id FROM growth_entries WHERE id=?').get(written.id).event_id, image.eventId);
  // These two earlier events are complete. The next reply is for the real text batch.
  f.ledger.skip(image.eventId);
  f.ledger.skip(pat.eventId);
  const first = f.receive(1000, 3, '接着聊游戏吧');
  const safe = f.receive(2000, 4, '今晚有时间');
  await f.tick(6000);
  const { session_id: sessionId } = f.work(first);
  const ids = new Set();
  assert.match(growth.contextForTurn(turn(first), { sourceIds: ids }), /不喜欢这个外号/u);
  assert.ok(growth.personEntriesForTurn({ destination: { ...first, scope: turn(first).scope },
    subjects: [first.senderId], sourceIds: ids }).get(first.senderId).length);
  f.boundary.track(first.eventId, sessionId, [...ids, pat.eventId]);
  for (const table of ['core_wechat_sources', 'core_wechat_session_sources']) {
    assert.equal(f.ledger.db.prepare(`SELECT count(*) AS n FROM ${table} WHERE source_id IN (?,?)`).get(image.eventId, pat.eventId).n, 0);
  }
  f.finish(first);
  await f.tick(6001);
  const post = await transport(t, f);
  const { command } = await post('claim');
  assert.deepEqual(command.memorySources.map(proof => proof.sourceEventId), [safe.eventId]);

  const later = f.receive(6100, 5, '下一轮');
  // Simulate a stale recall referencing a revoked text row as well as a missing text row.
  const missing = f.message(6, '').eventId;
  f.revoked.add(safe.eventId);
  f.boundary.track(later.eventId, sessionId, [safe.eventId]);
  assert.ok(f.ledger.db.prepare('SELECT 1 FROM core_wechat_sources WHERE event_id=? AND source_id=?').get(later.eventId, safe.eventId));
  assert.equal(f.boundary.dependencies(later.eventId), null);
  f.revoked.delete(safe.eventId);
  assert.equal(f.boundary.dependencies(later.eventId).length, 1);
  f.boundary.track(later.eventId, sessionId, [missing]);
  assert.equal(f.boundary.dependencies(later.eventId), null);
});

test('安静窗口用短定时器唤醒，停止时取消尚未到期的唤醒', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let wakes = 0;
  const f = fixture(t, { onInboundReady: () => { wakes++; } });
  f.receive(0, 1, '留到窗口结束再回');
  await f.tick(0);
  t.mock.timers.tick(3999);
  assert.equal(wakes, 0);
  t.mock.timers.tick(1);
  assert.equal(wakes, 1);

  f.receive(4000, 2, '另一个窗口', { chatId: 'other', senderId: 'other' });
  await f.tick(4000);
  f.controller.abort();
  t.mock.timers.tick(8000);
  assert.equal(wakes, 1);
});

test('单条明确解决仅撤销同一提问人的未执行稿，补充不计翻篇，纯取消不接管', async t => {
  for (const mode of ['resolved', 'other', 'supplements', 'replace']) {
    const { transportFile, observe } = observationStore(t);
    const f = fixture(t, { transportFile });
    f.dispatcher.groupGate.noteConfirmedReply(groupId, { turnKey: 'prior', at: start - 1000 });
    const old = f.receive(0, 40, '帮我找一下这款游戏', { ...groupText, senderId: 'alice' });
    await f.tick(4000);
    finishGroup(f, old, ['我来看看', '找到啦']);
    await f.tick(4001);
    const next = f.message(41, mode === 'supplements' ? '补充一下' : mode === 'replace' ? '算了我找到了，帮我看看值不值' : '算了我找到了',
      { ...groupText, senderId: mode === 'other' ? 'bob' : 'alice', sentAt: start + 5000 });
    observe(next);
    if (mode === 'supplements') observe(f.message(42, '是手机版', { ...groupText, senderId: 'alice', sentAt: start + 5500 }));
    await f.tick(6000);
    const cancelled = ['resolved', 'replace'].includes(mode);
    assert.equal(f.state(old), cancelled ? 'cancelled' : 'outbox-created', mode);
    assert.deepEqual(statuses(f, old), Array(2).fill(cancelled ? 'cancelled' : 'pending'));
    await f.tick(12000);
    assert.equal(f.ledger.db.prepare('SELECT count(*) n FROM inbox WHERE event_id=?').get(next.eventId).n, Number(mode === 'replace'));
  }
});

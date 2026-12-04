import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Ledger } from '../src/delivery/ledger.js';
import { ChatRegistry } from '../src/delivery/chat-registry.js';
import { createTransportServer } from '../src/delivery/transport-server.js';
import { WechatMemoryBoundary } from '../src/adapters/wechat/memory-boundary.js';
import { TextDispatcher } from '../src/harness/text-dispatcher.js';
import { NativeSessions } from '../src/harness/sessions.js';
import { IdentityService } from '../src/core/identity.js';
import { MemoryPolicy } from '../src/core/policy.js';
import { MemoryStore } from '../src/memory/store.js';
import { MemoryRetrieval, formatItem } from '../src/memory/retrieval.js';
import { MemoryCoordinator } from '../src/memory/coordinator.js';
import { collectRecentCrossChannel } from '../src/memory/cross-channel.js';
import { budgetSegments, textSegment } from '../src/harness/context-builder.js';

const ACCOUNT = 'wxid_yuyu';
const EPOCH = 'epoch-v3';
const GROUP_ID = '10000000001@chatroom';
const OTHER_GROUP_ID = '999999@chatroom';
const MASTER_ID = 'wxid_master';
const FRIEND_ID = 'wxid_friend_xin';
const OTHER_MEMBER_ID = 'wxid_other_z3';

const wxId = n => 'wxdb:' + n.toString(16).padStart(64, '0');
const sha = text => createHash('sha256').update(text).digest('hex');

test('Fix 1 (3.2.10): clearSessionHistory 重置 sessionUsage 计数水位，终结逐轮失忆死循环', async t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'yuyu-amnesia-'));
  const ledger = new Ledger(path.join(dir, 'host.sqlite'));
  const store = new MemoryStore(path.join(dir, 'memory.sqlite'), path.join(dir, 'revocations.sqlite'));
  const identity = new IdentityService(store.journal);
  const policy = new MemoryPolicy({ store, identity, crossTalk: { mode: 'off' } });
  const boundary = new WechatMemoryBoundary({ ledger, policy, accountId: ACCOUNT, generation: EPOCH });
  t.after(() => { store.close(); ledger.close(); rmSync(dir, { recursive: true, force: true }); });

  let now = Date.parse('2026-11-24T08:00:00+08:00');
  let repairCalls = 0;
  let seq = 0;
  const turns = new Map();
  let dispatcher;
  const sessions = {
    async createInWorkspace() { return 'group-sess-' + (++seq); },
    async belongsTo(sid) { return sid.startsWith('group-sess-'); },
    async repairHistory(_sid, plan) {
      repairCalls++;
      assert.equal(plan.preserve, false);
      return [];
    },
    async final(_sid, requestId) {
      return turns.get(requestId)?.final ?? { status: 'absent' };
    },
    async submit(req) {
      const turnId = 'turn-' + (turns.size + 1);
      turns.set(req.requestId, { ...req, final: { status: 'ready', turnId, text: '' } });
      dispatcher.groupAction(req.sessionId, 'send', { text: '早呀' }, { id: 'call-' + turns.size, name: 'yuyu_group_send' });
    },
    activeTurn(_sid, requestId) { return turns.get(requestId)?.final?.turnId ?? null; },
  };

  dispatcher = new TextDispatcher({
    ledger, sessions, groupSessions: sessions, regularGroupSessions: sessions,
    workspace: { id: 'ws' }, accountId: ACCOUNT, generation: EPOCH, boundary,
    peers: [{ chatId: GROUP_ID, chatType: 'group', groupMode: 'regular', replying: true, members: { [FRIEND_ID]: 'xin' } }],
    sparseGroupCapture: true, deferGroupContext: true, groupToolReplies: true,
    sessionRotation: { enabled: false, maxChars: 1000, maxTurns: 24, summaryEvery: 30 },
    crossTalk: { mode: 'off' }, groupChat: { enabled: true, continuous: false, freeChatChance: 0 },
    signal: new AbortController().signal, now: () => now,
  });

  const peer = dispatcher.chatOf(GROUP_ID);
  const binding = await dispatcher.ensureSession(peer);
  boundary.recordSession(binding.session_id, boundary.revision);

  // 制造历史超标积累（1200 字 > maxChars 1000，模拟 197 轮累积的旧 event_work）
  for (let i = 1; i <= 3; i++) {
    const oldEv = {
      version: 1, accountId: ACCOUNT, generation: EPOCH, chatType: 'group', chatId: GROUP_ID,
      senderId: FRIEND_ID, eventId: wxId(i), sourceCursor: JSON.stringify({ shard: 'm', localId: i }),
      sentAt: now - 120_000 + i * 1000, kind: 'text', text: '旧消息-' + i, groupTrigger: 'mention', mentionedSelf: true,
    };
    ledger.receive([oldEv], now - 120_000);
    ledger.db.prepare('INSERT INTO event_work(event_id,session_id,request_id,created_at,expires_at,input_text) VALUES (?,?,?,?,?,?)')
      .run(oldEv.eventId, binding.session_id, 'old-req-' + i, now - 120_000, now + 60_000, '旧上下文'.repeat(100));
    ledger.db.prepare("UPDATE inbox SET state='replied' WHERE event_id=?").run(oldEv.eventId);
  }
  assert.ok(ledger.sessionUsage(binding.session_id).chars > 1000);

  // 第 1 次真实消息：超限应触发 1 次 clearSessionHistory 并把旧水位归零
  const ev1 = {
    version: 1, accountId: ACCOUNT, generation: EPOCH, chatType: 'group', chatId: GROUP_ID,
    senderId: FRIEND_ID, eventId: wxId(10), sourceCursor: JSON.stringify({ shard: 'm', localId: 10 }),
    sentAt: now, kind: 'text', text: '@羽羽 早', groupTrigger: 'mention', mentionedSelf: true,
  };
  assert.deepEqual(dispatcher.groupAdmission.admit([ev1]), [ev1.eventId]);
  ledger.receive([ev1], now);
  await dispatcher.tick();
  await dispatcher.tick();
  assert.equal(repairCalls, 1, '首次超限时清一次原生会话');
  const usageAfterFirst = ledger.sessionUsage(binding.session_id);
  assert.equal(usageAfterFirst.turns, 1, '只统计清零后的新回合，不再回算旧 event_work');
  assert.ok(usageAfterFirst.chars < 1000);

  // 第 2 次真实消息：不应再触发 clearSessionHistory 死循环
  now += 5000;
  const ev2 = {
    version: 1, accountId: ACCOUNT, generation: EPOCH, chatType: 'group', chatId: GROUP_ID,
    senderId: FRIEND_ID, eventId: wxId(11), sourceCursor: JSON.stringify({ shard: 'm', localId: 11 }),
    sentAt: now, kind: 'text', text: '@羽羽 今天有雨吗', groupTrigger: 'mention', mentionedSelf: true,
  };
  assert.deepEqual(dispatcher.groupAdmission.admit([ev2]), [ev2.eventId]);
  ledger.receive([ev2], now);
  await dispatcher.tick();
  await dispatcher.tick();
  assert.equal(repairCalls, 1, '第二轮严禁再次触发 clearSessionHistory');
  assert.equal(ledger.sessionUsage(binding.session_id).turns, 2);

  // 解绑会话时一并清理重置水位记录
  ledger.clearBindings(ACCOUNT, EPOCH);
  assert.equal(ledger.db.prepare('SELECT count(*) AS n FROM session_usage_resets').get().n, 0);
});

test('Fix 2 (3.2.10): 关闭 lifeState 仍固定注入北京时间锚点、当前消息时间戳、时间间隔与正确本地日期', t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'yuyu-time-'));
  const ledger = new Ledger(path.join(dir, 'host.sqlite'));
  const transportFile = path.join(dir, 'transport.sqlite');
  const transport = new DatabaseSync(transportFile);
  const store = new MemoryStore(path.join(dir, 'memory.sqlite'), path.join(dir, 'revocations.sqlite'));
  transport.exec('CREATE TABLE observations(source_id TEXT PRIMARY KEY,payload TEXT,hash TEXT)');
  t.after(() => { transport.close(); store.close(); ledger.close(); rmSync(dir, { recursive: true, force: true }); });

  const policy = { revision: 'policy-1:1', resolveWechat: event => event, authorizeSameConversationSource: () => true, sourceIsRevoked: () => false };
  const boundary = new WechatMemoryBoundary({ ledger, policy, accountId: ACCOUNT, generation: EPOCH, transportFile });
  const nowMs = Date.parse('2026-11-24T08:20:20+08:00');
  const midnightOldMs = Date.parse('2026-11-24T00:45:08+08:00'); // 与当前相差 7 小时 35 分钟

  const insertObs = transport.prepare('INSERT INTO observations VALUES (?, ?, ?)');
  insertObs.run(wxId(1), JSON.stringify({
    sourceId: wxId(1), accountId: ACCOUNT, generation: EPOCH, chatId: GROUP_ID, chatType: 'group',
    disposition: 'text', sourceType: '文本', senderId: FRIEND_ID, sentAt: Date.parse('2026-11-24T00:44:00+08:00'),
    text: '凌晨好困', sourceCursor: JSON.stringify({ shard: 'msg', localId: 1 }),
  }), 'h1');
  insertObs.run(wxId(2), JSON.stringify({
    sourceId: wxId(2), accountId: ACCOUNT, generation: EPOCH, chatId: GROUP_ID, chatType: 'group',
    disposition: 'text', sourceType: '文本', senderId: MASTER_ID, sentAt: midnightOldMs,
    text: '早点睡', sourceCursor: JSON.stringify({ shard: 'msg', localId: 2 }),
  }), 'h2');

  const dispatcher = new TextDispatcher({
    ledger, sessions: {}, workspace: { id: 'ws' }, accountId: ACCOUNT, generation: EPOCH, boundary,
    peers: [
      { chatId: MASTER_ID, chatType: 'private', displayName: '测试主人', isMaster: true, replying: true },
      { chatId: GROUP_ID, chatType: 'group', displayName: '张哥粉丝群', groupMode: 'regular', replying: true, members: { [FRIEND_ID]: 'xin', [MASTER_ID]: '测试主人' } },
    ],
    groupChat: { enabled: true, continuous: true, lifeState: false },
    crossTalk: { mode: 'off' }, groupToolReplies: true,
    signal: new AbortController().signal, now: () => nowMs,
  });

  const groupEvent = {
    version: 1, accountId: ACCOUNT, generation: EPOCH, chatType: 'group', chatId: GROUP_ID,
    senderId: FRIEND_ID, eventId: wxId(3), sourceCursor: JSON.stringify({ shard: 'msg', localId: 3 }),
    sentAt: nowMs, kind: 'text', text: '@羽羽 早', mentionedSelf: true,
  };
  const body = dispatcher.turnBody(groupEvent, true, '', '', 's1', new Set());
  assert.match(body, /【当前时间】2026-11-24 08:20（周二，北京时间）/u);
  assert.doesNotMatch(body, /【现在】|【你此刻】/u, '关闭 lifeState 时不注入【现在】/【你此刻】');
  assert.match(body, /--- 以上距当前消息已过约 7 小时 35 分钟 ---/u);
  assert.match(body, /【当前群消息】\[11\/24 08:20:20\]/u);
  assert.ok(body.indexOf('【当前时间】') < body.indexOf('【群聊现场】'));

  // 连续跨天/隔小时间隔标记
  insertObs.run(wxId(4), JSON.stringify({
    sourceId: wxId(4), accountId: ACCOUNT, generation: EPOCH, chatId: GROUP_ID, chatType: 'group',
    disposition: 'text', sourceType: '文本', senderId: FRIEND_ID, sentAt: Date.parse('2026-11-24T08:19:00+08:00'),
    text: '刚刚醒', sourceCursor: JSON.stringify({ shard: 'msg', localId: 4 }),
  }), 'h4');
  const snapWithMidGap = dispatcher.conversationSnapshot(GROUP_ID, { beforeSentAt: nowMs });
  assert.match(snapWithMidGap, /--- 间隔约 7 小时 34 分钟 ---/u);
  assert.doesNotMatch(snapWithMidGap, /以上距当前消息已过/u, '最后一条距今仅 1 分 20 秒时不插尾间隔');

  // 私聊在 lifeState=false 时也有【当前时间】
  const pmBody = dispatcher.turnBody({
    version: 1, accountId: ACCOUNT, generation: EPOCH, chatType: 'private', chatId: MASTER_ID,
    senderId: MASTER_ID, eventId: wxId(5), sourceCursor: '1', sentAt: nowMs, kind: 'text', text: '几点了',
  }, false);
  assert.match(pmBody, /【当前时间】2026-11-24 08:20（周二，北京时间）/u);

  // retrieval.render() 在凌晨 00:15 北京时间应渲染为 2026-11-24（而非 UTC 2026-11-23）
  const retrieval = new MemoryRetrieval({ store, embedding: null, now: () => nowMs });
  const rendered = retrieval.render({
    current: [{ text: '凌晨记住一件事', chatType: 'private', platform: 'wechat', accountId: ACCOUNT, about: MASTER_ID, occurredAt: Date.parse('2026-11-24T00:15:00+08:00') }],
    old: [],
  });
  assert.match(rendered, /2026-11-24/u);
  assert.doesNotMatch(rendered, /2026-11-23/u);
});

test('Fix 3 (3.2.10): 【群聊现场】与 groupRecent 只合并已确认的羽羽（你）回复，等待/合批仍保持仅群友', t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'yuyu-self-snap-'));
  const ledger = new Ledger(path.join(dir, 'host.sqlite'));
  const transportFile = path.join(dir, 'transport.sqlite');
  const transport = new DatabaseSync(transportFile);
  transport.exec('CREATE TABLE observations(source_id TEXT PRIMARY KEY,payload TEXT,hash TEXT)');
  t.after(() => { transport.close(); ledger.close(); rmSync(dir, { recursive: true, force: true }); });

  const policy = { revision: 'policy-1:1', resolveWechat: event => event, authorizeSameConversationSource: () => true, sourceIsRevoked: () => false };
  const boundary = new WechatMemoryBoundary({ ledger, policy, accountId: ACCOUNT, generation: EPOCH, transportFile });
  const baseMs = Date.parse('2026-11-24T08:20:00+08:00');
  const triggerEv = {
    version: 1, accountId: ACCOUNT, generation: EPOCH, chatType: 'group', chatId: GROUP_ID,
    senderId: FRIEND_ID, eventId: wxId(1), sourceCursor: JSON.stringify({ shard: 'msg', localId: 1 }),
    sentAt: baseMs, kind: 'text', text: '@羽羽 早',
  };
  const currentEv = {
    version: 1, accountId: ACCOUNT, generation: EPOCH, chatType: 'group', chatId: GROUP_ID,
    senderId: FRIEND_ID, eventId: wxId(9), sourceCursor: JSON.stringify({ shard: 'msg', localId: 9 }),
    sentAt: baseMs + 20_000, kind: 'text', text: '@羽羽 你还记得吗',
  };
  ledger.receive([triggerEv, currentEv], baseMs);
  ledger.db.prepare('INSERT INTO event_work(event_id,session_id,request_id,created_at,expires_at) VALUES (?,?,?,?,?)')
    .run(currentEv.eventId, 'sess-1', 'req-cur', baseMs + 20_000, baseMs + 120_000);
  boundary.recordSession('sess-1', 'policy-1:1');
  boundary.recordTurn(currentEv.eventId, 'policy-1:1');

  // 已确认的自发回复
  const confirmedSelfId = wxId(2);
  ledger.db.prepare(`INSERT INTO outbox(command_id,event_id,account_id,chat_id,session_id,turn_id,bubble,text,focus_policy,expires_at,status)
    VALUES ('cmd-ok',?,?,?,?,?,0,'早啊，这么早起','background-only',?,'confirmed')`)
    .run(triggerEv.eventId, ACCOUNT, GROUP_ID, 'sess-1', 'turn-1', baseMs + 60_000);
  ledger.db.prepare('INSERT INTO send_evidence(account_id,generation,message_id,command_id) VALUES (?,?,?,?)')
    .run(ACCOUNT, EPOCH, confirmedSelfId, 'cmd-ok');

  // 未确认的自发观测（outbox 是 failed，绝不进现场）
  const failedSelfId = wxId(3);
  ledger.db.prepare(`INSERT INTO outbox(command_id,event_id,account_id,chat_id,session_id,turn_id,bubble,text,focus_policy,expires_at,status)
    VALUES ('cmd-fail',?,?,?,?,?,1,'失败幽灵回复','background-only',?,'failed')`)
    .run(triggerEv.eventId, ACCOUNT, GROUP_ID, 'sess-1', 'turn-1', baseMs + 60_000);
  ledger.db.prepare('INSERT INTO send_evidence(account_id,generation,message_id,command_id) VALUES (?,?,?,?)')
    .run(ACCOUNT, EPOCH, failedSelfId, 'cmd-fail');

  const insObs = transport.prepare('INSERT INTO observations VALUES (?, ?, ?)');
  insObs.run(wxId(1), JSON.stringify({
    sourceId: wxId(1), accountId: ACCOUNT, generation: EPOCH, chatId: GROUP_ID, chatType: 'group',
    disposition: 'text', sourceType: '文本', senderId: FRIEND_ID, sentAt: baseMs, text: '@羽羽 早',
    sourceCursor: JSON.stringify({ shard: 'msg', localId: 1 }),
  }), 'h1');
  insObs.run(confirmedSelfId, JSON.stringify({
    sourceId: confirmedSelfId, accountId: ACCOUNT, generation: EPOCH, chatId: GROUP_ID, chatType: 'group',
    disposition: 'self', sourceType: '文本', senderId: ACCOUNT, sentAt: baseMs + 5000,
    text: `${ACCOUNT}:\n早啊，这么早起`, shard: 'msg', localId: 2,
    sourceCursor: JSON.stringify({ shard: 'msg', localId: 2 }),
  }), 'h2');
  insObs.run(failedSelfId, JSON.stringify({
    sourceId: failedSelfId, accountId: ACCOUNT, generation: EPOCH, chatId: GROUP_ID, chatType: 'group',
    disposition: 'self', sourceType: '文本', senderId: ACCOUNT, sentAt: baseMs + 6000,
    text: `${ACCOUNT}:\n失败幽灵回复`, shard: 'msg', localId: 3,
    sourceCursor: JSON.stringify({ shard: 'msg', localId: 3 }),
  }), 'h3');

  const dispatcher = new TextDispatcher({
    ledger, sessions: {}, workspace: { id: 'ws' }, accountId: ACCOUNT, generation: EPOCH, boundary,
    peers: [{ chatId: GROUP_ID, chatType: 'group', groupMode: 'regular', replying: true, members: { [FRIEND_ID]: 'xin' } }],
    groupChat: { enabled: true, continuous: true },
    signal: new AbortController().signal, now: () => baseMs + 25_000,
  });

  // 默认 conversationRows() 只返群友
  assert.deepEqual(dispatcher.conversationRows(GROUP_ID).map(r => r.eventId), [wxId(1)]);

  const sources = new Set();
  const snap = dispatcher.conversationSnapshot(GROUP_ID, { beforeSentAt: baseMs + 20_000, sessionId: 'sess-1', sourceIds: sources });
  assert.match(snap, /羽羽（你）：早啊，这么早起/u);
  assert.doesNotMatch(snap, /wxid_yuyu|失败幽灵回复/u);
  assert.ok(sources.has(confirmedSelfId), '自发回复来源必须进入依赖集合以做发送前复核');

  const recent = dispatcher.groupRecent('sess-1', { offset: 0, limit: 10 });
  const selfEntry = recent.items.find(item => item.eventId === confirmedSelfId);
  assert.ok(selfEntry);
  assert.equal(selfEntry.name, '羽羽（你）');
  assert.equal(selfEntry.isSelf, true);
  assert.equal(selfEntry.isMaster, false);
});

test('Fix 4 (3.2.10): 跨端记忆/私聊召回/群记忆/人物回填严格区分谁说了什么，不再张冠李戴', async t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'yuyu-attr-'));
  const ledger = new Ledger(path.join(dir, 'host.sqlite'));
  const transportFile = path.join(dir, 'transport.sqlite');
  const transport = new DatabaseSync(transportFile);
  transport.exec('CREATE TABLE observations(source_id TEXT PRIMARY KEY,payload TEXT,hash TEXT)');
  const store = new MemoryStore(path.join(dir, 'memory.sqlite'), path.join(dir, 'revocations.sqlite'));
  const identity = new IdentityService(store.journal);
  const nowMs = Date.parse('2026-11-24T08:20:20+08:00');
  store.now = () => nowMs;
  identity.now = () => nowMs;

  const sharing = { ownerUnified: true, ownerRecentBridge: true, ownerRecentHours: 4, ownerRecentItems: 6, trustedChats: [GROUP_ID] };
  const policy = new MemoryPolicy({ store, identity, crossTalk: { mode: 'off' }, memorySharing: () => sharing });
  const boundary = new WechatMemoryBoundary({ ledger, policy, accountId: ACCOUNT, generation: EPOCH, transportFile });
  identity.bindOwner({ channel: 'wechat', accountId: ACCOUNT, subjectId: MASTER_ID, actorId: 'core', reason: 'owner' });
  identity.registerCoopanion({ accountId: 'desktop', epoch: 'ep1', subjectId: 'owner-desk' });
  identity.bindOwner({ channel: 'coopanion', accountId: 'desktop', subjectId: 'owner-desk', actorId: 'core', reason: 'owner-desk' });

  const retrieval = new MemoryRetrieval({ store, embedding: null, now: () => nowMs });
  t.after(() => { transport.close(); store.close(); ledger.close(); rmSync(dir, { recursive: true, force: true }); });

  // 登记 3 条真实消息到 inbox + 写入 facts/episodes（含「对方：」「群友：」历史存量格式）
  const pmEv = {
    version: 1, accountId: ACCOUNT, generation: EPOCH, chatType: 'private', chatId: MASTER_ID,
    senderId: MASTER_ID, eventId: wxId(1), sourceCursor: JSON.stringify({ shard: 'msg', localId: 1 }),
    sentAt: nowMs - 1800_000, kind: 'text', text: '现在在上体育课',
  };
  const otherGroupEv = {
    version: 1, accountId: ACCOUNT, generation: EPOCH, chatType: 'group', chatId: OTHER_GROUP_ID,
    senderId: OTHER_MEMBER_ID, eventId: wxId(2), sourceCursor: JSON.stringify({ shard: 'msg', localId: 2 }),
    sentAt: nowMs - 1200_000, kind: 'text', text: '今天体育课也取消了',
  };
  const sameGroupMasterEv = {
    version: 1, accountId: ACCOUNT, generation: EPOCH, chatType: 'group', chatId: GROUP_ID,
    senderId: MASTER_ID, eventId: wxId(3), sourceCursor: JSON.stringify({ shard: 'msg', localId: 3 }),
    sentAt: nowMs - 3600_000, kind: 'text', text: '体育课差点被抓玩手机',
  };
  const currentGroupEv = {
    version: 1, accountId: ACCOUNT, generation: EPOCH, chatType: 'group', chatId: GROUP_ID,
    senderId: FRIEND_ID, eventId: wxId(4), sourceCursor: JSON.stringify({ shard: 'msg', localId: 4 }),
    sentAt: nowMs, kind: 'text', text: '@羽羽 下雨了等下体育课可以不用去了', groupTrigger: 'mention', mentionedSelf: true,
  };
  ledger.receive([pmEv, otherGroupEv, sameGroupMasterEv, currentGroupEv], nowMs);

  const pmDest = policy.resolveWechat(pmEv);
  const ogDest = policy.resolveWechat(otherGroupEv);
  const sgDest = policy.resolveWechat(sameGroupMasterEv);
  store.bind({ accountId: ACCOUNT, chatType: 'private', chatId: MASTER_ID, senderId: MASTER_ID, destination: pmDest },
    { kind: 'admitted-message', eventId: pmEv.eventId, text: pmEv.text, sentAt: pmEv.sentAt })
    .episode('对方：现在在上体育课\n羽羽：自由活动时间？', '现在在上体育课', { eventIds: [pmEv.eventId], occurredAt: pmEv.sentAt, importance: 60, sourceKind: 'private-exchange' });
  store.bind({ accountId: ACCOUNT, chatType: 'group', chatId: OTHER_GROUP_ID, senderId: OTHER_MEMBER_ID, destination: ogDest },
    { kind: 'admitted-message', eventId: otherGroupEv.eventId, text: otherGroupEv.text, sentAt: otherGroupEv.sentAt })
    .episode('群友：今天体育课也取消了\n羽羽：那刚好歇着', '今天体育课也取消了', { eventIds: [otherGroupEv.eventId], occurredAt: otherGroupEv.sentAt, importance: 55, sourceKind: 'group-exchange' });
  store.bind({ accountId: ACCOUNT, chatType: 'group', chatId: GROUP_ID, senderId: MASTER_ID, destination: sgDest },
    { kind: 'admitted-message', eventId: sameGroupMasterEv.eventId, text: sameGroupMasterEv.text, sentAt: sameGroupMasterEv.sentAt })
    .episode('群友：体育课差点被抓玩手机\n羽羽：活该', '体育课差点被抓玩手机', { eventIds: [sameGroupMasterEv.eventId], occurredAt: sameGroupMasterEv.sentAt, importance: 50, sourceKind: 'group-exchange' });

  // 验证 syncPersonNames 不涨计数、只补空昵称、且对张冠李戴渲染有效
  store.seePerson({ uid: OTHER_MEMBER_ID, chatKey: 'group:' + OTHER_GROUP_ID });
  assert.equal(store.person(OTHER_MEMBER_ID).count, 1);
  assert.equal(store.syncPersonNames([[OTHER_MEMBER_ID, '张三'], ['wxid_unknown_nobody', '路人']]), 1);
  assert.equal(store.personLabel(OTHER_MEMBER_ID), '张三');
  assert.equal(store.person(OTHER_MEMBER_ID).count, 1, '回填昵称不应增加互动次数');
  assert.equal(store.person('wxid_unknown_nobody'), null, '未建档人员不应凭空新增行');

  // 1) 信任群内由 xin 说「体育课」，召回必须清晰标明：私聊是测试主人（主人），别群是张三，本群是测试主人（主人）
  let turns = 0;
  let capturedPrompt = '';
  let capturedDesc = '';
  let dispatcher;
  const sessions = {
    async createInWorkspace() { return 's-' + (++turns); },
    async belongsTo() { return true; },
    async final() { return turns ? { status: 'absent' } : { status: 'absent' }; },
    async submit(req) {
      capturedPrompt = req.text;
      capturedDesc = dispatcher.describe(req.sessionId);
      dispatcher.groupAction(req.sessionId, 'skip', { reason: 'done' }, { id: 'skip-1', name: 'yuyu_group_skip' });
    },
    activeTurn() { return 't1'; },
  };
  const registry = new ChatRegistry({
    ledger, accountId: ACCOUNT, generation: EPOCH,
    seeds: [
      { chatType: 'private', chatId: MASTER_ID, displayName: '测试主人', isMaster: true, replying: true },
      { chatType: 'group', chatId: OTHER_GROUP_ID, displayName: '隔壁群', groupMode: 'regular', replying: true, members: { [OTHER_MEMBER_ID]: '张三' } },
      { chatType: 'group', chatId: GROUP_ID, displayName: '张哥粉丝群', groupMode: 'regular', replying: true,
        members: { [MASTER_ID]: '测试主人', [FRIEND_ID]: 'xin', wxid_dup1: '阿杰', wxid_dup2: '阿杰', wxid_impostor: '测试主人' } },
    ],
    now: () => nowMs,
  });
  const memory = new MemoryCoordinator({ store, ledger, sessions, workspace: { id: 'ws' }, accountId: ACCOUNT, generation: EPOCH, signal: new AbortController().signal, retrieval, boundary });
  dispatcher = new TextDispatcher({
    ledger, sessions, groupSessions: sessions, regularGroupSessions: sessions, workspace: { id: 'ws' },
    accountId: ACCOUNT, generation: EPOCH, registry, peers: [], boundary, memory, memoryGroup: true,
    memoryGroupMentionedRecallCharacters: 600, groupToolReplies: true, sparseGroupCapture: true, deferGroupContext: true,
    crossTalk: { mode: 'off' }, groupChat: { enabled: true, continuous: false, freeChatChance: 0 },
    signal: new AbortController().signal, now: () => nowMs,
  });

  // 同名群友消歧（非主人重名加短后缀，冒充主人的单个同名不破坏既有契约）
  const groupPeer = dispatcher.chatOf(GROUP_ID);
  assert.notEqual(dispatcher.memberName(groupPeer, 'wxid_dup1'), dispatcher.memberName(groupPeer, 'wxid_dup2'));
  assert.match(dispatcher.memberName(groupPeer, 'wxid_dup1'), /^阿杰#[a-f0-9]{4}$/u);
  assert.equal(dispatcher.memberName(groupPeer, 'wxid_impostor'), '测试主人');

  assert.deepEqual(dispatcher.groupAdmission.admit([currentGroupEv]), [currentGroupEv.eventId]);
  await dispatcher.tick();

  assert.match(capturedPrompt, /【相关记忆】（开头标明了来源与当事人，别张冠李戴）/u);
  assert.match(capturedPrompt, /\[微信私聊\] 11\/24 测试主人（主人）：现在在上体育课 \| 羽羽：自由活动时间？/u);
  assert.match(capturedPrompt, /\[其他群\] 11\/24 张三：今天体育课也取消了 \| 羽羽：那刚好歇着/u);
  assert.match(capturedPrompt, /\[11\/24\] 测试主人（主人）：体育课差点被抓玩手机 \| 羽羽：活该/u);
  assert.doesNotMatch(capturedPrompt, /\[微信私聊\]\s*对方：|\[其他群\]\s*群友：|测试主人（主人）：群友：/u);
  assert.match(capturedDesc, /分清每件事发生在谁身上/u);
  assert.doesNotMatch(capturedDesc, /\d+\s*字/u);

  // 2) 私聊 recall（retrieval.render 在开启 MemoryPolicy 时也不再隐藏说话人，并清洗 对方：/群友：；桌宠自发回复标「羽羽：」）
  const recalledInPm = await retrieval.recall({ sessionId: 'pm-s', query: '体育课', scope: pmDest.scope, destination: pmDest, budgetMs: 300 });
  assert.match(recalledInPm.text, /- 主人：现在在上体育课 \| 羽羽：自由活动时间？（微信私聊，2026-11-24）/u);
  assert.match(recalledInPm.text, /- 张三：今天体育课也取消了 \| 羽羽：那刚好歇着（微信群，2026-11-24）/u);
  const formattedSelfDesktop = formatItem({
    id: 'yuyu-dialogue:d1', record_revision: 1, event_id: 'coopanion:["desktop","ep1","d1"]',
    source_event_ids: '[]', type: 'episode', subject: 'desktop', text: '我刚记住啦',
    status: 'active', quote: '', said_at: nowMs, occurred_at: nowMs, created_at: nowMs,
    importance: 50, source_kind: 'dialogue', chat_type: 'desktop', character_id: 'yuyu',
    platform: 'coopanion', account_id: 'desktop', chat_id: 'desktop-private', isSelf: true,
    visibility: 'private', content_hash: 'h', sensitive: 0, scope: JSON.stringify(['desktop', 'desktop', 'desktop-private']),
  }, 1, pmDest.scope);
  assert.equal(formattedSelfDesktop.isSelf, true);
  assert.match(retrieval.render({ current: [], old: [formattedSelfDesktop] }), /- 羽羽：我刚记住啦（桌宠，2026-11-24）/u);

  // 3) 跨端近期动态 collectRecentCrossChannel（桌宠视角看微信私聊 + 微信群 factItems 也带清晰前缀）
  const deskDest = policy.registeredDesktop('desktop', 'owner-desk');
  const cross = collectRecentCrossChannel({
    store, policy, destination: deskDest, now: () => nowMs, maxChars: 600,
    chatNameOf: id => dispatcher.chatOf(id)?.displayName ?? null,
    personNameOf: (uid, cid) => dispatcher.memberName(cid ? dispatcher.chatOf(cid) : null, uid),
  });
  assert.match(cross.text, /\[..:.. 微信私聊\] 你（主人）：现在在上体育课 \| 羽羽：自由活动时间？/u);
  assert.match(cross.text, /\[..:.. 群·隔壁群\] 张三：今天体育课也取消了 \| 羽羽：那刚好歇着/u);

  // 4) /yuyu/v1/discover 清洗并合并群成员到 registry + 回填 people 昵称
  store.seePerson({ uid: 'wxid_newcomer', chatKey: 'group:' + GROUP_ID });
  assert.equal(store.personLabel('wxid_newcomer'), null);
  const srv = await createTransportServer({
    ledger, accountId: ACCOUNT, generation: EPOCH, token: 't'.repeat(32), registry,
    onDiscover: async chats => {
      const res = registry.upsertDiscovered(chats);
      const pairs = [];
      for (const c of chats) {
        if (c.chatType === 'group' && c.members) {
          for (const [u, l] of Object.entries(c.members)) if (l && l !== u) pairs.push([u, l]);
        }
      }
      store.syncPersonNames(pairs);
      return res;
    },
  });
  try {
    const resp = await fetch(`${srv.url}/discover`, {
      method: 'POST',
      headers: { authorization: `Bearer ${'t'.repeat(32)}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        version: 1, accountId: ACCOUNT, generation: EPOCH,
        chats: [{
          chatId: GROUP_ID, chatType: 'group', displayName: '张哥粉丝群',
          members: { [MASTER_ID]: '', wxid_newcomer: '  天蚕土豆  ', [FRIEND_ID]: 'xin' },
        }],
      }),
    });
    assert.equal(resp.status, 200);
    const updatedPeer = registry.get(GROUP_ID);
    assert.equal(updatedPeer.members[MASTER_ID], '测试主人', '空串发现不应擦除已有非空群成员名');
    assert.equal(updatedPeer.members.wxid_newcomer, '天蚕土豆');
    assert.deepEqual(Object.keys(updatedPeer.members), [FRIEND_ID, MASTER_ID, 'wxid_newcomer'].sort(), '退群成员应随最新群快照剪除');
    assert.equal(store.personLabel('wxid_newcomer'), '天蚕土豆', 'discover 应回填 people 空昵称');
  } finally {
    await srv.close();
  }
});

test('Fix 5 (3.2.10): 审计加固 — 私聊真名优先于群花名、防伪造主人、desktop-exchange 去重前缀与非信任群词表', async t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'yuyu-audit-mem-'));
  const ledger = new Ledger(path.join(dir, 'host.sqlite'));
  const store = new MemoryStore(path.join(dir, 'memory.sqlite'), path.join(dir, 'revocations.sqlite'));
  const identity = new IdentityService(store.journal);
  const nowMs = Date.parse('2026-11-24T09:00:00+08:00');
  store.now = () => nowMs;
  const policy = new MemoryPolicy({ store, identity, crossTalk: { mode: 'off' }, memorySharing: () => ({ trustedChats: [] }) });
  identity.bindOwner({ channel: 'wechat', accountId: ACCOUNT, subjectId: MASTER_ID, actorId: 'core', reason: 'owner' });
  const boundary = new WechatMemoryBoundary({ ledger, policy, accountId: ACCOUNT, generation: EPOCH });
  const retrieval = new MemoryRetrieval({ store, embedding: null, now: () => nowMs });
  t.after(() => { store.close(); ledger.close(); rmSync(dir, { recursive: true, force: true }); });

  const registry = new ChatRegistry({
    ledger, accountId: ACCOUNT, generation: EPOCH,
    seeds: [
      { chatType: 'private', chatId: MASTER_ID, displayName: '测试主人', isMaster: true, replying: true },
      { chatType: 'private', chatId: 'wxid_outside', displayName: '阿敏', replying: true },
      { chatType: 'group', chatId: GROUP_ID, displayName: '张哥粉丝群', groupMode: 'regular', replying: true,
        members: { [MASTER_ID]: '测试主人', wxid_in_group: '阿敏', wxid_spoof1: '路人（主人）', wxid_spoof2: '主人', wxid_spoof3: '羽羽' } },
    ],
    now: () => nowMs,
  });
  ledger.db.prepare("INSERT INTO conversation_bindings VALUES ('k','wxid_yuyu','epoch-v3','group',?,'ws','s-untrusted')").run(GROUP_ID);

  const memory = new MemoryCoordinator({ store, ledger, sessions: {}, workspace: { id: 'ws' }, accountId: ACCOUNT, generation: EPOCH, signal: new AbortController().signal, retrieval, boundary });
  const dispatcher = new TextDispatcher({
    ledger, sessions: {}, groupSessions: {}, regularGroupSessions: {}, workspace: { id: 'ws' },
    accountId: ACCOUNT, generation: EPOCH, registry, peers: [], boundary, memory, memoryGroup: true,
    groupToolReplies: true, crossTalk: { mode: 'off' }, groupChat: { enabled: true, continuous: false },
    signal: new AbortController().signal, now: () => nowMs,
  });

  // 1) 群花名先写入，随后私聊 discover overwrite=true 与私聊 notePerson 可纠正；之后再遇群内花名不再覆盖私聊真名
  assert.ok(memory.notePerson({ chatType: 'group', chatId: GROUP_ID, senderId: 'wxid_alice', senderName: '村口二狗' }));
  assert.equal(store.personLabel('wxid_alice'), '村口二狗');
  assert.equal(store.syncPersonNames([['wxid_alice', '小爱']], { overwrite: true }), 1);
  assert.equal(store.personLabel('wxid_alice'), '小爱');
  assert.ok(memory.notePerson({ chatType: 'group', chatId: GROUP_ID, senderId: 'wxid_alice', senderName: '村口二狗二代' }));
  assert.equal(store.personLabel('wxid_alice'), '小爱', '群花名 seePerson 不得覆盖已有昵称');
  assert.ok(memory.notePerson({ chatType: 'private', chatId: 'wxid_alice', senderId: 'wxid_alice', senderName: 'Alice真名' }), '私聊本人 senderId===chatId 不得被 notePerson 跳过');
  assert.equal(store.personLabel('wxid_alice'), 'Alice真名');

  // 2) 防伪造主人、@chatroom 禁当人名、fromGroupMap=false 同名消歧
  const groupPeer = dispatcher.chatOf(GROUP_ID);
  assert.equal(dispatcher.memberName(groupPeer, 'wxid_spoof1'), '路人');
  assert.equal(dispatcher.memberName(groupPeer, 'wxid_spoof2'), null);
  assert.equal(dispatcher.memberName(groupPeer, 'wxid_spoof3'), null);
  assert.equal(dispatcher.memberName(groupPeer, GROUP_ID), null);
  assert.match(dispatcher.memberName(groupPeer, 'wxid_outside'), /^阿敏#[a-f0-9]{4}$/u, '即使不在 peer.members 内也要做同名消歧');

  // 3) 非信任群 describe() 白名单含「本群相关记忆」「当前有效事实」「本群旧事」
  const desc = dispatcher.describe('s-untrusted');
  assert.match(desc, /「本群相关记忆」「当前有效事实」或「本群旧事」/u);

  // 4) retrieval.render(): desktop-exchange 去重、非 episode fact 保留对方：、【共同经历】去第2行对方：、【群聊经历】不加群友：、未知私聊标「熟人：」
  const rendered = retrieval.render({
    current: [
      { type: 'fact', chatType: 'private', chatId: MASTER_ID, accountId: ACCOUNT, subject: MASTER_ID, about: MASTER_ID, text: '对方：周五去看展', occurredAt: nowMs },
      { type: 'fact', chatType: 'private', chatId: 'wxid_unknown_pm', accountId: ACCOUNT, subject: null, about: null, text: '周末喜欢宅家', occurredAt: 0 },
    ],
    old: [
      { type: 'episode', sourceKind: 'desktop-exchange', chatType: 'desktop', platform: 'coopanion', accountId: 'desktop', text: '主人：买奶茶吗\n羽羽：喝乌龙', occurredAt: nowMs },
      { type: 'episode', chatType: 'private', chatId: MASTER_ID, accountId: ACCOUNT, subject: MASTER_ID, text: '【共同经历】(11/24)\n对方：去看展\n羽羽：好呀', occurredAt: nowMs },
      { type: 'episode', chatType: 'group', chatId: GROUP_ID, accountId: ACCOUNT, subject: null, text: '【群聊经历】(11/24)\n张三：哈哈\n羽羽：笑死', occurredAt: nowMs },
    ],
  });
  assert.match(rendered, /- 主人：对方：周五去看展（微信私聊，2026-11-24）/u, '非 episode fact 原文中的「对方：」不得误删');
  assert.match(rendered, /- 熟人：周末喜欢宅家（微信私聊）/u, '未知私聊必须标「熟人：」，且时间戳 0 不出现 1970');
  assert.doesNotMatch(rendered, /1970|主人：主人：/u);
  assert.match(rendered, /- 主人：买奶茶吗 \| 羽羽：喝乌龙（桌宠，2026-11-24）/u);
  assert.match(rendered, /- 主人：【共同经历】\(11\/24\) 去看展 \| 羽羽：好呀/u);
  assert.match(rendered, /- 【群聊经历】\(11\/24\) 张三：哈哈 \| 羽羽：笑死/u, '多人群聊经历前不得强加单一群友前缀');
});

test('Fix 6 (3.2.10): 审计加固 — self 不抢占 12 条新群友消息、groupHistory 默认游标、时间戳 0 防护与双间隔保留', async t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'yuyu-audit-snap-'));
  const ledger = new Ledger(path.join(dir, 'host.sqlite'));
  const transportFile = path.join(dir, 'transport.sqlite');
  const transport = new DatabaseSync(transportFile);
  transport.exec('CREATE TABLE observations(source_id TEXT PRIMARY KEY,payload TEXT,hash TEXT)');
  const store = new MemoryStore(path.join(dir, 'memory.sqlite'), path.join(dir, 'revocations.sqlite'));
  const policy = new MemoryPolicy({ store, identity: new IdentityService(store.journal), crossTalk: { mode: 'off' } });
  const boundary = new WechatMemoryBoundary({ ledger, policy, accountId: ACCOUNT, generation: EPOCH, transportFile });
  t.after(() => { transport.close(); store.close(); ledger.close(); rmSync(dir, { recursive: true, force: true }); });

  const baseMs = Date.parse('2026-11-24T12:00:00+08:00');
  const insObs = transport.prepare('INSERT INTO observations VALUES (?, ?, ?)');
  // 插入 13 条群友未读消息 + 5 条已确认 self 消息（self 偏新）
  for (let i = 1; i <= 13; i++) {
    const id = wxId(100 + i);
    const ev = {
      version: 1, accountId: ACCOUNT, generation: EPOCH, chatType: 'group', chatId: GROUP_ID,
      senderId: FRIEND_ID, eventId: id, sourceCursor: JSON.stringify({ shard: 'msg', localId: 100 + i }),
      sentAt: baseMs + i * 10_000, kind: 'text', text: `群友未读消息_${i}`,
    };
    ledger.receive([ev], baseMs);
    insObs.run(id, JSON.stringify({ ...ev, sourceId: id, disposition: 'text', sourceType: '文本' }), 'h' + i);
  }
  ledger.receive([{
    version: 1, accountId: ACCOUNT, generation: EPOCH, chatType: 'group', chatId: GROUP_ID,
    senderId: FRIEND_ID, eventId: wxId(99), sourceCursor: JSON.stringify({ shard: 'msg', localId: 99 }),
    sentAt: baseMs, kind: 'text', text: 'trigger',
  }], baseMs);
  for (let s = 1; s <= 5; s++) {
    const sid = wxId(200 + s);
    ledger.db.prepare(`INSERT INTO outbox(command_id,event_id,account_id,chat_id,session_id,turn_id,bubble,text,focus_policy,expires_at,status)
      VALUES (?,?,?,?,?,?,?,?,'background-only',?,'confirmed')`)
      .run(`cmd-s-${s}`, wxId(99), ACCOUNT, GROUP_ID, 'sess-snap', 'turn-snap', s - 1, `自发气泡_${s}`, baseMs + 500_000);
    ledger.db.prepare('INSERT INTO send_evidence(account_id,generation,message_id,command_id) VALUES (?,?,?,?)')
      .run(ACCOUNT, EPOCH, sid, `cmd-s-${s}`);
    insObs.run(sid, JSON.stringify({
      sourceId: sid, accountId: ACCOUNT, generation: EPOCH, chatId: GROUP_ID, chatType: 'group',
      disposition: 'self', sourceType: '文本', senderId: ACCOUNT, sentAt: baseMs + 130_000 + s * 1000,
      text: `${ACCOUNT}:\n自发气泡_${s}`, sourceCursor: JSON.stringify({ shard: 'msg', localId: 200 + s }),
    }), 'hs' + s);
  }

  const dispatcher = new TextDispatcher({
    ledger, sessions: {}, workspace: { id: 'ws' }, accountId: ACCOUNT, generation: EPOCH, boundary,
    peers: [{ chatId: GROUP_ID, chatType: 'group', groupMode: 'regular', replying: true, members: { [FRIEND_ID]: 'xin' } }],
    groupChat: { enabled: true, continuous: true },
    signal: new AbortController().signal, now: () => baseMs + 200_000,
  });

  const snap = dispatcher.conversationSnapshot(GROUP_ID, { sessionId: 'sess-snap' });
  for (let i = 2; i <= 13; i++) {
    assert.match(snap, new RegExp(`群友未读消息_${i}`), '最近 12 条未读群友消息不能被 self 气泡挤出');
  }
  assert.match(snap, /更早还有 1 条新消息未展开/u);
  assert.ok(dispatcher.groupHistory(GROUP_ID).includes('群友未读消息_13'), '不传 beforeSentAt 调用 groupHistory 必须正常工作');

  // sentAt=0 不产生 [01/01]
  insObs.run(wxId(300), JSON.stringify({
    sourceId: wxId(300), accountId: ACCOUNT, generation: EPOCH, chatId: GROUP_ID, chatType: 'group',
    disposition: 'text', sourceType: '文本', senderId: FRIEND_ID, sentAt: 0, text: '零时间戳消息',
    sourceCursor: JSON.stringify({ shard: 'msg', localId: 300 }),
  }), 'h0');
  const zeroSnap = dispatcher.conversationSnapshot(GROUP_ID, { beforeSentAt: baseMs + 15_000 });
  assert.doesNotMatch(zeroSnap, /01\/01|1970/u);

  // budgetSegments dedupeContext=true 不删第二个相同的间隔分隔线
  const budgeted = budgetSegments([
    textSegment('【群聊现场】\n[10:00:00] xin：早\n--- 间隔约 1 小时 ---\n[11:00:00] xin：中\n--- 间隔约 1 小时 ---\n[12:00:00] xin：晚'),
  ], { budgetChars: 2000, dedupeContext: true });
  assert.equal((budgeted.match(/--- 间隔约 1 小时 ---/gu) ?? []).length, 2);
});

test('Fix 1 (3.2.11): repairHistory 遇到区间内嵌 system/message 时完整纳入 sourceEventSeqs，且保护 node 0 系统提示词', async () => {
  const makeSession = () => {
    const events = [
      { seq: 9, type: 'system/message', surfaceOp: 'append', data: { role: 'system', content: [{ type: 'text', text: 'sys-0' }] } },
      { seq: 10, type: 'user/message', surfaceOp: 'append', data: { role: 'user', source: { kind: 'user', rpcId: 'r1' }, content: [{ type: 'text', text: 'u1' }] } },
      { seq: 15, type: 'assistant/message', surfaceOp: 'append', data: { role: 'assistant', content: [{ type: 'text', text: 'a1' }] } },
      { seq: 118, type: 'system/message', surfaceOp: 'append', data: { role: 'system', content: [{ type: 'text', text: 'inline-sys-118' }] } },
      { seq: 119, type: 'user/message', surfaceOp: 'append', data: { role: 'user', source: { kind: 'user', rpcId: 'r2' }, content: [{ type: 'text', text: 'u2' }] } },
      { seq: 122, type: 'assistant/message', surfaceOp: 'append', data: { role: 'assistant', content: [{ type: 'text', text: 'a2' }] } },
      { seq: 655, type: 'system/message', surfaceOp: 'append', data: { role: 'system', content: [{ type: 'text', text: 'inline-sys-655' }] } },
      { seq: 656, type: 'user/message', surfaceOp: 'append', data: { role: 'user', source: { kind: 'user', rpcId: 'r3' }, content: [{ type: 'text', text: 'u3' }] } },
    ];
    let nextSeq = 660;
    const nodes = events.map(e => e.seq);
    const bySeq = () => new Map(events.map(e => [e.seq, e]));
    return {
      id: 'sess-legacy-sys',
      ownEvents: () => events,
      surface: { nodes },
      append(type, data, opts = {}) {
        const seq = ++nextSeq;
        const op = opts.surfaceOp;
        if (op && op !== 'append') {
          const startIdx = nodes.indexOf(op.startSeq);
          const endIdx = nodes.indexOf(op.endSeq);
          assert.ok(startIdx >= 0 && endIdx >= startIdx);
          const shadowed = nodes.slice(startIdx, endIdx + 1);
          const srcs = new Set(opts.sourceEventSeqs ?? []);
          const missing = shadowed.filter(s => !srcs.has(s));
          assert.deepEqual(missing, [], `missing shadowed seqs in sourceEventSeqs: ${missing.join(', ')}`);
          if (startIdx === 0 && bySeq().get(nodes[0])?.type === 'system/message') {
            assert.ok(type === 'system/message' && shadowed.length === 1, 'node 0 system/message must be preserved');
          }
          nodes.splice(startIdx, shadowed.length, seq);
        }
        events.push({ seq, type, data, ...opts });
      },
    };
  };

  const runScenario = async plan => {
    const session = makeSession();
    let flushed = 0;
    const agent = { session, whenIdle: async () => {}, runMaintenance: async fn => fn() };
    const ctx = {
      agents: new Map([[session.id, agent]]),
      sessions: { get: () => session, flush: async () => { flushed++; } },
      sessionController: {
        inspect: async () => ({ meta: { agentPreset: 'yuyu-v3-group' }, events: session.ownEvents() }),
      },
    };
    const ns = new NativeSessions(ctx, { preset: 'yuyu-v3-group' });
    const retained = await ns.repairHistory(session.id, plan, new AbortController().signal);
    return { session, retained, flushed };
  };

  // 全清修复：node 0 (seq=9) 必须原位保留，10..656（含内嵌 118/655 system/message）整体安全替换
  const full = await runScenario({ preserve: false, requests: [{ requestIds: ['r1'], safe: true }, { requestIds: ['r2'], safe: true }, { requestIds: ['r3'], safe: true }] });
  assert.equal(full.flushed, 1);
  assert.deepEqual(full.retained, []);
  assert.equal(full.session.surface.nodes[0], 9);
  assert.equal(full.session.surface.nodes.length, 2);

  // 部分修复：只作废 r2 时保留前段 r1，119..656（含内嵌 655 system/message）整体替换
  const partial = await runScenario({ preserve: true, requests: [{ requestIds: ['r1'], safe: true }, { requestIds: ['r2'], safe: false }, { requestIds: ['r3'], safe: true }] });
  assert.equal(partial.flushed, 1);
  assert.deepEqual(partial.retained, ['r1']);
  assert.deepEqual(partial.session.surface.nodes.slice(0, 4), [9, 10, 15, 118]);
  assert.equal(partial.session.surface.nodes.length, 5);
});

test('Fix 2 (3.2.11): 旧绑定 preset 失配且策略版本过期时，先重绑新会话再做边界处理，不被旧会话 repairHistory 报错卡死', async t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'yuyu-rebind-first-'));
  const ledger = new Ledger(path.join(dir, 'host.sqlite'));
  const store = new MemoryStore(path.join(dir, 'memory.sqlite'), path.join(dir, 'revocations.sqlite'));
  const identity = new IdentityService(store.journal);
  const nowMs = Date.parse('2026-11-24T17:20:00+08:00');
  const policy = new MemoryPolicy({ store, identity, crossTalk: { mode: 'off' } });
  const boundary = new WechatMemoryBoundary({ ledger, policy, accountId: ACCOUNT, generation: EPOCH });
  t.after(() => { store.close(); ledger.close(); rmSync(dir, { recursive: true, force: true }); });

  const oldSess = 'sess-old-standard-preset';
  const freshSess = 'sess-fresh-yuyu-preset';
  const bindingKey = createHash('sha256').update(JSON.stringify([ACCOUNT, EPOCH, 'private', FRIEND_ID])).digest('hex');
  ledger.db.prepare('INSERT INTO conversation_bindings VALUES (?,?,?,?,?,?,?)')
    .run(bindingKey, ACCOUNT, EPOCH, 'private', FRIEND_ID, 'ws', oldSess);
  // 旧会话的 policy 版本故意落后于当前 boundary.revision
  boundary.recordSession(oldSess, 'policy-1:0');

  const callOrder = [];
  let submittedSession = null;
  let dispatcher;
  const sessions = {
    preset: 'yuyu-v3',
    async belongsTo(id) {
      callOrder.push(`belongsTo:${id}`);
      return id === freshSess;
    },
    async createInWorkspace() {
      callOrder.push('createInWorkspace');
      return freshSess;
    },
    async repairHistory(id) {
      callOrder.push(`repairHistory:${id}`);
      if (id === oldSess) throw new Error('绑定会话不属于羽羽 preset');
      return [];
    },
    async final() { return { status: 'absent' }; },
    async submit(req) {
      submittedSession = req.sessionId;
      dispatcher.ledger.enqueue({
        eventId: wxId(901), sessionId: req.sessionId, turnId: 't-1', texts: ['收到啦'], expiresAt: nowMs + 60_000,
      });
    },
    activeTurn() { return 't-1'; },
  };

  const registry = new ChatRegistry({
    ledger, accountId: ACCOUNT, generation: EPOCH,
    seeds: [{ chatType: 'private', chatId: FRIEND_ID, displayName: '好友', replying: true }],
    now: () => nowMs,
  });
  dispatcher = new TextDispatcher({
    ledger, sessions, groupSessions: sessions, regularGroupSessions: sessions,
    workspace: { id: 'ws' }, accountId: ACCOUNT, generation: EPOCH, registry, peers: [],
    boundary, memory: null, crossTalk: { mode: 'off' },
    signal: new AbortController().signal, now: () => nowMs,
  });

  ledger.receive([{
    version: 1, accountId: ACCOUNT, generation: EPOCH, chatType: 'private', chatId: FRIEND_ID,
    senderId: FRIEND_ID, eventId: wxId(901), sourceCursor: JSON.stringify({ shard: 'msg', localId: 901 }),
    sentAt: nowMs, kind: 'text', text: '还在吗',
  }], nowMs);

  await dispatcher.tick();
  assert.equal(submittedSession, freshSess);
  assert.ok(!callOrder.includes(`repairHistory:${oldSess}`), '旧 preset 会话必须先重绑，不得先对其调用 repairHistory');
  assert.equal(callOrder[0], `belongsTo:${oldSess}`);
  assert.equal(callOrder[1], 'createInWorkspace');
});

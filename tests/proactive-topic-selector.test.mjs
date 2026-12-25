import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Ledger } from '../src/delivery/ledger.js';
import { createBiliShare } from '../src/bili/bili-share.js';
import { createProactiveOutreach } from '../src/harness/proactive-outreach.js';
import { normalizeProactiveConfig } from '../src/host/config-schema.js';

function makeHarness(t, {
  nowMs = Date.parse('2026-12-04T12:00:00+08:00'),
  proactiveOverrides = {},
  biliOverrides = {},
  videos = [],
  threads = [],
  closure = null,
  recentSnippet = null,
  revoked = new Set(),
  extraPeers = [],
} = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'yuyu-topic-selector-'));
  const ledger = new Ledger(path.join(dir, 'host.sqlite'));
  t.after(() => {
    ledger.close();
    rmSync(dir, { recursive: true, force: true });
  });
  let clock = nowMs;
  const now = () => clock;
  const setClock = value => { clock = value; };

  const ownerPeer = { chatType: 'private', chatId: 'wxid_owner', displayName: '测试主人', isMaster: true, replying: true };
  const peers = [ownerPeer, ...extraPeers];
  let proactiveCfg = normalizeProactiveConfig({
    enabled: true,
    paused: false,
    ownerOutreachEnabled: true,
    threadFollowupEnabled: true,
    topicSelectorEnabled: true,
    quietStart: '23:30',
    quietEnd: '08:30',
    dailyOwnerCap: 2,
    minIdleMinutes: 60,
    maxUnansweredStreak: 2,
    groupDailyShareCap: 1,
    morningGreetingEnabled: false,
    eveningGreetingEnabled: false,
    ...proactiveOverrides,
  });
  let biliCfg = {
    enabled: true,
    dynamicsEnabled: false,
    dynamicsAllowOwnerPrivate: false,
    dynamicsAllowedGroups: [],
    shareEnabled: true,
    shareAllowOwnerPrivate: true,
    shareAllowedGroups: extraPeers.filter(p => p.chatType === 'group').map(p => p.chatId),
    shareMinScore: 8,
    shareDedupeDays: 7,
    includeLink: true,
    ...biliOverrides,
  };

  let videoList = [...videos];
  let threadList = [...threads];
  let closureVal = closure;
  let snippetVal = recentSnippet;
  const dispatched = [];

  const dispatch = async event => {
    dispatched.push(event);
    const createdAt = now();
    ledger.db.prepare('INSERT OR REPLACE INTO inbox(event_id,hash,received_at,payload,state) VALUES (?,?,?,?,?)')
      .run(event.eventId, `h:${event.eventId}`, createdAt, JSON.stringify({
        ...event,
        accountId: 'wxid_bot',
        generation: 'gen1',
        origin: 'proactive',
        text: event.promptText ?? '',
      }), 'outbox-created');
    ledger.db.prepare(`INSERT OR REPLACE INTO outbox(command_id,event_id,session_id,turn_id,bubble,account_id,chat_id,text,focus_policy,expires_at,status)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
      .run(`cmd:${event.eventId}`, event.eventId, 'sess-1', `turn:${event.eventId}`, 0, 'wxid_bot', event.chatId, 'sent text', 'background-only', createdAt + 300_000, 'pending');
    return { ok: true, accepted: true, deliveryStatus: 'in-flight', eventId: event.eventId };
  };

  const biliFeed = { publicVideos: async () => videoList };
  const biliDynamics = { load: async () => {}, poll: async () => ({ ok: true }), status: () => ({}), preview: async () => ({ ok: true, candidates: [] }) };
  const binding = { dataDir: dir, ledger, accountId: 'wxid_bot', generation: 'gen1', dispatch, now };
  const biliShare = createBiliShare({ ...binding, biliFeed, config: () => biliCfg });
  const outreach = createProactiveOutreach({
    ...binding,
    biliDynamics,
    biliShare,
    biliConfig: () => biliCfg,
    config: () => proactiveCfg,
    chats: () => peers,
    closureMaterial: (_peer, _opts) => closureVal,
    recentSnippet: async () => snippetVal,
    threadFollowups: () => threadList,
    sourceRevoked: id => revoked.has(id),
    active: () => true,
  });

  const insertOwnerInbound = (eventId, text, sentAt) => {
    ledger.db.prepare('INSERT INTO inbox(event_id,hash,received_at,payload,state) VALUES (?,?,?,?,?)')
      .run(eventId, `h:${eventId}`, sentAt, JSON.stringify({
        eventId, accountId: 'wxid_bot', generation: 'gen1', chatType: 'private', chatId: 'wxid_owner',
        senderId: 'wxid_owner', kind: 'text', text, sentAt,
      }), 'outbox-created');
  };

  const insertConfirmedProactive = ({ eventId, proactiveKind, text, sentAt, confirmedAt = sentAt + 1000, growthDeps = [] }) => {
    ledger.db.prepare('INSERT INTO inbox(event_id,hash,received_at,payload,state) VALUES (?,?,?,?,?)')
      .run(eventId, `h:${eventId}`, sentAt, JSON.stringify({
        eventId, accountId: 'wxid_bot', generation: 'gen1', chatType: 'private', chatId: 'wxid_owner',
        origin: 'proactive', proactiveKind, text, sentAt, growthDeps,
      }), 'outbox-created');
    ledger.db.prepare(`INSERT INTO outbox(command_id,event_id,session_id,turn_id,bubble,account_id,chat_id,text,focus_policy,expires_at,status,confirmed_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(`cmd:${eventId}`, eventId, 'sess-1', `turn:${eventId}`, 0, 'wxid_bot', 'wxid_owner', text, 'background-only', sentAt + 300_000, 'confirmed', confirmedAt);
  };

  return {
    dir, ledger, ownerPeer, biliShare, outreach, dispatched, now, setClock,
    setVideos: v => { videoList = v; },
    setThreads: v => { threadList = v; },
    setClosure: v => { closureVal = v; },
    setSnippet: v => { snippetVal = v; },
    setProactiveCfg: patch => { proactiveCfg = normalizeProactiveConfig({ ...proactiveCfg, ...patch }); },
    insertOwnerInbound, insertConfirmedProactive,
  };
}

test('previewTopicSelection is strictly read-only with zero DB/file writes and zero dispatches', async t => {
  const h = makeHarness(t, {
    videos: [{ bvid: 'BV1aa411c7mD', title: '海边现场版配乐', score: 12, favorite: true, tags: ['配乐', '现场版'] }],
    threads: [{
      id: 'g-1', revision: 2, text: '试讲安排在昨天下午，回头可以问我结果',
      eventAt: Date.parse('2026-12-03T15:00:00+08:00'),
      followupUntil: Date.parse('2026-12-05T23:59:59+08:00'),
      sourceIds: ['wxdb:src-1'],
      dependency: { growthId: 'g-1', revision: 2, followupSchedule: 1 },
    }],
  });
  await h.outreach.load();
  const shareJson = path.join(h.dir, 'proactive-bili-share.json');
  const mtimeBefore = (() => { try { return statSync(shareJson).mtimeMs; } catch { return null; } })();
  const changesBefore = h.ledger.db.prepare('SELECT total_changes() AS n').get().n;

  const preview = await h.outreach.previewTopicSelection();
  const changesAfter = h.ledger.db.prepare('SELECT total_changes() AS n').get().n;
  const mtimeAfter = (() => { try { return statSync(shareJson).mtimeMs; } catch { return null; } })();

  assert.equal(preview.ok, true);
  assert.equal(preview.decision, 'select');
  assert.equal(preview.selected.kind, 'thread-followup');
  assert.equal(preview.candidates.length, 2);
  assert.equal(changesAfter, changesBefore);
  assert.equal(mtimeAfter, mtimeBefore);
  assert.equal(h.dispatched.length, 0);
});

test('proposal comparison scenarios: asked thread yields to requested video; owner teaser wins; fresh inbound yields', async t => {
  const baseNow = Date.parse('2026-12-04T15:00:00+08:00');
  const video = { bvid: 'BV1aa411c7mD', title: '星辰交响配乐现场版', reason: '完整版现场演奏', score: 11, favorite: true, tags: ['配乐', '现场版'] };
  const thread = {
    id: 'g-trial', revision: 1, text: '昨天的试讲安排',
    eventAt: Date.parse('2026-12-03T14:00:00+08:00'),
    followupUntil: Date.parse('2026-12-05T23:59:59+08:00'),
    sourceIds: ['wxdb:trial-1'],
    dependency: { growthId: 'g-trial', revision: 1, followupSchedule: 1 },
  };

  // Scenario A: trial thread already asked yesterday + owner requested live music video -> selects bili-share
  const hA = makeHarness(t, { nowMs: baseNow, videos: [video], threads: [thread] });
  await hA.outreach.load();
  hA.insertConfirmedProactive({
    eventId: 'proactive:thread-followup:g-trial:asked-1',
    proactiveKind: 'thread-followup',
    text: '昨天试讲怎么样啦',
    sentAt: Date.parse('2026-12-03T20:00:00+08:00'),
    growthDeps: [{ growthId: 'g-trial', revision: 1, followupSchedule: 1 }],
  });
  hA.insertOwnerInbound('wxdb:req-1', '这首星辰交响配乐出了现场版记得发我', baseNow - 3 * 3_600_000);
  const resA = await hA.outreach.previewTopicSelection();
  assert.equal(resA.decision, 'select');
  assert.equal(resA.selected.kind, 'bili-share');
  assert.equal(resA.selected.bvid, 'BV1aa411c7mD');
  assert.ok(resA.excluded.some(e => e.threadId === 'g-trial' && e.excludeReason === 'thread-already-occupied'));

  // Scenario B: owner left a teaser ("试讲结束我有好消息") 2h ago -> picks high-priority thread/teaser over plain video
  const hB = makeHarness(t, {
    nowMs: baseNow,
    videos: [{ bvid: 'BV1xy89zw12q', title: '普通风景合集', score: 8, favorite: false, tags: ['风景'] }],
    threads: [],
    recentSnippet: { text: '主人：试讲结束我有好消息', sourceIds: ['wxdb:teaser-1'], latestSentAt: baseNow - 2 * 3_600_000, ownerMessages: ['试讲结束我有好消息'] },
  });
  await hB.outreach.load();
  hB.insertOwnerInbound('wxdb:teaser-1', '试讲结束我有好消息', baseNow - 2 * 3_600_000);
  const resB = await hB.outreach.previewTopicSelection();
  assert.equal(resB.decision, 'select');
  assert.equal(resB.selected.kind, 'owner-outreach');
  assert.equal(resB.selected.explicitCue, true);

  // Scenario C: owner just sent a message 5 minutes ago -> automatic proactive yields (owner-idle)
  hB.insertOwnerInbound('wxdb:fresh-1', '刚发完消息', baseNow - 5 * 60_000);
  const resC = await hB.outreach.previewTopicSelection();
  assert.equal(resC.decision, 'blocked');
  assert.equal(resC.reason, 'owner-idle');
});

test('weak neutral chat chooses quiet; neutral reply "刚下班" does not count as video praise; explicit feedback does', async t => {
  const baseNow = Date.parse('2026-12-04T19:00:00+08:00');
  const h = makeHarness(t, {
    nowMs: baseNow,
    recentSnippet: { text: '主人：刚下班', sourceIds: ['wxdb:n-1'], latestSentAt: baseNow - 2 * 3_600_000, ownerMessages: ['刚下班'] },
  });
  await h.outreach.load();
  h.insertOwnerInbound('wxdb:n-1', '刚下班', baseNow - 2 * 3_600_000);
  const quietRes = await h.outreach.previewTopicSelection();
  assert.equal(quietRes.decision, 'quiet');
  assert.equal(quietRes.reason, 'weak-candidates-stay-quiet');

  // Prior video share + neutral reply "刚下班" should NOT trigger positive feedback boost
  h.insertConfirmedProactive({
    eventId: 'proactive:bili-share:2026-12-04:BV1ab23cd45e:wxid_owner',
    proactiveKind: 'bili-share',
    text: '分享一条手冲咖啡教程视频 https://www.bilibili.com/video/BV1ab23cd45e',
    sentAt: baseNow - 8 * 3_600_000,
  });
  h.setVideos([{ bvid: 'BV1aa411c7mD', title: '手冲咖啡进阶攻略', score: 9, favorite: false, tags: ['手冲咖啡'] }]);
  const withNeutral = await h.outreach.previewTopicSelection();
  const scoreNeutral = withNeutral.candidates.find(c => c.kind === 'bili-share').score;
  assert.ok(!withNeutral.candidates.find(c => c.kind === 'bili-share').reasons.some(r => r.includes('正向评价')));

  // Explicit positive reaction referencing the video DOES boost
  h.insertOwnerInbound('wxdb:praise-1', '你发的那个手冲咖啡视频真不错，挺有意思的谢谢分享', baseNow - 7 * 3_600_000);
  const withPraise = await h.outreach.previewTopicSelection();
  const scorePraise = withPraise.candidates.find(c => c.kind === 'bili-share').score;
  assert.equal(scorePraise, scoreNeutral + 10);

  // Explicit disinterest excludes same-theme video
  h.insertOwnerInbound('wxdb:reject-1', '手冲咖啡这类视频我不感兴趣，别发这类了', baseNow - 6 * 3_600_000);
  const withReject = await h.outreach.previewTopicSelection();
  assert.ok(withReject.excluded.some(e => e.bvid === 'BV1aa411c7mD' && e.excludeReason === 'owner-disinterested'));
});

test('cross-entry BV deduplication, in-flight group share isolation, resume priority, and no silent swap on invalidation', async t => {
  const baseNow = Date.parse('2026-12-04T14:00:00+08:00');
  const groupPeer = { chatType: 'group', chatId: '10001@chatroom', displayName: '测试群', groupMode: 'regular', replying: true };
  const v1 = { bvid: 'BV1aa411c7mD', title: '独家交响乐演出', score: 13, favorite: true, tags: ['交响乐'] };
  const v2 = { bvid: 'BV1xy89zw12q', title: '备选视频', score: 10, favorite: false, tags: ['备选'] };

  const h = makeHarness(t, {
    nowMs: baseNow,
    extraPeers: [groupPeer],
    videos: [v1, v2],
    recentSnippet: { text: '刚才提到 BV1aa411c7mD', sourceIds: ['wxdb:s-1'], latestSentAt: baseNow - 2 * 3_600_000, ownerMessages: ['刚才提到 BV1aa411c7mD'] },
  });
  await h.outreach.load();

  // 1. Cross-entry BV deduplication: owner-outreach mentioning BV1aa411c7mD is merged into bili-share
  const preview = await h.outreach.previewTopicSelection();
  assert.equal(preview.selected.kind, 'bili-share');
  assert.equal(preview.selected.bvid, 'BV1aa411c7mD');
  assert.ok(preview.excluded.some(e => e.kind === 'owner-outreach' && e.excludeReason === 'merged-with-bili-share'));

  // 2. tick() with topicSelectorEnabled=true runs group share AND still runs owner private topic selection
  await h.outreach.tick();
  assert.equal(h.dispatched.filter(d => d.chatId === '10001@chatroom' && d.proactiveKind === 'bili-share').length, 1);
  assert.equal(h.dispatched.filter(d => d.chatId === 'wxid_owner' && d.proactiveKind === 'bili-share').length, 1);

  // 3. sendSelected never silently swaps to v2 if v1 became unshareable
  const h2 = makeHarness(t, { nowMs: baseNow, videos: [v2] });
  await h2.outreach.load();
  const swapRes = await h2.biliShare.sendSelected(h2.ownerPeer, '2026-12-04', v1.bvid);
  assert.equal(swapRes.skipped, true);
  assert.equal(swapRes.reason, 'selected-video-invalidated');
  assert.equal(h2.dispatched.length, 0);

  // 4. In-flight state='proactive' task is resumed first on restart instead of selecting a new topic
  const h3 = makeHarness(t, {
    nowMs: baseNow,
    videos: [v1],
    threads: [{
      id: 'g-new', revision: 1, text: '回头可以问我考试结果',
      eventAt: baseNow - 12 * 3_600_000, followupUntil: baseNow + 24 * 3_600_000,
      sourceIds: ['wxdb:t-new'], dependency: { growthId: 'g-new', revision: 1, followupSchedule: 1 },
    }],
  });
  await h3.outreach.load();
  const resumeId = 'proactive:owner-outreach:2026-12-04:1:resume';
  h3.ledger.db.prepare('INSERT INTO inbox(event_id,hash,received_at,payload,state) VALUES (?,?,?,?,?)')
    .run(resumeId, `h:${resumeId}`, baseNow - 60_000, JSON.stringify({
      eventId: resumeId, accountId: 'wxid_bot', generation: 'gen1', chatType: 'private', chatId: 'wxid_owner',
      origin: 'proactive', proactiveKind: 'owner-outreach', text: '恢复上次未发完的话题', sentAt: baseNow - 60_000,
    }), 'proactive');
  h3.ledger.db.prepare('INSERT INTO event_work(event_id,session_id,request_id,created_at,expires_at,input_text) VALUES (?,?,?,?,?,?)')
    .run(resumeId, 'sess-1', 'req-resume', baseNow - 60_000, baseNow + 300_000, '恢复上次未发完的话题');
  const resumedPreview = await h3.outreach.previewTopicSelection();
  assert.equal(resumedPreview.decision, 'resume');
  assert.equal(resumedPreview.selected.eventId, resumeId);
});

test('config-schema validates topicSelectorEnabled and keeps default false for backward compatibility', () => {
  const defaults = normalizeProactiveConfig({});
  assert.equal(defaults.topicSelectorEnabled, false);
  const enabled = normalizeProactiveConfig({ topicSelectorEnabled: true });
  assert.equal(enabled.topicSelectorEnabled, true);
  assert.throws(() => normalizeProactiveConfig({ topicSelectorEnabled: 'yes' }));
});

test('无历史分享时先排除负向请求，双重否定不误禁，改推只给后半句加分', async t => {
  const piano = { bvid: 'BV1aa411c7mD', title: '钢琴演奏视频', score: 8 };
  const guitar = { bvid: 'BV1xy89zw12q', title: '吉他指弹视频', score: 8 };
  for (const text of ['我不想看钢琴演奏视频了', '那个钢琴演奏视频别再发给我了', '不是不喜欢钢琴演奏视频', '别发钢琴演奏，发吉他指弹视频', '我不喜欢这类']) {
    const h = makeHarness(t, { videos: [piano, guitar] });
    h.insertOwnerInbound('wxdb:feedback', text, h.now() - 7200000);
    const result = await h.outreach.previewTopicSelection();
    const entry = id => result.candidates.find(item => item.bvid === id);
    if (text.startsWith('不是') || text === '我不喜欢这类') assert.equal(entry(piano.bvid).explicitCue, false, text);
    else assert.equal(entry(piano.bvid), undefined, text);
    assert.equal(entry(guitar.bvid).explicitCue, text.startsWith('别发'), text);
  }
});

test('同主题跨入口过滤先于截取，撤回后只读预览恢复资格，单条拒绝保留其他视频', async t => {
  const { ChatRegistry } = await import('../src/delivery/chat-registry.js');
  const videos = Array.from({ length: 10 }, (_, i) => ({ bvid: 'BV' + String(i).padStart(10, '0'),
    title: i < 9 ? '恐怖游戏实况' : '吉他指弹', score: 20 - i }));
  const revoked = new Set();
  const h = makeHarness(t, { videos, revoked, closure: { text: '恐怖游戏近况' }, recentSnippet: '恐怖游戏新作',
    threads: [{ id: 'g', revision: 1, text: '恐怖游戏获奖', dependency: { growthId: 'g', revision: 1 } }] });
  const binding = { accountId: 'wxid_bot', generation: 'gen1' };
  new ChatRegistry({ ledger: h.ledger, ...binding, seeds: [h.ownerPeer] });
  const input = (id, text) => h.ledger.receive([{ ...binding, version: 1, eventId: 'wxdb:' + id, sourceCursor: String(id),
    chatType: 'private', chatId: 'wxid_owner', senderId: 'wxid_owner', kind: 'text', text, sentAt: h.now()-7200000+id }], h.now());
  input(1, '别再给我发恐怖游戏了');
  const changes = () => h.ledger.db.prepare('SELECT total_changes() n').get().n;
  const before = changes();
  assert.deepEqual((await h.outreach.previewTopicSelection()).candidates.map(x => x.bvid), [videos[9].bvid]);
  assert.equal((await h.biliShare.preview(h.ownerPeer, '2026-12-04')).bvid, videos[9].bvid);
  assert.equal(changes(), before);
  assert.equal((await h.biliShare.sendSelected(h.ownerPeer, '2026-12-04', videos[0].bvid)).skipped, true);
  revoked.add('wxdb:1');
  h.ledger.contactSourceRevoked = id => revoked.has(id);
  h.insertConfirmedProactive({ eventId: 'proactive:bili-share:old', proactiveKind: 'bili-share',
    text: 'https://www.bilibili.com/video/' + videos[0].bvid, sentAt: h.now() - 16 * 3600000 });
  input(2, '这条看过了，别再发了');
  assert.equal(h.ledger.db.prepare("SELECT target_key FROM owner_contact_boundaries WHERE boundary_type='video-ban'").get().target_key, videos[0].bvid);
  assert.equal((await h.biliShare.preview(h.ownerPeer, '2026-12-04')).bvid, videos[1].bvid);
  assert.equal(h.dispatched.length, 0);
});


test('同秒的可靠解除不被旧反馈覆盖，来源撤回后重算，回放不参与选题', async t => {
  const { ChatRegistry } = await import('../src/delivery/chat-registry.js');
  const piano = { bvid: 'BV1aa411c7mD', title: '钢琴演奏视频', score: 10 };
  const h = makeHarness(t, { videos: [piano] });
  const binding = { accountId: 'wxid_bot', generation: 'gen1' };
  new ChatRegistry({ ledger: h.ledger, ...binding, seeds: [h.ownerPeer] });
  const msg = (n, text) => ({ ...binding, version: 1, eventId: 'wxdb:' + n,
    sourceCursor: JSON.stringify({ shard: 'message\\message_0.db', localId: n }), chatType: 'private',
    chatId: 'wxid_owner', senderId: 'wxid_owner', kind: 'text', text, sentAt: h.now() - 7200000 });
  h.ledger.contactReplayIds = new Set(['wxdb:3']);
  h.ledger.receive([msg(1, '别再给我发钢琴演奏了'), msg(2, '可以继续给我发钢琴演奏了'),
    msg(3, '想看钢琴演奏视频')], h.now());
  const entry = async () => (await h.outreach.previewTopicSelection()).candidates.find(x => x.bvid === piano.bvid);
  assert.equal((await entry()).explicitCue, false);
  const revoked = new Set(['wxdb:2']);
  h.ledger.contactSourceRevoked = id => revoked.has(id);
  assert.equal(await entry(), undefined);
  revoked.add('wxdb:1');
  h.ledger.contactIntervals({ ...binding, chatId: 'wxid_owner' }, h.now(), { sync: true });
  assert.equal((await entry()).explicitCue, false);
});

test('旧视频稿无法核实所指时只读预览不改选，实际执行放弃旧稿', async t => {
  const h = makeHarness(t, { videos: [{ bvid: 'BV1aa411c7mD', title: '音乐现场', score: 10 }] });
  const id = 'proactive:bili-share:legacy';
  h.ledger.receiveProactive({ version: 1, origin: 'proactive', eventId: id, accountId: 'wxid_bot', generation: 'gen1',
    sourceCursor: id, senderId: 'wxid_bot', kind: 'text', chatType: 'private', chatId: 'wxid_owner',
    proactiveKind: 'bili-share', sentAt: h.now(), text: '过去的资料' }, h.now());
  h.ledger.db.prepare('INSERT INTO event_work(event_id,session_id,request_id,created_at,expires_at,input_text) VALUES (?,?,?,?,?,?)')
    .run(id, 'sess', 'old', h.now(), h.now() + 60000, '过去的资料');
  const state = () => h.ledger.db.prepare('SELECT state FROM inbox WHERE event_id=?').get(id).state;
  assert.equal((await h.outreach.previewTopicSelection()).reason, 'selected-video-invalidated');
  assert.equal((await h.biliShare.preview(h.ownerPeer, '2026-12-04')).reason, 'proactive-material-unavailable');
  assert.equal(state(), 'proactive');
  assert.equal((await h.outreach.triggerTopicSelection()).reason, 'selected-video-invalidated');
  assert.equal(state(), 'skipped');
  assert.equal(h.dispatched.length, 0);
});


test('可核实的在途视频只恢复原 BV，公开源失效后不换成另一条', async t => {
  const video = { bvid: 'BV1aa411c7mD', title: '音乐现场', score: 10 };
  const other = { bvid: 'BV1xy89zw12q', title: '吉他指弹', score: 15 };
  const h = makeHarness(t, { videos: [other, video] });
  const id = 'proactive:bili-share:2026-12-04:' + video.bvid + ':wxid_owner';
  h.ledger.receiveProactive({ version: 1, origin: 'proactive', eventId: id, accountId: 'wxid_bot', generation: 'gen1',
    sourceCursor: id, senderId: 'wxid_bot', kind: 'text', chatType: 'private', chatId: 'wxid_owner',
    proactiveKind: 'bili-share', sharedBvid: video.bvid, sentAt: h.now(), text: video.title }, h.now());
  h.ledger.db.prepare('INSERT INTO event_work(event_id,session_id,request_id,created_at,expires_at,input_text) VALUES (?,?,?,?,?,?)')
    .run(id, 'sess', 'old', h.now(), h.now() + 60000, video.title);
  const preview = await h.outreach.previewTopicSelection();
  assert.equal(preview.decision, 'resume');
  assert.equal(preview.selected.bvid, video.bvid);
  h.setVideos([other]);
  assert.equal((await h.outreach.triggerTopicSelection()).reason, 'selected-video-invalidated');
  assert.equal(h.dispatched.length, 0);
});

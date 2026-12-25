import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { analyzeLatency, bridgeStages } from '../scripts/wechat-reply-latency.mjs';
import { TelemetryTracker } from '../src/host/telemetry.js';

test('群观察耗时只在内存聚合有效数值，24 小时后过期', () => {
  const tracker = new TelemetryTracker({ now: () => 1000 });
  tracker.recordGroupObserverTiming({ judgeMs: 3.6, judgeQueueWaitMs: 0, chatId: 'wxid_private', text: '秘密正文' });
  tracker.recordGroupObserverTiming({ judgeMs: 20, summarizeMs: 21, extractMs: 22 });
  tracker.recordGroupObserverTiming({ judgeMs: -1, judgeQueueWaitMs: NaN, summarizeMs: Infinity, extractMs: '秘密正文' });
  const timings = tracker.summary().groupObserver;
  assert.deepEqual(timings.judgeMs, { count: 2, p50: 4, p90: 20, max: 20 });
  assert.equal(timings.judgeQueueWaitMs.p50, 0);
  assert.equal(timings.summarizeMs.count, 1);
  assert.equal(timings.extractMs.count, 1);
  assert.doesNotMatch(JSON.stringify([tracker, tracker.summary()]), /wxid_|秘密正文/u);
  assert.equal(tracker.summary(1001 + 86400000).groupObserver.judgeMs.count, 0);
});

const zeroFocus = {
  executionAuthorized: 10, executionMemoryChecked: 13, inputReady: 18, typingStarted: 25,
  typingFinished: 4025, draftVerified: 4036, beforeClickStart: 4038, finalMemoryChecked: 4051,
  finalSourceChecked: 4068, verifyExecutingDone: 4087, clickPosted: 4110, confirmationStarted: 4139, confirmed: 4170,
};

test('ZeroFocus 最终校验不含打字或回读，兼容缺少两处新标记的样本及旧路径', () => {
  assert.deepEqual(bridgeStages(zeroFocus), {
    executionMemoryCheck: 3, inputPreparation: 5, encodingCheck: 7, typing: 4000, draftReadback: 11,
    beforeClick: 2, finalMemoryCheck: 13, finalSourceCheck: 17, finalSourceAndMemoryCheck: 30,
    verifyExecuting: 19, click: 23, postClickUiCheck: 29, databaseConfirmation: 31, clickToDatabaseConfirmation: 60,
  });
  const older = bridgeStages({ ...zeroFocus, beforeClickStart: undefined, verifyExecutingDone: undefined });
  assert.equal(older.finalSourceAndMemoryCheck, 32);
  assert.equal(older.finalMemoryCheck, 15);
  assert.equal(older.verifyExecuting, undefined);
  assert.equal(older.click, undefined);
  assert.deepEqual(bridgeStages({ executionAuthorized: 5, finalSourceChecked: 11, inputReady: 15,
    typingStarted: 20, typingFinished: 3020, draftVerified: 3022, clickPosted: 3032 }), {
    finalSourceAndMemoryCheck: 6, inputPreparation: 4, encodingCheck: 5, typing: 3000, draftReadback: 2, click: 10,
  });
});

test('同轮双气泡按最终租约取打点，重领去重，跨轮不串配，触发来源与慢领取均脱敏', t => {
  const db = new DatabaseSync(':memory:');
  const transport = new DatabaseSync(':memory:');
  t.after(() => { db.close(); transport.close(); });
  db.exec(`
    CREATE TABLE inbox(event_id TEXT PRIMARY KEY, payload TEXT, received_at INTEGER);
    CREATE TABLE event_work(event_id TEXT PRIMARY KEY, session_id TEXT, request_id TEXT, created_at INTEGER, wake_reason TEXT);
    CREATE TABLE outbox(event_id TEXT, session_id TEXT, turn_id TEXT, bubble INTEGER, command_id TEXT,
      lease_id TEXT, lease_until INTEGER, executed_at INTEGER, confirmed_at INTEGER, status TEXT);
  `);
  transport.exec(`
    CREATE TABLE delivery_timing(command_id TEXT PRIMARY KEY, lease_id TEXT, outcome TEXT, marks TEXT);
    CREATE TABLE claim_timing(command_id TEXT, lease_id TEXT, started_at INTEGER, ended_at INTEGER, outcome TEXT, stages TEXT);
  `);
  const turns = new Map();
  function turn(id, groupTrigger, wake, bubbles) {
    const base = id * 100000;
    const event = 'secret-event-' + id, request = 'secret-rpc-' + id;
    const payload = { kind: 'text', chatType: 'group', groupTrigger, sentAt: base,
      text: '绝密正文', chatId: '8888@chatroom', senderId: 'wxid_hidden', nickname: '私密昵称' };
    db.prepare('INSERT INTO inbox VALUES (?,?,?)').run(event, JSON.stringify(payload), base + 50);
    db.prepare('INSERT INTO event_work VALUES (?,?,?,?,?)').run(event, 'secret-session', request, base + 70, wake);
    turns.set(request, { answerAt: base + 200, completedAt: base + 300, text: '绝密正文' });
    for (const bubble of bubbles) {
      const start = base + 3000 + bubble * 1000;
      const key = id + '-' + bubble;
      db.prepare("INSERT INTO outbox VALUES (?,?,?,?,?,?,?,?,?,'confirmed')").run(event, 'secret-session',
        'secret-turn-' + id, bubble, 'secret-cmd-' + key, 'secret-lease-' + key, start + 30000, start + 100, start + 700);
    }
  }
  turn(1, 'sample', 'model-wake', [0, 1]);
  turn(2, 'sample', 'free-chat', [0, 1]);
  turn(3, 'conversation', 'engaged', [0]);
  turn(4, 'conversation', 'engaged', [1]);
  turn(5, 'mention', 'mentioned', [0]);
  turn(6, 'wxid_trigger', '绝密正文', [0]);
  const delivery = transport.prepare("INSERT INTO delivery_timing VALUES (?,?,'confirmed',?)");
  for (const key of ['1-0', '1-1', '2-0', '2-1']) {
    delivery.run('secret-cmd-' + key, key === '2-1' ? 'old' : 'secret-lease-' + key,
      JSON.stringify(key === '2-1' ? { typingStarted: 0, typingFinished: 99999 } : zeroFocus));
  }
  const claim = transport.prepare('INSERT INTO claim_timing VALUES (?,?,?,?,?,?)');
  for (const lease of ['old', 'old', 'secret-lease-1-1']) {
    claim.run('secret-cmd-1-1', lease, 103900, 104010, 'claimed', '{"claimRequest":3}');
  }
  claim.run('secret-cmd-2-0', 'secret-lease-2-0', 202900, 203010, 'wxid_outcome', '{"send":0,"wxid_stage":42}');
  db.exec('PRAGMA query_only=ON');
  transport.exec('PRAGMA query_only=ON');
  const report = analyzeLatency({ db, transport, loadTurns: () => turns });
  const { matched, byTrigger, bubblePairs: pairs, claimTiming, slowClaims } = report.group;
  assert.equal(matched, 5);
  assert.equal(pairs.paired, 2);
  assert.equal(pairs.missingMarks, 1);
  assert.equal(pairs.reclaimedAttempts, 1);
  assert.equal(pairs.bubble0ConfirmedToBubble1Confirmed.p50, 1000);
  assert.equal(pairs.bubble0ConfirmedToBubble1Claim.p50, 300);
  assert.equal(pairs.bubble1ClaimToExecution.p50, 100);
  assert.equal(pairs.bubble1ExecutionToConfirmation.p50, 600);
  assert.deepEqual(pairs.bubble1BridgeStagesMs.typing, { samples: 1, missing: 1, p50: 4000, p90: 4000 });
  assert.equal(pairs.bubble1BridgeStagesMs.finalSourceAndMemoryCheck.p90, 30);
  assert.deepEqual(pairs.claimTiming, { sampled: 2, nonzero: 1, zero: 0, beforeWindow: 0, missing: 1, unknown: 0 });
  assert.deepEqual(claimTiming, { sampled: 5, nonzero: 0, zero: 1, beforeWindow: 1, missing: 3, unknown: 0 });
  assert.ok(slowClaims.some(c => c.outcomes.other === 1));
  const sample = byTrigger['group:sample'];
  assert.equal(sample.sampled, 2);
  assert.equal(sample.byWakeReason['model-wake'].stagesMs.wechatToInbox.p50, 50);
  assert.equal(sample.byWakeReason['free-chat'].stagesMs.inboxToTurn.p50, 20);
  assert.equal(byTrigger['group:conversation'].byWakeReason.engaged.stagesMs.wechatToTurn.p50, 70);
  assert.equal(byTrigger['group:mention'].byWakeReason.mentioned.stagesMs.total.p50, 3700);
  assert.equal(byTrigger['group:other'].byWakeReason.other.sampled, 1);
  assert.doesNotMatch(JSON.stringify(report), /wxid|@chatroom|secret-|绝密正文|私密昵称|chatId/u);
});

test('旧账本缺列、缺工作表与缺传输库时分别报告未知，保留可用的私聊样本', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`
    CREATE TABLE outbox(event_id TEXT, status TEXT, bubble INTEGER, result TEXT);
    INSERT INTO outbox VALUES ('a','confirmed',0,'{"evidence":{"observedAt":500}}');
    CREATE TABLE inbox(event_id TEXT, payload TEXT);
    INSERT INTO inbox VALUES ('a','{"kind":"text","chatType":"private","sentAt":100}');
  `);
  const result = analyzeLatency({ db }).private;
  assert.equal(result.sampled, 1);
  assert.equal(result.omitted['missing-or-mismatched-work'], 1);
  assert.equal(result.claimTiming.unknown, 1);
  const bucket = result.byTrigger.private.byWakeReason.unknown;
  assert.equal(bucket.sampled, 1);
  for (const stat of Object.values(bucket.stagesMs)) {
    assert.deepEqual(stat, { samples: 0, missing: 1, p50: null, p90: null });
  }
  db.exec('DROP TABLE inbox');
  assert.deepEqual(analyzeLatency({ db }).unknown, { reason: 'missing-host-schema', sampled: 1 });
});

test('TelemetryTracker 统计 24h 唤醒、回复气泡、P50/P90 延迟、自动轮转且不含隐私正文', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'yuyu-telemetry-'));
  const file = path.join(dir, 'telemetry.jsonl');
  let now = 10_000_000;
  try {
    const tracker = new TelemetryTracker({ file, maxFileBytes: 600, now: () => now });
    tracker.record({ type: 'wake', chatType: 'private', trigger: 'private', secretBody: '绝不能落盘的聊天正文', chatId: 'wxid_secret' });
    tracker.record({ type: 'wake', chatType: 'group', trigger: 'free-chat', tier: 'small' });
    tracker.record({ type: 'filter', chatType: 'group', outcome: 'would-drop', dryRun: true, code: 'local-filter:junk' });
    tracker.record({ type: 'turn', chatType: 'private', outcome: 'enqueued', bubbles: 3, durationMs: 1200 });
    tracker.record({ type: 'delivery', chatType: 'private', outcome: 'confirmed', durationMs: 2200 });
    tracker.record({ type: 'delivery', chatType: 'group', outcome: 'confirmed', durationMs: 4800 });
    tracker.record({ type: 'turn', chatType: 'group', outcome: 'closed', durationMs: 800 });
    tracker.record({ type: 'turn', chatType: 'group', outcome: 'failed', code: 'memory-boundary-check-failed', hint: '策略变化' });

    const summary = tracker.summary(now);
    assert.equal(summary.wakes.total, 2);
    assert.equal(summary.wakes.private, 1);
    assert.equal(summary.wakes.group, 1);
    assert.equal(summary.wakes.direct, 1);
    assert.equal(summary.wakes.soft, 1);
    assert.equal(summary.outcomes.enqueued, 1);
    assert.equal(summary.outcomes.confirmed, 2);
    assert.equal(summary.outcomes.sent, 2);
    assert.equal(summary.outcomes.bubbles, 3);
    assert.equal(summary.outcomes.closed, 1);
    assert.equal(summary.outcomes.failed, 1);
    assert.equal(summary.localFilter.wouldDrop, 1);
    assert.equal(summary.localFilter.dryRun, 1);
    assert.equal(summary.latencyMs.count, 2);
    assert.equal(summary.latencyMs.p50, 2200);
    assert.equal(summary.latencyMs.p90, 4800);
    assert.equal(summary.latencyMs.max, 4800);
    assert.equal(summary.turnLatencyMs.count, 2);
    assert.equal(summary.turnLatencyMs.p50, 800);
    assert.equal(summary.turnLatencyMs.p90, 1200);
    assert.equal(summary.turnLatencyMs.max, 1200);
    assert.equal(summary.recentFailures[0].code, 'memory-boundary-check-failed');

    const raw = readFileSync(file, 'utf8');
    assert.doesNotMatch(raw, /绝不能落盘|wxid_secret/u);

    // Trigger rotation once > maxFileBytes
    for (let i = 0; i < 8; i++) {
      now += 1000;
      tracker.record({ type: 'turn', chatType: 'private', outcome: 'enqueued', bubbles: 1, durationMs: 500 });
    }
    assert.equal(existsSync(path.join(dir, 'telemetry.prev.jsonl')), true);

    const reloaded = new TelemetryTracker({ file, now: () => now });
    assert.ok(reloaded.summary(now).outcomes.enqueued >= 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('TelemetryTracker 区分待发入队与微信确认送达：仅入队不计入 confirmed/sent', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'yuyu-telemetry-sep-'));
  const now = 20_000_000;
  try {
    const tracker = new TelemetryTracker({ file: path.join(dir, 'telemetry.jsonl'), now: () => now });
    tracker.record({ type: 'turn', chatType: 'private', outcome: 'enqueued', bubbles: 2, durationMs: 350 });
    let s = tracker.summary(now);
    assert.equal(s.outcomes.enqueued, 1);
    assert.equal(s.outcomes.bubbles, 2);
    assert.equal(s.outcomes.confirmed, 0);
    assert.equal(s.outcomes.sent, 0);

    tracker.record({ type: 'delivery', chatType: 'private', outcome: 'confirmed', durationMs: 900 });
    s = tracker.summary(now);
    assert.equal(s.outcomes.enqueued, 1);
    assert.equal(s.outcomes.confirmed, 1);
    assert.equal(s.outcomes.sent, 1);
    assert.equal(s.turnLatencyMs.count, 1);
    assert.equal(s.turnLatencyMs.p50, 350);
    assert.equal(s.latencyMs.count, 1);
    assert.equal(s.latencyMs.p50, 900);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { TelemetryTracker } from '../src/host/telemetry.js';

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

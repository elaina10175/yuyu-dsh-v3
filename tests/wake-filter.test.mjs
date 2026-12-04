import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_LOCAL_FILTER,
  evaluateLocalFilter,
  isJunkMessage,
  normalizeLocalFilter,
} from '../src/harness/wake-filter.js';

test('本地水贴漏斗配置校验', () => {
  assert.deepEqual(normalizeLocalFilter(), DEFAULT_LOCAL_FILTER);
  assert.throws(() => normalizeLocalFilter({ bad: 1 }), /localFilter 不接受/);
  assert.throws(() => normalizeLocalFilter({ maxSoftPerMinute: 999 }), /超出/);
});

test('水贴识别、软唤醒过滤、dry-run 统计以及私聊/@ 永久免检', () => {
  assert.equal(isJunkMessage('666'), true);
  assert.equal(isJunkMessage('[表情]'), true);
  assert.equal(isJunkMessage('哈哈哈'), true);
  assert.equal(isJunkMessage('？'), false);
  assert.equal(isJunkMessage('今晚吃什么呀'), false);

  const cfg = normalizeLocalFilter({ enabled: true, dryRun: false, minTextChars: 2, recentNoiseWindowMs: 30_000, maxSoftPerMinute: 4 });
  const junkDrop = evaluateLocalFilter({ event: { chatType: 'group', text: '666' }, triggerKind: 'free-chat', config: cfg });
  assert.equal(junkDrop.allow, false);
  assert.equal(junkDrop.reason, 'junk');

  const dryRun = evaluateLocalFilter({
    event: { chatType: 'group', text: '666' },
    triggerKind: 'free-chat',
    config: { ...cfg, dryRun: true },
  });
  assert.equal(dryRun.allow, true);
  assert.equal(dryRun.wouldDrop, true);
  assert.equal(dryRun.dryRun, true);

  const directBypass = evaluateLocalFilter({ event: { chatType: 'group', text: '666', mentionedSelf: true }, triggerKind: 'free-chat', config: cfg });
  assert.equal(directBypass.allow, true);
  assert.equal(directBypass.reason, 'direct-bypass');

  const privateBypass = evaluateLocalFilter({ event: { chatType: 'private', text: '1' }, triggerKind: 'private', config: cfg });
  assert.equal(privateBypass.allow, true);
  assert.equal(privateBypass.reason, 'direct-bypass');

  const softRate = evaluateLocalFilter({ event: { chatType: 'group', text: '今天天气不错' }, triggerKind: 'engaged', recentSoftCount: 4, config: cfg });
  assert.equal(softRate.allow, false);
  assert.equal(softRate.reason, 'soft-rate-limit');
});

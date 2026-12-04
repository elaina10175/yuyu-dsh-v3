import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_GROUP_POLICY,
  classifyGroupTier,
  normalizeGroupPolicy,
  shouldSuppressTriggerForTier,
} from '../src/harness/group-policy.js';

test('群分层配置规范化与校验', () => {
  assert.deepEqual(normalizeGroupPolicy(), DEFAULT_GROUP_POLICY);
  assert.throws(() => normalizeGroupPolicy({ nope: 1 }), /groupPolicy 不接受/);
  assert.throws(() => normalizeGroupPolicy({ smallGroupMaxMembers: 1 }), /超出/);
  assert.throws(() => normalizeGroupPolicy({ overrides: { '123@chatroom': 'vip' } }), /auto \/ small \/ large/);
});

test('按人数、近10分钟活跃度与手动覆盖划分大小群；大群只压散落软唤醒，不拦点名', () => {
  const policy = normalizeGroupPolicy({
    smallGroupMaxMembers: 8,
    activeMessagesPer10Min: 12,
    overrides: { 'small@chatroom': 'small', 'large@chatroom': 'large' },
  });

  assert.equal(classifyGroupTier({ chatId: 'a@chatroom', memberCount: 5, recentCount10Min: 3, policy }).tier, 'small');
  assert.equal(classifyGroupTier({ chatId: 'b@chatroom', memberCount: 25, recentCount10Min: 2, policy }).tier, 'large');
  assert.equal(classifyGroupTier({ chatId: 'c@chatroom', memberCount: 4, recentCount10Min: 15, policy }).tier, 'large');
  assert.equal(classifyGroupTier({ chatId: 'small@chatroom', memberCount: 100, policy }).tier, 'small');
  assert.equal(classifyGroupTier({ chatId: 'large@chatroom', memberCount: 3, policy }).tier, 'large');

  assert.equal(shouldSuppressTriggerForTier('free-chat', 'large'), true);
  assert.equal(shouldSuppressTriggerForTier('mentioned', 'large'), false);
  assert.equal(shouldSuppressTriggerForTier('pat', 'large'), false);
  assert.equal(shouldSuppressTriggerForTier('master', 'large'), false);
  assert.equal(shouldSuppressTriggerForTier('free-chat', 'small'), false);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { createTurnGuard, isExpectedToolError } from '../src/harness/turn-guard.js';

test('turnGuard：预期内业务引导拒绝不触发重复错误熔断', () => {
  const guard = createTurnGuard({ maxSteps: 6, maxRepeatedErrors: 3 });
  assert.equal(isExpectedToolError('对方最后一句还在提问或求助，请先回复'), true);
  assert.equal(guard.noteToolError('turn-1', 'yuyu_private_close', '对方最后一句还在提问，不能直接收尾'), null);
  assert.equal(guard.noteToolError('turn-1', 'yuyu_private_close', '对方最后一句还在提问，不能直接收尾'), null);
  assert.equal(guard.noteToolError('turn-1', 'yuyu_private_close', '对方最后一句还在提问，不能直接收尾'), null);
  assert.equal(guard.get('turn-1').stopped, false);
});

test('turnGuard：非预期工具错误连错 3 次与步数超限均会触发止血', () => {
  const guard = createTurnGuard({ maxSteps: 4, maxRepeatedErrors: 3 });
  assert.equal(guard.noteToolError('t1', 'yuyu_group_recall', 'database malformed 123'), null);
  assert.equal(guard.noteToolError('t1', 'yuyu_group_recall', 'database malformed 456'), null);
  const errStop = guard.noteToolError('t1', 'yuyu_group_recall', 'database malformed 789');
  assert.equal(errStop?.code, 'TURN_REPEATED_TOOL_ERROR');
  assert.equal(guard.get('t1').stopped, true);

  for (let i = 0; i < 4; i++) assert.equal(guard.noteStep('t2'), null);
  const stepStop = guard.noteStep('t2');
  assert.equal(stepStop?.code, 'TURN_STEPS_EXCEEDED');
  guard.end('t2');
  assert.equal(guard.get('t2'), null);
});

// 单轮工具调用止血守卫（纯逻辑，无 I/O，参考 SurfCore turn-guard.js）。

export const DEFAULT_TURN_GUARD = Object.freeze({
  maxSteps: 12,
  maxRepeatedErrors: 3,
});

// 预期内的业务引导/拒绝（例如「还在问问题不能直接收尾」或「请稍后」）：不应计入连续崩溃故障。
const EXPECTED_REJECTION_RE = /(提问|求助|不能直接收尾|请先|已有结论|未启用|未开启|尚未|无效|须为|请提供|不能为空|不支持|不允许|不在|超过|cooldown|open-question|proactive-wake-must-reply|master-reply-required|closure-disabled|direct-mention-refused)/iu;

export function isExpectedToolError(message) {
  return EXPECTED_REJECTION_RE.test(String(message ?? ''));
}

function normalizeError(message) {
  return String(message ?? '')
    .replace(/\b\d+(?:\.\d+)?\b/g, '#')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200);
}

export function createTurnGuard(options = {}) {
  const src = options && typeof options === 'object' ? options : {};
  const maxSteps = Math.max(1, Math.min(100, Math.round(Number(src.maxSteps) || DEFAULT_TURN_GUARD.maxSteps)));
  const maxRepeatedErrors = Math.max(1, Math.min(20, Math.round(Number(src.maxRepeatedErrors) || DEFAULT_TURN_GUARD.maxRepeatedErrors)));
  const turns = new Map();

  function ensure(turnKey, now = Date.now()) {
    let state = turns.get(turnKey);
    if (!state) {
      state = {
        turnKey,
        startedAt: now,
        steps: 0,
        errors: new Map(),
        stopped: false,
        stopReason: null,
      };
      turns.set(turnKey, state);
      if (turns.size > 400) {
        turns.delete(turns.keys().next().value);
      }
    }
    return state;
  }

  function noteStep(turnKey, now = Date.now()) {
    const state = ensure(turnKey, now);
    if (state.stopped) return state.stopReason;
    state.steps += 1;
    if (state.steps > maxSteps) {
      state.stopped = true;
      state.stopReason = {
        code: 'TURN_STEPS_EXCEEDED',
        reason: `单轮工具步数超过上限（${maxSteps}）`,
        steps: state.steps,
      };
      return state.stopReason;
    }
    return null;
  }

  function noteToolError(turnKey, toolName, errorMessage, now = Date.now()) {
    const state = ensure(turnKey, now);
    if (state.stopped) return state.stopReason;
    if (isExpectedToolError(errorMessage)) return null;
    const fingerprint = `${String(toolName ?? '')}:${normalizeError(errorMessage)}`;
    const count = (state.errors.get(fingerprint) ?? 0) + 1;
    state.errors.set(fingerprint, count);
    if (count >= maxRepeatedErrors) {
      state.stopped = true;
      state.stopReason = {
        code: 'TURN_REPEATED_TOOL_ERROR',
        reason: `同一工具异常连续出现 ${count} 次`,
        tool: String(toolName ?? ''),
        count,
      };
      return state.stopReason;
    }
    return null;
  }

  function get(turnKey) {
    return turns.get(turnKey) ?? null;
  }

  function end(turnKey) {
    turns.delete(turnKey);
  }

  return {
    config: { maxSteps, maxRepeatedErrors },
    ensure,
    get,
    noteStep,
    noteToolError,
    end,
  };
}

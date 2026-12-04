// 本地软唤醒过滤漏斗（纯逻辑，无状态、无 I/O，参考 SurfCore wake-filter.js）。

export const DEFAULT_LOCAL_FILTER = Object.freeze({
  enabled: true,
  dryRun: false,
  minTextChars: 2,
  recentNoiseWindowMs: 30_000,
  maxSoftPerMinute: 4,
});

const NUMBER_RULES = {
  minTextChars: { min: 1, max: 20 },
  recentNoiseWindowMs: { min: 0, max: 300_000 },
  maxSoftPerMinute: { min: 0, max: 60 },
};

const BOOLEAN_KEYS = new Set(['enabled', 'dryRun']);

export function normalizeLocalFilter(raw = {}) {
  if (raw === undefined || raw === null) return { ...DEFAULT_LOCAL_FILTER };
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error('localFilter 必须是对象');
  const next = { ...DEFAULT_LOCAL_FILTER };
  for (const [key, value] of Object.entries(raw)) {
    if (BOOLEAN_KEYS.has(key)) {
      if (typeof value !== 'boolean') throw new Error(`localFilter.${key} 必须是布尔值`);
      next[key] = value;
      continue;
    }
    const rule = NUMBER_RULES[key];
    if (!rule) throw new Error(`localFilter 不接受 ${key}`);
    if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isInteger(value)) {
      throw new Error(`localFilter.${key} 必须是整数`);
    }
    if (value < rule.min || value > rule.max) {
      throw new Error(`localFilter.${key} 超出 ${rule.min}—${rule.max}`);
    }
    next[key] = value;
  }
  return next;
}

const DIRECT_TRIGGERS = new Set(['private', 'mention', 'mentioned', 'quoteToSelf', 'pat', 'directed', 'master']);

const JUNK_PATTERNS = [
  /^[\s\p{P}\p{S}]+$/u,
  /^(?:6+|233+|hhh+|草|艹|哈哈+|笑死|\?{2,}|？{2,}|！{2,}|。{2,}|\+1)$/iu,
  /^\[(?:表情|图片|语音|视频|动画表情)\]$/u,
];

export function isJunkMessage(text) {
  const t = String(text ?? '').trim();
  if (!t) return true;
  // 单个问号单独交给 GroupGate 的 questionMarkGuard 处理，不当作无意义水贴。
  if (t === '?' || t === '？') return false;
  if ([...t].length > 12) return false;
  for (const pattern of JUNK_PATTERNS) {
    if (pattern.test(t)) return true;
  }
  if (/^(.)\1{2,}$/u.test(t)) return true;
  return false;
}

/**
 * 评估本地漏斗。
 * 硬触发（私聊、@、引用她、拍一拍、点名、主人）永不拦，直接放行。
 */
export function evaluateLocalFilter({
  event = {},
  triggerKind = '',
  recentSoftCount = 0,
  lastSoftAt = 0,
  now = Date.now(),
  config = DEFAULT_LOCAL_FILTER,
} = {}) {
  const cfg = normalizeLocalFilter(config);
  if (!cfg.enabled) {
    return { allow: true, wouldDrop: false, dryRun: cfg.dryRun, reason: 'disabled' };
  }
  if (
    event?.chatType === 'private' ||
    event?.mentionedSelf === true ||
    event?.quoteToSelf === true ||
    event?.directed === true ||
    event?.patKind ||
    event?.kind === 'pat' ||
    DIRECT_TRIGGERS.has(triggerKind)
  ) {
    return { allow: true, wouldDrop: false, dryRun: cfg.dryRun, reason: 'direct-bypass' };
  }

  const text = String(event?.text ?? '').trim();
  const len = [...text.replace(/\s+/gu, '')].length;
  let dropReason = null;

  if (isJunkMessage(text) || len < cfg.minTextChars) {
    dropReason = len < cfg.minTextChars ? 'too-short' : 'junk';
  } else if (cfg.recentNoiseWindowMs > 0 && lastSoftAt > 0 && now - lastSoftAt < cfg.recentNoiseWindowMs && triggerKind === 'free-chat') {
    dropReason = 'recent-soft-window';
  } else if (cfg.maxSoftPerMinute > 0 && recentSoftCount >= cfg.maxSoftPerMinute) {
    dropReason = 'soft-rate-limit';
  }

  if (!dropReason) {
    return { allow: true, wouldDrop: false, dryRun: cfg.dryRun, reason: 'pass' };
  }
  if (cfg.dryRun) {
    return { allow: true, wouldDrop: true, dryRun: true, reason: dropReason };
  }
  return { allow: false, wouldDrop: true, dryRun: false, reason: dropReason };
}

// 群分层策略（纯逻辑，无状态、无 I/O，参考 SurfCore group-policy.js）。

export const DEFAULT_GROUP_POLICY = Object.freeze({
  enabled: true,
  smallGroupMaxMembers: 8,
  activeMessagesPer10Min: 12,
  overrides: Object.freeze({}),
});

const NUMBER_RULES = {
  smallGroupMaxMembers: { min: 2, max: 500 },
  activeMessagesPer10Min: { min: 3, max: 500 },
};

const VALID_OVERRIDES = new Set(['auto', 'small', 'large']);

export function normalizeGroupPolicy(raw = {}) {
  if (raw === undefined || raw === null) {
    return { ...DEFAULT_GROUP_POLICY, overrides: {} };
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('groupPolicy 必须是对象');
  }
  const next = { ...DEFAULT_GROUP_POLICY, overrides: {} };
  for (const [key, value] of Object.entries(raw)) {
    if (key === 'enabled') {
      if (typeof value !== 'boolean') throw new Error('groupPolicy.enabled 必须是布尔值');
      next.enabled = value;
      continue;
    }
    if (key === 'overrides') {
      if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new Error('groupPolicy.overrides 必须是对象');
      }
      for (const [chatId, mode] of Object.entries(value)) {
        if (typeof chatId !== 'string' || !chatId.trim() || chatId.length > 80) {
          throw new Error('groupPolicy.overrides 群 ID 无效');
        }
        if (!VALID_OVERRIDES.has(mode)) {
          throw new Error(`groupPolicy.overrides.${chatId} 只能是 auto / small / large`);
        }
        if (mode !== 'auto') next.overrides[chatId] = mode;
      }
      continue;
    }
    const rule = NUMBER_RULES[key];
    if (!rule) throw new Error(`groupPolicy 不接受 ${key}`);
    if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isInteger(value)) {
      throw new Error(`groupPolicy.${key} 必须是整数`);
    }
    if (value < rule.min || value > rule.max) {
      throw new Error(`groupPolicy.${key} 超出 ${rule.min}—${rule.max}`);
    }
    next[key] = value;
  }
  return next;
}

export function classifyGroupTier({ chatId = '', memberCount = 0, recentCount10Min = 0, policy = DEFAULT_GROUP_POLICY } = {}) {
  const cfg = normalizeGroupPolicy(policy);
  if (!cfg.enabled) {
    return { tier: 'small', source: 'disabled', large: false, memberCount, recentCount10Min };
  }
  const override = cfg.overrides?.[String(chatId)] ?? 'auto';
  if (override === 'small' || override === 'large') {
    return { tier: override, source: 'override', large: override === 'large', memberCount, recentCount10Min };
  }
  if (Number(memberCount) > cfg.smallGroupMaxMembers) {
    return { tier: 'large', source: 'memberCount', large: true, memberCount, recentCount10Min };
  }
  if (Number(recentCount10Min) >= cfg.activeMessagesPer10Min) {
    return { tier: 'large', source: 'activity', large: true, memberCount, recentCount10Min };
  }
  return { tier: 'small', source: 'default', large: false, memberCount, recentCount10Min };
}

// 大群收紧规则：抑制散落的软概率插话/自动追聊，保留 @、引用、拍一拍、点名与主人。
const SOFT_SUPPRESSED_REASONS = new Set(['free-chat', 'engaged-ambient', 'followup']);

export function shouldSuppressTriggerForTier(triggerReason, tier) {
  if (tier !== 'large') return false;
  const base = String(triggerReason ?? '').split(':')[0];
  return SOFT_SUPPRESSED_REASONS.has(base);
}

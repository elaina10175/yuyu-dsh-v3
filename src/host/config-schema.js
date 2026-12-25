// 微信桥接与能力配置的唯一校验入口（单真源）。
import { validateVisionConfig } from './vision.js';
import { normalizeGroupChat } from '../harness/group-gate.js';
import { normalizeSessionRotation } from '../harness/session-rotation.js';
import { normalizeGroupPolicy } from '../harness/group-policy.js';
import { normalizeLocalFilter } from '../harness/wake-filter.js';
import { normalizeClosureConfig } from '../harness/conversation-closure.js';
import { normalizeGroupObserver } from '../harness/group-observer.js';
import { DEFAULT_MEMORY_SHARING, normalizeMemorySharing } from '../core/policy.js';
import { DEFAULT_LOW_POWER, normalizeLowPowerConfig } from './low-power.js';
import { DEFAULT_LOCAL_LLM, normalizeLocalLlmConfig } from './local-llm.js';

export const DEFAULT_PRIVATE_CHAT = Object.freeze({
  toolReplies: true,
});

export const DEFAULT_WEB_SEARCH = Object.freeze({
  enabled: true, allowPrivate: true, allowGroup: true, allowLinkRead: true, geminiNativeSearch: true,
  maxCallsPerTurn: 1, maxResultChars: 1600, timeoutMs: 12000,
});
export const DEFAULT_BILI_BRIDGE = Object.freeze({
  enabled: true, allowPrivateRead: true, allowGroupRead: true, ownerControlEnabled: true,
  refreshIntervalSec: 600, maxResultChars: 1200,
  dynamicsEnabled: true, dynamicsPollIntervalSec: 180, dynamicsAllowOwnerPrivate: true,
  dynamicsAllowedGroups: Object.freeze([]), shareEnabled: true, shareAllowOwnerPrivate: true,
  shareAllowedGroups: Object.freeze([]), shareDedupeDays: 7, shareMinScore: 13, includeLink: true,
  interestSyncEnabled: true, interestIncludeOwnerPrivate: true, interestSyncIntervalSec: 600, interestMaxItems: 12, alignmentEnabled: true,
});
export const DEFAULT_PROACTIVE = Object.freeze({
  threadFollowupEnabled: false,
  topicSelectorEnabled: false,
  enabled: true, paused: false, ownerOutreachEnabled: true, quietStart: '23:30', quietEnd: '08:30',
  dailyOwnerCap: 2, minIdleMinutes: 90, maxUnansweredStreak: 2, groupDailyShareCap: 1,
  morningGreetingEnabled: true, morningGreetingTime: '08:30', eveningGreetingEnabled: true, eveningGreetingTime: '23:00',
  greetingWindowMinutes: 45, systemAlertsEnabled: true,
});

const WEB_SEARCH_RANGES = { maxCallsPerTurn: [1, 2], maxResultChars: [400, 4000], timeoutMs: [3000, 30000] };
const BILI_BRIDGE_RANGES = { refreshIntervalSec: [60, 7200], maxResultChars: [300, 3000],
  dynamicsPollIntervalSec: [60, 3600], shareDedupeDays: [1, 30], shareMinScore: [0, 20],
  interestSyncIntervalSec: [60, 7200], interestMaxItems: [1, 30] };
const PROACTIVE_RANGES = { dailyOwnerCap: [0, 6], minIdleMinutes: [30, 1440], maxUnansweredStreak: [1, 5],
  groupDailyShareCap: [0, 3], greetingWindowMinutes: [15, 120] };
const CLOCK_TIME = /^([01]\d|2[0-3]):[0-5]\d$/u;

function normalizeCapability(section, raw, defaults, ranges) {
  rejectUnknownKeys(section, raw, Object.keys(defaults), `${section} `);
  const normalized = { ...defaults };
  for (const [key, value] of Object.entries(raw)) {
    const defaultValue = defaults[key];
    if (Object.hasOwn(ranges, key)) {
      const [min, max] = ranges[key];
      if (!Number.isInteger(value) || value < min || value > max) throw new Error(`${section}.${key} 必须是 ${min}—${max} 之间的整数`);
    } else if (Array.isArray(defaultValue)) {
      if (!Array.isArray(value) || value.length > 50 || [...value].some(id => typeof id !== 'string' || !id.trim())) {
        throw new Error(`${section}.${key} 必须是最多 50 个非空聊天标识`);
      }
      normalized[key] = [...new Set(value.map(id => id.trim()))];
      continue;
    } else if (typeof defaultValue === 'string') {
      if (typeof value !== 'string' || !CLOCK_TIME.test(value)) throw new Error(`${section}.${key} 必须采用 24 小时制 HH:MM`);
    } else if (typeof value !== 'boolean') {
      throw new Error(`${section}.${key} 必须是布尔值`);
    }
    normalized[key] = value;
  }
  return normalized;
}

export function normalizeWebSearchConfig(raw = {}) {
  return normalizeCapability('webSearch', raw, DEFAULT_WEB_SEARCH, WEB_SEARCH_RANGES);
}

export function normalizeBiliBridgeConfig(raw = {}) {
  return normalizeCapability('biliBridge', raw, DEFAULT_BILI_BRIDGE, BILI_BRIDGE_RANGES);
}

export function normalizeProactiveConfig(raw = {}) {
  return normalizeCapability('proactive', raw, DEFAULT_PROACTIVE, PROACTIVE_RANGES);
}

const VISION_KEYS = ['enabled', 'model', 'maxPerTurn', 'cacheMinutes', 'screenshotChars', 'compactChars', 'timeoutMs', 'backend', 'baseUrl'];
const GROUP_CHAT_KEYS = [
  'continuous', 'enabled', 'quiet', 'engagedMinutes', 'freeChatChance', 'cooldownSec',
  'maxRepliesPerMinute', 'maxRepliesPerTenMinutes', 'maxRepliesPerHour',
  'silentMinutes', 'masterAlwaysReply', 'requireAt', 'questionMarkGuard',
  'coldReplyPer10Min', 'engagedQuota', 'globalRepliesPerMinute', 'maxBubbles',
  'lifeState', 'moodEnabled', 'wakeJudge',
];
const SESSION_ROTATION_KEYS = ['enabled', 'maxTurns', 'maxChars', 'summaryEvery', 'maxContextTokens'];
const TOOL_PRUNE_KEYS = ['enabled'];
const CROSS_TALK_KEYS = ['mode', 'messages', 'chars', 'perChat'];
const CROSS_TALK_MODES = ['off', 'private-sees-groups', 'all'];
const PRIVATE_CHAT_KEYS = ['toolReplies'];
const GROUP_POLICY_KEYS = ['enabled', 'smallGroupMaxMembers', 'activeMessagesPer10Min', 'overrides'];
const LOCAL_FILTER_KEYS = ['enabled', 'dryRun', 'minTextChars', 'recentNoiseWindowMs', 'maxSoftPerMinute'];
const CLOSURE_KEYS = ['enabled', 'cooldownMs', 'requireNoOpenQuestion', 'maxSummaryChars', 'maxNextOpeningChars', 'promptInWake'];
const EPISODE_KEYS = ['memoryAutoEpisode', 'memoryEpisodeIdleMinutes'];
const GROUP_MEMORY_KEYS = [
  'memoryGroupEnabled', 'memoryGroupContextTurns', 'memoryGroupContextChars',
  'memoryGroupRecallCharacters', 'memoryGroupAutoEpisode', 'groupContextBudgetChars',
  'memoryGroupMentionedContextTurns', 'memoryGroupActiveContextTurns',
  'memoryGroupMentionedRecallCharacters', 'memoryGroupDedupeContext',
];

export function normalizePrivateChatConfig(raw = {}) {
  if (raw === undefined || raw === null) return { ...DEFAULT_PRIVATE_CHAT };
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error('privateChat 必须是对象');
  const next = { ...DEFAULT_PRIVATE_CHAT };
  for (const [key, value] of Object.entries(raw)) {
    if (!PRIVATE_CHAT_KEYS.includes(key)) throw new Error(`privateChat 不接受 ${key}`);
    if (typeof value !== 'boolean') throw new Error(`privateChat.${key} 必须是布尔值`);
    next[key] = value;
  }
  return next;
}

export function normalizeCrossTalk(value = {}) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('跨会话配置无效');
  const merged = { mode: 'all', messages: 4, chars: 60, perChat: {}, ...value };
  for (const key of Object.keys(merged)) {
    if (!CROSS_TALK_KEYS.includes(key)) throw new Error(`跨会话配置不接受 ${key}`);
  }
  if (!CROSS_TALK_MODES.includes(merged.mode)) throw new Error('跨会话模式必须是 off / private-sees-groups / all');
  const messages = Number(merged.messages);
  if (!Number.isInteger(messages) || messages < 1 || messages > 8) throw new Error('跨会话条数必须在 1—8 之间');
  const chars = Number(merged.chars);
  if (!Number.isInteger(chars) || chars < 30 || chars > 200) throw new Error('跨会话每条字符必须在 30—200 之间');
  if (!merged.perChat || typeof merged.perChat !== 'object' || Array.isArray(merged.perChat)) throw new Error('跨会话单聊覆盖必须是对象');
  for (const [chatId, item] of Object.entries(merged.perChat)) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error(`跨会话单聊覆盖无效：${chatId}`);
    for (const key of Object.keys(item)) {
      if (!CROSS_TALK_KEYS.includes(key)) throw new Error(`跨会话单聊覆盖不接受 ${key}`);
    }
    if (item.mode !== undefined && !CROSS_TALK_MODES.includes(item.mode)) throw new Error(`跨会话单聊模式无效：${chatId}`);
  }
  return { ...merged, messages, chars };
}

function rejectUnknownKeys(section, raw, allowed, label) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`${label}必须是对象`);
  for (const key of Object.keys(raw)) {
    if (!allowed.includes(key)) throw new Error(`${section} 不接受 ${key}`);
  }
}

export function applyCapabilityConfig(config, values) {
  if (!values || typeof values !== 'object' || Array.isArray(values)) throw new Error('配置内容无效');
  const allowedTop = [
    'mediaEnabled', 'discovery', 'vision', 'groupChat', 'groupObserver', 'crossTalk', 'memorySharing', 'sessionRotation',
    'toolPrune', 'memoryGrowthEnabled', 'memoryGrowthToolsEnabled', 'privateChat', 'groupPolicy', 'localFilter', 'closure', 'webSearch', 'biliBridge', 'proactive', 'lowPower', 'localLlm',
    ...EPISODE_KEYS, ...GROUP_MEMORY_KEYS,
  ];
  for (const key of Object.keys(values)) {
    if (!allowedTop.includes(key)) throw new Error(`不接受修改 ${key}`);
  }
  if (values.memoryGrowthEnabled !== undefined && typeof values.memoryGrowthEnabled !== 'boolean') throw new Error('成长记事开关必须是布尔值');
  if (values.memoryGrowthToolsEnabled !== undefined && typeof values.memoryGrowthToolsEnabled !== 'boolean') throw new Error('实时成长工具开关必须是布尔值');
  if (values.memoryAutoEpisode !== undefined && typeof values.memoryAutoEpisode !== 'boolean') throw new Error('自动经历开关必须是布尔值');
  if (values.memoryEpisodeIdleMinutes !== undefined) {
    const minutes = Number(values.memoryEpisodeIdleMinutes);
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 60) throw new Error('自动经历空闲分钟必须在 1—60 之间');
  }
  if (values.memoryGroupEnabled !== undefined && typeof values.memoryGroupEnabled !== 'boolean') throw new Error('群记忆开关必须是布尔值');
  if (values.memoryGroupAutoEpisode !== undefined && typeof values.memoryGroupAutoEpisode !== 'boolean') throw new Error('群自动经历开关必须是布尔值');
  if (values.memoryGroupContextTurns !== undefined) {
    const turns = Number(values.memoryGroupContextTurns);
    if (!Number.isInteger(turns) || turns < 0 || turns > 30) throw new Error('群上下文条数必须在 0—30 之间');
  }
  if (values.memoryGroupContextChars !== undefined) {
    const chars = Number(values.memoryGroupContextChars);
    if (!Number.isInteger(chars) || chars < 200 || chars > 2000) throw new Error('群上下文字符预算必须在 200—2000 之间');
  }
  if (values.memoryGroupRecallCharacters !== undefined) {
    const chars = Number(values.memoryGroupRecallCharacters);
    if (!Number.isInteger(chars) || chars < 0 || chars > 1200) throw new Error('群回忆字符预算必须在 0—1200 之间');
  }
  if (values.groupContextBudgetChars !== undefined) {
    const chars = Number(values.groupContextBudgetChars);
    if (!Number.isInteger(chars) || chars < 200 || chars > 2000) throw new Error('群上下文总预算必须在 200—2000 之间');
  }
  if (values.memoryGroupMentionedContextTurns !== undefined) {
    const turns = Number(values.memoryGroupMentionedContextTurns);
    if (!Number.isInteger(turns) || turns < 0 || turns > 30) throw new Error('被@时群聊条数必须在 0—30 之间');
  }
  if (values.memoryGroupActiveContextTurns !== undefined) {
    const turns = Number(values.memoryGroupActiveContextTurns);
    if (!Number.isInteger(turns) || turns < 0 || turns > 30) throw new Error('主动接话群聊条数必须在 0—30 之间');
  }
  if (values.memoryGroupMentionedRecallCharacters !== undefined) {
    const chars = Number(values.memoryGroupMentionedRecallCharacters);
    if (!Number.isInteger(chars) || chars < 0 || chars > 1200) throw new Error('被@时回忆字符预算必须在 0—1200 之间');
  }
  if (values.memoryGroupDedupeContext !== undefined && typeof values.memoryGroupDedupeContext !== 'boolean') throw new Error('群上下文去重开关必须是布尔值');

  const vision = { ...(config.vision ?? {}) };
  if (values.vision !== undefined) {
    if (!values.vision || typeof values.vision !== 'object' || Array.isArray(values.vision)) throw new Error('视觉配置无效');
    for (const [key, value] of Object.entries(values.vision)) {
      if (!VISION_KEYS.includes(key)) throw new Error(`视觉配置不接受 ${key}`);
      vision[key] = value;
    }
  }

  let groupChat = config.groupChat;
  if (values.groupChat !== undefined) {
    if (!values.groupChat || typeof values.groupChat !== 'object' || Array.isArray(values.groupChat)) throw new Error('群聊配置无效');
    for (const key of Object.keys(values.groupChat)) {
      if (!GROUP_CHAT_KEYS.includes(key)) throw new Error(`群聊配置不接受 ${key}`);
    }
    const current = normalizeGroupChat(config.groupChat);
    const submitted = values.groupChat.wakeJudge;
    // Keep nested defaults and bounds (including maxAutonomousAgeSec) in normalizeGroupChat.
    if (submitted !== undefined && (!submitted || typeof submitted !== 'object' || Array.isArray(submitted))) {
      throw new Error('groupChat.wakeJudge 必须是对象');
    }
    groupChat = normalizeGroupChat({
      ...current,
      ...values.groupChat,
      ...(submitted !== undefined ? { wakeJudge: { ...current.wakeJudge, ...submitted } } : {}),
    });
  }

  let crossTalk = config.crossTalk;
  if (values.crossTalk !== undefined) {
    if (!values.crossTalk || typeof values.crossTalk !== 'object' || Array.isArray(values.crossTalk)) throw new Error('跨会话配置无效');
    crossTalk = normalizeCrossTalk({ ...normalizeCrossTalk(config.crossTalk ?? {}), ...values.crossTalk });
  }

  let memorySharing = config.memorySharing;
  if (values.memorySharing !== undefined) {
    if (!values.memorySharing || typeof values.memorySharing !== 'object' || Array.isArray(values.memorySharing)) throw new Error('memorySharing 必须是对象');
    memorySharing = normalizeMemorySharing({ ...normalizeMemorySharing(config.memorySharing ?? {}), ...values.memorySharing });
  }

  if (values.sessionRotation !== undefined) {
    if (!values.sessionRotation || typeof values.sessionRotation !== 'object' || Array.isArray(values.sessionRotation)) throw new Error('会话轮转配置无效');
    for (const key of Object.keys(values.sessionRotation)) {
      if (!SESSION_ROTATION_KEYS.includes(key)) throw new Error(`会话轮转配置不接受 ${key}`);
    }
  }

  if (values.toolPrune !== undefined) {
    if (!values.toolPrune || typeof values.toolPrune !== 'object' || Array.isArray(values.toolPrune)) throw new Error('工具裁剪配置无效');
    for (const key of Object.keys(values.toolPrune)) {
      if (!TOOL_PRUNE_KEYS.includes(key)) throw new Error(`工具裁剪配置不接受 ${key}`);
    }
  }

  if (values.privateChat !== undefined) rejectUnknownKeys('privateChat', values.privateChat, PRIVATE_CHAT_KEYS, 'privateChat ');
  if (values.groupPolicy !== undefined) rejectUnknownKeys('groupPolicy', values.groupPolicy, GROUP_POLICY_KEYS, 'groupPolicy ');
  if (values.localFilter !== undefined) rejectUnknownKeys('localFilter', values.localFilter, LOCAL_FILTER_KEYS, 'localFilter ');
  if (values.closure !== undefined) rejectUnknownKeys('closure', values.closure, CLOSURE_KEYS, 'closure ');
  for (const [section, defaults] of [['webSearch', DEFAULT_WEB_SEARCH], ['biliBridge', DEFAULT_BILI_BRIDGE], ['proactive', DEFAULT_PROACTIVE]]) {
    if (values[section] !== undefined) rejectUnknownKeys(section, values[section], Object.keys(defaults), `${section} `);
  }

  const next = {
    ...config,
    vision,
    groupChat,
    crossTalk,
    ...(memorySharing !== undefined ? { memorySharing } : {}),
    ...(values.mediaEnabled !== undefined ? { mediaEnabled: values.mediaEnabled } : {}),
    ...(values.discovery !== undefined ? { discovery: values.discovery } : {}),
    ...(values.sessionRotation !== undefined
      ? { sessionRotation: normalizeSessionRotation({ ...(config.sessionRotation ?? {}), ...values.sessionRotation }) }
      : {}),
    ...(values.toolPrune !== undefined ? { toolPrune: { ...(config.toolPrune ?? {}), ...values.toolPrune } } : {}),
    ...(values.webSearch !== undefined ? { webSearch: normalizeWebSearchConfig({ ...config.webSearch, ...values.webSearch }) } : {}),
    ...(values.biliBridge !== undefined ? { biliBridge: normalizeBiliBridgeConfig({ ...config.biliBridge, ...values.biliBridge }) } : {}),
    ...(values.proactive !== undefined ? { proactive: normalizeProactiveConfig({ ...config.proactive, ...values.proactive }) } : {}),
    ...(values.lowPower !== undefined ? { lowPower: normalizeLowPowerConfig({ ...(config.lowPower ?? {}), ...values.lowPower }) } : {}),
    ...(values.localLlm !== undefined ? { localLlm: normalizeLocalLlmConfig({ ...(config.localLlm ?? {}), ...values.localLlm }) } : {}),
    ...(values.privateChat !== undefined
      ? { privateChat: normalizePrivateChatConfig({ ...(config.privateChat ?? {}), ...values.privateChat }) }
      : {}),
    ...(values.groupPolicy !== undefined
      ? { groupPolicy: normalizeGroupPolicy({ ...(config.groupPolicy ?? {}), ...values.groupPolicy }) }
      : {}),
    ...(values.localFilter !== undefined
      ? { localFilter: normalizeLocalFilter({ ...(config.localFilter ?? {}), ...values.localFilter }) }
      : {}),
    ...(values.closure !== undefined
      ? { closure: normalizeClosureConfig({ ...(config.closure ?? {}), ...values.closure }) }
      : {}),
    ...(values.groupObserver !== undefined
      ? { groupObserver: normalizeGroupObserver({ ...(config.groupObserver ?? {}), ...values.groupObserver }) }
      : {}),
    ...(values.memoryAutoEpisode !== undefined ? { memoryAutoEpisode: values.memoryAutoEpisode } : {}),
    ...(values.memoryEpisodeIdleMinutes !== undefined ? { memoryEpisodeIdleMinutes: values.memoryEpisodeIdleMinutes } : {}),
    ...(values.memoryGrowthEnabled !== undefined ? { memoryGrowthEnabled: values.memoryGrowthEnabled } : {}),
    ...(values.memoryGrowthToolsEnabled !== undefined ? { memoryGrowthToolsEnabled: values.memoryGrowthToolsEnabled } : {}),
    ...Object.fromEntries(GROUP_MEMORY_KEYS.filter(key => values[key] !== undefined).map(key => [key, values[key]])),
  };

  return validateBridgeConfig(next);
}

export function validateBridgeConfig(config) {
  for (const [key, min] of [['inboundCoalesceMs', 0], ['inboundCoalesceMaxWaitMs', 1]]) {
    if (config[key] !== undefined && (!Number.isInteger(config[key]) || config[key] < min || config[key] > 2_147_483_647)) {
      throw new Error(`${key} 必须是 ${min}—2147483647 之间的整数毫秒值`);
    }
  }
  if (config.memoryEnabled !== undefined && typeof config.memoryEnabled !== 'boolean') throw new Error('memoryEnabled 必须是布尔值');
  if (config.memoryAutoEpisode !== undefined && typeof config.memoryAutoEpisode !== 'boolean') throw new Error('memoryAutoEpisode 必须是布尔值');
  if (config.memoryGrowthEnabled !== undefined && typeof config.memoryGrowthEnabled !== 'boolean') throw new Error('memoryGrowthEnabled 必须是布尔值');
  if (config.memoryGrowthToolsEnabled !== undefined && typeof config.memoryGrowthToolsEnabled !== 'boolean') throw new Error('memoryGrowthToolsEnabled 必须是布尔值');
  if (config.memoryEpisodeIdleMinutes !== undefined && (!Number.isInteger(config.memoryEpisodeIdleMinutes) || config.memoryEpisodeIdleMinutes < 1 || config.memoryEpisodeIdleMinutes > 60)) {
    throw new Error('memoryEpisodeIdleMinutes 必须在 1—60 之间');
  }
  if (config.memoryGroupEnabled !== undefined && typeof config.memoryGroupEnabled !== 'boolean') throw new Error('memoryGroupEnabled 必须是布尔值');
  if (config.memoryGroupAutoEpisode !== undefined && typeof config.memoryGroupAutoEpisode !== 'boolean') throw new Error('memoryGroupAutoEpisode 必须是布尔值');

  for (const [key, min, max] of [
    ['memoryGroupContextTurns', 0, 30],
    ['memoryGroupContextChars', 200, 2000],
    ['memoryGroupRecallCharacters', 0, 1200],
    ['groupContextBudgetChars', 200, 2000],
    ['memoryGroupMentionedContextTurns', 0, 30],
    ['memoryGroupActiveContextTurns', 0, 30],
    ['memoryGroupMentionedRecallCharacters', 0, 1200],
  ]) {
    if (config[key] !== undefined && (!Number.isInteger(config[key]) || config[key] < min || config[key] > max)) {
      throw new Error(`${key} 必须在 ${min}—${max} 之间`);
    }
  }

  if (config.memoryGroupDedupeContext !== undefined && typeof config.memoryGroupDedupeContext !== 'boolean') throw new Error('memoryGroupDedupeContext 必须是布尔值');
  if (config.paused !== undefined && typeof config.paused !== 'boolean') throw new Error('paused 必须是布尔值');
  if (config.mediaEnabled !== undefined && typeof config.mediaEnabled !== 'boolean') throw new Error('mediaEnabled 必须是布尔值');
  if (config.discovery !== undefined && typeof config.discovery !== 'boolean') throw new Error('discovery 必须是布尔值');
  if (config.vision?.apiKeyFile !== undefined && (typeof config.vision.apiKeyFile !== 'string' || !config.vision.apiKeyFile)) {
    throw new Error('vision.apiKeyFile 必须是非空字符串');
  }

  validateVisionConfig(config.vision);
  if (config.groupChat !== undefined) normalizeGroupChat(config.groupChat);
  if (config.sessionRotation !== undefined) normalizeSessionRotation(config.sessionRotation);
  if (config.crossTalk !== undefined) normalizeCrossTalk(config.crossTalk);
  if (config.memorySharing !== undefined) normalizeMemorySharing(config.memorySharing);
  if (config.privateChat !== undefined) normalizePrivateChatConfig(config.privateChat);
  if (config.webSearch !== undefined) normalizeWebSearchConfig(config.webSearch);
  const biliBridge = config.biliBridge === undefined ? undefined : normalizeBiliBridgeConfig(config.biliBridge);
  if (config.proactive !== undefined) normalizeProactiveConfig(config.proactive);
  if (config.lowPower !== undefined) normalizeLowPowerConfig(config.lowPower);
  if (config.localLlm !== undefined) normalizeLocalLlmConfig(config.localLlm);
  if (config.groupPolicy !== undefined) normalizeGroupPolicy(config.groupPolicy);
  if (config.localFilter !== undefined) normalizeLocalFilter(config.localFilter);
  if (config.closure !== undefined) normalizeClosureConfig(config.closure);
  if (config.groupObserver !== undefined) normalizeGroupObserver(config.groupObserver);

  if (config.toolPrune !== undefined) {
    if (!config.toolPrune || typeof config.toolPrune !== 'object' || Array.isArray(config.toolPrune)) throw new Error('toolPrune 必须是对象');
    for (const key of Object.keys(config.toolPrune)) {
      if (!TOOL_PRUNE_KEYS.includes(key)) throw new Error(`工具裁剪配置不接受 ${key}`);
    }
    if (config.toolPrune.enabled !== undefined && typeof config.toolPrune.enabled !== 'boolean') throw new Error('toolPrune.enabled 必须是布尔值');
  }

  if (config.version !== 1 || config.mode !== 'test-private') throw new Error('需要明确的微信测试配置');
  if (config.memoryBackend !== undefined && !['legacy', 'surfcore', 'native'].includes(config.memoryBackend)) throw new Error('未知羽羽记忆服务');
  if (!Array.isArray(config.peers) || config.peers.length > 20) throw new Error('私聊配置必须是 0—20 条');
  for (const key of ['accountId', 'generation', 'pythonPath', 'dbRoot', 'accountDirectory', 'keysFile']) {
    if (typeof config[key] !== 'string' || !config[key]) throw new Error('缺少 transport 配置：' + key);
  }

  const peerIds = new Set();
  for (const peer of config.peers) {
    if (peer.chatType !== 'private' || !peer.chatId || !peer.displayName || !peer.alias || !['background-only', 'foreground-allowed'].includes(peer.focusPolicy)) {
      throw new Error('私聊绑定配置无效');
    }
    if (peerIds.has(peer.chatId)) throw new Error('私聊 ID 重复');
    peerIds.add(peer.chatId);
  }

  if (config.testGroup !== undefined) {
    const g = config.testGroup;
    if (
      !g || g.chatType !== 'group' || !/^\d+@chatroom$/u.test(g.chatId) ||
      typeof g.displayName !== 'string' || !g.displayName.trim() ||
      !peerIds.has(g.triggerSenderId) || g.focusPolicy !== 'background-only' ||
      !/^羽羽群聊联调[0-9]{4,8}$/u.test(g.triggerText) ||
      typeof g.operatorAnchor !== 'string' || !/^羽羽群聊验收，这是一条测试消息（[a-f0-9]{8}）。$/u.test(g.operatorAnchor)
    ) {
      throw new Error('测试群必须具有稳定群 ID、明确发送人和现场校验标记');
    }
  }

  if (config.groups !== undefined) {
    if (!Array.isArray(config.groups) || config.groups.length > 100) throw new Error('常规群配置必须是 0—100 个群');
    const seen = new Set();
    for (const g of config.groups) {
      if (!g || g.chatType !== 'group' || !/^\d+@chatroom$/u.test(g.chatId) || typeof g.displayName !== 'string' || !g.displayName.trim() ||
        g.focusPolicy !== 'background-only' || g.groupMode !== 'regular') {
        throw new Error('常规群必须具有稳定群 ID、名称、后台焦点策略与 regular 模式');
      }
      if (g.members !== undefined) {
        if (!g.members || typeof g.members !== 'object' || Array.isArray(g.members)) throw new Error('群成员显示名必须是对象');
        const entries = Object.entries(g.members);
        if (entries.length > 200) throw new Error('群成员显示名最多 200 个');
        for (const [memberId, name] of entries) {
          if (!memberId.trim() || typeof name !== 'string' || !name.trim() || name.length > 40) throw new Error('群成员显示名无效');
        }
      }
      if (peerIds.has(g.chatId) || g.chatId === config.testGroup?.chatId || seen.has(g.chatId)) {
        throw new Error('常规群 ID 重复或与私聊/测试群冲突');
      }
      seen.add(g.chatId);
    }
  }

  if (config.approvedReplayEventIds?.some(id => typeof id !== 'string' || !/^wxdb:[a-f0-9]{64}$/u.test(id))) {
    throw new Error('回放仅接受明确的数据库事件 ID');
  }
  return biliBridge === undefined ? config : { ...config, biliBridge };
}

export { normalizeGroupChat, normalizeGroupObserver, normalizeSessionRotation, normalizeGroupPolicy, normalizeLocalFilter, normalizeClosureConfig, normalizeMemorySharing, DEFAULT_MEMORY_SHARING, DEFAULT_LOW_POWER, normalizeLowPowerConfig, DEFAULT_LOCAL_LLM, normalizeLocalLlmConfig };

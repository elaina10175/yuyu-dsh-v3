// S3：常规群「接不接这句话」的闸门。
//
// 来源：v2 `packages/yuyu/decide.js` 的 computeTrigger 移植。只保留 v3 真实拿得到的信息：
// 数据库里的 mentionedSelf / senderId / 正文。v2 里依赖 store 的环节（管理员命令、静默期命令解析、
// @ 目标跟踪、拍一拍）在 v3 还没有对应数据源，不假装实现。
//
// 口径（HANDOFF §12.5，用户拍板）：一上来直接真发，不做影子期；概率插话第一版就开（0=关）；
// 互动窗口默认 3 分钟；配额 每分钟 3 / 十分钟 8 / 每小时 40（0=不限）；「在跟别人聊」不接。
//
// 状态是内存态；但配额会由 TextDispatcher 从账本里的 confirmed 记录回填，
// 所以重启后最近一小时的已发送量仍然准确。互动窗口仍只代表本次运行期。

import { classifyGroupTier, normalizeGroupPolicy, shouldSuppressTriggerForTier } from './group-policy.js';
import { evaluateLocalFilter, normalizeLocalFilter } from './wake-filter.js';
import { isWakeJudgeErrorReason } from './wake-judge.js';

const escape = s => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// dev.79：两段式闸门。第一段还是原来的规则（便宜、确定），
// 只在规则判成「不是在跟她说话」时才问一句模型——抄鲸鲸 judgeWakeByModel 的做法。
export const DEFAULT_WAKE_JUDGE = Object.freeze({
  mode: 'rules', // rules = 只有规则；rules+model = 规则粗筛后再问模型
  provider: '',
  maxAutonomousAgeSec: 45,
  minChars: 4,
  maxChars: 80,
  minIntervalSec: 120,
  maxPerHourPerChat: 6,
  timeoutMs: 8000,
  burstSettleSec: 4,
  burstTriggerCount: 5,
  model: 'qwen3.8-flash',
  baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
});

export const DEFAULT_GROUP_CHAT = Object.freeze({
  continuous: false,
  enabled: false,
  engagedMinutes: 3,
  freeChatChance: 0,
  cooldownSec: 0,
  maxRepliesPerMinute: 3,
  maxRepliesPerTenMinutes: 8,
  maxRepliesPerHour: 40,
  quiet: false,
  silentMinutes: 10,
  masterAlwaysReply: true,
  requireAt: true,
  questionMarkGuard: true,
  coldReplyPer10Min: 1,
  engagedQuota: true,
  globalRepliesPerMinute: 30,
  maxBubbles: 1,
  lifeState: false,
  moodEnabled: true,
  wakeJudge: DEFAULT_WAKE_JUDGE,
});

const WAKE_JUDGE_MODES = new Set(['rules', 'rules+model']);
const WAKE_JUDGE_RULES = {
  maxAutonomousAgeSec: {min: 0, max: 600, integer: true},
  minChars: {min: 1, max: 50, integer: true},
  maxChars: {min: 2, max: 300, integer: true},
  minIntervalSec: {min: 0, max: 3600, integer: true},
  maxPerHourPerChat: {min: 0, max: 100, integer: true},
  timeoutMs: {min: 1000, max: 30000, integer: true},
  burstSettleSec: {min: 1, max: 30, integer: true},
  burstTriggerCount: {min: 2, max: 15, integer: true},
};

const NUMBER_RULES = {
  engagedMinutes: {min: 1, max: 120, integer: true},
  freeChatChance: {min: 0, max: 1, integer: false},
  cooldownSec: {min: 0, max: 3600, integer: true},
  maxRepliesPerMinute: {min: 0, max: 100, integer: true},
  maxRepliesPerTenMinutes: {min: 0, max: 1000, integer: true},
  maxRepliesPerHour: {min: 0, max: 5000, integer: true},
  silentMinutes: {min: 0, max: 120, integer: true},
  coldReplyPer10Min: {min: 0, max: 100, integer: true},
  globalRepliesPerMinute: {min: 0, max: 1000, integer: true},
  maxBubbles: {min: 1, max: 3, integer: true},
};

const BOOLEAN_KEYS = new Set(['continuous','enabled', 'quiet', 'masterAlwaysReply', 'requireAt', 'questionMarkGuard', 'engagedQuota', 'lifeState', 'moodEnabled']);

const NAME_MAX_CHARS = 60;
const FOLLOWUP_WINDOW_MS = 3 * 60_000;
const RING_SIZE = 40;
const SERIOUS_COOLDOWN_MS = 180_000;

export function detectSeriousContext(text) {
  const said = String(text ?? '');
  const explicit = /(?:不是|别|不要|请勿)(?:再|在)?开玩笑/u.test(said);
  const distress = /紧急求助|求助[^。！？\n]{0,16}(?:遇险|被困|失联|报警|急救|受伤|家暴|自残|自杀|撑不住|不知道该怎么办)/u;
  if (explicit || /住院|去世|抢救|急诊|出事/u.test(said) || distress.test(said)) return true;
  if (/狗头/u.test(said)) return false;
  if (/出大事/u.test(said)) return true;
  if (/哈哈|笑死|开玩笑/u.test(said)) return false;
  return /说正事|聊正事|认真说|别玩梗|严肃点|去世|住院|分手了|失恋了|被辞退|吵架了|崩溃了|很难过|帮我想想怎么办/u.test(said);
}

/** 两段式闸门里的模型段：只接受显式给出的键，越界直接报错。 */
export function normalizeWakeJudge(input) {
  if (input === undefined || input === null) return {...DEFAULT_WAKE_JUDGE};
  if (typeof input !== 'object' || Array.isArray(input)) throw new Error('groupChat.wakeJudge 必须是对象');
  const next = {...DEFAULT_WAKE_JUDGE};
  for (const [key, value] of Object.entries(input)) {
    if (key === 'mode') {
      if (!WAKE_JUDGE_MODES.has(value)) throw new Error('groupChat.wakeJudge.mode 只能是 rules 或 rules+model');
      next.mode = value;
      continue;
    }
    if (key === 'provider') {
      if (typeof value !== 'string' || value.length > 120) throw new Error('groupChat.wakeJudge.provider 必须是字符串');
      next.provider = value.trim();
      continue;
    }
    if (key === 'model' || key === 'baseUrl') {
      if (typeof value !== 'string' || !value.trim() || value.length > 300) throw new Error(`groupChat.wakeJudge.${key} 必须是非空字符串`);
      next[key] = value.trim();
      continue;
    }
    const rule = WAKE_JUDGE_RULES[key];
    if (!rule) throw new Error(`groupChat.wakeJudge 不接受 ${key}`);
    if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`groupChat.wakeJudge.${key} 必须是数字`);
    if (value < rule.min || value > rule.max) throw new Error(`groupChat.wakeJudge.${key} 超出 ${rule.min}—${rule.max}`);
    if (rule.integer && !Number.isInteger(value)) throw new Error(`groupChat.wakeJudge.${key} 必须是整数`);
    next[key] = value;
  }
  return next;
}

/** 只接受显式给出的键；越界或类型不对直接拒绝，不静默夹取。 */
export function normalizeGroupChat(input) {
  if (input === undefined || input === null) return {...DEFAULT_GROUP_CHAT, wakeJudge: {...DEFAULT_WAKE_JUDGE}};
  if (typeof input !== 'object' || Array.isArray(input)) throw new Error('groupChat 必须是对象');
  const next = {...DEFAULT_GROUP_CHAT, wakeJudge: {...DEFAULT_WAKE_JUDGE}};
  for (const [key, value] of Object.entries(input)) {
    if (key === 'wakeJudge') {
      next.wakeJudge = normalizeWakeJudge(value);
      continue;
    }
    if (BOOLEAN_KEYS.has(key)) {
      if (typeof value !== 'boolean') throw new Error(`groupChat.${key} 必须是布尔值`);
      next[key] = value;
      continue;
    }
    const rule = NUMBER_RULES[key];
    if (!rule) throw new Error(`groupChat 不接受 ${key}`);
    if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`groupChat.${key} 必须是数字`);
    if (value < rule.min || value > rule.max) throw new Error(`groupChat.${key} 超出 ${rule.min}—${rule.max}`);
    if (rule.integer && !Number.isInteger(value)) throw new Error(`groupChat.${key} 必须是整数`);
    next[key] = value;
  }
  return next;
}

/**
 * @param {object} options
 * @param {object} [options.settings] 已规范化的 groupChat 配置
 * @param {string[]} [options.personaNames] 她的名字与别名（用于「这句话在说她」的判断）
 * @param {(eventId:string)=>({wake:boolean,reason?:string,pending?:boolean}|undefined)} [options.wakeVerdict]
 *   两段式闸门的模型段结果查询：由宿主异步问完模型后写进缓存，闸门只查不算。
 * @param {() => number} [options.now]
 * @param {() => number} [options.random]
 */
export function createGroupGate({
  settings,
  groupPolicy = null,
  localFilter = null,
  closureCheck = null,
  telemetry = null,
  personaNames = ['羽羽'],
  wakeVerdict,
  now = Date.now,
  random = Math.random,
} = {}) {
  const config = normalizeGroupChat(settings);
  const policyCfg = groupPolicy ? normalizeGroupPolicy(groupPolicy) : null;
  const filterCfg = localFilter ? normalizeLocalFilter(localFilter) : null;
  const aliases = new Set(personaNames.map(name => String(name ?? '').trim()).filter(name => name.length >= 2));
  aliases.add('羽羽');
  const namePattern = new RegExp([...aliases].map(escape).join('|'));
  const states = new Map();
  // 全局配额只在同一次宿主运行里累计；重启后靠账本 confirmed 回填每群配额，全局窗口从头算。
  const globalReplyTimes = [];
  let inFlightCounts = new Map();
  let globalInFlightCount = 0;

  const stateFor = chatId => {
    let st = states.get(chatId);
    if (!st) {
      st = {seq: 0, ring: [], lastReplyAt: 0, replyTimes: [], engagedUntil: 0, engagedBy: '', lastReason: 'none', fedSeq: 0, countedTurns: new Map(), noted: new Map(),
        recentEvents: new Map(), activitySeq: 0,
        silentUntil: 0, seriousUntil: 0, seriousSeen: new Set(), coldTimes: [], pendingCold: false, askTimes: [], topicWakeTimes: [], lastAskAt: 0, asked: new Set(), softTimes: [], tier: 'small', tierSource: 'default'};
      states.set(chatId, st);
    }
    return st;
  };

  // Roll back only a tentative engagement. Judge budgets and confirmed turns are independent.
  const saveWake = (st, eventId) => {
    if (st.tentative?.eventId === eventId) return;
    const { engagedUntil, engagedBy, pendingCold } = st;
    st.tentative = eventId ? { eventId, engagedUntil, engagedBy, pendingCold } : null;
  };

  const noteSerious = (st, text, eventId, nowMs) => {
    if (st.seriousSeen.has(eventId) || !detectSeriousContext(text)) return;
    st.seriousUntil = Math.max(st.seriousUntil, nowMs + SERIOUS_COOLDOWN_MS);
    if (eventId != null) {
      st.seriousSeen.add(eventId);
      if (st.seriousSeen.size > 500) st.seriousSeen.delete(st.seriousSeen.values().next().value);
    }
  };

  const countSince = (st, nowMs, ms) => st.replyTimes.reduce((n, t) => (t > nowMs - ms ? n + 1 : n), 0);
  const coldSince = (st, nowMs) => st.coldTimes.reduce((n, t) => (t > nowMs - 600_000 ? n + 1 : n), 0);
  const globalSince = nowMs => globalReplyTimes.reduce((n, t) => (t > nowMs - 60_000 ? n + 1 : n), globalInFlightCount);

  const quotaReason = (chatId, st, nowMs) => {
    const active = inFlightCounts.get(chatId) ?? 0;
    if (config.maxRepliesPerMinute > 0 && countSince(st, nowMs, 60_000) + active >= config.maxRepliesPerMinute) return 'quota-minute';
    if (config.maxRepliesPerTenMinutes > 0 && countSince(st, nowMs, 600_000) + active >= config.maxRepliesPerTenMinutes) return 'quota-ten-minutes';
    if (config.maxRepliesPerHour > 0 && countSince(st, nowMs, 3_600_000) + active >= config.maxRepliesPerHour) return 'quota-hour';
    return null;
  };

  const engagedMs = () => Math.max(1, config.engagedMinutes) * 60_000;

  // 「在跟别人聊」分两种，处理方式不一样（dev.79）：
  // ① 点名了别的群成员 —— 硬拦，谁也不用问；
  // ② 只是提到第三人（他/她/楼上/那谁）—— 只当线索交给模型，不能让一条「她刚才不是这么说的」
  //    把整段对话判死。这正是 v3 群聊死板的根因之一。
  const namesSomeoneElse = (st, senderId, text, extraNames = []) => {
    const said = String(text ?? '');
    if (said === '') return false;
    const names = new Set([
      ...st.ring.map(entry => entry.name),
      ...(Array.isArray(extraNames) ? extraNames : []),
    ].filter(Boolean));
    names.delete(String(senderId ?? ''));
    for (const name of names) {
      if (name.length >= 2 && !aliases.has(name) && said.includes(name)) return true;
    }
    return false;
  };
  // 第三人称线索：不直接拒绝，只标出来给模型段参考。
  const mentionsThirdParty = text => {
    const said = String(text ?? '');
    if (said === '') return false;
    return /(?<!其)他|她|楼上|楼下|那谁|某人|刚才那个/u.test(said) && !/你|你们/u.test(said);
  };

  const ACTIVITY_WINDOW_MS = 600_000;
  const RECENT_ACTIVITY_CAP = 5000;

  const pruneRecentEvents = (st, nowMs) => {
    for (const [k, ts] of st.recentEvents) {
      if (nowMs - ts > ACTIVITY_WINDOW_MS) st.recentEvents.delete(k);
    }
    return st.recentEvents.size;
  };

  const recordActivity = (st, eventId, sentAtMs, nowMs) => {
    const ts = Number.isFinite(sentAtMs) ? sentAtMs : nowMs;
    if (nowMs - ts > ACTIVITY_WINDOW_MS) return;
    pruneRecentEvents(st, nowMs);
    const key = eventId !== null && eventId !== undefined ? `id:${eventId}` : `anon:${++st.activitySeq}`;
    if (st.recentEvents.has(key)) return;
    st.recentEvents.set(key, ts);
    if (st.recentEvents.size > RECENT_ACTIVITY_CAP) {
      st.recentEvents.delete(st.recentEvents.keys().next().value);
    }
  };

  const tierOf = (st, chatId, memberCount, nowMs) => {
    const recentCount10Min = pruneRecentEvents(st, nowMs);
    const tierInfo = policyCfg
      ? classifyGroupTier({chatId, memberCount, recentCount10Min, policy: policyCfg})
      : {tier: 'small', source: 'default', large: false};
    return {tierInfo, recentCount10Min};
  };

  const evaluateSoft = (st, tierInfo, event, triggerKind, nowMs) => {
    if (!filterCfg) return {allow: true, wouldDrop: false, dryRun: false, reason: 'pass'};
    st.softTimes = st.softTimes.filter(ts => nowMs - ts < 60_000);
    const lastSoftAt = st.softTimes.length ? st.softTimes[st.softTimes.length - 1] : 0;
    const verdict = evaluateLocalFilter({
      event: {chatType: 'group', ...event},
      triggerKind,
      recentSoftCount: st.softTimes.length,
      lastSoftAt,
      now: nowMs,
      config: filterCfg,
    });
    if (verdict.wouldDrop) {
      telemetry?.record({
        type: 'filter',
        chatType: 'group',
        trigger: triggerKind,
        tier: tierInfo.tier,
        outcome: verdict.allow ? 'would-drop' : 'dropped',
        code: 'local-filter:' + verdict.reason,
        dryRun: verdict.dryRun,
      });
    } else {
      telemetry?.record({type: 'filter', chatType: 'group', trigger: triggerKind, tier: tierInfo.tier, outcome: 'pass', dryRun: verdict.dryRun});
    }
    return verdict;
  };

  return {
    seriousContext(chatId, nowMs = now()) {
      return (states.get(chatId)?.seriousUntil ?? 0) > nowMs;
    },
    noteSeriousContext(chatId, text, eventId = null) {
      if (detectSeriousContext(text)) noteSerious(stateFor(chatId), text, eventId, now());
    },
    settings() {
      return {...config};
    },
    namesSomeoneElse(chatId, senderId, text, extraNames = []) {
      return namesSomeoneElse(stateFor(chatId), senderId, text, extraNames);
    },
    mentionsThirdParty(text) {
      return mentionsThirdParty(text);
    },
    shouldSuppressFreeChat(chatId, {memberCount = 0, nowMs = now()} = {}) {
      const st = stateFor(chatId);
      const {tierInfo} = tierOf(st, chatId, memberCount, nowMs);
      st.tier = tierInfo.tier;
      st.tierSource = tierInfo.source;
      return shouldSuppressTriggerForTier('free-chat', tierInfo.tier);
    },
    evaluateSoftFilter(chatId, event = {}, triggerKind = 'free-chat', {nowMs = now(), memberCount = 0} = {}) {
      const st = stateFor(chatId);
      const {tierInfo} = tierOf(st, chatId, memberCount, nowMs);
      st.tier = tierInfo.tier;
      st.tierSource = tierInfo.source;
      return evaluateSoft(st, tierInfo, event, triggerKind, nowMs);
    },
    canRunTopicJudge(chatId, {memberCount = 0, nowMs = now()} = {}) {
      if (!config.enabled) return {allow: false, reason: 'disabled'};
      if (config.quiet) return {allow: false, reason: 'quiet'};
      if (config.wakeJudge?.mode !== 'rules+model') return {allow: false, reason: 'not-rules-model'};
      const st = stateFor(chatId);
      if (st.seriousUntil > nowMs) return {allow: false, reason: 'serious-cooldown'};
      if (st.silentUntil > nowMs) return {allow: false, reason: 'silence'};
      if (typeof closureCheck === 'function' && closureCheck(chatId, nowMs)?.active) {
        return {allow: false, reason: 'closure-cooldown'};
      }
      if (st.engagedUntil > nowMs) return {allow: false, reason: 'engaged-active'};
      if (st.lastReplyAt > 0 && nowMs - st.lastReplyAt < Math.max(0, config.cooldownSec) * 1000) {
        return {allow: false, reason: 'cooldown'};
      }
      const quota = quotaReason(chatId, st, nowMs);
      if (quota !== null) return {allow: false, reason: quota};
      if (config.globalRepliesPerMinute > 0 && globalSince(nowMs) >= config.globalRepliesPerMinute) {
        return {allow: false, reason: 'quota-global'};
      }
      if (config.coldReplyPer10Min > 0 && coldSince(st, nowMs) >= config.coldReplyPer10Min) {
        return {allow: false, reason: 'cold-limit'};
      }
      const {tierInfo} = tierOf(st, chatId, memberCount, nowMs);
      st.tier = tierInfo.tier;
      st.tierSource = tierInfo.source;
      const judge = config.wakeJudge;
      st.askTimes = st.askTimes.filter(item => nowMs - item.at < 3_600_000);
      st.topicWakeTimes = st.topicWakeTimes.filter(ts => nowMs - ts < 3_600_000);
      if (judge.minIntervalSec > 0 && st.lastAskAt > 0 && nowMs - st.lastAskAt < judge.minIntervalSec * 1000) {
        return {allow: false, reason: 'model-wake-throttled'};
      }
      if (judge.maxPerHourPerChat > 0) {
        if (st.topicWakeTimes.length >= judge.maxPerHourPerChat) {
          return {allow: false, reason: 'model-wake-throttled'};
        }
        const rawCap = Math.max(judge.maxPerHourPerChat * 3, 60);
        if (st.askTimes.length >= rawCap) {
          return {allow: false, reason: 'model-wake-throttled'};
        }
      }
      return {allow: true, reason: 'ready', tier: tierInfo.tier};
    },
    noteTopicJudgeCall(chatId, eventId = null, nowMs = now()) {
      const st = stateFor(chatId);
      st.askTimes = st.askTimes.filter(item => nowMs - item.at < 3_600_000);
      st.askTimes.push({eventId: eventId ?? `topic:${nowMs}`, at: nowMs});
      if (st.askTimes.length > 400) st.askTimes.shift();
      st.lastAskAt = nowMs;
      return st;
    },
    undoTopicWake(chatId, eventId) {
      const st = states.get(chatId);
      if (!eventId || st?.tentative?.eventId !== eventId) return false;
      const { engagedUntil, engagedBy, pendingCold } = st.tentative;
      Object.assign(st, { engagedUntil, engagedBy, pendingCold, tentative: null });
      return true;
    },
    noteTopicWake(chatId, {eventId = null, senderId = '', reason = 'model-wake', nowMs = now()} = {}) {
      const st = stateFor(chatId);
      saveWake(st, eventId);
      st.engagedUntil = Math.max(st.engagedUntil, nowMs + engagedMs());
      st.engagedBy = String(senderId ?? '');
      st.pendingCold = true;
      st.softTimes = st.softTimes.filter(ts => nowMs - ts < 60_000);
      st.softTimes.push(nowMs);
      st.topicWakeTimes = st.topicWakeTimes.filter(ts => nowMs - ts < 3_600_000);
      st.topicWakeTimes.push(nowMs);
      st.lastReason = String(reason || 'model-wake');
      return st;
    },
    /**
     * 记录群内 10 分钟活跃消息（包含早筛/抽样跳过但仍属于活跃度的消息），用于小群/大群升降档判断。
     */
    noteActivity(chatId, {eventId = null, sentAt = null, text = ''} = {}) {
      const st = stateFor(chatId);
      const nowMs = now();
      noteSerious(st, text, eventId, nowMs);
      recordActivity(st, eventId, sentAt ?? nowMs, nowMs);
      return pruneRecentEvents(st, nowMs);
    },
    /**
     * 记一条进群消息（不管接不接），返回它的序号，用于「刚才群里在聊」。
     * 幂等：同 eventId 重复调用（dispatcher 每 500ms 一轮 tick，未落定的行会被反复处理）只记一次，
     * 第二次起直接返回原序号，不再往观察环里重复 push。
     */
    noteIncoming(chatId, {eventId = null, senderId = '', senderName = '', text = '', sentAt = null} = {}) {
      const st = stateFor(chatId);
      const nowMs = now();
      const ts = sentAt ?? nowMs;
      noteSerious(st, text, eventId, nowMs);
      if (eventId !== null && eventId !== undefined) {
        recordActivity(st, eventId, ts, nowMs);
        const seen = st.noted.get(eventId);
        if (seen !== undefined) return seen;
      }
      st.seq += 1;
      recordActivity(st, eventId ?? `seq:${st.seq}`, ts, nowMs);
      st.ring.push({seq: st.seq, name: String(senderName ?? ''), senderId: String(senderId ?? ''), text: String(text ?? '').slice(0, 300), ts});
      if (st.ring.length > RING_SIZE) st.ring.shift();
      if (eventId !== null && eventId !== undefined) {
        st.noted.set(eventId, st.seq);
        if (st.noted.size > 500) st.noted.delete(st.noted.keys().next().value);
      }
      return st.seq;
    },
    /**
     * 她真的发了这一轮：更新最后回复时间、配额时间戳、互动窗口。
     * turnKey 用来防止「同一轮被重复记账」把配额吃掉。
     */
    noteReply(chatId, {senderId = '', turnKey = null} = {}) {
      const st = stateFor(chatId);
      const nowMs = now();
      if (turnKey !== null) {
        if (st.countedTurns.has(turnKey)) return st;
        st.countedTurns.set(turnKey, nowMs);
      }
      st.tentative = null;
      st.lastReplyAt = nowMs;
      st.replyTimes.push(nowMs);
      st.replyTimes = st.replyTimes.filter(t => nowMs - t < 3_600_000);
      st.engagedUntil = Math.max(st.engagedUntil, nowMs + engagedMs());
      st.engagedBy = String(senderId ?? '');
      return st;
    },
    syncInFlight(counts) {
      inFlightCounts = new Map(counts);
      globalInFlightCount = [...inFlightCounts.values()].reduce((total, count) => total + count, 0);
      const cutoff = now() - 3_600_000;
      for (const st of states.values()) {
        for (const [turnKey, at] of st.countedTurns) if (at <= cutoff) st.countedTurns.delete(turnKey);
      }
    },
    /**
     * 她确认发出这一轮之后才记送达。和 noteReply 的区别：
     * 这里的时间取真实送达时间（executed_at），不是「生成完成」的时间；
     * 重启后可以用账本里的 confirmed 记录回填，所以配额跨重启仍然准确。
     * turnKey 仍用来防止同一轮被重复记账。
     */
    noteConfirmedReply(chatId,{turnKey=null,at=null}={}) {
      const st=stateFor(chatId);
      const atMs=at==null?now():Number(at);
      const nowMs=now();
      if(!Number.isFinite(atMs)||atMs<=nowMs-3_600_000)return st;
      if(turnKey!==null){
        if(st.countedTurns.has(turnKey))return st;
        st.countedTurns.set(turnKey,atMs);
      }
      st.tentative = null;
      st.replyTimes.push(atMs);
      st.replyTimes=st.replyTimes.filter(t=>now()-t<3_600_000);
      st.lastReplyAt=Math.max(st.lastReplyAt,atMs);
      if(now()-atMs<engagedMs())st.engagedUntil=Math.max(st.engagedUntil,atMs+engagedMs());
      globalReplyTimes.push(atMs);
      while(globalReplyTimes.length&&globalReplyTimes[0]<nowMs-3_600_000)globalReplyTimes.shift();
      if(st.pendingCold){st.coldTimes.push(atMs);st.pendingCold=false;st.coldTimes=st.coldTimes.filter(t=>nowMs-t<600_000);}
      return st;
    },
    /**
     * @returns {{wake:boolean, reason:string, seriousContext:boolean, ask?:boolean}}
     * reason 取值：disabled / mentioned / quiet / engaged / followup / talking-to-others /
     *   quota-* / not-addressed / free-chat / model-wake*（dev.79 两段式）
     *
     * 两段式（wakeJudge.mode==='rules+model'）时，规则判成「不是在跟她说话」不直接落静默，
     * 而是返回 ask=true：宿主拿这条去异步问模型，问完把结果写进 wakeVerdict 缓存，
     * 下一轮 tick 再进来查表。**decide 本身绝不发网络请求**——tick 是 500ms 串行路径，
     * 同步等 8 秒会把她主人的私聊一起堵住。
     */
    decide(chatId, {eventId = null, senderId = '', text = '', mentionedSelf = false, senderIsMaster = false, patKind = null, directed = false, sampled = false, memberCount = 0, deferModelWake = false} = {}) {
      const st = stateFor(chatId);
      const nowMs = now();
      const said = String(text ?? '');
      noteSerious(st, said, eventId, nowMs);
      const seriousContext = nowMs < st.seriousUntil;
      const finish = value => {
        st.lastReason = value.reason;
        return {...value, seriousContext};
      };
      const engage = (autonomous = false) => {
        if (autonomous) saveWake(st, eventId);
        else st.tentative = null;
        st.engagedUntil = nowMs + engagedMs();
        st.engagedBy = String(senderId ?? '');
      };
      if (!config.enabled) return finish({wake: mentionedSelf === true, reason: mentionedSelf === true ? 'mentioned' : 'disabled'});
      // 被明确要求闭嘴：先落静默，再决定回不回。静默只压闲聊，之后的 @ 照回。
      const askedToStop = /(别说了|闭嘴|安静点?|别吵|不要说话|少说两句)/u.test(said);
      if (askedToStop && config.silentMinutes > 0 && (mentionedSelf === true || senderIsMaster || namePattern.test(said))) {
        st.silentUntil = Math.max(st.silentUntil, nowMs + config.silentMinutes * 60_000);
        return finish({wake: false, reason: 'silence'});
      }
      // 被真实 @ 一定要回：这条不受配额与静默限制，否则她会在被点名时装死。
      if (mentionedSelf === true) {
        if(!config.continuous)engage();
        return finish({wake: true, reason: 'mentioned'});
      }
      // 拍一拍（call/play）与「来给大家说句话」：transport 给了明确字段才认，不做猜词。
      if (patKind === 'call' || patKind === 'play') {
        if (!config.continuous) engage();
        return finish({wake: true, reason: 'pat'});
      }
      if (directed === true) {
        engage();
        return finish({wake: true, reason: 'directed'});
      }
      // 主人绕过一切闲聊闸门；但配额和静默不拦他。
      if (!sampled && config.masterAlwaysReply && senderIsMaster === true) {
        engage();
        return finish({wake: true, reason: 'master'});
      }
      if (config.quiet) return finish({wake: false, reason: 'quiet'});
      if (st.silentUntil > nowMs) return finish({wake: false, reason: 'silence'});
      if (typeof closureCheck === 'function' && closureCheck(chatId, nowMs)?.active) {
        return finish({wake: false, reason: 'closure-cooldown'});
      }

      const recentCount10Min = pruneRecentEvents(st, nowMs);
      const tierInfo = policyCfg
        ? classifyGroupTier({chatId, memberCount, recentCount10Min, policy: policyCfg})
        : {tier: 'small', source: 'default', large: false};
      st.tier = tierInfo.tier;
      st.tierSource = tierInfo.source;
      st.softTimes = st.softTimes.filter(ts => nowMs - ts < 60_000);
      const recordSoftWake = () => {
        st.softTimes.push(nowMs);
      };

      const applySoftFilter = triggerKind => {
        if (!filterCfg) return null;
        const lastSoftAt = st.softTimes.length ? st.softTimes[st.softTimes.length - 1] : 0;
        const verdict = evaluateLocalFilter({
          event: {chatType: 'group', text: said, mentionedSelf, directed, patKind},
          triggerKind,
          recentSoftCount: st.softTimes.length,
          lastSoftAt,
          now: nowMs,
          config: filterCfg,
        });
        if (verdict.wouldDrop) {
          telemetry?.record({
            type: 'filter',
            chatType: 'group',
            trigger: triggerKind,
            tier: tierInfo.tier,
            outcome: verdict.allow ? 'would-drop' : 'dropped',
            code: 'local-filter:' + verdict.reason,
            dryRun: verdict.dryRun,
          });
          if (!verdict.allow) return finish({wake: false, reason: 'local-filter:' + verdict.reason});
        } else {
          telemetry?.record({type: 'filter', chatType: 'group', trigger: triggerKind, tier: tierInfo.tier, outcome: 'pass', dryRun: verdict.dryRun});
        }
        return null;
      };

      const sameAsEngaged = st.engagedUntil > nowMs && (config.continuous || String(senderId ?? '') === st.engagedBy);
      const justSpoke = st.lastReplyAt > 0 && nowMs - st.lastReplyAt < FOLLOWUP_WINDOW_MS;
      const spokeWithin90s = st.lastReplyAt > 0 && nowMs - st.lastReplyAt < 90_000;
      // 单发一个问号：不接，除非正在跟她聊，或她 90 秒内刚说完。
      if (config.questionMarkGuard && /^[?？]$/u.test(said.trim()) && !sameAsEngaged && !spokeWithin90s) {
        return finish({wake: false, reason: 'question-mark'});
      }

      const quota = quotaReason(chatId, st, nowMs);
      // engagedQuota=true 时续聊也要过配额；被 @ 与主人已在上面放行。
      if (quota !== null && (seriousContext || sampled || !sameAsEngaged || config.engagedQuota)) return finish({wake: false, reason: quota});
      if (config.globalRepliesPerMinute > 0 && globalSince(nowMs) >= config.globalRepliesPerMinute) {
        return finish({wake: false, reason: 'quota-global'});
      }
      if (seriousContext) {
        if (!sampled && !config.requireAt && namePattern.test(said)) {
          if (config.coldReplyPer10Min > 0 && coldSince(st, nowMs) >= config.coldReplyPer10Min) {
            return finish({wake: false, reason: 'cold-limit'});
          }
          const blocked = applySoftFilter('named');
          if (blocked) return blocked;
          recordSoftWake();
          engage();
          st.pendingCold = true;
          return finish({wake: true, reason: 'named'});
        }
        return finish({wake: false, reason: 'serious-cooldown'});
      }
      if (sampled) {
        if (namesSomeoneElse(st, senderId, said) || mentionsThirdParty(said)) return finish({wake:false,reason:'talking-to-others'});
        if (st.lastReplyAt > 0 && nowMs-st.lastReplyAt < config.cooldownSec*1000) return finish({wake:false,reason:'cooldown'});
        if (config.coldReplyPer10Min > 0 && coldSince(st, nowMs) >= config.coldReplyPer10Min) return finish({wake:false,reason:'cold-limit'});
        if (shouldSuppressTriggerForTier('free-chat', tierInfo.tier)) return finish({wake:false,reason:'large-group-quiet'});
        const blocked = applySoftFilter('free-chat');
        if (blocked) return blocked;
        recordSoftWake();
        engage(true);
        st.pendingCold = true;
        return finish({wake:true,reason:'free-chat'});
      }

      if (sameAsEngaged) {
        if(config.continuous&&namesSomeoneElse(st,senderId,said))return finish({wake:false,reason:'talking-to-others'});
        const blocked = applySoftFilter('engaged');
        if (blocked) return blocked;
        recordSoftWake();
        if(!config.continuous)engage();
        return finish({wake: true, reason: 'engaged'});
      }
      // requireAt=false：叫名字也算叫她（不必 @）。
      if (!config.requireAt && namePattern.test(said)) {
        engage();
        st.pendingCold = true;
        return finish({wake: true, reason: 'named'});
      }
      // 她刚说完、有人提到她的名字、且这句话不长 → 跟一句（v2 的 followup）。
      if (justSpoke && namePattern.test(said) && said.length <= NAME_MAX_CHARS) {
        if (config.coldReplyPer10Min > 0 && coldSince(st, nowMs) >= config.coldReplyPer10Min) return finish({wake: false, reason: 'cold-limit'});
        const blocked = applySoftFilter('followup');
        if (blocked) return blocked;
        recordSoftWake();
        st.pendingCold = true;
        return finish({wake: true, reason: 'followup'});
      }
      // 点名了别的群成员：硬拦，这条确实是给别人的（两种模式下都保留，用户明确定过这条）。
      if (namesSomeoneElse(st, senderId, said)) return finish({wake: false, reason: 'talking-to-others'});
      const twoStage = config.wakeJudge?.mode === 'rules+model';
      // 老口径（rules）：提到第三人一律不接。行为与 dev.79 完全一致。
      if (!twoStage && mentionsThirdParty(said)) return finish({wake: false, reason: 'talking-to-others'});
      if (deferModelWake && config.continuous && twoStage) {
        return finish({wake: false, reason: 'deferred-to-topic-judge'});
      }

      const tooSoon = st.lastReplyAt > 0 && nowMs - st.lastReplyAt < Math.max(0, config.cooldownSec) * 1000;
      const tryFreeChat = ({blockThirdParty = false} = {}) => {
        if (!(config.freeChatChance > 0) || tooSoon) return null;
        if (blockThirdParty && mentionsThirdParty(said)) return null;
        if (random() >= config.freeChatChance) return null;
        if (config.coldReplyPer10Min > 0 && coldSince(st, nowMs) >= config.coldReplyPer10Min) return finish({wake: false, reason: 'cold-limit'});
        if (shouldSuppressTriggerForTier('free-chat', tierInfo.tier)) return finish({wake: false, reason: 'large-group-quiet'});
        const blocked = applySoftFilter('free-chat');
        if (blocked) return blocked;
        recordSoftWake();
        engage(true);
        st.pendingCold = true;
        return finish({wake: true, reason: 'free-chat'});
      };
      if (!twoStage) {
        const free = tryFreeChat();
        if (free) return free;
        return finish({wake: false, reason: 'not-addressed'});
      }

      const judge = config.wakeJudge;

      // —— 第二段：问模型。这里只查缓存与限频，不发请求 ——
      const key = eventId ?? null;
      if (key) {
        const verdict = typeof wakeVerdict === 'function' ? wakeVerdict(key) : undefined;
        if (verdict && verdict.pending !== true) {
          if (verdict.wake === true) {
            engage(true);
            st.pendingCold = true;
            return finish({wake: true, reason: verdict.reason || 'model-wake'});
          }
          const refuseReason = verdict.reason || 'model-wake-refused';
          if (isWakeJudgeErrorReason(refuseReason)) {
            const fallback = tryFreeChat({blockThirdParty: true});
            if (fallback) return fallback;
          }
          return finish({wake: false, reason: refuseReason});
        }
        // 已经问过但还没回来：等下一轮；超过两倍超时还没结果就当不接，别把消息永久卡在 received。
        const askedAt = st.askTimes.find(item => item.eventId === key);
        if (askedAt) {
          const stale = nowMs - askedAt.at > Math.max(2000, judge.timeoutMs) * 2;
          if (!stale) return finish({wake: false, reason: 'model-wake-pending'});
          const fallback = tryFreeChat({blockThirdParty: true});
          if (fallback) return fallback;
          return finish({wake: false, reason: 'model-wake-timeout'});
        }
      }
      // 太短/太长的纯报备式发言不值得烧一次模型调用（鲸鲸也这么筛）。
      const length = said.replace(/\s+/gu, '').length;
      if (length < judge.minChars) return finish({wake: false, reason: 'too-short'});
      if (length > judge.maxChars) return finish({wake: false, reason: 'too-long'});
      // 限频：同一个群既不能问太勤，也不能一小时问太多（鲸鲸的 minIntervalSec / maxPerHourPerChat）。
      st.askTimes = st.askTimes.filter(item => nowMs - item.at < 3_600_000);
      if (judge.minIntervalSec > 0 && st.lastAskAt > 0 && nowMs - st.lastAskAt < judge.minIntervalSec * 1000) {
        if (mentionsThirdParty(said)) return finish({wake: false, reason: 'talking-to-others'});
        return finish({wake: false, reason: 'model-wake-throttled'});
      }
      if (judge.maxPerHourPerChat > 0 && st.askTimes.length >= judge.maxPerHourPerChat) {
        if (mentionsThirdParty(said)) return finish({wake: false, reason: 'talking-to-others'});
        return finish({wake: false, reason: 'model-wake-throttled'});
      }
      if (key) {
        st.askTimes.push({eventId: key, at: nowMs});
        if (st.askTimes.length > 200) st.askTimes.shift();
        st.lastAskAt = nowMs;
      }
      return finish({wake: false, reason: 'model-wake-pending', ask: true});
    },
    /** 给宿主拼模型请求用的「最近几条」：不含当前这条自己。 */
    recentFor(chatId, beforeSeq = null, limit = 6) {
      const st = stateFor(chatId);
      return st.ring
        .filter(entry => beforeSeq == null || entry.seq < beforeSeq)
        .slice(-Math.max(1, limit))
        .map(entry => ({name: entry.name, text: entry.text}));
    },
    /** 上一次的唤醒理由（给会话描述用：被点名叫醒和主动接一句，说法不一样）。 */
    lastWake(chatId) {
      const st = stateFor(chatId);
      return st.lastReason;
    },
    /**
     * 她上次被叫醒之后、这次之前群里还聊了什么（最多 8 条），别让她一觉醒来一无所知。
     * beforeSeq 是当前这条消息的序号，自己不算「刚才」。
     */
    missedContext(chatId, beforeSeq = null) {
      const st = stateFor(chatId);
      const missing = st.ring.filter(entry => entry.seq > st.fedSeq && (beforeSeq == null || entry.seq < beforeSeq)).slice(-8);
      if (missing.length === 0) return '';
      return '【刚才群里在聊】（你没接话的几条）\n' + missing
        .map(entry => `${entry.name ? entry.name + '：' : ''}${entry.text}`)
        .join('\n');
    },
    /** 这些「刚才」已经喂给她了，别在下一轮重复喂。 */
    markFed(chatId, seq) {
      const st = stateFor(chatId);
      if (Number.isFinite(seq)) st.fedSeq = Math.max(st.fedSeq, seq);
    },
    stats() {
      const perChat = {};
      for (const [chatId, st] of states) {
        const nowMs = now();
        perChat[chatId] = {
          lastReason: st.lastReason,
          repliesLastHour: countSince(st, nowMs, 3_600_000),
          engaged: st.engagedUntil > nowMs,
          silent: st.silentUntil > nowMs,
          coldRepliesLast10Min: coldSince(st, nowMs),
          recentCount10Min: pruneRecentEvents(st, nowMs),
          buffered: st.ring.length,
          tier: st.tier,
          tierSource: st.tierSource,
        };
      }
      return {settings: this.settings(), perChat};
    },
  };
}

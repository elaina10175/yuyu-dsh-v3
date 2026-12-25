// 连续群聊智能旁听器：话题级小模型判别（burst judge）+ 后台廉价滚动话题梗概卡（fail-closed）。
import { createHash } from 'node:crypto';
import { isProxyToolNudge, sanitizeReplyText } from '../text/reply-text.js';
import { extractGroupMemories } from '../memory/group-extractor.js';
import { requestChange } from './conversation-closure.js';
import { DEFAULT_WAKE_JUDGE } from './group-gate.js';
import { stripThinkingAndFences, isWakeJudgeErrorReason } from './wake-judge.js';

const JUDGE_CIRCUIT_THRESHOLD = 3;
const JUDGE_CIRCUIT_COOLDOWN_MS = 5 * 60_000;

export const DEFAULT_GROUP_OBSERVER = Object.freeze({
  summaryEnabled: false,
  provider: '',
  model: 'auto',
  summaryMinMessages: 35,
  summaryIdleSec: 300,
  summaryMinIntervalSec: 600,
  summaryMaxChars: 160,
  snapshotUnreadTurns: 12,
  retroactiveVision: true,
  topicGapMinutes: 30,
  memoryExtractEnabled: false,
  memoryExtractMinMessages: 20,
  memoryExtractIdleSec: 300,
  memoryExtractMinIntervalSec: 600,
  memoryExtractMaxDailyCalls: 30,
});

const NUMBER_RULES = {
  summaryMinMessages: { min: 6, max: 60 },
  summaryIdleSec: { min: 30, max: 1800 },
  summaryMinIntervalSec: { min: 30, max: 1800 },
  summaryMaxChars: { min: 120, max: 500 },
  snapshotUnreadTurns: { min: 8, max: 30 },
  topicGapMinutes: { min: 5, max: 360 },
  memoryExtractMinMessages: { min: 8, max: 80 },
  memoryExtractIdleSec: { min: 60, max: 3600 },
  memoryExtractMinIntervalSec: { min: 120, max: 7200 },
  memoryExtractMaxDailyCalls: { min: 1, max: 200 },
};

const BOOLEAN_KEYS = new Set(['summaryEnabled', 'retroactiveVision', 'memoryExtractEnabled']);
const SUMMARY_TTL_MS = 6 * 3_600_000;
const MAX_SUMMARY_SOURCES = 24;
const bjDayKey = ms => new Date(Number(ms) + 8 * 3_600_000).toISOString().slice(0, 10);

export function normalizeGroupObserver(raw = {}) {
  if (raw === undefined || raw === null) return { ...DEFAULT_GROUP_OBSERVER };
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error('groupObserver 必须是对象');
  const next = { ...DEFAULT_GROUP_OBSERVER };
  for (const [key, value] of Object.entries(raw)) {
    if (BOOLEAN_KEYS.has(key)) {
      if (typeof value !== 'boolean') throw new Error(`groupObserver.${key} 必须是布尔值`);
      next[key] = value;
      continue;
    }
    if (key === 'provider') {
      if (typeof value !== 'string' || value.length > 120) throw new Error('groupObserver.provider 必须是字符串');
      next.provider = value.trim();
      continue;
    }
    if (key === 'model') {
      if (typeof value !== 'string' || !value.trim() || value.length > 300) throw new Error('groupObserver.model 必须是非空字符串');
      next.model = value.trim();
      continue;
    }
    const rule = NUMBER_RULES[key];
    if (!rule) throw new Error(`groupObserver 不接受 ${key}`);
    if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isInteger(value)) {
      throw new Error(`groupObserver.${key} 必须是整数`);
    }
    if (value < rule.min || value > rule.max) {
      throw new Error(`groupObserver.${key} 超出 ${rule.min}—${rule.max}`);
    }
    next[key] = value;
  }
  return next;
}

const bindingHash = (accountId, generation, chatType, chatId) =>
  createHash('sha256').update(JSON.stringify([accountId, generation, chatType, chatId])).digest('hex');

function fmtTimeHm(ms) {
  if (!Number.isFinite(ms)) return '';
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(ms);
}

function fmtTimeHms(ms) {
  if (!Number.isFinite(ms)) return '';
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(ms);
}

const clipLine = (value, max) => {
  const clean = String(value ?? '').replace(/\s+/gu, ' ').trim();
  return clean.length > max ? clean.slice(0, Math.max(1, max - 1)) + '…' : clean;
};

const SUMMARY_SYSTEM = maxChars => `你在为一个微信群聊助手后台整理「近期群聊话题梗概」，供她稍后被叫醒时快速看懂前因后果。
要求：
1. 只输出 ${maxChars} 字以内的纯文本总结（不超过 4 个短句或要点），不输出思考过程、不加 Markdown 标题或引号包裹。
2. 概括清楚大家刚刚在聊的 1-2 个主线话题、核心笑点/结论、以及有没有提到助手「羽羽」或与她有关的铺垫。
3. 只依据提供的新增聊天记录与已有旧梗概，不编造人名和细节，不保留多余寒暄。`;

export class GroupObserver {
  constructor({
    ledger,
    boundary,
    registry,
    accountId,
    generation,
    maxAgeMs = 180_000,
    config,
    groupGate,
    groupAdmission,
    wakeJudge = null,
    telemetry = null,
    summarizeRunner = null,
    extractRunner = null,
    growth = null,
    groupLexicon = null,
    memoryStore = null,
    memoryGroupEnabled = false,
    resolveMemberName = null,
    isMasterSender = () => false,
    isGroupQuiet = () => false,
    hasActiveClosure = () => false,
    onWake = null,
    now = Date.now,
    random = Math.random,
    signal = null,
  }) {
    this.ledger = ledger;
    this.boundary = boundary;
    this.registry = registry;
    this.accountId = accountId;
    this.generation = generation;
    this.maxAgeMs = maxAgeMs;
    this.config = normalizeGroupObserver(config);
    this.groupGate = groupGate;
    this.groupAdmission = groupAdmission;
    this.wakeJudge = wakeJudge;
    this.telemetry = telemetry;
    this.summarizeRunner = summarizeRunner;
    this.extractRunner = extractRunner ?? summarizeRunner;
    this.growth = growth;
    this.groupLexicon = groupLexicon;
    this.memoryStore = memoryStore;
    this.memoryGroupEnabled = memoryGroupEnabled === true;
    this.resolveMemberName = resolveMemberName;
    this.isMasterSender = isMasterSender;
    this.isGroupQuiet = isGroupQuiet;
    this.hasActiveClosure = hasActiveClosure;
    this.onWake = onWake;
    this.now = now;
    this.random = typeof random === 'function' ? random : Math.random;
    this.signal = signal;

    this.judgeCursors = new Map();
    this.judgeFailureStreak = 0;
    this.judgeCircuitOpenUntil = 0;
    this._running = null;
    this.metrics = {
      summariesBuilt: 0,
      summaryFailures: 0,
      judgeWakes: 0,
      judgeChecks: 0,
      judgeFallbackWakes: 0,
      judgeCircuitSkips: 0,
      judgeCircuitOpenUntil: 0,
      lastSummaryAt: null,
      lastSummaryError: null,
      lastSummaryRoute: null,
      lastJudgeAt: null,
      extractRuns: 0,
      extractFailures: 0,
      extractPeopleWritten: 0,
      extractEpisodesWritten: 0,
      lastExtractAt: null,
      lastExtractError: null,
      lastExtractRoute: null,
    };

    ledger.db.exec(`CREATE TABLE IF NOT EXISTS wechat_group_topic_summaries (
      binding_key TEXT PRIMARY KEY,
      chat_id TEXT NOT NULL,
      summary TEXT NOT NULL DEFAULT '',
      source_ids TEXT NOT NULL DEFAULT '[]',
      upto_sent_at INTEGER NOT NULL DEFAULT 0,
      upto_event_id TEXT NOT NULL DEFAULT '',
      message_count INTEGER NOT NULL DEFAULT 0,
      policy_revision TEXT NOT NULL DEFAULT '',
      updated_at INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS wechat_group_memory_cursors (
      binding_key TEXT PRIMARY KEY,
      chat_id TEXT NOT NULL,
      upto_sent_at INTEGER NOT NULL DEFAULT 0,
      upto_event_id TEXT NOT NULL DEFAULT '',
      last_run_at INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS wechat_group_memory_jobs (
      binding_key TEXT PRIMARY KEY,
      chat_id TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'idle',
      attempts INTEGER NOT NULL DEFAULT 0,
      next_retry_at INTEGER NOT NULL DEFAULT 0,
      last_error TEXT,
      updated_at INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS wechat_group_memory_daily (
      day TEXT PRIMARY KEY,
      calls INTEGER NOT NULL DEFAULT 0
    );`);
  }

  #bindingKey(chatId) {
    return bindingHash(this.accountId, this.generation, 'group', chatId);
  }

  clearSummary(chatIdOrBindingKey, isBindingKey = false) {
    const bk = isBindingKey ? String(chatIdOrBindingKey) : this.#bindingKey(chatIdOrBindingKey);
    this.ledger.db.prepare('DELETE FROM wechat_group_topic_summaries WHERE binding_key=?').run(bk);
  }

  clearAllSummaries() {
    this.ledger.db.prepare('DELETE FROM wechat_group_topic_summaries').run();
  }

  #speakerName(peer, senderId) {
    if (typeof this.resolveMemberName === 'function') {
      const resolved = this.resolveMemberName(peer, senderId);
      if (resolved) return resolved;
    }
    const fromMembers = peer?.members?.[senderId];
    if (typeof fromMembers === 'string' && fromMembers.trim()) return fromMembers.trim();
    return senderId ? `群友#${String(senderId).slice(-5)}` : '群友';
  }

  #hasActiveReply(chatId, nowMs) {
    return Boolean(this.ledger.db.prepare(`
      SELECT 1 FROM outbox o JOIN inbox i USING(event_id)
      WHERE o.account_id=? AND o.chat_id=? AND json_extract(i.payload,'$.generation')=?
        AND o.status IN ('pending','leased','executing') AND o.expires_at>?
      UNION ALL
      SELECT 1 FROM group_capture_grants g JOIN inbox i USING(event_id) JOIN event_work w USING(event_id)
      WHERE g.chat_id=? AND json_extract(i.payload,'$.accountId')=? AND json_extract(i.payload,'$.generation')=?
        AND i.state='processing' AND w.expires_at>?
      LIMIT 1
    `).get(this.accountId, chatId, this.generation, nowMs, chatId, this.accountId, this.generation, nowMs));
  }

  #hasPendingGrant(chatId, nowMs) {
    return Boolean(this.ledger.db.prepare(`
      SELECT 1 FROM group_capture_grants g LEFT JOIN inbox i USING(event_id)
      WHERE g.chat_id=? AND g.admitted_at>=? AND (i.state IS NULL OR i.state='received')
      LIMIT 1
    `).get(chatId, nowMs - this.maxAgeMs));
  }

  #readChronological(chatId, beforeSentAt, limit = 100, { includeCursor = false, includeSelf = true } = {}) {
    if (!this.boundary?.recentGroupMessages) return [];
    const rows = this.boundary.recentGroupMessages(chatId, beforeSentAt, limit, { includeCursor, includeSelf });
    return [...rows].reverse().filter(row => {
      if (!row?.eventId || !row.senderId) return false;
      if (this.boundary.sourceRevoked?.(row.eventId)) return false;
      return this.boundary.canRead(
        { accountId: this.accountId, generation: this.generation, chatType: 'group', chatId, senderId: row.senderId, eventId: row.eventId },
        { ...row, accountId: this.accountId, generation: this.generation, chatType: 'group', chatId },
      );
    });
  }

  #sliceAfterCursor(rows, cursor) {
    if (!cursor) return rows;
    if (cursor.eventId) {
      const idx = rows.findIndex(r => r.eventId === cursor.eventId);
      if (idx >= 0) return rows.slice(idx + 1);
    }
    return rows.filter(r => r.sentAt > cursor.sentAt);
  }

  topicContext(chatId, { visibleEventIds = new Set(), maxSourcesAllowed = MAX_SUMMARY_SOURCES } = {}) {
    if (!this.boundary) return null;
    const row = this.ledger.db.prepare('SELECT * FROM wechat_group_topic_summaries WHERE binding_key=?').get(this.#bindingKey(chatId));
    if (!row || !row.summary) return null;
    const nowMs = this.now();
    if (row.policy_revision !== this.boundary.revision) {
      this.clearSummary(row.binding_key, true);
      return null;
    }
    if (nowMs - Number(row.updated_at || 0) > SUMMARY_TTL_MS) return null;

    let sourceIds = [];
    try {
      const parsed = JSON.parse(row.source_ids || '[]');
      if (Array.isArray(parsed)) sourceIds = parsed.filter(id => typeof id === 'string' && id.startsWith('wxdb:'));
    } catch {
      sourceIds = [];
    }
    if (!sourceIds.length) {
      this.clearSummary(row.binding_key, true);
      return null;
    }
    if (sourceIds.some(id => this.boundary.sourceRevoked?.(id)) || !this.boundary.sourcesExist?.(sourceIds)) {
      this.clearSummary(row.binding_key, true);
      return null;
    }
    if (sourceIds.every(id => visibleEventIds.has(id))) return null;
    if (sourceIds.length > maxSourcesAllowed) return null;

    const updatedAt = Number(row.updated_at || nowMs);
    const stamp = fmtTimeHm(updatedAt);
    const header = `【群聊话题梗概】（早于现场的近期背景${stamp ? `，更新于 ${stamp}` : ''}，仅供衔接话题）`;
    return {
      header,
      text: `${header}\n${row.summary}`,
      summary: row.summary,
      sourceIds: new Set(sourceIds),
      updatedAt,
      fingerprint: createHash('sha256').update(JSON.stringify([updatedAt, row.summary])).digest('hex'),
    };
  }

  async #measure(key, run, queuedAt) {
    const start = performance.now();
    try {
      return await run();
    } finally {
      try {
        this.telemetry?.recordGroupObserverTiming({
          [key]: performance.now() - start,
          ...(queuedAt === undefined ? {} : { judgeQueueWaitMs: start - queuedAt }),
        });
      } catch {} // Diagnostics must not change the result of a model call.
    }
  }

  async #maybeSummarizeChat(peer, nowMs) {
    if (!this.config.summaryEnabled || typeof this.summarizeRunner !== 'function' || !this.boundary) return;
    if (this.signal?.aborted) return;

    const chatId = peer.chatId;
    const bk = this.#bindingKey(chatId);
    const existing = this.ledger.db.prepare('SELECT * FROM wechat_group_topic_summaries WHERE binding_key=?').get(bk);
    if (nowMs - Number(existing?.updated_at ?? 0) < this.config.summaryMinIntervalSec * 1000) return;

    const readable = this.#readChronological(chatId, nowMs + 1, 100, { includeCursor: false, includeSelf: true });
    if (!readable.length) return;

    const existingRevisionMatches = Boolean(existing?.summary && existing.policy_revision === this.boundary.revision);
    const unsummarized = existingRevisionMatches
      ? this.#sliceAfterCursor(readable, { sentAt: Number(existing.upto_sent_at || 0), eventId: existing.upto_event_id || '' })
      : readable;

    if (!unsummarized.length) return;
    const lastRow = unsummarized[unsummarized.length - 1];
    const idleEnough = unsummarized.length >= Math.min(16, this.config.summaryMinMessages)
      && (nowMs - Number(lastRow.sentAt || 0) >= this.config.summaryIdleSec * 1000);
    if (unsummarized.length < this.config.summaryMinMessages && !idleEnough) return;

    const batch = unsummarized.slice(-MAX_SUMMARY_SOURCES);
    const lines = [];
    for (const row of batch) {
      const clean = String(row.text ?? '').replace(/\s+/gu, ' ').trim();
      if (!clean || isProxyToolNudge(clean)) continue;
      const speaker = row.isSelf ? '羽羽（你）' : this.#speakerName(peer, row.senderId);
      const stamp = fmtTimeHms(row.sentAt);
      lines.push(`${stamp ? `[${stamp}] ` : ''}${speaker}：${clipLine(clean, 160)}`);
    }
    if (!lines.length) return;

    let previousSummary = '';
    if (existingRevisionMatches && nowMs - Number(existing.updated_at || 0) <= SUMMARY_TTL_MS) {
      let prevIds = [];
      try { prevIds = JSON.parse(existing.source_ids || '[]'); } catch {}
      if (Array.isArray(prevIds) && prevIds.length && !prevIds.some(id => this.boundary.sourceRevoked?.(id))) {
        previousSummary = String(existing.summary || '');
      }
    }

    const parts = [];
    if (peer.displayName) parts.push(`【群名】${clipLine(peer.displayName, 40)}`);
    if (previousSummary) parts.push(`【之前的群聊梗概】\n${previousSummary}`);
    parts.push(`【新增群聊记录（${lines.length} 条）】\n${lines.join('\n')}`);

    const gateJudge = this.groupGate.settings().wakeJudge ?? {};
    const inheritJudgeRoute = !this.config.provider && this.config.model === 'auto';
    const provider = inheritJudgeRoute ? (gateJudge.provider ?? '') : this.config.provider;
    const model = inheritJudgeRoute ? (gateJudge.model || 'auto') : this.config.model;
    const revisionAtStart = this.boundary.revision;

    const res = await this.#measure('summarizeMs', () => this.summarizeRunner({
      provider,
      model,
      system: SUMMARY_SYSTEM(this.config.summaryMaxChars),
      userText: parts.join('\n\n'),
      maxTokens: 260,
      temperature: 0.2,
      timeoutMs: 12_000,
      signal: this.signal,
      disableReasoning: true,
    }));
    if (this.signal?.aborted) return;
    if (res?.route) this.metrics.lastSummaryRoute = `${res.route.provider}/${res.route.model}`;
    if (!res?.ok) {
      this.metrics.summaryFailures++;
      this.metrics.lastSummaryError = String(res?.error || 'summary-failed');
      return;
    }

    let text = stripThinkingAndFences(res.text);
    text = sanitizeReplyText(text).replace(/\s+/gu, ' ').trim();
    if (!text) {
      this.metrics.summaryFailures++;
      this.metrics.lastSummaryError = 'empty-summary';
      return;
    }
    if (text.length > this.config.summaryMaxChars) {
      text = text.slice(0, Math.max(1, this.config.summaryMaxChars - 1)) + '…';
    }

    if (this.boundary.revision !== revisionAtStart) return;
    const sourceIds = batch.map(r => r.eventId);
    if (sourceIds.some(id => this.boundary.sourceRevoked?.(id)) || !this.boundary.sourcesExist?.(sourceIds)) return;

    const updatedAt = this.now();
    this.ledger.db.prepare(`
      INSERT INTO wechat_group_topic_summaries(binding_key,chat_id,summary,source_ids,upto_sent_at,upto_event_id,message_count,policy_revision,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?)
      ON CONFLICT(binding_key) DO UPDATE SET
        summary=excluded.summary,
        source_ids=excluded.source_ids,
        upto_sent_at=excluded.upto_sent_at,
        upto_event_id=excluded.upto_event_id,
        message_count=excluded.message_count,
        policy_revision=excluded.policy_revision,
        updated_at=excluded.updated_at
    `).run(
      bk, chatId, text, JSON.stringify(sourceIds),
      Number(lastRow.sentAt || updatedAt), lastRow.eventId, batch.length, revisionAtStart, updatedAt,
    );
    this.metrics.summariesBuilt++;
    this.metrics.lastSummaryAt = updatedAt;
    this.metrics.lastSummaryError = null;
  }

  #tryFreeChatFallback(chatId, burstItems, { memberCount, nowMs }) {
    const chance = Number(this.groupGate.settings().freeChatChance ?? 0);
    if (!(chance > 0)) return null;
    if (this.groupGate.shouldSuppressFreeChat?.(chatId, { memberCount, nowMs })) return null;
    const eligible = burstItems.filter(row => !this.groupGate.mentionsThirdParty?.(row.text));
    if (!eligible.length) return null;
    if (this.random() >= chance) return null;
    return { picked: eligible[eligible.length - 1], wakeReason: 'free-chat' };
  }

  async #maybeJudgeChat(peer, nowMs, queuedAt) {
    const gateSettings = this.groupGate.settings();
    if (!this.wakeJudge || gateSettings.wakeJudge?.mode !== 'rules+model') return;
    if (!gateSettings.continuous || !gateSettings.enabled || gateSettings.quiet) return;
    if (!this.boundary || !this.groupAdmission) return;
    if (this.signal?.aborted) return;

    const chatId = peer.chatId;
    if (this.isGroupQuiet(chatId)) return;
    if (this.hasActiveClosure(chatId, nowMs)) return;
    if (this.#hasActiveReply(chatId, nowMs) || this.#hasPendingGrant(chatId, nowMs)) return;

    const memberCount = peer?.members ? Object.keys(peer.members).length : 0;
    const rows = this.#readChronological(chatId, nowMs + 1, 30, { includeCursor: true, includeSelf: true });
    if (!rows.length) return;

    const cursor = this.judgeCursors.get(chatId) ?? null;
    const afterCursor = this.#sliceAfterCursor(rows, cursor);
    const fresh = afterCursor.filter(row => row.sentAt >= nowMs - this.maxAgeMs && row.sentAt <= nowMs + 30_000);
    if (!fresh.length) {
      const latest = rows[rows.length - 1];
      this.judgeCursors.set(chatId, { sentAt: latest.sentAt, eventId: latest.eventId });
      return;
    }
    for (const row of fresh) {
      if (!row.isSelf && row.sentAt > nowMs - 180_000) this.groupGate.noteSeriousContext(chatId, row.text, row.eventId);
    }
    const tooOld = (row, at) => {
      const settings = this.groupGate.settings();
      const seconds = settings.wakeJudge?.maxAutonomousAgeSec ?? DEFAULT_WAKE_JUDGE.maxAutonomousAgeSec;
      return seconds > 0 && row.sourceCursor && !row.isSelf && !row.mentionedSelf && !row.quoteToSelf &&
        !row.directed && !row.patKind && row.kind !== 'pat' && !(settings.masterAlwaysReply && this.isMasterSender(row.senderId)) &&
        at - row.sentAt > seconds * 1000;
    };
    const canJudge = this.groupGate.canRunTopicJudge(chatId, { memberCount, nowMs });
    if (!canJudge.allow) {
      this.metrics.lastJudgeBlock = canJudge.reason;
      for (const row of fresh) {
        if (!tooOld(row, nowMs)) break;
        this.judgeCursors.set(chatId, { sentAt: row.sentAt, eventId: row.eventId });
      }
      if (canJudge.reason === 'serious-cooldown') {
        const latest = fresh.at(-1);
        this.judgeCursors.set(chatId, { sentAt: latest.sentAt, eventId: latest.eventId });
      }
      return;
    }

    const hasInboxOrGrant = id => Boolean(
      this.ledger.db.prepare('SELECT 1 FROM inbox WHERE event_id=? UNION ALL SELECT 1 FROM group_capture_grants WHERE event_id=? LIMIT 1').get(id, id),
    );

    let resetIdx = -1;
    for (let i = 0; i < fresh.length; i++) {
      const row = fresh[i];
      if (row.isSelf || row.mentionedSelf === true || hasInboxOrGrant(row.eventId)) resetIdx = i;
    }
    if (resetIdx >= 0) {
      const consumed = fresh[resetIdx];
      this.judgeCursors.set(chatId, { sentAt: consumed.sentAt, eventId: consumed.eventId });
    }
    const tail = fresh.slice(resetIdx + 1);
    const burst = tail.filter(row => !tooOld(row, nowMs));
    if (burst.length < tail.length) {
      this.metrics.lastJudgeBlock = 'autonomous-expired-candidate';
      for (const row of tail) {
        if (!tooOld(row, nowMs)) break;
        this.judgeCursors.set(chatId, { sentAt: row.sentAt, eventId: row.eventId });
      }
    }
    if (!burst.length) return;

    const lastMsg = burst[burst.length - 1];
    const settleMs = Math.max(1, gateSettings.wakeJudge.burstSettleSec ?? 4) * 1000;
    const triggerCount = Math.max(2, gateSettings.wakeJudge.burstTriggerCount ?? DEFAULT_WAKE_JUDGE.burstTriggerCount);
    if (nowMs - Number(lastMsg.sentAt || 0) < settleMs && burst.length < triggerCount) return;

    const memberNames = peer?.members ? Object.values(peer.members).filter(n => typeof n === 'string' && n.trim()) : [];
    const minChars = gateSettings.wakeJudge.minChars ?? DEFAULT_WAKE_JUDGE.minChars;
    const candidates = [];
    for (const row of burst) {
      const clean = String(row.text ?? '').replace(/\s+/gu, ' ').trim();
      if (!clean || isProxyToolNudge(clean) || requestChange(row) === 'cancel') continue;
      if ([...clean.replace(/\s+/gu, '')].length < minChars) continue;
      if (this.groupGate.namesSomeoneElse(chatId, row.senderId, clean, memberNames)) continue;
      const soft = this.groupGate.evaluateSoftFilter(chatId, { text: clean, mentionedSelf: false }, 'free-chat', { nowMs, memberCount });
      if (soft.wouldDrop && !soft.allow) continue;
      candidates.push(row);
    }

    this.judgeCursors.set(chatId, { sentAt: lastMsg.sentAt, eventId: lastMsg.eventId });
    if (!candidates.length) return;

    const burstItems = candidates.slice(-8).map(row => ({
      ...row,
      senderName: this.#speakerName(peer, row.senderId),
    }));
    const firstBurstId = burstItems[0].eventId;
    const burstStartIdx = rows.findIndex(r => r.eventId === firstBurstId);
    const recentRows = (burstStartIdx > 0 ? rows.slice(Math.max(0, burstStartIdx - 10), burstStartIdx) : [])
      .map(row => ({
        name: row.isSelf ? '羽羽（你）' : this.#speakerName(peer, row.senderId),
        text: String(row.text ?? ''),
      }));
    const summaryBlock = this.topicContext(chatId);

    let picked = null;
    let wakeReason = 'model-wake';
    if (this.judgeCircuitOpenUntil > nowMs) {
      this.groupGate.noteTopicJudgeCall(chatId, lastMsg.eventId, nowMs);
      this.metrics.judgeCircuitSkips++;
      const fb = this.#tryFreeChatFallback(chatId, burstItems, { memberCount, nowMs: this.now() });
      if (!fb) return;
      ({ picked, wakeReason } = fb);
    } else {
      this.groupGate.noteTopicJudgeCall(chatId, lastMsg.eventId, nowMs);
      this.metrics.judgeChecks++;
      this.metrics.lastJudgeAt = nowMs;

      let verdict;
      try {
        verdict = await this.#measure('judgeMs', () => this.wakeJudge.judgeTopic({
          chatName: peer.displayName ?? '',
          summary: summaryBlock?.summary ?? '',
          recent: recentRows,
          burst: burstItems,
          signal: this.signal,
        }), queuedAt);
      } catch {
        verdict = { wake: false, reason: 'model-wake-failed' };
      }
      if (this.signal?.aborted) return;

      if (verdict?.wake) {
        this.judgeFailureStreak = 0;
        this.judgeCircuitOpenUntil = 0;
        this.metrics.judgeCircuitOpenUntil = 0;
        const pickedIdx = Number.isInteger(verdict.pick) ? verdict.pick - 1 : burstItems.length - 1;
        picked = burstItems[pickedIdx] ?? burstItems[burstItems.length - 1];
        wakeReason = 'model-wake';
      } else if (isWakeJudgeErrorReason(verdict?.reason)) {
        this.judgeFailureStreak++;
        if (this.judgeFailureStreak >= JUDGE_CIRCUIT_THRESHOLD) {
          this.judgeCircuitOpenUntil = this.now() + JUDGE_CIRCUIT_COOLDOWN_MS;
          this.metrics.judgeCircuitOpenUntil = this.judgeCircuitOpenUntil;
        }
        const fb = this.#tryFreeChatFallback(chatId, burstItems, { memberCount, nowMs: this.now() });
        if (!fb) return;
        ({ picked, wakeReason } = fb);
      } else {
        this.judgeFailureStreak = 0;
        this.judgeCircuitOpenUntil = 0;
        this.metrics.judgeCircuitOpenUntil = 0;
        return;
      }
    }

    const admitTime = this.now();
    if (this.groupGate.seriousContext(chatId, admitTime)) return;
    if (tooOld(picked, admitTime)) {
      this.metrics.lastJudgeBlock = 'autonomous-expired-' + wakeReason;
      return;
    }
    if (admitTime - picked.sentAt > this.maxAgeMs) return;
    if (this.isGroupQuiet(chatId) || this.hasActiveClosure(chatId, admitTime)) return;
    if (this.#hasActiveReply(chatId, admitTime) || this.#hasPendingGrant(chatId, admitTime)) return;
    if (this.boundary.sourceRevoked?.(picked.eventId)) return;
    if (!this.boundary.canRead(
      { accountId: this.accountId, generation: this.generation, chatType: 'group', chatId, senderId: picked.senderId, eventId: picked.eventId },
      { ...picked, accountId: this.accountId, generation: this.generation, chatType: 'group', chatId },
    )) return;
    if (!picked.sourceCursor) return;

    const event = {
      version: 1,
      accountId: this.accountId,
      generation: this.generation,
      chatId,
      chatType: 'group',
      sentAt: picked.sentAt,
      sourceCursor: picked.sourceCursor,
      eventId: picked.eventId,
      senderId: picked.senderId,
      kind: 'text',
      text: picked.text,
      mentionedSelf: false,
      ...(picked.directed ? { directed: true } : {}),
      groupTrigger: 'sample',
      ...(picked.isQuote ? {
        isQuote: true,
        ...(picked.quotedSourceId ? { quotedSourceId: picked.quotedSourceId } : {}),
        ...(picked.quotedSenderId ? { quotedSenderId: picked.quotedSenderId } : {}),
        quoteToSelf: picked.quoteToSelf === true,
      } : {}),
    };

    if (!this.groupAdmission.admitObserved(event, wakeReason)) return;
    this.ledger.receive([event], admitTime);
    this.groupGate.noteTopicWake(chatId, {
      eventId: picked.eventId,
      senderId: picked.senderId,
      reason: wakeReason,
      nowMs: admitTime,
    });
    if (wakeReason === 'free-chat') this.metrics.judgeFallbackWakes++;
    else this.metrics.judgeWakes++;
    this.onWake?.();
  }

  async #maybeExtractMemories(peer, nowMs) {
    if (!this.config.memoryExtractEnabled || !this.memoryGroupEnabled || typeof this.extractRunner !== 'function' || !this.boundary?.groupMessagesAfter) {
      return;
    }
    if (!this.growth && !this.memoryStore && !this.groupLexicon) return;
    if (this.signal?.aborted) return;

    const day = bjDayKey(nowMs);
    const dailyRow = this.ledger.db.prepare('SELECT calls FROM wechat_group_memory_daily WHERE day=?').get(day);
    if (Number(dailyRow?.calls ?? 0) >= this.config.memoryExtractMaxDailyCalls) return;

    const chatId = peer.chatId;
    const bk = this.#bindingKey(chatId);
    const job = this.ledger.db.prepare('SELECT * FROM wechat_group_memory_jobs WHERE binding_key=?').get(bk);
    if (job && Number(job.next_retry_at || 0) > nowMs) return;

    const cursor = this.ledger.db.prepare('SELECT * FROM wechat_group_memory_cursors WHERE binding_key=?').get(bk);
    if (!cursor) {
      const latestRows = this.boundary.recentGroupMessages?.(chatId, nowMs + 1, 1, { includeSelf: true }) ?? [];
      const latest = latestRows[0] ?? null;
      this.ledger.db.prepare(`
        INSERT INTO wechat_group_memory_cursors(binding_key,chat_id,upto_sent_at,upto_event_id,last_run_at,updated_at)
        VALUES (?,?,?,?,0,?)
      `).run(bk, chatId, latest ? Number(latest.sentAt || nowMs) : nowMs, latest ? String(latest.eventId || '') : '', nowMs);
      return;
    }

    if (Number(cursor.last_run_at || 0) > 0 && nowMs - Number(cursor.last_run_at) < this.config.memoryExtractMinIntervalSec * 1000) {
      return;
    }

    const revisionAtStart = this.boundary.revision;
    const rawRows = this.boundary.groupMessagesAfter(chatId, {
      afterSentAt: Number(cursor.upto_sent_at || 0),
      afterEventId: String(cursor.upto_event_id || ''),
      limit: Math.max(50, this.config.memoryExtractMinMessages + 16),
      includeSelf: true,
    });
    const readable = rawRows.filter(row => {
      if (!row?.eventId || !row.senderId) return false;
      if (this.boundary.sourceRevoked?.(row.eventId)) return false;
      return this.boundary.canRead(
        { accountId: this.accountId, generation: this.generation, chatType: 'group', chatId, senderId: row.senderId, eventId: row.eventId },
        { ...row, accountId: this.accountId, generation: this.generation, chatType: 'group', chatId },
      );
    });
    if (!readable.length) return;

    const lastReadable = readable[readable.length - 1];
    const idleEnough = readable.length >= Math.min(8, this.config.memoryExtractMinMessages)
      && (nowMs - Number(lastReadable.sentAt || 0) >= this.config.memoryExtractIdleSec * 1000);
    if (readable.length < this.config.memoryExtractMinMessages && !idleEnough) return;

    const batch = readable.slice(0, 36);
    const batchLast = batch[batch.length - 1];
    const gateJudge = this.groupGate?.settings?.().wakeJudge ?? {};
    const inheritRoute = !this.config.provider && this.config.model === 'auto';
    const provider = inheritRoute ? (gateJudge.provider ?? '') : this.config.provider;
    const model = inheritRoute ? (gateJudge.model || 'auto') : this.config.model;
    this.ledger.db.prepare(`
      INSERT INTO wechat_group_memory_daily(day,calls) VALUES (?,1)
      ON CONFLICT(day) DO UPDATE SET calls=calls+1
    `).run(day);

    let result;
    try {
      result = await this.#measure('extractMs', () => extractGroupMemories({
        peer,
        batch,
        speakerNameOf: senderId => this.#speakerName(peer, senderId),
        runner: this.extractRunner,
        provider,
        model,
        signal: this.signal,
        growth: this.growth,
        groupLexicon: this.groupLexicon,
        store: this.memoryStore,
        boundary: this.boundary,
        accountId: this.accountId,
        generation: this.generation,
        revisionAtStart,
      }));
    } catch (error) {
      result = { ok: false, error: String(error?.message ?? 'extract-error') };
    }
    if (this.signal?.aborted) return;
    if (result?.route) this.metrics.lastExtractRoute = `${result.route.provider}/${result.route.model}`;

    const doneAt = this.now();
    if (result?.ok === true && this.boundary.revision === revisionAtStart) {
      this.ledger.db.prepare(`
        UPDATE wechat_group_memory_cursors SET upto_sent_at=?,upto_event_id=?,last_run_at=?,updated_at=? WHERE binding_key=?
      `).run(Number(batchLast.sentAt || doneAt), String(batchLast.eventId || ''), doneAt, doneAt, bk);
      this.ledger.db.prepare(`
        INSERT INTO wechat_group_memory_jobs(binding_key,chat_id,status,attempts,next_retry_at,last_error,updated_at)
        VALUES (?,?,'idle',0,0,NULL,?)
        ON CONFLICT(binding_key) DO UPDATE SET status='idle',attempts=0,next_retry_at=0,last_error=NULL,updated_at=excluded.updated_at
      `).run(bk, chatId, doneAt);
      this.metrics.extractRuns++;
      this.metrics.extractPeopleWritten += Number(result.writtenPeople || 0);
      if (result.writtenEpisode) this.metrics.extractEpisodesWritten++;
      this.metrics.lastExtractAt = doneAt;
      this.metrics.lastExtractError = null;
      return;
    }

    if (result?.status === 'revision-changed' || this.boundary.revision !== revisionAtStart) {
      this.metrics.lastExtractError = 'revision-changed';
      return;
    }

    const attempts = Number(job?.attempts ?? 0) + 1;
    const errText = String(result?.error || 'extract-failed').slice(0, 80);
    this.metrics.extractFailures++;
    this.metrics.lastExtractError = errText;
    if (attempts >= 3) {
      this.ledger.db.prepare(`
        UPDATE wechat_group_memory_cursors SET upto_sent_at=?,upto_event_id=?,last_run_at=?,updated_at=? WHERE binding_key=?
      `).run(Number(batchLast.sentAt || doneAt), String(batchLast.eventId || ''), doneAt, doneAt, bk);
      this.ledger.db.prepare(`
        INSERT INTO wechat_group_memory_jobs(binding_key,chat_id,status,attempts,next_retry_at,last_error,updated_at)
        VALUES (?,?,'skipped-poisoned',0,0,?,?)
        ON CONFLICT(binding_key) DO UPDATE SET status='skipped-poisoned',attempts=0,next_retry_at=0,last_error=excluded.last_error,updated_at=excluded.updated_at
      `).run(bk, chatId, errText, doneAt);
    } else {
      const nextRetryAt = doneAt + attempts * 120_000;
      this.ledger.db.prepare(`
        INSERT INTO wechat_group_memory_jobs(binding_key,chat_id,status,attempts,next_retry_at,last_error,updated_at)
        VALUES (?,?,'retry',?,?,?,?)
        ON CONFLICT(binding_key) DO UPDATE SET status='retry',attempts=excluded.attempts,next_retry_at=excluded.next_retry_at,last_error=excluded.last_error,updated_at=excluded.updated_at
      `).run(bk, chatId, attempts, nextRetryAt, errText, doneAt);
    }
  }

  async tick() {
    if (this._running) return this._running;
    this._running = (async () => {
      if (this.signal?.aborted) return;
      const queuedAt = performance.now();
      const peers = (this.registry?.list?.() ?? []).filter(peer =>
        peer?.chatType === 'group' && peer.groupMode === 'regular' && peer.replying === true);
      // Finish all live judgments before any background model calls in this tick.
      for (const peer of peers) {
        if (this.signal?.aborted) return;
        try { await this.#maybeJudgeChat(peer, this.now(), queuedAt); } catch {}
        await new Promise(resolve => setImmediate(resolve));
      }
      for (const peer of peers) {
        if (this.signal?.aborted) break;
        const nowMs = this.now();
        try { await this.#maybeSummarizeChat(peer, nowMs); } catch (error) {
          this.metrics.summaryFailures++;
          this.metrics.lastSummaryError = String(error?.message ?? 'summary-error').slice(0, 80);
        }
        if (this.signal?.aborted) break;
        try { await this.#maybeExtractMemories(peer, this.now()); } catch (error) {
          this.metrics.extractFailures++;
          this.metrics.lastExtractError = String(error?.message ?? 'extract-error').slice(0, 80);
        }
        await new Promise(resolve => setImmediate(resolve));
      }
    })().finally(() => {
      this._running = null;
    });
    return this._running;
  }

  idle() {
    return this._running ? this._running.catch(() => {}) : Promise.resolve();
  }

  stats() {
    let summaryChats = 0;
    let dailyCallsToday = 0;
    try {
      summaryChats = Number(this.ledger.db.prepare(`SELECT count(*) AS n FROM wechat_group_topic_summaries WHERE summary<>''`).get()?.n ?? 0);
    } catch {}
    try {
      dailyCallsToday = Number(this.ledger.db.prepare('SELECT calls FROM wechat_group_memory_daily WHERE day=?').get(bjDayKey(this.now()))?.calls ?? 0);
    } catch {}
    return {
      config: { ...this.config },
      metrics: { ...this.metrics, summaryChats, dailyCallsToday },
      wakeJudge: this.wakeJudge?.stats ? { ...this.wakeJudge.stats } : null,
    };
  }
}

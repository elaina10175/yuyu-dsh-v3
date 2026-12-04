// 自动经历：只处理「已授权私聊 + 已确认送达」的轮次。
// 这里不做推断，也不把 episode 升级成永久事实；只把双方确实说过的话在空闲后合成一段「相关旧事」。
import {isProxyToolNudge,PROXY_STREAM_ERROR,sanitizeReplyText} from '../text/reply-text.js';
import {isSilentReply} from '../text/silence.js';
const MINUTE = 60 * 1000;
const GREETING = /^(?:在吗|在么|在不在|在嘛|在啦|你好|您好|嗨|hi|hello|哈喽|早安|早|晚安|晚上好|下午好|中午好|宝宝在吗|宝宝|在吗宝宝)[。！!？?~～…\s]*$/iu;
const COMMAND = /^(?:记住|更正|忘记)[：:]/u;

function text(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim();
}
function clip(value, max = 240) {
  const result = text(value);
  return result.length > max ? result.slice(0, max - 1) + '…' : result;
}
function emojiOnly(value) {
  return !/[\p{L}\p{N}]/u.test(value);
}
function parse(value) {
  try { return JSON.parse(value); } catch { return null; }
}
function dateLabel(stamp) {
  try { return new Date(stamp).toISOString().slice(0, 10); } catch { return ''; }
}
function sourceList(rows) {
  return [...new Set(rows.flatMap(row => [row.event_id, row.assistant_message_id]).filter(Boolean))];
}

export class MemoryEpisodes {
  constructor({ store, ledger, peers = [], groups = [], accountId, generation, now = Date.now, config = {}, readConfirmed = null, resolveName = null } = {}) {
    if (!store) throw new Error('自动经历缺少记忆存储');
    this.store = store;
    this.ledger = ledger;
    this.accountId = text(accountId);
    this.generation = text(generation);
    this.now = now;
    this.enabled = config.enabled !== false;
    // 群经历默认关闭：方案要求第一轮群长期记忆保持关闭，由面板单独打开。
    this.groupEnabled = config.groupEnabled === true;
    this.idleMs = Math.max(MINUTE, Math.min(60 * MINUTE, Number(config.idleMs) || 10 * MINUTE));
    this.maxTurns = Math.max(2, Math.min(20, Number(config.maxTurns) || 8));
    this.maxChars = Math.max(240, Math.min(2000, Number(config.maxChars) || 900));
    this.scanMs = Math.max(5000, Math.min(60000, Number(config.scanMs) || 15000));
    this.peers = new Map(peers.filter(peer => peer?.chatType === 'private' && peer.chatId).map(peer => [peer.chatId, peer]));
    this.groups = new Map(groups.filter(peer => peer?.chatType === 'group' && peer.chatId).map(peer => [peer.chatId, peer]));
    this.resolveName = resolveName ?? (() => null);
    // 自动发现模式下聊天清单不在启动配置里：登记簿才是权威。
    // chatKnown(chatType,chatId) 由调用方提供；没有时就退回启动快照（老行为）。
    this.chatKnown = typeof config.chatKnown === 'function' ? config.chatKnown : null;
    this.readConfirmed = readConfirmed ?? (() => this.readLedger());
    // 首次启用时只记录此后的已确认轮次，不回填旧聊天；用户明确要的是「自动经历」，不是导入历史。
    this.since = config.since !== undefined ? Math.max(0, Number(config.since) || 0) : Number(this.store.meta?.('episode_since') ?? 0) || 0;
    if (!this.since) {
      this.since = this.now();
      try { this.store.setMeta?.('episode_since', this.since); } catch {}
    }
    this.lastScan = 0;
    this.stats = { staged: 0, flushed: 0, skipped: 0, filtered: 0, groupFlushed: 0, lastRunAt: null, lastError: null };
  }

  readLedger() {
    if (!this.ledger?.db) return [];
    return this.ledger.db.prepare(`SELECT o.seq,o.command_id,o.event_id,o.chat_id,o.text AS assistant,o.result,o.executed_at,i.payload AS inbound
      FROM outbox o JOIN inbox i ON i.event_id=o.event_id
      WHERE o.status='confirmed' AND o.bubble=0 AND o.executed_at>=?
        AND COALESCE(json_extract(i.payload,'$.origin'),'')<>'proactive'
      ORDER BY o.seq DESC LIMIT 200`).all(this.since);
  }

  observe() {
    let staged = 0;
    for (const row of this.readConfirmed() ?? []) {
      const inbound = parse(row?.inbound);
      if (!inbound) continue;
      if (inbound.accountId !== this.accountId || inbound.generation !== this.generation) continue;
      // 私聊恒开；群只在单独打开时记录，且只记这个群里发生的事。
      // 聊天清单优先问登记簿（自动发现的聊天也要能结经历），没有再退回启动快照。
      if (inbound.chatType === 'private') {
        if (!(this.chatKnown ? this.chatKnown('private', row.chat_id) : this.peers.has(row.chat_id))) continue;
      } else if (inbound.chatType === 'group') {
        if (!this.groupEnabled) continue;
        if (!(this.chatKnown ? this.chatKnown('group', row.chat_id) : this.groups.has(row.chat_id))) continue;
      } else continue;
      if (inbound.kind !== 'text') continue;
      const user = text(inbound.text);
      // 推理/脚手架标签、代理流错误都不是「羽羽说过的话」，不能写进长期经历。
      if (PROXY_STREAM_ERROR.test(row.assistant) || isProxyToolNudge(user)) { this.stats.filtered++; continue; }
      const assistant = sanitizeReplyText(row.assistant);
      if (isSilentReply(assistant)) { this.stats.filtered++; continue; }
      if (!user || !assistant || user.length > 500 || assistant.length > 1200) continue;
      if (COMMAND.test(user) || GREETING.test(user) || emojiOnly(user) || emojiOnly(assistant)) {
        this.stats.filtered++;
        continue;
      }
      if (this.store.lastPendingEpisodeText(row.chat_id) === user) {
        this.stats.filtered++;
        continue;
      }
      const evidence = parse(row.result)?.evidence;
      if (!evidence || evidence.kind !== 'observed-self-message' || !evidence.messageId) continue;
      const occurredAt = Number(inbound.sentAt);
      const confirmedAt = Number(evidence.observedAt);
      if (!Number.isSafeInteger(occurredAt) || !Number.isSafeInteger(confirmedAt)) continue;
      if (row.executed_at != null && Number(row.executed_at) < this.since) continue;
      staged += this.store.stageEpisode({
        commandId: row.command_id,
        eventId: inbound.eventId,
        accountId: inbound.accountId,
        chatId: row.chat_id,
        chatType: inbound.chatType,
        subjectId: inbound.senderId,
        userText: user,
        assistantText: assistant,
        assistantMessageId: evidence.messageId,
        occurredAt,
        confirmedAt,
      });
    }
    this.stats.staged += staged;
    return staged;
  }

  buildText(rows) {
    const group = rows[0]?.chat_type === 'group';
    const lines = [];
    for (const row of rows) {
      // 旧库里可能已经存了带标签的正文；合成时再洗一次，保证「相关旧事」不会教模型复读标签。
      const full = sanitizeReplyText(row.assistant_text);
      // 「没人@我，继续潜水」这类旁白不是羽羽说过的话，不能写进共同经历教她复读。
      if (!full || isSilentReply(full) || isProxyToolNudge(row.user_text)) continue;
      const assistant = clip(full, 260);
      if (!assistant) continue;
      const who = group ? (this.resolveName(row.chat_id, row.subject_id) ?? '群友') : '对方';
      lines.push(`${who}：${clip(row.user_text, 220)}\n羽羽：${assistant}`);
    }
    if (!lines.length) return '';
    let omitted = false;
    while (lines.length > 1 && lines.join('\n').length > this.maxChars - 40) {
      lines.shift();
      omitted = true;
    }
    const body = lines.join('\n');
    const title = group ? '【群聊经历】' : '【共同经历】';
    return `${title}${dateLabel(rows[0]?.occurred_at)}\n${omitted ? '（更早的内容已省略）\n' : ''}${body}`;
  }

  flushChat(chatId) {
    const rows = this.store.pendingEpisodes(chatId, { limit: this.maxTurns });
    if (!rows.length) return null;
    const first = rows[0];
    const chatType = first.chat_type === 'group' ? 'group' : 'private';
    // 群经历必须显式打开；关掉后即便库里有旧的待合并行也不合成，等用户重新打开再处理。
    if (chatType === 'group' && !this.groupEnabled) return null;
    // 私聊要求「会话就是这个人」；群只要求「这是已授权的群」，发言人由 subject_id 记录。
    if (chatType === 'private' && first.chat_id !== first.subject_id) {
      this.stats.lastError = 'episode.chat-subject-mismatch';
      return null;
    }
    const principal = {
      accountId: first.account_id,
      chatType,
      chatId: first.chat_id,
      senderId: first.subject_id,
    };
    const evidence = {
      kind: 'admitted-message',
      eventId: first.event_id,
      text: first.user_text,
      sentAt: first.occurred_at,
    };
    const body = this.buildText(rows);
    // 这一批全是标签/旁白噪声：没有可记的共同经历，直接标记处理完，避免反复重试。
    if (!body) {
      this.store.markEpisodesFlushed(rows.map(row => row.command_id), null);
      this.stats.filtered += rows.length;
      return null;
    }
    try {
      const episode = this.store.bind(principal, evidence).episode(body, first.user_text, {
        eventIds: sourceList(rows),
        occurredAt: first.occurred_at,
        importance: chatType === 'group' ? 40 : 45,
      });
      this.store.markEpisodesFlushed(rows.map(row => row.command_id), episode.id);
      if (chatType === 'group') this.stats.groupFlushed++; else this.stats.flushed++;
      return episode;
    } catch (error) {
      this.stats.lastError = String(error?.message ?? error).slice(0, 200);
      return null;
    }
  }

  flush() {
    let flushed = 0;
    for (const chat of this.store.pendingEpisodeChats()) {
      if (Number(chat.count) >= this.maxTurns || this.now() - Number(chat.last_at) >= this.idleMs) {
        if (this.flushChat(chat.chat_id)) flushed++;
      }
    }
    return flushed;
  }

  tick() {
    if (!this.enabled) return this.status();
    const now = this.now();
    if (now - this.lastScan < this.scanMs) return this.status();
    this.lastScan = now;
    try {
      this.observe();
      this.flush();
      this.stats.lastRunAt = now;
    } catch (error) {
      this.stats.lastError = String(error?.message ?? error).slice(0, 200);
    }
    return this.status();
  }

  status() {
    const pending = this.store.episodeStats?.() ?? {};
    return {
      ...this.stats,
      enabled: this.enabled,
      groupEnabled: this.groupEnabled,
      idleMinutes: Math.round(this.idleMs / MINUTE),
      maxTurns: this.maxTurns,
      maxChars: this.maxChars,
      pending: Number(pending.pending) || 0,
      flushed: Number(pending.flushed) || 0,
    };
  }
}

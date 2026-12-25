import { isSecretText, parseMemoryCommand } from '../core/policy.js';
import { sanitizeMemoryText } from '../text/reply-text.js';
import { isGroupDialogueNoise } from './dialogue.js';
import { cleanAttributedMemoryText, formatItem, sanitizeExternalSpeaker } from './retrieval.js';
import { INJECTED_TITLES } from '../text/injected-context.js';

const HOUR_MS = 3_600_000;
const SHANGHAI_OFFSET_MS = 8 * HOUR_MS;
const BRIDGE_HEADER = `【${INJECTED_TITLES.recentBridge}】（跨端近期动态，不是当前窗口刚说的话；分清每条是谁说的，自然衔接即可）`;
const TRUSTED_BRIDGE_HEADER = `【${INJECTED_TITLES.trustedGroupBridge}】`;
const STOP_TERMS = new Set(['这个', '那个', '我们', '你们', '可以', '什么', '一下', '之前', '记得', '时候', '还有', '羽羽']);
const TRUSTED_OVERLAP_FILLER = /(?:大后天|大前天|一会儿|为什么|今天|明天|昨天|前天|后天|今晚|明晚|昨晚|今早|明早|昨早|刚才|刚刚|现在|最近|早上|上午|中午|下午|晚上|夜里|一会|等会|几点|一直|已经|还是|就是|觉得|感觉|应该|真的|其实|可能|不过|然后|因为|所以|如果|但是|虽然|怎么|哪里)/gu;
const BRIDGE_GREETING_ONLY = /^(?:早|早安|早上好|午安|晚安|晚好|你好|您好|嗨|哈喽|hello|hi|hey|在吗|在不在|在嘛|忙吗|睡了吗|嗯|嗯嗯|哦|哦哦|好|好的|好滴|好呀|好哒|行|行吧|可以|收到|明白|了解|哈哈+|嘿嘿+|呵呵+|嘻嘻+|谢谢|多谢|拜拜|再见|88|ok|okay|lol|nice|good|bye|来了|到了|回来了)[啊呀嘛啦呢吧哦~!！。？?,.…\s]*$/iu;

function isTrivialBridgeGreeting(text) {
  const clean = String(text ?? '').replace(/[\s\p{P}\p{S}]+/gu, '').trim();
  if (clean.length < 4) return true;
  if (BRIDGE_GREETING_ONLY.test(String(text ?? '').trim())) return true;
  return isGroupDialogueNoise(text);
}

/**
 * 提取跨端检索与相关记忆共用关键词（英文数字词 + 汉字二元切词，去除高频停用词）。
 */
export function keywordsFor(text) {
  const terms = new Set(String(text ?? '').normalize('NFKC').toLowerCase().match(/[a-z\d][a-z\d_.-]{2,}/gu) ?? []);
  for (const run of String(text ?? '').match(/\p{Script=Han}{2,}/gu) ?? []) {
    for (let i = 0; i + 1 < run.length; i++) terms.add(run.slice(i, i + 2));
  }
  return [...terms].filter(term => !STOP_TERMS.has(term));
}

// 先用空格隔开泛化词，避免二元切词留下残片或拼接出新的词。
const trustedOverlapTerms = text => keywordsFor(String(text ?? '').replace(TRUSTED_OVERLAP_FILLER, ' '));

function shanghaiTime(stamp) {
  if (stamp === null || stamp === undefined || stamp === '') return '';
  const value = Number(stamp);
  if (!Number.isFinite(value) || value <= 0) return '';
  try {
    return new Date(value + SHANGHAI_OFFSET_MS).toISOString().slice(11, 16);
  } catch {
    return '';
  }
}

function sourceTag(item, chatNameOf) {
  if (item.chatType === 'desktop' || item.platform === 'coopanion') return '桌宠';
  if (item.chatType === 'group') {
    const name = typeof chatNameOf === 'function' ? chatNameOf(item.chatId) : null;
    const clean = typeof name === 'string' ? name.replace(/\s+/gu, ' ').trim() : '';
    return clean ? `群·${clean.slice(0, 12)}` : '微信群';
  }
  return '微信私聊';
}

function singleLine(text, max) {
  const cleaned = sanitizeMemoryText(text).replace(/\s+/gu, ' ').trim();
  if (!cleaned) return '';
  return cleaned.length > max ? cleaned.slice(0, max - 1) + '…' : cleaned;
}

/**
 * 将跨端近期记忆格式化为轻量、带时间与来源标记的提示段落。
 */
export function formatRecentCrossChannel(items, { maxChars = 320, chatNameOf = null } = {}) {
  if (!Array.isArray(items) || !items.length || maxChars <= BRIDGE_HEADER.length + 10) return '';
  const newestFirst = [...items].sort((a, b) => Number(b.occurredAt ?? 0) - Number(a.occurredAt ?? 0));
  const selected = [];
  let used = BRIDGE_HEADER.length;
  for (const item of newestFirst) {
    const prefix = item.bridgePrefix ? item.bridgePrefix : '';
    const rawBody = cleanAttributedMemoryText(item.text, Boolean(prefix && prefix !== '羽羽：'), item);
    const body = singleLine(rawBody, 96);
    if (!body) continue;
    const time = shanghaiTime(item.occurredAt);
    const place = sourceTag(item, chatNameOf);
    const tag = time ? `[${time} ${place}] ` : `[${place}] `;
    const room = maxChars - used - 3 - tag.length - prefix.length;
    if (room < 12) break;
    const clipped = body.length > room ? body.slice(0, room - 1) + '…' : body;
    const line = `- ${tag}${prefix}${clipped}`;
    selected.push(line);
    used += line.length + 1;
  }
  return selected.length ? [BRIDGE_HEADER, ...selected.reverse()].join('\n') : '';
}

function bridgePrefixFor(item, policy, { store = null, personNameOf = null } = {}) {
  if (/^\s*【群聊经历】/u.test(String(item?.text ?? ''))) return '';
  let uid = (item?.type === 'fact' ? (item?.about ?? item?.subject ?? item?.subjectId) : (item?.subject ?? item?.subjectId ?? item?.about))
    ?? (item?.chatType === 'private' ? item?.chatId : null);
  if (uid && item?.chatType === 'group' && (uid === item?.chatId || /@chatroom$/u.test(String(uid)))) uid = null;
  if (item.isSelf || (uid && item.accountId && uid === item.accountId)) return '羽羽：';
  if (item.chatType === 'desktop' || item.platform === 'coopanion') return '你（主人）：';
  if (policy?.identity) {
    const resolved = uid ? policy.identity.resolveSubject?.(item.platform || 'wechat', item.accountId, uid) : null;
    const resolvedChat = item.chatType === 'private'
      ? policy.identity.resolveSubject?.('wechat', item.accountId, item.chatId)
      : null;
    if (resolved === 'person:owner' || resolvedChat === 'person:owner') return '你（主人）：';
  }
  if (uid) {
    const named = (typeof personNameOf === 'function' ? personNameOf(uid, item.chatId) : null)
      ?? (typeof store?.personLabel === 'function' ? store.personLabel(uid) : null);
    const clean = sanitizeExternalSpeaker(typeof named === 'string' ? named : '').slice(0, 24);
    if (clean) return `${clean}：`;
  }
  return item.chatType === 'group' ? '群友：' : '熟人：';
}

function scanCrossChannelCandidates({
  store,
  policy,
  native = null,
  destination,
  cutoff,
  nowMs = store?.now?.() ?? Date.now(),
  targetCollect,
  ownerOnly = false,
  personNameOf = null,
}) {
  const sameConv = (platform, accountId, chatType, chatId) =>
    platform === destination.channel &&
    accountId === destination.accountId &&
    chatType === destination.chatType &&
    chatId === destination.chatId;

  const maxScan = 2000;
  const factStmt = store.db.prepare(`
    SELECT * FROM facts
    WHERE character_id='yuyu' AND status='active' AND type IN ('fact','episode')
      AND platform IN ('wechat','coopanion')
      AND NOT (COALESCE(platform,'')=? AND COALESCE(account_id,'')=? AND COALESCE(chat_type,'')=? AND COALESCE(chat_id,'')=?)
      AND COALESCE(occurred_at, created_at)>=?
    ORDER BY COALESCE(occurred_at, created_at) DESC, rowid DESC
  `);

  const factItems = [];
  let scannedFacts = 0;
  for (const row of factStmt.iterate(
    destination.channel ?? '',
    destination.accountId ?? '',
    destination.chatType ?? '',
    destination.chatId ?? '',
    cutoff,
  )) {
    if (++scannedFacts > maxScan) break;
    if (sameConv(row.platform, row.account_id, row.chat_type, row.chat_id)) continue;
    if (ownerOnly && !policy.isOwnerPrivateOrDesktopSource?.({
      platform: row.platform,
      accountId: row.account_id,
      chatType: row.chat_type,
      chatId: row.chat_id,
      subject: row.subject,
      isSelf: false,
    })) continue;
    if (parseMemoryCommand(row.text)) continue;
    if (!policy.authorizeMemoryRead(destination, row)) continue;
    if (typeof store.factEffectiveness === 'function' && !store.factEffectiveness(row.id, nowMs, destination).effective) continue;
    let sourceRow = row;
    if (native) {
      const record = typeof native.get === 'function' ? native.get('yuyu-fact:' + row.id) : null;
      if (!record || record.source !== 'yuyu-fact' || record.narrative?.digest !== row.content_hash) continue;
      if (typeof record.text !== 'string' || !record.text.trim() || isSecretText(record.text) || parseMemoryCommand(record.text)) continue;
      sourceRow = { ...row, text: record.text, quote: '' };
    }
    const item = formatItem(sourceRow, 1, destination.scope);
    if (!item.text) continue;
    const entry = { ...item, occurredAt: Number(row.occurred_at ?? row.created_at) };
    entry.bridgePrefix = bridgePrefixFor(entry, policy, { store, personNameOf });
    factItems.push(entry);
    if (factItems.length >= targetCollect) break;
  }

  const covered = new Set(factItems.flatMap(item => [item.sourceEventId, ...(item.sourceEventIds ?? [])]).filter(Boolean));
  const dialogueItems = [];

  if (native) {
    const accepts = record => {
      if (record?.source !== 'yuyu-dialogue' || !record.narrative) return false;
      const at = Date.parse(record.createdAt);
      if (!Number.isFinite(at) || at < cutoff) return false;
      const n = record.narrative;
      const platform = record.platform === 'wechat' ? 'wechat' : 'coopanion';
      if (sameConv(platform, n.accountId, n.chatType, n.chatId)) return false;
      if (ownerOnly && !policy.isOwnerPrivateOrDesktopSource?.({
        platform,
        accountId: n.accountId,
        chatType: n.chatType,
        chatId: n.chatId,
        subject: n.subject,
        isSelf: record.isSelf === true,
      })) return false;
      if (n.chatType === 'group' && isGroupDialogueNoise(record.text)) return false;
      if (policy.sourceIsRevoked(n.eventId) || (n.originId && policy.sourceIsRevoked(n.originId)) ||
          (n.quotedSourceId && policy.sourceIsRevoked(n.quotedSourceId))) return false;
      if (covered.has(n.eventId) || (n.originId && covered.has(n.originId))) return false;
      const origin = n.originId && typeof native.dialogue === 'function'
        ? native.dialogue({ channel: platform, accountId: n.accountId, epoch: n.epoch, eventId: n.originId })
        : null;
      const originText = typeof origin?.text === 'string' ? origin.text : null;
      return policy.authorizeDialogueRead(destination, {
        platform,
        accountId: n.accountId,
        epoch: n.epoch,
        chatId: n.chatId,
        chatType: n.chatType,
        subject: n.subject,
        isSelf: record.isSelf === true,
        text: record.text,
        eventId: n.eventId,
        originId: n.originId || null,
        originText,
      });
    };
    const found = typeof native.daily === 'function'
      ? native.daily({ query: '', accepts, limit: 60 })
      : (typeof native.search === 'function' ? native.search({ query: '', accepts, limit: 60 }) : []);
    for (const record of found) {
      const n = record.narrative;
      const platform = record.platform === 'wechat' ? 'wechat' : 'coopanion';
      const at = Date.parse(record.createdAt);
      const text = sanitizeMemoryText(record.text);
      if (!text) continue;
      const entry = {
        id: record.id,
        memoryId: record.id,
        recordRevision: 1,
        sourceEventId: n.eventId,
        sourceEventIds: [n.eventId,n.originId,n.quotedSourceId].filter(Boolean),
        type: 'episode',
        kind: 'dialogue',
        sourceKind: 'dialogue',
        subject: n.subject,
        isSelf: record.isSelf === true,
        text,
        occurredAt: at,
        createdAt: at,
        platform,
        accountId: n.accountId,
        epoch: n.epoch,
        chatType: n.chatType,
        chatId: n.chatId,
        contentHash: n.digest,
        crossSession: true,
      };
      entry.bridgePrefix = bridgePrefixFor(entry, policy, { store, personNameOf });
      dialogueItems.push(entry);
    }
  } else {
    let dialogueStmt = null;
    try {
      dialogueStmt = store.db.prepare(`
        SELECT d.channel,d.account_id,d.epoch,d.conversation_id,d.event_id,d.speaker_id,d.role,d.occurred_at,d.body,d.origin_id,d.content_hash,
          origin.body AS origin_body
        FROM dialogue_messages d
        LEFT JOIN dialogue_messages origin
          ON origin.channel=d.channel AND origin.account_id=d.account_id AND origin.epoch=d.epoch AND origin.event_id=d.origin_id
        WHERE d.body!='' AND d.occurred_at>=?
          AND NOT (d.channel=? AND d.account_id=? AND d.conversation_id=?)
        ORDER BY d.occurred_at DESC, d.rowid DESC
      `);
    } catch {
      dialogueStmt = null;
    }
    if (dialogueStmt) {
      let scannedDialogue = 0;
      const convId = destination.conversationId ?? (destination.chatType === 'desktop' ? 'desktop-private' : destination.chatId) ?? '';
      for (const row of dialogueStmt.iterate(cutoff, destination.channel ?? '', destination.accountId ?? '', convId)) {
        if (++scannedDialogue > maxScan) break;
        const chatType = row.channel === 'coopanion' ? 'desktop' : (row.conversation_id.endsWith('@chatroom') ? 'group' : 'private');
        if (sameConv(row.channel, row.account_id, chatType, row.conversation_id)) continue;
        if (ownerOnly && !policy.isOwnerPrivateOrDesktopSource?.({
          platform: row.channel,
          accountId: row.account_id,
          chatType,
          chatId: row.conversation_id,
          subject: row.speaker_id,
          isSelf: row.role === 'assistant',
        })) continue;
        if (chatType === 'group' && isGroupDialogueNoise(row.body)) continue;
        if (policy.sourceIsRevoked(row.event_id) || (row.origin_id && policy.sourceIsRevoked(row.origin_id))) continue;
        if (covered.has(row.event_id) || (row.origin_id && covered.has(row.origin_id))) continue;
        if (!policy.authorizeDialogueRead(destination, {
          platform: row.channel,
          accountId: row.account_id,
          epoch: row.epoch,
          chatId: row.conversation_id,
          chatType,
          subject: row.speaker_id,
          isSelf: row.role === 'assistant',
          text: row.body,
          eventId: row.event_id,
          originId: row.origin_id || null,
          originText: row.origin_id ? (row.origin_body ?? null) : null,
        })) continue;
        const text = sanitizeMemoryText(row.body);
        if (!text || isSecretText(text)) continue;
        const entry = {
          id: 'dialogue:' + row.event_id,
          memoryId: 'dialogue:' + row.event_id,
          recordRevision: 1,
          sourceEventId: row.event_id,
          sourceEventIds: row.origin_id ? [row.event_id, row.origin_id] : [row.event_id],
          type: 'episode',
          kind: 'dialogue',
          sourceKind: 'dialogue',
          subject: row.speaker_id,
          isSelf: row.role === 'assistant',
          text,
          occurredAt: Number(row.occurred_at),
          createdAt: Number(row.occurred_at),
          platform: row.channel,
          accountId: row.account_id,
          epoch: row.epoch,
          chatType,
          chatId: row.conversation_id,
          contentHash: row.content_hash,
          crossSession: true,
        };
        entry.bridgePrefix = bridgePrefixFor(entry, policy, { store, personNameOf });
        dialogueItems.push(entry);
        if (dialogueItems.length >= targetCollect) break;
      }
    }
  }

  const seenEventIds = new Set();
  return [...factItems, ...dialogueItems]
    .sort((a, b) => Number(b.occurredAt ?? 0) - Number(a.occurredAt ?? 0))
    .filter(item => {
      if (!item.sourceEventId || seenEventIds.has(item.sourceEventId)) return false;
      seenEventIds.add(item.sourceEventId);
      return true;
    });
}

/**
 * 仅在开启「主人统一域 + 跨端近期动态桥接」时，汇总另一端最近数小时的非敏感交流与记忆，
 * 解决无关键词重叠时接不上话的断层感。
 */
export function collectRecentCrossChannel({ store, policy, native = null, destination, now = Date.now, maxChars = 320, chatNameOf = null, personNameOf = null } = {}) {
  if (!store || !policy || !destination) return { items: [], text: '' };
  const cfg = policy.memorySharingConfig?.();
  if (!cfg || !cfg.ownerRecentBridge || !policy.isOwnerUnified?.(destination)) {
    return { items: [], text: '' };
  }

  const nowMs = now();
  const cutoff = nowMs - cfg.ownerRecentHours * HOUR_MS;
  const limit = cfg.ownerRecentItems;
  const combined = scanCrossChannelCandidates({
    store,
    policy,
    native,
    destination,
    cutoff,
    nowMs,
    targetCollect: Math.max(limit * 4, 24),
    personNameOf,
  }).slice(0, limit);

  return {
    items: combined,
    text: formatRecentCrossChannel(combined, { maxChars, chatNameOf }),
  };
}

/**
 * 格式化信任群内仅在主人在场时轻带的主人私聊/桌宠近期动态。
 */
export function formatTrustedGroupOwnerBridge(items, { maxChars = 160 } = {}) {
  if (!Array.isArray(items) || !items.length || maxChars <= TRUSTED_BRIDGE_HEADER.length + 10) return '';
  const newestFirst = [...items].sort((a, b) => Number(b.occurredAt ?? 0) - Number(a.occurredAt ?? 0));
  const selected = [];
  let used = TRUSTED_BRIDGE_HEADER.length;
  for (const item of newestFirst) {
    const prefix = item.isSelf ? '羽羽：' : '主人：';
    const rawBody = cleanAttributedMemoryText(item.text, !item.isSelf, item);
    const body = singleLine(rawBody, 72);
    if (!body) continue;
    const time = shanghaiTime(item.occurredAt);
    const place = (item.chatType === 'desktop' || item.platform === 'coopanion') ? '桌宠' : '微信私聊';
    const tag = time ? `[${time} ${place}] ` : `[${place}] `;
    const room = maxChars - used - 3 - tag.length - prefix.length;
    if (room < 10) break;
    const clipped = body.length > room ? body.slice(0, room - 1) + '…' : body;
    const line = `- ${tag}${prefix}${clipped}`;
    selected.push(line);
    used += line.length + 1;
  }
  return selected.length ? [TRUSTED_BRIDGE_HEADER, ...selected.reverse()].join('\n') : '';
}

/**
 * 3.3.3 信任群主人近期动态桥接：
 * Gate 1（该群显式开启）+ Gate 2（本轮触发人为绑定主人）+ Gate 3（仅搜主人私聊与绑定桌宠非敏感近况）。
 * 方案 B（默认 overlap-or-recent）：话题重合带 1-2 条（<=160字）；无重合时 2h 内轻带至多 1 条非寒暄短提示（<=80字）。
 */
export function collectTrustedGroupOwnerBridge({
  store,
  policy,
  native = null,
  destination,
  senderId = destination?.subjectId,
  query = '',
  now = Date.now,
} = {}) {
  const mode = policy?.memorySharingConfig?.()?.trustedRecentBridgeMode ?? 'overlap-or-recent';
  const empty = { items: [], text: '', mode, matchedBy: 'none' };
  if (!store || !policy || !destination) return empty;
  if (policy.isTrustedRecentBridgeEnabled?.(destination) !== true) return empty;
  if (policy.isOwnerSenderInGroup?.(destination, senderId) !== true) return empty;

  const cfg = policy.memorySharingConfig();
  const nowMs = now();
  const candidates = scanCrossChannelCandidates({
    store,
    policy,
    native,
    destination,
    cutoff: nowMs - cfg.ownerRecentHours * HOUR_MS,
    nowMs,
    targetCollect: 24,
    ownerOnly: true,
  });
  if (!candidates.length) return empty;

  const cleanOf = item => cleanAttributedMemoryText(item.text, !item.isSelf, item);
  const queryTerms = trustedOverlapTerms(query);
  if (queryTerms.length) {
    const scored = [];
    for (const item of candidates) {
      const clean = cleanOf(item);
      const itemTerms = new Set(trustedOverlapTerms(clean));
      let hits = 0;
      for (const term of queryTerms) if (itemTerms.has(term)) hits++;
      if (hits >= 1) scored.push({ item, hits, at: Number(item.occurredAt ?? 0) });
    }
    if (scored.length) {
      scored.sort((a, b) => (b.hits - a.hits) || (b.at - a.at));
      const picked = [];
      for (const entry of scored) {
        if (!formatTrustedGroupOwnerBridge([...picked, entry.item], { maxChars: 160 })) continue;
        picked.push(entry.item);
        if (picked.length >= 2) break;
      }
      const text = formatTrustedGroupOwnerBridge(picked, { maxChars: 160 });
      if (text) return { items: picked, text, mode, matchedBy: 'overlap' };
    }
  }

  if (mode !== 'overlap-or-recent') return empty;
  const recentCutoff = nowMs - Math.min(2, cfg.ownerRecentHours) * HOUR_MS;
  const recentPool = candidates
    .filter(item => Number(item.occurredAt ?? 0) >= recentCutoff && !isTrivialBridgeGreeting(cleanOf(item)))
    .sort((a, b) => ((a.isSelf ? 1 : 0) - (b.isSelf ? 1 : 0)) || (Number(b.occurredAt ?? 0) - Number(a.occurredAt ?? 0)));
  for (const candidate of recentPool) {
    const text = formatTrustedGroupOwnerBridge([candidate], { maxChars: 80 });
    if (text) return { items: [candidate], text, mode, matchedBy: 'recent' };
  }
  return empty;
}

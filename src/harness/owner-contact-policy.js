import { analyzeGrowthPreference, preferenceExpiry } from '../memory/growth-preference.js';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const videoId = /BV[0-9A-Za-z]{10}/gu;
const normalize = s => String(s ?? '').normalize('NFKC').replace(/\s+/gu, '').toLowerCase();
const digits = '零一二三四五六七八九';
function number(value) {
  const s = value.replace(/两/gu, '二');
  if (/^\d+$/u.test(s)) return Number(s);
  if (s === '半') return 0.5;
  if (s.length === 1 && digits.includes(s)) return digits.indexOf(s);
  const match = /^([一二三四五六七八九]?)十([一二三四五六七八九]?)$/u.exec(s);
  return match ? (match[1] ? digits.indexOf(match[1]) : 1) * 10 + digits.indexOf(match[2]) : NaN;
}

function quietEnd(line, at) {
  const duration = /^(?:接下来|未来)?([半零一二两三四五六七八九十\d]+)(?:个)?(小时|分钟)(?:内|之内)?(?:别|不要)(?:再)?(?:来找我|找我|打扰我|联系我|主动发(?:消息)?)了?$/u.exec(line);
  if (duration) return at + number(duration[1]) * (duration[2] === '小时' ? HOUR : 60_000);
  const midnight = preferenceExpiry('今天', at);
  if (/^今天(?:别|不要)(?:再)?(?:主动发(?:消息)?|联系我|来找我|找我|打扰我)了?$/u.test(line)) return midnight;
  const clock = /^到?(今晚|今天晚上|明早|明天早上|明天上午|今天|明天)([零一二两三四五六七八九十\d]+)点(半)?(?:(?:之?前)?(?:不要|别)(?:来?找我|联系我|打扰我)|再(?:来?找我|联系我))了?$/u.exec(line);
  if (!clock) return null;
  let hour = number(clock[2]);
  if (hour >= 24 || (/早|上午/u.test(clock[1]) && hour > 12)) return null;
  if (clock[1].includes('晚') && hour <= 12) hour += 12;
  return midnight - (clock[1].startsWith('明') ? 0 : DAY) + (hour + (clock[3] ? 0.5 : 0)) * HOUR;
}

export function nativeOwnerText(event, ownerId) {
  return Boolean(ownerId && event.chatType === 'private' && event.senderId === ownerId && event.chatId === ownerId &&
    event.kind === 'text' && event.accountId && event.generation && event.eventId?.startsWith('wxdb:') &&
    !event.origin && !event.proactiveKind && !event.isSelf && !event.revoked && !event.isRevoked &&
    !event.isQuote && !event.quoteToSelf && !event.quotedSourceId && !event.quotedSenderId &&
    !event.forwarded && !event.isForwarded && !event.isForward && !event.replay && !event.isReplay &&
    (!event.source || event.source === 'wxdb') && (!event.sourceType || event.sourceType === '文本'));
}

const control = (boundaryType, targetKind, targetKey = '', expiresAt = null) =>
  ({ boundaryType, targetKind, targetKey, expiresAt });

// Only an explicit object can become a target key. Never use the complete input as a fallback.
function target(raw, allow) {
  let key = normalize(raw).replace(/^(?:你发的|你推的|那个|这个|那条|这条|这种|这类|那类|那种)/u, '')
    .replace(/(?:给我|了|啦|吧|呀|了啊)+$/u, '');
  if (/^(?:b站)?视频$/u.test(key) && !/^(?:这|那)/u.test(raw)) return control(allow ? 'channel-allow' : 'channel-ban', 'video');
  key = key.replace(/(?:这类|这种|的)?(?:视频|内容|相关视频)?$/u, '').replace(/(?:相关|的)$/u, '');
  if (!/^[\p{L}\p{N}]{1,24}$/u.test(key) || /^(?:它|这个|这些|那些|这种|这类|视频|东西|给我|我|你|了)$/u.test(key)) return null;
  return control(allow ? 'topic-allow' : 'topic-ban', 'topic', key);
}

export function ownerContactIntent(text, sentAt, { bvid = null } = {}) {
  const line = String(text ?? '').normalize('NFKC').replace(/\s+/gu, '').replace(/[。!~]+$/u, '');
  const hasRefusalCue = /别再发|别找我|别主动|不想看|不爱看|不感兴趣|没兴趣|不要再?(?:给我)?(?:推送|推荐|推|发|分享)/u.test(line);
  const ignored = { suppress: hasRefusalCue, ignored: true };
  if (!line || /[“”「」『』"'‘’]|(?:他说|她说|转述|转发|听说|说:|截图|聊天记录)/u.test(line)) return ignored;
  const end = quietEnd(line, sentAt);
  if (end !== null) return { suppress: true, rule: end > sentAt && end - sentAt <= DAY
    ? control('temporary-quiet', 'all-social', '', end) : null };
  if (/^(?:现在)?(?:我)?(?:忙完了|空闲了|有空了|可以(?:主动)?来?找我了|解除静音|恢复主动找我)$/u.test(line)) return { suppress: true, rule: control('quiet-lift', 'all-social') };
  const [first, ...rest] = line.split(/[,。;!]+/u);
  if (/不是不(?:喜欢|想看|爱看)|并非不喜欢/u.test(first)) return ignored;
  const analysis = analyzeGrowthPreference(first, first);
  if (analysis.rejected || analysis.records?.some(item => item.uncertain)) return ignored;
  const allow = /^(?:以后|现在)?可以(?:继续|重新|再)(?:给我)?(?:推送|推荐|推|发|分享)(.+?)了?$/u.exec(first);
  if (allow) return { suppress: true, rule: target(allow[1], true) };
  const ids = [...new Set(line.match(videoId) ?? [])];
  const stopVideo = /^(?:以后请|以后|请)?(?:别|不要)(?:再)?(?:给我)?(?:推送|推荐|推|发|分享)(.*)$/u;
  const reference = /^(?:这条(?:视频)?|这个视频|这部(?:视频)?)了?(?:(?:我)?(?:已经)?看(?:过|完)了?)?$/u;
  const object = stopVideo.exec(first)?.[1];
  if ((object !== undefined && (ids.length || reference.test(object))) ||
      ((ids.length || reference.test(first)) && rest.some(part => stopVideo.test(part)))) {
    const id = ids.length ? (ids.length === 1 && ids[0]) : bvid;
    return { suppress: true, rule: id ? control('video-ban', 'bvid', id) : null, needsVideoReference: !ids.length && !id };
  }
  const refusal = /^(?:以后|请|以后请)?(?:别|不要|不用|不要再|不许)(?:再)?(?:给我)?(?:推送|推荐|推|发|分享)(.*)$/u.exec(first)
    ?? /^(?:我)?(?:不想看|不爱看)(.+)$/u.exec(first)
    ?? /^(?:我)?(?:不喜欢|不太喜欢|讨厌)(.+?(?:视频|内容|推送|推荐|分享|up主|主播))$/iu.exec(first)
    ?? /^(.+?)(?:(?:我)?(?:不感兴趣|没兴趣|不想看|不爱看)|(?:别|不要)(?:再)?(?:给我)?(?:推送|推荐|推|发|分享)(?:给我)?)了?$/u.exec(first);
  const negative = analysis.records?.some(item => ['negative', 'stop'].includes(item.meta?.polarity));
  if (refusal || negative || /不感兴趣|没兴趣|不好看|没意思|别再发|不想看|不爱看|别找我|别主动/u.test(line)) {
    const alternative = rest.find(part => /^(?:改成|换成|可以)?(?:给我)?(?:推送|推荐|推|发|分享)(?!了|给我了).+/u.test(part));
    return { suppress: true, rule: refusal ? target(refusal[1], false) : null, alternative };
  }
  return { suppress: false };
}

export function contactOrder(event) {
  const safe = v => (typeof v === 'string' || Number.isSafeInteger(v)) && /^\d{1,30}$/u.test(v) ? String(v) : null;
  let cursor;
  try { cursor = JSON.parse(event.sourceCursor); } catch {}
  const seq = safe(event.source_order ?? event.sourceOrder ?? cursor?.sortSeq ?? (/^\d+$/u.test(event.sourceCursor) ? event.sourceCursor : null));
  const local = safe(cursor?.localId);
  const shard = typeof cursor?.shard === 'string' && /^(?:message[\\/])?[\w.-]{1,80}$/u.test(cursor.shard) ? cursor.shard : null;
  return seq || (shard && local) ? JSON.stringify([seq, shard, local]) : null;
}

function later(a, b) {
  if (a.starts_at !== b.starts_at) return a.starts_at > b.starts_at;
  if (!a.source_order || !b.source_order) return false;
  const [seq, shard, local] = JSON.parse(a.source_order);
  const [other, otherShard, otherLocal] = JSON.parse(b.source_order);
  if (seq && other && BigInt(seq) !== BigInt(other)) return BigInt(seq) > BigInt(other);
  return Boolean(shard && shard === otherShard && local && otherLocal && BigInt(local) > BigInt(otherLocal));
}

// Recompute from non-revoked evidence, including previously lifted rules.
export function contactIntervals(rows) {
  const lifts = rows.filter(row => /-(?:lift|allow)$/u.test(row.boundary_type));
  return rows.filter(row => !/-(?:lift|allow)$/u.test(row.boundary_type)).map(row => {
    const lift = lifts.filter(item => item.target_kind === row.target_kind && item.target_key === row.target_key && later(item, row))
      .sort((a, b) => a.starts_at - b.starts_at)[0];
    return { ...row, liftedAt: lift?.starts_at ?? null, until: Math.min(row.expires_at ?? Infinity, lift?.starts_at ?? Infinity) };
  });
}

export function contactBlock(intervals, event, now) {
  const kind = event.proactiveKind;
  if (!kind || event.chatType !== 'private' || ['owner-reminder', 'system-alert'].includes(kind)) return null;
  const material = [event.title, event.text, event.promptText, event.directText, event.reason, event.quote, event.anecdote,
    event.tags, event.videoMaterial, event.requiredUrl, event.output, event.sharedBvid, event.bvid].filter(Boolean).join(' ');
  const video = kind === 'bili-share' || /视频|bilibili\.com\/video|b23\.tv|BV[0-9A-Za-z]{10}/iu.test(material);
  const explicitVideo = kind === 'bili-share' || /bilibili\.com\/video|b23\.tv|BV[0-9A-Za-z]{10}/iu.test(material);
  const since = event.socialSince ?? (event.origin === 'proactive' ? event.sentAt : now) ?? now;
  for (const row of intervals) {
    if (row.starts_at > now || (row.until <= now && since >= row.until)) continue;
    if (row.target_kind === 'all-social') return 'temporary-quiet';
    if (row.target_kind === 'video' && video) return 'channel-ban';
    if (row.target_kind === 'bvid' && material.includes(row.target_key)) return 'video-ban';
    if (row.target_kind === 'topic' && normalize(material).includes(row.target_key)) return 'topic-ban';
    if (explicitVideo && event.origin === 'proactive' && !event.videoMaterial &&
        (row.target_kind === 'topic' || (row.target_kind === 'bvid' && !material.match(videoId)))) return 'unverified-video';
  }
  return null;
}

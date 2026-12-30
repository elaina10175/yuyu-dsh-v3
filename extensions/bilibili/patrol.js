// B 站自主巡航闭环（模块 A）：
// - 按偏好关键词与权重（preferences.like / weights / dislike）选题，热榜仅作补位兜底；
// - 自动排除已看过/已打分/已收藏与近 3 天已推过的 BV；
// - 轻量读懂视频（元信息 + 官方字幕摘录 + 热评）并严守 bili-public 不可信隔离框；
// - 单次结构化拟稿产出：评分(scores.json)、公开随记(whale-diary.md)、可选收藏(favorites.json + actions.sqlite)与最多 1 条主动评论(actions.sqlite + fishGuard)。
import { closeSync, openSync, readSync, fstatSync } from 'node:fs';
import { BVID_RE } from './tools.js';

import { videoRecords } from './records.js';

const DAY_MS = 86_400_000;
const bjDateKey = (ms = Date.now()) => new Date(ms + 8 * 3600_000).toISOString().slice(0, 10);

function fnv1a(text) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function escapeRegExp(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
}

function keywordMatches(haystack, keyword) {
  const kw = String(keyword ?? '').trim();
  if (!kw) return false;
  if (/^[a-z0-9]{1,4}$/iu.test(kw)) {
    return new RegExp(`(?<![a-z0-9])${escapeRegExp(kw)}(?![a-z0-9])`, 'iu').test(haystack);
  }
  return haystack.toLowerCase().includes(kw.toLowerCase());
}

export function collectSeenBvids(storage, nowMs = Date.now()) {
  const seen = new Set();

  // 1. watch-history.jsonl
  try {
    const file = storage.stateFile('watch-history.jsonl');
    const fd = openSync(file, 'r');
    try {
      const size = fstatSync(fd).size;
      const buffer = Buffer.alloc(Math.min(size, 512 * 1024));
      const start = size - buffer.length;
      const count = readSync(fd, buffer, 0, buffer.length, start);
      const lines = buffer.toString('utf8', 0, count).split(/\r?\n/u);
      if (start) lines.shift();
      for (const line of lines.slice(-501)) {
        if (!line.trim()) continue;
        try {
          const row = JSON.parse(line);
          const bv = row?.bvid || row?.bv;
          if (bv) seen.add(String(bv));
        } catch {}
      }
    } finally { closeSync(fd); }
  } catch {}

  for (const name of ['scores.json', 'favorites.json']) {
    for (const row of videoRecords(storage.readState(name, {}))) seen.add(row.bvid);
  }

  // 4. feed-picks.json (最近 3 天推过未看的)
  try {
    const picks = storage.readState('feed-picks.json', { picks: {} }) ?? {};
    const map = picks.picks && typeof picks.picks === 'object' ? picks.picks : {};
    for (const [bv, atStr] of Object.entries(map)) {
      const at = Date.parse(String(atStr ?? 0));
      if (Number.isFinite(at) && nowMs - at < 3 * DAY_MS) seen.add(bv);
    }
  } catch {}

  return seen;
}

export function pickSearchKeywords(preferences = {}, nowMs = Date.now(), count = 2, wakesToday = 0) {
  const likes = [
    ...(Array.isArray(preferences.like) ? preferences.like : []),
    ...(Array.isArray(preferences.keywords) ? preferences.keywords : []),
  ].map(s => String(s ?? '').trim()).filter(Boolean);
  const weights = preferences.weights && typeof preferences.weights === 'object' ? preferences.weights : {};
  const uniq = [];
  const seen = new Set();
  for (const kw of likes) {
    const key = kw.toLowerCase();
    if (seen.has(key)) continue;
    const w = weights[kw] !== undefined ? Number(weights[kw]) : 1;
    if (!Number.isFinite(w) || w <= 0) continue;
    seen.add(key);
    uniq.push({ keyword: kw, weight: w });
  }
  if (!uniq.length) return [];
  const seed = bjDateKey(nowMs);
  // 按日期哈希 + 权重确定性排序，跨天自动轮换不总搜同一个词
  const ranked = uniq
    .map(item => {
      const h = (fnv1a(`${seed}|${item.keyword}`) % 10_000) / 10_000;
      return { ...item, rank: h * 0.65 + Math.min(3, item.weight) * 0.35 };
    })
    .sort((a, b) => b.rank - a.rank);
  const orders = ['totalrank', 'pubdate', 'click', 'dm'];
  const offset = wakesToday % ranked.length;
  return ranked.slice(offset).concat(ranked.slice(0, offset)).slice(0, Math.max(1, count)).map(item => {
    const h = fnv1a(`${seed}|ord|${item.keyword}`);
    return {
      keyword: item.keyword,
      order: orders[h % orders.length],
      page: ((h % 2 + wakesToday) % 6) + 1,
    };
  });
}

export function dislikedVideo(item, preferences = {}) {
  const text = [item.title, item.desc, item.tag, item.upName, item.tname].filter(Boolean).join(' ');
  return Array.isArray(preferences.dislike) && preferences.dislike.some(word => keywordMatches(text, word));
}

export function rankPatrolCandidates(candidates = [], { preferences = {}, seenBvids = new Set(), limit = 3 } = {}) {
  const likes = [
    ...(Array.isArray(preferences.like) ? preferences.like : []),
    ...(Array.isArray(preferences.keywords) ? preferences.keywords : []),
  ].map(s => String(s ?? '').trim()).filter(Boolean);
  const weights = preferences.weights && typeof preferences.weights === 'object' ? preferences.weights : {};

  const dedup = new Map();
  for (const item of candidates) {
    const bvid = String(item?.bvid ?? '').trim();
    if (!bvid || !BVID_RE.test(bvid) || seenBvids.has(bvid) || dedup.has(bvid)) continue;
    const haystack = [item.title, item.desc, item.tag, item.upName].filter(Boolean).join(' ');
    if (dislikedVideo(item, preferences)) continue;
    let prefScore = 0;
    for (const kw of likes) {
      if (!keywordMatches(haystack, kw)) continue;
      const w = weights[kw] !== undefined ? Number(weights[kw]) : 1;
      if (Number.isFinite(w) && w > 0) prefScore += 4 * Math.min(3, w);
    }
    const dmBoost = Math.log10(1 + Math.max(0, Number(item.danmaku ?? 0))) * 2;
    const sourceBoost = item._fromPrefSearch ? 3 : 0;
    dedup.set(bvid, { ...item, _rankScore: prefScore + dmBoost + sourceBoost });
  }
  return [...dedup.values()]
    .sort((a, b) => b._rankScore - a._rankScore)
    .slice(0, Math.max(1, limit));
}

function recordFeedPicks(storage, bvids, nowMs) {
  if (!bvids.length) return;
  const cur = storage.readState('feed-picks.json', { version: 1, picks: {} }) ?? {};
  const picks = cur.picks && typeof cur.picks === 'object' ? { ...cur.picks } : {};
  const iso = new Date(nowMs).toISOString();
  for (const bv of bvids) picks[bv] = iso;
  // 清理超过 14 天的旧记录
  for (const [bv, atStr] of Object.entries(picks)) {
    const t = Date.parse(String(atStr ?? 0));
    if (Number.isFinite(t) && nowMs - t > 14 * DAY_MS) delete picks[bv];
  }
  storage.writeState('feed-picks.json', { version: 1, updatedAt: iso, picks });
}

export async function runPatrol({
  storage,
  tools,
  boundary,
  cfg,
  now = Date.now,
  signal = null,
  checkCanPost = () => true,
  checkCanRead = () => true,
} = {}) {
  const at = now();
  const today = bjDateKey(at);
  const maxVideos = Math.max(1, Math.min(5, Number(cfg?.fileCfg?.night?.maxVideos ?? 3)));
  const inspectCap = Math.min(3, maxVideos);
  const preferences = cfg?.fileCfg?.preferences ?? {};
  const seenBvids = collectSeenBvids(storage, at);

  const pool = [];
  let fetchError = null;

  // 1. 按偏好关键词搜索视频（WBI）
  const night = storage.readState('whale-night.json', {}) ?? {};
  const round = night.date === today ? Math.max(0, Math.trunc(night.wakes) || 0) : 0;
  const queries = typeof tools.searchVideos === 'function' ? pickSearchKeywords(preferences, at, 2, round) : [];
  for (const q of queries) {
    if (signal?.aborted || !checkCanRead()) break;
    const res = await tools.searchVideos({ keyword: q.keyword, page: q.page, order: q.order, reqSignal: signal }).catch(() => ({ ok: false, items: [] }));
    if (res?.ok && Array.isArray(res.items)) {
      for (const item of res.items.slice(0, 6)) pool.push({ ...item, _fromPrefSearch: true });
    }
  }

  // 2. 候选不足时用热门榜补位兜底（兼容无偏好或极简测试 mock）
  const prefRanked = rankPatrolCandidates(pool, { preferences, seenBvids, limit: inspectCap });
  if (checkCanRead() && prefRanked.length < inspectCap && typeof tools.fetchFeedVideos === 'function') {
    const feed = await tools.fetchFeedVideos({ limit: Math.min(8, Math.max(maxVideos, 5)), reqSignal: signal });
    if (!feed?.ok && !pool.length) {
      return { ok: false, error: feed?.error || 'B 站巡航拉取视频失败' };
    }
    if (feed?.ok && Array.isArray(feed.items)) {
      for (const item of feed.items) pool.push(item);
    } else if (!feed?.ok) {
      fetchError = feed?.error ?? null;
    }
  }

  const selected = rankPatrolCandidates(pool, { preferences, seenBvids, limit: inspectCap });
  if (!selected.length) {
    return { ok: !fetchError, error: fetchError, videos: [], scored: 0, favorited: 0, commented: 0 };
  }

  recordFeedPicks(storage, selected.map(v => v.bvid), at);

  // 3. 轻量读懂候选视频（元信息 + 字幕摘录 + 热评）并记入观看历史
  const briefs = [];
  for (const cand of selected) {
    if (signal?.aborted || !checkCanRead()) break;
    let brief = null;
    if (typeof tools.fetchVideoBrief === 'function') {
      const res = await tools.fetchVideoBrief(cand.bvid, { reqSignal: signal }).catch(() => null);
      if (res?.ok && res.video) {
        brief = { ...cand, ...res.video, subtitleExcerpt: res.subtitleExcerpt || '', topComments: res.topComments || [] };
      }
    }
    const merged = brief ?? cand;
    if (dislikedVideo(merged, preferences)) continue;
    briefs.push(merged);
    tools.recordWatchHistory?.(merged);
  }

  let scored = 0;
  let favorited = 0;
  let favoriteAttempted = false;
  let commented = 0;

  // 4. 经 bili-public 边界做一次结构化打分 + 随记 + 可选收藏 + 最多 1 条主动评论
  if (briefs.length && typeof boundary?.draftPatrolReview === 'function' && !signal?.aborted && checkCanRead()) {
    const draft = await boundary.draftPatrolReview({
      videos: briefs,
      preferences,
      interactEnabled: cfg?.interactEnabled !== false,
      signal,
    }).catch(() => ({ ok: false }));

    if (draft?.ok) {
      const byBvid = new Map(briefs.map(v => [v.bvid, v]));
      for (const rev of draft.reviews ?? []) {
        const video = byBvid.get(rev.bvid);
        if (!video) continue;
        try {
          tools.recordScore?.({ bvid: video.bvid, score: rev.score, reason: rev.reason, title: video.title });
          scored++;
        } catch {}
        if (rev.diary || rev.reason) {
          tools.appendPublicDiary?.({
            date: today,
            title: video.title,
            bvid: video.bvid,
            score: rev.score,
            text: rev.diary || rev.reason,
          });
        }
        if (!favoriteAttempted && (storage.actions?.counts?.().unknown ?? 0) === 0 && rev.favorite && rev.favoriteReason && cfg?.interactEnabled !== false && checkCanPost() && typeof tools.favoriteVideo === 'function') {
          favoriteAttempted = true;
          const favRes = await tools.favoriteVideo({
            bvid: video.bvid,
            aid: video.aid,
            title: video.title,
            upName: video.upName,
            reason: rev.favoriteReason,
            checkCanPost,
            reqSignal: signal,
          }).catch(() => ({ ok: false }));
          if (favRes?.ok) favorited++;
        }
      }

      const hasPendingUnknown = (storage.actions?.counts?.().unknown ?? 0) > 0;
      if (
        draft.comment?.bvid
        && draft.comment?.message
        && cfg?.interactEnabled !== false
        && !hasPendingUnknown
        && checkCanPost()
        && typeof tools.postComment === 'function'
      ) {
        const video = byBvid.get(draft.comment.bvid);
        if (video?.aid) {
          const posted = await tools.postComment({
            oid: video.aid,
            type: 1,
            bvid: video.bvid,
            upMid: video.upMid,
            message: draft.comment.message,
            kind: 'comment',
            intentId: `patrol:${today}:${video.bvid}`,
            checkCanPost,
            reqSignal: signal,
          }).catch(() => ({ ok: false }));
          if (posted?.ok) {
            commented++;
            tools.appendWhaleLog?.({
              kind: 'patrol-comment',
              target: `BV:${video.bvid}`,
              note: draft.comment.message.slice(0, 100),
            });
          }
        }
      }
    }
  }

  return {
    ok: true,
    videos: briefs,
    scored,
    favorited,
    commented,
  };
}

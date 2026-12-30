// B 站每日四类定时动态（模块 C）：
// - 四类（best 8:00 / game 12:00 / anime 16:00 / gaming 20:00）全自然口吻，不拼接任何固定模板前缀，禁止 @ 提及；
// - 复用现有 bili.config.json 的 dynamics 配置与 daily-dynamic.json / game-rotation.json / dyn-kinds.json；
// - 优先转发视频 AV 动态挂视频卡片，找不到则回退 WBI 文字+链接，全走 actions.sqlite 防重发与 bili-public 边界。
import { BVID_RE } from './tools.js';

import { videoRecords, publicRecord, timeMs } from './records.js';
import { readAccountState, GAMES, nextGameIndex } from './dynamic-state.js';
import { dislikedVideo } from './patrol.js';

const DAY_MS = 86_400_000;
const bjDateKey = (ms = Date.now()) => new Date(ms + 8 * 3600_000).toISOString().slice(0, 10);
const bjHourFloat = (ms = Date.now()) => {
  const d = new Date(ms + 8 * 3600_000);
  return d.getUTCHours() + d.getUTCMinutes() / 60;
};

const KIND_ORDER = ['best', 'game', 'anime', 'gaming'];
const DEFAULT_SLOTS = { best: 8, game: 12, anime: 16, gaming: 20 };
const KIND_META = {
  best: { label: '今日高分视频', minLen: 50, maxLen: 120, days: 0, minPlay: 0 },
  game: { label: '游戏 AI 二创', minLen: 60, maxLen: 200, days: 21, minPlay: 2000 },
  anime: { label: '动漫杂谈/新番', minLen: 60, maxLen: 200, days: 14, minPlay: 5000 },
  gaming: { label: '单机/游戏区', minLen: 60, maxLen: 200, days: 14, minPlay: 5000 },
};

function latestDynamicAtMs(dailyState = {}) {
  let latest = 0;
  for (const row of Object.values(dailyState)) {
    const ms = timeMs(row?.at);
    if (Number.isFinite(ms) && ms > latest) latest = ms;
  }
  return latest;
}

function postedBvids(dailyState, nowMs) {
  const cutoff = bjDateKey(nowMs - 29 * DAY_MS);
  const set = new Set(Object.entries(dailyState.recentBvids ?? {}).filter(([, day]) => day >= cutoff).map(([bv]) => bv));
  for (const row of Object.values(dailyState)) {
    const bv = row?.bvid || row?.bv;
    if (bv && (!row.date || row.date >= cutoff)) set.add(String(bv));
  }
  return set;
}

/**
 * 判断当前北京时间是否命中某类待发动态（一次最多返回 1 类）。
 */
export function pickDueDynamicKind({ cfg, dailyState = {}, nowMs = Date.now(), forcedKind = null, force = false } = {}) {
  const dynCfg = cfg?.fileCfg?.dynamics ?? {};
  if (!force && dynCfg.enabled === false) return { due: false, reason: 'disabled' };
  const gapMin = Math.max(0, Number(dynCfg.gapMin ?? 30));
  const lastAt = latestDynamicAtMs(dailyState);
  if (!force && gapMin > 0 && lastAt && nowMs - lastAt < gapMin * 60_000) {
    return { due: false, reason: 'gap-cooldown' };
  }

  const today = bjDateKey(nowMs);
  const hour = bjHourFloat(nowMs);
  const kindsCfg = dynCfg.kinds && typeof dynCfg.kinds === 'object' ? dynCfg.kinds : {};

  if (forcedKind) {
    if (!KIND_ORDER.includes(forcedKind)) return { due: false, reason: 'invalid-kind' };
    if (!force && dailyState[forcedKind]?.date === today) return { due: false, reason: 'already-posted' };
    return { due: true, kind: forcedKind, kindCfg: kindsCfg[forcedKind] ?? {} };
  }

  const slots = KIND_ORDER.map(k => ({
    kind: k,
    cfg: kindsCfg[k] ?? {},
    slot: String(kindsCfg[k]?.slot ?? '').trim() !== '' && Number.isFinite(Number(kindsCfg[k]?.slot)) ? Number(kindsCfg[k].slot) : DEFAULT_SLOTS[k],
  })).sort((a, b) => a.slot - b.slot);

  for (let i = 0; i < slots.length; i++) {
    const cur = slots[i];
    const nextSlot = i + 1 < slots.length ? slots[i + 1].slot : 24;
    if (cur.cfg.enabled === false) continue;
    if (dailyState[cur.kind]?.date === today) continue;
    if (hour >= cur.slot && hour < nextSlot) {
      return { due: true, kind: cur.kind, kindCfg: cur.cfg };
    }
  }
  return { due: false, reason: 'not-in-slot' };
}

function pickBestScoredVideo(storage, excludeBvids, nowMs) {
  const scores = videoRecords(storage.readState('scores.json', {})).filter(publicRecord);
  const today = bjDateKey(nowMs);
  const yesterday = bjDateKey(nowMs - DAY_MS);
  for (const day of [today, yesterday]) {
    const rows = scores.filter(row => row.date === day);
    const sorted = rows
      .map(r => ({ bvid: String(r?.bvid || r?.bv || ''), score: Number(r?.score ?? -1), reason: String(r?.reason ?? ''), title: String(r?.title ?? '') }))
      .filter(r => BVID_RE.test(r.bvid) && Number.isFinite(r.score) && !excludeBvids.has(r.bvid))
      .sort((a, b) => b.score - a.score);
    if (sorted.length) return sorted[0];
  }
  return null;
}

async function pickSearchCandidate(kind, { storage, tools, preferences, excludeBvids, nowMs, reqSignal }) {
  if (typeof tools.searchVideos !== 'function') return null;
  const meta = KIND_META[kind];
  let gameName = null;
  let queries = [];
  if (kind === 'game') {
    const rot = readAccountState(storage, 'game-rotation.json', tools.getSelfMid?.());
    const idx = nextGameIndex(rot.i);
    gameName = GAMES[idx];
    queries = [`${gameName} AI 二创`, `${gameName} AI 动画`];
  } else if (kind === 'anime') {
    queries = ['新番 杂谈', '动漫 杂谈 推荐'];
  } else if (kind === 'gaming') {
    queries = ['独立游戏 评测', '单机游戏 杂谈'];
  }

  const minPubSec = meta.days > 0 ? Math.floor((nowMs - meta.days * DAY_MS) / 1000) : 0;
  for (const keyword of queries) {
    const res = await tools.searchVideos({ keyword, page: 1, order: 'totalrank', reqSignal }).catch(() => ({ ok: false, items: [] }));
    if (!res?.ok || !Array.isArray(res.items)) continue;
    const picked = res.items
      .filter(v => BVID_RE.test(v.bvid) && !excludeBvids.has(v.bvid) && !dislikedVideo(v, preferences))
      .filter(v => (!minPubSec || !v.pubdate || v.pubdate >= minPubSec) && (v.play >= meta.minPlay || v.play === 0))
      .filter(v => !/影视解说|电视剧|短剧解说/u.test(`${v.title} ${v.tag}`))
      .sort((a, b) => (b.play + b.danmaku * 5) - (a.play + a.danmaku * 5))[0];
    if (picked) return { ...picked, gameName };
  }
  return null;
}

export async function runDailyDynamic({
  storage,
  tools,
  boundary,
  cfg,
  forcedKind = null,
  force = false,
  dry = false,
  now = Date.now,
  signal = null,
  checkCanPost = () => true,
} = {}) {
  const at = now();
  const today = bjDateKey(at);
  if (!dry && cfg?.interactEnabled === false) return { ok: true, skipped: true, reason: 'silent-mode' };
  if (!dry && (storage.actions?.counts?.().unknown ?? 0) > 0) return { ok: true, skipped: true, reason: 'pending-unknown' };

  const dailyState = readAccountState(storage, 'daily-dynamic.json', tools.getSelfMid?.());
  let due = pickDueDynamicKind({ cfg, dailyState, nowMs: at, forcedKind, force: force || dry });
  if (dry && !due.due && !forcedKind) {
    const hour = bjHourFloat(at);
    const fallbackKind = hour >= 20 ? 'gaming' : hour >= 16 ? 'anime' : hour >= 12 ? 'game' : 'best';
    due = pickDueDynamicKind({ cfg, dailyState, nowMs: at, forcedKind: fallbackKind, force: true });
  }
  if (!due.due) return { ok: true, skipped: true, reason: due.reason };

  const kind = due.kind;
  const kindCfg = due.kindCfg ?? {};
  const meta = KIND_META[kind];
  const exclude = postedBvids(dailyState, at);

  let cand = null;
  if (kind === 'best') {
    cand = pickBestScoredVideo(storage, exclude, at);
  } else {
    cand = await pickSearchCandidate(kind, { storage, tools, preferences: cfg.fileCfg?.preferences, excludeBvids: exclude, nowMs: at, reqSignal: signal });
  }
  if (!cand?.bvid) return { ok: true, skipped: true, reason: 'no-candidate', kind };

  if (!checkCanPost()) return { ok: true, skipped: true, reason: 'stopped-or-account-changed', kind };
  let video = cand;
  let subtitleExcerpt = '';
  let topComments = [];
  if (typeof tools.fetchVideoBrief === 'function') {
    const brief = await tools.fetchVideoBrief(cand.bvid, { reqSignal: signal }).catch(() => null);
    if (brief?.ok && brief.video) {
      video = { ...cand, ...brief.video };
      subtitleExcerpt = brief.subtitleExcerpt || '';
      topComments = brief.topComments || [];
    }
  }

  if (typeof boundary?.draftPublicReply !== 'function') {
    return { ok: true, skipped: true, reason: 'llm-unavailable', kind };
  }

  const minLen = Math.max(30, Number(kindCfg.minLen ?? meta.minLen));
  const maxLen = Math.max(minLen + 20, Math.min(260, Number(kindCfg.maxLen ?? meta.maxLen)));
  const stat = video.stat ?? {};
  const material = [
    `类别：${meta.label}${cand.gameName ? `（${cand.gameName}）` : ''}`,
    `BV=${video.bvid} 标题=${video.title} UP=${video.upName || '?'}`,
    `数据：播放 ${stat.view ?? video.play ?? 0} / 赞 ${stat.like ?? 0} / 币 ${stat.coin ?? 0}`,
    cand.score != null ? `你的打分：${cand.score}/20（${cand.reason || '无'}）` : '',
    video.desc ? `简介：${video.desc.slice(0, 220)}` : '',
    subtitleExcerpt ? `字幕摘录：${subtitleExcerpt.slice(0, 480)}` : '',
    topComments.length ? `热评：${topComments.slice(0, 3).map(c => `${c.uname}：${c.message}`).join(' | ')}` : '',
  ].filter(Boolean).join('\n');

  if (!checkCanPost() || dislikedVideo(video, cfg.fileCfg?.preferences)) return { ok: true, skipped: true, reason: 'no-candidate', kind };
  const draft = await boundary.draftPublicReply({
    kind: `daily-${kind}`,
    untrustedMaterial: material,
    maxChars: maxLen,
    maxMaterialChars: 1400,
    instruction: [
      `请用羽羽自然的第一人称口吻，为这条 B 站视频写一条公开动态推荐（约 ${minLen}–${maxLen} 字）。`,
      '硬要求：1) 不要加任何固定栏目开头或【】前缀，直接像真人随手分享一样开口；2) 面向所有关注者，禁止 @ 任何人、禁止只对主人说话的口吻；3) 不要贴链接（系统会挂视频卡片）；4) 如果视频不适合公开推荐，只输出 [SKIP]。',
    ].join('\n'),
    signal,
  }).catch(() => ({ ok: false }));

  if (!draft?.ok) return { ok: false, error: draft?.error || '动态拟稿失败', kind };
  if (draft.skipped || !draft.text) return { ok: true, skipped: true, reason: 'model-skip', kind };
  if (!checkCanPost()) return { ok: true, skipped: true, reason: 'stopped-or-account-changed', kind };

  // 严格不加任何固定前缀，直接发送自然正文；若模型仍意外带出栏目【】前缀且剩余正文充足则自动剥离
  const prefixes = [kindCfg.prefix, `【${meta.label}】`].filter(Boolean);
  let cleanText = draft.text.trim();
  if (cleanText.includes('@')) return { ok: true, skipped: true, reason: 'mention-forbidden-in-dynamic', kind };
  for (const prefix of prefixes) {
    if (cleanText.startsWith(prefix)) { cleanText = cleanText.slice(prefix.length).trim(); break; }
  }
  if (!cleanText) return { ok: true, skipped: true, reason: 'empty-draft', kind };

  if (dry) {
    let previewCard = false;
    try {
      const checkDry = await tools.postDynamic({
        text: cleanText,
        bvid: video.bvid,
        upMid: video.upMid || '',
        kind,
        intentId: `daily:${today}:${kind}`,
        game: cand.gameName,
        score: cand.score,
        allowTextFallback: true,
        dry: true,
        reqSignal: signal,
      });
      previewCard = Boolean(checkDry?.card);
    } catch {}
    return {
      ok: true,
      dry: true,
      posted: false,
      kind,
      label: meta.label,
      bvid: video.bvid,
      title: video.title || '',
      upName: video.upName || '',
      game: cand.gameName ?? null,
      score: cand.score ?? null,
      card: previewCard,
      text: cleanText,
      provider: draft.provider || '',
      model: draft.model || '',
    };
  }

  const posted = await tools.postDynamic({
    text: cleanText,
    bvid: video.bvid,
    upMid: video.upMid || '',
    kind,
    intentId: `daily:${today}:${kind}`,
    game: cand.gameName,
    score: cand.score,
    checkCanPost,
    allowTextFallback: true,
    reqSignal: signal,
  });

  if (posted?.duplicate && posted.action?.status === 'confirmed') {
    tools.syncConfirmedDynamicState(posted.action);
    return { ok: true, skipped: true, reason: 'already-posted', kind };
  }
  if (!posted?.ok) {
    return {
      ok: false,
      kind,
      ...(posted?.unknown ? { unknown: true } : {}),
      ...(posted?.duplicate ? { duplicate: true } : {}),
      error: posted?.error || '动态发布未完成',
    };
  }

  tools.appendWhaleLog?.({
    kind: 'daily-dynamic',
    target: `BV:${video.bvid}`,
    note: `${kind}动态：${cleanText.slice(0, 100)}`,
  });

  return {
    ok: true,
    posted: true,
    kind,
    label: meta.label,
    bvid: video.bvid,
    title: video.title || '',
    card: posted.card === true,
    dynId: posted.receiptId || '',
    text: cleanText,
    provider: draft.provider || '',
    model: draft.model || '',
  };
}

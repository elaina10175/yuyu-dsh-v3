// B 站站内工具集：
// - 见闻/动态/视频详情/评论与 @ 收件箱（19 位动态 ID 优先从 uri 精确提取防精度丢失）；
// - 评论/回复/搭话/点赞/动态发布全部受 actions.sqlite 前置落账 + 额度闸门 + 鱼群保护约束；
// - 超时/失联标记为 unknown，提供 verifyUnknownAction 向 B 站复核平台真实状态，绝不盲目重发；
// - 严格单向使用 yuyu 凭据执行站内写动作，owner 凭据仅可用于只读偏好抓取。
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { biliFetch } from '../../src/bili/bili-http.js';
import { cookieHeaderOf } from './auth.js';
import { validatePublicDraft } from './public-boundary.js';

import { videoRecords, timeMs, publicRecord } from './records.js';
import { applyConfirmedDynamic, syncDailyDynamic } from './dynamic-state.js';

const commentFlights = new Set();
const normalizedText = text => String(text ?? '').normalize('NFC').replace(/\s+/gu, ' ').trim();
const dynamicId = value => /^[1-9]\d*$/u.test(exactId(value)) ? exactId(value) : '';
const writeRevoked = () => ({ ok: false, skipped: true, reason: 'stopped-or-account-changed', error: '运行许可或账号已变更' });

const API = 'https://api.bilibili.com';
const VC_API = 'https://api.vc.bilibili.com';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
export const BVID_RE = /\bBV[0-9A-Za-z]{10}\b/u;
const WBI_MIXIN_KEY_ENC_TAB = [
  46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35,
  27, 43, 5, 49, 33, 9, 42, 19, 29, 28, 14, 39, 12, 38, 41, 13,
  37, 48, 7, 16, 24, 55, 40, 61, 26, 17, 0, 1, 60, 51, 30, 4,
  22, 25, 54, 21, 56, 59, 6, 63, 57, 62, 11, 36, 20, 34, 44, 52,
];
const WBI_CACHE_TTL_MS = 30 * 60_000;
const DAY_MS = 86_400_000;

function signWbiParams(params, mixinKey, nowSec = Math.floor(Date.now() / 1000)) {
  const signed = { ...params, wts: String(nowSec) };
  const query = Object.keys(signed)
    .sort()
    .map(key => {
      const value = String(signed[key] ?? '').replace(/[!'()*]/gu, '');
      return `${encodeURIComponent(key)}=${encodeURIComponent(value)}`;
    })
    .join('&');
  const wRid = createHash('md5').update(query + mixinKey).digest('hex');
  return `${query}&w_rid=${wRid}`;
}

function stripHtml(value) {
  return String(value ?? '').replace(/<[^>]+>/gu, '').replace(/\s+/gu, ' ').trim();
}

export function inferFavoriteKind(reason) {
  const r = String(reason ?? '');
  if (/学|教程|怎么|原理|工具|插件|做法/u.test(r)) return '想学';
  if (/再看|好笑|治愈|震撼|好听|想看第二遍|重看/u.test(r)) return '想再看';
  if (/鱼|鲸|拟人|我自己|人格|AI 人|桌宠/u.test(r)) return '和我有关';
  if (/提|引用|日记|分享里|以后说/u.test(r)) return '以后要提';
  return '其他';
}

const bjDateKey = (ms = Date.now()) => new Date(ms + 8 * 3600_000).toISOString().slice(0, 10);

export function idFromUri(uri) {
  const m = /(?:t\.bilibili\.com|bilibili\.com\/opus)\/(\d{6,22})/u.exec(String(uri ?? ''));
  return m ? m[1] : '';
}

function exactId(val) {
  if (typeof val === 'string') return val.trim();
  if (typeof val === 'number') return Number.isSafeInteger(val) ? String(val) : '';
  return String(val ?? '').trim();
}

export function replyCoordinates({ root, sourceId, targetId } = {}) {
  const threadRoot = exactId(root);
  const source = exactId(sourceId);
  const target = exactId(targetId);
  const parent = source || target;
  const rootId = (threadRoot && threadRoot !== '0')
    ? threadRoot
    : (target && target !== '0' ? target : parent);
  return { root: rootId, parent, sourceId: source, targetId: target };
}

function normFishName(value) {
  return String(value ?? '')
    .replace(/[\u200B-\u200D\uFEFF]/gu, '')
    .replace(/[\s_\-—·.。,，!！?？~～]+$/gu, '')
    .replace(/[0-9０-９]+$/gu, '')
    .replace(/\s+/gu, '')
    .toLowerCase();
}

export function isFishAccount(comment, fishConfig = {}) {
  if (!comment || fishConfig.enabled === false) return false;
  const mid = String(comment.mid ?? comment.member?.mid ?? '');
  const exemptMids = Array.isArray(fishConfig.exemptMids) ? fishConfig.exemptMids.map(String) : [];
  if (mid && exemptMids.includes(mid)) return false;
  const extraMids = Array.isArray(fishConfig.extraFishMids) ? fishConfig.extraFishMids.map(String) : [];
  if (mid && extraMids.includes(mid)) return true;
  const name = normFishName(comment.uname ?? comment.member?.uname ?? '');
  if (!name) return false;
  const exemptNames = Array.isArray(fishConfig.exemptNames) ? fishConfig.exemptNames.map(normFishName) : [];
  if (exemptNames.includes(name)) return false;
  const prefixes = Array.isArray(fishConfig.namePrefixes) ? fishConfig.namePrefixes : [];
  const contains = Array.isArray(fishConfig.nameContains) ? fishConfig.nameContains : ['肥鱼'];
  const suffixes = Array.isArray(fishConfig.nameSuffixes) ? fishConfig.nameSuffixes : ['肥鱼', 'fish', '鱼'];
  if (prefixes.some(k => { const n = normFishName(k); return n && name.startsWith(n); })) return true;
  if (contains.some(k => { const n = normFishName(k); return n && name.includes(n); })) return true;
  return suffixes.some(k => { const n = normFishName(k); return n && name.endsWith(n); });
}

export function assessFishFlood({ topLevel = [], config = {}, selfMid = '', ownerMid = '' } = {}) {
  const sampleSize = Math.max(5, Math.min(100, Number(config.sampleSize) || 40));
  const maxFishTopLevel = Math.max(1, Number(config.maxFishTopLevel) || 3);
  const maxFishMids = Math.max(1, Number(config.maxFishMids) || 3);
  const maxFishRatio = Number.isFinite(Number(config.maxFishRatio)) ? Number(config.maxFishRatio) : 0.4;
  const minSample = Math.max(2, Number(config.minSample) || 8);
  const exempt = new Set([String(selfMid || ''), String(ownerMid || '')].filter(Boolean));
  const sample = topLevel.slice(0, sampleSize);
  const fishRoots = sample.filter(c => !exempt.has(String(c.mid ?? '')) && isFishAccount(c, config));
  const fishMids = new Set(fishRoots.map(c => String(c.mid || c.uname)).filter(Boolean));
  const total = sample.length;
  const ratio = total ? fishRoots.length / total : 0;
  const flooded = config.enabled !== false && (
    fishRoots.length >= maxFishTopLevel
    || fishMids.size >= maxFishMids
    || (total >= minSample && ratio >= maxFishRatio)
  );
  const gatherTarget = flooded && config.gatherEnabled !== false
    ? fishRoots.slice().sort((a, b) => (Number(a.rcount) || 0) - (Number(b.rcount) || 0) || (Number(b.ctime) || 0) - (Number(a.ctime) || 0))[0] ?? null
    : null;
  return {
    enabled: config.enabled !== false,
    flooded,
    totalSample: total,
    fishTopLevel: fishRoots.length,
    fishMids: fishMids.size,
    fishRatio: ratio,
    gatherTarget,
  };
}

export function createBiliTools({ storage, auth, getEffectiveConfig = null, fetchImpl = biliFetch, now = Date.now, signal } = {}) {
  function readEffective() {
    if (typeof getEffectiveConfig === 'function') return getEffectiveConfig();
    const cfg = storage.readSettings();
    return {
      fileCfg: cfg,
      interactEnabled: cfg.interact?.enabled !== false,
      fishGuardEnabled: cfg.fishGuard?.enabled !== false,
      limits: {
        ...cfg.limits,
        daily: Number(cfg.limits?.daily ?? 30),
        replyDaily: Number(cfg.limits?.replyDaily ?? 50),
        taDaily: Number(cfg.limits?.taDaily ?? 15),
      },
    };
  }

  function quotaLog() {
    const data = storage.readState('quota.json', { log: [] });
    return Array.isArray(data?.log) ? data.log : [];
  }

  function appendQuotaLog(entry) {
    const data = storage.readState('quota.json', { log: [] }) ?? {};
    const log = Array.isArray(data.log) ? [...data.log, entry] : [entry];
    // 保留近 60 天账本记录，避免无限膨胀
    const cutoff = now() - 60 * 86_400_000;
    const pruned = log.filter(row => {
      const t = Date.parse(row?.at ?? 0);
      return !Number.isFinite(t) || t >= cutoff;
    });
    storage.writeState('quota.json', { ...data, log: pruned });
  }

  function quotaToday() {
    const day = bjDateKey(now());
    const rows = quotaLog().filter(x => x?.at && bjDateKey(Date.parse(x.at) || 0) === day);
    const auto = rows.filter(x => x?.type === 'comment' && x?.auto && !x?.share);
    return {
      date: day,
      total: rows.length,
      comment: auto.filter(x => !x?.reply).length,
      reply: auto.filter(x => Boolean(x?.reply) && !x?.ta && !x?.mine).length,
      ta: auto.filter(x => Boolean(x?.reply) && Boolean(x?.ta)).length,
      share: rows.filter(x => Boolean(x?.share)).length,
    };
  }

  function checkQuotaGate({ kind = 'comment', bvid = '', upMid = '', parent = '' } = {}) {
    const eff = readEffective();
    const cfg = eff.fileCfg ?? storage.readSettings();
    const limits = { ...(cfg.limits ?? {}), ...(eff.limits ?? {}) };
    const all = quotaLog();
    const auto = all.filter(x => x?.type === 'comment' && x?.auto && !x?.share);
    const at = now();
    const usage = quotaToday();

    const globalMin = Number(limits.globalMin ?? 2);
    const lastAt = auto.reduce((max, x) => Math.max(max, Date.parse(x?.at ?? 0) || 0), 0);
    if (globalMin > 0 && lastAt && at - lastAt < globalMin * 60_000) {
      return { ok: false, reason: 'cooldown', error: `距上一条站内发言不足 ${globalMin} 分钟` };
    }

    const capKey = kind === 'reply' ? 'replyDaily' : kind === 'ta' ? 'taDaily' : 'daily';
    const used = kind === 'reply' ? usage.reply : kind === 'ta' ? usage.ta : usage.comment;
    const cap = Number(limits[capKey] ?? 30);
    if (cap >= 0 && used >= cap) {
      return { ok: false, reason: 'quota', error: `今日 ${kind} 额度已满（${used}/${cap}）` };
    }

    if ((kind === 'reply' || kind === 'ta') && parent) {
      const perThreadMin = Number(limits.perThreadMin ?? 1440);
      if (perThreadMin > 0) {
        const dup = all.find(x => String(x?.parent ?? '') === String(parent) && at - (Date.parse(x?.at ?? 0) || 0) < perThreadMin * 60_000);
        if (dup) return { ok: false, reason: 'thread-cooldown', error: '该评论冷却期内已回复过' };
      }
    }
    if (kind === 'comment') {
      const perVideoMin = Number(limits.perVideoMin ?? 60);
      if (bvid && perVideoMin > 0) {
        const dup = all.find(x => String(x?.target ?? '') === `BV:${bvid}` && at - (Date.parse(x?.at ?? 0) || 0) < perVideoMin * 60_000);
        if (dup) return { ok: false, reason: 'video-cooldown', error: '同一视频冷却期内已评论过' };
      }
      const perUpMin = Number(limits.perUpMin ?? 10);
      if (upMid && perUpMin > 0) {
        const dup = all.find(x => String(x?.up ?? '') === String(upMid) && at - (Date.parse(x?.at ?? 0) || 0) < perUpMin * 60_000);
        if (dup) return { ok: false, reason: 'up-cooldown', error: '同一 UP 主冷却期内已评论过' };
      }
    }
    return { ok: true, used, cap };
  }

  let wbiCache = null; // { mixinKey, expiresAt }
  let wbiFlight = null;
  let defaultFavFolderId = null;

  function writeGuard(cred, checkCanPost, reqSignal) {
    const generation = auth.getCredentialGeneration?.('yuyu');
    return () => {
      const current = auth.getYuyuCredentials();
      return Boolean(cred?.mid && current?.mid === cred.mid && current?.sessdata === cred.sessdata
        && current?.bili_jct === cred.bili_jct && generation === auth.getCredentialGeneration?.('yuyu')
        && !signal?.aborted && !reqSignal?.aborted && readEffective().interactEnabled !== false
        && (!checkCanPost || checkCanPost()));
    };
  }

  function syncConfirmedDynamicState(action, receiptId = action?.receiptId) {
    const account = auth.readAccountSummary?.('yuyu');
    const activeMid = account?.mid;
    if (action?.actionType === 'dynamic' && action.status === 'confirmed' && !action.payload?.selfMid) {
      const signedInAt = Date.parse(account?.savedAt);
      const sameAccount = action.account === 'yuyu:' + activeMid || (action.account === 'yuyu'
        && account?.configured && signedInAt <= action.createdAt);
      if (activeMid && sameAccount && action.intentId?.startsWith('daily:') && action.payload?.kind) {
        syncDailyDynamic(storage, action, '', activeMid, activeMid);
      }
      return;
    }
    applyConfirmedDynamic(storage, action, receiptId, activeMid);
  }

  async function apiRequest(route, {
    baseUrl = API,
    method = 'GET',
    params = null,
    signedQuery = null,
    form = null,
    jsonBody = null,
    cred = null,
    authRequired = false,
    guard = null,
    credGen = cred?.generation ?? auth.getCredentialGeneration?.('yuyu'),
    includeDataOnError = false,
    referer = 'https://www.bilibili.com/',
    origin = 'https://www.bilibili.com',
    timeoutMs = 10_000,
    reqSignal = null,
  } = {}) {
    const url = new URL(route, baseUrl);
    if (signedQuery) url.search = signedQuery;
    else if (params) url.search = new URLSearchParams(params).toString();
    const cookie = cookieHeaderOf(cred);
    const headers = {
      'user-agent': UA,
      referer,
      accept: 'application/json',
      ...(cookie ? { cookie } : {}),
    };
    let body;
    if (method === 'POST' && jsonBody !== null) {
      headers['content-type'] = 'application/json';
      headers.origin = origin;
      body = typeof jsonBody === 'string' ? jsonBody : JSON.stringify(jsonBody);
    } else if (method === 'POST' && form) {
      headers['content-type'] = 'application/x-www-form-urlencoded';
      headers.origin = origin;
      body = new URLSearchParams(form);
    }
    const deadline = AbortSignal.timeout(timeoutMs);
    const signals = [deadline, signal, reqSignal].filter(Boolean);
    const merged = signals.length > 1 ? AbortSignal.any(signals) : deadline;
    try {
      if (guard && !guard()) return writeRevoked();
      const res = await fetchImpl(url, { method, headers, body, redirect: 'error', signal: merged });
      if (!res.ok) return { ok: false, httpStatus: res.status, ambiguous: res.status >= 500, error: `B 站 HTTP ${res.status}` };
      const json = await res.json();
      if (!Number.isFinite(json?.code)) return { ok: false, ambiguous: true, error: 'B 站回执缺少有效 code' };
      if (json.code === 0) {
        if (authRequired && cred) auth.markAuthValid?.('yuyu', credGen);
        return { ok: true, data: json.data };
      }
      if (json?.code === -101 && cred) {
        auth.markAuthExpired?.('yuyu', '羽羽 B 站账号登录态已过期（code=-101），请重新扫码登录', credGen);
      }
      return {
        ok: false,
        code: json?.code,
        ...(includeDataOnError && json?.data !== undefined ? { data: json.data } : {}),
        ambiguous: false,
        error: `B 站返回 code=${json?.code ?? '?'} ${json?.message ?? ''}`.trim(),
      };
    } catch (error) {
      return {
        ok: false,
        ambiguous: true,
        aborted: merged.aborted,
        error: merged.aborted ? 'B 站请求超时或已取消' : String(error?.message ?? 'B 站网络请求失败'),
      };
    }
  }

  async function resolveWbiMixinKey(cred, { staleKey = null, reqSignal = null } = {}) {
    const at = now();
    if (staleKey && wbiCache?.mixinKey === staleKey) wbiCache = null;
    if (wbiCache && wbiCache.expiresAt > at) return wbiCache.mixinKey;
    wbiFlight ??= (async () => {
      const nav = await apiRequest('/x/web-interface/nav', { cred, includeDataOnError: true, reqSignal });
      const imgUrl = String(nav?.data?.wbi_img?.img_url ?? '');
      const subUrl = String(nav?.data?.wbi_img?.sub_url ?? '');
      const extractKey = value => value.split('?')[0].split('/').pop()?.split('.')[0] ?? '';
      const imgKey = extractKey(imgUrl);
      const subKey = extractKey(subUrl);
      const rawKey = imgKey + subKey;
      if (imgKey.length < 32 || subKey.length < 32 || rawKey.length < 64) return null;
      const mixinKey = WBI_MIXIN_KEY_ENC_TAB.slice(0, 32).map(idx => rawKey[idx] ?? '').join('');
      if (mixinKey.length < 32) return null;
      wbiCache = { mixinKey, expiresAt: now() + WBI_CACHE_TTL_MS };
      return mixinKey;
    })().finally(() => { wbiFlight = null; });
    return wbiFlight;
  }

  async function wbiRequest(route, params, opts = {}) {
    const cred = opts.cred ?? auth.getYuyuCredentials();
    const credGen = cred?.generation ?? auth.getCredentialGeneration?.('yuyu');
    if (opts.guard && !opts.guard()) return writeRevoked();
    const key = await resolveWbiMixinKey(cred, { reqSignal: opts.reqSignal });
    const signedQuery = key ? signWbiParams(params, key, Math.floor(now() / 1000)) : null;
    const first = await apiRequest(route, { ...opts, credGen, cred, ...(signedQuery ? { signedQuery } : { params }) });
    if (opts.method === 'POST' || first.ok || first.code !== -352 || (opts.guard && !opts.guard())) return first;
    const freshKey = await resolveWbiMixinKey(cred, { staleKey: key, reqSignal: opts.reqSignal });
    if (!freshKey) return first;
    return apiRequest(route, { ...opts, credGen, cred, signedQuery: signWbiParams(params, freshKey, Math.floor(now() / 1000)) });
  }

  async function fetchVideoInfo(bvid, reqSignal) {
    if (typeof bvid !== 'string' || bvid.match(BVID_RE)?.[0] !== bvid) return { ok: false, error: 'BV 号无效' };
    const res = await apiRequest('/x/web-interface/view', { params: { bvid }, reqSignal });
    if (!res.ok) return res;
    const d = res.data ?? {};
    return {
      ok: true,
      video: {
        bvid,
        aid: String(d.aid ?? ''),
        cid: String(d.cid ?? ''),
        title: String(d.title ?? ''),
        desc: String(d.desc ?? '').slice(0, 400),
        pic: String(d.pic ?? ''),
        tname: String(d.tname ?? ''),
        pubdate: Number(d.pubdate ?? 0) || 0,
        duration: Number(d.duration ?? 0) || 0,
        upMid: String(d.owner?.mid ?? ''),
        upName: String(d.owner?.name ?? ''),
        stat: {
          view: Number(d.stat?.view ?? 0) || 0,
          like: Number(d.stat?.like ?? 0) || 0,
          coin: Number(d.stat?.coin ?? 0) || 0,
          favorite: Number(d.stat?.favorite ?? 0) || 0,
          danmaku: Number(d.stat?.danmaku ?? 0) || 0,
          reply: Number(d.stat?.reply ?? 0) || 0,
        },
      },
    };
  }

  async function searchVideos({ keyword, page = 1, order = 'totalrank', reqSignal } = {}) {
    const cleanKw = String(keyword ?? '').trim();
    if (!cleanKw) return { ok: false, error: '缺少搜索关键词', items: [] };
    const cred = auth.getYuyuCredentials();
    const res = await wbiRequest('/x/web-interface/wbi/search/type', {
      search_type: 'video',
      keyword: cleanKw,
      page: String(Math.max(1, Math.trunc(Number(page) || 1))),
      order: ['totalrank', 'pubdate', 'click', 'dm', 'stow'].includes(order) ? order : 'totalrank',
    }, { cred, referer: 'https://search.bilibili.com/', reqSignal });
    if (!res.ok) return { ...res, items: [] };
    const list = Array.isArray(res.data?.result) ? res.data.result : (Array.isArray(res.data?.results) ? res.data.results : []);
    return {
      ok: true,
      items: list.map(r => ({
        bvid: String(r.bvid ?? ''),
        aid: String(r.aid ?? r.id ?? ''),
        title: stripHtml(r.title),
        desc: stripHtml(r.description).slice(0, 300),
        tag: stripHtml(r.tag).slice(0, 120),
        pic: String(r.pic ?? ''),
        upMid: String(r.mid ?? ''),
        upName: String(r.author ?? ''),
        play: Number(r.play ?? 0) || 0,
        danmaku: Number(r.video_review ?? r.danmaku ?? 0) || 0,
        pubdate: Number(r.pubdate ?? 0) || 0,
        durationText: String(r.duration ?? ''),
      })).filter(v => BVID_RE.test(v.bvid)),
    };
  }

  async function fetchVideoBrief(bvid, { reqSignal } = {}) {
    const info = await fetchVideoInfo(bvid, reqSignal);
    if (!info.ok) return info;
    const video = info.video;
    const cred = auth.getYuyuCredentials();
    let subtitleExcerpt = '';
    if (video.cid && cred) {
      try {
        const player = await wbiRequest('/x/player/wbi/v2', { bvid, cid: video.cid }, {
          cred,
          referer: `https://www.bilibili.com/video/${bvid}/`,
          reqSignal,
        });
        const subs = Array.isArray(player.data?.subtitle?.subtitles) ? player.data.subtitle.subtitles : [];
        const picked = subs.find(s => /zh/iu.test(String(s?.lan ?? ''))) ?? subs[0];
        let subUrl = String(picked?.subtitle_url ?? '').trim();
        if (subUrl.startsWith('//')) subUrl = `https:${subUrl}`;
        if (subUrl) {
          const parsed = new URL(subUrl);
          if (parsed.protocol === 'https:' && /(?:^|\.)(?:hdslb\.com|bilibili\.com)$/iu.test(parsed.hostname)) {
            const deadline = AbortSignal.timeout(6000);
            const merged = [deadline, signal, reqSignal].filter(Boolean);
            const subRes = await fetchImpl(parsed.toString(), {
              headers: { 'user-agent': UA, referer: `https://www.bilibili.com/video/${bvid}/`, accept: 'application/json' },
              redirect: 'error',
              signal: merged.length > 1 ? AbortSignal.any(merged) : deadline,
            });
            if (subRes.ok) {
              const subJson = await subRes.json().catch(() => null);
              const body = Array.isArray(subJson?.body) ? subJson.body : [];
              subtitleExcerpt = body.map(row => String(row?.content ?? '').trim()).filter(Boolean).join(' ').slice(0, 1200);
            }
          }
        }
      } catch {}
    }

    let topComments = [];
    if (video.aid) {
      try {
        const rep = await apiRequest('/x/v2/reply', {
          params: { type: '1', oid: video.aid, sort: '2', ps: '8', pn: '1' },
          cred,
          referer: `https://www.bilibili.com/video/${bvid}/`,
          reqSignal,
        });
        if (rep.ok && Array.isArray(rep.data?.replies)) {
          topComments = rep.data.replies.slice(0, 8).map(r => ({
            rpid: exactId(r.rpid_str ?? r.rpid),
            mid: String(r.member?.mid ?? ''),
            uname: String(r.member?.uname ?? ''),
            like: Number(r.like ?? 0) || 0,
            message: String(r.content?.message ?? '').replace(/\s+/gu, ' ').trim().slice(0, 140),
          })).filter(c => c.message);
        }
      } catch {}
    }

    return { ok: true, video, subtitleExcerpt, topComments };
  }

  /**
   * 收件箱正文回读（踩坑修复）：`/x/msgfeed/reply` 的 `item.title` 语义不稳定，
   * 回读对应楼层按 `sourceId`（来消息那条 rpid）精确还原对方真实回复。
   */
  async function resolveInboxReplyText(item, { reqSignal } = {}) {
    if (!item || ![1, 11, 17].includes(Number(item.business)) || !item.oid || !item.root) return null;
    const cred = auth.getYuyuCredentials();
    if (!cred) return null;
    const wanted = exactId(item.sourceId || item.parent);
    const mid = String(item.mid ?? '');
    const collected = [];
    for (let pn = 1; pn <= 3; pn++) {
      const res = await apiRequest('/x/v2/reply/reply', {
        params: { type: String(item.business), oid: String(item.oid), root: String(item.root), ps: '20', pn: String(pn) },
        cred,
        reqSignal,
      });
      if (res.code === -404 || res.code === 12022) return { deleted: true };
      if (!res.ok) return res;
      const root = res.data?.root;
      if (wanted && root && exactId(root.rpid_str ?? root.rpid) === wanted) collected.push(root);
      const page = Array.isArray(res.data?.replies) ? res.data.replies : [];
      collected.push(...page);
      if (wanted && collected.some(r => exactId(r.rpid_str ?? r.rpid) === wanted)) break;
      if (page.length < 20) break;
    }
    if (!collected.length) return null;
    const bySender = mid ? collected.filter(r => String(r.member?.mid ?? r.mid ?? '') === mid) : collected;
    if (!bySender.length) return null;
    const exactHit = wanted ? [...bySender].reverse().find(r => exactId(r.rpid_str ?? r.rpid) === wanted) : null;
    const picked = wanted ? exactHit : bySender.at(-1);
    const text = String(picked?.content?.message ?? '').trim();
    if (!text) return null;
    return { rpid: exactId(picked.rpid_str ?? picked.rpid), text, exact: Boolean(exactHit) };
  }

  async function fetchFeedVideos({ limit = 6, reqSignal } = {}) {
    const cred = auth.getYuyuCredentials();
    const res = await apiRequest('/x/web-interface/popular', {
      params: { ps: String(Math.max(1, Math.min(20, limit))), pn: '1' },
      cred,
      reqSignal,
    });
    if (!res.ok) return res;
    const list = Array.isArray(res.data?.list) ? res.data.list : [];
    return {
      ok: true,
      items: list.map(v => ({
        bvid: String(v.bvid ?? ''),
        aid: String(v.aid ?? ''),
        title: String(v.title ?? ''),
        pic: String(v.pic ?? ''),
        desc: String(v.desc ?? '').slice(0, 300),
        upMid: String(v.owner?.mid ?? ''),
        upName: String(v.owner?.name ?? ''),
      })).filter(v => v.bvid),
    };
  }

  async function fetchCommentInbox({ kinds = ['reply', 'at'], stopBeforeSec = 0, replyCursorSec = stopBeforeSec, atCursorSec = stopBeforeSec, maxPages = 5, firstPageKinds = [], reqSignal } = {}) {
    const cred = auth.getYuyuCredentials();
    if (!cred) return { ok: false, skipped: true, reason: 'not-logged-in', items: [] };
    const out = [];
    const errors = [];
    for (const kind of kinds) {
      let page = {};
      const visited = new Set();
      let reached = false;
      const start = out.length;
      const limit = firstPageKinds.includes(kind) ? 1 :
        Number.isSafeInteger(maxPages) && maxPages > 0 ? maxPages : 5;
      for (let pageNumber = 0; pageNumber < limit; pageNumber++) {
        const res = await apiRequest(`/x/msgfeed/${kind}`, {
          params: { platform: 'web', build: '0', mobi_app: 'web', ...page },
          cred,
          authRequired: true,
          reqSignal,
        });
        if (!res.ok) {
          errors.push({ kind, code: res.code, error: res.error });
          break;
        }
        const items = Array.isArray(res.data?.items) ? res.data.items : [];
        for (const it of items) {
          const t = Number(it.reply_time ?? it.at_time ?? 0);
          const cursor = kind === 'at' ? atCursorSec : replyCursorSec;
          if (cursor > 0 && t > 0 && t < cursor) { reached = true; continue; }
          const uri = String(it.item?.uri ?? '');
          const coords = replyCoordinates({
            root: it.item?.root_id,
            sourceId: it.item?.source_id,
            targetId: it.item?.target_id,
          });
          out.push({
            kind,
            id: String(it.id ?? ''),
            atSec: t,
            who: String(it.user?.nickname ?? '?'),
            mid: String(it.user?.mid ?? ''),
            title: String(it.item?.title ?? ''),
            source: String(it.item?.source_content ?? ''),
            business: Number(it.item?.business_id) || null,
            oid: Number(it.item?.business_id) === 17 ? idFromUri(uri) || exactId(it.item?.subject_id) : exactId(it.item?.subject_id) || idFromUri(uri),
            root: coords.root,
            parent: coords.parent,
            sourceId: coords.sourceId,
            uri,
          });
        }
        const next = res.data?.cursor;
        if (pageNumber + 1 === limit || reached || !next || next.is_end === true || Number(next.is_end) === 1 || !items.length) break;
        const id = exactId(next.id);
        const time = Number(next.time);
        const key = id + '/' + time;
        if (!id || !Number.isFinite(time) || visited.has(key)) {
          errors.push({ kind, error: '收件箱分页游标无效' });
          break;
        }
        visited.add(key);
        page = { id, time: String(time), [kind === 'at' ? 'at_time' : 'reply_time']: String(time) };
      }
      if (errors.some(e => e.kind === kind)) out.length = start;
      if (errors.some(e => e.code === -101)) break;
    }
    const seen = new Set();
    const deduped = out.filter(x => {
      const key = `${x.kind}:${x.id}`;
      if (!x.id || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    return { ok: errors.length < kinds.length, items: deduped, errors };
  }

  /**
   * 站内发评论/回复/搭话（严格经过：羽羽凭据校验 → 公开边界校验 → 额度闸门 → actions.sqlite 落账 → POST → 回执/unknown）。
   * 绝不使用主人凭据，超时/网络异常置 unknown 绝不盲目重发。
   */
  async function postComment(options = {}) {
    const key = storage.actionsDbFile || storage;
    if (commentFlights.has(key)) return { ok: false, skipped: true, reason: 'busy' };
    commentFlights.add(key);
    try { return await sendComment(options); }
    finally { commentFlights.delete(key); }
  }

  async function sendComment({
    oid,
    type = 1,
    bvid = '',
    upMid = '',
    root = '',
    parent = '',
    message,
    kind = 'comment',
    intentId = null,
    checkCanPost = null,
    dry = false,
    reqSignal = null,
  } = {}) {
    const eff = readEffective();
    const cfg = eff.fileCfg ?? storage.readSettings();
    if (eff.interactEnabled === false) {
      return { ok: false, blocked: true, reason: 'silent-mode', error: '当前处于沉默逛模式，禁止站内公开发言' };
    }
    const cred = auth.getYuyuCredentials();
    const guard = writeGuard(cred, checkCanPost, reqSignal);
    if (!cred?.sessdata || !cred?.bili_jct) {
      return { ok: false, blocked: true, reason: 'not-logged-in', error: '羽羽 B 站账号未登录（严禁回退使用主人凭据）' };
    }
    if (!guard()) return writeRevoked();
    const check = validatePublicDraft(message, { ownerName: cfg?.owner?.name ?? '' });
    if (!check.ok) {
      return { ok: false, blocked: true, reason: check.reason, error: `评论正文未通过公开边界校验（${check.reason}）` };
    }
    const cleanOid = exactId(oid);
    if (!cleanOid) return { ok: false, error: '缺少评论目标 oid' };

    const gate = checkQuotaGate({ kind, bvid, upMid, parent });
    if (!gate.ok) return { ok: false, skipped: true, reason: gate.reason, error: gate.error };

    // 顶层主动评论过鱼群保护检查（若评论区鱼群泛滥且开启聚拢，改挂到目标鱼楼）
    let finalRoot = exactId(root);
    let finalParent = exactId(parent);
    const originalTarget = finalParent ? `${type}:${cleanOid}:${finalParent}` : `${type}:${cleanOid}`;
    const actionType = kind === 'reply' ? 'reply' : kind === 'ta' ? 'ta' : 'comment';
    const resolvedIntent = intentId || createHash('sha256')
      .update(JSON.stringify([actionType, originalTarget, check.text]))
      .digest('hex')
      .slice(0, 24);

    if (kind === 'comment' && !finalRoot && eff.fishGuardEnabled !== false) {
      const secRes = await apiRequest('/x/v2/reply', {
        params: { type: String(type), oid: cleanOid, sort: '0', ps: '20', pn: '1' },
        cred,
        reqSignal,
      });
      if (!guard()) return writeRevoked();
      if (!secRes.ok || !Array.isArray(secRes.data?.replies)) return { ok: false, skipped: true, reason: 'fish-preflight-unavailable' };
      {
        const topLevel = secRes.data.replies.map(r => ({
          rpid: String(r.rpid_str ?? r.rpid ?? ''),
          mid: String(r.member?.mid ?? ''),
          uname: String(r.member?.uname ?? ''),
          rcount: Number(r.rcount) || 0,
          ctime: Number(r.ctime) * 1000 || 0,
        }));
        const flood = assessFishFlood({
          topLevel,
          config: cfg.fishGuard,
          selfMid: cfg.self?.mid,
          ownerMid: cfg.owner?.mid,
        });
        if (flood.flooded) {
          if (flood.gatherTarget?.rpid) {
            finalRoot = flood.gatherTarget.rpid;
            finalParent = flood.gatherTarget.rpid;
          } else {
            return { ok: false, skipped: true, reason: 'fish-flood-no-gather', error: '评论区同类账号过多且无可聚拢楼层，已跳过' };
          }
        }
      }
    }

    const targetId = finalParent ? `${type}:${cleanOid}:${finalParent}` : `${type}:${cleanOid}`;

    if (dry) {
      return { ok: true, dry: true, actionType, targetId, intentId: resolvedIntent, text: check.text, gatheredTo: finalRoot || null };
    }

    if (!guard()) return writeRevoked();
    const lock = storage.actions.beginAction({
      account: 'yuyu:' + cred.mid,
      actionType,
      targetId,
      intentId: resolvedIntent,
      payload: { selfMid: cred.mid, type: String(type), oid: cleanOid, bvid, upMid, root: finalRoot, parent: finalParent, text: check.text },
    });
    if (!lock.allowed) {
      return {
        ok: false,
        duplicate: true,
        reason: lock.reason,
        action: lock.action,
        error: lock.reason.includes('unknown')
          ? '该目标存在未核实发送状态的站内动作（unknown），请先向平台核实后再决定'
          : '该站内评论动作已记录，已阻止重复发送',
      };
    }

    const form = {
      type: String(type),
      oid: cleanOid,
      message: check.text,
      plat: '1',
      csrf: cred.bili_jct,
      ...(finalRoot ? { root: finalRoot } : {}),
      ...(finalParent ? { parent: finalParent } : {}),
    };
    const res = await apiRequest('/x/v2/reply/add', {
      guard,
      method: 'POST',
      form,
      cred,
      authRequired: true,
      referer: bvid ? `https://www.bilibili.com/video/${bvid}/` : 'https://www.bilibili.com/',
      reqSignal,
    });
    if (res.ok) {
      const receiptId = exactId(res.data?.rpid_str ?? res.data?.rpid ?? '');
      const confirmed = storage.actions.markConfirmed(lock.action.id, receiptId);
      appendQuotaLog({
        at: new Date(now()).toISOString(),
        type: 'comment',
        auto: true,
        reply: kind === 'reply' || kind === 'ta',
        ta: kind === 'ta',
        target: bvid ? `BV:${bvid}` : `${type}:${cleanOid}`,
        up: upMid || '',
        parent: finalParent || '',
        rpid: receiptId,
      });
      return { ok: true, confirmed: true, receiptId, action: confirmed };
    }
    if (res.ambiguous) {
      // 网络超时、断连或 5xx：平台可能已经入库，必须置为 unknown 绝不盲目重发！
      const unknown = storage.actions.markUnknown(lock.action.id, res.error);
      return { ok: false, unknown: true, reason: 'unknown-pending-verification', error: res.error, action: unknown };
    }
    const failed = storage.actions.markFailed(lock.action.id, res.error);
    return { ok: false, failed: true, code: res.code, error: res.error, action: failed };
  }

  /**
   * 核查一条 unknown 状态的站内动作是否已经在 B 站落地。
   * 强约束：必须有可核验的 selfMid、校验 ctime 时间窗、排除已被其他 confirmed 记录占用的 rpid，并补记 quota.json。
   */
  async function verifyUnknownAction(actionId, reqSignal) {
    const action = storage.actions.get(actionId);
    if (!action) return { ok: false, error: `未找到动作：${actionId}` };
    if (action.status !== 'unknown') {
      if (action.status === 'confirmed') syncConfirmedDynamicState(action);
      return { ok: true, alreadyResolved: true, action };
    }
    const cred = auth.getYuyuCredentials();
    if (!cred) return { ok: false, error: '羽羽 B 站账号未登录，无法向平台核查' };
    const cfg = storage.readSettings();
    let selfMid = String(cred.mid || cfg.self?.mid || '').trim();
    if (!selfMid && typeof auth.fetchNav === 'function') {
      const nav = await auth.fetchNav(cred, reqSignal);
      if (nav?.mid) selfMid = String(nav.mid).trim();
    }
    if (!selfMid) {
      return { ok: false, error: '无法核验羽羽 B 站 UID（mid 缺失），拒绝自动匹配以防误认他人评论', action };
    }
    const p = action.payload ?? {};
    if ((p.selfMid && String(p.selfMid) !== selfMid) || (action.actionType === 'dynamic' && !p.selfMid)) {
      return { ok: false, error: '无法核验发起账号，请人工核对', action };
    }

    if (['comment', 'reply', 'ta'].includes(action.actionType) && p.oid) {
      const route = p.root ? '/x/v2/reply/reply' : '/x/v2/reply';
      const params = p.root
        ? { type: String(p.type || '1'), oid: String(p.oid), root: String(p.root), ps: '20', pn: '1' }
        : { type: String(p.type || '1'), oid: String(p.oid), sort: '0', ps: '20', pn: '1' };
      const res = await apiRequest(route, { params, cred, reqSignal });
      if (!res.ok) return { ok: false, transient: true, error: res.error, action };
      const replies = Array.isArray(res.data?.replies) ? res.data.replies : [];
      const minCtimeSec = Math.floor(Number(action.createdAt || 0) / 1000) - 60;
      const hit = replies.find(r => {
        if (String(r.member?.mid ?? '') !== selfMid) return false;
        if (String(r.content?.message ?? '').trim() !== String(p.text ?? '').trim()) return false;
        const ctime = Number(r.ctime);
        if (Number.isFinite(ctime) && ctime > 0 && ctime < minCtimeSec) return false;
        const rpid = exactId(r.rpid_str ?? r.rpid ?? '');
        if (rpid && storage.actions.hasConfirmedReceipt(action.account, action.actionType, rpid)) return false;
        return true;
      });
      if (hit) {
        const receiptId = exactId(hit.rpid_str ?? hit.rpid ?? '');
        const resolved = storage.actions.resolveUnknown(action.id, { status: 'confirmed', receiptId, note: '平台核查已确认落地' });
        appendQuotaLog({
          at: new Date(now()).toISOString(),
          type: 'comment',
          auto: true,
          reply: action.actionType === 'reply' || action.actionType === 'ta',
          ta: action.actionType === 'ta',
          target: p.bvid ? `BV:${p.bvid}` : `${p.type || '1'}:${p.oid}`,
          up: p.upMid || '',
          parent: p.parent || '',
          rpid: receiptId,
          verifiedFromUnknown: true,
        });
        return { ok: true, found: true, action: resolved };
      }
      return { ok: true, found: false, message: '暂未在最新楼层看到该评论（可能仍在审核或未发出），保持 unknown 等待人工确认', action };
    }
    if (action.actionType === 'dynamic') {
      const res = await wbiRequest('/x/polymer/web-dynamic/v1/feed/space', {
        host_mid: selfMid,
        timezone_offset: '-480',
        features: 'itemOpusStyle',
      }, { cred, referer: `https://space.bilibili.com/${selfMid}/dynamic`, reqSignal });
      if (!res.ok) return { ok: false, transient: true, error: res.error, action };
      const items = Array.isArray(res.data?.items) ? res.data.items : [];
      const minPubSec = Math.floor(Number(action.createdAt || 0) / 1000) - 60;
      const expected = normalizedText(p.sentText ?? p.text);
      const hit = items.find(it => {
        const author = it?.modules?.module_author;
        const pubTs = Number(author?.pub_ts);
        if (!(pubTs > 0 && pubTs >= minPubSec) || String(author?.mid) !== selfMid) return false;
        const id = dynamicId(it.id_str);
        if (!id || storage.actions.hasConfirmedReceipt(action.account, 'dynamic', id)) return false;
        const dyn = it.modules?.module_dynamic;
        const actual = normalizedText(dyn?.desc?.text || dyn?.major?.opus?.summary?.text || dyn?.major?.archive?.desc);
        if (p.origDynId && !p.textFallback && String(it.orig?.id_str ?? '') !== p.origDynId) return false;
        return Boolean(expected && actual === expected);
      });
      if (hit) {
        const receiptId = exactId(hit.id_str);
        const resolved = storage.actions.resolveUnknown(action.id, { status: 'confirmed', receiptId, pubTs: Number(hit.modules.module_author.pub_ts), note: '平台核查动态已确认落地' });
        syncConfirmedDynamicState(resolved, receiptId);
        return { ok: true, found: true, action: resolved };
      }
      return { ok: true, found: false, message: '暂未在个人空间看到该动态（可能仍在审核或未发出），保持 unknown 等待人工确认', action };
    }
    return { ok: true, found: false, message: '该动作类型暂不支持自动平台核查，请手动确认后核销', action };
  }

  /**
   * 站内收藏视频（5 条硬判据 + 公开边界 + actions.sqlite 防重发）。
   */
  async function favoriteVideo({
    bvid,
    aid = '',
    title = '',
    upName = '',
    reason = '',
    kind = '',
    better = false,
    checkCanPost = null,
    dry = false,
    reqSignal = null,
  } = {}) {
    const eff = readEffective();
    const cfg = eff.fileCfg ?? storage.readSettings();
    if (eff.interactEnabled === false) {
      return { ok: false, blocked: true, reason: 'silent-mode', error: '当前处于沉默逛模式，禁止站内收藏' };
    }
    if (typeof bvid !== 'string' || bvid.match(BVID_RE)?.[0] !== bvid) {
      return { ok: false, error: 'BV 号无效' };
    }
    const cred = auth.getYuyuCredentials();
    const guard = writeGuard(cred, checkCanPost, reqSignal);
    if (!cred?.sessdata || !cred?.bili_jct) {
      return { ok: false, blocked: true, reason: 'not-logged-in', error: '羽羽 B 站账号未登录' };
    }
    if (!guard()) return writeRevoked();
    const cleanReason = String(reason ?? '').trim();
    if (Array.from(cleanReason).length < 6) {
      return { ok: false, skipped: true, reason: 'reason-too-short', error: '收藏理由至少需要 6 个字' };
    }
    const check = validatePublicDraft(cleanReason, { ownerName: cfg?.owner?.name ?? '' });
    if (!check.ok) {
      return { ok: false, blocked: true, reason: check.reason, error: `收藏理由未通过公开边界校验（${check.reason}）` };
    }
    const at = now();
    const today = bjDateKey(at);
    const data = storage.readState('favorites.json', { items: [] }) ?? { items: [] };
    const items = videoRecords(data).filter(row => !row.selfMid || row.selfMid === cred.mid);
    const todayCount = items.filter(x => x.date === today).length;
    if (todayCount >= 3) {
      return { ok: false, skipped: true, reason: 'fav-daily-cap', error: `今日已收藏 ${todayCount} 条（上限 3 条）` };
    }
    const dup = items.find(x => (x?.bvid || x?.bv) === bvid);
    if (dup && at - (timeMs(dup.at ?? dup.date) || 0) < 30 * DAY_MS) {
      return { ok: false, skipped: true, reason: 'fav-recent-duplicate', error: '同一视频 30 天内已收藏过' };
    }
    const favKind = String(kind || inferFavoriteKind(check.text));
    const sameKind = items.filter(x => x?.kind === favKind);
    if (sameKind.length >= 2 && !better) {
      return { ok: false, skipped: true, reason: 'fav-kind-cap', error: `「${favKind}」类别已收藏 ${sameKind.length} 条` };
    }

    let targetAid = exactId(aid);
    let targetTitle = String(title ?? '');
    let targetUp = String(upName ?? '');
    if (!targetAid) {
      const info = await fetchVideoInfo(bvid, reqSignal);
      if (!guard()) return writeRevoked();
      if (!info.ok || !info.video?.aid) return { ok: false, error: info.error || '获取视频 aid 失败' };
      targetAid = info.video.aid;
      targetTitle ||= info.video.title;
      targetUp ||= info.video.upName;
    }

    const selfMid = String(cred.mid || cfg?.self?.mid || '').trim();
    if (!selfMid) return { ok: false, error: '缺少羽羽账号 mid，无法定位默认收藏夹' };
    let favFolderId = defaultFavFolderId?.mid === selfMid ? defaultFavFolderId.folderId : null;
    if (!favFolderId) {
      const folders = await apiRequest('/x/v3/fav/folder/created/list-all', {
        params: { up_mid: selfMid },
        cred,
        reqSignal,
      });
      if (!guard()) return writeRevoked();
      if (!folders.ok) return { ok: false, error: folders.error || '读取收藏夹列表失败' };
      const list = Array.isArray(folders.data?.list) ? folders.data.list : [];
      const pick = list.find(f => /默认/u.test(String(f?.title ?? ''))) ?? list[0];
      if (!pick?.id) return { ok: false, error: '未找到可用的默认收藏夹' };
      favFolderId = String(pick.id);
      defaultFavFolderId = { mid: selfMid, folderId: favFolderId };
    }

    const intentId = `fav:${bvid}:${today}`;
    if (dry) {
      return { ok: true, dry: true, bvid, aid: targetAid, favFolderId, kind: favKind, reason: check.text };
    }
    if (!guard()) return writeRevoked();
    const lock = storage.actions.beginAction({
      account: 'yuyu:' + cred.mid,
      actionType: 'favorite',
      targetId: `BV:${bvid}`,
      intentId,
      payload: { selfMid: cred.mid, bvid, aid: targetAid, favFolderId, kind: favKind, reason: check.text },
    });
    if (!lock.allowed) {
      return { ok: false, duplicate: true, reason: lock.reason, action: lock.action };
    }

    const res = await apiRequest('/x/v3/fav/resource/deal', {
      guard,
      method: 'POST',
      form: {
        rid: targetAid,
        type: '2',
        add_media_ids: favFolderId,
        del_media_ids: '',
        csrf: cred.bili_jct,
      },
      cred,
      authRequired: true,
      referer: `https://www.bilibili.com/video/${bvid}/`,
      reqSignal,
    });
    if (res.ok) {
      const confirmed = storage.actions.markConfirmed(lock.action.id, favFolderId);
      recordFavorite({ selfMid: cred.mid, bvid, aid: targetAid, title: targetTitle, up: targetUp, reason: check.text, kind: favKind, favId: favFolderId });
      return { ok: true, confirmed: true, favFolderId, kind: favKind, action: confirmed };
    }
    if (res.ambiguous) {
      const unknown = storage.actions.markUnknown(lock.action.id, res.error);
      return { ok: false, unknown: true, reason: 'unknown-pending-verification', error: res.error, action: unknown };
    }
    const failed = storage.actions.markFailed(lock.action.id, res.error);
    return { ok: false, failed: true, code: res.code, error: res.error, action: failed };
  }

  async function findVideoDynamic(bvid, upMid, { pages = 2, reqSignal = null, guard = null, requireComplete = false } = {}) {
    if (!bvid || !upMid) return null;
    const cred = auth.getYuyuCredentials();
    let offset = '';
    for (let p = 0; p < pages; p++) {
      const params = { host_mid: String(upMid), timezone_offset: '-480', features: 'itemOpusStyle', ...(offset ? { offset } : {}) };
      const res = await wbiRequest('/x/polymer/web-dynamic/v1/feed/space', params, {
        cred,
        guard,
        referer: `https://space.bilibili.com/${upMid}/dynamic`,
        reqSignal,
      });
      if (guard && !guard()) return null;
      if (!res.ok || !Array.isArray(res.data?.items)) {
        if (requireComplete) throw new Error(res.error || '原动态列表不完整');
        return null;
      }
      const items = res.data.items;
      for (const it of items) {
        const arch = it?.modules?.module_dynamic?.major?.archive;
        if (arch?.bvid === bvid && it?.id_str) {
          return { id: String(it.id_str), title: String(arch.title ?? '') };
        }
      }
      offset = String(res.data?.offset ?? '');
      if (!offset || !items.length) break;
    }
    return null;
  }

  /**
   * 站内发动态（优先转发视频卡片，找不到 AV 动态则回退 WBI 文字+链接；严禁 @ 与固定模板前缀，全走 actions.sqlite 防重发）。
   */
  async function postDynamic({
    text,
    bvid = '',
    upMid = '',
    kind = 'dynamic',
    intentId = null,
    game = null,
    score = null,
    allowTextFallback = true,
    checkCanPost = null,
    dry = false,
    reqSignal = null,
  } = {}) {
    const eff = readEffective();
    const cfg = eff.fileCfg ?? storage.readSettings();
    if (eff.interactEnabled === false) {
      return { ok: false, blocked: true, reason: 'silent-mode', error: '当前处于沉默逛模式，禁止发布动态' };
    }
    const cred = auth.getYuyuCredentials();
    const guard = writeGuard(cred, checkCanPost, reqSignal);
    if (!cred?.sessdata || !cred?.bili_jct) {
      return { ok: false, blocked: true, reason: 'not-logged-in', error: '羽羽 B 站账号未登录' };
    }
    if (!guard()) return writeRevoked();
    const check = validatePublicDraft(text, { ownerName: cfg?.owner?.name ?? '' });
    if (!check.ok) {
      return { ok: false, blocked: true, reason: check.reason, error: `动态正文未通过公开边界校验（${check.reason}）` };
    }
    if (check.text.includes('@')) {
      return { ok: false, blocked: true, reason: 'mention-forbidden-in-dynamic', error: '公开动态禁止携带 @ 提及' };
    }

    const cleanBvid = typeof bvid === 'string' && bvid.match(BVID_RE)?.[0] === bvid ? bvid : '';
    const today = bjDateKey(now());
    const targetId = cleanBvid ? `dynamic:${kind}:${cleanBvid}` : `dynamic:${kind}:${today}`;
    const resolvedIntent = intentId || `dynamic:${today}:${kind}:${cleanBvid || createHash('sha256').update(check.text).digest('hex').slice(0, 12)}`;

    let origDyn = null;
    if (cleanBvid) {
      let targetUpMid = String(upMid ?? '').trim();
      if (!targetUpMid) {
        const info = await fetchVideoInfo(cleanBvid, reqSignal);
        if (!guard()) return writeRevoked();
        if (!info.ok) return info;
        targetUpMid = info.video.upMid;
      }
      if (targetUpMid) {
        try { origDyn = await findVideoDynamic(cleanBvid, targetUpMid, { reqSignal, guard, requireComplete: true }); }
        catch (error) { return { ok: false, error: error.message }; }
        if (!guard()) return writeRevoked();
      }
    }

    if (!origDyn && !allowTextFallback) {
      return { ok: false, skipped: true, reason: 'no-video-card', error: '未找到可转发的视频 AV 动态卡片' };
    }

    if (dry) {
      return { ok: true, dry: true, card: Boolean(origDyn), origDynId: origDyn?.id ?? null, targetId, intentId: resolvedIntent, text: check.text };
    }

    if (!guard()) return writeRevoked();
    const lock = storage.actions.beginAction({
      account: 'yuyu:' + cred.mid,
      actionType: 'dynamic',
      targetId,
      intentId: resolvedIntent,
      payload: { selfMid: cred.mid, intentId: resolvedIntent, kind, game, score, bvid: cleanBvid, origDynId: origDyn?.id ?? null, text: check.text },
    });
    if (!lock.allowed) {
      return { ok: false, duplicate: true, reason: lock.reason, action: lock.action };
    }

    let res = null;
    let usedCard = false;
    if (origDyn?.id) {
      res = await apiRequest('/dynamic_svr/v1/dynamic_svr/create', {
        baseUrl: VC_API,
        guard,
        method: 'POST',
        form: {
          dynamic_id: origDyn.id,
          content: check.text,
          csrf: cred.bili_jct,
          csrf_token: cred.bili_jct,
          type: '1',
        },
        cred,
        authRequired: true,
        referer: 'https://t.bilibili.com/',
        origin: 'https://t.bilibili.com',
        reqSignal,
      });
      if (res.ok) {
        usedCard = true;
      } else if (res.ambiguous) {
        const unknown = storage.actions.markUnknown(lock.action.id, res.error);
        return { ok: false, unknown: true, reason: 'unknown-pending-verification', error: res.error, action: unknown };
      } else if (!allowTextFallback || res.code !== -404) {
        const failed = storage.actions.markFailed(lock.action.id, res.error);
        return { ok: false, failed: true, code: res.code, error: res.error, action: failed };
      }
    }

    if (!usedCard) {
      const rawText = cleanBvid && !check.text.includes(cleanBvid)
        ? `${check.text}\nhttps://www.bilibili.com/video/${cleanBvid}`
        : check.text;
      storage.actions.updateExecutingPayload(lock.action.id, { ...lock.action.payload, textFallback: true, sentText: rawText });
      res = await wbiRequest('/x/dynamic/feed/create/dyn', { csrf: cred.bili_jct }, {
        guard,
        method: 'POST',
        jsonBody: {
          dyn_req: {
            content: { contents: [{ raw_text: rawText, type: 1, biz_id: '' }] },
            scene: 1,
            meta: { app_meta: { from: 'create.dynamic.web', mobi_app: 'web' } },
          },
        },
        cred,
        authRequired: true,
        referer: 'https://t.bilibili.com/',
        origin: 'https://t.bilibili.com',
        reqSignal,
      });
    }

    if (res?.ok) {
      const receiptId = dynamicId(res.data?.dyn_id_str ?? res.data?.dynamic_id_str ?? res.data?.dyn_id ?? res.data?.dynamic_id);
      if (!receiptId) {
        const action = storage.actions.markUnknown(lock.action.id, '动态回执缺少有效 ID');
        return { ok: false, unknown: true, action, error: action.error };
      }
      const confirmed = storage.actions.markConfirmed(lock.action.id, receiptId, now());
      syncConfirmedDynamicState(confirmed, receiptId);
      return { ok: true, confirmed: true, card: usedCard, receiptId, action: confirmed };
    }
    if (res?.ambiguous) {
      const unknown = storage.actions.markUnknown(lock.action.id, res.error);
      return { ok: false, unknown: true, reason: 'unknown-pending-verification', error: res.error, action: unknown };
    }
    const failed = storage.actions.markFailed(lock.action.id, res?.error || '动态发布失败');
    return { ok: false, failed: true, code: res?.code, error: res?.error || '动态发布失败', action: failed };
  }

  function recordWatchHistory(entry) {
    if (!entry?.bvid) return;
    storage.appendJsonl('watch-history.jsonl', {
      at: new Date(now()).toISOString(),
      bvid: String(entry.bvid),
      title: String(entry.title ?? '').slice(0, 120),
      upName: String(entry.upName ?? '').slice(0, 60),
    });
  }

  function recordScore({ bvid, score, reason = '', title = '' }) {
    const num = Number(score);
    if (!bvid || !Number.isFinite(num) || num < 0 || num > 20) throw new Error('记分需要有效的 BV 号与 0-20 分数');
    const rows = videoRecords(storage.readState('scores.json', {}));
    const at = now();
    const date = bjDateKey(at);
    const data = {};
    for (const row of rows) (data[row.date || 'undated'] ??= []).push(row);
    const bucket = data[date] ?? [];
    const history = rows.filter(row => row.bvid === bvid);
    const prev = bucket.find(row => row.bvid === bvid) ?? history.at(-1);
    const finalScore = prev?.date === date && Number.isFinite(Number(prev.score)) ? Math.max(Number(prev.score), num) : num;
    const next = bucket.filter(item => (item?.bvid || item?.bv) !== bvid);
    next.push({
      ...prev,
      ...(history.some(row => !publicRecord(row)) ? { private: true } : {}),
      date,
      bv: bvid,
      bvid,
      score: finalScore,
      reason: String(reason || prev?.reason || '').slice(0, 200),
      title: String(title || prev?.title || '').slice(0, 120),
      at: new Date(at).toISOString(),
    });
    data[date] = next;
    // 保留最近 14 天评分记录
    const cutoffDate = bjDateKey(at - 14 * DAY_MS);
    for (const key of Object.keys(data)) {
      if (/^\d{4}-\d{2}-\d{2}$/u.test(key) && key < cutoffDate) delete data[key];
    }
    storage.writeState('scores.json', data);
    return { ok: true, date, bvid, score: finalScore };
  }

  function recordFavorite({ selfMid = '', bvid, aid = '', reason = '', title = '', up = '', kind = '', favId = '' }) {
    if (!bvid) throw new Error('收藏需要有效的 BV 号');
    const data = storage.readState('favorites.json', { items: [] }) ?? { items: [] };
    const items = videoRecords(data).filter(x => x.bvid !== bvid || (x.selfMid && x.selfMid !== selfMid));
    const entry = {
      ...(selfMid ? { selfMid } : {}),
      bv: bvid,
      bvid,
      ...(aid ? { aid } : {}),
      title: String(title).slice(0, 120),
      ...(up ? { up: String(up).slice(0, 60) } : {}),
      reason: String(reason).slice(0, 200),
      kind: String(kind || inferFavoriteKind(reason)),
      ...(favId ? { favId } : {}),
      date: bjDateKey(now()),
      at: new Date(now()).toISOString(),
    };
    items.unshift(entry);
    storage.writeState('favorites.json', { items: items.slice(0, 500) });
    return { ok: true, bvid };
  }

  function appendPublicDiary({ date = bjDateKey(now()), title = '', bvid = '', score = null, text = '' } = {}) {
    const cfg = storage.readSettings();
    const check = validatePublicDraft([title, text].filter(Boolean).join(' · '), { ownerName: cfg?.owner?.name ?? '' });
    if (!check.ok) return { ok: false, blocked: true, reason: check.reason };
    const cleanTitle = String(title || bvid || 'B 站见闻').replace(/[\r\n#]+/gu, ' ').trim().slice(0, 80);
    const cleanText = String(text ?? '').replace(/[\r\n]+/gu, ' ').trim().slice(0, 240);
    if (!cleanText && !bvid) return { ok: false, skipped: true };
    const lines = [
      '',
      `### [${date}] ${cleanTitle}`,
      ...(bvid ? [`- BV号：${bvid}`] : []),
      ...(Number.isFinite(Number(score)) ? [`- 评分：${Number(score)}`] : []),
      ...(cleanText ? [`- 感想：${cleanText}`] : []),
      '',
    ];
    const file = storage.stateFile('whale-diary.md');
    mkdirSync(path.dirname(file), { recursive: true });
    appendFileSync(file, lines.join('\n'), { encoding: 'utf8', mode: 0o600 });
    return { ok: true, date, bvid };
  }

  function appendWhaleLog({ kind = 'event', target = null, note = null } = {}) {
    storage.appendJsonl('whale-log.jsonl', {
      at: new Date(now()).toISOString(),
      kind: String(kind || 'event').slice(0, 40),
      target: target ? String(target).slice(0, 60) : null,
      note: note ? String(note).slice(0, 160) : null,
    });
  }

  return {
    quotaToday,
    checkQuotaGate,
    fetchVideoInfo,
    fetchFeedVideos,
    searchVideos,
    fetchVideoBrief,
    fetchCommentInbox,
    resolveInboxReplyText,
    postComment,
    favoriteVideo,
    findVideoDynamic,
    postDynamic,
    verifyUnknownAction,
    syncConfirmedDynamicState,
    getSelfMid: () => auth.getYuyuCredentials()?.mid,
    recordWatchHistory,
    recordScore,
    recordFavorite,
    appendPublicDiary,
    appendWhaleLog,
  };
}

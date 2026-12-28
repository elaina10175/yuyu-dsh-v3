// B 站站内工具集：
// - 见闻/动态/视频详情/评论与 @ 收件箱（19 位动态 ID 优先从 uri 精确提取防精度丢失）；
// - 评论/回复/搭话/点赞/动态发布全部受 actions.sqlite 前置落账 + 额度闸门 + 鱼群保护约束；
// - 超时/失联标记为 unknown，提供 verifyUnknownAction 向 B 站复核平台真实状态，绝不盲目重发；
// - 严格单向使用 yuyu 凭据执行站内写动作，owner 凭据仅可用于只读偏好抓取。
import { createHash } from 'node:crypto';
import { cookieHeaderOf } from './auth.js';
import { validatePublicDraft } from './public-boundary.js';

const API = 'https://api.bilibili.com';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
export const BVID_RE = /\bBV[0-9A-Za-z]{10}\b/u;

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

export function createBiliTools({ storage, auth, getEffectiveConfig = null, fetchImpl = globalThis.fetch, now = Date.now, signal } = {}) {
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

  async function apiRequest(route, { method = 'GET', params = null, form = null, cred = null, referer = 'https://www.bilibili.com/', timeoutMs = 10_000, reqSignal = null } = {}) {
    const url = new URL(route, API);
    if (params) url.search = new URLSearchParams(params).toString();
    const cookie = cookieHeaderOf(cred);
    const headers = {
      'user-agent': UA,
      referer,
      accept: 'application/json',
      ...(cookie ? { cookie } : {}),
    };
    let body;
    if (method === 'POST' && form) {
      headers['content-type'] = 'application/x-www-form-urlencoded';
      headers.origin = 'https://www.bilibili.com';
      body = new URLSearchParams(form);
    }
    const deadline = AbortSignal.timeout(timeoutMs);
    const signals = [deadline, signal, reqSignal].filter(Boolean);
    const merged = signals.length > 1 ? AbortSignal.any(signals) : deadline;
    try {
      const res = await fetchImpl(url, { method, headers, body, redirect: 'error', signal: merged });
      if (!res.ok) return { ok: false, httpStatus: res.status, ambiguous: res.status >= 500, error: `B 站 HTTP ${res.status}` };
      const json = await res.json();
      if (json?.code === 0) return { ok: true, data: json.data };
      return {
        ok: false,
        code: json?.code,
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
        title: String(d.title ?? ''),
        desc: String(d.desc ?? '').slice(0, 400),
        pic: String(d.pic ?? ''),
        upMid: String(d.owner?.mid ?? ''),
        upName: String(d.owner?.name ?? ''),
      },
    };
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

  async function fetchCommentInbox({ kinds = ['reply', 'at'], stopBeforeSec = 0, replyCursorSec = stopBeforeSec, atCursorSec = stopBeforeSec, reqSignal } = {}) {
    const cred = auth.getYuyuCredentials();
    if (!cred) return { ok: false, skipped: true, reason: 'not-logged-in', items: [] };
    const out = [];
    const errors = [];
    for (const kind of kinds) {
      const res = await apiRequest(`/x/msgfeed/${kind}`, {
        params: { platform: 'web', build: '0', mobi_app: 'web' },
        cred,
        reqSignal,
      });
      if (!res.ok) {
        errors.push({ kind, error: res.error });
        continue;
      }
      const items = Array.isArray(res.data?.items) ? res.data.items : [];
      for (const it of items) {
        const t = Number(it.reply_time ?? it.at_time ?? 0);
        const cursor = kind === 'at' ? atCursorSec : replyCursorSec;
        if (cursor > 0 && t > 0 && t <= cursor) continue;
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
          business: Number(it.item?.business_id ?? 1),
          oid: idFromUri(uri) || exactId(it.item?.subject_id),
          root: coords.root,
          parent: coords.parent,
          sourceId: coords.sourceId,
          uri,
        });
      }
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
  async function postComment({
    oid,
    type = 1,
    bvid = '',
    upMid = '',
    root = '',
    parent = '',
    message,
    kind = 'comment',
    intentId = null,
    dry = false,
    reqSignal = null,
  } = {}) {
    const eff = readEffective();
    const cfg = eff.fileCfg ?? storage.readSettings();
    if (eff.interactEnabled === false) {
      return { ok: false, blocked: true, reason: 'silent-mode', error: '当前处于沉默逛模式，禁止站内公开发言' };
    }
    const cred = auth.getYuyuCredentials();
    if (!cred?.sessdata || !cred?.bili_jct) {
      return { ok: false, blocked: true, reason: 'not-logged-in', error: '羽羽 B 站账号未登录（严禁回退使用主人凭据）' };
    }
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
      if (secRes.ok && Array.isArray(secRes.data?.replies)) {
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

    const lock = storage.actions.beginAction({
      account: 'yuyu',
      actionType,
      targetId,
      intentId: resolvedIntent,
      payload: { type: String(type), oid: cleanOid, bvid, upMid, root: finalRoot, parent: finalParent, text: check.text },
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
      method: 'POST',
      form,
      cred,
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
    if (action.status !== 'unknown') return { ok: true, alreadyResolved: true, action };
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
    return { ok: true, found: false, message: '该动作类型暂不支持自动平台核查，请手动确认后核销', action };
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
    if (!bvid || !Number.isFinite(Number(score))) throw new Error('记分需要有效的 BV 号与分数');
    const data = storage.readState('scores.json', {}) ?? {};
    const date = bjDateKey(now());
    const bucket = Array.isArray(data[date]) ? data[date] : [];
    const next = bucket.filter(item => item?.bvid !== bvid);
    next.push({ bvid, score: Number(score), reason: String(reason).slice(0, 200), title: String(title).slice(0, 120), at: new Date(now()).toISOString() });
    data[date] = next;
    storage.writeState('scores.json', data);
    return { ok: true, date, bvid, score: Number(score) };
  }

  function recordFavorite({ bvid, reason = '', title = '' }) {
    if (!bvid) throw new Error('收藏需要有效的 BV 号');
    const data = storage.readState('favorites.json', { items: [] }) ?? { items: [] };
    const items = Array.isArray(data.items) ? data.items.filter(x => x?.bvid !== bvid) : [];
    items.unshift({ bvid, reason: String(reason).slice(0, 200), title: String(title).slice(0, 120), date: bjDateKey(now()), at: new Date(now()).toISOString() });
    storage.writeState('favorites.json', { ...data, items: items.slice(0, 500) });
    return { ok: true, bvid };
  }

  return {
    quotaToday,
    checkQuotaGate,
    fetchVideoInfo,
    fetchFeedVideos,
    fetchCommentInbox,
    postComment,
    verifyUnknownAction,
    recordWatchHistory,
    recordScore,
    recordFavorite,
  };
}

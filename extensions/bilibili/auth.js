// B 站扫码登录协议与双身份严格隔离模块：
// - 走 B 站官方 Passport HTTP QR 接口 + 本机纯 SVG 渲染（零浏览器子进程、零第三方二维码服务）；
// - 严格区分羽羽账号（yuyu，公开发言/互动专用）与主人账号（owner，只读偏好抓取专用）；
// - 主人凭据绝不可作羽羽公开发言备用身份；所有公开读写绝不回显 SESSDATA / bili_jct / buvid3。
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { writeFileDurableAtomicSync } from '../../src/host/atomic-file.js';
import { biliFetch } from '../../src/bili/bili-http.js';
import { generateQrSvgDataUri } from './qr-svg.js';

const PASSPORT_GENERATE = 'https://passport.bilibili.com/x/passport-login/web/qrcode/generate';
const PASSPORT_POLL = 'https://passport.bilibili.com/x/passport-login/web/qrcode/poll';
const NAV_URL = 'https://api.bilibili.com/x/web-interface/nav';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const SESSION_TTL_MS = 175_000;

export function cookieHeaderOf(cred) {
  if (!cred || typeof cred.sessdata !== 'string' || !cred.sessdata) return '';
  const parts = [];
  const ok = v => typeof v === 'string' && /^[\x21-\x3a\x3c-\x7e]+$/u.test(v);
  if (ok(cred.sessdata)) parts.push(`SESSDATA=${cred.sessdata}`);
  if (ok(cred.bili_jct)) parts.push(`bili_jct=${cred.bili_jct}`);
  if (ok(cred.buvid3)) parts.push(`buvid3=${cred.buvid3}`);
  return parts.join('; ');
}

function parseSetCookies(res) {
  const cookies = {};
  const list = typeof res.headers?.getSetCookie === 'function'
    ? res.headers.getSetCookie()
    : (res.headers?.get?.('set-cookie') ? [res.headers.get('set-cookie')] : []);
  for (const raw of list) {
    const first = String(raw ?? '').split(';')[0];
    const eq = first.indexOf('=');
    if (eq <= 0) continue;
    const key = first.slice(0, eq).trim();
    const val = first.slice(eq + 1).trim();
    if (['SESSDATA', 'bili_jct', 'buvid3', 'DedeUserID'].includes(key) && val) {
      cookies[key] = val;
    }
  }
  return cookies;
}

function parseUrlParamsCookies(urlText) {
  const cookies = {};
  try {
    const u = new URL(String(urlText ?? ''));
    for (const key of ['SESSDATA', 'bili_jct', 'buvid3', 'DedeUserID']) {
      const val = u.searchParams.get(key);
      if (val) cookies[key] = val;
    }
  } catch {}
  return cookies;
}

/**
 * 扫码账号归属防串号校验（纯函数）：
 * - target='owner'：禁止扫成羽羽号；配置了 owner.mid 时必须匹配；
 * - target='yuyu'：默认禁止扫成主人号（绝不把主人号当羽羽公开发言号），除非单号用户显式传 allowSameAsOwner=true。
 */
export function validateQrAccount({
  target = 'yuyu',
  account = {},
  selfMid = '',
  ownerMid = '',
  expectedMid = '',
  expectedName = '',
  allowSameAsOwner = false,
} = {}) {
  const mid = String(account?.mid ?? '').trim();
  if (!mid || !/^\d+$/u.test(mid)) return { ok: false, status: 'failed', error: '扫码后未读取到有效的 B 站 UID' };
  const who = `${account.name || mid}（${mid}）`;

  if (target === 'owner') {
    if (selfMid && mid === String(selfMid)) {
      return { ok: false, status: 'wrong-account', error: `扫码的是羽羽账号（${who}），不是主人账号；请换主人 B 站号扫码。` };
    }
    if (expectedMid && mid !== String(expectedMid)) {
      return { ok: false, status: 'wrong-account', error: `扫码的是 ${who}，与配置的主人 ${expectedName || ''}（${expectedMid}）不一致。` };
    }
    return { ok: true };
  }

  // target === 'yuyu'
  const sameConfigured = Boolean(selfMid && ownerMid && String(selfMid) === String(ownerMid));
  if (!allowSameAsOwner && !sameConfigured && ownerMid && mid === String(ownerMid)) {
    return {
      ok: false,
      status: 'wrong-account',
      error: `扫码的是主人账号（${who}），主人凭据不能作为羽羽公开发言账号；请使用羽羽 B 站账号扫码。`,
    };
  }
  const mustBe = String(expectedMid || selfMid || '').trim();
  if (mustBe && mid !== mustBe) {
    if (allowSameAsOwner && ownerMid && mid === String(ownerMid)) return { ok: true, switched: true };
    return {
      ok: false,
      status: 'wrong-account',
      error: `扫码的是 ${who}，与当前羽羽账号 ${expectedName || ''}（${mustBe}）不一致；如需换号请先清除旧凭据再扫。`,
    };
  }
  return { ok: true };
}

export function createBiliAuth({ storage, fetchImpl = biliFetch, now = Date.now } = {}) {
  const sessions = new Map();
  const credGeneration = { owner: 0, yuyu: 0 };
  const authState = {
    owner: { expired: false, error: '', checkedAt: 0 },
    yuyu: { expired: false, error: '', checkedAt: 0 },
  };

  function getCredentialGeneration(target = 'yuyu') {
    return credGeneration[target === 'owner' ? 'owner' : 'yuyu'];
  }

  function markAuthExpired(target = 'yuyu', error = '', gen = getCredentialGeneration(target)) {
    const who = target === 'owner' ? 'owner' : 'yuyu';
    if (gen !== credGeneration[who]) return;
    const label = who === 'owner' ? '主人' : '羽羽';
    authState[who] = {
      expired: true,
      error: String(error || `${label}账号登录态已过期，请重新扫码`).slice(0, 200),
      checkedAt: now(),
    };
  }

  function markAuthValid(target = 'yuyu', gen = getCredentialGeneration(target)) {
    const who = target === 'owner' ? 'owner' : 'yuyu';
    if (gen !== credGeneration[who]) return;
    authState[who] = { expired: false, error: '', checkedAt: now() };
  }

  function credFileOf(target) {
    return target === 'owner' ? storage.ownerCredFile : storage.yuyuCredFile;
  }

  function readRawCredentials(target) {
    const file = credFileOf(target);
    if (!existsSync(file)) return null;
    try {
      const data = JSON.parse(readFileSync(file, 'utf8'));
      if (!data || typeof data !== 'object' || typeof data.sessdata !== 'string' || !data.sessdata) return null;
      return {
        sessdata: data.sessdata,
        bili_jct: typeof data.bili_jct === 'string' ? data.bili_jct : '',
        buvid3: typeof data.buvid3 === 'string' ? data.buvid3 : '',
        mid: String(data.mid ?? ''),
        ...(data.quarantined ? { quarantined: true } : {}),
        name: String(data.name ?? ''),
        savedAt: String(data.savedAt ?? ''),
      };
    } catch {
      return null;
    }
  }

  /**
   * 严格获取羽羽公开发言凭据：只读 yuyu-credentials.json，绝不回退到主人凭据！
   * 若配置了 owner.mid 且未显式同号，缺少 mid 或 mid 等于 owner.mid 时一律拒绝返回。
   */
  function getYuyuCredentials() {
    const cred = readRawCredentials('yuyu');
    if (!cred || cred.quarantined || authState.yuyu.expired) return null;
    const cfg = storage.readSettings();
    const ownerMid = String(cfg?.owner?.mid ?? '').trim();
    const selfMid = String(cfg?.self?.mid ?? '').trim();
    const sameAccountExplicit = Boolean(ownerMid && selfMid && ownerMid === selfMid);
    if (ownerMid && !sameAccountExplicit) {
      if (!cred.mid || cred.mid === ownerMid) return null;
    }
    Object.defineProperty(cred, 'generation', { value: credGeneration.yuyu });
    return cred;
  }

  /** 只读获取主人凭据（仅供偏好/观看历史只读抓取，禁止写操作使用）。 */
  function getOwnerCredentials() {
    const cred = readRawCredentials('owner');
    return cred?.quarantined || authState.owner.expired ? null : cred;
  }

  function readAccountSummary(target) {
    const who = target === 'owner' ? 'owner' : 'yuyu';
    const cred = readRawCredentials(who);
    const live = cred?.quarantined ? { expired: true, error: '账号身份核验不符，请清除凭据后重新扫码' } : authState[who];
    if (!cred || !cred.sessdata) return { configured: false, expired: false, authError: '', mid: '', name: '', savedAt: '' };
    if (who === 'yuyu' || cred.quarantined) {
      const usable = !cred.quarantined && Boolean(getYuyuCredentials());
      if (!usable) {
        return {
          configured: false,
          expired: live.expired,
          authError: live.error,
          hasCookie: true,
          needsVerify: !cred.mid,
          mid: cred.mid,
          name: cred.name,
          savedAt: cred.savedAt,
        };
      }
    }
    return {
      configured: true,
      expired: live.expired === true,
      authError: live.expired ? live.error : '',
      mid: cred.mid,
      name: cred.name,
      savedAt: cred.savedAt,
    };
  }

  async function fetchNavDetailed(cookies, signal) {
    const cookie = cookieHeaderOf({
      sessdata: cookies.SESSDATA ?? cookies.sessdata,
      bili_jct: cookies.bili_jct,
      buvid3: cookies.buvid3,
    });
    if (!cookie) return { ok: false, notLoggedIn: true, error: '缺少登录 Cookie' };
    const deadline = AbortSignal.timeout(10_000);
    const merged = signal ? AbortSignal.any([signal, deadline]) : deadline;
    try {
      const res = await fetchImpl(NAV_URL, {
        headers: { 'user-agent': UA, referer: 'https://www.bilibili.com/', accept: 'application/json', cookie },
        redirect: 'error',
        signal: merged,
      });
      if (!res.ok) return { ok: false, notLoggedIn: false, error: `B 站 HTTP ${res.status}` };
      const body = await res.json();
      if (body?.data?.isLogin && body.data.mid) {
        return { ok: true, mid: String(body.data.mid), name: String(body.data.uname ?? '') };
      }
      const notLoggedIn = body?.code === -101 || body?.data?.isLogin === false;
      return {
        ok: false,
        notLoggedIn,
        code: body?.code,
        error: notLoggedIn ? '账号登录态已过期（code=-101）' : String(body?.message || '登录态核验未通过'),
      };
    } catch (error) {
      return { ok: false, notLoggedIn: false, error: String(error?.message ?? '网络请求失败') };
    }
  }

  async function fetchNav(cookies, signal) {
    const res = await fetchNavDetailed(cookies, signal);
    return res.ok ? { mid: res.mid, name: res.name } : null;
  }

  function writeCredentials(target, cookies, account) {
    const payload = {
      version: 1,
      target: target === 'owner' ? 'owner' : 'yuyu',
      sessdata: String(cookies.SESSDATA ?? cookies.sessdata ?? ''),
      bili_jct: String(cookies.bili_jct ?? ''),
      buvid3: String(cookies.buvid3 ?? ''),
      mid: String(account.mid),
      name: String(account.name ?? ''),
      savedAt: new Date(now()).toISOString(),
    };
    const file = credFileOf(target);
    writeFileDurableAtomicSync(file, `${JSON.stringify(payload, null, 2)}\n`, { mode: 0o600, ownerOnly: true });
    credGeneration[payload.target]++;
    markAuthValid(payload.target);
    try {
      if (target === 'owner') {
        storage.saveSettings({ owner: { mid: payload.mid, name: payload.name } });
      } else {
        storage.saveSettings({ self: { mid: payload.mid, name: payload.name } });
      }
    } catch {}
    return { mid: payload.mid, name: payload.name, savedAt: payload.savedAt };
  }

  async function verifyCredentials(target = 'yuyu', signal) {
    const who = target === 'owner' ? 'owner' : 'yuyu';
    const label = who === 'owner' ? '主人' : '羽羽';
    const cred = readRawCredentials(who);
    if (!cred) {
      return { ok: false, code: 'bili.no-credentials', error: `${label}账号尚未扫码登录` };
    }
    const generation = credGeneration[who];
    const navRes = await fetchNavDetailed(cred, signal);
    if (generation !== credGeneration[who]) return { ok: false, code: 'bili.credentials-changed', error: '凭据已变更，请重新核验' };
    if (!navRes.ok) {
      if (navRes.notLoggedIn && generation === credGeneration[who]) {
        markAuthExpired(who, `${label}账号登录态已过期，请重新扫码`);
      }
      return {
        ok: false,
        code: navRes.notLoggedIn ? 'bili.cookie-expired' : 'bili.network-error',
        error: navRes.notLoggedIn
          ? `${label}账号登录态已过期，请重新扫码`
          : `${label}账号登录态核验失败（${navRes.error || '网络不可达'}），请稍后重试或重新扫码`,
      };
    }
    const nav = { mid: navRes.mid, name: navRes.name };
    function quarantine(error) {
      writeFileDurableAtomicSync(credFileOf(who), JSON.stringify({ ...cred, quarantined: true }), { mode: 0o600, ownerOnly: true });
      credGeneration[who]++;
      markAuthExpired(who, error);
    }
    if (cred.mid && String(cred.mid) !== String(nav.mid)) {
      quarantine('账号身份核验不符，请清除凭据后重新扫码');
      return {
        ok: false,
        code: 'bili.mid-mismatch',
        error: `凭据记录为 ${cred.mid}（${cred.name || '?'}），但 B 站实际返回 ${nav.mid}（${nav.name}），请清除凭据后重新扫码`,
      };
    }
    const cfg = storage.readSettings();
    const verdict = validateQrAccount({
      target: who,
      account: nav,
      selfMid: String(cfg?.self?.mid ?? ''),
      ownerMid: String(cfg?.owner?.mid ?? ''),
      allowSameAsOwner: false,
    });
    if (!verdict.ok) {
      quarantine(verdict.error);
      return { ok: false, code: 'bili.wrong-account', error: verdict.error };
    }
    if (generation === credGeneration[who]) {
      markAuthValid(who);
    }
    // 兼容旧 SurfCore 迁入的缺 mid 凭据：核验通过后自动原子回填 mid 与用户名
    if (generation === credGeneration[who] && (cred.quarantined || !cred.mid || (!cred.name && nav.name))) {
      writeCredentials(who, cred, nav);
    }
    return { ok: true, target: who, account: { mid: nav.mid, name: nav.name }, savedAt: cred.savedAt };
  }

  function clearCredentials(target = 'yuyu') {
    const who = target === 'owner' ? 'owner' : 'yuyu';
    credGeneration[who]++;
    invalidateLogins(who);
    markAuthValid(who);
    const file = credFileOf(who);
    if (existsSync(file)) rmSync(file, { force: true });
    // 同步清空该槽位在 bili.config.json 的旧 mid 绑定，避免用户清除凭据后换号扫码仍被 expectedMid 死循环拦截
    try {
      if (who === 'owner') {
        storage.saveSettings({ owner: { mid: '', name: '' } });
      } else {
        storage.saveSettings({ self: { mid: '', name: '' } });
      }
    } catch {}
    return { ok: true, target: who, cleared: true };
  }

  function cleanupSession(id) {
    const s = sessions.get(id);
    if (!s) return;
    sessions.delete(id);
    if (s.timer) clearTimeout(s.timer);
  }

  const loginIds = new Map();
  function invalidateLogins(target) {
    loginIds.delete(target);
    for (const [id, session] of sessions) if (session.target === target) cleanupSession(id);
  }

  function closeAllSessions() {
    loginIds.clear();
    for (const id of [...sessions.keys()]) cleanupSession(id);
  }

  async function startQrLogin({ target = 'yuyu', expectedMid = '', expectedName = '', allowSameAsOwner = false, signal } = {}) {
    const who = target === 'owner' ? 'owner' : 'yuyu';
    invalidateLogins(who);
    const id = `qr_${randomUUID()}`;
    loginIds.set(who, id);
    const deadline = AbortSignal.timeout(10_000);
    const merged = signal ? AbortSignal.any([signal, deadline]) : deadline;
    const res = await fetchImpl(PASSPORT_GENERATE, {
      headers: { 'user-agent': UA, referer: 'https://www.bilibili.com/', accept: 'application/json' },
      redirect: 'error',
      signal: merged,
    });
    if (!res.ok) throw new Error(`获取 B 站登录二维码失败（HTTP ${res.status}）`);
    const body = await res.json();
    const qrUrl = String(body?.data?.url ?? '').trim();
    const qrcodeKey = String(body?.data?.qrcode_key ?? '').trim();
    if (body?.code !== 0 || !qrUrl || !qrcodeKey) {
      throw new Error(`B 站二维码接口返回异常：${body?.message || body?.code || '未知错误'}`);
    }
    if (loginIds.get(who) !== id) return { ok: false, status: 'expired' };
    const image = generateQrSvgDataUri(qrUrl);
    const expiresAt = now() + SESSION_TTL_MS;
    const timer = setTimeout(() => cleanupSession(id), SESSION_TTL_MS + 3000);
    timer.unref?.();
    const cfg = storage.readSettings();
    const expMid = String(expectedMid || (who === 'owner' ? cfg?.owner?.mid : cfg?.self?.mid) || '').trim();
    const expName = String(expectedName || (who === 'owner' ? cfg?.owner?.name : cfg?.self?.name) || '').trim();
    sessions.set(id, {
      id,
      qrcodeKey,
      qrUrl,
      target: who,
      expectedMid: expMid,
      expectedName: expName,
      allowSameAsOwner: allowSameAsOwner === true,
      expiresAt,
      timer,
      inFlight: null,
    });
    return {
      ok: true,
      id,
      target: who,
      qrUrl,
      image,
      expiresAt,
      expected: { mid: expMid, name: expName },
    };
  }

  async function pollQrLogin(id, signal) {
    const session = sessions.get(id);
    if (!session) return { ok: false, status: 'expired', error: '扫码会话不存在或已过期' };
    if (now() > session.expiresAt) {
      cleanupSession(id);
      return { ok: true, status: 'expired' };
    }
    if (session.inFlight) return session.inFlight;
    const run = (async () => {
      const deadline = AbortSignal.timeout(10_000);
      const merged = signal ? AbortSignal.any([signal, deadline]) : deadline;
      try {
        const url = `${PASSPORT_POLL}?qrcode_key=${encodeURIComponent(session.qrcodeKey)}`;
        const res = await fetchImpl(url, {
          headers: { 'user-agent': UA, referer: 'https://www.bilibili.com/', accept: 'application/json' },
          redirect: 'error',
          signal: merged,
        });
        if (!res.ok) {
          if (res.status >= 500) return { ok: false, transient: true, status: 'waiting', error: `B 站临时不可达（HTTP ${res.status}）` };
          cleanupSession(id);
          return { ok: false, status: 'failed', error: `轮询扫码状态失败（HTTP ${res.status}）` };
        }
        const body = await res.json();
        const code = Number(body?.data?.code);
        if (code === 86101) return { ok: true, status: 'waiting' };
        if (code === 86090) return { ok: true, status: 'scanned' };
        if (code === 86038) {
          cleanupSession(id);
          return { ok: true, status: 'expired' };
        }
        if (code === 0) {
          const cookies = {
            ...parseUrlParamsCookies(body?.data?.url),
            ...parseSetCookies(res),
          };
          if (!cookies.SESSDATA || !cookies.bili_jct) {
            cleanupSession(id);
            return { ok: false, status: 'failed', error: '扫码已确认但未收到完整登录 Cookie（缺少 SESSDATA 或 bili_jct）' };
          }
          const account = await fetchNav(cookies, signal);
          if (!account) {
            cleanupSession(id);
            return { ok: false, status: 'failed', error: 'Cookie 核验失败，未能从 B 站读取登录身份' };
          }
          const cfg = storage.readSettings();
          const verdict = validateQrAccount({
            target: session.target,
            account,
            selfMid: String(cfg?.self?.mid ?? ''),
            ownerMid: String(cfg?.owner?.mid ?? ''),
            expectedMid: session.expectedMid,
            expectedName: session.expectedName,
            allowSameAsOwner: session.allowSameAsOwner,
          });
          if (!verdict.ok) {
            cleanupSession(id);
            return {
              ok: false,
              status: verdict.status,
              account,
              expected: { mid: session.expectedMid, name: session.expectedName },
              error: verdict.error,
            };
          }
          if (sessions.get(id) !== session) return { ok: false, status: 'expired' };
          const saved = writeCredentials(session.target, cookies, account);
          cleanupSession(id);
          return { ok: true, status: 'confirmed', target: session.target, account: saved };
        }
        return { ok: true, status: 'waiting', detail: body?.data?.message || '' };
      } catch (error) {
        // 瞬时网络抖动/超时保留扫码会话直至过期或人工取消，避免一次抖动销毁二维码
        return { ok: false, transient: true, status: 'waiting', error: String(error?.message ?? error) };
      } finally {
        if (session.inFlight === run) session.inFlight = null;
      }
    })();
    session.inFlight = run;
    return run;
  }

  function cancelQrLogin(id) {
    cleanupSession(id);
    return { ok: true };
  }

  function status() {
    const cfg = storage.readSettings();
    const yuyu = readAccountSummary('yuyu');
    const owner = readAccountSummary('owner');
    return {
      yuyu: { ...yuyu, configMid: String(cfg?.self?.mid ?? ''), configName: String(cfg?.self?.name ?? '') },
      owner: { ...owner, configMid: String(cfg?.owner?.mid ?? ''), configName: String(cfg?.owner?.name ?? '') },
      activeQrSessions: sessions.size,
    };
  }

  return {
    getCredentialGeneration,
    getYuyuCredentials,
    getOwnerCredentials,
    fetchNav,
    readAccountSummary,
    markAuthExpired,
    markAuthValid,
    verifyCredentials,
    clearCredentials,
    startQrLogin,
    pollQrLogin,
    cancelQrLogin,
    closeAllSessions,
    status,
  };
}

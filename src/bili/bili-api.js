import { lstat, readFile } from 'node:fs/promises';
import path from 'node:path';

const API = 'https://api.bilibili.com';
export const BVID_PATTERN = /\bBV[0-9A-Za-z]{10}\b/u;

export async function readBiliFile(file, { json = true } = {}) {
  if (!file || /^dm-.*\.json$/iu.test(path.basename(file))) return null;
  try {
    if (!(await lstat(file)).isFile()) return null;
    const text = await readFile(file, 'utf8');
    return json ? JSON.parse(text) : text;
  } catch {
    return null;
  }
}

export function isPublicBiliRecord(item) {
  return item && typeof item === 'object' && item.shareable !== false && item.public !== false && item.visible !== false
    && !item.private && !item.isPrivate && !item.is_private && !item.onlySelf && !item.only_self
    && (!item.visibility || item.visibility === 'public') && (!item.audience || item.audience === 'public');
}

export function dynamicNote(item) {
  if (!isPublicBiliRecord(item) || item.orig || item.type === 'DYNAMIC_TYPE_FORWARD') return null;
  if (/仅自己可见|仅自己|好友可见|粉丝可见/u.test(item.modules?.module_tag?.text ?? '')) return null;
  const author = item.modules?.module_author;
  const dynamic = item.modules?.module_dynamic;
  if (!dynamic) return item;
  if (!['DYNAMIC_TYPE_WORD', 'DYNAMIC_TYPE_DRAW', 'DYNAMIC_TYPE_AV', 'DYNAMIC_TYPE_ARTICLE'].includes(item.type)) return null;
  const major = dynamic.major;
  const archive = major?.archive ?? major?.article;
  const opus = major?.opus;
  const text = value => typeof value === 'string' ? value : '';
  return {
    id: text(item.id_str),
    bvid: text(archive?.bvid),
    title: text(archive?.title ?? opus?.title),
    text: text(dynamic.desc?.text || opus?.summary?.text || archive?.desc),
    pic: text(archive?.cover ?? opus?.pics?.[0]?.url ?? major?.draw?.items?.[0]?.src),
    at: typeof author?.pub_ts === 'number' ? author.pub_ts : undefined,
    shareable: true,
  };
}

export function createBiliApi({ home, configPath, credentialsPath, fetchImpl = globalThis.fetch, timeoutMs = 5000, signal } = {}) {
  const surfcore = home && path.join(home, 'surfcore');
  configPath ??= surfcore && path.join(surfcore, 'bili.config.json');
  credentialsPath ??= surfcore && path.join(surfcore, 'bili', 'credentials.json');
  let dynamicsFlight;

  async function readConfig() {
    const config = await readBiliFile(configPath);
    const mid = String(config?.self?.mid ?? '');
    const ownerMid = String(config?.owner?.mid ?? '');
    return {
      mid: /^\d+$/u.test(mid) ? mid : '',
      ownerMid: /^\d+$/u.test(ownerMid) ? ownerMid : '',
      selfName: typeof config?.self?.name === 'string' ? config.self.name : '',
      ownerName: typeof config?.owner?.name === 'string' ? config.owner.name : '',
      ownerTitle: typeof config?.persona?.ownerTitle === 'string' ? config.persona.ownerTitle : '',
    };
  }

  function safeYuyuCredentials(credentials, { mid, ownerMid }) {
    if (typeof credentials?.sessdata !== 'string' || !credentials.sessdata) return null;
    const credMid = String(credentials?.mid ?? '').trim();
    if (ownerMid && (!mid || ownerMid !== mid) && credMid && credMid === ownerMid) return null;
    return credentials;
  }

  async function request(route, params, credentials) {
    const url = new URL(route, API);
    url.search = new URLSearchParams(params).toString();
    const cookie = Object.entries({ SESSDATA: credentials?.sessdata, bili_jct: credentials?.bili_jct, buvid3: credentials?.buvid3 })
      .filter(([, value]) => typeof value === 'string' && /^[\x21-\x3a\x3c-\x7e]+$/u.test(value))
      .map(([name, value]) => `${name}=${value}`).join('; ');
    const deadline = new AbortController();
    const requestSignal = signal ? AbortSignal.any([signal, deadline.signal]) : deadline.signal;
    let timer, abort;
    try {
      requestSignal.throwIfAborted();
      const interrupted = new Promise((_, reject) => {
        abort = () => reject(requestSignal.reason);
        requestSignal.addEventListener('abort', abort, { once: true });
        timer = setTimeout(() => deadline.abort(), timeoutMs);
      });
      const read = async () => {
        const response = await fetchImpl(url, {
          signal: requestSignal, redirect: 'error',
          headers: { accept: 'application/json', referer: 'https://www.bilibili.com/', ...(cookie ? { cookie } : {}) },
        });
        if (!response.ok) return { httpStatus: response.status };
        return await response.json();
      };
      const body = await Promise.race([interrupted, read()]);
      return body?.code === 0 ? { ok: true, data: body.data } :
        { ok: false, code: body?.code, httpStatus: body?.httpStatus,
          unavailable: typeof body?.message === 'string' && /动态.{0,8}(?:不存在|已删除|不可见|仅自己可见)/u.test(body.message),
          error: 'B 站接口暂不可用' };
    } catch {
      return { ok: false, error: requestSignal.aborted ? 'B 站请求已取消或超时' : 'B 站接口暂不可用' };
    } finally {
      clearTimeout(timer);
      if (abort) requestSignal.removeEventListener('abort', abort);
    }
  }

  async function fetchDynamics() {
      const [cfg, rawCred] = await Promise.all([readConfig(), readBiliFile(credentialsPath)]);
      const credentials = safeYuyuCredentials(rawCred, cfg);
      const { mid } = cfg;
      if (!mid || !credentials) return { ok: false, skipped: true };
      const result = await request('/x/polymer/web-dynamic/v1/feed/space', { host_mid: mid, timezone_offset: '-480', features: 'itemOpusStyle' }, credentials);
      if (!result.ok) return result;
      if (!Array.isArray(result.data?.items)) return { ok: false, error: 'B 站动态格式无效' };
      const items = result.data.items.filter(item => {
        const author = item?.modules?.module_author?.mid;
        return item?.modules?.module_dynamic && (author == null || String(author) === mid);
      });
      return { ok: true, items: items.map(dynamicNote).filter(Boolean) };
  }

  return {
    async account() {
      const { mid, selfName, ownerName, ownerTitle } = await readConfig();
      return { hasAccount: Boolean(mid), selfName, ownerName, ownerTitle };
    },
    fetchMyDynamics() {
      dynamicsFlight ??= fetchDynamics().finally(() => { dynamicsFlight = null; });
      return dynamicsFlight;
    },
    async fetchDynamicDetail(dynamicId) {
      if (typeof dynamicId !== 'string' || !/^\d{12,24}$/u.test(dynamicId)) {
        return { ok: false, retracted: false, transient: true, error: '动态 ID 无效' };
      }
      const [cfg, rawCred] = await Promise.all([readConfig(), readBiliFile(credentialsPath)]);
      const credentials = safeYuyuCredentials(rawCred, cfg);
      const { mid } = cfg;
      if (!mid || !credentials) {
        return { ok: false, retracted: false, transient: true, error: '缺少 B 站账号凭据' };
      }
      const result = await request('/x/polymer/web-dynamic/v1/detail',
        { id: dynamicId, timezone_offset: '-480', features: 'itemOpusStyle' }, credentials);
      if (!result.ok) {
        if ([404, 410].includes(result.httpStatus) || [-404, 4101131, 4101132].includes(result.code) || result.unavailable) {
          return { ok: false, retracted: true };
        }
        return { ok: false, retracted: false, transient: true, error: result.error };
      }
      const item = result.data?.item;
      const note = String(item?.modules?.module_author?.mid ?? '') === mid && item?.modules?.module_dynamic &&
        String(item.id_str ?? '') === dynamicId && dynamicNote(item);
      return note ? { ok: true, item: note } : { ok: false, retracted: true };
    },
    async fetchVideoInfo(bvid) {
      if (typeof bvid !== 'string' || bvid.match(BVID_PATTERN)?.[0] !== bvid) return { ok: false, error: 'BV 号无效' };
      const result = await request('/x/web-interface/view', { bvid });
      if (!result.ok) return result;
      if (!isPublicBiliRecord(result.data) || typeof result.data.title !== 'string') {
        return { ok: false, error: 'B 站视频详情不可用' };
      }
      return { ok: true, video: { bvid, title: result.data.title, pic: typeof result.data.pic === 'string' ? result.data.pic : '' } };
    },
  };
}

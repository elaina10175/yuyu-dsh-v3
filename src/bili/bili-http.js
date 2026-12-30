// B 站专用 IPv4 优先 HTTP(S) 请求适配层：
// - B 站 passport.bilibili.com / api.bilibili.com 共用 a.w.bilicdn1.com，同时返回 AAAA(IPv6) 与 A(IPv4)；
// - 在 Windows / 代理 / IPv6 黑洞环境下，Node 内置 fetch (undici) 往往在 IPv6 上挂死至 10s 超时；
// - 默认强制 IPv4 (family: 4)，仅当 IPv4 明确不可路由/无 A 记录且未取消时自动回退无家族限制，
//   同时完整保留 Fetch API 的 ok / status / headers.get / headers.getSetCookie / text / json / signal / redirect:'error' 语义。
import http from 'node:http';
import https from 'node:https';
import { brotliDecompressSync, gunzipSync, inflateSync } from 'node:zlib';

const MAX_BODY_BYTES = 4 * 1024 * 1024;
const IPV4_FALLBACK_CODES = new Set([
  'ENOTFOUND',
  'EAI_AGAIN',
  'EAI_NONAME',
  'ENETUNREACH',
  'EHOSTUNREACH',
  'EADDRNOTAVAIL',
]);

function abortError(signal) {
  if (signal?.reason instanceof Error) return signal.reason;
  const err = new Error(typeof signal?.reason === 'string' && signal.reason ? signal.reason : 'The operation was aborted');
  err.name = 'AbortError';
  return err;
}

function normalizeHeaders(input) {
  const out = {};
  if (!input) return out;
  if (typeof input.forEach === 'function') {
    input.forEach((value, key) => { out[String(key).toLowerCase()] = String(value); });
    return out;
  }
  for (const [key, value] of Object.entries(input)) {
    if (value !== undefined && value !== null) {
      out[String(key).toLowerCase()] = String(value);
    }
  }
  return out;
}

function encodeBody(body, headers) {
  if (body === undefined || body === null) return null;
  if (body instanceof URLSearchParams) {
    if (!headers['content-type']) headers['content-type'] = 'application/x-www-form-urlencoded;charset=UTF-8';
    return Buffer.from(body.toString(), 'utf8');
  }
  if (typeof body === 'string') return Buffer.from(body, 'utf8');
  if (Buffer.isBuffer(body)) return body;
  if (ArrayBuffer.isView(body)) return Buffer.from(body.buffer, body.byteOffset, body.byteLength);
  if (body instanceof ArrayBuffer) return Buffer.from(body);
  return Buffer.from(String(body), 'utf8');
}

function decompressBody(buffer, encodingHeader) {
  const enc = String(encodingHeader ?? '').trim().toLowerCase();
  if (!enc || enc === 'identity') return buffer;
  const options = { maxOutputLength: MAX_BODY_BYTES };
  if (enc === 'gzip' || enc === 'x-gzip') return gunzipSync(buffer, options);
  if (enc === 'deflate') return inflateSync(buffer, options);
  if (enc === 'br') return brotliDecompressSync(buffer, options);
  return buffer;
}

function makeHeadersView(rawHeaders) {
  const setCookies = Array.isArray(rawHeaders['set-cookie'])
    ? [...rawHeaders['set-cookie']]
    : (typeof rawHeaders['set-cookie'] === 'string' && rawHeaders['set-cookie'] ? [rawHeaders['set-cookie']] : []);
  return {
    get(name) {
      const val = rawHeaders[String(name ?? '').toLowerCase()];
      if (val === undefined) return null;
      return Array.isArray(val) ? val.join(', ') : String(val);
    },
    has(name) {
      return rawHeaders[String(name ?? '').toLowerCase()] !== undefined;
    },
    getSetCookie() {
      return [...setCookies];
    },
  };
}

function requestOnce(url, { method = 'GET', headers = {}, bodyBuf = null, redirect = 'manual', signal = null, family = undefined } = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError(signal));
      return;
    }
    const transport = url.protocol === 'http:' ? http : https;
    const reqHeaders = { ...headers };
    if (bodyBuf && reqHeaders['content-length'] === undefined) {
      reqHeaders['content-length'] = String(bodyBuf.length);
    }

    let settled = false;
    let onAbort = null;
    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      if (signal && onAbort) signal.removeEventListener('abort', onAbort);
      if (err) reject(err);
      else resolve(value);
    };

    const req = transport.request({
      protocol: url.protocol,
      hostname: url.hostname.replace(/^\[|\]$/gu, ''),
      port: url.port ? Number(url.port) : undefined,
      path: `${url.pathname}${url.search}`,
      method: String(method || 'GET').toUpperCase(),
      headers: reqHeaders,
      ...(family ? { family } : {}),
    }, res => {
      const status = Number(res.statusCode ?? 0);
      if (redirect === 'error' && status >= 300 && status < 400 && res.headers.location) {
        res.destroy();
        finish(new TypeError(`Unexpected redirect (HTTP ${status})`));
        return;
      }
      const chunks = [];
      let total = 0;
      res.on('data', chunk => {
        total += chunk.length;
        if (total > MAX_BODY_BYTES) {
          res.destroy();
          finish(new Error('B 站响应体超过大小上限'));
          return;
        }
        chunks.push(chunk);
      });
      res.on('aborted', () => {
        finish(signal?.aborted ? abortError(signal) : new Error('B 站连接异常中断'));
      });
      res.on('error', err => finish(signal?.aborted ? abortError(signal) : err));
      res.on('close', () => {
        if (!settled && !res.complete) finish(new Error('B 站响应未完整接收'));
      });
      res.on('end', () => {
        if (settled) return;
        const rawBuf = Buffer.concat(chunks);
        let body;
        try { body = decompressBody(rawBuf, res.headers['content-encoding']); }
        catch (error) { finish(error); return; }
        const headersView = makeHeadersView(res.headers);
        finish(null, {
          ok: status >= 200 && status < 300,
          status,
          statusText: String(res.statusMessage ?? ''),
          url: url.toString(),
          headers: headersView,
          async text() {
            return body.toString('utf8');
          },
          async json() {
            return JSON.parse(body.toString('utf8'));
          },
          async arrayBuffer() {
            return body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength);
          },
        });
      });
    });

    req.on('error', err => finish(signal?.aborted ? abortError(signal) : err));

    if (signal) {
      onAbort = () => {
        const err = abortError(signal);
        req.destroy(err);
        finish(err);
      };
      signal.addEventListener('abort', onAbort, { once: true });
    }

    if (bodyBuf) req.write(bodyBuf);
    req.end();
  });
}

export async function biliFetch(input, init = {}) {
  const url = input instanceof URL ? input : new URL(String(input));
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new TypeError(`不支持的协议：${url.protocol}`);
  }
  const signal = init?.signal ?? null;
  if (signal?.aborted) throw abortError(signal);

  const headers = normalizeHeaders(init?.headers);
  const bodyBuf = encodeBody(init?.body, headers);
  const method = String(init?.method ?? 'GET').toUpperCase();
  // error 拒绝跳转，其余模式返回原始 3xx；跨域跳转不会转递 Cookie。
  const redirect = init?.redirect ?? 'manual';
  const isIpv6Literal = url.hostname.startsWith('[') || url.hostname.includes(':');
  const preferredFamily = isIpv6Literal ? undefined : 4;

  try {
    return await requestOnce(url, { method, headers, bodyBuf, redirect, signal, family: preferredFamily });
  } catch (err) {
    if (preferredFamily === 4 && !signal?.aborted && IPV4_FALLBACK_CODES.has(String(err?.code ?? ''))) {
      return await requestOnce(url, { method, headers, bodyBuf, redirect, signal, family: undefined });
    }
    throw err;
  }
}

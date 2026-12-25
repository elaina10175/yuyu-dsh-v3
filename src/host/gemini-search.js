import { execFile as nodeExecFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import tls from 'node:tls';

const DEFAULT_GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta';
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const WINDOWS_PROXY_CACHE_MS = 30_000;
const SEARCH_SYSTEM_PROMPT =
  '你是实时事实检索助手。请使用 Google Search 核对用户问题，只输出简洁、客观的中文事实摘要（最多 5 条要点，不要寒暄、不要自我介绍、不要编造未查到的内容，不要保留 [1][2] 引用角标）。';

export function isGeminiSessionRoute(route) {
  if (!route || typeof route !== 'object') return false;
  const provider = String(route.provider ?? '').trim().toLowerCase();
  const model = String(route.model ?? '').trim().toLowerCase();
  if (!model || !model.includes('gemini')) return false;
  if (!provider) return true;
  return provider === 'google' || provider.includes('google') || provider.includes('gemini');
}

export function extractEnvApiKeyFromYaml(text, envName) {
  if (typeof text !== 'string' || !/^[A-Za-z_]\w*$/.test(envName ?? '')) return '';
  const stack = [], primary = new Set(), other = new Set();
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*(?:#|$)/.test(line)) continue;
    const indent = line.match(/^\s*/)[0].length;
    while (stack.length && stack.at(-1).indent >= indent) stack.pop();
    if (stack.at(-1)?.scalar) continue;
    const entry = line.trim().match(/^["']?([\w.-]+)["']?\s*:\s*(.*)$/);
    const [, key, raw = ''] = entry ?? [];
    if (key === envName) {
      let value = '';
      if (raw.startsWith('"')) {
        const quoted = raw.match(/^("(?:\\.|[^"\\])*")\s*(?:#.*)?$/)?.[1];
        try { value = JSON.parse(quoted); } catch {}
      } else if (raw.startsWith("'")) {
        value = raw.match(/^'((?:''|[^'])*)'\s*(?:#.*)?$/)?.[1].replaceAll("''", "'") ?? '';
      } else if (!/^[|>&*!{\[]/.test(raw)) value = raw.replace(/(?:^|\s)#.*$/, '');
      const preferred = !stack.length || (stack.length === 1 && ['env','refs'].includes(stack[0].key));
      if (value.trim()) (preferred ? primary : other).add(value.trim());
    }
    stack.push({indent, key, scalar: /^[|>]/.test(raw)});
  }
  const values = primary.size ? primary : other;
  return values.size === 1 ? [...values][0] : '';
}

export function extractGeminiApiKeyFromYaml(text) {
  return extractEnvApiKeyFromYaml(text, 'GEMINI_API_KEY');
}

export async function resolveProviderApiKey(provider, { env = process.env, credentialsPath = '', apiKeyEnv } = {}) {
  const name = apiKeyEnv || (provider === 'google-free' ? 'GEMINI_FREE_API_KEY' :
    provider === 'google' || provider === 'gemini' ? 'GEMINI_API_KEY' : '');
  if (!/^[A-Za-z_]\w*$/.test(name)) return '';
  const key = typeof env?.[name] === 'string' ? env[name].trim() : '';
  if (key || !credentialsPath) return key;
  try {
    return extractEnvApiKeyFromYaml(await readFile(credentialsPath, 'utf8'), name);
  } catch { return ''; }
}

export async function resolveGeminiApiKey(options) {
  return resolveProviderApiKey('google', options);
}

export function parseProxyString(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  // Windows ProxyServer may look like "127.0.0.1:7897" or "http=127.0.0.1:7897;https=127.0.0.1:7897"
  let chosen = trimmed;
  if (trimmed.includes('=') && !trimmed.includes('://')) {
    const entries = trimmed.split(';').map(s => s.trim()).filter(Boolean);
    const byProto = Object.fromEntries(entries.map(item => {
      const idx = item.indexOf('=');
      return idx > 0 ? [item.slice(0, idx).trim().toLowerCase(), item.slice(idx + 1).trim()] : ['', item];
    }));
    chosen = byProto.https || byProto.http || '';
  }
  if (!chosen) return '';
  const candidate = /^[a-z]+:\/\//i.test(chosen) ? chosen : `http://${chosen}`;
  try {
    const parsed = new URL(candidate);
    if (!['http:', 'https:'].includes(parsed.protocol) || !parsed.hostname) return '';
    return parsed.href;
  } catch {
    return '';
  }
}

let cachedWinProxy = { at: 0, url: '' };

function readWindowsSystemProxy() {
  if (process.platform !== 'win32') return Promise.resolve('');
  const now = Date.now();
  if (now - cachedWinProxy.at < WINDOWS_PROXY_CACHE_MS) {
    return Promise.resolve(cachedWinProxy.url);
  }
  return new Promise(resolve => {
    nodeExecFile(
      'reg.exe',
      ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'],
      { windowsHide: true, timeout: 2500 },
      (err, stdout) => {
        if (err) {
          cachedWinProxy = { at: Date.now(), url: '' };
          resolve('');
          return;
        }
        const text = String(stdout ?? '');
        const enableMatch = text.match(/ProxyEnable\s+REG_DWORD\s+0x([0-9a-fA-F]+)/);
        const enabled = enableMatch && Number.parseInt(enableMatch[1], 16) === 1;
        const serverMatch = text.match(/ProxyServer\s+REG_SZ\s+(.+?)\r?\n/);
        const url = enabled && serverMatch ? parseProxyString(serverMatch[1]) : '';
        cachedWinProxy = { at: Date.now(), url };
        resolve(url);
      },
    );
  });
}

export async function resolveProxyUrl({ env = process.env, readSystemProxy = readWindowsSystemProxy } = {}) {
  for (const key of ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'ALL_PROXY', 'all_proxy']) {
    const parsed = parseProxyString(env?.[key]);
    if (parsed) return parsed;
  }
  try {
    return parseProxyString(await readSystemProxy());
  } catch {
    return '';
  }
}

function connectViaHttpProxy(proxyUrl, targetHost, targetPort, { timeoutMs, signal }) {
  return new Promise((resolve, reject) => {
    const proxy = new URL(proxyUrl);
    const proxyPort = Number(proxy.port) || (proxy.protocol === 'https:' ? 443 : 80);
    const headers = { Host: `${targetHost}:${targetPort}` };
    if (proxy.username || proxy.password) {
      const auth = Buffer.from(`${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`).toString('base64');
      headers['Proxy-Authorization'] = `Basic ${auth}`;
    }
    const client = proxy.protocol === 'https:' ? https : http;
    const req = client.request({
      host: proxy.hostname,
      port: proxyPort,
      method: 'CONNECT',
      path: `${targetHost}:${targetPort}`,
      headers,
    });
    let settled = false, tunnel;
    const finish = (err, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      if (err) { tunnel?.destroy(); reject(err); }
      else resolve(val);
    };
    const onAbort = () => {
      req.destroy(signal?.reason instanceof Error ? signal.reason : new Error('aborted'));
      finish(new Error('aborted'));
    };
    let timer;
    req.on('error', err => finish(err));
    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener('abort', onAbort, { once: true });
    timer = setTimeout(() => {
      req.destroy(new Error('proxy-timeout'));
      finish(new Error('proxy-timeout'));
    }, Math.max(1000, timeoutMs));
    timer.unref?.();

    req.on('connect', (res, socket) => {
      if (res.statusCode !== 200) {
        socket.destroy();
        finish(new Error(`proxy-connect-${res.statusCode}`));
        return;
      }
      if (settled) return socket.destroy();
      const tlsSocket = tunnel = tls.connect({
        socket,
        servername: targetHost,
      });
      tlsSocket.once('secureConnect', () => finish(null, tlsSocket));
      tlsSocket.once('error', err => {
        tlsSocket.destroy();
        finish(err);
      });
    });
    req.end();
  });
}

export async function postJsonViaHttps(urlString, { headers = {}, body, timeoutMs = 12_000, signal = null, proxyUrl = '' } = {}) {
  const url = new URL(urlString);
  const payload = Buffer.from(JSON.stringify(body), 'utf8');
  const targetPort = Number(url.port) || 443;
  let tunnelSocket = null;
  if (proxyUrl) {
    tunnelSocket = await connectViaHttpProxy(proxyUrl, url.hostname, targetPort, { timeoutMs, signal });
  }
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (err, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      if (err) {
        try { tunnelSocket?.destroy?.(); } catch {}
        reject(err);
      } else {
        resolve(val);
      }
    };
    const req = https.request(
      {
        hostname: url.hostname,
        port: targetPort,
        path: url.pathname + url.search,
        method: 'POST',
        headers: {
          'content-type': 'application/json; charset=utf-8',
          'content-length': String(payload.length),
          connection: 'close',
          ...headers,
        },
        ...(tunnelSocket ? { createConnection: () => tunnelSocket } : {}),
      },
      res => {
        const chunks = [];
        let total = 0;
        res.on('data', chunk => {
          total += chunk.length;
          if (total > MAX_RESPONSE_BYTES) {
            req.destroy(new Error('response-too-large'));
            finish(new Error('response-too-large'));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          try { tunnelSocket?.end?.(); } catch {}
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try { json = JSON.parse(text); } catch {}
          finish(null, { status: res.statusCode ?? 0, text, json });
        });
        res.on('error', err => finish(err));
      },
    );
    const onAbort = () => {
      req.destroy(signal?.reason instanceof Error ? signal.reason : new Error('aborted'));
      finish(new Error('aborted'));
    };
    let timer;
    req.on('error', err => finish(err));
    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener('abort', onAbort, { once: true });
    timer = setTimeout(() => {
      req.destroy(new Error('timeout'));
      finish(new Error('timeout'));
    }, Math.max(1000, timeoutMs));
    timer.unref?.();
    req.end(payload);
  });
}

export function parseGeminiGroundingResponse(data) {
  const candidate = Array.isArray(data?.candidates) ? data.candidates[0] : null;
  const parts = Array.isArray(candidate?.content?.parts) ? candidate.content.parts : [];
  // 严格过滤掉 Gemini 思考块 (part.thought === true)，绝不把内部推理放进搜索结果
  const answerText = parts
    .filter(part => part && part.thought !== true && typeof part.text === 'string')
    .map(part => part.text)
    .join('\n')
    .replace(/\[\d+(?:\s*,\s*\d+)*\]/gu, '')
    .trim();

  const grounding = candidate?.groundingMetadata ?? {};
  const chunks = Array.isArray(grounding.groundingChunks) ? grounding.groundingChunks : [];
  const sources = [];
  for (const chunk of chunks) {
    const web = chunk?.web;
    if (!web || typeof web !== 'object') continue;
    const url = typeof web.uri === 'string' ? web.uri.trim() : '';
    const title = typeof web.title === 'string' ? web.title.trim() : '';
    if (url || title) sources.push({ title, url });
  }
  const queries = Array.isArray(grounding.webSearchQueries)
    ? grounding.webSearchQueries.filter(q => typeof q === 'string' && q.trim())
    : [];

  return { answerText, sources, queries, usage: geminiUsage(data) };
}

function geminiUsage(data) {
  const meta = data?.usageMetadata;
  return meta && typeof meta === 'object'
    ? {
      inputTokens: Math.max(0, Number(meta.promptTokenCount ?? 0) - Number(meta.cachedContentTokenCount ?? 0)),
      cacheReadTokens: Math.max(0, Number(meta.cachedContentTokenCount ?? 0)),
      outputTokens: Math.max(0, Number(meta.candidatesTokenCount ?? 0) + Number(meta.thoughtsTokenCount ?? 0)),
      totalTokens: Math.max(0, Number(meta.totalTokenCount ?? 0)),
    }
    : null;
}

export async function generateGeminiTextViaProxy({
  model, messages, apiKey, baseUrl = DEFAULT_GEMINI_BASE_URL, maxOutputTokens = 4096, temperature,
  signal, proxyUrl, timeoutMs = 60_000, requestImpl = postJsonViaHttps,
} = {}) {
  const fail = (code, error, status = 0, usage = null) => ({ ok: false, text: '', usage, status, error, code });
  if (!apiKey) return fail('AUTH', 'no-api-key');
  if (typeof model !== 'string' || !model.trim() || !Array.isArray(messages) || messages.some(m => !m)) return fail('INVALID_REQUEST', 'missing-model-or-messages');
  const system = [], contents = [];
  for (const { role, content } of messages) {
    const text = Array.isArray(content) ? content.map(p => p?.text ?? '').join('') : content;
    if (typeof text !== 'string' || !text) continue;
    if (role === 'system') system.push({ text });
    else contents.push({ role: ['assistant', 'model'].includes(role) ? 'model' : 'user', parts: [{ text }] });
  }
  if (!contents.length) return fail('INVALID_REQUEST', 'empty-contents');
  if (signal?.aborted) return fail('TRANSPORT', 'aborted');
  const config = { maxOutputTokens, ...(Number.isFinite(temperature) ? { temperature } : {}) };
  try {
    const endpoint = (baseUrl || DEFAULT_GEMINI_BASE_URL).replace(/\/+$/, '') + '/models/' + encodeURIComponent(model) + ':generateContent';
    if (new URL(endpoint).protocol !== 'https:') return fail('INVALID_REQUEST', 'https-required');
    const proxy = proxyUrl ?? await resolveProxyUrl();
    const send = generationConfig => requestImpl(endpoint, {
      headers: { 'x-goog-api-key': apiKey }, timeoutMs, signal, proxyUrl: proxy,
      body: { contents, ...(system.length ? { systemInstruction: { parts: system } } : {}), generationConfig },
    });
    let res = await send({ ...config, thinkingConfig: { thinkingLevel: 'LOW' } });
    if (!signal?.aborted && res.status === 400 && /thinking/i.test(res.json?.error?.message ?? res.text ?? '')) res = await send(config);
    const { status, json } = res;
    if (!(status >= 200 && status < 300)) {
      let code = 'INVALID_REQUEST';
      if (status === 429 || json?.error?.status === 'RESOURCE_EXHAUSTED') code = 'QUOTA';
      else if ([401, 403].includes(status) || /API_KEY_INVALID|api key not valid/i.test(json?.error?.message ?? res.text ?? '')) code = 'AUTH';
      else if (status >= 500 || !status || status === 408) code = 'TRANSPORT';
      return fail(code, 'http-' + status, status);
    }
    const parts = json?.candidates?.[0]?.content?.parts;
    const text = Array.isArray(parts) ? parts.filter(p => p?.thought !== true && typeof p?.text === 'string').map(p => p.text).join('').trim() : '';
    const usage = geminiUsage(json);
    return text ? { ok: true, text, usage, status, error: null, code: null } : fail('INVALID_REQUEST', 'empty-response', status, usage);
  } catch {
    return fail('TRANSPORT', signal?.aborted ? 'aborted' : 'proxy connection failed');
  }
}

export async function searchWithGemini({
  query,
  model,
  apiKey,
  baseUrl = DEFAULT_GEMINI_BASE_URL,
  timeoutMs = 12_000,
  signal = null,
  proxyUrl = undefined,
  requestImpl = postJsonViaHttps,
} = {}) {
  const clean = String(query ?? '').trim();
  const cleanModel = String(model ?? '').trim();
  if (!clean) return { ok: false, error: 'empty-query' };
  if (!cleanModel || !cleanModel.toLowerCase().includes('gemini')) return { ok: false, error: 'not-gemini-model' };
  if (!apiKey) return { ok: false, error: 'no-api-key' };

  const effectiveProxy = proxyUrl === undefined ? await resolveProxyUrl() : proxyUrl;
  const endpoint = `${String(baseUrl || DEFAULT_GEMINI_BASE_URL).replace(/\/+$/u, '')}/models/${encodeURIComponent(cleanModel)}:generateContent`;
  const body = {
    systemInstruction: { parts: [{ text: SEARCH_SYSTEM_PROMPT }] },
    contents: [{ role: 'user', parts: [{ text: clean }] }],
    tools: [{ google_search: {} }],
    generationConfig: {
      temperature: 0.1,
      maxOutputTokens: 2048,
      thinkingConfig: { thinkingLevel: 'LOW' },
    },
  };

  try {
    let res = await requestImpl(endpoint, {
      headers: { 'x-goog-api-key': apiKey },
      body,
      timeoutMs,
      signal,
      proxyUrl: effectiveProxy,
    });
    if (res.status === 400 && /thinking/i.test(String(res.json?.error?.message ?? ''))) {
      const fallbackBody = { ...body, generationConfig: { temperature: 0.1, maxOutputTokens: 2048 } };
      res = await requestImpl(endpoint, {
        headers: { 'x-goog-api-key': apiKey },
        body: fallbackBody,
        timeoutMs,
        signal,
        proxyUrl: effectiveProxy,
      });
    }
    if (res.status < 200 || res.status >= 300) {
      const apiMsg = res.json?.error?.message || `http-${res.status}`;
      return { ok: false, status: res.status, error: apiMsg };
    }
    const parsed = parseGeminiGroundingResponse(res.json);
    if (!parsed.answerText && parsed.sources.length === 0) {
      return { ok: false, error: 'empty-grounding-response', usage: parsed.usage };
    }
    return {
      ok: true,
      model: cleanModel,
      answerText: parsed.answerText,
      sources: parsed.sources,
      queries: parsed.queries,
      usage: parsed.usage,
    };
  } catch (err) {
    return { ok: false, error: err?.message || 'gemini-search-failed' };
  }
}

// dev.79：两段式接话闸门的模型段——问一句模型「这条/这一波话题该不该接」。
// 3.2.17：支持直接调用 DSH 已配置的任意模型路由（优先经 host llmRunner），未传 llmRunner 时保留 dashscope 直连回退。
// 失败一律降级为「不接」：宁可少说一句，也不能因为判断失灵把群里每条消息都回一遍。
import https from 'node:https';

const agent = new https.Agent({ keepAlive: false });

function postJson(url, { headers, body, signal }) {
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    const request = https.request({
      hostname: target.hostname, port: target.port || 443, path: target.pathname + target.search,
      method: 'POST', agent, headers: { ...headers, 'content-length': Buffer.byteLength(body) },
    }, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => {
        const payload = Buffer.concat(chunks).toString('utf8');
        resolve({
          status: response.statusCode ?? 0,
          ok: (response.statusCode ?? 0) >= 200 && (response.statusCode ?? 0) < 300,
          json: async () => { try { return JSON.parse(payload); } catch { return null; } },
        });
      });
      response.on('error', reject);
    });
    request.on('error', reject);
    if (signal) {
      if (signal.aborted) request.destroy(Object.assign(new Error('aborted'), { name: 'AbortError' }));
      else signal.addEventListener('abort', () => request.destroy(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true });
    }
    request.end(body);
  });
}

export const DEFAULT_WAKE_JUDGE_MODEL = 'qwen3.8-flash';
export const DEFAULT_WAKE_JUDGE_BASE = 'https://dashscope.aliyuncs.com/compatible-mode/v1';

const SYSTEM = persona => `你在判断一个微信群聊角色「${persona}」该不该接某一条消息。
只输出「接」或「不接」。
该接：@ 了她、叫了她的名字、当面问她、明显在拿她开玩笑或玩她的梗、有人点名要她说话。
不该接：明显在跟别人说话、自言自语、单纯感叹或复读、在讨论和别人有关的事、纯报备。
拿不准的时候选不接。`;

const TOPIC_SYSTEM = persona => `你在为一个微信群聊角色「${persona}」做旁听插话筛选。
判断这一小波新消息里，是否有明确的切入点，适合「${persona}」像熟人群友一样接话。
只输出一行严格 JSON：{"wake":true或false,"pick":1到消息数的整数,"reason":"12字以内理由"}。
应该接（wake=true）：有明确向群友开放的问句或话题、能自然接住的梗或调侃，或有人间接提到她、延续她刚才的话，让她有具体的接话理由。
不该接（wake=false）：例行闲聊、寒暄报备、勉强找话搭腔、两人来回对话、顺口一提无需回应，或纯表情和复读（如哈哈/+1/打卡）。
结合前后文判断切入点是否成立。若为 true，pick 选最适合接话的那一条序号。`;

const clip = (value, max) => {
  const body = String(value ?? '').replace(/\s+/gu, ' ').trim();
  return body.length > max ? body.slice(0, Math.max(1, max - 1)) + '…' : body;
};

export function stripThinkingAndFences(raw) {
  let out = String(raw ?? '').trim();
  out = out.replace(/<(?:think|thought|reasoning)>[\s\S]*?<\/(?:think|thought|reasoning)>/giu, ' ');
  out = out.replace(/<(?:think|thought|reasoning)>[\s\S]*$/giu, ' ');
  const fence = out.match(/```(?:json)?\s*([\s\S]*?)\s*```/iu);
  if (fence) out = fence[1];
  return out.trim();
}

export function parseTopicVerdict(raw, burstLength) {
  const cleaned = stripThinkingAndFences(raw);
  if (!cleaned) return { wake: false, reason: 'model-wake-unclear' };

  const jsonStart = cleaned.indexOf('{');
  const jsonEnd = cleaned.lastIndexOf('}');
  if (jsonStart >= 0 && jsonEnd > jsonStart) {
    try {
      const parsed = JSON.parse(cleaned.slice(jsonStart, jsonEnd + 1));
      if (typeof parsed?.wake === 'boolean') {
        if (!parsed.wake) {
          return { wake: false, reason: 'model-wake-refused', note: parsed.reason ? clip(parsed.reason, 24) : '' };
        }
        const pickNum = Number(parsed.pick);
        const pick = Number.isInteger(pickNum) && pickNum >= 1 && pickNum <= burstLength ? pickNum : burstLength;
        return { wake: true, pick, reason: 'model-wake', note: parsed.reason ? clip(parsed.reason, 24) : '' };
      }
    } catch {}
  }

  const verdict = cleaned.replace(/^[\s`*_"'“”「」]+|[\s`*_"'“”「」。.!！]+$/gu, '');
  if (verdict === '不接') return { wake: false, reason: 'model-wake-refused' };
  if (verdict === '接') return { wake: true, pick: burstLength, reason: 'model-wake' };
  return { wake: false, reason: 'model-wake-unclear' };
}

export function isWakeJudgeErrorReason(reason) {
  const r = String(reason ?? '');
  if (!r || r === 'model-wake' || r === 'model-wake-refused' || r === 'empty-burst') return false;
  return r === 'model-wake-failed'
    || r === 'model-wake-timeout'
    || r === 'model-wake-no-key'
    || r === 'model-wake-bad-response'
    || r === 'model-wake-unclear'
    || r.startsWith('model-wake-http-');
}

/**
 * @param {object} options
 * @param {string} [options.persona] 她的名字，用于提示词
 * @param {string} [options.provider] DSH 供应方 ID（可选）
 * @param {string} [options.model] 模型 ID
 * @param {string} [options.apiKey] dashscope key（当未提供 llmRunner 时的回退凭据）
 * @param {string} [options.baseUrl]
 * @param {number} [options.timeoutMs]
 * @param {number} [options.maxChars]
 * @param {Function} [options.llmRunner] host 提供的 DSH 模型调用函数
 * @param {Function} [options.fetchImpl] 测试注入
 * @param {() => number} [options.now]
 */
export function createWakeJudge({
  persona = '羽羽',
  provider = '',
  apiKey = '',
  baseUrl = DEFAULT_WAKE_JUDGE_BASE,
  model = DEFAULT_WAKE_JUDGE_MODEL,
  timeoutMs = 8000,
  maxChars = 80,
  llmRunner = null,
  fetchImpl,
  now = Date.now,
} = {}) {
  const stats = {
    calls: 0,
    accepted: 0,
    refused: 0,
    failed: 0,
    lastError: null,
    lastMs: null,
    lastAt: null,
    lastReason: null,
    lastRoute: null,
  };

  async function askModel({ system, user, maxTokens = 8, signal = null }) {
    const started = now();
    if (typeof llmRunner === 'function') {
      stats.calls++;
      try {
        const res = await llmRunner({
          provider,
          model,
          system,
          userText: user,
          maxTokens,
          temperature: 0,
          timeoutMs,
          signal,
          disableReasoning: true,
        });
        const ms = Number.isFinite(res?.ms) ? res.ms : Math.max(0, now() - started);
        if (res?.route) stats.lastRoute = `${res.route.provider}/${res.route.model}`;
        if (!res?.ok) {
          stats.failed++;
          const errCode = String(res?.error || 'failed');
          stats.lastError = errCode;
          stats.lastAt = Date.now();
          const reason = errCode === 'no-dsh-model' ? 'model-wake-no-key'
            : errCode === 'timeout' || errCode === 'aborted' ? 'model-wake-timeout'
            : 'model-wake-failed';
          return { ok: false, reason, ms };
        }
        stats.lastMs = ms;
        stats.lastAt = Date.now();
        stats.lastError = null;
        return { ok: true, raw: String(res.text ?? '').trim(), ms };
      } catch {
        stats.failed++;
        stats.lastError = 'network';
        stats.lastAt = Date.now();
        return { ok: false, reason: 'model-wake-failed' };
      }
    }

    if (!apiKey) return { ok: false, reason: 'model-wake-no-key' };
    const body = JSON.stringify({
      model, temperature: 0, max_tokens: maxTokens,
      messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
    });
    const url = String(baseUrl).replace(/\/+$/u, '') + '/chat/completions';
    const init = { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + apiKey }, body };
    stats.calls++;
    const controller = new AbortController();
    const timeoutSig = controller.signal;
    const reqSig = signal ? AbortSignal.any([signal, timeoutSig]) : timeoutSig;
    const timer = setTimeout(() => controller.abort(), Math.max(1000, timeoutMs));
    timer.unref?.();
    try {
      const response = await (fetchImpl ? fetchImpl(url, { ...init, signal: reqSig }) : postJson(url, { ...init, signal: reqSig }));
      if (!response.ok) {
        stats.failed++; stats.lastError = 'http-' + response.status; stats.lastAt = Date.now();
        return { ok: false, reason: 'model-wake-http-' + response.status };
      }
      const data = await response.json().catch(() => null);
      const raw = data?.choices?.[0]?.message?.content;
      if (typeof raw !== 'string' || !raw.trim()) {
        stats.failed++; stats.lastError = 'bad-response'; stats.lastAt = Date.now();
        return { ok: false, reason: 'model-wake-bad-response' };
      }
      const ms = Math.max(0, now() - started);
      stats.lastMs = ms; stats.lastAt = Date.now(); stats.lastError = null;
      stats.lastRoute = model;
      return { ok: true, raw: raw.trim(), ms };
    } catch (error) {
      const aborted = error?.name === 'AbortError' || error?.code === 'ABORT_ERR';
      stats.failed++; stats.lastError = aborted ? 'timeout' : 'network'; stats.lastAt = Date.now();
      return { ok: false, reason: aborted ? 'model-wake-timeout' : 'model-wake-failed' };
    } finally {
      clearTimeout(timer);
    }
  }

  /** 单条旧路径判别，兼容原有 `rules+model` 单条测试与调用。 */
  async function judge({ text = '', senderName = '', recent = [], signal = null } = {}) {
    const history = (Array.isArray(recent) ? recent : []).slice(-6)
      .map(item => `${item.name ? clip(item.name, 40) + '：' : ''}${clip(item.text, 60)}`)
      .filter(Boolean);
    const user = `${history.length ? '【最近几条】\n' + history.join('\n') + '\n' : ''}【这一条】${senderName ? clip(senderName, 40) + '：' : ''}${clip(text, maxChars)}`;
    const res = await askModel({ system: SYSTEM(persona), user, maxTokens: 8, signal });
    if (!res.ok) return { wake: false, reason: res.reason };
    const said = stripThinkingAndFences(res.raw);
    // 只接受明确的完整判定，避免把「拒绝接话」「接不了」误读为同意。
    const verdict = said.replace(/^[\s`*_"'“”「」]+|[\s`*_"'“”「」。.!！]+$/gu, '');
    if (verdict === '不接') { stats.refused++; stats.lastReason = 'model-wake-refused'; return { wake: false, reason: 'model-wake-refused', raw: res.raw, ms: res.ms }; }
    if (verdict === '接') { stats.accepted++; stats.lastReason = 'model-wake'; return { wake: true, reason: 'model-wake', raw: res.raw, ms: res.ms }; }
    stats.refused++; stats.lastReason = 'model-wake-unclear'; return { wake: false, reason: 'model-wake-unclear', raw: res.raw, ms: res.ms };
  }

  /** 连续群聊话题级判别：带着近期梗概与前文，判断这一小波新消息值不值得顺口插话。 */
  async function judgeTopic({ chatName = '', summary = '', recent = [], burst = [], signal = null } = {}) {
    if (!Array.isArray(burst) || !burst.length) return { wake: false, reason: 'empty-burst' };
    const parts = [];
    if (chatName) parts.push(`【群名】${clip(chatName, 40)}`);
    if (summary) parts.push(`【近期话题梗概】\n${clip(summary, 320)}`);
    const recentLines = (Array.isArray(recent) ? recent : []).slice(-10)
      .map(item => `${item.name ? clip(item.name, 30) + '：' : ''}${clip(item.text, 80)}`)
      .filter(Boolean);
    if (recentLines.length) parts.push(`【刚才的群聊】\n${recentLines.join('\n')}`);
    const burstLines = burst.map((item, idx) =>
      `#${idx + 1} ${item.senderName ? clip(item.senderName, 30) + '：' : ''}${clip(item.text, maxChars)}`
    );
    parts.push(`【刚冒出的新消息】\n${burstLines.join('\n')}`);

    const res = await askModel({ system: TOPIC_SYSTEM(persona), user: parts.join('\n\n'), maxTokens: 48, signal });
    if (!res.ok) return { wake: false, reason: res.reason };
    const verdict = parseTopicVerdict(res.raw, burst.length);
    if (verdict.wake) stats.accepted++;
    else stats.refused++;
    stats.lastReason = verdict.reason;
    return { ...verdict, raw: res.raw, ms: res.ms };
  }

  return {
    judge,
    judgeTopic,
    stats,
    settings: { provider, model, baseUrl, enabled: Boolean(llmRunner || apiKey) },
  };
}

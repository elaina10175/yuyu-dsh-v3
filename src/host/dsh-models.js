// DSH 原生模型目录发现与一次性轻量推理调用（仅消费 DSH llm / agentDefaultModel，不触碰外部凭据）。

import { captureStreamUsage } from './token-usage.js';

function validRoute(selection) {
  if (!selection || typeof selection !== 'object') return null;
  const provider = typeof selection.provider === 'string' ? selection.provider.trim() : '';
  const model = typeof selection.model === 'string' ? selection.model.trim() : '';
  if (!provider || !model) return null;
  const effort = typeof selection.reasoningEffort === 'string' ? selection.reasoningEffort.trim() : '';
  return effort ? { provider, model, reasoningEffort: effort } : { provider, model };
}

function extractReasoningEfforts(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    const id = typeof item === 'string' ? item.trim() : (typeof item?.id === 'string' ? item.id.trim() : '');
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

function fillModelCapabilities(entry, info) {
  if (!entry.reasoningEfforts) {
    const efforts = extractReasoningEfforts(info?.reasoning?.efforts);
    if (efforts.length) entry.reasoningEfforts = efforts;
  }
  const modalities = info?.inputModalities;
  if (entry.supportsImage === undefined && Array.isArray(modalities)) {
    entry.supportsImage = modalities.includes('image');
  }
}

async function withTimeout(promise, timeoutMs) {
  let timer;
  try {
    return await Promise.race([
      Promise.resolve(promise),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('list-models-timeout')), Math.max(200, timeoutMs));
        timer.unref?.();
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export async function listDshModels(ctx, { timeoutMs = 4000 } = {}) {
  const llm = ctx?.get?.('llm') ?? null;
  let defaultRoute = null;
  try {
    defaultRoute = validRoute(ctx?.get?.('agentDefaultModel')?.currentSelection?.());
  } catch {}
  if (!llm) {
    return { available: false, defaultRoute, providers: [] };
  }

  let rawProviders = [];
  try {
    const listed = typeof llm.listProviders === 'function' ? llm.listProviders() : [];
    rawProviders = Array.isArray(listed) ? listed : [];
  } catch {
    rawProviders = [];
  }

  const providers = [];
  const byId = new Map();
  for (const item of rawProviders) {
    const id = typeof item?.id === 'string' ? item.id.trim() : '';
    if (!id || byId.has(id)) continue;
    const name = typeof item?.name === 'string' && item.name.trim() ? item.name.trim() : id;
    let rawModels = [];
    try {
      const listed = typeof llm.listModels === 'function' ? await withTimeout(llm.listModels(id), timeoutMs) : [];
      rawModels = Array.isArray(listed) ? listed : [];
    } catch {
      rawModels = [];
    }
    const models = [];
    const seenModels = new Set();
    for (const model of rawModels) {
      const modelId = typeof model?.id === 'string' ? model.id.trim() : '';
      if (!modelId || seenModels.has(modelId)) continue;
      seenModels.add(modelId);
      const modelName = typeof model?.name === 'string' && model.name.trim() ? model.name.trim() : modelId;
      const entryModel = { id: modelId, name: modelName };
      fillModelCapabilities(entryModel, model);
      models.push(entryModel);
    }
    const entry = { id, name, models };
    byId.set(id, entry);
    providers.push(entry);
  }

  if (defaultRoute) {
    let entry = byId.get(defaultRoute.provider);
    if (!entry) {
      entry = { id: defaultRoute.provider, name: defaultRoute.provider, models: [] };
      byId.set(entry.id, entry);
      providers.push(entry);
    }
    if (!entry.models.some(m => m.id === defaultRoute.model)) {
      entry.models.unshift({ id: defaultRoute.model, name: defaultRoute.model });
    }
  }

  if (typeof llm.resolveModelInfo === 'function') {
    const infoTimeout = Math.min(800, Math.max(200, timeoutMs));
    for (const { id, models } of providers) {
      await Promise.all(models.map(async entryModel => {
        if (entryModel.reasoningEfforts && entryModel.supportsImage !== undefined) return;
        try {
          const info = await withTimeout(llm.resolveModelInfo(id, entryModel.id), infoTimeout);
          fillModelCapabilities(entryModel, info);
        } catch {}
      }));
    }
  }
  return { available: true, defaultRoute, providers };
}

export async function resolveDshRoute(ctx, { provider = '', model = '', timeoutMs = 4000 } = {}) {
  const llm = ctx?.get?.('llm') ?? null;
  if (!llm || typeof llm.stream !== 'function') return null;

  const p = String(provider ?? '').trim();
  const m = String(model ?? '').trim();

  if (p && m && m !== 'auto') {
    return { provider: p, model: m };
  }

  let defaultRoute = null;
  try {
    defaultRoute = validRoute(ctx?.get?.('agentDefaultModel')?.currentSelection?.());
  } catch {}

  if (!p && m && m !== 'auto') {
    const catalog = await listDshModels(ctx, { timeoutMs });
    for (const entry of catalog.providers) {
      if (entry.models.some(item => item.id === m)) {
        return { provider: entry.id, model: m };
      }
    }
    if (defaultRoute?.model === m) return defaultRoute;
    return null;
  }

  if (p) {
    if (defaultRoute?.provider === p) return defaultRoute;
    const catalog = await listDshModels(ctx, { timeoutMs });
    const found = catalog.providers.find(entry => entry.id === p);
    if (found?.models?.length) return { provider: found.id, model: found.models[0].id };
    return null;
  }

  if (defaultRoute) return defaultRoute;
  const catalog = await listDshModels(ctx, { timeoutMs });
  for (const entry of catalog.providers) {
    if (entry.models.length) return { provider: entry.id, model: entry.models[0].id };
  }
  return null;
}

export async function streamDshText(ctx, {
  provider = '',
  model = '',
  reasoningEffort: requestedEffort = '',
  system = '',
  userText = '',
  image = null,
  maxTokens = 128,
  temperature = 0,
  timeoutMs = 10_000,
  signal = null,
  disableReasoning = true,
  recordUsage = true,
} = {}) {
  const llm = ctx?.get?.('llm') ?? null;
  const started = Date.now();
  if (!llm || typeof llm.stream !== 'function') {
    return { ok: false, error: 'no-dsh-model', route: null, text: '', ms: 0 };
  }

  const route = await resolveDshRoute(ctx, { provider, model, timeoutMs: Math.min(4000, Math.max(500, timeoutMs)) });
  if (!route) {
    return { ok: false, error: 'no-dsh-model', route: null, text: '', ms: Date.now() - started };
  }

  const timeoutSignal = AbortSignal.timeout(Math.max(1000, Number(timeoutMs) || 10_000));
  const reqSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;

  const cleanRequestedEffort = typeof requestedEffort === 'string' ? requestedEffort.trim() : '';
  let reasoningEffort = cleanRequestedEffort || undefined;
  if ((disableReasoning || image || cleanRequestedEffort) && typeof llm.resolveModelInfo === 'function') {
    try {
      const info = await llm.resolveModelInfo(route.provider, route.model, reqSignal);
      if (image && Array.isArray(info?.inputModalities) && !info.inputModalities.includes('image')) {
        return { ok: false, error: 'image-unsupported', route, text: '' };
      }
      const efforts = info?.reasoning?.efforts;
      if (Array.isArray(efforts) && efforts.length) {
        if (cleanRequestedEffort) {
          reasoningEffort = efforts.some(item => item?.id === cleanRequestedEffort) ? cleanRequestedEffort : undefined;
        } else if (disableReasoning && efforts.some(item => item?.id === 'off')) {
          reasoningEffort = 'off';
        }
      }
    } catch {}
  }

  let text = '';
  let finish = null;
  const meter = captureStreamUsage(ctx, route);
  try {
    const request = {
      provider: route.provider,
      model: route.model,
      purpose: 'compaction',
      ...(system ? { system: String(system) } : {}),
      messages: [{ role: 'user', content: [...(image ? [image] : []), { type: 'text', text: String(userText ?? '') }] }],
      maxTokens: Math.max(8, Number(maxTokens) || 128),
      temperature: Number.isFinite(temperature) ? temperature : 0,
      ...(reasoningEffort ? { reasoningEffort } : {}),
      signal: reqSignal,
    };
    reqSignal.throwIfAborted();
    for await (const chunk of llm.stream(request)) {
      meter.observe(chunk);
      if (chunk?.type === 'error') {
        const code = image && (chunk.error?.code || chunk.failure?.code || chunk.code);
        return { ok: false, error: typeof code === 'string' && code ? code : 'stream-failed', route, text: '' };
      }
      if (chunk?.type === 'text-delta' && typeof chunk.text === 'string') {
        text += chunk.text;
      } else if (chunk?.type === 'finish') {
        finish = chunk.reason ?? null;
      }
    }
    const clean = text.trim();
    const ms = Date.now() - started;
    if (finish?.kind === 'stop' || (finish?.kind === 'max-tokens' && clean)) {
      return { ok: true, text: clean, route, ms, error: null, usage: meter.usage };
    }
    return { ok: false, text: clean, route, ms, error: finish?.failure?.code || finish?.kind || 'incomplete', usage: meter.usage };
  } catch (error) {
    const ms = Date.now() - started;
    const aborted = signal?.aborted ? 'aborted' : (timeoutSignal.aborted || error?.name === 'AbortError' || error?.code === 'ABORT_ERR' ? 'timeout' : null);
    return {
      ok: false,
      text: '',
      route,
      ms,
      usage: meter.usage,
      error: aborted || error?.code || error?.message || 'stream-failed',
    };
  } finally {
    if (recordUsage) meter.record();
  }
}

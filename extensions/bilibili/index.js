// 羽羽官方内置扩展：B 站自主生态（extensions/bilibili/index.js）
// 职责：
// 1. 激活 storage / auth / public-boundary / tools / scheduler；
// 2. 挂载主导航标签「B 站」（tabId: 'bili'），关闭扩展自动隐藏并回退「扩展中心」；
// 3. 注册 /api/yuyu/ext/bilibili/* 局部回环管理接口（扫码登录、核验、巡航控制、actions.sqlite 核销与配置）；
// 4. 注册动态工具 bili_control（锁死 owner-private，仅主人私聊真实用户回合可用）；
// 5. 注册内部 builtin 服务 bilibili.runtime 供宿主微信联动桥按需接入（扩展关闭时自动注销，核心零报错）。
import { openSync, readSync, fstatSync, closeSync, existsSync } from 'node:fs';
import { createBiliStorage } from './storage.js';
import { createBiliAuth } from './auth.js';
import { createBiliPublicBoundary } from './public-boundary.js';
import { createBiliTools } from './tools.js';
import { createBiliScheduler } from './scheduler.js';
import { readAccountState } from './dynamic-state.js';
import { dayKey, publicRecord, timeMs, videoRecords } from './records.js';

import { createBiliControl } from '../../src/bili/bili-control.js';
import { biliFetch } from '../../src/bili/bili-http.js';

const ALLOWED_CONFIG_KEYS = new Set([
  'persona', 'night', 'preferences', 'quota', 'limits', 'dynamics',
  'interact', 'listen', 'share', 'fishGuard', 'peakOffload', 'draftModel',
]);
const DYNAMIC_KINDS_META = [
  { kind: 'best', label: '今日高分视频', defaultSlot: 8 },
  { kind: 'game', label: '游戏 AI 二创', defaultSlot: 12 },
  { kind: 'anime', label: '动漫杂谈/新番', defaultSlot: 16 },
  { kind: 'gaming', label: '单机/游戏区', defaultSlot: 20 },
];

function readTailJsonl(file, maxLines = 10, maxBytes = 65_536) {
  if (!file || !existsSync(file)) return [];
  let fd;
  try {
    fd = openSync(file, 'r');
    const size = fstatSync(fd).size;
    if (size <= 0) return [];
    const start = Math.max(0, size - maxBytes);
    const buf = Buffer.alloc(size - start);
    readSync(fd, buf, 0, buf.length, start);
    const text = buf.toString('utf8');
    const lines = text.split(/\r?\n/u);
    if (start > 0) lines.shift();
    const out = [];
    for (let i = lines.length - 1; i >= 0 && out.length < maxLines; i--) {
      const line = lines[i].trim();
      if (!line) continue;
      try {
        const parsed = JSON.parse(line);
        if (parsed && typeof parsed === 'object') out.push(parsed);
      } catch {}
    }
    return out;
  } catch {
    return [];
  } finally {
    if (fd !== undefined) { try { closeSync(fd); } catch {} }
  }
}

async function readJsonBody(req, maxBytes = 32_768) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) throw Object.assign(new Error('请求体过大'), { status: 413 });
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw Object.assign(new Error('请求体不是合法 JSON'), { status: 400 });
  }
}

function validateConfigPatch(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw Object.assign(new Error('配置必须是 JSON 对象'), { status: 400 });
  }
  const clean = {};
  for (const [k, v] of Object.entries(body)) {
    if (!ALLOWED_CONFIG_KEYS.has(k)) {
      throw Object.assign(new Error(`不允许通过此接口修改配置段：${k}`), { status: 400 });
    }
    if (!v || typeof v !== 'object' || Array.isArray(v)) {
      throw Object.assign(new Error(`配置段「${k}」必须是 JSON 对象`), { status: 400 });
    }
    clean[k] = v;
  }
  return clean;
}

export async function activate(api) {
  const fetchImpl = api.builtin?.customFetch ?? biliFetch;
  const storage = createBiliStorage({ dataDir: api.dataDir });
  const auth = createBiliAuth({ storage, fetchImpl });
  const boundary = createBiliPublicBoundary({
    storage,
    getPublicPersona: api.builtin?.getPublicPersona ?? null,
    draftText: api.builtin?.draftText ?? null,
  });
  let scheduler = null;
  const tools = createBiliTools({
    storage,
    auth,
    getEffectiveConfig: () => scheduler?.effectiveConfig?.(),
    fetchImpl,
    signal: api.signal,
  });
  // 测试环境下避免起后台 60s 定时器造成无谓网络轮询
  const tickIntervalMs = process.env.NODE_TEST_CONTEXT ? 0 : 60_000;
  scheduler = createBiliScheduler({
    storage,
    auth,
    tools,
    boundary,
    getExtConfig: () => api.config.get(),
    getStoredExtConfig: () => api.config.getStored?.() ?? {},
    saveExtConfig: patch => api.config.set(patch),
    emitSignal: sig => api.proactive.emitSignal(sig),
    logger: msg => api.log(msg),
    dshHome: api.builtin?.dshHome ?? '',
    tickIntervalMs,
    signal: api.signal,
  });
  // 独立测试/未挂宿主 controlBili 时也具备串行队列、60s 冷却与队内二次 authorize
  const localControlGate = createBiliControl({
    getService: () => ({
      status: () => scheduler.status(),
      pause: () => scheduler.pause(),
      resume: () => scheduler.resume(),
      wakeNow: opts => scheduler.wakeNow(opts),
      listenNow: opts => scheduler.listenNow(opts),
      setPeakOffload: enabled => scheduler.setPeakOffload(enabled),
    }),
    isEnabled: () => api.builtin?.isOwnerControlAllowed?.() ?? true,
  });

  const readActivitySummary = () => {
    const nowMs = Date.now();
    const today = dayKey(nowMs);
    const cfg = storage.readSettings();
    const selfMid = tools.getSelfMid?.() || auth.status().yuyu.mid || auth.status().yuyu.configMid || '';
    const dailyState = readAccountState(storage, 'daily-dynamic.json', selfMid);
    const attemptsFile = storage.readState('dynamic-attempts.json', {}) ?? {};
    const attemptsToday = attemptsFile.date === today ? attemptsFile : {};
    const dynCfg = cfg.dynamics ?? {};
    const kindsCfg = dynCfg.kinds && typeof dynCfg.kinds === 'object' ? dynCfg.kinds : {};
    const bjHour = new Date(nowMs + 8 * 3600_000).getUTCHours();

    const dynamics = DYNAMIC_KINDS_META.map(({ kind, label, defaultSlot }) => {
      const kCfg = kindsCfg[kind] ?? {};
      const slotVal = kCfg.slot === '' || kCfg.slot === null || kCfg.slot === undefined ? defaultSlot : Number(kCfg.slot);
      const slot = Number.isFinite(slotVal) ? slotVal : defaultSlot;
      const enabled = dynCfg.enabled !== false && kCfg.enabled !== false;
      const row = dailyState[kind];
      const postedToday = row?.date === today;
      const att = selfMid ? attemptsToday[`${selfMid}/${kind}`] : null;
      const retryAt = att && Number(att.retryAt) > nowMs ? Number(att.retryAt) : 0;
      const status = !enabled ? 'disabled'
        : postedToday ? 'posted'
          : retryAt ? 'cooldown'
            : bjHour >= slot ? 'due' : 'pending';
      return {
        kind,
        label,
        slot,
        enabled,
        status,
        posted: postedToday ? {
          atText: String(row.atText || ''),
          bvid: String(row.bvid || row.bv || ''),
          dynId: String(row.dynId || ''),
          card: row.card === true,
          game: row.game ?? null,
          score: row.score ?? null,
          chars: Number(row.chars ?? 0) || 0,
        } : null,
        retryAt: retryAt || null,
        attempts: Number(att?.count ?? 0) || 0,
      };
    });

    const nightState = storage.readState('whale-night.json', {}) ?? {};
    const listenState = storage.readState('whale-listen.json', {}) ?? {};
    const rawScores = storage.readState('scores.json', {}) ?? {};
    const recentScores = videoRecords(rawScores)
      .filter(publicRecord)
      .sort((a, b) => (timeMs(b.at) || Date.parse(b.date || 0) || 0) - (timeMs(a.at) || Date.parse(a.date || 0) || 0))
      .slice(0, 6)
      .map(r => ({
        bvid: String(r.bvid || ''),
        title: String(r.title || '').slice(0, 80),
        score: Number.isFinite(Number(r.score)) ? Number(r.score) : null,
        reason: String(r.reason || '').slice(0, 120),
        date: String(r.date || ''),
        at: r.at ?? null,
      }));
    const recentLogs = readTailJsonl(storage.stateFile('whale-log.jsonl'), 10).map(row => ({
      at: row.at ?? null,
      kind: String(row.kind ?? 'event'),
      target: row.target ? String(row.target) : '',
      note: row.note ? String(row.note).slice(0, 140) : '',
    }));

    const dm = cfg.draftModel && typeof cfg.draftModel === 'object' ? cfg.draftModel : null;
    const draftModel = dm?.provider && dm?.model
      ? {
          provider: String(dm.provider).trim(),
          model: String(dm.model).trim(),
          ...(dm.reasoningEffort ? { reasoningEffort: String(dm.reasoningEffort).trim() } : {}),
        }
      : null;

    return {
      today,
      draftModel,
      night: {
        date: String(nightState.date || ''),
        wakes: nightState.date === today ? Number(nightState.wakes ?? 0) : 0,
        lastWakeAt: nightState.lastWakeAt ?? null,
        pickedCount: Number(nightState.pickedCount ?? 0) || 0,
        scoredCount: Number(nightState.scoredCount ?? 0) || 0,
        commentedCount: Number(nightState.commentedCount ?? 0) || 0,
        favoritedCount: Number(nightState.favoritedCount ?? 0) || 0,
      },
      listen: {
        lastListenAt: listenState.lastListenAt ?? null,
      },
      dynamics,
      recentScores,
      recentLogs,
    };
  };

  // 1. 注册主导航标签页（启用扩展显示「B 站」，关闭自动隐藏并切回扩展中心）
  const fullStatus = () => ({
    ok: true,
    native: true,
    accounts: auth.status(),
    control: scheduler.status(),
    quota: tools.quotaToday(),
    actions: {
      counts: storage.actions.counts(),
      unknown: storage.actions.list({ status: 'unknown', limit: 20 }),
      recent: storage.actions.list({ limit: 8 }),
    },
    activity: readActivitySummary(),
    settings: storage.readSettings(),
    config: api.config.get(),
  });

  const resolveActionPayload = body => {
    const id = String(body?.id ?? '').trim();
    if (!id) throw Object.assign(new Error('缺少动作 id'), { status: 400 });
    const action = storage.actions.get(id);
    if (action?.actionType === 'dynamic' && body.status === 'confirmed') {
      if (typeof body.receiptId !== 'string' || !/^[1-9]\d*$/u.test(body.receiptId)) {
        throw Object.assign(new Error('请提供已确认的动态 ID'), { status: 400 });
      }
      if (!action.payload?.selfMid && (typeof body.selfMid !== 'string' || !/^[1-9]\d*$/u.test(body.selfMid))) {
        throw Object.assign(new Error('旧账本缺少账号归属，请核对动态作者 UID'), { status: 400 });
      }
    }
    const resolved = storage.actions.resolveUnknown(id, {
      status: String(body?.status ?? 'cancelled'),
      legacySelfMid: typeof body.selfMid === 'string' ? body.selfMid : '',
      receiptId: body.status === 'confirmed' && typeof body.receiptId === 'string' ? body.receiptId : '',
      note: typeof body?.note === 'string' ? body.note : '',
    });
    if (resolved.status === 'confirmed') tools.syncConfirmedDynamicState(resolved);
    return { ok: true, action: resolved };
  };

  api.registerPanel({
    id: 'bilibili-main-tab',
    mode: 'tab',
    tabId: 'bili',
    label: 'B 站',
    icon: 'bili',
    title: 'B 站自主生态',
    description: '羽羽 B 站双身份扫码登录、自主巡航、见闻分享、跨平台对齐与站内防重发账本。',
    actionTimeoutMs: 70000,
    getData: () => fullStatus(),
    async onAction(actionId, payload = {}, { signal } = {}) {
      const target = payload?.target === 'owner' ? 'owner' : 'yuyu';
      switch (actionId) {
        case 'qr:start':
          return auth.startQrLogin({
            target,
            expectedMid: typeof payload?.expectedMid === 'string' ? payload.expectedMid : '',
            expectedName: typeof payload?.expectedName === 'string' ? payload.expectedName : '',
            allowSameAsOwner: payload?.allowSameAsOwner === true,
            signal,
          });
        case 'qr:poll': {
          const id = String(payload?.id ?? '').trim();
          if (!id) throw Object.assign(new Error('缺少扫码会话 id'), { status: 400 });
          return auth.pollQrLogin(id, signal);
        }
        case 'qr:cancel':
          return auth.cancelQrLogin(String(payload?.id ?? ''));
        case 'auth:verify':
          return auth.verifyCredentials(target, signal);
        case 'auth:clear':
          return auth.clearCredentials(target);
        case 'actions:verify': {
          const id = String(payload?.id ?? '').trim();
          if (!id) throw Object.assign(new Error('缺少动作 id'), { status: 400 });
          return tools.verifyUnknownAction(id, signal);
        }
        case 'actions:resolve':
          return resolveActionPayload(payload);
        case 'config:setDraftModel': {
          if (payload?.clear === true || payload?.mode === 'auto' || !payload?.model || payload?.model === 'auto') {
            storage.saveSettings({ draftModel: null });
            return { ok: true, draftModel: null };
          }
          const provider = String(payload?.provider ?? '').trim();
          const model = String(payload?.model ?? '').trim();
          const reasoningEffort = String(payload?.reasoningEffort ?? '').trim();
          if (!provider || provider.length > 128 || !model || model.length > 256) {
            throw Object.assign(new Error('请选择有效的模型供应商与模型名称'), { status: 400 });
          }
          if (reasoningEffort && (reasoningEffort.length > 40 || !/^[a-zA-Z0-9._-]+$/u.test(reasoningEffort))) {
            throw Object.assign(new Error('思考档位参数无效'), { status: 400 });
          }
          const next = { provider, model, reasoningEffort };
          storage.saveSettings({ draftModel: next });
          return { ok: true, draftModel: next };
        }
        case 'dynamic:preview': {
          const kind = ['best', 'game', 'anime', 'gaming'].includes(payload?.kind) ? payload.kind : null;
          return scheduler.dynamicNow({ force: true, kind, dry: true });
        }
        case 'dynamic:run': {
          const kind = ['best', 'game', 'anime', 'gaming'].includes(payload?.kind) ? payload.kind : null;
          return scheduler.dynamicNow({ force: true, kind, dry: false });
        }
        default:
          throw Object.assign(new Error(`不支持的 B 站面板动作：${actionId}`), { status: 400 });
      }
    },
  });

  // 2. 注册 B 站平台身份适配器
  api.registerPlatform({
    id: 'bilibili',
    name: '哔哩哔哩',
    capabilities: ['qr-login', 'patrol', 'comment-listen', 'public-boundary', 'action-ledger'],
    status: () => ({ ok: true, ...auth.status(), scheduler: scheduler.status().scheduler }),
    getIdentity: () => {
      const s = auth.status();
      return { selfMid: s.yuyu.mid || s.yuyu.configMid, selfName: s.yuyu.name || s.yuyu.configName };
    },
  });

  // 3. 注册动态工具：主人私聊远控（强制 scopes: ['owner-private'] + 开关门控 + 串行队列 + 60s 冷却 + 队内二次鉴权）
  api.registerTool({
    name: 'bili_control',
    description: '仅限主人私聊调用：查看羽羽 B 站巡航状态与今日额度，或执行暂停、恢复、立即巡航、立即检查评论与开关峰时顺延。',
    scopes: ['owner-private'],
    when: () => api.builtin?.isOwnerControlAllowed?.() ?? true,
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['status', 'pause', 'resume', 'wakeNow', 'listenNow', 'setPeakOffload'] },
        force: { type: 'boolean' },
        peakOffload: { type: 'boolean' },
      },
      required: ['action'],
      additionalProperties: false,
    },
    async execute({ action, force, peakOffload }, meta) {
      const checkAuth = () => {
        if ((api.builtin?.isOwnerControlAllowed?.() ?? true) !== true) return false;
        if (typeof meta?.authorize === 'function' && meta.authorize() !== true) return false;
        return true;
      };
      if (!checkAuth()) {
        return { ok: false, blocked: true, error: 'B 站主人远程控制未开启或当前回合无权调用' };
      }
      if (action === 'setPeakOffload' && typeof peakOffload !== 'boolean') {
        return { ok: false, error: 'setPeakOffload 需要布尔值 peakOffload' };
      }
      if (action === 'setPeakOffload' ? force !== undefined : peakOffload !== undefined) {
        return { ok: false, error: 'B 站操作参数无效' };
      }
      const opts = action === 'setPeakOffload' ? { enabled: peakOffload } : force !== undefined ? { force } : {};
      const runner = typeof api.builtin?.controlBili === 'function'
        ? (a, o, m) => api.builtin.controlBili(a, o, m)
        : (a, o, m) => localControlGate.execute(a, o, m);
      const res = await runner(action, opts, { authorize: checkAuth });
      if (res?.ok !== true) {
        return { ok: false, ...(res?.blocked ? { blocked: true } : {}), error: res?.error || 'B 站操作暂未完成' };
      }
      if (action === 'status') {
        const state = res.scheduler?.lastError?.includes('重新扫码') ? '登录态已过期，请重新扫码' : res.loggedIn === false ? '未登录' : res.scheduler?.running ? '运行中' : '已暂停';
        return {
          ok: true,
          status: res,
          text: `B 站扩展${state}，峰时顺延${res.peakOffload ? '已开启' : '已关闭'}（当前${res.peakNow ? '高峰时段' : '空闲时段'}）。今日额度：普通评论 ${res.quotaToday?.comment ?? '—'}/${res.limits?.daily ?? '—'}、回复 ${res.quotaToday?.reply ?? '—'}/${res.limits?.replyDaily ?? '—'}、搭话 ${res.quotaToday?.ta ?? '—'}/${res.limits?.taDaily ?? '—'}。`,
        };
      }
      return res;
    },
  });

  // 4. 注册本机回环 HTTP 路由（/api/yuyu/ext/bilibili/*）
  api.registerRoute('GET', '/status', (_req, _res, { json }) => {
    json(200, fullStatus());
  });

  api.registerRoute('POST', '/qr/start', async (req, _res, { json, signal }) => {
    const body = await readJsonBody(req);
    const target = body?.target === 'owner' ? 'owner' : 'yuyu';
    const result = await auth.startQrLogin({
      target,
      expectedMid: typeof body?.expectedMid === 'string' ? body.expectedMid : '',
      expectedName: typeof body?.expectedName === 'string' ? body.expectedName : '',
      allowSameAsOwner: body?.allowSameAsOwner === true,
      signal,
    });
    json(200, result);
  });

  api.registerRoute('GET', '/qr/poll', async (_req, _res, { query, json, signal }) => {
    const id = query.get('id') || '';
    if (!id) { json(400, { ok: false, error: '缺少扫码会话 id' }); return; }
    const result = await auth.pollQrLogin(id, signal);
    json(200, result);
  });

  api.registerRoute('POST', '/qr/cancel', async (req, _res, { json }) => {
    const body = await readJsonBody(req);
    json(200, auth.cancelQrLogin(String(body?.id ?? '')));
  });

  api.registerRoute('POST', '/auth/verify', async (req, _res, { json, signal }) => {
    const body = await readJsonBody(req);
    const target = body?.target === 'owner' ? 'owner' : 'yuyu';
    json(200, await auth.verifyCredentials(target, signal));
  });

  api.registerRoute('POST', '/auth/clear', async (req, _res, { json }) => {
    const body = await readJsonBody(req);
    const target = body?.target === 'owner' ? 'owner' : 'yuyu';
    json(200, auth.clearCredentials(target));
  });

  api.registerRoute('POST', '/control', async (req, _res, { json }) => {
    const body = await readJsonBody(req);
    const op = String(body?.op ?? '');
    switch (op) {
      case 'pause': json(200, await scheduler.pause()); return;
      case 'resume': json(200, await scheduler.resume()); return;
      case 'wakeNow': json(200, await scheduler.wakeNow({ force: body?.force === true })); return;
      case 'listenNow': json(200, await scheduler.listenNow({ force: body?.force === true })); return;
      case 'setPeakOffload':
        if (typeof body?.enabled !== 'boolean') { json(400, { ok: false, error: 'enabled 必须是布尔值' }); return; }
        json(200, await scheduler.setPeakOffload(body.enabled)); return;
      default: json(400, { ok: false, error: `不支持的巡航控制操作：${op}` });
    }
  });

  api.registerRoute('GET', '/actions', (_req, _res, { query, json }) => {
    const status = query.get('status') || null;
    const limit = Number(query.get('limit') || 50);
    json(200, {
      ok: true,
      counts: storage.actions.counts(),
      items: storage.actions.list({ status, limit }),
    });
  });

  api.registerRoute('POST', '/actions/verify', async (req, _res, { json, signal }) => {
    const body = await readJsonBody(req);
    const id = String(body?.id ?? '').trim();
    if (!id) { json(400, { ok: false, error: '缺少动作 id' }); return; }
    json(200, await tools.verifyUnknownAction(id, signal));
  });

  api.registerRoute('POST', '/actions/resolve', async (req, _res, { json }) => {
    const body = await readJsonBody(req);
    json(200, resolveActionPayload(body));
  });

  api.registerRoute('POST', '/config', async (req, _res, { json }) => {
    const body = await readJsonBody(req);
    const patch = validateConfigPatch(body);
    const next = storage.saveSettings(patch);
    json(200, { ok: true, settings: next });
  });

  // 5. 注册内部 builtin 服务供宿主无缝接入（扩展停用自动清除）
  const runtimeService = Object.freeze({
    storage,
    auth,
    boundary,
    tools,
    control: Object.freeze({
      status: () => scheduler.status(),
      pause: () => scheduler.pause(),
      resume: () => scheduler.resume(),
      wakeNow: opts => scheduler.wakeNow(opts),
      listenNow: opts => scheduler.listenNow(opts),
      setPeakOffload: enabled => scheduler.setPeakOffload(enabled),
    }),
    paths: Object.freeze({
      dataDir: storage.root,
      stateDir: storage.stateDir,
      credDir: storage.credDir,
      settingsFile: storage.settingsFile,
      yuyuCredFile: storage.yuyuCredFile,
      interestsExportPath: storage.interestsExportPath,
      alignmentsExportPath: storage.alignmentsExportPath,
      feedCachePath: storage.feedCachePath,
      actionsDbFile: storage.actionsDbFile,
    }),
    formConfig() {
      const { fileCfg, nightWindows, limits, ...settings } = scheduler.effectiveConfig();
      return { ...settings, dailyCommentLimit: limits.daily, dailyReplyLimit: limits.replyDaily, dailyTaLimit: limits.taDaily };
    },
    fullStatus,
  });
  api.builtin?.registerService('bilibili.runtime', runtimeService);

  // 6. 备份暂停与停机清理协同
  api.onBackupSuspend(async () => {
    scheduler.suspend();
    await scheduler.idle();
  });
  api.onBackupResume(() => {
    scheduler.resumeFromSuspend();
  });
  api.onIdle(() => Promise.all([scheduler.idle(), localControlGate.idle()]));
  api.onDispose(async () => {
    auth.closeAllSessions();
    await scheduler.stop();
    await localControlGate.idle();
    storage.close();
  });

  api.log('B 站官方内置扩展已激活（站内防重发账本与双身份隔离已就绪）');
}

import path from 'node:path';
import { redactDiagnostic } from '../text/redact.js';
import { execFile as nodeExecFile, spawn as nodeSpawn } from 'node:child_process';
import { existsSync as nodeExistsSync } from 'node:fs';

const LOOPBACK_HOSTS = Object.freeze(['127.0.0.1', 'localhost', '::1']);
const KV_CACHE_TYPES = Object.freeze(['f16', 'q8_0', 'q4_0']);
const LOCAL_LLM_OPS = Object.freeze(['status', 'start', 'stop', 'restart']);

export const DEFAULT_LOCAL_LLM = Object.freeze({
  enabled: false,
  autoStopOnExit: true,
  serverBin: 'D:\\yuyu-train\\tools\\llama-cpp\\llama-server.exe',
  modelPath: 'D:\\yuyu-train\\outputs\\yuyu-qwen3-8b-v1-Q5_K_M.gguf',
  alias: 'yuyu-qwen3-8b',
  host: '127.0.0.1',
  port: 8080,
  ctxSize: 32768,
  gpuLayers: 99,
  kvCacheTypeK: 'q8_0',
  kvCacheTypeV: 'q8_0',
  sleepIdleSeconds: 600,
  reasoningOff: true,
});

const LOCAL_LLM_KEYS = Object.keys(DEFAULT_LOCAL_LLM);

function cleanPathString(value, fieldName) {
  if (typeof value !== 'string') throw new Error(`localLlm.${fieldName} 必须是字符串`);
  const trimmed = value.trim();
  if (trimmed.length > 512) throw new Error(`localLlm.${fieldName} 路径过长`);
  if (/[\x00-\x1f\x7f]/u.test(trimmed)) throw new Error(`localLlm.${fieldName} 包含非法控制字符`);
  return trimmed;
}

export function normalizeLocalLlmConfig(raw = {}) {
  if (raw === undefined || raw === null) return { ...DEFAULT_LOCAL_LLM };
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error('localLlm 必须是对象');
  for (const key of Object.keys(raw)) {
    if (!LOCAL_LLM_KEYS.includes(key)) throw new Error(`localLlm 不接受 ${key}`);
  }
  const merged = { ...DEFAULT_LOCAL_LLM, ...raw };
  for (const key of ['enabled', 'autoStopOnExit', 'reasoningOff']) {
    if (typeof merged[key] !== 'boolean') throw new Error(`localLlm.${key} 必须是布尔值`);
  }
  merged.serverBin = cleanPathString(merged.serverBin, 'serverBin');
  merged.modelPath = cleanPathString(merged.modelPath, 'modelPath');
  if (typeof merged.alias !== 'string') throw new Error('localLlm.alias 必须是字符串');
  merged.alias = merged.alias.trim();
  if (!merged.alias || merged.alias.length > 100 || /[\s\x00-\x1f\x7f]/u.test(merged.alias)) {
    throw new Error('localLlm.alias 必须是 1—100 字符且不含空白的模型别名');
  }
  if (typeof merged.host !== 'string' || !LOOPBACK_HOSTS.includes(merged.host.trim())) {
    throw new Error('localLlm.host 仅允许本机回环地址（127.0.0.1 / localhost / ::1）');
  }
  merged.host = merged.host.trim();
  if (!Number.isInteger(merged.port) || merged.port < 1024 || merged.port > 65535) {
    throw new Error('localLlm.port 必须是 1024—65535 之间的整数');
  }
  if (!Number.isInteger(merged.ctxSize) || merged.ctxSize < 4096 || merged.ctxSize > 131072) {
    throw new Error('localLlm.ctxSize 必须是 4096—131072 之间的整数');
  }
  if (!Number.isInteger(merged.gpuLayers) || merged.gpuLayers < 0 || merged.gpuLayers > 999) {
    throw new Error('localLlm.gpuLayers 必须是 0—999 之间的整数');
  }
  if (!KV_CACHE_TYPES.includes(merged.kvCacheTypeK)) {
    throw new Error('localLlm.kvCacheTypeK 必须是 f16 / q8_0 / q4_0');
  }
  if (!KV_CACHE_TYPES.includes(merged.kvCacheTypeV)) {
    throw new Error('localLlm.kvCacheTypeV 必须是 f16 / q8_0 / q4_0');
  }
  if (!Number.isInteger(merged.sleepIdleSeconds) || merged.sleepIdleSeconds < 0 || merged.sleepIdleSeconds > 86400) {
    throw new Error('localLlm.sleepIdleSeconds 必须是 0—86400 之间的整数秒');
  }
  return merged;
}

export function validateLocalLlmManagement(values) {
  if (!values || typeof values !== 'object' || Array.isArray(values) || typeof values.op !== 'string' || !LOCAL_LLM_OPS.includes(values.op)) {
    throw new Error('本地模型管理操作参数无效');
  }
  const allowedByOp = {
    status: ['op', 'probe'],
    start: ['op'],
    stop: ['op'],
    restart: ['op'],
  };
  const allowed = allowedByOp[values.op];
  for (const key of Object.keys(values)) {
    if (!allowed.includes(key)) throw new Error(`本地模型操作 ${values.op} 不接受 ${key}`);
  }
  if (values.probe !== undefined && typeof values.probe !== 'boolean') {
    throw new Error('localLlm.probe 必须是布尔值');
  }
}

export function buildLlamaServerArgs(config) {
  const cfg = normalizeLocalLlmConfig(config);
  const args = [
    '-m', cfg.modelPath,
    '--alias', cfg.alias,
    '--host', cfg.host,
    '--port', String(cfg.port),
    '-ngl', String(cfg.gpuLayers),
    '-c', String(cfg.ctxSize),
    '-fa', 'on',
    '--cache-type-k', cfg.kvCacheTypeK,
    '--cache-type-v', cfg.kvCacheTypeV,
    '--jinja',
    '--parallel', '1',
  ];
  if (cfg.reasoningOff !== false) {
    args.push('--reasoning', 'off');
  }
  if (cfg.sleepIdleSeconds > 0) {
    args.push('--sleep-idle-seconds', String(cfg.sleepIdleSeconds));
  }
  return args;
}

function defaultExecFile(file, args, opts = {}) {
  return new Promise((resolve, reject) => {
    nodeExecFile(
      file,
      args,
      {
        windowsHide: true,
        timeout: opts.timeout ?? 4000,
        maxBuffer: 256 * 1024,
        encoding: 'utf8',
      },
      (err, stdout, stderr) => {
        if (err) {
          reject(err);
          return;
        }
        resolve({ stdout: String(stdout ?? ''), stderr: String(stderr ?? '') });
      },
    );
  });
}

function formatBaseUrl(cfg) {
  const host = cfg.host.includes(':') ? `[${cfg.host}]` : cfg.host;
  return `http://${host}:${cfg.port}`;
}

export function parseNvidiaSmiCsv(text) {
  const line = String(text ?? '').split(/\r?\n/).map(s => s.trim()).find(Boolean);
  if (!line) return null;
  const parts = line.split(',').map(s => s.trim());
  if (parts.length < 5) return null;
  const tempC = Number.parseFloat(parts[1]);
  const powerW = Number.parseFloat(parts[2]);
  const vramUsedMiB = Number.parseFloat(parts[3]);
  const vramTotalMiB = Number.parseFloat(parts[4]);
  if (!Number.isFinite(vramUsedMiB) || !Number.isFinite(vramTotalMiB)) return null;
  return {
    pstate: parts[0] || null,
    tempC: Number.isFinite(tempC) ? Math.round(tempC * 10) / 10 : null,
    powerW: Number.isFinite(powerW) ? Math.round(powerW * 10) / 10 : null,
    vramUsedMiB: Math.round(vramUsedMiB),
    vramTotalMiB: Math.round(vramTotalMiB),
  };
}

export function createLocalLlmManager({
  getConfig = () => DEFAULT_LOCAL_LLM,
  platform = process.platform,
  spawn = nodeSpawn,
  execFile = defaultExecFile,
  fetchImpl = globalThis.fetch,
  existsSyncImpl = nodeExistsSync,
  logger = null,
  now = () => new Date(),
  healthPollMs = 400,
  startTimeoutMs = 60000,
  verifyPid, forceAfterMs = 2500, stopTimeoutMs = 5500,
} = {}) {
  let queue = Promise.resolve();
  let childProc = null;
  let launched = null;
  let startedAt = null;
  let lastError = null;
  let lastAction = null;
  let lastUpdatedAt = null;
  let disposed = false;
  let recentLogs = [];
  let cachedProbe = {
    probedAt: null,
    reachable: false,
    health: 'offline',
    gpu: null,
  };

  function currentConfig() {
    try {
      return normalizeLocalLlmConfig(getConfig?.() ?? {});
    } catch {
      return { ...DEFAULT_LOCAL_LLM };
    }
  }

  function enqueue(task) {
    const next = queue.catch(() => {}).then(task);
    queue = next;
    return next;
  }

  function isManagedRunning() {
    return Boolean(childProc && childProc.exitCode === null);
  }

  function pushLog(chunk) {
    const lines = String(chunk ?? '').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    for (const line of lines) {
      recentLogs.push(redactDiagnostic(line).slice(0, 260));
      if (recentLogs.length > 20) recentLogs.shift();
    }
  }

  async function probeHealth(cfg = currentConfig()) {
    if (typeof fetchImpl !== 'function') {
      return { reachable: false, health: 'offline' };
    }
    const url = `${formatBaseUrl(cfg)}/health`;
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 3000);
    timer.unref?.();
    try {
      const res = await fetchImpl(url, { method: 'GET', signal: ac.signal });
      if (!res.ok && res.status !== 503) return { reachable: false, health: 'offline' };
      let data;
      try { data = await res.json(); } catch { return { reachable: false, health: 'invalid-response' }; }
      const status = data?.status;
      if ((res.ok && status === 'ok') || status === 'loading' || status === 'loading model') {
        return { reachable: true, health: status };
      }
      return { reachable: false, health: 'invalid-response' };
    } catch {
      return { reachable: false, health: 'offline' };
    } finally {
      clearTimeout(timer);
    }
  }

  async function probeGpu() {
    try {
      const { stdout } = await execFile(
        'nvidia-smi',
        ['--query-gpu=pstate,temperature.gpu,power.draw,memory.used,memory.total', '--format=csv,noheader,nounits'],
        { timeout: 3000 },
      );
      return parseNvidiaSmiCsv(stdout);
    } catch {
      return null;
    }
  }

  async function refreshProbe({ includeGpu = false } = {}) {
    const cfg = isManagedRunning() && launched ? launched.config : currentConfig();
    const [h, gpu] = await Promise.all([
      probeHealth(cfg),
      includeGpu ? probeGpu() : Promise.resolve(cachedProbe.gpu),
    ]);
    cachedProbe = {
      probedAt: now().toISOString(),
      reachable: h.reachable,
      health: h.health,
      gpu,
    };
    return cachedProbe;
  }

  function snapshot() {
    const cfg = currentConfig();
    const managed = isManagedRunning();
    const filesReady = {
      serverBin: Boolean(cfg.serverBin && existsSyncImpl(cfg.serverBin)),
      modelPath: Boolean(cfg.modelPath && existsSyncImpl(cfg.modelPath)),
    };
    const running = managed || cachedProbe.reachable;
    const externalRunning = !managed && cachedProbe.reachable;
    const runningConfig = managed && launched ? launched.config : cfg;
    const configDirty = Boolean(managed && launched && (launched.config.serverBin !== cfg.serverBin ||
      launched.argsJson !== JSON.stringify(buildLlamaServerArgs(cfg))));
    return {
      running,
      managed,
      externalRunning,
      health: cachedProbe.reachable ? cachedProbe.health : (managed ? 'starting' : 'offline'),
      pid: managed ? (childProc?.pid ?? null) : null,
      startedAt: managed ? startedAt : null,
      baseUrl: `${formatBaseUrl(runningConfig)}/v1`,
      ...(configDirty ? { pendingBaseUrl: `${formatBaseUrl(cfg)}/v1` } : {}),
      config: cfg,
      configDirty,
      filesReady,
      gpu: cachedProbe.gpu,
      probedAt: cachedProbe.probedAt,
      lastAction,
      lastUpdatedAt,
      lastError,
      recentLogs: [...recentLogs],
    };
  }

  async function stopManagedInternal() {
    const proc = childProc;
    if (!proc) return false;
    const alive = () => childProc === proc && proc.exitCode === null && proc.signalCode == null;
    if (alive()) await new Promise(resolve => {
      let finished = false;
      const done = () => {
        finished = true;
        clearTimeout(force);
        clearTimeout(deadline);
        proc.off?.('exit', done);
        resolve();
      };
      const force = setTimeout(async () => {
        try {
          if (!alive() || (verifyPid && !await verifyPid(proc.pid, proc)) || finished || !alive()) return;
          if (platform === 'win32' && proc.pid) {
            await execFile('taskkill.exe', ['/PID', String(proc.pid), '/T', '/F'], { timeout: 3000 });
          } else proc.kill('SIGKILL');
        } catch {}
      }, forceAfterMs);
      const deadline = setTimeout(done, stopTimeoutMs);
      proc.once('exit', done);
      try { proc.kill(); } catch {}
      if (!alive()) done();
    });
    if (alive()) {
      lastError = '未能确认停止本地模型进程，请重试停止或检查进程状态';
      return false;
    }
    if (childProc === proc) {
      childProc = null;
      launched = null;
      startedAt = null;
    }
    return true;
  }

  async function startInternal() {
    const cfg = currentConfig();
    lastError = null;
    if (!cfg.serverBin || !existsSyncImpl(cfg.serverBin)) {
      lastError = `未找到 llama-server 可执行文件：${cfg.serverBin || '（未配置）'}`;
      lastUpdatedAt = now().toISOString();
      return snapshot();
    }
    if (!cfg.modelPath || !existsSyncImpl(cfg.modelPath)) {
      lastError = `未找到 GGUF 模型文件：${cfg.modelPath || '（未配置）'}`;
      lastUpdatedAt = now().toISOString();
      return snapshot();
    }
    if (isManagedRunning()) {
      await refreshProbe({ includeGpu: true });
      lastAction = 'start';
      lastUpdatedAt = now().toISOString();
      return snapshot();
    }
    const preCheck = await probeHealth(cfg);
    if (preCheck.health === 'invalid-response') {
      cachedProbe = { ...cachedProbe, ...preCheck, probedAt: now().toISOString() };
      lastError = '该端口未返回有效的模型健康信息，请检查服务或端口';
      return snapshot();
    }
    if (preCheck.reachable) {
      cachedProbe = { ...cachedProbe, probedAt: now().toISOString(), reachable: true, health: preCheck.health };
      lastAction = 'attach-external';
      lastUpdatedAt = now().toISOString();
      return snapshot();
    }

    const args = buildLlamaServerArgs(cfg);
    recentLogs = [];
    const child = spawn(cfg.serverBin, args, {
      windowsHide: true,
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    childProc = child;
    launched = { config: { ...cfg }, argsJson: JSON.stringify(args) };
    startedAt = now().toISOString();
    let earlyExitCode = null;
    let spawnErr = null;
    child.stdout?.on?.('data', pushLog);
    child.stderr?.on?.('data', pushLog);
    child.on?.('error', err => {
      spawnErr = err;
      if (childProc === child && !child.pid) {
        childProc = null;
        launched = null;
        startedAt = null;
      }
      lastError = `启动本地模型失败：${redactDiagnostic(err?.message ?? err)}`;
    });
    child.on?.('exit', code => {
      earlyExitCode = code ?? -1;
      if (childProc === child) {
        childProc = null;
        launched = null;
        startedAt = null;
      }
      if (!disposed && cachedProbe.reachable) {
        cachedProbe = { ...cachedProbe, probedAt: now().toISOString(), reachable: false, health: 'offline' };
      }
    });
    child.unref?.();

    let deadline = Date.now() + startTimeoutMs;
    let loadingExtended = false;
    while (Date.now() < deadline && !disposed) {
      if (spawnErr) break;
      if (earlyExitCode !== null) {
        const tail = recentLogs[recentLogs.length - 1] ?? `退出码 ${earlyExitCode}`;
        lastError = `本地模型进程意外退出（${tail}）`;
        break;
      }
      const h = await probeHealth(cfg);
      if (h.reachable && h.health === 'loading' && !loadingExtended) {
        loadingExtended = true;
        deadline = Math.max(deadline, Date.now() + Math.min(30000, startTimeoutMs));
      }
      if (h.reachable && h.health === 'ok') {
        cachedProbe = { ...cachedProbe, probedAt: now().toISOString(), reachable: true, health: 'ok' };
        cachedProbe.gpu = await probeGpu();
        lastAction = 'start';
        lastUpdatedAt = now().toISOString();
        return snapshot();
      }
      await new Promise(r => {
        const t = setTimeout(r, healthPollMs);
        t.unref?.();
      });
    }
    if (!lastError) {
      const h = await probeHealth(cfg);
      cachedProbe = { ...cachedProbe, probedAt: now().toISOString(), reachable: h.reachable, health: h.health };
      if (!h.reachable) {
        lastError = '等待本地模型就绪超时，请检查显存余量或模型路径';
      }
    }
    lastAction = 'start';
    lastUpdatedAt = now().toISOString();
    return snapshot();
  }

  async function init() {
    return enqueue(async () => {
      if (disposed) return snapshot();
      const probe = await refreshProbe({ includeGpu: false });
      if (disposed) return snapshot();
      const cfg = currentConfig();
      if (!probe.reachable && cfg.enabled === true && cfg.serverBin && cfg.modelPath && existsSyncImpl(cfg.serverBin) && existsSyncImpl(cfg.modelPath)) {
        logger?.info?.(`[yuyu] 随 DSH 自动启动本地模型服务：${redactDiagnostic(cfg.alias)} (${formatBaseUrl(cfg)})`);
        await startInternal().catch(err => {
          lastError = `自动启动本地模型失败：${redactDiagnostic(err?.message ?? err)}`;
          logger?.warn?.(lastError);
        });
      }
      return snapshot();
    });
  }

  async function admin(op, values = {}) {
    return enqueue(async () => {
      if (op === 'status') {
        await refreshProbe({ includeGpu: values?.probe === true });
        return snapshot();
      }
      if (op === 'start') {
        return startInternal();
      }
      if (op === 'stop') {
        lastError = null;
        if (isManagedRunning()) {
          await stopManagedInternal();
          await refreshProbe({ includeGpu: true });
          lastAction = 'stop';
          lastUpdatedAt = now().toISOString();
          return snapshot();
        }
        await refreshProbe({ includeGpu: true });
        if (cachedProbe.reachable) {
          lastError = '当前服务由外部进程启动（非羽羽托管），请先关闭外部窗口后再由羽羽管理';
        }
        lastAction = 'stop';
        lastUpdatedAt = now().toISOString();
        return snapshot();
      }
      if (op === 'restart') {
        lastError = null;
        if (isManagedRunning()) {
          if (!await stopManagedInternal()) return snapshot();
        await startInternal();
          lastAction = 'restart';
          lastUpdatedAt = now().toISOString();
          return snapshot();
        }
        await refreshProbe({ includeGpu: false });
        if (cachedProbe.reachable) {
          lastError = '当前服务由外部进程启动（非羽羽托管），请先关闭外部窗口后再点击启动接管';
          lastAction = 'restart';
          lastUpdatedAt = now().toISOString();
          return snapshot();
        }
        await startInternal();
        lastAction = 'restart';
        lastUpdatedAt = now().toISOString();
        return snapshot();
      }
      throw new Error(`不支持的本地模型操作：${op}`);
    });
  }

  async function onConfigUpdated() {
    return enqueue(async () => {
      await refreshProbe({ includeGpu: false });
      return snapshot();
    });
  }

  async function dispose() {
    disposed = true;
    return enqueue(async () => {
      if (isManagedRunning() && currentConfig().autoStopOnExit !== false) {
        await stopManagedInternal();
      }
    });
  }

  return {
    init,
    admin,
    snapshot,
    onConfigUpdated,
    dispose,
  };
}

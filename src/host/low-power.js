import { execFile as nodeExecFile, spawn as nodeSpawn } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { writeFileDurableAtomic } from './atomic-file.js';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCHEME_BALANCED_GUID = '381b4222-f694-41f0-9685-ff5bb260df2e';
const DEDICATED_SCHEME_NAME = 'Yuyu Low Power';
const DEDICATED_SCHEME_DESC = 'Yuyu low-power hang profile (keeps original Balanced plan untouched)';

const SUB_PROCESSOR = '54533251-82be-4824-96c1-47b60b740d00';
const PERFBOOSTMODE = 'be337238-0d82-4146-a960-4f3749d470c7';
const PROCFREQMAX = '75b0ae3f-bce0-45a7-8c89-c9611c25e100';
const PROCTHROTTLEMAX = 'bc5038f7-23e0-4960-96da-33abaf5935ec';
const PERFEPP = '36687f9e-e3a5-4dbf-b1dc-15eb381c6863';
const SUB_SLEEP = '238c9fa8-0aad-41ed-83f4-97be242c8f20';
const STANDBYIDLE = '29f6c1db-86da-48c5-9fdb-f2b67b1f44da';
const SUB_VIDEO = '7516b95f-f776-4464-8c53-06167f40cc99';
const VIDEOIDLE = '3c0bc021-c8a8-4e07-a973-6b14cbcb2b7e';
const SUB_BUTTONS = '4f971e89-eebd-4455-a8de-9e59040e7347';
const LIDACTION = '5ca83367-6e45-459f-a27b-476b1d01c936';

export const LOW_POWER_PRESETS = Object.freeze({
  ultra: Object.freeze({
    id: 'ultra',
    label: '极致静音',
    maxFreqMHz: 1600,
    maxThrottlePct: 50,
    eppPct: 100,
    boostMode: 0,
    summary: '关睿频 · 1.6GHz · 节能 100%',
  }),
  balanced: Object.freeze({
    id: 'balanced',
    label: '均衡省电',
    maxFreqMHz: 1800,
    maxThrottlePct: 60,
    eppPct: 95,
    boostMode: 0,
    summary: '关睿频 · 1.8GHz · 节能 95%',
  }),
  gentle: Object.freeze({
    id: 'gentle',
    label: '温和降耗',
    maxFreqMHz: 2200,
    maxThrottlePct: 75,
    eppPct: 85,
    boostMode: 0,
    summary: '关睿频 · 2.2GHz · 节能 85%',
  }),
});

export const DEFAULT_LOW_POWER = Object.freeze({
  preset: 'balanced',
  lowerRefreshRate: true,
  targetRefreshHz: 60,
  keepAwake: true,
  dimInternalDisplay: false,
  targetBrightness: 0,
  withBlackout: false,
  blackoutDimInternal: true,
  restoreOnBlackoutExit: true,
  withVirtualScreen: false,
  restoreOnVirtualExit: true,
  restoreOnExit: true,
});

const LOW_POWER_KEYS = Object.keys(DEFAULT_LOW_POWER);
const PRESET_IDS = Object.keys(LOW_POWER_PRESETS);
const LOW_POWER_OPS = ['status', 'enable', 'disable', 'startBlackout', 'stopBlackout', 'startVirtualScreen', 'stopVirtualScreen', 'hideVirtualDisplay', 'forceRestore'];

export async function readLowPowerConfig(file) {
  try { return normalizeLowPowerConfig(JSON.parse(await readFile(file, 'utf8'))); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}

export function normalizeLowPowerConfig(raw = {}) {
  if (raw === undefined || raw === null) return { ...DEFAULT_LOW_POWER };
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error('lowPower 必须是对象');
  for (const key of Object.keys(raw)) {
    if (!LOW_POWER_KEYS.includes(key)) throw new Error(`lowPower 不接受 ${key}`);
  }
  const merged = { ...DEFAULT_LOW_POWER, ...raw };
  if (!PRESET_IDS.includes(merged.preset)) {
    throw new Error('lowPower.preset 必须是 ultra / balanced / gentle');
  }
  if (!Number.isInteger(merged.targetRefreshHz) || merged.targetRefreshHz < 30 || merged.targetRefreshHz > 144) {
    throw new Error('lowPower.targetRefreshHz 必须是 30—144 之间的整数');
  }
  if (!Number.isInteger(merged.targetBrightness) || merged.targetBrightness < 0 || merged.targetBrightness > 100) {
    throw new Error('lowPower.targetBrightness 必须是 0—100 之间的整数');
  }
  for (const key of [
    'lowerRefreshRate',
    'keepAwake',
    'dimInternalDisplay',
    'withBlackout',
    'blackoutDimInternal',
    'restoreOnBlackoutExit',
    'withVirtualScreen',
    'restoreOnVirtualExit',
    'restoreOnExit',
  ]) {
    if (typeof merged[key] !== 'boolean') throw new Error(`lowPower.${key} 必须是布尔值`);
  }
  return merged;
}

export function validateLowPowerManagement(values) {
  if (!values || typeof values !== 'object' || Array.isArray(values) || typeof values.op !== 'string' || !LOW_POWER_OPS.includes(values.op)) {
    throw new Error('低功耗管理操作参数无效');
  }
  const allowedByOp = {
    status: ['op', 'probe'],
    enable: ['op', 'withBlackout', 'withVirtualScreen', 'preset'],
    disable: ['op'],
    startBlackout: ['op', 'enableLowPower', 'withVirtualScreen'],
    stopBlackout: ['op'],
    startVirtualScreen: ['op', 'enableLowPower', 'testSeconds'],
    stopVirtualScreen: ['op'],
    hideVirtualDisplay: ['op'],
    forceRestore: ['op'],
  };
  const allowed = allowedByOp[values.op];
  for (const key of Object.keys(values)) {
    if (!allowed.includes(key)) throw new Error(`低功耗操作 ${values.op} 不接受 ${key}`);
  }
  if (values.probe !== undefined && typeof values.probe !== 'boolean') throw new Error('lowPower.probe 必须是布尔值');
  if (values.withBlackout !== undefined && typeof values.withBlackout !== 'boolean') throw new Error('lowPower.withBlackout 必须是布尔值');
  if (values.withVirtualScreen !== undefined && typeof values.withVirtualScreen !== 'boolean') throw new Error('lowPower.withVirtualScreen 必须是布尔值');
  if (values.op === 'startBlackout' && values.withVirtualScreen === true) throw new Error('黑屏遮罩不允许切换虚拟屏');
  if (values.enableLowPower !== undefined && typeof values.enableLowPower !== 'boolean') throw new Error('lowPower.enableLowPower 必须是布尔值');
  if (values.testSeconds !== undefined && (!Number.isInteger(values.testSeconds) || values.testSeconds < 0 || values.testSeconds > 120)) {
    throw new Error('lowPower.testSeconds 必须是 0—120 之间的整数秒');
  }
  if (values.preset !== undefined && !PRESET_IDS.includes(values.preset)) throw new Error('lowPower.preset 无效');
}

function decodeConsoleOutput(buf) {
  if (typeof buf === 'string') return buf;
  if (!Buffer.isBuffer(buf) || buf.length === 0) return '';
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    try {
      return new TextDecoder('gb18030').decode(buf);
    } catch {
      return buf.toString('utf8');
    }
  }
}

export function parsePowercfgSchemes(text) {
  const schemes = [];
  const lines = String(text ?? '').split(/\r?\n/);
  for (const line of lines) {
    const match = line.match(/([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})\s*\(([^)]+)\)\s*(\*)?/);
    if (!match) continue;
    schemes.push({
      guid: match[1].toLowerCase(),
      name: match[2].trim(),
      active: Boolean(match[3]),
    });
  }
  return schemes;
}

function defaultExecFile(file, args, opts = {}) {
  return new Promise((resolve, reject) => {
    nodeExecFile(
      file,
      args,
      {
        windowsHide: true,
        timeout: opts.timeout ?? 15000,
        maxBuffer: 1024 * 1024,
        encoding: 'buffer',
        ...(opts.env ? { env: opts.env } : {}),
      },
      (err, stdout, stderr) => {
        const outText = decodeConsoleOutput(stdout);
        const errText = decodeConsoleOutput(stderr);
        if (err) {
          const wrapped = new Error(errText.trim() || outText.trim() || err.message);
          wrapped.code = err.code;
          wrapped.stdout = outText;
          wrapped.stderr = errText;
          reject(wrapped);
          return;
        }
        resolve({ stdout: outText, stderr: errText });
      },
    );
  });
}

const DEFAULT_HELPER_SCRIPT = fileURLToPath(new URL('../../transport/python/yuyu_transport/low_power_helper.py', import.meta.url));
const DEFAULT_BLACKOUT_SCRIPT = fileURLToPath(new URL('./low-power-blackout.ps1', import.meta.url));
const BLACKOUT_HINT_BASE64 = Buffer.from('羽羽低功耗黑屏挂机中 · 按 Esc / 空格 / 双击任意位置立即唤醒', 'utf8').toString('base64');

function emptyState() {
  return {
    version: 1,
    active: false,
    preset: 'balanced',
    activatedAt: null,
    dedicatedSchemeGuid: null,
    previousSchemeGuid: null,
    previousSchemeName: null,
    savedDisplays: [],
    savedPhysicalTargets: [],
    savedBrightness: null,
    refreshLowered: false,
    virtualScreenActive: false,
    virtualTestUntil: null,
    restoreFailed: false,
    virtualTestRestoresPower: false,
    brightnessDimmed: false,
    keepAwakeActive: false,
    lastAction: null,
    lastUpdatedAt: null,
    lastError: null,
  };
}

export function createLowPowerManager({
  dataDir,
  getConfig = () => DEFAULT_LOW_POWER,
  getPythonPath = () => null,
  platform = process.platform,
  execFile = defaultExecFile,
  spawn = nodeSpawn,
  helperScript = DEFAULT_HELPER_SCRIPT,
  blackoutScript = DEFAULT_BLACKOUT_SCRIPT,
  logger = null,
  now = () => new Date(),
  parentPid = process.pid,
  watchReadyTimeoutMs = 3000,
} = {}) {
  const supported = platform === 'win32';
  const stateFile = path.join(dataDir, 'low-power-state.json');
  const blackoutStopFile = path.join(dataDir, 'low-power-blackout.stop');

  let state = emptyState();
  let queue = Promise.resolve();
  let keepAwakeProc = null;
  let blackoutProc = null;
  let virtualWatchProc = null;
  let stoppingBlackout = false;
  let trialTimer = null;
  let wakePending = false;
  let blackoutDimmedBrightness = false;
  let disposed = false;
  let cachedLive = {
    probedAt: null,
    activeScheme: null,
    displays: [],
    virtualDisplay: {
      installed: false,
      active: false,
      onlyVirtual: false,
      friendlyName: null,
      monitorPath: null,
      gdiDeviceName: null,
      physicalTargets: [],
    },
    brightness: null,
  };

  function currentConfig() {
    try {
      return normalizeLowPowerConfig(getConfig?.() ?? {});
    } catch {
      return { ...DEFAULT_LOW_POWER };
    }
  }

  async function loadState() {
    try {
      const raw = JSON.parse(await readFile(stateFile, 'utf8'));
      if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
        state = {
          ...emptyState(),
          ...raw,
          savedDisplays: Array.isArray(raw.savedDisplays) ? raw.savedDisplays : [],
          savedPhysicalTargets: Array.isArray(raw.savedPhysicalTargets) ? raw.savedPhysicalTargets : [],
        };
      }
    } catch (err) {
      if (err?.code !== 'ENOENT') logger?.warn?.(`读取低功耗状态失败：${err.message}`);
    }
    return state;
  }

  async function saveState() {
    state.lastUpdatedAt = now().toISOString();
    await writeFileDurableAtomic(stateFile, JSON.stringify(state, null, 2), { mode: 0o600 });
  }

  function enqueue(task) {
    const next = queue.catch(() => {}).then(task);
    queue = next;
    return next;
  }

  let cachedBundledPython = null;
  function findBundledPython() {
    if (cachedBundledPython && existsSync(cachedBundledPython)) return cachedBundledPython;
    const homeDir = dataDir ? path.dirname(dataDir) : null;
    const direct = [
      homeDir ? path.join(homeDir, 'venv', 'Scripts', 'python.exe') : null,
      path.join(path.dirname(process.execPath), 'python.exe'),
    ].filter(Boolean);
    for (const file of direct) {
      if (existsSync(file)) {
        cachedBundledPython = file;
        return file;
      }
    }
    const roots = new Set([
      path.join(path.dirname(process.execPath), 'resources'),
      process.resourcesPath,
      process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Programs', 'DeepSeek Harness', 'resources') : null,
      process.env.ProgramFiles ? path.join(process.env.ProgramFiles, 'DeepSeek Harness', 'resources') : null,
    ].filter(Boolean));
    for (const root of roots) {
      const base = path.join(root, 'runtime', 'primary-runtime');
      if (!existsSync(base)) continue;
      const queue = [base];
      for (let i = 0; i < queue.length && i < 64; i++) {
        const dir = queue[i];
        const candidate = path.join(dir, 'python.exe');
        if (existsSync(candidate)) {
          cachedBundledPython = candidate;
          return candidate;
        }
        try {
          for (const entry of readdirSync(dir, { withFileTypes: true })) {
            if (entry.isDirectory()) queue.push(path.join(dir, entry.name));
          }
        } catch {}
      }
    }
    return null;
  }

  function resolvePython() {
    const configured = getPythonPath?.();
    if (typeof configured === 'string' && configured.trim() && existsSync(configured.trim())) {
      return configured.trim();
    }
    return findBundledPython() || 'python';
  }

  async function runPowercfg(args) {
    return execFile('powercfg.exe', args, { timeout: 10000 });
  }

  async function listPowerSchemes() {
    const { stdout } = await runPowercfg(['/list']);
    return parsePowercfgSchemes(stdout);
  }

  async function getActivePowerScheme() {
    const { stdout } = await runPowercfg(['/getactivescheme']);
    const parsed = parsePowercfgSchemes(stdout);
    if (parsed[0]) return parsed[0];
    const all = await listPowerSchemes();
    return all.find(s => s.active) ?? null;
  }

  async function runDisplayHelper(args, timeout = 12000) {
    const py = resolvePython();
    const { stdout } = await execFile(py, [helperScript, ...args], { timeout });
    return JSON.parse(String(stdout ?? '{}').trim() || '{}');
  }

  async function readInternalBrightness() {
    try {
      const { stdout } = await execFile(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          '$b=(Get-CimInstance -Namespace root/wmi -ClassName WmiMonitorBrightness -ErrorAction Stop | Select-Object -First 1).CurrentBrightness; if ($null -ne $b) { [int]$b }',
        ],
        { timeout: 6000 },
      );
      const val = Number.parseInt(stdout.trim(), 10);
      return Number.isInteger(val) && val >= 0 && val <= 100 ? val : null;
    } catch {
      return null;
    }
  }

  async function writeInternalBrightness(level) {
    const clamped = Math.max(0, Math.min(100, Math.round(Number(level) || 0)));
    try {
      await execFile(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          `Get-CimInstance -Namespace root/wmi -ClassName WmiMonitorBrightnessMethods -ErrorAction Stop | ForEach-Object { Invoke-CimMethod -InputObject $_ -MethodName WmiSetBrightness -Arguments @{ Timeout = [uint32]0; Brightness = [byte]${clamped} } -ErrorAction Stop | Out-Null }`,
        ],
        { timeout: 6000 },
      );
      return true;
    } catch {
      return false;
    }
  }

  function startKeepAwakeProcess() {
    if (!supported) return false;
    if (keepAwakeProc && !keepAwakeProc.killed && keepAwakeProc.exitCode === null) return true;
    try {
      const py = resolvePython();
      const child = spawn(py, [helperScript, 'keep-awake'], {
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'ignore'],
      });
      keepAwakeProc = child;
      child.on('exit', () => {
        if (keepAwakeProc === child) {
          keepAwakeProc = null;
          state.keepAwakeActive = false;
        }
      });
      child.on('error', () => {
        if (keepAwakeProc === child) {
          keepAwakeProc = null;
          state.keepAwakeActive = false;
        }
      });
      child.unref?.();
      state.keepAwakeActive = true;
      return true;
    } catch {
      state.keepAwakeActive = false;
      return false;
    }
  }

  function stopKeepAwakeProcess() {
    const child = keepAwakeProc;
    keepAwakeProc = null;
    state.keepAwakeActive = false;
    if (!child) return;
    try {
      child.stdin?.end?.();
    } catch {}
    try {
      if (child.exitCode === null && !child.killed) child.kill();
    } catch {}
  }

  async function applyInternalBrightness(targetLevel) {
    if (!state.brightnessDimmed) {
      const curBright = await readInternalBrightness();
      if (curBright !== null) state.savedBrightness = curBright;
    }
    if (state.savedBrightness !== null) {
      const ok = await writeInternalBrightness(targetLevel);
      if (ok) state.brightnessDimmed = true;
      return ok;
    }
    return false;
  }

  async function restoreInternalBrightness() {
    if (state.brightnessDimmed && state.savedBrightness !== null) {
      const restored = await writeInternalBrightness(state.savedBrightness);
      if (restored !== true) return false;
    }
    state.brightnessDimmed = false;
    state.savedBrightness = null;
    blackoutDimmedBrightness = false;
    return true;
  }

  async function restoreSavedRefresh() {
    if (state.savedDisplays.length) {
      const res = await runDisplayHelper([
        'set-refresh', '--spec', JSON.stringify({ targets: state.savedDisplays }),
      ]).catch(err => ({ ok: false, error: err.message }));
      if (res?.ok === false) {
        state.refreshLowered = true;
        return `恢复刷新率失败：${res.error || '部分屏幕未恢复'}`;
      }
    }
    state.refreshLowered = false;
    state.savedDisplays = [];
    return null;
  }

  async function startBlackoutProcess({ dimInternal = true, targetBrightness = 0 } = {}) {
    if (!supported) throw new Error('黑屏挂机仅支持 Windows 系统');
    if (blackoutProc && !blackoutProc.killed && blackoutProc.exitCode === null) return true;
    await rm(blackoutStopFile, { force: true }).catch(() => {});
    if (dimInternal) {
      const dimmed = await applyInternalBrightness(targetBrightness);
      if (dimmed) blackoutDimmedBrightness = true;
    }
    const args = [
      '-NoProfile',
      '-NonInteractive',
      '-STA',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      blackoutScript,
      '-NoDim',
      '-ParentPid',
      String(parentPid),
      '-StopFile',
      blackoutStopFile,
      '-HintBase64',
      BLACKOUT_HINT_BASE64,
    ];
    const child = spawn('powershell.exe', args, {
      windowsHide: true,
      stdio: 'ignore',
    });
    stoppingBlackout = false;
    blackoutProc = child;
    child.on('exit', () => {
      if (blackoutProc !== child) return;
      const wasManualStop = stoppingBlackout;
      blackoutProc = null;
      stoppingBlackout = false;
      if (disposed) return;
      if (!wasManualStop && (state.active || state.restoreFailed) && currentConfig().restoreOnBlackoutExit !== false) {
        disable({ reason: 'blackout-exit' }).catch(err => {
          logger?.warn?.(`黑屏退出后自动恢复满血失败：${err?.message ?? err}`);
        });
      } else if (blackoutDimmedBrightness && (!state.active || !currentConfig().dimInternalDisplay)) {
        enqueue(async () => {
          await restoreInternalBrightness();
          await saveState();
        }).catch(() => {});
      }
    });
    child.on('error', () => {
      if (blackoutProc === child) {
        blackoutProc = null;
        stoppingBlackout = false;
      }
    });
    child.unref?.();
    return true;
  }

  async function stopBlackoutProcess() {
    const child = blackoutProc;
    if (!child) return false;
    stoppingBlackout = true;
    blackoutProc = null;
    try {
      await mkdir(path.dirname(blackoutStopFile), { recursive: true });
      await writeFile(blackoutStopFile, 'stop', 'utf8');
    } catch {}
    await new Promise(resolve => {
      if (child.exitCode !== null || child.killed) {
        resolve();
        return;
      }
      const timer = setTimeout(() => {
        try {
          if (child.exitCode === null && !child.killed) child.kill();
        } catch {}
        resolve();
      }, 900);
      child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
    await rm(blackoutStopFile, { force: true }).catch(() => {});
    return true;
  }

  function closeWatcher(child) {
    if (!child) return;
    try {
      if (child.exitCode === null && !child.killed) child.kill();
    } catch {}
    try { child.stdin?.end?.(); } catch {}
  }

  function stopVirtualWatchProcess() {
    clearTimeout(trialTimer);
    const child = virtualWatchProc;
    virtualWatchProc = null;
    closeWatcher(child);
  }

  function wakeVirtualScreen(reason) {
    if (wakePending || disposed) return;
    wakePending = true;
    enqueue(async () => {
      try {
        if (!state.virtualScreenActive) return;
        const restorePower = reason === 'virtual-test-timeout'
          ? state.virtualTestRestoresPower
          : currentConfig().restoreOnVirtualExit !== false;
        if (restorePower && (state.active || state.restoreFailed)) await disableInternal({ reason });
        else await stopVirtualScreenInternal(reason);
      } finally {
        wakePending = false;
      }
    }).catch(err => logger?.warn?.('恢复实体屏失败：' + err.message));
  }

  function remainingTrialSeconds() {
    if (!state.virtualTestUntil) return 0;
    return Math.max(1, Math.ceil((Date.parse(state.virtualTestUntil) - now().getTime()) / 1000));
  }

  async function startVirtualWatchProcess(testSeconds) {
    const child = spawn(resolvePython(), [helperScript, 'virtual-watch', '--timeout', String(testSeconds)], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    let ended = false;
    let ready = false;
    let buf = '';
    let timer;
    try {
      await new Promise((resolve, reject) => {
        timer = setTimeout(() => reject(new Error('虚拟屏唤醒监听就绪超时')), watchReadyTimeoutMs);
        const failed = err => {
          if (ended) return;
          ended = true;
          reject(err);
          if (virtualWatchProc !== child) return;
          virtualWatchProc = null;
          closeWatcher(child);
          if (!disposed) wakeVirtualScreen('virtual-watch-exit');
        };
        child.on('error', failed);
        child.on('exit', code => failed(new Error('虚拟屏唤醒监听提前退出：' + code)));
        child.stdout.on('error', failed);
        child.stdout.on('end', () => failed(new Error('虚拟屏唤醒监听输出已关闭')));
        child.stdout.on('data', chunk => {
          buf += String(chunk);
          const lines = buf.split(/\r?\n/);
          buf = lines.pop();
          for (const line of lines) {
            let evt;
            try { evt = JSON.parse(line); } catch { continue; }
            if (!ready && evt?.event === 'ready') {
              if (evt.ok !== true) return failed(new Error(evt.error || '虚拟屏唤醒监听不可用'));
              ready = true;
              resolve();
            } else if (evt?.event === 'hotkey' || evt?.event === 'timeout') {
              if (virtualWatchProc !== child) return failed(new Error('唤醒监听在切屏前已结束'));
              if (ended || disposed) return;
              ended = true;
              clearTimeout(trialTimer);
              wakeVirtualScreen(evt.event === 'timeout' ? 'virtual-test-timeout' : 'virtual-hotkey');
            }
          }
        });
        child.unref?.();
      });
      if (ended || child.killed || child.exitCode !== null || disposed) throw new Error('虚拟屏唤醒监听已停止');
    } catch (err) {
      closeWatcher(child);
      throw err;
    } finally {
      clearTimeout(timer);
    }
    // 新进程确认可唤醒后才能撤掉旧监听。
    const previous = virtualWatchProc;
    virtualWatchProc = child;
    closeWatcher(previous);
  }

  function classifyTopology(probe) {
    const vd = probe?.virtualDisplay;
    if (probe?.ok === false || !vd || vd.error) return 'unknown';
    if (vd.onlyVirtual === true) return 'verifiedVirtualOnly';
    const activeTarget = Array.isArray(vd.physicalTargets) && vd.physicalTargets.some(t => t?.active === true);
    const physicalOutput = Array.isArray(probe.displays) && probe.displays.some(d => d && !d.isVirtual);
    return !vd.onlyVirtual && (activeTarget || physicalOutput) ? 'verifiedPhysical' : 'unknown';
  }

  async function enterVirtualScreenInternal({ testSeconds = 0, restorePowerOnTimeout = false, probe } = {}) {
    if (state.virtualScreenActive) {
      await startVirtualWatchProcess(remainingTrialSeconds());
      return;
    }
    probe ??= await runDisplayHelper(['probe']).catch(() => ({ ok: false, displays: [], virtualDisplay: { installed: false } }));
    const vd = probe?.virtualDisplay;
    if (probe?.ok === false || vd?.error) throw new Error(probe?.error || vd?.error || '显示拓扑探测失败');
    if (!vd?.installed) {
      throw new Error('未检测到开源虚拟显示器驱动（VDD by MTT），请先安装 Virtual Display Driver');
    }
    const physicalActive = Array.isArray(vd.physicalTargets) ? vd.physicalTargets.filter(t => t.active) : [];
    if (physicalActive.length > 0) {
      state.savedPhysicalTargets = physicalActive.map(t => ({
        friendlyName: t.friendlyName,
        monitorPath: t.monitorPath,
        targetId: t.targetId,
        sourceMode: t.sourceMode ? { ...t.sourceMode } : null,
      }));
    }
    const physicalDisplays = (Array.isArray(probe?.displays) ? probe.displays : []).filter(d => !d.isVirtual);
    if (!state.refreshLowered && physicalDisplays.length > 0 && state.savedDisplays.length === 0) {
      state.savedDisplays = physicalDisplays.map(d => ({
        deviceName: d.deviceName,
        width: d.width,
        height: d.height,
        frequency: d.frequency,
      }));
    }

    await saveState();
    await startVirtualWatchProcess(testSeconds);
    if (!virtualWatchProc) throw new Error('唤醒监听已退出，取消切屏');
    const switched = await runDisplayHelper(['switch-virtual-only']).catch(err => ({ ok: false, error: err.message }));
    if (!switched?.ok) {
      // helper 可能在 Windows 已执行切换后才出错，先确认真实拓扑再撤掉监听。
      const live = await probeLive();
      if (live.topology !== 'verifiedPhysical') {
        state.virtualScreenActive = true;
        await restorePhysicalScreensInternal();
      } else {
        stopVirtualWatchProcess();
      }
      const rawErr = String(switched?.error ?? 'switch-failed');
      if (rawErr.includes('-5')) {
        throw new Error('切换虚拟屏被系统拒绝（请确认 DSH 运行在当前登录桌面会话中）');
      }
      throw new Error(`切换虚拟屏失败：${rawErr}`);
    }
    state.virtualScreenActive = true;
    state.virtualTestRestoresPower = restorePowerOnTimeout;
    state.virtualTestUntil = testSeconds > 0 ? new Date(now().getTime() + testSeconds * 1000).toISOString() : null;
    if (testSeconds > 0) {
      trialTimer = setTimeout(() => wakeVirtualScreen('virtual-test-timeout'), testSeconds * 1000);
      trialTimer.unref?.();
    }
  }

  function finishPhysicalRestore() {
    stopVirtualWatchProcess();
    state.virtualScreenActive = false;
    state.virtualTestUntil = null;
    state.virtualTestRestoresPower = false;
    state.savedPhysicalTargets = [];
    state.restoreFailed = false;
  }

  async function restorePhysicalScreensInternal({ saveToDatabase = true, savedTargets = state.savedPhysicalTargets } = {}) {
    const spec = { savedTargets, saveToDatabase };
    const res = await runDisplayHelper(['switch-physical-only', '--spec', JSON.stringify(spec)])
      .catch(err => ({ ok: false, error: err.message }));
    if (res?.ok === true && res.probe?.ok === true && classifyTopology(res.probe) === 'verifiedPhysical') {
      finishPhysicalRestore();
      return true;
    }
    state.virtualScreenActive = true;
    state.restoreFailed = true;
    state.lastError = '恢复实体显示器失败：' + (res?.error ?? res?.probe?.error ?? res?.probe?.virtualDisplay?.error ?? '未确认实体屏已激活');
    // 已发出唤醒事件的 helper 即将退出，恢复失败时补上新监听。
    if (!virtualWatchProc || wakePending) {
      try {
        const expired = Date.parse(state.virtualTestUntil) <= now().getTime();
        await startVirtualWatchProcess(expired ? 0 : remainingTrialSeconds());
      } catch (err) {
        state.lastError += '；重启唤醒监听失败：' + err.message;
      }
    }
    return false;
  }

  async function ensureDedicatedScheme(presetSpec) {
    const schemes = await listPowerSchemes();
    let guid = state.dedicatedSchemeGuid && schemes.some(s => s.guid === state.dedicatedSchemeGuid)
      ? state.dedicatedSchemeGuid
      : schemes.find(s => s.name === DEDICATED_SCHEME_NAME)?.guid ?? null;

    if (!guid) {
      const baseGuid = schemes.some(s => s.guid === SCHEME_BALANCED_GUID)
        ? SCHEME_BALANCED_GUID
        : (schemes.find(s => s.active)?.guid ?? SCHEME_BALANCED_GUID);
      const { stdout } = await runPowercfg(['/duplicatescheme', baseGuid]);
      const duplicated = parsePowercfgSchemes(stdout)[0];
      if (!duplicated?.guid) throw new Error('无法创建专属低功耗电源方案');
      guid = duplicated.guid;
      await runPowercfg(['/changename', guid, DEDICATED_SCHEME_NAME, DEDICATED_SCHEME_DESC]).catch(() => {});
    }

    state.dedicatedSchemeGuid = guid;

    const acCommands = [
      ['/setacvalueindex', guid, SUB_PROCESSOR, PERFBOOSTMODE, String(presetSpec.boostMode)],
      ['/setacvalueindex', guid, SUB_PROCESSOR, PROCFREQMAX, String(presetSpec.maxFreqMHz)],
      ['/setacvalueindex', guid, SUB_PROCESSOR, PROCTHROTTLEMAX, String(presetSpec.maxThrottlePct)],
      ['/setacvalueindex', guid, SUB_PROCESSOR, PERFEPP, String(presetSpec.eppPct)],
      ['/setacvalueindex', guid, SUB_SLEEP, STANDBYIDLE, '0'],
      ['/setacvalueindex', guid, SUB_VIDEO, VIDEOIDLE, '0'],
      ['/setacvalueindex', guid, SUB_BUTTONS, LIDACTION, '0'],
    ];
    for (const args of acCommands) {
      await runPowercfg(args).catch(err => {
        logger?.warn?.(`设置低功耗电源项失败 (${args.join(' ')}): ${err.message}`);
      });
    }
    await runPowercfg(['/setactive', guid]);
    return guid;
  }

  async function probeLive({ includeBrightness = false } = {}) {
    if (!supported) {
      cachedLive = {
        probedAt: now().toISOString(),
        activeScheme: null,
        displays: [],
        virtualDisplay: { installed: false, active: false, onlyVirtual: false, friendlyName: null, monitorPath: null, gdiDeviceName: null, physicalTargets: [] },
        brightness: null,
      };
      return cachedLive;
    }
    const [activeScheme, displayProbe, brightness] = await Promise.all([
      getActivePowerScheme().catch(() => null),
      runDisplayHelper(['probe']).catch(() => ({ ok: false, displays: [], virtualDisplay: null })),
      includeBrightness ? readInternalBrightness() : Promise.resolve(cachedLive.brightness),
    ]);
    const displays = Array.isArray(displayProbe?.displays) ? displayProbe.displays : [];
    const virtualDisplay = displayProbe?.virtualDisplay && typeof displayProbe.virtualDisplay === 'object'
      ? displayProbe.virtualDisplay
      : { installed: false, active: false, onlyVirtual: false, friendlyName: null, monitorPath: null, gdiDeviceName: null, physicalTargets: [] };
    cachedLive = {
      probedAt: now().toISOString(),
      topology: classifyTopology(displayProbe),
      activeScheme,
      displays,
      virtualDisplay,
      brightness,
    };
    return cachedLive;
  }

  function snapshot() {
    const config = currentConfig();
    const presetInfo = LOW_POWER_PRESETS[state.active ? state.preset : config.preset] ?? LOW_POWER_PRESETS.balanced;
    const blackoutRunning = Boolean(blackoutProc && !blackoutProc.killed && blackoutProc.exitCode === null);
    const virtualWatchRunning = Boolean(virtualWatchProc && !virtualWatchProc.killed && virtualWatchProc.exitCode === null);
    return {
      supported,
      active: state.active === true,
      blackoutRunning,
      virtualScreenActive: state.virtualScreenActive === true || cachedLive.virtualDisplay?.onlyVirtual === true,
      virtualWatchRunning,
      restoreFailed: state.restoreFailed === true,
      virtualTestUntil: state.virtualTestUntil,
      virtualHotkeys: ['连按 3 次 Esc', 'Ctrl+Alt+Space', 'Ctrl+Alt+F12', 'Ctrl+Alt+W'],
      virtualDisplay: cachedLive.virtualDisplay,
      preset: state.active ? state.preset : config.preset,
      presetLabel: presetInfo.label,
      presetSummary: presetInfo.summary,
      presets: Object.values(LOW_POWER_PRESETS),
      config,
      activatedAt: state.activatedAt,
      dedicatedSchemeGuid: state.dedicatedSchemeGuid,
      previousSchemeGuid: state.previousSchemeGuid,
      previousSchemeName: state.previousSchemeName,
      refreshLowered: state.refreshLowered === true,
      brightnessDimmed: state.brightnessDimmed === true,
      keepAwakeActive: Boolean(keepAwakeProc && !keepAwakeProc.killed && keepAwakeProc.exitCode === null),
      savedDisplays: state.savedDisplays.map(d => ({ ...d })),
      savedPhysicalTargets: state.savedPhysicalTargets.map(t => ({ ...t })),
      savedBrightness: state.savedBrightness,
      activeScheme: cachedLive.activeScheme,
      displays: cachedLive.displays,
      probedAt: cachedLive.probedAt,
      lastAction: state.lastAction,
      lastUpdatedAt: state.lastUpdatedAt,
      lastError: state.lastError,
    };
  }

  function enable(opts = {}) {
    return enqueue(() => enableInternal(opts));
  }

  async function enableInternal(opts) {
    if (!supported) throw new Error('低功耗挂机模式仅支持 Windows 系统');
    const config = currentConfig();
    const presetId = opts.preset && PRESET_IDS.includes(opts.preset) ? opts.preset : config.preset;
    const presetSpec = LOW_POWER_PRESETS[presetId] ?? LOW_POWER_PRESETS.balanced;
    const autoProbe = opts.withVirtualScreen === undefined && config.withVirtualScreen === true
      ? await runDisplayHelper(['probe']) : null;
    const useVirtualScreen = opts.withVirtualScreen === true || autoProbe?.virtualDisplay?.installed === true;
    const launchBlackout = !useVirtualScreen && (opts.withBlackout !== undefined ? opts.withBlackout === true : config.withBlackout === true);
    const testSeconds = Number.isInteger(opts.testSeconds) && opts.testSeconds > 0 ? opts.testSeconds : 0;
    const wasActiveBefore = state.active === true;

    if (!state.restoreFailed) state.lastError = null;
    const activeScheme = await getActivePowerScheme().catch(() => null);
    const isDedicatedActive = Boolean(
      activeScheme &&
      ((state.dedicatedSchemeGuid && activeScheme.guid === state.dedicatedSchemeGuid) ||
        activeScheme.name === DEDICATED_SCHEME_NAME),
    );
    if (!state.active && !state.restoreFailed && activeScheme && !isDedicatedActive) {
      state.previousSchemeGuid = activeScheme.guid;
      state.previousSchemeName = activeScheme.name;
    } else if (!state.previousSchemeGuid) {
      state.previousSchemeGuid = SCHEME_BALANCED_GUID;
      state.previousSchemeName = '平衡';
    }

    await ensureDedicatedScheme(presetSpec);

    if (useVirtualScreen) {
      await stopBlackoutProcess();
      try {
        await enterVirtualScreenInternal({ testSeconds, restorePowerOnTimeout: testSeconds > 0 && !wasActiveBefore, probe: autoProbe });
      } catch (err) {
        if (!state.virtualScreenActive && !state.restoreFailed) {
          stopVirtualWatchProcess();
          await disableInternal({ reason: 'virtual-rollback', error: err.message });
        } else {
          if (!state.restoreFailed) state.lastError = err.message;
          await saveState();
        }
        throw err;
      }
    } else if (config.lowerRefreshRate) {
      const probe = autoProbe ?? await runDisplayHelper(['probe']).catch(() => ({ ok: false, displays: [] }));
      const displays = (Array.isArray(probe?.displays) ? probe.displays : []).filter(d => !d.isVirtual);
      if (!state.refreshLowered && !state.restoreFailed && displays.length > 0) {
        state.savedDisplays = displays.map(d => ({
          deviceName: d.deviceName,
          width: d.width,
          height: d.height,
          frequency: d.frequency,
        }));
      }
      if (displays.length > 0) {
        const setRes = await runDisplayHelper([
          'set-refresh',
          '--spec',
          JSON.stringify({ targetHz: config.targetRefreshHz, fallbackLowest: true }),
        ]).catch(err => ({ ok: false, error: err.message }));
        if (setRes?.results?.some(r => r.changed || (r.ok && r.appliedHz <= config.targetRefreshHz))) {
          state.refreshLowered = true;
        } else if (setRes?.ok === false) {
          state.lastError = `刷新率降低未完全成功：${setRes.error ?? '部分屏幕不支持'}`;
        }
      }
    } else if (state.refreshLowered && state.savedDisplays.length > 0) {
      const refreshError = await restoreSavedRefresh();
      if (refreshError) state.lastError = refreshError;
    }

    if (config.keepAwake) {
      startKeepAwakeProcess();
    } else {
      stopKeepAwakeProcess();
    }

    const wantDirectDim = config.dimInternalDisplay && !launchBlackout && !useVirtualScreen;
    if (wantDirectDim) {
      await applyInternalBrightness(config.targetBrightness);
      blackoutDimmedBrightness = false;
    } else if (state.brightnessDimmed && !launchBlackout) {
      await restoreInternalBrightness();
    }

    state.active = true;
    state.preset = presetId;
    if (!state.activatedAt) state.activatedAt = now().toISOString();
    state.lastAction = useVirtualScreen ? (testSeconds > 0 ? `enable+virtual-test:${testSeconds}s` : 'enable+virtual') : (launchBlackout ? 'enable+blackout' : 'enable');

    if (launchBlackout) {
      await startBlackoutProcess({
        dimInternal: config.blackoutDimInternal !== false || config.dimInternalDisplay === true,
        targetBrightness: config.targetBrightness,
      });
    }

    await saveState();
    await probeLive();
    return snapshot();
  }

  function disable(opts = {}) {
    return enqueue(() => disableInternal(opts));
  }

  async function disableInternal({ reason = 'manual', force = false, error = null }) {
    if (!supported) return snapshot();
    await stopBlackoutProcess();
    if (state.virtualScreenActive || cachedLive.virtualDisplay?.onlyVirtual || (force && cachedLive.virtualDisplay?.active)) {
      if (!await restorePhysicalScreensInternal()) {
        state.active = false;
        state.lastAction = 'restore-failed';
        await saveState();
        await probeLive();
        return snapshot();
      }
    }
    stopKeepAwakeProcess();
    const errors = [];
    const savedDisplays = state.savedDisplays;
    const schemes = await listPowerSchemes().catch(() => []);
    const restoreGuid =
      state.previousSchemeGuid &&
      state.previousSchemeGuid !== state.dedicatedSchemeGuid &&
      (schemes.length === 0 || schemes.some(s => s.guid === state.previousSchemeGuid))
        ? state.previousSchemeGuid
        : (schemes.find(s => s.guid === SCHEME_BALANCED_GUID)?.guid ??
          schemes.find(s => s.guid !== state.dedicatedSchemeGuid && s.name !== DEDICATED_SCHEME_NAME)?.guid ??
          null);

    if (restoreGuid) {
      await runPowercfg(['/setactive', restoreGuid]).catch(err => {
        errors.push(`切回原电源方案失败：${err.message}`);
      });
    }

    if (force && !state.savedDisplays.length) {
      const result = await runDisplayHelper([
        'set-refresh',
        '--spec',
        JSON.stringify({ preferHighest: true }),
      ]).catch(err => ({ ok: false, error: err.message }));
      if (result?.ok === false) errors.push(`恢复最高刷新率失败：${result.error || '部分屏幕未恢复'}`);
    }

    const refreshError = await restoreSavedRefresh();
    if (refreshError) errors.push(refreshError);
    if (!await restoreInternalBrightness()) errors.push('恢复屏幕亮度失败');

    state.active = false;
    state.restoreFailed = errors.length > 0;
    if (state.restoreFailed) {
      state.savedDisplays = savedDisplays;
      state.lastAction = 'restore-failed';
    } else {
      state.activatedAt = null;
      state.virtualScreenActive = false;
      state.virtualTestUntil = null;
      state.savedPhysicalTargets = [];
      state.lastAction = force ? 'force-restore' : `disable:${reason}`;
    }
    if (error) errors.unshift(error);
    state.lastError = errors.length > 0 ? errors.join('；') : null;
    await saveState();
    await probeLive();
    return snapshot();
  }

  async function startVirtualScreen({ enableLowPower = true, testSeconds = 0 } = {}) {
    if (enableLowPower) {
      return enable({ withVirtualScreen: true, withBlackout: false, testSeconds });
    }
    return enqueue(async () => {
      if (!supported) throw new Error('虚拟屏真熄屏仅支持 Windows 系统');
      await stopBlackoutProcess();
      const previous = { ...state };
      try {
        await enterVirtualScreenInternal({ testSeconds, restorePowerOnTimeout: false });
      } catch (err) {
        if (!state.virtualScreenActive && !state.restoreFailed) state = previous;
        if (!state.restoreFailed) state.lastError = err.message;
        await saveState();
        throw err;
      }
      state.lastAction = testSeconds > 0 ? `start-virtual-test:${testSeconds}s` : 'start-virtual';
      await saveState();
      await probeLive();
      return snapshot();
    });
  }

  function stopVirtualScreen({ reason = 'manual' } = {}) {
    return enqueue(() => stopVirtualScreenInternal(reason));
  }

  async function stopVirtualScreenInternal(reason) {
    if (!supported) return snapshot();
    if (!await restorePhysicalScreensInternal()) {
      state.lastAction = 'restore-failed';
      await saveState();
      await probeLive();
      return snapshot();
    }
    state.lastError = null;
    if (!state.active && state.savedDisplays.length > 0) {
      state.lastError = await restoreSavedRefresh();
    }
    state.lastAction = `stop-virtual:${reason}`;
    await saveState();
    await probeLive();
    return snapshot();
  }

  async function hideVirtualDisplay() {
    return enqueue(async () => {
      if (!supported) throw new Error('仅支持 Windows 系统');
      const probe = await runDisplayHelper(['probe']).catch(() => ({ ok: false, virtualDisplay: null }));
      const vd = probe?.virtualDisplay;
      if (probe?.ok === false || vd?.error) throw new Error(probe?.error || vd?.error || '显示拓扑探测失败');
      if (!vd?.installed) throw new Error('未检测到开源虚拟显示器驱动');
      const activePhysical = (Array.isArray(vd.physicalTargets) ? vd.physicalTargets : []).filter(t => t.active);
      const savedTargets = activePhysical.length > 0 ? activePhysical : state.savedPhysicalTargets;
      if (!await restorePhysicalScreensInternal({ savedTargets })) {
        state.lastAction = 'restore-failed';
        await saveState();
        throw new Error(`断开虚拟屏失败：${state.lastError}`);
      }
      state.lastAction = 'hide-virtual';
      state.lastError = null;
      await saveState();
      await probeLive();
      return snapshot();
    });
  }

  async function startBlackout({ enableLowPower = false, withVirtualScreen = false } = {}) {
    if (withVirtualScreen !== false) throw new Error('黑屏遮罩不允许切换虚拟屏');
    if (enableLowPower) {
      return enable({ withBlackout: true, withVirtualScreen: false });
    }
    return enqueue(async () => {
      if (!supported) throw new Error('黑屏挂机仅支持 Windows 系统');
      const config = currentConfig();
      await startBlackoutProcess({
        dimInternal: config.blackoutDimInternal !== false,
        targetBrightness: config.targetBrightness,
      });
      state.lastAction = 'start-blackout';
      await saveState();
      return snapshot();
    });
  }

  async function stopBlackout() {
    return enqueue(async () => {
      await stopBlackoutProcess();
      if (blackoutDimmedBrightness && (!state.active || !currentConfig().dimInternalDisplay)) {
        if (!await restoreInternalBrightness()) state.lastError = '恢复屏幕亮度失败';
        else if (state.lastError === '恢复屏幕亮度失败') state.lastError = null;
      }
      state.lastAction = 'stop-blackout';
      await saveState();
      return snapshot();
    });
  }

  function onConfigUpdated() {
    return enqueue(async () => {
      if (!supported || !state.active || state.restoreFailed) return snapshot();
      if (state.virtualTestUntil && Date.parse(state.virtualTestUntil) <= now().getTime()) {
        const reason = 'virtual-test-timeout';
        return state.virtualTestRestoresPower ? disableInternal({ reason }) : stopVirtualScreenInternal(reason);
      }
      return enableInternal({
        withBlackout: Boolean(blackoutProc && !blackoutProc.killed && blackoutProc.exitCode === null),
        withVirtualScreen: state.virtualScreenActive === true,
        testSeconds: remainingTrialSeconds(),
      });
    });
  }

  async function status({ probe = false } = {}) {
    await queue.catch(() => {});
    if (probe || !cachedLive.probedAt) {
      await probeLive();
    }
    return snapshot();
  }

  async function admin(op, values = {}) {
    switch (op) {
      case 'status':
        return status({ probe: values.probe !== false });
      case 'enable':
        return enable({ withBlackout: values.withBlackout, withVirtualScreen: values.withVirtualScreen, preset: values.preset });
      case 'disable':
        return disable({ reason: 'manual' });
      case 'startBlackout':
        return startBlackout({ enableLowPower: values.enableLowPower === true, withVirtualScreen: values.withVirtualScreen });
      case 'stopBlackout':
        return stopBlackout();
      case 'startVirtualScreen':
        return startVirtualScreen({
          enableLowPower: values.enableLowPower !== false,
          testSeconds: values.testSeconds ?? 0,
        });
      case 'stopVirtualScreen':
        return stopVirtualScreen({ reason: 'manual' });
      case 'hideVirtualDisplay':
        return hideVirtualDisplay();
      case 'forceRestore':
        return disable({ reason: 'force-restore', force: true });
      default:
        throw new Error('不支持的低功耗操作');
    }
  }

  async function init() {
    await loadState();
    if (supported) {
      await probeLive();
      // 上次在切屏过程中中断时，使用落盘的布局恢复，避免仅虚拟屏无人监听。
      if (state.virtualScreenActive || (cachedLive.virtualDisplay?.onlyVirtual && state.savedPhysicalTargets.length)) {
        state.virtualScreenActive = true;
        if (state.virtualTestRestoresPower) return disable({ reason: 'virtual-recovery' });
        return stopVirtualScreen({ reason: 'virtual-recovery' });
      }
      // 如果上次开启了低功耗但系统实际已被手动切回非专属方案，同步修正状态避免误报
      const activeScheme = cachedLive.activeScheme;
      if (
        state.active &&
        activeScheme &&
        state.dedicatedSchemeGuid &&
        activeScheme.guid !== state.dedicatedSchemeGuid &&
        activeScheme.name !== DEDICATED_SCHEME_NAME &&
        !state.refreshLowered && state.lastAction !== 'restore-failed'
      ) {
        state.active = false;
        state.activatedAt = null;
        await saveState();
      } else if (state.active && currentConfig().keepAwake) {
        startKeepAwakeProcess();
      }
    }
    return snapshot();
  }

  async function dispose() {
    await queue.catch(() => {});
    await stopBlackoutProcess();
    stopKeepAwakeProcess();
    if (supported && (state.restoreFailed || (state.active && currentConfig().restoreOnExit !== false))) {
      await disable({ reason: 'dsh-exit' }).catch(err => {
        logger?.warn?.(`退出 DSH 自动恢复满血模式失败：${err?.message ?? err}`);
      });
    } else if (supported && (state.virtualScreenActive || cachedLive.virtualDisplay?.onlyVirtual)) {
      await restorePhysicalScreensInternal({ saveToDatabase: true }).catch(err => {
        logger?.warn?.(`退出 DSH 恢复实体屏幕失败：${err?.message ?? err}`);
      });
      await saveState().catch(() => {});
    } else if (supported && blackoutDimmedBrightness) {
      await restoreInternalBrightness().catch(() => {});
      await saveState().catch(() => {});
    }
    disposed = !state.restoreFailed;
  }

  return Object.freeze({
    init,
    status,
    snapshot,
    enable,
    disable,
    startBlackout,
    stopBlackout,
    startVirtualScreen,
    stopVirtualScreen,
    hideVirtualDisplay,
    onConfigUpdated,
    admin,
    dispose,
  });
}

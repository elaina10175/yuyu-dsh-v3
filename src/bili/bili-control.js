import { serialQueue } from './sync-files.js';

const actions = { status: [], pause: [], resume: [], wakeNow: ['force'], listenNow: ['force'], setPeakOffload: ['enabled'] };
const reasons = new Set(['peak', 'peak-hours', 'peak-window', 'peak-offload', 'budget', 'daily-budget', 'budget-unavailable', 'quota', 'busy',
  'disabled', 'not-logged-in', 'logged-out', 'cookie-expired', 'paused', 'already-running', 'already-paused', 'stopped', 'night-window', 'cooldown']);
const unavailable = { ok: false, unavailable: true, error: 'SurfCore B 站控制服务未就绪' };
const nativeUnavailable = { ok: false, unavailable: true, error: 'B 站扩展控制服务未就绪' };
const failed = 'SurfCore B 站操作暂未完成';
const nativeFailed = 'B 站操作暂未完成';
const unauthorized = '仅限主人私聊使用 B 站控制权限';
const fields = (source, keys, check) => Object.fromEntries(keys.flatMap(key => {
  const value = source?.[key];
  return check(value) ? [[key, value]] : [];
}));
const boolean = value => typeof value === 'boolean';
const numeric = value => Number.isFinite(value) && value >= 0;

function parseClockBoundary(value, { allow24 = false } = {}) {
  const match = /^(\d{1,2}):([0-5]\d)$/u.exec(String(value ?? '').trim());
  if (!match) return null;
  const hour = Number(match[1]);
  if (hour === 24 && match[2] === '00' && allow24) return '24:00';
  if (hour < 0 || hour > 23) return null;
  return `${String(hour).padStart(2, '0')}:${match[2]}`;
}

function safeScheduler(scheduler, errText = failed) {
  if (!scheduler) return null;
  const reason = reasons.has(scheduler.reason) ? scheduler.reason : null;
  const lastError = scheduler.expired === true || reason === 'cookie-expired'
    ? 'B 站账号登录态已过期，请重新扫码登录'
    : (scheduler.lastError ? errText : null);
  return { ...fields(scheduler, ['running', 'disabled'], boolean),
    reason,
    lastError };
}

function safeNightWindows(windows) {
  return windows.flatMap(window => {
    if (typeof window === 'string') {
      const parts = /^(.+?)\s*[-–~]\s*(.+)$/u.exec(window);
      if (!parts) return [];
      const start = parseClockBoundary(parts[1], { allow24: false });
      const end = parseClockBoundary(parts[2], { allow24: true });
      return start && end && start !== end ? [`${start}-${end}`] : [];
    }
    const start = parseClockBoundary(window?.start, { allow24: false });
    const end = parseClockBoundary(window?.end, { allow24: true });
    return start && end && start !== end ? [{ start, end }] : [];
  });
}

export function createBiliControl({ getService, isEnabled = () => true, cooldownMs = 60_000, now = Date.now, native = false } = {}) {
  const queue = serialQueue();
  const lastTrigger = new Map();
  const unavailableResult = native ? nativeUnavailable : unavailable;
  const failedMessage = native ? nativeFailed : failed;
  const serviceForCall = () => {
    try { return getService?.(); } catch { return null; }
  };

  function status() {
    let enabled = false;
    try {
      enabled = isEnabled();
      const serviceStatus = serviceForCall()?.status?.();
      if (serviceStatus instanceof Promise) serviceStatus.catch(() => {});
      if (serviceStatus?.ok === true && serviceStatus.available === true) {
        return { ok: true, available: true, enabled, scheduler: safeScheduler(serviceStatus.scheduler, failedMessage),
          ...fields(serviceStatus, ['native', 'peakOffload', 'peakNow', 'loggedIn', 'interactEnabled', 'commentListenEnabled'], boolean),
          ...(serviceStatus.limits && { limits: fields(serviceStatus.limits, ['daily', 'replyDaily', 'taDaily'], numeric) }),
          ...(serviceStatus.quotaToday && { quotaToday: fields(serviceStatus.quotaToday, ['comment', 'total', 'reply', 'ta'], numeric) }),
          ...(Array.isArray(serviceStatus.nightWindows) && { nightWindows: safeNightWindows(serviceStatus.nightWindows) }),
          ...(serviceStatus.memoryCard && { memoryCard: fields(serviceStatus.memoryCard, ['chars', 'maxChars', 'percent', 'level'], numeric) }) };
      }
    } catch {}
    return { ok: true, available: false, enabled, ...(native ? { native: true } : {}), reason: native ? 'bili-unavailable' : 'surfcore-unavailable', scheduler: null };
  }

  async function execute(action, options = {}, { authorize, localPanel = false } = {}) {
    if (typeof action !== 'string' || !Object.hasOwn(actions, action)) return { ok: false, error: '不支持的 B 站操作' };
    try {
      const invalid = { ok: false, error: 'B 站操作参数无效' };
      if (!options || ![Object.prototype, null].includes(Object.getPrototypeOf(options))) return invalid;
      const keys = Reflect.ownKeys(options);
      const values = {};
      for (const key of keys) {
        if (!actions[action].includes(key)) return invalid;
        const { value } = Object.getOwnPropertyDescriptor(options, key);
        if (!boolean(value)) return invalid;
        values[key] = value;
      }
      if (action === 'setPeakOffload' && !Object.hasOwn(values, 'enabled')) return invalid;
      if (authorize && authorize() !== true) return { ok: false, blocked: true, error: unauthorized };
      if (action === 'status') return status();
      return await queue.run(async () => {
        if (authorize && authorize() !== true) return { ok: false, blocked: true, error: unauthorized };
        if (!localPanel && !isEnabled()) return { ok: false, blocked: true, error: 'B 站主人远程控制未开启' };
        const service = serviceForCall();
        if (typeof service?.[action] !== 'function') return { ...unavailableResult };
        const trigger = action === 'wakeNow' || action === 'listenNow';
        const remaining = lastTrigger.has(action) ? lastTrigger.get(action) + cooldownMs - now() : 0;
        if (trigger && remaining > 0) {
          return { ok: true, skipped: true, reason: 'cooldown', cooldownRemainingSec: Math.ceil(remaining / 1000) };
        }
        const result = action === 'setPeakOffload' ? await service.setPeakOffload(values.enabled)
          : trigger ? await service[action](values) : await service[action]();
        if (result?.ok !== true) return { ok: false, error: failedMessage };
        const actionConfirmed = action === 'wakeNow' ? result.triggered === true
          : (result.listened === true || result.triggered === true);
        if (trigger && result.skipped !== true && actionConfirmed) lastTrigger.set(action, now());
        return { ok: true,
          ...fields(result, ['paused', 'resumed', 'skipped', 'peakOffload', 'running', 'triggered', 'listened'], boolean),
          ...fields(result, ['checked', 'count', 'scored', 'favorited', 'commented', 'pushed', 'replies', 'mentions'], numeric),
          ...(reasons.has(result.reason) ? { reason: result.reason } : {}),
          ...(result.scheduler ? { scheduler: safeScheduler(result.scheduler, failedMessage) } : {}) };
      });
    } catch {
      return { ok: false, error: failedMessage };
    }
  }

  return { status, execute, idle: queue.idle };
}

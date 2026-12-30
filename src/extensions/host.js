// 羽羽增强版扩展宿主（Extension Host v2）：
// 三态扩展模型（builtin / local-js / declarative）+ 6 大能力插座 + 运行代次与串行锁隔离 + 停机与备份协同。
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { writeFileDurableAtomic } from '../host/atomic-file.js';
import { redactDiagnostic } from '../text/redact.js';
import { sanitizeReplyText } from '../text/reply-text.js';
import { splitReplyBubbles } from '../text/reply-bubbles.js';
import {
  CAPABILITY_CATALOG,
  describeCapability,
  diffCapabilities,
  discoverExtensions,
  isReservedToolName,
  normalizeScopes,
} from './manifest.js';

const STATE_FILE = 'extensions-state.json';
const MAX_LOGS_PER_EXT = 40;
const MAX_RECENT_SIGNALS = 30;
const MAX_CONTEXT_PER_PROVIDER = 800;
const MAX_CONTEXT_TOTAL = 1200;
const MAX_PROVIDER_TIMEOUT_MS = 2000;
const DEFAULT_PROVIDER_TIMEOUT_MS = 800;
const MAX_IDLE_WAIT_MS = 5000;
const TOOL_NAME_RE = /^[a-z][a-z0-9_]{2,63}$/;
const HTTP_METHODS = new Set(['GET', 'POST', 'PUT', 'DELETE']);

function defaultState() {
  return { version: 2, extensions: {} };
}

function readStateFile(filePath, logger) {
  if (!existsSync(filePath)) return defaultState();
  try {
    const raw = JSON.parse(readFileSync(filePath, 'utf8'));
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return defaultState();
    const extensions = raw.extensions && typeof raw.extensions === 'object' && !Array.isArray(raw.extensions)
      ? raw.extensions
      : {};
    return { ...raw, version: 2, extensions };
  } catch (error) {
    logger?.warn?.(`[yuyu-ext] 扩展状态文件读取失败，已按默认空态继续：${error?.message ?? error}`);
    return defaultState();
  }
}

function normalizeRoutePath(routePath) {
  const raw = String(routePath ?? '').trim();
  if (!raw || raw.includes('..') || raw.includes('\0') || raw.includes('?') || raw.includes('\\')) {
    throw new Error(`扩展路由路径无效：${raw || '(空)'}`);
  }
  const normalized = '/' + raw.replace(/^\/+/, '').replace(/\/+$/, '');
  return normalized === '' ? '/' : normalized;
}

function applyConfigDefaults(schema = [], stored = {}) {
  const merged = {};
  for (const field of schema) {
    if (Object.hasOwn(stored, field.key) && stored[field.key] !== undefined) {
      merged[field.key] = stored[field.key];
    } else if (field.default !== undefined) {
      merged[field.key] = field.default;
    }
  }
  for (const [k, v] of Object.entries(stored ?? {})) {
    if (!Object.hasOwn(merged, k)) merged[k] = v;
  }
  return merged;
}

function explicitlyStoredConfig(manifest, entry) {
  const config = entry?.config ?? {};
  if (Array.isArray(entry?.storedKeys)) {
    return Object.fromEntries(entry.storedKeys.filter(k => Object.hasOwn(config, k)).map(k => [k, config[k]]));
  }
  // 旧宿主保存任一字段时会把整份 schema 默认值一并落盘，完整旧快照缺乏逐键来源。
  const schema = manifest.configSchema ?? [];
  if (schema.length && schema.every(field => Object.hasOwn(config, field.key))) {
    const defaults = applyConfigDefaults(schema, {});
    return Object.fromEntries(Object.entries(config).filter(([k, v]) => !Object.is(v, defaults[k])));
  }
  return config;
}

function sanitizeConfigForDisplay(schema = [], config = {}) {
  const secretKeys = new Set(schema.filter(f => f.secret === true).map(f => f.key));
  const out = {};
  for (const [k, v] of Object.entries(config ?? {})) {
    if (secretKeys.has(k) && typeof v === 'string' && v.length > 0) {
      out[k] = '';
      out[`${k}__configured`] = true;
    } else {
      out[k] = v;
    }
  }
  return out;
}

function validateAndCoerceConfig(schema = [], patch = {}, current = {}) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    throw new Error('扩展配置必须是 JSON 对象');
  }
  const byKey = new Map(schema.map(f => [f.key, f]));
  const next = { ...current };
  for (const [key, value] of Object.entries(patch)) {
    if (key.endsWith('__configured')) continue;
    const field = byKey.get(key);
    if (!field) {
      // 宽容保留未在 schema 声明的附加字段（反过度防御规则 #4）
      next[key] = value;
      continue;
    }
    if (field.type === 'boolean') {
      next[key] = Boolean(value);
    } else if (field.type === 'number') {
      if (value === null || value === undefined || typeof value === 'boolean' || (typeof value === 'string' && !value.trim())) {
        throw new Error(`配置项「${field.label}」不能为空，请填写有效数字`);
      }
      const n = Number(value);
      if (!Number.isFinite(n)) throw new Error(`配置项「${field.label}」必须是有效数字`);
      if (field.min !== undefined && n < field.min) throw new Error(`配置项「${field.label}」不能小于 ${field.min}`);
      if (field.max !== undefined && n > field.max) throw new Error(`配置项「${field.label}」不能大于 ${field.max}`);
      next[key] = n;
    } else if (field.type === 'select') {
      const s = String(value ?? '');
      if (field.options?.length && !field.options.some(o => o.value === s)) {
        throw new Error(`配置项「${field.label}」取值不在可选项内`);
      }
      next[key] = s;
    } else {
      const s = String(value ?? '');
      // 密钥字段留空时保留原值，避免前端编辑其他字段时意外清空密码
      if (field.secret === true && s === '' && typeof current[key] === 'string' && current[key]) {
        continue;
      }
      next[key] = s;
    }
  }
  return next;
}

function withTimeout(promise, ms, label) {
  let timer;
  return Promise.race([
    Promise.resolve().then(() => promise),
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label} 超时（>${ms}ms）`)), ms);
      timer.unref?.();
    }),
  ]).finally(() => clearTimeout(timer));
}

export class ExtensionHost {
  constructor({
    builtinDir,
    userDir,
    extDataDir,
    logger = null,
    recordTokenUsage = null,
    onProactiveSignal = null,
    onInboundTurn = null,
    memoryReader = null,
    llmRunner = null,
    getPublicPersona = null,
    dshHome = '',
    controlBili = null,
    startDesktop, stopDesktop, getDesktopStatus, controlDesktop,
    isOwnerControlAllowed = null,
    fetchImpl = null,
    isBackupInProgress = () => false,
    now = Date.now,
  } = {}) {
    this.builtinDir = builtinDir ? path.resolve(builtinDir) : null;
    this.userDir = userDir ? path.resolve(userDir) : null;
    this.extDataDir = extDataDir ? path.resolve(extDataDir) : null;
    this.logger = logger;
    this.recordTokenUsageFn = recordTokenUsage;
    this.onProactiveSignalFn = onProactiveSignal;
    this.onInboundTurnFn = onInboundTurn;
    this.memoryReader = memoryReader;
    this.llmRunner = llmRunner;
    this.getPublicPersonaFn = getPublicPersona;
    this.dshHome = typeof dshHome === 'string' ? dshHome : '';
    this.controlBiliFn = controlBili;
    this.desktop = { startDesktop, stopDesktop, getDesktopStatus, controlDesktop };
    this.isOwnerControlAllowedFn = isOwnerControlAllowed;
    this.hasCustomFetch = typeof fetchImpl === 'function';
    this.fetchImpl = typeof fetchImpl === 'function' ? fetchImpl : globalThis.fetch;
    this.isBackupInProgress = isBackupInProgress;
    this.now = now;

    this.stateFile = this.extDataDir ? path.join(this.extDataDir, STATE_FILE) : null;
    this.state = this.stateFile ? readStateFile(this.stateFile, logger) : defaultState();
    this.discovered = new Map();
    this.discoveryErrors = [];
    this.active = new Map(); // id -> runtime record
    this.services = new Map(); // serviceName -> { extId, generation, impl }
    this.errors = new Map(); // id -> last error string
    this.logs = new Map(); // id -> [{ at, level, message }]
    this.listeners = new Map(); // event -> Set<{ extId, generation, handler }>
    this.toolChangeListeners = new Set();
    this.stateChangeListeners = new Set();
    this.sessionContexts = new Map(); // sessionId -> string
    this.recentSignals = [];
    this.generationSeq = 0;
    this.inFlight = new Set();
    this.extLocks = new Map(); // id -> Promise tail
    this.suspended = false;
    this.disposed = false;
    this.writeQueue = Promise.resolve();
  }

  #withExtLock(id, fn) {
    const prev = this.extLocks.get(id) ?? Promise.resolve();
    const run = prev.catch(() => {}).then(fn);
    const tail = run.then(() => {}, () => {}).finally(() => {
      if (this.extLocks.get(id) === tail) this.extLocks.delete(id);
    });
    this.extLocks.set(id, tail);
    return run;
  }

  async #drainAllLocks() {
    while (this.extLocks.size > 0) {
      await Promise.allSettled([...this.extLocks.values()]);
    }
  }

  #pushLog(id, level, parts) {
    const message = parts.map(p => (typeof p === 'string' ? p : (() => { try { return JSON.stringify(p); } catch { return String(p); } })())).join(' ').slice(0, 500);
    const list = this.logs.get(id) ?? [];
    list.push({ at: this.now(), level, message });
    if (list.length > MAX_LOGS_PER_EXT) list.splice(0, list.length - MAX_LOGS_PER_EXT);
    this.logs.set(id, list);
    if (level === 'error') this.logger?.warn?.(`[ext:${id}] ${message}`);
    else this.logger?.info?.(`[ext:${id}] ${message}`);
  }

  #entryState(id) {
    if (!this.state.extensions[id] || typeof this.state.extensions[id] !== 'object') {
      this.state.extensions[id] = { enabled: undefined, approvedCapabilities: [], trustConfirmed: false, config: {} };
    }
    return this.state.extensions[id];
  }

  async #persistState() {
    if (!this.stateFile) return;
    mkdirSync(path.dirname(this.stateFile), { recursive: true });
    const payload = JSON.stringify(this.state, null, 2);
    const task = this.writeQueue.catch(() => {}).then(() => writeFileDurableAtomic(this.stateFile, payload, { mode: 0o600 }));
    this.writeQueue = task;
    return task;
  }

  #notifyToolsChanged() {
    for (const cb of this.toolChangeListeners) {
      try { cb(); } catch {}
    }
  }

  #notifyStateChanged() {
    for (const cb of this.stateChangeListeners) {
      try { cb(); } catch {}
    }
  }

  #track(promise) {
    const wrapped = Promise.resolve().then(() => promise);
    this.inFlight.add(wrapped);
    wrapped.then(() => {}, () => {}).finally(() => this.inFlight.delete(wrapped));
    return wrapped;
  }

  subscribeTools(cb) {
    this.toolChangeListeners.add(cb);
    return () => this.toolChangeListeners.delete(cb);
  }

  subscribeState(cb) {
    this.stateChangeListeners.add(cb);
    return () => this.stateChangeListeners.delete(cb);
  }

  discover() {
    const { manifests, errors } = discoverExtensions({ builtinDir: this.builtinDir, userDir: this.userDir });
    this.discovered = new Map(manifests.map(m => [m.id, m]));
    this.discoveryErrors = errors;
    return { manifests, errors };
  }

  #wantsEnabled(manifest) {
    const saved = this.state.extensions[manifest.id];
    if (saved && typeof saved.enabled === 'boolean') return saved.enabled;
    return manifest.defaultEnabled === true;
  }

  #reviewRequirement(manifest) {
    const saved = this.state.extensions[manifest.id];
    const approved = Array.isArray(saved?.approvedCapabilities) ? saved.approvedCapabilities : [];
    const everApproved = approved.length > 0;
    const addedCapabilities = everApproved ? diffCapabilities(manifest.capabilities, approved) : [];
    const needsTrust = manifest.kind === 'local-js' && saved?.trustConfirmed !== true;
    return {
      everApproved,
      needsReview: needsTrust || addedCapabilities.length > 0,
      needsTrust,
      addedCapabilities,
      approvedCapabilities: approved,
    };
  }

  async boot() {
    if (this.disposed) return;
    this.discover();
    for (const manifest of this.discovered.values()) {
      await this.#withExtLock(manifest.id, async () => {
        if (this.disposed || this.suspended) return;
        const latest = this.discovered.get(manifest.id) ?? manifest;
        if (!this.#wantsEnabled(latest)) return;
        const review = this.#reviewRequirement(latest);
        if (review.needsReview) {
          const reason = review.needsTrust
            ? '本机 JS 扩展尚未确认同进程信任，已保持停用等待人工确认'
            : `扩展新增了未复核权限：${review.addedCapabilities.join('、')}，已暂停等待确认`;
          this.#pushLog(latest.id, 'warn', [reason]);
          return;
        }
        await this.#activateInternal(latest).catch(error => {
          this.errors.set(latest.id, String(error?.message ?? error));
          this.#pushLog(latest.id, 'error', [`启动激活失败：${error?.message ?? error}`]);
        });
      });
    }
    this.#notifyStateChanged();
  }

  #assertCapability(manifest, cap, apiName) {
    if (!manifest.capabilities.includes(cap)) {
      throw new Error(`扩展「${manifest.id}」未在 manifest.json 声明 "${cap}" 能力，禁止调用 ${apiName}`);
    }
  }

  #assertActive(id, generation) {
    if (this.disposed || this.suspended || this.isBackupInProgress()) {
      throw new Error('扩展宿主当前暂停或正在备份');
    }
    const rec = this.active.get(id);
    if (!rec || rec.generation !== generation) {
      throw new Error(`扩展「${id}」已停用或代次已失效`);
    }
    return rec;
  }

  #createApi(manifest, record) {
    const { id, generation } = record;
    const hasStorage = manifest.capabilities.includes('storage');
    const dataDir = hasStorage && this.extDataDir ? path.join(this.extDataDir, id) : null;
    if (dataDir) mkdirSync(dataDir, { recursive: true });
    const ensureLive = () => this.#assertActive(id, generation);
    const isLive = () => !this.disposed && this.active.get(id)?.generation === generation;

    const api = {
      id,
      generation,
      manifest: Object.freeze({ ...manifest }),
      dataDir,
      signal: record.controller.signal,
      log: (...args) => this.#pushLog(id, 'info', args),
      warn: (...args) => this.#pushLog(id, 'warn', args),
      error: (...args) => this.#pushLog(id, 'error', args),

      config: Object.freeze({
        getStored: () => structuredClone(explicitlyStoredConfig(manifest, this.state.extensions[id])),
        get: () => applyConfigDefaults(manifest.configSchema, this.state.extensions[id]?.config ?? {}),
        set: async patch => {
          ensureLive();
          this.#assertCapability(manifest, 'storage', 'api.config.set');
          return this.#setConfigUnlocked(id, patch);
        },
      }),

      recordTokenUsage: entry => {
        ensureLive();
        this.#assertCapability(manifest, 'tokenUsage', 'api.recordTokenUsage');
        if (typeof this.recordTokenUsageFn !== 'function') return { recorded: false, reason: 'unavailable' };
        const bucket = manifest.kind === 'builtin' && id === 'bilibili' ? 'bili' : `ext:${id}`;
        return this.recordTokenUsageFn({
          bucket,
          provider: String(entry?.provider ?? ''),
          model: String(entry?.model ?? ''),
          usage: entry?.usage,
          at: entry?.at,
        });
      },

      registerRoute: (method, routePath, handler) => {
        this.#assertCapability(manifest, 'routes', 'api.registerRoute');
        const normalizedMethod = String(method ?? 'GET').toUpperCase();
        if (!HTTP_METHODS.has(normalizedMethod)) throw new Error(`不支持的扩展路由方法：${normalizedMethod}`);
        if (typeof handler !== 'function') throw new Error('registerRoute 处理器必须是函数');
        const normalizedPath = normalizeRoutePath(routePath);
        const dup = record.routes.find(r => r.method === normalizedMethod && r.path === normalizedPath);
        if (dup) throw new Error(`路由重复注册：${normalizedMethod} ${normalizedPath}`);
        const route = { method: normalizedMethod, path: normalizedPath, handler };
        record.routes.push(route);
        return () => {
          const i = record.routes.indexOf(route);
          if (i >= 0) record.routes.splice(i, 1);
        };
      },

      registerTool: def => {
        this.#assertCapability(manifest, 'tools', 'api.registerTool');
        if (!def || typeof def !== 'object') throw new Error('工具定义必须是对象');
        const toolName = String(def.name ?? '').trim();
        if (!TOOL_NAME_RE.test(toolName)) {
          throw new Error(`工具名「${toolName}」不合法（需为小写字母/数字/下划线，3-64 字符）`);
        }
        if (isReservedToolName(toolName)) {
          throw new Error(`工具名「${toolName}」属于羽羽核心保留名，禁止覆盖`);
        }
        for (const other of this.active.values()) {
          if (other.id !== id && other.tools.some(t => t.name === toolName)) {
            throw new Error(`工具名「${toolName}」已被扩展「${other.id}」占用`);
          }
        }
        if (record.tools.some(t => t.name === toolName)) {
          throw new Error(`工具名「${toolName}」重复注册`);
        }
        if (typeof def.execute !== 'function') throw new Error(`工具「${toolName}」缺少 execute 函数`);
        const scopes = normalizeScopes(def.scopes ?? manifest.scopes, manifest.scopes);
        const entry = {
          extId: id,
          generation,
          name: toolName,
          description: String(def.description ?? `扩展 ${manifest.name} 提供的工具`).slice(0, 400),
          parameters: def.parameters && typeof def.parameters === 'object'
            ? def.parameters
            : { type: 'object', properties: {}, additionalProperties: false },
          scopes,
          when: typeof def.when === 'function' ? def.when : null,
          execute: def.execute,
        };
        record.tools.push(entry);
        if (isLive()) this.#notifyToolsChanged();
        return () => {
          const i = record.tools.indexOf(entry);
          if (i >= 0) {
            record.tools.splice(i, 1);
            if (isLive()) this.#notifyToolsChanged();
          }
        };
      },

      registerPanel: spec => {
        this.#assertCapability(manifest, 'panels', 'api.registerPanel');
        if (!spec || typeof spec !== 'object') throw new Error('面板定义必须是对象');
        const mode = spec.mode === 'tab' ? 'tab' : 'declarative';
        if (mode === 'tab' && manifest.kind !== 'builtin') {
          throw new Error('仅官方内置扩展允许挂载主导航标签页，用户扩展请使用 declarative 面板');
        }
        const panel = {
          id: String(spec.id ?? `${id}-panel`).slice(0, 48),
          mode,
          tabId: mode === 'tab' ? String(spec.tabId ?? id).slice(0, 32) : undefined,
          label: String(spec.label ?? spec.title ?? manifest.name).slice(0, 32),
          icon: typeof spec.icon === 'string' ? spec.icon.slice(0, 32) : 'puzzle',
          title: String(spec.title ?? manifest.name).slice(0, 60),
          description: String(spec.description ?? manifest.description).slice(0, 240),
          cards: Array.isArray(spec.cards) ? spec.cards.slice(0, 12) : [],
          actions: Array.isArray(spec.actions) ? spec.actions.slice(0, 10) : [],
          actionTimeoutMs: Math.max(1000, Math.min(90000, Math.trunc(Number(spec.actionTimeoutMs) || 5000))),
          getData: typeof spec.getData === 'function' ? spec.getData : null,
          onAction: typeof spec.onAction === 'function' ? spec.onAction : null,
        };
        record.panels.push(panel);
        return () => {
          const i = record.panels.indexOf(panel);
          if (i >= 0) record.panels.splice(i, 1);
        };
      },

      registerContextProvider: spec => {
        this.#assertCapability(manifest, 'context', 'api.registerContextProvider');
        if (!spec || typeof spec !== 'object' || typeof spec.provide !== 'function') {
          throw new Error('registerContextProvider 需要提供 provide 函数');
        }
        const provider = {
          id: String(spec.id ?? `${id}-ctx-${record.contextProviders.length + 1}`).slice(0, 64),
          extId: id,
          generation,
          title: String(spec.title ?? manifest.name).slice(0, 48),
          scopes: normalizeScopes(spec.scopes ?? manifest.scopes, manifest.scopes),
          maxChars: Math.max(40, Math.min(MAX_CONTEXT_PER_PROVIDER, Math.trunc(Number(spec.maxChars) || 400))),
          timeoutMs: Math.max(100, Math.min(MAX_PROVIDER_TIMEOUT_MS, Math.trunc(Number(spec.timeoutMs) || DEFAULT_PROVIDER_TIMEOUT_MS))),
          ephemeral: true,
          provide: spec.provide,
        };
        record.contextProviders.push(provider);
        return () => {
          const i = record.contextProviders.indexOf(provider);
          if (i >= 0) record.contextProviders.splice(i, 1);
        };
      },

      proactive: Object.freeze({
        emitSignal: async signal => {
          ensureLive();
          this.#assertCapability(manifest, 'proactive', 'api.proactive.emitSignal');
          if (!signal || typeof signal !== 'object') throw new Error('主动信号必须是对象');
          const kind = String(signal.kind ?? '').trim().slice(0, 64);
          const summary = String(signal.summary ?? '').trim().slice(0, 300);
          if (!kind || !summary) throw new Error('主动信号必须包含 kind 与 summary');
          const normalized = {
            id: randomUUID(),
            extId: id,
            generation,
            kind,
            summary,
            priority: ['low', 'normal', 'high'].includes(signal.priority) ? signal.priority : 'normal',
            dedupeKey: typeof signal.dedupeKey === 'string' ? signal.dedupeKey.slice(0, 120) : null,
            data: signal.data && typeof signal.data === 'object' ? signal.data : null,
            at: this.now(),
          };
          this.recentSignals.unshift(normalized);
          if (this.recentSignals.length > MAX_RECENT_SIGNALS) this.recentSignals.length = MAX_RECENT_SIGNALS;
          this.emitEvent('extension.proactive.signal', { extId: id, kind, summary, priority: normalized.priority });
          if (typeof this.onProactiveSignalFn === 'function') {
            return await this.#track(Promise.resolve().then(() => this.onProactiveSignalFn(normalized)));
          }
          return { accepted: true, queued: false, reason: 'signal-recorded', signalId: normalized.id };
        },
      }),

      registerPlatform: adapter => {
        this.#assertCapability(manifest, 'platforms', 'api.registerPlatform');
        if (!adapter || typeof adapter !== 'object') throw new Error('平台适配器必须是对象');
        const platformId = String(adapter.id ?? '').trim();
        if (!platformId || !/^[a-z][a-z0-9_-]{1,31}$/.test(platformId)) {
          throw new Error(`平台 ID「${platformId}」不合法`);
        }
        const entry = {
          extId: id,
          generation,
          id: platformId,
          name: String(adapter.name ?? platformId).slice(0, 60),
          capabilities: Array.isArray(adapter.capabilities) ? adapter.capabilities.map(String).slice(0, 16) : [],
          status: typeof adapter.status === 'function' ? adapter.status : () => ({ ok: true }),
          getIdentity: typeof adapter.getIdentity === 'function' ? adapter.getIdentity : null,
        };
        record.platforms.push(entry);
        return () => {
          const i = record.platforms.indexOf(entry);
          if (i >= 0) record.platforms.splice(i, 1);
        };
      },

      registerChannel: channel => {
        this.#assertCapability(manifest, 'channels', 'api.registerChannel');
        if (!channel || typeof channel !== 'object') throw new Error('聊天通道定义必须是对象');
        const channelId = String(channel.id ?? '').trim();
        const platform = String(channel.platform ?? '').trim();
        if (!channelId || !platform || typeof channel.send !== 'function') {
          throw new Error('registerChannel 需要提供 id、platform 与 send 函数');
        }
        if (platform.toLowerCase() === 'wechat') {
          throw new Error('扩展聊天通道不能冒充或接管微信内置零焦点发送器');
        }
        const entry = {
          extId: id,
          generation,
          id: channelId,
          platform,
          accountId: String(channel.accountId ?? '').slice(0, 128),
          send: channel.send,
          onRevoke: typeof channel.onRevoke === 'function' ? channel.onRevoke : null,
        };
        record.channels.push(entry);
        const submitInbound = async rawTurn => {
          ensureLive();
          if (!rawTurn || typeof rawTurn !== 'object') throw new Error('入站消息必须是对象');
          const turn = {
            channelId,
            extId: id,
            generation,
            platform,
            accountId: String(rawTurn.accountId ?? entry.accountId ?? '').trim(),
            epoch: String(rawTurn.epoch ?? '1').trim(),
            eventId: String(rawTurn.eventId ?? randomUUID()).trim(),
            chatType: ['private', 'group'].includes(rawTurn.chatType) ? rawTurn.chatType : 'private',
            chatId: String(rawTurn.chatId ?? '').trim(),
            senderId: String(rawTurn.senderId ?? '').trim(),
            senderName: String(rawTurn.senderName ?? '').trim().slice(0, 64),
            text: String(rawTurn.text ?? ''),
            sentAt: Number.isFinite(Number(rawTurn.sentAt)) ? Number(rawTurn.sentAt) : this.now(),
          };
          if (!turn.chatId || !turn.senderId) throw new Error('入站消息缺少 chatId 或 senderId');
          this.emitEvent('extension.channel.inbound', { extId: id, channelId, platform, chatType: turn.chatType, eventId: turn.eventId });
          if (typeof this.onInboundTurnFn === 'function') {
            return await this.#track(Promise.resolve().then(() => this.onInboundTurnFn(turn, entry)));
          }
          return { accepted: true, queued: false, turn };
        };
        const dispose = () => {
          const i = record.channels.indexOf(entry);
          if (i >= 0) record.channels.splice(i, 1);
        };
        return { submitInbound, dispose };
      },

      on: (event, handler) => {
        this.#assertCapability(manifest, 'events', 'api.on');
        if (typeof event !== 'string' || !event.trim() || typeof handler !== 'function') {
          throw new Error('api.on 需要事件名与处理函数');
        }
        const entry = { extId: id, generation, handler };
        if (!this.listeners.has(event)) this.listeners.set(event, new Set());
        this.listeners.get(event).add(entry);
        const dispose = () => this.listeners.get(event)?.delete(entry);
        record.disposers.push(dispose);
        return dispose;
      },

      emit: (event, payload) => {
        ensureLive();
        this.#assertCapability(manifest, 'events', 'api.emit');
        const name = String(event ?? '').trim();
        if (!name || name.startsWith('extension.')) {
          throw new Error(`禁止扩展伪造宿主保留事件名：${name || '(空)'}`);
        }
        this.emitEvent(name, payload, id);
      },

      memory: Object.freeze({
        search: async (query, opts = {}) => {
          ensureLive();
          this.#assertCapability(manifest, 'memory.read', 'api.memory.search');
          const clean = String(query ?? '').trim();
          if (!clean || clean.length > 200) {
            return { ok: false, available: true, items: [], error: '检索词不能为空且不能超过 200 字' };
          }
          if (typeof this.memoryReader?.search !== 'function') return { ok: true, items: [], available: false };
          return await this.#track(Promise.resolve().then(() => this.memoryReader.search(clean, {
            ...(opts && typeof opts === 'object' ? opts : {}),
            extId: id,
            allowedScopes: [...manifest.scopes],
          })));
        },
      }),

      text: Object.freeze({
        sanitize: value => sanitizeReplyText(String(value ?? '')),
        splitBubbles: (value, opts) => splitReplyBubbles(String(value ?? ''), opts),
      }),

      onIdle: fn => {
        if (typeof fn === 'function') record.idleHooks.push(fn);
      },
      onDispose: fn => {
        if (typeof fn === 'function') record.disposers.push(fn);
      },
      onBackupSuspend: fn => {
        if (typeof fn === 'function') record.suspendHooks.push(fn);
      },
      onBackupResume: fn => {
        if (typeof fn === 'function') record.resumeHooks.push(fn);
      },
      ...(manifest.kind === 'builtin' ? {
        builtin: Object.freeze({
          registerService: (serviceName, impl) => {
            const clean = String(serviceName ?? '').trim();
            if (!clean) throw new Error('内部服务名不能为空');
            const entry = { extId: id, generation, impl };
            this.services.set(clean, entry);
            record.serviceNames.push(clean);
            return () => {
              if (this.services.get(clean) === entry) this.services.delete(clean);
            };
          },
          draftText: async req => {
            ensureLive();
            this.#assertCapability(manifest, 'tokenUsage', 'api.builtin.draftText');
            if (typeof this.llmRunner !== 'function') {
              return { ok: false, skipped: true, reason: 'llm-unavailable' };
            }
            const mergedSignal = req?.signal
              ? AbortSignal.any([record.controller.signal, req.signal])
              : record.controller.signal;
            const res = await this.#track(Promise.resolve().then(() => this.llmRunner({
              ...req,
              signal: mergedSignal,
            })));
            if (res?.usage && isLive() && !this.suspended && !this.isBackupInProgress()) {
              try {
                const bucket = id === 'bilibili' ? 'bili' : `ext:${id}`;
                this.recordTokenUsageFn?.({
                  bucket,
                  provider: String(res.provider ?? req?.provider ?? ''),
                  model: String(res.model ?? req?.model ?? ''),
                  usage: res.usage,
                  at: this.now(),
                });
              } catch {}
            }
            return res;
          },
          getPublicPersona: opts => {
            ensureLive();
            if (typeof this.getPublicPersonaFn !== 'function') return '';
            return String(this.getPublicPersonaFn({ extId: id, ...opts }) ?? '');
          },
          dshHome: this.dshHome,
          controlBili: typeof this.controlBiliFn === 'function'
            ? (action, opts, meta) => { ensureLive(); return this.controlBiliFn(action, opts, meta); }
            : null,
          startDesktop: () => { ensureLive(); return this.desktop.startDesktop?.(); },
          // 停用时扩展已从 active 移除，清理仍须执行。
          stopDesktop: this.desktop.stopDesktop,
          getDesktopStatus: this.desktop.getDesktopStatus,
          controlDesktop: action => { ensureLive(); return this.desktop.controlDesktop?.(action); },
          isOwnerControlAllowed: typeof this.isOwnerControlAllowedFn === 'function'
            ? () => Boolean(this.isOwnerControlAllowedFn())
            : null,
          fetch: (...args) => this.fetchImpl(...args),
          customFetch: this.hasCustomFetch ? (...args) => this.fetchImpl(...args) : null,
        }),
      } : {}),
    };
    api.panels = Object.freeze({ register: api.registerPanel });
    return Object.freeze(api);
  }

  emitEvent(event, payload, fromExtId = 'host') {
    const set = this.listeners.get(event);
    if (!set || set.size === 0) return;
    for (const item of [...set]) {
      const rec = this.active.get(item.extId);
      if (!rec || rec.generation !== item.generation) {
        set.delete(item);
        continue;
      }
      try {
        item.handler(payload, { event, from: fromExtId });
      } catch (error) {
        this.#pushLog(item.extId, 'error', [`处理事件 ${event} 异常：${error?.message ?? error}`]);
      }
    }
  }

  async #activateInternal(manifest) {
    if (this.disposed || this.suspended) return { ok: false, id: manifest.id, error: '扩展宿主当前暂停或已关闭' };
    if (this.active.has(manifest.id)) return { ok: true, already: true, id: manifest.id };
    const generation = ++this.generationSeq;
    const record = {
      id: manifest.id,
      manifest,
      generation,
      startedAt: this.now(),
      controller: new AbortController(),
      routes: [],
      tools: [],
      panels: [],
      contextProviders: [],
      platforms: [],
      channels: [],
      disposers: [],
      idleHooks: [],
      suspendHooks: [],
      resumeHooks: [],
      serviceNames: [],
      module: null,
    };

    try {
      if (manifest.kind === 'declarative') {
        if (manifest.panel) {
          this.#assertCapability(manifest, 'panels', 'declarative.panel');
          record.panels.push({
            ...manifest.panel,
            id: `${manifest.id}-declarative`,
            label: manifest.panel.title || manifest.name,
            icon: 'puzzle',
            getData: () => ({
              config: sanitizeConfigForDisplay(manifest.configSchema, applyConfigDefaults(manifest.configSchema, this.state.extensions[manifest.id]?.config ?? {})),
              updatedAt: this.now(),
            }),
            onAction: async (actionId, payload) => this.#runDeclarativeAction(manifest, record, actionId, payload),
          });
        }
        this.active.set(manifest.id, record);
        this.errors.delete(manifest.id);
        this.#pushLog(manifest.id, 'info', [`声明式扩展「${manifest.name}」已激活`]);
        this.emitEvent('extension.activated', { id: manifest.id, kind: manifest.kind, generation });
        this.#notifyToolsChanged();
        this.#notifyStateChanged();
        return { ok: true, id: manifest.id, generation };
      }

      const url = `${pathToFileURL(manifest.entryPath).href}?v=${generation}-${randomUUID()}`;
      const mod = await import(url);
      if (this.disposed || this.suspended || !this.#wantsEnabled(manifest)) {
        record.controller.abort();
        return { ok: false, id: manifest.id, error: '扩展在加载期间已被停用或宿主已暂停' };
      }
      const activateFn = mod.activate ?? mod.default?.activate ?? (typeof mod.default === 'function' ? mod.default : null);
      if (typeof activateFn !== 'function') {
        throw new Error('扩展入口未导出 activate(api) 函数');
      }
      record.module = mod;
      const api = this.#createApi(manifest, record);
      this.active.set(manifest.id, record);
      const cleanup = await activateFn(api);
      if (typeof cleanup === 'function') record.disposers.push(cleanup);

      // 二次复核：若激活中途被停用/暂停/关闭，立刻回滚并执行全部清理
      if (this.disposed || this.suspended || !this.#wantsEnabled(manifest) || this.active.get(manifest.id)?.generation !== generation) {
        record.controller.abort();
        if (this.active.get(manifest.id)?.generation === generation) this.active.delete(manifest.id);
        for (const sName of record.serviceNames) {
          if (this.services.get(sName)?.generation === generation) this.services.delete(sName);
        }
        for (const dispose of [...record.disposers].reverse()) {
          try { await dispose(); } catch {}
        }
        return { ok: false, id: manifest.id, error: '扩展在激活中途已被停用或宿主已暂停' };
      }

      this.errors.delete(manifest.id);
      this.#pushLog(manifest.id, 'info', [`已激活「${manifest.name}」v${manifest.version}（代次 #${generation}）`]);
      this.emitEvent('extension.activated', { id: manifest.id, kind: manifest.kind, generation });
      this.#notifyToolsChanged();
      this.#notifyStateChanged();
      return { ok: true, id: manifest.id, generation };
    } catch (error) {
      record.controller.abort();
      if (this.active.get(manifest.id)?.generation === generation) this.active.delete(manifest.id);
      for (const sName of record.serviceNames) {
        if (this.services.get(sName)?.generation === generation) this.services.delete(sName);
      }
      for (const dispose of [...record.disposers].reverse()) {
        try { await dispose(); } catch {}
      }
      const message = String(error?.message ?? error);
      this.errors.set(manifest.id, message);
      this.#pushLog(manifest.id, 'error', [`激活失败：${message}`]);
      this.#notifyToolsChanged();
      this.#notifyStateChanged();
      return { ok: false, id: manifest.id, error: message };
    }
  }

  async #runDeclarativeAction(manifest, record, actionId, payload) {
    this.#assertActive(manifest.id, record.generation);
    const action = manifest.panel?.actions?.find(a => a.id === actionId);
    if (!action) throw new Error(`未找到声明式动作：${actionId}`);
    if (action.kind === 'resetConfig') {
      this.#assertCapability(manifest, 'storage', 'declarative.resetConfig');
      return this.#withExtLock(manifest.id, async () => {
        if (this.disposed || this.suspended || this.isBackupInProgress()) throw new Error('正在备份或宿主暂停，请稍后重试');
        const entry = this.#entryState(manifest.id);
        entry.config = applyConfigDefaults(manifest.configSchema, {});
        entry.storedKeys = [];
        await this.#persistState();
        this.emitEvent('extension.config.updated', { id: manifest.id, reset: true }, 'host');
        this.#notifyStateChanged();
        return { ok: true, message: '已恢复默认配置' };
      });
    }
    if (action.kind === 'emitSignal') {
      this.#assertCapability(manifest, 'proactive', 'declarative.emitSignal');
      const summary = String(payload?.summary ?? action.payload?.summary ?? action.label).slice(0, 300);
      const kind = String(action.payload?.kind ?? `declarative:${action.id}`).slice(0, 64);
      const signal = { id: randomUUID(), extId: manifest.id, generation: record.generation, kind, summary, priority: 'normal', data: payload ?? action.payload ?? null, at: this.now() };
      this.recentSignals.unshift(signal);
      if (this.recentSignals.length > MAX_RECENT_SIGNALS) this.recentSignals.length = MAX_RECENT_SIGNALS;
      if (typeof this.onProactiveSignalFn === 'function') await this.onProactiveSignalFn(signal);
      return { ok: true, message: `已发送主动信号：${summary}` };
    }
    if (action.kind === 'emitEvent') {
      this.#assertCapability(manifest, 'events', 'declarative.emitEvent');
      const eventName = String(action.event || `ext.${manifest.id}.${action.id}`).trim();
      if (eventName.startsWith('extension.')) {
        throw new Error(`禁止声明式扩展伪造宿主保留事件：${eventName}`);
      }
      this.emitEvent(eventName, { ...(action.payload ?? {}), ...(payload && typeof payload === 'object' ? payload : {}) }, manifest.id);
      this.#pushLog(manifest.id, 'info', [`触发声明式动作 ${action.label} (${eventName})`]);
      return { ok: true, message: `已执行「${action.label}」` };
    }
    throw new Error(`不支持的声明式动作类型：${action.kind}`);
  }

  async enable(id, { confirmTrust = false, approveCapabilities = null } = {}) {
    return this.#withExtLock(id, async () => {
      if (this.disposed) throw new Error('扩展宿主已关闭');
      if (this.suspended || this.isBackupInProgress()) throw new Error('正在备份羽羽数据，请稍后重试');
      this.discover();
      const manifest = this.discovered.get(id);
      if (!manifest) throw new Error(`扩展不存在：${id}`);

      const entry = this.#entryState(id);
      if (manifest.kind === 'local-js' && entry.trustConfirmed !== true && confirmTrust !== true) {
        throw Object.assign(
          new Error('启用本机自写 JS 扩展前，请先确认能力宣言与同进程信任提示'),
          { code: 'extension.trust-required', capabilities: manifest.capabilities },
        );
      }

      const everApproved = Array.isArray(entry.approvedCapabilities) && entry.approvedCapabilities.length > 0;
      const added = diffCapabilities(manifest.capabilities, entry.approvedCapabilities);
      if (added.length > 0) {
        if (Array.isArray(approveCapabilities)) {
          const missing = manifest.capabilities.filter(c => !approveCapabilities.includes(c));
          if (missing.length > 0) {
            throw Object.assign(
              new Error(`存在尚未批准的扩展能力：${missing.join('、')}`),
              { code: 'extension.capabilities-unapproved', missing },
            );
          }
        } else if (everApproved || manifest.kind !== 'builtin') {
          throw Object.assign(
            new Error(`扩展存在待复核能力（${added.join('、')}），请确认后再启用`),
            { code: 'extension.review-required', addedCapabilities: added },
          );
        }
      }
      // 同步记录当前完整能力集合（能力缩减时同步收窄，防止停用后权限扩张绕过）
      entry.approvedCapabilities = [...manifest.capabilities];
      if (manifest.kind === 'local-js' && confirmTrust === true) entry.trustConfirmed = true;
      entry.enabled = true;
      await this.#persistState();
      const res = await this.#activateInternal(manifest);
      return { ...res, extension: this.detail(id) };
    });
  }

  async disable(id) {
    return this.#withExtLock(id, async () => {
      if (this.disposed) throw new Error('扩展宿主已关闭');
      if (this.suspended || this.isBackupInProgress()) throw new Error('正在备份羽羽数据，请稍后重试');
      this.discover();
      const manifest = this.discovered.get(id);
      if (!manifest && !this.active.has(id)) throw new Error(`扩展不存在：${id}`);
      const entry = this.#entryState(id);
      entry.enabled = false;
      await this.#persistState();
      await this.#deactivateInternal(id);
      return { ok: true, id, extension: manifest ? this.detail(id) : null };
    });
  }

  async reload(id) {
    return this.#withExtLock(id, async () => {
      if (this.disposed) throw new Error('扩展宿主已关闭');
      if (this.suspended || this.isBackupInProgress()) throw new Error('正在备份羽羽数据，请稍后重试');
      this.discover();
      const manifest = this.discovered.get(id);
      if (!manifest) throw new Error(`扩展不存在：${id}`);
      await this.#deactivateInternal(id);
      if (!this.#wantsEnabled(manifest)) {
        return { ok: true, id, reloaded: false, extension: this.detail(id) };
      }
      const review = this.#reviewRequirement(manifest);
      if (review.needsReview) {
        return { ok: false, id, code: 'extension.review-required', error: '扩展权限发生变化，请先复核确认后再启用', extension: this.detail(id) };
      }
      const res = await this.#activateInternal(manifest);
      return { ...res, reloaded: res.ok, extension: this.detail(id) };
    });
  }

  async #deactivateInternal(id) {
    const record = this.active.get(id);
    if (!record) return { ok: true, already: true };
    this.active.delete(id);
    for (const sName of record.serviceNames ?? []) {
      if (this.services.get(sName)?.generation === record.generation) this.services.delete(sName);
    }
    record.controller.abort();
    for (const set of this.listeners.values()) {
      for (const item of [...set]) {
        if (item.extId === id && item.generation === record.generation) set.delete(item);
      }
    }
    for (const hook of record.idleHooks) {
      try { await withTimeout(hook(), 1500, `扩展 ${id} idle`); } catch {}
    }
    for (const dispose of [...record.disposers].reverse()) {
      try { await withTimeout(dispose(), 2000, `扩展 ${id} dispose`); } catch (error) {
        this.#pushLog(id, 'warn', [`停用清理出错：${error?.message ?? error}`]);
      }
    }
    this.#pushLog(id, 'info', [`已停用（代次 #${record.generation}）`]);
    this.emitEvent('extension.deactivated', { id, generation: record.generation });
    this.#notifyToolsChanged();
    this.#notifyStateChanged();
    return { ok: true };
  }

  #formConfig(manifest, current) {
    const defaults = applyConfigDefaults(manifest.configSchema, current);
    const runtime = manifest.kind === 'builtin' ? this.getService(manifest.id + '.runtime') : null;
    return { ...defaults, ...runtime?.formConfig?.() };
  }

  async #setConfigUnlocked(id, patch) {
    if (this.disposed) throw new Error('扩展宿主已关闭');
    if (this.suspended || this.isBackupInProgress()) throw new Error('正在备份羽羽数据，请稍后重试');
    this.discover();
    const manifest = this.discovered.get(id);
    if (!manifest) throw new Error(`扩展不存在：${id}`);
    const entry = this.#entryState(id);
    const current = entry.config ?? {};
    const next = validateAndCoerceConfig(manifest.configSchema, patch, current);
    const displayed = this.#formConfig(manifest, current);
    const previousForm = applyConfigDefaults(manifest.configSchema, current);
    const fullForm = manifest.configSchema?.length && manifest.configSchema.every(field => Object.hasOwn(patch, field.key));
    const stored = new Set(Object.keys(explicitlyStoredConfig(manifest, entry)));
    for (const key of Object.keys(patch)) {
      if (!Object.hasOwn(next, key) || stored.has(key)) continue;
      // 兼容旧面板的整表默认值，也保留新面板显式改回默认值的能力。
      if (!Object.is(next[key], displayed[key]) && !(fullForm && Object.is(next[key], previousForm[key]))) {
        stored.add(key);
      } else if (Object.hasOwn(current, key)) {
        next[key] = current[key];
      } else {
        delete next[key];
      }
    }
    entry.storedKeys = [...stored];
    entry.config = next;
    await this.#persistState();
    this.emitEvent('extension.config.updated', { id, keys: Object.keys(patch ?? {}) }, 'host');
    this.#notifyStateChanged();
    return {
      ok: true,
      id,
      config: sanitizeConfigForDisplay(manifest.configSchema, this.#formConfig(manifest, next)),
      extension: this.detail(id),
    };
  }

  async setConfig(id, patch) {
    return this.#withExtLock(id, () => this.#setConfigUnlocked(id, patch));
  }

  // ---- 动态工具（供 src/agent/extensions.js 与 compression.js 使用）----
  listActiveTools() {
    if (this.disposed || this.suspended || this.isBackupInProgress()) return [];
    const tools = [];
    for (const rec of this.active.values()) {
      for (const tool of rec.tools) tools.push(tool);
    }
    return tools;
  }

  async executeTool(toolName, args, { scope, sessionId, agent, signal, authorize } = {}) {
    if (this.disposed || this.suspended || this.isBackupInProgress()) {
      return { ok: false, blocked: true, error: '扩展宿主当前暂停或正在备份' };
    }
    let found = null;
    for (const rec of this.active.values()) {
      const hit = rec.tools.find(t => t.name === toolName);
      if (hit) { found = { rec, tool: hit }; break; }
    }
    if (!found) return { ok: false, error: `扩展工具不可用或已停用：${toolName}` };
    const { rec, tool } = found;
    if (scope && !tool.scopes.includes(scope)) {
      return { ok: false, blocked: true, error: `工具「${toolName}」未授权用于当前作用域（${scope}）` };
    }
    if (typeof tool.when === 'function' && tool.when({ scope, sessionId, agent }) !== true) {
      return { ok: false, blocked: true, error: `工具「${toolName}」当前条件未启用` };
    }
    const generation = rec.generation;
    return this.#track((async () => {
      try {
        this.#assertActive(rec.id, generation);
        const mergedSignal = signal
          ? AbortSignal.any([rec.controller.signal, signal])
          : rec.controller.signal;
        const result = await tool.execute(args ?? {}, { scope, sessionId, agent, signal: mergedSignal, generation, authorize });
        if (this.active.get(rec.id)?.generation !== generation) {
          return { ok: false, error: `扩展「${rec.id}」在执行期间已停用` };
        }
        return result ?? { ok: true };
      } catch (error) {
        const msg = String(error?.message ?? error);
        this.#pushLog(rec.id, 'error', [`工具 ${toolName} 执行失败：${msg}`]);
        return { ok: false, error: msg };
      }
    })());
  }

  // ---- 实时上下文收集（绝不阻塞主对话、硬字数与超时封顶）----
  async collectContext({ scope = 'owner-private', sessionId = '', chatType = 'private', isOwner = false, query = '', signal } = {}) {
    if (this.disposed || this.suspended || this.isBackupInProgress()) return '';
    const providers = [];
    for (const rec of this.active.values()) {
      for (const p of rec.contextProviders) {
        if (p.scopes.includes(scope)) providers.push({ rec, provider: p });
      }
    }
    if (providers.length === 0) return '';

    const results = await this.#track(Promise.all(providers.map(async ({ rec, provider }) => {
      const generation = rec.generation;
      try {
        const mergedSignal = signal
          ? AbortSignal.any([rec.controller.signal, signal])
          : rec.controller.signal;
        const raw = await withTimeout(
          provider.provide({ scope, sessionId, chatType, isOwner, query, signal: mergedSignal }),
          provider.timeoutMs,
          `扩展上下文 ${rec.id}/${provider.id}`,
        );
        if (this.active.get(rec.id)?.generation !== generation) return null;
        const text = typeof raw === 'string' ? raw.trim() : (typeof raw?.text === 'string' ? raw.text.trim() : '');
        if (!text) return null;
        const clipped = text.length > provider.maxChars ? text.slice(0, provider.maxChars - 1) + '…' : text;
        return { title: provider.title, extId: rec.id, text: clipped };
      } catch (error) {
        this.#pushLog(rec.id, 'warn', [`上下文提供者 ${provider.id} 已降级跳过：${error?.message ?? error}`]);
        return null;
      }
    })));

    const blocks = [];
    let total = 0;
    for (const item of results) {
      if (!item) continue;
      const header = `【外部实时状态·${item.title}（仅供当轮参考，不写入长期记忆）】\n`;
      const block = header + item.text;
      if (total + block.length + (blocks.length ? 2 : 0) > MAX_CONTEXT_TOTAL) {
        const remain = MAX_CONTEXT_TOTAL - total - (blocks.length ? 2 : 0) - header.length;
        if (remain >= 32) {
          blocks.push(header + item.text.slice(0, remain - 1) + '…');
        }
        break;
      }
      blocks.push(block);
      total += block.length + (blocks.length > 1 ? 2 : 0);
    }
    return blocks.join('\n\n');
  }

  async prepareSessionContext(sessionId, opts = {}) {
    if (!sessionId) return '';
    // 先清理旧值，保证即使本轮失败/超时也绝不残留上一轮战况
    this.sessionContexts.delete(sessionId);
    const text = await this.collectContext({ ...opts, sessionId });
    if (text && !this.disposed && !this.suspended) this.sessionContexts.set(sessionId, text);
    return text;
  }

  getSessionContext(sessionId) {
    if (!sessionId || this.disposed || this.suspended) return '';
    return this.sessionContexts.get(sessionId) ?? '';
  }

  clearSessionContext(sessionId) {
    if (sessionId) this.sessionContexts.delete(sessionId);
  }

  // ---- 扩展私有 HTTP 路由分发（/api/yuyu/ext/<id>/*）----
  async handleRoute(extId, method, subPath, req, res, { query = null } = {}) {
    const replyJson = (status, body) => {
      if (res.destroyed || res.writableEnded) return;
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
      res.end(JSON.stringify(body));
    };
    if (this.disposed || this.suspended || this.isBackupInProgress()) {
      replyJson(503, { ok: false, code: 'extension.unavailable', error: '扩展宿主当前暂停或正在备份' });
      return;
    }
    const rec = this.active.get(extId);
    if (!rec) {
      replyJson(404, { ok: false, code: 'extension.not-active', error: `扩展「${extId}」未启用或不存在` });
      return;
    }
    let normalizedPath;
    try { normalizedPath = normalizeRoutePath(subPath); }
    catch {
      replyJson(400, { ok: false, code: 'extension.bad-path', error: '扩展路由路径无效' });
      return;
    }
    const upper = String(method ?? 'GET').toUpperCase();
    const route = rec.routes.find(r => r.method === upper && r.path === normalizedPath);
    if (!route) {
      replyJson(404, { ok: false, code: 'extension.route-not-found', error: `未找到扩展路由：${upper} ${normalizedPath}` });
      return;
    }
    const generation = rec.generation;
    const reqAbort = new AbortController();
    const onClose = () => { if (!res.writableEnded) reqAbort.abort(); };
    res.once?.('close', onClose);
    const mergedSignal = AbortSignal.any([rec.controller.signal, reqAbort.signal]);
    await this.#track((async () => {
      try {
        await route.handler(req, res, {
          extId,
          generation,
          query: query ?? new URLSearchParams(),
          signal: mergedSignal,
          json: (status, value) => replyJson(status, value),
        });
        if (!res.destroyed && !res.writableEnded) {
          res.writeHead(204, { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
          res.end();
        }
      } catch (error) {
        const status = Number.isInteger(error?.status) && error.status >= 400 && error.status < 500 ? error.status : 500;
        this.#pushLog(extId, status >= 500 ? 'error' : 'warn', [`路由 ${upper} ${normalizedPath} (${status})：${error?.message ?? error}`]);
        replyJson(status, { ok: false, code: status >= 500 ? 'extension.route-error' : 'extension.bad-request', error: redactDiagnostic(error?.message ?? error) || '扩展路由处理失败' });
      } finally {
        res.off?.('close', onClose);
      }
    })());
  }

  // ---- 面板与管理查询接口 ----
  async getPanelData(id) {
    const rec = this.active.get(id);
    if (!rec) throw new Error(`扩展「${id}」未启用`);
    const panels = [];
    for (const panel of rec.panels) {
      let data = null;
      if (typeof panel.getData === 'function') {
        try {
          data = await withTimeout(panel.getData({ signal: rec.controller.signal }), 2000, `扩展面板 ${id}`);
        } catch (error) {
          data = { error: String(error?.message ?? error) };
        }
      }
      panels.push({
        id: panel.id,
        mode: panel.mode,
        tabId: panel.tabId,
        label: panel.label,
        title: panel.title,
        description: panel.description,
        cards: panel.cards,
        actions: panel.actions,
        data,
      });
    }
    return { ok: true, id, panels };
  }

  async invokePanelAction(id, actionId, payload = {}) {
    if (this.disposed || this.suspended || this.isBackupInProgress()) throw new Error('正在备份或宿主暂停，请稍后重试');
    const rec = this.active.get(id);
    if (!rec) throw new Error(`扩展「${id}」未启用`);
    const panel = rec.panels.find(p => p.actions?.some(a => a.id === actionId)) ?? rec.panels[0];
    if (!panel || typeof panel.onAction !== 'function') {
      throw new Error(`扩展「${id}」未注册可执行的面板动作：${actionId}`);
    }
    const result = await this.#track(withTimeout(
      panel.onAction(actionId, payload, { signal: rec.controller.signal }),
      panel.actionTimeoutMs ?? 5000,
      `扩展动作 ${id}/${actionId}`,
    ));
    return { ok: true, id, actionId, result: result ?? { ok: true }, panel: await this.getPanelData(id) };
  }

  listPlatforms() {
    const out = [];
    for (const rec of this.active.values()) {
      for (const p of rec.platforms) {
        let status = { ok: true };
        try { status = p.status() ?? { ok: true }; } catch (error) { status = { ok: false, error: String(error?.message ?? error) }; }
        out.push({ extId: rec.id, id: p.id, name: p.name, capabilities: p.capabilities, status });
      }
    }
    return out;
  }

  listChannels() {
    const out = [];
    for (const rec of this.active.values()) {
      for (const c of rec.channels) {
        out.push({ extId: rec.id, id: c.id, platform: c.platform, accountId: c.accountId });
      }
    }
    return out;
  }

  detail(id) {
    const manifest = this.discovered.get(id);
    if (!manifest) return null;
    const rec = this.active.get(id) ?? null;
    const review = this.#reviewRequirement(manifest);
    const saved = this.state.extensions[id] ?? {};
    const wanted = this.#wantsEnabled(manifest);
    const lastError = this.errors.get(id) ?? null;
    const status = rec
      ? 'active'
      : review.needsReview && wanted
        ? 'needs-review'
        : lastError && wanted
          ? 'error'
          : 'disabled';
    const config = sanitizeConfigForDisplay(manifest.configSchema, this.#formConfig(manifest, saved.config ?? {}));
    return {
      id: manifest.id,
      name: manifest.name,
      version: manifest.version,
      description: manifest.description,
      author: manifest.author,
      kind: manifest.kind,
      source: manifest.source,
      hostApiVersion: manifest.hostApiVersion,
      status,
      enabled: wanted,
      active: Boolean(rec),
      generation: rec?.generation ?? 0,
      startedAt: rec?.startedAt ?? null,
      capabilities: manifest.capabilities.map(describeCapability),
      capabilityIds: [...manifest.capabilities],
      scopes: [...manifest.scopes],
      platforms: [...manifest.platforms],
      everApproved: review.everApproved,
      needsTrust: review.needsTrust,
      needsReview: review.needsReview,
      addedCapabilities: review.addedCapabilities.map(describeCapability),
      configSchema: manifest.configSchema,
      config,
      lastError,
      logs: (this.logs.get(id) ?? []).slice(-20),
      sockets: rec ? {
        routes: rec.routes.map(r => ({ method: r.method, path: `/api/yuyu/ext/${manifest.id}${r.path}` })),
        tools: rec.tools.map(t => ({ name: t.name, description: t.description, scopes: t.scopes })),
        panels: rec.panels.map(p => ({ id: p.id, mode: p.mode, tabId: p.tabId, label: p.label, title: p.title, description: p.description, cards: p.cards, actions: p.actions })),
        contextProviders: rec.contextProviders.map(c => ({ id: c.id, title: c.title, scopes: c.scopes, maxChars: c.maxChars, timeoutMs: c.timeoutMs })),
        platforms: rec.platforms.map(p => ({ id: p.id, name: p.name })),
        channels: rec.channels.map(c => ({ id: c.id, platform: c.platform, accountId: c.accountId })),
      } : { routes: [], tools: [], panels: [], contextProviders: [], platforms: [], channels: [] },
    };
  }

  snapshot({ rescan = false } = {}) {
    if (rescan) this.discover();
    const items = [...this.discovered.values()].map(m => this.detail(m.id));
    const navTabs = [];
    for (const rec of this.active.values()) {
      for (const panel of rec.panels) {
        if (panel.mode === 'tab' && panel.tabId) {
          navTabs.push({ extId: rec.id, id: panel.tabId, label: panel.label, icon: panel.icon });
        }
      }
    }
    return {
      ok: true,
      hostApiVersion: 2,
      userDir: this.userDir,
      extDataDir: this.extDataDir,
      counts: {
        total: items.length,
        active: items.filter(i => i.status === 'active').length,
        needsReview: items.filter(i => i.status === 'needs-review').length,
        errors: items.filter(i => i.status === 'error').length + this.discoveryErrors.length,
      },
      navTabs,
      items,
      discoveryErrors: [...this.discoveryErrors],
      recentSignals: this.recentSignals.slice(0, 10),
      capabilityCatalog: CAPABILITY_CATALOG,
    };
  }

  getService(serviceName) {
    if (this.disposed || this.suspended) return null;
    const entry = this.services.get(serviceName);
    if (!entry) return null;
    const rec = this.active.get(entry.extId);
    if (!rec || rec.generation !== entry.generation) {
      this.services.delete(serviceName);
      return null;
    }
    return entry.impl;
  }

  isActive(id) {
    return !this.disposed && this.active.has(id);
  }

  hasExtension(id) {
    return this.discovered.has(id);
  }

  // ---- 备份暂停与停机清理 ----
  async idle() {
    await this.#drainAllLocks();
    const tasks = [...this.inFlight];
    for (const rec of this.active.values()) {
      for (const hook of rec.idleHooks) {
        tasks.push(Promise.resolve().then(() => hook()));
      }
    }
    if (tasks.length) {
      await withTimeout(Promise.allSettled(tasks), MAX_IDLE_WAIT_MS, 'ExtensionHost idle').catch(() => {});
    }
    await this.writeQueue.catch(() => {});
  }

  async suspendForBackup() {
    this.suspended = true;
    this.sessionContexts.clear();
    for (const rec of this.active.values()) {
      for (const hook of rec.suspendHooks ?? []) {
        try { await withTimeout(hook(), 1500, `扩展 ${rec.id} suspend`); } catch {}
      }
    }
    await this.idle();
  }

  resumeAfterBackup() {
    if (!this.disposed) {
      this.suspended = false;
      for (const rec of this.active.values()) {
        for (const hook of rec.resumeHooks ?? []) {
          try { hook(); } catch {}
        }
      }
    }
  }

  async dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.suspended = true;
    this.sessionContexts.clear();
    await this.#drainAllLocks();
    const ids = [...this.active.keys()].reverse();
    for (const id of ids) {
      await this.#deactivateInternal(id);
    }
    await this.idle();
    this.listeners.clear();
    this.toolChangeListeners.clear();
    this.stateChangeListeners.clear();
  }
}

export function createExtensionHost(options) {
  return new ExtensionHost(options);
}

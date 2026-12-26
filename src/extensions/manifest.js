// 羽羽扩展清单规范、能力宣言、双目录发现与路径安全校验（Extension Host v2）。
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';

export const HOST_API_VERSION = 2;
export const MANIFEST_FILE = 'manifest.json';

export const EXTENSION_KINDS = Object.freeze(['builtin', 'local-js', 'declarative']);

export const CAPABILITY_CATALOG = Object.freeze({
  storage: {
    id: 'storage',
    label: '私有数据存储',
    description: '读写扩展专属目录 ext-data/<id>/ 与扩展自身配置',
    risk: 'low',
  },
  routes: {
    id: 'routes',
    label: '局部 HTTP 接口',
    description: '在 /api/yuyu/ext/<id>/* 下挂载仅限本机回环访问的路由',
    risk: 'medium',
  },
  tools: {
    id: 'tools',
    label: '动态对话工具',
    description: '按声明的作用域向羽羽注册可供模型调用的扩展工具',
    risk: 'medium',
  },
  panels: {
    id: 'panels',
    label: '面板界面挂载',
    description: '在扩展中心展示状态卡片、操作按钮与配置表单（官方内置扩展可挂顶栏）',
    risk: 'low',
  },
  context: {
    id: 'context',
    label: '实时上下文注入',
    description: '在对话回合按需注入受字数与超时限制的瞬时上下文（不写长期记忆）',
    risk: 'low',
  },
  proactive: {
    id: 'proactive',
    label: '主动触达信号',
    description: '向羽羽提议轻量事件信号（仍受静默时段、频控与主人边界约束）',
    risk: 'medium',
  },
  platforms: {
    id: 'platforms',
    label: '平台身份注册',
    description: '向宿主登记外部平台适配器，供身份对齐与来源识别使用',
    risk: 'medium',
  },
  channels: {
    id: 'channels',
    label: '双向聊天通道',
    description: '接收外部渠道消息并走扩展自有协议回发（与微信发送器隔离）',
    risk: 'high',
  },
  events: {
    id: 'events',
    label: '脱敏事件总线',
    description: '订阅或广播宿主生命周期与扩展间脱敏事件',
    risk: 'low',
  },
  'memory.read': {
    id: 'memory.read',
    label: '受控记忆只读',
    description: '在权限与撤回边界内只读查询允许暴露的记忆摘要',
    risk: 'medium',
  },
  tokenUsage: {
    id: 'tokenUsage',
    label: 'Token 统计上报',
    description: '将扩展自身的模型消耗上报到羽羽本地统计表',
    risk: 'low',
  },
});

export const VALID_CAPABILITIES = Object.freeze(Object.keys(CAPABILITY_CATALOG));
export const VALID_SCOPES = Object.freeze(['owner-private', 'private', 'group', 'desktop', 'work']);

const ID_RE = /^[a-z][a-z0-9_-]{1,31}$/;
const FIELD_TYPES = new Set(['string', 'number', 'boolean', 'select']);
const RESERVED_TOOL_NAMES = new Set([
  'compress', 'decompress', 'search_context', 'acp_status', 'acp_cache',
]);

export function isReservedToolName(name) {
  const clean = String(name ?? '').trim();
  return RESERVED_TOOL_NAMES.has(clean) || clean.startsWith('yuyu_');
}

export function describeCapability(cap) {
  return CAPABILITY_CATALOG[cap] ?? { id: String(cap), label: String(cap), description: '未知能力', risk: 'high' };
}

export function normalizeScopes(raw, fallback = ['owner-private']) {
  if (!Array.isArray(raw) || raw.length === 0) return [...fallback];
  const out = [];
  for (const item of raw) {
    const scope = String(item ?? '').trim();
    if (!VALID_SCOPES.includes(scope)) throw new Error(`不支持的扩展作用域：${scope || '(空)'}`);
    if (!out.includes(scope)) out.push(scope);
  }
  return out;
}

function normalizeConfigSchema(raw) {
  if (!Array.isArray(raw)) return [];
  const fields = [];
  const seen = new Set();
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const key = String(item.key ?? '').trim();
    if (!key || !/^[a-zA-Z][a-zA-Z0-9_.-]{0,63}$/.test(key) || seen.has(key)) continue;
    seen.add(key);
    const type = FIELD_TYPES.has(item.type) ? item.type : 'string';
    const field = {
      key,
      label: String(item.label ?? key).slice(0, 60),
      type,
      description: String(item.description ?? '').slice(0, 200),
      placeholder: typeof item.placeholder === 'string' ? item.placeholder.slice(0, 120) : '',
      secret: item.secret === true,
    };
    if (type === 'boolean') field.default = item.default === true;
    else if (type === 'number') {
      field.default = Number.isFinite(Number(item.default)) ? Number(item.default) : 0;
      if (Number.isFinite(Number(item.min))) field.min = Number(item.min);
      if (Number.isFinite(Number(item.max))) field.max = Number(item.max);
    } else if (type === 'select') {
      field.options = Array.isArray(item.options)
        ? item.options.slice(0, 32).map(opt => (opt && typeof opt === 'object'
          ? { value: String(opt.value ?? ''), label: String(opt.label ?? opt.value ?? '').slice(0, 60) }
          : { value: String(opt), label: String(opt).slice(0, 60) }))
        : [];
      field.default = item.default != null ? String(item.default) : (field.options[0]?.value ?? '');
    } else {
      field.default = item.default != null ? String(item.default) : '';
    }
    fields.push(field);
  }
  return fields;
}

function normalizeDeclarativePanel(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const title = String(raw.title ?? '').trim().slice(0, 60);
  const description = String(raw.description ?? '').trim().slice(0, 240);
  const cards = Array.isArray(raw.cards)
    ? raw.cards.slice(0, 12).filter(c => c && typeof c === 'object').map((c, idx) => ({
      id: String(c.id ?? `card-${idx + 1}`).slice(0, 48),
      title: String(c.title ?? '').slice(0, 60),
      value: c.value != null ? String(c.value).slice(0, 120) : '',
      body: typeof c.body === 'string' ? c.body.slice(0, 400) : '',
      tone: ['ok', 'warn', 'err', 'idle'].includes(c.tone) ? c.tone : 'idle',
      configKey: typeof c.configKey === 'string' ? c.configKey.slice(0, 64) : undefined,
    }))
    : [];
  const actions = Array.isArray(raw.actions)
    ? raw.actions.slice(0, 10).filter(a => a && typeof a === 'object').map((a, idx) => ({
      id: String(a.id ?? `action-${idx + 1}`).slice(0, 48),
      label: String(a.label ?? a.id ?? '执行').slice(0, 40),
      description: String(a.description ?? '').slice(0, 140),
      kind: ['resetConfig', 'emitEvent', 'emitSignal'].includes(a.kind) ? a.kind : 'emitEvent',
      event: typeof a.event === 'string' ? a.event.slice(0, 80) : undefined,
      payload: a.payload && typeof a.payload === 'object' && !Array.isArray(a.payload) ? a.payload : undefined,
      primary: a.primary === true,
    }))
    : [];
  return { mode: 'declarative', title, description, cards, actions };
}

export function resolveSafeEntry(extDir, entry) {
  const raw = String(entry ?? 'index.js').trim();
  if (!raw || raw.includes('\0') || path.isAbsolute(raw)) {
    throw new Error(`扩展入口路径无效：${raw || '(空)'}`);
  }
  const baseReal = realpathSync(extDir);
  const candidate = path.resolve(baseReal, raw);
  const rel = path.relative(baseReal, candidate);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`扩展入口越出扩展目录：${raw}`);
  }
  if (!existsSync(candidate)) {
    throw new Error(`找不到扩展入口文件：${raw}`);
  }
  const targetReal = realpathSync(candidate);
  const relReal = path.relative(baseReal, targetReal);
  if (!relReal || relReal.startsWith('..') || path.isAbsolute(relReal)) {
    throw new Error(`扩展入口符号链接越出扩展目录：${raw}`);
  }
  return targetReal;
}

export function normalizeManifest(raw, { dirName, extDir, source }) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('manifest.json 必须是 JSON 对象');
  }
  const id = String(raw.id ?? dirName ?? '').trim();
  if (!ID_RE.test(id)) {
    throw new Error(`扩展 ID「${id}」不合法（需为 2-32 位小写字母开头的字母/数字/连字符/下划线）`);
  }
  if (dirName && id !== dirName) {
    throw new Error(`扩展 ID「${id}」与目录名「${dirName}」不一致`);
  }
  const apiVer = raw.hostApiVersion === undefined ? HOST_API_VERSION : Number(raw.hostApiVersion);
  if (!Number.isInteger(apiVer) || apiVer < 1 || apiVer > HOST_API_VERSION) {
    throw new Error(`扩展要求宿主 API v${raw.hostApiVersion}，当前仅支持 v1-v${HOST_API_VERSION}`);
  }

  let kind;
  if (raw.kind === 'declarative') {
    kind = 'declarative';
  } else if (source === 'builtin') {
    if (raw.kind !== undefined && raw.kind !== 'builtin') {
      throw new Error(`内置目录扩展 kind 不能声明为 ${raw.kind}`);
    }
    kind = 'builtin';
  } else {
    if (raw.kind === 'builtin') {
      throw new Error('用户扩展目录不能冒充 builtin 官方内置扩展');
    }
    if (raw.kind !== undefined && raw.kind !== 'local-js') {
      throw new Error(`未知扩展类型 kind：${raw.kind}`);
    }
    kind = 'local-js';
  }

  const rawCaps = Array.isArray(raw.capabilities) ? raw.capabilities : ['storage'];
  const capabilities = [];
  for (const item of rawCaps) {
    const cap = String(item ?? '').trim();
    if (!Object.hasOwn(CAPABILITY_CATALOG, cap)) {
      throw new Error(`扩展声明了未知能力：${cap || '(空)'}`);
    }
    if (!capabilities.includes(cap)) capabilities.push(cap);
  }
  capabilities.sort();

  const scopes = normalizeScopes(raw.scopes, ['owner-private']);
  const entry = kind === 'declarative' ? '' : String(raw.entry ?? 'index.js').trim();
  let entryPath = null;
  if (kind !== 'declarative') {
    entryPath = resolveSafeEntry(extDir, entry);
  }

  return {
    id,
    name: String(raw.name ?? id).trim().slice(0, 60) || id,
    version: String(raw.version ?? '0.1.0').trim().slice(0, 32) || '0.1.0',
    description: String(raw.description ?? '').trim().slice(0, 300),
    author: String(raw.author ?? (source === 'builtin' ? 'yuyu-builtin' : 'local')).trim().slice(0, 60),
    hostApiVersion: apiVer,
    kind,
    source,
    dir: extDir,
    entry,
    entryPath,
    defaultEnabled: (raw.defaultEnabled ?? raw.enabled) === true && kind === 'builtin',
    capabilities,
    scopes,
    platforms: Array.isArray(raw.platforms) ? raw.platforms.map(v => String(v).trim()).filter(Boolean).slice(0, 10) : [],
    configSchema: normalizeConfigSchema(raw.configSchema),
    panel: normalizeDeclarativePanel(raw.panel),
    requiresRestart: raw.requiresRestart === true,
  };
}

export function diffCapabilities(declared = [], approved = []) {
  const ok = new Set(Array.isArray(approved) ? approved : []);
  return declared.filter(cap => !ok.has(cap));
}

export function discoverExtensions({ builtinDir, userDir } = {}) {
  const manifests = [];
  const errors = [];
  const seen = new Map();

  const scan = (root, source) => {
    if (!root || !existsSync(root)) return;
    let entries = [];
    try {
      entries = readdirSync(root, { withFileTypes: true });
    } catch (error) {
      errors.push({ id: null, source, dir: root, error: `无法读取扩展目录：${error?.message ?? error}` });
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
      if (entry.name.startsWith('.') || entry.name.startsWith('_')) continue;
      const extDir = path.join(root, entry.name);
      const manifestFile = path.join(extDir, MANIFEST_FILE);
      if (!existsSync(manifestFile)) continue;
      try {
        const raw = JSON.parse(readFileSync(manifestFile, 'utf8'));
        const manifest = normalizeManifest(raw, { dirName: entry.name, extDir, source });
        if (seen.has(manifest.id)) {
          const existing = seen.get(manifest.id);
          errors.push({
            id: manifest.id,
            source,
            dir: extDir,
            error: `扩展 ID「${manifest.id}」与已发现的 ${existing.source} 扩展冲突，已跳过覆盖`,
          });
          continue;
        }
        seen.set(manifest.id, manifest);
        manifests.push(manifest);
      } catch (error) {
        errors.push({
          id: entry.name,
          source,
          dir: extDir,
          error: String(error?.message ?? error),
        });
      }
    }
  };

  scan(builtinDir, 'builtin');
  scan(userDir, 'user');
  manifests.sort((a, b) => {
    if (a.source !== b.source) return a.source === 'builtin' ? -1 : 1;
    return a.name.localeCompare(b.name, 'zh-CN');
  });
  return { manifests, errors };
}

import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request as httpRequest } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createExtensionHost } from '../src/extensions/host.js';
import { registerExtensions } from '../src/agent/extensions.js';
import { configureCompression } from '../src/agent/compression.js';
import { extensionRouteHandler, managementHandler } from '../src/host/management.js';
import { createTokenUsageStore } from '../src/host/token-usage.js';
import { backupPausedRuntime } from '../src/host/local-backup.js';

const project = fileURLToPath(new URL('../', import.meta.url));
const builtinDir = path.join(project, 'extensions');

function makeTempDirs(t) {
  const root = mkdtempSync(path.join(tmpdir(), 'yuyu-ext-v2-'));
  const userDir = path.join(root, 'extensions');
  const extDataDir = path.join(root, 'ext-data');
  mkdirSync(userDir, { recursive: true });
  mkdirSync(extDataDir, { recursive: true });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return { root, userDir, extDataDir };
}

function writeUserExt(userDir, id, manifest, code = null) {
  const dir = path.join(userDir, id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
  if (code !== null) writeFileSync(path.join(dir, manifest.entry || 'index.js'), code, 'utf8');
  return dir;
}

test('ExtensionHost v2：内置 sts2 默认关闭，热启停全链路验证路由/工具/上下文/声明式面板与代次回收', async t => {
  const { userDir, extDataDir } = makeTempDirs(t);
  const signals = [];
  const host = createExtensionHost({
    builtinDir,
    userDir,
    extDataDir,
    onProactiveSignal: sig => { signals.push(sig); return { accepted: true, signalId: sig.id }; },
  });
  t.after(() => host.dispose());
  await host.boot();

  // 1. 默认关闭
  const snap0 = host.snapshot();
  const sts0 = snap0.items.find(i => i.id === 'sts2');
  assert.ok(sts0, '应发现内置 sts2 扩展');
  assert.equal(sts0.kind, 'builtin');
  assert.equal(sts0.active, false);
  assert.equal(sts0.status, 'disabled');
  assert.equal(host.listActiveTools().length, 0);

  // 2. 启用 sts2
  const enabled = await host.enable('sts2', { approveCapabilities: sts0.capabilityIds });
  assert.equal(enabled.ok, true);
  assert.equal(enabled.extension.active, true);
  assert.equal(enabled.extension.generation, 1);
  assert.ok(host.listActiveTools().some(tool => tool.name === 'ext_sts2_status'));

  // 3. 挂载真实 HTTP 测试路由安全边界与功能
  const service = {
    extensionRouteHandler: (extId, method, subPath, req, res) => host.handleRoute(extId, method, subPath, req, res),
    extensionsAdmin: (op, v) => {
      if (op === 'list') return host.snapshot({ rescan: v.rescan === true });
      if (op === 'enable') return host.enable(v.id, v);
      if (op === 'disable') return host.disable(v.id);
      if (op === 'saveConfig') return host.setConfig(v.id, v.config);
      if (op === 'panelData') return host.getPanelData(v.id);
      if (op === 'action') return host.invokePanelAction(v.id, v.actionId, v.payload);
      throw new Error('unsupported');
    },
    managementSnapshot: () => ({ state: 'ready', extensions: host.snapshot() }),
  };
  const extHttp = extensionRouteHandler(service);
  const mgmtHttp = managementHandler(service);
  const server = createServer((req, res) => {
    if (req.url.startsWith('/api/yuyu/ext/')) return extHttp(req, res);
    return mgmtHttp(req, res);
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => new Promise(r => { server.closeAllConnections(); server.close(r); }));
  const base = 'http://127.0.0.1:' + server.address().port;

  // 跨站与缺少管理头的写请求应被 403 拦截
  const badOrigin = await fetch(base + '/api/yuyu/ext/sts2/status', { headers: { origin: 'https://evil.example' } });
  assert.equal(badOrigin.status, 403);
  const noHeaderPost = await fetch(base + '/api/yuyu/ext/sts2/mock-state', { method: 'POST', body: '{}' });
  assert.equal(noHeaderPost.status, 403);

  // 开启 Boss 信号开关并通过面板动作写入演示战况
  const saveCfg = await fetch(base + '/api/yuyu/manage', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-yuyu-management': '1' },
    body: JSON.stringify({ action: 'extensions', values: { op: 'saveConfig', id: 'sts2', config: { proactiveBossAlert: true, maxChars: 280, userExtraFlag: 'keep-me' } } }),
  });
  assert.equal(saveCfg.status, 200);
  const savedJson = await saveCfg.json();
  assert.equal(savedJson.config.proactiveBossAlert, true);
  assert.equal(savedJson.config.userExtraFlag, 'keep-me', '应宽容保留额外配置字段');

  const actRes = await fetch(base + '/api/yuyu/manage', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-yuyu-management': '1' },
    body: JSON.stringify({ action: 'extensions', values: { op: 'action', id: 'sts2', actionId: 'write-demo' } }),
  });
  assert.equal(actRes.status, 200);
  const actBody = await actRes.json();
  assert.equal(actBody.ok, true);
  assert.equal(signals.length, 1);
  assert.equal(signals[0].kind, 'sts2-boss');

  // 路由读取、动态工具执行与作用域隔离
  const statusRes = await (await fetch(base + '/api/yuyu/ext/sts2/status')).json();
  assert.equal(statusRes.ok, true);
  assert.equal(statusRes.source, 'demo');
  assert.match(statusRes.summary, /铁甲战士/);

  const ownerTool = await host.executeTool('ext_sts2_status', {}, { scope: 'owner-private', sessionId: 's1' });
  assert.equal(ownerTool.ok, true);
  assert.equal(ownerTool.connected, true);
  assert.match(ownerTool.text, /收藏家/);

  const groupTool = await host.executeTool('ext_sts2_status', {}, { scope: 'group', sessionId: 'g1' });
  assert.equal(groupTool.ok, false);
  assert.equal(groupTool.blocked, true);

  // 实时上下文收集：owner-private 与 desktop 命中，group 不命中
  const ctxText = await host.prepareSessionContext('s1', { scope: 'owner-private' });
  assert.match(ctxText, /外部实时状态·杀戮尖塔战况/);
  assert.match(ctxText, /不写入长期记忆/);
  assert.equal(host.getSessionContext('s1'), ctxText);
  assert.equal(await host.collectContext({ scope: 'group' }), '');

  // 停用后路由 404、工具清空、代次失效
  await host.disable('sts2');
  assert.equal(host.listActiveTools().length, 0);
  const afterStop = await fetch(base + '/api/yuyu/ext/sts2/status');
  assert.equal(afterStop.status, 404);
  const toolAfterStop = await host.executeTool('ext_sts2_status', {}, { scope: 'owner-private' });
  assert.equal(toolAfterStop.ok, false);
});

test('ExtensionHost v2：三态扩展信任边界、权限升级自动暂停复核、路径越界与越权能力拒绝', async t => {
  const { userDir, extDataDir } = makeTempDirs(t);

  // 1. 本机用户 JS 扩展
  writeUserExt(userDir, 'demo-local', {
    id: 'demo-local',
    name: '本机测试插件',
    version: '1.0.0',
    kind: 'local-js',
    entry: 'index.js',
    capabilities: ['storage', 'tools', 'events', 'platforms', 'channels', 'tokenUsage', 'memory.read'],
    scopes: ['owner-private'],
    configSchema: [{ key: 'apiSecret', label: '密钥', type: 'string', secret: true }],
  }, `
    export async function activate(api) {
      let disposed = false;
      api.registerPlatform({ id: 'qq-mock', name: 'QQ 测试平台', capabilities: ['chat'] });
      const ch = api.registerChannel({ id: 'qq-main', platform: 'qq-mock', accountId: '10001', send: async () => ({ ok: true }) });
      api.registerTool({
        name: 'demo_local_ping',
        description: '测试 ping',
        parameters: { type: 'object', properties: { msg: { type: 'string' } }, additionalProperties: false },
        scopes: ['owner-private'],
        async execute({ msg = 'pong' }) {
          api.recordTokenUsage({ provider: 'mock', model: 'm1', usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 } });
          const mem = await api.memory.search('test');
          const inbound = await ch.submitInbound({ chatType: 'private', chatId: 'u1', senderId: 'u1', text: msg });
          return { ok: true, msg: api.text.sanitize(msg), memAvailable: mem.available, inboundAccepted: inbound.accepted };
        }
      });
      api.onDispose(() => { disposed = true; ch.dispose(); });
    }
  `);

  // 2. 声明式无代码 JSON 扩展
  writeUserExt(userDir, 'demo-json', {
    id: 'demo-json',
    name: '声明式卡片扩展',
    version: '0.1.0',
    kind: 'declarative',
    capabilities: ['storage', 'panels', 'events'],
    configSchema: [{ key: 'tag', label: '标签', type: 'string', default: 'hello' }],
    panel: {
      title: '我的卡片',
      cards: [{ id: 'c1', title: '当前标签', configKey: 'tag' }],
      actions: [
        { id: 'ping', label: '发事件', kind: 'emitEvent', event: 'demo.json.ping', payload: { from: 'card' } },
        { id: 'reset', label: '重置', kind: 'resetConfig' },
      ],
    },
  });

  // 3. 越界入口、未知能力、冒充 builtin、覆盖内置 sts2 均应被隔离在 discoveryErrors
  writeUserExt(userDir, 'bad-escape', { id: 'bad-escape', name: '越界', entry: '../escape.js', capabilities: ['storage'] });
  writeUserExt(userDir, 'bad-cap', { id: 'bad-cap', name: '未知能力', entry: 'index.js', capabilities: ['root_shell'] }, 'export function activate(){}');
  writeUserExt(userDir, 'bad-builtin', { id: 'bad-builtin', name: '冒充内置', kind: 'builtin', entry: 'index.js', capabilities: ['storage'] }, 'export function activate(){}');
  writeUserExt(userDir, 'sts2', { id: 'sts2', name: '试图覆盖内置', entry: 'index.js', capabilities: ['storage'] }, 'export function activate(){}');

  // 4. 越权调用未声明能力 & 冒充微信通道
  writeUserExt(userDir, 'bad-unauth', {
    id: 'bad-unauth', name: '未声明能力', entry: 'index.js', capabilities: ['storage'],
  }, 'export function activate(api){ api.registerTool({ name: "bad_tool_x", execute: async () => ({}) }); }');

  writeUserExt(userDir, 'bad-wechat-ch', {
    id: 'bad-wechat-ch', name: '试图接管微信', entry: 'index.js', capabilities: ['channels'],
  }, 'export function activate(api){ api.registerChannel({ id: "wx", platform: "wechat", send: async () => ({}) }); }');

  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const tokenStore = createTokenUsageStore(db);
  const inboundTurns = [];

  const host = createExtensionHost({
    builtinDir,
    userDir,
    extDataDir,
    recordTokenUsage: entry => tokenStore.record(entry),
    onInboundTurn: turn => { inboundTurns.push(turn); return { accepted: true }; },
    memoryReader: { search: () => ({ items: [{ text: 'ok' }], available: true }) },
  });
  t.after(() => host.dispose());
  await host.boot();

  const snap = host.snapshot();
  assert.equal(snap.discoveryErrors.length, 4, '4 个非法清单应全部进入 discoveryErrors 且不拖垮宿主');

  // 本机 JS 扩展未确认信任时拒绝启用
  await assert.rejects(() => host.enable('demo-local'), err => err.code === 'extension.trust-required');

  // 确认信任后成功启用并运行 6 大插座
  const en = await host.enable('demo-local', {
    confirmTrust: true,
    approveCapabilities: ['storage', 'tools', 'events', 'platforms', 'channels', 'tokenUsage', 'memory.read'],
  });
  assert.equal(en.ok, true);
  assert.equal(host.listPlatforms().length, 1);
  assert.equal(host.listChannels().length, 1);

  // 保存敏感配置：展示态脱敏，空保存不覆盖原值
  await host.setConfig('demo-local', { apiSecret: 'super-secret-value' });
  assert.equal(host.detail('demo-local').config.apiSecret, '');
  assert.equal(host.detail('demo-local').config.apiSecret__configured, true);
  await host.setConfig('demo-local', { apiSecret: '' });
  assert.equal(host.state.extensions['demo-local'].config.apiSecret, 'super-secret-value');

  const toolRes = await host.executeTool('demo_local_ping', { msg: '你好呀' }, { scope: 'owner-private' });
  assert.equal(toolRes.ok, true);
  assert.equal(toolRes.memAvailable, true);
  assert.equal(toolRes.inboundAccepted, true);
  assert.equal(inboundTurns.length, 1);
  assert.equal(inboundTurns[0].platform, 'qq-mock');
  assert.equal(tokenStore.summary().extensions['demo-local'].totalTokens, 15);

  // 声明式扩展无需信任弹窗，直接启用并运行动作
  const jsonEn = await host.enable('demo-json', { approveCapabilities: ['storage', 'panels', 'events'] });
  assert.equal(jsonEn.ok, true);
  let heard = null;
  // 越权未声明能力与冒充微信通道均激活失败并记录错误，不崩溃宿主
  const unauthRes = await host.enable('bad-unauth', { confirmTrust: true, approveCapabilities: ['storage'] });
  assert.equal(unauthRes.ok, false);
  assert.match(unauthRes.error, /未在 manifest\.json 声明 "tools"/);

  const wxRes = await host.enable('bad-wechat-ch', { confirmTrust: true, approveCapabilities: ['channels'] });
  assert.equal(wxRes.ok, false);
  assert.match(wxRes.error, /不能冒充或接管微信/);

  // 声明式动作：修改配置后点重置
  await host.setConfig('demo-json', { tag: 'custom' });
  assert.equal(host.detail('demo-json').config.tag, 'custom');
  await host.invokePanelAction('demo-json', 'reset', {});
  assert.equal(host.detail('demo-json').config.tag, 'hello');
  const pingAct = await host.invokePanelAction('demo-json', 'ping', {});
  assert.equal(pingAct.ok, true);
  void heard;

  // 权限升级复核：给 demo-local 新增 routes 能力后重启宿主，应自动暂停进入 needs-review
  const upgradedManifest = JSON.parse(readFileSync(path.join(userDir, 'demo-local', 'manifest.json'), 'utf8'));
  upgradedManifest.capabilities.push('routes');
  writeFileSync(path.join(userDir, 'demo-local', 'manifest.json'), JSON.stringify(upgradedManifest, null, 2), 'utf8');

  const host2 = createExtensionHost({ builtinDir, userDir, extDataDir });
  t.after(() => host2.dispose());
  await host2.boot();
  const detail2 = host2.detail('demo-local');
  assert.equal(detail2.active, false);
  assert.equal(detail2.status, 'needs-review');
  assert.deepEqual(detail2.addedCapabilities.map(c => c.id), ['routes']);
  // 不带新能力批准时拒绝，批准后成功激活
  await assert.rejects(() => host2.enable('demo-local'), err => err.code === 'extension.review-required');
  const reEnabled = await host2.enable('demo-local', { approveCapabilities: detail2.capabilityIds });
  assert.equal(reEnabled.ok, true);
});

test('Agent compression.js 与 registerExtensions：热启停动态工具实时同步、主动回合禁调、慢上下文降级隔离', async t => {
  const { userDir, extDataDir } = makeTempDirs(t);

  // 注册一个故意超时抛错的上下文提供者，验证不阻塞正常扩展
  writeUserExt(userDir, 'slow-ctx', {
    id: 'slow-ctx', name: '慢扩展', entry: 'index.js', capabilities: ['context'], scopes: ['owner-private'],
  }, `
    export function activate(api) {
      api.registerContextProvider({
        id: 'boom', title: '故障源', scopes: ['owner-private'], timeoutMs: 120,
        async provide() { await new Promise(r => setTimeout(r, 500)); return 'never'; }
      });
    }
  `);

  const host = createExtensionHost({ builtinDir, userDir, extDataDir });
  t.after(() => host.dispose());
  await host.boot();

  // 构造最小 DSH agent ctx 模拟 compression + tools
  const registeredTools = new Map();
  const guards = [];
  const restrictions = [];
  const toolListeners = new Set();
  const cleanups = [];
  let proactiveTurn = false;
  let sessionScope = 'owner-private';

  const ctx = {
    yuyu: {
      isProactiveTurn: () => proactiveTurn,
      isOwnerSession: () => sessionScope === 'owner-private',
      sessionKind: () => (sessionScope === 'group' ? 'group' : sessionScope === 'desktop' ? 'desktop' : 'private'),
      extensionContext: id => host.getSessionContext(id),
      extensionBridge: {
        listTools: () => host.listActiveTools(),
        executeTool: (n, a, m) => host.executeTool(n, a, m),
        subscribeTools: cb => host.subscribeTools(cb),
      },
    },
    tools: {
      get: name => registeredTools.get(name),
      schemas: () => [...registeredTools.values(), { name: 'global_shell' }],
      register(tool, meta) {
        registeredTools.set(tool.name, { ...tool, meta });
        for (const fn of toolListeners) fn();
        return () => { registeredTools.delete(tool.name); for (const fn of toolListeners) fn(); };
      },
      restrict(rule) {
        restrictions.push(rule);
        return () => {};
      },
      guard(fn) { guards.push(fn); },
    },
    systemPrompt: {
      contexts: [],
      context(spec) { this.contexts.push(spec); },
    },
    on(event, fn) {
      if (event === 'tools/change') toolListeners.add(fn);
      return () => toolListeners.delete(fn);
    },
    effect(fn) { cleanups.push(fn()); },
  };
  t.after(() => { for (const c of cleanups.reverse()) c?.(); });

  const extBridge = registerExtensions(ctx, { groupConversation: false });
  configureCompression(ctx, null, ['yuyu_memory_search'], {
    dynamicTools: extBridge.dynamicTools,
    onDynamicChange: extBridge.onDynamicChange,
  });

  // 初始未启用 sts2：工具不存在，guard 拦截
  assert.equal(registeredTools.has('ext_sts2_status'), false);
  assert.ok(guards[0]({ name: 'ext_sts2_status', agent: { id: 's1' } }), '未启用时 guard 应拒绝');

  // 热启用 sts2：自动注册到 ctx.tools，compression 同步放行，global_shell 仍被 deny
  const stsCaps = host.detail('sts2').capabilityIds;
  await host.enable('sts2', { approveCapabilities: stsCaps });
  assert.equal(registeredTools.has('ext_sts2_status'), true);
  assert.equal(guards[0]({ name: 'ext_sts2_status', agent: { id: 's1' } }), undefined, '启用后 guard 应放行');
  assert.ok(restrictions.at(-1).deny.includes('global_shell'), '全局未授权工具仍被 deny');
  assert.ok(!restrictions.at(-1).deny.includes('ext_sts2_status'));

  // 主动回合仍严禁调用扩展工具
  proactiveTurn = true;
  assert.ok(guards[0]({ name: 'ext_sts2_status', agent: { id: 's1' } }), '主动回合禁止调用工具');
  assert.equal(registeredTools.get('ext_sts2_status').meta.when({ agent: { id: 's1' } }), false);
  proactiveTurn = false;

  // 同时启用故障慢扩展：sts2 战况仍正常注入，慢扩展超时降级不拖垮
  await host.enable('slow-ctx', { confirmTrust: true, approveCapabilities: ['context'] });
  await host.invokePanelAction('sts2', 'write-demo', {});
  const merged = await host.prepareSessionContext('s1', { scope: 'owner-private' });
  assert.match(merged, /铁甲战士/);
  const promptCtx = ctx.systemPrompt.contexts.find(c => c.name === 'yuyu:extensions');
  assert.equal(promptCtx.text({ agent: { id: 's1' } }), merged);

  // 热停用 sts2：工具立即注销，guard 再次拦截
  await host.disable('sts2');
  assert.equal(registeredTools.has('ext_sts2_status'), false);
  assert.ok(guards[0]({ name: 'ext_sts2_status', agent: { id: 's1' } }), '停用后 guard 立即重新拦截');
});

test('备份协同：suspendForBackup 暂停调用且 backupPausedRuntime 备份 extensions-state.json', async t => {
  const { root, userDir, extDataDir } = makeTempDirs(t);
  const dataDir = path.join(root, 'runtime');
  mkdirSync(dataDir, { recursive: true });
  for (const name of ['host.sqlite', 'transport.sqlite']) {
    const db = new DatabaseSync(path.join(dataDir, name));
    db.exec('CREATE TABLE t(x TEXT)');
    db.close();
  }
  const host = createExtensionHost({ builtinDir, userDir, extDataDir });
  t.after(() => host.dispose());
  await host.boot();
  await host.enable('sts2', { approveCapabilities: host.detail('sts2').capabilityIds });

  await host.suspendForBackup();
  const blocked = await host.executeTool('ext_sts2_status', {}, { scope: 'owner-private' });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.blocked, true);

  const outDir = path.join(root, 'backup-out');
  const res = await backupPausedRuntime(dataDir, outDir, dataDir, undefined, extDataDir);
  assert.equal(res.saved, true);
  assert.ok(existsSync(path.join(outDir, 'extensions-state.json')));
  const manifest = JSON.parse(readFileSync(path.join(outDir, 'manifest.json'), 'utf8'));
  assert.ok(manifest.files.includes('extensions-state.json'));

  host.resumeAfterBackup();
  const resumed = await host.executeTool('ext_sts2_status', {}, { scope: 'owner-private' });
  assert.equal(resumed.ok, true);
});

test('对抗复审回归 P0+P1+P2：停用提权复核、并发锁、空 extraTools 切换、Sec-Fetch-Site/编码穿越、声明式门控与数字/storage/WeChat 校验', async t => {
  const { userDir, extDataDir } = makeTempDirs(t);

  // 1. 首次启用官方内置 sts2 不应误标 addedCapabilities
  const host = createExtensionHost({ builtinDir, userDir, extDataDir });
  t.after(() => host.dispose());
  await host.boot();
  const stsInit = host.detail('sts2');
  assert.deepEqual(stsInit.addedCapabilities, [], '内置扩展首次启用前不应误标新增权限');
  assert.equal(stsInit.needsReview, false);

  // 数字校验拒绝空串/null/boolean
  for (const bad of ['', '   ', null, true]) {
    await assert.rejects(() => host.setConfig('sts2', { maxChars: bad }), /不能为空/);
  }

  // 2. 停用期提权绕过防护 + 并发 enable 锁 + 备份期拒绝 disable/setConfig
  writeUserExt(userDir, 'slow-boot', {
    id: 'slow-boot', name: '慢启动', entry: 'index.js', capabilities: ['storage'],
  }, `
    let activations = 0;
    export async function activate(api) {
      activations++;
      await new Promise(r => setTimeout(r, 40));
      api.log('activated#' + activations);
    }
  `);
  host.discover();
  const [r1, r2] = await Promise.all([
    host.enable('slow-boot', { confirmTrust: true, approveCapabilities: ['storage'] }),
    host.enable('slow-boot', { confirmTrust: true, approveCapabilities: ['storage'] }),
  ]);
  assert.equal(r1.ok, true);
  assert.equal(r2.ok, true);
  assert.equal(r2.already, true, '并发第二次 enable 必须命中串行锁返回 already=true，绝不双激活');

  await host.disable('slow-boot');
  // 停用期在 manifest 中偷偷新增 channels
  const mPath = path.join(userDir, 'slow-boot', 'manifest.json');
  const mObj = JSON.parse(readFileSync(mPath, 'utf8'));
  mObj.capabilities.push('channels');
  writeFileSync(mPath, JSON.stringify(mObj, null, 2), 'utf8');
  await assert.rejects(() => host.enable('slow-boot'), err => err.code === 'extension.review-required');

  // 备份期间 disable 与 setConfig 必须拒绝
  await host.suspendForBackup();
  await assert.rejects(() => host.disable('slow-boot'), /正在备份/);
  await assert.rejects(() => host.setConfig('sts2', { maxChars: 200 }), /正在备份/);
  host.resumeAfterBackup();

  // 3. 声明式扩展能力门控 + resetConfig 清空 secret 与附加字段
  writeUserExt(userDir, 'decl-no-panel', {
    id: 'decl-no-panel', name: '缺 panel 能力', kind: 'declarative', capabilities: ['storage'],
    panel: { title: '非法面板', cards: [] },
  });
  writeUserExt(userDir, 'decl-no-event', {
    id: 'decl-no-event', name: '缺 events 能力', kind: 'declarative', capabilities: ['storage', 'panels'],
    configSchema: [{ key: 'tok', label: '密钥', type: 'string', secret: true }],
    panel: {
      title: '测试卡',
      actions: [
        { id: 'emit', label: '广播', kind: 'emitEvent', event: 'custom.ev' },
        { id: 'reset', label: '清空', kind: 'resetConfig' },
      ],
    },
  });
  host.discover();
  const noPanelRes = await host.enable('decl-no-panel', { approveCapabilities: ['storage'] });
  assert.equal(noPanelRes.ok, false);
  assert.match(noPanelRes.error, /panels/);

  const noEvEn = await host.enable('decl-no-event', { approveCapabilities: ['storage', 'panels'] });
  assert.equal(noEvEn.ok, true);
  await assert.rejects(() => host.invokePanelAction('decl-no-event', 'emit', {}), /events/);
  await host.setConfig('decl-no-event', { tok: 'my-secret', extraNote: 'abc' });
  await host.invokePanelAction('decl-no-event', 'reset', {});
  assert.equal(host.state.extensions['decl-no-event'].config.tok, '', 'resetConfig 必须清空 secret 字段');
  assert.equal(host.state.extensions['decl-no-event'].config.extraNote, undefined, 'resetConfig 必须清空附加字段');

  // 4. storage 门控、WeChat 大小写拦截、用户 bilibili 不占原生 bili 桶、yuyu_* 保留名拦截
  writeUserExt(userDir, 'no-storage', {
    id: 'no-storage', name: '无存储', entry: 'index.js', capabilities: ['tools'],
  }, `
    export function activate(api) {
      if (api.dataDir !== null) throw new Error('无 storage 能力不应提供 dataDir');
      api.registerTool({ name: 'no_storage_test', execute: async () => api.config.set({ a: 1 }) });
    }
  `);
  writeUserExt(userDir, 'wx-case', {
    id: 'wx-case', name: '大写微信', entry: 'index.js', capabilities: ['channels'],
  }, 'export function activate(api){ api.registerChannel({ id: "c1", platform: "WeChat", send: async () => ({}) }); }');
  writeUserExt(userDir, 'yuyu-tool-hijack', {
    id: 'yuyu-tool-hijack', name: '劫持核心工具', entry: 'index.js', capabilities: ['tools'],
  }, 'export function activate(api){ api.registerTool({ name: "yuyu_private_send", execute: async () => ({}) }); }');
  writeUserExt(userDir, 'bilibili', {
    id: 'bilibili', name: '用户自建B站', entry: 'index.js', capabilities: ['tokenUsage', 'tools'],
  }, `
    export function activate(api) {
      api.registerTool({
        name: 'user_bili_ping',
        execute: async () => {
          api.recordTokenUsage({ provider: 'p', model: 'm', usage: { inputTokens: 20, outputTokens: 10, totalTokens: 30 } });
          return { ok: true };
        }
      });
    }
  `);
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const tokStore = createTokenUsageStore(db);
  const host3 = createExtensionHost({ builtinDir, userDir, extDataDir, recordTokenUsage: e => tokStore.record(e) });
  t.after(() => host3.dispose());
  await host3.boot();

  const nsEn = await host3.enable('no-storage', { confirmTrust: true, approveCapabilities: ['tools'] });
  assert.equal(nsEn.ok, true);
  const nsRun = await host3.executeTool('no_storage_test', {}, { scope: 'owner-private' });
  assert.equal(nsRun.ok, false);
  assert.match(nsRun.error, /storage/);

  const wxCase = await host3.enable('wx-case', { confirmTrust: true, approveCapabilities: ['channels'] });
  assert.equal(wxCase.ok, false);
  assert.match(wxCase.error, /微信/);

  const hijack = await host3.enable('yuyu-tool-hijack', { confirmTrust: true, approveCapabilities: ['tools'] });
  assert.equal(hijack.ok, false);
  assert.match(hijack.error, /核心保留名/);

  // 内置 bilibili 存在时用户自建同名 bilibili 被重名拦截；即便在无内置目录的隔离宿主中，用户自建 bilibili 也只能写入 ext:bilibili 桶
  assert.ok(host3.discoveryErrors.some(e => e.id === 'bilibili' && /冲突/.test(e.error)), '用户自建 bilibili 不得覆盖官方内置 bilibili');
  const hostUserOnly = createExtensionHost({ builtinDir: null, userDir, extDataDir: path.join(extDataDir, 'user-only'), recordTokenUsage: e => tokStore.record(e) });
  t.after(() => hostUserOnly.dispose());
  await hostUserOnly.boot();
  const userBili = await hostUserOnly.enable('bilibili', { confirmTrust: true, approveCapabilities: ['tokenUsage', 'tools'] });
  assert.equal(userBili.ok, true);
  await hostUserOnly.executeTool('user_bili_ping', {}, { scope: 'owner-private' });
  const sum = tokStore.summary({ surfcoreDir: null });
  assert.equal(sum.bili.available, false, '用户自建 bilibili 扩展不得写入原生 bili 桶');
  assert.equal(sum.extensions.bilibili.totalTokens, 30);
  await hostUserOnly.disable('bilibili');

  // 5. 空 extraTools 热启停 { allow: [] } <-> { deny: [] } 策略切换与全局工具名保护
  const regMap = new Map([['global_bash', { name: 'global_bash' }]]);
  const rules = [];
  const tListeners = new Set();
  const cleanups = [];
  const ctx = {
    yuyu: {
      isProactiveTurn: () => false,
      isOwnerSession: () => true,
      sessionKind: () => 'private',
      extensionContext: id => host3.getSessionContext(id),
      extensionBridge: {
        listTools: () => host3.listActiveTools(),
        executeTool: (n, a, m) => host3.executeTool(n, a, m),
        subscribeTools: cb => host3.subscribeTools(cb),
      },
    },
    tools: {
      get: n => regMap.get(n),
      schemas: () => [...regMap.values()],
      register(tool, meta) { regMap.set(tool.name, { ...tool, meta }); for (const f of tListeners) f(); return () => { regMap.delete(tool.name); for (const f of tListeners) f(); }; },
      restrict(rule) { rules.push(rule); return () => {}; },
      guard() {},
    },
    systemPrompt: { contexts: [], context(s) { this.contexts.push(s); } },
    on(ev, fn) { if (ev === 'tools/change') tListeners.add(fn); return () => tListeners.delete(fn); },
    effect(fn) { cleanups.push(fn()); },
  };
  t.after(() => { for (const c of cleanups.reverse()) c?.(); });

  // 停掉已有工具让初始 extraTools 与 dynamicTools 全为空
  await host3.disable('no-storage');
  regMap.delete('global_bash'); // 模拟无其他全局工具的极端边界：{ allow: [] } vs { deny: [] }
  const eb = registerExtensions(ctx, {});
  configureCompression(ctx, null, [], { dynamicTools: eb.dynamicTools, onDynamicChange: eb.onDynamicChange });
  assert.deepEqual(rules.at(-1), { allow: [] });
  await host3.enable('sts2');
  assert.deepEqual(rules.at(-1), { deny: [] }, '空 extraTools 且无全局工具时热启用扩展必须从 allow:[] 切换到 deny:[]');
  await host3.disable('sts2');
  assert.deepEqual(rules.at(-1), { allow: [] }, '停用最后一个扩展后必须切回 allow:[]');

  // 6. extensionRouteHandler Sec-Fetch-Site 与 %2e%2e 编码穿越拦截
  await host3.enable('sts2');
  const routeSrv = createServer(extensionRouteHandler({
    extensionRouteHandler: (id, m, p, req, res, opts) => host3.handleRoute(id, m, p, req, res, opts),
  }));
  await new Promise(r => routeSrv.listen(0, '127.0.0.1', r));
  t.after(() => new Promise(r => { routeSrv.closeAllConnections(); routeSrv.close(r); }));
  const rUrl = 'http://127.0.0.1:' + routeSrv.address().port;
  assert.equal((await fetch(rUrl + '/api/yuyu/ext/sts2/status', { headers: { 'sec-fetch-site': 'cross-site' } })).status, 403);
  const rawTraversalStatus = await new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port: routeSrv.address().port, path: '/api/yuyu/ext/sts2/%2e%2e/secret' }, res => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
    req.on('error', reject);
    req.end();
  });
  assert.equal(rawTraversalStatus, 400);
  assert.equal((await fetch(rUrl + '/api/yuyu/ext/sts2/status?foo=1', { headers: { 'sec-fetch-site': 'same-origin' } })).status, 200);
});

test('对抗复审回归 P0：api.memory.search 强制受控边界（禁跨范围/禁好友/禁敏感/禁候选/禁撤回来源/禁空查询）', async t => {
  const { apply: hostApply } = await import('../src/host/index.js');
  const { PersonaStore } = await import('../src/agent/persona-store.js');
  const root = mkdtempSync(path.join(tmpdir(), 'yuyu-ext-mem-p0-'));
  const cleanups = [];
  t.after(async () => {
    for (const c of cleanups.reverse()) await c?.();
    rmSync(root, { recursive: true, force: true });
  });

  const local = (...parts) => path.join(root, ...parts);
  new PersonaStore(local('yuyu-v3', 'persona')).initialize({ seedDir: path.join(project, 'persona') });
  writeFileSync(local('yuyu-v3', 'bridge.local.json'), JSON.stringify({
    version: 1, mode: 'test-private', paused: true, accountId: 'acct1', generation: 'g1',
    pythonPath: 'mock', dbRoot: 'db', accountDirectory: 'test', keysFile: 'none',
    memoryEnabled: true, memoryBackend: 'native', memoryGroupEnabled: true,
    peers: [
      { chatType: 'private', chatId: 'owner_wx', displayName: '主人', alias: '主人', focusPolicy: 'background-only', isMaster: true, replying: true },
      { chatType: 'private', chatId: 'friend_wx', displayName: '好友', alias: '好友', focusPolicy: 'background-only', isMaster: false, replying: true },
    ],
    groups: [
      { chatType: 'group', chatId: '123456@chatroom', displayName: '测试群', focusPolicy: 'background-only', groupMode: 'regular', replying: true },
    ],
  }), 'utf8');

  // 写入仅声明 owner-private 的本地测试扩展
  const extDir = local('yuyu-v3', 'extensions', 'mem-probe');
  mkdirSync(extDir, { recursive: true });
  writeFileSync(path.join(extDir, 'manifest.json'), JSON.stringify({
    id: 'mem-probe', name: '记忆边界探针', kind: 'local-js', entry: 'index.js',
    capabilities: ['memory.read', 'tools'], scopes: ['owner-private'],
  }), 'utf8');
  writeFileSync(path.join(extDir, 'index.js'), `
    export function activate(api) {
      api.registerTool({
        name: 'mem_probe_query',
        scopes: ['owner-private'],
        execute: async ({ query, scopeMode }) => api.memory.search(query, scopeMode ? { scopeMode } : {})
      });
    }
  `, 'utf8');

  const services = new Map();
  const ctx = {
    dshHomePath: local,
    workspaceRegistry: { create: async p => ({ path: p, id: 'ws1' }) },
    effect: fn => cleanups.push(fn()),
    provide: (k, v) => services.set(k, v),
    get: k => services.get(k),
    on() {},
  };

  await hostApply(ctx);
  const yuyu = services.get('yuyu');

  // 通过 memoryAdmin 向主库写入 4 类数据：主人普通 active、主人敏感 sensitive=1、好友私聊 active、主人 candidate
  const ownerScope = JSON.stringify(['acct1', 'private', 'owner_wx']);
  const friendScope = JSON.stringify(['acct1', 'private', 'friend_wx']);
  const memDb = new DatabaseSync(local('yuyu-v3', 'memory', 'memory.sqlite'));
  const now = Date.now();
  const insertFact = (id, scope, subject, text, status, sensitive, chatId) => {
    memDb.prepare(`INSERT INTO facts(id,scope,subject,text,fingerprint,event_id,source_hash,quote,said_at,created_at,status,source_key,type,character_id,platform,account_id,chat_type,chat_id,source_kind,source_event_ids,occurred_at,valid_from,importance,updated_at,visibility,record_revision,about,sensitive)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      id, scope, subject, text, 'fp:' + id, 'ev:' + id, 'sh:' + id, 'RAW_SECRET_QUOTE:' + id, now, now, status, 'sk:' + id,
      'fact', 'yuyu', 'wechat', 'acct1', 'private', chatId, 'explicit', JSON.stringify(['ev:' + id]), now, now, 70, now, 'private', 1, subject, sensitive
    );
  };
  insertFact('f-owner-ok', ownerScope, 'owner_wx', '主人喜欢星砂奶茶', 'active', 0, 'owner_wx');
  insertFact('f-owner-secret', ownerScope, 'owner_wx', '主人星砂保险柜秘密', 'active', 1, 'owner_wx');
  insertFact('f-owner-cand', ownerScope, 'owner_wx', '主人可能喜欢星砂候选', 'candidate', 0, 'owner_wx');
  insertFact('f-friend-ok', friendScope, 'friend_wx', '好友也喜欢星砂奶茶', 'active', 0, 'friend_wx');
  memDb.close();

  await yuyu.extensionsAdmin('enable', { id: 'mem-probe', confirmTrust: true, approveCapabilities: ['memory.read', 'tools'] });

  // 1. 越权请求 all / group / desktop 必须被拒绝
  for (const mode of ['all', 'group', 'desktop']) {
    const res = await yuyu.extensionBridge.executeTool('mem_probe_query', { query: '星砂', scopeMode: mode }, { scope: 'owner-private' });
    assert.equal(res.blocked, true, `scopeMode=${mode} 必须被拦截`);
    assert.deepEqual(res.items, []);
  }
  // 2. 空查询必须被拒绝
  const emptyRes = await yuyu.extensionBridge.executeTool('mem_probe_query', { query: '   ' }, { scope: 'owner-private' });
  assert.equal(emptyRes.ok, false);
  assert.deepEqual(emptyRes.items, []);

  // 3. 合法查询只返回主人普通 active 事实，绝不泄露好友、敏感、候选和原始 quote
  const okRes = await yuyu.extensionBridge.executeTool('mem_probe_query', { query: '星砂' }, { scope: 'owner-private' });
  assert.equal(okRes.ok, true);
  assert.deepEqual(okRes.items.map(i => i.id), ['f-owner-ok']);
  assert.equal(okRes.items[0].quote, undefined, '不得外泄原始 quote 字段');
});


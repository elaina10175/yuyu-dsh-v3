import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_LOCAL_LLM,
  buildLlamaServerArgs,
  createLocalLlmManager,
  normalizeLocalLlmConfig,
  parseNvidiaSmiCsv,
  validateLocalLlmManagement,
} from '../src/host/local-llm.js';
import { applyCapabilityConfig } from '../src/host/config-schema.js';
import { managementHandler } from '../src/host/management.js';

const project = fileURLToPath(new URL('../', import.meta.url));

function makeFakeChild(pid = 43210) {
  const child = new EventEmitter();
  child.pid = pid;
  child.killed = false;
  child.exitCode = null;
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.unref = () => {};
  child.kill = () => {
    child.killed = true;
    child.exitCode = 0;
    queueMicrotask(() => child.emit('exit', 0));
  };
  return child;
}

test('normalizeLocalLlmConfig 校验默认值、回环地址与安全边界', () => {
  const def = normalizeLocalLlmConfig();
  assert.equal(def.enabled, false);
  assert.equal(def.host, '127.0.0.1');
  assert.equal(def.port, 8080);
  assert.equal(def.ctxSize, 32768);
  assert.equal(def.sleepIdleSeconds, 600);
  assert.equal(def.reasoningOff, true);

  assert.throws(() => normalizeLocalLlmConfig({ host: '0.0.0.0' }), /回环地址/u);
  assert.throws(() => normalizeLocalLlmConfig({ port: 80 }), /1024—65535/u);
  assert.throws(() => normalizeLocalLlmConfig({ ctxSize: 1024 }), /4096—131072/u);
  assert.throws(() => normalizeLocalLlmConfig({ kvCacheTypeV: 'q2_k' }), /f16 \/ q8_0 \/ q4_0/u);
  assert.throws(() => normalizeLocalLlmConfig({ sleepIdleSeconds: -1 }), /0—86400/u);
  assert.throws(() => normalizeLocalLlmConfig({ serverBin: 'C:\\bad\npath.exe' }), /非法控制字符/u);
  assert.throws(() => normalizeLocalLlmConfig({ unknownField: true }), /不接受 unknownField/u);
});

test('validateLocalLlmManagement 仅接受白名单操作和参数', () => {
  assert.doesNotThrow(() => validateLocalLlmManagement({ op: 'status' }));
  assert.doesNotThrow(() => validateLocalLlmManagement({ op: 'status', probe: true }));
  assert.doesNotThrow(() => validateLocalLlmManagement({ op: 'start' }));
  assert.doesNotThrow(() => validateLocalLlmManagement({ op: 'stop' }));
  assert.doesNotThrow(() => validateLocalLlmManagement({ op: 'restart' }));
  assert.throws(() => validateLocalLlmManagement({ op: 'kill' }), /参数无效/u);
  assert.throws(() => validateLocalLlmManagement({ op: 'start', probe: true }), /不接受 probe/u);
  assert.throws(() => validateLocalLlmManagement({ op: 'status', probe: 'yes' }), /布尔值/u);
});

test('buildLlamaServerArgs 按配置生成参数并支持开关闲置休眠与思考模式', () => {
  const args = buildLlamaServerArgs({
    ...DEFAULT_LOCAL_LLM,
    ctxSize: 24576,
    kvCacheTypeV: 'q4_0',
    sleepIdleSeconds: 600,
    reasoningOff: true,
  });
  assert.ok(args.includes('--sleep-idle-seconds'));
  assert.equal(args[args.indexOf('--sleep-idle-seconds') + 1], '600');
  assert.ok(args.includes('--reasoning'));
  assert.equal(args[args.indexOf('--reasoning') + 1], 'off');
  assert.equal(args[args.indexOf('--cache-type-v') + 1], 'q4_0');
  assert.equal(args[args.indexOf('-c') + 1], '24576');

  const noSleep = buildLlamaServerArgs({ ...DEFAULT_LOCAL_LLM, sleepIdleSeconds: 0, reasoningOff: false });
  assert.ok(!noSleep.includes('--sleep-idle-seconds'));
  assert.ok(!noSleep.includes('--reasoning'));
});

test('parseNvidiaSmiCsv 正确解析 nvidia-smi 输出', () => {
  const parsed = parseNvidiaSmiCsv('P4, 54.06, 26.08, 10718, 12227\n');
  assert.deepEqual(parsed, {
    pstate: 'P4',
    tempC: 54.1,
    powerW: 26.1,
    vramUsedMiB: 10718,
    vramTotalMiB: 12227,
  });
  assert.equal(parseNvidiaSmiCsv(''), null);
});

test('模型探活拒绝 HTML 和无状态 JSON，识别加载中', async () => {
  let response;
  const manager = createLocalLlmManager({ getConfig: () => DEFAULT_LOCAL_LLM, existsSyncImpl: () => true,
    fetchImpl: async () => response, spawn: () => assert.fail('端口已占用，不应启动新进程') });
  try {
    for (const body of ['<html>hello</html>', '{}', '{"status":"other"}']) {
      response = new Response(body);
      const snapshot = await manager.admin('start');
      assert.equal(snapshot.externalRunning, false);
      assert.notEqual(snapshot.health, 'ok');
    }
    response = Response.json({ status: 'loading model' }, { status: 503 });
    const loading = await manager.admin('status');
    assert.equal(loading.externalRunning, true);
    assert.equal(loading.health, 'loading model');
  } finally { await manager.dispose(); }
});

test('createLocalLlmManager 覆盖启动、配置变更脏标记、重启、停止与退出清理', async () => {
  let cfg = { ...DEFAULT_LOCAL_LLM, sleepIdleSeconds: 600 };
  let healthy = false;
  const spawned = [];
  let probeUrl;
  const manager = createLocalLlmManager({
    getConfig: () => cfg,
    existsSyncImpl: () => true,
    healthPollMs: 5,
    startTimeoutMs: 500,
    spawn: (bin, args, opts) => {
      assert.equal(opts.shell, false);
      assert.equal(opts.windowsHide, true);
      const child = makeFakeChild(50000 + spawned.length);
      const origKill = child.kill;
      child.kill = () => { healthy = false; origKill(); };
      spawned.push({ bin, args, child });
      healthy = true;
      return child;
    },
    execFile: async () => ({ stdout: 'P4, 54.0, 26.0, 10600, 12227\n', stderr: '' }),
    fetchImpl: async url => {
      probeUrl = url;
      if (!healthy) throw new Error('ECONNREFUSED');
      return Response.json({ status: 'ok' });
    },
  });

  const before = await manager.admin('status', { probe: true });
  assert.equal(before.running, false);
  assert.equal(before.managed, false);

  const started = await manager.admin('start');
  assert.equal(started.running, true);
  assert.equal(started.managed, true);
  assert.equal(started.configDirty, false);
  assert.equal(started.gpu?.vramUsedMiB, 10600);
  assert.equal(spawned.length, 1);

  cfg = { ...cfg, serverBin: 'another-server.exe' };
  assert.equal(manager.snapshot().configDirty, true);
  cfg = { ...cfg, port: 8081 };
  const pending = await manager.onConfigUpdated();
  assert.equal(pending.baseUrl, started.baseUrl);
  assert.match(probeUrl, /:8080\/health$/u);
  assert.match(pending.pendingBaseUrl, /:8081\/v1$/u);
  cfg = { ...cfg, serverBin: started.config.serverBin, port: started.config.port };
  assert.equal(manager.snapshot().configDirty, false);
  // 修改闲置休眠时长后应标脏，重启后清除脏标记
  cfg = { ...cfg, sleepIdleSeconds: 300, port: 8081 };
  const dirtySnap = manager.snapshot();
  assert.equal(dirtySnap.configDirty, true);

  const restarted = await manager.admin('restart');
  assert.equal(restarted.running, true);
  assert.equal(restarted.managed, true);
  assert.equal(restarted.configDirty, false);
  assert.equal(restarted.baseUrl, pending.pendingBaseUrl);
  assert.equal(restarted.pendingBaseUrl, undefined);
  assert.equal(spawned.length, 2);
  assert.equal(spawned[0].child.killed, true);
  assert.equal(spawned[1].args[spawned[1].args.indexOf('--sleep-idle-seconds') + 1], '300');

  await manager.dispose();
  assert.equal(spawned[1].child.killed, true);
});

test('createLocalLlmManager 不重复拉起也不误杀外部已运行的 llama-server', async () => {
  let spawnCalls = 0;
  const manager = createLocalLlmManager({
    getConfig: () => DEFAULT_LOCAL_LLM,
    existsSyncImpl: () => true,
    spawn: () => { spawnCalls++; return makeFakeChild(); },
    execFile: async () => ({ stdout: '', stderr: '' }),
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ status: 'ok' }) }),
  });

  const attached = await manager.admin('start');
  assert.equal(spawnCalls, 0);
  assert.equal(attached.running, true);
  assert.equal(attached.managed, false);
  assert.equal(attached.externalRunning, true);

  const stopped = await manager.admin('stop');
  assert.match(stopped.lastError, /外部进程启动/u);
});

test('createLocalLlmManager 缺少文件时报错而不启动进程', async () => {
  let spawnCalls = 0;
  const manager = createLocalLlmManager({
    getConfig: () => DEFAULT_LOCAL_LLM,
    existsSyncImpl: p => !p.endsWith('.gguf'),
    spawn: () => { spawnCalls++; return makeFakeChild(); },
    fetchImpl: async () => { throw new Error('ECONNREFUSED'); },
  });
  const res = await manager.admin('start');
  assert.equal(spawnCalls, 0);
  assert.equal(res.running, false);
  assert.match(res.lastError, /未找到 GGUF 模型文件/u);
});

test('applyCapabilityConfig 与 managementHandler 支持 localLlm 路由', async () => {
  const base = {
    version: 1,
    mode: 'test-private',
    accountId: 'wxid_test',
    generation: 'gen-1',
    pythonPath: 'python.exe',
    dbRoot: 'C:\\tmp\\db',
    accountDirectory: 'acc_1',
    keysFile: 'C:\\tmp\\keys.json',
    peers: [],
  };
  const next = applyCapabilityConfig(base, { localLlm: { enabled: true, sleepIdleSeconds: 900 } });
  assert.equal(next.localLlm.enabled, true);
  assert.equal(next.localLlm.sleepIdleSeconds, 900);

  let called = null;
  const handler = managementHandler({
    localLlmAdmin: async (op, values) => { called = { op, values }; return { ok: true, op }; },
  });
  const payload = JSON.stringify({ action: 'localLlm', values: { op: 'status', probe: true } });
  const req = Readable.from([Buffer.from(payload)]);
  req.method = 'POST';
  req.headers = { host: '127.0.0.1:3456', 'content-type': 'application/json', 'x-yuyu-management': '1' };
  req.socket = { remoteAddress: '127.0.0.1' };
  let statusCode = 0;
  let body = '';
  const res = {
    headersSent: false,
    writeHead(code) { statusCode = code; this.headersSent = true; },
    end(chunk) { body += String(chunk ?? ''); },
  };
  await handler(req, res);
  assert.equal(statusCode, 200);
  assert.deepEqual(called, { op: 'status', values: { op: 'status', probe: true } });
  assert.equal(JSON.parse(body).ok, true);
});

test('羽羽主页渲染包含本地羽羽模型卡片与闲置休眠设置', () => {
  const src = readFileSync(path.join(project, 'src/client/index.js'), 'utf8');
  assert.match(src, /const LocalLlmQuickCard=/u);
  assert.match(src, /本地羽羽模型/u);
  assert.match(src, /随 DSH 启动自动拉起本地模型/u);
  assert.match(src, /闲置自动休眠卸载显存/u);
});

test('退出未确认保留管理权，PID 校验失败不强杀，日志隐藏敏感字段',async()=>{
  const child=makeFakeChild();
  let started=false,forced=false;
  child.kill=()=>{child.killed=true;};
  const manager=createLocalLlmManager({getConfig:()=>DEFAULT_LOCAL_LLM,existsSyncImpl:()=>true,
    forceAfterMs:2,stopTimeoutMs:30,verifyPid:()=>false,platform:'win32',
    spawn:()=>{started=true;return child;},execFile:async bin=>{if(bin==='taskkill.exe')forced=true;return {stdout:''};},
    fetchImpl:async()=>{if(!started)throw Error('offline');return Response.json({status:'ok'});}});
  await manager.admin('start');
  child.stderr.emit('data','Bearer secret-xyz AIzaFakeKey123456 wxid_secret_user 123456@chatroom C:\\Users\\Alice\\secret.db');
  const state=await manager.admin('stop');
  assert.equal(state.managed,true);
  assert.match(state.lastError,/未能确认/);
  assert.doesNotMatch(state.recentLogs.join(' '),/secret|AIza|wxid|chatroom|Alice/);
  assert.equal(forced,false);
  child.emit('exit',0);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { createWechatWizard } from '../src/host/wechat-wizard.js';
import { pythonCandidates, uploadLimit } from '../src/host/wechat-driver.js';
import { managementHandler, wizardUploadHandler } from '../src/host/management.js';
import { validateBridgeConfig } from '../src/host/config-schema.js';
import { apply as applyHost } from '../src/host/index.js';

const key = 'ac'.repeat(32);
async function assertPrivate(file) {
  if (process.platform !== 'win32') return assert.equal((await stat(file)).mode & 0o777, 0o600);
  const output = execFileSync(path.join(process.env.SystemRoot, 'System32', 'icacls.exe'), [file], { encoding: 'utf8' });
  assert.doesNotMatch(output, /\(I\)/);
  assert.equal(output.match(/\(F\)/g)?.length, 1);
}
const wheel = 'wechatauto_replica-2.0-py3-none-any.whl';
const probe = { ok: true, pythonVersion: '3.12.8', canCreateVenv: true, workerCompatible: true,
  installed: true, version: '2.0', dbImportable: true, uiaImportable: true };

async function fixture(t, mock = () => {}) {
  const home = await mkdtemp(path.join(tmpdir(), 'yuyu-wizard-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const pythonPath = path.join(home, 'runtime-bin', 'python.exe');
  const venv = path.join(home, 'venv', 'Scripts', 'python.exe');
  const dbRoot = path.join(home, 'accounts');
  const account = { pythonPath, dbRoot, accountDirectory: 'fixture_abcd', accountId: 'fixture' };
  await mkdir(path.join(dbRoot, account.accountDirectory, 'db_storage'), { recursive: true });
  await mkdir(path.dirname(pythonPath));
  await writeFile(pythonPath, '');
  const calls = [], starts = [];
  let configured;
  const wizard = createWechatWizard({
    home, candidates: async () => [pythonPath, 'python'],
    getConfig: () => configured, bridgeState: () => configured?.paused ? 'stopped' : configured ? 'starting' : 'disabled',
    restart: async config => { configured = config; if (!config.paused) starts.push(config); },
    run: async (file, args, opts) => {
      calls.push({ file, args });
      const action = args[1] === '--action' ? args[2] : args[1];
      const response = await mock(action, args, opts, file);
      if (response) return JSON.stringify(response);
      if (action === 'probe') return JSON.stringify(probe);
      if (action === 'venv') {
        await mkdir(path.dirname(venv), { recursive: true });
        await writeFile(venv, '');
      }
      if (action === 'unpack-wheels') {
        // 仅运行隔离的标准库 ZIP 校验，pip 和微信驱动始终使用替身。
        return execFileSync('python', ['-I', '-S', '-B', ...args], { cwd: home, encoding: 'utf8', timeout: 5000 });
      }
      if (!['venv', 'pip'].includes(action)) throw Error('unexpected ' + action);
    },
  });
  async function finish() {
    for (let i = 0; i < 200; i++) {
      const { installJob } = await wizard({ op: 'status' });
      if (installJob.state !== 'running') return installJob;
      await delay(10);
    }
    assert.fail('安装超时');
  }
  return { home, wizard, account, venv, calls, starts, finish };
}

test('status 查找内置、venv 和系统 Python，优先可用驱动', async t => {
  const f = await fixture(t, (action, args, opts, file) => file === 'python' ? { ...probe, installed: false } : probe);
  const bin = path.dirname(f.account.pythonPath);
  const nested = path.join(bin, 'resources/runtime/primary-runtime/3.12/python/python.exe');
  for (const file of [nested, f.venv]) {
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, '');
  }
  const system = path.join(f.home, 'system', process.platform === 'win32' ? 'python.exe' : 'python');
  await mkdir(path.dirname(system));
  await writeFile(system, '');
  const candidates = await pythonCandidates(f.home, path.join(bin, 'dsh.exe'), { PATH: path.dirname(system) });
  assert.deepEqual(candidates, [f.venv, f.account.pythonPath, nested, system]);
  const status = await f.wizard({ op: 'status' });
  assert.equal(status.pythonPath, f.account.pythonPath);
  assert.equal(status.driver.version, '2.0');
  assert.equal(status.installJob.state, 'idle');
  assert.equal(status.hasKeys || status.hasConfig, false);
  assert.equal(status.bridgeState, 'disabled');
});

test('online 串行创建 venv、镜像回退、升级复用且日志脱敏', async t => {
  const f = await fixture(t, (action, args, { progress }) => {
    if (action !== 'pip') return;
    progress('正在获取依赖');
    if (!args.includes('https://pypi.org/simple')) throw Error(key);
  });
  const request = { op: 'installDriver', mode: 'online', upgrade: true };
  assert.equal((await f.wizard(request)).installJob.state, 'running');
  await assert.rejects(f.wizard(request), /正在运行/);
  const job = await f.finish();
  assert.equal(job.state, 'done');
  assert.ok(!JSON.stringify(job).includes(key));
  const pip = f.calls.filter(c => c.args.includes('pip'));
  assert.deepEqual(pip.map(c => new URL(c.args[c.args.indexOf('--index-url') + 1]).hostname),
    ['pypi.tuna.tsinghua.edu.cn', 'mirrors.aliyun.com', 'pypi.org']);
  assert.ok(pip.every(c => c.file === f.venv && c.args.includes('--upgrade') && c.args.includes('wechatauto-replica')));
  await f.wizard(request);
  assert.equal((await f.finish()).state, 'done');
  assert.equal(f.calls.filter(c => c.args.includes('venv')).length, 1);
});

test('offline 支持本机 wheel 和 base64，拒绝非法扩展名和不存在的包', async t => {
  const f = await fixture(t);
  const filePath = path.join(f.home, wheel);
  const request = { op: 'installDriver', mode: 'offline', filePath };
  await assert.rejects(f.wizard({ ...request, filePath: filePath + '.exe' }), /whl/);
  await f.wizard(request);
  assert.equal((await f.finish()).state, 'error');
  await writeFile(filePath, 'mock');
  await f.wizard(request);
  assert.equal((await f.finish()).state, 'done');
  await f.wizard({ op: 'installDriver', mode: 'offline', fileName: wheel, base64: 'bW9jaw==' });
  assert.equal((await f.finish()).state, 'done');
  const installs = f.calls.filter(c => c.args.includes('pip'));
  assert.equal(installs.length, 2);
  assert.ok(installs.every(c => c.args.includes('--no-index') && c.args.includes('--find-links')));
  assert.ok(installs[0].args.includes(filePath));
  assert.equal(await readFile(filePath, 'utf8'), 'mock');
  assert.ok(!(await readdir(f.home)).some(p => p.startsWith('driver-')));
});

test('offline ZIP 拒绝路径穿越，合法嵌套 wheel 安装后清理', async t => {
  let wheels;
  const f = await fixture(t, async (action, args, { cwd }) => {
    if (action === 'pip') wheels = await readdir(cwd);
  });
  const filePath = path.join(f.home, 'bundle.zip');
  for (const entry of ['../bad.whl', 'sub\\..\\bad.whl', 'C:/bad.whl', '/bad.whl', 'deps/' + wheel]) {
    execFileSync('python', ['-I', '-S', '-B', '-c',
      'import zipfile,sys\nwith zipfile.ZipFile(sys.argv[1],"w") as z: z.writestr(sys.argv[2],"mock")',
      filePath, entry], { cwd: f.home, timeout: 5000 });
    await f.wizard({ op: 'installDriver', mode: 'offline', filePath });
    const job = await f.finish();
    assert.equal(job.state, entry.startsWith('deps/') ? 'done' : 'error', JSON.stringify(job));
    assert.ok(!(await readdir(f.home)).some(p => p.startsWith('driver-')));
  }
  assert.deepEqual(wheels, [wheel]);
  assert.equal(f.calls.filter(c => c.args.includes('pip')).length, 1);
});

test('importKeys 校验、原子替换、保留有效项，失败不覆盖或回显密钥', async t => {
  const { home, wizard } = await fixture(t);
  const sourcePath = path.join(home, 'source.json');
  await writeFile(sourcePath, JSON.stringify({ a: key, b: key + 'B'.repeat(32), c: 'z'.repeat(64) }));
  const result = await wizard({ op: 'importKeys', sourcePath });
  assert.deepEqual(result, { ok: true, keyCount: 2, outputPath: path.join(home, 'keys.json') });
  for (const keysJson of ['{' + key, { x: 'a'.repeat(65) }, [key], { x: 'z'.repeat(96) }]) {
    await assert.rejects(wizard({ op: 'importKeys', keysJson }), e => !e.message.includes(key));
  }
  assert.deepEqual(Object.keys(JSON.parse(await readFile(result.outputPath, 'utf8'))), ['a', 'b']);
  await wizard({ op: 'importKeys', keysJson: JSON.stringify({ x: key }) });
  assert.deepEqual(JSON.parse(await readFile(result.outputPath, 'utf8')), { x: key });
  await assertPrivate(result.outputPath);
  assert.ok(!(await readdir(home)).some(p => p.endsWith('.tmp')));
});

test('绑定队列后，提取前、自动切号后和手动导入均阻止跨账号覆盖密钥', async t => {
  const { home, wizard, account, calls } = await fixture(t, async (action, args) => {
    if (action !== 'extract-keys') return;
    await writeFile(args[args.indexOf('--output') + 1], JSON.stringify({ other: key }));
    return { ok: true, accountId: 'other', switchedAccount: true };
  });
  const { outputPath } = await wizard({ op: 'importKeys', keysJson: { original: key } });
  await wizard({ op: 'applyConfig', ...account, startNow: false });
  assert.equal((await wizard({ op: 'status' })).boundAccountId, account.accountId);
  const other = { op: 'importKeys', accountId: 'other', keysJson: { other: key } };
  await assert.rejects(wizard(other), /其他账号/);
  await mkdir(path.join(home, 'runtime'), { recursive: true });
  const db = new DatabaseSync(path.join(home, 'runtime', 'transport.sqlite'));
  try {
    db.exec("CREATE TABLE meta(key TEXT PRIMARY KEY,value TEXT); INSERT INTO meta VALUES ('account','other'),('generation','old')");
    const same = { ...other, accountId: account.accountId };
    await assert.rejects(wizard(same), /其他账号/);
    db.exec("UPDATE meta SET value='fixture' WHERE key='account'");
    await assert.rejects(wizard(same), /代次/);
    const config = JSON.parse(await readFile(path.join(home, 'bridge.local.json'), 'utf8'));
    db.prepare("UPDATE meta SET value=? WHERE key='generation'").run(config.generation);
  } finally { db.close(); }
  const before = calls.length;
  const conflict = /本地传输队列已绑定其他账号/;
  await assert.rejects(wizard({ op: 'extractKeys', ...account, accountDirectory: 'other_abcd' }), conflict);
  assert.equal(calls.length, before);
  await assert.rejects(wizard({ op: 'extractKeys', ...account }), conflict);
  await assert.rejects(wizard({ op: 'importKeys', keysJson: { other: key } }), /账号 ID/);
  await assert.rejects(wizard({ op: 'importKeys', accountId: 'other', keysJson: { other: key } }), conflict);
  assert.deepEqual(JSON.parse(await readFile(outputPath, 'utf8')), { original: key });
});

test('scanWechat、extractKeys 自动提取与脱敏、discoverChats 只返回勾选字段并清理快照', async t => {
  let workdir, extractOut;
  let extractSucceeds = false;
  const f = await fixture(t, async (action, args) => {
    if (action === 'scan-wechat') return { ok: true, accounts: [{ accountId: 'fixture' }], keys: [] };
    if (action === 'extract-keys') {
      extractOut = args[args.indexOf('--output') + 1];
      if (!extractSucceeds) return { ok: false, code: 'keys.extract-failed', error: 'err ' + key };
      await writeFile(extractOut, JSON.stringify({ 'message/message_0.db': key }));
      return { ok: true, outputPath: extractOut, keyCount: 1 };
    }
    if (action === 'discover') {
      workdir = args[args.indexOf('--workdir') + 1];
      return { ok: true, privateChats: [{ chatId: 'a', name: 'A', lastTime: 1, body: 'secret' }],
        groups: [{ chatId: '1@chatroom', name: 'G', memberCount: 2, members: ['secret'] }] };
    }
  });
  assert.equal((await f.wizard({ op: 'scanWechat', ...f.account })).accounts[0].accountId, 'fixture');
  const failed = await f.wizard({ op: 'extractKeys', ...f.account });
  assert.equal(failed.ok, false);
  assert.equal(failed.code, 'keys.extract-failed');
  assert.ok(!JSON.stringify(failed).includes(key));
  await assert.rejects(stat(path.dirname(extractOut)), { code: 'ENOENT' });

  extractSucceeds = true;
  const extracted = await f.wizard({ op: 'extractKeys', ...f.account });
  assert.deepEqual(extracted, { ok: true, outputPath: path.join(f.home, 'keys.json'), keyCount: 1 });
  await assertPrivate(extracted.outputPath);
  await assert.rejects(stat(path.dirname(extractOut)), { code: 'ENOENT' });

  const chats = await f.wizard({ op: 'discoverChats', ...f.account });
  assert.equal(chats.groups[0].memberCount, 2);
  assert.equal(chats.privateChats[0].lastTime, 1);
  assert.ok(!JSON.stringify(chats).includes('secret'));
  await assert.rejects(stat(workdir), { code: 'ENOENT' });
  assert.ok(!JSON.stringify(f.calls).includes(key));
});

test('applyConfig 只接受单主人，合法配置原子落盘并热启动，重配沿用代际', async t => {
  const { home, wizard, account, starts } = await fixture(t);
  await wizard({ op: 'importKeys', keysJson: { x: key } });
  const request = { op: 'applyConfig', ...account, ownerChatId: 'me', ownerName: 'M',
    selectedPeers: [{ chatId: 'p', name: 'P' }], selectedGroups: [{ chatId: '42@chatroom', name: 'G' }] };
  await assert.rejects(wizard({ ...request, selectedPeers: [{ chatId: 'other', isMaster: true }] }), /一个主人/);
  await assert.rejects(wizard({ ...request, accountDirectory: '../fixture' }), /账号/);
  await assert.rejects(wizard({ ...request, selectedGroups: ['p'] }), /群/);
  await assert.rejects(wizard({ ...request, pythonPath: 'cmd.exe' }), /Python/);
  const file = path.join(home, 'bridge.local.json');
  await assert.rejects(stat(file), { code: 'ENOENT' });
  await wizard(request);
  const config = validateBridgeConfig(JSON.parse(await readFile(file, 'utf8')));
  assert.equal(config.memoryBackend, 'native');
  assert.equal(config.memoryEnabled, true);
  assert.equal(config.mediaEnabled, false);
  assert.equal(config.discovery, false);
  assert.deepEqual(config.peers.filter(p => p.isMaster).map(p => p.chatId), ['me']);
  assert.ok([...config.peers, ...config.groups].every(c => c.focusPolicy === 'background-only'));
  assert.equal(config.groups[0].groupMode, 'regular');
  await assertPrivate(file);
  await wizard({ ...request, startNow: true });
  assert.equal(starts.length, 2);
  assert.equal(starts[1].generation, config.generation);
  assert.equal((await wizard({ ...request, startNow: false })).bridgeState, 'stopped');
  assert.equal(starts.length, 2);
  assert.ok(!(await readdir(home)).some(p => p.endsWith('.tmp')));
});

test('管理入口与上传入口共用本机校验，限制体积和文件名', async () => {
  const calls = [];
  const service = { wechatWizard: async (...args) => { calls.push(args); return { ok: true }; } };
  async function send(upload, headers = {}, remoteAddress = '127.0.0.1') {
    const payload = upload ? 'mock' : JSON.stringify({ action: 'wechatWizard', values: { op: 'importKeys', keysJson: 'x'.repeat(5000) } });
    const req = Object.assign(Readable.from([Buffer.from(payload)]), { method: 'POST', socket: { remoteAddress },
      headers: { host: 'localhost', 'x-yuyu-management': '1', 'x-yuyu-filename': wheel,
        'content-type': upload ? 'application/octet-stream' : 'application/json', ...headers } });
    let status;
    await (upload ? wizardUploadHandler : managementHandler)(service)(req, { writeHead(s) { status = s; }, end() {} });
    return status;
  }
  assert.equal(await send(true, {}, '192.0.2.1'), 403);
  assert.equal(await send(true, { 'x-yuyu-management': '0' }), 403);
  assert.equal(await send(true, { origin: 'https://example.org' }), 403);
  assert.equal(await send(true, { 'content-length': String(uploadLimit + 1) }), 413);
  assert.equal(await send(true, { 'x-yuyu-filename': '../bad.zip' }), 400);
  assert.equal(await send(true), 200);
  assert.equal(await send(false), 200);
  assert.equal(calls.length, 2);
  assert.equal(calls[0][0].mode, 'offline');
  assert.equal(calls[0][1].toString(), 'mock');
  assert.equal(calls[1][0].op, 'importKeys');
  for (const [raw, expected] of [[encodeURIComponent('C:/羽羽/python.exe'), 'C:/羽羽/python.exe'], ['C:/100%/python.exe', 'C:/100%/python.exe']]) {
    assert.equal(await send(true, { 'x-yuyu-python-path': raw }), 200);
    assert.equal(calls.at(-1)[0].pythonPath, expected);
  }
});

test('全新宿主保存暂停配置后立即同步 configured 和面板版本，不启动 worker', async t => {
  const { home, account } = await fixture(t);
  let service;
  const stops = [];
  await applyHost({
    dshHomePath: (...parts) => path.join(home, ...parts),
    workspaceRegistry: { create: async p => ({ id: 'wizard', path: p }) },
    effect: fn => stops.push(fn()), provide: (name, value) => { if (name === 'yuyu') service = value; },
    get: () => null, on: () => {},
  }, { workspacePath: path.join(home, 'workspace') });
  try {
    await service.modelCenterAdmin('saveVision', { enabled: true, model: 'mock-vl' });
    await service.configure({ lowPower: { preset: 'gentle' } });
    const before = service.managementSnapshot();
    await service.wechatWizard({ op: 'importKeys', keysJson: { a: key } });
    await service.wechatWizard({ op: 'applyConfig', ...account, startNow: false, selectedPeers: [{ chatId: 'p', name: 'P' }] });
    const after = service.managementSnapshot();
    assert.equal(after.state, 'stopped');
    assert.ok(after.configVersion > before.configVersion);
    const saved = JSON.parse(await readFile(path.join(home, 'yuyu-v3', 'bridge.local.json'), 'utf8'));
    assert.equal(saved.vision.model, 'mock-vl');
    assert.equal(saved.mediaEnabled, true);
    assert.equal(saved.lowPower.preset, 'gentle');
    assert.equal(after.peers[0].name, 'P');
    const reapply = selectedPeers => service.wechatWizard({ op: 'applyConfig', ...account, startNow: false, selectedPeers });
    const replying = () => Object.fromEntries(service.managementSnapshot().peers.map(p => [p.chatId, p.replying]));
    await reapply(['q']);
    assert.deepEqual(replying(), { p: false, q: true });
    await reapply(['p']);
    assert.deepEqual(replying(), { p: true, q: false });
  } finally {
    for (const stop of stops.reverse()) await stop();
  }
});

test('配置丢失时根据传输库拒绝切号、复用代次，暂停保存仍首选就绪的托管环境', async t => {
  const { wizard, home, account, venv } = await fixture(t, (action, args, opts, file) =>
    action === 'probe' ? { ...probe, installed: file === venv } : undefined);
  await mkdir(path.join(home, 'runtime'));
  const db = new DatabaseSync(path.join(home, 'runtime', 'transport.sqlite'));
  db.exec("CREATE TABLE meta(key TEXT PRIMARY KEY,value TEXT); INSERT INTO meta VALUES ('account','fixture'),('generation','old-epoch')");
  db.close();
  const keys = { op: 'importKeys', keysJson: { db: key } };
  await assert.rejects(wizard(keys), /账号 ID/);
  await assert.rejects(wizard({ ...keys, accountId: 'other' }), /其他账号/);
  await wizard({ ...keys, accountId: account.accountId });
  const request = { op: 'applyConfig', ...account, startNow: false };
  await assert.rejects(wizard({ ...request, accountDirectory: 'other_abcd', accountId: 'other' }), /其他账号/);
  await wizard(request);
  const saved = async () => JSON.parse(await readFile(path.join(home, 'bridge.local.json'), 'utf8'));
  assert.equal((await saved()).generation, 'old-epoch');
  assert.equal((await saved()).pythonPath, account.pythonPath);
  await mkdir(path.dirname(venv), { recursive: true });
  await writeFile(venv, '');
  for (const pythonPath of [account.pythonPath, undefined]) {
    await wizard({ ...request, pythonPath });
    assert.equal((await saved()).pythonPath, venv);
  }
});

test('暂停保存尊重显式选择的就绪解释器', async t => {
  const { home, wizard, account, venv } = await fixture(t);
  await mkdir(path.dirname(venv), { recursive: true });
  await writeFile(venv, '');
  assert.equal((await wizard({ op: 'status' })).boundAccountId, null);
  await wizard({ op: 'importKeys', keysJson: { db: key } });
  await wizard({ op: 'applyConfig', ...account, startNow: false });
  const config = JSON.parse(await readFile(path.join(home, 'bridge.local.json'), 'utf8'));
  assert.equal(config.pythonPath, account.pythonPath);
});

test('单个 wheel 离线缺依赖不访问镜像', async t => {
  const f = await fixture(t, action => { if (action === 'pip') throw Error('missing dependency'); });
  await f.wizard({ op: 'installDriver', mode: 'offline', fileName: wheel }, Buffer.from('fixture'));
  const job = await f.finish();
  assert.equal(job.state, 'error');
  assert.match(job.error, /\.zip.*在线安装/);
  const pip = f.calls.filter(c => c.args.includes('pip'));
  assert.ok(pip.length && pip.every(c => c.args.includes('--no-index') && !c.args.includes('--index-url')));
});

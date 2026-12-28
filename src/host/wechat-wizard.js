import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { writeFileDurableAtomic } from './atomic-file.js';
import { validateBridgeConfig } from './config-schema.js';
import { readLowPowerConfig } from './low-power.js';
import { createDriverManager, pythonCommand } from './wechat-driver.js';

const isFile = file => stat(file).then(s => s.isFile(), () => false);
const accountIdOf = directory => directory.replace(/_[\p{L}\p{N}_]{4}$/u, '');

function field(value, label) {
  if (typeof value !== 'string' || !value.trim() || /[\0\r\n]/.test(value)) throw Error(label + '无效');
  return value.trim();
}

function localPath(value) {
  const file = field(value, '路径');
  if (!path.isAbsolute(file) || /^(?:\\\\|\/\/)/.test(file)) throw Error('请填写本机绝对路径');
  return file;
}

function account(values) {
  const dbRoot = localPath(values.dbRoot);
  const accountDirectory = field(values.accountDirectory, '账号目录');
  const accountId = field(values.accountId, '账号 ID');
  if (/[\\/:]/.test(accountDirectory) || ['.', '..'].includes(accountDirectory) ||
      accountIdOf(accountDirectory) !== accountId) throw Error('账号目录与账号 ID 不匹配');
  return { dbRoot, accountDirectory, accountId };
}

function validKeys(input) {
  let data = input;
  if (typeof data === 'string') {
    try { data = JSON.parse(data.replace(/^\uFEFF/, '')); }
    catch { throw Error('密钥 JSON 格式无效'); }
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw Error('密钥必须是 JSON 对象');
  const entries = Object.entries(data).filter(([name, key]) =>
    name.trim() && typeof key === 'string' && /^[a-f\d]{64}(?:[a-f\d]{32})?$/i.test(key));
  if (!entries.length) throw Error('未找到 64 或 96 位十六进制密钥');
  return Object.fromEntries(entries);
}

async function loadKeys(file) {
  const text = await readFile(file, 'utf8').catch(() => { throw Error('无法读取密钥文件'); });
  return validKeys(text);
}

function bindings({ selectedPeers = [], selectedGroups = [], ownerChatId, ownerName }, existing = null) {
  if (!Array.isArray(selectedPeers) || !Array.isArray(selectedGroups)) throw Error('请提供聊天列表');
  const owner = ownerChatId ? field(ownerChatId, '主人 ID') : null;
  const prevPeers = new Map((existing?.peers ?? []).filter(p => p?.chatId).map(p => [p.chatId, p]));
  const prevGroups = new Map((existing?.groups ?? []).filter(g => g?.chatId).map(g => [g.chatId, g]));
  function chat(item, chatType) {
    if (typeof item === 'string') item = { chatId: item };
    const chatId = field(item?.chatId, '聊天 ID');
    const prev = (chatType === 'group' ? prevGroups : prevPeers).get(chatId);
    const displayName = field(item.name ?? item.displayName ?? (chatId === owner ? ownerName : null) ?? prev?.displayName ?? chatId, '聊天名');
    const base = { chatId, displayName, chatType, focusPolicy: item.focusPolicy ?? prev?.focusPolicy ?? 'background-only' };
    if (chatType === 'group') {
      if (item.isMaster) throw Error('群聊不能设为主人');
      return { ...base, groupMode: item.groupMode ?? prev?.groupMode ?? 'regular' };
    }
    if (chatId.endsWith('@chatroom')) throw Error('私聊 ID 无效');
    if (item.isMaster !== undefined && typeof item.isMaster !== 'boolean') throw Error('主人标记无效');
    return { ...base, alias: field(item.alias ?? prev?.alias ?? displayName, '别名'), isMaster: chatId === owner || item.isMaster === true };
  }
  const peers = selectedPeers.map(p => chat(p, 'private'));
  if (owner && !peers.some(p => p.chatId === owner)) peers.unshift(chat(owner, 'private'));
  if (peers.filter(p => p.isMaster).length > 1) throw Error('最多只能设置一个主人');
  return { peers, groups: selectedGroups.map(g => chat(g, 'group')) };
}

export function createWechatWizard(options) {
  const { home, getConfig = () => null, bridgeState = () => 'disabled', restart, diagLog = null } = options;
  const driver = createDriverManager(options);
  const keysFile = path.join(home, 'keys.json');
  const configFile = path.join(home, 'bridge.local.json');
  const save = options.saveConfig ?? (config => writeFileDurableAtomic(configFile, JSON.stringify(config, null, 2), { ownerOnly: true }));

  function resolveAccountInput(values) {
    const current = getConfig();
    if (!values?.dbRoot && !values?.accountDirectory && !values?.accountId && current?.dbRoot && current?.accountDirectory && current?.accountId) {
      return account({ dbRoot: current.dbRoot, accountDirectory: current.accountDirectory, accountId: current.accountId });
    }
    return account(values);
  }

  async function assertNoOtherBoundAccount(targetAccountId) {
    const file = path.join(home, 'runtime', 'transport.sqlite');
    const config = getConfig();
    let bound;
    if (await stat(file).catch(error => { if (error.code !== 'ENOENT') throw error; })) {
      const db = new DatabaseSync(file, { readOnly: true });
      try {
        bound = db.prepare(`SELECT (SELECT value FROM meta WHERE key='account') AS accountId,
          (SELECT value FROM meta WHERE key='generation') AS generation`).get();
        if (!bound.accountId || !bound.generation) throw Error('无法确认本地传输队列绑定的账号或代次');
      } finally { db.close(); }
    }
    for (const id of [config?.accountId, bound?.accountId]) {
      if (!id) continue;
      if (!targetAccountId) throw Error('本地传输队列已绑定账号，请提供账号 ID');
      if (id !== targetAccountId) throw Error('本地传输队列已绑定其他账号，请使用独立的 DSH 配置目录');
    }
    if (bound && config?.generation && config.generation !== bound.generation) {
      throw Error('配置与本地传输队列绑定的代次不匹配');
    }
    return bound?.generation;
  }

  async function applyConfig(values) {
    const source = resolveAccountInput(values);
    const current = getConfig();
    const same = current?.accountId === source.accountId;
    const chats = bindings(values, same ? current : null);
    const generation = await assertNoOtherBoundAccount(source.accountId);
    if (values.startNow !== undefined && typeof values.startNow !== 'boolean') throw Error('启动选项无效');
    const requestedPython = values.pythonPath ?? (same && current?.pythonPath && await isFile(current.pythonPath) ? current.pythonPath : undefined);
    const pythonPath = pythonCommand(await driver.select(requestedPython, values.startNow !== false, { preferManaged: true }));
    const resolvedKeysFile = localPath(values.keysFile ?? (same && current?.keysFile ? current.keysFile : keysFile));
    let inheritedVision;
    if (!same && !current?.vision) {
      try {
        const rawVision = JSON.parse(await readFile(path.join(home, 'vision.config.json'), 'utf8'));
        if (rawVision && typeof rawVision === 'object' && !Array.isArray(rawVision) && Object.keys(rawVision).length) {
          inheritedVision = rawVision;
        }
      } catch {}
    }
    const config = validateBridgeConfig({
      memoryBackend: 'native', memoryEnabled: true, mediaEnabled: inheritedVision?.enabled === true,
      ...(same ? current : { vision: inheritedVision, lowPower: await readLowPowerConfig(path.join(home, 'low-power.config.json')) }),
      version: 1, mode: 'test-private', generation: same ? current.generation : generation ?? randomUUID(),
      ...source, pythonPath, keysFile: resolvedKeysFile,
      ...chats, testGroup: undefined, discovery: false, paused: values.startNow === false,
    });
    if (!await isFile(pythonPath)) throw Error('Python 解释器不存在');
    const dir = path.join(source.dbRoot, source.accountDirectory);
    if (!await stat(dir).then(s => s.isDirectory(), () => false)) throw Error('账号目录不存在');
    await loadKeys(config.keysFile);
    await save(config);
    await restart(config);
    diagLog?.record({
      level: 'info',
      module: 'host.wizard',
      stage: 'apply_config',
      outcome: config.paused ? 'saved-paused' : 'saved-started',
      detail: `peers=${config.peers.length},groups=${config.groups.length},discovery=${config.discovery}`,
    });
    return { ok: true, configPath: configFile, started: !config.paused, bridgeState: bridgeState() };
  }

  async function discover(values) {
    const source = resolveAccountInput(values);
    const current = getConfig();
    const same = current?.accountId === source.accountId;
    const requestedPython = values.pythonPath ?? (same && current?.pythonPath && await isFile(current.pythonPath) ? current.pythonPath : undefined);
    const python = await driver.select(requestedPython, true);
    const file = localPath(values.keysFile ?? (same && current?.keysFile ? current.keysFile : keysFile));
    await loadKeys(file);
    await mkdir(home, { recursive: true });
    const temp = await mkdtemp(path.join(home, 'discover-'));
    try {
      const result = await driver.invoke(python, 'discover', [
        '--db-root', source.dbRoot, '--account-dir', source.accountDirectory, '--account-id', source.accountId,
        '--keys-file', file, '--workdir', temp,
      ], 60000);
      if (!result.ok) return result;
      return {
        ok: true,
        privateChats: result.privateChats.map(({ chatId, name, lastTime }) => ({ chatId, name, lastTime })),
        groups: result.groups.map(({ chatId, name, memberCount }) => ({ chatId, name, memberCount })),
      };
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  }

  return async function wechatWizard(values, upload) {
    switch (values?.op) {
      case 'status': {
        const pythons = await driver.statusProbe(values.pythonPath);
        const selected = driver.preferred(pythons);
        const current = getConfig();
        const boundAccount = current?.dbRoot && current?.accountDirectory && current?.accountId
          ? {
            dbRoot: current.dbRoot,
            accountDirectory: current.accountDirectory,
            accountId: current.accountId,
            discovery: current.discovery !== false,
          }
          : null;
        const configuredChats = current
          ? {
            peers: (current.peers ?? []).map(p => ({
              chatId: p.chatId,
              name: p.displayName ?? p.alias ?? p.chatId,
              isMaster: p.isMaster === true,
            })),
            groups: (current.groups ?? []).map(g => ({
              chatId: g.chatId,
              name: g.displayName ?? g.chatId,
            })),
          }
          : null;
        return {
          ok: true, pythons, pythonPath: selected?.pythonPath ?? null, driver: selected ?? { installed: false },
          installJob: driver.snapshot(), hasKeys: await isFile(keysFile), keysFile,
          hasConfig: await isFile(configFile), boundAccountId: current?.accountId ?? null,
          boundAccount, configuredChats, bridgeState: bridgeState(),
        };
      }
      case 'installDriver': return driver.start(values, upload);
      case 'scanWechat': {
        const args = ['--keys-dir', localPath(values.keysDir ?? home)];
        if (values.dbRoot) args.push('--db-root', localPath(values.dbRoot));
        return driver.invoke(await driver.select(values.pythonPath), 'scan-wechat', args);
      }
      case 'extractKeys': {
        const dbRoot = localPath(values.dbRoot);
        const accountDirectory = field(values.accountDirectory, '账号目录');
        if (/[\\/:]/.test(accountDirectory) || ['.', '..'].includes(accountDirectory)) {
          throw Error('账号目录无效');
        }
        const requestedAccountId = accountIdOf(accountDirectory);
        await assertNoOtherBoundAccount(requestedAccountId);
        const python = await driver.select(values.pythonPath, true);
        await mkdir(home, { recursive: true });
        const tempDir = await mkdtemp(path.join(home, 'keys-init-'));
        const tempOut = path.join(tempDir, 'keys.json');
        const redactHex = text => String(text || '').replace(/[a-fA-F0-9]{32,}/g, '[redacted]');
        try {
          const res = await driver.invoke(python, 'extract-keys', [
            '--account-dir', accountDirectory, '--db-root', dbRoot, '--output', tempOut,
          ], 60000);
          if (!res?.ok) {
            return {
              ok: false,
              code: typeof res?.code === 'string' && res.code ? res.code : 'keys.extract-failed',
              error: redactHex(res?.error || '自动读取微信数据库密钥失败'),
              hint: redactHex(res?.hint || '请确认微信 4.x 已登录该账号，或改用下方手动导入 keys.json。'),
            };
          }
          const resAccountId = res.accountId || (res.accountDirectory && accountIdOf(res.accountDirectory));
          await assertNoOtherBoundAccount(resAccountId);
          const keys = await loadKeys(tempOut);
          await writeFileDurableAtomic(keysFile, JSON.stringify(keys), { mode: 0o600, ownerOnly: true });
          const out = { ok: true, outputPath: keysFile, keyCount: Object.keys(keys).length };
          if (typeof res.accountDirectory === 'string' && res.accountDirectory) {
            out.accountDirectory = res.accountDirectory;
            out.accountId = resAccountId;
            out.switchedAccount = Boolean(res.switchedAccount);
          }
          return out;
        } finally {
          await rm(tempDir, { recursive: true, force: true });
        }
      }
      case 'importKeys': {
        await assertNoOtherBoundAccount(values.accountId === undefined ? undefined : field(values.accountId, '账号 ID'));
        if ((values.sourcePath != null) === (values.keysJson != null)) throw Error('请选择密钥文件或粘贴 JSON');
        const keys = values.sourcePath != null ? await loadKeys(localPath(values.sourcePath)) : validKeys(values.keysJson);
        await writeFileDurableAtomic(keysFile, JSON.stringify(keys), { mode: 0o600, ownerOnly: true });
        return { ok: true, outputPath: keysFile, keyCount: Object.keys(keys).length };
      }
      case 'discoverChats': return discover(values);
      case 'applyConfig': return applyConfig(values);
      default: throw Error('未知的微信向导操作');
    }
  };
}

// Phase 4：v4.0.0 纯净冷启动（无 SurfCore / 旧目录存在且禁读）与切换前互斥验收测试
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { apply as applyHost } from '../src/host/index.js';
import { createCore } from '../src/core/service.js';
import { openDiary } from '../src/memory/diary.js';
import { INTERESTS_BEGIN, INTERESTS_END } from '../src/bili/interest-sync.js';
import { ALIGN_BEGIN, ALIGN_END } from '../src/bili/identity-align.js';
import { createBiliStorage } from '../extensions/bilibili/storage.js';
import { createBiliAuth } from '../extensions/bilibili/auth.js';
import { detectLegacySurfcoreActivity } from '../extensions/bilibili/scheduler.js';
import { runMigration } from '../scripts/migrate-from-surfcore.mjs';
import { createSurfcoreSample } from './fixtures/v4/surfcore-sample.mjs';

function makeTempDir(prefix) {
  return mkdtempSync(path.join(tmpdir(), prefix));
}

test('无微信时低功耗设置独立保存、校验版本和字段，冷启动后保留', async t => {
  const home = makeTempDir('yuyu-power-');
  const cleanups = [];
  t.after(async () => {
    for (const stop of cleanups.reverse()) await stop();
    rmSync(home, { recursive: true, force: true });
  });
  let service;
  const boot = () => applyHost({
    dshHomePath: (...parts) => path.join(home, ...parts),
    workspaceRegistry: { create: async path => ({ id: 'w', path }) },
    effect: fn => cleanups.push(fn()), on() {}, get: () => null,
    provide(name, value) { if (name === 'yuyu') service = value; },
  });
  await boot();
  const expectedConfigVersion = service.managementSnapshot().configVersion;
  const patch = { lowPower: { preset: 'ultra' }, expectedConfigVersion };
  const saved = await service.configure(patch);
  assert.equal(saved.configApplied, true);
  assert.equal(saved.restarted, false);
  assert.equal(saved.configVersion, expectedConfigVersion + 1);
  assert.equal(saved.lowPower.config.preset, 'ultra');
  await assert.rejects(service.configure(patch), { code: 'config.version-conflict' });
  await assert.rejects(service.configure({ ...patch, expectedConfigVersion: '1' }), /整数/);
  await assert.rejects(service.configure({ lowPower: {}, mediaEnabled: true }), /私聊配置/);
  for (const lowPower of [{ unknown: true }, { targetRefreshHz: 29 }, []])
    await assert.rejects(service.configure({ lowPower }), /lowPower/);
  const updated = await service.configure({ lowPower: { keepAwake: false } });
  assert.equal(updated.configVersion, saved.configVersion + 1);
  const disk = JSON.parse(readFileSync(path.join(home, 'yuyu-v3', 'low-power.config.json'), 'utf8'));
  assert.equal(disk.preset, 'ultra');
  assert.equal(disk.keepAwake, false);
  for (const stop of cleanups.splice(0).reverse()) await stop();
  await boot();
  assert.deepEqual(service.managementSnapshot().capabilities.lowPower, disk);
});

test('Phase 4 (A21)：全新 DSH profile 在旧 SurfCore 目录缺失时默认 native 冷启动且零依赖', async t => {
  const home = makeTempDir('yuyu-v4-clean-missing-');
  const cleanups = [];
  t.after(async () => {
    for (const stop of cleanups.splice(0).reverse()) await stop();
    rmSync(home, { recursive: true, force: true });
  });

  const forbiddenCalls = [];
  let facade = null;
  const ctx = {
    dshHomePath: (...parts) => {
      if (parts.some(p => String(p).toLowerCase().includes('surfcore'))) {
        forbiddenCalls.push(['dshHomePath', parts]);
        throw new Error(`禁止访问 SurfCore 路径：${parts.join('/')}`);
      }
      return path.join(home, ...parts);
    },
    workspaceRegistry: { create: async p => ({ id: 'w-clean', path: p }) },
    effect: fn => cleanups.push(fn()),
    provide: (name, value) => { if (name === 'yuyu') facade = value; },
    get: name => {
      if (String(name).toLowerCase().includes('surfcore')) {
        forbiddenCalls.push(['ctx.get', name]);
        throw new Error(`禁止读取 SurfCore 服务：${name}`);
      }
      return null;
    },
    on: () => {},
  };

  await applyHost(ctx, { workspacePath: path.join(home, 'workspace') });
  assert.ok(facade, '宿主必须完成注册');

  const snap = facade.managementSnapshot();
  assert.equal(snap.version, '5.1.3');
  assert.equal(snap.memoryEnabled, true);
  assert.equal(facade.memoryEnabled, true);
  assert.equal(facade.growthEnabled, true);
  assert.equal(facade.growthToolsEnabled, false);
  assert.equal(snap.migration.memoryBackend, 'native');
  assert.equal(snap.migration.state, 'fresh-install');
  assert.equal(snap.bili.control.native, true);
  assert.equal(snap.bili.control.available, false);
  assert.equal(snap.bili.control.reason, 'bili-unavailable');
  assert.equal(snap.tokenUsage.bili.available, false);

  // 官方内置扩展发现与热启停（默认全部关闭）
  const listed = await facade.extensionsAdmin('list');
  const exts = listed.items ?? listed.extensions ?? [];
  const biliExt = exts.find(e => e.id === 'bilibili');
  const sts2Ext = exts.find(e => e.id === 'sts2');
  assert.ok(biliExt && sts2Ext, '应发现官方内置 bilibili 与 sts2 扩展');
  assert.equal(biliExt.active, false);
  assert.equal(sts2Ext.active, false);
  const desk = exts.find(e => e.id === 'coopanion');
  assert.equal(desk.enabled, false);
  assert.equal(desk.active, false);
  const desktop = op => facade.extensionsAdmin(op, { id: 'coopanion' });
  await desktop('enable');
  assert.equal((await desktop('panelData')).panels[0].data.state, 'waiting');
  const dir = path.join(home, 'yuyu-v3', 'coopanion');
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'registration.json'), '{}');
  await desktop('reload');
  assert.equal((await desktop('panelData')).panels[0].data.state, 'error');
  await desktop('disable');
  assert.deepEqual(facade.managementSnapshot().core.adapters.coopanion, { state: 'disabled', enabled: false });

  // 启用并停用 bilibili 扩展，期间零接触 SurfCore
  await facade.extensionsAdmin('enable', { id: 'bilibili' });
  const snapActive = facade.managementSnapshot();
  assert.equal(snapActive.bili.control.native, true);
  assert.equal(snapActive.bili.control.available, true);
  assert.ok(snapActive.nativeBili);
  await facade.extensionsAdmin('disable', { id: 'bilibili' });
  assert.equal(facade.managementSnapshot().bili.control.available, false);

  assert.deepEqual(forbiddenCalls, [], '纯净冷启动全程不得调用任何 SurfCore 路径或服务');
});

test('Phase 4 (A21)：旧 SurfCore 目录存在且布设诱饵文件时，native 运行态（含启用 B 站巡航）零访问', async t => {
  const home = makeTempDir('yuyu-v4-clean-forbidden-');
  const cleanups = [];
  t.after(async () => {
    for (const stop of cleanups.splice(0).reverse()) await stop();
    rmSync(home, { recursive: true, force: true });
  });

  // 在同一 DSH_HOME 下故意放置旧 SurfCore 诱饵文件（包含新 mtime 的 whale-night.json 与 token-usage）
  const decoySurfcore = path.join(home, 'surfcore');
  mkdirSync(path.join(decoySurfcore, 'characters', 'yuyu', 'bili'), { recursive: true });
  writeFileSync(path.join(decoySurfcore, 'characters', 'yuyu', 'bili', 'whale-night.json'), '{"decoy":true}');
  writeFileSync(path.join(decoySurfcore, 'token-usage-daily.json'), JSON.stringify({
    day: new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10),
    bili: { tokens: 999999, cost: 99.9 },
  }));

  const forbiddenCalls = [];
  let facade = null;
  const ctx = {
    dshHomePath: (...parts) => {
      if (parts.some(p => String(p).toLowerCase().includes('surfcore'))) {
        forbiddenCalls.push(['dshHomePath', parts]);
        throw new Error(`禁止访问 SurfCore 路径：${parts.join('/')}`);
      }
      return path.join(home, ...parts);
    },
    workspaceRegistry: { create: async p => ({ id: 'w-forbid', path: p }) },
    effect: fn => cleanups.push(fn()),
    provide: (name, value) => { if (name === 'yuyu') facade = value; },
    get: name => {
      if (String(name).toLowerCase().includes('surfcore')) {
        forbiddenCalls.push(['ctx.get', name]);
        throw new Error(`禁止读取 SurfCore 服务：${name}`);
      }
      return null;
    },
    on: () => {},
  };

  await applyHost(ctx, { workspacePath: path.join(home, 'workspace') });
  await facade.extensionsAdmin('enable', { id: 'bilibili' });

  const snap = facade.managementSnapshot();
  assert.equal(snap.migration.memoryBackend, 'native');
  // 绝不能误读旧 SurfCore 的 999999 token 诱饵
  assert.equal(snap.tokenUsage.bili.tokens, 0);
  assert.equal(snap.tokenUsage.bili.available, false);

  // 触发 B 站控制检查，也不得回读旧 SurfCore 的 whale-night.json
  const ctrlWake = await facade.biliAdmin('controlWake', { force: false });
  assert.equal(ctrlWake.ok, true);
  assert.notEqual(ctrlWake.reason, 'busy', 'v4 原生运行态不应被旧 SurfCore 诱饵文件阻断或探测');

  await facade.extensionsAdmin('disable', { id: 'bilibili' });
  assert.deepEqual(forbiddenCalls, [], '旧目录存在时 native 运行态全程零访问 SurfCore');
});

test('Phase 4：migrate-from-surfcore 停写激活前开启 checkLegacyScheduler 时拦截活跃旧巡航', async t => {
  const root = makeTempDir('yuyu-v4-mig-mutex-');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const sample = await createSurfcoreSample(root);
  const nightFile = path.join(sample.source, 'characters', 'yuyu', 'bili', 'whale-night.json');
  mkdirSync(path.dirname(nightFile), { recursive: true });
  writeFileSync(nightFile, JSON.stringify({ lastWakeAt: Date.now() }));

  const inspected = runMigration({ command: 'inspect', source: sample.source, target: sample.target });
  assert.equal(inspected.legacyScheduler.active, true);

  runMigration({ command: 'stage', source: sample.source, target: sample.target });
  assert.throws(
    () => runMigration({
      command: 'activate',
      source: sample.source,
      target: sample.target,
      allowReview: true,
      checkLegacyScheduler: true,
    }),
    /旧 SurfCore B 站巡航/,
    '旧巡航 3 分钟内仍有写入时，checkLegacyScheduler 必须拒绝 activate'
  );

  // 把旧文件 mtime 调回 10 分钟前，模拟旧 SurfCore 已停写
  const oldTime = new Date(Date.now() - 600_000);
  utimesSync(nightFile, oldTime, oldTime);
  const activated = runMigration({
    command: 'activate',
    source: sample.source,
    target: sample.target,
    allowReview: true,
    checkLegacyScheduler: true,
  });
  assert.equal(activated.ok, true);
  assert.equal(activated.state, 'native-ready');
});

test('Phase 4 终审回归 P0-1：native 启用 bilibili 重启宿主绝不清空已有公开兴趣与身份对齐文件', async t => {
  const home = makeTempDir('yuyu-v4-p01-bili-load-');
  const cleanups = [];
  t.after(async () => {
    for (const stop of cleanups.splice(0).reverse()) await stop();
    rmSync(home, { recursive: true, force: true });
  });

  const yuyuRoot = path.join(home, 'yuyu-v3');
  const extData = path.join(yuyuRoot, 'ext-data');
  const biliMem = path.join(extData, 'bilibili', 'memory');
  const runtimeDir = path.join(yuyuRoot, 'runtime');
  mkdirSync(biliMem, { recursive: true });
  mkdirSync(runtimeDir, { recursive: true });

  writeFileSync(path.join(extData, 'extensions-state.json'), JSON.stringify({
    version: 1,
    extensions: {
      bilibili: {
        enabled: true,
        approvedCapabilities: ['storage', 'routes', 'tools', 'panels', 'proactive', 'platforms', 'events', 'tokenUsage'],
        trustConfirmed: true,
        config: {},
      },
    },
  }));
  const interestFile = path.join(biliMem, 'yuyu-wechat-interests.md');
  const alignFile = path.join(biliMem, 'yuyu-wechat-align.md');
  const bootOnce = async () => {
    const localStops = [];
    let facade = null;
    await applyHost({
      dshHomePath: (...parts) => path.join(home, ...parts),
      workspaceRegistry: { create: async p => ({ id: 'w-p01', path: p }) },
      effect: fn => localStops.push(fn()),
      provide: (n, v) => { if (n === 'yuyu') facade = v; },
      get: () => null,
      on: () => {},
    }, { workspacePath: path.join(home, 'workspace') });
    return { facade, stop: async () => { for (const fn of localStops.reverse()) await fn(); } };
  };

  // 第 1 次启动：写入公开兴趣与身份对齐并落盘导出文件
  const run1 = await bootOnce();
  try {
    await run1.facade.biliAdmin('addInterest', { topic: '天文摄影' });
    await run1.facade.biliAdmin('upsertAlignment', { wechatId: 'wx_friend_1', wechatName: '天文好友', biliMid: '12345678', biliName: '星海漫游者', label: '天文同好' });
    assert.ok(readFileSync(interestFile, 'utf8').includes('天文摄影'));
    assert.ok(readFileSync(alignFile, 'utf8').includes('星海漫游者'));
  } finally {
    await run1.stop();
  }

  // 第 2 次冷重启：extensionHost.boot() 必须先于 interestSync/identityAlign.load()，绝不清空已有导出文件
  const run2 = await bootOnce();
  cleanups.push(run2.stop);
  await new Promise(r => setTimeout(r, 80));
  assert.ok(readFileSync(interestFile, 'utf8').includes('天文摄影'), '重启宿主后公开兴趣文件不得被清空');
  assert.ok(readFileSync(alignFile, 'utf8').includes('星海漫游者'), '重启宿主后身份对齐文件不得被清空');
  assert.notEqual(run2.facade.managementSnapshot().bili.interests.syncState, 'disabled-clean');
  assert.notEqual(run2.facade.managementSnapshot().bili.alignments.syncState, 'disabled-clean');
});

test('Phase 4 终审回归 P0-2：v3 仅试用/工作模式残留裸 host.sqlite 升级不锁死；仅桌宠无 bridge.local.json 正常打开记忆引擎', async t => {
  const home = makeTempDir('yuyu-v4-p02-upgrade-');
  const cleanups = [];
  t.after(async () => {
    for (const stop of cleanups.splice(0).reverse()) await stop();
    rmSync(home, { recursive: true, force: true });
  });

  // 场景 1：旧版仅试用/工作模式残留空 runtime/host.sqlite（无 bridge.local.json）
  const rtDir = path.join(home, 'yuyu-v3', 'runtime');
  mkdirSync(rtDir, { recursive: true });
  const db = new DatabaseSync(path.join(rtDir, 'host.sqlite'));
  db.exec('CREATE TABLE host_meta(key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  db.close();

  let facade = null;
  await applyHost({
    dshHomePath: (...parts) => path.join(home, ...parts),
    workspaceRegistry: { create: async p => ({ id: 'w-p02', path: p }) },
    effect: fn => cleanups.push(fn()),
    provide: (n, v) => { if (n === 'yuyu') facade = v; },
    get: () => null,
    on: () => {},
  }, { workspacePath: path.join(home, 'workspace') });

  const snap = facade.managementSnapshot();
  assert.equal(snap.migration.state, 'fresh-install');
  assert.equal(snap.core.state, 'ready');
  assert.equal(snap.persona.initialized, true);

  // 场景 2：仅桌宠用户完成迁移后无 bridge.local.json，createCore 仍自动打开原生记忆引擎以提供 core.identity
  const migRoot = makeTempDir('yuyu-v4-p02-desktop-');
  let coreDesktop = null;
  t.after(async () => {
    await coreDesktop?.stop?.();
    rmSync(migRoot, { recursive: true, force: true });
  });
  const sample = await createSurfcoreSample(migRoot);
  runMigration({ command: 'stage', source: sample.source, target: sample.target });
  runMigration({ command: 'activate', source: sample.source, target: sample.target, allowReview: true });
  mkdirSync(path.join(sample.target, 'coopanion'), { recursive: true });
  writeFileSync(path.join(sample.target, 'coopanion', 'registration.json'), JSON.stringify({ accountId: 'coop-1', epoch: 'ep-1' }));
  coreDesktop = await createCore({}, { dataDir: path.join(sample.target, 'runtime'), config: null, index: false });
  assert.equal(coreDesktop.native, true);
  assert.equal(coreDesktop.blocked, false);
  assert.ok(coreDesktop.identity, '仅桌宠原生用户无 bridge.local.json 时也必须打开记忆引擎提供 core.identity');
});

test('Phase 4 终审回归 P1-1 / P1-2 / P1-3：bridge 保护、任意目录名互斥探测与缺 mid 旧凭据自动回填', async t => {
  const root = makeTempDir('yuyu-v4-p1-fixes-');
  let st = null;
  let auth = null;
  t.after(() => {
    auth?.closeAllSessions?.();
    st?.close?.();
    rmSync(root, { recursive: true, force: true });
  });

  // P1-2: 非 surfcore 尾名目录 + 240s 写入仍在 360s 窗口内被拦截
  const customSource = path.join(root, 'surfcore-prod-backup');
  const nightFile = path.join(customSource, 'characters', 'yuyu', 'bili', 'whale-night.json');
  mkdirSync(path.dirname(nightFile), { recursive: true });
  writeFileSync(nightFile, '{}');
  const t240 = new Date(Date.now() - 240_000);
  utimesSync(nightFile, t240, t240);
  assert.equal(detectLegacySurfcoreActivity(customSource).active, true, '非 surfcore 尾名目录且 240s 内写入应被检出');

  // P1-1: 不存在 bridge.local.json 时传 --bridge 拒绝创建残缺文件；存在非 native bridge 时 requireBridgeSwitch 拦截漏传
  const sample = await createSurfcoreSample(path.join(root, 'mig'));
  runMigration({ command: 'stage', source: sample.source, target: sample.target });
  const missingBridge = path.join(sample.target, 'bridge.local.json');
  assert.throws(
    () => runMigration({ command: 'activate', source: sample.source, target: sample.target, bridgeFile: missingBridge, allowReview: true }),
    /不存在/,
    '绝不允许凭空创建残缺 bridge.local.json'
  );
  writeFileSync(missingBridge, JSON.stringify({ memoryBackend: 'surfcore', paused: true }));
  assert.throws(
    () => runMigration({ command: 'activate', source: sample.source, target: sample.target, allowReview: true, requireBridgeSwitch: true }),
    /--bridge/,
    '存在非 native bridge.local.json 且开启 requireBridgeSwitch 时，漏传 --bridge 必须被阻断'
  );

  // P1-3: 旧凭据缺 mid 时 readAccountSummary 不假报已登录，verifyCredentials 通过后自动回填 mid 使 getYuyuCredentials 生效
  st = createBiliStorage({ dataDir: path.join(root, 'bili-p13') });
  st.saveSettings({ self: { mid: '3546795374283235', name: '羽羽不爱营业' }, owner: { mid: '1850342402', name: '灰的尖顶帽' } });
  writeFileSync(st.yuyuCredFile, JSON.stringify({ sessdata: 'legacy_sess', bili_jct: 'legacy_jct' }));
  auth = createBiliAuth({
    storage: st,
    fetchImpl: async () => new Response(JSON.stringify({ code: 0, data: { isLogin: true, mid: 3546795374283235, uname: '羽羽不爱营业' } }), { status: 200 }),
  });
  assert.equal(auth.getYuyuCredentials(), null);
  const beforeSummary = auth.readAccountSummary('yuyu');
  assert.equal(beforeSummary.configured, false);
  assert.equal(beforeSummary.needsVerify, true);

  const verified = await auth.verifyCredentials('yuyu');
  assert.equal(verified.ok, true);
  assert.equal(auth.getYuyuCredentials()?.mid, '3546795374283235', 'verifyCredentials 必须自动回填 mid');
  assert.equal(auth.readAccountSummary('yuyu').configured, true);
});

test('v4.0.1 回归：旧 SurfCore 历史日记（legacyDigest）在原生模式下正常展示不隐藏，撤回源消息仍 fail-closed', async t => {
  const root = makeTempDir('yuyu-v4-legacy-diary-');
  let core = null;
  t.after(async () => {
    await core?.stop?.();
    rmSync(root, { recursive: true, force: true });
  });
  const sample = await createSurfcoreSample(root);
  runMigration({ command: 'stage', source: sample.source, target: sample.target });
  runMigration({ command: 'activate', source: sample.source, target: sample.target, allowReview: true });
  core = await createCore({}, {
    dataDir: path.join(sample.target, 'runtime'),
    config: { ...sample.config, memoryBackend: 'native', memoryEnabled: true, memoryGroupEnabled: true },
    index: false,
  });

  // 写入一条成对的用户+羽羽对话，并按旧 SurfCore 公式生成 diary_entries.sources 的 legacyDigest
  const at = Date.parse('2026-12-20T14:00:00+08:00');
  const originEventId = 'wxdb:legacy-diary-origin-1';
  const replyEventId = 'wxdb:legacy-diary-reply-1';
  const accountId = sample.config.accountId;
  const epoch = sample.config.generation;
  const chatId = sample.config.peers[0].chatId;
  core.narrative.addDialogue({
    channel: 'wechat', accountId, epoch, conversationId: chatId, chatType: 'private',
    speakerId: chatId, eventId: originEventId, role: 'user', occurredAt: at - 1000, text: '今天傍晚的云像棉花糖一样。',
  });
  core.narrative.addDialogue({
    channel: 'wechat', accountId, epoch, conversationId: chatId, chatType: 'private',
    speakerId: accountId, eventId: replyEventId, originId: originEventId, role: 'assistant', occurredAt: at, text: '那你可得拍下来给我看看呀。',
  });

  const rec = core.narrative.dialogue({ channel: 'wechat', accountId, epoch, eventId: replyEventId });
  assert.ok(rec);
  const legacyDigest = createHash('sha256').update(JSON.stringify({
    role: 'assistant', occurredAt: at, text: '那你可得拍下来给我看看呀。',
    originId: originEventId, subject: accountId, chatId,
  })).digest('hex');
  assert.notEqual(legacyDigest, rec.narrative.digest, '新旧摘要算法确实不同');
  assert.equal(rec.narrative.legacyDigest, legacyDigest, 'NarrativeStore 必须提供旧 SurfCore 兼容摘要');

  const diary = openDiary({
    ctx: { get: () => null },
    core,
    withSources: run => run(() => true),
    busy: () => false,
  });
  diary.save('2026-12-20', 'private', 'ready', {
    title: '傍晚的棉花糖云',
    body: '今天聊到傍晚的云像棉花糖，顺手记下来。',
    sources: [{ id: rec.id, digest: legacyDigest }],
  });

  // 1. 翻看历史日记：旧 SurfCore digest 必须校验通过，绝不能把日记改写成 hidden
  const view1 = diary.view('2026-12-20');
  const priv1 = view1.books.find(b => b.book === 'private');
  assert.equal(priv1.status, 'ready');
  assert.equal(priv1.title, '傍晚的棉花糖云');
  assert.match(priv1.body, /棉花糖/);

  // 2. 若源消息被撤回：依然必须 fail-closed 隐藏
  core.policy.revokeSource(originEventId, 'test-revoke');
  const view2 = diary.view('2026-12-20');
  const priv2 = view2.books.find(b => b.book === 'private');
  assert.equal(priv2.status, 'hidden');
});



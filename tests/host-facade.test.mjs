import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, mkdirSync, writeFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {apply} from '../src/host/index.js';
import {Ledger} from '../src/delivery/ledger.js';
import {ChatRegistry} from '../src/delivery/chat-registry.js';

test('宿主门面暴露逐聊天重置，与全局重置共用同一条控制链', async t => {
  const home = mkdtempSync(path.join(tmpdir(), 'yuyu-facade-'));
  let facade;
  const ctx = {
    dshHomePath: (...parts) => path.join(home, ...parts),
    workspaceRegistry: {create: async p => ({id: 'w1', path: p})},
    effect: () => () => {},
    provide: (name, value) => { if(name==='yuyu')facade = value; },
    get: () => null,
    on: () => {},
  };
  await apply(ctx, {workspacePath: path.join(home, 'workspace')});
  assert.equal(typeof facade.resetChat, 'function');
  assert.equal(typeof facade.resetSessions, 'function');
  assert.equal(typeof facade.growthContext, 'function');
  assert.equal(typeof facade.growthForSession, 'function');
  assert.equal(typeof facade.growthAdmin, 'function');
  assert.equal(facade.growthEnabled, false);
  assert.equal(facade.growthContext('missing'), '');
  assert.throws(() => facade.growthAdmin('list', {}), /未启用/);
  assert.throws(() => facade.resetChat('group', '10000000001@chatroom'), /未启用/);
});

test('Bug 6 (3.2.6): 微信暂停冷启动时 managementSnapshot 与 configure 仍返回实时 capabilities 与完整 peers（含 chatId/isMaster 与已发现聊天）', async t => {
  const home = mkdtempSync(path.join(tmpdir(), 'yuyu-paused-facade-'));
  const cleanups = [];
  t.after(async () => {
    for (const stop of cleanups.reverse()) await stop();
    rmSync(home, { recursive: true, force: true });
  });

  const yuyuDir = path.join(home, 'yuyu-v3');
  const dataDir = path.join(yuyuDir, 'runtime');
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(path.join(yuyuDir, 'bridge.local.json'), JSON.stringify({
    version: 1,
    mode: 'test-private',
    accountId: 'wxid_bot',
    generation: 'gen-1',
    pythonPath: 'python',
    dbRoot: 'db',
    accountDirectory: 'acc',
    keysFile: 'keys.json',
    paused: true,
    peers: [{ chatType: 'private', chatId: 'owner_wx', displayName: '主人私聊', alias: 'master', focusPolicy: 'background-only', isMaster: true }],
    groups: [{ chatType: 'group', chatId: '10001@chatroom', displayName: '种子群', focusPolicy: 'background-only', groupMode: 'regular' }],
    memorySharing: { ownerUnified: false, ownerRecentBridge: false, ownerRecentHours: 4, ownerRecentItems: 4, trustedChats: [] },
  }, null, 2));

  const ledger = new Ledger(path.join(dataDir, 'host.sqlite'));
  new ChatRegistry({ ledger, accountId: 'wxid_bot', generation: 'gen-1' });
  ledger.upsertChat('wxid_bot', 'gen-1', {
    chatType: 'group', chatId: '20002@chatroom', displayName: '自动发现熟人群',
    groupMode: 'regular', replying: true, source: 'discovered',
  }, 1000);
  ledger.close();

  let facade;
  const ctx = {
    dshHomePath: (...parts) => path.join(home, ...parts),
    workspaceRegistry: { create: async p => ({ id: 'w1', path: p }) },
    effect: fn => { cleanups.push(fn()); },
    provide: (name, value) => { if (name === 'yuyu') facade = value; },
    get: () => null,
    on: () => {},
  };
  await apply(ctx, { workspacePath: path.join(home, 'workspace') });

  const initial = facade.managementSnapshot();
  assert.equal(initial.state, 'stopped');
  assert.deepEqual(initial.capabilities?.memorySharing, {
    ownerUnified: false,
    ownerRecentBridge: false,
    ownerRecentHours: 4,
    ownerRecentItems: 4,
    trustedChats: [],
    trustedRecentBridgeChats: [],
    trustedRecentBridgeMode: 'overlap-or-recent',
  });
  const master = initial.peers.find(p => p.chatId === 'owner_wx');
  const discovered = initial.peers.find(p => p.chatId === '20002@chatroom');
  assert.equal(master?.isMaster, true);
  assert.equal(discovered?.name, '自动发现熟人群');

  const saved = await facade.configure({
    memorySharing: { ownerUnified: true, ownerRecentBridge: true, ownerRecentHours: 6, ownerRecentItems: 5, trustedChats: ['20002@chatroom'] },
  });
  assert.equal(saved.restarted, false);
  assert.equal(saved.capabilities?.memorySharing?.ownerUnified, true);
  assert.deepEqual(saved.capabilities?.memorySharing?.trustedChats, ['20002@chatroom']);

  const after = facade.managementSnapshot();
  assert.equal(after.capabilities?.memorySharing?.ownerRecentHours, 6);
  assert.deepEqual(after.capabilities?.memorySharing?.trustedChats, ['20002@chatroom']);
});

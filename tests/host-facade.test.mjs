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
  const cleanups=[];
  t.after(async()=>{
    for(const stop of cleanups.reverse())await stop();
    rmSync(home,{recursive:true,force:true});
  });
  const ctx = {
    dshHomePath: (...parts) => path.join(home, ...parts),
    workspaceRegistry: {create: async p => ({id: 'w1', path: p})},
    effect: fn => cleanups.push(fn()),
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
  assert.equal(facade.memoryEnabled, true);
  assert.equal(facade.growthEnabled, true);
  assert.equal(facade.growthContext('missing'), '');
  assert.deepEqual(facade.growthAdmin('list', {}).items, []);
  assert.throws(() => facade.resetChat('group', '57455715849@chatroom'), /未启用/);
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
    memoryEnabled: true,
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
  ledger.receive([{version:1,eventId:'wxdb:abcdef12345678',accountId:'wxid_bot',generation:'gen-1',
    chatType:'group',chatId:'20002@chatroom',senderId:'wxid_hidden',sourceCursor:'cursor',sentAt:1000,kind:'text',text:'私密原文'}]);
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
  assert.equal(initial.ownerConflict,false);
  assert.equal(initial.rollingSummary.skipped,true);
  assert.match(initial.rollingSummary.reason,/长期记忆/);
  assert.equal(initial.deliveryTraces[0].category,'paused');
  assert.equal(initial.deliveryTraces[0].steps.length,5);
  assert.doesNotMatch(JSON.stringify(initial.deliveryTraces),/wxid|chatroom|私密原文/);
  const { effectiveScopes, ...sharing } = initial.capabilities.memorySharing;
  assert.ok(effectiveScopes.items.some(item => item.chatId === 'owner_wx'));
  assert.deepEqual(sharing, {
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

  assert.equal(initial.configVersion, 1);
  const saving = facade.configure({
    expectedConfigVersion: initial.configVersion,
    memorySharing: { ownerUnified: true, ownerRecentBridge: true, ownerRecentHours: 6, ownerRecentItems: 5, trustedChats: ['20002@chatroom'] },
  });
  const stale = facade.configure({ expectedConfigVersion: initial.configVersion, memorySharing: { trustedChats: [] } });
  await assert.rejects(stale, { code: 'config.version-conflict', message: /刷新/ });
  const saved = await saving;
  assert.equal(saved.configVersion, 2);
  assert.equal(facade.managementSnapshot().configVersion, 2);
  await assert.rejects(facade.configure({ expectedConfigVersion: 2, unexpected: true }), /不接受修改/);
  assert.equal(saved.restarted, false);
  assert.equal(saved.capabilities?.memorySharing?.ownerUnified, true);
  assert.deepEqual(saved.capabilities?.memorySharing?.trustedChats, ['20002@chatroom']);

  const after = facade.managementSnapshot();
  assert.notDeepEqual(after.capabilities.memorySharing.effectiveScopes, effectiveScopes);
  assert.deepEqual(saved.capabilities.memorySharing.effectiveScopes, after.capabilities.memorySharing.effectiveScopes);
  assert.equal(after.capabilities?.memorySharing?.ownerRecentHours, 6);
  assert.deepEqual(after.capabilities?.memorySharing?.trustedChats, ['20002@chatroom']);
  const {syncBuiltinESMExports}=await import('node:module');
  const {default:io}=await import('node:fs/promises');
  const read=io.readFile;
  const blocked=Promise.withResolvers(),entered=Promise.withResolvers();
  const memory=path.join(home,'surfcore','characters','yuyu','memory');
  mkdirSync(path.join(memory,'yuyu-wechat-align.md'),{recursive:true});
  const file=path.join(yuyuDir,'bridge.local.json');
  io.readFile=async(name,...rest)=>{
    if(name===path.join(memory,'yuyu-wechat-interests.md')){
      entered.resolve();
      await blocked.promise;
    }
    return read(name,...rest);
  };
  syncBuiltinESMExports();
  let timer;
  try{
    const timeout=new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('外部同步阻塞控制链')),4000);});
    const result=await Promise.race([facade.configure({memorySharing:{trustedChats:[]}}),timeout]);
    await Promise.race([entered.promise,timeout]);
    assert.equal(result.configApplied,true);
    assert.equal(result.bili.interests.retryPending,true);
    assert.ok(!result.capabilities.memorySharing.effectiveScopes.items.some(p=>p.kind==='trusted-chat'));
    await Promise.race([facade.setRunning(false),timeout]);
    assert.equal(facade.managementSnapshot().configVersion,result.configVersion+1);
    const disk=JSON.parse(await read(file,'utf8'));
    assert.equal('expectedConfigVersion' in disk,false);
    assert.equal(disk.paused,true);
    assert.deepEqual(disk.memorySharing.trustedChats,[]);
    const check=new Ledger(path.join(dataDir,'host.sqlite'));
    try{assert.ok(check.db.prepare("SELECT 1 FROM bili_export_jobs WHERE name='interests'").get());}
    finally{check.close();}
  }finally{
    clearTimeout(timer);
    io.readFile=read;
    syncBuiltinESMExports();
    blocked.resolve();
  }
  const prior=facade.managementSnapshot();
  assert.ok(prior.hostSessionId);
  const retry=await facade.biliAdmin('retryExport');
  assert.equal(retry.interests.retryPending,false);
  assert.equal(retry.alignments.retryPending,true);
  for(const close of cleanups.splice(0).reverse())await close();
  await apply(ctx,{workspacePath:path.join(home,'workspace')});
  const restarted=facade.managementSnapshot();
  assert.ok(restarted.configVersion>prior.configVersion);
  assert.notEqual(restarted.hostSessionId,prior.hostSessionId);
});

test('暂停时关闭数据库失败仍持久化暂停并保留同一运行时供重试',async t=>{
  const home=mkdtempSync(path.join(tmpdir(),'yuyu-stop-retry-'));
  const cleanup=[];
  const {syncBuiltinESMExports}=await import('node:module');
  const {default:children}=await import('node:child_process');
  const {EventEmitter}=await import('node:events');
  const spawn=children.spawn;
  const dir=path.join(home,'yuyu-v3');
  mkdirSync(dir);
  const file=path.join(dir,'bridge.local.json');
  writeFileSync(file,JSON.stringify({version:1,mode:'test-private',accountId:'bot',generation:'gen',
    pythonPath:process.execPath,dbRoot:'fixture',accountDirectory:'fixture',keysFile:'fixture',memoryEnabled:false,
    peers:[{chatType:'private',chatId:'peer',displayName:'朋友',alias:'friend',focusPolicy:'background-only'}]}));
  let facade;
  children.spawn=()=>{const worker=new EventEmitter();
    worker.stdout=new EventEmitter();worker.stderr=new EventEmitter();
    worker.stdin={on(){},write(){},end(){worker.emit('exit',0);}};
    return worker;};
  syncBuiltinESMExports();
  try{
    await apply({dshHomePath:(...parts)=>path.join(home,...parts),agents:new Map(),sessions:{},
      workspaceRegistry:{create:async p=>({id:'w',path:p})},effect:fn=>cleanup.push(fn()),
      provide:(name,v)=>{if(name==='yuyu')facade=v;},get:()=>null,on(){}});
    const close=Ledger.prototype.close;
    let failed;
    t.mock.method(Ledger.prototype,'close',function(){
      if(!failed){failed=this;throw Error('SQLITE_BUSY');}
      return close.call(this);
    });
    await assert.rejects(facade.setRunning(false),/SQLITE_BUSY/);
    assert.equal(JSON.parse((await import('node:fs')).readFileSync(file,'utf8')).paused,true);
    assert.equal(failed.db.isOpen,true);
    await facade.setRunning(false);
    assert.equal(failed.db.isOpen,false);
  }finally{
    children.spawn=spawn;syncBuiltinESMExports();
    for(const stop of cleanup.reverse())await stop();
    rmSync(home,{recursive:true,force:true});
  }
});

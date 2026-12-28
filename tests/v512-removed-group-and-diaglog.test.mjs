import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Ledger } from '../src/delivery/ledger.js';
import { ChatRegistry } from '../src/delivery/chat-registry.js';
import { withWechatRegistry } from '../src/adapters/wechat/registry-view.js';
import { DiagnosticLogger, chatHashOf } from '../src/host/diag-log.js';
import { createWechatWizard } from '../src/host/wechat-wizard.js';
import { TextDispatcher } from '../src/harness/text-dispatcher.js';

function tmpDir(prefix) {
  return mkdtempSync(path.join(tmpdir(), prefix));
}

test('v5.1.2 ChatRegistry: discovery=false 移除群停用并标为 removed，重加回自动恢复 replying', t => {
  const dir = tmpDir('yuyu-reg-v512-');
  const dbPath = path.join(dir, 'host.sqlite');
  const ledger = new Ledger(dbPath);
  t.after(() => { ledger.close(); rmSync(dir, { recursive: true, force: true }); });

  const owner = { chatType: 'private', chatId: 'wxid_owner', displayName: '主人', isMaster: true };
  const grp = { chatType: 'group', chatId: '999990001@chatroom', displayName: '测试群', groupMode: 'regular' };

  const reg1 = new ChatRegistry({ ledger, accountId: 'acc1', generation: 'g1', seeds: [owner, grp], discovery: false });
  assert.equal(reg1.list().length, 2);
  assert.equal(reg1.get(grp.chatId)?.replying, true);

  // 向导移除测试群并重启（discovery=false）
  const reg2 = new ChatRegistry({ ledger, accountId: 'acc1', generation: 'g1', seeds: [owner], discovery: false });
  assert.equal(reg2.list().length, 1);
  assert.equal(reg2.get(grp.chatId), null);
  assert.equal(reg2.has('group', grp.chatId), false);
  const rawRow = ledger.getChat('acc1', 'g1', 'group', grp.chatId);
  assert.equal(rawRow.source, 'removed');
  assert.equal(rawRow.replying, 0);
  // 不允许在 discovery=false 时直接给已移除群开启回复
  assert.equal(reg2.setReplying('group', grp.chatId, true), false);
  // withWechatRegistry 只读视图也过滤已移除群
  withWechatRegistry(dbPath, { accountId: 'acc1', generation: 'g1', discovery: false, peers: [owner], groups: [] }, view => {
    assert.equal(view.list().length, 1);
    assert.equal(view.get(grp.chatId), undefined);
  });

  // 之后重新把测试群加回名单：自动恢复 configured 与 replying=true
  const reg3 = new ChatRegistry({ ledger, accountId: 'acc1', generation: 'g1', seeds: [owner, grp], discovery: false });
  assert.equal(reg3.list().length, 2);
  assert.equal(reg3.get(grp.chatId)?.replying, true);
  assert.equal(reg3.get(grp.chatId)?.source, 'configured');
});

test('v5.1.2 groupCrossTalk 过滤已移除群并忽略超过 12 小时的停采僵尸群消息', t => {
  const dir = tmpDir('yuyu-ct-v512-');
  const ledger = new Ledger(path.join(dir, 'host.sqlite'));
  t.after(() => { ledger.close(); rmSync(dir, { recursive: true, force: true }); });

  const owner = { chatType: 'private', chatId: 'wxid_owner', displayName: '主人', isMaster: true };
  const activeGrp = { chatType: 'group', chatId: '10001@chatroom', displayName: '活跃群', groupMode: 'regular' };
  const removedGrp = { chatType: 'group', chatId: '10002@chatroom', displayName: '移除群', groupMode: 'regular' };

  new ChatRegistry({ ledger, accountId: 'acc1', generation: 'g1', seeds: [owner, activeGrp, removedGrp], discovery: false });
  const nowMs = Date.UTC(2026, 11, 28, 12, 0, 0);
  const mkEv = (id, chatId, sentAt, text) => ({
    version: 1, accountId: 'acc1', generation: 'g1', eventId: id, chatType: 'group', chatId,
    senderId: 'wxid_member', sentAt, kind: 'text', text, sourceCursor: JSON.stringify({ shard: 's0', localId: 1 }),
  });
  ledger.receive([
    mkEv('wxdb:old-active', activeGrp.chatId, nowMs - 20 * 3600 * 1000, '昨天的旧消息'),
    mkEv('wxdb:fresh-removed', removedGrp.chatId, nowMs - 5 * 60 * 1000, '已移除群的新消息'),
    mkEv('wxdb:fresh-active', activeGrp.chatId, nowMs - 5 * 60 * 1000, '活跃群刚聊的事'),
  ], nowMs);

  // 移除 removedGrp
  const reg = new ChatRegistry({ ledger, accountId: 'acc1', generation: 'g1', seeds: [owner, activeGrp], discovery: false });
  const dispatcher = new TextDispatcher({
    ledger, sessions: {}, workspace: { id: 'w' }, accountId: 'acc1', generation: 'g1',
    peers: [owner, activeGrp], registry: reg, crossTalk: { mode: 'all', messages: 4, chars: 60 },
    boundary: { canRead: () => true },
  });
  const sourceIds = new Set();
  const talk = dispatcher.groupCrossTalk({
    accountId: 'acc1', generation: 'g1', chatType: 'private', chatId: owner.chatId, sentAt: nowMs,
  }, sourceIds);
  assert.ok(talk);
  assert.equal(talk.lines.length, 1);
  assert.match(talk.lines[0], /活跃群刚聊的事/);
  assert.deepEqual([...sourceIds], ['wxdb:fresh-active']);
});

test('v5.1.2 Ledger 接收 blocked:memory-source-invalid 并输出清晰中文诊断摘要', t => {
  const dir = tmpDir('yuyu-ledger-v512-');
  const ledger = new Ledger(path.join(dir, 'host.sqlite'));
  t.after(() => { ledger.close(); rmSync(dir, { recursive: true, force: true }); });

  const owner = { chatType: 'private', chatId: 'wxid_owner', displayName: '主人', isMaster: true };
  const nowMs = 1700000000000;
  ledger.receive([{
    version: 1, accountId: 'acc1', generation: 'g1', eventId: 'wxdb:ev1', chatType: 'private',
    chatId: owner.chatId, senderId: owner.chatId, sentAt: nowMs, kind: 'text', text: '你好',
    sourceCursor: JSON.stringify({ shard: 's0', localId: 1 }),
  }], nowMs);
  const [cmdId] = ledger.enqueue({
    eventId: 'wxdb:ev1', sessionId: 's1', turnId: 't1', texts: ['回复'],
    focusPolicy: 'background-only', expiresAt: nowMs + 60000,
  });
  const leased = ledger.claim('acc1', nowMs, 30000, 'g1', ['private:wxid_owner']);
  assert.equal(leased.command_id, cmdId);
  ledger.result({
    commandId: cmdId, leaseId: leased.lease_id, status: 'failed', code: 'blocked:memory-source-invalid', evidence: null,
  }, nowMs + 100);
  const traces = ledger.recentTraces('acc1', 'g1', [owner], { runtimeState: 'ready' });
  assert.equal(traces.length, 1);
  assert.match(traces[0].summary, /历史记忆来源校验未通过/);
});

test('v5.1.2 DiagnosticLogger 脱敏落盘、按级别/模块筛选与一键导出脱敏排障报告', t => {
  const dir = tmpDir('yuyu-diaglog-v512-');
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const logsDir = path.join(dir, 'logs');
  const fixedNow = Date.UTC(2026, 11, 28, 6, 30, 0);
  const logger = new DiagnosticLogger({ dir: logsDir, now: () => fixedNow });
  logger.record({
    level: 'warn',
    module: 'worker.sender',
    stage: 'check_memory_sources',
    outcome: 'blocked:memory-source-invalid',
    chatType: 'private',
    chatId: 'wxid_secret_owner_123',
    commandId: 'cmd-123456',
    reason: 'failed for wxid_secret_owner_123 in 999990001@chatroom at C:\\Users\\DemoUser\\keys.json sk-1234567890abcdef',
    marks: { accepted: 2, draftVerified: 120 },
  });
  logger.record({
    level: 'info',
    module: 'host.bridge',
    stage: 'state',
    outcome: 'ready',
  });

  const all = logger.query({ limit: 50 });
  assert.equal(all.items.length, 2);
  const warnOnly = logger.query({ level: 'warn', module: 'worker' });
  assert.equal(warnOnly.items.length, 1);
  const item = warnOnly.items[0];
  assert.equal(item.chatHash, chatHashOf('wxid_secret_owner_123'));
  assert.doesNotMatch(item.reason, /wxid_secret_owner_123|999990001@chatroom|C:\\Users|sk-123456/);
  assert.deepEqual(item.marks, { accepted: 2, draftVerified: 120 });

  const report = logger.exportText({ meta: { pluginVersion: '5.1.2' }, traces: [] });
  assert.match(report, /脱敏排障诊断报告/);
  assert.match(report, /pluginVersion: 5\.1\.2/);
  assert.match(report, /blocked:memory-source-invalid/);
  assert.doesNotMatch(report, /wxid_secret_owner_123|999990001@chatroom|sk-123456/);

  // 重启实例自动从磁盘预热读取
  const reloaded = new DiagnosticLogger({ dir: logsDir, now: () => fixedNow });
  assert.equal(reloaded.query().items.length, 2);

  // P1-4 / P2-8 / P2-9 回归：Cookie、64位hex密钥、伪造 chatHash/outcome 全部脱敏，轮转 .prev.jsonl 重启不丢失，超 7 天内存自动裁剪
  let clock = fixedNow;
  const rotDir = path.join(dir, 'logs-rot');
  const rot = new DiagnosticLogger({ dir: rotDir, maxFileBytes: 220, retainDays: 7, now: () => clock });
  rot.record({
    level: 'warn',
    module: 'worker.stderr',
    stage: 'wxid_stage_leak',
    outcome: 'sk-FakeSecret123456',
    chatHash: 'wxid_bad_hash',
    reason: `Cookie: sessionid=TEST_ONLY; db_key=${'a'.repeat(64)}`,
  });
  rot.record({ level: 'info', module: 'host.bridge', stage: 'after_rot', outcome: 'ready' });
  const rotExport = rot.exportText({});
  assert.doesNotMatch(rotExport, /TEST_ONLY|aaaa{16}|wxid_stage_leak|wxid_bad_hash|sk-FakeSecret/);
  // 重启后同时加载 .prev.jsonl 与主文件
  const rotReload = new DiagnosticLogger({ dir: rotDir, maxFileBytes: 220, retainDays: 7, now: () => clock });
  assert.equal(rotReload.query().items.length, 2);
  // 推进 9 天后旧内存日志自动裁剪，不再导出
  clock += 9 * 24 * 3600 * 1000;
  assert.equal(rot.query().items.length, 0);
});

test('v5.1.2 ChatRegistry: discovery=true 切到 false 停用旧 discovered 群；切回 true 时重新发现可恢复', t => {
  const dir = tmpDir('yuyu-disc-v512-');
  const dbPath = path.join(dir, 'host.sqlite');
  const ledger = new Ledger(dbPath);
  t.after(() => { ledger.close(); rmSync(dir, { recursive: true, force: true }); });

  const owner = { chatType: 'private', chatId: 'wxid_owner', displayName: '主人', isMaster: true };
  const discGrp = { chatType: 'group', chatId: '20001@chatroom', displayName: '自动发现群', groupMode: 'regular' };

  const reg1 = new ChatRegistry({ ledger, accountId: 'acc1', generation: 'g1', seeds: [owner], discovery: true });
  reg1.upsertDiscovered([discGrp]);
  reg1.setReplying('group', discGrp.chatId, true);
  assert.equal(reg1.get(discGrp.chatId)?.replying, true);

  // 切到白名单模式且未勾选 discGrp：必须停用并标 removed
  const reg2 = new ChatRegistry({ ledger, accountId: 'acc1', generation: 'g1', seeds: [owner], discovery: false });
  assert.equal(reg2.get(discGrp.chatId), null);
  const rawRemoved = ledger.getChat('acc1', 'g1', 'group', discGrp.chatId);
  assert.equal(rawRemoved.source, 'removed');
  assert.equal(rawRemoved.replying, 0);

  // 切回自动发现模式并重新发现 discGrp：恢复为 discovered（默认不自动回话）并重新可见
  const reg3 = new ChatRegistry({ ledger, accountId: 'acc1', generation: 'g1', seeds: [owner], discovery: true });
  reg3.upsertDiscovered([discGrp]);
  assert.equal(reg3.get(discGrp.chatId)?.source, 'discovered');
  assert.equal(reg3.get(discGrp.chatId)?.replying, false);
});

test('v5.1.2 wechatWizard status 返回 boundAccount 与 configuredChats 供 1 步加群复用', async t => {
  const dir = tmpDir('yuyu-wiz-v512-');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const dbRoot = path.join(dir, 'xwechat_files');
  mkdirSync(path.join(dbRoot, 'wxid_acc_1234'), { recursive: true });
  writeFileSync(path.join(dir, 'keys.json'), JSON.stringify({ 'message_0.db': 'a'.repeat(64) }));

  const cfg = {
    accountId: 'wxid_acc',
    accountDirectory: 'wxid_acc_1234',
    dbRoot,
    discovery: false,
    peers: [{ chatType: 'private', chatId: 'wxid_owner', displayName: '主人', isMaster: true }],
    groups: [{ chatType: 'group', chatId: '10001@chatroom', displayName: '好友群', groupMode: 'regular' }],
  };
  const wizard = createWechatWizard({
    home: dir,
    getConfig: () => cfg,
    bridgeState: () => 'ready',
    restart: async () => {},
  });
  const st = await wizard({ op: 'status' });
  assert.equal(st.ok, true);
  assert.deepEqual(st.boundAccount, {
    dbRoot, accountDirectory: 'wxid_acc_1234', accountId: 'wxid_acc', discovery: false,
  });
  assert.equal(st.configuredChats.peers.length, 1);
  assert.equal(st.configuredChats.groups.length, 1);
  assert.equal(st.configuredChats.groups[0].chatId, '10001@chatroom');
});

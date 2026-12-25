import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { setImmediate as nextTick } from 'node:timers/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createBiliInterestSync, extractPublicInterests, INTERESTS_BEGIN, INTERESTS_END,
  sanitizePublicTopic, upsertMarkedSection } from '../src/bili/interest-sync.js';
import { ALIGN_BEGIN, ALIGN_END, createIdentityAlign } from '../src/bili/identity-align.js';
import { createBiliFeed } from '../src/bili/bili-feed.js';
import { IdentityService } from '../src/core/identity.js';
import { MemoryPolicy } from '../src/core/policy.js';
import { Ledger } from '../src/delivery/ledger.js';
import { TextDispatcher } from '../src/harness/text-dispatcher.js';
import { apply as applyHost } from '../src/host/index.js';
import { applyCapabilityConfig, capabilitiesFromConfig } from '../src/host/bridge-runtime.js';
import { DEFAULT_BILI_BRIDGE, normalizeBiliBridgeConfig, validateBridgeConfig } from '../src/host/config-schema.js';
import { backupPausedRuntime } from '../src/host/local-backup.js';
import { managementHandler } from '../src/host/management.js';
import { MemoryStore } from '../src/memory/store.js';

const wx = 'wxid_fixture_reverse';
const custom = 'FixtureWechatHandle';
const mid = '00001';
const secondMid = '00002';
const groupId = '00000@chatroom';
const now = 1_800_000_000_000;
const bridge = {
  version: 1, mode: 'test-private', accountId: 'wxid_fixture_bridge', generation: 'fixture-era', paused: true,
  pythonPath: 'fixture-python', dbRoot: 'fixture-db', accountDirectory: 'fixture-directory', keysFile: 'fixture.json',
  peers: [{ chatId: wx, chatType: 'private', displayName: '合成私聊昵称', alias: '合成私聊别名', focusPolicy: 'background-only' }],
  groups: [{ chatId: groupId, chatType: 'group', displayName: '合成群名', focusPolicy: 'background-only',
    groupMode: 'regular', members: { [custom]: '合成群成员' } }],
};
const entry = { wechatId: wx, wechatName: '合成微信备注', biliMid: mid, biliName: '公开合成昵称', label: '星图友人' };
const section = (begin, text, end) => [begin, text, end].join('\n');
const read = file => readFile(file, 'utf8');
const absent = file => assert.rejects(read(file), { code: 'ENOENT' });
const topics = status => status.synced.map(row => row.topic);

async function sandbox(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'yuyu-bili-reverse-'));
  const cleanups = [];
  t.after(async () => {
    try { for (const cleanup of cleanups.reverse()) await cleanup(); }
    finally { await rm(root, { recursive: true, force: true }); }
  });
  return { root, cleanups, dataDir: path.join(root, 'state'), targetPath: path.join(root, 'surfcore', 'prompt.md') };
}

async function seedTarget(targetPath, text) {
  await mkdir(path.dirname(targetPath), { recursive: true });
  await writeFile(targetPath, text);
}

test('Stage 3 配置补齐 3.3.9–3.4.1 旧字段，局部热更新和严格校验共用单真源', () => {
  const defaults = { interestSyncEnabled: true, interestIncludeOwnerPrivate: true, interestSyncIntervalSec: 600,
    interestMaxItems: 12, alignmentEnabled: true };
  const legacyConfigs = [undefined, { enabled: false, refreshIntervalSec: 180 }, { shareMinScore: 15, dynamicsPollIntervalSec: 240 }];
  for (const biliBridge of legacyConfigs) {
    const raw = { ...bridge, ...(biliBridge ? { biliBridge } : {}) };
    const validated = validateBridgeConfig(raw);
    assert.deepEqual(capabilitiesFromConfig(validated).biliBridge, { ...DEFAULT_BILI_BRIDGE, ...biliBridge, ...defaults });
    if (biliBridge) assert.deepEqual(validated.biliBridge, normalizeBiliBridgeConfig(biliBridge));
    const updated = applyCapabilityConfig(raw, { biliBridge: { interestSyncEnabled: false, interestIncludeOwnerPrivate: false, interestSyncIntervalSec: 7200,
      interestMaxItems: 1, alignmentEnabled: false } });
    assert.equal(updated.biliBridge.refreshIntervalSec, biliBridge?.refreshIntervalSec ?? 600);
    assert.equal(updated.biliBridge.alignmentEnabled, false);
    assert.equal(updated.biliBridge.interestSyncIntervalSec, 7200);
    assert.equal(updated.biliBridge.interestIncludeOwnerPrivate, false);
  }
  for (const [key, values] of Object.entries({ interestSyncEnabled: ['true', null], interestIncludeOwnerPrivate: [0, 'true'], alignmentEnabled: [1, null],
    interestSyncIntervalSec: [59, 7201, 60.5, '60'], interestMaxItems: [0, 31, 1.5, '1'], unknown: [true] })) {
    for (const value of values) {
      const config = { [key]: value };
      assert.throws(() => normalizeBiliBridgeConfig(config), new RegExp(key));
      assert.throws(() => validateBridgeConfig({ ...bridge, biliBridge: config }), new RegExp(key));
      assert.throws(() => applyCapabilityConfig(bridge, { biliBridge: config }), new RegExp(key));
    }
  }
});

test('Markdown 定界块原位替换保留 BOM、混合换行、块外空格和末行', () => {
  const original = '\uFEFF# 本地标题\r\n\r\n  \n末行有空白   ';
  const marker = section(INTERESTS_BEGIN, '- 天文摄影', INTERESTS_END);
  const generated = upsertMarkedSection(original, INTERESTS_BEGIN, INTERESTS_END, marker);
  assert.equal(generated, `\uFEFF${marker.replaceAll('\n', '\r\n')}\r\n${original.slice(1)}`);
  assert.equal(upsertMarkedSection(generated, INTERESTS_BEGIN, INTERESTS_END, ''), original);
  const before = '# 上方\r\n\r\n';
  const after = '\n下方  \r\n';
  const embedded = `${before}${marker}\n${after}`;
  const replacement = marker.replace('天文摄影', '海洋生物');
  assert.equal(upsertMarkedSection(embedded, INTERESTS_BEGIN, INTERESTS_END, replacement), `${before}${replacement}\n${after}`);
  assert.equal(upsertMarkedSection(embedded, INTERESTS_BEGIN, INTERESTS_END, ''), before + after);
  const frontmatter = '\uFEFF---\r\ntitle: fixture\r\n---\r\n';
  const yaml = frontmatter + original.slice(1);
  const inserted = upsertMarkedSection(yaml, INTERESTS_BEGIN, INTERESTS_END, marker);
  assert.equal(inserted, frontmatter + marker.replaceAll('\n', '\r\n') + '\r\n' + original.slice(1));
  assert.equal(upsertMarkedSection(inserted, INTERESTS_BEGIN, INTERESTS_END, ''), yaml);
  for (const malformed of [INTERESTS_BEGIN, `${marker}\n${marker}`, `> ${marker}`]) {
    assert.throws(() => upsertMarkedSection(malformed, INTERESTS_BEGIN, INTERESTS_END, ''), /定界块/u);
  }
});

test('兴趣只接受清洁主题且记忆先校验完整来源文本', () => {
  const contacts = ['样例群名', { displayName: '样例昵称', alias: 'Ｆｉｘｔｕｒｅ Ａｌｉａｓ', remark: '样例备注',
    members: { [wx]: '样例群成员', [custom]: '样例自定义微信号' } }, '甲'];
  const blocked = ['私聊截图', '私信备份', 'dm-notes', '微信玩法', '项目凭据', '群聊攻略', '确认电话', '带主人拍照',
    `搜索 ${wx}`, `图鉴 ${groupId}`, '合成 00000', '零号 ０００００', 'a@example.invalid', 'example.invalid',
    'https://example.invalid', 'C:\\fixture\\demo', '/fixture/demo', '摄影「合成引用」', '摄影“合成引用”', '摄影\u200B练习',
    '样例群名科普', '看样例昵称剪辑', '样例备注绘图', '样例群成员摄影', 'fixture alias 的剪辑', custom,
    '爱看天文摄影', '天文摄影然后去了拍摄', ' ', 'A', '0000', '——', '星'.repeat(41)];
  for (const value of blocked) assert.equal(sanitizePublicTopic(value, contacts), null, value);
  assert.equal(sanitizePublicTopic('　ＡＳＭＲ  雨声  ', contacts), 'ASMR 雨声');
  assert.equal(sanitizePublicTopic('FF14', contacts), 'FF14');
  assert.equal(sanitizePublicTopic('PS5 独游', contacts), 'PS5 独游');
  assert.equal(sanitizePublicTopic('甲壳动物', contacts), '甲壳动物');
  const facts = [
    { text: '昨晚，在天文馆，我喜欢天文摄影。' }, { text: '最近她爱听爵士乐！' }, { text: '在追科幻动画' },
    { text: '常玩合成谜题' }, { text: '关注海洋生物' }, { text: '入坑木工模型' }, { text: '沉迷定格动画' },
    { text: '想看自然纪录片' }, { text: '研究古典园林' }, { text: '用户爱看海洋纪录片' }, { text: '我喜欢天文摄影' },
    { text: '和同事一起去了图书馆，喜欢科幻小说' }, { text: '隔壁说过她喜欢合成小说' },
    { text: '样例昵称喜欢古典乐' }, { text: '在样例群名，喜欢爵士舞' }, { text: '我喜欢木工和她一起练习' },
    { text: '我不喜欢合成乐器' }, { text: '今天收集了标本' }, { text: '我喜欢星空摄影，另有合成尾句' },
    { text: '我喜欢在远郊拍照' }, { text: '我喜欢周末一个人去图书馆' },
    { text: '我喜欢蓝调音乐', expires_at: now }, { text: '我喜欢植物绘画', expires_at: now + 1 },
  ];
  assert.deepEqual(extractPublicInterests(facts, { now, contacts }).map(row => row.topic), [
    '天文摄影', '爵士乐', '科幻动画', '合成谜题', '海洋生物', '木工模型', '定格动画', '自然纪录片', '古典园林', '海洋纪录片', '植物绘画',
  ]);
});

test('真实 SQLite 与 Core 受众允许公开事实，排除其他范围、撤销、敏感、过期及非事实', async t => {
  const d = await sandbox(t);
  const store = new MemoryStore(path.join(d.root, 'memory.sqlite'), path.join(d.root, 'revocations.sqlite'), { now: () => now });
  d.cleanups.push(() => store.close());
  const policy = new MemoryPolicy({ store, identity: new IdentityService(store.journal) });
  const principal = { accountId: 'fixture-policy', senderId: wx, chatId: wx, chatType: 'private' };
  const audit = { actorId: 'fixture-operator', reason: 'synthetic test' };
  let seq = 0;
  function remember(text, kind) {
    const eventId = `wxdb:synthetic-${++seq}`;
    const row = store.bind(principal, { kind: 'admitted-message', eventId, text: `记住：${text}`, sentAt: now - 50 }).rememberExplicit();
    if (kind) policy.setAudience(row.id, { kind, ids: kind === 'explicit-set' ? ['person:fixture'] : [] }, audit);
    return { id: row.id, eventId };
  }
  const publicFact = remember('我最近喜欢天文摄影。', 'public');
  remember('我在追科幻动画');
  remember('我常玩合成解谜', 'explicit-set');
  const revoked = remember('我喜欢合成舞剧', 'public');
  const expired = remember('想看星球模型', 'public');
  const sensitive = remember('研究鸟类迁徙', 'public');
  const episode = remember('喜欢昆虫图鉴', 'public');
  policy.revokeSource(revoked.eventId, audit.actorId);
  store.db.prepare('UPDATE facts SET expires_at=? WHERE id=?').run(now, expired.id);
  store.db.prepare('UPDATE facts SET sensitive=1 WHERE id=?').run(sensitive.id);
  store.db.prepare("UPDATE facts SET type='episode' WHERE id=?").run(episode.id);
  const sync = createBiliInterestSync({ ...d, store, policy, getConfig: () => DEFAULT_BILI_BRIDGE, now: () => now });
  assert.deepEqual(topics(await sync.sync()), ['天文摄影']);
  assert.doesNotMatch(await read(d.targetPath), /我最近|合成舞剧|科幻动画|合成解谜|星球模型|鸟类迁徙|昆虫图鉴/u);
  assert.ok(!JSON.stringify(sync.status()).includes(publicFact.id));
  assert.ok(!JSON.stringify(sync.status()).includes(wx));
  policy.setAudience(publicFact.id, { kind: 'conversation' }, audit);
  assert.deepEqual(topics(await sync.sync({ force: true })), []);
  assert.equal(await read(d.targetPath), '');
});

test('手工兴趣优先、更新串行、屏蔽恢复、持久重载和禁用清理', async t => {
  const d = await sandbox(t);
  const db = new DatabaseSync(':memory:');
  d.cleanups.push(() => db.close());
  db.exec('CREATE TABLE facts(id, scope, about, text, updated_at, expires_at, status, type)');
  const insert = db.prepare("INSERT INTO facts VALUES (?, 'fixture', NULL, ?, ?, NULL, 'active', 'fact')");
  insert.run('fact-a', '我喜欢ＡＳＭＲ雨声', now);
  insert.run('fact-b', '我爱看科幻动画', now - 1);
  insert.run('fact-c', '她研究海洋生物', now - 2);
  let time = now;
  const settings = { ...DEFAULT_BILI_BRIDGE, interestMaxItems: 2, interestSyncIntervalSec: 60 };
  const legacyTargetPath = path.join(d.root, 'legacy.md');
  const options = { ...d, legacyTargetPath, store: { db }, getConfig: () => settings, now: () => time };
  const interest = createBiliInterestSync(options);
  const original = '# 现有提示\r\n\r\n末行无换行';
  await seedTarget(legacyTargetPath, upsertMarkedSection(original, INTERESTS_BEGIN, INTERESTS_END,
    section(INTERESTS_BEGIN, '- 合成旧主题', INTERESTS_END)));
  await Promise.all([interest.addManual('木工模型'), interest.addManual('ASMR雨声'), interest.addManual('ＡＳＭＲ雨声')]);
  await interest.idle();
  assert.deepEqual(topics(interest.status()), ['木工模型', 'ASMR雨声']);
  assert.deepEqual(interest.status().synced.map(row => row.source), ['manual', 'manual']);
  const copy = createBiliInterestSync(options);
  await copy.load();
  assert.deepEqual(copy.status(), interest.status());
  const stored = JSON.parse(await read(path.join(d.dataDir, 'bili-public-interests.json')));
  assert.equal(stored.version, 1);
  assert.equal(stored.biliPreview, (await read(d.targetPath)).trimEnd());
  assert.match(stored.lastWrittenHash, /^[a-f0-9]{64}$/u);
  assert.deepEqual(await readdir(d.dataDir), ['bili-public-interests.json']);
  const manual = copy.status().manual[0];
  await copy.removeItem({ id: manual.id, block: false });
  const extracted = copy.status().synced.find(row => row.source === 'memory');
  assert.equal(extracted.topic, '科幻动画');
  await copy.removeItem({ id: extracted.id });
  assert.deepEqual(topics(copy.status()), ['ASMR雨声', '海洋生物']);
  await copy.unblockItem('科幻动画');
  await copy.removeItem({ topic: 'ＡＳＭＲ雨声' });
  assert.deepEqual(copy.status().blocked, ['asmr雨声']);
  await copy.addManual('ASMR雨声');
  assert.deepEqual(copy.status().blocked, []);
  await copy.removeItem({ topic: '科幻动画' });
  await copy.clearAll();
  assert.deepEqual(copy.status().blocked, ['科幻动画']);
  assert.equal(await read(d.targetPath), '');
  assert.equal(await read(legacyTargetPath), original);
  time += 59_999;
  assert.deepEqual(topics(await copy.sync()), []);
  time++;
  assert.deepEqual(topics(await copy.sync()), ['ASMR雨声', '海洋生物']);
  await copy.clearAll({ includeBlocked: true });
  assert.deepEqual(copy.status().blocked, []);
  await copy.sync({ force: true });
  settings.interestSyncEnabled = false;
  await copy.sync();
  assert.equal(await read(d.targetPath), '');
});

test('默认从可核验的主人非敏感私聊抽取，热关闭后只保留显式公开事实', async t => {
  const d = await sandbox(t);
  const store = new MemoryStore(path.join(d.root, 'memory.sqlite'), path.join(d.root, 'revocations.sqlite'), { now: () => now });
  d.cleanups.push(() => store.close());
  const identity = new IdentityService(store.journal);
  const policy = new MemoryPolicy({ store, identity });
  const accountId = 'fixture-account';
  const audit = { actorId: 'fixture-operator', reason: 'synthetic test' };
  identity.bindOwner({ channel: 'wechat', accountId, subjectId: wx, ...audit });
  let seq = 0;
  const remember = (topic, { chatType = 'private', senderId = wx, kind, sensitive } = {}) => {
    const eventId = `wxdb:synthetic-owner-${++seq}`;
    const chatId = chatType === 'private' ? senderId : groupId;
    const row = store.bind({ accountId, chatId, chatType, senderId },
      { kind: 'admitted-message', eventId, text: `记住：我喜欢${topic}。`, sentAt: now - 1 }).rememberExplicit();
    if (kind) policy.setAudience(row.id, { kind }, audit);
    if (sensitive) store.db.prepare('UPDATE facts SET sensitive=1 WHERE id=?').run(row.id);
  };
  remember('天文摄影');
  remember('木工模型', { kind: 'owner-private' });
  remember('定格动画', { chatType: 'group' });
  remember('鸟类观察', { senderId: custom });
  remember('海洋图鉴', { sensitive: true });
  remember('合成备注摄影');
  remember('爵士音乐', { kind: 'public', senderId: custom });
  remember('合成数字三零 12345');
  const config = { enabled: true };
  const sync = createBiliInterestSync({ ...d, store, policy, getConfig: () => config, now: () => now, getContacts: () => ['合成备注'] });
  assert.deepEqual(topics(await sync.sync()).sort(), ['天文摄影', '木工模型', '爵士音乐'].sort());
  config.interestIncludeOwnerPrivate = false;
  assert.deepEqual(topics(await sync.sync({ force: true })), ['爵士音乐']);
  assert.doesNotMatch(sync.status().biliPreview, /wxid_|合成备注|天文摄影/u);
});

test('损坏 JSON 和结构错误停止两类导出，常规操作保留原字节，恢复先备份', async t => {
  const d = await sandbox(t);
  const alignPath = path.join(d.root, 'align.md');
  const getConfig = () => DEFAULT_BILI_BRIDGE;
  const interestFile = path.join(d.dataDir, 'bili-public-interests.json');
  const alignFile = path.join(d.dataDir, 'wechat-bili-alignments.json');
  const corruptInterest = '{"version":1,"blocked":';
  const corruptAlign = '{"version":1,"links":null}';
  await seedTarget(interestFile, corruptInterest);
  await seedTarget(alignFile, corruptAlign);
  await seedTarget(d.targetPath, section(INTERESTS_BEGIN, '- 合成过时兴趣', INTERESTS_END));
  await seedTarget(alignPath, section(ALIGN_BEGIN, '- 合成过时映射', ALIGN_END));
  const interest = createBiliInterestSync({ ...d, getConfig });
  const align = createIdentityAlign({ ...d, getConfig, targetPath: alignPath });
  await Promise.all([interest.load(), align.load()]);
  for (const [service, file, original, targetPath, attempts] of [
    [interest, interestFile, corruptInterest, d.targetPath, [() => interest.sync({ force: true }), () => interest.addManual('合成摄影'),
      () => interest.removeItem({ topic: '合成摄影' }), () => interest.clearAll({ includeBlocked: true })]],
    [align, alignFile, corruptAlign, alignPath, [() => align.syncFile(), () => align.upsert(entry), () => align.remove({ biliMid: mid })]],
  ]) {
    assert.equal(service.status().syncState, 'corrupted');
    assert.equal(service.status().corruptFile, file);
    assert.match(service.status().lastError, /损坏/u);
    assert.equal(service.status().biliPreview, '');
    for (const attempt of attempts) assert.equal((await attempt()).ok, false);
    assert.equal(await read(file), original);
    assert.equal(await read(targetPath), '');
    const recovered = await service.recoverCorrupt();
    assert.equal(recovered.corrupted, false);
    assert.equal(await read(recovered.backupPath), original);
    assert.equal(await read(targetPath), '');
    assert.equal(JSON.parse(await read(file)).version, 1);
  }
});

test('关闭时的清理错误持久化，两类同步重启后继续清理并保留本地资料', async t => {
  const d = await sandbox(t);
  const config = { enabled: true };
  for (const [make, stateName, create, sync, expected] of [
    [createBiliInterestSync, 'bili-public-interests.json', service => service.addManual('观测星云'),
      service => service.sync({ force: true }), result => result.manualCount],
    [createIdentityAlign, 'wechat-bili-alignments.json', service => service.upsert(entry), service => service.syncFile(), result => result.count],
  ]) {
    const targetPath = path.join(d.root, stateName + '.md');
    const options = { ...d, targetPath, getConfig: () => config };
    config.enabled = true;
    const service = make(options);
    await create(service);
    const written = await read(targetPath);
    await rm(targetPath);
    await mkdir(targetPath);
    config.enabled = false;
    await assert.rejects(sync(service), /同步未完成/u);
    const local = JSON.parse(await read(path.join(d.dataDir, stateName)));
    assert.equal(local.pendingCleanup, true);
    assert.equal(local.syncState, 'pending-cleanup');
    assert.equal(service.status().biliPreview, '');
    const restarted = make(options);
    await restarted.load();
    assert.equal(await restarted.needsSync(), true);
    await rm(targetPath, { recursive: true });
    await writeFile(targetPath, written);
    const result = await sync(restarted);
    assert.equal(result.pendingCleanup, false);
    assert.equal(result.syncState, 'disabled-clean');
    assert.equal(result.biliWritten, false);
    assert.equal(typeof result.lastVerifiedAt, 'number');
    assert.equal(expected(result), 1);
    assert.equal(await read(targetPath), '');
    assert.equal(await restarted.needsSync(), false);
  }
});

test('联系人命中 HTML 定界符或短英文名时绝不清空合法公开兴趣，仅过滤撞名条目', async t => {
  const d = await sandbox(t);
  let contacts = [];
  const sync = createBiliInterestSync({ ...d, getConfig: () => DEFAULT_BILI_BRIDGE, getContacts: () => contacts });
  await sync.addManual('天文摄影');
  await sync.addManual('FF14');
  assert.match(await read(d.targetPath), /天文摄影/u);
  // 联系人名为 Yu / End / INTERESTS_END 绝不能和 <!-- YUYU-WECHAT-INTERESTS-BEGIN/END --> 冲突清库
  contacts = ['Yu', 'End', INTERESTS_END];
  const kept = await sync.sync({ force: true });
  assert.equal(kept.ok, true);
  assert.equal(kept.biliWritten, true);
  assert.deepEqual(topics(kept), ['天文摄影', 'FF14']);
  // 命中某个具体主题时只过滤该条，不连坐清空其他合法主题
  contacts = ['天文摄影'];
  const partial = await sync.sync({ force: true });
  assert.equal(partial.ok, true);
  assert.deepEqual(topics(partial), ['FF14']);
  assert.doesNotMatch(await read(d.targetPath), /天文摄影/u);
  assert.match(await read(d.targetPath), /FF14/u);
});

test('对齐预览列出合并、UID 替换和主人转移，保持本地与公开文件不变', async t => {
  const d = await sandbox(t);
  const align = createIdentityAlign({ ...d, getConfig: () => DEFAULT_BILI_BRIDGE });
  await align.upsert(entry);
  await align.upsert({ wechatId: custom, biliMid: secondMid, label: '另一位合成友人', isOwner: true });
  const localFile = path.join(d.dataDir, 'wechat-bili-alignments.json');
  const previous = [await read(localFile), await read(d.targetPath), align.status()];
  const link = align.findByWechatId(wx);
  const options = { ...entry, id: link.id, biliMid: secondMid, isOwner: true };
  const preview = await align.previewAlignment(options);
  assert.equal(preview.operation, 'merge');
  assert.equal(preview.proposed.biliMid, secondMid);
  assert.deepEqual(new Set(preview.willReplace.map(item => item.biliMid)), new Set([mid, secondMid]));
  assert.equal(preview.ownerTransferFrom.biliMid, secondMid);
  const cold = createIdentityAlign({ ...d, getConfig: () => DEFAULT_BILI_BRIDGE });
  assert.deepEqual(await cold.previewAlignment(options), preview);
  assert.equal(cold.status().count, 0);
  assert.deepEqual([await read(localFile), await read(d.targetPath), align.status()], previous);
});

test('手动降级、空状态无目标文件、联系人撞名仅过滤单条且错误不包含隐私输入', async t => {
  const d = await sandbox(t);
  let contacts = [];
  const config = { enabled: true, interestSyncEnabled: true };
  const sync = createBiliInterestSync({ ...d, getContacts: () => contacts, getConfig: () => config });
  await sync.sync();
  await absent(d.targetPath);
  contacts = [{ remark: '合成保密昵称' }, 'Yu'];
  await assert.rejects(sync.addManual('合成保密昵称摄影'), /隐私校验/u);
  const kept = await sync.addManual('鸟类观察');
  assert.equal(kept.ok, true);
  assert.deepEqual(topics(kept), ['鸟类观察']);
  contacts = ['鸟类观察'];
  await sync.sync({ force: true });
  assert.equal(await read(d.targetPath), '');
  assert.equal(sync.status().manual.length, 0);
  config.enabled = false;
  await rm(d.targetPath);
  await sync.sync();
  await absent(d.targetPath);
});

test('对齐增删、去重与唯一主人串行落盘，关闭和重载保留本地映射', async t => {
  const d = await sandbox(t);
  const config = { ...DEFAULT_BILI_BRIDGE };
  const legacyTargetPath = path.join(d.root, 'legacy.md');
  const options = { ...d, legacyTargetPath, getConfig: () => config, now: () => now };
  const align = createIdentityAlign(options);
  await align.syncFile();
  await absent(d.targetPath);
  const base = '# SurfCore 自有规则\r\n\r\n末行保留   ';
  await seedTarget(legacyTargetPath, upsertMarkedSection(base, ALIGN_BEGIN, ALIGN_END, section(ALIGN_BEGIN, '- 合成旧映射', ALIGN_END)));
  await Promise.all([align.upsert({ ...entry, label: '\u0000星图友人\u0001', isOwner: true, note: '合成公开备注' }),
    align.upsert({ wechatId: custom, biliMid: secondMid, label: '潮汐友人', biliName: '潮汐友人', wechatName: '合成另一个备注', isOwner: true })]);
  await align.idle();
  assert.equal(align.findByWechatId(wx).label, '星图友人');
  assert.deepEqual(align.list().filter(item => item.isOwner).map(item => item.wechatId), [custom]);
  const written = await read(d.targetPath);
  assert.equal(await read(legacyTargetPath), base);
  assert.match(written, /以后只叫 TA「潮汐友人」\*\*（主人）/u);
  assert.match(written, /绝不提及对方的微信身份/u);
  assert.doesNotMatch(written, /wxid_|FixtureWechatHandle|合成微信备注|合成公开备注|合成另一个备注/u);
  const id = align.findByWechatId(wx).id;
  await align.upsert({ ...entry, id, biliMid: secondMid, label: '银河友人' });
  assert.equal(align.list().length, 1);
  assert.equal(align.list()[0].id, id);
  const saved = JSON.parse(await read(path.join(d.dataDir, 'wechat-bili-alignments.json')));
  assert.equal(saved.version, 1);
  assert.deepEqual(saved.links, align.list());
  assert.equal(saved.biliPreview, (await read(d.targetPath)).trimEnd());
  const reloaded = createIdentityAlign(options);
  await reloaded.load();
  assert.deepEqual(reloaded.list(), saved.links);
  config.alignmentEnabled = false;
  await reloaded.syncFile();
  assert.equal(reloaded.isEnabled(), false);
  assert.equal(await read(d.targetPath), '');
  config.alignmentEnabled = true;
  await reloaded.syncFile();
  assert.match(await read(d.targetPath), /银河友人/u);
  await reloaded.remove({ biliMid: secondMid });
  assert.equal(reloaded.findByWechatId(wx), null);
  assert.equal(await read(d.targetPath), '');
  assert.deepEqual(await readdir(d.dataDir), ['wechat-bili-alignments.json']);
});

test('对齐拒绝非法字段和所有微信泄漏，拒写时保留最近成功快照', async t => {
  const d = await sandbox(t);
  const align = createIdentityAlign({ ...d, getConfig: () => DEFAULT_BILI_BRIDGE });
  await align.upsert(entry);
  const prior = await read(d.targetPath);
  const saved = await read(path.join(d.dataDir, 'wechat-bili-alignments.json'));
  for (const invalid of [{ wechatId: '' }, { wechatId: groupId }, { wechatId: 'fixture with space' }, { wechatId: 'a\u0000b' },
    { wechatId: 'X'.repeat(129) }, { biliMid: 1 }, { biliMid: '000' }, { biliMid: '0'.repeat(16) }, { biliMid: `${mid}\n` },
    { label: '\u0000' }, { label: '星'.repeat(25) }, { biliName: '星'.repeat(41) }, { wechatName: 0 }, { isOwner: 'true' },
    ...['https://example.invalid', '00000', wx, groupId, '星'.repeat(61)].map(note => ({ note }))]) {
    await assert.rejects(align.upsert({ ...entry, ...invalid }), /wechatId|biliMid|label|biliName|wechatName|isOwner|note/u);
  }
  for (const invalid of [{ label: wx }, { biliName: 'ｗｘｉｄ＿' }, { label: groupId },
    { label: 'user@example.invalid' }, { biliName: 'https://example.invalid/u/1' }, { biliName: 'C:\\Users\\Demo' },
    { label: '13800138000' }, { biliName: '1000000' },
    { wechatId: custom, biliName: custom.toLowerCase() }, { wechatId: custom, biliName: wx, biliMid: secondMid }]) {
    await assert.rejects(align.upsert({ ...entry, ...invalid }), /未通过隐私校验/u);
    assert.equal(await read(d.targetPath), prior);
    assert.equal(await read(path.join(d.dataDir, 'wechat-bili-alignments.json')), saved);
  }
  // 微信昵称与 B 站昵称同名，以及未导出的 note 含「主人」「公开」均合法且绝不泄露 wechatId/note
  const sameName = await align.upsert({ ...entry, wechatName: entry.biliName, note: '主人公开备注' });
  assert.equal(sameName.syncState, 'synced');
  assert.equal(sameName.lastError, null);
  assert.doesNotMatch(await read(d.targetPath), new RegExp(`${wx}|主人公开备注`, 'u'));
  const cleared = await align.upsert({ ...entry, wechatName: '' });
  assert.equal(cleared.syncState, 'synced');
  assert.equal(cleared.lastError, null);
});

test('对齐 50 条上限允许更新同一条，取消后队列无写入', async t => {
  const d = await sandbox(t);
  const controller = new AbortController();
  const align = createIdentityAlign({ ...d, getConfig: () => ({ enabled: false }), signal: controller.signal });
  const entries = Array.from({ length: 51 }, (_, i) => ({ wechatId: `fixture-wechat-${i}-synthetic`,
    biliMid: String(i).padStart(6, '0'), label: `合成称呼 ${i}` }));
  await Promise.all(entries.slice(0, 50).map(row => align.upsert(row)));
  assert.equal(align.list().length, 50);
  await assert.rejects(align.upsert(entries[50]), /最多保留 50 条/u);
  await align.upsert({ ...entries[0], label: '合成更新' });
  const pending = align.remove({ wechatId: entries[0].wechatId });
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  await align.idle();
  await absent(d.targetPath);
  assert.equal(align.findByWechatId(entries[0].wechatId).label, '合成更新');
});

test('微信私聊只提示公开身份，群聊合并一行且屏蔽任何对齐 UID，人物卡称呼热切换', async t => {
  const d = await sandbox(t);
  const config = { ...DEFAULT_BILI_BRIDGE };
  const align = createIdentityAlign({ ...d, getConfig: () => config });
  await align.upsert(entry);
  await align.upsert({ wechatId: custom, biliMid: secondMid, biliName: `合成昵称${secondMid}`, label: '星图友人' });
  const feedDir = path.join(d.root, 'bili-feed');
  await seedTarget(path.join(feedDir, 'bili-memory.json'), JSON.stringify({ entries: [
    { type: 'diary', title: '合成随记标记' }, { type: 'dynamic', title: '合成动态标记' }, { type: 'favorite', title: '合成视频标记' },
  ] }));
  const feed = createBiliFeed({ stateDir: feedDir, api: { account: async () => ({}) } });
  assert.equal((await feed.readNotes()).matchedCount, 3);
  const ledger = new Ledger(':memory:');
  d.cleanups.push(() => ledger.close());
  const memory = { input: event => event.text, renderPersonCards: (_event, { targets, nameOf }) => targets.map(nameOf).join(' / ') };
  const opts = { ledger, peers: [...bridge.peers, ...bridge.groups], accountId: bridge.accountId, generation: bridge.generation,
    memory, memoryGroup: true, now: () => now };
  const dispatcher = new TextDispatcher({ ...opts, identityAlign: align, biliFeed: feed });
  const baseline = new TextDispatcher(opts);
  const event = { eventId: 'fixture-reverse', chatType: 'private', chatId: wx, senderId: wx, kind: 'text', text: '合成消息', sentAt: now };
  const group = { ...event, chatType: 'group', chatId: groupId, quotedSenderId: custom };
  assert.equal(dispatcher.memberName(null, wx), entry.label);
  assert.match(dispatcher.memberName(bridge.groups[0], wx), /^星图友人#[a-f0-9]{4}$/u);
  const privateBody = dispatcher.turnBody(event, false);
  const groupBody = dispatcher.turnBody(group, true);
  assert.match(privateBody, new RegExp(`【跨平台身份（已确认）】.*${entry.biliName}.*mid ${mid}.*${entry.label}`, 'u'));
  assert.equal(privateBody.split('\n').filter(line => line === entry.label).length, 1);
  assert.equal(groupBody.split('\n').filter(line => line.includes('跨平台认人')).length, 1);
  assert.match(groupBody, /群聊里不要主动说出或暴露别人的 B 站 UID 或账号.*已绑定公开账号/u);
  assert.doesNotMatch(groupBody, new RegExp(`${mid}|${secondMid}|wxid_|合成微信备注`, 'u'));
  for (const body of [privateBody, groupBody]) assert.doesNotMatch(body, /合成随记标记|合成动态标记|合成视频标记|B 站公开见闻/u);
  assert.doesNotMatch(dispatcher.turnBody(event, false, '', '', null, undefined, { minimal: true }), /跨平台/u);
  assert.doesNotMatch(dispatcher.turnBody(group, true, '', '', null, undefined, { minimal: true }), /跨平台/u);
  config.enabled = false;
  assert.equal(dispatcher.turnBody(event, false), baseline.turnBody(event, false));
  assert.equal(dispatcher.turnBody(group, true), baseline.turnBody(group, true));
  config.enabled = true;
  config.alignmentEnabled = false;
  assert.equal(dispatcher.turnBody(event, false), baseline.turnBody(event, false));
  assert.equal(dispatcher.turnBody(group, true), baseline.turnBody(group, true));
  config.alignmentEnabled = true;
  await align.upsert({ ...entry, biliName: '', isOwner: true });
  assert.equal(dispatcher.memberName(bridge.groups[0], wx), entry.label);
  assert.match(dispatcher.turnBody(event, false), new RegExp(`公开账号是mid ${mid}`, 'u'));
  assert.doesNotMatch(dispatcher.turnBody(group, true), /发送人：星图友人（主人）/u);
});

test('管理路由逐操作校验白名单、类型、定位字段和 4096 字节上限', async t => {
  const valid = [
    { op: 'status' }, { op: 'refresh' }, { op: 'interestsStatus' }, { op: 'syncInterests', force: false },
    { op: 'addInterest', topic: '天文摄影' }, { op: 'removeInterest', id: 'fixture-id', block: false },
    { op: 'removeInterest', topic: '天文摄影' }, { op: 'unblockInterest', topic: '天文摄影' },
    { op: 'clearInterests', includeBlocked: true }, { op: 'alignmentsList' }, { op: 'syncAlignments' },
    { op: 'upsertAlignment', ...entry, id: 'fixture-id', isOwner: false, note: '' }, { op: 'removeAlignment', biliMid: mid },
    { op: 'removeAlignment', wechatId: custom }, { op: 'removeAlignment', id: 'fixture-id' },
    { op: 'recoverInterests' }, { op: 'recoverAlignments' }, { op: 'previewAlignment', ...entry },
  ];
  const admin = t.mock.fn((op, values) => ({ op, values }));
  const server = createServer(managementHandler({ biliAdmin: admin }));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  const request = (values, extra = {}) => fetch(`http://127.0.0.1:${server.address().port}`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-yuyu-management': '1' },
    body: JSON.stringify({ action: 'bili', values, ...extra }),
  });
  for (const values of valid) {
    const response = await request(values);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { op: values.op, values });
    assert.equal((await request({ ...values, extra: true })).status, 400);
  }
  for (const invalid of [null, [], { op: 'constructor' }, { op: 'syncInterests', force: 'true' },
    { op: 'clearInterests', includeBlocked: 1 }, { op: 'addInterest', topic: ' '.repeat(3) }, { op: 'addInterest', topic: '星'.repeat(81) },
    { op: 'unblockInterest' }, { op: 'removeInterest' }, { op: 'removeInterest', topic: '天文摄影', id: 1 },
    { op: 'removeInterest', id: 'good', block: null }, { op: 'removeAlignment' }, { op: 'removeAlignment', biliMid: 'abc' },
    { ...entry, op: 'upsertAlignment', isOwner: 1 }, { ...entry, op: 'upsertAlignment', label: '' },
    { ...entry, op: 'upsertAlignment', wechatId: groupId }, { ...entry, op: 'upsertAlignment', wechatName: 2 },
    { op: 'previewAlignment', ...entry, biliMid: 'invalid' }, { op: 'recoverInterests', force: true }]) {
    assert.equal((await request(invalid)).status, 400);
  }
  assert.equal((await request({ op: 'status' }, { query: 'fixture' })).status, 400);
  assert.equal((await request({ op: 'addInterest', topic: '星'.repeat(1500) })).status, 413);
  assert.equal(admin.mock.callCount(), valid.length);
});

test('宿主热更新立即清理和恢复两个实际路径，备份等待在途同步并保留新状态文件', async t => {
  const d = await sandbox(t);
  const home = (...parts) => path.join(d.root, ...parts);
  const configPath = home('yuyu-v3', 'bridge.local.json');
  await seedTarget(configPath, JSON.stringify(bridge));
  const dataDir = home('yuyu-v3', 'runtime');
  await mkdir(dataDir, { recursive: true });
  const ledger = new Ledger(path.join(dataDir, 'host.sqlite'));
  assert.equal(ledger.db.prepare('SELECT version FROM schema_version').get().version, 6);
  ledger.close();
  const transport = new DatabaseSync(path.join(dataDir, 'transport.sqlite'));
  transport.exec("CREATE TABLE meta(key TEXT PRIMARY KEY,value TEXT); INSERT INTO meta VALUES('schema','1')");
  transport.close();
  const interestPath = home('surfcore', 'characters', 'yuyu', 'memory', 'yuyu-wechat-interests.md');
  const alignPath = home('surfcore', 'characters', 'yuyu', 'memory', 'yuyu-wechat-align.md');
  const oldInterestPath = home('surfcore', 'characters', 'yuyu', 'memory', 'memory-card-prompt-bili.md');
  const oldAlignPath = home('surfcore', 'memory', 'alignment-for-bili.md');
  await seedTarget(oldInterestPath, '原有兴趣提示');
  await seedTarget(oldAlignPath, '原有身份提示');
  await seedTarget(path.join(dataDir, 'bili-feed-cache.json'), '{"entries":[]}');
  let facade;
  await applyHost({ dshHomePath: home, workspaceRegistry: { create: async directory => ({ id: 'fixture', path: directory }) },
    effect: install => d.cleanups.push(install()), provide: (name, value) => { if (name === 'yuyu') facade = value; },
    get: () => null, on() {},
  });
  await assert.rejects(facade.biliAdmin('addInterest', { topic: '合成群成员资料' }), /隐私校验/u);
  await facade.biliAdmin('addInterest', { topic: '天文摄影' });
  await facade.biliAdmin('addInterest', { topic: '海洋生物' });
  await facade.biliAdmin('upsertAlignment', entry);
  assert.equal(facade.biliAdmin('interestsStatus').syncedCount, 2);
  assert.equal(facade.biliAdmin('alignmentsList').links[0].label, entry.label);
  assert.equal(facade.managementSnapshot().peers.find(peer => peer.chatId === groupId).members[custom], '合成群成员');
  const changed = await facade.configure({ biliBridge: { interestMaxItems: 1, interestSyncIntervalSec: 60 } });
  assert.equal(changed.restarted, false);
  assert.deepEqual(topics(changed.bili.interests), ['天文摄影']);
  await facade.configure({ biliBridge: { interestSyncEnabled: false, alignmentEnabled: false } });
  assert.equal(await read(interestPath), '');
  assert.equal(await read(alignPath), '');
  await facade.configure({ biliBridge: { interestSyncEnabled: true, alignmentEnabled: true } });
  assert.ok((await read(interestPath)).includes(INTERESTS_BEGIN));
  assert.ok((await read(alignPath)).includes(ALIGN_END));
  await facade.configure({ biliBridge: { enabled: false } });
  assert.equal(await read(interestPath), '');
  assert.equal(await read(alignPath), '');
  assert.equal(await read(oldInterestPath), '原有兴趣提示');
  assert.equal(await read(oldAlignPath), '原有身份提示');
  const runningSync = facade.biliAdmin('removeInterest', { topic: '天文摄影', block: true });
  const backup = facade.backupLocal();
  await Promise.resolve();
  await Promise.resolve();
  assert.throws(() => facade.biliAdmin('syncAlignments'), /正在备份/u);
  await runningSync;
  const { folder } = await backup;
  const manifest = JSON.parse(await read(path.join(folder, 'manifest.json')));
  for (const filename of ['bili-public-interests.json', 'wechat-bili-alignments.json', 'bili-feed-cache.json']) {
    assert.ok(manifest.files.includes(filename));
    assert.equal(await read(path.join(folder, filename)), await read(path.join(dataDir, filename)));
  }
  const savedTransport = new DatabaseSync(path.join(folder, 'transport.sqlite'), { readOnly: true });
  try { assert.equal(savedTransport.prepare("SELECT value FROM meta WHERE key='schema'").get().value, '1'); }
  finally { savedTransport.close(); }
  assert.equal(facade.managementSnapshot().bili.alignments.enabled, false);
  assert.deepEqual(facade.managementSnapshot().bili.interests.blocked, ['天文摄影']);
  await rm(path.join(dataDir, 'wechat-bili-alignments.json'));
  const partial = await backupPausedRuntime(dataDir, home('partial-backup'));
  await absent(path.join(partial.folder, 'wechat-bili-alignments.json'));
});

test('宿主定时同步按热更新后的周期运行，禁用和停止后没有后续同步', async t => {
  const d = await sandbox(t);
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now });
  const home = (...parts) => path.join(d.root, ...parts);
  await seedTarget(home('yuyu-v3', 'bridge.local.json'), JSON.stringify(bridge));
  let facade, stop;
  await applyHost({ dshHomePath: home, workspaceRegistry: { create: async directory => ({ id: 'fixture', path: directory }) },
    effect: install => { stop = install(); d.cleanups.push(stop); },
    provide: (name, value) => { if (name === 'yuyu') facade = value; }, get: () => null, on() {},
  });
  await facade.configure({ biliBridge: { interestSyncIntervalSec: 60 } });
  const lastSync = () => facade.biliAdmin('interestsStatus').lastSyncAt;
  assert.equal(lastSync(), now);
  t.mock.timers.tick(59_999);
  assert.equal(lastSync(), now);
  t.mock.timers.tick(1);
  const deadline = performance.now() + 2000;
  while (lastSync() === now && performance.now() < deadline) await nextTick();
  assert.equal(lastSync(), now + 60_000);
  await facade.configure({ biliBridge: { interestSyncEnabled: false } });
  t.mock.timers.tick(120_000);
  await nextTick();
  assert.equal(lastSync(), now + 60_000);
  await facade.configure({ biliBridge: { interestSyncEnabled: true } });
  assert.equal(lastSync(), now + 180_000);
  await stop();
  d.cleanups.pop();
  t.mock.timers.tick(120_000);
  assert.equal(lastSync(), now + 180_000);
  assert.throws(() => facade.biliAdmin('syncInterests'), { name: 'AbortError' });
});

test('宿主保存同一关闭配置和后台时钟都重试两份待清理文件', async t => {
  const d = await sandbox(t);
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now });
  const home = (...parts) => path.join(d.root, ...parts);
  await seedTarget(home('yuyu-v3', 'bridge.local.json'), JSON.stringify({
    ...bridge, biliBridge: { interestSyncIntervalSec: 60 },
  }));
  const folder = home('surfcore', 'characters', 'yuyu', 'memory');
  const paths = ['yuyu-wechat-interests.md', 'yuyu-wechat-align.md'].map(file => path.join(folder, file));
  let facade;
  await applyHost({ dshHomePath: home, workspaceRegistry: { create: async directory => ({ id: 'fixture', path: directory }) },
    effect: install => d.cleanups.push(install()), provide: (name, value) => { if (name === 'yuyu') facade = value; },
    get: () => null, on() {},
  });
  await facade.biliAdmin('addInterest', { topic: '合成星空摄影' });
  await facade.biliAdmin('upsertAlignment', entry);
  const disable = () => facade.configure({ biliBridge: { interestSyncEnabled: false, alignmentEnabled: false } });
  const pending = () => ['interestsStatus', 'alignmentsList'].map(op => facade.biliAdmin(op).pendingCleanup);
  for (const retry of ['same-config', 'timer']) {
    const content = await Promise.all(paths.map(read));
    for (const file of paths) { await rm(file); await mkdir(file); }
    const saved = await disable();
    assert.equal(saved.configApplied, true);
    assert.equal(saved.bili.interests.retryPending, true);
    assert.equal(saved.bili.alignments.retryPending, true);
    assert.deepEqual(pending(), [true, true]);
    for (const [index, file] of paths.entries()) {
      await rm(file, { recursive: true });
      await writeFile(file, content[index]);
    }
    if (retry === 'same-config') await disable();
    else {
      t.mock.timers.tick(60_000);
      const deadline = performance.now() + 3000;
      while (pending().some(Boolean) && performance.now() < deadline) await nextTick();
    }
    assert.deepEqual(pending(), [false, false]);
    assert.deepEqual(await Promise.all(paths.map(read)), ['', '']);
    if (retry === 'same-config') await facade.configure({ biliBridge: { interestSyncEnabled: true, alignmentEnabled: true } });
  }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { MemoryStore } from '../src/memory/store.js';
import { DialogueArchive } from '../src/memory/dialogue.js';
import { IdentityService } from '../src/core/identity.js';
import { MemoryPolicy } from '../src/core/policy.js';
import { GrowthJournal } from '../src/memory/growth.js';
import { renderPersonCards } from '../src/memory/person-card.js';
import { computeFamiliarity, openPersonDossier, validateDossierConfig, validateDossierModel } from '../src/memory/person-dossier.js';

const group = 'tea@chatroom', uid = 'lu';
const config = { accountId: 'account', generation: 'gen', memoryGroupEnabled: true };
const chats = [{ chatId: group, chatType: 'group', replying: true, groupMode: 'regular' },
  { chatId: 'test@chatroom', chatType: 'group', replying: true, groupMode: 'test' },
  { chatId: uid, chatType: 'private', isMaster: true }];
const publicOutput = { summary: '嘴硬心软爱半夜打游戏的主人',
  impression: '每回说好只打一局，天都亮了还在等队友。我才没有特意记住他偷偷给新人送装备的事呢。',
  privateImpression: '', usedPublic: [1], usedPrivate: [] };
const mixed = { ...publicOutput, privateImpression: '困了就会喊我小羽毛。', usedPrivate: [1] };

function fixture(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'dossier-'));
  const hostDbFile = path.join(dir, 'host.sqlite');
  const clock = { at: 1800000000000 };
  const now = () => clock.at;
  const restart = () => new MemoryStore(path.join(dir, 'memory.sqlite'), path.join(dir, 'revocations.sqlite'), { now });
  const store = restart();
  const identity = new IdentityService(store.journal);
  const policy = new MemoryPolicy({ store, identity });
  identity.bindOwner({ channel:'wechat', accountId:config.accountId, subjectId:uid, actorId:'op', reason:'fixture' });
  const archive = new DialogueArchive({ store, policy });
  const core = { store, policy, identity };
  const open = options => openPersonDossier({ core, now, hostDbFile, withAuthorizedChats: run => run({ config, chats }),
    write: async () => publicOutput, ...options });
  const add = (eventId, text = '晚上打两把游戏', extra = {}) => archive.record({ channel: 'wechat', accountId: config.accountId,
    epoch: config.generation, conversationId: group, speakerId: uid, eventId, role: 'user', text, occurredAt: ++clock.at, ...extra });
  t.after(() => { if (store.db.isOpen) store.close(); rmSync(dir, { recursive: true, force: true }); });
  return { store, restart, hostDbFile, clock, open, add, policy, identity, dossiers: store.personDossiers };
}

test('旧库增量建表、两次重启保留人物、印象和版本，设置与熟悉度严格校验', t => {
  const { store, restart } = fixture(t);
  store.seePerson({ uid, name: '小鹿' });
  store.db.exec('DROP TABLE person_dossiers; DROP TABLE person_dossier_versions; DROP TABLE person_aliases; DROP TABLE person_remarks');
  store.close();
  const first = restart();
  first.personDossiers.edit(uid, publicOutput);
  first.personDossiers.edit(uid, mixed);
  first.close();
  const second = restart();
  try {
    assert.equal(second.personLabel(uid), '小鹿');
    assert.equal(second.personDossiers.get(uid).revision, 2);
    assert.equal(second.personDossiers.versions(uid)[0].reason, 'operator-edit');
  } finally { second.close(); }
  assert.deepEqual(validateDossierConfig({}), { enabled: true, minNewMessages: 10, cooldownHours: 6, dailyMaxCalls: 20, minAutoIntervalMinutes: 5 });
  for (const v of [{ foo: true }, { enabled: 1 }, { minNewMessages: 2 }, { minNewMessages: 3.5 }, { cooldownHours: 169 }])
    assert.throws(() => validateDossierConfig(v));
  assert.throws(() => validateDossierModel({ mode: 'auto', model: 'other' }));
  assert.deepEqual([0, 8, 40, 150].map(msgCount => computeFamiliarity({ msgCount })), ['passerby', 'acquaintance', 'familiar', 'close']);
  assert.deepEqual([2, 4, 10].map(activeDays => computeFamiliarity({ activeDays })), ['acquaintance', 'familiar', 'close']);
  assert.equal(computeFamiliarity({ isOwner: true }), 'owner');
});

test('自动路由优先 v4.1 flash，定制路由只试一次，失败保留 ready 并退避，计量后台用量', async t => {
  const { open, add, dossiers } = fixture(t);
  add('wxdb:one');
  const calls = [], usage = [];
  const ctx = { get: key => key === 'llm' ? { async *stream(req) {
    calls.push(req);
    if (req.provider === 'custom') throw new Error('sk-private-value 原文');
    yield { type: 'text-delta', text: JSON.stringify(publicOutput) };
    yield { type: 'finish', reason: { kind: 'stop' }, usage: { inputTokens: 11, outputTokens: 9 } };
  } } : null };
  const worker = open({ ctx, write: undefined, tokenUsageStore: { record: item => usage.push(item) },
    listModels: async () => ({ providers: [{ id: 'p', models: ['deepseek-x', 'deepseek-other-flash', { id: 'deepseek-v4.1-flash' }] }] }) });
  assert.equal((await worker.synthesize(uid)).status, 'ready');
  assert.equal(calls[0].model, 'deepseek-v4.1-flash');
  assert.equal(usage[0].bucket, 'background');
  worker.setModel({ mode: 'custom', provider: 'custom', model: 'exact' });
  assert.equal((await worker.synthesize(uid)).status, 'failed');
  assert.deepEqual(calls.map(r => r.model), ['deepseek-v4.1-flash', 'exact']);
  assert.equal(open().status().effectiveRoute.model, 'exact');
  assert.equal(dossiers.get(uid).status, 'ready');
  assert.equal(dossiers.get(uid).revision, 1);
  assert.ok(dossiers.get(uid).retryAt);
  assert.doesNotMatch(JSON.stringify(worker.status()), /sk-private|原文|装备/u);
});

test('素材按授权账号代次、类型、本人、撤回、保密和命令过滤，host 只读去重，引用上下文单独标识', async t => {
  const { open, add, hostDbFile, policy, clock, dossiers } = fixture(t);
  add('other', '还有谁缺装备', { speakerId: 'another' });
  add('valid');
  add('wxdb:revoked', '已撤回的内容');
  policy.revokeWechatSource('wxdb:revoked');
  for (const [i, text] of ['记住：不要入档', '更正：原话 => 新话', '别告诉别人', '保密', '别外传', '别写进档案', '密码是1234'].entries())
    add('bad' + i, text);
  add('epoch', '旧代次', { epoch: 'other' });
  add('assistant', '助手的话', { role: 'assistant' });
  add('self', '自己发的', { speakerId: config.accountId });
  add('test', '测试群', { conversationId: 'test@chatroom' });
  add('denied', '未授权私聊', { conversationId: 'someone' });
  add('private', '悄悄打个招呼', { conversationId: uid });
  dossiers.mergeAlias('alt', uid);
  const host = new DatabaseSync(hostDbFile);
  host.exec('CREATE TABLE inbox(event_id TEXT PRIMARY KEY,payload TEXT,state TEXT);PRAGMA user_version=6');
  for (const [eventId, kind] of [['valid', 'text'], ['alias', 'text'], ['image', 'image']]) {
    host.prepare("INSERT INTO inbox VALUES (?,?,'received')").run(eventId, JSON.stringify({ ...config, eventId, kind, chatId: group,
      chatType: 'group', senderId: 'alt', sentAt: ++clock.at, text: '这局我来帮新人' }));
  }
  const worker = open({ write: async req => {
    assert.match(req.messages[0].content[0].text, /羽羽.*第一人称/u);
    assert.equal(req.publicItems[0]['[上下文，非TA说]'], '还有谁缺装备');
    assert.equal(req.publicItems[0]['[TA说]'], '晚上打两把游戏');
    return '<think>丢弃这段推理</think>\n' + JSON.stringify(mixed);
  } });
  const materials = worker.collectMaterials('alt');
  assert.deepEqual(materials.publicItems.map(i => i.eventId), ['valid', 'alias']);
  assert.deepEqual(materials.privateItems.map(i => i.eventId), ['private']);
  assert.equal(materials.pendingNewMessages, 3);
  assert.equal((await worker.synthesize(uid)).status, 'ready');
  assert.equal(worker.collectMaterials(uid).pendingNewMessages, 0);
  assert.equal(host.prepare('PRAGMA user_version').get().user_version, 6);
  host.close();
  assert.deepEqual(dossiers.get(uid).sourceEventIds, ['valid', 'other', 'private']);
});

test('严格 JSON 拒绝多余文字、未闭合思考块、凭据、标识、控制符、长度和非法引用，空引用不能抹旧档', async t => {
  const { open, add, dossiers } = fixture(t);
  add('wxdb:input');
  let output = { ...publicOutput, usedPublic: [] };
  const worker = open({ write: () => output });
  assert.equal((await worker.synthesize(uid)).status, 'insufficient');
  output = mixed;
  assert.equal((await worker.synthesize(uid)).dossier.privateImpression, '');
  for (output of ['前言' + JSON.stringify(publicOutput), '<think>' + JSON.stringify(publicOutput),
    ...['[ACP]', '密码是123', 'sk-abcdefghij', 'https://host', 'wxid_123', 'xxx@chatroom', '\n', '哈'.repeat(221)]
      .map(text => ({ ...publicOutput, impression: publicOutput.impression + text })),
    ...[[], [0], [2], [1.5], ['1']].map(usedPublic => ({ ...publicOutput, usedPublic }))]) {
    assert.equal((await worker.synthesize(uid)).status, 'failed');
    assert.equal(dossiers.get(uid).revision, 1);
  }
});

test('跨群共享，私聊与桌宠分层，历史事件仅跟踪撤回，推理中撤回拒绝提交', async t => {
  const { open, add, dossiers, policy, store } = fixture(t);
  const { identity } = policy;
  identity.bindOwner({ channel: 'wechat', accountId: config.accountId, subjectId: uid, actorId: 'op', reason: 'fixture' });
  identity.registerCoopanion({ accountId: 'pet', subjectId: 'human', epoch: 'v2' });
  identity.bindOwner({ channel: 'coopanion', accountId: 'pet', subjectId: 'human', actorId: 'op', reason: 'fixture' });
  add('wxdb:history');
  add('wxdb:private', '小羽毛晚安', { conversationId: uid });
  const worker = open({ write: () => mixed });
  await worker.synthesize(uid);
  const card = (chatType, maxChars = 320) => {
    const sourceIds = new Set(), revocationIds = new Set();
    const text = renderPersonCards({ store, policy, targets: [uid], maxChars, destination: chatType === 'private'
      ? identity.wechatOwner({ ...config, chatId: uid }) : chatType === 'desktop'
      ? identity.coopanion({ accountId: 'pet', epoch: 'v2' }) : { chatType, chatId: 'other@chatroom' },
      sourceIds, revocationIds, sourceRevoked: id => policy.sourceIsRevoked(id) });
    assert.equal(sourceIds.size, 0);
    assert.ok(text.length <= maxChars);
    return { text, ids: [...revocationIds] };
  };
  assert.match(card('group').text, /给新人送装备/u);
  assert.doesNotMatch(card('group').text, /小羽毛/u);
  assert.match(card('group', 32).text, /嘴硬心软/u);
  assert.deepEqual(card('group').ids, ['wxdb:history', 'wxdb:private']);
  for (const type of ['desktop', 'private']) {
    assert.match(card(type).text, /小羽毛/u);
    assert.deepEqual(card(type).ids, ['wxdb:history', 'wxdb:private']);
  }
  policy.revokeWechatSource('wxdb:private');
  assert.doesNotMatch(card('private').text, /小羽毛/u);
  const race = open({ write: () => { policy.revokeWechatSource('wxdb:history'); return publicOutput; } });
  assert.equal((await race.synthesize(uid)).status, 'failed');
  assert.equal(dossiers.get(uid).revision, 1);
  assert.equal(card('group').text, '');
});

test('人工锁定、tick 跳过、并发编辑不覆盖、解锁及双向回滚，历史最多十版', async t => {
  const { open, add, dossiers } = fixture(t);
  for (let i = 0; i < 4; i++) add('a' + i);
  const worker = open();
  worker.setConfig({ minNewMessages: 3 });
  dossiers.edit(uid, { ...publicOutput, summary: '人工笔记' });
  assert.equal((await worker.synthesize(uid, { manual: true })).status, 'locked');
  await worker.tick();
  assert.equal(dossiers.get(uid).revision, 1);
  dossiers.setLocked(uid, false);
  await worker.tick();
  assert.equal(dossiers.get(uid).revision, 3);
  assert.equal(dossiers.rollback(uid).summary, '人工笔记');
  assert.equal(dossiers.rollback(uid).summary, publicOutput.summary);
  const race = open({ write: () => { dossiers.edit(uid, { ...publicOutput, summary: '推理时编辑' }); return publicOutput; } });
  assert.equal((await race.synthesize(uid)).status, 'cancelled');
  assert.equal(dossiers.get(uid).summary, '推理时编辑');
  assert.equal((await worker.synthesize(uid, { force: true })).status, 'ready');
  for (let i = 0; i < 12; i++) dossiers.edit(uid, publicOutput);
  assert.equal(dossiers.versions(uid).length, 10);
  assert.equal(dossiers.versions(uid).at(-1).revision, dossiers.get(uid).revision - 10);
});

test('别名拒绝成环、链式、自合并、群或主人降级；人工备注优先，解除后原档仍在', t => {
  const { store, dossiers } = fixture(t);
  const isOwnerUid = id => id === uid;
  for (const id of [uid, '', '__self__', 'a@chatroom:b']) assert.throws(() => dossiers.mergeAlias(id, uid));
  assert.throws(() => dossiers.mergeAlias(uid, 'alt', { isOwnerUid }));
  store.seePerson({ uid: 'alt', nickname: '微信名' });
  dossiers.edit('alt', publicOutput);
  assert.equal(dossiers.mergeAlias('alt', uid, { isOwnerUid }).needsRefresh, true);
  assert.throws(() => dossiers.mergeAlias(uid, 'alt'));
  assert.throws(() => dossiers.mergeAlias('third', 'alt'));
  assert.throws(() => dossiers.mergeAlias(uid, 'third'));
  dossiers.setRemark(uid, '小鹿同学');
  assert.equal(store.personLabel('alt'), '小鹿同学');
  assert.equal(store.person('alt').canonicalUid, uid);
  for (const bad of ['保密', 'a\n', '字'.repeat(41)]) assert.throws(() => dossiers.setRemark(uid, bad));
  dossiers.setRemark(uid, '');
  assert.equal(store.personLabel('alt'), '微信名');
  dossiers.unmergeAlias('alt');
  assert.equal(dossiers.get('alt').summary, publicOutput.summary);
});

test('冷启动主人优先加前 N 人，跨实例单飞，失败继续且不暴露正文', async t => {
  const { open, add, dossiers } = fixture(t);
  add('owner');
  for (let i = 0; i < 4; i++) add('frequent' + i, '常来报到', { speakerId: 'frequent' });
  add('other', '偶然路过', { speakerId: 'other' });
  const gate = Promise.withResolvers();
  const seen = [];
  const worker = open({ write: async req => {
    seen.push(req.isOwner);
    if (req.isOwner) { await gate.promise; throw new Error('正文不可见'); }
    return publicOutput;
  } });
  const start = worker.coldStart({ limit: 1 });
  assert.equal(start.total, 2);
  assert.equal(start.status.running, true);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(worker.status().currentUid, uid);
  assert.equal(worker.coldStart().started, false);
  assert.equal((await open().synthesize('other')).status, 'busy');
  gate.resolve();
  await worker.idle();
  assert.deepEqual(seen, [true, false]);
  assert.equal(worker.status().completed, 1);
  assert.equal(worker.status().failed, 1);
  assert.equal(worker.status().running, false);
  assert.doesNotMatch(JSON.stringify(worker.status()), /正文不可见|常来报到/u);
  assert.equal(dossiers.get('frequent').status, 'ready');
  assert.equal(dossiers.get('other'), null);
});

test('非 explicit 的 fact 两天两次独立观察晋升 stable', t => {
  const { store, clock } = fixture(t);
  const growth = new GrowthJournal(store, { now: () => clock.at });
  const observe = eventId => growth.observeFromBackground({ ...config, chatId: group, chatType: 'group', senderId: uid,
    eventId, text: '周末去合唱团练习', isExplicitFirstPerson: false, sentAt: clock.at },
  { kind: 'fact', topic: 'weekend.choir', text: '周末会去合唱团练习', quote: '周末去合唱团练习' });
  const first = observe('one');
  assert.equal(first.stage, 'candidate');
  clock.at += 86400000;
  assert.equal(observe('two').stage, 'stable');
  assert.equal(growth.admin('get', { id: first.id }).sourceKind, 'observed');
});

test('tick 按主人和待处理量排序，遵守退避、冷却、忙碌、禁用和中止', async t => {
  const { open, add, dossiers, clock } = fixture(t);
  const controller = new AbortController();
  let busy = true;
  const worker = open({ signal: controller.signal, busy: () => busy });
  worker.setConfig({ minNewMessages: 3, cooldownHours: 1, minAutoIntervalMinutes: 0 });
  const fill = (speakerId, n) => {
    for (let i = 0; i < n; i++) add(speakerId + clock.at, '陪新人一起去练级', { speakerId });
  };
  fill(uid, 3);
  fill('many', 5);
  fill('few', 4);
  assert.equal(await worker.tick(), undefined);
  busy = false;
  assert.equal((await worker.tick()).dossier.uid, uid);
  fill(uid, 3);
  dossiers.recordFailure('many', 'transient', 'token=12345', { retryAt: clock.at + 1000 });
  assert.doesNotMatch(dossiers.get('many').lastError, /12345/u);
  assert.equal((await worker.tick()).dossier.uid, 'few');
  assert.equal(await worker.tick(), undefined);
  clock.at += 1001;
  assert.equal((await worker.tick()).dossier.uid, 'many');
  clock.at += 3600000;
  worker.setConfig({ enabled: false });
  assert.equal(await worker.tick(), undefined);
  assert.equal(open().status().config.minNewMessages, 3);
  worker.setConfig({ enabled: true });
  assert.equal((await worker.tick()).dossier.uid, uid);
  fill(uid, 4);
  clock.at += 3600000;
  controller.abort();
  assert.equal(await worker.tick(), undefined);
});

test('自动路由过滤停用模型，按 flash、其他 DeepSeek、最近会话、默认路由依序选择', t => {
  const { open } = fixture(t);
  const defaultRoute = { provider: 'fallback', model: 'default' };
  const models = [{ id: 'deepseek-v4.1-flash', enabled: false }, 'deepseek-chat', 'deepseek-lite-flash'];
  const route = () => open({ listModels: () => ({ providers: [{ id: 'p', models }], defaultRoute }) }).status().effectiveRoute;
  assert.equal(route().model, 'deepseek-lite-flash');
  models.pop();
  assert.equal(route().model, 'deepseek-chat');
  models.pop();
  assert.deepEqual(route(), defaultRoute);
  let event;
  open({ ctx: { on: (name, handler) => { assert.equal(name, 'session/event'); event = handler; } } });
  event({ header: { agentPreset: 'yuyu-v3' }, requestHeader: () => ({ config: { model: 'recent', provider: 'p' } }) },
    { type: 'turn/end', data: { reason: { kind: 'completed' } } });
  assert.equal(route().model, 'recent');
});

test('主人桌宠根据已登记身份与当前代次汇入私聊，纯桌宠新主印象跨群且小默契不跨群', async t => {
  const { open, add, identity, store, policy } = fixture(t);
  identity.bindOwner({ channel: 'wechat', accountId: config.accountId, subjectId: uid, actorId: 'op', reason: 'fixture' });
  identity.registerCoopanion({ accountId: 'pet', subjectId: 'human', epoch: 'v2' });
  identity.bindOwner({ channel: 'coopanion', accountId: 'pet', subjectId: 'human', actorId: 'op', reason: 'fixture' });
  const desktop = { channel: 'coopanion', accountId: 'pet', speakerId: 'human', conversationId: 'desktop-private' };
  add('old', '过期的桌宠聊天', { ...desktop, epoch: 'v1' });
  add('current', '今天有点困啦', { ...desktop, epoch: 'v2' });
  const worker = open({ write: () => ({ ...mixed, usedPublic: [] }) });
  assert.deepEqual(worker.collectMaterials(uid).privateItems.map(i => i.eventId), ['current']);
  assert.equal((await worker.synthesize(uid)).status, 'ready');
  const destination = identity.coopanion({ accountId: 'pet', epoch: 'v2' });
  assert.match(renderPersonCards({ store, policy, destination, targets: ['human'] }), /小羽毛/u);
  const groupText = renderPersonCards({ store, policy, destination: { chatType: 'group' }, targets: [uid] });
  assert.match(groupText, /新人送装备/u);
  assert.doesNotMatch(groupText, /小羽毛/u);
  policy.revokeSource('current', 'coopanion');
  assert.equal(renderPersonCards({ store, policy, destination, targets: ['human'] }), '');
});

test('自动整理期间撤销群记忆授权不提交，采样以最近消息为准', async t => {
  const { open, add, dossiers } = fixture(t);
  let enabled = true;
  for (let i = 0; i < 45; i++) add('x' + i);
  const worker = open({ withAuthorizedChats: run => run({ config: { ...config, memoryGroupEnabled: enabled }, chats }),
    write: () => { enabled = false; return publicOutput; } });
  const materials = worker.collectMaterials(uid);
  assert.equal(materials.totalCount, 45);
  assert.equal(materials.publicItems.length, 40);
  assert.equal(materials.publicItems[0].eventId, 'x5');
  assert.equal((await worker.synthesize(uid)).status, 'cancelled');
  assert.equal(worker.collectMaterials(uid).totalCount, 0);
  assert.equal(dossiers.get(uid), null);
});

test('宿主人物列表上限 500，历史消息冷启动的就绪人物即使没有 people 行也排在普通联系人之前', async t => {
  const { createMemoryAdmin } = await import('../src/core/memory-admin.js');
  const { open, store, add } = fixture(t);
  const personDossier = open();
  add('archive-only', '还在等队友', { speakerId: 'archive' });
  personDossier.coldStart();
  await personDossier.idle();
  store.tx(() => {
    for (let i = 0; i < 510; i++) store.seePerson({ uid: 'recent-' + i });
  });
  const registry = { list: () => chats, get: id => chats.find(c => c.chatId === id) };
  const { memoryAdmin } = createMemoryAdmin({ memoryStore: store, config, registry, personDossier });
  const list = memoryAdmin('people');
  assert.equal(list.items.length, 500);
  assert.equal(list.items[0].uid, uid);
  assert.equal(list.items[1].uid, 'archive');
  assert.equal(list.items[1].hasDossier, true);
  assert.equal(list.items[1].count, 1);
  assert.equal(list.items[1].pendingNewMessages, 0);
});

test('3.10.0 真旧表幂等补列，纯私聊编辑和旧快照回滚均保留隔离及来源', t => {
  const { store, restart, dossiers } = fixture(t);
  dossiers.saveSynthesis('friend', { ...mixed, sourceEventIds: [], privateSourceEventIds: ['wxdb:private'] });
  dossiers.edit('friend', { summary: '旧私聊手帐', impression: '旧私聊里的故事' });
  for (const table of ['person_dossiers', 'person_dossier_versions']) {
    for (const column of ['visibility', 'owner_epoch', ...(table.endsWith('versions')
      ? ['last_synthesized_at','source_msg_count','familiarity','last_cursor_at'] : [])])
      store.db.exec(`ALTER TABLE ${table} DROP COLUMN ${column}`);
  }
  store.close();
  for (let pass = 0; pass < 2; pass++) {
    const db = restart();
    try {
      const d = db.personDossiers;
      const old = d.get('friend');
      assert.equal(old.visibility, 'private-only');
      const saved = d.edit('friend', { summary: '手工改写摘要', impression: '手工改写旧印象' });
      assert.equal(saved.privateImpression, mixed.privateImpression);
      assert.deepEqual(saved.privateSourceEventIds, ['wxdb:private']);
      const card = (chatType, chatId) => renderPersonCards({ store: db, destination: { chatType, chatId }, targets: ['friend'] });
      assert.equal(card('group', group), '');
      assert.match(card('private', 'friend'), /改写旧印象/u);
      assert.doesNotMatch(card('private', 'friend'), /小羽毛/u);
      assert.equal(card('private', 'other'), '');
      const snapshot = d.versions('friend').at(-1);
      assert.equal(snapshot.visibility, 'private-only');
      assert.equal(d.rollback('friend', snapshot.id).visibility, 'private-only');
      assert.equal(card('group', group), '');
    } finally { db.close(); }
  }
});

test('编辑与回滚还原完整元数据，乐观锁拒绝旧版本和合并后的写入', t => {
  const { dossiers, clock, policy, store } = fixture(t);
  const original = dossiers.saveSynthesis(uid, { ...mixed, sourceEventIds: ['wxdb:a'], privateSourceEventIds: ['wxdb:b'],
    familiarity: 'close', lastCursorAt: 1234, sourceMsgCount: 71, visibility: 'private-only' });
  const expected = { expectedCanonicalUid: uid, expectedRevision: 1 };
  const edited = dossiers.edit(uid, { summary: '新手写摘要', impression: '这是一份新印象', ...expected });
  const compare = item => {
    for (const key of ['visibility','familiarity','sourceEventIds','privateSourceEventIds','lastCursorAt','lastSynthesizedAt','sourceMsgCount','privateImpression'])
      assert.deepEqual(item[key], original[key], key);
  };
  compare(edited);
  assert.equal(renderPersonCards({ store, policy, destination: { chatType: 'group' }, targets: [uid] }), '');
  clock.at += 60000;
  dossiers.saveSynthesis(uid, { ...publicOutput, familiarity: 'passerby', sourceEventIds: ['new'], lastCursorAt: 5000, sourceMsgCount: 9 });
  const id = dossiers.versions(uid).at(-1).id;
  for (const action of [() => dossiers.edit(uid, { ...publicOutput, ...expected }),
    () => dossiers.rollback(uid, id, expected), () => dossiers.setLocked(uid, false, expected)])
    assert.throws(action, /档案已变更/u);
  compare(dossiers.rollback(uid, id, { expectedRevision: 3 }));
  dossiers.mergeAlias('alt', uid);
  assert.throws(() => dossiers.edit('alt', { ...publicOutput, expectedCanonicalUid: 'alt' }), /已合并/u);
  const rev = policy.revision;
  dossiers.unmergeAlias('alt');
  assert.notEqual(policy.revision, rev);
  assert.equal(dossiers.get(uid).status, 'stale');
  assert.deepEqual(dossiers.versions(uid), []);
  assert.throws(() => dossiers.rollback(uid, id));
});

test('普通人合并群聊和已开回应私聊，禁止未回应、ignored 和其他联系人的私聊注入', async t => {
  const { open, store, add, hostDbFile, clock } = fixture(t);
  const live = [...chats, { chatType: 'private', chatId: 'friend', replying: true },
    { chatType: 'private', chatId: 'off', replying: false }, { chatType: 'group', chatId: 'off@chatroom', groupMode: 'regular', replying: false }];
  const worker = open({ withAuthorizedChats: run => run({ config, chats: live }), write: () => mixed });
  add('public', '周末帮新人练级', { speakerId: 'friend' });
  add('personal', '今天也打两局', { speakerId: 'friend', conversationId: 'friend' });
  add('off', '不该入档', { speakerId: 'off', conversationId: 'off' });
  add('offgroup', '也不该入档', { speakerId: 'friend', conversationId: 'off@chatroom' });
  const host = new DatabaseSync(hostDbFile);
  host.exec('CREATE TABLE inbox(event_id TEXT PRIMARY KEY,payload TEXT,state TEXT)');
  host.prepare("INSERT INTO inbox VALUES ('ignored',?,'ignored')").run(JSON.stringify({ ...config, eventId: 'ignored',
    chatType: 'private', chatId: 'friend', senderId: 'friend', kind: 'text', text: '忽略的私聊', sentAt: ++clock.at }));
  host.close();
  assert.equal(worker.statistics().has('off'), false);
  assert.equal(worker.statistics().get('friend').totalCount, 2);
  const { dossier } = await worker.synthesize('friend');
  assert.equal(dossier.visibility, 'shared');
  assert.deepEqual(dossier.sourceEventIds, ['public','personal']);
  assert.equal(dossier.privateImpression, '');
  assert.deepEqual(dossier.privateSourceEventIds, []);
  const card = (chatType, chatId) => renderPersonCards({ store, destination: { chatType, chatId }, targets: ['friend'] });
  assert.match(card('group', group), /新人送装备/u);
  assert.equal(card('private', 'off'), '');
  live[3].replying = false;
  assert.equal(worker.statistics().get('friend').totalCount, 1);
});

test('凭据和保密表达在本人、邻接、旧印象、模型三字段及诊断中均被拦截', async t => {
  const { open, add, dossiers, store } = fixture(t);
  const { isSecretText } = await import('../src/core/policy.js');
  const bad = ['password is abc','ａｐｉ＿ｋｅｙ：abc','api key: abc','passcode: abc','token: abc12345','keep it secret','口令：9988',
    '密码是 1234','密钥：xyz123','验证码：654321','sk-value123456','Bearer abcdef123456','别告诉别人','不要告诉别人','不要把这件事告诉任何人','别跟别人说',
    '别说出去','保密','别外传','私下说','悄悄告诉你','别写进档案','别记进档案'];
  for (const [i, value] of bad.entries()) {
    assert.ok(isSecretText(value), value);
    add('bad-' + i, value);
    add('neighbor-' + i, value, { speakerId: 'other' });
    add('ok-' + i);
  }
  add('personal', '这是普通私聊', { conversationId: uid });
  dossiers.saveSynthesis(uid, { ...mixed, sourceEventIds: ['old'], privateSourceEventIds: ['old2'] });
  store.db.exec("UPDATE person_dossiers SET summary='别说出去',impression='password is abc',private_impression='ｔｏｋｅｎ：abc'");
  let output;
  const worker = open({ write: req => {
    assert.deepEqual(req.old, {});
    assert.equal(req.publicItems.length, bad.length);
    for (const item of req.publicItems) assert.equal(item['[上下文，非TA说]'], undefined);
    return output;
  } });
  for (const key of ['summary','impression','privateImpression']) {
    output = { ...mixed, [key]: mixed[key] + 'ａｐｉ＿ｋｅｙ：abc' };
    assert.equal((await worker.synthesize(uid)).error, 'invalid-output');
  }
  output = mixed;
  assert.equal((await worker.synthesize(uid)).status, 'ready');
  dossiers.recordFailure(uid, 'model', '不要把这件事告诉任何人 abc');
  assert.equal(dossiers.get(uid).lastError, '整理失败');
});

test('北京自然日限额、最短间隔与失败计费跨实例持久化，手动与冷启动不扣额', async t => {
  const { clock, open, add, store } = fixture(t);
  clock.at = Date.parse('2026-12-23T23:40:00+08:00');
  for (const speakerId of [uid, 'a', 'b', 'c']) for (let n = 0; n < 3; n++) add(speakerId + n, '今天练级', { speakerId });
  const worker = open({ write: () => { throw new Error('failed'); } });
  worker.setConfig({ enabled: true, minNewMessages: 3, cooldownHours: 1, dailyMaxCalls: 2 });
  assert.equal((await worker.tick()).status, 'failed');
  const next = open();
  assert.equal(next.status().autoCallsToday, 1);
  assert.equal(await next.tick(), undefined);
  clock.at += 300000;
  assert.equal((await next.tick()).status, 'ready');
  clock.at += 300000;
  assert.equal(await next.tick(), undefined);
  assert.equal((await next.synthesize('b', { manual: true })).status, 'ready');
  assert.ok(next.coldStart().total > 0);
  await next.idle();
  assert.equal(open().status().autoCallsToday, 2);
  clock.at = Date.parse('2026-12-24T00:00:00+08:00');
  assert.equal(next.status().autoCallsToday, 0);
  assert.ok(store.meta('yuyu_person_dossier_quota'));
  for (const dailyMaxCalls of [0, 101, 1.5]) assert.throws(() => next.setConfig({ dailyMaxCalls }));
});

test('只读 host 锁等待两秒后安全降级，解锁后恢复', t => {
  const { open, add, hostDbFile } = fixture(t);
  add('one');
  const host = new DatabaseSync(hostDbFile);
  host.exec('CREATE TABLE inbox(event_id TEXT,payload TEXT); BEGIN EXCLUSIVE');
  const worker = open();
  const start = Date.now();
  try {
    assert.equal(worker.statistics().size, 0);
    assert.ok(Date.now() - start >= 1800);
  } finally { host.exec('ROLLBACK'); host.close(); }
  assert.equal(worker.statistics().get(uid).totalCount, 1);
});

test('SurfCore recordDesktop 新记录进入主人共享主印象，跨库去重、缓存水位与撤回重算', async t => {
  const { open, store, policy, identity, add, clock, dossiers } = fixture(t);
  identity.bindOwner({ channel:'wechat', accountId:config.accountId, subjectId:uid, actorId:'op', reason:'owner' });
  identity.registerCoopanion({ accountId:'pet', subjectId:'human', epoch:'v2' });
  identity.bindOwner({ channel:'coopanion', accountId:'pet', subjectId:'human', actorId:'op', reason:'owner' });
  const records = [];
  let scans = 0;
  const narrative = { batch: run => run(), conversation() { scans++; return records; },
    addDialogue({ accountId, epoch, chatType, conversationId, eventId, speakerId, occurredAt, text, channel }) {
      records.push({ source:'yuyu-dialogue', platform:channel === 'coopanion' ? 'pet' : 'wechat', isSelf:false,
        createdAt:new Date(occurredAt).toISOString(), text, narrative:{ accountId, epoch, chatType, chatId:conversationId, eventId, subject:speakerId } });
      return true;
    } };
  const dialogue = new DialogueArchive({ store, policy, narrative });
  const dest = identity.coopanion({ accountId:'pet', epoch:'v2' });
  const worker = open({ write: req => req.privateItems.length ? mixed : publicOutput });
  add('wxdb:group');
  dialogue.record({ channel:'wechat', accountId:config.accountId, epoch:config.generation, conversationId:group,
    speakerId:uid, eventId:'wxdb:group', occurredAt:clock.at, text:'去练级', role:'user' });
  assert.equal(worker.statistics().get(uid).totalCount, 1);
  const initial = scans;
  worker.statistics();
  assert.equal(scans, initial);
  dialogue.recordDesktop(dest, [{ kind:'user', cursor:1, occurredAt:new Date(++clock.at).toISOString(), text:'晚上一起散步吧' }]);
  const id = records.at(-1).narrative.eventId;
  records.push({ ...records.at(-1), narrative:{ ...records.at(-1).narrative, epoch:'v1', eventId:'obsolete' } });
  assert.equal(worker.statistics().get(uid).totalCount, 2);
  assert.deepEqual(worker.collectMaterials(uid).privateItems.map(item => item.eventId), [id]);
  const { dossier } = await worker.synthesize(uid);
  assert.deepEqual(dossier.sourceEventIds, ['wxdb:group', id]);
  assert.deepEqual(dossier.privateSourceEventIds, [id]);
  assert.equal(scans, initial * 2);
  dialogue.recordDesktop(dest, [{ kind:'withdraw', cursor:2, target:1 }]);
  assert.equal(dossiers.get(uid).sourceRevoked, true);
  assert.equal(worker.statistics().get(uid).totalCount, 1);
  const { createMemoryAdmin } = await import('../src/core/memory-admin.js');
  const { memoryAdmin } = createMemoryAdmin({ memoryStore:store, config, personDossier:worker,
    registry:{ list:() => chats, get:id => chats.find(c => c.chatId === id) } });
  const [person] = memoryAdmin('people').items;
  assert.ok(!person.hasDossier && person.dossierInvalidated && person.sourceRevoked);
  assert.equal(memoryAdmin('person', { uid }).dossier.sourceRevoked, true);
  assert.equal(await worker.tick(), undefined);
  clock.at += 6 * 3600000;
  assert.equal((await worker.tick()).status, 'ready');
  assert.deepEqual(dossiers.get(uid).sourceEventIds, ['wxdb:group']);
  assert.equal(dossiers.get(uid).sourceRevoked, false);
});

test('冷启动批次只读一次叙事窗口，来源超限不带 prior 且不截断单条依赖', async t => {
  const { store, open, add, dossiers } = fixture(t);
  let scans = 0;
  store.narrative = { conversation() { scans++; return []; } };
  for (const speakerId of ['a','b','c']) add(speakerId, '常来报到', { speakerId });
  const worker = open({ write: req => {
    assert.deepEqual(req.old, {});
    return { ...mixed, usedPublic:req.publicItems.map(i => i.id), usedPrivate:req.privateItems.map(i => i.id) };
  } });
  assert.equal(worker.coldStart().total, 3);
  await worker.idle();
  assert.equal(worker.status().completed, 3);
  assert.equal(scans, 2);
  dossiers.saveSynthesis(uid, { ...mixed, sourceEventIds:Array.from({ length:80 }, (_,i) => 'old' + i),
    privateSourceEventIds:Array.from({ length:40 }, (_,i) => 'oldp' + i) });
  for (let i = 0; i < 40; i++) {
    add('g' + i, '帮新人练级', { originId:'og' + i });
    add('p' + i, '晚上打游戏', { conversationId:uid, originId:'op' + i });
  }
  const { dossier } = await worker.synthesize(uid);
  assert.ok(dossier.sourceEventIds.length <= 80 && dossier.privateSourceEventIds.length <= 40);
  assert.ok(dossier.sourceEventIds.includes('p39') && dossier.sourceEventIds.includes('op39'));
  assert.ok(!dossier.sourceEventIds.some(id => id.startsWith('old')));
});

test('引擎监听桌宠解绑和微信换主，立即清理混合版本并通知策略', async t => {
  const { openMemoryEngine } = await import('../src/memory/engine.js');
  const directory = mkdtempSync(path.join(tmpdir(), 'owner-change-'));
  const core = await openMemoryEngine({ directory, config:{ ...config, peers:[chats[2]] }, index:false });
  t.after(async () => { await core.stop(); rmSync(directory, { recursive:true, force:true }); });
  const d = core.store.personDossiers, events = [];
  core.setInvalidationListener(e => events.push(e.reason));
  core.identity.registerCoopanion({ accountId:'pet', subjectId:'human', epoch:'v2' });
  const link = { channel:'coopanion', accountId:'pet', subjectId:'human', actorId:'op', reason:'owner' };
  d.edit(uid, { ...mixed, lock:false });
  core.identity.bindOwner(link);
  assert.equal(d.get(uid).privateImpression, mixed.privateImpression);
  const save = () => d.saveSynthesis(uid, { ...mixed, familiarity:'owner', sourceEventIds:['wechat','coopanion:desktop'], privateSourceEventIds:['coopanion:desktop'] });
  save();
  d.edit(uid, mixed);
  events.length = 0;
  core.identity.unlinkOwner(link);
  assert.ok(events.includes('dossier.changed'));
  assert.equal(d.get(uid).status, 'stale');
  assert.equal(d.versions(uid).length, 0);
  save();
  core.updateWechatPolicy({ ...config, peers:[{ ...chats[2], chatId:'new' }] });
  assert.equal(d.get(uid).status, 'stale');
  assert.equal(d.get(uid).privateImpression, '');
  assert.throws(() => d.rollback(uid));
});

test('主印象与主人小默契分开引用，编辑保留依赖，旧授权不能通过回滚复活', async t => {
  const { store, identity, policy, add, open, dossiers } = fixture(t);
  add('wxdb:group');
  add('wxdb:hobby', '周末爬山', { conversationId:uid });
  add('wxdb:nickname', '小羽毛晚安', { conversationId:uid });
  const worker = open({ write:() => ({ ...mixed, usedPrivateImpression:[2] }) });
  const { dossier } = await worker.synthesize(uid);
  assert.deepEqual(dossier.sourceEventIds, ['wxdb:group','wxdb:hobby']);
  assert.deepEqual(dossier.privateSourceEventIds, ['wxdb:nickname']);
  const edited = dossiers.edit(uid, { summary:'喜欢周末去爬山', impression:'他经常周末约朋友去山里玩' });
  assert.equal(edited.privateImpression, mixed.privateImpression);
  const id = dossiers.versions(uid)[0].id;
  const card = () => renderPersonCards({ store, policy, destination:{ chatType:'group', chatId:group }, targets:[uid] });
  assert.match(card(), /山里玩/u);
  policy.revokeWechatSource('wxdb:nickname');
  assert.equal(dossiers.get(uid).sourceRevoked, true);
  assert.equal(card(), '');
  identity.unlinkOwner({ channel:'wechat', accountId:config.accountId, subjectId:uid, actorId:'op', reason:'test' });
  assert.throws(() => dossiers.rollback(uid, id), /授权已变更/u);
});

test('旧普通人混合档不向本人注入私下栏，自动重算清空，并仅在事务提交后通知', async t => {
  const { store, add, open, dossiers, clock, policy } = fixture(t);
  const friend = 'friend';
  add('wxdb:hello', '周末去爬山', { speakerId:friend });
  dossiers.saveSynthesis(friend, { ...mixed, sourceEventIds:['wxdb:hello'], privateSourceEventIds:['wxdb:old'], lastCursorAt:clock.at });
  const destination = policy.identity.wechat({ ...config, chatType:'private', chatId:friend, senderId:friend, eventId:'wxdb:now' });
  const card = renderPersonCards({ store, policy, destination, targets:[friend] });
  assert.match(card, /新人送装备/u);
  assert.doesNotMatch(card, /小羽毛/u);
  const worker = open({ write:req => {
    assert.equal(req.old.privateImpression, undefined);
    return publicOutput;
  } });
  clock.at += 6 * 3600000;
  const { dossier } = await worker.tick();
  assert.equal(dossier.privateImpression, '');
  assert.deepEqual(dossier.privateSourceEventIds, []);
  const before = policy.revision;
  assert.throws(() => store.tx(() => {
    dossiers.setRemark(friend, '阿鹿');
    assert.equal(policy.revision, before);
    throw new Error('rollback');
  }), /rollback/u);
  assert.equal(policy.revision, before);
  assert.equal(dossiers.remarkOf(friend), null);
  dossiers.setRemark(friend, '阿鹿');
  assert.notEqual(policy.revision, before);
});

test('工作与档案采用自定义身份，手动摘要允许 50 字',async t=>{
  const {apply}=await import('../src/agent/work-agent.js');
  let section;
  apply({on(){},effect(){},systemPrompt:{section:s=>{section=s;},context(){}},
    yuyu:{personaSnapshot:()=>({text:'角色',style:{botName:'小禾',ownerTitle:'队长'}})}});
  const prompt=section.text({agent:{}});
  assert.match(prompt,/小禾（工作）/);
  assert.match(prompt,/队长/);
  assert.doesNotMatch(prompt,/羽羽/);
  const {open,add,dossiers}=fixture(t);
  add('wxdb:identity');
  let guide;
  const worker=open({botName:()=> '小禾',write:async req=>{guide=req.messages[0].content[0].text;return publicOutput;}});
  await worker.synthesize(uid);
  assert.match(guide,/你是小禾/);
  assert.match(guide,/10–50字/);
  const {validateDossierOperation}=await import('../src/memory/person-dossier.js');
  const values={op:'dossierEdit',uid,summary:'好'.repeat(50),impression:publicOutput.impression};
  validateDossierOperation(values);
  dossiers.edit(uid,values);
  assert.equal(dossiers.get(uid).summary,values.summary);
  assert.throws(()=>validateDossierOperation({...values,summary:values.summary+'好'}));
});

test('共享印象拒绝带引号的六字私聊片段，允许一般短句',async()=>{
  const {parseDossierJson}=await import('../src/memory/person-dossier.js');
  const materials={publicItems:[],privateItems:[{text:'周末一起看星星好吗',dependencies:['private']},{text:'喜欢猫',dependencies:['cat']}]};
  const parse=summary=>parseDossierJson({...publicOutput,summary,usedPrivate:[1,2]},materials);
  for(const [left,right] of ['“”','‘’','「」','『』','""']){
    for(const suffix of ['','。','！？,；'])assert.throws(()=>parse('常说'+left+'末一起看星星'+suffix+right),/私聊原话/);
  }
  assert.ok(parse('喜欢猫，也会说“喜欢猫”'));
  assert.ok(parse('周末一起看星星'));
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { MemoryStore } from '../src/memory/store.js';
import { PersonRelationsStore } from '../src/memory/person-relations.js';
import { GrowthJournal } from '../src/memory/growth.js';
import { MemoryCoordinator } from '../src/memory/coordinator.js';
import { inspectPersonCard, renderPersonCards } from '../src/memory/person-card.js';
import { Ledger } from '../src/delivery/ledger.js';
import { WechatMemoryBoundary } from '../src/adapters/wechat/memory-boundary.js';
import { createTransportServer } from '../src/delivery/transport-server.js';
import { TextDispatcher } from '../src/harness/text-dispatcher.js';
import { IdentityService } from '../src/core/identity.js';
import { MemoryPolicy } from '../src/core/policy.js';
import { createMemoryAdmin } from '../src/core/memory-admin.js';
import { groupMemberAliases, namesDifferentSubject, resolveGroupMember } from '../src/memory/group-members.js';
import { apply as applyAgent } from '../src/agent/index.js';
import { registerGrowth } from '../src/agent/growth.js';

const accountId = 'acct', generation = 'epoch', workspace = { id: 'workspace' };
const group = { chatType: 'group', chatId: 'g1@chatroom', groupMode: 'regular', displayName: '宿舍群', replying: true,
  members: { ada: '阿达', bea: '阿贝', cy: '同名', dan: '同名' } };
const otherGroup = { ...group, chatId: 'g2@chatroom', displayName: '同学群', members: { ada: '阿达', eli: '阿伊' } };
const owner = { chatType: 'private', chatId: 'owner', isMaster: true, displayName: '主人' };
const scopeOf = (peer, account = accountId) => JSON.stringify([account, peer.chatType, peer.chatId]);
const scope = scopeOf(group);
const input = (extra = {}) => ({ ...group, accountId, scope, subjectA: 'bea', subjectB: 'ada',
  relation: ' 室友 ', quote: '我们俩是室友', eventId: 'wxdb:source', ...extra });

function observeTool(coordinator) {
  const tools = new Map();
  registerGrowth({ tools: { register: tool => tools.set(tool.name, tool) }, systemPrompt: { context() {}, section() {} },
    yuyu: { groupRelation: (...args) => coordinator.groupRelation(...args) } }, { groupConversation: true });
  return (id, args) => tools.get('yuyu_group_relation').execute(args, { agent: { id } });
}

function setup(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'yuyu-relations-'));
  const store = new MemoryStore(path.join(dir, 'memory.sqlite'), path.join(dir, 'revocations.sqlite'));
  const ledger = new Ledger(path.join(dir, 'host.sqlite'));
  t.after(() => { ledger.close(); store.close(); rmSync(dir, { recursive: true, force: true }); });
  const identity = new IdentityService(store.journal);
  const policy = new MemoryPolicy({ store, identity });
  identity.ensureWechatOwner({ accountId, subjectId: owner.chatId });
  const peers = [group, otherGroup, owner];
  const registry = { get: id => peers.find(peer => peer.chatId === id), list: () => peers, byChatId: () => new Map(peers.map(peer => [peer.chatId, peer])) };
  const config = { accountId, generation, memoryGroupEnabled: true };
  return { store, policy, ledger, registry, config, relations: store.personRelations };
}

test('群关系按规范化成员对更新、归档，严格按账号与群隔离', t => {
  const { relations } = setup(t);
  const first = relations.observe(input({ now: 10 }));
  assert.equal(first.revision, 1);
  assert.deepEqual([first.subject_a, first.subject_b, first.relation], ['ada', 'bea', '室友']);
  const updated = relations.observe(input({ subjectA: 'ada', subjectB: 'bea', relation: '老\u200b 同学', now: 12 }));
  assert.equal(updated.id, first.id);
  assert.equal(updated.created_at, 10);
  assert.equal(updated.updated_at, 12);
  assert.equal(updated.relation, '老 同学');
  assert.equal(updated.revision, 2);
  const second = relations.observe(input({ chatId: otherGroup.chatId, scope: scopeOf(otherGroup) }));
  const foreign = relations.observe(input({ accountId: 'other-account', scope: scopeOf(group, 'other-account') }));
  assert.equal(relations.remove({ id: first.id, scope: scopeOf(otherGroup) }), null);
  assert.deepEqual(relations.listForScope(scope).map(row => row.id), [first.id]);
  const removed = relations.remove({ scope, subjectA: 'bea', subjectB: 'ada', now: 15 });
  assert.deepEqual([removed.stage, removed.revision], ['archived', 3]);
  assert.deepEqual(relations.listForScope(scope), []);
  assert.equal(relations.listForScope(scopeOf(otherGroup))[0].id, second.id);
  assert.equal(relations.listForScope(scopeOf(group, 'other-account'))[0].id, foreign.id);
  assert.deepEqual((({ id, revision }) => [id, revision])(relations.observe(input())), [first.id, 4]);
  for (const invalid of [
    { accountId: 'wrong' }, { chatId: 'wrong' }, { scope: scopeOf(owner), chatId: owner.chatId },
    { subjectA: '__self__' }, { subjectA: 'ada' }, { relation: '友' }, { relation: '友'.repeat(41) },
  ]) assert.throws(() => relations.observe(input(invalid)));
  assert.deepEqual(relations.listForPerson('ada'), []);
});

test('旧关系表自动补修订号，写入失败时正文、阶段和修订号一起回滚', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const first = new PersonRelationsStore(db).observe(input());
  db.exec('ALTER TABLE person_relations DROP COLUMN revision');
  const migrated = new PersonRelationsStore(db);
  assert.equal(migrated.listForScope(scope)[0].revision, 1);
  db.exec(`CREATE TRIGGER fail_relation_write AFTER UPDATE ON person_relations
    BEGIN SELECT RAISE(ABORT, 'fixture rollback'); END`);
  assert.throws(() => migrated.observe(input({ relation: '同学' })), /fixture rollback/u);
  assert.throws(() => migrated.remove({ id: first.id }), /fixture rollback/u);
  const stored = migrated.listForScope(scope)[0];
  assert.deepEqual([stored.relation, stored.stage, stored.revision], ['室友', 'active', 1]);
  db.exec('DROP TRIGGER fail_relation_write');
  assert.equal(migrated.remove({ id: first.id }).revision, 2);
});

test('人物卡只注入同群两条关系且追踪实际使用的来源，面板隐藏已撤回关系', t => {
  const { store, relations, policy } = setup(t);
  for (const [index, uid] of ['bea', 'cy', 'dan'].entries()) {
    relations.observe(input({ subjectA: uid, eventId: 'wxdb:local-' + index, now: 20 - index }));
  }
  relations.observe(input({ scope: scopeOf(otherGroup), chatId: otherGroup.chatId, subjectA: 'eli',
    relation: '同学', eventId: 'wxdb:foreign' }));
  const sourceIds = new Set();
  const relationDepsByLine = new Map();
  const destination = { channel: 'wechat', accountId, chatType: 'group', chatId: group.chatId, scope };
  const args = { store, relations, destination, scope, targets: ['ada'], nameOf: uid => group.members[uid], sourceIds, relationDepsByLine };
  const text = renderPersonCards(args);
  assert.match(text, /群内关系：和阿贝是室友/u);
  assert.equal([...text.matchAll(/群内关系/gu)].length, 2);
  assert.deepEqual([...sourceIds], ['wxdb:local-0', 'wxdb:local-1']);
  assert.deepEqual([...relationDepsByLine.values()].flat(), relations.listForScope(scope, { limit: 2 })
    .map(row => ({ relationId: row.id, revision: 1, stage: 'active' })));
  assert.equal(renderPersonCards({ ...args, destination: { ...destination, scope: undefined, chatId: 'other-group' } }), '');
  for (const chatType of ['private', 'desktop']) assert.equal(renderPersonCards({ ...args, destination: { chatType } }), '');
  const cappedSources = new Set();
  const cappedDeps = new Map();
  const capped = renderPersonCards({ ...args, maxChars: 12, sourceIds: cappedSources, relationDepsByLine: cappedDeps });
  assert.ok(capped.length <= 12);
  assert.equal(cappedSources.size, 0);
  assert.equal(cappedDeps.size, 0);
  policy.revokeSource('wxdb:local-0', 'test');
  assert.doesNotMatch(renderPersonCards(args), /阿贝是室友/u);
  const labels = new Map([[scope, '宿舍'], [scopeOf(otherGroup), '班群']]);
  const info = inspectPersonCard({ store, relations, uid: 'ada', allowedScopes: [...labels.keys(), scopeOf(owner)],
    chatLabelOf: key => labels.get(key), nameInScope: (_key, uid) => uid === 'eli' ? '阿伊' : null });
  assert.deepEqual(new Set(info.relations.map(row => row.otherUid)), new Set(['cy', 'dan', 'eli']));
  assert.deepEqual(info.relations.find(row => row.otherUid === 'eli'), {
    id: relations.listForScope(scopeOf(otherGroup))[0].id, scope: scopeOf(otherGroup), scopeLabel: '班群',
    chatId: otherGroup.chatId, otherUid: 'eli', otherName: '阿伊', relation: '同学', quote: '我们俩是室友',
    sourceKind: 'observed', updatedAt: relations.listForScope(scopeOf(otherGroup))[0].updated_at,
  });
  assert.equal(relations.countByPerson({ allowedScopes: [scope] }).get('ada'), 2);
});

test('模型工具以可信群和原文解析成员，面板只能维护已开启群', t => {
  const { store, ledger, registry, config, relations, policy } = setup(t);
  store.seePerson({ uid: 'fan', name: '阿凡', chatKey: 'group:' + group.chatId });
  store.seePerson({ uid: 'eli', name: '阿伊', chatKey: 'group:' + otherGroup.chatId });
  store.seePerson({ uid: owner.chatId, name: '主人', chatKey: 'private:' + owner.chatId });
  const bind = (peer, session, text) => {
    const event = { version: 1, eventId: 'wxdb:' + session, accountId, generation,
      chatId: peer.chatId, chatType: peer.chatType, senderId: peer.chatType === 'group' ? 'ada' : peer.chatId,
      sourceCursor: session, sentAt: 1000, kind: 'text', text };
    ledger.receive([event]);
    ledger.db.prepare("UPDATE inbox SET state='processing' WHERE event_id=?").run(event.eventId);
    ledger.db.prepare('INSERT INTO conversation_bindings VALUES (?,?,?,?,?,?,?)')
      .run(session, accountId, generation, event.chatType, event.chatId, workspace.id, session);
    ledger.db.prepare(`INSERT INTO event_work(event_id,session_id,request_id,created_at,expires_at,input_text)
      VALUES (?,?,?,?,?,?)`).run(event.eventId, session, 'request-' + session, 1000, 2000, '【背景】我和阿伊是同学');
    return event;
  };
  const current = bind(group, 'group', '@羽羽 我和阿凡是室友');
  bind(owner, 'private', '我和阿凡是室友');
  const batch = { ...current, eventId: 'wxdb:batch', sourceCursor: 'batch', senderId: 'fan', text: '阿达和我是同学' };
  const witness = { ...current, eventId: 'wxdb:witness', sourceCursor: 'witness', senderId: 'cy', text: '阿达和阿凡是室友' };
  const ambiguous = { ...current, eventId: 'wxdb:ambiguous', sourceCursor: 'ambiguous', senderId: 'fan', text: '阿达和同名是室友' };
  const newcomer = { ...current, eventId: 'wxdb:newcomer', sourceCursor: 'newcomer', senderId: 'new-member',
    senderName: '阿新', text: '阿达和我是邻居' };
  const secret = { ...current, eventId: 'wxdb:secret', sourceCursor: 'secret', senderId: 'fan', text: '这件事保密：阿达和我是情侣' };
  ledger.receive([batch, witness, ambiguous, newcomer, secret]);
  ledger.db.prepare('UPDATE event_work SET turn_speakers=? WHERE event_id=?').run(JSON.stringify(
    [batch, witness, ambiguous, newcomer, secret].map(row => ({ eventId: row.eventId, senderId: row.senderId, senderName: row.senderName,
      text: row.text, section: 'batch' }))), current.eventId);
  const coordinator = new MemoryCoordinator({ store, ledger, workspace, accountId, generation, registry, memoryGroupEnabled: true });
  const observe = { action: 'observe', personA: '阿达', personB: '阿凡', relation: '室友', quote: '我和阿凡是室友' };
  const execute = observeTool(coordinator);
  const call = (args, id = 'group') => execute(id, args);
  for (const change of [{ personB: '阿伊' }, { personB: '同名' }, { personB: 'ada' },
    { quote: '我和阿伊是同学' }, { quote: '阿达和我是情侣' }, { quote: '' }]) assert.equal(call({ ...observe, ...change }).ok, false);
  assert.equal(call(observe, 'private').ok, false);
  coordinator.memoryGroupEnabled = false;
  assert.equal(call(observe).ok, false);
  coordinator.memoryGroupEnabled = true;
  const beforeObserve = policy.revision;
  const mismatch = { ok: false, saved: false, error: 'relation-quote-mismatch', note: '引文未指向这两位群成员，不能记录无关成员的关系。' };
  assert.deepEqual(call({ ...observe, personA: 'cy', personB: 'dan' }), mismatch);
  assert.deepEqual(call({ ...observe, personB: 'dan', quote: ambiguous.text }), mismatch);
  assert.deepEqual(call({ ...observe, personA: 'cy', quote: batch.text }), mismatch);
  assert.equal(call(observe).ok, true);
  assert.equal(policy.revision, beforeObserve);
  assert.equal(relations.listForScope(scope)[0].event_id, current.eventId);
  assert.equal(call({ ...observe, quote: witness.text }).ok, true);
  assert.equal(relations.listForScope(scope)[0].event_id, witness.eventId);
  const beforeUpdate = policy.revision;
  assert.equal(call({ ...observe, quote: batch.text, relation: '同学' }).ok, true);
  assert.equal(policy.revision, beforeUpdate);
  assert.equal(relations.listForScope(scope)[0].event_id, batch.eventId);
  assert.equal(call({ ...observe, action: 'remove', quote: undefined }).ok, false);
  assert.deepEqual(call({ ...observe, action: 'remove', quote: ambiguous.text }), mismatch);
  assert.equal(call({ ...observe, action: 'remove' }).removed, true);
  const withNewcomer = { ...observe, personB: '阿新', quote: newcomer.text, relation: '邻居' };
  assert.equal(call(withNewcomer).ok, true);
  assert.equal(relations.listForScope(scope)[0].event_id, newcomer.eventId);

  const { memoryAdmin } = createMemoryAdmin({ memoryStore: store, registry, config });
  const values = { scope, subjectA: 'fan', subjectB: 'ada', relation: '老同学', quote: '面板核实' };
  assert.throws(() => memoryAdmin('relationAdd', { ...values, scope: scopeOf(owner) }), /常规群聊/u);
  assert.throws(() => memoryAdmin('relationAdd', { ...values, subjectB: 'eli' }), /真实群成员/u);
  const result = memoryAdmin('relationAdd', values);
  const [row] = result.person.relations;
  assert.equal(row.sourceKind, 'operator');
  assert.equal(memoryAdmin('people').items.find(person => person.uid === 'fan').relationCount, 1);
  assert.equal(memoryAdmin('people').items.find(person => person.uid === owner.chatId).isOwner, true);
  config.memoryGroupEnabled = false;
  assert.throws(() => memoryAdmin('relationRemove', { id: row.id }), /常规群聊/u);
  config.memoryGroupEnabled = true;
  const beforeRemove = policy.revision;
  assert.deepEqual(memoryAdmin('relationRemove', { id: row.id }), { ok: true });
  assert.equal(policy.revision, beforeRemove);
  assert.deepEqual(memoryAdmin('person', { uid: 'fan' }).relations, []);
  const afterRemove = policy.revision;
  assert.deepEqual(memoryAdmin('relationRemove', { id: row.id }), { ok: true });
  assert.equal(policy.revision, afterRemove);
});

test('群昵称与人物表别名同时参与匹配，同名第三人不能归到当前发言人', t => {
  const { store } = setup(t);
  store.seePerson({ uid: 'cy', nickname: '小岑', chatKey: 'group:' + group.chatId });
  const members = groupMemberAliases(store, group);
  assert.equal(resolveGroupMember(members, '小岑'), 'cy');
  assert.equal(resolveGroupMember(members, '同名'), null);
  for (const text of ['同名不爱喝咖啡', '对方（同名）不爱喝咖啡', '小岑不爱喝咖啡']) {
    assert.equal(namesDifferentSubject(text, 'ada', members), true, text);
  }
  assert.equal(namesDifferentSubject('同名不爱喝咖啡', 'cy', members), false);
});

function dispatchRelations(t, onSubmit) {
  const fx = setup(t);
  const { ledger, store, policy, registry } = fx;
  const now = () => 1_000_000;
  const boundary = new WechatMemoryBoundary({ ledger, policy, accountId, generation });
  const coordinator = new MemoryCoordinator({ store, ledger, workspace, accountId, generation, registry, boundary, memoryGroupEnabled: true });
  const call = observeTool(coordinator);
  let seq = 0, sessionSeq = 0;
  const requests = new Map();
  const results = new Map();
  const makeEvent = (peer, text, extra) => {
    const localId = ++seq;
    return { version: 1, eventId: 'wxdb:' + localId, accountId, generation, chatType: 'group', chatId: peer.chatId,
      senderId: 'ada', sentAt: now() - 5, sourceCursor: JSON.stringify({ shard: 'fixture', localId }),
      kind: 'text', text, mentionedSelf: true, ...extra };
  };
  const sessions = {
    async createInWorkspace() { return 'relation-session-' + ++sessionSeq; },
    async belongsTo() { return true; },
    async final(_session, id) {
      if (!requests.has(id)) return { status: 'absent' };
      const event = requests.get(id).event_id;
      return results.has(event) ? { status: 'ready', turnId: id, text: results.get(event) } : { status: 'pending' };
    },
    async submit({ sessionId, requestId, text }) {
      const work = ledger.db.prepare('SELECT * FROM event_work WHERE request_id=?').get(requestId);
      requests.set(requestId, work);
      onSubmit?.({ call, work, sessionId, text });
    },
  };
  const dispatcher = new TextDispatcher({ ledger, sessions, regularGroupSessions: sessions, workspace, accountId, generation,
    registry, peers: registry.list(), now, boundary, memory: coordinator, memoryGroup: true, memoryGroupMentionedContextTurns: 0,
    signal: new AbortController().signal });
  return { ...fx, now, makeEvent, boundary, requests, results, dispatcher };
}

async function deliveryRequest(t, fx, boundary = fx.boundary) {
  const token = 'fixture-relations-transport-token-000';
  const server = await createTransportServer({ ...fx.config, ledger: fx.ledger, token, boundary, now: fx.now, allowedChats: [group] });
  t.after(() => server.close());
  return async (route, values = {}) => {
    const response = await fetch(`${server.url}/${route}`, { method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ version: 1, accountId, generation, ...values }) });
    return { status: response.status, ...await response.json() };
  };
}

test('群 A 同轮观察新关系后仍可出站，群 B 在途草稿也继续通过', async t => {
  const quote = '我和阿贝是室友';
  let a, b, observed;
  const fx = dispatchRelations(t, ({ call, work, sessionId }) => {
    if (work.event_id !== a.eventId) return;
    assert.equal(fx.boundary.canReply(b.eventId), true);
    observed = call(sessionId, { action: 'observe', personA: 'ada', personB: 'bea', quote, relation: '室友' });
  });
  const { ledger, now, makeEvent, dispatcher, boundary, results, policy } = fx;
  a = makeEvent(group, quote);
  b = makeEvent(otherGroup, '那边天气怎么样？');
  ledger.receive([b], now());
  await dispatcher.tick();
  assert.equal(boundary.canReply(b.eventId), true);
  const revision = policy.revision;
  ledger.receive([a], now());
  await dispatcher.tick();
  assert.equal(observed?.ok, true);
  assert.equal(policy.revision, revision);
  assert.equal(boundary.canReply(a.eventId), true);
  assert.equal(boundary.canReply(b.eventId), true);
  assert.equal(ledger.db.prepare('SELECT COUNT(*) AS count FROM core_wechat_relation_deps').get().count, 0);
  results.set(a.eventId, '知道啦，合住还顺利吗？');
  results.set(b.eventId, '我这里刚刚放晴了。');
  await dispatcher.tick();
  assert.deepEqual(new Set(ledger.db.prepare('SELECT event_id FROM outbox').all().map(row => row.event_id)), new Set([a.eventId, b.eventId]));
  const post = await deliveryRequest(t, fx);
  const { command } = await post('claim');
  assert.equal(command.sourceEventId, a.eventId);
  assert.equal((await post('executing', { commandId: command.commandId, leaseId: command.leaseId })).executing, true);
});

for (const mutation of ['管理员归档', '模型更新', '来源撤回']) {
  test(`已引用关系的草稿在${mutation}后失效并触发历史修复`, async t => {
    let oldDraft;
    const quote = '我和阿贝改成同学了';
    let submittedText, modelUpdate;
    const fx = dispatchRelations(t, ({ call, work, sessionId, text }) => {
      submittedText = text;
      if (mutation === '模型更新' && work.event_id === oldDraft.eventId) {
        modelUpdate = call(sessionId, { action: 'observe', personA: 'ada', personB: 'bea', quote, relation: '同学' });
      }
    });
    const { ledger, now, makeEvent, dispatcher, boundary, results, relations, policy, store, registry, config } = fx;
    const source = makeEvent(group, '我和阿贝是室友');
    ledger.receive([source], now());
    ledger.skip(source.eventId, 'fixture-source', now());
    const first = relations.observe(input({ eventId: source.eventId, quote: source.text }));
    oldDraft = makeEvent(group, mutation === '模型更新' ? quote : '还记得我和阿贝吗？');
    ledger.receive([oldDraft], now());
    await dispatcher.tick();
    assert.match(submittedText, /群内关系：和阿贝是室友/u);
    const work = ledger.db.prepare('SELECT session_id FROM event_work WHERE event_id=?').get(oldDraft.eventId);
    const stored = ledger.db.prepare('SELECT relation_id,revision,stage FROM core_wechat_relation_deps WHERE event_id=?').all(oldDraft.eventId);
    assert.deepEqual(stored.map(Object.values), [[first.id, 1, 'active']]);
    let post, leased;
    if (mutation === '模型更新') {
      assert.equal(modelUpdate?.ok, true);
    } else {
      assert.equal(boundary.canReply(oldDraft.eventId), true);
      results.set(oldDraft.eventId, '我还记得你们是室友。');
      await dispatcher.tick();
      post = await deliveryRequest(t, fx);
      leased = (await post('claim')).command;
      assert.equal(leased.sourceEventId, oldDraft.eventId);
      if (mutation === '管理员归档') createMemoryAdmin({ memoryStore: store, registry, config }).memoryAdmin('relationRemove', { id: first.id });
      else policy.revokeWechatSource(source.eventId);
    }
    const restarted = new WechatMemoryBoundary({ ledger, policy, accountId, generation });
    assert.equal(restarted.canReply(oldDraft.eventId), false);
    assert.equal(restarted.sessionCurrent(work.session_id), false);
    const repair = restarted.repairPlan(work.session_id);
    assert.equal(repair.requests.find(item => item.eventId === oldDraft.eventId)?.safe, false);
    if (leased) {
      const blocked = await post('executing', { commandId: leased.commandId, leaseId: leased.leaseId });
      assert.notEqual(blocked.executing, true);
      assert.equal(ledger.status(leased.commandId).executed_at, null);
      restarted.finishRepair(work.session_id, repair, [], restarted.revision);
      assert.equal(ledger.status(leased.commandId).status, 'cancelled');
    } else {
      results.set(oldDraft.eventId, '这条基于修改前的关系。');
      await dispatcher.tick();
      assert.equal(ledger.db.prepare('SELECT 1 FROM outbox WHERE event_id=?').get(oldDraft.eventId), undefined);
    }
  });
}

test('人物列表先取主人和实际有档案的人，再按最近出现补足 200 人', t => {
  const { store, registry, config } = setup(t);
  const growth = new GrowthJournal(store);
  const { memoryAdmin } = createMemoryAdmin({ memoryStore: store, growth, registry, config });
  for (const uid of [owner.chatId, 'fact-only', 'resolved-only', 'muted-only', 'note-only', 'ada']) store.seePerson({ uid });
  store.db.prepare('UPDATE people SET last_seen_at=1').run();
  for (let i = 0; i < 201; i++) store.seePerson({ uid: `recent-${i}` });
  const fact = store.bind({ accountId, chatType: 'private', chatId: 'fact-only', senderId: 'fact-only' },
    { kind: 'admitted-message', eventId: 'operator:fact', text: '午饭习惯吃米饭', sentAt: Date.now() }).operator('午饭习惯吃米饭', '午饭习惯吃米饭');
  assert.ok(fact.id);
  for (const stage of ['resolved', 'muted']) growth.admin('add', { scope: scopeOf(owner), subject: `${stage}-only`,
    kind: 'thread', topic: 'profile.fixture', text: '上周约好的试讲', stage });
  store.addPersonNote('note-only', '旧版人物备注');
  store.personRelations.observe(input({ sourceKind: 'operator', eventId: 'operator:relation' }));
  const { items } = memoryAdmin('people');
  assert.equal(items.length, 200);
  assert.equal(items[0].uid, owner.chatId);
  const profile = new Map(items.slice(1, 6).map(row => [row.uid, row]));
  assert.equal(profile.get('fact-only').factCount, 1);
  assert.equal(profile.get('resolved-only').totalEntries, 1);
  assert.equal(profile.get('resolved-only').growthCount, 0);
  assert.equal(profile.get('muted-only').totalEntries, 1);
  assert.equal(profile.get('note-only').notes, 1);
  assert.equal(profile.get('ada').relationCount, 1);
  assert.ok(items.slice(6).every(row => row.uid.startsWith('recent-') && row.factCount === 0 && row.totalEntries === 0));
});

test('私聊 preset 只注册提醒工具，群聊 preset 只注册关系工具', () => {
  for (const groupConversation of [false, true]) {
    for (const growthEnabled of [false, true]) {
      const tools = new Map();
      applyAgent({
        yuyu: { growthEnabled, growthForSession() {}, groupRelation() {}, ownerReminderContext() {} },
        systemPrompt: { section() {}, context() {} },
        tools: { register: tool => tools.set(tool.name, tool), schemas: () => [...tools.values()], guard() {}, restrict() {} },
        on() {}, effect() {},
      }, { groupConversation });
      assert.equal(tools.has('yuyu_reminder'), !groupConversation);
      assert.equal(tools.has('yuyu_group_relation'), groupConversation);
      assert.equal(tools.has('yuyu_growth_observe'), growthEnabled);
    }
  }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync, copyFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {IdentityService} from '../src/core/identity.js';
import {MemoryPolicy} from '../src/core/policy.js';
import {MemoryStore} from '../src/memory/store.js';
import {MemoryRetrieval} from '../src/memory/retrieval.js';
import {MemoryCoordinator} from '../src/memory/coordinator.js';
import {Ledger} from '../src/delivery/ledger.js';
import {createDesktopMemorySources} from '../src/adapters/coopanion/memory-sources.js';
import {createNativeContext} from '../src/adapters/coopanion/native-context.js';
import {createNarrativeRetrieval} from '../src/memory/narrative-retrieval.js';
import {DialogueArchive} from '../src/memory/dialogue.js';
import {collectRecentCrossChannel, collectTrustedGroupOwnerBridge, formatRecentCrossChannel, formatTrustedGroupOwnerBridge, keywordsFor} from '../src/memory/cross-channel.js';

const audit = {actorId: 'fixture-operator', reason: 'fixture approval'};
const ownerLink = {channel: 'wechat', accountId: 'bot', subjectId: 'owner', ...audit};
const petLink = {channel: 'coopanion', accountId: 'desktop', subjectId: 'desktop-user', ...audit};
const wechatEvent = (subject, eventId, text = '你好', {accountId = 'bot', chatId = subject, chatType = 'private'} = {}) =>
  ({accountId, generation: 'generation-a', chatId, chatType, senderId: subject, eventId: 'wxdb:' + eventId, text, sentAt: 1000});

function fixture(t) {
  const directory = mkdtempSync(path.join(tmpdir(), 'yuyu-policy-'));
  const memoryFile = path.join(directory, 'memory.sqlite');
  const journalFile = path.join(directory, 'revocations.sqlite');
  let store;
  const invalidations = [];
  function open() {
    store = new MemoryStore(memoryFile, journalFile, {now: () => 2000});
    const onInvalidate = change => invalidations.push(change);
    const identity = new IdentityService(store.journal, {onInvalidate});
    const policy = new MemoryPolicy({store, identity, crossTalk: {mode: 'private-sees-groups'}, onInvalidate});
    const retrieval = new MemoryRetrieval({store, now: () => 2000});
    identity.registerCoopanion({accountId: 'desktop', epoch: 'epoch-a', subjectId: 'desktop-user'});
    const desktop = identity.coopanion({accountId: 'desktop', epoch: 'epoch-a'});
    const owner = identity.wechat(wechatEvent('owner','a'));
    return {store, identity, policy, retrieval, desktop, owner};
  }
  t.after(() => {store?.close();rmSync(directory, {recursive: true, force: true});});
  return {...open(), directory, memoryFile, invalidations, reopen() {store.close();store = null;return open();}};
}

function remember(store, event) {
  const principal = {accountId: event.accountId, chatId: event.chatId, chatType: event.chatType, senderId: event.senderId};
  return store.bind(principal, {kind: 'admitted-message', eventId: event.eventId, text: event.text, sentAt: event.sentAt}).rememberExplicit();
}
const raw = (store, id) => store.db.prepare('SELECT * FROM facts WHERE id=?').get(id);
const desk = (policy, destination, id, text) => policy.desktopCommand({destination, event: {
  eventId: id, payload: {text}, occurredAt: '2026-11-13T00:00:00Z'
}});

test('格式纠错只撤销旧行，保留更正和重记；明确遗忘仍封禁等价内容', context => {
  const {store, policy, owner} = fixture(context);
  const old = remember(store, wechatEvent('owner','first','记住：我住在Ａ区  东侧'));
  const duplicate = remember(store, wechatEvent('owner','second','记住：我住在Ａ区 东侧'));
  const matches = policy.matchingFacts(owner, '我住在A区 东侧');
  assert.equal(matches.length, 2);
  const evidence = {kind:'admitted-message',eventId:'wxdb:fix',sentAt:1500,text:'更正：我住在Ａ区  东侧 => 我住在A区 东侧'};
  const next = store.correctFromEvidence(matches[0], evidence, owner, matches.slice(1));
  for (const fact of [old,duplicate]) assert.equal(policy.isActive(raw(store,fact.id)),false);
  assert.equal(policy.isActive(raw(store,next.id)),true);
  const retry = remember(store, wechatEvent('owner','retry','记住：我住在A区 东侧'));
  assert.equal(policy.isActive(raw(store,retry.id)),true);
  store.adminRevoke(next.id);
  assert.equal(policy.isActive(raw(store,retry.id)),false);
  assert.throws(()=>remember(store,wechatEvent('owner','later','记住：我住在Ａ区  东侧')),/内容已撤销/);
});

test('桌宠仅召回可复核的微信共享来源，缺失或暂不可用时仍召回桌宠事实', async t => {
  const {store, identity, policy, retrieval, desktop, owner, directory} = fixture(t);
  identity.bindOwner(ownerLink);
  identity.bindOwner(petLink);
  const recorded = { ...wechatEvent('owner', 'recorded', '记住：蓝鲸会长途迁徙'),
    version: 1, kind: 'text', sourceCursor: JSON.stringify({ shard: 'fixture-shard', localId: 1 }) };
  const missing = wechatEvent('owner', 'missing', '记住：蓝鲸模型来自旧记录');
  const foreign = { ...recorded, ...wechatEvent('owner', 'old-generation', '记住：蓝鲸模型来自旧代次'), generation: 'generation-old' };
  for (const input of [recorded, missing, foreign]) policy.shareOwnerFact(owner, remember(store, input).id);
  desk(policy, desktop, 'local', '记住：我喜欢蓝鲸');
  const ledgerFile = path.join(directory, 'host.sqlite');
  const ledger = new Ledger(ledgerFile);
  try { ledger.receive([recorded, foreign]); } finally { ledger.close(); }
  let status = 'valid';
  let checks = 0;
  const memorySources = createDesktopMemorySources({
    core: {store, identity, policy, retrieval}, ledgerFile,
    getConfig: () => ({ accountId: 'bot', generation: 'generation-a', paused: true }),
    verify: async proofs => {
      checks += 1;
      assert.deepEqual(proofs.map(proof => proof.sourceEventId), [recorded.eventId]);
      assert.match(proofs[0].textHash, /^[0-9a-f]{64}$/u);
      assert.equal('text' in proofs[0], false);
      return { status, sourceEventId: recorded.eventId };
    },
  });
  const signal = new AbortController().signal;
  const prepare = async () => memorySources.prepare(
    await retrieval.recall({ destination: desktop, sessionId: 'fixture-desktop', query: '蓝鲸' }), desktop, signal);
  const prepared = await prepare();
  assert.match(prepared.text, /长途迁徙/u);
  assert.match(prepared.text, /我喜欢蓝鲸/u);
  assert.doesNotMatch(prepared.text, /旧记录|旧代次/u);
  assert.equal(prepared.sourceFacts.length, 1);
  const desktopIdentity = {accountId: 'desktop', epoch: 'epoch-a'};
  assert.equal(await memorySources.check(prepared.sourceFacts, desktopIdentity, signal), true);

  status = 'unavailable';
  const unavailable = await prepare();
  assert.match(unavailable.text, /我喜欢蓝鲸/u);
  assert.doesNotMatch(unavailable.text, /长途迁徙/u);
  assert.deepEqual(unavailable.sourceFacts, []);
  assert.equal(policy.sourceIsRevoked(recorded.eventId), false);
  status = 'changed';
  assert.equal(await memorySources.check(prepared.sourceFacts, desktopIdentity, signal), false);
  assert.equal(policy.sourceIsRevoked(recorded.eventId), true);
  assert.equal((await retrieval.recall({ destination: owner, sessionId: 'fixture-wechat', query: '长途迁徙' })).items.length, 0);
  assert.equal(checks, 4);
});

test('跨端共享由受众与稳定绑定共同决定，伪造或旧代次没有授权', t => {
  const {store, identity, policy, desktop, owner} = fixture(t);
  const fact = remember(store, wechatEvent('owner','one','记住：喜欢蓝鲸'));
  const row = raw(store,fact.id);
  assert.equal(policy.authorizeMemoryRead(owner,row), true);
  assert.equal(policy.authorizeMemoryRead(desktop,row), false);
  assert.throws(() => policy.setAudience(fact.id,{kind:'owner-private'},audit), /绑定/);
  identity.bindOwner(ownerLink);
  policy.setAudience(fact.id,{kind:'owner-private'},audit);
  assert.equal(policy.authorizeMemoryRead(desktop,row), false);
  identity.bindOwner(petLink);
  assert.equal(policy.authorizeMemoryRead(desktop,row), true);
  assert.equal(policy.authorizeMemoryRead({...desktop},row), false);
  const sameName = identity.wechat({...wechatEvent('other','other'),senderName:'owner',isMaster:true});
  const group = identity.wechat(wechatEvent('owner','group','你好',{chatId:'group-a',chatType:'group'}));
  const otherAccount = identity.wechat(wechatEvent('owner','another','你好',{accountId:'other-bot'}));
  assert.equal(policy.authorizeMemoryRead(sameName,row), false);
  assert.equal(policy.authorizeMemoryRead(group,row), false);
  assert.equal(policy.authorizeMemoryRead(otherAccount,row), false);
  identity.unlinkOwner(petLink);
  assert.equal(policy.authorizeMemoryRead(desktop,row), false);
  identity.registerCoopanion({accountId:'desktop',epoch:'epoch-b',subjectId:'desktop-user'});
  assert.equal(identity.principal(desktop),null);
  assert.throws(() => identity.coopanion({accountId:'desktop',epoch:'epoch-a'}), /代次/);
});

test('主人看群维持为显式单向规则，未核验及私密资料不能借跨会话复用', t => {
  const {store, identity, policy, desktop, owner} = fixture(t);
  identity.ensureWechatOwner(ownerLink);
  identity.bindOwner(petLink);
  const fromGroup = wechatEvent('friend','group','记住：喜欢蓝鲸',{chatId:'group-a',chatType:'group'});
  const originalGroup = identity.wechat(fromGroup);
  const otherGroup = identity.wechat({...fromGroup,chatId:'group-b'});
  const fact = remember(store,fromGroup);
  const row = raw(store,fact.id);
  assert.equal(policy.authorizeMemoryRead(originalGroup,row),true);
  assert.equal(policy.authorizeMemoryRead(owner,row),true);
  assert.equal(policy.authorizeMemoryRead(desktop,row),false);
  assert.equal(policy.authorizeMemoryRead(otherGroup,row),false);
  policy.setAudience(fact.id,{kind:'conversation'},audit);
  assert.equal(policy.authorizeMemoryRead(owner,row),false);
  const recent = {...fromGroup,eventId:'wxdb:recent',text:'群里聊过蓝鲸'};
  assert.equal(policy.authorizeSource(owner,recent),true);
  const defaults = new MemoryPolicy({store, identity, crossTalk:{}, memorySharing:{ownerUnified:false}});
  assert.equal(defaults.authorizeSource(owner,recent),true);
  const scopes = defaults.describeMemorySharingScopes({accountId:'bot', peers:[{chatId:'owner',chatType:'private',isMaster:true}]});
  assert.match(scopes.items.find(item=>item.kind==='owner-private').longTerm,/跨会话群事实/);
  for (const text of ['保\u200b 密信息','Bearer abcdefgh1234','sk-fixturevalue']) {
    assert.equal(policy.authorizeSource(owner,{...recent,text}),false);
  }
  assert.equal(policy.authorizeSource(owner,{...recent,eventId:fromGroup.eventId}),false);
  assert.equal(policy.authorizeSource(owner,{...fromGroup,text:'保密：蓝鲸'}),false);
  assert.equal(policy.authorizeSource(owner,fromGroup),false);
  assert.equal(policy.authorizeSource(desktop,recent),false);
  const secret = remember(store,{...fromGroup,eventId:'wxdb:secret',text:'记住：仅本会话的内容'});
  assert.throws(() => policy.setAudience(secret.id,{kind:'public'},audit),/来源可核验/);
  const legacy = remember(store,{...fromGroup,eventId:'operator:old',text:'记住：旧条目'});
  assert.equal(policy.authorizeMemoryRead(owner,raw(store,legacy.id)),false);
  identity.unlinkOwner(ownerLink);
  identity.ensureWechatOwner(ownerLink);
  assert.notEqual(identity.principal(owner),'person:owner');
  assert.equal(policy.authorizeSource(owner,recent),false);
});

test('桌宠更正微信事实后两端读取同一新事实；旧主库配最新撤销日志时旧事实不会复活', async t => {
  const {store, identity, policy, desktop, owner, retrieval, invalidations, directory, memoryFile, reopen} = fixture(t);
  identity.bindOwner(ownerLink);
  identity.bindOwner(petLink);
  const fact = remember(store,wechatEvent('owner','fact','记住：喜欢蓝鲸'));
  policy.shareOwnerFact(owner,fact.id);
  const baseline = path.join(directory,'baseline.sqlite');
  await store.backup(baseline);
  const query = (side,id,phrase) => retrieval.recall({destination:side,sessionId:id,query:phrase});
  assert.equal((await query(desktop,'desktop','喜欢蓝鲸')).items[0].id,fact.id);
  const before=policy.revision;
  assert.deepEqual(desk(policy,desktop,'correction','更正：喜欢蓝鲸 => 喜欢海豚'), {text:'已更正这条记忆。'});
  assert.notEqual(policy.revision,before);
  assert.equal((await query(desktop,'desktop','喜欢海豚')).items[0].text,'喜欢海豚');
  const corrected = (await query(owner,'wechat','喜欢海豚')).items[0];
  assert.equal(corrected.text,'喜欢海豚');
  assert.equal(corrected.replaces,fact.id);
  assert.equal((await query(owner,'wechat','蓝鲸')).items.length,0);
  assert.deepEqual(desk(policy,desktop,'forget','忘记：喜欢海豚'),{text:'这条记忆已停止使用。'});
  assert.equal((await query(owner,'wechat','海豚')).items.length,0);
  assert.ok(invalidations.some(({reason}) => reason==='corrected'));
  assert.ok(invalidations.some(({reason}) => reason==='forgotten'));
  store.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  copyFileSync(baseline,memoryFile);
  const restored = reopen();
  assert.equal(restored.policy.authorizeMemoryRead(restored.desktop,raw(restored.store,fact.id)),false);
  assert.equal(restored.policy.authorizeMemoryRead(restored.owner,raw(restored.store,fact.id)),false);
});

test('编码期间解绑立即重选可见候选，人物及成长不能借关联引用读取私聊来源', async t => {
  const {store, identity, policy, desktop, owner} = fixture(t);
  identity.bindOwner(ownerLink);
  identity.bindOwner(petLink);
  const fact = remember(store,wechatEvent('owner','indexed','记住：偏好蓝鲸'));
  policy.shareOwnerFact(owner,fact.id);
  store.markIndexed({memoryId:fact.id,recordRevision:1,contentHash:fact.contentHash,space:'fixture',dimension:2,vector:[1,0]});
  const retrieval = new MemoryRetrieval({store,embedding:{async embed(){
    identity.unlinkOwner(petLink);
    return {vectors:[[1,0]],modelSpace:'fixture'};
  }}});
  assert.deepEqual((await retrieval.recall({sessionId:'desktop',query:'偏好蓝鲸',destination:desktop})).items,[]);
  const group = identity.wechat(wechatEvent('owner','group','你好',{chatId:'group-a',chatType:'group'}));
  assert.equal(policy.authorizeGrowth(group,{scope:group.scope,event_id:'wxdb:growth'},[{event_id:'wxdb:indexed',memory_id:fact.id}]),false);
});

test('可信微信记忆命令可更正或遗忘桌宠显式共享的事实', async t => {
  const {directory, store, identity, policy, retrieval, desktop, owner} = fixture(t);
  identity.bindOwner(ownerLink);
  identity.bindOwner(petLink);
  assert.equal(desk(policy,desktop,'remember','记住并共享：喜欢蜻蜓').text,'已记住，已允许主人跨端使用。');
  const ledger = new Ledger(path.join(directory,'host.sqlite'));
  try {
    ledger.db.prepare('INSERT INTO conversation_bindings VALUES (?,?,?,?,?,?,?)')
      .run('binding','bot','generation-a','private','owner','workspace','original-session');
    let count = 0;
    const coordinator = new MemoryCoordinator({store,ledger,workspace:{id:'workspace'},accountId:'bot',generation:'generation-a',
      signal:new AbortController().signal,sessions:{async createInWorkspace(){return 'synthetic-session-'+(++count);}}});
    const processCommand = async (id,text) => {
      const event = {...wechatEvent('owner',id,text), version:1, sourceCursor:id, kind:'text'};
      ledger.receive([event]);
      return coordinator.prepare(event,'binding',coordinator.binding('binding'));
    };
    assert.equal((await processCommand('correct','更正：喜欢蜻蜓 => 喜欢蝴蝶')).memoryResult,'corrected');
    assert.equal((await retrieval.recall({destination:desktop,sessionId:'desktop',query:'蝴蝶'})).items[0].text,'喜欢蝴蝶');
    assert.equal((await retrieval.recall({destination:owner,sessionId:'wechat',query:'蝴蝶'})).items[0].text,'喜欢蝴蝶');
    assert.equal((await processCommand('forget','忘记：喜欢蝴蝶')).memoryResult,'forgotten');
    assert.equal((await retrieval.recall({destination:desktop,sessionId:'desktop',query:'蝴蝶'})).items.length,0);
    assert.equal((await retrieval.recall({destination:owner,sessionId:'wechat',query:'蝴蝶'})).items.length,0);
  } finally {ledger.close();}
});

test('Bug 3 (3.2.4): 桌宠原生命令遇锁库或中途中断可安全重试，内容冲突仍报 409', t => {
  const f = fixture(t);
  f.identity.bindOwner(ownerLink);
  f.identity.bindOwner(petLink);
  const deskIdentity = {
    channel: 'coopanion', accountId: 'desktop', epoch: 'epoch-a', conversationId: 'desktop-private',
    principalId: f.identity.principal(f.desktop),
  };
  const makeNative = () => createNativeContext({
    core: { store: f.store, identity: f.identity, policy: f.policy },
    memorySources: createDesktopMemorySources({ core: { store: f.store, identity: f.identity, policy: f.policy }, ledgerFile: null, transportFile: null }),
    snapshot: () => ({ policyRevision: f.policy.revision }),
    currentIdentity: () => deskIdentity,
    accepting: () => true,
  });
  const makeEvent = (eventId, text) => ({
    protocolVersion: 1, eventId, channel: 'coopanion', epoch: 'epoch-a', conversationId: 'desktop-private',
    type: 'user.text', occurredAt: new Date(2000).toISOString(), payload: { text },
  });

  // 1) memory.sqlite 被独占锁导致 desktopCommand 落盘前失败 -> 释放空 claim，解锁后同一 eventId 可成功重跑且仅存 1 条。
  const native = makeNative();
  const lockDb = new DatabaseSync(f.memoryFile);
  lockDb.exec('BEGIN IMMEDIATE');
  try {
    assert.throws(() => native.command(makeEvent('cmd-lock-1', '记住：桌宠喜欢热可可'), deskIdentity, new AbortController().signal));
  } finally {
    lockDb.exec('ROLLBACK');
    lockDb.close();
  }
  const retried = native.command(makeEvent('cmd-lock-1', '记住：桌宠喜欢热可可'), deskIdentity, new AbortController().signal);
  assert.deepEqual(retried, { handled: true, text: '已记住。' });
  assert.deepEqual(native.command(makeEvent('cmd-lock-1', '记住：桌宠喜欢热可可'), deskIdentity, new AbortController().signal), retried);
  assert.equal(f.store.db.prepare("SELECT count(*) n FROM facts WHERE text LIKE '%桌宠喜欢热可可%'").get().n, 1);

  // 2) 同 eventId 改换文本内容，必须继续拒绝 409 core.memory-command-conflict。
  assert.throws(
    () => native.command(makeEvent('cmd-lock-1', '记住：改成冰美式'), deskIdentity, new AbortController().signal),
    err => err?.status === 409 && err?.code === 'core.memory-command-conflict',
  );

  // 3) 若 rememberExplicit 已写入 memory.sqlite，而 shareOwnerFact/写回 journal 前进程中断（result IS NULL），重启后同 eventId 补齐共享与回执且不重复插库。
  const shareEvent = makeEvent('cmd-half-2', '记住并共享：喜欢银杏叶');
  const evidenceEventId = 'coopanion:' + JSON.stringify([deskIdentity.accountId, deskIdentity.epoch, shareEvent.eventId]);
  f.store.bind({ accountId: 'desktop', chatType: 'desktop', chatId: 'desktop-private', senderId: 'desktop-user', destination: f.desktop },
    { kind: 'admitted-message', eventId: evidenceEventId, text: shareEvent.payload.text, sentAt: 2000 }).rememberExplicit();
  const scopeStr = JSON.stringify([deskIdentity.accountId, deskIdentity.epoch]);
  const existingClaim = f.identity.db.prepare('SELECT scope,event_id,digest FROM core_native_commands WHERE event_id=?').get('cmd-lock-1');
  assert.ok(existingClaim);
  // 用真实 digest 重建一次 cmd-half-2 的半成品占位（result=NULL），模拟写入 journal 结果前中断。
  f.identity.db.exec('DELETE FROM core_native_commands WHERE event_id=\'cmd-half-2\'');
  f.identity.db.prepare('INSERT INTO core_native_commands(scope,event_id,digest,result) VALUES (?,?,?,NULL)')
    .run(scopeStr, 'cmd-half-2', native.command(makeEvent('cmd-probe', shareEvent.payload.text), deskIdentity, new AbortController().signal) &&
      f.identity.db.prepare('SELECT digest FROM core_native_commands WHERE event_id=?').get('cmd-probe').digest);
  // 注意：cmd-probe 测试前会写一次事实，我们专门用独立 eventId 测半成品恢复（不含多余干扰）。
  f.store.db.prepare('DELETE FROM facts WHERE event_id=?').run('coopanion:' + JSON.stringify([deskIdentity.accountId, deskIdentity.epoch, 'cmd-probe']));
  const restarted = makeNative();
  const recovered = restarted.command(shareEvent, deskIdentity, new AbortController().signal);
  assert.deepEqual(recovered, { handled: true, text: '已记住，已允许主人跨端使用。' });
  assert.equal(f.store.db.prepare('SELECT count(*) n FROM facts WHERE event_id=?').get(evidenceEventId).n, 1);
  assert.equal(f.identity.db.prepare('SELECT result FROM core_native_commands WHERE event_id=?').get('cmd-half-2')?.result, '已记住，已允许主人跨端使用。');
});

test('Option C (3.2.5): 主人域统一记忆与信任群全通互通，敏感/口令/未授权私聊始终硬拦截且桥接可随撤回失效', async t => {
  const {directory, store, identity, retrieval} = fixture(t);
  let nowMs = 10_000_000;
  store.now = () => nowMs;
  retrieval.now = () => nowMs;
  const sharingBox = {
    ownerUnified: true,
    ownerRecentBridge: true,
    ownerRecentHours: 4,
    ownerRecentItems: 4,
    trustedChats: ['trusted@chatroom', 'wxid_buddy'],
  };
  const policy = new MemoryPolicy({ store, identity, crossTalk: { mode: 'off' }, memorySharing: () => sharingBox });
  const rev = retrieval.config;
  assert.ok(rev);
  identity.bindOwner(ownerLink);
  identity.bindOwner(petLink);
  const desktop = identity.coopanion({ accountId: 'desktop', epoch: 'epoch-a' });
  const owner = identity.wechat(wechatEvent('owner', 'ev-o0'));
  const buddy = identity.wechat(wechatEvent('wxid_buddy', 'ev-b0'));
  const stranger = identity.wechat(wechatEvent('wxid_stranger', 'ev-s0'));
  const trustedGroup = identity.wechat(wechatEvent('wxid_gmember', 'ev-tg0', '嗨', { chatId: 'trusted@chatroom', chatType: 'group' }));
  const normalGroup = identity.wechat(wechatEvent('wxid_gmember', 'ev-ng0', '嗨', { chatId: 'normal@chatroom', chatType: 'group' }));

  const ownerFact = remember(store, wechatEvent('owner', 'ev-o1', '记住：准备出门去吃火锅'));
  const deskFact = store.bind({ accountId: 'desktop', chatType: 'desktop', chatId: 'desktop-private', senderId: 'desktop-user', destination: desktop },
    { kind: 'admitted-message', eventId: 'coopanion:' + JSON.stringify(['desktop', 'epoch-a', 'd1']), text: '记住：桌宠刚刚写完周报', sentAt: nowMs - 120_000 }).rememberExplicit();
  const groupFact = remember(store, wechatEvent('wxid_gmember', 'ev-g1', '记住：周六下午打羽毛球', { chatId: 'trusted@chatroom', chatType: 'group' }));
  const buddyFact = remember(store, wechatEvent('wxid_buddy', 'ev-b1', '记住：朋友小李买了新键盘'));
  const strangerFact = remember(store, wechatEvent('wxid_stranger', 'ev-s1', '记住：陌生人自己的私事'));
  const secretOwnerFact = remember(store, wechatEvent('owner', 'ev-o-sec', '记住：保密，我密码是 654321'));
  const lockedOwnerFact = remember(store, wechatEvent('owner', 'ev-o-lock', '记住：仅单独记住这一条'));
  policy.setAudience(lockedOwnerFact.id, { kind: 'conversation' }, audit);

  // 未标共享的主人私聊事实与桌宠双向互通，群事实汇入桌宠与主人私聊
  assert.equal(policy.authorizeMemoryRead(desktop, raw(store, ownerFact.id)), true);
  assert.equal(policy.authorizeMemoryRead(desktop, raw(store, groupFact.id)), true);
  assert.equal(policy.authorizeMemoryRead(desktop, raw(store, buddyFact.id)), true);
  assert.equal(policy.authorizeMemoryRead(owner, raw(store, deskFact.id)), true);
  assert.equal(policy.authorizeMemoryRead(trustedGroup, raw(store, deskFact.id)), true);
  assert.equal(policy.authorizeMemoryRead(trustedGroup, raw(store, ownerFact.id)), true);
  assert.equal(policy.authorizeMemoryRead(buddy, raw(store, deskFact.id)), true);
  // 普通群与未授权私聊拿不到主人/桌宠记忆；陌生人私聊也不会漏进主人域或信任群
  assert.equal(policy.authorizeMemoryRead(normalGroup, raw(store, deskFact.id)), false);
  assert.equal(policy.authorizeMemoryRead(normalGroup, raw(store, ownerFact.id)), false);
  assert.equal(policy.authorizeMemoryRead(stranger, raw(store, deskFact.id)), false);
  assert.equal(policy.authorizeMemoryRead(owner, raw(store, strangerFact.id)), false);
  assert.equal(policy.authorizeMemoryRead(desktop, raw(store, strangerFact.id)), false);
  assert.equal(policy.authorizeMemoryRead(trustedGroup, raw(store, strangerFact.id)), false);
  // 显式锁定与保密/密码仅保留在原会话
  assert.equal(policy.authorizeMemoryRead(owner, raw(store, secretOwnerFact.id)), true);
  assert.equal(policy.authorizeMemoryRead(desktop, raw(store, secretOwnerFact.id)), false);
  assert.equal(policy.authorizeMemoryRead(trustedGroup, raw(store, secretOwnerFact.id)), false);
  assert.equal(policy.authorizeMemoryRead(desktop, raw(store, lockedOwnerFact.id)), false);
  assert.equal(policy.authorizeMemoryRead(trustedGroup, raw(store, lockedOwnerFact.id)), false);

  // 跨端近期动态桥接：哪怕问句零共字（「好困啊」），也能带出另一端最近刚聊过的内容，且走桌宠来源核验与撤回
  const recEvent = { ...wechatEvent('owner', 'ev-o1', '记住：准备出门去吃火锅'), version: 1, kind: 'text',
    sourceCursor: JSON.stringify({ shard: 's0', localId: 1 }) };
  const ledgerFile = path.join(directory, 'host.sqlite');
  const ledger = new Ledger(ledgerFile);
  try { ledger.receive([recEvent]); } finally { ledger.close(); }
  let verifyStatus = 'valid';
  const memorySources = createDesktopMemorySources({
    core: { store, identity, policy, retrieval },
    ledgerFile,
    getConfig: () => ({ accountId: 'bot', generation: 'generation-a', paused: true }),
    verify: async () => ({ status: verifyStatus, sourceEventId: recEvent.eventId }),
  });
  const native = createNativeContext({
    core: { store, identity, policy, retrieval },
    memorySources,
    snapshot: () => ({ characterId: 'yuyu', scene: 'desktop-private', personaRevision: 'p1', styleRevision: 's1', policyRevision: policy.revision,
      degraded: false, context: { persona: { text: '人设正文' } } }),
    currentIdentity: () => ({ channel: 'coopanion', accountId: 'desktop', epoch: 'epoch-a', conversationId: 'desktop-private',
      principalId: identity.principal(desktop), capabilities: ['context:read', 'persona:read'] }),
    accepting: () => true,
    now: () => nowMs,
  });
  const deskCtx = await native.prepare({ query: '好困啊' }, { channel: 'coopanion', accountId: 'desktop', epoch: 'epoch-a', conversationId: 'desktop-private',
    principalId: identity.principal(desktop) }, new AbortController().signal);
  assert.equal(deskCtx.hasMemory, true);
  assert.match(deskCtx.memoryText, /【刚才在别处聊过】/u);
  assert.match(deskCtx.memoryText, /准备出门去吃火锅/u);
  assert.doesNotMatch(deskCtx.memoryText, /654321|陌生人/u);

  const wechatBridge = retrieval.recentCrossChannel(owner);
  assert.match(wechatBridge.text, /桌宠刚刚写完周报/u);

  verifyStatus = 'changed';
  const prepareDesk = () => native.prepare({ query: '好困啊' }, { channel: 'coopanion', accountId: 'desktop', epoch: 'epoch-a', conversationId: 'desktop-private',
    principalId: identity.principal(desktop) }, new AbortController().signal);
  await assert.rejects(prepareDesk, err => err?.code === 'core.context-stale');
  const revokedCtx = await prepareDesk();
  assert.doesNotMatch(revokedCtx.memoryText, /准备出门去吃火锅/u);

  // 4) SurfCore 叙事对话流（yuyu-dialogue）：主人域下桌宠 <-> 微信私聊 <-> 群对话跨端召回与最近桥接均按 Option C 通畅且受密码/撤回硬拦。
  const nowIso = new Date(nowMs - 60_000).toISOString();
  const wxDialogId = 'wxdb:wx-dialog-1';
  const wxSecretId = 'wxdb:wx-dialog-secret';
  const records = [
    {
      id: 'yuyu-dialogue:wx1', source: 'yuyu-dialogue', platform: 'wechat', isSelf: false,
      text: '刚买了个橘子汽水超好喝', createdAt: nowIso, importance: 36, matchScore: 0.9,
      narrative: { accountId: 'bot', epoch: 'generation-a', chatId: 'owner', chatType: 'private', subject: 'owner',
        eventId: wxDialogId, originId: '', digest: 'dg1' },
    },
    {
      id: 'yuyu-dialogue:wxsec', source: 'yuyu-dialogue', platform: 'wechat', isSelf: false,
      text: '我的银行密码是：778899', createdAt: nowIso, importance: 36, matchScore: 0.9,
      narrative: { accountId: 'bot', epoch: 'generation-a', chatId: 'owner', chatType: 'private', subject: 'owner',
        eventId: wxSecretId, originId: '', digest: 'dg2' },
    },
    {
      id: 'yuyu-dialogue:pet1', source: 'yuyu-dialogue', platform: 'pet', isSelf: false,
      text: '今天桌面壁纸换成了蓝鲸星空', createdAt: nowIso, importance: 36, matchScore: 0.9,
      narrative: { accountId: 'desktop', epoch: 'epoch-a', chatId: 'desktop-private', chatType: 'desktop', subject: 'desktop-user',
        eventId: 'coopanion:' + JSON.stringify(['desktop', 'epoch-a', 'pd1']), originId: '', digest: 'dg3' },
    },
  ];
  const fakeNative = {
    batch: fn => fn(),
    addFact: () => {},
    flush: () => {},
    get: id => records.find(r => r.id === id) ?? null,
    daily: ({ query = '', accepts, limit = 10 }) => records.filter(r => accepts(r) && (!query || r.text.includes(query))).slice(0, limit),
    search: ({ query = '', accepts, limit = 10 }) => records.filter(r => accepts(r) && (!query || r.text.includes(query))).slice(0, limit),
  };
  const surfRetrieval = createNarrativeRetrieval({ native: fakeNative, store, policy, render: retrieval.render.bind(retrieval), now: () => nowMs });
  const deskRecall = await surfRetrieval.recall({ destination: desktop, query: '橘子汽水' });
  assert.equal(deskRecall.items.some(i => i.text.includes('橘子汽水')), true);
  assert.equal((await surfRetrieval.recall({ destination: desktop, query: '778899' })).items.length, 0);
  const wxOwnerRecall = await surfRetrieval.recall({ destination: owner, query: '蓝鲸星空' });
  assert.equal(wxOwnerRecall.items.some(i => i.text.includes('蓝鲸星空')), true);
  const trustedGroupRecall = await surfRetrieval.recall({ destination: trustedGroup, query: '蓝鲸星空' });
  assert.equal(trustedGroupRecall.items.some(i => i.text.includes('蓝鲸星空')), true);
  const normalGroupRecall = await surfRetrieval.recall({ destination: normalGroup, query: '蓝鲸星空' });
  assert.equal(normalGroupRecall.items.length, 0);
  const surfBridgeForWx = surfRetrieval.recentCrossChannel(owner);
  assert.match(surfBridgeForWx.text, /蓝鲸星空/u);
  assert.doesNotMatch(surfBridgeForWx.text, /778899/u);
});

test('Bug 1, 8, 9 (3.2.6): 近期桥接遵循 SurfCore 脱敏正文、SQL 排除本窗避免 60 条挤出、紧预算保最新', async t => {
  const { store, identity, desktop, owner } = fixture(t);
  let nowMs = 20_000_000;
  store.now = () => nowMs;
  const sharing = { ownerUnified: true, ownerRecentBridge: true, ownerRecentHours: 6, ownerRecentItems: 4, trustedChats: [] };
  const policy = new MemoryPolicy({ store, identity, crossTalk: { mode: 'off' }, memorySharing: () => sharing });
  identity.bindOwner(ownerLink);
  identity.bindOwner(petLink);

  const deskOk = store.bind(
    { accountId: 'desktop', chatType: 'desktop', chatId: 'desktop-private', senderId: 'desktop-user', destination: desktop },
    { kind: 'admitted-message', eventId: 'coopanion:' + JSON.stringify(['desktop', 'epoch-a', 'd-redact']),
      text: '记住：刚点开 https://shop.example/order 并留了 13800138000', sentAt: nowMs - 300_000 },
  ).rememberExplicit();
  const deskDropped = store.bind(
    { accountId: 'desktop', chatType: 'desktop', chatId: 'desktop-private', senderId: 'desktop-user', destination: desktop },
    { kind: 'admitted-message', eventId: 'coopanion:' + JSON.stringify(['desktop', 'epoch-a', 'd-missing']),
      text: '记住：这条没有同步到叙事归档', sentAt: nowMs - 250_000 },
  ).rememberExplicit();

  // 制造 65 条比桌宠事实更新的当前窗口（owner 微信私聊）事实，旧 LIMIT 60 会把桌宠事实完全挤出
  for (let i = 0; i < 65; i++) {
    store.bind(
      { accountId: 'bot', chatType: 'private', chatId: 'owner', senderId: 'owner' },
      { kind: 'admitted-message', eventId: `wxdb:flood-${i}`, text: `记住：本窗琐事第${i}件`, sentAt: nowMs - 10_000 + i },
    ).rememberExplicit();
  }

  const rawRow = raw(store, deskOk.id);
  const fakeNative = {
    get: id => id === 'yuyu-fact:' + deskOk.id ? {
      id, source: 'yuyu-fact', platform: 'pet', isSelf: false,
      text: '刚点开 （链接已省略） 并留了 [手机号已隐藏]',
      createdAt: new Date(nowMs - 300_000).toISOString(),
      narrative: { accountId: 'desktop', chatId: 'desktop-private', chatType: 'desktop', subject: 'desktop-user',
        eventId: rawRow.event_id, digest: rawRow.content_hash },
    } : null,
    daily: () => [],
  };

  // Bug 1 + Bug 8 (SurfCore facts path)
  const surfBridge = collectRecentCrossChannel({ store, policy, native: fakeNative, destination: owner, now: () => nowMs });
  assert.match(surfBridge.text, /（链接已省略）/u);
  assert.match(surfBridge.text, /\[手机号已隐藏\]/u);
  assert.doesNotMatch(surfBridge.text, /shop\.example|13800138000|没有同步到叙事归档/u);
  assert.ok(deskDropped.id);

  // Bug 8 (legacy dialogue_messages path): 同样放 65 条更新的当前窗口对话消息
  const dialogue = new DialogueArchive({ store, policy });
  dialogue.record({
    channel: 'coopanion', accountId: 'desktop', epoch: 'epoch-a', conversationId: 'desktop-private',
    eventId: 'coopanion:' + JSON.stringify(['desktop', 'epoch-a', 'd-dl-ok']),
    speakerId: 'desktop-user', role: 'user', occurredAt: nowMs - 400_000, text: '桌宠刚才泡了乌龙茶', chatType: 'desktop',
  });
  for (let i = 0; i < 65; i++) {
    dialogue.record({
      channel: 'wechat', accountId: 'bot', epoch: 'generation-a', conversationId: 'owner',
      eventId: `wxdb:dl-flood-${i}`, speakerId: 'owner', role: 'user',
      occurredAt: nowMs - 20_000 + i, text: `私聊刷屏${i}`, chatType: 'private',
    });
  }
  const legacyBridge = collectRecentCrossChannel({ store, policy, destination: owner, now: () => nowMs });
  assert.match(legacyBridge.text, /乌龙茶/u);
  assert.match(legacyBridge.text, /13800138000|刚点开/u);

  // Bug 9: 紧预算必须优先保住最新条目，且输出保持时间正序（旧 -> 新）
  const items = Array.from({ length: 8 }, (_, idx) => {
    const n = idx + 1;
    return {
      platform: 'coopanion',
      chatType: 'desktop',
      chatId: 'desktop-private',
      occurredAt: nowMs + n * 60_000,
      text: `第${n}条动态：` + '测'.repeat(55),
    };
  });
  const compact = formatRecentCrossChannel(items, { maxChars: 240 });
  assert.ok(compact.length <= 240);
  assert.match(compact, /第8条动态/u);
  assert.doesNotMatch(compact, /第1条动态/u);
  if (compact.includes('第7条动态')) {
    assert.ok(compact.indexOf('第7条动态') < compact.indexOf('第8条动态'));
  }
});

test('Bug 4 (3.2.6): 跨端读取对话回复必须校验原消息，秘密/记忆命令/缺失原消息一律硬拦截', async t => {
  const { store, identity, retrieval, desktop, owner } = fixture(t);
  let nowMs = 30_000_000;
  store.now = () => nowMs;
  retrieval.now = () => nowMs;
  const sharing = { ownerUnified: true, ownerRecentBridge: true, ownerRecentHours: 4, ownerRecentItems: 4, trustedChats: ['trusted@chatroom'] };
  const policy = new MemoryPolicy({ store, identity, crossTalk: { mode: 'off' }, memorySharing: () => sharing });
  identity.bindOwner(ownerLink);
  identity.bindOwner(petLink);
  const trustedGroup = identity.wechat(wechatEvent('u1', 'tg-probe', '嗨', { chatId: 'trusted@chatroom', chatType: 'group' }));

  const nowIso = new Date(nowMs - 30_000).toISOString();
  const records = [
    {
      id: 'yuyu-dialogue:u-sec', source: 'yuyu-dialogue', platform: 'wechat', isSelf: false,
      text: '保密，别告诉别人我大门密码是 alpha', createdAt: nowIso, importance: 36, matchScore: 0.9,
      narrative: { accountId: 'bot', epoch: 'generation-a', chatId: 'owner', chatType: 'private', subject: 'owner',
        eventId: 'wxdb:u-sec', originId: '', digest: 's1' },
    },
    {
      id: 'yuyu-dialogue:a-sec', source: 'yuyu-dialogue', platform: 'wechat', isSelf: true,
      text: '放心好啦，我绝对替你守口如瓶', createdAt: nowIso, importance: 28, matchScore: 0.9,
      narrative: { accountId: 'bot', epoch: 'generation-a', chatId: 'owner', chatType: 'private', subject: 'bot',
        eventId: 'wxdb:a-sec', originId: 'wxdb:u-sec', digest: 's2' },
    },
    {
      id: 'yuyu-dialogue:a-orphan', source: 'yuyu-dialogue', platform: 'wechat', isSelf: true,
      text: '这个缺失原话测试回复绝不能外传', createdAt: nowIso, importance: 28, matchScore: 0.9,
      narrative: { accountId: 'bot', epoch: 'generation-a', chatId: 'owner', chatType: 'private', subject: 'bot',
        eventId: 'wxdb:a-orphan', originId: 'wxdb:missing-origin', digest: 's3' },
    },
    {
      id: 'yuyu-dialogue:u-ok', source: 'yuyu-dialogue', platform: 'wechat', isSelf: false,
      text: '晚上楼下遇见一只摇尾巴的金毛', createdAt: nowIso, importance: 36, matchScore: 0.9,
      narrative: { accountId: 'bot', epoch: 'generation-a', chatId: 'owner', chatType: 'private', subject: 'owner',
        eventId: 'wxdb:u-ok', originId: '', digest: 'o1' },
    },
    {
      id: 'yuyu-dialogue:a-ok', source: 'yuyu-dialogue', platform: 'wechat', isSelf: true,
      text: '毛茸茸的金毛好可爱呀', createdAt: nowIso, importance: 28, matchScore: 0.9,
      narrative: { accountId: 'bot', epoch: 'generation-a', chatId: 'owner', chatType: 'private', subject: 'bot',
        eventId: 'wxdb:a-ok', originId: 'wxdb:u-ok', digest: 'o2' },
    },
  ];
  const fakeNative = {
    batch: fn => fn(),
    addFact: () => {},
    flush: () => {},
    get: id => records.find(r => r.id === id) ?? null,
    dialogue: ({ eventId }) => records.find(r => r.narrative.eventId === eventId) ?? null,
    daily: ({ query = '', accepts, limit = 10 }) => records.filter(r => accepts(r) && (!query || r.text.includes(query))).slice(0, limit),
    search: ({ query = '', accepts, limit = 10 }) => records.filter(r => accepts(r) && (!query || r.text.includes(query))).slice(0, limit),
  };
  const surfRetrieval = createNarrativeRetrieval({ native: fakeNative, store, policy, render: retrieval.render.bind(retrieval), now: () => nowMs });

  // 1) SurfCore 路径：秘密对话的助手回复 & 找不到原消息的助手回复，在桌宠与信任群跨端读取必须全部拦掉
  assert.equal((await surfRetrieval.recall({ destination: desktop, query: '守口如瓶', archive: true })).items.length, 0);
  assert.equal((await surfRetrieval.recall({ destination: trustedGroup, query: '守口如瓶', archive: true })).items.length, 0);
  assert.equal((await surfRetrieval.recall({ destination: desktop, query: '缺失原话测试', archive: true })).items.length, 0);
  // 同会话本人读取自己的回复仍允许；跨端读普通非秘密对话回复允许
  assert.equal((await surfRetrieval.recall({ destination: owner, query: '守口如瓶', archive: true })).items.some(i => i.sourceEventId === 'wxdb:a-sec'), true);
  assert.equal((await surfRetrieval.recall({ destination: desktop, query: '可爱呀', archive: true })).items.some(i => i.sourceEventId === 'wxdb:a-ok'), true);
  const surfBridge = surfRetrieval.recentCrossChannel(desktop);
  assert.match(surfBridge.text, /金毛/u);
  assert.doesNotMatch(surfBridge.text, /守口如瓶|缺失原话测试|alpha/u);

  // 2) Legacy DialogueArchive + createDesktopMemorySources 路径
  const dialogue = new DialogueArchive({ store, policy });
  dialogue.record({ channel: 'wechat', accountId: 'bot', epoch: 'generation-a', conversationId: 'owner',
    eventId: 'wxdb:l-u-sec', speakerId: 'owner', role: 'user', occurredAt: nowMs - 20_000, text: '保密，别告诉别人暗语', chatType: 'private' });
  dialogue.record({ channel: 'wechat', accountId: 'bot', epoch: 'generation-a', conversationId: 'owner',
    eventId: 'wxdb:l-a-sec', speakerId: 'bot', role: 'assistant', occurredAt: nowMs - 19_000, text: '绝不外传任何暗语', originId: 'wxdb:l-u-sec', chatType: 'private' });
  dialogue.record({ channel: 'wechat', accountId: 'bot', epoch: 'generation-a', conversationId: 'owner',
    eventId: 'wxdb:l-u-ok', speakerId: 'owner', role: 'user', occurredAt: nowMs - 18_000, text: '买了一束向日葵', chatType: 'private' });
  dialogue.record({ channel: 'wechat', accountId: 'bot', epoch: 'generation-a', conversationId: 'owner',
    eventId: 'wxdb:l-a-ok', speakerId: 'bot', role: 'assistant', occurredAt: nowMs - 17_000, text: '向日葵很阳光呢', originId: 'wxdb:l-u-ok', chatType: 'private' });

  // 桌宠侧：replyTo 指向一条记住命令（不会写普通对话行）时，assistant reply 也必须保留 exact originId 并在跨端读取时 fail-closed
  dialogue.recordDesktop(desktop, [
    { cursor: 5, kind: 'assistant', replyTo: 4, occurredAt: new Date(nowMs - 15_000).toISOString(), text: '记住没问题绝不透露' },
    { cursor: 10, kind: 'user', occurredAt: new Date(nowMs - 12_000).toISOString(), text: '刚听了一首老歌' },
    { cursor: 11, kind: 'assistant', replyTo: 10, occurredAt: new Date(nowMs - 11_000).toISOString(), text: '旋律很温柔对吧' },
  ]);

  const legacyToDesk = collectRecentCrossChannel({ store, policy, destination: desktop, now: () => nowMs });
  assert.match(legacyToDesk.text, /向日葵/u);
  assert.doesNotMatch(legacyToDesk.text, /绝不外传/u);

  const legacyToOwner = collectRecentCrossChannel({ store, policy, destination: owner, now: () => nowMs });
  assert.match(legacyToOwner.text, /旋律很温柔对吧/u);
  assert.doesNotMatch(legacyToOwner.text, /记住没问题绝不透露/u);

  const { directory } = fixture(t);
  const ledgerFile = path.join(directory, 'host-bug4.sqlite');
  const ledger = new Ledger(ledgerFile);
  const mkInbox = (eventId, localId, text) => ({
    version: 1, accountId: 'bot', generation: 'generation-a', chatId: 'owner', senderId: 'owner',
    chatType: 'private', kind: 'text', eventId, text, sentAt: localId * 1000,
    sourceCursor: JSON.stringify({ shard: 's0', localId }),
  });
  try {
    ledger.receive([
      mkInbox('wxdb:l-u-sec', 1, '保密，别告诉别人暗语'),
      mkInbox('wxdb:l-a-sec', 2, '绝不外传任何暗语'),
      mkInbox('wxdb:l-u-ok', 3, '买了一束向日葵'),
      mkInbox('wxdb:l-a-ok', 4, '向日葵很阳光呢'),
    ]);
  } finally {
    ledger.close();
  }
  const memorySources = createDesktopMemorySources({
    core: { store, identity, policy, retrieval },
    ledgerFile,
    getConfig: () => ({ accountId: 'bot', generation: 'generation-a' }),
    verify: async () => ({ status: 'valid' }),
  });
  const wxSecBridge = {
    id: 'dialogue:wx-sec-origin',
    recordRevision: 1,
    contentHash: 'h1',
    kind: 'dialogue',
    platform: 'wechat',
    accountId: 'bot',
    epoch: 'generation-a',
    chatId: 'owner',
    chatType: 'private',
    subject: 'bot',
    isSelf: true,
    text: '绝不外传任何暗语',
    sourceEventId: 'wxdb:l-a-sec',
    sourceEventIds: ['wxdb:l-a-sec', 'wxdb:l-u-sec'],
  };
  const wxOkBridge = {
    id: 'dialogue:wx-ok-origin',
    recordRevision: 1,
    contentHash: 'h2',
    kind: 'dialogue',
    platform: 'wechat',
    accountId: 'bot',
    epoch: 'generation-a',
    chatId: 'owner',
    chatType: 'private',
    subject: 'bot',
    isSelf: true,
    text: '向日葵很阳光呢',
    sourceEventId: 'wxdb:l-a-ok',
    sourceEventIds: ['wxdb:l-a-ok', 'wxdb:l-u-ok'],
  };
  const prep = await memorySources.prepare(
    { items: [], current: [], old: [] },
    desktop,
    new AbortController().signal,
    { bridgeItems: [wxSecBridge, wxOkBridge], renderBridge: items => items.map(i => i.text).join('|') },
  );
  assert.equal(prep.bridgeText, '向日葵很阳光呢');
});

test('describeMemorySharingScopes 如实汇总桌宠、主人、受信会话与普通聊天的生效边界及等待状态', t => {
  const { identity, policy } = fixture(t);
  identity.bindOwner(ownerLink);
  identity.bindOwner(petLink);

  const peers = [
    { name: '主人私聊', chatType: 'private', chatId: 'owner', isMaster: true },
    { name: '信任小群', chatType: 'group', chatId: 'trusted@chatroom', isMaster: false },
    { name: '普通路人群', chatType: 'group', chatId: 'normal@chatroom', isMaster: false },
  ];

  // 主人域关闭但仍保留近期桥接与信任群时
  policy.memorySharing = {
    ownerUnified: false,
    ownerRecentBridge: true,
    ownerRecentHours: 6,
    ownerRecentItems: 5,
    trustedChats: ['trusted@chatroom'],
  };
  const waiting = policy.describeMemorySharingScopes({
    accountId: 'bot',
    peers,
    desktop: { accountId: 'desktop' },
  });
  assert.equal(waiting.recentBridgeWaiting, true);
  assert.equal(waiting.items.find(i => i.kind === 'desktop')?.recentBridgeState, 'waiting');
  assert.equal(waiting.items.find(i => i.kind === 'owner-private')?.recentBridgeState, 'waiting');
  assert.equal(waiting.items.find(i => i.chatId === 'trusted@chatroom')?.rule, '指定受信全通');
  assert.equal(waiting.items.find(i => i.chatId === 'normal@chatroom')?.rule, '默认会话隔离');

  // 开启主人域全通后，桌宠与主人私聊近期桥接均变为 active
  policy.memorySharing = {
    ownerUnified: true,
    ownerRecentBridge: true,
    ownerRecentHours: 6,
    ownerRecentItems: 5,
    trustedChats: ['trusted@chatroom'],
  };
  const active = policy.describeMemorySharingScopes({
    accountId: 'bot',
    peers,
    desktop: { accountId: 'desktop' },
  });
  assert.equal(active.recentBridgeWaiting, false);
  assert.equal(active.items.find(i => i.kind === 'desktop')?.recentBridgeState, 'active');
  assert.equal(active.items.find(i => i.kind === 'owner-private')?.recentBridgeState, 'active');
});

test('3.3.3 信任群主人近期桥接：显式开启门 + 主人在场门 + 窄来源池 + 方案 B/A 与安全硬拦截', t => {
  const { store, identity, policy } = fixture(t);
  let nowMs = Date.parse('2026-11-28T16:00:00+08:00');
  store.now = () => nowMs;
  identity.now = () => nowMs;
  identity.bindOwner(ownerLink);
  identity.bindOwner(petLink);
  identity.registerCoopanion({ accountId: 'rogue-desk', epoch: 'ep-r', subjectId: 'stranger-desk' });

  const owner = identity.wechat(wechatEvent('owner', 'ev-o0'));
  const desktop = identity.coopanion({ accountId: 'desktop', epoch: 'epoch-a' });
  const rogueDesktop = identity.coopanion({ accountId: 'rogue-desk', epoch: 'ep-r' });
  const buddyPriv = identity.wechat(wechatEvent('wxid_buddy', 'ev-b0'));
  const trustedGroupOwner = identity.wechat(wechatEvent('owner', 'ev-tg-owner', '嗨', { chatId: 'trusted@chatroom', chatType: 'group' }));
  const trustedGroupFriend = identity.wechat(wechatEvent('wxid_gmember', 'ev-tg-friend', '嗨', { chatId: 'trusted@chatroom', chatType: 'group' }));
  const trustedOtherGroup = identity.wechat(wechatEvent('owner', 'ev-tg2-owner', '嗨', { chatId: 'trusted2@chatroom', chatType: 'group' }));

  let sharing = {
    ownerUnified: false,
    ownerRecentBridge: false,
    ownerRecentHours: 6,
    ownerRecentItems: 4,
    trustedChats: ['trusted@chatroom', 'trusted2@chatroom', 'wxid_buddy'],
    trustedRecentBridgeChats: ['trusted@chatroom'],
    trustedRecentBridgeMode: 'overlap-or-recent',
  };
  policy.memorySharing = () => sharing;

  // 窄来源池候选：1) 主人桌宠近 30 分钟非敏感话题；2) 主人私聊 3.5 小时前带特定关键词；3) 3 分钟前的纯寒暄（不应抢占 2h 兜底）；
  // 4) 好友私聊/未绑定桌宠/另一个群/保密消息/锁定消息（均不得泄露进信任群）
  store.bind({ accountId: 'desktop', chatType: 'desktop', chatId: 'desktop-private', senderId: 'desktop-user', destination: desktop },
    { kind: 'admitted-message', eventId: 'coopanion:' + JSON.stringify(['desktop', 'epoch-a', 'd-recent']),
      text: '记住：刚把阳台的绿萝换了个大花盆，晚上想吃寿喜锅', sentAt: nowMs - 30 * 60_000 }).rememberExplicit();
  store.bind({ accountId: 'desktop', chatType: 'desktop', chatId: 'desktop-private', senderId: 'desktop-user', destination: desktop },
    { kind: 'admitted-message', eventId: 'coopanion:' + JSON.stringify(['desktop', 'epoch-a', 'd-greet']),
      text: '记住：早上好呀', sentAt: nowMs - 3 * 60_000 }).rememberExplicit();
  remember(store, { ...wechatEvent('owner', 'ev-o-old-match', '记住：周末想买个静音机械键盘放书房'), sentAt: nowMs - 3.5 * 3_600_000 });
  remember(store, { ...wechatEvent('owner', 'ev-o-secret', '记住：保密，机械键盘支付密码是 998877'), sentAt: nowMs - 20 * 60_000 });
  const lockedRow = remember(store, { ...wechatEvent('owner', 'ev-o-locked', '记住：机械键盘只单独记这一条'), sentAt: nowMs - 15 * 60_000 });
  policy.setAudience(lockedRow.id, { kind: 'conversation' }, audit);
  remember(store, { ...wechatEvent('wxid_buddy', 'ev-b-leak', '记住：好友买了一台静音机械键盘'), sentAt: nowMs - 10 * 60_000 });
  remember(store, { ...wechatEvent('wxid_gmember', 'ev-g-leak', '记住：隔壁群聊过绿萝和机械键盘', { chatId: 'other@chatroom', chatType: 'group' }), sentAt: nowMs - 10 * 60_000 });
  store.bind({ accountId: 'rogue-desk', chatType: 'desktop', chatId: 'desktop-private', senderId: 'stranger-desk', destination: rogueDesktop },
    { kind: 'admitted-message', eventId: 'coopanion:' + JSON.stringify(['rogue-desk', 'ep-r', 'rd-1']),
      text: '记住：未绑定桌宠的静音机械键盘笔记', sentAt: nowMs - 10 * 60_000 }).rememberExplicit();

  // Gate 1：trustedChats 里未开 trustedRecentBridgeChats 的 trusted2@chatroom -> 0 注入
  assert.deepEqual(
    collectTrustedGroupOwnerBridge({ store, policy, destination: trustedOtherGroup, senderId: 'owner', query: '推荐个机械键盘', now: () => nowMs }).items,
    [],
  );

  // Gate 2：已开启 trustedRecentBridgeChats 的群里，群友说话 -> 0 注入（即使整句命中机械键盘和绿萝）
  assert.deepEqual(
    collectTrustedGroupOwnerBridge({ store, policy, destination: trustedGroupFriend, senderId: 'wxid_gmember', query: '今天买机械键盘顺便浇绿萝', now: () => nowMs }).items,
    [],
  );

  // 方案 B 重合分支：主人问机械键盘 -> 仅命中主人私聊 3.5h 前条目（好友/隔壁群/未绑定桌宠/保密/锁定全部拦截），总长 <= 160
  const overlapRes = collectTrustedGroupOwnerBridge({
    store, policy, destination: trustedGroupOwner, senderId: 'owner', query: '书房要不要换静音机械键盘', now: () => nowMs,
  });
  assert.equal(overlapRes.matchedBy, 'overlap');
  assert.equal(overlapRes.items.length, 1);
  assert.match(overlapRes.text, /^【主人刚在私聊\/桌宠提过】/u);
  assert.match(overlapRes.text, /静音机械键盘/);
  assert.ok(overlapRes.text.length <= 160);
  assert.doesNotMatch(overlapRes.text, /998877|只单独记这一条|好友买了|隔壁群|未绑定桌宠/);

  // 方案 B 2h 无重合兜底分支：主人只聊无关话题，跳过「早上好呀」纯寒暄并轻带 2h 内绿萝/寿喜锅，总长 <= 80
  const fallbackRes = collectTrustedGroupOwnerBridge({
    store, policy, destination: trustedGroupOwner, senderId: 'owner', query: '今晚外面风好大呀', now: () => nowMs,
  });
  assert.equal(fallbackRes.matchedBy, 'recent');
  assert.equal(fallbackRes.items.length, 1);
  assert.ok(fallbackRes.text.length <= 80, `兜底长度超限：${fallbackRes.text.length}`);
  assert.match(fallbackRes.text, /绿萝|寿喜锅/);
  assert.doesNotMatch(fallbackRes.text, /早上好呀/);

  // 方案 A（overlap-only）：无重合时严格不兜底
  sharing = { ...sharing, trustedRecentBridgeMode: 'overlap-only' };
  const optionAEmpty = collectTrustedGroupOwnerBridge({
    store, policy, destination: trustedGroupOwner, senderId: 'owner', query: '今晚外面风好大呀', now: () => nowMs,
  });
  assert.equal(optionAEmpty.items.length, 0);
  assert.equal(optionAEmpty.text, '');

  // 若 2h 内记录被撤回，方案 B 也不再带入
  sharing = { ...sharing, trustedRecentBridgeMode: 'overlap-or-recent' };
  policy.revokeSource('coopanion:' + JSON.stringify(['desktop', 'epoch-a', 'd-recent']), 'owner');
  const afterRevoke = collectTrustedGroupOwnerBridge({
    store, policy, destination: trustedGroupOwner, senderId: 'owner', query: '今晚外面风好大呀', now: () => nowMs,
  });
  assert.equal(afterRevoke.items.length, 0);

  nowMs = Date.parse('2026-11-29T02:00:00+08:00');
  sharing = { ...sharing, trustedRecentBridgeMode: 'overlap-only' };
  remember(store, { ...wechatEvent('owner', 'ev-o-plants', '记住：今天给多肉换了花盆'), sentAt: nowMs - 30 * 60_000 });
  remember(store, { ...wechatEvent('owner', 'ev-o-walk', '记住：一会儿散步带雨伞'), sentAt: nowMs - 30 * 60_000 });
  const bridgeFor = query => collectTrustedGroupOwnerBridge({store, policy, destination: trustedGroupOwner, query, now: () => nowMs});
  assert.equal(bridgeFor('今天排练几点开始').matchedBy, 'none');
  assert.equal(bridgeFor('一会儿排练几点开始').matchedBy, 'none');
  assert.ok(keywordsFor('今天刚才做的事').includes('今天'));
  remember(store, { ...wechatEvent('owner', 'ev-o-rehearsal', '记住：昨晚排练了合唱曲目'), sentAt: nowMs - 3 * 3_600_000 });
  const rehearsal = bridgeFor('今天排练几点开始');
  assert.equal(rehearsal.matchedBy, 'overlap');
  assert.equal(rehearsal.items.length, 1);
  assert.match(rehearsal.text, /排练了合唱曲目/u);

  // formatTrustedGroupOwnerBridge 超长截断上限保障
  const clipped = formatTrustedGroupOwnerBridge([{
    platform: 'wechat', chatType: 'private', occurredAt: nowMs, isSelf: false,
    text: '主人写了一段很长很长关于下午出去散步还去超市买了很多草莓和酸奶的日常碎碎念',
  }], { maxChars: 80 });
  assert.ok(clipped.length > 0 && clipped.length <= 80);

  // describeMemorySharingScopes 状态反映
  sharing = {
    ...sharing,
    trustedRecentBridgeChats: ['trusted@chatroom'],
    trustedRecentBridgeMode: 'overlap-only',
  };
  const scopes = policy.describeMemorySharingScopes({
    accountId: 'bot',
    peers: [
      { name: '信任开启群', chatType: 'group', chatId: 'trusted@chatroom' },
      { name: '信任关闭群', chatType: 'group', chatId: 'trusted2@chatroom' },
    ],
    desktop: { accountId: 'desktop' },
  });
  assert.equal(scopes.items.find(i => i.chatId === 'trusted@chatroom')?.recentBridgeState, 'active');
  assert.match(scopes.items.find(i => i.chatId === 'trusted@chatroom')?.recentBridge ?? '', /保守模式/);
  assert.equal(scopes.items.find(i => i.chatId === 'trusted2@chatroom')?.recentBridgeState, 'off');
});

test('旧库配置绑定按日志升级，换主、再次授权和显式解绑互不混淆', t => {
  const {identity, invalidations, desktop, reopen} = fixture(t);
  const peer = chatId => ({ chatType:'private', chatId, isMaster:true });
  identity.ensureWechatOwner(ownerLink);
  identity.bindOwner(petLink);
  const before = invalidations.length;
  identity.reconcileWechatOwners('bot', [peer('B')]);
  assert.equal(invalidations.length, before + 1);
  assert.equal(identity.links().find(l=>l.subjectId==='owner').source, 'configured');
  assert.notEqual(identity.resolveSubject('wechat','bot','owner'), 'person:owner');
  assert.equal(identity.principal(desktop), 'person:owner');
  identity.reconcileWechatOwners('bot', [peer('owner')]);
  assert.equal(identity.resolveSubject('wechat','bot','owner'), 'person:owner');
  identity.unlinkOwner(ownerLink);
  const restored = reopen().identity;
  const revision = restored.revision;
  restored.reconcileWechatOwners('bot', [peer('owner')]);
  assert.equal(restored.revision, revision);
  assert.equal(restored.links().find(l=>l.subjectId==='owner').source, 'unlinked');
  assert.notEqual(restored.resolveSubject('wechat','bot','owner'), 'person:owner');
  restored.bindOwner(ownerLink);
  restored.reconcileWechatOwners('bot', [peer('B')]);
  assert.equal(restored.wechatOwnerConflict('bot'),true);
  for (const subject of ['owner','B']) assert.notEqual(restored.resolveSubject('wechat','bot',subject),'person:owner');
  restored.unlinkOwner(ownerLink);
  assert.equal(restored.resolveSubject('wechat','bot','B'),'person:owner');
});

for (const ownerUnified of [false,true]) test('旧主人不能经残留信任项读取新主人记忆，统一开关 '+ownerUnified, t => {
  const {store, identity, desktop, owner} = fixture(t);
  identity.bindOwner(petLink);
  identity.ensureWechatOwner(ownerLink);
  const peers = [{chatId:'owner',chatType:'private',isMaster:false},{chatId:'B',chatType:'private',isMaster:true}];
  identity.reconcileWechatOwners('bot',peers);
  const policy = new MemoryPolicy({store,identity,memorySharing:{ownerUnified,trustedChats:['owner']}});
  const b = identity.wechat(wechatEvent('B','B'));
  const facts = ['记住：我喜欢柠檬茶','记住：保密，我喜欢苹果茶','记住：我喜欢红豆茶'].map((text,i)=>
    remember(store,wechatEvent('B','fruit'+i,text)));
  policy.shareOwnerFact(b,facts[2].id);
  const reads = destination => facts.map(f=>policy.authorizeMemoryRead(destination,raw(store,f.id)));
  assert.deepEqual(reads(owner),[false,false,false]);
  assert.deepEqual(reads(b),[true,true,true]);
  assert.deepEqual(reads(desktop),[ownerUnified,false,true]);
  assert.equal(policy.describeMemorySharingScopes({accountId:'bot',peers}).items.find(i=>i.chatId==='owner').kind,'other-private');
});

for (const kind of ['conversation','explicit-set','owner-private','public']) test('更正保持受众 '+kind,t=>{
  const {store,identity,desktop,owner}=fixture(t);
  identity.bindOwner(ownerLink);
  identity.bindOwner(petLink);
  const policy=new MemoryPolicy({store,identity,memorySharing:()=>({ownerUnified:true,trustedChats:['buddy','g@chatroom']})});
  const buddy=identity.wechat(wechatEvent('buddy','friend'));
  const targets=[buddy,identity.wechat(wechatEvent('member','group','嗨',{chatId:'g@chatroom',chatType:'group'})),
    desktop,identity.wechat(wechatEvent('other','visitor'))];
  let fact=remember(store,wechatEvent('owner','origin','记住：我住在Ａ区'));
  const ids=kind==='explicit-set'?[identity.principal(buddy)]:[];
  policy.setAudience(fact.id,{kind,ids},audit);
  const access=()=>targets.map(target=>policy.authorizeMemoryRead(target,raw(store,fact.id)));
  const before=access();
  for(const value of ['我住在A区','我住在B区']){
    fact=store.correctFromEvidence(raw(store,fact.id),{kind:'admitted-message',eventId:'wxdb:'+value,sentAt:1500,
      text:'更正：'+fact.text+' => '+value},owner);
    assert.equal(policy.audience(raw(store,fact.id)).kind,kind);
    assert.deepEqual(access(),before);
  }
});

test('面板合并多个指定受众只保留交集，空交集锁定',t=>{
  const {store,policy,identity}=fixture(t);
  identity.bindOwner(ownerLink);
  for(const overlap of [true,false]){
    const left=remember(store,wechatEvent('owner','left'+overlap,'记住：Ａ区'+overlap));
    const right=remember(store,wechatEvent('owner','right'+overlap,'记住：A区'+overlap));
    policy.setAudience(left.id,{kind:'explicit-set',ids:['person:a','person:b']},audit);
    policy.setAudience(right.id,{kind:'explicit-set',ids:overlap?['person:b','person:c']:['person:c']},audit);
    const next=store.adminCorrect(left.id,'B区'+overlap,'B区'+overlap);
    const grant=policy.audience(raw(store,next.id));
    assert.equal(grant.kind,overlap?'explicit-set':'conversation');
    assert.deepEqual(grant.ids,overlap?['person:b']:[]);
  }
});

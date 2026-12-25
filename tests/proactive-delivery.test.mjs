import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Ledger } from '../src/delivery/ledger.js';
import { createTransportServer } from '../src/delivery/transport-server.js';
import { TextDispatcher } from '../src/harness/text-dispatcher.js';
import { NativeSessions } from '../src/harness/sessions.js';
import { registerGroupConversation } from '../src/agent/group-conversation.js';
import { bjDateKey, bjMinutesOfDay, createProactiveOutreach, inQuietWindow, permitsProactive } from '../src/harness/proactive-outreach.js';
import { createBiliDynamics } from '../src/bili/bili-dynamics.js';
import { createBiliShare } from '../src/bili/bili-share.js';
import { DEFAULT_BILI_BRIDGE, DEFAULT_PROACTIVE, normalizeProactiveConfig } from '../src/host/config-schema.js';
import { MemoryStore } from '../src/memory/store.js';
import { GrowthJournal } from '../src/memory/growth.js';
import { IdentityService } from '../src/core/identity.js';
import { MemoryPolicy } from '../src/core/policy.js';
import { WechatMemoryBoundary } from '../src/adapters/wechat/memory-boundary.js';
import { managementHandler } from '../src/host/management.js';
import { apply as applyHost } from '../src/host/index.js';

const accountId = 'fixture-account', generation = 'fixture-generation';
const owner = { chatType: 'private', chatId: 'fixture-owner', isMaster: true, replying: true };
const visitor = { chatType: 'private', chatId: 'fixture-visitor', replying: true };
const group = { chatType: 'group', chatId: 'fixture-group', groupMode: 'regular', replying: true };
const at = Date.parse('2026-04-01T02:00:00Z');
const minute = 60_000, day = 1440 * minute;
const binding = { accountId, generation };
const label = ({ chatType, chatId }) => ({ chatType, chatId });
const inbound = (eventId, peer = owner, sentAt = at, text = 'fixture user message') => ({ version: 1, eventId, ...binding,
  ...label(peer), senderId: peer.chatType === 'private' ? peer.chatId : 'fixture-group-member', sourceCursor: eventId, kind: 'text', text, sentAt });
const synthetic = (id, peer = owner, sentAt = at, proactiveKind = 'bili-share') => ({ ...inbound(`proactive:${id}`, peer, sentAt),
  senderId: accountId, origin: 'proactive', proactiveKind, text: 'fixture synthetic prompt' });
const outbox = (ledger, eventId, texts = ['fixture bubble'], expiresAt = at + day) => ledger.enqueue({ eventId,
  sessionId: 'fixture-session', turnId: eventId, texts, expiresAt });
const stateOf = (ledger, eventId) => ledger.db.prepare('SELECT state FROM inbox WHERE event_id=?').get(eventId)?.state;
const outboundTexts = (ledger, eventId) => ledger.db.prepare('SELECT text FROM outbox WHERE event_id=? ORDER BY bubble').all(eventId).map(row => row.text);

function settle(ledger, eventId, peer, status, stamp) {
  const row = ledger.claim(accountId, stamp, minute, generation, [`${peer.chatType}:${peer.chatId}`]);
  assert.equal(row?.event_id, eventId);
  // A retryable failure is reported against the lease before execution authorization.
  if (status !== 'failed' || !eventId.startsWith('proactive:bili-')) ledger.executing(row.command_id, row.lease_id, stamp);
  const receipt = { commandId: row.command_id, leaseId: row.lease_id, status,
    ...(status === 'confirmed' ? { evidence: { kind: 'observed-self-message', messageId: `fixture-${row.command_id}`,
      observedAt: stamp, accountId, generation, ...label(peer), text: row.text } } : {}) };
  assert.equal(ledger.result(receipt, stamp).duplicate, false);
  assert.equal(ledger.result(receipt, stamp + 1).duplicate, true);
}

function fixture(t) {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'yuyu-proactive-test-'));
  const ledger = new Ledger(path.join(dataDir, 'host.sqlite'));
  t.after(() => { ledger.close(); rmSync(dataDir, { recursive: true, force: true }); });
  return { ledger, dataDir, ...binding };
}

async function transport(t, ledger, options = {}) {
  const token = 'fixture-token-0000000000000000000000';
  const server = await createTransportServer({ ledger, ...binding, token, now: () => at + minute, ...options });
  t.after(() => server.close());
  return async (route, fields = {}) => {
    const response = await fetch(`${server.url}/${route}`, { method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ version: 1, ...binding, ...fields }) });
    return { status: response.status, ...await response.json() };
  };
}

function dispatcher(ledger, { now = () => at, boundary, canDispatchProactive = () => true, final, deferFinal = false,
  toolReplies = false } = {}) {
  const submissions = new Map();
  const calls = [];
  let count = 0;
  const sessions = {
    async createInWorkspace() { return `fixture-session-${++count}`; },
    async submit(request) { calls.push(request); submissions.set(request.requestId, request); },
    async final(sessionId, requestId) {
      const work = submissions.get(requestId);
      if (!work) return { status: 'absent' };
      if (deferFinal) return { status: 'pending' };
      return { status: 'ready', turnId: requestId, text: final ? await final(work, sessionId) : 'fixture plain reply' };
    },
  };
  const options = { ...binding, ledger, sessions, groupSessions: sessions, regularGroupSessions: sessions,
    workspace: { id: 'fixture-workspace' }, peers: [owner, visitor, group], signal: new AbortController().signal,
    groupContextTurns: 5, groupToolReplies: toolReplies, privateToolReplies: toolReplies,
    crossTalk: { mode: 'private-sees-groups' }, now, boundary, canDispatchProactive };
  return { dispatcher: new TextDispatcher(options), reopen: () => new TextDispatcher(options), calls, sessions };
}

function threadFixture(t) {
  const dataDir=mkdtempSync(path.join(tmpdir(),'yuyu-thread-test-'));
  const ledger=new Ledger(path.join(dataDir,'host.sqlite'));
  const files={dataDir,ledger,...binding};
  let clock = at - 2*day, sequence = 0;
  const now = () => clock;
  const store = new MemoryStore(path.join(dataDir,'memory.sqlite'),path.join(dataDir,'revocations.sqlite'),{now});
  t.after(()=>{store.close();ledger.close();rmSync(dataDir,{recursive:true,force:true});});
  const identity = new IdentityService(store.journal);
  identity.ensureWechatOwner({accountId,subjectId:owner.chatId});
  const policy = new MemoryPolicy({store,identity});
  const growth = new GrowthJournal(store,{now});
  const boundary = new WechatMemoryBoundary({ledger,policy,...binding});
  const buildEvent = text => {
    const localId = ++sequence;
    return {...inbound('wxdb:'+localId.toString(16).padStart(64,'0'),owner,clock,text),
      sourceCursor:JSON.stringify({shard:'fixture',localId})};
  };
  const turn = event=>({event,principal:event,destination:policy.resolveWechat(event),scope:JSON.stringify([accountId,'private',owner.chatId])});
  const write = (quote,text=quote) => {
    const event = buildEvent(quote);
    ledger.receive([event],clock);
    return {event,...growth.observe(turn(event),{kind:'thread',subject:'person',topic:'thread.lesson',text,quote})};
  };
  const first = write('明天下午要试讲');
  clock = at;
  let settings = normalizeProactiveConfig({ownerOutreachEnabled:false});
  const enable = value => { settings = normalizeProactiveConfig({...settings,threadFollowupEnabled:value}); };
  const canSend = event => permitsProactive(event,owner,settings,DEFAULT_BILI_BRIDGE,clock);
  const runtime = dispatcher(ledger,{now,boundary,canDispatchProactive:canSend,final:()=> '昨天那场试讲顺利吗？'});
  const make = (runner=runtime.dispatcher) => createProactiveOutreach({...files,now,config:()=>settings,biliConfig:()=>DEFAULT_BILI_BRIDGE,
    chats:()=>[owner,visitor],biliDynamics:{},biliShare:{},dispatch:args=>runner.dispatchProactive(args),
    threadFollowups:(peer,stamp)=>growth.threadFollowups(identity.wechatOwner({...binding,chatId:peer.chatId}),stamp)});
  const read = ()=>growth.admin('get',{id:first.id});
  return {ledger,store,growth,policy,boundary,first,read,write,buildEvent,turn,make,runtime,enable,canSend,now,
    advance:ms=>{clock+=ms;}};
}

test('挂念回访开关热读，预览无写入，并发与重启共用送达占位',async t=>{
  const {ledger,boundary,first,read,make,runtime,enable,canSend,now,advance}=threadFixture(t);
  const outreach=make();
  const request=await transport(t,ledger,{now,boundary,canSendProactive:canSend});
  assert.equal(DEFAULT_PROACTIVE.threadFollowupEnabled,false);
  assert.throws(()=>normalizeProactiveConfig({threadFollowupEnabled:'yes'}));
  assert.deepEqual((await outreach.previewOutreach()).candidates,[]);
  enable(true);
  const changes=()=>ledger.db.prepare('SELECT total_changes() n').get().n;
  const before=changes();
  assert.equal((await outreach.previewOutreach()).candidates[0].source,'主人私聊挂念回访');
  assert.equal(changes(),before);
  assert.equal(runtime.calls.length,0);
  const outcomes=await Promise.all([outreach.triggerOutreach(),outreach.triggerOutreach()]);
  const queued=outcomes.find(outcome=>outcome.accepted);
  assert.ok(queued);
  assert.equal(runtime.calls.length,1);
  assert.equal(read().lastFollowupAt,null);
  const dependency=ledger.db.prepare('SELECT * FROM core_wechat_growth_deps WHERE event_id=?').get(queued.eventId);
  assert.equal(dependency.growth_id,first.id);
  assert.equal(dependency.revision,read().revision);
  const {command}=await request('claim');
  assert.deepEqual(command.memorySources.map(source=>source.sourceEventId),[first.event.eventId]);
  assert.equal((await request('executing',{commandId:command.commandId,leaseId:command.leaseId})).executing,true);
  const base={commandId:command.commandId,leaseId:command.leaseId};
  assert.equal((await request('receipts',{receipt:{...base,status:'unknown'}})).status,200);
  advance(2*60*minute);
  ledger.recover(now());
  assert.equal(ledger.status(command.commandId).status,'expired');
  const restarted=make(runtime.reopen());
  assert.deepEqual((await restarted.previewOutreach()).candidates,[]);
  assert.equal((await restarted.triggerOutreach()).accepted,undefined);
  assert.equal(read().lastFollowupAt,null);
  const confirmed={...base,status:'confirmed',evidence:{...binding,...label(owner),kind:'observed-self-message',
    messageId:'wxdb:'+'f'.repeat(64),observedAt:command.sentAt,text:command.text}};
  assert.equal((await request('receipts',{receipt:confirmed})).status,200);
  assert.equal(read().lastFollowupAt,confirmed.evidence.observedAt);
  assert.equal((await request('receipts',{receipt:confirmed})).duplicate,true);
  assert.deepEqual((await restarted.previewOutreach()).candidates,[]);
  assert.equal(runtime.calls.length,1);
});

for(const [change,route] of [['改期','claim'],['结项','executing'],['静默','claim'],['撤回','executing'],['同秒新入站','executing'],['关闭开关','executing']]){
  test(`挂念回访排队后${change}，在 /${route} 取消`,async t=>{
    const {ledger,growth,policy,boundary,first,read,write,buildEvent,turn,make,enable,canSend,now}=threadFixture(t);
    enable(true);
    const outreach=make();
    const request=await transport(t,ledger,{now,boundary,canSendProactive:canSend});
    const queued=await outreach.triggerOutreach();
    assert.equal(queued.accepted,true);
    const row=ledger.db.prepare('SELECT * FROM outbox WHERE event_id=?').get(queued.eventId);
    const command=route==='executing'?(await request('claim')).command:null;
    if(change==='改期') assert.equal(write('改周五了','周五要试讲').id,first.id);
    else if(change==='撤回') policy.revokeWechatSource(first.event.eventId);
    else if(change==='同秒新入站') ledger.receive([buildEvent('那件事先别问了')],now());
    else if(change==='关闭开关') enable(false);
    else {
      const action=change==='结项'?'resolve':'mute';
      const event=buildEvent(action==='resolve'?'讲完了，效果不错':'这事先别问啦');
      growth.observe(turn(event),{action,entryId:first.id,subject:'person',quote:event.text});
    }
    if(!['关闭开关','同秒新入站'].includes(change))assert.equal(boundary.canReply(queued.eventId),false);
    if(route==='claim')assert.equal((await request(route)).command,null);
    else assert.equal((await request(route,{commandId:command.commandId,leaseId:command.leaseId})).executing,false);
    assert.equal(ledger.status(row.command_id).status,'cancelled');
    assert.equal(read().lastFollowupAt,null);
    assert.deepEqual((await outreach.previewOutreach()).candidates,[]);
  });
}

test('只用已送达的被动结果询问占用挂念机会，失败释放主动占位',async t=>{
  const {ledger,growth,boundary,read,buildEvent,turn,make,enable,now,advance}=threadFixture(t);
  enable(true);
  const outreach=make();
  const request=await transport(t,ledger,{now,boundary});
  const queued=await outreach.triggerOutreach();
  const proactive=(await request('claim')).command;
  assert.equal(proactive.sourceEventId,queued.eventId);
  assert.equal((await request('receipts',{receipt:{commandId:proactive.commandId,leaseId:proactive.leaseId,status:'failed'}})).status,200);
  assert.equal(read().lastFollowupAt,null);
  advance(2*60*minute);
  assert.equal((await outreach.previewOutreach()).candidates.length,1);
  for(const texts of [['文件我找到了，发你啦。'],['昨天那场试讲','顺利吗？']]){
    const inboundEvent=buildEvent('这两天可算忙完了');
    ledger.receive([inboundEvent],now());
    const deps=[];
    growth.contextForTurn(turn(inboundEvent),{growthDeps:deps});
    assert.equal(deps.length,1);
    boundary.recordSession('passive-session');
    boundary.recordTurn(inboundEvent.eventId,boundary.revision);
    boundary.trackGrowthDeps(inboundEvent.eventId,deps);
    ledger.enqueue({eventId:inboundEvent.eventId,sessionId:'passive-session',turnId:inboundEvent.eventId,texts,expiresAt:now()+minute});
    for(const text of texts){
      const {command}=await request('claim');
      const base={commandId:command.commandId,leaseId:command.leaseId};
      assert.equal((await request('executing',base)).executing,true);
      assert.equal(read().lastFollowupAt,null);
      assert.equal((await request('receipts',{receipt:{...base,status:'confirmed',evidence:{...binding,...label(owner),
        kind:'observed-self-message',messageId:'wxdb:'+command.commandId,observedAt:now(),text}}})).status,200);
      assert.equal(read().lastFollowupAt,text==='顺利吗？'?now():null);
      advance(1000);
    }
  }
  advance(2*60*minute);
  assert.deepEqual((await outreach.previewOutreach()).candidates,[]);
  assert.equal((await outreach.triggerOutreach()).accepted,undefined);
});

test('external ledger and transport reject both proactive spoof forms before group admission', async t => {
  const { ledger } = fixture(t);
  const request = await transport(t, ledger, { groupAdmission: { includes: () => false } });
  for (const event of [{ ...inbound('fixture-spoof', group), origin: 'proactive' }, inbound('proactive:fixture-prefix', group)]) {
    assert.throws(() => ledger.receive([inbound('fixture-good'), event]), /proactive/);
    assert.equal((await request('events', { events: [event] })).status, 400);
    assert.equal((await request('group-admit', { events: [event] })).status, 400);
  }
  assert.equal(ledger.db.prepare('SELECT COUNT(*) n FROM inbox').get().n, 0);
});

test('proactive receipt is idempotent, owner activity is genuine, and quota counts turns across bubbles', t => {
  const { ledger } = fixture(t);
  const event = synthetic('fixture-ledger', owner, at + 10);
  assert.deepEqual(ledger.receiveProactive(event), { eventId: event.eventId, durable: true, duplicate: false });
  assert.equal(ledger.receiveProactive(event).duplicate, true);
  assert.throws(() => ledger.receiveProactive({ ...event, text: 'different material' }), /冲突/);
  for (const invalid of [{ senderId: 'fixture-other' }, { sourceCursor: 'fixture' }, { sentAt: 2.5 }, { proactiveKind: 'other' }, { chatType: 'wrong' }]) {
    assert.throws(() => ledger.receiveProactive({ ...event, ...invalid }), /proactive/);
  }
  assert.equal(stateOf(ledger, event.eventId), 'proactive');
  assert.equal(ledger.latestOwnerInboundAt(accountId, generation, owner.chatId), null);
  assert.equal(ledger.hasNewerInboundMessage(accountId, generation, 'private', owner.chatId, at), false);
  ledger.receive([inbound('fixture-inbound', owner, at + 1)]);
  assert.equal(ledger.latestOwnerInboundAt(accountId, generation, owner.chatId), at + 1);
  assert.equal(ledger.hasNewerInboundMessage(accountId, generation, 'private', owner.chatId, at), true);
  const ids = outbox(ledger, event.eventId, ['fixture A', 'fixture B']);
  const metrics = () => ledger.proactiveMetrics(accountId, generation, 'private', owner.chatId, at);
  assert.deepEqual(metrics(), { count: 1, lastAt: at + 10 });
  ledger.db.prepare("UPDATE outbox SET status='failed' WHERE command_id=?").run(ids[0]);
  ledger.db.prepare("UPDATE outbox SET status='cancelled' WHERE command_id=?").run(ids[1]);
  assert.deepEqual(metrics(), { count: 0, lastAt: null });
  assert.equal(ledger.db.prepare('SELECT version FROM schema_version').get().version, 6);
});

test('claim and execution authorization cancel a superseded proactive turn', async t => {
  const { ledger } = fixture(t);
  const delivery = [];
  const request = await transport(t, ledger, { onDeliveryEvent: event => delivery.push(event) });
  const stale = synthetic('fixture-stale');
  ledger.receiveProactive(stale);
  const ids = outbox(ledger, stale.eventId, ['first bubble', 'second bubble']);
  ledger.receive([inbound('fixture-later', owner, at + 1)]);
  assert.equal((await request('claim')).command, null);
  for (const id of ids) assert.deepEqual(JSON.parse(ledger.status(id).result),
    { status: 'cancelled', reason: 'proactive-superseded-by-inbound', evidence: null });
  assert.equal(stateOf(ledger, stale.eventId), 'cancelled');
  const fresh = synthetic('fixture-fresh', group);
  ledger.receiveProactive(fresh);
  const [id] = outbox(ledger, fresh.eventId);
  const { command } = await request('claim');
  assert.equal(command.proactiveOrigin, true);
  assert.equal(command.sourceEventId, fresh.eventId);
  assert.equal(command.senderId, accountId);
  assert.equal(command.anchorText, '');
  assert.equal(command.focusPolicy, 'background-only');
  assert.deepEqual(command.memorySources, []);
  assert.equal(Object.hasOwn(command, 'sourceCursor'), false);
  ledger.receive([inbound('fixture-group-later', group, at + 1)]);
  assert.equal((await request('executing', { commandId: id, leaseId: command.leaseId })).executing, false);
  assert.deepEqual(delivery.map(item => item.stage), ['claim', 'executing']);
});

test('claim retains memory proof or blocks the proactive outbox turn', async t => {
  const { ledger } = fixture(t);
  const seen = [], proof = [{ sourceEventId: 'fixture-source-proof' }];
  const request = await transport(t, ledger, { boundary: { prune() {}, canReply(id) { seen.push(id); return id.endsWith('allow'); }, dependencies: () => proof } });
  for (const id of ['fixture-deny', 'fixture-allow']) {
    const event = synthetic(id, group);
    ledger.receiveProactive(event);
    const [commandId] = outbox(ledger, event.eventId);
    const { command } = await request('claim');
    if (id.endsWith('deny')) {
      assert.equal(command, null);
      assert.equal(ledger.status(commandId).status, 'failed');
    } else assert.deepEqual(command.memorySources, proof);
  }
  assert.deepEqual(seen, ['proactive:fixture-deny', 'proactive:fixture-allow']);
});

test('dispatcher excludes synthetic prompts from group history, private bodies, snapshot, and session summaries', async t => {
  const { ledger } = fixture(t);
  const { dispatcher: dispatch } = dispatcher(ledger);
  const sentAt = at - 2;
  ledger.receive([inbound('fixture-history', group, sentAt, 'fixture genuine context')]);
  ledger.receiveProactive(synthetic('fixture-synthetic-history', group, sentAt));
  ledger.receiveProactive(synthetic('fixture-private-history', owner, sentAt));
  assert.match(dispatch.groupHistory(group.chatId), /fixture genuine context/);
  assert.doesNotMatch(dispatch.groupHistory(group.chatId), /fixture synthetic prompt/);
  assert.doesNotMatch(dispatch.turnBody(inbound('fixture-new-private'), false), /fixture synthetic prompt/);
  const { dispatcher: snapshot } = dispatcher(ledger, { boundary: { canRead: () => true, recentGroupMessages: () => [
    inbound('fixture-observed-group', group, sentAt, 'fixture snapshot context'), synthetic('fixture-snapshot', group, sentAt),
  ] } });
  assert.match(snapshot.conversationSnapshot(group.chatId, {}), /fixture snapshot context/);
  assert.doesNotMatch(snapshot.conversationSnapshot(group.chatId, {}), /fixture synthetic prompt/);
  const eventId = 'proactive:fixture-session-usage';
  const result = await dispatch.dispatchProactive({ eventId, proactiveKind: 'owner-outreach', ...label(owner), promptText: 'fixture model prompt' });
  assert.equal(result.accepted, true);
  const { session_id: sessionId } = ledger.db.prepare('SELECT session_id FROM event_work WHERE event_id=?').get(eventId);
  assert.deepEqual(ledger.sessionTurns(sessionId), []);
  assert.deepEqual(ledger.sessionUsage(sessionId), { turns: 1, chars: 'fixture model prompt'.length });
});

test('dispatcher direct path, restart recovery, sanitizer, skip, collision, and owner scope', async t => {
  const { ledger } = fixture(t);
  let pending = true;
  const fx = dispatcher(ledger, { final: work => {
    if (work.text === 'fixture skip') return '<think>fixture hidden</think>[SKIP]';
    if (work.text === 'fixture collision') ledger.receive([inbound('fixture-interrupt', owner, at + 1)]);
    return '<analysis>fixture hidden</analysis>fixture final text';
  } });
  const send = (dispatch, id, options) => dispatch.dispatchProactive({ eventId: `proactive:${id}`, proactiveKind: 'owner-outreach', ...label(owner), ...options });
  const direct = { proactiveKind: 'bili-dynamic', ...label(group), directText: 'fixture dynamic notice' };
  assert.equal((await send(fx.dispatcher, 'fixture-direct', direct)).accepted, true);
  assert.deepEqual(outboundTexts(ledger, 'proactive:fixture-direct'), ['fixture dynamic notice']);
  assert.equal((await send(fx.dispatcher, 'fixture-forbidden', { ...label(visitor), promptText: 'fixture prompt' })).ok, false);
  const readFinal = fx.sessions.final;
  fx.sessions.final = (sessionId, requestId) => pending && fx.calls.some(call => call.requestId === requestId)
    ? { status: 'pending' } : readFinal(sessionId, requestId);
  const model = { proactiveKind: 'bili-share', promptText: 'fixture share', requiredUrl: 'https://www.bilibili.com/video/BV0000000001' };
  assert.equal((await send(fx.dispatcher, 'fixture-model', model)).pending, true);
  pending = false;
  const restarted = fx.reopen();
  assert.equal((await send(restarted, 'fixture-model', model)).accepted, true);
  assert.equal((await send(restarted, 'fixture-model', model)).duplicate, true);
  assert.equal(fx.calls.length, 1);
  assert.equal(outboundTexts(ledger, 'proactive:fixture-model').join('\n'), `fixture final text\n${model.requiredUrl}`);
  assert.equal((await send(restarted, 'fixture-skip', { promptText: 'fixture skip' })).skipped, true);
  assert.equal(ledger.db.prepare('SELECT reason FROM event_work WHERE event_id=?').get('proactive:fixture-skip').reason, 'proactive-skip');
  assert.equal((await send(restarted, 'fixture-collision', { promptText: 'fixture collision' })).reason, 'proactive-superseded-by-inbound');
  assert.deepEqual(outboundTexts(ledger, 'proactive:fixture-collision'), []);
});

test('native proactive turns receive plain-text guidance while reactive turns keep their tool guidance', async t => {
  const { ledger } = fixture(t);
  const fx = dispatcher(ledger, { deferFinal: true, toolReplies: true });
  const agents = new Map();
  const native = new NativeSessions({ agents });
  fx.sessions.activeTurn = native.activeTurn.bind(native);
  let groupGuide;
  registerGroupConversation({ yuyu: { isProactiveTurn: id => fx.dispatcher.isProactiveTurn(id) },
    tools: { register() {} }, systemPrompt: { section: section => { groupGuide = section.text; } } });
  for (const peer of [group, owner]) {
    const pending = await fx.dispatcher.dispatchProactive({ eventId: `proactive:fixture-guidance:${peer.chatId}`,
      proactiveKind: 'bili-share', ...label(peer), promptText: 'fixture prompt' });
    assert.equal(pending.pending, true);
    const { sessionId, requestId } = fx.calls.at(-1);
    const active = id => [{ type: 'turn/start', data: { turn: 'fixture-turn' } },
      { type: 'user/message', data: { source: { kind: 'user', rpcId: id } } }];
    const agent = { id: sessionId, session: { ownEvents: () => active(requestId) } };
    agents.set(sessionId, agent);
    assert.match(fx.dispatcher.describe(sessionId), /只输出要发的正文/u);
    if (peer === group) assert.equal(groupGuide({ agent }), '');
    else assert.equal(fx.dispatcher.privatePrompt(sessionId), '');
    agent.session.ownEvents = () => active('fixture-reactive-request');
    assert.equal(fx.dispatcher.isProactiveTurn(sessionId), false);
    if (peer === group) assert.match(groupGuide({ agent }), /yuyu_group_send/u);
    else assert.match(fx.dispatcher.privatePrompt(sessionId), /yuyu_private_send/u);
  }
});

test('dynamics baseline suppresses history and retries only the unavailable opt-in destination', async t => {
  const { ledger, dataDir } = fixture(t);
  let stamp = at, destinations = [owner], rows = [{ id: '101', text: 'fixture baseline' }];
  const now = () => stamp;
  const { dispatcher: dispatch } = dispatcher(ledger, { now });
  const build = () => createBiliDynamics({ dataDir, now, config: () => DEFAULT_BILI_BRIDGE, enabled: () => true,
    biliApi: { async fetchMyDynamics() { return { ok: true, items: rows }; } }, targets: () => destinations,
    dispatch: event => dispatch.dispatchProactive(event) });
  const sync = build();
  assert.equal((await sync.poll()).pushed, 0);
  stamp += 3 * minute;
  rows = [...rows, { id: '102', text: 'fixture public update' }, { id: '103', private: true, text: 'fixture hidden' }];
  assert.equal((await sync.poll()).pushed, 1);
  assert.match(outboundTexts(ledger, `proactive:bili-dynamic:102:${owner.chatId}`).join('\n'), /https:\/\/www\.bilibili\.com\/opus\/102/u);
  assert.deepEqual(outboundTexts(ledger, `proactive:bili-dynamic:102:${group.chatId}`), []);
  destinations = [owner, { ...group, replying: false }];
  rows.push({ id: '104', text: 'fixture video update', bvid: 'BV0000000002' }, { id: '105', text: 'traceback fixture' });
  stamp += 3 * minute;
  assert.equal((await sync.poll()).pendingCount, 1);
  destinations = [owner, group];
  const restarted = build();
  stamp += 3 * minute;
  assert.equal((await restarted.poll()).pushed, 1);
  assert.match(outboundTexts(ledger, `proactive:bili-dynamic:104:${group.chatId}`).join('\n'), /https:\/\/www\.bilibili\.com\/video\/BV0000000002/u);
  assert.equal((await restarted.poll({ force: true })).pushed, 0);
  assert.equal(ledger.db.prepare('SELECT COUNT(*) AS n FROM inbox').get().n, 3);
});

const scored = { bvid: 'BV0000000011', title: 'fixture public video', score: 15 };
const favorite = { bvid: 'BV0000000012', title: 'fixture favorite', score: 1, favorite: true };
test('share filters blocked, low-score and private videos and reloads the seven-day BV dedupe', async t => {
  const files = fixture(t);
  let stamp = at;
  const now = () => stamp;
  const { dispatcher: dispatch } = dispatcher(files.ledger, { now, final: () => '<think>fixture hidden</think>fixture recommendation' });
  const biliFeed = { publicVideos: async () => [scored, favorite,
    { bvid: 'BV0000000013', score: 20, text: 'traceback fixture' }, { bvid: 'BV0000000014', score: 20, public: false },
    { bvid: 'BV0000000015', score: 12, title: 'fixture lower score' }] };
  const build = () => createBiliShare({ ...files, now, biliFeed, config: () => DEFAULT_BILI_BRIDGE,
    dispatch: event => dispatch.dispatchProactive(event) });
  const share = build();
  assert.equal((await share.select(owner)).bvid, scored.bvid);
  assert.equal((await share.send(owner, bjDateKey(stamp))).accepted, true);
  const eventId = `proactive:bili-share:${bjDateKey(stamp)}:${scored.bvid}:${owner.chatId}`;
  assert.equal(outboundTexts(files.ledger, eventId).join('\n'), `fixture recommendation\nhttps://www.bilibili.com/video/${scored.bvid}`);
  const journal = path.join(files.dataDir, 'proactive-bili-share.json');
  assert.equal(share.status().pendingCount, 1);
  assert.equal(share.status().sharedCount, 0);
  assert.equal((await share.send(owner, bjDateKey(stamp))).reason, 'delivery-in-flight');
  settle(files.ledger, eventId, owner, 'confirmed', stamp);
  await share.reconcile();
  assert.equal(JSON.parse(readFileSync(journal, 'utf8')).shared[0].bvid, scored.bvid);
  unlinkSync(journal);
  stamp += 6 * day;
  const restarted = build();
  assert.equal((await restarted.select(owner)).bvid, favorite.bvid);
  assert.equal((await restarted.send(owner, bjDateKey(stamp))).accepted, true);
  stamp += day;
  assert.equal((await restarted.select(owner)).bvid, scored.bvid);
});

test('a failed share cools the destination and leaves that BV eligible for a later attempt', async t => {
  const files = fixture(t);
  let stamp = at;
  const now = () => stamp;
  const base = dispatcher(files.ledger, { now });
  const share = createBiliShare({ ...files, now, config: () => DEFAULT_BILI_BRIDGE,
    biliFeed: { publicVideos: async () => [scored, favorite] }, dispatch: event => base.dispatcher.dispatchProactive(event) });
  const date = bjDateKey(stamp);
  const first = await share.send(owner, date);
  settle(files.ledger, first.eventId, owner, 'failed', stamp);
  assert.equal(files.ledger.proactiveOutcomeStatus(first.eventId), 'failed');
  assert.deepEqual(files.ledger.proactiveFailureMetrics(accountId, generation, 'private', owner.chatId, at),
    { count: 1, lastFailedAt: stamp });
  assert.equal(share.status().sharedCount, 0);
  assert.equal((await share.select(owner)).bvid, scored.bvid);
  for (let tick = 0; tick < 4; tick++) {
    stamp += 15_000;
    assert.equal((await share.send(owner, date)).reason, 'failure-cooldown');
  }
  assert.equal(base.calls.length, 1);
  stamp = at + 15 * minute;
  const retry = await share.send(owner, date);
  assert.equal(retry.eventId, `${first.eventId}:retry-2`);
  assert.equal(retry.deliveryStatus, 'in-flight');
  assert.equal(base.calls.length, 2);
});

test('dynamics rechecks off-page pending rows, distinguishes withdrawal from transient errors and expires old rows', async t => {
  const { dataDir } = fixture(t);
  let stamp = at, open = false, rows = [];
  const ids = Array.from({ length: 5 }, (_, i) => `10000000000${i}`);
  const checks = [], sends = [];
  let transient = true;
  const make = () => createBiliDynamics({ dataDir, now: () => stamp, maxBackfillMs: 5 * minute,
    config: () => DEFAULT_BILI_BRIDGE, enabled: () => true, targets: () => [{ ...owner, replying: open }],
    biliApi: { fetchMyDynamics: async () => ({ ok: true, items: rows }), async fetchDynamicDetail(id) {
      checks.push(id);
      if (id === ids[0] && transient) return { ok: false, transient: true };
      if (id === ids[1]) return { ok: false, retracted: true };
      return { ok: true, item: { id, text: 'fixture detail confirmed public' } };
    } },
    dispatch: async event => { sends.push(event); return { accepted: true }; },
  });
  const dynamics = make();
  await dynamics.poll({ force: true });
  rows = ids.map((id, i) => ({ id, at: i === 4 ? at - 6 * minute : at / 1000, text: 'fixture public dynamic' }));
  assert.equal((await dynamics.poll({ force: true })).pendingCount, 5);
  rows = [];
  open = true;
  stamp += minute;
  const first = await make().poll({ force: true });
  assert.equal(checks.length, 3);
  assert.equal(first.terminated.expired, 1);
  assert.equal(first.terminated.retracted, 1);
  assert.equal(first.pendingCount, 2);
  transient = false;
  stamp += minute;
  const finished = await make().poll({ force: true });
  assert.equal(finished.pendingCount, 0);
  assert.equal(sends.length, 3);
  assert.ok(sends.every(event => event.directText.includes('fixture detail confirmed public')));
  assert.ok(!sends.some(event => event.eventId.includes(ids[1]) || event.eventId.includes(ids[4])));
});

test('a queued dynamic waits for delivery and retries confirmed failures only up to three attempts', async t => {
  const { ledger, dataDir } = fixture(t);
  let stamp = at, rows = [];
  const id = '200000000001';
  const now = () => stamp;
  const { dispatcher: base } = dispatcher(ledger, { now });
  const make = () => createBiliDynamics({ ledger, dataDir, now, config: () => DEFAULT_BILI_BRIDGE, enabled: () => true,
    targets: () => [owner], biliApi: { fetchMyDynamics: async () => ({ ok: true, items: rows }) },
    dispatch: event => base.dispatchProactive(event) });
  const dynamics = make();
  await dynamics.poll({ force: true });
  rows = [{ id, text: 'fixture delivery', at }];
  const eventId = `proactive:bili-dynamic:${id}:${owner.chatId}`;
  for (const attempt of [1, 2, 3]) {
    const current = make();
    const queued = await current.poll({ force: true });
    assert.equal(queued.pushed, 1);
    assert.equal(queued.pendingCount, 1);
    assert.equal((await current.poll({ force: true })).pushed, 0);
    settle(ledger, attempt === 1 ? eventId : `${eventId}:retry-${attempt}`, owner, 'failed', stamp);
    stamp += minute;
  }
  const restarted = make();
  const finished = await restarted.poll({ force: true });
  assert.equal(finished.pendingCount, 0);
  assert.equal(finished.terminated.failed, 1);
  assert.equal((await restarted.poll({ force: true })).pushed, 0);
});

test('a large dynamic backlog remains durable and expires even while the B station API is unavailable', async t => {
  const { dataDir } = fixture(t);
  let stamp = at, rows = [], unavailable = false;
  const make = () => createBiliDynamics({ dataDir, now: () => stamp, maxBackfillMs: minute,
    config: () => DEFAULT_BILI_BRIDGE, enabled: () => true, targets: () => [{ ...owner, replying: false }],
    biliApi: { fetchMyDynamics: async () => unavailable ? { ok: false } : { ok: true, items: rows } },
    dispatch: () => assert.fail('the only target has disabled replies'),
  });
  const dynamics = make();
  await dynamics.poll({ force: true });
  rows = Array.from({ length: 510 }, (_, i) => ({ id: String(400000000000 + i), text: 'fixture public backlog', at }));
  const pending = await dynamics.poll({ force: true });
  assert.equal(pending.pendingCount, 510);
  const restarted = make();
  await restarted.load();
  assert.equal(restarted.status().pendingCount, 510);
  stamp += 2 * minute;
  unavailable = true;
  const result = await restarted.poll({ force: true });
  assert.equal(result.pendingCount, 0);
  assert.equal(result.terminated.expired, 510);
  unavailable = false;
  assert.equal((await restarted.poll({ force: true })).pendingCount, 0);
});

test('Shanghai time supports overnight and daytime quiet windows and group opt-in', () => {
  const time = hm => Date.parse(`2026-04-01T${hm}:00+08:00`);
  assert.equal(bjDateKey(time('00:01')), '2026-04-01');
  assert.equal(bjMinutesOfDay(time('08:30')), 510);
  for (const [hm, quiet] of [['23:29', false], ['23:30', true], ['00:00', true], ['08:29', true], ['08:30', false]]) {
    assert.equal(inQuietWindow(time(hm), '23:30', '08:30'), quiet);
  }
  assert.equal(inQuietWindow(time('12:00'), '12:00', '13:00'), true);
  assert.equal(inQuietWindow(time('13:00'), '12:00', '13:00'), false);
  for (const proactiveKind of ['bili-dynamic', 'bili-share', 'owner-outreach']) {
    assert.equal(permitsProactive({ ...label(group), proactiveKind }, group, DEFAULT_PROACTIVE, DEFAULT_BILI_BRIDGE, at), false);
  }
});

test('coordinator shares a durable owner cap, enforces idle and unanswered streak, and accepts a genuine inbound reset', async t => {
  const files = fixture(t);
  let stamp = at;
  let settings = { ...DEFAULT_PROACTIVE, minIdleMinutes: 30 };
  const now = () => stamp;
  const base = dispatcher(files.ledger, { now });
  const dispatch = event => base.dispatcher.dispatchProactive(event);
  const biliConfig = () => ({ ...DEFAULT_BILI_BRIDGE, shareAllowedGroups: [group.chatId] });
  const biliShare = createBiliShare({ ...files, dispatch, now, config: biliConfig, biliFeed: { publicVideos: async () => [scored, favorite] } });
  const biliDynamics = { status: () => ({}), load() {}, poll() {} };
  const bindingKey = createHash('sha256').update(JSON.stringify([accountId, generation, 'private', owner.chatId])).digest('hex');
  files.ledger.recordClosure({ bindingKey, ...label(owner), closedAt: at - day,
    nextOpening: 'fixture next opening', summary: 'fixture summary' });
  const build = () => createProactiveOutreach({ ...files, dispatch, now, config: () => settings, biliConfig, biliDynamics, biliShare,
    chats: () => [owner, group], closureMaterial: peer => base.dispatcher.proactiveClosure(peer) });
  const outreach = build();
  assert.equal((await outreach.triggerOutreach()).accepted, true);
  assert.match(base.calls[0].text, /fixture next opening/);
  assert.match(base.calls[0].text, /fixture public video/);
  assert.equal((await outreach.triggerOutreach()).reason, 'owner-idle');
  assert.equal((await outreach.triggerShare()).accepted, 1, 'group has a separate share budget');
  stamp += 30 * minute;
  assert.equal((await outreach.triggerShare()).accepted, 1, 'owner share consumes the same owner budget as outreach');
  assert.equal((await outreach.triggerOutreach()).reason, 'owner-daily-cap');
  const restarted = build();
  await restarted.load();
  assert.equal(restarted.status().dailyOwnerCount, 2);
  stamp += day;
  assert.equal((await restarted.triggerOutreach()).reason, 'owner-unanswered');
  files.ledger.receive([inbound('fixture-owner-resumes', owner, stamp)]);
  assert.equal(restarted.status().unansweredStreak, 0);
  assert.equal((await restarted.triggerOutreach()).reason, 'owner-idle');
  stamp += 30 * minute;
  settings = { ...settings, paused: true };
  assert.equal((await restarted.triggerOutreach()).reason, 'paused-or-disabled');
  settings = { ...settings, paused: false };
  assert.equal((await restarted.triggerOutreach()).accepted, true);
});

test('a proactive skip sets a cooldown without spending quota or an unanswered turn', async t => {
  const files = fixture(t);
  const base = dispatcher(files.ledger, { final: () => '[SKIP]' });
  const dispatch = event => base.dispatcher.dispatchProactive(event);
  const biliConfig = () => DEFAULT_BILI_BRIDGE;
  const biliShare = createBiliShare({ ...files, dispatch, config: biliConfig, now: () => at, biliFeed: { publicVideos: async () => [] } });
  const build = closureMaterial => createProactiveOutreach({ ...files, dispatch, now: () => at, config: () => DEFAULT_PROACTIVE,
    biliConfig, biliDynamics: { status: () => ({}) }, biliShare, chats: () => [owner], closureMaterial });
  assert.equal((await build(() => null).triggerOutreach()).reason, 'no-material');
  const outreach = build(() => ({ text: 'fixture next topic' }));
  assert.equal((await outreach.triggerOutreach()).skipped, true);
  assert.equal(outreach.status().dailyOwnerCount, 0);
  assert.equal(outreach.status().unansweredStreak, 0);
  assert.equal((await outreach.triggerOutreach()).reason, 'cooldown');
});

test('owner outreach uses durable slots, backs off across restarts and stops on the third failure', async t => {
  const files = fixture(t);
  let stamp = at;
  const now = () => stamp;
  const base = dispatcher(files.ledger, { now });
  const dispatch = event => base.dispatcher.dispatchProactive(event);
  const biliConfig = () => ({ ...DEFAULT_BILI_BRIDGE, shareEnabled: false });
  const biliShare = createBiliShare({ ...files, dispatch, now, config: biliConfig, biliFeed: { publicVideos: async () => [] } });
  const make = () => createProactiveOutreach({ ...files, dispatch, now, config: () => DEFAULT_PROACTIVE,
    biliConfig, biliDynamics: { status: () => ({}) }, biliShare, chats: () => [owner], closureMaterial: () => ({ text: 'fixture topic' }) });
  for (const [index, cooldownMinutes] of [15, 60, 180].entries()) {
    const outreach = make();
    const result = await outreach.triggerOutreach();
    assert.match(result.eventId, new RegExp(`^proactive:owner-outreach:${bjDateKey(stamp)}:${index + 1}:`));
    settle(files.ledger, result.eventId, owner, 'failed', stamp);
    assert.equal(outreach.status().confirmedCount, 0);
    assert.equal(outreach.status().failedCount, index + 1);
    assert.equal(outreach.status().lastFailureCooldownMs, cooldownMinutes * minute);
    stamp += 15_000;
    assert.equal((await make().triggerOutreach()).reason, index === 2 ? 'failure-daily-cap' : 'failure-cooldown');
    stamp += cooldownMinutes * minute - 15_000;
  }
  assert.equal((await make().triggerOutreach()).reason, 'failure-daily-cap');
  files.ledger.receive([inbound('fixture-owner-new-message', owner, stamp)]);
  assert.equal(make().status().failedCount, 0);
  assert.equal(make().status().lastFailureCooldownMs, 0);
  assert.equal(make().status().dailyFailedCount, 3);
  assert.equal(base.calls.length, 3);
});

test('all proactive previews use the candidate and target checks without writes, model calls or dispatch', async t => {
  const files = fixture(t);
  const { ledger, dataDir } = files;
  const dispatch = t.mock.fn(() => { throw new Error('preview must not dispatch'); });
  const peer = { ...owner, displayName: '合成主人会话' };
  const now = () => at;
  const biliConfig = () => DEFAULT_BILI_BRIDGE;
  const biliShare = createBiliShare({ ...files, dispatch, now, config: biliConfig, biliFeed: { publicVideos: async () => [scored] } });
  let rows = [];
  const biliDynamics = createBiliDynamics({ dataDir, dispatch, now, ledger, config: biliConfig, enabled: () => true,
    targets: () => [peer], biliApi: { fetchMyDynamics: async () => ({ ok: true, items: rows }) } });
  await biliDynamics.poll({ force: true });
  rows = [{ id: '300000000001', text: 'fixture dynamic candidate' }];
  const closureMaterial = t.mock.fn((_peer, options) => {
    assert.equal(options.readOnly, true);
    return { text: 'fixture closure candidate' };
  });
  const outreach = createProactiveOutreach({ ...files, dispatch, now, config: () => DEFAULT_PROACTIVE,
    biliConfig, biliDynamics, biliShare, chats: () => [peer], closureMaterial });
  const stateFiles = () => readdirSync(dataDir).filter(file => file.endsWith('.json')).map(file => [file, readFileSync(path.join(dataDir, file), 'utf8')]);
  const bindingKey = createHash('sha256').update(JSON.stringify([accountId, generation, peer.chatType, peer.chatId])).digest('hex');
  ledger.recordClosure({ bindingKey, ...label(peer), closedAt: at - minute, nextOpening: 'fixture stale closure', summary: 'fixture summary' });
  const stale = dispatcher(ledger, { now, boundary: { revision: 'fixture-current' } });
  const prior = stateFiles();
  const changes = ledger.db.prepare('SELECT total_changes() AS n').get().n;
  assert.equal(stale.dispatcher.proactiveClosure(peer, { readOnly: true }), null);
  assert.ok(ledger.getClosure(bindingKey));
  for (const [op, text] of [['previewDynamics', 'fixture dynamic candidate'], ['previewShare', scored.title],
    ['previewOutreach', 'fixture closure candidate']]) {
    const result = await outreach[op]();
    assert.ok(result.candidates.some(item => item.text.includes(text) && item.source));
    assert.deepEqual(result.targets, [{ name: peer.displayName, chatType: 'private' }]);
  }
  assert.equal(dispatch.mock.callCount(), 0);
  assert.equal(ledger.db.prepare('SELECT total_changes() AS n').get().n, changes);
  assert.deepEqual(stateFiles(), prior);
});

test('management proactive route accepts preview operations and rejects extra scope or stopped writes', async t => {
  const calls = [];
  const service = { proactiveAdmin(op) {
    calls.push(op);
    if (op === 'triggerOutreach') throw new Error('fixture runtime paused');
    return { op };
  } };
  const server = createServer(managementHandler(service));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const request = body => fetch(`http://127.0.0.1:${server.address().port}`, { method: 'POST',
    headers: { 'x-yuyu-management': '1', 'content-type': 'application/json' }, body: JSON.stringify({ action: 'proactive', ...body }) });
  const allowed = ['status', 'pollDynamics', 'triggerShare', 'previewDynamics', 'previewShare', 'previewOutreach'];
  for (const op of allowed) assert.equal((await request({ values: { op } })).status, 200);
  for (const input of [{ values: { op: 'triggerOutreach' } }, { values: { op: 'other' } },
    { values: { op: 'status', extra: true } }, { values: { op: 'previewShare', chatId: 'fixture' } },
    { values: { op: 'status' }, query: 'fixture' }, { values: null }]) {
    assert.equal((await request(input)).status, 400);
  }
  assert.deepEqual(calls, [...allowed, 'triggerOutreach']);
});

test('host applies proactive settings live and rejects manual sends for a paused bridge', async t => {
  const { dataDir } = fixture(t);
  const configDir = path.join(dataDir, 'yuyu-v3');
  mkdirSync(configDir);
  const configFile = path.join(configDir, 'bridge.local.json');
  writeFileSync(configFile, JSON.stringify({ version: 1, mode: 'test-private', paused: true, ...binding,
    pythonPath: 'C:/fixture/python.exe', dbRoot: 'C:/fixture/data', accountDirectory: 'fixture-account-dir', keysFile: 'C:/fixture/keys.json',
    peers: [{ ...owner, displayName: 'fixture owner', alias: 'fixture owner', focusPolicy: 'background-only' }] }));
  const cleanup = [];
  let service;
  try {
    await applyHost({ dshHomePath: (...parts) => path.join(dataDir, ...parts),
      workspaceRegistry: { create: async directory => ({ id: 'fixture-workspace', path: directory }) },
      effect: install => cleanup.push(install()), provide: (name, value) => { if (name === 'yuyu') service = value; },
      get: () => null, on() {} });
    assert.equal(service.managementSnapshot().proactive.active, false);
    assert.equal(service.managementSnapshot().capabilities.proactive.threadFollowupEnabled,false);
    const result = await service.configure({ proactive: { paused: true, dailyOwnerCap: 3, threadFollowupEnabled: true }, biliBridge: { includeLink: false } });
    assert.equal(result.restarted, false);
    assert.equal(result.proactive.paused, true);
    const saved = JSON.parse(readFileSync(configFile, 'utf8'));
    assert.equal(saved.proactive.dailyOwnerCap, 3);
    assert.equal(saved.proactive.threadFollowupEnabled,true);
    assert.equal(service.managementSnapshot().capabilities.proactive.threadFollowupEnabled,true);
    assert.equal(saved.biliBridge.includeLink, false);
    assert.throws(() => service.proactiveAdmin('triggerShare'), /暂停或未就绪/);
  } finally {
    for (const close of cleanup.reverse()) await close();
  }
});

test('提醒气泡未结束为 in-flight，部分确认后过期为 partial', context => {
  const { ledger } = fixture(context);
  const event = synthetic('reminder:partial', owner, at, 'owner-reminder');
  ledger.receiveProactive(event, at);
  outbox(ledger, event.eventId, ['时间到了', '记得开会'], at + minute);
  settle(ledger, event.eventId, owner, 'confirmed', at);
  assert.equal(ledger.proactiveOutcomeStatus(event.eventId), 'in-flight');
  ledger.recover(at + minute);
  assert.equal(ledger.proactiveOutcomeStatus(event.eventId), 'partial');
});

test('proactive owner status avoids quadratic scans and counts multi-bubble confirmed deliveries accurately', async t => {
  const { ledger, dataDir } = fixture(t);
  ledger.receive([inbound('wxdb:regular', owner, at - 60_000, 'fixture inbound')], at - 60_000);
  outbox(ledger, 'wxdb:regular', ['fixture reply']);
  settle(ledger, 'wxdb:regular', owner, 'confirmed', at - 50_000);

  const shareFull = synthetic('bili-share:2026-04-01:full', owner, at + 1000, 'bili-share');
  ledger.receiveProactive(shareFull, at + 1000);
  outbox(ledger, shareFull.eventId, ['bubble 1', 'bubble 2']);
  settle(ledger, shareFull.eventId, owner, 'confirmed', at + 1000);
  settle(ledger, shareFull.eventId, owner, 'confirmed', at + 2000);

  const outreachDynamic = synthetic('bili-dynamic:2026-04-01:dyn', owner, at + 3000, 'bili-dynamic');
  ledger.receiveProactive(outreachDynamic, at + 3000);
  outbox(ledger, outreachDynamic.eventId, ['dynamic bubble']);
  settle(ledger, outreachDynamic.eventId, owner, 'confirmed', at + 3000);

  const sharePartial = synthetic('bili-share:2026-04-01:partial', owner, at + 4000, 'bili-share');
  ledger.receiveProactive(sharePartial, at + 4000);
  outbox(ledger, sharePartial.eventId, ['part 1', 'part 2']);
  settle(ledger, sharePartial.eventId, owner, 'confirmed', at + 4000);

  const outreachPending = synthetic('owner-outreach:2026-04-01:pending', owner, at + 5000, 'owner-outreach');
  ledger.receiveProactive(outreachPending, at + 5000);
  ledger.db.prepare('INSERT INTO event_work(event_id,session_id,request_id,created_at,expires_at) VALUES (?,?,?,?,?)')
    .run(outreachPending.eventId, 'fixture-session', 'req-pending', at + 5000, at + day);

  const plans = [];
  const rawPrepare = ledger.db.prepare.bind(ledger.db);
  ledger.db.prepare = sql => {
    const stmt = rawPrepare(sql);
    const origGet = stmt.get.bind(stmt);
    stmt.get = (...args) => {
      if (!sql.trimStart().startsWith('EXPLAIN')) {
        const explain = rawPrepare(`EXPLAIN QUERY PLAN ${sql}`).all(...args);
        plans.push({ sql, detail: explain.map(row => row.detail) });
      }
      return origGet(...args);
    };
    return stmt;
  };
  t.after(() => { ledger.db.prepare = rawPrepare; });
  const outreach = createProactiveOutreach({
    dataDir, ledger, accountId, generation, chats: () => [owner],
    config: () => ({ ...DEFAULT_PROACTIVE, dailyOwnerCap: 5, maxUnansweredStreak: 5, minIdleMinutes: 30 }),
    biliConfig: () => DEFAULT_BILI_BRIDGE, dispatch: async () => ({ skipped: true }),
    biliDynamics: { async load() {}, status: () => ({}), async poll() { return { ok: true }; }, preview: () => ({ candidates: [] }) },
    biliShare: { async load() {}, async reconcile() {}, status: () => ({}), async send() { return { skipped: true }; }, async select() { return null; }, async preview() { return { candidates: [] }; } },
    now: () => at + 40 * minute,
  });
  await outreach.load();
  const status = outreach.status();
  assert.equal(status.confirmedCount, 1);
  assert.equal(status.dailyOwnerCount, 2);
  await outreach.triggerOutreach();
  assert.ok(plans.length >= 6);
  for (const { sql, detail } of plans) {
    assert.equal(detail.some(line => /CORRELATED SCALAR SUBQUERY|\bSCAN (?:o|outbox|inbox)\b/u.test(line)), false,
      `Expected indexed plan for SQL:\n${sql}\nGot:\n${detail.join('\n')}`);
  }
});

test('换主后重发现只问候新主人，冲突、过期回调和旧提醒均被拦截',async t=>{
  const files=fixture(t);
  const {ChatRegistry}=await import('../src/delivery/chat-registry.js');
  const {createOwnerRemindersStore}=await import('../src/harness/owner-reminders.js');
  const reminders=createOwnerRemindersStore(files.ledger.db);
  const seed=(...ids)=>new ChatRegistry({...files,seeds:ids.map(chatId=>({...owner,chatId}))});
  let registry=seed('A');
  const sent=[], stub={status:()=>({}),poll:async()=>({})};
  reminders.create({accountId,chatId:'A',text:'回家',inMinutes:10});
  const out=createProactiveOutreach({...files,now:()=>Date.parse('2026-12-12T08:45:00+08:00'),
    config:()=>DEFAULT_PROACTIVE,biliConfig:()=>({...DEFAULT_BILI_BRIDGE,enabled:false}),
    chats:()=>registry.list(),biliDynamics:stub,biliShare:stub,reminders,
    dispatch:async event=>{sent.push(event);return {accepted:true};}});
  await out.triggerMorningGreeting();
  registry=seed('B');
  registry.upsertDiscovered([{chatType:'private',chatId:'A',displayName:'A'}]);
  assert.equal(sent[0].canAttempt(),false);
  assert.equal(reminders.list({accountId,chatId:'A'}).pending.length,0);
  assert.equal(reminders.list({accountId,chatId:'B'}).pending.length,0);
  await out.tick();
  assert.deepEqual(sent.map(e=>e.chatId),['A','B']);
  registry=seed('A','B');
  assert.equal(out.status().ownerConflict,true);
  await out.triggerEveningGreeting();
  await out.triggerOutreach();
  assert.equal(sent.length,2);
});

for (const stage of ['claim','executing','recheck']) test('关闭长期记忆仍校验提醒证据 '+stage,async t=>{
  const {ledger}=fixture(t), request=await transport(t,ledger,{boundary:null});
  const source={...inbound('wxdb:origin'),sourceCursor:JSON.stringify({shard:'s',localId:1})};
  ledger.receive([source]);
  const event={...synthetic('reminder:test',owner,at,'owner-reminder'),sourceIds:[source.eventId]};
  ledger.receiveProactive(event);
  const [commandId]=outbox(ledger,event.eventId);
  const revoke=()=>ledger.db.prepare("UPDATE inbox SET payload=json_set(payload,'$.kind','revoked') WHERE event_id=?").run(source.eventId);
  if(stage==='claim')revoke();
  const {command}=await request('claim');
  if(stage==='claim')return assert.equal(command,null);
  assert.equal(command.memorySources[0].sourceEventId,source.eventId);
  const args={commandId,leaseId:command.leaseId};
  if(stage==='executing')revoke();
  const begin=await request('executing',args);
  if(stage==='executing')return assert.equal(begin.executing,false);
  assert.equal(begin.executing,true);
  args.recheck=true;
  assert.equal((await request('executing',args)).executing,true);
  revoke();
  const denied=await request('executing',args);
  assert.equal(denied.cancelled,true);
  assert.equal(denied.executing,false);
  await request('receipts',{receipt:{...args,status:'failed',code:'blocked:authorization-revoked'}});
  assert.equal(ledger.status(commandId).status,'failed');
});

test('已执行未证实的系统告警过期后相同 alertKey 不再点击',async t=>{
  const fx=fixture(t),{ledger}=fx;
  const outreach=createProactiveOutreach({...fx,now:()=>at,chats:()=>[owner],config:()=>({...DEFAULT_PROACTIVE,systemAlertsEnabled:true}),
    biliConfig:()=>DEFAULT_BILI_BRIDGE,dispatch:async ({eventId})=>{
      ledger.receiveProactive({...synthetic('alert',owner,at,'system-alert'),eventId,sourceCursor:eventId});
      outbox(ledger,eventId);
      return {accepted:true,eventId};
    }});
  const send=()=>outreach.notifyOwnerAlert({alertKey:'once',level:3});
  const {eventId}=await send();
  settle(ledger,eventId,owner,'unknown',at);
  ledger.recover(at+2*day);
  assert.equal(ledger.db.prepare('SELECT status FROM outbox').get().status,'expired');
  assert.equal((await send()).unverified,true);
  for(const table of ['inbox','outbox'])assert.equal(ledger.db.prepare('SELECT count(*) n FROM '+table).get().n,1);
});

test('主人提醒点击未知过期后仍待核对',t=>{
  const {ledger}=fixture(t),event=synthetic('reminder:unknown',owner,at,'owner-reminder');
  ledger.receiveProactive(event);
  outbox(ledger,event.eventId);
  settle(ledger,event.eventId,owner,'unknown',at);
  ledger.recover(at+2*day);
  assert.equal(ledger.proactiveOutcomeStatus(event.eventId),'unknown');
});

test('复核租约、回应开关、主动权限与记忆策略时不提前覆盖执行行',async t=>{
  const {ledger}=fixture(t);
  let allow=true,replying=true,valid=true,pruned=0;
  const request=await transport(t,ledger,{registry:{list:()=>[owner],get:()=>({...owner,replying})},canSendProactive:()=>allow,
    boundary:{canReply:()=>valid,dependencies:()=>[],prune:()=>{pruned++;return [];}}});
  const event=synthetic('recheck');
  ledger.receiveProactive(event);
  const [commandId]=outbox(ledger,event.eventId);
  const {leaseId}=(await request('claim')).command;
  await request('executing',{commandId,leaseId});
  const check=(lease=leaseId)=>request('executing',{commandId,leaseId:lease,recheck:true});
  assert.equal((await check('wrong')).cancelled,true);
  replying=false;
  assert.equal((await check()).reason,'replying-disabled');
  replying=true;allow=false;
  assert.equal((await check()).reason,'proactive-disabled');
  allow=true;valid=false;
  const before=pruned;
  assert.equal((await check()).reason,'memory-policy-changed');
  assert.equal(pruned,before+1);
  assert.equal(ledger.status(commandId).status,'executing');
});

test('动态按目标跳过免打扰，不改变预览队列，恢复后不补推', async t => {
  const { ChatRegistry } = await import('../src/delivery/chat-registry.js');
  const { ledger, dataDir } = fixture(t);
  new ChatRegistry({ ledger, ...binding, seeds: [owner, group] });
  let stamp = at;
  const rows = [], sent = [];
  const sync = createBiliDynamics({ ...binding, ledger, dataDir, now: () => stamp, enabled: () => true,
    config: () => DEFAULT_BILI_BRIDGE, targets: () => [owner, group],
    biliApi: { fetchMyDynamics: async () => ({ ok: true, items: rows }) },
    dispatch: async request => { sent.push(request.chatId); return { deliveryStatus: 'confirmed', accepted: true }; } });
  await sync.poll({ force: true });
  ledger.receive([inbound('wxdb:quiet', owner, at, '两小时别找我')], at);
  stamp += minute;
  rows.push({ id: '22', text: '新动态' });
  const before = sync.status();
  assert.deepEqual((await sync.preview()).candidates[0].targets.map(x => x.chatType), ['group']);
  assert.deepEqual(sync.status(), before);
  await sync.poll({ force: true });
  stamp += 121 * minute;
  await sync.poll({ force: true });
  assert.deepEqual(sent, [group.chatId]);
  rows.push({ id: '23', text: '新的话题' });
  await sync.poll({ force: true });
  assert.deepEqual(sent, [group.chatId, owner.chatId, group.chatId]);
});

test('模型生成和异步复核期间新增禁令均阻止主动夹带，普通问候保留', async t => {
  const { ChatRegistry } = await import('../src/delivery/chat-registry.js');
  for (const phase of ['model', 'verify']) {
    const { ledger } = fixture(t);
    new ChatRegistry({ ledger, ...binding, seeds: [owner] });
    const ban = () => ledger.receive([inbound('wxdb:ban', owner, at, '别给我推视频了')], at);
    const fx = dispatcher(ledger, { final: () => { if (phase === 'model') ban(); return '看看这个视频'; } });
    const result = await fx.dispatcher.dispatchProactive({ ...label(owner), eventId: 'proactive:check', proactiveKind: 'owner-outreach',
      promptText: '来聊天', verifyBeforeEnqueue: async () => { if (phase === 'verify') ban(); return { ok: true }; } });
    assert.equal(result.reason, 'channel-ban');
    assert.deepEqual(outboundTexts(ledger, 'proactive:check'), []);
    const normal = await fx.dispatcher.dispatchProactive({ ...label(owner), eventId: 'proactive:hello',
      proactiveKind: 'morning-greeting', directText: '早上好' });
    assert.equal(normal.accepted, true);
  }
});

test('B 站动态和分享在 unknown、partial 和授权后失败时均不另建重试，重启仍去重', async t=>{
  for(const status of ['unknown','partial','executed-failure']){
    for(const isShare of [true,false]){
      const files=fixture(t), {ledger}=files;
      let stamp=at;
      const now=()=>stamp, rows=[], sent=[];
      const dispatch=async e=>{
        sent.push(e.eventId);
        ledger.receiveProactive({...synthetic(e.eventId.slice(10),owner,at,e.proactiveKind),sharedBvid:scored.bvid},stamp);
        outbox(ledger,e.eventId,status==='partial'?['第一条','第二条']:['第一条'],at+minute);
        return {accepted:true,deliveryStatus:'in-flight'};
      };
      const build=()=>isShare?createBiliShare({...files,now,dispatch,config:()=>DEFAULT_BILI_BRIDGE,
        biliFeed:{publicVideos:async()=>[scored]}}):createBiliDynamics({...files,now,dispatch,config:()=>DEFAULT_BILI_BRIDGE,
        enabled:()=>true,targets:()=>[owner],biliApi:{fetchMyDynamics:async()=>({ok:true,items:rows})}});
      const initial=build();
      if(isShare)await initial.send(owner,bjDateKey(at));
      else{
        await initial.poll({force:true});
        rows.push({id:'201',text:'动态正文',at});
        await initial.poll({force:true});
      }
      assert.equal(sent.length,1);
      if(status==='executed-failure'){
        const cmd=ledger.claim(accountId,stamp);
        ledger.executing(cmd.command_id,cmd.lease_id,stamp);
        ledger.result({commandId:cmd.command_id,leaseId:cmd.lease_id,status:'failed'},stamp);
      }else settle(ledger,sent[0],owner,status==='partial'?'confirmed':'unknown',stamp);
      stamp+=60*minute;
      ledger.recover(stamp);
      assert.equal(ledger.proactiveOutcomeStatus(sent[0]),status==='partial'?'partial':'unknown');
      assert.equal(ledger.proactiveFailureMetrics(accountId,generation,'private',owner.chatId,at).count,0);
      const restarted=build();
      if(isShare){
        for(const date of [bjDateKey(stamp),bjDateKey(stamp+=31*day)]){
          assert.equal(await restarted.select(owner),null);
          assert.deepEqual((await restarted.peekCandidates(owner,date)).entries,[]);
          assert.equal((await restarted.send(owner,date)).skipped,true);
          assert.equal((await restarted.sendSelected(owner,date,scored.bvid)).skipped,true);
          assert.equal(restarted.status().sharedCount,0);
        }
      }else{
        for(let i=0;i<3;i++)assert.equal((await restarted.poll({force:true})).pushed,0);
        const share=createBiliShare({...files,now,dispatch,config:()=>DEFAULT_BILI_BRIDGE,biliFeed:{publicVideos:async()=>[scored]}});
        assert.equal(await share.select(owner),null);
      }
      assert.equal(sent.length,1);
      assert.equal(ledger.db.prepare("SELECT count(*) n FROM inbox WHERE event_id LIKE '%:retry-%'").get().n,0);
    }
  }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { Ledger } from '../src/delivery/ledger.js';
import { WechatMemoryBoundary } from '../src/adapters/wechat/memory-boundary.js';
import { createTransportServer } from '../src/delivery/transport-server.js';
import { IdentityService } from '../src/core/identity.js';
import { MemoryPolicy } from '../src/core/policy.js';
import { MemoryStore } from '../src/memory/store.js';
import { openMemoryEngine } from '../src/memory/engine.js';
import { GrowthJournal } from '../src/memory/growth.js';

import { MemoryCoordinator } from '../src/memory/coordinator.js';
import { TextDispatcher } from '../src/harness/text-dispatcher.js';
import { ChatRegistry } from '../src/delivery/chat-registry.js';

test('私聊轮转首轮保留已核验经历，旧会话不保留召回', async context => {
  const directory = mkdtempSync(path.join(tmpdir(),'yuyu-rotation-memory-'));
  const ledger = new Ledger(':memory:');
  const config = {accountId:'bot',generation:'epoch',peers:[{chatType:'private',chatId:'owner',isMaster:true,replying:true}]};
  const core = await openMemoryEngine({directory,config,index:false});
  context.after(async()=>{await core.stop();ledger.close();rmSync(directory,{recursive:true,force:true});});
  let clock = Date.now(), sessionCount = 0;
  const event = (localId,text) => ({version:1,eventId:'wxdb:'+String(localId).padStart(64,'0'),accountId:'bot',generation:'epoch',
    chatType:'private',chatId:'owner',senderId:'owner',sourceCursor:JSON.stringify({shard:'test',localId}),sentAt:clock,kind:'text',text});
  const old = event(30,'卡布奇诺加牛奶三分糖');
  ledger.receive([old],clock);
  ledger.db.prepare("UPDATE inbox SET state='outbox-created' WHERE event_id=?").run(old.eventId);
  core.store.bind({...old,destination:core.policy.resolveWechat(old)}, {...old,kind:'admitted-message'})
    .episode(old.text,old.text,{eventIds:[old.eventId]});
  const submitted = new Map();
  const sessions = {
    async createInWorkspace(){return 'session-'+(++sessionCount);},
    async belongsTo(){return true;},
    async submit({requestId,sessionId}){submitted.set(requestId,{sessionId,recall:memory.context(sessionId)});},
    async final(sessionId,requestId){return submitted.has(requestId)?{status:'ready',turnId:requestId,text:'收到第'+submitted.size+'条'}:{status:'absent'};},
  };
  const shared = {...config,ledger,sessions,workspace:{id:'ws'},signal:new AbortController().signal,
    boundary:new WechatMemoryBoundary({...config,ledger,policy:core.policy}),registry:new ChatRegistry({...config,ledger,seeds:config.peers})};
  const memory = new MemoryCoordinator({...shared,store:core.store,retrieval:core.retrieval});
  const dispatcher = new TextDispatcher({...shared,memory,now:()=>clock,inboundCoalesceMs:0,crossTalk:{mode:'off'},
    sessionRotation:{enabled:true,maxTurns:1,maxChars:40000,summaryEvery:1}});
  for(const [index,text] of ['开场说一段和饮料没有任何关联的文字','卡布奇诺','还记得卡布奇诺吗'].entries()){
    clock+=5000;
    ledger.receive([event(index+1,text)],clock);
    await dispatcher.tick();
    await dispatcher.tick();
  }
  const [,previous,current] = submitted.values();
  assert.notEqual(current.sessionId,previous.sessionId);
  assert.match(current.recall,/三分糖/);
  assert.equal(memory.recalls.has(previous.sessionId),false);
});

test('挂念回访依赖从旧宿主表幂等补列，同一有效期内已问仅作背景',t=>{
  const root=mkdtempSync(path.join(tmpdir(),'yuyu-thread-boundary-'));
  const ledger=new Ledger(':memory:');
  let now=Date.parse('2026-11-09T12:00:00+08:00');
  const store=new MemoryStore(path.join(root,'memory.sqlite'),path.join(root,'revocations.sqlite'),{now:()=>now});
  t.after(()=>{store.close();ledger.close();rmSync(root,{recursive:true,force:true});});
  const identity=new IdentityService(store.journal);
  const policy=new MemoryPolicy({store,identity});
  const growth=new GrowthJournal(store,{now:()=>now});
  ledger.db.exec(`CREATE TABLE core_wechat_growth_deps(event_id TEXT,growth_id TEXT,revision INTEGER,
    PRIMARY KEY(event_id,growth_id))`);
  const options={ledger,policy,accountId:'account',generation:'epoch'};
  new WechatMemoryBoundary(options);
  const boundary=new WechatMemoryBoundary(options);
  const scope=JSON.stringify(['account','private','owner']);
  const item=growth.admin('add',{scope,subject:'owner',kind:'thread',topic:'thread.lesson',text:'明天下午要试讲'});
  now=Date.parse('2026-11-11T09:00:00+08:00');
  const common={growthId:item.id,revision:item.revision};
  for(const [eventId,dep] of [['followup',{...common,followupSchedule:1}],['background',common]]){
    boundary.recordTurn(eventId,boundary.revision);
    boundary.trackGrowthDeps(eventId,[dep]);
    assert.equal(boundary.canReply(eventId),true);
  }
  store.db.prepare('UPDATE growth_entries SET last_followup_at=? WHERE id=?').run(now,item.id);
  assert.equal(boundary.canReply('followup'),false);
  assert.equal(boundary.canReply('background'),true);
  now=item.followupUntil;
  assert.equal(boundary.canReply('background'),false);
  assert.equal(ledger.db.prepare('SELECT version FROM schema_version').get().version,6);
});

test('权限版本变化阻止未执行微信回复，保留 unknown 的核对路径', t => {
  const root=mkdtempSync(path.join(tmpdir(),'yuyu-boundary-'));
  const ledger=new Ledger(path.join(root,'host.sqlite'));
  t.after(()=>{ledger.close();rmSync(root,{recursive:true,force:true});});
  const policy={revision:'policy-1:1'};
  const boundary=new WechatMemoryBoundary({ledger,policy,accountId:'account',generation:'epoch'});
  const eventId='wxdb:synthetic-1';
  ledger.receive([{version:1,eventId,accountId:'account',generation:'epoch',chatId:'peer',senderId:'peer',
    chatType:'private',kind:'text',text:'fixture',sentAt:1,sourceCursor:'1'}]);
  boundary.recordTurn(eventId,policy.revision);
  boundary.recordSession('session-1');
  ledger.enqueue({eventId,sessionId:'session-1',turnId:'turn-1',texts:['first','second','third'],expiresAt:10000,focusPolicy:'background-only'});
  const sent=ledger.claim('account',2,20,'epoch');
  ledger.executing(sent.command_id,sent.lease_id,3);
  ledger.recover(23);
  assert.equal(ledger.status(sent.command_id).status,'unknown');
  ledger.db.prepare("UPDATE outbox SET status='leased' WHERE bubble=1 AND event_id=?").run(eventId);
  policy.revision='policy-1:2';
  boundary.prune();
  assert.equal(boundary.sessionCurrent('session-1'),false);
  assert.equal(boundary.canReply(eventId),false);
  assert.deepEqual(ledger.db.prepare('SELECT status FROM outbox ORDER BY seq').all().map(row=>row.status),['unknown','cancelled','cancelled']);
  const prepare=t.mock.method(ledger.db,'prepare');
  boundary.prune();
  assert.equal(prepare.mock.callCount(),1);
  const [probe]=prepare.mock.calls[0].arguments;
  assert.match(probe,/^SELECT 1 FROM outbox/);
  const plan=ledger.db.prepare('EXPLAIN QUERY PLAN '+probe).all('account');
  assert.match(plan.map(row=>row.detail).join('\n'),/outbox_active_status/);
});

test('claimed WeChat reply carries hashed persisted context dependencies and accepts source-change evidence', async t=>{
  const root=mkdtempSync(path.join(tmpdir(),'yuyu-source-proof-'));
  const ledger=new Ledger(path.join(root,'host.sqlite'));
  const accountId='account',generation='epoch',token='synthetic-transport-token-value-12345';
  const revoked=[];
  const policy={revision:'policy-1:1',revokeWechatSource(id){revoked.push(id);this.revision='policy-1:2';}};
  const boundary=new WechatMemoryBoundary({ledger,policy,accountId,generation});
  const server=await createTransportServer({ledger,accountId,generation,token,boundary,now:()=>20});
  t.after(async()=>{await server.close();ledger.close();rmSync(root,{recursive:true,force:true});});
  const event=(id,localId,text)=>({version:1,eventId:id,accountId,generation,chatId:'peer',senderId:'peer',
    chatType:'private',kind:'text',text,sentAt:1,sourceCursor:JSON.stringify({shard:'fixture',localId})});
  const original='wxdb:historic',current='wxdb:current';
  ledger.receive([event(original,1,'historical fixture text'),event(current,2,'current')]);
  boundary.track(original,'session',[original]);
  boundary.recordTurn(current,policy.revision);
  boundary.inherit(current,'session');
  ledger.enqueue({eventId:current,sessionId:'session',turnId:'turn',texts:['one','two'],expiresAt:1000,focusPolicy:'background-only'});
  const post=(action,body={})=>fetch(server.url+'/'+action,{method:'POST',
    headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify({version:1,accountId,generation,...body})});
  const {command}=await (await post('claim')).json();
  assert.equal(command.memorySources.length,1);
  assert.equal(command.memorySources[0].sourceEventId,original);
  assert.match(command.memorySources[0].textHash,/^[a-f0-9]{64}$/);
  assert.doesNotMatch(JSON.stringify(command.memorySources),/historical fixture text/);
  const receipt={commandId:command.commandId,leaseId:command.leaseId,status:'failed',evidence:{kind:'changed-memory-source',sourceEventId:original}};
  assert.equal((await post('receipts',{receipt})).status,200);
  assert.deepEqual(revoked,[original]);
  assert.equal((await (await post('claim')).json()).command,null);
  assert.deepEqual(ledger.db.prepare('SELECT status FROM outbox ORDER BY seq').all().map(row=>row.status),['failed','cancelled']);
});

test('撤回旧上下文后只重建一次尚未发送的新回复，保留旧出站记录', t => {
  const root=mkdtempSync(path.join(tmpdir(),'yuyu-source-retry-'));
  const ledger=new Ledger(path.join(root,'host.sqlite'));
  t.after(()=>{ledger.close();rmSync(root,{recursive:true,force:true});});
  const revoked=new Set();
  const policy={revision:'one',sourceIsRevoked:id=>revoked.has(id),revokeWechatSource(id){revoked.add(id);this.revision='two';}};
  const boundary=new WechatMemoryBoundary({ledger,policy,accountId:'account',generation:'epoch'});
  const eventId='wxdb:current',sourceId='wxdb:old';
  ledger.receive([{version:1,eventId,accountId:'account',generation:'epoch',chatId:'peer',senderId:'peer',chatType:'private',kind:'text',text:'new',sentAt:1,sourceCursor:'1'}]);
  const [id]=ledger.enqueue({eventId,sessionId:'old-session',turnId:'turn',texts:['reply'],expiresAt:10000});
  ledger.db.prepare("UPDATE outbox SET status='failed' WHERE command_id=?").run(id);
  boundary.track(eventId,'old-session',[sourceId]);
  assert.equal(boundary.sourceChanged(eventId,sourceId),true);
  assert.equal(ledger.db.prepare('SELECT state FROM inbox WHERE event_id=?').get(eventId).state,'received');
  assert.equal(ledger.status(id).status,'failed');
  const repair=boundary.repairPlan('old-session');
  assert.equal(repair.requests[0].safe,false);
  boundary.finishRepair('old-session',repair,[],policy.revision);
  assert.equal(ledger.db.prepare('SELECT count(*) n FROM core_wechat_sources WHERE event_id=?').get(eventId).n,0);
  ledger.db.prepare("UPDATE inbox SET state='outbox-created' WHERE event_id=?").run(eventId);
  boundary.track(eventId,'new-session',[sourceId]);
  boundary.sourceChanged(eventId,sourceId);
  assert.equal(ledger.db.prepare('SELECT state FROM inbox WHERE event_id=?').get(eventId).state,'outbox-created');
  assert.equal(boundary.sourceChanged(eventId,eventId),true);
  assert.equal(boundary.sourceRevoked(eventId),true);
  assert.equal(ledger.db.prepare('SELECT state FROM inbox WHERE event_id=?').get(eventId).state,'outbox-created');
});

test('原会话修复只保留可见前缀的来源，重试使用独立请求身份', t => {
  const root=mkdtempSync(path.join(tmpdir(),'yuyu-source-plan-'));
  const ledger=new Ledger(path.join(root,'host.sqlite'));
  t.after(()=>{ledger.close();rmSync(root,{recursive:true,force:true});});
  const revoked=new Set(['wxdb:bad']);
  const policy={revision:'policy-1:2',onlySourcesChangedSince:()=>true,sourceIsRevoked:id=>revoked.has(id)};
  const boundary=new WechatMemoryBoundary({ledger,policy,accountId:'account',generation:'epoch'});
  boundary.recordSession('same','policy-1:1');
  const request=id=>'yuyu:'+createHash('sha256').update(JSON.stringify(['account','epoch',id])).digest('hex');
  for(const eventId of ['wxdb:safe','wxdb:bad']){
    ledger.receive([{version:1,eventId,accountId:'account',generation:'epoch',chatId:'peer',senderId:'peer',chatType:'private',kind:'text',text:'fixture',sentAt:1,sourceCursor:'1'}]);
    ledger.db.prepare('INSERT INTO event_work(event_id,session_id,request_id,created_at,expires_at) VALUES (?,?,?,?,?)').run(eventId,'same',request(eventId),1,1000);
    boundary.track(eventId,'same',[eventId]);
  }
  const plan=boundary.repairPlan('same');
  assert.equal(plan.preserve,true);
  assert.deepEqual(plan.requests.map(row=>row.safe),[false,true]);
  boundary.finishRepair('same',plan,[request('wxdb:safe')],policy.revision);
  assert.equal(boundary.sessionCurrent('same'),true);
  assert.deepEqual(ledger.db.prepare('SELECT source_id FROM core_wechat_session_sources').all().map(row=>row.source_id),['wxdb:safe']);
  ledger.db.prepare('INSERT INTO core_wechat_source_retries VALUES (?)').run('wxdb:bad');
  assert.equal(boundary.requestSuffix('wxdb:bad'),':source-retry');
  assert.throws(()=>boundary.finishRepair('same',plan,[], 'policy-1:1'),/权限已变化/);
});

test('episode dependencies require a confirmed self observation and fail closed when it disappears', t => {
  const root = mkdtempSync(path.join(tmpdir(), 'yuyu-episode-proof-'));
  const ledger = new Ledger(path.join(root, 'host.sqlite'));
  const transportFile = path.join(root, 'transport.sqlite');
  const transport = new DatabaseSync(transportFile);
  t.after(() => { transport.close(); ledger.close(); rmSync(root, { recursive: true, force: true }); });
  transport.exec('CREATE TABLE observations (source_id TEXT PRIMARY KEY, payload TEXT NOT NULL)');
  const accountId = 'account', generation = 'epoch', chatId = 'fixture@chatroom', chatType = 'group';
  const boundary = new WechatMemoryBoundary({ ledger, accountId, generation, transportFile, policy: {} });
  const origin = 'wxdb:origin', sent = 'wxdb:self-text', unconfirmed = 'wxdb:unconfirmed';
  const sourceCursor = localId => JSON.stringify({ shard: 'fixture', localId });
  ledger.receive([{ version: 1, eventId: origin, accountId, generation, chatId, chatType, senderId: 'peer',
    kind: 'text', text: 'fixture', sentAt: 1, sourceCursor: sourceCursor(1) }]);
  const [commandId] = ledger.enqueue({ eventId: origin, sessionId: 'session', turnId: 'turn', texts: ['answer'], expiresAt: 1000 });
  const command = ledger.claim(accountId, 2, 10, generation);
  ledger.executing(commandId, command.lease_id, 3);
  ledger.result({ commandId, leaseId: command.lease_id, status: 'confirmed',
    evidence: { kind: 'observed-self-message', messageId: sent, observedAt: 4, accountId, generation, chatId, chatType, text: 'answer' } });
  const put = transport.prepare('INSERT OR REPLACE INTO observations VALUES (?,?)');
  const observation = { sourceId: sent, accountId, generation, chatId, chatType, senderId: accountId,
    shard: 'fixture', localId: 2, disposition: 'self', sourceType: '文本', text: accountId + ':\nanswer', sentAt: 4 };
  put.run(sent, JSON.stringify(observation));
  put.run(unconfirmed, JSON.stringify({ ...observation, sourceId: unconfirmed }));
  boundary.track(origin, 'session', [sent]);
  const [proof] = boundary.dependencies(origin);
  assert.equal(proof.sourceEventId, sent);
  assert.equal(proof.sourceCursor, sourceCursor(2));
  assert.equal(proof.textHash, '0db52f4076c082518412afd3dd3576e2cb0c63703fd7fed5e23ade60efef31d9');
  put.run(sent, JSON.stringify({ ...observation, generation: 'wrong-epoch' }));
  assert.equal(boundary.dependencies(origin), null);
  put.run(sent, JSON.stringify(observation));
  boundary.track(origin, 'session', [unconfirmed]);
  assert.equal(boundary.dependencies(origin), null);
});

test('repairPlan 不把非文本入站记成依赖，启动清理残留非文本源并恢复私聊 claim', async t => {
  const root = mkdtempSync(path.join(tmpdir(), 'yuyu-nontext-repair-'));
  const ledger = new Ledger(path.join(root, 'host.sqlite'));
  const transportFile = path.join(root, 'transport.sqlite');
  const transport = new DatabaseSync(transportFile);
  const accountId = 'account', generation = 'epoch', token = 'synthetic-transport-token-value-12345';
  const revoked = new Set();
  const policy = {
    revision: 'policy-1:21',
    onlySourcesChangedSince: () => true,
    sourceIsRevoked: id => revoked.has(id),
  };
  let boundary = new WechatMemoryBoundary({ ledger, policy, accountId, generation, transportFile });
  const server = await createTransportServer({ ledger, accountId, generation, token, boundary, now: () => 200 });
  t.after(async () => { await server.close(); transport.close(); ledger.close(); rmSync(root, { recursive: true, force: true }); });
  transport.exec('CREATE TABLE observations (source_id TEXT PRIMARY KEY, payload TEXT NOT NULL)');

  const request = id => 'yuyu:' + createHash('sha256').update(JSON.stringify([accountId, generation, id])).digest('hex');
  const msg = (id, localId, kind, text, extra = {}) => ({
    version: 1, eventId: id, accountId, generation, chatId: 'peer', senderId: 'peer',
    chatType: 'private', kind, text, sentAt: localId, sourceCursor: JSON.stringify({ shard: 'fixture', localId }), ...extra,
  });
  const text1 = msg('wxdb:text-1', 1, 'text', '第一句文字');
  const img1 = msg('wxdb:img-1', 2, 'image', '[图片]', { media: { error: 'fixture' } });
  const sticker1 = msg('wxdb:sticker-1', 3, 'sticker', '[表情]', { media: { error: 'fixture' } });
  ledger.receive([text1, img1, sticker1]);
  for (const ev of [text1, img1, sticker1]) {
    ledger.db.prepare('INSERT INTO event_work(event_id,session_id,request_id,created_at,expires_at) VALUES (?,?,?,?,?)')
      .run(ev.eventId, 'session-1', request(ev.eventId), 10, 5000);
  }
  const selfOk = 'wxdb:self-ok';
  const [selfCmdId] = ledger.enqueue({ eventId: text1.eventId, sessionId: 'session-1', turnId: 'turn-1', texts: ['自发'], expiresAt: 5000, focusPolicy: 'background-only' });
  const selfCmd = ledger.claim(accountId, 20, 10, generation);
  ledger.executing(selfCmdId, selfCmd.lease_id, 21);
  ledger.result({
    commandId: selfCmdId, leaseId: selfCmd.lease_id, status: 'confirmed',
    evidence: { kind: 'observed-self-message', messageId: selfOk, observedAt: 22, accountId, generation, chatId: 'peer', chatType: 'private', text: '自发' },
  });
  transport.prepare('INSERT INTO observations VALUES (?,?)').run(selfOk, JSON.stringify({
    sourceId: selfOk, accountId, generation, chatId: 'peer', chatType: 'private', senderId: accountId,
    shard: 'fixture', localId: 5, disposition: 'self', sourceType: '文本', text: '自发', sentAt: 22,
  }));
  boundary.recordSession('session-1', 'policy-1:20');

  const plan = boundary.repairPlan('session-1');
  const retained = plan.requests.map(r => r.requestIds[0]);
  boundary.finishRepair('session-1', plan, retained, policy.revision);
  assert.deepEqual(
    ledger.db.prepare("SELECT source_id FROM core_wechat_session_sources WHERE session_id='session-1' ORDER BY source_id").all().map(r => r.source_id),
    [text1.eventId],
  );

  const text2 = msg('wxdb:text-2', 4, 'text', '修复后的新私聊');
  ledger.receive([text2]);
  boundary.recordTurn(text2.eventId, policy.revision);
  boundary.inherit(text2.eventId, 'session-1');
  ledger.enqueue({ eventId: text2.eventId, sessionId: 'session-1', turnId: 'turn-2', texts: ['收到啦'], expiresAt: 5000, focusPolicy: 'background-only' });
  const deps = boundary.dependencies(text2.eventId);
  assert.deepEqual(deps.map(p => p.sourceEventId), [text1.eventId]);

  const claimed = await (await fetch(server.url + '/claim', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    body: JSON.stringify({ version: 1, accountId, generation }),
  })).json();
  assert.equal(claimed.command?.sourceEventId, text2.eventId);

  revoked.add(img1.eventId);
  const planAfterRevoke = boundary.repairPlan('session-1');
  assert.equal(planAfterRevoke.requests.find(r => r.eventId === img1.eventId)?.safe, false);

  ledger.db.prepare('INSERT OR IGNORE INTO core_wechat_session_sources VALUES (?,?)').run('session-1', img1.eventId);
  ledger.db.prepare('INSERT OR IGNORE INTO core_wechat_session_sources VALUES (?,?)').run('session-1', sticker1.eventId);
  ledger.db.prepare('INSERT OR IGNORE INTO core_wechat_session_sources VALUES (?,?)').run('session-1', selfOk);
  ledger.db.prepare('INSERT OR IGNORE INTO core_wechat_sources VALUES (?,?)').run(text2.eventId, img1.eventId);
  ledger.db.prepare('INSERT OR IGNORE INTO core_wechat_sources VALUES (?,?)').run(text2.eventId, sticker1.eventId);
  ledger.db.prepare('INSERT OR IGNORE INTO core_wechat_sources VALUES (?,?)').run(text2.eventId, selfOk);

  boundary = new WechatMemoryBoundary({ ledger, policy, accountId, generation, transportFile });
  assert.deepEqual(
    ledger.db.prepare("SELECT source_id FROM core_wechat_session_sources WHERE session_id='session-1' ORDER BY source_id").all().map(r => r.source_id),
    [selfOk, text1.eventId],
  );
  assert.deepEqual(
    ledger.db.prepare('SELECT source_id FROM core_wechat_sources WHERE event_id=? ORDER BY source_id').all(text2.eventId).map(r => r.source_id),
    [selfOk, text1.eventId],
  );
});

test('Bug 2 (3.2.6): 微信边界追踪 coopanion: 外部依赖且保持 /claim wxdb 证明纯净；撤回桌宠来源后 fail-closed 并清理受影响轮次', t => {
  const root = mkdtempSync(path.join(tmpdir(), 'yuyu-coop-dep-'));
  const ledger = new Ledger(path.join(root, 'host.sqlite'));
  const store = new MemoryStore(path.join(root, 'memory.sqlite'), path.join(root, 'revocations.sqlite'));
  const identity = new IdentityService(store.journal);
  const policy = new MemoryPolicy({ store, identity, crossTalk: { mode: 'off' }, memorySharing: { ownerUnified: true } });
  const accountId = 'account', generation = 'epoch';
  const boundary = new WechatMemoryBoundary({ ledger, policy, accountId, generation });
  t.after(() => { store.close(); ledger.close(); rmSync(root, { recursive: true, force: true }); });

  const request = id => 'yuyu:' + createHash('sha256').update(JSON.stringify([accountId, generation, id])).digest('hex');
  const msg = (id, localId, text) => ({
    version: 1, eventId: id, accountId, generation, chatId: 'owner', senderId: 'owner',
    chatType: 'private', kind: 'text', text, sentAt: localId * 1000,
    sourceCursor: JSON.stringify({ shard: 'fixture', localId }),
  });
  const t1 = msg('wxdb:t1', 1, '第一轮普通消息');
  const t2 = msg('wxdb:t2', 2, '第二轮引用了桌宠');
  const t3 = msg('wxdb:t3', 3, '第三轮继承了会话外部依赖');
  ledger.receive([t1, t2, t3]);
  for (const ev of [t1, t2, t3]) {
    ledger.db.prepare('INSERT INTO event_work(event_id,session_id,request_id,created_at,expires_at) VALUES (?,?,?,?,?)')
      .run(ev.eventId, 'sess-owner', request(ev.eventId), 10, 5000);
  }
  boundary.recordSession('sess-owner', policy.revision);
  boundary.recordTurn(t1.eventId, policy.revision);
  boundary.track(t1.eventId, 'sess-owner', [t1.eventId]);

  const coopId = 'coopanion:' + JSON.stringify(['desk', 'epoch-a', 'native-desktop:7']);
  boundary.recordTurn(t2.eventId, policy.revision);
  boundary.inherit(t2.eventId, 'sess-owner');
  boundary.track(t2.eventId, 'sess-owner', [t2.eventId, coopId]);

  boundary.recordTurn(t3.eventId, policy.revision);
  boundary.inherit(t3.eventId, 'sess-owner');
  boundary.track(t3.eventId, 'sess-owner', [t3.eventId]);

  const depsBefore = boundary.dependencies(t2.eventId);
  assert.deepEqual(depsBefore.map(p => p.sourceEventId), [t1.eventId]);
  const depsInherited = boundary.dependencies(t3.eventId);
  assert.deepEqual(depsInherited.map(p => p.sourceEventId), [t1.eventId, t2.eventId]);
  assert.equal(ledger.db.prepare('SELECT count(*) n FROM core_external_session_sources WHERE session_id=?').get('sess-owner').n, 1);

  policy.revokeSource(coopId, 'coopanion');
  assert.equal(boundary.sessionCurrent('sess-owner'), false);
  assert.equal(boundary.dependencies(t2.eventId), null);
  assert.equal(boundary.dependencies(t3.eventId), null);

  const plan = boundary.repairPlan('sess-owner');
  assert.equal(plan.preserve, true);
  assert.deepEqual(plan.requests.find(r => r.eventId === t1.eventId)?.safe, true);
  assert.deepEqual(plan.requests.find(r => r.eventId === t2.eventId)?.safe, false);
  assert.deepEqual(plan.requests.find(r => r.eventId === t3.eventId)?.safe, false);

  boundary.finishRepair('sess-owner', plan, [request(t1.eventId)], policy.revision);
  assert.equal(boundary.sessionCurrent('sess-owner'), true);
  assert.deepEqual(
    ledger.db.prepare('SELECT source_id FROM core_wechat_session_sources WHERE session_id=?').all('sess-owner').map(r => r.source_id),
    [t1.eventId],
  );
  assert.equal(ledger.db.prepare('SELECT count(*) n FROM core_external_session_sources WHERE session_id=?').get('sess-owner').n, 0);
});

test('Bug 5 (3.2.6): 仅调整桥接数量/窗口或放宽共享不升策略版本且不误清会话；收紧共享仅清理受影响轮次而保留无关聊天', async t => {
  const root = mkdtempSync(path.join(tmpdir(), 'yuyu-policy-tighten-'));
  const ledger = new Ledger(path.join(root, 'host.sqlite'));
  const engine = await openMemoryEngine({
    directory: root,
    config: {
      accountId: 'account',
      memoryEnabled: true,
      peers: [{ chatType: 'private', chatId: 'owner', displayName: '主人', isMaster: true }],
      crossTalk: { mode: 'all', messages: 4, chars: 60 },
      memorySharing: { ownerUnified: true, ownerRecentBridge: false, ownerRecentHours: 4, ownerRecentItems: 4, trustedChats: ['keep@chatroom', 'drop@chatroom'] },
    },
    index: false,
  });
  const generation = 'epoch';
  engine.identity.registerCoopanion({ accountId: 'desk', epoch: 'ep-1', subjectId: 'desk-user' });
  engine.identity.bindOwner({ channel: 'coopanion', accountId: 'desk', subjectId: 'desk-user', actorId: 'test', reason: 'bind' });
  const boundary = new WechatMemoryBoundary({ ledger, policy: engine.policy, accountId: 'account', generation });
  t.after(async () => { await engine.stop(); ledger.close(); rmSync(root, { recursive: true, force: true }); });

  const request = id => 'yuyu:' + createHash('sha256').update(JSON.stringify(['account', generation, id])).digest('hex');
  const mk = (id, localId, chatType, chatId, senderId, text) => ({
    version: 1, eventId: id, accountId: 'account', generation, chatType, chatId, senderId,
    kind: 'text', text, sentAt: localId * 1000, sourceCursor: JSON.stringify({ shard: 'fixture', localId }),
  });

  const o1 = mk('wxdb:o1', 1, 'private', 'owner', 'owner', '主人消息');
  const u1 = mk('wxdb:u1', 2, 'private', 'wxid_other', 'wxid_other', '路人私聊消息');
  const k1 = mk('wxdb:k1', 3, 'group', 'keep@chatroom', 'm1', '保留群本地消息');
  const k2 = mk('wxdb:k2', 4, 'group', 'keep@chatroom', 'm1', '保留群引用了主人与桌宠');
  const d1 = mk('wxdb:d1', 5, 'group', 'drop@chatroom', 'm2', '将被移除信任的群先前的纯本地消息');
  const d2 = mk('wxdb:d2', 6, 'group', 'drop@chatroom', 'm2', '将被移除信任的群引用了桌宠');
  const d3 = mk('wxdb:d3', 7, 'group', 'drop@chatroom', 'm2', '将被移除信任的群引用了主人私聊');
  ledger.receive([o1, u1, k1, k2, d1, d2, d3]);
  const bindWork = (ev, sessionId) => {
    ledger.db.prepare('INSERT INTO event_work(event_id,session_id,request_id,created_at,expires_at) VALUES (?,?,?,?,?)')
      .run(ev.eventId, sessionId, request(ev.eventId), 10, 5000);
  };
  bindWork(u1, 's-unrelated');
  bindWork(k1, 's-keep');
  bindWork(k2, 's-keep');
  bindWork(d1, 's-drop');
  bindWork(d2, 's-drop');
  bindWork(d3, 's-drop');

  const coopId = 'coopanion:' + JSON.stringify(['desk', 'ep-1', 'native-desktop:1']);
  boundary.recordSession('s-unrelated', engine.policy.revision);
  boundary.track(u1.eventId, 's-unrelated', [u1.eventId]);
  boundary.recordSession('s-keep', engine.policy.revision);
  boundary.track(k1.eventId, 's-keep', [k1.eventId]);
  boundary.track(k2.eventId, 's-keep', [k2.eventId, o1.eventId, coopId]);
  boundary.recordSession('s-drop', engine.policy.revision);
  boundary.track(d1.eventId, 's-drop', [d1.eventId]);
  boundary.track(d2.eventId, 's-drop', [d2.eventId, coopId]);
  boundary.track(d3.eventId, 's-drop', [d3.eventId, o1.eventId]);

  const revBefore = engine.policy.revision;
  // 1) 调整 ownerRecentBridge / Hours / Items / crossTalk.messages / 新增 trustedChats：均属于调参或放宽，不应升级策略版本
  engine.updateWechatPolicy({
    crossTalk: { mode: 'all', messages: 6, chars: 80 },
    memorySharing: { ownerUnified: true, ownerRecentBridge: true, ownerRecentHours: 8, ownerRecentItems: 6, trustedChats: ['keep@chatroom', 'drop@chatroom', 'extra@chatroom'] },
  });
  assert.equal(engine.policy.revision, revBefore);
  assert.equal(boundary.sessionCurrent('s-unrelated'), true);
  assert.equal(boundary.sessionCurrent('s-keep'), true);
  assert.equal(boundary.sessionCurrent('s-drop'), true);

  // 2) 从 trustedChats 移除 drop@chatroom（收紧信任列表，其他配置保持不变）
  engine.updateWechatPolicy({
    crossTalk: { mode: 'all', messages: 6, chars: 80 },
    memorySharing: { ownerUnified: true, ownerRecentBridge: true, ownerRecentHours: 8, ownerRecentItems: 6, trustedChats: ['keep@chatroom', 'extra@chatroom'] },
  });
  assert.notEqual(engine.policy.revision, revBefore);
  assert.equal(engine.policy.onlySourcesChangedSince(revBefore), false);
  assert.equal(engine.policy.canPreserveUnrelatedSince(revBefore), true);

  // 无关会话（仅含自身来源）与仍然在信任列表里的 keep@chatroom 必须完全保留（preserve: true 且全部 safe: true）
  const unrelatedPlan = boundary.repairPlan('s-unrelated');
  assert.equal(unrelatedPlan.preserve, true);
  assert.deepEqual(unrelatedPlan.requests.map(r => r.safe), [true]);

  const keepPlan = boundary.repairPlan('s-keep');
  assert.equal(keepPlan.preserve, true);
  assert.deepEqual(keepPlan.requests.map(r => r.safe), [true, true]);

  // 被移出 trustedChats 的 drop@chatroom：d1（本地安全轮）保住，d2（coopanion:）与 d3（跨聊主人 wxdb:）判为不安全
  const dropPlan = boundary.repairPlan('s-drop');
  assert.equal(dropPlan.preserve, true);
  assert.equal(dropPlan.requests.find(r => r.eventId === d1.eventId)?.safe, true);
  assert.equal(dropPlan.requests.find(r => r.eventId === d2.eventId)?.safe, false);
  assert.equal(dropPlan.requests.find(r => r.eventId === d3.eventId)?.safe, false);

  // 3) 关闭 ownerUnified 同样属于收紧
  const revMid = engine.policy.revision;
  engine.updateWechatPolicy({
    crossTalk: { mode: 'all', messages: 6, chars: 80 },
    memorySharing: { ownerUnified: false, ownerRecentBridge: true, ownerRecentHours: 8, ownerRecentItems: 6, trustedChats: ['keep@chatroom', 'extra@chatroom'] },
  });
  assert.notEqual(engine.policy.revision, revMid);
});

test('3.2.7 Finding 1: 从 3.2.5 升级的旧微信会话缺少外部来源版本标记，首次复用前强制重建，新建无关回合仍保留', t => {
  const root = mkdtempSync(path.join(tmpdir(), 'yuyu-upgrade-325-'));
  const ledger = new Ledger(path.join(root, 'host.sqlite'));
  const store = new MemoryStore(path.join(root, 'memory.sqlite'), path.join(root, 'revocations.sqlite'));
  const identity = new IdentityService(store.journal);
  const policy = new MemoryPolicy({ store, identity, crossTalk: { mode: 'off' }, memorySharing: { ownerUnified: true } });
  const accountId = 'account', generation = 'epoch';
  t.after(() => { store.close(); ledger.close(); rmSync(root, { recursive: true, force: true }); });

  // 先精确构造 3.2.5 账本状态：有 core_wechat_sessions + core_wechat_proof_versions + 回合/来源，但无 core_wechat_external_proof_versions
  const request = id => 'yuyu:' + createHash('sha256').update(JSON.stringify([accountId, generation, id])).digest('hex');
  const msg = (id, localId, text) => ({
    version: 1, eventId: id, accountId, generation, chatId: 'owner', senderId: 'owner',
    chatType: 'private', kind: 'text', text, sentAt: localId * 1000,
    sourceCursor: JSON.stringify({ shard: 'fixture', localId }),
  });
  const oldTurn = msg('wxdb:old-325', 1, '3.2.5 期间引用过桌宠但当时未记录外部源');
  ledger.receive([oldTurn]);
  ledger.db.prepare('INSERT INTO event_work(event_id,session_id,request_id,created_at,expires_at) VALUES (?,?,?,?,?)')
    .run(oldTurn.eventId, 'sess-325', request(oldTurn.eventId), 10, 5000);
  ledger.db.exec(`
    CREATE TABLE core_wechat_sessions(session_id TEXT PRIMARY KEY, revision TEXT NOT NULL);
    CREATE TABLE core_wechat_turns(event_id TEXT PRIMARY KEY, revision TEXT NOT NULL);
    CREATE TABLE core_wechat_sources(event_id TEXT NOT NULL, source_id TEXT NOT NULL, PRIMARY KEY(event_id,source_id));
    CREATE TABLE core_wechat_session_sources(session_id TEXT NOT NULL, source_id TEXT NOT NULL, PRIMARY KEY(session_id,source_id));
    CREATE TABLE core_wechat_proof_versions(session_id TEXT PRIMARY KEY);
    CREATE TABLE core_wechat_source_retries(event_id TEXT PRIMARY KEY);
  `);
  ledger.db.prepare('INSERT INTO core_wechat_sessions VALUES (?,?)').run('sess-325', policy.revision);
  ledger.db.prepare('INSERT INTO core_wechat_turns VALUES (?,?)').run(oldTurn.eventId, policy.revision);
  ledger.db.prepare('INSERT INTO core_wechat_proof_versions VALUES (?)').run('sess-325');
  ledger.db.prepare('INSERT INTO core_wechat_session_sources VALUES (?,?)').run('sess-325', oldTurn.eventId);

  // 用 3.2.7 边界打开旧库：即使 policy.revision 相同，旧会话也必须被判非最新且首次修复强制 preserve:false
  const boundary = new WechatMemoryBoundary({ ledger, policy, accountId, generation });
  assert.equal(boundary.sessionCurrent('sess-325'), false);
  assert.equal(boundary.canReply(oldTurn.eventId), false);
  const upgradePlan = boundary.repairPlan('sess-325');
  assert.equal(upgradePlan.preserve, false);
  assert.equal(upgradePlan.requests[0].safe, false);

  // 清理旧会话并重建后，打上外部来源版本标记，后续新回合在撤回无关桌宠来源时可正常保留
  boundary.finishRepair('sess-325', upgradePlan, [], policy.revision);
  assert.equal(boundary.sessionCurrent('sess-325'), true);
  const freshTurn = msg('wxdb:fresh-327', 2, '升级后的干净本地对话');
  ledger.receive([freshTurn]);
  ledger.db.prepare('INSERT INTO event_work(event_id,session_id,request_id,created_at,expires_at) VALUES (?,?,?,?,?)')
    .run(freshTurn.eventId, 'sess-325', request(freshTurn.eventId), 20, 5000);
  boundary.track(freshTurn.eventId, 'sess-325', [freshTurn.eventId]);

  const otherCoop = 'coopanion:' + JSON.stringify(['desk', 'ep-1', 'native-desktop:9']);
  policy.revokeSource(otherCoop, 'coopanion');
  const nextPlan = boundary.repairPlan('sess-325');
  assert.equal(nextPlan.preserve, true);
  assert.equal(nextPlan.requests.find(r => r.eventId === freshTurn.eventId)?.safe, true);
});

test('3.2.7 Finding 2: 离线或中断收紧共享配置，冷启动自动补记一次权限变化；重复重启幂等、调参保留会话', async t => {
  const root = mkdtempSync(path.join(tmpdir(), 'yuyu-cold-tighten-'));
  const ledger = new Ledger(path.join(root, 'host.sqlite'));
  const openWith = sharing => openMemoryEngine({
    directory: root,
    config: {
      accountId: 'account',
      memoryEnabled: true,
      peers: [{ chatType: 'private', chatId: 'owner', displayName: '主人', isMaster: true }],
      crossTalk: { mode: 'all', messages: 4, chars: 60 },
      memorySharing: sharing,
    },
    index: false,
  });

  // 1) 首启：主人域全通 + g1 信任
  let engine = await openWith({ ownerUnified: true, ownerRecentBridge: true, ownerRecentHours: 4, ownerRecentItems: 4, trustedChats: ['g1@chatroom'] });
  const initialRev = engine.policy.revision;
  engine.identity.registerCoopanion({ accountId: 'desk', epoch: 'ep-1', subjectId: 'desk-user' });
  engine.identity.bindOwner({ channel: 'coopanion', accountId: 'desk', subjectId: 'desk-user', actorId: 'test', reason: 'bind' });
  const revWithBind = engine.policy.revision;
  const boundary1 = new WechatMemoryBoundary({ ledger, policy: engine.policy, accountId: 'account', generation: 'epoch' });
  boundary1.recordSession('sess-owner', revWithBind);
  boundary1.recordSession('sess-other', revWithBind);
  await engine.stop();

  // 2) 停服期间离线收紧（或 configure 写盘后崩溃未调 updateWechatPolicy）：用收紧后的配置冷启动
  engine = await openWith({ ownerUnified: false, ownerRecentBridge: false, ownerRecentHours: 4, ownerRecentItems: 4, trustedChats: [] });
  const tightenedRev = engine.policy.revision;
  assert.notEqual(tightenedRev, revWithBind, '离线/中断收紧配置冷启动必须推进 policy.revision');
  assert.equal(engine.policy.canPreserveUnrelatedSince(revWithBind), true);
  const boundary2 = new WechatMemoryBoundary({ ledger, policy: engine.policy, accountId: 'account', generation: 'epoch' });
  assert.equal(boundary2.sessionCurrent('sess-owner'), false);
  await engine.stop();

  // 3) 以相同收紧配置再次冷启动：绝不能重复推进版本号
  engine = await openWith({ ownerUnified: false, ownerRecentBridge: false, ownerRecentHours: 4, ownerRecentItems: 4, trustedChats: [] });
  assert.equal(engine.policy.revision, tightenedRev, '重复重启幂等，不重复推进版本');
  const boundary3 = new WechatMemoryBoundary({ ledger, policy: engine.policy, accountId: 'account', generation: 'epoch' });
  boundary3.recordSession('sess-keep', engine.policy.revision);
  await engine.stop();

  // 4) 离线仅调大 ownerRecentItems / 开启桥接 / 放宽信任列表：不推进版本，保留已有会话
  engine = await openWith({ ownerUnified: false, ownerRecentBridge: true, ownerRecentHours: 6, ownerRecentItems: 6, trustedChats: ['g2@chatroom'] });
  assert.equal(engine.policy.revision, tightenedRev);
  const boundary4 = new WechatMemoryBoundary({ ledger, policy: engine.policy, accountId: 'account', generation: 'epoch' });
  assert.equal(boundary4.sessionCurrent('sess-keep'), true);
  assert.notEqual(initialRev, '');
  await engine.stop();
  ledger.close();
  rmSync(root, { recursive: true, force: true });
});

test('旧库首次建立可验证的共享基线只失效一次，新库直接采用当前配置', async t => {
  for (const prior of ['fresh', '3.2.6', '3.2.7']) {
    const directory = mkdtempSync(path.join(tmpdir(), 'yuyu-baseline-'));
    let engine;
    t.after(async () => { await engine?.stop(); rmSync(directory, {recursive:true, force:true}); });
    const config = {accountId:'fixture', memorySharing:{ownerUnified:false, trustedChats:[]}};
    const open = () => openMemoryEngine({directory, config, index:false});
    let before;
    if (prior !== 'fresh') {
      const store = new MemoryStore(path.join(directory, 'memory.sqlite'), path.join(directory, 'revocations.sqlite'));
      try {
        const identity = new IdentityService(store.journal);
        const policy = new MemoryPolicy({store, identity, memorySharing:{ownerUnified:true}});
        before = policy.revision;
        if (prior === '3.2.6') store.journal.exec('DROP TABLE core_policy_state');
        else store.journal.prepare('INSERT INTO core_policy_state VALUES (?,?,?)')
          .run('wechat.sharing-policy', JSON.stringify({crossTalk:{}, memorySharing:config.memorySharing}), 1);
      } finally { store.close(); }
    }
    engine = await open();
    const revision = engine.policy.revision;
    const migrations = () => engine.identity.db.prepare(
      "SELECT COUNT(*) AS n FROM core_policy_changes WHERE kind='memory.policy-baseline-migrated'"
    ).get().n;
    assert.equal(migrations(), prior === 'fresh' ? 0 : 1);
    if (before) {
      assert.notEqual(revision, before);
      assert.equal(engine.policy.canPreserveUnrelatedSince(before), false);
    }
    await engine.stop();
    engine = await open();
    assert.equal(engine.policy.revision, revision);
    assert.equal(migrations(), prior === 'fresh' ? 0 : 1);
  }
});

test('历史修复原子撤销出队资格，保留已执行回执和新会话的回复', t => {
  const root = mkdtempSync(path.join(tmpdir(), 'yuyu-outbox-repair-'));
  const ledger = new Ledger(path.join(root, 'host.sqlite'));
  t.after(() => { ledger.close(); rmSync(root, {recursive:true,force:true}); });
  const accountId = 'fixture', generation = 'epoch', sessionId = 'original';
  const boundary = new WechatMemoryBoundary({ledger, accountId, generation, policy:{revision:'one'}});
  boundary.recordSession(sessionId);
  boundary.recordSession('new-session');
  const add = (name, boundSession = sessionId) => {
    const eventId = 'wxdb:' + name;
    ledger.receive([{version:1,eventId,accountId,generation,chatId:name,senderId:name,
      chatType:'private',kind:'text',text:'fixture',sentAt:1,sourceCursor:'1'}]);
    ledger.db.prepare('INSERT INTO event_work(event_id,session_id,request_id,created_at,expires_at) VALUES (?,?,?,?,?)')
      .run(eventId, boundSession, 'request-' + name, 1, 9999);
    boundary.recordTurn(eventId, boundary.revision);
    return ledger.enqueue({eventId, sessionId, turnId:name, texts:['fixture'], expiresAt:9999})[0];
  };
  const sent = add('sent');
  const firstLease = ledger.claim(accountId, 10, 30, generation);
  ledger.executing(sent, firstLease.lease_id, 11);
  ledger.recover(42);
  const leased = add('leased');
  assert.equal(ledger.claim(accountId, 43, 30, generation).command_id, leased);
  const pending = add('pending');
  const rebound = add('rebound', 'new-session');
  const fresh = ledger.enqueue({eventId:'wxdb:rebound', sessionId:'new-session',turnId:'regenerated',
    texts:['fresh'], expiresAt:9999})[0];
  const plan = boundary.repairPlan(sessionId);
  boundary.finishRepair(sessionId, plan, [], boundary.revision);
  boundary.finishRepair(sessionId, plan, [], boundary.revision);
  assert.equal(boundary.sessionCurrent(sessionId), true);
  for (const id of [leased,pending,rebound]) assert.equal(ledger.status(id).status, 'cancelled');
  assert.equal(boundary.canReply('wxdb:pending'), false);
  assert.equal(boundary.canReply('wxdb:leased'), false);
  assert.equal(ledger.status(sent).status, 'unknown');
  ledger.result({commandId:sent, leaseId:firstLease.lease_id,status:'confirmed',evidence:{
    kind:'observed-self-message',messageId:'confirmed-fixture',accountId,generation,chatId:'sent',
    chatType:'private',text:'fixture',observedAt:12,
  }}, 44);
  assert.equal(ledger.status(sent).status, 'confirmed');
  assert.equal(boundary.canReply('wxdb:rebound'), true);
  assert.equal(ledger.status(fresh).status, 'pending');
  assert.equal(ledger.claim(accountId, 45, 30, generation).command_id, fresh);
});

test('3.3.3 收紧 trustedRecentBridgeChats 或模式 B→A 只重建受影响信任群的私聊/桌宠依赖回合，旧版升级与重复重启幂等', async t => {
  const root = mkdtempSync(path.join(tmpdir(), 'yuyu-trusted-bridge-333-'));
  const ledger = new Ledger(path.join(root, 'host.sqlite'));
  let engine = await openMemoryEngine({
    directory: root,
    config: {
      accountId: 'account',
      memoryEnabled: true,
      peers: [{ chatType: 'private', chatId: 'owner', displayName: '主人', isMaster: true }],
      crossTalk: { mode: 'off' },
      memorySharing: {
        ownerUnified: true,
        ownerRecentBridge: true,
        ownerRecentHours: 4,
        ownerRecentItems: 4,
        trustedChats: ['g1@chatroom', 'g2@chatroom'],
        trustedRecentBridgeChats: ['g1@chatroom', 'g2@chatroom'],
        trustedRecentBridgeMode: 'overlap-or-recent',
      },
    },
    index: false,
  });
  const generation = 'epoch';
  engine.identity.registerCoopanion({ accountId: 'desk', epoch: 'ep-1', subjectId: 'desk-user' });
  engine.identity.bindOwner({ channel: 'coopanion', accountId: 'desk', subjectId: 'desk-user', actorId: 'test', reason: 'bind' });
  const boundary = new WechatMemoryBoundary({ ledger, policy: engine.policy, accountId: 'account', generation });
  t.after(async () => { await engine?.stop(); ledger.close(); rmSync(root, { recursive: true, force: true }); });

  const req = id => 'yuyu:' + createHash('sha256').update(JSON.stringify(['account', generation, id])).digest('hex');
  const mk = (id, localId, chatType, chatId, senderId, text) => ({
    version: 1, eventId: id, accountId: 'account', generation, chatType, chatId, senderId,
    kind: 'text', text, sentAt: localId * 1000, sourceCursor: JSON.stringify({ shard: 'fixture', localId }),
  });

  const o1 = mk('wxdb:o-priv-1', 1, 'private', 'owner', 'owner', '主人私聊刚说买显卡');
  const u1 = mk('wxdb:u-priv-1', 2, 'private', 'wxid_other', 'wxid_other', '路人私聊');
  const g1Local = mk('wxdb:g1-local', 3, 'group', 'g1@chatroom', 'owner', 'g1 本群发言');
  const g1Bridge = mk('wxdb:g1-bridge', 4, 'group', 'g1@chatroom', 'owner', 'g1 桥接桌宠与主人私聊');
  const g2Bridge = mk('wxdb:g2-bridge', 5, 'group', 'g2@chatroom', 'owner', 'g2 桥接桌宠');
  const g2GroupDep = mk('wxdb:g2-gdep', 6, 'group', 'g2@chatroom', 'm2', 'g2 仅引用隔壁群事实');
  const otherGrp = mk('wxdb:g3-src', 7, 'group', 'g3@chatroom', 'm3', 'g3 群事实');
  ledger.receive([o1, u1, g1Local, g1Bridge, g2Bridge, g2GroupDep, otherGrp]);
  const bindWork = (ev, sessionId) => {
    ledger.db.prepare('INSERT INTO event_work(event_id,session_id,request_id,created_at,expires_at) VALUES (?,?,?,?,?)')
      .run(ev.eventId, sessionId, req(ev.eventId), 10, 5000);
  };
  bindWork(u1, 's-other-priv');
  bindWork(g1Local, 's-g1');
  bindWork(g1Bridge, 's-g1');
  bindWork(g2Bridge, 's-g2');
  bindWork(g2GroupDep, 's-g2');

  const coopId = 'coopanion:' + JSON.stringify(['desk', 'ep-1', 'native-desktop:1']);
  for (const s of ['s-other-priv', 's-g1', 's-g2']) boundary.recordSession(s, engine.policy.revision);
  boundary.track(u1.eventId, 's-other-priv', [u1.eventId]);
  boundary.track(g1Local.eventId, 's-g1', [g1Local.eventId]);
  boundary.track(g1Bridge.eventId, 's-g1', [g1Bridge.eventId, o1.eventId, coopId]);
  boundary.track(g2Bridge.eventId, 's-g2', [g2Bridge.eventId, coopId]);
  boundary.track(g2GroupDep.eventId, 's-g2', [g2GroupDep.eventId, otherGrp.eventId]);

  // 1) 从 trustedRecentBridgeChats 移除 g1@chatroom（g1 仍在 trustedChats）：只作废 g1 的私聊/桌宠桥接回合，保留 g1 本地回合、g2 与路人私聊
  const rev0 = engine.policy.revision;
  engine.updateWechatPolicy({
    crossTalk: { mode: 'off' },
    memorySharing: {
      ownerUnified: true,
      ownerRecentBridge: true,
      ownerRecentHours: 4,
      ownerRecentItems: 4,
      trustedChats: ['g1@chatroom', 'g2@chatroom'],
      trustedRecentBridgeChats: ['g2@chatroom'],
      trustedRecentBridgeMode: 'overlap-or-recent',
    },
  });
  const rev1 = engine.policy.revision;
  assert.notEqual(rev1, rev0);
  assert.equal(engine.policy.canPreserveUnrelatedSince(rev0), true);
  assert.equal(boundary.repairPlan('s-other-priv').requests[0].safe, true);
  const g1Plan = boundary.repairPlan('s-g1');
  assert.equal(g1Plan.preserve, true);
  assert.equal(g1Plan.requests.find(r => r.eventId === g1Local.eventId)?.safe, true);
  assert.equal(g1Plan.requests.find(r => r.eventId === g1Bridge.eventId)?.safe, false);
  const g2Plan1 = boundary.repairPlan('s-g2');
  assert.equal(g2Plan1.requests.every(r => r.safe), true, '仍在桥接白名单内的 g2 不应被连坐清理');

  boundary.finishRepair('s-g2', g2Plan1, g2Plan1.requests.flatMap(r => r.requestIds), rev1);

  // 2) 模式由 overlap-or-recent（方案B）收紧为 overlap-only（方案A）：s-g2 含 coopanion: 依赖判不安全，仅含他群依赖与路人私聊保留
  engine.updateWechatPolicy({
    crossTalk: { mode: 'off' },
    memorySharing: {
      ownerUnified: true,
      ownerRecentBridge: true,
      ownerRecentHours: 4,
      ownerRecentItems: 4,
      trustedChats: ['g1@chatroom', 'g2@chatroom'],
      trustedRecentBridgeChats: ['g2@chatroom'],
      trustedRecentBridgeMode: 'overlap-only',
    },
  });
  const rev2 = engine.policy.revision;
  assert.notEqual(rev2, rev1);
  const g2Plan2 = boundary.repairPlan('s-g2');
  assert.equal(g2Plan2.requests.find(r => r.eventId === g2Bridge.eventId)?.safe, false);
  assert.equal(g2Plan2.requests.find(r => r.eventId === g2GroupDep.eventId)?.safe, true);
  assert.equal(boundary.repairPlan('s-other-priv').requests[0].safe, true);

  // 3) 放宽（A → B）或新增桥接群不应推进策略版本
  engine.updateWechatPolicy({
    crossTalk: { mode: 'off' },
    memorySharing: {
      ownerUnified: true,
      ownerRecentBridge: true,
      ownerRecentHours: 4,
      ownerRecentItems: 4,
      trustedChats: ['g1@chatroom', 'g2@chatroom'],
      trustedRecentBridgeChats: ['g1@chatroom', 'g2@chatroom'],
      trustedRecentBridgeMode: 'overlap-or-recent',
    },
  });
  assert.equal(engine.policy.revision, rev2);
  await engine.stop();

  // 4) 从旧版 baseline（缺少 3.3.3 两字段）升级并重复重启：完全幂等、不无故推进策略版本
  const oldRoot = mkdtempSync(path.join(tmpdir(), 'yuyu-upgrade-333-'));
  t.after(() => rmSync(oldRoot, { recursive: true, force: true }));
  const oldStore = new MemoryStore(path.join(oldRoot, 'memory.sqlite'), path.join(oldRoot, 'revocations.sqlite'));
  let revLegacy;
  try {
    const idSvc = new IdentityService(oldStore.journal);
    new MemoryPolicy({ store: oldStore, identity: idSvc, crossTalk: { mode: 'off' }, memorySharing: { ownerUnified: false, trustedChats: ['g1@chatroom'] } });
    idSvc.db.prepare('INSERT INTO core_policy_state(key,value,updated_at) VALUES (?,?,?)').run(
      'wechat.sharing-policy',
      JSON.stringify({
        version: 2,
        crossTalk: { mode: 'off' },
        memorySharing: { ownerUnified: false, ownerRecentBridge: false, ownerRecentHours: 4, ownerRecentItems: 4, trustedChats: ['g1@chatroom'] },
      }),
      100,
    );
    revLegacy = 'policy-1:' + idSvc.revision;
  } finally {
    oldStore.close();
  }
  const openLegacy = () => openMemoryEngine({
    directory: oldRoot,
    config: { accountId: 'account', crossTalk: { mode: 'off' }, memorySharing: { ownerUnified: false, trustedChats: ['g1@chatroom'] } },
    index: false,
  });
  const engA = await openLegacy();
  assert.equal(engA.policy.revision, revLegacy, '升级旧基线到 3.3.3 默认值不应误升策略版本');
  await engA.stop();
  const engB = await openLegacy();
  assert.equal(engB.policy.revision, revLegacy, '重复冷启动完全幂等');
  await engB.stop();
});

test('运行中换主立即失效旧会话和待发资格，重复启动不重复变更',async t=>{
  const directory=mkdtempSync(path.join(tmpdir(),'yuyu-owner-boundary-'));
  const ledger=new Ledger(':memory:');
  const binding={accountId:'bot',generation:'same'};
  const peer=chatId=>({chatType:'private',chatId,isMaster:true});
  const config={...binding,peers:[peer('A')],memoryEnabled:true};
  let engine=await openMemoryEngine({directory,config,index:false});
  t.after(async()=>{await engine.stop();ledger.close();rmSync(directory,{recursive:true,force:true});});
  const boundary=new WechatMemoryBoundary({...binding,ledger,policy:engine.policy});
  const eventId='wxdb:old-owner';
  ledger.receive([{...binding,...peer('A'),eventId,version:1,kind:'text',senderId:'A',text:'你好',sourceCursor:'1',sentAt:1}]);
  boundary.recordTurn(eventId,boundary.revision);
  boundary.recordSession('session-A');
  ledger.enqueue({eventId,sessionId:'session-A',turnId:'old',texts:['旧授权回复'],expiresAt:10000});
  assert.equal(boundary.canReply(eventId),true);
  engine.setInvalidationListener(()=>boundary.prune());
  config.peers=[peer('B')];
  engine.updateWechatPolicy(config);
  assert.equal(boundary.canReply(eventId),false);
  assert.equal(boundary.sessionCurrent('session-A'),false);
  assert.equal(ledger.claim('bot',2,20,'same'),null);
  const revision=engine.policy.revision;
  await engine.stop();
  engine=await openMemoryEngine({directory,config,index:false});
  assert.equal(engine.policy.revision,revision);
  assert.deepEqual(engine.identity.links().filter(l=>l.active).map(l=>l.subjectId),['B']);
});

test('无入站的群观察撤回后会话需修复，依赖该来源的草稿作废且迟到入站不会复活', async t => {
  const directory = mkdtempSync(path.join(tmpdir(), 'yuyu-revoke-'));
  const ledger = new Ledger(':memory:');
  const config = {accountId:'bot', generation:'epoch'};
  const core = await openMemoryEngine({directory,config,index:false});
  t.after(async()=>{await core.stop();ledger.close();rmSync(directory,{recursive:true,force:true});});
  const transportFile = path.join(directory,'transport.sqlite');
  const spool = new DatabaseSync(transportFile);
  const chatId='g@chatroom', shard='test.db', localId=1;
  const id='wxdb:'+createHash('sha256').update(JSON.stringify(['bot','epoch',chatId,shard,localId])).digest('hex');
  const common={version:1,...config,chatId,chatType:'group',sentAt:1000};
  const notice={...common,shard,localId,kind:'revoked',sourceEventId:id,eventId:'revoke:'+id};
  spool.exec('CREATE TABLE observations(source_id TEXT PRIMARY KEY,payload TEXT)');
  spool.prepare('INSERT INTO observations VALUES (?,?)').run(id,JSON.stringify({...common,shard,localId,sourceId:id,disposition:'revoked'}));
  spool.close();
  const dossiers=core.store.personDossiers;
  dossiers.saveSynthesis('peer',{summary:'最近的印象',impression:'常来群里聊天',sourceEventIds:[id]});
  assert.equal(dossiers.get('peer').sourceRevoked,false);
  const boundary=new WechatMemoryBoundary({...config,ledger,transportFile,policy:core.policy});
  const anchor={...common,eventId:'wxdb:anchor',sourceCursor:'2',senderId:'peer',kind:'text',text:'在吗'};
  ledger.receive([anchor]);
  boundary.recordSession('s',boundary.revision);
  boundary.recordTurn(anchor.eventId,boundary.revision);
  boundary.track(anchor.eventId,'s',[id]);
  const [commandId]=ledger.enqueue({eventId:anchor.eventId,sessionId:'s',turnId:'turn',texts:['我在'],expiresAt:60000});
  assert.throws(()=>ledger.revokeWechatSource({...notice,sentAt:1},boundary,1001));
  ledger.revokeWechatSource(notice,boundary,1001);
  assert.equal(core.policy.sourceIsRevoked(id),true);
  assert.ok(core.store.dossierRevocationRevision);
  assert.equal(dossiers.get('peer').sourceRevoked,true);
  assert.equal(boundary.sessionCurrent('s'),false);
  assert.equal(boundary.repairPlan('s').requests.find(row=>row.eventId===anchor.eventId).safe,false);
  assert.equal(ledger.status(commandId).status,'cancelled');
  assert.equal(ledger.receive([{...anchor,eventId:id}])[0].ignored,true);
});

test('向导默认跨聊切换到 off 只收紧一次策略',async t=>{
  const directory=mkdtempSync(path.join(tmpdir(),'yuyu-talk-default-'));
  const config={accountId:'bot',generation:'epoch',peers:[]};
  const core=await openMemoryEngine({directory,config,index:false});
  t.after(async()=>{await core.stop();rmSync(directory,{recursive:true,force:true});});
  const initial=core.policy.revision;
  core.updateWechatPolicy({...config,crossTalk:{mode:'off'}});
  const tightened=core.policy.revision;
  assert.notEqual(tightened,initial);
  core.updateWechatPolicy({...config,crossTalk:{mode:'off'}});
  assert.equal(core.policy.revision,tightened);
});

test('历史修复仅隔离不存在或 preset 不符的会话，保留其他绑定和待发',async t=>{
  const ledger=new Ledger(':memory:');
  t.after(()=>ledger.close());
  const scope={ledger,accountId:'bot',generation:'epoch'};
  const boundary=new WechatMemoryBoundary({...scope,policy:{revision:'1',sourceIsRevoked:id=>id==='obsolete'}});
  const peers=['missing','mismatch','valid'].map(chatId=>({chatId,chatType:'private',displayName:chatId}));
  const repaired=[];
  let count=0;
  const sessions={createInWorkspace:async()=>peers[count++]?.chatId??'replacement',async repairHistory(id,plan){
    repaired.push(id);
    if(id==='missing')throw Object.assign(Error(),{code:'session/not-found'});
    if(id==='mismatch')throw Error('绑定会话不属于羽羽 preset');
    return plan.requests.flatMap(r=>r.requestIds);
  }};
  const dispatcher=new TextDispatcher({...scope,boundary,peers,sessions,workspace:{id:'ws'},signal:new AbortController().signal,now:()=>100});
  for(const peer of peers){
    const id=peer.chatId,eventId='wxdb:'+id;
    await dispatcher.ensureSession(peer);
    ledger.receive([{...peer,version:1,accountId:'bot',generation:'epoch',eventId,senderId:id,kind:'text',text:'你好',sentAt:1,sourceCursor:'{"shard":"test","localId":1}'}]);
    boundary.recordTurn(eventId,'1');
    ledger.db.prepare('INSERT INTO core_wechat_session_revocation_sources VALUES (?,?)').run(id,'obsolete');
    ledger.enqueue({eventId,sessionId:id,turnId:id,texts:['好'],expiresAt:99999});
  }
  const repair=sessions.repairHistory;
  sessions.repairHistory=async()=>{throw Error('temporary disconnect');};
  await assert.rejects(dispatcher.tick(),/temporary disconnect/);
  assert.equal(boundary.pendingRepairs().length,3);
  sessions.repairHistory=repair;
  await dispatcher.tick();
  assert.deepEqual(repaired.sort(),['mismatch','missing','valid']);
  assert.deepEqual(ledger.db.prepare('SELECT session_id FROM conversation_bindings').all().map(r=>r.session_id),['valid']);
  assert.deepEqual(ledger.db.prepare('SELECT status FROM outbox ORDER BY seq').all().map(r=>r.status),['cancelled','cancelled','pending']);
  assert.equal((await dispatcher.ensureSession(peers[0])).session_id,'replacement');
  assert.deepEqual(boundary.pendingRepairs(),[]);
});

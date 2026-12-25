import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { MemoryStore } from '../src/memory/store.js';
import { MemoryPolicy } from '../src/core/policy.js';
import { createTransportServer } from '../src/delivery/transport-server.js';
import { IdentityService } from '../src/core/identity.js';
import { DialogueArchive } from '../src/memory/dialogue.js';
import { SelfGrowth } from '../src/memory/self-growth.js';
import { Diary } from '../src/memory/diary.js';
import { PersonaService } from '../src/agent/persona-service.js';
import { createNativeContext } from '../src/adapters/coopanion/native-context.js';
import { WechatMemoryBoundary } from '../src/adapters/wechat/memory-boundary.js';
import { TextDispatcher } from '../src/harness/text-dispatcher.js';
import { Ledger } from '../src/delivery/ledger.js';

const day = 86400000;
const privateScope = JSON.stringify(['wechat','account','epoch','private','owner']);
const groupScope = JSON.stringify(['wechat','account','epoch','group','room@chatroom']);
const wx = value => 'wxdb:' + Number(value).toString(16).padStart(64,'0');
const initial = Date.parse('2026-12-05T12:00:00+08:00');
const empty = { text: '', traitIds: [], items: [] };
const trait = { kind:'interest', topic:'game.arknights', text:'聊明日方舟时，我更喜欢动脑配队和算部署顺序。', reason:'一直在聊配队', direction:'support' };

function fixture(t, { legacy = false } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'yuyu-growth-v2-'));
  const store = new MemoryStore(path.join(dir,'memory.sqlite'),path.join(dir,'revocations.sqlite'));
  const ledger = new Ledger(path.join(dir,'host.sqlite'));
  t.after(() => { ledger.close(); store.close(); rmSync(dir,{recursive:true,force:true}); });
  const revoked = new Set();
  new IdentityService(store.journal);
  store.policy = { revision:'policy-1:0', sourceIsRevoked:id=>revoked.has(id) };
  if (legacy) {
    store.db.exec(`CREATE TABLE IF NOT EXISTS self_growth_exchanges(
      id TEXT PRIMARY KEY,scope TEXT NOT NULL,input_id TEXT NOT NULL,reply_id TEXT NOT NULL,input TEXT NOT NULL,
      reply TEXT NOT NULL,at INTEGER NOT NULL,processed INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS self_growth_traits(
        id TEXT PRIMARY KEY,kind TEXT NOT NULL,topic TEXT NOT NULL,text TEXT NOT NULL,reason TEXT NOT NULL,
        evidence TEXT NOT NULL,stage TEXT NOT NULL,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL)`);
    store.db.prepare('INSERT INTO self_growth_exchanges VALUES(?,?,?,?,?,?,?,1)')
      .run('old-ex',privateScope,wx(81),wx(82),'听术力口吗','很常听术力口',initial);
    store.db.prepare('INSERT INTO self_growth_traits VALUES(?,?,?,?,?,?,?,?,?)')
      .run('old-trait','taste','taste.vocaloid','平时听术力口，常挑节奏轻快一点的歌。','',JSON.stringify(['old-ex']),'stable',initial,initial);
  }
  let now = initial;
  const dialogue = new DialogueArchive({ store, policy:store.policy });
  const open = () => new SelfGrowth(store,{now:()=>now,dialogue});
  const growth = open();
  const capture = (n, { scope = privateScope, speakerId = 'owner', injectedTraitIds = [],
    reply = `配队时这回我想把第${n}个位置先留给先锋。`, followup } = {}) => {
    growth.capture({ scope, speakerId, injectedTraitIds, inputId:wx(n*4), replyId:wx(n*4+1),
      input:`明日方舟的第${n}套队伍怎么配？`, reply, at:now });
    if(followup) {
      const [,accountId,epoch,,conversationId]=JSON.parse(scope);
      dialogue.record({ channel:'wechat',accountId,epoch,conversationId,eventId:wx(n*4+2),role:'user',
        speakerId,occurredAt:now+1,text:followup });
    }
    return store.db.prepare('SELECT * FROM self_growth_exchanges WHERE reply_id=?').get(wx(n*4+1));
  };
  const apply = (rows, overrides = {}) => growth.apply(rows, { observations:[{ ...trait,
    evidence:rows.map(row=>({id:row.id,valence:'positive'})), ...overrides }] });
  return { store, ledger, dialogue, growth, open, revoked, capture, apply, advance:ms=>{now+=ms;}, now:()=>now };
}

test('旧库增量迁移可重复，已有稳定倾向按别名命中且无关话题不注入', t => {
  const { growth, open } = fixture(t,{legacy:true});
  assert.match(open().matchForTurn('说说 Vocaloid 的新歌').text,/术力口/u);
  assert.deepEqual(growth.matchForTurn('明天几点下雨？'),empty);
  const columns = growth.db.prepare('PRAGMA table_info(self_growth_traits)').all();
  assert.equal(columns.filter(column=>column.name==='prior_text').length,1);
  assert.equal(growth.list()[0].id,'old-trait');
});

test('改观晋升保存旧看法与原因，旧来源撤回后不引回旧看法', t => {
  const { growth, revoked, capture, apply, advance } = fixture(t);
  const first = capture(1);
  apply([first]); advance(day); apply([capture(2)]);
  assert.deepEqual(growth.matchForTurn('天气如何？'),empty);
  const revision={direction:'revise',text:'现在聊明日方舟，我反而更喜欢简单几步能打过去的队伍。',reason:'后来更享受轻松通关'};
  apply([capture(3)],revision);
  assert.match(growth.matchForTurn('明日方舟').text,/算部署顺序/u);
  advance(day); apply([capture(4)],revision);
  const [item]=growth.matchForTurn('Arknights').items;
  assert.equal(item.prior_text,trait.text);
  assert.match(growth.matchForTurn('Arknights').text,/以前更偏/u);
  assert.equal(growth.list().find(row=>row.id===item.id).changed_reason,revision.reason);
  revoked.add(first.input_id);
  assert.match(growth.matchForTurn('Arknights').text,/简单几步/u);
  assert.doesNotMatch(growth.matchForTurn('Arknights').text,/算部署顺序/u);
  advance(181*day);
  assert.deepEqual(growth.matchForTurn('明日方舟'),empty);
});

test('自注入回合只延长活跃时间，负面回合零分，群单人跨天也无法独立晋升', t => {
  const { growth, capture, apply, advance } = fixture(t);
  apply([capture(1)]); advance(day); apply([capture(2)]);
  const before=growth.list()[0];
  advance(179*day);
  const echo=capture(3,{injectedTraitIds:[before.id]});
  apply([echo]);
  const updated=growth.list()[0];
  assert.equal(updated.evidence_score,before.evidence_score);
  assert.equal(updated.evidence.length,before.evidence.length);
  assert.ok(updated.updated_at>before.updated_at);
  advance(2*day);
  assert.match(growth.matchForTurn('明日方舟').text,/算部署顺序/u);
  const negative=capture(4,{followup:'闭嘴，别说了'});
  apply([negative],{topic:'game.negative'});
  assert.equal(growth.list().some(row=>row.topic==='game.negative'),false);
  assert.equal(growth.db.prepare('SELECT followup_valence FROM self_growth_exchanges WHERE id=?').get(negative.id).followup_valence,'negative');
  const groupOptions={scope:groupScope,speakerId:'fixture-member-one'};
  const groupTrait={topic:'game.group',kind:'opinion'};
  const groupRows=[capture(5,groupOptions),capture(6,groupOptions)];
  advance(day);
  groupRows.push(capture(7,groupOptions));
  apply(groupRows,groupTrait);
  const pending=growth.list().find(row=>row.topic==='game.group');
  assert.deepEqual([pending.evidence_score,pending.speaker_count,pending.stage],[2.25,1,'candidate']);
  const second=capture(8,{...groupOptions,speakerId:'fixture-member-two'});
  assert.notEqual(second.speaker_id,'fixture-member-two');
  apply([second],{...groupTrait,evidence:[second.id]});
  const stable=growth.list().find(row=>row.topic==='game.group');
  assert.deepEqual([stable.evidence_score,stable.speaker_count,stable.stage],[2.625,2,'stable']);
});

test('群归档先略过乙的地铁抱怨，仅甲延续先锋话题的评价可用于高光',t=>{
  const {growth,dialogue,capture}=fixture(t);
  const row=capture(12,{scope:groupScope,speakerId:'alice'});
  const add=(n,speakerId,text)=>dialogue.record({channel:'wechat',accountId:'account',epoch:'epoch',
    conversationId:'room@chatroom',eventId:wx(100+n),speakerId,role:'user',text,occurredAt:row.at+n});
  add(1,'bob','地铁好烦，怎么还不来');
  add(2,'alice','地铁真的好烦');
  assert.equal(growth.followupEvidence(row),null);
  add(3,'alice','先锋这个位置确实不错，我也试试');
  assert.equal(growth.followupEvidence(row).id,wx(103));
  growth.apply([row],{observations:[],highlight:{exchangeId:row.id,replyText:row.reply,
    contextHint:'商量先锋的位置',sceneTag:'配队'}});
  assert.equal(growth.admin('highlights').items.length,1);
  const saved=growth.db.prepare('SELECT * FROM self_growth_exchanges WHERE id=?').get(row.id);
  assert.equal(saved.followup_id,wx(103));
  assert.doesNotMatch(JSON.stringify(saved),/alice|bob/u);
});

test('高光过滤无来源、负面、保密、黑话和八股，独立提交合规观察', t => {
  const { growth, capture, advance } = fixture(t);
  const bad = [
    ['这句话很稳，继续吧。','商量怎么搭配','哈哈好啊'],
    ['我想再琢磨一下怎么配。','这件事不能告诉别人','哈哈好啊'],
    ['我想再琢磨一下怎么配。','商量价值重构','哈哈好啊'],
    ['我想再琢磨一下怎么配。','商量怎么搭配','你闭嘴吧'],
    ['我想再琢磨一下怎么配。','商量怎么搭配',undefined],
  ];
  for(const [index,[replyText,contextHint,followup]] of bad.entries()) {
    const row=capture(index+10,{reply:replyText,followup});
    growth.apply([row],{observations:[{...trait,evidence:[row.id]}],
      highlight:{exchangeId:row.id,replyText,contextHint,sceneTag:'闲聊'}});
    advance(day);
  }
  assert.equal(growth.list()[0].stage,'stable');
  assert.equal(growth.list()[0].evidence_score,2);
  assert.deepEqual(growth.admin('highlights').items,[]);
  const exchange=capture(20,{followup:'好呀，下次试试！'});
  growth.apply([exchange],{observations:[],highlight:{exchangeId:exchange.id,
    replyText:'模型自己另编的一句话。',contextHint:'商量怎么搭配',sceneTag:'闲聊'}});
  assert.deepEqual(growth.admin('highlights').items,[]);
});

test('高光统一池按内容去重、最多五条，可停用和驳回，撤回反应后立即撤出人设', t => {
  const { growth, capture, advance, revoked } = fixture(t);
  for(let n=1;n<=6;n++) {
    const row=capture(n,{followup:'好呀，这个点子不错！'});
    const result={observations:[],highlight:{exchangeId:row.id,contextHint:'商量怎么搭配',replyText:row.reply,sceneTag:'聊游戏'}};
    growth.apply([row],result);
    growth.apply([row],result);
    advance(day);
  }
  const { items }=growth.admin('highlights');
  assert.equal(items.length,6);
  assert.equal(growth.highlightsContext(),'');
  for(const item of items.slice(0,5)) growth.admin('highlight-approve',item);
  assert.throws(()=>growth.admin('highlight-approve',items[5]),/先停用一条/u);
  growth.admin('highlight-disable',items[0]);
  growth.admin('highlight-reject',items[0]);
  growth.admin('highlight-approve',items[5]);
  const persona=new PersonaService({service:{snapshot:({scene})=>({ok:true,revision:'fixture',text:scene})}});
  persona.highlightsContext=options=>growth.highlightsContext(options);
  persona.highlightSourceIsRevoked=id=>revoked.has(id);
  const stable=persona.snapshot('wechat-group');
  persona.beginTurn('group','wechat-group','turn');
  for(const scene of ['wechat-private','desktop-private','wechat-group']) {
    assert.match(persona.snapshot(scene).text,/高光语感参考/u);
    assert.equal(persona.snapshot(scene).text.slice(scene.length),stable.text.slice('wechat-group'.length));
  }
  const source=growth.db.prepare('SELECT followup_id FROM self_growth_exchanges WHERE id=?').get(items[5].exchange_id);
  revoked.add(source.followup_id);
  assert.equal(growth.admin('highlights').approvedCount,4);
  assert.equal(growth.admin('highlights').items.find(item=>item.id===items[5].id).status,'needs-review');
  assert.ok(!growth.highlightsContext().includes(items[5].reply_text));
  assert.equal(persona.textFor('group'),'wechat-group');
  assert.ok(!persona.beginTurn('group','wechat-group','turn').text.includes(items[5].reply_text));
  assert.notEqual(persona.snapshot('wechat-group').revision,stable.revision);
});

test('微信 owner 回读并追踪合法来源，群和非主人不读取；撤回停止日记与 L2', async t => {
  const { store, ledger, growth, capture, apply, advance, now, revoked } = fixture(t);
  const original=capture(1);
  apply([original]); advance(day); apply([capture(2)]);
  const sourceId=wx(300), imageId=wx(299), missingId=wx(298);
  const diary=new Diary({store});
  diary.save('2026-12-05','private','ready',{title:'夜里的雨',body:'听了一会雨声，心里挺安静。',sources:[{id:sourceId},{id:imageId},{id:missingId},{id:'work:private-summary'}]});
  let calls=0;
  const boundary=new WechatMemoryBoundary({ledger,policy:store.policy,accountId:'account',generation:'epoch'});
  const common={version:1,accountId:'account',generation:'epoch',kind:'text',chatType:'private',chatId:'owner',senderId:'owner',
    sourceCursor:JSON.stringify({shard:'msg',localId:300}),sentAt:now(),text:'明日方舟的配队'};
  ledger.receive([{...common,eventId:sourceId,sentAt:now()-day},
    {...common,eventId:imageId,kind:'image',text:'[图片]',media:{error:'fixture-unavailable'},sentAt:now()-day}]);
  ledger.db.prepare("UPDATE inbox SET state='ignored' WHERE event_id IN (?,?)").run(sourceId,imageId);
  const event={...common,eventId:wx(301),sourceCursor:JSON.stringify({shard:'msg',localId:301})};
  const submitted=[];
  const sessions={createInWorkspace:async()=> 'session',final:async()=>({status:'absent'}),
    submit:async request=>{submitted.push(request.text);}};
  const controller=new AbortController();
  t.after(()=>controller.abort());
  const dispatcher=new TextDispatcher({ledger,boundary,sessions,regularGroupSessions:sessions,accountId:'account',generation:'epoch',
    workspace:{id:'fixture'},signal:controller.signal,now,peers:[
      {chatType:'private',chatId:'owner',isMaster:true},{chatType:'private',chatId:'guest'},
      {chatType:'group',chatId:'room@chatroom',groupMode:'regular'}],
    diary:{recentRecall:opts=>{calls++;return diary.recentRecall(opts);}},selfGrowth:growth});
  assert.doesNotMatch(dispatcher.turnBody({...event,chatId:'guest',senderId:'guest'},false),/夜里的雨/u);
  assert.doesNotMatch(dispatcher.turnBody({...event,chatType:'group',chatId:'room@chatroom'},true),/夜里的雨/u);
  assert.equal(calls,0);
  assert.match(dispatcher.turnBody(event,false),/夜里的雨/u);
  const fitsSession=boundary.fitsSession.bind(boundary);
  boundary.fitsSession=(id,ids,others)=>!ids.includes(sourceId)&&fitsSession(id,ids,others);
  assert.doesNotMatch(dispatcher.turnBody(event,false,'','','session',new Set()),/夜里的雨/u);
  boundary.fitsSession=fitsSession;
  ledger.receive([event]);
  await dispatcher.tick();
  assert.match(submitted.at(-1),/夜里的雨/u);
  assert.match(submitted.at(-1),/你平时对这事/u);
  assert.deepEqual(JSON.parse(ledger.db.prepare('SELECT injected_trait_ids FROM event_work WHERE event_id=?')
    .get(event.eventId).injected_trait_ids),growth.matchForTurn(event.text).traitIds);
  assert.ok(boundary.dependencies(event.eventId).some(proof=>proof.sourceEventId===sourceId));
  const pure = ledger.db.prepare('SELECT source_id FROM core_wechat_revocation_sources WHERE event_id=?').all(event.eventId).map(row=>row.source_id);
  assert.ok([imageId,missingId,'work:private-summary'].every(id=>pure.includes(id)));
  revoked.add(sourceId); revoked.add(original.input_id);
  assert.equal(boundary.dependencies(event.eventId),null);
  assert.doesNotMatch(dispatcher.turnBody(event,false),/夜里的雨|算部署顺序/u);
});

test('桌宠主人私聊回读私密日记，非主人上下文不读取，撤回后旧上下文失效', async t => {
  const { store, now, revoked }=fixture(t);
  const sourceId=wx(900);
  const diary=new Diary({store});
  diary.save('2026-12-05','private','ready',{title:'桌前的雨',body:'听着很放松。',sources:[{id:sourceId}]});
  let identity={accountId:'pet',epoch:'epoch',conversationId:'desktop-private',principalId:'person:owner'};
  let calls=0;
  const core={store,policy:store.policy,identity:{db:store.journal,coopanion:()=>({chatType:'desktop',chatId:'desktop-private'}),
    principal:()=>identity.principalId},diary:{recentRecall:opts=>{calls++;return diary.recentRecall(opts);}}};
  const native=createNativeContext({core,now,currentIdentity:()=>identity,accepting:()=>true,
    snapshot:()=>({characterId:'yuyu',scene:'desktop-private',personaRevision:'fixture',styleRevision:'fixture',
      policyRevision:core.policy.revision,degraded:false,context:{persona:{text:'羽羽的人设'}}}),
    memorySources:{checkContext:async()=>true}});
  const signal=new AbortController().signal;
  identity={...identity,principalId:'person:guest'};
  assert.equal((await native.prepare({query:''},identity,signal)).memoryText,'');
  assert.equal(calls,0);
  identity={...identity,principalId:'person:owner'};
  const context=await native.prepare({query:''},identity,signal);
  assert.match(context.memoryText,/桌前的雨/u);
  assert.doesNotMatch(context.personaText,/桌前的雨/u);
  revoked.add(sourceId);
  await assert.rejects(native.check(context,identity,signal),{code:'core.context-stale'});
  assert.equal((await native.prepare({query:''},identity,signal)).memoryText,'');
});

test('第 5、6 条高光连击审批仅一条成功，重复提交也不能超过硬顶', async t => {
  const { growth, open, capture, advance } = fixture(t);
  for (let i=1; i<=6; i++) {
    const exchange = capture(i,{followup:'好啊，下次再试！'});
    growth.apply([exchange],{observations:[],highlight:{exchangeId:exchange.id,
      contextHint:'聊聊队伍搭配',replyText:exchange.reply,sceneTag:'闲聊'}});
    advance(day);
  }
  const {items} = growth.admin('highlights');
  const secondHandler = open();
  assert.equal(items.length,6);
  for (const item of items.slice(0,4)) growth.admin('highlight-approve',item);
  const approvals = await Promise.allSettled([
    Promise.resolve().then(()=>growth.admin('highlight-approve',items[4])),
    Promise.resolve().then(()=>secondHandler.admin('highlight-approve',items[5])),
  ]);
  assert.deepEqual(approvals.map(result=>result.status),['fulfilled','rejected']);
  assert.match(approvals[1].reason.message,/先停用一条/u);
  assert.equal(secondHandler.admin('highlight-approve',items[4]).ok,true);
  assert.equal(growth.admin('highlights').approvedCount,5);
  assert.equal(growth.db.prepare("SELECT count(*) n FROM self_growth_highlights WHERE status='approved'").get().n,5);
  assert.equal(growth.admin('highlights').items.find(item=>item.id===items[5].id).status,'candidate');
});

test('同一输入的三个气泡只有一份证据，且撤回任一气泡会使其失效', t => {
  const {growth,capture,apply,advance,revoked,now} = fixture(t);
  const first=capture(1);
  for (const [id,reply] of [[701,'第一个位置留给先锋。'],[702,'也可以加个近卫补输出。']]) {
    growth.capture({scope:first.scope,inputId:first.input_id,replyId:wx(id),input:first.input,reply,at:now()});
  }
  advance(day);
  assert.deepEqual(growth.batch(),[]);
  const bubbleRows=growth.db.prepare('SELECT * FROM self_growth_exchanges WHERE input_id=?').all(first.input_id);
  assert.equal(bubbleRows.length,3);
  apply(bubbleRows);
  assert.equal(growth.list()[0].evidence_score,1);
  assert.equal(growth.list()[0].stage,'candidate');
  growth.capture({scope:first.scope,inputId:first.input_id,replyId:wx(703),input:first.input,reply:'最后一个气泡。',at:now()});
  assert.equal(growth.db.prepare('SELECT processed FROM self_growth_exchanges WHERE reply_id=?').get(wx(703)).processed,1);
  revoked.add(wx(703));
  assert.equal(growth.list()[0].stage,'needs-review');
});

test('注入原有 stable 倾向不能为同话题的改观或另一维度积累证据', t => {
  const {growth,capture,apply,advance}=fixture(t);
  apply([capture(1)]); advance(day); apply([capture(2)]);
  const stable=growth.list()[0];
  advance(day);
  const echo=capture(3,{injectedTraitIds:[stable.id]});
  const revision={direction:'revise',text:'现在聊明日方舟，我更愿意随手选几个常用角色。',reason:'想试试别的打法'};
  apply([echo],revision);
  apply([echo],{...revision,kind:'opinion',direction:'support'});
  const after=growth.list();
  assert.equal(after.length,1);
  assert.equal(after[0].evidence_score,stable.evidence_score);
  assert.equal(after[0].evidence.length,stable.evidence.length);
  assert.ok(after[0].updated_at>stable.updated_at);
});

function dispatcherFixture(t, {ledger,now,growth,boundary,diary,rotation}) {
  const submitted=[], repairs=[];
  const controller=new AbortController();
  t.after(()=>controller.abort());
  let next=0;
  const sessions={
    createInWorkspace:async()=> 'session-'+(++next),
    final:async()=>({status:'absent'}),
    submit:async request=>submitted.push(request),
    repairHistory:async(sessionId,plan)=>{
      repairs.push({sessionId,plan});
      return plan.preserve ? plan.requests.filter(request=>request.safe).flatMap(request=>request.requestIds) : [];
    },
  };
  const persona=new PersonaService({service:{snapshot:()=>({ok:true,revision:'fixture',text:'合成测试人设'})}});
  persona.highlightsContext=options=>growth?.highlightsContext(options);
  persona.highlightSourceIsRevoked=id=>boundary.sourceRevoked(id);
  const dispatcher=new TextDispatcher({ledger,boundary,sessions,regularGroupSessions:sessions,accountId:'account',generation:'epoch',
    workspace:{id:'fixture'},signal:controller.signal,now,peers:[
      {chatType:'private',chatId:'owner',isMaster:true},
      {chatType:'group',chatId:'room@chatroom',groupMode:'regular'}],
    sessionRotation:rotation,diary,selfGrowth:growth,persona});
  const input = (n,extra={}) => ({version:1,eventId:wx(n),accountId:'account',generation:'epoch',kind:'text',chatType:'private',
    chatId:'owner',senderId:'owner',sourceCursor:JSON.stringify({shard:'msg',localId:n}),sentAt:now(),text:'平时下班后会做点什么？',...extra});
  const queue = async event => {
    ledger.receive([event]);
    await dispatcher.tick();
    const work=ledger.db.prepare('SELECT * FROM event_work WHERE event_id=?').get(event.eventId);
    assert.ok(work?.input_text,'应已提交给原生会话');
    const [command]=ledger.enqueue({eventId:event.eventId,sessionId:work.session_id,turnId:work.request_id,texts:['这是待发回复。'],
      expiresAt:now()+600000});
    return {command,sessionId:work.session_id,eventId:event.eventId};
  };
  return {dispatcher,submitted,repairs,input,queue};
}

test('微信和桌宠高光在私聊、群聊只追踪撤回，收紧共享后保留待发，源撤回后立即修复', async t => {
  const {store,ledger,dialogue,growth,capture,now}=fixture(t);
  const identity=new IdentityService(store.journal);
  identity.ensureWechatOwner({accountId:'account',subjectId:'owner'});
  const policy=new MemoryPolicy({store,identity,memorySharing:{ownerUnified:true,trustedChats:['room@chatroom']}});
  const wxExchange=capture(30,{followup:'这个办法不错，下次试试！'});
  const petEvent=n=>'coopanion:'+JSON.stringify(['pet','pet-epoch',String(n)]);
  const scope=JSON.stringify(['coopanion','pet','pet-epoch','desktop-private']);
  growth.capture({scope,inputId:petEvent(1),replyId:petEvent(2),input:'下雨时一般喜欢做什么？',
    reply:'我喜欢一边听雨一边给窗台的绿植浇水。',at:now()});
  dialogue.record({channel:'coopanion',accountId:'pet',epoch:'pet-epoch',conversationId:'desktop-private',
    eventId:petEvent(3),role:'user',speakerId:'pet-owner',occurredAt:now()+1,text:'我也喜欢听雨！'});
  const petExchange=growth.db.prepare('SELECT * FROM self_growth_exchanges WHERE reply_id=?').get(petEvent(2));
  for (const exchange of [wxExchange,petExchange]) {
    growth.apply([exchange],{observations:[],highlight:{exchangeId:exchange.id,
      contextHint:'聊聊平时的小习惯',replyText:exchange.reply,sceneTag:'闲聊'}});
  }
  const samples=growth.admin('highlights').items;
  assert.equal(samples.length,2);
  for (const sample of samples) growth.admin('highlight-approve',sample);
  const boundary=new WechatMemoryBoundary({ledger,policy,accountId:'account',generation:'epoch'});
  const {dispatcher,input,queue,repairs}=dispatcherFixture(t,{ledger,now,growth,boundary});
  const privateReply=await queue(input(801));
  const groupReply=await queue(input(802,{chatType:'group',chatId:'room@chatroom',senderId:'member',mentionedSelf:true}));
  const replies=[privateReply,groupReply];
  for (const reply of replies) {
    const sources=ledger.db.prepare('SELECT source_id FROM core_wechat_revocation_sources WHERE event_id=?')
      .all(reply.eventId).map(row=>row.source_id);
    assert.ok(sources.includes(wxExchange.input_id)&&sources.includes(petEvent(1)));
    assert.equal(boundary.canReply(reply.eventId),true);
  }
  assert.equal(ledger.db.prepare('SELECT count(*) n FROM core_external_sources').get().n,0);
  const token='fixture-transport-only-token-123456789';
  const server=await createTransportServer({ledger,boundary,accountId:'account',generation:'epoch',token,now});
  try {
    const claim=async()=> (await (await fetch(server.url+'/claim',{method:'POST',headers:{
      authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify({version:1,accountId:'account',generation:'epoch'})})).json()).command;
    policy.memorySharing={...policy.memorySharing,ownerUnified:false,trustedChats:[]};
    identity.change('memory.sharing-tightened',{actorId:'fixture',reason:'关闭共享'},()=>{});
    assert.equal(await claim(),null);
    for (const reply of replies) {
      assert.equal(ledger.status(reply.command).status,'pending');
      const plan=boundary.repairPlan(reply.sessionId);
      assert.equal(plan.preserve,true);
      assert.equal(plan.requests.find(row=>row.eventId===reply.eventId)?.safe,true);
    }
    await dispatcher.tick();
    assert.equal(repairs.length,2);
    for (const reply of replies) {
      assert.equal(ledger.status(reply.command).status,'pending');
      assert.equal(boundary.canReply(reply.eventId),true);
    }
    assert.equal(boundary.sourceChanged(groupReply.eventId,petEvent(1)),true);
    for (const reply of replies) {
      assert.equal(boundary.canReply(reply.eventId),false);
      assert.equal(boundary.sessionCurrent(reply.sessionId),false);
      assert.equal(boundary.repairPlan(reply.sessionId).requests.find(row=>row.eventId===reply.eventId)?.safe,false);
    }
    assert.equal(await claim(),null);
    await dispatcher.tick();
    for (const reply of replies) {
      assert.equal(ledger.status(reply.command).status,'cancelled');
      assert.equal(boundary.sessionCurrent(reply.sessionId),true);
    }
  } finally { await server.close(); }
});

test('高光启用、会话轮转关闭时，超字数的多轮私聊保留原历史', async t => {
  const {store,ledger,growth,capture,now}=fixture(t);
  const exchange=capture(9,{followup:'好呀，我也想试试！'});
  growth.apply([exchange],{observations:[],highlight:{exchangeId:exchange.id,
    contextHint:'商量怎么搭配',replyText:exchange.reply,sceneTag:'闲聊'}});
  growth.admin('highlight-approve',growth.admin('highlights').items[0]);
  const boundary=new WechatMemoryBoundary({ledger,policy:store.policy,accountId:'account',generation:'epoch'});
  const {dispatcher,input,queue,repairs,submitted}=dispatcherFixture(t,{ledger,now,growth,boundary,rotation:{enabled:false}});
  dispatcher.rotation={...dispatcher.rotation,maxChars:500};
  const clear=t.mock.method(dispatcher,'clearSessionHistory');
  const first=await queue(input(901,{text:'想继续聊之前说过的事。'.repeat(65)}));
  const second=await queue(input(902,{text:'接着前面的话题继续聊。'.repeat(65)}));
  assert.equal(first.sessionId,second.sessionId);
  assert.equal(submitted.length,2);
  assert.ok(ledger.sessionUsage(first.sessionId).chars>500);
  assert.equal(ledger.sessionUsage(first.sessionId).turns,2);
  assert.equal(clear.mock.callCount(),0);
  assert.deepEqual(repairs,[]);
  assert.equal(ledger.status(first.command).status,'pending');
});

test('解绑微信主人后即使聊天登记仍为主人，也停止私密日记回读', async t => {
  const {store,ledger,now}=fixture(t);
  const identity=new IdentityService(store.journal);
  identity.ensureWechatOwner({accountId:'account',subjectId:'owner'});
  const policy=new MemoryPolicy({store,identity});
  const diary=new Diary({store});
  diary.save('2026-12-05','private','ready',{title:'私人印象',body:'昨天下雨，听着很安静。'});
  const readRecall=t.mock.method(diary,'recentRecall');
  const boundary=new WechatMemoryBoundary({ledger,policy,accountId:'account',generation:'epoch'});
  const {dispatcher,input}=dispatcherFixture(t,{ledger,now,boundary,diary});
  assert.match(dispatcher.turnBody(input(903),false),/私人印象/u);
  identity.unlinkOwner({channel:'wechat',accountId:'account',subjectId:'owner',actorId:'fixture',reason:'解绑'});
  assert.equal(dispatcher.chatOf('owner').isMaster,true);
  assert.doesNotMatch(dispatcher.turnBody(input(904),false),/私人印象/u);
  assert.equal(readRecall.mock.callCount(),1);
});

test('异步正文准备期间源撤回，回滚同步清理本轮纯撤回和日记依赖', async t => {
  const {store,ledger,now,revoked}=fixture(t);
  const diary=new Diary({store});
  diary.save('2026-12-05','private','ready',{title:'回滚前的私密日记',body:'我记得雨声。',sources:[{id:'work:source'}]});
  const boundary=new WechatMemoryBoundary({ledger,policy:store.policy,accountId:'account',generation:'epoch'});
  const {dispatcher,input,submitted}=dispatcherFixture(t,{ledger,now,boundary,diary});
  t.mock.method(dispatcher,'turnText',async(_event,body)=>{
    assert.match(body,/回滚前的私密日记/u);
    await Promise.resolve();
    revoked.add('work:source');
    return body;
  });
  const event=input(905);
  ledger.receive([event]);
  await dispatcher.tick();
  assert.deepEqual(submitted,[]);
  assert.equal(ledger.db.prepare('SELECT state FROM inbox WHERE event_id=?').get(event.eventId).state,'received');
  for (const table of ['core_wechat_revocation_sources','core_wechat_session_revocation_sources',
    'core_wechat_diary_deps','core_wechat_session_diary_deps']) {
    assert.equal(ledger.db.prepare('SELECT count(*) n FROM '+table).get().n,0,table);
  }
});

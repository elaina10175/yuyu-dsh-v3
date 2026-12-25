 import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {MemoryStore} from '../src/memory/store.js';
import {MemoryRetrieval} from '../src/memory/retrieval.js';
import {GrowthJournal} from '../src/memory/growth.js';
import {IdentityService} from '../src/core/identity.js';
import {MemoryPolicy} from '../src/core/policy.js';
import {MemoryCoordinator} from '../src/memory/coordinator.js';
import {WechatMemoryBoundary} from '../src/adapters/wechat/memory-boundary.js';
import {Ledger} from '../src/delivery/ledger.js';
import {TextDispatcher} from '../src/harness/text-dispatcher.js';
import {renderPersonCards} from '../src/memory/person-card.js';
import {extractGroupMemories} from '../src/memory/group-extractor.js';
import {createDesktopMemorySources} from '../src/adapters/coopanion/memory-sources.js';
import {createNativeContext} from '../src/adapters/coopanion/native-context.js';

const ACCOUNT='fixture-account';
const OWNER='owner-uid';
const MEMBER='member-a';
const GROUP='10000000004@chatroom';
const OTHER_GROUP='999@chatroom';

function root(){return mkdtempSync(path.join(tmpdir(),'yuyu-people-'));}
function cleanup(t,dir,close){t.after(()=>close?.());t.after(()=>rmSync(dir,{recursive:true,force:true}));}
function makeStore(t,clock){
 const dir=root();
 const store=new MemoryStore(path.join(dir,'memory.sqlite'),path.join(dir,'revocations.sqlite'),{now:()=>clock.now});
 cleanup(t,dir,()=>store.close());
 return store;
}
function remember(store,{chatType,chatId,senderId,text,eventId,at}){
 return store.bind({accountId:ACCOUNT,chatType,chatId,senderId},{kind:'admitted-message',eventId,text,sentAt:at}).rememberExplicit();
}

test('新私聊人物卡按北京时段显示准备、可问一次和中性已过背景',t=>{
 const clock={now:Date.parse('2026-11-09T12:00:00+08:00')};
 const store=makeStore(t,clock);
 const identity=new IdentityService(store.journal);
 const policy=new MemoryPolicy({store,identity});
 const growth=new GrowthJournal(store,{now:()=>clock.now});
 const scope=JSON.stringify([ACCOUNT,'private',OWNER]);
 const event={accountId:ACCOUNT,generation:'epoch',chatType:'private',chatId:OWNER,senderId:OWNER,
  eventId:'wxdb:lesson',kind:'text',text:'明天下午要试讲',sentAt:clock.now};
 const destination=policy.resolveWechat(event);
 const {id}=growth.observe({event,principal:event,destination,scope},{kind:'thread',topic:'thread.lesson',
  text:event.text,quote:event.text,subject:'person'});
 const view=growthDeps=>renderPersonCards({store,growth,policy,destination,targets:[OWNER],growthDeps});
 clock.now=Date.parse('2026-11-10T09:00:00+08:00');
 const before=[];
 assert.match(view(before),/准备中，11\/10下午/u);
 assert.equal(before[0].followupSchedule,undefined);
 clock.now=Date.parse('2026-11-11T09:00:00+08:00');
 const after=[];
 assert.match(view(after),/已过，结果未知.*相关话题.*急事先处理/u);
 assert.ok(after[0].followupSchedule);
 store.db.prepare('UPDATE growth_entries SET last_followup_at=? WHERE id=?').run(clock.now,id);
 const asked=[];
 assert.match(view(asked),/11\/10下午已过/u);
 assert.doesNotMatch(view(asked),/结果未知|可顺口问/u);
 assert.equal(asked[0].followupSchedule,undefined);
 clock.now=Date.parse('2026-11-13T00:00:00+08:00');
 assert.equal(view([]),'');
});

for(const chatType of ['private','group']){
 test(`${chatType} 改口使排队回复失效，重开回合的人物卡只引用当前说法`,async t=>{
  const clock={now:10_000_000};
  const store=makeStore(t,clock);
  const identity=new IdentityService(store.journal);
  const policy=new MemoryPolicy({store,identity});
  const growth=new GrowthJournal(store,{now:()=>clock.now});
  const ledger=new Ledger(':memory:');
  t.after(()=>ledger.close());
  const boundary=new WechatMemoryBoundary({ledger,policy,accountId:ACCOUNT,generation:'gen'});
  const chatId=chatType==='group'?GROUP:MEMBER;
  const scope=JSON.stringify([ACCOUNT,chatType,chatId]);
  const ev=(n,text)=>({version:1,accountId:ACCOUNT,generation:'gen',chatId,chatType,senderId:MEMBER,kind:'text',
   text,eventId:'wxdb:'+n.toString(16).padStart(64,'0'),sentAt:clock.now,
   sourceCursor:JSON.stringify({shard:'fixture',localId:n}),...(chatType==='group'?{groupTrigger:'mention',mentionedSelf:true}:{})});
  const turn=event=>({scope,principal:event,event,destination:policy.resolveWechat(event)});
  const old=ev(1,'我喜欢周末去河边骑自行车');
  const options=event=>({kind:'fact',topic:'pref.cycling',text:event.text,quote:event.text,subject:'person'});
  const write=event=>chatType==='group'?growth.observeFromBackground(event,options(event)):growth.observe(turn(event),options(event));
  const first=write(old);
  const signal=new AbortController().signal;
  const workspace={id:'ws'};
  const memory=new MemoryCoordinator({store,ledger,workspace,accountId:ACCOUNT,generation:'gen',signal,growth,boundary});
  const submitted=[];
  let sessionsCreated=0;
  const sessions={
   createInWorkspace:async()=>`fresh-session-${++sessionsCreated}`,
   submit:async request=>submitted.push(request),
   final:async()=>({status:'absent'}),
  };
  const dispatcher=new TextDispatcher({ledger,workspace,accountId:ACCOUNT,generation:'gen',sessions,
   regularGroupSessions:sessions,memory,boundary,signal,now:()=>clock.now,batchReplies:false,groupToolReplies:true,
   memoryGroup:true,groupContextTurns:6,memoryGroupMentionedContextTurns:6,
   peers:[{chatId,chatType,displayName:'阿甲',replying:true,...(chatType==='group'?{groupMode:'regular'}:{})}]});
  const pending=ev(2,'周末怎么安排');
  ledger.receive([pending],clock.now);
  await dispatcher.tick();
  assert.equal(submitted.length,1);
  assert.match(submitted[0].text,/【关于TA】[\s\S]*我喜欢周末去河边骑自行车/u);
  const dep=ledger.db.prepare('SELECT growth_id,revision FROM core_wechat_growth_deps WHERE event_id=?').get(pending.eventId);
  assert.equal(dep.growth_id,first.id);
  ledger.enqueue({eventId:pending.eventId,sessionId:submitted[0].sessionId,turnId:'fixture-turn',texts:['周末去河边骑车吧'],expiresAt:clock.now+60_000});
  assert.equal(boundary.canReply(pending.eventId),true);

  clock.now+=1000;
  if(chatType==='group'){
   const relay=ev(3,'是我朋友不喜欢骑，我还挺喜欢的');
   const extracted=await extractGroupMemories({peer:{chatId},batch:[relay],accountId:ACCOUNT,revisionAtStart:boundary.revision,
    boundary:{revision:boundary.revision,sourcesExist:()=>true,sourceRevoked:()=>false},growth,
    runner:async()=>({ok:true,text:JSON.stringify({people:[{speakerIndex:1,kind:'fact',topic:'pref.cycling',
     text:'对方不喜欢周末去河边骑自行车',quote:'不喜欢骑'}],episode:null})})});
   assert.equal(extracted.skippedPeople,1);
   assert.equal(extracted.writtenPeople,0);
  }
  const corrected=ev(4,'我不喜欢周末去河边骑自行车');
  const revision=boundary.revision;
  const next=write(corrected);
  assert.equal(next.occurrences,1);
  assert.equal(boundary.revision,revision);
  const previous=growth.admin('get',{id:first.id});
  assert.equal(previous.stage,'archived');
  assert.equal(previous.occurrences,1);
  assert.ok(previous.revision>dep.revision);
  assert.equal(boundary.canReply(pending.eventId),false);

  const fresh=ev(5,'聊聊周末');
  const body=dispatcher.turnBody(fresh,chatType==='group','','','new-native-session');
  assert.match(body,/【关于TA】[\s\S]*我不喜欢周末去河边骑自行车/u);
  assert.doesNotMatch(body,/我喜欢周末去河边骑自行车/u);
  if(chatType==='group'){
   policy.revokeWechatSource(corrected.eventId);
  }else{
   const evidence={kind:'admitted-message',eventId:corrected.eventId,text:corrected.text,sentAt:corrected.sentAt};
   const handle=store.bind(corrected,evidence);
   const fact=handle.operator(corrected.text,corrected.text);
   handle.forget(fact.id);
  }
  assert.equal(policy.sourceIsRevoked(corrected.eventId),true);
  assert.equal(growth.personEntriesForTurn({scope,destination:turn(fresh).destination,subjects:[MEMBER]}).size,0);
  assert.doesNotMatch(growth.contextForTurn(turn(fresh),{groupOpen:true}),/骑自行车/u);
  assert.doesNotMatch(dispatcher.turnBody(fresh,chatType==='group','','','another-native-session'),/骑自行车/u);
  assert.equal(write(corrected).rejected,true);
 });
}

test('人物档案：同一个 uid 跨群和私聊只有一份，改名不拆档',t=>{
 const clock={now:1_000_000};
 const store=makeStore(t,clock);
 const first=store.seePerson({uid:MEMBER,nickname:'大肥鱼',chatKey:'group:'+GROUP});
 assert.equal(first.uid,MEMBER);
 assert.equal(first.displayName,'大肥鱼');
 clock.now+=1000;
 const second=store.seePerson({uid:MEMBER,name:'大肥鱼三代',chatKey:'private:'+MEMBER});
 assert.equal(second.uid,MEMBER);
 assert.equal(second.count,2);
 assert.equal(second.displayName,'大肥鱼','昵称优先于名字，改名不丢昵称');
 assert.deepEqual(second.chats.sort(),['group:'+GROUP,'private:'+MEMBER].sort());
 assert.equal(store.personLabel(MEMBER),'大肥鱼');
});

test('全局事实池：私聊记住的"关于某人"的事实，换到群里也认得',async t=>{
 const clock={now:2_000_000};
 const store=makeStore(t,clock);
 remember(store,{chatType:'private',chatId:OWNER,senderId:OWNER,text:'记住：主人喜欢喝冰美式，不加糖',eventId:'wxdb:p1',at:clock.now});
 const retrieval=new MemoryRetrieval({store,embedding:null,now:()=>clock.now});
 const groupScope=JSON.stringify([ACCOUNT,'group',GROUP]);
 const hit=await retrieval.recall({sessionId:'group-session',query:'主人爱喝什么咖啡',scope:groupScope,budgetMs:200});
 assert.ok(hit.items.some(item=>/冰美式/.test(item.text)),'跨会话的人物事实应能被群里的问题召回');
 assert.equal(hit.degraded,'embedding-disabled');
 // 私聊自己的范围也照样能看到
 const privateScope=JSON.stringify([ACCOUNT,'private',OWNER]);
 const own=await retrieval.recall({sessionId:'private-session',query:'冰美式好喝吗',scope:privateScope,budgetMs:200});
 assert.ok(own.items.some(item=>/冰美式/.test(item.text)));
});

test('敏感事实只在来源会话：说了"别告诉别人"就不带去别的群',async t=>{
 const clock={now:3_000_000};
 const store=makeStore(t,clock);
 remember(store,{chatType:'private',chatId:OWNER,senderId:OWNER,text:'记住：别告诉别人，我下周要辞职',eventId:'wxdb:p2',at:clock.now});
 const retrieval=new MemoryRetrieval({store,embedding:null,now:()=>clock.now});
 const groupScope=JSON.stringify([ACCOUNT,'group',GROUP]);
 const leak=await retrieval.recall({sessionId:'group-session',query:'我下周要辞职',scope:groupScope,budgetMs:200});
 assert.equal(leak.items.filter(item=>/辞职/.test(item.text)).length,0,'敏感事实不能出现在别的群');
 const privateScope=JSON.stringify([ACCOUNT,'private',OWNER]);
 const own=await retrieval.recall({sessionId:'private-session',query:'我下周要辞职',scope:privateScope,budgetMs:200});
 assert.ok(own.items.some(item=>/辞职/.test(item.text)),'来源会话自己仍然记得');
});

test('群经历不跨群：episode 只在发生的那个群召回',async t=>{
 const clock={now:4_000_000};
 const store=makeStore(t,clock);
 store.bind({accountId:ACCOUNT,chatType:'group',chatId:GROUP,senderId:MEMBER},
  {kind:'admitted-message',eventId:'wxdb:g1',text:'周五晚上打团吗',sentAt:clock.now})
  .episode('【群聊经历】2026-11-08\n大肥鱼：周五晚上打团吗\n羽羽：打，八点', '周五晚上打团吗', {eventIds:['wxdb:g1'],occurredAt:clock.now,importance:40});
 const retrieval=new MemoryRetrieval({store,embedding:null,now:()=>clock.now});
 const sameGroup=await retrieval.recall({sessionId:'g-session',query:'周五晚上打团吗',scope:JSON.stringify([ACCOUNT,'group',GROUP]),budgetMs:200});
 assert.ok(sameGroup.items.some(item=>item.type==='episode'));
 const otherGroup=await retrieval.recall({sessionId:'g2-session',query:'周五晚上打团吗',scope:JSON.stringify([ACCOUNT,'group',OTHER_GROUP]),budgetMs:200});
 assert.equal(otherGroup.items.filter(item=>item.type==='episode').length,0,'别的群不该看到这个群的经历');
});

test('人物笔记：最多 6 条，人物卡按类别整理，删除生效',t=>{
 const clock={now:5_000_000};
 const store=makeStore(t,clock);
 store.seePerson({uid:MEMBER,nickname:'大肥鱼'});
 store.seePerson({uid:OWNER,nickname:'主人'});
 const add=(text,kind='note')=>{clock.now+=1000;store.addPersonNote(MEMBER,text,{kind});};
 add('爱吃辣');add('夜猫子');add('最近在学吉他');
 add('嘴硬心软','trait');add('喜欢猫','pref');add('还在纠结要不要换工作','thread');
 add('第七条应该挤掉最旧的一条');
 assert.equal(store.personNotes(MEMBER).length,6,'每人最多保留 6 条');
 assert.equal(store.personNotes(MEMBER)[0].text,'第七条应该挤掉最旧的一条','最新的排最前');
 const card=store.personCard(MEMBER);
 assert.equal(card.person.displayName,'大肥鱼');
 assert.deepEqual(card.trait,['嘴硬心软']);
 assert.deepEqual(card.pref,['喜欢猫']);
 assert.deepEqual(card.thread,['还在纠结要不要换工作']);
 const oldest=store.personNotes(MEMBER).at(-1);
 assert.equal(store.removePersonNote(MEMBER,oldest.id),true);
 assert.equal(store.personNotes(MEMBER).length,5);
});

test('人物卡正文带名字、笔记和关于此人的事实',t=>{
 const clock={now:6_000_000};
 const store=makeStore(t,clock);
 store.seePerson({uid:MEMBER,nickname:'大肥鱼'});
 store.addPersonNote(MEMBER,'嘴硬心软',{kind:'trait'});
 remember(store,{chatType:'group',chatId:GROUP,senderId:MEMBER,text:'记住：大肥鱼周末在学吉他',eventId:'wxdb:g3',at:clock.now});
 const card=store.personCard(MEMBER);
 assert.equal(card.person.displayName,'大肥鱼');
 assert.ok(card.trait.includes('嘴硬心软'));
 const facts=store.personFacts(MEMBER);
 assert.ok(facts.some(row=>/吉他/.test(row.text)));
});

test('3.3.0 PersonCardView: 多目标群聊去重、candidate 仅限当前发言人与 owner-unified 跨私聊+桌宠双端注入',async t=>{
 const dir=root();
 const store=new MemoryStore(path.join(dir,'memory.sqlite'),path.join(dir,'revocations.sqlite'),{now:()=>10_000_000});
 const ledger=new Ledger(path.join(dir,'host.sqlite'));
 cleanup(t,dir,()=>{store.close();ledger.close();});
 const identity=new IdentityService(store.journal);
 const policy=new MemoryPolicy({store,identity,crossTalk:{mode:'off'}});
 identity.bindOwner({channel:'wechat',accountId:ACCOUNT,subjectId:OWNER,actorId:'op',reason:'owner'});
 identity.registerCoopanion({accountId:'desk-1',epoch:'ep-1',subjectId:'desk-owner'});
 identity.bindOwner({channel:'coopanion',accountId:'desk-1',subjectId:'desk-owner',actorId:'op',reason:'owner-desk'});
 const growth=new GrowthJournal(store,{now:()=>10_000_000});
 const boundary=new WechatMemoryBoundary({ledger,policy,accountId:ACCOUNT,generation:'gen',transportFile:null});

 store.seePerson({uid:OWNER,nickname:'主人'});
 store.seePerson({uid:'mA',nickname:'阿甲'});
 store.seePerson({uid:'mB',nickname:'阿乙'});
 store.seePerson({uid:'mC',nickname:'阿丙'});

 const ownerPrivateScope=JSON.stringify([ACCOUNT,'private',OWNER]);
 const groupScope=JSON.stringify([ACCOUNT,'group',GROUP]);
 // 主人私聊手动卡（owner-unified）与群内目标条目
 const ownerCard=growth.admin('add',{
  scope:ownerPrivateScope,subject:OWNER,kind:'fact',topic:'pref.drink',text:'写稿时习惯喝热乌龙茶',visibility:'owner-unified',
 });
 growth.admin('add',{
  scope:ownerPrivateScope,subject:OWNER,kind:'fact',topic:'secret.local',text:'别告诉别人书桌抽屉有备用钥匙',visibility:'private',
 });
 const gCandB=growth.observe({
  scope:groupScope,principal:{accountId:ACCOUNT,chatType:'group',chatId:GROUP,senderId:'mB'},
  event:{eventId:'wxdb:gb1',kind:'text',text:'我最近老熬夜剪视频',sentAt:10_000_000,chatType:'group',chatId:GROUP,senderId:'mB'},
 },{kind:'impression',topic:'routine.b',text:'最近经常熬夜剪视频',quote:'我最近老熬夜剪视频',subject:'person'});
 const gStableB=growth.admin('add',{
  scope:groupScope,subject:'mB',kind:'boundary',topic:'boundary.b',text:'不喜欢群里喊全名',
 });
 const gStableC=growth.admin('add',{
  scope:groupScope,subject:'mC',kind:'fact',topic:'game.c',text:'擅长玩辅助位',
 });
 assert.equal(gCandB.stage,'candidate');

 // 1) 群目的地看不到 owner-unified；candidate 仅显示当前发言人（mA 不是 mB，所以只看 mB 的 stable 边界与 mC 的 stable 事实）
 const groupDest=policy.resolveWechat({accountId:ACCOUNT,generation:'gen',chatType:'group',chatId:GROUP,senderId:'mA',eventId:'wxdb:gcur'});
 const groupCard=renderPersonCards({
  store,growth,policy,destination:groupDest,scope:groupScope,
  targets:['mA','mB','mC',OWNER],
  includeCandidatesFor:new Set(['mA']),
  maxChars:400,
  nameOf:uid=>({mA:'阿甲',mB:'阿乙',mC:'阿丙',[OWNER]:'主人'}[uid]??uid),
 });
 assert.match(groupCard,/阿乙：边界：不喜欢群里喊全名/u);
 assert.doesNotMatch(groupCard,/熬夜剪视频/u,'旁观者 candidate 不得注入');
 assert.match(groupCard,/阿丙：事实：擅长玩辅助位/u);
 assert.doesNotMatch(groupCard,/热乌龙茶/u,'owner-unified 绝不进入群聊');

 // 2) 主人私聊读得到 owner-unified；facts.about 去重
 remember(store,{chatType:'private',chatId:OWNER,senderId:OWNER,text:'记住：写稿时习惯喝热乌龙茶',eventId:'wxdb:o-dup',at:10_000_000});
 remember(store,{chatType:'private',chatId:OWNER,senderId:OWNER,text:'记住：养了一只三花猫叫团子',eventId:'wxdb:o-cat',at:10_000_000});
 const ownerDest=policy.resolveWechat({accountId:ACCOUNT,generation:'gen',chatType:'private',chatId:OWNER,senderId:OWNER,eventId:'wxdb:ocur'});
 const ownerView=renderPersonCards({
  store,growth,policy,destination:ownerDest,scope:ownerPrivateScope,targets:[OWNER],includeCandidatesFor:new Set([OWNER]),maxChars:400,
 });
 assert.match(ownerView,/写稿时习惯喝热乌龙茶/u);
 assert.match(ownerView,/团子/u);
 assert.equal((ownerView.match(/热乌龙茶/gu)??[]).length,1,'相同事实已去重');

 // 3) 桌宠端 Coopanion native-context 也自动带出 owner-unified，同时隔离非 owner-unified 微信私聊卡
 const desktop=identity.coopanion({accountId:'desk-1',epoch:'ep-1'});
 const retrieval=new MemoryRetrieval({store,now:()=>10_000_000});
 const snap={characterId:'yuyu',scene:'desktop-private',personaRevision:'p1',styleRevision:'s1',policyRevision:policy.revision,degraded:false,context:{persona:{text:'人设'}}};
 const nativeCtx=createNativeContext({
  core:{store,identity,policy,growth,retrieval,snapshot:()=>snap},
  memorySources:createDesktopMemorySources({core:{store,identity,policy,retrieval},ledgerFile:null,transportFile:null}),
  snapshot:()=>snap,
  currentIdentity:()=>({channel:'coopanion',accountId:'desk-1',epoch:'ep-1',conversationId:'desktop-private',principalId:identity.principal(desktop)}),
  accepting:()=>true,
 });
 const prepared=await nativeCtx.prepare({query:'你好'},{channel:'coopanion',accountId:'desk-1',epoch:'ep-1',conversationId:'desktop-private',principalId:identity.principal(desktop)},new AbortController().signal);
 assert.match(prepared.memoryText,/【关于TA】[\s\S]*热乌龙茶/u);
 assert.doesNotMatch(prepared.memoryText,/备用钥匙/u);

 // 4) 常规群 toolOnly 调度端注入多对象【关于TA】，且 修改/归档条目使 boundary.canReply fail-closed
 const ev=n=>({version:1,accountId:ACCOUNT,generation:'gen',chatType:'group',chatId:GROUP,senderId:'mA',
  eventId:'wxdb:'+n.toString(16).padStart(64,'0'),sourceCursor:JSON.stringify({shard:'s',localId:n}),sentAt:10_000_000+n*1000,kind:'text'});
 const eQ={...ev(1),senderId:'mB',text:'老梗又来了'};
 const eMain={...ev(2),senderId:'mA',text:'@羽羽 @阿丙 今晚还开黑吗',mentionedSelf:true,groupTrigger:'mention',isQuote:true,quotedSenderId:'mB',quotedSourceId:eQ.eventId,quoteToSelf:false};
 ledger.receive([eQ,eMain]);
 const selfGrowth=growth.observe({
  scope:groupScope,principal:{accountId:ACCOUNT,chatType:'group',chatId:GROUP,senderId:'mA'},
  event:eMain,
 },{kind:'habit',topic:'self.tone',text:'喜欢用轻松吐槽接梗',quote:'今晚还开黑吗',subject:'self'});
 assert.equal(selfGrowth.stage,'candidate');
 const memory=new MemoryCoordinator({store,ledger,sessions:null,workspace:{id:'ws'},accountId:ACCOUNT,generation:'gen',signal:new AbortController().signal,growth,boundary});
 const submitted=[];
 const dispatcher=new TextDispatcher({
  ledger,regularGroupSessions:{createInWorkspace:async()=>'s-grp',submit:async r=>submitted.push(r),activeTurn:()=>'1',final:async()=>({status:'absent'})},
  workspace:{id:'ws'},accountId:ACCOUNT,generation:'gen',memory,boundary,
  peers:[{chatType:'group',chatId:GROUP,displayName:'熟人群',focusPolicy:'background-only',groupMode:'regular',replying:true,members:{mA:'阿甲',mB:'阿乙',mC:'阿丙'}}],
  memoryGroup:true,groupContextTurns:6,memoryGroupMentionedContextTurns:6,groupToolReplies:true,requireGroupReplyFormat:true,
  signal:new AbortController().signal,now:()=>10_010_000,
 });
 await dispatcher.tick();
 assert.equal(submitted.length,1);
 const body=submitted[0].text;
 assert.match(body,/【关于TA】/u);
 assert.match(body,/阿乙：边界：不喜欢群里喊全名/u);
 assert.match(body,/阿丙：事实：擅长玩辅助位/u);
 assert.ok(ledger.db.prepare('SELECT count(*) n FROM core_wechat_growth_deps WHERE event_id=?').get(eMain.eventId).n>=1);
 const selfOnlyCtx=memory.growthContext('s-grp',{selfOnly:true,groupOpen:true,maxEntries:4,maxCharacters:260});
 assert.match(selfOnlyCtx,/喜欢用轻松吐槽接梗/u);
 assert.doesNotMatch(selfOnlyCtx,/擅长玩辅助位|不喜欢群里喊全名/u,'selfOnly 绝不与【关于TA】重复注入人物条目');
 assert.equal(boundary.canReply(eMain.eventId),true);

 // 通过 growth.admin 修改了本轮依赖的稳定条目 -> policy revision 与 entry revision 均变化，canReply 立即拦截
 growth.admin('mute',{id:gStableC.id,reason:'测试静默'});
 assert.equal(boundary.canReply(eMain.eventId),false);
 assert.ok(ownerCard.id&&gStableB.id);
});

test('人物列表折叠小号，非挂念忽略 followup_until 判断过期，详情区分活动、历史和别名备注', async t => {
  const { createMemoryAdmin } = await import('../src/core/memory-admin.js');
  const clock = { now: 1800000000000 };
  const store = makeStore(t, clock);
  const growth = new GrowthJournal(store, { now: () => clock.now });
  const scope = JSON.stringify([ACCOUNT, 'group', GROUP]);
  const chat = { chatId: GROUP, chatType: 'group', groupMode: 'regular' };
  const registry = { list: () => [chat], get: id => id === GROUP ? chat : null };
  const { memoryAdmin } = createMemoryAdmin({ memoryStore: store, growth, registry, config: { accountId: ACCOUNT, memoryGroupEnabled: true } });
  store.seePerson({ uid: MEMBER, chatKey: 'private:x' });
  store.seePerson({ uid: 'alt', chatKey: 'group:y' });
  store.addPersonNote('alt', '旧账号的手写备注');
  const add = (subject, topic, stage) => growth.admin('add', { scope, subject, topic, stage, text: '常常一起唱歌', kind: 'fact' });
  const expired = add('alt', 'song.a', 'stable');
  const active = add(MEMBER, 'song.b', 'candidate');
  add('alt', 'song.c', 'archived');
  const times = store.db.prepare('UPDATE growth_entries SET followup_until=?,expires_at=? WHERE id=?');
  times.run(clock.now + 1, clock.now, expired.id);
  times.run(clock.now - 1, clock.now + 1, active.id);
  store.personDossiers.mergeAlias('alt', MEMBER);
  const list = memoryAdmin('people');
  assert.equal(list.items.length, 1);
  const [person] = list.items;
  assert.deepEqual(person.aliasUids, ['alt']);
  assert.equal(person.count, 2);
  assert.deepEqual(new Set(person.chats), new Set(['private:x', 'group:y']));
  assert.equal(person.growthCount, 1);
  assert.equal(person.expiredGrowthCount, 1);
  assert.equal(person.archivedGrowthCount, 1);
  const detail = memoryAdmin('person', { uid: 'alt' });
  assert.equal(detail.canonicalUid, MEMBER);
  assert.equal(detail.legacyNotes.length, 1);
  assert.equal(detail.entries.length, 3);
  assert.deepEqual(detail.activeEntries.map(e => e.id), [active.id]);
  assert.equal(detail.historyEntries.length, 2);
  assert.equal(detail.historyEntries.find(e => e.id === expired.id).isExpired, true);
});

for (const chatType of ['group', 'private']) test(chatType + ' 调度只登记历史印象的撤回依赖，撤回后在途回复立即失效', async t => {
  const clock = { now: 1800000000000 };
  const store = makeStore(t, clock);
  const policy = new MemoryPolicy({ store, identity: new IdentityService(store.journal) });
  const ledger = new Ledger(':memory:');
  t.after(() => ledger.close());
  const generation = 'gen', accountId = ACCOUNT, chatId = chatType === 'group' ? GROUP : MEMBER;
  const boundary = new WechatMemoryBoundary({ ledger, policy, accountId, generation });
  const signal = new AbortController().signal, workspace = { id: 'ws' };
  const memory = new MemoryCoordinator({ store, ledger, workspace, accountId, generation, signal, boundary });
  const submitted = [];
  const sessions = { createInWorkspace: async () => 'fixture-session', submit: async req => submitted.push(req), final: async () => ({ status: 'absent' }) };
  const dispatcher = new TextDispatcher({ ledger, workspace, accountId, generation, sessions, regularGroupSessions: sessions,
    memory, boundary, signal, now: () => clock.now, batchReplies: false, groupToolReplies: true, memoryGroup: true,
    peers: [{ chatId, chatType, displayName: '小鹿', replying: true, ...(chatType === 'group' ? { groupMode: 'regular' } : {}) }] });
  const history = 'wxdb:' + 'a'.repeat(64);
  store.personDossiers.saveSynthesis(MEMBER, { summary: '喜欢看花', impression: '我记得他每年都要去看樱花', sourceEventIds: [history] });
  const event = { version: 1, accountId, generation, chatId, chatType, senderId: MEMBER, kind: 'text', text: '周末怎么安排',
    eventId: 'wxdb:' + 'b'.repeat(64), sentAt: clock.now, sourceCursor: JSON.stringify({ shard: 'fixture', localId: 1 }),
    ...(chatType === 'group' ? { groupTrigger: 'mention', mentionedSelf: true } : {}) };
  ledger.receive([event], clock.now);
  await dispatcher.tick();
  assert.match(submitted[0].text, /每年都要去看樱花/u);
  assert.ok(ledger.db.prepare('SELECT 1 FROM core_wechat_revocation_sources WHERE event_id=? AND source_id=?').get(event.eventId, history));
  assert.equal(ledger.db.prepare('SELECT 1 FROM core_wechat_sources WHERE event_id=? AND source_id=?').get(event.eventId, history), undefined);
  ledger.enqueue({ eventId: event.eventId, sessionId: submitted[0].sessionId, turnId: 'fixture', texts: ['去看樱花吧'], expiresAt: clock.now + 60000 });
  assert.equal(boundary.canReply(event.eventId), true);
  policy.revokeWechatSource(history);
  assert.equal(boundary.canReply(event.eventId), false);
});

test('主人专属栏须验 principal，合并的小号、其他私聊和群聊均不可读，裁剪不登记私下依赖', t => {
  const store = makeStore(t, { now: 1800000000000 });
  const identity = new IdentityService(store.journal), policy = new MemoryPolicy({ store, identity });
  identity.bindOwner({ channel:'wechat', accountId:ACCOUNT, subjectId:OWNER, actorId:'op', reason:'owner' });
  const d = store.personDossiers;
  const data = { summary:'喜欢看花', impression:'我记得他每年都会去看樱花', familiarity:'owner',
    privateImpression:'私下称呼我为小羽毛而且喜欢逗我玩', sourceEventIds:['main'], privateSourceEventIds:['private'] };
  d.saveSynthesis(OWNER, data);
  d.mergeAlias('alt', OWNER);
  const dest = id => identity.wechat({ accountId:ACCOUNT, generation:'gen', chatType:'private', chatId:id, senderId:id, eventId:'wxdb:turn' });
  const card = (destination, maxChars, revocationIds) => renderPersonCards({ store, policy, destination, maxChars, revocationIds, targets:[OWNER] });
  assert.match(card(dest(OWNER)), /小羽毛/u);
  assert.doesNotMatch(card(dest('alt')), /小羽毛/u);
  assert.equal(card(dest('other')), '');
  assert.doesNotMatch(card({ chatType:'private', chatId:OWNER }), /小羽毛/u);
  assert.doesNotMatch(card({ chatType:'group', chatId:GROUP }), /小羽毛/u);
  const deps = new Set();
  assert.match(card(dest(OWNER), 24, deps), /喜欢看花/u);
  assert.deepEqual([...deps], ['main']);
  d.saveSynthesis(OWNER, { ...data, visibility:'private-only' });
  assert.equal(card(dest('alt')), '');
  assert.equal(card({ chatType:'group', chatId:GROUP }), '');
  assert.match(card(dest(OWNER)), /小羽毛/u);
  policy.revokeSource('private', 'coopanion');
  assert.equal(card(dest(OWNER)), '');
});

test('关闭成长后桌宠仍读取主人手帐，check 独立重验正文并拒绝陈旧上下文', async t => {
  const store = makeStore(t, { now: 1800000000000 });
  const identity = new IdentityService(store.journal), policy = new MemoryPolicy({ store, identity });
  identity.bindOwner({ channel:'wechat', accountId:ACCOUNT, subjectId:OWNER, actorId:'op', reason:'owner' });
  identity.registerCoopanion({ accountId:'pet', subjectId:'human', epoch:'v2' });
  identity.bindOwner({ channel:'coopanion', accountId:'pet', subjectId:'human', actorId:'op', reason:'owner' });
  store.personDossiers.edit(OWNER, { summary:'喜欢看花', impression:'他喜欢春天赏花', privateImpression:'叫我小羽毛' });
  const current = { accountId:'pet', epoch:'v2', conversationId:'desktop-private', principalId:'person:owner' };
  const signal = new AbortController().signal;
  const native = createNativeContext({ core:{ store, identity, policy }, accepting:() => true, currentIdentity:() => current,
    memorySources:{ checkContext:async () => true }, snapshot:() => ({ characterId:'yuyu', scene:'desktop-private',
      styleRevision:'s1', policyRevision:policy.revision, degraded:false, personaRevision:'p1', context:{ persona:{ text:'人设' } } }) });
  const prepared = await native.prepare({ query:'' }, current, signal);
  assert.match(prepared.memoryText, /小羽毛/u);
  assert.deepEqual(await native.check(prepared, current, signal), { ok:true });
  const before = policy.revision;
  store.db.prepare("UPDATE person_dossiers SET impression='他喜欢夏天赏荷' WHERE uid=?").run(OWNER);
  assert.equal(policy.revision, before);
  await assert.rejects(native.check(prepared, current, signal), { code:'core.context-stale', status:409 });
});

test('别名群关系与聊天范围去重，挂念取较晚期限，待复核计入有效条目，冲突主人不被信任', async t => {
  const { createMemoryAdmin } = await import('../src/core/memory-admin.js');
  const clock = { now:1800000000000 }, store = makeStore(t, clock);
  const identity = new IdentityService(store.journal), policy = new MemoryPolicy({ store, identity });
  const growth = new GrowthJournal(store, { now:() => clock.now });
  const config = { accountId:ACCOUNT, generation:'g', memoryGroupEnabled:true };
  const chats = [{ chatId:GROUP, chatType:'group', groupMode:'regular' }, { chatId:OWNER, chatType:'private', isMaster:true }];
  const registry = { list:() => chats, get:id => chats.find(c => c.chatId === id) };
  const { memoryAdmin } = createMemoryAdmin({ memoryStore:store, growth, registry, config });
  for (const subjectId of [OWNER, 'conflict']) identity.bindOwner({ channel:'wechat', accountId:ACCOUNT, subjectId, actorId:'op', reason:'test' });
  assert.equal(identity.wechatOwnerConflict(ACCOUNT), true);
  store.seePerson({ uid:OWNER, chatKey:'private:x' });
  store.seePerson({ uid:'alt', chatKey:'group:y' });
  store.personDossiers.mergeAlias('alt', OWNER);
  const scope = JSON.stringify([ACCOUNT,'group',GROUP]);
  store.personRelations.observe({ accountId:ACCOUNT, scope, chatId:GROUP, subjectA:'alt', subjectB:'friend',
    relation:'大学同学', quote:'我们是大学同学', eventId:'wxdb:rel' });
  for (const [i, offset] of [1,-1].entries()) {
    const row = growth.admin('add', { scope, subject:OWNER, topic:'visit.' + i, kind:'thread', text:'明天去参加聚会' });
    store.db.prepare("UPDATE growth_entries SET stage='needs-review',expires_at=?,followup_until=? WHERE id=?")
      .run(clock.now + offset, clock.now - offset, row.id);
  }
  const item = memoryAdmin('people').items.find(row => row.uid === OWNER);
  assert.equal(item.isOwner, false);
  assert.equal(item.growthCount, 2);
  const detail = memoryAdmin('person', { uid:OWNER });
  assert.equal(detail.isOwner, false);
  assert.equal(detail.activeEntries.length, 2);
  assert.deepEqual(new Set(detail.person.chats), new Set(['group:y','private:x']));
  assert.deepEqual(detail.relations.map(r => r.otherUid), ['friend']);
  const text = renderPersonCards({ store, policy, relations:store.personRelations, scope, targets:[OWNER,'alt'],
    destination:{ chatType:'group', accountId:ACCOUNT, chatId:GROUP, scope } });
  assert.equal(text.match(/大学同学/gu)?.length, 1);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {MemoryStore} from '../src/memory/store.js';
import {MemoryEpisodes} from '../src/memory/episodes.js';
import {MemoryRetrieval} from '../src/memory/retrieval.js';
import {DialogueArchive} from '../src/memory/dialogue.js';
import {IdentityService} from '../src/core/identity.js';
import {MemoryPolicy} from '../src/core/policy.js';

const ACCOUNT='fixture-account';
const OWNER='owner';
const GROUP='10000000002@chatroom';
const MEMBER='member-a';
const MINUTE=60*1000;

function root(){return mkdtempSync(path.join(tmpdir(),'yuyu-group-memory-'));}
function cleanup(t,dir,close){t.after(()=>close?.());t.after(()=>rmSync(dir,{recursive:true,force:true}));}

function makeStore(t,clock){
  const dir=root();
  const store=new MemoryStore(path.join(dir,'memory.sqlite'),path.join(dir,'revocations.sqlite'),{now:()=>clock.now});
  cleanup(t,dir,()=>store.close());
  return store;
}

function confirmedRow(commandId,eventId,chatId,senderId,user,assistant,at,{chatType='group',evidence=true}={}){
  return{
    command_id:commandId,
    event_id:eventId,
    chat_id:chatId,
    assistant,
    result:JSON.stringify(evidence?{status:'confirmed',evidence:{kind:'observed-self-message',messageId:'out:'+commandId,observedAt:at}}:{status:'confirmed'}),
    inbound:JSON.stringify({accountId:ACCOUNT,generation:'gen-1',chatType,chatId,senderId,eventId,kind:'text',text:user,sentAt:at}),
  };
}

test('群记忆只写本群范围，不进任何人的私聊，也不串到别的群',t=>{
  const clock={now:5_000_000};
  const store=makeStore(t,clock);
  const bound=store.bind({accountId:ACCOUNT,chatType:'group',chatId:GROUP,senderId:MEMBER},
   {kind:'admitted-message',eventId:'wxdb:group-1',text:'记住：这个群周五晚上打团',sentAt:clock.now});
  const saved=bound.rememberExplicit();
  assert.equal(saved.status,'active');
  assert.equal(saved.chatType,'group');
  assert.equal(saved.chatId,GROUP);
  assert.equal(saved.visibility,'group');
  // 本群能看到
  assert.equal(store.lexicalForRecall(JSON.stringify([ACCOUNT,'group',GROUP]),'打团').length,1);
  // 别的群、主人的私聊都看不到
  assert.equal(store.lexicalForRecall(JSON.stringify([ACCOUNT,'group','999@chatroom']),'打团').length,0);
  assert.equal(store.lexicalForRecall(JSON.stringify([ACCOUNT,'private',OWNER]),'打团').length,0);
  // 每轮固定注入也不该把它塞进私聊
  const privateRecent=store.bind({accountId:ACCOUNT,chatType:'private',chatId:OWNER,senderId:OWNER},
   {kind:'admitted-message',eventId:'probe',text:'probe',sentAt:1}).recent();
  assert.equal(privateRecent.length,0);
});

test('SurfCore 群记忆筛掉寒暄和前文，只把有真实回执的两端合成一段经历',t=>{
  const clock={now:6_000_000};
  const store=makeStore(t,clock);
  const records=new Map();
  const narrative={
    batch:run=>run(),
    addDialogue(row){
      if(records.has(row.eventId))return false;
      records.set(row.eventId,{text:row.text,isSelf:row.role==='assistant',narrative:{
        subject:row.speakerId,chatId:row.conversationId,originId:row.originId,
      }});
      return true;
    },
    dialogue:({eventId})=>records.get(eventId),
  };
  const policy=new MemoryPolicy({store,identity:new IdentityService(store.journal)});
  const dialogue=new DialogueArchive({store,narrative,policy});
  const event=(id,text,extra={})=>({accountId:ACCOUNT,generation:'gen-1',chatId:GROUP,chatType:'group',
    senderId:MEMBER,eventId:'wxdb:'+id,sentAt:clock.now,text,kind:'text',groupTrigger:'mention',mentionedSelf:true,...extra});
  assert.equal(dialogue.recordWechatInput(event('hello','@羽羽 哈喽！')),false);
  assert.equal(dialogue.recordWechatInput(event('context','周五晚上八点打团',{groupTrigger:'context',mentionedSelf:false})),false);
  assert.equal(dialogue.recordWechatInput(event('smalltalk','这是什么颜色的墙',{groupTrigger:'conversation',mentionedSelf:false})),false);
  const real=event('plan','@羽羽 我们说好周五晚上八点打团');
  assert.equal(dialogue.recordWechatInput(real),true);
  const proof={kind:'observed-self-message',messageId:'wxdb:delivered',observedAt:clock.now+100,text:'行，周五八点我来。'};
  assert.equal(dialogue.recordWechatReply(real,{...proof,kind:'unverified'},{pairGroup:true}),false);
  assert.equal(dialogue.recordWechatReply(real,proof,{pairGroup:true}),true);
  assert.equal(dialogue.recordWechatReply(real,proof,{pairGroup:true}),false);
  const [episode]=store.adminSearch('打团');
  assert.equal(store.adminSearch('打团').length,1);
  assert.equal(episode.type,'episode');
  assert.equal(episode.sourceKind,'group-exchange');
  assert.deepEqual(episode.sourceEventIds,[real.eventId,proof.messageId]);
  assert.match(episode.text,/群友：我们说好周五晚上八点打团\n羽羽：行，周五八点我来。/u);
  const later=event('retracted','@羽羽 我们说好明天一起画画');
  policy.revokeWechatSource(later.eventId);
  assert.equal(dialogue.recordWechatReply(later,{...proof,messageId:'wxdb:later'},{pairGroup:true}),false);
});

test('群经历默认关闭：打开后按群合并、带发言人名字，且不升级成永久 fact',t=>{
  const clock={now:6_000_000};
  const store=makeStore(t,clock);
  const rows=[
    confirmedRow('cmd-1','wxdb:g1',GROUP,MEMBER,'周五晚上打团吗','打，八点',clock.now),
    confirmedRow('cmd-2','wxdb:g2',GROUP,OWNER,'我也来','行啊，给你留个位置',clock.now+1000),
  ];
  const off=new MemoryEpisodes({store,groups:[{chatType:'group',chatId:GROUP}],accountId:ACCOUNT,generation:'gen-1',now:()=>clock.now,readConfirmed:()=>rows});
  off.tick();
  assert.equal(store.episodeStats().pending??0,0,'群经历关闭时一条都不该暂存');

  const on=new MemoryEpisodes({
    store,
    groups:[{chatType:'group',chatId:GROUP,members:{[MEMBER]:'大肥鱼',[OWNER]:'主人'}}],
    accountId:ACCOUNT,generation:'gen-1',now:()=>clock.now,readConfirmed:()=>rows,
    config:{groupEnabled:true,maxTurns:2},
    resolveName:(chatId,senderId)=>chatId===GROUP?({'member-a':'大肥鱼','owner':'主人'})[senderId]??null:null,
  });
  on.tick();
  assert.equal(store.episodeStats().flushed,2);
  assert.equal(on.status().groupFlushed,1);
  const items=store.adminSearch('【群聊经历】');
  assert.equal(items.length,1);
  assert.equal(items[0].type,'episode');
  assert.equal(items[0].chatType,'group');
  assert.match(items[0].text,/大肥鱼：周五晚上打团吗/);
  assert.match(items[0].text,/主人：我也来/);
  assert.doesNotMatch(items[0].text,/member-a/,'不能把 wxid 写进记忆正文');
  assert.equal(store.db.prepare("SELECT count(*) n FROM facts WHERE type='fact'").get().n,0);
});

test('群召回在预算内返回本群条目，无关时返回空且不报错',async t=>{
  const clock={now:7_000_000};
  const store=makeStore(t,clock);
  store.bind({accountId:ACCOUNT,chatType:'group',chatId:GROUP,senderId:MEMBER},
   {kind:'admitted-message',eventId:'wxdb:group-2',text:'记住：这个群周五晚上八点打团',sentAt:clock.now}).rememberExplicit();
  const retrieval=new MemoryRetrieval({store,embedding:null,now:()=>clock.now});
  const scope=JSON.stringify([ACCOUNT,'group',GROUP]);
  const hit=await retrieval.recall({sessionId:'group-session',query:'这周五几点打团',scope,budgetMs:200});
  assert.equal(hit.degraded,'embedding-disabled');
  assert.ok(hit.items.some(item=>/打团/.test(item.text)),'同义问题应召回本群事实');
  const miss=await retrieval.recall({sessionId:'group-session-2',query:'今天天气怎么样',scope,budgetMs:200});
  assert.equal(miss.items.length,0,'无关问题不能硬编回忆');
  assert.equal(miss.text,'');
});

test('群记忆的撤销与管理员操作只影响本群',t=>{
  const clock={now:8_000_000};
  const store=makeStore(t,clock);
  const saved=store.bind({accountId:ACCOUNT,chatType:'group',chatId:GROUP,senderId:MEMBER},
   {kind:'admitted-message',eventId:'wxdb:group-3',text:'记住：这个群规是不发广告',sentAt:clock.now}).rememberExplicit();
  assert.equal(store.lexicalForRecall(JSON.stringify([ACCOUNT,'group',GROUP]),'广告').length,1);
  store.adminRevoke(saved.id,'forgotten');
  assert.equal(store.lexicalForRecall(JSON.stringify([ACCOUNT,'group',GROUP]),'广告').length,0);
  // 撤销后同指纹重录被拒绝
  assert.throws(()=>store.bind({accountId:ACCOUNT,chatType:'group',chatId:GROUP,senderId:MEMBER},
   {kind:'admitted-message',eventId:'wxdb:group-4',text:'记住：这个群规是不发广告',sentAt:clock.now}).rememberExplicit(),/已撤销/);
});

test('记忆管理默认搜索严格限定当前账号已授权私聊（不被大量群经历挤掉），支持显式切换来源并标注出处',async t=>{
  const {createMemoryAdmin}=await import('../src/core/memory-admin.js');
  const clock={now:9_000_000};
  const store=makeStore(t,clock);
  const identity=new IdentityService(store.journal,{now:()=>clock.now});
  const policy=new MemoryPolicy({store,identity});
  identity.registerCoopanion({accountId:'pet-acct',epoch:'pet-epoch'});
  const desktopDest=identity.coopanion({accountId:'pet-acct',epoch:'pet-epoch'});

  store.bind({accountId:ACCOUNT,chatType:'private',chatId:OWNER,senderId:OWNER},
    {kind:'admitted-message',eventId:'wxdb:priv-plan',text:'记住：周末计划去看蓝鲸展',sentAt:clock.now}).rememberExplicit();
  for(let i=0;i<55;i++){
    clock.now+=1000;
    store.bind({accountId:ACCOUNT,chatType:'group',chatId:GROUP,senderId:MEMBER},
      {kind:'admitted-message',eventId:'wxdb:grp-plan-'+i,text:`记住：周末计划第${i}场打团`,sentAt:clock.now}).rememberExplicit();
  }
  clock.now+=1000;
  store.bind({accountId:'pet-acct',chatType:'desktop',chatId:'desktop-private',senderId:desktopDest.subjectId,destination:desktopDest},
    {kind:'admitted-message',eventId:'coopanion:pet-plan',text:'记住：周末计划在桌宠一起看电影',sentAt:clock.now}).rememberExplicit();
  clock.now+=1000;
  store.bind({accountId:'other-account',chatType:'private',chatId:OWNER,senderId:OWNER},
    {kind:'admitted-message',eventId:'wxdb:other-plan',text:'记住：周末计划属于别的账号',sentAt:clock.now}).rememberExplicit();

  // 确认未传作用域筛选的底层 adminSearch 会被 55 条更新的群事实占满前 50 席
  assert.equal(store.adminSearch('周末计划').some(item=>item.accountId===ACCOUNT&&item.chatType==='private'),false);

  const peers=[
    {chatType:'private',chatId:OWNER,displayName:'主人'},
    {chatType:'group',chatId:GROUP,groupMode:'regular',displayName:'游戏群'},
  ];
  const admin=createMemoryAdmin({
    memoryStore:store,
    registry:{list:()=>peers,has:(type,id)=>peers.some(p=>p.chatType===type&&p.chatId===id),get:id=>peers.find(p=>p.chatId===id)??null},
    config:{accountId:ACCOUNT,generation:'gen-1',memoryGroupEnabled:true},
  });

  const privOnly=admin.searchMemory('周末计划');
  assert.equal(privOnly.length,1);
  assert.equal(privOnly[0].chatType,'private');
  assert.equal(privOnly[0].sourceLabel,'私聊 · 主人');

  const groupOnly=admin.searchMemory('周末计划',{scopeMode:'group'});
  assert.equal(groupOnly.length,50);
  assert.equal(groupOnly.every(item=>item.chatType==='group'&&item.sourceLabel==='群聊 · 游戏群'),true);

  const desktopOnly=admin.searchMemory('周末计划',{scopeMode:'desktop'});
  assert.equal(desktopOnly.length,1);
  assert.equal(desktopOnly[0].sourceLabel,'桌宠');

  const allAllowed=admin.searchMemory('周末计划',{scopeMode:'all'});
  assert.equal(allAllowed.some(item=>item.sourceLabel==='桌宠'),true);
  assert.equal(allAllowed.some(item=>item.sourceLabel==='群聊 · 游戏群'),true);
  assert.equal(allAllowed.some(item=>item.accountId==='other-account'),false);
});

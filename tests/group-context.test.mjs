// dev.76：群上下文统一预算池 + 跨会话。离线，只碰临时账本。
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {WechatMemoryBoundary} from '../src/adapters/wechat/memory-boundary.js';
import {Ledger} from '../src/delivery/ledger.js';
import {TextDispatcher} from '../src/harness/text-dispatcher.js';

const now=()=>1_000_000;
const chat=(over={})=>({chatType:'group',chatId:'123@chatroom',displayName:'全家桶',focusPolicy:'background-only',groupMode:'regular',...over});
const event=(id,over={})=>({
  version:1,eventId:'wxdb:'+id,accountId:'account',generation:'epoch',chatType:'group',
  chatId:'123@chatroom',senderId:'wxid_friend',sourceCursor:id,sentAt:now()-1000,
  kind:'text',text:'今天谁在',mentionedSelf:true,...over});

function fixture(t,over={}){
  const dir=mkdtempSync(path.join(tmpdir(),'yuyu-group-context-'));
  const ledger=new Ledger(path.join(dir,'host.sqlite'));
  t.after(()=>ledger.close());
  const dispatcher=new TextDispatcher({
    ledger,sessions:{},workspace:{id:'ws'},accountId:'account',generation:'epoch',
    peers:[chat(),chat({chatId:'456@chatroom',displayName:'隔壁群'})],
    signal:new AbortController().signal,now,replyTtlMs:600000,maxAgeMs:60000,
    ...over,
  });
  return {ledger,dispatcher};
}

test('先发图片再 @ 时只识别当前锚点和当前群的图片',async t=>{
  const seen=[];
  const {ledger,dispatcher}=fixture(t,{vision:{settings:{maxPerTurn:3},async augment(image){seen.push(image.eventId);return {text:'一只猫'};}}});
  const current=event('a'.repeat(64));
  const image=(id,over={})=>event(id,{kind:'image',text:'[图片]',mentionedSelf:false,groupTrigger:'context',groupAnchorId:current.eventId,media:{error:'fixture'},...over});
  ledger.receive([image('matching'),image('other-anchor',{groupAnchorId:'wxdb:'+'b'.repeat(64)}),image('other-chat',{chatId:'456@chatroom'}),current]);
  assert.match(await dispatcher.turnText(current,'这是什么'),/一只猫/);
  assert.deepEqual(seen,['wxdb:matching']);
});

test('群图片识图优先选可读取图片、跳过无路径表情且不浪费额度或注入空行',async t=>{
  const seen=[];
  const {ledger,dispatcher}=fixture(t,{vision:{settings:{maxPerTurn:2},async augment(image){
    seen.push(image.eventId);
    if(image.media?.error)return null;
    return {text:image.eventId.endsWith('1')?'一只橘猫':'一只柴犬'};
  }}});
  const id=ch=>ch.repeat(64);
  const current=event(id('f'),{sentAt:now()-100});
  const sticker=(ch,offset)=>event(id(ch),{
    kind:'sticker',text:'[表情]',mentionedSelf:false,groupTrigger:'context',groupAnchorId:current.eventId,
    sentAt:now()-offset,media:{error:'sticker-unsupported'},
  });
  const img=(ch,offset,media)=>event(id(ch),{
    kind:'image',text:'[图片]',mentionedSelf:false,groupTrigger:'context',groupAnchorId:current.eventId,
    sentAt:now()-offset,media,
  });
  ledger.receive([
    img('1',600,{path:'/tmp/cat1.jpg',kind:'image'}),
    img('2',500,{path:'/tmp/dog2.jpg',kind:'image'}),
    img('3',400,{error:'not-local'}),
    sticker('a',300),
    sticker('b',250),
    sticker('c',200),
    current,
  ]);
  const out=await dispatcher.turnText(current,'看下这些图');
  assert.match(out,/一只橘猫/u);
  assert.match(out,/一只柴犬/u);
  assert.equal((out.match(/【群聊图片发送人：/gu)??[]).length,2);
  assert.deepEqual(seen,['wxdb:'+id('1'),'wxdb:'+id('2')]);
  // 验证失败图返回 null 时既不计入 _visionUsed 也不注入空前缀
  seen.length=0;
  dispatcher._visionUsed=0;
  const current2=event(id('e'),{sentAt:now()-50});
  const failedFirst=event(id('4'),{kind:'image',text:'[图片]',mentionedSelf:false,groupTrigger:'context',groupAnchorId:current2.eventId,sentAt:now()-90,media:{error:'not-local'}});
  const okAfter=event(id('5'),{kind:'image',text:'[图片]',mentionedSelf:false,groupTrigger:'context',groupAnchorId:current2.eventId,sentAt:now()-80,media:{path:'/tmp/cat2.jpg',kind:'image'}});
  const {ledger:l2,dispatcher:d2}=fixture(t,{vision:{settings:{maxPerTurn:1},async augment(image){
    if(image.media?.error)return null;
    return {text:'只有真图用到额度'};
  }}});
  l2.receive([failedFirst,okAfter,current2]);
  const out2=await d2.turnText(current2,'再看一次');
  assert.match(out2,/只有真图用到额度/u);
  assert.equal((out2.match(/【群聊图片发送人：/gu)??[]).length,1);
  // 若直接调单张失败图也不得消耗 _visionUsed
  d2._visionUsed=0;
  const untouched=await d2.turnText(failedFirst,'空行测试');
  assert.equal(untouched,'空行测试');
  assert.equal(d2._visionUsed,0);
});

test('被 @ 时只带最近 2 条群聊做指代消解',async t=>{
  const {ledger,dispatcher}=fixture(t,{memoryGroupMentionedContextTurns:2,memoryGroupActiveContextTurns:0,groupContextBudgetChars:1000});
  ledger.receive([
    event('h1',{text:'很早的一句'}),
    event('h2',{text:'中间一句'}),
    event('h3',{text:'刚才那句'}),
  ]);
  const body=dispatcher.turnBody(event('now'),true);
  assert.match(body,/【最近群聊】/);
  assert.match(body,/中间一句/);
  assert.match(body,/刚才那句/);
  assert.doesNotMatch(body,/很早的一句/);
});

test('主动接话不喂最近群聊，只走观察环',async t=>{
  const {ledger,dispatcher}=fixture(t,{memoryGroupMentionedContextTurns:2,memoryGroupActiveContextTurns:0});
  ledger.receive([event('h1',{text:'刚才那句'})]);
  const body=dispatcher.turnBody(event('now',{mentionedSelf:false}),true);
  assert.doesNotMatch(body,/【最近群聊】/);
  assert.match(body,/今天谁在/);
});

test('同批收件和乱序入库时，只引用当前群消息之前的发言',t=>{
  const {ledger,dispatcher}=fixture(t,{memoryGroupMentionedContextTurns:8});
  const current=event('current',{sentAt:now()-100,text:'回这条'});
  ledger.receive([
    event('future',{sentAt:now()-50,text:'未来一句'}),
    event('first',{sentAt:now()-200,text:'第一句'}),
    current,
    event('same-time',{sentAt:current.sentAt,text:'同时间但排在后面的消息'}),
    event('late-arrival',{sentAt:now()-150,text:'第二句'}),
    event('echo',{sentAt:now()-120,text:'有人复读 [billion-context] 的工具提示'}),
  ]);
  const text=dispatcher.turnBody(current,true);
  assert.match(text,/第一句\n群友：第二句/u);
  assert.doesNotMatch(text,/未来一句|同时间但排在后面|billion-context/u);
  assert.match(text,/回这条$/u);
});

test('三段按行去重：去重后不足两行整段不拼',async t=>{
  const {dispatcher}=fixture(t,{groupContextBudgetChars:1000});
  const out=dispatcher.budgetSegments([
    {header:'【A】',lines:['甲：好','乙：嗯']},
    {header:'【B】',lines:['甲：好','丙：哈']},
    {header:'【C】',lines:['丁：在','戊：哦']},
  ]);
  assert.match(out,/【A】/);
  assert.doesNotMatch(out,/【B】/);
  assert.match(out,/【C】/);
});

test('统一预算填满即止，后续段放不下就整段不拼',async t=>{
  const {dispatcher}=fixture(t,{groupContextBudgetChars:120});
  const out=dispatcher.budgetSegments([
    {header:'【头一】',lines:['甲：'+'一'.repeat(50),'乙：'+'二'.repeat(50)]},
    {header:'【头二】',lines:['丙：'+'三'.repeat(50),'丁：'+'四'.repeat(50)]},
  ]);
  assert.match(out,/【头一】/);
  assert.doesNotMatch(out,/【头二】/);
});

test('跨会话：只带别的聊天的发言，模式与截断生效',async t=>{
  const {ledger,dispatcher}=fixture(t,{boundary:{canRead:()=>true},crossTalk:{mode:'all',messages:4,chars:30}});
  ledger.receive([
    event('x1',{chatId:'456@chatroom',senderId:'wxid_other',text:'隔壁群刚才在聊一件很长的事情'.repeat(5)}),
    event('x2',{chatId:'456@chatroom',senderId:'wxid_other2',text:'隔壁群第二句'}),
  ]);
  const body=dispatcher.turnBody(event('now'),true);
  assert.match(body,/【别处刚聊到的】/);
  assert.match(body,/隔壁群/);
  for(const line of body.split('\n'))if(line.includes('隔壁群'))assert.ok(line.length<120);
});

test('跨会话 private-sees-groups：群里看不到别处，私聊能看到群',async t=>{
  const {ledger,dispatcher}=fixture(t,{boundary:{canRead:()=>true},crossTalk:{mode:'private-sees-groups',messages:4,chars:60}});
  ledger.receive([event('x1',{chatId:'456@chatroom',senderId:'wxid_other',text:'隔壁消息'})]);
  assert.doesNotMatch(dispatcher.turnBody(event('now'),true),/别处刚聊到的/);
  const privateBody=dispatcher.turnBody(event('p1',{chatType:'private',chatId:'wxid_master',senderId:'wxid_master',text:'在吗'}),false);
  assert.match(privateBody,/别处刚聊到的/);
});

test('跨会话按聊天单独关闭',async t=>{
  const {ledger,dispatcher}=fixture(t,{boundary:{canRead:()=>true},crossTalk:{mode:'all',messages:4,chars:60,perChat:{'123@chatroom':{mode:'off'}}}});
  ledger.receive([event('x1',{chatId:'456@chatroom',senderId:'wxid_other',text:'隔壁消息'})]);
  assert.doesNotMatch(dispatcher.turnBody(event('now'),true),/别处刚聊到的/);
});

test('卫生：同一句三十分钟内不重复说，旁观者旁白整条不发',async t=>{
  const clock={t:1_000_000};
  const {dispatcher}=fixture(t,{now:()=>clock.t});
  dispatcher.noteSaid('123@chatroom',['哈哈哈好']);
  assert.deepEqual(dispatcher.guardReplies('123@chatroom',['哈哈哈好！']),[]);
  assert.deepEqual(dispatcher.guardReplies('123@chatroom',['换个说法']),['换个说法']);
  assert.deepEqual(dispatcher.guardReplies('123@chatroom',['我当观众就好']),[]);
  clock.t+=31*60_000;
  assert.deepEqual(dispatcher.guardReplies('123@chatroom',['哈哈哈好']),['哈哈哈好']);
});

test('卫生：把判断过程/旁白当正文时逐行剥掉，只留真正要说的话',async t=>{
  const {dispatcher}=fixture(t,{});
  const leaked='主人说"这谁绷的住"，是在调侃别的群里的对话，群聊一句话接住就行。\n\n绷不住';
  assert.deepEqual(dispatcher.guardReplies('123@chatroom',[leaked]),['绷不住']);
  assert.deepEqual(dispatcher.guardReplies('123@chatroom',['群友在说']),[]);
  assert.deepEqual(dispatcher.guardReplies('123@chatroom',['群聊继续潜水']),[]);
});

test('平时聊天换行与多句自然分条，长回复保留网址和代码，极短单句保持一条',async t=>{
  const {dispatcher}=fixture(t,{groupChat:{enabled:true,maxBubbles:3}});
  const paragraphs=[
    '我刚刚试了一下，第一次打开的时候会稍微等一会儿，窗口出来以后就正常了。',
    '后来我换到另一个窗口，又确认了一遍，好像只在第一次载入时会有这个小停顿。',
    '我把截图和操作步骤也放在下面，遇到同样的情况可以按照这个顺序试一遍。',
    '如果还有报错，把完整提示给我看一下，我再帮你看一下是不是同一个原因。',
  ];
  assert.deepEqual(dispatcher.bubbles(paragraphs.join('\n\n')),[paragraphs[0],paragraphs[1],paragraphs.slice(2).join('\n\n')]);
  assert.deepEqual(dispatcher.bubbles('第一句\n\n第二句'),['第一句','第二句']);
  assert.deepEqual(dispatcher.bubbles('毕竟是我嘛\n算你有眼光\n记账上了'),['毕竟是我嘛','算你有眼光','记账上了']);
  assert.deepEqual(dispatcher.bubbles('算了\n？'),['算了？'],'孤立标点行合并到前一句');
  const short='明天下午有小雨，出门记得带伞。风大时可以走屋檐下面那条路。';
  assert.deepEqual(dispatcher.bubbles(short),[short]);
  const almost='雨'.repeat(16)+'。'+'风'.repeat(16);
  assert.deepEqual(dispatcher.bubbles(almost),[almost]);
  assert.deepEqual(dispatcher.bubbles(almost+'大'),['雨'.repeat(16)+'。','风'.repeat(16)+'大']);
  assert.deepEqual(dispatcher.bubbles('嗯？真的吗，那行。'),['嗯？真的吗，那行。']);
  const fenced='看下这段：\n```\nline1\n\nline2\n```\n拿去用吧';
  assert.deepEqual(dispatcher.bubbles(fenced),['看下这段：','```\nline1\n\nline2\n```','拿去用吧'],'代码块内换行不拆分');
  const url='https://example.test/a/1.23?q=look!';
  const code='```\nprint(1.23)\n\nprint("OK!")\n```';
  const two=[paragraphs[0],'这里是链接 '+url+' 和代码 '+code+'，带在一条里就好。'];
  assert.deepEqual(dispatcher.bubbles(two.join('')),two);
  const {dispatcher:single}=fixture(t,{groupChat:{enabled:true,maxBubbles:1}});
  assert.deepEqual(single.bubbles(two.join('')),[two.join('')]);
  assert.deepEqual(single.bubbles(two.join(''),'private'),two);
});

test('多锚点合批识图扫描批内全部成员锚点，且 unreadable 不消耗识图额度并按时间排序',async t=>{
  const id=ch=>ch.repeat(64);
  const m1=event(id('1'),{sentAt:now()-200,text:'@羽羽 帮我看看'});
  const m2=event(id('2'),{sentAt:now()-100,text:'@羽羽 还有下面那张'});
  const badImg=event(id('a'),{kind:'image',text:'[图片]',mentionedSelf:false,groupTrigger:'context',groupAnchorId:m1.eventId,sentAt:now()-190,media:{path:'/tmp/bad.jpg',kind:'image'}});
  const okImg1=event(id('b'),{kind:'image',text:'[图片]',mentionedSelf:false,groupTrigger:'context',groupAnchorId:m1.eventId,sentAt:now()-180,media:{path:'/tmp/ok1.jpg',kind:'image'}});
  const okImg2=event(id('c'),{kind:'image',text:'[图片]',mentionedSelf:false,groupTrigger:'context',groupAnchorId:m2.eventId,sentAt:now()-90,media:{path:'/tmp/ok2.jpg',kind:'image'}});
  const {ledger,dispatcher}=fixture(t,{vision:{settings:{maxPerTurn:2},async augment(image){
    if(image.eventId===badImg.eventId)return {error:'unreadable',kind:'image'};
    if(image.eventId===okImg1.eventId)return {text:'第一张猫猫'};
    return {text:'第二张蓝鲸'};
  }}});
  ledger.receive([badImg,okImg1,okImg2,m1,m2]);
  const out=await dispatcher.turnText(m1,'正文内容',{anchorIds:[m1.eventId,m2.eventId]});
  assert.equal(dispatcher._visionUsed,2,'unreadable 不占用 _visionUsed 额度');
  assert.match(out,/第一张猫猫/u);
  assert.match(out,/第二张蓝鲸/u);
  assert.ok(out.indexOf('第一张猫猫')<out.indexOf('第二张蓝鲸'),'识图结果按消息时间先后注入');
});

test('旁听防卫只拦纯退场套话，不误杀含「你俩」的实用回答或关闭开关的回复',async t=>{
  const {filterReplyBubbles}=await import('../src/harness/reply-guard.js');
  const {dispatcher}=fixture(t,{});
  assert.deepEqual(dispatcher.guardReplies('123@chatroom',['你俩明天下午两点集合吧。']),['你俩明天下午两点集合吧。']);
  assert.deepEqual(dispatcher.guardReplies('123@chatroom',['你俩去吃火锅呗']),['你俩去吃火锅呗']);
  assert.deepEqual(dispatcher.guardReplies('123@chatroom',['我当观众就好']),[]);
  assert.deepEqual(dispatcher.guardReplies('123@chatroom',['你俩慢慢聊']),[]);
  assert.deepEqual(dispatcher.guardReplies('123@chatroom',['你们继续聊吧']),[]);
  assert.deepEqual(filterReplyBubbles(['你俩慢慢聊'],{spectator:false}),['你俩慢慢聊']);
});

test('3.3.1 TextDispatcher 常规群召回自动排除【群聊现场】【群聊话题梗概】【别处刚聊到的】已涵盖事件',async t=>{
  const {mkdtempSync:mk,rmSync:rm}=await import('node:fs');
  const dir=mk(path.join(tmpdir(),'yuyu-gc-331-'));
  const ledger=new Ledger(path.join(dir,'host.sqlite'));
  t.after(()=>{ledger.close();rm(dir,{recursive:true,force:true});});

  const histEv=event('1'.repeat(64),{text:'昨天说好城西樱花公园见',sentAt:now()-60_000,mentionedSelf:false,groupTrigger:'context'});
  const talkEv=event('2'.repeat(64),{chatId:'456@chatroom',senderId:'wxid_other',text:'隔壁群刚也聊樱花公园',sentAt:now()-20_000,mentionedSelf:false});
  const curEv=event('3'.repeat(64),{text:'@羽羽 樱花公园几点集合？',sentAt:now()-1000,mentionedSelf:true,groupTrigger:'mention'});
  [histEv,talkEv,curEv].forEach((ev,i)=>{ev.sourceCursor=JSON.stringify({shard:'test',localId:i+1});});
  ledger.receive([histEv,talkEv,curEv]);
  ledger.db.prepare("UPDATE inbox SET state='ignored' WHERE event_id IN (?,?)").run(histEv.eventId,talkEv.eventId);

  const capturedExclude=[];
  const sessions={createInWorkspace:async()=>'s-gc',submit:async()=>{},activeTurn:()=>'1',final:async()=>({status:'absent'})};
  const groupObserver={
    config:{summaryEnabled:true,topicGapMinutes:30,snapshotUnreadTurns:12},
    topicContext:()=>({text:'【群聊话题梗概】\n准备野餐。',sourceIds:new Set(['wxdb:'+'4'.repeat(64)])}),
  };
  const dispatcher=new TextDispatcher({
    ledger,regularGroupSessions:sessions,workspace:{id:'ws'},accountId:'account',generation:'epoch',
    boundary:new WechatMemoryBoundary({ledger,accountId:'account',generation:'epoch',policy:{
      revision:'1',resolveWechat:e=>e,authorizeSource:()=>true,authorizeSameConversationSource:()=>true,
    }}),
    peers:[chat(),chat({chatId:'456@chatroom',displayName:'隔壁群',groupMode:'regular',replying:true})],
    memoryGroup:true,groupContextTurns:8,memoryGroupMentionedContextTurns:8,memoryGroupRecallCharacters:240,
    memoryGroupMentionedRecallCharacters:240,
    groupToolReplies:true,requireGroupReplyFormat:true,
    groupChat:{enabled:true,continuous:true},
    groupObserver,groupObserverConfig:groupObserver.config,
    crossTalk:{mode:'all',messages:4,chars:60},
    memory:{
      hasPending:()=>false,
      async recallForGroup(_ev,_sid,opts){
        capturedExclude.push(opts.excludeEventIds);
        return{text:'',items:[]};
      },
      renderPersonCards:()=>'',
      recentTrustedGroupBridge:()=>({text:'',items:[],sourceIds:new Set()}),
    },
    signal:new AbortController().signal,now,
  });
  dispatcher.boundary.recentGroupMessages=()=>[histEv];
  await dispatcher.tick();
  assert.equal(capturedExclude.length,1);
  const excl=capturedExclude[0];
  assert.equal(excl.has(histEv.eventId),true,'现场可见历史应排重');
  assert.equal(excl.has(talkEv.eventId),true,'别处刚聊到的事件应排重');
  assert.equal(excl.has('wxdb:'+'4'.repeat(64)),true,'话题梗概源事件应排重');
  assert.equal(excl.has(curEv.eventId),true,'当前消息应排重');
});

test('3.3.3 TextDispatcher + MemoryCoordinator 信任群端到端：主人在场注入并追踪来源、去重【相关记忆】，群友说话 0 注入',async t=>{
  const {mkdtempSync:mk,rmSync:rm}=await import('node:fs');
  const {DatabaseSync}=await import('node:sqlite');
  const {MemoryStore}=await import('../src/memory/store.js');
  const {IdentityService}=await import('../src/core/identity.js');
  const {MemoryPolicy}=await import('../src/core/policy.js');
  const {MemoryRetrieval}=await import('../src/memory/retrieval.js');
  const {WechatMemoryBoundary}=await import('../src/adapters/wechat/memory-boundary.js');
  const {MemoryCoordinator}=await import('../src/memory/coordinator.js');

  const dir=mk(path.join(tmpdir(),'yuyu-gc-333-'));
  const ledger=new Ledger(path.join(dir,'host.sqlite'));
  const transportFile=path.join(dir,'transport.sqlite');
  const tdb=new DatabaseSync(transportFile);
  tdb.exec('CREATE TABLE observations(source_id TEXT PRIMARY KEY,payload TEXT,hash TEXT)');
  let nowMs=10_000_000;
  const store=new MemoryStore(path.join(dir,'memory.sqlite'),path.join(dir,'rev.sqlite'),{now:()=>nowMs});
  t.after(()=>{store.close();tdb.close();ledger.close();rm(dir,{recursive:true,force:true});});

  const identity=new IdentityService(store.journal,{now:()=>nowMs});
  identity.registerCoopanion({accountId:'desk',epoch:'ep-1',subjectId:'desk-user'});
  identity.bindOwner({channel:'coopanion',accountId:'desk',subjectId:'desk-user',actorId:'test',reason:'bind'});
  identity.bindOwner({channel:'wechat',accountId:'account',subjectId:'owner',actorId:'test',reason:'bind'});

  const policy=new MemoryPolicy({
    store,identity,crossTalk:{mode:'off'},
    memorySharing:{
      ownerUnified:false,ownerRecentBridge:false,ownerRecentHours:6,ownerRecentItems:4,
      trustedChats:['123@chatroom'],trustedRecentBridgeChats:['123@chatroom'],trustedRecentBridgeMode:'overlap-or-recent',
    },
  });
  const boundary=new WechatMemoryBoundary({ledger,policy,accountId:'account',generation:'epoch',transportFile});
  const retrieval=new MemoryRetrieval({store,now:()=>nowMs});
  const workspace={id:'ws'};
  const sessions={
    submitted:[],
    createInWorkspace:async()=>'s-333',
    submit:async(_sid,payload)=>{sessions.submitted.push(payload);},
    activeTurn:()=>null,
    final:async()=>({status:'absent'}),
  };
  const coordinator=new MemoryCoordinator({store,ledger,sessions,workspace,accountId:'account',generation:'epoch',signal:new AbortController().signal,retrieval,boundary});

  // 写入一条主人微信私聊 fact（关键词匹配「抹茶生巧」），以及一条主人桌宠近期 dialogue（若被私聊 fact 覆盖关键词）
  const privEventId='wxdb:'+'a'.repeat(64);
  const privMsg={
    version:1,eventId:privEventId,accountId:'account',generation:'epoch',
    chatType:'private',chatId:'owner',senderId:'owner',sourceCursor:JSON.stringify({shard:'msg',localId:1}),
    sentAt:nowMs-30*60_000,kind:'text',text:'记住：下午去买了北海道抹茶生巧准备带去聚会',
  };
  ledger.receive([privMsg]);
  ledger.db.prepare("UPDATE inbox SET state='confirmed' WHERE event_id=?").run(privEventId);
  const ownerDest=identity.wechat(privMsg);
  store.bind({accountId:'account',chatType:'private',chatId:'owner',senderId:'owner',destination:ownerDest},
    {kind:'admitted-message',eventId:privEventId,text:privMsg.text,sentAt:privMsg.sentAt}).rememberExplicit();

  const deskEventId='coopanion:'+JSON.stringify(['desk','ep-1','d-1']);
  const deskDest=identity.coopanion({accountId:'desk',epoch:'ep-1'});
  store.bind({accountId:'desk',chatType:'desktop',chatId:'desktop-private',senderId:'desk-user',destination:deskDest},
    {kind:'admitted-message',eventId:deskEventId,text:'记住：桌宠这边顺手也买了一盒抹茶生巧礼盒',sentAt:nowMs-20*60_000}).rememberExplicit();

  const groupOwnerMsg=event('b'.repeat(64),{
    senderId:'owner',text:'@羽羽 今晚要不要带北海道抹茶生巧去聚会？',sentAt:nowMs-1000,mentionedSelf:true,
    sourceCursor:JSON.stringify({shard:'msg',localId:2}),
  });
  ledger.receive([groupOwnerMsg]);

  const dispatcher=new TextDispatcher({
    ledger,regularGroupSessions:sessions,workspace,accountId:'account',generation:'epoch',
    peers:[chat({replying:true}),{chatType:'private',chatId:'owner',displayName:'主人',isMaster:true,replying:true}],
    boundary,memory:coordinator,
    memoryGroup:true,groupContextTurns:4,memoryGroupMentionedContextTurns:4,memoryGroupRecallCharacters:240,
    memoryGroupMentionedRecallCharacters:240,
    crossTalk:{mode:'off'},groupChat:{enabled:true,continuous:false},
    signal:new AbortController().signal,now:()=>nowMs,
  });

  await dispatcher.tick();
  const ownerWork=ledger.db.prepare('SELECT input_text FROM event_work WHERE event_id=?').get(groupOwnerMsg.eventId);
  assert.ok(ownerWork?.input_text,'主人在场发言回合应入队并生成提示词');
  assert.match(ownerWork.input_text,/【主人刚在私聊\/桌宠提过】/u);
  assert.match(ownerWork.input_text,/抹茶生巧/u);
  // 已桥接事件必须从【相关记忆】排重，不得双区块重复出现
  const afterBridge=ownerWork.input_text.split('【主人刚在私聊/桌宠提过】')[1]??'';
  if(afterBridge.includes('【相关记忆】')){
    const recallSection=afterBridge.split('【相关记忆】')[1]??'';
    assert.doesNotMatch(recallSection,/抹茶生巧/);
  }
  const trackedWx=ledger.db.prepare('SELECT source_id FROM core_wechat_sources WHERE event_id=?').all(groupOwnerMsg.eventId).map(r=>r.source_id);
  const trackedExt=ledger.db.prepare('SELECT source_id FROM core_external_sources WHERE event_id=?').all(groupOwnerMsg.eventId).map(r=>r.source_id);
  assert.ok(trackedWx.includes(privEventId)||trackedExt.includes(deskEventId),'必须持久化桥接来源依赖用于版本/撤回核对');

  // 完成上一轮出队后，再由群友 @ 提问同一群（避免与主人消息同批合并）
  ledger.db.prepare("UPDATE inbox SET state='confirmed' WHERE event_id=?").run(groupOwnerMsg.eventId);
  nowMs+=60_000;
  const groupFriendMsg=event('c'.repeat(64),{
    senderId:'wxid_friend',text:'@羽羽 今晚要不要带北海道抹茶生巧去聚会？',sentAt:nowMs-500,mentionedSelf:true,
    sourceCursor:JSON.stringify({shard:'msg',localId:3}),
  });
  ledger.receive([groupFriendMsg]);
  await dispatcher.tick();
  const friendWork=ledger.db.prepare('SELECT input_text FROM event_work WHERE event_id=?').get(groupFriendMsg.eventId);
  assert.ok(friendWork?.input_text,'群友 @ 回合也应正常处理');
  assert.doesNotMatch(friendWork.input_text,/【主人刚在私聊\/桌宠提过】/u,'群友发言回合绝对 0 注入主人近期桥接');
});

test('跨会话模式和两项预算分别继承单聊、通配和全局值',t=>{
  const perChat={'*':{mode:'off',messages:1},owner:{chars:70}};
  const {ledger,dispatcher}=fixture(t,{crossTalk:{perChat},boundary:{canRead:()=>true}});
  const owner=event('now',{chatId:'owner',chatType:'private'});
  ledger.receive(['a','b','c'].map(id=>event(id,{text:id.repeat(90)})));
  assert.equal(dispatcher.groupCrossTalk(owner),null);
  perChat['*'].mode='private-sees-groups';
  assert.deepEqual(dispatcher.groupCrossTalk(owner).lines.map(line=>line.split('：').at(-1)),['c'.repeat(69)+'…']);
  perChat.owner={messages:2};
  perChat['*'].chars=40;
  assert.deepEqual(dispatcher.groupCrossTalk(owner).lines.map(line=>line.split('：').at(-1)),['c'.repeat(39)+'…','b'.repeat(39)+'…']);
});

test('无记忆边界时仍剔除群历史中已取消和已撤回的来源',t=>{
  const {ledger,dispatcher}=fixture(t,{memoryEnabled:false});
  ledger.receive(['visible','cancelled','revoked'].map(id=>event(id,{text:id})));
  ledger.db.exec("UPDATE inbox SET state='cancelled' WHERE event_id='wxdb:cancelled'");
  ledger.db.prepare('INSERT INTO wechat_revocations VALUES (?,?,?,?)').run('wxdb:revoked','hash','account','epoch');
  const sourceIds=new Set();
  const history=dispatcher.groupHistory('123@chatroom',{turns:1,sourceIds});
  assert.match(history,/visible/);
  assert.deepEqual([...sourceIds],['wxdb:visible']);
});

test('识图等待期间撤回的图片不进正文和来源，包括关闭记忆时',async t=>{
  for(const via of ['boundary','ledger','cancelled']){
    let revoked=false;
    const image=event(via,{kind:'image',text:'[图片]',media:{path:'fixture.jpg'}});
    const {ledger,dispatcher}=fixture(t,{
      memoryEnabled:via==='boundary',boundary:via==='boundary'?{sourceRevoked:()=>revoked}:null,
      vision:{async augment(){
        await Promise.resolve();
        if(via==='boundary')revoked=true;
        if(via==='ledger')ledger.db.prepare('INSERT INTO wechat_revocations VALUES (?,?,?,?)').run(image.eventId,'hash','account','epoch');
        if(via==='cancelled')ledger.db.prepare("UPDATE inbox SET state='cancelled' WHERE event_id=?").run(image.eventId);
        return {text:'已撤回的图片'};
      }},
    });
    ledger.receive([image]);
    const sourceIds=new Set();
    assert.equal(await dispatcher.turnText(image,'原文',{sourceIds}),'原文');
    assert.equal(sourceIds.size,0);
  }
});

test('跨会话须有边界，取消和撤回即使未同步到策略也不能读',t=>{
  const {ledger,dispatcher}=fixture(t);
  const other=id=>event(id,{chatId:'456@chatroom',text:id});
  ledger.receive(['cancelled','revoked','visible'].map(other));
  assert.equal(dispatcher.groupCrossTalk(event('now')),null);
  ledger.db.exec("UPDATE inbox SET state='cancelled' WHERE event_id='wxdb:cancelled'");
  ledger.db.prepare('INSERT INTO wechat_revocations VALUES (?,?,?,?)').run('wxdb:revoked','hash','account','epoch');
  dispatcher.boundary={canRead:()=>true};
  const ids=new Set();
  assert.equal(dispatcher.groupCrossTalk(event('now'),ids).lines.length,1);
  assert.deepEqual([...ids],['wxdb:visible']);
});

test('锚点和回溯识图过滤取消、撤回及观察队列中失效的图片，只追踪已描述来源',async t=>{
  const current=event('a'.repeat(64));
  const image=(id,anchor=false)=>event(id,{kind:'image',mentionedSelf:false,text:'[图片]',media:{path:'x.jpg'},
    ...(anchor?{groupTrigger:'context',groupAnchorId:current.eventId}:{})});
  const seen=[], ids=new Set();
  const {ledger,dispatcher}=fixture(t,{groupChat:{enabled:true,continuous:true},
    boundary:{recentGroupImages:()=>[image('stale'),image('observed')],sourceRevoked:id=>id==='wxdb:stale'},
    vision:{settings:{maxPerTurn:8},augment:async img=>{seen.push(img.eventId);return img.eventId.endsWith('empty')?null:{text:'猫'};}}});
  ledger.receive([image('cancelled',true),image('gone',true),image('gone2'),image('ok',true),image('empty'),current]);
  ledger.db.exec("UPDATE inbox SET state='cancelled' WHERE event_id='wxdb:cancelled'");
  for(const id of ['gone','gone2'])ledger.db.prepare('INSERT INTO wechat_revocations VALUES (?,?,?,?)').run('wxdb:'+id,id,'account','epoch');
  await dispatcher.turnText(current,'看图',{sourceIds:ids});
  assert.deepEqual(seen.sort(),['wxdb:empty','wxdb:observed','wxdb:ok']);
  assert.deepEqual([...ids].sort(),['wxdb:observed','wxdb:ok']);
});

test('识图来源随回合入账，撤回图片立即阻止回复并使会话待修复',async t=>{
  const revoked=new Set(), submitted=[];
  const sessions={createInWorkspace:async()=>'image-session',final:async()=>({status:'absent'}),
    submit:async({text})=>submitted.push(text)};
  const {ledger,dispatcher}=fixture(t,{regularGroupSessions:sessions,vision:{augment:async()=>({text:'一只猫'})}});
  const policy={revision:'1',sourceIsRevoked:id=>revoked.has(id),resolveWechat:e=>e,authorizeSameConversationSource:()=>true};
  const boundary=new WechatMemoryBoundary({ledger,accountId:'account',generation:'epoch',policy});
  dispatcher.boundary=boundary;
  const current=event('c'.repeat(64),{sourceCursor:'{"shard":"test","localId":1}'});
  const image=event('d'.repeat(64),{kind:'image',text:'[图片]',mentionedSelf:false,groupTrigger:'context',
    groupAnchorId:current.eventId,media:{path:'cat.jpg'}});
  ledger.receive([image,current]);
  ledger.db.prepare("UPDATE inbox SET state='ignored' WHERE event_id=?").run(image.eventId);
  await dispatcher.tick();
  assert.match(submitted[0],/一只猫/);
  assert.equal(boundary.canReply(current.eventId),true);
  revoked.add(image.eventId);
  assert.equal(boundary.canReply(current.eventId),false);
  assert.equal(boundary.sessionCurrent('image-session'),false);
});

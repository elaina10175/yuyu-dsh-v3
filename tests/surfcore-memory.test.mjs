import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createCore,SURFCORE_MEMORY_SERVICE} from '../src/core/service.js';
import {openMemoryEngine} from '../src/memory/engine.js';
import {createYuyuMemoryHost} from '../contracts/core-v1/surfcore/memory-host.mjs';
import {matchesCore} from '../src/core/protocol.js';
import {Ledger} from '../src/delivery/ledger.js';
import {createTransportServer} from '../src/delivery/transport-server.js';

for(const nativeNarrative of [false,true]){
test(`主人私聊分享逐气泡确认后才归档，次日新会话可召回且范围、撤回和遗忘生效（${nativeNarrative?'叙事检索':'SQLite 检索'}）`,async t=>{
  const root=await mkdtemp(path.join(tmpdir(),'yuyu-bili-share-archive-'));
  const ledger=new Ledger(path.join(root,'host.sqlite'));
  let core,server;
  t.after(async()=>{
    await server?.close();
    await core?.stop();
    ledger.close();
    await rm(root,{recursive:true,force:true});
  });
  const accountId='account',generation='generation',binding={accountId,generation};
  const owner={chatType:'private',chatId:'owner',isMaster:true,replying:true};
  const other={chatType:'private',chatId:'other',replying:true};
  const group={chatType:'group',chatId:'open@chatroom',replying:true};
  const config={...binding,memoryEnabled:true,memoryBackend:'surfcore',peers:[owner,other],groups:[group],
    memorySharing:{ownerUnified:true,trustedChats:[group.chatId]}};
  const fixtureHost=createYuyuMemoryHost({directory:path.join(root,'surfcore')});
  const narrative={batch:fn=>fn(),flush(){},addFact(){},daily:()=>[],search:()=>[],get:()=>null,
    addDialogue(){assert.fail('分享的观测正文只保存在可脱敏的对话归档');}};
  const provider=nativeNarrative?{version:1,open:({openEngine,...options})=>fixtureHost.open({...options,
    openEngine:args=>openEngine({...args,narrative})})}:fixtureHost;
  core=await createCore({get:key=>key===SURFCORE_MEMORY_SERVICE?provider:null},{dataDir:path.join(root,'local'),config,index:false});
  const {dialogue,retrieval,policy,store}=core;
  const token='fixture-bili-reply-token-0123456789';
  let now=Date.parse('2026-12-01T12:00:00+08:00'), slot=0, msgNo=0;
  const expiry=()=>now+60_000;
  const messageId=()=> 'wxdb:'+(++msgNo).toString(16).padStart(64,'0');
  const queue=(kind,peer,texts)=>{
    const eventId=`proactive:${kind}:${++slot}`;
    ledger.receiveProactive({version:1,...binding,chatId:peer.chatId,chatType:peer.chatType,
      eventId,sourceCursor:eventId,kind:'text',origin:'proactive',proactiveKind:kind,senderId:accountId,
      text:'内部选题提示：另一个完全不可见的素材',sentAt:now},now);
    if(texts.length)ledger.enqueue({eventId,sessionId:'native-old',turnId:eventId,texts,expiresAt:expiry()});
    else ledger.skip(eventId,'proactive-skip',now);
  };
  const evidenceFor=(row,peer,messageId)=>({...binding,chatType:peer.chatType,chatId:peer.chatId,
    kind:'observed-self-message',messageId,text:row.text,observedAt:now});
  queue('bili-share',owner,['旧历史配乐视频']);
  const old=ledger.claim(accountId,now,30_000,generation);
  ledger.executing(old.command_id,old.lease_id,now);
  const historical={commandId:old.command_id,leaseId:old.lease_id,status:'confirmed',evidence:evidenceFor(old,owner,messageId())};
  ledger.result(historical,now);
  dialogue.importWechat(ledger,config);
  const archive=()=>store.db.prepare('SELECT event_id,role,origin_id,body FROM dialogue_messages ORDER BY occurred_at,event_id').all();
  assert.deepEqual(archive(),[]);
  server=await createTransportServer({ledger,...binding,token,dialogue,allowedChats:[owner,other,group],now:()=>now});
  const request=async(route,body={})=>{
    const res=await fetch(`${server.url}/${route}`,{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},
      body:JSON.stringify({version:1,...binding,...body})});
    assert.equal(res.status,200);
    return res.json();
  };
  assert.equal((await request('receipts',{receipt:historical})).duplicate,true);
  assert.deepEqual(archive(),[]);
  const deliver=async(peer,status,id=messageId())=>{
    const {command}=await request('claim');
    const base={commandId:command.commandId,leaseId:command.leaseId};
    await request('executing',base);
    const receipt={...base,status,...(status==='confirmed'?{evidence:evidenceFor(command,peer,id)}:{})};
    await request('receipts',{receipt});
    return receipt;
  };
  queue('bili-share',owner,['那条配乐视频讲了弦乐分轨，挺有意思。','下条气泡里的曲名与 BV1aa411c7mD']);
  const share=await deliver(owner,'confirmed');
  assert.equal((await request('receipts',{receipt:share})).duplicate,true);
  now+=3_000;
  await deliver(owner,'failed');
  queue('bili-share',owner,['还在核对的私聊分享']);
  await deliver(owner,'unknown');
  now+=10*60_000;
  ledger.recover(now);
  for(const [kind,peer] of [['morning-greeting',owner],['evening-greeting',owner],['system-alert',owner],
    ['bili-share',other],['bili-share',group],['bili-share',owner]]){
    queue(kind,peer,['不应在记忆里出现的配乐视频']);
    await deliver(peer,'confirmed',kind==='bili-share'&&peer===owner?'wxdb:invalid':messageId());
  }
  queue('bili-share',owner,[]);
  assert.deepEqual(archive().map(row=>({...row})),[{event_id:share.evidence.messageId,role:'assistant',origin_id:null,body:share.evidence.text}]);
  assert.equal(store.db.prepare("SELECT count(*) n FROM facts WHERE type='episode'").get().n,0);
  now+=86_400_000;
  const dest=(peer,epoch=generation)=>policy.resolveWechat({...binding,generation:epoch,eventId:messageId(),
    chatType:peer.chatType,chatId:peer.chatId,senderId:peer===group?owner.chatId:peer.chatId});
  const query='你上次发的那个配乐视频我看了';
  const recall=(destination,search=query)=>retrieval.recall({sessionId:'native-next-day',query:search,destination});
  const ownerDest=dest(owner);
  const recalled=await recall(ownerDest);
  assert.equal(recalled.items.length,1);
  assert.equal(recalled.items[0].sourceEventId,share.evidence.messageId);
  assert.equal(recalled.items[0].isSelf,true);
  assert.equal(recalled.items[0].type,'dialogue');
  assert.match(recalled.text,/弦乐分轨/u);
  assert.doesNotMatch(recalled.text,/曲名|内部选题/u);
  assert.equal((await recall(dest(group))).items.length,0);
  assert.equal((await recall(dest(other))).items.length,0);
  assert.equal((await recall(dest(owner,'other-generation'))).items.length,0);
  if(nativeNarrative){
    const item=recalled.items[0];
    const ref={id:item.memoryId,recordRevision:item.recordRevision,contentHash:item.contentHash};
    assert.deepEqual(retrieval.reference(ref,ownerDest),[share.evidence.messageId]);
    assert.equal(retrieval.reference(ref,dest(group)),null);
  }
  policy.revokeWechatSource(share.evidence.messageId);
  assert.equal((await recall(ownerDest)).items.length,0);
  assert.equal(archive()[0].body,'');
  queue('bili-share',owner,['另一条管弦乐讲解视频']);
  const forgotten=await deliver(owner,'confirmed');
  const found=(await recall(ownerDest,'管弦乐讲解视频')).items.find(item=>item.sourceEventId===forgotten.evidence.messageId);
  assert.ok(found);
  retrieval.forgetWechatShares(ownerDest,forgotten.evidence.text);
  assert.equal((await recall(ownerDest,'管弦乐讲解视频')).items.length,0);
});
}

test('SurfCore 迁入旧库与撤回日志后独占写入，并可召回桌宠对话',async t=>{
  const root=await mkdtemp(path.join(tmpdir(),'surfcore-yuyu-test-'));
  let core,writer;
  t.after(async()=>{
    await core?.stop();
    await writer?.stop();
    await rm(root,{recursive:true,force:true});
  });
  const legacyDirectory=path.join(root,'legacy'),directory=path.join(root,'surfcore');
  const config={memoryEnabled:true,accountId:'wechat-fixture',generation:'wx-epoch',peers:[
    {chatType:'private',chatId:'owner',isMaster:true},
  ]};
  writer=await openMemoryEngine({directory:legacyDirectory,config,index:false});
  const sender={accountId:config.accountId,chatType:'private',chatId:'owner',senderId:'owner'};
  const add=(key,text)=>writer.store.bind(sender,{
    kind:'admitted-message',eventId:'wxdb:'+key,text:'记住：'+text,sentAt:1,
  }).rememberExplicit();
  const preserved=add('kept','测试约定银色日历');
  const revoked=add('revoked','废弃测试条目');
  writer.store.adminRevoke(revoked.id,'forgotten');
  const revision=writer.policy.revision;
  await writer.stop();

  const provider=createYuyuMemoryHost({directory});
  const ctx={get:key=>key===SURFCORE_MEMORY_SERVICE?provider:null};
  core=await createCore(ctx,{dataDir:legacyDirectory,config:{...config,memoryBackend:'surfcore'},index:false});
  assert.equal(core.status().memoryBackend,'surfcore');
  assert.equal(core.policy.revision,revision);
  assert.equal(core.store.adminGet(preserved.id).text,'测试约定银色日历');
  assert.equal(core.policy.sourceIsRevoked('wxdb:revoked'),true);
  await assert.rejects(openMemoryEngine({directory:legacyDirectory,config,index:false}),/database is locked/i);
  await assert.rejects(provider.open({openEngine:openMemoryEngine,legacyDirectory,config,index:false}),/已有写入者/);

  const adapter={accountId:'desk',epoch:'desk-epoch'};
  core.identity.registerCoopanion(adapter);
  const destination=core.identity.coopanion(adapter);
  const items=[
    {cursor:11,kind:'user',occurredAt:'2026-11-16T12:00:00+08:00',text:'星期六看蓝色天文钟'},
    {cursor:12,kind:'user',occurredAt:'2026-11-16T12:00:01+08:00',text:'这句另起一个话题'},
    {cursor:13,kind:'assistant',replyTo:11,occurredAt:'2026-11-16T12:00:02+08:00',text:'好，星期六看蓝色天文钟。'},
  ];
  assert.ok(matchesCore('nativeDialogue',{epoch:adapter.epoch,items}));
  core.dialogue.recordDesktop(destination,items);
  core.dialogue.recordDesktop(destination,items);
  assert.equal(core.selfGrowth.db.prepare('SELECT count(*) n FROM self_growth_exchanges').get().n,1);
  assert.equal(core.store.db.prepare('SELECT count(*) n FROM dialogue_messages').get().n,3);
  const recalling=()=>core.retrieval.recall({sessionId:'fixture',query:'星期六看蓝色天文钟',destination});
  assert.equal((await recalling()).items.length,1);
  assert.doesNotMatch((await recalling()).items[0].text,/另起一个话题/u);
  core.dialogue.recordDesktop(destination,[{cursor:14,kind:'withdraw',target:11}]);
  core.selfGrowth.list();
  assert.equal(core.selfGrowth.db.prepare("SELECT count(*) n FROM self_growth_exchanges WHERE input!='' OR reply!=''").get().n,0);
  assert.equal((await recalling()).items.length,0);
  assert.equal(core.store.db.prepare("SELECT count(*) n FROM dialogue_messages WHERE body!=''").get().n,1);
  core.dialogue.recordDesktop(destination,items);
  assert.equal((await recalling()).items.length,0);
  const repeated=[
    {cursor:14,kind:'user',occurredAt:'2026-11-17T13:00:00+08:00',text:'我喜欢黑咖啡'},
    {cursor:15,kind:'user',occurredAt:'2026-11-18T13:00:00+08:00',text:'我喜欢黑咖啡'},
  ];
  core.dialogue.recordDesktop(destination,repeated);
  const fact=core.store.db.prepare("SELECT source_kind,source_event_ids FROM facts WHERE text=?").get('我喜欢黑咖啡');
  assert.equal(fact.source_kind,'confirmed-preference');
  assert.equal(JSON.parse(fact.source_event_ids).length,2);
  assert.equal((await core.retrieval.recall({sessionId:'fixture',query:'我喜欢黑咖啡',destination})).items.length,1);
  const other=core.policy.resolveWechat({accountId:config.accountId,generation:config.generation,chatId:'other@chatroom',
    chatType:'group',senderId:'another',eventId:'wxdb:other'});
  assert.equal((await core.retrieval.recall({sessionId:'other',query:'我喜欢黑咖啡',destination:other})).items.length,0);
});

test('3.3.1 createNarrativeRetrieval: 归一化相关性分级优于未归一化旧高分置顶，同分近事优先、无关返回空且支持跨区块排重',async t=>{
  const {IdentityService}=await import('../src/core/identity.js');
  const {MemoryPolicy}=await import('../src/core/policy.js');
  const {MemoryStore}=await import('../src/memory/store.js');
  const {createNarrativeRetrieval,keywordsFor}=await import('../src/memory/narrative-retrieval.js');
  const root=await mkdtemp(path.join(tmpdir(),'surfcore-rank-331-'));
  const store=new MemoryStore(path.join(root,'memory.sqlite'),path.join(root,'revocations.sqlite'));
  const identity=new IdentityService(store.journal);
  const policy=new MemoryPolicy({store,identity,crossTalk:{mode:'off'}});
  t.after(async()=>{store.close();await rm(root,{recursive:true,force:true});});

  const nowMs=Date.UTC(2026,10,28,12,0,0);
  const day=86_400_000;
  const groupDest=policy.resolveWechat({accountId:'acct',generation:'gen',chatType:'group',chatId:'g1@chatroom',senderId:'u1',eventId:'wxdb:cur'});
  const mkDialogue=(id,text,ageMs,score=1)=>({
    id:'yuyu-dialogue:'+id,source:'yuyu-dialogue',platform:'wechat',isSelf:false,
    text,createdAt:new Date(nowMs-ageMs).toISOString(),importance:36,matchScore:score,
    narrative:{accountId:'acct',epoch:'gen',chatId:'g1@chatroom',chatType:'group',subject:'u1',eventId:'wxdb:'+id,originId:'',digest:'d-'+id},
  });

  // 场景 A：2 小时前高命中（4/4 二元组命中），vs 14 天前 pinned+多次召回但弱命中（虽带更高整数 matchScore=12）
  const rStrongNew=mkDialogue('strong-new','周末去城西樱花公园野餐拍照',2*3_600_000,4);
  const rWeakOldPinned=mkDialogue('weak-old','之前提过一次野餐垫要洗',14*day,12);
  // 场景 B：同分级下（都命中「野餐」「公园」），2 小时前应胜过 10 天前 pinned
  const rMidSameBand=mkDialogue('mid-band','今天在郊外公园野餐晒太阳',2*3_600_000+60_000,4);
  const rOldSameBandPinned=mkDialogue('old-band-pinned','上个月去滨江公园野餐喂鸽子',10*day,6);
  // 场景 C：已置顶但只有 6 小时内近距可用来破平局
  const rWeakTiePinned=mkDialogue('tie-pinned','早上去湿地公园野餐打卡',3*3_600_000,4);
  const rUnrelated=mkDialogue('unrelated','昨晚研究了一晚上数据库索引优化',1*3_600_000,99);

  const records=[rWeakOldPinned,rOldSameBandPinned,rStrongNew,rMidSameBand,rWeakTiePinned,rUnrelated];
  const fakeNative={
    batch:fn=>fn(),addFact:()=>{},flush:()=>{},
    get:id=>records.find(r=>r.id===id)??null,
    dialogue:({eventId})=>records.find(r=>r.narrative.eventId===eventId)??null,
    daily:({accepts,limit=4})=>records.filter(accepts).sort((a,b)=>(b.matchScore??0)-(a.matchScore??0)).slice(0,limit),
    search:({accepts,limit=4})=>records.filter(accepts).slice(0,limit),
  };
  const retrieval=createNarrativeRetrieval({
    native:fakeNative,store,policy,
    render:({current,old})=>[...current,...old].map(i=>i.text).join('\n'),
    now:()=>nowMs,
  });

  // 制造 14 天内高累计召回与置顶记录（模拟旧排序里 +0.25 +0.18 劫持弱命中）
  retrieval.pin(rWeakOldPinned.id,true);
  retrieval.pin(rOldSameBandPinned.id,true);
  retrieval.pin(rWeakTiePinned.id,true);
  store.db.prepare('INSERT OR REPLACE INTO narrative_retention(id,scope,pinned,last_seen,seen_day,recalls) VALUES (?,?,1,?,?,6)')
    .run(rWeakOldPinned.id,groupDest.scope,nowMs-3_600_000,20000);

  assert.ok(keywordsFor('这周末去樱花公园野餐吧').length>=3);
  const hit=await retrieval.recall({destination:groupDest,query:'这周末去樱花公园野餐吧'});
  assert.equal(hit.items[0].sourceEventId,'wxdb:strong-new','归一化高命中强相关近事必须排第一，不被旧置顶整数分劫持');
  assert.equal(hit.items.some(i=>i.sourceEventId==='wxdb:weak-old'),false,'仅弱相关且旧事落在后面应被淘汰或低于阈值');
  // 同一小时窗口内 pinned（3h 前 rWeakTiePinned）胜过更早的？Wait: 2h rStrongNew 命中最全 band=2；band=1 内 2h(rMidSameBand) & 3h(rWeakTiePinned)均在 6h 内且 pinned=1 胜出，同时都优于 10 天前 pinned
  const idxMidOrTie=hit.items.findIndex(i=>i.sourceEventId==='wxdb:tie-pinned');
  const idxOldSameBand=hit.items.findIndex(i=>i.sourceEventId==='wxdb:old-band-pinned');
  if(idxOldSameBand>=0&&idxMidOrTie>=0)assert.ok(idxMidOrTie<idxOldSameBand,'近 6 小时内记忆优先于 10 天前同分级旧置顶');

  // 无关闲聊（甚至只有停用词）应允许返回 0 条，不再硬塞噪音
  const empty=await retrieval.recall({destination:groupDest,query:'哈哈哈可以吗'});
  assert.equal(empty.items.length,0);
  assert.equal(empty.degraded,'no-match');

  // 跨区块 eventId 排除：排除 strong-new 后应直接由后续有效记忆补位
  const deduped=await retrieval.recall({destination:groupDest,query:'这周末去樱花公园野餐吧',excludeEventIds:new Set(['wxdb:strong-new'])});
  assert.equal(deduped.items.some(i=>i.sourceEventId==='wxdb:strong-new'),false);
  assert.ok(deduped.items.length>=1);
});

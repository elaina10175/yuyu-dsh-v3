import test from 'node:test';
import assert from 'node:assert/strict';
import {EmbeddingHub} from '../src/memory/embedding-hub.js';
import {fixture,day,stubHub} from './fixtures/v4/native-memory.mjs';

test('先授权再查向量，寒暄与记忆命令零调用，只读调试无来源泄漏',async t=>{
 let queries=0;
 const f=await fixture(t,{embeddingHub:stubHub(({purpose,texts})=>{
  if(purpose==='query')queries++;
  return {vectors:texts.map(()=>[1,0])};
 })});
 const {retrieval,indexer,policy,store}=f.core,destination=f.destination;
 const debug=query=>retrieval.debugRecall({query,destination});
 for(let i=0;i<25;i++)f.add(i,'另一人的隐私'+i,{chatId:'other'+i,subject:'other'+i});
 f.add(31,'撤回的私聊原文',{occurredAt:Date.now()-500000});
 for(let i=0;i<3;i++)await indexer.tick();
 policy.revokeSource('wxdb:31','fixture');
 assert.equal((await debug('隐私')).counts.vectorCandidates,0);
 assert.equal(queries,0);
 f.add(32,'坐高铁去上海');
 await indexer.tick();
 for(const query of ['你好','嗯嗯','哈哈','早','早安','晚安','在吗','记住：柠檬糖'])await debug(query);
 assert.equal(queries,0);
 const changes=()=>[store.db,store.journal].map(db=>db.prepare('SELECT total_changes() n').get().n);
 const before=changes(),result=await debug('乘动车到魔都');
 assert.equal(result.mode,'hybrid');
 assert.deepEqual(changes(),before);
 assert.equal(result.counts.filteredOutPolicy,25);
 assert.equal(result.counts.authorizedSegments,1);
 assert.equal(result.counts.adopted,1);
 assert.equal(result.counts.vectorCandidates,1);
 assert.match(result.injectedText,/高铁/);
 assert.doesNotMatch(JSON.stringify(result),/另一人|撤回的私聊|other\d|wxdb:/);
 const hit=await retrieval.recall({destination,query:'坐高铁',mention:{id:'wxdb:now',at:Date.now()}});
 assert.deepEqual(retrieval.reference(hit.items[0],destination),['wxdb:32']);
 assert.equal(f.db.prepare("SELECT recalls FROM memory_segments WHERE visible_state='active' AND chat_id='p' AND summary_text LIKE '%高铁%'").get().recalls,1);
});
test('热层与追问旧事、日期、全角专名、BV 精确命中，允许空结果',async t=>{
 const f=await fixture(t);
 const ask=query=>f.core.retrieval.recall({destination:f.destination,query});
 f.add(1,'前年收藏的珊瑚项链',{occurredAt:Date.now()-60*day});
 f.add(2,'冰川摄影 ＢＶ１ａａ４１１ｃ７ｍＤ，代号 NorthStar，拍摄日期2026-06-01');
 assert.equal((await ask('珊瑚项链')).items.length,0);
 assert.match((await ask('还记得珊瑚项链吗')).text,/前年/);
 for(const q of ['BV1aa411c7mD','northstar','2026-06-01'])assert.match((await ask(q)).text,/冰川/);
 assert.equal((await ask('周三剧场音乐会')).items.length,0);
 const review=f.core.reviewNarrative({platform:'wechat',tier:'archived',limit:20});
 assert.equal(review.items.length,1);assert.equal(review.items[0].clarity,'hazy');
});
test('查询超时或断网退回词面，迟到结果无影响；等待中撤回重新过滤',async t=>{
 let action;
 const f=await fixture(t,{embeddingHub:stubHub(({purpose,texts})=>purpose==='query'?action():{vectors:texts.map(()=>[1,0])})});
 f.add(1,'风筝比赛');await f.core.indexer.tick();
 const ask=()=>f.core.retrieval.debugRecall({destination:f.destination,query:'风筝'});
 action=()=>{throw Error('断网');};
 assert.equal((await ask()).mode,'lexical-fallback');
 let finish;
 action=()=>new Promise(resolve=>{finish=resolve;});
 const result=await ask();
 assert.equal(result.mode,'lexical-fallback');assert.match(result.injectedText,/比赛/);
 finish({vectors:[[1,0]]});
 action=()=>{f.core.policy.revokeSource('wxdb:1','fixture');return {vectors:[[1,0]]};};
 assert.doesNotMatch(JSON.stringify(await ask()),/比赛/);
});
test('Top 4、600 字硬限，未采纳条目与本轮自身不复提，不跨空间混算',async t=>{
 const f=await fixture(t,{embeddingHub:stubHub()});
 const at=Date.now();
 for(let i=0;i<7;i++)f.add(i,'山地旅行'+i+'，'+('不能大意的事情。'.repeat(12)),{occurredAt:at-i*300000});
 await f.core.indexer.tick();
 const ask=()=>f.core.retrieval.recall({destination:f.destination,query:'山地旅行',mention:{id:'wxdb:0',at}});
 const result=await ask();
 assert.equal(result.items.length,4);
 assert.ok(result.text.length<=600);
 assert.ok(!result.items.some(i=>i.sourceEventIds.includes('wxdb:0')));
 assert.equal(f.db.prepare('SELECT sum(recalls) n FROM memory_segments').get().n,4);
 f.core.embeddingHub.saveConfig({mode:'local',localModel:'unrelated',localModelSpace:'new@2'});
 assert.equal((await ask()).mode,'lexical-fallback');
 f.fact('extra','山地旅行'+('草稿'.repeat(500)));
 const long=await ask();
 assert.ok(long.text.length<=600);
 assert.ok(long.items.length<=4);
});

test('P1-1/P1-4/P1-5/P1-6/P2-1/P2-2/P2-5 复审修复与过度防御松绑回归',async t=>{
 let queryEmbeds=0;
 const hub=new EmbeddingHub({config:{mode:'local',local:{enabled:true,model:'bge-m3',modelSpace:'bge-m3@2-local-v1'}},
  transport:({purpose,texts})=>{
   if(purpose==='query')queryEmbeds++;
   return {vectors:texts.map(text=>{
    if(text.includes('云端阈值测试'))return [0.70,Math.sqrt(1-0.49)];
    if(text.includes('本地语义测试'))return [0.68,Math.sqrt(1-0.68*0.68)];
    if(text.includes('完全无词面交集'))return [1,0];
    return [-1,0];
   })};
  }});
 const f=await fixture(t,{embeddingHub:hub});
 const {retrieval,indexer,store,dialogue}=f.core,destination=f.destination;
 const at=Date.now();
 // 1. 同会话代码块、Basic 教程、token 消耗、sensitive=1 记忆都能正常词面召回
 f.add('code1','```js\nconst basic = "Basic 教程";\n// token 消耗 300\n```',{occurredAt:at-1000});
 const sensFact=store.bind({accountId:'a',chatType:'private',chatId:'p',senderId:'p'},
  {kind:'admitted-message',eventId:'wxdb:sens1',text:'记住：我偷偷存了生日礼物的想法',sentAt:at-2000})
  .operator('我偷偷存了生日礼物的想法','我偷偷存了生日礼物的想法');
 store.db.prepare('UPDATE facts SET sensitive=1 WHERE id=?').run(sensFact.id);
 assert.equal(store.db.prepare('SELECT sensitive FROM facts WHERE id=?').get(sensFact.id).sensitive,1);
 const rCode=await retrieval.recall({destination,query:'Basic 教程',useVector:false});
 assert.match(rCode.text,/Basic 教程/);
 const rSens=await retrieval.recall({destination,query:'生日礼物',useVector:false});
 assert.match(rSens.text,/生日礼物/);
 // 2. P1-4: AI 不误命中 email/wait/daily；长问句停用词不稀释核心词
 f.add('eng1','Please check email and wait for daily report',{occurredAt:at-400000});
 f.add('coral','上次我们买的珊瑚项链真好看',{occurredAt:at-800000});
 const rAi=await retrieval.recall({destination,query:'AI 绘画',useVector:false});
 assert.doesNotMatch(rAi.text,/email|daily|wait/);
 const rLong=await retrieval.recall({destination,query:'我们今天觉得那个可以问一下之前聊过的珊瑚项链的事情吗',useVector:false});
 assert.match(rLong.text,/珊瑚项链/);
 // 3. P1-5: dialogue.onMention 仅走本地词面复提，不打向量 API
 const beforeEmbeds=queryEmbeds;
 dialogue.onMention?.({eventId:'wxdb:m1',text:'珊瑚项链',occurredAt:at},destination);
 await new Promise(r=>setTimeout(r,20));
 assert.equal(queryEmbeds,beforeEmbeds);
 // 4. Relax #2: 非阿里云自适应阈值 0.65 放行 0.68 语义命中
 f.add('sem1','完全无词面交集的主题',{occurredAt:at-1200000});
 await indexer.tick();
 const rSem=await retrieval.debugRecall({destination,query:'本地语义测试',useVector:true});
 assert.equal(rSem.mode,'hybrid');
 assert.ok(rSem.candidates.some(c=>c.adopted&&c.preview.includes('完全无词面交集')));
 // 5. P1-6: 无权跨会话事实不能通过 fact_relations 制造侧信道
 const groupDest=f.core.identity.wechat({accountId:'a',generation:'g',chatType:'group',chatId:'g@chatroom',senderId:'u1',eventId:'wxdb:gnow'});
 const gFact=store.bind({accountId:'a',chatType:'group',chatId:'g@chatroom',senderId:'u1'},
  {kind:'admitted-message',eventId:'wxdb:gf1',text:'群里喜欢喝美式',sentAt:at-6000}).operator('群里喜欢喝美式','群里喜欢喝美式');
 const pFact=f.fact('pf1','私聊改喝拿铁');
 store.recordFactRelation({fromId:pFact.id,toId:gFact.id,relation:'supersedes',effectiveAt:at-5500});
 const checkAt=Date.now()+1000;
 assert.equal(store.factEffectiveness(gFact.id,checkAt,groupDest).effective,true);
 assert.equal(store.factEffectiveness(gFact.id,checkAt,destination).superseded,true);
 // 6. P2-2: 桌宠主动发言不当成微信视频分享
 f.core.identity.registerCoopanion({accountId:'a',epoch:'g'});
 f.core.narrative.addDialogue({channel:'coopanion',accountId:'a',epoch:'g',chatType:'desktop',chatId:'desktop-private',
  subject:'a',role:'assistant',occurredAt:at-7000,text:'今天风真大呀',eventId:'coopanion:pro1'});
 const deskDest=f.core.identity.coopanion({accountId:'a',epoch:'g'});
 const rDesk=await retrieval.debugRecall({destination:deskDest,query:'上次发的视频呢',useVector:false});
 assert.equal(rDesk.counts.adopted,0);
 // 7. P2-1: disabled 模式下返回 lexical-only 且 degraded=false
 hub.saveConfig({mode:'disabled'});
 const rDisabled=await retrieval.debugRecall({destination,query:'珊瑚项链',useVector:true});
 assert.equal(rDisabled.mode,'lexical-only');
 assert.equal(rDisabled.degraded,false);
 // 8. P2-5: 紧张预算下 superseded/conflicted 条目不截成空壳标签，总字数严格 <=600
 const oldPref=f.fact('op1','历史咖啡偏好：'+('很长的说明内容。'.repeat(40)));
 const newPref=f.fact('np1','现在喝燕麦拿铁');
 store.recordFactRelation({fromId:newPref.id,toId:oldPref.id,relation:'supersedes',effectiveAt:at-100});
 const rBudget=await retrieval.recall({destination,query:'历史咖啡偏好',archive:true,useVector:false});
 assert.ok(rBudget.text.length<=600);
 for(const item of rBudget.items)assert.ok(!/^（[^）]+）…$/.test(item.text));
});

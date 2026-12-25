import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,mkdirSync,writeFileSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createCore} from '../src/core/service.js';
import {openPersonDossier} from '../src/memory/person-dossier.js';
import {collectRecentCrossChannel} from '../src/memory/cross-channel.js';
import {wx} from './fixtures/v4/surfcore-sample.mjs';

const config={memoryBackend:'native',memoryEnabled:true,memoryGroupEnabled:true,accountId:'demo',generation:'gen',
  peers:[{chatId:'owner',chatType:'private',isMaster:true,replying:true}]};
test('原生读写、双端重启、日记手帐、权限过滤、确认分享及撤回',async t=>{
  const root=mkdtempSync(join(tmpdir(),'yuyu-native-'));
  const dataDir=join(root,'yuyu-v3','runtime'),forbidden=[];
  mkdirSync(join(root,'surfcore','yuyu-memory'),{recursive:true});
  writeFileSync(join(root,'surfcore','yuyu-memory','memory.sqlite'),'不准读的伪库');
  const ctx={get:key=>{if(key.startsWith('surfcore'))forbidden.push(key);},
    dshHomePath:(...parts)=>{if(parts.includes('surfcore'))forbidden.push(parts);return join(root,...parts);}};
  const start=()=>createCore(ctx,{dataDir,config});
  let core=await start();
  t.after(async()=>{await core.stop();rmSync(root,{recursive:true,force:true});});
  assert.equal(core.migrationState,'fresh-install');
  assert.equal(core.retrieval.status().source,'yuyu-native');
  assert.equal(core.indexer,undefined);
  const now=Date.now()-10000;
  const owner={...config,chatId:'owner',chatType:'private',senderId:'owner',eventId:wx(1),sentAt:now,kind:'text',text:'周末想去森林看萤火虫'};
  const evidence={kind:'observed-self-message',messageId:wx(2),observedAt:now+1,text:'那就带好防蚊喷雾吧'};
  core.dialogue.recordWechatInput(owner);
  assert.equal(core.dialogue.recordWechatInput(owner),false);
  assert.throws(()=>core.dialogue.recordWechatInput({...owner,text:'完全不同'}),/冲突/);
  core.dialogue.recordWechatReply(owner,evidence);
  const group={...owner,chatId:'room@chatroom',chatType:'group',senderId:'friend',eventId:wx(3),mentionedSelf:true,
    groupAnchorId:wx(40),quotedSourceId:wx(41),text:'周五一起去参观海洋博物馆'};
  assert.ok(core.dialogue.recordWechatInput(group));
  const meta=core.narrative.getBySource({channel:'wechat',accountId:'demo',epoch:'gen',eventId:wx(3)});
  assert.deepEqual([meta.origin_id,meta.quoted_source_id],[wx(40),wx(41)]);
  const desk={accountId:'desk',epoch:'e1',subjectId:'pet-owner'};
  core.identity.registerCoopanion(desk);
  core.dialogue.recordDesktop(core.identity.coopanion(desk),[
    {cursor:1,kind:'user',text:'玻璃瓶里的蓝色风铃',occurredAt:new Date(now+2).toISOString()},
    {cursor:2,kind:'assistant',text:'听起来很清脆呢',replyTo:1,occurredAt:new Date(now+3).toISOString()}]);
  const share={...evidence,messageId:wx(5),text:'冰川航拍视频 BV1aa411c7mD'};
  assert.ok(core.dialogue.recordWechatShare({...owner,origin:'proactive',proactiveKind:'bili-share'},share));
  await core.stop();core=await start();
  assert.equal(core.status().migrationState,'native-ready');
  const dest=core.policy.resolveWechat(owner),room=core.policy.resolveWechat(group),desktop=core.identity.coopanion(desk);
  const recall=async(destination,query)=>(await core.retrieval.recall({destination,query})).text;
  assert.match(await recall(dest,'萤火虫'),/森林/);
  assert.match(await recall(room,'博物馆'),/海洋/);
  assert.match(await recall(desktop,'蓝色风铃'),/风铃/);
  assert.doesNotMatch(await recall(room,'萤火虫'),/森林/);
  assert.match(await recall(dest,'上次发的冰川视频'),/冰川/);
  assert.doesNotMatch(await recall(room,'上次发的冰川视频'),/冰川/);
  assert.equal(core.narrative.confirmedShares(dest).length,1);
  const opts={start:now-1,end:now+20000,book:'private',owner:'person:owner',allowsScope:()=>true};
  assert.equal(core.retrieval.diarySources(opts,'private')[0].input,owner.text);
  const dossier=openPersonDossier({core,withAuthorizedChats:run=>run({config,chats:config.peers})});
  assert.equal(dossier.collectMaterials('owner').totalCount,1);
  core.retrieval.forgetWechatShares(dest,'BV1aa411c7mD');
  core.policy.revokeWechatSource(wx(1));
  core.policy.revokeWechatSource(wx(41));
  core.dialogue.recordDesktop(desktop,[{kind:'withdraw',target:1,cursor:3}]);
  assert.equal(core.narrative.search({query:'风铃'}).length,0);
  assert.equal(core.narrative.search({query:'冰川'}).length,0);
  assert.equal(core.narrative.search({query:'海洋'}).length,0);
  assert.equal(core.retrieval.diarySources(opts,'private').length,0);
  assert.equal(core.store.db.prepare("SELECT count(*) n FROM narrative_entries WHERE visible_state='revoked' AND text=''").get().n,6);
  assert.deepEqual(forbidden,[]);
});
test('冷记录显式找回，人工置顶与取消、按日复提和批量冲突回滚',async t=>{
  const dataDir=mkdtempSync(join(tmpdir(),'yuyu-cold-'));
  const core=await createCore({},{dataDir,config});
  t.after(async()=>{await core.stop();rmSync(dataDir,{recursive:true,force:true});});
  const entry={accountId:'demo',epoch:'gen',channel:'wechat',chatId:'owner',chatType:'private',subject:'owner',
    role:'user',text:'星河峡谷的木桥',eventId:wx(60),occurredAt:Date.now()-30*86400000};
  const {narrative,retrieval}=core;
  narrative.appendBatch([entry]);
  const revision=narrative.revision();
  assert.throws(()=>narrative.appendBatch([{...entry,eventId:wx(61)},{...entry,text:'另一条消息'}]),/冲突/);
  assert.equal(narrative.revision(),revision);
  const destination=core.policy.resolveWechat({...config,chatType:'private',chatId:'owner',senderId:'owner',eventId:wx(62)});
  const query='星河峡谷';
  assert.equal(narrative.daily({query}).length,0);
  const [record]=narrative.search({query,destination});
  assert.equal(record.text,entry.text);
  assert.ok(retrieval.pin(record.id,true));
  assert.equal(narrative.daily({query}).length,1);
  assert.ok(retrieval.pin(record.id,false));
  assert.equal(narrative.daily({query}).length,0);
  const at=Date.now();
  for(const id of [wx(62),wx(63)])await retrieval.recall({query,destination,archive:true,mention:{id,at}});
  const [hot]=narrative.daily({query});
  assert.equal(hot.recalls,1);
  assert.equal(hot.pinned,false);
});

test('旧库和切换检查点阻断原生空库初始化',async t=>{
  const root=mkdtempSync(join(tmpdir(),'yuyu-block-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const dataDir=join(root,'runtime');
  mkdirSync(dataDir);writeFileSync(join(dataDir,'memory.sqlite'),'old');
  for(const state of ['needs-migration','migration-interrupted']){
    const core=await createCore({},{dataDir,config});
    assert.equal(core.migrationState,state);
    assert.equal(core.store,undefined);
    assert.equal(existsSync(join(root,'memory')),false);
    await core.stop();
    mkdirSync(join(root,'migrations','v4'),{recursive:true});
    writeFileSync(join(root,'migrations','v4','pending.json'),'{}');
  }
});

async function nativeFixture(t){
  const root=mkdtempSync(join(tmpdir(),'yuyu-history-'));
  const core=await createCore({},{dataDir:join(root,'runtime'),config});
  t.after(async()=>{await core.stop();rmSync(root,{recursive:true,force:true});});
  return core;
}
test('人物手帐跨全历史计数，群聊与桌宠各 260 对问答，授权、代次、身份和撤回均生效',async t=>{
  const core=await nativeFixture(t);
  const desk={accountId:'desk',epoch:'e1',subjectId:'pet-owner'};
  core.identity.registerCoopanion(desk);
  core.identity.bindOwner({...desk,channel:'coopanion',actorId:'test',reason:'授权桌宠'});
  const group={chatId:'room@chatroom',chatType:'group',groupMode:'regular',replying:true};
  const chats=[...config.peers,group];
  const dossier=openPersonDossier({core,withAuthorizedChats:run=>run({config,chats})});
  const start=Date.parse('2026-01-01T04:00:00Z');
  const rows=[];
  for(const [offset,base] of [
    [0,{channel:'wechat',accountId:'demo',epoch:'gen',...group,subject:'friend'}],
    [1000,{channel:'coopanion',accountId:'desk',epoch:'e1',chatId:'desktop-private',chatType:'desktop',subject:'pet-owner'}]
  ]){
    for(let i=0;i<260;i++){
      const occurredAt=start+Math.floor(i/20)*86400000+i*100;
      const input={...base,eventId:wx(offset+2*i),role:'user',text:'今天去看星空'+i,occurredAt};
      rows.push(input,{...input,eventId:wx(offset+2*i+1),role:'assistant',subject:base.accountId,
        originId:input.eventId,text:'星空真漂亮',occurredAt:occurredAt+1});
    }
  }
  rows.push({...rows[0],eventId:wx(2000),chatId:'other@chatroom'},
    {...rows[520],eventId:wx(2001),epoch:'old'}, {...rows[520],eventId:wx(2002),subject:'friend'},
    {...rows[0],eventId:wx(2003),quotedSourceId:wx(2004)});
  core.narrative.appendBatch(rows);
  core.policy.revokeWechatSource(wx(2004));
  const friend=dossier.collectMaterials('friend'),owner=dossier.collectMaterials('owner');
  assert.deepEqual([friend.totalCount,friend.activeDays,friend.familiarity,friend.publicItems.length],[260,13,'close',40]);
  assert.deepEqual([owner.totalCount,owner.activeDays,owner.familiarity,owner.privateItems.length],[260,13,'owner',30]);
  assert.equal(dossier.collectMaterials('desk').totalCount,0);
});
test('桌宠登记、回合库、传输库或人设缓存单独存在都阻断空库，非法版本名不能绕过',async t=>{
  for(const marker of ['coopanion/registration.json','runtime/core-turns.sqlite','runtime/transport.sqlite','runtime/persona-snapshots']){
    const root=mkdtempSync(join(tmpdir(),'yuyu-old-'));
    try{
      const [dir,file]=marker.split('/');
      mkdirSync(join(root,dir));
      if(file==='persona-snapshots')mkdirSync(join(root,marker));
      else writeFileSync(join(root,marker),'{}');
      for(const name of ['v0','v01','v12345678901'])mkdirSync(join(root,'persona','releases',name),{recursive:true});
      const core=await createCore({},{dataDir:join(root,'runtime'),config});
      try{
        assert.equal(core.migrationState,'needs-migration',marker);
        assert.equal(core.blocked,true);
        for(const name of ['memory/memory.sqlite','memory/work.sqlite','persona/releases/v1'])assert.equal(existsSync(join(root,name)),false);
      }finally{await core.stop();}
    }finally{rmSync(root,{recursive:true,force:true});}
  }
});
test('原生空查询优先最新动态，检索全角文本，跨端候选重新核查引用撤回',async t=>{
  const core=await nativeFixture(t);
  const now=Date.now();
  const base={channel:'wechat',accountId:'demo',epoch:'gen',chatId:'owner',chatType:'private',subject:'owner',role:'user'};
  core.narrative.appendBatch([
    {...base,eventId:wx(10),occurredAt:now-10000,text:'收藏旧书',pinned:1},
    {...base,eventId:wx(11),occurredAt:now-5000,text:'复提旧书'},
    {...base,eventId:wx(12),occurredAt:now,text:'新书编号 ＡＢＣ１２３',quotedSourceId:wx(13)}
  ]);
  core.store.db.prepare('INSERT INTO narrative_retention(id,scope,recalls) SELECT id,scope,99 FROM narrative_entries WHERE event_id=?').run(wx(11));
  for(const method of ['daily','search']){
    assert.equal(core.narrative[method]({query:'',limit:1})[0].narrative.eventId,wx(12));
    assert.equal(core.narrative[method]({query:'abc123'})[0].narrative.eventId,wx(12));
  }
  const cached=core.narrative.search({query:'abc123'});
  const collect=()=>collectRecentCrossChannel({store:core.store,destination:{channel:'coopanion'},
    native:{daily:({accepts})=>cached.filter(accepts)},policy:{
      memorySharingConfig:()=>({ownerRecentBridge:true,ownerRecentHours:24,ownerRecentItems:3}),
      isOwnerUnified:()=>true,authorizeDialogueRead:()=>true,sourceIsRevoked:id=>core.policy.sourceIsRevoked(id)
    }});
  assert.equal(collect().items.length,1);
  core.policy.revokeWechatSource(wx(13));
  assert.equal(collect().items.length,0);
});
test('多行微信消息按统一换行符核对原文及精确引文并保存 episode',async t=>{
  const core=await nativeFixture(t);
  const origin={...config,chatId:'owner',chatType:'private',senderId:'owner',eventId:wx(20),sentAt:Date.now(),
    kind:'text',text:'这周日约好去看展\r\n记得带上相机\r还有雨伞'};
  core.dialogue.recordWechatReply(origin,{kind:'observed-self-message',messageId:wx(21),observedAt:origin.sentAt+1,
    text:'好呀，我们周日见'},{pairPrivate:true});
  const row=core.store.db.prepare("SELECT quote,text FROM facts WHERE type='episode' AND event_id=?").get(origin.eventId);
  assert.equal(row.quote,'这周日约好去看展\n记得带上相机\n还有雨伞');
  assert.match(row.text,/我们周日见/);
});

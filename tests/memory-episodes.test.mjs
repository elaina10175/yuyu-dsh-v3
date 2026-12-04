import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {MemoryStore} from '../src/memory/store.js';
import {MemoryEpisodes} from '../src/memory/episodes.js';

const ACCOUNT='fixture-account';
const CHAT='friend';
const MINUTE=60*1000;

function root(t){return mkdtempSync(path.join(tmpdir(),'yuyu-episode-'));}
function cleanup(t,dir,close){t.after(()=>close?.());t.after(()=>rmSync(dir,{recursive:true,force:true}));}

function confirmed(commandId,eventId,user,assistant,at,{evidence=true}={}){
  return{
    command_id:commandId,
    event_id:eventId,
    chat_id:CHAT,
    assistant,
    result:JSON.stringify(evidence?{status:'confirmed',evidence:{kind:'observed-self-message',messageId:'out:'+commandId,observedAt:at}}:{status:'confirmed'}),
    inbound:JSON.stringify({accountId:ACCOUNT,generation:'gen-1',chatType:'private',chatId:CHAT,senderId:CHAT,eventId,kind:'text',text:user,sentAt:at}),
  };
}

function makeStore(t){
  const dir=root(t),store=new MemoryStore(path.join(dir,'memory.sqlite'),path.join(dir,'revocations.sqlite'),{now:()=>now});
  cleanup(t,dir,()=>store.close());
  return store;
}

let now=1_000_000;
test('已确认私聊空闲后合成 episode，不升级成永久 fact',t=>{
  now=1_000_000;
  const store=makeStore(t),rows=[];
  const episodes=new MemoryEpisodes({store,peers:[{chatType:'private',chatId:CHAT}],accountId:ACCOUNT,generation:'gen-1',now:()=>now,readConfirmed:()=>rows});
  const read=()=>store.bind({accountId:ACCOUNT,chatType:'private',chatId:CHAT,senderId:CHAT},{kind:'admitted-message',eventId:'probe',text:'probe',sentAt:1}).recent();
  rows.push(confirmed('cmd-1','evt-1','今天去湖边散步了，风有点凉','散步好啊，别又穿太少',now));
  rows.push(confirmed('cmd-2','evt-2','下次带你一起','行，我可记着了',now+1000));
  episodes.tick();
  assert.equal(store.episodeStats().pending,2);
  assert.equal(read().length,0);
  now+=11*MINUTE;
  episodes.tick();
  const items=store.adminSearch('共同经历');
  assert.equal(items.length,1);
  assert.equal(items[0].type,'episode');
  assert.match(items[0].text,/【共同经历】/);
  assert.match(items[0].text,/对方：今天去湖边散步了/);
  assert.match(items[0].text,/羽羽：散步好啊/);
  assert.equal(store.db.prepare("SELECT count(*) n FROM facts WHERE type='fact'").get().n,0);
});

test('纯表情、问候、记忆命令和重复问候不进入自动经历',t=>{
  now=2_000_000;
  const store=makeStore(t),rows=[];
  const episodes=new MemoryEpisodes({store,peers:[{chatType:'private',chatId:CHAT}],accountId:ACCOUNT,generation:'gen-1',now:()=>now,readConfirmed:()=>rows});
  rows.push(confirmed('cmd-a','evt-a','😂😂😂','笑什么',now));
  rows.push(confirmed('cmd-b','evt-b','在吗','在',now+1));
  rows.push(confirmed('cmd-c','evt-c','记住：主人的猫叫团子','好，记住了',now+2));
  rows.push(confirmed('cmd-d','evt-d','在吗','在呢',now+3));
  episodes.tick();
  assert.equal(store.episodeStats().pending??0,0);
  assert.equal(episodes.status().filtered>=3,true);
});

test('攒够最大轮次时不必等空闲也会合并',t=>{
  now=3_000_000;
  const store=makeStore(t),rows=[];
  const episodes=new MemoryEpisodes({store,peers:[{chatType:'private',chatId:CHAT}],accountId:ACCOUNT,generation:'gen-1',now:()=>now,config:{maxTurns:2},readConfirmed:()=>rows});
  rows.push(confirmed('cmd-x','evt-x','周末去不去看展','去，几点',now));
  rows.push(confirmed('cmd-y','evt-y','下午两点','行',now+1));
  episodes.tick();
  assert.equal(store.episodeStats().flushed,2);
  assert.equal(episodes.status().flushed,2);
  assert.equal(store.adminSearch('周末去不去看展').length,1);
  assert.equal(store.bind({accountId:ACCOUNT,chatType:'private',chatId:CHAT,senderId:CHAT},{kind:'admitted-message',eventId:'probe',text:'probe',sentAt:1}).recent().length,0);
});

test('没有本人发送证据的轮次不会入队，群聊也不会入队',t=>{
  now=4_000_000;
  const store=makeStore(t),rows=[];
  const episodes=new MemoryEpisodes({store,peers:[{chatType:'private',chatId:CHAT}],accountId:ACCOUNT,generation:'gen-1',now:()=>now,readConfirmed:()=>rows});
  rows.push(confirmed('cmd-n','evt-n','没有证据的话','不应入队',now,{evidence:false}));
  rows.push(confirmed('cmd-g','evt-g','群里的闲聊','群回复',now+1));
  const group=JSON.parse(rows[1].inbound);group.chatType='group';rows[1].inbound=JSON.stringify(group);
  episodes.tick();
  assert.equal(store.episodeStats().pending??0,0);
});

test('脚手架标签和代理流错误不进入自动经历；旧暂存行合成时也会清洗',t=>{
  now=5_000_000;
  const store=makeStore(t),rows=[];
  const episodes=new MemoryEpisodes({store,peers:[{chatType:'private',chatId:CHAT}],accountId:ACCOUNT,generation:'gen-1',now:()=>now,readConfirmed:()=>rows});
  rows.push(confirmed('cmd-tag','evt-tag','你remake吧','<system_warning>',now));
  rows.push(confirmed('cmd-err','evt-err','还在吗','❌ [ACP] stream error: boom',now+1));
  episodes.tick();
  assert.equal(store.episodeStats().pending??0,0,'纯噪声轮次不暂存');
  // 直接塞一条历史遗留的脏暂存行：合成 episode 时必须清洗，不能把标签教给下一轮。
  store.stageEpisode({commandId:'cmd-old',eventId:'evt-old',accountId:ACCOUNT,chatId:CHAT,chatType:'private',subjectId:CHAT,userText:'重开吧',assistantText:'<p>重开你个头，我这不是好好在回你消息</tokens>',assistantMessageId:'out:old',occurredAt:now,confirmedAt:now});
  const flushed=episodes.flushChat(CHAT);
  assert.ok(flushed);
  assert.match(flushed.text,/羽羽：重开你个头/);
  assert.doesNotMatch(flushed.text,/<p>|<tokens>|system_warning/u);
});

test('沉默旁白不进入共同经历，正常发言照常合成',t=>{
  now=6_000_000;
  const store=makeStore(t),rows=[];
  const episodes=new MemoryEpisodes({store,peers:[{chatType:'private',chatId:CHAT}],accountId:ACCOUNT,generation:'gen-1',now:()=>now,readConfirmed:()=>rows});
  assert.equal(episodes.enabled,true);
  // 历史遗留行：assistant 是模型把「不该接」写成正文的旁白。
  store.stageEpisode({commandId:'cmd-quiet',eventId:'evt-quiet',accountId:ACCOUNT,chatId:CHAT,chatType:'private',subjectId:CHAT,userText:'群里在聊别的',assistantText:'没人@我，继续潜水。',assistantMessageId:'out:quiet',occurredAt:now,confirmedAt:now});
  store.stageEpisode({commandId:'cmd-real',eventId:'evt-real',accountId:ACCOUNT,chatId:CHAT,chatType:'private',subjectId:CHAT,userText:'今天吃什么',assistantText:'吃面吧，省事',assistantMessageId:'out:real',occurredAt:now+1,confirmedAt:now+1});
  const flushed=episodes.flushChat(CHAT);
  assert.ok(flushed);
  assert.match(flushed.text,/羽羽：吃面吧/);
  assert.doesNotMatch(flushed.text,/潜水/u);
});

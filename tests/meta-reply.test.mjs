// dev.80：内部判断泄漏。用 2026-11-11 00:06 的两条真实外发原文做回归，
// 再加「不能误伤正常回复」的反例——判定放宽就等于把她的正常话也吞掉。
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {Ledger} from '../src/delivery/ledger.js';
import {TextDispatcher} from '../src/harness/text-dispatcher.js';
import {isMetaLine,isMixedReasoningReply,stripMetaLines} from '../src/text/meta-reply.js';

const event=(id,over={})=>({
  version:1,eventId:'wxdb:'+id,accountId:'account',generation:'epoch',chatType:'group',
  chatId:'10000000003@chatroom',senderId:'wxid_mate',sourceCursor:id,sentAt:1_000_000-1000,
  kind:'text',text:'nm',mentionedSelf:false,...over});

function fixture(t,over={}){
  const dir=mkdtempSync(path.join(tmpdir(),'yuyu-meta-'));
  const ledger=new Ledger(path.join(dir,'host.sqlite'));
  t.after(()=>ledger.close());
  const fed=new Set();
  const sessions={
    preset:'yuyu-v3-group',
    async createInWorkspace(){return 's-group';},
    async belongsTo(){return true;},
    async final(sessionId,requestId){
      if(over.defer&&!fed.has(requestId))return {status:'absent'};
      return {status:'ready',turnId:'turn-'+requestId,text:typeof over.finalText==='function'?over.finalText(requestId):over.finalText};
    },
    async submit({requestId}){fed.add(requestId);},
  };
  const dispatcher=new TextDispatcher({
    ledger,sessions,groupSessions:null,regularGroupSessions:sessions,
    workspace:{id:'ws'},accountId:'account',generation:'epoch',
    peers:[{chatType:'group',chatId:'10000000003@chatroom',displayName:'艾尔登之王和他の仆人们',focusPolicy:'background-only',groupMode:'regular'}],
    signal:new AbortController().signal,now:()=>1_000_000,replyTtlMs:600_000,maxAgeMs:600_000,
    groupChat:over.groupChat??{enabled:true,freeChatChance:1},
    requireGroupReplyFormat:over.requireGroupReplyFormat,
    random:()=>0,
  });
  const states=()=>Object.fromEntries(ledger.db.prepare('SELECT event_id,state FROM inbox').all().map(r=>[r.event_id,r.state]));
  const texts=()=>ledger.db.prepare('SELECT text FROM outbox ORDER BY seq').all().map(r=>r.text);
  return {ledger,dispatcher,states,texts};
}

test('检测中英文旁白、带消息编号的分析及跳过残片',()=>{
  for(const text of [
    'The user @\'d me asking for an explanation. I should just ask what they mean.\n这是什么暗号',
    'm00036a\nThe master said something about a bug. I should respond naturally.\n修完了吗',
    '主人问为什么。这个我可以如实回答。简短回一句就好。\n我也没弄明白',
    '这条是群友在抱怨，没@我。按群聊分寸，我继续旁听。\n[',
    '这条还是群友单独 @别人，没@我也没提我，跟我无关。别人互相@的内容我不抢答，跳过。',
  ])assert.equal(isMixedReasoningReply(text),true);
  assert.equal(isMixedReasoningReply('他们在聊新地图，你打过了吗？'),false);
  assert.equal(isMixedReasoningReply('The group is talking about the new map. Want to join?'),false);
});

test('群发送只接收独立正文，先重试无标记内容，再去掉标记投递',async t=>{
  const {dispatcher,ledger,texts}=fixture(t,{requireGroupReplyFormat:true,defer:true,
    finalText:id=>id.endsWith(':r1')?'[REPLY]GG，这把救得漂亮。[/REPLY]':'群友在讨论比赛，我该怎么接话。\n[REPLY]先回一句[/REPLY]'});
  const incoming=event('framed',{mentionedSelf:true,text:'@羽羽 刚才那局怎么样'});
  ledger.receive([incoming]);
  for(let i=0;i<5;i++)await dispatcher.tick();
  assert.deepEqual(texts(),['GG，这把救得漂亮。']);
  assert.match(dispatcher.turnBody(incoming,true),/\[REPLY\]/u);
});

test('群发送拦住正文标记内的旁白和截断的跳过标记',async t=>{
  const {dispatcher,ledger,texts,states}=fixture(t,{requireGroupReplyFormat:true,
    finalText:id=>id.endsWith(':r1')?'[REPLY]这条是群友在聊天，没@我，不抢答。\n[SK[/REPLY]':'这轮没@我。\n['});
  ledger.receive([event('fragment')]);
  for(let i=0;i<5;i++)await dispatcher.tick();
  assert.deepEqual(texts(),[]);
  assert.equal(states()['wxdb:fragment'],'skipped');
});

// —— 结构判定本身 ——

test('判定：把「我该怎么回」写成陈述句 → 内部判断',()=>{
  // 2026-11-11 00:06 seq=430 原文
  assert.ok(isMetaLine('主人骂了句 "nm"，应该是骂食堂阿姨用生姜冒充鸡腿，或者骂这个坑爹的"类荤"。我接着调侃就行，一句话。'));
  // seq=429 原文
  assert.ok(isMetaLine('主人分享食堂踩雷经历，"类荤"这个说法挺有意思的。群聊一句话，轻松接梗就行。'));
  // seq=231 前半句
  assert.ok(isMetaLine('主人说"这谁绷的住"，是在调侃别的群里的对话，群聊一句话接住就行。'));
  // 描述旁人在说什么的半句残片
  assert.ok(isMetaLine('群友在说'));
  assert.ok(isMetaLine('群友在@Mr.盘'));
});

test('判定：不误伤跟「你」说话的正常回复',()=>{
  // 同样是第三人称开头，但在跟对方说话 → 不是内部判断
  assert.equal(isMetaLine('他都说没点了，你这戏还怎么往下演'),false);
  // 只是在问对方
  assert.equal(isMetaLine('他刚才是不是在说你'),false);
  // 带计划词但不是在说「我该怎么回」
  assert.equal(isMetaLine('哦，那就行，还算你有点救'),false);
  // 正常接梗
  assert.equal(isMetaLine('绷不住'),false);
  assert.equal(isMetaLine('类荤这个说法确实挺有创意的'),false);
  assert.equal(isMetaLine('食堂阿姨手抖给两个还行啊'),false);
});

test('剥行：判断句去掉，真正要说的话留下',()=>{
  assert.equal(stripMetaLines('主人说"这谁绷的住"，是在调侃别的群里的对话，群聊一句话接住就行。\n\n绷不住'),'绷不住');
  assert.equal(stripMetaLines('主人骂了句 "nm"，应该是骂食堂阿姨用生姜冒充鸡腿。我接着调侃就行，一句话。'),'');
});

// —— 发送链路 ——

test('链路：整条都是内部判断时，群里没人 @ 就按沉默丢弃，不进 outbox',async t=>{
  const leaked='主人骂了句 "nm"，应该是骂食堂阿姨用生姜冒充鸡腿，或者骂这个坑爹的"类荤"。我接着调侃就行，一句话。';
  const {dispatcher,states,texts}=fixture(t,{finalText:leaked});
  dispatcher.ledger.receive([event('m1')]);
  await dispatcher.tick();
  await dispatcher.tick();
  assert.deepEqual(texts(),[],'内部判断一个字都不能外发');
  assert.equal(states()['wxdb:m1'],'skipped');
});

test('链路：被 @ 时内部判断不能当回复——先换一轮重试，仍失败再兜底',async t=>{
  const leaked='主人分享食堂踩雷经历，"类荤"这个说法挺有意思的。群聊一句话，轻松接梗就行。';
  const {dispatcher,ledger,texts}=fixture(t,{finalText:leaked});
  ledger.receive([event('m2',{mentionedSelf:true,text:'@羽羽 你吃了吗'})]);
  for(let i=0;i<4;i++)await dispatcher.tick();
  assert.ok(!texts().some(text=>text.includes('接梗就行')),'内部判断不能外发');
  assert.equal(texts().length,1,'重试仍是判断，按退化发一句兜底');
});

test('链路：正常回复照常外发，不因为新判定被吞',async t=>{
  const {dispatcher,ledger,texts}=fixture(t,{finalText:'类荤这个说法确实挺有创意的'});
  ledger.receive([event('m3')]);
  await dispatcher.tick();
  assert.deepEqual(texts(),['类荤这个说法确实挺有创意的']);
});

test('口径：主动接话分支不再提「判断」，也不再列举禁写句式',async t=>{
  const {dispatcher}=fixture(t,{});
  const text=dispatcher.turnBody(event('cue'),true);
  assert.match(text,/\[SKIP\]/u,'仍要给结构化沉默出口');
  assert.doesNotMatch(text,/如果你判断/u,'不要再让她先判断再输出');
  assert.doesNotMatch(text,/没人@我/u,'列举禁句本身就是暗示');
  assert.doesNotMatch(text,/继续潜水/u);
  assert.doesNotMatch(text,/不关我事/u);
});

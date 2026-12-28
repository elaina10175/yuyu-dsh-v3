import test from 'node:test';
import assert from 'node:assert/strict';
import { selectFinalReply } from '../src/harness/final-reply.js';

const lastChunk=(stream,type)=>stream.filter(c=>c.type===type).at(-1);
function transcript({finish='stop',end='completed',extraSource,open=false,text='角色最终回复',reasoning='不能发送的推理'}={}){
  const events=[{seq:0,type:'turn/start',data:{turn:1}},{seq:1,type:'user/message',data:{source:{kind:'user',rpcId:'trusted'}}}];
  if(extraSource)events.push({seq:2,type:'user/message',data:{source:extraSource}});
  events.push({seq:3,type:'assistant/message',data:{turn:1,step:1,message:{content:[{type:'text',text:'中间说明'},{type:'tool-call'}]},stream:[{type:'finish',reason:{kind:'tool-calls'}}]}},
    {seq:4,type:'assistant/message',data:{turn:1,step:2,message:{content:[{type:'reasoning',text:reasoning},{type:'text',text}]},stream:[{type:'finish',reason:{kind:finish}}]}});
  if(!open)events.push({seq:5,type:'turn/end',data:{turn:1,reason:{kind:end}}});
  return events;
}
test('只取最终文本，不带推理、中间消息或工具调用',()=>{
 assert.equal(selectFinalReply(transcript(),'trusted',lastChunk).text,'角色最终回复');
});
test('失败、取消、截断和未完成的轮次不形成出站候选',()=>{
 for(const end of ['error','aborted','interrupted'])assert.equal(selectFinalReply(transcript({end}),'trusted',lastChunk).status,'rejected');
 assert.equal(selectFinalReply(transcript({finish:'max-tokens'}),'trusted',lastChunk).status,'rejected');
 assert.equal(selectFinalReply(transcript({open:true}),'trusted',lastChunk).status,'pending');
});
test('同轮 UI 输入或后台 followup 混入时拒绝自动交付，运行上下文可保留',()=>{
 for(const extraSource of [{kind:'user',rpcId:'unbound-ui'},{kind:'plugin:meow-memory'}]){
  assert.equal(selectFinalReply(transcript({extraSource}),'trusted',lastChunk).reason,'mixed-input-sources');
 }
 assert.equal(selectFinalReply(transcript({extraSource:{kind:'cua-inputs-released'}}),'trusted',lastChunk).status,'ready');
 assert.equal(selectFinalReply(transcript({extraSource:{kind:'runtime-context'}}),'trusted',lastChunk).status,'ready');
 assert.equal(selectFinalReply(transcript({extraSource:{kind:'repeat-tool-reminder'}}),'trusted',lastChunk).status,'ready');
 assert.equal(selectFinalReply(transcript(),'unbound-ui',lastChunk).status,'absent');
});
test('模型切换通知不是额外用户输入，不阻断投递',()=>{
 assert.equal(selectFinalReply(transcript({extraSource:{kind:'model-selection'}}),'trusted',lastChunk).status,'ready');
});
test('同一 requestId 已出现多个轮次时拒绝猜测要发送哪一份',()=>{
 const second=transcript().map(e=>({...e,seq:e.seq+6,data:{...e.data,...e.data.turn?{turn:2}:{}}}));
 assert.equal(selectFinalReply([...transcript(),...second],'trusted',lastChunk).reason,'request-in-multiple-turns');
});
test('代理流错误单独标记，不能被 sanitize 吞成 scaffold-only',()=>{
 const marker=selectFinalReply(transcript({text:'\n❌ [ACP] stream error: the turn degenerated again after the continuation nudge'}),'trusted',lastChunk);
 assert.equal(marker.status,'rejected');
 assert.equal(marker.reason,'proxy-stream-error');
});

test('模型用量耗尽与用户取消分开记录',()=>{
 const events=transcript({end:'error'});
 events.at(-1).data.reason.error={code:'QUOTA',message:'provider quota exceeded'};
 assert.equal(selectFinalReply(events,'trusted',lastChunk).reason,'model-quota-exceeded');
 assert.equal(selectFinalReply(transcript({end:'aborted'}),'trusted',lastChunk).reason,'turn-not-completed');
});

test('工具循环后的半句推理残片不能当回复发出去',()=>{
 // 示例回归：同轮反复调 growth_observe 后被重复工具提醒，
 // 模型退化，只剩推理句的一截，被当成正文。
 const fragment=selectFinalReply(transcript({extraSource:{kind:'repeat-tool-reminder'},reasoning:'群聊里群友在@某群友，说“the many”，没人@我，不接话',text:'群友在@某群友'}),'trusted',lastChunk);
 assert.equal(fragment.status,'rejected');
 assert.equal(fragment.reason,'degenerate-fragment');
 const normal=selectFinalReply(transcript({extraSource:{kind:'repeat-tool-reminder'},reasoning:'群聊里群友在@某群友',text:'我在呢'}),'trusted',lastChunk);
 assert.equal(normal.status,'ready');
});

test('最终正文里的推理/脚手架标签会被清洗，纯标签按 scaffold-only 拒绝',()=>{
 const cleaned=selectFinalReply(transcript({text:'<p>重开你个头，我这不是好好在回你消息</tokens>'}),'trusted',lastChunk);
 assert.equal(cleaned.status,'ready');
 assert.equal(cleaned.text,'重开你个头，我这不是好好在回你消息');
 assert.equal(cleaned.sanitized,true);
 const warning=selectFinalReply(transcript({text:'<system_warning>群友在聊游戏，不关我的事，继续潜水。'}),'trusted',lastChunk);
 assert.equal(warning.status,'rejected');
 assert.equal(warning.reason,'scaffold-only');
 const mixed=selectFinalReply(transcript({text:'正常一句<system_warning>内部提示</system_warning>再一句'}),'trusted',lastChunk);
 assert.equal(mixed.status,'ready');
 assert.equal(mixed.text,'正常一句再一句');
});

test('连续工具调用后的单字残片，不用等重复工具提醒也要拦',()=>{
 // 2026-11-10 08:16 群里实发「近」：这轮只调了两三次工具，宿主还没插 repeat-tool-reminder，
 // 模型最后只吐一个字的推理残片，旧 guard 看不见，就直接发出去了。
 const events=[
  {seq:0,type:'turn/start',data:{turn:1}},
  {seq:1,type:'user/message',data:{source:{kind:'user',rpcId:'trusted'}}},
  {seq:2,type:'assistant/message',data:{turn:1,step:1,message:{content:[{type:'tool-call'}]},stream:[{type:'finish',reason:{kind:'tool-calls'}}]}},
  {seq:3,type:'assistant/message',data:{turn:1,step:2,message:{content:[{type:'tool-call'}]},stream:[{type:'finish',reason:{kind:'tool-calls'}}]}},
  {seq:4,type:'assistant/message',data:{turn:1,step:3,message:{content:[{type:'reasoning',text:'群里没人@我，继续潜水看看'},{type:'text',text:'近'}]},stream:[{type:'finish',reason:{kind:'stop'}}]}},
  {seq:5,type:'turn/end',data:{turn:1,reason:{kind:'completed'}}}
 ];
 const out=selectFinalReply(events,'trusted',lastChunk);
 assert.equal(out.status,'rejected');
 assert.equal(out.reason,'degenerate-fragment');
});

test('推理句被整段当成正文时按思考泄漏拒绝',()=>{
 const reasoning='有人@我问"你有心吗"，群聊一句话回复就行';
 const out=selectFinalReply(transcript({reasoning,text:'有人@我问"你有心吗"，群聊一句话回复就行'}),'trusted',lastChunk);
 assert.equal(out.status,'rejected');
 assert.equal(out.reason,'thinking-leak');
});

test('单个正文块内混排英文分析和最终回话时，整轮拒绝外发',()=>{
  for(const text of [
    'The group chat is talking about gaming. This seems like casual banter. I can riff on it lightly.这是游戏语境。我可以接一句调侃。\n看你这把打得挺稳',
    'The group is discussing a match. I can riff on this — maybe make a light joke这把我看你是稳了',
  ]){
    const events=transcript({text});
    events.find(e=>e.seq===4).data.message.content=[{type:'text',text}];
    assert.deepEqual(selectFinalReply(events,'trusted',lastChunk),{status:'rejected',reason:'thinking-leak'});
  }
  for(const text of ['GG, that was a good save.','The group is talking about the match. Want to join?','I can reply later, 我先去吃饭。']){
    assert.equal(selectFinalReply(transcript({text}),'trusted',lastChunk).text,text);
  }
});

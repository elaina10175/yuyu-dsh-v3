// 只从绑定 requestId 的已完成原生轮次提取最终 assistant 消息。
// lastChunk 由本机公开的 dsh-llm.lastAssistantStreamChunk 提供。
// 独立安装包不重复安装宿主模块；默认仅按 rc.2 的公开紧凑流格式读取原始 finish。
import {isProxyToolNudge,PROXY_STREAM_ERROR,sanitizeReplyText} from '../text/reply-text.js';
import {isMetaLine,isMixedReasoningReply} from '../text/meta-reply.js';
export const lastRawChunk=(stream,type)=>stream.findLast(r=>r.type==='chunk'&&r.chunk?.type===type)?.chunk;
export function selectBoundTurn(events,requestId,{active=false}={}) {
  if(typeof requestId!=='string'||!requestId)throw new TypeError('需要可信 requestId');
  const turns=[];let current;
  for(const event of events){
    if(event.type==='turn/start'){
      current={id:event.data.turn,events:[],matched:false};turns.push(current);
    }
    if(current)current.events.push(event);
    if(current&&event.type==='user/message'&&event.data.source?.kind==='user'&&event.data.source.rpcId===requestId)current.matched=true;
    if(current&&event.type==='turn/end'&&event.data.turn===current.id){current.end=event;current=undefined;}
  }
  const matched=turns.filter(t=>t.matched);
  if(!matched.length)return{status:'absent'};
  if(matched.length!==1)return{status:'rejected',reason:'request-in-multiple-turns'};
  const turn=matched[0];
  if(active&&turn!==current)return{status:'absent'};
  if(!active){
    if(!turn.end)return{status:'pending'};
    const end=turn.end.data.reason;
    if(end?.kind==='error'&&end.error?.code==='QUOTA')return{status:'rejected',reason:'model-quota-exceeded'};
    if(end?.kind!=='completed')return{status:'rejected',reason:'turn-not-completed'};
  }
  const inputs=turn.events.filter(e=>e.type==='user/message');
  // 宿主自己的模型切换通知也是 user/message，但它不是「另一条用户输入」。
  // 只允许运行上下文与会话通知；真正的其他用户/插件输入仍然拒绝自动投递。
  const benignSources=new Set(['runtime-context','model-selection','repeat-tool-reminder','ptc-mode','cua-activity','cua-held-inputs','cua-inputs-released']);
  if(inputs.some(e=>!benignSources.has(e.data.source?.kind)&&!(e.data.source?.kind==='user'&&e.data.source.rpcId===requestId)))return{status:'rejected',reason:'mixed-input-sources'};
  return{status:'ready',turnId:String(turn.id),turn,inputs};
}

export function selectFinalReply(events,requestId,lastChunk) {
  const bound=selectBoundTurn(events,requestId);
  if(bound.status!=='ready')return bound;
  const {turn,inputs}=bound;
  const assistant=turn.events.filter(e=>e.type==='assistant/message'&&e.data.turn===turn.id).at(-1);
  if(!assistant)return{status:'rejected',reason:'no-final-assistant'};
  const finish=lastChunk(assistant.data.stream,'finish');
  if(finish?.reason?.kind!=='stop')return{status:'rejected',reason:'assistant-not-final'};
  const content=assistant.data.message.content;
  if(content.some(b=>!['text','reasoning'].includes(b.type)))return{status:'rejected',reason:'non-text-final'};
  const raw=content.filter(b=>b.type==='text').map(b=>b.text).join('\n').trim();
  if(!raw)return{status:'rejected',reason:'empty-final'};
  // 代理在整轮退化时会把流错误当正文注入（billion-context emitStreamError）。
  // 必须在 sanitize 之前认出来：sanitize 会把它当噪声删掉，否则这里会误报 scaffold-only，
  // 调度器也就没有机会重试或兜底。
  if(PROXY_STREAM_ERROR.test(raw))return{status:'rejected',reason:'proxy-stream-error'};
  if(isProxyToolNudge(raw))return{status:'rejected',reason:'proxy-tool-nudge'};
  // 推理/脚手架标签绝不能原样投递；清洗后为空说明这一轮只有模型噪声。
  const text=sanitizeReplyText(raw);
  if(!text)return{status:'rejected',reason:'scaffold-only'};
  if(isMixedReasoningReply(text))return{status:'rejected',reason:'thinking-leak'};
  // 工具调用陷入循环（repeat-tool-reminder）时，模型最后会把半句思考残片当正文：
  // 例如只剩「群」「大群」「群友在@某群友」。这类残片通常是同轮推理的子串，
  // 不能当回复发出去，交给调度器重试或兜底。
  const reasoning=content.filter(b=>b.type==='reasoning').map(b=>b.text??'').join('\n');
  const looped=inputs.some(e=>e.data.source?.kind==='repeat-tool-reminder');
  const steps=turn.events.filter(e=>e.type==='assistant/message'&&e.data.turn===turn.id);
  const toolSteps=steps.filter(m=>m.data.message.content.some(b=>b.type==='tool-call')).length;
  // 工具循环后模型只吐一两个字的残片（「群」「近」），没有标点也不是完整句子；
  // 放行 3-8 字的正常微信短答（如「记好了」「没问题」「明天晴 22度」）。
  const tiny=text.length<=2&&!/[，。！？,.!?~～…]/u.test(text);
  if(toolSteps>=2&&tiny)return{status:'rejected',reason:'degenerate-fragment'};
  if(looped&&text.length<=12&&reasoning.includes(text))return{status:'rejected',reason:'degenerate-fragment'};
  // 更糟的一种：把推理分析/计划句原样当成正文；放行模型在思考区预演的正常自然回复草稿。
  const leaked=reasoning.split(/[。！？!?\n]/u).map(s=>s.trim()).filter(s=>s.length>=10);
  if(leaked.some(s=>text.includes(s)&&(isMetaLine(s)||/(?:@我|群聊|回复.{0,8}就行|一句回复|接一句|回一句|调侃|我应该|分析|判断|用户问|有人问|主人说|这轮|不用回)/u.test(s))))return{status:'rejected',reason:'thinking-leak'};
  return{status:'ready',requestId,turnId:String(turn.id),assistantSeq:assistant.seq,text,sanitized:text!==raw};
}

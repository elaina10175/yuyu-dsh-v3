// 沉默旁白判定：模型判断「这条不该接」时必须有一个合法出口，否则它会把判断写成可见正文
// （例如「没人@我，继续潜水」），宿主照发后还可能被群友复读、再次唤醒。
// 抽成独立模块，供群回合发送前过滤和 episode 合成时过滤共用。
// 接受 Markdown 包裹、截断的标记，以及把标记写成「最终答复」的输出。
const SILENT_TOKEN=/[\[［][ \t]*(?:SKIP|SILENT)(?![a-z0-9_])[ \t]*[\]］]?/giu;
const SILENT_MARKER=new RegExp(SILENT_TOKEN.source,'iu');
export function hasSilenceMarker(text){
  return SILENT_MARKER.test(String(text??''));
}
const SILENT_SUFFIX=new RegExp(SILENT_TOKEN.source+'[\\s`*_。.!！?？,，、~～…]*$','iu');
// 旁白形态：短句 + 有「没人@我 / 不关我事 / 他们在聊 / 不是叫我」这类判断 + 以沉默动作收尾。
// 只用于群聊非 @ 回合，且限制长度，避免把正常回复一起吞掉。
const NARRATION_MARK=/(?:没人|没有人|没谁|没人儿)(?:@|艾特|叫|点名|提|找)(?:我|羽羽)?|不关(?:我(?:的)?事)|与我无关|和我无关|跟我没关系|不是(?:叫|说|问|喊|找)(?:我|羽羽)|叫的?不是(?:我|羽羽)|(?:喊|叫|点|找|提)(?:的)?(?:是)?别人|(?:群友|群里|他们|她们|大伙|大家|这群人|对方)[^。！？!?\n]{0,12}(?:在聊|在说|在讨论|在扯|在讲)/u;
const SILENCE_END=/(?:继续|就|先|还是)?(?:潜水|不接了?|不回了?|旁听|不插话|围观|安静(?:看着)?|看着就行|不说话了?)(?:了|啦|咯)?\s*[。.!！]?\s*$/u;
const SILENCE_WAIT=/(?:等|让|叫)(?:主人|别人|他们|对方)[^。！？!?\n]{0,12}(?:回|处理|应)\s*[。.!！]?\s*$/u;
export function isSilenceToken(text){
  const value=String(text??'').trim();
  if(!value)return false;
  const rest=value.replace(SILENT_TOKEN,'');
  return rest!==value&&rest.replace(/[\s`*_。.!！?？,，、~～…]+/gu,'')==='';
}
export function hasSilenceSuffix(text){
  return SILENT_SUFFIX.test(String(text??''));
}
export function isSilentReply(text,{allowNarration=true}={}){
  const value=String(text??'').replace(/\s+/g,' ').trim();
  if(!value)return false;
  if(hasSilenceMarker(value))return true;
  if(!allowNarration)return false;
  if(value.length>72)return false;
  if(!SILENCE_END.test(value)&&!SILENCE_WAIT.test(value))return false;
  return NARRATION_MARK.test(value);
}

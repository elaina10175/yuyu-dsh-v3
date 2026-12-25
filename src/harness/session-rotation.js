// 会话轮转：一个聊天聊太久（轮次或字符超限）就换一个新会话。
// 目的不是省 token，而是别让单轮上下文随着会话历史线性变长；
// 换会话时把「最近几条群消息 + 一段摘要」当开场重灌，接得上前情。
// 默认关闭：enabled:false 时行为和 dev.74 完全一致。
import {sanitizeReplyText} from '../text/reply-text.js';
import {isSilentReply} from '../text/silence.js';

const LIMITS={
  maxTurns:[1,200],
  maxChars:[1000,400000],
  summaryEvery:[1,200],
};
export const DEFAULT_CONTEXT_TOKEN_LIMIT=300000;
export const DEFAULT_SESSION_ROTATION={enabled:false,maxTurns:24,maxChars:60000,summaryEvery:30};
export const RECOMMENDED_SESSION_ROTATION=Object.freeze({enabled:true,maxTurns:20,maxChars:40000,summaryEvery:30});

export function normalizeSessionRotation(value={}){
  if(value===null||typeof value!=='object'||Array.isArray(value))throw new TypeError('sessionRotation 必须是对象');
  const merged={...DEFAULT_SESSION_ROTATION,...value};
  for(const name of Object.keys(merged)){
    if(!(name in DEFAULT_SESSION_ROTATION)&&name!=='maxContextTokens')throw new TypeError(`未知的会话轮转配置：${name}`);
  }
  if(typeof merged.enabled!=='boolean')throw new TypeError('sessionRotation.enabled 必须是布尔值');
  for(const [name,[min,max]] of Object.entries(LIMITS)){
    const number=Number(merged[name]);
    if(!Number.isSafeInteger(number)||number<min||number>max)throw new TypeError(`sessionRotation.${name} 必须在 ${min}–${max} 之间`);
    merged[name]=number;
  }
  if(value.maxContextTokens!==undefined){
    const number=Number(value.maxContextTokens);
    if(!Number.isSafeInteger(number)||(number!==0&&(number<20000||number>2000000))){
      throw new TypeError('sessionRotation.maxContextTokens 必须为 0 或在 20000–2000000 之间');
    }
    merged.maxContextTokens=number;
  }
  return merged;
}

export function estimateContextTokens(usage={}){
  if(Number.isFinite(usage?.tokens)&&usage.tokens>0)return Math.round(usage.tokens);
  const chars=Math.max(0,Number(usage?.chars)||0);
  const turns=Math.max(0,Number(usage?.turns)||0);
  return Math.round(chars*0.65+turns*180);
}

// 返回轮转原因（turns/chars/tokens），不用轮转时返回 null。
export function sessionNeedsRotation(usage,settings){
  if(!settings?.enabled)return null;
  if((usage?.turns??0)>settings.maxTurns)return 'turns';
  if((usage?.chars??0)>settings.maxChars)return 'chars';
  const tokenCap=settings.maxContextTokens===undefined?DEFAULT_CONTEXT_TOKEN_LIMIT:settings.maxContextTokens;
  if(tokenCap>0&&estimateContextTokens(usage)>tokenCap)return 'tokens';
  return null;
}

const clock=at=>{
  const date=new Date(at);
  if(Number.isNaN(date.getTime()))return '';
  const pad=value=>String(value).padStart(2,'0');
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
};

// 把几轮对话压成一行行带时间的第三人称摘要；从最新往回取，控制在 maxChars 以内。
// 带时间是刻意的：模型看到「那时候她说困了」才知道那是过去的状态，不是现在。
export function digestTurns(rows,{maxChars=200}={}){
  const items=[];
  for(const row of rows??[]){
    const text=sanitizeReplyText(row.user).replace(/\s+/gu,' ');
    if(!text)continue;
    const cleanReply=sanitizeReplyText(row.reply);
    const reply=isSilentReply(cleanReply)?'':cleanReply.replace(/\s+/gu,' ');
    const said=text.length>26?text.slice(0,25)+'…':text;
    const answered=reply?(reply.length>26?reply.slice(0,25)+'…':reply):'';
    items.push(`${clock(row.at)} 对方说「${said}」${answered?`，她回「${answered}」`:''}`);
  }
  const kept=[];let used=0;
  for(const line of items.slice().reverse()){
    if(used+line.length+1>maxChars)break;
    kept.unshift(line);used+=line.length+1;
  }
  return kept.join('；');
}

// 换会话后的开场：摘要与收尾交接在前，最近的群消息在后；空段不插任何东西。
export function buildReplay({summary='',history='',closureSummary='',nextOpening=''}={}){
  const parts=[];
  const digest=String(summary??'').trim();
  const closure=String(closureSummary??'').trim();
  const opening=String(nextOpening??'').trim();
  const bg=[digest,closure?`上段收尾：${closure}`:'',opening?`下次接法：${opening}`:''].filter(Boolean).join('\n');
  if(bg)parts.push(`【之前聊过的（只是背景，不要逐条复述）】\n${bg}`);
  const recent=String(history??'').trim();
  if(recent)parts.push(`【开场补课：这是这个群刚才的发言，最后一条之后才是现在要回的】\n${recent}`);
  return parts.join('\n\n');
}

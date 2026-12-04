import {createHash} from 'node:crypto';
import {sanitizeMemoryText} from '../text/reply-text.js';
import {collectRecentCrossChannel, collectTrustedGroupOwnerBridge, keywordsFor} from './cross-channel.js';
import {refersToSentVideo,shareRecallQuery} from './share-recall.js';
import {parseMemoryCommand} from '../core/policy.js';

const hash=value=>createHash('sha256').update(String(value)).digest('hex');
const dayMs=86400000;
const normalize=text=>String(text??'').normalize('NFKC').replace(/\s+/g,' ').trim();
const clamp=(value,min,max)=>Math.max(min,Math.min(max,value));

function lexicalScore(query,text){
 const q=normalize(query).toLowerCase(),t=normalize(text).toLowerCase();
 if(!q||!t)return 0;
 const tokens=new Set();
 const cjk=[...q].filter(ch=>/\p{Script=Han}/u.test(ch));
 for(let i=0;i<cjk.length-1;i++)tokens.add(cjk[i]+cjk[i+1]);
 for(const part of q.split(/[^\p{L}\p{N}]+/u))if(part.length>=2)tokens.add(part);
 if(!tokens.size)tokens.add(q);
 let hits=0;for(const token of tokens)if(t.includes(token))hits++;
 return clamp(hits/tokens.size+(t.includes(q)?0.35:0),0,1);
}

function decodeVector(value){
 if(!value)return null;
 try{
  const buffer=Buffer.isBuffer(value)?value:Buffer.from(value);
  if(buffer.byteLength<4||buffer.byteLength%4)return null;
  const vector=new Float32Array(buffer.byteLength/4);
  for(let i=0;i<vector.length;i++)vector[i]=buffer.readFloatLE(i*4);
  return vector;
 }catch{return null;}
}
function normalizeVector(vector){
 let norm=0;for(const value of vector)norm+=value*value;
 if(!Number.isFinite(norm)||norm<=0)return null;
 norm=Math.sqrt(norm);const out=new Float32Array(vector.length);
 for(let i=0;i<vector.length;i++)out[i]=vector[i]/norm;
 return out;
}
function cosine(a,b){
 if(!a||!b||a.length!==b.length)return 0;
 let dot=0;for(let i=0;i<a.length;i++)dot+=a[i]*b[i];
 return dot;
}
function ageDays(value,now){const stamp=Number(value);return Number.isFinite(stamp)?Math.max(0,(now-stamp)/dayMs):365;}
function clip(value,max){const text=String(value??'').replace(/\s+/g,' ').trim();return text.length>max?text.slice(0,max-1)+'…':text;}
function sourceLabel(item){return item?.chatType==='desktop'?'桌宠':item?.chatType==='group'?'微信群':'微信私聊';}
function timeLabel(item){
 const raw=item?.occurredAt??item?.saidAt??item?.createdAt;
 const stamp=raw===null||raw===undefined||raw===''?NaN:Number(raw);
 if(!Number.isFinite(stamp)||stamp<=0)return'';
 try{return new Date(stamp+8*3600000).toISOString().slice(0,10);}catch{return'';}
}
export function sanitizeExternalSpeaker(raw){
 if(typeof raw!=='string')return'';
 const clean=raw
  .replace(/\s+/gu,' ')
  .trim()
  .replace(/[（(]\s*(?:主人|你)\s*[)）]/gu,'')
  .replace(/\s+/gu,' ')
  .trim();
 if(!clean)return'';
 if(/^(?:主人|你[（(]主人[)）]|羽羽(?:[（(]你[)）])?)$/u.test(clean))return'';
 return clean;
}
export function cleanAttributedMemoryText(rawText,hasResolvedSpeaker,item=null){
 let text=sanitizeMemoryText(rawText);
 if(!text)return'';
 if(hasResolvedSpeaker){
  const sk=typeof item?.sourceKind==='string'?item.sourceKind:'';
  const isStructured=item?.type==='episode'
   ||sk.endsWith('-exchange')
   ||sk==='episode'
   ||/^【(?:共同经历|群聊经历)】/u.test(text)
   ||/^(?:对方|群友|主人)[：:][\s\S]*?\r?\n\s*羽羽[：:]/u.test(text);
  if(isStructured){
   text=text
    .replace(/^(【共同经历】[^\r\n]*\r?\n(?:（更早的内容已省略）\r?\n)?)(?:对方|群友|主人)[：:]\s*/u,'$1')
    .replace(/^(?:对方|群友|主人)[：:]\s*/u,'')
    .replace(/\r?\n\s*羽羽[：:]\s*/gu,' | 羽羽：');
  }
 }else if(/^\s*【群聊经历】/u.test(text)){
  text=text.replace(/\r?\n\s*羽羽[：:]\s*/gu,' | 羽羽：');
 }
 return text.replace(/\s+/gu,' ').trim();
}
export function formatItem(row,score,scope=null){
 // 不要把整行直接展开：row.vector 是 SQLite BLOB，会变成 Buffer 混进工具输出，
 // 宿主会把整个工具结果判成 non-lossless JSON（invalid output）。
 return{
  id:row.id,memoryId:row.id,recordRevision:row.record_revision,sourceEventId:row.event_id,
  sourceEventIds:(()=>{try{const v=JSON.parse(row.source_event_ids||'[]');return Array.isArray(v)?v:[];}catch{return[];}})(),
  type:row.type,subject:row.subject,subjectId:row.subject,text:sanitizeMemoryText(row.text),status:row.status,
  quote:sanitizeMemoryText(row.quote),saidAt:row.said_at,occurredAt:row.occurred_at??row.said_at,createdAt:row.created_at,
  importance:row.importance,sourceKind:row.source_kind,chatType:row.chat_type,
  characterId:row.character_id,platform:row.platform,accountId:row.account_id,chatId:row.chat_id,
  validFrom:row.valid_from,validTo:row.valid_to,revokedAt:row.revoked_at,
  embeddingSpace:row.embedding_space,indexVersion:row.index_version,contentHash:row.content_hash,
  visibility:row.visibility,replaces:row.replaces,_score:Math.round(score*1000)/1000,
  about:row.about??null,sensitive:row.sensitive===1,...(row.isSelf===true?{isSelf:true}:{}),
  // 这条是不是从别的会话拿来的：注入时标出来，模型才知道不是在这个群里听来的。
  crossSession:Boolean(scope&&row.scope&&row.scope!==scope)};
}

export function wechatShareCandidates(dialogue,destination,query,excluded=new Set()){
 const command=Boolean(parseMemoryCommand(query));
 const terms=command?[]:keywordsFor(shareRecallQuery(query));
 const recentFallback=!command&&refersToSentVideo(query);
 return (dialogue?.wechatShares(destination,terms,{recentFallback})??[]).filter(row=>!excluded.has(row.event_id)).map(row=>({
  id:row.event_id,record_revision:1,content_hash:row.content_hash,event_id:row.event_id,source_event_ids:JSON.stringify([row.event_id]),
  type:'dialogue',source_kind:'dialogue',status:'active',subject:destination.accountId,platform:'wechat',character_id:'yuyu',
  account_id:destination.accountId,chat_id:destination.chatId,chat_type:'private',scope:destination.scope,text:row.body,visibility:'private',
  occurred_at:row.occurred_at,created_at:row.occurred_at,isSelf:true,importance:40,
 }));
}

export const shareLexicalScore = (query,text) => lexicalScore(shareRecallQuery(query),text);

/** 有界混合召回：可信范围 + 字面/向量并行 + 撤销/有效期过滤 + 回主库复核。 */
export class MemoryRetrieval {
 constructor({store,embedding,now=Date.now,config={}}){
  Object.assign(this,{store,embedding,now});
  this.config={candidateLimit:12,finalLimit:4,minScore:0.4,semanticMin:0.55,pureSemanticMin:0.66,budgetMs:1800,injectMaxChars:600,fixedLimit:3,
   fixedCharacters:180,cacheMs:20000,crossSession:true,weights:{cosine:0.65,lexical:0.15,importance:0.10,recency:0.10},...config};
  this.cache=new Map();
  this.stats={calls:0,empty:0,degraded:0,lastMs:null};
  store.db.exec(`CREATE TABLE IF NOT EXISTS recall_events(id INTEGER PRIMARY KEY AUTOINCREMENT,at INTEGER NOT NULL,session_id TEXT,query_hash TEXT,scope TEXT,
   adopted TEXT NOT NULL,candidates INTEGER NOT NULL,ms INTEGER NOT NULL,degraded TEXT,generation TEXT);`);
 }
 status(){return{calls:this.stats.calls,empty:this.stats.empty,degraded:this.stats.degraded,lastMs:this.stats.lastMs,cache:this.cache.size,
  config:{candidateLimit:this.config.candidateLimit,finalLimit:this.config.finalLimit,minScore:this.config.minScore,semanticMin:this.config.semanticMin,
   budgetMs:this.config.budgetMs,injectMaxChars:this.config.injectMaxChars},embedding:this.embedding?.status?.()??null};}
 clear(sessionId){
  if(sessionId===undefined){this.cache.clear();return;}
  for(const [key,cached] of this.cache)if(cached.sessionId===String(sessionId))this.cache.delete(key);
 }
 /**
  * 候选池 = 本会话可见（含本会话的 episode 与敏感事实）＋ 全局人物事实（跨会话共享）。
  * 敏感事实只在来源会话出现，所以从全局池里排除，避免「别告诉别人」被带去别的群。
  */
 recallCandidates(scope,destination,scopeOnly=false){
  const limit=this.config.candidateLimit*40;
  if(this.store.policy){
   const rows=[];
   for(const row of this.store.policyCandidates({scope:scopeOnly||this.config.crossSession===false?scope:null})){
    if((!scopeOnly||row.platform===destination.channel)&&this.store.policy.authorizeMemoryRead(destination,row))rows.push(row);
    if(rows.length>=limit)break;
   }
   return rows;
  }
  const rows=this.store.activeForRecall(scope,{limit});
  if(scopeOnly||this.config.crossSession===false)return rows;
  const seen=new Set(rows.map(row=>row.id));
  const global=typeof this.store.globalFacts==='function'?this.store.globalFacts(scope,{limit}):[];
  for(const row of global)if(!seen.has(row.id)){seen.add(row.id);rows.push(row);}
  return rows;
 }
 // 只接受宿主解析出的 scope JSON，不接受模型传参。
 async recall({sessionId,query,recent=[],destination,scope=destination?.scope,scopeOnly=false,signal,budgetMs=this.config.budgetMs,excludeEventIds=null}={}){
  this.stats.calls++;
  const started=this.now();
  let parsed;
  try{parsed=JSON.parse(scope);}catch{parsed=null;}
  if(!Array.isArray(parsed)||parsed.length!==3||!['private','group','desktop'].includes(parsed[1]))throw new Error('召回范围无效');
  const policy=this.store.policy;
  if(policy&&(!policy.identity.principal(destination)||scope!==destination.scope))throw new Error('召回需要可信目的会话');
  signal?.throwIfAborted?.();
  const rawQuery=normalize(query).slice(0,500);
  const recentText=(Array.isArray(recent)?recent:[]).map(item=>normalize(typeof item==='string'?item:item?.text??'')).filter(Boolean).slice(-2).join('\n');
  const queryText=(rawQuery.length<14&&recentText?`${rawQuery}\n${recentText}`:rawQuery).slice(0,600);
  if(!rawQuery){this.stats.empty++;return{items:[],current:[],old:[],text:'',degraded:'empty-query',ms:0,source:'none',scope};}
  const generation=this.embedding?.status?.()?.last?.source??'unknown';
  // 撤销和到期不需要等待向量索引更新。用当前可见记录的版本生成缓存键。
  const excluded=new Set(excludeEventIds??[]);
  const candidatesForTurn=()=>[...this.recallCandidates(scope,destination,scopeOnly),
   ...wechatShareCandidates(this.dialogue,destination,rawQuery,excluded)];
  let candidates=candidatesForTurn();
  const cacheKeyFor=rows=>hash(JSON.stringify([sessionId,scope,policy?.identity.principal(destination),policy?.revision,queryText,this.store.meta('index_generation'),generation,
   rows.map(row=>[row.id,row.record_revision,row.content_hash,row.embedding_space,row.index_version,row.importance,row.sensitive,row.text])]));
  const cacheKey=cacheKeyFor(candidates);
  const cached=this.cache.get(cacheKey);
  if(cached&&this.now()-cached.at<this.config.cacheMs){
   this.stats.lastMs=this.now()-started;
   return{...cached.value,ms:this.stats.lastMs,degraded:'cache'};
  }
  let queryVector=null,querySpace=null,degraded=null,embeddingSource='none';
  if(this.embedding&&candidates.some(row=>row.vector)&&queryText){
   const remaining=Math.max(350,budgetMs-(this.now()-started)-100);
   const controller=new AbortController();const timer=setTimeout(()=>controller.abort(),remaining);timer.unref?.();
   try{
    const embedded=await this.embedding.embed([queryText],{timeoutMs:remaining,signal:controller.signal});
    queryVector=normalizeVector(embedded.vectors?.[0]??[]);querySpace=embedded.modelSpace||null;embeddingSource=embedded.source??'embedding';
    if(!queryVector)degraded='embedding-empty';
   }catch(error){degraded=error?.code??'embedding-error';}
   finally{clearTimeout(timer);}
  }else if(!this.embedding)degraded='embedding-disabled';
  else if(!candidates.length)degraded='no-visible-memory';
  // 编码期间可能发生更正、撤销或到期，以返回前的主库和撤销日志重新选取候选。
  signal?.throwIfAborted?.();
  candidates=candidatesForTurn();
  const now=this.now(),scored=[];
  for(const row of candidates){
   const vector=normalizeVector(decodeVector(row.vector)??[]);
   const hasVector=Boolean(queryVector&&vector&&vector.length===queryVector.length&&querySpace&&row.space===querySpace);
   const cos=hasVector?cosine(queryVector,vector):0;
   const lex=row.type==='dialogue'?shareLexicalScore(rawQuery,row.text):lexicalScore(queryText,row.text);
   const shareRef=row.type==='dialogue'&&refersToSentVideo(rawQuery);
   const effectiveLex=shareRef?Math.max(lex,0.56):lex;
   const fixed=row.source_kind==='explicit'&&Number(row.importance)>=70;
   const recency=fixed?1:Math.exp(-ageDays(row.occurred_at??row.created_at,now)/60);
   const importance=clamp(Number(row.importance??50)/100,0,1);
   const score=hasVector
    ?this.config.weights.cosine*cos+this.config.weights.lexical*effectiveLex+this.config.weights.importance*importance+this.config.weights.recency*recency
    :0.55*effectiveLex+0.25*importance+0.20*recency;
   // 实测（text-embedding-v3@1024）：同领域不同事的余弦能到 0.80，相关同义改写 0.83，纯无关 0.47—0.51。
   // 所以「完全不共字」时不能只靠 0.55 这类常规阈值，必须接近同义改写级别才放行；
   // 中文共享一个二字词就算字面命中，正常指代/省略问句都会落在有字面命中的分支里。
   const semantic=hasVector&&cos>=this.config.semanticMin;
   if(effectiveLex===0&&!(hasVector&&cos>=this.config.pureSemanticMin))continue;
   if(!fixed&&score<this.config.minScore)continue;
   scored.push({row,score,lex,cos,fixed,semantic});
  }
  scored.sort((a,b)=>b.score-a.score||Number(b.row.importance??0)-Number(a.row.importance??0));
  const selected=scored.slice(0,this.config.finalLimit);
  const fixedRows=scored.filter(item=>item.fixed&&!selected.includes(item)).slice(0,this.config.fixedLimit);
  const current=[],old=[];
  for(const item of [...fixedRows,...selected]){
   const entry=formatItem(item.row,item.score,scope);
   if(!entry.text)continue;
   if(entry.type==='episode'||entry.type==='dialogue')old.push(entry);else current.push(entry);
  }
  const text=this.render({current,old});
  const value={items:[...current,...old],current,old,text,policyRevision:policy?.revision??null,degraded:degraded??(current.length+old.length?'ok':'no-match'),
   source:embeddingSource,scope,queryHash:hash(rawQuery),candidates:candidates.length};
  this.cache.set(cacheKeyFor(candidates),{at:this.now(),sessionId:String(sessionId),value});
  while(this.cache.size>50)this.cache.delete(this.cache.keys().next().value);
  this.stats.lastMs=this.now()-started;
  if(!value.items.length)this.stats.empty++;
  if(degraded)this.stats.degraded++;
  try{this.store.recordRecall({sessionId,queryHash:value.queryHash,scope,adopted:value.items.map(item=>item.memoryId),candidates:candidates.length,
   ms:this.stats.lastMs,degraded:value.degraded,generation:this.store.meta('index_generation')});}catch{}
  return{...value,ms:this.stats.lastMs};
 }
 forgetWechatShares(destination,text){
  this.dialogue?.forgetWechatShares(destination,text);
 }
 render({current,old}){
  const lines=[];let used=0;const budget=this.config.injectMaxChars;
  const who=item=>{
   if(/^\s*【群聊经历】/u.test(String(item?.text??'')))return '';
   if(item?.isSelf===true)return '羽羽：';
   if(item?.chatType==='desktop'||item?.platform==='coopanion')return '主人：';
   let uid=(item?.type==='fact'?(item?.about??item?.subject??item?.subjectId):(item?.subject??item?.subjectId??item?.about))
    ??(item?.chatType==='private'?item?.chatId:null);
   if(uid&&item?.chatType==='group'&&(uid===item?.chatId||/@chatroom$/u.test(String(uid))))uid=null;
   if(uid&&item?.accountId&&uid===item.accountId)return '羽羽：';
   const platform=item?.platform||'wechat';
   const resolvedUid=uid?this.store.policy?.identity?.resolveSubject?.(platform,item.accountId,uid):null;
   const resolvedPrivate=item?.chatType==='private'
    ?this.store.policy?.identity?.resolveSubject?.('wechat',item.accountId,item.chatId):null;
   if(resolvedUid==='person:owner'||resolvedPrivate==='person:owner')return '主人：';
   if(uid){
    try{const clean=sanitizeExternalSpeaker(this.store.personLabel?.(uid)??'');if(clean)return clean+'：';}catch{}
   }
   return item?.chatType==='group'?'群友：':'熟人：';
  };
  const add=(title,items,cap)=>{
   if(!items.length)return;
   const block=[];let blockUsed=title.length;
   for(const item of items){
    const speaker=who(item);
    const bodyText=cleanAttributedMemoryText(item.text,Boolean(speaker&&speaker!=='羽羽：'),item);
    if(!bodyText)continue;
    const dateTag=timeLabel(item);
    const line=`- ${speaker}${clip(bodyText,220)}（${sourceLabel(item)}${dateTag?'，'+dateTag:''}）`;
    if(blockUsed+line.length+1>cap)break;
    block.push(line);blockUsed+=line.length+1;
   }
   if(!block.length)return;
   const text=`${title}\n${block.join('\n')}`;
   if(used+text.length+(lines.length?'\n\n':'')>budget){
    if(title==='【相关旧事】')return;
   }
   lines.push(text);used+=text.length+(lines.length>1?2:0);
  };
   add('【当前有效事实】',current,Math.max(200,budget-120));
   add('【相关旧事】',old,Math.max(120,budget-100));
   return lines.join('\n\n');
 }
 recentCrossChannel(destination, options = {}) {
  return collectRecentCrossChannel({ store: this.store, policy: this.store.policy, destination, now: this.now, ...options });
 }
 recentTrustedGroupBridge(destination, options = {}) {
  return collectTrustedGroupOwnerBridge({ store: this.store, policy: this.store.policy, destination, now: this.now, ...options });
 }
}

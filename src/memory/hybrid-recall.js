import {parseMemoryCommand} from '../core/policy.js';
import {sanitizeMemoryText} from '../text/reply-text.js';
import {formatItem} from './retrieval.js';
import {unit,unsafeForEmbedding} from './index-storage.js';
import {dependencies,isChatter} from './segments.js';
import {refersToSentVideo} from './share-recall.js';

const norm=t=>String(t??'').normalize('NFKC').toLowerCase().trim();
const day=86400000;
const STOP_BIGRAMS=new Set(['我们','你们','他们','她们','今天','明天','昨天','现在','最近','刚才','刚刚','一下','怎么','什么','觉得','感觉','那个','这个','可以','还有','时候','就是','真的','其实','应该','已经','还是','然后','因为','所以','如果','但是','虽然','不过','没有','不是','不会','不要','知道','记得','以前','之前','上次','上回','一点','一个','一些','自己','羽羽','请问','帮我','看看','聊聊','说过','提过','聊过']);
const escapeRe=s=>s.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
const hasExact=(text,term)=>/^[a-z0-9]/u.test(term)?new RegExp(`(?<![a-z0-9])${escapeRe(term)}(?![a-z0-9])`,'u').test(text):text.includes(term);
const isAlibabaSpace=(space,hub)=>/text-embedding-v\d|alibaba|dashscope/i.test(String(space??''))||
  (hub?.config?.mode==='cloud'&&hub?.config?.activeProvider==='alibaba');
function matcher(q){
 const rawTokens=new Set();
 for(const [part] of q.matchAll(/[\p{Script=Han}]+/gu))
  for(let i=1;i<part.length;i++)rawTokens.add(part.slice(i-1,i+1));
 const filtered=new Set([...rawTokens].filter(t=>!STOP_BIGRAMS.has(t)));
 const tokens=filtered.size?filtered:rawTokens;
 const exact=q.match(/bv[a-z0-9]{10}|[a-z][a-z\d._-]{2,}|\d{1,4}[-年/.月]\d{1,2}(?:[-月/.]\d{1,2}日?)?|\d{3,}/gu)??[];
 const asciiShort=/^[a-z0-9._-]{1,4}$/u.test(q);
 return value=>{
  const text=norm(value);
  if(q&&(asciiShort?hasExact(text,q):text.includes(q)))return 1;
  if(exact.some(t=>hasExact(text,t)))return .98;
  let hits=0;
  for(const token of tokens)if(text.includes(token))hits++;
  if(!hits||hits<2&&tokens.size>3)return 0;
  const floor=hits>=3?.42:hits>=2?.34:0;
  return Math.min(.95,Math.max(hits/tokens.size+.08,floor));
 };
}
function bounded(text,n){
 if(text.length<=n)return text;
 const chunk=text.slice(0,n-1);
 const end=Math.max(...['。','！','？','\n','，'].map(mark=>chunk.lastIndexOf(mark)));
 return (end>=n*.45?chunk.slice(0,end+1):chunk.replace(/[\uD800-\uDBFF]$|(?:并不|没有|不|别|未|没|无|不要)$/u,''))+'…';
}
function section(item){
 if(item.conflicted)return '有冲突，需确认';
 if(item.superseded)return '历史偏好，已变化';
 if(item.overridden)return '历史偏好，暂时停用';
 if(item.type==='fact')return '当前有效事实';
 return '相关旧事';
}
export function renderHybrid({current=[],old=[]}){
 return [...current,...old].map(item=>item.conflicted||item.superseded||item.overridden?item.text:'【'+section(item)+'】'+item.text).join('\n');
}
const preview=text=>sanitizeMemoryText(text).replace(/(?:wxid_|wxdb:|coopanion:|person:)\S+|\d{11,}/giu,'[已隐藏]');
export function createHybrid({store,policy,native,now,embeddingHub,isArchiveQuestion,keywordQuery}){
 const {segments,db}=store;
 const origin=db.prepare('SELECT * FROM narrative_entries WHERE channel=? AND account_id=? AND epoch=? AND event_id=?');
 function authorized(e,d){
  const parent=e.origin_id&&origin.get(e.channel,e.account_id,e.epoch,e.origin_id);
  return policy.authorizeDialogueRead(d,{platform:e.channel,accountId:e.account_id,epoch:e.epoch,chatType:e.chat_type,
    chatId:e.chat_id,isSelf:!!e.is_self,subject:e.subject,eventId:e.event_id,originId:e.origin_id,
    text:e.text,originText:parent?.visible_state==='active'?parent.text:null});
 }
 function readSegment(row,d,counts){
  if(!row)return null;
  const entries=segments.entries(row.id);
  if(!segments.live(entries)){counts.filteredOutRevoked++;return null;}
  const ids=new Set();
  for(const e of entries){
   if(!['channel','account_id','epoch','chat_id','chat_type'].every(k=>row[k]===e[k])||!authorized(e,d)){
    counts.filteredOutPolicy++;return null;
   }
   for(const id of dependencies(e)){
    ids.add(id);
    if(id===e.event_id)continue;
    const linked=origin.get(e.channel,e.account_id,e.epoch,id);
    if(linked&&(linked.visible_state!=='active'||!authorized(linked,d)||dependencies(linked).some(v=>policy.sourceIsRevoked(v)))){
     counts.filteredOutPolicy++;return null;
    }
   }
  }
  const first=entries[0];
  return {...row,record_revision:row.version,text:row.summary_text,platform:row.channel,event_id:first.event_id,
    source_event_ids:JSON.stringify([...ids]),type:'episode',source_kind:'segment',status:'active',
    isSelf:entries.every(e=>e.role==='assistant'),share:row.channel==='wechat'&&row.chat_type==='private'&&first.role==='assistant'&&!first.origin_id};
 }
 function reference(ref,destination){
  const row=readSegment(segments.get(ref.id),destination,{filteredOutPolicy:0,filteredOutRevoked:0});
  if(!row||row.record_revision!==ref.recordRevision||row.content_hash!==ref.contentHash)return null;
  const ids=JSON.parse(row.source_event_ids).filter(id=>id.startsWith('wxdb:'));
  return !ids.length&&row.platform==='wechat'?null:ids;
 }
 async function recall({destination:d,query='',archive,useVector=true,signal,scope=d?.scope,scopeOnly=false,
     mention,excludeEventIds,trial=false,background=false}={},debug=false){
  if(!policy.identity.principal(d)||d.scope!==scope)throw Error('召回需要可信目的会话');
  signal?.throwIfAborted();
  const start=performance.now(),stamp=now();
  const explicit=archive??(d.chatType!=='group'&&isArchiveQuestion(query));
  const end=start+(explicit?1200:600);
  // Reserve time for the local fallback and never rank an unverified row.
  const filterDeadline=end-(explicit?100:60);
  let exhausted=false;
  const q=norm(explicit?keywordQuery(query)||query:query).slice(0,500);
  const body=query.trim().replace(/^@\S+\s+/u,'');
  const skip=!q||parseMemoryCommand(body)||isChatter(query);
  const counts={authorizedFacts:0,authorizedSegments:0,lexicalCandidates:0,vectorCandidates:0,
    filteredOutRevoked:0,filteredOutPolicy:0,adopted:0};
  const timings={totalMs:0,filterMs:0,lexicalMs:0,vectorMs:0,rankMs:0};
  const modelSpace=embeddingHub?.modelSpace||'';
  const excluded=new Set(excludeEventIds??[]);
  if(mention?.id)excluded.add(mention.id);
  const candidates=[],inactiveSources=new Set();
  const before=policy.revision;
  const version=native.revision();
  function add(kind,row){
   if(scopeOnly&&(row.scope!==scope||row.platform!==d.channel))return;
   const ids=[...new Set([row.event_id,...JSON.parse(row.source_event_ids??'[]')].filter(Boolean))];
   if(ids.some(id=>excluded.has(id)||kind==='segment'&&inactiveSources.has(id)))return;
   counts[kind==='fact'?'authorizedFacts':'authorizedSegments']++;
   candidates.push({row,kind,ids,semantic:null,lexical:0});
  }
  if(!skip){
   for(const row of db.prepare(`SELECT f.*,r.pinned,r.recalls FROM facts f LEFT JOIN narrative_retention r ON r.id='yuyu-fact:'||f.id
     WHERE f.status='active' AND f.type='fact' AND f.platform IN ('wechat','coopanion')`).iterate()){
    if(performance.now()>=filterDeadline){exhausted=true;break;}
    if(!policy.isActive(row)){counts.filteredOutRevoked++;continue;}
    if(!policy.authorizeMemoryRead(d,row)){counts.filteredOutPolicy++;continue;}
    const state=store.factEffectiveness(row.id,stamp,d);
    if(!state.effective)for(const id of [row.event_id,...JSON.parse(row.source_event_ids??'[]')])inactiveSources.add(id);
    if(!state.active||(!explicit&&(state.superseded||state.overridden)))continue;
    add('fact',{...row,...state});
   }
   const sameOnly=scopeOnly||(!policy.isOwnerUnified(d)&&!policy.isTrustedOpen(d));
   const where="visible_state='active'"+(explicit?'':" AND tier='hot'");
   const candidatesSql='SELECT * FROM memory_segments WHERE '+where+
    (sameOnly?' AND channel=? AND account_id=? AND epoch=? AND chat_id=? AND chat_type=?':'');
   const args=sameOnly?[d.channel,d.accountId,d.epoch,d.chatId,d.chatType]:[];
   if(sameOnly)counts.filteredOutPolicy+=db.prepare('SELECT count(*) n FROM memory_segments WHERE '+where+
    ' AND NOT (channel=? AND account_id=? AND epoch=? AND chat_id=? AND chat_type=?)').get(...args).n;
   for(const segment of db.prepare(candidatesSql).iterate(...args)){
    if(performance.now()>=filterDeadline){exhausted=true;break;}
    const row=readSegment(segment,d,counts);
    if(row)add('segment',row);
   }
  }
  timings.filterMs=performance.now()-start;
  const vectorDisabled=!embeddingHub||embeddingHub.config?.mode==='disabled';
  const vectors=useVector&&!vectorDisabled&&modelSpace&&embeddingHub.available!==false&&
    !(embeddingHub.config?.mode!=='local'&&unsafeForEmbedding(query));
  const vectorStart=performance.now();
  if(vectors&&!exhausted)for(const c of candidates){
   if(performance.now()>=filterDeadline){exhausted=true;break;}
   const r=c.row;
   c.vector=store.vectorCache.get(modelSpace,c.kind,r.id,r.record_revision,r.content_hash);
   if(c.vector)counts.vectorCandidates++;
  }
  const budget=Math.floor(Math.min(explicit?950:450,end-performance.now()-30));
  let mode=useVector&&!skip&&!vectorDisabled?'lexical-fallback':'lexical-only';
  let pending=null,timer;
  const controller=new AbortController(),abort=()=>controller.abort();
  if(!exhausted&&counts.vectorCandidates&&budget>0){
   signal?.addEventListener('abort',abort,{once:true});
   timer=setTimeout(abort,budget);
   const cancelled=new Promise(resolve=>controller.signal.addEventListener('abort',()=>resolve(null),{once:true}));
   const request=async()=>embeddingHub.embed([q],
    {purpose:'query',modelSpace,timeoutMs:budget,deadline:Date.now()+budget,signal:controller.signal});
   pending=Promise.race([cancelled,request().catch(()=>null)]);
  }
  const lexicalStart=performance.now(),match=matcher(q),shareQuery=refersToSentVideo(query);
  for(const c of candidates){
   c.lexical=match(c.row.text);
   if(c.row.share&&shareQuery)c.lexical=Math.max(.45,c.lexical);
   if(c.lexical)counts.lexicalCandidates++;
  }
  timings.lexicalMs=performance.now()-lexicalStart;
  if(pending){
   const result=await pending;
   clearTimeout(timer);
   signal?.removeEventListener('abort',abort);
   signal?.throwIfAborted();
   if(!policy.identity.principal(d))throw Error('目的会话已失效');
   const checkedAt=now();
   if(before!==policy.revision||version!==native.revision()||candidates.some(({row})=>
     (row.valid_to!=null&&row.valid_to<=checkedAt)||(row.expires_at!=null&&row.expires_at<=checkedAt))){
    // Recompute on the new authorization snapshot without issuing a second network query.
    return recall({destination:d,query,archive,useVector:false,scope,scopeOnly,signal,excludeEventIds,mention,trial,background},debug);
   }
   const vec=result?.modelSpace===modelSpace&&embeddingHub.modelSpace===modelSpace&&!controller.signal.aborted&&
    performance.now()<end&&unit(result.vectors?.[0],result.dimension);
   if(vec)for(const c of candidates){
    if(c.vector?.length!==vec.length)continue;
    mode='hybrid';
    let score=0;
    for(let i=0;i<vec.length;i++)score+=vec[i]*c.vector[i];
    c.semantic=score;
   }
  }
  timings.vectorMs=pending?performance.now()-vectorStart:0;
  const rank=performance.now();
  for(const c of candidates){
   const r=c.row;
   c.freshness=.04/(1+Math.max(0,stamp-r.occurred_at)/day/21);
   c.retention=(r.pinned ? .04 : 0)+Math.min(20,r.recalls??0)*.001+(r.clarity==='vivid' ? .02 : 0)
     +Math.min(100,r.importance??0)*.0002;
   c.priority=c.kind==='fact' ? .09 : 0;
   c.score=(c.semantic==null?c.lexical:.72*Math.max(0,c.semantic)+.28*c.lexical)
    +(c.lexical>=.98 ? .32 : 0)+c.freshness+c.retention+c.priority;
  }
  candidates.sort((a,b)=>b.score-a.score||b.row.occurred_at-a.row.occurred_at);
  const items=[],seenIds=new Set(),seenText=new Set();
  const semMin=isAlibabaSpace(modelSpace,embeddingHub)?.76:.65;
  let remaining=600;
  for(const c of candidates){
   const r=c.row;
   const passes=c.lexical>=.3||(c.semantic!=null&&c.semantic>=semMin)||(c.lexical>=.15&&c.semantic!=null&&c.semantic>=.6);
   if(!passes){c.reason='threshold';continue;}
   if(items.length===4||remaining<24||seenIds.size+c.ids.length>80){c.reason='budget';continue;}
   if(c.ids.some(id=>seenIds.has(id))||seenText.has(norm(r.text))){c.reason='duplicate';continue;}
   const item=formatItem({...r,quote:''},c.score,scope);
   if(c.kind==='fact')Object.assign(item,{superseded:r.superseded,conflicted:r.conflicted,overridden:r.overridden});
   // The group dispatcher may render item.text directly, without the section header.
   const prefixed=Boolean(item.conflicted||item.superseded||item.overridden);
   const tag=prefixed?'（'+section(item)+'）':'';
   const overhead=(prefixed?tag.length:section(item).length+2)+Number(items.length>0);
   const avail=remaining-overhead;
   if(avail<8){c.reason='budget';continue;}
   const clippedBody=bounded(debug?preview(item.text):item.text,avail);
   if(!clippedBody){c.reason='empty';continue;}
   item.text=tag+clippedBody;
   items.push(item);
   remaining-=overhead+clippedBody.length;
   c.reason='adopted';
   seenText.add(norm(r.text));
   for(const id of c.ids)seenIds.add(id);
   if(!debug&&!trial&&!background&&c.kind==='segment'&&mention?.id&&Math.abs(mention.at-stamp)<=300000&&
     (c.lexical>=.6||(c.semantic!=null&&c.semantic>=.76)))native.rehearseSegment(r.id,{now:stamp,eventId:mention.id});
  }
  const current=items.filter(i=>i.type==='fact'),old=items.filter(i=>i.type!=='fact');
  const text=renderHybrid({current,old});
  counts.adopted=items.length;
  timings.rankMs=performance.now()-rank;
  timings.totalMs=performance.now()-start;
  if(debug)return {mode,timings,modelSpace,degraded:mode==='lexical-fallback',counts,
    candidates:candidates.filter((c,i)=>i<50||c.reason==='adopted').map(c=>({kind:c.kind,preview:preview(c.row.text).slice(0,120),lexical:c.lexical,
     semantic:c.semantic,freshness:c.freshness,retention:c.retention,priority:c.priority,score:c.score,adopted:c.reason==='adopted',
     reason:c.reason,superseded:c.row.superseded,conflicted:c.row.conflicted})),injectedText:text,injectedChars:text.length,maxChars:600};
  return {items,current,old,text,mode,degraded:items.length?'ok':'no-match',source:'yuyu-native',scope,
   ms:timings.totalMs,policyRevision:policy.revision};
 }
 return {recall,reference,debugRecall:options=>recall(options,true)};
}

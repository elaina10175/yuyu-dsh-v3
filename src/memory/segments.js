import {createHash,randomUUID} from 'node:crypto';
import {sanitizeMemoryText} from '../text/reply-text.js';
import {parseMemoryCommand} from '../core/policy.js';

const day=86400000;
const localDay=at=>Math.floor((at+28800000)/day);
const digest=text=>createHash('sha256').update(text).digest('hex');
const clean=text=>sanitizeMemoryText(text).replace(/\s+/gu,' ').trim();
const line=e=>(e.role==='assistant'?'羽羽：':e.chat_type==='group'?'群友：':'对方：')+clean(e.text);
export const isChatter=text=>/^(?:在吗|在么|在不在|你好|您好|哈喽|嗨|早安?|晚安|晚上好|中午好|hi|hello|收到|知道了|好的|好滴|行|[好嗯哈啊哦噢嘿牛6]+|笑死|ok)?[\p{P}\p{S}\s]*$/iu.test(clean(text).replace(/^@\S+\s+/u,''));
export const dependencies=e=>[e.event_id,e.origin_id,e.quoted_source_id].filter(Boolean);
const clarity=age=>age<=7*day?'vivid':age<=21*day?'clear':'hazy';
const schema=`CREATE TABLE IF NOT EXISTS memory_segments(
 id TEXT PRIMARY KEY,version INTEGER NOT NULL DEFAULT 1,channel TEXT NOT NULL,account_id TEXT NOT NULL,
 epoch TEXT NOT NULL,chat_id TEXT NOT NULL,chat_type TEXT NOT NULL,scope TEXT NOT NULL,subject TEXT NOT NULL,
 summary_text TEXT NOT NULL,content_hash TEXT NOT NULL,occurred_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,
 tier TEXT NOT NULL DEFAULT 'hot' CHECK(tier IN ('hot','archived')),
 clarity TEXT NOT NULL DEFAULT 'vivid' CHECK(clarity IN ('vivid','clear','hazy')),
 importance REAL NOT NULL DEFAULT 40,pinned INTEGER,last_seen_at INTEGER NOT NULL,seen_day INTEGER,
 recalls INTEGER NOT NULL DEFAULT 0,decayed_at INTEGER,visible_state TEXT NOT NULL DEFAULT 'active' CHECK(visible_state IN ('active','revoked')));
 CREATE INDEX IF NOT EXISTS segments_scope_tier ON memory_segments(channel,account_id,epoch,chat_id,chat_type,tier,occurred_at DESC);
 CREATE INDEX IF NOT EXISTS segments_hot_decay ON memory_segments(visible_state,tier,pinned,last_seen_at);
 CREATE INDEX IF NOT EXISTS segments_due ON memory_segments(visible_state,decayed_at);
 CREATE INDEX IF NOT EXISTS entry_by_origin ON narrative_entries(origin_id);
 CREATE INDEX IF NOT EXISTS entry_by_quote ON narrative_entries(quoted_source_id);
 CREATE INDEX IF NOT EXISTS segments_recent ON memory_segments(channel,account_id,epoch,chat_id,chat_type,subject,occurred_at DESC);
 CREATE TABLE IF NOT EXISTS segment_sources(
 segment_id TEXT NOT NULL REFERENCES memory_segments(id) ON DELETE CASCADE,entry_id TEXT NOT NULL,event_id TEXT NOT NULL,
 relation TEXT NOT NULL CHECK(relation IN ('origin','followup','reply','quote')),ordinal INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY(segment_id,entry_id,relation));
 CREATE INDEX IF NOT EXISTS segment_sources_by_entry ON segment_sources(entry_id,segment_id);
 CREATE INDEX IF NOT EXISTS segment_sources_by_event ON segment_sources(event_id,segment_id);
 CREATE TABLE IF NOT EXISTS derived_sources(kind TEXT NOT NULL,target_id TEXT NOT NULL,source_id TEXT NOT NULL,
 revision INTEGER NOT NULL DEFAULT 1,PRIMARY KEY(kind,target_id,source_id));
 CREATE INDEX IF NOT EXISTS derived_sources_by_source ON derived_sources(source_id,kind,target_id);`;

export class Segments {
 constructor(store){
  this.store=store;
  const db=this.db=store.db;
  db.exec(schema);
  this.byId=db.prepare("SELECT * FROM memory_segments WHERE id=? AND visible_state='active'");
  this.sources=db.prepare(`SELECT e.*,s.event_id AS bound_event FROM segment_sources s LEFT JOIN narrative_entries e
   ON s.entry_id=e.id WHERE s.segment_id=? ORDER BY s.ordinal`);
  const same=`m.visible_state='active' AND m.channel=? AND m.account_id=? AND m.epoch=? AND m.chat_id=? AND m.chat_type=?`;
  this.link=db.prepare(`SELECT m.* FROM memory_segments m WHERE ${same} AND m.id IN (
   SELECT segment_id FROM segment_sources WHERE event_id=?
   UNION ALL SELECT s.segment_id FROM narrative_entries e JOIN segment_sources s ON s.entry_id=e.id WHERE e.origin_id=?)
   ORDER BY m.occurred_at DESC,m.rowid DESC LIMIT 1`);
  this.recent=db.prepare(`SELECT m.* FROM memory_segments m WHERE ${same} AND subject=? AND occurred_at BETWEEN ? AND ?
   ORDER BY occurred_at DESC,rowid DESC LIMIT 1`);
 }
 get(id){return this.byId.get(id);}
 entries(id){return this.sources.all(id);}
 live(entries){
  return entries.length>0&&entries.every(e=>e.visible_state==='active'&&e.text&&e.bound_event===e.event_id&&
    !dependencies(e).some(id=>this.store.policy.sourceIsRevoked(id)));
 }
 enqueue(id){
  const row=this.get(id);
  if(row&&this.store.semanticIndexEnabled===true)this.store.enqueueIndex('segment',id,row.version,row.content_hash);
 }
 append(e,hints={}){
  if(!clean(e.text)||parseMemoryCommand(e.text)||(!e.origin_id&&!e.quoted_source_id&&isChatter(e.text)))return;
  const scope=[e.channel,e.account_id,e.epoch,e.chat_id,e.chat_type], now=this.store.now();
  let prev;
  if(e.role!=='assistant'||e.origin_id){
   for(const key of [e.origin_id,e.quoted_source_id]){
    if(!key)continue;
    const candidate=this.link.get(...scope,key,key);
    if(candidate&&!(e.chat_type==='group'&&e.role==='user'&&candidate.subject!==e.subject)){prev=candidate;break;}
   }
   if(!prev&&e.role==='user')prev=this.recent.get(...scope,e.subject,e.occurred_at-180000,e.occurred_at);
  }
  const parts=this.parts(e);
  for(const part of parts){
   let text=part,ordinal=0;
   if(prev&&prev.summary_text.length+1+part.length<=1200){
    const entries=this.entries(prev.id);
    if(this.live(entries)&&!(entries[0].role==='assistant'&&!entries[0].origin_id)){
     ordinal=entries.length;
     text=prev.summary_text+'\n'+part;
    }
   }
   if(!ordinal)prev=null;
   const id=prev?.id??'segment:'+randomUUID();
   const pin=prev?.pinned===1||e.pinned===1?1:e.pinned??prev?.pinned??null;
   const applyHot=Boolean(hints.hot)&&pin!==0&&e.pinned!==0;
   const last=Math.max(e.occurred_at,prev?.last_seen_at??0,hints.last_seen??0,applyHot?now:0);
   const tier=pin===1||now-last<=21*day?'hot':'archived';
   const recalls=Math.min(20,Math.max(prev?.recalls??0,hints.recalls??0));
   const seen=hints.seen_day==null?prev?.seen_day??null:Math.max(hints.seen_day,prev?.seen_day??0);
   if(prev)this.db.prepare(`UPDATE memory_segments SET version=version+1,summary_text=?,content_hash=?,
    occurred_at=max(occurred_at,?),updated_at=?,tier=?,clarity=?,pinned=?,last_seen_at=?,seen_day=?,recalls=?,decayed_at=NULL WHERE id=?`)
    .run(text,digest(text),e.occurred_at,now,tier,clarity(now-last),pin,last,seen,recalls,id);
   else this.db.prepare(`INSERT INTO memory_segments(id,channel,account_id,epoch,chat_id,chat_type,scope,subject,
    summary_text,content_hash,occurred_at,updated_at,tier,clarity,pinned,last_seen_at,seen_day,recalls)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id,...scope,e.scope,e.subject,text,digest(text),e.occurred_at,now,tier,clarity(now-last),pin,last,seen,recalls);
   this.db.prepare('INSERT INTO segment_sources VALUES(?,?,?,?,?)').run(id,e.id,e.event_id,
    e.role==='assistant'&&e.origin_id?'reply':e.quoted_source_id?'quote':prev?'followup':'origin',ordinal);
   for(const source of dependencies(e))this.db.prepare(`INSERT INTO derived_sources(kind,target_id,source_id,revision)
     VALUES('segment',?,?,?) ON CONFLICT(kind,target_id,source_id) DO UPDATE SET revision=excluded.revision`)
     .run(id,source,(prev?.version??0)+1);
   this.enqueue(id);
   prev=null;
  }
 }
 parts(e){
  const value=line(e),prefix=value.slice(0,3),out=[];
  let body=value.slice(3);
  while(body){
   let n=1197;
   if(/[\uD800-\uDBFF]/u.test(body[n-1]??''))n--;
   out.push(prefix+body.slice(0,n));body=body.slice(n);
  }
  return out;
 }
 rebuild(id){
  const db=this.db;
  const row=this.get(id);
  if(!row)return;
  db.prepare("UPDATE memory_segments SET visible_state='revoked',summary_text='',content_hash='',version=version+1,updated_at=? WHERE id=?").run(this.store.now(),id);
  const keep=[];
  for(const entry of this.entries(id)){
   if(this.live([entry]))keep.push(entry);
   else db.prepare('DELETE FROM segment_sources WHERE segment_id=? AND entry_id=?').run(id,entry.id);
  }
  db.prepare("DELETE FROM derived_sources WHERE kind='segment' AND target_id=?").run(id);
  if(!keep.length)return;
  // A split entry may contribute only its last chunk to this segment.
  const text=keep.map(e=>this.parts(e).find(part=>row.summary_text.includes(part))??line(e)).join('\n');
  if(text.length>1200)return;
  for(const source of new Set(keep.flatMap(dependencies)))db.prepare("INSERT INTO derived_sources VALUES('segment',?,?,?)").run(id,source,row.version+1);
  db.prepare(`UPDATE memory_segments SET visible_state='active',summary_text=?,content_hash=?,subject=?,occurred_at=? WHERE id=?`)
    .run(text,digest(text),keep[0].subject,Math.max(...keep.map(e=>e.occurred_at)),id);
 }
 runDecay({now=this.store.now(),hotDays=21,limit=256}={}){
  if(this.decay)return this.decay;
  if(!Number.isSafeInteger(limit)||limit<1||!Number.isFinite(hotDays)||hotDays<0)throw TypeError('无效衰减参数');
  const batch=()=>this.decayBatch(now,hotDays,limit);
  const first=batch();
  if(first<limit)return first;
  this.decay=(async()=>{
   let total=first;
   for(;;){
    await new Promise(resolve=>setImmediate(resolve));
    const changed=batch();
    total+=changed;
    if(changed<limit)return total;
   }
  })().finally(()=>{this.decay=null;});
  return this.decay;
 }
 decayBatch(now,hotDays,limit){
  const start=localDay(now)*day-28800000;
  return this.store.tx(()=>this.db.prepare(`UPDATE memory_segments SET
    tier=CASE WHEN coalesce(pinned,0)=0 AND last_seen_at<? THEN 'archived' ELSE tier END,
    clarity=CASE WHEN last_seen_at>=? THEN 'vivid' WHEN last_seen_at>=? THEN 'clear' ELSE 'hazy' END,
    importance=CASE WHEN pinned=1 OR last_seen_at>=? THEN importance ELSE max(1,importance*0.97) END,
    decayed_at=?,updated_at=? WHERE id IN (SELECT id FROM memory_segments WHERE visible_state='active'
    AND (decayed_at IS NULL OR decayed_at<?) LIMIT ?)`).run(now-hotDays*day,now-7*day,now-21*day,now-7*day,now,now,start,limit).changes);
 }
 rehearseSegment(id,{now=this.store.now(),eventId}={}){
  const entries=this.entries(id),today=localDay(now);
  if(!eventId||this.store.policy.sourceIsRevoked(eventId)||!this.live(entries)||entries.some(e=>dependencies(e).includes(eventId)))return false;
  return this.store.tx(()=>{
   const changed=this.db.prepare(`UPDATE memory_segments SET last_seen_at=max(last_seen_at,?),seen_day=?,recalls=min(20,recalls+1),
    tier='hot',decayed_at=?,clarity=CASE WHEN tier='archived' THEN 'clear' ELSE clarity END,updated_at=?
    WHERE id=? AND visible_state='active' AND (seen_day IS NULL OR seen_day<?)`).run(now,today,now,now,id,today).changes;
   if(changed)this.db.prepare(`INSERT INTO narrative_retention(id,scope,last_seen,seen_day,recalls)
    SELECT entry_id,m.scope,m.last_seen_at,m.seen_day,m.recalls FROM memory_segments m JOIN segment_sources s ON m.id=s.segment_id WHERE m.id=?
    ON CONFLICT(id) DO UPDATE SET last_seen=excluded.last_seen,seen_day=excluded.seen_day,recalls=excluded.recalls`).run(id);
   return Boolean(changed);
  });
 }
}

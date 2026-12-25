export const cleanupSchema=`CREATE TABLE IF NOT EXISTS cleanup_jobs(
 job_key TEXT PRIMARY KEY,target_type TEXT NOT NULL,target_id TEXT NOT NULL,step TEXT NOT NULL,
 status TEXT NOT NULL CHECK(status IN ('pending','done','failed')),attempts INTEGER NOT NULL DEFAULT 0,
 next_retry_at INTEGER,last_error TEXT,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL);
 CREATE INDEX IF NOT EXISTS cleanup_jobs_pending ON cleanup_jobs(status,next_retry_at);`;

export function queueCleanup(db,id,at,attached=false,type='source'){
 const table=attached?'revocations.cleanup_jobs':'cleanup_jobs';
 db.prepare(`INSERT INTO ${table}(job_key,target_type,target_id,step,status,created_at,updated_at)
   VALUES(?,?,?,'redact-narrative','pending',?,?)
   ON CONFLICT(job_key) DO UPDATE SET step='redact-narrative',status='pending',attempts=0,
     updated_at=excluded.updated_at WHERE status='done'`).run(type+':'+id,type,id,at,at);
}

const steps=['redact-narrative','rebuild-segments','purge-vectors','invalidate-derived','completed'];
function advance(store,job){
 const {db,segments,policy}=store;
 const source=job.target_id,key=job.job_key;
 switch(job.step){
  case 'redact-narrative':
   store.dialogue?.redactRevoked();
   if(!store.dialogue)store.narrative?.redact();
   if(segments&&store.dialogue)db.prepare(`UPDATE dialogue_messages SET body='' WHERE body<>'' AND event_id IN
     (SELECT event_id FROM narrative_entries WHERE visible_state='revoked' AND quoted_source_id=?)`).run(source);
   break;
  case 'rebuild-segments':
   if(segments){
    const affected=db.prepare(`SELECT segment_id FROM segment_sources WHERE event_id=?
     UNION SELECT s.segment_id FROM narrative_entries e JOIN segment_sources s ON s.entry_id=e.id
     WHERE e.origin_id=? OR e.quoted_source_id=?`).all(source,source,source);
    for(const {segment_id:id} of affected){
     // Keep the affected ids across restarts, even after removing the revoked membership.
     db.prepare("INSERT OR IGNORE INTO derived_sources(kind,target_id,source_id) VALUES('cleanup',?,?)").run(id,key);
     segments.rebuild(id);
    }
   }
   break;
  case 'purge-vectors':{
   const at=store.now();
   const targets=db.prepare(`SELECT 'fact' AS kind,id FROM facts WHERE id=? OR event_id=? OR
     EXISTS(SELECT 1 FROM json_each(source_event_ids) WHERE value=?)`).all(source,source,source);
   if(segments)targets.push(...db.prepare("SELECT 'segment' AS kind,target_id AS id FROM derived_sources WHERE kind='cleanup' AND source_id=?").all(key));
   for(const {kind,id} of targets){
    for(const table of ['memory_embeddings','index_tasks'])
     db.prepare('DELETE FROM '+table+' WHERE target_kind=? AND target_id=?').run(kind,id);
    if(kind==='fact')db.prepare(`UPDATE facts SET text='',quote='',status=CASE WHEN status='superseded' THEN status ELSE 'revoked' END,
      revoked_at=COALESCE(revoked_at,?),index_version=0,embedding_space=NULL,updated_at=? WHERE id=?`).run(at,at,id);
    else segments.enqueue(id);
   }
   store.vectorCache.clear();
   break;
  }
  case 'invalidate-derived':
   if(segments)db.prepare("DELETE FROM derived_sources WHERE source_id=? OR (kind='cleanup' AND source_id=?)").run(source,key);
   if(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='self_growth_exchanges'").get()){
    const cols=new Set(db.prepare('PRAGMA table_info(self_growth_exchanges)').all().map(c=>c.name));
    const cond=['input_id=?','reply_id=?'];
    const args=[source,source];
    if(cols.has('followup_id')){cond.push('followup_id=?');args.push(source);}
    if(cols.has('followup_origin_id')){cond.push('followup_origin_id=?');args.push(source);}
    db.prepare(`DELETE FROM self_growth_exchanges WHERE ${cond.join(' OR ')}`).run(...args);
   }
   store.groupLexicon?.redactRevoked(id=>policy.sourceIsRevoked(id));
   store.personDossiers.invalidateSource(source);
   break;
  default:throw Error('unknown cleanup step');
 }
}

export function runCleanupJobs(store,{limit=32,force=false,fault=store.cleanupFault}={}){
 if(store.cleaning)return 0;
 store.cleaning=true;
 const {journal,db}=store;
 let completed=0;
 try{
  const jobs=journal.prepare(`SELECT * FROM cleanup_jobs WHERE status!='done' AND (? OR next_retry_at IS NULL OR next_retry_at<=?)
     ORDER BY created_at,rowid LIMIT ?`).all(Number(force),store.now(),limit);
  for(const job of jobs){
   try{
    while(job.step!=='completed'){
     fault?.(job.step,job);
     const next=steps[steps.indexOf(job.step)+1];
     store.tx(()=>advance(store,job));
     // Persist the main-file changes first. Journal progress may lag, never lead.
     journal.prepare(`UPDATE cleanup_jobs SET step=?,status=?,last_error=NULL,next_retry_at=NULL,updated_at=?
        WHERE job_key=?`).run(next,next==='completed'?'done':'pending',store.now(),job.job_key);
     job.step=next;
    }
    completed++;
   }catch{
    const now=store.now();
    journal.prepare(`UPDATE cleanup_jobs SET status='failed',attempts=attempts+1,next_retry_at=?,last_error=?,updated_at=?
       WHERE job_key=? AND status!='done'`).run(now+Math.min(300000,1000*2**Math.min(job.attempts,9)),
        'cleanup.'+job.step,now,job.job_key);
   }
  }
  return completed;
 }finally{store.cleaning=false;}
}

import {randomUUID} from 'node:crypto';
import {unit} from './index-storage.js';
export {VectorIndexCache,IndexTargetReader} from './index-storage.js';

export class MemoryIndexer {
 constructor({store,embedding,embeddingHub,space='',batchSize=16,intervalMs=1200,now=store.now,logger=()=>{}}={}){
  Object.assign(this,{store,embedding:embeddingHub??embedding,embeddingHub,space,batchSize,intervalMs,now,logger});
  this.running=false;
  this.paused=store.meta('index_paused')==='1';
  store.indexPaused=this.paused;
  this.stats={runs:0,indexed:0,failed:0,lastAt:null,lastError:null,space:space||null};
  this.started=now();
  this.recentIndexed=[];
  if(this.modelSpace)store.indexSpace=this.modelSpace;
  if(embeddingHub)store.semanticIndexEnabled=embeddingHub.available!==false;
 }
 get modelSpace(){return this.embeddingHub?this.embeddingHub.modelSpace:this.space||this.store.meta('embedding_space')||'default';}
 start(){
  if(this.running)return;
  this.running=true;
  const loop=()=>{
   if(!this.running)return;
   this.tick().catch(()=>{this.stats.lastError='indexer.failed';}).finally(()=>{
    if(this.running){this.timer=setTimeout(loop,this.intervalMs);this.timer.unref?.();}
   });
  };
  loop();
 }
 async idle(){await Promise.all([this.active,this.backfill]);}
 stop(){
  this.running=false;
  this.backfillToken=null;
  clearTimeout(this.timer);
  this.controller?.abort();
  return this.idle();
 }
 pause(){
  this.paused=this.store.indexPaused=true;
  this.store.setMeta('index_paused',1);
  this.controller?.abort();
  this.store.db.exec("UPDATE index_tasks SET status='paused',lease_token=NULL,lease_until=NULL WHERE status IN ('pending','running')");
 }
 resume(){
  this.paused=this.store.indexPaused=false;
  this.store.setMeta('index_paused',0);
  this.store.db.exec("UPDATE index_tasks SET status='pending' WHERE status='paused'");
 }
 retryFailed(){
  this.store.db.prepare("UPDATE index_tasks SET status=?,attempts=0,next_retry_at=NULL,last_error=NULL WHERE status='failed' AND model_space=?")
   .run(this.paused?'paused':'pending',this.modelSpace);
 }
 purgeSpace(modelSpace){
  if(!modelSpace||modelSpace===this.modelSpace)throw new Error('不能清除当前模型空间');
  this.store.tx(()=>{
   for(const table of ['index_tasks','memory_embeddings'])this.store.db.prepare('DELETE FROM '+table+' WHERE model_space=?').run(modelSpace);
   this.store.db.prepare('UPDATE facts SET embedding_space=NULL,index_version=0 WHERE embedding_space=?').run(modelSpace);
  });
  this.store.vectorCache.clear(modelSpace);
 }
 scheduleBackfill(){
  const token=this.backfillToken=Symbol(),modelSpace=this.modelSpace;
  // Walk the snapshot in short transactions. Fresh writes enqueue themselves.
  this.backfill=(async()=>{
   for(const [kind,table] of [['fact','facts'],['segment','memory_segments']]){
    if(kind==='segment'&&!this.store.segments)continue;
    const max=this.store.db.prepare('SELECT max(rowid) n FROM '+table).get().n;
    const page=this.store.db.prepare('SELECT rowid FROM '+table+' WHERE rowid>? AND rowid<=? ORDER BY rowid LIMIT 128');
    let cursor=0;
    while(cursor<max){
     await new Promise(resolve=>setImmediate(resolve));
     if(this.backfillToken!==token||this.paused||modelSpace!==this.modelSpace)return;
     const through=page.all(cursor,max).at(-1)?.rowid;
     if(!through)break;
     this.enqueueBackfill(modelSpace,{page:{kind,cursor,through}});
     cursor=through;
    }
   }
  })().catch(()=>{this.stats.lastError='indexer.backfill-failed';});
  return this.backfill;
 }
 enqueueBackfill(modelSpace=this.modelSpace,{rebuild=false,page=null}={}){
  if(!modelSpace)return 0;
  const {store}=this,{db}=store;
  return store.tx(()=>{
   let count=0;
   for(const [kind,table,revision,where] of [
    ['fact','facts','record_revision',"status='active' AND type IN ('fact','episode')"],
    ['segment','memory_segments','version',"visible_state='active'"]]){
    if((page&&page.kind!==kind)||(kind==='segment'&&!store.segments))continue;
    const missing=['memory_embeddings','index_tasks'].map(t=>`NOT EXISTS(SELECT 1 FROM ${t} v WHERE v.target_kind='${kind}'
      AND v.target_id=x.id AND v.model_space=? AND v.target_revision=x.${revision} AND v.content_hash=x.content_hash)`).join(' AND ');
    const sql='SELECT id FROM '+table+' x WHERE '+where+(rebuild?'':' AND '+missing)+
      (page?' AND x.rowid>? AND x.rowid<=?':'');
    const args=rebuild?[]:[modelSpace,modelSpace];
    if(page)args.push(page.cursor,page.through);
    for(const {id} of db.prepare(sql).all(...args)){
     const target=store.targets.read(kind,id);
     if(!target)continue;
     store.enqueueIndex(kind,id,target.record_revision,target.content_hash,modelSpace);
     count++;
    }
   }
   return count;
  });
 }
 claimBatch({modelSpace=this.modelSpace,limit=this.batchSize,leaseMs=60000}={}){
  if(this.paused||!modelSpace)return [];
  if(!Number.isSafeInteger(limit)||limit<1||!Number.isSafeInteger(leaseMs)||leaseMs<=0)throw TypeError('无效索引租约');
  const now=this.now(),{store}=this,{db}=store;
  return store.tx(()=>{
   db.prepare("UPDATE index_tasks SET status='pending',lease_token=NULL,lease_until=NULL WHERE status='running' AND lease_until<=?").run(now);
   if(modelSpace!=='default'&&(!this.embeddingHub||!this.store.meta('index_default_claimed'))){
    db.prepare("UPDATE OR IGNORE index_tasks SET model_space=? WHERE model_space='default' AND status='pending'").run(modelSpace);
    db.prepare(`DELETE FROM index_tasks AS t WHERE model_space='default' AND status='pending' AND EXISTS(
     SELECT 1 FROM index_tasks n WHERE n.target_id=t.target_id AND n.target_kind=t.target_kind AND n.model_space=?)`).run(modelSpace);
    if(this.embeddingHub)this.store.setMeta('index_default_claimed',1);
   }
   const tasks=db.prepare(`SELECT rowid,* FROM index_tasks WHERE status='pending' AND model_space=?
    AND (next_retry_at IS NULL OR next_retry_at<=?) ORDER BY created_at,rowid LIMIT ?`).all(modelSpace,now,limit);
   const update=db.prepare("UPDATE index_tasks SET status='running',lease_token=?,lease_until=?,updated_at=? WHERE rowid=?");
   for(const task of tasks){
    Object.assign(task,{status:'running',lease_token:randomUUID(),lease_until:now+leaseMs});
    update.run(task.lease_token,task.lease_until,now,task.rowid);
   }
   return tasks;
  });
 }
 tick(){
  if(this.active)return this.active;
  this.active=this.consume().finally(()=>{this.active=null;});
  return this.active;
 }
 async consume(){
  if(this.paused||!this.embedding||this.embeddingHub?.available===false)return;
  const {store}=this,{db}=store,modelSpace=this.modelSpace;
  const tasks=this.claimBatch({modelSpace,limit:Math.min(this.batchSize,this.embedding.maxBatchSize||32)});
  this.stats.runs++;
  const discard=t=>db.prepare('DELETE FROM index_tasks WHERE rowid=? AND lease_token=?').run(t.rowid,t.lease_token);
  const rows=[];
  for(const task of tasks){
   const row=store.targets.read(task.target_kind,task.target_id);
   if(!row||row.content_hash!==task.content_hash||row.record_revision!==task.target_revision)discard(task);
   else rows.push({task,row});
  }
  if(!rows.length)return;
  const controller=this.controller=new AbortController();
  const batchStart=this.now();
  const args=t=>({memoryId:t.target_id,recordRevision:t.target_revision,contentHash:t.content_hash,
   targetKind:t.target_kind,space:modelSpace,taskSpace:modelSpace,leaseToken:t.lease_token,now:this.now()});
  try{
   const result=await this.embedding.embed(rows.map(r=>r.row.text),{purpose:'index',timeoutMs:10000,modelSpace,signal:controller.signal});
   if(controller.signal.aborted||this.modelSpace!==modelSpace){
    for(const {task} of rows)db.prepare("UPDATE index_tasks SET status='pending',lease_token=NULL,lease_until=NULL WHERE lease_token=?").run(task.lease_token);
    return;
   }
   const space=result?.modelSpace||modelSpace;
   const known=db.prepare('SELECT dimension FROM memory_embeddings WHERE model_space=? LIMIT 1').get(space);
   if(known&&known.dimension!==result.dimension)throw Object.assign(Error('向量维度不符'),{code:'embedding.dimension-mismatch'});
   if(((this.embeddingHub||this.space)&&space!==modelSpace)||
     !result?.dimension||this.embeddingHub?.profile?.dimension&&this.embeddingHub.profile.dimension!==result.dimension||
     result.vectors?.length!==rows.length||result.vectors.some(v=>!unit(v,result.dimension)))
    throw Error('invalid embedding');
   const changed=store.tx(()=>{
    let n=0;
    for(const [i,{task}] of rows.entries()){
     if(store.markIndexed({...args(task),space,dimension:result.dimension,vector:result.vectors[i]}))n++;
     else if(task.lease_until>this.now())discard(task);
    }
    if(n){
     store.setMeta('index_generation',randomUUID());
     store.setMeta('embedding_space',space);
    }
    return n;
   });
   const doneAt=this.now();
   this.stats.indexed+=changed;
   if(changed>0){
    this.recentIndexed.push({startedAt:batchStart,at:doneAt,count:changed});
    const cutoff=doneAt-300000;
    while(this.recentIndexed.length&&this.recentIndexed[0].at<cutoff)this.recentIndexed.shift();
   }
   Object.assign(this.stats,{space,lastAt:doneAt,lastError:null});
  }catch(error){
   const released=controller.signal.aborted||this.modelSpace!==modelSpace;
   for(const {task} of rows){
    if(released)db.prepare("UPDATE index_tasks SET status='pending',lease_token=NULL,lease_until=NULL WHERE lease_token=?").run(task.lease_token);
    else store.failIndexTask({...args(task),error:error?.code});
   }
   if(!released){
    this.stats.failed+=rows.length;
    this.stats.lastError=/^embedding\.http-\d{3}$/.test(error?.code)?error.code:'embedding.failed';
   }
  }finally{if(this.controller===controller)this.controller=null;}
 }
 progress(){
  const {db}=this.store,modelSpace=this.modelSpace;
  const counts={pending:0,running:0,failed:0,paused:0};
  for(const r of db.prepare('SELECT status,count(*) n FROM index_tasks WHERE model_space=? GROUP BY status').all(modelSpace))counts[r.status]=r.n;
  const spaces=db.prepare(`SELECT model_space AS modelSpace,count(*) AS ready,max(created_at) AS lastAt FROM memory_embeddings
    GROUP BY model_space UNION ALL SELECT DISTINCT model_space,0,NULL FROM index_tasks WHERE model_space NOT IN(SELECT model_space FROM memory_embeddings)`).all();
  const current=spaces.find(s=>s.modelSpace===modelSpace);
  const latestFailure=db.prepare('SELECT last_error FROM index_tasks WHERE model_space=? AND last_error IS NOT NULL ORDER BY updated_at DESC LIMIT 1').get(modelSpace);
  const activeVectors=db.prepare(`SELECT count(*) AS n FROM memory_embeddings v WHERE model_space=? AND (
   (target_kind='fact' AND EXISTS(SELECT 1 FROM facts f WHERE f.id=v.target_id AND f.status='active'
    AND f.content_hash=v.content_hash AND f.record_revision=v.target_revision))
   ${this.store.segments?"OR (target_kind='segment' AND EXISTS(SELECT 1 FROM memory_segments m WHERE m.id=v.target_id AND m.visible_state='active' AND m.content_hash=v.content_hash AND m.version=v.target_revision))":''})`).get(modelSpace).n;
  const at=this.now();
  const winStart=at-300000;
  this.recentIndexed=this.recentIndexed.filter(item=>item.at>=winStart);
  let ratePerMin=0;
  if(this.recentIndexed.length){
   const sum=this.recentIndexed.reduce((acc,item)=>acc+item.count,0);
   const earliest=Math.min(this.recentIndexed[0].startedAt,this.recentIndexed[0].at);
   ratePerMin=Math.round(sum*60000/Math.max(1000,at-earliest));
  }
  let totalTargets=0;
  for(const {id} of db.prepare("SELECT id FROM facts WHERE status='active' AND type IN ('fact','episode')").iterate())
   if(this.store.targets.read('fact',id))totalTargets++;
  if(this.store.segments){
   for(const {id} of db.prepare("SELECT id FROM memory_segments WHERE visible_state='active'").iterate())
    if(this.store.targets.read('segment',id))totalTargets++;
  }
  return {...counts,ready:activeVectors,totalTargets,modelSpace,lastAt:current?.lastAt??null,lastError:this.stats.lastError??(latestFailure?'embedding.failed':null),
   ratePerMin,etaSec:ratePerMin?Math.ceil(counts.pending*60/ratePerMin):null,spaces};
 }
 status(){
  const pending=this.store.db.prepare("SELECT count(*) n FROM index_tasks WHERE status='pending' AND model_space=?").get(this.modelSpace).n;
  return {...this.stats,pending,running:this.running,busy:Boolean(this.active),paused:this.paused};
 }
}

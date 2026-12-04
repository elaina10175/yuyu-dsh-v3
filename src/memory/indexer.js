import {randomUUID} from 'node:crypto';

/**
 * 单写索引器：同一时刻只有一个循环在消费 index_tasks；失败退避、迟到任务丢弃、
 * 编码成功后才把事实的 index_version 指到对应版本。零条有效记忆也是合法状态。
 */
export class MemoryIndexer {
 constructor({store,embedding,space='',batchSize=8,intervalMs=1200,now=Date.now,logger=()=>{}}={}){
  Object.assign(this,{store,embedding,space,batchSize,intervalMs,now,logger});
  this.running=false;this.timer=null;this.busy=false;this.stats={runs:0,indexed:0,failed:0,lastAt:null,lastError:null,space:space||null};
 }
 start(){
  if(this.running)return;
  this.running=true;
  const loop=()=>{
   if(!this.running)return;
   this.active=this.tick().catch(error=>{this.stats.lastError=error?.code??'indexer.failed';}).finally(()=>{
    if(this.running){this.timer=setTimeout(loop,this.intervalMs);this.timer.unref?.();}
   });
  };
  loop();
 }
 stop(){
  this.running=false;
  if(this.timer)clearTimeout(this.timer);
  this.timer=null;
  return this.active;
 }
 async tick(){
  if(this.busy||!this.store||!this.embedding)return;this.busy=true;
  try{
   this.store.discardStaleTasks();
   const tasks=this.store.pendingIndexTasks({limit:Math.max(1,Math.min(32,this.batchSize))});
   this.stats.runs++;this.stats.lastAt=this.now();
   if(!tasks.length)return;
   const rows=[];
   for(const task of tasks){
    const row=this.store.db.prepare('SELECT id,text,content_hash,record_revision,status FROM facts WHERE id=?').get(task.memory_id);
    if(!row||row.status!=='active'||row.content_hash!==task.content_hash||row.record_revision!==task.record_revision){
     this.store.db.prepare('DELETE FROM index_tasks WHERE memory_id=?').run(task.memory_id);continue;
    }
    rows.push({task,row});
   }
   if(!rows.length)return;
   let embedded=null,error=null;
   try{embedded=await this.embedding.embed(rows.map(item=>item.row.text),{timeoutMs:10000});}
   catch(caught){error=caught;}
   if(error||!embedded||embedded.vectors?.length!==rows.length){
    for(const {task} of rows)this.store.failIndexTask({memoryId:task.memory_id,recordRevision:task.record_revision,contentHash:task.content_hash,error:error?.code??'embedding.bad-response'});
    this.stats.failed+=rows.length;this.stats.lastError=error?.code??'embedding.bad-response';
    return;
   }
   const space=this.space||embedded.modelSpace||'default';
   let changed=0;
   for(let i=0;i<rows.length;i++){
    const {task,row}=rows[i];const vector=embedded.vectors[i]||[];
    if(!Array.isArray(vector)||vector.length!==embedded.dimension||!embedded.dimension){
     this.store.failIndexTask({memoryId:task.memory_id,recordRevision:task.record_revision,contentHash:task.content_hash,error:'embedding.dimension-mismatch'});this.stats.failed++;continue;
    }
    if(this.store.markIndexed({memoryId:task.memory_id,recordRevision:task.record_revision,contentHash:task.content_hash,space,dimension:embedded.dimension,vector}))changed++;
   }
   if(changed){
    this.store.setMeta('index_generation',randomUUID());
    this.store.setMeta('embedding_space',space);
    this.stats.indexed+=changed;this.stats.space=space;
   }
  }finally{this.busy=false;}
 }
 status(){
  let pending=null;
  try{pending=this.store.db.prepare("SELECT count(*) count FROM index_tasks WHERE status='pending'").get()?.count??0;}catch{}
  return{...this.stats,pending,running:this.running,busy:this.busy};
 }
}

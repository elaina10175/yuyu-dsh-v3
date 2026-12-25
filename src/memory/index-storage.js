const HIGH_RISK_CREDENTIALS=/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----|(?<![a-z0-9])(?:sk-[a-z0-9_-]{8,}|AIza[0-9A-Za-z_-]{16,})|(?<![a-z0-9])Bearer\s+[A-Za-z0-9._~+/=-]{8,}|(?<![a-z0-9])(?:SESSDATA|bili_jct|ac_time_value)\s*[:=]\s*\S+|(?<![a-z0-9])(?:api[_-]?key|password|passwd|secret|cookie)\s*[:=]\s*\S+/iu;

export const unsafeForEmbedding=value=>{
  if(typeof value!=='string')return false;
  const normalized=value.normalize('NFKC').replace(/\p{Cf}/gu,'');
  return HIGH_RISK_CREDENTIALS.test(normalized);
};

export function migrateIndex(db) {
  const legacy = [];
  for (const table of ['memory_embeddings','index_tasks']) {
    const columns = new Set(db.prepare('PRAGMA table_info('+table+')').all().map(r=>r.name));
    if (columns.size && (!columns.has('target_kind') || !columns.has('model_space'))) {
      db.exec('ALTER TABLE '+table+' RENAME TO old_'+table);
      legacy.push(table);
    }
  }
  db.exec(`CREATE TABLE IF NOT EXISTS index_tasks(
    target_kind TEXT NOT NULL, target_id TEXT NOT NULL, model_space TEXT NOT NULL,
    target_revision INTEGER NOT NULL, content_hash TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('pending','running','failed','paused')),
    lease_token TEXT, lease_until INTEGER, attempts INTEGER NOT NULL DEFAULT 0, next_retry_at INTEGER,
    last_error TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
    PRIMARY KEY(target_kind,target_id,model_space));
    CREATE TABLE IF NOT EXISTS memory_embeddings(
    target_kind TEXT NOT NULL,target_id TEXT NOT NULL,model_space TEXT NOT NULL,
    content_hash TEXT NOT NULL,target_revision INTEGER NOT NULL,dimension INTEGER NOT NULL,
    vector BLOB NOT NULL,created_at INTEGER NOT NULL,PRIMARY KEY(target_kind,target_id,model_space));`);
  if (legacy.includes('memory_embeddings')) {
    const insert=db.prepare("INSERT OR REPLACE INTO memory_embeddings VALUES ('fact',?,?,?,?,?,?,?)");
    for (const r of db.prepare(`SELECT e.* FROM old_memory_embeddings e JOIN facts f ON f.id=e.memory_id
      AND f.status='active' AND f.content_hash=e.content_hash AND f.record_revision=e.record_revision
      WHERE trim(e.space)<>'' AND length(e.vector)=4*e.dimension AND e.dimension>0
      AND NOT EXISTS(SELECT 1 FROM revocations.revocations r WHERE r.fact_id=f.id OR (r.scope=f.scope AND r.fingerprint=f.fingerprint))
      ORDER BY e.created_at`).iterate()) {
      if (decode(r.vector,r.dimension)) insert.run(r.memory_id,r.space,r.content_hash,r.record_revision,r.dimension,r.vector,r.created_at);
    }
  }
  if (legacy.includes('index_tasks')) {
    const space=db.prepare('PRAGMA table_info(old_index_tasks)').all().some(c=>c.name==='space')?"nullif(space,''),":"";
    db.exec(`INSERT OR IGNORE INTO index_tasks(target_kind,target_id,model_space,target_revision,content_hash,status,
      attempts,next_retry_at,created_at,updated_at)
      SELECT 'fact',memory_id,coalesce(${space}(SELECT nullif(value,'') FROM settings WHERE key='embedding_space'),'default'),
      record_revision,content_hash,CASE WHEN status IN ('failed','paused') THEN status ELSE 'pending' END,
      attempts,next_attempt_at,created_at,updated_at FROM old_index_tasks`);
  }
  for(const table of legacy)db.exec('DROP TABLE old_'+table);
  db.exec(`CREATE INDEX IF NOT EXISTS embedding_by_space ON memory_embeddings(model_space,content_hash);
    CREATE INDEX IF NOT EXISTS index_due ON index_tasks(model_space,status,next_retry_at,created_at);`);
}

export function unit(vector,dimension=vector?.length) {
  if (!Number.isSafeInteger(dimension)||dimension<=0||dimension>65536||dimension!==vector?.length) return null;
  let norm=0;
  for(const x of vector) {
    if (!Number.isFinite(x)||!Number.isFinite(Math.fround(x))) return null;
    norm+=Math.fround(x)**2;
  }
  if (!norm) return null;
  const scale=Math.sqrt(norm);
  return Float32Array.from(vector,x=>x/scale);
}
function decode(blob,dimension) {
  return blob instanceof Uint8Array && blob.byteLength===4*dimension ?
    unit(new Float32Array(Uint8Array.from(blob).buffer),dimension) : null;
}

export class VectorIndexCache {
  spaces=new Map();
  constructor(db){this.db=db;}
  clear(space){if(space)this.spaces.delete(space);else this.spaces.clear();}
  set(space,kind,id,revision,hash,vector){
    if(!this.spaces.has(space))this.spaces.set(space,new Map());
    this.spaces.get(space).set(kind+':'+id,{revision,hash,vector});
  }
  get(space,kind,id,revision,hash){
    const cached=this.spaces.get(space)?.get(kind+':'+id);
    if(cached && cached.revision===revision && cached.hash===hash)return cached.vector;
    this.read??=this.db.prepare(`SELECT vector,dimension FROM memory_embeddings
      WHERE target_kind=? AND target_id=? AND model_space=? AND target_revision=? AND content_hash=?`);
    const row=this.read.get(kind,id,space,revision,hash);
    const vector=row&&decode(row.vector,row.dimension);
    if(vector)this.set(space,kind,id,revision,hash,vector);
    return vector;
  }
}

export class IndexTargetReader {
  constructor(store){this.store=store;this.db=store.db;}
  read(kind,id,{mode}={}){
    const {store,db}=this;
    const effectiveMode=mode??store.embeddingMode??'cloud';
    if(kind==='fact'){
      this.fact??=db.prepare("SELECT * FROM facts WHERE id=? AND status='active' AND type IN ('fact','episode')");
      const row=this.fact.get(id);
      if(!row||(effectiveMode==='cloud'&&row.sensitive)||!row.text||unsafeForEmbedding(row.text)||unsafeForEmbedding(row.quote)||
         /diary|credential|work/i.test(row.source_kind)||!store.factIsLive(row))return null;
      return row;
    }
    if(kind!=='segment'||!store.segments)return null;
    const row=store.segments.get(id);
    if(!row||!row.summary_text||unsafeForEmbedding(row.summary_text))return null;
    const entries=store.segments.entries(id);
    if(!store.segments.live(entries)||entries.some(e=>unsafeForEmbedding(e.text)))return null;
    return {...row,text:row.summary_text,record_revision:row.version};
  }
}

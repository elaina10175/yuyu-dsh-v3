import {DatabaseSync,backup} from 'node:sqlite';
import {existsSync} from 'node:fs';
import {createHash,randomUUID} from 'node:crypto';
import path from 'node:path';
import {initGrowthSchema} from './growth.js';
import {initGroupLexiconSchema} from './group-lexicon.js';
import {initPersonDossierSchema,PersonDossierStore} from './person-dossier.js';
import {PersonRelationsStore} from './person-relations.js';
import {migrateIndex,VectorIndexCache,IndexTargetReader,unit} from './index-storage.js';
import {cleanupSchema,runCleanupJobs} from './cleanup.js';
const adminLive=`NOT EXISTS(SELECT 1 FROM revocations.revocations r WHERE r.fact_id=f.id
 OR (r.scope=f.scope AND r.fingerprint=f.fingerprint))`;
const normalized=file=>process.platform==='win32'?path.resolve(file).toLowerCase():path.resolve(file);
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const text=value=>{if(typeof value!=='string'||!value.trim()||value.length>8000)throw new TypeError('需要有界非空文字');return value.trim();};
const scopeOf=s=>{if(!s||!['private','group','desktop','dsh'].includes(s.chatType))throw new TypeError('需要可信会话范围');return [text(s.accountId),s.chatType,text(s.chatId)];};
const normalizeFact=value=>value.normalize('NFKC').replace(/\s+/gu,' ').trim();
const fingerprint=(scope,subject,value)=>hash([scope,subject,normalizeFact(value)]);
const parseIds=value=>{try{const parsed=JSON.parse(value||'[]');return Array.isArray(parsed)?parsed.map(String):[];}catch{return[];}};
const vectorBlob=vector=>Buffer.from(Float32Array.from(vector).buffer);
// 「别告诉别人」类内容：只在来源会话里注入，不随人物档案跨群走。
const SECRET=/(?:别|不要|不能|不许)(?:告诉|说给|讲给|传出去)|保密|(?<![a-z0-9])keep\s+it\s+secret(?![a-z0-9])|偷偷说|仅本会话/iu;

export class MemoryWriteRejected extends Error {}

// 记录/索引列清单集中在这里：任何 INSERT 都显式列名，不再依赖建表时的列顺序。
const FACT_COLUMNS=[
 'id','scope','subject','text','fingerprint','event_id','source_hash','quote','said_at','created_at','expires_at',
 'status','source_key','replaces','type','character_id','platform','account_id','chat_type','chat_id','source_kind',
 'source_event_ids','occurred_at','valid_from','valid_to','revoked_at','content_hash','embedding_space','index_version',
 'importance','updated_at','operation_id','visibility','derived_from','record_revision','about','sensitive'
];

/** 领域存储，不直接注册全局工具。scope 和 evidence 由可信宿主绑定。 */
export class MemoryStore {
 #afterCommit=null;

 constructor(file,journalFile,{now=Date.now,characterId='yuyu',platform='wechat'}={}){
  if(normalized(file)===normalized(journalFile)||file===':memory:'||journalFile===':memory:')throw new Error('主库和撤销日志必须是不同的持久文件');
  if(existsSync(file)&&!existsSync(journalFile))throw new Error('现有记忆库缺少撤销日志，拒绝恢复');
  this.now=now;this.characterId=text(characterId);this.platform=text(platform);
  // 成长记事与事实撤销联动由 GrowthJournal 注册；存储层只发出通知。
  this.onFactRevoked=null;
  if(existsSync(file)){
   const probe=new DatabaseSync(file,{readOnly:true});
   try{this.checkBinding(probe);}finally{probe.close();}
  }
  this.files=[normalized(file),normalized(journalFile)];this.journal=new DatabaseSync(journalFile);
  try{
   this.journal.exec(cleanupSchema);
   this.journal.exec(`PRAGMA journal_mode=WAL;PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS meta(version INTEGER PRIMARY KEY,journal_id TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS revocations(fact_id TEXT PRIMARY KEY,scope TEXT NOT NULL,fingerprint TEXT NOT NULL,reason TEXT NOT NULL,at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS revoked_content ON revocations(scope,fingerprint);`);
   if(!this.journal.prepare('SELECT 1 FROM meta').get())this.journal.prepare('INSERT INTO meta VALUES (1,?)').run(randomUUID());
   const versions=this.journal.prepare('SELECT * FROM meta').all();
   if(versions.length!==1||versions[0].version!==1)throw new Error('撤销日志版本无效');
   this.db=new DatabaseSync(file);
   this.db.exec(`PRAGMA journal_mode=WAL;PRAGMA synchronous=FULL;PRAGMA foreign_keys=ON;`);
   this.db.prepare('ATTACH DATABASE ? AS revocations').run(journalFile);
   this.db.exec('BEGIN IMMEDIATE');
   this.checkBinding(this.db);
   this.db.exec(`
    CREATE TABLE IF NOT EXISTS meta(version INTEGER PRIMARY KEY,journal_id TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS facts(id TEXT PRIMARY KEY,scope TEXT NOT NULL,subject TEXT NOT NULL,text TEXT NOT NULL,fingerprint TEXT NOT NULL,
     event_id TEXT NOT NULL,source_hash TEXT NOT NULL,quote TEXT NOT NULL,said_at INTEGER NOT NULL,created_at INTEGER NOT NULL,expires_at INTEGER,
     status TEXT NOT NULL,source_key TEXT UNIQUE NOT NULL,replaces TEXT REFERENCES facts(id));
    CREATE INDEX IF NOT EXISTS visible_facts ON facts(scope,status,created_at);
    CREATE TABLE IF NOT EXISTS imports(batch_id TEXT PRIMARY KEY,source_hash TEXT NOT NULL,state TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS archive(batch_id TEXT NOT NULL REFERENCES imports(batch_id),ordinal INTEGER NOT NULL,source_id TEXT NOT NULL,
     category TEXT NOT NULL,payload TEXT NOT NULL,PRIMARY KEY(batch_id,ordinal));
    CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS fact_relations(
      from_id TEXT NOT NULL REFERENCES facts(id) ON DELETE CASCADE,to_id TEXT NOT NULL REFERENCES facts(id) ON DELETE CASCADE,
      relation TEXT NOT NULL CHECK(relation IN ('supersedes','temporary_override','conflict')),effective_at INTEGER NOT NULL,
      until_at INTEGER,evidence_id TEXT,created_at INTEGER NOT NULL,PRIMARY KEY(from_id,to_id,relation));
    CREATE INDEX IF NOT EXISTS fact_relations_to ON fact_relations(to_id,relation,until_at);
    CREATE TABLE IF NOT EXISTS recall_events(id INTEGER PRIMARY KEY AUTOINCREMENT,at INTEGER NOT NULL,session_id TEXT,query_hash TEXT,scope TEXT,
     adopted TEXT NOT NULL,candidates INTEGER NOT NULL,ms INTEGER NOT NULL,degraded TEXT,generation TEXT);
    CREATE INDEX IF NOT EXISTS recall_recent ON recall_events(at);
    CREATE TABLE IF NOT EXISTS episode_pending(command_id TEXT PRIMARY KEY,event_id TEXT NOT NULL,account_id TEXT NOT NULL,
     chat_id TEXT NOT NULL,subject_id TEXT NOT NULL,user_text TEXT NOT NULL,assistant_text TEXT NOT NULL,
     assistant_message_id TEXT,occurred_at INTEGER NOT NULL,confirmed_at INTEGER NOT NULL,
     state TEXT NOT NULL DEFAULT 'pending',episode_id TEXT,created_at INTEGER NOT NULL,chat_type TEXT NOT NULL DEFAULT 'private');
    CREATE INDEX IF NOT EXISTS episode_pending_chat ON episode_pending(state,chat_id,confirmed_at);
    CREATE TABLE IF NOT EXISTS people(uid TEXT PRIMARY KEY,name TEXT,nickname TEXT,first_seen_at INTEGER NOT NULL,
     last_seen_at INTEGER NOT NULL,count INTEGER NOT NULL DEFAULT 0,chats TEXT NOT NULL DEFAULT '[]',updated_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS person_notes(id INTEGER PRIMARY KEY AUTOINCREMENT,uid TEXT NOT NULL,text TEXT NOT NULL,
     kind TEXT NOT NULL DEFAULT 'note',created_at INTEGER NOT NULL,UNIQUE(uid,text));
    CREATE INDEX IF NOT EXISTS person_notes_uid ON person_notes(uid,created_at);`);
   // 旧库的 episode_pending 没有 chat_type（建表早于群经历），按列存在性补一列，默认按私聊处理。
   const episodeColumns=new Set(this.db.prepare('PRAGMA table_info(episode_pending)').all().map(row=>row.name));
   if(!episodeColumns.has('chat_type'))this.db.exec("ALTER TABLE episode_pending ADD COLUMN chat_type TEXT NOT NULL DEFAULT 'private'");
   const meta=this.db.prepare('SELECT * FROM meta').all();
   if(!meta.length)this.db.prepare('INSERT INTO meta VALUES (1,?)').run(versions[0].journal_id);
   else if(meta.length!==1||meta[0].version!==1||meta[0].journal_id!==versions[0].journal_id)throw new Error('记忆库与撤销日志不匹配');
   
   this.db.function('normalize_fact',{deterministic:true},normalizeFact);
   this.migrate();
   migrateIndex(this.db);
   this.vectorCache=new VectorIndexCache(this.db);
   this.targets=new IndexTargetReader(this);
   this.db.exec('COMMIT');
   initGrowthSchema(this.db);
   initGroupLexiconSchema(this.db);
   initPersonDossierSchema(this.db);
   this.personDossiers=new PersonDossierStore(this.db,{now:this.now,
    identity:()=>this.policy?.identity,sourceRevoked:id=>this.policy?.sourceIsRevoked?.(id),
    onChanged:()=>this.afterCommit(()=>this.policy?.invalidate?.('dossier.changed'))});
   this.personRelations=new PersonRelationsStore(this.db,{now:this.now,sourceRevoked:id=>this.policy?.sourceIsRevoked?.(id)});
   if(this.db.prepare('PRAGMA quick_check').get().quick_check!=='ok'||this.journal.prepare('PRAGMA quick_check').get().quick_check!=='ok')throw new Error('记忆存储校验失败');
  }catch(error){if(this.db?.isTransaction)this.db.exec('ROLLBACK');this.db?.close();this.journal.close();throw error;}
 }
 // v1 只有 14 个基础列。这里按列存在性补齐，再回填可信范围/版本/索引字段，绝不删旧数据。
 checkBinding(db){
  if(!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='settings'").get())return;
  const get=key=>db.prepare('SELECT value FROM settings WHERE key=?').get(key)?.value;
  const character=get('character_id'),platform=get('platform');
  if(character!==undefined&&character!==this.characterId)throw new Error('记忆库属于其他角色，拒绝挂载');
  if(platform!==undefined&&platform!==this.platform)throw new Error('记忆库属于其他平台，拒绝挂载');
 }
 migrate(){
  return this.tx(()=>{
  this.checkBinding(this.db);
  const columns=new Set(this.db.prepare('PRAGMA table_info(facts)').all().map(row=>row.name));
  const additions={
   type:"TEXT NOT NULL DEFAULT 'fact'",character_id:"TEXT NOT NULL DEFAULT 'yuyu'",platform:"TEXT NOT NULL DEFAULT 'wechat'",
   account_id:'TEXT',chat_type:'TEXT',chat_id:'TEXT',source_kind:"TEXT NOT NULL DEFAULT 'message'",source_event_ids:'TEXT',
   occurred_at:'INTEGER',valid_from:'INTEGER',valid_to:'INTEGER',revoked_at:'INTEGER',content_hash:'TEXT',
   embedding_space:'TEXT',index_version:'INTEGER NOT NULL DEFAULT 0',importance:'INTEGER NOT NULL DEFAULT 50',
   updated_at:'INTEGER',operation_id:'TEXT',visibility:"TEXT NOT NULL DEFAULT 'private'",derived_from:'TEXT',
   record_revision:'INTEGER NOT NULL DEFAULT 1',about:'TEXT',sensitive:'INTEGER NOT NULL DEFAULT 0'
  };
  for(const [name,definition] of Object.entries(additions))if(!columns.has(name))this.db.exec(`ALTER TABLE facts ADD COLUMN ${name} ${definition}`);
  this.db.exec(`UPDATE facts SET account_id=json_extract(scope,'$[0]'),chat_type=json_extract(scope,'$[1]'),chat_id=json_extract(scope,'$[2]')
    WHERE account_id IS NULL;
   UPDATE facts SET occurred_at=COALESCE(occurred_at,said_at),valid_from=COALESCE(valid_from,created_at),updated_at=COALESCE(updated_at,created_at),
    content_hash=COALESCE(content_hash,fingerprint),record_revision=COALESCE(record_revision,1),
    source_event_ids=COALESCE(source_event_ids,json_array(event_id)),
    importance=CASE WHEN importance IS NULL OR importance=50 THEN CASE WHEN status='active' THEN 70 ELSE 30 END ELSE importance END;
   CREATE INDEX IF NOT EXISTS facts_scope_live ON facts(scope,status,type,updated_at);
   CREATE INDEX IF NOT EXISTS facts_visible_range ON facts(character_id,platform,status);
   UPDATE settings SET value=value WHERE 0;`);
  const get=key=>this.db.prepare('SELECT value FROM settings WHERE key=?').get(key)?.value;
  const set=(key,value)=>this.db.prepare('INSERT INTO settings(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key,String(value));
  if(!get('character_id'))set('character_id',this.characterId);
  if(!get('platform'))set('platform',this.platform);
  set('schema_version',2);
  if(!get('index_generation'))set('index_generation',randomUUID());
  });
 }
 tx(fn){
  const nested=this.db.isTransaction;
  this.db.exec(nested?'SAVEPOINT memory_write':'BEGIN IMMEDIATE');
  if(!nested)this.#afterCommit=[];
  const callbackCount=this.#afterCommit?.length??0;
  let result;
  try{
   result=fn();
   this.db.exec(nested?'RELEASE memory_write':'COMMIT');
  }catch(error){
   if(nested)this.#afterCommit?.splice(callbackCount);
   else this.#afterCommit=null;
   if(this.db.isTransaction)this.db.exec(nested?'ROLLBACK TO memory_write; RELEASE memory_write':'ROLLBACK');
   throw error;
  }
  if(!nested){
   const callbacks=this.#afterCommit;
   this.#afterCommit=null;
   for(const callback of callbacks)callback();
  }
  return result;
 }
 afterCommit(callback){
  // 外层由 tx 管理时，等主库提交并释放附加库的写锁后再通知。
  if(this.#afterCommit)this.#afterCommit.push(callback);
  else if(!this.db.isTransaction)callback();
 }
 meta(key){return this.db.prepare('SELECT value FROM settings WHERE key=?').get(String(key))?.value??null;}
 setMeta(key,value){this.db.prepare('INSERT INTO settings(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(String(key),String(value));}
 // 句柄只捕获可信范围，不接受模型在单次调用中另填账号、群或人物。
 bind(principal,evidence){
  if(principal?.chatType==='desktop'&&!this.policy?.isTrustedDesktop(principal))throw new Error('桌宠会话缺少可信安装身份');
  const scope=JSON.stringify(scopeOf(principal)),subject=text(principal.senderId);
  if(principal.chatType==='private'&&principal.chatId!==subject)throw new Error('私聊发送人身份不匹配');
  const source=evidence?Object.freeze({...evidence}):null;
  const store=this;
  const live=id=>store.db.prepare(`SELECT f.* FROM facts f WHERE f.id=? AND f.scope=? AND f.status IN ('active','candidate')
   AND (f.expires_at IS NULL OR f.expires_at>?) AND NOT EXISTS(SELECT 1 FROM revocations.revocations r WHERE r.fact_id=f.id OR (r.scope=f.scope AND r.fingerprint=f.fingerprint))`).get(id,scope,store.now());
  const readable=row=>!store.policy||!principal.destination||
   store.policy.authorizeMemoryRead(principal.destination,row);
  const get=id=>{const row=live(text(id));return row&&readable(row)?store.public(row):null;};
  const enqueue=(id,revision,contentHash)=>store.enqueueIndex('fact',id,revision,contentHash);
  const insert=(value,quote,status,replaces=null,opts={})=>{
   value=text(value);quote=text(quote);
   if(!source||source.kind!=='admitted-message'||!source.eventId||typeof source.text!=='string'||!source.text.includes(quote)||!Number.isSafeInteger(source.sentAt)||source.sentAt<0)throw new MemoryWriteRejected('缺少已准入原消息及精确引文');
   const fp=fingerprint(scope,subject,value),sourceKey=hash([scope,subject,source.eventId,value]);
   if(store.journal.prepare('SELECT 1 FROM revocations WHERE scope=? AND fingerprint=?').get(scope,fp))throw new MemoryWriteRejected('内容已撤销，不能由导入或重复提炼恢复');
   const id='fact:'+hash([scope,sourceKey]);
   const existing=store.db.prepare('SELECT * FROM facts WHERE source_key=?').get(sourceKey);
   if(existing){
    const sameEvidence=existing.source_hash===hash(source.text)&&existing.quote===quote&&existing.replaces===replaces;
    // 明确命令先把同一来源保存成 active；模型随后再走候选工具时，返回已保存的事实，
    // 不要因为状态从 candidate 期望不同而抛「证据冲突」并诱发反复重试。
    if(sameEvidence&&(existing.status===status||(status==='candidate'&&existing.status==='active')))return store.public(existing);
    throw new Error('同一来源的记忆状态或证据冲突');
   }
   const at=store.now(),type=opts.type??'fact',sourceKind=opts.sourceKind??(status==='active'?'explicit':'inference');
   const sourceIds=Array.isArray(opts.sourceEventIds)&&opts.sourceEventIds.length?opts.sourceEventIds:[source.eventId];
   const values={id,scope,subject,text:value,fingerprint:fp,event_id:source.eventId,source_hash:hash(source.text),quote,said_at:source.sentAt,
    created_at:at,expires_at:null,status,source_key:sourceKey,replaces,type,character_id:store.characterId,platform:principal.chatType==='desktop'?'coopanion':principal.chatType==='dsh'?'dsh':store.platform,
    account_id:principal.accountId,chat_type:principal.chatType,chat_id:principal.chatId,source_kind:sourceKind,
    source_event_ids:JSON.stringify(sourceIds),occurred_at:Number.isSafeInteger(opts.occurredAt)?opts.occurredAt:source.sentAt,
    valid_from:at,valid_to:null,revoked_at:null,content_hash:fp,embedding_space:null,index_version:0,
    importance:Number.isSafeInteger(opts.importance)?opts.importance:status==='active'?70:30,updated_at:at,
    operation_id:opts.operationId??null,visibility:principal.chatType==='group'?'group':'private',derived_from:opts.derivedFrom?JSON.stringify(opts.derivedFrom):null,record_revision:1,
    // about：这条记忆是关于谁的（人物档案按它聚合）；episode 是"一段对话"，不归属到某个人。
    // sensitive：说过"别告诉别人"的内容，只在来源会话注入，不进跨会话的全局池。
    about:type==='episode'?null:(opts.about===null?null:(opts.about??subject)),
    sensitive:opts.sensitive===true||SECRET.test(value)||SECRET.test(source.text)?1:0};
   store.db.prepare(`INSERT INTO facts(${FACT_COLUMNS.join(',')}) VALUES(${FACT_COLUMNS.map(()=>'?').join(',')})`).run(...FACT_COLUMNS.map(key=>values[key]));
   if(store.semanticIndexEnabled!==false&&status==='active'&&['fact','episode'].includes(type))enqueue(id,1,fp);
   return store.public(live(id));
  };
  const revoke=(row,reason)=>{
   // 先持久撤销；即使主库更新失败，所有读取仍通过外部日志拒绝这条事实。
   store.recordRevocation(row,reason);
   store.db.prepare('UPDATE facts SET status=?,revoked_at=?,updated_at=? WHERE id=? AND scope=?').run(reason==='corrected'?'superseded':'revoked',store.now(),store.now(),row.id,scope);
   store.db.prepare("DELETE FROM index_tasks WHERE target_kind='fact' AND target_id=?").run(row.id);
   try{store.onFactRevoked?.(row.id,reason);}catch{}
   store.policy?.memoryRevoked(reason);
  };
  return Object.freeze({
   get,
   recent({limit=8,maxCharacters=1600}={}){
    if(!Number.isSafeInteger(limit)||limit<1||limit>20||!Number.isSafeInteger(maxCharacters)||maxCharacters<1||maxCharacters>8000)throw new TypeError('召回预算无效');
    // 每轮固定注入只放当前事实；旧事（episode）走语义召回，避免一条长经历挤掉所有事实。
    const rows=store.db.prepare(`SELECT f.* FROM facts f WHERE scope=? AND status='active' AND type='fact' AND (expires_at IS NULL OR expires_at>?)
     AND NOT EXISTS(SELECT 1 FROM revocations.revocations r WHERE r.fact_id=f.id OR(r.scope=f.scope AND r.fingerprint=f.fingerprint)) ORDER BY created_at DESC,id LIMIT ?`).all(scope,store.now(),limit);
    let remaining=maxCharacters;return rows.filter(row=>readable(row)&&store.factEffectiveness(row.id).effective).flatMap(row=>{const item=store.public(row),size=JSON.stringify(item).length;if(size>remaining)return[];remaining-=size;return[item];});
   },
   // 保留旧的子串接口给现有工具/测试；混合召回在 retrieval.js 里走 recall()，两者共用同一可信范围。
   search(query,{limit=8,maxCharacters=1600}={}){
    query=text(query);if(!Number.isSafeInteger(limit)||limit<1||limit>20||!Number.isSafeInteger(maxCharacters)||maxCharacters<1||maxCharacters>8000)throw new TypeError('召回预算无效');
    const rows=store.db.prepare(`SELECT f.* FROM facts f WHERE scope=? AND status='active' AND instr(text,?)>0
     AND (expires_at IS NULL OR expires_at>?) AND NOT EXISTS(SELECT 1 FROM revocations.revocations r WHERE r.fact_id=f.id OR(r.scope=f.scope AND r.fingerprint=f.fingerprint))
     ORDER BY created_at DESC,id LIMIT ?`).all(scope,query,store.now(),limit);
    let remaining=maxCharacters;return rows.filter(row=>readable(row)&&store.factEffectiveness(row.id).effective).flatMap(row=>{const item=store.public(row),size=JSON.stringify(item).length;if(size>remaining)return[];remaining-=size;return[item];});
   },
   // 管理员在控制台写入的内容记为 operator，不伪装成用户原话。
  operator(value,quote,{replaces=null}={}){return store.tx(()=>insert(value,quote,'active',replaces,{importance:80,sourceKind:'operator'}));},
  candidate(value,quote){return store.tx(()=>insert(value,quote,'candidate',null,{sourceKind:'inference'}));},
  confirmedPreference(quote,ids){
    return store.tx(()=>insert(quote,quote,'active',null,{importance:70,sourceKind:'confirmed-preference',sourceEventIds:ids}));
  },
   // 仅确定格式的用户记忆命令可直接激活；模型摘要与推断一律候选。
   rememberExplicit(){
    const matched=source?.text.match(/^记住(?:并共享)?[：:]\s*(\S[\s\S]*)$/u);
    if(!matched)throw new Error('原消息不是明确记忆命令');
    return store.tx(()=>insert(matched[1],matched[1],'active',null,{importance:80,sourceKind:'explicit'}));
   },
   // 来源清楚的共同经历可以直接成为 episode，但不会自动升级成永久事实。
   episode(value,quote,{eventIds=[],occurredAt,importance=45,sourceKind='episode'}={}){
    return store.tx(()=>{
     if(sourceKind==='group-observer-episode'){
      const ids=JSON.stringify([...new Set(eventIds)].sort());
      const prior=store.db.prepare(`SELECT * FROM facts
       WHERE scope=? AND type='episode' AND source_kind=? AND text=?`).all(scope,sourceKind,text(value))
       .find(row=>JSON.stringify([...new Set(parseIds(row.source_event_ids))].sort())===ids);
      if(prior)return{...store.public(prior),duplicate:true};
     }
     return insert(value,quote,'active',null,{type:'episode',sourceKind,sourceEventIds:eventIds,occurredAt,importance});
    });
   },
   correctExplicit(id,duplicates=[]){
    const match=source?.text.match(/^更正[：:]\s*(.*?)\s*=>\s*(\S[\s\S]*)$/u);
    const row=store.db.prepare('SELECT * FROM facts WHERE id=? AND scope=? AND subject=?').get(text(id),scope,subject);
    if(!match||!row||normalizeFact(row.text)!==normalizeFact(match[1]))throw new Error('明确更正命令与原事实不匹配');
    const value=text(match[2]);
    const rows=[row,...duplicates.map(item=>live(item.id))];
    if(rows.some(item=>!item||item.subject!==subject||item.fingerprint!==row.fingerprint))throw new Error('更正来源不匹配');
    return store.commitCorrection(rows,()=>insert(value,value,'active',row.id,{importance:75,sourceKind:'correction'}));
   },
   replaceExplicit(row,destination){
    const match=source?.text.match(/^更正[：:]\s*(\S.*?)\s*=>\s*(\S[\s\S]*)$/u);
    if(!match||!row||normalizeFact(match[1])!==normalizeFact(row.text)||!store.policy?.canModify(destination,row))
     throw new Error('明确更正命令与原事实不匹配');
    const value=text(match[2]);
    return store.tx(()=>insert(value,value,'active',row.id,{importance:75,sourceKind:'correction'}));
   },
   forget(id){
    id=text(id);const row=store.db.prepare('SELECT * FROM facts WHERE id=? AND scope=?').get(id,scope);
    if(!row||row.subject!==subject)throw new Error('记忆不存在或当前发送人无权撤销');
    if(!store.journal.prepare('SELECT 1 FROM revocations WHERE fact_id=?').get(id))revoke(row,'forgotten');
    return{revoked:true,contextResetRequired:true};
   },
   correct(id,value,quote){
    const row=live(text(id));if(!row||row.subject!==subject)throw new Error('记忆不存在或当前发送人无权更正');
    value=text(value);if(fingerprint(scope,subject,value)===row.fingerprint)throw new Error('更正内容不能与旧内容相同');
    // 更正仅为候选；旧事实先停止召回，避免模型推断升级为核验事实。
    return store.commitCorrection([row],()=>insert(value,quote,'candidate',row.id,{sourceKind:'inference'}));
   },
  });
 }
 public(row){return{id:row.id,memoryId:row.id,recordRevision:row.record_revision??1,type:row.type??'fact',characterId:row.character_id??this.characterId,
  platform:row.platform??this.platform,accountId:row.account_id??null,chatType:row.chat_type??null,chatId:row.chat_id??null,
  subjectId:row.subject,text:row.text,status:row.status,sourceKind:row.source_kind??null,sourceEventId:row.event_id,
  sourceEventIds:parseIds(row.source_event_ids),quote:row.quote,saidAt:row.said_at,occurredAt:row.occurred_at??row.said_at,
  createdAt:row.created_at,validFrom:row.valid_from??row.created_at,validTo:row.valid_to??null,revokedAt:row.revoked_at??null,
  replaces:row.replaces,importance:row.importance??50,updatedAt:row.updated_at??row.created_at,indexVersion:row.index_version??0,
  embeddingSpace:row.embedding_space??null,contentHash:row.content_hash??row.fingerprint,visibility:row.visibility??'private',
  about:row.about??null,sensitive:row.sensitive===1};}
 // —— 人物档案（跨群/私聊共享，只记"这个人是谁、我知道他什么"，不存对话细节）——
 /**
  * 记一次"见到这个人"：更新名字、出现次数、出现过的会话。
  * 名字只作为展示用；uid 才是身份，改名不会把档案拆成两个人。
  */
 seePerson({uid,name=null,nickname=null,chatKey=null,preferNickname=false}={}){
  uid=text(uid);const at=this.now();
  const row=this.db.prepare('SELECT * FROM people WHERE uid=?').get(uid);
  const chats=new Set(parseIds(row?.chats));
  if(chatKey)chats.add(String(chatKey));
  const list=[...chats].slice(-100);
  const nextName=name&&String(name).trim()?String(name).trim().slice(0,60):null;
  const nextNick=nickname&&String(nickname).trim()?String(nickname).trim().slice(0,60):null;
  const nickSql=preferNickname?'COALESCE(?,nickname)':'COALESCE(NULLIF(nickname,\'\'),?,nickname)';
  if(row)this.db.prepare(`UPDATE people SET name=COALESCE(?,name),nickname=${nickSql},last_seen_at=?,count=count+1,chats=?,updated_at=? WHERE uid=?`)
   .run(nextName,nextNick,at,JSON.stringify(list),at,uid);
  else this.db.prepare('INSERT INTO people(uid,name,nickname,first_seen_at,last_seen_at,count,chats,updated_at) VALUES (?,?,?,?,?,1,?,?)')
   .run(uid,nextName,nextNick,at,at,JSON.stringify(list),at);
  return this.person(uid)??null;
 }
 person(uid){const row=this.db.prepare('SELECT * FROM people WHERE uid=?').get(String(uid));return row?this.personPublic(row):null;}
 personPublic(row){const remark=this.personDossiers?.remarkOf(row.uid)??null;
  return{uid:row.uid,name:row.name??null,nickname:row.nickname??null,displayName:remark||row.nickname||row.name||null,
  remark,canonicalUid:this.personDossiers?.canonicalUid(row.uid)??row.uid,
  firstSeenAt:row.first_seen_at,lastSeenAt:row.last_seen_at,count:row.count,chats:parseIds(row.chats)};}
 // 备注属于主档，微信昵称仍按账号保留。
 personLabel(uid){const row=this.db.prepare('SELECT nickname,name FROM people WHERE uid=?').get(String(uid));return this.personDossiers?.remarkOf(uid)||row?.nickname||row?.name||null;}
 /** 仅回填或按需覆盖已建档人物名，不新建行、不增加互动计数。 */
 syncPersonNames(entries=[],{overwrite=false}={}){
  const pairs=[];
  for(const entry of entries??[]){
   const [uid,raw]=Array.isArray(entry)?entry:[entry?.uid,entry?.name];
   if(typeof uid!=='string'||!uid||typeof raw!=='string')continue;
   const clean=raw.replace(/\s+/gu,' ').trim().slice(0,60);
   if(clean&&clean!==uid)pairs.push([clean,uid]);
  }
  if(!pairs.length)return 0;
  const sql=overwrite
   ?"UPDATE people SET nickname=? WHERE uid=? AND COALESCE(nickname,'')!=?"
   :"UPDATE people SET nickname=? WHERE uid=? AND (nickname IS NULL OR nickname='')";
  const stmt=this.db.prepare(sql);
  let updated=0;
  this.tx(()=>{
   for(const [clean,uid]of pairs)updated+=(overwrite?stmt.run(clean,uid,clean):stmt.run(clean,uid)).changes;
  });
  return updated;
 }
 addPersonNote(uid,note,{kind='note'}={}){
  uid=text(uid);note=text(note).slice(0,200);
  try{this.db.prepare('INSERT INTO person_notes(uid,text,kind,created_at) VALUES (?,?,?,?)').run(uid,note,kind,this.now());}catch(error){if(!String(error?.message??'').includes('UNIQUE'))throw error;}
  // 每人只留最新 6 条，和鲸鲸一致：再多也是噪音。
  this.db.prepare(`DELETE FROM person_notes WHERE uid=? AND id NOT IN (SELECT id FROM person_notes WHERE uid=? ORDER BY created_at DESC,id DESC LIMIT 6)`).run(uid,uid);
  this.policy?.invalidate('person.changed');
  return this.personNotes(uid);
 }
 personNotes(uid,{limit=6}={}){return this.db.prepare('SELECT id,text,kind,created_at FROM person_notes WHERE uid=? ORDER BY created_at DESC,id DESC LIMIT ?').all(String(uid),Math.max(1,Math.min(20,limit)));}
 /** 人物卡的"我知道的"：关于此人的事实（不含私密、不含 episode），供面板与注入复用。 */
 personFacts(uid,{limit=5}={}){return this.globalFacts(null,{about:String(uid),limit}).slice(0,limit);}
 removePersonNote(uid,id){
  const removed=this.db.prepare('DELETE FROM person_notes WHERE uid=? AND id=?').run(String(uid),Number(id)).changes>0;
  if(removed)this.policy?.invalidate('person.changed');
  return removed;
 }
 /** 人物卡：人格印象 + 偏好 + 没聊完的事，给当前说话人用。 */
 personCard(uid){
  const person=this.person(uid);if(!person)return{trait:[],pref:[],thread:[],person:null};
  const notes=this.personNotes(uid,{limit:6}).map(row=>({text:row.text,kind:row.kind}));
  return{person,trait:notes.filter(n=>n.kind==='trait').map(n=>n.text),
   pref:notes.filter(n=>n.kind==='pref').map(n=>n.text),thread:notes.filter(n=>n.kind==='thread').map(n=>n.text),
   notes:notes.map(n=>n.text)};
 }
 /**
  * 全局可见的事实：关于某人的事实跨会话共享，但——
  * ① episode（一段对话）只在本会话；② sensitive 只在来源会话。
  * sessionScope 传来源会话的 scope JSON（JSON.stringify([accountId,chatType,chatId])）。
  */
 globalFacts(sessionScope,{about=null,limit=200}={}){
  const at=this.now();
  const clause=sessionScope
   ?`f.type='fact' AND (f.sensitive=0 OR f.scope=?)`
   :`f.type='fact' AND f.sensitive=0`;
  const args=sessionScope?[sessionScope,at]:[at];
  const rows=this.db.prepare(`SELECT f.*,e.vector AS vector,e.dimension AS dimension,e.model_space AS space FROM facts f
    LEFT JOIN memory_embeddings e ON e.target_kind='fact' AND e.target_id=f.id AND e.model_space=f.embedding_space AND e.content_hash=f.content_hash AND e.target_revision=f.record_revision
    WHERE f.status='active' AND ${clause}
    AND (f.expires_at IS NULL OR f.expires_at>?)
    AND NOT EXISTS(SELECT 1 FROM revocations.revocations r WHERE r.fact_id=f.id OR(r.scope=f.scope AND r.fingerprint=f.fingerprint))
    ORDER BY f.importance DESC,f.updated_at DESC LIMIT ?`).all(...args,limit);
  return rows.filter(row=>(!about||row.about===about)&&this.factEffectiveness(row.id,at).effective);
 }
 *policyCandidates({scope=null,about=null,text=null}={}){
  const rows=this.db.prepare(`SELECT f.*,e.vector,e.dimension,e.model_space AS space FROM facts f
   LEFT JOIN memory_embeddings e ON e.target_kind='fact' AND e.target_id=f.id AND e.model_space=f.embedding_space AND e.content_hash=f.content_hash AND e.target_revision=f.record_revision
   WHERE f.status='active' AND f.type IN ('fact','episode') AND (? IS NULL OR f.scope=?) AND (? IS NULL OR f.about=?)
    AND (? IS NULL OR instr(f.text,?)>0) AND (f.expires_at IS NULL OR f.expires_at>?)
    AND NOT EXISTS(SELECT 1 FROM revocations.revocations r WHERE r.fact_id=f.id OR(r.scope=f.scope AND r.fingerprint=f.fingerprint))
   ORDER BY f.importance DESC,f.updated_at DESC,f.id`).iterate(scope,scope,about,about,text,text,this.now());
  for(const row of rows)if(this.factEffectiveness(row.id).effective)yield row;
 }
 // —— 索引任务（单写者 indexer 使用；模型侧不可见） ——
 runCleanupJobs(options){return runCleanupJobs(this,options);}
 factIsLive(row,now=this.now()){
  if(!row||row.status!=='active'||row.revoked_at!=null||row.valid_from>now||
    [row.expires_at,row.valid_to].some(v=>v!=null&&v<=now))return false;
  if(this.policy)return this.policy.isActive(row,now);
  return !this.journal.prepare('SELECT 1 FROM revocations WHERE fact_id=? OR (scope=? AND fingerprint=?)').get(row.id,row.scope,row.fingerprint);
 }
 recordFactRelation({fromId,toId,relation,effectiveAt=this.now(),untilAt=null,evidenceId=null}){
  if(fromId===toId||!Number.isSafeInteger(effectiveAt)||(untilAt!=null&&(!Number.isSafeInteger(untilAt)||untilAt<=effectiveAt)))
   throw new TypeError('无效事实关系');
  this.db.prepare(`INSERT INTO fact_relations VALUES(?,?,?,?,?,?,?) ON CONFLICT(from_id,to_id,relation)
   DO UPDATE SET effective_at=excluded.effective_at,until_at=excluded.until_at,evidence_id=excluded.evidence_id`)
   .run(fromId,toId,relation,effectiveAt,untilAt,evidenceId,this.now());
  this.afterCommit(()=>this.policy?.invalidate('memory.relation-changed'));
 }
 factEffectiveness(factId,now=this.now(),destination=null){
  this.effectRow??=this.db.prepare('SELECT * FROM facts WHERE id=?');
  const row=this.effectRow.get(factId);
  const active=this.factIsLive(row,now);
  let superseded=false,overridden=false,conflicted=false;
  this.relations??=this.db.prepare(`SELECT r.relation AS rel_kind,r.until_at AS rel_until_at,r.evidence_id AS rel_evidence_id,f.*
   FROM fact_relations r JOIN facts f
   ON f.id=CASE WHEN r.to_id=?1 THEN r.from_id ELSE r.to_id END
   WHERE (r.to_id=?1 OR (r.from_id=?1 AND r.relation='conflict')) AND r.effective_at<=?2`);
  if(active)for(const rel of this.relations.all({'1':factId,'2':now})){
   if(!this.factIsLive(rel,now)||this.policy?.sourceIsRevoked(rel.rel_evidence_id))continue;
   if(destination&&this.policy&&!this.policy.authorizeMemoryRead(destination,rel))continue;
   if(rel.rel_kind==='supersedes')superseded=true;
   else if(rel.rel_until_at==null||rel.rel_until_at>now){
    if(rel.rel_kind==='conflict')conflicted=true;
    else overridden=true;
   }
  }
  return {active,effective:active&&!superseded&&!overridden&&!conflicted,superseded,overridden,conflicted};
 }
 enqueueIndex(kind,id,revision,hash,space=this.indexSpace||this.meta('embedding_space')||'default'){
  const at=this.now();
  this.db.prepare(`INSERT INTO index_tasks(target_kind,target_id,model_space,target_revision,content_hash,status,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(target_kind,target_id,model_space) DO UPDATE SET
    target_revision=excluded.target_revision,content_hash=excluded.content_hash,status=excluded.status,attempts=0,
    lease_token=NULL,lease_until=NULL,next_retry_at=NULL,last_error=NULL,updated_at=excluded.updated_at`)
    .run(kind,id,space,revision,hash,this.indexPaused?'paused':'pending',at,at);
 }
 pendingIndexTasks({limit=20,modelSpace=null}={}){
  return this.db.prepare(`SELECT *,target_id AS memory_id,target_revision AS record_revision,next_retry_at AS next_attempt_at
   FROM index_tasks WHERE status='pending' AND (next_retry_at IS NULL OR next_retry_at<=?) AND (? IS NULL OR model_space=?)
   ORDER BY created_at,target_id LIMIT ?`).all(this.now(),modelSpace,modelSpace,limit).filter(t=>{
    const row=this.targets.read(t.target_kind,t.target_id);
    return row?.content_hash===t.content_hash&&row.record_revision===t.target_revision;
   });
 }
 cleanupStaleIndexTasks(){
  this.db.exec(`DELETE FROM index_tasks AS t WHERE
    (target_kind='fact' AND NOT EXISTS(SELECT 1 FROM facts f WHERE f.id=t.target_id AND f.status='active'
     AND f.content_hash=t.content_hash AND f.record_revision=t.target_revision))`);
  if(this.segments)this.db.exec(`DELETE FROM index_tasks AS t WHERE target_kind='segment' AND NOT EXISTS(
   SELECT 1 FROM memory_segments m WHERE m.id=t.target_id AND m.visible_state='active'
    AND m.content_hash=t.content_hash AND m.version=t.target_revision)`);
 }
 markIndexed({memoryId,recordRevision,contentHash,space,dimension,vector,targetKind='fact',leaseToken=null,taskSpace=space,now=this.now()}){
  const normalized=unit(vector,dimension);
  if(!normalized||typeof space!=='string'||!space.trim()||leaseToken&&taskSpace!==space&&taskSpace!=='default')return false;
  return this.tx(()=>{
   const key=[targetKind,memoryId,taskSpace,recordRevision,contentHash];
   const match='target_kind=? AND target_id=? AND model_space=? AND target_revision=? AND content_hash=?';
   const task=this.db.prepare('SELECT * FROM index_tasks WHERE '+match).get(...key);
   if(leaseToken && (task?.lease_token!==leaseToken||task.status!=='running'||task.lease_until<=now))return false;
   if(!leaseToken && task?.lease_token)return false;
   const row=this.targets.read(targetKind,memoryId);
   if(!row||row.content_hash!==contentHash||row.record_revision!==recordRevision)return false;
   const prior=this.db.prepare('SELECT dimension FROM memory_embeddings WHERE model_space=? LIMIT 1').get(space);
   if(prior&&prior.dimension!==dimension)return false;
   this.db.prepare(`INSERT OR REPLACE INTO memory_embeddings VALUES (?,?,?,?,?,?,?,?)`)
    .run(targetKind,memoryId,space,contentHash,recordRevision,dimension,vectorBlob(vector),now);
   if(targetKind==='fact')this.db.prepare('UPDATE facts SET index_version=?,embedding_space=?,updated_at=? WHERE id=?').run(recordRevision,space,now,memoryId);
   this.db.prepare('DELETE FROM index_tasks WHERE '+match).run(...key);
   if(!leaseToken&&!task)this.db.prepare("DELETE FROM index_tasks WHERE target_kind=? AND target_id=? AND model_space='default' AND target_revision=? AND content_hash=? AND lease_token IS NULL").run(targetKind,memoryId,recordRevision,contentHash);
   this.afterCommit(()=>this.vectorCache.set(space,targetKind,memoryId,recordRevision,contentHash,normalized));
   return true;
  });
 }
 failIndexTask({memoryId,recordRevision,contentHash,error,targetKind='fact',space=this.indexSpace||'default',leaseToken=null,now=this.now()}){
  this.db.prepare(`UPDATE index_tasks SET attempts=attempts+1,status=CASE WHEN attempts+1>=5 THEN 'failed' ELSE 'pending' END,
   next_retry_at=?+min(60000,1000*(1<<min(6,attempts))),last_error=?,updated_at=?,lease_token=NULL,lease_until=NULL
   WHERE target_kind=? AND target_id=? AND model_space=? AND target_revision=? AND content_hash=? AND lease_token IS ?`)
   .run(now,/^embedding\.(?:http-\d{3}|timeout|bad-response|dimension-mismatch|service-down)$/.test(error)?error:'embedding.failed',
    now,targetKind,memoryId,space,recordRevision,contentHash,leaseToken);
 }
 discardStaleTasks(){this.cleanupStaleIndexTasks();}
 // —— 管理员/诊断检索与统计 ——
 activeForRecall(scope,{limit=500}={}){
  return this.db.prepare(`SELECT f.*,e.vector AS vector,e.dimension AS dimension,e.model_space AS space FROM facts f
   LEFT JOIN memory_embeddings e ON e.target_kind='fact' AND e.target_id=f.id AND e.model_space=f.embedding_space AND e.content_hash=f.content_hash AND e.target_revision=f.record_revision
   WHERE f.scope=? AND f.status='active' AND f.type IN ('fact','episode') AND (f.expires_at IS NULL OR f.expires_at>?)
    AND NOT EXISTS(SELECT 1 FROM revocations.revocations r WHERE r.fact_id=f.id OR(r.scope=f.scope AND r.fingerprint=f.fingerprint))
   ORDER BY f.importance DESC,f.updated_at DESC LIMIT ?`).all(scope,this.now(),limit).filter(row=>this.factEffectiveness(row.id).effective);
 }
 lexicalForRecall(scope,query,{limit=200}={}){
  return this.db.prepare(`SELECT f.* FROM facts f WHERE f.scope=? AND f.status='active' AND f.type IN ('fact','episode') AND instr(f.text,?)>0
   AND (f.expires_at IS NULL OR f.expires_at>?) AND NOT EXISTS(SELECT 1 FROM revocations.revocations r WHERE r.fact_id=f.id OR(r.scope=f.scope AND r.fingerprint=f.fingerprint))
   ORDER BY f.importance DESC,f.updated_at DESC LIMIT ?`).all(scope,String(query),this.now(),limit).filter(row=>this.factEffectiveness(row.id).effective);
 }
 adminSearch(query,{limit=50,scopes=null,platforms=null}={}){
  const q=String(query??'').trim();
  const max=Math.max(1,Math.min(200,Number(limit)||50));
  const where=["f.status IN ('active','candidate')",adminLive];
  const args=[];
  if(q){where.push('instr(f.text,?)>0');args.push(q);}
  if(scopes!=null||platforms!=null){
   const scopeList=Array.isArray(scopes)?[...new Set(scopes.map(s=>String(s??'')).filter(Boolean))]:[];
   const platformList=Array.isArray(platforms)?[...new Set(platforms.map(p=>String(p??'')).filter(Boolean))]:[];
   if(!scopeList.length&&!platformList.length)return [];
   if(scopeList.length&&platformList.length){
    where.push('(f.scope IN (SELECT value FROM json_each(?)) OR f.platform IN (SELECT value FROM json_each(?)))');
    args.push(JSON.stringify(scopeList),JSON.stringify(platformList));
   }else if(scopeList.length){
    where.push('f.scope IN (SELECT value FROM json_each(?))');
    args.push(JSON.stringify(scopeList));
   }else{
    where.push('f.platform IN (SELECT value FROM json_each(?))');
    args.push(JSON.stringify(platformList));
   }
  }
  const rows=this.db.prepare(`SELECT f.*,e.vector AS vector,e.dimension AS dimension FROM facts f
    LEFT JOIN memory_embeddings e ON e.target_kind='fact' AND e.target_id=f.id AND e.model_space=f.embedding_space AND e.content_hash=f.content_hash AND e.target_revision=f.record_revision
    WHERE ${where.join(' AND ')} ORDER BY f.updated_at DESC LIMIT ?`).all(...args,max);
  return rows.map(row=>this.public(row));
 }
 // —— 管理员操作（只经本机面板鉴权；不伪装成用户命令） ——
 adminItem(row){
  const item=this.public(row);
  if(!['revoked','superseded'].includes(item.status)){
   const revoked=this.db.prepare('SELECT reason FROM revocations.revocations WHERE fact_id=? OR (scope=? AND fingerprint=?)').get(row.id,row.scope,row.fingerprint);
   if(revoked)item.status=revoked.reason==='corrected'?'superseded':'revoked';
  }
  if(item.status==='revoked'||item.status==='superseded')item.text=item.quote=item.status==='revoked'?'[已遗忘]':'[已更正替代]';
  return item;
 }
 adminGet(id){
  const row=this.db.prepare('SELECT * FROM facts WHERE id=?').get(String(id));
  return row?this.adminItem(row):null;
 }
 adminList(scope,{limit=100,includeRevoked=false}={}){
  const rows=this.db.prepare(`SELECT * FROM facts f WHERE scope=? ${includeRevoked===true?'':"AND status IN ('active','candidate') AND "+adminLive} ORDER BY updated_at DESC,id LIMIT ?`).all(String(scope),Math.max(1,Math.min(500,Number(limit)||100)));
  return rows.map(row=>includeRevoked===true?this.adminItem(row):this.public(row));
 }
 adminRevoke(id,reason='forgotten'){
  const row=this.db.prepare('SELECT * FROM facts WHERE id=?').get(String(id));
  if(!row)throw new Error('记忆不存在');
  this.recordRevocation(row,reason);
  const at=this.now();
  this.db.prepare('UPDATE facts SET status=?,revoked_at=?,updated_at=? WHERE id=?').run(reason==='corrected'?'superseded':'revoked',at,at,row.id);
  this.db.prepare("DELETE FROM index_tasks WHERE target_kind='fact' AND target_id=?").run(row.id);
  try{this.onFactRevoked?.(row.id,reason);}catch{}
  this.policy?.memoryRevoked(reason);
  // 遗忘回执仅附来源元数据，不重新返回已遗忘的正文和引文。
  return{revoked:true,id:row.id,scope:row.scope,status:'revoked',updatedAt:at,
    platform:row.platform,chatType:row.chat_type,chatId:row.chat_id,visibility:row.visibility,
    sourceKind:row.source_kind,replaces:row.replaces};
 }
 recordRevocation(row,reason){
  if(this.policy)this.policy.recordRevocation(row,reason,this.now());
  else this.journal.prepare('INSERT OR IGNORE INTO revocations VALUES (?,?,?,?,?)').run(row.id,row.scope,row.fingerprint,reason,this.now());
 }
 commitCorrection(rows,write){
  return this.tx(()=>{
   const next=write();
   this.policy?.inheritAudience(rows,next);
   for(const row of rows){
    if(row.id===next.id)throw new Error('更正不能替代自身');
    const revokedFingerprint=row.fingerprint===next.contentHash?'':row.fingerprint;
    const at=this.now();
    this.db.prepare('INSERT INTO revocations.revocations VALUES (?,?,?,?,?)').run(row.id,row.scope,revokedFingerprint,'corrected',at);
    this.policy?.recordCorrectionSources(row,at);
    this.db.prepare("UPDATE facts SET status='superseded',revoked_at=?,updated_at=? WHERE id=?").run(at,at,row.id);
    this.db.prepare("DELETE FROM index_tasks WHERE target_kind='fact' AND target_id=?").run(row.id);
    this.afterCommit(()=>{try{this.onFactRevoked?.(row.id,'corrected');}catch{}});
   }
   this.afterCommit(()=>this.policy?.memoryRevoked('corrected'));
   return next;
  });
 }
 adminCorrect(id,value,quote){
  const row=this.db.prepare('SELECT * FROM facts WHERE id=?').get(String(id));
  if(!row)throw new Error('记忆不存在');
  const principal={accountId:row.account_id,chatType:row.chat_type,chatId:row.chat_id,senderId:row.subject};
  if(row.chat_type==='desktop'){
   const destination=this.policy?.registeredDesktop(row.account_id,row.subject);
   if(!destination)throw new Error('桌宠身份未经登记');
   principal.destination=destination;
  }
  const evidence={kind:'admitted-message',eventId:'operator:'+randomUUID(),text:quote,sentAt:this.now()};
  const siblings=this.db.prepare(`SELECT * FROM facts f WHERE scope=? AND subject=? AND id<>?
   AND normalize_fact(text)=normalize_fact(?) AND status IN ('active','candidate')
   AND ${adminLive}`).all(row.scope,row.subject,row.id,row.text);
  return this.commitCorrection([row,...siblings],()=>this.bind(principal,evidence).operator(value,quote,{replaces:id}));
 }
 correctFromEvidence(row,evidence,destination,duplicates=[]){
  const sourceScope={accountId:row.account_id,chatType:row.chat_type,chatId:row.chat_id,senderId:row.subject};
  if(row.chat_type==='desktop')sourceScope.destination=this.policy.registeredDesktop(row.account_id,row.subject);
  if(duplicates.some(item=>normalizeFact(item.text)!==normalizeFact(row.text)||!this.policy.canModify(destination,item)))throw new Error('更正来源不匹配');
  return this.commitCorrection([row,...duplicates],()=>this.bind(sourceScope,evidence).replaceExplicit(row,destination));
 }
 recordRecall({sessionId,queryHash,scope,adopted,candidates,ms,degraded,generation}){
  const at=this.now();
  this.db.prepare('INSERT INTO recall_events(at,session_id,query_hash,scope,adopted,candidates,ms,degraded,generation) VALUES (?,?,?,?,?,?,?,?,?)')
   .run(at,sessionId??null,queryHash??null,scope??null,JSON.stringify(adopted??[]),candidates??0,ms??0,degraded??null,generation??null);
  this.db.prepare('DELETE FROM recall_events WHERE id<(SELECT COALESCE(MAX(id),0)-500 FROM recall_events)').run();
 }
 // —— 自动经历暂存：先记已确认的轮次（私聊或群），空闲/攒够后再合成 episode ——
 stageEpisode({commandId,eventId,accountId,chatId,chatType='private',subjectId,userText,assistantText,assistantMessageId=null,occurredAt,confirmedAt}){
  const at=this.now();
  return this.db.prepare(`INSERT OR IGNORE INTO episode_pending(command_id,event_id,account_id,chat_id,subject_id,
    user_text,assistant_text,assistant_message_id,occurred_at,confirmed_at,state,episode_id,created_at,chat_type)
    VALUES (?,?,?,?,?,?,?,?,?,?,'pending',NULL,?,?)`).run(
    text(commandId),text(eventId),text(accountId),text(chatId),text(subjectId),text(userText),text(assistantText),
    assistantMessageId==null?null:text(assistantMessageId),Number(occurredAt),Number(confirmedAt),at,
    chatType==='group'?'group':'private').changes;
 }
 lastPendingEpisodeText(chatId){
  return this.db.prepare("SELECT user_text FROM episode_pending WHERE chat_id=? AND state='pending' ORDER BY confirmed_at DESC,rowid DESC LIMIT 1").get(text(chatId))?.user_text??null;
 }
 pendingEpisodeChats(){
  return this.db.prepare(`SELECT chat_id,COUNT(*) count,MAX(confirmed_at) last_at FROM episode_pending
    WHERE state='pending' GROUP BY chat_id ORDER BY last_at`).all();
 }
 pendingEpisodes(chatId,{limit=8}={}){
  return this.db.prepare(`SELECT * FROM episode_pending WHERE chat_id=? AND state='pending'
    ORDER BY confirmed_at,rowid LIMIT ?`).all(text(chatId),Math.max(1,Math.min(30,Number(limit)||8)));
 }
 markEpisodesFlushed(ids,episodeId){
  const list=[...new Set((ids??[]).map(text).filter(Boolean))].slice(0,50);
  if(!list.length)return 0;
  return this.tx(()=>{
   const update=this.db.prepare("UPDATE episode_pending SET state='flushed',episode_id=? WHERE command_id=? AND state='pending'");
   let changes=0;
   for(const id of list)changes+=update.run(text(episodeId),id).changes;
   return changes;
  });
 }
 episodeStats(){
  const rows=this.db.prepare('SELECT state,COUNT(*) count FROM episode_pending GROUP BY state').all();
  return Object.fromEntries(rows.map(row=>[row.state,row.count]));
 }
 diagnostics(){
  const counts=this.db.prepare('SELECT status,type,count(*) count FROM facts GROUP BY status,type').all();
  const tasks=this.db.prepare('SELECT status,count(*) count FROM index_tasks GROUP BY status').all();
  const embeddings=this.db.prepare('SELECT model_space AS space,count(*) count FROM memory_embeddings GROUP BY model_space').all();
  const last=this.db.prepare('SELECT at,adopted,candidates,ms,degraded,generation FROM recall_events ORDER BY id DESC LIMIT 1').get();
  const growth=this.db.prepare('SELECT stage,count(*) count FROM growth_entries GROUP BY stage').all();
  const legacyRows=this.db.prepare(`SELECT a.batch_id,a.category,count(*) count FROM archive a
    JOIN imports i USING(batch_id) WHERE i.state!='withdrawn' GROUP BY a.batch_id,a.category`).all();
  let legacyMigration=null;
  if(legacyRows.length){
   const batches=new Set();
   const categories={invalidated:0,pending:0,unmapped:0};
   let total=0;
   for(const row of legacyRows){
    batches.add(row.batch_id);
    const n=Number(row.count??0);
    total+=n;
    categories[row.category]=(categories[row.category]??0)+n;
   }
   const latestRow=this.db.prepare("SELECT batch_id FROM imports WHERE state!='withdrawn' ORDER BY rowid DESC LIMIT 1").get();
   legacyMigration={batches:batches.size,latestBatchId:latestRow?.batch_id??null,total,categories};
  }
  return{characterId:this.characterId,platform:this.platform,schemaVersion:Number(this.meta('schema_version')??0),indexGeneration:this.meta('index_generation'),
   counts,tasks,embeddings,growth,legacyMigration,lastRecall:last?{...last,adopted:parseIds(last.adopted)}:null};
 }
 stageLegacy({batchId,sourceSha256,records}){
  batchId=text(batchId);if(!/^[a-f0-9]{64}$/.test(sourceSha256)||!Array.isArray(records)||records.length>10000)throw new TypeError('迁移批次无效');
  const payload=JSON.stringify(records),digest=hash(payload);
  return this.tx(()=>{
   const prior=this.db.prepare('SELECT * FROM imports WHERE batch_id=?').get(batchId);
   if(prior){if(prior.source_hash!==sourceSha256+':'+digest)throw new Error('迁移批次内容冲突');return{duplicate:true,active:0,state:prior.state};}
   this.db.prepare('INSERT INTO imports VALUES (?, ?, ?)').run(batchId,sourceSha256+':'+digest,'staged');
   records.forEach((row,i)=>{if(!['invalidated','pending','unmapped'].includes(row.category))throw new Error('旧资料未经核验不能激活');this.db.prepare('INSERT INTO archive VALUES (?,?,?,?,?)').run(batchId,i,String(row.sourceId??''),row.category,JSON.stringify(row));});
   return{duplicate:false,staged:records.length,active:0};
  });
 }
 rollbackImport(batchId){this.db.prepare("UPDATE imports SET state='withdrawn' WHERE batch_id=?").run(text(batchId));return{withdrawn:true};}
 async backup(file){if(this.files.includes(normalized(file)))throw new Error('备份不能覆盖活动库或撤销日志');await backup(this.db,file);}
 close(){this.db.close();this.journal.close();}
}

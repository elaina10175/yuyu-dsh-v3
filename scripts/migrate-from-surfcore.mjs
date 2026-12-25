import { DatabaseSync } from 'node:sqlite';
import { createHash,randomUUID } from 'node:crypto';
import { copyFileSync,cpSync,existsSync,lstatSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,
  realpathSync,renameSync,rmdirSync,rmSync,unlinkSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { parseArgs } from 'node:util';
import { PersonaStore,PERSONA_SCENES,validateMaterials } from '../src/agent/persona-store.js';
import { writeFileDurableAtomicSync } from '../src/host/atomic-file.js';
import { MemoryStore } from '../src/memory/store.js';
import { NarrativeStore,normalizeDialogue } from '../src/memory/narrative-store.js';
import { IdentityService } from '../src/core/identity.js';
import { MemoryPolicy } from '../src/core/policy.js';
import { createWorkStore } from '../src/memory/work-store.js';
import { BiliActionLedger } from '../extensions/bilibili/storage.js';
import { detectLegacySurfcoreActivity } from '../extensions/bilibili/scheduler.js';

const join=path.join;
const assets=['memory','persona','embedding'];
const BILI_RUNTIME_FILES=[
  'proactive-bili-dynamics.json',
  'proactive-bili-share.json',
  'bili-public-interests.json',
  'wechat-bili-alignments.json',
  'bili-feed-cache.json',
];
const BILI_MANIFEST_CAPS=['events','panels','platforms','proactive','routes','storage','tokenUsage','tools'];
const isPrivateDmFile=rel=>/^dm-.*\.json$/iu.test(path.basename(rel));
const read=file=>readFileSync(file,'utf8').replace(/^\uFEFF/u,'');
const json=file=>JSON.parse(read(file));
const write=(file,value)=>writeFileDurableAtomicSync(file,JSON.stringify(value,null,2)+'\n');
const hash=value=>createHash('sha256').update(value).digest('hex');
function check(ok,error){if(!ok)throw new Error(error);}
function canonical(file) {
  check(typeof file==='string'&&file.trim(),'请显式指定源目录和目标目录');
  let dir=path.resolve(file);
  const tail=[];
  while(!existsSync(dir)){
    check(path.dirname(dir)!==dir,'路径不可访问');
    tail.unshift(path.basename(dir));dir=path.dirname(dir);
  }
  return join(realpathSync.native(dir),...tail);
}
function samePath(a,b) {
  const normalize=file=>process.platform==='win32'?path.normalize(file).toLowerCase():path.normalize(file);
  return normalize(a)===normalize(b);
}
function contains(parent,child) {
  const rel=path.relative(parent,child);
  return !path.isAbsolute(rel)&&rel!=='..'&&!rel.startsWith('..'+path.sep);
}
function inventory(dir,root=dir) {
  const files=[];
  for(const item of readdirSync(dir,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))){
    const file=join(dir,item.name);
    check(!item.isSymbolicLink(),'迁移资产中不允许符号链接');
    if(item.isDirectory())files.push(...inventory(file,root));
    else if(item.isFile()&&!item.name.endsWith('-shm')&&!(item.name.endsWith('-wal')&&!lstatSync(file).size))files.push(path.relative(root,file));
  }
  return files;
}
const fingerprint=(dir,files)=>hash(JSON.stringify(files.map(file=>[file,hash(readFileSync(join(dir,file)))])));
function sourceFiles(source){
  const files=[];
  for(const name of ['yuyu-memory','characters/yuyu','embedding-packs/cloud/config.json','bili.config.json','bili']){
    const file=join(source,name);
    if(!existsSync(file))continue;
    check(samePath(canonical(file),file),'源资产路径不可重定向');
    if(lstatSync(file).isDirectory())files.push(...inventory(file,source));
    else files.push(path.relative(source,file));
  }
  return files;
}

// 即便 SQLite 只读连接也可能创建 -shm。只打开停写源的独立副本，并带上未检查点的 WAL。
function copyDatabases(source,dir) {
  mkdirSync(dir,{recursive:true});
  for(const name of ['memory.sqlite','revocations.sqlite','work.sqlite']){
    const file=join(source,name==='work.sqlite'?'characters/yuyu/memory':'yuyu-memory',name);
    if(name==='work.sqlite'&&!existsSync(file))continue;
    check(existsSync(file)&&!existsSync(file+'-journal'),'源库缺失或存在未完成的回滚日志');
    copyFileSync(file,join(dir,name));
    if(existsSync(file+'-wal'))copyFileSync(file+'-wal',join(dir,name+'-wal'));
  }
}
function health(db) {
  check(db.prepare('PRAGMA quick_check').get().quick_check==='ok','SQLite quick_check 失败');
  check(!db.prepare('PRAGMA foreign_key_check').get(),'SQLite foreign_key_check 失败');
}
function checkDatabases(dir) {
  let journalId;
  for(const name of ['memory.sqlite','revocations.sqlite','work.sqlite']){
    const file=join(dir,name);
    if(name==='work.sqlite'&&!existsSync(file))continue;
    const db=new DatabaseSync(file,{readOnly:true});
    try {
      health(db);
      if(name==='work.sqlite')continue;
      const meta=db.prepare('SELECT * FROM meta').all();
      check(meta.length===1&&meta[0].version===1&&meta[0].journal_id,'日志身份无效');
      journalId??=meta[0].journal_id;
      check(journalId===meta[0].journal_id,'journal_id 不一致');
    } finally {db.close();}
  }
  return journalId;
}
function personaPlan(dir) {
  const optional=(file,fallback='')=>existsSync(join(dir,file))?read(join(dir,file)):fallback;
  const loose={core:optional('persona.md'),tone:optional('persona.tone.md'),style:JSON.parse(optional('yuyu-style.json','{}')),
    scenes:Object.fromEntries(PERSONA_SCENES.map(key=>[key,optional('persona.scenes/'+key+'.md')]))};
  const revision=join(dir,'yuyu-revision.json');
  const published=existsSync(revision)?json(revision).materials:null;
  const {core,tone,style,scenes}=published??loose;
  const materials=validateMaterials({core,tone:tone??'',style:style??{},scenes:scenes??{}});
  const differences=Object.keys(loose).filter(k=>JSON.stringify(loose[k])!==JSON.stringify(materials[k]));
  const profile=join(dir,'yuyu-persona.json');
  if(existsSync(profile)){
    const data=json(profile);
    if(Object.keys(loose).some(k=>Object.hasOwn(data,k)&&JSON.stringify(data[k])!==JSON.stringify(materials[k])))differences.push('yuyu-persona.json');
  }
  return {materials,differences};
}
function dialogueFromCard(card) {
  const n=card.narrative;
  return {...n,channel:card.platform,role:n.role??card.role??(card.isSelf?'assistant':'user'),
    text:card.text,occurredAt:n.occurredAt??card.createdAt};
}
const total=counts=>counts.added+counts.linked+counts.duplicates+counts.revoked+counts.conflicts+counts.parseFailed;
function mapRetention(rows,aliases) {
  const byId=new Map();
  for(const row of rows){
    const id=aliases.get(row.id)??row.id,prior=byId.get(id);
    if(!prior){byId.set(id,{...row,id});continue;}
    // 人工取消置顶优先。合并同源历史不能把复提次数相加。
    if(row.pinned!=null&&(prior.pinned==null||row.pinned===0))prior.pinned=row.pinned;
    for(const key of ['last_seen','seen_day','recalls'])
      if(row[key]!=null&&(prior[key]==null||row[key]>prior[key]))prior[key]=row[key];
  }
  return [...byId.values()];
}
function planImport(store,character) {
  const {db}=store;
  const entries=new Map(),review=[],aliases=new Map(),cleared=new Set();
  const counts={source:0,added:0,linked:0,duplicates:0,revoked:0,conflicts:0,parseFailed:0};
  const facts=new Map(db.prepare('SELECT * FROM facts').all().map(row=>[row.id,row]));
  const revoked=new Set(store.journal.prepare('SELECT event_id FROM core_revoked_sources').all().map(r=>r.event_id));
  const forgotten=db.prepare(`SELECT f.* FROM facts f WHERE f.status IN ('revoked','superseded')
    OR EXISTS (SELECT 1 FROM revocations.revocations r WHERE r.fact_id=f.id OR (r.scope=f.scope AND r.fingerprint=f.fingerprint))`).all();
  for(const row of forgotten)for(const id of [row.event_id,...JSON.parse(row.source_event_ids)])revoked.add(id);
  const rows=db.prepare('SELECT * FROM dialogue_messages ORDER BY rowid').all();
  for(const row of rows)if(!row.body.trim()){cleared.add(row.event_id);revoked.add(row.event_id);}
  const fullFile=join(character,'memory','memory-card-full.jsonl');
  const missingFullCard=!existsSync(fullFile);
  const lines=missingFullCard?[]:read(fullFile).split(/\r?\n/);
  // 旧 SQLite 没有引用列。先传播撤回，再统一计数，避免卡片顺序影响旧正文与关联回复。
  if(revoked.size){
    const references=new Map();
    const exists=db.prepare('SELECT 1 FROM dialogue_messages WHERE channel=? AND account_id=? AND epoch=? AND event_id=?');
    for(const raw of lines){
      let card;
      try {card=JSON.parse(raw);} catch {continue;} // 坏行由下方正式盘点统一登记。
      const meta=card?.narrative;
      if(card?.source!=='yuyu-dialogue'||!meta?.quotedSourceId)continue;
      const channel=card.platform==='pet'?'coopanion':card.platform;
      if(![channel,meta.accountId,meta.epoch,meta.eventId,meta.quotedSourceId].every(v=>typeof v==='string'&&v.trim()))continue;
      const eventId=meta.eventId.trim();
      if(!exists.get(channel.trim(),meta.accountId.trim(),meta.epoch.trim(),eventId))continue;
      if(!references.has(meta.quotedSourceId))references.set(meta.quotedSourceId,[]);
      references.get(meta.quotedSourceId).push(eventId);
    }
    // Set 迭代包含新加入的来源，引用链和循环都只处理每个事件一次。
    for(const id of revoked)for(const event of references.get(id)??[])revoked.add(event);
  }
  const retention=db.prepare('SELECT * FROM narrative_retention').all();
  const hotFile=join(character,'memory','memory-card.json');
  const hot=existsSync(hotFile)?json(hotFile):[];
  const hotRows=Array.isArray(hot)?hot:hot.entries??hot.records??hot.items??hot.memories??[];
  const hotIds=new Set(hotRows.map(row=>row.id));
  const conflict=(location,id)=>{
    counts.conflicts++;
    review.push({location,sourceHash:hash(String(id)),reason:'content-conflict'});
  };
  function add(input,location,card) {
    if([input.eventId,input.originId??input.groupAnchorId,input.quotedSourceId].some(id=>id&&revoked.has(id))){counts.revoked++;return;}
    const n=normalizeDialogue(input);
    if(revoked.has(n.eventId)){counts.revoked++;return;}
    const prior=entries.get(n.id);
    if(prior&&prior.digest!==n.digest){
      const fields=['channel','accountId','epoch','chatId','chatType','subject','role','occurredAt','text','originId'];
      if(!prior.sqlite||prior.quotedSourceId!=null||n.quotedSourceId==null||fields.some(key=>prior[key]!==n[key]))
        return conflict(location,n.id);
      prior.quotedSourceId=n.quotedSourceId;
      prior.digest=n.digest;
    }
    if(!prior){
      counts.added++;
      entries.set(n.id,{...n,sqlite:!card});
    }else if(card&&prior.sqlite&&!prior.linked){counts.linked++;prior.linked=true;}
    else counts.duplicates++;
    if(card){
      const entry=entries.get(n.id);
      if(card.id)aliases.set(card.id,n.id);
      if(Number.isSafeInteger(card.importance))entry.importance=card.importance;
      if(typeof card.clarity==='string')entry.clarity=card.clarity;
      entry.pinned=card.pinned===true||card.pinned===1||entry.pinned===1?1:null;
      entry.hot ||= hotIds.has(card.id);
    }
  }
  for(const row of rows){
    counts.source++;
    add({channel:row.channel,accountId:row.account_id,epoch:row.epoch,conversationId:row.conversation_id,
      eventId:row.event_id,speakerId:row.speaker_id,role:row.role,occurredAt:row.occurred_at,text:row.body,originId:row.origin_id},'sqlite');
  }
  let line=0;
  const factLinks=new Set();
  for(const raw of lines){
    line++;
    if(!raw.trim())continue;
    counts.source++;
    try{
      const card=JSON.parse(raw);
      if(card.source==='yuyu-dialogue')add(dialogueFromCard(card),line,card);
      else if(card.source==='yuyu-fact'){
        const id=card.id.replace(/^yuyu-fact:/,'');
        const row=facts.get(id);
        if(revoked.has(card.narrative?.eventId)||row&&[row.event_id,...JSON.parse(row.source_event_ids)].some(x=>revoked.has(x)))counts.revoked++;
        else if(!row||row.text.trim()!==card.text.trim()||row.status!=='active')conflict(line,id);
        else if(factLinks.has(id))counts.duplicates++;
        else {counts.linked++;factLinks.add(id);}
      }else throw new Error();
    }catch{counts.parseFailed++;review.push({location:line,reason:'parse-failed'});}
  }
  const mapped=mapRetention(retention,aliases);
  const retained=new Set(mapped.map(row=>row.id));
  // 旧热卡有些记录没有复提行。记录迁移时的热状态，既不虚增 recalls，也不改写人工设置。
  for(const r of mapped){
    const entry=entries.get(r.id);
    if(entry&&r.pinned!=null)entry.pinned=r.pinned;
  }
  const importedHot=[...entries.values()].filter(entry=>entry.hot&&!retained.has(entry.id)&&entry.pinned!==0).map(entry=>entry.id);
  const summary={...counts,difference:counts.source-total(counts),sqlite:rows.length,facts:facts.size,
    dossiers:db.prepare('SELECT count(*) n FROM person_dossiers').get().n,retention:mapped.length,sourceRetention:retention.length,missingFullCard,
    cleared:cleared.size,revokedSources:revoked.size,hot:hotRows.length};
  return {entries,revoked,mapped,summary,review,importedHot};
}

const revokedFacts=`event_id IN (SELECT event_id FROM revocations.core_revoked_sources) OR
  EXISTS (SELECT 1 FROM json_each(source_event_ids) WHERE value IN (SELECT event_id FROM revocations.core_revoked_sources))
  OR status IN ('revoked','superseded') OR EXISTS(SELECT 1 FROM revocations.revocations r WHERE r.fact_id=facts.id
    OR (r.scope=facts.scope AND r.fingerprint=facts.fingerprint))`;
function importPlan(store,narrative,plan) {
  const {db}=store;
  const tombstone=store.journal.prepare('INSERT OR IGNORE INTO core_revoked_sources VALUES (?)');
  store.journal.exec('BEGIN IMMEDIATE');
  try {
    for(const id of plan.revoked)tombstone.run(id);
    store.journal.exec('COMMIT');
  }catch(error){store.journal.exec('ROLLBACK');throw error;}
  const retention=new Map(plan.mapped.map(r=>[r.id,r]));
  const importedHotSet=new Set(plan.importedHot);
  const rows=[...plan.entries.values()].map(e=>{
    const r=retention.get(e.id);
    const pinned=r?.pinned??e.pinned??null;
    return {...e,...(r??{}),pinned,hot:importedHotSet.has(e.id)&&pinned!==0};
  }).sort((a,b)=>a.occurredAt-b.occurredAt);
  for(let i=0;i<rows.length;i+=500)narrative.appendBatch(rows.slice(i,i+500));
  store.tx(()=>{
    db.exec(`UPDATE dialogue_messages SET body='' WHERE event_id IN (SELECT event_id FROM revocations.core_revoked_sources)
      OR origin_id IN (SELECT event_id FROM revocations.core_revoked_sources);
      UPDATE facts SET text='',quote='',status=CASE WHEN status='superseded' THEN status ELSE 'revoked' END WHERE ${revokedFacts};
      DELETE FROM narrative_retention;`);
    const insert=db.prepare('INSERT INTO narrative_retention(id,scope,pinned,last_seen,seen_day,recalls) VALUES(?,?,?,?,?,?)');
    for(const r of plan.mapped)insert.run(r.id,r.scope,r.pinned,r.last_seen,r.seen_day,r.recalls);
    const hot=db.prepare('INSERT INTO narrative_imported_hot(id,imported_at) VALUES(?,?)');
    for(const id of plan.importedHot)hot.run(id,Date.now());
    narrative.redact();
    store.setMeta('native_narrative_dialogue_v1','1');
  });
}

function readOptionalJsonSafe(file) {
  if(!existsSync(file))return {exists:false,ok:false,data:null};
  try{
    const parsed=json(file);
    if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))return {exists:true,ok:false,data:null};
    return {exists:true,ok:true,data:parsed};
  }catch{
    return {exists:true,ok:false,data:null};
  }
}

function migrateBiliAssets(source,dir,target,stage) {
  const biliConfigSrc=join(source,'bili.config.json');
  const yuyuCredSrc=join(source,'bili','credentials.json');
  const ownerCredSrc=join(source,'bili','owner-credentials.json');
  const stateSrc=join(source,'characters','yuyu','bili');
  const memSrc=join(source,'characters','yuyu','memory');
  const runtimeSrc=target?join(target,'runtime'):null;

  const stateFiles=existsSync(stateSrc)
    ? inventory(stateSrc,stateSrc).filter(f=>!f.endsWith('.tmp')&&!isPrivateDmFile(f))
    : [];
  const skippedDmFiles=existsSync(stateSrc)
    ? inventory(stateSrc,stateSrc).filter(f=>isPrivateDmFile(f)).length
    : 0;
  const exportFiles=['yuyu-wechat-interests.md','yuyu-wechat-align.md'].filter(f=>existsSync(join(memSrc,f)));
  const runtimeFiles=runtimeSrc&&existsSync(runtimeSrc)
    ? BILI_RUNTIME_FILES.filter(f=>existsSync(join(runtimeSrc,f)))
    : [];

  const cfgCheck=readOptionalJsonSafe(biliConfigSrc);
  const yuyuCheck=readOptionalJsonSafe(yuyuCredSrc);
  const ownerCheck=readOptionalJsonSafe(ownerCredSrc);
  const corruptFiles=[];
  if(cfgCheck.exists&&!cfgCheck.ok)corruptFiles.push('bili.config.json');
  const validYuyuCred=yuyuCheck.ok&&typeof yuyuCheck.data.sessdata==='string'&&Boolean(yuyuCheck.data.sessdata);
  const validOwnerCred=ownerCheck.ok&&typeof ownerCheck.data.sessdata==='string'&&Boolean(ownerCheck.data.sessdata);
  if(yuyuCheck.exists&&!validYuyuCred)corruptFiles.push('bili/credentials.json');
  if(ownerCheck.exists&&!validOwnerCred)corruptFiles.push('bili/owner-credentials.json');
  // 校验双号未串号：若配置了不同 owner.mid 且 yuyu 凭据 mid 等于 owner.mid，标记损坏并不自动启用
  const cfgSelfMid=String(cfgCheck.data?.self?.mid??'').trim();
  const cfgOwnerMid=String(cfgCheck.data?.owner?.mid??'').trim();
  const yuyuCredMid=String(yuyuCheck.data?.mid??'').trim();
  const identityCollision=Boolean(validYuyuCred&&cfgOwnerMid&&(!cfgSelfMid||cfgOwnerMid!==cfgSelfMid)&&yuyuCredMid&&yuyuCredMid===cfgOwnerMid);
  if(identityCollision)corruptFiles.push('bili/credentials.json(owner-mid-collision)');
  const yuyuMissingMid=Boolean(validYuyuCred&&cfgOwnerMid&&(!cfgSelfMid||cfgOwnerMid!==cfgSelfMid)&&!yuyuCredMid);
  const warnings=yuyuMissingMid?['旧版羽羽 B 站凭据缺少 mid 字段，切换后请在面板点击「核验登录态」自动回填 mid']:[];

  const hasBiliConfig=cfgCheck.ok;
  const hasYuyuCred=validYuyuCred&&!identityCollision;
  const hasOwnerCred=validOwnerCred;
  const shouldEnable=(hasBiliConfig||hasYuyuCred)&&corruptFiles.length===0;

  if(stage){
    const biliRoot=join(dir,'bili-ext');
    const biliStateDest=join(biliRoot,'state');
    const biliCredDest=join(biliRoot,'credentials');
    const biliMemDest=join(biliRoot,'memory');
    mkdirSync(biliStateDest,{recursive:true});
    mkdirSync(biliCredDest,{recursive:true});
    mkdirSync(biliMemDest,{recursive:true});

    if(hasBiliConfig)copyFileSync(biliConfigSrc,join(biliRoot,'bili.config.json'));
    if(hasYuyuCred){
      writeFileDurableAtomicSync(join(biliCredDest,'yuyu-credentials.json'),readFileSync(yuyuCredSrc),{mode:0o600});
    }
    if(hasOwnerCred){
      writeFileDurableAtomicSync(join(biliCredDest,'owner-credentials.json'),readFileSync(ownerCredSrc),{mode:0o600});
    }
    for(const rel of stateFiles){
      const dest=join(biliStateDest,rel);
      mkdirSync(path.dirname(dest),{recursive:true});
      copyFileSync(join(stateSrc,rel),dest);
    }
    for(const f of exportFiles){
      copyFileSync(join(memSrc,f),join(biliMemDest,f));
    }
    if(runtimeFiles.length){
      const rtDest=join(biliRoot,'runtime-snapshot');
      mkdirSync(rtDest,{recursive:true});
      for(const f of runtimeFiles){
        copyFileSync(join(runtimeSrc,f),join(rtDest,f));
      }
    }
    const ledger=new BiliActionLedger(join(biliRoot,'actions.sqlite'));
    ledger.close();
  }
  return {
    hasConfig:hasBiliConfig,
    hasYuyuCredentials:hasYuyuCred,
    hasOwnerCredentials:hasOwnerCred,
    stateFiles:stateFiles.length,
    skippedDmFiles,
    exportFiles:exportFiles.length,
    runtimeFiles:runtimeFiles.length,
    corruptFiles,
    warnings,
    enabledAfterMigration:shouldEnable,
  };
}

function build(source,dir,stage,target=null) {
  const character=join(source,'characters','yuyu');
  const memory=join(dir,'memory');
  copyDatabases(source,memory);
  const journalId=checkDatabases(memory);
  const persona=personaPlan(character);
  const store=new MemoryStore(join(memory,'memory.sqlite'),join(memory,'revocations.sqlite'));
  let plan;
  try {
    new MemoryPolicy({store,identity:new IdentityService(store.journal)});
    const narrative=new NarrativeStore(store);
    plan=planImport(store,character);
    if(stage)importPlan(store,narrative,plan);
  } finally {store.close();}
  const file=join(memory,'work.sqlite');
  const work=createWorkStore(file);
  work.close();
  const db=new DatabaseSync(file,{readOnly:true});
  try{plan.summary.work=db.prepare('SELECT count(*) n FROM work_summaries').get().n;}finally{db.close();}
  const bili=migrateBiliAssets(source,dir,target,stage);
  if(stage){
    // 保存哈希清单，复验只跟踪原始集合，允许目标库后续新增消息、撤回和整理行号。
    write(join(path.dirname(dir),'sources.json'),{
      entries:[...plan.entries.keys()].map(hash),revoked:[...plan.revoked].map(hash),
    });
    const dest=join(dir,'persona');
    new PersonaStore(dest).initialize({materials:persona.materials});
    const snapshots=join(character,'snapshots');
    if(existsSync(snapshots))cpSync(snapshots,join(dest,'snapshots','imported'),{recursive:true});
    const profile=join(source,'embedding-packs','cloud','config.json');
    mkdirSync(join(dir,'embedding'),{recursive:true});
    if(existsSync(profile))write(join(dir,'embedding','config.json'),json(profile));
  }
  return {journalId,summary:plan.summary,bili,review:plan.review,personaDifferences:persona.differences,
    entryDigest:hash(JSON.stringify([...plan.entries.values()].map(n=>[n.id,n.digest]).sort())),
    revokedDigest:hash(JSON.stringify([...plan.revoked].sort()))};
}
function verify(memory,persona,report,receipt,active=false,biliDir=null,extStateFile=null) {
  const {summary}=report;
  check(summary.source===total(summary)&&summary.difference===0,'核账差额不为零');
  check(receipt.entries.length===summary.added&&receipt.revoked.length===summary.revokedSources,'迁移清单不完整');
  check(existsSync(join(memory,'work.sqlite')),'工作库缺失');
  check(checkDatabases(memory)===report.journalId,'journal_id 与源库不一致');
  check(new PersonaStore(persona).status().initialized,'发布人设校验失败');
  const db=new DatabaseSync(join(memory,'memory.sqlite'),{readOnly:true});
  try{
    db.prepare('ATTACH DATABASE ? AS revocations').run(join(memory,'revocations.sqlite'));
    db.prepare('ATTACH DATABASE ? AS work').run(join(memory,'work.sqlite'));
    const workCount=db.prepare('SELECT count(*) n FROM work.work_summaries').get().n;
    check(active?workCount>=summary.work:workCount===summary.work,'工作摘要核对失败');
    const revoked=db.prepare('SELECT event_id FROM revocations.core_revoked_sources').all().map(r=>r.event_id);
    if(!active)check(hash(JSON.stringify(revoked.sort()))===report.revokedDigest,'撤回来源核对失败');
    const count=(table)=>db.prepare('SELECT count(*) n FROM '+table).get().n;
    if(!active)check(count('facts')===summary.facts&&count('narrative_retention')===summary.retention&&
      count('person_dossiers')===summary.dossiers&&count('dialogue_messages')===summary.sqlite,'源表计数不一致');
    const entries=db.prepare("SELECT * FROM narrative_entries WHERE visible_state='active'").all();
    const digests=entries.map(row=>{
      const n=normalizeDialogue({channel:row.channel,accountId:row.account_id,epoch:row.epoch,eventId:row.event_id,
        chatId:row.chat_id,chatType:row.chat_type,role:row.role,subject:row.subject,occurredAt:row.occurred_at,
        text:row.text,originId:row.origin_id,quotedSourceId:row.quoted_source_id});
      check(n.id===row.id&&n.digest===row.content_hash&&n.scope===row.scope&&row.is_self===Number(row.role==='assistant'),'叙事摘要不一致');
      return [row.id,n.digest];
    });
    if(active) {
      const ids=new Set(receipt.entries),tombstones=new Set(receipt.revoked);
      const original=db.prepare('SELECT id,content_hash FROM narrative_entries').all().filter(row=>ids.has(hash(row.id)));
      check(hash(JSON.stringify(original.map(row=>[row.id,row.content_hash]).sort()))===report.entryDigest,'原始迁移记录缺失');
      const originalRevoked=revoked.filter(id=>tombstones.has(hash(id)));
      check(hash(JSON.stringify(originalRevoked.sort()))===report.revokedDigest,'原始撤回记录缺失');
    }else check(entries.length===summary.added&&hash(JSON.stringify(digests.sort()))===report.entryDigest,'导入记录核对失败');
    const leaks=db.prepare(`SELECT 1 FROM narrative_entries n WHERE n.text<>'' AND EXISTS
      (SELECT 1 FROM revocations.core_revoked_sources WHERE event_id IN (n.event_id,n.origin_id,n.quoted_source_id))
      UNION ALL SELECT 1 FROM dialogue_messages d WHERE d.body<>'' AND EXISTS
      (SELECT 1 FROM revocations.core_revoked_sources WHERE event_id IN (d.event_id,d.origin_id))
      UNION ALL SELECT 1 FROM memory_segments m WHERE m.summary_text<>'' AND EXISTS
      (SELECT 1 FROM segment_sources s LEFT JOIN narrative_entries e ON e.id=s.entry_id
       WHERE s.segment_id=m.id AND EXISTS
       (SELECT 1 FROM revocations.core_revoked_sources WHERE event_id IN (s.event_id,e.event_id,e.origin_id,e.quoted_source_id)))
      UNION ALL SELECT 1 FROM facts WHERE (text<>'' OR quote<>'') AND (${revokedFacts}) LIMIT 1`).get();
    check(!leaks,'撤回正文重现');
  }finally{db.close();}
  if(biliDir){
    const actionsFile=join(biliDir,'actions.sqlite');
    check(existsSync(actionsFile),'B 站动作账本 actions.sqlite 缺失');
    const adb=new DatabaseSync(actionsFile,{readOnly:true});
    try{health(adb);}finally{adb.close();}
    if(report.bili){
      if(report.bili.hasConfig)check(existsSync(join(biliDir,'bili.config.json')),'B 站配置缺失');
      if(report.bili.hasYuyuCredentials)check(existsSync(join(biliDir,'credentials','yuyu-credentials.json')),'羽羽 B 站凭据缺失');
      if(report.bili.hasOwnerCredentials)check(existsSync(join(biliDir,'credentials','owner-credentials.json')),'主人 B 站凭据缺失');
      const stateDir=join(biliDir,'state');
      const migratedState=existsSync(stateDir)?inventory(stateDir,stateDir):[];
      check(!migratedState.some(isPrivateDmFile),'严禁迁移私信文件 dm-*.json');
      if(!active)check(migratedState.length===report.bili.stateFiles,'B 站状态文件计数不一致');
    }
  }
  if(extStateFile&&existsSync(extStateFile)){
    const st=json(extStateFile);
    check(st&&typeof st==='object'&&st.version===2,'扩展状态文件格式无效');
  }
  return {quickCheck:'ok',foreignKeyCheck:'ok',journalId:report.journalId,revokedBodies:0,difference:0};
}
function empty(dir) {
  return !existsSync(dir)||lstatSync(dir).isDirectory()&&readdirSync(dir).length===0;
}
function assertEmpty(target) {
  for(const name of assets)check(empty(join(target,name)),'目标资产非空，拒绝覆盖');
  check(empty(join(target,'ext-data','bilibili')),'目标 B 站扩展数据目录非空，拒绝覆盖');
  for(const file of ['memory.sqlite','revocations.sqlite','work.sqlite'])check(!existsSync(join(target,file)),'目标库非空，拒绝覆盖');
}
function mergeExtensionState(extDataDir,biliReport) {
  mkdirSync(extDataDir,{recursive:true});
  const stateFile=join(extDataDir,'extensions-state.json');
  let current={version:2,extensions:{}};
  if(existsSync(stateFile)){
    const raw=readOptionalJsonSafe(stateFile);
    if(raw.ok&&raw.data.extensions&&typeof raw.data.extensions==='object'&&!Array.isArray(raw.data.extensions)){
      current={...raw.data,version:2,extensions:{...raw.data.extensions}};
    }
  }
  const enable=Boolean(biliReport?.enabledAfterMigration);
  current.extensions.bilibili={
    ...(current.extensions.bilibili&&typeof current.extensions.bilibili==='object'?current.extensions.bilibili:{}),
    enabled:enable,
    approvedCapabilities:enable?[...BILI_MANIFEST_CAPS]:[],
    trustConfirmed:true,
    config:current.extensions.bilibili?.config&&typeof current.extensions.bilibili.config==='object'?current.extensions.bilibili.config:{},
  };
  write(stateFile,current);
}
function updateBridge(file) {
  if(!file)return;
  check(existsSync(file),'目标 bridge.local.json 不存在，拒绝生成不完整配置');
  const config=json(file);
  check(config&&typeof config==='object'&&!Array.isArray(config)&&Object.keys(config).length>0,'目标配置无效');
  if(config.memoryBackend!=='native')write(file,{...config,memoryBackend:'native'});
}
export function migrateFromSurfcore({command='inspect',source,target,bridge,bridgeFile=bridge,allowReview=false,checkLegacyScheduler=false,requireBridgeSwitch=false}={}) {
  check(['inspect','stage','verify','activate','recover'].includes(command),'未知迁移操作');
  source=canonical(source);target=canonical(target);
  check(!contains(source,target)&&!contains(target,source),'源与目标路径重叠');
  if(bridgeFile){
    bridgeFile=canonical(bridgeFile);
    check(samePath(bridgeFile,join(target,'bridge.local.json')),'仅允许显式指定目标 bridge.local.json');
  }
  const base=join(target,'migrations','v4'),pending=join(base,'pending.json'),marker=join(target,'memory','migration-v4.json');
  for(const file of [base,pending,marker,...assets.map(name=>join(target,name))])
    check(samePath(canonical(file),file),'目标资产路径不可重定向');
  check(!contains(source,canonical(tmpdir()))&&!contains(target,canonical(tmpdir())),'临时目录必须位于源与目标之外');
  const files=sourceFiles(source);
  const sourceHash=fingerprint(source,files);
  const result={ok:true,command,files,sourceHash};
  if(command==='inspect'){
    const dir=mkdtempSync(join(tmpdir(),'yuyu-inspect-'));
    try{return {...result,legacyScheduler:detectLegacySurfcoreActivity(source),...build(source,dir,false,target)};}finally{rmSync(dir,{recursive:true,force:true});}
  }
  const active=existsSync(marker)?json(marker):null;
  const checkpoint=existsSync(pending)?json(pending):null;
  if(!active&&!checkpoint&&command==='recover')return {...result,state:'nothing-to-recover'};
  if(!active&&!checkpoint)check(command==='stage','没有可校验的暂存迁移');
  const runId=active?.runId??checkpoint?.runId??randomUUID();
  check(/^[a-f0-9-]{36}$/.test(runId)&&(!checkpoint||checkpoint.runId===runId),'迁移指针无效');
  const run=join(base,runId),stage=join(run,'stage'),reportFile=join(run,'report.json');
  const receipt=join(run,'sources.json');
  for(const file of [run,stage,reportFile,receipt])check(samePath(canonical(file),file),'暂存路径不可重定向');
  const response=(report,state,checks)=>({...result,...report,runId,state,checks,stageDir:stage,memoryBackend:'native'});
  function reviewFailure(report) {
    const {conflicts,parseFailed}=report.summary;
    if(allowReview===true||!(conflicts||parseFailed))return null;
    return {...response(report,'review-required'),ok:false,
      error:`存在未审冲突 ${conflicts} 行、解析失败 ${parseFailed} 行，请审阅后显式指定 --allow-review`};
  }
  if(active){
    check(active.sourceHash===sourceHash&&active.verified===true,'已激活迁移与源不匹配，拒绝覆盖');
    const report=json(reportFile);
    check(report.runId===runId&&report.sourceHash===sourceHash,'迁移报告不匹配');
    // 已接收新消息的库不能用历史快照覆盖，也不能拿旧条数要求线上数据回退。
    check(JSON.stringify(active.summary)===JSON.stringify(report.summary),'激活核账报告不一致');
    const refusal=reviewFailure(report);
    if(refusal&&['verify','activate','recover'].includes(command))return refusal;
    const checks=verify(join(target,'memory'),join(target,'persona'),report,json(receipt),true,join(target,'ext-data','bilibili'),join(target,'ext-data','extensions-state.json'));
    if(command==='activate'||command==='recover'){
      const configFile=bridgeFile??checkpoint?.bridgeFile;
      check(!configFile||samePath(canonical(configFile),join(target,'bridge.local.json')),'恢复配置路径无效');
      updateBridge(configFile);
      if(checkpoint)unlinkSync(pending);
    }
    return response(report,'native-ready',checks);
  }
  if(checkpoint)check(checkpoint.sourceHash===sourceHash,'源文件已变化，请停止写入并重新盘点');
  if(!checkpoint||checkpoint.phase==='building'){
    check(command==='stage'||command==='recover','暂存未完成，请运行 recover');
    assertEmpty(target);
    if(!checkpoint){
      mkdirSync(base,{recursive:true});
      mkdirSync(run);
      write(pending,{runId,sourceHash,phase:'building'});
    }else if(existsSync(stage)){
      // 仅重建本次未完成、尚未切换的暂存资产。
      inventory(stage);
      rmSync(stage,{recursive:true});
    }
    const report={runId,sourceHash,...build(source,stage,true,target)};
    check(sourceHash===fingerprint(source,sourceFiles(source)),'迁移期间源已变化');
    report.assets=Object.fromEntries([...assets,'bili-ext'].map(name=>{
      const dir=join(stage,name);return [name,fingerprint(dir,inventory(dir))];
    }));
    write(reportFile,report);
    write(pending,{runId,sourceHash,phase:'staged'});
  }
  const report=json(reportFile);
  check(report.runId===runId&&report.sourceHash===sourceHash,'暂存报告不匹配');
  const switching=checkpoint?.phase==='activating';
  const dirs={};
  for(const name of assets){
    const from=join(stage,name),to=join(target,name);
    check(samePath(canonical(from),from),'暂存路径不可重定向');
    if(existsSync(from)){check(empty(to),'目标资产非空，拒绝覆盖');dirs[name]=from;}
    else {check(switching&&existsSync(to),'缺少暂存资产');dirs[name]=to;}
    check(fingerprint(dirs[name],inventory(dirs[name]))===report.assets[name],'暂存资产已改变');
  }
  const biliFrom=join(stage,'bili-ext'),biliTo=join(target,'ext-data','bilibili');
  check(samePath(canonical(biliFrom),biliFrom),'暂存路径不可重定向');
  if(existsSync(biliFrom)){check(empty(biliTo),'目标 B 站扩展数据目录非空，拒绝覆盖');dirs['bili-ext']=biliFrom;}
  else {check(switching&&existsSync(biliTo),'缺少暂存 B 站资产');dirs['bili-ext']=biliTo;}
  check(fingerprint(dirs['bili-ext'],inventory(dirs['bili-ext']))===report.assets['bili-ext'],'暂存 B 站资产已改变');
  const refusal=reviewFailure(report);
  if(refusal&&(command==='verify'||command==='activate'||(command==='recover'&&switching)))return refusal;
  const checks=verify(dirs.memory,dirs.persona,report,json(receipt),false,dirs['bili-ext']);
  if(command!=='activate'&&!(command==='recover'&&switching))return response(report,switching?'migration-interrupted':'staged',checks);
  if(checkLegacyScheduler===true){
    const legacyAct=detectLegacySurfcoreActivity(source);
    check(!legacyAct.active,`旧 SurfCore B 站巡航 ${legacyAct.ageSec}s 前仍有写入，请先在 DSH 中停用旧 SurfCore 后再执行 activate`);
  }
  bridgeFile??=checkpoint?.bridgeFile;
  check(!bridgeFile||samePath(canonical(bridgeFile),join(target,'bridge.local.json')),'恢复配置路径无效');
  const defaultBridge=join(target,'bridge.local.json');
  if(bridgeFile){
    check(existsSync(bridgeFile),'目标 bridge.local.json 不存在，拒绝生成不完整配置');
    const cfg=json(bridgeFile);
    check(cfg&&typeof cfg==='object'&&!Array.isArray(cfg)&&Object.keys(cfg).length>0,'目标配置无效');
  }else if(requireBridgeSwitch===true&&existsSync(defaultBridge)){
    const existing=readOptionalJsonSafe(defaultBridge);
    if(existing.ok&&existing.data?.memoryBackend!=='native'){
      throw new Error('目标目录存在非 native 的 bridge.local.json，请附带 --bridge <target>/bridge.local.json 同步切换（或显式传 --keep-bridge 保留原配置）');
    }
  }
  write(pending,{runId,sourceHash,phase:'activating',bridgeFile});
  for(const name of assets){
    const to=join(target,name);
    if(samePath(dirs[name],to))continue;
    if(existsSync(to))rmdirSync(to);
    renameSync(dirs[name],to);
  }
  if(!samePath(dirs['bili-ext'],biliTo)){
    mkdirSync(path.dirname(biliTo),{recursive:true});
    if(existsSync(biliTo))rmdirSync(biliTo);
    renameSync(dirs['bili-ext'],biliTo);
  }
  mergeExtensionState(join(target,'ext-data'),report.bili);
  const {conflicts,parseFailed}=report.summary;
  const review=allowReview===true?{allowReview:true,reviewed:{conflicts,parseFailed,total:conflicts+parseFailed}}:{};
  write(marker,{runId,sourceHash,summary:report.summary,checks,...review,verified:true,activatedAt:Date.now()});
  updateBridge(bridgeFile);
  unlinkSync(pending);
  return response(report,'native-ready',checks);
}
export const runMigration=migrateFromSurfcore;
if(import.meta.main){
  try {
    const {values,positionals}=parseArgs({allowPositionals:true,options:{source:{type:'string'},target:{type:'string'},
      bridge:{type:'string'},'bridge-local':{type:'string'},'allow-review':{type:'boolean'},'allow-active-legacy':{type:'boolean'},'keep-bridge':{type:'boolean'}}});
    check(positionals.length<=1,'请指定一个子命令');
    const result=migrateFromSurfcore({...values,command:positionals[0],bridgeFile:values.bridge??values['bridge-local'],
      allowReview:values['allow-review'],checkLegacyScheduler:!values['allow-active-legacy'],requireBridgeSwitch:!values['keep-bridge']});
    console.log(JSON.stringify(result,null,2));
    if(!result.ok)process.exitCode=1;
  }catch(error){console.error('迁移失败',error.message);process.exitCode=1;}
}

import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { GROUP_TOOL_RETRY_SUFFIX } from '../../text/group-reply.js';
import { growthIsCurrent, threadPhase, threadResultQuestions } from '../../memory/thread-timing.js';
import { normalizeLexiconTerm } from '../../memory/group-lexicon.js';
import { isUnsentReply } from '../../delivery/ledger.js';

export const maxSources = 80;
// A WeChat session carries dependencies from multiple turns; desktop recall is per request.
const maxSessionSources = 768;

export function readGroupInterjections(transportFile, before, after) {
  if (!transportFile || !existsSync(transportFile)) return [];
  const db = new DatabaseSync(transportFile, { readOnly: true });
  try {
    return db.prepare(`SELECT source_id AS eventId,
        CAST(json_extract(payload,'$.sentAt') AS INTEGER) AS sentAt, json_extract(payload,'$.sourceCursor') AS sourceCursor
      FROM observations
      WHERE json_extract(payload,'$.accountId')=? AND json_extract(payload,'$.generation')=?
        AND json_extract(payload,'$.chatId')=? AND json_extract(payload,'$.chatType')='group'
        AND CAST(json_extract(payload,'$.sentAt') AS INTEGER) BETWEEN ? AND ?
        AND (json_extract(payload,'$.senderId') IS NOT ? OR json_extract(payload,'$.sourceType') IS NOT '文本')`)
      .all(before.accountId, before.generation, before.chatId, before.sentAt, after.sentAt, before.senderId);
  } finally { db.close(); }
}

export function readGroupTopicChanges(transportFile, event, absorbedIds, now) {
  if (!transportFile || !existsSync(transportFile)) return [];
  const db = new DatabaseSync(transportFile, { readOnly: true });
  try {
    const scoped = `json_extract(payload,'$.accountId')=? AND json_extract(payload,'$.generation')=?
      AND json_extract(payload,'$.chatId')=? AND json_extract(payload,'$.chatType')='group'`;
    const scope = [event.accountId,event.generation,event.chatId];
    const newer = db.prepare(`SELECT source_id,payload FROM observations WHERE ${scoped}
      AND json_extract(payload,'$.sourceType')='文本' AND json_extract(payload,'$.disposition')='text'
      AND json_extract(payload,'$.sentAt')>? AND json_extract(payload,'$.sentAt')<=?`)
      .all(...scope,event.sentAt,now);
    const absorbed = absorbedIds.length ? db.prepare(`SELECT source_id,payload FROM observations
      WHERE source_id IN (SELECT value FROM json_each(?)) AND ${scoped}`).all(JSON.stringify(absorbedIds),...scope) : [];
    return [...absorbed,...newer].map(row => ({ ...JSON.parse(row.payload), eventId: row.source_id }));
  } finally { db.close(); }
}

function parseCoopanionAccount(id) {
  if (typeof id !== 'string' || !id.startsWith('coopanion:')) return null;
  try {
    const parsed = JSON.parse(id.slice('coopanion:'.length));
    return Array.isArray(parsed) && typeof parsed[0] === 'string' && parsed[0] ? parsed[0] : null;
  } catch {
    return null;
  }
}

// Episode dependencies include messages sent by this account. Those rows are
// observed by the transport and linked to a confirmed command in the host ledger.
export function withWechatSourceReader(db, binding, transportFile, run) {
  let transport;
  const observe = id => {
    if (!transportFile) return null;
    try {
      transport ??= new DatabaseSync(transportFile, { readOnly: true });
      return transport.prepare('SELECT payload FROM observations WHERE source_id=?').get(id);
    } catch { return null; }
  };
  try { return run(id => readWechatSource(db, binding, id, observe)); }
  finally { transport?.close(); }
}

export function readWechatSource(db, {accountId, generation}, eventId, observe = () => null) {
  if (typeof eventId !== 'string' || !eventId.startsWith('wxdb:')) return null;
  const row = db.prepare('SELECT payload FROM inbox WHERE event_id=?').get(eventId);
  if (!row) {
    const observation = observe(eventId);
    if (!observation) return null;
    let background;
    try { background=JSON.parse(observation.payload); } catch { return null; }
    if (!background || typeof background !== 'object') return null;
    if(background.sourceId===eventId&&background.accountId===accountId&&background.generation===generation&&
      background.chatType==='group'&&background.disposition==='text'&&background.sourceType==='文本'&&
      typeof background.senderId==='string'&&typeof background.text==='string'){
      return sourceProof(background,eventId,background.sourceCursor);
    }
    const sent = db.prepare(`SELECT o.chat_id, json_extract(i.payload,'$.chatType') AS chat_type
      FROM send_evidence s JOIN outbox o USING(command_id) JOIN inbox i ON i.event_id=o.event_id
      WHERE s.message_id=? AND s.account_id=? AND s.generation=? AND o.status='confirmed'`)
      .get(eventId, accountId, generation);
    if (!sent) return null;
    const event = background;
    if (event.sourceId !== eventId || event.accountId !== accountId || event.generation !== generation ||
        event.disposition !== 'self' || event.sourceType !== '文本' || event.senderId !== accountId ||
        event.chatId !== sent.chat_id || event.chatType !== sent.chat_type || typeof event.text !== 'string' ||
        !event.text || !Number.isSafeInteger(event.sentAt) || event.sentAt < 0) return null;
    let text = event.text;
    if (event.chatType === 'group') {
      const prefix = [accountId + ':\r\n', accountId + ':\n'].find(value => text.startsWith(value));
      if (prefix) text = text.slice(prefix.length);
    }
    return sourceProof({ ...event, text }, eventId, JSON.stringify({ shard: event.shard, localId: event.localId }));
  }
  let event;
  try { event = JSON.parse(row.payload); } catch { return null; }
  if (!event || typeof event !== 'object') return null;
  if (event.accountId !== accountId || event.generation !== generation || event.kind !== 'text' ||
      typeof event.text !== 'string' || !event.text.trim()) return null;
  return sourceProof(event, eventId, event.sourceCursor);
}

function sourceProof(event, eventId, sourceCursor) {
  let cursor;
  try { cursor = JSON.parse(sourceCursor); } catch { return null; }
  if (typeof cursor?.shard !== 'string' || !Number.isSafeInteger(cursor.localId) || cursor.localId <= 0) return null;
  return {
    sourceEventId: eventId, sourceCursor, chatId: event.chatId, chatType: event.chatType,
    senderId: event.senderId, sentAt: event.sentAt, textHash: createHash('sha256').update(event.text).digest('hex'),
  };
}

export function hasRevokedObservation(transportFile,notice) {
  // Observation-only context and a recall racing its original event may lack inbox rows.
  if(!transportFile)return false;
  const db=new DatabaseSync(transportFile,{readOnly:true});
  try {
    const row=db.prepare('SELECT payload FROM observations WHERE source_id=?').get(notice.sourceEventId);
    if(!row)return false;
    const observation=JSON.parse(row.payload);
    return observation.disposition==='revoked'&&observation.sourceId===notice.sourceEventId&&
      ['accountId','generation','chatId','chatType','shard','localId','sentAt'].every(key=>observation[key]===notice[key]);
  } finally { db.close(); }
}

// Persist source references alongside the existing delivery and session IDs.
export class WechatMemoryBoundary {
  constructor({ledger, policy, accountId, generation, transportFile, memoryGroupEnabled = () => true, groupLexicon = null, diaryCheck = null}) {
    this.ledger = ledger;
    this.policy = policy;
    this.accountId = accountId;
    this.generation = generation;
    this.transportFile = transportFile;
    this.memoryGroupEnabled = typeof memoryGroupEnabled === 'function' ? memoryGroupEnabled : () => Boolean(memoryGroupEnabled);
    this.groupLexicon = groupLexicon;
    this.diaryCheck = diaryCheck;
    ledger.db.exec(`
      CREATE TABLE IF NOT EXISTS core_wechat_sessions(session_id TEXT PRIMARY KEY, revision TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS core_wechat_turns(event_id TEXT PRIMARY KEY, revision TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS core_wechat_sources(event_id TEXT NOT NULL, source_id TEXT NOT NULL,
        PRIMARY KEY(event_id,source_id));
      CREATE TABLE IF NOT EXISTS core_wechat_session_sources(session_id TEXT NOT NULL, source_id TEXT NOT NULL,
        PRIMARY KEY(session_id,source_id));
      CREATE TABLE IF NOT EXISTS core_external_sources(event_id TEXT NOT NULL, source_id TEXT NOT NULL,
        PRIMARY KEY(event_id,source_id));
      CREATE TABLE IF NOT EXISTS core_external_session_sources(session_id TEXT NOT NULL, source_id TEXT NOT NULL,
        PRIMARY KEY(session_id,source_id));
      CREATE TABLE IF NOT EXISTS core_wechat_revocation_sources(event_id TEXT NOT NULL, source_id TEXT NOT NULL,
        PRIMARY KEY(event_id,source_id));
      CREATE TABLE IF NOT EXISTS core_wechat_session_revocation_sources(session_id TEXT NOT NULL, source_id TEXT NOT NULL,
        PRIMARY KEY(session_id,source_id));
      CREATE TABLE IF NOT EXISTS core_wechat_diary_deps(event_id TEXT NOT NULL, fingerprint TEXT NOT NULL,
        PRIMARY KEY(event_id,fingerprint));
      CREATE TABLE IF NOT EXISTS core_wechat_session_diary_deps(session_id TEXT NOT NULL, fingerprint TEXT NOT NULL,
        PRIMARY KEY(session_id,fingerprint));
      CREATE TABLE IF NOT EXISTS core_wechat_proof_versions(session_id TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS core_wechat_external_proof_versions(session_id TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS core_wechat_source_retries(event_id TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS core_wechat_growth_deps(event_id TEXT NOT NULL, growth_id TEXT NOT NULL, revision INTEGER NOT NULL,
        PRIMARY KEY(event_id,growth_id));
      CREATE TABLE IF NOT EXISTS core_wechat_relation_deps(event_id TEXT NOT NULL, relation_id TEXT NOT NULL,
        revision INTEGER NOT NULL, stage TEXT NOT NULL, PRIMARY KEY(event_id,relation_id));
      CREATE TABLE IF NOT EXISTS core_wechat_session_relation_deps(session_id TEXT NOT NULL, relation_id TEXT NOT NULL,
        revision INTEGER NOT NULL, stage TEXT NOT NULL, PRIMARY KEY(session_id,relation_id));
      CREATE TABLE IF NOT EXISTS core_wechat_growth_dep_followups(event_id TEXT NOT NULL, growth_id TEXT NOT NULL, followup_schedule INTEGER NOT NULL,
        PRIMARY KEY(event_id,growth_id));
      CREATE TABLE IF NOT EXISTS core_wechat_lexicon_deps(event_id TEXT NOT NULL, lexicon_id TEXT NOT NULL, revision INTEGER NOT NULL,
        chat_id TEXT NOT NULL, PRIMARY KEY(event_id,lexicon_id));
      CREATE TABLE IF NOT EXISTS core_wechat_session_lexicon_deps(session_id TEXT NOT NULL, lexicon_id TEXT NOT NULL, revision INTEGER NOT NULL,
        chat_id TEXT NOT NULL, PRIMARY KEY(session_id,lexicon_id));
    `);
    // Older ledgers mixed revocation keys with desktop sharing proofs. Only
    // non-desktop keys can be safely reclassified without their original context.
    ledger.tx(() => ledger.db.exec(`
      INSERT OR IGNORE INTO core_wechat_revocation_sources
        SELECT * FROM core_external_sources WHERE substr(source_id,1,10)<>'coopanion:';
      INSERT OR IGNORE INTO core_wechat_session_revocation_sources
        SELECT * FROM core_external_session_sources WHERE substr(source_id,1,10)<>'coopanion:';
      DELETE FROM core_external_sources WHERE substr(source_id,1,10)<>'coopanion:';
      DELETE FROM core_external_session_sources WHERE substr(source_id,1,10)<>'coopanion:';
    `));
    const growthColumns = ledger.db.prepare('PRAGMA table_info(core_wechat_growth_deps)').all();
    if (growthColumns.some(column=>column.name==='followup_schedule')) {
      ledger.db.exec(`INSERT OR IGNORE INTO core_wechat_growth_dep_followups(event_id,growth_id,followup_schedule)
        SELECT event_id,growth_id,followup_schedule FROM core_wechat_growth_deps WHERE followup_schedule IS NOT NULL`);
    }
    ledger.db.exec(`
      DELETE FROM core_wechat_session_sources
      WHERE EXISTS (
        SELECT 1 FROM inbox i
        WHERE i.event_id = core_wechat_session_sources.source_id
          AND json_extract(i.payload, '$.kind') <> 'text'
      );
      DELETE FROM core_wechat_sources
      WHERE EXISTS (
        SELECT 1 FROM inbox i
        WHERE i.event_id = core_wechat_sources.source_id
          AND json_extract(i.payload, '$.kind') <> 'text'
      );
    `);
  }

  get revision() { return this.policy.revision; }

  #lexiconDepsValid(deps) {
    if (!deps.length) return true;
    if (this.memoryGroupEnabled() !== true) return false;
    try {
      const readLex = this.policy.store.db.prepare('SELECT id,status,revision,chat_id,account_id,generation,meaning FROM group_lexicon_entries WHERE id=?');
      const readEv = this.policy.store.db.prepare("SELECT source_event_id,meaning_norm FROM group_lexicon_evidence WHERE lexicon_id=? AND status='active'");
      for (const dep of deps) {
        const current = readLex.get(dep.lexicon_id);
        if (!current || current.status !== 'confirmed' || current.revision !== dep.revision || current.chat_id !== dep.chat_id ||
            current.account_id !== this.accountId || current.generation !== this.generation) return false;
        const meaningNorm = normalizeLexiconTerm(current.meaning);
        const activeEv = readEv.all(dep.lexicon_id).filter(row =>
          (!row.meaning_norm || row.meaning_norm === meaningNorm) && !this.sourceRevoked(row.source_event_id));
        if (!activeEv.length) return false;
      }
      return true;
    } catch { return false; }
  }

  #diaryDepsValid(deps) {
    if (!deps.length) return true;
    try { return this.diaryCheck?.(deps.map(row => row.fingerprint)) === true; }
    catch { return false; }
  }

  #relationDepsValid(deps) {
    if (!deps.length) return true;
    try {
      const rows = this.policy.store.db.prepare(`SELECT r.event_id,r.revision,r.stage,
        json_extract(d.value,'$.revision') AS expected_revision, json_extract(d.value,'$.stage') AS expected_stage
        FROM json_each(?) d LEFT JOIN person_relations r ON r.id=json_extract(d.value,'$.relation_id')`)
        .all(JSON.stringify(deps));
      return rows.every(row => row.stage === 'active' && row.stage === row.expected_stage &&
        row.revision === row.expected_revision && !this.sourceRevoked(row.event_id));
    } catch { return false; }
  }

  sessionCurrent(id) {
    const revOk = this.ledger.db.prepare(`SELECT revision FROM core_wechat_sessions
      JOIN core_wechat_proof_versions USING(session_id)
      JOIN core_wechat_external_proof_versions USING(session_id) WHERE session_id=?`).get(id)?.revision === this.revision;
    if (!revOk) return false;
    const sessionLexDeps = this.ledger.db.prepare('SELECT lexicon_id,revision,chat_id FROM core_wechat_session_lexicon_deps WHERE session_id=?').all(id);
    const relationDeps = this.ledger.db.prepare('SELECT relation_id,revision,stage FROM core_wechat_session_relation_deps WHERE session_id=?').all(id);
    const revocations = this.ledger.db.prepare('SELECT source_id FROM core_wechat_session_revocation_sources WHERE session_id=?').all(id);
    const diaryDeps = this.ledger.db.prepare('SELECT fingerprint FROM core_wechat_session_diary_deps WHERE session_id=?').all(id);
    return !revocations.some(row => this.sourceRevoked(row.source_id)) &&
      this.#diaryDepsValid(diaryDeps) && this.#lexiconDepsValid(sessionLexDeps) && this.#relationDepsValid(relationDeps);
  }

  repairPlan(sessionId) {
    const previous=this.ledger.db.prepare('SELECT revision FROM core_wechat_sessions WHERE session_id=?').get(sessionId)?.revision;
    const hasExternalProofVersion=Boolean(this.ledger.db.prepare('SELECT 1 FROM core_wechat_external_proof_versions WHERE session_id=?').get(sessionId));
    const onlySources=hasExternalProofVersion&&this.policy.onlySourcesChangedSince?.(previous)===true;
    const preserveUnrelated=hasExternalProofVersion&&!onlySources&&this.policy.canPreserveUnrelatedSince?.(previous)===true;
    const bridgeTightened=preserveUnrelated&&this.policy.trustedBridgeTightenedSince?.(previous)===true;
    const bridgeModeTightened=bridgeTightened&&this.policy.trustedBridgeModeTightenedSince?.(previous)===true;
    const onlyDependenciesStale=hasExternalProofVersion&&previous===this.revision&&!this.sessionCurrent(sessionId);
    const preserve=onlySources||preserveUnrelated||onlyDependenciesStale;
    const events=this.ledger.db.prepare(`SELECT DISTINCT i.event_id,i.payload,w.request_id FROM inbox i
      LEFT JOIN event_work w ON w.event_id=i.event_id AND w.session_id=?
      WHERE w.session_id=? OR EXISTS(SELECT 1 FROM outbox o WHERE o.event_id=i.event_id AND o.session_id=?)`)
      .all(sessionId,sessionId,sessionId);
    const isNonTextInbox=this.ledger.db.prepare("SELECT 1 FROM inbox WHERE event_id=? AND json_extract(payload,'$.kind')<>'text'");
    const evaluate=(readSource=null)=>events.map(row=>{
      const event=JSON.parse(row.payload);
      const original='yuyu:'+createHash('sha256').update(JSON.stringify([event.accountId,event.generation,event.eventId])).digest('hex');
      const tracked=this.ledger.db.prepare('SELECT source_id FROM core_wechat_sources WHERE event_id=?').all(row.event_id).map(source=>source.source_id);
      const trackedExt=this.ledger.db.prepare('SELECT source_id FROM core_external_sources WHERE event_id=?').all(row.event_id).map(source=>source.source_id);
      const trackedLex=this.ledger.db.prepare('SELECT lexicon_id,revision,chat_id FROM core_wechat_lexicon_deps WHERE event_id=?').all(row.event_id);
      const relationDeps=this.ledger.db.prepare('SELECT relation_id,revision,stage FROM core_wechat_relation_deps WHERE event_id=?').all(row.event_id);
      const revocationSources=this.ledger.db.prepare('SELECT source_id FROM core_wechat_revocation_sources WHERE event_id=?').all(row.event_id).map(source=>source.source_id);
      const diaryDeps=this.ledger.db.prepare('SELECT fingerprint FROM core_wechat_diary_deps WHERE event_id=?').all(row.event_id);
      const checked=[row.event_id,...tracked,...trackedExt,...revocationSources];
      const sources=(event.kind==='text'&&event.origin!=='proactive'?[row.event_id,...tracked]:tracked).filter(id=>!isNonTextInbox.get(id));
      const requests=[original,original+':source-retry'];
      let safe=hasExternalProofVersion&&checked.every(id=>!this.sourceRevoked(id))&&this.#lexiconDepsValid(trackedLex)&&
        this.#diaryDepsValid(diaryDeps)&&this.#relationDepsValid(relationDeps);
      if(safe&&preserveUnrelated&&(trackedExt.length||tracked.length)){
        const dest=this.policy.resolveWechat?.(event);
        if(!dest){
          safe=false;
        }else{
          for(const extId of trackedExt){
            const accountId=parseCoopanionAccount(extId);
            if(this.policy.canReadCrossConversationSource?.(dest,{platform:'coopanion',accountId,chatType:'desktop',chatId:'desktop-private',isSelf:true})!==true){
              safe=false;
              break;
            }
          }
          if(safe){
            for(const wxId of tracked){
              const proof=readSource?.(wxId);
              if(!proof){safe=false;break;}
              if(proof.chatId===event.chatId&&proof.chatType===event.chatType)continue;
              if(this.policy.canReadCrossConversationSource?.(dest,{platform:'wechat',accountId:this.accountId,chatType:proof.chatType,chatId:proof.chatId,subject:proof.senderId})!==true){
                safe=false;
                break;
              }
            }
          }
          if(safe&&bridgeTightened&&event.chatType==='group'){
            const usesOwnerPrivateOrDesktop=trackedExt.length>0||tracked.some(wxId=>readSource?.(wxId)?.chatType==='private');
            if(usesOwnerPrivateOrDesktop&&(bridgeModeTightened||this.policy.isTrustedRecentBridgeEnabled?.(dest)!==true)){
              safe=false;
            }
          }
        }
      }
      return{eventId:row.event_id,requestIds:[...new Set([...requests,...requests.map(id=>id+GROUP_TOOL_RETRY_SUFFIX),row.request_id].filter(Boolean))],
        sources,externalSources:trackedExt,revocationSources,diaryDeps,lexiconDeps:trackedLex,relationDeps,safe};
    });
    const requests=preserveUnrelated
      ? withWechatSourceReader(this.ledger.db,this,this.transportFile,readSource=>evaluate(readSource))
      : evaluate();
    return{preserve,requests};
  }

  finishRepair(sessionId,plan,retained,revision) {
    if(this.revision!==revision)throw new Error('整理上下文期间记忆权限已变化');
    const keep=new Set(retained);
    this.ledger.tx(()=>{
      this.ledger.db.prepare('DELETE FROM core_wechat_session_sources WHERE session_id=?').run(sessionId);
      this.ledger.db.prepare('DELETE FROM core_external_session_sources WHERE session_id=?').run(sessionId);
      this.ledger.db.prepare('DELETE FROM core_wechat_session_revocation_sources WHERE session_id=?').run(sessionId);
      this.ledger.db.prepare('DELETE FROM core_wechat_session_diary_deps WHERE session_id=?').run(sessionId);
      this.ledger.db.prepare('DELETE FROM core_wechat_session_lexicon_deps WHERE session_id=?').run(sessionId);
      this.ledger.db.prepare('DELETE FROM core_wechat_session_relation_deps WHERE session_id=?').run(sessionId);
      const insert=this.ledger.db.prepare('INSERT OR IGNORE INTO core_wechat_session_sources VALUES (?,?)');
      const insertExt=this.ledger.db.prepare('INSERT OR IGNORE INTO core_external_session_sources VALUES (?,?)');
      const insertRevocation=this.ledger.db.prepare('INSERT OR IGNORE INTO core_wechat_session_revocation_sources VALUES (?,?)');
      const insertDiary=this.ledger.db.prepare('INSERT OR IGNORE INTO core_wechat_session_diary_deps VALUES (?,?)');
      const updateTurn=this.ledger.db.prepare('UPDATE core_wechat_turns SET revision=? WHERE event_id=?');
      const insertLex=this.ledger.db.prepare('INSERT OR REPLACE INTO core_wechat_session_lexicon_deps(session_id,lexicon_id,revision,chat_id) VALUES (?,?,?,?)');
      const insertRelation=this.ledger.db.prepare('INSERT OR IGNORE INTO core_wechat_session_relation_deps VALUES (?,?,?,?)');
      const cancelUnsent=this.ledger.db.prepare(`UPDATE outbox SET status='cancelled'
        WHERE session_id=? AND event_id=? AND status IN ('pending','leased') AND executed_at IS NULL`);
      const otherWork=this.ledger.db.prepare('SELECT 1 FROM event_work WHERE event_id=? AND session_id<>?');
      const forgetTurn=this.ledger.db.prepare('DELETE FROM core_wechat_turns WHERE event_id=?');
      for(const request of plan.requests){
        if(!request.safe||!request.requestIds.some(id=>keep.has(id))){
          cancelUnsent.run(sessionId,request.eventId);
          // A regenerated event can already belong to a different session.
          if(otherWork.get(request.eventId,sessionId))continue;
          this.ledger.restoreAbsorbed(request.eventId,id=>this.sourceRevoked(id));
          forgetTurn.run(request.eventId);
          this.ledger.db.prepare('DELETE FROM core_wechat_diary_deps WHERE event_id=?').run(request.eventId);
          this.ledger.db.prepare(`DELETE FROM core_wechat_revocation_sources WHERE event_id=?
            AND EXISTS(SELECT 1 FROM core_wechat_source_retries WHERE event_id=?)`).run(request.eventId,request.eventId);
          this.ledger.db.prepare('DELETE FROM core_wechat_growth_deps WHERE event_id=?').run(request.eventId);
          this.ledger.db.prepare('DELETE FROM core_wechat_relation_deps WHERE event_id=?').run(request.eventId);
          this.ledger.db.prepare('DELETE FROM core_wechat_growth_dep_followups WHERE event_id=?').run(request.eventId);
          this.ledger.db.prepare('DELETE FROM core_wechat_lexicon_deps WHERE event_id=?').run(request.eventId);
          this.ledger.db.prepare(`DELETE FROM core_wechat_sources WHERE event_id=?
            AND EXISTS(SELECT 1 FROM core_wechat_source_retries WHERE event_id=?)`).run(request.eventId,request.eventId);
          this.ledger.db.prepare(`DELETE FROM core_external_sources WHERE event_id=?
            AND EXISTS(SELECT 1 FROM core_wechat_source_retries WHERE event_id=?)`).run(request.eventId,request.eventId);
          continue;
        }
        for(const source of request.sources)if(!this.sourceRevoked(source))insert.run(sessionId,source);
        for(const source of request.externalSources??[])if(!this.sourceRevoked(source))insertExt.run(sessionId,source);
        if(!otherWork.get(request.eventId,sessionId))updateTurn.run(revision,request.eventId);
        for(const source of request.revocationSources??[])if(!this.sourceRevoked(source))insertRevocation.run(sessionId,source);
        for(const dep of request.diaryDeps??[])insertDiary.run(sessionId,dep.fingerprint);
        for(const dep of request.lexiconDeps??[])insertLex.run(sessionId,dep.lexicon_id,dep.revision,dep.chat_id);
        for(const dep of request.relationDeps??[])insertRelation.run(sessionId,dep.relation_id,dep.revision,dep.stage);
      }
      if (plan.preserve === false || (plan.requests.length > 0 && keep.size === 0)) {
        this.ledger.resetSessionUsage?.(sessionId);
      }
      this.recordSession(sessionId,revision);
    });
  }

  requestSuffix(eventId) {
    return this.ledger.db.prepare('SELECT 1 FROM core_wechat_source_retries WHERE event_id=?').get(eventId)?':source-retry':'';
  }

  recordSession(id, revision = this.revision) {
    this.ledger.db.prepare('INSERT OR REPLACE INTO core_wechat_sessions VALUES (?,?)').run(id, revision);
    this.ledger.db.prepare('INSERT OR IGNORE INTO core_wechat_proof_versions VALUES (?)').run(id);
    this.ledger.db.prepare('INSERT OR IGNORE INTO core_wechat_external_proof_versions VALUES (?)').run(id);
  }

  recordTurn(eventId, revision) {
    this.ledger.db.prepare('INSERT OR REPLACE INTO core_wechat_turns VALUES (?,?)').run(eventId, revision);
  }

  sourceIds(items) {
    return [...new Set(items.flatMap(item=>[item?.sourceEventId,...(item?.sourceEventIds??[])]).filter(Boolean))];
  }

  source(eventId) {
    return withWechatSourceReader(this.ledger.db,this,this.transportFile,source=>source(eventId));
  }

  sourcesExist(ids) {
    const list = [...new Set((ids ?? []).filter(Boolean))];
    if (!list.length) return true;
    return withWechatSourceReader(this.ledger.db,this,this.transportFile,source=>list.every(id=>Boolean(source(id))));
  }

  provenSourceIds(ids) {
    if (!ids.length) return [];
    return withWechatSourceReader(this.ledger.db,this,this.transportFile,source=>ids.filter(id=>Boolean(source(id))));
  }

  recentGroupMessages(chatId,beforeSentAt,limit=100,{includeCursor=false,includeSelf=false}={}) {
    if(!this.transportFile)return [];
    const db=new DatabaseSync(this.transportFile,{readOnly:true});
    const dispositionFilter=includeSelf?"json_extract(payload,'$.disposition') IN ('text','self')":"json_extract(payload,'$.disposition')='text'";
    try {
      return db.prepare(`SELECT source_id,payload FROM observations
        WHERE json_extract(payload,'$.accountId')=? AND json_extract(payload,'$.generation')=?
          AND json_extract(payload,'$.chatId')=? AND json_extract(payload,'$.chatType')='group'
          AND json_extract(payload,'$.sourceType')='文本' AND ${dispositionFilter}
          AND json_extract(payload,'$.sentAt')<?
        ORDER BY json_extract(payload,'$.sentAt') DESC,rowid DESC LIMIT ?`)
        .all(this.accountId,this.generation,chatId,beforeSentAt,Math.max(1,Math.min(100,limit)))
        .map(row=>{
          const event=JSON.parse(row.payload);
          const {senderId,sentAt,isQuote,quotedSourceId,quotedSenderId,quoteToSelf,mentionedSelf,disposition}=event;
          let text=event.text;
          const isSelf=disposition==='self';
          if(isSelf&&typeof text==='string'){
            const prefix=[this.accountId+':\r\n',this.accountId+':\n'].find(value=>text.startsWith(value));
            if(prefix)text=text.slice(prefix.length);
          }
          return{eventId:row.source_id,senderId,text,sentAt,...(includeCursor?{sourceCursor:event.sourceCursor}:{}),
            ...(isSelf?{isSelf:true}:{}),
            ...(isQuote?{isQuote}:{}),...(quotedSourceId?{quotedSourceId,quotedSenderId,quoteToSelf}:{}),
            ...(mentionedSelf===true?{mentionedSelf:true}:{})};
        });
    } finally {db.close();}
  }

  groupMessagesAfter(chatId, { afterSentAt = 0, afterEventId = '', limit = 50, includeSelf = true } = {}) {
    if (!this.transportFile) return [];
    const db = new DatabaseSync(this.transportFile, { readOnly: true });
    const dispositionFilter = includeSelf
      ? "json_extract(payload,'$.disposition') IN ('text','self')"
      : "json_extract(payload,'$.disposition')='text'";
    try {
      let cursorRow = null;
      if (afterEventId) {
        cursorRow = db.prepare(`SELECT rowid, json_extract(payload,'$.sentAt') AS sentAt FROM observations
          WHERE source_id=? AND json_extract(payload,'$.accountId')=? AND json_extract(payload,'$.generation')=?
            AND json_extract(payload,'$.chatId')=? LIMIT 1`).get(afterEventId, this.accountId, this.generation, chatId);
      }
      const clampedLimit = Math.max(1, Math.min(100, Number(limit) || 50));
      const baseWhere = `json_extract(payload,'$.accountId')=? AND json_extract(payload,'$.generation')=?
          AND json_extract(payload,'$.chatId')=? AND json_extract(payload,'$.chatType')='group'
          AND json_extract(payload,'$.sourceType')='文本' AND ${dispositionFilter}`;
      const rows = cursorRow && Number.isFinite(Number(cursorRow.sentAt))
        ? db.prepare(`SELECT source_id,payload FROM observations
            WHERE ${baseWhere}
              AND (json_extract(payload,'$.sentAt')>? OR (json_extract(payload,'$.sentAt')=? AND rowid>?))
            ORDER BY json_extract(payload,'$.sentAt') ASC,rowid ASC LIMIT ?`)
            .all(this.accountId, this.generation, chatId, Number(cursorRow.sentAt), Number(cursorRow.sentAt), Number(cursorRow.rowid), clampedLimit)
        : db.prepare(`SELECT source_id,payload FROM observations
            WHERE ${baseWhere} AND json_extract(payload,'$.sentAt')>?
            ORDER BY json_extract(payload,'$.sentAt') ASC,rowid ASC LIMIT ?`)
            .all(this.accountId, this.generation, chatId, afterSentAt > 0 ? Number(afterSentAt) : -1, clampedLimit);
      return rows.map(row => {
        const event = JSON.parse(row.payload);
        const { senderId, sentAt, isQuote, quotedSourceId, quotedSenderId, quoteToSelf, mentionedSelf, disposition } = event;
        let text = event.text;
        const isSelf = disposition === 'self';
        if (isSelf && typeof text === 'string') {
          const prefix = [this.accountId + ':\r\n', this.accountId + ':\n'].find(value => text.startsWith(value));
          if (prefix) text = text.slice(prefix.length);
        }
        return {
          eventId: row.source_id,
          senderId,
          text,
          sentAt,
          ...(isSelf ? { isSelf: true } : {}),
          ...(isQuote ? { isQuote } : {}),
          ...(quotedSourceId ? { quotedSourceId, quotedSenderId, quoteToSelf } : {}),
          ...(mentionedSelf === true ? { mentionedSelf: true } : {}),
        };
      });
    } finally {
      db.close();
    }
  }

  recentGroupImages(chatId,beforeSentAt,sinceSentAt=0,limit=6) {
    if(!this.transportFile)return [];
    const db=new DatabaseSync(this.transportFile,{readOnly:true});
    try {
      return db.prepare(`SELECT source_id,payload FROM observations
        WHERE json_extract(payload,'$.accountId')=? AND json_extract(payload,'$.generation')=?
          AND json_extract(payload,'$.chatId')=? AND json_extract(payload,'$.chatType')='group'
          AND json_extract(payload,'$.disposition')='media' AND json_extract(payload,'$.sourceType')='图片'
          AND json_extract(payload,'$.media.path') IS NOT NULL
          AND json_extract(payload,'$.sentAt')>=? AND json_extract(payload,'$.sentAt')<=?
        ORDER BY json_extract(payload,'$.sentAt') DESC,rowid DESC LIMIT ?`)
        .all(this.accountId,this.generation,chatId,sinceSentAt,beforeSentAt,Math.max(1,Math.min(12,limit)))
        .filter(row=>!this.sourceRevoked(row.source_id))
        .map(row=>JSON.parse(row.payload))
        .map(ev=>({
          eventId:ev.sourceId,accountId:ev.accountId,generation:ev.generation,chatId:ev.chatId,chatType:ev.chatType,
          senderId:ev.senderId,sentAt:ev.sentAt,kind:'image',text:'[图片]',media:ev.media,
        }));
    } finally {db.close();}
  }

  quotedGroupText(event) {
    const id=event.quotedSourceId;
    if(!id||this.sourceRevoked(id))return '';
    const proof=this.source(id);
    if(!proof||proof.chatId!==event.chatId||proof.chatType!=='group'||proof.senderId!==event.quotedSenderId)return '';
    if(!this.canRead(event,{eventId:id,accountId:this.accountId,generation:this.generation,...proof}))return '';
    const row=this.ledger.db.prepare('SELECT payload FROM inbox WHERE event_id=?').get(id);
    if(row)return JSON.parse(row.payload).text;
    if(!this.transportFile)return '';
    const db=new DatabaseSync(this.transportFile,{readOnly:true});
    try{
      const observation=db.prepare('SELECT payload FROM observations WHERE source_id=?').get(id);
      const text=(observation?JSON.parse(observation.payload).text:'')??'';
      const prefix=[proof.senderId+':\r\n',proof.senderId+':\n'].find(value=>text.startsWith(value));
      return prefix?text.slice(prefix.length):text;
    }finally{db.close();}
  }

  track(eventId, sessionId, ids) {
    const put=this.ledger.db.prepare('INSERT OR IGNORE INTO core_wechat_sources VALUES (?,?)');
    const remember=this.ledger.db.prepare('INSERT OR IGNORE INTO core_wechat_session_sources VALUES (?,?)');
    const putExt=this.ledger.db.prepare('INSERT OR IGNORE INTO core_external_sources VALUES (?,?)');
    const rememberExt=this.ledger.db.prepare('INSERT OR IGNORE INTO core_external_session_sources VALUES (?,?)');
    const isNonTextInbox=this.ledger.db.prepare("SELECT 1 FROM inbox WHERE event_id=? AND json_extract(payload,'$.kind')<>'text'");
    for(const id of new Set(ids)){
      if(typeof id!=='string')continue;
      if(id.startsWith('wxdb:')){
        if(isNonTextInbox.get(id))continue;
        if(id===eventId&&!this.source(id))continue;
        if(id!==eventId)put.run(eventId,id);
        if(sessionId)remember.run(sessionId,id);
      }else if(id.startsWith('coopanion:')){
        putExt.run(eventId,id);
        if(sessionId)rememberExt.run(sessionId,id);
      }
    }
  }

  inherit(eventId,sessionId){
    this.ledger.db.prepare(`INSERT OR IGNORE INTO core_wechat_sources
      SELECT ?,source_id FROM core_wechat_session_sources WHERE session_id=? AND source_id<>?`).run(eventId,sessionId,eventId);
    this.ledger.db.prepare(`INSERT OR IGNORE INTO core_external_sources
      SELECT ?,source_id FROM core_external_session_sources WHERE session_id=?`).run(eventId,sessionId);
    this.ledger.db.prepare(`INSERT OR IGNORE INTO core_wechat_revocation_sources
      SELECT ?,source_id FROM core_wechat_session_revocation_sources WHERE session_id=?`).run(eventId,sessionId);
    this.ledger.db.prepare(`INSERT OR IGNORE INTO core_wechat_diary_deps
      SELECT ?,fingerprint FROM core_wechat_session_diary_deps WHERE session_id=?`).run(eventId,sessionId);
    this.ledger.db.prepare(`INSERT OR IGNORE INTO core_wechat_lexicon_deps(event_id,lexicon_id,revision,chat_id)
      SELECT ?,lexicon_id,revision,chat_id FROM core_wechat_session_lexicon_deps WHERE session_id=?`).run(eventId,sessionId);
    this.ledger.db.prepare(`INSERT OR IGNORE INTO core_wechat_relation_deps
      SELECT ?,relation_id,revision,stage FROM core_wechat_session_relation_deps WHERE session_id=?`).run(eventId,sessionId);
  }

  rememberTurnSources(eventId,sessionId,isText){
    this.ledger.db.prepare(`INSERT OR IGNORE INTO core_wechat_session_sources
      SELECT ?,source_id FROM core_wechat_sources WHERE event_id=?`).run(sessionId,eventId);
    this.ledger.db.prepare(`INSERT OR IGNORE INTO core_external_session_sources
      SELECT ?,source_id FROM core_external_sources WHERE event_id=?`).run(sessionId,eventId);
    this.ledger.db.prepare(`INSERT OR IGNORE INTO core_wechat_session_revocation_sources
      SELECT ?,source_id FROM core_wechat_revocation_sources WHERE event_id=?`).run(sessionId,eventId);
    this.ledger.db.prepare(`INSERT OR IGNORE INTO core_wechat_session_diary_deps
      SELECT ?,fingerprint FROM core_wechat_diary_deps WHERE event_id=?`).run(sessionId,eventId);
    this.ledger.db.prepare(`INSERT OR REPLACE INTO core_wechat_session_lexicon_deps(session_id,lexicon_id,revision,chat_id)
      SELECT ?,lexicon_id,revision,chat_id FROM core_wechat_lexicon_deps WHERE event_id=?`).run(sessionId,eventId);
    this.ledger.db.prepare(`INSERT OR IGNORE INTO core_wechat_session_relation_deps
      SELECT ?,relation_id,revision,stage FROM core_wechat_relation_deps WHERE event_id=?`).run(sessionId,eventId);
    if(isText)this.track(eventId,sessionId,[eventId]);
  }

  sessionFull(sessionId){
    return this.#sessionSources(sessionId).size>=maxSessionSources-maxSources;
  }

  trackLexiconDeps(eventId, deps, sessionId = null) {
    if (!eventId || !Array.isArray(deps) || !deps.length) return;
    const put = this.ledger.db.prepare(`INSERT OR REPLACE INTO core_wechat_lexicon_deps(event_id,lexicon_id,revision,chat_id)
      VALUES (?,?,?,?)`);
    const putSession = sessionId
      ? this.ledger.db.prepare(`INSERT OR REPLACE INTO core_wechat_session_lexicon_deps(session_id,lexicon_id,revision,chat_id)
          VALUES (?,?,?,?)`)
      : null;
    for (const dep of deps) {
      if (dep?.lexiconId && Number.isInteger(dep.revision) && dep?.chatId) {
        put.run(eventId, String(dep.lexiconId), dep.revision, String(dep.chatId));
        putSession?.run(sessionId, String(dep.lexiconId), dep.revision, String(dep.chatId));
      }
    }
  }

  trackGrowthDeps(eventId, deps) {
    if (!eventId || !Array.isArray(deps) || !deps.length) return;
    const put = this.ledger.db.prepare('INSERT OR REPLACE INTO core_wechat_growth_deps(event_id,growth_id,revision) VALUES (?,?,?)');
    const putFollowup = this.ledger.db.prepare('INSERT OR REPLACE INTO core_wechat_growth_dep_followups(event_id,growth_id,followup_schedule) VALUES (?,?,?)');
    const delFollowup = this.ledger.db.prepare('DELETE FROM core_wechat_growth_dep_followups WHERE event_id=? AND growth_id=?');
    for (const dep of deps) {
      if (dep?.growthId && Number.isInteger(dep.revision)) {
        const gid = String(dep.growthId);
        put.run(eventId, gid, dep.revision);
        if (Number.isInteger(dep.followupSchedule)) putFollowup.run(eventId, gid, dep.followupSchedule);
        else delFollowup.run(eventId, gid);
      }
    }
  }

  trackRelationDeps(eventId, deps) {
    if (!deps?.length) return;
    const put = this.ledger.db.prepare('INSERT OR IGNORE INTO core_wechat_relation_deps VALUES (?,?,?,?)');
    for (const { relationId, revision, stage } of deps) put.run(eventId, relationId, revision, stage);
  }

  recordThreadFollowup(origin, evidence, commandId) {
    if (origin.chatType!=='private' || evidence.kind!=='observed-self-message' ||
        this.sourceRevoked(evidence.messageId) || this.sourceRevoked(origin.eventId)) return;
    const proactive = origin.proactiveKind==='thread-followup';
    if (origin.origin==='proactive' && !proactive) return;
    const deps = this.ledger.db.prepare(`SELECT growth_id,followup_schedule FROM core_wechat_growth_dep_followups
      WHERE event_id=?`).all(origin.eventId);
    if (!deps.length) return;
    const db = this.policy.store.db;
    const scope = JSON.stringify([origin.accountId,'private',origin.chatId]);
    const read = db.prepare(`SELECT * FROM growth_entries WHERE id=? AND schedule_revision=? AND scope=? AND subject=?
      AND kind='thread' AND last_followup_at IS NULL`);
    const rows = deps.map(dep=>read.get(dep.growth_id,dep.followup_schedule,scope,origin.chatId)).filter(Boolean);
    if(!rows.length)return;
    const prior = !proactive && this.ledger.db.prepare(`SELECT json_extract(p.result,'$.evidence.text') AS text,
      json_extract(p.result,'$.evidence.messageId') AS message_id FROM outbox c JOIN outbox p
      ON c.event_id=p.event_id AND c.turn_id=p.turn_id AND c.session_id=p.session_id AND p.bubble=c.bubble-1
      WHERE c.command_id=? AND p.status='confirmed'`).get(commandId);
    const previous = prior?.text&&!this.sourceRevoked(prior.message_id)?prior.text:'';
    const matched = proactive ? rows : threadResultQuestions(rows,evidence.text,origin.text,previous);
    const mark = db.prepare('UPDATE growth_entries SET last_followup_at=?, last_followup_event_id=? WHERE id=? AND schedule_revision=? AND last_followup_at IS NULL');
    for (const row of matched) mark.run(evidence.observedAt,origin.eventId,row.id,row.schedule_revision);
  }

  #sessionSources(sessionId) {
    const rows=this.ledger.db.prepare(`SELECT source_id FROM core_wechat_session_sources WHERE session_id=?
      UNION SELECT source_id FROM core_external_session_sources WHERE session_id=?
      UNION SELECT source_id FROM core_wechat_session_revocation_sources WHERE session_id=?`).all(sessionId,sessionId,sessionId);
    return new Set(rows.map(row=>row.source_id));
  }

  fitsSession(sessionId, ids, revocationIds = []) {
    const sources=this.#sessionSources(sessionId);
    for(const id of ids)if(typeof id==='string'&&(id.startsWith('wxdb:')||id.startsWith('coopanion:')))sources.add(id);
    for(const id of revocationIds)sources.add(id);
    return sources.size<=maxSessionSources;
  }

  // Derived material can also depend on archives, work summaries, and desktop events.
  // Their revocation keys do not represent a WeChat transport proof.
  trackRevocationSources(eventId, ids) {
    const put=this.ledger.db.prepare('INSERT OR IGNORE INTO core_wechat_revocation_sources VALUES (?,?)');
    for(const id of new Set(ids))if(typeof id==='string'&&id&&id!==eventId)put.run(eventId,id);
  }

  trackDiaryDep(eventId, fingerprint) {
    if (fingerprint) this.ledger.db.prepare('INSERT OR IGNORE INTO core_wechat_diary_deps VALUES (?,?)').run(eventId, fingerprint);
  }

  #revocationSources(eventId) {
    return this.ledger.db.prepare(`SELECT source_id FROM core_external_sources WHERE event_id=?
      UNION SELECT source_id FROM core_wechat_revocation_sources WHERE event_id=? LIMIT ?`)
      .all(eventId,eventId,maxSessionSources+1);
  }

  dependencies(eventId){
    const extRows=this.#revocationSources(eventId);
    if(extRows.length>maxSessionSources||extRows.some(row=>this.sourceRevoked(row.source_id)))return null;
    const rows=this.ledger.db.prepare('SELECT source_id FROM core_wechat_sources WHERE event_id=? ORDER BY source_id LIMIT ?').all(eventId,maxSessionSources+1);
    if(new Set([...rows,...extRows].map(row=>row.source_id)).size>maxSessionSources)return null;
    if(rows.some(row=>this.sourceRevoked(row.source_id)))return null;
    const proofs=withWechatSourceReader(this.ledger.db,this,this.transportFile,
      source=>rows.map(row=>source(row.source_id)));
    return proofs.includes(null)?null:proofs;
  }

  hasRevokedObservation(notice) {
    return hasRevokedObservation(this.transportFile,notice);
  }

  revokeWechatSource(sourceId) {
    this.policy.revokeWechatSource(sourceId);
    this.groupLexicon?.revokeSource?.(sourceId);
    // Invalidate only drafts that actually use this source. Other turns in the
    // same session are held by prune() until the existing repair path runs.
    this.ledger.tx(()=>{
      const affected=this.ledger.db.prepare(`SELECT event_id FROM core_wechat_sources WHERE source_id=?
        UNION SELECT event_id FROM core_wechat_revocation_sources WHERE source_id=?`).all(sourceId,sourceId);
      const cancel=this.ledger.db.prepare(`UPDATE outbox SET status='cancelled'
        WHERE event_id=? AND executed_at IS NULL AND status IN ('pending','leased')`);
      for(const {event_id:id} of affected){
        cancel.run(id);
        this.ledger.restoreAbsorbed(id,source=>this.sourceRevoked(source));
      }
    });
    this.prune();
  }

  sourceChanged(eventId,sourceId){
    if(sourceId!==eventId&&!this.ledger.db.prepare(`SELECT 1 FROM core_wechat_sources WHERE event_id=? AND source_id=?
      UNION ALL SELECT 1 FROM core_wechat_revocation_sources WHERE event_id=? AND source_id=?
      UNION ALL SELECT 1 FROM core_external_sources WHERE event_id=? AND source_id=? LIMIT 1`)
        .get(eventId,sourceId,eventId,sourceId,eventId,sourceId))return false;
    this.policy.revokeWechatSource(sourceId);
    try{this.groupLexicon?.revokeSource?.(sourceId);}catch{}
    if(eventId.startsWith('proactive:'))return true;
    // A failed pre-action reply can be regenerated in a clean session. Keep
    // its old outbox record and allow at most one regeneration per source event.
    this.ledger.tx(()=>{
      this.ledger.restoreAbsorbed(eventId,id=>this.sourceRevoked(id));
      if(this.sourceRevoked(eventId))return;
      if(this.ledger.db.prepare('SELECT state FROM inbox WHERE event_id=?').get(eventId)?.state==='cancelled')return;
      const replies=this.ledger.db.prepare('SELECT status,executed_at,result FROM outbox WHERE event_id=?').all(eventId);
      if(!replies.length||!replies.every(isUnsentReply))return;
      if(!this.ledger.db.prepare('INSERT OR IGNORE INTO core_wechat_source_retries VALUES (?)').run(eventId).changes)return;
      this.ledger.db.prepare('DELETE FROM event_work WHERE event_id=?').run(eventId);
      this.ledger.db.prepare("UPDATE inbox SET state='received' WHERE event_id=? AND state='outbox-created'").run(eventId);
    });
    return true;
  }

  canReply(eventId) {
    if(this.sourceRevoked(eventId))return false;
    if(this.#revocationSources(eventId).some(row=>this.sourceRevoked(row.source_id)))return false;
    const diaryDeps=this.ledger.db.prepare('SELECT fingerprint FROM core_wechat_diary_deps WHERE event_id=?').all(eventId);
    if(!this.#diaryDepsValid(diaryDeps))return false;
    const relationDeps=this.ledger.db.prepare('SELECT relation_id,revision,stage FROM core_wechat_relation_deps WHERE event_id=?').all(eventId);
    if(!this.#relationDepsValid(relationDeps))return false;
    const turn=this.ledger.db.prepare(`SELECT t.revision,w.session_id FROM core_wechat_turns t
      LEFT JOIN event_work w USING(event_id) WHERE t.event_id=?`).get(eventId);
    if(turn?.revision!==this.revision||(turn.session_id&&!this.sessionCurrent(turn.session_id)))return false;
    if(eventId.startsWith('proactive:')&&!turn.session_id){
      const direct=this.ledger.db.prepare('SELECT session_id FROM outbox WHERE event_id=? LIMIT 1').get(eventId);
      if(direct&&!this.sessionCurrent(direct.session_id))return false;
    }
    const growthDeps=this.ledger.db.prepare(`SELECT d.growth_id,d.revision,f.followup_schedule
      FROM core_wechat_growth_deps d
      LEFT JOIN core_wechat_growth_dep_followups f ON f.event_id=d.event_id AND f.growth_id=d.growth_id
      WHERE d.event_id=?`).all(eventId);
    if(growthDeps.length){
      try{
        const readEntry=this.policy.store.db.prepare('SELECT * FROM growth_entries WHERE id=?');
        const nowMs=this.policy.store.now?.()??Date.now();
        for(const dep of growthDeps){
          const current=readEntry.get(dep.growth_id);
          if(!current||this.sourceRevoked(current.event_id))return false;
          // Current turn mutated this growth entry itself (e.g. same-turn preference correction or thread resolve/reschedule);
          // do not let a turn's own in-turn update cancel its own reply.
          const selfMutated=!eventId.startsWith('proactive:')&&current.last_actor_event_id===eventId;
          if(!selfMutated&&(current.revision!==dep.revision||!['candidate','stable'].includes(current.stage)||!growthIsCurrent(current,nowMs)))return false;
          if(dep.followup_schedule!=null&&!selfMutated){
            const sameTurnAsked=current.last_followup_event_id===eventId&&current.followup_until!=null&&current.followup_until>nowMs;
            if(current.schedule_revision!==dep.followup_schedule||(threadPhase(current,nowMs)!=='followup'&&!sameTurnAsked))return false;
          }
        }
      }catch{return false;}
    }
    if(growthDeps.some(dep=>dep.followup_schedule!=null)&&this.ledger.db.prepare('SELECT source_id FROM core_wechat_sources WHERE event_id=?').all(eventId)
        .some(row=>this.sourceRevoked(row.source_id)))return false;
    const lexiconDeps=this.ledger.db.prepare('SELECT lexicon_id,revision,chat_id FROM core_wechat_lexicon_deps WHERE event_id=?').all(eventId);
    if(!this.#lexiconDepsValid(lexiconDeps))return false;
    const absorbed=this.ledger.db.prepare('SELECT event_id FROM absorbed_group_events WHERE parent_event_id=?').all(eventId);
    if(absorbed.some(row=>this.sourceRevoked(row.event_id)))return false;
    return true;
  }

  sourceRevoked(eventId){
    return this.policy.sourceIsRevoked?.(eventId)===true;
  }

  canRead(event, source, { mode } = {}) {
    if(!this.source(source.eventId))return false;
    const destination = this.policy.resolveWechat(event);
    return mode ? this.policy.authorizeSource(destination, source, { mode })
      : this.policy.authorizeSameConversationSource(destination, source);
  }

  pendingRepairs() {
    const rows = this.ledger.db.prepare(`SELECT DISTINCT o.session_id,o.chat_id,s.revision,
        json_extract(i.payload,'$.chatType') AS chat_type
      FROM outbox o JOIN core_wechat_sessions s USING(session_id) JOIN inbox i USING(event_id)
      WHERE o.account_id=? AND o.status IN ('pending','leased') AND o.executed_at IS NULL
        AND json_extract(i.payload,'$.generation')=?`).all(this.accountId,this.generation);
    return rows.filter(row => !this.sessionCurrent(row.session_id) &&
      (row.revision === this.revision || this.policy.canPreserveUnrelatedSince?.(row.revision) === true));
  }

  prune() {
    // Match the partial index predicate so the idle check avoids scanning historical rows.
    if(!this.ledger.db.prepare(`SELECT 1 FROM outbox WHERE account_id=?
      AND status IN ('pending','leased','executing','unknown')
      AND status IN ('pending','leased') AND executed_at IS NULL LIMIT 1`).get(this.accountId))return [];
    const awaitingRepair = this.pendingRepairs().map(row => row.session_id);
    this.ledger.tx(()=>{
      const cancelled=this.ledger.db.prepare(`UPDATE outbox SET status='cancelled'
        WHERE status IN ('pending','leased') AND executed_at IS NULL
        AND account_id=?
        AND session_id NOT IN (SELECT value FROM json_each(?))
        AND EXISTS (SELECT 1 FROM inbox i WHERE i.event_id=outbox.event_id AND json_extract(i.payload,'$.generation')=?)
        AND NOT EXISTS (SELECT 1 FROM core_wechat_turns t WHERE t.event_id=outbox.event_id AND t.revision=?)
        RETURNING event_id`).all(this.accountId,JSON.stringify(awaitingRepair),this.generation,this.revision);
      for(const eventId of new Set(cancelled.map(row=>row.event_id)))this.ledger.restoreAbsorbed(eventId,id=>this.sourceRevoked(id));
    });
    return awaitingRepair;
  }
}

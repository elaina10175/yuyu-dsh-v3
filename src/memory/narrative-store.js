import { createHash } from 'node:crypto';
import { Segments } from './segments.js';
import { keywordsFor } from './cross-channel.js';

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const day = 86400000;
const normalizeSearchText = value => String(value ?? '').normalize('NFKC').toLowerCase();
const platform = channel => channel === 'coopanion' ? 'pet' : channel;
const required = value => {
  if (typeof value !== 'string' || !value.trim()) throw new TypeError('无效的叙事来源');
  return value.trim();
};

export function normalizeDialogue(input) {
  const channel = input.channel === 'pet' ? 'coopanion' : required(input.channel);
  const accountId = required(input.accountId), epoch = required(input.epoch), eventId = required(input.eventId);
  const chatId = required(input.chatId ?? input.conversationId);
  const chatType = input.chatType ?? (channel === 'coopanion' ? 'desktop' : chatId.endsWith('@chatroom') ? 'group' : 'private');
  const role = input.role ?? (input.isSelf ? 'assistant' : 'user');
  const subject = required(input.subject ?? input.speakerId ?? (role === 'assistant' ? accountId : null));
  const originId = input.originId || input.groupAnchorId || null, quotedSourceId = input.quotedSourceId || null;
  const occurredAt = typeof input.occurredAt === 'string' ? Date.parse(input.occurredAt) : input.occurredAt;
  const text = required(input.text).replace(/\r\n?/g, '\n');
  if (!['wechat','coopanion'].includes(channel) || !['user','assistant'].includes(role) ||
      !(channel === 'wechat' ? ['private','group'] : ['desktop']).includes(chatType) ||
      !Number.isSafeInteger(occurredAt) || occurredAt < 0 || !Number.isFinite(new Date(occurredAt).getTime())) {
    throw new TypeError('无效的叙事元数据');
  }
  for (const id of [originId, quotedSourceId]) if (id != null) required(id);
  const source = [channel, accountId, epoch, eventId];
  const digest = hash([...source, chatId, chatType, role, subject, occurredAt, text, originId, quotedSourceId]);
  return { id: 'yuyu-dialogue:' + hash(source), channel, accountId, epoch, eventId, chatId, chatType,
    scope: JSON.stringify([accountId,chatType,chatId]), role, subject, occurredAt, text, originId, quotedSourceId, digest };
}

const live = `e.visible_state='active' AND e.text<>'' AND NOT EXISTS(
  SELECT 1 FROM revocations.core_revoked_sources WHERE event_id IN (e.event_id,e.origin_id,e.quoted_source_id))`;
const retention = `CREATE TABLE IF NOT EXISTS narrative_retention(
  id TEXT PRIMARY KEY, scope TEXT NOT NULL, pinned INTEGER, last_seen INTEGER, seen_day INTEGER, recalls INTEGER NOT NULL DEFAULT 0)`;

export class NarrativeStore {
  constructor(store) {
    this.store = store;
    this.db = store.db;
    this.source = 'yuyu-native';
    this.db.function('normalize_search_text', { deterministic: true }, normalizeSearchText);
    this.db.exec(`CREATE TABLE IF NOT EXISTS narrative_entries(
      id TEXT PRIMARY KEY, channel TEXT NOT NULL, account_id TEXT NOT NULL, epoch TEXT NOT NULL,
      chat_id TEXT NOT NULL, chat_type TEXT NOT NULL, scope TEXT NOT NULL, subject TEXT NOT NULL,
      event_id TEXT NOT NULL, origin_id TEXT, quoted_source_id TEXT,
      role TEXT NOT NULL CHECK(role IN ('user','assistant')), is_self INTEGER NOT NULL DEFAULT 0,
      text TEXT NOT NULL, content_hash TEXT NOT NULL, occurred_at INTEGER NOT NULL, created_at INTEGER NOT NULL,
      importance INTEGER NOT NULL DEFAULT 32, clarity TEXT NOT NULL DEFAULT 'clear', pinned INTEGER,
      visible_state TEXT NOT NULL DEFAULT 'active', UNIQUE(channel,account_id,epoch,event_id));
      CREATE INDEX IF NOT EXISTS narrative_conv_time ON narrative_entries(channel,account_id,epoch,chat_id,chat_type,occurred_at);
      CREATE INDEX IF NOT EXISTS narrative_scope_time ON narrative_entries(scope,occurred_at DESC);
      CREATE INDEX IF NOT EXISTS narrative_event_lookup ON narrative_entries(event_id);
      ${retention};
      CREATE TABLE IF NOT EXISTS narrative_imported_hot(id TEXT PRIMARY KEY,imported_at INTEGER NOT NULL);
      INSERT OR IGNORE INTO settings(key,value) VALUES ('narrative_revision','0');
      CREATE TRIGGER IF NOT EXISTS narrative_insert_revision AFTER INSERT ON narrative_entries
        BEGIN UPDATE settings SET value=value+1 WHERE key='narrative_revision'; END;
      CREATE TRIGGER IF NOT EXISTS narrative_update_revision AFTER UPDATE ON narrative_entries
        BEGIN UPDATE settings SET value=value+1 WHERE key='narrative_revision'; END;
      CREATE TRIGGER IF NOT EXISTS narrative_delete_revision AFTER DELETE ON narrative_entries
        BEGIN UPDATE settings SET value=value+1 WHERE key='narrative_revision'; END;`);
    this.find = this.db.prepare('SELECT * FROM narrative_entries e WHERE channel=? AND account_id=? AND epoch=? AND event_id=?');
    this.byId = this.db.prepare(`SELECT * FROM narrative_entries e WHERE id=? AND ${live}`);
    this.byFact = this.db.prepare('SELECT * FROM facts WHERE id=?');
    this.insert = this.db.prepare(`INSERT INTO narrative_entries
      (id,channel,account_id,epoch,chat_id,chat_type,scope,subject,event_id,origin_id,quoted_source_id,role,
       is_self,text,content_hash,occurred_at,created_at,importance,clarity,pinned)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    store.narrative=this;
    this.segments=store.segments=new Segments(store);
    if(!store.meta('segments_v1'))store.tx(()=>{
      for(const row of this.db.prepare(`SELECT e.*,r.last_seen,r.seen_day,r.recalls,h.imported_at AS hot,
        coalesce(r.pinned,e.pinned) AS retained FROM narrative_entries e LEFT JOIN narrative_retention r USING(id)
        LEFT JOIN narrative_imported_hot h USING(id) WHERE ${live} ORDER BY e.occurred_at,e.rowid`).iterate())
        this.segments.append({...row,pinned:row.retained},row);
      store.setMeta('segments_v1','1');
    });
  }
  runDecay(options){return this.segments.runDecay(options);}
  rehearseSegment(id,options){return this.segments.rehearseSegment(id,options);}

  revision() { return Number(this.store.meta('narrative_revision')); }
  version() { return this.revision(); }
  batch(fn) { return this.store.tx(fn); }
  appendBatch(entries) { return this.batch(() => entries.map(entry => this.addDialogue(entry))); }
  // 事实直接使用当前行，避免副本在更正、遗忘后继续命中。
  addFact(row) { return Boolean(this.get('yuyu-fact:' + row.id)); }
  flush() {}
  getBySource({channel,accountId,epoch,eventId}) {
    return this.find.get(channel === 'pet' ? 'coopanion' : channel,accountId,epoch,eventId) ?? null;
  }
  addDialogue(input) {
    if(!this.db.isTransaction)return this.batch(()=>this.addDialogue(input));
    const n = normalizeDialogue(input);
    if ([n.eventId,n.originId,n.quotedSourceId].some(id => id && this.store.policy.sourceIsRevoked(id))) return false;
    const previous = this.getBySource(n);
    if (previous) {
      if (!previous.text || previous.visible_state !== 'active' || previous.content_hash === n.digest) return false;
      throw new Error('同一记忆来源的内容冲突');
    }
    this.insert.run(n.id,n.channel,n.accountId,n.epoch,n.chatId,n.chatType,n.scope,n.subject,n.eventId,
      n.originId,n.quotedSourceId,n.role,Number(n.role === 'assistant'),n.text,n.digest,n.occurredAt,this.store.now(),
      input.importance ?? 32,input.clarity ?? 'clear',input.pinned == null ? null : Number(input.pinned));
    this.segments.append(this.getBySource(n),input);
    return true;
  }
  redact() {
    return this.db.prepare(`UPDATE narrative_entries AS e SET text='',visible_state='revoked'
      WHERE (text<>'' OR visible_state<>'revoked') AND EXISTS(
        SELECT 1 FROM revocations.core_revoked_sources WHERE event_id IN (e.event_id,e.origin_id,e.quoted_source_id))`).run().changes;
  }
  #record(row, fact = false) {
    if (!row || (fact && !this.store.policy.isActive(row))) return null;
    const legacyDigest = fact ? null : hash({
      role: row.role,
      occurredAt: row.occurred_at,
      text: row.text,
      originId: row.origin_id ?? '',
      subject: row.subject,
      chatId: row.chat_id,
    });
    return { id: fact ? 'yuyu-fact:' + row.id : row.id, source: fact ? 'yuyu-fact' : 'yuyu-dialogue',
      platform: platform(fact ? row.platform : row.channel), isSelf: row.is_self === 1,
      kind: fact ? row.type : 'dialogue', text: row.text, importance: row.importance, clarity: row.clarity ?? 'clear',
      createdAt: new Date(row.occurred_at ?? row.created_at).toISOString(),
      narrative: {accountId:row.account_id,epoch:row.epoch,chatId:row.chat_id,chatType:row.chat_type,
        subject:row.subject,eventId:row.event_id,originId:row.origin_id ?? null,quotedSourceId:row.quoted_source_id ?? null,
        isQuote:Boolean(row.quoted_source_id),digest:row.content_hash,...(legacyDigest ? { legacyDigest } : {})} };
  }
  get(id) {
    if (typeof id !== 'string') return null;
    return id.startsWith('yuyu-fact:') ? this.#record(this.byFact.get(id.slice('yuyu-fact:'.length)), true) : this.#record(this.byId.get(id));
  }
  dialogue(source) {
    const row = this.getBySource(source);
    return row ? this.get(row.id) : null;
  }
  conversation({accountId,epoch,chatId,chatType,channel = chatType === 'desktop' ? 'coopanion' : 'wechat'}, limit = 200) {
    return this.db.prepare(`SELECT * FROM narrative_entries e WHERE channel=? AND account_id=? AND epoch=? AND chat_id=? AND chat_type=?
      AND ${live} ORDER BY occurred_at DESC,rowid DESC LIMIT ?`).all(channel,accountId,epoch,chatId,chatType,limit).map(row=>this.#record(row));
  }
  *iterateUserDialogues({accountId,epoch,chats,desktops}) {
    const sql = `SELECT event_id AS eventId,origin_id AS originId,quoted_source_id AS quotedSourceId,
      subject AS speaker,role,chat_id AS chatId,chat_type AS chatType,occurred_at AS occurredAt,text AS body,'text' AS kind
      FROM narrative_entries e WHERE role='user' AND channel=? AND account_id=? AND epoch=? AND chat_id=? AND chat_type=? AND `+live;
    const wechat = this.db.prepare(sql);
    for (const [id,type] of chats) {
      if (type==='private'||type==='group') yield* wechat.iterate('wechat',accountId,epoch,id,type);
    }
    const desktop = this.db.prepare(sql+' AND subject=?');
    for (const [id,generation,subject] of desktops)
      yield* desktop.iterate('coopanion',id,generation,'desktop-private','desktop',subject);
  }
  confirmedShares(destination, terms, {recentFallback = false, limit = 120} = {}) {
    const {accountId,epoch,chatId}=destination;
    if(destination.channel!=='wechat'||destination.chatType!=='private'||this.store.policy.identity.principal(destination)!=='person:owner')return [];
    const rows = this.db.prepare(`SELECT event_id,text AS body,content_hash,occurred_at FROM narrative_entries e
      WHERE channel='wechat' AND account_id=? AND epoch=? AND chat_id=? AND chat_type='private'
        AND subject=account_id AND role='assistant' AND origin_id IS NULL AND ${live} ORDER BY occurred_at DESC`)
      .all(accountId,epoch,chatId);
    if (terms===undefined) return rows.slice(0,limit || undefined);
    const hits = rows.filter(row => terms.some(term => row.body.toLowerCase().includes(term)));
    return hits.length ? hits.slice(0,limit || undefined) : recentFallback ? rows.slice(0,2) : [];
  }
  daily(options) { return this.#search(options, true); }
  search(options) { return this.#search(options, false); }
  #search({query = '', accepts = () => true, limit = 50, destination} = {}, hot) {
    const q = String(query??'').slice(0,500).trim().normalize('NFKC').toLowerCase();
    const terms = keywordsFor(q);
    // 先在 SQLite 内筛掉不匹配正文，候选经过权限检查后才截取结果。
    const needles = [...new Set([q,...terms])].filter(Boolean);
    const filter = needles.length ? ' AND ('+needles.map(()=>'instr(normalize_search_text(e.text),?)>0').join(' OR ')+')' : '';
    const matches = [];
    const cutoff = this.store.now() - 21 * day;
    const collect = (row, fact) => {
      if(hot&&fact&&!this.store.factEffectiveness(row.id).effective)return;
      const text = normalizeSearchText(row.text);
      const score = !q || text.includes(q) ? 1 : terms.filter(term=>text.includes(term)).length / (terms.length || 1);
      if (!score || (terms.length>2 && score<0.34 && score*terms.length<2)) return;
      const record = this.#record(row, fact);
      if (!record) return;
      if (destination) {
        const policy = this.store.policy;
        const n = record.narrative;
        if (fact ? !policy.authorizeMemoryRead(destination,row) :
          !policy.authorizeDialogueRead(destination,{...n,platform:row.channel,text:row.text,isSelf:record.isSelf,
            originText:n.originId && this.dialogue({...n,channel:row.channel,eventId:n.originId})?.text})) return;
      }
      if (accepts(record)) matches.push({...record,matchScore:score,pinned:row.retained===1,recalls:row.recalls ?? 0});
    };
    for (const fact of [false,true]) {
      const pin = fact ? 'r.pinned' : 'coalesce(r.pinned,e.pinned)';
      const imported = fact ? '' : ' OR (r.pinned IS NULL AND e.id IN (SELECT id FROM narrative_imported_hot WHERE imported_at>=?))';
      const active = fact ? "e.status='active' AND e.type IN ('fact','episode') AND e.platform IN ('wechat','coopanion')" : live;
      const sql = `SELECT e.*,${pin} AS retained,r.recalls FROM ${fact ? 'facts' : 'narrative_entries'} e
        LEFT JOIN narrative_retention r ON r.id=${fact ? "'yuyu-fact:'||e.id" : 'e.id'}
        WHERE ${active} ${hot ? 'AND ('+pin+'=1 OR r.last_seen>=? OR e.occurred_at>=?'+imported+')' : ''}${filter}`;
      for (const row of this.db.prepare(sql).iterate(...(hot ? (fact ? [cutoff,cutoff] : [cutoff,cutoff,cutoff]) : []),...needles)) collect(row,fact);
    }
    const newest = (a,b)=>Date.parse(b.createdAt)-Date.parse(a.createdAt);
    return matches.sort(!q ? newest : (a,b)=>b.matchScore-a.matchScore || b.pinned-a.pinned ||
      b.recalls-a.recalls || newest(a,b)).slice(0,limit);
  }
  stats(accepts) {
    const count = hot => this.#search({accepts,limit:Infinity},hot).length;
    return {daily:count(true),full:count(false)};
  }
}

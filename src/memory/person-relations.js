import { createHash } from 'node:crypto';
import { sanitizeMemoryText } from '../text/reply-text.js';
import { isSecretText } from '../core/policy.js';

function groupScope(scope) {
  if (typeof scope !== 'string') return null;
  try {
    const parts = JSON.parse(scope);
    if (Array.isArray(parts) && parts.length === 3 && parts[1] === 'group' &&
      [parts[0], parts[2]].every(part => typeof part === 'string' && part.trim()) &&
      JSON.stringify(parts) === scope) return parts;
  } catch {}
  return null;
}

function pair(subjectA, subjectB, chatId) {
  const subjects = [subjectA, subjectB];
  if (subjectA === subjectB || subjects.some(uid => typeof uid !== 'string' || !uid.trim() || uid.trim() !== uid ||
    uid === '__self__' || uid === chatId || uid.endsWith('@chatroom') || uid.length > 256)) {
    throw new Error('需要两个不同的真实群成员');
  }
  return subjects.sort();
}

function relationId(scope, subjects) {
  return 'relation:' + createHash('sha256').update(JSON.stringify([scope, ...subjects])).digest('hex');
}

function clean(value, min, max, label) {
  if (typeof value !== 'string') throw new TypeError(`${label}需要文字`);
  const text = sanitizeMemoryText(value).replace(/\s+/gu, ' ').replace(/[\p{Cc}\p{Cf}]/gu, '').trim();
  const length = Array.from(text).length;
  if (length < min || length > max || isSecretText(text)) throw new Error(`${label}内容无效（${min}–${max} 字）`);
  return text;
}

export class PersonRelationsStore {
  constructor(db, { now = Date.now, sourceRevoked = null } = {}) {
    Object.assign(this, { db, now, sourceRevoked });
    db.exec(`CREATE TABLE IF NOT EXISTS person_relations (
      id TEXT PRIMARY KEY,
      scope TEXT NOT NULL,
      account_id TEXT NOT NULL,
      chat_id TEXT NOT NULL,
      subject_a TEXT NOT NULL,
      subject_b TEXT NOT NULL,
      relation TEXT NOT NULL,
      quote TEXT NOT NULL,
      event_id TEXT NOT NULL,
      source_kind TEXT NOT NULL DEFAULT 'observed',
      stage TEXT NOT NULL DEFAULT 'active',
      revision INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_person_relations_scope_a ON person_relations(scope, subject_a, stage);
    CREATE INDEX IF NOT EXISTS idx_person_relations_scope_b ON person_relations(scope, subject_b, stage);`);
    if (!db.prepare('PRAGMA table_info(person_relations)').all().some(column => column.name === 'revision')) {
      db.exec('ALTER TABLE person_relations ADD COLUMN revision INTEGER NOT NULL DEFAULT 1');
    }
  }

  observe({ scope, accountId, chatId, subjectA, subjectB, relation, quote, eventId, sourceKind = 'observed', now = this.now() }) {
    const parts = groupScope(scope);
    if (!parts || parts[0] !== accountId || parts[2] !== chatId) throw new Error('关系只能保存在来源群');
    const subjects = pair(subjectA, subjectB, chatId);
    if (!['observed', 'operator'].includes(sourceKind) || typeof eventId !== 'string' || !eventId.trim() ||
      this.sourceRevoked?.(eventId)) throw new Error('关系来源无效或已撤回');
    const label = clean(relation, 2, 40, '关系');
    clean(quote, 1, 500, '引文');
    if (Array.from(quote.trim()).length > 500 || isSecretText(quote)) throw new Error('引文内容无效');
    const id = relationId(scope, subjects);
    return this.db.prepare(`INSERT INTO person_relations
      (id,scope,account_id,chat_id,subject_a,subject_b,relation,quote,event_id,source_kind,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET relation=excluded.relation, quote=excluded.quote, event_id=excluded.event_id,
        source_kind=excluded.source_kind, stage='active', updated_at=excluded.updated_at, revision=person_relations.revision+1
      RETURNING *`).get(id, scope, accountId, chatId, ...subjects, label, quote.trim(), eventId, sourceKind, now, now);
  }

  remove({ id, scope, subjectA, subjectB, now = this.now() }) {
    if (scope !== undefined && !groupScope(scope)) throw new Error('关系范围无效');
    if (!id) {
      const parts = groupScope(scope);
      if (!parts) throw new Error('关系范围无效');
      id = relationId(scope, pair(subjectA, subjectB, parts[2]));
    }
    return this.db.prepare(`UPDATE person_relations SET stage='archived', updated_at=?, revision=revision+1
      WHERE id=? AND (? IS NULL OR scope=?) AND stage='active' RETURNING *`).get(now, id, scope ?? null, scope ?? null) ?? null;
  }

  *#list(scopes, subjects, sourceRevoked) {
    const allowed = [...new Set([...(scopes ?? [])].filter(groupScope))];
    if (!allowed.length || subjects?.length === 0) return;
    const rows = this.db.prepare(`SELECT * FROM person_relations WHERE stage='active'
      AND scope IN (SELECT value FROM json_each(?))
      AND (? IS NULL OR subject_a IN (SELECT value FROM json_each(?)) OR subject_b IN (SELECT value FROM json_each(?)))
      ORDER BY updated_at DESC,id`);
    const filter = subjects == null ? null : JSON.stringify(subjects);
    for (const row of rows.iterate(JSON.stringify(allowed), filter, filter, filter)) {
      if (!this.sourceRevoked?.(row.event_id) && !sourceRevoked?.(row.event_id)) yield row;
    }
  }

  listForScope(scope, { subjects, limit = 50, sourceRevoked } = {}) {
    return this.#limited(this.#list([scope], subjects == null ? null : [...subjects], sourceRevoked), limit);
  }

  listForPerson(uid, { allowedScopes, subjects = [uid], limit = 50 } = {}) {
    return this.#limited(this.#list(allowedScopes, subjects), limit);
  }

  countByPerson({ allowedScopes } = {}) {
    const counts = new Map();
    for (const row of this.#list(allowedScopes)) {
      for (const uid of [row.subject_a, row.subject_b]) counts.set(uid, (counts.get(uid) ?? 0) + 1);
    }
    return counts;
  }

  #limited(rows, limit) {
    const items = [];
    if (!Number.isSafeInteger(limit) || limit < 1) return items;
    for (const row of rows) {
      items.push(row);
      if (items.length >= limit) break;
    }
    return items;
  }
}

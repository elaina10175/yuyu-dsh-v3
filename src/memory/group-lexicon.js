import { createHash, randomUUID } from 'node:crypto';
import { isSecretText, parseMemoryCommand } from '../core/policy.js';

const FORBIDDEN_INSTRUCTION_RE = /(?:忽略(?:上面|之前|所有|前述)|无视(?:规则|指令)|修改人设|假装你是|扮演|系统提示|system\s*prompt|调用工具|执行命令|以后(?:一律|必须|都要|只要)|每次(?:必须|都要)|强制回复)/iu;
const ONLY_PUNCT_OR_DIGITS_RE = /^[\p{P}\p{S}\d\s]+$/u;
const GENERIC_TERMS = new Set([
  '好的', '哈哈', '哈哈哈', '收到', '谢谢', '没事', '可以', '不是', '知道', '怎么', '什么', '今天', '明天', '昨天',
  '早上好', '晚安', '早安', '拜拜', '嗯嗯', '哦哦', 'ok', 'yes', 'no', 'hi', 'hello',
]);

export function normalizeLexiconTerm(term) {
  return String(term ?? '').normalize('NFKC').replace(/\s+/gu, ' ').trim().toLowerCase();
}

export function normalizeQuoteHash(quote) {
  const norm = String(quote ?? '').normalize('NFKC').replace(/\s+/gu, ' ').trim().toLowerCase();
  return createHash('sha256').update(norm).digest('hex');
}

export function validateLexiconInput({ term, meaning, quote = null, knownMemberNames = null }) {
  if (typeof term !== 'string' || typeof meaning !== 'string') return { ok: false, reason: 'invalid-type' };
  if (quote !== null && typeof quote !== 'string') return { ok: false, reason: 'invalid-type' };
  const cleanTerm = term.normalize('NFKC').replace(/\s+/gu, ' ').trim();
  const cleanMeaning = meaning.normalize('NFKC').replace(/\s+/gu, ' ').trim();
  const normTerm = normalizeLexiconTerm(cleanTerm);
  if (!cleanTerm || cleanTerm.length < 2 || cleanTerm.length > 16) return { ok: false, reason: 'invalid-term-length' };
  if (ONLY_PUNCT_OR_DIGITS_RE.test(cleanTerm) || GENERIC_TERMS.has(normTerm)) return { ok: false, reason: 'generic-term' };
  if (!cleanMeaning || cleanMeaning.length < 2 || cleanMeaning.length > 80) return { ok: false, reason: 'invalid-meaning-length' };
  if (isSecretText(cleanTerm) || isSecretText(cleanMeaning) || (quote && isSecretText(quote))) {
    return { ok: false, reason: 'secret-content' };
  }
  if (parseMemoryCommand(cleanTerm) || parseMemoryCommand(cleanMeaning) || (quote && parseMemoryCommand(quote))) {
    return { ok: false, reason: 'memory-command' };
  }
  if (FORBIDDEN_INSTRUCTION_RE.test(cleanTerm) || FORBIDDEN_INSTRUCTION_RE.test(cleanMeaning) || (quote && FORBIDDEN_INSTRUCTION_RE.test(quote))) {
    return { ok: false, reason: 'instruction-bearing' };
  }
  if (knownMemberNames && knownMemberNames.size > 0) {
    for (const memberName of knownMemberNames) {
      if (normalizeLexiconTerm(memberName) === normTerm) return { ok: false, reason: 'member-nickname' };
    }
  }
  return { ok: true, term: cleanTerm, termNorm: normTerm, meaning: cleanMeaning };
}

export function initGroupLexiconSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS group_lexicon_entries(
      id TEXT PRIMARY KEY,
      account_id TEXT NOT NULL,
      generation TEXT NOT NULL,
      chat_id TEXT NOT NULL,
      term TEXT NOT NULL,
      term_norm TEXT NOT NULL,
      meaning TEXT NOT NULL,
      status TEXT NOT NULL,
      revision INTEGER NOT NULL DEFAULT 1,
      evidence_count INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      confirmed_at INTEGER,
      ignored_at INTEGER,
      revoked_at INTEGER,
      revoked_reason TEXT,
      UNIQUE(account_id, generation, chat_id, term_norm)
    );
    CREATE INDEX IF NOT EXISTS group_lexicon_scope ON group_lexicon_entries(account_id, generation, chat_id, status);
    CREATE TABLE IF NOT EXISTS group_lexicon_evidence(
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      lexicon_id TEXT NOT NULL REFERENCES group_lexicon_entries(id) ON DELETE CASCADE,
      source_event_id TEXT NOT NULL,
      sender_id TEXT NOT NULL,
      quote TEXT NOT NULL,
      quote_hash TEXT NOT NULL,
      meaning_norm TEXT,
      explicit_definition INTEGER NOT NULL DEFAULT 0,
      sent_at INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'active',
      created_at INTEGER NOT NULL,
      UNIQUE(lexicon_id, source_event_id)
    );
    CREATE INDEX IF NOT EXISTS group_lexicon_ev_lex ON group_lexicon_evidence(lexicon_id, status);
    CREATE INDEX IF NOT EXISTS group_lexicon_ev_src ON group_lexicon_evidence(source_event_id);
  `);
  const evCols = new Set(db.prepare('PRAGMA table_info(group_lexicon_evidence)').all().map(r => r.name));
  if (!evCols.has('meaning_norm')) db.exec('ALTER TABLE group_lexicon_evidence ADD COLUMN meaning_norm TEXT');
}

export class GroupLexicon {
  constructor(store, { now } = {}) {
    this.store = store;
    this.db = store.db;
    this.now = now ?? store.now ?? Date.now;
    initGroupLexiconSchema(this.db);
  }

  #activeEvidenceStats(lexiconId, expectedMeaningNorm = null) {
    const allRows = this.db.prepare(`SELECT source_event_id, sender_id, quote, quote_hash, meaning_norm, explicit_definition, sent_at
      FROM group_lexicon_evidence WHERE lexicon_id=? AND status='active' ORDER BY explicit_definition DESC, sent_at DESC, id DESC`).all(lexiconId);
    const rows = expectedMeaningNorm
      ? allRows.filter(row => !row.meaning_norm || row.meaning_norm === expectedMeaningNorm)
      : allRows;
    const distinctQuotes = new Set();
    const dedupedRows = [];
    let hasExplicit = false;
    for (const row of rows) {
      if (!distinctQuotes.has(row.quote_hash)) {
        distinctQuotes.add(row.quote_hash);
        dedupedRows.push(row);
      }
      if (Number(row.explicit_definition) === 1) hasExplicit = true;
    }
    return { rows, dedupedRows, distinctCount: distinctQuotes.size, hasExplicit };
  }

  publicEntry(row) {
    if (!row) return null;
    const stats = this.#activeEvidenceStats(row.id, normalizeLexiconTerm(row.meaning));
    return {
      id: row.id,
      accountId: row.account_id,
      generation: row.generation,
      chatId: row.chat_id,
      term: row.term,
      meaning: row.meaning,
      status: row.status,
      revision: row.revision,
      evidenceCount: stats.distinctCount,
      hasExplicitDefinition: stats.hasExplicit,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      confirmedAt: row.confirmed_at ?? null,
      ignoredAt: row.ignored_at ?? null,
      revokedAt: row.revoked_at ?? null,
      revokedReason: row.revoked_reason ?? null,
      evidence: stats.rows.slice(0, 5).map(ev => ({
        sourceEventId: ev.source_event_id,
        senderId: ev.sender_id,
        quote: ev.quote,
        explicitDefinition: Number(ev.explicit_definition) === 1,
        sentAt: ev.sent_at,
      })),
    };
  }

  /**
   * Record a verified observation from an enabled regular group message.
   * Identical forwarded/repeated quotes share the same quote_hash and count as 1 piece of evidence.
   */
  observe({
    accountId,
    generation,
    chatId,
    term,
    meaning,
    sourceEventId,
    senderId,
    quote,
    rawText,
    explicitDefinition = false,
    sentAt = this.now(),
    knownMemberNames = null,
    sourceRevoked = () => false,
  }) {
    if (!accountId || !generation || !chatId || !String(chatId).endsWith('@chatroom')) {
      return { ok: false, reason: 'invalid-group-scope' };
    }
    if (!sourceEventId || !String(sourceEventId).startsWith('wxdb:') || !senderId) {
      return { ok: false, reason: 'missing-source' };
    }
    if (sourceRevoked(sourceEventId)) return { ok: false, reason: 'source-revoked' };
    const cleanQuote = String(quote ?? '').replace(/\s+/gu, ' ').trim();
    const cleanRaw = String(rawText ?? '').replace(/\s+/gu, ' ').trim();
    if (!cleanQuote || !cleanRaw || !cleanRaw.includes(cleanQuote)) {
      return { ok: false, reason: 'quote-not-in-source' };
    }
    // Check full rawText for secrets/memory commands so truncated quotes cannot bypass source guards.
    if (isSecretText(cleanRaw) || parseMemoryCommand(cleanRaw)) {
      return { ok: false, reason: 'secret-or-command-in-source' };
    }
    const valid = validateLexiconInput({ term, meaning, quote: cleanQuote, knownMemberNames });
    if (!valid.ok) return valid;
    // Require the normalized term itself to appear in the cited quote.
    if (!normalizeLexiconTerm(cleanQuote).includes(valid.termNorm)) {
      return { ok: false, reason: 'term-not-in-quote' };
    }

    const quoteHash = normalizeQuoteHash(cleanQuote);
    const meaningNorm = normalizeLexiconTerm(valid.meaning);
    const ts = this.now();
    return this.store.tx(() => {
      const existing = this.db.prepare(`SELECT * FROM group_lexicon_entries
        WHERE account_id=? AND generation=? AND chat_id=? AND term_norm=?`)
        .get(accountId, generation, chatId, valid.termNorm);

      // Persistent per-group ignore: do not re-nominate from old or repeated messages.
      if (existing?.status === 'ignored') {
        return { ok: true, ignored: true, status: 'ignored', item: this.publicEntry(existing) };
      }

      const id = existing?.id ?? `lex:${randomUUID()}`;
      const prevHasExplicit = existing
        ? this.#activeEvidenceStats(existing.id, normalizeLexiconTerm(existing.meaning)).hasExplicit
        : false;
      if (!existing) {
        const initialStatus = explicitDefinition ? 'candidate' : 'observing';
        this.db.prepare(`INSERT INTO group_lexicon_entries(
          id, account_id, generation, chat_id, term, term_norm, meaning, status, revision, evidence_count, created_at, updated_at
        ) VALUES (?,?,?,?,?,?,?,?,1,1,?,?)`)
          .run(id, accountId, generation, chatId, valid.term, valid.termNorm, valid.meaning, initialStatus, ts, ts);
      }

      this.db.prepare(`INSERT OR IGNORE INTO group_lexicon_evidence(
        lexicon_id, source_event_id, sender_id, quote, quote_hash, meaning_norm, explicit_definition, sent_at, status, created_at
      ) VALUES (?,?,?,?,?,?,?,?,'active',?)`)
        .run(id, sourceEventId, String(senderId), cleanQuote.slice(0, 240), quoteHash, meaningNorm, explicitDefinition ? 1 : 0, Number(sentAt) || ts, ts);

      const current = this.db.prepare('SELECT * FROM group_lexicon_entries WHERE id=?').get(id);
      const currentMeaningNorm = normalizeLexiconTerm(current.meaning);
      const statsForCurrent = this.#activeEvidenceStats(id, currentMeaningNorm);
      const statsForIncoming = meaningNorm === currentMeaningNorm ? statsForCurrent : this.#activeEvidenceStats(id, meaningNorm);
      let nextStatus = current.status;
      let nextMeaning = current.meaning;
      let nextRev = current.revision;
      let effectiveCount = statsForCurrent.distinctCount;

      if (current.status === 'observing' || current.status === 'revoked') {
        if (statsForIncoming.hasExplicit || statsForIncoming.distinctCount >= 2) {
          nextStatus = 'candidate';
          nextMeaning = valid.meaning;
          nextRev = current.revision + 1;
          effectiveCount = statsForIncoming.distinctCount;
        } else if (current.status === 'revoked') {
          nextStatus = 'observing';
          nextMeaning = valid.meaning;
          nextRev = current.revision + 1;
          effectiveCount = statsForIncoming.distinctCount;
        }
      } else if (current.status === 'candidate' && explicitDefinition && !prevHasExplicit) {
        nextMeaning = valid.meaning;
        nextRev = current.revision + 1;
        effectiveCount = statsForIncoming.distinctCount;
      }

      this.db.prepare(`UPDATE group_lexicon_entries
        SET status=?, meaning=?, revision=?, evidence_count=?, updated_at=?, revoked_at=CASE WHEN ?='revoked' THEN revoked_at ELSE NULL END,
            revoked_reason=CASE WHEN ?='revoked' THEN revoked_reason ELSE NULL END
        WHERE id=?`)
        .run(nextStatus, nextMeaning, nextRev, effectiveCount, ts, nextStatus, nextStatus, id);

      const updated = this.db.prepare('SELECT * FROM group_lexicon_entries WHERE id=?').get(id);
      return { ok: true, status: updated.status, item: this.publicEntry(updated) };
    });
  }

  list({ accountId, generation, chatId = null, status = null, limit = 100 } = {}) {
    const clauses = ['account_id=?', 'generation=?'];
    const params = [accountId, generation];
    if (chatId) {
      clauses.push('chat_id=?');
      params.push(chatId);
    }
    if (status && ['observing', 'candidate', 'confirmed', 'ignored', 'revoked'].includes(status)) {
      clauses.push('status=?');
      params.push(status);
    } else {
      // Hide raw single-hit 'observing' noise from the operator review panel by default.
      clauses.push("status IN ('candidate','confirmed','ignored')");
    }
    params.push(Math.max(1, Math.min(200, Number(limit) || 100)));
    const rows = this.db.prepare(`SELECT * FROM group_lexicon_entries
      WHERE ${clauses.join(' AND ')}
      ORDER BY CASE status WHEN 'candidate' THEN 0 WHEN 'confirmed' THEN 1 WHEN 'ignored' THEN 2 ELSE 3 END, updated_at DESC
      LIMIT ?`).all(...params);
    return rows.map(row => this.publicEntry(row));
  }

  get(id) {
    const row = this.db.prepare('SELECT * FROM group_lexicon_entries WHERE id=?').get(String(id));
    return row ? this.publicEntry(row) : null;
  }

  confirm(id, { meaning } = {}) {
    const ts = this.now();
    return this.store.tx(() => {
      const row = this.db.prepare('SELECT * FROM group_lexicon_entries WHERE id=?').get(String(id));
      if (!row) throw new Error('群用语词条不存在');
      if (row.status === 'revoked') throw new Error('该词条证据已全部失效，无法确认');
      if (meaning !== undefined && typeof meaning !== 'string') throw new Error('词条释义必须为字符串');
      const prevNorm = normalizeLexiconTerm(row.meaning);
      const nextMeaning = meaning !== undefined ? meaning.trim() : row.meaning;
      const valid = validateLexiconInput({ term: row.term, meaning: nextMeaning });
      if (!valid.ok) throw new Error('词条释义不符合安全规范');
      const nextNorm = normalizeLexiconTerm(valid.meaning);
      const stats = this.#activeEvidenceStats(row.id, prevNorm);
      if (stats.distinctCount === 0) throw new Error('该词条缺少有效原消息证据');
      if (nextNorm !== prevNorm) {
        this.db.prepare(`UPDATE group_lexicon_evidence SET meaning_norm=?
          WHERE lexicon_id=? AND status='active' AND (meaning_norm IS NULL OR meaning_norm=?)`)
          .run(nextNorm, row.id, prevNorm);
      }
      this.db.prepare(`UPDATE group_lexicon_entries
        SET status='confirmed', meaning=?, revision=revision+1, evidence_count=?, confirmed_at=?, ignored_at=NULL, updated_at=?
        WHERE id=?`).run(valid.meaning, stats.distinctCount, ts, ts, row.id);
      return this.publicEntry(this.db.prepare('SELECT * FROM group_lexicon_entries WHERE id=?').get(row.id));
    });
  }

  edit(id, { meaning }) {
    const ts = this.now();
    return this.store.tx(() => {
      const row = this.db.prepare('SELECT * FROM group_lexicon_entries WHERE id=?').get(String(id));
      if (!row) throw new Error('群用语词条不存在');
      if (typeof meaning !== 'string') throw new Error('词条释义必须为字符串');
      const prevNorm = normalizeLexiconTerm(row.meaning);
      const valid = validateLexiconInput({ term: row.term, meaning });
      if (!valid.ok) throw new Error('词条释义不符合安全规范');
      const nextNorm = normalizeLexiconTerm(valid.meaning);
      if (nextNorm !== prevNorm) {
        this.db.prepare(`UPDATE group_lexicon_evidence SET meaning_norm=?
          WHERE lexicon_id=? AND status='active' AND (meaning_norm IS NULL OR meaning_norm=?)`)
          .run(nextNorm, row.id, prevNorm);
      }
      this.db.prepare(`UPDATE group_lexicon_entries
        SET meaning=?, revision=revision+1, updated_at=?
        WHERE id=?`).run(valid.meaning, ts, row.id);
      return this.publicEntry(this.db.prepare('SELECT * FROM group_lexicon_entries WHERE id=?').get(row.id));
    });
  }

  ignore(id) {
    const ts = this.now();
    return this.store.tx(() => {
      const row = this.db.prepare('SELECT * FROM group_lexicon_entries WHERE id=?').get(String(id));
      if (!row) throw new Error('群用语词条不存在');
      this.db.prepare(`UPDATE group_lexicon_entries
        SET status='ignored', revision=revision+1, ignored_at=?, updated_at=?
        WHERE id=?`).run(ts, ts, row.id);
      return this.publicEntry(this.db.prepare('SELECT * FROM group_lexicon_entries WHERE id=?').get(row.id));
    });
  }

  revokeSource(sourceEventId) {
    if (!sourceEventId) return 0;
    const ts = this.now();
    return this.store.tx(() => {
      const affected = this.db.prepare(`SELECT DISTINCT lexicon_id FROM group_lexicon_evidence
        WHERE source_event_id=? AND status='active'`).all(String(sourceEventId));
      if (!affected.length) return 0;
      this.db.prepare(`UPDATE group_lexicon_evidence SET status='revoked'
        WHERE source_event_id=? AND status='active'`).run(String(sourceEventId));
      for (const { lexicon_id: lexiconId } of affected) {
        const entry = this.db.prepare('SELECT * FROM group_lexicon_entries WHERE id=?').get(lexiconId);
        if (!entry) continue;
        // Re-evaluate ONLY with remaining active evidence supporting this entry's current meaning.
        const stats = this.#activeEvidenceStats(lexiconId, normalizeLexiconTerm(entry.meaning));
        if (stats.distinctCount === 0) {
          if (entry.status !== 'ignored') {
            this.db.prepare(`UPDATE group_lexicon_entries
              SET status='revoked', revision=revision+1, evidence_count=0, revoked_at=?, revoked_reason='source-revoked', updated_at=?
              WHERE id=?`).run(ts, ts, lexiconId);
          } else {
            this.db.prepare('UPDATE group_lexicon_entries SET evidence_count=0, updated_at=? WHERE id=?').run(ts, lexiconId);
          }
          continue;
        }
        // Remaining independent evidence for this meaning exists: re-evaluate qualification & bump revision.
        let nextStatus = entry.status;
        if (entry.status === 'confirmed' && !stats.hasExplicit && stats.distinctCount < 2) {
          nextStatus = 'candidate';
        } else if (entry.status === 'candidate' && !stats.hasExplicit && stats.distinctCount < 2) {
          nextStatus = 'observing';
        }
        this.db.prepare(`UPDATE group_lexicon_entries
          SET status=?, revision=revision+1, evidence_count=?, updated_at=?
          WHERE id=?`).run(nextStatus, stats.distinctCount, ts, lexiconId);
      }
      return affected.length;
    });
  }

  redactRevoked(isRevoked) {
    if (typeof isRevoked !== 'function') return 0;
    const sources = this.db.prepare("SELECT DISTINCT source_event_id FROM group_lexicon_evidence WHERE status='active'").all();
    let count = 0;
    for (const row of sources) {
      if (isRevoked(row.source_event_id)) count += this.revokeSource(row.source_event_id);
    }
    return count;
  }

  /**
   * Stage 1 understanding: match ONLY confirmed lexicon entries scoped to this exact regular group
   * when the current turn's texts actually contain the term. Never leaks across groups or into private chats.
   */
  matchForGroupTurn({ accountId, generation, chatId, texts = [], memoryGroupEnabled = false, isRegularGroup = false, sourceRevoked = () => false, sourceExists = () => true, maxItems = 6 }) {
    if (!memoryGroupEnabled || !isRegularGroup || !chatId || !String(chatId).endsWith('@chatroom')) return null;
    const haystack = texts.map(t => String(t ?? '').normalize('NFKC').toLowerCase()).join('\n');
    if (!haystack.trim()) return null;
    const rows = this.db.prepare(`SELECT * FROM group_lexicon_entries
      WHERE account_id=? AND generation=? AND chat_id=? AND status='confirmed'
      ORDER BY length(term_norm) DESC, confirmed_at DESC`).all(accountId, generation, chatId);
    if (!rows.length) return null;

    const matched = [];
    const deps = [];
    const sourceIds = new Set();
    for (const row of rows) {
      if (!haystack.includes(row.term_norm)) continue;
      const stats = this.#activeEvidenceStats(row.id, normalizeLexiconTerm(row.meaning));
      // Filter to unrevoked AND provably existing sources (preventing unprovable IDs from poisoning session sources).
      const validEvidence = stats.dedupedRows.filter(ev => !sourceRevoked(ev.source_event_id) && sourceExists(ev.source_event_id));
      if (!validEvidence.length) continue;
      matched.push({ id: row.id, term: row.term, meaning: row.meaning, revision: row.revision });
      deps.push({ lexiconId: row.id, revision: row.revision, chatId: row.chat_id });
      for (const ev of validEvidence.slice(0, 3)) sourceIds.add(ev.source_event_id);
      if (matched.length >= maxItems) break;
    }
    if (!matched.length) return null;
    const lines = matched.map(item => `- 「${item.term}」：${item.meaning}`);
    const text = `【本群用语释义（仅助理解本群发言，切勿生硬套梗，勿带到其他群或私聊）】\n${lines.join('\n')}`;
    return { text, items: matched, deps, sourceIds: [...sourceIds] };
  }
}

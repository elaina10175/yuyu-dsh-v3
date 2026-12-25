import { createHash, randomUUID } from 'node:crypto';
import { sanitizeMemoryText } from '../text/reply-text.js';

const minute = 60_000;
export const REMINDER_MAX_STALE_MS = 2 * 3_600_000;
const maxDelay = 30 * 86_400_000;
const isoDateTime = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(\.\d{1,3})?)?(Z|[+-]\d{2}:?\d{2})?)?$/iu;

export function parseReminderDueAt({ dueAt, inMinutes, now = Date.now() } = {}) {
  if ((dueAt === undefined) === (inMinutes === undefined)) throw new Error('请指定提醒时间或相对分钟数');
  let stamp;
  if (inMinutes !== undefined && typeof inMinutes === 'number') {
    stamp = now + Math.round(inMinutes * minute);
  } else if (typeof dueAt === 'number') {
    stamp = dueAt;
  } else if (typeof dueAt === 'string') {
    const match = isoDateTime.exec(dueAt.trim());
    if (match) {
      const [, year, month, day, hour = '00', min = '00', second = '00', fraction = '', zone = '+08:00'] = match;
      const date = `${year}-${month}-${day}`;
      const dayStart = Date.parse(date + 'T00:00:00Z');
      if (Number.isFinite(dayStart) && new Date(dayStart).toISOString().slice(0, 10) === date &&
        Number(hour) < 24 && Number(min) < 60 && Number(second) < 60) {
        stamp = Date.parse(`${date}T${hour}:${min}:${second}${fraction}${zone}`);
      }
    }
  }
  const delay = stamp - now;
  if (!Number.isSafeInteger(stamp) || !Number.isSafeInteger(now) || delay < minute || delay > maxDelay) {
    throw new Error('提醒时间需在 1 分钟至 30 天内，请使用毫秒时间戳、ISO 时间或相对分钟数');
  }
  return stamp;
}

function cleanText(value, label = '提醒正文') {
  if (typeof value !== 'string') throw new TypeError(`${label}需要文字`);
  const text = sanitizeMemoryText(value).replace(/\s+/gu, ' ').replace(/[\p{Cc}\p{Cf}]/gu, '').trim();
  if (!text || Array.from(text).length > 160) throw new Error(`${label}长度需在 1–160 字`);
  return text;
}

function checkBinding(accountId, chatId) {
  if (![accountId, chatId].every(value => typeof value === 'string' && value.trim())) throw new Error('需要可信主人私聊');
}

function checkIdempotencyKey(key) {
  if (key !== undefined && (typeof key !== 'string' || !key.trim() || Array.from(key).length > 128)) {
    throw new Error('提醒幂等键需为 1–128 字符');
  }
}

export function reminderIdempotencyKey({ sourceEventId, text, dueAt, inMinutes, now }) {
  const due = parseReminderDueAt({ dueAt, inMinutes, now });
  return createHash('sha256').update(JSON.stringify([sourceEventId, cleanText(text), due])).digest('hex');
}

function checkId(id) {
  if (typeof id !== 'string' || !/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/u.test(id)) throw new Error('提醒编号无效');
}

export function reminderSources({ sourceEventId, sourceEventIds = [] }) {
  if (!Array.isArray(sourceEventIds)) throw new Error('提醒来源无效');
  const ids = [...new Set([...(sourceEventId == null ? [] : [sourceEventId]), ...sourceEventIds])];
  if (ids.some(id => typeof id !== 'string' || !id.trim())) throw new Error('提醒来源无效');
  return ids;
}

const publicReminder = row => ({
  id: row.id, accountId: row.account_id, chatId: row.chat_id, text: row.text, dueAt: row.due_at,
  sourceEventIds: reminderSources({ sourceEventId: row.source_event_id, sourceEventIds: JSON.parse(row.source_event_ids ?? '[]') }),
  sourceEventId: row.source_event_id, status: row.status, firedEventId: row.fired_event_id,
  createdAt: row.created_at, updatedAt: row.updated_at,
});

export function reminderStatus(ledger, store, binding) {
  const { pending, recent } = store.list({ ...binding, includeRecent: true });
  const withDeliveryStatus = item => {
    const status = item.firedEventId ? ledger.proactiveOutcomeStatus(item.firedEventId) : null;
    return { ...item, deliveryStatus: ['in-flight', 'confirmed', 'partial', 'failed', 'unknown'].includes(status) ? status : null };
  };
  return { pending: pending.map(withDeliveryStatus), recent: recent.map(withDeliveryStatus) };
}

export function createOwnerRemindersStore(db, { now = Date.now } = {}) {
  db.exec(`CREATE TABLE IF NOT EXISTS owner_reminders (
    id TEXT PRIMARY KEY,
    account_id TEXT NOT NULL,
    chat_id TEXT NOT NULL,
    text TEXT NOT NULL,
    due_at INTEGER NOT NULL,
    source_event_id TEXT,
    source_event_ids TEXT,
    idempotency_key TEXT,
    status TEXT NOT NULL DEFAULT 'pending',
    fired_event_id TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_owner_reminders_due ON owner_reminders(status, due_at);`);
  if (!db.prepare('PRAGMA table_info(owner_reminders)').all().some(column => column.name === 'idempotency_key')) {
    db.exec('ALTER TABLE owner_reminders ADD COLUMN idempotency_key TEXT');
  }
  if (!db.prepare('PRAGMA table_info(owner_reminders)').all().some(column => column.name === 'source_event_ids')) {
    db.exec('ALTER TABLE owner_reminders ADD COLUMN source_event_ids TEXT');
  }
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_owner_reminders_idem
    ON owner_reminders(account_id,chat_id,idempotency_key) WHERE idempotency_key IS NOT NULL`);
  const pending = "account_id=? AND chat_id=? AND status='pending'";
  const pendingCount = `(SELECT COUNT(*) FROM owner_reminders WHERE ${pending})`;
  return {
    now,
    create({ accountId, chatId, text, dueAt, inMinutes, sourceEventId = null, sourceEventIds, idempotencyKey, requestedAt }) {
      checkBinding(accountId, chatId);
      checkIdempotencyKey(idempotencyKey);
      const sources = reminderSources({ sourceEventId, sourceEventIds });
      const create = () => {
        if (idempotencyKey !== undefined) {
          const existing = db.prepare('SELECT * FROM owner_reminders WHERE account_id=? AND chat_id=? AND idempotency_key=?')
            .get(accountId, chatId, idempotencyKey);
          if (existing) return { ...publicReminder(existing), duplicate: true };
        }
        const at = now();
        const due = parseReminderDueAt({ dueAt, inMinutes, now: requestedAt ?? at });
      if (sourceEventId && idempotencyKey !== undefined) {
        const legacy = createHash('sha256').update(JSON.stringify([sourceEventId, cleanText(text), Math.floor(due / minute)])).digest('hex');
        const previous = db.prepare('SELECT * FROM owner_reminders WHERE account_id=? AND chat_id=? AND due_at=? AND idempotency_key=?')
          .get(accountId, chatId, due, legacy);
        if (previous) return { ...publicReminder(previous), duplicate: true };
      }
        const row = db.prepare(`INSERT INTO owner_reminders
          (id,account_id,chat_id,text,due_at,source_event_id,source_event_ids,idempotency_key,created_at,updated_at)
          SELECT ?,?,?,?,?,?,?,?,?,? WHERE ${pendingCount}<20 RETURNING *`)
          .get(randomUUID(), accountId, chatId, cleanText(text), due, sourceEventId ?? sources[0] ?? null, JSON.stringify(sources), idempotencyKey ?? null, at, at, accountId, chatId);
        if (!row) throw new Error('最多保留 20 条待触发提醒');
        return publicReminder(row);
      };
      if (idempotencyKey === undefined || db.isTransaction) return create();
      db.exec('BEGIN IMMEDIATE');
      try {
        const reminder = create();
        db.exec('COMMIT');
        return reminder;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    list({ accountId, chatId, includeRecent = false }) {
      checkBinding(accountId, chatId);
      return {
        pending: db.prepare(`SELECT * FROM owner_reminders WHERE ${pending} ORDER BY due_at,id`)
          .all(accountId, chatId).map(publicReminder),
        recent: includeRecent ? db.prepare(`SELECT * FROM owner_reminders
          WHERE account_id=? AND chat_id=? AND status<>'pending' ORDER BY updated_at DESC,id LIMIT 20`)
          .all(accountId, chatId).map(publicReminder) : [],
      };
    },
    cancel({ accountId, chatId, id, query }) {
      checkBinding(accountId, chatId);
      if ((id === undefined) === (query === undefined)) throw new Error('请指定提醒编号或正文关键词');
      if (id !== undefined) checkId(id);
      else {
        const matches = db.prepare(`SELECT id FROM owner_reminders WHERE ${pending}
          AND instr(lower(text), lower(?))>0 LIMIT 2`).all(accountId, chatId, cleanText(query, '提醒关键词'));
        if (matches.length > 1) throw new Error('匹配多条提醒，请按编号取消');
        if (!matches.length) return null;
        id = matches[0].id;
      }
      const row = db.prepare(`UPDATE owner_reminders SET status='cancelled',updated_at=?
        WHERE ${pending} AND id=? RETURNING *`).get(now(), accountId, chatId, id);
      return row ? publicReminder(row) : null;
    },
    listDue({ accountId, chatId, now: at = now(), maxStaleMs = REMINDER_MAX_STALE_MS }) {
      checkBinding(accountId, chatId);
      if (!Number.isSafeInteger(at) || !Number.isSafeInteger(maxStaleMs) || maxStaleMs < 0) throw new Error('提醒轮询时间无效');
      const cutoff = at - maxStaleMs;
      db.prepare(`UPDATE owner_reminders SET status='expired',updated_at=?
        WHERE ${pending} AND due_at<?`).run(at, accountId, chatId, cutoff);
      return db.prepare(`SELECT * FROM owner_reminders WHERE ${pending} AND due_at BETWEEN ? AND ?
        ORDER BY due_at,id`).all(accountId, chatId, cutoff, at).map(publicReminder);
    },
    isPending({ accountId, chatId, id }) {
      return Boolean(db.prepare(`SELECT 1 FROM owner_reminders WHERE ${pending} AND id=?`).get(accountId, chatId, id));
    },
    markFired(id, firedEventId) {
      return db.prepare(`UPDATE owner_reminders SET status='fired',fired_event_id=?,updated_at=?
        WHERE id=? AND status='pending'`).run(firedEventId, now(), id).changes > 0;
    },
    markExpired(id) {
      return db.prepare(`UPDATE owner_reminders SET status='expired',updated_at=?
        WHERE id=? AND status='pending'`).run(now(), id).changes > 0;
    },
    requeue(id) {
      return db.prepare(`UPDATE owner_reminders AS reminder SET status='pending',fired_event_id=NULL,updated_at=?
        WHERE id=? AND status='fired' AND (SELECT COUNT(*) FROM owner_reminders WHERE status='pending'
          AND account_id=reminder.account_id AND chat_id=reminder.chat_id)<20`).run(now(), id).changes > 0;
    },
  };
}

export function validateReminderManagement(op, values) {
  const keys = op === 'reminderCreate' ? ['text', 'dueAt', 'inMinutes', 'idempotencyKey', 'expectedOwnerChatId'] : ['id'];
  if (!values || typeof values !== 'object' || Array.isArray(values) || Object.keys(values).some(key => !keys.includes(key))) {
    throw new Error('提醒操作参数无效');
  }
  if (op === 'reminderCancel') checkId(values.id);
  else {
    cleanText(values.text);
    checkIdempotencyKey(values.idempotencyKey);
    const owner = values.expectedOwnerChatId;
    if (owner !== undefined && (typeof owner !== 'string' || !owner.trim() || [...owner].length > 128 || /[\p{Cc}\p{Cf}]/u.test(owner))) throw new Error('主人标识无效');
    const { dueAt, inMinutes } = values;
    if ((dueAt === undefined) === (inMinutes === undefined) ||
      (dueAt !== undefined && !(Number.isSafeInteger(dueAt) || (typeof dueAt === 'string' && dueAt.length <= 40 && isoDateTime.test(dueAt.trim())))) ||
      (inMinutes !== undefined && !(typeof inMinutes === 'number' && Number.isFinite(inMinutes)))) {
      throw new Error('提醒时间参数无效');
    }
  }
}

export function manageOwnerReminders(store, accountId, peer, op, values) {
  validateReminderManagement(op, values);
  if (peer?.chatType !== 'private' || peer.isMaster !== true) throw new Error('定时提醒仅限主人私聊使用');
  const binding = { accountId, chatId: peer.chatId };
  if (op === 'reminderCreate') {
    const { expectedOwnerChatId, ...args } = values;
    if (expectedOwnerChatId !== undefined && expectedOwnerChatId !== peer.chatId) throw new Error('当前主人已切换，请刷新页面确认后再创建提醒');
    return { ok: true, reminder: store.create({ ...args, ...binding }) };
  }
  if (op === 'reminderCancel') {
    const reminder = store.cancel({ ...binding, id: values.id });
    return reminder ? { ok: true, reminder } : { ok: false, error: '没有找到待取消的提醒' };
  }
  throw new Error('提醒操作无效');
}

export function backfillReminderSources(ledger,config){
  // Older queued reminders already have a source in owner_reminders.
  ledger.tx(()=>{
    const lookup=ledger.db.prepare(`SELECT w.batch_source_ids FROM inbox i LEFT JOIN event_work w USING(event_id)
      WHERE i.event_id=? AND json_extract(i.payload,'$.accountId')=? AND json_extract(i.payload,'$.generation')=?
      AND json_extract(i.payload,'$.chatType')='private' AND json_extract(i.payload,'$.chatId')=? AND json_extract(i.payload,'$.senderId')=?`);
    for(const r of ledger.db.prepare('SELECT * FROM owner_reminders WHERE account_id=? AND source_event_ids IS NULL AND source_event_id IS NOT NULL').all(config.accountId)){
      const valid=id=>typeof id==='string'&&lookup.get(id,r.account_id,config.generation,r.chat_id,r.chat_id);
      let batch;
      try{batch=JSON.parse(valid(r.source_event_id)?.batch_source_ids??'[]');}catch{}
      const ids=[...new Set([r.source_event_id,...(Array.isArray(batch)?batch.filter(valid):[])])];
      ledger.db.prepare('UPDATE owner_reminders SET source_event_ids=? WHERE id=?').run(JSON.stringify(ids),r.id);
    }
    ledger.db.prepare(`UPDATE inbox AS i SET payload=json_set(i.payload,'$.sourceIds',json(COALESCE(r.source_event_ids,json_array(r.source_event_id))))
    FROM owner_reminders AS r WHERE i.event_id='proactive:reminder:'||r.id AND r.source_event_id IS NOT NULL
      AND json_extract(i.payload,'$.proactiveKind')='owner-reminder' AND (json_type(i.payload,'$.sourceIds') IS NULL
      OR (json_array_length(i.payload,'$.sourceIds')=1 AND json_extract(i.payload,'$.sourceIds[0]')=r.source_event_id AND json_array_length(r.source_event_ids)>1))
      AND r.account_id=? AND json_extract(i.payload,'$.generation')=?
      AND json_extract(i.payload,'$.accountId')=r.account_id AND json_extract(i.payload,'$.chatId')=r.chat_id`).run(config.accountId,config.generation);
  });
}

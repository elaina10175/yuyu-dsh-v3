import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

export const WORK_MEMORY_NATIVE = 'yuyu.work-memory.v1';

export function redact(text, maxChars = 3000) {
  return String(text ?? '')
    .replace(/```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)/gu, '[代码已省略]')
    .replace(/-----BEGIN [ A-Z]*PRIVATE KEY-----[\s\S]*?(?:-----END [ A-Z]*PRIVATE KEY-----|$)/giu, '[私钥已省略]')
    .replace(/\bBearer\s+[^\s,;，；。]+|\bBasic\s+(?=[A-Za-z0-9+/=_-]{8,})(?=[A-Za-z0-9+/=_-]*(?:\d|=))[^\s,;，；。]+|(?<![a-z0-9_-])(?:sk-[A-Za-z0-9_-]{12,}|AIza[A-Za-z0-9_-]{12,})/giu, '[凭据已省略]')
    .replace(/\bcookie["']?[ \t]*[:=：][ \t]*[^\s;，；。]+(?:;[ \t]*[\w.-]+=[^\s;，；。]+)*/giu, '[凭据已省略]')
    .replace(/(?<![a-z0-9_.-])(?:api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|token|password|passwd|secret(?:[_-]?key)?|cookie|authorization|SESSDATA|bili_jct|ac_time_value)["']?(?:[ \t]*[:=：][ \t]*(?!(?:null|true|false|undefined|\d{1,5})\b)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,;，；。]+)|[ \t]+(?=[a-z0-9_./+%~=-]{6,})(?=[a-z0-9_./+%~=-]*\d)[a-z0-9_./+%~=-]+)/giu, '[凭据已省略]')
    .trim().slice(0, Math.max(0, maxChars));
}

export function createWorkStore(file) {
  mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  try {
    db.exec(`PRAGMA busy_timeout=2500;
      CREATE TABLE IF NOT EXISTS work_summaries(
        project_key TEXT NOT NULL, session_id TEXT NOT NULL, turn INTEGER NOT NULL,
        ended_at INTEGER NOT NULL, summary TEXT NOT NULL,
        PRIMARY KEY(project_key,session_id,turn), UNIQUE(project_key,summary));
      CREATE INDEX IF NOT EXISTS work_recent ON work_summaries(project_key,ended_at DESC);`);
    const insert = db.prepare('INSERT OR IGNORE INTO work_summaries(project_key,session_id,turn,ended_at,summary) VALUES (?,?,?,?,?)');
    const decode = rows => rows.map(row => ({
      project: row.project_key, sessionId: row.session_id, turn: row.turn,
      endedAt: row.ended_at, summary: JSON.parse(row.summary),
    }));
    return {
      file, redact,
      save({project, sessionId, turn, endedAt, summary}) {
        const at = typeof endedAt === 'string' ? Date.parse(endedAt) : endedAt;
        if (!project || !sessionId || !Number.isSafeInteger(turn) || !Number.isSafeInteger(at)) throw new Error('工作摘要来源无效');
        const clean = {};
        for (const key of ['goal','outcome','verification','decisions','next']) {
          if (typeof summary?.[key] === 'string' && summary[key].trim()) clean[key] = redact(summary[key]);
        }
        if (!clean.goal) return false;
        return insert.run(project, sessionId, turn, at, JSON.stringify(clean)).changes === 1;
      },
      recent(project, excludeSession = '', limit = 240) {
        return decode(db.prepare('SELECT * FROM work_summaries WHERE project_key=? AND session_id<>? ORDER BY ended_at DESC,rowid DESC LIMIT ?')
          .all(project, excludeSession, Math.min(240, Math.max(0, limit))));
      },
      listForDiary({start, end, limit = 24}) {
        return decode(db.prepare('SELECT * FROM work_summaries WHERE ended_at>=? AND ended_at<? ORDER BY ended_at DESC,rowid DESC LIMIT ?')
          .all(start, end, Math.max(0, limit)));
      },
      async idle() {}, // 所有 SQLite 写入均在 save 返回前提交。
      close() { if (db.isOpen) db.close(); },
    };
  } catch (error) { db.close(); throw error; }
}

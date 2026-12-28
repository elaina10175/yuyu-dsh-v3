// 统一脱敏本地排障日志：绝不记录聊天正文、微信号明文、API Key、Cookie 或数据库密钥。
import { createHash } from 'node:crypto';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
} from 'node:fs';
import path from 'node:path';
import { redactDiagnostic } from '../text/redact.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_MAX_FILE_BYTES = 5 * 1024 * 1024;
const DEFAULT_RETAIN_DAYS = 7;
const MAX_MEMORY_ENTRIES = 400;

const LEVELS = new Set(['info', 'warn', 'error']);
const LEVEL_RANK = { info: 1, warn: 2, error: 3 };

export function shortHash(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  return createHash('sha256').update(value.trim()).digest('hex').slice(0, 8);
}

export function chatHashOf(chatId) {
  return shortHash(chatId);
}

function cleanText(value, maxLen = 160) {
  if (typeof value !== 'string') return null;
  let text = redactDiagnostic(value);
  // 额外剥离微信号 / 群聊 ID / Cookie / 长十六进制密钥 / 本地绝对路径残留，确保日志可放心外发排障
  text = text
    .replace(/\bwxid_[a-zA-Z0-9_-]+\b/gu, '[chat]')
    .replace(/\b\d{5,}@chatroom\b/gu, '[group]')
    .replace(/(?:^|\b)(?:set-)?cookie\s*[:=]\s*[^\r\n]+/giu, 'cookie:[redacted]')
    .replace(/\b(?:sessionid|csrftoken|SESSDATA|bili_jct|ac_time_value)\s*[:=]\s*[^\s;,&]+/giu, '[cookie-redacted]')
    .replace(/\b[a-fA-F0-9]{32,}\b/gu, '[hex-redacted]')
    .replace(/[A-Za-z]:\\[^\s"'`]+/gu, '[path]')
    .replace(/\s+/gu, ' ')
    .trim();
  if (!text) return null;
  return text.slice(0, maxLen);
}

function cleanToken(value, maxLen = 64) {
  if (typeof value !== 'string') return null;
  const cleaned = cleanText(value, maxLen);
  if (!cleaned) return null;
  return cleaned.slice(0, maxLen);
}

function cleanHash(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().toLowerCase();
  return /^[a-f0-9]{8,16}$/u.test(trimmed) ? trimmed : null;
}

function cleanMarks(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out = {};
  let count = 0;
  for (const [k, v] of Object.entries(raw)) {
    if (count >= 24) break;
    if (typeof k !== 'string' || !k.trim() || typeof v !== 'number' || !Number.isFinite(v)) continue;
    const key = cleanToken(k, 48);
    if (!key) continue;
    out[key] = Math.round(v);
    count++;
  }
  return count ? out : null;
}

function dateKey(ms) {
  const d = new Date(ms);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function sanitizeLogEntry(raw, fallbackAt = Date.now()) {
  const at = Number.isFinite(Number(raw?.at)) && Number(raw.at) > 0 ? Math.round(Number(raw.at)) : fallbackAt;
  const level = LEVELS.has(raw?.level) ? raw.level : 'info';
  const entry = {
    at,
    level,
    module: cleanToken(raw?.module, 40) || 'host',
    stage: cleanToken(raw?.stage, 48) || 'event',
  };
  const outcome = cleanToken(raw?.outcome, 80);
  if (outcome) entry.outcome = outcome;
  const code = cleanToken(raw?.code, 80);
  if (code) entry.code = code;
  const reason = cleanText(raw?.reason, 160);
  if (reason) entry.reason = reason;
  const detail = cleanText(raw?.detail, 160);
  if (detail) entry.detail = detail;
  if (raw?.chatType === 'private' || raw?.chatType === 'group' || raw?.chatType === 'desktop') {
    entry.chatType = raw.chatType;
  }
  const chatHash = cleanHash(raw?.chatHash) || shortHash(raw?.chatId);
  if (chatHash) entry.chatHash = chatHash;
  const eventHash = cleanHash(raw?.eventHash) || shortHash(raw?.eventId);
  if (eventHash) entry.eventHash = eventHash;
  const cmdHash = cleanHash(raw?.cmdHash) || shortHash(raw?.commandId);
  if (cmdHash) entry.cmdHash = cmdHash;
  if (Number.isFinite(Number(raw?.latencyMs)) && Number(raw.latencyMs) >= 0) {
    entry.latencyMs = Math.round(Number(raw.latencyMs));
  }
  if (Number.isSafeInteger(raw?.bubbles) && raw.bubbles >= 0) {
    entry.bubbles = raw.bubbles;
  }
  const marks = cleanMarks(raw?.marks);
  if (marks) entry.marks = marks;
  return entry;
}

export function formatLogLine(entry) {
  const d = new Date(entry.at);
  const ts = `${dateKey(entry.at)} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}.${String(d.getMilliseconds()).padStart(3, '0')}`;
  const parts = [`[${ts}]`, `[${String(entry.level || 'info').toUpperCase()}]`, `[${entry.module}]`, `stage=${entry.stage}`];
  if (entry.outcome) parts.push(`outcome=${entry.outcome}`);
  if (entry.code && entry.code !== entry.outcome) parts.push(`code=${entry.code}`);
  if (entry.chatType || entry.chatHash) {
    parts.push(`chat=${entry.chatType || 'chat'}:${entry.chatHash || '?'}`);
  }
  if (entry.eventHash) parts.push(`ev=${entry.eventHash}`);
  if (entry.cmdHash) parts.push(`cmd=${entry.cmdHash}`);
  if (entry.bubbles != null) parts.push(`bubbles=${entry.bubbles}`);
  if (entry.latencyMs != null) parts.push(`ms=${entry.latencyMs}`);
  if (entry.reason) parts.push(`reason=${JSON.stringify(entry.reason)}`);
  if (entry.detail) parts.push(`detail=${JSON.stringify(entry.detail)}`);
  if (entry.marks) parts.push(`marks=${JSON.stringify(entry.marks)}`);
  return parts.join(' ');
}

export class DiagnosticLogger {
  constructor({
    dir = null,
    maxFileBytes = DEFAULT_MAX_FILE_BYTES,
    retainDays = DEFAULT_RETAIN_DAYS,
    now = Date.now,
  } = {}) {
    this.dir = dir;
    this.maxFileBytes = maxFileBytes;
    this.retainDays = retainDays;
    this.now = now;
    this.entries = [];
    this._lastPruneDay = '';
    this.#loadRecent();
  }

  #fileFor(ms) {
    return path.join(this.dir, `yuyu-${dateKey(ms)}.jsonl`);
  }

  #pruneOldFiles(nowMs) {
    if (!this.dir || !existsSync(this.dir)) return;
    const today = dateKey(nowMs);
    if (this._lastPruneDay === today) return;
    this._lastPruneDay = today;
    const cutoff = nowMs - Math.max(1, this.retainDays) * DAY_MS;
    try {
      for (const name of readdirSync(this.dir)) {
        const match = name.match(/^yuyu-(\d{4}-\d{2}-\d{2})(?:\.prev)?\.jsonl$/u);
        if (!match) continue;
        const stamp = Date.parse(`${match[1]}T23:59:59`);
        if (Number.isFinite(stamp) && stamp < cutoff) {
          try { unlinkSync(path.join(this.dir, name)); } catch {}
        }
      }
    } catch {}
  }

  #retentionCutoff(nowMs) {
    return nowMs - Math.max(1, this.retainDays) * DAY_MS;
  }

  #pruneMemory(nowMs) {
    const cutoff = this.#retentionCutoff(nowMs);
    if (this.entries.length && this.entries[0].at < cutoff) {
      this.entries = this.entries.filter(item => item.at >= cutoff);
    }
    if (this.entries.length > MAX_MEMORY_ENTRIES) {
      this.entries.splice(0, this.entries.length - MAX_MEMORY_ENTRIES);
    }
  }

  #loadRecent() {
    if (!this.dir || !existsSync(this.dir)) return;
    const nowMs = this.now();
    this.#pruneOldFiles(nowMs);
    const yFile = this.#fileFor(nowMs - DAY_MS);
    const tFile = this.#fileFor(nowMs);
    const candidates = [
      yFile.replace(/\.jsonl$/u, '.prev.jsonl'),
      yFile,
      tFile.replace(/\.jsonl$/u, '.prev.jsonl'),
      tFile,
    ];
    for (const file of candidates) {
      if (!existsSync(file)) continue;
      try {
        const text = readFileSync(file, 'utf8');
        for (const line of text.split('\n')) {
          if (!line.trim()) continue;
          try {
            this.entries.push(sanitizeLogEntry(JSON.parse(line), nowMs));
          } catch {}
        }
      } catch {}
    }
    this.#pruneMemory(nowMs);
  }

  record(raw) {
    const nowMs = this.now();
    const entry = sanitizeLogEntry(raw, nowMs);
    this.entries.push(entry);
    this.#pruneMemory(nowMs);
    if (this.dir) {
      try {
        mkdirSync(this.dir, { recursive: true });
        this.#pruneOldFiles(nowMs);
        const file = this.#fileFor(entry.at);
        if (existsSync(file) && statSync(file).size >= this.maxFileBytes) {
          const prev = file.replace(/\.jsonl$/u, '.prev.jsonl');
          try { if (existsSync(prev)) unlinkSync(prev); } catch {}
          renameSync(file, prev);
        }
        appendFileSync(file, JSON.stringify(entry) + '\n', { mode: 0o600 });
      } catch {}
    }
    return entry;
  }

  query({ limit = 200, level = 'all', module: mod = 'all' } = {}) {
    const nowMs = this.now();
    this.#pruneMemory(nowMs);
    const cap = Math.max(1, Math.min(400, Math.trunc(Number(limit) || 200)));
    const minRank = level === 'error' ? LEVEL_RANK.error : level === 'warn' ? LEVEL_RANK.warn : 0;
    const modPrefix = typeof mod === 'string' && mod && mod !== 'all' ? mod.trim() : '';
    const filtered = this.entries.filter(item => {
      if (minRank && (LEVEL_RANK[item.level] || 0) < minRank) return false;
      if (modPrefix && !item.module.startsWith(modPrefix)) return false;
      return true;
    });
    const slice = filtered.slice(-cap);
    return {
      ok: true,
      logDir: this.dir ? path.basename(this.dir) : null,
      todayFile: this.dir ? path.basename(this.#fileFor(this.now())) : null,
      total: this.entries.length,
      items: slice,
    };
  }

  exportText({ meta = {}, traces = [], limit = 200, level = 'all', module: mod = 'all' } = {}) {
    const { items, todayFile } = this.query({ limit, level, module: mod });
    const lines = [
      '=== 羽羽（yuyu-dsh-v3）脱敏排障诊断报告 ===',
      '说明：本报告已自动隐藏聊天正文、微信号/群号、本机路径与所有密钥凭据，可安全用于排障反馈。',
      `导出时间: ${new Date(this.now()).toISOString()}`,
    ];
    for (const [k, v] of Object.entries(meta)) {
      if (v === undefined || v === null || v === '') continue;
      lines.push(`${k}: ${typeof v === 'object' ? JSON.stringify(v) : String(v)}`);
    }
    if (todayFile) lines.push(`当前日志文件: logs/${todayFile}`);
    if (Array.isArray(traces) && traces.length) {
      lines.push('', `--- 最近入站/投递轨迹（共 ${traces.length} 条，已脱敏）---`);
      for (const t of traces.slice(0, 15)) {
        const at = Number.isFinite(t?.at) ? new Date(t.at).toISOString() : '';
        const steps = Array.isArray(t?.steps)
          ? t.steps.map(s => `${s.label}:${s.status}(${s.code || ''})`).join(' -> ')
          : '';
        lines.push(`[${at}] ${t.chatType || '?'}#${t.id || '?'} [${t.category || '?'}] ${t.summary || ''} | ${steps}`);
      }
    }
    lines.push('', `--- 最近脱敏运行日志（共 ${items.length} 条）---`);
    if (!items.length) {
      lines.push('（暂无匹配日志记录）');
    } else {
      for (const item of items) lines.push(formatLogLine(item));
    }
    return lines.join('\n') + '\n';
  }
}

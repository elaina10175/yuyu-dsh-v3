// 脱敏运行遥测与诊断统计（绝不记录聊天正文、微信号或群 ID）。
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync } from 'node:fs';
import path from 'node:path';
import { LEAK_REASONS } from '../text/leak-guard.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_FILE_BYTES = 4 * 1024 * 1024;
const MAX_MEMORY_EVENTS = 2000;
const OBSERVER_TIMINGS = ['judgeMs', 'judgeQueueWaitMs', 'summarizeMs', 'extractMs'];

const ALLOWED_KEYS = new Set([
  'at',
  'type',
  'chatType',
  'trigger',
  'outcome',
  'bubbles',
  'durationMs',
  'stage',
  'code',
  'hint',
  'tier',
  'dryRun',
]);

function sanitizeEntry(raw) {
  const entry = { at: Number(raw?.at) || Date.now() };
  if (raw?.type === 'leak_blocked') {
    const reason = LEAK_REASONS.includes(raw.reason) ? raw.reason : 'unknown';
    const count = Number.isSafeInteger(raw.count) && raw.count > 0 ? raw.count : 1;
    return { ...entry, type: 'leak_blocked', reason, count };
  }
  for (const key of ALLOWED_KEYS) {
    if (key === 'at' || raw?.[key] === undefined || raw[key] === null) continue;
    const val = raw[key];
    if (typeof val === 'number') {
      if (Number.isFinite(val)) entry[key] = Math.round(val);
    } else if (typeof val === 'boolean') {
      entry[key] = val;
    } else if (typeof val === 'string') {
      entry[key] = val.replace(/\s+/gu, ' ').trim().slice(0, 160);
    }
  }
  return entry;
}

function percentile(sorted, p) {
  if (!sorted.length) return null;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

function summarizeLatencies(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return {
    count: sorted.length,
    p50: percentile(sorted, 50),
    p90: percentile(sorted, 90),
    max: sorted.length ? sorted[sorted.length - 1] : null,
  };
}

export class TelemetryTracker {
  constructor({ file = null, maxFileBytes = MAX_FILE_BYTES, now = Date.now, onRecord = null } = {}) {
    this.file = file;
    this.maxFileBytes = maxFileBytes;
    this.now = now;
    this.onRecord = typeof onRecord === 'function' ? onRecord : null;
    this.events = [];
    this.observerTimings = [];
    this.#loadRecent();
  }

  #loadRecent() {
    if (!this.file || !existsSync(this.file)) return;
    try {
      const cutoff = this.now() - DAY_MS;
      const lines = readFileSync(this.file, 'utf8').split('\n');
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const parsed = JSON.parse(line);
          if (Number(parsed?.at) >= cutoff) {
            this.events.push(sanitizeEntry(parsed));
          }
        } catch {}
      }
      if (this.events.length > MAX_MEMORY_EVENTS) {
        this.events = this.events.slice(-MAX_MEMORY_EVENTS);
      }
    } catch {}
  }

  record(raw) {
    const entry = sanitizeEntry({ at: this.now(), ...raw });
    this.events.push(entry);
    if (this.events.length > MAX_MEMORY_EVENTS) {
      this.events.splice(0, this.events.length - MAX_MEMORY_EVENTS);
    }
    if (this.file) {
      try {
        mkdirSync(path.dirname(this.file), { recursive: true });
        if (existsSync(this.file) && statSync(this.file).size >= this.maxFileBytes) {
          const prev = this.file.replace(/\.jsonl$/u, '.prev.jsonl');
          renameSync(this.file, prev);
        }
        appendFileSync(this.file, JSON.stringify(entry) + '\n', { mode: 0o600 });
      } catch {}
    }
    if (this.onRecord) {
      try { this.onRecord(entry); } catch {}
    }
    return entry;
  }

  // Hot path: keep only numeric samples in memory, separate from delivery events and disk I/O.
  recordGroupObserverTiming(raw) {
    const entry = { at: this.now() };
    for (const key of OBSERVER_TIMINGS) {
      if (Number.isFinite(raw[key]) && raw[key] >= 0) entry[key] = Math.round(raw[key]);
    }
    this.observerTimings.push(entry);
    if (this.observerTimings.length > MAX_MEMORY_EVENTS) this.observerTimings.shift();
  }

  summary(nowMs = this.now()) {
    const cutoff = nowMs - DAY_MS;
    const recent = this.events.filter(e => e.at >= cutoff);
    const observer = this.observerTimings.filter(e => e.at >= cutoff);
    const wakes = { total: 0, private: 0, group: 0, direct: 0, soft: 0 };
    const outcomes = { enqueued: 0, confirmed: 0, sent: 0, bubbles: 0, skipped: 0, closed: 0, dived: 0, failed: 0, fallbackPlainText: 0 };
    const localFilter = { evaluated: 0, wouldDrop: 0, dropped: 0, dryRun: 0 };
    const deliveryLatencies = [];
    const turnLatencies = [];
    const recentFailures = [];
    let leakBlocked = 0;

    for (const e of recent) {
      if (e.type === 'leak_blocked') {
        leakBlocked += e.count;
      } else if (e.type === 'wake') {
        wakes.total += 1;
        if (e.chatType === 'private') wakes.private += 1;
        else if (e.chatType === 'group') wakes.group += 1;
        if (e.trigger === 'direct' || e.trigger === 'mentioned' || e.trigger === 'pat' || e.trigger === 'private' || e.trigger === 'master') {
          wakes.direct += 1;
        } else {
          wakes.soft += 1;
        }
      } else if (e.type === 'filter') {
        localFilter.evaluated += 1;
        if (e.outcome === 'would-drop') {
          localFilter.wouldDrop += 1;
          if (e.dryRun) localFilter.dryRun += 1;
        } else if (e.outcome === 'dropped') {
          localFilter.wouldDrop += 1;
          localFilter.dropped += 1;
        }
      } else if (e.type === 'turn') {
        if (e.outcome === 'enqueued' || e.outcome === 'sent') {
          outcomes.enqueued += 1;
          outcomes.bubbles += Math.max(1, Number(e.bubbles) || 1);
        } else if (e.outcome === 'fallbackPlainText') {
          outcomes.fallbackPlainText += 1;
          outcomes.enqueued += 1;
          outcomes.bubbles += Math.max(1, Number(e.bubbles) || 1);
        } else if (e.outcome === 'skipped') {
          outcomes.skipped += 1;
        } else if (e.outcome === 'closed') {
          outcomes.closed += 1;
        } else if (e.outcome === 'dived') {
          outcomes.dived += 1;
        } else if (e.outcome === 'failed') {
          outcomes.failed += 1;
        }
      } else if (e.type === 'delivery') {
        if (e.outcome === 'confirmed') {
          outcomes.confirmed += 1;
          outcomes.sent += 1;
        } else if (e.outcome === 'failed') {
          outcomes.failed += 1;
        }
      }

      if (e.type === 'delivery' && e.outcome === 'confirmed' && Number.isFinite(e.durationMs) && e.durationMs >= 0) {
        deliveryLatencies.push(e.durationMs);
      } else if (e.type === 'turn' && e.outcome !== 'failed' && Number.isFinite(e.durationMs) && e.durationMs >= 0) {
        turnLatencies.push(e.durationMs);
      }

      if (e.outcome === 'failed' || e.type === 'failure') {
        recentFailures.push({
          at: e.at,
          chatType: e.chatType ?? null,
          stage: e.stage ?? e.type ?? 'turn',
          code: e.code ?? 'unknown',
          hint: e.hint ?? null,
        });
      }
    }

    return {
      windowHours: 24,
      wakes,
      outcomes,
      localFilter,
      leakBlocked,
      latencyMs: summarizeLatencies(deliveryLatencies),
      turnLatencyMs: summarizeLatencies(turnLatencies),
      groupObserver: Object.fromEntries(OBSERVER_TIMINGS.map(key =>
        [key, summarizeLatencies(observer.map(e => e[key]).filter(Number.isFinite))])),
      recentFailures: recentFailures.slice(-10).reverse(),
    };
  }
}

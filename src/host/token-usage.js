import { readFileSync } from 'node:fs';
import { lstat, readFile, readdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import * as zlib from 'node:zlib';

const DAY_MS = 86_400_000;
const BEIJING_OFFSET = 8 * 3_600_000;
const dayOf = at => new Date(at + BEIJING_OFFSET).toISOString().slice(0, 10);
const number = value => typeof value === 'number' || (typeof value === 'string' && value.trim()) ? Number(value) : 0;
const positive = value => Number.isFinite(number(value)) ? Math.max(0, number(value)) : 0;
const tokenCount = value => {
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return undefined;
  const count = Number(value);
  return Number.isFinite(count) ? Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, Math.trunc(count))) : undefined;
};
const tokens = (...values) => {
  for (const value of values) {
    const count = tokenCount(value);
    if (count !== undefined) return count;
  }
  return 0;
};

const fields = ['inputTokens', 'cacheReadTokens', 'cacheWriteTokens', 'outputTokens', 'totalTokens', 'calls'];
const empty = () => Object.fromEntries(fields.map(key => [key, 0]));
const add = (totals, row) => {
  for (const key of fields) totals[key] += row[key];
  return totals;
};
const withoutWrites = ({ cacheWriteTokens, ...totals }) => totals;
const chatPresets = new Set(['yuyu-v3', 'yuyu-v3-test', 'yuyu-v3-group', 'yuyu-v3-group-test']);
const sessionBucket = (preset, bound) => bound || chatPresets.has(preset) ? 'chat' : preset === 'yuyu-work' ? 'background' : null;
const decompress = typeof zlib.zstdDecompress === 'function'
  ? promisify(zlib.zstdDecompress) : zlib.zstdDecompressSync;
const timestamp = value => value instanceof Date ? value.getTime()
  : typeof value === 'string' && !/^\d+$/u.test(value) ? Date.parse(value) : number(value);
const validTime = at => Number.isFinite(at) && Math.abs(at) <= 8.64e15 - BEIJING_OFFSET;

export function normalizeTokenUsage(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const splitInput = tokenCount(raw.inputTokens);
  const prompt = tokenCount(raw.promptTokens) ?? tokenCount(raw.prompt_tokens);
  const rawInput = splitInput ?? prompt ?? 0;
  const cacheReadTokens = tokens(raw.cacheReadTokens, raw.cachedInputTokens, raw.prompt_cache_hit_tokens);
  const cacheWriteTokens = tokens(raw.cacheWriteTokens, raw.cacheCreationInputTokens);
  const outputTokens = tokens(raw.outputTokens, raw.completionTokens, raw.completion_tokens);
  const reportedTotal = tokens(raw.totalTokens, raw.total_tokens);
  const cacheTokens = cacheReadTokens + cacheWriteTokens;
  const inclusiveInput = (splitInput === undefined && prompt !== undefined)
    || (reportedTotal > 0 && reportedTotal === rawInput + outputTokens && rawInput >= cacheTokens);
  const inputTokens = tokenCount(raw.prompt_cache_miss_tokens) ??
    (inclusiveInput ? Math.max(0, rawInput - cacheTokens) : rawInput);
  const totalTokens = Math.max(reportedTotal, inputTokens + cacheTokens + outputTokens);
  return totalTokens > 0 ? { inputTokens, cacheReadTokens, cacheWriteTokens, outputTokens, totalTokens } : null;
}

export function readSurfcoreBiliUsage({ surfcoreDir = null, todayDay = dayOf(Date.now()) } = {}) {
  if (!surfcoreDir) return { available:false, day:todayDay, tokens:0, cost:0 };
  for (const name of ['token-usage-daily.json', 'token-usage-state.json']) {
    try {
      const data = JSON.parse(readFileSync(path.join(surfcoreDir, name), 'utf8'));
      const bili = data.bili ?? data.categories?.bili;
      if (data.day === todayDay && bili && typeof bili === 'object' && !Array.isArray(bili)) {
        return { available: true, day: todayDay, tokens: tokens(bili.tokens), cost: positive(bili.cost) };
      }
    } catch {}
  }
  return { available: false, day: todayDay, tokens: 0, cost: 0 };
}

const isValidBucket = bucket => bucket === 'chat' || bucket === 'background' || bucket === 'bili' || (typeof bucket === 'string' && /^ext:[a-z][a-z0-9_-]{1,31}$/.test(bucket));

export function createTokenUsageStore(db, { now: clock = Date.now } = {}) {
  try { db.exec('PRAGMA busy_timeout = 5000'); } catch {}
  db.exec(`
    CREATE TABLE IF NOT EXISTS token_usage_daily(
      day TEXT NOT NULL, bucket TEXT NOT NULL, provider TEXT NOT NULL DEFAULT '', model TEXT NOT NULL DEFAULT '',
      calls INTEGER NOT NULL DEFAULT 0, input_tokens INTEGER NOT NULL DEFAULT 0, cache_read_tokens INTEGER NOT NULL DEFAULT 0,
      cache_write_tokens INTEGER NOT NULL DEFAULT 0, output_tokens INTEGER NOT NULL DEFAULT 0, total_tokens INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL, PRIMARY KEY(day, bucket, provider, model));
    CREATE TABLE IF NOT EXISTS token_usage_seen(
      session_id TEXT NOT NULL, seq INTEGER NOT NULL, day TEXT NOT NULL, recorded_at INTEGER NOT NULL,
      PRIMARY KEY(session_id, seq));
    CREATE INDEX IF NOT EXISTS token_usage_seen_recorded_at ON token_usage_seen(recorded_at);
  `);
  const markSeen = db.prepare('INSERT OR IGNORE INTO token_usage_seen VALUES (?, ?, ?, ?)');
  const pruneSeen = db.prepare('DELETE FROM token_usage_seen WHERE recorded_at < ?');
  const upsert = db.prepare(`
    INSERT INTO token_usage_daily VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(day, bucket, provider, model) DO UPDATE SET
      calls = calls + 1,
      input_tokens = input_tokens + excluded.input_tokens,
      cache_read_tokens = cache_read_tokens + excluded.cache_read_tokens,
      cache_write_tokens = cache_write_tokens + excluded.cache_write_tokens,
      output_tokens = output_tokens + excluded.output_tokens,
      total_tokens = total_tokens + excluded.total_tokens,
      updated_at = excluded.updated_at
  `);
  const windowRows = db.prepare(`
    SELECT day, bucket, sum(input_tokens) AS inputTokens, sum(cache_read_tokens) AS cacheReadTokens,
      sum(cache_write_tokens) AS cacheWriteTokens, sum(output_tokens) AS outputTokens,
      sum(total_tokens) AS totalTokens, sum(calls) AS calls
    FROM token_usage_daily WHERE day BETWEEN ? AND ? GROUP BY day, bucket
  `);
  let nextPrune = -Infinity;

  return {
    hasBinding(sessionId) {
      if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='conversation_bindings'").get()) return false;
      return Boolean(db.prepare('SELECT 1 FROM conversation_bindings WHERE session_id=?').get(sessionId));
    },
    record({ bucket, provider, model, usage, at, sessionId, seq } = {}) {
      const normalized = normalizeTokenUsage(usage);
      if (!normalized || !isValidBucket(bucket)) return { recorded: false, duplicate: false };
      const recordedAt = clock();
      const eventAt = at == null ? recordedAt : timestamp(at);
      if (!validTime(eventAt)) return { recorded: false, duplicate: false };
      const day = dayOf(eventAt);
      const prune = recordedAt >= nextPrune;
      let duplicate = false;
      db.exec('BEGIN IMMEDIATE');
      try {
        if (prune) pruneSeen.run(recordedAt - 14 * DAY_MS);
        if (typeof sessionId === 'string' && sessionId && Number.isInteger(seq)) {
          duplicate = markSeen.run(sessionId, seq, day, recordedAt).changes === 0;
        }
        if (!duplicate) {
          const { inputTokens, cacheReadTokens, cacheWriteTokens, outputTokens, totalTokens } = normalized;
          upsert.run(day, bucket, String(provider ?? ''), String(model ?? ''), inputTokens, cacheReadTokens,
            cacheWriteTokens, outputTokens, totalTokens, recordedAt);
        }
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
      if (prune) nextPrune = recordedAt + DAY_MS;
      return { recorded: !duplicate, duplicate };
    },
    summary({ now = clock(), surfcoreDir = null } = {}) {
      const at = timestamp(now);
      const todayDay = dayOf(at);
      const startDay = dayOf(at - 6 * DAY_MS);
      const rows = windowRows.all(startDay, todayDay);
      const chat = empty();
      const background = empty();
      const recent = empty();
      const biliToday = empty();
      const extensionsToday = {};
      const series = Array.from({ length: 7 }, (_, index) => {
        const day = dayOf(at - (6 - index) * DAY_MS);
        const totals = empty();
        let chatTokens = 0, backgroundTokens = 0;
        for (const row of rows) {
          if (row.day !== day) continue;
          if (row.bucket === 'chat' || row.bucket === 'background') {
            add(totals, row);
            if (row.bucket === 'chat') chatTokens += row.totalTokens;
            if (row.bucket === 'background') backgroundTokens += row.totalTokens;
            if (day === todayDay && row.bucket === 'chat') add(chat, row);
            if (day === todayDay && row.bucket === 'background') add(background, row);
          } else if (day === todayDay && row.bucket === 'bili') {
            add(biliToday, row);
          } else if (day === todayDay && row.bucket.startsWith('ext:')) {
            const extId = row.bucket.slice(4);
            extensionsToday[extId] ??= empty();
            add(extensionsToday[extId], row);
          }
        }
        add(recent, totals);
        return { day, ...withoutWrites(totals), chatTokens, backgroundTokens };
      });
      const today = add(add(empty(), chat), background);
      const input = today.inputTokens + today.cacheReadTokens + today.cacheWriteTokens;
      const bili = biliToday.totalTokens > 0
        ? { available: true, day: todayDay, tokens: biliToday.totalTokens, cost: 0, calls: biliToday.calls, source: 'native' }
        : readSurfcoreBiliUsage({ surfcoreDir, todayDay });
      const extensions = Object.fromEntries(Object.entries(extensionsToday).map(([k, v]) => [k, withoutWrites(v)]));
      return {
        todayDay,
        today: { ...today, cacheHitRate: input ? Math.round(1000 * today.cacheReadTokens / input) / 10 : null,
          chat: withoutWrites(chat), background: withoutWrites(background) },
        last7Days: { ...withoutWrites(recent), avgPerDay: recent.totalTokens / 7, series },
        bili,
        ...(Object.keys(extensions).length ? { extensions } : {}),
      };
    },
  };
}

export function recordChatTokenUsage(ctx, store, session, event) {
  if (event?.type !== 'assistant/message' || !event.data?.usage || !session?.id) return;
  let preset = session.ownEvents?.()?.findLast(item => item.type === 'agent-preset/selected')?.data?.agentPreset ?? session.header?.agentPreset;
  if (!preset && typeof ctx?.sessionProjections?.stateOf === 'function') {
    try { preset = ctx.sessionProjections.stateOf(session, 'agentPreset'); } catch {}
  }
  const bucket = sessionBucket(preset, store.hasBinding(session.id));
  if (!bucket) return;
  const route = session.requestHeader?.()?.config;
  const source = event.data.message?.source;
  store.record({
    bucket, sessionId: session.id, seq: event.seq, at: event.time,
    provider: event.data.provider ?? source?.provider ?? route?.provider,
    model: event.data.model ?? source?.model ?? route?.model,
    usage: event.data.usage,
  });
}

// Stream usage is cumulative. Keep one sample per request even when a provider sends it before finish.
const usageFields = [
  ['inputTokens', 'promptTokens', 'prompt_tokens'], ['prompt_cache_miss_tokens'],
  ['cacheReadTokens', 'cachedInputTokens', 'prompt_cache_hit_tokens'],
  ['cacheWriteTokens', 'cacheCreationInputTokens'], ['outputTokens', 'completionTokens', 'completion_tokens'],
  ['totalTokens', 'total_tokens'],
];

export function captureStreamUsage(ctx, { provider, model }) {
  const snapshot = {};
  let recorded = false;
  return {
    get usage() { return Object.keys(snapshot).length ? { ...snapshot } : null; },
    observe(chunk) {
      if (!chunk?.usage) return;
      for (const aliases of usageFields) {
        const key = aliases.find(alias => tokenCount(chunk.usage[alias]) !== undefined);
        if (!key) continue;
        for (const alias of aliases) delete snapshot[alias];
        snapshot[key] = chunk.usage[key];
      }
    },
    record() {
      const usage = this.usage;
      if (!recorded && normalizeTokenUsage(usage)) {
        recorded = true;
        try { (ctx?.get?.('yuyu') ?? ctx?.yuyu)?.recordTokenUsage?.({ bucket: 'background', provider, model, usage }); } catch {}
      }
    },
  };
}

export async function backfillYuyuSessions({ store, sessionsDir, now = Date.now(), maxDays = 7, signal, isPaused = () => false } = {}) {
  if (!sessionsDir || typeof decompress !== 'function' || !Number.isInteger(maxDays) || maxDays < 1) return;
  const at = timestamp(now);
  if (!validTime(at)) return;
  const cutoff = at - maxDays * DAY_MS;
  const maxCompressedBytes = 32 * 1024 * 1024;
  async function scan(directory, depth) {
    let entries;
    try { entries = await readdir(directory, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (signal?.aborted) return;
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
      const folder = path.join(directory, entry.name);
      try {
        const folderEntries = await readdir(folder, { withFileTypes: true }).catch(() => []);
        const sessionFiles = folderEntries
          .map(item => {
            if (!item.isFile() || item.isSymbolicLink()) return null;
            const match = /^session\.v(\d+)\.jsonl\.zstd$/u.exec(item.name);
            return match ? { name: item.name, version: Number(match[1]) } : null;
          })
          .filter(Boolean)
          .sort((a, b) => b.version - a.version);
        if (!sessionFiles.length) {
          if (depth > 1) await scan(folder, depth - 1);
          continue;
        }
        const file = path.join(folder, sessionFiles[0].name);
        const info = await lstat(file).catch(() => null);
        if (!info) continue;
        if (!info.isFile() || info.size > maxCompressedBytes || Math.max(info.mtimeMs, (await lstat(folder)).mtimeMs) < cutoff) continue;
        const compressed = await readFile(file);
        if (signal?.aborted) return;
        if (compressed.length > maxCompressedBytes) continue;
        const decoded = await decompress(compressed, { maxOutputLength: 64 * 1024 * 1024 });
        if (signal?.aborted) return;
        const lines = decoded.toString().split('\n');
        const events = lines.flatMap(line => {
          if (!line.trim()) return [];
          try { const event = JSON.parse(line); return event && typeof event === 'object' ? [event] : []; } catch { return []; }
        });
        const header = events[0];
        const sessionId = header?.sessionId ?? header?.id ?? entry.name;
        if (typeof sessionId !== 'string' || !sessionId) continue;
        const bound = store.hasBinding?.(sessionId);
        let preset = header?.agentPreset ?? events.find(event => event.type === 'agent-preset/selected')?.data?.agentPreset;
        let route = header?.config;
        for (const event of events) {
          if (event.type === 'agent-preset/selected') preset = event.data?.agentPreset;
          if (event.type === 'request/header') route = event.data?.header?.config;
          const bucket = sessionBucket(preset, bound);
          if (!bucket || event.type !== 'assistant/message' || !event.data?.usage ||
              !Number.isInteger(event.seq) || event.time == null) continue;
          const eventAt = timestamp(event.time);
          if (!validTime(eventAt) || eventAt < cutoff || eventAt > at) continue;
          while (isPaused() && !signal?.aborted) await delay(100, undefined, { signal });
          if (signal?.aborted) return;
          const source = event.data.message?.source;
          store.record({ bucket, sessionId, seq: event.seq, at: eventAt, usage: event.data.usage,
            provider: event.data.provider ?? source?.provider ?? route?.provider,
            model: event.data.model ?? source?.model ?? route?.model });
        }
      } catch {}
    }
  }
  // DSH groups sessions under workspaces. A workspace session directory can also be passed directly.
  await scan(sessionsDir, 2);
}

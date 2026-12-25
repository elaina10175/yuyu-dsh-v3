// Read-only diagnostics. Never serialize identifiers, raw errors, session text or timestamps.
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { zstdDecompressSync } from 'node:zlib';
import { parseArgs } from 'node:util';

function sessionLoader(sessions) {
  const cache = new Map();
  let dirs;
  return sessionId => {
    if (cache.has(sessionId)) return cache.get(sessionId);
    if (!sessionId || /[\\/:]/u.test(sessionId) || ['.', '..'].includes(sessionId)) throw new Error('missing-session-log');
    dirs ??= existsSync(sessions) ? readdirSync(sessions, { withFileTypes: true }).filter(e => e.isDirectory()) : [];
    const files = dirs.map(e => path.join(sessions, e.name, sessionId, 'session.v4.jsonl.zstd')).filter(existsSync);
    if (files.length !== 1) throw new Error(files.length ? 'ambiguous-session-log' : 'missing-session-log');
    const turns = new Map();
    let turn;
    for (const line of zstdDecompressSync(readFileSync(files[0])).toString('utf8').split(/\r?\n/u)) {
      if (!line.trim()) continue;
      const row = JSON.parse(line);
      const { type, data, time } = row.event ?? row;
      if (type === 'turn/start') turn = { id: data.turn, requestIds: new Set() };
      if (!turn) continue;
      if (type === 'user/message' && data.source?.kind === 'user' && data.source.rpcId) turn.requestIds.add(data.source.rpcId);
      if (type === 'request/header') turn.requestAt ??= time;
      if (type === 'assistant/message' && data.turn === turn.id) turn.answerAt = time;
      if (type !== 'turn/end' || data.turn !== turn.id) continue;
      if (data.reason?.kind === 'completed') {
        for (const id of turn.requestIds) turns.set(id, turns.has(id) ? null : { ...turn, completedAt: time });
      }
      turn = null;
    }
    cache.set(sessionId, turns);
    return turns;
  };
}

const valid = value => Number.isSafeInteger(value) && value >= 0;
const elapsed = (a, b) => valid(a) && valid(b) && a <= b ? b - a : null;
function add(bucket, key, ms) {
  if (valid(ms)) (bucket[key] ??= []).push(ms);
}
function summarize(values) {
  if (!values.length) return { p50: null, p90: null };
  const sorted = values.toSorted((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
  return { p50: Math.round(median), p90: sorted[Math.ceil(sorted.length * 0.9) - 1] };
}
function stats(values = [], total) {
  return { samples: values.length, missing: total - values.length, ...summarize(values) };
}
function stages(bucket, total) {
  return Object.fromEntries(Object.entries(bucket).map(([key, values]) => [key, stats(values, total)]));
}

const commonStages = {
  writerAndMemoryCheck: ['accepted', 'initialMemoryChecked'],
  initialSourceCheck: ['initialMemoryChecked', 'initialSourceChecked'],
  chatPreparation: ['initialSourceChecked', 'chatPrepared'],
  confirmationBaseline: ['chatPrepared', 'baselineReady'],
  executionAuthorization: ['baselineReady', 'executionAuthorized'],
  executionMemoryCheck: ['executionAuthorized', 'executionMemoryChecked'],
  encodingCheck: ['inputReady', 'typingStarted'],
  typing: ['typingStarted', 'typingFinished'],
  draftReadback: ['typingFinished', 'draftVerified'],
  clickToDatabaseConfirmation: ['clickPosted', 'confirmed'],
  postClickUiCheck: ['clickPosted', 'confirmationStarted'],
  databaseConfirmation: ['confirmationStarted', 'confirmed'],
};

// All offsets here come from ONE confirmed (command_id, lease_id). Never mix with host time.
export function bridgeStages(marks) {
  const result = {};
  const measure = (key, a, b) => {
    const ms = elapsed(marks[a], marks[b]);
    if (ms !== null) result[key] = ms;
  };
  for (const [key, [a, b]] of Object.entries(commonStages)) measure(key, a, b);
  const hasExecutionCheck = valid(marks.executionMemoryChecked);
  const legacy = !hasExecutionCheck && !valid(marks.finalMemoryChecked)
    && elapsed(marks.finalSourceChecked, marks.inputReady) !== null;
  measure('inputPreparation', hasExecutionCheck ? 'executionMemoryChecked' : 'finalSourceChecked', 'inputReady');
  if (legacy) {
    measure('finalSourceAndMemoryCheck', 'executionAuthorized', 'finalSourceChecked');
    measure('click', 'draftVerified', 'clickPosted');
  } else {
    // 3.8.3 already deferred checks until after draft verification, but lacked two boundaries.
    const start = valid(marks.beforeClickStart) ? 'beforeClickStart' : 'draftVerified';
    measure('beforeClick', 'draftVerified', 'beforeClickStart');
    measure('finalMemoryCheck', start, 'finalMemoryChecked');
    measure('finalSourceCheck', 'finalMemoryChecked', 'finalSourceChecked');
    measure('finalSourceAndMemoryCheck', start, 'finalSourceChecked');
    measure('verifyExecuting', 'finalSourceChecked', 'verifyExecutingDone');
    measure('click', 'verifyExecutingDone', 'clickPosted');
  }
  return result;
}

function parseObject(raw) {
  try {
    const obj = JSON.parse(raw);
    if (obj && typeof obj === 'object' && !Array.isArray(obj)) return obj;
  } catch {}
  return null;
}
function columns(db, table) {
  return new Set(db?.prepare('SELECT name FROM pragma_table_info(?)').all(table).map(row => row.name));
}
const has = (cols, ...names) => names.every(name => cols.has(name));
const claimStages = ['betweenSteps', 'discovery', 'capture', 'eventUpload', 'reconcile',
  'receiptUpload', 'claimRequest', 'send', 'sendReceiptUpload'];

function transportData(db) {
  const delivery = columns(db, 'delivery_timing');
  const timing = has(delivery, 'command_id', 'lease_id', 'outcome', 'marks')
    ? db.prepare("SELECT marks FROM delivery_timing WHERE command_id=? AND lease_id=? AND outcome='confirmed'") : null;
  const cols = columns(db, 'claim_timing');
  // The spool retains only 256 claim steps, including empty polls and interrupted steps.
  const claims = has(cols, 'command_id', 'lease_id', 'stages')
    ? db.prepare(`SELECT command_id, lease_id, stages, ${['started_at', 'ended_at', 'outcome']
      .map(key => cols.has(key) ? key : 'NULL AS ' + key).join(', ')} FROM claim_timing`).all()
      .map(row => ({ ...row, stages: parseObject(row.stages) })) : null;
  const oldest = Math.min(...(claims ?? []).map(row => row.started_at).filter(valid));
  return {
    marks(row) {
      if (!row.command_id || !row.lease_id) return null;
      const marks = parseObject(timing?.get(row.command_id, row.lease_id)?.marks);
      if (!marks) return null;
      const values = bridgeStages(marks);
      return Object.keys(values).length ? values : null;
    },
    activity(row, coverage) {
      coverage.sampled++;
      if (!claims || !row.command_id || !row.lease_id) {
        coverage.unknown++;
        return null;
      }
      const attempts = claims.filter(c => c.command_id === row.command_id && c.lease_id);
      const current = attempts.filter(c => c.lease_id === row.lease_id);
      if (!current.length) {
        if (valid(row.claim_at) && Number.isFinite(oldest) && row.claim_at < oldest) coverage.beforeWindow++;
        else coverage.missing++;
      } else if (current.some(c => claimStages.some(k => valid(c.stages?.[k]) && c.stages[k] > 0))) {
        coverage.nonzero++;
      } else if (current.some(c => claimStages.some(k => valid(c.stages?.[k])))) {
        coverage.zero++;
      } else coverage.unknown++;
      // The confirmed host lease is known even if its own timing has just rolled out.
      return new Set(attempts.filter(c => c.lease_id !== row.lease_id).map(c => c.lease_id)).size;
    },
    slowClaim(start, end) {
      const activity = claims?.filter(c => valid(c.started_at) && c.started_at <= end
        && (c.stages?.stepFinishedAt ?? c.ended_at) >= start) ?? [];
      const samples = {}, outcomes = {};
      for (const c of activity) {
        const reason = ['claimed', 'empty', 'source-unavailable', 'stopped', 'queue-capacity'].includes(c.outcome)
          ? c.outcome : claimStages.some(k => c.outcome === 'interrupted:' + k) ? c.outcome : 'other';
        outcomes[reason] = (outcomes[reason] ?? 0) + 1;
        for (const key of claimStages) add(samples, key, c.stages?.[key]);
      }
      return { waitMs: end - start, activity: activity.length, outcomes, stagesMs: stages(samples, activity.length) };
    },
  };
}

const coverage = () => ({ sampled: 0, nonzero: 0, zero: 0, beforeWindow: 0, missing: 0, unknown: 0 });
const triggerCodes = ['sample', 'conversation', 'mention', 'pat', 'context'];
const wakeCodes = ['private', 'model-wake', 'free-chat', 'engaged', 'mentioned', 'directed', 'master',
  'pat', 'named', 'followup', 'active', 'direct'];
const code = (value, allowed) => allowed.includes(value) ? value : value == null ? 'unknown' : 'other';
const ingress = () => ({ sampled: 0, stagesMs: { wechatToInbox: [], inboxToTurn: [], wechatToTurn: [], total: [] } });
function addIngress(bucket, row) {
  bucket.sampled++;
  add(bucket.stagesMs, 'wechatToInbox', elapsed(row.sent_at, row.received_at));
  add(bucket.stagesMs, 'inboxToTurn', elapsed(row.received_at, row.created_at));
  add(bucket.stagesMs, 'wechatToTurn', elapsed(row.sent_at, row.created_at));
  add(bucket.stagesMs, 'total', elapsed(row.sent_at, row.confirmed_at));
}

function hostQueries(db) {
  const o = columns(db, 'outbox'), i = columns(db, 'inbox'), w = columns(db, 'event_work');
  if (!has(o, 'status', 'bubble', 'event_id') || !has(i, 'event_id', 'payload')) return null;
  const work = w.has('event_id') ? 'LEFT JOIN event_work w ON w.event_id=o.event_id' : '';
  const field = (cols, alias, name) => cols.has(name) ? alias + '.' + name : 'NULL';
  const workField = name => work ? field(w, 'w', name) : 'NULL';
  const out = name => field(o, 'o', name);
  const sent = "json_extract(i.payload,'$.sentAt')";
  const select = `SELECT o.event_id, ${out('session_id')} AS out_session, ${out('turn_id')} AS turn_id,
    ${workField('session_id')} AS session_id, ${workField('request_id')} AS request_id,
    ${workField('created_at')} AS created_at, ${workField('wake_reason')} AS wake_reason,
    ${field(i, 'i', 'received_at')} AS received_at, ${sent} AS sent_at,
    json_extract(i.payload,'$.groupTrigger') AS trigger,
    ${out('command_id')} AS command_id, ${out('lease_id')} AS lease_id, ${out('executed_at')} AS executed_at,
    ${out('lease_until')} - 30000 AS claim_at,
    ${out('confirmed_at')} AS confirmed_at,
    CASE WHEN json_valid(${out('result')}) THEN json_extract(${out('result')},'$.evidence.observedAt') END AS observed_at
    FROM outbox o JOIN inbox i ON i.event_id=o.event_id ${work}
    WHERE o.status='confirmed' AND json_valid(i.payload) AND json_extract(i.payload,'$.kind')='text'`;
  // transport-server issues 30 s leases and keeps the last deadline after confirmation.
  const first = db.prepare(`${select} AND o.bubble=0 AND json_extract(i.payload,'$.chatType')=?
    AND (?=0 OR ${sent}>=?) ORDER BY ${o.has('seq') ? 'o.seq' : 'o.rowid'} DESC LIMIT ?`);
  const second = db.prepare(`${select} AND o.bubble=1 AND o.event_id=?`);
  return {
    recent: (type, since, limit) => first.all(type, since, since, limit),
    partner(row) {
      if (!row.session_id || !row.request_id || !row.event_id) return null;
      if (o.has('session_id') && row.out_session !== row.session_id) return null;
      const matches = second.all(row.event_id).filter(b => b.session_id === row.session_id && b.request_id === row.request_id
        && b.out_session === row.out_session && b.turn_id === row.turn_id && b.command_id !== row.command_id);
      return matches.length === 1 ? matches[0] : null;
    },
  };
}

function collectBridge(bucket, values) {
  for (const [key, ms] of Object.entries(values ?? {})) add(bucket, key, ms);
}

function aggregate(type, rows, host, transport, loadTurns) {
  const omitted = {}, phase = {}, bridge = {}, byTrigger = {}, slowClaims = [];
  const claimTiming = coverage();
  const bubblePairs = { paired: 0, missingMarks: 0, reclaimedAttempts: 0, claimTiming: coverage() };
  const pairTimes = { bubble0ConfirmedToBubble1Confirmed: [], bubble0ConfirmedToBubble1Claim: [],
    bubble1ClaimToExecution: [], bubble1ExecutionToConfirmation: [] };
  const secondBridge = {};
  let matched = 0, modelRequestTimestamps = 0, bridgeMatched = 0;
  const omit = reason => { omitted[reason] = (omitted[reason] ?? 0) + 1; };
  for (const row of rows) {
    const trigger = type === 'private' ? 'private' : 'group:' + code(row.trigger, triggerCodes);
    const group = byTrigger[trigger] ??= { ...ingress(), byWakeReason: {} };
    addIngress(group, row);
    addIngress(group.byWakeReason[code(row.wake_reason, wakeCodes)] ??= ingress(), row);

    const marks = transport.marks(row);
    if (marks) bridgeMatched++;
    collectBridge(bridge, marks);
    const firstRetries = transport.activity(row, claimTiming);
    const b = host.partner(row);
    if (b) {
      bubblePairs.paired++;
      const secondMarks = transport.marks(b);
      if (!marks || !secondMarks) bubblePairs.missingMarks++;
      collectBridge(secondBridge, secondMarks);
      const retries = transport.activity(b, bubblePairs.claimTiming);
      if (firstRetries === null || retries === null) bubblePairs.reclaimedAttempts = null;
      else if (bubblePairs.reclaimedAttempts !== null) bubblePairs.reclaimedAttempts += firstRetries + retries;
      add(pairTimes, 'bubble0ConfirmedToBubble1Confirmed', elapsed(row.confirmed_at, b.confirmed_at));
      add(pairTimes, 'bubble0ConfirmedToBubble1Claim', elapsed(row.confirmed_at, b.claim_at));
      add(pairTimes, 'bubble1ClaimToExecution', elapsed(b.claim_at, b.executed_at));
      add(pairTimes, 'bubble1ExecutionToConfirmation', elapsed(b.executed_at, b.confirmed_at));
    }

    if (!row.session_id || !row.request_id || (row.out_session != null && row.out_session !== row.session_id)) {
      omit('missing-or-mismatched-work');
      continue;
    }
    if (/:(?:f1|r1)$/u.test(row.request_id)) { omit('model-retry'); continue; }
    let turn;
    try {
      turn = loadTurns(row.session_id).get(row.request_id);
    } catch (error) {
      omit(['ambiguous-session-log', 'missing-session-log'].includes(error?.message) ? error.message : 'unreadable-session-log');
      continue;
    }
    if (!turn) { omit('unmatched-turn'); continue; }
    // Only the original end-to-end report can fall back to evidence from older ledgers.
    // Trigger and bubble intervals require the host's receipt timestamp.
    const confirmedAt = row.confirmed_at ?? row.observed_at;
    const checkpoints = [row.sent_at, row.created_at, turn.answerAt, turn.completedAt,
      row.claim_at, row.executed_at, confirmedAt];
    if (checkpoints.some((time, i) => !valid(time) || (i > 0 && time < checkpoints[i - 1]))) {
      omit('missing-or-unordered-timestamp');
      continue;
    }
    matched++;
    add(phase, 'wechatToInbox', elapsed(row.sent_at, row.received_at));
    add(phase, 'inboxToTurn', elapsed(row.received_at, row.created_at));
    add(phase, 'wechatToTurn', row.created_at - row.sent_at);
    add(phase, 'turnToAnswer', turn.answerAt - row.created_at);
    if (valid(turn.requestAt) && turn.requestAt >= row.created_at && turn.requestAt <= turn.answerAt) {
      modelRequestTimestamps++;
      add(phase, 'modelRequestToAnswer', turn.answerAt - turn.requestAt);
    }
    add(phase, 'answerToTurnEnd', turn.completedAt - turn.answerAt);
    add(phase, 'turnEndToClaim', row.claim_at - turn.completedAt);
    if (row.claim_at - turn.completedAt >= 2000) slowClaims.push(transport.slowClaim(turn.completedAt, row.claim_at));
    add(phase, 'claimToExecution', row.executed_at - row.claim_at);
    add(phase, 'executionToConfirmation', confirmedAt - row.executed_at);
    add(phase, 'total', confirmedAt - row.sent_at);
  }
  for (const group of Object.values(byTrigger)) {
    for (const bucket of [group, ...Object.values(group.byWakeReason)]) {
      bucket.stagesMs = stages(bucket.stagesMs, bucket.sampled);
    }
  }
  Object.assign(bubblePairs, stages(pairTimes, bubblePairs.paired));
  bubblePairs.bubble1BridgeStagesMs = stages(secondBridge, bubblePairs.paired);
  return { sampled: rows.length, matched, modelRequestTimestamps, omitted,
    stagesMs: Object.fromEntries(Object.entries(phase).map(([key, values]) => [key, summarize(values)])),
    bridgeMatched, slowClaims, bridgeStagesMs: stages(bridge, rows.length), byTrigger, bubblePairs, claimTiming };
}

export function analyzeLatency({ db, transport, loadTurns = () => new Map(), since = 0, limit = 30 }) {
  const host = hostQueries(db);
  const timing = transportData(transport);
  const output = {};
  for (const type of ['private', 'group']) {
    output[type] = aggregate(type, host?.recent(type, since, limit) ?? [], host, timing, loadTurns);
  }
  if (!host) {
    const cols = columns(db, 'outbox');
    output.unknown = { reason: 'missing-host-schema', sampled: has(cols, 'status', 'bubble')
      ? db.prepare("SELECT count(*) n FROM outbox WHERE status='confirmed' AND bubble=0").get().n : null };
  }
  return output;
}

function main() {
  const { values } = parseArgs({ options: {
    'dsh-home': { type: 'string' },
    limit: { type: 'string', default: '30' },
    hours: { type: 'string' },
  } });
  const limit = Number(values.limit);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) throw new Error('--limit 必须为 1–200');
  const hours = values.hours === undefined ? null : Number(values.hours);
  if (hours !== null && (!Number.isFinite(hours) || hours <= 0)) throw new Error('--hours 必须为正数');
  const since = hours === null ? 0 : Math.max(0, Date.now() - hours * 3_600_000);
  const home = path.resolve(values['dsh-home'] ?? process.env.DSH_HOME ?? path.join(homedir(), '.dsh'));
  const runtime = path.join(home, 'yuyu-v3', 'runtime');
  const db = new DatabaseSync(path.join(runtime, 'host.sqlite'), { readOnly: true });
  let transport;
  try {
    const file = path.join(runtime, 'transport.sqlite');
    if (existsSync(file)) transport = new DatabaseSync(file, { readOnly: true });
    const loadTurns = sessionLoader(path.join(home, 'sessions'));
    console.log(JSON.stringify(analyzeLatency({ db, transport, loadTurns, since, limit }), null, 2));
  } finally {
    transport?.close();
    db.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();

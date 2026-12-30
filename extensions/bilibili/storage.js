// B 站官方内置扩展存储层：
// 1. actions.sqlite 站内写动作防重发账本（提交前持久化意图、成功记回执、超时/失联留 unknown 等查证）；
// 2. B 站运行态文件读写（quota / scores / favorites / daily-dynamic / fish-guard / whale-night / whale-listen / watch-history / settings）；
// 3. 凭据路径隔离于 ext-data/bilibili/credentials/（绝不进入普通备份或快照）。
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, appendFileSync } from 'node:fs';
import path from 'node:path';
import { writeFileDurableAtomicSync } from '../../src/host/atomic-file.js';

export const DEFAULT_BILI_SETTINGS = Object.freeze({
  self: { mid: '', name: '' },
  owner: { mid: '', name: '' },
  persona: { name: '羽羽', ownerTitle: '主人', selfClaim: '我' },
  night: {
    windows: [{ start: '20:00', end: '24:00', wakes: 1 }],
    skipChance: 0.3,
    maxVideos: 5,
    maxWakesPerDay: 3,
    minGapMin: 20,
  },
  preferences: {
    like: [],
    dislike: [],
    keywords: [],
    weights: {},
  },
  quota: { shareDaily: 3 },
  limits: {
    daily: 30,
    replyDaily: 50,
    taDaily: 15,
    mineDaily: 10,
    minePerPerson: 1,
    perUpMin: 10,
    perVideoMin: 60,
    perThreadMin: 1440,
    globalMin: 2,
  },
  dynamics: {
    enabled: true,
    gapMin: 30,
    kinds: {
      best: { enabled: true, slot: 8, minLen: 50, maxLen: 100, prefix: '' },
      game: { enabled: true, slot: 12, minLen: 60, maxLen: 200, prefix: '' },
      anime: { enabled: true, slot: 16, minLen: 60, maxLen: 200, prefix: '' },
      gaming: { enabled: true, slot: 20, minLen: 60, maxLen: 200, prefix: '' },
    },
  },
  interact: { enabled: true, maxCommentAgeDays: 14 },
  listen: {
    comment: true,
    commentIntervalSec: 300,
    scope: 'both',
    oncePerPerson: false,
    allDay: false,
  },
  share: { enabled: true, via: 'comment', minScore: 13, silentAfterDays: 3, decayPerDay: 1 },
  fishGuard: {
    enabled: true,
    sampleSize: 40,
    maxFishTopLevel: 3,
    maxFishMids: 3,
    maxFishRatio: 0.4,
    minSample: 8,
    gatherEnabled: true,
    forceGather: true,
    gatherMaxReplies: 6,
    gatherMaxFishReplies: 2,
    gatherMaxAgeHours: 72,
    gatherCooldownHours: 12,
    likeEnabled: true,
    maxLikesPerDay: 6,
    maxLikesPerRun: 4,
    likeFishReplies: true,
    likeGapMinMs: 1500,
    likeGapMaxMs: 4000,
    failedLikeCooldownHours: 24,
    failCooldownMinutes: 60,
    includeHotSample: true,
    namePrefixes: [],
    nameSuffixes: ['肥鱼', 'fish', '鱼'],
    nameContains: ['肥鱼'],
    extraFishMids: [],
    exemptNames: [],
    exemptMids: [],
  },
  peakOffload: { enabled: false, startHour: 8, endHour: 24 },
});

const VALID_ACTION_TYPES = new Set([
  'comment', 'reply', 'ta', 'dynamic', 'like', 'favorite', 'share_dynamic',
]);

const FORBIDDEN_MERGE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function deepMerge(base, patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return base;
  const out = { ...base };
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined || FORBIDDEN_MERGE_KEYS.has(k)) continue;
    if (v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object' && !Array.isArray(base[k])) {
      out[k] = deepMerge(base[k], v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

// 未分区的旧行只有作者未知或与请求账号相同时才参与去重。
const accountScope = `(account = ? OR (account = 'yuyu' AND ? LIKE 'yuyu:%'
  AND COALESCE(NULLIF(CAST(json_extract(payload_json, '$.selfMid') AS TEXT), ''), ?) = ?))`;
function accountParams(account) {
  const mid = account.slice('yuyu:'.length);
  return [account, account, mid, mid];
}

export class BiliActionLedger {
  constructor(dbFile, { now = Date.now } = {}) {
    this.file = dbFile;
    this.now = now;
    mkdirSync(path.dirname(dbFile), { recursive: true });
    this.db = new DatabaseSync(dbFile);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS bili_actions (
        id TEXT PRIMARY KEY,
        account TEXT NOT NULL,
        action_type TEXT NOT NULL,
        target_id TEXT NOT NULL,
        intent_id TEXT NOT NULL,
        status TEXT NOT NULL,
        receipt_id TEXT,
        payload_json TEXT,
        error TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        resolved_at INTEGER,
        UNIQUE(account, action_type, target_id, intent_id)
      );
      CREATE INDEX IF NOT EXISTS idx_bili_actions_status ON bili_actions(status, updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_bili_actions_target ON bili_actions(account, action_type, target_id);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_bili_actions_intent ON bili_actions(account, action_type, intent_id);
      CREATE INDEX IF NOT EXISTS idx_bili_actions_receipt ON bili_actions(account, action_type, receipt_id);
    `);
    // 启动自愈：进程崩溃/强杀遗留的 executing 记录转入 unknown，避免目标永久死锁且迫使核查后才可再发
    const recoveredAt = this.now();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare(
        "UPDATE bili_actions SET status='unknown', error=COALESCE(error, '进程重启时仍处于执行中，请向平台核查'), updated_at=? WHERE status='executing'",
      ).run(recoveredAt);
      this.db.exec('COMMIT');
    } catch (error) {
      try { this.db.exec('ROLLBACK'); } catch {}
      throw error;
    }
  }

  /**
   * 站内写动作前置落账（严格防重发）：
   * - 若同一 (account, actionType, targetId, intentId) 已存在 confirmed / executing / pending / unknown，立即拒绝重复提交；
   * - 仅在首次创建或上次明确为 pre-flight failed 时才允许新建/续用。
   */
  beginAction({ account = 'yuyu', actionType, targetId, intentId, payload = null }) {
    const cleanAccount = /^yuyu:\d+$/u.test(account) || account === 'owner' ? account : 'yuyu';
    if (!VALID_ACTION_TYPES.has(actionType)) throw new Error(`不支持的 B 站动作类型：${actionType}`);
    const cleanTarget = String(targetId ?? '').trim();
    const cleanIntent = String(intentId ?? '').trim();
    if (!cleanTarget || !cleanIntent) throw new Error('站内写动作必须提供 targetId 与 intentId');

    const at = this.now();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      // 按 (account, action_type, intent_id) 查重，即使鱼群聚拢切换了楼层 target_id 也不会绕过幂等保护
      const existing = this.db.prepare(
        `SELECT * FROM bili_actions WHERE ${accountScope} AND action_type=? AND intent_id=?
         ORDER BY status IN ('confirmed','executing','pending','unknown') DESC, account DESC LIMIT 1`,
      ).get(...accountParams(cleanAccount), actionType, cleanIntent);
      if (existing) {
        if (['confirmed', 'executing', 'pending', 'unknown'].includes(existing.status)) {
          this.db.exec('COMMIT');
          return {
            allowed: false,
            reason: existing.status === 'unknown' ? 'unknown-pending-verification' : `already-${existing.status}`,
            action: this.#rowToObj(existing),
          };
        }
        // failed / cancelled 允许显式重试并更新为 executing
        this.db.prepare(
          'UPDATE bili_actions SET status=?, account=?, created_at=?, target_id=?, payload_json=?, error=NULL, updated_at=?, resolved_at=NULL WHERE id=?',
        ).run('executing', cleanAccount, at, cleanTarget, payload ? JSON.stringify(payload) : existing.payload_json, at, existing.id);
        const updated = this.db.prepare('SELECT * FROM bili_actions WHERE id=?').get(existing.id);
        this.db.exec('COMMIT');
        return { allowed: true, action: this.#rowToObj(updated) };
      }

      // 同时检查是否存在同目标的未决 unknown 动作（防止换 intentId 盲目重发同一评论/动态）
      const pendingSameTarget = this.db.prepare(
        `SELECT * FROM bili_actions WHERE ${accountScope} AND action_type=? AND target_id=? AND status IN ('executing','unknown') ORDER BY updated_at DESC LIMIT 1`,
      ).get(...accountParams(cleanAccount), actionType, cleanTarget);
      if (pendingSameTarget) {
        this.db.exec('COMMIT');
        return {
          allowed: false,
          reason: pendingSameTarget.status === 'unknown' ? 'target-has-unknown-action' : 'target-in-flight',
          action: this.#rowToObj(pendingSameTarget),
        };
      }

      const id = `act_${randomUUID()}`;
      this.db.prepare(`
        INSERT INTO bili_actions(id, account, action_type, target_id, intent_id, status, receipt_id, payload_json, error, created_at, updated_at, resolved_at)
        VALUES(?, ?, ?, ?, ?, 'executing', NULL, ?, NULL, ?, ?, NULL)
      `).run(id, cleanAccount, actionType, cleanTarget, cleanIntent, payload ? JSON.stringify(payload) : null, at, at);
      const inserted = this.db.prepare('SELECT * FROM bili_actions WHERE id=?').get(id);
      this.db.exec('COMMIT');
      return { allowed: true, action: this.#rowToObj(inserted) };
    } catch (error) {
      try { this.db.exec('ROLLBACK'); } catch {}
      throw error;
    }
  }

  updateExecutingPayload(id, payload) {
    this.db.prepare("UPDATE bili_actions SET payload_json=? WHERE id=? AND status='executing'").run(JSON.stringify(payload), id);
  }

  markConfirmed(id, receiptId = '', at = this.now()) {
    this.db.prepare(
      'UPDATE bili_actions SET status=?, receipt_id=?, error=NULL, updated_at=?, resolved_at=? WHERE id=?',
    ).run('confirmed', receiptId ? String(receiptId) : null, at, at, id);
    return this.get(id);
  }

  markUnknown(id, error = '') {
    const at = this.now();
    this.db.prepare(
      'UPDATE bili_actions SET status=?, error=?, updated_at=? WHERE id=?',
    ).run('unknown', String(error ?? '网络超时或回执未明').slice(0, 400), at, id);
    return this.get(id);
  }

  markFailed(id, error = '') {
    const at = this.now();
    this.db.prepare(
      'UPDATE bili_actions SET status=?, error=?, updated_at=?, resolved_at=? WHERE id=?',
    ).run('failed', String(error ?? '平台明确拒绝').slice(0, 400), at, at, id);
    return this.get(id);
  }

  resolveUnknown(id, { status = 'cancelled', receiptId = '', note = '', legacySelfMid = '', pubTs = null } = {}) {
    if (!['confirmed', 'failed', 'cancelled'].includes(status)) {
      throw new Error(`无效的核销状态：${status}`);
    }
    const at = this.now();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const existing = this.db.prepare('SELECT * FROM bili_actions WHERE id=?').get(id);
      if (!existing) throw Object.assign(new Error(`未找到动作记录：${id}`), { status: 404 });
      const replay = existing.status === 'confirmed' && status === 'confirmed'
        && existing.action_type === 'dynamic' && receiptId && receiptId === existing.receipt_id;
      if (!replay && existing.status !== 'unknown') {
        throw Object.assign(new Error(`仅允许核销 unknown 状态的未决动作（当前为 ${existing.status}）`), { status: 409 });
      }
      if (status === 'confirmed' && existing.action_type === 'dynamic') {
        const p = JSON.parse(existing.payload_json || '{}');
        if (!p.selfMid && /^[1-9]\d*$/u.test(legacySelfMid)) {
          const account = 'yuyu:' + legacySelfMid;
          if (existing.account !== 'yuyu' && existing.account !== account) {
            throw Object.assign(new Error('作者 UID 与动作账号不一致'), { status: 409 });
          }
          p.selfMid = legacySelfMid;
          this.db.prepare(`UPDATE bili_actions SET account=? WHERE id=? AND account='yuyu'
            AND NOT EXISTS (SELECT 1 FROM bili_actions WHERE account=? AND action_type=? AND intent_id=?)`)
            .run(account, id, account, existing.action_type, existing.intent_id);
        }
        if (Number.isFinite(pubTs) && pubTs > 0) p.pubTs = pubTs;
        this.db.prepare('UPDATE bili_actions SET payload_json=? WHERE id=?').run(JSON.stringify(p), id);
      }
      if (replay) {
        const result = this.get(id);
        this.db.exec('COMMIT');
        return result;
      }
      const res = this.db.prepare(
        "UPDATE bili_actions SET status=?, receipt_id=COALESCE(?, receipt_id), error=?, updated_at=?, resolved_at=? WHERE id=? AND status='unknown'",
      ).run(status, receiptId ? String(receiptId) : null, note ? String(note).slice(0, 400) : existing.error, at, at, id);
      if (!res.changes) {
        throw Object.assign(new Error('动作状态已变更，核销失败'), { status: 409 });
      }
      const updated = this.db.prepare('SELECT * FROM bili_actions WHERE id=?').get(id);
      this.db.exec('COMMIT');
      return this.#rowToObj(updated);
    } catch (error) {
      try { this.db.exec('ROLLBACK'); } catch {}
      throw error;
    }
  }

  hasConfirmedReceipt(account, actionType, receiptId) {
    if (!receiptId) return false;
    return Boolean(this.db.prepare(
      `SELECT 1 FROM bili_actions WHERE ${accountScope} AND action_type=? AND receipt_id=? AND status='confirmed' LIMIT 1`,
    ).get(...accountParams(account), actionType, String(receiptId)));
  }

  get(id) {
    const row = this.db.prepare('SELECT * FROM bili_actions WHERE id=?').get(id);
    return row ? this.#rowToObj(row) : null;
  }

  list({ status = null, limit = 50 } = {}) {
    const cap = Math.max(1, Math.min(200, Math.trunc(Number(limit) || 50)));
    const rows = status
      ? this.db.prepare('SELECT * FROM bili_actions WHERE status=? ORDER BY updated_at DESC LIMIT ?').all(status, cap)
      : this.db.prepare('SELECT * FROM bili_actions ORDER BY updated_at DESC LIMIT ?').all(cap);
    return rows.map(r => this.#rowToObj(r));
  }

  counts() {
    const rows = this.db.prepare('SELECT status, COUNT(*) AS n FROM bili_actions GROUP BY status').all();
    const map = { pending: 0, executing: 0, confirmed: 0, unknown: 0, failed: 0, cancelled: 0 };
    for (const r of rows) if (Object.hasOwn(map, r.status)) map[r.status] = r.n;
    return map;
  }

  close() {
    try { this.db.close(); } catch {}
  }

  #rowToObj(row) {
    let payload = null;
    if (row.payload_json) {
      try { payload = JSON.parse(row.payload_json); } catch {}
    }
    return {
      id: row.id,
      account: row.account,
      actionType: row.action_type,
      targetId: row.target_id,
      intentId: row.intent_id,
      status: row.status,
      receiptId: row.receipt_id ?? null,
      payload,
      error: row.error ?? null,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      resolvedAt: row.resolved_at ?? null,
    };
  }
}

export function createBiliStorage({ dataDir, now = Date.now } = {}) {
  if (!dataDir) throw new Error('需要指定 B 站扩展数据目录');
  const root = path.resolve(dataDir);
  const stateDir = path.join(root, 'state');
  const credDir = path.join(root, 'credentials');
  const memoryDir = path.join(root, 'memory');
  mkdirSync(stateDir, { recursive: true });
  mkdirSync(credDir, { recursive: true });
  mkdirSync(memoryDir, { recursive: true });

  const settingsFile = path.join(root, 'bili.config.json');
  const yuyuCredFile = path.join(credDir, 'yuyu-credentials.json');
  const ownerCredFile = path.join(credDir, 'owner-credentials.json');
  const actionsDbFile = path.join(root, 'actions.sqlite');
  const actions = new BiliActionLedger(actionsDbFile, { now });

  function readJson(file, fallback = null) {
    if (!existsSync(file)) return fallback;
    try {
      return JSON.parse(readFileSync(file, 'utf8'));
    } catch {
      return fallback;
    }
  }

  function writeJson(file, value) {
    writeFileDurableAtomicSync(file, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  }

  function readStoredSettings() { return readJson(settingsFile, {}) ?? {}; }

  function readSettings() {
    return deepMerge(DEFAULT_BILI_SETTINGS, readStoredSettings());
  }

  function saveSettings(patch) {
    const next = deepMerge(readSettings(), patch);
    writeJson(settingsFile, next);
    return next;
  }

  function stateFile(name) {
    return path.join(stateDir, name);
  }

  function readState(name, fallback = null) {
    return readJson(stateFile(name), fallback);
  }

  function writeState(name, value) {
    writeJson(stateFile(name), value);
  }

  function appendJsonl(name, record) {
    const file = stateFile(name);
    mkdirSync(path.dirname(file), { recursive: true });
    appendFileSync(file, `${JSON.stringify(record)}\n`, { encoding: 'utf8', mode: 0o600 });
  }

  return {
    root,
    stateDir,
    credDir,
    memoryDir,
    settingsFile,
    yuyuCredFile,
    ownerCredFile,
    actionsDbFile,
    actions,
    interestsExportPath: path.join(memoryDir, 'yuyu-wechat-interests.md'),
    alignmentsExportPath: path.join(memoryDir, 'yuyu-wechat-align.md'),
    feedCachePath: path.join(root, 'bili-feed-cache.json'),
    readJson,
    writeJson,
    readSettings,
    readStoredSettings,
    saveSettings,
    stateFile,
    readState,
    writeState,
    appendJsonl,
    close() {
      actions.close();
    },
  };
}

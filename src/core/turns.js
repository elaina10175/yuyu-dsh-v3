import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { sanitizeReplyText } from '../text/reply-text.js';
import { stripMetaLines } from '../text/meta-reply.js';
import { isSilentReply } from '../text/silence.js';
import { CoreRequestError, matchesCore, publicSnapshot } from './protocol.js';

const ownership = identity => [identity.channel, identity.accountId, identity.epoch, identity.conversationId, identity.principalId];
const scopeKey = identity => JSON.stringify(ownership(identity));
const fingerprint = event => createHash('sha256').update(JSON.stringify([event.type, event.payload.text])).digest('hex');
const expressionSet = new Set(['neutral', 'happy', 'sad', 'surprised']);
const notFound = () => new CoreRequestError(404, 'core.not-found', '找不到此回合或输出', '请核对当前连接和回合编号');
const conflict = () => new CoreRequestError(409, 'core.conflict', '该编号已有不同的事件或回执', '请使用原始内容重试');

const schema = `
  CREATE TABLE IF NOT EXISTS core_turns (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    turn_id TEXT UNIQUE NOT NULL,
    channel TEXT NOT NULL, account_id TEXT NOT NULL, epoch TEXT NOT NULL,
    conversation_id TEXT NOT NULL, principal_id TEXT NOT NULL,
    identity TEXT NOT NULL, event_id TEXT NOT NULL, event_hash TEXT NOT NULL, event TEXT NOT NULL,
    accepted_at INTEGER NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('accepted','running','complete','failed','cancelled','unknown','expired')),
    snapshot TEXT, UNIQUE(channel, account_id, epoch, event_id)
  );
  CREATE INDEX IF NOT EXISTS core_turns_state ON core_turns(state, seq);
  CREATE INDEX IF NOT EXISTS core_turns_scope ON core_turns(channel, account_id, epoch, conversation_id, principal_id);
  CREATE TABLE IF NOT EXISTS core_actions (
    cursor INTEGER PRIMARY KEY AUTOINCREMENT,
    turn_id TEXT UNIQUE NOT NULL REFERENCES core_turns(turn_id),
    action_id TEXT UNIQUE NOT NULL, expires_at INTEGER NOT NULL, output TEXT, source_facts TEXT
  );
  CREATE INDEX IF NOT EXISTS core_actions_expiry ON core_actions(expires_at) WHERE output IS NOT NULL;
  CREATE TABLE IF NOT EXISTS core_receipts (
    action_id TEXT NOT NULL REFERENCES core_actions(action_id), effect TEXT NOT NULL,
    status TEXT NOT NULL, reason TEXT, PRIMARY KEY(action_id, effect)
  );
  CREATE TABLE IF NOT EXISTS core_history (
    turn_id TEXT PRIMARY KEY REFERENCES core_turns(turn_id), policy_revision TEXT NOT NULL,
    expires_at INTEGER NOT NULL, input TEXT NOT NULL, reply TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS core_history_expiry ON core_history(expires_at);
`;

const historyTtlMs = 30 * 60 * 1000;
const historyChars = 1800;

export class CoreTurns {
  constructor({ file, snapshot, generate, authorize = () => false, now = Date.now, maxConcurrent = 4,
    replyTtlMs = 60_000, inputTtlMs = 120_000, checkSources = () => false }) {
    if (typeof file !== 'string' || !file || file === ':memory:') throw new TypeError('Core turns need a durable file');
    if (!Number.isInteger(maxConcurrent) || maxConcurrent < 1 || maxConcurrent > 32
      || ![replyTtlMs, inputTtlMs].every(value => Number.isSafeInteger(value) && value > 0)) {
      throw new TypeError('Invalid Core turn limits');
    }
    Object.assign(this, { snapshot, generate, authorize, now, maxConcurrent, replyTtlMs, inputTtlMs, checkSources });
    this.registrations = new Map();
    this.active = new Map();
    this.scheduled = false;
    this.closed = false;
    this.storageHealthy = true;

    // A separate SQLite file holds an OS lock for the lifetime of the single dispatcher.
    this.owner = new DatabaseSync(`${file}.writer`);
    try {
      this.owner.exec('PRAGMA busy_timeout=0; BEGIN EXCLUSIVE');
      this.db = new DatabaseSync(file);
      this.db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000;');
      const { user_version: version } = this.db.prepare('PRAGMA user_version').get();
      if (![0, 1, 2].includes(version)) throw new Error('Unsupported Core turn database version');
      this.db.exec(schema);
      if (version < 2) {
        this.db.exec('BEGIN IMMEDIATE');
        if (!this.db.prepare('PRAGMA table_info(core_actions)').all().some(column => column.name === 'source_facts')) {
          this.db.exec('ALTER TABLE core_actions ADD COLUMN source_facts TEXT');
        }
        // Old output and recent history may have borrowed text without a source reference.
        this.db.exec(`DELETE FROM core_history;
          UPDATE core_turns SET state='cancelled',event='{}' WHERE state='complete' AND
            turn_id IN (SELECT turn_id FROM core_actions WHERE output IS NOT NULL);
          UPDATE core_actions SET output=NULL WHERE output IS NOT NULL;
          PRAGMA user_version=2; COMMIT;`);
      }
      this.db.exec("UPDATE core_turns SET state='unknown',event='{}' WHERE state='running'");
      this.pruneHistory(this.now());
    } catch (error) {
      this.db?.close();
      this.owner.close();
      throw error;
    }
  }

  assertOpen() {
    if (this.closed) throw new CoreRequestError(503, 'core.stopping', '羽羽 Core 正在停止', '请在 Core 重新就绪后连接');
    if (!this.storageHealthy) {
      throw new CoreRequestError(503, 'core.storage-unavailable', 'Core 无法读写回合账本', '请检查磁盘与权限后重启 Core');
    }
  }

  wake(identity) {
    this.assertOpen();
    if (!matchesCore('identity', identity)) throw new TypeError('Invalid Core registration');
    this.registrations.set(scopeKey(identity), structuredClone(identity));
    this.schedule();
  }

  accept(event, identity) {
    this.assertOpen();
    if (!matchesCore('identity', identity) || !matchesCore('event', event)) throw new TypeError('Invalid Core event or identity');
    if (event.channel !== identity.channel || event.epoch !== identity.epoch || event.conversationId !== identity.conversationId
      || !identity.capabilities.includes(`event:${event.type}`)) {
      throw new CoreRequestError(403, 'core.forbidden', '事件与适配器登记不符', '请核对本机适配器登记');
    }
    const [channel, account, epoch, conversation, principal] = ownership(identity);
    const digest = fingerprint(event);
    const existing = this.db.prepare('SELECT * FROM core_turns WHERE channel=? AND account_id=? AND epoch=? AND event_id=?')
      .get(channel, account, epoch, event.eventId);
    if (existing) {
      if (existing.principal_id !== principal || existing.conversation_id !== conversation) throw notFound();
      if (existing.event_hash !== digest) throw conflict();
      this.wake(identity);
      return { turnId: existing.turn_id, duplicate: true };
    }
    const turnId = randomUUID();
    this.db.prepare(`INSERT INTO core_turns(turn_id,channel,account_id,epoch,conversation_id,principal_id,identity,event_id,event_hash,event,accepted_at,state)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,'accepted')`).run(turnId, channel, account, epoch, conversation, principal,
      JSON.stringify(identity), event.eventId, digest, JSON.stringify(event), this.now());
    this.wake(identity);
    return { turnId, duplicate: false };
  }

  schedule() {
    if (this.closed || this.scheduled || !this.storageHealthy) return;
    this.scheduled = true;
    queueMicrotask(() => {
      this.scheduled = false;
      if (this.closed) return;
      try {
        this.pump();
      } catch (error) {
        console.error('[yuyu] core turn pump failed:', error?.message ?? error);
        this.storageHealthy = false;
      }
    });
  }

  pump() {
    if (this.active.size >= this.maxConcurrent) return;
    const now = this.now();
    this.db.prepare("UPDATE core_turns SET state='expired',event='{}' WHERE state='accepted' AND accepted_at<=?").run(now - this.inputTtlMs);
    this.pruneHistory(now);
    const expired = this.db.prepare('SELECT turn_id FROM core_actions WHERE expires_at<=? AND output IS NOT NULL').all(now);
    for (const row of expired) this.hide(row.turn_id, 'expired');
    const rows = this.db.prepare("SELECT turn_id,identity,event FROM core_turns WHERE state='accepted' ORDER BY seq").all();
    for (const row of rows) {
      const identity = this.registrations.get(scopeKey(JSON.parse(row.identity)));
      if (!identity) continue;
      const lane = JSON.stringify([identity.channel, identity.accountId, identity.conversationId]);
      if (this.active.has(lane)) continue;
      const controller = new AbortController();
      const task = { turnId: row.turn_id, controller };
      this.active.set(lane, task);
      task.done = this.execute(row, identity, controller.signal).catch(error => {
        console.error('[yuyu] core turn execute failed:', error?.message ?? error);
        this.storageHealthy = false;
      }).finally(() => {
        this.active.delete(lane);
        this.schedule();
      });
      if (this.active.size >= this.maxConcurrent) break;
    }
  }

  isAllowed(turn, stage) {
    // Policy functions must finish synchronously. A Promise never grants access.
    return this.authorize({ ...turn, stage }) === true;
  }

  async execute(row, identity, signal) {
    const turnId = row.turn_id;
    try {
      const event = JSON.parse(row.event);
      if (!identity.capabilities.includes(`event:${event.type}`)) return this.hide(turnId);
      const snapshot = this.snapshot(identity);
      const dto = publicSnapshot(snapshot);
      const turn = { turnId, event, identity, snapshot };
      if (!this.isAllowed(turn, 'start')) return this.hide(turnId);
      this.db.prepare("UPDATE core_turns SET state='running',snapshot=? WHERE turn_id=? AND state='accepted'")
        .run(JSON.stringify(dto), turnId);
      const reply = await this.generate({ ...turn, signal });
      const sourceFacts = reply?.sourceFacts?.length ? reply.sourceFacts : null;
      if (sourceFacts && !signal.aborted && this.isAllowed(turn, 'finish') &&
          !await this.checkSources(sourceFacts, identity, signal)) return this.hide(turnId);
      if (signal.aborted) return;
      if (!this.isAllowed(turn, 'finish')) return this.hide(turnId);
      // A committed deterministic memory command may advance its own policy revision.
      const resultSnapshot = publicSnapshot({ ...dto, policyRevision: snapshot.policyRevision });
      const text = typeof reply?.text === 'string' ? stripMetaLines(sanitizeReplyText(reply.text)) : '';
      if (!text || isSilentReply(text, { allowNarration: false })) throw new Error('No presentable response');
      const expression = reply?.presentation?.expression;
      const action = {
        cursor: 0,
        turnId,
        actionId: randomUUID(),
        channel: identity.channel,
        type: 'reply.final',
        text: Array.from(text).slice(0, 4000).join(''),
        presentation: { expression: expressionSet.has(expression) ? expression : 'neutral', speak: reply?.presentation?.speak === true },
        personaRevision: dto.personaRevision,
        policyRevision: resultSnapshot.policyRevision,
        expiresAt: new Date(this.now() + this.replyTtlMs).toISOString(),
      };
      if (!matchesCore('action', action)) throw new Error('Invalid final Core reply');
      this.db.exec('BEGIN IMMEDIATE');
      try {
        this.db.prepare('INSERT INTO core_actions(turn_id,action_id,expires_at,output,source_facts) VALUES (?,?,?,?,?)')
          .run(turnId, action.actionId, Date.parse(action.expiresAt), JSON.stringify(action),
            sourceFacts ? JSON.stringify(sourceFacts) : null);
        this.db.prepare("UPDATE core_turns SET state='complete',snapshot=?,event=? WHERE turn_id=?")
          .run(JSON.stringify(resultSnapshot), reply.privateCommand === true ? '{}' : row.event, turnId);
        this.db.exec('COMMIT');
      } catch (error) {
        this.db.exec('ROLLBACK');
        throw error;
      }
    } catch {
      this.db.prepare("UPDATE core_turns SET state='failed',event='{}' WHERE turn_id=? AND state IN ('accepted','running')").run(turnId);
    }
  }

  hide(turnId, state = 'cancelled') {
    this.db.prepare("UPDATE core_turns SET state=?,event='{}' WHERE turn_id=? AND state IN ('accepted','running','complete')").run(state, turnId);
    this.db.prepare('UPDATE core_actions SET output=NULL,source_facts=NULL WHERE turn_id=?').run(turnId);
    if (state !== 'expired') this.db.prepare('DELETE FROM core_history WHERE turn_id=?').run(turnId);
    for (const task of this.active.values()) {
      if (task.turnId === turnId) task.controller.abort();
    }
  }

  invalidate(predicate) {
    this.assertOpen();
    const rows = this.db.prepare(`SELECT turn_id,identity,event,snapshot FROM core_turns
      WHERE state IN ('accepted','running','complete') OR EXISTS (SELECT 1 FROM core_history h WHERE h.turn_id=core_turns.turn_id)`).all();
    for (const row of rows) {
      const turn = { turnId: row.turn_id, identity: JSON.parse(row.identity), event: JSON.parse(row.event), snapshot: JSON.parse(row.snapshot) };
      if (predicate(turn)) this.hide(turn.turnId);
    }
  }

  cancel(turnId, identity) {
    this.assertOpen();
    const row = this.db.prepare(`SELECT turn_id FROM core_turns WHERE turn_id=? AND channel=? AND account_id=?
      AND epoch=? AND conversation_id=? AND principal_id=?`).get(turnId, ...ownership(identity));
    if (!row) throw notFound();
    this.hide(turnId);
  }

  async stream(cursor, identity, signal) {
    this.assertOpen();
    const rows = this.db.prepare(`SELECT a.*, t.event, t.snapshot FROM core_actions a JOIN core_turns t USING(turn_id)
      WHERE a.cursor>? AND t.channel=? AND t.account_id=? AND t.epoch=? AND t.conversation_id=? AND t.principal_id=?
      AND a.output IS NOT NULL AND t.state='complete' ORDER BY a.cursor LIMIT 100`).all(cursor, ...ownership(identity));
    // Return earlier local actions immediately, then read at most one snapshot per poll.
    const firstVisible = rows.find(row => row.expires_at > this.now() && this.canStream(row, identity));
    const sourceRow = firstVisible?.source_facts ? firstVisible : null;
    const sourcesCurrent = !sourceRow || await this.checkSources(JSON.parse(sourceRow.source_facts), identity, signal);
    if (signal?.aborted) return { cursor, actions: [] };
    this.assertOpen();
    const stillVisible = this.db.prepare("SELECT 1 FROM core_actions WHERE cursor=? AND output IS NOT NULL");
    const actions = [];
    for (const row of rows) {
      if (sourceRow && !stillVisible.get(row.cursor)) {
        cursor = row.cursor;
        continue;
      }
      if (row.source_facts && row !== sourceRow && row.expires_at > this.now() && this.canStream(row, identity)) break;
      cursor = row.cursor;
      if (row.expires_at <= this.now()) {
        this.hide(row.turn_id, 'expired');
        continue;
      }
      if (!this.canStream(row, identity) || (row.source_facts && !sourcesCurrent)) {
        this.hide(row.turn_id);
        continue;
      }
      actions.push({ ...JSON.parse(row.output), cursor });
    }
    return { cursor, actions };
  }

  canStream(row, identity) {
    return this.isAllowed({ turnId: row.turn_id, event: JSON.parse(row.event), identity,
      snapshot: JSON.parse(row.snapshot) }, 'stream');
  }

  receipt(value, identity) {
    this.assertOpen();
    const action = this.db.prepare(`SELECT a.turn_id,a.output,a.source_facts,a.expires_at,t.state,t.snapshot,t.event FROM core_actions a JOIN core_turns t USING(turn_id)
      WHERE a.action_id=? AND t.channel=? AND t.account_id=? AND t.epoch=? AND t.conversation_id=? AND t.principal_id=?`)
      .get(value.actionId, ...ownership(identity));
    if (!action) throw notFound();
    const reason = value.reason ?? null;
    const existing = this.db.prepare('SELECT status,reason FROM core_receipts WHERE action_id=? AND effect=?').get(value.actionId, value.effect);
    if (existing) {
      if (existing.status !== value.status || existing.reason !== reason) throw conflict();
      return;
    }
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare('INSERT INTO core_receipts VALUES (?,?,?,?)').run(value.actionId, value.effect, value.status, reason);
      if (value.effect === 'bubble' && value.status === 'completed') this.rememberRecent(action, identity);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  pruneHistory(now) {
    this.db.prepare('DELETE FROM core_history WHERE expires_at<=?').run(now);
  }

  rememberRecent(action, identity) {
    const now = this.now();
    if (action.state !== 'complete' || !action.output || action.source_facts || action.expires_at <= now) return;
    const snapshot = JSON.parse(action.snapshot);
    const event = JSON.parse(action.event);
    if (!event.payload || !this.isAllowed({ turnId: action.turn_id, event, identity, snapshot }, 'stream')) return;
    const { text } = JSON.parse(action.output);
    this.db.prepare('INSERT INTO core_history VALUES (?,?,?,?,?)').run(action.turn_id, snapshot.policyRevision,
      now + historyTtlMs, Array.from(event.payload.text).slice(0, 900).join(''), Array.from(text).slice(0, 900).join(''));
    this.db.prepare(`DELETE FROM core_history WHERE turn_id IN (
      SELECT h.turn_id FROM core_history h JOIN core_turns t USING(turn_id)
      WHERE t.channel=? AND t.account_id=? AND t.epoch=? AND t.conversation_id=? AND t.principal_id=?
      ORDER BY t.seq DESC LIMIT -1 OFFSET 4
    )`).run(...ownership(identity));
  }

  recent({ identity, turnId, policyRevision }) {
    this.assertOpen();
    const rows = this.db.prepare(`SELECT h.input,h.reply FROM core_history h JOIN core_turns t USING(turn_id)
      JOIN core_turns current ON current.turn_id=? AND current.channel=t.channel AND current.account_id=t.account_id
        AND current.epoch=t.epoch AND current.conversation_id=t.conversation_id AND current.principal_id=t.principal_id
      WHERE t.channel=? AND t.account_id=? AND t.epoch=? AND t.conversation_id=? AND t.principal_id=?
      AND t.state IN ('complete','expired') AND t.seq < current.seq
      AND h.policy_revision=? AND h.expires_at>? ORDER BY t.seq DESC LIMIT 4`)
      .all(turnId, ...ownership(identity), policyRevision, this.now());
    const history = [];
    let remaining = historyChars;
    for (const row of rows) {
      const size = Array.from(row.input).length + Array.from(row.reply).length;
      if (size > remaining) break;
      history.push({ input: row.input, reply: row.reply });
      remaining -= size;
    }
    return history.reverse();
  }

  status() {
    this.assertOpen();
    const counts = table => Object.fromEntries(this.db.prepare(`SELECT ${table === 'core_turns' ? 'state' : 'status'} AS state, count(*) AS count FROM ${table} GROUP BY 1`)
      .all().map(row => [row.state, row.count]));
    return { turns: counts('core_turns'), receipts: counts('core_receipts') };
  }

  whenIdle() {
    return Promise.all([...this.active.values()].map(task=>task.done));
  }

  close() {
    if (this.closing) return this.closing;
    this.closed = true;
    this.closing = (async () => {
      const tasks = [...this.active.values()];
      try {
        for (const task of tasks) task.controller.abort();
        await Promise.all(tasks.map(task => task.done));
        for (const task of tasks) this.hide(task.turnId);
      } finally {
        this.db.close();
        this.owner.close();
      }
    })();
    return this.closing;
  }
}

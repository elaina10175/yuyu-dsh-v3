"""单进程拥有的 SQLite spool。提交失败向上抛出，不返回成功确认。"""
import hashlib
import re
import json
import sqlite3
import time
from pathlib import Path
from contextlib import contextmanager


# SQLite needs this predicate explicitly to use the partial index, even for a single active state.
_ACTIVE_COMMANDS = "state IN ('received','executing','unknown')"
_SETTLED_STATES = "state IN ('confirmed','failed','cancelled')"
_MIB = 1024 * 1024
STORAGE_LIMIT = 256 * _MIB
_RETENTION_MS = 7 * 24 * 3600 * 1000


def failure_code(code):
    if isinstance(code, str) and re.fullmatch(r"[a-z0-9:-]{1,64}", code):
        return {"code": code}
    return {}


def storage_bytes(name):
    if not name:
        return 0
    total = 0
    for suffix in ("", "-wal", "-shm", "-journal"):
        try:
            total += Path(name + suffix).stat().st_size
        except FileNotFoundError:
            pass
    return total


def encoded(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False)


def _has_media_path(observation):
    media = observation.get("media")
    return isinstance(media, dict) and isinstance(media.get("path"), str) and bool(media["path"].strip())


def required(value, name):
    if not isinstance(value, str) or not value.strip():
        raise ValueError(name + " required")
    return value


def integer(value, name):
    if isinstance(value, bool) or not isinstance(value, int) or value < 0:
        raise ValueError(name + " must be nonnegative integer")
    return value


class Spool:
    def __init__(self, file, account_id, generation):
        self.account_id = required(account_id, "accountId")
        self.generation = required(generation, "generation")
        self.db = sqlite3.connect(file, isolation_level=None)
        self.db.row_factory = sqlite3.Row
        try:
            self.db.executescript(f"""
              PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON;
              PRAGMA busy_timeout=5000;
              CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY,value TEXT NOT NULL);
              CREATE TABLE IF NOT EXISTS cursor(stream TEXT PRIMARY KEY,value INTEGER NOT NULL);
              CREATE TABLE IF NOT EXISTS inbound(
                seq INTEGER PRIMARY KEY AUTOINCREMENT,event_id TEXT UNIQUE NOT NULL,
                payload TEXT NOT NULL,hash TEXT NOT NULL,acked INTEGER NOT NULL DEFAULT 0);
              CREATE INDEX IF NOT EXISTS idx_inbound_unacked ON inbound(seq) WHERE acked=0;
              CREATE TABLE IF NOT EXISTS inbound_retention(
                seq INTEGER PRIMARY KEY, stream TEXT NOT NULL, through_seq INTEGER NOT NULL, acked_at INTEGER);
              CREATE TABLE IF NOT EXISTS observations(source_id TEXT PRIMARY KEY,payload TEXT NOT NULL,hash TEXT NOT NULL);
              CREATE INDEX IF NOT EXISTS idx_observation_verification ON observations(
                json_extract(payload,'$.chatId'),json_extract(payload,'$.shard'),json_extract(payload,'$.localId'))
                WHERE json_extract(payload,'$.disposition') IN ('text','media','pat');
              CREATE TABLE IF NOT EXISTS revocations(
                source_id TEXT PRIMARY KEY REFERENCES observations(source_id), payload TEXT NOT NULL,
                acked INTEGER NOT NULL DEFAULT 0);
              -- The interjection query covers all observed kinds in a short time range.
              CREATE INDEX IF NOT EXISTS idx_observations_group_time
                ON observations(CAST(json_extract(payload,'$.sentAt') AS INTEGER))
                WHERE json_extract(payload,'$.chatType')='group';
              CREATE INDEX IF NOT EXISTS idx_observations_group_text_recent
                ON observations(
                  json_extract(payload,'$.accountId'),
                  json_extract(payload,'$.generation'),
                  json_extract(payload,'$.chatId'),
                  json_extract(payload,'$.sentAt') DESC
                )
                WHERE json_extract(payload,'$.chatType')='group'
                  AND json_extract(payload,'$.sourceType')='文本'
                  AND json_extract(payload,'$.disposition')='text';
              CREATE INDEX IF NOT EXISTS idx_observations_group_text_all
                ON observations(
                  json_extract(payload,'$.accountId'),
                  json_extract(payload,'$.generation'),
                  json_extract(payload,'$.chatId'),
                  json_extract(payload,'$.sentAt') DESC
                )
                WHERE json_extract(payload,'$.chatType')='group'
                  AND json_extract(payload,'$.sourceType')='文本'
                  AND json_extract(payload,'$.disposition') IN ('text','self');
              CREATE INDEX IF NOT EXISTS idx_observations_group_images_recent
                ON observations(
                  json_extract(payload,'$.accountId'),
                  json_extract(payload,'$.generation'),
                  json_extract(payload,'$.chatId'),
                  json_extract(payload,'$.sentAt') DESC
                )
                WHERE json_extract(payload,'$.chatType')='group'
                  AND json_extract(payload,'$.sourceType')='图片'
                  AND json_extract(payload,'$.disposition')='media'
                  AND json_extract(payload,'$.media.path') IS NOT NULL;
              CREATE TABLE IF NOT EXISTS commands(
                seq INTEGER PRIMARY KEY AUTOINCREMENT,command_id TEXT UNIQUE NOT NULL,
                payload TEXT NOT NULL,hash TEXT NOT NULL,lease_id TEXT NOT NULL,lease_until INTEGER NOT NULL,
                chat_id TEXT NOT NULL,state TEXT NOT NULL DEFAULT 'received',started_at INTEGER,
                receipt TEXT,receipt_acked INTEGER NOT NULL DEFAULT 0);
              CREATE INDEX IF NOT EXISTS idx_commands_active_state ON commands(state, seq) WHERE {_ACTIVE_COMMANDS};
              CREATE INDEX IF NOT EXISTS idx_commands_chat_active ON commands(chat_id, seq) WHERE {_ACTIVE_COMMANDS};
              CREATE INDEX IF NOT EXISTS idx_commands_pending_receipt ON commands(seq) WHERE receipt IS NOT NULL AND receipt_acked=0;
              CREATE TABLE IF NOT EXISTS evidence_seen(message_id TEXT PRIMARY KEY,command_id TEXT UNIQUE NOT NULL);
              CREATE TABLE IF NOT EXISTS attempt_context(command_id TEXT PRIMARY KEY,baseline TEXT NOT NULL);
              CREATE TABLE IF NOT EXISTS delivery_timing(
                command_id TEXT PRIMARY KEY,lease_id TEXT NOT NULL,outcome TEXT NOT NULL,marks TEXT NOT NULL,
                recorded_at INTEGER NOT NULL);
              CREATE TABLE IF NOT EXISTS claim_timing(
                seq INTEGER PRIMARY KEY, started_at INTEGER NOT NULL, ended_at INTEGER NOT NULL,
                outcome TEXT NOT NULL, command_id TEXT, lease_id TEXT, stages TEXT NOT NULL);
            """)
            with self.transaction():
                if "quarantined" not in {row[1] for row in self.db.execute("PRAGMA table_info(inbound)")}:
                    self.db.execute("ALTER TABLE inbound ADD COLUMN quarantined INTEGER NOT NULL DEFAULT 0")
                for key, value in (("schema", "1"), ("account", account_id), ("generation", generation)):
                    row = self.db.execute("SELECT value FROM meta WHERE key=?", (key,)).fetchone()
                    if row and row[0] != value:
                        raise ValueError("spool binding/schema mismatch")
                    self.db.execute("INSERT OR IGNORE INTO meta VALUES (?,?)", (key, value))
                # Legacy rows lack an acknowledgement time. Start a full retention
                # window now, and only map rows with corroborating shard evidence.
                if not self.db.execute("SELECT 1 FROM meta WHERE key='retention-v1'").fetchone():
                    self.db.execute("""
                        INSERT OR IGNORE INTO inbound_retention(seq,stream,through_seq,acked_at)
                        SELECT i.seq,c.stream,json_extract(o.payload,'$.localId'),
                               CASE WHEN i.acked=1 THEN ? END
                        FROM inbound i JOIN observations o ON o.source_id=i.event_id
                        JOIN cursor c ON c.stream='wxdb-local-id:' || json_array(
                            json_extract(o.payload,'$.chatId'),json_extract(o.payload,'$.shard'))
                        WHERE json_type(o.payload,'$.localId')='integer'
                          AND json_extract(o.payload,'$.localId') BETWEEN 1 AND c.value
                          AND json_extract(i.payload,'$.chatId')=json_extract(o.payload,'$.chatId')
                          AND json_extract(i.payload,'$.sourceCursor')=json_extract(o.payload,'$.sourceCursor')
                    """, (int(time.time() * 1000),))
                    self.db.execute("INSERT INTO meta VALUES ('retention-v1','true')")
                # 已写 executing 但没有持久结果，进程重启后只允许核对，不再调用发送器。
                for row in self.db.execute(f"SELECT command_id,lease_id FROM commands WHERE state='executing' AND {_ACTIVE_COMMANDS}").fetchall():
                    receipt = encoded(dict(commandId=row[0], leaseId=row[1], status="unknown", evidence=None))
                    self.db.execute("UPDATE commands SET state='unknown',receipt=?,receipt_acked=0 WHERE command_id=?", (receipt, row[0]))
            self.compact_settled_commands()
        except BaseException:
            self.db.close()
            raise

    @contextmanager
    def transaction(self):
        self.db.execute("BEGIN IMMEDIATE")
        try:
            yield
            self.db.execute("COMMIT")
        except BaseException:
            if self.db.in_transaction:
                self.db.execute("ROLLBACK")
            raise

    def _binding(self, value):
        if type(value.get("version")) is not int or value.get("version") != 1 or value.get("accountId") != self.account_id or value.get("generation") != self.generation:
            raise ValueError("protocol/account/generation mismatch")

    def cursor(self, stream):
        row = self.db.execute("SELECT value FROM cursor WHERE stream=?", (stream,)).fetchone()
        return row[0] if row else None

    def initialize_cursor(self, stream, value):
        required(stream, "stream"); integer(value, "cursor")
        with self.transaction():
            self.db.execute("INSERT OR IGNORE INTO cursor VALUES (?,?)", (stream, value))
        return self.cursor(stream)

    def record_observation(self, observation):
        self._binding(observation)
        source_id = required(observation.get("sourceId"), "sourceId")
        payload = encoded(observation)
        digest = hashlib.sha256(payload.encode()).hexdigest()
        row = self.db.execute("SELECT payload, hash FROM observations WHERE source_id=?", (source_id,)).fetchone()
        if row:
            if row[1] == digest:
                return
            existing = json.loads(row[0])
            existing_core = {key: value for key, value in existing.items() if key != "media"}
            incoming_core = {key: value for key, value in observation.items() if key != "media"}
            if encoded(existing_core) != encoded(incoming_core):
                raise ValueError("source observation identity conflict")
            if not _has_media_path(existing) and _has_media_path(observation):
                self.db.execute("UPDATE observations SET payload=?, hash=? WHERE source_id=?", (payload, digest, source_id))
            return
        self.db.execute("INSERT INTO observations VALUES (?,?,?)", (source_id, payload, digest))

    def source_observation(self, source_id):
        row = self.db.execute("SELECT payload FROM observations WHERE source_id=?", (source_id,)).fetchone()
        return json.loads(row[0]) if row else None

    def has_collected_source(self, source_id):
        """Return whether this local spool ever collected or observed this wxdb source."""
        if not isinstance(source_id, str) or not source_id.startswith("wxdb:"):
            return False
        return bool(
            self.db.execute(
                "SELECT 1 FROM inbound WHERE event_id=? UNION ALL "
                "SELECT 1 FROM observations WHERE source_id=? LIMIT 1",
                (source_id, source_id),
            ).fetchone()
        )

    def observed_ids(self, chat, shard, limit, before=None):
        # Keyset pagination, including observation-only group context and pre-upgrade rows.
        bound = "" if before is None else "AND json_extract(payload,'$.localId')<?"
        params = (chat, shard, limit) if before is None else (chat, shard, before, limit)
        return [row[0] for row in self.db.execute(f"""
            SELECT json_extract(payload,'$.localId') FROM observations
            WHERE json_extract(payload,'$.chatId')=? AND json_extract(payload,'$.shard')=?
              AND json_extract(payload,'$.disposition') IN ('text','media','pat')
              {bound} ORDER BY json_extract(payload,'$.localId') DESC LIMIT ?""", params)]

    def revoke_observation(self, source_id):
        with self.transaction():
            self._revoke_observation(source_id)

    def _revoke_observation(self, source_id):
        original = self.source_observation(source_id)
        if not original or original.get("disposition") not in ("text", "media", "pat"):
            return
        self._binding(original)
        notice = {k: original[k] for k in ("version", "accountId", "generation", "chatId", "chatType",
                                           "shard", "localId", "sentAt")}
        notice.update(kind="revoked", sourceEventId=source_id, eventId="revoke:" + source_id)
        self.db.execute("INSERT OR IGNORE INTO revocations(source_id,payload) VALUES (?,?)",
                        (source_id, encoded(notice)))
        # Exclude the original from local recall and future scans, even while the host is offline.
        original.update(disposition="revoked", text="")
        original.pop("media", None)
        payload = encoded(original)
        self.db.execute("UPDATE observations SET payload=?,hash=? WHERE source_id=?",
                        (payload, hashlib.sha256(payload.encode()).hexdigest(), source_id))

    def pending_revocations(self):
        return [json.loads(row[0]) for row in self.db.execute(
            "SELECT payload FROM revocations WHERE acked=0 ORDER BY rowid LIMIT 100")]

    def acknowledge_revocation(self, notice):
        self.db.execute("UPDATE revocations SET acked=1 WHERE source_id=? AND payload=?",
                        (notice["sourceEventId"], encoded(notice)))

    def ingest(self, stream, expected_cursor, next_cursor, events, observations=()):
        """事件与读取水位一笔事务；水位必须由可信 reader 提供，不能来自模型。"""
        integer(expected_cursor, "expected_cursor"); integer(next_cursor, "next_cursor")
        if next_cursor < expected_cursor:
            raise ValueError("cursor cannot regress")
        with self.transaction():
            if self.cursor(stream) != expected_cursor:
                raise ValueError("cursor conflict")
            for observation in observations:
                if observation.get("disposition") == "recall-notice":
                    self._binding(observation)
                    self._revoke_observation(observation["sourceId"])
                else:
                    self.record_observation(observation)
            for event in events:
                self._binding(event)
                for key in ("eventId", "chatId", "senderId", "sourceCursor"):
                    required(event.get(key), key)
                # kind=text 的回合必须是文本；image/sticker 必须带 media 元数据；pat 必须带合法 patKind。
                if event.get("chatType") not in ("private", "group") or event.get("kind") not in ("text", "image", "sticker", "pat") or not isinstance(event.get("text"), str):
                    raise ValueError("invalid event")
                if event.get("kind") in ("image", "sticker") and not isinstance(event.get("media"), dict):
                    raise ValueError("invalid media event")
                if event.get("kind") == "pat" and event.get("patKind") not in ("call", "play"):
                    raise ValueError("invalid pat event")
                integer(event.get("sentAt"), "sentAt")
                payload = encoded(event); digest = hashlib.sha256(payload.encode()).hexdigest()
                row = self.db.execute("SELECT hash FROM inbound WHERE event_id=?", (event["eventId"],)).fetchone()
                if row and row[0] != digest:
                    raise ValueError("event identity conflict")
                if not row:
                    inserted = self.db.execute("INSERT INTO inbound(event_id,payload,hash) VALUES (?,?,?)",
                                               (event["eventId"], payload, digest))
                    self.db.execute("INSERT INTO inbound_retention VALUES (?,?,?,NULL)",
                                    (inserted.lastrowid, stream, next_cursor))
            self.db.execute("UPDATE cursor SET value=? WHERE stream=?", (next_cursor, stream))

    def quarantine_oversized(self, event_id, at_ms):
        with self.transaction():
            self.db.execute("UPDATE inbound SET quarantined=1 WHERE event_id=? AND acked=0", (event_id,))

    def pending_events(self, limit=100, *, exclude=()):
        if not 1 <= limit <= 100:
            raise ValueError("batch limit")
        if exclude:
            return [json.loads(r[0]) for r in self.db.execute("""
                SELECT payload FROM inbound WHERE acked=0
                AND event_id NOT IN (SELECT value FROM json_each(?)) ORDER BY seq LIMIT ?
            """, (encoded(list(exclude)), limit))]
        return [json.loads(r[0]) for r in self.db.execute("SELECT payload FROM inbound WHERE acked=0 ORDER BY seq LIMIT ?", (limit,))]

    def acknowledge_events(self, receipts):
        with self.transaction():
            for receipt in receipts:
                if receipt.get("durable") is not True:
                    raise ValueError("host did not confirm durable commit")
                if self.db.execute("UPDATE inbound SET acked=1,quarantined=0 WHERE event_id=?", (receipt["eventId"],)).rowcount != 1:
                    raise ValueError("unknown event receipt")
                self.db.execute("""UPDATE inbound_retention SET acked_at=COALESCE(acked_at,?)
                    WHERE seq=(SELECT seq FROM inbound WHERE event_id=?)""",
                                (int(time.time() * 1000), receipt["eventId"]))

    def accept_command(self, command, now):
        self._binding(command); integer(now, "now")
        for key in ("commandId", "chatId", "leaseId"):
            required(command.get(key), key)
        if command.get("chatType") not in ("private", "group") or command.get("kind") != "text" or not isinstance(command.get("text"), str) or not command["text"].strip():
            raise ValueError("invalid text command")
        if command.get("focusPolicy") not in ("background-only", "foreground-allowed"):
            raise ValueError("invalid focus policy")
        for key in ("leaseUntil", "expiresAt"):
            integer(command.get(key), key)
        stable = {k:v for k,v in command.items() if k not in ("leaseId", "leaseUntil")}
        payload = encoded(command); digest = hashlib.sha256(encoded(stable).encode()).hexdigest()
        with self.transaction():
            row = self.db.execute("SELECT * FROM commands WHERE command_id=?", (command["commandId"],)).fetchone()
            if row:
                if row["hash"] != digest:
                    raise ValueError("command identity conflict")
                if row["lease_id"] != command["leaseId"]:
                    if row["state"] != "received":
                        raise ValueError("cannot replace executed or settled lease")
                    if min(command["leaseUntil"], command["expiresAt"]) <= now:
                        raise ValueError("replacement lease already expired")
                    self.db.execute("UPDATE commands SET payload=?,lease_id=?,lease_until=? WHERE command_id=?", (payload, command["leaseId"], command["leaseUntil"], command["commandId"]))
                return row["state"]
            if min(command["leaseUntil"], command["expiresAt"]) <= now:
                raise ValueError("expired command")
            self.db.execute("INSERT INTO commands(command_id,payload,hash,lease_id,lease_until,chat_id) VALUES (?,?,?,?,?,?)", (command["commandId"], payload, digest, command["leaseId"], command["leaseUntil"], command["chatId"]))
            return "received"

    def begin(self, command_id, authorization, now, attempt=None):
        """authorization 必须来自宿主已持久标记 executing 的响应。先提交，再调用 UIA。"""
        integer(now, "now")
        with self.transaction():
            row = self.db.execute("SELECT * FROM commands WHERE command_id=?", (command_id,)).fetchone()
            if not row:
                raise ValueError("unknown command")
            if authorization != dict(commandId=command_id, leaseId=row["lease_id"], executing=True):
                raise ValueError("missing host execution authorization")
            if row["state"] != "received":
                raise ValueError("not executable")
            command = json.loads(row["payload"])
            if min(row["lease_until"], command["expiresAt"]) <= now:
                raise ValueError("not executable")
            # 确定从未执行且已过业务期限的旧命令不永久阻塞后续命令。
            self.db.execute(f"UPDATE commands SET state='expired' WHERE state='received' AND {_ACTIVE_COMMANDS} AND command_id<>? AND json_extract(payload,'$.expiresAt')<=?", (command_id, now))
            if self.db.execute(f"SELECT 1 FROM commands WHERE state='executing' AND {_ACTIVE_COMMANDS}").fetchone():
                raise ValueError("account action already executing")
            if self.db.execute(f"SELECT 1 FROM commands WHERE chat_id=? AND seq<? AND {_ACTIVE_COMMANDS}", (row["chat_id"], row["seq"])).fetchone():
                raise ValueError("chat blocked by earlier command")
            self.db.execute("UPDATE commands SET state='executing',started_at=? WHERE command_id=?", (now, command_id))
            if attempt is not None:
                self.db.execute("INSERT INTO attempt_context VALUES (?,?)", (command_id, encoded(attempt)))
            return command

    def attempt(self, command_id):
        row = self.db.execute("SELECT baseline FROM attempt_context WHERE command_id=?", (command_id,)).fetchone()
        return json.loads(row[0]) if row else None

    def unknown_commands(self):
        return [json.loads(row[0]) for row in self.db.execute(
            f"SELECT payload FROM commands WHERE state='unknown' AND {_ACTIVE_COMMANDS} ORDER BY seq")]

    def stale_executing(self, now):
        """租约已过的 executing：发送可能已经发生，只能核对证据，绝不能重发。"""
        return [json.loads(row[0]) for row in self.db.execute(
            f"SELECT payload FROM commands WHERE state='executing' AND {_ACTIVE_COMMANDS} AND lease_until<=? ORDER BY seq", (now,))]

    def expire_stale_unknown(self, now, grace_ms=0):
        """把核对不出证据、又已过业务期限的 unknown 命令判 expired。

        为什么必须有这一步：`unknown` 会永久挡住同会话后续命令（见 begin() 里的
        「chat blocked by earlier command」）。一个误判成 unknown 的命令能把整个会话
        卡死到重启，表现为「她就是不理人」。host 侧在 expiresAt 就把命令判过期并解锁，
        transport 不能多等 5 分钟——否则这 5 分钟里所有新消息都发不出去。
        reconcile 会先尝试核对证据，只有确实核对不出才走到这里。
        """
        def stale_ids():
            rows = self.db.execute(
                f"SELECT command_id,payload FROM commands WHERE state='unknown' AND {_ACTIVE_COMMANDS}")
            return [row[0] for row in rows if int(json.loads(row[1]).get("expiresAt") or 0) + grace_ms <= now]

        if not stale_ids():
            return []
        with self.transaction():
            expired = stale_ids()
            for command_id in expired:
                self.db.execute("UPDATE commands SET state='expired',receipt=NULL,receipt_acked=1 WHERE command_id=?",
                                (command_id,))
        return expired

    def release_deferred(self, command_id, lease_id):
        """释放一条从未执行、且已交还宿主延后重排（defer）的 received 命令。

        只允许在 state='received' 且 lease_id 精确匹配时删除；一旦进入 executing/unknown
        或终态绝不触碰，确保零重复发送与不留幽灵阻塞行。
        """
        with self.transaction():
            cur = self.db.execute(
                "DELETE FROM commands WHERE command_id=? AND lease_id=? AND state='received'",
                (command_id, lease_id),
            )
            return cur.rowcount == 1

    def abort(self, command_id, state='failed', evidence=None, code=None):
        """结束一条还没进入 UI、但 host 已经标记 executing 的命令。

        begin() 可能因为同会话旧命令而拒绝执行；此时 transport 里这条命令仍是
        received，host 却已经进入 executing。必须同时收尾两边，否则 host 会一直
        等到租约过期（表现为回复卡住），transport 也会继续阻塞同会话。
        """
        if state not in ('failed', 'unsupported', 'expired'):
            raise ValueError('invalid abort state')
        with self.transaction():
            row = self.db.execute("SELECT * FROM commands WHERE command_id=?", (command_id,)).fetchone()
            if not row:
                raise ValueError("unknown command")
            if row["state"] == "executing":
                raise ValueError("started command requires reconciliation")
            if row["state"] != "received":
                return row["state"]
            receipt = encoded(dict(commandId=command_id, leaseId=row["lease_id"], status=state,
                                   evidence=evidence, **failure_code(code))) if state != "expired" else None
            self.db.execute("UPDATE commands SET state=?,receipt=?,receipt_acked=? WHERE command_id=?",
                            (state, receipt, 0 if receipt else 1, command_id))
        return state

    def complete(self, command_id, status, evidence=None, code=None):
        if status not in ("confirmed", "failed", "unknown", "unsupported"):
            raise ValueError("invalid result status")
        with self.transaction():
            row = self.db.execute("SELECT * FROM commands WHERE command_id=?", (command_id,)).fetchone()
            if not row:
                raise ValueError("unknown command")
            receipt = dict(commandId=command_id, leaseId=row["lease_id"], status=status, evidence=evidence)
            if status in ("failed", "unsupported"):
                receipt.update(failure_code(code))
            result = encoded(receipt)
            if row["receipt"] == result:
                return receipt
            # expired 不该是死胡同：dev.41 的过期放行会让「其实已经发出去」的命令被判 expired，
            # 之后核对出真实证据时必须能改回 confirmed，否则审计记录永远说「没发」。
            # 只放开 expired → confirmed 一个方向；expired 绝不能改回可重发状态。
            expired_but_confirmed = row["state"] == "expired" and status == "confirmed"
            if not expired_but_confirmed:
                if row["state"] not in ("executing", "unknown") or (
                        row["state"] == "unknown" and status not in ("unknown", "confirmed")):
                    raise ValueError("result state conflict")
            if status == "confirmed":
                command = json.loads(row["payload"])
                if not isinstance(evidence, dict) or evidence.get("kind") != "observed-self-message":
                    raise ValueError("missing self message evidence")
                for key in ("accountId", "generation", "chatId", "chatType", "text"):
                    if evidence.get(key) != command[key]:
                        raise ValueError("evidence target/content mismatch")
                required(evidence.get("messageId"), "messageId")
                integer(evidence.get("observedAt"), "observedAt")
                if evidence["observedAt"] < row["started_at"]:
                    raise ValueError("evidence precedes execution")
                self.db.execute("INSERT INTO evidence_seen VALUES (?,?)", (evidence["messageId"], command_id))
            self.db.execute("UPDATE commands SET state=?,receipt=?,receipt_acked=0 WHERE command_id=?", (status, result, command_id))
            return receipt

    def pending_receipts(self):
        return [json.loads(r[0]) for r in self.db.execute("SELECT receipt FROM commands WHERE receipt IS NOT NULL AND receipt_acked=0 ORDER BY seq")]

    def record_delivery_timing(self, command, outcome, marks, now):
        # Optional local diagnostics. Keep a small rolling window without growing the delivery log.
        with self.transaction():
            self.db.execute("""INSERT INTO delivery_timing VALUES (?,?,?,?,?)
                ON CONFLICT(command_id) DO UPDATE SET lease_id=excluded.lease_id,outcome=excluded.outcome,
                    marks=excluded.marks,recorded_at=excluded.recorded_at""",
                            (command['commandId'], command['leaseId'], outcome, encoded(marks), now))
            self.db.execute("""DELETE FROM delivery_timing WHERE rowid IN
                (SELECT rowid FROM delivery_timing ORDER BY recorded_at DESC,rowid DESC LIMIT -1 OFFSET 256)""")

    def record_claim_timing(self, started_at, ended_at, outcome, command, stages):
        with self.transaction():
            self.db.execute("""INSERT INTO claim_timing(started_at,ended_at,outcome,command_id,lease_id,stages)
                VALUES (?,?,?,?,?,?)""", (started_at, ended_at, outcome, command.get('commandId'), command.get('leaseId'), encoded(stages)))
            self.db.execute("DELETE FROM claim_timing WHERE seq <= (SELECT max(seq)-256 FROM claim_timing)")

    def acknowledge_receipt(self, receipt):
        command_id = receipt["commandId"]
        with self.transaction():
            if self.db.execute(f"""UPDATE commands SET receipt_acked=1,
                payload=CASE WHEN {_SETTLED_STATES} THEN '{{}}' ELSE payload END
                WHERE command_id=? AND receipt=?""", (command_id, encoded(receipt))).rowcount != 1:
                raise ValueError("receipt conflict")
            self.db.execute(f"""DELETE FROM attempt_context WHERE command_id IN (
                SELECT command_id FROM commands WHERE command_id=? AND {_SETTLED_STATES})""", (command_id,))

    def compact_settled_commands(self, vacuum_threshold_mb=16):
        """Trim legacy commands and reclaim file space between spool transactions."""
        with self.transaction():
            payloads = self.db.execute(f"""UPDATE commands SET payload='{{}}'
                WHERE {_SETTLED_STATES} AND receipt_acked=1 AND LENGTH(payload)>512""").rowcount
            attempts = self.db.execute(f"""DELETE FROM attempt_context WHERE EXISTS (
                SELECT 1 FROM commands WHERE command_id=attempt_context.command_id
                    AND {_SETTLED_STATES} AND receipt_acked=1)""").rowcount

            cutoff = int(time.time() * 1000) - _RETENTION_MS
            for table, stamp in (("claim_timing", "ended_at"), ("delivery_timing", "recorded_at")):
                self.db.execute(f"""DELETE FROM {table} WHERE {stamp} < ? AND NOT EXISTS (
                    SELECT 1 FROM commands WHERE commands.command_id={table}.command_id
                    AND ({_ACTIVE_COMMANDS} OR receipt_acked=0))""", (cutoff,))

            # Only discard duplicate bodies behind a continuous, durable prefix.
            # Preserve identity/hash forever, plus observations used by recall, group
            # context and evidence. Legacy rows without a proven stream stay intact.
            rows = self.db.execute(f"""
                SELECT i.seq FROM inbound_retention r JOIN inbound i ON i.seq=r.seq
                JOIN cursor c ON c.stream=r.stream AND c.value>=r.through_seq
                WHERE i.acked=1 AND i.quarantined=0 AND r.acked_at<?
                AND NOT EXISTS (
                    SELECT 1 FROM inbound u LEFT JOIN inbound_retention ru ON ru.seq=u.seq
                    WHERE u.acked=0 AND u.quarantined=0 AND u.seq<i.seq
                    AND (ru.stream=r.stream OR (ru.stream IS NULL
                        AND json_extract(u.payload,'$.chatId')=json_extract(i.payload,'$.chatId'))))
                AND NOT EXISTS (SELECT 1 FROM commands WHERE {_ACTIVE_COMMANDS}
                    AND chat_id=json_extract(i.payload,'$.chatId'))
                ORDER BY r.seq LIMIT 4096""", (cutoff,)).fetchall()
            self.db.executemany("UPDATE inbound SET payload='{}' WHERE seq=? AND acked=1", rows)
            self.db.executemany("DELETE FROM inbound_retention WHERE seq=?", rows)

        page_size = self.db.execute("PRAGMA page_size").fetchone()[0]
        free_bytes = self.db.execute("PRAGMA freelist_count").fetchone()[0] * page_size
        file_bytes = self.db.execute("PRAGMA page_count").fetchone()[0] * page_size
        vacuum = payloads or attempts or (bool(rows) and vacuum_threshold_mb == 0) or (free_bytes > 0 and (
            free_bytes >= vacuum_threshold_mb * _MIB or file_bytes >= 192 * _MIB))
        if (not vacuum and vacuum_threshold_mb != 0) or not self.db.execute("PRAGMA database_list").fetchone()[2]:
            return
        try:
            # A zero threshold also allows the worker to reclaim an oversized WAL on its own.
            if self.db.execute("PRAGMA wal_checkpoint(TRUNCATE)").fetchone()[0] == 0 and vacuum:
                self.db.execute("VACUUM")
                # VACUUM writes to the WAL too. Flush it before checking the file sizes again.
                self.db.execute("PRAGMA wal_checkpoint(TRUNCATE)").fetchone()
        except sqlite3.OperationalError as exc:
            if (exc.sqlite_errorcode & 0xff) not in (sqlite3.SQLITE_BUSY, sqlite3.SQLITE_LOCKED):
                raise

    def close(self):
        self.db.close()

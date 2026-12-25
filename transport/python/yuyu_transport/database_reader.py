"""严格分页查询层：只消费 provider 已验证的新鲜、完整、只读分片视图。"""
import hashlib
import sqlite3
import time
from .capture import TextCapture, source_event_id
from .group_quote import QUOTE_TYPE, decode_group_row, group_quote_target
from .spool import encoded, integer
from .wechat_pat import PAT_TYPE, decode_pat_row


VERIFY_BATCH = 64


class SourceUnavailable(RuntimeError):
    pass


class DatabaseReader:
    def __init__(self, source, spool, self_id, allowed_chats, page_size=100, *, test_group=None, media=None, group_capture=None, group_admission=None, active_groups=None, group_batch_window=None):
        if source.account_id != spool.account_id or source.generation != spool.generation:
            raise ValueError("source binding mismatch")
        if not 1 <= page_size <= 100:
            raise ValueError("page limit")
        self.source, self.spool = source, spool
        self.capture = TextCapture(spool, self_id, allowed_chats, test_group=test_group, media=media)
        self.page_size = page_size
        self.group_capture = group_capture
        self.group_admission = group_admission
        self.active_groups = active_groups
        self.group_batch_window = group_batch_window
        self._verify_before = {}

    def _verify_history(self, conn, table, chat, shard, maps):
        # Check recent observations every time and rotate through older history without advancing capture.
        recent = self.spool.observed_ids(chat, shard, VERIFY_BATCH)
        if not recent:
            return []
        key = (chat, shard)
        before = self._verify_before.get(key, recent[-1])
        older = (self.spool.observed_ids(chat, shard, VERIFY_BATCH, min(before, recent[-1]))
                 if len(recent) == VERIFY_BATCH else [])
        rows = conn.execute(
            f'SELECT *,? AS shard FROM "{table}" WHERE local_id IN (SELECT value FROM json_each(?)) '
            'AND local_type IN (10000,10002)', (shard, encoded(recent + older))).fetchall()
        found = []
        for raw in rows:
            decoded = self.source.decode(raw, {shard: maps})
            if self.capture.is_recall(decoded.get("content"), raw["message_content"]):
                found.append(source_event_id(self.spool.account_id, self.spool.generation, chat, shard, raw["local_id"]))
        self._verify_before[key] = older[-1] if older else recent[-1]
        return found

    def _group_rows(self, conn, table, chat_id, shard, maps, roles, *, quotes):
        if not roles:
            return {}
        payloads = conn.execute(
            f'SELECT *,? AS shard FROM "{table}" WHERE local_id IN (SELECT value FROM json_each(?)) ORDER BY local_id',
            (shard, encoded(list(roles))),
        ).fetchall()
        rows = {}
        for raw in payloads:
            if quotes and "local_type" in raw.keys() and raw["local_type"] == PAT_TYPE:
                row = decode_pat_row(self.source, raw, {shard: maps}, chat_id=chat_id)
            elif quotes:
                row = decode_group_row(self.source, raw, {shard: maps})
            else:
                row = self.source.decode(raw, {shard: maps})
            role = roles[row["local_id"]]
            if row.get("is_quote"):
                row.update(group_quote_target(conn, table, chat_id, self.source, row, maps))
                if row.get("quoteToSelf") and role == "conversation":
                    role = "mention"
            row["group_trigger"] = role
            row["continuous_group"] = self.group_capture.get("continuous", False)
            rows[row["local_id"]] = row
        return rows

    def _group_page(self, conn, table, chat_id, shard, cursor, maps):
        metadata = conn.execute(
            f'SELECT local_id,local_type,real_sender_id,create_time,sort_seq,source FROM "{table}" '
            'WHERE local_id>? ORDER BY local_id LIMIT ?', (cursor, self.page_size)
        ).fetchall()
        if not metadata:
            return cursor, []
        triggers = {}
        test_group = (self.capture.test_group or {}).get("chatId") == chat_id
        options = self.group_capture
        fresh_after = time.time() - options["maxAgeMs"] / 1000 if "maxAgeMs" in options else None
        for row in metadata:
            sender = maps.get(row["real_sender_id"])
            is_quote = not test_group and row["local_type"] == QUOTE_TYPE
            is_pat = not test_group and row["local_type"] == PAT_TYPE
            if not is_pat and ((row["local_type"] not in (1, 3, 47) and not is_quote) or not sender or sender == self.capture.self_id):
                continue
            if fresh_after is not None and row["create_time"] < fresh_after:
                continue
            local_id = row["local_id"]
            if is_pat:
                triggers[local_id] = (row, "pat")
            elif self.source.mentions_self(row["source"]):
                triggers[local_id] = (row, "mention")
            elif not test_group and (is_quote or options.get("continuous") and row["local_type"] == 1):
                triggers[local_id] = (row, "conversation")
            elif row["local_type"] == 1 and not test_group and options["chance"] > 0:
                event_id = source_event_id(self.spool.account_id, self.spool.generation, chat_id, shard, local_id)
                if int(event_id[5:21], 16) < options["chance"] * 2**64:
                    triggers[local_id] = (row, "sample")
        through = metadata[-1]["local_id"]
        roles = {local_id: role for local_id, (_, role) in triggers.items()}
        candidate_rows = self._group_rows(conn, table, chat_id, shard, maps, roles, quotes=not test_group)
        for local_id, candidate in list(candidate_rows.items()):
            if triggers[local_id][1] == "pat" and not (candidate.get("is_pat") is True and candidate.get("patted_self") is True):
                triggers.pop(local_id, None)
                candidate_rows.pop(local_id, None)
                continue
            triggers[local_id] = (triggers[local_id][0], candidate["group_trigger"])
        if self.group_admission and candidate_rows:
            candidates, _ = self.capture.prepare_rows(chat_id, candidate_rows.values(), through, "local_id")
            if options.get("continuous"):
                candidates.reverse()
            try:
                accepted = self.group_admission(candidates)
            except (OSError, RuntimeError, ValueError) as error:
                raise SourceUnavailable("group admission unavailable") from error
            triggers = {
                local_id: entry for local_id, entry in triggers.items()
                if source_event_id(self.spool.account_id, self.spool.generation, chat_id, shard, local_id) in accepted
            }
        contexts = {}
        anchors = {}
        excluded_senders = [sender_id for sender_id, sender in maps.items() if sender == self.capture.self_id]
        for row, role in triggers.values():
            count = 0 if test_group else options["mention" if role == "pat" else ("sample" if role == "conversation" else role)]
            if count <= 0:
                continue
            before = conn.execute(
                f'SELECT local_id FROM "{table}" WHERE local_type IN (1,3,{QUOTE_TYPE}) AND real_sender_id>0 AND local_id<? AND '
                'create_time>=? AND (create_time,sort_seq,local_id)<(?,?,?) '
                'AND real_sender_id NOT IN (SELECT value FROM json_each(?)) '
                'ORDER BY create_time DESC,sort_seq DESC,local_id DESC LIMIT ?',
                (row["local_id"], row["create_time"] - 300, row["create_time"], row["sort_seq"], row["local_id"],
                 encoded(excluded_senders), count),
            )
            for (local_id,) in before:
                if local_id in triggers:
                    continue
                if local_id in contexts:
                    continue
                event_id = source_event_id(self.spool.account_id, self.spool.generation, chat_id, shard, local_id)
                existing = self.spool.source_observation(event_id)
                stable_media = not existing or existing.get("sourceType") == "文本" or existing.get("disposition") == "media"
                if (not self.spool.db.execute("SELECT 1 FROM inbound WHERE event_id=?", (event_id,)).fetchone()
                        and stable_media and (self.group_capture.get("continuous") or not existing)):
                    contexts[local_id] = "context"
                    anchors[local_id] = source_event_id(
                        self.spool.account_id, self.spool.generation, chat_id, shard, row["local_id"]
                    )
        if self.group_batch_window and not test_group and not options.get("continuous"):
            # Look up the host's persisted grant before decoding ordinary text.
            try:
                window = self.group_batch_window(chat_id)
            except (OSError, RuntimeError, ValueError) as error:
                raise SourceUnavailable("group batch window unavailable") from error
            if window is not None:
                anchor_local_id = next((local_id for local_id in triggers
                                        if source_event_id(self.spool.account_id, self.spool.generation, chat_id, shard, local_id)
                                        == window["anchorId"]), 0)
                followups = [row for row in metadata if row["local_type"] == 1
                             and row["local_id"] > anchor_local_id
                             and row["local_id"] not in triggers and row["local_id"] not in contexts
                             and maps.get(row["real_sender_id"]) and maps[row["real_sender_id"]] != self.capture.self_id
                             and window["sentAt"] <= row["create_time"] * 1000 < window["until"]]
                for row in followups[:8]:
                    local_id = row["local_id"]
                    contexts[local_id] = "context"
                    anchors[local_id] = window["anchorId"]
        rows = {local_id: candidate_rows[local_id] for local_id in triggers}
        rows.update(self._group_rows(conn, table, chat_id, shard, maps, contexts, quotes=not test_group))
        if options.get("continuous") and not test_group:
            remaining = {row["local_id"]: "observe" for row in metadata if row["local_id"] not in rows}
            rows.update({local_id: dict(row, group_trigger="observe") for local_id, row in candidate_rows.items() if local_id in remaining})
            untouched = {local_id: role for local_id, role in remaining.items() if local_id not in rows}
            rows.update(self._group_rows(conn, table, chat_id, shard, maps, untouched, quotes=True))
        if self.group_admission:
            for local_id, anchor in anchors.items():
                if local_id in rows:
                    rows[local_id]["group_anchor_id"] = anchor
        return through, [rows[local_id] for local_id in sorted(rows)]

    def stream(self, chat_id, shard):
        return "wxdb-local-id:" + encoded([chat_id, shard])

    def _table(self, chat_id):
        if chat_id not in self.capture.allowed_chats:
            raise ValueError("chat not allowed")
        return "Msg_" + hashlib.md5(chat_id.encode()).hexdigest()

    def _rows(self, conn, table):
        if not conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (table,)).fetchone():
            return False
        schema = list(conn.execute('PRAGMA table_info("%s")' % table))
        if sum(r[5] > 0 for r in schema) != 1 or not any(r[1] == "local_id" and r[5] == 1 and r[2].upper() == "INTEGER" for r in schema):
            raise SourceUnavailable("local_id must be a single integer primary key")
        return True

    def initialize(self, chat_id):
        """显式从当前尾部建立只读观察基线；已存在的持久水位不覆盖。"""
        table = self._table(chat_id)
        shards = tuple(self.source.shards())
        if not shards:
            raise SourceUnavailable("message shards unavailable")
        positions = []
        for shard in shards:
            with self.source.open(shard) as conn:
                maximum = conn.execute('SELECT max(local_id) FROM "%s"' % table).fetchone()[0] if self._rows(conn, table) else 0
                positions.append((self.stream(chat_id, shard), maximum or 0))
        if tuple(self.source.shards()) != shards:
            raise SourceUnavailable("shard set changed during baseline")
        # 查询全部成功后才提交基线；不可能只建立半套分片基线。
        with self.spool.transaction():
            for stream, position in positions:
                integer(position, "baseline")
                self.spool.db.execute("INSERT OR IGNORE INTO cursor VALUES (?,?)", (stream, position))

    # 失败码 → 原文案。poll()（单聊天）保留抛异常的旧契约，批量路径只回报失败码。
    FAILURES = {
        "new-shard-baseline": "new shard needs explicit baseline/replay decision",
        "table-disappeared": "previously observed chat table disappeared",
        "cursor-regressed": "source cursor regressed; new generation required",
        "chat-unavailable": "chat unavailable in this snapshot",
        "shard-unavailable": "message shards unavailable",
        "baseline-unavailable": "baseline unavailable in this snapshot",
    }

    def poll(self, chat_id):
        total, failures = self.poll_many([chat_id])
        if chat_id in failures:
            raise SourceUnavailable(self.FAILURES.get(failures[chat_id], failures[chat_id]))
        return total

    def poll_many(self, chat_ids):
        """一轮把所有聊天读完，每个分片只打开一次。

        单次 source.open() 要做 WAL/HMAC 逐帧校验 + PRAGMA quick_check（实测 ~180ms），
        逐聊天开会把「每个聊天一个会话」的采集拖成 O(聊天数) 的秒级开销。
        这里改成「分片在外、聊天在内」：一次 open 读完该分片上所有聊天的新增行。

        返回 (捕获行数, {chatId: 失败码})。语义与 poll() 相同——某条聊天在任何分片
        上出问题，它这一轮都不提交水位（不提交 = 下次重读，不会漏消息）；
        差别是坏聊天只记在它自己名下，好聊天照常前进。
        """
        ids = []
        for chat_id in chat_ids:
            if chat_id not in self.capture.allowed_chats:
                raise ValueError("chat not allowed")
            ids.append(chat_id)
        if not ids:
            return 0, {}
        enabled_groups = None
        if self.active_groups and any(chat_id.endswith("@chatroom") for chat_id in ids):
            try:
                enabled_groups = self.active_groups()
            except (OSError, RuntimeError, ValueError):
                enabled_groups = None
            if enabled_groups is None:
                private_total, failures = self.poll_many([chat_id for chat_id in ids if not chat_id.endswith("@chatroom")])
                failures.update({chat_id: "group admission unavailable" for chat_id in ids if chat_id.endswith("@chatroom")})
                return private_total, failures
        tables = {chat_id: self._table(chat_id) for chat_id in ids}
        shards = tuple(self.source.shards())
        if not shards:
            raise SourceUnavailable("message shards unavailable")
        # 结构性前置检查先按聊天分摊：没有水位、表消失、水位回退都只影响那一条聊天。
        cursors, failures = {}, {}
        for chat_id in ids:
            marks = {}
            for shard in shards:
                cursor = self.spool.cursor(self.stream(chat_id, shard))
                if cursor is None:
                    failures[chat_id] = "new-shard-baseline"
                    break
                marks[shard] = cursor
            else:
                cursors[chat_id] = marks
        pages, revocations = [], []
        for shard in shards:
            active = [chat_id for chat_id in ids if chat_id in cursors and chat_id not in failures]
            if not active:
                continue
            try:
                with self.source.open(shard) as conn:
                    # 刚创建的空库还没有 Name2Id。已有水位或任何表时仍严格检查结构。
                    if (all(cursors[chat][shard] == 0 for chat in active)
                            and not conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' LIMIT 1").fetchone()):
                        continue
                    maps = {int(r[0]): r[1] for r in conn.execute("SELECT rowid,user_name FROM Name2Id")}
                    for chat_id in active:
                        table, cursor = tables[chat_id], cursors[chat_id][shard]
                        try:
                            if not self._rows(conn, table):
                                if cursor:
                                    failures[chat_id] = "table-disappeared"
                                continue
                            maximum = conn.execute('SELECT max(local_id) FROM "%s"' % table).fetchone()[0] or 0
                            if maximum < cursor:
                                failures[chat_id] = "cursor-regressed"
                                continue
                            if cursor:
                                revocations.extend((chat_id, identity) for identity in
                                                   self._verify_history(conn, table, chat_id, shard, maps))
                            # local_id 在分片内唯一；不按 sort_seq 分页，避免同时间组截断和迟到历史消息漏收。
                            filtered = self.group_capture is not None and chat_id.endswith("@chatroom")
                            if filtered and enabled_groups is not None and chat_id not in enabled_groups:
                                # Disabled groups only advance the watermark. Re-enabling doesn't replay their backlog.
                                through, rows = maximum, []
                            elif filtered:
                                through, rows = self._group_page(conn, table, chat_id, shard, cursor, maps)
                            else:
                                raw = conn.execute(
                                    'SELECT *, ? AS shard FROM "%s" WHERE local_id>? ORDER BY local_id ASC LIMIT ?' % table,
                                    (shard, cursor, self.page_size)).fetchall()
                                rows = [
                                    decode_pat_row(self.source, row, {shard: maps}, chat_id=chat_id)
                                    if "local_type" in row.keys() and row["local_type"] == PAT_TYPE
                                    else self.source.decode(row, {shard: maps})
                                    for row in raw
                                ]
                                through = rows[-1]["local_id"] if rows else cursor
                        except (SourceUnavailable, sqlite3.DatabaseError, OSError) as exc:
                            # 这条聊天在本分片上读不动：只废掉它自己，同分片其他聊天照常。
                            # 保留原始信息（如 no such table: Name2Id），便于诊断。
                            failures[chat_id] = str(exc)[:80] or "chat-unavailable"
                            continue
                        if through > cursor:
                            pages.append((chat_id, self.stream(chat_id, shard), cursor, through, rows, filtered))
            except (SourceUnavailable, sqlite3.DatabaseError, OSError) as exc:
                # 整个分片打不开（含 Name2Id 这类分片级结构缺失）：本分片上所有聊天这一轮都算失败。
                reason = str(exc)[:80] or "shard-unavailable"
                for chat_id in active:
                    failures.setdefault(chat_id, reason)
        if tuple(self.source.shards()) != shards:
            raise SourceUnavailable("shard set changed during capture")
        # 全部读齐后才提交水位：任何一条出错都不留半套进度。
        total = 0
        for chat_id, stream, cursor, through, rows, filtered in pages:
            if chat_id in failures:
                continue
            self.capture.commit_page(chat_id, rows, expected_cursor=cursor, through_seq=through, complete=True,
                                     position_field="local_id", stream=stream, filtered=filtered)
            total += len(rows)
        for chat_id, identity in revocations:
            if chat_id not in failures:
                self.spool.revoke_observation(identity)
        return total, failures

    def initialize_many(self, chat_ids, since_by_chat=None):
        """批量建基线：同样每个分片只打开一次。"""
        ids = [chat_id for chat_id in chat_ids if chat_id in self.capture.allowed_chats]
        if not ids:
            return []
        tables = {chat_id: self._table(chat_id) for chat_id in ids}
        shards = tuple(self.source.shards())
        if not shards:
            raise SourceUnavailable("message shards unavailable")
        positions = {chat_id: [] for chat_id in ids}
        failures = {}
        for shard in shards:
            try:
                with self.source.open(shard) as conn:
                    for chat_id in ids:
                        try:
                            table = tables[chat_id]
                            stream = self.stream(chat_id, shard)
                            existing = self.spool.cursor(stream)
                            if existing is not None:
                                positions[chat_id].append((stream, existing))
                                continue
                            maximum = 0
                            if self._rows(conn, table):
                                since = (since_by_chat or {}).get(chat_id)
                                sql = 'SELECT COALESCE(MAX(local_id), 0) FROM "%s"' % table
                                if since is None:
                                    maximum = conn.execute(sql).fetchone()[0]
                                else:
                                    maximum = conn.execute(sql + ' WHERE create_time < ?', (since,)).fetchone()[0]
                        except (SourceUnavailable, sqlite3.DatabaseError, OSError):
                            failures[chat_id] = "baseline-unavailable"
                            continue
                        positions[chat_id].append((self.stream(chat_id, shard), maximum or 0))
            except (SourceUnavailable, sqlite3.DatabaseError, OSError):
                for chat_id in ids:
                    failures.setdefault(chat_id, "shard-unavailable")
        if tuple(self.source.shards()) != shards:
            raise SourceUnavailable("shard set changed during baseline")
        ready = [chat_id for chat_id in ids if chat_id not in failures and len(positions[chat_id]) == len(shards)]
        with self.spool.transaction():
            for chat_id in ready:
                for stream, position in positions[chat_id]:
                    integer(position, "baseline")
                    self.spool.db.execute("INSERT OR IGNORE INTO cursor VALUES (?,?)", (stream, position))
        return failures

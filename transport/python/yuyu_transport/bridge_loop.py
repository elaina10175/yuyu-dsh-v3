"""单进程 transport 调度；一条线程拥有 SQLite/SDK，控制线程只设置停止信号。"""
import sqlite3
import time
from .database_reader import SourceUnavailable
from .spool import STORAGE_LIMIT, storage_bytes

# 自动发现节奏：新聊天出现要「很快」建会话，但枚举本身要打开 session.db/contact.db，
# 太频繁会反复做 WAL 校验。30 秒足够快，也不至于把只读快照压出问题。
DISCOVERY_INTERVAL_MS = 30000
SLOW_CLAIM_MS = 2000


def now_ms():
    return int(time.time() * 1000)


class BridgeLoop:
    def __init__(self, reader, spool, host, sender, peers, stop, *, chats=None, discover=None, learn=None, report=None):
        self.reader,self.spool,self.host,self.sender,self.peers,self.stop = reader,spool,host,sender,peers,stop
        # chats 是运行期可扩充的白名单（capture/evidence/reader 共用同一个实例）。
        self.chats = chats if chats is not None else None
        # discover() -> [{'chatId','chatType','displayName'}]；learn(chat) 让 sender 认识新聊天；
        # report(list) 把清单上报宿主（宿主据此建 DSH 会话）。
        self.discover, self.learn, self.report = discover, learn, report
        self.discovered_at = 0
        self.discovery_error = None
        self.discovery_count = 0
        # H0：把「最近一次成功读取」「连续失败次数」和状态变化分开记录，
        # 这样一次瞬时 source-unavailable 不会把持续采集的结论一起推翻。
        self.read_attempts = 0
        self.last_read_ok_at = None
        self.last_read_failure_at = None
        self.last_read_failure_code = None
        self.consecutive_read_failures = 0
        # 单个聊天的失败单独记账：一个聊天坏了不该让所有聊天一起 source-unavailable。
        self.chat_failures = {}
        self._baselined = set()
        self._previous_step_end = None
        self._empty_claim_count = 0
        self._empty_claim_first = None
        self._empty_claim_last = None

    def initialize(self):
        # Cold start is the explicit tail-baseline decision for missing shards.
        # initialize_many uses INSERT OR IGNORE, preserving every existing cursor.
        self._baseline_many([peer['chatId'] for peer in self.peers])
        with self.spool.transaction():
            self.spool.db.execute("INSERT OR IGNORE INTO meta VALUES ('reader-initialized','true')")

    def _baseline_many(self, targets):
        due = list(dict.fromkeys(chat for chat in targets if chat and chat not in self._baselined))
        if not due:
            return
        started = int(time.time())
        since = {}
        for chat_id in due:
            row = self.spool.db.execute("""
                SELECT (SELECT value FROM meta WHERE key=?)
                FROM meta WHERE key=?""", ('reader-initialized-at:' + chat_id,
                                           'reader-initialized:' + chat_id)).fetchone()
            if row:
                since[chat_id] = int(row[0]) if row[0] is not None else started
        failures = {}
        if hasattr(self.reader, 'initialize_many'):
            try:
                failures = self.reader.initialize_many(due, since_by_chat=since) or {}
            except (SourceUnavailable, sqlite3.DatabaseError, OSError):
                failures = {chat_id: 'baseline-unavailable' for chat_id in due}
        else:
            for chat_id in due:
                try:
                    self.reader.initialize(chat_id)
                except (SourceUnavailable, sqlite3.DatabaseError, OSError):
                    failures[chat_id] = 'baseline-unavailable'
        fresh = []
        with self.spool.transaction():
            for chat_id in due:
                if chat_id in failures:
                    continue
                self.spool.db.execute("INSERT OR IGNORE INTO meta VALUES (?, 'true')", ('reader-initialized:' + chat_id,))
                self.spool.db.execute("INSERT OR IGNORE INTO meta VALUES (?, ?)",
                                      ('reader-initialized-at:' + chat_id, str(started)))
                fresh.append(chat_id)
        self._baselined.update(fresh)

    def _run_discovery(self):
        """枚举微信聊天清单；新聊天立刻建基线并上报宿主。失败只记录，不拖垮采集。"""
        if self.discover is None or self.report is None:
            return
        at = now_ms()
        if self.discovered_at and at - self.discovered_at < DISCOVERY_INTERVAL_MS:
            return
        self.discovered_at = at
        try:
            found = self.discover() or []
            targets = []
            for chat in found:
                chat_id = chat.get('chatId')
                if not chat_id:
                    continue
                if self.chats is not None:
                    self.chats.add(chat_id)
                if self.learn is not None:
                    try:
                        self.learn(chat)
                    except Exception:
                        pass
                targets.append(chat_id)
            try:
                # First discovery per process also covers previously known, unconfigured chats.
                self._baseline_many(targets)
            except (SourceUnavailable, sqlite3.DatabaseError, OSError):
                # 基线失败只影响对应聊天；下一轮会重试。
                pass
            self.discovery_error = None
            self.discovery_count += 1
            self.report(found)
        except (SourceUnavailable, sqlite3.DatabaseError, OSError) as exc:
            # 枚举失败（库正在 checkpoint 等）不算采集故障，下一轮再来。
            self.discovery_error = 'discovery-unavailable'
            del exc
        except Exception as exc:
            detail = ''.join(ch if (ch.isalnum() or ch in ':-') else '-' for ch in str(exc)[:40]).strip('-')
            self.discovery_error = 'discovery-' + type(exc).__name__ + (':' + detail if detail else '')

    def _read_chats(self):
        """读一轮所有登记聊天；True=全部成功，None=收到停止。

        与 dev.62 的区别：一条聊天失败只记在它自己名下，只有一条都没读成功才算
        source-unavailable。新发现的聊天不用重启就能进入采集。
        reader 支持 poll_many 时按分片批量读——单次 open 要做 WAL/HMAC 校验
        与 quick_check（实测 ~180ms），逐聊天开会把每轮拖到秒级。
        """
        targets = list(self.chats) if self.chats is not None else [p['chatId'] for p in self.peers]
        if not targets:
            self.consecutive_read_failures = 0
            self.last_read_ok_at = now_ms()
            return True
        if self.stop.is_set():
            return None
        self.read_attempts += len(targets)
        failures = {}
        if hasattr(self.reader, 'poll_many'):
            try:
                _total, reported = self.reader.poll_many(targets)
                failures = dict(reported or {})
            except (SourceUnavailable, sqlite3.DatabaseError, OSError) as exc:
                # 整批失败（分片集合变化/全部聊天同时出问题）：退回逐条计数。
                failures = {chat_id: (str(exc)[:60] or type(exc).__name__) for chat_id in targets}
        else:
            for chat_id in targets:
                if self.stop.is_set():
                    return None
                try:
                    self.reader.poll(chat_id)
                except (SourceUnavailable, sqlite3.DatabaseError, OSError) as exc:
                    failures[chat_id] = str(exc)[:60] or type(exc).__name__
        for chat_id in targets:
            if chat_id not in failures:
                self.chat_failures.pop(chat_id, None)
            else:
                self.chat_failures[chat_id] = self.chat_failures.get(chat_id, 0) + 1
        failed = len(failures)
        if failed and failed == len(targets):
            self.consecutive_read_failures += 1
            self.last_read_failure_at = now_ms()
            self.last_read_failure_code = 'source-unavailable'
            return False
        if failed:
            # 部分聊天失败：记下「有聊天读不了」，但仍然算这一轮读成功，
            # 这样另一个聊天的消息不会因为邻居坏了而卡住。
            self.last_read_failure_at = now_ms()
            self.last_read_failure_code = 'chat-unavailable'
            self.consecutive_read_failures = 0
            self.last_read_ok_at = now_ms()
            return True
        self.consecutive_read_failures = 0
        self.last_read_ok_at = now_ms()
        return True

    def step(self, *, storage_full=False):
        if self.stop.is_set():
            return 'stopped'
        started_at = now_ms()
        step_start = mark_at = time.perf_counter_ns()
        stages = {}
        if self._previous_step_end is not None:
            stages['betweenSteps'] = (step_start - self._previous_step_end) // 1_000_000
        command = {}
        ended_at = None
        outcome = 'interrupted'
        phase = 'discovery'

        def measure(name, operation):
            nonlocal phase, mark_at
            phase = name
            try:
                return operation()
            finally:
                next_mark = time.perf_counter_ns()
                stages[name] = (next_mark - mark_at) // 1_000_000
                mark_at = next_mark

        try:
            state, result = self._poll_and_claim(measure, storage_full)
            ended_at = now_ms()
            if result is None:
                outcome = state
                return state
            command = result.get('command') or {}
            outcome = 'claimed' if command else 'empty'
            if command:
                state = measure('send', lambda: self.sender.process(command))
                measure('sendReceiptUpload', lambda: self.host.pump_receipts(self.spool))
            else:
                self._empty_claim_count += 1
                self._empty_claim_first = self._empty_claim_first or ended_at
                self._empty_claim_last = ended_at
            return state
        finally:
            try:
                if not storage_full and (command or sum(stages.values()) >= SLOW_CLAIM_MS or outcome == 'interrupted'):
                    if command:
                        stages['stepFinishedAt'] = now_ms()
                    stages.update(emptyClaimCount=self._empty_claim_count,
                                  firstEmptyClaimAt=self._empty_claim_first, lastEmptyClaimAt=self._empty_claim_last)
                    self.spool.record_claim_timing(started_at, ended_at or now_ms(),
                                                   f'interrupted:{phase}' if outcome == 'interrupted' else outcome,
                                                   command, stages)
                    self._empty_claim_count = 0
                    self._empty_claim_first = self._empty_claim_last = None
            except sqlite3.Error:
                # Diagnostics cannot change the result of a send attempt.
                pass
            self._previous_step_end = time.perf_counter_ns()

    def _poll_and_claim(self, measure, storage_full):
        if not storage_full:
            measure('discovery', self._run_discovery)

        def capture():
            pending = self.spool.db.execute('SELECT count(*) FROM inbound WHERE acked=0').fetchone()[0]
            if pending >= 1000:
                return 'queue-capacity'
            read = self._read_chats()
            return 'stopped' if read is None else ('ready' if read else 'source-unavailable')

        state = 'storage-capacity' if storage_full else measure('capture', capture)
        if state == 'stopped':
            return state, None
        if hasattr(self.host, 'pump_revocations'):
            more = measure('revocationUpload', lambda: self.host.pump_revocations(self.spool))
            if more is True:
                # Never claim while an already observed recall is waiting behind this batch.
                measure('receiptUpload', lambda: self.host.pump_receipts(self.spool))
                return state, None
        measure('eventUpload', lambda: self.host.pump_events(self.spool))
        measure('reconcile', self.sender.reconcile)
        measure('receiptUpload', lambda: self.host.pump_receipts(self.spool))
        if self.stop.is_set():
            return 'stopped', None
        if storage_full:
            return state, None
        return state, measure('claimRequest', lambda: self.host.request('claim'))

    def health(self, state):
        """公开诊断：只有计数与时间，不含正文、路径或凭据。"""
        row = self.spool.db.execute(
            "SELECT count(*), min(json_extract(payload,'$.sentAt')) FROM inbound WHERE acked=0"
        ).fetchone()
        commands = self.spool.db.execute(
            "SELECT count(*) FROM commands WHERE state IN ('received','executing','unknown')"
        ).fetchone()[0]
        size = storage_bytes(self.spool.db.execute("PRAGMA database_list").fetchone()[2])
        if state == 'ready' and self.chat_failures:
            state = 'source-unavailable' if self.consecutive_read_failures else 'chat-unavailable'
        return {
            'storageBytes': size,
            'storageLimitBytes': STORAGE_LIMIT,
            'storageWarning': size * 5 >= STORAGE_LIMIT * 4,
            'oversizedEvents': len(getattr(self.host, 'oversized', {})),
            'at': now_ms(), 'state': state,
            'readAttempts': self.read_attempts,
            'lastReadOkAt': self.last_read_ok_at,
            'lastReadFailureAt': self.last_read_failure_at,
            'lastReadFailureCode': self.last_read_failure_code,
            'consecutiveReadFailures': self.consecutive_read_failures,
            'inboundUnacked': row[0] or 0,
            'oldestInboundAt': row[1],
            'openCommands': commands or 0,
            # 自动发现的健康度：几个聊天在采集、几个读不了、上一轮枚举有没有失败。
            'chats': len(self.chats) if self.chats is not None else len(self.peers),
            'chatsFailing': len(self.chat_failures),
            'discoveryCount': self.discovery_count,
            'discoveryError': self.discovery_error,
        }

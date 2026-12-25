import json
import sqlite3
import unittest
from contextlib import nullcontext

from yuyu_transport.bridge_loop import BridgeLoop
from yuyu_transport.chatset import ChatSet
from yuyu_transport.database_reader import SourceUnavailable

PAYLOAD = lambda sent_at: json.dumps({'sentAt': sent_at})


class Reader:
    def __init__(self, failures=0):
        self.failures = failures
        self.polls = 0

    def initialize(self, chat_id):
        pass

    def poll(self, chat_id):
        self.polls += 1
        if self.failures > 0:
            self.failures -= 1
            raise SourceUnavailable('fixture')


class Stop:
    def is_set(self):
        return False


class Spool:
    def __init__(self):
        self.db = sqlite3.connect(':memory:')
        self.claim_timings = []
        self.db.executescript("""
            CREATE TABLE inbound(seq INTEGER PRIMARY KEY, event_id TEXT, payload TEXT, acked INTEGER DEFAULT 0);
            CREATE TABLE commands(seq INTEGER PRIMARY KEY, command_id TEXT, state TEXT);
            CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT);
        """)

    def transaction(self):
        return nullcontext()

    def record_claim_timing(self, started_at, ended_at, outcome, command, stages):
        self.claim_timings.append((outcome, command, stages))


class Host:
    def __init__(self):
        self.command = None

    def pump_events(self, spool):
        pass

    def pump_receipts(self, spool):
        pass

    def request(self, name):
        return {'command': self.command} if self.command else {}


class Sender:
    def reconcile(self):
        pass

    def process(self, command):
        return 'confirmed'


def build(failures=0):
    spool = Spool()
    reader = Reader(failures)
    loop = BridgeLoop(reader, spool, Host(), Sender(), [{'chatId': 'peer'}], Stop())
    return loop, spool, reader


class HealthTests(unittest.TestCase):
    def test_claim_timing_keeps_slow_phases_and_counts_empty_claims(self):
        from unittest.mock import patch
        loop, spool, _ = build()
        with patch('yuyu_transport.bridge_loop.SLOW_CLAIM_MS', 10000):
            self.assertEqual(loop.step(), 'ready')
            self.assertEqual(spool.claim_timings, [])
            loop.host.command = {'commandId': 'fixture'}
            self.assertEqual(loop.step(), 'confirmed')
        (outcome, command, stages), = spool.claim_timings
        self.assertEqual(outcome, 'claimed')
        self.assertEqual(command['commandId'], 'fixture')
        self.assertEqual(stages['emptyClaimCount'], 1)
        self.assertIn('claimRequest', stages)
        self.assertIn('capture', stages)

    def test_ready_records_successful_read_and_backlog(self):
        loop, spool, reader = build()
        spool.db.executemany("INSERT INTO inbound(event_id,payload,acked) VALUES (?,?,?)",
                             [('e1', PAYLOAD(1000), 0), ('e2', PAYLOAD(2000), 0), ('e3', PAYLOAD(3000), 1)])
        spool.db.execute("INSERT INTO commands(command_id,state) VALUES ('c1','executing')")
        spool.db.execute("INSERT INTO commands(command_id,state) VALUES ('c2','done')")
        self.assertEqual(loop.step(), 'ready')
        health = loop.health('ready')
        self.assertEqual(health['readAttempts'], 1)
        self.assertEqual(health['consecutiveReadFailures'], 0)
        self.assertIsNotNone(health['lastReadOkAt'])
        self.assertEqual(health['inboundUnacked'], 2)
        self.assertEqual(health['oldestInboundAt'], 1000)
        self.assertEqual(health['openCommands'], 1)

    def test_transient_failure_keeps_last_success_separate(self):
        loop, _, _ = build(failures=1)
        self.assertEqual(loop.step(), 'source-unavailable')
        failed = loop.health('source-unavailable')
        self.assertEqual(failed['consecutiveReadFailures'], 1)
        self.assertEqual(failed['lastReadFailureCode'], 'source-unavailable')
        self.assertIsNotNone(failed['lastReadFailureAt'])
        self.assertIsNone(failed['lastReadOkAt'])
        self.assertEqual(loop.step(), 'ready')
        recovered = loop.health('ready')
        self.assertEqual(recovered['consecutiveReadFailures'], 0)
        self.assertIsNotNone(recovered['lastReadOkAt'])
        # 恢复 ready 不清「最近一次异常」，两者是不同问题。
        self.assertIsNotNone(recovered['lastReadFailureAt'])

    def test_queue_capacity_stops_reading_without_counting_failure(self):
        loop, spool, reader = build()
        spool.db.executemany("INSERT INTO inbound(event_id,payload,acked) VALUES (?,?,0)",
                             [('e%d' % i, PAYLOAD(i)) for i in range(1000)])
        self.assertEqual(loop.step(), 'queue-capacity')
        self.assertEqual(reader.polls, 0)
        self.assertEqual(loop.health('queue-capacity')['consecutiveReadFailures'], 0)

    def test_storage_hysteresis(self):
        from yuyu_transport.worker import _storage_paused
        paused = False
        for size, expected in [(255, False), (256, True), (255, True), (225, True), (224, False), (240, False)]:
            paused = _storage_paused(size * 1024**2, paused)
            self.assertEqual(paused, expected)

    def test_storage_capacity_drains_without_reading_or_claiming(self):
        from unittest.mock import Mock, patch
        loop, spool, reader = build()
        loop.host = Mock(oversized={})
        loop.sender = Mock()
        self.assertEqual(loop.step(storage_full=True), 'storage-capacity')
        self.assertEqual(reader.polls, 0)
        loop.host.pump_events.assert_called_once_with(spool)
        loop.sender.reconcile.assert_called_once()
        loop.host.pump_receipts.assert_called_once_with(spool)
        loop.host.request.assert_not_called()
        limit = 256 * 1024 * 1024
        for size in (limit * 4 // 5, limit * 4 // 5 + 1, limit):
            with patch('yuyu_transport.bridge_loop.storage_bytes', return_value=size):
                health = loop.health('storage-capacity')
                self.assertEqual(health['storageWarning'], size >= 0.8 * limit)

    def test_health_contains_no_paths_or_content(self):
        loop, spool, _ = build()
        spool.db.execute("INSERT INTO inbound(event_id,payload,acked) VALUES ('e1',?,0)", (PAYLOAD(7),))
        health = loop.health('ready')
        self.assertEqual(set(health), {
            'at', 'state', 'readAttempts', 'lastReadOkAt', 'lastReadFailureAt', 'lastReadFailureCode',
            'consecutiveReadFailures', 'inboundUnacked', 'oldestInboundAt', 'openCommands',
            # dev.63 自动发现：几个聊天在采集、几个读不了、枚举轮次与失败码。
            'storageBytes', 'storageLimitBytes', 'storageWarning', 'oversizedEvents',
            'chats', 'chatsFailing', 'discoveryCount', 'discoveryError'})
        # 新增字段也只放计数与固定错误码，不带聊天 ID、路径或正文。
        self.assertEqual(health['chats'], 1)
        self.assertEqual(health['chatsFailing'], 0)
        self.assertEqual(health['discoveryCount'], 0)
        self.assertIsNone(health['discoveryError'])


class PerChatFailureTests(unittest.TestCase):
    """一个聊天读不了，不能把其他聊天一起判成 source-unavailable。"""

    class Selective:
        def __init__(self, broken):
            self.broken, self.polls = set(broken), []

        def initialize(self, chat_id):
            pass

        def poll(self, chat_id):
            self.polls.append(chat_id)
            if chat_id in self.broken:
                raise SourceUnavailable('fixture')

    def build(self, broken):
        spool = Spool()
        reader = self.Selective(broken)
        loop = BridgeLoop(reader, spool, Host(), Sender(),
                          [{'chatId': 'ok'}, {'chatId': 'bad'}], Stop())
        return loop, spool, reader

    def test_one_broken_chat_does_not_block_the_other(self):
        loop, _, reader = self.build({'bad'})
        self.assertEqual(loop.step(), 'ready')
        self.assertEqual(reader.polls, ['ok', 'bad'])
        healthy = loop.health('ready')
        self.assertEqual(healthy['consecutiveReadFailures'], 0)
        self.assertIsNotNone(healthy['lastReadOkAt'])
        self.assertEqual(healthy['lastReadFailureCode'], 'chat-unavailable')
        self.assertEqual(healthy['chatsFailing'], 1)
        self.assertEqual(healthy['state'], 'chat-unavailable')

    def test_all_chats_broken_is_still_source_unavailable(self):
        loop, _, _ = self.build({'ok', 'bad'})
        self.assertEqual(loop.step(), 'source-unavailable')
        self.assertEqual(loop.health('source-unavailable')['consecutiveReadFailures'], 1)


class DiscoveryTests(unittest.TestCase):
    """自动发现：新聊天立刻进入采集范围并上报宿主，失败不拖垮采集。"""

    def build(self, discover):
        spool = Spool()
        reader = Reader()
        learned, reported = [], []
        loop = BridgeLoop(reader, spool, Host(), Sender(), [{'chatId': 'peer'}], Stop(),
                          chats=ChatSet(['peer']), discover=discover,
                          learn=learned.append, report=reported.append)
        return loop, spool, reader, learned, reported

    def test_new_chat_is_added_to_collection_scope_and_reported(self):
        found = [{'chatId': 'peer', 'chatType': 'private', 'displayName': '甲'},
                 {'chatId': 'newbie', 'chatType': 'private', 'displayName': '乙'}]
        loop, spool, reader, learned, reported = self.build(lambda: found)
        self.assertEqual(loop.step(), 'ready')
        # 新聊天在同一轮就被读取，不用重启。
        self.assertEqual(reader.polls, 2)
        self.assertIn('newbie', loop.chats)
        self.assertEqual([c['chatId'] for c in learned], ['peer', 'newbie'])
        self.assertEqual(reported, [found])
        self.assertEqual(loop.health('ready')['chats'], 2)
        # 每个聊天都有自己的基线标记，下一轮不会重复初始化。
        markers = {row[0] for row in spool.db.execute("SELECT key FROM meta")}
        self.assertIn('reader-initialized:newbie', markers)

    def test_discovery_failure_is_recorded_but_keeps_collecting(self):
        def boom():
            raise SourceUnavailable('fixture')
        loop, _, reader, _, reported = self.build(boom)
        self.assertEqual(loop.step(), 'ready')
        self.assertEqual(reader.polls, 1)
        self.assertEqual(reported, [])
        self.assertEqual(loop.health('ready')['discoveryError'], 'discovery-unavailable')

    def test_discovery_runs_on_an_interval_not_every_tick(self):
        calls = []
        loop, _, _, _, _ = self.build(lambda: calls.append(1) or [])
        for _ in range(3):
            loop.step()
        self.assertEqual(len(calls), 1)


if __name__ == '__main__':
    unittest.main()

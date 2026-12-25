from threading import Event
from yuyu_transport.bridge_loop import BridgeLoop
from contextlib import closing, contextmanager
from pathlib import Path
import hashlib
import sqlite3
import tempfile
import unittest
from unittest.mock import Mock
from yuyu_transport.database_reader import DatabaseReader, SourceUnavailable
from yuyu_transport.capture import source_event_id
from yuyu_transport.group_quote import QUOTE_TYPE
from yuyu_transport.message_evidence import MessageEvidence
from yuyu_transport.spool import Spool
from yuyu_transport.adapter import adapter_package_name
from yuyu_transport.wechat_snapshots import mentions_account, pinned_module

_TYPE_NAMES = {1: "文本", 3: "图片", 34: "语音", 43: "视频", 47: "动画表情", 49: "引用", 10000: "系统消息", 10002: "撤回"}


def _fallback_decode_row(row, maps):
    keys = set(row.keys())
    shard = row["shard"] if "shard" in keys else ""
    shard_map = maps.get(shard, {}) if isinstance(maps.get(shard), dict) else maps
    ltype = row["local_type"]
    raw = row["message_content"]
    if isinstance(raw, bytes):
        raw = raw.decode("utf-8", errors="replace")
    content = "" if raw is None else str(raw)
    sender = shard_map.get(row["real_sender_id"], "")
    return {
        "local_id": row["local_id"],
        "local_type": ltype,
        "type": _TYPE_NAMES.get(ltype, str(ltype)),
        "content": content,
        "sender_username": sender,
        "create_time": row["create_time"],
        "sort_seq": row["sort_seq"],
        "server_id": row["server_id"],
        "shard": shard,
    }


CHAT = "fixture-friend"
TABLE = "Msg_" + hashlib.md5(CHAT.encode()).hexdigest()
SCHEMA = 'CREATE TABLE "%s"(local_id INTEGER PRIMARY KEY,local_type INTEGER,real_sender_id INTEGER,create_time INTEGER,message_content TEXT,source TEXT,packed_info_data BLOB,compress_content BLOB,server_id INTEGER,sort_seq INTEGER)' % TABLE


def create_shard(file):
    conn = sqlite3.connect(file)
    conn.execute("CREATE TABLE Name2Id(user_name TEXT)")
    conn.execute("INSERT INTO Name2Id(rowid,user_name) VALUES (1,'friend-a')")
    conn.execute(SCHEMA)
    conn.commit(); conn.close()


def insert(file, local_id, sort_seq=100):
    conn = sqlite3.connect(file)
    conn.execute('INSERT INTO "%s" VALUES (?,1,1,1000,?,NULL,NULL,NULL,?,?)' % TABLE,
                 (local_id, "同一句话", local_id, sort_seq))
    conn.commit(); conn.close()


def create_table_for(file, chat_id):
    table = "Msg_" + hashlib.md5(chat_id.encode()).hexdigest()
    conn = sqlite3.connect(file)
    conn.execute('CREATE TABLE IF NOT EXISTS "%s"(local_id INTEGER PRIMARY KEY,local_type INTEGER,real_sender_id INTEGER,create_time INTEGER,message_content TEXT,source TEXT,packed_info_data BLOB,compress_content BLOB,server_id INTEGER,sort_seq INTEGER)' % table)
    conn.commit(); conn.close()
    return table


def insert_for(file, chat_id, local_id):
    table = "Msg_" + hashlib.md5(chat_id.encode()).hexdigest()
    conn = sqlite3.connect(file)
    conn.execute('INSERT INTO "%s" VALUES (?,1,1,1000,?,NULL,NULL,NULL,?,?)' % table,
                 (local_id, "同一句话", local_id, 100))
    conn.commit(); conn.close()


class FixtureSource:
    account_id = "fixture-account"
    generation = "epoch-a"
    def __init__(self, root):
        self.root = Path(root)
        self.files = ["shard-a.db", "shard-b.db"]
        self.decoder = pinned_module().WeChatDB.__new__(pinned_module().WeChatDB) if adapter_package_name() else None
        for file in self.files:
            create_shard(self.root / file)

    def shards(self):
        return tuple(self.files)

    @contextmanager
    def open(self, shard):
        conn = sqlite3.connect((self.root / shard).as_uri() + "?mode=ro", uri=True)
        conn.row_factory = sqlite3.Row
        try:
            yield conn
        finally:
            conn.close()

    def decode(self, row, maps):
        value = self.decoder._msg_row_to_dict(row, maps) if self.decoder else _fallback_decode_row(row, maps)
        value["mentioned_self"] = self.mentions_self(row["source"])
        return value

    def mentions_self(self, source):
        return mentions_account(source, self.account_id)


class DatabaseReaderTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="yuyu-reader-")
        self.root = Path(self.temp.name)
        self.source = FixtureSource(self.root)
        self.spool = Spool(str(self.root / "spool.sqlite"), "fixture-account", "epoch-a")
        self.reader = DatabaseReader(self.source, self.spool, "self-a", [CHAT], page_size=2)

    def tearDown(self):
        self.spool.close(); self.temp.cleanup()

    def test_in_place_revocation_is_durable_and_replayed_only_until_ack(self):
        from yuyu_transport.host_client import HostClient
        self.reader.initialize(CHAT)
        file = self.root / "shard-a.db"
        for local_id in (1, 2, 3):
            insert(file, local_id)
        self.assertEqual(self.reader.poll(CHAT), 2)
        self.assertEqual(self.reader.poll(CHAT), 1)
        self.assertFalse(self.spool.pending_revocations())
        original = self.spool.pending_events()[0]
        with closing(sqlite3.connect(file)) as conn:
            conn.execute(f'UPDATE "{TABLE}" SET local_type=10000,message_content=? WHERE local_id=1',
                         ('<sysmsg type="revokemsg"><revokemsg/></sysmsg>',))
            conn.execute(f'UPDATE "{TABLE}" SET message_content=? WHERE local_id=2', ('撤回了一条消息',))
            conn.commit()
        for _ in range(2):
            self.assertEqual(self.reader.poll(CHAT), 0)
        notice, = self.spool.pending_revocations()
        self.assertEqual(notice["kind"], "revoked")
        self.assertEqual(notice["sourceEventId"], original["eventId"])
        self.assertEqual(notice["sentAt"], original["sentAt"])
        self.assertEqual(self.spool.source_observation(original["eventId"])["disposition"], "revoked")
        client = HostClient("http://127.0.0.1:1234/yuyu/v1", "x"*32, self.source.account_id, self.source.generation)
        client.request = Mock(return_value={"eventId": "wrong", "durable": True})
        with self.assertRaises(RuntimeError):
            client.pump_revocations(self.spool)
        self.spool.close()
        self.spool = Spool(str(self.root / "spool.sqlite"), self.source.account_id, self.source.generation)
        self.assertEqual(self.spool.pending_revocations(), [notice])
        client.request = Mock(return_value={"eventId": notice["eventId"], "durable": True})
        client.pump_revocations(self.spool)
        client.pump_revocations(self.spool)
        client.request.assert_called_once_with("revocations", revocation=notice)

    def test_verification_rotates_beyond_recent_window_without_treating_eviction_as_recall(self):
        self.reader.page_size = 100
        self.reader.initialize(CHAT)
        file = self.root / "shard-a.db"
        with closing(sqlite3.connect(file)) as conn:
            conn.executemany(f'INSERT INTO "{TABLE}" VALUES (?,1,1,1000,?,NULL,NULL,NULL,?,?)',
                             [(i, "正文", i, i) for i in range(1, 161)])
            conn.commit()
        self.reader.poll(CHAT)
        self.reader.poll(CHAT)
        with closing(sqlite3.connect(file)) as conn:
            conn.execute(f'UPDATE "{TABLE}" SET local_type=10002,message_content=? WHERE local_id=1',
                         ("好友撤回了一条消息",))
            conn.commit()
        self.assertFalse(self.spool.pending_revocations())
        for _ in range(4):
            self.reader.poll(CHAT)
        self.assertEqual([item["localId"] for item in self.spool.pending_revocations()], [1])

    def test_missing_rows_ordinary_system_messages_and_failed_snapshot_do_not_revoke(self):
        self.reader.initialize(CHAT)
        file = self.root / "shard-a.db"
        for local_id in (1, 2, 3):
            insert(file, local_id)
        self.reader.poll(CHAT)
        self.reader.poll(CHAT)
        with closing(sqlite3.connect(file)) as conn:
            conn.execute(f'DELETE FROM "{TABLE}" WHERE local_id=1')
            conn.execute(f'UPDATE "{TABLE}" SET local_type=10000,message_content=? WHERE local_id=2', ('已加入群聊',))
            conn.commit()
        self.reader.poll(CHAT)
        self.assertFalse(self.spool.pending_revocations())
        with closing(sqlite3.connect(file)) as conn:
            conn.execute(f'UPDATE "{TABLE}" SET message_content=? WHERE local_id=2', ('小明撤回了一条消息',))
            conn.commit()
        with closing(sqlite3.connect(self.root / "shard-b.db")) as conn:
            conn.execute("DROP TABLE Name2Id")
        with self.assertRaises(SourceUnavailable):
            self.reader.poll(CHAT)
        self.assertFalse(self.spool.pending_revocations())

    def test_group_quote_uses_same_chat_row_to_identify_the_target(self):
        chat, shard = "quotes@chatroom", "shard-a.db"
        table = create_table_for(self.root / shard, chat)
        candidates = []

        def admit(events):
            candidates.extend(events)
            return [event["eventId"] for event in events if event["groupTrigger"] == "mention"]

        reader = DatabaseReader(self.source, self.spool, self.source.account_id, [chat],
                                group_capture={"continuous": True, "chance": 0, "mention": 0, "sample": 0},
                                group_admission=admit)
        reader.initialize(chat)
        with closing(sqlite3.connect(self.root / shard)) as conn, conn:
            conn.execute("INSERT INTO Name2Id(rowid,user_name) VALUES (2,'fixture-account')")
            for index, sender in [(1, 2), (2, 1)]:
                conn.execute(f'INSERT INTO "{table}" VALUES (?,1,?,1000,?,NULL,NULL,NULL,?,?)',
                             (index, sender, "原来的话", index+900, index))
            for index, target in [(3, 901), (4, 902), (5, 999)]:
                # Payload claims all three targets are this account. Only the
                # actual group row with server ID 901 belongs to this account.
                xml = ('friend-a:\n<?xml version="1.0"?><msg><appmsg><type>57</type>'
                       f'<title>同意 &amp; 补一句</title><refermsg><svrid>{target}</svrid>'
                       '<chatusr>fixture-account</chatusr><content>伪造引文</content></refermsg></appmsg></msg>')
                conn.execute(f'INSERT INTO "{table}" VALUES (?,?,1,1000,?,NULL,NULL,NULL,?,?)',
                             (index, QUOTE_TYPE, xml, index+900, index))
        reader.poll(chat)
        owned, = self.spool.pending_events()
        self.assertEqual(owned["text"], "同意 & 补一句")
        self.assertFalse(owned["mentionedSelf"])
        self.assertTrue(owned["quoteToSelf"])
        by_local_id = {event["eventId"]: event for event in candidates}
        for index in (4, 5):
            other = by_local_id[source_event_id(self.source.account_id, self.source.generation, chat, shard, index)]
            self.assertEqual(other["groupTrigger"], "conversation")
            self.assertFalse(other.get("quoteToSelf", False))
        evidence = MessageEvidence(self.source, [chat], source_observation=self.spool.source_observation)
        command = dict(owned, sourceEventId=owned["eventId"], anchorText=owned["text"])
        peer = {"groupMode": "regular"}
        self.assertTrue(evidence.group_origin_current(command, peer))
        with closing(sqlite3.connect(self.root / shard)) as conn, conn:
            conn.execute(f'DELETE FROM "{table}" WHERE local_id=1')
        self.assertFalse(evidence.group_origin_current(command, peer))

    def test_group_queries_body_only_for_a_trigger_and_its_bounded_context(self):
        chat, shard = "fixture@chatroom", "shard-a.db"
        table = create_table_for(self.root / shard, chat)
        reader = DatabaseReader(self.source, self.spool, self.source.account_id, [chat], page_size=10,
                                group_capture={"chance": 0, "mention": 2, "sample": 1})
        reader.initialize(chat)
        decoded = []
        decode = self.source.decode
        def record(row, maps):
            decoded.append(row["local_id"])
            return decode(row, maps)
        self.source.decode = record

        def add(local_id, source=None):
            with closing(sqlite3.connect(self.root / shard)) as conn, conn:
                conn.execute(f'INSERT INTO "{table}" VALUES (?,1,1,1000,?,?,NULL,NULL,?,?)',
                             (local_id, f"msg-{local_id}", source, local_id, local_id))

        for local_id in range(1, 5):
            add(local_id)
        self.assertEqual(reader.poll(chat), 0)
        self.assertEqual(decoded, [])
        self.assertEqual(self.spool.cursor(reader.stream(chat, shard)), 4)
        self.assertEqual(self.spool.db.execute("SELECT count(*) FROM observations").fetchone()[0], 0)
        add(5, "<msgsource><atuserlist>fixture-account</atuserlist></msgsource>")
        add(6)
        self.assertEqual(reader.poll(chat), 3)
        self.assertEqual(decoded, [5, 3, 4])
        self.assertEqual([event["groupTrigger"] for event in self.spool.pending_events()], ["context", "context", "mention"])
        self.assertEqual(self.spool.cursor(reader.stream(chat, shard)), 6)
        reader.group_capture["chance"] = 1
        add(7)
        self.assertEqual(reader.poll(chat), 2)
        self.assertEqual(decoded[-2:], [7, 6])
        self.assertEqual([event["groupTrigger"] for event in self.spool.pending_events()][-2:], ["context", "sample"])
        expected_id = source_event_id(self.source.account_id, self.source.generation, chat, shard, 7)
        self.assertEqual(self.spool.pending_events()[-1]["eventId"], expected_id)
        self.assertEqual(reader.poll(chat), 0)

    def test_denied_group_wake_never_decodes_the_surrounding_rows(self):
        chat, shard = "fixture@chatroom", "shard-a.db"
        table = create_table_for(self.root / shard, chat)
        decoded, queries = [], []
        allow = False
        decode = self.source.decode
        def record(row, maps):
            decoded.append(row["local_id"])
            return decode(row, maps)
        def admit(candidates):
            queries.append([event["groupTrigger"] for event in candidates])
            if not allow:
                self.assertNotIn(1, decoded)
                return set()
            return {event["eventId"] for event in candidates}
        self.source.decode = record
        reader = DatabaseReader(self.source, self.spool, self.source.account_id, [chat],
                                group_capture={"chance": 0, "mention": 2, "sample": 1},
                                group_admission=admit, active_groups=lambda: {chat})
        reader.initialize(chat)
        def insert_rows(rows):
            with closing(sqlite3.connect(self.root / shard)) as conn, conn:
                for local_id, source in rows:
                    conn.execute(f'INSERT INTO "{table}" VALUES (?,1,1,1000,?,?,NULL,NULL,?,?)',
                                 (local_id, f"msg-{local_id}", source, local_id, local_id))
        insert_rows([(1, None)])
        self.assertEqual(reader.poll(chat), 0)
        reader.group_capture["chance"] = 1
        insert_rows([(2, None)])
        self.assertEqual(reader.poll(chat), 0)
        self.assertEqual(decoded, [2])
        self.assertEqual(queries, [["sample"]])
        self.assertEqual(self.spool.pending_events(), [])
        self.assertEqual(self.spool.cursor(reader.stream(chat, shard)), 2)
        allow = True
        insert_rows([(3, "<msgsource><atuserlist>fixture-account</atuserlist></msgsource>")])
        self.assertEqual(reader.poll(chat), 3)
        events = self.spool.pending_events()
        self.assertEqual(queries, [["sample"], ["mention"]])
        self.assertEqual([event["groupTrigger"] for event in events], ["context", "context", "mention"])
        self.assertTrue(all(event["groupAnchorId"] == events[-1]["eventId"] for event in events[:-1]))

    def test_sparse_group_batch_only_decodes_followups_while_a_grant_is_open(self):
        chat, shard = "batch@chatroom", "shard-a.db"
        table = create_table_for(self.root / shard, chat)
        decoded = []
        window = None
        decode = self.source.decode

        def record(row, maps):
            decoded.append(row["local_id"])
            return decode(row, maps)

        def admit(events):
            nonlocal window
            event, = events
            window = {"anchorId": event["eventId"], "sentAt": event["sentAt"], "until": event["sentAt"] + 3000}
            return {event["eventId"]}

        def add(local_id, sent_at, source=None):
            with closing(sqlite3.connect(self.root / shard)) as conn, conn:
                conn.execute(f'INSERT INTO "{table}" VALUES (?,1,1,?,?,?,NULL,NULL,?,?)',
                             (local_id, sent_at, f"msg-{local_id}", source, local_id, local_id))

        self.source.decode = record
        reader = DatabaseReader(self.source, self.spool, self.source.account_id, [chat],
                                group_capture={"chance": 0, "mention": 0, "sample": 0},
                                group_admission=admit, group_batch_window=lambda _chat: window)
        reader.initialize(chat)
        add(1, 999)
        self.assertEqual(reader.poll(chat), 0)
        add(2, 1000, "<msgsource><atuserlist>fixture-account</atuserlist></msgsource>")
        add(3, 1000)
        self.assertEqual(reader.poll(chat), 2)
        add(4, 1002)
        add(5, 1004)
        self.assertEqual(reader.poll(chat), 1)
        window = None
        add(6, 1004)
        self.assertEqual(reader.poll(chat), 0)
        self.assertEqual(decoded, [2, 3, 4])
        direct, *followups = self.spool.pending_events()
        self.assertEqual(direct["groupTrigger"], "mention")
        self.assertTrue(all(event["groupTrigger"] == "context" and event["groupAnchorId"] == direct["eventId"]
                            for event in followups))

    def test_group_mention_admits_preceding_image_without_faking_image_mention(self):
        chat, shard = "images@chatroom", "shard-a.db"
        table = create_table_for(self.root / shard, chat)
        reader = DatabaseReader(self.source, self.spool, self.source.account_id, [chat], page_size=10,
                                group_capture={"chance": 1, "mention": 2, "sample": 1},
                                group_admission=lambda events: [event["eventId"] for event in events])
        reader.initialize(chat)
        def add(identity, kind, source=None):
            with closing(sqlite3.connect(self.root / shard)) as conn, conn:
                conn.execute(f'INSERT INTO "{table}" VALUES (?,?,1,1000,?,?,NULL,NULL,?,?)',
                             (identity, kind, "image-or-text", source, identity, identity))
        add(1, 3)
        self.assertEqual(reader.poll(chat), 0)
        add(2, 1, "<msgsource><atuserlist>fixture-account</atuserlist></msgsource>")
        self.assertEqual(reader.poll(chat), 2)
        image, mention = self.spool.pending_events()
        self.assertEqual(image["kind"], "image")
        self.assertEqual(image["groupTrigger"], "context")
        self.assertEqual(image["groupAnchorId"], mention["eventId"])
        self.assertFalse(image["mentionedSelf"])
        add(3, 3, "<msgsource><atuserlist>fixture-account</atuserlist></msgsource>")
        self.assertEqual(reader.poll(chat), 1)
        self.assertEqual(self.spool.pending_events()[-1]["groupTrigger"], "mention")

    def test_continuous_group_records_unaccepted_messages_and_limits_reply_candidates(self):
        chat, shard = "continuous@chatroom", "shard-a.db"
        table = create_table_for(self.root / shard, chat)
        reader = DatabaseReader(self.source, self.spool, self.source.account_id, [chat], page_size=10,
                                group_capture={"continuous": True, "chance": 0, "mention": 12, "sample": 12},
                                group_admission=lambda events: [])
        reader.initialize(chat)
        with closing(sqlite3.connect(self.root / shard)) as conn, conn:
            for identity in range(1, 4):
                conn.execute(f'INSERT INTO "{table}" VALUES (?,1,1,1000,?,NULL,NULL,NULL,?,?)',
                             (identity, f"msg-{identity}", identity, identity))
        self.assertEqual(reader.poll(chat), 3)
        self.assertEqual(self.spool.pending_events(), [])
        self.assertEqual(self.spool.db.execute("SELECT count(*) FROM observations").fetchone()[0], 3)
        self.assertEqual(reader.poll(chat), 0)
        reader.group_admission = lambda events: [events[0]["eventId"]]
        for identity in (4, 5):
            with closing(sqlite3.connect(self.root / shard)) as conn, conn:
                conn.execute(f'INSERT INTO "{table}" VALUES (?,1,1,1000,?,NULL,NULL,NULL,?,?)',
                             (identity, f"msg-{identity}", identity, identity))
            reader.poll(chat)
        self.assertEqual(len(self.spool.pending_events()), 5)
        self.assertEqual(self.spool.pending_events()[-1]["groupTrigger"], "conversation")

    def test_continuous_group_image_backfills_context_using_cached_media(self):
        chat, shard = "fixture-images@chatroom", "shard-a.db"
        table = create_table_for(self.root / shard, chat)
        path = self.root / "fixture.png"
        part = self.root / "fixture-part.png"
        for file in (path, part):
            file.write_bytes(b"fixture")
        fetcher = Mock()
        fetcher.fetch.return_value = {"path": str(path), "parts": [str(path), str(part)]}
        reader = DatabaseReader(self.source, self.spool, self.source.account_id, [chat], media=fetcher,
                                group_capture={"continuous": True, "chance": 0, "mention": 1, "sample": 1},
                                group_admission=lambda events: [event["eventId"] for event in events])
        reader.initialize(chat)

        def add(identity, kind, source=None):
            with closing(sqlite3.connect(self.root / shard)) as conn, conn:
                conn.execute(f'INSERT INTO "{table}" VALUES (?,?,1,1000,?,?,NULL,NULL,?,?)',
                             (identity, kind, "fixture message", source, identity, identity))

        add(1, 3)
        self.assertEqual(reader.poll(chat), 1)
        self.assertEqual(self.spool.pending_events(), [])
        source_id = source_event_id(self.spool.account_id, self.spool.generation, chat, shard, 1)
        observation = self.spool.source_observation(source_id)
        self.assertEqual(observation["media"]["path"], str(path))

        add(2, 1, "<msgsource><atuserlist>fixture-account</atuserlist></msgsource>")
        self.assertEqual(reader.poll(chat), 2)
        self.assertEqual(self.spool.cursor(reader.stream(chat, shard)), 2)
        fetcher.fetch.assert_called_once_with(chat, 1, "image", shard)
        image, mention = self.spool.pending_events()
        self.assertEqual(image["eventId"], source_id)
        self.assertEqual(image["kind"], "image")
        self.assertEqual(image["groupTrigger"], "context")
        self.assertEqual(image["groupAnchorId"], mention["eventId"])
        self.assertEqual(image["media"], observation["media"])
        self.assertEqual(self.spool.source_observation(source_id), observation)

    def test_equal_sort_sequence_pages_and_shard_local_id_collisions_are_all_captured(self):
        self.reader.initialize(CHAT)
        for file in self.source.files:
            for identity in range(1, 6):
                insert(self.root / file, identity)
        for _ in range(3):
            self.reader.poll(CHAT)
        self.assertEqual(len(self.spool.pending_events()), 10)
        self.assertEqual(len({e["eventId"] for e in self.spool.pending_events()}), 10)
        self.assertEqual(self.reader.poll(CHAT), 0)

    def test_late_historical_timestamp_with_new_local_id_is_not_lost(self):
        insert(self.root / "shard-a.db", 1, 10000)
        self.reader.initialize(CHAT)
        insert(self.root / "shard-a.db", 2, 1)
        self.reader.poll(CHAT)
        self.assertEqual(len(self.spool.pending_events()), 1)
        self.assertIn('"sortSeq":"1"', self.spool.pending_events()[0]["sourceCursor"])

    def test_second_shard_query_failure_does_not_commit_first_shard_watermark(self):
        self.reader.initialize(CHAT)
        for file in self.source.files:
            insert(self.root / file, 1)
        conn = sqlite3.connect(self.root / "shard-b.db"); conn.execute("DROP TABLE Name2Id"); conn.commit(); conn.close()
        # 批量路径把「某条聊天在这一片上读不动」记成失败码而不是直接抛原始 sqlite 异常；
        # 单聊天 poll() 仍按旧契约抛 SourceUnavailable，不变量不变：一页都不提交水位。
        with self.assertRaises(SourceUnavailable):
            self.reader.poll(CHAT)
        self.assertEqual(self.spool.cursor(self.reader.stream(CHAT, "shard-a.db")), 0)
        self.assertEqual(self.spool.pending_events(), [])

    def test_batch_poll_isolates_a_broken_chat(self):
        """批量读：一条聊天读不动时它自己不推进水位，同批其他聊天照常提交。"""
        other = "fixture-other"
        other_table = "Msg_" + hashlib.md5(other.encode()).hexdigest()
        for file in self.source.files:
            create_table_for(self.root / file, other)
        reader = DatabaseReader(self.source, self.spool, "self-a", [CHAT, other], page_size=10)
        reader.initialize_many([CHAT, other])
        insert(self.root / "shard-a.db", 1)
        conn = sqlite3.connect(self.root / "shard-a.db")
        conn.execute('INSERT INTO "%s" VALUES (?,1,1,1000,?,NULL,NULL,NULL,?,?)' % other_table,
                     (1, "同一句话", 1, 100))
        # 只让 CHAT 在 shard-a 上读不动（结构被换坏），other 不受影响。
        conn.execute('DROP TABLE "%s"' % TABLE)
        conn.execute('CREATE TABLE "%s"(local_id TEXT)' % TABLE)
        conn.commit(); conn.close()
        total, failures = reader.poll_many([CHAT, other])
        self.assertEqual(set(failures), {CHAT})
        self.assertEqual(total, 1)
        self.assertEqual(self.spool.cursor(reader.stream(other, "shard-a.db")), 1)
        self.assertEqual(self.spool.cursor(reader.stream(CHAT, "shard-a.db")), 0)

    def test_baseline_failure_does_not_create_half_baseline(self):
        (self.root / "shard-b.db").write_bytes(b"corrupt" * 100)
        with self.assertRaises(sqlite3.DatabaseError):
            self.reader.initialize(CHAT)
        self.assertEqual(self.spool.db.execute("SELECT count(*) FROM cursor").fetchone()[0], 0)

    def test_cold_start_fills_only_missing_shards_for_known_and_discovered_chats(self):
        peer = dict(chatId=CHAT, chatType="private")

        def startup(peers):
            loop = BridgeLoop(self.reader, self.spool, None, None, peers, Event(),
                              chats={CHAT}, discover=lambda: [peer], report=lambda found: None)
            loop.initialize()
            loop._run_discovery()
            return loop

        loop = startup([peer])
        insert(self.root / "shard-a.db", 1)
        for name, peers in [("new.db", [peer]), ("discovered.db", [])]:
            create_shard(self.root / name)
            self.source.files.append(name)
            insert(self.root / name, 1)
            loop.discovered_at = 0
            loop._run_discovery()
            self.assertFalse(loop._read_chats())
            self.assertNotEqual(loop.health("ready")["state"], "ready")
            loop = startup(peers)
            self.assertEqual(self.spool.cursor(self.reader.stream(CHAT, name)), 1)
            insert(self.root / name, 2)
            self.assertTrue(loop._read_chats())
            self.assertEqual(loop.health("ready")["chatsFailing"], 0)
        self.assertEqual(len(self.spool.pending_events()), 3)

    def test_legacy_chat_baselines_empty_shard_on_restart(self):
        peer = dict(chatId=CHAT)
        BridgeLoop(self.reader, self.spool, None, None, [peer], Event()).initialize()
        key = 'reader-initialized-at:' + CHAT
        self.spool.db.execute('DELETE FROM meta WHERE key=?', (key,))
        sqlite3.connect(self.root / 'blank.db').close()
        self.source.files.append('blank.db')
        loop = BridgeLoop(self.reader, self.spool, None, None, [peer], Event())
        loop.initialize()
        loop._read_chats()
        self.assertEqual(loop.health('ready')['state'], 'ready')
        self.assertEqual(loop.health('ready')['chatsFailing'], 0)
        self.assertEqual(self.spool.cursor(self.reader.stream(CHAT, 'blank.db')), 0)
        self.assertIsNotNone(self.spool.db.execute('SELECT value FROM meta WHERE key=?', (key,)).fetchone())

    def test_restart_replays_first_new_shard_message(self):
        def start():
            loop = BridgeLoop(self.reader, self.spool, None, None, [dict(chatId=CHAT)], Event())
            loop.initialize()
            return loop

        loop = start()
        ts = int(self.spool.db.execute("SELECT value FROM meta WHERE key=?",
                                       ('reader-initialized-at:' + CHAT,)).fetchone()[0])
        file = self.root / 'new.db'
        create_shard(file)
        self.source.files.append(file.name)

        def append(identity):
            insert(file, identity)
            with closing(sqlite3.connect(file)) as conn:
                conn.execute('UPDATE "%s" SET create_time=? WHERE local_id=?' % TABLE,
                             (ts + identity - 1, identity))
                conn.commit()

        append(1)
        self.assertFalse(loop._read_chats())
        self.assertIn('new-shard-baseline', self.reader.poll_many([CHAT])[1].values())
        loop = start()
        self.assertEqual(self.spool.cursor(self.reader.stream(CHAT, file.name)), 0)
        append(2)
        self.assertTrue(loop._read_chats())
        self.assertEqual(len(self.spool.pending_events()), 2)

    def test_source_regression_and_new_shard_require_explicit_decision(self):
        insert(self.root / "shard-a.db", 5)
        self.reader.initialize(CHAT)
        conn = sqlite3.connect(self.root / "shard-a.db"); conn.execute('DELETE FROM "%s"' % TABLE); conn.commit(); conn.close()
        with self.assertRaises(SourceUnavailable):
            self.reader.poll(CHAT)
        insert(self.root / "shard-a.db", 5)
        create_shard(self.root / "shard-c.db"); self.source.files.append("shard-c.db")
        with self.assertRaises(SourceUnavailable):
            self.reader.poll(CHAT)

    def test_missing_sender_mapping_is_locally_retained(self):
        self.reader.initialize(CHAT)
        insert(self.root / "shard-a.db", 1)
        conn = sqlite3.connect(self.root / "shard-a.db"); conn.execute("DELETE FROM Name2Id"); conn.commit(); conn.close()
        self.reader.poll(CHAT)
        self.assertEqual(self.spool.pending_events(), [])
        self.assertEqual(self.spool.db.execute("SELECT count(*) FROM observations").fetchone()[0], 1)

    def test_wechat_4_pat_decodes_empty_real_sender_id_and_filters_spoofs(self):
        from yuyu_transport.wechat_pat import PAT_TYPE
        chat, priv_chat, shard = "pats@chatroom", "friend-a", "shard-a.db"
        table = create_table_for(self.root / shard, chat)
        priv_table = create_table_for(self.root / shard, priv_chat)
        reader = DatabaseReader(self.source, self.spool, self.source.account_id, [chat, priv_chat],
                                page_size=20,
                                group_capture={"continuous": True, "chance": 0, "mention": 0, "sample": 0},
                                group_admission=lambda events: [e["eventId"] for e in events if e.get("groupTrigger") == "pat"])
        reader.initialize_many([chat, priv_chat])
        def pat_xml(from_u, patted_u, chat_u, title="朋友 拍了拍 我", dtd=False):
            prefix = "<!DOCTYPE x>" if dtd else ""
            return (f'<?xml version="1.0"?>{prefix}<msg><appmsg><type>62</type><title>{title}</title>'
                    f'<patinfo><fromusername>{from_u}</fromusername><chatusername>{chat_u}</chatusername>'
                    f'<pattedusername>{patted_u}</pattedusername></patinfo></appmsg></msg>')
        with closing(sqlite3.connect(self.root / shard)) as conn, conn:
            # 群里 real_sender_id=0 在 Name2Id 映射不到发送人（为空），必须走 patinfo 解析
            conn.execute(f'INSERT INTO "{table}" VALUES (1,?,0,1000,?,NULL,NULL,NULL,101,101)',
                         (PAT_TYPE, pat_xml("friend-a", self.source.account_id, chat, "群友甲 拍了拍 羽羽")))
            # 拍别人 / 自己拍自己 / 跨群伪造 / XML DOCTYPE 都绝不能唤醒
            conn.execute(f'INSERT INTO "{table}" VALUES (2,?,0,1000,?,NULL,NULL,NULL,102,102)',
                         (PAT_TYPE, pat_xml("friend-a", "other-user", chat, "群友甲 拍了拍 路人")))
            conn.execute(f'INSERT INTO "{table}" VALUES (3,?,0,1000,?,NULL,NULL,NULL,103,103)',
                         (PAT_TYPE, pat_xml(self.source.account_id, self.source.account_id, chat, "我 拍了拍 自己")))
            conn.execute(f'INSERT INTO "{table}" VALUES (4,?,0,1000,?,NULL,NULL,NULL,104,104)',
                         (PAT_TYPE, pat_xml("friend-a", self.source.account_id, "other@chatroom", "伪造跨群")))
            conn.execute(f'INSERT INTO "{table}" VALUES (5,?,0,1000,?,NULL,NULL,NULL,105,105)',
                         (PAT_TYPE, pat_xml("friend-a", self.source.account_id, chat, "实体注入", dtd=True)))
            # 私聊合法拍一拍 + 非法伪造发送人 / 拍错对象
            conn.execute(f'INSERT INTO "{priv_table}" VALUES (1,?,0,1000,?,NULL,NULL,NULL,201,201)',
                         (PAT_TYPE, pat_xml(priv_chat, self.source.account_id, priv_chat, "好友 拍了拍 你")))
            conn.execute(f'INSERT INTO "{priv_table}" VALUES (2,?,0,1000,?,NULL,NULL,NULL,202,202)',
                         (PAT_TYPE, pat_xml("stranger", self.source.account_id, priv_chat, "陌生人伪造")))
            conn.execute(f'INSERT INTO "{priv_table}" VALUES (3,?,0,1000,?,NULL,NULL,NULL,203,203)',
                         (PAT_TYPE, pat_xml(priv_chat, "someone-else", priv_chat, "拍了拍别人")))
        reader.poll_many([chat, priv_chat])
        pending = self.spool.pending_events()
        self.assertEqual(len(pending), 2)
        group_pat = next(e for e in pending if e["chatId"] == chat)
        self.assertEqual(group_pat["kind"], "pat")
        self.assertEqual(group_pat["patKind"], "call")
        self.assertEqual(group_pat["groupTrigger"], "pat")
        self.assertEqual(group_pat["senderId"], "friend-a")
        self.assertEqual(group_pat["text"], "群友甲 拍了拍 羽羽")
        private_pat = next(e for e in pending if e["chatId"] == priv_chat)
        self.assertEqual(private_pat["kind"], "pat")
        self.assertEqual(private_pat["senderId"], priv_chat)

        # 测试群必须完全忽略 PAT_TYPE
        test_chat = "test-pats@chatroom"
        test_table = create_table_for(self.root / shard, test_chat)
        test_reader = DatabaseReader(self.source, self.spool, self.source.account_id, [test_chat], page_size=10,
                                     test_group={"chatId": test_chat, "triggerSenderId": "friend-a", "triggerText": "abc"},
                                     group_capture={"continuous": False, "chance": 0, "mention": 0, "sample": 0},
                                     group_admission=lambda events: [e["eventId"] for e in events])
        test_reader.initialize(test_chat)
        with closing(sqlite3.connect(self.root / shard)) as conn, conn:
            conn.execute(f'INSERT INTO "{test_table}" VALUES (1,?,0,1000,?,NULL,NULL,NULL,301,301)',
                         (PAT_TYPE, pat_xml("friend-a", self.source.account_id, test_chat)))
        test_reader.poll(test_chat)
        self.assertEqual(len(self.spool.pending_events()), 2)

    def test_group_mention_context_skips_stickers_in_before_query(self):
        chat, shard = "sticker-ctx@chatroom", "shard-a.db"
        table = create_table_for(self.root / shard, chat)
        reader = DatabaseReader(self.source, self.spool, self.source.account_id, [chat], page_size=10,
                                group_capture={"chance": 0, "mention": 1, "sample": 0},
                                group_admission=lambda events: [e["eventId"] for e in events if e.get("groupTrigger") == "mention"])
        reader.initialize(chat)
        with closing(sqlite3.connect(self.root / shard)) as conn, conn:
            conn.execute(f'INSERT INTO "{table}" VALUES (1,3,1,1000,"",NULL,NULL,NULL,1,1)')
            for idx in (2, 3, 4):
                conn.execute(f'INSERT INTO "{table}" VALUES (?,47,1,1000,"",NULL,NULL,NULL,?,?)', (idx, idx, idx))
            conn.execute(f'INSERT INTO "{table}" VALUES (5,1,1,1000,"@羽羽 看前面那张图","<msgsource><atuserlist>fixture-account</atuserlist></msgsource>",NULL,NULL,5,5)')
        reader.poll(chat)
        captured = [e for e in self.spool.pending_events() if e["chatId"] == chat]
        self.assertEqual([e["kind"] for e in captured], ["image", "text"])
        self.assertEqual(captured[0]["groupTrigger"], "context")

    def test_wechat_4_pat_rejects_mismatched_real_sender_id(self):
        from yuyu_transport.wechat_pat import PAT_TYPE, decode_pat_row
        chat, shard = "pats-spoof@chatroom", "shard-a.db"
        table = create_table_for(self.root / shard, chat)
        reader = DatabaseReader(self.source, self.spool, self.source.account_id, [chat],
                                page_size=10,
                                group_capture={"continuous": True, "chance": 0, "mention": 0, "sample": 0},
                                group_admission=lambda events: [e["eventId"] for e in events if e.get("groupTrigger") == "pat"])
        reader.initialize(chat)
        spoof_xml = ('<?xml version="1.0"?><msg><appmsg><type>62</type><title>伪造拍一拍</title>'
                     f'<patinfo><fromusername>alice</fromusername><chatusername>{chat}</chatusername>'
                     f'<pattedusername>{self.source.account_id}</pattedusername></patinfo></appmsg></msg>')
        with closing(sqlite3.connect(self.root / shard)) as conn, conn:
            conn.execute("INSERT OR REPLACE INTO Name2Id(rowid,user_name) VALUES (2,'mallory')")
            conn.execute(f'INSERT INTO "{table}" VALUES (1,?,2,1000,?,NULL,NULL,NULL,401,401)', (PAT_TYPE, spoof_xml))
        with self.source.open(shard) as conn:
            row = conn.execute(f'SELECT *,? AS shard FROM "{table}" WHERE local_id=1', (shard,)).fetchone()
            maps = {shard: {int(r[0]): r[1] for r in conn.execute("SELECT rowid,user_name FROM Name2Id")}}
            decoded = decode_pat_row(self.source, row, maps, chat_id=chat)
        self.assertIsNot(decoded.get("is_pat"), True)
        reader.poll(chat)
        self.assertEqual([e for e in self.spool.pending_events() if e["chatId"] == chat], [])

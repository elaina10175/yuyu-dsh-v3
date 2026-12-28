import json
import sqlite3
import tempfile
import unittest
from contextlib import contextmanager
from pathlib import Path

from yuyu_transport.discover import _group_members, _parse_room_display_names, discover_chats


def _varint(n):
    out = bytearray()
    while True:
        b = n & 0x7F
        n >>= 7
        if n:
            out.append(b | 0x80)
        else:
            out.append(b)
            return bytes(out)


def _varint_field(field_no, val):
    return _varint((field_no << 3) | 0) + _varint(val)


def _ld(field_no, data):
    return _varint((field_no << 3) | 2) + _varint(len(data)) + data


def _encode_room_ext(mapping):
    buf = bytearray()
    for uid, display in mapping.items():
        sub = _ld(1, uid.encode("utf-8")) + _ld(2, display.encode("utf-8"))
        buf.extend(_ld(1, sub))
    return bytes(buf)


class FakeSnapshotSource:
    def __init__(self, session_db_path, contact_db_path, account_id="wxid_self"):
        self.session_db_path = session_db_path
        self.contact_db_path = contact_db_path
        self.account_id = account_id

    @contextmanager
    def open_sessions(self):
        con = sqlite3.connect(self.session_db_path)
        try:
            yield con
        finally:
            con.close()

    @contextmanager
    def open_contacts(self):
        con = sqlite3.connect(self.contact_db_path)
        try:
            yield con
        finally:
            con.close()


class DiscoverTests(unittest.TestCase):
    def test_parse_room_display_names_decodes_protobuf_and_handles_corrupt_bytes(self):
        raw = _encode_room_ext({"wxid_a": "群内花名A", "wxid_b": "  群昵称  B  "})
        self.assertEqual(
            _parse_room_display_names(raw),
            {"wxid_a": "群内花名A", "wxid_b": "群昵称 B"},
        )
        self.assertEqual(_parse_room_display_names(b""), {})
        self.assertEqual(_parse_room_display_names(None), {})
        self.assertEqual(_parse_room_display_names(b"\x08"), {})
        self.assertEqual(_parse_room_display_names(b"\x0f"), {})
        self.assertEqual(_parse_room_display_names(b"\x12\x99\x01abc"), {})

    def test_discover_chats_collects_group_members_by_priority_without_wxid_leak(self):
        with tempfile.TemporaryDirectory() as tmp:
            sess_path = Path(tmp) / "session.db"
            contact_path = Path(tmp) / "contact.db"
            scon = sqlite3.connect(sess_path)
            scon.execute("CREATE TABLE SessionTable(username TEXT, is_hidden INTEGER, sort_timestamp INTEGER)")
            scon.executemany(
                "INSERT INTO SessionTable VALUES (?,?,?)",
                [
                    ("wxid_self", 0, 999),
                    ("filehelper", 0, 998),
                    ("10000000002@chatroom", 0, 500),
                    ("wxid_friend", 0, 400),
                ],
            )
            scon.commit()
            scon.close()

            ccon = sqlite3.connect(contact_path)
            ccon.execute("CREATE TABLE contact(id INTEGER PRIMARY KEY, username TEXT, nick_name TEXT, remark TEXT)")
            ccon.execute("CREATE TABLE chat_room(id INTEGER PRIMARY KEY, username TEXT, ext_buffer BLOB)")
            ccon.execute("CREATE TABLE chatroom_member(room_id INTEGER, member_id INTEGER)")
            ccon.executemany(
                "INSERT INTO contact VALUES (?,?,?,?)",
                [
                    (1, "10000000002@chatroom", "示例测试群", ""),
                    (2, "wxid_friend", "微信昵称", "备注名"),
                    (3, "wxid_room_nick", "全局昵称", "备注名C"),
                    (4, "wxid_nick_only", "只有昵称", ""),
                    (5, "wxid_unnamed", "", ""),
                ],
            )
            ext = _encode_room_ext({"wxid_room_nick": "群内花名A"})
            ccon.execute("INSERT INTO chat_room VALUES (1, '10000000002@chatroom', ?)", (ext,))
            ccon.executemany("INSERT INTO chatroom_member VALUES (?,?)", [(1, 3), (1, 2), (1, 4), (1, 5)])
            ccon.commit()
            ccon.close()

            chats = discover_chats(FakeSnapshotSource(sess_path, contact_path))
            self.assertEqual([c["chatId"] for c in chats], ["10000000002@chatroom", "wxid_friend"])
            group = chats[0]
            self.assertEqual(group["displayName"], "示例测试群")
            self.assertEqual(
                group["members"],
                {
                    "wxid_room_nick": "群内花名A",
                    "wxid_friend": "备注名",
                    "wxid_nick_only": "只有昵称",
                    "wxid_unnamed": "",
                },
            )
            self.assertEqual(chats[1]["displayName"], "备注名")
            self.assertNotIn("members", chats[1])

    def test_discover_chats_degrades_gracefully_without_chatroom_tables(self):
        with tempfile.TemporaryDirectory() as tmp:
            sess_path = Path(tmp) / "session.db"
            contact_path = Path(tmp) / "contact.db"
            scon = sqlite3.connect(sess_path)
            scon.execute("CREATE TABLE SessionTable(username TEXT, is_hidden INTEGER, sort_timestamp INTEGER)")
            scon.execute("INSERT INTO SessionTable VALUES ('100@chatroom', 0, 500)")
            scon.commit()
            scon.close()

            ccon = sqlite3.connect(contact_path)
            ccon.execute("CREATE TABLE contact(username TEXT, nick_name TEXT, remark TEXT)")
            ccon.execute("INSERT INTO contact VALUES ('100@chatroom', '测试群', '')")
            ccon.commit()
            ccon.close()

            chats = discover_chats(FakeSnapshotSource(sess_path, contact_path))
            self.assertEqual(chats, [{"chatId": "100@chatroom", "chatType": "group", "displayName": "测试群"}])

    def test_parse_room_display_names_handles_realistic_ext_buffer_fields(self):
        entry_named = (
            _ld(1, b"wxid_real1")
            + _ld(2, "小鱼".encode("utf-8"))
            + _varint_field(3, 1)
            + _ld(4, b"https://example.invalid/avatar")
        )
        entry_empty_sub2 = _ld(1, b"wxid_empty2") + _ld(2, b"") + _varint_field(3, 2)
        entry_no_sub2 = _ld(1, b"wxid_nosub2") + _ld(4, b"wxid_inviter")
        raw = (
            _ld(1, entry_named)
            + _varint_field(3, 42)
            + _ld(1, entry_empty_sub2)
            + _varint_field(4, 9)
            + _ld(1, entry_no_sub2)
            + _ld(5, b"meta-tail")
        )
        self.assertEqual(_parse_room_display_names(raw), {"wxid_real1": "小鱼"})

    def test_group_members_active_order_and_utf8_byte_budget(self):
        with tempfile.TemporaryDirectory() as tmp:
            sess_path = Path(tmp) / "session.db"
            contact_path = Path(tmp) / "contact.db"
            scon = sqlite3.connect(sess_path)
            scon.execute("CREATE TABLE SessionTable(username TEXT, is_hidden INTEGER, sort_timestamp INTEGER)")
            scon.executemany(
                "INSERT INTO SessionTable VALUES (?,?,?)",
                [
                    ("low@chatroom", 0, 100),
                    ("hot@chatroom", 0, 900),
                ],
            )
            scon.commit()
            scon.close()

            ccon = sqlite3.connect(contact_path)
            try:
                ccon.execute("CREATE TABLE contact(id INTEGER PRIMARY KEY, username TEXT, nick_name TEXT, remark TEXT)")
                ccon.execute("CREATE TABLE chat_room(id INTEGER PRIMARY KEY, username TEXT, ext_buffer BLOB)")
                ccon.execute("CREATE TABLE chatroom_member(room_id INTEGER, member_id INTEGER)")
                ccon.execute("INSERT INTO contact VALUES (1, 'low@chatroom', '低活跃群', '')")
                ccon.execute("INSERT INTO contact VALUES (2, 'hot@chatroom', '高活跃群', '')")
                # low@chatroom 的 room_id=1 更小，验证配额必须按 SessionTable 活跃顺序分给 hot@chatroom
                ccon.execute("INSERT INTO chat_room VALUES (1, 'low@chatroom', ?)", (b"",))
                ccon.execute("INSERT INTO chat_room VALUES (2, 'hot@chatroom', ?)", (b"",))
                cid = 10
                for idx in range(40):
                    ccon.execute("INSERT INTO contact VALUES (?,?,?,?)", (cid, f"wxid_hot_{idx:03d}", "活跃成员" * 8, ""))
                    ccon.execute("INSERT INTO chatroom_member VALUES (2, ?)", (cid,))
                    cid += 1
                for idx in range(40):
                    ccon.execute("INSERT INTO contact VALUES (?,?,?,?)", (cid, f"wxid_low_{idx:03d}", "旧群成员" * 8, ""))
                    ccon.execute("INSERT INTO chatroom_member VALUES (1, ?)", (cid,))
                    cid += 1
                ccon.commit()

                names = {
                    **{f"wxid_hot_{i:03d}": "活跃成员" * 8 for i in range(40)},
                    **{f"wxid_low_{i:03d}": "旧群成员" * 8 for i in range(40)},
                }
                scoped = _group_members(ccon, ["hot@chatroom", "low@chatroom"], names, max_total=50, max_bytes=360000)
                self.assertEqual(len(scoped["hot@chatroom"]), 40, "活跃顺序靠前的群应先拿满全部 40 名成员")
                self.assertEqual(len(scoped["low@chatroom"]), 10, "其余配额按排序给次活跃群")

                byte_capped = _group_members(ccon, ["hot@chatroom", "low@chatroom"], names, max_total=2000, max_bytes=4500)
                self.assertLessEqual(len(json.dumps(byte_capped, ensure_ascii=False).encode("utf-8")), 4500)
                self.assertEqual(list(byte_capped), ["hot@chatroom"])
            finally:
                ccon.close()

            # 整包 discover 输出严守 512KB HTTP 限制以下（默认预算 <= 450KB）
            big_sess = Path(tmp) / "big_session.db"
            big_contact = Path(tmp) / "big_contact.db"
            scon2 = sqlite3.connect(big_sess)
            scon2.execute("CREATE TABLE SessionTable(username TEXT, is_hidden INTEGER, sort_timestamp INTEGER)")
            ccon2 = sqlite3.connect(big_contact)
            ccon2.execute("CREATE TABLE contact(id INTEGER PRIMARY KEY, username TEXT, nick_name TEXT, remark TEXT)")
            ccon2.execute("CREATE TABLE chat_room(id INTEGER PRIMARY KEY, username TEXT, ext_buffer BLOB)")
            ccon2.execute("CREATE TABLE chatroom_member(room_id INTEGER, member_id INTEGER)")
            mcid = 100
            for g in range(8):
                gid = f"g{g}@chatroom"
                scon2.execute("INSERT INTO SessionTable VALUES (?,?,?)", (gid, 0, 1000 - g))
                ccon2.execute("INSERT INTO contact VALUES (?,?,?,?)", (g + 1, gid, f"测试群{g}", ""))
                ccon2.execute("INSERT INTO chat_room VALUES (?,?,?)", (g + 1, gid, b""))
                for m in range(250):
                    uid = f"wxid_g{g}_u{m:03d}_{'x'*10}"
                    ccon2.execute("INSERT INTO contact VALUES (?,?,?,?)", (mcid, uid, "超级无敌长中文群昵称测试样本名" * 3, ""))
                    ccon2.execute("INSERT INTO chatroom_member VALUES (?,?)", (g + 1, mcid))
                    mcid += 1
            scon2.commit()
            ccon2.commit()
            scon2.close()
            ccon2.close()
            payload = discover_chats(FakeSnapshotSource(big_sess, big_contact))
            self.assertLess(len(json.dumps(payload, ensure_ascii=False).encode("utf-8")), 450_000)


if __name__ == "__main__":
    unittest.main()

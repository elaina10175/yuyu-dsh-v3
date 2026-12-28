import json
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
import zipfile

import wizard_helper as helper
from test_discover import FakeSnapshotSource


class WizardTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)

    def test_probe_reports_metadata_and_checks_interfaces_independently(self):
        with patch.object(helper.importlib.metadata, "version", return_value="2.1"), \
                patch.object(helper, "pinned_module"), patch.object(helper, "uia_module", side_effect=ImportError):
            result = helper.run(["--action", "probe"])
        self.assertTrue(result["installed"] and result["dbImportable"])
        self.assertFalse(result["uiaImportable"])
        self.assertEqual(result["version"], "2.1")

    def test_scan_override_and_custom_paths_hide_keys(self):
        db = self.root / "custom" / "xwechat_files"
        messages = db / "wxid_test_a1b2" / "db_storage" / "message"
        messages.mkdir(parents=True)
        (messages / "message_0.db").touch()
        (db / "empty" / "db_storage").mkdir(parents=True)
        (self.root / "keys.json").write_text(json.dumps({"a": "A"*64, "b": "b"*96, "c": "g"*64}))
        with patch.object(Path, "home", return_value=self.root), \
                patch.object(helper, "custom_roots", return_value=[str(db.parent), str(db)]) as custom:
            result = helper.scan_wechat(db, self.root)
            custom.assert_not_called()
            self.assertEqual(result, helper.scan_wechat(None, self.root))
        self.assertEqual(result["dbRoots"], [str(db)])
        self.assertEqual({a["accountId"]: a["hasMessageDb"] for a in result["accounts"]},
                         {"wxid_test": True, "empty": False})
        self.assertEqual([k["keyCount"] for k in result["keys"]], [2])
        self.assertNotIn("A"*64, json.dumps(result))

    def test_discovery_without_message_or_member_details(self):
        sess, contact = self.root / "session.db", self.root / "contact.db"
        for file, sql in [(sess, """
            CREATE TABLE SessionTable(username, sort_timestamp, is_hidden, summary);
            INSERT INTO SessionTable VALUES ('a', 42, 0, 'secret'), ('1@chatroom', 20, 0, 'secret'),
            ('filehelper', 20, 0, ''), ('hidden', 15, 1, '');
        """), (contact, """
            CREATE TABLE contact(username,nick_name,remark);
            INSERT INTO contact VALUES ('a','Nick','A'),('1@chatroom','G','');
            CREATE TABLE chat_room(id,username);
            INSERT INTO chat_room VALUES (1,'1@chatroom');
            CREATE TABLE chatroom_member(room_id,member_id);
            INSERT INTO chatroom_member VALUES (1,1),(1,2);
        """)]:
            con = sqlite3.connect(file)
            con.executescript(sql)
            con.close()
        with patch.object(helper, "WeChatSnapshots", return_value=FakeSnapshotSource(sess, contact)):
            result = helper.run(["--action", "discover", "--db-root", str(self.root),
                                 "--account-dir", "test_abcd", "--account-id", "test",
                                 "--keys-file", "fixture", "--workdir", str(self.root / "temp")])
        self.assertEqual(result, dict(ok=True, privateChats=[dict(chatId="a", name="A", lastTime=42)],
                                      groups=[dict(chatId="1@chatroom", name="G", memberCount=2)]))

    def test_cli_errors_single_line_no_sensitive_details(self):
        for args in (["--action", "extract-keys", "--output", "secret"], ["--bad-option", "secret"]):
            proc = subprocess.run([sys.executable, "-B", helper.__file__, *args], cwd=self.root,
                                  capture_output=True, timeout=8, check=True)
            self.assertEqual(len(proc.stdout.splitlines()), 1)
            self.assertFalse(json.loads(proc.stdout)["ok"])
            self.assertNotIn(b"secret", proc.stdout + proc.stderr)
            self.assertFalse((self.root / "secret").exists())

    def test_extract_keys_uses_installed_driver_and_hides_secret(self):
        db_root = self.root / "xwechat_files"
        (db_root / "wxid_demo_1234" / "db_storage").mkdir(parents=True)
        out = self.root / "out" / "keys.json"
        valid_hex = "ab" * 32

        class FakeDB:
            def __init__(self, db_dir, account, keys_file, workdir):
                self.db_dir = db_dir
                self.account = account
                Path(keys_file).write_text(json.dumps({"message/message_0.db": valid_hex, "bad": "zz" * 32}), encoding="utf-8")

        fake_mod = type("FakeMod", (), {"WeChatDB": FakeDB})
        with patch.object(helper, "pinned_module", return_value=fake_mod):
            result = helper.run(["--action", "extract-keys", "--db-root", str(db_root),
                                 "--account-dir", "wxid_demo_1234", "--output", str(out)])
        self.assertTrue(result["ok"])
        self.assertEqual(result["keyCount"], 1)
        self.assertEqual(result["accountDirectory"], "wxid_demo_1234")
        self.assertFalse(result["switchedAccount"])
        self.assertNotIn(valid_hex, json.dumps(result))
        self.assertEqual(json.loads(out.read_text(encoding="utf-8")), {"message/message_0.db": valid_hex})

    def test_extract_keys_auto_switches_to_matching_active_account(self):
        db_root = self.root / "xwechat_files"
        for acc, tag in (("wxid_old_1111", b"OLD"), ("wxid_live_2222", b"LIVE")):
            sess = db_root / acc / "db_storage" / "session"
            sess.mkdir(parents=True)
            (sess / "session.db").write_bytes(tag + b"\x00" * 4096)
        out = self.root / "out" / "keys.json"
        valid_hex = "cd" * 32 + "ab" * 16

        class FakeDB:
            def __init__(self, db_dir, account, keys_file, workdir):
                self.account = "wxid_live_2222"
                self._keys = {"session\\session.db": bytes.fromhex(valid_hex)}

        fake_mod = type("FakeMod", (), {
            "WeChatDB": FakeDB,
            "PAGE_SZ": 4096,
            "_verify_enc_key": staticmethod(lambda key, page1: key == bytes.fromhex("cd" * 32) and page1.startswith(b"LIVE")),
        })
        with patch.object(helper, "pinned_module", return_value=fake_mod):
            result = helper.run(["--action", "extract-keys", "--db-root", str(db_root),
                                 "--account-dir", "wxid_old_1111", "--output", str(out)])
        self.assertTrue(result["ok"])
        self.assertTrue(result["switchedAccount"])
        self.assertEqual(result["accountDirectory"], "wxid_live_2222")
        self.assertEqual(result["accountId"], "wxid_live")
        self.assertNotIn(valid_hex, json.dumps(result))

    def test_zip_paths_checked_before_writing(self):
        archive = self.root / "bundle.zip"
        for bad in ("../x", r"sub\..\x", "/a", "C:/dir/x", "//host/x", "dir/file:stream"):
            with zipfile.ZipFile(archive, "w") as bundle:
                bundle.writestr("good.whl", "fixture")
                bundle.writestr(bad, "fixture")
            with self.assertRaises(ValueError):
                helper.unpack_wheels(archive, self.root)
            self.assertFalse((self.root / "good.whl").exists())

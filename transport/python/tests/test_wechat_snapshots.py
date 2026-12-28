from pathlib import Path
import hashlib
import hmac
import json
import os
import sqlite3
import struct
import subprocess
import sys
import tempfile
import unittest
from types import SimpleNamespace
from unittest.mock import patch
from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes
from yuyu_transport.wechat_snapshots import WeChatSnapshots, pinned_module
from yuyu_transport.windows_uia import UIBlocked, uia_module
from yuyu_transport.database_reader import DatabaseReader, SourceUnavailable
from yuyu_transport.spool import Spool, encoded
from test_database_reader import CHAT, SCHEMA, TABLE


KEY = bytes(range(32))
SALT = bytes(range(16))
WAL_SALT = b"fixture!"


def encrypt_page(page, number, module):
    iv = hashlib.sha256(b"fixture-iv" + struct.pack("<I", number)).digest()[:16]
    plain = page[16:4016] if number == 1 else page[:4016]
    encryptor = Cipher(algorithms.AES(KEY), modes.CBC(iv)).encryptor()
    ciphertext = encryptor.update(plain) + encryptor.finalize()
    before_mac = (SALT if number == 1 else b"") + ciphertext + iv
    mac_key = module._pbkdf2(KEY, bytes(b ^ 0x3A for b in SALT), 2)
    data = before_mac[16:] if number == 1 else before_mac
    mac = hmac.new(mac_key, data + struct.pack("<I", number), hashlib.sha512).digest()
    return before_mac + mac


class SnapshotTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="yuyu-encrypted-")
        self.root = Path(self.temp.name)
        self.module = pinned_module()
        plain_file = self.root / "plain.db"
        conn = sqlite3.connect(plain_file); conn.execute("PRAGMA page_size=4096"); conn.execute("VACUUM"); conn.close()
        page = bytearray(plain_file.read_bytes())
        page[20] = 80; page[105:107] = (4016).to_bytes(2, "big")
        plain_file.write_bytes(page)
        conn = sqlite3.connect(plain_file)
        conn.execute("CREATE TABLE Name2Id(user_name TEXT)"); conn.execute("INSERT INTO Name2Id VALUES ('friend-a')")
        conn.execute(SCHEMA)
        conn.execute('INSERT INTO "%s" VALUES (1,1,1,1000,?,NULL,NULL,NULL,1,100)' % TABLE, ("脱敏加密夹具",))
        conn.commit(); self.assertEqual(conn.execute("PRAGMA quick_check").fetchone()[0], "ok"); conn.close()
        plain = plain_file.read_bytes()
        self.pages = [encrypt_page(plain[i:i+4096], i // 4096 + 1, self.module) for i in range(0, len(plain), 4096)]
        self.dbroot = self.root / "accounts"
        self.source_file = self.dbroot / "fixture_abcd/db_storage/message/message_0.db"
        self.source_file.parent.mkdir(parents=True)
        self.source_file.write_bytes(b"".join(self.pages))
        self.keys = self.root / "keys.json"
        self.keys.write_text(json.dumps({"message" + os.sep + "message_0.db":KEY.hex()}))
        self.source = WeChatSnapshots(db_root=self.dbroot, account_directory="fixture_abcd", account_id="fixture", generation="epoch-a",
                                      keys_file=self.keys, workdir=self.root / "cache")
        self.shard = self.source.shards()[0]

    def tearDown(self):
        self.temp.cleanup()

    def wal(self, commit, tail=b"", page=None):
        header = struct.pack(">IIII", 0x377f0682, 3007000, 4096, 0) + WAL_SALT + b"\x00" * 8
        frame = struct.pack(">II", 1, commit) + WAL_SALT + b"\x00" * 8 + (page or self.pages[0])
        Path(str(self.source_file) + "-wal").write_bytes(header + frame + tail)

    def test_real_pinned_decryptor_and_decoder_read_authenticated_fixture(self):
        with self.source.open(self.shard) as conn:
            self.assertEqual(conn.execute('SELECT message_content FROM "%s"' % TABLE).fetchone()[0], "脱敏加密夹具")
        spool = Spool(str(self.root / "spool.sqlite"), "fixture", "epoch-a")
        try:
            reader = DatabaseReader(self.source, spool, "self-a", [CHAT])
            spool.initialize_cursor(reader.stream(CHAT, self.shard), 0)
            self.assertEqual(reader.poll(CHAT), 1)
            self.assertEqual(spool.pending_events()[0]["text"], "脱敏加密夹具")
        finally:
            spool.close()

    def test_quick_check_cache_tracks_snapshot_and_stamp_but_strict_reads_always_check(self):
        open_snapshot = self.source.db._open
        statements = []

        def trace(conn):
            conn.set_trace_callback(statements.append)
            return conn

        def count_checks():
            statements.clear()
            with self.source.open(self.shard):
                pass
            self.assertIn("BEGIN", statements)
            return statements.count("PRAGMA quick_check")

        with patch.object(self.source.db, "_open", side_effect=lambda rel: trace(open_snapshot(rel))):
            self.assertEqual(count_checks(), 1)
            self.assertEqual(count_checks(), 0)

            snapshot = self.root / "cache" / self.shard.replace(os.sep, "__")
            stat = snapshot.stat()
            os.utime(snapshot, ns=(stat.st_atime_ns, stat.st_mtime_ns + 1_000_000_000))
            self.assertEqual(count_checks(), 1)
            self.assertEqual(count_checks(), 0)

            self.wal(len(self.pages))
            self.assertEqual(count_checks(), 1)
            self.assertEqual(count_checks(), 0)

        # Change only the stamp, keeping its parsed version and freshness values valid.
        stamp = Path(str(snapshot) + ".stamp")
        fields = stamp.read_text().split(",")
        fields[0] = "03"
        stamp.write_text(",".join(fields))
        with patch.object(self.source.db, "_open", side_effect=lambda _: trace(sqlite3.connect(snapshot))):
            self.assertEqual(count_checks(), 1)
            self.assertEqual(count_checks(), 0)

            self.source.stable_read = True
            self.assertEqual(count_checks(), 1)
            self.assertEqual(count_checks(), 1)

    def test_missing_or_invalid_stamp_clears_quick_check_cache(self):
        for stamp_content in (None, "3,invalid,1,0,0,0"):
            with self.subTest(stamp_content=stamp_content):
                with self.source.open(self.shard):
                    pass
                self.assertIn(self.shard, self.source._quick_check_cache)
                snapshot = self.root / "cache" / self.shard.replace(os.sep, "__")
                stamp = Path(str(snapshot) + ".stamp")
                if stamp_content is None:
                    stamp.unlink()
                else:
                    stamp.write_text(stamp_content)
                with patch.object(self.source.db, "_open", side_effect=lambda _: sqlite3.connect(snapshot)):
                    with self.assertRaisesRegex(SourceUnavailable, "incomplete snapshot stamp"):
                        with self.source.open(self.shard):
                            self.fail("unverified snapshot was yielded")
                self.assertNotIn(self.shard, self.source._quick_check_cache)

    def test_v4_thirteen_field_stamp_is_accepted_when_fresh(self):
        with self.source.open(self.shard):
            pass
        snapshot = self.root / "cache" / self.shard.replace(os.sep, "__")
        stamp = Path(str(snapshot) + ".stamp")
        fields = stamp.read_text().split(",")
        self.assertEqual(len(fields), 6)
        v4_fields = ["4", *fields[1:6], "1", "0", "0", "-1", "0", "0", "shmfp"]
        stamp.write_text(",".join(v4_fields))
        old_ver = self.source._stamp_version
        self.source._stamp_version = 4
        try:
            with patch.object(self.source.db, "_open", side_effect=lambda _: sqlite3.connect(snapshot)):
                with self.source.open(self.shard) as conn:
                    self.assertIsNotNone(conn)
        finally:
            self.source._stamp_version = old_ver

    def test_desktop_subprocess_checks_current_changed_and_unavailable_sources(self):
        source_id = "wxdb:" + hashlib.sha256(encoded(["fixture", "epoch-a", CHAT, self.shard, 1]).encode()).hexdigest()
        proof = dict(sourceEventId=source_id, sourceCursor=encoded(dict(shard=self.shard, localId=1)),
                     chatId=CHAT, chatType="private", senderId="friend-a", sentAt=1_000_000,
                     textHash=hashlib.sha256("脱敏加密夹具".encode()).hexdigest())
        request = dict(config=dict(dbRoot=str(self.dbroot), accountDirectory="fixture_abcd", accountId="fixture",
                                   generation="epoch-a", keysFile=str(self.keys)),
                       sources=[proof], workdir=str(self.root / "desktop-cache"))
        entrypoint = Path(__file__).resolve().parents[1] / "verify_sources_main.py"

        def check():
            return json.loads(subprocess.check_output([sys.executable, "-B", str(entrypoint)],
                                                       input=encoded(request).encode(), cwd=self.root, timeout=5))

        self.assertEqual(check(), {"status": "valid"})
        proof["textHash"] = hashlib.sha256(b"old text").hexdigest()
        self.assertEqual(check(), {"status": "changed", "sourceEventId": source_id})
        self.keys.unlink()
        self.assertEqual(check(), {"status": "unavailable"})

    def test_desktop_strict_snapshot_rejects_wal_advance_during_query(self):
        self.source.stable_read = True
        self.wal(len(self.pages))
        with self.assertRaises(SourceUnavailable):
            with self.source.open(self.shard):
                with Path(str(self.source_file) + "-wal").open("ab") as handle:
                    handle.write(struct.pack(">II", 1, len(self.pages)) + WAL_SALT + b"\x00" * 8 + self.pages[0])

    def test_committed_wal_is_merged_but_old_generation_tail_is_not_read(self):
        stale = struct.pack(">II", 99, 0) + b"old-salt" + b"\x00" * 8 + b"\x00" * 4096
        self.wal(len(self.pages), tail=stale)
        with self.source.open(self.shard) as conn:
            self.assertEqual(conn.execute("PRAGMA quick_check").fetchone()[0], "ok")
        self.assertEqual(list((self.root / "cache").glob("yuyu-validated-*.wal")), [])

    def test_uncommitted_wal_is_rejected_and_never_certified_as_complete(self):
        self.wal(0)
        with self.assertRaises(SourceUnavailable):
            with self.source.open(self.shard):
                self.fail("incomplete WAL must not yield a page")

    def test_corrupt_encrypted_database_page_is_not_silently_skipped(self):
        data = bytearray(self.source_file.read_bytes()); data[100] ^= 1; self.source_file.write_bytes(data)
        with self.assertRaises(SourceUnavailable):
            with self.source.open(self.shard):
                self.fail("corrupt source must not yield")

    def test_corrupt_wal_page_rejects_main_only_fallback(self):
        bad = bytearray(self.pages[0]); bad[80] ^= 1; self.wal(len(self.pages), page=bad)
        with self.assertRaises(SourceUnavailable):
            with self.source.open(self.shard):
                self.fail("fallback must not be certified complete")

    def test_source_changes_during_query_are_reported(self):
        with self.assertRaises(SourceUnavailable):
            with self.source.open(self.shard):
                self.source_file.touch()

    def test_same_generation_wal_append_does_not_invalidate_committed_snapshot(self):
        self.wal(len(self.pages))
        with self.source.open(self.shard) as conn:
            with Path(str(self.source_file) + "-wal").open("ab") as handle:
                handle.write(struct.pack(">II", 1, len(self.pages)) + WAL_SALT + b"\x00" * 8 + self.pages[0])
            self.assertEqual(conn.execute('SELECT count(*) FROM "%s"' % TABLE).fetchone()[0], 1)

    def test_equal_size_stale_wal_stamp_cannot_certify_old_cache(self):
        self.wal(len(self.pages))
        with self.source.open(self.shard):
            pass
        file = self.root / "cache" / self.shard.replace(os.sep, "__")
        stamp_file = Path(str(file) + ".stamp")
        fields = stamp_file.read_text().split(","); fields[3] = "0.0"; stamp_file.write_text(",".join(fields))
        def stale_open(rel):
            conn = sqlite3.connect(file.as_uri() + "?mode=ro", uri=True); conn.row_factory = sqlite3.Row; return conn
        with patch.object(self.source.db, "_open", stale_open):
            with self.assertRaises(SourceUnavailable):
                with self.source.open(self.shard):
                    self.fail("same-size stale WAL must be rejected")

    def test_dpapi_protected_keys_file_is_unprotected_before_json_load(self):
        plain = self.keys.read_bytes()
        dpapi_keys = self.root / "dpapi-keys.json"
        dpapi_keys.write_bytes(b"dpapi1:FAKE_PROTECTED_BLOB")
        import wechatauto.db as wdb
        with patch.object(wdb, "_unprotect_key_cache", create=True, return_value=plain) as unprotect:
            source = WeChatSnapshots(db_root=self.dbroot, account_directory="fixture_abcd", account_id="fixture",
                                     generation="epoch-a", keys_file=dpapi_keys, workdir=self.root / "dpapi-cache")
            self.assertEqual(unprotect.call_count, 1)
            with source.open(self.shard) as conn:
                self.assertEqual(conn.execute('SELECT count(*) FROM "%s"' % TABLE).fetchone()[0], 1)


class DriverTests(unittest.TestCase):
    def test_default_accepts_compatible_driver_without_reading_hash_or_version(self):
        driver = SimpleNamespace(WeChatDB=object, PAGE_SZ=4096, WeChatUIA=object)
        with patch.dict(os.environ, YUYU_STRICT_WECHATAUTO_SHA256="0"), \
                patch("importlib.import_module", return_value=driver):
            self.assertEqual(pinned_module().PAGE_SZ, 4096)
            self.assertIs(uia_module().WeChatUIA, object)

    def test_unknown_dependency_bytes_fail_closed_only_in_strict_mode(self):
        with patch.dict(os.environ, YUYU_STRICT_WECHATAUTO_SHA256="1"), \
                patch("inspect.getfile", return_value=__file__), patch("importlib.import_module") as load:
            load.return_value.PAGE_SZ = 4096
            with self.assertRaisesRegex(SourceUnavailable, "bytes changed"):
                pinned_module()
            with self.assertRaisesRegex(UIBlocked, "bytes changed"):
                uia_module()

    def test_missing_package_and_incompatible_api_are_distinct(self):
        with patch("importlib.import_module", side_effect=ModuleNotFoundError(name="wechatauto")):
            with self.assertRaisesRegex(SourceUnavailable, "wechatauto-replica not installed"):
                pinned_module()
        with patch("importlib.import_module", return_value=object()):
            with self.assertRaisesRegex(SourceUnavailable, "PAGE_SZ"):
                pinned_module()
            with self.assertRaisesRegex(UIBlocked, "WeChatUIA"):
                uia_module()

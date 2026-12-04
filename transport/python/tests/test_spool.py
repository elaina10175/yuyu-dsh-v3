import json
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

from yuyu_transport.spool import Spool
from yuyu_transport.owner import AccountOwner, OwnerBusy
from yuyu_transport.host_client import HostClient


def event(identity="e1", text="连续的相同文字"):
    return dict(version=1, eventId=identity, accountId="fixture-account", generation="epoch-a", chatType="group",
                chatId="chat-a", senderId="sender-a", sourceCursor=identity, sentAt=1000, kind="text", text=text)


def command(identity="c1", chat="chat-a", lease="lease-a", until=10000):
    return dict(version=1, commandId=identity, accountId="fixture-account", generation="epoch-a", chatType="group",
                chatId=chat, kind="text", text="测试回复", focusPolicy="background-only", expiresAt=20000, leaseId=lease, leaseUntil=until)


def authorization(c):
    return dict(commandId=c["commandId"], leaseId=c["leaseId"], executing=True)


def evidence(c, **changes):
    return dict(kind="observed-self-message", messageId="fixture-" + c["commandId"], observedAt=3000,
                **{k:c[k] for k in ("accountId", "generation", "chatType", "chatId", "text")}, **changes)


class SpoolTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="yuyu-spool-")
        self.file = str(Path(self.temp.name) / "spool.sqlite")
        self.spool = Spool(self.file, "fixture-account", "epoch-a")
        self.spool.initialize_cursor("chat-a", 0)

    def tearDown(self):
        self.spool.close()
        self.temp.cleanup()

    def restart(self):
        self.spool.close()
        self.spool = Spool(self.file, "fixture-account", "epoch-a")

    def test_poll_queries_use_partial_indexes(self):
        statements = []
        self.spool.db.set_trace_callback(statements.append)
        try:
            self.spool.unknown_commands()
            self.spool.stale_executing(1000)
            self.spool.expire_stale_unknown(1000)
            self.spool.pending_receipts()
            self.spool.pending_events()
        finally:
            self.spool.db.set_trace_callback(None)
        indexes = ["idx_commands_active_state"] * 3 + ["idx_commands_pending_receipt", "idx_inbound_unacked"]
        self.assertEqual(len(statements), len(indexes))
        for sql, index in zip(statements, indexes):
            with self.subTest(sql=sql):
                plan = self.spool.db.execute("EXPLAIN QUERY PLAN " + sql)
                self.assertIn(index, " ".join(row[-1] for row in plan))

    def test_expire_stale_unknown_opens_write_transaction_only_when_due(self):
        cmd = command()
        self.spool.accept_command(cmd, 1000)
        grace = 200
        deadline = cmd["expiresAt"] + grace
        with patch.object(self.spool, "transaction", wraps=self.spool.transaction) as txn:
            self.assertEqual(self.spool.expire_stale_unknown(deadline, grace), [])
            txn.assert_not_called()

        self.spool.begin(cmd["commandId"], authorization(cmd), 2000)
        self.spool.complete(cmd["commandId"], "unknown")
        with patch.object(self.spool, "transaction", wraps=self.spool.transaction) as txn:
            self.assertEqual(self.spool.expire_stale_unknown(deadline - 1, grace), [])
            txn.assert_not_called()
            self.assertEqual(self.spool.expire_stale_unknown(deadline, grace), [cmd["commandId"]])
            txn.assert_called_once_with()

        self.assertEqual(self.spool.unknown_commands(), [])
        self.assertEqual(self.spool.pending_receipts(), [])
        self.assertEqual(self.spool.db.execute("SELECT state FROM commands").fetchone()[0], "expired")

    def test_group_observation_queries_use_partial_indexes(self):
        db = self.spool.db
        base = """SELECT source_id,payload FROM observations
          WHERE json_extract(payload,'$.accountId')=? AND json_extract(payload,'$.generation')=?
            AND json_extract(payload,'$.chatId')=? AND json_extract(payload,'$.chatType')='group'"""
        key = ("fixture-account", "epoch-a", "chat-a")
        text_filter = """AND json_extract(payload,'$.sourceType')='文本'
            AND json_extract(payload,'$.disposition') IN ('text','self')"""
        cases = [
            (text_filter + """ AND json_extract(payload,'$.sentAt')<?
              ORDER BY json_extract(payload,'$.sentAt') DESC,rowid DESC LIMIT ?""",
             (99999, 10), "idx_observations_group_text_all"),
            (text_filter + """ AND json_extract(payload,'$.sentAt')>?
              ORDER BY json_extract(payload,'$.sentAt') ASC,rowid ASC LIMIT ?""",
             (1000, 10), "idx_observations_group_text_all"),
            (text_filter + """ AND (json_extract(payload,'$.sentAt')>?
              OR (json_extract(payload,'$.sentAt')=? AND rowid>?))
              ORDER BY json_extract(payload,'$.sentAt') ASC,rowid ASC LIMIT ?""",
             (1000, 1000, 1, 10), "idx_observations_group_text_all"),
            ("""AND json_extract(payload,'$.disposition')='media' AND json_extract(payload,'$.sourceType')='图片'
              AND json_extract(payload,'$.media.path') IS NOT NULL
              AND json_extract(payload,'$.sentAt')>=? AND json_extract(payload,'$.sentAt')<=?
              ORDER BY json_extract(payload,'$.sentAt') DESC,rowid DESC LIMIT ?""",
             (0, 99999, 10), "idx_observations_group_images_recent"),
        ]
        for query, args, index in cases:
            with self.subTest(query=query):
                plan = db.execute(f"EXPLAIN QUERY PLAN {base} {query}", key + args)
                self.assertIn(index, " ".join(row[-1] for row in plan))

    def test_event_and_watermark_commit_atomically(self):
        with self.assertRaises(ValueError):
            self.spool.ingest("chat-a", 0, 2, [event(), dict(event("e2"), version=2)])
        self.assertEqual(self.spool.cursor("chat-a"), 0)
        self.assertEqual(self.spool.pending_events(), [])

    def test_restart_resends_unacknowledged_but_preserves_two_identical_messages(self):
        self.spool.ingest("chat-a", 0, 2, [event(), event("e2")])
        self.restart()
        self.assertEqual(self.spool.cursor("chat-a"), 2)
        self.assertEqual(len(self.spool.pending_events()), 2)
        self.spool.acknowledge_events([dict(eventId="e1", durable=True)])
        self.restart()
        self.assertEqual([e["eventId"] for e in self.spool.pending_events()], ["e2"])

    def test_conflicting_event_rolls_back_whole_page(self):
        self.spool.ingest("chat-a", 0, 1, [event()])
        with self.assertRaises(ValueError):
            self.spool.ingest("chat-a", 1, 3, [event("e2"), event(text="冲突")])
        self.assertEqual(self.spool.cursor("chat-a"), 1)
        self.assertEqual(len(self.spool.pending_events()), 1)

    def test_observation_media_upgrades_without_overwriting_existing_path(self):
        core = dict(event(), sourceId="fixture-image", disposition="media")
        self.spool.record_observation(dict(core, media={"error": "not-local"}))
        upgraded = dict(core, media={"path": "fixture.png"})
        self.spool.record_observation(upgraded)
        self.assertEqual(self.spool.source_observation(core["sourceId"]), upgraded)
        stored = lambda: tuple(self.spool.db.execute(
            "SELECT payload, hash FROM observations WHERE source_id=?", (core["sourceId"],)
        ).fetchone())
        original = stored()
        for retry in [upgraded, core, dict(core, media={"error": "not-local"}), dict(core, media={"path": "other.png"})]:
            self.spool.record_observation(retry)
            self.assertEqual(stored(), original)

    def test_observation_core_conflicts_still_roll_back_cursor(self):
        original = dict(event(), sourceId="fixture-image", disposition="media", media={"error": "not-local"})
        self.spool.ingest("chat-a", 0, 1, [], [original])
        for changes in [dict(text="fixture edit"), dict(senderId="other-sender"), dict(disposition="self"), dict(sentAt=1001)]:
            with self.subTest(changes=changes):
                changed = dict(original, media={"path": "fixture.png"}, **changes)
                with self.assertRaisesRegex(ValueError, "^source observation identity conflict$"):
                    self.spool.ingest("chat-a", 1, 2, [], [changed])
                self.assertEqual(self.spool.cursor("chat-a"), 1)
                self.assertEqual(self.spool.source_observation(original["sourceId"]), original)

    def test_cursor_compare_and_swap_prevents_stale_reader_commit(self):
        self.spool.ingest("chat-a", 0, 1, [event()])
        with self.assertRaises(ValueError):
            self.spool.ingest("chat-a", 0, 2, [event("e2")])

    def test_non_durable_or_unknown_ack_does_not_advance_ack_state(self):
        self.spool.ingest("chat-a", 0, 1, [event()])
        with self.assertRaises(ValueError):
            self.spool.acknowledge_events([dict(eventId="e1", durable=True), dict(eventId="missing", durable=True)])
        self.assertEqual(len(self.spool.pending_events()), 1)
        with self.assertRaises(ValueError):
            self.spool.acknowledge_events([dict(eventId="e1", durable=False)])

    def test_binding_rejects_other_account_or_epoch(self):
        with self.assertRaises(ValueError):
            self.spool.ingest("chat-a", 0, 1, [dict(event(), generation="epoch-b")])
        with self.assertRaises(ValueError):
            Spool(self.file, "another-account", "epoch-a")
        with self.assertRaises(ValueError):
            self.spool.accept_command(dict(command(), generation="epoch-b"), 1000)

    def test_disk_full_does_not_return_ack_or_move_cursor(self):
        pages = self.spool.db.execute("PRAGMA page_count").fetchone()[0]
        self.spool.db.execute("PRAGMA max_page_count=%d" % (pages + 2))
        with self.assertRaises(sqlite3.DatabaseError):
            self.spool.ingest("chat-a", 0, 1, [event(text="大" * 1000000)])
        self.assertEqual(self.spool.cursor("chat-a"), 0)
        self.assertEqual(self.spool.pending_events(), [])

    def test_corruption_fails_closed(self):
        corrupt = Path(self.temp.name) / "broken.sqlite"
        corrupt.write_bytes(b"invalid sqlite file" * 50)
        with self.assertRaises(sqlite3.DatabaseError):
            Spool(str(corrupt), "fixture-account", "epoch-a")

    def test_no_action_without_host_executing_authorization(self):
        c = command(); self.spool.accept_command(c, 1000)
        with self.assertRaises(ValueError):
            self.spool.begin(c["commandId"], {}, 2000)
        self.assertEqual(self.spool.begin(c["commandId"], authorization(c), 2000), c)
        with self.assertRaises(ValueError):
            self.spool.begin(c["commandId"], authorization(c), 2001)

    def test_crash_after_action_cannot_reexecute(self):
        c = command(); self.spool.accept_command(c, 1000)
        self.spool.begin(c["commandId"], authorization(c), 2000)
        self.restart()
        self.assertEqual(self.spool.pending_receipts()[0]["status"], "unknown")
        with self.assertRaises(ValueError):
            self.spool.begin(c["commandId"], authorization(c), 3000)
        self.assertEqual(self.spool.accept_command(c, 3000), "unknown")

    def test_receipt_loss_only_replays_receipt(self):
        c = command(); self.spool.accept_command(c, 1000)
        self.spool.begin(c["commandId"], authorization(c), 2000)
        receipt = self.spool.complete(c["commandId"], "confirmed", evidence(c))
        self.restart()
        self.assertEqual(self.spool.pending_receipts(), [receipt])
        self.spool.acknowledge_receipt(receipt)
        self.restart()
        self.assertEqual(self.spool.pending_receipts(), [])
        self.assertEqual(self.spool.accept_command(c, 4000), "confirmed")

    def test_unknown_can_be_reconciled_only_with_matching_self_message(self):
        c = command(); self.spool.accept_command(c, 1000)
        self.spool.begin(c["commandId"], authorization(c), 2000)
        self.spool.complete(c["commandId"], "unknown")
        with self.assertRaises(ValueError):
            self.spool.complete(c["commandId"], "failed")
        wrong = evidence(c); wrong["chatId"] = "wrong-chat"
        with self.assertRaises(ValueError):
            self.spool.complete(c["commandId"], "confirmed", wrong)
        stale = evidence(c); stale["observedAt"] = 1999
        with self.assertRaises(ValueError):
            self.spool.complete(c["commandId"], "confirmed", stale)
        self.assertEqual(self.spool.complete(c["commandId"], "confirmed", evidence(c))["status"], "confirmed")

    def test_unknown_blocks_own_chat_but_other_chat_can_run(self):
        a, b, other = command(), command("c2"), command("c3", "chat-b")
        for c in (a, b, other):
            self.spool.accept_command(c, 1000)
        self.spool.begin(a["commandId"], authorization(a), 2000)
        with self.assertRaises(ValueError):
            self.spool.begin(other["commandId"], authorization(other), 2000)
        self.spool.complete(a["commandId"], "unknown")
        with self.assertRaises(ValueError):
            self.spool.begin(b["commandId"], authorization(b), 2000)
        self.spool.begin(other["commandId"], authorization(other), 2000)

    def test_expired_unexecuted_lease_replacement_preserves_command_identity(self):
        c = command(until=2000); self.spool.accept_command(c, 1000)
        replacement = dict(c, leaseId="lease-b", leaseUntil=5000)
        with self.assertRaises(ValueError):
            self.spool.accept_command(replacement, 1500)
        self.spool.accept_command(replacement, 2500)
        with self.assertRaises(ValueError):
            self.spool.begin(c["commandId"], authorization(c), 2500)
        with self.assertRaises(ValueError):
            self.spool.accept_command(dict(replacement, text="篡改正文"), 2500)
        self.spool.begin(c["commandId"], authorization(replacement), 2500)

    def test_expired_command_never_executes(self):
        c = command(until=2000); self.spool.accept_command(c, 1000)
        with self.assertRaises(ValueError):
            self.spool.begin(c["commandId"], authorization(c), 2001)
        later = dict(command("c2", until=40000), expiresAt=50000)
        self.spool.accept_command(later, 21000)
        self.spool.begin(later["commandId"], authorization(later), 22000)
        self.assertEqual(self.spool.db.execute("SELECT state FROM commands WHERE command_id=?", (c["commandId"],)).fetchone()[0], "expired")

    def test_same_self_message_cannot_confirm_two_actions(self):
        a, b = command(), command("c2")
        for c in (a, b):
            self.spool.accept_command(c, 1000)
        self.spool.begin(a["commandId"], authorization(a), 2000)
        self.spool.complete(a["commandId"], "confirmed", evidence(a))
        self.spool.begin(b["commandId"], authorization(b), 2000)
        reused = evidence(b); reused["messageId"] = evidence(a)["messageId"]
        with self.assertRaises(sqlite3.IntegrityError):
            self.spool.complete(b["commandId"], "confirmed", reused)

    def test_stale_unknown_is_released_so_chat_is_not_blocked_forever(self):
        """真机事故：一条误判 unknown 的命令能把整个会话永久挡住，表现为「她不理人」。

        unknown 的用途只是「先别动、等核对」；核对不出证据、命令又早过了业务期限时，
        必须放行，否则后面同会话的命令全部 begin 不了。
        """
        a = command()
        # b 必须比 a 活得久，否则放行之后它自己也过期了，测不到「会话被解锁」。
        b = dict(command("c2"), expiresAt=10**12, leaseUntil=10**12)
        for c in (a, b):
            self.spool.accept_command(c, 1000)
        self.spool.begin(a["commandId"], authorization(a), 2000)
        self.spool.complete(a["commandId"], "unknown")
        # 还在期限内：不放行，保护「可能已经发出去」的歧义
        self.assertEqual(self.spool.expire_stale_unknown(2_500), [])
        with self.assertRaises(ValueError):
            self.spool.begin(b["commandId"], authorization(b), 2_500)
        # 过了业务期限：立即放行（host 侧此时已经解锁，transport 不能多等 5 分钟）
        released = self.spool.expire_stale_unknown(a["expiresAt"] + 1)
        self.assertEqual(released, [a["commandId"]])
        self.spool.begin(b["commandId"], authorization(b), a["expiresAt"] + 2)

    def test_stale_received_command_does_not_block_chat(self):
        """崩溃留下的 received 命令租约已过，不能再挡住同会话后续消息。"""
        stale = command("stale", until=3000)
        fresh = dict(command("fresh"), leaseUntil=10**12, expiresAt=10**12)
        self.spool.accept_command(stale, 1000)
        self.spool.accept_command(fresh, 1000)
        self.assertEqual(self.spool.begin(fresh["commandId"], authorization(fresh), 3001)["commandId"], "fresh")
        row = self.spool.db.execute("SELECT state FROM commands WHERE command_id='stale'").fetchone()
        self.assertEqual(row["state"], "expired")

    def test_abort_failure_receipt_survives_restart(self):
        cmd = command()
        self.spool.accept_command(cmd, 1000)
        self.spool.abort(cmd['commandId'])
        self.restart()
        receipt = self.spool.pending_receipts()[0]
        self.assertEqual(receipt['status'], 'failed')
        self.assertEqual(receipt['leaseId'], cmd['leaseId'])
        self.assertEqual(self.spool.abort(cmd['commandId']), 'failed')
        self.assertEqual(self.spool.pending_receipts(), [receipt])

    def test_abort_cannot_reclassify_started_action(self):
        cmd = command()
        self.spool.accept_command(cmd, 1000)
        self.spool.begin(cmd['commandId'], authorization(cmd), 1000)
        with self.assertRaisesRegex(ValueError, 'reconciliation'):
            self.spool.abort(cmd['commandId'])
        self.assertEqual(self.spool.pending_receipts(), [])

    def test_abort_ends_received_command_so_next_can_begin(self):
        """begin 失败后 abort 必须同时释放 transport 和后续同会话命令。"""
        first = command("first")
        second = dict(command("second"), leaseUntil=10**12, expiresAt=10**12)
        self.spool.accept_command(first, 1000)
        self.spool.accept_command(second, 1000)
        self.assertEqual(self.spool.abort(first["commandId"]), "failed")
        self.spool.begin(second["commandId"], authorization(second), 2000)
        row = self.spool.db.execute("SELECT state FROM commands WHERE command_id='first'").fetchone()
        self.assertEqual(row["state"], "failed")

    def test_unknown_with_evidence_is_confirmed_not_released(self):
        """能核对出证据的要走 confirmed，不能被当成过期丢掉。"""
        a = command()
        self.spool.accept_command(a, 1000)
        self.spool.begin(a["commandId"], authorization(a), 2000)
        self.spool.complete(a["commandId"], "unknown")
        self.spool.complete(a["commandId"], "confirmed", evidence(a))
        self.assertEqual(self.spool.unknown_commands(), [])
        self.assertEqual(self.spool.expire_stale_unknown(10**12), [])

    def test_expired_command_can_still_be_confirmed_with_later_evidence(self):
        """放行不等于判决：被判 expired 之后核对出证据，仍要能改回 confirmed。

        dev.41 加了「过期 unknown 放行」以避免永久堵会话；但如果放行后不许改回 confirmed，
        一条其实已经发出去的命令会永远记成「没发」，审计记录就错了。
        """
        a = command()
        self.spool.accept_command(a, 1000)
        self.spool.begin(a["commandId"], authorization(a), 2000)
        self.spool.complete(a["commandId"], "unknown")
        released = self.spool.expire_stale_unknown(a["expiresAt"] + 1)
        self.assertEqual(released, [a["commandId"]])
        self.spool.complete(a["commandId"], "confirmed", evidence(a))
        row = self.spool.db.execute("SELECT state FROM commands WHERE command_id=?", (a["commandId"],)).fetchone()
        self.assertEqual(row["state"], "confirmed")

    def test_expired_command_cannot_be_turned_back_into_resendable_state(self):
        """expired → confirmed 是唯一开口；不能借它回到可重发状态。"""
        a = command()
        self.spool.accept_command(a, 1000)
        self.spool.begin(a["commandId"], authorization(a), 2000)
        self.spool.complete(a["commandId"], "unknown")
        self.spool.expire_stale_unknown(a["expiresAt"] + 1)
        for status in ("failed", "unknown", "unsupported"):
            with self.assertRaises(ValueError):
                self.spool.complete(a["commandId"], status)


class OwnerAndClientTests(unittest.TestCase):
    def test_owner_lock_is_cross_process_and_os_releases_on_exit(self):
        with tempfile.TemporaryDirectory(prefix="yuyu-owner-") as directory:
            script = "import sys;sys.path.insert(0,sys.argv[2]);from yuyu_transport.owner import AccountOwner,OwnerBusy\ntry:\n o=AccountOwner(sys.argv[1],'fixture-account').acquire()\nexcept OwnerBusy:\n sys.exit(23)\n"
            owner = AccountOwner(directory, "fixture-account").acquire()
            try:
                run = subprocess.run([sys.executable, "-c", script, directory, str(Path(__file__).resolve().parents[1])], capture_output=True, timeout=10)
                self.assertEqual(run.returncode, 23, run.stderr.decode())
            finally:
                owner.close()
            for _ in range(2):
                run = subprocess.run([sys.executable, "-c", script, directory, str(Path(__file__).resolve().parents[1])], capture_output=True, timeout=10)
                self.assertEqual(run.returncode, 0, run.stderr.decode())

    def test_client_rejects_remote_endpoints_and_short_tokens(self):
        for endpoint in ("http://example.org/yuyu/v1", "http://localhost:80/yuyu/v1", "http://127.0.0.1:80/yuyu/v1?x=1", "https://127.0.0.1/yuyu/v1"):
            with self.assertRaises(ValueError):
                HostClient(endpoint, "x" * 32, "a", "b")
        with self.assertRaises(ValueError):
            HostClient("http://127.0.0.1:80/yuyu/v1", "short", "a", "b")


class ObservationIndexTests(unittest.TestCase):
    def test_observations_recent_group_text_index_created_and_used_on_fresh_and_legacy_db(self):
        with tempfile.TemporaryDirectory(prefix="yuyu-spool-idx-") as directory:
            db_path = str(Path(directory) / "spool.sqlite")
            spool = Spool(db_path, "fixture-account", "epoch-a")
            try:
                plan = spool.db.execute(
                    """EXPLAIN QUERY PLAN
                    SELECT source_id,payload FROM observations
                    WHERE json_extract(payload,'$.accountId')='fixture-account'
                      AND json_extract(payload,'$.generation')='epoch-a'
                      AND json_extract(payload,'$.chatId')='chat-a'
                      AND json_extract(payload,'$.chatType')='group'
                      AND json_extract(payload,'$.sourceType')='文本'
                      AND json_extract(payload,'$.disposition')='text'
                      AND json_extract(payload,'$.sentAt')<99999
                    ORDER BY json_extract(payload,'$.sentAt') DESC,rowid DESC LIMIT 10"""
                ).fetchall()
                details = " ".join(str(r[-1]) for r in plan)
                self.assertIn("idx_observations_group_text_recent", details)
            finally:
                spool.close()

            # Legacy DB missing the new partial index gets upgraded automatically on open.
            legacy = sqlite3.connect(db_path)
            legacy.execute("DROP INDEX idx_observations_group_text_recent")
            legacy.commit()
            legacy.close()

            reopened = Spool(db_path, "fixture-account", "epoch-a")
            try:
                idx = reopened.db.execute(
                    "SELECT name FROM sqlite_master WHERE type='index' AND name='idx_observations_group_text_recent'"
                ).fetchone()
                self.assertIsNotNone(idx)
            finally:
                reopened.close()


if __name__ == "__main__":
    unittest.main()

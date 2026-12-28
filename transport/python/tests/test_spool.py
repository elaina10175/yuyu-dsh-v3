import json
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from threading import Event
from types import SimpleNamespace
from yuyu_transport.bridge_loop import BridgeLoop
from unittest.mock import patch

from yuyu_transport.spool import Spool
from yuyu_transport.owner import AccountOwner, OwnerBusy
from yuyu_transport.host_client import HostClient, HostRejected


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

    def test_group_admission_http_budget_and_isolation(self):
        from http.server import BaseHTTPRequestHandler, HTTPServer
        from threading import Thread
        accepted, sizes, rejected = [], [], []

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *_):
                pass

            def do_POST(self):
                size = int(self.headers['Content-Length'])
                sizes.append(size)
                ids = [e['eventId'] for e in json.loads(self.rfile.read(size))['events']]
                if size > 90000 or 'bad' in ids:
                    rejected.append(ids)
                    self.send_error(413)
                    return
                accepted.extend(ids)
                self.send_response(200)
                self.end_headers()
                self.wfile.write(json.dumps(dict(version=1, accepted=ids)).encode())

        with HTTPServer(('127.0.0.1', 0), Handler) as server:
            thread = Thread(target=server.serve_forever, daemon=True)
            thread.start()
            try:
                host = HostClient(f"http://127.0.0.1:{server.server_port}/yuyu/v1", "x"*32, "a", "b")
                events = [event(str(i), '甲"'*1600) for i in range(100)]
                events[51:51] = [event('bad'), event('huge', '甲'*180000)]
                self.assertEqual(host.admit_groups(events), set(map(str, range(100))))
                self.assertEqual(accepted, list(map(str, range(100))))
                self.assertLessEqual(max(sizes), 420000)
                self.assertIn(['bad'], rejected)
            finally:
                server.shutdown()
                thread.join()

    def test_quarantined_event_preserves_identity_without_blocking_compaction(self):
        spool = self.spool
        huge = event('huge', '甲'*180000)
        for stream in 'abc':
            spool.initialize_cursor(stream, 0)
        spool.ingest('a', 0, 1, [huge])
        host = HostClient("http://127.0.0.1:1/yuyu/v1", "x"*32, spool.account_id, spool.generation)
        self.assertEqual(host.pump_events(spool), 0)
        self.assertIn('huge', host.oversized)
        db = spool.db
        original = tuple(db.execute("SELECT event_id,hash,payload FROM inbound").fetchone())
        for name in 'abc':
            events = [dict(event(name + str(i), '甲'*4000), chatId='chat-' + name) for i in range(100)]
            obs = dict(events[0], sourceId=events[0]['eventId'])
            spool.ingest(name, int(name == 'a'), 101, events, [obs])
            spool.acknowledge_events([dict(eventId=e['eventId'], durable=True) for e in events])
        db.execute('UPDATE inbound_retention SET acked_at=1 WHERE acked_at IS NOT NULL')
        db.execute('PRAGMA wal_checkpoint(TRUNCATE)')
        size = Path(self.file).stat().st_size
        spool.compact_settled_commands(vacuum_threshold_mb=0)
        self.assertLess(Path(self.file).stat().st_size, size // 2)
        self.assertEqual(db.execute("SELECT count(*) FROM inbound WHERE payload='{}'").fetchone()[0], 300)
        self.assertEqual(tuple(db.execute("SELECT event_id,hash,payload FROM inbound WHERE acked=0 AND quarantined=1").fetchone()), original)
        self.assertEqual(spool.source_observation('c0'), obs)
        spool.ingest('c', 101, 101, events)
        self.assertEqual(spool.pending_events(), [huge])

    def test_legacy_unmapped_pending_protects_only_its_chat(self):
        spool = self.spool
        spool.ingest('chat-a', 0, 3, [event('old'), event('same'), dict(event('other'), chatId='chat-b')])
        spool.db.execute("DELETE FROM inbound_retention WHERE seq=1")
        spool.acknowledge_events([dict(eventId=e, durable=True) for e in ('same', 'other')])
        spool.db.execute("UPDATE inbound_retention SET acked_at=1")
        spool.compact_settled_commands()
        rows = dict(spool.db.execute('SELECT event_id,payload FROM inbound'))
        self.assertNotEqual(rows['same'], '{}')
        self.assertEqual(rows['other'], '{}')

    def test_failure_code_is_optional_and_restricted(self):
        for index, code in enumerate((None, '', 'X', 'a'*65, 'private/path', 'blocked:target-mismatch')):
            c = command(str(index))
            self.spool.accept_command(c, 1000)
            self.spool.abort(str(index), code=code)
            receipt = self.spool.pending_receipts()[-1]
            self.assertEqual(receipt.get('code'), code if index == 5 else None)
            self.assertEqual('code' in receipt, index == 5)
        c = command('unsupported')
        self.spool.accept_command(c, 1000)
        self.spool.begin('unsupported', authorization(c), 2000)
        receipt = self.spool.complete('unsupported', 'unsupported', code='blocked:zero-gbk-unsupported')
        self.assertEqual(receipt['code'], 'blocked:zero-gbk-unsupported')

    def test_upload_budget_and_413_isolation_leave_room_for_receipts_and_claim(self):
        spool = self.spool
        host = HostClient("http://127.0.0.1:1/yuyu/v1", "x"*32, spool.account_id, spool.generation)
        events = [event(str(i), '甲"\\'*1200) for i in range(100)]
        spool.ingest("chat-a", 0, 100, events)
        sizes, accepted, calls = [], [], []

        def request(route, **payload):
            calls.append(route)
            batch = payload.get("events", [])
            size = len(json.dumps(dict(host.binding, **payload), ensure_ascii=False, separators=(",", ":")).encode())
            if batch:
                sizes.append(size)
                if size > ceiling:
                    raise HostRejected(413)
                accepted.extend(e["eventId"] for e in batch)
            return dict(receipts=[dict(eventId=e["eventId"], durable=True) for e in batch])

        host.request = request
        ceiling = 524288
        self.assertEqual(host.pump_events(spool), 100)
        self.assertGreater(sum(sizes), ceiling)
        self.assertLessEqual(max(sizes), 420000)
        self.assertEqual(accepted, [str(i) for i in range(100)])
        ceiling = 900
        spool.ingest("chat-a", 100, 104, [event("huge", "甲"*1000), event("x"), event("y"), event("z")])
        spool.accept_command(command(), 1000)
        spool.abort("c1")
        loop = BridgeLoop(None, spool, host, SimpleNamespace(reconcile=lambda: calls.append("reconcile")), [], Event())
        loop.step()
        self.assertEqual(calls[-3:], ["reconcile", "receipts", "claim"])
        self.assertEqual(accepted[-3:], ["x", "y", "z"])
        self.assertEqual(loop.health("ready")["oversizedEvents"], 1)
        self.assertEqual(spool.db.execute("SELECT quarantined FROM inbound WHERE event_id='huge'").fetchone()[0], 1)
        self.assertEqual([e["eventId"] for e in spool.pending_events()], ["huge"])
        spool.ingest("chat-a", 104, 105, [event("later")])
        loop.step()
        self.assertEqual(accepted[-1], "later")

    def test_one_request_budget_shrinks_across_steps_and_preserves_http_errors(self):
        host = HostClient("http://127.0.0.1:1/yuyu/v1", "x"*32, self.spool.account_id, self.spool.generation)
        self.spool.ingest("chat-a", 0, 2, [event("a"), event("b")])
        with patch("http.client.HTTPConnection") as connection:
            response = connection.return_value.getresponse.return_value
            response.status = 413
            self.assertEqual(host.pump_events(self.spool, budget_batches=1), 0)
            response.status = 200
            response.read.return_value = b'{"version":1,"receipts":[{"eventId":"a","durable":true}]}'
            self.assertEqual(host.pump_events(self.spool, budget_batches=1), 1)
            response.status = 403
            with self.assertRaisesRegex(HostRejected, "HTTP 403"):
                host.pump_events(self.spool)
        self.assertEqual(self.spool.pending_events(), [event("b")])

    def test_legacy_retention_requires_matching_shard_and_full_grace_period(self):
        stream = 'wxdb-local-id:["chat-a","s"]'
        spool = self.spool
        spool.initialize_cursor(stream, 0)
        item = dict(event(), sourceCursor='{"localId":1,"shard":"s"}')
        obs = dict(item, sourceId="e1", shard="s", localId=1)
        spool.ingest(stream, 0, 1, [item], [obs])
        spool.acknowledge_events([dict(eventId="e1", durable=True)])
        spool.db.execute("DELETE FROM meta WHERE key='retention-v1'")
        spool.db.execute("DROP TABLE inbound_retention")
        self.restart()
        db = self.spool.db
        self.assertEqual(json.loads(db.execute("SELECT payload FROM inbound").fetchone()[0]), item)
        db.execute("UPDATE inbound_retention SET acked_at=1")
        self.spool.compact_settled_commands(vacuum_threshold_mb=0)
        self.assertEqual(db.execute("SELECT payload FROM inbound").fetchone()[0], "{}")
        self.assertEqual(self.spool.source_observation("e1"), obs)

    def test_compaction_respects_prefix_retention_active_commands_and_replay(self):
        spool = self.spool
        db = spool.db
        for i, state in enumerate(("unknown", "executing", "received")):
            c = command(state, "other-" + str(i))
            spool.accept_command(c, 1000)
            if state != "received":
                spool.begin(state, authorization(c), 2000, attempt={"position": i})
            if state == "unknown":
                spool.acknowledge_receipt(spool.complete(state, state))
        before = [tuple(row) for row in db.execute("SELECT * FROM commands ORDER BY seq")]
        events = [event(str(i), "甲"*2000) for i in range(5)]
        obs = dict(events[0], sourceId="0")
        spool.ingest("chat-a", 0, 2, events[:2], [obs])
        spool.ingest("chat-a", 2, 5, events[2:])
        spool.acknowledge_events([dict(eventId=str(i), durable=True) for i in (0,1,2,4)])
        db.execute("UPDATE inbound_retention SET acked_at=1 WHERE seq IN (1,3,5)")
        db.execute("UPDATE cursor SET value=2")
        spool.record_claim_timing(1, 2, "empty", {}, {})
        spool.record_delivery_timing(c, "received", {}, 1)
        spool.compact_settled_commands(vacuum_threshold_mb=0)
        self.assertEqual([tuple(row) for row in db.execute("SELECT * FROM commands ORDER BY seq")], before)
        self.assertEqual(spool.attempt("unknown"), {"position": 0})
        self.assertEqual(spool.attempt("executing"), {"position": 1})
        self.assertEqual(db.execute("SELECT count(*) FROM claim_timing").fetchone()[0], 0)
        self.assertEqual(db.execute("SELECT count(*) FROM delivery_timing").fetchone()[0], 1)
        self.assertEqual([json.loads(r[0]) for r in db.execute("SELECT payload FROM inbound ORDER BY seq")],
                         [{}] + events[1:])
        db.execute("UPDATE cursor SET value=5")
        self.restart()
        self.spool.ingest("chat-a", 5, 5, events)
        self.assertEqual(self.spool.pending_events(), [events[3]])
        self.assertEqual(self.spool.source_observation("0"), obs)
        with self.assertRaisesRegex(ValueError, "identity conflict"):
            self.spool.ingest("chat-a", 5, 6, [event("0", "changed")])
        with self.assertRaisesRegex(ValueError, "identity conflict"):
            self.spool.record_observation(dict(obs, text="changed"))
        self.assertEqual(json.loads(self.spool.db.execute("SELECT payload FROM inbound WHERE seq=5").fetchone()[0]), events[4])
        health = BridgeLoop(None, self.spool, None, None, [], Event()).health("ready")
        self.assertEqual(health["storageBytes"], sum(f.stat().st_size for f in Path(self.file).parent.glob("spool.sqlite*")))
        self.assertEqual(health["storageLimitBytes"], 256 * 1024**2)
        self.assertFalse(health["storageWarning"])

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
            ("""AND CAST(json_extract(payload,'$.sentAt') AS INTEGER) BETWEEN ? AND ?
              AND (json_extract(payload,'$.senderId') IS NOT ? OR json_extract(payload,'$.sourceType') IS NOT '文本')""",
             (1000, 2000, "member-a"), "idx_observations_group_time"),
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

    def test_acknowledged_terminal_commands_keep_identity_receipt_and_evidence(self):
        for status in ("confirmed", "failed"):
            with self.subTest(status=status):
                c = dict(command(status), memorySources=[{"snapshot": "x" * 4096}])
                baseline = {"positions": {"fixture": 5}}
                self.spool.accept_command(c, 1000)
                self.spool.begin(c["commandId"], authorization(c), 2000, attempt=baseline)
                proof = evidence(c) if status == "confirmed" else None
                receipt = self.spool.complete(c["commandId"], status, proof)
                sql = "SELECT * FROM commands WHERE command_id=?"
                args = (c["commandId"],)
                before = dict(self.spool.db.execute(sql, args).fetchone())
                self.assertEqual(json.loads(before["payload"]), c)
                self.assertEqual(self.spool.attempt(c["commandId"]), baseline)

                with self.assertRaisesRegex(ValueError, "receipt conflict"):
                    self.spool.acknowledge_receipt(dict(receipt, leaseId="wrong-lease"))
                self.assertEqual(dict(self.spool.db.execute(sql, args).fetchone()), before)
                self.assertEqual(self.spool.attempt(c["commandId"]), baseline)

                self.spool.acknowledge_receipt(receipt)
                self.assertEqual(dict(self.spool.db.execute(sql, args).fetchone()),
                                 dict(before, payload="{}", receipt_acked=1))
                self.assertIsNone(self.spool.attempt(c["commandId"]))
                self.assertEqual(self.spool.pending_receipts(), [])
                self.assertEqual(self.spool.accept_command(c, 4000), status)
                with self.assertRaisesRegex(ValueError, "command identity conflict"):
                    self.spool.accept_command(dict(c, memorySources=[]), 4000)
                self.assertEqual(self.spool.complete(c["commandId"], status, proof), receipt)
                self.spool.acknowledge_receipt(receipt)
                with self.assertRaisesRegex(ValueError, "not executable"):
                    self.spool.begin(c["commandId"], authorization(c), 4000)

        rows = self.spool.db.execute("SELECT message_id, command_id FROM evidence_seen").fetchall()
        self.assertEqual([tuple(row) for row in rows], [("fixture-confirmed", "confirmed")])

    def test_startup_compacts_oversized_legacy_spool_and_truncates_wal(self):
        c = dict(command("legacy-confirmed"), memorySources=["x" * 4096])
        baseline = {"positions": {"fixture": 5}}
        self.spool.accept_command(c, 1000)
        self.spool.begin(c["commandId"], authorization(c), 2000, attempt=baseline)
        receipt = self.spool.complete(c["commandId"], "confirmed", evidence(c))

        pending = dict(command("pending-failed"), memorySources=["y" * 4096])
        self.spool.accept_command(pending, 1000)
        self.spool.begin(pending["commandId"], authorization(pending), 2000, attempt=baseline)
        pending_receipt = self.spool.complete(pending["commandId"], "failed")

        db = self.spool.db
        db.execute("PRAGMA journal_mode=DELETE")
        with self.spool.transaction():
            db.execute("UPDATE commands SET receipt_acked=1 WHERE command_id=?", (c["commandId"],))
            # Seed a legacy database above the worker's 256 MiB cap with ~288 KiB per row.
            db.execute("""WITH RECURSIVE ids(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM ids WHERE i<940)
                INSERT INTO commands(command_id,payload,hash,lease_id,lease_until,chat_id,state,receipt_acked)
                SELECT 'legacy-'||i,json_object('memorySources',hex(zeroblob(144*1024))),
                    'fixture','lease-a',10000,'chat-a','cancelled',1 FROM ids""")
            db.execute("UPDATE commands SET payload='{}' WHERE command_id='legacy-1'")
            db.execute("INSERT INTO attempt_context VALUES ('legacy-1','{}')")
        cap = 256 * 1024 * 1024
        self.assertGreater(Path(self.file).stat().st_size, cap)

        self.restart()
        files = list(Path(self.file).parent.glob("spool.sqlite*"))
        self.assertLess(sum(path.stat().st_size for path in files), 1024 * 1024)
        db = self.spool.db
        self.assertEqual(db.execute("SELECT count(*) FROM commands WHERE payload='{}'").fetchone()[0], 941)
        self.assertIsNone(self.spool.attempt("legacy-1"))
        self.assertIsNone(self.spool.attempt(c["commandId"]))
        self.assertEqual(self.spool.accept_command(c, 4000), "confirmed")
        self.assertEqual(self.spool.complete(c["commandId"], "confirmed", evidence(c)), receipt)
        self.assertEqual(self.spool.pending_receipts(), [pending_receipt])
        self.assertEqual(self.spool.attempt(pending["commandId"]), baseline)
        stored = db.execute("SELECT payload FROM commands WHERE command_id=?", (pending["commandId"],)).fetchone()[0]
        self.assertEqual(json.loads(stored), pending)

        statements = []
        db.set_trace_callback(statements.append)
        self.spool.compact_settled_commands()
        db.set_trace_callback(None)
        self.assertNotIn("VACUUM", statements)

    def test_maintenance_reclaims_free_pages_from_a_prior_receipt_ack(self):
        c = dict(command(), memorySources=["x" * (2 * 1024 * 1024)])
        self.spool.accept_command(c, 1000)
        self.spool.begin(c["commandId"], authorization(c), 2000)
        self.spool.db.execute("PRAGMA wal_checkpoint(TRUNCATE)")
        before = Path(self.file).stat().st_size
        self.spool.acknowledge_receipt(self.spool.complete(c["commandId"], "failed"))
        self.assertEqual(Path(self.file).stat().st_size, before)

        self.spool.compact_settled_commands(vacuum_threshold_mb=1)
        self.assertLess(Path(self.file).stat().st_size, before // 2)
        self.assertEqual(Path(self.file + "-wal").stat().st_size, 0)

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

    def test_restart_can_replace_only_received_lease(self):
        c = command()
        self.spool.accept_command(c, 1000)
        replacement = dict(c, leaseId="lease-b", leaseUntil=15000)
        self.spool.accept_command(replacement, 1500)
        with self.assertRaises(ValueError):
            self.spool.begin(c["commandId"], authorization(c), 1501)
        self.spool.begin(c["commandId"], authorization(replacement), 1502)
        with self.assertRaises(ValueError):
            self.spool.accept_command(c, 1503)
        self.spool.complete(c["commandId"], "unknown")
        with self.assertRaises(ValueError):
            self.spool.accept_command(c, 1504)

    def test_expired_unexecuted_lease_replacement_preserves_command_identity(self):
        c = command(until=2000); self.spool.accept_command(c, 1000)
        replacement = dict(c, leaseId="lease-b", leaseUntil=5000)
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

    def test_other_chat_begin_does_not_expire_a_renewable_lease(self):
        first = dict(command(until=30000), expiresAt=120000)
        other = dict(command("other", chat="chat-b", until=60000), expiresAt=120000)
        self.spool.accept_command(first, 1000)
        self.spool.accept_command(other, 35000)
        self.spool.begin("other", authorization(other), 36000)
        self.spool.complete("other", "unknown")
        renewed = dict(first, leaseId="renewed", leaseUntil=67000)
        self.assertEqual(self.spool.accept_command(renewed, 37000), "received")
        self.assertEqual(self.spool.begin("c1", authorization(renewed), 38000), renewed)

    def test_expired_received_command_does_not_block_chat(self):
        stale = dict(command("stale", until=2000), expiresAt=3001)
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
        a = dict(command(), memorySources=["x" * 4096])
        baseline = {"positions": {"fixture": 5}}
        self.spool.accept_command(a, 1000)
        self.spool.begin(a["commandId"], authorization(a), 2000, attempt=baseline)
        self.spool.acknowledge_receipt(self.spool.complete(a["commandId"], "unknown"))
        self.assertEqual(self.spool.unknown_commands(), [a])
        self.assertEqual(self.spool.attempt(a["commandId"]), baseline)
        released = self.spool.expire_stale_unknown(a["expiresAt"] + 1)
        self.assertEqual(released, [a["commandId"]])
        self.restart()
        sql = "SELECT state, payload, receipt_acked FROM commands WHERE command_id=?"
        args = (a["commandId"],)
        row = self.spool.db.execute(sql, args).fetchone()
        self.assertEqual((row["state"], json.loads(row["payload"]), row["receipt_acked"]), ("expired", a, 1))
        self.assertEqual(self.spool.attempt(a["commandId"]), baseline)

        receipt = self.spool.complete(a["commandId"], "confirmed", evidence(a))
        self.assertEqual(self.spool.pending_receipts(), [receipt])
        self.spool.acknowledge_receipt(receipt)
        self.assertEqual(tuple(self.spool.db.execute(sql, args).fetchone()), ("confirmed", "{}", 1))
        self.assertIsNone(self.spool.attempt(a["commandId"]))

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

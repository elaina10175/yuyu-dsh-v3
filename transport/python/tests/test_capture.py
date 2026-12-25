import tempfile
from pathlib import Path
import unittest
from unittest.mock import Mock
from yuyu_transport.spool import Spool
from yuyu_transport.capture import TextCapture
from yuyu_transport.media import MediaUnavailable
from yuyu_transport.wechat_snapshots import mentions_account


def row(local_id=1, seq=1, **changes):
    return dict(local_id=local_id, sort_seq=seq, shard="fixture.db", type="文本", sender_username="friend-a",
                create_time=1000, content="连续相同文字", **changes)


class CaptureTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="yuyu-capture-")
        self.spool = Spool(str(Path(self.temp.name) / "spool.sqlite"), "account-a", "epoch-a")
        self.spool.initialize_cursor("group-a@chatroom", 0)
        self.capture = TextCapture(self.spool, "self-a", ["group-a@chatroom"])

    def tearDown(self):
        self.spool.close(); self.temp.cleanup()

    def commit(self, rows, **changes):
        options = dict(expected_cursor=0, through_seq=2, complete=True); options.update(changes)
        return self.capture.commit_page("group-a@chatroom", rows, **options)

    def test_replayed_system_recall_requires_prior_text_media_or_pat_and_exact_shard(self):
        rows = [row(), dict(row(2, 2), type="图片", mentioned_self=True),
                dict(row(3, 3), type="拍一拍", is_pat=True, patted_self=True)]
        self.commit(rows, through_seq=3)
        prior = {item["eventId"] for item in self.spool.pending_events()}
        self.assertEqual(len(prior), 3)
        notices = [dict(item, type="系统消息", content="某人撤回了一条消息", sender_username=None)
                   for item in rows]
        self.commit([dict(notices[-1], shard="another.db")], expected_cursor=3, through_seq=3)
        self.assertEqual(self.spool.pending_revocations(), [])
        for _ in range(2):
            self.commit(notices, expected_cursor=3, through_seq=3)
        self.assertEqual({item["sourceEventId"] for item in self.spool.pending_revocations()}, prior)
        self.assertEqual(len(self.spool.pending_revocations()), 3)

    def test_source_identity_includes_shard_and_keeps_identical_body(self):
        rows = [row(), dict(row(), shard="other-shard.db"), row(2, 2)]
        self.assertEqual(self.commit(rows)["inbound"], 3)
        self.assertEqual(len({e["eventId"] for e in self.spool.pending_events()}), 3)

    def test_media_self_and_unresolved_sender_are_journaled_without_model_input(self):
        rows = [dict(row(1, 1), type="图片"), dict(row(2, 1), sender_username="self-a"), dict(row(3, 2), sender_username="")]
        self.assertEqual(self.commit(rows)["inbound"], 0)
        self.assertEqual(self.spool.db.execute("SELECT count(*) FROM observations").fetchone()[0], 3)
        self.assertEqual(self.spool.cursor("group-a@chatroom"), 2)

    def test_partial_shard_page_or_split_sort_boundary_does_not_advance(self):
        with self.assertRaises(ValueError):
            self.commit([row()], complete=False)
        with self.assertRaises(ValueError):
            self.commit([row(2, 3)])
        with self.assertRaises(ValueError):
            self.commit([row()])
        self.assertEqual(self.spool.cursor("group-a@chatroom"), 0)

    def test_missing_stable_identity_rolls_back_and_is_not_guessed_by_name(self):
        with self.assertRaises(ValueError):
            self.commit([row(), dict(row(2, 2), shard="")])
        self.assertEqual(self.spool.db.execute("SELECT count(*) FROM observations").fetchone()[0], 0)
        with self.assertRaises(ValueError):
            self.capture.commit_page("同名群", [row()], expected_cursor=0, through_seq=1, complete=True)

    def test_large_database_sequence_is_carried_as_lossless_string(self):
        seq = 9007199254740993
        self.commit([row(seq=seq)], through_seq=seq)
        self.assertEqual(self.spool.pending_events()[0]["sourceCursor"], str(seq))

    def test_group_test_needs_exact_native_mention_and_does_not_save_other_text(self):
        group = dict(chatId="group-a@chatroom", triggerSenderId="friend-a", triggerText="羽羽群聊联调6047")
        self.capture = TextCapture(self.spool, "self-a", [group["chatId"]], test_group=group)
        self.assertTrue(mentions_account("<msgsource><atuserlist><![CDATA[other,self-a]]></atuserlist></msgsource>", "self-a"))
        self.assertFalse(mentions_account("<msgsource><atuserlist>self-aa</atuserlist></msgsource>", "self-a"))
        self.assertFalse(mentions_account("<msgsource><quoted><atuserlist>self-a</atuserlist></quoted></msgsource>", "self-a"))
        text = "friend-a:\n@羽羽\u2005羽羽群聊联调6047"
        self.commit([dict(row(),content=text), dict(row(2, 2),content=text,mentioned_self=True)])
        events = self.spool.pending_events()
        self.assertEqual(len(events), 1)
        self.assertEqual(events[0]["text"], "@羽羽\u2005羽羽群聊联调6047")
        self.assertTrue(events[0]["mentionedSelf"])
        first = self.spool.db.execute("SELECT json_extract(payload,'$.text') FROM observations ORDER BY rowid").fetchone()
        self.assertEqual(first[0], "")

    def test_regular_group_observation_preserves_mentioned_self_only_for_xml_mention(self):
        rows = [
            dict(row(1, 1), content="@羽羽 手敲不算", mentioned_self=False),
            dict(row(2, 2), content="@羽羽\u2005真点名", mentioned_self=True),
            dict(row(3, 3), type="图片", content="", mentioned_self=True),
        ]
        self.commit(rows, through_seq=3)
        obs = [
            __import__("json").loads(r[0])
            for r in self.spool.db.execute("SELECT payload FROM observations ORDER BY rowid").fetchall()
        ]
        self.assertNotIn("mentionedSelf", obs[0])
        self.assertIs(obs[1].get("mentionedSelf"), True)
        self.assertNotIn("mentionedSelf", obs[2])

    def test_continuous_group_observed_image_saves_media_metadata_without_inbound(self):
        class FakeMedia:
            def fetch(self, chat_id, local_id, kind, shard):
                return {
                    "path": "C:/tmp/fake.png",
                    "bytes": 16,
                    "sha1": "a" * 40,
                    "suffix": ".png",
                    "mime": "image/png",
                }

        capture = TextCapture(self.spool, "self-a", ["group-a@chatroom"], media=FakeMedia())
        rows = [
            dict(
                row(1, 1),
                type="图片",
                content="[image]",
                continuous_group=True,
                group_trigger="observe",
            ),
        ]
        res = capture.commit_page("group-a@chatroom", rows, expected_cursor=0, through_seq=1, complete=True)
        self.assertEqual(res["inbound"], 0)
        self.assertEqual(self.spool.pending_events(), [])
        obs = [
            __import__("json").loads(r[0])
            for r in self.spool.db.execute("SELECT payload FROM observations ORDER BY rowid").fetchall()
        ]
        self.assertEqual(len(obs), 1)
        self.assertEqual(obs[0].get("disposition"), "media")
        media = obs[0].get("media")
        self.assertIsInstance(media, dict)
        self.assertEqual(media.get("path"), "C:/tmp/fake.png")
        self.assertEqual(media.get("mime"), "image/png")

    def test_continuous_group_context_upgrades_unavailable_image_with_one_fetch(self):
        chat_id = "group-a@chatroom"
        image = dict(row(), type="图片", content="[image]", continuous_group=True, group_trigger="observe")
        path = Path(self.temp.name) / "fixture.png"
        path.write_bytes(b"fixture")
        fetcher = Mock()
        fetcher.fetch.side_effect = [MediaUnavailable("not-local"), {"path": str(path)}]
        self.capture = TextCapture(self.spool, "self-a", [chat_id], media=fetcher)

        self.assertEqual(self.commit([image], through_seq=1)["inbound"], 0)
        source_id = self.spool.db.execute("SELECT source_id FROM observations").fetchone()[0]
        self.assertEqual(self.spool.source_observation(source_id)["media"]["error"], "not-local")

        context = dict(image, group_trigger="context", group_anchor_id="wxdb:" + "a" * 64)
        self.assertEqual(self.commit([context, row(2, 2)], expected_cursor=1)["inbound"], 2)
        self.assertEqual(fetcher.fetch.call_count, 2)
        event = self.spool.pending_events()[0]
        self.assertEqual(event["eventId"], source_id)
        self.assertEqual(event["groupTrigger"], "context")
        self.assertEqual(event["media"]["path"], str(path))
        self.assertEqual(self.spool.source_observation(source_id)["media"], event["media"])

    def test_continuous_group_context_refetches_image_with_missing_cached_part(self):
        chat_id = "group-a@chatroom"
        path = Path(self.temp.name) / "fixture.png"
        path.write_bytes(b"fixture")
        fetcher = Mock()
        fetcher.fetch.side_effect = [{"path": str(path), "parts": [str(path.with_name("missing.png"))]},
                                     {"path": str(path), "parts": [str(path)]}]
        self.capture = TextCapture(self.spool, "self-a", [chat_id], media=fetcher)
        image = dict(row(), type="图片", content="[image]", continuous_group=True, group_trigger="observe")
        self.commit([image], through_seq=1)

        context = dict(image, group_trigger="context", group_anchor_id="wxdb:" + "a" * 64)
        self.commit([context, row(2, 2)], expected_cursor=1)
        self.assertEqual(fetcher.fetch.call_count, 2)
        self.assertEqual(self.spool.pending_events()[0]["media"]["parts"], [str(path)])

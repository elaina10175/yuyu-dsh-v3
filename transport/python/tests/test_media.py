import tempfile
import time
from pathlib import Path
import unittest
from unittest.mock import patch
from yuyu_transport.spool import Spool
from yuyu_transport.capture import TextCapture
from yuyu_transport.media import ImageFetcher, MediaStore, MediaUnavailable, media_metadata, mime_for


class FakeEngine:
    def __init__(self, payload=b"\x89PNG\r\n\x1a\n" + b"0" * 32, suffix=".png"):
        self.payload, self.suffix, self.calls = payload, suffix, []

    def download_image(self, user, local_id, save_dir, aes_key=None, xor_key=None, tier=None, shard=None):
        self.calls.append((user, local_id, save_dir, tier, shard))
        if self.payload is None:
            return None
        path = Path(save_dir) / ("raw-%s%s" % (local_id, self.suffix))
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(self.payload)
        return str(path)


class FakeSource:
    account_id = "wxid_test"

    class _Db:
        account = "wxid_test"

    db = _Db()


class MediaStoreTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="yuyu-media-")
        self.dir = Path(self.temp.name)

    def tearDown(self):
        self.temp.cleanup()

    def test_store_is_content_addressed_and_deduped(self):
        store = MediaStore(self.dir / "media")
        png = b"\x89PNG\r\n\x1a\n" + b"0" * 32
        first = store.save(png, ".jpg")
        second = store.save(png, ".png")
        self.assertEqual(first["path"], second["path"])
        self.assertTrue(first["path"].endswith(".png"))
        self.assertEqual(len(list((self.dir / "media").iterdir())), 1)
        self.assertEqual(first["mime"], "image/png")

    def test_oversized_payload_is_rejected_not_written(self):
        store = MediaStore(self.dir / "media")
        with self.assertRaises(MediaUnavailable) as caught:
            store.save(b"x" * (8 * 1024 * 1024 + 1))
        self.assertEqual(caught.exception.code, "too-large")
        self.assertFalse((self.dir / "media").exists())

    def test_sweep_drops_old_files_and_respects_total_cap(self):
        store = MediaStore(self.dir / "media", keep_days=7, max_total=20, now=lambda: 10 * 86400)
        old = store.save(b"old", ".jpg")
        Path(old["path"]).touch()
        import os
        os.utime(old["path"], (0, 0))
        fresh = [store.save(("fresh-%d" % i + "x" * 12).encode(), ".jpg") for i in range(2)]
        store.sweep()
        files = list((self.dir / "media").iterdir())
        self.assertLessEqual(len(files), 1)
        self.assertFalse(Path(old["path"]).exists())


class ImageFetcherTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="yuyu-fetch-")
        self.dir = Path(self.temp.name)
        self.store = MediaStore(self.dir / "media")
        self.key_cache = self.dir / "image-keys.json"
        self.key_cache.write_text('{"wxid_test": "0123456789abcdef"}', encoding="utf-8")

    def tearDown(self):
        self.temp.cleanup()

    def fetcher(self, engine, **kwargs):
        kwargs.setdefault("key_cache", self.key_cache)
        return ImageFetcher(FakeSource(), self.store, engine=engine, **kwargs)

    def fetch(self, engine, **kwargs):
        return self.fetcher(engine, **kwargs).fetch("chat-a", 7, "image", "message/message_0.db")

    def test_missing_cache_derives_only_from_matching_account_and_reuses_key(self):
        from types import SimpleNamespace
        db = SimpleNamespace(account="wxid_test_suffix", _find_weixin_pids=lambda: [1, 2])
        source = SimpleNamespace(account_id="wxid_test", db=db)
        engine = FakeEngine()
        seen = []

        def derive():
            seen.append(db.cfg_dword)
            return "0123456789abcdef", 3

        engine._derive_cfg_key = derive
        fetcher = ImageFetcher(source, self.store, engine=engine, key_cache=self.dir / "missing.json")
        with patch("wechatauto.db.extract_master_key_from_cfg", side_effect=[("", 1, "other"), ("", 3, "wxid_test")]) as extract:
            result = fetcher.fetch("chat-a", 7, "image", "message/message_0.db")
            self.assertTrue(Path(result["path"]).is_file())
            self.assertEqual(fetcher.image_key(), "0123456789abcdef")
            self.assertEqual(extract.call_count, 2)
            self.assertEqual(seen, [3])

    def test_wechat_422_derives_via_kvcomm_when_legacy_cfg_returns_none(self):
        import json
        from types import SimpleNamespace
        db = SimpleNamespace(account="wxid_422_abcd", wxid="wxid_422", _find_weixin_pids=lambda: [1001])
        source = SimpleNamespace(account_id="wxid_422", db=db)
        seen_xor = []

        class V422Engine(FakeEngine):
            def __init__(self):
                super().__init__()
                self._image_key_scan_deadline = None
                self.derive_deadlines = []

            def _derive_cfg_key(self):
                self.derive_deadlines.append(self._image_key_scan_deadline)
                return "fedcba9876543210", 80

            def download_image(self, user, local_id, save_dir, aes_key=None, xor_key=None, tier=None, shard=None):
                seen_xor.append((aes_key, xor_key))
                return super().download_image(user, local_id, save_dir, aes_key=aes_key, xor_key=xor_key, tier=tier, shard=shard)

        engine = V422Engine()
        cache = self.dir / "v422-image-keys.json"
        fetcher = ImageFetcher(source, self.store, engine=engine, key_cache=cache)
        with patch("wechatauto.db.extract_master_key_from_cfg", return_value=None):
            result = fetcher.fetch("chat-a", 12, "image", "message/message_0.db")
        self.assertTrue(Path(result["path"]).is_file())
        self.assertEqual(len(engine.derive_deadlines), 1)
        self.assertIsNotNone(engine.derive_deadlines[0])
        self.assertIsNone(engine._image_key_scan_deadline)
        self.assertEqual(seen_xor, [("fedcba9876543210", 80)])
        persisted = json.loads(cache.read_text(encoding="utf-8"))
        self.assertEqual(persisted["wxid_422_abcd"], {"key": "fedcba9876543210", "xor": 80})

    def test_wechat_422_fallback_skips_when_db_wxid_mismatches_account(self):
        from types import SimpleNamespace
        db = SimpleNamespace(account="wxid_other_1111", wxid="wxid_other", _find_weixin_pids=lambda: [1001])
        source = SimpleNamespace(account_id="wxid_mine", db=db)
        called = []
        engine = FakeEngine()
        engine._derive_cfg_key = lambda: (called.append(True), ("fedcba9876543210", 80))[1]
        fetcher = ImageFetcher(source, self.store, engine=engine, key_cache=self.dir / "missing2.json")
        with patch("wechatauto.db.extract_master_key_from_cfg", return_value=None):
            self.assertIsNone(fetcher.image_key())
        self.assertEqual(called, [])

    def test_image_key_reads_dict_format_cache_and_passes_xor_key(self):
        dict_cache = self.dir / "dict-keys.json"
        dict_cache.write_text('{"wxid_test": {"key": "abcdef0123456789", "xor": 77}}', encoding="utf-8")
        seen = []

        class RecordingEngine(FakeEngine):
            def download_image(self, user, local_id, save_dir, aes_key=None, xor_key=None, tier=None, shard=None):
                seen.append((aes_key, xor_key))
                return super().download_image(user, local_id, save_dir, aes_key=aes_key, xor_key=xor_key, tier=tier, shard=shard)

        result = self.fetcher(RecordingEngine(), key_cache=dict_cache).fetch("chat-a", 9, "image", "message/message_0.db")
        self.assertTrue(Path(result["path"]).is_file())
        self.assertEqual(seen, [("abcdef0123456789", 77)])

    def test_find_ffmpeg_falls_back_to_imageio_ffmpeg(self):
        import sys
        from types import SimpleNamespace
        from yuyu_transport.media import find_ffmpeg
        fake_bin = self.dir / "ffmpeg.exe"
        fake_bin.write_bytes(b"MZ")
        fake_mod = SimpleNamespace(get_ffmpeg_exe=lambda: str(fake_bin))
        with patch.dict("os.environ", {}, clear=False), \
             patch("yuyu_transport.media.os.environ.get", return_value=None), \
             patch("yuyu_transport.media.shutil.which", return_value=None), \
             patch.dict(sys.modules, {"imageio_ffmpeg": fake_mod}):
            found = find_ffmpeg()
        self.assertTrue(found and Path(found).is_file())

    def test_fetch_saves_content_addressed_file_and_removes_temp(self):
        engine = FakeEngine()
        result = self.fetch(engine)
        self.assertEqual(engine.calls, [("chat-a", 7, str(self.store.directory), "full", "message__message_0.db")])
        self.assertTrue(Path(result["path"]).is_file())
        self.assertEqual(result["mime"], "image/png")
        self.assertEqual(len(list(self.store.directory.iterdir())), 1)

    def test_fetch_reencodes_to_jpeg_and_reports_size(self):
        from io import BytesIO
        from PIL import Image
        buffer = BytesIO()
        Image.new("RGB", (300, 200), (10, 120, 200)).save(buffer, format="PNG")
        result = self.fetch(FakeEngine(payload=buffer.getvalue()))
        self.assertEqual(result["mime"], "image/jpeg")
        self.assertTrue(result["path"].endswith(".jpg"))
        self.assertEqual((result["width"], result["height"]), (300, 200))
        self.assertEqual(result["parts"], [result["path"]])

    def test_long_screenshot_is_split_into_parts(self):
        from io import BytesIO
        from PIL import Image
        buffer = BytesIO()
        Image.new("RGB", (600, 1800), (240, 240, 240)).save(buffer, format="PNG")
        result = self.fetch(FakeEngine(payload=buffer.getvalue()))
        self.assertTrue(result["long"])
        self.assertEqual(len(result["parts"]), 2)
        for part in result["parts"]:
            self.assertTrue(Path(part).is_file())
            self.assertTrue(part.endswith(".jpg"))
        self.assertEqual(result["path"], result["parts"][0])

    def test_gif_is_sampled_into_single_composite(self):
        from io import BytesIO
        from PIL import Image
        frames = [Image.new("RGB", (200, 200), color) for color in ((255, 0, 0), (0, 255, 0), (0, 0, 255))]
        buffer = BytesIO()
        frames[0].save(buffer, format="GIF", save_all=True, append_images=frames[1:], duration=80)
        result = self.fetch(FakeEngine(payload=buffer.getvalue(), suffix=".gif"))
        self.assertFalse(result["long"])
        self.assertEqual(len(result["parts"]), 1)
        self.assertEqual(result["frames"], 3)
        from PIL import Image as _Image
        with _Image.open(result["path"]) as saved:
            self.assertEqual(saved.width, 600)

    def test_fetch_retries_with_backoff_when_cache_not_ready(self):
        class FlakyEngine(FakeEngine):
            def __init__(self):
                super().__init__()
                self.calls = []
                self.failures = 2

            def download_image(self, *args, **kwargs):
                self.calls.append(args[3] if len(args) > 3 else kwargs.get("tier"))
                if len(self.calls) <= self.failures:
                    return None
                return super().download_image(*args, **kwargs)

        engine = FlakyEngine()
        from unittest import mock
        with mock.patch("yuyu_transport.media.time.sleep"):
            result = self.fetch(engine)
        self.assertEqual(engine.calls[:3], ["full", "best", "full"])
        self.assertTrue(Path(result["path"]).is_file())

    def test_missing_image_key_does_not_call_downloader(self):
        engine = FakeEngine()
        with self.assertRaises(MediaUnavailable) as caught:
            self.fetcher(engine, key_cache=self.dir / "absent.json").fetch("chat-a", 7, "image", "message/message_0.db")
        self.assertEqual(caught.exception.code, "key-unavailable")
        self.assertEqual(engine.calls, [])

    def test_missing_local_image_degrades_to_code(self):
        with self.assertRaises(MediaUnavailable) as caught:
            self.fetch(FakeEngine(payload=None))
        self.assertEqual(caught.exception.code, "not-local")

    def test_sticker_short_circuits_without_downloader_or_sleep(self):
        engine = FakeEngine()
        with patch("yuyu_transport.media.time.sleep") as mocked_sleep:
            with self.assertRaises(MediaUnavailable) as caught:
                self.fetcher(engine).fetch("chat-a", 99, "sticker", "message/message_0.db")
        self.assertEqual(caught.exception.code, "sticker-unsupported")
        self.assertEqual(engine.calls, [])
        self.assertEqual(mocked_sleep.call_count, 0)

    def test_engine_exception_becomes_download_failed(self):
        class Broken:
            def download_image(self, *args, **kwargs):
                raise RuntimeError("boom")
        with self.assertRaises(MediaUnavailable) as caught:
            self.fetch(Broken())
        self.assertEqual(caught.exception.code, "download-failed")

    def test_transient_failure_is_retried_once(self):
        # 图刚发出时本机缓存还没落盘，第一次取不到、0.3 秒后能取到，不能因此永久丢图。
        class Flaky(FakeEngine):
            def download_image(self, *args, **kwargs):
                if not self.calls:
                    self.calls.append(("failed",))
                    raise RuntimeError("not ready")
                return super().download_image(*args, **kwargs)
        engine = Flaky()
        result = self.fetch(engine)
        self.assertTrue(Path(result["path"]).is_file())
        self.assertEqual(len(engine.calls), 2)

    def test_wxgf_container_is_converted_before_saving(self):
        # 微信 4.x 的本机原图是 wxgf（HEVC），直接存下来视觉模型会报「图片格式非法」。
        payload = b"wxgf\x13\x00\x02\x03" + b"\x00\x00\x00\x01" + b"hevc-bytes"
        converted = b"\x89PNG\r\n\x1a\n" + b"1" * 32
        seen = []

        def converter(data):
            seen.append(data[:4])
            return converted

        result = self.fetcher(FakeEngine(payload=payload), wxgf_converter=converter).fetch(
            "chat-a", 7, "image", "message/message_0.db")
        self.assertEqual(seen, [b"wxgf"])
        self.assertEqual(result["mime"], "image/png")
        self.assertEqual(Path(result["path"]).read_bytes(), converted)

    def test_metadata_never_raises(self):
        meta = media_metadata(None, "chat-a", 7, "image", "shard.db")
        self.assertEqual(meta["error"], "disabled")
        meta = media_metadata(ImageFetcher(FakeSource(), self.store, engine=FakeEngine(payload=None), key_cache=self.key_cache), "chat-a", 7, "image", "shard.db")
        self.assertEqual(meta["error"], "not-local")
        self.assertEqual(mime_for("x.GIF"), "image/gif")


class CaptureMediaTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="yuyu-capture-media-")
        self.spool = Spool(str(Path(self.temp.name) / "spool.sqlite"), "account-a", "epoch-a")

    def tearDown(self):
        self.spool.close(); self.temp.cleanup()

    def row(self, local_id=1, **changes):
        row = dict(local_id=local_id, sort_seq=local_id, shard="message/message_0.db", type="图片",
                   sender_username="friend-a", create_time=1000, content="")
        row.update(changes)
        return row

    def capture(self, chat, media=None):
        self.spool.initialize_cursor(chat, 0)
        return TextCapture(self.spool, "self-a", [chat], media=media)

    def test_private_image_becomes_media_event_with_placeholder_text(self):
        store = MediaStore(Path(self.temp.name) / "media")
        keys = Path(self.temp.name) / "image-keys.json"
        keys.write_text('{"wxid_test": "0123456789abcdef"}', encoding="utf-8")
        fetcher = ImageFetcher(FakeSource(), store, engine=FakeEngine(), key_cache=keys)
        capture = self.capture("friend-a", fetcher)
        capture.commit_page("friend-a", [self.row()], expected_cursor=0, through_seq=1, complete=True, position_field="local_id")
        [event] = self.spool.pending_events()
        self.assertEqual(event["kind"], "image")
        self.assertEqual(event["text"], "[图片]")
        self.assertEqual(event["media"]["kind"], "image")
        self.assertTrue(Path(event["media"]["path"]).is_file())
        self.assertNotIn("error", event["media"])

    def test_failed_download_still_produces_event(self):
        capture = self.capture("friend-a")
        capture.commit_page("friend-a", [self.row()], expected_cursor=0, through_seq=1, complete=True, position_field="local_id")
        [event] = self.spool.pending_events()
        self.assertEqual(event["kind"], "image")
        self.assertEqual(event["media"]["error"], "disabled")

    def test_group_image_without_mention_is_observation_only(self):
        capture = self.capture("group-a@chatroom")
        result = capture.commit_page("group-a@chatroom", [self.row()], expected_cursor=0, through_seq=1,
                                     complete=True, position_field="local_id")
        self.assertEqual(result["inbound"], 0)
        self.assertEqual(self.spool.pending_events(), [])
        self.assertEqual(self.spool.db.execute("SELECT count(*) FROM observations").fetchone()[0], 1)

    def test_group_image_with_mention_becomes_event(self):
        capture = self.capture("group-a@chatroom")
        capture.commit_page("group-a@chatroom", [self.row(mentioned_self=True)], expected_cursor=0, through_seq=1,
                            complete=True, position_field="local_id")
        [event] = self.spool.pending_events()
        self.assertEqual(event["kind"], "image")
        self.assertTrue(event["mentionedSelf"])

    def test_sticker_uses_sticker_placeholder(self):
        capture = self.capture("friend-a")
        capture.commit_page("friend-a", [self.row(type="动画表情")], expected_cursor=0, through_seq=1,
                            complete=True, position_field="local_id")
        [event] = self.spool.pending_events()
        self.assertEqual(event["kind"], "sticker")
        self.assertEqual(event["text"], "[表情]")


if __name__ == "__main__":
    unittest.main()

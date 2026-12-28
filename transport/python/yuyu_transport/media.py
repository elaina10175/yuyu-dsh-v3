"""媒体落盘与取图。

两条边界：
* 只读本机已有数据，绝不驱动界面去下载（下载原图属于下一版，先用本机最高档）。
* 失败一律降级成原因码，不抛给调度；一条坏图不能拖停整轮采集。
"""
from pathlib import Path
import hashlib
import io
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time

# 数据库里的消息类型是中文名（wechatauto 的 _TYPE_ALIASES），别按数字类型猜。
MEDIA_TYPES = {"图片": "image", "动画表情": "sticker"}
MAX_BYTES = 8 * 1024 * 1024
DEFAULT_KEEP_DAYS = 7
DEFAULT_MAX_TOTAL = 2 * 1024 * 1024 * 1024
SUFFIXES = (".jpg", ".jpeg", ".png", ".gif", ".webp", ".bmp")
# 微信 4.x 的图片在本机是 wxgf 容器（HEVC），不能直接喂给视觉模型。
WXGF_MAGIC = b"wxgf"
# 长截图切段（竖着很长的图整张压缩后字会糊）：h/w > 2.2 且高 > 1200 才算。
LONG_RATIO = 2.2
LONG_MIN_HEIGHT = 1200
JPEG_QUALITY = 88
# 视觉模型的清晰度/成本边界：长边压到 1600px、总像素 ≤1600 万；GIF 抽 3 帧横向拼一张。
MAX_EDGE = 1600
MAX_PIXELS = 16_000_000
GIF_FRAMES = 3
GIF_EDGE = 768


class MediaUnavailable(RuntimeError):
    def __init__(self, code):
        super().__init__(code)
        self.code = code


def sniff_suffix(data, fallback=".jpg"):
    """按文件头决定后缀，避免同一张图因调用方后缀不同而存成两份。"""
    if data[:8] == b"\x89PNG\r\n\x1a\n":
        return ".png"
    if data[:3] == b"\xff\xd8\xff":
        return ".jpg"
    if data[:6] in (b"GIF87a", b"GIF89a"):
        return ".gif"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return ".webp"
    if data[:2] == b"BM":
        return ".bmp"
    return fallback.lower() if fallback.lower() in SUFFIXES else ".jpg"


def mime_for(path):
    return {".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png",
            ".gif": "image/gif", ".webp": "image/webp", ".bmp": "image/bmp"}.get(
        Path(path).suffix.lower(), "application/octet-stream")


class MediaStore:
    """内容寻址的图片目录：同名即同图，天然去重；定期按时间/总量清理。"""

    def __init__(self, directory, *, keep_days=DEFAULT_KEEP_DAYS, max_total=DEFAULT_MAX_TOTAL, now=time.time):
        self.directory = Path(directory)
        self.keep_days = keep_days
        self.max_total = max_total
        self.now = now

    def save(self, data, suffix=".jpg"):
        if not data:
            raise MediaUnavailable("empty-media")
        if len(data) > MAX_BYTES:
            raise MediaUnavailable("too-large")
        suffix = sniff_suffix(data, suffix)
        digest = hashlib.sha1(data).hexdigest()
        self.directory.mkdir(parents=True, exist_ok=True)
        target = self.directory / (digest[:16] + suffix)
        if not target.exists():
            pending = self.directory / (target.name + ".pending")
            pending.write_bytes(data)
            os.replace(pending, target)
        return {"path": str(target), "bytes": len(data), "sha1": digest, "suffix": suffix, "mime": mime_for(target)}

    def sweep(self):
        if not self.directory.exists():
            return 0
        cutoff = self.now() - self.keep_days * 86400
        removed = 0
        files = []
        for entry in self.directory.iterdir():
            if not entry.is_file() or entry.suffix.lower() not in SUFFIXES:
                continue
            stat = entry.stat()
            if stat.st_mtime < cutoff:
                entry.unlink(missing_ok=True)
                removed += 1
            else:
                files.append((stat.st_mtime, stat.st_size, entry))
        total = sum(item[1] for item in files)
        for _, size, entry in sorted(files):
            if total <= self.max_total:
                break
            entry.unlink(missing_ok=True)
            total -= size
            removed += 1
        return removed


def find_ffmpeg(explicit=None):
    """找 ffmpeg：显式配置 > 环境变量 > runtime 同级 > PATH > imageio_ffmpeg 内置。"""
    if explicit:
        return explicit if Path(explicit).is_file() else None
    env = os.environ.get("YUYU_FFMPEG")
    if env and Path(env).is_file():
        return env
    # transport 用的 python 在 runtime/python 下，ffmpeg 通常在 runtime/ffmpeg/bin。
    sibling = Path(sys.executable).resolve().parent.parent / "ffmpeg" / "bin" / "ffmpeg.exe"
    if sibling.is_file():
        return str(sibling)
    found = shutil.which("ffmpeg")
    if found:
        return found
    try:
        import imageio_ffmpeg
        bundled = imageio_ffmpeg.get_ffmpeg_exe()
        if bundled and Path(bundled).is_file():
            return str(bundled)
    except Exception:
        pass
    return None


def convert_wxgf(data, ffmpeg=None, timeout=60):
    """把 wxgf（HEVC 容器）解成一张 JPEG；失败抛 MediaUnavailable。"""
    binary = find_ffmpeg(ffmpeg)
    if binary is None:
        raise MediaUnavailable("wxgf-no-ffmpeg")
    start = data.find(b"\x00\x00\x00\x01")
    if start < 0:
        start = data.find(b"\x00\x00\x01")
    if start < 0:
        raise MediaUnavailable("wxgf-broken")
    with tempfile.TemporaryDirectory(prefix="yuyu-wxgf-") as tmp:
        source = Path(tmp) / "in.hevc"
        target = Path(tmp) / "out.jpg"
        source.write_bytes(data[start:])
        try:
            # -nostdin + DEVNULL：worker 的 stdin 是宿主 keep-open 的管道，
            # ffmpeg 继承后会一直等输入、卡满 timeout（实测 60 秒超时后降级成 convert-failed）。
            done = subprocess.run([binary, "-nostdin", "-y", "-loglevel", "error", "-f", "hevc", "-i", str(source),
                                   "-frames:v", "1", "-q:v", "3", str(target)],
                                  stdin=subprocess.DEVNULL, capture_output=True, timeout=timeout)
        except (OSError, subprocess.SubprocessError):
            raise MediaUnavailable("wxgf-convert-failed")
        if done.returncode != 0 or not target.is_file() or target.stat().st_size == 0:
            raise MediaUnavailable("wxgf-convert-failed")
        return target.read_bytes()


def _encode_jpeg(image):
    buffer = io.BytesIO()
    image.save(buffer, format="JPEG", quality=JPEG_QUALITY)
    return buffer.getvalue()


def _fit(image, max_edge=MAX_EDGE):
    width, height = image.size
    longest = max(width, height)
    if longest <= max_edge:
        return image
    scale = max_edge / float(longest)
    return image.resize((max(1, int(width * scale)), max(1, int(height * scale))))


def _sample_gif(image):
    """GIF 抽 3 帧（首/中/尾）横向拼一张；帧数多时也只取这三帧。"""
    from PIL import Image
    frames = int(getattr(image, "n_frames", 1) or 1)
    picks = [0] if frames <= 1 else sorted({0, frames // 2, frames - 1})
    tiles = []
    for index in picks:
        image.seek(index)
        tiles.append(_fit(image.convert("RGB"), GIF_EDGE))
    if len(tiles) == 1:
        return tiles[0]
    width = sum(tile.width for tile in tiles)
    height = max(tile.height for tile in tiles)
    canvas = Image.new("RGB", (width, height), (255, 255, 255))
    left = 0
    for tile in tiles:
        canvas.paste(tile, (left, 0))
        left += tile.width
    return canvas


def prepare_parts(data, *, long_ratio=LONG_RATIO, long_min_height=LONG_MIN_HEIGHT):
    """把图片规范成 JPEG 分段；长截图切 2~3 段（8% 重叠），GIF 抽 3 帧拼一张。

    统一转 RGB JPEG 有两个原因：webp/heic/wxgf 这类格式视觉接口不一定认；
    原图 PNG 动辄 700KB，重编码后通常只剩 100KB 上下。
    没有 PIL 或图打不开时原样返回，绝不让一条坏图拖停采集。
    """
    fallback = {"parts": [data], "reencoded": False}
    try:
        from PIL import Image
    except Exception:
        return fallback
    try:
        image = Image.open(io.BytesIO(data))
        image.load()
        width, height = image.size
        if width <= 0 or height <= 0:
            return fallback
        if width * height > MAX_PIXELS:
            # 超像素的图先整体缩小再处理，避免裁段时内存爆掉。
            image = _fit(image, int(MAX_EDGE * 1.5))
            width, height = image.size
        animated = int(getattr(image, "n_frames", 1) or 1) > 1
        long_shot = not animated and height / float(width) > long_ratio and height > long_min_height
        parts = []
        if animated:
            parts.append(_encode_jpeg(_sample_gif(image)))
        elif long_shot:
            count = 3 if height / float(width) > 4.0 else 2
            overlap = int(height * 0.08)
            for index in range(count):
                top = max(0, int(index * height / count) - (overlap if index else 0))
                bottom = min(height, int((index + 1) * height / count) + overlap)
                parts.append(_encode_jpeg(_fit(image.crop((0, top, width, bottom)).convert("RGB"))))
        else:
            parts.append(_encode_jpeg(_fit(image.convert("RGB"))))
        result = {"parts": parts, "reencoded": True, "width": width, "height": height,
                  "long": long_shot, "frames": int(getattr(image, "n_frames", 1) or 1)}
        image.close()
        return result
    except Exception:
        return fallback


class ImageFetcher:
    """把一条图片消息变成落盘文件；引擎可注入，便于离线测试。"""

    def __init__(self, source, store, *, engine=None, key_cache=None, ffmpeg=None, wxgf_converter=None):
        self.source = source
        self.store = store
        self._engine = engine
        self._ffmpeg = ffmpeg
        self._wxgf_converter = wxgf_converter
        self._key_cache = Path(key_cache) if key_cache else Path(store.directory) / "image-keys.json"
        self._derived_key = None
        self._derived_xor = None
        self._derive_again_at = 0

    @property
    def account(self):
        db = getattr(self.source, "db", None)
        return getattr(db, "account", None) or getattr(self.source, "account_id", "") or ""

    @staticmethod
    def _parse_saved_key(entry):
        if isinstance(entry, str) and len(entry) == 16:
            return entry, None
        if isinstance(entry, dict):
            key = entry.get("key")
            xor = entry.get("xor")
            if isinstance(key, str) and len(key) == 16:
                return key, (xor if isinstance(xor, int) and not isinstance(xor, bool) else None)
        return None, None

    def _save_key_cache(self, aes_key, xor_key=None):
        if not self.account or not self._key_cache:
            return
        try:
            saved = {}
            if self._key_cache.is_file():
                raw = json.loads(self._key_cache.read_text(encoding="utf-8"))
                if isinstance(raw, dict):
                    saved = raw
            saved[self.account] = ({"key": aes_key, "xor": int(xor_key)}
                                   if isinstance(xor_key, int) and not isinstance(xor_key, bool)
                                   else aes_key)
            self._key_cache.parent.mkdir(parents=True, exist_ok=True)
            pending = self._key_cache.with_name(self._key_cache.name + ".pending")
            pending.write_text(json.dumps(saved, indent=2, ensure_ascii=False), encoding="utf-8")
            os.replace(pending, self._key_cache)
        except Exception:
            pass

    def _derive_with_deadline(self, timeout=5.0):
        downloader = self._downloader()
        derive = getattr(downloader, "_derive_cfg_key", None)
        if not callable(derive):
            return None
        has_deadline = hasattr(downloader, "_image_key_scan_deadline")
        if has_deadline:
            downloader._image_key_scan_deadline = time.monotonic() + timeout
        try:
            derived = derive()
        finally:
            if has_deadline:
                downloader._image_key_scan_deadline = None
        if not derived or not isinstance(derived, (tuple, list)) or len(derived) < 1:
            return None
        aes_key = derived[0]
        xor_key = derived[1] if len(derived) > 1 and isinstance(derived[1], int) and not isinstance(derived[1], bool) else None
        if not isinstance(aes_key, str) or len(aes_key) != 16:
            return None
        return aes_key, xor_key

    def image_key(self):
        """从本机缓存或已核对账号的运行配置取图片密钥。"""
        if self._derived_key:
            return self._derived_key
        db = getattr(self.source, "db", None)
        candidates = [self._key_cache,
                      Path(tempfile.gettempdir()) / "wechatauto_db" / self.account / "image_keys.json"]
        workdir = getattr(db, "workdir", None)
        if workdir:
            candidates.append(Path(workdir) / "image_keys.json")
        for file in candidates:
            try:
                saved = json.loads(Path(file).read_text(encoding="utf-8"))
            except (OSError, ValueError):
                continue
            if not isinstance(saved, dict):
                continue
            key, xor_key = self._parse_saved_key(saved.get(self.account))
            if not key:
                key, xor_key = self._parse_saved_key(saved.get("imageKey"))
            if key:
                self._derived_key = key
                if xor_key is not None:
                    self._derived_xor = xor_key
                return key
        # 只读快照的构造器刻意跳过数据库取钥，因此 cfg_dword 通常为空。
        # 单独从当前微信配置派生图片密钥，限定账号并用本地密文验证。
        # 绝不调用会等待用户点图的 detect_image_key；失败稍后再试。
        find_pids = getattr(db, "_find_weixin_pids", None)
        account_id = getattr(self.source, "account_id", None)
        if not account_id or time.monotonic() < self._derive_again_at:
            return None
        self._derive_again_at = time.monotonic() + 15
        derived = None
        if callable(find_pids):
            try:
                from wechatauto.db import extract_master_key_from_cfg
                for pid in find_pids():
                    config = extract_master_key_from_cfg(pid)
                    if not config or config[2] != account_id or not config[1]:
                        continue
                    db.cfg_dword = config[1]
                    derived = self._derive_with_deadline()
                    if derived:
                        break
            except Exception:
                pass
        # 微信 4.2.1.52+ / 4.2.2.x 已移除旧 cfg_dword 地标链，extract_master_key_from_cfg 返回 None；
        # 当 db.wxid 严格匹配当前绑定账号时，直接走新版 wechatauto 的 _derive_cfg_key()
        #（优先从本账号 kvcomm 离线文件毫秒级派生并用本账号 .dat 密文头验真，再限时只读兜底）。
        if not derived and getattr(db, "wxid", None) == account_id:
            try:
                derived = self._derive_with_deadline()
            except Exception:
                pass
        if derived:
            self._derived_key, self._derived_xor = derived
            self._save_key_cache(self._derived_key, self._derived_xor)
        return self._derived_key

    def _downloader(self):
        if self._engine is None:
            from wechatauto.media import MediaDownloader
            try:
                self._engine = MediaDownloader(self.source.db, save_dir=str(self.store.directory),
                                               image_key_scan_timeout=5.0)
            except TypeError:
                self._engine = MediaDownloader(self.source.db, save_dir=str(self.store.directory))
        return self._engine

    def fetch(self, chat_id, local_id, kind, shard=None):
        if kind == "sticker":
            # wechatauto.media.MediaDownloader.download_image 仅支持 local_type=3（图片），
            # 动画表情（local_type=47）必返 None；直接短路避免 4 轮退避共 3.5s 阻塞采集与误报警告。
            raise MediaUnavailable("sticker-unsupported")
        # wechatauto 的 shard 是「解密缓存库文件名」（message__message_0.db），
        # 而库里的 shard 字段是源路径（message\message_0.db）；不转换会按分片名找不到行。
        label = shard.replace("\\", "__").replace("/", "__") if isinstance(shard, str) else shard
        key = self.image_key()
        if not key:
            raise MediaUnavailable("key-unavailable")
        # 刚发出的图可能还没落进本机缓存：按 0.5/1/2 秒退避取 4 轮，别让一条消息永久丢图。
        # 档位先 full（原图）再 best：缩略图交给视觉模型等于让它猜。
        path, reason = None, "not-local"
        for attempt in range(4):
            for tier in ("full", "best"):
                try:
                    kwargs = {"aes_key": key, "tier": tier, "shard": label}
                    if self._derived_xor is not None:
                        kwargs["xor_key"] = self._derived_xor
                    path = self._downloader().download_image(chat_id, int(local_id), str(self.store.directory), **kwargs)
                except MediaUnavailable:
                    raise
                except Exception:
                    path, reason = None, "download-failed"
                if path:
                    break
            if path:
                break
            if attempt < 3:
                time.sleep((0.5, 1.0, 2.0)[attempt])
        if not path:
            raise MediaUnavailable(reason)
        file = Path(path)
        if not file.is_file():
            raise MediaUnavailable("not-local")
        data = file.read_bytes()
        if data[:4] == WXGF_MAGIC:
            # 微信 4.x 原图是 wxgf（HEVC）：直接存下来谁都打不开，先转成 JPEG。
            data = (self._wxgf_converter(data) if self._wxgf_converter
                    else convert_wxgf(data, self._ffmpeg))
        if len(data) > MAX_BYTES:
            raise MediaUnavailable("too-large")
        prepared = prepare_parts(data)
        raw_digest = hashlib.sha1(data).hexdigest()
        saved = [self.store.save(part, ".jpg") for part in prepared["parts"]]
        first = saved[0]
        result = {"path": first["path"], "bytes": sum(item["bytes"] for item in saved),
                  "sha1": raw_digest, "suffix": first["suffix"], "mime": first["mime"],
                  "parts": [item["path"] for item in saved]}
        for name in ("width", "height", "long", "frames", "reencoded"):
            if name in prepared:
                result[name] = prepared[name]
        # 原始下载文件若不是我们存下的那份（wxgf、或被重编码），清掉临时副本。
        if file.name not in {Path(item["path"]).name for item in saved}:
            file.unlink(missing_ok=True)
        return result


def media_metadata(fetcher, chat_id, local_id, kind, shard, *, fetch=True):
    """给 capture 用的薄封装：失败也返回可入库的结构，绝不抛。"""
    meta = {"kind": kind, "source": "wechat", "localId": int(local_id), "shard": shard}
    if not fetch or fetcher is None:
        meta["error"] = "disabled"
        return meta
    try:
        meta.update(fetcher.fetch(chat_id, local_id, kind, shard))
    except MediaUnavailable as error:
        meta["error"] = error.code
    except Exception:
        meta["error"] = "fetch-failed"
    return meta

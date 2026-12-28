"""只读快照薄适配，绑定已核对的账号和现役库字节。缺 Key 时不扫描进程或换号。"""
from contextlib import contextmanager
from pathlib import Path
import ctypes
import sys
from ctypes import wintypes as wt
import hashlib
import importlib
import inspect
import json
import hmac
import os
import re
import struct
import tempfile
from xml.etree import ElementTree
from .database_reader import SourceUnavailable
from .chat_names import norm_chat_name

PINNED_DB_SHA256 = "9d4eba69e868dea8000d8acdbaed723149cf8732c52e097f23fb3b07fa5ddc55"


def driver_module(name, required, digest, error=SourceUnavailable):
    try:
        module = importlib.import_module("wechatauto." + name)
    except ModuleNotFoundError as exc:
        if exc.name in (None, "wechatauto"):
            raise error("wechatauto-replica not installed") from exc
        raise error(f"wechatauto.{name} dependency unavailable") from exc
    except (ImportError, OSError) as exc:
        raise error(f"wechatauto.{name} import failed") from exc
    if any(getattr(module, attr, None) is None for attr in required):
        raise error(f"incompatible wechatauto.{name}: requires {', '.join(required)}")
    if os.environ.get("YUYU_STRICT_WECHATAUTO_SHA256") == "1":
        if hashlib.sha256(Path(inspect.getfile(module)).read_bytes()).hexdigest() != digest:
            raise error(f"wechatauto.{name} bytes changed; revalidation required")
    return module


def pinned_module():
    return driver_module("db", ("WeChatDB", "PAGE_SZ"), PINNED_DB_SHA256)


def fingerprint(file):
    file = Path(file)
    stat = file.stat()
    wal = Path(str(file) + "-wal")
    if wal.exists():
        ws = wal.stat()
        with wal.open("rb") as handle:
            header = handle.read(32)
        return stat.st_mtime_ns, stat.st_size, ws.st_mtime_ns, ws.st_size, header, stat.st_mtime, ws.st_mtime
    return stat.st_mtime_ns, stat.st_size, 0, 0, b"", stat.st_mtime, 0.0


def compatible_append(before, after):
    # 同一 WAL 世代只追加时，已验证的提交快照仍有效；主库 checkpoint/重置则重试。
    return before[:2] == after[:2] and before[4] == after[4] and after[3] >= before[3]


def _database_holders(files):
    class Process(ctypes.Structure):
        _fields_ = [('pid', wt.DWORD), ('started', wt.FILETIME)]

    class Info(ctypes.Structure):
        _fields_ = [('process', Process), ('app', wt.WCHAR * 256), ('service', wt.WCHAR * 64),
                    ('kind', ctypes.c_int), ('status', wt.DWORD), ('session', wt.DWORD),
                    ('restartable', wt.BOOL)]

    rm = ctypes.WinDLL("rstrtmgr")
    session, key = wt.DWORD(), ctypes.create_unicode_buffer(33)
    ref = ctypes.byref
    if rm.RmStartSession(ref(session), 0, key):
        return set()
    try:
        names = (wt.LPCWSTR * len(files))(*map(str, files))
        if rm.RmRegisterResources(session, len(files), names, 0, None, 0, None):
            return set()
        needed, count, reboot = wt.UINT(), wt.UINT(), wt.DWORD()
        entries = None
        for _ in range(5):
            status = rm.RmGetList(session, ref(needed), ref(count), entries, ref(reboot))
            if status == 0:
                return {entries[i].process.pid for i in range(count.value)}
            if status != 234 or not needed.value:
                break
            count.value = needed.value
            entries = (Info * count.value)()
        return set()
    finally:
        rm.RmEndSession(session)


def _process_tree():
    class Entry(ctypes.Structure):
        _fields_ = [('size', wt.DWORD), ('usage', wt.DWORD), ('pid', wt.DWORD),
                    ('heap', ctypes.c_size_t), ('module', wt.DWORD), ('threads', wt.DWORD),
                    ('parent', wt.DWORD), ('priority', wt.LONG), ('flags', wt.DWORD),
                    ('name', wt.WCHAR * 260)]

    kernel = ctypes.WinDLL('kernel32', use_last_error=True)
    kernel.CreateToolhelp32Snapshot.restype = wt.HANDLE
    snapshot = wt.HANDLE(kernel.CreateToolhelp32Snapshot(2, 0))
    if snapshot.value in (None, wt.HANDLE(-1).value):
        return {}
    try:
        tree, entry = {}, Entry()
        entry.size = ctypes.sizeof(entry)
        more = kernel.Process32FirstW(snapshot, ctypes.byref(entry))
        while more:
            tree[entry.pid] = (entry.parent, entry.name.lower())
            more = kernel.Process32NextW(snapshot, ctypes.byref(entry))
        return tree if ctypes.get_last_error() == 18 else {}  # ERROR_NO_MORE_FILES
    finally:
        kernel.CloseHandle(snapshot)


def _same_weixin_tree(pid, holders, tree):
    def root(current):
        seen = set()
        last = None
        while current in tree:
            parent, name = tree[current]
            if name.lower() != 'weixin.exe':
                break
            if current in seen:
                return None
            seen.add(current)
            last, current = current, parent
        return last

    owner = root(pid)
    return owner is not None and any(root(holder) == owner for holder in holders)


class WeChatSnapshots:
    def __init__(self, *, db_root, account_directory, account_id, generation, keys_file, workdir, stable_read=False):
        module = pinned_module()
        if Path(account_directory).name != account_directory or re.sub(r"_\w{4}$", "", account_directory) != account_id:
            raise ValueError("explicit account directory mismatch")
        self.account_id, self.generation = account_id, generation
        self.stable_read = stable_read
        self._quick_check_cache = {}
        self._stamp_version = getattr(module, "STAMP_VERSION", 3)
        root = Path(db_root).resolve()
        workdir = Path(workdir).resolve()
        if workdir == root or root in workdir.parents:
            raise ValueError("snapshot cache must be outside source account data")

        class ExistingKeysOnly(module.WeChatDB):
            def _load_or_extract_keys(db, master_key=None):
                # 独立缓存，只读用户原有 Key 文件；不调用旧构造器的提取/自愈/换号路径。
                # 兼容 wechatauto-replica 1.3+ 写入的 dpapi1: DPAPI 加密缓存格式。
                raw = Path(db.keys_file).read_bytes()
                if raw.startswith(b"dpapi1:"):
                    unprotect = getattr(module, "_unprotect_key_cache", None)
                    if callable(unprotect):
                        raw = unprotect(raw)
                    else:
                        try:
                            import base64
                            import win32crypt
                            blob = base64.b64decode(raw[len(b"dpapi1:"):])
                            _desc, raw = win32crypt.CryptUnprotectData(blob, None, None, None, 0)
                        except Exception:
                            raw = b""
                values = json.loads(raw.decode("utf-8-sig"))
                db._keys = {k:bytes.fromhex(v) for k,v in values.items()
                            if isinstance(v, str) and re.fullmatch(r"[0-9a-fA-F]{64}(?:[0-9a-fA-F]{32})?", v)}

            def _refresh_db_files(db):
                db._db_files = db._collect_db_files()

            def _auto_diagnose_key_failure(db, rel):
                raise SourceUnavailable("cached database key unavailable")

            def _page_valid(db, key, page, page_no, salt):
                if len(page) != module.PAGE_SZ:
                    return False
                mac_key = module._pbkdf2(key[:32], bytes(b ^ 0x3A for b in salt), 2)
                data = page[16:-64] if page_no == 1 else page[:-64]
                mac = hmac.new(mac_key, data + struct.pack("<I", page_no), hashlib.sha512).digest()
                return hmac.compare_digest(mac, page[-64:])

            def _decrypt_file(db, source, destination, key):
                with open(source, "rb") as handle:
                    first = handle.read(module.PAGE_SZ)
                    salt = key[32:] if len(key) == 48 else first[:16]
                    page, number = first, 1
                    while page:
                        if not db._page_valid(key, page, number, salt):
                            raise SourceUnavailable("database page authentication failed")
                        number += 1; page = handle.read(module.PAGE_SZ)
                return super()._decrypt_file(source, destination, key)

            def _merge_wal(db, destination, wal_path, key, from_frame):
                # 旧实现会静默略过坏页并合并未提交尾部。该域拒绝这些快照。
                with open(wal_path, "rb") as handle:
                    header = handle.read(32)
                    if len(header) != 32:
                        raise SourceUnavailable("WAL header incomplete")
                    salt = header[16:24]
                    with open(str(wal_path)[:-4], "rb") as original:
                        db_salt = key[32:] if len(key) == 48 else original.read(16)
                    last_commit, seen = 0, 0
                    frames = []
                    while True:
                        frame = handle.read(24 + module.PAGE_SZ)
                        if not frame:
                            break
                        if len(frame) != 24 + module.PAGE_SZ:
                            raise SourceUnavailable("WAL frame incomplete")
                        if frame[8:16] != salt:
                            break  # checkpoint 后保留的旧世代物理尾部。
                        page_no, commit = struct.unpack(">II", frame[:8])
                        if page_no <= 0:
                            raise SourceUnavailable("WAL page identity invalid")
                        if not db._page_valid(key, frame[24:], page_no, db_salt):
                            raise SourceUnavailable("WAL page authentication failed")
                        plain = module._decrypt_page(key, frame[24:], page_no)
                        valid = (plain[:16] == b"SQLite format 3\x00" if page_no == 1 and len(key) != 48 else
                                 plain[16:18] == b"\x01\x01" if page_no == 1 else plain[0] in (0, 2, 5, 10, 13))
                        if not valid:
                            raise SourceUnavailable("WAL decrypted page invalid")
                        seen += 1; last_commit = commit
                        frames.append(frame)
                    if seen and not last_commit:
                        raise SourceUnavailable("WAL transaction tail not committed")
                # 原合并器只接收已验证的当前世代完整前缀，不再扫描旧物理尾部。
                fd, private_wal = tempfile.mkstemp(prefix="yuyu-validated-", suffix=".wal", dir=db.workdir)
                try:
                    with os.fdopen(fd, "wb") as output:
                        output.write(header)
                        for frame in frames:
                            output.write(frame)
                    return super()._merge_wal(destination, private_wal, key, from_frame)
                finally:
                    Path(private_wal).unlink(missing_ok=True)

        self.db = ExistingKeysOnly(db_dir=str(root), account=account_directory, keys_file=str(Path(keys_file).resolve()), workdir=str(workdir))
        if self.db.wxid != account_id:
            raise SourceUnavailable("database account changed")

    def verify_process_owner(self, pid):
        if sys.platform != 'win32':
            return True
        if type(pid) is not int or pid <= 0:
            return False
        try:
            storage = Path(self.db.account_dir) / 'db_storage'
            files = [storage / name / (name + suffix) for name in ('contact', 'session')
                     for suffix in ('.db', '.db-wal')]
            if (storage / 'message').is_dir():
                files.extend(storage / shard for shard in self.shards()[:4])
            files = [file for file in files if file.is_file()]
            if not files:
                return False
            holders = _database_holders(files)
            return bool(holders) and (pid in holders or _same_weixin_tree(pid, holders, _process_tree()))
        except Exception:
            return False

    def shards(self):
        message = Path(self.db.account_dir) / "db_storage/message"
        return tuple("message" + os.sep + name for name in sorted(os.listdir(message)) if re.fullmatch(r"message_\d+\.db", name))

    def decode(self, row, maps):
        value = self.db._msg_row_to_dict(row, maps)
        if value["type"] == "文本" and "source" in row.keys():
            value["mentioned_self"] = self.mentions_self(row["source"])
        return value

    def mentions_self(self, source):
        if isinstance(source, bytes) and len(source) <= 8192:
            source = self.db._friendly_content(source, "文本")
        return mentions_account(source, self.account_id)

    def open(self, rel):
        if rel not in self.shards():
            raise SourceUnavailable("unknown message shard")
        return self._open_verified(rel)

    def open_contacts(self):
        return self._open_verified(os.path.join("contact", "contact.db"))

    def open_sessions(self):
        # 会话列表（session.db）与联系人库一样走同一套只读+WAL 校验；
        # 自动发现只读 username / is_hidden / sort_timestamp，不碰摘要正文。
        return self._open_verified(os.path.join("session", "session.db"))

    @staticmethod
    def _verify_proactive_contact_name(db, peer):
        # The UI selects by name. An inbound message alone cannot prove which chat is open.
        name = str(peer.get('displayName') or '').strip()
        normalized = norm_chat_name(name)
        exact, matches = set(), set()
        for uid, nick, remark in db.execute('SELECT username,nick_name,remark FROM contact'):
            if name and str(remark or nick or '').strip() == name:
                exact.add(uid)
            for label in (nick, remark):
                if normalized and norm_chat_name(label) == normalized:
                    matches.add(uid)
        if exact != {peer.get('chatId')} or matches != exact:
            raise SourceUnavailable('proactive target identity changed or ambiguous')

    def verify_proactive_private(self, peer):
        with self.open_contacts() as db:
            self._verify_proactive_contact_name(db, peer)

    def verify_group(self, peer):
        with self.open_contacts() as db:
            # 以 chatId（username）为唯一身份核对：自动发现出来的群显示名可能被截断、
            # 带备注或为空，拿昵称当唯一键会在名字变化时把本来能发的群判死。
            rows = db.execute(
                "SELECT c.username,r.id FROM contact c JOIN chat_room r ON r.username=c.username "
                "WHERE c.username=? AND c.username LIKE '%@chatroom'", (peer.get("chatId"),)
            ).fetchall()
            if len(rows) != 1:
                raise SourceUnavailable("test group identity changed or ambiguous")
            self._verify_proactive_contact_name(db, peer)
            members = db.execute(
                "SELECT c.username FROM chatroom_member m JOIN contact c ON c.id=m.member_id WHERE m.room_id=?",
                (rows[0][1],)
            ).fetchall()
            members = {row[0] for row in members}
            # 测试群用固定授权发送人核对；常规群发送人不固定，只要求本账号仍在群里。
            sender = peer.get("triggerSenderId")
            required = {self.account_id} | ({sender} if sender else set())
            if not required.issubset(members):
                raise SourceUnavailable("test group membership changed")
            return len(members)

    @contextmanager
    def _open_verified(self, rel):
        source = Path(self.db.account_dir) / "db_storage" / rel
        before = fingerprint(source)
        conn = self.db._open(rel)
        try:
            # 不接受旧库的 WAL 失败仅主库降级或陈旧缓存降级。
            dst = Path(self.db.workdir) / rel.replace(os.sep, "__")
            stamp_path = Path(str(dst) + ".stamp")
            try:
                stamp = stamp_path.read_text().split(",")
                ver = int(stamp[0]) if stamp else -1
                valid_v3 = len(stamp) == 6 and ver == 3 and int(stamp[5]) >= 0
                valid_v4 = len(stamp) >= 13 and ver == self._stamp_version and int(stamp[5]) >= 0
                if not (valid_v3 or valid_v4):
                    raise ValueError("invalid stamp")
                expected = (float(stamp[1]), int(stamp[2]), float(stamp[3]), int(stamp[4]))
            except (FileNotFoundError, ValueError) as exc:
                self._quick_check_cache.pop(rel, None)
                stamp_path.unlink(missing_ok=True)
                raise SourceUnavailable("incomplete snapshot stamp") from exc
            after = fingerprint(source)
            fresh_main = expected[:2] == (before[5], before[1])
            fresh_wal = before[3] <= expected[3] <= after[3] and before[6] <= expected[2] <= after[6]
            if not fresh_main or not fresh_wal or not compatible_append(before, after):
                raise SourceUnavailable("source changed during snapshot")
            if self.stable_read and expected[2:] != (after[6], after[3]):
                raise SourceUnavailable("source advanced before verification")
            dst_stat = dst.stat()
            cache_key = (dst_stat.st_ino, dst_stat.st_mtime_ns, dst_stat.st_size, tuple(stamp))
            if self.stable_read or self._quick_check_cache.get(rel) != cache_key:
                self._quick_check_cache.pop(rel, None)
                if any(row[0] != "ok" for row in conn.execute("PRAGMA quick_check")):
                    raise SourceUnavailable("snapshot quick_check failed")
                self._quick_check_cache[rel] = cache_key
            conn.execute("BEGIN")
            yield conn
            final = fingerprint(source)
            if not compatible_append(after, final) or (self.stable_read and after != final):
                raise SourceUnavailable("source changed during page read")
        finally:
            conn.close()


def mentions_account(source, account_id):
    if not isinstance(source, str) or len(source) > 8192 or "<!" in source.replace("<![CDATA[", ""):
        return False
    try:
        root = ElementTree.fromstring(source)
    except (ElementTree.ParseError, ValueError):
        return False
    if root.tag != "msgsource":
        return False
    mentions = root.findall("atuserlist")
    if len(mentions) != 1 or len(mentions[0]):
        return False
    return account_id in {item.strip() for item in (mentions[0].text or "").split(",")}

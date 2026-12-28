"""微信接入向导。每次执行只在标准输出返回一条 JSON。"""
import argparse
import importlib.metadata
import importlib.util
import json
import os
from pathlib import Path
import platform
import re
import shutil
import stat
import sys
import tempfile
import zipfile

sys.path.insert(0, str(Path(__file__).resolve().parent))
from yuyu_transport.discover import discover_chats
from yuyu_transport.wechat_snapshots import WeChatSnapshots, _database_holders, _process_tree, pinned_module
from yuyu_transport.windows_uia import uia_module


def failure(code, error, hint):
    return dict(ok=False, code=code, error=error, hint=hint)


def probe():
    try:
        version = importlib.metadata.version("wechatauto-replica")
    except importlib.metadata.PackageNotFoundError:
        version = None

    def available(load):
        try:
            load()
            return True
        except Exception:
            return False

    return dict(ok=True, pythonPath=sys.executable, pythonVersion=platform.python_version(),
                workerCompatible=sys.version_info[:2] == (3, 12) and sys.maxsize >= 2**32,
                canCreateVenv=all(importlib.util.find_spec(m) for m in ("venv", "ensurepip")),
                installed=version is not None, version=version,
                dbImportable=available(pinned_module), uiaImportable=available(uia_module))


def custom_roots():
    if sys.platform != "win32":
        return
    import winreg
    for app in ("Weixin", "WeChat"):
        try:
            with winreg.OpenKey(winreg.HKEY_CURRENT_USER, "Software\\Tencent\\" + app) as key:
                yield winreg.QueryValueEx(key, "FileSavePath")[0]
        except OSError:
            pass
    if os.getenv("APPDATA"):
        config = Path(os.environ["APPDATA"]) / "Tencent" / "xwechat" / "config"
        for file in config.glob("*.ini"):
            try:
                with file.open(encoding="utf-8-sig") as stream:
                    for line in stream.read(8192).splitlines():
                        yield line.partition("=")[2] or line
            except (OSError, UnicodeError):
                continue


def default_roots():
    home = Path.home()
    yield home / "Documents" / "xwechat_files"
    yield home / "xwechat_files"
    for raw in custom_roots():
        value = os.path.expandvars(str(raw).strip().strip('"'))
        if not value.startswith(("\\", "//")) and Path(value).is_absolute():
            folder = Path(value)
            yield folder if folder.name.lower() == "xwechat_files" else folder / "xwechat_files"


def key_status(directory):
    file = directory / "keys.json"
    count = 0
    try:
        data = json.loads(file.read_text(encoding="utf-8-sig"))
        if isinstance(data, dict):
            count = sum(1 for name, v in data.items() if name.strip() and isinstance(v, str)
                        and re.fullmatch(r"[a-fA-F0-9]{64}(?:[a-fA-F0-9]{32})?", v))
    except (OSError, ValueError):
        pass
    return dict(path=str(file), exists=file.is_file(), keyCount=count)


def _account_activity(folder, proc_tree):
    storage = folder / "db_storage"
    probe_files = []
    mtimes = []
    try:
        mtimes.append(folder.stat().st_mtime)
    except OSError:
        pass
    for rel in ("session/session.db", "session/session.db-wal", "contact/contact.db", "contact/contact.db-wal"):
        candidate = storage / rel
        if candidate.is_file():
            probe_files.append(candidate)
            try:
                mtimes.append(candidate.stat().st_mtime)
            except OSError:
                pass
    msg_dir = storage / "message"
    if msg_dir.is_dir():
        for wal in list(msg_dir.glob("message_*.db-wal"))[:4]:
            if wal.is_file():
                probe_files.append(wal)
                try:
                    mtimes.append(wal.stat().st_mtime)
                except OSError:
                    pass
    is_active = False
    if sys.platform == "win32" and probe_files and proc_tree:
        try:
            holders = _database_holders(probe_files[:6])
            is_active = any(proc_tree.get(pid, (None, ""))[1] == "weixin.exe" for pid in holders)
        except Exception:
            is_active = False
    return is_active, (max(mtimes) if mtimes else 0.0)


def scan_wechat(db_root=None, keys_dir=None):
    roots = [Path(db_root).absolute()] if db_root else default_roots()
    proc_tree = _process_tree() if sys.platform == "win32" else {}
    found, accounts = [], []
    for root in dict.fromkeys(roots):
        try:
            children = list(root.iterdir())
        except OSError:
            continue
        found.append(str(root))
        for folder in children:
            storage = folder / "db_storage"
            if not storage.is_dir():
                continue
            try:
                has_db = any(re.fullmatch(r"message_\d+\.db", f.name) and f.is_file()
                             for f in (storage / "message").glob("*.db"))
                is_active, mtime = _account_activity(folder, proc_tree)
            except OSError:
                continue
            accounts.append(dict(accountDirectory=folder.name, accountId=re.sub(r"_\w{4}$", "", folder.name),
                                 dbRoot=str(root), hasMessageDb=has_db, isActive=is_active, mtime=mtime))
    dirs = [Path(keys_dir).absolute()] if keys_dir else [Path.home() / ".dsh" / "yuyu-v3"]
    accounts.sort(key=lambda a: (0 if a["isActive"] else 1, -a["mtime"]))
    return dict(ok=True, dbRoots=found, accounts=accounts,
                keys=[key_status(d) for d in dict.fromkeys(dirs)])


def unpack_wheels(archive, workdir):
    """先检查全部条目，只把 wheel 以独占方式平铺写入本次安装目录。"""
    with zipfile.ZipFile(archive) as bundle:
        wheels = {}
        total = 0
        for item in bundle.infolist():
            name = item.orig_filename.replace("\\", "/")
            parts = name.rstrip("/").split("/")
            if (name.startswith("/") or ":" in name or "\0" in name
                    or any(not p or p.endswith((" ", ".")) for p in parts)
                    or stat.S_ISLNK(item.external_attr >> 16)):
                raise ValueError("unsafe zip path")
            leaf = parts[-1]
            if not item.is_dir() and leaf.lower().endswith(".whl"):
                total += item.file_size
                if (not re.fullmatch(r"[\w.+-]+\.whl", leaf, re.I) or leaf.lower() in wheels
                        or total > 512 * 1024 * 1024):
                    raise ValueError("invalid wheel bundle")
                wheels[leaf.lower()] = (item, leaf)
        if not wheels:
            raise ValueError("empty wheel bundle")
        max_bytes = 512 * 1024 * 1024
        written_total = 0
        for item, leaf in wheels.values():
            dest_path = Path(workdir) / leaf
            with bundle.open(item) as src, dest_path.open("xb") as dest:
                while True:
                    chunk = src.read(65536)
                    if not chunk:
                        break
                    written_total += len(chunk)
                    if written_total > max_bytes:
                        raise ValueError("wheel bundle exceeds unpacked limit")
                    dest.write(chunk)
    return dict(ok=True, wheelCount=len(wheels))


def _valid_hex_keys(raw):
    if not isinstance(raw, dict):
        return {}
    return {
        str(k): v
        for k, v in raw.items()
        if isinstance(k, str) and k.strip() and isinstance(v, str)
        and re.fullmatch(r"[0-9a-fA-F]{64}(?:[0-9a-fA-F]{32})?", v)
    }


def _keys_match_account(module, account_path, parsed):
    verify = getattr(module, "_verify_enc_key", None)
    page_sz = getattr(module, "PAGE_SZ", 4096)
    if not callable(verify):
        return None
    storage = account_path / "db_storage"
    preferred = ["session\\session.db", "session/session.db", "contact\\contact.db", "contact/contact.db"]
    candidates = [k for k in preferred if k in parsed] + [k for k in parsed if k not in preferred]
    checked = False
    for rel in candidates:
        db_file = storage / Path(*re.split(r"[\\/]", rel))
        if not db_file.is_file():
            continue
        try:
            with db_file.open("rb") as fh:
                page1 = fh.read(page_sz)
            if len(page1) < page_sz:
                continue
            checked = True
            if verify(bytes.fromhex(parsed[rel])[:32], page1):
                return True
        except Exception:
            continue
    return False if checked else None


def extract_keys(db_root, account_dir, output):
    """调用用户已安装的 wechatauto-replica 初始化当前已登录微信的本地数据库密钥。"""
    if not db_root or not account_dir or not output:
        return failure("keys.invalid-args", "缺少微信目录、账号或密钥输出路径",
                       "请先扫描并选中一个已登录的微信账号后再重试。")
    if Path(account_dir).name != account_dir or account_dir in (".", ".."):
        return failure("keys.invalid-account", "微信账号目录无效",
                       "请重新扫描并选择本机微信账号目录。")
    root = Path(db_root).resolve()
    account_path = root / account_dir
    if not (account_path / "db_storage").is_dir():
        return failure("keys.account-not-found", "未找到该微信账号的数据库目录",
                       "请确认微信 4.x 已登录且数据目录路径正确。")
    try:
        module = pinned_module()
    except Exception:
        return failure("driver.unavailable", "未检测到可用的 wechatauto-replica 驱动",
                       "请先在第 1 步完成驱动安装后再自动读取密钥。")

    workdir = tempfile.mkdtemp(prefix="yuyu-keyinit-")
    try:
        temp_keys = Path(workdir) / "keys.json"
        db = module.WeChatDB(
            db_dir=str(root),
            account=account_dir,
            keys_file=str(temp_keys),
            workdir=workdir,
        )
        raw_map = getattr(db, "_keys", None) or {}
        parsed = _valid_hex_keys({
            k: (v.hex() if isinstance(v, (bytes, bytearray)) else v)
            for k, v in raw_map.items()
        })
        if not parsed and temp_keys.is_file():
            try:
                raw_bytes = temp_keys.read_bytes()
                unprotect = getattr(module, "_unprotect_key_cache", None)
                if callable(unprotect):
                    raw_bytes = unprotect(raw_bytes)
                parsed = _valid_hex_keys(json.loads(raw_bytes.decode("utf-8-sig")))
            except (OSError, ValueError, UnicodeDecodeError):
                parsed = {}
        if not parsed:
            return failure(
                "keys.extract-failed",
                "未能从当前已登录微信读取到有效数据库密钥",
                "请确认微信 4.x 已登录对应账号且未被拦截，或展开下方手动导入 keys.json。",
            )

        matched_account = account_dir
        switched = False
        match_requested = _keys_match_account(module, account_path, parsed)
        if match_requested is False:
            # 多账号机器上当前登录的微信可能是另一个账号，核对并自动对齐，避免保存错配密钥。
            search_dirs = []
            db_acc = getattr(db, "account", None)
            if isinstance(db_acc, str) and db_acc and db_acc != account_dir:
                search_dirs.append(db_acc)
            try:
                for child in root.iterdir():
                    if child.is_dir() and child.name != account_dir and (child / "db_storage").is_dir():
                        if child.name not in search_dirs:
                            search_dirs.append(child.name)
            except OSError:
                pass
            found_match = None
            for cand in search_dirs:
                if _keys_match_account(module, root / cand, parsed) is True:
                    found_match = cand
                    break
            if not found_match:
                return failure(
                    "keys.account-mismatch",
                    "读取到的密钥与所选微信账号不匹配",
                    "请确认当前电脑登录的微信是您选中的账号，或切换到实际登录的账号后再点一键连接。",
                )
            matched_account = found_match
            switched = True

        out_path = Path(output).resolve()
        out_path.parent.mkdir(parents=True, exist_ok=True)
        tmp_out = out_path.with_name(out_path.name + f".{os.getpid()}.tmp")
        try:
            tmp_out.write_text(json.dumps(parsed, separators=(",", ":")), encoding="utf-8")
            os.replace(tmp_out, out_path)
        finally:
            tmp_out.unlink(missing_ok=True)
        return dict(
            ok=True,
            outputPath=str(out_path),
            keyCount=len(parsed),
            accountDirectory=matched_account,
            accountId=re.sub(r"_\w{4}$", "", matched_account),
            switchedAccount=switched,
        )
    except Exception:
        return failure(
            "keys.extract-failed",
            "自动读取微信数据库密钥失败",
            "请确认微信 4.x 已登录对应账号（可尝试保持微信打开后重试），或展开下方手动导入 keys.json。",
        )
    finally:
        shutil.rmtree(workdir, ignore_errors=True)


def run(argv):
    parser = argparse.ArgumentParser(add_help=False, allow_abbrev=False)
    for name in ("action", "db-root", "account-dir", "account-id", "keys-file",
                 "keys-dir", "workdir", "output", "archive"):
        parser.add_argument("--" + name)
    args = parser.parse_args(argv)
    if args.action == "probe":
        return probe()
    if args.action == "scan-wechat":
        return scan_wechat(args.db_root, args.keys_dir)
    if args.action == "extract-keys":
        return extract_keys(args.db_root, args.account_dir, args.output)
    if args.action == "discover":
        try:
            source = WeChatSnapshots(db_root=args.db_root, account_directory=args.account_dir,
                                     account_id=args.account_id, generation="wizard",
                                     keys_file=args.keys_file, workdir=args.workdir)
            return dict(ok=True, **discover_chats(source, wizard=True))
        except Exception:
            return failure("discovery.failed", "无法读取会话清单", "请检查驱动、账号目录和导入的密钥是否匹配。")
    if args.action == "unpack-wheels":
        try:
            return unpack_wheels(args.archive, args.workdir)
        except Exception:
            return failure("archive.invalid", "离线包无效或路径不安全", "请提供包含 wheel 的 ZIP 压缩包。")
    return failure("wizard.action", "无法识别向导操作", "请检查 action 参数。")


if __name__ == "__main__":
    # 驱动和原生扩展可能直接向 stdout 写日志。保留独立的结果管道。
    with os.fdopen(os.dup(1), "w", encoding="utf-8") as result, open(os.devnull, "w") as sink:
        os.dup2(sink.fileno(), 1)
        os.dup2(sink.fileno(), 2)
        try:
            response = run(sys.argv[1:])
        except (Exception, SystemExit):
            response = failure("wizard.failed", "向导操作失败", "请检查参数与本地文件权限。")
        print(json.dumps(response, separators=(",", ":")), file=result)

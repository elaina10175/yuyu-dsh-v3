"""Pluggable external WeChat reader/UI adapter loader.

This repository is an architecture showcase for the Yuyu delivery ledger,
scoped memory engine, and zero-focus UIA transport protocol. It deliberately
does **not** bundle any proprietary WeChat database decryptor, key extractor,
or third-party UIA wrapper.

To connect a compatible local adapter at runtime, set:

    YUYU_WECHAT_ADAPTER=<python_package_name>

Optional integrity pinning (recommended when running in production):

    YUYU_WECHAT_ADAPTER_DB_SHA256=<expected_sha256_of_db_module>
    YUYU_WECHAT_ADAPTER_UIA_SHA256=<expected_sha256_of_uia_driver_module>

Expected optional submodules on `<python_package_name>`:
- `.db`: exposes `WeChatDB` (read-only snapshot decoding)
- `.uia_driver`: exposes `WeChatUIA`, `win32gui` (fallback UIA window adapter)
- `.media`: exposes `MediaDownloader` (local image cache reader)
- `.accessibility`: exposes optional `wake(hwnd)` / `version_for_pid(pid)` hooks
"""

from pathlib import Path
import hashlib
import importlib
import inspect
import os

ADAPTER_ENV = "YUYU_WECHAT_ADAPTER"
DB_SHA256_ENV = "YUYU_WECHAT_ADAPTER_DB_SHA256"
UIA_SHA256_ENV = "YUYU_WECHAT_ADAPTER_UIA_SHA256"


def _source_unavailable(message):
    from .database_reader import SourceUnavailable
    return SourceUnavailable(message)


def adapter_package_name():
    name = os.environ.get(ADAPTER_ENV, "").strip()
    return name or None


def _verify_module_sha256(module, expected_sha256, label):
    if not expected_sha256:
        return
    try:
        actual = hashlib.sha256(Path(inspect.getfile(module)).read_bytes()).hexdigest()
    except Exception as exc:
        raise _source_unavailable(f"{label} integrity check failed: {exc}") from exc
    if actual.lower() != expected_sha256.strip().lower():
        raise _source_unavailable(f"{label} bytes changed; revalidation required")


def load_adapter_submodule(submodule, *, expected_sha256=None, required=True):
    pkg = adapter_package_name()
    if not pkg:
        if required:
            raise _source_unavailable(
                f"External WeChat adapter not configured. Set {ADAPTER_ENV} to a compatible adapter package."
            )
        return None
    try:
        module = importlib.import_module(f"{pkg}.{submodule}")
    except Exception as exc:
        if required:
            raise _source_unavailable(f"Unable to import {pkg}.{submodule}: {exc}") from exc
        return None
    _verify_module_sha256(module, expected_sha256, f"{pkg}.{submodule}")
    return module


def load_db_module(expected_sha256=None):
    pin = expected_sha256 if expected_sha256 is not None else os.environ.get(DB_SHA256_ENV, "")
    return load_adapter_submodule("db", expected_sha256=pin, required=True)


def load_uia_driver(expected_sha256=None):
    pin = expected_sha256 if expected_sha256 is not None else os.environ.get(UIA_SHA256_ENV, "")
    return load_adapter_submodule("uia_driver", expected_sha256=pin, required=True)


def load_media_module(required=False):
    return load_adapter_submodule("media", required=required)


def load_accessibility_module():
    return load_adapter_submodule("accessibility", required=False)

"""由 OS 在进程退出时释放的 v3 账号写入锁；不以 PID 文件替代互斥。"""
import hashlib
import os
import time
from pathlib import Path


class OwnerBusy(RuntimeError):
    pass


class AccountOwner:
    def __init__(self, directory, account_id):
        if not isinstance(account_id, str) or not account_id.strip():
            raise ValueError("account_id required")
        directory = Path(directory).resolve()
        directory.mkdir(parents=True, exist_ok=True)
        self.path = directory / (hashlib.sha256(account_id.encode()).hexdigest() + ".lock")
        self._file = None
        self.acquired_at = None

    def acquire(self):
        if self._file is not None:
            raise RuntimeError("owner already acquired")
        handle = open(self.path, "a+b", buffering=0)
        if handle.seek(0, os.SEEK_END) == 0:
            handle.write(b"0")
        handle.seek(0)
        try:
            if os.name == "nt":
                import msvcrt
                msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as exc:
            handle.close()
            raise OwnerBusy("account already owned by another v3 transport") from exc
        self._file = handle
        self.acquired_at = int(time.time() * 1000)
        return self

    def close(self):
        if self._file is not None:
            self._file.close()
            self._file = None

    def __enter__(self):
        return self.acquire()

    def __exit__(self, *_):
        self.close()

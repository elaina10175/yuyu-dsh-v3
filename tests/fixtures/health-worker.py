"""只用于测试的假 worker：按真实 worker 的协议打 hello / state / health 行。

第一拍心跳是健康的，之后模拟一次持续的源读取失败，用来验证
「最近成功读取」与「最近失败」在宿主侧被分开保存、且能落进 status.json。
"""
import json
import os
import sys
import threading
import time

now = lambda: int(time.time() * 1000)


def watch_stdin():
    """宿主停止时会关掉 stdin；读到 EOF 就立刻退出，别让 stop() 等 5 秒。"""
    try:
        while sys.stdin.readline():
            pass
    except Exception:
        pass
    os._exit(0)


threading.Thread(target=watch_stdin, daemon=True).start()


def emit(payload):
    sys.stdout.write(json.dumps(payload) + "\n")
    sys.stdout.flush()


emit({
    "type": "hello",
    "pid": os.getpid(),
    "startedAt": now(),
    "owner": {"held": True, "acquiredAt": now() - 5000},
    "build": {"python": "fixture", "transportHash": "a" * 64, "startedAt": now()},
})
emit({"type": "state", "state": "loading-ui"})
emit({"type": "state", "state": "ready"})

beats = 0
while True:
    beats += 1
    failing = beats >= 2
    emit({
        "type": "health",
        "at": now(),
        "readAttempts": beats,
        "lastReadOkAt": now() if not failing else now() - 5000,
        "lastReadFailureAt": now() if failing else None,
        "lastReadFailureCode": "source-unavailable" if failing else None,
        "consecutiveReadFailures": 1 if failing else 0,
        "inboundUnacked": 0,
        "oldestInboundAt": None,
        "openCommands": 0,
        # 下面这些字段不属于健康协议，应当被宿主丢弃。
        "path": "C:/secret/path",
        "text": "不该出现在状态里的正文",
    })
    time.sleep(0.3)

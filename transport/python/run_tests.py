"""兼容现役 embedded Python 的隔离 _pth，不改动其安装或 site 配置。"""
from pathlib import Path
import sys
import unittest
import json
import sqlite3
from datetime import datetime, timezone

root = Path(__file__).resolve().parent
sys.path.insert(0, str(root))
result = unittest.TextTestRunner(verbosity=2).run(unittest.defaultTestLoader.discover(str(root / "tests")))
report = dict(at=datetime.now(timezone.utc).isoformat(), python=sys.version.split()[0], sqlite=sqlite3.sqlite_version,
              tests=result.testsRun, failures=len(result.failures), errors=len(result.errors),
              liveWeChatUsed=False, limits=["脱敏数据库页、spool 与 OS 锁测试；未启动真实数据库读取或 UIA 发送"])
report_file = root.parents[1] / "artifacts" / "python-transport-probe.json"
report_file.parent.mkdir(parents=True, exist_ok=True)
report_file.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
sys.exit(0 if result.wasSuccessful() else 1)

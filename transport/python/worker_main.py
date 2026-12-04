"""兼容 embedded Python 的隔离路径；由 DSH 子进程管理器启动。"""
from pathlib import Path
import sys
sys.path.insert(0,str(Path(__file__).resolve().parent))
from yuyu_transport.worker import main
main()

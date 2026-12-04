"""transport 构建指纹。

算法与 src/host/build.js 完全一致：按相对路径排序，每个文件写入
「相对路径 \\0 文件 sha256 \\n」，再对整串取 sha256。宿主用同一算法比对
磁盘上的 transport 与正在运行的 worker，证明两边加载的是同一份代码。
"""
import hashlib
import sys
from pathlib import Path


def transport_fingerprint(root):
    root = Path(root)
    files = sorted(
        (p for p in root.rglob('*.py') if '__pycache__' not in p.parts),
        key=lambda p: p.relative_to(root).as_posix(),
    )
    outer = hashlib.sha256()
    for path in files:
        rel = path.relative_to(root).as_posix()
        inner = hashlib.sha256(path.read_bytes()).hexdigest()
        outer.update(rel.encode('utf-8'))
        outer.update(b'\x00')
        outer.update(inner.encode('ascii'))
        outer.update(b'\n')
    return outer.hexdigest(), len(files)


def build_info(root):
    try:
        digest, count = transport_fingerprint(root)
    except OSError:
        digest, count = None, 0
    return {'python': '%d.%d.%d' % sys.version_info[:3], 'transportHash': digest, 'files': count}

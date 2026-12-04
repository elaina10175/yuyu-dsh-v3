import tempfile
import unittest
from pathlib import Path

from yuyu_transport.build import build_info, transport_fingerprint

# 与 tests/build.test.mjs 使用同一夹具与同一期望值：两侧算法必须一致。
# 夹具必须用 write_bytes 写入，Windows 文本模式会把 \n 换成 \r\n，指纹就对不上了。
FIXTURE = '290e11af131ff07893d702eef75526fac3353771507a4972b5ab7a8944964241'


def fixture(root):
    root.mkdir(parents=True, exist_ok=True)
    (root / 'sub').mkdir()
    (root / 'a.py').write_bytes(b'print(1)\n')
    (root / 'sub' / 'c.py').write_bytes(b'x=1\n')
    return root


class BuildTests(unittest.TestCase):
    def test_fingerprint_matches_host_algorithm(self):
        with tempfile.TemporaryDirectory() as tmp:
            digest, count = transport_fingerprint(fixture(Path(tmp)))
            self.assertEqual(count, 2)
            self.assertEqual(digest, FIXTURE)

    def test_fingerprint_ignores_pycache_and_non_python(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = fixture(Path(tmp))
            before, _ = transport_fingerprint(root)
            (root / '__pycache__').mkdir()
            (root / '__pycache__' / 'cached.py').write_bytes(b'ignored=1\n')
            (root / 'notes.txt').write_bytes(b'not python\n')
            self.assertEqual(transport_fingerprint(root)[0], before)
            (root / 'a.py').write_bytes(b'print(2)\n')
            self.assertNotEqual(transport_fingerprint(root)[0], before)

    def test_build_info_shape(self):
        with tempfile.TemporaryDirectory() as tmp:
            info = build_info(Path(tmp))
            self.assertRegex(info['python'], r'^\d+\.\d+\.\d+$')
            self.assertEqual(info['files'], 0)
            # 空目录也要给出确定的 64 位哈希，便于与宿主比对「同一份代码」。
            self.assertRegex(info['transportHash'], r'^[a-f0-9]{64}$')


if __name__ == '__main__':
    unittest.main()

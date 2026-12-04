import { execFileSync } from 'node:child_process';

let cached = null;

function probe(bin) {
  if (!bin) return null;
  try {
    execFileSync(bin, ['--version'], { stdio: 'ignore', timeout: 5000 });
    return bin;
  } catch {
    return null;
  }
}

export function resolveTestPython() {
  if (cached) return cached;
  const candidates = [
    process.env.YUYU_TEST_PYTHON,
    process.env.PYTHON,
    ...(process.platform === 'win32' ? ['python.exe', 'python'] : ['python3', 'python']),
  ].filter(Boolean);
  for (const bin of candidates) {
    const ok = probe(bin);
    if (ok) {
      cached = ok;
      return ok;
    }
  }
  if (process.platform === 'win32') {
    try {
      const pyExe = execFileSync('py', ['-3', '-c', 'import sys; print(sys.executable)'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: 5000,
      }).trim();
      if (pyExe && probe(pyExe)) {
        cached = pyExe;
        return pyExe;
      }
    } catch {}
  }
  return process.platform === 'win32' ? 'python' : 'python3';
}

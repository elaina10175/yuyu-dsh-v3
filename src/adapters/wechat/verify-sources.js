import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const entrypoint = fileURLToPath(new URL('../../../transport/python/verify_sources_main.py', import.meta.url));
const unavailable = Object.freeze({ status: 'unavailable' });

export function createWechatSourceVerifier({ getConfig, env }) {
  const active = new Map();
  return async (sources, signal) => {
    const config = getConfig();
    if (!config || signal?.aborted) return unavailable;
    const binding = Object.fromEntries(['dbRoot', 'accountDirectory', 'accountId', 'generation', 'keysFile']
      .map(key => [key, config[key]]));
    const key = JSON.stringify([config.pythonPath, binding, sources]);
    if (!active.has(key)) {
      if (active.size >= 2) return unavailable;
      const executable = /[\\/]/u.test(config.pythonPath) ? path.resolve(config.pythonPath) : config.pythonPath;
      const resolved = { ...binding, dbRoot: path.resolve(binding.dbRoot), keysFile: path.resolve(binding.keysFile) };
      active.set(key, verify(executable, resolved, sources, env).finally(() => active.delete(key)));
    }
    const checked = await active.get(key);
    const latest = getConfig();
    return !signal?.aborted && latest?.pythonPath === config.pythonPath &&
      Object.keys(binding).every(field => latest[field] === binding[field]) ? checked : unavailable;
  };
}

async function verify(pythonPath, config, sources, env) {
  let workdir;
  try {
    workdir = await mkdtemp(path.join(tmpdir(), 'yuyu-source-'));
    const request = JSON.stringify({ config, sources, workdir });
    if (Buffer.byteLength(request) > 128 * 1024) return unavailable;
    return await new Promise(resolve => {
      const child = spawn(pythonPath, ['-B', entrypoint], {
        cwd: workdir, windowsHide: true, env, stdio: ['pipe', 'pipe', 'ignore'],
      });
      // Leave room for the local HTTP response inside Coopanion's 3 s deadline.
      const timer = setTimeout(() => child.kill(), 2300);
      let output = '';
      child.on('error', () => {});
      child.stdin.on('error', () => {});
      child.stdout.setEncoding('utf8').on('data', chunk => {
        if (output.length + chunk.length > 1024) child.kill();
        else output += chunk;
      });
      child.once('close', code => {
        clearTimeout(timer);
        if (code === 0) {
          try {
            const result = JSON.parse(output);
            if (result.status === 'valid') return resolve({ status: 'valid' });
            if (result.status === 'changed' && sources.some(proof => proof.sourceEventId === result.sourceEventId)) {
              return resolve(result);
            }
          } catch {}
        }
        resolve(unavailable);
      });
      child.stdin.end(request);
    });
  } catch {
    return unavailable;
  } finally {
    if (workdir) await rm(workdir, { recursive: true, force: true }).catch(() => {});
  }
}

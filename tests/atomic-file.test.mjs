import { EmbeddingHub } from '../src/memory/embedding-hub.js';
import childProcess, { execFileSync } from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { writeFileDurableAtomic, writeFileDurableAtomicSync } from '../src/host/atomic-file.js';

test('Windows ACL 仅在文件系统不支持时降级，拒绝访问时保留原文件', { skip: process.platform !== 'win32' }, async t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'yuyu-acl-'));
  const file = path.join(dir, 'key');
  const root = process.env.SystemRoot;
  const windir = process.env.WINDIR;
  const originalExecFile = childProcess.execFile;
  t.after(() => {
    childProcess.execFile = originalExecFile;
    t.mock.restoreAll();
    syncBuiltinESMExports();
    if (root) process.env.SystemRoot = root;
    if (windir) process.env.WINDIR = windir;
    else delete process.env.WINDIR;
    rmSync(dir, { recursive: true, force: true });
  });
  delete process.env.SystemRoot;
  process.env.WINDIR = dir;
  let detail = 'Incorrect function.';
  function run(exe) {
    assert.equal(path.dirname(exe), path.join(dir, 'System32'));
    if (exe.endsWith('whoami.exe')) return 'S-1-5-21-1';
    throw Object.assign(Error(detail), { code: 1, stderr: file + ': ' + detail });
  }
  t.mock.method(childProcess, 'execFileSync', run);
  childProcess.execFile = (exe, args, options, done) => {
    try { done(null, { stdout: run(exe) }); } catch (error) { done(error); }
  };
  syncBuiltinESMExports();
  const atomic = await import('../src/host/atomic-file.js?acl-test');
  const opts = { ownerOnly: true };
  atomic.writeFileDurableAtomicSync(file, 'sync', opts);
  assert.equal(readFileSync(file, 'utf8'), 'sync');
  detail = 'The request is not supported.';
  await atomic.writeFileDurableAtomic(file, 'async', opts);
  for (detail of ['Access is denied.', 'Unexpected failure.']) {
    assert.throws(() => atomic.writeFileDurableAtomicSync(file, 'bad', opts), { message: detail });
    await assert.rejects(atomic.writeFileDurableAtomic(file, 'bad', opts), { message: detail });
  }
  assert.equal(readFileSync(file, 'utf8'), 'async');
  assert.deepEqual(readdirSync(dir), ['key']);
});

test('writeFileDurableAtomic creates parent dirs, overwrites cleanly, and leaves zero tmp files', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'yuyu-atomic-async-'));
  try {
    const file = path.join(dir, 'nested', 'state.json');
    await writeFileDurableAtomic(file, '{"step":1}\n');
    assert.equal(readFileSync(file, 'utf8'), '{"step":1}\n');

    await writeFileDurableAtomic(file, '{"step":2,"ok":true}\n');
    assert.equal(readFileSync(file, 'utf8'), '{"step":2,"ok":true}\n');

    const files = readdirSync(path.dirname(file));
    assert.deepEqual(files, ['state.json']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('writeFileDurableAtomic respects AbortSignal without clobbering existing target or leaking tmp files', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'yuyu-atomic-abort-'));
  try {
    const file = path.join(dir, 'target.json');
    await writeFileDurableAtomic(file, '{"kept":true}');

    const ac = new AbortController();
    ac.abort(new Error('cancelled'));
    await assert.rejects(() => writeFileDurableAtomic(file, '{"clobbered":true}', { signal: ac.signal }), /cancelled/);
    assert.equal(readFileSync(file, 'utf8'), '{"kept":true}');
    assert.deepEqual(readdirSync(dir), ['target.json']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('writeFileDurableAtomicSync writes empty and non-empty payloads and cleans up tmp files', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'yuyu-atomic-sync-'));
  try {
    const file = path.join(dir, 'sub', 'cache.json');
    writeFileDurableAtomicSync(file, '');
    assert.equal(readFileSync(file, 'utf8'), '');

    writeFileDurableAtomicSync(file, Buffer.from('{"persona":"羽羽"}', 'utf8'), { mode: 0o600, ownerOnly: true });
    if (process.platform === 'win32') {
      const configFile = path.join(dir, 'embedding.json');
      new EmbeddingHub({ configFile }).saveConfig({ apiKey: 'fixture' });
      for (const target of [file, configFile]) {
        const acl = execFileSync(path.join(process.env.SystemRoot, 'System32', 'icacls.exe'), [target], { encoding: 'utf8' });
        assert.doesNotMatch(acl, /\(I\)/);
        assert.equal(acl.match(/\(F\)/g)?.length, 1);
      }
    }
    assert.equal(readFileSync(file, 'utf8'), '{"persona":"羽羽"}');
    assert.deepEqual(readdirSync(path.dirname(file)), ['cache.json']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

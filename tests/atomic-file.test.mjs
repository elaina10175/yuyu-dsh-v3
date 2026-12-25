import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { writeFileDurableAtomic, writeFileDurableAtomicSync } from '../src/host/atomic-file.js';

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

    writeFileDurableAtomicSync(file, Buffer.from('{"persona":"羽羽"}', 'utf8'));
    assert.equal(readFileSync(file, 'utf8'), '{"persona":"羽羽"}');
    assert.deepEqual(readdirSync(path.dirname(file)), ['cache.json']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

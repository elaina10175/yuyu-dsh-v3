import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { closeSync, fsyncSync, mkdirSync, openSync, renameSync, unlinkSync, writeSync } from 'node:fs';
import { mkdir, open, rename, unlink } from 'node:fs/promises';
import path from 'node:path';

// Windows 忽略 POSIX 的组/其他权限位。敏感文件在写入任何内容前先收紧临时文件的 ACL。
const run = promisify(execFile);
async function restrictToUser(file) {
  const system = path.join(process.env.SystemRoot, 'System32');
  const options = { windowsHide: true, timeout: 5000 };
  const { stdout } = await run(path.join(system, 'whoami.exe'), ['/user', '/fo', 'csv', '/nh'], options);
  const sid = stdout.match(/S-1-[\d-]+/)?.[0];
  if (!sid) throw Error('无法确认当前 Windows 用户');
  await run(path.join(system, 'icacls.exe'), [file, '/inheritance:r', '/grant:r', '*' + sid + ':F'], options);
}

function toBuffer(content, encoding) {
  if (Buffer.isBuffer(content)) return content;
  if (ArrayBuffer.isView(content)) return Buffer.from(content.buffer, content.byteOffset, content.byteLength);
  return Buffer.from(String(content ?? ''), encoding);
}

/**
 * 落盘型异步原子写入：写临时文件并 fsync 刷盘关闭后，再 rename 替换目标文件，
 * 防止意外断电时因文件系统元数据与页缓存不同步留下全 0x00 空字节文件。
 */
export async function writeFileDurableAtomic(file, content, { mode = 0o600, signal, encoding = 'utf8', ownerOnly = false } = {}) {
  signal?.throwIfAborted();
  await mkdir(path.dirname(file), { recursive: true });
  const pending = `${file}.${randomUUID()}.tmp`;
  let handle = null;
  try {
    handle = await open(pending, 'wx', mode);
    if (ownerOnly && process.platform === 'win32') await restrictToUser(pending);
    const data = toBuffer(content, encoding);
    for (let offset = 0; offset < data.length;) {
      const { bytesWritten } = await handle.write(data, offset, data.length - offset, offset);
      if (bytesWritten <= 0) throw new Error('原子写入临时文件未推进字节');
      offset += bytesWritten;
    }
    await handle.sync();
    await handle.close();
    handle = null;
    signal?.throwIfAborted();
    await rename(pending, file);
  } finally {
    if (handle) await handle.close().catch(() => {});
    await unlink(pending).catch(() => {});
  }
}

/**
 * 落盘型同步原子写入：写临时文件并 fsyncSync 刷盘关闭后，再 renameSync 替换目标文件。
 */
export function writeFileDurableAtomicSync(file, content, { mode = 0o600, encoding = 'utf8' } = {}) {
  mkdirSync(path.dirname(file), { recursive: true });
  const pending = `${file}.${randomUUID()}.tmp`;
  let fd = null;
  try {
    fd = openSync(pending, 'wx', mode);
    const data = toBuffer(content, encoding);
    for (let offset = 0; offset < data.length;) {
      const written = writeSync(fd, data, offset, data.length - offset, offset);
      if (written <= 0) throw new Error('同步原子写入临时文件未推进字节');
      offset += written;
    }
    fsyncSync(fd);
    closeSync(fd);
    fd = null;
    renameSync(pending, file);
  } finally {
    if (fd !== null) {
      try { closeSync(fd); } catch {}
    }
    try { unlinkSync(pending); } catch {}
  }
}

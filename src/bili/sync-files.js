import { isUtf8 } from 'node:buffer';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';

export function serialQueue() {
  let tail = Promise.resolve();
  return {
    run(work) {
      const result = tail.then(work);
      tail = result.catch(() => {});
      return result;
    },
    idle: () => tail,
  };
}

export async function readOptional(file) {
  try {
    const bytes = await readFile(file);
    if (!isUtf8(bytes)) throw new Error('同步文件的编码必须为 UTF-8');
    return bytes.toString('utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

export async function atomicWrite(file, value, signal) {
  signal?.throwIfAborted();
  await mkdir(path.dirname(file), { recursive: true });
  const pending = `${file}.${randomUUID()}.pending`;
  try {
    await writeFile(pending, value, { flag: 'wx', mode: 0o600 });
    signal?.throwIfAborted();
    await rename(pending, file);
  } finally {
    await unlink(pending).catch(() => {});
  }
}

// Both delimiters own their full lines. Existing whitespace outside those lines is preserved.
export function upsertMarkedSection(markdown, begin, end, section) {
  const bom = markdown.startsWith('\uFEFF') ? '\uFEFF' : '';
  const body = markdown.slice(bom.length);
  const eol = body.match(/\r\n|\n|\r/u)?.[0] ?? '\n';
  const start = body.indexOf(begin);
  const finish = body.indexOf(end);
  const format = newline => section.replace(/\n/gu, newline);
  if (start === -1 && finish === -1) {
    if (!section) return markdown;
    const frontmatter = body.match(/^---[ \t]*(?:\r\n|\n|\r)[\s\S]*?^---[ \t]*(?:\r\n|\n|\r|$)/mu);
    const offset = frontmatter?.index === 0 ? frontmatter[0].length : 0;
    const prefix = body.slice(0, offset);
    return bom + prefix + (prefix && !/[\r\n]$/u.test(prefix) ? eol : '') + format(eol) + eol + body.slice(offset);
  }

  const afterEnd = finish + end.length;
  const openingBreak = body.slice(start + begin.length).match(/^(\r\n|\n|\r)/u)?.[0];
  const closingBreak = body.slice(afterEnd).match(/^(\r\n|\n|\r)/u)?.[0] ?? '';
  if (start < 0 || finish <= start || !openingBreak ||
      (start > 0 && !/[\r\n]/u.test(body[start - 1])) || !/[\r\n]/u.test(body[finish - 1]) ||
      (!closingBreak && afterEnd !== body.length) ||
      body.indexOf(begin, start + begin.length) !== -1 || body.indexOf(end, afterEnd) !== -1) {
    throw new Error('SurfCore Markdown 的同步定界块不完整或重复');
  }
  return bom + body.slice(0, start) + (section ? format(openingBreak) + closingBreak : '') +
    body.slice(afterEnd + closingBreak.length);
}

export async function writeMarkedSection(file, begin, end, section, signal) {
  const previous = await readOptional(file) ?? '';
  const next = upsertMarkedSection(previous, begin, end, section);
  if (next !== previous) await atomicWrite(file, next, signal);
}

export const syncDefaults = {
  syncState: 'pending-sync', pendingCleanup: false, biliWritten: false, lastVerifiedAt: null,
};

export function readSyncState(raw) {
  const result = { ...syncDefaults };
  for (const key of Object.keys(result)) if (Object.hasOwn(raw, key)) result[key] = raw[key];
  if (!['synced', 'pending-sync', 'pending-cleanup', 'disabled-clean'].includes(result.syncState) ||
      typeof result.pendingCleanup !== 'boolean' || typeof result.biliWritten !== 'boolean' ||
      (Object.hasOwn(raw, 'biliPreview') && typeof raw.biliPreview !== 'string') ||
      (result.lastVerifiedAt !== null && !Number.isFinite(result.lastVerifiedAt))) throw new Error('同步状态无效');
  return result;
}

export async function writeExport(target, legacy, begin, end, section, signal) {
  // Remove the old export first so a failed migration never publishes both copies.
  if (legacy) await writeMarkedSection(legacy, begin, end, '', signal);
  await writeIndependent(target, section, signal);
}

export async function writeIndependent(target, section, signal) {
  const previous = await readFile(target).catch(error => {
    if (error.code === 'ENOENT') return Buffer.alloc(0);
    throw error;
  });
  const next = section ? section + '\n' : '';
  if (!previous.equals(Buffer.from(next))) await atomicWrite(target, next, signal);
}

export async function inspectExport(target, section) {
  try {
    const actual = await readOptional(target);
    return { matches: (actual ?? '') === (section ? section + '\n' : ''), written: Boolean(actual?.trim()) };
  } catch {
    return null;
  }
}

export async function exportMatches(target, legacy, begin, end, section) {
  try {
    if (!(await inspectExport(target, section))?.matches) return false;
    const old = legacy && await readOptional(legacy);
    return !old || (!old.includes(begin) && !old.includes(end));
  } catch {
    return false;
  }
}

export async function backupCorrupt(file, now, signal) {
  const backupPath = file.replace(/\.json$/u, `.corrupt-${now()}-${randomUUID()}.json`);
  await atomicWrite(backupPath, await readFile(file), signal);
  return backupPath;
}

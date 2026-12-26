import { readFileSync } from 'node:fs';
import { readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeFileDurableAtomic } from './atomic-file.js';

export const PANEL_ASSETS = Object.freeze([
  'happy.webp', 'proud.webp', 'shy.webp', 'sleepy.webp', 'pout.webp',
  'sheet.webp', 'diary.webp', 'moon.webp', 'memory-jars.webp', 'avatar.webp',
]);
export const ASSET_UPLOAD_LIMIT = 8 * 1024 * 1024;
const defaultAssetsDir = fileURLToPath(new URL('../client/assets/', import.meta.url));
const slots = PANEL_ASSETS.map(name => name.slice(0, -5));

function normalizeSlot(value) {
  const slot = slots.find(name => value === name || value === name + '.webp');
  if (!slot) throw Error('未知面板资源槽位');
  return slot;
}

function imageMime(buffer) {
  if (buffer.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return 'image/png';
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'image/jpeg';
  const header = buffer.toString('latin1', 0, 12);
  if (header.startsWith('RIFF') && header.slice(8) === 'WEBP') return 'image/webp';
  if (header.startsWith('GIF87a') || header.startsWith('GIF89a')) return 'image/gif';
  throw Error('请上传 PNG、JPEG、WebP 或 GIF 图片');
}

export async function builtInAsset(fileName, assetsDir = defaultAssetsDir) {
  if (!PANEL_ASSETS.includes(fileName)) throw Error('未知面板资源文件');
  const buffer = await readFile(path.join(assetsDir, fileName));
  return { buffer, contentType: 'image/webp', customized: false, updatedAt: null };
}

export function createPanelAssets({ customDir, assetsDir }) {
  const metaFile = path.join(customDir, 'meta.json');
  const customFile = slot => path.join(customDir, slot + '.custom');
  let meta = {};
  try {
    meta = JSON.parse(readFileSync(metaFile, 'utf8')) ?? {};
  } catch (error) {
    if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
  }

  function list() {
    const urls = {};
    const items = slots.map(slot => {
      const fileName = slot + '.webp';
      const updatedAt = meta[slot]?.updatedAt ?? null;
      const url = '/api/yuyu/assets/' + fileName + (updatedAt ? '?v=' + updatedAt : '');
      urls[slot === 'memory-jars' ? 'memoryJars' : slot] = url;
      return { slot, fileName, customized: !!updatedAt, mime: meta[slot]?.mime ?? 'image/webp', updatedAt, url };
    });
    return { items, urls };
  }

  // All slots share one metadata file. Serialize edits so parallel uploads keep both entries.
  let pending = Promise.resolve();
  function update(edit) {
    const result = pending.then(async () => {
      const next = { ...meta };
      await edit(next);
      await writeFileDurableAtomic(metaFile, JSON.stringify(next), { ownerOnly: true });
      meta = next;
      return list();
    });
    pending = result.catch(() => {});
    return result;
  }

  async function save(value, buffer) {
    const slot = normalizeSlot(value);
    if (!Buffer.isBuffer(buffer) || !buffer.length) throw Error('图片不能为空');
    if (buffer.length > ASSET_UPLOAD_LIMIT) throw Error('图片大小不能超过 8 MiB');
    const mime = imageMime(buffer);
    return update(async next => {
      await writeFileDurableAtomic(customFile(slot), buffer, { ownerOnly: true });
      next[slot] = { mime, updatedAt: Math.max(Date.now(), (next[slot]?.updatedAt ?? 0) + 1) };
    });
  }

  function clear(targets) {
    return update(async next => {
      for (const slot of targets) {
        await rm(customFile(slot), { force: true });
        delete next[slot];
      }
    });
  }

  async function resolveFile(fileName) {
    const slot = normalizeSlot(fileName);
    await pending;
    const entry = meta[slot];
    if (entry) {
      try {
        const buffer = await readFile(customFile(slot));
        return { buffer, contentType: imageMime(buffer), customized: true, updatedAt: entry.updatedAt };
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        delete meta[slot];
      }
    }
    return builtInAsset(slot + '.webp', assetsDir);
  }

  return { list, save, reset: async slot => clear([normalizeSlot(slot)]), resetAll: () => clear(slots), resolveFile };
}

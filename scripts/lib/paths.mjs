import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const project = fileURLToPath(new URL('../../', import.meta.url));
export const legacy = path.resolve(process.env.YUYU_LEGACY_ROOT ?? path.join(project, '../legacy-runtime'));
export const profile = path.resolve(process.env.YUYU_DSH_PROFILE ?? path.join(process.env.USERPROFILE, '.dsh/profiles/desktop'));
export function dshRequire() {
  if (!process.env.YUYU_DSH_APP) throw new Error('请设置 YUYU_DSH_APP 为 DSH resources/app 目录。');
  return createRequire(path.join(path.resolve(process.env.YUYU_DSH_APP), 'package.json'));
}
export async function hostImport(name) { return import(pathToFileURL(dshRequire().resolve(name)).href); }
export function json(file) { return JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); }
export function sha(bytes) { return createHash('sha256').update(bytes).digest('hex'); }
export function writeJson(file, data) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(data, null, 2) + '\n');
}

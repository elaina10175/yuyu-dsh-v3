import { readFile, mkdir, copyFile, writeFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';

const [source,target]=process.argv.slice(2);
assert.ok(source&&target,'Provide the installed SurfCore plugin directory and a new staging directory');
const installed=await realpath(source);
const out=path.resolve(target);
assert.notEqual(installed,out);
const pkg=JSON.parse(await readFile(path.join(installed,'package.json'),'utf8'));
assert.equal(pkg.version,'0.8.9');
let entry=await readFile(path.join(installed,'lib','index.js'),'utf8');
const anchor="  try { ctx.provide?.('surfcore.yuyu.v1', yuyuIntegration); }";
assert.equal(entry.split(anchor).length,2,'SurfCore 羽羽集成入口不匹配');
entry="import { createYuyuMemoryHost } from './yuyu-memory-host.mjs';\n"+entry.replace(anchor,
  "  ctx.provide('surfcore.yuyu.memory.v1', createYuyuMemoryHost({directory:ctx.dshHomePath('surfcore','yuyu-memory')}));\n"+anchor);
const inject="export const inject = ['webServer', 'connection', 'sessionController'];";
assert.equal(entry.split(inject).length,2,'SurfCore 宿主依赖入口不匹配');
entry=entry.replace(inject,"export const inject = ['webServer', 'connection', 'sessionController', 'dshHomePath'];");
await mkdir(out);
await writeFile(path.join(out,'index.js'),entry,{flag:'wx'});
await copyFile(new URL('./memory-host.mjs',import.meta.url),path.join(out,'yuyu-memory-host.mjs'));

// 零第三方依赖客户端拼装脚本：将 client-src/*.js 按序拼装为 DSH 单文件插件入口 src/client/index.js。
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const project = fileURLToPath(new URL('..', import.meta.url));
const partsDir = path.join(project, 'client-src');
const outFile = path.join(project, 'src', 'client', 'index.js');

const files = readdirSync(partsDir)
  .filter(name => name.endsWith('.js'))
  .sort((a, b) => a.localeCompare(b, 'en'));

if (files.length === 0) throw new Error('client-src/ 下未找到源码模块');

const body = files.map(name => {
  const raw = readFileSync(path.join(partsDir, name), 'utf8').replace(/^\uFEFF/, '').trimEnd();
  return `  // ================================ ${name} ================================\n${raw}`;
}).join('\n\n');

const output = [
  '// 羽羽面板（UI-C · 设定集轻盈手帐风）：由 client-src/*.js 自动拼装，请修改 client-src 后运行 npm run build:client。',
  '// 约束（HANDOFF §11）：只用已有接口与白名单静态资产；不伪造统计；unknown 不算失败；不提供一键重发；',
  '// 旧 status 响应不能覆盖刚完成的操作结果；低功耗模式自动暂停循环动画。',
  "window.__ModuleLoader__.load({id:'@yvyv/dsh-plugin-yuyu',factory:require=>{",
  "  const React=require('react'),h=React.createElement;",
  '',
  body,
  '}});',
  '',
].join('\n');

writeFileSync(outFile, output, 'utf8');
console.log(`Built src/client/index.js from ${files.length} modules (${Buffer.byteLength(output, 'utf8')} bytes)`);

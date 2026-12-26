import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { apply as applyHost } from '../src/host/index.js';
import { apply as applyManagement, assetUploadHandler } from '../src/host/management.js';
import { createPanelAssets, PANEL_ASSETS } from '../src/host/panel-assets.js';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
const gif = Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64');
const jpeg = Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAAAP/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AP//Z', 'base64');
const webp = await readFile(new URL('../src/client/assets/avatar.webp', import.meta.url));
const limit = 8 * 1024 * 1024;

async function tempHome(t) {
  const home = await mkdtemp(join(tmpdir(), 'yuyu-panel-assets-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  return home;
}

test('面板上传及管理路由共用宿主快照，四种格式覆盖、破缓存、单张及全部恢复即时生效', async t => {
  const cleanups = [], routes = new Map();
  t.after(async () => { for (const close of cleanups.reverse()) await close(); });
  const home = await tempHome(t);
  const ctx = {
    dshHomePath: (...parts) => join(home, ...parts), agents: new Map(), sessions: {},
    workspaceRegistry: { create: async path => ({ id: 'native', path }) },
    provide(name, value) { ctx[name] = value; }, get: name => ctx[name], on() {},
    effect: fn => cleanups.push(fn()),
    webServer: { register({ path, handler }) { routes.set(path, handler); return () => routes.delete(path); } },
  };
  await applyHost(ctx);
  applyManagement(ctx);
  const server = createServer((req, res) => routes.get(req.url.split('?')[0])(req, res));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  cleanups.push(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  const base = 'http://127.0.0.1:' + server.address().port;
  const headers = { 'x-yuyu-management': '1', origin: base, referer: base + '/panel' };
  const upload = (slot, body) => fetch(base + '/api/yuyu/asset-upload', {
    method: 'POST', body, headers: { ...headers, 'content-type': 'application/octet-stream', 'x-yuyu-asset-slot': slot },
  });
  const manage = async (values, status = 200) => {
    const res = await fetch(base + '/api/yuyu/manage', {
      method: 'POST', headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'panelAssets', values }),
    });
    assert.equal(res.status, status);
    return res.json();
  };
  const initial = await manage({ op: 'list' });
  await manage({ op: 'reset', slot: '../avatar' }, 400);
  await manage({ op: 'resetAll', slot: 'avatar' }, 400);
  await manage({ op: 'save', slot: 'happy' }, 400);
  assert.deepEqual(initial, ctx.yuyu.managementSnapshot().panelAssets);
  assert.deepEqual(initial.items.map(item => item.fileName), PANEL_ASSETS);
  assert.deepEqual(Object.keys(initial.urls), ['happy','proud','shy','sleepy','pout','sheet','diary','moon','memoryJars','avatar']);
  assert.equal(initial.urls.memoryJars, '/api/yuyu/assets/memory-jars.webp');
  const customDir = join(home, 'yuyu-v3', 'assets');
  let previous = 0;
  for (const [mime, data] of [['image/png', png], ['image/jpeg', jpeg], ['image/webp', webp], ['image/gif', gif]]) {
    const response = await upload(previous ? 'avatar.webp' : 'avatar', data);
    assert.equal(response.status, 200);
    const result = await response.json();
    const item = result.items.find(i => i.slot === 'avatar');
    assert.equal(item.mime, mime);
    assert.equal(item.customized, true);
    assert.ok(item.updatedAt > previous);
    previous = item.updatedAt;
    assert.equal(item.url, initial.urls.avatar + '?v=' + previous);
    assert.equal(result.urls.avatar, item.url);
    assert.deepEqual(ctx.yuyu.managementSnapshot().panelAssets, result);
    const res = await fetch(base + item.url);
    assert.equal(res.headers.get('cache-control'), 'no-cache');
    assert.equal(res.headers.get('content-type'), mime);
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), data);
    assert.deepEqual(await readFile(join(customDir, 'avatar.custom')), data);
  }
  const head = await fetch(base + initial.urls.avatar, { method: 'HEAD' });
  assert.equal(head.headers.get('content-type'), 'image/gif');
  assert.equal(head.headers.get('content-length'), String(gif.length));
  assert.equal((await head.arrayBuffer()).byteLength, 0);
  assert.equal((await upload('memory-jars', png)).status, 200);
  const reset = await manage({ op: 'reset', slot: 'avatar.webp' });
  assert.equal(reset.urls.avatar, initial.urls.avatar);
  assert.notEqual(reset.urls.memoryJars, initial.urls.memoryJars);
  const restored = await fetch(base + reset.urls.avatar);
  assert.equal(restored.headers.get('content-type'), 'image/webp');
  assert.deepEqual(Buffer.from(await restored.arrayBuffer()), webp);
  assert.deepEqual(await manage({ op: 'resetAll' }), initial);
  assert.deepEqual(await readdir(customDir), ['meta.json']);
  assert.deepEqual(ctx.yuyu.managementSnapshot().panelAssets, initial);
});

test('只写独立数据目录，并发上传后重开仍可用，恢复不改动 node_modules 中的默认图', async t => {
  const home = await tempHome(t);
  const assetsDir = join(home, 'node_modules', 'plugin', 'assets');
  const customDir = join(home, 'yuyu-v3', 'assets');
  await mkdir(assetsDir, { recursive: true });
  await writeFile(join(assetsDir, 'avatar.webp'), webp);
  const store = createPanelAssets({ customDir, assetsDir });
  await Promise.all([store.save('avatar', png), store.save('proud', gif)]);
  const reopened = createPanelAssets({ customDir, assetsDir });
  assert.equal(reopened.list().items.filter(i => i.customized).length, 2);
  assert.deepEqual((await reopened.resolveFile('avatar.webp')).buffer, png);
  await assert.rejects(reopened.reset('../avatar'));
  await assert.rejects(reopened.resolveFile('../avatar.webp'));
  await assert.rejects(reopened.save('avatar', Buffer.alloc(limit + 1)), /8 MiB/);
  await reopened.resetAll();
  const original = await reopened.resolveFile('avatar.webp');
  assert.equal(original.customized, false);
  assert.deepEqual(original.buffer, webp);
  assert.deepEqual(await readdir(assetsDir), ['avatar.webp']);
});

test('上传拒绝伪造图片、非法槽位、超限、非本机和非同源请求', async t => {
  const customDir = await tempHome(t);
  const handler = assetUploadHandler({ panelAssets: createPanelAssets({ customDir }) });
  async function send(chunks, headers = {}, remoteAddress = '127.0.0.1') {
    const req = Object.assign(Readable.from(chunks), {
      method: 'POST', socket: { remoteAddress },
      headers: { host: 'localhost', 'x-yuyu-management': '1', 'x-yuyu-asset-slot': 'happy',
        'content-type': 'application/octet-stream', ...headers },
    });
    let status;
    await handler(req, { writeHead(code) { status = code; }, end() {} });
    return status;
  }
  for (const invalid of ['', '<svg/>', '<html>bad</html>', 'RIFF1234WAVE', 'GIF123', 'not an image']) {
    assert.equal(await send([Buffer.from(invalid)]), 400);
  }
  for (const slot of ['', 'unknown', '../avatar', 'avatar.png', 'avatar.webp.webp', '__proto__']) {
    assert.equal(await send([png], { 'x-yuyu-asset-slot': slot }), 400);
  }
  assert.equal(await send([png], {}, '192.0.2.1'), 403);
  for (const headers of [{ host: 'example.org' }, { origin: 'https://example.org' },
    { referer: 'http://localhost.evil.org/' }, { 'x-yuyu-management': '0' }]) {
    assert.equal(await send([png], headers), 403);
  }
  assert.equal(await send([png], { 'content-length': String(limit + 1) }), 413);
  assert.equal(await send([png, Buffer.alloc(limit)]), 413);
  assert.deepEqual(await readdir(customDir), []);
  assert.equal(await send([png, Buffer.alloc(limit - png.length)]), 200);
});

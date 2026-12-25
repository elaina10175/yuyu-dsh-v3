import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { apply as applyAgent } from '../src/agent/index.js';
import { BILI_READ_NOTICE } from '../src/agent/bili-read.js';
import { createBiliApi } from '../src/bili/bili-api.js';
import { createBiliFeed } from '../src/bili/bili-feed.js';
import { Ledger } from '../src/delivery/ledger.js';
import { TextDispatcher } from '../src/harness/text-dispatcher.js';
import { DEFAULT_BILI_BRIDGE, normalizeBiliBridgeConfig } from '../src/host/config-schema.js';
import { apply as applyHost } from '../src/host/index.js';
import { managementHandler } from '../src/host/management.js';

const videoA = 'BVfixture001';
const videoB = 'BVfixture002';
const videoC = 'BVfixture003';
const timestamp = Date.parse('2026-01-10T10:00:00Z');
const writeJson = (file, value) => fs.writeFile(file, JSON.stringify(value));
const reply = data => ({ ok: true, json: async () => ({ code: 0, data }) });

async function directories(t) {
  const home = await fs.mkdtemp(path.join(tmpdir(), 'yuyu-bili-fixture-'));
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  const surfcore = path.join(home, 'surfcore');
  const accountDir = path.join(surfcore, 'bili');
  const stateDir = path.join(surfcore, 'characters', 'yuyu', 'bili');
  const config = path.join(surfcore, 'bili.config.json');
  await Promise.all([fs.mkdir(accountDir, { recursive: true }), fs.mkdir(stateDir, { recursive: true })]);
  return { home, stateDir, accountDir, config, memory: path.join(stateDir, 'bili-memory.json'),
    cache: path.join(stateDir, 'yuyu-bili-feed-cache.json') };
}

test('biliBridge validates switches and strict supported integer bounds', () => {
  assert.deepEqual(normalizeBiliBridgeConfig(), DEFAULT_BILI_BRIDGE);
  assert.equal(Object.isFrozen(DEFAULT_BILI_BRIDGE), true);
  for (const input of [null, [], 1, { credential: true }, { enabled: 'yes' }, { allowPrivateRead: 1 }, { allowGroupRead: null }]) {
    assert.throws(() => normalizeBiliBridgeConfig(input), /biliBridge/u);
  }
  for (const [key, min, max] of [['refreshIntervalSec', 60, 7200], ['maxResultChars', 300, 3000]]) {
    for (const value of [min - 1, max + 1, String(min), min + 0.1]) assert.throws(() => normalizeBiliBridgeConfig({ [key]: value }), new RegExp(key));
    for (const value of [min, max]) assert.equal(normalizeBiliBridgeConfig({ [key]: value })[key], value);
  }
});

test('refresh merges fixed public ledgers and API notes, filters sensitive material, and atomically publishes a single snapshot', async t => {
  const d = await directories(t);
  const mid = '9'.repeat(20);
  await writeJson(d.config, { self: { mid, name: 'fixture-account' }, owner: { name: '虚构昵称' }, persona: { ownerTitle: '主人' } });
  await writeJson(path.join(d.accountDir, 'credentials.json'), { sessdata: 'fixture-token', bili_jct: 'fixture-csrf', buvid3: 'fixture-browser' });
  await fs.writeFile(path.join(d.stateDir, 'whale-diary.md'), [
    '# 合成见闻', '## 2026-01-07', `### [纸飞机动画](https://www.bilibili.com/video/${videoC})`, '感想：虚构昵称喜欢这个场景。', '引用：蓝色机翼',
    '### 私信记录', '不可入库', '### 公开滑冰', '理由：wxid_secret123 推给我',
  ].join('\n'));
  await writeJson(path.join(d.stateDir, 'scores.json'), { [videoA]: { score: 9, date: '2026-01-08', reason: '像素画转场' } });
  await writeJson(path.join(d.accountDir, 'scores.json'), [{ title: '不得覆盖角色评分' }]);
  await writeJson(path.join(d.accountDir, 'favorites.json'), { items: [
    { bvid: videoB, date: '2026-01-06', note: '合成乐曲' }, { title: '私聊语音片段' }, { title: '群友聊天记录' },
    { title: 'Traceback 崩溃报告' }, { title: '仅自己可见的星空', shareable: false }, { title: '标注了 dm-inbox 的视频' },
  ] });
  await writeJson(path.join(d.accountDir, 'quota.json'), { used: 17, publicNotes: [
    { title: '合成观影回顾', public: true, date: '2026-01-05' }, { title: '合成内部计数' },
  ] });
  await writeJson(path.join(d.stateDir, 'bili-video-titles.json'), { [videoB]: '离线乐谱' });
  await writeJson(path.join(d.accountDir, 'bili-dynamics-cache.json'), { items: [{ title: '旧缓存观星' }] });
  const dmPaths = [path.join(d.stateDir, 'dm-probe.json'), path.join(d.accountDir, 'dm-probe.json')];
  const dmContent = JSON.stringify({ title: 'synthetic-file-marker' });
  await Promise.all(dmPaths.map(file => fs.writeFile(file, dmContent)));
  const reads = [], renames = [], requests = [];
  const readFile = fs.readFile, rename = fs.rename;
  t.mock.method(fs, 'readFile', (file, ...args) => { reads.push(file); return readFile(file, ...args); });
  t.mock.method(fs, 'rename', (from, to) => { renames.push([from, to]); return rename(from, to); });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });

  const dynamic = (text, fields = {}) => ({ id_str: '8'.repeat(18), type: 'DYNAMIC_TYPE_WORD',
    modules: { module_dynamic: { desc: { text } }, module_author: { pub_ts: timestamp / 1000 } }, ...fields });
  let offline = false;
  let clock = timestamp;
  const feed = createBiliFeed({ home: d.home, now: () => clock, fetchImpl: async (url, init) => {
    requests.push(url.pathname);
    assert.equal(url.origin, 'https://api.bilibili.com');
    assert.equal(init.redirect, 'error');
    if (offline) throw new Error('synthetic offline marker');
    if (url.pathname.endsWith('/feed/space')) {
      assert.equal(url.searchParams.get('host_mid'), mid);
      assert.match(init.headers.cookie, /SESSDATA=fixture-token; bili_jct=fixture-csrf; buvid3=fixture-browser/u);
      return reply({ items: [dynamic('虚构昵称画了群星'), dynamic('合成隐藏星图', { only_self: true }),
        dynamic('合成转发星图', { orig: {} }), dynamic('这是调试堆栈')] });
    }
    assert.equal(url.pathname, '/x/web-interface/view');
    assert.equal(url.searchParams.get('bvid'), videoA);
    assert.equal(init.headers.cookie, undefined);
    return reply({ title: '像素画教程', pic: 'https://i0.hdslb.com/bfs/archive/fixture.jpg' });
  } });
  const first = feed.refresh();
  assert.equal(feed.refresh({ force: true }), first);
  const status = await first;
  assert.deepEqual(status, { lastRefreshAt: timestamp, generatedAt: new Date(timestamp).toISOString(), entries: 5, shareable: 5,
    lastError: null, onlineFetched: true, hasAccount: true });
  assert.deepEqual(await feed.refresh(), status);
  assert.deepEqual(requests, ['/x/polymer/web-dynamic/v1/feed/space', '/x/web-interface/view']);
  assert.equal(renames.length, 1);
  assert.match(path.basename(renames[0][0]), /^yuyu-bili-feed-cache\.json\..*\.tmp$/u);
  assert.equal(renames[0][1], d.cache);
  await assert.rejects(readFile(d.memory), { code: 'ENOENT' });
  assert.equal((await fs.readdir(d.stateDir)).some(file => file.endsWith('.tmp')), false);
  assert.ok(reads.some(file => path.basename(file) === 'quota.json'));
  assert.ok(reads.every(file => !path.basename(file).startsWith('dm-')));
  for (const file of dmPaths) assert.equal(await readFile(file, 'utf8'), dmContent);

  const raw = await fs.readFile(d.cache, 'utf8');
  const snapshot = JSON.parse(raw);
  assert.deepEqual(Object.keys(snapshot), ['generatedAt', 'entries']);
  assert.deepEqual(Object.keys(snapshot.entries[0]).sort(), [
    'id', 'type', 'title', 'bvid', 'url', 'pic', 'text', 'quote', 'reason', 'anecdote', 'score', 'favorite', 'date', 'at', 'priority', 'shareable',
  ].sort());
  assert.doesNotMatch(raw, /虚构昵称|fixture-token|synthetic-file-marker|不得覆盖|私信|wxid_secret|私聊|聊天记录|Traceback|仅自己可见|隐藏星图|转发星图|内部计数|旧缓存/u);
  assert.match(snapshot.entries.find(entry => entry.bvid === videoA).pic, /\/fixture\.jpg$/u);
  const recent = await feed.readNotes({ limit: 2 });
  assert.equal(recent.totalCount, 5);
  assert.equal(recent.matchedCount, 5);
  assert.match(recent.text.split('\n')[0], /主人画了群星.*\/opus\//u);
  assert.match(recent.text.split('\n')[1], /像素画教程.*评分 9/u);
  for (const query of ['像素画', videoA, '蓝色机翼', '合成乐曲']) assert.equal((await feed.readNotes({ mode: 'search', query })).matchedCount, 1);
  assert.match((await feed.readNotes({ mode: 'search', query: '离线乐谱' })).text, /已收藏/u);
  assert.equal((await feed.readNotes({ maxChars: 21 })).text.length, 21);

  offline = true;
  clock += 600_000;
  const fallback = await feed.refresh();
  assert.equal(fallback.onlineFetched, false);
  assert.match(fallback.lastError, /暂不可用/u);
  assert.match((await feed.readNotes({ mode: 'search', query: '旧缓存观星' })).text, /旧缓存观星/u);
  assert.match((await feed.readNotes({ mode: 'search', query: '群星' })).text, /主人画了群星/u);
  assert.match((await feed.readNotes({ mode: 'search', query: '像素画' })).text, /像素画教程/u);
  assert.deepEqual(requests.slice(2), ['/x/polymer/web-dynamic/v1/feed/space']);
});

test('missing credentials avoid network, and disk snapshots are rechecked for blocked and unshareable notes', async t => {
  const d = await directories(t);
  await writeJson(d.config, { self: { mid: '9'.repeat(20) }, owner: { name: '合成昵称' } });
  const fetchImpl = t.mock.fn(() => { throw new Error('unexpected network'); });
  const api = createBiliApi({ home: d.home, fetchImpl });
  assert.equal((await api.fetchMyDynamics()).skipped, true);
  assert.equal((await api.fetchVideoInfo('invalid')).ok, false);
  await writeJson(d.memory, { generatedAt: new Date(timestamp).toISOString(), entries: [
    { type: 'diary', title: '合成昵称的公开笔记', shareable: true }, { type: 'diary', title: '合成私有标记', shareable: false },
    { type: 'diary', title: '候鸟', anecdote: '私聊备份', shareable: true }, { type: 'dynamic', title: '合成限制记录', visibility: 'followers' },
  ] });
  await writeJson(path.join(d.accountDir, 'scores.json'), { [videoA]: 9 });
  await writeJson(path.join(d.accountDir, 'bili-dynamics-cache.json'), { items: [{ title: '无凭据也能读的公开动态' }] });
  const feed = createBiliFeed({ home: d.home, fetchImpl });
  await feed.load();
  assert.equal(feed.status().entries, 4);
  assert.equal(feed.status().shareable, 1);
  assert.equal((await feed.readNotes()).text, '主人的公开笔记');
  assert.match((await feed.readNotes({ mode: 'search', query: ' ' })).error, /搜索词/u);
  assert.equal((await feed.refresh()).shareable, 3);
  assert.match((await feed.readNotes()).text, /无凭据也能读/u);
  assert.equal(fetchImpl.mock.callCount(), 0);
});

test('reads date-grouped scores and SurfCore extensions without modifying the source or losing cached video metadata', async t => {
  const d = await directories(t);
  const cacheFile = path.join(d.home, 'runtime', 'bili-feed-cache.json');
  const source = { items: [
    { type: 'video', video: { bv: videoB, title: '合成标签的摄影教程', score: 16 } },
    { type: 'comment', comment: { text: '合成标签喜欢水彩构图' }, link: `https://www.bilibili.com/video/${videoB}` },
    { type: 'thought', thought: '绘画练习' }, { type: 'anecdote', anecdote: '纸艺趣事' },
    { type: 'public-extension', content: '合成公开展览' }, { type: 'private_message', text: '敏感测试标记' },
    { type: 'video', title: '隐藏测试标记', video: { visibility: 'followers' } },
  ] };
  await writeJson(d.memory, source);
  const original = await fs.readFile(d.memory);
  await writeJson(path.join(d.stateDir, 'scores.json'), { scores: {
    '2026-01-08': [{ bv: videoA, score: 18, reason: '光影构图' }],
    '2026-01-09': [{ bv: videoC, score: 14, title: '合成定格动画' }],
  } });
  const pic = 'https://i0.hdslb.com/bfs/archive/synthetic.jpg';
  const api = {
    account: async () => ({ hasAccount: true, ownerName: '合成标签' }),
    fetchMyDynamics: async () => ({ ok: true, items: [] }),
    fetchVideoInfo: async bvid => ({ ok: true, video: { bvid, title: '合成镜头教程', pic } }),
  };
  const feed = createBiliFeed({ ...d, cacheFile, api });
  await feed.load();
  const cold = (await feed.readNotes()).text;
  assert.match(cold, /主人喜欢水彩构图/u);
  assert.doesNotMatch(cold, /合成标签|敏感测试标记|隐藏测试标记/u);
  await feed.refresh();
  const titles = await feed.publicVideos();
  assert.ok(titles.some(row => row.bvid === videoA && row.date === '2026-01-08' && row.score === 18 && row.pic === pic));
  assert.ok(titles.some(row => row.bvid === videoC && row.date === '2026-01-09' && row.score === 14));
  assert.deepEqual(await fs.readFile(d.memory), original);
  const offline = createBiliFeed({ ...d, cacheFile, api: { ...api, account: async () => ({ hasAccount: false, ownerName: '合成标签' }) } });
  await offline.refresh();
  assert.ok((await offline.publicVideos()).some(row => row.bvid === videoA && row.title === '合成镜头教程' && row.pic === pic));
  assert.deepEqual(await fs.readFile(d.memory), original);
});

test('dynamic detail distinguishes author or visibility changes from temporary errors', async t => {
  const d = await directories(t);
  const mid = '0'.repeat(6) + '9';
  await writeJson(d.config, { self: { mid } });
  await writeJson(path.join(d.accountDir, 'credentials.json'), { sessdata: 'synthetic-cookie' });
  const dynamicId = '1'.repeat(18);
  const item = { id_str: dynamicId, type: 'DYNAMIC_TYPE_WORD',
    modules: { module_author: { mid }, module_dynamic: { desc: { text: '合成公开动态' } } } };
  let response = reply({ item });
  const fetchImpl = t.mock.fn(async (url, init) => {
    assert.equal(url.pathname, '/x/polymer/web-dynamic/v1/detail');
    assert.equal(url.searchParams.get('id'), dynamicId);
    assert.equal(url.searchParams.get('timezone_offset'), '-480');
    assert.equal(url.searchParams.get('features'), 'itemOpusStyle');
    assert.equal(init.headers.cookie, 'SESSDATA=synthetic-cookie');
    return response;
  });
  const api = createBiliApi({ home: d.home, fetchImpl });
  assert.equal((await api.fetchDynamicDetail('invalid')).transient, true);
  assert.equal(fetchImpl.mock.callCount(), 0);
  assert.equal((await api.fetchDynamicDetail(dynamicId)).item.text, '合成公开动态');
  for (response of [reply({}), reply({ item: { ...item, orig: {} } }), reply({ item: { ...item, public: false } }),
    reply({ item: { ...item, modules: { ...item.modules, module_author: { mid: '0' } } } }),
    { ok: true, json: async () => ({ code: -404 }) }]) {
    assert.deepEqual(await api.fetchDynamicDetail(dynamicId), { ok: false, retracted: true });
  }
  response = { ok: false, status: 503 };
  assert.equal((await api.fetchDynamicDetail(dynamicId)).transient, true);
  response = { ok: true, json: async () => ({ code: -412 }) };
  assert.equal((await api.fetchDynamicDetail(dynamicId)).retracted, false);
  const stalled = createBiliApi({ home: d.home, timeoutMs: 10, fetchImpl: () => new Promise(() => {}) });
  assert.deepEqual(await stalled.fetchDynamicDetail(dynamicId),
    { ok: false, retracted: false, transient: true, error: 'B 站请求已取消或超时' });
});

test('agent registers one on-demand Bilibili tool and applies live chat-specific policy and result caps', async t => {
  const d = await directories(t);
  const feed = createBiliFeed({ home: d.home });
  await writeJson(d.memory, { entries: [
    { type: 'favorite', title: '星空旅行', text: '轨道和光谱', date: '2026-01-09' },
    { type: 'diary', title: '纸飞机动画', text: '星'.repeat(500), reason: '看到了蓝色的羽毛', date: '2026-01-08' },
  ] });
  const config = { ...DEFAULT_BILI_BRIDGE, maxResultChars: 300 };
  const tools = [], sections = new Map();
  const calls = t.mock.fn(feed.readNotes);
  applyAgent({
    yuyu: { readBiliNotes: calls, biliBridgeConfig: () => config, sessionKind: id => id === 'fixture-group' ? 'group' : 'private' },
    tools: { get() {}, schemas: () => [], register: tool => tools.push(tool), restrict() {}, guard() {} },
    systemPrompt: { section: prompt => sections.set(prompt.name, prompt), context() {} },
    effect() {}, on() {},
  });
  assert.deepEqual(tools.map(tool => tool.name), ['yuyu_bili_read']);
  const [tool] = tools;
  assert.equal(tool.parameters.additionalProperties, false);
  const prompt = sections.get('yuyu:bili-read');
  assert.equal(prompt.order, 10315);
  assert.equal(prompt.interpolate, false);
  assert.doesNotMatch(prompt.text(), /星空旅行|纸飞机动画/u);
  const exec = (args, id = 'fixture-private') => tool.execute(args, { agent: { id } });
  assert.ok((await exec({ mode: 'recent', limit: 1 })).text.startsWith(`${BILI_READ_NOTICE}\n[2026-01-09] 星空旅行`));
  const hit = await exec({ mode: 'search', query: '蓝色的羽毛' });
  assert.equal(hit.matchedCount, 1);
  assert.equal(hit.text.length <= 300, true);
  assert.equal(calls.mock.calls[1].arguments[0].maxChars, 300);
  assert.match(hit.text, /纸飞机动画/u);
  config.allowGroupRead = false;
  assert.equal((await exec({}, 'fixture-group')).blocked, true);
  assert.equal(prompt.text({ agent: { id: 'fixture-group' } }), '');
  config.allowPrivateRead = false;
  assert.equal((await exec({})).blocked, true);
  assert.equal(calls.mock.callCount(), 2);
  config.allowGroupRead = true;
  assert.equal((await exec({}, 'fixture-group')).ok, true);
  config.enabled = false;
  assert.equal((await exec({}, 'fixture-group')).blocked, true);
});

test('regular private and group turn bodies contain zero Bilibili observations even when the feed has data', async t => {
  const d = await directories(t);
  const marker = '公开星图合成标记';
  await writeJson(d.memory, { entries: [{ type: 'diary', title: marker }] });
  const feed = createBiliFeed({ home: d.home });
  assert.match((await feed.readNotes()).text, new RegExp(marker, 'u'));
  const ledger = new Ledger(':memory:');
  t.after(() => ledger.close());
  const peers = [
    { chatType: 'group', chatId: 'fixture-group', displayName: '合成群', groupMode: 'regular', focusPolicy: 'background-only' },
    { chatType: 'private', chatId: 'fixture-private', displayName: '合成用户', focusPolicy: 'background-only' },
  ];
  const options = { ledger, sessions: {}, workspace: { id: 'fixture-workspace' }, peers, accountId: 'fixture-account',
    generation: 'fixture-era', signal: new AbortController().signal, now: () => timestamp };
  const dispatcher = new TextDispatcher({ ...options, biliFeed: feed });
  const baseline = new TextDispatcher(options);
  for (const { chatType, chatId } of peers) {
    const event = { eventId: `fixture-${chatType}`, chatType, chatId, senderId: 'fixture-user', kind: 'text', text: '合成输入', sentAt: timestamp };
    const group = chatType === 'group';
    const body = dispatcher.turnBody(event, group);
    assert.equal(body, baseline.turnBody(event, group));
    assert.match(body, /合成输入/u);
    assert.doesNotMatch(body, new RegExp(`${marker}|B 站公开见闻`, 'u'));
  }
});

test('management Bilibili status and forced refresh validate the exact operation before dispatch', async t => {
  const d = await directories(t);
  const nativeStateDir = path.join(d.home, 'yuyu-v3', 'ext-data', 'bilibili', 'state');
  await fs.mkdir(nativeStateDir, { recursive: true });
  await writeJson(path.join(nativeStateDir, 'favorites.json'), [{ title: '合成收藏' }]);
  let facade;
  const cleanups = [];
  const teardown = async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); };
  t.after(teardown);
  await applyHost({
    dshHomePath: (...parts) => path.join(d.home, ...parts),
    workspaceRegistry: { create: async directory => ({ id: 'fixture-workspace', path: directory }) },
    effect: install => cleanups.push(install()),
    provide: (name, value) => { if (name === 'yuyu') facade = value; },
    get: () => null, on: () => {},
  });
  await facade.extensionsAdmin('enable', { id: 'bilibili' });
  const admin = t.mock.fn(facade.biliAdmin);
  const server = createServer(managementHandler({ biliAdmin: admin }));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  const post = body => fetch(`http://127.0.0.1:${server.address().port}/api/yuyu/manage`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-yuyu-management': '1' }, body: JSON.stringify({ action: 'bili', ...body }),
  });
  for (const body of [{}, { values: [] }, { values: { op: 'read' } }, { values: { op: 'refresh', force: true } }, { values: { op: 'status' }, query: 'fixture' }]) {
    assert.equal((await post(body)).status, 400);
  }
  assert.equal(admin.mock.callCount(), 0);
  assert.deepEqual(facade.biliBridgeConfig(), DEFAULT_BILI_BRIDGE);
  assert.equal((await (await post({ values: { op: 'status' } })).json()).generatedAt, null);
  const refreshed = await post({ values: { op: 'refresh' } });
  assert.equal(refreshed.status, 200);
  const status = await refreshed.json();
  assert.ok(status.lastRefreshAt > 0);
  assert.equal(status.shareable, 1);
  assert.deepEqual(await (await post({ values: { op: 'status' } })).json(), status);
  const { interests, alignments, control, ...feedStatus } = facade.managementSnapshot().bili;
  assert.deepEqual(feedStatus, status);
  assert.deepEqual(interests, facade.biliAdmin('interestsStatus'));
  assert.deepEqual(alignments, facade.biliAdmin('alignmentsList'));
  assert.deepEqual(control, facade.biliAdmin('controlStatus'));
  assert.match((await facade.readBiliNotes()).text, /合成收藏/u);
  assert.deepEqual(admin.mock.calls.map(call => call.arguments[0]), ['status', 'refresh', 'status']);
  await teardown();
});

import { createHash, randomUUID } from 'node:crypto';
import { mkdir, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { BVID_PATTERN, createBiliApi, dynamicNote, isPublicBiliRecord, readBiliFile } from './bili-api.js';

const BLOCKED = /私信|私聊|\bdm\b|dm-|陌生人|m[id]{2}\s*\d|\bQQ\b|报备|收件|额度|发给我|推给我|仅自己可见|仅好友可见|仅粉丝可见|政治|政党|政坛|时政|选举|政府|领导人|国家主席|党派|娱乐八卦|娱乐新闻|娱乐圈|娱圈|饭圈|明星|绯闻|塌房|狗仔|热搜|吃瓜|群聊|群友|聊天记录|评论区吵|互关|互粉|求关注|抽奖转发|喊话|调试|堆栈|测试日志|运行日志|\b(?:debug|traceback|stack trace|dry[- ]run|sessdata|bili_jct|buvid3|wxid_\w+)\b|@chatroom|space\.bilibili\.com\/\d+/iu;
const TYPES = { diary: '随记', score: '评分', favorite: '收藏', dynamic: '动态', quota: '公开随记',
  video: '视频', comment: '公开评论', anecdote: '趣事', thought: '感想' };
const FIELDS = ['title', 'text', 'quote', 'reason', 'anecdote'];
const blocked = value => typeof value === 'string' && BLOCKED.test(value.normalize('NFKC').replace(/\p{Cf}/gu, ''));
export const isSafeBiliContent = (...values) => !values.flat(Infinity).some(blocked);
const string = value => typeof value === 'string' ? value : '';
const clean = value => string(value).replace(/\[CQ:[^\]]*\]/giu, '').replace(/\p{Cf}/gu, '')
  .replace(/[\u0000-\u001f\u007f-\u009f]/gu, ' ').replace(/\s+/gu, ' ').trim();
const clip = (value, size) => value.slice(0, size).replace(/[\uD800-\uDBFF]$/u, '');
const compareRecent = (a, b) => (b.at ?? 0) - (a.at ?? 0) || b.priority - a.priority || a.id.localeCompare(b.id);
const bounded = (value, fallback, max) => Number.isInteger(value) ? Math.min(max, Math.max(1, value)) : fallback;

function timestamp(value) {
  if (value == null || value === '') return null;
  const numeric = Number(value);
  const at = Number.isFinite(numeric) ? (numeric < 1e12 ? numeric * 1000 : numeric) : Date.parse(value);
  return Number.isFinite(at) && Math.abs(at) <= 8.64e15 ? at : null;
}

function readRows(raw, keys, { map = false } = {}) {
  if (Array.isArray(raw)) return raw;
  if (!raw || typeof raw !== 'object') return [];
  for (const key of keys) {
    if (raw[key] && typeof raw[key] === 'object') return readRows(raw[key], keys, { map });
  }
  if (!map) return [];
  return Object.entries(raw).flatMap(([key, value]) => {
    if (/^\d{4}-\d{2}-\d{2}$/u.test(key) && Array.isArray(value)) {
      return value.filter(row => row && typeof row === 'object' && !Array.isArray(row))
        .map(row => ({ ...row, date: row.date || key }));
    }
    if (key.match(BVID_PATTERN)?.[0] !== key) return [];
    return [value && typeof value === 'object' ? { ...value, bvid: key } : { bvid: key, value }];
  });
}

function diaryRows(markdown) {
  const rows = [];
  let date = '', section = '', entry;
  const flush = () => {
    if (entry && (entry.title || entry.text || entry.bvid || entry.reason || entry.quote || entry.anecdote)) rows.push(entry);
    entry = null;
  };
  for (const raw of string(markdown).split(/\r?\n/u)) {
    const line = raw.trim();
    const newsDate = line.match(/^#{1,6}\s+\[?(\d{4}-\d{2}-\d{2})\]?(?:\s+(.*))?$/u);
    if (newsDate) {
      flush();
      date = newsDate[1];
      section = newsDate[2] ?? '';
      entry = { date, title: section };
      continue;
    }
    if (!line || /^[-*_]{3,}$/u.test(line) || /^#\s+/u.test(line)) continue;
    const heading = line.match(/^#{2,6}\s+(.+)$/u);
    const item = line.match(/^[-*]\s+(.+)$/u);
    const field = line.match(/^(?:[-*]\s+)?(?:\*\*)?(标题|评分|感想|理由|引用|摘录|趣事|链接|BV号)(?:\*\*)?\s*[:：]\s*(?:\*\*)?(.*)$/u);
    if (heading || (item && !field)) {
      flush();
      if (heading) section = heading[1];
      entry = { date, title: heading?.[1] ?? item[1], category: section };
      continue;
    }
    entry ??= { date };
    if (!field) {
      entry.text = [entry.text, line.replace(/^>\s*/u, '')].filter(Boolean).join(' ');
      continue;
    }
    const keys = { 标题: 'title', 评分: 'score', 感想: 'reason', 理由: 'reason', 引用: 'quote', 摘录: 'quote', 趣事: 'anecdote', 链接: 'url', BV号: 'bvid' };
    entry[keys[field[1]]] = field[1] === '评分' ? Number.parseFloat(field[2]) : field[2];
  }
  flush();
  return rows;
}

function normalizeEntry(row, type, account) {
  if (!isPublicBiliRecord(row)) return null;
  const video = typeof row.video === 'string' ? { bvid: row.video } : row.video ?? {};
  if (!isPublicBiliRecord(video)) return null;
  if (typeof type === 'string' && /private|direct.?message|^dm(?:\b|_)/iu.test(type)) return null;
  type = Object.hasOwn(TYPES, type) ? type : 'diary';
  const rawTitle = row.title ?? row.videoTitle ?? row.video_title ?? video.title ?? row.name;
  const rawText = [row.text, row.content?.text, row.content, row.desc, row.description, row.note, row.excerpt,
    row.comment?.text, row.comment?.content, row.comment, row.message].find(value => typeof value === 'string' && value.trim());
  const rawReason = row.reason ?? row.thought ?? row.reflection;
  const link = row.url ?? row.link ?? row.videoUrl ?? row.video_url ?? video.url;
  const rawFields = { title: rawTitle, text: rawText, reason: rawReason, quote: row.quote, anecdote: row.anecdote };
  if (!isSafeBiliContent(Object.values(rawFields), link, row.pic, row.id, row.date, row.category, row.tags, row.source, row.type,
    row.bvid, row.bv, row.bvId, video.bvid, video.bv, video.pic)) return null;
  const fields = {};
  const owner = clean(account?.ownerName);
  const ownerTitle = clean(account?.ownerTitle) || '主人';
  const ownerPattern = owner && new RegExp(`${RegExp.escape(ownerTitle)}|${RegExp.escape(owner)}`, 'giu');
  for (const key of FIELDS) {
    let value = clean(rawFields[key]);
    if (ownerPattern) value = value.replace(ownerPattern, match => match.toLowerCase() === owner.toLowerCase() ? ownerTitle : match);
    value = value.replace(/\[([^\]]+)\]\([^\s)]+\)/gu, '$1').replace(/https?:\/\/\S+/giu, '').trim();
    if (blocked(value)) return null;
    fields[key] = clip(value, 2000);
  }
  const bvid = [row.bvid, row.bv, row.bvId, video.bvid, video.bv, link, rawTitle, rawText].map(value => string(value).match(BVID_PATTERN)?.[0]).find(Boolean) ?? '';
  const dynamicId = type === 'dynamic' ? String(row.id ?? row.id_str ?? '').match(/^(?:dynamic:)?(\d{12,24})$/u)?.[1] ?? '' : '';
  const url = bvid ? `https://www.bilibili.com/video/${bvid}` : dynamicId ? `https://www.bilibili.com/opus/${dynamicId}` : '';
  const cover = row.pic || row.cover || video.pic || video.cover;
  const pic = /^https:\/\/[\w.-]+\.hdslb\.com\/[\w./-]+$/iu.test(string(cover)) ? cover : '';
  const at = timestamp(row.at ?? row.pub_ts ?? row.createdAt ?? row.created_at ?? row.updatedAt ?? row.timestamp ?? row.date);
  const scoreValue = row.score ?? row.rating ?? video.score ?? (['score', 'video'].includes(type) ? row.value : null);
  const score = (typeof scoreValue === 'number' || /^(?:\d+\.?\d*|\.\d+)$/u.test(string(scoreValue))) && Number.isFinite(Number(scoreValue))
    ? Number(scoreValue) : null;
  if (!bvid && !FIELDS.some(key => fields[key])) return null;
  const date = /^\d{4}-\d{2}-\d{2}$/u.test(row.date) && timestamp(row.date) !== null ? row.date :
    at == null ? '' : new Date(at).toISOString().slice(0, 10);
  const hash = createHash('sha256').update(JSON.stringify([type, bvid, dynamicId, date, fields])).digest('hex').slice(0, 24);
  const priority = Number.isFinite(row.priority) ? row.priority : 0;
  return { id: `${type}:${dynamicId || hash}`, type, ...fields, bvid, url, pic, score,
    favorite: type === 'favorite' || row.favorite === true, date, at, priority, shareable: true };
}

function compactEntry(entry) {
  const title = clip(entry.title || TYPES[entry.type], 120);
  const details = [...new Set([entry.reason, entry.text, entry.quote, entry.anecdote].filter(value => value && value !== title))];
  const note = [entry.score === null ? '' : `评分 ${entry.score}`, entry.favorite ? '已收藏' : '', clip(details.join(' · '), 220)]
    .filter(Boolean).join(' · ');
  return `${entry.date ? `[${entry.date}] ` : ''}${title}${note ? `（${note}）` : ''}${entry.url || entry.bvid ? ` ${entry.url || entry.bvid}` : ''}`;
}

export function createBiliFeed({ home, stateDir, biliDir, accountDir, cacheFile, configPath, credentialsPath, api, fetchImpl, signal,
  refreshIntervalSec = 600, now = Date.now } = {}) {
  const surfcore = home && path.join(home, 'surfcore');
  const directory = stateDir ?? biliDir ?? (surfcore && path.join(surfcore, 'characters', 'yuyu', 'bili'));
  if (!directory) throw new Error('需要指定 B 站见闻目录');
  accountDir ??= surfcore && path.join(surfcore, 'bili');
  api ??= createBiliApi({ home, configPath, credentialsPath, fetchImpl, signal });
  const memoryFile = path.join(directory, 'bili-memory.json');
  cacheFile ??= path.join(directory, 'yuyu-bili-feed-cache.json');
  if (path.basename(cacheFile).toLowerCase() === 'bili-memory.json') throw new Error('B 站见闻缓存需要独立路径');
  let memory, account = {}, flight, onlineFetched = false, lastError = null, lastRefreshAt = null;
  let counts = { entries: 0, shareable: 0 };

  async function loadMemory() {
    if (memory) return memory;
    const [cache, source] = await Promise.all([readBiliFile(cacheFile), readBiliFile(memoryFile)]);
    return memory ?? { generatedAt: cache?.generatedAt ?? source?.generatedAt ?? null,
      entries: [...readRows(cache, ['entries', 'items']), ...readRows(source, ['entries', 'items'])] };
  }

  function publicEntries(snapshot, profile) {
    const entries = snapshot.entries.map(entry => normalizeEntry(entry, entry?.type, profile)).filter(Boolean);
    return [...new Map(entries.reverse().map(entry => [entry.id, entry])).values()];
  }

  function setMemory(snapshot, profile) {
    memory = snapshot;
    counts = { entries: snapshot.entries.length, shareable: publicEntries(snapshot, profile).length };
  }

  async function load() {
    const [snapshot, profile] = await Promise.all([loadMemory(), api.account()]);
    account = profile;
    if (snapshot.generatedAt || snapshot.entries.length) setMemory(snapshot, profile);
  }

  function status() {
    const generatedAt = typeof memory?.generatedAt === 'string' && /^\d{4}-\d\d-\d\dT/u.test(memory.generatedAt)
      ? Date.parse(memory.generatedAt) : NaN;
    return { lastRefreshAt, generatedAt: Number.isFinite(generatedAt) ? new Date(generatedAt).toISOString() : null, ...counts,
      lastError, onlineFetched, hasAccount: account.hasAccount === true };
  }

  async function readPublicFile(file, json = true) {
    const local = await readBiliFile(path.join(directory, file), { json });
    return local ?? (accountDir && path.resolve(accountDir) !== path.resolve(directory)
      ? readBiliFile(path.join(accountDir, file), { json }) : null);
  }

  async function update() {
    signal?.throwIfAborted();
    const [diary, scores, favorites, quota, titles, cached, source, prior, profile] = await Promise.all([
      readPublicFile('whale-diary.md', false), readPublicFile('scores.json'), readPublicFile('favorites.json'),
      readPublicFile('quota.json'), readPublicFile('bili-video-titles.json'), readPublicFile('bili-dynamics-cache.json'),
      readBiliFile(memoryFile), loadMemory(), api.account(),
    ]);
    account = profile;
    const notes = [
      ...diaryRows(diary).map(row => [row, 'diary']),
      ...readRows(source, ['entries', 'items']).filter(row => row?.type !== 'dynamic').map(row => [row, row?.type]),
      ...readRows(scores, ['scores', 'items', 'entries'], { map: true }).map(row => [row, 'score']),
      ...readRows(favorites, ['favorites', 'items', 'entries'], { map: true }).filter(row => row?.value !== false)
        .map(row => [typeof row === 'string' ? { bvid: row } : row, 'favorite']),
      // Quota counters are operational metadata. Only explicitly public notes can be shared.
      ...readRows(quota, ['publicNotes', 'notes']).filter(row => row?.public === true).map(row => [row, 'quota']),
    ];
    const sourceDynamics = readRows(source, ['entries', 'items']).filter(row => row?.type === 'dynamic');
    let dynamics = [...readRows(cached, ['items', 'entries', 'dynamics', 'data']), ...sourceDynamics];
    const online = account.hasAccount ? await api.fetchMyDynamics() : { ok: false, skipped: true };
    onlineFetched = online.ok === true;
    lastError = online.skipped || online.ok ? null : online.error ?? 'B 站动态刷新暂未完成';
    if (online.ok) dynamics = [...online.items, ...sourceDynamics];
    else dynamics.push(...prior.entries.filter(entry => entry?.type === 'dynamic'));
    const videoInfo = new Map();
    for (const entry of publicEntries(prior, account).sort(compareRecent)) {
      if (!entry.bvid || (!entry.title && !entry.pic)) continue;
      const previous = videoInfo.get(entry.bvid);
      videoInfo.set(entry.bvid, { title: previous?.title || entry.title, pic: previous?.pic || entry.pic });
    }
    for (const row of readRows(titles, ['titles', 'items', 'entries', 'videos'], { map: true })) {
      const title = row?.title ?? row?.value;
      if (isPublicBiliRecord(row) && row.bvid && typeof title === 'string' && title.trim()) {
        videoInfo.set(row.bvid, { title, pic: row.pic || videoInfo.get(row.bvid)?.pic });
      }
    }
    const entries = [...notes, ...dynamics.map(row => [dynamicNote(row), 'dynamic'])]
      .map(([row, type]) => normalizeEntry(row, type, account)).filter(Boolean).sort(compareRecent);
    const missing = [...new Set(entries.filter(entry => entry.bvid && !entry.title && !videoInfo.get(entry.bvid)?.title).map(entry => entry.bvid))];
    if (account.hasAccount && !online.skipped && !signal?.aborted) {
      await Promise.all(missing.slice(0, 6).map(async bvid => {
        const result = await api.fetchVideoInfo(bvid);
        if (result.ok) videoInfo.set(bvid, result.video);
        else lastError ??= result.error ?? 'B 站视频标题刷新暂未完成';
      }));
    }
    const safeEntries = entries.map(entry => {
      const info = videoInfo.get(entry.bvid);
      return info && (!entry.title || !entry.pic) ? normalizeEntry({ ...entry, title: entry.title || info.title,
        pic: entry.pic || info.pic }, entry.type, account) : entry;
    }).filter(Boolean);
    const byId = new Map();
    for (const entry of safeEntries.sort(compareRecent)) if (!byId.has(entry.id)) byId.set(entry.id, entry);
    const snapshot = { generatedAt: new Date(now()).toISOString(), entries: [...byId.values()] };
    signal?.throwIfAborted();
    await mkdir(path.dirname(cacheFile), { recursive: true });
    const pending = `${cacheFile}.${randomUUID()}.tmp`;
    try {
      await writeFile(pending, JSON.stringify(snapshot, null, 2), { flag: 'wx', mode: 0o600 });
      signal?.throwIfAborted();
      await rename(pending, cacheFile);
      setMemory(snapshot, account);
    } finally {
      await unlink(pending).catch(() => {});
    }
  }

  function refresh({ force = false } = {}) {
    if (flight) return flight;
    const interval = typeof refreshIntervalSec === 'function' ? refreshIntervalSec() : refreshIntervalSec;
    if (!force && lastRefreshAt !== null && now() - lastRefreshAt < interval * 1000) return status();
    flight = (async () => {
      try {
        await update();
      } catch {
        lastError = signal?.aborted ? 'B 站见闻刷新已取消' : 'B 站见闻刷新未完成';
      } finally {
        lastRefreshAt = now();
      }
      return status();
    })().finally(() => { flight = null; });
    return flight;
  }

  async function readNotes({ mode = 'recent', query = '', limit = 5, maxChars = 1200 } = {}) {
    if (!['recent', 'search'].includes(mode)) return { ok: false, error: 'B 站见闻查阅模式无效' };
    const keywords = [...new Set(clip(clean(query), 100).toLowerCase().split(' ').filter(Boolean))];
    if (mode === 'search' && !keywords.length) return { ok: false, error: '请输入 B 站见闻搜索词' };
    const [snapshot, profile] = await Promise.all([loadMemory(), api.account()]);
    const entries = publicEntries(snapshot, profile);
    const matches = mode === 'recent' ? entries.sort(compareRecent) : entries.map(entry => {
      const haystack = [...FIELDS.map(key => entry[key]), entry.bvid].join(' ').toLowerCase();
      const title = entry.title.toLowerCase();
      const relevance = keywords.reduce((sum, word) => sum + (haystack.includes(word) ? (title.includes(word) ? 3 : 1) : 0), 0);
      return { entry, relevance };
    }).filter(item => item.relevance > 0).sort((a, b) => b.relevance - a.relevance || compareRecent(a.entry, b.entry)).map(item => item.entry);
    const text = clip(matches.slice(0, bounded(limit, 5, 8)).map(compactEntry).join('\n'), bounded(maxChars, 1200, 3000));
    return { ok: true, text, matchedCount: matches.length, totalCount: entries.length };
  }

  async function publicVideos() {
    return publicEntries(await loadMemory(), account).filter(entry => entry.bvid).sort(compareRecent);
  }

  return { load, refresh, readNotes, publicVideos, status, idle: () => flight };
}

import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { PRIVATE_LOCATOR } from './interest-sync.js';
import { atomicWrite, backupCorrupt, exportMatches, inspectExport, readOptional, readSyncState, serialQueue, syncDefaults, writeExport, writeIndependent } from './sync-files.js';

export const ALIGN_BEGIN = '<!-- YUYU-WECHAT-ALIGN-BEGIN -->';
export const ALIGN_END = '<!-- YUYU-WECHAT-ALIGN-END -->';
const PRIVACY_ERROR = 'B 站身份对齐未通过隐私校验';
export const SAME_NAME_PRIVACY_ERROR = 'B 站身份对齐未通过隐私校验：微信昵称或备注与公开 B 站昵称/统一称呼同名，请清空「微信昵称或备注」或换用不同称呼';
const LOAD_ERROR = '跨平台身份对齐状态文件损坏，已暂停导出。请备份故障文件并重置。';
const SYNC_ERROR = 'B 站身份对齐文件同步未完成';
const WECHAT_MARKERS = /wxid_|@chatroom/iu;
const PUBLIC_FIELD_LOCATOR = /1[3-9]\d{9}|\p{Nd}{7,}|[\w.%+-]+@[\p{L}\p{N}-]+|(?:\b[a-z][a-z\d+.-]*:\/\/|www\.)|[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*\.(?:[a-z]{2,63}|xn--[a-z\d-]+|[\p{Script=Han}]{2,})(?![\p{L}\p{N}-])|[a-z]:[\\/]|[\\/]/iu;
const ID = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/u;
const MID = /^\d{4,15}$/u;
const empty = () => ({ ...syncDefaults, version: 1, updatedAt: null, links: [], lastError: null });
const fold = value => value.normalize('NFKC').toLowerCase();

function cleanField(value, field, max, required = false) {
  if (value === undefined && !required) return '';
  if (typeof value !== 'string') throw new Error(`${field} 必须是字符串`);
  const clean = value.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '').trim();
  if ((required && !clean) || Array.from(clean).length > max) throw new Error(`${field} 长度必须为 ${required ? 1 : 0}—${max} 字`);
  return clean;
}

function validated(entry) {
  const { wechatId, biliMid, isOwner = false } = entry;
  if (typeof wechatId !== 'string' || !wechatId || Array.from(wechatId).length > 128 ||
      /[\s\p{Cc}\p{Cf}]|@chatroom/iu.test(fold(wechatId))) throw new Error('wechatId 必须是 1—128 字的微信个人 ID');
  if (typeof biliMid !== 'string' || !MID.test(biliMid)) throw new Error('biliMid 必须是 4—15 位数字字符串');
  if (typeof isOwner !== 'boolean') throw new Error('isOwner 必须是布尔值');
  const label = cleanField(entry.label, 'label', 24, true);
  const wechatName = cleanField(entry.wechatName, 'wechatName', 40);
  const biliName = cleanField(entry.biliName, 'biliName', 40);
  const note = cleanField(entry.note, 'note', 60);
  if ([label, biliName].some(field => WECHAT_MARKERS.test(fold(field)) || PUBLIC_FIELD_LOCATOR.test(fold(field)))) {
    throw new Error(PRIVACY_ERROR);
  }
  if (WECHAT_MARKERS.test(fold(note)) || PRIVATE_LOCATOR.test(fold(note))) throw new Error('note 只能填写公开备注');
  return { wechatId, wechatName, biliMid, biliName, label, isOwner, note };
}

const escapeMarkdown = value => value.replace(/[\\`*_\[\]<>「」]/gu, '\\$&');

function publicSection(links) {
  if (!links.length) return '';
  const section = [ALIGN_BEGIN, ...links.map(({ biliName, biliMid, label, isOwner }) =>
    `- B站「${escapeMarkdown(biliName || biliMid)}」(mid ${biliMid}) → **以后只叫 TA「${escapeMarkdown(label)}」**${isOwner ? '（主人）' : ''}`),
  '在 B 站公开评论、私信或动态中，绝不提及对方的微信身份或私聊内容。', ALIGN_END].join('\n');
  const publicFields = links.flatMap(({ biliName, label }) => [biliName, label]).map(fold);
  const publicValues = [fold(section), ...publicFields];
  if (publicValues.some(value => WECHAT_MARKERS.test(value)) ||
      publicFields.some(value => PUBLIC_FIELD_LOCATOR.test(value)) ||
      links.some(link => {
        const wechatId = fold(link.wechatId);
        const note = fold(link.note);
        return publicValues.some(value => value.includes(wechatId) || (note && value.includes(note)));
      })) {
    throw new Error(PRIVACY_ERROR);
  }
  if (links.some(link => {
    const name = fold(link.wechatName);
    return Boolean(name) && publicValues.some(value => value.includes(name));
  })) {
    throw new Error(SAME_NAME_PRIVACY_ERROR);
  }
  return section;
}

export function createIdentityAlign({ dataDir, targetPath, legacyTargetPath, getConfig, signal, now = Date.now }) {
  const file = path.join(dataDir, 'wechat-bili-alignments.json');
  const queue = serialQueue();
  let state = empty(), loaded = false, corrupted = false, verifiedSection = '';
  const isEnabled = () => {
    const config = getConfig();
    return config?.enabled !== false && config?.alignmentEnabled !== false;
  };
  const list = () => state.links.map(link => ({ ...link }));
  const status = () => ({ ...state, enabled: isEnabled(), count: state.links.length, links: list(),
    ...(corrupted ? { syncState: 'corrupted', lastError: LOAD_ERROR } : {}), corrupted, corruptFile: corrupted ? file : null,
    biliPreview: !corrupted && !state.pendingCleanup && isEnabled() && state.links.length ? verifiedSection : '' });
  const matches = section => exportMatches(targetPath, legacyTargetPath, ALIGN_BEGIN, ALIGN_END, section);

  async function readState() {
    const raw = await readOptional(file);
    if (raw === null) return empty();
    const saved = JSON.parse(raw);
    if (saved?.version !== 1 || !Array.isArray(saved.links) || saved.links.length > 50) throw new Error(LOAD_ERROR);
    const links = saved.links.map(entry => {
      if (typeof entry?.id !== 'string' || !ID.test(entry.id)) throw new Error(LOAD_ERROR);
      return { id: entry.id, ...validated(entry), updatedAt: Number.isFinite(entry.updatedAt) ? entry.updatedAt : null };
    });
    if (['id', 'wechatId', 'biliMid'].some(key => new Set(links.map(link => link[key])).size !== links.length) ||
        links.filter(link => link.isOwner).length > 1) throw new Error(LOAD_ERROR);
    return { ...readSyncState(saved), version: 1, updatedAt: Number.isFinite(saved.updatedAt) ? saved.updatedAt : null, links,
      lastError: [SYNC_ERROR, PRIVACY_ERROR, SAME_NAME_PRIVACY_ERROR].includes(saved.lastError) ? saved.lastError : null };
  }

  async function load() {
    if (loaded) return;
    try { state = await readState(); }
    catch { corrupted = true; }
    loaded = true;
  }

  async function persist(next) {
    await atomicWrite(file, JSON.stringify({ ...next, biliPreview: next.syncState === 'synced' ? verifiedSection : '' }, null, 2), signal);
    state = next;
  }

  async function needsSync() {
    if (corrupted) return state.pendingCleanup;
    if (state.pendingCleanup || (isEnabled() && state.syncState !== 'synced')) return true;
    try { return !await matches(isEnabled() ? publicSection(state.links) : ''); }
    catch { return true; }
  }

  async function clearCorruptedExport() {
    try {
      await writeExport(targetPath, legacyTargetPath, ALIGN_BEGIN, ALIGN_END, '', signal);
      state = { ...state, pendingCleanup: false, biliWritten: false, lastVerifiedAt: now() };
    } catch {
      await writeIndependent(targetPath, '', signal).catch(() => {});
      state.pendingCleanup = !await matches('');
      const actual = await inspectExport(targetPath, '');
      if (actual) state = { ...state, biliWritten: actual.written, lastVerifiedAt: now() };
    }
    verifiedSection = '';
    return { ok: false, ...status() };
  }

  async function synchronize(next, { clear = false } = {}) {
    let section = '', lastError = null;
    if (isEnabled() && !clear) {
      try { section = publicSection(next.links); }
      catch (error) { lastError = error?.message === SAME_NAME_PRIVACY_ERROR ? SAME_NAME_PRIVACY_ERROR : PRIVACY_ERROR; }
    }
    await persist({ ...next, lastError, pendingCleanup: !section, syncState: section ? 'pending-sync' : 'pending-cleanup' });
    try {
      await writeExport(targetPath, legacyTargetPath, ALIGN_BEGIN, ALIGN_END, section, signal);
    } catch {
      signal?.throwIfAborted();
      await writeIndependent(targetPath, '', signal).catch(() => {});
      const actual = await inspectExport(targetPath, verifiedSection);
      if (actual) {
        if (!actual.matches) verifiedSection = '';
        await persist({ ...state, biliWritten: actual.written, lastVerifiedAt: now(), lastError: lastError ?? SYNC_ERROR });
      } else await persist({ ...state, lastError: lastError ?? SYNC_ERROR });
      throw new Error(state.lastError);
    }
    verifiedSection = section;
    await persist({ ...state, pendingCleanup: false, biliWritten: Boolean(section), lastVerifiedAt: now(),
      syncState: lastError ? 'pending-sync' : isEnabled() && !clear ? 'synced' : 'disabled-clean' });
    return lastError ? { ok: false, ...status() } : status();
  }

  function plan(entry, records = state.links) {
    const { id, wechatId, biliMid } = entry;
    const current = records.find(item => item.id === id) ??
      records.find(item => item.wechatId === wechatId) ?? records.find(item => item.biliMid === biliMid);
    const proposed = { id: current?.id ?? null, ...validated({
      wechatName: current?.wechatId === wechatId ? current.wechatName : undefined,
      biliName: current?.biliMid === biliMid ? current.biliName : undefined,
      note: current?.note, isOwner: current?.isOwner, ...entry,
    }) };
    const willReplace = records.filter(item => item.id === proposed.id || item.wechatId === wechatId || item.biliMid === biliMid);
    const links = records.filter(item => !willReplace.includes(item));
    if (links.length >= 50) throw new Error('最多保留 50 条跨平台身份对齐');
    const ownerTransferFrom = proposed.isOwner ? records.find(item => item.isOwner && item.id !== proposed.id) ?? null : null;
    publicSection([...links, proposed]);
    return { proposed, willReplace, ownerTransferFrom, links };
  }

  const run = (work, { allowCorrupt = false } = {}) => queue.run(async () => {
    signal?.throwIfAborted();
    await load();
    if (corrupted && !allowCorrupt) return clearCorruptedExport();
    return work();
  });
  return {
    load: () => run(async () => {
      if (corrupted) return clearCorruptedExport();
      let section = '';
      if (isEnabled() && !state.pendingCleanup) {
        try { section = publicSection(state.links); }
        catch (error) { state = { ...state, syncState: 'pending-sync', lastError: error?.message === SAME_NAME_PRIVACY_ERROR ? SAME_NAME_PRIVACY_ERROR : PRIVACY_ERROR }; }
      }
      const actual = await inspectExport(targetPath, section);
      if (actual) state = { ...state, biliWritten: actual.written, lastVerifiedAt: now() };
      verifiedSection = actual?.matches ? section : '';
      if (!await matches(section) && !state.pendingCleanup) {
        state = { ...state, syncState: isEnabled() ? 'pending-sync' : 'pending-cleanup', pendingCleanup: !isEnabled() };
      }
      return status();
    }, { allowCorrupt: true }), list, isEnabled, status, needsSync, idle: queue.idle,
    findByWechatId(wechatId) {
      const link = state.links.find(item => item.wechatId === wechatId);
      return link ? { ...link } : null;
    },
    syncFile: () => run(() => synchronize(state, { clear: state.pendingCleanup })),
    async previewAlignment(entry) {
      if (corrupted) throw new Error(LOAD_ERROR);
      const snapshot = loaded ? state : await readState().catch(() => { throw new Error(LOAD_ERROR); });
      const { proposed, willReplace, ownerTransferFrom } = plan(entry, snapshot.links);
      let operation = 'create';
      if (willReplace.length > 1) operation = 'merge';
      else if (willReplace.length === 1) operation = willReplace[0].wechatId !== proposed.wechatId ||
        willReplace[0].biliMid !== proposed.biliMid ? 'replace' : 'update';
      return { ok: true, operation, proposed, willReplace: willReplace.map(item => ({ ...item })),
        ownerTransferFrom: ownerTransferFrom && { ...ownerTransferFrom } };
    },
    upsert(entry) {
      return run(() => {
        const { proposed, links } = plan(entry);
        const link = { ...proposed, id: proposed.id ?? randomUUID(), updatedAt: now() };
        return synchronize({ ...state, updatedAt: link.updatedAt,
          links: [...links.map(item => link.isOwner && item.isOwner ? { ...item, isOwner: false, updatedAt: link.updatedAt } : item), link] });
      });
    },
    remove({ id, wechatId, biliMid }) {
      return run(async () => {
        const selectors = Object.entries({ id, wechatId, biliMid }).filter(([, value]) => typeof value === 'string' && value);
        if (!selectors.length) throw new Error('需要指定跨平台身份对齐记录');
        const links = state.links.filter(item => !selectors.every(([key, value]) => item[key] === value));
        return synchronize({ ...state, links, updatedAt: links.length !== state.links.length ? now() : state.updatedAt });
      });
    },
    recoverCorrupt() {
      return run(async () => {
        if (!corrupted) throw new Error('身份对齐状态文件无需重置');
        const backupPath = await backupCorrupt(file, now, signal);
        await persist({ ...empty(), pendingCleanup: true, syncState: 'pending-cleanup' });
        corrupted = false;
        return { ...await synchronize(state, { clear: true }), backupPath };
      }, { allowCorrupt: true });
    },
  };
}

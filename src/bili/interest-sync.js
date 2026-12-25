import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { isSecretText } from '../core/policy.js';
import { isSafeBiliContent } from './bili-feed.js';
import { atomicWrite, backupCorrupt, exportMatches, inspectExport, readOptional, readSyncState, serialQueue, syncDefaults, writeExport, writeIndependent } from './sync-files.js';

export { upsertMarkedSection } from './sync-files.js';
export const INTERESTS_BEGIN = '<!-- YUYU-WECHAT-INTERESTS-BEGIN -->';
export const INTERESTS_END = '<!-- YUYU-WECHAT-INTERESTS-END -->';

const PRIVATE = /私聊|私信|群聊|群友|告诉我|跟我说|对我说|说过|发来|微信|桌宠|主人|某人|同事|家人|住址|密码|银行卡|身份证|手机号|电话|公司名|真实姓名|凭据|验证码|口令|密钥|令牌|wxid_|@chatroom|["'“”‘’「」『』`]/iu;
export const PRIVATE_LOCATOR = /\p{Nd}{5,}|[\w.%+-]+@[\p{L}\p{N}-]+|(?:\b[a-z][a-z\d+.-]*:\/\/|www\.)|[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*\.(?:[a-z]{2,63}|xn--[a-z\d-]+|[\p{Script=Han}]{2,})(?![\p{L}\p{N}-])|[a-z]:[\\/]|[\\/]/iu;
const TOPIC = /^[\p{L}\p{M}\p{N} +#&·._-]+$/u;
const PREFERENCE = /^(?:(?:最近|近期|平时|以前|一直|目前|现在|这几天|这段时间|今天|昨晚|昨天|上周|上个月|(?:在|去过)[\p{L}\p{N} ]{1,16}[，,])\s*[，,]?\s*)*(?:(?:我|他|她|TA|对方|用户|此人)\s*)?(?:(?:最近|近期|平时|一直|目前|现在|很|特别|比较|最|也)\s*)*(?:喜欢|爱看|常玩|在追|关注|入坑|沉迷|想看|爱听|研究)\s*(.+?)[。.!！]?$/iu;
const PERSONAL_CLAUSE = /我(?:家|的|们|在|和)|[他她](?:家|的|们)|[和跟陪带][我他她]|当时|那天|的时候|因为|所以|一起|独自|一个人|上次|昨天|今天|昨晚|每次|每周|周[一二三四五六日末]|下班后|放学后|然后|之后|发现|遇到|买了|看了|去了|去过|住在|叫作|叫做|但是|不过/u;
const SYNC_ERROR = 'B 站公开兴趣同步未完成';
const PRIVACY_ERROR = 'B 站公开兴趣未通过隐私校验';
const LOAD_ERROR = 'B 站公开兴趣状态文件损坏，已暂停导出。请备份故障文件并重置。';
const sha256 = value => createHash('sha256').update(value).digest('hex');
const fold = value => value.normalize('NFKC').replace(/\p{Cf}/gu, '').replace(/\s+/gu, ' ').trim().toLowerCase();
const clean = value => value.normalize('NFKC').replace(/\s+/gu, ' ').trim();
const rows = value => Array.isArray(value) ? value : [];
const atOrNull = value => Number.isFinite(value) && value >= 0 ? value : null;

function contactNames(contacts) {
  const result = new Set();
  function add(value) {
    if (typeof value === 'string') {
      const name = fold(value);
      if (Array.from(name).length >= 2) result.add(name);
    } else if (value && typeof value === 'object') {
      for (const key of ['displayName', 'name', 'alias', 'remark', 'remarkName', 'nickname', 'groupName', 'chatId', 'wechatId']) add(value[key]);
      if (value.members && typeof value.members === 'object') {
        for (const [id, member] of Object.entries(value.members)) {
          if (!Array.isArray(value.members)) add(id);
          add(member);
        }
      }
    }
  }
  if (contacts != null && !Array.isArray(contacts)) throw new Error('微信联系人清单无效');
  for (const contact of contacts ?? []) add(contact);
  return result;
}

function isPublicText(value, names) {
  const normalized = fold(value);
  return isSafeBiliContent(normalized) && !isSecretText(normalized) && !PRIVATE.test(normalized) &&
    !PRIVATE_LOCATOR.test(normalized) && ![...names].some(name => normalized.includes(name));
}

function publicTopic(value, names) {
  if (typeof value !== 'string' || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value)) return null;
  const topic = clean(value);
  const size = Array.from(topic).length;
  return size >= 2 && size <= 40 && /\p{L}/u.test(topic) && TOPIC.test(topic) && !PREFERENCE.test(topic) &&
    !PERSONAL_CLAUSE.test(topic) && isPublicText(topic, names) ? topic : null;
}

export function sanitizePublicTopic(value, contacts = []) {
  return publicTopic(value, contactNames(contacts));
}

export function extractPublicInterests(facts, { contacts = [], now = Date.now(), allow = () => true } = {}) {
  const names = contactNames(contacts);
  const interests = new Map();
  for (const fact of facts) {
    if (typeof fact?.text !== 'string' || (fact.expires_at != null && !(fact.expires_at > now)) ||
        /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(fact.text) || !isPublicText(fact.text, names)) continue;
    const candidate = clean(fact.text).match(PREFERENCE)?.[1];
    const topic = candidate && !candidate.startsWith('在') && publicTopic(candidate, names);
    if (!topic || !allow(fact)) continue;
    const key = fold(topic);
    if (!interests.has(key)) interests.set(key, { id: sha256(key), topic, source: 'memory', updatedAt: atOrNull(fact.updated_at) ?? now });
  }
  return [...interests.values()];
}

const empty = () => ({ ...syncDefaults, version: 1, manual: [], blocked: [], synced: [], lastSyncAt: null, lastWrittenHash: null, lastError: null });
const markdown = items => items.length ? [INTERESTS_BEGIN, ...items.map(({ topic }) => `- ${topic}`), INTERESTS_END].join('\n') : '';
const safeId = (value, topic) => typeof value === 'string' && /^(?:[a-f\d]{64}|[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12})$/u.test(value)
  ? value : sha256(fold(topic));

function sanitizeState(raw, names) {
  const manual = new Map(), synced = new Map();
  for (const item of rows(raw.manual)) {
    const topic = publicTopic(item?.topic, names);
    if (topic) manual.set(fold(topic), { id: safeId(item.id, topic), topic, addedAt: atOrNull(item.addedAt) });
  }
  for (const item of rows(raw.synced)) {
    const topic = publicTopic(item?.topic, names);
    if (topic && ['manual', 'memory'].includes(item.source)) {
      synced.set(fold(topic), { id: safeId(item.id, topic), topic, source: item.source, updatedAt: atOrNull(item.updatedAt) });
    }
  }
  return { ...readSyncState(raw), version: 1, manual: [...manual.values()], synced: [...synced.values()],
    blocked: [...new Set(rows(raw.blocked).filter(value => typeof value === 'string').map(fold))],
    lastSyncAt: atOrNull(raw.lastSyncAt),
    lastWrittenHash: typeof raw.lastWrittenHash === 'string' && /^[a-f\d]{64}$/u.test(raw.lastWrittenHash) ? raw.lastWrittenHash : null,
    lastError: [SYNC_ERROR, PRIVACY_ERROR, LOAD_ERROR].includes(raw.lastError) ? raw.lastError : null };
}

export function createBiliInterestSync({ dataDir, targetPath, legacyTargetPath, store, policy = store?.policy,
  getContacts, getConfig, ownerChatIds, signal, now = Date.now }) {
  const file = path.join(dataDir, 'bili-public-interests.json');
  const queue = serialQueue();
  let state = empty(), loaded = false, corrupted = false, verifiedSection = '';
  const enabled = config => config?.enabled !== false && config?.interestSyncEnabled !== false;
  const contacts = () => getContacts?.() ?? [];

  function status() {
    let view;
    let biliPreview = '';
    try {
      const names = contactNames(contacts());
      view = sanitizeState(state, names);
      view.blocked = view.blocked.filter(value => publicTopic(value, names));
      if (!corrupted && !state.pendingCleanup && enabled(getConfig()) && verifiedSection &&
        view.synced.every(item => isPublicText(item.topic, names))) biliPreview = verifiedSection;
    }
    catch { view = { ...empty(), lastError: state.lastError ?? SYNC_ERROR }; }
    return { ...view, ...Object.fromEntries(Object.keys(syncDefaults).map(key => [key, state[key]])),
      ...(corrupted ? { syncState: 'corrupted', lastError: LOAD_ERROR } : {}), corrupted, corruptFile: corrupted ? file : null,
      biliPreview, enabled: enabled(getConfig()), manualCount: view.manual.length, blockedCount: view.blocked.length, syncedCount: view.synced.length };
  }

  async function load() {
    if (loaded) return;
    try {
      const raw = await readOptional(file);
      if (raw !== null) {
        const saved = JSON.parse(raw);
        if (saved?.version !== 1 || !Array.isArray(saved.blocked) || !saved.blocked.every(item => typeof item === 'string' && item.trim()) ||
          !['manual', 'synced'].every(key => Array.isArray(saved[key]) && saved[key].every(item =>
            typeof item?.id === 'string' && typeof item.topic === 'string' && item.topic.trim())) ||
          !saved.synced.every(item => ['manual', 'memory'].includes(item.source))) throw new Error(LOAD_ERROR);
        state = sanitizeState(saved, new Set());
      }
    } catch { corrupted = true; }
    loaded = true;
    if (corrupted) await clearCorruptedExport();
    else {
      const section = enabled(getConfig()) && !state.pendingCleanup ? markdown(state.synced) : '';
      const actual = await inspectExport(targetPath, section);
      if (actual) state = { ...state, biliWritten: actual.written, lastVerifiedAt: now() };
      if (actual?.matches) verifiedSection = section;
      if (!await matches(section) && !state.pendingCleanup) {
        state = { ...state, syncState: section || enabled(getConfig()) ? 'pending-sync' : 'pending-cleanup',
          pendingCleanup: !enabled(getConfig()) };
      }
    }
  }

  function allowedFact(fact, config) {
    if (fact.sensitive || fact.status !== 'active' || fact.type !== 'fact') return false;
    if (!policy) {
      const ids = typeof ownerChatIds === 'function' ? ownerChatIds() : ownerChatIds;
      if (ids && (fact.chat_type !== 'private' || !new Set(ids).has(fact.chat_id))) return false;
      return !store?.journal?.prepare('SELECT 1 FROM revocations WHERE fact_id=?').get(fact.id);
    }
    const audience = policy.describeAudience(fact.id);
    if (audience.active !== true || audience.sourceVerified !== true || audience.sensitive) return false;
    if (audience.kind === 'public' && audience.explicit === true) return true;
    return config?.interestIncludeOwnerPrivate !== false && fact.chat_type === 'private' &&
      ['conversation', 'owner-private'].includes(audience.kind) &&
      policy.identity?.resolveSubject?.(fact.platform, fact.account_id, fact.subject) === 'person:owner';
  }

  const matches = section => exportMatches(targetPath, legacyTargetPath, INTERESTS_BEGIN, INTERESTS_END, section);
  async function needsSync() {
    if (corrupted) return state.pendingCleanup;
    if (state.pendingCleanup || (enabled(getConfig()) && state.syncState !== 'synced')) return true;
    return !await matches(enabled(getConfig()) ? markdown(state.synced) : '');
  }
  async function persist(next) {
    await atomicWrite(file, JSON.stringify({ ...next, biliPreview: next.syncState === 'synced' ? verifiedSection : '' }, null, 2), signal);
    state = next;
  }
  async function clearCorruptedExport() {
    try {
      await writeExport(targetPath, legacyTargetPath, INTERESTS_BEGIN, INTERESTS_END, '', signal);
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
    signal?.throwIfAborted();
    const config = getConfig();
    const at = now();
    let lastError = null, synced = [], section = '';
    const clearing = clear || !enabled(config);
    try {
      if (!clearing) {
        const known = contacts();
        const names = contactNames(known);
        next = sanitizeState(next, names);
        const seen = new Set(next.blocked);
        const facts = (store?.db?.prepare(`SELECT * FROM facts
          WHERE status='active' AND type='fact' ORDER BY updated_at DESC LIMIT 200`).all() ?? [])
          .filter(fact => typeof store?.factEffectiveness !== 'function' || store.factEffectiveness(fact.id, at).effective);
        const candidates = [...next.manual.map(({ id, topic, addedAt }) => ({ id, topic, source: 'manual', updatedAt: addedAt ?? at })),
          ...extractPublicInterests(facts, { contacts: known, now: at, allow: fact => allowedFact(fact, config) })];
        for (const item of candidates) {
          if (synced.length >= (config?.interestMaxItems ?? 12)) break;
          const key = fold(item.topic);
          if (!seen.has(key)) {
            seen.add(key);
            synced.push(item);
          }
        }
        section = markdown(synced);
      }
    } catch {
      signal?.throwIfAborted();
      lastError = SYNC_ERROR;
    }
    if (lastError) { section = ''; synced = []; }
    if (section) {
      // 逐条校验纯兴趣词（在持久化 pendingCleanup 前完成，防止过滤为空后写盘失败漏记 pendingCleanup）
      try {
        const latestNames = contactNames(contacts());
        const filtered = synced.filter(item => publicTopic(item.topic, latestNames));
        if (filtered.length !== synced.length) {
          synced = filtered;
          section = markdown(synced);
        }
      } catch {
        lastError = PRIVACY_ERROR;
        section = '';
        synced = [];
      }
    }
    await persist({ ...next, lastSyncAt: at, lastError, pendingCleanup: !section,
      syncState: section ? 'pending-sync' : 'pending-cleanup' });
    try {
      await writeExport(targetPath, legacyTargetPath, INTERESTS_BEGIN, INTERESTS_END, section, signal);
    } catch {
      signal?.throwIfAborted();
      await writeIndependent(targetPath, '', signal).catch(() => {});
      const actual = await inspectExport(targetPath, verifiedSection);
      if (actual) {
        if (!actual.matches) verifiedSection = '';
        await persist({ ...state, biliWritten: actual.written, lastVerifiedAt: now(), lastError: lastError ?? SYNC_ERROR });
      } else await persist({ ...state, lastError: lastError ?? SYNC_ERROR });
      if (!section) throw new Error(state.lastError);
      return { ok: false, ...status() };
    }
    verifiedSection = section;
    await persist({ ...state, synced, lastWrittenHash: section ? sha256(section) : null, lastVerifiedAt: now(),
      biliWritten: Boolean(section), pendingCleanup: false, syncState: lastError ? 'pending-sync' : clearing ? 'disabled-clean' : 'synced' });
    return { ok: !lastError, ...status() };
  }

  const run = (work, { allowCorrupt = false } = {}) => queue.run(async () => {
    signal?.throwIfAborted();
    await load();
    if (corrupted && !allowCorrupt) return clearCorruptedExport();
    return work();
  });
  function checkedTopic(value) {
    const topic = sanitizePublicTopic(value, contacts());
    if (!topic) throw new Error('请填写 2—40 字且通过隐私校验的公开兴趣词');
    return topic;
  }

  return {
    load: () => run(status, { allowCorrupt: true }), status, needsSync, idle: queue.idle,
    sync({ force = false } = {}) {
      return run(async () => {
        const config = getConfig();
        if (!force && enabled(config) && !state.pendingCleanup && state.lastSyncAt !== null &&
          now() - state.lastSyncAt < (config?.interestSyncIntervalSec ?? 600) * 1000 &&
          (state.syncState === 'disabled-clean' || !await needsSync())) {
          return { ok: !state.lastError, ...status() };
        }
        return synchronize(state, { clear: state.pendingCleanup });
      });
    },
    addManual(value) {
      return run(() => {
        const topic = checkedTopic(value);
        const key = fold(topic);
        const manual = state.manual.some(item => fold(item.topic) === key) ? state.manual : [...state.manual, { id: randomUUID(), topic, addedAt: now() }];
        return synchronize({ ...state, manual, blocked: state.blocked.filter(item => item !== key) });
      });
    },
    removeItem({ id, topic, block = true }) {
      return run(() => {
        const match = id && [...state.manual, ...state.synced].find(item => item.id === id);
        const key = match ? fold(match.topic) : topic !== undefined ? fold(checkedTopic(topic)) : null;
        if (!key) return { ok: true, ...status() };
        const blocked = block ? [...new Set([...state.blocked, key])] : state.blocked;
        return synchronize({ ...state, manual: state.manual.filter(item => fold(item.topic) !== key), blocked });
      });
    },
    unblockItem(value) {
      return run(() => {
        const key = fold(checkedTopic(value));
        return synchronize({ ...state, blocked: state.blocked.filter(item => item !== key) });
      });
    },
    clearAll({ includeBlocked = false } = {}) {
      return run(() => synchronize({ ...state, manual: [], blocked: includeBlocked ? [] : state.blocked }, { clear: true }));
    },
    recoverCorrupt() {
      return run(async () => {
        if (!corrupted) throw new Error('公开兴趣状态文件无需重置');
        const backupPath = await backupCorrupt(file, now, signal);
        await persist({ ...empty(), pendingCleanup: true, syncState: 'pending-cleanup' });
        corrupted = false;
        return { ...await synchronize(state, { clear: true }), backupPath };
      }, { allowCorrupt: true });
    },
  };
}

import {queueCleanup} from '../memory/cleanup.js';
const OWNER = 'person:owner';
const AUDIENCES = new Set(['conversation', 'owner-private', 'explicit-set', 'public']);
const SECRET = /(?:别|不要|不能|不许|请勿|禁止).{0,16}(?:告诉|说给|讲给|传出去|说出去|外传|跟.{0,8}说|对.{0,8}说|写进档案|记进档案|记进记忆|记下来|归档到记忆)|保密|偷偷说|仅本会话|私下说|悄悄告诉你|(?<![a-z0-9])keepitsecret(?![a-z0-9])|(?:密码|口令|密钥|令牌|验证码)\s*(?:[:=：]\s*\S+|(?:是|为)\s*(?!什么|怎么|多少|哪|谁|吗|呢|不|没|忘)\S+)/iu;
const CREDENTIALS = /(?<![a-z0-9_-])(?:sk-[A-Za-z0-9_-]{8,}|AIza[A-Za-z0-9_-]{12,})|(?<![a-z0-9])Bearer(?:\s+|\s*[:=]\s*)[A-Za-z0-9._~+/=-]{8,}|(?<![a-z0-9])Basic(?:\s+|\s*[:=]\s*)(?=[A-Za-z0-9+/=_-]{10,})(?=[A-Za-z0-9+/=_-]*(?:\d|=))[A-Za-z0-9+/=_-]+|(?<![a-z0-9_.-])(?:api[_ -]?key|password|passcode)\s+is\s+\S+|(?<![a-z0-9_.-])(?:api[_ -]?key|access[_-]?token|refresh[_-]?token|token|password|passcode|SESSDATA|bili_jct|ac_time_value)["']?(?:\s*[:=：]\s*(?!(?:null|true|false|undefined|\d{1,4})\b)\S+|\s+(?=[A-Za-z0-9._~+/=-]{6,})(?=[A-Za-z0-9._~+/=-]*\d)\S+|(?:是|为)\s*(?!什么|怎么|多少|哪|谁|吗|呢|不|没|忘)[A-Za-z0-9._~+/=-]{3,})/iu;
const WECHAT = 'wechat';

export const DEFAULT_MEMORY_SHARING = Object.freeze({
  ownerUnified: false,
  ownerRecentBridge: false,
  ownerRecentHours: 4,
  ownerRecentItems: 4,
  trustedChats: Object.freeze([]),
  trustedRecentBridgeChats: Object.freeze([]),
  trustedRecentBridgeMode: 'overlap-or-recent',
});
const MEMORY_SHARING_KEYS = [
  'ownerUnified',
  'ownerRecentBridge',
  'ownerRecentHours',
  'ownerRecentItems',
  'trustedChats',
  'trustedRecentBridgeChats',
  'trustedRecentBridgeMode',
];
const VALID_TRUSTED_BRIDGE_MODES = new Set(['overlap-or-recent', 'overlap-only']);

export const isSecretText = text => {
  if (typeof text !== 'string') return false;
  const normalized = text.normalize('NFKC').replace(/\p{Cf}/gu, '');
  return CREDENTIALS.test(normalized) || SECRET.test(normalized.replace(/\s+/gu, ''));
};

function normalizeChatIdList(rawList, fieldName) {
  const out = [];
  if (rawList === undefined) return out;
  if (!Array.isArray(rawList) || rawList.length > 50) {
    throw new Error(`memorySharing.${fieldName} 必须是最多 50 项的数组`);
  }
  const seen = new Set();
  for (const entry of rawList) {
    if (typeof entry !== 'string') throw new Error(`memorySharing.${fieldName} 只接受非空字符串`);
    const id = entry.trim();
    if (!id || id.length > 160) throw new Error(`memorySharing.${fieldName} 存在无效会话 ID`);
    if (!seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

export function normalizeMemorySharing(raw = {}) {
  if (raw === undefined || raw === null) {
    return { ...DEFAULT_MEMORY_SHARING, trustedChats: [], trustedRecentBridgeChats: [] };
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error('memorySharing 必须是对象');
  for (const key of Object.keys(raw)) {
    if (!MEMORY_SHARING_KEYS.includes(key)) throw new Error(`memorySharing 不接受 ${key}`);
  }
  const ownerUnified = raw.ownerUnified === undefined ? DEFAULT_MEMORY_SHARING.ownerUnified : raw.ownerUnified;
  if (typeof ownerUnified !== 'boolean') throw new Error('memorySharing.ownerUnified 必须是布尔值');
  const ownerRecentBridge = raw.ownerRecentBridge === undefined ? DEFAULT_MEMORY_SHARING.ownerRecentBridge : raw.ownerRecentBridge;
  if (typeof ownerRecentBridge !== 'boolean') throw new Error('memorySharing.ownerRecentBridge 必须是布尔值');
  const ownerRecentHours = raw.ownerRecentHours === undefined ? DEFAULT_MEMORY_SHARING.ownerRecentHours : raw.ownerRecentHours;
  if (!Number.isInteger(ownerRecentHours) || ownerRecentHours < 1 || ownerRecentHours > 24) {
    throw new Error('memorySharing.ownerRecentHours 必须在 1—24 之间');
  }
  const ownerRecentItems = raw.ownerRecentItems === undefined ? DEFAULT_MEMORY_SHARING.ownerRecentItems : raw.ownerRecentItems;
  if (!Number.isInteger(ownerRecentItems) || ownerRecentItems < 1 || ownerRecentItems > 8) {
    throw new Error('memorySharing.ownerRecentItems 必须在 1—8 之间');
  }
  const trustedChats = normalizeChatIdList(raw.trustedChats, 'trustedChats');
  const trustedRecentBridgeChats = normalizeChatIdList(raw.trustedRecentBridgeChats, 'trustedRecentBridgeChats');
  const trustedRecentBridgeMode = raw.trustedRecentBridgeMode === undefined
    ? DEFAULT_MEMORY_SHARING.trustedRecentBridgeMode
    : raw.trustedRecentBridgeMode;
  if (typeof trustedRecentBridgeMode !== 'string' || !VALID_TRUSTED_BRIDGE_MODES.has(trustedRecentBridgeMode)) {
    throw new Error('memorySharing.trustedRecentBridgeMode 必须是 overlap-or-recent 或 overlap-only');
  }
  return {
    ownerUnified,
    ownerRecentBridge,
    ownerRecentHours,
    ownerRecentItems,
    trustedChats,
    trustedRecentBridgeChats,
    trustedRecentBridgeMode,
  };
}

export function parseMemoryCommand(text) {
  const remembered = text?.match(/^记住(并共享)?[：:]\s*(\S[\s\S]*)$/u);
  if (remembered) return {kind: 'remember', text: remembered[2].trim(), share: Boolean(remembered[1])};
  const forgotten = text?.match(/^忘记[：:]\s*(\S[\s\S]*)$/u);
  if (forgotten) return {kind: 'forget', text: forgotten[1].trim()};
  const corrected = text?.match(/^更正[：:]\s*(\S.*?)\s*=>\s*(\S[\s\S]*)$/u);
  return corrected ? {kind: 'correct', text: corrected[1].trim(), replacement: corrected[2].trim()} : null;
}

function sourceIds(row) {
  try {
    const ids = JSON.parse(row.source_event_ids ?? '[]');
    if (Array.isArray(ids)) return [...new Set([row.event_id, ...ids].filter(id => typeof id === 'string' && id))];
  } catch {}
  return [row.event_id].filter(Boolean);
}

export class MemoryPolicy {
  constructor({store, identity, crossTalk = {}, memorySharing = {}, onInvalidate = () => {}}) {
    Object.assign(this, {store, identity, crossTalk, memorySharing, onInvalidate});
    store.policy = this;
    this.#migrateRevokedSources();
  }

  get revision() { return 'policy-1:' + this.identity.revision; }

  onlySourcesChangedSince(revision) {
    const previous=String(revision??'').match(/^policy-1:(\d+)$/u);
    if(!previous||Number(previous[1])>this.identity.revision)return false;
    const changes=this.identity.db.prepare('SELECT kind FROM core_policy_changes WHERE revision>?').all(Number(previous[1]));
    return changes.every(row=>row.kind==='memory.source-changed');
  }

  canPreserveUnrelatedSince(revision) {
    const previous=String(revision??'').match(/^policy-1:(\d+)$/u);
    if(!previous||Number(previous[1])>this.identity.revision)return false;
    const changes=this.identity.db.prepare('SELECT kind FROM core_policy_changes WHERE revision>?').all(Number(previous[1]));
    return changes.every(row=>row.kind==='memory.source-changed'||row.kind==='memory.sharing-tightened'||row.kind==='memory.trusted-bridge-tightened');
  }

  trustedBridgeTightenedSince(revision) {
    const previous = String(revision ?? '').match(/^policy-1:(\d+)$/u);
    if (!previous || Number(previous[1]) > this.identity.revision) return false;
    const changes = this.identity.db.prepare('SELECT kind FROM core_policy_changes WHERE revision>?').all(Number(previous[1]));
    return changes.some(row => row.kind === 'memory.trusted-bridge-tightened');
  }

  trustedBridgeModeTightenedSince(revision) {
    const previous = String(revision ?? '').match(/^policy-1:(\d+)$/u);
    if (!previous || Number(previous[1]) > this.identity.revision) return false;
    const changes = this.identity.db.prepare('SELECT kind,reason FROM core_policy_changes WHERE revision>?').all(Number(previous[1]));
    return changes.some(row => row.kind === 'memory.trusted-bridge-tightened' && String(row.reason ?? '').includes('[trusted-bridge-mode]'));
  }

  resolveWechat(event) {
    try { return this.identity.wechat(event); }
    catch { return null; }
  }

  registeredDesktop(accountId, subjectId) {
    const account = this.identity.registration(accountId);
    if (account?.subject_id !== subjectId) return null;
    return this.identity.coopanion({accountId, epoch: account.epoch});
  }

  isTrustedDesktop({accountId, chatId, senderId, destination}) {
    return Boolean(destination?.channel === 'coopanion' && this.identity.principal(destination) &&
      destination.accountId === accountId && destination.chatId === chatId && destination.subjectId === senderId);
  }

  #currentAudience(row) {
    return this.identity.db.prepare('SELECT * FROM core_audiences WHERE memory_id=? AND fingerprint=?').get(row.id, row.fingerprint);
  }

  audience(row) {
    const audience = this.#currentAudience(row);
    if (!audience) return {kind: 'conversation', ids: [], revision: null, explicit: false};
    return {kind: audience.kind, ids: JSON.parse(audience.audience_ids), revision: audience.revision, explicit: true};
  }

  describeAudience(memoryId) {
    const row = this.store.db.prepare('SELECT * FROM facts WHERE id=?').get(memoryId);
    if (!row) throw new Error('记忆不存在');
    return {memoryId, ...this.audience(row), sourceVerified: this.#verifiedSource(row), sensitive: Boolean(row.sensitive),
      active: this.isActive(row)};
  }

  invalidate(reason) {
    const revision = this.identity.change(reason, {actorId: 'core', reason}, revision => revision, {invalidate: false});
    this.onInvalidate({reason, revision: 'policy-1:' + revision});
  }

  setAudience(memoryId, {kind, ids = []}, audit) {
    if (!AUDIENCES.has(kind) || !Array.isArray(ids) || ids.length > 100 ||
        ids.some(id => typeof id !== 'string' || !/^person:[a-z0-9]+$/u.test(id)) ||
        (kind === 'explicit-set') !== Boolean(ids.length)) throw new TypeError('记忆受众无效');
    const row = this.store.db.prepare('SELECT * FROM facts WHERE id=?').get(memoryId);
    if (!row || !this.isActive(row) || (kind !== 'conversation' && (!this.#verifiedSource(row) || row.sensitive)))
      throw new Error('仅可共享来源可核验且有效的记忆');
    if (kind === 'owner-private' && row.chat_type !== 'group' &&
        this.identity.resolveSubject(row.platform, row.account_id, row.subject) !== OWNER)
      throw new Error('仅可共享已绑定主人的私密记忆');
    const encodedIds = JSON.stringify([...new Set(ids)].sort());
    const current = this.#currentAudience(row);
    if (current?.kind === kind && current.audience_ids === encodedIds) return current.revision;
    return this.identity.change('memory.audience', audit, revision => {
      this.identity.db.prepare(`INSERT INTO core_audiences VALUES (?,?,?,?,?)
        ON CONFLICT(memory_id) DO UPDATE SET fingerprint=excluded.fingerprint,kind=excluded.kind,
        audience_ids=excluded.audience_ids,revision=excluded.revision`)
        .run(row.id, row.fingerprint, kind, encodedIds, revision);
      return revision;
    });
  }

  shareOwnerFact(destination, memoryId) {
    if (destination.chatType !== 'group' && this.identity.principal(destination) === OWNER) {
      const row = this.store.db.prepare('SELECT * FROM facts WHERE id=?').get(memoryId);
      if (row?.scope === destination.scope && row.subject === destination.subjectId && !row.sensitive)
        return this.setAudience(memoryId, {kind: 'owner-private'}, {actorId: OWNER, reason: 'Explicit user request'});
    }
    return null;
  }

  inheritAudience(previous, next) {
    const grants = [previous].flat().filter(Boolean).map(row => this.#currentAudience(row)).filter(Boolean);
    if (!grants.length && !next.sensitive) return;
    const sets = grants.filter(g => g.kind === 'explicit-set').map(g => JSON.parse(g.audience_ids));
    const ids = sets.reduce((common, set) => common.filter(id => set.includes(id)), sets[0] ?? []);
    let kind = grants.some(g => g.kind === 'owner-private') ? 'owner-private' : 'public';
    if (sets.length) kind = ids.length ? 'explicit-set' : 'conversation';
    if (next.sensitive || grants.some(g => g.kind === 'conversation')) kind = 'conversation';
    const revision = Math.max(0, ...grants.map(g => g.revision));
    this.store.db.prepare('INSERT OR REPLACE INTO revocations.core_audiences VALUES (?,?,?,?,?)')
      .run(next.id, next.contentHash, kind, JSON.stringify(kind === 'explicit-set' ? ids : []), revision);
  }

  #verifiedSource(row) {
    const ids = sourceIds(row);
    if (row.source_kind === 'correction') return ids.length > 0 && ids.every(id => id.startsWith('wxdb:') || id.startsWith('coopanion:'));
    return ids.length > 0 && (row.platform === WECHAT ? ids.every(id => id.startsWith('wxdb:')) :
      row.platform === 'coopanion' && ids.every(id => id.startsWith('coopanion:')));
  }

  #sourceRevoked(id) {
    this.revokedSourceStatement??=this.identity.db.prepare('SELECT 1 FROM core_revoked_sources WHERE event_id=?');
    return Boolean(id && this.revokedSourceStatement.get(id));
  }

  #migrateRevokedSources() {
    if (this.identity.db.prepare("SELECT 1 FROM core_policy_changes WHERE kind='policy.initialized'").get()) return;
    const revoked = this.store.db.prepare(`SELECT f.event_id,f.source_event_ids FROM facts f JOIN revocations.revocations r ON r.fact_id=f.id`).all();
    this.identity.change('policy.initialized', {actorId: 'core', reason: 'Migrate source restrictions from existing revocations'}, () => {
      const insert = this.identity.db.prepare('INSERT OR IGNORE INTO core_revoked_sources VALUES (?)');
      for (const row of revoked) for (const id of sourceIds(row)) insert.run(id);
    }, {invalidate: false});
  }

  isActive(row,now=this.store.now()) {
    if (!row || row.character_id !== 'yuyu' || row.status !== 'active') return false;
    if (row.revoked_at!=null)return false;
    if ([row.expires_at, row.valid_to].some(value => value != null && value <= now) ||
        (row.valid_from != null && row.valid_from > now)) return false;
    this.revokedFactStatement??=this.identity.db.prepare('SELECT 1 FROM revocations WHERE fact_id=? OR (scope=? AND fingerprint=?)');
    if (this.revokedFactStatement.get(row.id, row.scope, row.fingerprint)) return false;
    if (row.replaces && !this.identity.db.prepare("SELECT 1 FROM revocations WHERE fact_id=? AND reason='corrected'").get(row.replaces))
      return false;
    return !sourceIds(row).some(id => this.#sourceRevoked(id));
  }

  memorySharingConfig() {
    const raw = typeof this.memorySharing === 'function' ? this.memorySharing() : this.memorySharing;
    return normalizeMemorySharing(raw ?? {});
  }

  isOwnerUnified(destination) {
    return Boolean(destination && destination.chatType !== 'group' &&
      this.memorySharingConfig().ownerUnified === true &&
      this.identity.principal(destination) === OWNER);
  }

  isTrustedOpen(destination) {
    if (destination?.channel === WECHAT && destination.chatType === 'private' &&
        this.identity.revokedWechatOwner(destination.accountId, destination.chatId)) return false;
    return Boolean(destination?.chatId && this.identity.principal(destination) &&
      this.memorySharingConfig().trustedChats.includes(destination.chatId));
  }

  isTrustedRecentBridgeEnabled(destination) {
    if (!destination || destination.channel !== WECHAT || destination.chatType !== 'group' || !destination.chatId) {
      return false;
    }
    if (!this.identity.principal(destination)) return false;
    const sharing = this.memorySharingConfig();
    return sharing.trustedChats.includes(destination.chatId)
      && sharing.trustedRecentBridgeChats.includes(destination.chatId);
  }

  isOwnerSenderInGroup(destination, senderId) {
    if (!destination || destination.channel !== WECHAT || destination.chatType !== 'group') return false;
    if (typeof senderId !== 'string' || !senderId.trim()) return false;
    return this.identity.resolveSubject(WECHAT, destination.accountId, senderId.trim()) === OWNER;
  }

  isOwnerPrivateOrDesktopSource({ platform, accountId, chatType, chatId, subject = null, isSelf = false } = {}) {
    if (platform === 'coopanion' || chatType === 'desktop') {
      return Boolean(accountId && this.#desktopIsOwner(accountId, subject, isSelf || !subject));
    }
    if (platform === WECHAT && chatType === 'private') {
      return Boolean(accountId && chatId && this.identity.resolveSubject(WECHAT, accountId, chatId) === OWNER);
    }
    return false;
  }

  #desktopIsOwner(accountId, subject, isSelf = false) {
    const reg = this.identity.registration(accountId);
    if (!reg) return false;
    const ownerSubject = isSelf ? reg.subject_id : subject;
    return reg.subject_id === ownerSubject && this.identity.resolveSubject('coopanion', accountId, ownerSubject) === OWNER;
  }

  #sourceHasRestrictedFact(destination, ids) {
    const cleanIds = [...new Set((ids ?? []).filter(Boolean))];
    if (!cleanIds.length) return false;
    const rows = this.store.db.prepare(`SELECT * FROM facts f WHERE f.event_id IN (SELECT value FROM json_each(?1))
      OR EXISTS(SELECT 1 FROM json_each(CASE WHEN json_valid(f.source_event_ids) THEN f.source_event_ids ELSE '[]' END)
        WHERE value IN (SELECT value FROM json_each(?1)))`).all(JSON.stringify(cleanIds));
    for (const row of rows) {
      if (row.sensitive || (this.#currentAudience(row) && !this.authorizeMemoryRead(destination, row))) return true;
    }
    return false;
  }

  #sourcePoolAllowedForOpen(rowPlatform, rowAccountId, rowChatType, rowChatId, rowSubject, isSelf, trustedChats) {
    if (rowChatType === 'group') return rowPlatform === WECHAT;
    if (rowPlatform === 'coopanion') return this.#desktopIsOwner(rowAccountId, rowSubject, isSelf);
    if (rowPlatform === WECHAT && rowChatType === 'private') {
      return this.identity.resolveSubject(WECHAT, rowAccountId, rowChatId) === OWNER ||
        (trustedChats.includes(rowChatId) && !this.identity.revokedWechatOwner(rowAccountId, rowChatId));
    }
    return false;
  }

  authorizeMemoryRead(destination, row) {
    const principal = this.identity.principal(destination);
    if (!principal || !this.isActive(row)) return false;
    if (destination.scope === row.scope && destination.channel === row.platform &&
        (destination.channel !== 'coopanion' || destination.subjectId === row.subject)) return true;
    if (row.sensitive || !this.#verifiedSource(row) || isSecretText(row.text)) return false;
    const {kind, ids, explicit} = this.audience(row);
    if (kind === 'public') return true;
    if (kind === 'explicit-set') return destination.chatType !== 'group' && ids.includes(principal);
    if (kind === 'owner-private') {
      return destination.chatType !== 'group' && principal === OWNER &&
        (row.chat_type === 'group' || this.identity.resolveSubject(row.platform, row.account_id, row.subject) === OWNER);
    }
    if (explicit) return false;
    const sharing = this.memorySharingConfig();
    if (this.isOwnerUnified(destination) || this.isTrustedOpen(destination)) {
      if (row.type === 'fact' || row.type === 'episode') {
        return this.#sourcePoolAllowedForOpen(row.platform, row.account_id, row.chat_type, row.chat_id, row.subject, false, sharing.trustedChats);
      }
    }
    return destination.channel === WECHAT && destination.chatType === 'private' && principal === OWNER &&
      row.platform === WECHAT && row.account_id === destination.accountId && row.chat_type === 'group' &&
      row.type === 'fact' && this.#groupContextEnabled(destination);
  }

  authorizeDialogueRead(destination, meta) {
    if (!destination) return true;
    const principal = this.identity.principal(destination);
    if (!principal || !meta) return false;
    const sameConversation = destination.channel === meta.platform && destination.accountId === meta.accountId &&
        destination.epoch === meta.epoch && destination.chatId === meta.chatId && destination.chatType === meta.chatType;
    if (meta.platform === WECHAT && meta.chatType === 'private' && meta.isSelf && !meta.originId) {
      return sameConversation && principal === OWNER;
    }
    if (sameConversation &&
        (meta.chatType !== 'desktop' || meta.isSelf || destination.subjectId === meta.subject)) {
      return true;
    }
    if (typeof meta.text !== 'string' || !meta.text.trim() || isSecretText(meta.text) || parseMemoryCommand(meta.text)) {
      return false;
    }
    if (meta.originId && (typeof meta.originText !== 'string' || !meta.originText.trim() ||
        isSecretText(meta.originText) || parseMemoryCommand(meta.originText))) {
      return false;
    }
    if (this.#sourceHasRestrictedFact(destination, [meta.eventId, meta.originId])) return false;
    const sharing = this.memorySharingConfig();
    if (!this.isOwnerUnified(destination) && !this.isTrustedOpen(destination)) return false;
    return this.#sourcePoolAllowedForOpen(meta.platform, meta.accountId, meta.chatType, meta.chatId, meta.subject, meta.isSelf, sharing.trustedChats);
  }

  canReadCrossConversationSource(destination, { platform, accountId, chatType, chatId, subject = null, isSelf = false } = {}) {
    if (!destination || !this.identity.principal(destination)) return false;
    const sharing = this.memorySharingConfig();
    if (this.isOwnerUnified(destination) || this.isTrustedOpen(destination)) {
      if (platform === 'coopanion') {
        return accountId ? this.#desktopIsOwner(accountId, subject, isSelf || !subject) : false;
      }
      return this.#sourcePoolAllowedForOpen(platform, accountId, chatType, chatId, subject, isSelf, sharing.trustedChats);
    }
    return destination.channel === WECHAT && destination.chatType === 'private' &&
      this.identity.principal(destination) === OWNER &&
      platform === WECHAT && accountId === destination.accountId && chatType === 'group' &&
      this.#groupContextEnabled(destination);
  }

  describeMemorySharingScopes({ accountId = null, peers = [], desktop = null } = {}) {
    const sharing = this.memorySharingConfig();
    const recentBridgeActive = Boolean(sharing.ownerUnified && sharing.ownerRecentBridge);
    const recentBridgeWaiting = Boolean(!sharing.ownerUnified && sharing.ownerRecentBridge);
    const trustedSet = new Set(sharing.trustedChats);
    const items = [];

    let desktopAccountId = desktop?.accountId ?? null;
    if (!desktopAccountId) {
      desktopAccountId = this.identity.db.prepare("SELECT account_id FROM core_channel_accounts WHERE channel='coopanion' LIMIT 1").get()?.account_id ?? null;
    }
    const desktopReg = desktopAccountId ? this.identity.registration(desktopAccountId) : null;
    const desktopOwnerBound = Boolean(desktopReg && this.identity.resolveSubject('coopanion', desktopAccountId, desktopReg.subject_id) === OWNER);
    items.push({
      kind: 'desktop',
      label: '桌宠（Coopanion）',
      longTerm: desktopOwnerBound
        ? (sharing.ownerUnified ? '主人非敏感长期记忆 + 跨端互通' : '仅桌宠本端记忆')
        : (desktopReg ? '桌宠未绑定为主人，仅本端' : '未连接/未绑定桌宠'),
      recentBridge: desktopOwnerBound
        ? (recentBridgeActive
            ? `可带入最近 ${sharing.ownerRecentHours} 小时（最多 ${sharing.ownerRecentItems} 条）`
            : (recentBridgeWaiting ? '等待开启主人域全通' : '未开启'))
        : '未启用',
      recentBridgeState: desktopOwnerBound ? (recentBridgeActive ? 'active' : (recentBridgeWaiting ? 'waiting' : 'off')) : 'off',
      rule: desktopOwnerBound ? (sharing.ownerUnified ? '主人域全通' : '主人域全通（已关闭）') : '仅本端',
    });

    const seenChats = new Set();
    const peerById = new Map();
    for (const p of peers ?? []) {
      if (p?.chatId) peerById.set(p.chatId, p);
    }
    const crossTalkCfg = typeof this.crossTalk === 'function' ? this.crossTalk() : this.crossTalk;
    const ownerReadsGroupViaCrossTalk = chatId => {
      const mode = crossTalkCfg?.perChat?.[chatId]?.mode ?? crossTalkCfg?.perChat?.['*']?.mode ?? crossTalkCfg?.mode ?? 'all';
      return mode === 'private-sees-groups' || mode === 'all';
    };

    for (const peer of peers ?? []) {
      if (!peer?.chatId || peer.chatType !== 'private' || peer.isMaster !== true) continue;
      seenChats.add(peer.chatId);
      const ownerBound = accountId ? this.identity.resolveSubject(WECHAT, accountId, peer.chatId) === OWNER : true;
      const isTrusted = trustedSet.has(peer.chatId);
      const crossTalkGroupFacts = ownerBound && !sharing.ownerUnified && ownerReadsGroupViaCrossTalk(peer.chatId);
      items.push({
        kind: 'owner-private',
        chatId: peer.chatId,
        chatType: 'private',
        label: peer.name ?? peer.displayName ?? peer.chatId,
        longTerm: !ownerBound
          ? '未绑定主人，仅本会话'
          : (sharing.ownerUnified
              ? '主人非敏感长期记忆 + 跨端互通'
              : (isTrusted ? '跨端非敏感长期记忆（互通）' : (crossTalkGroupFacts ? '仅本会话 + 跨会话群事实' : '仅本会话'))),
        recentBridge: !ownerBound
          ? '未启用'
          : (recentBridgeActive
              ? `可带入最近 ${sharing.ownerRecentHours} 小时（最多 ${sharing.ownerRecentItems} 条）`
              : (recentBridgeWaiting ? '等待开启主人域全通' : '未开启')),
        recentBridgeState: ownerBound ? (recentBridgeActive ? 'active' : (recentBridgeWaiting ? 'waiting' : 'off')) : 'off',
        rule: !ownerBound ? '未绑定主人' : (sharing.ownerUnified ? '主人域全通' : (isTrusted ? '指定受信全通' : '仅本会话')),
      });
    }

    const bridgeSet = new Set(sharing.trustedRecentBridgeChats);
    const bridgeModeLabel = sharing.trustedRecentBridgeMode === 'overlap-only'
      ? '保守模式（仅关键词重叠）'
      : '自然模式（方案B）';
    for (const chatId of sharing.trustedChats) {
      if (seenChats.has(chatId) || (accountId && this.identity.revokedWechatOwner(accountId, chatId))) continue;
      seenChats.add(chatId);
      const peer = peerById.get(chatId);
      const chatType = peer?.chatType ?? (/@chatroom$/u.test(chatId) ? 'group' : 'private');
      const bridgeOn = chatType === 'group' && bridgeSet.has(chatId);
      items.push({
        kind: 'trusted-chat',
        chatId,
        chatType,
        label: peer?.name ?? peer?.displayName ?? chatId,
        longTerm: '跨端非敏感长期记忆（互通）',
        recentBridge: chatType === 'group'
          ? (bridgeOn ? `主人在场可轻带近期动态（${bridgeModeLabel}）` : '未开启（仅主人在场可开）')
          : '仅限主人非群会话',
        recentBridgeState: bridgeOn ? 'active' : 'off',
        rule: '指定受信全通',
      });
    }

    let restListed = 0;
    let hiddenRest = 0;
    const maxRest = 12;
    for (const peer of peers ?? []) {
      if (!peer?.chatId || seenChats.has(peer.chatId)) continue;
      seenChats.add(peer.chatId);
      if (restListed >= maxRest) {
        hiddenRest++;
        continue;
      }
      restListed++;
      const isGroup = peer.chatType === 'group';
      items.push({
        kind: isGroup ? 'regular-group' : 'other-private',
        chatId: peer.chatId,
        chatType: peer.chatType ?? 'private',
        label: peer.name ?? peer.displayName ?? peer.chatId,
        longTerm: isGroup ? '仅本群（需开启群记忆）' : '仅本私聊会话',
        recentBridge: '不带入',
        recentBridgeState: 'off',
        rule: '默认会话隔离',
      });
    }

    return {
      ownerUnified: sharing.ownerUnified,
      ownerRecentBridge: sharing.ownerRecentBridge,
      ownerRecentHours: sharing.ownerRecentHours,
      ownerRecentItems: sharing.ownerRecentItems,
      trustedRecentBridgeChats: [...sharing.trustedRecentBridgeChats],
      trustedRecentBridgeMode: sharing.trustedRecentBridgeMode,
      recentBridgeActive,
      recentBridgeWaiting,
      hiddenOrdinaryCount: hiddenRest,
      items,
    };
  }

  #groupContextEnabled(destination, configured) {
    const config = typeof this.crossTalk === 'function' ? this.crossTalk() : this.crossTalk;
    const mode = configured ?? config?.perChat?.[destination.chatId]?.mode ?? config?.perChat?.['*']?.mode ?? config?.mode ?? 'all';
    return mode === 'private-sees-groups' || mode === 'all';
  }

  authorizeSource(destination, source, {mode} = {}) {
    if (!destination || this.identity.principal(destination) !== OWNER || destination.channel !== WECHAT ||
        destination.chatType !== 'private' || !this.#groupContextEnabled(destination, mode)) return false;
    if (source?.chatType !== 'group' || source.accountId !== destination.accountId || source.generation !== destination.epoch ||
        !source.eventId?.startsWith('wxdb:') || this.#sourceRevoked(source.eventId)) return false;
    if (typeof source.text !== 'string' || isSecretText(source.text) || parseMemoryCommand(source.text)) return false;
    // A source associated with an explicit restriction must obey that restriction in crossTalk as well.
    return !this.#sourceHasRestrictedFact(destination, [source.eventId]);
  }

  authorizeSameConversationSource(destination, source) {
    return Boolean(this.identity.principal(destination) && source?.accountId === destination.accountId &&
      source.generation === destination.epoch && source.chatType === destination.chatType && source.chatId === destination.chatId &&
      !this.#sourceRevoked(source.eventId));
  }

  authorizeGrowth(destination, row, evidence) {
    if (!this.identity.principal(destination) || !row || this.#sourceRevoked(row.event_id)) return false;
    const sameScope = row.scope === destination.scope;
    const ownerUnifiedManual =
      row.source_kind === 'operator' &&
      row.visibility === 'owner-unified' &&
      !row.sensitive &&
      destination.chatType !== 'group' &&
      this.identity.principal(destination) === OWNER &&
      (destination.channel === 'coopanion' || row.account_id === destination.accountId);
    if (!sameScope && !ownerUnifiedManual) return false;
    let dependencies;
    try { dependencies = JSON.parse(row.derived_from ?? '[]'); }
    catch { return false; }
    if (!Array.isArray(dependencies)) return false;
    const canReadFact = id => this.authorizeMemoryRead(destination, this.store.db.prepare('SELECT * FROM facts WHERE id=?').get(id));
    return dependencies.every(canReadFact) && evidence.every(item => {
      if (this.#sourceRevoked(item.event_id)) return false;
      return !item.memory_id || canReadFact(item.memory_id);
    });
  }

  recordCorrectionSources(row, at) {
    const db = this.store.db;
    db.prepare('INSERT INTO revocations.core_policy_changes(kind,actor,reason,occurred_at) VALUES (?,?,?,?)')
      .run('memory.sources-revoked', 'core', 'corrected', at);
    const insert = db.prepare('INSERT OR IGNORE INTO revocations.core_revoked_sources VALUES (?)');
    for (const id of sourceIds(row)) {insert.run(id);queueCleanup(db,id,at,true);}
    queueCleanup(db,row.id,at,true,'fact');
    this.store.afterCommit(()=>this.store.vectorCache?.clear());
  }

  recordRevocation(row, reason, at) {
    // Block raw crossTalk and derived growth/episode content that came from the revoked fact.
    // Commands may produce multiple facts. Restrict any shared source for which provenance is known.
    const ids = sourceIds(row);
    this.identity.change('memory.sources-revoked', {actorId: 'core', reason}, () => {
      this.identity.db.prepare('INSERT OR IGNORE INTO revocations VALUES (?,?,?,?,?)')
        .run(row.id, row.scope, row.fingerprint, reason, at);
      const insert = this.identity.db.prepare('INSERT OR IGNORE INTO core_revoked_sources VALUES (?)');
      for (const id of ids) {insert.run(id);queueCleanup(this.identity.db,id,at);}
      queueCleanup(this.identity.db,row.id,at,false,'fact');
    });
    this.store.vectorCache?.clear();
  }

  memoryRevoked(reason) {
    this.onInvalidate({reason, revision: this.revision});
  }

  revokeWechatSource(eventId) {
    this.revokeSource(eventId,'wechat-transport');
  }

  revokeSource(eventId,actorId) {
    if(this.#sourceRevoked(eventId)){
      queueCleanup(this.identity.db,eventId,this.store.now());
      return;
    }
    this.identity.change('memory.source-changed',{actorId,reason:'Changed or recalled source row'},()=>{
      this.identity.db.prepare('INSERT OR IGNORE INTO core_revoked_sources VALUES (?)').run(eventId);
      queueCleanup(this.identity.db,eventId,this.store.now());
    });
    this.store.vectorCache?.clear();
  }

  sourceIsRevoked(eventId) { return this.#sourceRevoked(eventId); }

  matchingFacts(destination, text) {
    return this.store.db.prepare("SELECT * FROM facts WHERE normalize_fact(text)=normalize_fact(?) AND type='fact' ORDER BY created_at DESC,id").all(text)
      .filter(row => this.canModify(destination, row));
  }

  canModify(destination, row) {
    return this.authorizeMemoryRead(destination, row) && row.chat_type !== 'group' &&
      this.identity.resolveSubject(row.platform, row.account_id, row.subject) === this.identity.principal(destination);
  }

  desktopCommand({destination, event}) {
    if (destination?.channel !== 'coopanion' || !this.identity.principal(destination)) throw new Error('桌宠身份失效');
    const command = parseMemoryCommand(event.payload?.text);
    if (!command) return null;
    const evidence = {kind: 'admitted-message', eventId: 'coopanion:' + JSON.stringify([destination.accountId,destination.epoch,event.eventId]),
      text: event.payload.text, sentAt: Date.parse(event.occurredAt)};
    try {
      if (command.kind === 'remember') {
        const fact = this.store.bind({accountId: destination.accountId, chatType: 'desktop', chatId: destination.chatId,
          senderId: destination.subjectId, destination}, evidence).rememberExplicit();
        const shared = command.share && this.shareOwnerFact(destination, fact.id);
        return {text: shared ? '已记住，已允许主人跨端使用。' :
          command.share ? '已记住，仅在当前桌宠会话使用。' : '已记住。'};
      }
      const matches = this.matchingFacts(destination, command.text);
      if (!matches.length) return {text: '没有找到可修改的这条记忆。'};
      if (command.kind === 'correct' && command.text === command.replacement) return {text: '更正前后相同，记忆未修改。'};
      if (command.kind === 'correct') {
        this.store.correctFromEvidence(matches[0], evidence, destination, matches.slice(1));
        return {text: '已更正这条记忆。'};
      }
      for (const match of matches) this.store.adminRevoke(match.id, 'forgotten');
      return {text: '这条记忆已停止使用。'};
    } catch (error) {
      if (error.message === '内容已撤销，不能由导入或重复提炼恢复') return {text: '这条内容曾被遗忘，未重新启用。'};
      throw error;
    }
  }
}

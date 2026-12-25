import {createHash} from 'node:crypto';
import {cleanupSchema} from '../memory/cleanup.js';
import {migrateCoreJournal} from '../../migrations/core-v1.js';

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const valid = value => typeof value === 'string' && value.length > 0 && value.length <= 240 && value.trim() === value;
const assertKeys = (...values) => {
  if (!values.every(valid)) throw new TypeError('身份标识无效');
};

export class IdentityService {
  #destinations = new WeakSet();
  #wechatConfigs = new Map();

  #ownerConfig(accountId) {
    if (!this.#wechatConfigs.has(accountId)) {
      const saved = this.db.prepare('SELECT value FROM core_policy_state WHERE key=?').get('wechat.owners:' + accountId);
      const config = saved && JSON.parse(saved.value);
      this.#wechatConfigs.set(accountId, config && { owners: new Set(config.owners), denied: new Set(config.denied) });
    }
    return this.#wechatConfigs.get(accountId);
  }

  constructor(db, {now = Date.now, onInvalidate = () => {}} = {}) {
    Object.assign(this, {db, now, onInvalidate});
    migrateCoreJournal(db);
    db.exec(cleanupSchema);
  }

  get revision() {
    return Number(this.db.prepare('SELECT COALESCE(MAX(revision),0) AS revision FROM core_policy_changes').get().revision);
  }

  change(kind, {actorId, reason}, operation, {invalidate = true} = {}) {
    assertKeys(actorId, reason);
    this.db.exec('BEGIN IMMEDIATE');
    let revision, result;
    try {
      revision = Number(this.db.prepare('INSERT INTO core_policy_changes(kind,actor,reason,occurred_at) VALUES (?,?,?,?)')
        .run(kind, actorId, reason, this.now()).lastInsertRowid);
      result = operation(revision);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    if (invalidate) this.onInvalidate({reason: kind, revision});
    return result;
  }

  registerCoopanion({accountId, epoch, subjectId = accountId}) {
    assertKeys(accountId, epoch, subjectId);
    const previous = this.registration(accountId);
    if (previous?.epoch === epoch && previous.subject_id === subjectId) return;
    this.change('adapter.registered', {actorId: 'core', reason: 'Authenticated local adapter registration'}, () => {
      this.db.prepare(`INSERT INTO core_channel_accounts VALUES ('coopanion',?,?,?)
        ON CONFLICT(channel, account_id) DO UPDATE SET epoch=excluded.epoch,subject_id=excluded.subject_id`)
        .run(accountId, epoch, subjectId);
    }, {invalidate: Boolean(previous)});
  }

  registration(accountId) {
    return this.db.prepare("SELECT epoch,subject_id FROM core_channel_accounts WHERE channel='coopanion' AND account_id=?").get(accountId);
  }

  links() {
    return this.db.prepare(`SELECT l.channel,l.account_id AS accountId,l.subject_id AS subjectId,
      l.principal_id AS principalId,l.active,l.revision,
      CASE WHEN c.kind='identity.configured' OR
        (c.kind='identity.linked' AND c.actor='core' AND c.reason='Configured owner private peer') THEN 'configured'
        WHEN l.active=0 THEN 'unlinked' ELSE 'manual' END AS source
      FROM core_identity_links l LEFT JOIN core_policy_changes c ON c.revision=l.revision
      ORDER BY l.channel,l.account_id,l.subject_id`).all().map(row => ({...row, active: Boolean(row.active)}));
  }

  revokedWechatOwner(accountId, subjectId) {
    const link = this.#link('wechat', accountId, subjectId);
    return Boolean(link && (!link.active || this.wechatOwnerConflict(accountId)));
  }

  wechatOwnerConflict(accountId) {
    const config = this.#ownerConfig(accountId);
    this.activeOwners??=this.db.prepare(`SELECT subject_id AS subjectId FROM core_identity_links
      WHERE channel='wechat' AND account_id=? AND active=1 LIMIT 2`);
    const active = this.activeOwners.all(accountId);
    return active.length > 1 || Boolean(config && (config.owners.size > 1 ||
      active.some(l => config.denied.has(l.subjectId) || (config.owners.size && !config.owners.has(l.subjectId))) ||
      (config.owners.size && !active.length)));
  }

  reconcileWechatOwners(accountId, peers) {
    if (!accountId || !Array.isArray(peers)) return;
    const owners = new Set(), denied = new Set();
    for (const peer of peers) {
      if (peer?.chatType !== 'private') continue;
      assertKeys(accountId, peer.chatId);
      if (peer.isMaster === true) owners.add(peer.chatId);
      else if (peer.isMaster === false) denied.add(peer.chatId);
    }
    const previous = this.#ownerConfig(accountId);
    const links = this.links().filter(l => l.channel === 'wechat' && l.accountId === accountId);
    const changes = new Map();
    for (const link of links) {
      if (link.source === 'configured' && link.active && (!owners.has(link.subjectId) || denied.has(link.subjectId)))
        changes.set(link.subjectId, 0);
    }
    for (const id of owners) {
      const link = links.find(l => l.subjectId === id);
      if (!denied.has(id) && (!link || (!link.active && link.source === 'configured'))) changes.set(id, 1);
    }
    const manualChanged = links.some(l => l.active && l.source === 'manual' &&
      (Boolean(previous?.denied.has(l.subjectId)) !== denied.has(l.subjectId) ||
       Boolean(previous?.owners.size && !previous.owners.has(l.subjectId)) !== Boolean(owners.size && !owners.has(l.subjectId))));
    const save = () => {
      this.db.prepare('INSERT OR REPLACE INTO core_policy_state(key,value,updated_at) VALUES (?,?,?)')
        .run('wechat.owners:' + accountId, JSON.stringify({ owners: [...owners], denied: [...denied] }), this.now());
      this.#wechatConfigs.delete(accountId);
    };
    if (!changes.size && !manualChanged) {
      if (!previous || previous.owners.size !== owners.size || previous.denied.size !== denied.size ||
          [...owners].some(id => !previous.owners.has(id)) || [...denied].some(id => !previous.denied.has(id))) save();
      return;
    }
    this.change('identity.configured', { actorId: 'core', reason: 'Reconciled configured WeChat owners' }, revision => {
      save();
      const write = this.db.prepare(`INSERT INTO core_identity_links VALUES ('wechat',?,?,'person:owner',?,?)
        ON CONFLICT(channel,account_id,subject_id) DO UPDATE SET active=excluded.active,revision=excluded.revision`);
      for (const [id, active] of changes) write.run(accountId, id, active, revision);
    });
  }

  wechat(event) {
    const {accountId, generation, chatId, chatType, senderId, eventId} = event ?? {};
    assertKeys(accountId, generation, chatId, senderId, eventId);
    if (!eventId.startsWith('wxdb:') || !['private','group'].includes(chatType) || (chatType === 'private' && chatId !== senderId))
      throw new Error('微信身份缺少可信入站证据');
    return this.#destination('wechat', accountId, generation, senderId, chatType, chatId);
  }

  wechatOwner({accountId, generation, chatId}) {
    assertKeys(accountId, generation, chatId);
    if (this.resolveSubject('wechat', accountId, chatId) !== 'person:owner') return null;
    return this.#destination('wechat', accountId, generation, chatId, 'private', chatId);
  }

  coopanion({accountId, epoch}) {
    assertKeys(accountId, epoch);
    const registration = this.registration(accountId);
    if (!registration || registration.epoch !== epoch) throw new Error('桌宠安装代次未经登记');
    return this.#destination('coopanion', accountId, epoch, registration.subject_id, 'desktop', 'desktop-private');
  }

  #destination(channel, accountId, epoch, subjectId, chatType, chatId) {
    const conversationId = chatType === 'desktop' ? 'desktop-private' : chatId;
    const scope = JSON.stringify([accountId, chatType, chatId]);
    const destination = Object.freeze({channel, accountId, epoch, subjectId, conversationId, chatType, chatId, scope});
    this.#destinations.add(destination);
    return destination;
  }

  principal(destination) {
    if (!destination || !this.#destinations.has(destination)) return null;
    const {channel, accountId, epoch, subjectId} = destination;
    if (channel === 'coopanion') {
      const registration = this.registration(accountId);
      if (registration?.epoch !== epoch || registration.subject_id !== subjectId) return null;
    }
    return this.resolveSubject(channel, accountId, subjectId);
  }

  resolveSubject(channel, accountId, subjectId) {
    const link = this.#link(channel, accountId, subjectId);
    return link?.active && !(channel === 'wechat' && this.wechatOwnerConflict(accountId)) ? link.principal_id : 'person:' + hash([channel, accountId, subjectId]);
  }

  #link(channel, accountId, subjectId) {
    this.findLink??=this.db.prepare('SELECT * FROM core_identity_links WHERE channel=? AND account_id=? AND subject_id=?');
    return this.findLink.get(channel, accountId, subjectId);
  }

  ensureWechatOwner({accountId, subjectId}) {
    assertKeys(accountId, subjectId);
    // An explicit unlink leaves a tombstone that startup seeding cannot reverse.
    if (this.#link('wechat', accountId, subjectId)) return;
    this.bindOwner({channel: 'wechat', accountId, subjectId, actorId: 'core', reason: 'Configured owner private peer'});
  }

  bindOwner({channel, accountId, subjectId, actorId, reason}) {
    return this.#setOwner({channel, accountId, subjectId, actorId, reason}, true);
  }

  unlinkOwner({channel, accountId, subjectId, actorId, reason}) {
    return this.#setOwner({channel, accountId, subjectId, actorId, reason}, false);
  }

  #setOwner({channel, accountId, subjectId, actorId, reason}, active) {
    assertKeys(channel, accountId, subjectId);
    if (!['wechat','coopanion'].includes(channel) ||
        (active && channel === 'coopanion' && this.registration(accountId)?.subject_id !== subjectId))
      throw new Error('仅允许绑定可信微信身份或已登记的桌宠用户');
    const existing = this.#link(channel, accountId, subjectId);
    if (existing?.active === Number(active) && (active || this.db.prepare(
      'SELECT kind FROM core_policy_changes WHERE revision=?').get(existing.revision)?.kind !== 'identity.configured')) return this.revision;
    return this.change(active ? 'identity.linked' : 'identity.unlinked', {actorId, reason}, revision => {
      this.db.prepare(`INSERT INTO core_identity_links VALUES (?,?,?,'person:owner',?,?)
        ON CONFLICT(channel,account_id,subject_id) DO UPDATE SET active=excluded.active,revision=excluded.revision`)
        .run(channel, accountId, subjectId, Number(active), revision);
      return revision;
    });
  }
}

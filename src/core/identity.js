import {createHash} from 'node:crypto';
import {migrateCoreJournal} from '../../migrations/core-v1.js';

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const valid = value => typeof value === 'string' && value.length > 0 && value.length <= 240 && value.trim() === value;
const assertKeys = (...values) => {
  if (!values.every(valid)) throw new TypeError('身份标识无效');
};

export class IdentityService {
  #destinations = new WeakSet();

  constructor(db, {now = Date.now, onInvalidate = () => {}} = {}) {
    Object.assign(this, {db, now, onInvalidate});
    migrateCoreJournal(db);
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
    return this.db.prepare(`SELECT channel,account_id AS accountId,subject_id AS subjectId,
      principal_id AS principalId,active,revision FROM core_identity_links ORDER BY channel,account_id,subject_id`)
      .all().map(row => ({...row, active: Boolean(row.active)}));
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
    return link?.active ? link.principal_id : 'person:' + hash([channel, accountId, subjectId]);
  }

  #link(channel, accountId, subjectId) {
    return this.db.prepare('SELECT * FROM core_identity_links WHERE channel=? AND account_id=? AND subject_id=?')
      .get(channel, accountId, subjectId);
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
    if (this.#link(channel, accountId, subjectId)?.active === Number(active)) return this.revision;
    return this.change(active ? 'identity.linked' : 'identity.unlinked', {actorId, reason}, revision => {
      this.db.prepare(`INSERT INTO core_identity_links VALUES (?,?,?,'person:owner',?,?)
        ON CONFLICT(channel,account_id,subject_id) DO UPDATE SET active=excluded.active,revision=excluded.revision`)
        .run(channel, accountId, subjectId, Number(active), revision);
      return revision;
    });
  }
}

/**
 * 聊天登记簿：把「微信里有那些聊天」这件事从配置里解放出来。
 *
 * 以前 peers/groups 写在 bridge.local.json 里，是启动时的固定白名单：
 * 没写进去的聊天，transport 直接 `chat not allowed` 丢掉，宿主也在
 * dispatcher 的 `!peer` 分支里判 ignored。现在改成：
 *   配置里的 peers/groups 只是「种子」（带回应策略），真实清单由 transport
 *   自动发现后上报，逐条登记进 ledger.chats；每条聊天有自己的 replying 开关，
 *   默认关（只建会话、只认人，不生成回复）。
 *
 * 这个类只做「登记簿」的读写与视图，不碰 DSH 会话本身——会话由 dispatcher
 * 在需要时懒建。
 */

import { normalizeModelSelection } from '../harness/sessions.js';

const PRIVATE = 'private';
const GROUP = 'group';

// 面板要显示聊天名，但不能把 wxid 直接怼到界面上：没有名字时才退回 ID。
const cleanName = (value, fallback) => {
  const text = typeof value === 'string' ? value.replace(/\s+/gu, ' ').trim() : '';
  return text || fallback;
};

export class ChatRegistry {
  constructor({ledger, accountId, generation, seeds, discovery = true, now = Date.now}) {
    if (!ledger) throw new TypeError('聊天登记簿需要账本');
    Object.assign(this, {ledger, accountId, generation, discovery: discovery !== false, now});
    this.cache = null;
    this.seeds = Array.isArray(seeds) ? seeds : [];
    if (Array.isArray(seeds)) this.seed();
  }

  /**
   * 把配置里的 peers/groups/testGroup 写成种子条目。
   * 种子每次启动都会 upsert，但**只补传输侧事实**（名字/成员/触发词），
   * 不覆盖用户已经改过的 replying 与焦点策略——否则重启会把手动关掉的回应又打开。
   * 同时把已从配置移除的旧 configured 聊天停用并标为 removed（或 discovery=true 时降为 discovered），
   * 避免 host.sqlite 与 bridge.local.json 脱节。
   */
  seed() {
    const at = this.now();
    const owners = new Set(this.seeds.filter(p => p?.chatId && p.chatType === PRIVATE && p.isMaster === true).map(p => p.chatId));
    const conflict = owners.size > 1 || this.seeds.some(p => p?.chatType === PRIVATE && p.isMaster === false && owners.has(p.chatId));
    const ownerId = !conflict && owners.size === 1 ? [...owners][0] : null;
    this.ledger.tx(() => {
      this.ledger.reconcileOwner(this.accountId, this.generation, ownerId, conflict, at);
      this.reconcileRemovedSeeds(at);
      this.seedChats(at, ownerId);
    });
    this.cache = null;
  }

  reconcileRemovedSeeds(at) {
    const seedKeys = new Set(
      this.seeds
        .filter(p => p?.chatId)
        .map(p => `${p.chatType === GROUP ? GROUP : PRIVATE}:${p.chatId}`),
    );
    const rows = this.ledger.listChats(this.accountId, this.generation);
    for (const row of rows) {
      if (seedKeys.has(`${row.chat_type}:${row.chat_id}`)) continue;
      if (this.discovery) {
        if (row.source !== 'configured') continue;
      } else {
        if (row.source === 'removed' && !row.replying) continue;
      }
      if (row.replying) {
        if (typeof this.ledger.setReplyingInTx === 'function') {
          this.ledger.setReplyingInTx(this.accountId, this.generation, row.chat_type, row.chat_id, false, at);
        } else {
          this.ledger.setReplying(this.accountId, this.generation, row.chat_type, row.chat_id, false, at);
        }
      }
      this.ledger.setChatSource?.(
        this.accountId,
        this.generation,
        row.chat_type,
        row.chat_id,
        this.discovery ? 'discovered' : 'removed',
        at,
      );
    }
  }

  seedChats(at, ownerId) {
    for (const peer of this.seeds) {
      if (!peer?.chatId) continue;
      const chatType = peer.chatType === GROUP ? GROUP : PRIVATE;
      const existing = this.ledger.getChat(this.accountId, this.generation, chatType, peer.chatId);
      const treatAsFresh = !existing || existing.source === 'removed';
      this.ledger.upsertChat(this.accountId, this.generation, {
        chatType,
        chatId: peer.chatId,
        displayName: cleanName(peer.displayName, peer.alias ?? peer.chatId),
        alias: peer.alias ?? null,
        isMaster: chatType === PRIVATE && peer.chatId === ownerId,
        focusPolicy: peer.focusPolicy,
        groupMode: chatType === GROUP ? (peer.groupMode ?? 'regular') : null,
        members: peer.members ?? null,
        triggerText: peer.triggerText ?? null,
        triggerSenderId: peer.triggerSenderId ?? null,
        // 种子里没写 replying 的，保持既有值；首次登记或曾被移除后重新加入时默认「回」——
        // 配置里显式列出来的聊天本来就是被授权过的。
        replying: peer.replying ?? (treatAsFresh ? true : undefined),
        source: 'configured',
      }, at);
    }
  }

  /** 登记的聊天清单（面板/调度共用；默认过滤已从白名单移除的 removed 行）。 */
  list({cached = false, includeRemoved = false} = {}) {
    if (cached && !includeRemoved && this.cache) return this.cache;
    const all = this.ledger.listChats(this.accountId, this.generation).map(row => ({
      chatId: row.chat_id,
      chatType: row.chat_type,
      displayName: cleanName(row.display_name, row.chat_id),
      alias: row.alias ?? null,
      isMaster: row.is_master === 1,
      focusPolicy: row.focus_policy,
      groupMode: row.group_mode ?? null,
      members: parseMembers(row.members),
      triggerText: row.trigger_text ?? null,
      triggerSenderId: row.trigger_sender_id ?? null,
      replying: row.replying === 1,
      source: row.source,
      defaultModel: parseDefaultModel(row.default_model),
    }));
    const active = all.filter(chat => chat.source !== 'removed');
    this.cache = active;
    return includeRemoved ? all : active;
  }

  /** dispatcher 用的按 chatId 查表（每 tick 重建，发现新聊天立刻生效）。 */
  byChatId() {
    const map = new Map();
    for (const chat of this.list()) map.set(chat.chatId, chat);
    return map;
  }

  get(chatId) {
    const found = this.list().find(chat => chat.chatId === chatId);
    return found ?? null;
  }

  has(chatType, chatId) {
    const row = this.ledger.getChat(this.accountId, this.generation, chatType, chatId);
    return row != null && row.source !== 'removed';
  }

  /**
   * transport 自动发现上报的聊天清单。
   * 已登记的不重复创建会话，只更新名字；新出现的登记为「默认不回」。
   * @returns {{created:number,updated:number}} 供面板/日志显示本轮的发现结果。
   */
  upsertDiscovered(chats = []) {
    const at = this.now();
    let created = 0;
    let updated = 0;
    for (const chat of chats) {
      if (!chat?.chatId) continue;
      const chatType = chat.chatType === GROUP ? GROUP : PRIVATE;
      let members = chat.members ?? null;
      if (chatType === GROUP && members && typeof members === 'object' && !Array.isArray(members)) {
        const existing = this.ledger.getChat(this.accountId, this.generation, chatType, chat.chatId);
        const prev = existing?.members ? parseMembers(existing.members) : {};
        const nextMembers = {};
        for (const uid of Object.keys(members).sort()) {
          const label = members[uid];
          const clean = typeof label === 'string' ? label.trim() : '';
          if (clean) nextMembers[uid] = clean;
          else if (typeof prev[uid] === 'string' && prev[uid].trim()) nextMembers[uid] = prev[uid].trim();
          else nextMembers[uid] = '';
        }
        members = nextMembers;
      }
      const result = this.ledger.upsertChat(this.accountId, this.generation, {
        chatType,
        chatId: chat.chatId,
        displayName: cleanName(chat.displayName, chat.chatId),
        alias: chat.alias ?? null,
        groupMode: chatType === GROUP ? (chat.groupMode ?? 'regular') : null,
        members,
        // 新发现的聊天默认不回：只建会话、只认人，等用户在面板上逐条打开。
        replying: chat.replying,
        source: 'discovered',
      }, at);
      if (result.created) created++; else if (result.changed) updated++;
    }
    if (created || updated) this.cache = null;
    return {created, updated};
  }

  setReplying(chatType, chatId, replying) {
    if (replying && !this.discovery) {
      const existing = this.ledger.getChat(this.accountId, this.generation, chatType, chatId);
      if (existing?.source === 'removed') return false;
    }
    const result = this.ledger.setReplying(this.accountId, this.generation, chatType, chatId, replying, this.now());
    this.cache = null;
    return result.changes > 0;
  }

  setDefaultModel(chatType, chatId, selection) {
    const result = this.ledger.setChatDefaultModel(this.accountId, this.generation, chatType, chatId, selection, this.now());
    this.cache = null;
    return result.changes > 0;
  }

  /** 全部登记聊天的 scope（transport 的 claim 限定 + dispatcher 放行判断都用它）。 */
  scope() {
    return this.list().map(chat => `${chat.chatType}:${chat.chatId}`);
  }

  /** 清理登记（重建会话时用；下一次 seed/发现会重新写回来）。 */
  clear() {
    const result = this.ledger.clearChats(this.accountId, this.generation);
    this.cache = null;
    return result;
  }
}

function parseMembers(value) {
  if (typeof value !== 'string' || !value) return {};
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function parseDefaultModel(raw) {
  if (typeof raw !== 'string' || !raw) return null;
  try {
    return normalizeModelSelection(JSON.parse(raw));
  } catch {
    return null;
  }
}

export { PRIVATE as privateChatType, GROUP as groupChatType };

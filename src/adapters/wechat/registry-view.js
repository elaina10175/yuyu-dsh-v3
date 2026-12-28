import { DatabaseSync } from 'node:sqlite';
import { existsSync } from 'node:fs';
import { ChatRegistry } from '../../delivery/chat-registry.js';

// Management can resolve persisted scopes while the transport owns no ledger connection.
export function withWechatRegistry(file, config, run) {
  const seeds = [...(config?.peers ?? []), ...(config?.groups ?? []), ...(config?.testGroup ? [config.testGroup] : [])];
  const byKey = new Map(seeds.map(chat => [JSON.stringify([chat.chatType, chat.chatId]), chat]));
  let db;
  try {
    db = config && existsSync(file) ? new DatabaseSync(file, { readOnly: true }) : null;
    db?.exec('PRAGMA busy_timeout = 2000');
    if (db?.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='chats'").get()) {
      const ledger = { listChats: (account, epoch) => db.prepare(
        'SELECT * FROM chats WHERE account_id=? AND generation=? ORDER BY chat_type,display_name'
      ).all(account, epoch) };
      const persisted = new ChatRegistry({ ledger, accountId: config.accountId, generation: config.generation, discovery: config?.discovery !== false });
      const activeIds = new Set(seeds.map(chat => JSON.stringify([chat.chatType, chat.chatId])));
      for (const chat of persisted.list()) {
        const k = JSON.stringify([chat.chatType, chat.chatId]);
        if (config?.discovery === false && !activeIds.has(k)) continue;
        byKey.set(k, chat);
      }
    }
  } catch (error) {
    if (![5, 6].includes(error?.errcode) && !/SQLITE_(?:BUSY|LOCKED)|database is locked/iu.test(error?.message)) throw error;
    // 登记簿不可读时不采用可能已被撤销的初始授权。
    byKey.clear();
  } finally {
    db?.close();
  }
  const chats = [...byKey.values()];
  return run({
    list: () => chats,
    get: id => chats.find(chat => chat.chatId === id),
    has: (type, id) => byKey.has(JSON.stringify([type, id])),
  });
}

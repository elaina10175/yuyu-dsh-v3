const validUid = uid => typeof uid === 'string' && Boolean(uid.trim()) && uid !== '__self__' && !uid.endsWith('@chatroom');
const normalized = value => String(value ?? '').normalize('NFKC').trim().toLowerCase();

export function groupMembersNamedIn(text, members) {
  const aliases = new Map();
  for (const [uid, labels] of members) {
    for (const label of [uid, ...labels]) {
      const name = normalized(label);
      if (!name) continue;
      if (!aliases.has(name)) aliases.set(name, new Set());
      aliases.get(name).add(uid);
    }
  }
  const token = '[\\p{Script=Latin}\\p{N}_]';
  const names = [...aliases.keys()].sort((a, b) => b.length - a.length).map(name =>
    `(?<!${token})${name.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}(?!${token})`);
  const matched = new Set();
  if (names.length) {
    for (const [name] of normalized(text).matchAll(new RegExp(names.join('|'), 'gu'))) {
      const ids = aliases.get(name);
      if (ids.size === 1) matched.add(ids.values().next().value);
    }
  }
  return matched;
}

export function groupMemberAliases(store, peer, speakers = []) {
  const members = new Map();
  if (peer?.chatType !== 'group') return members;
  const add = (uid, ...labels) => {
    if (!validUid(uid) || uid === peer.chatId) return;
    if (!members.has(uid)) members.set(uid, new Set());
    for (const label of labels) {
      if (typeof label === 'string' && label.trim()) members.get(uid).add(label.trim());
    }
  };
  for (const [uid, name] of Object.entries(peer.members ?? {})) add(uid, name);
  const rows = store.db.prepare(`SELECT uid,name,nickname FROM people
    WHERE EXISTS (SELECT 1 FROM json_each(people.chats) WHERE value=?)`).all('group:' + peer.chatId);
  for (const row of rows) add(row.uid, row.nickname, row.name);
  for (const row of speakers ?? []) {
    if (!row.isSelf) add(row.senderId, row.senderName);
  }
  return members;
}

export function resolveGroupMember(members, value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 256) return null;
  const input = value.trim();
  if (members.has(input)) return input;
  const name = normalized(input);
  const hits = [...members].filter(([, labels]) => [...labels].some(label => normalized(label) === name));
  return hits.length === 1 ? hits[0][0] : null;
}

export function namesDifferentSubject(text, subject, members) {
  const aliases = new Map();
  for (const [uid, labels] of members ?? []) {
    for (const label of [uid, ...labels]) {
      const name = normalized(label);
      if (!name) continue;
      if (!aliases.has(name)) aliases.set(name, new Set());
      aliases.get(name).add(uid);
    }
  }
  const names = [...aliases.keys()].sort((a, b) => b.length - a.length);
  const sample = normalized(text);
  const other = name => aliases.get(name)?.size > 0 && !aliases.get(name).has(subject);
  const subjects = sample.split(/[，,。！？!?；;：:\n]/u);
  const atHead = head => names.find(label => head.startsWith(label) &&
    !/^[\p{Script=Latin}\p{N}_]/u.test(head.slice(label.length)));
  for (const clause of subjects) {
    const head = clause.trim();
    const name = atHead(head) ?? atHead(head.replace(/^(?:据说|听说|关于|最近|目前|今天|昨天|刚才)\s*/u, ''));
    if (other(name)) return true;
  }
  for (const [, name] of sample.matchAll(/(?:^|[\s，,。；;]|对方|群友|发言人|说话人|本人|他|她|ta)[(【\[]\s*([^\])】]+?)\s*[)】\]]/gu)) {
    if (other(name.trim())) return true;
  }
  return false;
}

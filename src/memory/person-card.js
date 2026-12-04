import { sanitizeMemoryText } from '../text/reply-text.js';
import { growthPreferenceLabel } from './growth-preference.js';
import { threadPhaseLabel } from './thread-timing.js';

const SHANGHAI_OFFSET_MS = 8 * 3_600_000;
const KIND_LABEL = {
  boundary: '边界',
  thread: '挂念',
  fact: '事实',
  habit: '习惯',
  impression: '印象',
  emotion: '情绪',
};

const normText = value => String(value ?? '').normalize('NFKC').replace(/\s+/gu, '').toLowerCase();

function shortDate(ms) {
  if (!Number.isFinite(Number(ms)) || Number(ms) <= 0) return '';
  try {
    const d = new Date(Number(ms) + SHANGHAI_OFFSET_MS);
    return `${String(d.getUTCMonth() + 1).padStart(2, '0')}/${String(d.getUTCDate()).padStart(2, '0')}`;
  } catch {
    return '';
  }
}

function factSourceIds(row) {
  let list = [];
  try {
    const parsed = JSON.parse(row.source_event_ids ?? '[]');
    if (Array.isArray(parsed)) list = parsed;
  } catch {}
  return [...new Set([row.event_id, ...list].filter(id => typeof id === 'string' && id))];
}

function formatGrowthToken(row, now, scope) {
  let clean = sanitizeMemoryText(String(row.text ?? '')).replace(/\s+/gu, ' ').trim();
  if (!clean) return '';
  const qualifier = growthPreferenceLabel(row);
  if (qualifier) clean += `（${qualifier}）`;
  if (row.kind === 'thread') {
    const phase = threadPhaseLabel(row, now, row.chat_type === 'private' && row.scope === scope);
    const due = shortDate(row.expires_at);
    const label = phase || (due ? `截至${due}` : '');
    return `${row.stage === 'candidate' ? '未证实的挂念' : '挂念'}：${clean}${label ? `（${label}）` : ''}`;
  }
  if (row.stage === 'candidate' && row.kind !== 'emotion') {
    return `未证实：${clean}`;
  }
  const label = KIND_LABEL[row.kind] ?? '印象';
  return `${label}：${clean}`;
}

function ownerSubjectSet(policy, destination, targetUid) {
  const out = [targetUid];
  if (!policy?.identity || !destination) return out;
  const principal = policy.identity.principal(destination);
  if (principal !== 'person:owner' || destination.chatType === 'group') return out;
  for (const link of policy.identity.links?.() ?? []) {
    if (link.active && link.principalId === 'person:owner' && link.subjectId) {
      if (!out.includes(link.subjectId)) out.push(link.subjectId);
    }
  }
  return out;
}

/**
 * 人物卡只读视图（PersonCardView）：
 * 聚合 GrowthJournal 活跃条目 + facts.about=uid，统一生成【关于TA】注入块或面板预览。
 */
export function renderPersonCards({
  store,
  growth = null,
  policy = null,
  destination = null,
  scope = null,
  targets = [],
  includeCandidatesFor = null,
  maxChars = 320,
  maxPerPerson = 6,
  sourceIds = null,
  growthDeps = null,
  nameOf = null,
} = {}) {
  if (!store || (!growth && typeof store.policyCandidates !== 'function' && typeof store.globalFacts !== 'function')) {
    return '';
  }
  const cleanTargets = [];
  const seenTargets = new Set();
  for (const uid of targets ?? []) {
    if (typeof uid !== 'string' || !uid || uid === '__self__' || /@chatroom$/u.test(uid)) continue;
    if (seenTargets.has(uid)) continue;
    seenTargets.add(uid);
    cleanTargets.push(uid);
    if (cleanTargets.length >= 3) break;
  }
  if (!cleanTargets.length) return '';

  const candidateSet = includeCandidatesFor instanceof Set
    ? includeCandidatesFor
    : new Set(Array.isArray(includeCandidatesFor) ? includeCandidatesFor : []);

  const ownerLinked = new Set();
  const primarySubject = cleanTargets[0];
  if (policy && destination && destination.chatType !== 'group' && policy.identity?.principal(destination) === 'person:owner') {
    for (const s of ownerSubjectSet(policy, destination, primarySubject)) {
      ownerLinked.add(s);
    }
  }

  const querySubjects = [...new Set([...cleanTargets, ...ownerLinked])];
  const dependencies = [];
  const now = growth?.now?.() ?? Date.now();
  const entriesMap = growth?.personEntriesForTurn
    ? growth.personEntriesForTurn({
        scope,
        destination,
        subjects: querySubjects,
        includeCandidatesFor: new Set([...candidateSet, ...ownerLinked]),
        maxPerPerson,
        sourceIds,
        growthDeps: growthDeps ? dependencies : null,
      })
    : new Map();

  const header = '【关于TA】';
  const lines = [];
  let used = header.length;

  for (const uid of cleanTargets) {
    const subjectsForTarget = uid === primarySubject && ownerLinked.size
      ? [...ownerLinked]
      : [uid];
    const rowSeen = new Set();
    const growthRows = [];
    for (const sub of subjectsForTarget) {
      for (const row of entriesMap.get(sub) ?? []) {
        if (rowSeen.has(row.id)) continue;
        rowSeen.add(row.id);
        growthRows.push(row);
      }
    }

    const aboutRows = [];
    if (policy && destination && typeof store.policyCandidates === 'function') {
      for (const sub of subjectsForTarget) {
        for (const row of store.policyCandidates({ about: sub })) {
          if (policy.authorizeMemoryRead(destination, row)) aboutRows.push(row);
          if (aboutRows.length >= 4) break;
        }
        if (aboutRows.length >= 4) break;
      }
    } else if (!policy && typeof store.globalFacts === 'function') {
      aboutRows.push(...store.globalFacts(scope, { about: uid, limit: 3 }));
    }

    const existingNorms = growthRows.map(row => normText(row.text)).filter(Boolean);
    const tokens = [];
    for (const row of growthRows) {
      const text = formatGrowthToken(row, now, scope ?? destination?.scope);
      if (text) tokens.push({ text, id: row.id });
    }

    const factTokens = [];
    const adoptedAbout = [];
    for (const row of aboutRows) {
      const clean = sanitizeMemoryText(String(row.text ?? '')).replace(/\s+/gu, ' ').trim();
      if (!clean) continue;
      const n = normText(clean);
      if (existingNorms.some(item => item === n || (n.length >= 4 && (item.includes(n) || n.includes(item))))) {
        continue;
      }
      existingNorms.push(n);
      adoptedAbout.push(row);
      factTokens.push(clean);
      if (factTokens.length >= 3) break;
    }
    if (factTokens.length) tokens.push({ text: `我知道的：${factTokens.join('；')}` });
    if (!tokens.length) continue;

    for (const row of adoptedAbout) {
      for (const id of factSourceIds(row)) sourceIds?.add(id);
    }

    const displayName = (typeof nameOf === 'function' ? nameOf(uid) : null)
      || store.personLabel?.(uid)
      || (uid === 'person:owner' ? '主人' : '对方');
    const safeName = String(displayName).replace(/\s+/gu, ' ').trim().slice(0, 24) || '对方';
    const prefix = `- ${safeName}：`;
    const budget = maxChars - used - 1;
    if (budget <= prefix.length + 6) break;

    const keptTokens = [];
    for (const {text:token,id} of tokens) {
      const dep = dependencies.find(item => item.growthId === id);
      const candidateBody = [...keptTokens, token].join('；');
      if (prefix.length + candidateBody.length <= budget) {
        keptTokens.push(token);
        if (dep) growthDeps.push(dep);
      } else if (!keptTokens.length) {
        const room = Math.max(6, budget - prefix.length);
        keptTokens.push(token.slice(0, room - 1) + '…');
        if (dep) growthDeps.push(dep);
        break;
      } else {
        break;
      }
    }
    if (!keptTokens.length) continue;
    const line = `${prefix}${keptTokens.join('；')}`;
    lines.push(line);
    used += line.length + 1;
  }

  return lines.length ? `${header}\n${lines.join('\n')}` : '';
}

/**
 * 为面板「人物档案」返回单人聚合视图：成长记事、相关事实、历史待导入备注与实际注入预览。
 */
export function inspectPersonCard({
  store,
  growth = null,
  policy = null,
  uid,
  allowedScopes = [],
  accountId = null,
  chatLabelOf = null,
  destinationByScope = null,
} = {}) {
  const person = store.person(uid);
  const scopeList = [...new Set((allowedScopes ?? []).filter(Boolean))];
  const isOwner = Boolean(
    accountId && policy?.identity?.resolveSubject?.('wechat', accountId, uid) === 'person:owner',
  );

  let entries = [];
  if (growth && (scopeList.length || (isOwner && accountId))) {
    const scopeRes = scopeList.length
      ? growth.admin('list', { scopes: scopeList, subject: uid, limit: 200 })
      : { items: [] };
    entries = [...(scopeRes.items ?? [])];
    if (isOwner && accountId) {
      const ownerUnifiedRows = growth.db.prepare(`SELECT * FROM growth_entries
        WHERE account_id=? AND subject=? AND source_kind='operator' AND visibility='owner-unified'
        ORDER BY updated_at DESC, id ASC LIMIT 50`).all(accountId, uid).map(row => growth.public(row));
      const seen = new Set(entries.map(item => item.id));
      for (const row of ownerUnifiedRows) {
        if (!seen.has(row.id)) entries.push(row);
      }
    }
    entries = entries.map(item => {
      const scopeLabel = item.visibility === 'owner-unified'
        ? '主人私聊+桌宠（跨端共享）'
        : (typeof chatLabelOf === 'function' ? chatLabelOf(item.scope) : null) || item.scope;
      return { ...item, scopeLabel };
    });
  }

  const factSeen = new Set();
  const facts = [];
  if (typeof store.policyCandidates === 'function') {
    for (const row of store.policyCandidates({ about: uid })) {
      if (factSeen.has(row.id)) continue;
      if (scopeList.length && !scopeList.includes(row.scope) && row.sensitive === 1) continue;
      if (policy && row.sensitive === 1 && !scopeList.includes(row.scope)) continue;
      factSeen.add(row.id);
      const pub = store.public(row);
      facts.push({
        ...pub,
        scopeLabel: pub.platform === 'coopanion'
          ? '桌宠'
          : (typeof chatLabelOf === 'function' ? chatLabelOf(row.scope) : null) || (pub.chatType === 'group' ? '微信群' : '私聊'),
      });
      if (facts.length >= 50) break;
    }
  }

  const legacyRaw = store.personNotes?.(uid, { limit: 20 }) ?? [];
  let importsByNoteId = new Map();
  try {
    const rows = store.db.prepare(`SELECT i.note_id, i.growth_id FROM legacy_note_imports i
      JOIN growth_entries g ON g.id=i.growth_id WHERE g.subject=? AND g.stage<>'archived'`).all(uid);
    importsByNoteId = new Map(rows.map(r => [Number(r.note_id), r.growth_id]));
  } catch {}
  const legacyNotes = legacyRaw.map(row => {
    const growthId = importsByNoteId.get(Number(row.id)) ?? null;
    return {
      id: row.id,
      text: row.text,
      kind: row.kind,
      createdAt: row.created_at,
      imported: growthId !== null,
      growthId,
    };
  });

  const previews = [];
  if (typeof destinationByScope === 'function') {
    for (const scope of scopeList) {
      const dest = destinationByScope(scope);
      if (!dest) continue;
      const text = renderPersonCards({
        store,
        growth,
        policy,
        destination: dest,
        scope,
        targets: [uid],
        includeCandidatesFor: new Set([uid]),
        maxChars: 360,
        nameOf: () => person?.displayName ?? uid,
      });
      if (text) {
        previews.push({
          scope,
          label: (typeof chatLabelOf === 'function' ? chatLabelOf(scope) : null) || scope,
          text,
        });
      }
    }
  }

  return {
    uid,
    person,
    isOwner,
    entries,
    facts,
    legacyNotes,
    notes: legacyNotes,
    previews,
  };
}

import { growthExpiry } from './growth.js';
import { unsafeDossierText, computeFamiliarity, FAMILIARITY_LABELS } from './person-dossier.js';
import { sanitizeMemoryText } from '../text/reply-text.js';
import { INJECTED_TITLES } from '../text/injected-context.js';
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

function groupRelationScope(destination, scope) {
  if (destination?.chatType !== 'group' || destination.channel === 'coopanion' ||
    (scope && destination.scope && scope !== destination.scope)) return null;
  const key = destination.scope ?? scope;
  try {
    const [accountId, chatType, chatId] = JSON.parse(key);
    return chatType === 'group' && (!destination.accountId || destination.accountId === accountId) &&
      (!destination.chatId || destination.chatId === chatId) ? key : null;
  } catch { return null; }
}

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
    const phase = threadPhaseLabel(row, now, row.chat_type === 'private' && row.scope === scope, row.threadEvidence);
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

/**
 * 人物卡只读视图（PersonCardView）：
 * 聚合 GrowthJournal 活跃条目 + facts.about=uid，统一生成【关于TA】注入块或面板预览。
 */
export function renderPersonCards({
  store,
  dossiers = store?.personDossiers,
  revocationIds = null,
  growth = null,
  relations = null,
  sourceRevoked = null,
  policy = store?.policy ?? null,
  isOwner = false,
  destination = null,
  scope = null,
  targets = [],
  includeCandidatesFor = null,
  maxChars = 320,
  maxPerPerson = 6,
  sourceIds = null,
  growthDeps = null,
  relationDepsByLine = null,
  nameOf = null,
} = {}) {
  if (!store || (!dossiers && !relations && !growth && typeof store.policyCandidates !== 'function' && typeof store.globalFacts !== 'function')) {
    return '';
  }
  const cleanTargets = [];
  const seenTargets = new Set();
  for (const uid of targets ?? []) {
    if (typeof uid !== 'string' || !uid || uid === '__self__' || /@chatroom$/u.test(uid)) continue;
    const canonical = dossiers?.canonicalUid(uid) ?? uid;
    if (seenTargets.has(canonical)) continue;
    seenTargets.add(canonical);
    cleanTargets.push(uid);
    if (cleanTargets.length >= 3) break;
  }
  if (!cleanTargets.length) return '';
  const relationScope = relations && groupRelationScope(destination, scope);

  const candidateSet = includeCandidatesFor instanceof Set
    ? includeCandidatesFor
    : new Set(Array.isArray(includeCandidatesFor) ? includeCandidatesFor : []);

  const primarySubject = cleanTargets[0];
  const privateView = ['private', 'desktop'].includes(destination?.chatType);
  const verifiedOwner = privateView && (policy ? policy.identity?.principal?.(destination) === 'person:owner' : isOwner === true);
  const ownerLinks = privateView ? policy?.identity?.links?.() ?? [] : [];
  const ownerSubjects = new Set(ownerLinks.filter(link => link.active && link.principalId === 'person:owner' &&
    !(link.channel === 'wechat' && policy.identity.wechatOwnerConflict?.(link.accountId))).map(link => link.subjectId));
  const ownerLinked = new Set();
  if (verifiedOwner && (primarySubject === destination.subjectId || primarySubject === destination.chatId || ownerSubjects.has(primarySubject))) {
    ownerLinked.add(primarySubject);
    for (const subject of ownerSubjects) ownerLinked.add(subject);
  }

  const subjects = uid => {
    const main = dossiers?.canonicalUid(uid) ?? uid;
    return [...new Set([uid, main, ...(dossiers?.aliasesOf?.(main) ?? []).map(item => item.aliasUid)])];
  };
  const querySubjects = [...new Set([...cleanTargets, ...ownerLinked].flatMap(subjects))];
  const revoked = id => sourceRevoked?.(id) ?? policy?.sourceIsRevoked?.(id) ?? store.policy?.sourceIsRevoked?.(id);
  const dependencies = [];
  const now = growth?.now?.() ?? Date.now();
  const entriesMap = growth?.personEntriesForTurn
    ? growth.personEntriesForTurn({
        scope,
        destination,
        subjects: querySubjects,
        includeCandidatesFor: new Set([...candidateSet, ...ownerLinked].flatMap(subjects)),
        maxPerPerson,
        sourceIds,
        growthDeps: growthDeps ? dependencies : null,
      })
    : new Map();

  const header = `【${INJECTED_TITLES.personCard}】`;
  const lines = [];
  let used = header.length;

  for (const uid of cleanTargets) {
    const linked = uid === primarySubject && ownerLinked.size ? [...ownerLinked] : [uid];
    const subjectsForTarget = [...new Set(linked.flatMap(subjects))];
    if (destination?.chatType === 'private' && !subjectsForTarget.includes(destination.chatId)) continue;
    if (destination?.chatType === 'desktop' && (!verifiedOwner ||
        !(subjectsForTarget.includes(destination.subjectId) || subjectsForTarget.some(id => ownerSubjects.has(id)) || (!policy && isOwner)))) continue;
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
      for (const about of subjects(uid)) aboutRows.push(...store.globalFacts(scope, { about, limit: 3 }));
    }

    const existingNorms = growthRows.map(row => normText(row.text)).filter(Boolean);
    const tokens = [];
    for (const row of growthRows) {
      const text = formatGrowthToken(row, now, scope ?? destination?.scope);
      if (text) tokens.push({ text, id: row.id, priority: row.kind === 'boundary' || row.kind === 'thread' });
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
    if (factTokens.length) tokens.push({ text: `我知道的：${factTokens.join('；')}`,facts:adoptedAbout });
    if (relationScope && relations) {
      const seenRelations = new Set();
      for (const row of relations.listForScope(relationScope, { subjects: subjectsForTarget, limit: 2, sourceRevoked })) {
        if (seenRelations.has(row.id)) continue;
        seenRelations.add(row.id);
        const otherUid = subjectsForTarget.includes(row.subject_a) ? row.subject_b : row.subject_a;
        const label = sanitizeMemoryText((typeof nameOf === 'function' ? nameOf(otherUid) : null) || store.personLabel?.(otherUid) || otherUid)
          .replace(/\s+/gu, ' ').trim().slice(0, 24) || '群友';
        tokens.push({ text: `群内关系：和${label}是${row.relation}`, relationRow: row });
      }
    }
    const dossier = linked.map(sub => dossiers?.get(dossiers.canonicalUid(sub)))
      .find(row => row?.status === 'ready' && row.impression);
    if (dossier && !dossier.sourceRevoked) {
      const publicIds = dossier.sourceEventIds ?? [];
      const privateIds = dossier.privateSourceEventIds ?? [];
      const privateOnly = dossier.visibility === 'private-only' || (!publicIds.length && privateIds.length > 0);
      const allIds = [...publicIds, ...privateIds];
      const ownerRecord = dossier.familiarity === 'owner' || dossier.ownerEpoch ||
        (destination?.chatType === 'private' && destination.accountId &&
          policy?.identity?.resolveSubject?.('wechat', destination.accountId, dossier.uid) === 'person:owner') ||
        allIds.some(id => id.startsWith('coopanion:')) || ownerLinks.some(link => link.subjectId === dossier.uid);
      const ownView = privateView && (ownerRecord ? verifiedOwner : destination.chatType === 'private');
      const impressions = [];
      if (!allIds.some(revoked) && (!privateOnly || ownView)) {
        if (!unsafeDossierText(dossier.impression) && !unsafeDossierText(dossier.summary))
          impressions.push({ text: sanitizeMemoryText(dossier.impression), short: sanitizeMemoryText(dossier.summary),
            revocations: privateOnly ? allIds : publicIds });
        if (verifiedOwner && (ownerSubjects.has(dossier.uid) || dossier.uid === destination.subjectId ||
            dossier.uid === destination.chatId || (!policy && isOwner)) && dossier.privateImpression && !unsafeDossierText(dossier.privateImpression)) {
          impressions.push({ text: '私下：' + sanitizeMemoryText(dossier.privateImpression), revocations: privateIds });
        }
      }
      tokens.unshift(...impressions);
    }
    if (!tokens.length) continue;

    const displayName = dossiers?.remarkOf?.(uid) || (typeof nameOf === 'function' ? nameOf(uid) : null)
      || store.personLabel?.(uid)
      || (uid === 'person:owner' ? '主人' : '对方');
    const safeName = String(displayName).replace(/\s+/gu, ' ').trim().slice(0, 24) || '对方';
    const prefix = `- ${safeName}：`;
    const budget = maxChars - used - 1;
    if (budget <= prefix.length + 6) break;

    const reserved = tokens.reduce((n, token) => n + (token.priority || (token.revocations && !token.short) ? token.text.length + 1 : 0), 0);
    const keptTokens = [];
    const relationDeps = [];
    for (const {text, short, id, relationRow, revocations, facts} of tokens) {
      let token = text;
      if (revocations) {
        // 历史来源仅作为撤回依赖，不能要求实时微信 transport 证明。
        const room = budget - prefix.length - (keptTokens.length ? keptTokens.join('；').length + 1 : 0);
        const share = Math.floor((maxChars - header.length) / cleanTargets.length) - prefix.length - 1;
        if (short && token.length + reserved > Math.min(room, share)) token = short;
        if (!token || (token.length > room && keptTokens.length)) continue;
      }
      const dep = dependencies.find(item => item.growthId === id);
      const candidateBody = [...keptTokens, token].join('；');
      if (prefix.length + candidateBody.length <= budget) {
        keptTokens.push(token);
        for (const row of facts??[])for(const id of factSourceIds(row))sourceIds?.add(id);
        for (const eventId of revocations ?? []) revocationIds?.add(eventId);
        if (dep) growthDeps.push(dep);
        if (relationRow) {
          sourceIds?.add(relationRow.event_id);
          relationDeps.push({ relationId: relationRow.id, revision: relationRow.revision, stage: relationRow.stage });
        }
      } else if (relationRow) {
        continue;
      } else if (!keptTokens.length) {
        const room = Math.max(6, budget - prefix.length);
        keptTokens.push(token.slice(0, room - 1) + '…');
        for (const row of facts??[])for(const id of factSourceIds(row))sourceIds?.add(id);
        for (const eventId of revocations ?? []) revocationIds?.add(eventId);
        if (dep) growthDeps.push(dep);
        break;
      } else {
        break;
      }
    }
    if (!keptTokens.length) continue;
    const line = `${prefix}${keptTokens.join('；')}`;
    if (relationDeps.length) relationDepsByLine?.set(line, relationDeps);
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
  relations = null,
  policy = null,
  uid,
  allowedScopes = [],
  accountId = null,
  chatLabelOf = null,
  destinationByScope = null,
  nameInScope = null,
  personDossier = null,
  owner = false,
} = {}) {
  const dossiers = store.personDossiers;
  const canonicalUid = dossiers?.canonicalUid(uid) ?? uid;
  const aliasUids = (dossiers?.aliasesOf(canonicalUid) ?? []).map(item => item.aliasUid);
  const subjects = [canonicalUid, ...aliasUids];
  const people = subjects.map(id => store.person(id)).filter(Boolean);
  const person = people.length ? { ...people[0], chats: [...new Set(people.flatMap(p => p.chats ?? []))] } : null;
  const now = growth?.now?.() ?? store.now?.() ?? Date.now();
  const scopeList = [...new Set((allowedScopes ?? []).filter(Boolean))];
  const isOwner = !policy?.identity?.wechatOwnerConflict?.(accountId) && (owner || Boolean(
    accountId && policy?.identity?.resolveSubject?.('wechat', accountId, canonicalUid) === 'person:owner',
  ));
  const related = relations?.listForPerson(canonicalUid, { subjects, allowedScopes: scopeList, limit: 200 }) ?? [];
  const relationViews = [...new Map(related.map(row => [row.id, row])).values()].map(row => {
    const otherUid = subjects.includes(row.subject_a) ? row.subject_b : row.subject_a;
    return {
      id: row.id, scope: row.scope, scopeLabel: chatLabelOf?.(row.scope) || row.scope,
      chatId: row.chat_id, otherUid, otherName: nameInScope?.(row.scope, otherUid) || store.personLabel?.(otherUid) || otherUid,
      relation: row.relation, quote: row.quote, sourceKind: row.source_kind, updatedAt: row.updated_at,
    };
  });

  let entries = [];
  if (growth && (scopeList.length || (isOwner && accountId))) {
    if (scopeList.length) entries = subjects.flatMap(subject =>
      growth.admin('list', { scopes: scopeList, subject, limit: 200 }).items ?? []);
    if (isOwner && accountId) {
      const ownerUnifiedRows = growth.db.prepare(`SELECT * FROM growth_entries
        WHERE account_id=? AND subject IN (SELECT value FROM json_each(?)) AND source_kind='operator' AND visibility='owner-unified'
        ORDER BY updated_at DESC, id ASC LIMIT 50`).all(accountId, JSON.stringify(subjects)).map(row => growth.public(row));
      const seen = new Set(entries.map(item => item.id));
      for (const row of ownerUnifiedRows) {
        if (!seen.has(row.id)) entries.push(row);
      }
    }
    entries = entries.map(item => {
      const scopeLabel = item.visibility === 'owner-unified'
        ? '主人私聊+桌宠（跨端共享）'
        : (typeof chatLabelOf === 'function' ? chatLabelOf(item.scope) : null) || item.scope;
      const expiry = growthExpiry(item);
      return { ...item, scopeLabel, isExpired: expiry != null && expiry <= now };
    });
  }

  const factSeen = new Set();
  const facts = [];
  if (typeof store.policyCandidates === 'function') {
    for (const row of subjects.flatMap(about => store.policyCandidates({ about }))) {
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

  const legacyRaw = subjects.flatMap(subject => store.personNotes?.(subject, { limit: 20 }) ?? []);
  let importsByNoteId = new Map();
  try {
    const rows = store.db.prepare(`SELECT i.note_id, i.growth_id FROM legacy_note_imports i
      JOIN growth_entries g ON g.id=i.growth_id WHERE g.subject IN (SELECT value FROM json_each(?)) AND g.stage<>'archived'`).all(JSON.stringify(subjects));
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
        dossiers: dest.chatType === 'private' && !subjects.includes(dest.chatId) ? null : dossiers,
        growth,
        relations,
        policy,
        destination: dest,
        scope,
        targets: [uid],
        includeCandidatesFor: new Set([uid]),
        maxChars: 360,
        nameOf: target => nameInScope?.(scope, target) ?? (target === uid ? person?.displayName : null),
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

  const active = item => !item.isExpired && ['candidate', 'stable', 'needs-review'].includes(item.stage);
  const row = dossiers?.get(canonicalUid);
  const stats = personDossier?.collectMaterials(canonicalUid);
  const familiarity = isOwner ? 'owner' : stats?.familiarity ?? row?.familiarity ?? computeFamiliarity({ msgCount: person?.count });
  return {
    uid,
    canonicalUid, aliasUids, remark: dossiers?.remarkOf(canonicalUid) ?? null,
    dossier: { uid: canonicalUid, status: 'empty', locked: false, ...row, familiarity,
      familiarityLabel: FAMILIARITY_LABELS[familiarity], versions: dossiers?.versions(canonicalUid) ?? [],
      pendingNewMessages: stats?.pendingNewMessages ?? 0 },
    activeEntries: entries.filter(active),
    historyEntries: entries.filter(item => !active(item)),
    person,
    isOwner,
    entries,
    relations: relationViews,
    facts,
    legacyNotes,
    notes: legacyNotes,
    previews,
  };
}

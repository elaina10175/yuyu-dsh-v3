import { createHash, randomUUID } from 'node:crypto';
import { biliShareMaterial } from '../bili/bili-share.js';
import { serialQueue } from '../bili/sync-files.js';
import { failureCooldownMs, proactiveState } from './proactive-state.js';

const dayMs = 86_400_000;
const bjOffset = 8 * 3_600_000;
const ownerKinds = ['owner-outreach', 'bili-share', 'thread-followup'];
const shareKinds = ['bili-share'];
const greetings = {
  morning: { kind: 'morning-greeting', label: '早安' },
  evening: { kind: 'evening-greeting', label: '晚安' },
};
const target = peer => ({ name: peer.displayName ?? peer.name ?? peer.chatId, chatType: peer.chatType });
const clockMinutes = value => Number(value.slice(0, 2)) * 60 + Number(value.slice(3));
const dayStart = now => Math.floor((now + bjOffset) / dayMs) * dayMs - bjOffset;
export const bjDateKey = now => new Date(now + bjOffset).toISOString().slice(0, 10);
export const bjMinutesOfDay = now => Math.floor((now - dayStart(now)) / 60_000);

export function inQuietWindow(now, quietStart, quietEnd) {
  const minute = bjMinutesOfDay(now);
  const start = clockMinutes(quietStart), end = clockMinutes(quietEnd);
  return start > end ? minute >= start || minute < end : minute >= start && minute < end;
}

export function permitsProactive(event, peer, proactive, bili, now) {
  if (!proactive.enabled || proactive.paused || !peer || peer.replying === false || peer.chatType !== event.chatType) return false;
  const owner = peer.chatType === 'private' && peer.isMaster === true;
  if (event.proactiveKind === 'morning-greeting') return owner && proactive.morningGreetingEnabled === true;
  if (event.proactiveKind === 'evening-greeting') return owner && proactive.eveningGreetingEnabled === true;
  const quiet = inQuietWindow(now, proactive.quietStart, proactive.quietEnd);
  if (event.proactiveKind === 'system-alert') return owner && proactive.systemAlertsEnabled === true && (!quiet || Number(event.alertLevel) >= 3);
  if (quiet) return false;
  if (event.proactiveKind === 'thread-followup') return owner && proactive.threadFollowupEnabled === true && proactive.dailyOwnerCap > 0;
  if (event.proactiveKind === 'owner-outreach') return owner && proactive.ownerOutreachEnabled && proactive.dailyOwnerCap > 0;
  if (!bili.enabled) return false;
  if (!bili.includeLink && event.requiredUrl) return false;
  if (event.proactiveKind === 'bili-dynamic') return bili.dynamicsEnabled && (owner ? bili.dynamicsAllowOwnerPrivate :
    peer.chatType === 'group' && bili.dynamicsAllowedGroups.includes(peer.chatId));
  return event.proactiveKind === 'bili-share' && bili.shareEnabled && (owner ? bili.shareAllowOwnerPrivate && proactive.dailyOwnerCap > 0 :
    peer.chatType === 'group' && proactive.groupDailyShareCap > 0 && bili.shareAllowedGroups.includes(peer.chatId));
}

export function createProactiveOutreach({ dataDir, ledger, accountId, generation, chats, config, biliConfig,
  biliDynamics, biliShare, dispatch, closureMaterial, recentSnippet, threadFollowups, active = () => true, now = Date.now }) {
  const state = proactiveState(dataDir, 'proactive-outreach.json', {
    bjDate: null, lastProactiveSentAt: null, unansweredStreak: 0, dailyOwnerCount: 0, cooldownUntil: 0,
    confirmedCount: 0, failedCount: 0, dailyFailedCount: 0, lastFailureCooldownMs: 0,
  });
  const alerts = serialQueue();
  let flight, lastError = null;
  const enabled = () => active() && config().enabled && !config().paused;
  const ownerPeer = () => chats().find(peer => peer.chatType === 'private' && peer.isMaster === true && peer.replying !== false);
  const permits = (kind, peer, at = now()) => enabled() && permitsProactive({ proactiveKind: kind, chatType: peer?.chatType }, peer, config(), biliConfig(), at);
  const bindingKey = peer => createHash('sha256').update(JSON.stringify([accountId, generation, peer.chatId])).digest('hex').slice(0, 16);
  const greetingEventId = (kind, date, peer) => `proactive:${kind}:${date}:${bindingKey(peer)}`;
  const greetingState = eventId => ledger.db.prepare('SELECT state FROM inbox WHERE event_id=?').get(eventId)?.state;
  const greetingOutcome = eventId => ledger.proactiveOutcomeStatus(eventId);

  function recentFailureMetrics(peer, at, kinds = null) {
    const since = dayStart(at);
    const daily = ledger.proactiveFailureMetrics(accountId, generation, 'private', peer.chatId, since, kinds);
    const latestInbound = ledger.latestOwnerInboundAt(accountId, generation, peer.chatId);
    const windowStart = Math.max(0, at - dayMs);
    const recentSince = latestInbound === null ? windowStart : Math.max(latestInbound + 1, windowStart);
    const recent = ledger.proactiveFailureMetrics(accountId, generation, 'private', peer.chatId, recentSince, kinds);
    return { daily, latestInbound, recent };
  }

  function ownerUsage(peer, at) {
    const { daily: todayFailures, latestInbound, recent: failures } = recentFailureMetrics(peer, at, ownerKinds);
    const today = ledger.proactiveMetrics(accountId, generation, 'private', peer.chatId, dayStart(at), ownerKinds);
    const streak = ledger.proactiveMetrics(accountId, generation, 'private', peer.chatId, latestInbound ?? 0, ownerKinds);
    const last = streak.lastAt ?? ledger.proactiveMetrics(accountId, generation, 'private', peer.chatId, 0, ownerKinds).lastAt;
    const ownerDeliveryFailedToday = ledger.proactiveFailureMetrics(accountId, generation, 'private', peer.chatId, dayStart(at)).count;
    const confirmedCount = ledger.db.prepare(`SELECT COUNT(*) AS count FROM (
      SELECT o.event_id FROM outbox o JOIN inbox i USING(event_id)
      WHERE o.account_id=? AND o.chat_id=? AND o.event_id GLOB 'proactive:*'
        AND json_extract(i.payload,'$.accountId')=? AND json_extract(i.payload,'$.generation')=?
        AND json_extract(i.payload,'$.chatId')=? AND json_extract(i.payload,'$.chatType')='private'
        AND json_extract(i.payload,'$.origin')='proactive'
        AND json_extract(i.payload,'$.proactiveKind') IN (SELECT value FROM json_each(?))
        AND json_extract(i.payload,'$.sentAt')>=?
      GROUP BY o.event_id
      HAVING SUM(CASE WHEN o.status<>'confirmed' THEN 1 ELSE 0 END)=0
    )`).get(accountId, peer.chatId, accountId, generation, peer.chatId, JSON.stringify(ownerKinds), Math.max(dayStart(at), latestInbound ?? 0)).count;
    return { bjDate: bjDateKey(at), dailyOwnerCount: today.count, unansweredStreak: streak.count,
      latestOwnerInboundAt: latestInbound, lastProactiveSentAt: last, confirmedCount,
      failedCount: failures.count, dailyFailedCount: todayFailures.count, ownerDeliveryFailedToday,
      lastFailedAt: failures.lastFailedAt, lastFailureCooldownMs: failureCooldownMs(failures.count) };
  }

  function cooldown(usage) {
    const stored = (usage.latestOwnerInboundAt ?? 0) <= (state.value.latestOwnerInboundAt ?? 0) ? state.value.cooldownUntil : 0;
    return Math.max(stored, (usage.lastFailedAt ?? 0) + usage.lastFailureCooldownMs);
  }

  function ownerPendingKind(peer, at) {
    return ledger.db.prepare(`SELECT json_extract(payload,'$.proactiveKind') AS kind FROM inbox JOIN event_work USING(event_id)
      WHERE inbox.event_id GLOB 'proactive:*' AND state='proactive' AND expires_at>? AND json_extract(payload,'$.sentAt')>=? AND json_extract(payload,'$.accountId')=?
        AND json_extract(payload,'$.generation')=? AND json_extract(payload,'$.chatType')='private' AND json_extract(payload,'$.chatId')=?
        AND json_extract(payload,'$.proactiveKind') IN ('owner-outreach','bili-share','thread-followup') ORDER BY created_at LIMIT 1`)
      .get(at, dayStart(at), accountId, generation, peer.chatId)?.kind;
  }

  function ownerBlock(peer, kind, at) {
    if (!permits(kind, peer, at)) return 'paused-or-quiet';
    const settings = config();
    const usage = ownerUsage(peer, at);
    if (usage.dailyFailedCount >= 3) return 'failure-daily-cap';
    if (usage.lastFailedAt !== null && at < usage.lastFailedAt + usage.lastFailureCooldownMs) return 'failure-cooldown';
    if (usage.dailyOwnerCount >= settings.dailyOwnerCap) return 'owner-daily-cap';
    if (usage.unansweredStreak >= settings.maxUnansweredStreak) return 'owner-unanswered';
    const anchor = Math.max(usage.latestOwnerInboundAt ?? 0, usage.lastProactiveSentAt ?? 0);
    if (anchor && at - anchor < settings.minIdleMinutes * 60_000) return 'owner-idle';
    if (at < cooldown(usage)) return 'cooldown';
    const pending = ownerPendingKind(peer, at);
    if (pending && pending !== kind && permits(pending, peer, at)) return 'busy';
    return null;
  }

  function ownerDeliveryFailure(peer, at) {
    const { daily, recent } = recentFailureMetrics(peer, at);
    if (daily.count >= 3) return 'failure-daily-cap';
    return recent.lastFailedAt !== null && at < recent.lastFailedAt + failureCooldownMs(recent.count) ? 'failure-cooldown' : null;
  }

  function greetingCandidate(period, peer, at, { manual = false } = {}) {
    const { kind, label } = greetings[period];
    const settings = config(), date = bjDateKey(at), time = settings[`${period}GreetingTime`];
    const start = clockMinutes(time), duration = settings.greetingWindowMinutes;
    const minute = bjMinutesOfDay(at);
    const offset = (minute - start + 1440) % 1440;
    const inWindow = offset < duration;
    const previousDay = inWindow && minute < start;
    const windowStartMs = dayStart(at) + start * 60_000 - (previousDay ? dayMs : 0);
    const windowEndMs = windowStartMs + duration * 60_000;
    const windowDate = bjDateKey(windowStartMs);
    const eventDate = manual ? date : windowDate;
    const eventId = peer ? greetingEventId(kind, eventDate, peer) : null;
    const existing = eventId && greetingState(eventId);
    const ownerActive = Boolean(peer && inWindow && (!manual || windowDate === date) &&
      ledger.latestOwnerInboundAt(accountId, generation, peer.chatId) >= windowStartMs);
    const greetingEnabled = settings[`${period}GreetingEnabled`] === true;
    let reason = null;
    if (existing && existing !== 'proactive') reason = 'already-handled';
    else if (!enabled()) reason = 'paused-or-disabled';
    else if (!peer) reason = 'no-owner';
    else if (!permits(kind, peer, at)) reason = 'disabled';
    else if (!manual && !inWindow) reason = 'outside-greeting-window';
    else if (ownerActive) reason = 'owner-active-in-window';
    else reason = ownerDeliveryFailure(peer, at);
    const todayEventId = peer ? (eventDate === date ? eventId : greetingEventId(kind, date, peer)) : null;
    const todayStatus = todayEventId ? greetingOutcome(todayEventId) : 'none';
    return { kind, label, time, greetingEnabled, inWindow, windowDate, windowStartMs, windowEndMs, ownerActive,
      deliveryStatus: todayStatus,
      sentToday: todayStatus === 'in-flight' || todayStatus === 'confirmed',
      state: existing ?? null, eventId, reason };
  }

  function previewGreetings() {
    const at = now(), peer = active() && ownerPeer();
    const candidates = Object.keys(greetings).map(period => greetingCandidate(period, peer, at));
    return { ok: true, source: '北京时间问候', candidates, targets: peer ? [target(peer)] : [] };
  }

  async function sendGreeting(period, { manual = false } = {}) {
    const peer = ownerPeer(), at = now();
    const candidate = greetingCandidate(period, peer, at, { manual });
    const { kind, label, state: existing, eventId, reason, windowStartMs, windowEndMs } = candidate;
    if (reason) {
      if ((reason === 'owner-active-in-window' || reason === 'outside-greeting-window') && existing === 'proactive') {
        ledger.skip(eventId, reason, at);
      }
      return { ok: true, skipped: true, reason, ...(reason === 'already-handled' ? { duplicate: true, eventId } : {}) };
    }
    const monitorActivity = candidate.inWindow && (!manual || candidate.windowDate === bjDateKey(at));
    return dispatch({ eventId, proactiveKind: kind, chatType: 'private', chatId: peer.chatId, sentAt: at,
      ...(!manual ? { expiresAt: windowEndMs } : {}),
      promptText: `给主人一句自然、简短的${label}问候。只输出要发的正文，不使用工具。`,
      canAttempt: () => ownerPeer()?.chatId === peer.chatId && permits(kind, peer) && (manual || now() < windowEndMs) &&
        (!monitorActivity || (ledger.latestOwnerInboundAt(accountId, generation, peer.chatId) ?? -Infinity) < windowStartMs) });
  }

  async function sendOwnerAlert(input) {
    const skip = reason => ({ ok: false, skipped: true, reason });
    if (!enabled()) return skip('paused-or-disabled');
    const peer = ownerPeer();
    if (!peer) return skip('no-owner');
    const settings = config(), at = now();
    if (!settings.systemAlertsEnabled) return skip('disabled');
    if (!input || ![Object.prototype, null].includes(Object.getPrototypeOf(input))) return { ok: false, error: '系统告警参数无效' };
    const { kind = 'memory-card-alert', level = 1, chars, maxChars, percent, message, alertKey } = input;
    if (typeof kind !== 'string' || !kind.trim() || kind.length > 120 || !Number.isSafeInteger(level) || level < 1 ||
        (chars !== undefined && (!Number.isSafeInteger(chars) || chars < 0)) ||
        (maxChars !== undefined && (!Number.isSafeInteger(maxChars) || maxChars <= 0)) ||
        (percent !== undefined && (!Number.isFinite(percent) || percent < 0)) ||
        (message !== undefined && typeof message !== 'string') ||
        (alertKey !== undefined && (typeof alertKey !== 'string' || !/^[a-zA-Z0-9:._-]{1,80}$/u.test(alertKey)))) {
      return { ok: false, error: '系统告警参数无效' };
    }
    const memory = kind === 'memory-card-alert';
    const kindKey = memory ? kind : createHash('sha256').update(kind).digest('hex').slice(0, 16);
    const lvl = Math.min(3, level);
    const binding = bindingKey(peer);
    let prefix, nextSlot;
    if (alertKey !== undefined) {
      const keyHash = createHash('sha256').update(alertKey).digest('hex').slice(0, 12);
      prefix = `proactive:system-alert:${kindKey}:L${lvl}:${keyHash}:`;
      const latest = ledger.db.prepare(`SELECT event_id FROM inbox
        WHERE event_id GLOB ? AND json_extract(payload,'$.accountId')=? AND json_extract(payload,'$.generation')=?
          AND json_extract(payload,'$.chatId')=?
        ORDER BY CAST(substr(event_id, ?) AS INTEGER) DESC, received_at DESC LIMIT 1`)
        .get(`${prefix}*`, accountId, generation, peer.chatId, prefix.length + 1);
      const latestId = latest?.event_id;
      const latestStatus = latestId ? ledger.proactiveOutcomeStatus(latestId) : 'none';
      if (latestStatus === 'confirmed') {
        return { ok: true, confirmed: true, duplicate: true, deliveryStatus: 'confirmed', eventId: latestId };
      }
      if (latestStatus === 'in-flight') {
        return { ok: true, accepted: true, inFlight: true, confirmed: false, duplicate: true, deliveryStatus: 'in-flight', eventId: latestId };
      }
      nextSlot = (latestId ? Number.parseInt(latestId.slice(prefix.length), 10) || 0 : 0) + 1;
    } else {
      prefix = `proactive:system-alert:${bjDateKey(at)}:${kindKey}:L${lvl}:`;
      const { slot } = ledger.db.prepare(`SELECT COALESCE(MAX(CAST(substr(event_id, ?) AS INTEGER)), 0) AS slot FROM inbox
        WHERE event_id GLOB ? AND json_extract(payload,'$.accountId')=? AND json_extract(payload,'$.generation')=?
          AND json_extract(payload,'$.chatId')=?`).get(prefix.length + 1, `${prefix}*`, accountId, generation, peer.chatId);
      nextSlot = slot + 1;
    }
    if (level < 3 && inQuietWindow(at, settings.quietStart, settings.quietEnd)) return skip('quiet-window');
    const failure = ownerDeliveryFailure(peer, at);
    if (failure) return skip(failure);
    const usage = percent ?? (chars !== undefined && maxChars !== undefined ? chars / maxChars * 100 : undefined);
    const budget = [usage === undefined ? null : `${Number(usage.toFixed(1))}%`,
      chars !== undefined && maxChars !== undefined ? `${chars} / ${maxChars} 字符` : null].filter(Boolean).join('，');
    const heading = ['提醒', '警告', '紧急告警'][lvl - 1];
    const subject = memory ? 'SurfCore 记忆卡' : 'SurfCore B 站系统';
    const directText = `${subject}${heading}${budget ? `，当前用量 ${budget}` : ''}。请到 SurfCore 面板${memory && (lvl >= 2 || usage >= 90) ? '检查并压缩记忆卡' : '查看详情'}。`;
    const eventId = `${prefix}${nextSlot}:${binding}`;
    const outcome = await dispatch({ eventId, proactiveKind: 'system-alert', chatType: 'private', chatId: peer.chatId,
      directText, alertLevel: lvl, sentAt: at,
      canAttempt: () => enabled() && permitsProactive({ proactiveKind: 'system-alert', chatType: 'private', alertLevel: lvl },
        ownerPeer(), config(), biliConfig(), now()) && ownerPeer()?.chatId === peer.chatId });
    const deliveryStatus = outcome.deliveryStatus ?? (outcome.accepted ? 'in-flight' : 'skipped');
    return {
      ...outcome,
      deliveryStatus,
      confirmed: deliveryStatus === 'confirmed',
      ok: Boolean(outcome.accepted || deliveryStatus === 'confirmed' || deliveryStatus === 'in-flight'),
    };
  }

  const status = () => {
    const at = now(), settings = config(), peer = active() && ownerPeer();
    const usage = peer ? ownerUsage(peer, at) : state.value;
    const morningStatus = peer ? greetingOutcome(greetingEventId(greetings.morning.kind, bjDateKey(at), peer)) : 'none';
    const eveningStatus = peer ? greetingOutcome(greetingEventId(greetings.evening.kind, bjDateKey(at), peer)) : 'none';
    return { ...usage, cooldownUntil: cooldown(usage), enabled: settings.enabled, paused: settings.paused,
      quiet: inQuietWindow(at, settings.quietStart, settings.quietEnd), active: Boolean(active()),
      dynamics: biliDynamics.status(), share: biliShare.status(), lastError,
      greetings: { morningEnabled: settings.morningGreetingEnabled, morningTime: settings.morningGreetingTime,
        eveningEnabled: settings.eveningGreetingEnabled, eveningTime: settings.eveningGreetingTime,
        greetingWindowMinutes: settings.greetingWindowMinutes, systemAlertsEnabled: settings.systemAlertsEnabled,
        morningStatus, eveningStatus,
        morningSentToday: morningStatus === 'in-flight' || morningStatus === 'confirmed',
        eveningSentToday: eveningStatus === 'in-flight' || eveningStatus === 'confirmed' } };
  };

  async function recordOwner(peer, outcome) {
    if (outcome.pending || (!outcome.accepted && !outcome.skipped)) return;
    const at = now();
    await state.save({ ...state.value, ...ownerUsage(peer, at),
      cooldownUntil: outcome.skipped ? at + config().minIdleMinutes * 60_000 : 0 });
  }

  function groupShareBlock(peer, at) {
    if (!permits('bili-share', peer, at)) return 'paused-or-quiet';
    if (ledger.proactiveMetrics(accountId, generation, 'group', peer.chatId, dayStart(at), shareKinds).count >= config().groupDailyShareCap) {
      return 'group-daily-cap';
    }
    return null;
  }

  async function share({ owner = true, groups = true } = {}) {
    await biliShare.reconcile?.();
    const outcomes = [];
    if (groups) for (const peer of chats().filter(peer => peer.chatType === 'group' && biliConfig().shareAllowedGroups.includes(peer.chatId))) {
      const reason = groupShareBlock(peer, now());
      outcomes.push(reason ? { skipped: true, reason } : await biliShare.send(peer, bjDateKey(now()), {
        canAttempt: () => !groupShareBlock(peer, now()),
      }));
    }
    const peer = owner && ownerPeer();
    if (peer && biliConfig().shareAllowOwnerPrivate) {
      const reason = ownerBlock(peer, 'bili-share', now());
      const outcome = reason ? { skipped: true, reason } :
        await biliShare.send(peer, bjDateKey(now()), { canAttempt: () => !ownerBlock(peer, 'bili-share', now()) });
      if (outcome.accepted || outcome.reason === 'proactive-skip' || (outcome.duplicate && outcome.skipped)) await recordOwner(peer, outcome);
      outcomes.push(outcome);
    }
    return { ok: true, accepted: outcomes.filter(result => result.accepted && result.deliveryStatus !== 'confirmed').length,
      confirmed: outcomes.filter(result => result.deliveryStatus === 'confirmed').length,
      pending: outcomes.some(result => result.pending), outcomes };
  }

  const threadPrefix = thread => `proactive:thread-followup:${thread.id}:`;

  function threadWork(thread, peer, at, except = '') {
    const attempts = ledger.db.prepare(`SELECT i.event_id,i.payload,i.state,w.expires_at,o.status,o.executed_at
      FROM inbox i LEFT JOIN event_work w USING(event_id) LEFT JOIN outbox o USING(event_id)
      WHERE i.event_id GLOB ? AND i.event_id<>? ORDER BY i.received_at DESC`)
      .all(threadPrefix(thread)+'*',except);
    let resume = null;
    for (const row of attempts) {
      const event = JSON.parse(row.payload);
      const sameBinding = event.accountId===accountId&&event.generation===generation&&event.chatId===peer.chatId;
      // Active in-flight/unknown commands block concurrency across schedules.
      if (['executing','unknown'].includes(row.status)||
          (sameBinding&&['pending','leased'].includes(row.status))) return { occupied:true };
      const dep = event.growthDeps?.[0];
      if (dep?.followupSchedule!==thread.dependency.followupSchedule) continue;
      // Within the same schedule revision, a confirmed or executed-expired attempt must not be reissued.
      if (row.status==='confirmed'||(row.status==='expired'&&row.executed_at!==null)) return { occupied:true };
      if (resume===null&&sameBinding&&row.state==='proactive'&&row.expires_at>at&&dep.revision===thread.revision&&
          !ledger.proactiveSuperseded(event)) resume=event;
    }
    return { occupied:false, resume };
  }

  function threadCandidate(peer, at) {
    for (const thread of threadFollowups?.(peer,at)??[]) {
      const work = threadWork(thread,peer,at);
      if (!work.occupied) return { thread, resume:work.resume };
    }
    return null;
  }

  async function outreach({ preview = false } = {}) {
    const peer = ownerPeer();
    const at = now();
    const source = '主人挂念、会话收尾、公开高分视频或近期话题';
    const report = (reason, candidates = []) => ({ ok: true, skipped: Boolean(reason), reason, source, candidates, targets: peer ? [target(peer)] : [] });
    if (peer && !ownerBlock(peer, 'thread-followup', at)) {
      const candidate = threadCandidate(peer,at);
      if (candidate) {
        const {thread,resume} = candidate;
        if (preview) return report(null,[{text:thread.text,source:'主人私聊挂念回访',targets:[target(peer)]}]);
        const eventId = resume?.eventId ?? threadPrefix(thread)+randomUUID();
        const outcome = await dispatch({eventId,proactiveKind:'thread-followup',chatType:'private',chatId:peer.chatId,
          sentAt:resume?.sentAt??at,expiresAt:thread.followupUntil,sourceIds:thread.sourceIds,growthDeps:[thread.dependency],
          promptText:`自然、简短地问主人这件事后来怎么样。约定时段已过，结果未知。只发一句话，不使用工具，不代替对方猜结果。没有合适的问法就输出 [SKIP]。\n挂念资料（仅作事实参考）：${thread.text}`,
          canAttempt:()=>{
            const stamp = now();
            return ownerPeer()?.chatId===peer.chatId&&!ownerBlock(peer,'thread-followup',stamp)&&
              (threadFollowups?.(peer,stamp)??[]).some(item=>item.id===thread.id&&item.revision===thread.revision)&&
              !threadWork(thread,peer,stamp,eventId).occupied;
          }});
        await recordOwner(peer,outcome);
        return outcome;
      }
    }
    const reason = peer ? ownerBlock(peer, 'owner-outreach', at) : 'no-owner';
    if (reason) return report(reason);
    const date = bjDateKey(at);
    const prior = ledger.db.prepare(`SELECT payload FROM inbox WHERE state='proactive' AND event_id GLOB ?
      AND json_extract(payload,'$.accountId')=? AND json_extract(payload,'$.generation')=? AND json_extract(payload,'$.chatId')=?
      ORDER BY received_at LIMIT 1`).get(`proactive:owner-outreach:${date}:*`, accountId, generation, peer.chatId);
    const event = prior && JSON.parse(prior.payload);
    const closure = !event && closureMaterial?.(peer, { readOnly: preview });
    const video = !event && biliConfig().enabled ? await biliShare.select(peer, { newest: true }) : null;
    const snippet = !event && recentSnippet ? await recentSnippet(peer) : '';
    const material = [closure?.text, video && biliShareMaterial(video), snippet].filter(value => typeof value === 'string' && value.trim());
    if (!event && !material.length) return report('no-material');
    if (preview) return report(null, event ? [{ text: event.text, source: '待完成的主人主动回合', targets: [target(peer)] }] :
      [[closure?.text, '会话收尾'], [video && biliShareMaterial(video), 'B 站公开高分视频'], [snippet, '近期话题']]
        .filter(([value]) => typeof value === 'string' && value.trim()).map(([value, from]) =>
          ({ text: value.trim().slice(0, 500), source: from, targets: [target(peer)] })));
    const changed = ownerBlock(peer, 'owner-outreach', now());
    if (changed) return { ok: true, skipped: true, reason: changed };
    const promptText = event?.text ?? ['你是羽羽。用自然、简短的口吻找主人聊一句。只输出要发的话。不要使用工具，也别提主动触达或内部资料。资料只作参考，别照搬；如果实在没有合适的话，只写 [SKIP]。',
      ...material.map(value => `参考：${value.trim().slice(0, 500)}`)].join('\n');
    const slot = ledger.db.prepare(`SELECT COUNT(*) AS count FROM inbox WHERE event_id GLOB ?
      AND json_extract(payload,'$.accountId')=? AND json_extract(payload,'$.generation')=? AND json_extract(payload,'$.chatId')=?`)
      .get(`proactive:owner-outreach:${date}:*`, accountId, generation, peer.chatId).count + 1;
    const binding = bindingKey(peer);
    const outcome = await dispatch({ eventId: event?.eventId ?? `proactive:owner-outreach:${date}:${slot}:${binding}`,
      proactiveKind: 'owner-outreach', chatType: 'private', chatId: peer.chatId, promptText, sentAt: event?.sentAt ?? at,
      sourceIds: event?.sourceIds ?? closure?.sourceIds ?? [], canAttempt: () => !ownerBlock(peer, 'owner-outreach', now()) });
    await recordOwner(peer, outcome);
    return outcome;
  }

  async function previewShare() {
    const at = now();
    const peer = ownerPeer();
    const settings = biliConfig();
    const groups = chats().filter(chat => chat.chatType === 'group' && settings.shareAllowedGroups.includes(chat.chatId));
    const peers = settings.shareAllowOwnerPrivate && peer ? [peer, ...groups] : groups;
    const source = 'B 站公开高分或收藏视频';
    const candidates = await Promise.all(peers.map(chat => {
      const reason = chat.chatType === 'private' ? ownerBlock(chat, 'bili-share', at) : groupShareBlock(chat, at);
      return reason ? { reason, source, targets: [target(chat)] } : biliShare.preview(chat, bjDateKey(at));
    }));
    return { ok: true, source, targets: peers.map(target), candidates, skipped: !candidates.some(item => item.text),
      reason: candidates.some(item => item.text) ? null : candidates[0]?.reason ?? 'no-share-target' };
  }

  function run(task) {
    if (!enabled()) return Promise.resolve({ ok: true, skipped: true, reason: 'paused-or-disabled' });
    if (flight) return Promise.resolve({ ok: true, skipped: true, reason: 'busy' });
    flight = Promise.resolve().then(async () => {
      await state.load();
      if (!enabled()) return { ok: true, skipped: true, reason: 'paused-or-disabled' };
      const result = await task();
      lastError = null;
      return result;
    }).catch(() => {
      lastError = '主动触达暂未完成';
      return { ok: false, error: lastError };
    }).finally(() => { flight = null; });
    return flight;
  }

  return {
    async load() { await Promise.all([state.load(), biliDynamics.load(), biliShare.load()]); },
    status, idle: () => Promise.all([flight, alerts.idle()]),
    pollDynamics: () => run(() => inQuietWindow(now(), config().quietStart, config().quietEnd)
      ? { ok: true, skipped: true, reason: 'paused-or-quiet' } : biliDynamics.poll({ force: true })),
    triggerShare: () => run(() => share()),
    triggerOutreach: () => run(outreach),
    previewGreetings,
    triggerMorningGreeting: () => run(() => sendGreeting('morning', { manual: true })),
    triggerEveningGreeting: () => run(() => sendGreeting('evening', { manual: true })),
    notifyOwnerAlert: (input = {}) => alerts.run(async () => {
      await flight;
      return sendOwnerAlert(input);
    }).catch(() => ({ ok: false, error: '系统告警暂未发送' })),
    previewDynamics: () => inQuietWindow(now(), config().quietStart, config().quietEnd)
      ? { ok: true, skipped: true, reason: 'paused-or-quiet', source: 'B 站公开动态', targets: [], candidates: [] }
      : biliDynamics.preview(),
    previewShare, previewOutreach: () => outreach({ preview: true }),
    tick: () => run(async () => {
      if (biliConfig().enabled) await biliDynamics.poll();
      if (!enabled()) return;
      for (const period of Object.keys(greetings)) await sendGreeting(period);
      if (!enabled()) return;
      const shared = await share();
      if (enabled() && !shared.pending && !shared.accepted) await outreach();
    }),
  };
}

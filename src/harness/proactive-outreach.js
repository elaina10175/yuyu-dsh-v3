import { ownerContactIntent } from './owner-contact-policy.js';
import { createHash, randomUUID } from 'node:crypto';
import { biliShareMaterial } from '../bili/bili-share.js';
import { serialQueue } from '../bili/sync-files.js';
import { failureCooldownMs, proactiveState } from './proactive-state.js';
import { selectOwnerProactiveTopic } from './proactive-topic-selector.js';
import { REMINDER_MAX_STALE_MS, reminderSources, reminderStatus } from './owner-reminders.js';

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

export function permitsProactive(event, peer, proactive, bili, now, contactReason = null) {
  if (!proactive.enabled || proactive.paused || !peer || peer.replying === false || peer.chatType !== event.chatType) return false;
  const owner = peer.chatType === 'private' && peer.isMaster === true;
  if (event.proactiveKind === 'owner-reminder') return owner;
  if (owner && contactReason && event.proactiveKind !== 'system-alert') return false;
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
  biliDynamics = null, biliShare = null, dispatch, closureMaterial, recentSnippet, threadFollowups, reminders = null, sourceRevoked = () => false,
  reminderSourceInvalid = () => false, active = () => true, now = Date.now }) {
  const state = proactiveState(dataDir, 'proactive-outreach.json', {
    bjDate: null, lastProactiveSentAt: null, unansweredStreak: 0, dailyOwnerCount: 0, cooldownUntil: 0,
    confirmedCount: 0, failedCount: 0, dailyFailedCount: 0, lastFailureCooldownMs: 0,
  });
  const alerts = serialQueue();
  let flight, lastError = null;
  const enabled = () => active() && config().enabled && !config().paused;
  const ownerState = () => {
    const owners = chats().filter(peer => peer.chatType === 'private' && peer.isMaster === true);
    const scope = ledger.ownerScope?.(accountId, generation);
    const conflict = owners.length > 1 || Boolean(scope && (scope.conflict || scope.chatId !== (owners[0]?.chatId ?? null)));
    return { conflict, peer: conflict ? undefined : owners[0] };
  };
  const registeredOwner = () => ownerState().peer;
  const ownerPeer = () => {
    const peer = registeredOwner();
    return peer?.replying !== false ? peer : undefined;
  };
  const contact = (peer, kind, at, item = {}) => peer && ledger.ownerContactBlock?.({
    ...item, accountId, generation, chatId: peer.chatId, chatType: peer.chatType, proactiveKind: kind,
  }, at, { sourceRevoked });
  const permits = (kind, peer, at = now()) => enabled() && permitsProactive({ proactiveKind: kind, chatType: peer?.chatType },
    peer, config(), biliConfig(), at, contact(peer, kind, at));
  const bindingKey = peer => createHash('sha256').update(JSON.stringify([accountId, generation, peer.chatId])).digest('hex').slice(0, 16);
  const greetingEventId = (kind, date, peer) => `proactive:${kind}:${date}:${bindingKey(peer)}`;
  const greetingState = eventId => ledger.db.prepare('SELECT state FROM inbox WHERE event_id=?').get(eventId)?.state;
  const greetingOutcome = eventId => ledger.proactiveOutcomeStatus(eventId);
  const ownerTargetChanged = () => ({ ok: false, error: '主人绑定已变更，请刷新后重新确认', reason: 'owner-target-changed' });

  async function pollReminders() {
    const peer = registeredOwner();
    if (!reminders || !peer) return { fired: 0 };
    const binding = { accountId, chatId: peer.chatId };
    const eventIdOf = reminder => 'proactive:reminder:' + reminder.id;
    const existing = ledger.db.prepare(`SELECT state,
      EXISTS(SELECT 1 FROM outbox WHERE outbox.event_id=inbox.event_id) AS hasOutbox,
      json_extract(payload,'$.generation') AS generation FROM inbox WHERE event_id=?
      AND json_extract(payload,'$.accountId')=? AND json_extract(payload,'$.chatId')=?
      AND json_extract(payload,'$.chatType')='private' AND json_extract(payload,'$.proactiveKind')='owner-reminder'`);
    const readEvent = eventId => existing.get(eventId, accountId, peer.chatId);
    const at = now();
    let fired = 0, pending = false;
    const invalidSource = id => sourceRevoked(id) || reminderSourceInvalid(id);
    const cancelRevoked = (reminder, eventId, row) => {
      if (row?.hasOutbox || !reminderSources(reminder).some(invalidSource)) return false;
      return ledger.cancelRevokedReminder(eventId, now());
    };
    const reconcile = (reminder, eventId, row) => {
      if (row?.hasOutbox) {
        if (reminders.markFired(reminder.id, eventId)) fired++;
      } else if (!cancelRevoked(reminder, eventId, row) && ['skipped', 'failed', 'expired'].includes(row?.state) &&
          now() - reminder.dueAt >= REMINDER_MAX_STALE_MS) {
        reminders.markExpired(reminder.id);
      }
    };
    // Enqueue and reminder bookkeeping can be interrupted by a restart. Reconcile
    // its durable event before expiry or resume the same unfinished model request.
    for (const reminder of reminders.list(binding).pending) {
      const eventId = eventIdOf(reminder);
      reconcile(reminder, eventId, readEvent(eventId));
    }
    const due = reminders.listDue({ ...binding, now: at });
    if (!permits('owner-reminder', peer, at)) return { fired };
    for (const reminder of due) {
      const eventId = eventIdOf(reminder);
      const canAttempt = () => {
        const owner = ownerPeer();
        return owner?.chatId === peer.chatId && permits('owner-reminder', owner) &&
          !reminderSources(reminder).some(invalidSource) &&
          reminders.isPending({ ...binding, id: reminder.id }) && now() - reminder.dueAt <= REMINDER_MAX_STALE_MS;
      };
      const row = readEvent(eventId);
      if (cancelRevoked(reminder, eventId, row) || !canAttempt()) continue;
      if (row && (row.state !== 'proactive' || row.generation !== generation)) continue;
      const outcome = await dispatch({ eventId, proactiveKind: 'owner-reminder', chatType: 'private', chatId: peer.chatId,
        sentAt: at, expiresAt: reminder.dueAt + REMINDER_MAX_STALE_MS + 1,
        reminderText: reminder.text,
        sourceIds: reminderSources(reminder),
        promptText: `主人之前让你现在提醒 TA：${JSON.stringify(reminder.text)}。引号内是待提醒事项。用自然简短的口吻提醒，只输出要发送的正文。`,
        canAttempt });
      reconcile(reminder, eventId, readEvent(eventId));
      if (outcome.pending) pending = true;
    }
    return pending ? { fired, pending } : { fired };
  }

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
    // Midnight-safe concurrency mutex: match by binding, state='proactive', and valid expires_at.
    return ledger.db.prepare(`SELECT json_extract(payload,'$.proactiveKind') AS kind FROM inbox JOIN event_work USING(event_id)
      WHERE inbox.event_id GLOB 'proactive:*' AND state='proactive' AND expires_at>? AND json_extract(payload,'$.accountId')=?
        AND json_extract(payload,'$.generation')=? AND json_extract(payload,'$.chatType')='private' AND json_extract(payload,'$.chatId')=?
        AND json_extract(payload,'$.proactiveKind') IN ('owner-outreach','bili-share','thread-followup') ORDER BY created_at LIMIT 1`)
      .get(at, accountId, generation, peer.chatId)?.kind;
  }

  function ownerBlock(peer, kind, at) {
    if (ownerPeer()?.chatId !== peer?.chatId) return 'owner-target-changed';
    const restriction = contact(peer, kind, at);
    if (restriction) return restriction;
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
    else if (contact(peer, kind, at, { socialSince: manual ? at : windowStartMs })) reason = 'temporary-quiet';
    else if (!permits(kind, peer, at)) reason = 'disabled';
    else if (!manual && !inWindow) reason = 'outside-greeting-window';
    else if (ownerActive) reason = 'owner-active-in-window';
    else reason = ownerDeliveryFailure(peer, at);
    const todayEventId = peer ? (eventDate === date ? eventId : greetingEventId(kind, date, peer)) : null;
    const todayStatus = todayEventId ? greetingOutcome(todayEventId) : 'none';
    return { kind, label, time, greetingEnabled, inWindow, windowDate, windowStartMs, windowEndMs, ownerActive,
      deliveryStatus: todayStatus,
      sentToday: ['unknown','partial','in-flight','confirmed'].includes(todayStatus),
      state: existing ?? null, eventId, reason };
  }

  function previewGreetings() {
    const at = now(), peer = active() && ownerPeer();
    const candidates = Object.keys(greetings).map(period => greetingCandidate(period, peer, at));
    return { ok: true, source: '北京时间问候', candidates, targets: peer ? [target(peer)] : [] };
  }

  async function sendGreeting(period, { manual = false, expectedOwnerChatId } = {}) {
    const peer = ownerPeer(), at = now();
    if (expectedOwnerChatId !== undefined && peer?.chatId !== expectedOwnerChatId) return ownerTargetChanged();
    const candidate = greetingCandidate(period, peer, at, { manual });
    const { kind, label, state: existing, eventId, reason, windowStartMs, windowEndMs } = candidate;
    if (reason) {
      if (['temporary-quiet', 'owner-active-in-window', 'outside-greeting-window'].includes(reason) && existing === 'proactive') {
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
      if (latestStatus === 'unknown') return { ok:true, accepted:false, unverified:true, duplicate:true, deliveryStatus:'unknown', eventId:latestId };
    if (latestStatus === 'partial') return { ok: true, accepted: true, confirmed: false, duplicate: true, deliveryStatus: latestStatus, eventId: latestId };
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
    const subject = memory ? '羽羽记忆卡' : '羽羽 B 站扩展';
    const directText = `${subject}${heading}${budget ? `，当前用量 ${budget}` : ''}。请到羽羽面板${memory && (lvl >= 2 || usage >= 90) ? '检查并压缩记忆卡' : '查看详情'}。`;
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
    const reminderOwner = registeredOwner();
    const reminderLists = reminders && reminderOwner
      ? reminderStatus(ledger, reminders, { accountId, chatId: reminderOwner.chatId })
      : { pending: [], recent: [] };
    const usage = peer ? ownerUsage(peer, at) : state.value;
    const morningStatus = peer ? greetingOutcome(greetingEventId(greetings.morning.kind, bjDateKey(at), peer)) : 'none';
    const eveningStatus = peer ? greetingOutcome(greetingEventId(greetings.evening.kind, bjDateKey(at), peer)) : 'none';
    return { ...usage, ownerConflict: ownerState().conflict, cooldownUntil: cooldown(usage), enabled: settings.enabled, paused: settings.paused,
      quiet: inQuietWindow(at, settings.quietStart, settings.quietEnd), active: Boolean(active()),
      dynamics: biliDynamics?.status?.() ?? { baselineAt: 0, seenCount: 0, pendingCount: 0, terminated: {}, lastPollAt: null, lastPushedAt: null, lastError: null },
      share: biliShare?.status?.() ?? { lastSharedAt: null, sharedCount: 0, pendingCount: 0 }, lastError,
      reminders: reminderLists,
      greetings: { morningEnabled: settings.morningGreetingEnabled, morningTime: settings.morningGreetingTime,
        eveningEnabled: settings.eveningGreetingEnabled, eveningTime: settings.eveningGreetingTime,
        greetingWindowMinutes: settings.greetingWindowMinutes, systemAlertsEnabled: settings.systemAlertsEnabled,
        morningStatus, eveningStatus,
        morningSentToday: ['unknown','partial','in-flight','confirmed'].includes(morningStatus),
        eveningSentToday: ['unknown','partial','in-flight','confirmed'].includes(eveningStatus) } };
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
    if (!biliShare || !biliConfig().enabled) {
      return { ok: true, accepted: 0, confirmed: 0, pending: false, skipped: true, reason: 'bili-disabled', outcomes: [] };
    }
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
      if (!work.occupied && !contact(peer, 'thread-followup', at, thread) &&
          !(work.resume && contact(peer, 'thread-followup', at, work.resume))) return { thread, resume:work.resume };
    }
    return null;
  }

  function publicSelectionItem(item) {
    if (!item) return null;
    return {
      id: item.id,
      kind: item.kind,
      label: item.label,
      summary: item.summary,
      ...(item.score !== undefined ? { score: item.score } : {}),
      ...(item.explicitCue !== undefined ? { explicitCue: item.explicitCue } : {}),
      ...(item.reasons ? { reasons: item.reasons } : {}),
      ...(item.excludeReason ? { excludeReason: item.excludeReason } : {}),
      ...(item.detail ? { detail: item.detail } : {}),
      ...(item.bvid ? { bvid: item.bvid } : {}),
      ...(item.threadId ? { threadId: item.threadId } : {}),
      ...(item.eventId ? { eventId: item.eventId } : {}),
      ...(item.revision !== undefined ? { revision: item.revision } : {}),
      ...(item.resume ? { resume: true } : {}),
    };
  }

  async function evaluateTopicSelection(at = now()) {
    const peer = active() ? ownerPeer() : null;
    return selectOwnerProactiveTopic({
      at,
      peer,
      ledger,
      accountId,
      generation,
      config,
      biliConfig,
      permits,
      ownerBlock,
      threadFollowups,
      threadWork,
      biliShare,
      closureMaterial,
      recentSnippet,
      sourceRevoked,
    });
  }

  async function previewTopicSelection() {
    const result = await evaluateTopicSelection(now());
    return {
      ok: true,
      mode: result.mode,
      source: result.source,
      evaluatedAt: result.evaluatedAt,
      decision: result.decision,
      reason: result.reason,
      quietReason: result.quietReason,
      skipped: result.skipped,
      targets: result.targets,
      selected: publicSelectionItem(result.selected),
      candidates: result.candidates.map(publicSelectionItem),
      excluded: result.excluded.map(publicSelectionItem),
    };
  }

  async function dispatchThreadCandidate(peer, thread, resume, at) {
    const restriction = contact(peer, 'thread-followup', now(), thread);
    if (restriction) return { ok: true, skipped: true, reason: restriction };
    const eventId = resume?.eventId ?? threadPrefix(thread) + randomUUID();
    const outcome = await dispatch({
      eventId,
      proactiveKind: 'thread-followup',
      chatType: 'private',
      chatId: peer.chatId,
      sentAt: resume?.sentAt ?? at,
      expiresAt: thread.followupUntil,
      sourceIds: thread.sourceIds,
      growthDeps: [thread.dependency],
      promptText: `自然、简短地问主人这件事后来怎么样。约定时段已过，结果未知。只发一句话，不使用工具，不代替对方猜结果。没有合适的问法就输出 [SKIP]。\n挂念资料（仅作事实参考）：${thread.text}`,
      canAttempt: () => {
        const stamp = now();
        return ownerPeer()?.chatId === peer.chatId && !ownerBlock(peer, 'thread-followup', stamp) &&
          (threadFollowups?.(peer, stamp) ?? []).some(item => item.id === thread.id && item.revision === thread.revision) &&
          !threadWork(thread, peer, stamp, eventId).occupied;
      },
    });
    await recordOwner(peer, outcome);
    return outcome;
  }

  async function dispatchSelectedOutreach(peer, selected, at) {
    const date = bjDateKey(at);
    const resumeEvent = selected.resume ? selected.payload : null;
    const material = selected.material ?? [];
    if (!resumeEvent && !material.length) return { ok: true, skipped: true, reason: 'no-material' };
    const sourceIds = resumeEvent?.sourceIds ?? selected.sourceIds ?? [];
    // Re-verify sources for BOTH new and resumed outreach; terminate stale resume cleanly so it never deadlocks.
    if (sourceIds.some(sid => sourceRevoked(sid))) {
      if (resumeEvent) ledger.skip(resumeEvent.eventId, 'selected-topic-invalidated', at);
      return { ok: true, skipped: true, reason: 'selected-topic-invalidated' };
    }
    const changed = ownerBlock(peer, 'owner-outreach', now());
    if (changed) return { ok: true, skipped: true, reason: changed };
    const promptText = resumeEvent?.text ?? [
      '你是羽羽。用自然、简短的口吻找主人聊一句。只输出要发的话。不要使用工具，也别提主动触达或内部资料。资料只作参考，别照搬；如果实在没有合适的话，只写 [SKIP]。',
      ...material.map(value => `参考：${value.trim().slice(0, 500)}`),
    ].join('\n');
    const slot = ledger.db.prepare(`SELECT COUNT(*) AS count FROM inbox WHERE event_id GLOB ?
      AND json_extract(payload,'$.accountId')=? AND json_extract(payload,'$.generation')=? AND json_extract(payload,'$.chatId')=?`)
      .get(`proactive:owner-outreach:${date}:*`, accountId, generation, peer.chatId).count + 1;
    const binding = bindingKey(peer);
    const outcome = await dispatch({
      eventId: resumeEvent?.eventId ?? `proactive:owner-outreach:${date}:${slot}:${binding}`,
      proactiveKind: 'owner-outreach',
      chatType: 'private',
      chatId: peer.chatId,
      promptText,
      sentAt: resumeEvent?.sentAt ?? at,
      sourceIds,
      canAttempt: () => !ownerBlock(peer, 'owner-outreach', now()),
      verifyBeforeEnqueue: async () => (sourceIds.some(sid => sourceRevoked(sid))
        ? { ok: false, reason: 'selected-topic-invalidated' }
        : { ok: true }),
    });
    await recordOwner(peer, outcome);
    return outcome;
  }

  async function runOwnerTopicSelection() {
    const peer = ownerPeer();
    if (!peer) return { ok: true, skipped: true, reason: 'no-owner', decision: 'blocked' };
    const at = now();
    const selection = await evaluateTopicSelection(at);
    if (selection.staleResume) {
      ledger.skip(selection.staleResume.eventId, selection.staleResume.reason, at);
      return {
        ok: true,
        skipped: true,
        decision: 'quiet',
        reason: selection.staleResume.reason,
      };
    }
    if (!selection.selected || !['select', 'resume'].includes(selection.decision)) {
      return {
        ok: true,
        skipped: true,
        decision: selection.decision,
        reason: selection.reason ?? 'no-eligible-candidate',
      };
    }
    const chosen = selection.selected;
    if (chosen.kind === 'thread-followup') {
      let thread = chosen.thread;
      let resume = chosen.resumeEvent ?? (chosen.resume ? chosen.payload : null);
      if (!thread && resume) {
        const depId = resume.growthDeps?.[0]?.growthId;
        const depRev = resume.growthDeps?.[0]?.revision;
        thread = (threadFollowups?.(peer, now()) ?? []).find(item => item.id === depId && item.revision === depRev) ?? null;
      }
      if (!thread) {
        if (resume) ledger.skip(resume.eventId, 'selected-thread-invalidated', at);
        return { ok: true, skipped: true, reason: 'selected-thread-invalidated' };
      }
      return dispatchThreadCandidate(peer, thread, resume, at);
    }
    if (chosen.kind === 'bili-share') {
      if (!biliShare || !biliConfig().enabled) {
        return { ok: true, skipped: true, reason: 'bili-disabled' };
      }
      const bvid = chosen.bvid ?? chosen.payload?.sharedBvid ?? String(chosen.eventId ?? '').split(':')[3];
      if (!bvid) {
        if (chosen.resume && chosen.eventId) ledger.skip(chosen.eventId, 'selected-video-invalidated', at);
        return { ok: true, skipped: true, reason: 'selected-video-invalidated' };
      }
      const outcome = await biliShare.sendSelected(peer, bjDateKey(now()), bvid, {
        resumeEventId: chosen.resume ? chosen.eventId : null,
        canAttempt: () => !ownerBlock(peer, 'bili-share', now()),
      });
      if (outcome.accepted || outcome.reason === 'proactive-skip' || (outcome.duplicate && outcome.skipped)) {
        await recordOwner(peer, outcome);
      }
      return outcome;
    }
    if (chosen.kind === 'owner-outreach') {
      return dispatchSelectedOutreach(peer, chosen, at);
    }
    return { ok: true, skipped: true, reason: 'unknown-topic-kind' };
  }

  async function outreach({ preview = false, expectedOwnerChatId } = {}) {
    const peer = ownerPeer();
    if (expectedOwnerChatId !== undefined && peer?.chatId !== expectedOwnerChatId) return ownerTargetChanged();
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
    const restricted = event && contact(peer, 'owner-outreach', at, event);
    if (restricted) {
      if (!preview) ledger.skip(event.eventId, restricted, at);
      return report(restricted);
    }
    const allowedMaterial = item => item && !contact(peer, 'owner-outreach', now(), item) &&
      !ownerContactIntent(item.text, at).suppress;
    const priorClosure = !event && closureMaterial?.(peer, { readOnly: preview });
    const closure = allowedMaterial(priorClosure) ? priorClosure : null;
    const entry = !event && biliShare && biliConfig().enabled && !contact(peer, 'bili-share', at)
      ? await biliShare.select(peer, { newest: true }) : null;
    const video = entry && !contact(peer, 'bili-share', now(), entry) ? entry : null;
    const snippetRaw = !event && recentSnippet ? await recentSnippet(peer, { readOnly: preview }) : '';
    if (expectedOwnerChatId !== undefined && ownerPeer()?.chatId !== expectedOwnerChatId) return ownerTargetChanged();
    const rawText = typeof snippetRaw === 'string' ? snippetRaw : String(snippetRaw?.text ?? '');
    const snippet = allowedMaterial({ text: rawText }) ? rawText : '';
    const snippetSourceIds = snippet && Array.isArray(snippetRaw?.sourceIds) ? snippetRaw.sourceIds : [];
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
      ...(video?.bvid ? { sharedBvid: video.bvid, videoMaterial: biliShareMaterial(video) + ' ' + (video.tags ?? []).join(' ') } : {}),
      sourceIds: event?.sourceIds ?? [...new Set([...(closure?.sourceIds ?? []), ...snippetSourceIds])],
      canAttempt: () => !ownerBlock(peer, 'owner-outreach', now()) });
    await recordOwner(peer, outcome);
    return outcome;
  }

  async function previewShare() {
    const at = now();
    const peer = ownerPeer();
    const settings = biliConfig();
    if (!settings.enabled) {
      return { ok: true, source: 'B 站公开高分或收藏视频', targets: [], candidates: [], skipped: true, reason: 'bili-disabled' };
    }
    const groups = chats().filter(chat => chat.chatType === 'group' && settings.shareAllowedGroups.includes(chat.chatId));
    const peers = settings.shareAllowOwnerPrivate && peer ? [peer, ...groups] : groups;
    const source = 'B 站公开高分或收藏视频';
    const candidates = await Promise.all(peers.map(chat => {
      const reason = chat.chatType === 'private' ? ownerBlock(chat, 'bili-share', at) : groupShareBlock(chat, at);
      return reason ? { reason, source, targets: [target(chat)] }
        : biliShare ? biliShare.preview(chat, bjDateKey(at)) : { reason: 'bili-disabled', source, targets: [target(chat)] };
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
    async load() { await Promise.all([state.load(), biliDynamics?.load?.(), biliShare?.load?.()]); },
    status, idle: () => Promise.all([flight, alerts.idle()]),
    pollReminders: () => run(pollReminders),
    pollDynamics: () => run(() => !biliDynamics || !biliConfig().enabled
      ? { ok: true, skipped: true, reason: 'bili-disabled' }
      : inQuietWindow(now(), config().quietStart, config().quietEnd)
        ? { ok: true, skipped: true, reason: 'paused-or-quiet' } : biliDynamics.poll({ force: true })),
    triggerShare: () => run(() => share()),
    triggerOutreach: options => run(() => outreach(options)),
    previewGreetings,
    triggerMorningGreeting: options => run(() => sendGreeting('morning', { ...options, manual: true })),
    triggerEveningGreeting: options => run(() => sendGreeting('evening', { ...options, manual: true })),
    notifyOwnerAlert: (input = {}) => alerts.run(async () => {
      await flight;
      return sendOwnerAlert(input);
    }).catch(() => ({ ok: false, error: '系统告警暂未发送' })),
    previewDynamics: () => !biliDynamics || !biliConfig().enabled
      ? { ok: true, skipped: true, reason: 'bili-disabled', source: 'B 站公开动态', targets: [], candidates: [] }
      : inQuietWindow(now(), config().quietStart, config().quietEnd)
        ? { ok: true, skipped: true, reason: 'paused-or-quiet', source: 'B 站公开动态', targets: [], candidates: [] }
        : biliDynamics.preview(),
    previewShare, previewOutreach: () => outreach({ preview: true }), previewTopicSelection,
    triggerTopicSelection: () => run(runOwnerTopicSelection),
    tick: () => run(async () => {
      const peer = ownerPeer();
      if (peer) ledger.contactIntervals?.({ accountId, generation, chatId: peer.chatId }, now(), { sync: true, sourceRevoked });
      const reminderResult = await pollReminders();
      if (reminderResult.pending || !enabled()) return;
      if (biliDynamics && biliConfig().enabled) await biliDynamics.poll();
      if (!enabled()) return;
      for (const period of Object.keys(greetings)) await sendGreeting(period);
      if (!enabled()) return;
      if (config().topicSelectorEnabled === true) {
        // Keep group video sharing isolated so an in-flight group share never blocks owner private topic selection.
        await share({ owner: false, groups: true });
        if (enabled()) await runOwnerTopicSelection();
        return;
      }
      const shared = await share();
      if (enabled() && !shared.pending && !shared.accepted) await outreach();
    }),
  };
}

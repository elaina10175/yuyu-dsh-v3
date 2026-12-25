import { BVID_PATTERN, dynamicNote } from './bili-api.js';
import { isSafeBiliContent } from './bili-feed.js';
import { proactiveState } from '../harness/proactive-state.js';

function formatDynamic(note) {
  if (!note || !isSafeBiliContent(note.title, note.text, note.reason, note.url, note.tags)) return '';
  const body = [...new Set([note.title, note.text].filter(value => typeof value === 'string')
    .map(value => value.replace(/https?:\/\/\S+/giu, '').replace(/[\p{Cc}\p{Cf}]/gu, ' ').replace(/\s+/gu, ' ').trim()).filter(Boolean))];
  const excerpt = Array.from(body.join(' · ')).slice(0, 280).join('');
  if (!excerpt) return '';
  return `B 站新动态\n${excerpt}`;
}

const targetKey = peer => JSON.stringify([peer.chatType, peer.chatId]);
const previewTarget = peer => ({ name: peer.displayName ?? peer.name ?? peer.chatId, chatType: peer.chatType });
const millis = (published, at) => published && published < 1e12 && at >= 1e12 ? published * 1000 : published;
const publicRow = (item, at) => {
  const id = String(item?.id ?? item?.id_str ?? '');
  const note = dynamicNote(item);
  const published = Number(note?.at) || 0;
  return { id, note, at: millis(published, at), text: formatDynamic(note) };
};

export function createBiliDynamics({ dataDir, biliApi, config, enabled, targets, dispatch, ledger, accountId, generation, canTarget = () => true,
  maxBackfillMs = 48 * 3600_000, now = Date.now }) {
  const state = proactiveState(dataDir, 'proactive-bili-dynamics.json', {
    baselineAt: 0, seenIds: [], pending: [], terminated: {}, lastPollAt: null, lastPushedAt: null, lastError: null,
  });
  let flight;
  const status = () => {
    const { baselineAt, seenIds, pending, lastPollAt, lastPushedAt, lastError } = state.value;
    return { baselineAt, seenCount: seenIds.length, pendingCount: pending.length,
      terminated: { ...state.value.terminated }, lastPollAt, lastPushedAt, lastError };
  };

  async function run(force, { preview = false } = {}) {
    const source = 'B 站公开动态与待发项复核';
    const candidates = [];
    const blocked = (peer, note, socialSince) => peer.chatType === 'private' && accountId && generation &&
      ledger?.ownerContactBlock?.({ ...note, accountId, generation, chatType: peer.chatType, chatId: peer.chatId,
        proactiveKind: 'bili-dynamic', socialSince }, now());
    const targetEnabled = peer => peer.replying !== false && canTarget(peer) && !blocked(peer);
    const report = reason => ({ ok: true, skipped: Boolean(reason), reason, source, targets: targets().filter(targetEnabled).map(previewTarget), candidates });
    if (!enabled() || !config().dynamicsEnabled) return preview ? report('disabled') : { ok: true, skipped: true, reason: 'disabled' };
    const current = await state.load();
    const at = now();
    if (!force && current.lastPollAt !== null && at - current.lastPollAt < config().dynamicsPollIntervalSec * 1000) {
      return { ok: true, skipped: true, reason: 'poll-interval' };
    }
    const result = await biliApi.fetchMyDynamics();
    if (!enabled() || !config().dynamicsEnabled) return preview ? report('disabled') : { ok: true, skipped: true, reason: 'disabled' };
    const next = { ...current, terminated: { ...current.terminated }, lastPollAt: at, lastError: null };
    if (!result.ok) {
      if (preview) return report(result.skipped ? 'no-account' : 'dynamics-unavailable');
      const expired = current.pending.filter(item => at - (millis(item.at, at) || current.lastPollAt || at) > maxBackfillMs);
      if (expired.length) {
        const ids = new Set(expired.map(item => item.id));
        next.pending = current.pending.filter(item => !ids.has(item.id));
        next.seenIds = [...new Set([...current.seenIds, ...ids])];
        next.terminated.expired = (next.terminated.expired ?? 0) + ids.size;
      }
      next.lastError = result.skipped ? null : 'B 站动态暂不可用';
      await state.save(next);
      return { ok: result.skipped === true, skipped: result.skipped === true, ...status() };
    }
    const rows = result.items.map(item => publicRow(item, at)).filter(row => /^\d{1,24}$/u.test(row.id));
    if (!current.baselineAt) {
      if (preview) return report('baseline-needed');
      await state.save({ ...next, baselineAt: at || 1, seenIds: [...new Set(rows.map(row => row.id))] });
      return { ok: true, pushed: 0, skipped: true, reason: 'baseline-needed', ...status() };
    }
    const seen = new Set(current.seenIds);
    const publicRows = new Map(rows.filter(row => row.text).map(row => [row.id, row]));
    const visibleIds = new Set(rows.map(row => row.id));
    const waiting = new Map(current.pending.map(item => [item.id, { ...item, remaining: [...item.remaining],
      at: millis(item.at, at) || current.lastPollAt || at, deliveries: { ...item.deliveries } }]));
    const configuredTargets = targets();
    const scope = new Map(configuredTargets.map(peer => [targetKey(peer), peer]));
    for (const row of rows) {
      if (seen.has(row.id) || waiting.has(row.id)) continue;
      if (!publicRows.has(row.id) || !scope.size) { seen.add(row.id); continue; }
      waiting.set(row.id, { id: row.id, at: row.at || at, remaining: [...scope.keys()], deliveries: {} });
    }

    const terminate = (item, reason) => {
      waiting.delete(item.id);
      seen.add(item.id);
      if (reason) next.terminated[reason] = (next.terminated[reason] ?? 0) + 1;
    };
    const delivery = (item, target) => {
      const info = item.deliveries[target];
      return info && ledger?.proactiveOutcomeStatus(info.eventId);
    };
    // A persisted attempt is occupied until the ledger proves pre-action failure.
    const occupied = (item, target) => Boolean(item.deliveries[target]) && delivery(item, target) !== 'failed';
    let confirmed = 0;
    for (const item of waiting.values()) {
      item.remaining = item.remaining.filter(target => {
        if (!scope.has(target)) return false;
        const outcome = delivery(item, target);
        if (outcome === 'confirmed') confirmed++;
        if (outcome === 'failed' && item.deliveries[target].attempt >= 3) {
          next.terminated.failed = (next.terminated.failed ?? 0) + 1;
          return false;
        }
        return outcome !== 'confirmed' && outcome !== 'skipped';
      });
      if (!item.remaining.length) terminate(item);
    }
    const missing = [...waiting.values()].filter(item => !publicRows.has(item.id))
      .sort((a, b) => (a.lastDetailAt ?? 0) - (b.lastDetailAt ?? 0));
    let checked = 0;
    for (const item of missing) {
      if (at - item.at > maxBackfillMs) { terminate(item, 'expired'); continue; }
      if (visibleIds.has(item.id)) { terminate(item, 'retracted'); continue; }
      if (!biliApi.fetchDynamicDetail || checked >= 3 ||
          !item.remaining.some(target => targetEnabled(scope.get(target)) && !occupied(item, target))) continue;
      checked++;
      item.lastDetailAt = at;
      let detail;
      try { detail = await biliApi.fetchDynamicDetail(item.id); }
      catch { continue; }
      if (detail?.retracted) { terminate(item, 'retracted'); continue; }
      if (detail?.ok) {
        const row = publicRow({ ...detail.item, id: item.id }, at);
        if (row.text) publicRows.set(item.id, row);
        else terminate(item, 'retracted');
      }
    }
    const restricted = (item, target) => blocked(scope.get(target), publicRows.get(item.id)?.note, item.at);
    // Mutate only the local copy, including targets outside this poll's three-item batch.
    for (const item of waiting.values()) {
      item.remaining = item.remaining.filter(target => occupied(item, target) || !restricted(item, target));
      if (!item.remaining.length) terminate(item);
    }
    const sendable = (item, target) => scope.has(target) && targetEnabled(scope.get(target)) &&
      !restricted(item, target) && !occupied(item, target);
    const ordered = [...waiting.values()].filter(item => publicRows.has(item.id) && item.remaining.some(target => sendable(item, target)))
      .sort((a, b) => a.at - b.at || a.id.length - b.id.length || a.id.localeCompare(b.id));
    if (!preview && ordered.length) {
      // Keep discoveries durable even if dispatch commits and the process exits before saving the results.
      await state.save({ ...next, seenIds: [...seen], pending: [...waiting.values()] });
    }
    let pushed = 0;
    for (const item of ordered.slice(0, 3)) {
      let accepted = false;
      const { text, note } = publicRows.get(item.id);
      const bvid = typeof note.bvid === 'string' ? note.bvid : '';
      const url = bvid.match(BVID_PATTERN)?.[0] === bvid
        ? `https://www.bilibili.com/video/${bvid}` : `https://www.bilibili.com/opus/${item.id}`;
      const requiredUrl = config().includeLink ? url : '';
      const directText = requiredUrl ? `${text}\n${url}` : text;
      if (preview) {
        candidates.push({ text: directText, source, targets: item.remaining.filter(target => sendable(item, target))
          .map(target => previewTarget(scope.get(target))) });
        continue;
      }
      for (const target of item.remaining) {
        const peer = scope.get(target);
        if (!enabled() || !config().dynamicsEnabled || !sendable(item, target)) continue;
        const attempt = (item.deliveries[target]?.attempt ?? 0) + 1;
        const base = `proactive:bili-dynamic:${item.id}:${peer.chatId}`;
        const eventId = attempt === 1 ? base : `${base}:retry-${attempt}`;
        const outcome = await dispatch({ eventId, proactiveKind: 'bili-dynamic',
          chatType: peer.chatType, chatId: peer.chatId, directText, requiredUrl, socialSince: item.at,
          ...(bvid ? { sharedBvid: bvid, videoMaterial: text } : {}) });
        const deliveryStatus = outcome.deliveryStatus ?? ledger?.proactiveOutcomeStatus(eventId);
        if (['in-flight', 'unknown', 'partial'].includes(deliveryStatus) ||
            (ledger && (deliveryStatus === 'failed' || outcome.accepted))) {
          item.deliveries[target] = { eventId, attempt };
        }
        if (deliveryStatus === 'confirmed' || deliveryStatus === 'skipped' ||
            (!ledger && (outcome.accepted || outcome.duplicate)) || (outcome.skipped && !item.deliveries[target])) {
          item.remaining = item.remaining.filter(id => id !== target);
        }
        if (deliveryStatus === 'confirmed') confirmed++;
        accepted ||= Boolean(outcome.accepted && !outcome.duplicate);
      }
      if (accepted) { pushed++; next.lastPushedAt = now(); }
      if (!item.remaining.length) terminate(item);
    }
    const skipReason = !scope.size ? 'no-dynamic-target' : !configuredTargets.some(targetEnabled) ? 'no-active-dynamic-target' :
      [...waiting.values()].some(item => item.remaining.some(target => occupied(item, target))) ? 'delivery-in-flight' :
      waiting.size ? 'waiting-reverification' : 'no-new-dynamics';
    if (preview) return report(candidates.length ? null : skipReason);
    next.seenIds = [...seen];
    next.pending = [...waiting.values()].sort((a, b) => b.at - a.at);
    await state.save(next);
    return { ok: true, pushed, confirmed, ...(!pushed && !confirmed ? { skipped: true, reason: skipReason } : {}), ...status() };
  }

  return { load: state.load, status, idle: () => flight, preview: () => run(true, { preview: true }),
    poll({ force = false } = {}) {
      flight ??= run(force).finally(() => { flight = null; });
      return flight;
    },
  };
}

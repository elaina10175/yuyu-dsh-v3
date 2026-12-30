import { dayKey, timeMs } from './records.js';

export const GAMES = ['原神', '崩坏：星穹铁道', '鸣潮', '绝区零', '明日方舟', '蔚蓝档案'];
export const nextGameIndex = i => ((Math.trunc(Number(i) || 0) + 1) % GAMES.length + GAMES.length) % GAMES.length;
const DAY = 86_400_000;

// 顶层保留旧读者使用的当前账号视图；其他账号单独保存，迟到回执写回发起账号。
export function readAccountState(storage, file, mid) {
  const { accounts = {}, mid: active, ...state } = storage.readState(file, {}) ?? {};
  return !mid || !active || active === mid ? state : accounts[mid] ?? {};
}

function updateAccountState(storage, file, mid, activeMid, update) {
  const { accounts = {}, mid: oldMid, ...view } = storage.readState(file, {}) ?? {};
  const active = activeMid || oldMid || mid;
  const partitions = { ...accounts };
  if (oldMid || Object.keys(view).length) {
    const owner = oldMid || (active === mid ? mid : 'unattributed');
    partitions[owner] = view;
  }
  partitions[mid] = update(partitions[mid] ?? {});
  const next = partitions[active] ?? {};
  delete partitions[active];
  storage.writeState(file, { ...next, mid: active, accounts: partitions });
}

export function applyConfirmedDynamic(storage, action, receiptId, activeMid) {
  const p = action?.payload;
  if (action?.actionType !== 'dynamic' || action.status !== 'confirmed' || !p?.selfMid) return;
  const mid = String(p.selfMid);
  const at = p.pubTs > 0 ? Number(p.pubTs) * 1000 : action.createdAt;
  const iso = new Date(at).toISOString();
  const update = (file, fn) => updateAccountState(storage, file, mid, activeMid, fn);
  if (receiptId) {
    update('dyn-kinds.json', state => ({ ...state, [receiptId]: p.kind }));
    update('my-dynamics.json', state => ({
      ...state, at: Math.max(at, Number(state.at) || 0),
      ids: state.ids?.includes(receiptId) ? state.ids : [receiptId, ...(state.ids ?? [])].slice(0, 60),
    }));
  }
  if (p.kind === 'game') {
    update('game-rotation.json', state => {
      if (state.actionId === action.id || timeMs(state.lastAt) > at) return state;
      const i = GAMES.includes(p.game) ? GAMES.indexOf(p.game) : nextGameIndex(state.i);
      return { i, lastGame: GAMES[i], lastAt: iso, actionId: action.id };
    });
  }
  syncDailyDynamic(storage, action, receiptId, mid, activeMid);
}

// 对旧账本中缺 UID 的已确认意图，只补当天排程去重，不将旧动态 ID 归给新号。
export function syncDailyDynamic(storage, action, receiptId, mid, activeMid) {
  const p = action.payload;
  const at = p.pubTs > 0 ? Number(p.pubTs) * 1000 : action.createdAt;
  const iso = new Date(at).toISOString();
  const date = /^daily:(\d{4}-\d{2}-\d{2}):/u.exec(action.intentId)?.[1] ?? dayKey(action.createdAt);
  updateAccountState(storage, 'daily-dynamic.json', mid, activeMid, state => {
    const recentBvids = { ...state.recentBvids };
    for (const row of Object.values(state)) {
      if (row?.bvid && row.date > (recentBvids[row.bvid] || '')) recentBvids[row.bvid] = row.date;
    }
    if (p.bvid && date > (recentBvids[p.bvid] || '')) recentBvids[p.bvid] = date;
    const cutoff = dayKey(at - 29 * DAY);
    for (const [bv, day] of Object.entries(recentBvids)) if (day < cutoff) delete recentBvids[bv];
    const latest = state[p.kind];
    const row = { date, at: iso, atText: new Date(at + 8 * 3600_000).toISOString().slice(11, 19),
      kind: p.kind, bvid: p.bvid, game: p.game ?? null, score: p.score ?? null,
      chars: Array.from(p.text ?? '').length, card: Boolean(p.origDynId && !p.textFallback), dynId: receiptId || '' };
    return { ...state, [p.kind]: timeMs(latest?.at) > at ? latest : row, recentBvids };
  });
}

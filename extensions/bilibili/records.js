import { BVID_PATTERN, isPublicBiliRecord } from '../../src/bili/bili-api.js';

export const dayKey = ms => new Date(ms + 8 * 3600_000).toISOString().slice(0, 10);
export function timeMs(value) {
  if (typeof value === 'number' || (typeof value === 'string' && /^\d+$/u.test(value))) {
    const n = Number(value);
    return n < 1e12 ? n * 1000 : n;
  }
  return Date.parse(value);
}
const dayPattern = /^\d{4}-\d{2}-\d{2}$/u;

export function publicRecord(row) {
  return !row || typeof row !== 'object'
    || (isPublicBiliRecord(row) && Object.values(row).every(publicRecord));
}

// 旧数据既有日期桶、BV 映射，也有数组和外层包装。保留整行（尤其是可见性字段）。
export function videoRecords(raw) {
  const rows = [];
  function visit(value, date = '', key = '', inheritedPrivate = false) {
    if (value === false || value === null) return;
    if (Array.isArray(value)) {
      for (const row of value) visit(row, date, '', inheritedPrivate);
      return;
    }
    const obj = value && typeof value === 'object' ? value : {};
    const bv = key || obj.bvid || obj.bv || obj.video?.bvid || obj.video?.bv
      || (typeof value === 'string' ? value : '');
    if (bv && String(bv).match(BVID_PATTERN)?.[0] === bv) {
      const ms = timeMs(obj.at);
      rows.push({ ...obj, bvid: bv, date: obj.date || date || (Number.isFinite(ms) ? dayKey(ms) : ''),
        ...(key && typeof value === 'number' ? { score: value } : {}),
        ...(inheritedPrivate ? { private: true } : {}) });
      return;
    }
    const restricted = inheritedPrivate || !isPublicBiliRecord(obj);
    for (const [k, v] of Object.entries(obj)) {
      if (['scores', 'favorites', 'items', 'entries'].includes(k)) visit(v, date, '', restricted);
      else if (k === 'undated') visit(v, '', '', restricted);
      else if (dayPattern.test(k)) visit(v, k, '', restricted);
      else if (k.match(BVID_PATTERN)?.[0] === k) visit(v, date, k, restricted);
    }
  }
  visit(raw);
  return rows;
}

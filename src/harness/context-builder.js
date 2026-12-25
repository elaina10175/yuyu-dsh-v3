// 上下文段落装配与字符预算管理（纯逻辑，无状态、无 I/O）。

export function lineKey(line) {
  return String(line ?? '').replace(/\s+/gu, ' ').trim();
}

export function textSegment(text, min = 2) {
  const lines = String(text ?? '').split('\n').filter(line => line.trim());
  if (!lines.length) return null;
  if (/^【/u.test(lines[0]) && (lines.length > 1 || /^【[^】]+】$/u.test(lines[0].trim()))) {
    return { header: lines[0], lines: lines.slice(1), min };
  }
  return { header: '', lines, min };
}

export function budgetSegments(segments = [], { budgetChars = 1600, dedupeContext = true, sourceIds } = {}) {
  if (!Array.isArray(segments) || !segments.length) return '';
  const budget = budgetChars;
  const seen = new Set();
  const kept = [];
  let used = 0;

  for (const segment of segments) {
    if (!segment) continue;
    const header = String(segment.header ?? '');
    const min = Math.max(1, Number(segment.min) || 2);
    const lines = [];
    const blockKeys = new Set();
    for (const raw of segment.lines ?? []) {
      const line = String(raw ?? '').trim();
      if (!line) continue;
      const key = dedupeContext && !/^---\s.+\s---$/u.test(line) ? lineKey(line) : null;
      if (key) {
        if (seen.has(key) || blockKeys.has(key)) continue;
        blockKeys.add(key);
      }
      lines.push(line);
    }
    if (lines.length < min) continue;
    let adoptedLines = lines;
    let block = [header, ...adoptedLines].filter(Boolean).join('\n');
    let cost = block.length + (kept.length ? 2 : 0);
    if (used + cost > budget) {
      const avail = budget - used - (kept.length ? 2 : 0) - (header ? header.length + 1 : 0);
      if (avail <= 0) continue;
      const trimmed = [];
      let total = 0;
      for (let i = lines.length - 1; i >= 0; i--) {
        const add = lines[i].length + (trimmed.length ? 1 : 0);
        if (total + add > avail) break;
        trimmed.unshift(lines[i]);
        total += add;
      }
      if (trimmed.length < min) continue;
      adoptedLines = trimmed;
      block = [header, ...adoptedLines].filter(Boolean).join('\n');
      cost = block.length + (kept.length ? 2 : 0);
    }
    kept.push(block);
    used += cost;
    for (const line of adoptedLines) {
      const key = dedupeContext && !/^---\s.+\s---$/u.test(line) ? lineKey(line) : null;
      if (key) seen.add(key);
    }
    for (const id of segment.sourceIds ?? []) sourceIds?.add(id);
    segment.onAdopt?.(adoptedLines);
  }
  return kept.join('\n\n');
}

export function clipRecall(value, max) {
  const lines = String(value ?? '').split('\n');
  const kept = [];
  for (const line of lines) {
    if (kept.length && kept.join('\n').length + line.length + 1 > max) break;
    kept.push(line);
  }
  return kept.join('\n');
}

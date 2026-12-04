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
    const block = [header, ...lines].filter(Boolean).join('\n');
    const cost = block.length + (kept.length ? 2 : 0);
    if (used + cost > budget) continue;
    kept.push(block);
    used += cost;
    for (const key of blockKeys) seen.add(key);
    for (const id of segment.sourceIds ?? []) sourceIds?.add(id);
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

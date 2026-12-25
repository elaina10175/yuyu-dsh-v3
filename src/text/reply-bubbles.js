const targetLength = 42;
const minimumBubble = 16;
const mediumBubbleMinTotal = 34;
const minimumShortBubble = 6;
const length = text => Array.from(text).length;
const hasWord = text => /[\p{L}\p{N}]/u.test(text);
export const isShortReaction = text => /^[？?]$/u.test(String(text ?? '').trim());
const numberedItem = /(?:^|\s|[，,；;])\s*(?:[（(][\d一二三四五六七八九十]+[）)]|[\d一二三四五六七八九十]+[、）)]|\d+\.(?=\s))/u;
const closingMarks = new Map([['“', '”'], ['「', '」'], ['『', '』'], ['"', '"'], ['（', '）'], ['(', ')']]);

function protectedRanges(text) {
  // Keep fenced code, inline code, and URLs intact even if they contain punctuation or newlines.
  const protectedText = /```[\s\S]*?(?:```|$)|`[^`\n]+`|(?:https?:\/\/|www\.)[^\s<>"'。，！？；、]+/giu;
  const ranges = [...outboundProtectedRanges(text), ...Array.from(text.matchAll(protectedText), match => [match.index, match.index + match[0].length])];
  const openings = new Map();
  for (const { 0: mark, index } of text.matchAll(/\\["\\]|[“”「」『』"（）()]/gu)) {
    const close = closingMarks.get(mark);
    const starts = openings.get(mark);
    if (starts?.length && (!close || close === mark)) {
      const start = starts.pop();
      if (length(text.slice(start, index + 1)) <= 80) ranges.push([start, index + 1]);
    } else if (close) {
      if (!openings.has(close)) openings.set(close, []);
      openings.get(close).push(index);
    }
  }
  return ranges;
}

function insideRanges(start, end, ranges) {
  return ranges.some(([rStart, rEnd]) => start < rEnd && end > rStart);
}

function splitExplicitLines(text, ranges, maxBubbles) {
  const breaks = Array.from(text.matchAll(/\r?\n+/gu))
    .filter(match => !insideRanges(match.index, match.index + match[0].length, ranges));
  if (!breaks.length) return null;

  const rawLines = [];
  let from = 0;
  for (const br of breaks) {
    const part = text.slice(from, br.index).trim();
    if (part) rawLines.push(part);
    from = br.index + br[0].length;
  }
  const tail = text.slice(from).trim();
  if (tail) rawLines.push(tail);
  if (rawLines.length < 2) return null;

  // Merge punctuation-only fragments into an adjacent line so we never send a lone symbol bubble.
  const lines = [];
  let pendingPrefix = '';
  for (const line of rawLines) {
    if (!hasWord(line)) {
      if (lines.length) lines[lines.length - 1] += line;
      else pendingPrefix += line;
      continue;
    }
    lines.push(pendingPrefix + line);
    pendingPrefix = '';
  }
  if (pendingPrefix) {
    if (lines.length) lines[lines.length - 1] += pendingPrefix;
    else return null;
  }
  if (lines.length < 2) return lines.length === 1 ? { mergedSingle: lines[0] } : null;
  if (lines.length <= maxBubbles) return { bubbles: lines };

  if (length(text) <= targetLength) {
    return { bubbles: [...lines.slice(0, maxBubbles - 1), lines.slice(maxBubbles - 1).join('\n')] };
  }

  const packed = [];
  for (const line of lines) {
    const last = packed.at(-1);
    if (last && length(last) + 2 + length(line) <= targetLength) {
      packed[packed.length - 1] = `${last}\n\n${line}`;
    } else {
      packed.push(line);
    }
  }
  while (packed.length > maxBubbles) {
    const extra = packed.pop();
    packed[packed.length - 1] = `${packed[packed.length - 1]}\n\n${extra}`;
  }
  return { bubbles: packed };
}

function splitShortSentences(text, cuts, maxBubbles) {
  const segments = [];
  let from = 0;
  for (const cut of cuts) {
    const slice = text.slice(from, cut.at).trim();
    if (slice) segments.push({ start: from, end: cut.at });
    from = cut.at;
  }
  if (text.slice(from).trim()) segments.push({ start: from, end: text.length });
  if (segments.length < 2) return [text];

  const merged = [];
  for (const seg of segments) {
    const segLen = length(text.slice(seg.start, seg.end).trim());
    if (merged.length) {
      const prev = merged[merged.length - 1];
      const prevLen = length(text.slice(prev.start, prev.end).trim());
      if (segLen < minimumShortBubble || prevLen < minimumShortBubble) {
        prev.end = seg.end;
        continue;
      }
    }
    merged.push({ ...seg });
  }
  if (merged.length < 2) return [text];

  while (merged.length > maxBubbles) {
    const extra = merged.pop();
    merged[merged.length - 1].end = extra.end;
  }
  return merged.map(seg => text.slice(seg.start, seg.end).trim());
}

function splitAtPause(text, ranges) {
  if (length(text) <= 32 || !/\p{Script=Han}/u.test(text) || /[\r\n]/u.test(text)) return [text];
  let best = null;
  for (const match of text.matchAll(/[，,；;]/gu)) {
    const at = match.index;
    if (insideRanges(at, at + 1, ranges) || (/\d/u.test(text[at - 1] ?? '') && /\d/u.test(text[at + 1] ?? ''))) continue;
    const left = text.slice(0, at).trim();
    const right = text.slice(at + 1).trim();
    if (length(left) < 8 || length(right) < 8 || !hasWord(left) || !hasWord(right)) continue;
    const imbalance = Math.abs(length(left) - length(right));
    if (!best || imbalance < best.imbalance) best = { left, right, imbalance };
  }
  return best ? [best.left, best.right] : [text];
}

export function splitReplyBubbles(text, maxBubbles = 3) {
  if (!text || maxBubbles <= 1) return [text];
  let current = text;
  let ranges = protectedRanges(current);

  const explicit = splitExplicitLines(current, ranges, maxBubbles);
  if (explicit?.bubbles) return explicit.bubbles;
  if (explicit?.mergedSingle) {
    current = explicit.mergedSingle;
    ranges = protectedRanges(current);
  }
  if (numberedItem.test(current)) return [current];

  const totalLen = length(current);
  if (totalLen < mediumBubbleMinTotal) return splitAtPause(current, ranges);

  const cuts = Array.from(current.matchAll(/\n[ \t]*\n+|(?:[。！？]+|[.!?]+(?=\s|$))["'”’」』）)]*/gu), match => ({
    start: match.index,
    at: match.index + match[0].length,
    paragraph: match[0].startsWith('\n'),
  })).filter(cut => !insideRanges(cut.start, cut.at, ranges));

  if (totalLen <= targetLength) {
    const bubbles = splitShortSentences(current, cuts, maxBubbles);
    return bubbles.length > 1 ? bubbles : splitAtPause(current, ranges);
  }

  const bubbles = [];
  let from = 0;
  while (bubbles.length < maxBubbles - 1 && length(current.slice(from).trim()) > targetLength) {
    const candidates = cuts.filter(({ at }) => at > from && length(current.slice(from, at).trim()) >= minimumBubble
      && length(current.slice(at).trim()) >= minimumBubble);
    const paragraphs = candidates.filter(cut => cut.paragraph);
    const eligible = paragraphs.length ? paragraphs : candidates;
    const cut = eligible.findLast(({ at }) => length(current.slice(from, at).trim()) <= targetLength) ?? eligible[0];
    if (!cut) break;
    bubbles.push(current.slice(from, cut.at).trim());
    from = cut.at;
  }
  bubbles.push(current.slice(from).trim());
  return bubbles.length > 1 ? bubbles : splitAtPause(current, ranges);
}
import { outboundProtectedRanges } from './leak-guard.js';


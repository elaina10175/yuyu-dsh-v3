// 批处理与等待选批逻辑（纯逻辑，无状态、无 I/O）。
import { parseMemoryCommand } from '../core/policy.js';

const FINISHED_TAIL_RE = /[。！？!?…～~]+$/u;
const UNFINISHED_PUNCT_RE = /[，、；：,;:]$/u;
const UNFINISHED_TAIL_RE = /(?:你知道|等一下|等一会|等会儿|我跟你讲|我跟你说|顺便说下|其实吧|但是|所以说|然后呢?|那个|就是|我想说|对了|等我|等等|我看看|还有|主要是|毕竟|因为|所以|待会|晚点|等会|再说吧)$/u;
const BARE_MENTION_RE = /^@[^\s\u2005]+$/u;
const LEADING_MENTION_RE = /^@[^\s\u2005]+[\s\u2005]+/u;

export const directlyCalled = event => event?.mentionedSelf === true || event?.quoteToSelf === true;

export const batchable = event => event?.kind === 'text' && !parseMemoryCommand(event.text);

export function sourceOrder(event) {
  try {
    const cursor = JSON.parse(event?.sourceCursor);
    const sortSeq = /^\d+$/u.test(cursor?.sortSeq) ? BigInt(cursor.sortSeq) : null;
    const localId = /^\d+$/u.test(cursor?.localId) ? BigInt(cursor.localId) : null;
    return { sortSeq, localId };
  } catch {
    return { sortSeq: null, localId: null };
  }
}

export function compareBigInt(a, b) {
  if (a === null || b === null || a === b) return 0;
  return a < b ? -1 : 1;
}

export function compareMessages(a, b) {
  if (a.sentAt !== b.sentAt) return a.sentAt - b.sentAt;
  const left = sourceOrder(a);
  const right = sourceOrder(b);
  const bySeq = compareBigInt(left.sortSeq, right.sortSeq);
  if (bySeq !== 0) return bySeq;
  return compareBigInt(left.localId, right.localId);
}

/**
 * 判断一条刚发出的消息是否明显「话还没说完」（例如只敲了个 @羽羽、末尾带逗号/冒号、或说「等一下」）。
 * 注意：正常完整的短句（如「@羽羽 帮我看下」「@羽羽 另一个问题」）必须返回 false，保持快速响应。
 */
export function looksLikeUnfinished(text) {
  const raw = String(text ?? '').trim();
  if (!raw) return false;
  if (BARE_MENTION_RE.test(raw)) return true;
  const body = raw.replace(LEADING_MENTION_RE, '').trim();
  if (!body) return true;
  if (FINISHED_TAIL_RE.test(body)) return false;
  if (UNFINISHED_TAIL_RE.test(body)) return true;
  if (UNFINISHED_PUNCT_RE.test(body)) return true;
  return false;
}

export function computeBatchWaitMs(
  event,
  { privateMs = 1500, groupMs = 2200, directMs = 1000, directUnfinishedMs = 3000 } = {},
) {
  if (event?.chatType !== 'group') {
    return looksLikeUnfinished(event?.text) ? Math.max(privateMs, directUnfinishedMs) : privateMs;
  }
  if (event?.kind === 'pat' || event?.patKind) return directMs;
  if (!directlyCalled(event)) return groupMs;
  return looksLikeUnfinished(event?.text) ? directUnfinishedMs : directMs;
}

/**
 * wait 工具返回有界批量：优先保留重要消息（如 @、引用、主人消息），其余按最新补齐。
 */
export function selectWaitBatch(
  messages,
  { maxMessages = 15, maxChars = 2400, isImportant = () => false } = {},
) {
  const list = Array.isArray(messages) ? messages : [];
  const maxN = Math.max(1, Math.min(50, Number(maxMessages) || 15));
  const maxC = Math.max(400, Math.min(20000, Number(maxChars) || 2400));
  const picked = new Set();
  for (const m of list) {
    if (picked.size >= maxN) break;
    if (m && isImportant(m)) picked.add(m);
  }
  for (let i = list.length - 1; i >= 0 && picked.size < maxN; i -= 1) {
    if (list[i]) picked.add(list[i]);
  }
  const selected = list.filter(m => picked.has(m));
  const sizeOf = m => String(m?.text ?? '').length + 24;
  let total = selected.reduce((sum, m) => sum + sizeOf(m), 0);
  while (total > maxC && selected.length > 1) {
    let idx = selected.findIndex(m => !isImportant(m));
    if (idx < 0) idx = 0;
    total -= sizeOf(selected[idx]);
    selected.splice(idx, 1);
  }
  const chosen = new Set(selected);
  return { selected, folded: list.filter(m => !chosen.has(m)) };
}

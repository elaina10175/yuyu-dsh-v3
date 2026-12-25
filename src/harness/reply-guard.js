// 回复卫生过滤与防退化规则（纯逻辑，无状态、无 I/O）。
import { isMetaLine, isMixedReasoningReply } from '../text/meta-reply.js';
import { sanitizeReplyText } from '../text/reply-text.js';
import { hasSilenceMarker, isSilenceToken } from '../text/silence.js';
import { isShortReaction } from '../text/reply-bubbles.js';
import { guardOutboundText } from '../text/leak-guard.js';

export const RETRYABLE_REPLIES = new Set([
  'proxy-stream-error',
  'proxy-tool-nudge',
  'degenerate-fragment',
  'thinking-leak',
  'meta-only',
  'empty-final',
  'scaffold-only',
]);

export const SILENT_FAILURES = new Set([
  'meta-only',
  'scaffold-only',
  'empty-final',
  'proxy-tool-nudge',
]);

export const FALLBACK_LINES = [
  '等下，刚才脑子打了个盹，再说一遍嘛。',
  '诶，刚走神了，你说什么？',
  '啊……我这会儿有点卡，再讲一次好不好。',
  '刚刚那句没接上，你再说一遍。',
];

export const SPECTATOR_GUARD = /(我当观众|当个观众|瓜子.{0,4}磕完|看你们聊|我就不打扰了|(?:你俩|您俩)慢慢聊|(?:^|[，,。！!？?~～\s])(?:你俩|您俩|你们)(?:继续聊?|先聊)(?:吧|呀|啊|哈|咯|喽)?[，,。！!？?~～…\s]*$)/u;

export const NARRATION_LINE = /(群聊一句话接住|是在调侃别的群里的对话|群聊继续潜水|^(?:群友|主人|对方|他|她)(?:在说|在聊|说|问|聊)[，,。.]?$)/u;

export function replyKey(text) {
  return String(text ?? '')
    .replace(/\s+/gu, '')
    .replace(/[，。！？、,.!?~～…"'“”‘’（）()]/gu, '')
    .toLowerCase();
}

export function stripNarration(text) {
  const lines = String(text ?? '').split('\n');
  return lines
    .filter(line => {
      const trimmed = line.trim();
      return !trimmed || (!isSilenceToken(trimmed) && !NARRATION_LINE.test(trimmed) && !isMetaLine(trimmed));
    })
    .join('\n')
    .trim();
}

export function filterReplyBubbles(texts, { seen = new Set(), repeat = true, spectator = true, allowShortReaction = false } = {}) {
  if (texts.some(text => isMixedReasoningReply(text) || hasSilenceMarker(text))) return [];
  const kept = [];
  let reacted = false;
  for (const text of texts) {
    if (isShortReaction(text)) {
      if (allowShortReaction === true && !reacted) {
        kept.push(text.trim());
        reacted = true;
      }
      continue;
    }
    if (allowShortReaction === true) {
      const guarded = guardOutboundText(text);
      if (guarded.blocked || guarded.stripped) continue;
    }
    const clean = stripNarration(sanitizeReplyText(text));
    if (!clean || /^[\p{P}\s~～]+$/u.test(clean)) continue;
    if (spectator && SPECTATOR_GUARD.test(clean)) continue;
    const key = replyKey(clean);
    // 三个字以内的短语气（嗯/好呀/哼）允许自然重复。
    const short = key.length <= 3;
    if (repeat && !short && seen.has(key)) continue;
    seen.add(key);
    kept.push(clean);
  }
  return kept;
}

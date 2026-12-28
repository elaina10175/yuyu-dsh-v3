import { isMixedReasoningReply } from './meta-reply.js';
import { hasSilenceMarker } from './silence.js';
import { PROXY_STREAM_ERROR } from './reply-text.js';
import { INJECTED_TITLES } from './injected-context.js';


const rules = {
  'proxy-stream-error': PROXY_STREAM_ERROR,
  'system-block': /<system(?:\s[^>\n]*)?>[\s\S]*?(?:<\/system\s*>|$)/iu,
  'wechat-id': /\bwxid_[a-zA-Z0-9_-]{4,}\b|\b\d{6,}@chatroom\b/iu,
  'local-path': /[A-Za-z]:[\\/]Users[\\/][^\s"'<>]+|\/Users\/[^\s"'<>]+|\.dsh[\\/](?:yuyu-v3|surfcore|profiles)/iu,
  'secret-token': /\bsk-(?:proj-|ant-|live-)?[A-Za-z0-9_-]{16,}\b|\bBearer\s+[A-Za-z0-9._-]{20,}\b|\b(?:SESSDATA|bili_jct|ac_time_value)=(?:"[^"\s]+"|'[^'\s]+'|[^\s;"',，。；<>]+)/iu,
  'internal-protocol': /(?<![a-z0-9_])(?:yuyu_(?:growth_observe|growth_boundary|web_search|read_link|reminder|group_relation|(?:private|group)_(?:send|wait|close|skip|dive|recent|recall)|bili_(?:read|control))|(?:yuyu_)?memory_(?:search|remember|forget|correct)|mcp__web-search-safe__[a-z0-9_]*|systemPrompt\.section)(?![a-z0-9_])|【外部网页搜索摘要（仅作事实参考/iu,
};
export const LEAK_REASONS = Object.freeze([...Object.keys(rules), 'injected-context']);

const listTitles = Object.values(INJECTED_TITLES).concat(['跨端近期动态[^】]*', '刚(?:才)?在别处聊过[^】]*', '本会话成长记事[^】]*']);
const paragraphTitles = '近期记忆[^】]*|本轮上下文|群内关系|系统提示|当前气氛偏严肃[^】]*|外部网页(?:搜索摘要|正文摘要)[^】]*|跨平台(?:认人|身份)[^】]*|成长记事[^】]*|群聊现场|群聊话题梗概|(?:本群)?相关(?:记忆|旧事)[^】]*|本群旧事[^】]*|别处刚聊到的|你这几天的日记印象[^】]*|被引用的原文|当前群消息|发送人[:：][^】]*';
const injectedLine = new RegExp(`^\\s*(?:>\\s*)?(?:[-*#]\\s+)?[*_\\x60]*【(?:(${listTitles.join('|')})|${paragraphTitles})】(.*)$`, 'iu');
const labelOnly = tail => /^[\s*_\x60]*(?:（.*）|\(.*\))?[\s*_\x60]*$/u.test(tail);
const continuation = /^(?:[ \t]+\S|(?:>\s*)?(?:[-*•]\s+|\[\d{1,2}:\d{2}\s)|>\s*\S)/u;

function injectedBlockLine(line, state) {
  const label = injectedLine.exec(line);
  if (label) {
    state.mode = !label[1] && labelOnly(label[2]) ? 'paragraph' : 'list';
    return 'header';
  }
  if (line.trim() && (state.mode === 'paragraph' || (state.mode === 'list' && continuation.test(line)))) return 'body';
  state.mode = null;
  return null;
}

// Keep labels attached to their content when explicit newlines become separate bubbles.
export function outboundProtectedRanges(text) {
  const ranges = [];
  let block = null;
  const state = {};
  for (const { 1: line, index } of text.matchAll(/([^\r\n\u2028\u2029]*)(?:\r\n|[\r\n\u2028\u2029]|$)/gu)) {
    const part = injectedBlockLine(line, state);
    const end = index + line.length;
    if (part === 'header') {
      block = [index, end];
      ranges.push(block);
    } else if (part === 'body') {
      block[1] = end;
    }
  }
  for (const pattern of Object.values(rules)) {
    for (const { 0: match, index } of text.matchAll(new RegExp(pattern.source, pattern.flags + 'g'))) {
      ranges.push([index, index + match.length]);
    }
  }
  return ranges;
}

const SECRET_PATH=/(?:credentials\.json|adapter\.token|keys\.json|\.dsh[\\/](?:yuyu-v3|surfcore)[\\/].*(?:token|key|cred))/iu;

export function guardOutboundText(value, state = {}, { allowLocalPath = false } = {}) {
  const text = typeof value === 'string' ? value : '';
  for (const [reason, pattern] of Object.entries(rules)) {
    if (reason === 'local-path' && allowLocalPath && !SECRET_PATH.test(text)) continue;
    if (pattern.test(text)) return { blocked: true, reason, text: '' };
  }
  if (isMixedReasoningReply(text) || hasSilenceMarker(text)) return { blocked: true, reason: 'internal-protocol', text: '' };
  let stripped = false;
  const safeLines = [];
  for (const line of text.split(/\r\n?|\n|[\u2028\u2029]/u)) {
    const endOfBlock = state.mode && !line.trim();
    if (injectedBlockLine(line, state)) stripped = true;
    else if (!endOfBlock) safeLines.push(line);
  }
  return { blocked: false, stripped, text: stripped ? safeLines.join('\n').trim() : text.trim() };
}

export function guardOutboundBubbles(bubbles, options = {}) {
  const safeBubbles = [], reasons = [];
  let strippedCount = 0, blockedCount = 0;
  for (const bubble of bubbles ?? []) {
    const result = guardOutboundText(bubble, {}, options);
    if (result.blocked) {
      blockedCount++;
      reasons.push(result.reason);
    } else {
      if (result.stripped) strippedCount++;
      if (result.text) safeBubbles.push(result.text);
    }
  }
  return { bubbles: safeBubbles, strippedCount, blockedCount, reasons };
}

// 模型偶尔把推理/脚手架/XML 工具调用标签混进最终正文，例如 system_warning、think、function/parameter/text/p/tokens 这类标签。
// 这些既不能发到微信，也不能写进 episode 记忆或回灌上下文；这里做一次确定性清洗。
const BLOCK_TAGS = [
  'system_warning', 'system_reminder', 'system_message',
  'think', 'thinking', 'analysis', 'reasoning', 'scratchpad',
  'tool_call', 'tool_calls', 'tool_use', 'tool_result', 'tool_response',
  'function_call', 'function_calls', 'function_result', 'function_response',
  'function', 'invoke',
  'antml:function_calls', 'antml:invoke', 'antml:thinking',
];
// 这些标签只删标签本身、保留内部正文（例如孤立的 <system>、<text>...</text>、<parameter=text>...</parameter>、<p>...</p>）；
// 整条只有标签时清洗后自然为空，走 scaffold-only/SKIP。
const STRIP_TAGS = [
  ...BLOCK_TAGS,
  'system', 'tokens', 'p',
  'parameter', 'parameters', 'param', 'params',
  'arg', 'args', 'arg_key', 'arg_value', 'argument', 'arguments',
  'antml:parameter',
  'text', 'messages', 'message',
];
// 成对块标签（排除自闭合 <tag/>）：连同内部推理或工具调用载荷一起删除。
const PAIRED_BLOCK = new RegExp(`<(system|${BLOCK_TAGS.join('|')})(?:(?=[\\s=>])[^>\\n]*?(?<!\\/))?>[\\s\\S]*?<\\/\\1\\s*>`, 'giu');
// 未闭合且非自闭合的块标签：从标签起到结尾整段丢弃，避免把内部推理或半截工具调用当成正文。
const OPEN_BLOCK = new RegExp(`<(?:system|${BLOCK_TAGS.join('|')})(?:(?=[\\s=>])[^>\\n]*?(?<!\\/))?>[\\s\\S]*$`, 'iu');
// Qwen 非正文参数块（如 <parameter=reason>done</parameter>）：整块删除；text/message(s) 参数保留内部正文。
const NON_SPEECH_PARAM_BLOCK = /<parameter=(?!text\b|messages?\b)[a-z0-9_-]+(?:\s[^>\n]*)?>[\s\S]*?<\/parameter\s*>/giu;
const DSML_PAIRED = /<｜DSML｜(function_calls|invoke)(?:(?=[\s=>])[^>\n]*?(?<!\/))?>[\s\S]*?<\/｜DSML｜\1\s*>/giu;
const DSML_OPEN = /<｜DSML｜(?:function_calls|invoke)(?:(?=[\s=>])[^>\n]*?(?<!\/))?>[\s\S]*$/iu;
const CONTROL_TOKEN = /<\|[a-z][a-z0-9_/:.-]{1,39}\|>|<\/?｜[^｜\n]{1,40}｜[^>\n]*>/giu;
// 紧贴已知工具闭合标签前面的幻觉参数闭标签（哪怕在同一行），例如「正常一句</custom_param></function>」。
const PRECEDING_TOOL_CLOSE = new RegExp(
  `(?:<\\/[a-z][a-z0-9_:-]{0,39}\\s*>\\s*)+(?=<\\/(?:tool_call|tool_calls|tool_use|function_call|function_calls|function|invoke|antml:[a-z0-9_-]+)\\s*>)`,
  'giu',
);
const STRAY_TAG = new RegExp(`<\\/?(?:${STRIP_TAGS.join('|')})(?:(?=[\\s=>/])[^>\\n]*)?>`, 'giu');
// 行尾或文末被截断的协议闭标签残片（如历史出现过的 </anth、</func）。
const TRUNCATED_PROTOCOL_CLOSE = /<\/(?:antml:[a-z0-9_-]*|anth[a-z0-9_-]*|func[a-z0-9_-]*|tool_[a-z0-9_-]*|param[a-z0-9_-]*|think[a-z0-9_-]*|system[a-z0-9_-]*|reason[a-z0-9_-]*|scratch[a-z0-9_-]*|invok[a-z0-9_-]*)(?=[ \t]*$)/gimu;
// 独占一整行的通用 XML 闭标签兜底（仅在围栏代码块外生效，不误伤 </3、行内 HTML 或代码块）。
const STANDALONE_CLOSE_TAG_LINE = /^[ \t]*<\/[a-z][a-z0-9_:-]{0,39}[ \t]*>[ \t]*$/gimu;
const STANDALONE_CLOSE_TAG = /^[ \t]*<\/[a-z][a-z0-9_:-]{0,39}[ \t]*>[ \t]*$/iu;

// 代理层把上游流错误写进了模型输出（例如「❌ [ACP] stream error: ...」）。
// 这类行是传输故障，不是羽羽说的话：整行删掉，什么也不留。
export const PROXY_STREAM_ERROR = /\[ACP\]?\s*stream error(?:\s*[:：]|(?=\s|$))/iu;
const PROXY_ERROR_LINE = new RegExp(`^[^\\n]*${PROXY_STREAM_ERROR.source}[^\\n]*$`, 'gimu');
const PROXY_TOOL_NUDGE = /\[billion-context\]/iu;

export function isProxyToolNudge(text) {
  return PROXY_TOOL_NUDGE.test(String(text ?? ''));
}

function stripStandaloneCloseTagLines(text) {
  const fenced = [];
  const masked = text.replace(/```[\s\S]*?(?:```|$)/gu, match => {
    fenced.push(match);
    return `\uE000YUYU_CODE_${fenced.length - 1}\uE000`;
  });
  const cleaned = masked.replace(STANDALONE_CLOSE_TAG_LINE, '');
  return cleaned.replace(/\uE000YUYU_CODE_(\d+)\uE000/gu, (_, idx) => fenced[Number(idx)]);
}

function stripProtocolTags(text) {
  return String(text ?? '')
    .replace(DSML_PAIRED, '')
    .replace(PAIRED_BLOCK, '')
    .replace(NON_SPEECH_PARAM_BLOCK, '')
    .replace(DSML_OPEN, '')
    .replace(OPEN_BLOCK, '')
    .replace(PRECEDING_TOOL_CLOSE, '')
    .replace(CONTROL_TOKEN, '')
    .replace(STRAY_TAG, '')
    .replace(TRUNCATED_PROTOCOL_CLOSE, '');
}

export function sanitizeReplyText(value) {
  let text = String(value ?? '');
  if (!text || isProxyToolNudge(text)) return '';
  text = text.replace(PROXY_ERROR_LINE, '');
  text = stripProtocolTags(text);
  text = stripStandaloneCloseTagLines(text);
  text = text.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  return text;
}

// 记忆里的 episode 是多轮拼接文本：不能因为中间某一行有标签就把后半段全删掉。
// 这里按行清洗，只丢掉清洗后只剩「羽羽：」这种空壳或孤立闭标签的行。
const EMPTY_SPEAKER = /^(?:羽羽|群友|对方|[\p{L}\p{N}_-]{1,16})[：:]\s*$/u;
const SPEAKER_LINE = /^(?:羽羽|群友|对方|[\p{L}\p{N}_-]{1,16})[：:]/u;
export function sanitizeMemoryText(value) {
  const text = String(value ?? '')
    .replace(DSML_PAIRED, '')
    .replace(PAIRED_BLOCK, '')
    .replace(NON_SPEECH_PARAM_BLOCK, '');
  if (!text) return '';
  const lines = [];
  let unclosed = false;
  for (const line of text.split('\n')) {
    if (SPEAKER_LINE.test(line.trim())) unclosed = false;
    if (unclosed) continue;
    // 群经历常把一轮轮对话合成一行。保留其他行，丢掉已经混进代理提示的那一行。
    if (isProxyToolNudge(line)) continue;
    if (PROXY_STREAM_ERROR.test(line)) continue;
    unclosed = OPEN_BLOCK.test(line) || DSML_OPEN.test(line);
    let next = line
      .replace(DSML_OPEN, '')
      .replace(OPEN_BLOCK, '')
      .replace(PRECEDING_TOOL_CLOSE, '')
      .replace(CONTROL_TOKEN, '')
      .replace(STRAY_TAG, '')
      .replace(TRUNCATED_PROTOCOL_CLOSE, '')
      .trim();
    if (!next) continue;
    const speakerMatch = next.match(SPEAKER_LINE);
    if (speakerMatch) {
      const spoken = next.slice(speakerMatch[0].length);
      if (!spoken.trim() || STANDALONE_CLOSE_TAG.test(spoken)) next = '';
    } else if (STANDALONE_CLOSE_TAG.test(next)) {
      next = '';
    }
    if (!next || EMPTY_SPEAKER.test(next)) continue;
    lines.push(next);
  }
  return lines.join('\n').trim();
}

// 对话自然收尾判断（纯逻辑，无状态、无 I/O，参考 SurfCore conversation-closure.js）。

export const DEFAULT_CLOSURE_CONFIG = Object.freeze({
  enabled: true,
  cooldownMs: 20 * 60 * 1000,
  requireNoOpenQuestion: true,
  maxSummaryChars: 160,
  maxNextOpeningChars: 120,
  promptInWake: true,
});

const NUMBER_RULES = {
  cooldownMs: { min: 60_000, max: 24 * 60 * 60 * 1000 },
  maxSummaryChars: { min: 20, max: 500 },
  maxNextOpeningChars: { min: 10, max: 300 },
};

const BOOLEAN_KEYS = new Set(['enabled', 'requireNoOpenQuestion', 'promptInWake']);

export function normalizeClosureConfig(raw = {}) {
  if (raw === undefined || raw === null) return { ...DEFAULT_CLOSURE_CONFIG };
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error('closure 必须是对象');
  const next = { ...DEFAULT_CLOSURE_CONFIG };
  for (const [key, value] of Object.entries(raw)) {
    if (BOOLEAN_KEYS.has(key)) {
      if (typeof value !== 'boolean') throw new Error(`closure.${key} 必须是布尔值`);
      next[key] = value;
      continue;
    }
    const rule = NUMBER_RULES[key];
    if (!rule) throw new Error(`closure 不接受 ${key}`);
    if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isInteger(value)) {
      throw new Error(`closure.${key} 必须是整数`);
    }
    if (value < rule.min || value > rule.max) {
      throw new Error(`closure.${key} 超出 ${rule.min}—${rule.max}`);
    }
    next[key] = value;
  }
  return next;
}

const END_CLAUSE_RE = /^(?:那(?:我)?|我)?(?:晚安|拜拜|再见|886|先这样|先这么着|先撤了?|溜了|(?:先)?(?:去)?睡[了啦]|(?:先)?去忙了?|先下了|下了|不聊了|(?:回头|改天|明天|下次)(?:再)?聊|到此为止)[呀啦哦喔吧啊~～。！!…\s]*$/u;
const QUESTION_MARK_RE = /[?？]/u;
const QUESTION_WORD_RE = /(?:吗|嘛|么|咋|怎么|为什么|为啥|什么|哪个|哪里|哪儿|谁|多少|几点|是不是|有没有|能不能|可不可以|要不要|好不好|对不对|行不行|在不在|忙不忙|睡了吗|吃了吗)\s*[。！!…～~]*$/u;
const QUESTION_MID_RE = /(?<!没|不|不管|无论|随便)(?:几点|几号|周几|星期几|咋|怎么|为什么|为啥|什么|哪个|哪里|哪儿|多少|是不是|有没有|能不能|可不可以|要不要|好不好|对不对|行不行)/u;
const QUESTION_LEAD_RE = /^(?:那|你|那你)?(?:要不要|需不需要|想不想|还想不想)/u;
const NON_QUESTION_PHRASE_RE = /(?:不知道为什么|怎么都行|怎样都行|什么都好|什么时候都可以|哪里都可以|没什么)/u;
const REQUEST_RE = /(?:帮我|帮忙|麻烦你|请你|能不能帮我|可以帮我|教我|告诉我|说说|讲讲|发我|给我|推荐|查一下|搜一下|找一下|看一下|写一个|弄一个|来个|整一个)/u;
const INVITE_RE = /(?:陪我(?:再)?(?:聊|说(?:说)?话)|(?:再|继续|一起)聊(?:一?会(?:儿)?|一?下|聊|吧)|聊聊(?:嘛|吧|呗|呀)|别(?:急着)?(?:走|睡)(?:[，,、\s]+)?(?:再)?聊|^别(?:走|睡)[吧啦呀。！!～~]*$)/u;
const ASSISTANT_INVITE_RE = /^(?:那|要不)?我(?:再)?陪你(?:聊(?:一?会(?:儿)?|聊)|说说话)[吧呀。！!～~]*$/u;
const ACK_RE = /^(?:嗯+|哦+|噢+|喔+|好+|行+|想|可以|愿意|收到|了解|明白|懂了|知道了|ok|okay|没问题|谢谢|多谢|感谢|辛苦了|哈哈+|hhh+|嘻嘻|草|艹|笑死|绝了|666|在|嗯哼|确实|对的|是啊|是的|成|没什么)[呀啦哦喔呢吧啊嘛的滴嘞~～。！!…，,、\s]*$/iu;
const SETTLED_RE = /(?:说好了|就这么定|扯平|一言为定|成交|定了|好啦|行啦|算啦|先这样|以后再说|下次再说|不说了|不提了|到此为止|翻篇)/u;
const RETRACT_RE = /^(?:算了|(?:先)?不用(?:了|(?:查|找|讲|说|搜|看|回|管)(?:了)?)|没事了|当我没问|当我没说)[吧啦呀哦喔~～。！!…\s]*$/u;

function messageText(msg) {
  return String((typeof msg === 'string' ? msg : (msg?.plain ?? msg?.text)) ?? '')
    .trim().replace(/\s+/gu, ' ').replace(/^(?:@[^\s]+\s+)+/u, '');
}

export function classifyMessage(msg) {
  const t = messageText(msg);
  const length = [...t].length;
  const hasMedia = Boolean(msg?.kind === 'image' || msg?.kind === 'sticker' || /\[(?:图片|表情|视频|语音|文件)\]/iu.test(t));
  if (!t) {
    return { kind: hasMedia ? 'substantive' : 'silence', text: '', length: 0, settled: false };
  }
  if (RETRACT_RE.test(t)) {
    return { kind: 'substantive', text: t, length, settled: true };
  }
  const ack = ACK_RE.test(t);
  if (QUESTION_MARK_RE.test(t) || QUESTION_LEAD_RE.test(t)) {
    return { kind: 'question', text: t, length, settled: false };
  }
  if (INVITE_RE.test(t)) {
    return { kind: 'invitation', text: t, length, settled: false };
  }
  if (!ack && !NON_QUESTION_PHRASE_RE.test(t) && QUESTION_WORD_RE.test(t)) {
    return { kind: 'question', text: t, length, settled: false };
  }
  if (REQUEST_RE.test(t)) {
    return { kind: 'request', text: t, length, settled: false };
  }
  if (!NON_QUESTION_PHRASE_RE.test(t) && QUESTION_MID_RE.test(t)) {
    return { kind: 'question', text: t, length, settled: false };
  }
  const clauses = t.split(/[，,、；;。！!]+/u).map(clause => clause.trim()).filter(Boolean);
  if (clauses.some(clause => END_CLAUSE_RE.test(clause)) &&
      clauses.every(clause => END_CLAUSE_RE.test(clause) || ACK_RE.test(clause))) {
    return { kind: 'ending', text: t, length, settled: true };
  }
  if (ack) {
    return { kind: 'ack', text: t, length, settled: SETTLED_RE.test(t) };
  }
  return { kind: 'substantive', text: t, length, settled: SETTLED_RE.test(t) };
}

export function hasOpenQuestion(msg) {
  const info = classifyMessage(msg);
  return info.kind === 'question' || info.kind === 'request';
}

function speakerKey(msg) {
  if (msg && typeof msg === 'object') {
    if (msg.senderId != null && String(msg.senderId).trim()) return 'id:' + String(msg.senderId).trim();
    if (msg.senderName != null && String(msg.senderName).trim()) return 'name:' + String(msg.senderName).trim();
  }
  return '__default__';
}

function continuationReason(list, lastAssistantMessage) {
  const pending = new Map();
  const previous = classifyMessage(lastAssistantMessage);
  let answeringAssistant = previous.kind === 'question' || previous.kind === 'invitation' || ASSISTANT_INVITE_RE.test(previous.text);
  for (const msg of list) {
    const who = speakerKey(msg);
    const info = classifyMessage(msg);
    if (info.kind === 'silence') continue;
    if (RETRACT_RE.test(info.text)) {
      pending.delete(who);
    } else if (info.kind === 'question' || info.kind === 'request' || info.kind === 'invitation') {
      pending.set(who, info.kind === 'invitation' ? 'invitation' : 'open-question');
    } else if (info.kind === 'ack' && answeringAssistant) {
      pending.set(who, 'assistant-answer');
    } else if (info.kind === 'ending' && pending.get(who) === 'assistant-answer') {
      pending.delete(who);
    }
    answeringAssistant = false;
  }
  const reasons = [...pending.values()];
  if (reasons.includes('open-question')) return 'open-question';
  if (reasons.includes('invitation')) return 'invitation';
  return reasons[0] ?? null;
}

export function hasUnansweredOpenQuestion(messages, lastAssistantMessage = null) {
  const list = (Array.isArray(messages) ? messages : [messages]).filter(Boolean);
  return continuationReason(list, lastAssistantMessage) !== null;
}

export function assessConversationClosure({ kind = 'private', messages = [], config = DEFAULT_CLOSURE_CONFIG, lastAssistantMessage = null } = {}) {
  const cfg = normalizeClosureConfig(config);
  const list = Array.isArray(messages) ? messages.filter(Boolean) : [];
  const last = list[list.length - 1] ?? null;
  if (!cfg.enabled || !last) {
    return { verdict: 'continue', lastKind: null, hasOpenQuestion: false, reasons: [] };
  }
  const info = classifyMessage(last);
  const blockReason = cfg.requireNoOpenQuestion === false ? null : continuationReason(list, lastAssistantMessage);
  if (blockReason) {
    return {
      verdict: 'continue',
      lastKind: info.kind,
      hasOpenQuestion: true,
      blockReason,
      reasons: [blockReason === 'assistant-answer' ? '对方在接羽羽上一句提问或邀请'
        : blockReason === 'invitation' ? '对方明确想继续聊' : '本轮消息中仍有未回答的提问或求助'],
    };
  }
  if (info.kind === 'ending') {
    return {
      verdict: 'should_close',
      lastKind: info.kind,
      hasOpenQuestion: false,
      reasons: ['对方已表达明确道别/结束语'],
    };
  }
  if (info.kind === 'ack' && (info.settled || info.length <= 6 || kind === 'private')) {
    return {
      verdict: 'can_close',
      lastKind: info.kind,
      hasOpenQuestion: false,
      reasons: ['对方只是简短应答或附和，可自然收尾'],
    };
  }
  return {
    verdict: 'continue',
    lastKind: info.kind,
    hasOpenQuestion: false,
    reasons: [],
  };
}

export function formatClosureHint({ verdict = 'continue', chatType = 'private' } = {}) {
  if (verdict === 'continue') return '';
  const closeTool = chatType === 'group' ? 'yuyu_group_close' : 'yuyu_private_close';
  if (verdict === 'should_close') {
    return `【话题节奏】对方明显在道别或结束这一段；若没有必须补充的事，可以直接调用 ${closeTool} 自然收尾（写明 summary 与 nextOpening）。`;
  }
  return `【话题节奏】对方只是简短应答或附和；如果这轮信息已够完整、没必要硬找下一句，可以调用 ${closeTool} 自然结束这段对话。`;
}

export function formatReopenContext(closure) {
  if (!closure) return '';
  const summary = String(closure.summary ?? '').trim();
  const nextOpening = String(closure.next_opening ?? closure.nextOpening ?? '').trim();
  if (!summary && !nextOpening) return '';
  const parts = [];
  if (summary) parts.push(`上次聊到「${summary}」后收尾`);
  if (nextOpening) parts.push(`原本预留的接法：${nextOpening}`);
  return `【上一段收尾】${parts.join('，')}。现在是新的开始，顺着当前这句接，别复读上次结尾。`;
}

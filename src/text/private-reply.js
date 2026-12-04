// 私聊工具模式提示文本与重试后缀。

export const PRIVATE_TOOL_RETRY_SUFFIX = ':private-tool-retry';

export function privateToolInstruction({ retry = false, allowClose = true } = {}) {
  const closeHint = allowClose
    ? '如果这段话已经自然收尾（例如对方只回了「嗯」「好呀」「晚安」且没有新问题），也可以调用 yuyu_private_close 自然收尾，不硬找话说。'
    : '对方还在继续或等待回答，请用 yuyu_private_send 回复。';
  const prefix = retry
    ? '上一轮直接写了正文，没有通过工具提交到微信。现在请改用 yuyu_private_send 提交回复，把要发的话按气泡放进 messages 数组。'
    : '本轮为微信私聊工具模式。决定开口回复就调用 yuyu_private_send（推荐传 messages 数组分 1 到 3 个自然短气泡，或用 text），感觉对方话还没说完可先调用 yuyu_private_wait 等片刻。';
  return `【本轮操作】${prefix}${closeHint}`;
}

export function privateConversationGuide(closureEnabled = true) {
  const lines = [
    '微信私聊回复优先通过工具完成（试聊窗口无此工具提示，直接回复文字即可）。',
    '1. 要回复对方时调用 yuyu_private_send：推荐把要发的话直接拆成 1 到 3 条短气泡放进 messages 数组，就像真人发微信一条一条敲过去；一句能说完就放 1 条，别硬凑条数。',
    '2. 感觉对方话说一半还没发完时，调用 yuyu_private_wait 等片刻再接。',
  ];
  if (closureEnabled) {
    lines.push('3. 若一段对话已经自然结束（对方只是简短应和或道别、没有未答的问题），可调用 yuyu_private_close 自然收尾并写下 summary 和 nextOpening，不必勉强续聊。');
  }
  return lines.join('\n');
}

export const PRIVATE_CONVERSATION_GUIDE = privateConversationGuide(true);

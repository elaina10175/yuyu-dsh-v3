import { hasSilenceSuffix, isSilenceToken } from './silence.js';

export const GROUP_TOOL_RETRY_SUFFIX=':group-tool-retry';

export function groupSendInputHint(maxBubbles) {
  return maxBubbles <= 1
    ? '只传 1 条简洁回复，优先填入 text，也可作为 messages 数组的唯一一项'
    : `通常只回一条，填入 text。确有独立补充信息时才用 messages 数组，例如先说结论，再补时间或细节（容量为 1 到 ${maxBubbles} 条短气泡）`;
}

export function groupToolInstruction(maySkip,{retry=false,allowClose=false,proactive=false,maxBubbles=3}={}) {
  const closeHint=allowClose?'；如果这段话已经自然收尾（没有未答问题），也可调用 yuyu_group_close 结束对话':'';
  const send=`yuyu_group_send（${groupSendInputHint(maxBubbles)}）`;
  const decision=maySkip
    ? proactive ? `本轮只可调用 ${send}，或调用 yuyu_group_skip 旁听这一轮。`
      :`想接这句就调用 ${send}。想旁听就调用 yuyu_group_skip${closeHint}。`
    :(proactive
      ?`本轮已触发主动接话，请顺着话题自然接一句，直接调用 ${send}，不要调用跳过或潜水。`
      :`请通过 ${send} 回应本轮群消息。`);
  const prefix=retry?'上一轮直接写了文字，微信没有收到。现在通过工具提交这条群消息的决定。':'本轮在微信常规群，群里的发言由工具提交。';
  return '【本轮操作】'+prefix+decision+' 一次调用提交整轮回复。';
}

export function groupReplyInstruction(maySkip) {
  const skip = maySkip ? '想旁听时只输出 [SKIP]。' : '';
  return `【本轮输出格式】把要发给群友的原话写在 [REPLY] 和 [/REPLY] 之间。最终输出只包含这一对标记和里面的回话，标记外留空。${skip}思考、话题解读、人物判断和回复草稿留在推理通道。`;
}

export function readGroupReply(text) {
  if (isSilenceToken(text)) return { skipped: true };
  const match = /^\[REPLY\]([\s\S]+)\[\/REPLY\]$/iu.exec(text.trim());
  if (!match) return null;
  const reply = match[1].trim();
  if (!reply || /\[\/?REPLY\]|[\[［][ \t]*(?:SKIP|SILENT)\b/iu.test(reply) || hasSilenceSuffix(reply)) return null;
  return { text: reply };
}

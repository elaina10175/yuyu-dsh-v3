import { hasSilenceSuffix, isSilenceToken } from './silence.js';

export const GROUP_TOOL_RETRY_SUFFIX=':group-tool-retry';

export function groupToolInstruction(maySkip,{retry=false,allowClose=false,proactive=false}={}) {
  const closeHint=allowClose?'；如果这段话已经自然收尾（没有未答问题），也可调用 yuyu_group_close 结束对话':'';
  const decision=maySkip
    ?`想接这句就调用 yuyu_group_send（用 messages 数组放 1 到 3 个自然气泡，或填入 text）。想旁听就调用 yuyu_group_skip${closeHint}。`
    :(proactive
      ?'本轮已触发主动接话，请直接调用 yuyu_group_send 顺着话题自然接 1 到 2 条短气泡（可用 messages 数组或 text），不要调用跳过或潜水。'
      :'请通过 yuyu_group_send 回应点名你的群友，可用 messages 数组放 1 到 3 条气泡，或填入 text。');
  const prefix=retry?'上一轮直接写了文字，微信没有收到。现在通过工具提交这条群消息的决定。':'本轮在微信常规群，群里的发言由工具提交。';
  return '【本轮操作】'+prefix+decision+' 像真人在微信里一样简短，顺口说两三句时分成两三条短气泡（一句能说完就留一条）。一次调用提交整轮回复。';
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

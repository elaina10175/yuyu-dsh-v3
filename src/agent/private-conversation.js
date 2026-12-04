// 私聊工具化对话动作（yuyu_private_send / yuyu_private_wait / yuyu_private_close）。
import { PRIVATE_CONVERSATION_GUIDE, privateConversationGuide } from '../text/private-reply.js';

export function registerPrivateConversation(ctx) {
  const tools = [
    {
      kind: 'send',
      description: '提交要发送到当前微信私聊的话并结束本轮。推荐用 messages 数组放入 1 到 3 条自然气泡，也可填 text。',
      properties: {
        messages: {
          type: 'array',
          items: { type: 'string', minLength: 1, maxLength: 1000 },
          minItems: 1,
          maxItems: 3,
        },
        text: { type: 'string', minLength: 1, maxLength: 1000 },
      },
    },
    {
      kind: 'wait',
      description: '感觉对方话还没说完时，稍等几秒看补充消息。收到新消息后以返回的 closeBlocked 和 closureHint 为准。',
      properties: {
        seconds: { type: 'integer', minimum: 1, maximum: 20 },
        purpose: { type: 'string', enum: ['reply', 'messages'] },
      },
    },
    {
      kind: 'close',
      description: '这段对话自然聊完时静默结束本轮，并留下收尾摘要。对方还有问题、请求、继续聊的邀请，或正在简短回答羽羽刚才的提问时，请用 send 接话。',
      properties: {
        reason: { type: 'string', minLength: 1, maxLength: 80 },
        summary: { type: 'string', minLength: 1, maxLength: 160 },
        nextOpening: { type: 'string', minLength: 1, maxLength: 120 },
      },
    },
  ];

  for (const { kind, description, properties } of tools) {
    const name = 'yuyu_private_' + kind;
    ctx.tools.register({
      name,
      description,
      parameters: { type: 'object', properties, additionalProperties: false },
      output: {
        schema: { type: 'object' },
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      },
      async execute(args, exec) {
        if (typeof ctx.yuyu?.privatePrompt === 'function' && !ctx.yuyu.privatePrompt(exec.agent.id)) {
          throw new Error('当前不是微信私聊工具回合，试聊窗口请直接用文字回复。');
        }
        const result = await ctx.yuyu.privateAction(exec.agent.id, kind, args, { id: exec.callId, name }, exec.signal);
        if (kind === 'send' || (kind === 'close' && result?.closed === true && !result?.refused)) {
          exec.concludeTurn();
        }
        return result;
      },
    });
  }

  ctx.systemPrompt.section({
    name: 'yuyu:private-conversation',
    order: 10300,
    interpolate: false,
    text: ({ agent } = {}) => {
      const dynamic = ctx.yuyu?.privatePrompt?.(agent?.id);
      if (!dynamic) return '';
      const closureEnabled = !dynamic.includes('未开启自然收尾');
      return privateConversationGuide(closureEnabled) + '\n' + dynamic;
    },
  });

  return tools.map(({ kind }) => 'yuyu_private_' + kind);
}

export { PRIVATE_CONVERSATION_GUIDE };

import { parseReminderDueAt, reminderIdempotencyKey } from '../harness/owner-reminders.js';

export const REMINDER_TOOLS = ['yuyu_reminder'];

const unavailable = () => ({ ok: false, error: '定时提醒仅限主人私聊使用' });
const beijingTime = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', dateStyle: 'short', timeStyle: 'medium', hourCycle: 'h23',
});

const REMINDER_INTENT_RE = /(?:提醒|闹钟|定时|倒计时|备忘|待办|日程|叫我|喊我|催我|通知我|别忘|不要忘|记得(?:叫|喊|催|跟|找|让)|(?:\d+|[一二两三四五六七八九十半]+)\s*(?:秒|分|分钟|小时|个小时|天)(?:后|以后|之后)|(?:今天|今晚|今早|明天|明早|明晚|后天|下周|周[一二三四五六日天]|星期[一二三四五六日天]|\d{1,2}\s*[点时:：])\s*.*?(?:叫|喊|催|提醒|找我|发我|说一声))/u;

export function hasReminderIntent(text) {
  if (typeof text !== 'string' || !text.trim()) return false;
  return REMINDER_INTENT_RE.test(text);
}

export function registerReminders(ctx) {
  ctx.tools.register({
    name: REMINDER_TOOLS[0],
    description: '仅主人私聊可创建、查看或取消主人明确约定的定时提醒。收到成功结果后再确认时间。',
    parameters: { type: 'object', properties: {
      action: { type: 'string', enum: ['create', 'list', 'cancel'] },
      text: { type: 'string', minLength: 1, maxLength: 160 },
      dueAt: { anyOf: [{ type: 'number' }, { type: 'string' }], description: '绝对时间，毫秒时间戳或 ISO 日期时间，默认北京时间' },
      inMinutes: { type: 'number', minimum: 1, maximum: 43200, description: '相对分钟数，与 dueAt 二选一' },
      id: { type: 'string', description: '取消提醒的编号' },
      query: { type: 'string', description: '取消提醒用的正文关键词，与 id 二选一' },
    }, required: ['action'], additionalProperties: false },
    output: { schema: { type: 'object' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
    execute(args, exec) {
      const context = ctx.yuyu.ownerReminderContext?.(exec.agent.id, { id: exec.callId, name: REMINDER_TOOLS[0] });
      if (!context) return unavailable();
      const { reminders, accountId, chatId, sourceEventId, sourceEventIds, requestedAt } = context;
      const { action, text, dueAt, inMinutes, id, query } = args;
      const binding = { accountId, chatId };
      try {
        if (action === 'create') {
          const baseNow = requestedAt ?? reminders.now();
          const due = parseReminderDueAt({ dueAt, inMinutes, now: baseNow });
          const idempotencyKey = reminderIdempotencyKey({ sourceEventId, text, dueAt: due, now: baseNow });
          return { ok: true, reminder: reminders.create({ ...binding, text, dueAt: due, requestedAt: baseNow, sourceEventId, sourceEventIds, idempotencyKey }) };
        }
        if (action === 'list') return { ok: true, ...reminders.list({ ...binding, includeRecent: true }) };
        if (action === 'cancel') {
          const reminder = reminders.cancel({ ...binding, id, query });
          return reminder ? { ok: true, reminder } : { ok: false, error: '没有找到待取消的提醒' };
        }
        return { ok: false, error: '提醒操作无效' };
      } catch (error) { return { ok: false, error: error.message }; }
    },
  });
  const staticRule = '仅当主人明确要求「几点提醒我」「过多久叫我」时，用 yuyu_reminder 创建提醒。相对时间填 inMinutes，具体日期时间换算为 ISO 后填 dueAt。主人明确要求查看或取消提醒时可调用对应操作。';
  const hasContext = typeof ctx.systemPrompt?.context === 'function';
  ctx.systemPrompt.section({
    name: 'yuyu:owner-reminders', order: 322, interpolate: false,
    text: ({ agent } = {}) => {
      const context = ctx.yuyu.ownerReminderContext?.(agent?.id);
      if (!context) return '';
      return hasContext
        ? staticRule
        : `当前北京时间 ${beijingTime.format(context.reminders.now())}（UTC+08:00）。${staticRule}`;
    },
  });
  if (hasContext) {
    // 动态时间放在 runtime context（消息末尾增量投影），且仅当本轮消息存在提醒/定时意图时才注入，
    // 避免平时闲聊每轮因秒级时钟变化触发整包 runtime-context 重复快照。
    ctx.systemPrompt.context({
      name: 'yuyu:owner-reminders-time', order: 322, required: true, interpolate: false,
      text: ({ agent } = {}) => {
        const context = ctx.yuyu.ownerReminderContext?.(agent?.id);
        if (!context) return '';
        if (typeof context.sourceText === 'string' && !hasReminderIntent(context.sourceText)) return '';
        return `当前北京时间 ${beijingTime.format(context.reminders.now())}（UTC+08:00）。`;
      },
    });
  }
  return REMINDER_TOOLS;
}

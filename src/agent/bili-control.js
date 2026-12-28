const name = 'yuyu_bili_control';
const actions = ['status', 'pause', 'resume', 'wakeNow', 'listenNow', 'setPeakOffload'];
const blocked = '仅限主人私聊使用 B 站控制权限';
const unavailable = 'B 站控制服务未就绪';
const failed = 'B 站操作暂未完成';
const controlErrors = new Set([unavailable, failed, 'B 站主人远程控制未开启', '正在备份羽羽数据，请稍后重试',
  'B 站操作参数无效', '不支持的 B 站操作']);
const skipReasons = { peak: '当前是高峰时段', 'peak-hours': '当前是高峰时段', 'peak-offload': '高峰时段已顺延',
  'peak-window': '当前是高峰时段', budget: '已达到额度', 'daily-budget': '已达到今日额度', 'budget-unavailable': 'token 预算暂不可用，已保守跳过', quota: '已达到额度',
  busy: '已有任务正在运行', disabled: '功能已关闭', 'not-logged-in': 'B 站账号未登录', paused: '巡逻已暂停',
  'already-running': '巡逻已在运行', 'already-paused': '巡逻已暂停', 'night-window': '当前是夜间休息时段' };
const benignSources = new Set(['runtime-context', 'model-selection', 'repeat-tool-reminder', 'ptc-mode', 'cua-activity', 'cua-held-inputs', 'cua-inputs-released']);
const number = value => Number.isFinite(value) ? value : '—';
const isProactiveRpc = rpcId => typeof rpcId === 'string' && rpcId.startsWith('yuyu:proactive:');

function activeTurnInputsBlocked(agent) {
  if (typeof agent?.session?.ownEvents !== 'function') return false;
  const events = agent.session.ownEvents();
  let current = null;
  for (const event of events) {
    if (event.type === 'turn/start') {
      current = { id: event.data?.turn, events: [] };
    } else if (current) {
      current.events.push(event);
      if (event.type === 'turn/end' && event.data?.turn === current.id) current = null;
    }
  }
  if (!current) return false;
  const inputs = current.events.filter(event => event.type === 'user/message' && !benignSources.has(event.data?.source?.kind));
  if (!inputs.length) return false;
  const sources = new Set();
  for (const event of inputs) {
    const rpcId = event.data?.source?.rpcId;
    if (isProactiveRpc(rpcId)) return true;
    sources.add(typeof rpcId === 'string' && rpcId ? `user:${rpcId}` : `${event.data?.source?.kind ?? 'user'}:direct`);
  }
  return sources.size > 1;
}

function renderResult(action, result) {
  if (action === 'status') {
    if (!result.available) return unavailable;
    const state = result.loggedIn === false ? '未登录' : result.scheduler?.running ? '运行中' : '已停止';
    const quota = result.quotaToday ?? {}, limits = result.limits ?? {};
    const comments = number(quota.comment ?? quota.total);
    const totalNote = Number.isFinite(quota.total) && Number.isFinite(quota.comment) && quota.total !== quota.comment
      ? `（今日总互动 ${quota.total}）` : '';
    const usage = `普通评论 ${comments}/${number(limits.daily)}、回复 ${number(quota.reply)}/${number(limits.replyDaily)}、提及 ${number(quota.ta)}/${number(limits.taDaily)}${totalNote}`;
    const memory = Number.isFinite(result.memoryCard?.percent) ? `记忆卡已用 ${result.memoryCard.percent}%。` : '';
    return `B 站巡逻${state}，峰时顺延${result.peakOffload ? '已开启' : '已关闭'}，当前${result.peakNow ? '是高峰时段' : '是空闲时段'}。今日额度已用${usage}。${memory}`;
  }
  if (result.skipped) {
    const reason = result.reason === 'cooldown' ? `还需等待 ${number(result.cooldownRemainingSec)} 秒`
      : Object.hasOwn(skipReasons, result.reason) ? skipReasons[result.reason] : '当前条件不允许执行';
    return `本次跳过，${reason}。`;
  }
  if (action === 'listenNow') {
    return result.triggered === true
      ? '已检查 B 站评论与提及，发现新消息并已唤醒处理。'
      : '已检查 B 站评论与提及，当前暂无新消息。';
  }
  return { pause: '已暂停 B 站巡逻。', resume: '已恢复 B 站巡逻。', wakeNow: '已投递本次 B 站巡逻指令（后台排队执行）。',
    setPeakOffload: `已${result.peakOffload ? '开启' : '关闭'}峰时顺延。` }[action];
}

export function registerBiliControl(ctx) {
  const turnStates = new WeakMap();
  const clearAgentState = agent => {
    if (agent && typeof agent === 'object') turnStates.delete(agent);
  };
  function allowed(agent) {
    if (ctx.yuyu.isBiliExtensionActive?.() === false) return false;
    // 若 B 站内置扩展已通过动态工具注册了 bili_control，则让位给扩展工具避免重复暴露
    if (ctx.yuyu.extensionBridge?.listTools?.().some(t => t.name === 'bili_control')) return false;
    const sessionId = agent?.id ?? agent?.session?.id;
    const config = ctx.yuyu.biliBridgeConfig?.();
    const state = agent && typeof agent === 'object' ? turnStates.get(agent) : null;
    return config?.enabled === true && config.ownerControlEnabled !== false &&
      ctx.yuyu.isOwnerSession?.(sessionId) === true && ctx.yuyu.isProactiveTurn?.(sessionId) !== true &&
      !state?.proactive && !state?.mixed && !activeTurnInputsBlocked(agent);
  }

  const tool = {
    name, description: '仅限主人私聊调用：查看羽羽 B 站运行状态/今日额度，或控制暂停、恢复、立即刷一次 B 站、检查评论回复、开关峰时顺延。',
    parameters: {
      type: 'object', properties: { action: { type: 'string', enum: actions }, force: { type: 'boolean' }, peakOffload: { type: 'boolean' } },
      required: ['action'], additionalProperties: false,
    },
    output: { schema: { type: 'object' }, render: (_args, value) => [{ type: 'text', text: value.text ?? value.error }] },
    async execute({ action, force, peakOffload }, exec) {
      try {
        if (!allowed(exec?.agent)) return { ok: false, blocked: true, error: blocked };
        if (action === 'setPeakOffload' && typeof peakOffload !== 'boolean') {
          return { ok: false, error: 'setPeakOffload 需要提供布尔值 peakOffload' };
        }
        if (!actions.includes(action) || (action === 'setPeakOffload' ? force !== undefined : peakOffload !== undefined)) {
          return { ok: false, error: 'B 站操作参数无效' };
        }
        const options = action === 'setPeakOffload' ? { enabled: peakOffload } : force !== undefined ? { force } : {};
        const result = await ctx.yuyu.controlBili(action, options, { authorize: () => allowed(exec?.agent) });
        if (result?.ok !== true) {
          return { ok: false, ...(result?.blocked && { blocked: true }), error: controlErrors.has(result?.error) ? result.error : failed };
        }
        return { ok: true, ...(result.skipped && { skipped: true }), text: renderResult(action, result) };
      } catch {
        return { ok: false, error: failed };
      }
    },
  };

  const isProactiveMessage = message => isProactiveRpc(message?.source?.rpcId);
  const syncProactiveState = (agent, messages, turn) => {
    if (!agent || typeof agent !== 'object' || !Array.isArray(messages) || !messages.length) return;
    let entry = turnStates.get(agent);
    if (!entry || (turn !== undefined && entry.turn !== undefined && entry.turn !== turn)) {
      entry = { turn, proactive: false, mixed: false, sources: new Set() };
      turnStates.set(agent, entry);
    } else if (turn !== undefined && entry.turn === undefined) {
      entry.turn = turn;
    }
    for (const message of messages) {
      const kind = message?.source?.kind;
      if (benignSources.has(kind)) continue;
      if (isProactiveMessage(message)) {
        entry.proactive = true;
        entry.sources.add(`rpc:${message.source.rpcId}`);
        continue;
      }
      if (kind === 'user' || kind === undefined) {
        const rpcId = message?.source?.rpcId;
        entry.sources.add(typeof rpcId === 'string' && rpcId ? `user:${rpcId}` : 'user:direct');
      }
    }
    if (entry.sources.size > 1) entry.mixed = true;
  };
  // DSH resolves tools.resolve({ agent }) and systemPrompt.assemble() before agent/pre-step;
  // gate visibility with register(..., { when }) fed by agent/inbox/claimed.
  const unregisterTool = ctx.tools.register(tool, { when: ({ agent } = {}) => allowed(agent) });
  const off = [
    ctx.on('agent/inbox/claimed', ({ agent, message, turn } = {}) => {
      if (message) syncProactiveState(agent, [message], turn);
    }),
    ctx.on('agent/pre-step', ({ agent, messages, turn } = {}, next) => {
      syncProactiveState(agent, messages, turn);
      return next();
    }),
    ...['agent/turn-stopping', 'agent/disposed', 'agent/error'].map(event => ctx.on(event, ({ agent } = {}) => {
      clearAgentState(agent);
    })),
  ];
  ctx.effect(() => () => {
    for (const dispose of off) dispose?.();
    unregisterTool?.();
  }, '羽羽 B 站主人控制工具');

  ctx.systemPrompt.section({
    name: 'yuyu:bili-control', order: 10316, interpolate: false,
    text: ({ agent, toolSet } = {}) => allowed(agent) && (!toolSet?.view || toolSet.view(agent).has(name))
      ? '仅在当前与主人的私聊中，主人询问或指示你查看、暂停、恢复、立刻刷一下 B 站、查看评论或调整峰时顺延时，才可调用 yuyu_bili_control；严禁伪造执行结果。'
      : '',
  });
  return [name];
}

// 羽羽 Agent 扩展桥：将 ExtensionHost 的动态工具与瞬时实时上下文接入 DSH Agent。
// 扩展热启停时，下一轮立即同步工具注册与可见性，无需重启 DSH。

const BENIGN_SOURCES = new Set(['runtime-context', 'model-selection', 'repeat-tool-reminder', 'ptc-mode', 'cua-activity', 'cua-held-inputs', 'cua-inputs-released']);
const isProactiveRpc = rpcId => typeof rpcId === 'string' && rpcId.startsWith('yuyu:proactive:');

function activeTurnInputState(agent) {
  if (typeof agent?.session?.ownEvents !== 'function') return { proactive: false, mixed: false };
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
  if (!current) return { proactive: false, mixed: false };
  const sources = new Set();
  for (const event of current.events) {
    if (event.type !== 'user/message' || BENIGN_SOURCES.has(event.data?.source?.kind)) continue;
    const rpcId = event.data?.source?.rpcId;
    if (isProactiveRpc(rpcId)) return { proactive: true, mixed: true };
    sources.add(typeof rpcId === 'string' && rpcId ? `user:${rpcId}` : `${event.data?.source?.kind ?? 'user'}:direct`);
  }
  return { proactive: false, mixed: sources.size > 1 };
}

function resolveAgentScope(ctx, agent, config = {}) {
  const sessionId = agent?.id ?? agent?.session?.id;
  if (config.workMode === true) return 'work';
  const kind = ctx.yuyu?.sessionKind?.(sessionId);
  if (kind === 'desktop' || ctx.yuyu?.describeSession?.(sessionId)?.includes?.('桌宠')) return 'desktop';
  if (config.groupConversation === true || kind === 'group') return 'group';
  if (ctx.yuyu?.isOwnerSession?.(sessionId) === true) return 'owner-private';
  return 'private';
}

export function registerExtensions(ctx, config = {}) {
  const bridge = ctx.yuyu?.extensionBridge;
  if (!bridge || typeof bridge.listTools !== 'function') {
    return {
      dynamicTools: () => [],
      onDynamicChange: () => () => {},
    };
  }

  const registered = new Map(); // toolName -> { generation, unregister }
  const activeNames = new Set(); // 先更新 activeNames 再 register/unregister，消除同步 tools/change 顺序反转
  const changeListeners = new Set();
  const turnProactive = new WeakMap();
  const markTurnMessages = (agent, messages, turn) => {
    if (!agent || typeof agent !== 'object' || !Array.isArray(messages) || !messages.length) return;
    let entry = turnProactive.get(agent);
    if (!entry || (turn !== undefined && entry.turn !== undefined && entry.turn !== turn)) {
      entry = { turn, proactive: false, mixed: false, sources: new Set() };
      turnProactive.set(agent, entry);
    } else if (turn !== undefined && entry.turn === undefined) {
      entry.turn = turn;
    }
    for (const message of messages) {
      const kind = message?.source?.kind;
      if (BENIGN_SOURCES.has(kind)) continue;
      const rpcId = message?.source?.rpcId;
      if (isProactiveRpc(rpcId)) {
        entry.proactive = true;
        entry.sources.add(`rpc:${rpcId}`);
        continue;
      }
      if (kind === 'user' || kind === undefined) {
        entry.sources.add(typeof rpcId === 'string' && rpcId ? `user:${rpcId}` : 'user:direct');
      }
    }
    if (entry.sources.size > 1) entry.mixed = true;
  };
  const isTurnProactiveBlocked = (agent, { strictOwnerOnly = false } = {}) => {
    const sessionId = agent?.id ?? agent?.session?.id;
    if (ctx.yuyu?.isProactiveTurn?.(sessionId) === true) return true;
    const state = agent && typeof agent === 'object' ? turnProactive.get(agent) : null;
    if (state?.proactive === true) return true;
    if (strictOwnerOnly && state?.mixed === true) return true;
    const live = activeTurnInputState(agent);
    return live.proactive || (strictOwnerOnly && live.mixed);
  };
  const output = {
    schema: { type: 'object' },
    render: (_args, value) => [{ type: 'text', text: typeof value === 'string' ? value : (value?.text ?? value?.error ?? JSON.stringify(value)) }],
  };

  function syncTools() {
    const active = bridge.listTools();
    const wanted = new Map(active.map(t => [t.name, t]));

    // 注销已停用或已升代的旧工具（先删 activeNames 再 unregister）
    for (const [name, entry] of [...registered.entries()]) {
      const next = wanted.get(name);
      if (!next || next.generation !== entry.generation) {
        activeNames.delete(name);
        registered.delete(name);
        try { entry.unregister?.(); } catch {}
      }
    }

    // 注册新激活的扩展工具（禁止遮蔽已有全局/核心工具；先加 activeNames 再 register）
    for (const tool of active) {
      if (registered.has(tool.name)) continue;
      if (typeof ctx.tools.get === 'function' && ctx.tools.get(tool.name)) {
        ctx.logger?.warn?.(`[yuyu-ext] 扩展工具「${tool.name}」与现有工具同名，已跳过以防遮蔽`);
        continue;
      }
      activeNames.add(tool.name);
      let unregister;
      const strictOwnerOnly = tool.scopes.length === 1 && tool.scopes[0] === 'owner-private';
      try {
        unregister = ctx.tools.register({
          name: tool.name,
          description: tool.description,
          parameters: tool.parameters,
          output,
          async execute(args, exec) {
            const sessionId = exec?.agent?.id ?? exec?.agent?.session?.id;
            const checkAllowed = () => {
              if (isTurnProactiveBlocked(exec?.agent, { strictOwnerOnly })) return false;
              const sc = resolveAgentScope(ctx, exec?.agent, config);
              if (!tool.scopes.includes(sc)) return false;
              if (typeof tool.when === 'function' && tool.when({ agent: exec?.agent, scope: sc, sessionId }) !== true) return false;
              return true;
            };
            if (!checkAllowed()) {
              return { ok: false, blocked: true, error: '当前回合无权调用此扩展工具（可能为主动回合、混合输入或功能已关闭）。' };
            }
            const scope = resolveAgentScope(ctx, exec?.agent, config);
            return bridge.executeTool(tool.name, args, { scope, sessionId, agent: exec?.agent, signal: exec?.signal, authorize: checkAllowed });
          },
        }, {
          when: ({ agent } = {}) => {
            if (isTurnProactiveBlocked(agent, { strictOwnerOnly })) return false;
            const scope = resolveAgentScope(ctx, agent, config);
            if (!tool.scopes.includes(scope)) return false;
            const sessionId = agent?.id ?? agent?.session?.id;
            if (typeof tool.when === 'function' && tool.when({ agent, scope, sessionId }) !== true) return false;
            return true;
          },
        });
      } catch (error) {
        activeNames.delete(tool.name);
        ctx.logger?.warn?.(`[yuyu-ext] 注册动态工具「${tool.name}」失败：${error?.message ?? error}`);
        continue;
      }
      registered.set(tool.name, { generation: tool.generation, unregister });
    }

    for (const cb of changeListeners) {
      try { cb(); } catch {}
    }
  }

  syncTools();
  const off = typeof bridge.subscribeTools === 'function' ? bridge.subscribeTools(syncTools) : () => {};
  const hookDisposers = typeof ctx.on === 'function' ? [
    ctx.on('agent/inbox/claimed', ({ agent, message, turn } = {}) => {
      if (message) markTurnMessages(agent, [message], turn);
    }),
    ctx.on('agent/pre-step', ({ agent, messages, turn } = {}, next) => {
      markTurnMessages(agent, messages, turn);
      return next();
    }),
    ...['agent/turn-stopping', 'agent/disposed', 'agent/error'].map(event => ctx.on(event, ({ agent } = {}) => {
      if (agent && typeof agent === 'object') turnProactive.delete(agent);
    })),
  ] : [];

  ctx.systemPrompt.context({
    name: 'yuyu:extensions',
    order: 315,
    interpolate: false,
    text: ({ agent } = {}) => {
      if (isTurnProactiveBlocked(agent)) return '';
      const sessionId = agent?.id ?? agent?.session?.id;
      return ctx.yuyu?.extensionContext?.(sessionId) ?? '';
    },
  });

  ctx.effect(() => () => {
    off?.();
    for (const d of hookDisposers) try { d?.(); } catch {}
    activeNames.clear();
    for (const entry of registered.values()) {
      try { entry.unregister?.(); } catch {}
    }
    registered.clear();
    changeListeners.clear();
  }, '羽羽扩展工具与实时上下文');

  return {
    dynamicTools: () => [...activeNames],
    onDynamicChange: cb => {
      if (typeof cb !== 'function') return () => {};
      changeListeners.add(cb);
      return () => changeListeners.delete(cb);
    },
  };
}

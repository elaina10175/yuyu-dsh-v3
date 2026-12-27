// Native DSH 0.3.0+ CUA isolation for Yuyu chat presets.
// Keeps desktop/normal DSH sessions and `yuyu-work` CUA intact while preventing
// global CUA (`cua_run_code` / `cua` / `computer-use:dsh-cua` / `ptc-mode` /
// `cua-activity` / `cua-held-inputs` / `cua-inputs-released`) from leaking into Yuyu chat presets.
import { readOptionalService } from '../harness/sessions.js';

export const YUYU_CHAT_PRESETS = Object.freeze(new Set(['yuyu-v3', 'yuyu-v3-group', 'yuyu-v3-group-test']));
export const CUA_TOOL_NAMES = Object.freeze(new Set(['cua_run_code', 'cua']));
export const CUA_PROMPT_SECTION = 'computer-use:dsh-cua';
export const CUA_INJECTED_SOURCES = Object.freeze(new Set(['ptc-mode', 'cua-activity', 'cua-held-inputs', 'cua-inputs-released']));

// Cordis proxies can reject individual lookups for services outside the injection scope.
function probe(read) {
  try { return read(); } catch { return undefined; }
}

export function installYuyuCuaIsolation(ctx) {
  if (!ctx || typeof ctx !== 'object') return;
  const composedPreset = cur => probe(() => readOptionalService(ctx, 'agentPresets')?.composedPreset?.(cur));

  const isYuyuAgent = agent => {
    if (!agent || typeof agent !== 'object') return false;
    const composed = probe(() => composedPreset(agent.ctx));
    if (typeof composed === 'string' && composed) return YUYU_CHAT_PRESETS.has(composed);
    const selected = probe(() => agent.session?.ownEvents?.()?.findLast?.(e => e?.type === 'agent-preset/selected')?.data?.agentPreset);
    if (typeof selected === 'string' && selected) return YUYU_CHAT_PRESETS.has(selected);
    const headerPreset = probe(() => agent.session?.header?.agentPreset);
    if (typeof headerPreset === 'string' && headerPreset) return YUYU_CHAT_PRESETS.has(headerPreset);
    return false;
  };

  const isYuyuChatContext = caller => {
    const queue = [probe(() => caller?.ctx)];
    const visited = new Set();
    let steps = 0;
    while (queue.length && steps < 24) {
      const cur = queue.shift();
      if (!cur || typeof cur !== 'object' || visited.has(cur)) continue;
      visited.add(cur);
      steps += 1;
      const composed = composedPreset(cur);
      if (typeof composed === 'string' && composed) return YUYU_CHAT_PRESETS.has(composed);
      for (const sym of probe(() => Object.getOwnPropertySymbols(cur)) ?? []) {
        const val = probe(() => cur[sym]);
        if (!val || typeof val !== 'object') continue;
        if (probe(() => 'fiber' in val && 'reflect' in val)) continue;
        if (probe(() => val.session && val.ctx)) return isYuyuAgent(val);
      }
      queue.push(probe(() => cur.parent), probe(() => cur.scope?.parent?.ctx));
      const proto = probe(() => Object.getPrototypeOf(cur));
      if (proto !== Object.prototype) queue.push(proto);
    }
    return false;
  };

  const registerEffect = (ownerCtx, cleanup, label) => {
    if (typeof ownerCtx?.effect === 'function') ownerCtx.effect(() => cleanup, label);
  };

  const guardedTools = new WeakSet();
  const guardTools = (ownerCtx, tools) => {
    if (!tools || typeof tools !== 'object' || guardedTools.has(tools)) return;
    guardedTools.add(tools);
    let active = true;
    const toolsProto = Object.getPrototypeOf(tools);
    if (typeof (toolsProto?.include ?? tools.include) === 'function') {
      const hadOwn = Object.hasOwn(tools, 'include');
      const prevOwn = tools.include;
      const origInclude = hadOwn ? prevOwn : toolsProto.include;
      const wrappedInclude = function include(registry) {
        if (active && isYuyuChatContext(this)) {
          try {
            const entries = registry?.getAll?.();
            if (Array.isArray(entries) && entries.some(d => CUA_TOOL_NAMES.has(d?.name))) return () => {};
          } catch {}
        }
        return origInclude.apply(this, arguments);
      };
      tools.include = wrappedInclude;
      registerEffect(ownerCtx, () => {
        active = false;
        guardedTools.delete(tools);
        if (tools.include !== wrappedInclude) return;
        if (hadOwn) tools.include = prevOwn;
        else delete tools.include;
      }, 'yuyu-cua-include-guard');
    }

    if (typeof (toolsProto?.register ?? tools.register) === 'function') {
      const hadOwn = Object.hasOwn(tools, 'register');
      const prevOwn = tools.register;
      const origRegister = hadOwn ? prevOwn : toolsProto.register;
      const wrappedRegister = function register(tool) {
        if (active && CUA_TOOL_NAMES.has(tool?.name) && isYuyuChatContext(this)) return () => {};
        return origRegister.apply(this, arguments);
      };
      tools.register = wrappedRegister;
      registerEffect(ownerCtx, () => {
        active = false;
        guardedTools.delete(tools);
        if (tools.register !== wrappedRegister) return;
        if (hadOwn) tools.register = prevOwn;
        else delete tools.register;
      }, 'yuyu-cua-register-guard');
    }
  };

  const guardedPrompts = new WeakSet();
  const guardSystemPrompt = (ownerCtx, sp) => {
    if (!sp || typeof sp !== 'object' || guardedPrompts.has(sp)) return;
    guardedPrompts.add(sp);
    let active = true;
    const spProto = Object.getPrototypeOf(sp);
    if (typeof (spProto?.section ?? sp.section) === 'function') {
      const hadOwn = Object.hasOwn(sp, 'section');
      const prevOwn = sp.section;
      const origSection = hadOwn ? prevOwn : spProto.section;
      const wrappedSection = function section(def) {
        if (active && def?.name === CUA_PROMPT_SECTION && isYuyuChatContext(this)) return () => {};
        return origSection.apply(this, arguments);
      };
      sp.section = wrappedSection;
      registerEffect(ownerCtx, () => {
        active = false;
        guardedPrompts.delete(sp);
        if (sp.section !== wrappedSection) return;
        if (hadOwn) sp.section = prevOwn;
        else delete sp.section;
      }, 'yuyu-cua-prompt-guard');
    }
  };

  // Use Cordis ctx.inject when available so late-loaded tools/systemPrompt services are also guarded.
  if (typeof ctx.inject === 'function') {
    ctx.inject(['tools'], sub => guardTools(sub, readOptionalService(sub, 'tools')));
    ctx.inject(['systemPrompt'], sub => guardSystemPrompt(sub, readOptionalService(sub, 'systemPrompt')));
  } else {
    guardTools(ctx, readOptionalService(ctx, 'tools'));
    guardSystemPrompt(ctx, readOptionalService(ctx, 'systemPrompt'));
  }

  if (typeof ctx.on === 'function') {
    let preStepActive = true;
    const disposePreStep = ctx.on('agent/pre-step', async (payload, next) => {
      if (!preStepActive) return next();
      const yuyuAgent = isYuyuAgent(payload?.agent);
      if (yuyuAgent && Array.isArray(payload?.messages) && payload.messages.some(m => CUA_INJECTED_SOURCES.has(m?.source?.kind))) {
        try {
          payload.messages = payload.messages.filter(m => !CUA_INJECTED_SOURCES.has(m?.source?.kind));
        } catch {}
      }
      const decision = await next();
      if (!yuyuAgent || decision?.kind !== 'enter' || !Array.isArray(decision.messages)) return decision;
      const filtered = decision.messages.filter(m => !CUA_INJECTED_SOURCES.has(m?.source?.kind));
      return filtered.length === decision.messages.length ? decision : { ...decision, messages: filtered };
    }, { prepend: true });
    registerEffect(ctx, () => {
      preStepActive = false;
      try { disposePreStep?.(); } catch {}
    }, 'yuyu-cua-prestep-guard');
  }
}

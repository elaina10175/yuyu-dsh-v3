// 杀戮尖塔联动模板扩展（默认关闭）：验证路由、动态工具、实时上下文、主动信号与声明式面板全链路。
import { existsSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';

const MAX_STATE_FILE_BYTES = 1024 * 1024;

const DEFAULT_DEMO_STATE = Object.freeze({
  mode: 'demo',
  character: '铁甲战士',
  ascension: 10,
  act: 2,
  floor: 28,
  hp: 42,
  maxHp: 78,
  gold: 165,
  relics: ['燃烧之血', '灯笼', '铜制鳞片'],
  encounter: '收藏家（Boss 战）',
  isBoss: true,
  note: '演示战况：刚抽到恶魔形态和重刃，能量还剩 3 点',
});

async function readRequestJson(req, limit = 16384) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new Error('请求体超过 16 KiB 上限');
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('请求体必须是 JSON 对象');
  }
  return parsed;
}

function formatStateSummary(state) {
  if (!state || typeof state !== 'object') return '';
  const parts = [];
  const head = [
    state.character ? `角色：${state.character}` : null,
    Number.isFinite(Number(state.ascension)) ? `进阶 ${state.ascension}` : null,
    Number.isFinite(Number(state.act)) ? `第 ${state.act} 幕` : null,
    Number.isFinite(Number(state.floor)) ? `${state.floor} 层` : null,
  ].filter(Boolean).join(' · ');
  if (head) parts.push(head);
  const vitals = [
    Number.isFinite(Number(state.hp)) && Number.isFinite(Number(state.maxHp)) ? `血量 ${state.hp}/${state.maxHp}` : null,
    Number.isFinite(Number(state.gold)) ? `金币 ${state.gold}` : null,
    state.encounter ? `当前遭遇：${state.encounter}` : null,
  ].filter(Boolean).join('，');
  if (vitals) parts.push(vitals);
  if (Array.isArray(state.relics) && state.relics.length) {
    parts.push(`遗物：${state.relics.slice(0, 6).join('、')}`);
  }
  if (typeof state.note === 'string' && state.note.trim()) {
    parts.push(`备注：${state.note.trim().slice(0, 120)}`);
  }
  return parts.join('\n');
}

export async function activate(api) {
  const localStateFile = api.dataDir ? path.join(api.dataDir, 'live-state.json') : null;
  let memoryState = null;

  function readJsonObject(filePath, label) {
    const info = statSync(filePath);
    if (!info.isFile()) throw new Error(`${label}不是普通文件`);
    if (info.size > MAX_STATE_FILE_BYTES) throw new Error(`${label}超过 1 MiB 大小限制`);
    const parsed = JSON.parse(readFileSync(filePath, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error(`${label}内容必须是 JSON 对象`);
    }
    return parsed;
  }

  function loadState() {
    const cfg = api.config.get();
    const external = typeof cfg.stateFile === 'string' ? cfg.stateFile.trim() : '';
    if (external && existsSync(external)) {
      try {
        return { source: 'external', state: readJsonObject(external, '外部战况文件') };
      } catch (error) {
        api.warn(`读取外部战况文件失败：${error?.message ?? error}`);
      }
    }
    if (memoryState) return { source: 'demo', state: memoryState };
    if (localStateFile && existsSync(localStateFile)) {
      try {
        const parsed = readJsonObject(localStateFile, '本地演示战况文件');
        memoryState = parsed;
        return { source: 'demo', state: parsed };
      } catch (error) {
        api.warn(`本地演示战况文件损坏，已忽略：${error?.message ?? error}`);
      }
    }
    return { source: 'none', state: null };
  }

  async function saveDemoState(patch = {}) {
    const next = {
      ...DEFAULT_DEMO_STATE,
      ...(patch && typeof patch === 'object' && !Array.isArray(patch) ? patch : {}),
      updatedAt: new Date().toISOString(),
    };
    memoryState = next;
    if (localStateFile) {
      const tmp = `${localStateFile}.${randomUUID()}.tmp`;
      writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf8');
      renameSync(tmp, localStateFile);
    }
    api.emit('sts2.state.updated', { floor: next.floor, encounter: next.encounter, isBoss: next.isBoss === true });
    const cfg = api.config.get();
    if (cfg.proactiveBossAlert === true && next.isBoss === true) {
      await api.proactive.emitSignal({
        kind: 'sts2-boss',
        summary: `杀戮尖塔遇到 Boss：${next.encounter}（${next.character} ${next.hp}/${next.maxHp} HP）`,
        priority: 'low',
        dedupeKey: `sts2-boss:${next.act}:${next.floor}:${next.encounter}`,
      });
    }
    return next;
  }

  function clearDemoState() {
    memoryState = null;
    if (localStateFile && existsSync(localStateFile)) {
      try { unlinkSync(localStateFile); } catch {}
    }
    api.emit('sts2.state.cleared', {});
  }

  api.registerRoute('GET', '/status', (_req, _res, { json }) => {
    const cfg = api.config.get();
    const { source, state } = loadState();
    json(200, {
      ok: true,
      extension: 'sts2',
      template: true,
      source,
      injectContext: cfg.injectContext !== false,
      summary: formatStateSummary(state),
      state,
    });
  });

  api.registerRoute('POST', '/mock-state', async (req, _res, { json }) => {
    const patch = await readRequestJson(req);
    const saved = await saveDemoState(patch);
    json(200, { ok: true, state: saved, summary: formatStateSummary(saved) });
  });

  api.registerRoute('POST', '/clear-state', (_req, _res, { json }) => {
    clearDemoState();
    json(200, { ok: true, cleared: true });
  });

  api.registerTool({
    name: 'ext_sts2_status',
    description: '查询当前杀戮尖塔联动扩展的实时战况摘要（楼层、血量、金币、遗物与遭遇）；未连接真实游戏时返回模板提示。',
    parameters: {
      type: 'object',
      properties: {
        includeRaw: { type: 'boolean', description: '是否附带原始战况字段' },
      },
      additionalProperties: false,
    },
    scopes: ['owner-private', 'desktop'],
    async execute(args = {}) {
      const { source, state } = loadState();
      if (!state) {
        return {
          ok: true,
          connected: false,
          source: 'none',
          text: '当前尚未检测到杀戮尖塔实时战况（可在扩展中心写入演示战况，或配置外部战况 JSON 文件路径）。',
        };
      }
      const summary = formatStateSummary(state);
      return {
        ok: true,
        connected: true,
        source,
        text: summary,
        ...(args.includeRaw === true ? { state } : {}),
      };
    },
  });

  api.registerContextProvider({
    id: 'sts2-live-run',
    title: '杀戮尖塔战况',
    scopes: ['owner-private', 'desktop'],
    maxChars: 360,
    timeoutMs: 500,
    provide() {
      const cfg = api.config.get();
      if (cfg.injectContext === false) return '';
      const { state } = loadState();
      if (!state) return '';
      const summary = formatStateSummary(state);
      const limit = Math.max(80, Math.min(600, Number(cfg.maxChars) || 320));
      return summary.length > limit ? summary.slice(0, limit - 1) + '…' : summary;
    },
  });

  api.registerPanel({
    id: 'sts2-dashboard',
    mode: 'declarative',
    title: '杀戮尖塔联动面板（模板）',
    description: '验证声明式卡片、局部路由、动态工具与实时上下文热启停；不会启动游戏进程。',
    cards: [
      { id: 'state-source', title: '战况来源', field: 'sourceLabel' },
      { id: 'summary', title: '当前战况摘要', field: 'summaryText' },
    ],
    actions: [
      { id: 'write-demo', label: '写入演示战况', description: '写入一条 Boss 战模拟战况供工具与实时上下文读取', primary: true },
      { id: 'clear-demo', label: '清除演示战况', description: '清空本地演示战况，对话中将不再注入' },
    ],
    getData() {
      const cfg = api.config.get();
      const { source, state } = loadState();
      return {
        source,
        sourceLabel: source === 'external' ? '外部 JSON 文件' : source === 'demo' ? '本地演示战况' : '暂无战况（空载）',
        summaryText: formatStateSummary(state) || '当前无活跃战况；点击下方「写入演示战况」可立即测试上下文注入与工具读取。',
        injectContext: cfg.injectContext !== false,
        updatedAt: state?.updatedAt ?? null,
      };
    },
    async onAction(actionId, payload) {
      if (actionId === 'write-demo') {
        const saved = await saveDemoState(payload);
        return { ok: true, message: `已写入演示战况：${saved.character} · ${saved.encounter}` };
      }
      if (actionId === 'clear-demo') {
        clearDemoState();
        return { ok: true, message: '已清除演示战况' };
      }
      throw new Error(`未知 sts2 面板动作：${actionId}`);
    },
  });

  api.log('sts2 模板扩展已激活（仅联动演示，不启动游戏进程）');
  return () => {
    memoryState = null;
  };
}

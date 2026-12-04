// UI-A 离线渲染核对：不连真实后端、不启动 worker、不发任何微信动作。
// 用最小 React 垫片渲染面板，检查分区、状态文案与空态是否按 HANDOFF §11 的契约出现。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_BILI_BRIDGE, DEFAULT_PROACTIVE, DEFAULT_WEB_SEARCH } from '../src/host/config-schema.js';

const project = fileURLToPath(new URL('../', import.meta.url));
const source = readFileSync(path.join(project, 'src/client/index.js'), 'utf8');

// 最小 React 垫片：组件都是纯函数，hooks 只需返回稳定值。
// __seed 只按「第几个 useState」喂初值，不受 useRef/useEffect/useCallback 干扰，
// 所以断言只关心数据形状，不关心 hook 的混排顺序。
function makeReact() {
  let hookIndex = 0;
  let stateIndex = 0;
  let seeded = [];
  const React = {
    createElement(type, props, ...children) {
      return { type, props: props ?? {}, children: children.flat() };
    },
    useState(initial) {
      hookIndex++;
      const i = stateIndex++;
      const value = seeded[i] !== undefined ? seeded[i] : (typeof initial === 'function' ? initial() : initial);
      return [value, () => {}];
    },
    useEffect() { hookIndex++; },
    useRef(initial) { hookIndex++; return { current: initial }; },
    useCallback(fn) { hookIndex++; return fn; },
    __seed(values) { hookIndex = 0; stateIndex = 0; seeded = values ?? []; },
  };
  return React;
}

// 执行 client 源码，抓出 factory，再通过假的 ctx 拿到注册进 main slot 的组件。
function loadPanel(data) {
  const React = makeReact();
  let entry = null;
  const win = { __ModuleLoader__: { load(value) { entry = value; } } };
  const doc = {
    createElement: () => ({ dataset: {}, textContent: '', remove() {} }),
    head: { append() {} },
  };
  const fn = new Function('window', 'document', 'setInterval', 'clearInterval', 'fetch', 'AbortController', 'React', 'require', source);
  fn(win, doc, () => 0, () => {}, async () => ({ ok: true, json: async () => data }), AbortController, React, () => React);

  const exported = entry.factory(() => React);
  let Panel = null;
  let Sidebar = null;
  const ctx = {
    uiWorkspace: { openSession() {} },
    slots: {
      inject(_name, fn2) { fn2(); },
      register(options, component) {
        if (options.name === 'main') Panel = component;
        if (options.name === 'sidebar.panellist') Sidebar = component;
        return () => {};
      },
    },
  };
  exported.apply(ctx);
  if (!Panel) throw new Error('没有注册 main slot 组件');
  return { Panel, Sidebar, React };
}

function render(node) {
  if (node == null || node === false || node === true) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(render).join('');
  if (typeof node.type === 'function') return render(node.type({ ...node.props, children: node.children }));
  // 表单控件的当前值不是子节点，单独展开，方便断言「填进去的数字」。
  if (node.type === 'input') return String(node.props.value ?? '');
  const kids = [node.props.children, ...node.children].flat().filter(x => x != null && x !== false);
  return kids.map(render).join('');
}

function renderPanel(data, tab = 'overview', extra = {}) {
  const { Panel, React } = loadPanel(data);
  // Panel 的 useState 顺序：data, connectionError, actionError, busy, tab, query, items, backupFolder
  // 之后进 Settings 才继续：visionDraft, gateDraft。种子只对 useState 计数，effect/ref 不占位。
  React.__seed([data, '', '', '', tab, '', null, '', extra.visionDraft ?? null, extra.gateDraft ?? null]);
  return render(Panel({ uiWorkspace: { openSession() {} } }));
}

test('独立 B 站页展示公开查阅、反向兴趣、对齐状态和主动触达', () => {
  const html = renderPanel({ ...fixture,
    peers: [{ chatType: 'private', chatId: 'fixture-private-person', name: '合成私聊选择项' },
      { chatType: 'group', chatId: 'fixture-group', name: '合成群', members: { 'fixture-member': '合成群成员选择项' } }],
    capabilities: { proactive: DEFAULT_PROACTIVE, biliBridge: { ...DEFAULT_BILI_BRIDGE, interestSyncIntervalSec: 321, interestMaxItems: 17 } },
    bili: { interests: { enabled: true, synced: [{ id: 'synthetic-sync', topic: '植物画', source: 'memory' }],
      manual: [{ id: 'synthetic-manual', topic: '天文摄影' }], blocked: ['科幻动画'], syncState: 'synced',
      biliWritten: true, biliPreview: '- 植物画' },
    alignments: { count: 1, enabled: true, corrupted: true, syncState: 'corrupted', links: [{ id: 'synthetic-alignment', wechatId: 'fixture-private-person',
      wechatName: '合成私聊备注', biliMid: '00001', biliName: '合成公开昵称', label: '星图友人', isOwner: true }] } },
  }, 'bili');
  for (const label of ['B 站见闻（按需查阅）', 'B 站推送与主动找主人', 'B 站反向脱敏兴趣与跨平台身份对齐',
    '允许从主人非敏感私聊记忆提取公开兴趣', '查看 B 站会看到的内容', '备份故障文件并重置', '本地状态损坏', '已同步', '- 植物画',
    '自动同步公开兴趣', '启用跨平台身份对齐', '兴趣同步间隔',
    '同步兴趣上限', '321', '17', '仅提取抽象公开兴趣', '植物画（记忆）', '天文摄影', '科幻动画', '添加公开兴趣', '立即同步',
    '清空兴趣', '移除', '屏蔽', '恢复', '合成私聊选择项', '合成群成员选择项', '合成公开昵称', '合成私聊备注',
    '星图友人', '00001', '设为主人', '保存并同步', '编辑', '同步对齐文件']) assert.ok(html.includes(label), label);
});

const fixture = {
  version: '0.3.0-dev.41',
  state: 'ready',
  stateSince: 1794000000000,
  lastProblem: null,
  memoryEnabled: true,
  peers: [{ name: '测试主人', chatType: 'private' }, { name: '测试群', chatType: 'group' }],
  health: {
    at: 1794000005000, lastReadOkAt: 1794000004000, lastReadOkAgeSec: 4,
    lastReadFailureCode: null, consecutiveReadFailures: 0, readAttempts: 120,
    backlog: { inboundOpen: 0, outboundOpen: 0, oldestInboundAgeSec: null, oldestOutboundAgeSec: null },
    worker: { alive: true, pid: 1234, uptimeSec: 600 },
    owner: { held: true },
  },
  build: {
    loaded: { version: '0.3.0-dev.41' }, disk: { version: '0.3.0-dev.41' },
    packageMatches: true, transportMatches: true, media: { enabled: true, keyReady: true },
  },
  vision: { enabled: true, model: 'qwen3.8-flash', maxPerTurn: 3, cacheMinutes: 10, screenshotChars: 600, stats: { calls: 2, ok: 2, failed: 0, lastMs: 1200 } },
  deliveries: [{ id: 'a1', sentAt: 1794000003000, chatType: 'private', inbound: 'outbox-created', outbound: ['confirmed'] }],
  conversations: [{ session_id: 'session-1e010e8d-0f6f-4b91-943d-02c67e75a761' }],
  memories: [{ status: 'active', count: 3 }],
  inbound: [], outbound: [], dispatcher: { rebinds: [] },
};

test('UI-A：面板渲染出五个分区和关键状态文案', () => {
  const html = renderPanel(fixture);
  for (const label of ['总览', '会话', '记忆', '成长', '设置与诊断']) {
    assert.ok(html.includes(label), '缺少分区：' + label);
  }
  assert.ok(html.includes('运行中'), '应显示运行状态');
  assert.ok(html.includes('暂停'), '运行中时应给出暂停主操作');
  assert.ok(html.includes('测试主人'), '应列出已启用会话');
  assert.ok(html.includes('测试群'));
});

test('UI-A：未配置与空记录分别说明原因，不显示成 0', () => {
  const empty = {
    ...fixture, peers: [], deliveries: [], conversations: [], memories: [],
    state: 'disabled', memoryEnabled: false, health: null,
  };
  const overview = renderPanel(empty);
  // dev.63 起范围是「自动发现的全部聊天」，空态说的是没发现到聊天，而不是没启用。
  assert.ok(overview.includes('还没有发现任何聊天'), '空范围要有说明');
  assert.ok(overview.includes('还没有投递记录'), '空投递要有说明');
  const memory = renderPanel(empty, 'memory');
  assert.ok(memory.includes('长期记忆还没有开启'), '未开启记忆要有说明');
});

test('UI-A：unknown 显示为「发送结果待核对」，不是失败', () => {
  const withUnknown = { ...fixture, deliveries: [{ id: 'u1', sentAt: 1794000003000, chatType: 'group', inbound: 'outbox-created', outbound: ['unknown'] }] };
  const html = renderPanel(withUnknown);
  assert.ok(html.includes('发送结果待核对'), 'unknown 要有专门文案');
  assert.ok(!html.includes('>失败<'), 'unknown 不能被叫作失败');
});

test('UI-A：需要处理时显示人话原因，而不是只报错误码', () => {
  const blocked = { ...fixture, lastProblem: { code: 'blocked:source-changed', at: 1794000009000 } };
  const html = renderPanel(blocked);
  assert.ok(html.includes('需要处理'), '应有需要处理区块');
  assert.ok(html.includes('原消息已撤回或被改'), '应给出人话原因');
  assert.ok(!html.includes('blocked:source-changed'), '不把原始错误码怼到界面上');
});

test('UI-A：页首和状态卡显示读取与容量状态', () => {
  for (const [state, label] of [
    ['source-unavailable', '消息读取暂不可用'],
    ['queue-capacity', '入站队列已满'],
    ['storage-capacity', '缓存空间已满'],
  ]) {
    const html = renderPanel({ ...fixture, state });
    assert.equal(html.split(label).length - 1, 2);
    assert.doesNotMatch(html, /未知状态|正在读取/);
  }
});

test('UI-A：阻挡状态在页首和状态卡显示，并说明具体原因', () => {
  for (const [state, explanation] of [
    ['blocked:RuntimeError:host-protocol-rejected-request:-HTTP-409', '桥接同步暂时受阻'],
    ['blocked:ValueError:source-observation-identity-conflict', '消息观察记录冲突，已暂停推进'],
    ['blocked:ValueError:invalid-fixture', '内部数据校验异常'],
  ]) {
    const html = renderPanel({ ...fixture, state, lastProblem: { code: state, at: 1794000009000 } });
    assert.equal(html.split('当前操作被阻挡').length - 1, 2);
    assert.ok(html.includes(`需要处理：${explanation}`));
    assert.ok(!html.includes(state));
  }
});

test('UI-A：不提供一键全部重发', () => {
  const html = renderPanel({ ...fixture, outbound: [{ status: 'failed', count: 2 }] });
  assert.ok(!/全部重发|一键重发|重新发送全部/.test(html), '不允许出现一键重发入口');
});

// dev.48：微信库读取每 20—40 秒会有一次瞬时失败（WAL 尾部不完整），下一轮自愈。
// 以前面板会因为 lastProblem 有时间戳就常驻一条假黄字，这里锁住「已自愈就不算需要处理」。
test('UI-A：瞬时读取失败已自愈时不再常驻黄字，改成一行普通说明', () => {
  const healed = {
    ...fixture,
    lastProblem: { code: 'source-unavailable', at: 1794000009000 },
    health: { ...fixture.health, consecutiveReadFailures: 0 },
  };
  const html = renderPanel(healed);
  assert.ok(!html.includes('需要处理'), '已自愈时不应再出现需要处理');
  assert.ok(html.includes('最近一次异常已自行恢复'), '应保留一行可核对的说明');
  assert.ok(html.includes('消息读取暂不可用'), '仍要说清是什么异常');
});

test('UI-A：读取确实连续失败时才显示需要处理', () => {
  const stuck = {
    ...fixture,
    lastProblem: { code: 'source-unavailable', at: 1794000009000 },
    health: { ...fixture.health, consecutiveReadFailures: 3 },
  };
  const html = renderPanel(stuck);
  assert.ok(html.includes('需要处理'), '连续失败仍要提示');
});

test('UI-A：群聊接话设置卡片能渲染出全部可调项', () => {
  const withGate = {
    ...fixture,
    dispatcher: { rebinds: [], groupChat: { enabled: true, engagedMinutes: 6, freeChatChance: 0.08, cooldownSec: 30, maxRepliesPerMinute: 3, maxRepliesPerTenMinutes: 8, maxRepliesPerHour: 40, quiet: false } },
  };
  const draft = { enabled: true, freeChatChance: 8, engagedMinutes: 6, cooldownSec: 30, maxRepliesPerMinute: 3, maxRepliesPerTenMinutes: 8, maxRepliesPerHour: 40, quiet: false };
  const html = renderPanel(withGate, 'settings', { gateDraft: draft });
  for (const label of ['群聊接话', '启用群聊接话', '主动接话概率', '互动窗口', '每分钟最多', '十分钟', '每小时', '群静默', '保存群聊设置']) {
    assert.ok(html.includes(label), '缺少设置项：' + label);
  }
  assert.ok(html.includes('8'), '概率应按百分比显示');
});

test('UI-A：dev.79 的当下感与两段式闸门在设置卡片里可调', () => {
  const withGate = {
    ...fixture,
    dispatcher: { rebinds: [], groupChat: { enabled: true, engagedMinutes: 6, freeChatChance: 0.08, cooldownSec: 30, maxRepliesPerMinute: 3, maxRepliesPerTenMinutes: 8, maxRepliesPerHour: 40, quiet: false, lifeState: true, wakeJudge: { mode: 'rules+model', minChars: 4, maxChars: 80, minIntervalSec: 90, maxPerHourPerChat: 8, timeoutMs: 8000 } } },
  };
  const draft = { enabled: true, freeChatChance: 8, engagedMinutes: 6, cooldownSec: 30, maxRepliesPerMinute: 3, maxRepliesPerTenMinutes: 8, maxRepliesPerHour: 40, quiet: false,
    lifeState: true, wakeJudgeMode: 'rules+model', wakeJudgeMinChars: 4, wakeJudgeMaxChars: 80, wakeJudgeMinIntervalSec: 90, wakeJudgeMaxPerHour: 8 };
  const html = renderPanel(withGate, 'settings', { gateDraft: draft });
  for (const label of ['带「现在/心情/在干嘛」', '接话判断', '只看规则', '规则粗筛 + 模型判断', '模型只看', '才再问', '每小时最多问']) {
    assert.ok(html.includes(label), '缺少 dev.79 设置项：' + label);
  }
  assert.ok(html.includes('问不出来就当不接'), '要说清模型判断失败时的降级方向');
});

test('UI-A：群聊接话关闭时能力卡片写「只认真实 @」', () => {
  const off = { ...fixture, dispatcher: { rebinds: [], groupChat: { enabled: false, engagedMinutes: 6, freeChatChance: 0, cooldownSec: 0, maxRepliesPerMinute: 3, maxRepliesPerTenMinutes: 8, maxRepliesPerHour: 40, quiet: false } } };
  const html = renderPanel(off, 'settings', { gateDraft: { enabled: false, freeChatChance: 0, engagedMinutes: 6, cooldownSec: 0, maxRepliesPerMinute: 3, maxRepliesPerTenMinutes: 8, maxRepliesPerHour: 40, quiet: false } });
  assert.ok(html.includes('已启用（只认真实 @）'), '关闭闸门时能力描述应回到只认真实 @');
});

test('UI-A：会话页能看到群里接话的最近判断，且不含群消息正文', () => {
  const withState = {
    ...fixture,
    dispatcher: {
      rebinds: [],
      groupChat: { enabled: true, engagedMinutes: 6, freeChatChance: 0.08, cooldownSec: 0, maxRepliesPerMinute: 3, maxRepliesPerTenMinutes: 8, maxRepliesPerHour: 40, quiet: false },
      groupChatState: { '123@chatroom': { name: '测试群', lastReason: 'quota-minute', repliesLastHour: 3, engaged: false, buffered: 12 } },
    },
  };
  const html = renderPanel(withState, 'sessions');
  assert.ok(html.includes('群里接话的最近判断'), '会话页应有判断卡片');
  assert.ok(html.includes('超出每分钟上限'), '判断原因要翻成人话');
  assert.ok(html.includes('测试群'), '要显示群名');
});

// dev.63：一个微信聊天一个 DSH 会话。会话页必须把「登记了哪些聊天」和
// 「每个聊天的会话」摆在一起，并且能逐条开关回应、能一键重建。
test('UI-A：会话页按聊天列出会话，标出不回应的那些并给打开入口', () => {
  const withChats = {
    ...fixture,
    peers: [
      { chatId: 'wxid_a', name: '测试主人', chatType: 'private', focusPolicy: 'foreground-allowed', replying: true, sessionId: 'session-a' },
      { chatId: '123@chatroom', name: '汽修二班交流群', chatType: 'group', focusPolicy: 'background-only', groupMode: 'regular', replying: false, sessionId: null },
    ],
    conversations: [{ session_id: 'session-a', chat_id: 'wxid_a', chat_type: 'private' }],
    dispatcher: { rebinds: [], registry: { enabled: true, total: 2, replying: 1 }, groupChat: { enabled: false, engagedMinutes: 6, freeChatChance: 0, cooldownSec: 0, maxRepliesPerMinute: 3, maxRepliesPerTenMinutes: 8, maxRepliesPerHour: 40, quiet: false } },
  };
  const html = renderPanel(withChats, 'sessions');
  for (const label of ['全部聊天', '测试主人', '汽修二班交流群', '打开会话', '会话待建立', '关闭回应', '打开接话', '自动发现已开启']) {
    assert.ok(html.includes(label), '会话页缺少：' + label);
  }
  assert.ok(html.includes('不回应（只记录）'), '关掉的聊天要明确写不回应而不是「所有消息」');
  assert.ok(html.includes('共登记 2 个聊天，其中 1 个会回应'), '要给出登记规模');
  assert.ok(html.includes('清空并重建全部会话'), '要提供重建入口');
});

test('UI-A：没有自动发现时说明只监听配置里的聊天', () => {
  const html = renderPanel({ ...fixture, dispatcher: { rebinds: [], registry: { enabled: false } } }, 'sessions');
  assert.ok(html.includes('没有自动发现'), '要说明没开自动发现');
});

test('UI-A：成长页说明依据、候选与隔离边界', () => {
  const data = { ...fixture, memory: { growth: { stages: [{ stage: 'stable', count: 2 }, { stage: 'candidate', count: 1 }] } } };
  const html = renderPanel(data, 'growth');
  for (const label of ['羽羽自己的成长', '兴趣、观点、性情和说话习惯', '还在积累经历', '她形成了什么', '稳定习惯', '初步印象', '她不会用成长记事改写姓名', '私聊记事也不会出现在群里']) {
    assert.ok(html.includes(label), '成长页缺少：' + label);
  }
});

test('UI-A：日记页可以选择双本和安排每日写作', () => {
  const html = renderPanel(fixture, 'diary');
  for (const label of ['羽羽的日记','公开本','私密本','每日写作时间','00:05','补写最近 7 天']) assert.ok(html.includes(label),label);
});

test('UI-A：总览渲染运行诊断与遥测卡，设置页渲染自然对话与分层过滤且不破坏既有 hooks', () => {
  const rich = {
    ...fixture,
    dispatcher: { ...fixture.dispatcher, privateToolReplies: true },
    telemetry: {
      windowHours: 24,
      wakes: { total: 10, private: 6, group: 4, direct: 8, soft: 2 },
      outcomes: { enqueued: 9, confirmed: 8, sent: 8, bubbles: 15, skipped: 1, closed: 2, dived: 0, failed: 1, fallbackPlainText: 0 },
      localFilter: { evaluated: 12, wouldDrop: 3, dropped: 2, dryRun: 1 },
      turnLatencyMs: { count: 10, p50: 760, p90: 1500, max: 1900 },
      latencyMs: { count: 9, p50: 1100, p90: 2400, max: 3100 },
      recentFailures: [{ at: 1794000008000, chatType: 'private', stage: 'claim', code: 'memory-boundary-check-failed', hint: '请核对策略' }],
    },
    capabilities: {
      privateChat: { toolReplies: true },
      closure: { enabled: true, requireNoOpenQuestion: true },
      groupPolicy: { enabled: true, smallGroupMaxMembers: 8, activeMessagesPer10Min: 12 },
      localFilter: { enabled: true, dryRun: false },
      memorySharing: { ownerUnified: true, ownerRecentBridge: true, ownerRecentHours: 4, ownerRecentItems: 4, trustedChats: ['123@chatroom'] },
    },
  };
  const overviewHtml = renderPanel(rich, 'overview');
  for (const label of ['运行诊断与遥测', '工具化多气泡 + 自然收尾', '生成耗时', 'P50 760ms', '投递耗时', 'P50 1100ms', '近24小时回复', '已确认送达 8 条', '待发入队 9 轮（15 气泡）', '请核对策略']) {
    assert.ok(overviewHtml.includes(label), '总览诊断卡缺少：' + label);
  }
  assert.ok(!/全部重发|一键重发|重新发送全部/.test(overviewHtml));

  const settingsHtml = renderPanel(rich, 'settings');
  for (const label of ['自然对话与分层过滤', '私聊工具化自然对话', '允许自然收尾', '群分层', '本地水贴漏斗', '保存对话策略', '跨端统一记忆', '主人域全通', '跨端近期动态桥接', '保存统一记忆设置']) {
    assert.ok(settingsHtml.includes(label), '设置页自然对话或统一记忆卡缺少：' + label);
  }

  const sessionsRich = {
    ...rich,
    peers: [
      { chatId: 'owner_wx', name: '主人私聊', chatType: 'private', focusPolicy: 'background-only', isMaster: true, replying: true, sessionId: 's-owner' },
      { chatId: '123@chatroom', name: '熟人小群', chatType: 'group', focusPolicy: 'background-only', groupMode: 'regular', isMaster: false, replying: true, sessionId: 's-trusted' },
      { chatId: '456@chatroom', name: '普通路人群', chatType: 'group', focusPolicy: 'background-only', groupMode: 'regular', isMaster: false, replying: true, sessionId: 's-normal' },
    ],
  };
  const sessionsHtml = renderPanel(sessionsRich, 'sessions');
  for (const label of ['记忆共享', '主人域全通', '关闭全通', '信任全通']) {
    assert.ok(sessionsHtml.includes(label), '会话页记忆共享列缺少：' + label);
  }
  assert.ok(sessionsHtml.includes('主人近期桥接'), '已信任群未开桥接时应显示「主人近期桥接」二级按钮');

  // 3.3.3 UI：已开启 trustedRecentBridgeChats 的群展示「关闭近期桥接」与设置页模式选择器；普通群与私聊不出桥接按钮
  const bridgeRich = {
    ...sessionsRich,
    peers: [
      ...sessionsRich.peers,
      { chatId: '789@chatroom', name: '关闭中群', chatType: 'group', focusPolicy: 'background-only', groupMode: 'regular', isMaster: false, replying: true, sessionId: 's-g2' },
    ],
    capabilities: {
      ...rich.capabilities,
      memorySharing: {
        ownerUnified: true,
        ownerRecentBridge: true,
        ownerRecentHours: 4,
        ownerRecentItems: 4,
        trustedChats: ['123@chatroom'],
        trustedRecentBridgeChats: ['123@chatroom'],
        trustedRecentBridgeMode: 'overlap-only',
      },
    },
  };
  const bridgeSettingsHtml = renderPanel(bridgeRich, 'settings');
  assert.ok(bridgeSettingsHtml.includes('已信任群内主人在场近期桥接策略'));
  assert.ok(bridgeSettingsHtml.includes('其中开启主人在场近期桥接（1 群）：熟人小群'));
  const bridgeSessionsHtml = renderPanel(bridgeRich, 'sessions');
  assert.ok(bridgeSessionsHtml.includes('关闭近期桥接'));
  assert.ok(!bridgeSessionsHtml.includes('主人近期桥接'), '关闭中群不是信任群，不得出现近期桥接按钮');

  // Bug 7 (3.2.6): 关闭主人域全通但仍保留信任会话时，绝不能误报「仅本会话」
  const partialTrusted = {
    ...sessionsRich,
    capabilities: {
      ...rich.capabilities,
      memorySharing: { ownerUnified: false, ownerRecentBridge: false, ownerRecentHours: 4, ownerRecentItems: 4, trustedChats: ['123@chatroom'] },
    },
  };
  const partialSessions = renderPanel(partialTrusted, 'sessions');
  assert.ok(partialSessions.includes('主人域关闭（另有 1 个信任会话可读）'), '应提示另有信任会话可读');
  assert.ok(!partialSessions.includes('仅本会话'), '存在信任会话时不应显示仅本会话');
  const partialSettings = renderPanel(partialTrusted, 'settings');
  assert.ok(partialSettings.includes('已信任会话（1）：熟人小群'), '设置页应列出已信任会话名称');
  assert.ok(partialSettings.includes('上面列出的已信任会话仍可读取主人非敏感长期记忆'), '设置页应说明关闭主人域全通后的信任会话范围');

  const fullyIsolated = {
    ...sessionsRich,
    capabilities: {
      ...rich.capabilities,
      memorySharing: { ownerUnified: false, ownerRecentBridge: false, ownerRecentHours: 4, ownerRecentItems: 4, trustedChats: [] },
    },
  };
  assert.ok(renderPanel(fullyIsolated, 'sessions').includes('仅本会话'), '零信任会话且关闭主人域时才应显示仅本会话');
});

test('UI-B：侧栏使用统一线性 SVG 图标、顶部渲染嵌入头像，六个分区与筛选控件完整可用', () => {
  const { Panel, Sidebar, React } = loadPanel(fixture);
  assert.ok(Sidebar, '应注册 sidebar.panellist 组件');
  const findNodes = (node, pred, out = []) => {
    if (!node || typeof node !== 'object') return out;
    if (Array.isArray(node)) { for (const child of node) findNodes(child, pred, out); return out; }
    if (typeof node.type === 'function') {
      return findNodes(node.type({ ...node.props, children: node.children }), pred, out);
    }
    if (pred(node)) out.push(node);
    const kids = [node.props?.children, ...(node.children ?? [])].flat();
    for (const child of kids) findNodes(child, pred, out);
    return out;
  };

  const sideTree = Sidebar();
  const sideSvgs = findNodes(sideTree, n => n.type === 'svg');
  assert.equal(sideSvgs.length, 1, '侧栏入口应渲染统一的 SVG 图标而非单字');
  assert.equal(render(sideTree), '', '侧栏图标插槽不应回退为纯文字');

  React.__seed([fixture, '', '', '', 'overview', '', null, '']);
  const panelTree = Panel({ uiWorkspace: { openSession() {} } });
  const imgs = findNodes(panelTree, n => n.type === 'img');
  assert.ok(imgs.some(img => String(img.props?.src ?? '').startsWith('data:image/webp;base64,')), '顶部应渲染内嵌 WebP 羽羽头像');
  const tabSvgs = findNodes(panelTree, n => n.type === 'svg');
  assert.ok(tabSvgs.length >= 6, '面板分区与卡片应使用统一 SVG 图标');

  for (const tab of ['overview', 'sessions', 'memory', 'growth', 'diary', 'settings']) {
    const html = renderPanel(fixture, tab);
    assert.ok(html.includes('羽羽'), `${tab} 分区应正常渲染`);
  }

  React.__seed([fixture, '', '', '', 'diary', '', null, '']);
  const diaryTree = Panel({ uiWorkspace: { openSession() {} } });
  const diaryToggleButtons = findNodes(diaryTree, n => n.type === 'button' && n.props && 'aria-pressed' in n.props);
  assert.equal(diaryToggleButtons.length, 2, '日记页应暴露公开本/私密本分段切换按钮');

  const sessionsHtml = renderPanel(fixture, 'sessions');
  for (const label of ['回应中', '记忆共享', '自动发现已开启', '白名单模式']) {
    // 任意其一发现状态存在，筛选胶囊全部存在
    if (label === '回应中' || label === '记忆共享') assert.ok(sessionsHtml.includes(label));
  }
  React.__seed([fixture, '', '', '', 'sessions', '', null, '']);
  const sessionsTree = Panel({ uiWorkspace: { openSession() {} } });
  const searchInput = findNodes(sessionsTree, n => n.type === 'input' && n.props?.['aria-label'] === '筛选会话');
  assert.equal(searchInput.length, 1, '会话页应包含搜索筛选框');
});

test('UI-C：日记页渲染写作时机选择、重写、双本补写入口与详细报错', () => {
  const { Panel, React } = loadPanel(fixture);
  const retryView = {
    date: '2026-11-24',
    latest: '2026-11-25',
    time: '23:05',
    mode: 'after-midnight',
    books: [
      { book: 'public', status: 'empty' },
      {
        book: 'private',
        status: 'retry',
        errorCode: 'model-INVALID_REQUEST',
        errorDetail: 'deepseek-account/deepseek-flash: INVALID_REQUEST - invalid sessionId',
        autoRetryPaused: true,
      },
    ],
    retryableDates: [
      {
        date: '2026-11-24',
        book: 'private',
        status: 'retry',
        errorCode: 'model-INVALID_REQUEST',
        errorDetail: 'deepseek-account/deepseek-flash: INVALID_REQUEST - invalid sessionId',
        autoRetryPaused: true,
      },
    ],
  };
  React.__seed([fixture, '', '', '', 'diary', '', null, '', '2026-11-24', 'private', retryView, null, '', '', false, null, '']);
  const retryHtml = render(Panel({ uiWorkspace: { openSession() {} } }));
  for (const label of [
    '自动重试已暂停',
    'model-INVALID_REQUEST',
    'invalid sessionId',
    '补写这一本',
    '一键补写两本',
    '凌晨写昨天',
    '当晚写当天',
    '保存设置',
  ]) {
    assert.ok(retryHtml.includes(label), '日记重试/补写态缺少：' + label);
  }

  const readyView = {
    date: '2026-11-24',
    latest: '2026-11-25',
    time: '23:05',
    mode: 'same-day',
    books: [
      { book: 'public', status: 'ready', title: '吹了晚风', body: '散了会儿步。' },
      { book: 'private', status: 'ready', title: '改好日记了', body: '今晚总算写出来了。' },
    ],
    retryableDates: [],
  };
  React.__seed([fixture, '', '', '', 'diary', '', null, '', '2026-11-24', 'public', readyView, null, '', '', false, null, '']);
  const readyHtml = render(Panel({ uiWorkspace: { openSession() {} } }));
  for (const label of ['吹了晚风', '复制公开本', '重新生成']) {
    assert.ok(readyHtml.includes(label), '日记就绪态缺少：' + label);
  }
  assert.ok(!readyHtml.includes('会等到次日晚上才补写前一天'), '当晚写当天模式不应提示凌晨模式警告');
});

test('UI-D（3.2.16）：静态与交互回归——成长草稿保留/服务端筛选分页、记忆搜索与真实迁移、日记重检、共享范围查看及窄屏总览顺序', async () => {
  // 1. 静态渲染核对：Fix 3 日记计划时间重检文案 & Fix 6 隐藏硬编码 168 / 仅在有真实迁移记录时渲染
  const noMigrationMem = renderPanel({ ...fixture, memoryEnabled: false }, 'memory');
  assert.ok(!noMigrationMem.includes('168'), '关闭记忆时绝不能再宣称 168 条旧事实');
  assert.ok(!noMigrationMem.includes('旧资料审核'), '没有迁移记录时隐藏旧资料审核卡');

  const withRealMigration = renderPanel({
    ...fixture,
    memory: {
      growth: { stages: [] },
      people: { count: 1, notes: 2 },
      diagnostics: { legacyMigration: { batches: 1, latestBatchId: 'batch-real-1', total: 12, categories: { invalidated: 8, pending: 4, unmapped: 0 } } },
    },
  }, 'memory');
  assert.ok(withRealMigration.includes('旧资料审核') && withRealMigration.includes('12 条旧资料') && withRealMigration.includes('8 条作废'));
  assert.ok(!withRealMigration.includes('168'), '有真实记录时应使用实时统计而非写死 168');

  const { Panel: DiaryPanel, React: DiaryReact } = loadPanel(fixture);
  const preScheduleView = {
    date: '2026-11-28',
    latest: '2026-11-28',
    time: '23:05',
    mode: 'same-day',
    books: [
      { book: 'public', status: 'empty', recheckAt: Date.parse('2026-11-28T23:05:00+08:00') },
      { book: 'private', status: 'empty', recheckAt: Date.parse('2026-11-28T23:05:00+08:00') },
    ],
    retryableDates: [],
  };
  DiaryReact.__seed([fixture, '', '', '', 'diary', '', null, '', '2026-11-28', 'private', preScheduleView, null, '', '', false, null, '']);
  const diaryEmptyHtml = render(DiaryPanel({ uiWorkspace: { openSession() {} } }));
  assert.ok(diaryEmptyHtml.includes('会自动再检查一次'), '计划时间前的空日记应提示到点自动复检');

  // 2. Design 2：总览优先渲染「微信状态 → 最近活动（含发送结果待核对提醒） → 等待与积压」，再是折叠诊断区
  const unknownOverviewData = {
    ...fixture,
    deliveries: [{ id: 'u1', sentAt: 1794000003000, chatType: 'private', inbound: 'outbox-created', outbound: ['unknown'] }],
    telemetry: {
      windowHours: 24,
      wakes: { total: 4, private: 3, group: 1, direct: 3, soft: 1 },
      outcomes: { enqueued: 4, confirmed: 3, sent: 3, bubbles: 4, skipped: 0, closed: 0, dived: 0, failed: 0, fallbackPlainText: 0 },
      localFilter: { evaluated: 0, wouldDrop: 0, dropped: 0, dryRun: 0 },
      turnLatencyMs: { count: 4, p50: 520, p90: 900, max: 1100 },
      latencyMs: { count: 3, p50: 780, p90: 1200, max: 1500 },
      recentFailures: [],
    },
  };
  const overviewHtml = renderPanel(unknownOverviewData, 'overview');
  const idxState = overviewHtml.indexOf('微信状态');
  const idxActivity = overviewHtml.indexOf('最近活动');
  const idxUnknownBanner = overviewHtml.indexOf('发送结果待核对');
  const idxBacklog = overviewHtml.indexOf('等待与积压');
  const idxDiagDetails = overviewHtml.indexOf('诊断、延迟与构建详情');
  const idxBuild = overviewHtml.indexOf('代码版本');
  assert.ok(idxState >= 0 && idxState < idxActivity && idxActivity < idxUnknownBanner && idxUnknownBanner < idxBacklog && idxBacklog < idxDiagDetails && idxDiagDetails < idxBuild,
    '总览顺序必须把最近收发与待核对放到等待与积压之前，并把诊断与构建详情放入折叠区');

  // 3. 交互状态机验证（Fix 4、Fix 5、Fix 2 搜索范围与 Design 1 点击跳会话）
  const apiCalls = [];
  let updateMode = 'fail';
  let listMode = 'normal';
  const targetRow = {
    id: 'g-target', chatId: 'u4', chatType: 'private', subject: 'person', kind: 'fact', stage: 'stable',
    text: '最初的成长内容', quote: '原话', basis: '明确说出', sourceKind: 'explicit', updatedAt: 1794000000000, occurrences: 1, revision: 1,
  };
  const chat4Total = [{ ...targetRow }];
  const allPage1 = Array.from({ length: 100 }, (_, i) => ({
    ...targetRow, id: 'g-all-' + i, chatId: 'u1', text: '全部页条目-' + i,
  }));

  const interactiveData = {
    ...fixture,
    peers: [
      { name: '主人', chatType: 'private', chatId: 'u1', isMaster: true, replying: true },
      { name: '四号好友', chatType: 'private', chatId: 'u4', isMaster: false, replying: true },
      { name: '受信群', chatType: 'group', chatId: 'g1@chatroom', groupMode: 'regular', isMaster: false, replying: true },
    ],
    capabilities: {
      memorySharing: {
        ownerUnified: false,
        ownerRecentBridge: true,
        ownerRecentHours: 6,
        ownerRecentItems: 5,
        trustedChats: ['g1@chatroom'],
      },
    },
  };

  function mountStatefulPanel(data0, handler) {
    const slots = new Map();
    const pendingEffects = [];
    let activeKeys = new Set();
    let tree = null;

    const StatefulReact = {
      createElement(type, props, ...children) {
        return { type, props: props ?? {}, children: children.flat() };
      },
      useState(initial) {
        const cur = currentCtx;
        const i = cur.idx++;
        if (!(i in cur.list)) cur.list[i] = { kind: 'state', val: typeof initial === 'function' ? initial() : initial };
        const entry = cur.list[i];
        return [entry.val, updater => {
          const next = typeof updater === 'function' ? updater(entry.val) : updater;
          if (Object.is(next, entry.val)) return;
          entry.val = next;
          rerender();
        }];
      },
      useRef(initial) {
        const cur = currentCtx;
        const i = cur.idx++;
        if (!(i in cur.list)) cur.list[i] = { kind: 'ref', val: { current: initial } };
        return cur.list[i].val;
      },
      useCallback(fn, deps) {
        const cur = currentCtx;
        const i = cur.idx++;
        const prev = cur.list[i];
        const changed = !prev || !deps || !prev.deps || deps.length !== prev.deps.length || deps.some((d, idx) => !Object.is(d, prev.deps[idx]));
        if (changed) cur.list[i] = { kind: 'cb', val: fn, deps };
        return cur.list[i].val;
      },
      useEffect(fn, deps) {
        const cur = currentCtx;
        const i = cur.idx++;
        const prev = cur.list[i];
        const changed = !prev || !deps || !prev.deps || deps.length !== prev.deps.length || deps.some((d, idx) => !Object.is(d, prev.deps[idx]));
        if (!prev) cur.list[i] = { kind: 'effect', deps, cleanup: null };
        else cur.list[i].deps = deps;
        if (changed) pendingEffects.push({ entry: cur.list[i], fn });
      },
    };

    let currentCtx = null;
    function expand(node, pathKey = 'root') {
      if (node == null || typeof node === 'boolean' || typeof node === 'string' || typeof node === 'number') return node;
      if (Array.isArray(node)) return node.map((item, idx) => expand(item, pathKey + '[' + idx + ']'));
      if (typeof node.type === 'function') {
        const compKey = pathKey + '/' + (node.type.name || 'fn') + ':' + (node.key ?? '');
        activeKeys.add(compKey);
        if (!slots.has(compKey)) slots.set(compKey, { idx: 0, list: [] });
        const slot = slots.get(compKey);
        slot.idx = 0;
        const prevCtx = currentCtx;
        currentCtx = slot;
        let rendered;
        try { rendered = node.type({ ...node.props, children: node.children }); }
        finally { currentCtx = prevCtx; }
        return expand(rendered, compKey);
      }
      const nextProps = { ...node.props };
      if (nextProps.children !== undefined) nextProps.children = expand(nextProps.children, pathKey + '>pc');
      const nextChildren = (node.children ?? []).map((c, idx) => expand(c, pathKey + '>' + idx));
      return { type: node.type, props: nextProps, children: nextChildren };
    }

    let entry = null;
    const win = { __ModuleLoader__: { load(value) { entry = value; } } };
    const doc = { createElement: () => ({ dataset: {}, textContent: '', remove() {} }), head: { append() {} } };
    const fakeFetch = async (_url, init) => {
      const body = JSON.parse(init.body);
      apiCalls.push(body);
      const result = await handler(body);
      return { ok: result.ok !== false, json: async () => result.data ?? result };
    };
    const fn = new Function('window', 'document', 'setInterval', 'clearInterval', 'fetch', 'AbortController', 'React', 'require', source);
    fn(win, doc, () => 0, () => {}, fakeFetch, AbortController, StatefulReact, () => StatefulReact);
    const exported = entry.factory(() => StatefulReact);
    let Panel = null;
    exported.apply({
      uiWorkspace: { openSession() {} },
      slots: {
        inject(_n, fn2) { fn2(); },
        register(opts, comp) { if (opts.name === 'main') Panel = comp; return () => {}; },
      },
    });

    let rendering = false;
    let dirty = false;
    function rerender() {
      dirty = true;
      if (rendering) return;
      rendering = true;
      let passes = 0;
      try {
        while (dirty) {
          if (++passes > 100) throw new Error('StatefulReact exceeded max rerender passes');
          dirty = false;
          activeKeys = new Set();
          tree = expand({ type: Panel, props: { uiWorkspace: { openSession() {} } }, children: [] }, 'main');
          for (const k of [...slots.keys()]) {
            if (!activeKeys.has(k)) {
              for (const item of slots.get(k).list) if (item?.kind === 'effect' && typeof item.cleanup === 'function') { try { item.cleanup(); } catch {} }
              slots.delete(k);
            }
          }
          while (pendingEffects.length) {
            const { entry: eff, fn: effFn } = pendingEffects.shift();
            if (typeof eff.cleanup === 'function') { try { eff.cleanup(); } catch {} }
            eff.cleanup = effFn();
          }
        }
      } finally {
        rendering = false;
      }
    }

    const flush = async () => { for (let i = 0; i < 6; i++) await new Promise(r => setTimeout(r, 0)); };
    rerender();

    const findNodes = pred => {
      const out = [];
      const walk = node => {
        if (!node || typeof node !== 'object') return;
        if (Array.isArray(node)) { for (const c of node) walk(c); return; }
        if (pred(node)) out.push(node);
        for (const c of [node.props?.children, ...(node.children ?? [])].flat()) walk(c);
      };
      walk(tree);
      return out;
    };
    return {
      flush,
      text: () => render(tree),
      find: pred => findNodes(pred),
      findButton: label => findNodes(n => n.type === 'button' && render(n).includes(label))[0],
    };
  }

  const app = mountStatefulPanel(interactiveData, async body => {
    if (body.action === 'status') return { data: interactiveData };
    if (body.action === 'search') {
      const mode = body.values?.scopeMode ?? 'private';
      return { data: { items: [{ id: 's-' + mode, text: '搜到的-' + mode, quote: '原话', saidAt: 1794000000000, chatType: mode === 'group' ? 'group' : 'private', sourceLabel: mode === 'group' ? '群聊 · 受信群' : '私聊 · 主人' }] } };
    }
    if (body.action === 'diary') return { data: { date: '2026-11-28', today: '2026-11-28', latest: '2026-11-28', time: '23:05', mode: 'same-day', books: [], retryableDates: [] } };
    if (body.action === 'growth') {
      const v = body.values;
      if (v.op === 'self-list') return { data: { items: [] } };
      if (v.op === 'list') {
        if (listMode === 'fail') return { ok: false, data: { error: '列表刷新超时' } };
        if (v.chatId === 'u4') return { data: { items: chat4Total, total: 1, offset: 0, limit: 100, hasMore: false } };
        if (v.offset >= 100) return { data: { items: [targetRow], total: 101, offset: 100, limit: 100, hasMore: false } };
        return { data: { items: allPage1, total: 101, offset: 0, limit: 100, hasMore: true } };
      }
      if (v.op === 'update') {
        if (updateMode === 'fail') return { ok: false, data: { error: '数据库暂时繁忙' } };
        return { data: { item: { ...targetRow, text: v.text, revision: 2 } } };
      }
    }
    return { data: {} };
  });

  await app.flush();

  // Design 1：进设置页检查「查看生效范围」「等待开启主人域全通」并点击会话名直跳会话页筛选
  app.findButton('设置与诊断').props.onClick();
  await app.flush();
  const settingsText = app.text();
  assert.ok(settingsText.includes('查看生效范围') && settingsText.includes('桌宠（Coopanion）') && settingsText.includes('等待开启主人域全通'));
  app.findButton('受信群').props.onClick();
  await app.flush();
  const jumpedText = app.text();
  assert.ok(jumpedText.includes('受信群') && !jumpedText.includes('四号好友'), '点击会话名后应自动跳到会话页并按该会话名筛选');

  // Fix 2：进记忆页检查默认 private 搜索与显式切换来源
  app.findButton('记忆').props.onClick();
  await app.flush();
  const scopeSelect = app.find(n => n.type === 'select' && n.props['aria-label'] === '搜索范围')[0];
  assert.equal(scopeSelect.props.value, 'private');
  app.find(n => n.type === 'input' && n.props['aria-label'] === '搜索记忆')[0].props.onChange({ target: { value: '蓝鲸' } });
  await app.find(n => n.type === 'form')[0].props.onSubmit({ preventDefault() {} });
  await app.flush();
  assert.ok(app.text().includes('搜到的-private') && app.text().includes('私聊 · 主人'));
  app.find(n => n.type === 'select' && n.props['aria-label'] === '搜索范围')[0].props.onChange({ target: { value: 'group' } });
  await app.flush();
  await app.find(n => n.type === 'form')[0].props.onSubmit({ preventDefault() {} });
  await app.flush();
  assert.ok(app.text().includes('搜到的-group') && app.text().includes('群聊 · 受信群'));

  // Fix 5 & Fix 4：进成长页测试「加载更多」、按聊天请求服务端筛选、保存失败保留草稿、以及保存成功+刷新失败
  app.findButton('成长').props.onClick();
  await app.flush();
  assert.ok(app.text().includes('已显示 100 / 101 条') && app.text().includes('加载更多'));
  await app.findButton('加载更多').props.onClick();
  await app.flush();
  assert.ok(app.text().includes('最初的成长内容'), '点加载更多后应追加第 101 条');

  app.find(n => n.type === 'select' && n.props['aria-label'] === '筛选聊天')[0].props.onChange({ target: { value: 'u4' } });
  await app.flush();
  assert.ok(apiCalls.some(c => c.action === 'growth' && c.values?.op === 'list' && c.values?.chatType === 'private' && c.values?.chatId === 'u4'));

  app.findButton('修改').props.onClick();
  await app.flush();
  const editInput = app.find(n => n.type === 'input' && n.props['aria-label'] === '修改成长记事')[0];
  editInput.props.onChange({ target: { value: '没保存成功的新草稿文本' } });
  await app.flush();

  await app.findButton('保存').props.onClick();
  await app.flush();
  assert.ok(app.text().includes('数据库暂时繁忙'));
  assert.ok(app.findButton('重试保存'), '保存失败后必须保留编辑框并出现重试保存');
  assert.equal(app.find(n => n.type === 'input' && n.props['aria-label'] === '修改成长记事')[0].props.value, '没保存成功的新草稿文本', '保存失败绝不能丢掉草稿');

  // 再次保存成功，但紧接的列表刷新失败：关闭编辑框，保留刚更新的本地内容，并给出刷新错误横幅
  updateMode = 'ok';
  listMode = 'fail';
  await app.findButton('重试保存').props.onClick();
  await app.flush();
  assert.equal(app.find(n => n.type === 'input' && n.props['aria-label'] === '修改成长记事').length, 0, '保存成功后应关闭编辑框');
  assert.ok(app.text().includes('没保存成功的新草稿文本'), '列表刷新失败时保留已更新内容，不清空成空列表');
  assert.ok(app.text().includes('已保存修改，但刷新列表失败') && app.findButton('刷新列表'));

  // 3.3.3：会话页点击信任群「主人近期桥接」并保存桥接策略模式
  app.findButton('会话').props.onClick();
  await app.flush();
  app.findButton('主人近期桥接').props.onClick();
  await app.flush();
  assert.ok(apiCalls.some(p => p.action === 'configure' && Array.isArray(p.values?.memorySharing?.trustedRecentBridgeChats) && p.values.memorySharing.trustedRecentBridgeChats.includes('g1@chatroom')));

  app.findButton('设置与诊断').props.onClick();
  await app.flush();
  app.find(n => n.type === 'select' && n.props['aria-label'] === '信任群主人近期桥接模式')[0].props.onChange({ target: { value: 'overlap-only' } });
  await app.flush();
  await app.find(n => n.type === 'form' && render(n).includes('保存统一记忆设置'))[0].props.onSubmit({ preventDefault() {} });
  await app.flush();
  assert.ok(apiCalls.some(p => p.action === 'configure' && p.values?.memorySharing?.trustedRecentBridgeMode === 'overlap-only'));
});

test('设置页保存群聊模型及联网搜索，B 站页支持刷新、预览、恢复和确认变更', async () => {
  const modelsCatalog = {
    available: true,
    defaultRoute: { provider: 'deepseek-account', model: 'deepseek-chat' },
    providers: [
      { id: 'deepseek-account', name: 'DeepSeek', models: [{ id: 'deepseek-chat', name: 'DeepSeek Chat' }] },
      { id: 'openrouter', name: 'OpenRouter', models: [
        { id: 'qwen/qwen3-8b', name: 'Qwen3 8B' },
        { id: 'orcarouter/auto', name: 'Orca Auto' },
      ] },
    ],
  };

  const baseData = {
    ...fixture,
    webSearch: { stats: { calls: 15, ok: 12, blocked: 3 } },
    bili: { shareable: 19, lastRefreshAt: 1794000000000,
      control: { available: true, enabled: true, loggedIn: true, scheduler: { running: true }, peakOffload: true, peakNow: true,
        quotaToday: { comment: 5, total: 5, reply: 3, ta: 2 }, limits: { daily: 20, replyDaily: 8, taDaily: 12 }, memoryCard: { percent: 87 } },
      interests: { corrupted: true, syncState: 'corrupted' }, alignments: { corrupted: true, syncState: 'corrupted' } },
    peers: [{ chatType: 'group', chatId: 'fixture-opt-in', name: '样例群', replying: true },
      { chatType: 'private', chatId: 'fixture-private', name: '样例私聊', replying: true }],
    proactive: { active: true, paused: false, dailyOwnerCount: 1, dailyFailedCount: 0, ownerDeliveryFailedToday: 2, unansweredStreak: 1,
      dynamics: {}, share: {}, greetings: { morningStatus: 'failed', morningSentToday: false, eveningSentToday: false } },
    capabilities: {
      webSearch: { ...DEFAULT_WEB_SEARCH, timeoutMs: 7500 },
      biliBridge: DEFAULT_BILI_BRIDGE,
      proactive: DEFAULT_PROACTIVE,
      privateChat: { toolReplies: true },
      closure: { enabled: true },
      groupPolicy: { enabled: true },
      localFilter: { enabled: true, dryRun: false },
      groupObserver: {
        summaryEnabled: false,
        provider: '',
        model: 'auto',
        snapshotUnreadTurns: 12,
        retroactiveVision: true,
        topicGapMinutes: 30,
      },
    },
    dispatcher: {
      sparseGroupCapture: true,
      groupChat: {
        enabled: true,
        continuous: true,
        freeChatChance: 0.08,
        minIntervalMs: 30_000,
        quietAfterMinutes: 30,
        cooldownMs: 3_600_000,
        maxBubbles: 3,
        lifeState: 'online',
        wakeJudge: {
          mode: 'rules',
          provider: '',
          model: 'auto',
          burstSettleSec: 4,
          maxChars: 80,
        },
      },
      groupObserver: {
        config: { summaryEnabled: false, provider: '', model: 'auto' },
        metrics: { judgeChecks: 3, judgeWakes: 1, summariesBuilt: 2, summaryChats: 1 },
        wakeJudge: { accepted: 1, refused: 2, failed: 0, lastRoute: 'openrouter/qwen/qwen3-8b' },
      },
    },
  };

  const slots = new Map();
  const pendingEffects = [];
  const posted = [];
  let activeKeys = new Set();
  let currentCtx = null;
  let tree = null;
  let rootComponent = null;
  let rendering = false;
  let dirty = false;

  const StatefulReact = {
    createElement(type, props, ...children) {
      return { type, props: props ?? {}, children: children.flat() };
    },
    useState(initial) {
      const cur = currentCtx;
      const i = cur.idx++;
      if (!(i in cur.list)) cur.list[i] = { kind: 'state', val: typeof initial === 'function' ? initial() : initial };
      const entry = cur.list[i];
      return [entry.val, updater => {
        const next = typeof updater === 'function' ? updater(entry.val) : updater;
        if (Object.is(next, entry.val)) return;
        entry.val = next;
        rerender();
      }];
    },
    useRef(initial) {
      const cur = currentCtx;
      const i = cur.idx++;
      if (!(i in cur.list)) cur.list[i] = { kind: 'ref', val: { current: initial } };
      return cur.list[i].val;
    },
    useCallback(fn, deps) {
      const cur = currentCtx;
      const i = cur.idx++;
      const prev = cur.list[i];
      const changed = !prev || !deps || !prev.deps || deps.length !== prev.deps.length || deps.some((d, idx) => !Object.is(d, prev.deps[idx]));
      if (changed) cur.list[i] = { kind: 'cb', val: fn, deps };
      return cur.list[i].val;
    },
    useEffect(fn, deps) {
      const cur = currentCtx;
      const i = cur.idx++;
      const prev = cur.list[i];
      const changed = !prev || !deps || !prev.deps || deps.length !== prev.deps.length || deps.some((d, idx) => !Object.is(d, prev.deps[idx]));
      if (!prev) cur.list[i] = { kind: 'effect', deps, cleanup: null };
      else cur.list[i].deps = deps;
      if (changed) pendingEffects.push({ entry: cur.list[i], fn });
    },
  };

  function expand(node, pathKey = 'root') {
    if (node == null || typeof node === 'boolean' || typeof node === 'string' || typeof node === 'number') return node;
    if (Array.isArray(node)) return node.map((item, idx) => expand(item, pathKey + '[' + idx + ']'));
    if (typeof node.type === 'function') {
      const compKey = pathKey + '/' + (node.type.name || 'fn') + ':' + (node.key ?? '');
      activeKeys.add(compKey);
      if (!slots.has(compKey)) slots.set(compKey, { idx: 0, list: [] });
      const slot = slots.get(compKey);
      slot.idx = 0;
      const prevCtx = currentCtx;
      currentCtx = slot;
      let rendered;
      try { rendered = node.type({ ...node.props, children: node.children }); }
      finally { currentCtx = prevCtx; }
      return expand(rendered, compKey);
    }
    const nextProps = { ...node.props };
    if (nextProps.children !== undefined) nextProps.children = expand(nextProps.children, pathKey + '>pc');
    const nextChildren = (node.children ?? []).map((c, idx) => expand(c, pathKey + '>' + idx));
    return { type: node.type, props: nextProps, children: nextChildren };
  }

  function rerender() {
    dirty = true;
    if (rendering) return;
    rendering = true;
    let passes = 0;
    try {
      while (dirty) {
        if (++passes > 100) throw new Error('StatefulReact exceeded max rerender passes');
        dirty = false;
        activeKeys = new Set();
        tree = expand({ type: rootComponent, props: { uiWorkspace: { openSession() {} } }, children: [] }, 'main');
        for (const k of [...slots.keys()]) {
          if (!activeKeys.has(k)) {
            for (const item of slots.get(k).list) if (item?.kind === 'effect' && typeof item.cleanup === 'function') { try { item.cleanup(); } catch {} }
            slots.delete(k);
          }
        }
        while (pendingEffects.length) {
          const { entry: eff, fn: effFn } = pendingEffects.shift();
          if (typeof eff.cleanup === 'function') { try { eff.cleanup(); } catch {} }
          eff.cleanup = effFn();
        }
      }
    } finally {
      rendering = false;
    }
  }

  const flush = async () => { for (let i = 0; i < 6; i++) await new Promise(r => setTimeout(r, 0)); };

  let entry = null;
  let alignmentConflict = false;
  const win = { __ModuleLoader__: { load(value) { entry = value; } } };
  const doc = { createElement: () => ({ dataset: {}, textContent: '', remove() {} }), head: { append() {} } };
  const mockFetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    posted.push(body);
    if (body.action === 'status') return { ok: true, json: async () => baseData };
    if (body.action === 'models') return { ok: true, json: async () => modelsCatalog };
    if (body.action === 'configure') return { ok: true, json: async () => ({ ...baseData, restarted: true }) };
    if (body.action === 'bili' && body.values.op === 'previewAlignment') return { ok: true, json: async () => ({
      ok: true, proposed: body.values, ownerTransferFrom: null,
      willReplace: alignmentConflict ? [{ ...body.values, id: 'fixture-alignment', biliMid: '00002' }] : [],
    }) };
    if (body.action === 'bili' && body.values.op === 'controlResume') return { ok: true, json: async () => ({ ok: false, error: '合成远控错误' }) };
    if (body.action === 'bili' && body.values.op.startsWith('control')) return { ok: true, json: async () => ({ ok: true }) };
    if (body.action === 'proactive' && body.values.op === 'previewGreetings') return { ok: true, json: async () => ({
      ok: true, source: '北京时间问候', candidates: [{ label: '早安', time: '08:30', sentToday: true, deliveryStatus: 'confirmed' },
        { label: '晚安', time: '23:00', reason: 'owner-active-in-window' }],
    }) };
    if (body.action === 'proactive' && body.values.op === 'triggerOutreach') return { ok: true, json: async () => ({
      ok: false, pending: true,
    }) };
    if (body.action === 'proactive') return { ok: true, json: async () => body.values.op.startsWith('preview') ?
      { ok: true, source: '合成候选来源', targets: [{ name: '样例私聊', chatType: 'private' }],
        candidates: [{ text: '合成预览内容', source: '合成候选来源', targets: [] }] } : { ok: true, accepted: 1 } };
    return { ok: true, json: async () => ({}) };
  };
  const fn = new Function('window', 'document', 'setInterval', 'clearInterval', 'fetch', 'AbortController', 'React', 'require', source);
  fn(win, doc, () => 0, () => {}, mockFetch, AbortController, StatefulReact, () => StatefulReact);

  const exported = entry.factory(() => StatefulReact);
  exported.apply({
    uiWorkspace: { openSession() {} },
    slots: {
      inject(_name, fn2) { fn2(); },
      register(options, component) {
        if (options.name === 'main') rootComponent = component;
        return () => {};
      },
    },
  });

  rerender();
  await flush();

  const find = (pred, root = tree) => {
    const out = [];
    const walk = node => {
      if (!node || typeof node !== 'object') return;
      if (Array.isArray(node)) { for (const c of node) walk(c); return; }
      if (pred(node)) out.push(node);
      for (const c of [node.props?.children, ...(node.children ?? [])].flat()) walk(c);
    };
    walk(root);
    return out;
  };

  find(n => n.type === 'button' && render(n).includes('设置与诊断'))[0].props.onClick();
  await flush();

  assert.ok(posted.some(p => p.action === 'models'), '设置页挂载后应拉取 action=models');
  const judgeSelect = find(n => n.type === 'select' && n.props['aria-label'] === '判定小模型')[0];
  const summarySelect = find(n => n.type === 'select' && n.props['aria-label'] === '话题梗概模型')[0];
  assert.ok(judgeSelect && summarySelect, '应渲染判定小模型和话题梗概模型下拉框');

  const optgroups = find(n => n.type === 'optgroup', judgeSelect);
  assert.deepEqual(optgroups.map(g => g.props.label), ['DeepSeek', 'OpenRouter']);
  const optionValues = find(n => n.type === 'option', judgeSelect).map(o => o.props.value);
  assert.ok(optionValues.includes(JSON.stringify(['openrouter', 'orcarouter/auto'])), '含斜杠的模型 ID 也应完整编码');

  const modeSelect = find(n => n.type === 'select' && n.props['aria-label'] === '判定模式')[0];
  modeSelect.props.onChange({ target: { value: 'rules+model' } });
  find(n => n.type === 'select' && n.props['aria-label'] === '判定小模型')[0]
    .props.onChange({ target: { value: JSON.stringify(['openrouter', 'qwen/qwen3-8b']) } });
  find(n => n.type === 'select' && n.props['aria-label'] === '话题梗概模型')[0]
    .props.onChange({ target: { value: JSON.stringify(['openrouter', 'orcarouter/auto']) } });
  const summaryToggle = find(n => n.type === 'label' && render(n).includes('开启后台群聊话题梗概卡'))[0];
  find(n => n.type === 'input' && n.props.type === 'checkbox', summaryToggle)[0]
    .props.onChange({ target: { checked: true } });
  const extractToggle = find(n => n.type === 'label' && render(n).includes('开启后台群聊长期记忆提炼'))[0];
  find(n => n.type === 'input' && n.props.type === 'checkbox', extractToggle)[0]
    .props.onChange({ target: { checked: true } });
  await flush();

  const observerForm = find(n => n.type === 'form' && render(n).includes('保存小模型与梗概设置'))[0];
  assert.ok(observerForm, '应找到小模型与梗概表单');
  await observerForm.props.onSubmit({ preventDefault() {} });
  await flush();

  const cfgCall = posted.filter(p => p.action === 'configure').at(-1);
  assert.deepEqual(cfgCall.values.groupChat.wakeJudge, {
    mode: 'rules+model',
    provider: 'openrouter',
    model: 'qwen/qwen3-8b',
    burstSettleSec: 4,
    burstTriggerCount: 5,
    minIntervalSec: 120,
    maxPerHourPerChat: 6,
    minChars: 4,
    maxChars: 80,
  });
  assert.equal(cfgCall.values.groupObserver.summaryEnabled, true);
  assert.equal(cfgCall.values.groupObserver.summaryMinMessages, 35);
  assert.equal(cfgCall.values.groupObserver.summaryIdleSec, 300);
  assert.equal(cfgCall.values.groupObserver.summaryMinIntervalSec, 600);
  assert.equal(cfgCall.values.groupObserver.summaryMaxChars, 160);
  assert.equal(cfgCall.values.groupObserver.memoryExtractEnabled, true);
  assert.equal(cfgCall.values.groupObserver.memoryExtractMaxDailyCalls, 30);
  assert.equal(cfgCall.values.groupObserver.provider, 'openrouter');
  assert.equal(cfgCall.values.groupObserver.model, 'orcarouter/auto');

  const gateForm = find(n => n.type === 'form' && render(n).includes('连续观察已开启回应的常规群'))[0];
  assert.ok(gateForm, '应找到群聊接话表单');
  await gateForm.props.onSubmit({ preventDefault() {} });
  await flush();
  const gateCfgCall = posted.filter(p => p.action === 'configure').at(-1);
  assert.equal(gateCfgCall.values.groupChat.wakeJudge, undefined, 'sparseGroupCapture 下保存群聊接话不得覆盖小模型判定配置');
  assert.equal(gateCfgCall.values.groupChat.engagedMinutes, 3);
  assert.equal(gateCfgCall.values.groupChat.coldReplyPer10Min, 1);

  const page = render(tree);
  for (const label of ['联网搜索', '总开关', '私聊可用', '群聊可用', '每轮最多搜索次数', '摘要截断字数',
    '超时秒数', '调用15', '成功12', '拦截3']) {
    assert.ok(page.includes(label), label);
  }
  assert.doesNotMatch(page, /B 站见闻（按需查阅）|反向公开兴趣|B 站推送与主动找主人/u);
  const labeledInput = label => {
    const parent = find(n => n.type === 'label' && render(n).includes(label))[0];
    return find(n => n.type === 'input', parent)[0];
  };
  assert.equal(labeledInput('超时秒数').props.value, 7.5);
  labeledInput('超时秒数').props.onChange({ target: { value: '8.25' } });
  labeledInput('群聊可用').props.onChange({ target: { checked: false } });
  await find(n => n.type === 'form' && render(n).includes('超时秒数'))[0].props.onSubmit({ preventDefault() {} });
  assert.deepEqual(posted.filter(p => p.action === 'configure').at(-1).values, {
    webSearch: { ...DEFAULT_WEB_SEARCH, timeoutMs: 8250, allowGroup: false },
  });
  find(n => n.type === 'button' && n.props.role === 'tab' && render(n) === 'B 站')[0].props.onClick();
  await flush();
  for (const label of ['B 站见闻（按需查阅）', '私聊可查阅', '群聊可查阅', '刷新间隔秒数', '公开见闻19 条', '最近刷新']) {
    assert.ok(render(tree).includes(label), label);
  }
  assert.doesNotMatch(render(tree), /每轮最多搜索次数/u);
  labeledInput('刷新间隔秒数').props.onChange({ target: { value: '120' } });
  await find(n => n.type === 'form' && render(n).includes('立即刷新'))[0].props.onSubmit({ preventDefault() {} });
  assert.deepEqual(posted.filter(p => p.action === 'configure').at(-1).values, {
    biliBridge: { enabled: true, allowPrivateRead: true, allowGroupRead: true, refreshIntervalSec: 120 },
  });
  await find(n => n.type === 'button' && render(n) === '立即刷新')[0].props.onClick();
  assert.deepEqual(posted.filter(p => p.action === 'bili').at(-1), { action: 'bili', values: { op: 'refresh' } });

  for (const label of ['B 站账号远控（SurfCore）', 'SurfCore 连接已连接', '巡逻状态运行中', '高峰时段',
    '普通评论 5 / 20', '回复 3 / 8', '提及 2 / 12', 'SurfCore 记忆卡用量87%', '允许主人在微信私聊遥控 B 站']) {
    assert.ok(render(tree).includes(label), label);
  }
  labeledInput('允许主人在微信私聊遥控 B 站').props.onChange({ target: { checked: false } });
  await find(n => n.type === 'form' && render(n).includes('保存远控设置'))[0].props.onSubmit({ preventDefault() {} });
  assert.deepEqual(posted.filter(p => p.action === 'configure').at(-1).values, { biliBridge: { ownerControlEnabled: false } });
  for (const [label, values] of [['暂停 B 站', { op: 'controlPause' }], ['恢复 B 站', { op: 'controlResume' }],
    ['立刻巡逻 B 站', { op: 'controlWake' }], ['强制巡逻 B 站（越过峰时）', { op: 'controlWake', force: true }],
    ['立刻检查评论', { op: 'controlListen' }], ['强制检查评论（越过峰时）', { op: 'controlListen', force: true }],
    ['切换峰时顺延', { op: 'controlPeakOffload', enabled: false }]]) {
    await find(n => n.type === 'button' && render(n) === label)[0].props.onClick();
    assert.deepEqual(posted.filter(p => p.action === 'bili').at(-1).values, values);
    if (values.op === 'controlResume') assert.match(render(tree), /合成远控错误/u);
  }

  labeledInput('自动同步公开兴趣').props.onChange({ target: { checked: false } });
  labeledInput('允许从主人非敏感私聊记忆提取公开兴趣').props.onChange({ target: { checked: false } });
  labeledInput('启用跨平台身份对齐').props.onChange({ target: { checked: false } });
  labeledInput('兴趣同步间隔').props.onChange({ target: { value: '120' } });
  labeledInput('同步兴趣上限').props.onChange({ target: { value: '5' } });
  await find(n => n.type === 'form' && render(n).includes('兴趣同步间隔'))[0].props.onSubmit({ preventDefault() {} });
  assert.deepEqual(posted.filter(p => p.action === 'configure').at(-1).values, {
    biliBridge: { interestSyncEnabled: false, interestIncludeOwnerPrivate: false, alignmentEnabled: false, interestSyncIntervalSec: 120, interestMaxItems: 5 },
  });
  labeledInput('公开主题').props.onChange({ target: { value: '天文摄影' } });
  await find(n => n.type === 'form' && render(n).includes('添加公开兴趣'))[0].props.onSubmit({ preventDefault() {} });
  assert.deepEqual(posted.filter(p => p.action === 'bili').at(-1).values, { op: 'addInterest', topic: '天文摄影' });
  const select = find(n => n.type === 'select' && render(n).includes('手填微信 ID'))[0];
  select.props.onChange({ target: { value: 'fixture-private' } });
  labeledInput('B 站 UID').props.onChange({ target: { value: '00001' } });
  labeledInput('统一称呼').props.onChange({ target: { value: '星图友人' } });
  labeledInput('设为主人').props.onChange({ target: { checked: true } });
  alignmentConflict = true;
  await find(n => n.type === 'form' && render(n).includes('保存并同步'))[0].props.onSubmit({ preventDefault() {} });
  assert.equal(posted.filter(p => p.action === 'bili').at(-1).values.op, 'previewAlignment');
  assert.match(render(tree), /确认身份对齐变更.*原绑定.*00002.*保存后.*00001/u);
  await find(n => n.type === 'button' && render(n) === '确认变更并同步')[0].props.onClick();
  assert.equal(posted.filter(p => p.action === 'bili').at(-1).values.op, 'upsertAlignment');
  alignmentConflict = false;
  find(n => n.type === 'select' && render(n).includes('手填微信 ID'))[0].props.onChange({ target: { value: 'fixture-private' } });
  labeledInput('B 站 UID').props.onChange({ target: { value: '00001' } });
  labeledInput('统一称呼').props.onChange({ target: { value: '星图友人' } });
  labeledInput('设为主人').props.onChange({ target: { checked: true } });
  await find(n => n.type === 'form' && render(n).includes('保存并同步'))[0].props.onSubmit({ preventDefault() {} });
  assert.deepEqual(posted.filter(p => p.action === 'bili').at(-1).values, { op: 'upsertAlignment', wechatId: 'fixture-private',
    wechatName: '样例私聊', biliMid: '00001', biliName: '', label: '星图友人', note: '', isOwner: true });
  for (const [index, op] of ['recoverInterests', 'recoverAlignments'].entries()) {
    await find(n => n.type === 'button' && render(n) === '备份故障文件并重置')[index].props.onClick();
    assert.deepEqual(posted.filter(p => p.action === 'bili').at(-1).values, { op });
  }

  const proactiveForm = () => find(n => n.type === 'form' && render(n).includes('保存主动触达设置'))[0];
  const proactiveInput = label => find(n => n.type === 'input', find(n => n.type === 'label' && render(n).includes(label), proactiveForm())[0])[0];
  assert.match(render(proactiveForm()), /主人私聊挂念回访.*约定时段过去后.*主人每日上限/u);
  assert.equal(proactiveInput('主人私聊挂念回访').props.checked, false);
  proactiveInput('主人私聊挂念回访').props.onChange({ target: { checked: true } });
  for (const label of ['B 站推送与主动找主人', '暂停全部主动触达', '私聊主动找主人', 'B 站新动态同步', 'B 站高分视频分享',
    '附带可点击 B 站链接', '安静时段开始', '安静时段结束', '主人每日上限', '空闲间隔分钟', '未回退避次数', '群每日分享上限',
    '动态轮询秒数', '视频最低评分', 'BV 去重天数', '今日找主人1 / 2', '最近动态检查', '最近视频分享',
    '早安问候（不占主动上限）', '晚安问候（不占主动上限）', '接收 B 站/记忆系统告警', '早安时间', '晚安时间', '问候窗口分钟',
    '今日主动失败0', '今日主人投递总失败2', '今日早安发送失败', '今日晚安未发送']) {
    assert.ok(render(tree).includes(label), label);
  }
  assert.doesNotMatch(render(proactiveForm()), /样例私聊/);
  const firstGroup = () => find(n => n.type === 'input', find(n => n.type === 'fieldset', proactiveForm())[0])[0];
  assert.equal(firstGroup().props.checked, false);
  firstGroup().props.onChange({ target: { checked: true } });
  proactiveInput('暂停全部主动触达').props.onChange({ target: { checked: true } });
  proactiveInput('安静时段开始').props.onChange({ target: { value: '22:15' } });
  proactiveInput('视频最低评分').props.onChange({ target: { value: '16' } });
  assert.equal(proactiveInput('空闲间隔分钟').props.value, 90);
  assert.deepEqual([proactiveInput('问候窗口分钟').props.min, proactiveInput('问候窗口分钟').props.max], [15, 120]);
  for (const label of ['早安问候（不占主动上限）', '晚安问候（不占主动上限）', '接收 B 站/记忆系统告警']) {
    proactiveInput(label).props.onChange({ target: { checked: false } });
  }
  for (const [label, value] of [['早安时间', '07:30'], ['晚安时间', '23:45'], ['问候窗口分钟', '60']]) {
    proactiveInput(label).props.onChange({ target: { value } });
  }
  await proactiveForm().props.onSubmit({ preventDefault() {} });
  assert.deepEqual(posted.filter(p => p.action === 'configure').at(-1).values, {
    proactive: { paused: true, threadFollowupEnabled: true, quietStart: '22:15', morningGreetingEnabled: false, eveningGreetingEnabled: false,
      systemAlertsEnabled: false, morningGreetingTime: '07:30', eveningGreetingTime: '23:45', greetingWindowMinutes: 60 },
    biliBridge: { dynamicsAllowedGroups: ['fixture-opt-in'], shareMinScore: 16 },
  });
  for (const [index, [readOp, sendOp]] of [['previewDynamics', 'pollDynamics'], ['previewShare', 'triggerShare'], ['previewOutreach', 'triggerOutreach']].entries()) {
    const before = posted.length;
    await find(n => n.type === 'button' && render(n) === '预览候选（只读）')[index].props.onClick();
    assert.deepEqual(posted.slice(before), [{ action: 'proactive', values: { op: readOp } }]);
    assert.match(render(tree), /合成候选来源.*样例私聊（私聊）.*合成预览内容/u);
    const sendBtnCount = posted.length;
    await find(n => n.type === 'button' && render(n).startsWith('立即发送 ·'))[index].props.onClick();
    assert.equal(posted.length, sendBtnCount);
    assert.match(render(tree), /确认向「.+」立即发送/u);
    await find(n => n.type === 'button' && render(n) === '取消')[0].props.onClick();
    assert.equal(posted.length, sendBtnCount);
    await find(n => n.type === 'button' && render(n).startsWith('立即发送 ·'))[index].props.onClick();
    await find(n => n.type === 'button' && render(n) === '确认发送')[0].props.onClick();
    assert.deepEqual(posted.filter(p => p.action === 'proactive').at(-1), { action: 'proactive', values: { op: sendOp } });
    assert.match(render(tree), sendOp === 'triggerOutreach' ? /正在生成消息/u : /已排队 1 条消息/u);
  }
  const greetingFieldset = () => find(n => n.type === 'fieldset' && render(n).includes('早安与晚安问候'))[0];
  const greetingButton = label => find(n => n.type === 'button' && render(n) === label, greetingFieldset())[0];
  await greetingButton('预览候选（只读）').props.onClick();
  assert.deepEqual(posted.at(-1), { action: 'proactive', values: { op: 'previewGreetings' } });
  assert.match(render(tree), /早安 08:30 · 今日已送达.*晚安 23:00 · 主人已在问候窗口发过消息/u);
  for (const [label, op] of [['立即发送早安', 'triggerMorningGreeting'], ['立即发送晚安', 'triggerEveningGreeting']]) {
    await greetingButton(label).props.onClick();
    await find(n => n.type === 'button' && render(n) === '确认发送')[0].props.onClick();
    assert.deepEqual(posted.filter(p => p.action === 'proactive').at(-1), { action: 'proactive', values: { op } });
  }
});

test('人物卡面板按筛选切换写入对象，历史备注共享需逐条确认', async () => {
  const scopeOwner = JSON.stringify(['acct', 'private', 'owner']);
  const scopeXia = JSON.stringify(['acct', 'private', 'xia']);
  const scopeGroup = JSON.stringify(['acct', 'group', '100@chatroom']);
  const scopes = [
    { chatId: 'owner', name: '主人', chatType: 'private', isMaster: true, scope: scopeOwner },
    { chatId: 'xia', name: '小夏', chatType: 'private', isMaster: false, scope: scopeXia },
    { chatId: '100@chatroom', name: '饭友群', chatType: 'group', isMaster: false, scope: scopeGroup },
  ];
  const baseDetail = {
    uid: 'owner',
    isOwner: true,
    person: { uid: 'owner', displayName: '主人' },
    scopes,
    previews: [{ scope: scopeOwner, label: '私聊 · 主人', text: '【关于TA】\n- 主人：事实：爱喝美式' }],
    entries: [
      { id: 'g-1', kind: 'thread', stage: 'stable', scope: scopeOwner, scopeLabel: '主人私聊+桌宠（跨端共享）', text: '周末准备看牙医', revision: 1 },
    ],
    legacyNotes: [
      { id: 11, text: '喜欢晴天散步', kind: 'pref', imported: false },
      { id: 12, text: '喜欢下雨读书', kind: 'pref', imported: false },
    ],
  };
  const xiaDetail = Promise.withResolvers();

  const slots = new Map();
  const pendingEffects = [];
  const posted = [];
  let activeKeys = new Set();
  let currentCtx = null;
  let tree = null;
  let rootComponent = null;
  let rendering = false;
  let dirty = false;

  const StatefulReact = {
    createElement(type, props, ...children) {
      return { type, props: props ?? {}, children: children.flat() };
    },
    useState(initial) {
      const cur = currentCtx;
      const i = cur.idx++;
      if (!(i in cur.list)) cur.list[i] = { kind: 'state', val: typeof initial === 'function' ? initial() : initial };
      const entry = cur.list[i];
      return [entry.val, updater => {
        const next = typeof updater === 'function' ? updater(entry.val) : updater;
        if (Object.is(next, entry.val)) return;
        entry.val = next;
        rerender();
      }];
    },
    useRef(initial) {
      const cur = currentCtx;
      const i = cur.idx++;
      if (!(i in cur.list)) cur.list[i] = { kind: 'ref', val: { current: initial } };
      return cur.list[i].val;
    },
    useCallback(fn, deps) {
      const cur = currentCtx;
      const i = cur.idx++;
      const prev = cur.list[i];
      const changed = !prev || !deps || !prev.deps || deps.length !== prev.deps.length || deps.some((d, idx) => !Object.is(d, prev.deps[idx]));
      if (changed) cur.list[i] = { kind: 'cb', val: fn, deps };
      return cur.list[i].val;
    },
    useEffect(fn, deps) {
      const cur = currentCtx;
      const i = cur.idx++;
      const prev = cur.list[i];
      const changed = !prev || !deps || !prev.deps || deps.length !== prev.deps.length || deps.some((d, idx) => !Object.is(d, prev.deps[idx]));
      if (!prev) cur.list[i] = { kind: 'effect', deps, cleanup: null };
      else cur.list[i].deps = deps;
      if (changed) pendingEffects.push({ entry: cur.list[i], fn });
    },
  };

  function expand(node, pathKey = 'root') {
    if (node == null || typeof node === 'boolean' || typeof node === 'string' || typeof node === 'number') return node;
    if (Array.isArray(node)) return node.map((item, idx) => expand(item, pathKey + '[' + idx + ']'));
    if (typeof node.type === 'function') {
      const compKey = pathKey + '/' + (node.type.name || 'fn') + ':' + (node.key ?? '');
      activeKeys.add(compKey);
      if (!slots.has(compKey)) slots.set(compKey, { idx: 0, list: [] });
      const slot = slots.get(compKey);
      slot.idx = 0;
      const prevCtx = currentCtx;
      currentCtx = slot;
      let rendered;
      try { rendered = node.type({ ...node.props, children: node.children }); }
      finally { currentCtx = prevCtx; }
      return expand(rendered, compKey);
    }
    const nextProps = { ...node.props };
    if (nextProps.children !== undefined) nextProps.children = expand(nextProps.children, pathKey + '>pc');
    const nextChildren = (node.children ?? []).map((c, idx) => expand(c, pathKey + '>' + idx));
    return { type: node.type, props: nextProps, children: nextChildren };
  }

  function rerender() {
    dirty = true;
    if (rendering) return;
    rendering = true;
    let passes = 0;
    try {
      while (dirty) {
        if (++passes > 100) throw new Error('StatefulReact exceeded max rerender passes');
        dirty = false;
        activeKeys = new Set();
        tree = expand({ type: rootComponent, props: { uiWorkspace: { openSession() {} } }, children: [] }, 'main');
        for (const k of [...slots.keys()]) {
          if (!activeKeys.has(k)) {
            for (const item of slots.get(k).list) if (item?.kind === 'effect' && typeof item.cleanup === 'function') { try { item.cleanup(); } catch {} }
            slots.delete(k);
          }
        }
        while (pendingEffects.length) {
          const { entry: eff, fn: effFn } = pendingEffects.shift();
          if (typeof eff.cleanup === 'function') { try { eff.cleanup(); } catch {} }
          eff.cleanup = effFn();
        }
      }
    } finally { rendering = false; }
  }

  const flush = async () => { for (let i = 0; i < 6; i++) await new Promise(r => setTimeout(r, 0)); };
  const statusData = {
    ...fixture,
    memory: { growth: { stages: [] }, people: { count: 2, notes: 2, entries: 1 } },
  };
  let entry = null;
  const win = { __ModuleLoader__: { load(value) { entry = value; } } };
  const doc = { createElement: () => ({ dataset: {}, textContent: '', remove() {} }), head: { append() {} } };
  const mockFetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    posted.push(body);
    if (body.action === 'status') return { ok: true, json: async () => statusData };
    if (body.action === 'memory' && body.values?.op === 'people') {
      return { ok: true, json: async () => ({ scopes, items: [
        { uid: 'owner', displayName: '主人', growthCount: 1, notes: 2 },
        { uid: 'xia', displayName: '小夏', growthCount: 0 },
      ] }) };
    }
    if (body.action === 'memory' && body.values?.op === 'person') {
      return { ok: true, json: async () => body.values.uid === 'xia' ? xiaDetail.promise : baseDetail };
    }
    return { ok: true, json: async () => ({ ok: true }) };
  };
  const fn = new Function('window', 'document', 'setInterval', 'clearInterval', 'fetch', 'AbortController', 'React', 'require', source);
  fn(win, doc, () => 0, () => {}, mockFetch, AbortController, StatefulReact, () => StatefulReact);
  entry.factory(() => StatefulReact).apply({
    uiWorkspace: { openSession() {} },
    slots: {
      inject(_n, fn2) { fn2(); },
      register(opts, comp) { if (opts.name === 'main') rootComponent = comp; return () => {}; },
    },
  });

  rerender();
  await flush();
  const find = (pred, root = tree) => {
    const out = [];
    const walk = node => {
      if (!node || typeof node !== 'object') return;
      if (Array.isArray(node)) { for (const c of node) walk(c); return; }
      if (pred(node)) out.push(node);
      for (const c of [node.props?.children, ...(node.children ?? [])].flat()) walk(c);
    };
    walk(root);
    return out;
  };

  find(n => n.type === 'button' && render(n).includes('记忆'))[0].props.onClick();
  await flush();
  const memHtml = render(tree);
  assert.ok(memHtml.includes('人物档案与【关于TA】视图'));
  assert.ok(memHtml.includes('爱喝美式'));
  assert.ok(memHtml.includes('周末准备看牙医'));

  const field = (label, root = tree) => find(n => n.props?.['aria-label'] === label, root)[0];
  const button = (label, root = tree) => find(n => n.type === 'button' && render(n) === label, root)[0];
  const noteRow = text => find(n => n.type === 'li' && render(n).includes(text))[0];
  const importCheckbox = text => field('导入时同时给主人私聊和桌宠可见', noteRow(text));
  const choose = (el, value) => el.props.onChange({ target: { value } });
  const check = el => el.props.onChange({ target: { checked: true } });
  const form = () => find(n => n.type === 'form' && render(n).includes('写入人物卡'))[0];
  const growthAdds = () => posted.filter(p => p.action === 'growth' && p.values?.op === 'add').map(p => p.values);
  const imports = () => posted.filter(p => p.action === 'memory' && p.values?.op === 'importLegacyNote').map(p => p.values);
  const draftCheckbox = () => find(n => n.type === 'input' && n.props.type === 'checkbox' && !n.props['aria-label'])[0];

  choose(field('新增人物条目类别'), 'thread');
  choose(field('新增人物卡内容'), '周五去复诊取片');
  check(draftCheckbox());
  await flush();
  await form().props.onSubmit({ preventDefault() {} });
  await flush();
  assert.equal(growthAdds()[0].kind, 'thread');
  assert.equal(growthAdds()[0].visibility, 'owner-unified');
  assert.equal(Object.hasOwn(growthAdds()[0], 'expiresInDays'), false);

  button('结项').props.onClick();
  await flush();
  button('静默').props.onClick();
  await flush();
  assert.ok(posted.some(p => p.action === 'growth' && p.values?.op === 'resolve' && p.values?.id === 'g-1'));
  assert.ok(posted.some(p => p.action === 'growth' && p.values?.op === 'mute' && p.values?.id === 'g-1'));

  assert.equal(importCheckbox('喜欢晴天散步').props.checked, false);
  button('确认导入', noteRow('喜欢晴天散步')).props.onClick();
  await flush();
  assert.deepEqual(imports()[0], { op: 'importLegacyNote', id: 11, scope: scopeOwner });

  assert.equal(importCheckbox('喜欢下雨读书').props.checked, false);
  check(importCheckbox('喜欢下雨读书'));
  choose(field('导入目标范围', noteRow('喜欢下雨读书')), scopeGroup);
  assert.equal(importCheckbox('喜欢下雨读书'), undefined);
  button('确认导入', noteRow('喜欢下雨读书')).props.onClick();
  await flush();
  assert.deepEqual(imports()[1], { op: 'importLegacyNote', id: 12, scope: scopeGroup });
  choose(field('导入目标范围', noteRow('喜欢下雨读书')), scopeXia);
  assert.equal(importCheckbox('喜欢下雨读书'), undefined);
  choose(field('导入目标范围', noteRow('喜欢下雨读书')), scopeOwner);
  assert.equal(importCheckbox('喜欢下雨读书').props.checked, false);
  check(importCheckbox('喜欢下雨读书'));
  button('确认导入', noteRow('喜欢下雨读书')).props.onClick();
  await flush();
  assert.deepEqual(imports()[2], { op: 'importLegacyNote', id: 12, scope: scopeOwner, visibility: 'owner-unified' });

  button('修改').props.onClick();
  choose(field('编辑人物条目'), '尚未保存的旧人物资料');
  choose(field('新增人物卡内容'), '演出前准备好曲谱');
  choose(field('筛选人物'), '小夏');
  assert.equal(field('选择人物').props.value, 'xia');
  assert.match(render(tree), /正在读取人物详情/u);
  assert.doesNotMatch(render(tree), /爱喝美式|周末准备看牙医/u);
  assert.equal(form(), undefined);
  for (const action of ['修改', '保存', '结项', '静默', '记错人了', '归档', '确认导入']) {
    assert.equal(button(action), undefined, action);
  }
  assert.equal(growthAdds().length, 1);
  assert.equal(imports().length, 3);

  xiaDetail.resolve({ uid: 'xia', person: { uid: 'xia', displayName: '小夏' }, scopes });
  await flush();
  assert.equal(field('新增人物条目范围').props.value, scopeXia);
  assert.equal(field('编辑人物条目'), undefined);
  await form().props.onSubmit({ preventDefault() {} });
  await flush();
  assert.equal(growthAdds()[1].subject, 'xia');
  assert.equal(growthAdds()[1].scope, scopeXia);
  assert.equal(Object.hasOwn(growthAdds()[1], 'visibility'), false);

  choose(field('筛选人物'), '无匹配');
  assert.equal(field('选择人物'), undefined);
  assert.match(render(tree), /没有匹配的人物/u);
  assert.equal(form(), undefined);
  assert.equal(button('确认导入'), undefined);

  choose(field('筛选人物'), '主人');
  await flush();
  assert.equal(field('选择人物').props.value, 'owner');
  assert.equal(draftCheckbox().props.checked, false);
  assert.equal(field('编辑人物条目'), undefined);
  assert.equal(importCheckbox('喜欢下雨读书').props.checked, false);
});

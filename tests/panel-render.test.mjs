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
  // Panel 9 个 useState（data..backupFolder, galleryTab）+ HeroStage 1 个 useState（spriteOverride）= 10 个前置槽位
  const prefix = [data, '', '', '', tab, '', null, '', null, null];
  let body = [];
  if (tab === 'settings') {
    body = [extra.visionDraft ?? null, extra.gateDraft ?? null];
  } else if (tab === 'growth' || (tab === 'journal' && extra.subTab === 'growth')) {
    body = extra.selfGrowth
      ? ['growth', ...Array(8), extra.selfGrowth.items, '', false, extra.selfGrowth.highlights]
      : ['growth'];
  } else if (tab === 'diary' || tab === 'journal') {
    body = ['diary', ...(extra.diaryStates ?? [])];
  } else if (extra.subTab !== undefined) {
    body = [extra.subTab];
  }
  React.__seed([...prefix, ...body]);
  return render(Panel({ uiWorkspace: { openSession() {} } }));
}

test('B 站分区三子标签与会话·找主人子标签分别展示对应功能', () => {
  const data = { ...fixture,
    peers: [{ chatType: 'private', chatId: 'fixture-private-person', name: '合成私聊选择项', isMaster: true },
      { chatType: 'group', chatId: 'fixture-group', name: '合成群', members: { 'fixture-member': '合成群成员选择项' } }],
    capabilities: { proactive: DEFAULT_PROACTIVE, biliBridge: { ...DEFAULT_BILI_BRIDGE, interestSyncIntervalSec: 321, interestMaxItems: 17 } },
    bili: { interests: { enabled: true, synced: [{ id: 'synthetic-sync', topic: '植物画', source: 'memory' }],
      manual: [{ id: 'synthetic-manual', topic: '天文摄影' }], blocked: ['科幻动画'], syncState: 'synced',
      biliWritten: true, biliPreview: '- 植物画' },
    alignments: { count: 1, enabled: true, corrupted: true, syncState: 'corrupted', links: [{ id: 'synthetic-alignment', wechatId: 'fixture-private-person',
      wechatName: '合成私聊备注', biliMid: '00001', biliName: '合成公开昵称', label: '星图友人', isOwner: true }] } },
  };
  const biliOverviewHtml = renderPanel(data, 'bili', { subTab: 'overview' });
  const biliPushHtml = renderPanel(data, 'bili', { subTab: 'push' });
  const biliAlignHtml = renderPanel(data, 'bili', { subTab: 'align' });
  const biliHtml = biliOverviewHtml + biliPushHtml + biliAlignHtml;
  for (const label of ['B 站见闻（按需查阅）', 'B 站动态同步与视频分享', 'B 站反向脱敏兴趣与跨平台身份对齐',
    '允许从主人非敏感私聊记忆提取公开兴趣', '查看 B 站会看到的内容', '备份故障文件并重置', '本地状态损坏', '已同步', '- 植物画',
    '自动同步公开兴趣', '启用跨平台身份对齐', '兴趣同步间隔',
    '同步兴趣上限', '321', '17', '仅提取抽象公开兴趣', '植物画（记忆）', '天文摄影', '科幻动画', '添加公开兴趣', '立即同步',
    '清空兴趣', '移除', '屏蔽', '恢复', '合成私聊选择项', '合成群成员选择项', '合成公开昵称', '合成私聊备注',
    '星图友人', '00001', '设为主人', '保存并同步', '编辑', '同步对齐文件']) assert.ok(biliHtml.includes(label), label);
  assert.doesNotMatch(biliHtml, /主动找主人与早晚安|主人定时提醒/u);
  const proactiveHtml = renderPanel(data, 'sessions', { subTab: 'reminders' });
  for (const label of ['找主人', '主动找主人与早晚安', '主人定时提醒', '候选预览与手动触发',
    '私聊主动找主人', '早安问候（不占主动上限）', '晚安问候（不占主动上限）']) assert.ok(proactiveHtml.includes(label), label);
  assert.doesNotMatch(proactiveHtml, /B 站见闻（按需查阅）|B 站账号远控/u);
});

const fixture = {
  version: '0.3.0-dev.41',
  state: 'ready',
  stateSince: 1794000000000,
  lastProblem: null,
  memoryEnabled: true,
  peers: [{ name: '星辰旅人', chatType: 'private' }, { name: '测试群', chatType: 'group' }],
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

test('UI-A：面板渲染出六个分区和关键状态文案', () => {
  const html = renderPanel(fixture);
  for (const label of ['总览', '会话与提醒', '记忆', '羽羽', 'B 站', '设置']) {
    assert.ok(html.includes(label), '缺少分区：' + label);
  }
  assert.ok(html.includes('运行中'), '应显示运行状态');
  assert.ok(html.includes('暂停'), '运行中时应给出暂停主操作');
  assert.ok(html.includes('星辰旅人'), '应列出已启用会话');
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

test('UI-A：事件心境与两段式闸门在设置卡片里可调', () => {
  const withGate = {
    ...fixture, capabilities:{...fixture.capabilities,moodEnabled:true},
    dispatcher: { rebinds: [], groupChat: { enabled: true, engagedMinutes: 6, freeChatChance: 0.08, cooldownSec: 30, maxRepliesPerMinute: 3, maxRepliesPerTenMinutes: 8, maxRepliesPerHour: 40, quiet: false, lifeState: true, wakeJudge: { mode: 'rules+model', minChars: 4, maxChars: 80, minIntervalSec: 90, maxPerHourPerChat: 8, timeoutMs: 8000 } } },
  };
  const draft = { enabled: true, freeChatChance: 8, engagedMinutes: 6, cooldownSec: 30, maxRepliesPerMinute: 3, maxRepliesPerTenMinutes: 8, maxRepliesPerHour: 40, quiet: false,
    moodEnabled: true, wakeJudgeMode: 'rules+model', wakeJudgeMinChars: 4, wakeJudgeMaxChars: 80, wakeJudgeMinIntervalSec: 90, wakeJudgeMaxPerHour: 8 };
  const html = renderPanel(withGate, 'settings', { gateDraft: draft });
  for (const label of ['事件心境', '按真实互动调整语气', '接话判断', '只看规则', '规则粗筛 + 模型判断', '模型只看', '才再问', '每小时最多问']) {
    assert.ok(html.includes(label), '缺少设置项：' + label);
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
  const html = renderPanel(withState, 'sessions', { subTab: 'gate' });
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
      { chatId: 'wxid_a', name: '星辰旅人', chatType: 'private', focusPolicy: 'foreground-allowed', replying: true, sessionId: 'session-a' },
      { chatId: '123@chatroom', name: '汽修二班交流群', chatType: 'group', focusPolicy: 'background-only', groupMode: 'regular', replying: false, sessionId: null },
    ],
    conversations: [{ session_id: 'session-a', chat_id: 'wxid_a', chat_type: 'private' }],
    dispatcher: { rebinds: [], registry: { enabled: true, total: 2, replying: 1 }, groupChat: { enabled: false, engagedMinutes: 6, freeChatChance: 0, cooldownSec: 0, maxRepliesPerMinute: 3, maxRepliesPerTenMinutes: 8, maxRepliesPerHour: 40, quiet: false } },
  };
  const html = renderPanel(withChats, 'sessions');
  for (const label of ['全部聊天', '星辰旅人', '汽修二班交流群', '打开会话', '会话待建立', '关闭回应', '打开接话', '自动发现已开启']) {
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

test('3.10.2 会话列表：每条会话显示默认模型下拉框与思考档位选择器', () => {
  const withModels = {
    ...fixture,
    peers: [
      {
        chatId: 'wxid_owner', name: '主人', chatType: 'private', isMaster: true,
        focusPolicy: 'background-only', replying: true, sessionId: 's-owner',
        defaultModel: { provider: 'google', model: 'gemini-3.8-flash', reasoningEffort: 'low' },
        modelSelection: { provider: 'google', model: 'gemini-3.8-flash', reasoningEffort: 'low' },
      },
      {
        chatId: '999@chatroom', name: '水群', chatType: 'group',
        focusPolicy: 'background-only', groupMode: 'regular', replying: true, sessionId: null,
        defaultModel: null, modelSelection: null,
      },
    ],
    conversations: [{ session_id: 's-owner', chat_id: 'wxid_owner', chat_type: 'private' }],
    dispatcher: { rebinds: [], registry: { enabled: true, total: 2, replying: 2 } },
  };
  const { Panel, React } = loadPanel(withModels);
  React.__seed([withModels, '', '', '', 'sessions', '', null, '', null, null]);
  const root = Panel({ uiWorkspace: { openSession() {} } });
  const elements = [];
  const walk = node => {
    if (node == null || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach(walk); return; }
    if (typeof node.type === 'function') { walk(node.type({ ...(node.props ?? {}), children: node.children })); return; }
    elements.push(node);
    const kids = [node.props?.children, ...(node.children ?? [])].flat();
    kids.forEach(walk);
  };
  walk(root);
  const byAria = label => elements.find(el => el.props?.['aria-label'] === label);
  const ownerSelect = byAria('会话默认模型：主人');
  const groupSelect = byAria('会话默认模型：水群');
  const effortSelect = byAria('思考档位：主人');
  assert.ok(ownerSelect, '主人行应渲染模型选择器');
  assert.ok(groupSelect, '待建立会话行也应渲染模型选择器');
  assert.ok(effortSelect, '指定思考档位时应显示档位选择器');
  assert.equal(ownerSelect.props.value, JSON.stringify(['google', 'gemini-3.8-flash']));
  assert.equal(groupSelect.props.value, 'auto');
  assert.equal(effortSelect.props.value, 'low');
  const html = render(root);
  assert.ok(html.includes('google / gemini-3.8-flash'), '模型列表未就绪时仍应显示已指定模型');
  assert.ok(html.includes('跟随全局默认'), '未指定默认模型的会话应显示跟随全局默认');
  assert.ok(elements.some(el => String(el.props?.title ?? '').includes('已指定默认模型：google/gemini-3.8-flash')), '标签提示应区分已指定默认模型');
});

test('UI-A：成长页说明依据、候选与隔离边界', () => {
  const data = { ...fixture, memoryEnabled:true, growthEnabled:true, memory: { growth: { stages: [{ stage: 'stable', count: 2 }, { stage: 'candidate', count: 1 }] } } };
  const html = renderPanel(data, 'growth');
  for (const label of ['羽羽自己的成长', '相关话题', '高光语感样本', '已启用 0 / 5', '还在积累经历', '她形成了什么', '稳定习惯', '初步印象', '她不会用成长记事改写姓名', '私聊记事也不会出现在群里']) {
    assert.ok(html.includes(label), '成长页缺少：' + label);
  }
});

test('成长页展示改观历史、高光审批数量和各状态的操作', () => {
  const html = renderPanel({...fixture,memoryEnabled:true,growthEnabled:true}, 'growth', {selfGrowth:{
    items:[{id:'trait',kind:'interest',stage:'stable',text:'最近更喜欢轻快的配乐。',prior_text:'以前常听舒缓的配乐。'}],
    highlights:{approvedCount:1,limit:5,items:[
      {id:'sample-1',status:'candidate',context_hint:'聊音乐',reply_text:'轻一点的听着挺舒服。',scene_tag:'听歌'},
      {id:'sample-2',status:'approved',scene_tag:'接话'},
      {id:'sample-3',status:'needs-review'},
    ]},
  }});
  for(const label of ['曾改观：以前常听舒缓的配乐。','已启用 1 / 5','待审','选用','驳回','停用','来源已失效']) {
    assert.ok(html.includes(label),label);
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
  const sideImgs = findNodes(sideTree, n => n.type === 'img');
  assert.equal(sideImgs.length, 1, '侧栏入口默认应渲染 avatar 槽位头像图片');
  assert.equal(sideImgs[0].props?.src, '/api/yuyu/assets/avatar.webp');
  assert.equal(typeof sideImgs[0].props?.onError, 'function', '侧栏头像加载失败时应提供回退回调');
  assert.equal(render(sideTree), '', '侧栏图标插槽不应回退为纯文字');
  React.__seed(['/api/yuyu/assets/avatar.webp', true]);
  const fallbackSideTree = Sidebar();
  const sideSvgs = findNodes(fallbackSideTree, n => n.type === 'svg');
  assert.equal(sideSvgs.length, 1, '侧栏头像失败时应回退为统一线性 SVG 鲸鱼图标');

  React.__seed([fixture, '', '', '', 'overview', '', null, '', null, null]);
  const panelTree = Panel({ uiWorkspace: { openSession() {} } });
  const imgs = findNodes(panelTree, n => n.type === 'img');
  assert.ok(imgs.some(img => /^\/api\/yuyu\/assets\/[a-z-]+\.webp$/.test(String(img.props?.src ?? ''))), '顶部应渲染全高清 WebP 羽羽立绘资源');
  const tabSvgs = findNodes(panelTree, n => n.type === 'svg');
  assert.ok(tabSvgs.length >= 6, '面板分区与卡片应使用统一 SVG 图标');

  for (const tab of ['overview', 'sessions', 'memory', 'journal', 'bili', 'settings']) {
    const html = renderPanel(fixture, tab);
    assert.ok(html.includes('羽羽'), `${tab} 分区应正常渲染`);
  }

  React.__seed([fixture, '', '', '', 'journal', '', null, '', null, null, 'diary']);
  const diaryTree = Panel({ uiWorkspace: { openSession() {} } });
  const diaryBookGroup = findNodes(diaryTree, n => n.props?.['aria-label'] === '日记版本')[0];
  const diaryToggleButtons = findNodes(diaryBookGroup, n => n.type === 'button' && n.props && 'aria-pressed' in n.props);
  assert.equal(diaryToggleButtons.length, 2, '日记页应暴露公开本/私密本分段切换按钮');

  const sessionsHtml = renderPanel(fixture, 'sessions');
  for (const label of ['回应中', '记忆共享', '自动发现已开启', '白名单模式']) {
    // 任意其一发现状态存在，筛选胶囊全部存在
    if (label === '回应中' || label === '记忆共享') assert.ok(sessionsHtml.includes(label));
  }
  React.__seed([fixture, '', '', '', 'sessions', '', null, '', null, null]);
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
  React.__seed([fixture, '', '', '', 'journal', '', null, '', null, null, 'diary', '2026-11-24', 'private', retryView, null, '', '', false, null, '']);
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
  React.__seed([fixture, '', '', '', 'journal', '', null, '', null, null, 'diary', '2026-11-24', 'public', readyView, null, '', '', false, null, '']);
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
  }, 'memory', { subTab: 'pins' });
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
  DiaryReact.__seed([fixture, '', '', '', 'journal', '', null, '', null, null, 'diary', '2026-11-28', 'private', preScheduleView, null, '', '', false, null, '']);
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
  app.findButton('设置').props.onClick();
  await app.flush();
  const settingsText = app.text();
  assert.ok(settingsText.includes('查看生效范围') && settingsText.includes('桌宠（Coopanion）') && settingsText.includes('等待开启主人域全通'));
  app.findButton('受信群').props.onClick();
  await app.flush();
  const jumpedText = app.text();
  assert.ok(jumpedText.includes('受信群') && !jumpedText.includes('四号好友'), '点击会话名后应自动跳到会话页并按该会话名筛选');

  // Fix 2：进记忆页切到「长期记忆检索」检查默认 private 搜索与显式切换来源
  app.findButton('记忆').props.onClick();
  await app.flush();
  app.findButton('长期记忆检索').props.onClick();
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

  // Fix 5 & Fix 4：进羽羽→成长页测试「加载更多」、按聊天请求服务端筛选、保存失败保留草稿、以及保存成功+刷新失败
  app.findButton('羽羽').props.onClick();
  await app.flush();
  app.findButton('成长与高光语感').props.onClick();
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
  app.findButton('会话与提醒').props.onClick();
  await app.flush();
  app.findButton('主人近期桥接').props.onClick();
  await app.flush();
  assert.ok(apiCalls.some(p => p.action === 'configure' && Array.isArray(p.values?.memorySharing?.trustedRecentBridgeChats) && p.values.memorySharing.trustedRecentBridgeChats.includes('g1@chatroom')));

  app.findButton('设置').props.onClick();
  await app.flush();
  app.find(n => n.type === 'select' && n.props['aria-label'] === '信任群主人近期桥接模式')[0].props.onChange({ target: { value: 'overlap-only' } });
  await app.flush();
  await app.find(n => n.type === 'form' && render(n).includes('保存统一记忆设置'))[0].props.onSubmit({ preventDefault() {} });
  await app.flush();
  assert.ok(apiCalls.some(p => p.action === 'configure' && p.values?.memorySharing?.trustedRecentBridgeMode === 'overlap-only'));

  const paused = {...fixture,state:'stopped',dispatcher:null,memoryEnabled:true,growthEnabled:false,
    capabilities:{...fixture.capabilities,moodEnabled:false}};
  let snapshot = paused;
  const traitRequests = [], sampleRequests = [];
  const growthApp = mountStatefulPanel(paused, async body => {
    switch (body.action) {
      case 'status': return {data:snapshot};
      case 'configure': {
        assert.deepEqual(body.values,{groupChat:{moodEnabled:true}});
        snapshot={...snapshot,capabilities:{...snapshot.capabilities,moodEnabled:true}};
        return {data:snapshot};
      }
      case 'growth': {
        if (body.values.op==='self-list') return new Promise(resolve=>traitRequests.push(resolve));
        if (body.values.op==='self-highlights') return new Promise(resolve=>sampleRequests.push(resolve));
        return {data:{items:[]}};
      }
      default: return {data:{}};
    }
  });
  growthApp.findButton('羽羽').props.onClick();
  await growthApp.flush();
  growthApp.findButton('成长与高光语感').props.onClick();
  await growthApp.flush();
  assert.ok(growthApp.text().includes('个性成长未启用'));
  assert.equal(traitRequests.length+sampleRequests.length,0);
  assert.equal(growthApp.find(node=>node.props.role==='alert').length,0);

  growthApp.findButton('设置').props.onClick();
  await growthApp.flush();
  const moodSwitch=()=>growthApp.find(node=>node.type==='label'&&render(node).includes('按真实互动调整语气'))[0]
    .children.flatMap(node=>node?.children??[]).find(node=>node?.type==='input');
  assert.equal(moodSwitch().props.checked,false);
  snapshot={...snapshot,growthEnabled:true};
  moodSwitch().props.onChange({target:{checked:true}});
  await growthApp.flush();
  assert.equal(moodSwitch().props.checked,true);
  growthApp.findButton('羽羽').props.onClick();
  await growthApp.flush();
  growthApp.findButton('成长与高光语感').props.onClick();
  await growthApp.flush();
  assert.deepEqual([traitRequests.length,sampleRequests.length],[1,1]);
  growthApp.findButton('刷新').props.onClick();
  await growthApp.flush();
  assert.deepEqual([traitRequests.length,sampleRequests.length],[2,2]);
  traitRequests[1]({data:{items:[{id:'new',stage:'stable',kind:'interest',text:'最新成长内容'}]}});
  sampleRequests[1]({data:{items:[],approvedCount:2,limit:5}});
  await growthApp.flush();
  traitRequests[0]({data:{items:[{id:'old',stage:'candidate',kind:'interest',text:'过期成长内容'}]}});
  sampleRequests[0]({data:{items:[],approvedCount:0,limit:5}});
  await growthApp.flush();
  assert.match(growthApp.text(),/最新成长内容/u);
  assert.ok(growthApp.text().includes('已启用 2 / 5'));
  assert.doesNotMatch(growthApp.text(),/过期成长内容/u);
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

  find(n => n.type === 'button' && n.props.role === 'tab' && render(n) === '设置')[0].props.onClick();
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
  for (const label of ['联网搜索与网页阅读', '总开关', '私聊可用', '群聊可用', '允许安全读取公开网页链接（SSRF 防护）',
    '每轮最多搜索次数', '摘要截断字数', '超时秒数', '搜索调用15', '搜索成功12', '搜索拦截3']) {
    assert.ok(page.includes(label), label);
  }
  assert.doesNotMatch(page, /B 站见闻（按需查阅）|反向公开兴趣|B 站动态同步与视频分享|主动找主人与早晚安/u);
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

  // 切换到「脱敏兴趣与身份对齐」子标签测试反向兴趣与对齐
  find(n => n.type === 'button' && render(n).includes('脱敏兴趣与身份对齐'))[0].props.onClick();
  await flush();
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

  // 切换到「动态与视频分享」子标签测试 B 站推送设置与预览外发
  find(n => n.type === 'button' && render(n).includes('动态与视频分享'))[0].props.onClick();
  await flush();
  const biliPushForm = () => find(n => n.type === 'form' && render(n).includes('保存 B 站推送设置'))[0];
  const biliPushInput = label => find(n => n.type === 'input', find(n => n.type === 'label' && render(n).includes(label), biliPushForm())[0])[0];
  for (const label of ['B 站动态同步与视频分享', 'B 站新动态同步', 'B 站高分视频分享', '附带可点击 B 站链接',
    '群每日分享上限', '动态轮询秒数', '视频最低评分', 'BV 去重天数', '最近动态检查', '最近视频分享']) {
    assert.ok(render(tree).includes(label), label);
  }
  assert.doesNotMatch(render(biliPushForm()), /样例私聊/);
  const firstGroup = () => find(n => n.type === 'input', find(n => n.props?.className === 'yuyu-subcard' && render(n).includes('同步动态的群'), biliPushForm())[0])[0];
  assert.equal(firstGroup().props.checked, false);
  firstGroup().props.onChange({ target: { checked: true } });
  biliPushInput('视频最低评分').props.onChange({ target: { value: '16' } });
  await biliPushForm().props.onSubmit({ preventDefault() {} });
  assert.deepEqual(posted.filter(p => p.action === 'configure').at(-1).values, {
    biliBridge: { dynamicsAllowedGroups: ['fixture-opt-in'], shareMinScore: 16 },
  });
  for (const [index, [readOp, sendOp]] of [['previewDynamics', 'pollDynamics'], ['previewShare', 'triggerShare']].entries()) {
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
    assert.match(render(tree), /已排队 1 条消息/u);
  }

  // 切换到「会话与提醒 → 找主人与定时提醒」子标签验证主动触达与早晚安设置
  find(n => n.type === 'button' && n.props.role === 'tab' && render(n) === '会话与提醒')[0].props.onClick();
  await flush();
  find(n => n.type === 'button' && render(n).includes('找主人与定时提醒'))[0].props.onClick();
  await flush();
  const proactiveForm = () => find(n => n.type === 'form' && render(n).includes('保存找主人设置'))[0];
  const proactiveInput = label => find(n => n.type === 'input', find(n => n.type === 'label' && render(n).includes(label), proactiveForm())[0])[0];
  assert.match(render(proactiveForm()), /主人私聊挂念回访.*约定时段过去后.*主人每日上限/u);
  assert.equal(proactiveInput('主人私聊挂念回访').props.checked, false);
  proactiveInput('主人私聊挂念回访').props.onChange({ target: { checked: true } });
  for (const label of ['主动找主人与早晚安', '主人定时提醒', '暂停全部主动触达', '私聊主动找主人',
    '安静时段开始', '安静时段结束', '主人每日上限', '空闲间隔分钟', '未回退避次数',
    '今日找主人1 / 2', '早安问候（不占主动上限）', '晚安问候（不占主动上限）', '接收 B 站/记忆系统告警',
    '早安时间', '晚安时间', '问候窗口分钟', '今日主动失败0', '今日主人投递总失败2', '今日早安发送失败', '今日晚安未发送']) {
    assert.ok(render(tree).includes(label), label);
  }
  proactiveInput('暂停全部主动触达').props.onChange({ target: { checked: true } });
  proactiveInput('安静时段开始').props.onChange({ target: { value: '22:15' } });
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
  });
  const outreachSubcard = () => find(n => n.props?.className === 'yuyu-subcard' && render(n).includes('主动找主人'))[0];
  const beforeOutreach = posted.length;
  await find(n => n.type === 'button' && render(n) === '预览候选（只读）', outreachSubcard())[0].props.onClick();
  assert.deepEqual(posted.slice(beforeOutreach), [{ action: 'proactive', values: { op: 'previewOutreach' } }]);
  await find(n => n.type === 'button' && render(n).startsWith('立即发送 ·'), outreachSubcard())[0].props.onClick();
  await find(n => n.type === 'button' && render(n) === '确认发送')[0].props.onClick();
  assert.deepEqual(posted.filter(p => p.action === 'proactive').at(-1), { action: 'proactive', values: { op: 'triggerOutreach' } });
  assert.match(render(tree), /正在生成消息/u);
  const greetingCard = () => find(n => n.props?.className === 'yuyu-subcard' && render(n).includes('早安与晚安问候'))[0];
  const greetingButton = label => find(n => n.type === 'button' && render(n) === label, greetingCard())[0];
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
  assert.ok(memHtml.includes('羽羽的人物手帐（活人物档案）'));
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
  assert.ok(render(field('人物名片列表')).includes('小夏'));
  assert.equal(find(n => n.type === 'button' && n.props?.role === 'option' && n.props?.['aria-selected'] === true && render(n).includes('小夏')).length, 1);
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
  assert.equal(field('新增人物卡内容').props.value, '', '切换人物应清空旧人物草稿，防止误写给别人');
  choose(field('新增人物卡内容'), '演出前准备好曲谱');
  await form().props.onSubmit({ preventDefault() {} });
  await flush();
  assert.equal(growthAdds()[1].subject, 'xia');
  assert.equal(growthAdds()[1].scope, scopeXia);
  assert.equal(Object.hasOwn(growthAdds()[1], 'visibility'), false);

  choose(field('筛选人物'), '无匹配');
  assert.equal(field('人物名片列表'), undefined);
  assert.match(render(tree), /没有匹配的人物/u);
  assert.equal(form(), undefined);
  assert.equal(button('确认导入'), undefined);

  choose(field('筛选人物'), '主人');
  await flush();
  assert.equal(find(n => n.type === 'button' && n.props?.role === 'option' && n.props?.['aria-selected'] === true && render(n).includes('主人')).length, 1);
  assert.equal(draftCheckbox().props.checked, false);
  assert.equal(field('编辑人物条目'), undefined);
  assert.equal(importCheckbox('喜欢下雨读书').props.checked, false);
});

test('v3.7.0 总览页顶部直接展示今日与 7 日 Token 消耗、缓存命中率及 B 站只读明细', () => {
  const html = renderPanel({
    ...fixture,
    tokenUsage: {
      todayDay: '2026-12-06',
      today: {
        totalTokens: 182400,
        inputTokens: 24000,
        cacheReadTokens: 150000,
        cacheWriteTokens: 0,
        outputTokens: 8400,
        calls: 22,
        cacheHitRate: 86.2,
        chat: { totalTokens: 150000, inputTokens: 20000, cacheReadTokens: 124000, outputTokens: 6000, calls: 15 },
        background: { totalTokens: 32400, inputTokens: 4000, cacheReadTokens: 26000, outputTokens: 2400, calls: 7 },
      },
      last7Days: {
        totalTokens: 1280000,
        inputTokens: 180000,
        cacheReadTokens: 1020000,
        outputTokens: 80000,
        calls: 140,
        avgPerDay: 182857,
        series: [
          { day: '2026-12-05', totalTokens: 210000, chatTokens: 180000, backgroundTokens: 30000 },
          { day: '2026-12-06', totalTokens: 182400, chatTokens: 150000, backgroundTokens: 32400 },
        ],
      },
      bili: { available: true, day: '2026-12-06', tokens: 6709090, cost: 0.76 },
    },
  }, 'overview');
  for (const label of ['今日 Token', '182k', '命中率 86.2%', '近 7 天 Token', '1.28M',
    'Token 消耗概览', '微信对话', '后台任务', 'B 站（只读）', '6.71M', '¥0.76', '近 7 天微信 + 后台走势']) {
    assert.ok(html.includes(label), '总览页缺少：' + label);
  }
  assert.ok(html.indexOf('今日 Token') < html.indexOf('微信状态'), 'Token KPI 应位于总览页顶部');

  // 边界校验：B 站合法 0 用量显示 0 而非暂无今日记录；仅 totalTokens 时不把未知量画成输出
  const edgeHtml = renderPanel({
    ...fixture,
    tokenUsage: {
      todayDay: '2026-12-06',
      today: {
        totalTokens: 100, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 20, outputTokens: 0, calls: 1, cacheHitRate: 0,
        chat: { totalTokens: 100, inputTokens: 0, cacheReadTokens: 0, outputTokens: 0, calls: 1 },
        background: { totalTokens: 0, inputTokens: 0, cacheReadTokens: 0, outputTokens: 0, calls: 0 },
      },
      last7Days: { totalTokens: 100, inputTokens: 0, cacheReadTokens: 0, outputTokens: 0, calls: 1, avgPerDay: 14, series: [] },
      bili: { available: true, day: '2026-12-06', tokens: 0, cost: 0 },
    },
  }, 'overview');
  assert.ok(edgeHtml.includes('缓存写入 20'), '应单独显示缓存写入');
  assert.ok(edgeHtml.includes('未分类 80'), '未知差额应记为未分类，而非算作输出');
  assert.ok(!edgeHtml.includes('暂无今日记录'), 'B 站合法 0 记录不应显示暂无今日记录');
});

test('v3.7.0 成长页将高光语感样本置顶并默认折叠已停用成长条目', () => {
  const html = renderPanel({
    ...fixture,
    memoryEnabled: true,
    growthEnabled: true,
  }, 'growth', {
    selfGrowth: {
      items: [
        { id: 't-active', kind: 'interest', stage: 'stable', text: '聊到游戏话题会兴致勃勃', reason: '多轮自然形成', evidence: [] },
        { id: 't-arch', kind: 'style', stage: 'archived', text: '旧版已停用的冗余规则', reason: '已停用', evidence: [] },
      ],
      highlights: {
        approvedCount: 1,
        limit: 5,
        items: [{ id: 'h-1', status: 'approved', scene_tag: '群聊接梗', context_hint: '有人开玩笑', reply_text: '就你嘴贫' }],
      },
    },
  });
  assert.ok(html.includes('高光语感样本'));
  assert.ok(html.includes('就你嘴贫'));
  assert.ok(html.indexOf('高光语感样本') < html.indexOf('羽羽自己的成长'), '高光语感样本应位于成长页最上方');
  assert.ok(html.indexOf('羽羽自己的成长') < html.indexOf('她形成了什么'), '羽羽自己的成长应位于成长记事上方');
  assert.ok(html.includes('聊到游戏话题会兴致勃勃'));
  assert.ok(html.includes('显示已停用（1）'));
  assert.ok(!html.includes('旧版已停用的冗余规则'), '已停用条目默认应折叠隐藏');
});

test('v3.7.0 找主人页定时提醒支持创建与取消，记忆页人物档案移除重复空壳并支持群内关系管理', async () => {
  const posted = [];
  const scopeGroup = JSON.stringify(['acct', 'group', '100@chatroom']);
  const scopes = [{ chatType: 'group', chatId: '100@chatroom', name: '好友群', scope: scopeGroup }];
  const statusData = {
    ...fixture,
    memoryEnabled: true,
    dispatcher: { ...fixture.dispatcher, groupMemory: { enabled: true, contextTurns: 6, contextChars: 800, recallCharacters: 240 } },
    peers: [{ chatType: 'private', chatId: 'owner', name: '主人', isMaster: true, replying: true }],
    capabilities: { proactive: DEFAULT_PROACTIVE, biliBridge: DEFAULT_BILI_BRIDGE },
    proactive: {
      enabled: true, active: true, paused: false, dailyOwnerCount: 0, unansweredStreak: 0,
      reminders: {
        pending: [{ id: '11111111-1111-4111-8111-111111111111', text: '晚上吃药', dueAt: 1796572800000, status: 'pending' }],
        recent: [
          { id: '22222222-2222-4222-8222-222222222222', text: '失败提醒样例', dueAt: 1796560000000, status: 'fired', deliveryStatus: 'failed' },
          { id: '33333333-3333-4333-8333-333333333333', text: '待核对提醒样例', dueAt: 1796561000000, status: 'fired', deliveryStatus: 'unknown' },
          { id: '44444444-4444-4444-8444-444444444444', text: '已送达提醒样例', dueAt: 1796562000000, status: 'fired', deliveryStatus: 'confirmed' },
        ],
      },
    },
  };
  let rootComponent = null;
  let tree = null;
  const states = new Map();
  const refs = new Map();
  const effects = [];
  const activeComponents = new Set();
  const stack = [];
  let cursor = 0;
  const getKey = () => `${stack.at(-1)}#${cursor++}`;
  let rerender;
  let rendering = false;
  let needsRender = false;
  const StatefulReact = {
    Fragment: Symbol('Fragment'),
    createElement(type, props, ...children) { return { type, props: props ?? {}, children: children.flat() }; },
    useState(initial) {
      const k = getKey();
      if (!states.has(k)) states.set(k, typeof initial === 'function' ? initial() : initial);
      return [states.get(k), next => {
        const prev = states.get(k);
        const val = typeof next === 'function' ? next(prev) : next;
        if (!Object.is(prev, val)) {
          states.set(k, val);
          if (rendering) needsRender = true;
          else rerender();
        }
      }];
    },
    useRef(initial) { const k = getKey(); if (!refs.has(k)) refs.set(k, { current: initial }); return refs.get(k); },
    useCallback(fn) { return fn; },
    useEffect(fn, deps) {
      const k = getKey();
      const prev = refs.get(k);
      if (!prev || !deps || !prev.deps || deps.some((d, i) => !Object.is(d, prev.deps[i]))) {
        effects.push(() => { prev?.cleanup?.(); const c = fn(); refs.set(k, { deps, cleanup: typeof c === 'function' ? c : null }); });
      }
    },
  };
  const renderTree = node => {
    if (node == null || typeof node !== 'object') return node;
    if (Array.isArray(node)) return node.map(renderTree);
    if (typeof node.type === 'function') {
      const name = node.type.name || 'Anon';
      stack.push(name);
      activeComponents.add(name);
      cursor = 0;
      const out = renderTree(node.type({ ...node.props, children: node.children }));
      stack.pop();
      return out;
    }
    return { ...node, props: { ...node.props }, children: (node.children ?? []).map(renderTree) };
  };
  rerender = () => {
    if (rendering) { needsRender = true; return; }
    rendering = true;
    try {
      let guard = 0;
      do {
        needsRender = false;
        effects.length = 0;
        activeComponents.clear();
        tree = renderTree(StatefulReact.createElement(rootComponent, { uiWorkspace: { openSession() {} } }));
        const run = effects.splice(0);
        for (const fn of run) fn();
      } while (needsRender && ++guard < 12);
    } finally {
      rendering = false;
    }
  };
  const flush = async () => { for (let i = 0; i < 6; i++) await new Promise(r => setTimeout(r, 0)); };
  let entry = null;
  const win = { __ModuleLoader__: { load(value) { entry = value; } } };
  const doc = { createElement: () => ({ dataset: {}, textContent: '', remove() {} }), head: { append() {} } };
  const mockFetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    posted.push(body);
    if (body.action === 'status') return { ok: true, json: async () => statusData };
    if (body.action === 'lexicon' && body.values?.op === 'list') {
      return { ok: true, json: async () => ({ items: [{ id: 'lex-1', chatId: '100@chatroom', chatName: '好友群', term: '开黑', meaning: '一起打游戏', status: 'confirmed', occurrences: 3 }], groups: [{ chatId: '100@chatroom', name: '好友群' }] }) };
    }
    if (body.action === 'memory' && body.values?.op === 'people') {
      return { ok: true, json: async () => ({ scopes, items: [
        { uid: 'bot-empty', displayName: '路人甲', growthCount: 0, relationCount: 0, notes: 0, isOwner: false, chats: ['group:999@chatroom'] },
        { uid: 'owner', displayName: '主人', growthCount: 1, relationCount: 1, notes: 0, isOwner: true, chats: ['private:owner', 'group:100@chatroom'] },
        { uid: 'friend', displayName: '老友', growthCount: 1, relationCount: 1, notes: 0, isOwner: false, chats: ['group:100@chatroom'] },
        { uid: 'outsider', displayName: '外群路人', growthCount: 1, relationCount: 0, notes: 0, isOwner: false, chats: ['group:999@chatroom'] },
      ] }) };
    }
    if (body.action === 'memory' && body.values?.op === 'person') {
      return { ok: true, json: async () => ({
        uid: body.values.uid, isOwner: body.values.uid === 'owner', scopes, entries: [], legacyNotes: [], previews: [],
        relations: [{ id: 'rel-1', scope: scopeGroup, scopeLabel: '群聊 · 好友群', chatId: '100@chatroom',
          otherUid: 'friend', otherName: '老友', relation: '大学室友', quote: '我们一个寝室的' }],
      }) };
    }
    return { ok: true, json: async () => ({ ok: true }) };
  };
  new Function('window', 'document', 'setInterval', 'clearInterval', 'fetch', 'AbortController', 'React', 'require', source)(
    win, doc, () => 0, () => {}, mockFetch, AbortController, StatefulReact, () => StatefulReact,
  );
  entry.factory(() => StatefulReact).apply({
    uiWorkspace: { openSession() {} },
    slots: { inject(_n, fn2) { fn2(); }, register(opts, comp) { if (opts.name === 'main') rootComponent = comp; return () => {}; } },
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

  // 1) 会话与提醒 → 找主人与定时提醒：提醒展示、真实投递状态、越界分钟禁用、带幂等键添加、以及取消失败不假报成功
  find(n => n.type === 'button' && n.props.role === 'tab' && render(n) === '会话与提醒')[0].props.onClick();
  await flush();
  find(n => n.type === 'button' && render(n).includes('找主人与定时提醒'))[0].props.onClick();
  await flush();
  const proHtml = render(tree);
  assert.ok(proHtml.includes('晚上吃药'));
  assert.ok(proHtml.includes('发送失败') && proHtml.includes('待核对') && proHtml.includes('已送达'), '应按真实 deliveryStatus 展示最近提醒状态');
  find(n => n.props?.['aria-label'] === '提醒内容')[0].props.onChange({ target: { value: '半小时后看锅' } });
  find(n => n.props?.['aria-label'] === '相对分钟数')[0].props.onChange({ target: { value: '50000' } });
  assert.equal(find(n => n.type === 'button' && render(n).includes('添加提醒'))[0].props.disabled, true, '超过 30 天应禁用提交');
  find(n => n.props?.['aria-label'] === '相对分钟数')[0].props.onChange({ target: { value: '30' } });
  await find(n => n.type === 'form' && render(n).includes('添加提醒'))[0].props.onSubmit({ preventDefault() {} });
  await flush();
  const createdReminder = posted.filter(p => p.action === 'reminderCreate').at(-1).values;
  assert.equal(createdReminder.text, '半小时后看锅');
  assert.equal(createdReminder.inMinutes, 30);
  assert.match(createdReminder.idempotencyKey, /^panel:/u, '面板创建提醒应携带幂等键');
  find(n => n.type === 'button' && render(n) === '取消')[0].props.onClick();
  await flush();
  assert.deepEqual(posted.filter(p => p.action === 'reminderCancel').at(-1).values, { id: '11111111-1111-4111-8111-111111111111' });
  // 验证主人触达二次确认携带 expectedOwnerChatId
  const ownerOutreachCard = find(n => n.props?.className === 'yuyu-subcard' && render(n).includes('主动找主人'))[0];
  find(n => n.type === 'button' && render(n).startsWith('立即发送 ·'), ownerOutreachCard)[0].props.onClick();
  await find(n => n.type === 'button' && render(n) === '确认发送')[0].props.onClick();
  await flush();
  assert.deepEqual(posted.filter(p => p.action === 'proactive').at(-1).values, { op: 'triggerOutreach', expectedOwnerChatId: 'owner' });

  // 2) 记忆页：不再渲染方向写反的重复人物档案空壳，默认过滤空档案，群内关系下拉仅列本群成员，切到按群用语子标签正常加载群用语
  find(n => n.type === 'button' && n.props.role === 'tab' && render(n) === '记忆')[0].props.onClick();
  await flush();
  const memHtml = render(tree);
  assert.ok(!memHtml.includes('可在上方「人物档案与【关于TA】视图」'), '不应再出现方向写反的重复人物档案卡片');
  assert.ok(memHtml.includes('有档案 3 / 共见过 4 人'));
  const personList = find(n => n.props?.['aria-label'] === '人物名片列表')[0];
  const personButtons = find(n => n.type === 'button' && n.props?.role === 'option');
  assert.equal(personButtons[0].props['aria-selected'], true, '主人应默认置顶选中');
  assert.ok(render(personButtons[0]).includes('主人'));
  assert.ok(!render(personList).includes('路人甲'), '无档案的空壳人物默认应隐藏');
  assert.ok(memHtml.includes('群内人物关系（按群隔离）'));
  assert.ok(memHtml.includes('和 老友：大学室友'));
  const relOtherSelect = find(n => n.props?.['aria-label'] === '关系另一方')[0];
  assert.ok(render(relOtherSelect).includes('老友'), '同群成员应在关系下拉中');
  assert.ok(!render(relOtherSelect).includes('外群路人'), '不在目标群的成员不应出现在关系下拉中');
  relOtherSelect.props.onChange({ target: { value: 'friend' } });
  find(n => n.props?.['aria-label'] === '群内关系描述')[0].props.onChange({ target: { value: '游戏搭子' } });
  await find(n => n.type === 'form' && render(n).includes('添加关系'))[0].props.onSubmit({ preventDefault() {} });
  await flush();
  assert.deepEqual(posted.filter(p => p.action === 'memory' && p.values?.op === 'relationAdd').at(-1).values, {
    op: 'relationAdd', scope: scopeGroup, subjectA: 'owner', subjectB: 'friend', relation: '游戏搭子', quote: '管理员补充关系：游戏搭子',
  });
  find(n => n.type === 'button' && render(n) === '移除')[0].props.onClick();
  await flush();
  assert.deepEqual(posted.filter(p => p.action === 'memory' && p.values?.op === 'relationRemove').at(-1).values, {
    op: 'relationRemove', id: 'rel-1',
  });
  find(n => n.type === 'button' && render(n).includes('按群用语审核'))[0].props.onClick();
  await flush();
  assert.ok(posted.some(p => p.action === 'lexicon' && p.values?.op === 'list'), '开启群记忆后 GroupLexiconCard 应正常请求 lexicon:list');
  assert.ok(render(tree).includes('开黑'), '应渲染群用语词条');
});

test('panel overview and settings render low-power hang controls and blackout linkage', async () => {
  let entry = null;
  let rootComponent = null;
  let tree = null;
  const slots = new Map();
  let cursor = 0;
  let rendering = false;
  let needsRender = false;
  const posted = [];
  let lpState = {
    supported: true,
    active: false,
    blackoutRunning: false,
    virtualScreenActive: false,
    virtualDisplay: {
      installed: true,
      active: true,
      onlyVirtual: false,
      friendlyName: 'VDD by MTT',
      monitorPath: '\\\\?\\DISPLAY#MTT1337#UID256',
      gdiDeviceName: '\\\\.\\DISPLAY20',
      physicalTargets: [],
    },
    preset: 'balanced',
    presetLabel: '均衡省电',
    presetSummary: '关睿频 · 1.8GHz · 节能 95%',
    config: {
      preset: 'balanced',
      lowerRefreshRate: true,
      targetRefreshHz: 60,
      keepAwake: true,
      dimInternalDisplay: false,
      targetBrightness: 0,
      withBlackout: false,
      blackoutDimInternal: true,
      restoreOnBlackoutExit: true,
      withVirtualScreen: false,
      restoreOnVirtualExit: true,
      restoreOnExit: true,
    },
    activeScheme: { guid: '381b4222-f694-41f0-9685-ff5bb260df2e', name: '平衡', active: true },
    displays: [
      { deviceName: '\\\\.\\DISPLAY1', primary: true, width: 2560, height: 1440, frequency: 275, supportedFrequencies: [60, 275] },
      { deviceName: '\\\\.\\DISPLAY2', primary: false, width: 2560, height: 1600, frequency: 300, supportedFrequencies: [60, 300] },
    ],
    savedDisplays: [],
    keepAwakeActive: false,
    lastError: null,
  };
  const rerender = () => {
    if (rendering) { needsRender = true; return; }
    rendering = true;
    try {
      let guard = 0;
      do {
        needsRender = false;
        cursor = 0;
        tree = rootComponent({ uiWorkspace: { openSession() {} } });
      } while (needsRender && ++guard < 12);
    } finally {
      rendering = false;
    }
  };
  const StatefulReact = {
    Fragment: 'fragment',
    createElement(type, props, ...children) {
      if (typeof type === 'function') return type({ ...(props ?? {}), children: children.flat() });
      return { type, props: props ?? {}, children: children.flat() };
    },
    useState(initial) {
      const idx = cursor++;
      if (!slots.has(idx)) slots.set(idx, typeof initial === 'function' ? initial() : initial);
      return [slots.get(idx), v => {
        const prev = slots.get(idx);
        const next = typeof v === 'function' ? v(prev) : v;
        if (!Object.is(prev, next)) { slots.set(idx, next); rerender(); }
      }];
    },
    useRef(initial) {
      const idx = cursor++;
      if (!slots.has(idx)) slots.set(idx, { current: initial });
      return slots.get(idx);
    },
    useCallback(fn, deps) {
      const idx = cursor++;
      const prev = slots.get(idx);
      const changed = !prev || !deps || deps.some((d, i) => !Object.is(d, prev.deps[i]));
      if (changed) slots.set(idx, { fn, deps: deps ?? [] });
      return slots.get(idx).fn;
    },
    useMemo(fn, deps) {
      const idx = cursor++;
      const prev = slots.get(idx);
      const changed = !prev || !deps || deps.some((d, i) => !Object.is(d, prev.deps[i]));
      if (changed) slots.set(idx, { val: fn(), deps: deps ?? [] });
      return slots.get(idx).val;
    },
    useEffect(fn, deps) {
      const idx = cursor++;
      const prev = slots.get(idx);
      const changed = !prev || !deps || deps.some((d, i) => !Object.is(d, prev[i]));
      if (changed) { slots.set(idx, deps ?? []); fn(); }
    },
  };
  const flush = async () => { for (let i = 0; i < 6; i++) await new Promise(r => setTimeout(r, 0)); };
  const win = { __ModuleLoader__: { load(m) { entry = m; } } };
  const doc = { createElement: () => ({ dataset: {}, remove() {} }), head: { append() {} }, getElementById: () => null };
  const mockFetch = async (_url, opts) => {
    const body = JSON.parse(opts.body);
    posted.push(body);
    if (body.action === 'status') {
      return { ok: true, json: async () => ({
        state: 'ready', stateSince: 1, peers: [], capabilities: { lowPower: lpState.config }, lowPower: lpState,
      }) };
    }
    if (body.action === 'lowPower') {
      if (body.values.op === 'enable' || (body.values.op === 'startBlackout' && body.values.enableLowPower)) {
        lpState = {
          ...lpState,
          active: true,
          blackoutRunning: body.values.op === 'startBlackout' || body.values.withBlackout === true,
          keepAwakeActive: true,
          activeScheme: { guid: '11111111-2222-3333-4444-000000000001', name: 'Yuyu Low Power', active: true },
          savedDisplays: lpState.displays.map(d => ({ deviceName: d.deviceName, width: d.width, height: d.height, frequency: d.frequency })),
          displays: lpState.displays.map(d => ({ ...d, frequency: 60 })),
        };
      } else if (body.values.op === 'disable' || body.values.op === 'forceRestore') {
        lpState = {
          ...lpState,
          active: false,
          blackoutRunning: false,
          keepAwakeActive: false,
          activeScheme: { guid: '381b4222-f694-41f0-9685-ff5bb260df2e', name: '平衡', active: true },
          displays: [
            { deviceName: '\\\\.\\DISPLAY1', primary: true, width: 2560, height: 1440, frequency: 275, supportedFrequencies: [60, 275] },
            { deviceName: '\\\\.\\DISPLAY2', primary: false, width: 2560, height: 1600, frequency: 300, supportedFrequencies: [60, 300] },
          ],
          savedDisplays: [],
        };
      }
      return { ok: true, json: async () => lpState };
    }
    if (body.action === 'configure' && body.values?.lowPower) {
      lpState = { ...lpState, preset: body.values.lowPower.preset, config: { ...lpState.config, ...body.values.lowPower } };
      return { ok: true, json: async () => ({ capabilities: { lowPower: lpState.config }, lowPower: lpState }) };
    }
    return { ok: true, json: async () => ({ ok: true }) };
  };
  new Function('window', 'document', 'setInterval', 'clearInterval', 'fetch', 'AbortController', 'React', 'require', source)(
    win, doc, () => 0, () => {}, mockFetch, AbortController, StatefulReact, () => StatefulReact,
  );
  entry.factory(() => StatefulReact).apply({
    uiWorkspace: { openSession() {} },
    slots: { inject(_n, fn2) { fn2(); }, register(opts, comp) { if (opts.name === 'main') rootComponent = comp; return () => {}; } },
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

  // Overview renders LowPowerQuickCard with 275Hz/300Hz display chips, virtual display controls, and blackout button
  const ovHtml = render(tree);
  assert.ok(ovHtml.includes('低功耗挂机模式'));
  assert.ok(ovHtml.includes('275Hz') && ovHtml.includes('300Hz'));
  assert.ok(ovHtml.includes('低功耗 + 虚拟屏真熄屏'));
  assert.ok(ovHtml.includes('隐藏虚拟屏（平时隐形）'));

  // Trigger blackout button from Overview (strictly passes withVirtualScreen: false)
  find(n => n.type === 'button' && render(n).includes('黑屏遮罩'))[0].props.onClick();
  await flush();
  assert.deepEqual(posted.filter(p => p.action === 'lowPower').at(-1).values, { op: 'startBlackout', enableLowPower: true, withVirtualScreen: false });
  const ovActive = render(tree);
  assert.ok(ovActive.includes('低功耗运行中') && ovActive.includes('黑屏遮罩中') && ovActive.includes('60Hz（原 275Hz）'));

  // Switch to Settings tab and inspect LowPowerSettingsCard including 15s safe trial
  find(n => n.type === 'button' && n.props.role === 'tab' && render(n) === '设置')[0].props.onClick();
  await flush();
  const setHtml = render(tree);
  assert.ok(setHtml.includes('低功耗挂机、虚拟屏真熄屏与黑屏联动'));
  assert.ok(setHtml.includes('15 秒安全试用真熄屏'));
  assert.ok(setHtml.includes('极致静音') && setHtml.includes('均衡省电') && setHtml.includes('温和降耗'));
  assert.ok(setHtml.includes('退出黑屏遮罩时同步恢复满血模式'));

  // Select ultra preset and save config
  find(n => n.type === 'button' && render(n).includes('极致静音'))[0].props.onClick();
  await find(n => n.type === 'form' && render(n).includes('保存低功耗设置'))[0].props.onSubmit({ preventDefault() {} });
  await flush();
  const savedCfg = posted.filter(p => p.action === 'configure').at(-1).values.lowPower;
  assert.equal(savedCfg.preset, 'ultra');
  assert.equal(savedCfg.lowerRefreshRate, true);
  assert.equal(savedCfg.restoreOnExit, true);
});

test('3.7.6 会话页显示绑定模型徽标，设置页始终可见会话轮转与成长省 Token 卡片', () => {
  const rich = {
    ...fixture,
    growthEnabled: true,
    growthToolsEnabled: false,
    peers: [
      {
        chatId: 'owner_wx', name: '主人私聊', chatType: 'private', focusPolicy: 'background-only',
        isMaster: true, replying: true, sessionId: 's-owner',
        modelSelection: { provider: 'google', model: 'gemini-3.8-flash', reasoningEffort: 'low' },
      },
      {
        chatId: '56069324672@chatroom', name: '测试群', chatType: 'group', focusPolicy: 'background-only',
        groupMode: 'regular', isMaster: false, replying: true, sessionId: 's-group',
        modelSelection: { provider: 'google-free', model: 'gemini-3.5-flash-lite' },
      },
    ],
    dispatcher: {
      ...fixture.dispatcher,
      sparseGroupCapture: true,
      sessionRotation: { enabled: true, maxTurns: 20, maxChars: 40000, summaryEvery: 30 },
    },
    capabilities: {
      ...fixture.capabilities,
      sessionRotation: { enabled: true, maxTurns: 20, maxChars: 40000, summaryEvery: 30 },
      memoryGrowth: { enabled: true, toolsEnabled: false },
    },
  };
  const sessionsHtml = renderPanel(rich, 'sessions');
  assert.ok(sessionsHtml.includes('gemini-3.8-flash · low'), '会话页应显示带思考档位的绑定模型徽标');
  assert.ok(sessionsHtml.includes('gemini-3.5-flash-lite'), '会话页应显示群聊绑定模型徽标');

  const settingsHtml = renderPanel(rich, 'settings');
  assert.ok(settingsHtml.includes('成长系统与省 Token'), '设置页应渲染成长与省 Token 卡片');
  assert.ok(settingsHtml.includes('轻量省 Token'), '默认关闭实时成长写入工具时应标示轻量省 Token');
  assert.ok(settingsHtml.includes('后台性格演化与高光语感'));
  assert.ok(settingsHtml.includes('聊天期实时成长写入工具（默认关闭以省 Token）'));
  assert.ok(settingsHtml.includes('会话轮转'), 'sparseGroupCapture=true 时会话轮转卡片也应始终可见');
  assert.ok(settingsHtml.includes('启用会话轮转（自动换新会话并继承当前模型）'), '会话轮转开关应说明自动继承模型');
  assert.ok(settingsHtml.includes('填入推荐值（20轮/4万字）'), '会话轮转卡片应提供推荐省 Token 参数按钮');
});

function mountPanelApp(handler) {
  const posted = [];
  const slots = new Map();
  const pendingEffects = [];
  let activeKeys = new Set();
  let tree = null, rootComponent = null, currentCtx = null, rendering = false, dirty = false, entry = null;
  const rerender = () => {
    dirty = true;
    if (rendering || !rootComponent) return;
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
    return { type: node.type, props: nextProps, children: (node.children ?? []).map((c, idx) => expand(c, pathKey + '>' + idx)) };
  }
  const StatefulReact = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat() }),
    useState(initial) {
      const cur = currentCtx, i = cur.idx++;
      if (!(i in cur.list)) cur.list[i] = { kind: 'state', val: typeof initial === 'function' ? initial() : initial };
      const st = cur.list[i];
      return [st.val, updater => { const next = typeof updater === 'function' ? updater(st.val) : updater; if (!Object.is(next, st.val)) { st.val = next; rerender(); } }];
    },
    useRef(initial) {
      const cur = currentCtx, i = cur.idx++;
      if (!(i in cur.list)) cur.list[i] = { kind: 'ref', val: { current: initial } };
      return cur.list[i].val;
    },
    useCallback(fn, deps) {
      const cur = currentCtx, i = cur.idx++, prev = cur.list[i];
      if (!prev || !deps || !prev.deps || deps.length !== prev.deps.length || deps.some((d, idx) => !Object.is(d, prev.deps[idx]))) {
        cur.list[i] = { kind: 'cb', val: fn, deps };
      }
      return cur.list[i].val;
    },
    useEffect(fn, deps) {
      const cur = currentCtx, i = cur.idx++, prev = cur.list[i];
      const changed = !prev || !deps || !prev.deps || deps.length !== prev.deps.length || deps.some((d, idx) => !Object.is(d, prev.deps[idx]));
      if (!prev) cur.list[i] = { kind: 'effect', deps, cleanup: null };
      else cur.list[i].deps = deps;
      if (changed) pendingEffects.push({ entry: cur.list[i], fn });
    },
  };
  const flush = async () => { for (let i = 0; i < 6; i++) await new Promise(r => setTimeout(r, 0)); };
  new Function('window', 'document', 'setInterval', 'clearInterval', 'fetch', 'AbortController', 'React', 'require', source)(
    { __ModuleLoader__: { load(m) { entry = m; } } },
    { createElement: () => ({ dataset: {}, remove() {} }), head: { append() {} }, getElementById: () => null },
    () => 0, () => {},
    async (url, opts) => {
      const body = JSON.parse(opts.body);
      posted.push({ url, ...body });
      const res = await handler(body, url);
      const ok = res?.ok !== false;
      const jsonData = res?.data ?? res ?? { ok: true };
      return { ok, status: res?.status ?? (ok ? 200 : 400), json: async () => jsonData };
    },
    AbortController, StatefulReact, () => StatefulReact,
  );
  entry.factory(() => StatefulReact).apply({
    uiWorkspace: { openSession() {} },
    slots: { inject(_n, fn2) { fn2(); }, register(opts, comp) { if (opts.name === 'main') rootComponent = comp; return () => {}; } },
  });
  rerender();
  const find = pred => {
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
  return { posted, flush, find, text: () => render(tree) };
}

test('3.7.9 日记页渲染模型路由设置并支持切换指定模型与自动模式', async () => {
  const { Panel, React } = loadPanel(fixture);
  const customView = {
    date: '2026-12-12',
    latest: '2026-12-12',
    time: '23:05',
    mode: 'same-day',
    modelConfig: { mode: 'custom', provider: 'google-free', model: 'gemini-3.5-flash-lite' },
    effectiveRoute: { provider: 'google-free', model: 'gemini-3.5-flash-lite' },
    availableModels: [
      { provider: 'google-free', model: 'gemini-3.5-flash-lite' },
      { provider: 'deepseek-account', model: 'deepseek-flash' },
    ],
    books: [{ book: 'public', status: 'empty' }, { book: 'private', status: 'empty' }],
    retryableDates: [],
  };
  React.__seed([fixture, '', '', '', 'journal', '', null, '', null, null, 'diary', '2026-12-12', 'public', customView, null, '', '', false, null, '']);
  const staticHtml = render(Panel({ uiWorkspace: { openSession() {} } }));
  for (const label of ['日记模型路由', '自动（优先最近会话 / 默认模型）', 'google-free / gemini-3.5-flash-lite', 'deepseek-account / deepseek-flash', '当前首选路线：google-free / gemini-3.5-flash-lite', '保存模型']) {
    assert.ok(staticHtml.includes(label), '日记模型卡片缺少：' + label);
  }

  let diaryState = {
    date: '2026-12-12',
    latest: '2026-12-12',
    time: '23:05',
    mode: 'same-day',
    modelConfig: { mode: 'auto' },
    effectiveRoute: { provider: 'google', model: 'gemini-3.8-flash' },
    availableModels: [
      { provider: 'google-free', model: 'gemini-3.5-flash-lite' },
      { provider: 'deepseek-account', model: 'deepseek-flash' },
    ],
    books: [{ book: 'public', status: 'empty' }, { book: 'private', status: 'empty' }],
    retryableDates: [],
  };
  const app = mountPanelApp(async body => {
    if (body.action === 'status') return { ...fixture, peers: [] };
    if (body.action === 'diary') {
      if (body.values?.op === 'model') {
        diaryState = {
          ...diaryState,
          modelConfig: body.values.mode === 'custom'
            ? { mode: 'custom', provider: body.values.provider, model: body.values.model }
            : { mode: 'auto' },
          effectiveRoute: body.values.mode === 'custom'
            ? { provider: body.values.provider, model: body.values.model }
            : { provider: 'google', model: 'gemini-3.8-flash' },
        };
      }
      return diaryState;
    }
    return { ok: true };
  });
  await app.flush();
  app.find(n => n.type === 'button' && n.props.role === 'tab' && render(n) === '羽羽')[0].props.onClick();
  await app.flush();
  const sel = app.find(n => n.type === 'select' && n.props['aria-label'] === '日记模型选择')[0];
  sel.props.onChange({ target: { value: JSON.stringify(['google-free', 'gemini-3.5-flash-lite']) } });
  await app.find(n => n.type === 'form' && render(n).includes('保存模型'))[0].props.onSubmit({ preventDefault() {} });
  await app.flush();
  assert.deepEqual(app.posted.filter(p => p.action === 'diary' && p.values.op === 'model').at(-1).values,
    { op: 'model', mode: 'custom', provider: 'google-free', model: 'gemini-3.5-flash-lite' });
  assert.ok(app.text().includes('当前首选路线：google-free / gemini-3.5-flash-lite'));

  app.find(n => n.type === 'select' && n.props['aria-label'] === '日记模型选择')[0].props.onChange({ target: { value: 'auto' } });
  await app.find(n => n.type === 'form' && render(n).includes('保存模型'))[0].props.onSubmit({ preventDefault() {} });
  await app.flush();
  assert.deepEqual(app.posted.filter(p => p.action === 'diary' && p.values.op === 'model').at(-1).values,
    { op: 'model', mode: 'auto' });
});

test('3.7.10 提醒部分送达、暂停提示、本地模型生效/待重启地址、configVersion 冲突保护与日记复制预览', async () => {
  const richData = {
    ...fixture,
    state: 'stopped',
    configVersion: 3,
    capabilities: {
      ...fixture.capabilities,
      proactive: { ...DEFAULT_PROACTIVE, paused: true },
      localLlm: { host: '127.0.0.1', port: 8081, alias: 'yuyu-qwen3-8b', enabled: false, autoStopOnExit: true, reasoningOff: true, ctxSize: 32768, gpuLayers: 99, kvCacheTypeK: 'q8_0', kvCacheTypeV: 'q8_0', sleepIdleSeconds: 600, serverBin: 'new.exe', modelPath: 'm.gguf' },
    },
    localLlm: {
      running: true,
      managed: true,
      externalRunning: false,
      health: 'ok',
      baseUrl: 'http://127.0.0.1:8080/v1',
      pendingBaseUrl: 'http://127.0.0.1:8081/v1',
      configDirty: true,
      filesReady: { serverBin: true, modelPath: true },
      config: { host: '127.0.0.1', port: 8081, alias: 'yuyu-qwen3-8b' },
    },
    proactive: {
      paused: true,
      reminders: {
        pending: [],
        recent: [{ id: 'r1', text: '准备项目例会', dueAt: 1794000000000, status: 'fired', deliveryStatus: 'partial' }],
      },
    },
  };
  const proactiveHtml = renderPanel(richData, 'proactive');
  assert.ok(proactiveHtml.includes('部分送达'), '部分送达提醒应标出「部分送达」');
  assert.ok(proactiveHtml.includes('定时提醒在恢复前不会自动发出'), '暂停时应明确提示提醒不会发出');
  const overviewHtml = renderPanel(richData, 'overview');
  assert.ok(!overviewHtml.includes('本地羽羽模型'), 'v5.0.0 公开版总览页不应渲染私用本地羽羽模型卡片');
  const settingsHtml = renderPanel(richData, 'settings');
  assert.ok(!settingsHtml.includes('本地羽羽模型服务（llama-server）'), 'v5.0.0 公开版设置页不应渲染私用 llama-server 卡片');

  // 1. 异步搜索乱序防覆盖 + configVersion 携带与 409 冲突提示
  let resolveFirstSearch;
  let searchCount = 0;
  let version = 3;
  const copiedTexts = [];
  const prevClipboard = navigator?.clipboard;
  try {
    if (navigator && !navigator.clipboard) Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async t => { copiedTexts.push(t); } } });
  } catch {}
  const clipboardStub = navigator?.clipboard;
  const origWriteText = clipboardStub?.writeText;
  if (clipboardStub) clipboardStub.writeText = async t => { copiedTexts.push(t); };

  try {
    const app = mountPanelApp(async body => {
      if (body.action === 'status') return { ...richData, configVersion: version };
      if (body.action === 'search') {
        searchCount++;
        if (searchCount === 1) return await new Promise(r => { resolveFirstSearch = () => r({ items: [{ id: 'old', text: '过时结果', saidAt: 1794000000000 }] }); });
        return { items: [{ id: 'new', text: '最新结果', saidAt: 1794000000000 }] };
      }
      if (body.action === 'configure') {
        if (body.expectedConfigVersion !== version) {
          return { ok: false, status: 409, data: { ok: false, error: '配置已由其他操作更新，请刷新后再保存', code: 'config.version-conflict' } };
        }
        version++;
        return { ...richData, configVersion: version };
      }
      if (body.action === 'diary') {
        return {
          date: '2026-12-12', latest: '2026-12-12', time: '23:05', mode: 'same-day',
          modelConfig: { mode: 'auto' },
          books: [{ book: 'public', status: 'ready', title: '散步小记', body: '晚风很舒服。' }, { book: 'private', status: 'empty' }],
          retryableDates: [],
        };
      }
      return { ok: true };
    });
    await app.flush();

    app.find(n => n.type === 'button' && n.props.role === 'tab' && render(n) === '记忆')[0].props.onClick();
    await app.flush();
    app.find(n => n.type === 'button' && render(n).includes('长期记忆检索'))[0].props.onClick();
    await app.flush();
    app.find(n => n.type === 'input' && n.props['aria-label'] === '搜索记忆')[0].props.onChange({ target: { value: '蓝鲸' } });
    const form = app.find(n => n.type === 'form' && render(n).includes('仅已授权私聊') && render(n).includes('搜索'))[0];
    const p1 = form.props.onSubmit({ preventDefault() {} });
    const p2 = form.props.onSubmit({ preventDefault() {} });
    await p2;
    resolveFirstSearch();
    await p1;
    await app.flush();
    const memHtml = app.text();
    assert.ok(memHtml.includes('最新结果') && !memHtml.includes('过时结果'), '晚到的第一次搜索结果不应覆盖第二次');

    // configVersion：服务端已推进至 4，本地仍停在 3 时触发 409 提示
    version = 4;
    app.find(n => n.type === 'button' && n.props.role === 'tab' && render(n) === '会话与提醒')[0].props.onClick();
    await app.flush();
    app.find(n => n.type === 'button' && render(n).includes('找主人与定时提醒'))[0].props.onClick();
    await app.flush();
    await app.find(n => n.type === 'form' && render(n).includes('保存找主人设置'))[0].props.onSubmit({ preventDefault() {} });
    await app.flush();
    const cfgCall = app.posted.filter(p => p.action === 'configure').at(-1);
    assert.equal(cfgCall.expectedConfigVersion, 3, '保存配置应在顶层携带 expectedConfigVersion');
    assert.ok(app.text().includes('配置已由其他操作更新'), '版本冲突时应展示明确冲突提示');

    // 日记公开复制前预览确认
    app.find(n => n.type === 'button' && n.props.role === 'tab' && render(n) === '羽羽')[0].props.onClick();
    await app.flush();
    await app.find(n => n.type === 'button' && render(n).includes('复制公开本'))[0].props.onClick();
    await app.flush();
    assert.equal(copiedTexts.length, 0, '点击「复制公开本」应先弹出预览，不能未经确认写入剪贴板');
    assert.ok(app.text().includes('复制公开本预览确认') && app.text().includes('确认复制'));
    if (clipboardStub) {
      await app.find(n => n.type === 'button' && render(n) === '确认复制')[0].props.onClick();
      await app.flush();
      assert.equal(copiedTexts.length, 1);
      assert.ok(copiedTexts[0].includes('散步小记') && copiedTexts[0].includes('晚风很舒服。'));
    }
  } finally {
    if (clipboardStub) clipboardStub.writeText = origWriteText ?? prevClipboard?.writeText;
  }
});

test('3.7.11 面板展示恢复实体屏失败重试、试用倒计时、黑屏禁切虚拟屏与缓存/会话故障诊断', async () => {
  const futureIso = new Date(Date.now() + 12_000).toISOString();
  const baseData = {
    ...fixture,
    state: 'chat-unavailable',
    health: {
      ...fixture.health,
      chats: 5,
      chatsFailing: 2,
      storageBytes: 220 * 1024 * 1024,
      storageLimitBytes: 256 * 1024 * 1024,
      storageWarning: true,
      oversizedEvents: 1,
    },
    lowPower: {
      supported: true,
      active: true,
      blackoutRunning: false,
      virtualScreenActive: true,
      virtualWatchRunning: true,
      restoreFailed: true,
      virtualTestUntil: futureIso,
      lastError: '恢复实体双屏失败，已保留原布局与热键',
      virtualDisplay: { installed: true, active: true, onlyVirtual: true, friendlyName: 'VDD by MTT' },
      activeScheme: { name: 'Yuyu Low Power', guid: '1111' },
      previousSchemeName: '平衡',
      preset: 'balanced',
      presetLabel: '均衡省电',
      config: { preset: 'balanced', lowerRefreshRate: true, targetRefreshHz: 60, keepAwake: true, restoreOnExit: true },
      displays: [],
      savedDisplays: [{ friendlyName: '内屏', maxHz: 275, refreshHz: 60 }],
    },
  };

  let curData = baseData;
  const app = mountPanelApp(async body => {
    if (body.action === 'status') return curData;
    if (body.action === 'lowPower') {
      if (body.values.op === 'forceRestore') {
        curData = {
          ...curData,
          lowPower: { ...curData.lowPower, restoreFailed: false, virtualScreenActive: false, virtualTestUntil: null, lastError: null, active: false },
        };
        return curData.lowPower;
      }
      return curData.lowPower;
    }
    return { ok: true };
  });
  await app.flush();

  const ovText = app.text();
  assert.ok(ovText.includes('部分会话暂不可用'), 'state 为 chat-unavailable 时应准确显示状态标签');
  assert.ok(ovText.includes('恢复实体屏失败') && ovText.includes('重试恢复实体屏'), 'restoreFailed 应展示告警与显式重试按钮');
  assert.match(ovText, /试用剩余 \d+s/, '虚拟屏试用期应展示剩余秒数');
  assert.ok(ovText.includes('220.0 MiB / 256.0 MiB') && ovText.includes('2 个聊天'), '首页应展示传输缓存用量与失败聊天数');
  assert.ok(ovText.includes('传输缓存 (transport.sqlite)') && ovText.includes('1 条单条超限事件已暂时隔离'), '诊断卡应展示缓存空间与超限事件隔离提示');

  // 点击「重试恢复实体屏」应触发 forceRestore
  await app.find(n => n.type === 'button' && render(n).includes('重试恢复实体屏'))[0].props.onClick();
  await app.flush();
  assert.deepEqual(app.posted.filter(p => p.action === 'lowPower').at(-1).values, { op: 'forceRestore' });

  // 切到设置页验证设置卡里的黑屏按钮明确传递 withVirtualScreen: false
  app.find(n => n.type === 'button' && n.props.role === 'tab' && render(n) === '设置')[0].props.onClick();
  await app.flush();
  const blackBtn = app.find(n => n.type === 'button' && render(n).includes('低功耗 + 黑屏遮罩（不切虚拟屏）'))[0];
  await blackBtn.props.onClick();
  await app.flush();
  assert.deepEqual(app.posted.filter(p => p.action === 'lowPower').at(-1).values, {
    op: 'startBlackout',
    enableLowPower: true,
    withVirtualScreen: false,
  });
});

test('3.8.0 首屏问答、四种核心状态、C2 五步脱敏诊断与记忆来源更正遗忘入口', async () => {
  const sampleTraces = [
    {
      id: 'trace00000001',
      at: 1794000009000,
      chatType: 'private',
      chatName: '星辰旅人',
      category: 'unknown',
      summary: '发送结果未知，请先对照微信聊天确认，严禁重发',
      canResend: false,
      steps: [
        { step: 'receive', label: '接收', status: 'ok', code: 'received', summary: '已收到消息' },
        { step: 'scope', label: '回复范围', status: 'ok', code: 'private', summary: '私聊必回' },
        { step: 'model', label: '模型处理', status: 'ok', code: 'generated', summary: '已生成 1 条气泡' },
        { step: 'send', label: '发送', status: 'unknown', code: 'unknown', summary: '已执行发送，结果未知' },
        { step: 'receipt', label: '回执', status: 'unknown', code: 'unknown', summary: '发送结果未知，请先对照微信聊天确认，严禁重发' },
      ],
    },
    {
      id: 'trace00000002',
      at: 1794000005000,
      chatType: 'group',
      chatName: '合成熟人群',
      category: 'blocked-duplicate',
      summary: '重名或目标不符，已拦截发送',
      canResend: false,
      steps: [
        { step: 'receive', label: '接收', status: 'ok', code: 'received', summary: '已收到消息' },
        { step: 'scope', label: '回复范围', status: 'ok', code: 'mention', summary: '群内 @ 或引用触发' },
        { step: 'model', label: '模型处理', status: 'ok', code: 'generated', summary: '已生成 1 条气泡' },
        { step: 'send', label: '发送', status: 'err', code: 'blocked:target-mismatch', summary: '重名或目标不符，已拦截发送' },
        { step: 'receipt', label: '回执', status: 'err', code: 'failed', summary: '未送达，发送前被拦截' },
      ],
    },
  ];

  // 1. 四种运行态渲染：就绪 / 部分故障 / 暂停 / 待核对(unknown)
  const readyData = {
    ...fixture,
    peers: [{ ...fixture.peers[0], replying: true, modelSelection: { provider: 'deepseek', model: 'deepseek-chat', reasoningEffort: 'medium' } }],
    proactive: { ownerConflict: false, reminders: { pending: [{ id: 'r1', text: '喝水提醒', dueAt: 1794003600000, status: 'pending' }], recent: [] } },
    localLlm: { running: true, managed: true, externalRunning: false, configDirty: false, filesReady: { serverBin: true, modelPath: true }, gpu: { tempC: 52, powerW: 28, pstate: 'P8', vramUsedMiB: 2048, vramTotalMiB: 8192 }, config: { alias: 'yuyu-qwen3-8b', host: '127.0.0.1', port: 8080, ctxSize: 32768, sleepIdleSeconds: 600, enabled: true } },
    capabilities: { ...fixture.capabilities, sessionRotation: { enabled: true, maxTurns: 20, maxChars: 40000, summaryEvery: 30 } },
    rollingSummary: { active: false, skipped: true, reason: '当前启用长期记忆边界（由核心记忆与会话轮转管理上下文，跳过旧版滚动摘要）' },
    deliveryTraces: [sampleTraces[1]],
  };
  const readyHtml = renderPanel(readyData);
  assert.ok(readyHtml.includes('羽羽现在能不能回消息') && readyHtml.includes('可以正常回复'), '就绪态首屏应回答可以正常回复');
  assert.ok(readyHtml.includes('deepseek / deepseek-chat') && readyHtml.includes('喝水提醒'), '首屏应展示当前聊天模型与下一条提醒');
  assert.ok(readyHtml.includes('重名或目标不符，已拦截发送') && !readyHtml.includes('blocked:target-mismatch'), 'C2 应翻译原因码且不泄原始 blocked 代码');
  assert.ok(!readyHtml.includes('启动、显存与闲置休眠参数'), 'v5.0.0 公开版总览页已移除私用本地羽羽模型卡片');

  const partialHtml = renderPanel({
    ...readyData,
    state: 'chat-unavailable',
    health: { ...fixture.health, chats: 4, chatsFailing: 2, storageBytes: 220 * 1024 * 1024, storageLimitBytes: 256 * 1024 * 1024, storageWarning: true },
  });
  assert.ok(partialHtml.includes('部分会话暂不可用') && partialHtml.includes('2 个会话停收') && partialHtml.includes('缓存预警'));

  const pausedHtml = renderPanel({ ...readyData, state: 'stopped' });
  assert.ok(pausedHtml.includes('暂不能回（当前已暂停）') && pausedHtml.includes('恢复微信'));

  const unknownHtml = renderPanel({ ...readyData, deliveryTraces: sampleTraces, deliveries: [{ id: 'd1', sentAt: 1794000009000, chatType: 'private', inbound: 'outbox-created', outbound: ['unknown'] }] });
  assert.ok(unknownHtml.includes('发送结果待核对') && unknownHtml.includes('严禁重发'), 'unknown 态应展示 C2 待核对与严禁重发说明');
  assert.ok(!unknownHtml.includes('>失败<') && !unknownHtml.includes('重发这句') && !unknownHtml.includes('一键重发'));

  // 2. 启动失败与派发失败故障态应有对应重试动作；未配置引导前往设置
  for (const errState of ['worker-start-failed', 'dispatcher-error']) {
    const errHtml = renderPanel({ ...readyData, state: errState, lastProblem: { code: errState, at: 1794000001000 } });
    assert.ok(errHtml.includes('重试恢复连接') && errHtml.includes('暂不能回'));
  }
  const disabledHtml = renderPanel({ ...fixture, state: 'disabled', peers: [] });
  assert.ok(disabledHtml.includes('前往完成配置') && disabledHtml.includes('尚未完成私聊配置'));

  // 3. 会话区分私聊/群采集、设置说明跳过滚动摘要原因、记忆来源展示与内联更正/遗忘
  const sessHtml = renderPanel(readyData, 'sessions');
  assert.ok(sessHtml.includes('关闭私聊回复与暂停群采集区别'));
  const setHtml = renderPanel(readyData, 'settings');
  assert.ok(setHtml.includes('滚动摘要当前已跳过') && setHtml.includes('跳过旧版滚动摘要'));

  let memItems = [{
    id: 'fact-1',
    text: '主人喜欢黑咖啡',
    quote: '我平常只喝黑咖啡',
    saidAt: 1794000000000,
    updatedAt: 1794001000000,
    sourceLabel: '私聊 · 星辰旅人',
    visibilityLabel: '主人私聊与桌宠可见',
    sourceKindLabel: '聊天原话',
    canCorrect: true,
  }];
  const app = mountPanelApp(async body => {
    if (body.action === 'status') return readyData;
    if (body.action === 'search') return { items: memItems };
    if (body.action === 'memory' && body.values?.op === 'correct') {
      const nextItem = { ...memItems[0], text: body.values.text, sourceKindLabel: '主人更正', updatedAt: 1794002000000 };
      memItems = [nextItem];
      return { item: nextItem };
    }
    if (body.action === 'memory' && body.values?.op === 'forget') {
      memItems = [];
      return { item: { id: 'fact-1', status: 'revoked' } };
    }
    return { ok: true };
  });
  await app.flush();

  assert.equal(app.find(n => n.type === 'details' && render(n).includes('2048 / 8192 MiB')).length, 0, 'v5.0.0 公开版已移除私用本地模型 GPU 卡片');

  app.find(n => n.type === 'button' && n.props.role === 'tab' && render(n) === '记忆')[0].props.onClick();
  await app.flush();
  app.find(n => n.type === 'button' && render(n).includes('长期记忆检索'))[0].props.onClick();
  await app.flush();
  app.find(n => n.type === 'input' && n.props['aria-label'] === '搜索记忆')[0].props.onChange({ target: { value: '咖啡' } });
  await app.find(n => n.type === 'form' && render(n).includes('仅已授权私聊') && render(n).includes('搜索'))[0].props.onSubmit({ preventDefault() {} });
  await app.flush();
  const memText = app.text();
  assert.ok(memText.includes('私聊 · 星辰旅人') && memText.includes('主人私聊与桌宠可见') && memText.includes('聊天原话') && memText.includes('最近更新'));

  await app.find(n => n.type === 'button' && render(n) === '更正')[0].props.onClick();
  await app.flush();
  app.find(n => n.type === 'input' && n.props['aria-label'] === '更正后的记忆内容')[0].props.onChange({ target: { value: '主人改喝手冲黑咖啡' } });
  await app.find(n => n.type === 'form' && render(n).includes('保存更正'))[0].props.onSubmit({ preventDefault() {} });
  await app.flush();
  assert.equal(app.posted.filter(p => p.action === 'memory').at(-1).values.op, 'correct');
  assert.ok(app.text().includes('主人改喝手冲黑咖啡') && app.text().includes('主人更正'));

  await app.find(n => n.type === 'button' && render(n) === '遗忘')[0].props.onClick();
  await app.flush();
  assert.equal(app.posted.filter(p => p.action === 'memory').at(-1).values.op, 'forget');
  assert.ok(!app.text().includes('主人改喝手冲黑咖啡'), '遗忘后当前检索列表应移除已撤销条目');

  // 4. worker-start-failed 交互点击「重试恢复连接」触发 resume
  const errApp = mountPanelApp(async body => {
    if (body.action === 'status') return { ...readyData, state: 'worker-start-failed', lastProblem: { code: 'worker-start-failed', at: 1794000001000 } };
    if (body.action === 'resume') return { ok: true, state: 'ready' };
    return { ok: true };
  });
  await errApp.flush();
  await errApp.find(n => n.type === 'button' && render(n).includes('重试恢复连接'))[0].props.onClick();
  await errApp.flush();
  assert.ok(errApp.posted.some(p => p.action === 'resume'), '启动失败卡片应可一键点击重试恢复');
});

test('3.8.1 主人切换提醒校验、脏表单旧版本冲突、hostSessionId 重启刷新、retryExport、日记防滑脱与容量阻挡状态', async () => {
  // 1. P2-06：storage-capacity / queue-capacity / blocked:* 不误判可以正常回复且保留暂停动作
  for (const [st, expectedFragment] of [
    ['storage-capacity', '本地传输缓存达到上限'],
    ['queue-capacity', '入站等待队列达到上限'],
    ['blocked:target-mismatch', '运行受阻（部分发送已拦截）'],
  ]) {
    const html = renderPanel({ ...fixture, state: st });
    assert.ok(!html.includes('可以正常回复'), `${st} 不应误显为可以正常回复`);
    assert.ok(html.includes(expectedFragment), `${st} 应展示明确非就绪文案`);
    assert.ok(html.includes('暂停微信'), `${st} 应保留暂停微信按钮`);
    assert.ok(!html.includes('恢复微信'), `${st} 不应显示恢复微信按钮`);
  }

  // 2. P0-07 + P1-08 + P1-09 + P1-10 + P1-19 + P1-02 文案联动验证
  let ownerId = 'owner-old';
  let serverVersion = 5;
  let hostSessionId = 'boot-1';
  let serverStateSince = 2000000;
  let serverState = 'ready';
  let diaryVersion = 1;
  let statusCall = 0;

  const copiedTexts = [];
  const prevClipboard = navigator?.clipboard;
  try {
    if (navigator && !navigator.clipboard) Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async t => { copiedTexts.push(t); } } });
  } catch {}
  const clipboardStub = navigator?.clipboard;
  const origWriteText = clipboardStub?.writeText;
  if (clipboardStub) clipboardStub.writeText = async t => { copiedTexts.push(t); };

  try {
    const makeStatus = () => ({
      ...fixture,
      state: serverState,
      stateSince: serverStateSince,
      configVersion: serverVersion,
      hostSessionId,
      peers: [
        { chatType: 'private', chatId: 'owner-old', name: '旧主人', isMaster: ownerId === 'owner-old' },
        { chatType: 'private', chatId: 'owner-new', name: '新主人', isMaster: ownerId === 'owner-new' },
      ],
      capabilities: {
        proactive: { ...DEFAULT_PROACTIVE },
        biliBridge: { ...DEFAULT_BILI_BRIDGE },
      },
      bili: {
        interests: { retryPending: true, synced: [], manual: [], blocked: [] },
        alignments: { retryPending: true, links: [] },
      },
      proactive: {
        paused: false,
        reminders: { pending: [{ id: 'rem-1', text: '旧提醒', dueAt: 1794005000000, status: 'pending' }], recent: [] },
      },
      dispatcher: {
        groupChat: { enabled: false, freeChatChance: 0, engagedMinutes: 3, cooldownSec: 0, maxRepliesPerMinute: 3, maxRepliesPerTenMinutes: 8, maxRepliesPerHour: 40, quiet: false, silentMinutes: 10 },
      },
      vision: { enabled: true, model: 'vision-m', maxPerTurn: 3, cacheMinutes: 10, screenshotChars: 600 },
    });

    const app = mountPanelApp(async body => {
      if (body.action === 'status') {
        statusCall++;
        return makeStatus();
      }
      if (body.action === 'bili') return { ok: true, op: body.values?.op };
      if (body.action === 'reminderCancel') {
        // 触发 refresh 时顺便模拟主人切到 owner-new
        ownerId = 'owner-new';
        return { ok: true };
      }
      if (body.action === 'reminderCreate') {
        if (body.values?.expectedOwnerChatId !== ownerId) {
          return { ok: false, status: 409, data: { ok: false, error: '当前主人已切换，请刷新页面确认后再创建提醒' } };
        }
        return { ok: true, reminder: { id: 'rem-new' } };
      }
      if (body.action === 'configure') {
        if (body.expectedConfigVersion !== serverVersion) {
          return { ok: false, status: 409, data: { ok: false, error: '配置已由其他操作更新，请刷新后再保存', code: 'config.version-conflict' } };
        }
        serverVersion++;
        return makeStatus();
      }
      if (body.action === 'pause') {
        hostSessionId = 'boot-2';
        serverVersion = 1;
        serverStateSince = 1000;
        serverState = 'stopped';
        return { ok: true };
      }
      if (body.action === 'diary') {
        if (body.values?.op === 'view') {
          return {
            date: '2026-12-13', latest: '2026-12-13', time: '00:05', mode: 'after-midnight',
            modelConfig: { mode: 'custom', provider: 'google-free', model: 'gemini-3.5-flash-lite' },
            effectiveRoute: { provider: 'google-free', model: 'gemini-3.5-flash-lite' },
            availableModels: [{ provider: 'google-free', model: 'gemini-3.5-flash-lite' }],
            books: [{
              book: 'public',
              status: 'ready',
              title: diaryVersion === 1 ? '公开标题 v1' : '公开标题 v2（新增内容）',
              body: diaryVersion === 1 ? '第一版正文' : '第二版敏感变更正文',
            }, { book: 'private', status: 'empty' }],
            retryableDates: [],
          };
        }
        return { ok: true };
      }
      return { ok: true };
    });
    await app.flush();

    // P1-10：总览重试 B 站导出应调 retryExport
    await app.find(n => n.type === 'button' && render(n).includes('重试 B 站同步'))[0].props.onClick();
    await app.flush();
    const biliOps = app.posted.filter(p => p.action === 'bili').map(p => p.values.op);
    assert.deepEqual(biliOps, ['retryExport']);

    // P0-07：编辑提醒时绑定旧主人 owner-old，刷新切换主人为 owner-new 后提交仍带 expectedOwnerChatId: owner-old 并被拒绝
    app.find(n => n.type === 'button' && n.props.role === 'tab' && render(n) === '会话与提醒')[0].props.onClick();
    await app.flush();
    app.find(n => n.type === 'button' && render(n).includes('找主人与定时提醒'))[0].props.onClick();
    await app.flush();
    app.find(n => n.type === 'input' && n.props['aria-label'] === '提醒内容')[0].props.onChange({ target: { value: '记得喝水' } });
    await app.find(n => n.type === 'button' && render(n) === '取消')[0].props.onClick();
    await app.flush();
    await app.find(n => n.type === 'form' && render(n).includes('添加提醒'))[0].props.onSubmit({ preventDefault() {} });
    await app.flush();
    const remCall = app.posted.filter(p => p.action === 'reminderCreate').at(-1);
    assert.equal(remCall.values.expectedOwnerChatId, 'owner-old');
    assert.ok(app.text().includes('当前主人已切换'));

    // P1-08：Settings 两个卡片同时打开，编辑识图卡后群聊卡保存推高 configVersion，提交识图卡仍保留起编基准版本触发 409
    const findIn = (root, pred) => {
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
    app.find(n => n.type === 'button' && n.props.role === 'tab' && render(n) === '设置')[0].props.onClick();
    await app.flush();
    const visionFormBefore = app.find(n => n.type === 'form' && render(n).includes('保存识图设置'))[0];
    const maxPerTurnInput = findIn(visionFormBefore, n => n.type === 'input' && n.props.type === 'number')[0];
    maxPerTurnInput.props.onChange({ target: { value: '4' } });
    await app.flush();
    await app.find(n => n.type === 'form' && render(n).includes('保存群聊设置'))[0].props.onSubmit({ preventDefault() {} });
    await app.flush();
    assert.equal(serverVersion, 6);
    await app.find(n => n.type === 'form' && render(n).includes('保存识图设置'))[0].props.onSubmit({ preventDefault() {} });
    await app.flush();
    const lastVisionCfg = app.posted.filter(p => p.action === 'configure').at(-1);
    assert.equal(lastVisionCfg.expectedConfigVersion, 5);
    assert.ok(app.text().includes('配置已由其他操作更新'));

    // P1-19 + P1-02：日记预览后公开正文变更时，确认复制不写剪贴板并提示复核，再次确认才复制
    app.find(n => n.type === 'button' && n.props.role === 'tab' && render(n) === '羽羽')[0].props.onClick();
    await app.flush();
    assert.ok(app.text().includes('严格锁定该模型路线') && app.text().includes('已严格锁定，不自动回退其他模型'));
    await app.find(n => n.type === 'button' && render(n).includes('复制公开本'))[0].props.onClick();
    await app.flush();
    diaryVersion = 2;
    if (clipboardStub) {
      await app.find(n => n.type === 'button' && render(n) === '确认复制')[0].props.onClick();
      await app.flush();
      assert.equal(copiedTexts.length, 0, '内容变化后第一次确认复制绝不能写剪贴板');
      assert.ok(app.text().includes('公开本内容刚刚已更新') && app.text().includes('第二版敏感变更正文'));
      await app.find(n => n.type === 'button' && render(n) === '确认复制')[0].props.onClick();
      await app.flush();
      assert.equal(copiedTexts.length, 1);
      assert.ok(copiedTexts[0].includes('第二版敏感变更正文'));
    }

    // P1-09：宿主重启更换 hostSessionId 时，即使 configVersion / stateSince 更小也应更新面板状态
    await app.find(n => n.type === 'button' && render(n).includes('暂停微信'))[0].props.onClick();
    await app.flush();
    assert.ok(app.text().includes('已暂停') && app.text().includes('恢复微信'), '新 hostSessionId 应放行重置后的版本号和时间戳');
  } finally {
    if (clipboardStub && origWriteText) clipboardStub.writeText = origWriteText;
    else if (prevClipboard === undefined) { try { delete navigator.clipboard; } catch {} }
  }
});

test('3.8.2 UI-C 设定集风格：2.5D 立绘心境联动、低功耗静谧态、设定画廊、方案A星砂瓶、日记月历与 5 类设置侧栏', async () => {
  const now = Date.now();
  const baseData = {
    ...fixture,
    state: 'ready',
    mood: { name: '有点得意', reason: '刚和主人聊得很顺', level: 'positive', source: 'owner-private' },
    lowPower: {
      supported: true, active: false, blackoutRunning: false, virtualScreenActive: false,
      preset: 'balanced', presetLabel: '均衡省电',
      config: { preset: 'balanced', lowerRefreshRate: true, targetRefreshHz: 60, keepAwake: true, restoreOnExit: true },
      displays: [], savedDisplays: [],
    },
    localLlm: {
      running: false, managed: false, externalRunning: false, configDirty: false,
      filesReady: { serverBin: true, modelPath: true },
      config: { alias: 'yuyu-qwen3-8b', host: '127.0.0.1', port: 8080, ctxSize: 32768, sleepIdleSeconds: 600, enabled: false },
    },
    peers: [
      { chatType: 'private', chatId: 'owner', name: '主人', isMaster: true, replying: true, lastActiveAt: now - 180_000, todayConfirmed: 7 },
      { chatType: 'group', chatId: 'g1@chatroom', name: '摸鱼小群', isMaster: false, replying: true, lastActiveAt: now - 7_200_000, todayConfirmed: 2 },
    ],
    capabilities: {
      ...fixture.capabilities,
      memoryGrowth: { enabled: true, toolsEnabled: false },
      proactive: DEFAULT_PROACTIVE,
      biliBridge: DEFAULT_BILI_BRIDGE,
    },
  };

  let curData = baseData;
  let requestedDates = [];
  const app = mountPanelApp(async body => {
    if (body.action === 'status') return curData;
    if (body.action === 'lowPower') {
      const nextActive = body.values?.op === 'enable';
      curData = { ...curData, lowPower: { ...curData.lowPower, active: nextActive } };
      return curData.lowPower;
    }
    if (body.action === 'localLlm') {
      const nextRun = body.values?.op === 'start';
      curData = { ...curData, localLlm: { ...curData.localLlm, running: nextRun, managed: nextRun } };
      return curData.localLlm;
    }
    if (body.action === 'memory' && body.values?.op === 'people') {
      return {
        scopes: [{ chatType: 'private', chatId: 'owner', name: '主人', scope: 's-owner', isMaster: true }],
        items: [{ uid: 'owner', displayName: '主人', isOwner: true, growthCount: 2, relationCount: 0, notes: 0 }],
      };
    }
    if (body.action === 'memory' && body.values?.op === 'person') {
      return { uid: 'owner', isOwner: true, scopes: [], entries: [], legacyNotes: [], previews: [], relations: [] };
    }
    if (body.action === 'diary') {
      if (body.values?.date) requestedDates.push(body.values.date);
      return {
        date: body.values?.date || '2026-12-18',
        latest: '2026-12-18',
        time: '00:05',
        mode: 'after-midnight',
        calendar: [
          { date: '2026-12-16', publicStatus: 'ready', privateStatus: 'empty' },
          { date: '2026-12-18', publicStatus: 'ready', privateStatus: 'ready' },
        ],
        books: [
          { book: 'public', status: 'ready', title: '晴天手帐', body: '今天写得很顺手。' },
          { book: 'private', status: 'ready', title: '月下私语', body: '悄悄记下来。' },
        ],
        retryableDates: [],
      };
    }
    return { ok: true };
  });
  await app.flush();

  // 1. 顶部 2.5D 立绘根据后端心境「有点得意」自动选中 proud.webp，且未处于静谧态
  const heroImg = () => app.find(n => n.type === 'img' && n.props?.className === 'yuyu-portrait-img')[0];
  assert.equal(heroImg().props.src, '/api/yuyu/assets/proud.webp');
  assert.ok(app.text().includes('有点得意') && app.text().includes('刚和主人聊得很顺'));
  assert.equal(app.find(n => n.type === 'main')[0].props['data-calm'], 'false');

  // 2. 顶部快捷低功耗胶囊切换 -> 自动切 sleepy.webp 且面板进入 data-calm=true
  await app.find(n => n.type === 'button' && render(n).includes('低功耗 · 满血中'))[0].props.onClick();
  await app.flush();
  assert.deepEqual(app.posted.filter(p => p.action === 'lowPower').at(-1).values, { op: 'enable' });
  assert.equal(heroImg().props.src, '/api/yuyu/assets/sleepy.webp');
  assert.equal(app.find(n => n.type === 'main')[0].props['data-calm'], 'true');

  // 3. 顶部设定画廊弹窗打开并展示三视图与 5 套高清立绘
  app.find(n => n.type === 'button' && render(n).includes('设定画廊'))[0].props.onClick();
  await app.flush();
  assert.ok(app.text().includes('设定三视图') && app.find(n => n.type === 'img' && n.props?.src === '/api/yuyu/assets/sheet.webp').length === 1);
  app.find(n => n.type === 'button' && render(n) === '关闭')[0].props.onClick();
  await app.flush();

  // 4. 会话页展示今日已送达次数与最近活跃时间
  app.find(n => n.type === 'button' && n.props.role === 'tab' && render(n) === '会话与提醒')[0].props.onClick();
  await app.flush();
  assert.ok(app.text().includes('今日送达 7 条') && app.text().includes('活跃于 '));

  // 5. 记忆页展示双栏人物卡与方案 A 记忆星砂玻璃瓶（绝不含海浪图）
  app.find(n => n.type === 'button' && n.props.role === 'tab' && render(n) === '记忆')[0].props.onClick();
  await app.flush();
  assert.ok(app.find(n => n.type === 'img' && n.props?.src === '/api/yuyu/assets/memory-jars.webp').length === 1);
  assert.ok(app.text().includes('记忆星砂瓶 · 分会话隔离'));
  assert.ok(!render({ type: 'div', props: {}, children: app.find(n => n.type === 'img') }).includes('seafoam'));

  // 6. 手帐页展示双场景横幅（diary.webp / moon.webp）与后端月历网格，点击 16 日切换查看
  app.find(n => n.type === 'button' && n.props.role === 'tab' && render(n) === '羽羽')[0].props.onClick();
  await app.flush();
  assert.ok(app.find(n => n.type === 'img' && n.props?.src === '/api/yuyu/assets/diary.webp').length === 1);
  assert.ok(app.find(n => n.type === 'img' && n.props?.src === '/api/yuyu/assets/moon.webp').length === 1);
  const day16Btn = app.find(n => n.type === 'button' && n.props?.title?.startsWith('2026-12-16'))[0];
  assert.ok(day16Btn, '月历应渲染 2026-12-16 有日记日期按钮');
  day16Btn.props.onClick();
  await app.flush();
  assert.ok(requestedDates.includes('2026-12-16'), '点击月历日期应请求对应日期日记');

  // 7. 设置页展示 5 类左侧导航与低功耗月下横条，且成长卡使用有效 sparkle SVG 图标
  app.find(n => n.type === 'button' && n.props.role === 'tab' && render(n) === '设置')[0].props.onClick();
  await app.flush();
  for (const label of ['对话与群聊', '记忆与上下文', '低功耗与显示', '识图与联网', '诊断与备份']) {
    assert.ok(app.text().includes(label), '设置侧栏缺少：' + label);
  }
  assert.ok(app.find(n => n.type === 'img' && n.props?.src === '/api/yuyu/assets/moon.webp').length === 1);
  const growthSection = app.find(n => n.type === 'section' && render(n).includes('成长系统与省 Token'))[0];
  const growthSvgs = [];
  const walk = node => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { for (const c of node) walk(c); return; }
    if (node.type === 'svg') growthSvgs.push(node);
    for (const c of [node.props?.children, ...(node.children ?? [])].flat()) walk(c);
  };
  walk(growthSection);
  assert.ok(growthSvgs.length >= 1, '成长系统与省 Token 卡片应渲染有效的 sparkle SVG 图标');
});

test('v3.10.0 羽羽的人物手帐支持活印象、私聊分层、DeepSeek 模型选择、冷启动、备注合并与过期折叠', async () => {
  const posted = [];
  const scopePrivate = JSON.stringify(['acct', 'private', 'owner']);
  const scopeGroup = JSON.stringify(['acct', 'group', '100@chatroom']);
  const scopes = [
    { chatType: 'private', chatId: 'owner', name: '主人', scope: scopePrivate, isMaster: true },
    { chatType: 'group', chatId: '100@chatroom', name: '测试群', scope: scopeGroup, isMaster: false },
  ];
  const makeDetail = (uid, locked = false) => ({
    uid, canonicalUid: uid, aliasUids: ['alt-1'], remark: '阿灰', isOwner: true, scopes,
    person: { uid, nickname: '星辰旅人', displayName: '阿灰', count: 2381, chats: ['private:owner', 'group:100@chatroom'] },
    dossier: {
      uid, status: 'ready', locked, revision: 2, familiarity: 'owner', familiarityLabel: '主人',
      summary: '嘴硬心软爱半夜打游戏的主人',
      impression: '虽然总爱嘴上嫌弃我，其实每次有好玩的游戏都会第一个叫上我。',
      privateImpression: '私下会喊我宝宝，也会把考试紧张跟我说。',
      sourceEventIds: ['wxdb:pub-1'], privateSourceEventIds: ['wxdb:prv-1'],
      updatedAt: 1798010000000, pendingNewMessages: 4,
      versions: [{ id: 1, revision: 1, summary: '旧版摘要', impression: '旧版印象' }],
    },
    activeEntries: [
      { id: 'g-cand', kind: 'impression', stage: 'candidate', scope: scopeGroup, scopeLabel: '群聊 · 测试群', text: '最近常看老历史视频', quote: '这个历史视频不错', updatedAt: 1798010000000, isExpired: false },
    ],
    historyEntries: [
      { id: 'g-exp', kind: 'thread', stage: 'stable', scope: scopePrivate, scopeLabel: '私聊 · 主人', text: '12月12日考六级', reviewReason: '已过考试日', isExpired: true },
    ],
    entries: [],
    facts: [{ id: 'f-1', scopeLabel: '私聊 · 主人', text: '喜欢无糖美式', quote: '我喝美式不要糖' }],
    relations: [], legacyNotes: [],
    previews: [{ scope: scopePrivate, label: '私聊 · 主人', text: '【关于TA】\n- 阿灰：嘴硬心软爱半夜打游戏的主人' }],
  });
  let lockedState = false;
  const app = mountPanelApp(async body => {
    posted.push(body);
    if (body.action === 'status') return { ...fixture, memoryEnabled: true };
    if (body.action === 'models') {
      return { available: true, providers: [{ id: 'deepseek', models: [{ id: 'deepseek-v4.1-flash' }] }] };
    }
    if (body.action === 'memory' && body.values?.op === 'people') {
      return {
        scopes,
        dossierStatus: { enabled: true, config: { enabled: true, minNewMessages: 10, cooldownHours: 6 }, modelConfig: { mode: 'auto' }, effectiveRoute: { provider: 'deepseek', model: 'deepseek-v4.1-flash' }, running: false, total: 0, completed: 0, failed: 0 },
        items: [
          { uid: 'owner', displayName: '阿灰', remark: '阿灰', isOwner: true, hasDossier: true, familiarity: 'owner', familiarityLabel: '主人', dossierSummary: '嘴硬心软爱半夜打游戏的主人', growthCount: 1, relationCount: 0, notes: 0, count: 2381, chats: ['private:owner', 'group:100@chatroom'] },
          { uid: 'ghost-archived', displayName: '全归档路人', hasDossier: false, familiarity: 'acquaintance', familiarityLabel: '脸熟', growthCount: 0, archivedGrowthCount: 4, relationCount: 0, notes: 0, count: 50, chats: ['group:100@chatroom'] },
        ],
      };
    }
    if (body.action === 'memory' && body.values?.op === 'person') return makeDetail(body.values.uid, lockedState);
    if (body.action === 'memory' && body.values?.op === 'dossierLock') {
      lockedState = body.values.locked;
      return { ok: true, person: makeDetail(body.values.uid, lockedState) };
    }
    if (body.action === 'memory' && body.values?.op === 'dossierColdStart') {
      return { started: true, total: 16, status: { enabled: true, config: { enabled: true, minNewMessages: 10, cooldownHours: 6 }, modelConfig: { mode: 'auto' }, running: true, total: 16, completed: 1, failed: 0, currentName: '阿灰' } };
    }
    return { ok: true, items: [], groups: [] };
  });

  app.find(n => n.type === 'button' && n.props.role === 'tab' && render(n) === '记忆')[0].props.onClick();
  await app.flush();
  const text = app.text();
  assert.ok(text.includes('羽羽的人物手帐（活人物档案）'));
  assert.ok(text.includes('自动首选 DeepSeek V4.1 Flash'));
  assert.ok(text.includes('嘴硬心软爱半夜打游戏的主人'));
  assert.ok(text.includes('主人私聊 / 桌宠专属印象（绝不进群）'));
  assert.ok(text.includes('关于 TA 的已知事实') && text.includes('喜欢无糖美式'));
  assert.ok(text.includes('原话：这个历史视频不错'));
  assert.ok(text.includes('已过期 / 已归档记录（1 条）'));
  assert.ok(text.includes('alt-1'));
  assert.ok(text.includes('有档案 1 / 共见过 2 人'), '全归档路人不应被算成有档案');
  assert.equal(app.find(n => n.props?.['aria-label'] === '选择人物').length, 0, '冗余的人物下拉框应已移除');

  const historyDetails = app.find(n => n.type === 'details' && render(n).includes('12月12日考六级'))[0];
  const hasButtonIn = node => {
    if (!node || typeof node !== 'object') return false;
    if (Array.isArray(node)) return node.some(hasButtonIn);
    if (node.type === 'button') return true;
    return hasButtonIn(node.props?.children) || hasButtonIn(node.children);
  };
  assert.ok(historyDetails && !hasButtonIn(historyDetails), '历史折叠区不应展示误导性操作按钮');

  // 确认生效按钮
  app.find(n => n.type === 'button' && render(n) === '确认生效')[0].props.onClick();
  await app.flush();
  assert.deepEqual(posted.filter(p => p.action === 'growth' && p.values?.op === 'update').at(-1).values, { op: 'update', id: 'g-cand', stage: 'stable' });

  // 锁定与冷启动按钮（携带乐观并发预期字段）
  app.find(n => n.type === 'button' && render(n) === '锁定')[0].props.onClick();
  await app.flush();
  assert.deepEqual(
    posted.filter(p => p.action === 'memory' && p.values?.op === 'dossierLock').at(-1).values,
    { op: 'dossierLock', uid: 'owner', locked: true, expectedCanonicalUid: 'owner', expectedRevision: 2 },
  );

  app.find(n => n.type === 'button' && render(n).includes('首批冷启动整理'))[0].props.onClick();
  await app.flush();
  assert.deepEqual(posted.filter(p => p.action === 'memory' && p.values?.op === 'dossierColdStart').at(-1).values, { op: 'dossierColdStart', limit: 15 });
});

test('v3.10.1 羽羽的人物手帐：异步切人防覆盖、失败红条诊断、合并待刷新提示、来源撤回提示、选法1与日限额', async () => {
  const posted = [];
  let releaseRefreshA;
  const refreshAPromise = new Promise(resolve => { releaseRefreshA = resolve; });
  const scopeGroup = JSON.stringify(['acct', 'group', '200@chatroom']);
  const scopes = [{ chatType: 'group', chatId: '200@chatroom', name: '熟人群', scope: scopeGroup, isMaster: false }];
  const makeDetail = (uid, opts = {}) => ({
    uid, canonicalUid: uid, aliasUids: [], remark: '', isOwner: Boolean(opts.isOwner), scopes,
    person: { uid, displayName: opts.name, count: 40, chats: opts.chats ?? ['group:200@chatroom'] },
    dossier: {
      uid, status: opts.status ?? 'ready', locked: false, revision: opts.revision ?? 3,
      familiarity: opts.isOwner ? 'owner' : 'familiar',
      summary: opts.summary ?? `${opts.name}的共享一句话`,
      impression: opts.impression ?? `${opts.name}的统一共享印象，日常爱喝茶聊天。`,
      privateImpression: opts.privateImpression ?? '',
      sourceRevoked: Boolean(opts.sourceRevoked),
      sourceEventIds: ['wxdb:g1'], privateSourceEventIds: [],
      versions: [{ id: 1, revision: 2, summary: '旧版', impression: '旧版印象' }],
    },
    activeEntries: [], historyEntries: [], entries: [], facts: [], relations: [], legacyNotes: [], previews: [],
  });
  const app = mountPanelApp(async body => {
    posted.push(body);
    if (body.action === 'status') return { ...fixture, memoryEnabled: true };
    if (body.action === 'models') return { available: true, providers: [] };
    if (body.action === 'memory' && body.values?.op === 'people') {
      return {
        scopes,
        dossierStatus: {
          enabled: true, autoCallsToday: 3, dailyMaxCalls: 20,
          config: { enabled: true, minNewMessages: 10, cooldownHours: 6, dailyMaxCalls: 20, minAutoIntervalMinutes: 5 },
          modelConfig: { mode: 'auto' }, running: false, total: 0, completed: 0, failed: 0,
        },
        items: [
          { uid: 'owner', displayName: '主人', isOwner: true, hasDossier: true, familiarity: 'owner', growthCount: 0, relationCount: 0, notes: 0, count: 100, chats: ['private:owner', 'group:200@chatroom'] },
          { uid: 'friend-a', displayName: '甲友', isOwner: false, hasDossier: false, dossierInvalidated: true, sourceRevoked: true, familiarity: 'familiar', growthCount: 0, relationCount: 0, notes: 0, count: 55, chats: ['group:200@chatroom', 'private:friend-a'] },
          { uid: 'friend-b', displayName: '乙友', isOwner: false, hasDossier: true, familiarity: 'familiar', growthCount: 0, relationCount: 0, notes: 0, count: 40, chats: ['group:200@chatroom'] },
        ],
      };
    }
    if (body.action === 'memory' && body.values?.op === 'person') {
      if (body.values.uid === 'friend-a') return makeDetail('friend-a', { name: '甲友', sourceRevoked: true, status: 'ready', revision: 4, chats: ['group:200@chatroom', 'private:friend-a'] });
      if (body.values.uid === 'friend-b') return makeDetail('friend-b', { name: '乙友', revision: 5 });
      return makeDetail('owner', { name: '主人', isOwner: true, privateImpression: '仅主人可见的小默契', revision: 3 });
    }
    if (body.action === 'memory' && body.values?.op === 'dossierRefresh') {
      if (body.values.uid === 'friend-a') {
        await refreshAPromise;
        return { ok: false, status: 'failed', error: 'model-unavailable', person: makeDetail('friend-a', { name: '甲友', sourceRevoked: true, revision: 4 }) };
      }
      return { ok: false, status: 'failed', error: 'model-unavailable', person: makeDetail('friend-b', { name: '乙友', revision: 5 }) };
    }
    if (body.action === 'memory' && body.values?.op === 'personMerge') {
      return { ok: true, needsRefresh: true, person: makeDetail('friend-b', { name: '乙友', revision: 5 }) };
    }
    return { ok: true, items: [], groups: [] };
  });

  app.find(n => n.type === 'button' && n.props.role === 'tab' && render(n) === '记忆')[0].props.onClick();
  await app.flush();

  // 日限额展示
  assert.ok(app.text().includes('日上限 3/20 次'));

  // 切到普通人（甲友）：展示来源已撤回提示，且手动改写不展示私聊专属印象框
  app.find(n => n.type === 'button' && n.props.role === 'option' && render(n).includes('甲友'))[0].props.onClick();
  await app.flush();
  assert.ok(app.text().includes('待重算'));
  assert.ok(app.text().includes('原消息已撤回，该印象已暂停注入'));
  app.find(n => n.type === 'button' && render(n) === '手动改写')[0].props.onClick();
  await app.flush();
  assert.equal(app.find(n => n.props?.['aria-label'] === '私聊专属印象').length, 0, '选法1：普通联系人编辑不应出现私聊专属印象框');
  app.find(n => n.type === 'button' && render(n) === '取消')[0].props.onClick();
  await app.flush();

  // 发起甲友「立即整理」后立刻切换到乙友，再让甲友失败返回 -> 不得覆盖乙友详情或弹到乙友页面
  app.find(n => n.type === 'button' && render(n) === '立即整理')[0].props.onClick();
  app.find(n => n.type === 'button' && n.props.role === 'option' && render(n).includes('乙友'))[0].props.onClick();
  await app.flush();
  releaseRefreshA();
  await app.flush();
  assert.ok(app.text().includes('乙友的统一共享印象'), '迟到的甲友响应不应覆盖乙友详情');
  assert.equal(app.find(n => n.props?.role === 'alert' && render(n).includes('model-unavailable')).length, 0, '甲友失败提示不应弹在乙友页面');

  // 在乙友页面触发失败 -> 必须以红色 alert 显示而非绿色 notice，且带诊断码
  app.find(n => n.type === 'button' && render(n) === '立即整理')[0].props.onClick();
  await app.flush();
  assert.ok(app.find(n => n.props?.role === 'alert' && render(n).includes('model-unavailable')).length > 0, '整理失败必须以红色 alert 展示诊断码');

  // 合并小号返回 needsRefresh: true -> 提示点击「立即整理」
  const mergeSelect = app.find(n => n.type === 'select' && n.props?.['aria-label'] === '选择要合并的小号')[0];
  mergeSelect.props.onChange({ target: { value: 'friend-a' } });
  await app.flush();
  app.find(n => n.type === 'button' && render(n) === '确认合并')[0].props.onClick();
  await app.flush();
  assert.ok(app.text().includes('请点击「立即整理」重新生成'));
});

test('v4.0.0 阶段 1A 羽羽 → 人设与快照：64 KiB 通道发布、409 冲突保留草稿、组装预览、快照回滚与六场景隔离试聊', async () => {
  const calls = [];
  let version = 'v2';
  let editRevision = 'rev-v2-aaa';
  let saveConflictOnce = true;
  const app = mountPanelApp(async (body, url) => {
    calls.push({ url, body });
    if (url === '/api/yuyu/manage' && body.action === 'status') {
      return { ...fixture, persona: { initialized: true, source: 'yuyu-native', currentVersion: version, editRevision } };
    }
    if (url === '/api/yuyu/manage' && body.action === 'models') {
      return { available: true, providers: [{ id: 'deepseek', models: [{ id: 'deepseek-chat' }] }] };
    }
    if (url === '/api/yuyu/manage' && body.action === 'persona' && body.values?.op === 'load') {
      return {
        ok: true, initialized: true, source: 'yuyu-native', currentVersion: version, editRevision, runtimeRevision: 'rt-1',
        materials: {
          core: '初始核心人设', tone: '轻巧自然', style: { emojiLevel: '关', privateMaxChars: 100, groupMaxChars: 60 },
          scenes: { 'wechat-private': '私聊场景', 'wechat-group': '群聊场景', 'desktop-private': '桌宠场景', 'work-private': '工作场景' },
        },
        versions: [
          ...(version === 'v3' ? [{ version: 'v3', editRevision: 'rev-v3-saved', updatedAt: 1794000009000, note: '新发布', label: '' }] : []),
          ...(version === 'v4' ? [{ version: 'v4', editRevision: 'rev-v4-restored', updatedAt: 1794000010000, note: '', label: '', restoredFrom: 'v1' }] : []),
          { version: 'v2', editRevision: 'rev-v2-aaa', updatedAt: 1794000002000, note: '当前版', label: '' },
          { version: 'v1', editRevision: 'rev-v1-000', updatedAt: 1794000001000, note: '初始版', label: '初始基线' },
        ],
        trialPresets: [
          { id: 'owner-daily', scene: 'wechat-private', label: '主人日常闲聊', input: '今天散步看到一只很像面包的小狗。' },
          { id: 'bili-public', scene: 'wechat-group', label: 'B 站公开评论互动', input: '这期视频的转场是怎么想出来的？' },
        ],
      };
    }
    if (url === '/api/yuyu/persona' && body.op === 'save') {
      if (saveConflictOnce) {
        saveConflictOnce = false;
        return { ok: false, status: 409, data: { ok: false, code: 'persona.revision-conflict', error: '人设已更新', currentEditRevision: 'rev-v3-remote' } };
      }
      version = 'v3';
      editRevision = 'rev-v3-saved';
      return { ok: true, version, editRevision, savedAt: 1794000009000 };
    }
    if (url === '/api/yuyu/persona' && body.op === 'preview') {
      return { ok: true, scene: body.scene, mode: body.mode, text: '预览拼装：' + body.draft.core, chars: 120, maxChars: 6000, truncated: false, layers: ['core', 'tone', 'scene'] };
    }
    if (url === '/api/yuyu/persona' && body.op === 'trial') {
      return {
        ok: true, presetId: body.presetId, scene: body.scene, input: body.input,
        current: { ok: true, text: '现役版回话内容', ms: 210, route: { provider: 'deepseek', model: 'deepseek-chat' } },
        draft: body.draft ? { ok: true, text: '草稿版回话内容', ms: 195, route: { provider: 'deepseek', model: 'deepseek-chat' } } : null,
      };
    }
    if (url === '/api/yuyu/manage' && body.action === 'persona' && body.values?.op === 'restore') {
      version = 'v4';
      editRevision = 'rev-v4-restored';
      return { ok: true, version, editRevision, savedAt: 1794000010000 };
    }
    return { ok: true };
  });

  // 切换到一级导航「羽羽」→ 子标签「人设与快照」
  app.find(n => n.type === 'button' && n.props.role === 'tab' && render(n) === '羽羽')[0].props.onClick();
  await app.flush();
  app.find(n => n.type === 'button' && render(n) === '人设与快照')[0].props.onClick();
  await app.flush();
  assert.ok(app.text().includes('人设唯一真源与发布'));
  assert.ok(app.text().includes('原生真源'));
  assert.ok(app.text().includes('初始基线'));

  // 修改核心人设草稿 -> 触发「有未保存草稿」
  const editor = app.find(n => n.type === 'textarea' && n.props['aria-label'] === '人设编辑内容')[0];
  editor.props.onChange({ target: { value: '修改后的核心人设草稿' } });
  await app.flush();
  assert.ok(app.text().includes('有未保存草稿'));

  // 实时预览组装结果（走 /api/yuyu/persona）
  app.find(n => n.type === 'button' && render(n).includes('预览组装结果'))[0].props.onClick();
  await app.flush();
  assert.ok(calls.some(c => c.url === '/api/yuyu/persona' && c.body.op === 'preview'));
  assert.ok(app.text().includes('预览拼装：修改后的核心人设草稿'));

  // 六场景隔离试聊对比（携带草稿走 /api/yuyu/persona）
  const trialForm = app.find(n => n.type === 'form').find(f => render(f).includes('对比现役与草稿'));
  await trialForm.props.onSubmit({ preventDefault() {} });
  await app.flush();
  assert.ok(calls.some(c => c.url === '/api/yuyu/persona' && c.body.op === 'trial' && c.body.draft?.core === '修改后的核心人设草稿'));
  assert.ok(app.text().includes('现役版回话内容') && app.text().includes('草稿版回话内容'));

  // 首次保存命中 409 冲突 -> 显示双选项冲突横幅且草稿绝不丢失
  const saveForm = app.find(n => n.type === 'form').find(f => render(f).includes('发布新版本'));
  await saveForm.props.onSubmit({ preventDefault() {} });
  await app.flush();
  assert.ok(app.text().includes('已完整保留你的编辑草稿'));
  assert.ok(app.text().includes('同步最新修订号（保留草稿）'));
  assert.ok(app.text().includes('放弃草稿载入新版'));
  assert.ok(app.text().includes('/ 64.0 KiB'));
  const editorAfterConflict = app.find(n => n.type === 'textarea' && n.props['aria-label'] === '人设编辑内容')[0];
  assert.equal(editorAfterConflict.props.value, '修改后的核心人设草稿', '409 冲突后绝不能丢弃用户草稿');

  // 点击「同步最新修订号（保留草稿）」-> 更新修订号但保留编辑草稿
  app.find(n => n.type === 'button' && render(n).includes('同步最新修订号（保留草稿）'))[0].props.onClick();
  await app.flush();
  const editorAfterSync = app.find(n => n.type === 'textarea' && n.props['aria-label'] === '人设编辑内容')[0];
  assert.equal(editorAfterSync.props.value, '修改后的核心人设草稿', '同步最新修订号时不得清空草稿');

  // 有草稿时点顶部「刷新版本（保留草稿）」仍不抹草稿
  app.find(n => n.type === 'button' && render(n).includes('刷新版本（保留草稿）'))[0].props.onClick();
  await app.flush();
  assert.equal(app.find(n => n.type === 'textarea' && n.props['aria-label'] === '人设编辑内容')[0].props.value, '修改后的核心人设草稿');

  // 再次提交保存成功 -> 走 /api/yuyu/persona 并刷新版本
  const saveForm2 = app.find(n => n.type === 'form').find(f => render(f).includes('发布新版本'));
  await saveForm2.props.onSubmit({ preventDefault() {} });
  await app.flush();
  assert.ok(app.text().includes('已发布新版本 v3'));

  // 保存命名快照携带 expectedEditRevision 且期间输入的新草稿不被返回刷新覆盖
  const snapInput = app.find(n => n.type === 'input' && n.props.placeholder?.includes('命名快照'))[0];
  snapInput.props.onChange({ target: { value: 'v3保护版' } });
  await app.flush();
  const snapForm = app.find(n => n.type === 'form').find(f => render(f).includes('保存快照'));
  const snapPromise = snapForm.props.onSubmit({ preventDefault() {} });
  app.find(n => n.type === 'textarea' && n.props['aria-label'] === '人设编辑内容')[0].props.onChange({ target: { value: '快照期间新写的草稿' } });
  await snapPromise;
  await app.flush();
  assert.ok(calls.some(c => c.url === '/api/yuyu/manage' && c.body.action === 'persona' && c.body.values?.op === 'snapshot' && c.body.values?.expectedEditRevision === 'rev-v3-saved'));
  assert.equal(app.find(n => n.type === 'textarea' && n.props['aria-label'] === '人设编辑内容')[0].props.value, '快照期间新写的草稿', '保存快照期间输入的新草稿绝不能被返回刷新覆盖');

  // 点击历史版本 v1 回滚
  const v1Row = app.find(n => n.type === 'li' && render(n).includes('初始基线'))[0];
  const v1Btn = [];
  const collectBtns = node => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { for (const c of node) collectBtns(c); return; }
    if (node.type === 'button' && render(node).includes('回滚到此版')) v1Btn.push(node);
    for (const c of [node.props?.children, ...(node.children ?? [])].flat()) collectBtns(c);
  };
  collectBtns(v1Row);
  v1Btn[0].props.onClick();
  await app.flush();
  assert.ok(calls.some(c => c.url === '/api/yuyu/manage' && c.body.action === 'persona' && c.body.values?.op === 'restore' && c.body.values?.version === 'v1'));
  assert.ok(app.text().includes('已从历史版本 v1 恢复并发布为新版本 v4'));
});

test('v4.0.0 阶段 1C 记忆 → 向量引擎控制台、只读召回调试与热冷分层查档', async () => {
  const calls = [];
  let paused = false;
  let mode = 'cloud';
  let spaces = [
    { modelSpace: 'text-embedding-v3@1024-cloud-v1', ready: 180, lastAt: 1794000008000 },
    { modelSpace: 'legacy-bge@768-v0', ready: 42, lastAt: 1793000000000 },
  ];
  const makeEmbStatus = () => ({
    ok: true,
    mode,
    activeProvider: 'alibaba',
    configVersion: 3,
    configured: true,
    modelSpace: mode === 'local' ? 'bge-m3@1024-local-v1' : 'text-embedding-v3@1024-cloud-v1',
    maxBatchSize: mode === 'local' ? 16 : 10,
    paused,
    providers: {
      alibaba: {
        endpoint: 'https://dashscope.aliyuncs.com/compatible-mode/v1/embeddings',
        model: 'text-embedding-v3',
        modelSpace: 'text-embedding-v3@1024-cloud-v1',
        maxBatchSize: 10,
        allowRemote: true,
        hasKey: true,
        keyMasked: '••••••••',
      },
      siliconflow: { endpoint: 'https://api.siliconflow.cn/v1/embeddings', model: 'BAAI/bge-m3', modelSpace: 'BAAI/bge-m3@1024-cloud-v1', maxBatchSize: 16, allowRemote: true, hasKey: false, keyMasked: '' },
      zhipu: { endpoint: 'https://open.bigmodel.cn/api/paas/v4/embeddings', model: 'embedding-3', modelSpace: 'embedding-3@2048-cloud-v1', maxBatchSize: 16, allowRemote: true, hasKey: false, keyMasked: '' },
      openai: { endpoint: 'https://api.openai.com/v1/embeddings', model: 'text-embedding-3-small', modelSpace: 'text-embedding-3-small@1536-cloud-v1', maxBatchSize: 16, allowRemote: true, hasKey: false, keyMasked: '' },
      custom: { endpoint: '', model: '', modelSpace: '', maxBatchSize: 10, allowRemote: true, hasKey: false, keyMasked: '' },
    },
    local: {
      enabled: mode === 'local',
      endpoint: 'http://127.0.0.1:11434/v1/embeddings',
      model: 'bge-m3',
      modelSpace: 'bge-m3@1024-local-v1',
      maxBatchSize: 16,
    },
    index: {
      ready: 180, pending: 20, running: 2, failed: 1, paused: 0, totalTargets: 200,
      modelSpace: mode === 'local' ? 'bge-m3@1024-local-v1' : 'text-embedding-v3@1024-cloud-v1',
      lastAt: 1794000008000, lastError: null, ratePerMin: 120, etaSec: 10, spaces,
    },
    cleanupJobs: { pending: 1, failed: 0 },
  });

  const app = mountPanelApp(async (body, url) => {
    calls.push({ url, body });
    if (body.action === 'status') {
      return {
        ...fixture,
        memoryEnabled: true,
        peers: [{ chatType: 'private', chatId: 'owner_wx', name: '主人', isMaster: true, replying: true }],
        core: { adapters: { wechat: 'ready', coopanion: { state: 'connected' } } },
      };
    }
    if (body.action === 'embedding') {
      if (body.values?.op === 'pause') paused = true;
      if (body.values?.op === 'resume') paused = false;
      if (body.values?.op === 'purgeSpace') spaces = spaces.filter(s => s.modelSpace !== body.values.modelSpace);
      if (body.values?.op === 'saveConfig') mode = body.values.mode ?? mode;
      return makeEmbStatus();
    }
    if (body.action === 'memoryDebug') {
      return {
        ok: true,
        mode: 'hybrid',
        modelSpace: 'text-embedding-v3@1024-cloud-v1',
        degraded: false,
        timings: { totalMs: 42.3, filterMs: 4.1, lexicalMs: 6.2, vectorMs: 28.4, rankMs: 3.6 },
        counts: { authorizedFacts: 12, authorizedSegments: 35, lexicalCandidates: 5, vectorCandidates: 8, filteredOutRevoked: 2, filteredOutPolicy: 3, adopted: 1 },
        candidates: [
          { kind: 'segment', preview: '上次发过手冲咖啡视频', lexical: 0.75, semantic: 0.912, score: 0.945, adopted: true, reason: 'adopted', superseded: false, conflicted: false },
          { kind: 'fact', preview: '曾经喜欢喝美式', lexical: 0.25, semantic: 0.41, score: 0.38, adopted: false, reason: 'threshold', superseded: true, conflicted: false },
        ],
        injectedText: '【旧事】上次发过手冲咖啡视频',
        injectedChars: 14,
        maxChars: 600,
      };
    }
    if (body.action === 'memory' && body.values?.op === 'narrative-review') {
      return {
        ok: true,
        items: [{ id: 'seg-hot-1', text: '热层记忆样例', tier: 'hot', clarity: 'vivid', recalls: 3, pinned: false }],
      };
    }
    return { ok: true, items: [], scopes: [] };
  });

  // 进入记忆 → 向量引擎与召回调试
  app.find(n => n.type === 'button' && n.props.role === 'tab' && render(n) === '记忆')[0].props.onClick();
  await app.flush();
  app.find(n => n.type === 'button' && render(n) === '向量引擎与召回调试')[0].props.onClick();
  await app.flush();

  assert.ok(app.text().includes('当前空间补建进度：180 / 200 条（90%）'));
  assert.ok(app.text().includes('跨库撤回清理队列：待执行 1 项'));
  assert.ok(app.text().includes('单批上限 10 条'));
  assert.ok(app.text().includes('legacy-bge@768-v0'));

  // 暂停与清理旧空间
  app.find(n => n.type === 'button' && render(n).includes('暂停补建'))[0].props.onClick();
  await app.flush();
  assert.ok(calls.some(c => c.body.action === 'embedding' && c.body.values?.op === 'pause'));
  assert.ok(app.text().includes('继续补建'));

  app.find(n => n.type === 'button' && render(n).includes('清理旧空间'))[0].props.onClick();
  await app.flush();
  assert.ok(calls.some(c => c.body.action === 'embedding' && c.body.values?.op === 'purgeSpace' && c.body.values?.modelSpace === 'legacy-bge@768-v0'));
  assert.ok(app.text().includes('已清理旧模型空间 legacy-bge@768-v0'));
  assert.equal(app.find(n => n.type === 'button' && render(n).includes('清理旧空间')).length, 0, '旧空间清理后列表应移除该项');

  // 切换至本地模式保存配置
  const modeSel = app.find(n => n.type === 'select' && n.props['aria-label'] === '向量运行模式')[0];
  modeSel.props.onChange({ target: { value: 'local' } });
  await app.flush();
  const cfgForm = app.find(n => n.type === 'form').find(f => render(f).includes('保存向量配置'));
  await cfgForm.props.onSubmit({ preventDefault() {} });
  await app.flush();
  assert.ok(calls.some(c => c.body.action === 'embedding' && c.body.values?.op === 'saveConfig' && c.body.values?.mode === 'local'));

  // 运行只读召回调试
  const qInput = app.find(n => n.type === 'input' && n.props['aria-label'] === '召回调试问句')[0];
  qInput.props.onChange({ target: { value: '上次你发的手冲视频呢' } });
  await app.flush();
  const debugForm = app.find(n => n.type === 'form').find(f => render(f).includes('运行召回分析'));
  await debugForm.props.onSubmit({ preventDefault() {} });
  await app.flush();
  assert.ok(calls.some(c => c.body.action === 'memoryDebug' && c.body.values?.chatId === 'owner_wx' && c.body.values?.query === '上次你发的手冲视频呢'));
  assert.ok(app.text().includes('混合召回（向量 + 词面）'));
  assert.ok(app.text().includes('撤回拦截 2'));
  assert.ok(app.text().includes('【旧事】上次发过手冲咖啡视频'));
  assert.ok(app.text().includes('已有新偏好覆盖'));

  // 切换到「置顶与旧档」验证热冷层级筛选
  app.find(n => n.type === 'button' && render(n) === '置顶与旧档')[0].props.onClick();
  await app.flush();
  const tierSel = app.find(n => n.type === 'select' && n.props['aria-label'] === '热冷层级')[0];
  tierSel.props.onChange({ target: { value: 'hot' } });
  await app.flush();
  const pinForm = app.find(n => n.type === 'form').find(f => render(f).includes('查档'));
  await pinForm.props.onSubmit({ preventDefault() {} });
  await app.flush();
  assert.ok(calls.some(c => c.body.action === 'memory' && c.body.values?.op === 'narrative-review' && c.body.values?.tier === 'hot'));
  assert.ok(app.text().includes('热层记忆样例') && app.text().includes('复提 3 次'));
});

test('v4.0.0 阶段 1C 复审修复：非原生后端友好提示、暂停态保留群与仅记录会话、改模型自动建议空间与清空密钥', async () => {
  // 1. 非原生（surfcore）后端时不盲调 embedding 接口，显示友好迁移提示
  const legacyCalls = [];
  const legacyApp = mountPanelApp(async (body) => {
    legacyCalls.push(body);
    if (body.action === 'status') {
      return { ...fixture, memoryEnabled: true, migration: { state: 'legacy-surfcore', memoryBackend: 'surfcore' } };
    }
    return { ok: true, items: [], scopes: [] };
  });
  legacyApp.find(n => n.type === 'button' && n.props.role === 'tab' && render(n) === '记忆')[0].props.onClick();
  await legacyApp.flush();
  legacyApp.find(n => n.type === 'button' && render(n) === '向量引擎与召回调试')[0].props.onClick();
  await legacyApp.flush();
  assert.ok(!legacyCalls.some(c => c.action === 'embedding'), '非原生后端不应触发 embedding 请求');
  assert.ok(legacyApp.text().includes('旧版 SurfCore 记忆后端'));

  // 2. 原生后端 + 暂停态（无 dispatcher，仅 capabilities.groupMemory.enabled）+ replying:false 私聊 + 自动建议空间 + 清空密钥
  const calls = [];
  const app = mountPanelApp(async (body) => {
    calls.push(body);
    if (body.action === 'status') {
      return {
        ...fixture,
        dispatcher: undefined,
        memoryEnabled: true,
        migration: { state: 'native-ready', memoryBackend: 'native' },
        capabilities: { ...fixture.capabilities, groupMemory: { enabled: true } },
        peers: [
          { chatType: 'private', chatId: 'silent_wx', name: '静默私聊', replying: false },
          { chatType: 'group', chatId: 'g1@chatroom', name: '常规记忆群', groupMode: 'regular', replying: false },
        ],
        core: { adapters: { wechat: 'paused', coopanion: { state: 'disabled' } } },
      };
    }
    if (body.action === 'embedding') {
      return {
        ok: true, mode: 'cloud', activeProvider: 'alibaba', configVersion: 1, configured: true,
        modelSpace: 'text-embedding-v3@1024-cloud-v1', maxBatchSize: 10, paused: true,
        providers: {
          alibaba: {
            endpoint: 'https://dashscope.aliyuncs.com/compatible-mode/v1/embeddings',
            model: 'text-embedding-v3', modelSpace: 'text-embedding-v3@1024-cloud-v1',
            maxBatchSize: 10, allowRemote: true, hasKey: true, keyMasked: '••••••••',
          },
          siliconflow: { endpoint: 'https://api.siliconflow.cn/v1/embeddings', model: 'BAAI/bge-m3', modelSpace: 'BAAI/bge-m3@1024-cloud-v1', maxBatchSize: 16, allowRemote: true, hasKey: false, keyMasked: '' },
          zhipu: { endpoint: 'https://open.bigmodel.cn/api/paas/v4/embeddings', model: 'embedding-3', modelSpace: 'embedding-3@2048-cloud-v1', maxBatchSize: 16, allowRemote: true, hasKey: false, keyMasked: '' },
          openai: { endpoint: 'https://api.openai.com/v1/embeddings', model: 'text-embedding-3-small', modelSpace: 'text-embedding-3-small@1536-cloud-v1', maxBatchSize: 16, allowRemote: true, hasKey: false, keyMasked: '' },
          custom: { endpoint: '', model: '', modelSpace: '', maxBatchSize: 10, allowRemote: true, hasKey: false, keyMasked: '' },
        },
        local: { enabled: false, endpoint: 'http://127.0.0.1:11434/v1/embeddings', model: '', modelSpace: '', maxBatchSize: 16 },
        index: { ready: 10, pending: 0, running: 0, failed: 0, paused: 0, totalTargets: 10, modelSpace: 'text-embedding-v3@1024-cloud-v1', lastAt: null, lastError: null, ratePerMin: 0, etaSec: null, spaces: [] },
        cleanupJobs: { pending: 0, failed: 0 },
      };
    }
    return { ok: true, items: [], scopes: [] };
  });
  app.find(n => n.type === 'button' && n.props.role === 'tab' && render(n) === '记忆')[0].props.onClick();
  await app.flush();
  app.find(n => n.type === 'button' && render(n) === '向量引擎与召回调试')[0].props.onClick();
  await app.flush();

  const text = app.text();
  assert.ok(text.includes('静默私聊（仅记录）'), '应允许调试 replying=false 的已登记私聊并标注仅记录');
  assert.ok(text.includes('常规记忆群（仅记录）'), '暂停态应回退读取 capabilities.groupMemory.enabled 保留常规群');

  // 改云端模型名自动建议新 modelSpace，并点击清空已保存密钥
  const modelInput = app.find(n => n.type === 'input' && n.props['aria-label'] === '云端模型名称')[0];
  modelInput.props.onChange({ target: { value: 'text-embedding-v4' } });
  await app.flush();
  const spaceInput = app.find(n => n.type === 'input' && n.props['aria-label'] === '云端模型空间')[0];
  assert.equal(spaceInput.props.value, 'text-embedding-v4@cloud-v1');

  app.find(n => n.type === 'button' && render(n).includes('清空已保存密钥'))[0].props.onClick();
  await app.flush();
  const cfgForm = app.find(n => n.type === 'form').find(f => render(f).includes('保存向量配置'));
  await cfgForm.props.onSubmit({ preventDefault() {} });
  await app.flush();
  assert.ok(calls.some(c => c.action === 'embedding' && c.values?.op === 'saveConfig' && c.values?.apiKey === '' && c.values?.modelSpace === 'text-embedding-v4@cloud-v1'));
});

test('Phase 2：顶栏展示独立「扩展中心」并渲染三态扩展、权限宣言与本机 JS 信任确认流', async () => {
  const extSnapshot = {
    ok: true,
    hostApiVersion: 2,
    userDir: 'C:\\Users\\demo\\.dsh\\yuyu-v3\\extensions',
    counts: { total: 2, active: 0, needsReview: 0, errors: 0 },
    discoveryErrors: [],
    recentSignals: [],
    items: [
      {
        id: 'sts2', name: '杀戮尖塔联动（模板）', version: '0.2.0', description: '模板扩展', author: 'yuyu-builtin',
        kind: 'builtin', source: 'builtin', hostApiVersion: 2, status: 'disabled', enabled: false, active: false, generation: 0,
        capabilities: [{ id: 'tools', label: '动态对话工具', description: '注册动态工具', risk: 'medium' }],
        capabilityIds: ['tools'], scopes: ['owner-private', 'desktop'], needsTrust: false, needsReview: false, addedCapabilities: [],
        configSchema: [{ key: 'injectContext', label: '自动注入实时战况上下文', type: 'boolean', default: true }],
        config: { injectContext: true }, lastError: null, logs: [], sockets: { routes: [], tools: [], panels: [], contextProviders: [], platforms: [], channels: [] },
      },
      {
        id: 'my-qq', name: '自定义 QQ 通道', version: '0.1.0', description: '本机扩展', author: 'local',
        kind: 'local-js', source: 'user', hostApiVersion: 2, status: 'disabled', enabled: false, active: false, generation: 0,
        capabilities: [{ id: 'channels', label: '双向聊天通道', description: '外部消息通道', risk: 'high' }],
        capabilityIds: ['channels'], scopes: ['owner-private'], needsTrust: true, needsReview: true, addedCapabilities: [],
        configSchema: [], config: {}, lastError: null, logs: [], sockets: { routes: [], tools: [], panels: [], contextProviders: [], platforms: [], channels: [] },
      },
    ],
  };
  const html = renderPanel({ ...fixture, extensions: extSnapshot }, 'extensions');
  for (const label of ['扩展中心', '杀戮尖塔联动（模板）', '自定义 QQ 通道', '官方内置', '本机 JS', '动态对话工具', '自动注入实时战况上下文', '重新扫描目录']) {
    assert.ok(html.includes(label), '扩展中心缺少文案：' + label);
  }
  // 动态扩展 navTabs 挂载并在扩展停用消失后自动回退到扩展中心（不落入设置）
  const withDynTab = {
    ...fixture,
    extensions: {
      ...extSnapshot,
      navTabs: [{ extId: 'sts2', id: 'sts2-tab', label: '尖塔视图', icon: 'sparkle' }],
    },
  };
  const dynHtml = renderPanel(withDynTab, 'sts2-tab');
  assert.ok(dynHtml.includes('尖塔视图'), '应渲染官方内置扩展动态一级标签');
  assert.ok(dynHtml.includes('前往扩展中心管理'));
  const fallbackHtml = renderPanel({ ...fixture, extensions: { ...extSnapshot, navTabs: [] } }, 'sts2-tab');
  assert.ok(fallbackHtml.includes('扩展中心') && fallbackHtml.includes('杀戮尖塔联动（模板）'), '动态扩展关闭后应自动回退扩展中心而非设置');
});

test('Phase 3：关闭 B 站扩展自动隐藏顶栏「B 站」并回退扩展中心，启用后渲染双身份扫码与 actions.sqlite 未决动作', () => {
  const biliDisabledExt = {
    ok: true, hostApiVersion: 2, userDir: 'C:/tmp/ext', extDataDir: 'C:/tmp/ext-data',
    counts: { total: 1, active: 0, needsReview: 0, errors: 0 },
    navTabs: [], discoveryErrors: [], recentSignals: [],
    items: [{
      id: 'bilibili', name: 'B 站自主生态', version: '4.0.0', description: 'B 站官方内置扩展', author: '羽羽官方',
      kind: 'builtin', source: 'builtin', hostApiVersion: 2, status: 'disabled', enabled: false, active: false, generation: 0,
      capabilities: [], capabilityIds: [], scopes: ['owner-private'], needsTrust: false, needsReview: false, addedCapabilities: [],
      configSchema: [], config: {}, lastError: null, logs: [], sockets: { routes: [], tools: [], panels: [], contextProviders: [], platforms: [], channels: [] },
    }],
  };
  // 关闭 B 站扩展时：从 'bili' 自动回退到扩展中心，不渲染 B 站专页
  const hiddenHtml = renderPanel({ ...fixture, extensions: biliDisabledExt }, 'bili');
  assert.ok(hiddenHtml.includes('扩展中心'), '关闭 B 站扩展后打开 bili 应自动回退到扩展中心');
  assert.ok(hiddenHtml.includes('B 站自主生态'));
  assert.ok(!hiddenHtml.includes('双身份扫码登录与站内动作账本'));

  // 启用 B 站扩展并注入 nativeBili 快照时：正常渲染扫码登录与未决动作
  const biliActiveExt = {
    ...biliDisabledExt,
    counts: { total: 1, active: 1, needsReview: 0, errors: 0 },
    navTabs: [{ extId: 'bilibili', id: 'bili', label: 'B 站', icon: 'bili' }],
    items: [{ ...biliDisabledExt.items[0], status: 'active', enabled: true, active: true, generation: 1 }],
  };
  const activeHtml = renderPanel({
    ...fixture,
    capabilities: { proactive: DEFAULT_PROACTIVE, biliBridge: DEFAULT_BILI_BRIDGE },
    extensions: biliActiveExt,
    bili: { control: { available: true, native: true, enabled: true, loggedIn: true, scheduler: { running: true } } },
    nativeBili: {
      ok: true, native: true,
      accounts: {
        yuyu: { configured: true, mid: '9000000000000001', name: '小鲸鱼测试号', savedAt: '2026-12-25T10:00:00Z' },
        owner: { configured: false, mid: '', name: '', configMid: '9000000002', configName: '星辰旅人' },
      },
      actions: {
        counts: { confirmed: 3, unknown: 1, failed: 0 },
        unknown: [{ id: 'act_1', actionType: 'reply', targetId: '1:555:8001', error: '网络超时' }],
      },
    },
  }, 'bili', { subTab: 'overview' });
  for (const label of ['双身份扫码登录与站内动作账本', '羽羽公开号（发言/互动专用）', '小鲸鱼测试号', '扫码登录羽羽号', '扫码登录主人号',
    'actions.sqlite', '向平台核查', '确认已发', '取消动作', 'B 站账号远控（原生扩展）', '原生扩展已连接']) {
    assert.ok(activeHtml.includes(label), 'B 站原生页缺少文案：' + label);
  }
});

test('v5.0.0 设置 → 模型中心：默认首子页渲染 4 大模型区、一键套用与可选向量说明', () => {
  const settingsHtml = renderPanel({ ...fixture, state: 'disabled', peers: [] }, 'settings');
  for (const label of [
    '模型中心',
    '统一模型中心',
    '1 · 聊天主模型与单聊覆盖',
    '2 · 识图模型（图片与长截图理解）',
    '3 · 后台轻任务模型（4 项可一键统一配置）',
    '一键套用同一轻量模型到全部 4 项',
    '4 · 可选向量召回（Embedding）与 B 站拟稿模型',
    '可选 · 不配也能正常启动',
    '无需配置向量或识图即可直接启动与聊天',
    '微信一键接入',
    '微信一键接入向导（3 步零命令行）',
    '第 1 步 · 准备 Python 环境与开源微信驱动',
    '在线一键安装驱动（国内镜像优先）',
    '或：离线一键导入本地驱动包（.whl / .zip）',
    '第 2 步 · 扫描微信账号并一键连接（自动获取密钥）',
    '一键自动连接已登录微信（自动读取密钥）',
    '高级选项：手动导入已有 keys.json（文件 / 路径 / 粘贴 JSON）',
    '第 3 步 · 勾选主人与授权聊天，保存并启动零焦点桥接',
  ]) {
    assert.ok(settingsHtml.includes(label), '设置页模型中心/微信向导缺少关键文案：' + label);
  }
  const overviewHtml = renderPanel({ ...fixture, state: 'disabled', peers: [] }, 'overview');
  assert.ok(overviewHtml.includes('模型中心'), '总览页应提供直达模型中心入口');
  assert.ok(overviewHtml.includes('微信一键接入向导'), '未配置微信时总览页应提供直达微信一键接入向导入口');

  // 未安装 VDD 虚拟屏驱动的普通 Windows 电脑：总览页隐藏虚拟屏按钮，设置页展示 Plan A 下载引导、切回实体屏方法与免责声明
  const noVddData = {
    ...fixture,
    lowPower: {
      supported: true,
      active: false,
      blackoutRunning: false,
      virtualScreenActive: false,
      virtualDisplay: { installed: false, active: false, onlyVirtual: false, friendlyName: null },
      displays: [{ deviceName: '\\\\.\\DISPLAY1', width: 1920, height: 1080, frequency: 60, primary: true, isVirtual: false }],
      config: { preset: 'balanced', lowerRefreshRate: true, targetRefreshHz: 60, keepAwake: true, withVirtualScreen: false },
    },
  };
  const noVddOverview = renderPanel(noVddData, 'overview');
  assert.ok(!noVddOverview.includes('低功耗 + 虚拟屏真熄屏'), '未安装 VDD 时总览页不应展示虚拟屏切换按钮');
  const noVddSettings = renderPanel(noVddData, 'settings');
  for (const text of [
    '未安装虚拟屏驱动（可选）',
    '前往下载 Virtual Display Driver（GitHub 官方）',
    '我已安装，重新检测',
    '切回实体显示器的方法',
    '3 次 Esc',
    'Ctrl + Alt + 空格',
    'Win + P',
    'Win + Ctrl + Shift + B',
    '免责声明',
  ]) {
    assert.ok(noVddSettings.includes(text), '未装 VDD 的设置页缺少关键引导/救砖/免责声明文案：' + text);
  }

  // 羽羽 → 人设与快照：渲染 10 槽位立绘与插画自定义替换卡片，并使用 panelAssets.urls 自定义缓存破坏地址
  const customAssetsData = {
    ...fixture,
    panelAssets: {
      items: [{ slot: 'avatar', fileName: 'avatar.webp', customized: true, mime: 'image/png', updatedAt: 1798000000000, url: '/api/yuyu/assets/avatar.webp?v=1798000000000' }],
      urls: { avatar: '/api/yuyu/assets/avatar.webp?v=1798000000000', happy: '/api/yuyu/assets/happy.webp?v=1798000000000' },
    },
  };
  const personaHtml = renderPanel(customAssetsData, 'persona');
  for (const text of [
    '立绘与面板插画自定义（支持 PNG / JPG / WebP / GIF）',
    '头像与 5 套情绪立绘',
    '4 张场景插画',
    '已自定义 1 / 10',
    '全部恢复默认',
    '替换图片',
    '记忆星砂瓶',
  ]) {
    assert.ok(personaHtml.includes(text), '人设与快照页缺少立绘自定义关键文案：' + text);
  }
});

test('v5.0.0 复审修复回归：模型中心不覆盖 allowRemote、向导切号清选择与中文路径编码、卸载 VDD 不阻塞保存', () => {
  // 1. 静态断言确保关键防回退代码存在于构建产物中
  assert.ok(!source.includes('allowRemote:embDraft.allowRemote'), '模型中心保存向量配置时不应覆盖后端 allowRemote');
  assert.ok(source.includes('?.hasKey?'), '模型中心向量密钥输入框应读取后端的 hasKey 字段');
  assert.ok(source.includes("encodeURIComponent(selectedPython)"), '离线上传请求头应对 Python 路径做 URI 编码以支持中文用户名');
  assert.ok(source.includes('withVirtualScreen:vddReady?form.withVirtualScreen:false'), '未安装 VDD 时保存低功耗应自动清除残留虚拟屏联动');
  assert.ok(source.includes("st==='starting'||st==='connecting'"), '微信向导应根据实际 bridgeState 区分启动中与已就绪');
  assert.ok(source.includes("if(!nextChecked&&chatId===ownerChatId)setOwnerChatId('')"), '取消勾选主人时应同步清空 ownerChatId');
  assert.ok(source.includes('createImageBitmap'), '面板图片上传前应使用浏览器解码能力预检损坏文件');
  assert.ok(source.includes("· 支持识图") && source.includes("authMode:v.authMode??'dsh-provider'"), '模型中心识图下拉应优先默认 DSH 多模态并标注支持识图');

  // 2. 未装 VDD 但历史配置保留 withVirtualScreen=true 时，前端给出自动清除提示
  const staleVddData = {
    ...fixture,
    lowPower: {
      supported: true,
      active: false,
      blackoutRunning: false,
      virtualScreenActive: false,
      virtualDisplay: { installed: false, active: false, onlyVirtual: false, friendlyName: null },
      displays: [{ deviceName: '\\\\.\\DISPLAY1', width: 1920, height: 1080, frequency: 60, primary: true, isVirtual: false }],
      config: { preset: 'balanced', lowerRefreshRate: true, targetRefreshHz: 60, keepAwake: true, withVirtualScreen: true },
    },
  };
  const staleVddHtml = renderPanel(staleVddData, 'settings');
  assert.ok(staleVddHtml.includes('点击下方保存将自动清除原有虚拟屏联动'), '卸载 VDD 后残留虚拟屏联动应提示保存自动清除');

  // 3. v5.0.0 机器人名字与称呼联动 + 桌宠扩展默认关闭时全界面隐藏桌宠字样
  const customBotData = {
    ...fixture,
    coopanionActive: false,
    personaIdentity: { botName: '小鲸鱼', ownerTitle: '老板' },
    core: { state: 'ready', policyRevision: 'policy-1:1', adapters: { wechat: 'ready', coopanion: { state: 'disabled' } } },
  };
  const customOverview = renderPanel(customBotData, 'overview');
  assert.ok(customOverview.includes('小鲸鱼现在能不能回消息'), '总览标题应联动自定义机器人名字');
  assert.ok(customOverview.includes('小鲸鱼 Core'), 'Core 卡片标题应联动自定义机器人名字');
  assert.ok(!customOverview.includes('桌宠'), '桌宠扩展关闭时总览不应显示桌宠项');

  const customMemory = renderPanel(customBotData, 'memory', { subTab: 'search' });
  assert.ok(!customMemory.includes('桌宠记忆'), '桌宠扩展关闭时记忆检索不应显示桌宠记忆选项');

  const customPins = renderPanel(customBotData, 'memory', { subTab: 'pins' });
  assert.ok(!customPins.includes('桌宠'), '桌宠扩展关闭时置顶筛选不应显示桌宠选项');

  const customDiary = renderPanel(customBotData, 'diary');
  assert.ok(customDiary.includes('小鲸鱼的日记'), '日记标题应联动自定义机器人名字');
  assert.ok(customDiary.includes('公开群聊与日常记事') && !customDiary.includes('桌宠与公开群聊'), '桌宠扩展关闭时日记不应提桌宠');

  const customPersona = renderPanel(customBotData, 'persona');
  assert.ok(customPersona.includes('机器人名字') && customPersona.includes('对主人的称呼'), '人设页面应提供机器人名字与对主人的称呼编辑框');
  assert.ok(!customPersona.includes('桌宠私聊'), '桌宠扩展关闭时人设场景应隐藏桌宠私聊');

  const customSettings = renderPanel(customBotData, 'settings');
  assert.ok(!customSettings.includes('桌宠（Coopanion）'), '桌宠扩展关闭时设置页不应显示桌宠（Coopanion）');
});

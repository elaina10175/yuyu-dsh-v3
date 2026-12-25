import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Ledger } from '../src/delivery/ledger.js';
import { TextDispatcher } from '../src/harness/text-dispatcher.js';
import { createOwnerRemindersStore, parseReminderDueAt, REMINDER_MAX_STALE_MS } from '../src/harness/owner-reminders.js';
import { createProactiveOutreach, permitsProactive } from '../src/harness/proactive-outreach.js';
import { DEFAULT_BILI_BRIDGE, normalizeProactiveConfig } from '../src/host/config-schema.js';
import { registerReminders } from '../src/agent/reminders.js';
import { managementHandler } from '../src/host/management.js';
import { apply as applyHost } from '../src/host/index.js';

const accountId = 'acct', generation = 'epoch', minute = 60_000;
const at = Date.parse('2026-12-06T02:00:00+08:00');
const owner = { chatId: 'owner', chatType: 'private', isMaster: true, replying: true, focusPolicy: 'background-only' };
const visitor = { chatId: 'visitor', chatType: 'private', replying: true };
const group = { chatId: 'g@chatroom', chatType: 'group', groupMode: 'regular', replying: true };
const binding = { accountId, chatId: owner.chatId };

function setup(t) {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'yuyu-reminders-'));
  const file = path.join(dataDir, 'host.sqlite');
  let ledger = new Ledger(file), clock = at;
  const now = () => clock;
  const openStore = () => createOwnerRemindersStore(ledger.db, { now });
  t.after(() => { ledger.close(); rmSync(dataDir, { recursive: true, force: true }); });
  return {
    get ledger() { return ledger; }, dataDir, now, setTime: value => { clock = value; }, reminders: openStore(),
    reopen() { ledger.close(); ledger = new Ledger(file); return openStore(); },
  };
}

test('提醒时间解析支持相对分钟、毫秒和带或不带时区的 ISO，拒绝边界外时间', () => {
  assert.equal(parseReminderDueAt({ now: at, inMinutes: 2.5 }), at + 2.5 * minute);
  assert.equal(parseReminderDueAt({ now: at, dueAt: at + minute }), at + minute);
  assert.equal(parseReminderDueAt({ now: at, dueAt: '2026-12-06T02:30' }), at + 30 * minute);
  assert.equal(parseReminderDueAt({ now: at, dueAt: '2026-12-05T18:30:00Z' }), at + 30 * minute);
  assert.equal(parseReminderDueAt({ now: at, dueAt: '2026-12-06T02:30:00+0800' }), at + 30 * minute);
  const last = at + 30 * 86_400_000;
  assert.equal(parseReminderDueAt({ now: at, dueAt: last }), last);
  for (const input of [{}, { inMinutes: 0.99 }, { dueAt: last + 1 }, { inMinutes: '2' }, { dueAt: '明天' },
    { dueAt: '2026-02-30T03:00', now: Date.parse('2026-02-28T00:00Z') },
    { inMinutes: Infinity }, { inMinutes: 1, dueAt: at + minute }]) {
    assert.throws(() => parseReminderDueAt({ now: at, ...input }));
  }
});

test('每个主人绑定最多 20 条待触发，关键词取消唯一匹配且过期任务不再补发', t => {
  const { reminders, setTime } = setup(t);
  for (let index = 0; index < 20; index++) reminders.create({ ...binding, inMinutes: 1, text: ` 检查\n第${index}号任务 \u200b ` });
  assert.throws(() => reminders.create({ ...binding, text: '满了', inMinutes: 1 }), /20/u);
  assert.throws(() => reminders.cancel({ ...binding, query: '检查' }), /匹配多条/u);
  assert.throws(() => reminders.create({ ...binding, text: '字'.repeat(161), inMinutes: 1 }), /长度/u);
  assert.throws(() => reminders.create({ ...binding, text: '\u200b', inMinutes: 1 }), /长度/u);
  const first = reminders.list(binding).pending.find(row => row.text === '检查 第0号任务');
  assert.ok(first);
  assert.equal(reminders.cancel({ ...binding, accountId: 'other', id: first.id }), null);
  assert.equal(reminders.cancel({ ...binding, query: '第0号' }).status, 'cancelled');
  const kept = reminders.create({ ...binding, text: '边界提醒', inMinutes: 2 });
  const independent = reminders.create({ ...binding, chatId: 'other-owner', text: '另一个会话', inMinutes: 1 });
  setTime(at + 122 * minute);
  assert.deepEqual(reminders.listDue(binding).map(row => row.id), [kept.id]);
  assert.equal(reminders.list({ ...binding, includeRecent: true }).recent.filter(row => row.status === 'expired').length, 19);
  assert.equal(reminders.list({ ...binding, chatId: independent.chatId }).pending.length, 1);
  assert.equal(reminders.markFired(kept.id, 'proactive:reminder:' + kept.id), true);
  assert.equal(reminders.requeue(kept.id), true);
  assert.equal(reminders.list(binding).pending[0].firedEventId, null);
});

test('提醒工具与北京时间提示只向主人私聊开放', t => {
  const { reminders } = setup(t);
  const tools = new Map(), sections = new Map();
  registerReminders({
    yuyu: { ownerReminderContext: id => id === 'owner-session' ? { ...binding, reminders, sourceEventId: 'wxdb:source' } : null },
    tools: { register: tool => tools.set(tool.name, tool) }, systemPrompt: { section: item => sections.set(item.name, item) },
  });
  const execute = (id, args) => tools.get('yuyu_reminder').execute(args, { agent: { id } });
  const prompt = id => sections.get('yuyu:owner-reminders').text({ agent: { id } });
  for (const id of ['visitor-session', 'group-session', 'desktop-session']) {
    assert.deepEqual(execute(id, { action: 'create', text: '导出', inMinutes: 5 }), { ok: false, error: '定时提醒仅限主人私聊使用' });
    assert.equal(prompt(id), '');
  }
  assert.match(prompt('owner-session'), /北京时间.*02:00:00.*UTC\+08:00/u);
  assert.equal(reminders.list(binding).pending.length, 0);
  const created = execute('owner-session', { action: 'create', text: '收衣服', inMinutes: 8 });
  assert.equal(created.reminder.sourceEventId, 'wxdb:source');
  assert.equal(execute('owner-session', { action: 'list' }).pending[0].id, created.reminder.id);
  assert.equal(execute('owner-session', { action: 'cancel', query: '收衣服' }).reminder.status, 'cancelled');
});

test('合批提醒保留同分钟不同绝对时刻，重启后撤回第二条即取消未入箱事件', async context => {
  const fx = setup(context);
  let tool;
  const sourceEventIds = ['wxdb:first', 'wxdb:second'];
  registerReminders({ tools: { register: item => { tool = item; } }, systemPrompt: { section() {} },
    yuyu: { ownerReminderContext: () => ({ ...binding, reminders: fx.reminders, requestedAt: at,
      sourceEventId: sourceEventIds[0], sourceEventIds }) } });
  const create = dueAt => tool.execute({ action: 'create', text: '读书', dueAt }, { agent: { id: 'owner' } }).reminder;
  const first = create(at + 601000);
  assert.equal(create(at + 601000).id, first.id);
  assert.notEqual(create(at + 641000).id, first.id);
  const reminders = fx.reopen();
  const { ledger, now, dataDir } = fx;
  assert.deepEqual(reminders.list(binding).pending[0].sourceEventIds, sourceEventIds);
  let revoked = false;
  const outreach = createProactiveOutreach({ ledger, dataDir, reminders, accountId, generation, now, chats: () => [owner],
    config: () => normalizeProactiveConfig(), biliConfig: () => DEFAULT_BILI_BRIDGE,
    sourceRevoked: id => revoked && id === sourceEventIds[1],
    dispatch: async request => {
      assert.deepEqual(request.sourceIds, sourceEventIds);
      ledger.receiveProactive({ ...request, accountId, generation, version: 1, senderId: accountId,
        sourceCursor: request.eventId, origin: 'proactive', kind: 'text', text: request.promptText }, now());
      return { pending: true };
    } });
  fx.setTime(first.dueAt);
  assert.equal((await outreach.pollReminders()).pending, true);
  revoked = true;
  await outreach.pollReminders();
  const rows = reminders.list({ ...binding, includeRecent: true });
  assert.equal(rows.pending.length, 0);
  assert.deepEqual(rows.recent.map(row => row.status), ['cancelled', 'cancelled']);
  assert.equal(ledger.db.prepare('SELECT state FROM inbox WHERE event_id=?').get('proactive:reminder:' + first.id).state, 'skipped');
  assert.equal(ledger.db.prepare('SELECT count(*) AS total FROM outbox').get().total, 0);
});

test('甲 pending 不阻塞同轮到期的乙，超时按原事项降级且只入箱一次', async context => {
  const { ledger, dataDir, reminders, now, setTime } = setup(context);
  const scheduled = ['事项甲','事项乙'].map((text,index) => reminders.create({ ...binding, text, inMinutes: index + 1 }));
  let submits = 0;
  const dispatcher = new TextDispatcher({ ledger, accountId, generation, now, peers: [owner], workspace: { id: 'ws' },
    signal: new AbortController().signal, sessions: {
      async createInWorkspace() { return 'owner-session'; },
      async final() { return { status: submits ? 'pending' : 'absent' }; },
      async submit() { submits++; },
    } });
  const outreach = createProactiveOutreach({ ledger, dataDir, reminders, accountId, generation, now, chats: () => [owner],
    config: () => normalizeProactiveConfig(), biliConfig: () => DEFAULT_BILI_BRIDGE,
    dispatch: request => dispatcher.dispatchProactive(request) });
  setTime(at + 2 * minute);
  assert.deepEqual(await outreach.pollReminders(), { fired: 1, pending: true });
  const messages = () => ledger.db.prepare('SELECT text FROM outbox ORDER BY rowid').all().map(row => row.text);
  assert.deepEqual(messages(), ['提醒一下：事项乙']);
  setTime(at + 3 * minute);
  await outreach.pollReminders();
  await outreach.pollReminders();
  assert.deepEqual(messages(), scheduled.toReversed().map(item => '提醒一下：' + item.text));
  assert.equal(submits, 1);
});

test('轮询准点穿透安静时段和主人配额，续跑同一模型请求且重启后只入队一次', async t => {
  const fx = setup(t);
  let { reminders } = fx;
  const scheduled = reminders.create({ ...binding, text: '收衣服', inMinutes: 1 });
  const expired = reminders.create({ ...binding, text: '过时的事', inMinutes: 1 });
  // An overdue reminder was never polled while the bridge was offline.
  fx.ledger.db.prepare('UPDATE owner_reminders SET due_at=? WHERE id=?').run(at - 3 * 60 * minute, expired.id);
  fx.setTime(at + minute);
  const settings = normalizeProactiveConfig({ dailyOwnerCap: 0, quietStart: '23:30', quietEnd: '08:30' });
  const canSend = event => permitsProactive(event, owner, settings, DEFAULT_BILI_BRIDGE, fx.now());
  const reminderEvent = { chatType: 'private', proactiveKind: 'owner-reminder' };
  assert.equal(canSend(reminderEvent), true);
  assert.equal(permitsProactive(reminderEvent, visitor, settings, DEFAULT_BILI_BRIDGE, fx.now()), false);
  assert.equal(permitsProactive({ ...reminderEvent, chatType: 'group' }, group, settings, DEFAULT_BILI_BRIDGE, fx.now()), false);
  assert.equal(permitsProactive(reminderEvent, { ...owner, replying: false }, settings, DEFAULT_BILI_BRIDGE, fx.now()), false);
  for (const override of [{ paused: true }, { enabled: false }]) {
    assert.equal(permitsProactive(reminderEvent, owner, { ...settings, ...override }, DEFAULT_BILI_BRIDGE, fx.now()), false);
  }
  const calls = new Map();
  let ready = false, dispatches = 0;
  const sessions = {
    async createInWorkspace() { return 'owner-session'; },
    async final(_id, requestId) {
      if (!calls.has(requestId)) return { status: 'absent' };
      return ready ? { status: 'ready', text: '记得收衣服哦。' } : { status: 'pending' };
    },
    async submit({ requestId, text }) {
      assert.equal(calls.has(requestId), false);
      calls.set(requestId, text);
    },
  };
  const makeOutreach = () => {
    const dispatcher = new TextDispatcher({ ledger: fx.ledger, sessions, workspace: { id: 'workspace' },
      accountId, generation, peers: [owner, visitor, group], now: fx.now, signal: new AbortController().signal, canDispatchProactive: canSend });
    const stub = { load() {}, status() { return {}; } };
    return createProactiveOutreach({ dataDir: fx.dataDir, ledger: fx.ledger, accountId, generation, chats: () => [owner, visitor, group],
      now: fx.now, config: () => settings, biliConfig: () => DEFAULT_BILI_BRIDGE, reminders,
      biliDynamics: stub, biliShare: stub, dispatch: event => { dispatches++; return dispatcher.dispatchProactive(event); } });
  };
  const eventId = 'proactive:reminder:' + scheduled.id;
  const initial = makeOutreach();
  await initial.tick();
  assert.equal(initial.status().quiet, true);
  assert.equal(initial.status().reminders.recent[0].status, 'expired');
  assert.equal(initial.status().reminders.pending[0].id, scheduled.id);
  assert.equal(calls.size, 1);
  assert.match([...calls.values()][0], /收衣服/u);
  assert.equal(fx.ledger.db.prepare('SELECT state FROM inbox WHERE event_id=?').get(eventId).state, 'proactive');
  const work = fx.ledger.db.prepare('SELECT expires_at FROM event_work WHERE event_id=?');
  assert.equal(work.get(eventId).expires_at, scheduled.dueAt + REMINDER_MAX_STALE_MS + 1);
  // A request saved by an older build still has the former five-minute work deadline.
  fx.ledger.db.prepare('UPDATE event_work SET expires_at=? WHERE event_id=?').run(scheduled.dueAt + 5 * minute, eventId);
  reminders = fx.reopen();
  fx.setTime(scheduled.dueAt + 15 * minute);
  ready = true;
  await makeOutreach().pollReminders();
  assert.equal(calls.size, 1);
  assert.equal(fx.ledger.db.prepare('SELECT COUNT(*) n FROM outbox WHERE event_id=?').get(eventId).n, 1);
  assert.equal(fx.ledger.db.prepare('SELECT expires_at FROM outbox WHERE event_id=?').get(eventId).expires_at,
    scheduled.dueAt + REMINDER_MAX_STALE_MS + 1);
  assert.equal(reminders.list({ ...binding, includeRecent: true }).recent.find(row => row.id === scheduled.id).firedEventId, eventId);

  // Simulate a restart after committed enqueue but before the reminder status write.
  assert.equal(reminders.requeue(scheduled.id), true);
  reminders = fx.reopen();
  const restarted = makeOutreach();
  await restarted.pollReminders();
  assert.equal(dispatches, 2);
  assert.equal(fx.ledger.db.prepare('SELECT COUNT(*) n FROM outbox WHERE event_id=?').get(eventId).n, 1);
  assert.equal(restarted.status().dailyOwnerCount, 0);
  assert.equal(restarted.status().unansweredStreak, 0);
  assert.equal(restarted.status().reminders.pending.length, 0);
  assert.equal(fx.ledger.proactiveSuperseded({ ...binding, proactiveKind: 'owner-reminder', chatType: 'private',
    sentAt: at, generation, eventId }), false);
});

test('提醒模型跳过、退化或泄漏时安全回退，拦截后没有 outbox 的提醒到期才归档', async t => {
  const { ledger, dataDir, reminders, now, setTime } = setup(t);
  const fixtures = [
    ['收衣服', { status: 'ready', text: '[SKIP]' }],
    ['喝水', { status: 'ready', text: '' }],
    ['拿快递', { status: 'rejected', reason: 'degenerate-fragment' }],
    ['预约复查', { status: 'ready', text: '准备好啦\nSESSDATA=fixture-secret' }],
    ['【跨平台认人】内部材料', { status: 'ready', text: '[SKIP]' }],
  ];
  const due = fixtures.map(([text]) => reminders.create({ ...binding, text, inMinutes: 1 }));
  const byRequest = new Map();
  const dispatcher = new TextDispatcher({ ledger, accountId, generation, now, workspace: { id: 'workspace' },
    peers: [owner], signal: new AbortController().signal, sessions: {
      async createInWorkspace() { return 'owner-session'; },
      async final(_id, request) { return byRequest.get(request) ?? { status: 'absent' }; },
      async submit({ requestId, text }) {
        byRequest.set(requestId, fixtures.find(([item]) => text.includes(JSON.stringify(item)))?.[1]);
      },
    } });
  const outreach = createProactiveOutreach({ ledger, dataDir, reminders, accountId, generation, now, chats: () => [owner],
    config: () => normalizeProactiveConfig(), biliConfig: () => DEFAULT_BILI_BRIDGE,
    dispatch: event => dispatcher.dispatchProactive(event) });
  setTime(at + minute);
  assert.equal((await outreach.pollReminders()).fired, 4);
  for (const reminder of due.slice(0, 4)) {
    const row = ledger.db.prepare('SELECT text FROM outbox WHERE event_id=?').get('proactive:reminder:' + reminder.id);
    assert.equal(row.text, '提醒一下：' + reminder.text);
  }
  const blocked = due.at(-1);
  const blockedEventId = 'proactive:reminder:' + blocked.id;
  assert.equal(ledger.db.prepare('SELECT state FROM inbox WHERE event_id=?').get(blockedEventId).state, 'skipped');
  assert.equal(ledger.db.prepare('SELECT 1 FROM outbox WHERE event_id=?').get(blockedEventId), undefined);
  assert.deepEqual(reminders.list(binding).pending.map(row => row.id), [blocked.id]);
  setTime(blocked.dueAt + REMINDER_MAX_STALE_MS);
  assert.equal((await outreach.pollReminders()).fired, 0);
  const expired = reminders.list({ ...binding, includeRecent: true }).recent.find(row => row.id === blocked.id);
  assert.equal(expired.status, 'expired');
  assert.equal(expired.firedEventId, null);
});

test('管理入口以登记的主人创建、取消提醒并在状态中展示，拒绝调用方指定会话', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'yuyu-reminder-admin-'));
  const cleanup = [];
  try {
    const configDir = path.join(dir, 'yuyu-v3');
    mkdirSync(configDir);
    writeFileSync(path.join(configDir, 'bridge.local.json'), JSON.stringify({
      version: 1, mode: 'test-private', paused: true, accountId, generation,
      pythonPath: process.execPath, dbRoot: 'fixture-db', accountDirectory: 'fixture-folder', keysFile: 'fixture-keys.json',
      peers: [{ ...owner, displayName: '主人', alias: 'fixture-owner' }],
    }));
    let facade;
    await applyHost({ dshHomePath: (...parts) => path.join(dir, ...parts),
      workspaceRegistry: { create: async directory => ({ id: 'workspace', path: directory }) },
      effect: install => cleanup.push(install()), provide: (name, value) => { if (name === 'yuyu') facade = value; },
      get: () => null, on() {},
    });
    const server = createServer(managementHandler(facade));
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    cleanup.push(() => new Promise(resolve => server.close(resolve)));
    const post = (action, values) => fetch(`http://127.0.0.1:${server.address().port}/api/yuyu/manage`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-yuyu-management': '1' },
      body: JSON.stringify({ action, values }),
    });
    const stale=await post('reminderCreate',{text:'喝水',inMinutes:5,expectedOwnerChatId:'former'});
    assert.equal(stale.status,400);
    assert.match((await stale.json()).error,/主人已切换/);
    for (const invalid of [{ text: '喝水', inMinutes: 5, chatId: visitor.chatId }, { text: '喝水', inMinutes: '5' },
      { text: 'a'.repeat(161), inMinutes: 5 }, { text: '喝水', inMinutes: 0.5 }, { text: '喝水', dueAt: 123 }]) {
      assert.equal((await post('reminderCreate', invalid)).status, 400);
    }
    const create = await post('reminderCreate', { text: '喝水', inMinutes: 5 });
    assert.equal(create.status, 200);
    const { reminder } = await create.json();
    assert.equal(reminder.chatId, owner.chatId);
    assert.deepEqual((await (await post('status')).json()).proactive.reminders.pending.map(row => row.id), [reminder.id]);
    assert.equal((await post('reminderCancel', { id: 'invalid' })).status, 400);
    const cancelled = await post('proactive', { op: 'reminderCancel', id: reminder.id });
    assert.equal(cancelled.status, 200);
    assert.equal((await cancelled.json()).reminder.status, 'cancelled');
    assert.equal((await (await post('status')).json()).proactive.reminders.recent[0].id, reminder.id);
  } finally {
    for (const close of cleanup.reverse()) await close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('相对提醒以请求毫秒为准，旧分钟键只匹配完全相同的到期时间',async t=>{
  const fx=setup(t), sourceEventId='wxdb:one';
  const {createHash}=await import('node:crypto');
  const text='喝水', dueAt=at+minute;
  const key=createHash('sha256').update(JSON.stringify([sourceEventId,text,Math.floor(dueAt/minute)])).digest('hex');
  const old=fx.reminders.create({...binding,text,dueAt,sourceEventId,idempotencyKey:key});
  let tool;
  registerReminders({tools:{register:item=>{tool=item;}},systemPrompt:{section(){}},
    yuyu:{ownerReminderContext:()=>({...binding,sourceEventId,requestedAt:at,reminders:fx.reminders})}});
  const create=inMinutes=>tool.execute({action:'create',text,inMinutes},{agent:{id:'owner'}}).reminder;
  fx.setTime(at+9000);
  assert.equal(create(1).id,old.id);
  const later=create(1.5);
  assert.equal(later.dueAt,at+90000);
  assert.notEqual(later.id,old.id);
  fx.setTime(at+200000);
  assert.equal(create(1.5).id,later.id);
});

test('3.7.8 旧提醒从合批事件恢复同代主人来源并修补单元素收件记录',async t=>{
  const {backfillReminderSources}=await import('../src/harness/owner-reminders.js');
  const {ledger,reminders}=setup(t);
  const source=(id,chatId=owner.chatId)=>({version:1,eventId:'wxdb:'+id,accountId,generation,chatType:'private',chatId,
    senderId:chatId,kind:'text',text:'提醒我',sourceCursor:JSON.stringify({shard:'s',localId:1}),sentAt:at});
  const first=source('first'),second=source('second'),other=source('other','visitor'),old={...source('old'),generation:'old'};
  ledger.receive([first,second,other,old]);
  ledger.db.prepare('INSERT INTO event_work(event_id,session_id,request_id,created_at,expires_at,batch_source_ids) VALUES (?,?,?,?,?,?)')
    .run(first.eventId,'s','r',at,at+minute,JSON.stringify([first,second,other,old].map(e=>e.eventId)));
  const reminder=reminders.create({...binding,text:'喝水',inMinutes:1,sourceEventId:first.eventId});
  ledger.db.exec('UPDATE owner_reminders SET source_event_ids=NULL');
  const eventId='proactive:reminder:'+reminder.id;
  ledger.receiveProactive({...first,eventId,sourceCursor:eventId,senderId:accountId,origin:'proactive',proactiveKind:'owner-reminder',sourceIds:[first.eventId]});
  for(let i=0;i<2;i++)backfillReminderSources(ledger,{accountId,generation});
  const expected=[first.eventId,second.eventId];
  assert.deepEqual(reminders.list(binding).pending[0].sourceEventIds,expected);
  assert.deepEqual(JSON.parse(ledger.db.prepare('SELECT payload FROM inbox WHERE event_id=?').get(eventId).payload).sourceIds,expected);
});

test('社交免打扰保留已委托提醒和系统告警，普通私聊不受影响', async t => {
  const { ChatRegistry } = await import('../src/delivery/chat-registry.js');
  const { ledger } = setup(t);
  new ChatRegistry({ ledger, accountId, generation, seeds: [owner] });
  const event = { version: 1, accountId, generation, chatType: 'private', chatId: owner.chatId, senderId: owner.chatId,
    eventId: 'wxdb:quiet', sourceCursor: '1', sentAt: at, kind: 'text', text: '今天别主动发了' };
  ledger.receive([event], at);
  for (const proactiveKind of ['owner-reminder', 'system-alert', undefined, 'thread-followup', 'morning-greeting']) {
    const reason = ledger.ownerContactBlock({ ...event, proactiveKind }, at + minute);
    assert.equal(reason, ['thread-followup', 'morning-greeting'].includes(proactiveKind) ? 'temporary-quiet' : null);
  }
});

test('旧库只回填当天仍有效的主人静默与解除，重复启动、撤回解除及午夜到期均安全', async t => {
  const { ChatRegistry } = await import('../src/delivery/chat-registry.js');
  const { ownerContactIntent } = await import('../src/harness/owner-contact-policy.js');
  const fx=setup(t), start=Date.parse('2026-12-22T18:00:00+08:00'), midnight=start+3600000*6;
  for(const line of ['今晚12点前别找我','今晚十二点前别找我'])
    assert.equal(ownerContactIntent(line,start).rule.expiresAt,midnight);
  const msg=(n,text,extra={})=>({version:1,accountId,generation,chatType:'private',chatId:owner.chatId,senderId:owner.chatId,
    eventId:'wxdb:'+n,sourceCursor:String(n),sentAt:start+n,kind:'text',text,...extra});
  fx.ledger.receive([msg(1,'今晚十二点前别找我'),msg(2,'可以来找我了'),msg(3,'今天别找我',{forwarded:true}),
    msg(4,'今天别找我'),msg(5,'今天别找我'),msg(6,'一分钟别找我'),msg(7,'别给我推荐视频了'),
    msg(8,'今天别找我',{senderId:'other'}),msg(9,'今天别找我',{sentAt:start-86400000})],start);
  const revoked=new Set(['wxdb:4']);
  const check=now=>fx.ledger.ownerContactBlock({...binding,generation,chatType:'private',proactiveKind:'owner-outreach'},now,{sync:true});
  for(let i=0;i<2;i++){
    fx.reopen();
    new ChatRegistry({ledger:fx.ledger,accountId,generation,seeds:[owner]});
    fx.ledger.contactReplayIds=new Set(['wxdb:5']);
    fx.ledger.contactSourceRevoked=id=>revoked.has(id);
    assert.equal(check(start+2*minute),null);
    assert.deepEqual(fx.ledger.db.prepare('SELECT source_event_id FROM owner_contact_boundaries ORDER BY id').all().map(r=>r.source_event_id),['wxdb:1','wxdb:2']);
  }
  revoked.add('wxdb:2');
  assert.equal(check(midnight-1),'temporary-quiet');
  assert.equal(check(midnight),null);
});

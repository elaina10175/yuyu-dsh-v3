import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { apply as applyAgent } from '../src/agent/index.js';
import { createBiliControl } from '../src/bili/bili-control.js';
import { Ledger } from '../src/delivery/ledger.js';
import { createProactiveOutreach, permitsProactive } from '../src/harness/proactive-outreach.js';
import { NativeSessions } from '../src/harness/sessions.js';
import { TextDispatcher } from '../src/harness/text-dispatcher.js';
import { startBridge } from '../src/host/bridge-runtime.js';
import { DEFAULT_BILI_BRIDGE, DEFAULT_PROACTIVE, normalizeBiliBridgeConfig, normalizeProactiveConfig } from '../src/host/config-schema.js';
import { apply as applyHost } from '../src/host/index.js';
import { managementHandler } from '../src/host/management.js';

const minute = 60_000;
const account = { accountId: 'fixture-account', generation: 'fixture-generation' };
const owner = { chatType: 'private', chatId: 'fixture-owner', isMaster: true, replying: true };
const visitor = { chatType: 'private', chatId: 'fixture-visitor', replying: true };
const group = { chatType: 'group', chatId: 'fixture-group', replying: true };
const label = ({ chatType, chatId }) => ({ chatType, chatId });
const morning = Date.parse('2026-04-01T08:30:00+08:00');
const evening = Date.parse('2026-04-01T23:00:00+08:00');
const sensitive = 'C:\\fixture\\private.json\n    at synthetic (file:///fixture/module.js:4:1)\nSESSDATA=fixture-secret UID=fixture-subject';
const serviceStatus = { ok: true, available: true, scheduler: { running: true, disabled: false, reason: null, lastError: null },
  peakOffload: true, peakNow: true, loggedIn: true, limits: { daily: 20, replyDaily: 8, taDaily: 12 },
  quotaToday: { comment: 5, total: 5, reply: 3, ta: 2 }, interactEnabled: true, commentListenEnabled: false,
  nightWindows: [{ start: '23:00', end: '08:00' }], memoryCard: { chars: 900, maxChars: 1000, percent: 90, level: 2 } };

test('3.5 capabilities validate new keys and retain explicit values from earlier saved configs', () => {
  assert.deepEqual(normalizeProactiveConfig(), DEFAULT_PROACTIVE);
  assert.deepEqual(normalizeBiliBridgeConfig(), DEFAULT_BILI_BRIDGE);
  assert.ok(Object.isFrozen(DEFAULT_PROACTIVE) && Object.isFrozen(DEFAULT_BILI_BRIDGE));
  assert.equal(DEFAULT_BILI_BRIDGE.ownerControlEnabled, true);
  const expected = { minIdleMinutes: 90, morningGreetingEnabled: true, morningGreetingTime: '08:30',
    eveningGreetingEnabled: true, eveningGreetingTime: '23:00', greetingWindowMinutes: 45, systemAlertsEnabled: true };
  assert.deepEqual(Object.fromEntries(Object.keys(expected).map(key => [key, DEFAULT_PROACTIVE[key]])), expected);
  assert.deepEqual(normalizeProactiveConfig({ minIdleMinutes: 180, dailyOwnerCap: 4, paused: true }),
    { ...DEFAULT_PROACTIVE, minIdleMinutes: 180, dailyOwnerCap: 4, paused: true });
  assert.deepEqual(normalizeBiliBridgeConfig({ includeLink: false, enabled: false }), { ...DEFAULT_BILI_BRIDGE, includeLink: false, enabled: false });
  for (const key of ['morningGreetingEnabled', 'eveningGreetingEnabled', 'systemAlertsEnabled']) {
    assert.equal(normalizeProactiveConfig({ [key]: false })[key], false);
    for (const invalid of [null, 1, 'false']) assert.throws(() => normalizeProactiveConfig({ [key]: invalid }), new RegExp(key));
  }
  for (const invalid of [null, 0, 'true']) assert.throws(() => normalizeBiliBridgeConfig({ ownerControlEnabled: invalid }), /ownerControlEnabled/u);
  for (const key of ['morningGreetingTime', 'eveningGreetingTime']) {
    for (const valid of ['00:00', '23:59']) assert.equal(normalizeProactiveConfig({ [key]: valid })[key], valid);
    for (const invalid of ['8:30', '24:00', '08:60', 830]) assert.throws(() => normalizeProactiveConfig({ [key]: invalid }), new RegExp(key));
  }
  for (const invalid of [14, 121, 15.5, '45']) assert.throws(() => normalizeProactiveConfig({ greetingWindowMinutes: invalid }), /greetingWindowMinutes/u);
  for (const valid of [15, 120]) assert.equal(normalizeProactiveConfig({ greetingWindowMinutes: valid }).greetingWindowMinutes, valid);
});

test('Bili status resolves synchronously and dynamically while writes validate and serialize', async () => {
  let service, enabled = true;
  const control = createBiliControl({ getService: () => service, isEnabled: () => enabled });
  const missing = { ok: true, available: false, enabled: true, reason: 'surfcore-unavailable', scheduler: null };
  assert.deepEqual(control.status(), missing);
  assert.deepEqual(createBiliControl({ getService: () => { throw Error(sensitive); } }).status(), missing);
  assert.deepEqual(createBiliControl({ getService: () => ({ status() { throw Error(sensitive); } }) }).status(), missing);
  assert.equal((await control.execute('pause')).unavailable, true);
  const calls = [];
  let releasePause, pauseEntered;
  const barrier = new Promise(resolve => { releasePause = resolve; });
  const entered = new Promise(resolve => { pauseEntered = resolve; });
  service = { status: () => serviceStatus,
    async pause() { calls.push(['pause']); pauseEntered(); await barrier; return { ok: true, paused: true, scheduler: serviceStatus.scheduler }; },
    resume() { calls.push(['resume']); return { ok: true, resumed: true }; },
    wakeNow(values) { calls.push(['wakeNow', values]); return { ok: true }; },
    listenNow(values) { calls.push(['listenNow', values]); return { ok: true, checked: 2 }; },
    setPeakOffload(value) { calls.push(['setPeakOffload', value]); return { ok: true, peakOffload: value }; },
  };
  assert.deepEqual(control.status(), { ...serviceStatus, enabled: true });
  assert.deepEqual(await control.execute('status'), control.status());
  for (const [action, options] of [['constructor'], ['pause', null], ['resume', []], ['status', { force: false }],
    ['wakeNow', { force: 'false' }], ['listenNow', { force: undefined }], ['pause', Object.create({ custom: true })],
    ['pause', { [Symbol('extra')]: true }], ['pause', new Date()], ['setPeakOffload', {}], ['setPeakOffload', { enabled: 0 }],
    ['setPeakOffload', { enabled: false, force: true }]]) assert.equal((await control.execute(action, options)).ok, false);
  assert.deepEqual(calls, []);
  const paused = control.execute('pause');
  await entered;
  const resumed = control.execute('resume');
  await Promise.resolve();
  assert.deepEqual(calls, [['pause']]);
  releasePause();
  assert.equal((await paused).paused, true);
  assert.equal((await resumed).resumed, true);
  await control.execute('wakeNow', { force: false });
  assert.equal((await control.execute('listenNow', { force: true })).checked, 2);
  assert.equal((await control.execute('setPeakOffload', { enabled: false })).peakOffload, false);
  enabled = false;
  assert.equal((await control.execute('pause')).blocked, true);
  assert.equal(control.status().enabled, false);
  assert.deepEqual(calls, [['pause'], ['resume'], ['wakeNow', { force: false }], ['listenNow', { force: true }], ['setPeakOffload', false]]);
});

test('Bili cooldown is per successful trigger and service errors or credentials are masked', async () => {
  let now = 0, attempts = 0, listenMode = 'noop', allowed = true;
  const control = createBiliControl({ now: () => now, getService: () => ({
    status: () => ({
      ...serviceStatus,
      scheduler: { ...serviceStatus.scheduler, reason: 'budget-unavailable', sessionId: '11111111-1111-4111-8111-111111111111', lastError: sensitive },
      nightWindows: ['8:00-24:00', '24:00-08:00', { start: '0:00', end: '24:00' }],
      cookie: sensitive,
    }),
    pause: () => { throw Error(sensitive); }, resume: async () => ({ ok: false, error: sensitive }),
    wakeNow: () => ++attempts === 1 ? { ok: true, skipped: true, reason: 'peak' }
      : attempts === 2 ? { ok: true }
      : { ok: true, triggered: true },
    listenNow: () => listenMode === 'noop' ? { ok: true, skipped: false, checked: 2 }
      : { ok: true, skipped: false, listened: true, triggered: false },
  }) });
  assert.equal(Object.hasOwn(control.status().scheduler, 'sessionId'), false);
  assert.equal(control.status().scheduler.reason, 'budget-unavailable');
  assert.deepEqual(control.status().nightWindows, ['08:00-24:00', { start: '00:00', end: '24:00' }]);
  assert.deepEqual(await control.execute('wakeNow'), { ok: true, skipped: true, reason: 'peak' });
  // Empty trigger / listen noop must NOT consume the cooldown window.
  assert.equal((await control.execute('wakeNow')).ok, true);
  assert.equal((await control.execute('listenNow')).skipped, false);
  assert.deepEqual(await control.execute('wakeNow'), { ok: true, triggered: true });
  listenMode = 'listened';
  assert.equal((await control.execute('listenNow')).listened, true);
  now = 1001;
  for (const action of ['wakeNow', 'listenNow']) assert.deepEqual(await control.execute(action, { force: true }),
    { ok: true, skipped: true, reason: 'cooldown', cooldownRemainingSec: 59 });
  assert.equal(attempts, 3);
  now = 60_000;
  assert.equal((await control.execute('wakeNow')).skipped, undefined);
  assert.equal(attempts, 4);
  assert.equal((await control.execute('status', {}, { authorize: () => allowed })).ok, true);
  allowed = false;
  assert.equal((await control.execute('status', {}, { authorize: () => allowed })).blocked, true);
  const failure = await control.execute('pause');
  assert.equal(failure.ok, false);
  assert.deepEqual(await control.execute('resume'), failure);
  assert.doesNotMatch(JSON.stringify([control.status(), failure]), /fixture|SESSDATA|UID|\\\\|file:/u);
});

function agentFixture(groupConversation = false) {
  const hooks = new Map(), sections = new Map(), registered = new Map(), calls = [];
  const settings = { ...DEFAULT_BILI_BRIDGE };
  const proactive = new Set(['fixture-proactive']);
  const register = (tool, options = {}) => {
    registered.set(tool.name, { tool, when: options.when });
    return () => registered.delete(tool.name);
  };
  let guard;
  const ctx = {
    yuyu: { biliBridgeConfig: () => settings, describeSession: () => '',
      isOwnerSession: id => ['fixture-owner', 'fixture-proactive'].includes(id), isProactiveTurn: id => proactive.has(id),
      controlBili: async (action, options) => { calls.push([action, options]); return action === 'status' ? serviceStatus : { ok: true, peakOffload: options.enabled }; } },
    on(event, callback) {
      const handlers = hooks.get(event) ?? new Set();
      hooks.set(event, handlers);
      handlers.add(callback);
      return () => handlers.delete(callback);
    },
    effect() {},
    systemPrompt: { section: section => sections.set(section.name, section), context() {} },
    tools: { register, schemas: () => [...registered.values()].map(entry => entry.tool), get: name => registered.get(name)?.tool,
      restrict: () => () => {}, guard: check => { guard = check; } },
  };
  applyAgent(ctx, { groupConversation });
  return { sections, calls, settings, proactive, registered, guard,
    agent(id, nested = false) {
      const resolvedTools = new Map();
      const agent = nested ? { session: { id } } : { id };
      let assembledPrompt = '';
      const emit = (event, payload) => { for (const hook of hooks.get(event) ?? []) hook({ agent, ...payload }); };
      return {
        agent,
        tools: resolvedTools,
        promptText: () => assembledPrompt,
        step: async (messages = []) => {
          // Mirror real @deepseek-ai/dsh-agent-loop preStep(): claim -> tools.resolve -> systemPrompt.assemble -> agent/pre-step
          for (const message of messages) emit('agent/inbox/claimed', { message });
          resolvedTools.clear();
          for (const [toolName, entry] of registered) {
            if (!entry.when || await entry.when({ agent })) resolvedTools.set(toolName, entry.tool);
          }
          const toolSet = { view: scope => scope === agent ? resolvedTools : new Map() };
          assembledPrompt = sections.get('yuyu:bili-control')?.text({ agent, toolSet }) ?? '';
          let next = () => ({ kind: 'enter', messages });
          for (const hook of [...(hooks.get('agent/pre-step') ?? [])].reverse()) {
            const downstream = next;
            next = () => hook({ agent, messages }, downstream);
          }
          await next();
        },
        stop: () => emit('agent/turn-stopping', {}),
      };
    } };
}

test('agent tool schemas, guidance and execution are limited to current owner private turns', async () => {
  const fx = agentFixture(), ownerScope = fx.agent('fixture-owner', true);
  const name = 'yuyu_bili_control', section = fx.sections.get('yuyu:bili-control');
  assert.equal(section.order, 10316);
  assert.equal(section.interpolate, false);
  const registration = fx.registered.get(name);
  assert.equal(typeof registration?.when, 'function');
  // First step immediately sees the tool at tools.resolve + systemPrompt.assemble time before agent/pre-step finishes.
  await ownerScope.step([{ source: { kind: 'user' }, text: 'hello' }]);
  const tool = ownerScope.tools.get(name);
  assert.ok(tool);
  assert.match(ownerScope.promptText(), /yuyu_bili_control.*严禁伪造/u);
  assert.equal(fx.guard({ name, agent: ownerScope.agent }), undefined);
  assert.match(section.text(ownerScope), /yuyu_bili_control.*严禁伪造/u);
  const call = (scope, args = { action: 'status' }) => tool.execute(args, scope);
  assert.match((await call(ownerScope)).text, /运行中.*高峰时段.*5\/20.*90%/u);
  assert.equal((await call(ownerScope, { action: 'setPeakOffload' })).ok, false);
  assert.match((await call(ownerScope, { action: 'setPeakOffload', peakOffload: false })).text, /关闭峰时顺延/u);
  for (const id of ['fixture-group', 'fixture-visitor', 'fixture-desktop', 'fixture-proactive']) {
    const scope = fx.agent(id);
    await scope.step([{ source: { kind: 'user' } }]);
    assert.equal(scope.tools.has(name), false, id);
    assert.equal(scope.promptText(), '', id);
    assert.equal(section.text(scope), '', id);
    assert.equal((await call(scope)).blocked, true, id);
  }
  await ownerScope.step([{ source: { kind: 'user', rpcId: 'yuyu:proactive:fixture' } }]);
  assert.equal(ownerScope.tools.has(name), false);
  assert.equal(ownerScope.promptText(), '');
  assert.equal(section.text(ownerScope), '');
  assert.equal((await call(ownerScope)).blocked, true);
  // Step 2 inside the same proactive turn (non-user tool/context claim) keeps proactive block intact.
  await ownerScope.step([{ source: { kind: 'tool' } }]);
  assert.equal(ownerScope.tools.has(name), false);
  assert.equal((await call(ownerScope)).blocked, true);
  ownerScope.stop();
  await ownerScope.step([{ source: { kind: 'user' } }]);
  assert.ok(ownerScope.tools.has(name));
  fx.settings.ownerControlEnabled = false;
  assert.equal((await call(ownerScope)).blocked, true);
  await ownerScope.step();
  assert.equal(ownerScope.tools.has(name), false);
  assert.equal(ownerScope.promptText(), '');
  assert.equal(section.text(ownerScope), '');
  fx.settings.ownerControlEnabled = true;
  fx.settings.enabled = false;
  await ownerScope.step();
  assert.equal(ownerScope.tools.has(name), false);
  assert.equal(ownerScope.promptText(), '');
  assert.equal(section.text(ownerScope), '');
  assert.equal((await call(ownerScope)).blocked, true);
  fx.settings.enabled = true;
  await ownerScope.step();
  assert.ok(ownerScope.tools.has(name));
  ownerScope.stop();
  const groupPreset = agentFixture(true);
  assert.equal(groupPreset.registered.has(name), false);
  assert.equal(groupPreset.sections.has(section.name), false);
  const excluded = groupPreset.agent('fixture-owner');
  await excluded.step();
  assert.equal(excluded.tools.has(name), false);
  assert.deepEqual(fx.calls, [['status', {}], ['setPeakOffload', { enabled: false }]]);
});

function directory(t) {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'yuyu-control-greetings-'));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  return dataDir;
}

function outreachFixture(t, { at = morning, config, bili } = {}) {
  const dataDir = directory(t);
  const ledger = new Ledger(':memory:');
  t.after(() => ledger.close());
  const peers = [{ ...owner }, visitor, group];
  const settings = { ...DEFAULT_PROACTIVE, ...config };
  const biliSettings = { ...DEFAULT_BILI_BRIDGE, shareEnabled: false, ...bili };
  const clock = { at };
  const now = () => clock.at;
  const model = { pending: false, calls: [], finals: 0, requests: new Map() };
  let sessionsCreated = 0, polls = 0;
  const sessions = {
    async createInWorkspace() { return `fixture-session-${++sessionsCreated}`; },
    async submit(input) { model.calls.push(input); model.requests.set(input.requestId, input); },
    async final(_sessionId, id) {
      model.finals++;
      const request = model.requests.get(id);
      return !request ? { status: 'absent' } : model.pending ? { status: 'pending' } : { status: 'ready', text: '合成问候测试正文' };
    },
  };
  function build() {
    const dispatcher = new TextDispatcher({ ledger, ...account, sessions, workspace: { id: 'fixture-workspace' },
      peers, now, signal: new AbortController().signal,
      canDispatchProactive: event => permitsProactive(event, peers.find(peer => peer.chatId === event.chatId), settings, biliSettings, now()) });
    const outreach = createProactiveOutreach({ ledger, dataDir, ...account, chats: () => peers, config: () => settings, biliConfig: () => biliSettings,
      dispatch: event => dispatcher.dispatchProactive(event), now,
      biliDynamics: { load() {}, status: () => ({}), poll() { polls++; } },
      biliShare: { load() {}, status: () => ({}), select: () => null, reconcile() {} } });
    return { dispatcher, outreach };
  }
  const find = id => ledger.db.prepare('SELECT state,payload FROM inbox WHERE event_id=?').get(id);
  const greet = kind => ledger.db.prepare('SELECT event_id FROM inbox WHERE event_id GLOB ? ORDER BY event_id').all(`proactive:${kind}:*`).map(row => row.event_id);
  const inbound = (eventId, sentAt) => ledger.receive([{ version: 1, eventId, ...account, ...label(owner), senderId: owner.chatId,
    kind: 'text', sourceCursor: eventId, sentAt, text: '合成用户测试正文' }], sentAt);
  const settle = (eventId, status) => {
    const command = ledger.claim(account.accountId, now(), minute, account.generation);
    assert.equal(command?.event_id, eventId);
    ledger.executing(command.command_id, command.lease_id, now());
    const receipt = { commandId: command.command_id, leaseId: command.lease_id, status };
    if (status === 'confirmed') receipt.evidence = { kind: 'observed-self-message', messageId: `fixture-${command.command_id}`,
      observedAt: now(), ...account, ...label(owner), text: command.text };
    ledger.result(receipt, now());
  };
  return { ...build(), build, ledger, clock, settings, peers, model, greet, find, inbound, settle, polls: () => polls };
}

test('automatic greetings run during quiet time and owner idle, and resume and dedupe through restart', async t => {
  const fx = outreachFixture(t, { config: { quietStart: '22:00', quietEnd: '09:30' } });
  fx.inbound('fixture-before-window', morning - minute);
  const before = fx.ledger.db.prepare('SELECT total_changes() AS n').get().n;
  const preview = fx.outreach.previewGreetings();
  assert.equal(fx.ledger.db.prepare('SELECT total_changes() AS n').get().n, before);
  const [candidate] = preview.candidates;
  assert.equal(candidate.inWindow, true);
  assert.equal(candidate.reason, null);
  assert.equal(candidate.windowStartMs, morning);
  assert.equal(candidate.time, '08:30');
  assert.equal(candidate.sentToday, false);
  fx.model.pending = true;
  await fx.outreach.tick();
  assert.equal(fx.find(candidate.eventId).state, 'proactive');
  fx.model.pending = false;
  const { outreach } = fx.build();
  await outreach.tick();
  assert.equal(fx.find(candidate.eventId).state, 'outbox-created');
  assert.equal(fx.model.calls.length, 1);
  assert.equal(outreach.status().greetings.morningSentToday, true);
  fx.settle(candidate.eventId, 'confirmed');
  await outreach.tick();
  assert.equal(fx.model.calls.length, 1);
  fx.clock.at = evening;
  fx.inbound('fixture-evening-idle', evening - minute);
  fx.settings.quietStart = '23:30';
  assert.equal((await outreach.previewOutreach()).reason, 'owner-idle');
  await outreach.tick();
  const [eventId] = fx.greet('evening-greeting');
  fx.settle(eventId, 'confirmed');
  assert.match(eventId, /^proactive:evening-greeting:2026-04-01:[a-f0-9]{16}$/u);
  assert.equal(fx.polls(), 4);
  const status = outreach.status();
  assert.equal(status.greetings.eveningSentToday, true);
  assert.deepEqual([status.dailyOwnerCount, status.unansweredStreak, status.confirmedCount, status.cooldownUntil], [0, 0, 0, 0]);
  assert.equal(fx.ledger.db.prepare('SELECT version FROM schema_version').get().version, 6);
});

test('greeting windows are inclusive at the start, exclusive at the end, and preserve the date through midnight', async t => {
  const midnight = Date.parse('2026-04-02T00:00:00+08:00');
  const fx = outreachFixture(t, { at: midnight + 30 * minute, config: { eveningGreetingTime: '23:45', dailyOwnerCap: 0 }, bili: { enabled: false } });
  await fx.outreach.tick();
  assert.deepEqual(fx.greet('evening-greeting'), []);
  fx.clock.at--;
  const candidate = fx.outreach.previewGreetings().candidates[1];
  assert.equal(candidate.windowStartMs, midnight - 15 * minute);
  assert.equal(candidate.windowDate, '2026-04-01');
  assert.equal(candidate.inWindow, true);
  await fx.outreach.tick();
  assert.deepEqual(fx.greet('evening-greeting'), [candidate.eventId]);
  assert.equal(fx.outreach.status().greetings.eveningSentToday, false);
  fx.clock.at = midnight + 60 * minute;
  const manual = await fx.outreach.triggerEveningGreeting();
  assert.equal(manual.accepted, true);
  assert.match(manual.eventId, /^proactive:evening-greeting:2026-04-02:/u);
  assert.equal((await fx.build().outreach.triggerEveningGreeting()).duplicate, true);
  assert.equal(fx.outreach.status().greetings.eveningSentToday, true);
  assert.equal(fx.polls(), 0);
});

test('owner activity inside the window, owner reply permissions and disabled switches suppress greetings', async t => {
  const fx = outreachFixture(t, { at: morning + 10 * minute });
  fx.inbound('fixture-window-start', morning);
  const [candidate] = fx.outreach.previewGreetings().candidates;
  assert.equal(candidate.ownerActive, true);
  assert.equal(candidate.reason, 'owner-active-in-window');
  await fx.outreach.tick();
  assert.deepEqual(fx.greet('morning-greeting'), []);
  assert.equal((await fx.outreach.triggerMorningGreeting()).reason, 'owner-active-in-window');
  fx.clock.at = morning + 60 * minute;
  fx.peers[0].replying = false;
  assert.equal((await fx.outreach.triggerMorningGreeting()).reason, 'no-owner');
  fx.peers[0].replying = true;
  fx.settings.morningGreetingEnabled = false;
  assert.equal((await fx.outreach.triggerMorningGreeting()).reason, 'disabled');
  fx.settings.morningGreetingEnabled = true;
  assert.equal((await fx.outreach.triggerMorningGreeting()).accepted, true);
});

test('alerts bypass quiet time only at level 3 or higher, use direct text, and enforce owner-only delivery', async t => {
  const fx = outreachFixture(t, { at: evening + 45 * minute });
  fx.inbound('fixture-recent-inbound', fx.clock.at - minute);
  const alert = { chars: 950, maxChars: 1000, percent: 95, message: sensitive };
  for (const level of [1, 2]) assert.deepEqual(await fx.outreach.notifyOwnerAlert({ ...alert, level }),
    { ok: false, skipped: true, reason: 'quiet-window' });
  const result = await fx.outreach.notifyOwnerAlert({ ...alert, level: 3 });
  assert.equal(result.ok, true);
  const stored = fx.find(result.eventId).payload;
  const event = JSON.parse(stored);
  assert.equal(event.alertLevel, 3);
  assert.match(event.text, /紧急告警.*95%.*950 \/ 1000.*压缩记忆卡/u);
  assert.doesNotMatch(stored, /private\.json|fixture-secret|fixture-subject|file:\/\//u);
  assert.equal(fx.model.finals, 0);
  assert.equal(fx.model.calls.length, 0);
  fx.settle(result.eventId, 'confirmed');
  const status = fx.outreach.status();
  assert.deepEqual([status.dailyOwnerCount, status.unansweredStreak, status.confirmedCount, status.cooldownUntil], [0, 0, 0, 0]);
  const repeated = await fx.outreach.notifyOwnerAlert({ ...alert, level: 4 });
  assert.match(repeated.eventId, /:L3:2:/u);
  const custom = await fx.outreach.notifyOwnerAlert({ kind: sensitive, level: 3 });
  assert.equal(custom.ok, true);
  assert.doesNotMatch(fx.find(custom.eventId).payload, /private\.json|fixture-secret|fixture-subject/u);
  for (const peer of [visitor, group]) for (const proactiveKind of ['morning-greeting', 'evening-greeting', 'system-alert']) {
    const denied = await fx.dispatcher.dispatchProactive({ eventId: 'proactive:fixture-denied', ...label(peer), proactiveKind, directText: '合成提示' });
    assert.equal(denied.reason, 'proactive-target-ineligible');
  }
  for (const malformed of [null, [], { level: '3' }, { chars: sensitive }, { maxChars: 0 }, { percent: Infinity }]) {
    assert.equal((await fx.outreach.notifyOwnerAlert(malformed)).ok, false);
  }
  fx.peers[0].replying = false;
  assert.equal((await fx.outreach.notifyOwnerAlert({ level: 3 })).reason, 'no-owner');
  fx.peers[0].replying = true;
  fx.settings.systemAlertsEnabled = false;
  assert.equal((await fx.outreach.notifyOwnerAlert({ level: 3 })).reason, 'disabled');
  fx.settings.paused = true;
  assert.equal((await fx.outreach.notifyOwnerAlert({ level: 3 })).reason, 'paused-or-disabled');
});

test('greetings and alerts respect delivery failure limits and use indexed lookups', async t => {
  const fx = outreachFixture(t);
  const plans = [];
  const prepare = fx.ledger.db.prepare.bind(fx.ledger.db);
  fx.ledger.db.prepare = sql => {
    const statement = prepare(sql);
    if (/SELECT (?:state FROM inbox WHERE event_id=\?|MAX\(json_extract|COUNT\(DISTINCT o\.event_id\)|COALESCE\(MAX\(CAST)/u.test(sql)) {
      const get = statement.get.bind(statement);
      statement.get = (...args) => {
        plans.push({ sql, details: prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...args).map(row => row.detail) });
        return get(...args);
      };
    }
    return statement;
  };
  for (const delay of [0, 16, 61]) {
    fx.clock.at += delay * minute;
    const sent = await fx.outreach.notifyOwnerAlert({ level: 1 });
    assert.ok(sent.ok);
    fx.settle(sent.eventId, 'failed');
    if (delay === 0) {
      assert.equal((await fx.outreach.triggerMorningGreeting()).reason, 'failure-cooldown');
      assert.equal((await fx.outreach.notifyOwnerAlert({ level: 3 })).reason, 'failure-cooldown');
    }
  }
  assert.equal((await fx.outreach.triggerEveningGreeting()).reason, 'failure-daily-cap');
  assert.equal((await fx.outreach.notifyOwnerAlert({ level: 3 })).reason, 'failure-daily-cap');
  assert.ok(plans.some(({ details }) => details.some(line => /event_id=\?/u.test(line))));
  assert.ok(plans.some(({ details }) => details.some(line => /event_id>\? AND event_id<\?/u.test(line))));
  for (const { sql, details } of plans) assert.doesNotMatch(details.join('\n'), /\bSCAN (?:inbox|outbox|o|i)\b/u, sql);
});

const bridgeConfig = { version: 1, mode: 'test-private', ...account,
  pythonPath: path.resolve('../whale-girl-3.4.6-full/runtime/python/python.exe'), dbRoot: 'fixture-db', accountDirectory: 'fixture-directory',
  keysFile: 'fixture-keys.json', peers: [{ ...owner, displayName: '合成主人', alias: 'fixture-master', focusPolicy: 'background-only' }] };

test('host snapshots and management expose SurfCore controls and validate management operations', async t => {
  const dataDir = directory(t);
  const configDir = path.join(dataDir, 'yuyu-v3');
  mkdirSync(configDir);
  const configFile = path.join(configDir, 'bridge.local.json');
  writeFileSync(configFile, JSON.stringify({ ...bridgeConfig, paused: true }));
  let facade, surfcore;
  const cleanup = [];
  const calls = [];
  await applyHost({ dshHomePath: (...parts) => path.join(dataDir, ...parts),
    workspaceRegistry: { create: async directory => ({ id: 'fixture-workspace', path: directory }) },
    effect: install => cleanup.push(install()), provide: (name, value) => { if (name === 'yuyu') facade = value; },
    get: name => name === 'surfcore.bili.control.v1' ? surfcore : null, on() {} });
  try {
    const snapshot = facade.managementSnapshot();
    assert.equal(snapshot.bili.control.available, false);
    assert.equal(facade.isOwnerSession('fixture-desktop'), false);
    assert.deepEqual(facade.notifyOwnerAlert(), { ok: false, skipped: true, reason: 'runtime-unavailable' });
    surfcore = { status: () => serviceStatus,
      pause: () => ({ ok: true, paused: true }), resume: () => ({ ok: true, resumed: true }),
      wakeNow: value => { calls.push(['wake', value]); return { ok: true }; },
      listenNow: value => { calls.push(['listen', value]); return { ok: true }; },
      setPeakOffload: enabled => { calls.push(['peak', enabled]); return { ok: true, peakOffload: enabled }; } };
    const server = createServer(managementHandler(facade));
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    cleanup.push(() => new Promise(resolve => server.close(resolve)));
    const post = (action, values) => fetch(`http://127.0.0.1:${server.address().port}/api/yuyu/manage`, { method: 'POST',
      headers: { 'content-type': 'application/json', 'x-yuyu-management': '1' }, body: JSON.stringify({ action, values }) });
    assert.deepEqual(facade.managementSnapshot().bili.control, { ...serviceStatus, enabled: true });
    for (const values of [{ op: 'controlPeakOffload' }, { op: 'controlPeakOffload', enabled: 'true' }, { op: 'controlStatus', force: true },
      { op: 'controlWake', force: 1 }, { op: 'controlPause', enabled: false }]) assert.equal((await post('bili', values)).status, 400);
    for (const [values, key] of [[{ op: 'controlStatus' }, 'available'], [{ op: 'controlPause' }, 'paused'], [{ op: 'controlResume' }, 'resumed'],
      [{ op: 'controlWake', force: false }, 'ok'], [{ op: 'controlListen', force: true }, 'ok']]) {
      const response = await post('bili', values);
      assert.equal(response.status, 200);
      assert.equal((await response.json())[key], true);
    }
    assert.equal((await (await post('bili', { op: 'controlPeakOffload', enabled: false })).json()).peakOffload, false);
    assert.deepEqual(calls, [['wake', { force: false }], ['listen', { force: true }], ['peak', false]]);
    assert.equal((await (await post('proactive', { op: 'previewGreetings' })).json()).reason, 'paused-or-disabled');
    for (const op of ['triggerMorningGreeting', 'triggerEveningGreeting']) {
      assert.match((await (await post('proactive', { op })).json()).error, /暂停或未就绪/u);
    }
    assert.equal((await post('proactive', { op: 'previewGreetings', extra: true })).status, 400);
    const next = await facade.configure({ biliBridge: { ownerControlEnabled: false }, proactive: { morningGreetingEnabled: false,
      morningGreetingTime: '07:00', eveningGreetingEnabled: false, eveningGreetingTime: '22:30', greetingWindowMinutes: 60, systemAlertsEnabled: false } });
    assert.equal(next.restarted, false);
    assert.equal(next.bili.control.enabled, false);
    assert.equal((await facade.controlBili('pause')).blocked, true);
    const saved = JSON.parse(readFileSync(configFile, 'utf8'));
    assert.equal(saved.biliBridge.ownerControlEnabled, false);
    assert.deepEqual(saved.proactive, { ...DEFAULT_PROACTIVE, morningGreetingEnabled: false, morningGreetingTime: '07:00',
      eveningGreetingEnabled: false, eveningGreetingTime: '22:30', greetingWindowMinutes: 60, systemAlertsEnabled: false });
  } finally {
    for (const close of cleanup.reverse()) await close();
  }
});

test('bridge runtime authenticates owner bindings in the current account and generation', async t => {
  const dataDir = directory(t);
  const ledger = new Ledger(path.join(dataDir, 'host.sqlite'));
  const insert = ledger.db.prepare('INSERT INTO conversation_bindings VALUES (?, ?, ?, ?, ?, ?, ?)');
  for (const [name, peer, generation] of [['owner', owner, account.generation], ['other', visitor, account.generation],
    ['group', group, account.generation], ['old', owner, 'fixture-old-generation']]) {
    insert.run(`fixture-binding-${name}`, account.accountId, generation, peer.chatType, peer.chatId, 'fixture-workspace', `fixture-session-${name}`);
  }
  ledger.close();
  const runtime = await startBridge({ agents: { get: () => null }, sessions: {}, sessionController: {} }, { id: 'fixture-workspace' }, bridgeConfig,
    { dataDir, ownerDir: dataDir, spawnWorker: (exe, _args, options) => spawn(exe, ['tests/fixtures/idle-worker.py'], options) });
  try {
    assert.equal(runtime.isOwnerSession('fixture-session-owner'), true);
    for (const id of ['fixture-session-other', 'fixture-session-group', 'fixture-session-old', 'fixture-desktop', undefined]) {
      assert.equal(runtime.isOwnerSession(id), false, id);
    }
    assert.deepEqual(runtime.notifyOwnerAlert(), { ok: false, skipped: true, reason: 'runtime-unavailable' });
  } finally {
    await runtime.stop();
  }
  assert.equal(runtime.isOwnerSession('fixture-session-owner'), false);
});

test('P0: yuyu_bili_control 严格阻断混合输入、跨步同轮主动+用户及排队期撤权，但放行绑定内独立桌面输入', async () => {
  const eventsBySession = new Map();
  const ns = new NativeSessions({
    agents: { get: id => eventsBySession.has(id) ? { session: { ownEvents: () => eventsBySession.get(id) } } : null },
    sessionController: {},
  });
  eventsBySession.set('s-ready', [
    { type: 'turn/start', data: { turn: 't1' } },
    { type: 'user/message', data: { source: { kind: 'user', rpcId: 'yuyu:proactive:g1' } } },
  ]);
  assert.equal(ns.hasActiveRequest('s-ready', 'yuyu:proactive:g1'), true);
  eventsBySession.set('s-mixed', [
    { type: 'turn/start', data: { turn: 't1' } },
    { type: 'user/message', data: { source: { kind: 'user', rpcId: 'yuyu:proactive:g1' } } },
    { type: 'user/message', data: { source: { kind: 'user', rpcId: 'yuyu:chat:2' } } },
  ]);
  assert.equal(ns.activeTurn('s-mixed', 'yuyu:proactive:g1'), null);
  assert.equal(ns.hasActiveRequest('s-mixed', 'yuyu:proactive:g1'), true);
  eventsBySession.set('s-ended', [
    ...eventsBySession.get('s-mixed'),
    { type: 'turn/end', data: { turn: 't1' } },
  ]);
  assert.equal(ns.hasActiveRequest('s-ended', 'yuyu:proactive:g1'), false);

  const fx = agentFixture();
  const ownerScope = fx.agent('fixture-owner', true);
  const directEvents = [{ type: 'turn/start', data: { turn: 't-direct' } }, { type: 'user/message', data: { source: { kind: 'user' } } }];
  directEvents.push({ type: 'user/message', data: { source: { kind: 'cua-inputs-released' } } });
  ownerScope.agent.session.ownEvents = () => directEvents;
  await ownerScope.step([{ source: { kind: 'user' }, text: '查一下 B 站状态' }]);
  const tool = ownerScope.tools.get('yuyu_bili_control');
  assert.ok(tool);
  assert.equal((await tool.execute({ action: 'status' }, ownerScope)).ok, true);
  // Mixing direct input followed by proactive message in the same turn must block immediately.
  await ownerScope.step([{ source: { kind: 'user', rpcId: 'yuyu:proactive:late' }, text: '晚安' }]);
  assert.equal(ownerScope.tools.has('yuyu_bili_control'), false);
  assert.equal((await tool.execute({ action: 'pause' }, ownerScope)).blocked, true);
  ownerScope.stop();
  // Next unmixed direct turn in bound owner session recovers access.
  await ownerScope.step([{ source: { kind: 'user' }, text: '现在可以暂停吗' }]);
  assert.equal(ownerScope.tools.has('yuyu_bili_control'), true);
  // Two distinct user rpcIds in one turn also trigger mixed-source isolation.
  await ownerScope.step([{ source: { kind: 'user', rpcId: 'yuyu:wechat:a' } }]);
  await ownerScope.step([{ source: { kind: 'user', rpcId: 'yuyu:wechat:b' } }]);
  assert.equal(ownerScope.tools.has('yuyu_bili_control'), false);
  ownerScope.stop();
  // Even without prior inbox hook, active ownEvents containing mixed or proactive sources blocks execution.
  const freshOwner = fx.agent('fixture-owner', true);
  freshOwner.agent.session.ownEvents = () => [
    { type: 'turn/start', data: { turn: 't-mix' } },
    { type: 'user/message', data: { source: { kind: 'user', rpcId: 'yuyu:wechat:1' } } },
    { type: 'user/message', data: { source: { kind: 'user' } } },
  ];
  assert.equal((await tool.execute({ action: 'pause' }, freshOwner)).blocked, true);

  // Queued call whose authorization is revoked while awaiting an earlier queue task must not execute.
  let releaseFirst, firstEntered;
  const barrier = new Promise(resolve => { releaseFirst = resolve; });
  const entered = new Promise(resolve => { firstEntered = resolve; });
  let wakeCalls = 0, allowInQueue = true;
  const control = createBiliControl({
    getService: () => ({
      async pause() { firstEntered(); await barrier; return { ok: true, paused: true }; },
      wakeNow() { wakeCalls++; return { ok: true, triggered: true }; },
    }),
  });
  const first = control.execute('pause', {}, { authorize: () => allowInQueue });
  await entered;
  const second = control.execute('wakeNow', {}, { authorize: () => allowInQueue });
  allowInQueue = false;
  releaseFirst();
  assert.equal((await first).paused, true);
  const blockedSecond = await second;
  assert.equal(blockedSecond.blocked, true);
  assert.equal(wakeCalls, 0);
});

test('P1-1/P1-9/P2-1/P2-2: alertKey 幂等重投、问候窗口期限收紧、跨零点退避与失败状态区分', async t => {
  const fx = outreachFixture(t, { config: { quietStart: '22:00', quietEnd: '09:30' } });
  // P1-9: auto greeting generated after windowEndMs expires instead of dispatching to outbox.
  fx.inbound('fixture-before', morning - minute);
  const candidate = fx.outreach.previewGreetings().candidates[0];
  fx.clock.at = candidate.windowEndMs - 2 * minute;
  fx.model.pending = true;
  await fx.outreach.tick();
  assert.equal(fx.find(candidate.eventId).state, 'proactive');
  assert.equal(fx.ledger.db.prepare('SELECT expires_at FROM event_work WHERE event_id=?').get(candidate.eventId).expires_at,
    candidate.windowEndMs);
  fx.clock.at = candidate.windowEndMs + 1;
  fx.model.pending = false;
  await fx.outreach.tick();
  assert.equal(fx.find(candidate.eventId).state, 'skipped');
  assert.equal(fx.outreach.status().greetings.morningStatus, 'skipped');
  assert.equal(fx.outreach.status().greetings.morningSentToday, false);

  // P1-1: alertKey reuses in-flight slot, advances slot after failure (post-cooldown), and dedupes confirmed.
  fx.clock.at += 30 * minute;
  const firstAlert = await fx.outreach.notifyOwnerAlert({ kind: 'memory-card-alert', level: 2, percent: 90, alertKey: 'mc:90' });
  assert.deepEqual([firstAlert.ok, firstAlert.deliveryStatus, firstAlert.confirmed], [true, 'in-flight', false]);
  const dupInFlight = await fx.outreach.notifyOwnerAlert({ kind: 'memory-card-alert', level: 2, percent: 90, alertKey: 'mc:90' });
  assert.deepEqual([dupInFlight.ok, dupInFlight.duplicate, dupInFlight.deliveryStatus, dupInFlight.eventId],
    [true, true, 'in-flight', firstAlert.eventId]);
  fx.settle(firstAlert.eventId, 'failed');
  assert.equal(fx.outreach.status().ownerDeliveryFailedToday, 1);
  // While within failure cooldown, same alertKey retry is skipped with ok=false rather than falsely reporting ok=true.
  const blockedRetry = await fx.outreach.notifyOwnerAlert({ kind: 'memory-card-alert', level: 2, percent: 90, alertKey: 'mc:90' });
  assert.deepEqual([blockedRetry.ok, blockedRetry.skipped], [false, true]);
  fx.clock.at += 16 * minute;
  const secondAlert = await fx.outreach.notifyOwnerAlert({ kind: 'memory-card-alert', level: 2, percent: 90, alertKey: 'mc:90' });
  assert.equal(secondAlert.ok, true);
  assert.notEqual(secondAlert.eventId, firstAlert.eventId);
  fx.settle(secondAlert.eventId, 'confirmed');
  const dupConfirmed = await fx.outreach.notifyOwnerAlert({ kind: 'memory-card-alert', level: 2, percent: 90, alertKey: 'mc:90' });
  assert.deepEqual([dupConfirmed.ok, dupConfirmed.confirmed, dupConfirmed.duplicate, dupConfirmed.deliveryStatus],
    [true, true, true, 'confirmed']);

  // P2-2: failed manual greeting must report failed status and sentToday=false.
  const fxFail = outreachFixture(t, { at: morning });
  await fxFail.outreach.triggerMorningGreeting();
  const [failedGreetId] = fxFail.greet('morning-greeting');
  fxFail.settle(failedGreetId, 'failed');
  assert.equal(fxFail.outreach.status().greetings.morningStatus, 'failed');
  assert.equal(fxFail.outreach.status().greetings.morningSentToday, false);
  assert.equal(fxFail.outreach.previewGreetings().candidates[0].sentToday, false);
  assert.equal(fxFail.outreach.status().ownerDeliveryFailedToday, 1);

  // P2-1: delivery failure at 23:59 still triggers failure cooldown at 00:05 the next day (within 24h window).
  const beforeMidnight = Date.parse('2026-04-01T23:59:00+08:00');
  const fxNight = outreachFixture(t, { at: beforeMidnight, config: { quietStart: '02:00', quietEnd: '03:00' } });
  const a1 = await fxNight.outreach.notifyOwnerAlert({ kind: 'memory-card-alert', level: 2, percent: 91 });
  assert.equal(a1.ok, true);
  fxNight.settle(a1.eventId, 'failed');
  fxNight.clock.at = beforeMidnight + 6 * minute;
  const a2 = await fxNight.outreach.notifyOwnerAlert({ kind: 'memory-card-alert', level: 2, percent: 91 });
  assert.deepEqual(a2, { ok: false, skipped: true, reason: 'failure-cooldown' });
});

test('主人临时免打扰覆盖预览、手动和自动问候，过期不补发窗口内早安', async t => {
  const { ChatRegistry } = await import('../src/delivery/chat-registry.js');
  const fx = outreachFixture(t);
  new ChatRegistry({ ledger: fx.ledger, ...account, seeds: [owner] });
  fx.ledger.receive([{ ...account, ...label(owner), version: 1, eventId: 'wxdb:quiet', sourceCursor: '1',
    senderId: owner.chatId, kind: 'text', sentAt: morning - 110 * minute, text: '两小时别找我' }], morning);
  const changes = fx.ledger.db.prepare('SELECT total_changes() n').get().n;
  assert.equal(fx.outreach.previewGreetings().candidates[0].reason, 'temporary-quiet');
  assert.equal(fx.ledger.db.prepare('SELECT total_changes() n').get().n, changes);
  assert.equal((await fx.outreach.triggerMorningGreeting()).skipped, true);
  await fx.outreach.tick();
  fx.clock.at += 11 * minute;
  await fx.outreach.tick();
  assert.equal(fx.model.calls.length, 0);
  fx.clock.at = evening;
  assert.equal((await fx.outreach.triggerEveningGreeting()).accepted, true);
});

test('主人推荐动词完整匹配，视频指代只绑定唯一 BVID', async () => {
  const {ownerContactIntent}=await import('../src/harness/owner-contact-policy.js');
  for(const [text,type,kind,key] of [
    ['别再给我推荐视频了','channel-ban','video',''],['别给我推荐钢琴演奏了','topic-ban','topic','钢琴演奏'],
    ['可以继续给我推荐视频了','channel-allow','video','']]){
    const rule=ownerContactIntent(text,morning).rule;
    assert.deepEqual([rule.boundaryType,rule.targetKind,rule.targetKey],[type,kind,key]);
  }
  const bvid='BV0000000012';
  for(const text of ['别再发这个视频了','别再推这条了','别再推荐这部了','别再推荐这部已经看过了','别再发这个视频了，已经看过了']){
    assert.equal(ownerContactIntent(text,morning).needsVideoReference,true,text);
    const {rule}=ownerContactIntent(text,morning,{bvid});
    assert.deepEqual([rule.boundaryType,rule.targetKey],['video-ban',bvid]);
  }
});

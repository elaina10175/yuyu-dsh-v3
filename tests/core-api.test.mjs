import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { get } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import test from 'node:test';
import { startCoreApi } from '../src/core/api.js';
import { CoreTurns } from '../src/core/turns.js';

const snapshotDto = { characterId: 'yuyu', scene: 'desktop-private', personaRevision: 'persona-1',
  styleRevision: 'style-1', policyRevision: 'policy-1', degraded: false };
const healthDto = { protocolVersion: 1, state: 'ready', personaRevision: 'persona-1', memorySchema: 1,
  adapters: { wechat: 'paused', coopanion: 'ready' } };
const account = (id = 'desk-1', capabilities = ['event:user.text', 'event:user.transcript', 'persona:read', 'turn:cancel', 'reply:read', 'receipt:write']) => ({
  channel: 'coopanion', accountId: id, epoch: 'epoch-1', conversationId: 'desktop-private', principalId: `principal:${id}`, capabilities,
});
const event = (eventId, text = 'synthetic input') => ({ protocolVersion: 1, eventId, channel: 'coopanion', epoch: 'epoch-1',
  conversationId: 'desktop-private', type: 'user.text', occurredAt: new Date().toISOString(), payload: { text } });

async function fixture(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'yuyu-core-api-'));
  const file = path.join(root, 'turns.sqlite');
  const discoveryFile = path.join(root, 'discovery.json');
  const identities = new Map([['test-token-1', account()], ['test-token-2', account('desk-2')], ['health-only', account('desk-3', [])]]);
  let authorize = () => true;
  let snapshot = () => ({ ...snapshotDto, context: { prompt: 'private test fixture' } });
  let accepting = true;
  let turns;
  let api;
  async function start(generate, options = {}) {
    turns = new CoreTurns({ file, snapshot: identity => snapshot(identity), generate,
      authorize: turn => authorize(turn), ...options });
    api = await startCoreApi({ turns, authenticate: token => identities.get(token), snapshot: identity => snapshot(identity),
      health: () => healthDto, accepting: () => accepting, discoveryFile });
  }
  async function close() {
    await api?.close();
    await turns?.close();
  }
  t.after(async () => {
    await close();
    await rm(root, { force: true, recursive: true });
  });
  function request(route, { token = 'test-token-1', headers, ...init } = {}) {
    return fetch(api.endpoint + route, { ...init, headers: { authorization: token ? `Bearer ${token}` : '', ...headers } });
  }
  const post = (route, value, init = {}) => request(route, { ...init, method: 'POST', body: JSON.stringify(value),
    headers: { 'content-type': 'application/json', ...init.headers } });
  return { file, discoveryFile, start, close, request, post, identities, get turns() { return turns; }, get api() { return api; },
    set authorize(value) { authorize = value; }, set snapshot(value) { snapshot = value; }, set accepting(value) { accepting = value; } };
}

async function until(fn) {
  for (let i = 0; i < 100; i += 1) {
    const value = await fn();
    if (value) return value;
    await delay(10);
  }
  assert.fail('Timed out waiting for Core turn');
}

test('loopback API authenticates identity, validates exact protocol and publishes only safe discovery and snapshot fields', async t => {
  const f = await fixture(t);
  await f.start(() => ({ text: 'test reply' }));
  const discovery = JSON.parse(await readFile(f.discoveryFile, 'utf8'));
  assert.deepEqual(discovery, { endpoint: f.api.endpoint, generation: f.api.generation, protocolVersion: 1 });
  assert.equal(f.api.lastSeenAt, null);
  const noToken = await f.request('/v1/health', { token: null });
  assert.equal(noToken.status, 401);
  assert.equal((await noToken.json()).code, 'core.unauthenticated');
  assert.equal((await f.request('/v1/health', { headers: { origin: 'http://127.0.0.1' } })).status, 403);
  const rebound = await new Promise((resolve, reject) => get(f.api.endpoint + '/v1/health', {
    headers: { host: 'rebinding.invalid', authorization: 'Bearer test-token-1' },
  }, response => { response.resume(); resolve(response.statusCode); }).on('error', reject));
  assert.equal(rebound, 403);
  assert.deepEqual(await (await f.request('/v1/health', { token: 'health-only' })).json(), healthDto);
  assert.ok(f.api.lastSeenAt);
  assert.equal((await f.request('/v1/persona/snapshot', { token: 'health-only' })).status, 403);
  assert.deepEqual(await (await f.request('/v1/persona/snapshot')).json(), snapshotDto);
  assert.equal((await f.request('/v1/persona/snapshot?characterId=other')).status, 400);
  assert.equal((await f.post('/v1/events', { ...event('spoof'), principalId: 'owner' })).status, 400);
  assert.equal((await f.post('/v1/events', { ...event('epoch'), epoch: 'forged' })).status, 403);
  assert.equal((await f.post('/v1/events', event('no-cap'), { token: 'health-only' })).status, 403);
  assert.equal((await f.post('/v1/events', event('large', '中'.repeat(25_000)))).status, 413);
  assert.equal((await f.post('/v1/events', { ...event('bad-date'), occurredAt: '2026-02-30T00:00:00Z' })).status, 400);
  assert.equal((await f.request('/v1/stream?cursor=9007199254740992')).status, 400);
  f.accepting = false;
  const paused = await f.post('/v1/events', event('paused'));
  assert.equal(paused.status, 503);
  assert.equal((await paused.json()).code, 'core.adapter-paused');
  assert.deepEqual(f.turns.status(), { turns: {}, receipts: {} });
});

test('durable dedupe, independent conversation lanes, safe output and idempotent receipts across reconnect/restart', async t => {
  const f = await fixture(t);
  const calls = [];
  const held = Promise.withResolvers();
  await f.start(async ({ event, identity, snapshot }) => {
    calls.push({ id: event.eventId, account: identity.accountId });
    assert.equal(snapshot.context.prompt, 'private test fixture');
    if (event.eventId === 'held') await Promise.race([held.promise, delay(3000, null, { ref: false })]);
    return { text: '<think>private</think>你好！', presentation: { expression: 'execute-program', speak: true } };
  });
  const firstEvent = event('held');
  const first = await f.post('/v1/events', firstEvent);
  assert.equal(first.status, 202);
  const ack = await first.json();
  const retry = await f.post('/v1/events', { ...firstEvent, occurredAt: '2026-11-13T00:00:00Z' });
  assert.equal(retry.status, 200);
  assert.deepEqual(await retry.json(), { turnId: ack.turnId, duplicate: true });
  assert.equal((await f.post('/v1/events', event('held', 'different'))).status, 409);
  assert.equal((await f.post('/v1/events', event('same-text-new-id'))).status, 202);
  assert.equal((await f.post('/v1/events', event('other'), { token: 'test-token-2' })).status, 202);
  const other = await until(async () => {
    const value = await (await f.request('/v1/stream?cursor=0', { token: 'test-token-2' })).json();
    return value.actions[0];
  });
  assert.deepEqual(calls, [{ id: 'held', account: 'desk-1' }, { id: 'other', account: 'desk-2' }]);
  assert.deepEqual(await (await f.request('/v1/stream?cursor=0')).json(), { cursor: 0, actions: [] });
  const crossReceipt = { actionId: other.actionId, effect: 'bubble', status: 'completed' };
  assert.equal((await f.post('/v1/receipts', crossReceipt)).status, 404);
  assert.equal((await f.post(`/v1/turns/${ack.turnId}/cancel`, {}, { token: 'test-token-2' })).status, 404);
  held.resolve();
  await until(() => f.turns.status().turns.complete === 3);
  const payload = await (await f.request('/v1/stream?cursor=0')).json();
  assert.equal(payload.actions.length, 2);
  assert.equal(payload.actions[0].text, '你好！');
  assert.deepEqual(payload.actions[0].presentation, { expression: 'neutral', speak: true });
  const receipt = { actionId: payload.actions[0].actionId, effect: 'bubble', status: 'completed' };
  assert.equal((await f.post('/v1/receipts', receipt)).status, 204);
  assert.equal((await f.post('/v1/receipts', receipt)).status, 204);
  assert.equal((await f.post('/v1/receipts', { ...receipt, status: 'unknown' })).status, 409);
  assert.equal((await f.post('/v1/receipts', { ...receipt, effect: 'speech', status: 'unknown' })).status, 204);
  assert.deepEqual(f.turns.status().receipts, { completed: 1, unknown: 1 });
  await f.close();
  await assert.rejects(readFile(f.discoveryFile), { code: 'ENOENT' });
  await f.start(() => assert.fail('Completed turns are never generated twice'));
  assert.deepEqual(await (await f.request('/v1/stream?cursor=0')).json(), payload);
  assert.deepEqual(await (await f.request(`/v1/stream?cursor=${payload.cursor}`)).json(), { cursor: payload.cursor, actions: [] });
  assert.deepEqual(await (await f.post('/v1/events', firstEvent)).json(), { turnId: ack.turnId, duplicate: true });
  assert.throws(() => new CoreTurns({ file: f.file }), /locked/);
});

test('cancellation, policy recheck, expiry and interrupted-generation recovery suppress late actions', async t => {
  const f = await fixture(t);
  const held = Promise.withResolvers();
  let now = Date.now();
  let captured;
  let allowed = true;
  f.authorize = ({ snapshot, stage }) => stage === 'start' || (allowed && snapshot.policyRevision === 'policy-1');
  await f.start(async ({ event, snapshot, signal }) => {
    if (event.eventId === 'blocked') {
      captured = { snapshot, signal };
      await Promise.race([held.promise, delay(3000, null, { ref: false })]);
    }
    return { text: 'approved synthetic output' };
  }, { now: () => now, replyTtlMs: 50, inputTtlMs: 100 });
  const blocked = await (await f.post('/v1/events', event('blocked'))).json();
  await until(() => captured);
  assert.equal((await f.post('/v1/events', event('expired-before-generation'))).status, 202);
  now += 101;
  f.snapshot = () => ({ ...snapshotDto, personaRevision: 'persona-2' });
  assert.equal((await f.post(`/v1/turns/${blocked.turnId}/cancel`, {})).status, 204);
  assert.equal(captured.signal.aborted, true);
  assert.equal(captured.snapshot.personaRevision, 'persona-1');
  held.resolve();
  await f.post('/v1/events', event('visible'));
  await until(() => f.turns.status().turns.complete === 1);
  const valid = await (await f.request('/v1/stream?cursor=0')).json();
  assert.equal(valid.actions[0].personaRevision, 'persona-2');
  allowed = false;
  const rechecked = await (await f.request('/v1/stream?cursor=0')).json();
  assert.deepEqual(rechecked, { cursor: valid.cursor, actions: [] });
  await f.post('/v1/events', event('forbidden-at-finish'));
  await until(() => f.turns.status().turns.cancelled === 3);
  allowed = true;
  const expires = await (await f.post('/v1/events', event('expiring'))).json();
  await until(() => f.turns.status().turns.complete === 1);
  now += 51;
  assert.deepEqual((await (await f.request('/v1/stream?cursor=0')).json()).actions, []);
  assert.equal(f.turns.status().turns.expired, 2);
  await f.close();

  // Emulate the last durable write before an abrupt process exit during generation.
  const db = new DatabaseSync(f.file);
  db.prepare("UPDATE core_turns SET state='running' WHERE turn_id=?").run(blocked.turnId);
  db.close();
  await f.start(() => assert.fail('An interrupted generation must not be retried'));
  assert.equal(f.turns.status().turns.unknown, 1);
  assert.equal((await f.post('/v1/events', event('blocked'))).status, 200);
  assert.equal((await f.post('/v1/events', event('expiring'))).status, 200);
  assert.equal(expires.duplicate, false);
});

test('thirty retries keep one turn and a deterministic command may advance the persisted output revision', async t => {
  const f = await fixture(t);
  let revision = 'policy-1';
  let calls = 0;
  f.authorize = ({ snapshot, stage }) => stage === 'start' || snapshot.policyRevision === revision;
  await f.start(async ({ snapshot }) => {
    calls++;
    revision = 'policy-2';
    snapshot.policyRevision = revision;
    snapshot.personaRevision = 'incorrect-new-persona';
    return { text: 'saved synthetic correction' };
  });
  const same = event('same-event');
  const replies = await Promise.all(Array.from({ length: 30 }, () => f.post('/v1/events', same)));
  assert.equal(replies.filter(reply => reply.status === 202).length, 1);
  assert.equal(replies.filter(reply => reply.status === 200).length, 29);
  const acknowledgements = await Promise.all(replies.map(reply => reply.json()));
  assert.equal(new Set(acknowledgements.map(reply => reply.turnId)).size, 1);
  await until(() => f.turns.status().turns.complete === 1);
  assert.equal(calls, 1);
  const payload = await (await f.request('/v1/stream?cursor=0')).json();
  assert.equal(payload.actions[0].policyRevision, 'policy-2');
  assert.equal(payload.actions[0].personaRevision, 'persona-1');
  f.turns.invalidate(({ turnId }) => turnId === acknowledgements[0].turnId);
  assert.deepEqual((await (await f.request('/v1/stream?cursor=0')).json()).actions, []);
});

test('example client uses the actual loopback API and its generated reply', async t => {
  const f = await fixture(t);
  await f.start(() => ({ text: 'fixture says hello' }));
  const tokenFile = path.join(path.dirname(f.file), 'credential');
  await writeFile(tokenFile, 'test-token-1\n');
  const example = fileURLToPath(new URL('../contracts/core-v1/client-example.mjs', import.meta.url));
  const { stdout } = await promisify(execFile)(process.execPath, [example, f.discoveryFile, tokenFile, 'epoch-1', 'fixture text'], { timeout: 3000 });
  assert.equal(stdout.trim(), 'fixture says hello');
  assert.deepEqual(f.turns.status().receipts, {});
});

test('recent history admits only visible, bounded replies for the same policy and principal', async t => {
  const f = await fixture(t);
  let now = Date.now();
  let cursor = 0;
  const histories = [];
  await f.start(({ identity, event, turnId, snapshot }) => {
    histories.push(f.turns.recent({ identity, turnId, policyRevision: snapshot.policyRevision }));
    return { text: `reply to ${event.eventId}`, privateCommand: event.eventId === 'command' };
  }, { now: () => now });
  async function submit(id, effect = 'bubble', token = 'test-token-1') {
    const response = await f.post('/v1/events', event(id), { token });
    assert.equal(response.status, 202);
    const { turnId } = await response.json();
    const action = await until(async () => {
      const result = await (await f.request(`/v1/stream?cursor=${cursor}`, { token })).json();
      return result.actions.find(item => item.turnId === turnId);
    });
    cursor = action.cursor;
    if (effect) assert.equal((await f.post('/v1/receipts', { actionId: action.actionId, effect, status: 'completed' }, { token })).status, 204);
    return turnId;
  }
  await submit('visible');
  await submit('voice-only', 'speech');
  await submit('command');
  await submit('other-desk', 'bubble', 'test-token-2');
  now += 60_001;
  const current = await submit('follow-up', null);
  assert.deepEqual(histories[3], []);
  assert.deepEqual(histories[4], [{ input: 'synthetic input', reply: 'reply to visible' }]);
  assert.deepEqual(f.turns.recent({ identity: account(), turnId: current, policyRevision: 'policy-2' }), []);
  f.turns.invalidate(() => true);
  assert.deepEqual(f.turns.recent({ identity: account(), turnId: current, policyRevision: 'policy-1' }), []);
});

test('source-dependent actions are rechecked across restart and stay out of recent history', async t => {
  const f = await fixture(t);
  const refs = [{ id: 'fixture-memory', recordRevision: 1, contentHash: 'fixture-hash' }];
  let valid = true;
  const checkSources = actual => { assert.deepEqual(actual, refs); return valid; };
  const generate = ({ event }) => ({ text: event.eventId, sourceFacts: event.eventId.startsWith('borrowed') ? refs : [] });
  const start = () => f.start(generate, { checkSources });
  const submit = async id => {
    const { turnId } = await (await f.post('/v1/events', event(id))).json();
    await f.turns.whenIdle();
    return turnId;
  };
  const stream = async cursor => (await f.request(`/v1/stream?cursor=${cursor}`)).json();
  await start();
  await submit('borrowed-before-restart');
  const { actions: [original], cursor } = await stream(0);
  assert.equal(original.text, 'borrowed-before-restart');
  assert.equal('sourceFacts' in original, false);
  await f.post('/v1/receipts', { actionId: original.actionId, effect: 'bubble', status: 'completed' });
  const pending = await submit('borrowed-pending');
  await f.close();
  await start();
  valid = false;
  const local = await submit('local');
  const result = await stream(cursor);
  assert.deepEqual(result.actions.map(action => action.turnId), [local]);
  assert.equal((await stream(0)).actions.some(action => action.turnId === pending || action.actionId === original.actionId), false);
  assert.deepEqual(f.turns.recent({ identity: account(), turnId: local, policyRevision: 'policy-1' }), []);
  valid = true;
  assert.deepEqual((await stream(cursor)).actions.map(action => action.turnId), [local]);
});

test('cancellation during asynchronous stream verification prevents publication', async t => {
  const f = await fixture(t);
  let checking, release;
  const started = new Promise(resolve => { checking = resolve; });
  const verify = new Promise(resolve => { release = resolve; });
  let first = true;
  await f.start(() => ({ text: 'checked reply', sourceFacts: [{ id: 'fixture-memory' }] }), {
    checkSources: () => {
      if (first) { first = false; return true; }
      checking();
      return verify;
    },
  });
  const { turnId } = await (await f.post('/v1/events', event('cancel-while-checking'))).json();
  const pending = f.request('/v1/stream?cursor=0');
  await started;
  await f.post(`/v1/turns/${turnId}/cancel`, {});
  release(true);
  assert.deepEqual((await (await pending).json()).actions, []);
});

test('upgrade clears older outputs with unknown source references and retains dedupe', async t => {
  const f = await fixture(t);
  const generate = () => ({ text: 'old reply' });
  await f.start(generate);
  const submitted = event('v1-turn');
  const { turnId } = await (await f.post('/v1/events', submitted)).json();
  const original = await until(async () => (await (await f.request('/v1/stream?cursor=0')).json()).actions[0]);
  await f.post('/v1/receipts', { actionId: original.actionId, effect: 'bubble', status: 'completed' });
  await f.close();
  const old = new DatabaseSync(f.file);
  try { old.exec('ALTER TABLE core_actions DROP COLUMN source_facts; PRAGMA user_version=1;'); }
  finally { old.close(); }
  await f.start(generate);
  assert.deepEqual((await (await f.request('/v1/stream?cursor=0')).json()).actions, []);
  assert.deepEqual(await (await f.post('/v1/events', submitted)).json(), { turnId, duplicate: true });
  assert.deepEqual(f.turns.status().turns, { cancelled: 1 });
  const local = event('v2-turn');
  const { turnId: current } = await (await f.post('/v1/events', local)).json();
  assert.deepEqual(f.turns.recent({ identity: account(), turnId: current, policyRevision: 'policy-1' }), []);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Ledger } from '../src/delivery/ledger.js';
import { WechatMemoryBoundary } from '../src/adapters/wechat/memory-boundary.js';
import { NativeSessions } from '../src/harness/sessions.js';
import { TextDispatcher } from '../src/harness/text-dispatcher.js';
import { TelemetryTracker } from '../src/host/telemetry.js';

function makePrivateFixture(t, { closure = { enabled: true, requireNoOpenQuestion: true }, memory = null, batchReplies = false, hasRepair = false } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'yuyu-priv-conv-'));
  const ledger = new Ledger(path.join(dir, 'host.sqlite'));
  const telemetry = new TelemetryTracker({ now: () => now });
  t.after(() => {
    ledger.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const policy = {
    revision: 'policy:1',
    resolveWechat: ev => ev,
    authorizeSameConversationSource: () => true,
    sourceIsRevoked: () => false,
  };
  const boundary = new WechatMemoryBoundary({ ledger, policy, accountId: 'acc', generation: 'gen' });

  let now = 1_000_000;
  let seq = 0;
  const turns = new Map();
  let sessionsCount = 0;
  let handler = null;

  const sessions = {
    preset: 'yuyu-v3',
    async createInWorkspace() { return 'priv-session-' + (++sessionsCount); },
    async belongsTo() { return true; },
    ...(hasRepair ? { async repairHistory() { return []; } } : {}),
    async final(_sessionId, requestId) {
      const turn = turns.get(requestId);
      if (!turn) return { status: 'absent' };
      return turn.final ?? { status: 'pending', turnId: turn.turnId };
    },
    async submit(request) {
      const turnId = 'turn-' + (++seq);
      const item = { ...request, turnId, final: null };
      turns.set(request.requestId, item);
      if (handler) await handler(item);
    },
    activeTurn(_sessionId, requestId) {
      return turns.get(requestId)?.turnId ?? null;
    },
  };

  const dispatcher = new TextDispatcher({
    ledger,
    sessions,
    workspace: { id: 'ws' },
    accountId: 'acc',
    generation: 'gen',
    peers: [{ chatId: 'friend_1', chatType: 'private', displayName: '好友甲', focusPolicy: 'foreground-allowed', replying: true }],
    boundary,
    memory,
    batchReplies,
    privateToolReplies: true,
    closure,
    telemetry,
    crossTalk: { mode: 'off' },
    signal: new AbortController().signal,
    now: () => now,
  });

  const makeMsg = (n, text, over = {}) => ({
    version: 1,
    accountId: 'acc',
    generation: 'gen',
    chatType: 'private',
    chatId: 'friend_1',
    senderId: 'friend_1',
    eventId: 'wxdb:' + n.toString(16).padStart(64, '0'),
    sourceCursor: JSON.stringify({ shard: 'msg', localId: n }),
    sentAt: now,
    kind: 'text',
    text,
    ...over,
  });

  return {
    ledger,
    boundary,
    sessions,
    dispatcher,
    telemetry,
    turns,
    makeMsg,
    setHandler(fn) { handler = fn; },
    advance(ms) { now += ms; },
    async tick(at) { if (at != null) now = at; await dispatcher.tick(); },
    receive(...events) { ledger.receive(events, now); },
  };
}

test('private dispatcher extends the batch window for unfinished text', async t => {
  const f = makePrivateFixture(t, { batchReplies: true });
  f.receive(f.makeMsg(1, 'Fixture message,'));

  await f.tick(1_002_999);
  assert.equal(f.turns.size, 0);
  await f.tick(1_003_000);
  assert.equal(f.turns.size, 1);
});

test('私聊只用同会话已送达、未撤回的羽羽发言理解「嗯」', async t => {
  const ask = '还想让我陪你聊会儿吗？';
  for (const mode of ['question', 'goodnight', 'pending', 'failed', 'revoked', 'other-chat']) {
    await t.test(mode, async t => {
      const f = makePrivateFixture(t);
      const delivered = (n, text, { status = 'confirmed', over = {} } = {}) => {
        const origin = f.makeMsg(n, '累了一天', over);
        f.receive(origin);
        const [commandId] = f.ledger.enqueue({ eventId: origin.eventId, sessionId: 'old-session',
          turnId: 'old-turn-' + n, texts: [text], expiresAt: origin.sentAt + 60_000 });
        if (status === 'pending') return null;
        const lease = f.ledger.claim(origin.accountId, origin.sentAt, 30_000, origin.generation, ['private:' + origin.chatId]);
        assert.equal(lease.command_id, commandId);
        f.ledger.executing(commandId, lease.lease_id, origin.sentAt);
        const messageId = f.makeMsg(n + 100, '').eventId;
        f.ledger.result({ commandId, leaseId: lease.lease_id, status, ...(status === 'confirmed' ? { evidence: {
          kind: 'observed-self-message', accountId: origin.accountId, generation: origin.generation,
          chatType: origin.chatType, chatId: origin.chatId, observedAt: origin.sentAt, messageId, text,
        } } : {}) }, origin.sentAt);
        return messageId;
      };
      if (mode === 'question') {
        delivered(1, ask);
      } else {
        const later = mode === 'goodnight' ? null : mode === 'other-chat' ? { over: { chatId: 'other', senderId: 'other' } }
          : { status: mode === 'revoked' ? 'confirmed' : mode };
        if (!later) delivered(1, '那你早点休息呀');
        else {
          delivered(1, '那你早点休息呀');
          const id = delivered(2, ask, later);
          if (mode === 'revoked') f.boundary.policy.sourceIsRevoked = source => source === id;
        }
      }
      f.advance(1000);
      f.receive(f.makeMsg(3, '嗯'));
      let checked = false;
      f.setHandler(turn => {
        checked = true;
        const close = f.dispatcher.privateAction(turn.sessionId, 'close', {}, { id: 'close', name: 'yuyu_private_close' });
        if (mode === 'question') {
          assert.doesNotMatch(turn.text, /【话题节奏】/u);
          assert.match(turn.text, /还在继续或等待回答/u);
          assert.deepEqual([close.ok, close.refused, close.closed, close.reason], [false, true, false, 'assistant-answer']);
          f.dispatcher.privateAction(turn.sessionId, 'send', { text: '好呀，我陪你。' }, { id: 'send', name: 'yuyu_private_send' });
        } else {
          assert.match(turn.text, /【话题节奏】.*简短应答/u);
          assert.equal(close.closed, true);
        }
        turn.final = { status: 'ready', turnId: turn.turnId, text: '' };
      });
      await f.tick();
      assert.equal(checked, true);
    });
  }
});

test('私聊 wait 收到继续聊的邀请后替换原来的道别提示并拒绝收尾', async t => {
  const f = makePrivateFixture(t);
  f.receive(f.makeMsg(1, '晚安，我先睡了'));
  f.setHandler(async turn => {
    assert.match(turn.text, /【话题节奏】.*明显在道别/u);
    const waiting = f.dispatcher.privateAction(turn.sessionId, 'wait', { seconds: 1 }, { id: 'wait', name: 'yuyu_private_wait' });
    f.advance(100);
    f.receive(f.makeMsg(2, '再陪我聊会儿'));
    const waited = await waiting;
    assert.equal(waited.count, 1);
    assert.equal(waited.closureHint, '');
    assert.equal(waited.closeBlocked, true);
    const denied = f.dispatcher.privateAction(turn.sessionId, 'close', {}, { id: 'close', name: 'yuyu_private_close' });
    assert.deepEqual([denied.refused, denied.closed, denied.reason], [true, false, 'invitation']);
    f.dispatcher.privateAction(turn.sessionId, 'send', { text: '嗯，我在呀。' }, { id: 'send', name: 'yuyu_private_send' });
    turn.final = { status: 'ready', turnId: turn.turnId, text: '' };
  });
  await f.tick();
  await f.tick();
  assert.equal(f.ledger.db.prepare('SELECT text FROM outbox').get().text, '嗯，我在呀。');
});

test('私聊工具化发送：原生多气泡数组、yuyu_private_wait 合入追发、未绑试聊返回空描述', async t => {
  const f = makePrivateFixture(t);
  assert.equal(f.dispatcher.privatePrompt('unbound-trial-session'), '');
  assert.throws(() => f.dispatcher.privateAction('unbound-trial-session', 'send', { text: '嗨' }, { id: 'c1', name: 'yuyu_private_send' }), /试聊窗口/);

  const m1 = f.makeMsg(1, '等一下');
  f.receive(m1);

  f.setHandler(async turn => {
    assert.match(f.dispatcher.privatePrompt(turn.sessionId), /yuyu_private_send/u);
    assert.match(turn.text, /【本轮操作】/u);
    // Simulate m2 arriving during wait!
    f.advance(200);
    const m2 = f.makeMsg(2, '明天猫咖几点去');
    f.receive(m2);
    const waited = await f.dispatcher.privateAction(turn.sessionId, 'wait', { seconds: 1, purpose: 'messages' }, { id: 'c-wait', name: 'yuyu_private_wait' });
    assert.equal(waited.count, 1);
    assert.equal(waited.items[0].text, '明天猫咖几点去');

    // Attempt premature close -> MUST refuse because waited m2 asked an open question!
    const denied = f.dispatcher.privateAction(turn.sessionId, 'close', { reason: 'done', summary: 'test' }, { id: 'c-close', name: 'yuyu_private_close' });
    assert.equal(denied.refused, true);
    assert.equal(denied.reason, 'open-question');

    // Send 2 native bubbles!
    const sent = f.dispatcher.privateAction(turn.sessionId, 'send', {
      messages: ['两点半老地方见呀', '顺便带点猫条？'],
    }, { id: 'c-send', name: 'yuyu_private_send' });
    assert.equal(sent.queued, 2);
    turn.final = { status: 'ready', turnId: turn.turnId, text: '' };
  });

  await f.tick();
  await f.tick();

  const outboxRows = f.ledger.db.prepare('SELECT bubble,text FROM outbox ORDER BY bubble').all();
  assert.deepEqual(outboxRows.map(r => r.text), ['两点半老地方见呀', '顺便带点猫条？']);
  const skipped = f.ledger.db.prepare('SELECT state FROM inbox WHERE event_id=?').get(f.makeMsg(2, '').eventId).state;
  assert.equal(skipped, 'skipped');
  assert.equal(f.telemetry.summary().outcomes.bubbles, 2);
});

test('私聊自然收尾、重开衔接只注入一次、以及未调工具重试后的纯文本兜底放行', async t => {
  const f = makePrivateFixture(t);

  // 1. User says "嗯先睡了" -> AI closes naturally via yuyu_private_close
  const m1 = f.makeMsg(10, '嗯，我先睡了，晚安');
  f.receive(m1);
  f.setHandler(async turn => {
    const res = f.dispatcher.privateAction(turn.sessionId, 'close', {
      reason: 'goodnight',
      summary: '道了晚安各自休息',
      nextOpening: '早安时随便打个招呼',
    }, { id: 'c-close', name: 'yuyu_private_close' });
    assert.equal(res.closed, true);
    turn.final = { status: 'ready', turnId: turn.turnId, text: '' };
  });
  await f.tick();
  await f.tick();

  assert.equal(f.ledger.db.prepare('SELECT count(*) n FROM outbox').get().n, 0);
  assert.equal(f.ledger.db.prepare('SELECT state FROM inbox WHERE event_id=?').get(m1.eventId).state, 'skipped');
  assert.equal(f.telemetry.summary().outcomes.closed, 1);

  // 2. Next morning user sends a new message -> closure reopens, 【上一段收尾】 injected ONCE;
  //    Suppose model writes plain text on attempt 1 (triggers retry), and still writes plain text on attempt 2 -> graceful fallback!
  f.advance(60_000);
  const m2 = f.makeMsg(11, '早呀');
  f.receive(m2);
  let submitCount = 0;
  f.setHandler(async turn => {
    submitCount++;
    if (submitCount === 1) {
      assert.match(turn.text, /【上一段收尾】上次聊到「道了晚安各自休息」后收尾/u);
      turn.final = { status: 'ready', turnId: turn.turnId, hasPlainAnswer: true, safePlainText: '早呀，醒得挺早嘛', text: '早呀，醒得挺早嘛' };
    } else {
      assert.match(turn.text, /上一轮直接写了正文/u);
      turn.final = { status: 'ready', turnId: turn.turnId, hasPlainAnswer: true, safePlainText: '早呀，醒得挺早嘛', text: '早呀，醒得挺早嘛' };
    }
  });
  await f.tick(); // submit attempt 1
  await f.tick(); // attempt 1 ready without tool -> queues retry
  await f.tick(); // submit attempt 2
  await f.tick(); // attempt 2 ready without tool -> graceful plain-text fallback!

  const out2 = f.ledger.db.prepare('SELECT text FROM outbox WHERE event_id=?').all(m2.eventId);
  assert.equal(out2.length, 1);
  assert.equal(out2[0].text, '早呀，醒得挺早嘛');
  assert.equal(f.telemetry.summary().outcomes.fallbackPlainText, 1);

  // 3. Subsequent message must NOT repeat the already-reopened closure context!
  f.advance(5_000);
  const m3 = f.makeMsg(12, '今天天气真不错');
  f.receive(m3);
  f.setHandler(async turn => {
    assert.doesNotMatch(turn.text, /【上一段收尾】/u);
    f.dispatcher.privateAction(turn.sessionId, 'send', { messages: ['确实挺凉快的'] }, { id: 'c-s3', name: 'yuyu_private_send' });
    turn.final = { status: 'ready', turnId: turn.turnId, text: '' };
  });
  await f.tick();
  await f.tick();
  assert.equal(f.ledger.db.prepare('SELECT text FROM outbox WHERE event_id=?').get(m3.eventId).text, '确实挺凉快的');
});

test('Agent 工具注册：yuyu_private_close / yuyu_group_close / yuyu_group_skip / yuyu_group_dive 被拒时不调用 concludeTurn，接受时才结束回合', async () => {
  const { registerPrivateConversation } = await import('../src/agent/private-conversation.js');
  const { registerGroupConversation } = await import('../src/agent/group-conversation.js');
  const tools = [];
  let concluded = 0;
  let closeReply = { ok: false, refused: true, reason: 'open-question' };
  let skipDiveReply = { ok: false, refused: true, reason: 'proactive-wake-must-reply' };
  const fakeCtx = {
    systemPrompt: { section() {} },
    tools: { register: t => tools.push(t) },
    yuyu: {
      privatePrompt: () => 'bound',
      privateAction: (_id, kind) => (kind === 'close' ? closeReply : { ok: true }),
      groupAction: (_id, kind) => (kind === 'close' ? closeReply : ((kind === 'skip' || kind === 'dive') ? skipDiveReply : { ok: true })),
    },
  };
  const privNames = registerPrivateConversation(fakeCtx);
  const grpNames = registerGroupConversation(fakeCtx);
  assert.deepEqual(privNames, ['yuyu_private_send', 'yuyu_private_wait', 'yuyu_private_close']);
  assert.ok(grpNames.includes('yuyu_group_close'));

  const privClose = tools.find(t => t.name === 'yuyu_private_close');
  const grpClose = tools.find(t => t.name === 'yuyu_group_close');
  const grpSkip = tools.find(t => t.name === 'yuyu_group_skip');
  const grpDive = tools.find(t => t.name === 'yuyu_group_dive');
  const exec = { agent: { id: 's1' }, callId: 'c1', concludeTurn() { concluded++; } };

  await privClose.execute({ reason: 'done' }, exec);
  await grpClose.execute({ reason: 'done' }, exec);
  await grpSkip.execute({}, exec);
  await grpDive.execute({}, exec);
  assert.equal(concluded, 0, 'refused=true 时绝不能结束回合');

  closeReply = { ok: true, closed: true };
  skipDiveReply = { ok: true, accepted: true };
  await privClose.execute({ reason: 'done' }, exec);
  await grpClose.execute({ reason: 'done' }, exec);
  await grpSkip.execute({}, exec);
  await grpDive.execute({}, exec);
  assert.equal(concluded, 4, 'accepted 且未拒绝时应结束回合');
});

test('Fix 1: 私聊 contextRebuilt / clearSessionHistory / clearBindings 会清空收尾摘要，绝不重入模型', async t => {
  let rebuildNext = false;
  const f = makePrivateFixture(t, {
    hasRepair: true,
    memory: {
      input: ev => ev.text,
      hasPending: () => false,
      async prepare(_event, bindingKey, binding) {
        if (!rebuildNext) return { binding, deferred: false, contextRebuilt: false };
        rebuildNext = false;
        const fresh = await f.sessions.createInWorkspace('ws');
        f.ledger.db.prepare('UPDATE conversation_bindings SET session_id=? WHERE binding_key=?').run(fresh, bindingKey);
        return { binding: { ...binding, session_id: fresh }, deferred: false, contextRebuilt: true };
      },
    },
  });

  // 1. Close turn -> then simulate 忘记： triggering contextRebuilt=true
  const m1 = f.makeMsg(1, '晚安');
  f.receive(m1);
  f.setHandler(async turn => {
    const res = f.dispatcher.privateAction(turn.sessionId, 'close', { summary: '记住周日秘密计划', nextOpening: '周日提醒她' }, { id: 'c1', name: 'yuyu_private_close' });
    assert.equal(res.closed, true);
    turn.final = { status: 'ready', turnId: turn.turnId, text: '' };
  });
  await f.tick(); await f.tick();

  const bKey = f.ledger.db.prepare("SELECT binding_key FROM conversation_bindings WHERE chat_id='friend_1'").get().binding_key;
  const savedClosure = f.ledger.getClosure(bKey);
  assert.equal(savedClosure.event_id, m1.eventId);
  assert.equal(savedClosure.policy_revision, 'policy:1');
  assert.ok(savedClosure.session_id);

  rebuildNext = true;
  f.advance(5000);
  const m2 = f.makeMsg(2, '忘记：周日计划');
  f.receive(m2);
  let m2Prompt = '';
  f.setHandler(async turn => {
    m2Prompt = turn.text;
    f.dispatcher.privateAction(turn.sessionId, 'send', { text: '好，我忘掉啦' }, { id: 'c2', name: 'yuyu_private_send' });
    turn.final = { status: 'ready', turnId: turn.turnId, text: '' };
  });
  await f.tick(); await f.tick();
  assert.equal(f.ledger.getClosure(bKey), null);
  assert.doesNotMatch(m2Prompt, /【上一段收尾】|周日秘密计划|周日提醒她/u);

  // 2. Close turn again -> clearSessionHistory -> must clear conversation_closure
  f.advance(5000);
  const m3 = f.makeMsg(3, '那先睡了');
  f.receive(m3);
  f.setHandler(async turn => {
    f.dispatcher.privateAction(turn.sessionId, 'close', { summary: '第二次不该泄漏的收尾' }, { id: 'c3', name: 'yuyu_private_close' });
    turn.final = { status: 'ready', turnId: turn.turnId, text: '' };
  });
  await f.tick(); await f.tick();
  const binding = f.ledger.db.prepare('SELECT * FROM conversation_bindings WHERE binding_key=?').get(bKey);
  await f.dispatcher.clearSessionHistory({ binding, sessions: f.sessions, peer: { chatId: 'friend_1' }, event: m3 });
  assert.equal(f.ledger.getClosure(bKey), null);

  f.advance(5000);
  const m4 = f.makeMsg(4, '早');
  f.receive(m4);
  let m4Prompt = '';
  f.setHandler(async turn => {
    m4Prompt = turn.text;
    f.dispatcher.privateAction(turn.sessionId, 'send', { text: '早呀' }, { id: 'c4', name: 'yuyu_private_send' });
    turn.final = { status: 'ready', turnId: turn.turnId, text: '' };
  });
  await f.tick(); await f.tick();
  assert.doesNotMatch(m4Prompt, /【上一段收尾】|第二次不该泄漏的收尾/u);
});

test('Fix 2: 私聊 yuyu_private_wait 遇到 忘记/更正/记住 或非文本边界立即截断并保留为 received', async t => {
  const f = makePrivateFixture(t);

  // Case A: normal message followed by 忘记： and another normal message
  const m1 = f.makeMsg(1, '等一下');
  f.receive(m1);
  let waitRes = null;
  f.setHandler(async turn => {
    f.advance(100);
    const m2 = f.makeMsg(2, '猫咖几点');
    f.advance(100);
    const m3 = f.makeMsg(3, '忘记：我不喜欢猫');
    f.advance(100);
    const m4 = f.makeMsg(4, '顺便问一句');
    f.receive(m2, m3, m4);

    waitRes = await f.dispatcher.privateAction(turn.sessionId, 'wait', { seconds: 1, purpose: 'messages' }, { id: 'cw1', name: 'yuyu_private_wait' });
    f.dispatcher.privateAction(turn.sessionId, 'send', { text: '两点半哦' }, { id: 'cs1', name: 'yuyu_private_send' });
    turn.final = { status: 'ready', turnId: turn.turnId, text: '' };
  });
  await f.tick(); await f.tick();

  assert.equal(waitRes.count, 1);
  assert.deepEqual(waitRes.items.map(i => i.text), ['猫咖几点']);
  assert.equal(waitRes.hasPendingCommand, true);
  assert.equal(f.ledger.db.prepare('SELECT state FROM inbox WHERE event_id=?').get(f.makeMsg(2, '').eventId).state, 'skipped');
  assert.equal(f.ledger.db.prepare('SELECT state FROM inbox WHERE event_id=?').get(f.makeMsg(3, '').eventId).state, 'received');
  assert.equal(f.ledger.db.prepare('SELECT state FROM inbox WHERE event_id=?').get(f.makeMsg(4, '').eventId).state, 'received');

  // Drain m3 and m4 cleanly, then Case B: command alone arrives during wait -> immediate barrier return
  f.ledger.skip(f.makeMsg(3, '').eventId, 'drain');
  f.ledger.skip(f.makeMsg(4, '').eventId, 'drain');

  f.advance(5000);
  const m10 = f.makeMsg(10, '等等');
  f.receive(m10);
  let barrierOnly = null;
  f.setHandler(async turn => {
    f.advance(100);
    f.receive(f.makeMsg(11, '记住：我周末要去北京'));
    barrierOnly = await f.dispatcher.privateAction(turn.sessionId, 'wait', { seconds: 5, purpose: 'messages' }, { id: 'cw2', name: 'yuyu_private_wait' });
    f.dispatcher.privateAction(turn.sessionId, 'send', { text: '好，我在听' }, { id: 'cs2', name: 'yuyu_private_send' });
    turn.final = { status: 'ready', turnId: turn.turnId, text: '' };
  });
  await f.tick(); await f.tick();

  assert.deepEqual(barrierOnly, { waited: true, count: 0, items: [], hasPendingCommand: true });
  assert.equal(f.ledger.db.prepare('SELECT state FROM inbox WHERE event_id=?').get(f.makeMsg(11, '').eventId).state, 'received');
});

test('Fix 3: 私聊纯文本兜底走严格校验，截断/混杂/思考泄漏绝不进入 outbox', async t => {
  // Part 1: NativeSessions.final(..., { toolOnly: true }) exposes safePlainText & plainRejectedReason
  const sig = { throwIfAborted() {} };
  let inspectEvents = [];
  const sessions = new NativeSessions({
    agents: { get: () => undefined },
    sessions: { get: () => undefined, async flush() {} },
    sessionController: { async inspect() { return { events: inspectEvents, meta: { agentPreset: 'yuyu-v3' } }; } },
  });
  const makeTranscript = ({ finish = 'stop', text = '早呀', reasoning = '想打招呼', withToolCall = false } = {}) => [
    { seq: 0, type: 'turn/start', data: { turn: 1 } },
    { seq: 1, type: 'user/message', data: { source: { kind: 'user', rpcId: 'req-1' } } },
    {
      seq: 2, type: 'assistant/message',
      data: {
        turn: 1, step: 1,
        message: {
          content: [
            ...(reasoning ? [{ type: 'reasoning', text: reasoning }] : []),
            ...(text ? [{ type: 'text', text }] : []),
            ...(withToolCall ? [{ type: 'tool-call', id: 'tc1', name: 'memory_search', args: {} }] : []),
          ],
        },
        stream: [{ type: 'chunk', chunk: { type: 'finish', reason: { kind: finish } } }],
      },
    },
    { seq: 3, type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
  ];

  inspectEvents = makeTranscript({ finish: 'max-tokens', text: '我正要跟你说一半' });
  const trunc = await sessions.final('s1', 'req-1', sig, { toolOnly: true });
  assert.equal(trunc.status, 'ready');
  assert.equal(trunc.hasPlainAnswer, true);
  assert.equal(trunc.safePlainText, '');
  assert.equal(trunc.plainRejectedReason, 'assistant-not-final');

  inspectEvents = makeTranscript({ finish: 'tool-calls', text: '先查一下', withToolCall: true });
  const toolMixed = await sessions.final('s1', 'req-1', sig, { toolOnly: true });
  assert.equal(toolMixed.safePlainText, '');
  assert.ok(toolMixed.plainRejectedReason);

  inspectEvents = makeTranscript({ finish: 'stop', reasoning: '有人问我在干嘛，我冷静一句回复早呀就行', text: '有人问我在干嘛，我冷静一句回复早呀就行' });
  const leaked = await sessions.final('s1', 'req-1', sig, { toolOnly: true });
  assert.equal(leaked.safePlainText, '');
  assert.equal(leaked.plainRejectedReason, 'thinking-leak');

  inspectEvents = makeTranscript({ finish: 'stop', text: '早呀' });
  const clean = await sessions.final('s1', 'req-1', sig, { toolOnly: true });
  assert.equal(clean.safePlainText, '早呀');
  assert.equal(clean.plainRejectedReason, null);

  // Part 2: TextDispatcher attempt-2 fallback refuses unsafe plain text & marks inbox failed without enqueueing
  const f = makePrivateFixture(t);
  const m1 = f.makeMsg(1, '在吗');
  f.receive(m1);
  let count = 0;
  f.setHandler(async turn => {
    count++;
    turn.final = {
      status: 'ready',
      turnId: turn.turnId,
      hasPlainAnswer: true,
      text: count === 1 ? '半截输出…' : '被 max-tokens 截断的半句话…',
      safePlainText: '',
      plainRejectedReason: 'truncated',
    };
  });
  await f.tick(); await f.tick();
  await f.tick(); await f.tick();

  assert.equal(f.ledger.db.prepare('SELECT count(*) n FROM outbox').get().n, 0);
  assert.equal(f.ledger.db.prepare('SELECT state FROM inbox WHERE event_id=?').get(m1.eventId).state, 'failed');
  assert.equal(f.ledger.db.prepare('SELECT reason FROM event_work WHERE event_id=?').get(m1.eventId).reason, 'private-fallback-truncated');
});

test('Fix 4: 私聊同轮批处理连发「问句+嗯嗯」拒绝收尾，显式撤回提问后允许收尾', async t => {
  const f = makePrivateFixture(t, { batchReplies: true });

  // 1. [question, ack] batch merged -> refuses close!
  const q1 = f.makeMsg(1, '明天几点去？');
  const ack1 = f.makeMsg(2, '嗯嗯');
  f.receive(q1, ack1);
  f.advance(10_000);
  let closeRefused = null;
  f.setHandler(async turn => {
    assert.doesNotMatch(turn.text, /yuyu_private_close/u);
    closeRefused = f.dispatcher.privateAction(turn.sessionId, 'close', { reason: 'done', summary: 'nope' }, { id: 'cc1', name: 'yuyu_private_close' });
    f.dispatcher.privateAction(turn.sessionId, 'send', { text: '两点半吧' }, { id: 'cs1', name: 'yuyu_private_send' });
    turn.final = { status: 'ready', turnId: turn.turnId, text: '' };
  });
  await f.tick(); await f.tick();
  assert.equal(closeRefused.refused, true);
  assert.equal(closeRefused.reason, 'open-question');

  // 2. [question, retraction] batch merged -> retraction clears open question -> close accepted!
  f.advance(5000);
  const q2 = f.makeMsg(3, '明天几点去？');
  const retract2 = f.makeMsg(4, '算了');
  f.receive(q2, retract2);
  f.advance(10_000);
  let closeAccepted = null;
  f.setHandler(async turn => {
    closeAccepted = f.dispatcher.privateAction(turn.sessionId, 'close', { reason: 'retracted', summary: '对方取消了提问' }, { id: 'cc2', name: 'yuyu_private_close' });
    turn.final = { status: 'ready', turnId: turn.turnId, text: '' };
  });
  await f.tick(); await f.tick();
  assert.equal(closeAccepted.closed, true);
});

test('Fix 5: 关闭私聊自然收尾后硬拒绝 yuyu_private_close，并从动态提示词中隐去', async t => {
  const f = makePrivateFixture(t, { closure: { enabled: false } });
  const { registerPrivateConversation } = await import('../src/agent/private-conversation.js');
  let promptFn = null;
  registerPrivateConversation({
    tools: { register() {} },
    systemPrompt: { section(spec) { promptFn = spec.text; } },
    yuyu: { privatePrompt: id => f.dispatcher.privatePrompt(id), privateAction() { return { ok: true }; } },
  });

  const m1 = f.makeMsg(1, '晚安啦');
  f.receive(m1);
  let closeRes = null;
  f.setHandler(async turn => {
    assert.match(f.dispatcher.privatePrompt(turn.sessionId), /未开启自然收尾/u);
    assert.doesNotMatch(f.dispatcher.describe(turn.sessionId), /yuyu_private_close/u);
    assert.doesNotMatch(turn.text, /yuyu_private_close/u);
    assert.doesNotMatch(promptFn({ agent: { id: turn.sessionId } }), /yuyu_private_close/u);

    closeRes = f.dispatcher.privateAction(turn.sessionId, 'close', { reason: 'goodnight' }, { id: 'c-dis', name: 'yuyu_private_close' });
    f.dispatcher.privateAction(turn.sessionId, 'send', { text: '晚安' }, { id: 'c-s', name: 'yuyu_private_send' });
    turn.final = { status: 'ready', turnId: turn.turnId, text: '' };
  });
  await f.tick(); await f.tick();

  assert.deepEqual(closeRes, {
    ok: false,
    refused: true,
    reason: 'closure-disabled',
    hint: '自然收尾功能已关闭，请通过 yuyu_private_send 正常回复。',
  });
});

test('Fix 6: 私聊发送剥离 Qwen XML 工具标签碎片并拒绝纯标签或包装的 [SKIP]', async t => {
  const f = makePrivateFixture(t);
  const m1 = f.makeMsg(1, '今天打完这把就睡');
  f.receive(m1);
  f.setHandler(async turn => {
    assert.throws(
      () => f.dispatcher.privateAction(turn.sessionId, 'send', { text: '</text>\n</function>' }, { id: 'p-bad', name: 'yuyu_private_send' }),
      /正文包含内部说明/u,
    );
    assert.throws(
      () => f.dispatcher.privateAction(turn.sessionId, 'send', { text: '<text>[SKIP]</text>' }, { id: 'p-skip', name: 'yuyu_private_send' }),
      /正文包含内部说明/u,
    );
    const sent = f.dispatcher.privateAction(turn.sessionId, 'send', {
      messages: ['好的呀\n</text>\n</function>', '<text>晚点跟你说</text></tool_call>'],
    }, { id: 'p-msg', name: 'yuyu_private_send' });
    assert.equal(sent.queued, 2);
    turn.final = { status: 'ready', turnId: turn.turnId, text: '' };
  });
  await f.tick(); await f.tick();

  const out1 = f.ledger.db.prepare('SELECT bubble,text FROM outbox WHERE event_id=? ORDER BY bubble').all(m1.eventId);
  assert.deepEqual(out1.map(r => r.text), ['好的呀', '晚点跟你说']);

  f.advance(5000);
  const m2 = f.makeMsg(2, '那我先撤了');
  f.receive(m2);
  f.setHandler(async turn => {
    const sent = f.dispatcher.privateAction(turn.sessionId, 'send', {
      text: '行吧\n</text>\n</function>\n</tool_call>',
    }, { id: 'p-txt', name: 'yuyu_private_send' });
    assert.equal(sent.queued, 1);
    turn.final = { status: 'ready', turnId: turn.turnId, text: '' };
  });
  await f.tick(); await f.tick();

  const out2 = f.ledger.db.prepare('SELECT bubble,text FROM outbox WHERE event_id=? ORDER BY bubble').all(m2.eventId);
  assert.deepEqual(out2.map(r => r.text), ['行吧']);
});

test('Fix 7: 私聊提交含「你俩」等字眼的正常回复完整进入发件箱，不被群旁听词误杀', async t => {
  const f = makePrivateFixture(t);
  const m1 = f.makeMsg(20, '我们俩明天几点在哪汇合？');
  f.receive(m1);
  f.setHandler(async turn => {
    const sent = f.dispatcher.privateAction(turn.sessionId, 'send', {
      text: '你俩明天下午两点在车站集合吧。',
    }, { id: 'p-pair', name: 'yuyu_private_send' });
    assert.equal(sent.queued, 1);
    turn.final = { status: 'ready', turnId: turn.turnId, text: '' };
  });
  await f.tick(); await f.tick();

  const work = f.ledger.db.prepare('SELECT reason FROM event_work WHERE event_id=?').get(m1.eventId);
  assert.notEqual(work.reason, 'empty-private-bubbles');
  const out = f.ledger.db.prepare('SELECT bubble,text FROM outbox WHERE event_id=? ORDER BY bubble').all(m1.eventId);
  assert.deepEqual(out.map(r => r.text), ['你俩明天下午两点在车站集合吧。']);
});

test('私聊合批改口后按剩余问题决定能否收尾', async t => {
  for (const [first, last, blocked] of [['推荐个游戏', '不用推荐了，晚安', false],
    ['帮我看看北京天气', '改上海，明天的', true], ['帮我找一下', '算了我找到了，帮我看看值不值', true]]) {
    const f = makePrivateFixture(t, { batchReplies: true });
    f.receive(f.makeMsg(1, first), f.makeMsg(2, last));
    await f.tick(1_004_000);
    const [turn] = f.turns.values();
    const result = f.dispatcher.privateAction(turn.sessionId, 'close', { summary: '休息' }, { id: 'close', name: 'yuyu_private_close' });
    assert.equal(Boolean(result.refused), blocked, last);
  }
});

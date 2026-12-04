import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';

const STUB_URL = 'yuyu-test://cortico/context';
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'cortico/protocol/open-responses/context.ts') {
      return { url: STUB_URL, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === STUB_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function message(role, text, context = {}) {
            return {
              version: 2,
              item: {
                type: 'message',
                id: 'msg_' + Math.random().toString(36).slice(2),
                status: 'completed',
                role,
                content: role === 'assistant'
                  ? [{ type: 'output_text', text, annotations: [] }]
                  : [{ type: 'input_text', text }],
              },
              context,
            };
          }
          export function inputItem(entry) {
            return structuredClone(entry.item);
          }
        `,
      };
    }
    return nextLoad(url, context);
  },
});

const { SharedYuyu } = await import('../contracts/core-v1/coopanion/native-persona.ts');

function userRecord(text) {
  return {
    version: 2,
    item: { type: 'message', id: randomUUID(), status: 'completed', role: 'user', content: [{ type: 'input_text', text }] },
    context: {},
  };
}
function assistantRecord(text) {
  return {
    version: 2,
    item: { type: 'message', id: randomUUID(), status: 'completed', role: 'assistant', content: [{ type: 'output_text', text, annotations: [] }] },
    context: {},
  };
}
function systemRecord(text) {
  return {
    version: 2,
    item: { type: 'message', id: randomUUID(), status: 'completed', role: 'system', content: [{ type: 'input_text', text }] },
    context: {},
  };
}

async function setupHarness(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'yuyu-native-persona-'));
  const dataDir = path.join(dir, 'data');
  mkdirSync(dataDir, { recursive: true });
  const token = randomBytes(32).toString('hex');
  const tokenFile = path.join(dir, 'token');
  const discoveryFile = path.join(dir, 'discovery.json');
  writeFileSync(tokenFile, token + '\n');

  let state = {
    personaRevision: 'p1',
    policyRevision: 'policy-1:1',
    hasMemory: true,
    memoryText: '【当前有效事实】\n- 喜欢热抹茶',
  };
  let seq = 0;
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', chunk => { raw += chunk; });
    req.on('end', () => {
      res.setHeader('content-type', 'application/json');
      if (req.url === '/v1/health') {
        res.end(JSON.stringify({ state: 'ready', personaRevision: state.personaRevision }));
        return;
      }
      if (req.url === '/v1/persona/snapshot') {
        res.end(JSON.stringify({ policyRevision: state.policyRevision, personaRevision: state.personaRevision }));
        return;
      }
      if (req.url === '/v1/native/memory/dialogue') {
        const body = raw ? JSON.parse(raw) : {};
        res.end(JSON.stringify({ through: body.items?.at(-1)?.cursor ?? 0 }));
        return;
      }
      if (req.url === '/v1/native/context') {
        res.end(JSON.stringify({
          contextId: 'ctx-' + (++seq),
          personaText: '人设正文',
          memoryText: state.hasMemory ? state.memoryText : '',
          hasMemory: state.hasMemory,
          personaRevision: state.personaRevision,
          policyRevision: state.policyRevision,
        }));
        return;
      }
      if (req.url === '/v1/native/context/check') {
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      res.statusCode = 404;
      res.end(JSON.stringify({ error: 'not-found' }));
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const endpoint = 'http://127.0.0.1:' + server.address().port;
  writeFileSync(discoveryFile, JSON.stringify({ protocolVersion: 1, endpoint }));

  writeFileSync(path.join(dataDir, 'session-main.jsonl'), JSON.stringify(userRecord('stale-preexisting')) + '\n');
  writeFileSync(path.join(dataDir, 'yuyu-shared-session.v1'), '1\n');

  const instances = [];
  t.after(async () => {
    for (const inst of instances) inst.stop();
    await new Promise(resolve => { server.closeAllConnections(); server.close(resolve); });
    rmSync(dir, { recursive: true, force: true });
  });

  function makeCore(respondImpl) {
    let resetCb = null;
    const core = {
      state: { data: { lastDeliveredCursor: 0, persona: {} }, save() {} },
      store: { latestCursor: () => 0, range: () => [] },
      loop: { restored: [], restoreSessionDeliveries(ids) { this.restored.push(...ids); } },
      session: {
        records: [],
        load() {
          this.records = readFileSync(path.join(dataDir, 'session-main.jsonl'), 'utf8')
            .split('\n').filter(Boolean).map(line => JSON.parse(line));
        },
        reset(records) { this.records = records; resetCb?.(records); },
        onReset(cb) { resetCb = cb; },
        triggerReset(records) { resetCb?.(records); },
      },
      llm: { respond: respondImpl },
    };
    return core;
  }

  function startInstance(core) {
    let handoffs = 0;
    const yuyu = new SharedYuyu({ discoveryFile, tokenFile, epoch: 'ep-1' });
    instances.push(yuyu);
    yuyu.attach({ requestContextHandoff() { handoffs++; return true; } });
    yuyu.intercept(core);
    yuyu.start(core, dataDir);
    return { yuyu, get handoffs() { return handoffs; } };
  }

  return { dir, dataDir, state, makeCore, startInstance };
}

test('Bug 3 (3.2.6): policyRevision 在模型失败/重启时绝不提前推进，直到会话确认重置才完成交接', async t => {
  const { dataDir, state, makeCore, startInstance } = await setupHarness(t);
  const requests = [];
  let shouldFail = false;
  const core = makeCore(async (req, opts) => {
    requests.push(opts.context);
    if (shouldFail) throw new Error('model timeout');
    return { output: [] };
  });
  const inst = startInstance(core);

  // Turn 1: hasMemory = true @ policy-1:1 -> 写入策略基线，无 pending handoff
  await inst.yuyu.deliver([{ source: 'desktop-pet', origin: 'external', type: 'desktop-pet.message', cursor: 1, ts: 1000, meta: { text: '记得抹茶吗' } }]);
  await core.llm.respond({}, { role: 'main', context: [systemRecord('base'), userRecord('记得抹茶吗')] });
  inst.yuyu.finishBatch();
  assert.equal(readFileSync(path.join(dataDir, 'yuyu-shared-policy.v1'), 'utf8').trim(), 'policy-1:1');
  assert.equal(existsSync(path.join(dataDir, 'yuyu-shared-handoff.pending')), false);

  // 政策变更为 policy-1:2，且本轮响应在 respond 阶段超时失败
  state.policyRevision = 'policy-1:2';
  state.hasMemory = false;
  shouldFail = true;
  await inst.yuyu.deliver([{ source: 'desktop-pet', origin: 'external', type: 'desktop-pet.message', cursor: 2, ts: 2000, meta: { text: '还聊啥' } }]);
  const dirtyContext = [systemRecord('base'), userRecord('记得抹茶吗'), assistantRecord('旧回答包含已撤回记忆'), userRecord('还聊啥')];
  await assert.rejects(
    core.llm.respond({}, { role: 'main', context: dirtyContext }),
    /model timeout/,
  );
  assert.equal(inst.handoffs >= 1, true);
  assert.equal(existsSync(path.join(dataDir, 'yuyu-shared-handoff.pending')), true, '未确认清理前必须保留待清理标记');
  assert.equal(readFileSync(path.join(dataDir, 'yuyu-shared-policy.v1'), 'utf8').trim(), 'policy-1:1', '严禁在旧会话重置前提前写新 policyRevision');
  assert.equal(requests.at(-1).some(r => JSON.stringify(r).includes('旧回答包含已撤回记忆')), false);

  // 尚未触发 onReset 时的重试轮次，仍必须按需要清理处理（剥离旧历史 + 继续请求交接）
  shouldFail = false;
  writeFileSync(path.join(dataDir, 'session-main.jsonl'), JSON.stringify(userRecord('stale')) + '\n');
  await core.llm.respond({}, { role: 'main', context: dirtyContext });
  assert.equal(requests.at(-1).some(r => JSON.stringify(r).includes('旧回答包含已撤回记忆')), false);
  assert.equal(existsSync(path.join(dataDir, 'yuyu-shared-handoff.pending')), true);
  assert.equal(readFileSync(path.join(dataDir, 'yuyu-shared-policy.v1'), 'utf8').trim(), 'policy-1:1');

  // 模拟进程崩溃重启（未经历 onReset）：启动时必须检测 yuyu-shared-handoff.pending 并清理旧会话与标记
  inst.yuyu.stop();
  const core2 = makeCore(async (_req, opts) => { requests.push(opts.context); return { output: [] }; });
  startInstance(core2);
  assert.equal(readFileSync(path.join(dataDir, 'session-main.jsonl'), 'utf8'), '', '重启检测到 pending handoff 必须清空旧会话文件');
  assert.equal(existsSync(path.join(dataDir, 'yuyu-shared-handoff.pending')), false);
  assert.equal(existsSync(path.join(dataDir, 'yuyu-shared-policy.v1')), false);

  // 正常路径：policyChanged 成功后等待 onReset 才清除待交接状态
  state.policyRevision = 'policy-1:3';
  state.hasMemory = true;
  await core2.llm.respond({}, { role: 'main', context: [systemRecord('base'), userRecord('新的问题')] });
  assert.equal(readFileSync(path.join(dataDir, 'yuyu-shared-policy.v1'), 'utf8').trim(), 'policy-1:3');

  state.policyRevision = 'policy-1:4';
  state.hasMemory = true;
  await core2.llm.respond({}, { role: 'main', context: [systemRecord('base'), userRecord('新的问题'), assistantRecord('旧回复2'), userRecord('再问')] });
  assert.equal(existsSync(path.join(dataDir, 'yuyu-shared-handoff.pending')), true);
  assert.equal(readFileSync(path.join(dataDir, 'yuyu-shared-policy.v1'), 'utf8').trim(), 'policy-1:3');

  core2.session.triggerReset([systemRecord('base')]);
  assert.equal(existsSync(path.join(dataDir, 'yuyu-shared-handoff.pending')), false);
  assert.equal(existsSync(path.join(dataDir, 'yuyu-shared-policy.v1')), false);
});

test('3.2.7 Finding 3: 桌宠带待清理标记重启只清旧会话文件，不跳过尚未投递到模型的新消息', async t => {
  const { dataDir, makeCore, startInstance } = await setupHarness(t);

  // 已完成首次接入（yuyu-shared-session.v1 存在），且存在 pending handoff 标记与旧会话内容
  writeFileSync(path.join(dataDir, 'session-main.jsonl'), JSON.stringify(userRecord('legacy-stale-turn')) + '\n');
  writeFileSync(path.join(dataDir, 'yuyu-shared-handoff.pending'), '1\n');
  writeFileSync(path.join(dataDir, 'yuyu-shared-policy.v1'), 'policy-1:1\n');

  let saves = 0;
  const events = [
    { cursor: 7, origin: 'external', text: '已处理过的第7条' },
    { cursor: 8, origin: 'external', text: '未投递的第8条新消息' },
    { cursor: 9, origin: 'external', text: '未投递的第9条新消息' },
  ];
  const core = makeCore(async (_req, opts) => ({ output: [], ctxLen: opts.context.length }));
  core.state.data.lastDeliveredCursor = 7;
  core.state.save = () => { saves++; };
  core.store.latestCursor = () => 9;
  core.store.range = ({ fromCursor = 1 }) => events.filter(e => e.cursor >= fromCursor);

  startInstance(core);

  // 旧会话正文与待清理标记已清除，但 lastDeliveredCursor 必须留在 7（不跳过第 8、9 条）
  assert.equal(readFileSync(path.join(dataDir, 'session-main.jsonl'), 'utf8'), '');
  assert.equal(existsSync(path.join(dataDir, 'yuyu-shared-handoff.pending')), false);
  assert.equal(existsSync(path.join(dataDir, 'yuyu-shared-policy.v1')), false);
  assert.equal(core.state.data.lastDeliveredCursor, 7);
  assert.equal(saves, 0);
  const requeued = core.store.range({ fromCursor: core.state.data.lastDeliveredCursor + 1 });
  assert.deepEqual(requeued.map(e => e.cursor), [8, 9]);

  // 首次安装迁移（无 yuyu-shared-session.v1）仍跳过接入前积压
  const dirFirst = mkdtempSync(path.join(tmpdir(), 'yuyu-native-first-'));
  t.after(() => rmSync(dirFirst, { recursive: true, force: true }));
  writeFileSync(path.join(dirFirst, 'session-main.jsonl'), '{"pre":"yuyu"}\n');
  let firstSaves = 0;
  const firstCore = makeCore(async () => ({ output: [] }));
  firstCore.state.data.lastDeliveredCursor = 0;
  firstCore.state.save = () => { firstSaves++; };
  firstCore.store.latestCursor = () => 9;
  const firstInstance = new SharedYuyu({
    discoveryFile: path.join(dataDir, '..', 'discovery.json'),
    tokenFile: path.join(dataDir, '..', 'token'),
    epoch: 'ep-1',
  });
  firstInstance.start(firstCore, dirFirst);
  firstInstance.stop();
  assert.equal(readFileSync(path.join(dirFirst, 'session-main.jsonl'), 'utf8'), '');
  assert.equal(firstCore.state.data.lastDeliveredCursor, 9);
  assert.equal(firstSaves, 1);
  assert.equal(existsSync(path.join(dirFirst, 'yuyu-shared-session.v1')), true);
});

test('桌宠清理保留越过连续水位的已投递编号，重启仍能去重', async t => {
  const {dataDir, makeCore, startInstance} = await setupHarness(t);
  const sessionFile = path.join(dataDir, 'session-main.jsonl');
  const old = userRecord('synthetic old content');
  old.context.frame = {events: [6,9,9].map(cursor => ({cursor}))};
  writeFileSync(sessionFile, JSON.stringify(old) + '\n');
  writeFileSync(path.join(dataDir, 'yuyu-shared-handoff.pending'), '1\n');
  let persisted = {lastDeliveredCursor:7, persona:{}};
  const boot = () => {
    const core = makeCore(async () => ({}));
    core.state.data = structuredClone(persisted);
    core.state.save = () => { persisted = structuredClone(core.state.data); };
    core.store.latestCursor = () => 10;
    const {yuyu} = startInstance(core);
    return {yuyu, session:core.session, restored:core.loop.restored};
  };
  const first = boot();
  assert.deepEqual(first.restored, [9]);
  assert.equal(persisted.lastDeliveredCursor, 7);
  assert.deepEqual(Object.values(persisted.persona), [[9]]);
  assert.equal(readFileSync(sessionFile, 'utf8'), '');
  first.yuyu.stop();
  const second = boot();
  assert.deepEqual(second.restored, [9]);
  const next = userRecord('synthetic handoff');
  next.context.frame = {events:[{cursor:10}]};
  second.session.records.push(next);
  second.session.reset([]);
  second.yuyu.stop();
  assert.deepEqual(boot().restored, [9,10]);
  persisted.lastDeliveredCursor = 10;
  assert.deepEqual(boot().restored, []);
  assert.deepEqual(persisted.persona, {});
});

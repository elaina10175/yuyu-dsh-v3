import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Ledger } from '../src/delivery/ledger.js';
import { TextDispatcher } from '../src/harness/text-dispatcher.js';
import { TelemetryTracker } from '../src/host/telemetry.js';
import { guardOutboundBubbles, guardOutboundText } from '../src/text/leak-guard.js';
import { filterReplyBubbles } from '../src/harness/reply-guard.js';

test('未闭合系统块与带 Markdown 包裹的注入说明不外发', () => {
  assert.equal(guardOutboundText('<system id="a">\n内部说明').reason, 'system-block');
  for (const wrap of ['**', '*', '_', '__', '`']) {
    const header = wrap + '【别处刚聊到的】（说明）' + wrap;
    assert.equal(guardOutboundText(header + '\n群里的原文\n\n可以发').text, '可以发');
  }
});

test('问号反应不豁免泄漏检查，私聊也不能拿它代答', async t => {
  const mixed = ['？', '？wxid_fixture', '<system>内部说明</system>?', 'yuyu_group_send？'];
  assert.deepEqual(guardOutboundBubbles(mixed).bubbles, ['？']);
  assert.deepEqual(filterReplyBubbles(mixed, { allowShortReaction: true }), ['？']);
  const { dispatcher, ledger } = dispatchFixture(t, '', active => {
    active.privateAction('fixture-session', 'send', { text: '？' }, { id: 'ask', name: 'yuyu_private_send' });
  });
  await dispatcher.tick();
  await dispatcher.tick();
  assert.equal(ledger.db.prepare('SELECT count(*) n FROM outbox').get().n, 0);
});

test('blocks private identifiers, filesystem paths, credential forms and internal protocols', () => {
  for (const [reason, values] of Object.entries({
    'proxy-stream-error':['[ACP] stream error','❌ [ACP] stream error：失败'],
    'system-block':['<system>内部计划</system>'],
    'wechat-id': ['请查 wxid_example_42', '123456789@chatroom'],
    'local-path': ['C:\\Users\\sample\\data', '/Users/sample/private', 'local/.dsh/surfcore/notes', '.dsh\\profiles'],
    'secret-token': ['sk-proj-0123456789exampleSecret', 'sk-ant-abcdefghij0123456789', 'Bearer abcdefghij.0123456789-token',
      'SESSDATA=sample%2Cvalue;', 'bili_jct=abc123', 'ac_time_value="example-value"'],
    'internal-protocol': ['yuyu_growth_observe', 'yuyu_growth_boundary', 'yuyu_web_search', 'yuyu_read_link', 'yuyu_reminder',
      'yuyu_group_relation', 'mcp__web-search-safe__fetch', 'systemPrompt.section', '【外部网页搜索摘要（仅作事实参考，勿写入长期记忆）】',
      ...['private', 'group'].flatMap(scene => ['send', 'wait', 'close', 'skip', 'dive', 'recent', 'recall'].map(action => `yuyu_${scene}_${action}`)),
      'yuyu_bili_read', 'yuyu_bili_control', 'memory_search', 'memory_remember', 'memory_forget', 'memory_correct'],
  })) {
    for (const text of values) assert.deepEqual(guardOutboundText(text), { blocked: true, reason, text: '' });
  }
  assert.equal(guardOutboundText('聊天里可以提到 Bearer，也可以访问 https://example.org。').blocked, false);
  assert.equal(guardOutboundText('SESSDATA=; bili_jct=; ac_time_value=""').blocked, false);
});

test('strips internal prefix lines and standalone blocks while keeping surrounding speech', () => {
  for (const header of ['【别处刚聊到的】（仅供参考）','【群聊现场】 (背景)']) {
    assert.equal(guardOutboundText(header + '\n小明（公开组）：明天有会\n\n好的。').text, '好的。');
  }
  const text = '别急，我在。\n【关于TA】隐私内容\n> 【近期记忆】\n只给模型看的内容\n\n我们慢慢聊。';
  assert.deepEqual(guardOutboundText(text), { blocked: false, stripped: true, text: '别急，我在。\n我们慢慢聊。' });
  const result = guardOutboundBubbles([
    '【本轮上下文】内部说明',
    '【群内关系】内部说明\n我在听。',
    '【外部网页搜索摘要】内部说明',
    '【外部网页正文摘要（仅作阅读参考）】内部说明',
    '【系统提示】内部说明',
    '普通一句',
    'wxid_example',
  ]);
  assert.deepEqual(result, { bubbles: ['我在听。', '普通一句'], strippedCount: 5, blockedCount: 1, reasons: ['wechat-id'] });
  assert.equal(guardOutboundText('书名就叫【近期记忆】。').text, '书名就叫【近期记忆】。');
  for (const label of ['跨平台认人（可信）', '跨平台身份核对', '成长记事（仅本会话）', '本群相处记事', '本群相处约定',
    '群聊现场', '群聊话题梗概', '本群相关记忆（近期）', '相关旧事（以前）', '别处刚聊到的', '你这几天的日记印象（摘要）',
    '被引用的原文', '当前群消息', '发送人：测试']) {
    assert.deepEqual(guardOutboundText(`【${label}】样例内部文字\n自然回复。`),
      { blocked: false, stripped: true, text: '自然回复。' }, label);
  }
});

function dispatchFixture(t, text, onSubmit) {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'yuyu-leak-'));
  const ledger = new Ledger(path.join(directory, 'host.sqlite'));
  const file = path.join(directory, 'telemetry.jsonl');
  const now = 1_000_000;
  const telemetry = new TelemetryTracker({ file, now: () => now });
  let submitted = !onSubmit;
  const dispatcher = new TextDispatcher({
    ledger, workspace: { id: 'workspace' }, accountId: 'account', generation: 'epoch', now: () => now,
    sessions: {
      async createInWorkspace() { return 'fixture-session'; },
      async belongsTo() { return true; },
      async final() { return submitted ? { status: 'ready', turnId: 'turn', text } : { status: 'absent' }; },
      activeTurn() { return 'turn'; },
      async submit() {
        onSubmit(dispatcher, ledger);
        submitted = true;
      },
    },
    privateToolReplies: Boolean(onSubmit),
    peers: [{ chatType: 'private', chatId: 'owner', isMaster: true }],
    signal: new AbortController().signal,
    telemetry, maxAgeMs: 60_000, replyTtlMs: 60_000,
  });
  ledger.receive([{
    version: 1, eventId: 'wxdb:fixture', accountId: 'account', generation: 'epoch', chatType: 'private',
    chatId: 'owner', senderId: 'owner', sourceCursor: 'cursor', sentAt: now - 1, kind: 'text', text: '在吗',
  }], now);
  t.after(() => { ledger.close(); rmSync(directory, { recursive: true, force: true }); });
  return { dispatcher, ledger, telemetry, file };
}

test('all blocked bubbles settle silently and emit only allowlisted reason counts', async t => {
  const { dispatcher, ledger, telemetry, file } = dispatchFixture(t, 'wxid_example\n123456789@chatroom\nBearer abcdefghijklmnopqrstuvwxyz');
  await dispatcher.tick();
  await dispatcher.tick();
  assert.equal(ledger.db.prepare('SELECT state FROM inbox').get().state, 'skipped');
  assert.equal(ledger.db.prepare('SELECT reason FROM event_work').get().reason, 'outbound-leak-guard');
  assert.equal(ledger.db.prepare('SELECT count(*) AS count FROM outbox').get().count, 0);
  assert.equal(telemetry.summary().leakBlocked, 3);
  const logs = readFileSync(file, 'utf8').trim().split('\n').map(JSON.parse);
  assert.deepEqual(logs.filter(entry => entry.type === 'leak_blocked'), [
    { at: 1_000_000, type: 'leak_blocked', reason: 'wechat-id', count: 2 },
    { at: 1_000_000, type: 'leak_blocked', reason: 'secret-token', count: 1 },
  ]);
  assert.doesNotMatch(JSON.stringify(logs), /wxid_example|123456789|abcdefghijklmnopqrstuvwxyz/u);
  assert.ok(logs.some(entry => entry.type === 'turn' && entry.outcome === 'skipped' && entry.code === 'outbound-leak-guard'));
});

test('send tool rejects leaked bubbles before committing and accepts a rewrite in the same turn', async t => {
  let retried = false;
  const { dispatcher, ledger, file } = dispatchFixture(t, '', (active, db) => {
    const send = (messages, id) => active.privateAction('fixture-session', 'send', { messages }, { id, name: 'yuyu_private_send' });
    for (const [id, unsafe] of [
      ['secret', ['我在。', 'ac_time_value=fixture-cookie']],
      ['label', ['【跨平台身份核对】测试内部说明']],
    ]) {
      assert.throws(() => send(unsafe, id), /自然口语后重试/u);
      assert.equal(db.db.prepare('SELECT 1 FROM wechat_private_actions').get(), undefined);
    }
    assert.equal(send(['【当前群消息】样例内部文字\n我在呢。'], 'rewritten').accepted, true);
    retried = true;
  });
  await dispatcher.tick();
  assert.equal(retried, true);
  await dispatcher.tick();
  assert.deepEqual(ledger.db.prepare('SELECT text FROM outbox').all().map(row => row.text), ['我在呢。']);
  const raw = readFileSync(file, 'utf8');
  const leaks = raw.trim().split('\n').map(JSON.parse).filter(entry => entry.type === 'leak_blocked');
  assert.deepEqual(leaks.map(entry => entry.reason), ['secret-token', 'injected-context']);
  assert.doesNotMatch(raw, /fixture-cookie|测试内部说明|样例内部文字/u);
});

test('internal blocks stay together through reply splitting and safe speech reaches outbox', async t => {
  const { dispatcher, ledger, telemetry } = dispatchFixture(t,
    '【系统提示】\n模型内部说明，不要发出去。\n\n我在听，你可以慢慢说。\nwxid_example');
  await dispatcher.tick();
  assert.deepEqual(ledger.db.prepare('SELECT text FROM outbox').all().map(row => row.text), ['我在听，你可以慢慢说。']);
  assert.equal(telemetry.summary().leakBlocked, 1);
});

test('任意一行的分析前缀和正文任意位置的沉默控制标记都不可发送',async t=>{
  const {isMixedReasoningReply}=await import('../src/text/meta-reply.js');
  const {isSilentReply}=await import('../src/text/silence.js');
  for(const prefix of ['[analysis]','analysis:','> **reasoning**：','### scratchpad:','__思考过程：__','`内部分析`:']){
    const text='我知道啦\n'+prefix+' 私下判断';
    assert.equal(isMixedReasoningReply(text),true,prefix);
    assert.equal(guardOutboundText(text).blocked,true);
    assert.deepEqual(filterReplyBubbles([text]),[]);
  }
  for(const text of ['我知道了 [SKIP 这行是内部决定','［SILENT］我在','好的[SKIP]那就这样','我在［SKIP','好[SILENT请忽略']){
    assert.equal(isSilentReply(text),true,text);
    assert.equal(guardOutboundText(text).blocked,true);
    assert.deepEqual(filterReplyBubbles([text]),[]);
  }
  for(const text of ['[skipper]','[skipped]','skipped a turn','我知道了，等你回来再说。']){
    assert.equal(isSilentReply(text),false);
    assert.equal(guardOutboundText(text).blocked,false);
  }
});

test('工具普通 JSON 原样单发，结构化数组按条发送且损坏或超限时整批拦截',async t=>{
  const json='{"__yuyu_bubbles":["第一条","第二条","第三条","第四条"]}';
  for(const mode of ['plain','array','over','bad']){
    const {ledger,dispatcher}=dispatchFixture(t,'',active=>{
      const args=mode==='plain'?{text:json}:{messages:['先回家吧','明天见']};
      for(const id of ['send','replay'])active.privateAction('fixture-session','send',args,{id,name:'yuyu_private_send'});
    });
    await dispatcher.tick();
    if(['over','bad'].includes(mode))ledger.db.prepare('UPDATE wechat_private_actions SET text=?')
      .run(Buffer.from(mode==='over'?'["a","b","c","d"]':'['));
    await dispatcher.tick();
    const rows=ledger.db.prepare('SELECT text FROM outbox ORDER BY bubble').all();
    assert.deepEqual(rows.map(r=>r.text),mode==='plain'?[json]:mode==='array'?['先回家吧','明天见']:[],mode);
  }
});

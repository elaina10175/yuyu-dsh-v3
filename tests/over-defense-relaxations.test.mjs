import test from 'node:test';
import assert from 'node:assert/strict';
import { isSecretText } from '../src/core/policy.js';
import { redact as redactWork } from '../src/memory/work-store.js';
import { isMetaLine } from '../src/text/meta-reply.js';
import { isSilentReply } from '../src/text/silence.js';
import { guardOutboundText } from '../src/text/leak-guard.js';
import { redactDiagnostic } from '../src/text/redact.js';
import { selectFinalReply } from '../src/harness/final-reply.js';
import { budgetSegments, textSegment } from '../src/harness/context-builder.js';
import { ownerContactIntent, contactBlock, contactIntervals } from '../src/harness/owner-contact-policy.js';
import { isExpectedToolError } from '../src/harness/turn-guard.js';

const lastChunk = (stream, type) => stream.filter(c => c.type === type).at(-1);

test('反误杀：isSecretText 放行日常/技术词，继续拦截真实凭据与保密短语', () => {
  for (const ok of [
    'task-1 已经修好了',
    'disk-space 不够用了',
    'ask-me 问题清单',
    'Basic 教程入门指南',
    '今天 GPT token 消耗了 5000',
    'token 是怎么算的',
    '收不到验证码好烦',
    'Steam 密码忘了怎么找回',
    'Secret Base 这首歌真好听',
    '不要翻聊天记录',
  ]) {
    assert.equal(isSecretText(ok), false, ok);
  }
  for (const secret of [
    'sk-proj-0123456789abcdef',
    'AIzaSyD1234567890abcdef',
    'Bearer eyJhbGciOiJIUzI1NiJ9.token',
    'Basic dXNlcjpwYXNzMTIz==',
    'SESSDATA=abc12345',
    'password is abc',
    '密码是松树',
    '密码是 123456',
    '别告诉别人，保密哦',
  ]) {
    assert.equal(isSecretText(secret), true, secret);
  }
});

test('反误杀：work-store.redact 保留技术标识符，继续脱敏真实凭据', () => {
  for (const ok of [
    'token-usage.js updated',
    'maxTokens: 4096',
    'isSecretText refactored',
    'lease_token: null',
    'Basic tests passed',
  ]) {
    assert.equal(redactWork(ok), ok, ok);
  }
  assert.doesNotMatch(redactWork('Authorization: Bearer secretToken12345'), /secretToken12345/);
  assert.doesNotMatch(redactWork('api_key=my_real_secret_key'), /my_real_secret_key/);
});

test('反误杀：meta-reply、silence、leak-guard 与 redactDiagnostic 不误杀正常口语与主人私聊路径', () => {
  for (const ok of [
    '他在聊什么呀？',
    '她在吐槽老板呢',
    '大家在讨论晚上吃什么',
    '群里刚才在聊游戏',
    '主人今天发了个好玩的视频',
    '我安慰一下就好啦，别多想',
    '干脆吐槽两句就好',
  ]) {
    assert.equal(isMetaLine(ok), false, ok);
  }
  // 私聊/桌宠放行傲娇口语，但继续拦截 [SKIP] 协议标记
  assert.equal(isSilentReply('哼，跟我没关系，我先不说话了。', { allowNarration: false }), false);
  assert.equal(isSilentReply('好的[SKIP]', { allowNarration: false }), true);
  // 主人私聊放行普通本机路径，继续拦截凭据路径；非主人/群聊继续拦截本地路径
  assert.equal(guardOutboundText('脚本在 C:\\Users\\DemoUser\\Desktop\\yvyv\\test.js', {}, { allowLocalPath: true }).blocked, false);
  assert.equal(guardOutboundText('凭据在 C:\\Users\\DemoUser\\.dsh\\yuyu-v3\\credentials.json', {}, { allowLocalPath: true }).blocked, true);
  assert.equal(guardOutboundText('脚本在 C:\\Users\\DemoUser\\Desktop\\yvyv\\test.js').blocked, true);
  // redactDiagnostic 不再把中文后的 /英文 误抹成 <path>
  assert.equal(redactDiagnostic('主人/admin 请求 /v1/embeddings 失败'), '主人/admin 请求 /v1/embeddings 失败');
});

test('反误杀：final-reply 放行 3-8 字工具短答与思考区预演的自然回复，继续拦截退化残片与元分析泄漏', () => {
  const makeEvents = (text, reasoning, toolCalls = 2) => [
    { seq: 0, type: 'turn/start', data: { turn: 1 } },
    { seq: 1, type: 'user/message', data: { source: { kind: 'user', rpcId: 'r1' } } },
    ...Array.from({ length: toolCalls }, (_, i) => ({
      seq: 2 + i, type: 'assistant/message',
      data: { turn: 1, step: i + 1, message: { content: [{ type: 'tool-call' }] }, stream: [{ type: 'finish', reason: { kind: 'tool-calls' } }] },
    })),
    {
      seq: 10, type: 'assistant/message',
      data: { turn: 1, step: toolCalls + 1, message: { content: [{ type: 'reasoning', text: reasoning }, { type: 'text', text }] }, stream: [{ type: 'finish', reason: { kind: 'stop' } }] },
    },
    { seq: 11, type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
  ];
  assert.equal(selectFinalReply(makeEvents('记好了', '已写入提醒'), 'r1', lastChunk).status, 'ready');
  assert.equal(selectFinalReply(makeEvents('明天晴 22度', '查到明天晴 22度'), 'r1', lastChunk).status, 'ready');
  assert.equal(selectFinalReply(makeEvents('今天天气不错，记得多穿点外套', '可以这样回：\n今天天气不错，记得多穿点外套', 0), 'r1', lastChunk).status, 'ready');
  assert.equal(selectFinalReply(makeEvents('近', '群里没人@我，继续潜水看看'), 'r1', lastChunk).reason, 'degenerate-fragment');
  assert.equal(selectFinalReply(makeEvents('有人问我在干嘛，我冷静一句回复早呀就行', '有人问我在干嘛，我冷静一句回复早呀就行', 0), 'r1', lastChunk).reason, 'thinking-leak');
});

test('反误杀：budgetSegments 超预算截尾保留最新群聊现场，ownerContactPolicy 不因吐槽误建永久封禁', () => {
  const seg = textSegment([
    '【群聊现场】',
    '[10:00] 甲：第一句很早以前的消息内容很长很长',
    '[10:01] 乙：第二句也比较早的消息内容很长很长',
    '[10:02] 丙：最新的一句消息',
    '[10:03] 丁：刚说完的最新一句',
  ].join('\n'), 2);
  const out = budgetSegments([seg], { budgetChars: 60 });
  assert.match(out, /【群聊现场】/);
  assert.match(out, /最新的一句消息/);
  assert.match(out, /刚说完的最新一句/);
  assert.ok(out.length <= 60);

  const at = Date.parse('2026-12-25T10:00:00+08:00');
  // 日常吐槽不生成永久 topic-ban；带引号正常素材不被 suppress
  assert.equal(ownerContactIntent('我讨厌下雨', at).rule, null);
  assert.equal(ownerContactIntent('他说「今天午饭真好吃」', at).suppress, false);
  assert.equal(ownerContactIntent('我忙完了', at).rule?.boundaryType, 'quiet-lift');
  // 普通 owner-outreach 提到「视频」字样不因 topic-ban 触发 unverified-video
  const intervals = contactIntervals([{ boundary_type: 'topic-ban', target_kind: 'topic', target_key: '钢琴', starts_at: at - 1000, expires_at: null, source_order: null }]);
  assert.equal(contactBlock(intervals, { chatType: 'private', origin: 'proactive', proactiveKind: 'owner-outreach', text: '昨晚说的那个剪视频软件搞定了吗' }, at), null);
  // turn-guard 放行英文业务拒绝码
  assert.equal(isExpectedToolError('proactive-wake-must-reply'), true);
  assert.equal(isExpectedToolError('master-reply-required'), true);
});

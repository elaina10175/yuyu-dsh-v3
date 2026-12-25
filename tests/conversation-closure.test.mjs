import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_CLOSURE_CONFIG,
  assessConversationClosure,
  classifyMessage,
  formatClosureHint,
  formatReopenContext,
  hasOpenQuestion,
  hasUnansweredOpenQuestion,
  normalizeClosureConfig,
} from '../src/harness/conversation-closure.js';
import { Ledger } from '../src/delivery/ledger.js';

test('对话收尾配置规范化与边界校验', () => {
  assert.deepEqual(normalizeClosureConfig(), DEFAULT_CLOSURE_CONFIG);
  assert.equal(normalizeClosureConfig({ enabled: false, cooldownMs: 120000 }).enabled, false);
  assert.throws(() => normalizeClosureConfig({ unknown: true }), /closure 不接受/);
  assert.throws(() => normalizeClosureConfig({ cooldownMs: 1000 }), /超出/);
  assert.throws(() => normalizeClosureConfig({ enabled: 'yes' }), /布尔值/);
});

test('消息分类与未答问题守卫：提问和求助不许收尾，道别与简短应和可收尾', () => {
  assert.equal(classifyMessage('明天几点的车？').kind, 'question');
  assert.equal(classifyMessage('明天猫咖几点去').kind, 'question');
  assert.equal(hasOpenQuestion('明天猫咖几点去'), true);
  assert.equal(hasOpenQuestion('没什么'), false);
  assert.equal(classifyMessage('帮我看下这段报错怎么回事').kind, 'request');
  assert.equal(hasOpenQuestion('你睡了吗'), true);
  assert.equal(hasOpenQuestion('嗯嗯'), false);
  assert.equal(classifyMessage('晚安~').kind, 'ending');
  assert.equal(classifyMessage('嗯').kind, 'ack');

  const ask = assessConversationClosure({ kind: 'private', messages: [{ text: '周末去哪玩呀？' }] });
  assert.equal(ask.verdict, 'continue');
  assert.equal(ask.hasOpenQuestion, true);
  assert.equal(formatClosureHint({ verdict: ask.verdict, chatType: 'private' }), '');

  const bye = assessConversationClosure({ kind: 'private', messages: [{ text: '那先这样啦，晚安' }] });
  assert.equal(bye.verdict, 'should_close');
  assert.match(formatClosureHint({ verdict: bye.verdict, chatType: 'private' }), /yuyu_private_close/u);

  const ack = assessConversationClosure({ kind: 'group', messages: [{ text: '行吧' }] });
  assert.equal(ack.verdict, 'can_close');
  assert.match(formatClosureHint({ verdict: ack.verdict, chatType: 'group' }), /yuyu_group_close/u);
});

test('只给明确离场加收尾提示，回顾、转述和失眠继续接话', () => {
  for (const text of ['晚安，我先睡了', '我先睡啦，明天聊', '先去忙了，回头聊', '拜拜']) {
    assert.equal(assessConversationClosure({ messages: [text] }).verdict, 'should_close', text);
  }
  for (const text of ['昨晚我只睡了四个小时', '我跟她说了晚安，还是睡不着', '她去睡了', '他刚才说晚安了',
    '朋友已经睡了', '昨天早早就睡了', '刚才差点睡了', '上次跟她说拜拜', '根本睡不着觉',
    '本来想睡了结果刷到这个', '先睡了，不过我还有点难受']) {
    const assessment = assessConversationClosure({ messages: [text] });
    assert.equal(assessment.verdict, 'continue', text);
    assert.equal(assessment.lastKind, 'substantive', text);
    assert.equal(assessment.hasOpenQuestion, false, text);
    assert.equal(formatClosureHint(assessment), '', text);
  }
  for (const text of ['你给我讲讲晚安的由来', '先睡了，不过明天几点集合？', '明天几点集合，晚安', '帮我查一下']) {
    const assessment = assessConversationClosure({ messages: [text] });
    assert.equal(assessment.verdict, 'continue', text);
    assert.equal(assessment.hasOpenQuestion, true, text);
    assert.equal(assessment.blockReason, 'open-question', text);
  }
  for (const text of ['陪我聊会儿', '再聊会儿', '聊聊嘛', '陪我说说话', '别睡，聊聊']) {
    const assessment = assessConversationClosure({ messages: [text] });
    assert.equal(assessment.verdict, 'continue', text);
    assert.equal(assessment.blockReason, 'invitation', text);
  }
});

test('简短应答接续羽羽刚问的话，撤销求助按说话人处理', () => {
  for (const kind of ['private', 'group']) {
    for (const ack of ['嗯', '好呀', '想', '可以', '行呀']) {
      const messages = [ack];
      for (const lastAssistantMessage of ['还想让我陪你聊会儿吗？', '要不要我再讲讲？', '今天还好吗？']) {
        const assessment = assessConversationClosure({ kind, messages, lastAssistantMessage });
        assert.equal(assessment.verdict, 'continue');
        assert.equal(assessment.blockReason, 'assistant-answer');
        assert.equal(hasUnansweredOpenQuestion(messages, lastAssistantMessage), true);
      }
      assert.equal(assessConversationClosure({ kind, messages, lastAssistantMessage: '那你早点休息呀' }).verdict, 'can_close');
    }
  }
  const question = { senderId: '甲', text: '帮我查一下' };
  assert.equal(hasUnansweredOpenQuestion([question, { senderId: '乙', text: '不用了' }]), true);
  for (const text of ['不用查了', '不用找了', '不用讲了', '不用说了', '先不用了']) {
    assert.equal(hasUnansweredOpenQuestion([question, { senderId: '甲', text }]), false, text);
  }
});

test('Ledger 对话收尾记录、重开上下文生成与冷却列表（不升 schema_version）', () => {
  const ledger = new Ledger(':memory:');
  try {
    assert.equal(ledger.db.prepare('SELECT version FROM schema_version').get().version, 6);
    const closed = ledger.recordClosure({
      bindingKey: 'b1',
      chatType: 'group',
      chatId: '123@chatroom',
      closedAt: 1000,
      cooldownUntil: 120_000,
      reason: 'topic-ended',
      summary: '约好周末去猫咖',
      nextOpening: '到时直接问出发没',
    });
    assert.equal(closed.summary, '约好周末去猫咖');
    assert.equal(ledger.listActiveClosures(50_000).length, 1);
    assert.match(formatReopenContext(closed), /约好周末去猫咖.*到时直接问出发没/u);

    const reopened = ledger.reopenClosure('b1', 60_000, 'mentioned');
    assert.equal(reopened.reopened_at, 60_000);
    assert.equal(ledger.listActiveClosures(60_001).length, 0);
  } finally {
    ledger.close();
  }
});

test('Fix 2 (core.31): 按发言人隔离未答提问，群友乙「不用了」不能撤回甲的问题', () => {
  assert.equal(
    hasUnansweredOpenQuestion([
      { senderId: 'u1', text: '明天几点去？' },
      { senderId: 'u2', text: '不用了' },
    ]),
    true,
  );
  assert.equal(
    hasUnansweredOpenQuestion([
      { senderId: 'u1', text: '明天几点去？' },
      { senderId: 'u1', text: '不用了' },
    ]),
    false,
  );
  assert.equal(
    hasUnansweredOpenQuestion([
      { senderId: 'u1', text: '明天几点去？' },
      { senderId: 'u2', text: '顺便帮我带杯咖啡' },
      { senderId: 'u1', text: '算了' },
    ]),
    true,
  );
  assert.equal(hasUnansweredOpenQuestion(['明天几点去？', '算了']), false);
});

test('逐句改口只清除唯一、同人的旧事，后续新问题保留', () => {
  const msg = (text, senderId = '甲') => ({ text, senderId });
  const assess = (...messages) => assessConversationClosure({ kind: 'group', messages });
  assert.equal(assess(msg('推荐个游戏'), msg('不用查了，晚安')).hasOpenQuestion, true);
  assert.equal(assess(msg('推荐个游戏'), msg('不用推荐了，晚安')).verdict, 'should_close');
  assert.equal(assess(msg('帮我看北京天气'), msg('改上海，明天的')).hasOpenQuestion, true);
  assert.equal(assess(msg('帮我找耳机'), msg('算了我找到了，帮我看看值不值')).hasOpenQuestion, true);
  assert.equal(assess(msg('多少钱？'), msg('找到了，晚安', '乙')).hasOpenQuestion, true);
  assert.equal(assess(msg('多少钱？'), msg('找到了，晚安')).hasOpenQuestion, false);
  assert.equal(assess(msg('查一下票价'), msg('帮我看天气'), msg('算了，晚安')).hasOpenQuestion, true);
  assert.equal(assess({ text: '查一下价格' }, { text: '算了，晚安' }).hasOpenQuestion, true);
});

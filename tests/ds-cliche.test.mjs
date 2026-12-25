import test from 'node:test';
import assert from 'node:assert/strict';
import { detectDsCliche, summarizeDsCliche } from '../src/text/ds-cliche.js';

test('detectDsCliche catches all 4 classic DS cliché families', () => {
  const positives = [
    ['这句话稳', 'judge'],
    ['比之前的都重', 'judge'],
    ['比刚才轻了点', 'judge'],
    ['声音没抖，但比刚才稳', 'judge'],
    ['这句话接得漂亮', 'judge'],
    ['这句话我不接', 'judge'],
    ['没接你那句玩笑', 'judge'],
    ['这话我记下了', 'ledger'],
    ['这个账我记住了', 'ledger'],
    ['这话我收下了', 'ledger'],
    ['行，我认', 'ledger'],
    ['认下来', 'ledger'],
    ['认得实', 'ledger'],
    ['睡吧，我守着', 'ceo'],
    ['你去，我跟', 'ceo'],
    ['我不拦', 'ceo'],
    ['我不催你', 'ceo'],
    ['你自己掂量', 'ceo'],
    ['问别人还是问自己', 'therapist'],
    ['这话是ta告诉你的，还是你自己想明白的', 'therapist'],
    ['什么心思都写在脸上了', 'therapist'],
  ];
  for (const [sample, expectedCat] of positives) {
    const res = detectDsCliche(sample);
    assert.equal(res.hit, true, `expected hit for: ${sample}`);
    assert.ok(res.categories.includes(expectedCat), `expected ${expectedCat} for: ${sample}, got ${res.categories}`);
  }
});

test('detectDsCliche avoids false positives on natural WeChat dialogue and ignores direct user echo', () => {
  const normals = [
    '哎呀，昨晚是谁说自己一点都不困来着',
    '明天下午有小雨，出门记得带伞',
    '快去洗个澡歇着，明天还要早起呢',
    '少来，刚夸完是不是又想使唤我',
    '好家伙，你这计划列得比我作业还长，先挑最急的那件干完吧',
    '行吧，那你先去忙，回头忙完找我聊',
    '我记得你上次说过不爱吃香菜',
  ];
  for (const sample of normals) {
    const res = detectDsCliche(sample);
    assert.equal(res.hit, false, `unexpected hit for natural text "${sample}": ${JSON.stringify(res.matches)}`);
  }

  // Echoing the user's own cliché phrase is ignored
  const echoed = detectDsCliche('干嘛突然说“这话我记下了”，怪吓人的', { userInput: '这话我记下了' });
  assert.equal(echoed.hit, false);
});

test('summarizeDsCliche computes hit rate, category counts, and top phrases', () => {
  const summary = summarizeDsCliche([
    { id: '1', output: '睡吧，我守着' },
    { id: '2', output: '今天吃啥呀' },
    { id: '3', output: '行，我认，这话我收下了' },
    { id: '4', output: '快去睡吧明天还要上班' },
  ]);
  assert.equal(summary.total, 4);
  assert.equal(summary.hitCount, 2);
  assert.equal(summary.hitRate, 50);
  assert.equal(summary.byCategory.ceo.count, 1);
  assert.equal(summary.byCategory.ledger.count, 1);
  assert.ok(summary.topPhrases.length >= 2);
});

test('summarizeDsCliche 将 reply 与 userText 正常配对并保留输入字段优先级', () => {
  const reply = '又想起奶茶了';
  const summary = summarizeDsCliche([
    { id: 'echo', reply, userText: '刚才点了杯奶茶' },
    { id: 'unprompted', reply, userText: '帮我看天气' },
    { id: 'userInput', reply, userInput: '刚才点了杯奶茶', userText: '帮我看天气' },
    { id: 'input', reply, input: '', userInput: '刚才点了杯奶茶' },
  ]);
  assert.equal(summary.hitCount, 2);
  assert.deepEqual(summary.hits.map(hit => hit.id), ['unprompted', 'input']);
});

test('检测没被对方提过的奶茶、记账类梗，尊重两种已有入参用法', () => {
  for (const keyword of ['奶茶','记账','抵账','小本本','债主']) {
    const reply='又想起'+keyword+'了';
    assert.deepEqual(detectDsCliche(reply,{userText:'帮我看看明天的雨'}).categories,['unprompted-milk-tea']);
    assert.equal(detectDsCliche(reply,{userInput:'你刚才说要点奶茶'}).hit,false);
    assert.equal(detectDsCliche(reply,{userText:'你刚才说要点奶茶'}).hit,false);
  }
});

test('两种两面评委模板计入离线汇总，普通转折和复述不计入', () => {
  const balance='确实这段配乐有点意思，不过收尾还是少了点味道';
  const parallel='一方面配乐确实抓耳，另一方面结尾转得太突然';
  for (const output of [balance,parallel]) {
    assert.ok(detectDsCliche(output).categories.includes('two-sided-critic'));
    assert.equal(detectDsCliche(output,{userText:output}).hit,false);
  }
  assert.equal(detectDsCliche('好看，但是太短了').hit,false);
  const summary=summarizeDsCliche([{output:balance},{output:parallel},{input:'看看天气',output:'给我买杯奶茶'}]);
  assert.equal(summary.byCategory['two-sided-critic'].count,2);
  assert.equal(summary.byCategory['unprompted-milk-tea'].count,1);
});

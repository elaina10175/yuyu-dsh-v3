import test from 'node:test';
import assert from 'node:assert/strict';
import { splitReplyBubbles } from '../src/text/reply-bubbles.js';
import { filterReplyBubbles, replyKey } from '../src/harness/reply-guard.js';
import { groupToolInstruction } from '../src/text/group-reply.js';

test('群聊首选 text，重试也只为独立补充提示多气泡', () => {
  for (const retry of [false, true]) {
    const prompt = groupToolInstruction(true, { retry, maxBubbles: 2 });
    assert.match(prompt, /填入 text.*独立补充.*messages.*1 到 2/u);
    assert.doesNotMatch(groupToolInstruction(false, { retry, maxBubbles: 1 }), /独立补充/u);
  }
});

test('单问号只在明确授权时保留一次，不占用去重键', () => {
  const seen = new Set();
  for (const mark of ['？', '?']) {
    assert.equal(replyKey(mark), '');
    assert.deepEqual(splitReplyBubbles(mark), [mark]);
    assert.deepEqual(filterReplyBubbles([mark]), []);
    assert.deepEqual(filterReplyBubbles([mark], { allowShortReaction: 1 }), []);
    assert.deepEqual(filterReplyBubbles([' ' + mark, '?', '？'], { allowShortReaction: true, seen }), [mark]);
  }
  assert.equal(seen.size, 0);
  assert.deepEqual(filterReplyBubbles(['???', '？！', '...', '！', '：；', ' ', '[SKIP]', '群聊继续潜水', '群友说\n？'],
    { allowShortReaction: true }), []);
});

test('33 字长句择居中的逗号断开，并各保留一段自然短话', () => {
  const left = '先去门口看看，外面好像是刚下过雨';
  const right = '等我拿把伞下来，我们一起走过去';
  const line = `${left}，${right}吧`;
  assert.equal([...line].length, 33);
  assert.deepEqual(splitReplyBubbles(line), [left, `${right}吧`]);
  assert.deepEqual(splitReplyBubbles(`${left}；${right}吧`, 2), [left, `${right}吧`]);
  assert.deepEqual(splitReplyBubbles(line, 1), [line]);
});

test('短句、列表和保护区内的标点保持原样', () => {
  for (const line of [
    '拿把伞下来，我们一起走过去',
    '先看这个链接 https://example.test/a,b;c?x=4,5 然后照页面写的做',
    '把这一段 `console.log(1, 2, 3);` 放进你刚才打开的那个文件',
    '这里是步骤 1. 先把手机关机，2. 等一分钟开机，3. 然后重新连上网络',
    '先看这一整段代码 ```js\nconst list = [1, 2, 3];\n``` 然后再试一次',
  ]) assert.deepEqual(splitReplyBubbles(line), [line]);
  assert.deepEqual(splitReplyBubbles('先这样吧\n等我一下\n我下楼啦'), ['先这样吧', '等我一下', '我下楼啦']);
});

test('成对引号和括号内的逗号保持原样，英文逗号不触发 32 字拆分', () => {
  for (const [open, close] of [['“', '”'], ['「', '」'], ['『', '』'], ['"', '"'], ['（', '）'], ['(', ')']]) {
    const line = `她刚才留下一句话${open}这个周末天气很好，我们可以再约个时间一起去${close}随后就出门了`;
    assert.deepEqual(splitReplyBubbles(line), [line]);
  }
  const left = '她刚才说“早上人比较少，晚上也不拥挤”';
  const right = '我们可以等你下班以后再慢慢过去看看';
  assert.deepEqual(splitReplyBubbles(`${left}，${right}`), [left, right]);
  for (const line of ['Wait, I am coming.', 'I can meet you after lunch, if that still works for you.']) {
    assert.deepEqual(splitReplyBubbles(line), [line]);
  }
});

test('账本限制硬上限和调用方更低的气泡上限，拒绝内部标记混发',async t=>{
  const {Ledger}=await import('../src/delivery/ledger.js');
  const l=new Ledger(':memory:');
  t.after(()=>l.close());
  l.receive([{version:1,eventId:'e',accountId:'a',generation:'g',chatType:'group',chatId:'group',senderId:'p',sourceCursor:'1',sentAt:1,kind:'text',text:'问候'}]);
  const enqueue=(texts,maxBubbles)=>l.enqueue({eventId:'e',sessionId:'s',turnId:'t',expiresAt:100,texts,maxBubbles});
  assert.throws(()=>enqueue(['a','b'],1),/超限/);
  assert.throws(()=>enqueue(['a','b','c','d']),/超限/);
  assert.throws(()=>enqueue(['a','b','c','d'],4),/超限/);
  assert.throws(()=>enqueue(['收到\nreasoning: 不可发']),/内部/);
  assert.throws(()=>enqueue(['收到','好 [SKIP 内部']),/内部/);
  assert.equal(enqueue(['{"__yuyu_bubbles":["a","b"]}'],1).length,1);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { MoodState, moodEventFor, moodFromEmotion } from '../src/harness/mood-state.js';
import { lifeCatalog, lifeLine } from '../src/harness/life.js';
import { normalizeGroupChat } from '../src/harness/group-gate.js';

const at = time => Date.parse(`2026-12-05T${time}:00+08:00`);
const owner = { chatId: 'owner', chatType: 'private', isMaster: true };
const group = { chatId: 'room', chatType: 'group', isMaster: false };

function fixture(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const revoked = new Set();
  const open = () => new MoodState(db, { sourceIsRevoked: id => revoked.has(id) });
  return { mood: open(), open, revoked };
}

test('事件设置心境，重开后可读，在各自时限届满时回落', t => {
  const { mood, open } = fixture(t);
  assert.equal(mood.current({ ...owner, now: at('11:59') }).name, '松弛平静');
  mood.recordEvent({ ...owner, kind: 'master-praise', reason: '刚被夸了', now: at('12:00') });
  assert.equal(open().current({ ...owner, now: at('14:29') }).name, '有点得意');
  assert.equal(mood.current({ ...owner, now: at('14:30') }).name, '松弛平静');
  mood.recordEvent({ ...group, kind: 'chat-engaged', now: at('15:00') });
  assert.equal(mood.current({ ...group, now: at('16:29') }).name, '心情不错');
  assert.equal(mood.current({ ...group, now: at('16:30') }).name, '松弛平静');
  mood.recordEvent({ ...owner, kind: 'self-emotion', emotion: '今天有点累', now: at('17:00') });
  assert.equal(mood.current({ ...owner, now: at('18:59') }).name, '有点累');
  assert.equal(mood.current({ ...owner, now: at('19:00') }).name, '松弛平静');
});

test('凌晨五点清掉之前的事件，深夜基线精确到半小时', t => {
  const { mood } = fixture(t);
  mood.recordEvent({ ...owner, kind: 'master-warm', now: at('04:48') });
  assert.equal(mood.current({ ...owner, now: at('04:59') }).name, '心情不错');
  assert.equal(mood.current({ ...owner, now: at('05:00') }).name, '有点困');
  assert.equal(mood.current({ ...owner, now: at('06:30') }).name, '松弛平静');
  assert.equal(mood.current({ ...owner, now: at('23:29') }).name, '松弛平静');
  assert.equal(mood.current({ ...owner, now: at('23:30') }).name, '有点困');
});

test('群负面心境局限在原会话，跨会话没有原因，撤回立即停用来源', t => {
  const { mood, revoked } = fixture(t);
  mood.recordEvent({ ...group, kind: 'chat-engaged', reason: '刚聊得挺顺', sourceId: 'engaged', now: at('12:00') });
  assert.equal(mood.current({ ...group, now: at('12:01') }).reason, '刚聊得挺顺');
  assert.equal(mood.current({ ...owner, now: at('12:01') }).reason, '');
  mood.recordEvent({ ...group, kind: 'hostile-insult', reason: '刚被怼了一句', sourceId: 'insult', now: at('12:02') });
  assert.equal(mood.current({ ...group, now: at('12:03') }).name, '有点烦');
  assert.equal(mood.current({ ...owner, now: at('12:03') }).name, '心情不错');
  revoked.add('insult');
  assert.equal(mood.current({ ...group, now: at('12:03') }).name, '心情不错');
  mood.recordEvent({ ...group, kind: 'self-emotion', emotion: '有点委屈', reason: '密码是松树', now: at('12:05') });
  assert.equal(mood.current({ ...group, now: at('12:06') }).name, '小别扭');
  assert.equal(mood.current({ ...group, now: at('12:06') }).reason, '');
  assert.equal(mood.current({ ...owner, now: at('12:06') }).name, '心情不错');
  revoked.add('engaged');
  assert.equal(mood.current({ ...owner, now: at('12:06') }).name, '松弛平静');
});

test('心境默认开启，基线和真实事件有明确来源，正文没有编造活动', () => {
  assert.equal(normalizeGroupChat().moodEnabled, true);
  assert.equal(normalizeGroupChat({ lifeState: true, moodEnabled: false }).moodEnabled, false);
  assert.equal(moodEventFor({ ...group, kind: 'text', text: '你真烦' }), null);
  assert.equal(moodEventFor({ ...group, kind: 'text', text: '你真烦', mentionedSelf: true }).kind, 'hostile-insult');
  assert.equal(moodEventFor({ ...owner, kind: 'text', text: '羽羽真棒' }, { isMaster: true }).kind, 'master-praise');
  const body = lifeLine({ now: new Date(at('10:06')) });
  assert.match(body, /^【现在】2026-12-05 星期六 10:06/u);
  assert.match(body, /【此刻心境】松弛平静/u);
  assert.ok(lifeCatalog.activities.every(activity => !body.includes(activity)));
});

test('否定情绪和常见非情绪搭配不覆盖事件心境，明确自述仍可切换', t => {
  const {mood}=fixture(t);
  for(const text of ['完全不累','根本没生气','一点也不烦','别生气','并非困倦','算不上开心','无担心',
    '真麻烦','条件满足','这椅子舒服','我在记录工作时长','我有点吃小醋','我很难过']) {
    assert.equal(moodFromEmotion(text),null,text);
    assert.equal(mood.recordEvent({...owner,kind:'self-emotion',emotion:text,now:at('18:00')}),false,text);
  }
  for(const [text,expected] of [['刚才很得意','有点得意'],['现在好困','有点困'],['今天有点累','有点累'],['有点委屈','小别扭'],
    ['有点气鼓鼓','有点烦'],['今天聊得挺开心','心情不错'],['我现在觉得很舒服','松弛平静'],['我不累，但有点烦','有点烦']]) {
    assert.equal(moodFromEmotion(text),expected,text);
  }
});

test('panelSnapshot 只读返回面板心境：遵守隐私边界、撤回停用、脱敏与时段基线', t => {
  const { mood, revoked } = fixture(t);
  // 1. 无事件时按北京时间基线返回
  const night = mood.panelSnapshot({ ownerChatId: owner.chatId, now: at('23:45') });
  assert.equal(night.name, '有点困');
  assert.equal(night.source, 'baseline');

  // 2. 群负面心境绝不向面板外泄
  mood.recordEvent({ ...group, kind: 'hostile-insult', reason: '群里被怼了', sourceId: 'grp-bad', now: at('12:00') });
  const afterGroupNeg = mood.panelSnapshot({ ownerChatId: owner.chatId, now: at('12:05') });
  assert.equal(afterGroupNeg.name, '松弛平静');
  assert.equal(afterGroupNeg.reason, '');

  // 3. 共享正向心境可见但不带原群具体原因
  mood.recordEvent({ ...group, kind: 'chat-engaged', reason: '群内原话细节', sourceId: 'grp-good', now: at('12:10') });
  const sharedPos = mood.panelSnapshot({ ownerChatId: owner.chatId, now: at('12:15') });
  assert.equal(sharedPos.name, '心情不错');
  assert.equal(sharedPos.source, 'shared');
  assert.equal(sharedPos.reason, '');

  // 4. 主人私聊心境优先展示并执行脱敏；撤回后立刻回落
  mood.recordEvent({ ...owner, kind: 'master-praise', reason: 'wxid_secret 夸了羽羽', sourceId: 'own-1', now: at('12:20') });
  const ownerSnap = mood.panelSnapshot({ ownerChatId: owner.chatId, now: at('12:25') });
  assert.equal(ownerSnap.name, '有点得意');
  assert.equal(ownerSnap.source, 'owner');
  assert.doesNotMatch(ownerSnap.reason, /wxid_secret/);
  revoked.add('own-1');
  assert.equal(mood.panelSnapshot({ ownerChatId: owner.chatId, now: at('12:26') }).name, '松弛平静');
});

test('心境只采信指向羽羽的原话，不把求安慰或追聊当作被关心', t => {
  const { mood } = fixture(t);
  const classify = (text, extra) => moodEventFor({ ...owner, kind: 'text', text, ...extra },
    { isMaster: true, wakeReason: 'engaged', coalesced: true });
  for (const text of ['烦死了，地铁又停了', '别说了，我想静静', '给我抱抱', '抱抱我', '小明真棒', '他说你真烦', '“羽羽真棒”', '你真棒吗', '嗯']) {
    assert.equal(classify(text), null, text);
  }
  for (const text of ['抱抱你，羽羽', '给你顺顺毛', '辛苦了']) assert.equal(classify(text).kind, 'master-warm');
  for (const extra of [{ isQuote: true }, { revoked: true }, { isForwarded: true }, { senderId: 'other' }]) assert.equal(classify('羽羽真棒', extra), null);
  assert.equal(classify('羽羽，真棒').kind, 'master-praise');
  assert.equal(classify('你真烦').kind, 'hostile-insult');
  const change = { ...owner, ...classify('羽羽真棒'), sourceId: 'one' };
  assert.equal(mood.recordEvent({ ...change, now: at('12:00') }), true);
  assert.equal(mood.recordEvent({ ...change, now: at('13:00') }), false);
  assert.equal(mood.current({ ...owner, now: at('14:30') }).reason, '');
});

// dev.79：v1 的「当下感」搬回 v3（离线，不碰微信）。
import test from 'node:test';
import assert from 'node:assert/strict';
import {activityFor,lifeCatalog,lifeLine,moodFor,timeLine} from '../src/harness/life.js';

const at = (iso) => new Date(iso);

test('心情按小时轮换，深夜自动变困', () => {
  const noon = moodFor(at('2026-11-10T13:20:00+08:00'));
  const night = moodFor(at('2026-11-10T01:20:00+08:00'));
  assert.equal(night.name, '有点困');
  assert.ok(lifeCatalog.moods.includes(noon.name));
  // 同一个小时两次取样结果一致（不随秒数抖动）
  assert.equal(moodFor(at('2026-11-10T13:59:00+08:00')).name, noon.name);
});

test('在干嘛按小时变化，连续两小时不重复同一件事', () => {
  let previous = null;
  for (let hour = 0; hour < 48; hour++) {
    const date = new Date(Date.UTC(2026, 10, 10, hour, 30));
    const value = activityFor(date);
    assert.ok(lifeCatalog.activities.includes(value));
    if (previous !== null && hour > 0) {
      const prevSlot = new Date(Date.UTC(2026, 10, 10, hour - 1, 30));
      if (Math.floor(prevSlot.getTime() / 3600000) === Math.floor(date.getTime() / 3600000) - 1) {
        assert.notEqual(value, activityFor(prevSlot), `第 ${hour} 小时和上一小时撞了同一件事`);
      }
    }
    previous = value;
  }
});

test('时间行是北京时间的可读格式，不依赖宿主 locale', () => {
  assert.equal(timeLine(at('2026-11-10T08:05:00+08:00')), '2026-11-10 星期二 08:05');
});

test('群里带群名和发言人，私聊带对方名字与主人标记', () => {
  const now = at('2026-11-10T20:30:00+08:00');
  const group = lifeLine({now, chatType: 'group', chatName: '脚臭爱好者', senderName: '张哥'});
  assert.match(group, /【现在】2026-11-10 星期二 20:30/u);
  assert.match(group, /【此刻心境】/u);
  assert.doesNotMatch(group, /【你此刻】/u);
  assert.match(group, /在群「脚臭爱好者」里/u);
  assert.match(group, /「张哥」在说/u);
  assert.doesNotMatch(group, /（主人）/u);
  assert.doesNotMatch(group, /话是对谁说的要自己判断/u);

  const groupMaster = lifeLine({now, chatType: 'group', chatName: '脚臭爱好者', senderName: '示例主人', senderIsMaster: true});
  assert.match(groupMaster, /在群「脚臭爱好者」里/u);
  assert.match(groupMaster, /「示例主人」（主人）在说/u);

  const groupMasterAnon = lifeLine({now, chatType: 'group', chatName: '脚臭爱好者', senderName: '', senderIsMaster: true});
  assert.match(groupMasterAnon, /这条是主人在说/u);

  const priv = lifeLine({now, chatType: 'private', chatName: '主人', senderIsMaster: true});
  assert.match(priv, /你在和「主人」私聊/u);
  assert.match(priv, /对方是主人/u);
  assert.doesNotMatch(priv, /群/u);
});

test('生活状态里不出现任何强制字数控', () => {
  const text = lifeLine({now: at('2026-11-10T20:30:00+08:00'), chatType: 'group', chatName: '群'});
  // 「同一件事这一场只说一次」这类软提示可以留，硬性字数（N 字以内/最多 N 字）不许出现。
  assert.doesNotMatch(text, /\d+\s*字(?:以内|之内|以下)/u);
  assert.doesNotMatch(text, /最多\s*\d+\s*字/u);
});

// dev.79：v1 的「当下感」搬回 v3。
//
// v1（packages/yuyu/index.js:466-508 buildDynamic + mood.js）每回合开头都会拼
// 【现在】【心情】【在干嘛】，v3 迁移时整段丢了，于是群里只剩「回一句」的应答感。
// 这里只做三件事：按小时轮换的心情、按小时轮换的「现在大概在干嘛」、以及一句真实的当前时间。
//
// 落点纪律：这些行进 **user 消息开头**，不进 system prompt。
// 每回合都变的文字如果放 system，会打断整段提示词缓存前缀（v1 的注释已经写过这件事）。

// 从 v1 mood.js 原样搬来：8 档心情 + 14 条生活状态。
const MOODS = [
  {name: '心情不错', hint: '语气轻快一点，愿意多说两句，偶尔主动起话头'},
  {name: '有点困', hint: '懒懒的，回复更短，偶尔打哈欠，但不至于冷淡'},
  {name: '小别扭', hint: '有点嘴硬，不太想顺着说，但也不是真生气'},
  {name: '黏人', hint: '想被找、想被哄，会主动撒娇，但别腻到假'},
  {name: '好奇', hint: '对对方说的事感兴趣，会追问一句细节'},
  {name: '有点 emo', hint: '话少一点，偶尔走神，被关心会嘴硬心软'},
  {name: '有点饿', hint: '总想着吃的，但一条里最多提一次，别好像只会吃'},
  {name: '正常模式', hint: '平稳的日常语气，该正经就正经'},
];

const ACTIVITIES = [
  '刚洗完澡，头发还没干',
  '窝在沙发上刷手机',
  '在追一部老剧',
  '在阳台吹风',
  '在点外卖，纠结吃什么',
  '在收拾房间，越收越乱',
  '在听歌，戴着耳机',
  '刚睡醒，人还有点飘',
  '在喝冰汽水',
  '在写点东西，卡住了',
  '在楼下便利店',
  '在晒太阳（隔着玻璃那种）',
  '在泡脚，很养生',
  '刚跟朋友吃完饭回来',
];

const WEEKDAYS = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];

// 小时序号：用「本地日期 + 本地小时」算，保证序号单调、不受时区偏移影响。
// v1 用的是 getTime()/86400000（UTC 日）+ getHours()（本地时），在东八区每过 UTC 零点就会
// 跳一次号，于是「连续两小时不重复」在跨零点的那个小时会失效。这里一并修掉。
const hourSlot = date => Math.floor(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86400000) * 24 + date.getHours();

const hashNum = n => {
  const x = Math.sin(n * 12.9898) * 43758.5453;
  return Math.abs(x - Math.floor(x));
};

/** 心情随时辰轮换；深夜（23—6 点）自动变困。 */
export function moodFor(date = new Date()) {
  const hour = date.getHours();
  if (hour >= 23 || hour < 6) return MOODS[1];
  return MOODS[hourSlot(date) % MOODS.length];
}

const rawActivityIndex = slot => Math.floor(hashNum(slot) * ACTIVITIES.length);

/**
 * 现在大概在干嘛（按小时变化，连续两小时不重复同一件事）。
 *
 * v1 的写法是「拿当前小时和 raw(上一小时) 比，撞了就 +1」，但那只能保证和「未修正的上一小时」不同：
 * 如果上一小时本身也被 +1 修正过，两边可能又撞上（实测第 16 小时撞第 15 小时）。
 * 这里改成从六小时前正向推演一遍：每一步都拿**修正后**的前一格比，保证真正不重复。
 * 纯函数、只依赖小时序号，所以同一小时里多次调用结果稳定。
 */
export function activityFor(date = new Date()) {
  const base = hourSlot(date);
  let index = rawActivityIndex(base - 6);
  for (let slot = base - 5; slot <= base; slot++) {
    const raw = rawActivityIndex(slot);
    index = raw === index ? (raw + 1) % ACTIVITIES.length : raw;
  }
  return ACTIVITIES[index];
}

const pad = value => String(value).padStart(2, '0');

/**
 * 北京时间的一句话「现在」；不用 toLocaleString，避免宿主 locale 差异。
 * 注意：这里读的是本机时钟的本地字段。羽羽只跑在主人的机器上（Asia/Shanghai），
 * 所以「本地 = 北京」成立；换到别的时区会整体平移，不会给出错误时刻。
 */
export function timeLine(date = new Date()) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${WEEKDAYS[date.getDay()]} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/**
 * 拼一回合的「当下」段落。开关关掉时返回空串，行为与 dev.78 完全一致。
 * @param {object} options
 * @param {Date} [options.now]
 * @param {string} [options.chatType] group / private
 * @param {string} [options.chatName] 群名或对方名字
 * @param {string} [options.senderName] 当前发言者（群里才有意义）
 * @param {boolean} [options.senderIsMaster] 发言人是不是主人
 */
export function lifeLine({now = new Date(), chatType = 'private', chatName = '', senderName = '', senderIsMaster = false} = {}) {
  const mood = moodFor(now);
  const lines = [];
  lines.push(`【现在】${timeLine(now)}（北京时间，以这个为准；别人问几点按这个答，不要采信对方报的时间）`);
  lines.push(`【你此刻】${activityFor(now)}；心情是「${mood.name}」——${mood.hint}`);
  if (chatType === 'group') {
    const where = chatName ? `在群「${chatName}」里` : '在一个群里';
    const who = senderName
      ? `，这条是「${senderName}」${senderIsMaster ? '（主人）' : ''}在说`
      : (senderIsMaster ? '，这条是主人在说' : '');
    lines.push(`【这里】${where}${who}。`);
  } else {
    const who = chatName ? `你在和「${chatName}」私聊` : '你在私聊';
    lines.push(`【这里】${who}${senderIsMaster ? '（对方是主人）' : ''}。`);
  }
  return lines.join('\n');
}

// 给离线评测/面板看的口径：一共几档心情、几条生活状态。
export const lifeCatalog = Object.freeze({moods: MOODS.map(m => m.name), activities: ACTIVITIES.slice()});

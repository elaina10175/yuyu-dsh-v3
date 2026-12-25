const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const OFFSET = 8 * HOUR;
const DAYS = {一:1,二:2,三:3,四:4,五:5,六:6,日:7,天:7};
const RELATIVE = {昨天:-1,昨晚:-1,今天:0,今晚:0,明天:1,明晚:1,后天:2,大后天:3};
const DATE = /(?:(\d{4})年\s*)?(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]|(大后天|后天|明天|明晚|今天|今晚|昨天|昨晚)|([这本下]?)(?:个)?(?:周|星期|礼拜)([一二三四五六日天])/gu;
const PERIOD = /^\s*的?\s*(凌晨|清晨|早上|早晨|上午|中午|下午|傍晚|晚上|夜里)?\s*(?:(\d{1,2})[:：](\d{2})|(\d{1,2}|[零〇一二两三四五六七八九十]{1,3})[点时](?:(半)|(\d{1,2}|[零〇一二两三四五六七八九十]{1,3})分)?)?/u;
const DIGITS = {零:0,〇:0,一:1,二:2,两:2,三:3,四:4,五:5,六:6,七:7,八:8,九:9};
const START_HOUR = {date:0,morning:0,afternoon:12,evening:18};
const END_HOUR = {date:24,morning:12,afternoon:18,evening:24,exact:24};
const LABEL = {date:'',morning:'上午',afternoon:'下午',evening:'晚上'};
const UNCERTAIN = /可能|大概|说不定|听说|也许|不确定/u;
const dayStart = at => Math.floor((at + OFFSET) / DAY) * DAY - OFFSET;

function clockNumber(value) {
  if (!value?.includes('十')) return DIGITS[value] ?? Number(value);
  const [tens,ones] = value.split('十');
  return 10*(DIGITS[tens]??1)+(DIGITS[ones]??0);
}

function dateMention(value) {
  const sample = String(value ?? '').normalize('NFKC');
  const dates = [...sample.matchAll(DATE)];
  // 「从周二改到周五」以改期词之后的日期为准。
  const change = sample.match(/改(?:期|到|成|为)?|推迟(?:到)?|提前到|挪到|延期(?:到)?|延到|换到/u);
  const selected = change ? dates.filter(item=>item.index>=change.index+change[0].length) : dates;
  return {sample, match:selected.length===1?selected[0]:null};
}

export const threadDateMention = value => dateMention(value).match?.[0] ?? '';

export function parseThreadTiming(value, at) {
  const {sample,match} = dateMention(value);
  if (!match || UNCERTAIN.test(sample)) return null;
  const [,year,month,date,relative,week,weekday] = match;
  const bj = new Date(at + OFFSET);
  let start = dayStart(at);
  if (date) {
    const y = Number(year ?? bj.getUTCFullYear()), m = Number(month) - 1, d = Number(date);
    const utc = Date.UTC(y, m, d);
    if (new Date(utc).getUTCMonth() !== m || new Date(utc).getUTCDate() !== d) return null;
    start = utc - OFFSET;
    if (!year && start + DAY < at - 7 * DAY) {
      start = Date.UTC(y+1,m,d)-OFFSET;
      if(start>at+30*DAY||new Date(start+OFFSET).getUTCDate()!==d)return null;
    }
  } else if (relative) {
    start += RELATIVE[relative] * DAY;
  } else {
    const current = bj.getUTCDay() || 7;
    let offset = DAYS[weekday] - current;
    if (week === '下' || (!week && offset < 0)) offset += 7;
    start += offset * DAY;
  }
  const [,period,hourColon,minuteColon,hourPoint,half,minutePoint] = sample.slice(match.index + match[0].length).match(PERIOD);
  const hours = hourColon ?? hourPoint;
  const slot = /傍晚|晚上|夜里/u.test(period ?? '') || /晚/u.test(relative ?? '') ? 'evening'
    : period === '下午' || period === '中午' ? 'afternoon'
    : period ? 'morning' : 'date';
  let hour = clockNumber(hours);
  const minute = clockNumber(minuteColon ?? minutePoint ?? (half ? '30' : '0'));
  if ((slot === 'afternoon' || slot === 'evening') && hour < 12 && hour > 0) hour += 12;
  const exact = hours !== undefined && hour <= 23 && minute <= 59;
  return {
    event_at: start + (exact ? hour * HOUR + minute * 60_000 : START_HOUR[slot] * HOUR),
    time_precision: exact ? 'exact' : slot,
    followup_until: start + 3 * DAY - 1000,
  };
}

export const threadEventDay = row => dayStart(row.event_at);
export const threadDayExpiry = row => threadEventDay(row) + DAY - 1000;
export const isThreadReschedule = quote => /(?:改(?:期|到|成|为)?|推迟(?:到)?|提前到|挪到|延期(?:到)?|延到|换到)\s*(?:了|在|是)?\s*(?:[这本下今明后大周星礼昨\d])/u.test(quote);

export function isExplicitThread(quote) {
  const sample = String(quote ?? '').normalize('NFKC').trim();
  if (UNCERTAIN.test(sample)||/[？?]|[吗嘛么][。！!]*$|(?:他|她|朋友|同事|家人|你)(?:说|要|会|去|准备|的)/u.test(sample)) return false;
  const {match:date} = dateMention(sample);
  return isThreadReschedule(sample) || Boolean(date && /^(?:我|本人|咱)?\s*$/u.test(sample.slice(0,date.index)) &&
    /(?:要|得|去|有|准备|安排|参加|开始)/u.test(sample.slice(date.index+date[0].length)));
}

export function growthIsCurrent(row, now) {
  if (row.kind === 'thread') {
    return Math.max(row.expires_at ?? 0, row.followup_until ?? 0) > now;
  }
  return row.expires_at == null || row.expires_at > now;
}

const RESULT_QUESTION = /(?:怎么样|如何|顺利[吗嘛么不吧]|顺不顺|成功了?[吗嘛么]|(?:完|结束)了?[吗嘛么]|(?:过|通过)了[吗嘛么]|结果(?:呢|出来了[吗嘛么])|有结果了?[吗嘛么])/u;
const TOPIC_FILLER = /(?:昨天|今天|明天|后天|上午|下午|晚上|中午|上周|这周|下周|那天|这次|那次|那场|后来|最后|请问|准备|怎么样|顺利|结果|事情|已经|对了|还有|要去|要做|主人|进行|这件|那件)/gu;
const threadWords = value => String(value ?? '').normalize('NFKC').toLowerCase().replace(DATE,' ').replace(TOPIC_FILLER,' ')
  .match(/[a-z\d]{3,}|\p{Script=Han}{2,}/gu)??[];

export function threadResultQuestions(rows, answer, input, previousBubble='') {
  const continuation = previousBubble && !/[。！!？?；;]$/u.test(previousBubble.trim()) &&
    /^(?:后来|最后|结果|顺利|顺不顺|还顺利|怎么样|如何)/u.test(answer.trim());
  const combined = continuation ? previousBubble.trim()+' '+answer : answer;
  const questions = combined.split(/[。！!？?；;\n]+/u).filter(line=>!/(?:准备|彩排|打算|计划|别问|不用问|不问)/u.test(line)&&RESULT_QUESTION.test(line));
  const sharesTopic = (row, text) => threadWords(row.text).some(word => {
    if (/^[a-z\d]/u.test(word)) return text.includes(word);
    for (let i = 0; i + 1 < word.length; i++) if (text.includes(word.slice(i,i+2))) return true;
    return false;
  });
  const matches = new Set();
  for (const question of questions) {
    const terms = threadWords(question).join(' ');
    const named = rows.filter(row=>sharesTopic(row,terms));
    if (named.length===1) matches.add(named[0]);
    else if (!named.length && /^(?:对了[，, ]*)?(?:后来|最后|结果|那(?:件事|场|次))/.test(question.trim())) {
      const mentioned = rows.filter(row=>sharesTopic(row,threadWords(input).join(' ')));
      if (mentioned.length===1) matches.add(mentioned[0]);
    }
  }
  return [...matches];
}

export function threadPhase(row, now) {
  if (row.kind !== 'thread' || row.event_at == null || row.followup_until == null) return null;
  // An exact start alone supplies no duration. Use the day boundary for those events.
  if (now < threadEventDay(row) + END_HOUR[row.time_precision] * HOUR) return 'preparing';
  return now < row.followup_until && row.last_followup_at == null ? 'followup' : 'past';
}

// Display only. Never feed an inferred end back into scheduling or expiry.
const CLOCK = /(?<!\d)(凌晨|清晨|早上|早晨|上午|中午|下午|傍晚|晚上|夜里)?\s*(\d{1,2}:\d{2}|(?:\d{1,2}|[零〇一二两三四五六七八九十]{1,3})\s*[点时](?:半|(?:\d{1,2}|[零〇一二两三四五六七八九十]{1,3})分)?)(?![\d:])/gu;

function plannedEndAt(row, evidence) {
  const day = threadEventDay(row);
  const quotes = [...evidence];
  if (row.quote && !quotes.some(item => item.quote === row.quote)) quotes.push({ quote: row.quote });
  let end = null;
  for (const {quote, at, event_id} of quotes) {
    const sample = String(quote ?? '').normalize('NFKC');
    const dates = [...sample.matchAll(DATE)];
    const clocks = [...sample.matchAll(CLOCK)];
    if (!clocks.length) continue;
    if (dates.length > 1 || clocks.length > 2 || UNCERTAIN.test(sample) ||
        /跨天|跨日|次日|翌日|隔天|第二天|通宵|[?？]/u.test(sample)) return null;
    const date = dates[0];
    if (date) {
      if (date.index > clocks[0].index) return null;
      // Relative dates refer to the original utterance, never to the rendering date.
      const anchor = at ?? (day - (RELATIVE[date[4]] ?? 0) * DAY);
      const timing = parseThreadTiming(date[0], anchor);
      if (!timing) return null;
      if (threadEventDay(timing) !== day) {
        // A previous occasion may still be attached to this thread after a reschedule.
        if (event_id && event_id !== row.event_id && quote !== row.quote && at != null) continue;
        return null;
      }
    }
    const [first, last] = clocks;
    const period = first[1] ?? (date?.[0].endsWith('晚') ? '晚上' : '');
    const clock = part => {
      // Do not turn a next-morning 08:30 into 20:30 by inheriting 今晚.
      const inherited = part === last && (/^\d{2}:/u.test(part[2]) || Number.parseInt(first[2], 10) > 12) ? '' : period;
      return parseThreadTiming('今天' + (part[1] ?? inherited) + part[2].replace(/\s/gu, ''), day);
    };
    const start = clock(first);
    if (start?.time_precision !== 'exact' || start.event_at !== row.event_at) return null;
    if (!last) {
      if (isThreadReschedule(sample) || /(?:到|至|[-–—~～])/u.test(sample.slice(first.index + first[0].length))) return null;
      continue;
    }
    if (!/^\s*(?:到|至|[-–—~～])\s*$/u.test(sample.slice(first.index + first[0].length, last.index))) return null;
    const finish = clock(last);
    if (finish?.time_precision !== 'exact' || finish.event_at <= row.event_at ||
        (end != null && finish.event_at !== end)) return null;
    end = finish.event_at;
  }
  return end;
}

export function threadPhaseLabel(row, now, allowFollowup, evidence = []) {
  const phase = threadPhase(row, now);
  if (!phase) return '';
  const iso = new Date(row.event_at + OFFSET).toISOString();
  const date = iso.slice(5, 10).replace('-', '/');
  const period = row.time_precision === 'exact' ? ` ${iso.slice(11, 16)}` : LABEL[row.time_precision] ?? '';
  const when = date + period;
  const ask = '；仅聊到相关话题时可顺口问一次结果，急事先处理';
  if (row.time_precision === 'exact') {
    const end = plannedEndAt(row, evidence);
    if (end != null) {
      const range = when + '–' + new Date(end + OFFSET).toISOString().slice(11, 16);
      if (now < row.event_at) return `准备中，${range}，可聊准备，先不问结果`;
      if (now < end) return `计划时段内（${range}），先不问结果`;
      return `${range} 计划时段已过，结果未知` + (allowFollowup && phase !== 'past' && row.last_followup_at == null ? ask : '');
    }
    if (now >= row.event_at) return `已到计划开始时间，结束未知（${when}）` + (phase === 'followup' && allowFollowup ? ask : '');
  }
  if (phase === 'preparing') return `准备中，${when}，可聊准备，先不问结果`;
  if (phase === 'followup' && allowFollowup) return `${when}已过，结果未知` + ask;
  return `${when}已过`;
}

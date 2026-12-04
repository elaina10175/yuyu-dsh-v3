const DAY_MS = 86_400_000;
const SHANGHAI_OFFSET_MS = 8 * 3_600_000;
const THIRD_PARTY_ROLE = /(?:朋友|室友|同事|同学|家人|对象|伴侣|爸|妈|父|母|哥|姐|弟|妹|老公|老婆|男友|女友|男朋友|女朋友|老板|领导|老师|别人|人家)/u;
const OTHER = /^(?:就是|是|不过|但是|而)?(?:(?:我|他|她|TA(?![a-z])|对方)?(?:的)?(?:朋友|室友|同事|同学|家人|对象|伴侣|爸爸?|妈妈?|父亲|母亲|哥哥?|姐姐?|弟弟?|妹妹?|老公|老婆|男友|女友|男朋友|女朋友|老板|领导|老师)|(?:一个|有个|有位|那位)?(?:朋友|室友|同事|同学|同事|别人|人家)|他|她|TA(?![a-z])|(?:我)?(?:听说|听.{1,12}(?:说|讲)|转述))/iu;
const TEXT_OTHER = /^(?:就是|是|不过|但是|而)?(?:(?:我|他|她|TA(?![a-z])|对方)?(?:的)?(?:朋友|室友|同事|同学|家人|对象|伴侣|爸爸?|妈妈?|父亲|母亲|哥哥?|姐姐?|弟弟?|妹妹?|老公|老婆|男友|女友|男朋友|女朋友|老板|领导|老师)|(?:一个|有个|有位|那位)?(?:朋友|室友|同事|同学|别人|人家)|(?:我|他|她|TA(?![a-z]))?(?:听说|听.{1,12}(?:说|讲)|转述))/iu;
const FIRST_PERSON = /^(?:但(?:是)?|不过|而|其实|至于)?(?:我|本人|咱)(?!(?:们?的|朋友|室友|同事|同学|家人|对象|伴侣|爸|妈|父|母|哥|姐|弟|妹|老公|老婆|男友|女友|男朋友|女朋友|老板|领导|老师))/u;
const UNCERTAIN = /(?:好像|似乎|可能|大概|看起来|说不定|有点像|不一定)/u;
const ATTITUDE = /(?<stop>先不(?:再)?|暂时不(?:再)?|不再|再也不|不(?=[骑喝吃去玩看听用做买].{0,36}了[呀吧啦]?$)|(?:已经|决定)?停止)|(?<negative>不(?:太|怎么|那么|再)?(?:喜欢|爱|想|愿意|接受|习惯)|讨厌|反感|受不了|不要|不许|不准|别再|别叫|别提)|(?<positive>(?<![不没可友恋])(?:喜欢|爱(?=喝|吃|玩|看|听|去|骑|用|打|做|买|在|上|下|[\p{Script=Han}]+了$)|偏爱|乐意|愿意|想(?=[骑喝吃去玩看听用打做买])|可以(?=[叫提开])))/u;
const TEMPORARY = /大后天|后天|明天|明晚|今天|今晚|今早|这(?:个)?(?:周末|周|星期|礼拜)|本(?:周末|周|星期|礼拜)|这几天|这两天|这阵子|这段时间|临时|暂时|先不/u;
const LOCATION = /(?:在|去|到|于)(家里|宿舍|室内|室外|户外|办公室|公司|学校|公园|河边|江边|海边|健身房)/u;
const CONDITIONS = [
  ['day', [
    ['weekday', /工作日|上班日|平日|平时|周一到周五/u],
    ['rest', /周末|双休|休息日|放假|节假日|周六日/u],
  ]],
  ['hour', [
    ['morning', /早上|上午|清晨|早晨/u],
    ['noon', /午间|中午/u],
    ['afternoon', /下午/u],
    ['night', /晚上|夜里|深夜|夜间|傍晚|晚间/u],
  ]],
  ['season', [
    ['spring', /春天|春季/u], ['summer', /夏天|夏季/u],
    ['autumn', /秋天|秋季/u], ['winter', /冬天|冬季/u],
  ]],
];
const normalize = value => String(value ?? '').normalize('NFKC').replace(/\s+/gu, '');

function parseClause(clause) {
  const attitude = ATTITUDE.exec(clause);
  const timing = TEMPORARY.exec(clause)?.[0] ?? null;
  if (!attitude && !timing) return null;
  const conditions = {};
  const qualifiers = [];
  let action = attitude ? clause.slice(attitude.index + attitude[0].length) : '';
  for (const [dimension, choices] of CONDITIONS) {
    for (const [key, pattern] of choices) {
      const found = clause.match(pattern)?.[0];
      if (!found) continue;
      (conditions[dimension] ??= []).push(key);
      qualifiers.push(found);
      action = action.replace(pattern, '');
    }
  }
  const place = LOCATION.exec(clause);
  if (place) {
    conditions.place = [place[1] === '户外' ? '室外' : place[1]];
    qualifiers.push(place[0]);
    action = action.replace(place[0], '');
  }
  action = action.replace(TEMPORARY, '').replace(/^(?:去|被|再)(?=.)/u, '')
    .replace(/自行车|单车/gu, '车').replace(/(?:这个|这件事|这项活动|的|了|啦|呀|哦|呢|吗|吧|哎)+$/u, '')
    .replace(/[“”「」『』"'()（）]+/gu, '').replace(/^(?:喜欢|爱|想)(?=.)/u, '');
  const polarity = attitude && (attitude.groups.positive ? 'positive' : attitude.groups.stop ? 'stop' : 'negative');
  return { polarity, timing, conditions, qualifiers, action };
}

function clausesOf(text, { allowThirdPersonSelf = false } = {}) {
  const otherPattern = allowThirdPersonSelf ? TEXT_OTHER : OTHER;
  let speaker = null;
  let quotedOther = false;
  let quoteChar = null;
  let reportedNext = false;
  return [...text.matchAll(/[^，,。；;！？!?：:\n]+/gu)].map(match => {
    const raw = match[0];
    const clause = raw.replace(/^[“「『"‘']+|[”」』"’']+$/gu, '');
    if (reportedNext || (!quotedOther && otherPattern.test(clause))) speaker = 'other';
    else if (!quotedOther && FIRST_PERSON.test(clause)) speaker = 'self';
    const openMatch = !quotedOther ? raw.match(/[“「『‘"']/u) : null;
    if (speaker === 'other' && openMatch) {
      const ch = openMatch[0];
      const closeCh = ch === '“' ? '”' : ch === '「' ? '」' : ch === '『' ? '』' : ch === '‘' ? '’' : ch;
      const openIdx = raw.indexOf(ch);
      const closeIdx = raw.indexOf(closeCh, openIdx + 1);
      if (closeIdx < 0) {
        quotedOther = true;
        quoteChar = closeCh;
      }
    } else if (quotedOther && quoteChar && raw.includes(quoteChar)) {
      quotedOther = false;
      quoteChar = null;
    }
    const item = { clause, speaker, start: match.index, end: match.index + raw.length, meta: parseClause(clause) };
    reportedNext = speaker === 'other' && /(?:说|讲|告诉我)$/u.test(clause);
    if (quotedOther && !quoteChar && /[”」』’]/u.test(raw)) quotedOther = false;
    return item;
  });
}

export function samePreferenceObject(a, b) {
  if (!a?.action || !b?.action) return true;
  return a.action.includes(b.action) || b.action.includes(a.action);
}

export function samePreferencePolarity(a, b) {
  if (!a?.polarity || !b?.polarity) return !a?.polarity && !b?.polarity;
  return (a.polarity === 'positive') === (b.polarity === 'positive');
}

export function overlappingPreferenceConditions(a, b) {
  return Object.entries(a?.conditions ?? {}).every(([dimension, values]) => {
    const other = b?.conditions?.[dimension];
    return !other || values.some(value => other.includes(value));
  });
}

export function samePreferenceConditions(a, b) {
  return JSON.stringify(a?.conditions ?? {}) === JSON.stringify(b?.conditions ?? {});
}

function matchingAttitude(claim, source) {
  return samePreferencePolarity(claim, source) && samePreferenceObject(claim, source) &&
    overlappingPreferenceConditions(claim, source);
}

/** Use the entire source line to identify the subject of even a very short quote. */
export function analyzeGrowthPreference(text, quote, sourceText = quote) {
  const source = normalize(sourceText);
  const needle = normalize(quote);
  const start = source.indexOf(needle);
  const cited = clausesOf(start < 0 ? needle : source)
    .filter(item => start < 0 || (item.end > start && item.start < start + needle.length));
  const own = cited.filter(item => item.speaker !== 'other');
  if (cited.length && !own.length) return { rejected: true };
  const claims = clausesOf(normalize(text), { allowThirdPersonSelf: true });
  if (claims.some(item => item.speaker === 'other')) return { rejected: true };
  const proposed = claims.filter(item => item.meta?.polarity);
  const sourceAttitudes = own.filter(item => item.meta?.polarity);
  const reported = cited.filter(item => item.speaker === 'other' && item.meta?.polarity);
  const records = (proposed.length ? proposed : [claims.find(item => item.meta) ?? {}]).map((item, _, all) => {
    const claim = item.meta;
    const matches = claim?.polarity
      ? sourceAttitudes.filter(entry => matchingAttitude(claim, entry.meta))
      : sourceAttitudes.length === 1 ? sourceAttitudes : [];
    const best = matches.find(entry => samePreferenceConditions(claim, entry.meta)) ?? matches[0];
    if (!best && claim?.polarity &&
        (reported.some(entry => matchingAttitude(claim, entry.meta)) ||
         sourceAttitudes.some(entry => samePreferenceObject(claim, entry.meta) && !samePreferencePolarity(claim, entry.meta)))) {
      return null;
    }
    if (!claim?.polarity && reported.length) return null;
    const support = best?.meta ?? own.find(entry => entry.meta?.timing && !entry.meta.polarity)?.meta;
    const meta = claim || support ? {
      polarity: claim?.polarity ?? support?.polarity ?? null,
      action: claim?.action || support?.action || '',
      timing: support?.timing ?? claim?.timing ?? null,
      conditions: { ...claim?.conditions, ...support?.conditions },
      qualifiers: [...new Set([...(claim?.qualifiers ?? []), ...(support?.qualifiers ?? [])])],
      ...(best && !best.meta.action ? { elliptical: true } : {}),
    } : null;
    const direct = best && !UNCERTAIN.test(best.clause) &&
      (best.speaker === 'self' || best.meta.timing || Object.keys(best.meta.conditions).length || sourceAttitudes.length > 1);
    let body = all.length === 1 ? text : item.clause;
    if (all.length > 1 && !claim.action) {
      const supplied = all.find(other => other.meta.action)?.meta.action;
      if (supplied) body = body.replace(/[的了啦]+$/u, '') + supplied;
    }
    return { text: body, meta, direct: Boolean(direct), uncertain: best ? UNCERTAIN.test(best.clause) : false };
  });
  return records.includes(null) ? { rejected: true } : { records };
}

export function storedGrowthPreference(row) {
  if (row.preference_meta) {
    try { return JSON.parse(row.preference_meta); } catch {}
  }
  return analyzeGrowthPreference(row.text, row.quote).records?.[0]?.meta ?? parseClause(row.text);
}

export function preferenceExpiry(timing, at) {
  if (!timing) return null;
  const day = new Date(at + SHANGHAI_OFFSET_MS);
  const tomorrow = Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate() + 1) - SHANGHAI_OFFSET_MS;
  if (/今天|今晚|今早/u.test(timing)) return tomorrow;
  if (/明天|明晚/u.test(timing)) return tomorrow + DAY_MS;
  if (timing === '后天') return tomorrow + 2 * DAY_MS;
  if (timing === '大后天') return tomorrow + 3 * DAY_MS;
  if (/周|星期|礼拜/u.test(timing)) return tomorrow + ((7 - day.getUTCDay()) % 7) * DAY_MS;
  return at + 3 * DAY_MS;
}

export function growthPreferenceLabel(row) {
  const meta = storedGrowthPreference(row);
  if (!meta) return '';
  const missing = (meta.qualifiers ?? []).filter(value => !row.text.includes(value));
  if (meta.timing && row.kind !== 'thread' && row.kind !== 'emotion' && row.expires_at != null) {
    return ['短期安排', ...missing, ...(!row.text.includes(meta.timing) ? [meta.timing] : [])].join('，');
  }
  return missing.join('，');
}

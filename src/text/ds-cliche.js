/**
 * DeepSeek / RP "鱼八股" 句式与 AI 味检测器（纯函数，无副作用）。
 * 覆盖四类典型结构惯性及两类离线监测：
 * 1. judge     — 场外评委腔（评价对方“这句话稳/轻/重/平/接得漂亮”）
 * 2. ledger    — 盖章存档/认账腔（“这话我记下了/收下了/留着”“行，我认”“认得实”）
 * 3. ceo       — 冷面极简霸总腔（“睡吧，我守着”“你去，我跟”“我不拦”“你自己掂量”）
 * 4. therapist — 心理医生反问腔（“问别人还是问自己”“这话是ta告诉你的，还是你自己想明白的”）
 */

const CATEGORY_LABELS = {
  judge: '场外评委腔',
  ledger: '盖章认账腔',
  ceo: '冷面霸总极简句',
  therapist: '心理医生反问腔',
  'unprompted-milk-tea': '主动抛奶茶或记账梗',
  'two-sided-critic': '两面平衡评委腔',
};

const ledgerGimmick = /奶茶|记账|抵账|小本本|债主/u;
const RULES = [
  // 1. 场外评委腔
  { category: 'judge', weight: 2, re: /这句话(?:很)?稳|这句话接得?(?:很|挺)?漂亮|这句话我不接|没接你(?:的|那句)/gu },
  { category: 'judge', weight: 2, re: /比(?:之前|刚才)的?都?(?:重|轻|稳|平|沉|强)/gu },
  { category: 'judge', weight: 2, re: /声音没抖[，,、\s]*(?:但|却)?比刚才稳/gu },
  { category: 'judge', weight: 2, re: /说得?比谁都响/gu },
  { category: 'judge', weight: 1, re: /(?:语气|声音|这话|这句|听起来)比[^\s，。！？\n]{1,6}(?:沉|重|稳|轻)/gu },
  { category: 'judge', weight: 1, re: /(?:^|[，,。！？!\n]\s*)(?:很平|很直)(?=[，,。！？!\n]|$)/gu },

  // 2. 盖章存档 / 认账腔
  { category: 'ledger', weight: 2, re: /(?:这话|这句话|你这句话|这个账|这笔账|这事)我(?:记下了|记得了|记住了|留着|收下了|记着)/gu },
  { category: 'ledger', weight: 2, re: /(?:^|[，,。！？!\n]\s*)我(?:记下了|记得了|记住了)(?=[。！!~～\n]|$)/gu },
  { category: 'ledger', weight: 2, re: /(?:^|[，,。！？!\n]\s*)行[，,]\s*我认(?=[。！!，,\n]|$)/gu },
  { category: 'ledger', weight: 2, re: /认下来|认得实|收不回去/gu },
  { category: 'ledger', weight: 1, re: /(?:^|[，,。！？!\n]\s*)(?:认你|认这个)(?=[。！!，,\n]|$)/gu },
  { category: 'ledger', weight: 1, re: /[^\s，。！？\n]{1,6}就是认了/gu },

  // 3. 冷面极简霸总腔
  { category: 'ceo', weight: 2, re: /睡吧[，,]?\s*我守着/gu },
  { category: 'ceo', weight: 2, re: /你去[，,]?\s*我跟/gu },
  { category: 'ceo', weight: 2, re: /(?:^|[，,。！？!\n]\s*)(?:我不拦(?:着)?|我不催你?|不催|回去睡|我跟)(?=[。！!，,\n]|$)/gu },
  { category: 'ceo', weight: 2, re: /你(?:自己)?掂量/gu },

  // 4. 心理医生反问腔
  { category: 'therapist', weight: 2, re: /问别人还是问自己/gu },
  { category: 'therapist', weight: 2, re: /(?:这话|这句)是.{1,8}告诉你的[，,]?\s*还是你自己想明白的/gu },
  { category: 'therapist', weight: 2, re: /什么心思都写[在着].{1,8}上/gu },
  { category: 'unprompted-milk-tea', weight: 2, re: new RegExp(ledgerGimmick, 'gu'), prompted: ledgerGimmick },
  { category: 'two-sided-critic', weight: 2, re: /确实.{4,40}(?:不过|但是|就是).{4,40}|一方面.{2,30}另一方面/gu },
];

function normalize(text) {
  return String(text ?? '').normalize('NFKC').trim();
}

export function detectDsCliche(text, { userInput = '', userText = userInput } = {}) {
  const clean = normalize(text);
  if (!clean) return { hit: false, score: 0, categories: [], matches: [] };
  const inputNorm = normalize(userText);
  const matches = [];
  const seen = new Set();
  const categories = new Set();
  let score = 0;

  for (const rule of RULES) {
    if (rule.prompted?.test(inputNorm)) continue;
    for (const m of clean.matchAll(rule.re)) {
      const matched = m[0].replace(/^[，,。！？!\n\s]+/u, '').trim();
      if (!matched) continue;
      // Ignore direct quote/echo of something the user themselves just typed.
      if (inputNorm && inputNorm.includes(matched)) continue;
      const key = `${rule.category}:${matched}`;
      if (seen.has(key)) continue;
      seen.add(key);
      categories.add(rule.category);
      score += rule.weight;
      matches.push({
        category: rule.category,
        label: CATEGORY_LABELS[rule.category] ?? rule.category,
        text: matched,
      });
    }
  }

  return {
    hit: matches.length > 0,
    score,
    categories: [...categories],
    matches,
  };
}

export function summarizeDsCliche(items = []) {
  const total = items.length;
  const byCategory = Object.fromEntries(Object.keys(CATEGORY_LABELS).map(category => [category, 0]));
  const phraseCounts = new Map();
  const hits = [];

  for (const item of items) {
    const text = typeof item === 'string' ? item : (item?.output ?? item?.reply ?? item?.text ?? '');
    const userInput = typeof item === 'string' ? '' : (item?.input ?? item?.userInput ?? item?.userText ?? '');
    const audit = detectDsCliche(text, { userInput });
    if (!audit.hit) continue;
    hits.push({
      id: item?.scenario ?? item?.id ?? null,
      label: item?.label ?? '',
      output: text,
      ...audit,
    });
    for (const cat of audit.categories) {
      byCategory[cat] = (byCategory[cat] ?? 0) + 1;
    }
    for (const m of audit.matches) {
      phraseCounts.set(m.text, (phraseCounts.get(m.text) ?? 0) + 1);
    }
  }

  const topPhrases = [...phraseCounts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 15)
    .map(([phrase, count]) => ({ phrase, count }));

  return {
    total,
    hitCount: hits.length,
    hitRate: total ? Number((hits.length / total * 100).toFixed(1)) : 0,
    byCategory: Object.fromEntries(
      Object.entries(byCategory).map(([k, count]) => [k, { label: CATEGORY_LABELS[k], count }])
    ),
    topPhrases,
    hits,
  };
}

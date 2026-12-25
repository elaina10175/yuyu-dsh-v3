// 判断口吻（meta）判定：模型偶尔把自己「该怎么回」的判断当成正文写出来。
//
// 历史事故（2026-11-11 00:06，群 10000000002）：
//   正文「主人骂了句 "nm"，应该是骂食堂阿姨用生姜冒充鸡腿…我接着调侃就行，一句话。」
// 这不是她想说的话，而是 reasoning 被压缩改写后漏出来的判断。三道旧防线全没拦住：
//   ① final-reply.js 的 thinking-leak 只判 reasoning 整句**原样出现**，改写过就放行（实测重合 0.34）；
//   ② text-dispatcher.js 的 NARRATION_LINE 是硬编码的 5 个固定句式，换个说法就绕开；
//   ③ guardReplies 逐行 filter，只要还剩一行不像旁白就整条保留。
//
// 所以这里不再维护「见过哪些说法」的清单，而是判**结构**：
//   A. 把「我该怎么回」写进正文：说话动作（调侃/接梗/接住…）+ 计划词（就行/即可/就好…），
//      并且带有「一句话 / 群聊」或者以「我|先|接着|应该」起头。
//   B. 以第三方为主语、描述他们正在说什么：「群友在聊…」「主人在说…」，短句、且不是在问对方。
// 命中即视为内部说明，不是要发出去的内容。
const SPEECH_ACT=/(?:调侃|接梗|接住|接话|附和|顺着(?:说|接)|回一句|应一句|反问)/u;
const PLAN_WORD=/(?:就行|即可|就好|就够了|最合适|比较合适|比较自然|更自然|比较妥当)/u;
const PLAN_PREFIX=/^(?:我|我们|先|接着|然后|应该|可以|最好|干脆)/u;

const THIRD_PARTY_REPORT=/^(?:群友|群里的|对方|那个人|某人)/u;
const THIRD_PARTY=/^(?:群友|群里的|群里|对方|大伙|大家|楼上|楼下|那个人|某人|主人|他|她)/u;
const THEY_SAY=/(?:在说|在聊|在讲|在讨论|在吐槽|在问|在分享|在@|分享了|提到了?|说的是|骂了|发了个|问的是)/u;
const CONVERSATIONAL_TONE=/[你您?？吗呢呀啦吧哈啊嘛哦噢什么哪谁咋怎]/u;

// meta 句都是短句。太长的多半是正常回复，宁可放过也不误伤。
const META_MAX=120;
const META_SHORT=50;

const ENGLISH_ANALYSIS = /^(?:(?:the\s+)?(?:group(?:\s+chat)?|(?:latest|current|last|user(?:'s)?)\s+message|user|master|speaker)\s+(?:is\s+(?:talking|discussing|asking|saying|joking|continuing|referring)|asked|said|means|seems|@['’]?d)|(?:this|it)\s+(?:seems|sounds|looks)\s+like\s+(?:a|the|they|someone)\b)/iu;
const ENGLISH_REPLY_PLAN = /(?:^|[.!?。！？\n—])\s*(?:so\s+)?(?:i|we)(?:\s+(?:can|could|should|need\s+to|will)|['’]ll)\s+(?:just\s+)?(?:riff\s+on|respond|reply|ask\s+(?:what|for|them)|give\s+(?:a|them)\s+(?:short|casual|brief)|keep\s+(?:it|the\s+(?:reply|response))\s+(?:short|casual|light)|joke\s+about)/iu;
const CHINESE_ANALYSIS = /^(?:(?:主人|用户|对方|群友).{0,12}(?:问|说|在聊|发了)|这(?:条|轮|句)(?:是|还是|只|没有|没)|[^\s]{1,30}\s+这条)/iu;
const CHINESE_REPLY_PLAN = /我(?:可以|应该|就)\s*(?:接一句|回一句|调侃一句|先判断)|(?:简短|简单|自然|轻松)(?:地)?(?:回|接|说)一句(?:就好|就行|即可)|按群聊分寸|(?:没|没有)\s*@\s*我.{0,65}(?:不抢答|不抢话|跳过|不插话|不接|潜水)|与我无关.{0,45}(?:不抢答|不抢话|跳过|不插话)/su;
const EXPLICIT_ANALYSIS = /^[\s>*_#~\x60+-]*(?:\[\s*analysis\s*\]|(?:analysis|reasoning|scratchpad|思考过程|内部分析)[ \t*_~\x60]*[:：])/imu;

export function isMixedReasoningReply(text) {
  const opening = String(text ?? '').trimStart()
    .replace(/^m[0-9a-f]{4,12}[ \t]*\r?\n\s*/iu, '')
    .replace(/^(?:\*\*|__|#+\s+)+/u, '');
  return EXPLICIT_ANALYSIS.test(opening) ||
    ((ENGLISH_ANALYSIS.test(opening) || CHINESE_ANALYSIS.test(opening)) &&
      (ENGLISH_REPLY_PLAN.test(opening) || CHINESE_REPLY_PLAN.test(opening)));
}

export function isMetaLine(line){
  const text=String(line??'').replace(/\s+/gu,' ').trim();
  if(!text)return false;
  if(text.length>META_MAX)return false;
  // A：把「我该怎么回」写成了一句陈述
  if(SPEECH_ACT.test(text)&&PLAN_WORD.test(text)&&(/一句话/u.test(text)||/群聊/u.test(text)||PLAN_PREFIX.test(text)))return true;
  // B：以第三方主语做旁白报告（排除问句与带对话语气词的正常口语）
  if(text.length<=META_SHORT&&THEY_SAY.test(text)&&!CONVERSATIONAL_TONE.test(text)&&
    (THIRD_PARTY_REPORT.test(text)||(THIRD_PARTY.test(text)&&/在@|骂了/u.test(text))))return true;
  return false;
}

// 逐行剥掉 meta 句；剥完为空说明整条都是内部判断。
export function stripMetaLines(text){
  return String(text??'')
    .split(/\n+/u)
    .map(line=>line.trim())
    .filter(line=>line&&!isMetaLine(line))
    .join('\n');
}

import { isSecretText } from '../core/policy.js';
import { redactDiagnostic } from '../text/redact.js';

const hour = 3_600_000;
const day = 24 * hour;
const offset = 8 * hour;
const moods = {
  松弛平静: '平稳松弛的日常语气，随口接话，该认真时认真',
  有点困: '懒懒的，回复更短，有点犯困但不会冷淡',
  心情不错: '语气轻快一点，顺口多接半句，状态挺好',
  有点得意: '带点藏不住的小得意，被夸了更顺毛',
  小别扭: '略微带点小别扭，不怎么想顺着说，但没真生气',
  有点烦: '耐心略短，遇到瞎折腾不太想搭理，语气直一点',
  有点累: '话少省字，不想费劲解释，更想安静待着',
};
const emotions = [
  [/得意/gu, '有点得意'],
  [/犯困|困倦|困(?!难|惑|扰|境|住|于|顿)/gu, '有点困'],
  [/疲惫|劳累|难受|(?<![积连拖受牵劳])累(?!计|赘|积)/gu, '有点累'],
  [/别扭|委屈|失落|无奈|纠结|紧张|心软|心慌|发慌|(?<=有点)慌/gu, '小别扭'],
  [/(?<!麻)烦(?!请|劳|琐|人)|郁闷|无语|生气(?!勃勃)|气恼|(?<=有点)气|生闷气|气鼓鼓/gu, '有点烦'],
  [/开心|高兴|期待|感动|满足|心暖|心里暖|暖暖|有点暖|挺暖|暖乎|顺心|愉悦|快乐|乐意|乐坏|偷着乐|欣慰|心情不错/gu, '心情不错'],
  [/放松|舒服|安心|轻松|自在|平静|松弛/gu, '松弛平静'],
];

const otherFeelings = /吃小?醋|难过|伤心|担心|心疼|害羞|哭笑不得/gu;
const negated = /(?:不|没(?:有)?|别|无|并非|算不上|一点也不)\s*(?:太|怎么|那么|很|再|觉得|感到)?\s*$/u;
const ambiguous = /^(?:满足|舒服|轻松)$/u;
const personalState = /^(?:(?:我|羽羽|自己|心里|心情|身体|今天|现在|此刻|刚才|有点|很|挺|真|好|太|觉得|感到|感觉|变得|更|格外|特别|还|蛮|也|了)\s*)*$/u;

function ownFeelings(text) {
  return String(text ?? '').split(/[，,。！？；;\n]/u).map(part => part.trim())
    .filter(part => !/^(?:主人|群友|对方|大家|别人|他|她)(?:说|觉得|好像|有点|很|挺|好|今天|刚|在)/u.test(part));
}

function hasFeeling(parts, pattern) {
  return parts.some(part => [...part.matchAll(pattern)].some(match => {
    const before = part.slice(0, match.index);
    const after = part.slice(match.index + match[0].length);
    return !negated.test(before) && (!ambiguous.test(match[0]) ||
      personalState.test(before) && !/^(?:条件|需求|要求|标准|任务)/u.test(after));
  }));
}

export function moodFromEmotion(text) {
  const parts = ownFeelings(text);
  return emotions.find(([pattern]) => hasFeeling(parts, pattern))?.[1] ?? null;
}

export function isSelfEmotion(text) {
  return Boolean(moodFromEmotion(text) || hasFeeling(ownFeelings(text), otherFeelings));
}

export function baselineMood(now = Date.now()) {
  const localHour = ((now + offset) % day) / hour;
  const name = localHour >= 23.5 || localHour < 6.5 ? '有点困' : '松弛平静';
  return { name, hint: moods[name], reason: '' };
}

const events = {
  'master-warm': ['心情不错', 0.8, 2.5],
  'master-praise': ['有点得意', 0.9, 2.5],
  'chat-engaged': ['心情不错', 0.5, 1.5],
  'hostile-insult': ['有点烦', 0.8, 1],
  'self-emotion': [null, 0.75, 2],
};

export function moodEventFor(event, { isMaster, sourceIsRevoked } = {}) {
  if (event.kind !== 'text' || event.isQuote || event.quotedSourceId || event.quotedSenderId || event.quoteToSelf ||
      event.forwarded || event.isForwarded || event.isForward || event.isSelf ||
      (event.chatType === 'private' && event.senderId && event.senderId !== event.chatId) || event.origin === 'proactive' ||
      event.revoked || event.isRevoked || sourceIsRevoked?.(event.eventId)) return null;
  const text = String(event.text ?? '').trim().replace(/^@羽羽\s*/u, '羽羽');
  if (/[“”「」『』"'‘’]|转述|转发|听说|他说|她说|说[:：]|别说了|不聊了|静静|闭嘴|别吵/u.test(text)) return null;
  const directed = event.chatType === 'private' || event.mentionedSelf || event.directed || /^羽羽/u.test(text);
  if (!directed) return null;
  const line = text.replace(/\s+/gu, '').replace(/[！!。呀啦吧啊~～]+$/u, '');
  if (/^(?:羽羽[，,]?)?(?:你|羽羽)[，,]?(?:真是|真|好|太|怎么这么|就是个|是个)?(?:烦(?:人|死了)?|有病|神经病|笨蛋|蠢货|废物|离谱|讨厌|没用|滚开)(?:了)?$/u.test(line)) {
    return { kind: 'hostile-insult', reason: '刚被怼了一句' };
  }
  if (!isMaster) return null;
  if (/^(?:羽羽[，,]?)?(?:你|羽羽)[，,]?(?:做得|干得)?(?:太|真|好|很|超)?(?:棒|厉害|可爱|真好)(?:了)?$|^夸夸你$/u.test(line)) {
    return { kind: 'master-praise', reason: '刚被夸了' };
  }
  if (/^(?:羽羽[，,]?)?(?:(?:你)?辛苦了|抱抱(?:你|羽羽)|给你(?:顺顺毛|抱抱)|摸摸你的?头|关心你)(?:[，,]羽羽)?$/u.test(line)) {
    return { kind: 'master-warm', reason: '刚被关心了一下' };
  }
  return null;
}

function safeReason(value) {
  const reason = String(value ?? '').trim();
  return !isSecretText(reason) && !/[\r\n【】<>@]|https?:|\d{5,}|保密|别告诉/u.test(reason)
    ? [...reason].slice(0, 30).join('') : '';
}

export class MoodState {
  constructor(db, { namespace = '', sourceIsRevoked = () => false } = {}) {
    this.db = db;
    this.namespace = namespace;
    this.sourceIsRevoked = sourceIsRevoked;
    db.exec(`CREATE TABLE IF NOT EXISTS yuyu_mood_state(
      scope_key TEXT PRIMARY KEY, mood TEXT NOT NULL, intensity REAL NOT NULL, reason TEXT NOT NULL,
      source_chat_id TEXT NOT NULL, source_chat_type TEXT NOT NULL, updated_at INTEGER NOT NULL, expires_at INTEGER NOT NULL
    )`);
    if (!db.prepare('PRAGMA table_info(yuyu_mood_state)').all().some(column => column.name === 'source_id')) {
      db.exec('ALTER TABLE yuyu_mood_state ADD COLUMN source_id TEXT');
    }
  }

  key(...parts) { return JSON.stringify([this.namespace, ...parts]); }

  recordEvent({ kind, chatId, chatType, isMaster, reason = '', emotion = reason, sourceId = null, now = Date.now() }) {
    if (!Object.hasOwn(events, kind) || !chatId || !['group', 'private'].includes(chatType) ||
        !Number.isSafeInteger(now) || (sourceId && this.sourceIsRevoked(sourceId))) return false;
    if (kind.startsWith('master-') && isMaster !== true) return false;
    const [defaultMood, intensity, hours] = events[kind];
    const mood = kind === 'self-emotion' ? moodFromEmotion(emotion) : defaultMood;
    if (!mood) return false;
    const local = this.key(chatType, chatId);
    if (sourceId && this.db.prepare('SELECT 1 FROM yuyu_mood_state WHERE scope_key=? AND source_id=?').get(local, sourceId)) return false;
    const shared = this.key('shared');
    const shareable = ['心情不错', '有点得意'].includes(mood) && (chatType === 'group' || isMaster === true);
    const put = this.db.prepare(`INSERT INTO yuyu_mood_state
      (scope_key,mood,intensity,reason,source_chat_id,source_chat_type,updated_at,expires_at,source_id)
      VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(scope_key) DO UPDATE SET mood=excluded.mood,
        intensity=excluded.intensity,reason=excluded.reason,source_chat_id=excluded.source_chat_id,
        source_chat_type=excluded.source_chat_type,updated_at=excluded.updated_at,expires_at=excluded.expires_at,
        source_id=excluded.source_id
      WHERE excluded.updated_at>yuyu_mood_state.updated_at OR
        (excluded.updated_at=yuyu_mood_state.updated_at AND excluded.intensity>yuyu_mood_state.intensity)`);
    const clean = safeReason(reason);
    for (const key of shareable ? [local, shared] : [local]) {
      put.run(key, mood, intensity, key === local ? clean : '', chatId, chatType, now, now + hours * hour, sourceId);
    }
    return true;
  }

  current({ chatId, chatType, isMaster, now = Date.now(), onSource } = {}) {
    const today = Math.floor((now + offset) / day) * day - offset;
    const reset = today + 5 * hour;
    const local = this.key(chatType, chatId);
    const shared = chatType === 'group' || isMaster === true ? this.key('shared') : local;
    const rows = this.db.prepare(`SELECT * FROM yuyu_mood_state WHERE scope_key IN (?,?)
      ORDER BY updated_at DESC,intensity DESC,(scope_key=?) DESC`).all(local, shared, local);
    const row = rows.find(item => item.updated_at <= now && item.expires_at > now &&
      (now < reset || item.updated_at >= reset) && (!item.source_id || !this.sourceIsRevoked(item.source_id)));
    if (!row) return baselineMood(now);
    if (row.source_id) onSource?.(row.source_id);
    return { name: row.mood, hint: moods[row.mood],
      reason: row.source_chat_id === chatId && row.source_chat_type === chatType ? row.reason : '' };
  }

  panelSnapshot({ ownerChatId = null, now = Date.now() } = {}) {
    const today = Math.floor((now + offset) / day) * day - offset;
    const reset = today + 5 * hour;
    const shared = this.key('shared');
    const local = ownerChatId ? this.key('private', ownerChatId) : shared;
    const rows = this.db.prepare(`SELECT * FROM yuyu_mood_state WHERE scope_key IN (?,?)
      ORDER BY updated_at DESC,intensity DESC,(scope_key=?) DESC`).all(local, shared, local);
    const row = rows.find(item => item.updated_at <= now && item.expires_at > now &&
      (now < reset || item.updated_at >= reset) && (!item.source_id || !this.sourceIsRevoked(item.source_id)));
    if (!row) {
      const base = baselineMood(now);
      return { name: base.name, hint: base.hint, reason: '', source: 'baseline', updatedAt: null, expiresAt: null };
    }
    const isOwnerScope = Boolean(ownerChatId && row.scope_key === local && row.source_chat_type === 'private' && row.source_chat_id === ownerChatId);
    const rawReason = isOwnerScope ? row.reason : '';
    const cleanReason = rawReason ? safeReason(redactDiagnostic(rawReason)) : '';
    return {
      name: row.mood,
      hint: moods[row.mood] ?? '',
      reason: cleanReason,
      source: isOwnerScope ? 'owner' : 'shared',
      updatedAt: row.updated_at ?? null,
      expiresAt: row.expires_at ?? null,
    };
  }
}

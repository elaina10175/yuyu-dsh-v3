// 使用 rc.2 公开名称遮蔽默认角色段，保留工具等其他 section。
import { configureCompression } from './compression.js';
import { resolvePersonaIdentity } from './persona-store.js';
import { realpathSync } from 'node:fs';
import path from 'node:path';

const text = value => typeof value === 'string' ? value : '';
const int = value => Number.isInteger(value) && value > 0 ? value : null;

// 说话长度与 emoji 由 persona/style.json 决定，不写死在提示词里。
// dev.79：这里只留「上限」，不再写「一句一行，说完就停」——
// 那句话和群聊口径里删掉的「一句话以内」是同一件事的两份拷贝，叠起来会把人压成应答机。
function styleLine(style) {
  if (!style || typeof style !== 'object') return '';
  const parts = [];
  const { botName, ownerTitle } = resolvePersonaIdentity(style);
  if (style.botName) parts.push(`【你的名字】你叫「${botName}」。`);
  if (style.ownerTitle !== undefined) parts.push(ownerTitle
    ? `【对主人的称呼】称呼主人为「${ownerTitle}」。`
    : '【对主人的称呼】不固定喊「主人」，直接按对方微信备注或自然称呼。');
  const priv = int(style.privateMaxChars), group = int(style.groupMaxChars);
  if (priv || group) parts.push(`【说话长度】私聊最多约 ${priv ?? 180} 字、群聊最多约 ${group ?? 100} 字；这是上限不是任务，日常聊天该短就短、需要展开时按内容来。`);
  if (style.emojiLevel && style.emojiLevel !== '关') parts.push(`颜文字/emoji 可以用（档位：${String(style.emojiLevel).slice(0, 20)}）。`);
  return parts.join('');
}

export function registerPersona(ctx, character, {compressionOwner,workspacePath,isWechatSession,describeSession,personaText,personaStyle,groupConversation=false,extraTools=[],dynamicTools,onDynamicChange}={}) {
  const bundle = character && typeof character === 'object' ? character : {character: text(character)};
  const persona = text(bundle.character);
  if (typeof personaText === 'function') {
    // 每回合冻结一份完整人设快照；工具调用与超时恢复继续读同一份。
    ctx.systemPrompt.section({
      name: 'deployment:persona-prefix', order: 0, interpolate: false,
      text: ({agent}={}) => personaText(agent?.id) || persona,
    });
  } else {
    if (persona) ctx.systemPrompt.section({
      name: 'deployment:persona-prefix', order: 0, text: persona, interpolate: false,
    });
    const voice = text(bundle.voice);
    if (voice) ctx.systemPrompt.section({
      name: 'deployment:persona-voice', order: 9000, text: voice, interpolate: false,
    });
  }
  const extra = typeof personaStyle === 'function'
    ? ({agent}={}) => styleLine(personaStyle(agent?.id))
    : styleLine(bundle.style);
  ctx.systemPrompt.section({
    name: 'deployment:persona-suffix', order: 10200, text: extra, interpolate: false,
  });
  // meow 的 workspace 排除不会隐藏其全局手册；在羽羽域精确遮蔽。
  ctx.systemPrompt.section({name:'meow-memory:guide',order:130,text:'',interpolate:false});
  // meow 会在 workspace 排除检查前注入“外部库未信任”通知。
  // 在公开 pre-step 链的最外层移除它自己标记的贡献，避免通知变成群聊输入。
  ctx.on('agent/pre-step',async (payload,next)=>{
    if(workspacePath&&(groupConversation===true||isWechatSession?.(payload.agent.session.id)===true)){
      const normalize=value=>{const p=realpathSync(path.resolve(value));return process.platform==='win32'?p.toLowerCase():p;};
      if(typeof payload.agent.session.header.cwd!=='string'||normalize(payload.agent.session.header.cwd)!==normalize(workspacePath))throw new Error('羽羽只能在她的专用工作区运行。');
    }
    const decision=await next();
    if(decision?.kind!=='enter')return decision;
    const messages=decision.messages.filter(m=>m.source?.kind!=='plugin:meow-memory');
    return messages.length===decision.messages.length?decision:{...decision,messages};
  },{prepend:true});
  ctx.systemPrompt.context({
    name: 'yuyu:mode', order: 300, required: true, interpolate: false,
    text: ({agent}={})=>describeSession?.(agent?.id)??'当前为羽羽迁移试聊。只有文字对话；微信投递与长期记忆尚未启用。不要声称已发送微信或已永久记住。',
  });
  // 限制继承工具，同时防止作用域内后来注册的工具越过执行检查；支持扩展动态工具热同步。
  configureCompression(ctx,compressionOwner,extraTools,{dynamicTools,onDynamicChange});
}

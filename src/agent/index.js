import { readFileSync } from 'node:fs';
import { registerPersona } from './persona.js';
import {registerMemory} from './memory.js';
import {registerGrowth,registerGroupRelation} from './growth.js';
import {registerReminders} from './reminders.js';
import {registerToolPruner} from './pruner.js';
import {registerGroupConversation} from './group-conversation.js';
import {registerPrivateConversation} from './private-conversation.js';
import { registerWebSearch } from './web-search.js';
import { registerLinkReader } from './link-reader.js';
import { registerBiliRead } from './bili-read.js';
import { registerBiliControl } from './bili-control.js';
import { registerExtensions } from './extensions.js';

const readText=url=>{try{return readFileSync(url,'utf8')}catch{return ''}};
const readStyle=url=>{try{return JSON.parse(readText(url))}catch{return null}};

export const name = 'yuyu-v3-agent';
export const inject = ['systemPrompt', 'tools', 'yuyu'];

// 宿主脚手架（身份句、来源/GUI 说明、MCP 清单、文件指引）对羽羽只是噪音：
// 在羽羽域挂同名空段遮蔽全局段，并关掉每回合的工作目录/权限等 runtime context。
// 她自己的 yuyu:mode / yuyu:memory 已标 required，仍照常送达。
const HOST_SCAFFOLDING=['harness:identity','mcp-resource-servers','ui:deliverable-file-references','harness:source','app:web-surface','computer-use:dsh-cua'];
function trimHostScaffolding(ctx){
  for(const section of HOST_SCAFFOLDING)ctx.systemPrompt.section({name:section,order:0,text:'',interpolate:false});
  if(typeof ctx.systemPrompt.suppressRuntimeContext==='function')ctx.systemPrompt.suppressRuntimeContext();
}

export function apply(ctx,config={}) {
  const character = readText(new URL('../../persona/character.md', import.meta.url));
  const voice = readText(new URL('../../persona/voice.md', import.meta.url));
  const style = readStyle(new URL('../../persona/style.json', import.meta.url));
  const extraTools=[];
  if(config.groupConversation===true&&typeof ctx.yuyu.groupAction==='function')extraTools.push(...registerGroupConversation(ctx));
  if(config.privateConversation===true&&typeof ctx.yuyu.privateAction==='function')extraTools.push(...registerPrivateConversation(ctx));
  if(ctx.yuyu.memoryEnabled&&config.memoryTools!==false)extraTools.push(...registerMemory(ctx));
  const growthToolsEnabled=ctx.yuyu.growthToolsEnabled===undefined
    ?(ctx.yuyu.growthEnabled!==false)
    :ctx.yuyu.growthToolsEnabled===true;
  if(ctx.yuyu.growthEnabled!==false&&typeof ctx.yuyu.growthForSession==='function'){
    extraTools.push(...registerGrowth(ctx,{...config,registerTools:growthToolsEnabled}));
  }else if(config.groupConversation===true&&typeof ctx.yuyu.groupRelation==='function'&&ctx.yuyu.growthToolsEnabled!==false){
    extraTools.push(...registerGroupRelation(ctx));
  }
  if(config.groupConversation!==true&&typeof ctx.yuyu.ownerReminderContext==='function')extraTools.push(...registerReminders(ctx));
  if(typeof ctx.yuyu.webSearchConfig==='function')extraTools.push(...registerWebSearch(ctx,config),...registerLinkReader(ctx,config));
  if(typeof ctx.yuyu.readBiliNotes==='function')extraTools.push(...registerBiliRead(ctx,config));
  if(config.groupConversation!==true&&typeof ctx.yuyu.controlBili==='function')extraTools.push(...registerBiliControl(ctx));
  const extBridge=registerExtensions(ctx,config);
  const personaText=typeof ctx.yuyu.personaText==='function'?id=>ctx.yuyu.personaText(id):undefined;
  const personaStyle=typeof ctx.yuyu.personaStyle==='function'?id=>ctx.yuyu.personaStyle(id):undefined;
  registerPersona(ctx, {character, voice, style}, {...config,extraTools,dynamicTools:extBridge.dynamicTools,onDynamicChange:extBridge.onDynamicChange,
    workspacePath:ctx.yuyu.workspacePath,isWechatSession:id=>ctx.yuyu.isWechatSession?.(id),personaText,personaStyle,describeSession:id=>ctx.yuyu.describeSession(id)});
  registerToolPruner(ctx);
  trimHostScaffolding(ctx);
}

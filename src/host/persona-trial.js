import { redactDiagnostic } from '../text/redact.js';
import { streamDshText } from './dsh-models.js';

export const TRIAL_PRESETS = Object.freeze([
  ['owner-daily','wechat-private','主人日常闲聊','今天散步看到一只很像面包的小狗。'],
  ['group-banter','wechat-group','群聊调侃接话','谁又把周一偷偷加长了？'],
  ['owner-low','wechat-private','主人低落倾诉','今天没做好，心里有点难过。'],
  ['desktop-chat','desktop-private','桌宠气泡互动','来陪我休息一小会儿吧。'],
  ['work-assist','work-private','工作模式协作','帮我列三步检查发布包的办法。'],
  ['bili-public','wechat-group','B 站公开评论互动','这期视频的转场是怎么想出来的？'],
].map(([id,scene,label,input])=>Object.freeze({id,scene,label,input})));

export async function runPersonaTrial({ctx,personaStore,personaService,presetId,scene,input,draft,provider,model,signal}) {
  const preset=TRIAL_PRESETS.find(p=>p.id===presetId);
  if(!preset || (scene!==undefined && scene!==preset.scene)) throw new Error('试聊场景无效');
  scene=preset.scene;
  input=input??preset.input;
  if(typeof input!=='string'||!input.trim()||input.length>4000 ||
    [provider,model].some(v=>v!==undefined && (typeof v!=='string'||v.length>256))) throw new Error('试聊参数无效');
  // 只取发布层，绕过回合、高光、会话、记忆和用量服务。两份材料在第一轮异步调用前冻结。
  const store=personaStore??personaService?.store;
  const current=store.snapshot(scene);
  const candidate=draft==null?null:store.snapshot(scene,{draft});
  const isolated={get:key=>key==='llm' ? ctx.llm??ctx.get?.('llm') :
    key==='agentDefaultModel' ? ctx.agentDefaultModel??ctx.get?.(key) : null};
  const aborted={ok:false,text:'',ms:0,route:null,error:'aborted'};
  const generate=async snap=>{
    if(signal?.aborted)return aborted;
    const system=[snap.text,'当前为隔离试聊。只回答本条消息，不使用工具、真实记忆或主人私聊高光。',
      presetId==='bili-public'?'模拟 B 站公开评论，严禁使用主人私聊记忆或透露私人关系。':preset.label,
      '表达风格 '+JSON.stringify(snap.style)].join('\n\n');
    const {ok,text,ms,route,error}=await streamDshText(isolated,{provider,model,system,userText:input,signal,maxTokens:600,recordUsage:false});
    return {ok,text,ms,route,error:error==null?null:redactDiagnostic(String(error)).slice(0,160)};
  };
  const result=await generate(current);
  const comparison=!candidate?null:signal?.aborted?aborted:await generate(candidate);
  return {ok:true,presetId,scene,input,current:result,draft:comparison};
}

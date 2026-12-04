import { hostImport } from '../../scripts/lib/paths.mjs';
const {LlmAdapter}=await hostImport('@deepseek-ai/dsh-llm');
export const inject=['llm','tools'];
export const requests=[];
export let toolRuns=0;
export const webRoutes=[];
export const groupHarness={};
class FixtureAdapter extends LlmAdapter {
  async listModels(){return[{id:'fixture',name:'fixture'}];}
  async resolveModel(provider,model){return{provider,id:model,name:model,contextWindow:100000,maxOutputTokens:4096};}
  async *stream(options){
    requests.push({sessionId:options.sessionId,messages:structuredClone(options.messages),tools:options.tools?.map(t=>t.name)});
    const latest=[...options.messages].reverse().find(m=>m.role==='user'&&m.source?.kind==='user');
    const text=latest?.content.filter(b=>b.type==='text').map(b=>b.text).join('')??'empty';
    if(process.env.YUYU_FIXTURE_UPSTREAM){
      const messages=options.messages.filter(m=>['user','assistant'].includes(m.role)).map(m=>({role:m.role,content:m.content.filter(b=>b.type==='text').map(b=>b.text).join('\n')})).filter(m=>m.content);
      const response=await fetch(process.env.YUYU_FIXTURE_UPSTREAM+'/v1/messages',{method:'POST',headers:{'content-type':'application/json','anthropic-version':'2023-06-01'},
        body:JSON.stringify({model:'fixture',max_tokens:256,stream:false,messages}),signal:options.signal});
      if(!response.ok)throw new Error('fixture upstream HTTP '+response.status);
      await response.json();
    }
    const sinceUser=options.messages.slice(options.messages.indexOf(latest)+1);
    const groupCommand=text.includes('fixture-group-retry')&&latest.source.rpcId.endsWith(':group-tool-retry')?'send':
      ['send','dive','wait','skip','recall'].find(command=>text.includes('fixture-group-'+command));
    const groupResults=sinceUser.filter(m=>m.role==='tool');
    if(groupCommand&&(!groupResults.length||['wait','recall'].includes(groupCommand)&&groupResults.length===1)){
      const action=groupResults.length?'send':groupCommand;
      yield {type:'text-delta',index:0,text:'fixture-intermediate-do-not-send'};
      yield {type:'tool-call-delta',index:1,id:'fixture-group-'+action,name:'yuyu_group_'+action,
        argumentsDelta:JSON.stringify(action==='send'?{text:'群里见～'}:action==='wait'?{seconds:2}:action==='recall'?{query:'群消息'}:{})};
      yield {type:'finish',reason:{kind:'tool-calls'}};
      return;
    }
    const toolPath=text.includes('tool-path')&&!sinceUser.some(m=>m.role==='tool');
    yield {type:'reasoning-delta',index:0,text:'fixture-reasoning-do-not-send'};
    if(toolPath){
      yield {type:'text-delta',index:1,text:'fixture-intermediate-do-not-send'};
      yield {type:'tool-call-delta',index:2,id:'fixture-tool',name:text.includes('memory-tool-path')?'yuyu_memory_search':'fixture_tool',argumentsDelta:text.includes('memory-tool-path')?'{"query":"蓝鲸"}':'{}'};
      yield {type:'finish',reason:{kind:'tool-calls'}};
    }else{
      const leak = text.includes('fixture-thinking-leak-twice') ||
        (text.includes('fixture-thinking-leak-once') && !latest.source.rpcId.endsWith(':r1'));
      yield {type:'text-delta',index:1,text:leak?'fixture-reasoning-do-not-send':'最终回复：'+text};
      yield {type:'finish',reason:{kind:'stop'}};
    }
  }
}
export function apply(ctx){
  ctx.llm.registerAdapter(['yuyu-fixture'],new FixtureAdapter());
  ctx.tools.register({name:'fixture_tool',description:'仅用于 P0 离线宿主验证',parameters:{type:'object',properties:{},additionalProperties:false},
    output:{schema:{type:'string'},render:(_args,value)=>[{type:'text',text:String(value)}]},execute(){toolRuns++;return'fixture-tool-result';}});
  // 文字测试明确拒绝附件；其余服务使用真实宿主实现。
  ctx.provide('fileUploads',{
    registerAgentResolver(){return()=>{};},
    retirePrompt(){},
    resolve(){throw new Error('文字 fixture 不接受文件上传');},
    bindPrompt(_agent,ids){if(ids.length)throw new Error('文字 fixture 不接受上传引用');return{commit(){},[Symbol.dispose](){}};},
  });
  ctx.provide('webServer',{register(route){webRoutes.push(route);return()=>{const index=webRoutes.indexOf(route);if(index>=0)webRoutes.splice(index,1);};}});
}

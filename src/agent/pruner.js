// 工具结果裁剪：模型只能付钱读一遍，所以超长 tool/result 只留头尾，中间压成一行标记。
// 与 billion-context 的会话压缩是两层：这里只动单条工具结果的正文，不改历史结构，
// 所以回放（replay）仍然安全——裁剪是宿主追加的可核对事件，不是静默改写。
const DEFAULT={thresholdChars:2000,headChars:1400,tailChars:300};
export const TOOL_PRUNE_DEFAULTS=Object.freeze({...DEFAULT});

// 宿主开关关掉时什么都不做；没装裁剪插件（或版本不支持）时也安静跳过。
export function registerToolPruner(ctx){
  ctx.on('agent/pre-step',async(payload,next)=>{
    const agent=payload?.agent;
    if(agent?.session&&ctx.yuyu?.toolPruneEnabled===true){
      try{ctx.get?.('toolResultPruner')?.pruneSession(agent.session);}
      catch(error){console.error('[yuyu] tool result prune failed',error?.message??error);}
    }
    return next();
  },{prepend:true});
}

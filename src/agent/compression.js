export const COMPRESSION_TOOLS=['compress','decompress','search_context','acp_status','acp_cache'];

function listObservedToolNames(tools) {
  if(!tools)return[];
  if(typeof tools.getAll==='function'){
    try{
      const all=tools.getAll();
      if(Array.isArray(all))return all.map(t=>typeof t==='string'?t:t?.name).filter(n=>typeof n==='string'&&n);
    }catch{}
  }
  if(typeof tools.visible==='function'){
    try{
      const visible=tools.visible();
      if(visible instanceof Map)return[...visible.keys()].filter(n=>typeof n==='string'&&n);
      if(Array.isArray(visible))return visible.map(t=>typeof t==='string'?t:t?.name).filter(n=>typeof n==='string'&&n);
      if(visible&&typeof visible[Symbol.iterator]==='function'){
        return[...visible].map(t=>typeof t==='string'?t:t?.name).filter(n=>typeof n==='string'&&n);
      }
    }catch{}
  }
  if(typeof tools.schemas==='function'){
    try{
      const list=tools.schemas();
      if(Array.isArray(list))return list.map(t=>typeof t==='string'?t:t?.name).filter(n=>typeof n==='string'&&n);
    }catch{}
  }
  return[];
}

export function configureCompression(ctx,owner,extraTools=[],{dynamicTools,onDynamicChange}={}) {
  if(owner!=null&&owner!=='billion-context')throw new Error('不支持的压缩负责人');

  let original,unregister,unrestrict,previousNames,syncing=false,pendingSync=false,skipRunCode=false;
  const observedTools=new Set();
  const currentExtras=()=>{
    const dyn=typeof dynamicTools==='function'?dynamicTools():[];
    if(!dyn?.length)return extraTools;
    return [...new Set([...extraTools,...dyn])];
  };
  function synchronize() {
    if(syncing){pendingSync=true;return;}
    syncing=true;
    try{
      do{
        pendingSync=false;
        // The preset can mount before the compression provider has finished booting.
        // Keep text and scoped memory available while its tool set is incomplete.
        const ready=owner==='billion-context'&&COMPRESSION_TOOLS.every(name=>ctx.tools.get(name));
        const nextOriginal=ready?ctx.tools.get('decompress'):undefined;
        if(nextOriginal!==original){
          unregister?.();
          original=nextOriginal;
          unregister=original?registerDecompress(ctx,original):undefined;
        }
        const allowed=original?COMPRESSION_TOOLS:[];
        const extras=currentExtras();
        // A preset's registrations are inherited by its agents. An allow mask
        // would hide its own memory/extension tools, which cannot be named as global tools.
        if(extras.length)for(const name of listObservedToolNames(ctx.tools))observedTools.add(name);
        const denied=extras.length
          ?[...observedTools].filter(name=>!allowed.includes(name)&&!extras.includes(name)&&!(skipRunCode&&name==='run_code')).sort()
          :null;
        let effectiveMask=denied?{deny:denied}:{allow:allowed};
        let names=JSON.stringify(effectiveMask);
        if(names!==previousNames){
          let next;
          try{
            next=ctx.tools.restrict(effectiveMask);
          }catch(error){
            // DSH 0.3.0 forbids naming reserved PTC entry `run_code` inside tools.restrict().
            if(denied&&denied.includes('run_code')&&/run_code/i.test(String(error?.message??''))){
              skipRunCode=true;
              effectiveMask={deny:denied.filter(n=>n!=='run_code')};
              names=JSON.stringify(effectiveMask);
              if(names===previousNames)continue;
              next=ctx.tools.restrict(effectiveMask);
            }else{
              throw error;
            }
          }
          unrestrict?.();
          unrestrict=next;
          previousNames=names;
        }
      }while(pendingSync);
    }finally{syncing=false;pendingSync=false;}
  }

  ctx.tools.guard(exec=>{
    if(ctx.yuyu?.isProactiveTurn?.(exec.agent?.id))return'当前为主动触发的纯文本输出回合，禁止调用工具，请直接输出正文或 [SKIP]。';
    if(currentExtras().includes(exec.name))return;
    if(!original||!COMPRESSION_TOOLS.includes(exec.name))return'羽羽仅开放当前会话中已就绪的工具。';
    const args=exec.arguments??{};
    if(['toFile','imageRef','conversationId','sessionId'].some(key=>Object.hasOwn(args,key))){
      return'压缩身份由宿主绑定，禁止文件导出和跨会话参数。';
    }
  });
  synchronize();
  const off=ctx.on('tools/change',synchronize);
  const offDynamic=typeof onDynamicChange==='function'?onDynamicChange(synchronize):null;
  ctx.effect(()=>()=>{
    off?.();
    offDynamic?.();
    unregister?.();
    unrestrict?.();
  },'羽羽工具范围');
}

function registerDecompress(ctx,original) {
  return ctx.tools.register({
    ...original,
    description:'在当前会话中恢复指定压缩块。blockId 是当前会话的块标识；full=true 恢复到原始消息。',
    parameters:{
      type:'object',properties:{blockId:{type:'string'},full:{type:'boolean'}},
      required:['blockId'],additionalProperties:false,
    },
    execute(args,exec){return original.execute(args,exec);},
  });
}

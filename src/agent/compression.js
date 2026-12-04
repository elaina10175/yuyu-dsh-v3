export const COMPRESSION_TOOLS=['compress','decompress','search_context','acp_status','acp_cache'];

export function configureCompression(ctx,owner,extraTools=[]) {
  if(owner!=null&&owner!=='billion-context')throw new Error('不支持的压缩负责人');

  let original,unregister,unrestrict,previousNames,syncing=false;
  const observedTools=new Set();
  function synchronize() {
    if(syncing)return;
    syncing=true;
    try{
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
      // A preset's registrations are inherited by its agents. An allow mask
      // would hide its own memory tools, which cannot be named as global tools.
      if(extraTools.length)for(const tool of ctx.tools.schemas())observedTools.add(tool.name);
      const denied=extraTools.length
        ?[...observedTools].filter(name=>!allowed.includes(name)&&!extraTools.includes(name)).sort()
        :null;
      const names=JSON.stringify(denied??allowed);
      if(names!==previousNames){
        const next=ctx.tools.restrict(denied?{deny:denied}:{allow:allowed});
        unrestrict?.();
        unrestrict=next;
        previousNames=names;
      }
    }finally{syncing=false;}
  }

  ctx.tools.guard(exec=>{
    if(ctx.yuyu?.isProactiveTurn?.(exec.agent?.id))return'当前为主动触发的纯文本输出回合，禁止调用工具，请直接输出正文或 [SKIP]。';
    if(extraTools.includes(exec.name))return;
    if(!original||!COMPRESSION_TOOLS.includes(exec.name))return'羽羽仅开放当前会话中已就绪的工具。';
    const args=exec.arguments??{};
    if(['toFile','imageRef','conversationId','sessionId'].some(key=>Object.hasOwn(args,key))){
      return'压缩身份由宿主绑定，禁止文件导出和跨会话参数。';
    }
  });
  synchronize();
  const off=ctx.on('tools/change',synchronize);
  ctx.effect(()=>()=>{
    off();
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

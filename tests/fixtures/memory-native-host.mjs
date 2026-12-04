let memory;
export const inject=['workspaceRegistry'];
export function attachMemory(value){memory=value;}
export async function apply(ctx,config){
 const workspace=await ctx.workspaceRegistry.create(config.workspacePath,'羽羽');
 ctx.provide('yuyu',{workspaceId:workspace.id,workspacePath:workspace.path,memoryEnabled:true,
  describeSession(){return'当前为授权私聊，长期记忆已启用。';},
  memoryContext(id){return memory?.context(id)??'';},memoryForSession(id){return memory.forSession(id);}});
}

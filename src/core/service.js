import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { PersonaService } from '../agent/persona-service.js';
import { openMemoryEngine } from '../memory/engine.js';
import { SelfGrowth, startSelfReflection } from '../memory/self-growth.js';

export const CORE_SERVICE='yuyu.core.v1';
export const SURFCORE_MEMORY_SERVICE='surfcore.yuyu.memory.v1';

export async function createCore(ctx,{dataDir,config,localPersonaDir,persona,index=true}){
  await mkdir(dataDir,{recursive:true});
  const surfcore=()=>ctx.get?.('surfcore.yuyu.v1')??null;
  if(!persona&&localPersonaDir){
    persona=new PersonaService({service:surfcore,localDir:localPersonaDir,cacheDir:path.join(dataDir,'persona-snapshots')});
    persona.initialize();
  }
  const backend=config?.memoryBackend??'legacy';
  let memory;
  if(config?.memoryEnabled===true){
    const options={config,index,profileFile:ctx.dshHomePath?.('surfcore','embedding-packs','cloud','config.json'),embeddingService:surfcore};
    if(backend==='surfcore'){
      const provider=ctx.get?.(SURFCORE_MEMORY_SERVICE);
      if(provider?.version!==1)throw new Error('SurfCore 记忆服务未加载，请加载支持羽羽的 SurfCore 后重启 DSH');
      memory=await provider.open({legacyDirectory:dataDir,openEngine:openMemoryEngine,...options});
    }else if(backend==='legacy')memory=await openMemoryEngine({directory:dataDir,...options});
    else throw new Error('未知羽羽记忆服务');
  }
  const lifetime = new AbortController();
  const selfGrowth = memory?.store ? new SelfGrowth(memory.store, { enabled: () => config?.memoryGrowthEnabled !== false }) : null;
  if (selfGrowth) {
    memory.dialogue.onSelfExchange = value => {
      try{selfGrowth.capture(value);}catch{ctx.logger?.warn('羽羽本轮成长经历保存失败');}
    };
    if(persona)persona.selfGrowthContext = () => selfGrowth.context();
    startSelfReflection(ctx, selfGrowth, lifetime.signal);
  }
  let stopping;
  return {
    protocolVersion:1,persona,...memory,selfGrowth,memoryBackend:memory?backend:null,
    dialogue:backend==='surfcore'?memory?.dialogue:null,
    wechatShareArchive:memory?.dialogue,
    setInvalidationListener(listener){memory?.setInvalidationListener(listener);},
    updateWechatPolicy(next){memory?.updateWechatPolicy(next);},
    growthFor(value){return value?.memoryGrowthEnabled===false?null:memory?.growth;},
    status(){
      return {protocolVersion:1,state:stopping?'stopping':'ready',characterId:'yuyu',persona:persona?.status()??null,
        memoryEnabled:Boolean(memory),memoryBackend:memory?backend:null,policyRevision:memory?.policy.revision??'policy-1:0',
        narrative:stopping?null:memory?.narrativeState?.()??null,indexer:stopping?null:memory?.indexer?.status()??null};
    },
    stop(){lifetime.abort();return stopping??=memory?.stop()??Promise.resolve();}
  };
}

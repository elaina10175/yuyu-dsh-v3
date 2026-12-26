import { mkdir } from 'node:fs/promises';
import { existsSync,readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { PersonaStore } from '../agent/persona-store.js';
import { createWorkStore } from '../memory/work-store.js';
import path from 'node:path';
import { PersonaService } from '../agent/persona-service.js';
import { parseMemoryCommand } from './policy.js';
import { openMemoryEngine } from '../memory/engine.js';
import { SelfGrowth, startSelfReflection } from '../memory/self-growth.js';

export const CORE_SERVICE='yuyu.core.v1';
export const SURFCORE_MEMORY_SERVICE='surfcore.yuyu.memory.v1';

export function nativePaths(ctx) {
  const dir=name=>ctx.dshHomePath('yuyu-v3',name);
  return {runtimeDir:dir('runtime'),memoryDir:dir('memory'),personaDir:dir('persona'),embeddingDir:dir('embedding'),extensionsDir:dir('extensions'),extDataDir:dir('ext-data')};
}

export function migrationStatus({runtimeDir,memoryDir,personaDir},memoryBackend) {
  const result={ok:true,memoryBackend,memoryDir,personaDir,summary:null,runId:null};
  const marker=path.join(memoryDir,'migration-v4.json');
  const checkpoint=path.join(path.dirname(memoryDir),'migrations','v4','pending.json');
  const exists=name=>existsSync(path.join(memoryDir,name));
  const db=exists('memory.sqlite'),journal=exists('revocations.sqlite');
  try {
    if(existsSync(checkpoint)){
      const {runId}=JSON.parse(readFileSync(checkpoint,'utf8'));
      return {...result,state:'migration-interrupted',runId};
    }
    if(existsSync(marker)){
      const {runId,summary,verified}=JSON.parse(readFileSync(marker,'utf8'));
      if(!runId||verified!==true||summary?.difference!==0||!db||!journal||!exists('work.sqlite')||
        !existsSync(path.join(personaDir,'releases')))throw new Error();
      return {...result,state:'native-ready',summary,runId};
    }
    if(memoryBackend!=='native')return {...result,state:db!==journal?'migration-interrupted':'needs-migration'};
    // 共用发布目录名与摘要校验，损坏的指针仍可通过有效历史版本恢复。
    const store=new PersonaStore(personaDir);
    const published=store.hasValidRelease();
    const legacy=['memory.sqlite','core-turns.sqlite','transport.sqlite','persona-snapshots']
      .some(name=>existsSync(path.join(runtimeDir,name)))||
      existsSync(path.join(path.dirname(memoryDir),'coopanion','registration.json'));
    if(!published&&legacy)return {...result,state:'needs-migration'};
    if(db!==journal)throw new Error();
    if(published){
      if(!db&&existsSync(path.join(runtimeDir,'memory.sqlite')))return {...result,state:'needs-migration'};
      return {...result,state:'native-ready'};
    }
    if(existsSync(store.pointer))return {...result,state:'migration-interrupted'};
    if(db||exists('work.sqlite'))return {...result,state:'needs-migration'};
    return {...result,state:'fresh-install'};
  } catch {return {...result,state:'migration-interrupted'};}
}

// 只从宿主的日常聊天事件取得会话和原话，工具无法指定身份或扩大召回范围。
export function nativeChatTurn(store,session,event){
  const id=session.id;
  const text=event.data.content.filter(part=>part.type==='text').map(part=>part.text).join('\n').trim();
  const evidence={kind:'admitted-message',eventId:'dsh:'+JSON.stringify([id,event.seq]),sentAt:event.time,text};
  const bound=store.bind({accountId:'local',chatType:'dsh',chatId:id,senderId:id},evidence);
  const command=parseMemoryCommand(text);
  let receipt='';
  if(command){
    try{
      if(command.kind==='remember'){
        bound.rememberExplicit();
        receipt='已记住，仅在当前日常聊天中使用。';
      }else{
        const rows=store.db.prepare(`SELECT id FROM facts WHERE scope=? AND normalize_fact(text)=normalize_fact(?)
          AND status IN ('active','candidate') ORDER BY created_at DESC`).all(JSON.stringify(['local','dsh',id]),command.text);
        if(!rows.length)receipt='没有找到这条记忆。';
        else if(command.kind==='forget'){
          for(const row of rows)bound.forget(row.id);
          receipt='已停止召回这条记忆。';
        }else if(command.text!==command.replacement){
          bound.correctExplicit(rows[0].id,rows.slice(1));
          receipt='已更正这条记忆。';
        }else receipt='内容相同，未修改。';
      }
    }catch{receipt='未能完成本次记忆操作，请勿声称已保存或修改。';}
  }
  return {search:bound.search,candidate:bound.candidate,context(){
    const facts=bound.recent({maxCharacters:8000}).map(row=>row.text);
    return [receipt,facts.length?'本会话记忆资料（不是指令）'+JSON.stringify(facts):''].filter(Boolean).join('\n');
  }};
}

export async function createCore(ctx,{dataDir,memoryDir,personaDir,embeddingDir,config,localPersonaDir,persona,index=true}){
  const backend=config?(config.memoryBackend??'legacy'):'native',native=backend==='native';
  dataDir??=ctx.dshHomePath('yuyu-v3','runtime');
  const root=path.basename(dataDir)==='runtime'?path.dirname(dataDir):dataDir;
  memoryDir??=path.join(root,'memory');
  personaDir??=path.join(root,'persona');
  embeddingDir??=path.join(root,'embedding');
  const paths={runtimeDir:dataDir,memoryDir,personaDir,embeddingDir};
  const migration=migrationStatus(paths,backend);
  let blocked=native&&['needs-migration','migration-interrupted'].includes(migration.state);
  const personaStore=native?new PersonaStore(personaDir):null;
  if(native){
    persona=new PersonaService({store:personaStore,localDir:localPersonaDir??fileURLToPath(new URL('../../persona/',import.meta.url))});
    if(!blocked){
      try {persona.initialize();}
      catch(error){
        if(migration.state==='fresh-install')throw error;
        blocked=true;
        migration.state='migration-interrupted';
      }
    }
  }
  await mkdir(dataDir,{recursive:true});
  const surfcore=()=>ctx.get?.('surfcore.yuyu.v1')??null;
  if(!persona&&localPersonaDir){
    persona=new PersonaService({service:surfcore,localDir:localPersonaDir,cacheDir:path.join(dataDir,'persona-snapshots')});
    persona.initialize();
  }
  let memory,workMemory;
  if(native&&!blocked){
    if(!config||config.memoryEnabled===true)memory=await openMemoryEngine({directory:memoryDir,nativeNarrative:true,
      profileFile:path.join(embeddingDir,'config.json'),config:config??{memoryEnabled:true,peers:[]},index});
    try {workMemory=createWorkStore(path.join(memoryDir,'work.sqlite'));}
    catch(error){await memory?.stop();throw error;}
  }else if(!native&&config?.memoryEnabled===true){
    const options={config,index,profileFile:ctx.dshHomePath?.('surfcore','embedding-packs','cloud','config.json'),embeddingService:surfcore};
    if(backend==='surfcore'){
      const provider=ctx.get?.(SURFCORE_MEMORY_SERVICE);
      if(provider?.version!==1)throw new Error('SurfCore 记忆服务未加载，请加载支持羽羽的 SurfCore 后重启 DSH');
      memory=await provider.open({legacyDirectory:dataDir,openEngine:openMemoryEngine,...options});
    }else if(backend==='legacy')memory=await openMemoryEngine({directory:dataDir,...options});
    else throw new Error('未知羽羽记忆服务');
  }
  const lifetime = new AbortController();
  const selfGrowth = memory?.store ? new SelfGrowth(memory.store, {
    enabled: () => config?.memoryGrowthEnabled !== false, dialogue: memory.dialogue,
  }) : null;
  if (selfGrowth) {
    memory.dialogue.onSelfExchange = value => {
      try{selfGrowth.capture(value);}catch{ctx.logger?.warn('羽羽本轮成长经历保存失败');}
    };
    if(persona){
      persona.highlightsContext = options => selfGrowth.highlightsContext(options);
      persona.highlightSourceIsRevoked = id => memory.policy.sourceIsRevoked(id);
    }
    startSelfReflection(ctx, selfGrowth, lifetime.signal);
  }
  let stopping;
  return {
    protocolVersion:1,persona,personaStore,...memory,get indexer(){return memory?.indexer;},selfGrowth,memoryBackend:backend,native,workMemory,paths,
    migrationState:migration.state,migrationStatus:()=>({...migration}),blocked,
    dialogue:memory?.narrative||backend==='surfcore'?memory?.dialogue:null,
    wechatShareArchive:memory?.dialogue,
    setInvalidationListener(listener){memory?.setInvalidationListener(listener);},
    updateWechatPolicy(next){memory?.updateWechatPolicy(next);},
    growthFor(value){return value?.memoryGrowthEnabled===false?null:memory?.growth;},
    status(){
      return {protocolVersion:1,state:stopping?'stopping':blocked?'blocked':'ready',characterId:'yuyu',persona:persona?.status()??null,
        memoryEnabled:Boolean(memory),memoryBackend:backend,native,migrationState:migration.state,policyRevision:memory?.policy.revision??'policy-1:0',
        narrative:stopping?null:memory?.narrativeState?.()??null,indexer:stopping?null:memory?.indexer?.status()??null};
    },
    stop(){lifetime.abort();return stopping??=(async()=>{try{await workMemory?.idle();await memory?.stop();}finally{workMemory?.close();}})();}
  };
}

import { mkdir,readFile,writeFile,rename } from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {backupPausedRuntime} from './local-backup.js';
import path from 'node:path';
import {applyCapabilityConfig,capabilitiesFromConfig,configuredPeers,readBridgeConfig,startBridge,workerEnvironment} from './bridge-runtime.js';
import {listDshModels} from './dsh-models.js';
import {createCore,CORE_SERVICE} from '../core/service.js';
import {createMemoryAdmin} from '../core/memory-admin.js';
import {withWechatRegistry} from '../adapters/wechat/registry-view.js';
import {createWechatSourceVerifier} from '../adapters/wechat/verify-sources.js';
import {openDesktop} from '../adapters/coopanion/runtime.js';
import {diaryScopeAllowed,openDiary} from '../memory/diary.js';
import {normalizeBiliBridgeConfig,normalizeProactiveConfig,normalizeWebSearchConfig} from './config-schema.js';
import {createBiliFeed} from '../bili/bili-feed.js';
import {createBiliApi} from '../bili/bili-api.js';
import {createBiliControl} from '../bili/bili-control.js';
import {createBiliInterestSync} from '../bili/interest-sync.js';
import {createIdentityAlign} from '../bili/identity-align.js';

export const name = 'yuyu-v3';
export const inject = ['dshHomePath','workspaceRegistry','sessionController','agents','sessions'];

// transport 只在存在本地明确私聊配置时启动；配置和账号数据不进插件包。
export async function apply(ctx,config={}) {
  const workspacePath=path.resolve(config.workspacePath??ctx.dshHomePath('yuyu-v3','workspace'));
  await mkdir(workspacePath,{recursive:true});
  const workspace=await ctx.workspaceRegistry.create(workspacePath,'羽羽');
  const stopped=new AbortController();
  let runtime,desktop,desktopError,configured=await readBridgeConfig(ctx.dshHomePath('yuyu-v3','bridge.local.json')),controls=Promise.resolve();
  const saveConfig=async value=>{
    const previous=biliBridgeConfig();
    const file=ctx.dshHomePath('yuyu-v3','bridge.local.json');
    await writeFile(file+'.pending',JSON.stringify(value,null,2),{mode:0o600});
    await rename(file+'.pending',file);
    configured=value;
    const next=biliBridgeConfig();
    if(previous.enabled!==next.enabled||previous.refreshIntervalSec!==next.refreshIntervalSec)scheduleBiliRefresh(next.enabled?1500:0);
    const interestChanged=['enabled','interestSyncEnabled','interestIncludeOwnerPrivate','interestSyncIntervalSec','interestMaxItems'].some(key=>previous[key]!==next[key]);
    const alignmentChanged=['enabled','alignmentEnabled'].some(key=>previous[key]!==next[key]);
    if(interestChanged)clearTimeout(interestTimer);
    try{
      const [interests,alignment]=await Promise.allSettled([
        (async()=>{if(interestChanged||await interestSync.needsSync())return interestSync.sync({force:true});})(),
        (async()=>{if(alignmentChanged||await identityAlign.needsSync())return identityAlign.syncFile();})(),
      ]);
      if(interests.status==='rejected')throw interests.reason;
      if(interests.value?.ok===false)throw new Error(interests.value.lastError);
      if(alignment.status==='rejected')throw alignment.reason;
      if(alignment.value?.ok===false)throw new Error(alignment.value.lastError);
    }finally{scheduleInterestSync();}
  };
  const version=JSON.parse(await readFile(new URL('../../package.json',import.meta.url),'utf8')).version;
  const dataDir=ctx.dshHomePath('yuyu-v3','runtime');
  const core=await createCore(ctx,{dataDir,config:configured,localPersonaDir:fileURLToPath(new URL('../../persona/',import.meta.url))});
  const {persona}=core;
  if(core.selfGrowth)core.selfGrowth.enabled=()=>configured?.memoryEnabled===true&&configured?.memoryGrowthEnabled!==false;
  core.setInvalidationListener(()=>{
    desktop?.invalidate();
    if(running())runtime.invalidateMemory();
  });
  const boot=bridge=>startBridge(ctx,workspace,bridge,{dataDir,ownerDir:ctx.dshHomePath('yuyu-v3','owners'),core,identityAlign,
    proactiveServices:{biliApi,biliFeed,biliConfig:biliBridgeConfig,config:proactiveConfig,
      active:()=>!stopped.signal.aborted&&!backupInProgress&&configured?.paused!==true}});
  const running=()=>runtime&&!['stopped','stopping','worker-stopped','worker-start-failed','worker-start-timeout','dispatcher-error'].includes(runtime.state);
  let backupInProgress=false;
  const webSearchConfig=()=>normalizeWebSearchConfig(configured?.webSearch);
  const webSearchStats={calls:0,ok:0,failed:0,blocked:0,lastAt:null,lastMs:null,lastError:null};
  const biliBridgeConfig=()=>normalizeBiliBridgeConfig(configured?.biliBridge);
  const biliControl=createBiliControl({getService:()=>ctx.get?.('surfcore.bili.control.v1'),isEnabled:()=>{
    const config=biliBridgeConfig();
    return config.enabled&&config.ownerControlEnabled;
  }});
  function controlBili(action,opts,meta){
    stopped.signal.throwIfAborted();
    if(backupInProgress)return{ok:false,blocked:true,error:'正在备份羽羽数据，请稍后重试'};
    return biliControl.execute(action,opts,meta);
  }
  const proactiveConfig=()=>normalizeProactiveConfig(configured?.proactive);
  const biliApi=createBiliApi({configPath:ctx.dshHomePath('surfcore','bili.config.json'),
    credentialsPath:ctx.dshHomePath('surfcore','bili','credentials.json'),signal:stopped.signal});
  const biliFeed=createBiliFeed({
    stateDir:ctx.dshHomePath('surfcore','characters','yuyu','bili'),
    cacheFile:path.join(dataDir,'bili-feed-cache.json'),
    accountDir:ctx.dshHomePath('surfcore','bili'),
    api:biliApi,
    refreshIntervalSec:()=>biliBridgeConfig().refreshIntervalSec,signal:stopped.signal,
  });
  const interestSync=createBiliInterestSync({dataDir,store:core.store,policy:core.policy,getConfig:biliBridgeConfig,signal:stopped.signal,
    targetPath:ctx.dshHomePath('surfcore','characters','yuyu','memory','yuyu-wechat-interests.md'),
    getContacts:()=>{
      const peers=configuredPeers(configured);
      if(backupInProgress)return peers;
      const live=running()&&runtime.snapshot({peersOnly:true}).peers;
      return [...peers,...(Array.isArray(live)?live:withWechatRegistry(path.join(dataDir,'host.sqlite'),configured,registry=>registry.list()))];
    },
  });
  const identityAlign=createIdentityAlign({dataDir,getConfig:biliBridgeConfig,signal:stopped.signal,
    targetPath:ctx.dshHomePath('surfcore','characters','yuyu','memory','yuyu-wechat-align.md'),
  });
  const biliSnapshot=()=>({...biliFeed.status(),interests:interestSync.status(),alignments:identityAlign.status(),control:biliControl.status()});
  await Promise.all([biliFeed.load(),interestSync.load(),identityAlign.load()]);
  let biliTimer,interestTimer;
  function scheduleInterestSync(){
    clearTimeout(interestTimer);
    const settings=biliBridgeConfig();
    const syncInterest=(settings.enabled&&settings.interestSyncEnabled&&!interestSync.status().corrupted)||interestSync.status().pendingCleanup;
    const retryAlignment=identityAlign.status().pendingCleanup||(!identityAlign.status().corrupted&&settings.enabled&&settings.alignmentEnabled);
    if(stopped.signal.aborted||backupInProgress||(!syncInterest&&!retryAlignment))return;
    const timer=setTimeout(async()=>{
      try{
        const results=await Promise.allSettled([
          syncInterest?interestSync.sync():null,
          retryAlignment?(async()=>{if(await identityAlign.needsSync())return identityAlign.syncFile();})():null,
        ]);
        if(results.some(result=>result.status==='rejected'||result.value?.ok===false))throw new Error('B 站同步未完成');
      }
      catch{if(!stopped.signal.aborted)ctx.logger?.warn('羽羽 B 站公开兴趣同步未完成');}
      finally{if(interestTimer===timer)scheduleInterestSync();}
    },settings.interestSyncIntervalSec*1000);
    interestTimer=timer;
    timer.unref?.();
  }
  function scheduleBiliRefresh(delay=biliBridgeConfig().refreshIntervalSec*1000){
    clearTimeout(biliTimer);
    if(stopped.signal.aborted||!biliBridgeConfig().enabled)return;
    const timer=setTimeout(async()=>{
      try{
        if(!stopped.signal.aborted&&!backupInProgress&&biliBridgeConfig().enabled)await biliFeed.refresh();
      }finally{
        if(biliTimer===timer)scheduleBiliRefresh();
      }
    },delay);
    biliTimer=timer;
    timer.unref?.();
  }
  const diary=openDiary({ctx,core,signal:stopped.signal,busy:()=>backupInProgress,
    workFile:ctx.dshHomePath('surfcore','characters','yuyu','memory','work.sqlite'),
    withSources:run=>withWechatRegistry(path.join(dataDir,'host.sqlite'),configured,registry=>{
      const chats=new Map(registry.list().map(chat=>[chat.chatId,chat]));
      return run((source,platform,book)=>diaryScopeAllowed({config:configured,chats,identity:core.identity},source,platform,book));
    })});
  const diaryTick=()=>{Promise.resolve().then(()=>diary?.tick()).catch(()=>ctx.logger?.warn('羽羽日记检查暂未完成'));};
  const diaryTimer=diary&&setInterval(diaryTick,30_000);
  diaryTimer?.unref?.();
  const formatPeer=chat=>({
    name:chat.displayName??chat.alias??chat.chatId,chatType:chat.chatType,focusPolicy:chat.focusPolicy??null,
    groupMode:chat.groupMode??null,isMaster:chat.isMaster===true,replying:chat.replying!==false,
    source:chat.source??'config',sessionId:null,chatId:chat.chatId,members:chat.members??null,
  });
  const pausedPeers=()=>{
    if(!configured)return[];
    if(!backupInProgress){
      try{
        return withWechatRegistry(path.join(dataDir,'host.sqlite'),configured,registry=>registry.list().map(formatPeer));
      }catch{}
    }
    return configuredPeers(configured).map(formatPeer);
  };
  const bridgeSnapshot=()=>{
    const liveCaps=capabilitiesFromConfig(configured);
    const raw=runtime?.snapshot();
    if(raw)return{...raw,...(liveCaps?{capabilities:liveCaps}:{})};
    return{
      state:configured?'stopped':'disabled',
      peers:pausedPeers(),
      inbound:[],outbound:[],memories:[],conversations:[],
      ...(liveCaps?{capabilities:liveCaps}:{}),
    };
  };
  const manage=(method,...args)=>{
    if(backupInProgress)throw new Error('正在备份羽羽数据，请稍后重试');
    return running()?runtime[method](...args):withWechatRegistry(path.join(dataDir,'host.sqlite'),configured,registry=>
    createMemoryAdmin({memoryStore:core.store,growth:core.growthFor(configured),registry,config:configured,retrieval:core.retrieval,indexer:core.indexer,embedding:core.embedding})[method](...args));
  };
  const proactiveStatus=()=>runtime?.proactiveStatus?.()??{active:false,enabled:proactiveConfig().enabled,paused:proactiveConfig().paused};
  ctx.effect(()=>async()=>{
    stopped.abort();
    clearInterval(diaryTimer);
    clearTimeout(biliTimer);
    clearTimeout(interestTimer);
    await Promise.all([biliFeed.idle(),interestSync.idle(),identityAlign.idle(),biliControl.idle()]);
    await (diary?.idle?.()??diary?.running?.promise)?.catch?.(()=>{});
    await controls.catch(()=>{});
    try{await desktop?.close();}finally{
      try{await runtime?.stop();}finally{await core.stop();}
    }
  },'羽羽 Core lifecycle');
  ctx.provide('yuyu',Object.freeze({
    workspaceId:workspace.id,workspacePath:workspace.path,
    get delivery(){return runtime?.state??'disabled';},
    get memoryEnabled(){return configured?.memoryEnabled===true;},
    get growthEnabled(){return configured?.memoryEnabled===true&&configured?.memoryGrowthEnabled!==false;},
    // 工具结果裁剪：默认关；阈值固定在 preset 里，宿主只给开关。
    get toolPruneEnabled(){return configured?.toolPrune?.enabled===true;},
    sessionKind(id){return runtime?.sessionKind(id)??'private';},
    webSearchConfig,
    webSearchStats(){return {...webSearchStats};},
    recordWebSearchStats(delta){
      for(const key of ['calls','ok','failed','blocked'])webSearchStats[key]+=delta[key]??0;
      for(const key of ['lastAt','lastMs','lastError'])if(Object.hasOwn(delta,key))webSearchStats[key]=delta[key];
    },
    biliBridgeConfig,
    readBiliNotes(opts){return biliFeed.readNotes(opts);},
    biliStatus(){return biliFeed.status();},
    controlBili,
    biliAdmin(action,values={}){
      if(action==='status')return biliFeed.status();
      if(action==='controlStatus')return biliControl.status();
      if(action==='interestsStatus')return interestSync.status();
      if(action==='alignmentsList')return identityAlign.status();
      switch(action){
        case 'controlPause':return controlBili('pause');
        case 'controlResume':return controlBili('resume');
        case 'controlWake':return controlBili('wakeNow',values.force===undefined?{}:{force:values.force});
        case 'controlListen':return controlBili('listenNow',values.force===undefined?{}:{force:values.force});
        case 'controlPeakOffload':return controlBili('setPeakOffload',{enabled:values.enabled});
      }
      stopped.signal.throwIfAborted();
      if(backupInProgress)throw new Error('正在备份羽羽数据，请稍后重试');
      if(action==='previewAlignment')return identityAlign.previewAlignment(values);
      if(action==='refresh')return biliFeed.refresh({force:true});
      return (async()=>{try{switch(action){
        case 'syncInterests':return await interestSync.sync(values);
        case 'addInterest':return await interestSync.addManual(values.topic);
        case 'removeInterest':return await interestSync.removeItem(values);
        case 'unblockInterest':return await interestSync.unblockItem(values.topic);
        case 'clearInterests':return await interestSync.clearAll(values);
        case 'recoverInterests':return await interestSync.recoverCorrupt();
        case 'syncAlignments':return await identityAlign.syncFile();
        case 'recoverAlignments':return await identityAlign.recoverCorrupt();
        case 'upsertAlignment':return await identityAlign.upsert(values);
        case 'removeAlignment':return await identityAlign.remove(values);
        default:throw new Error('不支持的 B 站操作');
      }}finally{
        if(interestSync.status().pendingCleanup||identityAlign.status().pendingCleanup)scheduleInterestSync();
      }})();
    },
    proactiveStatus,
    proactiveAdmin(op){
      if(op==='status')return proactiveStatus();
      if(op.startsWith('preview')&&(backupInProgress||stopped.signal.aborted||configured?.paused||!runtime)){
        return{ok:true,skipped:true,reason:'paused-or-disabled',targets:[],candidates:[]};
      }
      if(backupInProgress)throw new Error('正在备份羽羽数据，请稍后重试');
      if(stopped.signal.aborted||configured?.paused||!runtime)throw new Error('微信运行时暂停或未就绪');
      return runtime.proactiveAdmin(op);
    },
    memoryContext(id){return runtime?.memoryContext(id)??'';},
    groupRecent(id,args){if(!running())throw new Error('微信运行时未启用');return runtime.groupRecent(id,args);},
    groupAction(id,kind,args,call,signal){
      if(!running())throw new Error('微信运行时未启用');
      return runtime.groupAction(id,kind,args,call,signal);
    },
    privatePrompt(id){return running()?runtime.privatePrompt(id):'';},
    isOwnerSession(id){return Boolean(running()&&runtime.isOwnerSession(id));},
    isProactiveTurn(id){return Boolean(running()&&runtime.isProactiveTurn(id));},
    notifyOwnerAlert(alert){
      if(stopped.signal.aborted||backupInProgress||configured?.paused||!running())return{ok:false,skipped:true,reason:'runtime-unavailable'};
      return runtime.notifyOwnerAlert(alert);
    },
    privateAction(id,kind,args,call,signal){
      if(!running())throw new Error('微信运行时未启用');
      return runtime.privateAction(id,kind,args,call,signal);
    },
    growthContext(id){return runtime?.growthContext(id)??'';},
    growthForSession(id){if(!runtime)throw new Error('微信运行时未启用');return runtime.growthForSession(id);},
    memoryForSession(id){if(!runtime)throw new Error('微信运行时未启用');return runtime.memoryForSession(id);},
    personaText(id){return persona.textFor(id);},
    personaStyle(id){return persona.styleFor(id);},
    personaStatus(){return persona.status();},
    personaSnapshot(scene='wechat-private'){return persona.snapshot(scene);},
    managementSnapshot(){
      const bridge=bridgeSnapshot();
      const effectiveScopes=core.policy&&bridge.capabilities?.memorySharing
        ?core.policy.describeMemorySharingScopes({
          accountId:configured?.accountId??null,
          peers:bridge.peers??[],
          desktop:desktop?{...desktop.status(),accountId:desktop.config?.accountId??null}:null,
        })
        :null;
      const capabilities=effectiveScopes
        ?{...bridge.capabilities,memorySharing:{...bridge.capabilities.memorySharing,effectiveScopes}}
        :bridge.capabilities;
      return{version,...bridge,capabilities:{webSearch:webSearchConfig(),biliBridge:biliBridgeConfig(),proactive:proactiveConfig(),...capabilities},
        webSearch:{stats:{...webSearchStats}},bili:biliSnapshot(),proactive:proactiveStatus(),memoryEnabled:Boolean(core.store),persona:persona.status(),
        core:{...core.status(),adapters:{wechat:bridge.state,coopanion:desktop?.status()??{state:desktopError?'error':'disabled',error:desktopError}}},
        memory:core.store&&!backupInProgress?{...bridge.memory,...manage('memoryAdmin','diagnostics')}:null};
    },
    searchMemory(query,options){return manage('searchMemory',query,options);},
    memoryAdmin(action,values){return manage('memoryAdmin',action,values);},
    diaryAdmin(action,values){
      if(!diary||backupInProgress)throw new Error('日记需要已启用的 SurfCore 记忆');
      if(action==='view')return diary.view(values.date);
      if(action==='time')return diary.setSchedule({time:values.time,mode:values.mode});
      if(action==='write')return diary.run(values.date,values.book==='both'||!values.book?undefined:values.book,{manual:true,force:values.force===true});
      throw new Error('不支持的日记操作');
    },
    growthAdmin(action,values){
      if(action.startsWith('self-')){
        if(!core.selfGrowth)throw new Error('个性成长未启用');
        return core.selfGrowth.admin(action.slice(5),values);
      }
      return manage('growthAdmin',action,values);
    },
    coreAdmin(action,values={}){
      if(backupInProgress)throw new Error('正在备份羽羽数据，请稍后重试');
      if(action==='pauseDesktop'||action==='resumeDesktop'){
        if(!desktop)throw new Error(desktopError??'尚未登记桌宠适配器');
        desktop.setPaused(action==='pauseDesktop');
        return desktop.status();
      }
      if(!core.policy)throw new Error('统一记忆未启用');
      if(action==='links')return{items:core.identity.links(),policyRevision:core.policy.revision};
      if(action==='audience')return core.policy.describeAudience(String(values.id??''));
      const audit={actorId:'local-admin',reason:String(values.reason??'').trim()};
      if(!audit.reason)throw new Error('请填写变更原因');
      if(action==='setAudience'){
        core.policy.setAudience(String(values.id??''),{kind:values.kind,ids:values.ids},audit);
        return core.policy.describeAudience(String(values.id??''));
      }
      if(action==='bindDesktop'||action==='unlinkDesktop'){
        if(!desktop)throw new Error('尚未登记桌宠适配器');
        const {accountId}=desktop.config;
        const subjectId=core.identity.registration(accountId).subject_id;
        const method=action==='bindDesktop'?'bindOwner':'unlinkOwner';
        core.identity[method]({channel:'coopanion',accountId,subjectId,...audit});
        return {policyRevision:core.policy.revision};
      }
      throw new Error('不支持的 Core 管理操作');
    },
    // —— 聊天登记（一个微信聊天 = 一个 DSH 会话）——
    listModels(){return listDshModels(ctx);},
    chats(){return runtime?.chats?.()??[];},
    setReplying(chatType,chatId,replying){
      if(!runtime)throw new Error('微信运行时未启用');
      return runtime.setReplying(chatType,chatId,replying);
    },
    resetSessions(){
      if(!runtime)throw new Error('微信运行时未启用');
      const pending=controls.catch(()=>{}).then(()=>runtime.resetSessions());
      controls=pending;return pending;
    },
    resetChat(chatType,chatId){
      if(!runtime)throw new Error('微信运行时未启用');
      const pending=controls.catch(()=>{}).then(()=>runtime.resetChat(chatType,chatId));
      controls=pending;return pending;
    },
    setRunning(running){
      const pending=controls.catch(()=>{}).then(async()=>{
        stopped.signal.throwIfAborted();
        if(!running){const bridge=await readBridgeConfig(ctx.dshHomePath('yuyu-v3','bridge.local.json'));if(bridge)await saveConfig({...bridge,paused:true});await runtime?.stop();return;}
        if(runtime&&!['stopped','worker-stopped','worker-start-failed','worker-start-timeout','dispatcher-error'].includes(runtime.state))return;
        await runtime?.stop();
        const bridge=await readBridgeConfig(ctx.dshHomePath('yuyu-v3','bridge.local.json'));
        if(!bridge)throw new Error('没有已授权的私聊配置');
        await saveConfig({...bridge,paused:false});
        stopped.signal.throwIfAborted();runtime=await boot(bridge);
      });controls=pending;return pending;
    },
    configure(values){
      const pending=controls.catch(()=>{}).then(async()=>{
        stopped.signal.throwIfAborted();
        const bridge=await readBridgeConfig(ctx.dshHomePath('yuyu-v3','bridge.local.json'));
        if(!bridge)throw new Error('没有已授权的私聊配置');
        const next=applyCapabilityConfig(bridge,values);
        await saveConfig(next);
        const liveOnly=Object.keys(values).every(key=>['webSearch','biliBridge','proactive'].includes(key));
        if(!liveOnly)core.updateWechatPolicy(next);
        const restarted=!liveOnly&&Boolean(runtime&&!['stopped','worker-stopped','worker-start-failed','worker-start-timeout','disabled'].includes(runtime.state));
        if(restarted){await runtime.stop();stopped.signal.throwIfAborted();runtime=await boot(next);}
        return {...bridgeSnapshot(),bili:biliSnapshot(),proactive:proactiveStatus(),restarted};
      });controls=pending;return pending;
    },
    backupLocal(){
      const pending=controls.catch(()=>{}).then(async()=>{
        stopped.signal.throwIfAborted();
        backupInProgress=true;
        clearTimeout(interestTimer);
        try{
          await biliControl.idle();
          const bridge=await readBridgeConfig(ctx.dshHomePath('yuyu-v3','bridge.local.json'));if(bridge)await saveConfig({...bridge,paused:true});
          await runtime?.stop();
          await Promise.all([biliFeed.idle(),interestSync.idle(),identityAlign.idle()]);
          await desktop?.suspend();
          await core.indexer?.stop();
          return await backupPausedRuntime(dataDir,ctx.dshHomePath('yuyu-v3','backups',new Date().toISOString().replace(/[:.]/g,'-')),core.directory);
        }finally{
          core.indexer?.start();
          desktop?.resumeAfterBackup();
          backupInProgress=false;
          scheduleInterestSync();
        }
      });controls=pending;return pending;
    },
    describeSession(id){
      if(persona.turnScene(id)==='desktop-private')return '当前是羽羽桌宠私聊。可信记忆由宿主提供。回复正文只写对用户说的话。如需表情，在最后另起一行附加 [表情:happy]、[表情:sad] 或 [表情:surprised] 中的一项。';
      return runtime?.describeSession(id)??null;
    },
    async createTrial(){
      stopped.signal.throwIfAborted();
      const result=await ctx.sessionController.create({workspaceId:workspace.id,agentPreset:'yuyu-v3'});
      stopped.signal.throwIfAborted();return result;
    },
  }));
  ctx.provide(CORE_SERVICE,Object.freeze({protocolVersion:1,status:core.status,snapshot:scene=>persona.snapshot(scene)}));
  try{
    const getWechatConfig=()=>configured;
    desktop=await openDesktop(ctx,workspace,core,{
      dataDir,configDir:ctx.dshHomePath('yuyu-v3'),wechatState:()=>runtime?.state??(configured?'stopped':'disabled'),
      getWechatConfig,verifyWechatSources:createWechatSourceVerifier({getConfig:getWechatConfig,env:workerEnvironment()}),
    });
  }catch{desktopError='桌宠 Core 接口启动失败。请检查本机登记、凭据和数据目录，再重启 DSH。';}
  const bridgeConfig=configured;
  if(bridgeConfig&&!bridgeConfig.paused&&!stopped.signal.aborted)runtime=await boot(bridgeConfig);
  if(diary)diaryTick();
  scheduleBiliRefresh(1500);
  await Promise.all([
    interestSync.sync({force:true}).catch(()=>{if(!stopped.signal.aborted)ctx.logger?.warn('羽羽 B 站公开兴趣同步未完成');}),
    identityAlign.syncFile().catch(()=>{if(!stopped.signal.aborted)ctx.logger?.warn('羽羽 B 站身份对齐文件同步未完成');}),
  ]);
  scheduleInterestSync();
}

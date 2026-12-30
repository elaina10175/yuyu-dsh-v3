import {DEFAULT_VISION_BASE_URL,originOf} from './vision.js';
import {modelCenterAdmin as runModelCenter,saveVisionSecret} from './model-center.js';
import {redactDiagnostic} from '../text/redact.js';
import { mkdir,readFile,realpath } from 'node:fs/promises';
import { writeFileDurableAtomic } from './atomic-file.js';
import {createWechatWizard} from './wechat-wizard.js';
import {fileURLToPath} from 'node:url';
import {backupPausedRuntime} from './local-backup.js';
import path from 'node:path';
import {applyCapabilityConfig,capabilitiesFromConfig,configuredPeers,readBridgeConfig,startBridge,workerEnvironment} from './bridge-runtime.js';
import {NativeSessions,normalizeModelSelection,readOptionalService} from '../harness/sessions.js';
import {listDshModels,streamDshText} from './dsh-models.js';
import {backfillYuyuSessions,createTokenUsageStore,recordChatTokenUsage} from './token-usage.js';
import {ChatRegistry} from '../delivery/chat-registry.js';
import {Ledger} from '../delivery/ledger.js';
import {TRIAL_PRESETS,runPersonaTrial} from './persona-trial.js';
import {resolvePersonaIdentity} from '../agent/persona-store.js';
import {WORK_MEMORY_NATIVE,whenWorkArchiveIdle} from '../agent/work-archive.js';
import {createCore,nativePaths,CORE_SERVICE,nativeChatTurn} from '../core/service.js';
import {createMemoryAdmin} from '../core/memory-admin.js';
import {backfillReminderSources,createOwnerRemindersStore,manageOwnerReminders,reminderStatus} from '../harness/owner-reminders.js';
import {withWechatRegistry} from '../adapters/wechat/registry-view.js';
import {createWechatSourceVerifier} from '../adapters/wechat/verify-sources.js';
import {openDesktop} from '../adapters/coopanion/runtime.js';
import {baselineMood,MoodState} from '../harness/mood-state.js';
import {openPersonDossier} from '../memory/person-dossier.js';
import {diaryScopeAllowed,openDiary} from '../memory/diary.js';
import {selfGrowthActions} from '../memory/self-growth.js';
import {normalizeBiliBridgeConfig,normalizeLowPowerConfig,normalizeProactiveConfig,normalizeWebSearchConfig} from './config-schema.js';
import {createLowPowerManager,readLowPowerConfig} from './low-power.js';
import {createPanelAssets} from './panel-assets.js';
import {isGeminiSessionRoute,resolveGeminiApiKey,searchWithGemini} from './gemini-search.js';
import {createBiliFeed} from '../bili/bili-feed.js';
import {createBiliApi} from '../bili/bili-api.js';
import {createBiliControl} from '../bili/bili-control.js';
import {createBiliInterestSync} from '../bili/interest-sync.js';
import {createIdentityAlign} from '../bili/identity-align.js';
import {createExtensionHost} from '../extensions/host.js';
import {installYuyuCuaIsolation} from './dsh-compat.js';
import {DiagnosticLogger,chatHashOf} from './diag-log.js';

import {createHash,randomUUID} from 'node:crypto';

export const name = 'yuyu-v3';
export const inject = ['dshHomePath','workspaceRegistry','sessionController','agents','sessions'];

// transport 只在存在本地明确私聊配置时启动；配置和账号数据不进插件包。
export async function apply(ctx,config={}) {
  installYuyuCuaIsolation(ctx);
  const workspacePath=path.resolve(config.workspacePath??ctx.dshHomePath('yuyu-v3','workspace'));
  await mkdir(workspacePath,{recursive:true});
  const workspace=await ctx.workspaceRegistry.create(workspacePath,'羽羽');
  const resolvedWorkspacePath=typeof workspace?.path==='string'&&workspace.path?workspace.path:await realpath(workspacePath).catch(()=>workspacePath);
  const stopped=new AbortController();
  let runtime,desktop,desktopError,configured=await readBridgeConfig(ctx.dshHomePath('yuyu-v3','bridge.local.json')),controls=Promise.resolve();
  const hostSessionId=randomUUID();
  let configVersion;
  const checkVersion=expected=>{
    if(expected!==undefined&&expected!==configVersion)throw Object.assign(new Error('配置已由其他操作更新，请刷新后再保存'),{code:'config.version-conflict'});
  };
  const saveConfig=async value=>{
    if(value.vision?.apiKey!==undefined){
      await saveVisionSecret(ctx,{baseUrl:value.vision.baseUrl},value.vision.apiKey);
      delete value.vision.apiKey;
    }
    const previous=biliBridgeConfig();
    const file=ctx.dshHomePath('yuyu-v3','bridge.local.json');
    await writeFileDurableAtomic(file,JSON.stringify(value,null,2),{mode:0o600,ownerOnly:true});
    configured=value;
    configVersion=bumpVersion.get().version;
    const next=biliBridgeConfig();
    if(previous.enabled!==next.enabled||previous.refreshIntervalSec!==next.refreshIntervalSec)scheduleBiliRefresh(next.enabled?1500:0);
  };
  const version=JSON.parse(await readFile(new URL('../../package.json',import.meta.url),'utf8')).version;
  const paths=nativePaths(ctx);
  const dataDir=paths.runtimeDir;
  const diagLog=new DiagnosticLogger({dir:ctx.dshHomePath('yuyu-v3','logs')});
  diagLog.record({
    level:'info',
    module:'host.lifecycle',
    stage:'boot',
    outcome:'initialized',
    detail:`version=${version},hasWechatConfig=${Boolean(configured)},discovery=${configured?configured.discovery!==false:'none'}`,
  });
  const core=await createCore(ctx,{...paths,dataDir,config:configured,localPersonaDir:fileURLToPath(new URL('../../persona/',import.meta.url))});
  const surfcoreDir=core.native?null:ctx.dshHomePath('surfcore');
  const biliExtDataDir=path.join(paths.extDataDir,'bilibili');
  const auxiliary=(...parts)=>core.native?path.join(biliExtDataDir,...parts):ctx.dshHomePath('surfcore',...parts);
  const biliConfigPath=core.native?path.join(biliExtDataDir,'bili.config.json'):auxiliary('bili.config.json');
  const biliCredentialsPath=core.native?path.join(biliExtDataDir,'credentials','yuyu-credentials.json'):auxiliary('bili','credentials.json');
  const biliStateDir=core.native?path.join(biliExtDataDir,'state'):auxiliary('characters','yuyu','bili');
  const biliAccountDir=core.native?path.join(biliExtDataDir,'state'):auxiliary('bili');
  const biliInterestsTarget=core.native?path.join(biliExtDataDir,'memory','yuyu-wechat-interests.md'):auxiliary('characters','yuyu','memory','yuyu-wechat-interests.md');
  const biliAlignTarget=core.native?path.join(biliExtDataDir,'memory','yuyu-wechat-align.md'):auxiliary('characters','yuyu','memory','yuyu-wechat-align.md');
  const workStore=core.workMemory;
  let activeTrials=0;
  let backupInProgress=false,archiveController=new AbortController();
  const archiveBlocked=()=>!workStore||backupInProgress||stopped.signal.aborted;
  const workMemory=Object.freeze({
    ...workStore,
    get blocked(){return archiveBlocked();},
    get archiveSignal(){return archiveController.signal;},
    save(input){return !archiveBlocked()&&workStore.save(input);},
    recent(...args){return archiveBlocked()?[]:workStore.recent(...args);},
  });
  if(core.native)ctx.provide(WORK_MEMORY_NATIVE,workMemory);
  function requirePersona(){
    if(core.blocked)throw new Error('羽羽人设暂不可用，请先完成原生数据迁移或恢复中断的迁移。');
    return core.persona;
  }
  const {persona}=core;
  function personaIdentity(id){
    let style;
    try{style=persona.styleFor(id);}catch{} // 迁移中或发布损坏时管理页仍可用。
    return resolvePersonaIdentity(style);
  }
  const memoryEnabled=()=>configured?configured.memoryEnabled===true:Boolean(core.store);
  const growthEnabled=()=>memoryEnabled()&&configured?.memoryGrowthEnabled!==false;
  if(core.selfGrowth)core.selfGrowth.enabled=growthEnabled;
  core.setInvalidationListener(()=>{
    desktop?.invalidate();
    if(running())runtime.invalidateMemory();
  });
  const ownerConflict=bridge=>Boolean(bridge && (bridge.peers.filter(p=>p.isMaster===true).length>1 ||
    core.identity?.wechatOwnerConflict?.(bridge.accountId)));
  const safeBridge=bridge=>ownerConflict(bridge)?{...bridge,peers:bridge.peers.map(p=>({...p,isMaster:false}))}:bridge;
  const boot=bridge=>startBridge(ctx,workspace,safeBridge(bridge),{paths,dataDir,ownerDir:ctx.dshHomePath('yuyu-v3','owners'),core,identityAlign,tokenUsageStore,extensionHost,diagLog,
    proactiveServices:{biliApi,biliFeed,biliConfig:effectiveBiliBridgeConfig,config:proactiveConfig,
      active:()=>!stopped.signal.aborted&&!backupInProgress&&configured?.paused!==true}});
  const running=()=>runtime&&!['stopped','stopping','worker-stopped','worker-start-failed','worker-start-timeout','dispatcher-error'].includes(runtime.state);
  const webSearchConfig=()=>normalizeWebSearchConfig(configured?.webSearch);
  const webSearchStats={calls:0,ok:0,failed:0,blocked:0,geminiCalls:0,geminiOk:0,geminiFailed:0,linkCalls:0,linkOk:0,linkBlocked:0,linkFailed:0,lastAt:null,lastMs:null,lastError:null};
  const biliBridgeConfig=()=>normalizeBiliBridgeConfig(configured?.biliBridge);
  let extensionHost=null;
  const biliExtensionActive=()=>!core.native||Boolean(extensionHost?.isActive('bilibili'));
  const effectiveBiliBridgeConfig=()=>{
    const cfg=biliBridgeConfig();
    return biliExtensionActive()?cfg:{...cfg,enabled:false};
  };
  const biliControl=createBiliControl({
    getService:()=>extensionHost?.getService('bilibili.runtime')?.control??(core.native?null:ctx.get?.('surfcore.bili.control.v1')),
    native:core.native,
    isEnabled:()=>{
      const config=effectiveBiliBridgeConfig();
      return config.enabled&&config.ownerControlEnabled;
    },
  });
  function controlBili(action,opts,meta){
    stopped.signal.throwIfAborted();
    if(backupInProgress)return{ok:false,blocked:true,error:'正在备份羽羽数据，请稍后重试'};
    return biliControl.execute(action,opts,meta);
  }
  const proactiveConfig=()=>normalizeProactiveConfig(configured?.proactive);
  const lowPowerFile=ctx.dshHomePath('yuyu-v3','low-power.config.json');
  let standaloneLowPower=configured?.lowPower?undefined:await readLowPowerConfig(lowPowerFile);
  const lowPowerConfig=()=>normalizeLowPowerConfig(configured?.lowPower??standaloneLowPower);
  const lowPower=createLowPowerManager({
    // 宿主集成测试不能探测、切换真实显示器或注册全局唤醒键。
    platform:process.env.NODE_TEST_CONTEXT?'test':process.platform,
    dataDir,
    getConfig:lowPowerConfig,
    getPythonPath:()=>configured?.pythonPath??null,
    logger:ctx.logger,
  });
  const panelAssets=createPanelAssets({customDir:ctx.dshHomePath('yuyu-v3','assets')});
  const biliApi=createBiliApi({configPath:biliConfigPath,
    credentialsPath:biliCredentialsPath,signal:stopped.signal});
  const biliFeed=createBiliFeed({
    stateDir:biliStateDir,
    cacheFile:core.native?path.join(biliExtDataDir,'bili-feed-cache.json'):path.join(dataDir,'bili-feed-cache.json'),
    accountDir:biliAccountDir,
    api:biliApi,
    refreshIntervalSec:()=>biliBridgeConfig().refreshIntervalSec,signal:stopped.signal,
  });
  const interestSync=createBiliInterestSync({dataDir,store:core.store,policy:core.policy,getConfig:effectiveBiliBridgeConfig,signal:stopped.signal,
    targetPath:biliInterestsTarget,
    getContacts:()=>{
      const peers=configuredPeers(configured);
      if(backupInProgress)return peers;
      const live=running()&&runtime.snapshot({peersOnly:true}).peers;
      return [...peers,...(Array.isArray(live)?live:withWechatRegistry(path.join(dataDir,'host.sqlite'),configured,registry=>registry.list()))];
    },
  });
  const identityAlign=createIdentityAlign({dataDir,getConfig:effectiveBiliBridgeConfig,signal:stopped.signal,
    targetPath:biliAlignTarget,
  });
  const biliSnapshot=()=>({...biliFeed.status(),interests:syncStatus('interests'),alignments:syncStatus('alignments'),control:biliControl.status()});
  await lowPower.init().catch(()=>{});
  const ledger=new Ledger(path.join(dataDir,'host.sqlite'));
  ledger.db.exec('CREATE TABLE IF NOT EXISTS host_meta(key TEXT PRIMARY KEY,value TEXT NOT NULL)');
  const bumpVersion=ledger.db.prepare(`INSERT INTO host_meta VALUES ('config_version','1')
    ON CONFLICT(key) DO UPDATE SET value=max(1,CAST(value AS INTEGER)+1) RETURNING CAST(value AS INTEGER) AS version`);
  configVersion=bumpVersion.get().version;
  const reminders=createOwnerRemindersStore(ledger.db);
  if(configured)backfillReminderSources(ledger,configured);
  const tokenUsageStore=createTokenUsageStore(ledger.db);
  const readExtensionMemory=(query,{scopeMode,allowedScopes=['owner-private'],limit=8}={})=>{
    if(!core.store||!core.policy||!core.identity||backupInProgress)return{ok:true,items:[],available:false};
    const clean=String(query??'').trim();
    if(!clean||clean.length>200)return{ok:false,available:true,items:[],error:'检索词不能为空且不能超过 200 字'};
    const scopesAllowed=new Set(Array.isArray(allowedScopes)&&allowedScopes.length?allowedScopes:['owner-private']);
    const requested=scopeMode?String(scopeMode).trim():(scopesAllowed.has('owner-private')?'owner-private':[...scopesAllowed][0]);
    const wantMap={
      'owner-private':['owner-private'],
      private:['private'],
      group:['group'],
      desktop:['desktop'],
      all:['owner-private','private','group','desktop'],
    };
    const requestedKinds=wantMap[requested];
    if(!requestedKinds)return{ok:false,blocked:true,available:true,items:[],error:'不支持的记忆范围参数'};
    if(requested==='all'){
      if(!['owner-private','private','group','desktop'].every(k=>scopesAllowed.has(k))){
        return{ok:false,blocked:true,available:true,items:[],error:'扩展未获授权读取全量记忆范围'};
      }
    }else if(requested==='private'){
      // 仅声明 owner-private 的扩展请求 private 时，若未声明 private 仅允许查主人本人私聊，绝不读好友私聊
      if(!scopesAllowed.has('private')&&!scopesAllowed.has('owner-private')){
        return{ok:false,blocked:true,available:true,items:[],error:'扩展未获授权读取私聊记忆'};
      }
    }else if(!scopesAllowed.has(requested)){
      return{ok:false,blocked:true,available:true,items:[],error:`扩展未获授权读取 ${requested} 范围记忆`};
    }
    const destinations=[];
    const addWechatPeer=peer=>{
      if(!configured||!peer)return;
      destinations.push(core.identity.wechat({
        accountId:configured.accountId,generation:configured.generation,
        chatType:peer.chatType,chatId:peer.chatId,senderId:peer.chatId,eventId:'wxdb:ext-read',
      }));
    };
    if(configured&&!ownerConflict(configured)){
      const allPeers=withWechatRegistry(path.join(dataDir,'host.sqlite'),configured,registry=>registry.list());
      const ownerPeer=allPeers.find(p=>p.chatType==='private'&&p.isMaster===true);
      if(requested==='owner-private'||(requested==='private'&&!scopesAllowed.has('private'))){
        addWechatPeer(ownerPeer);
      }else{
        if(requestedKinds.includes('private')&&scopesAllowed.has('private')){
          for(const p of allPeers)if(p.chatType==='private')addWechatPeer(p);
        }else if(requestedKinds.includes('owner-private')&&scopesAllowed.has('owner-private')){
          addWechatPeer(ownerPeer);
        }
        if(requestedKinds.includes('group')&&scopesAllowed.has('group')&&configured.memoryGroupEnabled===true){
          for(const p of allPeers)if(p.chatType==='group'&&p.groupMode==='regular')addWechatPeer(p);
        }
      }
    }
    if(requestedKinds.includes('desktop')&&scopesAllowed.has('desktop')){
      const accountId=desktop?.config?.accountId;
      const reg=accountId&&core.identity.registration(accountId);
      if(reg)destinations.push(core.identity.coopanion({accountId,epoch:reg.epoch}));
    }
    const maxItems=Math.max(1,Math.min(12,Math.trunc(Number(limit)||8)));
    const now=Date.now();
    const seenIds=new Set();
    const items=[];
    const stmt=core.store.db.prepare(`SELECT f.* FROM facts f
      WHERE f.scope=? AND f.status='active' AND COALESCE(f.sensitive,0)=0
        AND (f.expires_at IS NULL OR f.expires_at>?) AND (f.valid_to IS NULL OR f.valid_to>?)
        AND instr(lower(f.text), lower(?))>0
        AND NOT EXISTS(SELECT 1 FROM revocations.revocations r WHERE r.fact_id=f.id OR (r.scope=f.scope AND r.fingerprint=f.fingerprint))
      ORDER BY f.importance DESC, f.updated_at DESC LIMIT ?`);
    for(const dest of destinations){
      if(items.length>=maxItems)break;
      const rows=stmt.all(dest.scope,now,now,clean,maxItems*2);
      for(const row of rows){
        if(items.length>=maxItems)break;
        if(seenIds.has(row.id))continue;
        if(!core.policy.authorizeMemoryRead(dest,row))continue;
        if(!core.store.factEffectiveness(row.id,now,dest).effective)continue;
        let sourceRevoked=false;
        try{
          const sids=JSON.parse(row.source_event_ids||'[]');
          if(Array.isArray(sids)&&sids.some(sid=>core.policy.sourceIsRevoked(sid)))sourceRevoked=true;
        }catch{}
        if(sourceRevoked)continue;
        seenIds.add(row.id);
        items.push({id:row.id,text:row.text,type:row.type,scope:row.scope,occurredAt:row.occurred_at??row.created_at});
      }
    }
    return{ok:true,available:true,items};
  };
  const extensionLlmRunner=async req=>{
    if(!ctx?.get?.('llm')){
      return {ok:false,skipped:true,reason:'llm-unavailable',error:'DSH 模型服务暂未就绪'};
    }
    try{
      const result=await streamDshText(ctx,{
        provider:req?.provider,
        model:req?.model,
        reasoningEffort:req?.reasoningEffort,
        system:req?.system??'',
        userText:req?.userText??req?.prompt??'',
        maxTokens:req?.maxTokens??1024,
        temperature:req?.temperature??0.7,
        timeoutMs:req?.timeoutMs??60_000,
        disableReasoning:req?.disableReasoning??false,
        recordUsage:false,
        signal:req?.signal,
      });
      return {
        ok:result?.ok===true,
        text:result?.text??'',
        error:result?.error??null,
        usage:result?.usage??null,
        provider:result?.route?.provider??'',
        model:result?.route?.model??'',
      };
    }catch(error){
      return {ok:false,error:redactDiagnostic(error?.message??error)};
    }
  };
  const getPublicPersona=()=>{
    try{
      if(core.blocked)return '';
      // 无副作用只读公开人设：绝不经 persona.snapshot('wechat-private')，绝不拼接 withGrowth 私聊高光或改写 persona.last
      if(core.personaStore?.hasValidRelease?.()){
        const {materials}=core.personaStore.load();
        return [materials?.core,materials?.tone].map(v=>String(v??'').trim()).filter(Boolean).join('\n\n');
      }
      return [persona?.local?.core,persona?.local?.tone].map(v=>String(v??'').trim()).filter(Boolean).join('\n\n');
    }catch{return '';}
  };
  async function startDesktop(){
    if(desktop)return;
    const getWechatConfig=()=>configured;
    desktopError=undefined;
    try{
      desktop=await openDesktop(ctx,workspace,core,{
        dataDir,configDir:ctx.dshHomePath('yuyu-v3'),wechatState:()=>runtime?.state??(configured?'stopped':'disabled'),
        getWechatConfig,verifyWechatSources:createWechatSourceVerifier({getConfig:getWechatConfig,env:workerEnvironment()}),
      });
    }catch{desktopError='桌宠 Core 接口启动失败。请检查本机登记、凭据和数据目录，再重新加载扩展。';}
  }
  async function stopDesktop(){
    const adapter=desktop;
    desktop=desktopError=undefined;
    await adapter?.close();
  }
  function getDesktopStatus(){
    if(!extensionHost?.isActive('coopanion'))return {state:'disabled',enabled:false};
    if(desktopError)return {state:'error',enabled:true,error:desktopError};
    return desktop?{...desktop.status(),enabled:true}:{state:'waiting',enabled:true,registered:false};
  }
  function controlDesktop(action){
    if(!desktop)throw new Error(desktopError??'尚未登记桌宠适配器');
    desktop.setPaused(action==='pauseDesktop');
    return desktop.status();
  }
  extensionHost=createExtensionHost({
    builtinDir:fileURLToPath(new URL('../../extensions/',import.meta.url)),
    userDir:paths.extensionsDir,
    extDataDir:paths.extDataDir,
    logger:ctx.logger,
    recordTokenUsage:entry=>{
      if(stopped.signal.aborted||backupInProgress)return{recorded:false,reason:'paused'};
      return tokenUsageStore.record(entry);
    },
    onProactiveSignal:signal=>{
      ctx.logger?.info?.(`[yuyu-ext] 收到扩展主动信号 ${signal.extId}/${signal.kind}: ${signal.summary}`);
      return {accepted:true,queued:false,reason:'recorded-by-host',signalId:signal.id};
    },
    memoryReader:{search:readExtensionMemory},
    llmRunner:extensionLlmRunner,
    getPublicPersona,
    dshHome:typeof ctx.dshHomePath==='function'?ctx.dshHomePath():'',
    controlBili,
    startDesktop,stopDesktop,getDesktopStatus,controlDesktop,
    isOwnerControlAllowed:()=>{
      const c=effectiveBiliBridgeConfig();
      return c.enabled&&c.ownerControlEnabled;
    },
    isBackupInProgress:()=>backupInProgress||stopped.signal.aborted,
  });
  await extensionHost.boot().catch(error=>{ctx.logger?.warn?.('[yuyu-ext] boot failed: '+redactDiagnostic(error?.message??error));});
  // 必须在 extensionHost.boot() 之后再 load B 站见闻/兴趣/对齐，确保 effectiveBiliBridgeConfig() 看到真实的 bilibili 扩展激活状态，
  // 避免 native 模式下启动时误把已有公开兴趣与身份对齐文件置为 pendingCleanup 并在 queueExports() 中清空。
  await Promise.all([biliFeed.load(),boundedWait(Promise.allSettled([interestSync.load(),identityAlign.load()]))]);
  let lastBiliActive=biliExtensionActive();
  const offExtState=extensionHost.subscribeState(()=>{
    if(stopped.signal.aborted||backupInProgress)return;
    const nowActive=biliExtensionActive();
    if(nowActive===lastBiliActive)return;
    lastBiliActive=nowActive;
    scheduleBiliRefresh(nowActive&&effectiveBiliBridgeConfig().enabled?1500:0);
    // 启停 B 站扩展时立即同步/清理导出的公开兴趣与身份对齐文件
    queueExports();
  });
  const seedOwner=bridge=>{
    if(bridge){
      const safe=safeBridge(bridge);
      new ChatRegistry({ledger,accountId:safe.accountId,generation:safe.generation,seeds:configuredPeers(safe),discovery:safe.discovery!==false});
    }
  };
  seedOwner(configured);
  let biliTimer,interestTimer;
  // Each export has its own durable job. A late completion must not clear a newer request.
  ledger.db.exec('CREATE TABLE IF NOT EXISTS bili_export_jobs(name TEXT PRIMARY KEY,revision INTEGER NOT NULL)');
  const markJob=ledger.db.prepare(`INSERT INTO bili_export_jobs VALUES (?,1)
    ON CONFLICT(name) DO UPDATE SET revision=revision+1 RETURNING revision`);
  const readJob=ledger.db.prepare('SELECT revision FROM bili_export_jobs WHERE name=?');
  const finishJob=ledger.db.prepare('DELETE FROM bili_export_jobs WHERE name=? AND revision=?');
  const exportsByName={interests:interestSync,alignments:identityAlign};
  const flights=new Map();
  function syncStatus(name){
    return {...exportsByName[name].status(),retryPending:!stopped.signal.aborted&&Boolean(readJob.get(name)),syncing:flights.has(name)};
  }
  function runExport(name){
    if(stopped.signal.aborted||backupInProgress)return;
    if(flights.has(name))return flights.get(name);
    const job=readJob.get(name);
    if(!job)return;
    const flight=Promise.resolve().then(async()=>{
      const result=name==='interests'?await interestSync.sync({force:true}):await identityAlign.syncFile();
      if(result?.ok===false)throw new Error('同步未完成');
      if(!stopped.signal.aborted)finishJob.run(name,job.revision);
    }).catch(()=>{
      if(!stopped.signal.aborted)ctx.logger?.warn?.('羽羽 B 站导出待重试 '+name);
    }).finally(()=>{
      flights.delete(name);
      if(stopped.signal.aborted||backupInProgress)return;
      const next=readJob.get(name);
      if(next && next.revision!==job.revision)return runExport(name);
      if(!flights.size)scheduleInterestSync();
    });
    flights.set(name,flight);
    return flight;
  }
  function queueExports(){
    const names=Object.keys(exportsByName);
    for(const name of names)markJob.get(name);
    scheduleInterestSync();
    return Promise.all(names.map(runExport));
  }
  async function boundedWait(task,ms=500){
    let timer;
    try{return await Promise.race([task,new Promise(resolve=>{timer=setTimeout(resolve,ms);})]);}
    finally{clearTimeout(timer);}
  }
  function scheduleInterestSync(){
    clearTimeout(interestTimer);
    const settings=biliBridgeConfig();
    if(stopped.signal.aborted||backupInProgress)return;
    const names=Object.keys(exportsByName).filter(name=>{
      const status=syncStatus(name);
      return status.retryPending||status.pendingCleanup||(status.enabled&&!status.corrupted);
    });
    if(!names.length)return;
    interestTimer=setTimeout(()=>{
      for(const name of names){
        if(!readJob.get(name))markJob.get(name);
        runExport(name);
      }
      scheduleInterestSync();
    },settings.interestSyncIntervalSec*1000);
    interestTimer.unref?.();
  }
  async function pauseBridge(){
    const target=runtime;
    const stopping=(async()=>{
      if(target){await target.stop();if(runtime===target)runtime=undefined;}
    })();
    const persist=async()=>{
      const bridge=await readBridgeConfig(ctx.dshHomePath('yuyu-v3','bridge.local.json'));
      if(bridge)await saveConfig({...bridge,paused:true});
      queueExports();
    };
    const results=await Promise.allSettled([stopping,persist()]);
    for(const result of results)if(result.status==='rejected')throw result.reason;
  }
  function scheduleBiliRefresh(delay=biliBridgeConfig().refreshIntervalSec*1000){
    clearTimeout(biliTimer);
    if(stopped.signal.aborted||!effectiveBiliBridgeConfig().enabled)return;
    const timer=setTimeout(async()=>{
      try{
        if(!stopped.signal.aborted&&!backupInProgress&&effectiveBiliBridgeConfig().enabled)await biliFeed.refresh();
      }finally{
        if(biliTimer===timer)scheduleBiliRefresh();
      }
    },delay);
    biliTimer=timer;
    timer.unref?.();
  }
  const backgroundOptions={ctx,core,signal:stopped.signal,busy:()=>backupInProgress,
    credentialsPath:ctx.dshHomePath?.('.credentials.yaml')??'',tokenUsageStore,
    listModels:()=>listDshModels(ctx),
    providerConfig:id=>{
      const llm=ctx.get?.('llm');
      return llm?.providerConfig?.(id)??llm?.listProviders?.()?.find(p=>p.id===id);
    }};
  const diary=openDiary({...backgroundOptions,
    workFile:core.native?workStore?.file:auxiliary('characters','yuyu','memory','work.sqlite'),
    withSources:run=>withWechatRegistry(path.join(dataDir,'host.sqlite'),configured,registry=>{
      const chats=new Map(registry.list().map(chat=>[chat.chatId,chat]));
      return run((source,platform,book)=>diaryScopeAllowed({config:configured,chats,identity:core.identity},source,platform,book));
    })});
  core.diary=diary;
  const hostDbFile=path.join(dataDir,'host.sqlite');
  const personDossier=openPersonDossier({...backgroundOptions,hostDbFile,botName:()=>personaIdentity().botName,
    withAuthorizedChats:run=>withWechatRegistry(hostDbFile,configured,registry=>
      run({config:configured??{},chats:registry.list()}))});
  core.personDossier=personDossier;
  const dossierTimer=personDossier&&setInterval(()=>{
    personDossier.tick().catch(()=>ctx.logger?.warn?.('人物档案自动整理暂未完成'));
  },60_000);
  dossierTimer?.unref?.();
  const diaryTick=()=>{Promise.resolve().then(()=>diary?.tick()).catch(()=>ctx.logger?.warn('羽羽日记检查暂未完成'));};
  const diaryTimer=diary&&setInterval(diaryTick,30_000);
  diaryTimer?.unref?.();
  const formatPeer=chat=>({
    name:chat.displayName??chat.alias??chat.chatId,chatType:chat.chatType,focusPolicy:chat.focusPolicy??null,
    groupMode:chat.groupMode??null,isMaster:chat.isMaster===true,replying:chat.replying!==false,
    source:chat.source??'config',sessionId:null,defaultModel:chat.defaultModel??null,modelSelection:chat.defaultModel??null,chatId:chat.chatId,members:chat.members??null,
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
    const conflict=ownerConflict(configured);
    const rotation=configured?.sessionRotation?.enabled;
    const rollingSummary={
      active:Boolean(!core.store&&rotation),skipped:Boolean(core.store||!rotation),
      reason:core.store?'当前启用长期记忆边界（由核心记忆与会话轮转管理上下文，跳过旧版滚动摘要）':
        rotation?'会话轮转启用中，达到消息间隔后更新滚动摘要':'未开启会话轮转，跳过滚动摘要',
    };
    const state=raw?.state??(configured?'stopped':'disabled');
    let peers=raw?.peers??pausedPeers();
    if(!raw&&configured&&!backupInProgress){
      try{
        const actMap=ledger.peerActivity(configured.accountId,configured.generation);
        const bindings=ledger.listBindings(configured.accountId,configured.generation);
        const sessionOf=(chatType,chatId)=>bindings.find(row=>row.chat_type===chatType&&row.chat_id===chatId)?.session_id??null;
        const pausedSessions=(ctx.agents||ctx.sessionController)?new NativeSessions(ctx):null;
        peers=peers.map(p=>{
          const act=actMap.get(p.chatId);
          const sid=sessionOf(p.chatType,p.chatId);
          const liveSel=sid&&pausedSessions?pausedSessions.peekModelSelection(sid):null;
          return{...p,sessionId:sid,modelSelection:liveSel??p.defaultModel??null,lastActiveAt:act?.lastActiveAt??null,todayConfirmed:act?.todayConfirmed??0};
        });
      }catch{}
    }
    const deliveryTraces=!configured||backupInProgress?[]:
      running()&&!conflict?raw.deliveryTraces:
      ledger.recentTraces(configured.accountId,configured.generation,peers.map(p=>({...p,displayName:p.name})),
        {runtimeState:state,ownerConflict:conflict,workerHealth:raw?.health});
    const moodEnabled=liveCaps?.moodEnabled!==false;
    const pausedMood=()=>{
      if(!moodEnabled)return{name:'松弛平静',hint:'事件心境已关闭',reason:'',source:'disabled',updatedAt:null,expiresAt:null,enabled:false};
      if(configured&&!backupInProgress){
        try{
          const ownerPeer=!conflict?peers.find(p=>p.chatType==='private'&&p.isMaster===true):null;
          const ms=new MoodState(ledger.db,{namespace:JSON.stringify([configured.accountId,configured.generation]),
            sourceIsRevoked:id=>core.policy?.sourceIsRevoked(id)===true});
          return{...ms.panelSnapshot({ownerChatId:ownerPeer?.chatId??null}),enabled:true};
        }catch{}
      }
      return{...baselineMood(),source:'baseline',updatedAt:null,expiresAt:null,enabled:true};
    };
    const diagnostics={deliveryTraces,ownerConflict:conflict,rollingSummary};
    if(raw)return{...raw,...diagnostics,...(liveCaps?{capabilities:liveCaps}:{})};
    return{
      state,peers,mood:pausedMood(),...diagnostics,
      inbound:[],outbound:[],memories:[],conversations:[],
      ...(liveCaps?{capabilities:liveCaps}:{}),
    };
  };
  const manage=(method,...args)=>{
    if(backupInProgress)throw new Error('正在备份羽羽数据，请稍后重试');
    return running()?runtime[method](...args):withWechatRegistry(path.join(dataDir,'host.sqlite'),configured,registry=>
    createMemoryAdmin({memoryStore:core.store,personDossier,growth:core.growthFor(configured),groupLexicon:core.groupLexicon,registry,config:configured,retrieval:core.retrieval,indexer:core.indexer,embedding:core.embedding})[method](...args));
  };
  const reminderOwner=()=>!ownerConflict(configured)&&pausedPeers().find(peer=>peer.chatType==='private'&&peer.isMaster===true);
  const proactiveStatus=()=>{
    const live=runtime?.proactiveStatus?.();
    if(live)return {...live,ownerConflict:ownerConflict(configured)||live.ownerConflict};
    const owner=!backupInProgress&&reminderOwner();
    return{active:false,ownerConflict:ownerConflict(configured),enabled:proactiveConfig().enabled,paused:proactiveConfig().paused,reminders:owner
      ?reminderStatus(ledger,reminders,{accountId:configured.accountId,chatId:owner.chatId})
      :{pending:[],recent:[]}};
  };
  const nativeTurns=new Map();
  const bindingBySession=ledger.db.prepare('SELECT 1 FROM conversation_bindings WHERE session_id=?');
  function isWechatBoundSession(id){
    return Boolean(id&&(runtime?.sessionKind(id)||bindingBySession.get(id)));
  }
  const canUseNativeMemory=id=>core.store&&!archiveBlocked()&&!isWechatBoundSession(id);
  let tokenUsageWarned=false;
  ctx.on?.('session/event',(session,event)=>{
    if(stopped.signal.aborted||backupInProgress)return;
    if(session?.id){
      if(event.type==='turn/end'||event.type==='agent-preset/selected')nativeTurns.delete(session.id);
      if(event.type==='user/message'&&canUseNativeMemory(session.id)){
        nativeTurns.delete(session.id);
        let preset;
        try{preset=readOptionalService(ctx,'sessionProjections')?.stateOf?.(session,'agentPreset');}catch{}
        preset??=session.ownEvents?.()?.findLast(e=>e.type==='agent-preset/selected')?.data?.agentPreset??session.header?.agentPreset;
        if(preset==='yuyu-v3'&&event.data?.source?.kind==='user'&&Array.isArray(event.data.content))
          nativeTurns.set(session.id,nativeChatTurn(core.store,session,event));
      }
    }
    try{recordChatTokenUsage(ctx,tokenUsageStore,session,event);}catch(error){
      if(!tokenUsageWarned){tokenUsageWarned=true;ctx.logger?.warn?.('[yuyu] recordChatTokenUsage failed: '+redactDiagnostic(error?.message??error));}
    }
  });
  ctx.effect(()=>async()=>{
    stopped.abort();
    archiveController.abort();
    clearInterval(diaryTimer);
    clearInterval(dossierTimer);
    clearTimeout(biliTimer);
    clearTimeout(interestTimer);
    offExtState?.();
    await extensionHost.dispose().catch(()=>{});
    await Promise.all([biliFeed.idle(),boundedWait(Promise.allSettled([interestSync.idle(),identityAlign.idle()])),
      biliControl.idle(),lowPower.dispose().catch(()=>{})]);
    await personDossier?.idle();
    await (diary?.idle?.()??diary?.running?.promise)?.catch?.(()=>{});
    await controls.catch(()=>{});
    try{await stopDesktop();}finally{
      try{await runtime?.stop();}finally{
        try{await whenWorkArchiveIdle(core.native?workMemory:undefined);await workStore?.idle();await core.stop();}finally{ledger.close();}
      }
    }
  },'羽羽 Core lifecycle');
  async function configureBridge(bridge,values){
    const next=applyCapabilityConfig(bridge,values);
    if(originOf(bridge.vision?.baseUrl||DEFAULT_VISION_BASE_URL)!==originOf(next.vision?.baseUrl||DEFAULT_VISION_BASE_URL)){
      delete next.vision.apiKeyFile;
      delete next.vision.apiKey;
    }
    const peersChanged=JSON.stringify(configured?.peers)!==JSON.stringify(next.peers);
    await saveConfig(next);
    const liveOnly=!peersChanged&&Object.keys(values).every(key=>['webSearch','biliBridge','proactive','lowPower'].includes(key));
    if(!liveOnly){
      try{core.updateWechatPolicy(next);seedOwner(next);}
      catch(error){await runtime?.stop();throw error;}
    }
    const restarted=!liveOnly&&Boolean(runtime&&!['stopped','worker-stopped','worker-start-failed','worker-start-timeout','disabled'].includes(runtime.state));
    if(restarted){
      await runtime.stop();
      runtime=undefined;
      stopped.signal.throwIfAborted();
      if(!next.paused)runtime=await boot(next);
    }
    if(values.lowPower!==undefined)await lowPower.onConfigUpdated().catch(()=>{});
    const sync=queueExports();
    return {restarted,sync};
  }
  const wizard=createWechatWizard({
    home:ctx.dshHomePath('yuyu-v3'),signal:stopped.signal,getConfig:()=>configured,saveConfig,diagLog,
    bridgeState:()=>runtime?.state??(configured?'stopped':'disabled'),
    async restart(next){
      await runtime?.stop();
      runtime=undefined;
      core.updateWechatPolicy(next);
      seedOwner(next);
      stopped.signal.throwIfAborted();
      if(!next.paused)runtime=await boot(next);
      queueExports();
    },
  });
  const service=Object.freeze({
    wechatWizard(values,upload){
      stopped.signal.throwIfAborted();
      if(!['applyConfig','importKeys','extractKeys'].includes(values?.op))return wizard(values,upload);
      controls=controls.catch(()=>{}).then(()=>{
        stopped.signal.throwIfAborted();
        if(backupInProgress||core.blocked)throw Error('羽羽正在备份或等待迁移，请稍后重试');
        checkVersion(values.expectedConfigVersion);
        return wizard(values);
      });
      return controls;
    },
    workspaceId:workspace.id,workspacePath:resolvedWorkspacePath,
    get delivery(){return runtime?.state??(configured?.paused?'stopped':'disabled');},
    get memoryEnabled(){return memoryEnabled();},
    get growthEnabled(){return growthEnabled();},
    get growthToolsEnabled(){return growthEnabled()&&configured?.memoryGrowthToolsEnabled===true;},
    // 工具结果裁剪：默认关；阈值固定在 preset 里，宿主只给开关。
    get toolPruneEnabled(){return configured?.toolPrune?.enabled===true;},
    sessionKind(id){return runtime?.sessionKind(id)??'private';},
    isWechatSession:isWechatBoundSession,
    webSearchConfig,
    webSearchStats(){return {...webSearchStats};},
    recordWebSearchStats(delta){
      for(const key of ['calls','ok','failed','blocked','geminiCalls','geminiOk','geminiFailed','linkCalls','linkOk','linkBlocked','linkFailed'])webSearchStats[key]+=delta[key]??0;
      for(const key of ['lastAt','lastMs','lastError'])if(Object.hasOwn(delta,key))webSearchStats[key]=delta[key];
    },
    async geminiWebSearch({query,sessionId,route,timeoutMs}={},signal){
      const resolvedRoute=route?.model?route:ctx.agents?.get?.(sessionId)?.session?.requestHeader?.()?.config??null;
      if(!isGeminiSessionRoute(resolvedRoute))return{ok:false,skipped:true,reason:'not-gemini-session'};
      const apiKey=await resolveGeminiApiKey({credentialsPath:ctx.dshHomePath('.credentials.yaml')});
      if(!apiKey)return{ok:false,skipped:true,reason:'no-api-key'};
      const res=await searchWithGemini({
        query,
        model:resolvedRoute.model,
        apiKey,
        timeoutMs:timeoutMs??webSearchConfig().timeoutMs,
        signal,
      });
      if(res?.usage&&!stopped.signal.aborted&&!backupInProgress){
        try{tokenUsageStore.record({bucket:'background',provider:resolvedRoute.provider||'google',model:resolvedRoute.model,usage:res.usage});}catch{}
      }
      return res;
    },
    recordTokenUsage(entry){
      if(stopped.signal.aborted||backupInProgress)return;
      try{return tokenUsageStore.record(entry);}catch{}
    },
    biliBridgeConfig,
    isBiliExtensionActive:()=>biliExtensionActive(),
    readBiliNotes(opts){
      if(!biliExtensionActive())return Promise.resolve({ok:false,blocked:true,error:'B 站扩展已停用'});
      return biliFeed.readNotes(opts);
    },
    biliStatus(){return biliFeed.status();},
    controlBili,
    biliAdmin(action,values={}){
      checkVersion(values.expectedConfigVersion);
      if(values.expectedConfigVersion!==undefined){values={...values};delete values.expectedConfigVersion;}
      if(action==='status')return biliFeed.status();
      if(action==='controlStatus')return biliControl.status();
      if(action==='interestsStatus')return syncStatus('interests');
      if(action==='alignmentsList')return syncStatus('alignments');
      if(!biliExtensionActive())throw new Error('B 站扩展当前已停用，请先在扩展中心启用后再操作');
      switch(action){
        case 'controlPause':return controlBili('pause',{},{localPanel:true});
        case 'controlResume':return controlBili('resume',{},{localPanel:true});
        case 'controlWake':return controlBili('wakeNow',values.force===undefined?{}:{force:values.force},{localPanel:true});
        case 'controlListen':return controlBili('listenNow',values.force===undefined?{}:{force:values.force},{localPanel:true});
        case 'controlPeakOffload':return controlBili('setPeakOffload',{enabled:values.enabled},{localPanel:true});
      }
      stopped.signal.throwIfAborted();
      if(backupInProgress)throw new Error('正在备份羽羽数据，请稍后重试');
      if(action==='previewAlignment')return identityAlign.previewAlignment(values);
      if(action==='refresh')return biliFeed.refresh({force:true});
      return (async()=>{try{switch(action){
        case 'retryExport':
          if(syncStatus('interests').retryPending||syncStatus('alignments').retryPending)await queueExports();
          return biliSnapshot();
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
    lowPowerAdmin(op,values){
      if(op==='status')return lowPower.admin('status',values);
      stopped.signal.throwIfAborted();
      return lowPower.admin(op,values);
    },
    panelAssets,
    proactiveAdmin(op,values){
      if(op==='status')return proactiveStatus();
      if(op.startsWith('preview')&&(backupInProgress||stopped.signal.aborted||configured?.paused||!runtime)){
        return{ok:true,skipped:true,reason:'paused-or-disabled',targets:[],candidates:[]};
      }
      if(backupInProgress)throw new Error('正在备份羽羽数据，请稍后重试');
      if((op==='reminderCreate'||op==='reminderCancel')&&!stopped.signal.aborted){
        if(running()&&configured?.paused!==true)return runtime.proactiveAdmin(op,values);
        return manageOwnerReminders(reminders,configured?.accountId,reminderOwner(),op,values);
      }
      if(stopped.signal.aborted||configured?.paused||!runtime)throw new Error('微信运行时暂停或未就绪');
      return runtime.proactiveAdmin(op,values);
    },
    memoryContext(id){
      if(canUseNativeMemory(id))return nativeTurns.get(id)?.context()??'';
      return runtime?.memoryContext(id)??'';
    },
    extensionContext(id){return extensionHost.getSessionContext(id);},
    prepareExtensionContext(sessionId,opts){return extensionHost.prepareSessionContext(sessionId,opts);},
    clearExtensionContext(sessionId){extensionHost.clearSessionContext(sessionId);},
    extensionBridge:Object.freeze({
      listTools:()=>extensionHost.listActiveTools(),
      executeTool:(name,args,meta)=>extensionHost.executeTool(name,args,meta),
      subscribeTools:cb=>extensionHost.subscribeTools(cb),
    }),
    extensionRouteHandler:(extId,method,subPath,req,res,opts)=>extensionHost.handleRoute(extId,method,subPath,req,res,opts),
    async extensionsAdmin(op,values={}){
      switch(op){
        case 'list':return extensionHost.snapshot({rescan:values.rescan===true});
        case 'detail':{
          const item=extensionHost.detail(String(values.id??''));
          if(!item)throw new Error(`扩展不存在：${values.id??''}`);
          return {ok:true,extension:item};
        }
        case 'enable':return extensionHost.enable(String(values.id??''),{
          confirmTrust:values.confirmTrust===true,
          approveCapabilities:Array.isArray(values.approveCapabilities)?values.approveCapabilities:null,
        });
        case 'disable':return extensionHost.disable(String(values.id??''));
        case 'reload':return extensionHost.reload(String(values.id??''));
        case 'saveConfig':return extensionHost.setConfig(String(values.id??''),values.config);
        case 'panelData':return extensionHost.getPanelData(String(values.id??''));
        case 'action':return extensionHost.invokePanelAction(String(values.id??''),String(values.actionId??''),values.payload??{});
        default:throw new Error('不支持的扩展管理操作');
      }
    },
    groupRecent(id,args){if(!running())throw new Error('微信运行时未启用');return runtime.groupRecent(id,args);},
    groupAction(id,kind,args,call,signal){
      if(!running())throw new Error('微信运行时未启用');
      return runtime.groupAction(id,kind,args,call,signal);
    },
    privatePrompt(id){return running()?runtime.privatePrompt(id):'';},
    isOwnerSession(id){return Boolean(running()&&runtime.isOwnerSession(id));},
    ownerReminderContext(id,call){return running()?runtime.ownerReminderContext(id,call):null;},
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
    groupRelation(id,input,call){return running()?runtime.groupRelation(id,input,call):undefined;},
    memoryForSession(id){
      if(canUseNativeMemory(id)){
        if(nativeTurns.has(id))return nativeTurns.get(id);
      }else if(runtime)return runtime.memoryForSession(id);
      throw new Error('当前没有可用的可信记忆轮次');
    },
    personaText(id){return requirePersona().textFor(id);},
    personaStyle(id){return requirePersona().styleFor(id);},
    personaStatus(){return persona.status();},
    personaSnapshot(scene='wechat-private',options){return requirePersona().snapshot(scene,options);},
    migrationStatus:core.migrationStatus,
    personaAdmin(op,args={},requestSignal){
      const store=core.personaStore;
      if(!store||core.blocked||backupInProgress||stopped.signal.aborted)throw new Error('羽羽原生人设暂不可用');
      switch(op){
        case 'status':return store.status();
        case 'load':return {...store.load(),runtimeRevision:persona.status().runtimeRevision,trialPresets:TRIAL_PRESETS};
        case 'versions':{
          const {currentVersion,editRevision}=store.status();
          return {ok:true,currentVersion,editRevision,versions:store.listVersions()};
        }
        case 'restore':
        case 'save':{
          const result=store[op](args);
          desktop?.invalidate();
          return result;
        }
        case 'snapshot':return store.createSnapshot(args);
        case 'diff':return store.diff(args.fromVersion,args.toVersion);
        case 'preview':{
          const {scene,mode,text,chars,maxChars,truncated,layers}=store.snapshot(args.scene,args);
          return {ok:true,scene,mode,text,chars,maxChars,truncated,layers};
        }
        case 'trial':{
          if(activeTrials>=2)throw Object.assign(new Error('人设试聊忙碌，最多同时进行两路试聊，请稍后重试'),{code:'persona.trial-busy'});
          const signal=requestSignal?AbortSignal.any([stopped.signal,requestSignal]):stopped.signal;
          activeTrials++;
          return runPersonaTrial({...args,ctx,personaStore:store,signal}).finally(()=>{activeTrials--;});
        }
        default:throw new Error('未知人设操作');
      }
    },
    managementSnapshot(){
      const state=persona.status();
      const personaSummary={initialized:Boolean(state.initialized||state.remote?.initialized),source:state.source??state.last.source,
        editRevision:state.editRevision??null,currentVersion:state.currentVersion??null};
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
      return{version,...bridge,hasWechatConfig:Boolean(configured),configVersion,hostSessionId,capabilities:{webSearch:webSearchConfig(),biliBridge:biliBridgeConfig(),proactive:proactiveConfig(),...capabilities,lowPower:lowPowerConfig()},
        webSearch:{stats:{...webSearchStats}},tokenUsage:bridge.tokenUsage??tokenUsageStore.summary({surfcoreDir}),
        lowPower:lowPower.snapshot(),
        panelAssets:panelAssets.list(),
        bili:biliSnapshot(),nativeBili:extensionHost?.getService('bilibili.runtime')?.fullStatus?.()??null,proactive:proactiveStatus(),memoryEnabled:Boolean(core.store),
        growthEnabled:core.selfGrowth?.enabled()===true,growthToolsEnabled:service.growthToolsEnabled,persona:personaSummary,
        personaIdentity:personaIdentity(),
        migration:{state:core.migrationState,memoryBackend:core.memoryBackend},
        coopanionActive:Boolean(extensionHost?.isActive?.('coopanion')),
        core:{...core.status(),adapters:{wechat:bridge.state,coopanion:getDesktopStatus()}},
        extensions:extensionHost.snapshot(),
        memory:core.store&&!backupInProgress?{...bridge.memory,...manage('memoryAdmin','diagnostics')}:null};
    },
    searchMemory(query,options){return manage('searchMemory',query,options);},
    diagLogs(options={}){
      const op=options?.op==='export'?'export':'list';
      const level=['all','warn','error'].includes(options?.level)?options.level:'all';
      const moduleFilter=typeof options?.module==='string'&&/^[a-zA-Z0-9._-]{1,32}$/.test(options.module)?options.module:'all';
      const limit=Math.max(1,Math.min(400,Math.trunc(Number(options?.limit)||200)));
      const bridge=bridgeSnapshot();
      if(op==='export'){
        const meta={
          pluginVersion:version,
          bridgeState:bridge.state,
          hasWechatConfig:Boolean(configured),
          discovery:configured?configured.discovery!==false:null,
          peersCount:Array.isArray(bridge.peers)?bridge.peers.length:0,
          replyingCount:Array.isArray(bridge.peers)?bridge.peers.filter(p=>p.replying!==false).length:0,
          lastProblem:bridge.lastProblem?.code??null,
          health:bridge.health?{
            state:bridge.health.state,
            lastReadOkAgeSec:bridge.health.lastReadOkAgeSec,
            consecutiveReadFailures:bridge.health.consecutiveReadFailures,
            openCommands:bridge.health.openCommands,
            inboundUnacked:bridge.health.inboundUnacked,
            chats:bridge.health.chats,
            chatsFailing:bridge.health.chatsFailing,
          }:null,
          build:bridge.build?{
            loaded:bridge.build.loaded?.version??null,
            disk:bridge.build.disk?.version??null,
            python:bridge.build.worker?.python??null,
            driverVersion:bridge.build.worker?.driverVersion??null,
            media:bridge.build.media??null,
            transportMatches:bridge.build.transportMatches,
          }:null,
          vision:bridge.vision?{
            enabled:bridge.vision.enabled===true,
            authMode:bridge.vision.authMode??null,
            provider:bridge.vision.provider||null,
            model:bridge.vision.model||null,
            stats:bridge.vision.stats?{
              calls:bridge.vision.stats.calls??0,
              ok:bridge.vision.stats.ok??0,
              failed:bridge.vision.stats.failed??0,
              cached:bridge.vision.stats.cached??0,
              lastError:bridge.vision.stats.lastError??null,
            }:null,
          }:null,
        };
        const text=diagLog.exportText({meta,traces:bridge.deliveryTraces??[],limit,level,module:moduleFilter});
        return {ok:true,fileName:`yuyu-diag-${new Date().toISOString().slice(0,10)}.txt`,text};
      }
      const res=diagLog.query({limit,level,module:moduleFilter});
      const chatLabels={};
      for(const p of bridge.peers??[]){
        const h=chatHashOf(p?.chatId);
        if(h&&p?.name)chatLabels[h]=p.name;
      }
      return {...res,chatLabels};
    },
    modelCenterAdmin(op,values={},signal){
      const run=async()=>{
        stopped.signal.throwIfAborted();
        signal?.throwIfAborted();
        if(op==='saveEmbedding')return service.embeddingAdmin({...values,op:'saveConfig'});
        if(backupInProgress)throw Error('正在备份羽羽数据，请稍后重试');
        checkVersion(values.expectedConfigVersion);
        const bridge=await readBridgeConfig(ctx.dshHomePath('yuyu-v3','bridge.local.json'));
        const before=configVersion;
        const result=await runModelCenter(op,values,signal?AbortSignal.any([signal,stopped.signal]):stopped.signal,{
          ctx,core,bridge,configVersion,bridgeSnapshot,configure:configureBridge,
          biliActive:()=>extensionHost.isActive('bilibili'),biliFile:path.join(biliExtDataDir,'bili.config.json'),
        });
        if(op==='snapshot'||op==='testVision')return result;
        if(configVersion===before)configVersion=bumpVersion.get().version;
        return {...result,configVersion};
      };
      if(op==='snapshot'||op==='testVision')return run();
      controls=controls.catch(()=>{}).then(run);
      return controls;
    },
    embeddingAdmin(values){
      if(backupInProgress||!core.native||!core.embeddingAdmin)throw Error('原生向量服务不可用');
      return core.embeddingAdmin(values);
    },
    async memoryDebug({chatId,chatType,query,archive,useVector},signal){
      if(backupInProgress||!core.native||!core.retrieval?.debugRecall)throw Error('原生记忆不可用');
      let destination;
      if(chatType==='desktop'){
        const accountId=desktop?.config?.accountId;
        const registration=accountId&&core.identity.registration(accountId);
        if(registration&&(!chatId||chatId==='desktop-private'||chatId===accountId))
          destination=core.identity.coopanion({accountId,epoch:registration.epoch});
      }else if(configured){
        destination=withWechatRegistry(hostDbFile,configured,registry=>{
          const peer=registry.list().find(row=>row.chatType===chatType&&row.chatId===chatId);
          if(!peer||chatType==='group'&&(!configured.memoryGroupEnabled||peer.groupMode!=='regular'))return null;
          return core.identity.wechat({accountId:configured.accountId,generation:configured.generation,chatType,chatId,
            senderId:chatId,eventId:'wxdb:preview'});
        });
      }
      if(!destination)throw Error('会话未登记或未授权');
      return {ok:true,...await core.retrieval.debugRecall({destination,query,archive,useVector,signal})};
    },
    memoryAdmin(action,values){return manage('memoryAdmin',action,values);},
    diaryAdmin(action,values){
      if(!diary||backupInProgress)throw new Error('日记需要已启用的羽羽记忆服务');
      if(action==='view')return diary.view(values?.date);
      if(action==='model'){
        const {expectedConfigVersion,...model}=values;
        checkVersion(expectedConfigVersion);
        return diary.setModel(model);
      }
      if(action==='time')return diary.setSchedule({time:values.time,mode:values.mode});
      if(action==='write')return diary.run(values.date,values.book==='both'||!values.book?undefined:values.book,{manual:true,force:values.force===true});
      throw new Error('不支持的日记操作');
    },
    growthAdmin(action,values){
      if(action.startsWith('self-')){
        const op=action.slice(5);
        if(!selfGrowthActions.includes(op))throw new Error('未知个性管理操作');
        if(!core.selfGrowth?.enabled()||backupInProgress)throw new Error('个性成长未启用或正在备份');
        return core.selfGrowth.admin(op,values);
      }
      return manage('growthAdmin',action,values);
    },
    lexiconAdmin(action,values){
      return manage('lexiconAdmin',action,values);
    },
    coreAdmin(action,values={}){
      if(backupInProgress)throw new Error('正在备份羽羽数据，请稍后重试');
      if(action==='pauseDesktop'||action==='resumeDesktop')return controlDesktop(action);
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
        // IdentityService 提交后统一通知 memory engine，微信换主和桌宠解绑走同一失效路径。
        core.identity[method]({channel:'coopanion',accountId,subjectId,...audit});
        return {policyRevision:core.policy.revision};
      }
      throw new Error('不支持的 Core 管理操作');
    },
    // —— 聊天登记（一个微信聊天 = 一个 DSH 会话）——
    listModels(){return listDshModels(ctx);},
    chats(){return runtime?.chats?.()??[];},
    setReplying(chatType,chatId,replying,expectedConfigVersion){
      checkVersion(expectedConfigVersion);
      if(!runtime)throw new Error('微信运行时未启用');
      return runtime.setReplying(chatType,chatId,replying);
    },
    setChatModel(chatType,chatId,selection){
      const pending=controls.catch(()=>{}).then(async()=>{
        stopped.signal.throwIfAborted();
        if(backupInProgress)throw new Error('正在备份羽羽数据，请稍后重试');
        if(!configured)throw new Error('没有已授权的私聊配置');
        if(running())return runtime.setChatModel(chatType,chatId,selection);
        if(!['private','group'].includes(chatType))throw new Error('聊天类型无效');
        if(typeof chatId!=='string'||!chatId.trim())throw new Error('需要指定聊天');
        const cleanChatId=chatId.trim();
        if(!ledger.getChat(configured.accountId,configured.generation,chatType,cleanChatId))throw new Error('聊天不在登记簿里');
        const target=selection==null?null:normalizeModelSelection(selection);
        if(selection!=null&&!target)throw new Error('请选择有效的模型');
        const llm=readOptionalService(ctx,'llm');
        if(target&&typeof llm?.resolveCallConfig==='function'){
          try{await llm.resolveCallConfig(target);}
          catch(error){
            ctx.logger?.warn?.('[yuyu] setChatModel resolveCallConfig failed: '+redactDiagnostic(error?.message??error));
            throw new Error('所选模型当前不可用，请刷新模型列表后重试');
          }
        }
        const bindingKey=createHash('sha256').update(JSON.stringify([configured.accountId,configured.generation,chatType,cleanChatId])).digest('hex');
        const binding=ledger.db.prepare('SELECT session_id FROM conversation_bindings WHERE binding_key=?').get(bindingKey);
        const pausedSessions=(ctx.agents||ctx.sessionController)?new NativeSessions(ctx):null;
        if(target){
          const appliedToSession=Boolean(binding?.session_id&&pausedSessions);
          if(appliedToSession){
            const applied=await pausedSessions.applyModelSelection(binding.session_id,target,stopped.signal,{allowGlobalFallback:false});
            if(!applied)throw new Error('未能把模型应用到当前会话，请稍后重试');
          }
          ledger.setChatDefaultModel(configured.accountId,configured.generation,chatType,cleanChatId,target);
          return{ok:true,chatType,chatId:cleanChatId,defaultModel:target,modelSelection:target,appliedToSession,pendingSession:!binding?.session_id};
        }
        ledger.setChatDefaultModel(configured.accountId,configured.generation,chatType,cleanChatId,null);
        const globalDefault=normalizeModelSelection(ctx.get?.('agentDefaultModel')?.currentSelection?.());
        let appliedToSession=false;
        if(binding?.session_id&&pausedSessions&&globalDefault){
          appliedToSession=await pausedSessions.applyModelSelection(binding.session_id,globalDefault,stopped.signal,{allowGlobalFallback:false}).catch(()=>false);
        }
        return{ok:true,chatType,chatId:cleanChatId,defaultModel:null,modelSelection:appliedToSession?globalDefault:null,appliedToSession,pendingSession:!binding?.session_id};
      });
      controls=pending;
      return pending;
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
        if(!running)return pauseBridge();
        if(runtime&&!['stopped','worker-stopped','worker-start-failed','worker-start-timeout','dispatcher-error'].includes(runtime.state))return;
        await runtime?.stop();
        const bridge=await readBridgeConfig(ctx.dshHomePath('yuyu-v3','bridge.local.json'));
        if(!bridge)throw new Error('没有已授权的私聊配置');
        await saveConfig({...bridge,paused:false});
        core.updateWechatPolicy(configured);
        seedOwner(configured);
        stopped.signal.throwIfAborted();runtime=await boot(configured);
        queueExports();
      });controls=pending;return pending;
    },
    configure(values){
      const expectedConfigVersion=values?.expectedConfigVersion;
      if(values&&typeof values==='object'&&!Array.isArray(values)&&Object.hasOwn(values,'expectedConfigVersion')){
        values={...values};
        delete values.expectedConfigVersion;
      }
      const pending=controls.catch(()=>{}).then(async()=>{
        stopped.signal.throwIfAborted();
        const bridge=await readBridgeConfig(ctx.dshHomePath('yuyu-v3','bridge.local.json'));
        if(expectedConfigVersion!==undefined){
          if(!Number.isSafeInteger(expectedConfigVersion))throw new Error('配置版本必须是整数');
          checkVersion(expectedConfigVersion);
        }
        if(!bridge){
          if(!values||Object.keys(values).length!==1||!Object.hasOwn(values,'lowPower'))throw new Error('没有已授权的私聊配置');
          const patch=values.lowPower;
          if(!patch||typeof patch!=='object'||Array.isArray(patch))throw new Error('lowPower 必须是对象');
          const next=normalizeLowPowerConfig({...standaloneLowPower,...patch});
          await writeFileDurableAtomic(lowPowerFile,JSON.stringify(next,null,2));
          standaloneLowPower=next;
          configVersion=bumpVersion.get().version;
          await lowPower.onConfigUpdated().catch(()=>{});
          return {restarted:false};
        }
        return configureBridge(bridge,values);
      });
      controls=pending;
      return pending.then(async({restarted,sync})=>{
        // Give explicit Bilibili edits a bounded preview, outside the bridge control queue.
        if(Object.keys(values).every(key=>key==='biliBridge'))await boundedWait(sync);
        return {...service.managementSnapshot(),configApplied:true,restarted};
      });
    },
    backupLocal(){
      const pending=controls.catch(()=>{}).then(async()=>{
        stopped.signal.throwIfAborted();
        backupInProgress=true;
        archiveController.abort();
        clearTimeout(interestTimer);
        try{
          await pauseBridge();
          await extensionHost.suspendForBackup();
          await Promise.all([biliControl.idle(),biliFeed.idle(),
            boundedWait(Promise.allSettled([interestSync.idle(),identityAlign.idle()]))]);
          await desktop?.suspend();
          await Promise.allSettled([personDossier?.idle(),diary?.idle()]);
          await whenWorkArchiveIdle(core.native?workMemory:undefined);
          await workStore?.idle();
          await core.pauseMaintenance?.();
          return await backupPausedRuntime(dataDir,ctx.dshHomePath('yuyu-v3','backups',new Date().toISOString().replace(/[:.]/g,'-')),core.directory??(workStore?paths.memoryDir:undefined),
            core.native?paths.personaDir:undefined,paths.extDataDir);
        }finally{
          core.resumeMaintenance?.();
          extensionHost.resumeAfterBackup();
          desktop?.resumeAfterBackup();
          if(!stopped.signal.aborted)archiveController=new AbortController();
          backupInProgress=false;
          scheduleInterestSync();
        }
      });controls=pending;return pending;
    },
    describeSession(id){
      if(persona.turnScene(id)==='desktop-private')return `当前是${personaIdentity(id).botName}桌宠私聊。可信记忆由宿主提供。回复正文只写对用户说的话。如需表情，在最后另起一行附加 [表情:happy]、[表情:sad] 或 [表情:surprised] 中的一项。`;
      const description=runtime?.describeSession(id);
      if(description)return description;
      return canUseNativeMemory(id)?`当前为${personaIdentity(id).botName} DSH 日常聊天。原生长期记忆已启用，可正常记住、更正、遗忘与回忆对话内容；当前对话不直接外发微信。`:null;
    },
    async createTrial(){
      stopped.signal.throwIfAborted();
      const result=await ctx.sessionController.create({workspaceId:workspace.id,agentPreset:'yuyu-v3'});
      stopped.signal.throwIfAborted();return result;
    },
  });
  ctx.provide('yuyu',service);
  ctx.provide(CORE_SERVICE,Object.freeze({protocolVersion:1,status:core.status,snapshot:service.personaSnapshot}));
  const bridgeConfig=configured;
  if(!core.blocked&&bridgeConfig&&!bridgeConfig.paused&&!stopped.signal.aborted)runtime=await boot(bridgeConfig);
  if(diary)diaryTick();
  scheduleBiliRefresh(1500);
  await boundedWait(queueExports());
  setImmediate(()=>{
    Promise.resolve().then(()=>{
      if(!stopped.signal.aborted) return backfillYuyuSessions({store:tokenUsageStore,sessionsDir:ctx.dshHomePath('sessions'),
        signal:stopped.signal,isPaused:()=>backupInProgress});
    }).catch(error=>{ctx.logger?.warn?.('[yuyu] backfillYuyuSessions failed: '+redactDiagnostic(error?.message??error));});
  }).unref();
}

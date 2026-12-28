import { nativeOwnerText, ownerContactIntent } from '../harness/owner-contact-policy.js';
import {redactDiagnostic} from '../text/redact.js';
import {spawn} from 'node:child_process';
import {randomBytes,createHash} from 'node:crypto';
import {mkdir,readFile} from 'node:fs/promises';
import {writeFileDurableAtomic} from './atomic-file.js';
import {existsSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {isSecretText} from '../core/policy.js';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {inboundOriginSql,Ledger} from '../delivery/ledger.js';
import {ChatRegistry} from '../delivery/chat-registry.js';
import {createTransportServer} from '../delivery/transport-server.js';
import {NativeSessions,normalizeModelSelection,readOptionalService} from '../harness/sessions.js';
import {TextDispatcher} from '../harness/text-dispatcher.js';
import {MoodState} from '../harness/mood-state.js';
import {MemoryCoordinator} from '../memory/coordinator.js';
import {createCore} from '../core/service.js';
import {createMemoryAdmin} from '../core/memory-admin.js';
import {WechatMemoryBoundary,readWechatSource} from '../adapters/wechat/memory-boundary.js';
import {MemoryEpisodes} from '../memory/episodes.js';
import {LOADED_BUILD,diskBuild,transportFingerprint} from './build.js';
import {DEFAULT_VISION_BASE_URL,loadVision,originOf,readLegacyVisionKey} from './vision.js';
export {loadVision};
import {createWakeJudge} from '../harness/wake-judge.js';
import {GroupObserver,normalizeGroupObserver} from '../harness/group-observer.js';
import {streamDshText} from './dsh-models.js';
import {createProactiveOutreach,permitsProactive} from '../harness/proactive-outreach.js';
import {backfillReminderSources,createOwnerRemindersStore,manageOwnerReminders} from '../harness/owner-reminders.js';
import {createBiliDynamics} from '../bili/bili-dynamics.js';
import {createBiliShare} from '../bili/bili-share.js';
import {
  applyCapabilityConfig,
  DEFAULT_BILI_BRIDGE,
  DEFAULT_LOW_POWER,
  DEFAULT_PROACTIVE,
  DEFAULT_WEB_SEARCH,
  normalizeBiliBridgeConfig,
  normalizeClosureConfig,
  normalizeCrossTalk,
  normalizeGroupChat,
  normalizeGroupPolicy,
  normalizeLocalFilter,
  normalizeLowPowerConfig,
  normalizeMemorySharing,
  normalizePrivateChatConfig,
  normalizeProactiveConfig,
  normalizeSessionRotation,
  normalizeWebSearchConfig,
  validateBridgeConfig,
} from './config-schema.js';
import {TelemetryTracker} from './telemetry.js';
import {createTokenUsageStore,recordChatTokenUsage} from './token-usage.js';

export {normalizeCrossTalk,normalizeMemorySharing,applyCapabilityConfig,validateBridgeConfig};
export {DEFAULT_BILI_BRIDGE,DEFAULT_LOW_POWER,DEFAULT_PROACTIVE,DEFAULT_WEB_SEARCH,normalizeBiliBridgeConfig,normalizeLowPowerConfig,normalizeProactiveConfig,normalizeWebSearchConfig};
export const configuredPeers=config=>config?[...config.peers,...(config.groups??[]),...(config.testGroup?[config.testGroup]:[])]:[];

export function capabilitiesFromConfig(config){
  if(!config)return null;
  return{
    groupMemory:{enabled:config.memoryGroupEnabled===true,contextTurns:config.memoryGroupContextTurns??12,
      contextChars:config.memoryGroupContextChars??900,recallCharacters:config.memoryGroupRecallCharacters??240,
      autoEpisode:config.memoryGroupAutoEpisode!==false,budgetChars:config.groupContextBudgetChars??1600,
      mentionedTurns:config.memoryGroupMentionedContextTurns??12,activeTurns:config.memoryGroupActiveContextTurns??6,
      mentionedRecallCharacters:config.memoryGroupMentionedRecallCharacters??0,dedupe:config.memoryGroupDedupeContext!==false},
    crossTalk:normalizeCrossTalk(config.crossTalk??{}),
    memorySharing:normalizeMemorySharing(config.memorySharing),
    sessionRotation:normalizeSessionRotation(config.sessionRotation??{}),
    privateChat:normalizePrivateChatConfig(config.privateChat),
    webSearch:normalizeWebSearchConfig(config.webSearch),
    biliBridge:normalizeBiliBridgeConfig(config.biliBridge),
    proactive:normalizeProactiveConfig(config.proactive),
    lowPower:normalizeLowPowerConfig(config.lowPower),
    closure:normalizeClosureConfig(config.closure),
    groupPolicy:normalizeGroupPolicy(config.groupPolicy),
    moodEnabled:normalizeGroupChat(config.groupChat).moodEnabled,
    memoryGrowth:{enabled:config.memoryGrowthEnabled!==false,toolsEnabled:config.memoryGrowthToolsEnabled===true},
    localFilter:normalizeLocalFilter(config.localFilter),
    groupObserver:normalizeGroupObserver(config.groupObserver),
  };
}

// 子进程仅继承 Windows/本地 Python 运行所需环境，不继承模型服务凭据。
export function workerEnvironment(env=process.env){
  const strict=env.YUYU_STRICT_WECHATAUTO_SHA256==='1'?{YUYU_STRICT_WECHATAUTO_SHA256:'1'}:{};
  const names=new Set(['systemroot','windir','temp','tmp','userprofile','localappdata','appdata','programdata','programfiles','programfiles(x86)','commonprogramfiles','path','pathext','comspec']);
  return {...strict,...Object.fromEntries(Object.entries(env).filter(([k])=>names.has(k.toLowerCase()))),PYTHONIOENCODING:'utf-8',PYTHONUTF8:'1',OPENBLAS_NUM_THREADS:'1',OMP_NUM_THREADS:'1',MKL_NUM_THREADS:'1'};
}

export async function readBridgeConfig(file){
  try{return validateBridgeConfig(JSON.parse(await readFile(file,'utf8')));}catch(error){if(error.code==='ENOENT')return null;throw error;}
}

export async function loadWakeJudge(config,visionConfig,ctx=null){
  const judge=config?.groupChat?.wakeJudge??{};
  const enabled=judge.mode==='rules+model';
  if(!enabled)return null;
  const llmRunner=ctx?.get?.('llm')?(req=>streamDshText(ctx,req)):null;
  const baseUrl=judge.baseUrl??DEFAULT_VISION_BASE_URL;
  const origin=originOf(baseUrl);
  const apiKey=!llmRunner&&origin&&origin===originOf(visionConfig?.baseUrl||DEFAULT_VISION_BASE_URL)
    ?await readLegacyVisionKey(visionConfig):'';
  return createWakeJudge({
    provider:judge.provider??'',
    apiKey,
    model:judge.model??'qwen3.8-flash',
    baseUrl,
    timeoutMs:judge.timeoutMs??8000,
    maxChars:judge.maxChars??80,
    llmRunner,
  });
}

export async function startBridge(ctx,workspace,config,{paths={},dataDir=paths.runtimeDir,memoryDir=paths.memoryDir,personaDir=paths.personaDir,embeddingDir=paths.embeddingDir,ownerDir,spawnWorker=spawn,persona=null,core,identityAlign,proactiveServices,tokenUsageStore,extensionHost=null,diagLog=null}={}){
  validateBridgeConfig(config);
  // Standalone transport tests can own an isolated Core. The host injects its long-lived instance.
  const ownsCore=!core;
  core??=await createCore(ctx,{dataDir,memoryDir,personaDir,embeddingDir,config,persona,index:false});
  if(core.blocked){
    if(ownsCore)await core.stop();
    throw new Error('请先完成羽羽记忆迁移或恢复');
  }
  try{return await startWechat(ctx,workspace,config,{dataDir,ownerDir,spawnWorker,core,ownsCore,identityAlign,proactiveServices,tokenUsageStore,extensionHost,diagLog});}
  catch(error){if(ownsCore)await core.stop();throw error;}
}

async function startWechat(ctx,workspace,config,{dataDir,ownerDir,spawnWorker,core,ownsCore,identityAlign,proactiveServices,tokenUsageStore,extensionHost=null,diagLog=null}){
  await mkdir(dataDir,{recursive:true});
  const ledger=new Ledger(path.join(dataDir,'host.sqlite'));
  const reminders=createOwnerRemindersStore(ledger.db);
  backfillReminderSources(ledger,config);
  const ownsTokenUsage=!tokenUsageStore;
  tokenUsageStore??=createTokenUsageStore(ledger.db);
  ledger.requeueLeased();
  const controller=new AbortController();
  const sessions=new NativeSessions(ctx);
  const groupSessions=new NativeSessions(ctx,{preset:'yuyu-v3-group-test'});
  // 常规群会话以前只在配置里有 groups 时才建；自动发现模式下一个群都还没登记时
  // 必须也能建，否则第一批发现的群消息会因为 !sessions 被判 ignored。
  const regularGroupSessions=new NativeSessions(ctx,{preset:'yuyu-v3-group'});
  const peers=configuredPeers(config);
  // 聊天登记簿：配置里的 peers/groups 作种子，真实清单由 transport 自动发现补齐。
  const registry=new ChatRegistry({ledger,accountId:config.accountId,generation:config.generation,seeds:peers,discovery:config.discovery!==false});
  const reminderOwner=()=>registry.list().find(chat=>chat.chatType==='private'&&chat.isMaster===true);
  const {store:memoryStore,persona,embedding,retrieval,indexer,groupLexicon}=core;
  const growth=core.growthFor(config);
  const transportFile=path.join(dataDir,'transport.sqlite');
  const boundary=core.policy?new WechatMemoryBoundary({ledger,policy:core.policy,accountId:config.accountId,
    generation:config.generation,transportFile,
    memoryGroupEnabled:()=>config.memoryGroupEnabled===true,groupLexicon}):null;
  ledger.contactSourceRevoked=id=>ledger.wechatRevoked(id)||core.policy?.sourceIsRevoked?.(id)===true ||
    ledger.db.prepare("SELECT json_extract(payload,'$.kind') AS kind FROM inbox WHERE event_id=?").get(id)?.kind==='revoked';
  // The transport keeps accepting recalls even when the memory engine is disabled.
  ledger.syncWechatRevocations(config.accountId,config.generation,boundary);
  ledger.contactReplayIds=new Set(config.approvedReplayEventIds??[]);
  const boundOwner=reminderOwner();
  if(boundOwner)ledger.contactIntervals({...config,chatId:boundOwner.chatId},Date.now(),{sync:true});
  const episodes=memoryStore&&!core.narrativeState?new MemoryEpisodes({store:memoryStore,ledger,peers,groups:config.groups??[],accountId:config.accountId,generation:config.generation,
   config:{enabled:config.memoryAutoEpisode!==false,idleMs:(Number(config.memoryEpisodeIdleMinutes)||10)*60000,
     groupEnabled:config.memoryGroupEnabled===true&&config.memoryGroupAutoEpisode===true,
     // 自动发现出来的聊天不在启动 peers/groups 快照里，经历的准入必须问登记簿，
     // 否则新聊天的已确认轮次永远结不成经历。
     chatKnown:(chatType,chatId)=>registry.has(chatType,chatId),
     // 名字解析走登记簿而不是启动时的 peers 快照：自动发现的群与成员也要有名字。
     resolveName:(chatId,senderId)=>{
       const chat=registry.get(chatId);
       const known=chat?.members?.[senderId];
       if(known)return known;
       return registry.get(senderId)?.displayName??null;
     }}}):null;
  const memory=memoryStore?new MemoryCoordinator({store:memoryStore,ledger,sessions,workspace,accountId:config.accountId,generation:config.generation,
    signal:controller.signal,retrieval,growth,boundary,registry,memoryGroupEnabled:config.memoryGroupEnabled===true}):null;
  const admin=createMemoryAdmin({memoryStore,personDossier:core.personDossier,growth,groupLexicon,registry,config,retrieval,memory,indexer,embedding,episodes});
  const vision=await loadVision(config.vision,{ctx});
  const wakeJudge=await loadWakeJudge(config,config.vision,ctx);
  const telemetry=new TelemetryTracker({
    file:path.join(dataDir,'telemetry.jsonl'),
    onRecord:diagLog?(ev=>{
      if(!ev)return;
      if(ev.type==='delivery'){
        diagLog.record({
          at:ev.at,
          level:ev.outcome==='failed'?'warn':'info',
          module:'host.delivery',
          stage:ev.stage||'delivery',
          outcome:ev.outcome,
          code:ev.code,
          detail:ev.hint,
          chatType:ev.chatType,
          latencyMs:ev.durationMs,
        });
      }else if(ev.type==='turn'||ev.type==='failure'||ev.type==='leak_blocked'){
        diagLog.record({
          at:ev.at,
          level:ev.outcome==='failed'||ev.type==='failure'||ev.type==='leak_blocked'?'warn':'info',
          module:'host.dispatcher',
          stage:ev.stage||ev.type,
          outcome:ev.outcome||(ev.type==='leak_blocked'?'leak-blocked':undefined),
          code:ev.code||ev.reason,
          detail:ev.hint,
          chatType:ev.chatType,
          bubbles:ev.bubbles,
          latencyMs:ev.durationMs,
        });
      }else if(ev.type==='wake'){
        diagLog.record({
          at:ev.at,
          level:'info',
          module:'host.wake',
          stage:'wake',
          outcome:ev.trigger,
          chatType:ev.chatType,
        });
      }
    }):null,
  });
  const privateChat=normalizePrivateChatConfig(config.privateChat);
  const closure=normalizeClosureConfig(config.closure);
  const groupPolicy=normalizeGroupPolicy(config.groupPolicy);
  const localFilter=normalizeLocalFilter(config.localFilter);
  const groupChat=normalizeGroupChat(config.groupChat);
  const moodState=new MoodState(ledger.db,{namespace:JSON.stringify([config.accountId,config.generation]),
    sourceIsRevoked:id=>core.policy?.sourceIsRevoked(id)===true});
  const onSelfEmotion=({chatId,chatType,text,eventId})=>{
    if(!groupChat.moodEnabled||controller.signal.aborted)return;
    try{
      moodState.recordEvent({kind:'self-emotion',chatId,chatType,
        isMaster:chatType==='private'&&registry.get(chatId)?.isMaster===true,emotion:text,sourceId:eventId});
    }catch{ctx.logger?.warn('羽羽心境更新暂未完成');}
  };
  const groupObserverConfig=normalizeGroupObserver(config.groupObserver);
  const groupCapture={
    continuous:groupChat.continuous,
    chance:groupChat.enabled&&!groupChat.quiet&&!(groupChat.continuous&&groupChat.wakeJudge?.mode==='rules+model')?groupChat.freeChatChance:0,
    maxAgeMs:config.maxAgeMs??180_000,
    mention:groupChat.continuous?12:Math.min(config.memoryGroupMentionedContextTurns??4,4),
    sample:groupChat.continuous?12:Math.min(config.memoryGroupActiveContextTurns??3,3),
  };
  // 会话建好之后按聊天名命名：宿主只有 live 会话能改名，sessionController.rename
  // 会先 resolveAgent 冷恢复，所以这条路径对新会话和旧会话都成立。
  const renameSession=async(sessionId,title,signal)=>{
    signal?.throwIfAborted?.();
    await ctx.sessionController.rename({sessionId,title});
  };
  let transportReady=false;
  const proactiveActive=()=>Boolean(proactiveServices&&transportReady&&!controller.signal.aborted&&proactiveServices.active());
  const canSendProactive=event=>proactiveActive()&&permitsProactive(event,registry.get(event.chatId),
    proactiveServices.config(),proactiveServices.biliConfig(),Date.now(),ledger.ownerContactBlock(event));
  let triggerTick=()=>{};
  const dispatcher=new TextDispatcher({ledger,sessions,groupSessions,regularGroupSessions,workspace,...config,peers,registry,renameSession,signal:controller.signal,memory,groupLexicon,vision,wakeJudge,persona,episodes,identityAlign,groupChat,groupObserverConfig,boundary,sparseGroupCapture:true,deferGroupContext:true,canDispatchProactive:canSendProactive,extensionHost,
   moodState,diary:core.diary,selfGrowth:core.selfGrowth,
   requireGroupReplyFormat:true,groupToolReplies:true,privateToolReplies:privateChat.toolReplies,batchReplies:true,transportFile,
   inboundCoalesceMs:config.inboundCoalesceMs??4000,inboundCoalesceMaxWaitMs:config.inboundCoalesceMaxWaitMs??8000,
   onInboundReady:()=>triggerTick(),
   closure,groupPolicy,localFilter,telemetry,
   memoryGroup:config.memoryGroupEnabled===true,historyRecall:['surfcore','native'].includes(core.memoryBackend)&&Boolean(core.dialogue),
   memoryGroupRecallCharacters:config.memoryGroupRecallCharacters??240,
   groupContextTurns:config.memoryGroupEnabled===true?(config.memoryGroupContextTurns??12):0,
   groupContextChars:groupChat.continuous?6000:(config.memoryGroupContextChars??900),
   // dev.79：默认上下文从「2 条 / 0 条 / 1000 字」提到「12 / 6 / 1600」，代价是多几百字上下文，
   // 换来的是她能看懂群里刚才在聊什么（实测旧默认只覆盖 11~15 个字，等于没给）。
   groupContextBudgetChars:groupChat.continuous?6000:(config.groupContextBudgetChars??1600),
   memoryGroupMentionedContextTurns:groupCapture.mention,
   memoryGroupActiveContextTurns:groupCapture.sample});
  let proactiveOutreach;
  if(proactiveServices){
    const {biliApi,biliFeed,biliConfig,config:proactiveConfig}=proactiveServices;
    const dispatch=event=>dispatcher.dispatchProactive(event);
    const biliDynamics=biliApi?createBiliDynamics({dataDir,biliApi,config:biliConfig,dispatch,ledger,accountId:config.accountId,generation:config.generation,
      enabled:()=>proactiveActive()&&proactiveConfig().enabled&&!proactiveConfig().paused&&biliConfig().enabled,
      canTarget:peer=>permitsProactive({proactiveKind:'bili-dynamic',chatType:peer?.chatType},peer,proactiveConfig(),biliConfig(),Date.now()),
      targets(){
        const settings=biliConfig();
        const owner=registry.list().find(peer=>peer.chatType==='private'&&peer.isMaster===true);
        const groups=settings.dynamicsAllowedGroups.map(chatId=>{
          const peer=registry.get(chatId);
          return peer?.chatType==='group'?peer:{chatType:'group',chatId,replying:false};
        });
        return settings.dynamicsAllowOwnerPrivate&&owner?[owner,...groups]:groups;
      }}):null;
    const binding={dataDir,ledger,accountId:config.accountId,generation:config.generation,dispatch};
    const biliShare=biliFeed?createBiliShare({...binding,biliFeed,config:biliConfig}):null;
    const recentOwnerSnippet=(peer)=>{
      if(!peer||peer.chatType!=='private'||peer.isMaster!==true)return null;
      const since=Date.now()-86_400_000;
      const rows=ledger.db.prepare(`SELECT i.event_id,i.payload,i.received_at,
          (SELECT o.text FROM outbox o WHERE o.event_id=i.event_id AND o.status='confirmed' ORDER BY o.bubble DESC LIMIT 1) AS reply_text
        FROM inbox i
        WHERE i.event_id GLOB 'wxdb:*'
          AND json_extract(i.payload,'$.accountId')=? AND json_extract(i.payload,'$.generation')=?
          AND json_extract(i.payload,'$.chatType')='private' AND json_extract(i.payload,'$.chatId')=?
          AND json_extract(i.payload,'$.kind')='text'
          AND json_extract(i.payload,'$.sentAt')>=?
        ORDER BY json_extract(i.payload,'$.sentAt') DESC LIMIT 4`)
        .all(config.accountId,config.generation,peer.chatId,since);
      const sourceIds=[];
      const ownerMessages=[];
      const lines=[];
      let latestSentAt=0;
      for(const row of rows){
        if(ledger.contactReplayIds.has(row.event_id)||boundary?.sourceRevoked?.(row.event_id))continue;
        let payload;
        try{payload=JSON.parse(row.payload);}catch{continue;}
        const text=String(payload.text??'').replace(/\s+/gu,' ').trim();
        if(!text||!nativeOwnerText(payload,peer.chatId)||ownerContactIntent(text,payload.sentAt).suppress)continue;
        const sentAt=Number(payload.sentAt??row.received_at??0);
        if(sentAt>latestSentAt)latestSentAt=sentAt;
        sourceIds.push(row.event_id);
        ownerMessages.push(text);
        const reply=String(row.reply_text??'').replace(/\s+/gu,' ').trim();
        lines.unshift(`主人：${text.slice(0,120)}${reply?` → 羽羽：${reply.slice(0,80)}`:''}`);
        if(ownerMessages.length>=3)break;
      }
      if(!lines.length)return null;
      return{text:lines.join('；').slice(0,420),sourceIds,latestSentAt,ownerMessages};
    };
    proactiveOutreach=createProactiveOutreach({...binding,biliDynamics,biliShare,biliConfig,config:proactiveConfig,reminders,
      chats:()=>registry.list(),active:proactiveActive,closureMaterial:(peer,options)=>dispatcher.proactiveClosure(peer,options),
      recentSnippet:recentOwnerSnippet,
      sourceRevoked:id=>ledger.wechatRevoked(id)||(boundary?boundary.sourceRevoked(id):!ledger.db||!readWechatSource(ledger.db,config,id)),
      reminderSourceInvalid:id=>{
      const source=boundary?boundary.source(id):ledger.db&&readWechatSource(ledger.db,config,id);
      return source?.chatType!=='private'||source.senderId!==source.chatId||!registry.get(source.chatId)?.isMaster;
    },
      threadFollowups:(peer,at)=>{
        const destination=core.policy?.identity.wechatOwner({...config,chatId:peer.chatId});
        return growth?.threadFollowups(destination,at)??[];
      }});
    await proactiveOutreach.load().catch(()=>{});
  }
  const summarizeRunner=ctx?.get?.('llm')?(req=>streamDshText(ctx,req)):null;
  const groupObserver=groupChat.continuous
    ?new GroupObserver({
      ledger,boundary,registry,accountId:config.accountId,generation:config.generation,maxAgeMs:config.maxAgeMs??180_000,
      config:groupObserverConfig,groupGate:dispatcher.groupGate,groupAdmission:dispatcher.groupAdmission,wakeJudge,summarizeRunner,telemetry,
      growth,groupLexicon,memoryStore,memoryGroupEnabled:config.memoryGroupEnabled===true,
      resolveMemberName:(peer,senderId)=>dispatcher.memberName(peer,senderId),
      isMasterSender:senderId=>dispatcher.isMasterSender(senderId),
      isGroupQuiet:chatId=>dispatcher.isGroupQuietChat(chatId),
      hasActiveClosure:(chatId,nowMs)=>{
        const c=closure.enabled?ledger.getClosure(createHash('sha256').update(JSON.stringify([config.accountId,config.generation,'group',chatId])).digest('hex')):null;
        return Boolean(c&&c.reopened_at==null&&Number(c.cooldown_until)>nowMs);
      },
      onWake:()=>triggerTick(),
      signal:controller.signal,
    })
    :null;
  dispatcher.setGroupObserver(groupObserver);
  const token=randomBytes(32).toString('hex');
  // 自动发现回填：把「登记了这个聊天」变成「一定有对应的 DSH 会话」。
  // 串行跑，失败只记日志不重试风暴；下一次 timer 会自然重试。
  let sessionSweep=Promise.resolve();
  const ensureAllSessions=({includeGroups=false}={})=>{
    sessionSweep=sessionSweep.then(async()=>{
      if(stopping||controller.signal.aborted)return;
      for(const chat of registry.list()){
        if(chat.chatType==='group'&&!includeGroups)continue;
        if(controller.signal.aborted)return;
        const bindingKey=createHash('sha256').update(JSON.stringify([config.accountId,config.generation,chat.chatType,chat.chatId])).digest('hex');
        if(ledger.db.prepare('SELECT 1 FROM conversation_bindings WHERE binding_key=?').get(bindingKey))continue;
        try{await dispatcher.ensureSession(chat);}
        catch(error){console.error('[yuyu] ensure session failed',redactDiagnostic(error?.message??error));continue;}
      }
    }).catch(error=>console.error('[yuyu] session sweep failed',redactDiagnostic(error?.message??error)));
    return sessionSweep;
  };
  const onDiscover=async chats=>{
    const result=registry.upsertDiscovered(chats);
    if(memoryStore?.syncPersonNames){
      try{
        const privatePairs=[];
        const groupPairs=[];
        for(const chat of chats){
          if(chat?.chatType==='private'&&typeof chat.displayName==='string'){
            const name=chat.displayName.replace(/\s+/gu,' ').trim();
            if(name&&name!==chat.chatId)privatePairs.push([chat.chatId,name]);
          }
          if(chat?.chatType==='group'&&chat.members&&typeof chat.members==='object'){
            for(const [uid,label] of Object.entries(chat.members)){
              if(typeof uid!=='string'||!uid||typeof label!=='string')continue;
              const name=label.replace(/\s+/gu,' ').trim();
              if(name&&name!==uid)groupPairs.push([uid,name]);
            }
          }
        }
        if(privatePairs.length)memoryStore.syncPersonNames(privatePairs,{overwrite:true});
        if(groupPairs.length)memoryStore.syncPersonNames(groupPairs);
      }catch(error){console.error('[yuyu] sync person names failed',redactDiagnostic(error?.message??error));}
    }
    if(result.created||result.updated)ensureAllSessions();
    return result;
  };
  // 一次性迁移（v4→v5）：老版本是「两个固定白名单聊天」，用户要的是
  // 「清空现在的会话重新加一遍」。升级后第一次启动时把旧绑定全部解绑、
  // 旧会话归档（宿主没有 delete，归档是唯一可逆的隐藏手段），
  // 随后 ensureAllSessions 按聊天名重建一套干净的。
  const retireLegacySessions=async()=>{
    const rows=ledger.clearBindings(config.accountId,config.generation);
    if(!rows.length)return{unbound:0,archived:0};
    const archived=[];
    for(const row of rows){
      try{ctx.workspaceRegistry.archiveSession(row.session_id,{stopActivity:true});archived.push(row.session_id);}
      catch(error){console.error('[yuyu] archive legacy session failed',redactDiagnostic(error?.message??error));}
    }
    return{unbound:rows.length,archived:archived.length};
  };
  let server;
  const canRememberGroup=chatId=>{
    const chat=registry.get(chatId);
    return config.memoryGroupEnabled===true&&chat?.chatType==='group'&&chat.groupMode==='regular'&&chat.replying===true;
  };
  // The group anchor links capture sources for revocation. Only quotedSourceId identifies a reply.
  const followupFields=`json_extract(payload,'$.groupAnchorId') AS origin_id,json_extract(payload,'$.text') AS body,
    json_extract(payload,'$.senderId') AS sender_id,json_extract(payload,'$.sentAt') AS occurred_at,
    json_extract(payload,'$.quotedSourceId') AS quoted_source_id,json_extract(payload,'$.isQuote') AS is_quote,
    json_extract(payload,'$.quotedSenderId') AS quoted_sender_id`;
  const readFollowup=ledger.db.prepare(`SELECT event_id,${followupFields} FROM inbox
    WHERE ${inboundOriginSql}
      AND json_extract(payload,'$.accountId')=? AND json_extract(payload,'$.generation')=?
      AND json_extract(payload,'$.chatType')=? AND json_extract(payload,'$.chatId')=?
      AND json_extract(payload,'$.kind')='text' AND json_extract(payload,'$.senderId')<>?
      AND json_extract(payload,'$.sentAt')>? AND json_extract(payload,'$.sentAt')<=?
    ORDER BY occurred_at,rowid LIMIT ?`);
  const wechatFollowup=({accountId,epoch,chatType,chatId},after,through)=>{
    if(controller.signal.aborted||accountId!==config.accountId||epoch!==config.generation||
      (chatType==='group'&&!canRememberGroup(chatId)))return null;
    const usable = row => typeof row.body === 'string' && row.body.trim() && !isSecretText(row.body) &&
      !core.policy?.sourceIsRevoked(row.event_id) && (!row.origin_id || !core.policy?.sourceIsRevoked(row.origin_id));
    const params=[accountId,epoch,chatType,chatId,accountId,after,through];
    if(chatType!=='group'){
      for(const row of readFollowup.iterate(...params,-1))if(usable(row))return row;
      return;
    }
    const candidates=readFollowup.all(...params,12);
    if(!existsSync(transportFile))return candidates;
    let db;
    try {
      db = new DatabaseSync(transportFile, {readOnly:true});
      const rows = db.prepare(`SELECT source_id AS event_id,${followupFields}
        FROM observations
        WHERE json_extract(payload,'$.accountId')=? AND json_extract(payload,'$.generation')=?
          AND json_extract(payload,'$.chatId')=? AND json_extract(payload,'$.chatType')='group'
          AND json_extract(payload,'$.disposition')='text' AND json_extract(payload,'$.sourceType')='文本'
          AND json_extract(payload,'$.senderId')<>?
          AND json_extract(payload,'$.sentAt')>? AND json_extract(payload,'$.sentAt')<=?
        ORDER BY occurred_at,rowid LIMIT 12`).all(accountId,epoch,chatId,accountId,after,through);
      candidates.push(...rows);
    } catch (error) {
      // The transport can be creating its database while the host starts.
      if (!/no such table: observations|unable to open database file/u.test(error.message)) throw error;
    } finally { db?.close(); }
    return candidates;
  };
  try{
    core.dialogue?.importWechat(ledger,config,{canRememberGroup});
    server=await createTransportServer({ledger,...config,token,registry,onDiscover,boundary,transportFile,dialogue:core.dialogue,canSendProactive,
      shareArchive:core.wechatShareArchive,groupAdmission:dispatcher.groupAdmission,canRememberGroup,pairGroupMemory:config.memoryGroupAutoEpisode===true,
      pairPrivateMemory:config.memoryAutoEpisode!==false,
      onDeliveryEvent:ev=>telemetry.record({type:'delivery',...ev})});
  }catch(error){ledger.close();throw error;}
  const spawnedAt=Date.now();
  let state='starting',stateSince=spawnedAt,timer=null,observerTimer=null,proactiveTimer=null,startupTimer,active=Promise.resolve(),stopping=false,stopPromise,lastProblem=null,lastSnapshot,workerHealth=null,workerHello=null,healthTimer=null,statusWrittenAt=0;
  const statusFile=path.join(dataDir,'status.json');
  let statusWrites=Promise.resolve();
  const ageSeconds=(stamp,now=Date.now())=>Number.isFinite(stamp)?Math.max(0,Math.round((now-stamp)/1000)):null;
  const numberOrNull=value=>Number.isFinite(value)?Math.round(value):null;
  const counter=value=>Number.isSafeInteger(value)&&value>=0?value:null;
  const sanitizeHealth=item=>({
    chats:counter(item.chats),chatsFailing:counter(item.chatsFailing),
    storageBytes:counter(item.storageBytes),storageLimitBytes:counter(item.storageLimitBytes),
    storageWarning:item.storageWarning===true,oversizedEvents:counter(item.oversizedEvents),
    openCommands:counter(item.openCommands),discoveryCount:counter(item.discoveryCount),
    at:numberOrNull(item.at),readAttempts:numberOrNull(item.readAttempts),
    lastReadOkAt:numberOrNull(item.lastReadOkAt),lastReadFailureAt:numberOrNull(item.lastReadFailureAt),
    lastReadFailureCode:typeof item.lastReadFailureCode==='string'&&/^[a-zA-Z-]{1,40}$/.test(item.lastReadFailureCode)?item.lastReadFailureCode:null,
    consecutiveReadFailures:numberOrNull(item.consecutiveReadFailures),
    inboundUnacked:numberOrNull(item.inboundUnacked),oldestInboundAt:numberOrNull(item.oldestInboundAt)
  });
  // 握手允许两种形状：{build:{…}}（新）与把 build_info 摊平在顶层（dev.19 及更早）。
  const sanitizeHello=item=>{
    const raw=item.build&&typeof item.build==='object'?item.build:item;
    const python=typeof raw.python==='string'?raw.python.slice(0,40):null;
    const driverVersion=typeof raw.driverVersion==='string'&&/^[0-9a-zA-Z._-]{1,32}$/.test(raw.driverVersion)?raw.driverVersion:null;
    const transportHash=typeof raw.transportHash==='string'&&/^[a-f0-9]{64}$/.test(raw.transportHash)?raw.transportHash:null;
    return{
      owner:item.owner&&typeof item.owner==='object'?{held:item.owner.held===true,acquiredAt:numberOrNull(item.owner.acquiredAt)}:null,
      media:item.media&&typeof item.media==='object'?{enabled:item.media.enabled===true,keyReady:item.media.keyReady===true}:null,
      build:python||transportHash?{python,driverVersion,transportHash,startedAt:numberOrNull(raw.startedAt)}:null
    };
  };
  // 只读数据库派生积压；库已关闭时返回 null，不抛给面板。
  const backlogSummary=()=>{
    try{
      const inbound=ledger.db.prepare("SELECT count(*) AS open, min(json_extract(payload,'$.sentAt')) AS oldest FROM inbox WHERE state IN ('received','processing')").get();
      const outbound=ledger.db.prepare("SELECT count(*) AS open, min(json_extract(i.payload,'$.sentAt')) AS oldest FROM outbox AS o JOIN inbox AS i ON i.event_id=o.event_id WHERE o.status IN ('pending','leased','executing','unknown')").get();
      return{inboundOpen:inbound.open,oldestInboundAgeSec:ageSeconds(inbound.oldest),outboundOpen:outbound.open,oldestOutboundAgeSec:ageSeconds(outbound.oldest)};
    }catch{return null;}
  };
  // 最近异常（lastProblem）与当前健康分开：这里给的是「持续采集是否正常」的证据。
  const healthSummary=()=>{
    const at=Date.now();
    return{
      at,state:state==='ready'&&workerHealth?.chatsFailing?'chat-unavailable':state,stateSince,stateAgeSec:ageSeconds(stateSince,at),
      lastReadOkAt:workerHealth?.lastReadOkAt??null,lastReadOkAgeSec:ageSeconds(workerHealth?.lastReadOkAt??null,at),
      lastReadFailureAt:workerHealth?.lastReadFailureAt??null,lastReadFailureCode:workerHealth?.lastReadFailureCode??null,
      consecutiveReadFailures:workerHealth?.consecutiveReadFailures??null,readAttempts:workerHealth?.readAttempts??null,
      chats:workerHealth?.chats??null,chatsFailing:workerHealth?.chatsFailing??null,
      storageBytes:workerHealth?.storageBytes??null,storageLimitBytes:workerHealth?.storageLimitBytes??null,
      storageWarning:workerHealth?.storageWarning??null,oversizedEvents:workerHealth?.oversizedEvents??null,
      inboundUnacked:workerHealth?.inboundUnacked??null,oldestInboundAt:workerHealth?.oldestInboundAt??null,
      openCommands:workerHealth?.openCommands??null,discoveryCount:workerHealth?.discoveryCount??null,
      backlog:backlogSummary(),
      worker:{pid:child?.pid??null,alive:child?child.exitCode===null&&!stopping:false,startedAt:spawnedAt,uptimeSec:ageSeconds(spawnedAt,at)},
      owner:workerHello?.owner??null
    };
  };
  const buildSummary=()=>{
    const disk=diskBuild(),transport=transportFingerprint(),worker=workerHello?.build??null;
    return{loaded:LOADED_BUILD,disk,worker,media:workerHello?.media??null,transportDisk:{hash:transport.value,files:transport.files},
      packageMatches:Boolean(LOADED_BUILD.version&&disk.version&&LOADED_BUILD.version===disk.version),
      transportMatches:Boolean(transport.value&&worker?.transportHash&&transport.value===worker.transportHash)};
  };
  const writeStatus=()=>{
    statusWrittenAt=Date.now();
    let payload;
    try{payload=JSON.stringify({version:1,state,at:new Date().toISOString(),mode:config.testGroup?'test-private-and-group':config.mode,lastProblem,health:healthSummary(),build:buildSummary()});}catch{return;}
    statusWrites=statusWrites.then(()=>writeFileDurableAtomic(statusFile,payload,{mode:0o600})).catch(()=>{});
  };
  const record=value=>{
    const changed=value!==state;
    if(changed){state=value;stateSince=Date.now();}
    if(value.startsWith('blocked')||['deferred:draft-busy','source-unavailable','chat-unavailable','storage-capacity','worker-stopped','dispatcher-error','worker-start-failed','worker-start-timeout'].includes(value))lastProblem={code:value,at:new Date().toISOString()};
    if(value==='confirmed')lastProblem=null;
    if(changed&&diagLog){
      const level=(value.startsWith('blocked')||['source-unavailable','chat-unavailable','storage-capacity','worker-stopped','dispatcher-error','worker-start-failed','worker-start-timeout'].includes(value))?'warn':'info';
      diagLog.record({level,module:'host.bridge',stage:'state',outcome:value});
    }
    writeStatus();
  };
  let child;
  try{
    child=spawnWorker(config.pythonPath,[fileURLToPath(new URL('../../transport/python/worker_main.py',import.meta.url))],{windowsHide:true,env:workerEnvironment(),stdio:['pipe','pipe','pipe']});
  }catch(error){await server.close();ledger.close();throw error;}
  let resolveExit;
  const exited=new Promise(resolve=>{resolveExit=resolve;});
  const pause=value=>{transportReady=false;server.pause();controller.abort();clearInterval(timer);clearInterval(observerTimer);clearInterval(proactiveTimer);record(value);};
  child.on('error',()=>{clearTimeout(startupTimer);pause('worker-start-failed');resolveExit();});
  child.on('exit',()=>{clearTimeout(startupTimer);if(!stopping)pause('worker-stopped');resolveExit();});
  startupTimer=setTimeout(()=>{pause('worker-start-timeout');child.kill();},30000);startupTimer.unref();
  // SDK 可能往 stdout 打诊断。只识别结构化状态，不转发正文、路径或堆栈。
  let buffer='';
  child.stdout.on('data',data=>{
    buffer+=data.toString('utf8');
    if(buffer.length>65536){pause('worker-output-limit');child.stdin.end();return;}
    let end;
    while((end=buffer.indexOf('\n'))>=0){
      const line=buffer.slice(0,end);buffer=buffer.slice(end+1);
      try{
        const item=JSON.parse(line);
        if(item.type==='health'){if(!stopping){workerHealth=sanitizeHealth(item);if(Date.now()-statusWrittenAt>1000)writeStatus();}continue;}
        if(item.type==='hello'){if(!stopping)workerHello=sanitizeHello(item);continue;}
        if(item.type==='log'){if(!stopping&&diagLog)diagLog.record({...item,module:typeof item.module==='string'&&item.module.startsWith('worker')?item.module:'worker'});continue;}
        if(item.type!=='state'||typeof item.state!=='string'||!/^[a-zA-Z0-9:-]{1,80}$/.test(item.state))continue;
        record(item.state);
        if(item.state==='ready'&&!timer&&!controller.signal.aborted){
          transportReady=true;
          clearTimeout(startupTimer);
          if(ownsCore)indexer?.start();
          // v4→v5 的首次启动：先退休旧会话，再按聊天名重建。
          // 只在迁移那一次跑；之后启动不再动用户已有的会话。
          if(ledger.migratedFrom===4){
              active=(async()=>{const retired=await retireLegacySessions();console.error('[yuyu] legacy sessions retired',retired);await ensureAllSessions();})()
              .catch(error=>console.error('[yuyu] legacy retirement failed',redactDiagnostic(error?.message??error)));
          }
          let consecutiveTickErrors=0;
          const tick=()=>{
            if(dispatcher.busy)return;
            active=dispatcher.tick().then(()=>{consecutiveTickErrors=0;}).catch(error=>{
              consecutiveTickErrors++;
              const summary=redactDiagnostic(error?.message??String(error??'unknown')).slice(0,140);
              console.error('[yuyu] dispatcher tick failed ('+consecutiveTickErrors+'):',summary);
              workerDiagnostics.push({at:Date.now(),category:'dispatcher-error',summary});
              if(workerDiagnostics.length>10)workerDiagnostics.shift();
              diagLog?.record({level:'error',module:'host.dispatcher',stage:'tick',outcome:'error',reason:summary});
              if(!stopping&&consecutiveTickErrors>=3)pause('dispatcher-error');
            });
          };
          triggerTick=tick;
    tick();timer=setInterval(tick,250);timer.unref();
          if(proactiveOutreach){
            proactiveTimer=setInterval(()=>proactiveOutreach.tick(),15_000);
            proactiveTimer.unref();
          }
          if(groupObserver){
            const obsTick=()=>{if(!stopping&&!controller.signal.aborted)groupObserver.tick().catch(err=>console.error('[yuyu] group observer failed',redactDiagnostic(err?.message??err)));};
    observerTimer=setInterval(obsTick,1000);observerTimer.unref();
          }
        }
      }catch{}
    }
  });
  const workerDiagnostics=[];
  let stderrBuf='';
  const recordStderrLines=text=>{
    const lines=redactDiagnostic(text)
      .split(/\r?\n/).map(line=>line.trim()).filter(Boolean);
    const tail=lines.find(line=>/(Error|Exception|Traceback|Failed|Timeout)/i.test(line))??lines.at(-1);
    if(!tail)return;
    const summary=tail.slice(0,140);
    const category=/Traceback|Error|Exception/i.test(summary)?'python-exception':'stderr';
    workerDiagnostics.push({at:Date.now(),category,summary});
    if(workerDiagnostics.length>10)workerDiagnostics.shift();
    diagLog?.record({level:category==='python-exception'?'error':'warn',module:'worker.stderr',stage:category,reason:summary});
  };
  const pushStderrDiag=chunk=>{
    stderrBuf+=chunk.toString('utf8');
    if(stderrBuf.length>8192){
      recordStderrLines(stderrBuf);
      stderrBuf='';
      return;
    }
    const lastNl=stderrBuf.lastIndexOf('\n');
    if(lastNl>=0){
      recordStderrLines(stderrBuf.slice(0,lastNl+1));
      stderrBuf=stderrBuf.slice(lastNl+1);
    }
  };
  child.stderr.on('data',pushStderrDiag);
  child.stderr.on('end',()=>{if(stderrBuf.trim()){recordStderrLines(stderrBuf);stderrBuf='';}});
  child.stdin.on('error',()=>{});
  child.stdin.write(JSON.stringify({...config,vision:undefined,groupCapture,dataDir,ownerDir,url:server.url,token})+'\n');
  record('starting');
  // 心跳：即使状态不变，也把最近读取成功时间与积压写进 status.json，便于外部诊断。
  healthTimer=setInterval(()=>{if(!stopping)writeStatus();},10000);healthTimer.unref();
  const recentDeliveries=ledger.db.prepare(`
    SELECT substr(i.event_id,6,12) AS id,
      json_extract(i.payload,'$.sentAt') AS sentAt,
      json_extract(i.payload,'$.chatType') AS chatType,
      i.state AS inbound,
      (SELECT json_group_array(status) FROM outbox WHERE event_id=i.event_id) AS outbound
    FROM inbox AS i
    WHERE json_extract(i.payload,'$.accountId')=?
      AND json_extract(i.payload,'$.generation')=?
      AND (json_extract(i.payload,'$.chatType')||':'||json_extract(i.payload,'$.chatId')) IN (SELECT value FROM json_each(?))
    ORDER BY i.rowid DESC LIMIT 15`);
  const snapshot=({peersOnly=false}={})=>{
    if(stopping)return{...lastSnapshot,state,lastProblem};
    // 面板要的是「一个聊天一个会话」的全景：登记的聊天 + 它对应的会话。
    const chats=registry.list({cached:peersOnly});
    if(peersOnly)return{peers:chats};
    const bindings=ledger.listBindings(config.accountId,config.generation);
    const activityByChat=ledger.peerActivity(config.accountId,config.generation);
    const sessionOf=chatId=>bindings.find(row=>row.chat_id===chatId)?.session_id??null;
    const modelOf=sessionId=>{
      if(!sessionId)return null;
      const live=sessions.peekModelSelection(sessionId);
      if(live){sessionModels.set(sessionId,live);return live;}
      if(sessionModels.has(sessionId))return sessionModels.get(sessionId);
      warmSessionModel(sessionId);
      return null;
    };
    const masterPeer=chats.find(chat=>chat.chatType==='private'&&chat.isMaster===true)??null;
    const hasOwnerConflict=config.peers.filter(p=>p.isMaster===true).length>1||Boolean(core.identity?.wechatOwnerConflict?.(config.accountId));
    const moodEnabled=groupChat.moodEnabled!==false;
    const mood=moodEnabled
      ?{...moodState.panelSnapshot({ownerChatId:hasOwnerConflict?null:(masterPeer?.chatId??null)}),enabled:true}
      :{name:'松弛平静',hint:'事件心境已关闭',reason:'',source:'disabled',updatedAt:null,expiresAt:null,enabled:false};
    return{state,stateSince,lastProblem,memoryEnabled:!!memory,mood,
      // 焦点策略只读展示，不提供经面板修改的入口（改它等于改发送行为，需要独立契约）。
      peers:chats.map(chat=>{
        const sid=sessionOf(chat.chatId);
        const act=activityByChat.get(chat.chatId);
        return {name:chat.displayName,chatType:chat.chatType,focusPolicy:chat.focusPolicy??null,groupMode:chat.groupMode??null,
          isMaster:chat.isMaster===true,replying:chat.replying,source:chat.source,sessionId:sid,defaultModel:chat.defaultModel??null,modelSelection:modelOf(sid)??chat.defaultModel??null,chatId:chat.chatId,members:chat.members,
          lastActiveAt:act?.lastActiveAt??null,todayConfirmed:act?.todayConfirmed??0};
      }),
      health:healthSummary(),build:buildSummary(),
      vision:{enabled:vision.settings.enabled,model:vision.settings.model,
        authMode:vision.settings.authMode,provider:vision.settings.provider,
        maxPerTurn:vision.settings.maxPerTurn,cacheMinutes:vision.settings.cacheMinutes,
        screenshotChars:vision.settings.screenshotChars,stats:{...vision.stats}},
      inbound:ledger.db.prepare('SELECT state,count(*) count FROM inbox GROUP BY state').all(),outbound:ledger.db.prepare('SELECT status,count(*) count FROM outbox GROUP BY status').all(),
      deliveryTraces:ledger.recentTraces(config.accountId,config.generation,chats,{
        runtimeState:state,workerHealth,ownerConflict:config.peers.filter(p=>p.isMaster===true).length>1||
          Boolean(core.identity?.wechatOwnerConflict?.(config.accountId)),
      }),
      deliveries:recentDeliveries.all(config.accountId,config.generation,JSON.stringify(chats.map(chat=>chat.chatType+':'+chat.chatId)))
        .map(row=>({...row,outbound:JSON.parse(row.outbound)})),
      conversations:bindings.map(row=>({session_id:row.session_id,chat_id:row.chat_id,chat_type:row.chat_type})),
      dispatcher:dispatcher.stats?.()??{},
      telemetry:telemetry.summary(),
      ...(ownsTokenUsage?{tokenUsage:tokenUsageStore.summary({surfcoreDir:core.native?null:ctx.dshHomePath?.('surfcore')})}:{}),
      workerDiagnostics:workerHealth&&(workerHealth.chatsFailing||workerHealth.storageWarning||workerHealth.oversizedEvents)
        ? [...workerDiagnostics.slice(-9),{...workerHealth,category:'transport-health',
          summary:workerHealth.oversizedEvents?'event-too-large':workerHealth.storageWarning?'storage-warning':'chat-unavailable'}]
        : workerDiagnostics.slice(),
      // 面板编辑用的「配置值」：dispatcher.stats() 给的是生效值，群记忆关掉时条数会被压成 0，
      // 不能让面板拿它回填，否则一开一关就把用户填的数字洗掉了。
      capabilities:{...capabilitiesFromConfig(config),privateChat,closure,groupPolicy,localFilter},
      memories:memoryStore?memoryStore.db.prepare('SELECT status,count(*) count FROM facts GROUP BY status').all():[],
      memory:memoryStore?{diagnostics:memoryStore.diagnostics(),growth:admin.growthStats(),indexer:indexer?.status()??null,embedding:embedding?.status()??null,episodes:episodes?.status()??null,people:{count:Number(memoryStore.db.prepare('SELECT count(*) AS count FROM people').get()?.count??0),notes:Number(memoryStore.db.prepare('SELECT count(*) AS count FROM person_notes').get()?.count??0),entries:Number(memoryStore.db.prepare("SELECT count(*) AS count FROM growth_entries WHERE subject<>'__self__' AND stage IN ('candidate','stable')").get()?.count??0)}}:null,
      persona:persona?.status?.()??null};
  };
  const retryCleanup=new Set();
  async function stop(){
    if(stopPromise)return stopPromise;
    stopPromise=(async()=>{
      if(!stopping){try{lastSnapshot=snapshot();}catch{}}
      const retry=stopping;
      stopping=true;clearTimeout(startupTimer);if(healthTimer)clearInterval(healthTimer);
      let failure;
      const attempt=async (work,retryable=false)=>{
        try{const result=await work();retryCleanup.delete(work);return result;}
        catch(error){failure??=error;if(retryable)retryCleanup.add(work);}
      };
      if(retry){
        for(const work of [...retryCleanup])await attempt(work,true);
        if(failure)throw failure;
        return;
      }
      try{
        pause('stopping');
        try{child.stdin.end(JSON.stringify({type:'stop'})+'\n');}catch{child.kill();}
        let timeout;
        const didExit=await Promise.race([exited.then(()=>true),new Promise(resolve=>{timeout=setTimeout(()=>resolve(false),5000);})]);
        clearTimeout(timeout);
        if(!didExit){child.kill();await exited;}
      }finally{
        const rows=await attempt(()=>ledger.db.prepare('SELECT session_id FROM conversation_bindings WHERE account_id=? AND generation=?').all(config.accountId,config.generation))??[];
        for(const row of rows)await attempt(async()=>{
          if(ctx.agents.get(row.session_id)?.status==='running')await ctx.sessionController.cancel({sessionId:row.session_id});
        });
        await attempt(()=>active);
        await attempt(()=>proactiveOutreach?.idle());
        await attempt(()=>groupObserver?.idle?.());
        for(const row of rows)await attempt(async()=>{
          const agent=ctx.agents.get(row.session_id);
          if(agent){await agent.whenIdle();await ctx.sessions.flush(agent.session);}
        });
        await attempt(()=>server.close(),true);
        if(growth?.onSelfEmotion===onSelfEmotion)growth.onSelfEmotion=undefined;
        if(core.selfGrowth?.wechatFollowup===wechatFollowup)core.selfGrowth.wechatFollowup=undefined;
        if(typeof detachTokenUsage==='function')await attempt(detachTokenUsage);
        if(typeof detachModelWatch==='function')await attempt(detachModelWatch);
        await attempt(()=>ledger.close(),true);
        if(ownsCore)await attempt(()=>core.stop(),true);
        record('stopped');await statusWrites;
      }
      if(failure)throw failure;
    })().catch(error=>{stopPromise=undefined;throw error;});
    return stopPromise;
  }
  if(growth)growth.onSelfEmotion=onSelfEmotion;
  if(core.selfGrowth)core.selfGrowth.wechatFollowup=wechatFollowup;
  const sessionModels=new Map();
  const warmingModels=new Set();
  const warmSessionModel=sessionId=>{
    if(!sessionId||sessionModels.has(sessionId)||warmingModels.has(sessionId)||stopping||controller.signal.aborted)return;
    warmingModels.add(sessionId);
    Promise.resolve(sessions.readModelSelection(sessionId,controller.signal)).then(sel=>{
      if(!stopping&&!controller.signal.aborted)sessionModels.set(sessionId,sel??null);
    }).catch(()=>{}).finally(()=>{warmingModels.delete(sessionId);});
  };
  const detachModelWatch=ctx.on?.('session/event',(session,event)=>{
    if(stopping||!session?.id||!event)return;
    if(event.type==='model/selection'){
      const sel=normalizeModelSelection(event.data);
      if(sel)sessionModels.set(session.id,sel);
    }else if(event.type==='request/header'){
      const cfg=event.data?.header?.config;
      const adapterDefaults=event.data?.header?.adapterDefaults;
      const sel=normalizeModelSelection(cfg?{
        provider:cfg.provider,
        model:cfg.model,
        ...(adapterDefaults?.reasoningEffort===true?{}:{reasoningEffort:cfg.reasoningEffort}),
      }:null);
      if(sel)sessionModels.set(session.id,sel);
    }
  });
  const detachTokenUsage=ownsTokenUsage&&ctx.on?.('session/event',(session,event)=>{
    if(stopping)return;
    try{recordChatTokenUsage(ctx,tokenUsageStore,session,event);}catch{}
  });
  return {get state(){return state;},memoryEnabled:!!memory,snapshot,growthEnabled:!!growth,
    proactiveStatus:()=>stopping?null:proactiveOutreach?.status()??null,
    proactiveAdmin(op,values){
      if((op==='reminderCreate'||op==='reminderCancel')&&!stopping)
        return manageOwnerReminders(reminders,config.accountId,reminderOwner(),op,values);
      if(!proactiveActive()){
        if(op.startsWith('preview'))return{ok:true,skipped:true,reason:'paused-or-disabled',targets:[],candidates:[]};
        throw new Error('微信运行时暂停或未就绪');
      }
      return proactiveOutreach[op](values);
    },
    notifyOwnerAlert(alert){
      if(stopping||!proactiveActive()||!proactiveOutreach)return{ok:false,skipped:true,reason:'runtime-unavailable'};
      return proactiveOutreach.notifyOwnerAlert(alert);
    },
    isOwnerSession(id){
      if(stopping||!id)return false;
      const row=ledger.db.prepare('SELECT chat_type,chat_id FROM conversation_bindings WHERE session_id=? AND account_id=? AND generation=?')
        .get(id,config.accountId,config.generation);
      return Boolean(row&&row.chat_type==='private'&&registry.get(row.chat_id)?.isMaster===true);
    },
    ownerReminderContext(id,call){
      if(stopping||!id||dispatcher.isProactiveTurn(id))return null;
      const row=ledger.db.prepare(`SELECT chat_id FROM conversation_bindings
        WHERE session_id=? AND account_id=? AND generation=? AND workspace_id=? AND chat_type='private'`)
        .get(id,config.accountId,config.generation,workspace.id);
      const owner=row&&registry.get(row.chat_id);
      if(owner?.chatType!=='private'||owner.isMaster!==true)return null;
      const active=ledger.db.prepare(`SELECT i.event_id,w.request_id,w.created_at,w.batch_source_ids FROM event_work w JOIN inbox i USING(event_id)
        WHERE w.session_id=? AND i.state='processing' AND ${inboundOriginSql}`).all(id)
        .find(work=>sessions.activeTurn(id,work.request_id,call?.id?call:undefined));
      if(!active)return null;
      let batch;
      try{batch=JSON.parse(active.batch_source_ids??'[]');}catch{return null;}
      if(!Array.isArray(batch))return null;
      const sourceEventIds=[...new Set([active.event_id,...batch])];
      const lookup=ledger.db.prepare(`SELECT payload FROM inbox i WHERE event_id=? AND ${inboundOriginSql}`);
      const texts=[];
      for(const sourceId of sourceEventIds){
        if(typeof sourceId!=='string'||!sourceId.startsWith('wxdb:')||boundary?.sourceRevoked(sourceId))return null;
        const source=JSON.parse(lookup.get(sourceId)?.payload??'null');
        if(source?.eventId!==sourceId||source.accountId!==config.accountId||
          source.generation!==config.generation||source.chatType!=='private'||source.chatId!==owner.chatId||
          source.senderId!==owner.chatId||(boundary?.source&&!boundary.source(sourceId)))return null;
        if(source.kind==='text'&&typeof source.text==='string')texts.push(source.text);
      }
      if(!texts.length)return null;
      return{reminders,accountId:config.accountId,chatId:owner.chatId,sourceEventId:active.event_id,sourceEventIds,
        sourceText:texts.join('\n'),requestedAt:active.created_at};
    },
    sessionKind(id){
      if(stopping||!id)return null;
      return ledger.db.prepare('SELECT chat_type FROM conversation_bindings WHERE session_id=? AND account_id=? AND generation=?')
        .get(id,config.accountId,config.generation)?.chat_type??null;
    },
    groupRecent(sessionId,args){return dispatcher.groupRecent(sessionId,args);},
    groupAction(sessionId,kind,args,call,signal){return dispatcher.groupAction(sessionId,kind,args,call,signal);},
    privatePrompt(sessionId){return dispatcher.privatePrompt(sessionId);},
    isProactiveTurn(sessionId){return !stopping&&dispatcher.isProactiveTurn(sessionId);},
    privateAction(sessionId,kind,args,call,signal){return dispatcher.privateAction(sessionId,kind,args,call,signal);},
    invalidateMemory(){if(!stopping){memory?.clearRecalls();dispatcher.replays.clear();boundary?.prune();}},
    // —— 聊天登记 / 会话管理（面板与管理接口用）——
    chats(){return registry.list();},
    setReplying(chatType,chatId,replying){
      if(!['private','group'].includes(chatType))throw new Error('聊天类型无效');
      if(!registry.has(chatType,chatId))throw new Error('聊天不在登记簿里');
      registry.setReplying(chatType,chatId,replying===true);
      return {chatType,chatId,replying:replying===true};
    },
    async setChatModel(chatType,chatId,selection){
      if(!['private','group'].includes(chatType))throw new Error('聊天类型无效');
      if(typeof chatId!=='string'||!chatId.trim())throw new Error('需要指定聊天');
      const cleanChatId=chatId.trim();
      if(!registry.has(chatType,cleanChatId))throw new Error('聊天不在登记簿里');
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
      const bindingKey=createHash('sha256').update(JSON.stringify([config.accountId,config.generation,chatType,cleanChatId])).digest('hex');
      const binding=ledger.db.prepare('SELECT session_id FROM conversation_bindings WHERE binding_key=?').get(bindingKey);
      if(target){
        if(binding?.session_id){
          const applied=await sessions.applyModelSelection(binding.session_id,target,controller.signal,{allowGlobalFallback:false});
          if(!applied)throw new Error('未能把模型应用到当前会话，请稍后重试');
          sessionModels.set(binding.session_id,target);
        }
        registry.setDefaultModel(chatType,cleanChatId,target);
        return {ok:true,chatType,chatId:cleanChatId,defaultModel:target,modelSelection:target,appliedToSession:Boolean(binding?.session_id),pendingSession:!binding?.session_id};
      }
      registry.setDefaultModel(chatType,cleanChatId,null);
      const globalDefault=normalizeModelSelection(ctx.get?.('agentDefaultModel')?.currentSelection?.());
      let appliedToSession=false;
      if(binding?.session_id&&globalDefault){
        appliedToSession=await sessions.applyModelSelection(binding.session_id,globalDefault,controller.signal,{allowGlobalFallback:false}).catch(()=>false);
        if(appliedToSession)sessionModels.set(binding.session_id,globalDefault);
      }
      return {ok:true,chatType,chatId:cleanChatId,defaultModel:null,modelSelection:appliedToSession?globalDefault:(binding?.session_id?(sessionModels.get(binding.session_id)??null):null),appliedToSession,pendingSession:!binding?.session_id};
    },
    /**
     * 重建所有会话：解绑 + 归档旧 DSH 会话 + 按聊天名重来。
     * 用户要的就是「清空现在的会话重新加一遍」，所以这里直接删绑定、
     * 把旧会话归档（宿主没有 delete，归档是唯一可逆的隐藏手段），
     * 再让 ensureAllSessions 按登记簿重新建。
     */
    async resetSessions(){
      const priorBindings=ledger.listBindings(config.accountId,config.generation);
      const savedModels=new Map();
      for(const item of priorBindings){
        const sel=sessionModels.get(item.session_id)??await sessions.readModelSelection(item.session_id,controller.signal).catch(()=>null);
        if(sel)savedModels.set(`${item.chat_type}:${item.chat_id}`,sel);
      }
      const rows=ledger.clearBindings(config.accountId,config.generation);
      const archived=[];
      for(const row of rows){
        dispatcher.injectedTopicSummaries.delete(row.session_id);
        sessionModels.delete(row.session_id);
        extensionHost?.clearSessionContext?.(row.session_id);
        try{ctx.workspaceRegistry.archiveSession(row.session_id,{stopActivity:true});archived.push(row.session_id);}
        catch(error){console.error('[yuyu] archive session failed',redactDiagnostic(error?.message??error));}
      }
      await ensureAllSessions({includeGroups:true});
      let inherited=0;
      if(savedModels.size){
        for(const item of ledger.listBindings(config.accountId,config.generation)){
          const sel=savedModels.get(`${item.chat_type}:${item.chat_id}`);
          if(!sel)continue;
          const ok=await sessions.applyModelSelection(item.session_id,sel,controller.signal).catch(()=>false);
          if(ok){sessionModels.set(item.session_id,sel);inherited+=1;}
        }
      }
      groupObserver?.clearAllSummaries?.();
      return {unbound:rows.length,archived:archived.length,inherited};
    },
    /**
     * 只重置一个聊天：解绑、归档旧会话，再按同一聊天重建一个干净的原生会话，并自动继承旧会话的模型选择。
     * 用于清掉被污染的历史（例如代理错误文本曾作为她的回复进入会话），其他聊天不动。
     */
    async resetChat(chatType,chatId){
      if(!['private','group'].includes(chatType))throw new Error('聊天类型无效');
      if(typeof chatId!=='string'||!chatId)throw new Error('需要指定聊天');
      if(!registry.has(chatType,chatId))throw new Error('聊天不在登记簿里');
      const chat=registry.get(chatId);
      const bindingKey=createHash('sha256').update(JSON.stringify([config.accountId,config.generation,chatType,chatId])).digest('hex');
      const row=ledger.db.prepare('SELECT session_id FROM conversation_bindings WHERE binding_key=?').get(bindingKey);
      let archived=false;
      let inheritedModel=chat?.defaultModel??null;
      if(row){
        inheritedModel=sessionModels.get(row.session_id)??await sessions.readModelSelection(row.session_id,controller.signal).catch(()=>null)??chat?.defaultModel??null;
        ledger.db.prepare('DELETE FROM conversation_bindings WHERE binding_key=?').run(bindingKey);
        dispatcher.injectedTopicSummaries.delete(row.session_id);
        sessionModels.delete(row.session_id);
        extensionHost?.clearSessionContext?.(row.session_id);
        ledger.clearClosure(bindingKey);
        try{ctx.workspaceRegistry.archiveSession(row.session_id,{stopActivity:true});archived=true;}
        catch(error){console.error('[yuyu] archive session failed',redactDiagnostic(error?.message??error));}
      }
      const nextBinding=await dispatcher.ensureSession(chat);
      let modelInherited=false;
      if(inheritedModel&&nextBinding?.session_id){
        modelInherited=await sessions.applyModelSelection(nextBinding.session_id,inheritedModel,controller.signal,{allowGlobalFallback:false}).catch(()=>false);
        if(modelInherited)sessionModels.set(nextBinding.session_id,inheritedModel);
      }
      if(chatType==='group')groupObserver?.clearSummary?.(chatId);
      return {chatType,chatId,unbound:row?1:0,archived:archived?1:0,modelInherited,modelSelection:modelInherited?inheritedModel:null};
    },
    searchMemory(query,options){if(stopping)throw new Error('微信运行时暂停');return admin.searchMemory(query,options);},
    memoryAdmin(action,values){if(stopping)throw new Error('微信运行时暂停');return admin.memoryAdmin(action,values);},
    growthAdmin(action,values){if(stopping)throw new Error('微信运行时暂停');return admin.growthAdmin(action,values);},
    lexiconAdmin(action,values){if(stopping)throw new Error('微信运行时暂停');return admin.lexiconAdmin(action,values);},
    growthContext:id=>{
      if(stopping||!growth)return '';
      const row=ledger.db.prepare('SELECT chat_type,chat_id FROM conversation_bindings WHERE session_id=? AND account_id=? AND generation=?').get(id,config.accountId,config.generation);
      if(!row)return '';
      if(row.chat_type==='group'){
        if(!(config.memoryGroupEnabled===true&&registry.get(row.chat_id)?.groupMode==='regular'))return '';
        return memory?.growthContext(id,{selfOnly:true,groupOpen:true,maxEntries:4,maxCharacters:260,includeSelfEmotion:false})??'';
      }
      return memory?.growthContext(id,{selfOnly:true,includeSelfEmotion:false})??'';
    },
    growthForSession:id=>{
      if(!growth||!memory||stopping)throw new Error('成长记事未启用或运行时暂停');
      const row=ledger.db.prepare('SELECT chat_type,chat_id FROM conversation_bindings WHERE session_id=? AND account_id=? AND generation=?').get(id,config.accountId,config.generation);
      if(!row)throw new Error('当前会话没有绑定可信微信聊天');
      if(row.chat_type==='group'&&!(config.memoryGroupEnabled===true&&registry.get(row.chat_id)?.groupMode==='regular'))throw new Error('这个群没有开启成长记事');
      return memory.growthForSession(id);
    },
    groupRelation:(id,input,call)=>!stopping?memory?.groupRelation(id,input,call):undefined,
    memoryContext:id=>stopping?'':memory?.context(id)??'',memoryForSession:id=>{if(!memory||stopping)throw new Error('长期记忆未启用或运行时暂停');return memory.forSession(id);},describeSession:id=>stopping?null:dispatcher.describe(id),stop};
}

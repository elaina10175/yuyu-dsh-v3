import {existsSync,readFileSync} from 'node:fs';
import {rm} from 'node:fs/promises';
import {writeFileDurableAtomic,writeFileDurableAtomicSync} from './atomic-file.js';
import {normalizeGroupChat,normalizeGroupObserver} from './config-schema.js';
import {listDshModels} from './dsh-models.js';
import {DEFAULT_VISION_BASE_URL,loadVision,originOf,validateVisionConfig} from './vision.js';
import {redactDiagnostic} from '../text/redact.js';

// 16×16 RGB PNG，蓝底白方块。
const pixel=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAALklEQVR4XmOQzPtKEmIgSbVk3lc6a/iPAyA7G8VJoxqQQoB6oURMMqFz0iDGSQDKuNxQA58rlgAAAABJRU5ErkJggg==','base64');
const visionFields=['enabled','authMode','provider','model','baseUrl','compactChars','screenshotChars','maxPerTurn','cacheMinutes','timeoutMs'];
const modelFields=['mode','provider','model'];
const operations={
  snapshot:[],saveVision:[...visionFields,'apiKey','clearApiKey'],testVision:[...visionFields,'apiKey'],
  saveBackground:['task','judgeMode',...modelFields],applyBackgroundAll:modelFields,saveBiliDraft:modelFields,
};
const tasks=['wakeJudge','groupObserver','personDossier','diary'];

export function validateModelCenter(op,values){
  if(typeof op!=='string'||!Object.hasOwn(operations,op)||!values||typeof values!=='object'||Array.isArray(values)||
    Object.keys(values).some(k=>k!=='expectedConfigVersion'&&!operations[op].includes(k)))throw Error('模型中心操作或字段无效');
  if(values.expectedConfigVersion!==undefined&&!Number.isSafeInteger(values.expectedConfigVersion))throw Error('配置版本必须是整数');
  if(op==='snapshot')return;
  if(op==='saveVision'||op==='testVision'){
    validateVisionConfig(values);
    if(values.clearApiKey!==undefined&&typeof values.clearApiKey!=='boolean')throw Error('清除密钥开关无效');
    if(values.baseUrl){
      const url=URL.parse(values.baseUrl);
      if(!url||url.username||url.password||url.search||url.hash||
        !(url.protocol==='https:'||url.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(url.hostname)))
        throw Error('识图地址需使用 HTTPS 或本机 HTTP，不能包含凭据或查询参数');
    }
    return;
  }
  const {mode,provider,model,task,judgeMode}=values;
  if(op==='saveBackground'&&!tasks.includes(task))throw Error('未知后台任务');
  if(judgeMode!==undefined&&(task!=='wakeJudge'||!['rules','rules+model'].includes(judgeMode)))throw Error('唤醒判定模式无效');
  if(mode!=='auto'&&(mode!=='custom'||typeof provider!=='string'||!provider.trim()||provider.length>120||
    typeof model!=='string'||!model.trim()||model.trim()==='auto'||model.length>256||/[\x00-\x1f]/u.test(provider+model)))
    throw Error('请选择跟随默认，或指定供应商和模型');
}

function readConfig(file){
  try{return JSON.parse(readFileSync(file,'utf8'));}
  catch(error){if(error.code==='ENOENT')return {};throw Error('无法读取本地模型配置');}
}

export async function saveVisionSecret(ctx,{apiKey,clearApiKey,baseUrl},legacyKey){
  const file=ctx.dshHomePath('yuyu-v3','vision.secret.json');
  if(clearApiKey)return rm(file,{force:true});
  const key=apiKey?.trim()||(!existsSync(file)&&legacyKey?.trim());
  if(key)await writeFileDurableAtomic(file,JSON.stringify({apiKey:key,origin:originOf(baseUrl||DEFAULT_VISION_BASE_URL)}),{mode:0o600,ownerOnly:true});
}

function chatSummary(peers,defaultRoute){
  const overrides={private:[],group:[]};
  for(const peer of peers){
    const route=peer.defaultModel;
    if(route?.model)overrides[peer.chatType]?.push({name:peer.name,provider:route.provider,model:route.model});
  }
  return {agentDefaultModel:defaultRoute,overrides};
}

function backgroundSummary(bridge,core){
  const wake=normalizeGroupChat(bridge?.groupChat).wakeJudge;
  const observer=normalizeGroupObserver(bridge?.groupObserver);
  const route=({provider,model})=>({requiresWechat:true,mode:model==='auto'?'auto':'custom',provider,model});
  return {
    wakeJudge:{...route(wake),judgeMode:wake.mode},
    groupObserver:{...route(observer),summaryEnabled:observer.summaryEnabled,memoryExtractEnabled:observer.memoryExtractEnabled},
    personDossier:{requiresWechat:false,mode:'auto',...core.personDossier?.status().modelConfig},
    diary:{requiresWechat:false,mode:'auto',...core.diary?.modelConfig},
  };
}

async function saveBackground(op,values,{bridge,core,configure}){
  const {mode,provider,model,judgeMode}=values;
  const selected=op==='applyBackgroundAll'?tasks:[values.task];
  const applied=[],skipped=[],patch={};
  const route=mode==='auto'?{provider:'',model:'auto'}:{provider:provider.trim(),model:model.trim()};
  const selection=mode==='auto'?{mode}:{mode,...route};
  for(const task of selected){
    const wechat=task==='wakeJudge'||task==='groupObserver';
    if(wechat?!bridge:!core[task]){
      skipped.push({task,reason:wechat?'尚未配置微信桥接':'记忆服务未启用'});
      continue;
    }
    if(task==='wakeJudge')patch.groupChat={wakeJudge:{...route,...(judgeMode?{mode:judgeMode}:{})}};
    if(task==='groupObserver')patch.groupObserver=route;
    applied.push(task);
  }
  if(op==='saveBackground'&&skipped.length)throw Error(skipped[0].reason);
  if(Object.keys(patch).length)await configure(bridge,patch);
  for(const task of applied)if(task==='personDossier'||task==='diary')core[task].setModel(selection);
  return {ok:true,applied,skipped};
}

export async function modelCenterAdmin(op,values,signal,host){
  const {ctx,core,bridge,configure,biliFile}=host;
  validateModelCenter(op,values);
  if(op==='saveBackground'||op==='applyBackgroundAll')return saveBackground(op,values,host);
  if(op==='saveBiliDraft'){
    const settings=readConfig(biliFile);
    if(values.mode==='auto')delete settings.draftModel;
    else settings.draftModel={provider:values.provider.trim(),model:values.model.trim()};
    writeFileDurableAtomicSync(biliFile,JSON.stringify(settings,null,2)+'\n');
    return {ok:true};
  }
  const file=ctx.dshHomePath('yuyu-v3','vision.config.json');
  const current=bridge?.vision??readConfig(file);
  if(op==='snapshot'){
    const {settings,stats}=await loadVision(current,{ctx});
    const dshModels=await listDshModels(ctx);
    const {peers,vision}=host.bridgeSnapshot();
    const draft=readConfig(biliFile).draftModel;
    const custom=Boolean(draft?.provider&&draft.model);
    const embedding=core.native&&core.embeddingAdmin?core.embeddingAdmin({op:'status'}):{configured:false,mode:'disabled'};
    return {ok:true,configVersion:host.configVersion,hasWechatConfig:Boolean(bridge),dshModels,slots:{
      chat:chatSummary(peers,dshModels.defaultRoute),
      vision:{...settings,baseUrl:settings.baseUrl.split(/[?#]/u)[0].replace(/\/\/[^/]*@/u,'//'),stats:vision?.stats??stats},
      background:backgroundSummary(bridge,core),
      embedding:{...embedding,optional:true,fallbackMode:'lexical'},
      biliDraft:{active:host.biliActive(),mode:custom?'custom':'auto',provider:custom?draft.provider:'',model:custom?draft.model:''},
    }};
  }
  const next={...current};
  for(const k of visionFields)if(values[k]!==undefined)next[k]=values[k];
  const key=values.apiKey?.trim();
  const changedOrigin=originOf(current.baseUrl||DEFAULT_VISION_BASE_URL)!==originOf(next.baseUrl||DEFAULT_VISION_BASE_URL);
  const legacyKey=changedOrigin?undefined:current.apiKey;
  delete next.apiKey;
  if(changedOrigin)delete next.apiKeyFile;
  if(key&&next.authMode==='file'){
    next.authMode='local-key';
    delete next.apiKeyFile;
  }
  if(op==='testVision'){
    const start=Date.now();
    const vision=await loadVision({...next,enabled:true,timeoutMs:15000,apiKey:key||legacyKey},
      {ctx,...(key||changedOrigin?{secretFile:null}:{})});
    const result=await vision.describeBuffer(pixel,{prompt:'请用一个词描述这张图片。',cap:100,maxTokens:24,probe:true,signal});
    return {ok:!result.error,ms:Date.now()-start,text:redactDiagnostic(result.text),error:result.error??null};
  }
  const clearApiKey=values.clearApiKey||(changedOrigin&&!key&&next.authMode!=='dsh-provider');
  await saveVisionSecret(ctx,{apiKey:key,clearApiKey,baseUrl:next.baseUrl},legacyKey);
  if(bridge){
    const patch={vision:{}};
    if(next.enabled===true&&bridge.mediaEnabled!==true)patch.mediaEnabled=true;
    const {restarted}=await configure({...bridge,vision:next},patch);
    return {ok:true,restarted};
  }
  await writeFileDurableAtomic(file,JSON.stringify(next,null,2));
  return {ok:true,restarted:false};
}

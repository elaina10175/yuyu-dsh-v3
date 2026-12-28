import {validateModelCenter} from './model-center.js';
import { ASSET_UPLOAD_LIMIT, builtInAsset, PANEL_ASSETS } from './panel-assets.js';
import { redactDiagnostic } from '../text/redact.js';
import {validateDossierOperation} from '../memory/person-dossier.js';
import {validateDiaryModel} from '../memory/diary.js';
import {selfGrowthActions} from '../memory/self-growth.js';
import {validateReminderManagement} from '../harness/owner-reminders.js';
import {validateLowPowerManagement} from './low-power.js';
import {uploadLimit} from './wechat-driver.js';

export { PANEL_ASSETS };
export const name='yuyu-management';
export const inject=['webServer','yuyu'];
const loopback=address=>['127.0.0.1','::1','::ffff:127.0.0.1'].includes(address);
const biliOptions={
  retryExport:[],
 status:[],refresh:[],interestsStatus:[],syncInterests:['force'],addInterest:['topic'],recoverInterests:[],recoverAlignments:[],
 removeInterest:['id','topic','block'],unblockInterest:['topic'],clearInterests:['includeBlocked'],
 alignmentsList:[],syncAlignments:[],upsertAlignment:['id','wechatId','wechatName','biliMid','biliName','label','isOwner','note'],
 previewAlignment:['id','wechatId','wechatName','biliMid','biliName','label','isOwner','note'],
 removeAlignment:['id','wechatId','biliMid'],
 controlStatus:[],controlPause:[],controlResume:[],controlWake:['force'],controlListen:['force'],controlPeakOffload:['enabled'],
};
const biliText=(value,max)=>typeof value==='string'&&Boolean(value.trim())&&value.length<=max;
function validBiliOptions(values){
 if(!values||typeof values!=='object'||Array.isArray(values)||typeof values.op!=='string'||!Object.hasOwn(biliOptions,values.op)||
  Object.keys(values).some(key=>key!=='op'&&!biliOptions[values.op].includes(key)))return false;
 for(const key of ['force','block','includeBlocked','isOwner','enabled'])if(Object.hasOwn(values,key)&&typeof values[key]!=='boolean')return false;
 for(const [key,max] of [['id',128],['topic',80],['wechatId',256],['biliMid',15]]){
  if(Object.hasOwn(values,key)&&!biliText(values[key],max))return false;
 }
 for(const [key,max] of [['label',24],['wechatName',40],['biliName',40],['note',60]]){
  if(!Object.hasOwn(values,key))continue;
  if(typeof values[key]!=='string')return false;
  const clean=values[key].replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu,'').trim();
  if(Array.from(clean).length>max||(key==='label'&&!clean))return false;
 }
 if(values.wechatId!==undefined&&(Array.from(values.wechatId).length>128||/[\s\p{Cc}\p{Cf}]|@chatroom/iu.test(values.wechatId.normalize('NFKC'))))return false;
 if(values.biliMid!==undefined&&!/^\d{4,15}$/u.test(values.biliMid))return false;
 switch(values.op){
  case'controlPeakOffload':return typeof values.enabled==='boolean';
  case'addInterest':case'unblockInterest':return Boolean(values.topic);
  case'removeInterest':return Boolean(values.id||values.topic);
  case'upsertAlignment':case'previewAlignment':return Boolean(values.wechatId&&values.biliMid&&values.label);
  case'removeAlignment':return Boolean(values.id||values.wechatId||values.biliMid);
  default:return true;
 }
}
const embeddingOps={
 status:[],pause:[],resume:[],retryFailed:[],rebuild:[],purgeSpace:['modelSpace'],
 saveConfig:['expectedConfigVersion','mode','activeProvider','provider','endpoint','model','modelSpace','allowRemote','apiKey','localEndpoint','localModel','localModelSpace']
};
function validateEmbedding(values){
 const op=values?.op;
 if(typeof op!=='string'||!Object.hasOwn(embeddingOps,op)||Object.keys(values).some(k=>k!=='op'&&!embeddingOps[op].includes(k)))
  throw Error('向量管理参数无效');
 const disabledOptional=values.mode==='disabled'?new Set(['endpoint','model','modelSpace','localEndpoint','localModel','localModelSpace']):null;
 for(const [key,value] of Object.entries(values)){
  if(value===undefined)continue;
  if(key==='expectedConfigVersion'? !Number.isSafeInteger(value) :key==='allowRemote'?typeof value!=='boolean':
    typeof value!=='string'||(key!=='apiKey'&&!(disabledOptional?.has(key)&&value==='')&&!value.trim()))throw Error('向量配置字段无效');
 }
 if(op==='purgeSpace'&&!values.modelSpace)throw Error('缺少模型空间');
}
const extensionOps={
 list:['rescan'],
 detail:['id'],
 enable:['id','confirmTrust','approveCapabilities'],
 disable:['id'],
 reload:['id'],
 saveConfig:['id','config'],
 panelData:['id'],
 action:['id','actionId','payload'],
};
function validateExtensions(values){
 if(!values||typeof values!=='object'||Array.isArray(values)||typeof values.op!=='string'||!Object.hasOwn(extensionOps,values.op))
  throw new Error('扩展管理参数无效');
 const allowed=extensionOps[values.op];
 if(Object.keys(values).some(k=>k!=='op'&&!allowed.includes(k)))throw new Error('扩展管理包含未知参数');
 if(values.op!=='list'){
  if(typeof values.id!=='string'||!/^[a-z][a-z0-9_-]{1,31}$/.test(values.id))throw new Error('扩展 ID 无效');
 }
 if(values.rescan!==undefined&&typeof values.rescan!=='boolean')throw new Error('rescan 参数必须是布尔值');
 if(values.confirmTrust!==undefined&&typeof values.confirmTrust!=='boolean')throw new Error('confirmTrust 参数必须是布尔值');
 if(values.approveCapabilities!==undefined&&(!Array.isArray(values.approveCapabilities)||values.approveCapabilities.some(c=>typeof c!=='string')))
  throw new Error('approveCapabilities 参数无效');
 if(values.op==='saveConfig'&&(!values.config||typeof values.config!=='object'||Array.isArray(values.config)))
  throw new Error('扩展配置必须是 JSON 对象');
 if(values.op==='action'&&(typeof values.actionId!=='string'||!values.actionId.trim()||values.actionId.length>64))
  throw new Error('扩展动作标识无效');
 if(values.payload!==undefined&&(typeof values.payload!=='object'||values.payload===null||Array.isArray(values.payload)))
  throw new Error('扩展动作参数必须是对象');
}
const lightOps={load:[],status:[],versions:[],restore:['version','expectedEditRevision'],snapshot:['label','note','expectedEditRevision'],diff:['fromVersion','toVersion']};
const largeOps={save:['expectedEditRevision','core','tone','style','scenes','note','label'],preview:['scene','mode','draft'],
  trial:['presetId','scene','input','draft','provider','model']};
function personaOperation(service,body,ops,signal){
  if(!body||typeof body.op!=='string'||!Object.hasOwn(ops,body.op)||
    Object.keys(body).some(key=>key!=='op'&&!ops[body.op].includes(key)))throw new Error('人设操作参数无效');
  const {op,...args}=body;
  return service.personaAdmin(op,args,signal);
}

export const managementHandler=service=>jsonHandler(service,false);
export const personaHandler=service=>jsonHandler(service,true);
const loopbackHost=host=>/^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i.test(String(host??''));
function localRequest(req) {
  const { host, origin, referer } = req.headers;
  const base = 'http://' + host;
  return loopback(req.socket.remoteAddress) && loopbackHost(host) &&
    (origin === undefined || origin === base) &&
    (referer === undefined || referer === base || referer.startsWith(base + '/'));
}
export const wizardUploadHandler=service=>jsonHandler(service,false,'wizard');
export const assetUploadHandler=service=>jsonHandler(service,false,'asset');
function jsonHandler(service,persona,upload){return async(req,res)=>{
 const controller=persona?new AbortController():null;
 if(controller)res.once('close',()=>{if(!res.writableEnded)controller.abort();});
 const reply=(status,value)=>{if(res.destroyed)return;res.writeHead(status,{'content-type':'application/json; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff'});res.end(JSON.stringify(value));};
 if(!localRequest(req)||req.headers['x-yuyu-management']!=='1'){
  reply(403,{ok:false,code:'management.forbidden',error:'仅允许本机 DSH 面板访问',hint:'请从本机 DSH 面板进行操作'});req.resume();return;
 }
 const mime=upload?'application/octet-stream':'application/json';
 if(req.method!=='POST'||req.headers['content-type']?.split(';')[0]!==mime){reply(405,{ok:false,code:'management.method-not-allowed',error:'需要 POST 提交 '+mime});req.resume();return;}
 try{
  const limit=upload==='asset'?ASSET_UPLOAD_LIMIT:upload?uploadLimit:persona?65536:1024*1024;
  const tooLarge=()=>{reply(413,persona?{ok:false,code:'persona.payload-too-large',error:'人设提交内容超过 64 KiB 上限'}:{ok:false,code:'management.payload-too-large',error:'请求过大',hint:'请缩小单次提交的配置内容'});req.resume();};
  if(Number(req.headers['content-length'])>limit)return tooLarge();
  let size=0;const chunks=[];
  const stream=req.iterator?.({destroyOnReturn:false})??req;
  for await(const part of stream){size+=part.length;if(size>limit)return tooLarge();chunks.push(part);}
  if(upload==='asset'){
    reply(200,await service.panelAssets.save(req.headers['x-yuyu-asset-slot'],Buffer.concat(chunks)));return;
  }
  if(upload==='wizard'){
    const rawName=req.headers['x-yuyu-filename'];
    let fileName=typeof rawName==='string'?rawName:'';
    try{fileName=decodeURIComponent(fileName);}catch{}
    const validZip=/\.zip$/i.test(fileName)&&!/[\\/\0\r\n]/.test(fileName);
    const validWhl=/^[\w.+-]+\.whl$/i.test(fileName);
    if(!size||(!validZip&&!validWhl))throw Error('请上传 .whl 或 .zip 文件');
    const header=req.headers['x-yuyu-python-path'];
    let pythonPath=typeof header==='string'?header.trim():'';
    try{pythonPath=decodeURIComponent(pythonPath);}catch{}
    reply(200,await service.wechatWizard({op:'installDriver',mode:'offline',fileName,...(pythonPath?{pythonPath}:{})},Buffer.concat(chunks)));return;
  }
  let body;
  try{body=JSON.parse(Buffer.concat(chunks).toString('utf8'));}
  catch{throw Error('请求 JSON 格式无效');}
  if(persona){reply(200,await personaOperation(service,body,largeOps,controller.signal));return;}
  if(size>4096&&body?.action!=='wechatWizard')return tooLarge();
  if(Object.keys(body).some(k=>!['action','query','values'].includes(k)&&!(['configure','diary','bili','replying','modelCenter'].includes(body.action)&&k==='expectedConfigVersion')))throw new Error('不接受账号、人物或会话范围参数');
  if(['diary','bili','replying'].includes(body.action)){
      const values=body.values;
      if(body.expectedConfigVersion!==undefined&&values?.expectedConfigVersion!==undefined)throw new Error('配置版本参数重复');
      const expected=body.expectedConfigVersion!==undefined?body.expectedConfigVersion:values?.expectedConfigVersion;
      if(expected!==undefined){
        if(!Number.isSafeInteger(expected))throw new Error('配置版本必须是整数');
        if(expected!==service.managementSnapshot().configVersion)throw Object.assign(new Error('配置已由其他操作更新，请刷新后再保存'),{code:'config.version-conflict'});
        if(values)delete values.expectedConfigVersion;
      }
    }
    switch(body.action){
   case'panelAssets':{
    const {op,slot}=body.values??{};
    if(body.query!==undefined||!['list','reset','resetAll'].includes(op)||
       Object.keys(body.values).some(key=>key!=='op'&&!(op==='reset'&&key==='slot')))throw Error('面板图片操作参数无效');
    const assets=service.panelAssets;
    reply(200,op==='reset'?await assets.reset(slot):op==='resetAll'?await assets.resetAll():assets.list());break;
   }
   case'wechatWizard':{
    if(body.query!==undefined||typeof body.values?.op!=='string')throw Error('微信向导参数无效');
    reply(200,await service.wechatWizard(body.values));break;
   }
   case'modelCenter':{
    if(body.query!==undefined||!body.values||typeof body.values!=='object'||Array.isArray(body.values))throw Error('模型中心参数无效');
    const {op,...values}=body.values;
    if(body.expectedConfigVersion!==undefined){
      if(values.expectedConfigVersion!==undefined)throw Error('配置版本参数重复');
      values.expectedConfigVersion=body.expectedConfigVersion;
    }
    if(op==='saveEmbedding')validateEmbedding({...values,op:'saveConfig'});
    else validateModelCenter(op,values);
    const abort=new AbortController();
    res.once('close',()=>{if(!res.writableEnded)abort.abort();});
    reply(200,await service.modelCenterAdmin(op,values,abort.signal));break;
   }
   case'embedding':{
    if(body.query!==undefined)throw Error('向量管理不接受查询参数');
    validateEmbedding(body.values);
    reply(200,await service.embeddingAdmin(body.values));break;
   }
   case'memoryDebug':{
    const v=body.values;
    if(body.query!==undefined||!v||Object.keys(v).some(k=>!['chatType','chatId','query','archive','useVector'].includes(k))||
       !['private','group','desktop'].includes(v.chatType)||typeof v.query!=='string'||!v.query.trim()||[...v.query].length>300||
       (v.chatType!=='desktop'||v.chatId!==undefined)&&!biliText(v.chatId,256)||
       ['archive','useVector'].some(k=>v[k]!==undefined&&typeof v[k]!=='boolean'))throw Error('召回调试参数无效');
    const abort=new AbortController();
    res.once('close',()=>{if(!res.writableEnded)abort.abort();});
    reply(200,await service.memoryDebug(v,abort.signal));break;
   }
   case'migrationStatus':
    if(body.query!==undefined||body.values!==undefined)throw new Error('迁移状态不接受范围参数');
    reply(200,service.migrationStatus());break;
   case'extensions':{
    if(body.query!==undefined)throw new Error('扩展管理不接受查询参数');
    if(typeof service.extensionsAdmin!=='function')throw new Error('扩展宿主暂不可用');
    validateExtensions(body.values);
    reply(200,await service.extensionsAdmin(body.values.op,body.values));break;
   }
   case'persona':
    if(body.query!==undefined)throw new Error('人设操作参数无效');
    reply(200,await personaOperation(service,body.values,lightOps));break;
   case'status':reply(200,service.managementSnapshot());break;
   case'models':reply(200,await service.listModels());break;
   case'configure':{
    const values=body.values;
    if(body.expectedConfigVersion!==undefined){
      if(!values||typeof values!=='object'||Array.isArray(values)||values.expectedConfigVersion!==undefined)throw new Error('配置内容或版本参数无效');
      values.expectedConfigVersion=body.expectedConfigVersion;
    }
    if(values?.expectedConfigVersion!==undefined&&!Number.isSafeInteger(values.expectedConfigVersion))throw new Error('配置版本必须是整数');
    reply(200,await service.configure(values));break;
   }
   case'pause':await service.setRunning(false);reply(200,service.managementSnapshot());break;
   case'resume':await service.setRunning(true);reply(200,service.managementSnapshot());break;
   case'search':{
    if(typeof body.query!=='string'||!body.query.trim()||body.query.length>200)throw new Error('检索词无效');
    let options;
    if(body.values!==undefined){
     if(!body.values||typeof body.values!=='object'||Array.isArray(body.values))throw new Error('搜索范围参数无效');
     const keys=Object.keys(body.values);
     if(keys.some(k=>k!=='scopeMode'))throw new Error('搜索范围参数无效');
     if(body.values.scopeMode!==undefined){
      if(!['private','group','desktop','all'].includes(body.values.scopeMode))throw new Error('搜索范围无效');
      options={scopeMode:body.values.scopeMode};
     }
    }
    reply(200,{items:options?service.searchMemory(body.query,options):service.searchMemory(body.query)});
    break;
   }
   case'memory':{
    const values=body.values;
    if(!values||typeof values!=='object'||Array.isArray(values)||typeof values.op!=='string'||!values.op)throw new Error('记忆操作参数无效');
    if(values.op==='narrative-review'&&values.tier!==undefined&&!['all','hot','archived'].includes(values.tier))throw Error('记忆层级无效');
    if(!['narrative-review','narrative-pin','scopes','search','list','get','add','correct','forget','diagnostics',
      'people','person','relationAdd','relationRemove','importLegacyNote','personNote','personNoteRemove'].includes(values.op))
      validateDossierOperation(values);
    reply(200,await service.memoryAdmin(values.op,values));break;
   }
   case'growth':{
    const values=body.values;
    if(!values||typeof values!=='object'||Array.isArray(values)||typeof values.op!=='string'||!values.op)throw new Error('成长记事操作参数无效');
    if(values.op.startsWith('self-')){
     const op=values.op.slice(5);
     const list=op==='list'||op==='highlights';
     const allowed=list?['op']:['op','id'];
     if(!selfGrowthActions.includes(op)||Object.keys(values).some(key=>!allowed.includes(key))||
       (!list&&(typeof values.id!=='string'||!values.id.trim()||values.id.length>160)))throw new Error('个性成长操作参数无效');
    }
    reply(200,await service.growthAdmin(values.op,values));break;
   }
   case'lexicon':{
    const values=body.values;
    if(!values||typeof values!=='object'||Array.isArray(values)||typeof values.op!=='string'||!['list','confirm','edit','ignore'].includes(values.op))
      throw new Error('群用语操作参数无效');
    const allowed={list:['op','chatId','status','limit'],confirm:['op','id','meaning'],edit:['op','id','meaning'],ignore:['op','id']}[values.op];
    if(Object.keys(values).some(k=>!allowed.includes(k)))throw new Error('群用语操作包含未知参数');
    if(values.id!==undefined&&(typeof values.id!=='string'||!values.id.trim()))throw new Error('词条编号无效');
    if(values.chatId!==undefined&&typeof values.chatId!=='string')throw new Error('群聊编号无效');
    if(values.status!==undefined&&typeof values.status!=='string')throw new Error('词条状态无效');
    if(values.meaning!==undefined&&typeof values.meaning!=='string')throw new Error('词条释义必须为字符串');
    if(values.op==='edit'&&typeof values.meaning!=='string')throw new Error('修改释义必须提供字符串');
    reply(200,await service.lexiconAdmin(values.op,values));break;
   }
   case'diary':{
    const values=body.values;
    if(!values||typeof values!=='object'||Array.isArray(values)||typeof values.op!=='string')throw new Error('日记操作参数无效');
    if(values.op==='model')validateDiaryModel(values);
    if(values.op==='write'){
     if((values.book!==undefined&&!['public','private','both'].includes(values.book))||typeof values.date!=='string'||!values.date)throw new Error('请选择日记本和日期');
     if(values.force!==undefined&&typeof values.force!=='boolean')throw new Error('日记重写参数无效');
    }
    reply(200,await service.diaryAdmin(values.op,values));break;
   }
   case'core':{
    const values=body.values;
    if(!values||typeof values!=='object'||Array.isArray(values)||typeof values.op!=='string')throw new Error('Core 管理参数无效');
    reply(200,await service.coreAdmin(values.op,values));break;
   }
   case'bili':{
    const values=body.values;
    if(body.query!==undefined||!validBiliOptions(values))throw new Error('B 站操作参数无效');
    reply(200,await service.biliAdmin(values.op,values));break;
   }
   case'proactive':{
    const values=body.values;
    if(body.query===undefined&&values&&typeof values==='object'&&!Array.isArray(values)&&
      ['reminderCreate','reminderCancel'].includes(values.op)){
      const {op,...args}=values;
      validateReminderManagement(op,args);
      reply(200,await service.proactiveAdmin(op,args));break;
    }
    if(body.query!==undefined||!values||typeof values!=='object'||Array.isArray(values)
      ||Object.keys(values).some(key=>key!=='op'&&key!=='expectedOwnerChatId')||!['status','pollDynamics','triggerShare','triggerOutreach','previewDynamics','previewShare','previewOutreach','previewTopicSelection',
        'previewGreetings','triggerMorningGreeting','triggerEveningGreeting'].includes(values.op))
      throw new Error('主动触达操作参数无效');
    const {op,expectedOwnerChatId}=values;
    if(Object.hasOwn(values,'expectedOwnerChatId')&&(!['triggerOutreach','triggerMorningGreeting','triggerEveningGreeting'].includes(op)||
      typeof expectedOwnerChatId!=='string'||!expectedOwnerChatId.trim()||Array.from(expectedOwnerChatId).length>128))
      throw new Error('主动触达操作参数无效');
    reply(200,await service.proactiveAdmin(op,expectedOwnerChatId===undefined?undefined:{expectedOwnerChatId}));break;
   }
   case'lowPower':{
    if(body.query!==undefined)throw new Error('低功耗管理操作参数无效');
    validateLowPowerManagement(body.values);
    reply(200,await service.lowPowerAdmin(body.values.op,body.values));break;
   }
   case'reminderCreate':case'reminderCancel':{
    if(body.query!==undefined)throw new Error('提醒操作参数无效');
    validateReminderManagement(body.action,body.values);
    reply(200,await service.proactiveAdmin(body.action,body.values));break;
   }
   case'backup':reply(200,await service.backupLocal());break;
   case'diagLogs':{
    const values=body.values??{};
    if(body.query!==undefined||typeof values!=='object'||Array.isArray(values))throw new Error('诊断日志参数无效');
    const allowedKeys=['op','level','module','limit'];
    if(Object.keys(values).some(k=>!allowedKeys.includes(k)))throw new Error('诊断日志参数无效');
    reply(200,service.diagLogs(values));break;
   }
   case'chats':reply(200,{items:service.chats()});break;
   // 逐条打开/关闭回应：这是「先建会话但默认不回」的开关。
   case'replying':{
    const values=body.values;
    if(!values||typeof values!=='object'||Array.isArray(values))throw new Error('回应开关参数无效');
    const chatType=values.chatType,chatId=values.chatId;
    if(!['private','group'].includes(chatType)||typeof chatId!=='string'||!chatId)throw new Error('需要指定聊天');
    reply(200,service.setReplying(chatType,chatId,values.replying===true));break;
   }
   case'chatModel':{
    const values=body.values;
    const allowedKeys=['chatType','chatId','mode','provider','model','reasoningEffort'];
    if(!values||typeof values!=='object'||Array.isArray(values)||Object.keys(values).some(k=>!allowedKeys.includes(k)))
      throw new Error('会话默认模型参数无效');
    const {chatType,mode}=values;
    const chatId=typeof values.chatId==='string'?values.chatId.trim():'';
    if(!['private','group'].includes(chatType)||!chatId||Array.from(chatId).length>128||!['auto','custom'].includes(mode))
      throw new Error('会话默认模型参数无效');
    if(mode==='auto'){
      if(values.provider!==undefined||values.model!==undefined||values.reasoningEffort!==undefined)
        throw new Error('跟随全局默认时不能指定模型参数');
      reply(200,await service.setChatModel(chatType,chatId,null));break;
    }
    const provider=typeof values.provider==='string'?values.provider.trim():'';
    const model=typeof values.model==='string'?values.model.trim():'';
    if(!provider||Array.from(provider).length>128||!model||model==='auto'||Array.from(model).length>256)
      throw new Error('请指定有效的模型供应商与模型名称');
    let effort='';
    if(values.reasoningEffort!==undefined&&values.reasoningEffort!==''){
      if(typeof values.reasoningEffort!=='string')throw new Error('思考档位参数无效');
      effort=values.reasoningEffort.trim();
      if(!effort||effort.length>40||!/^[a-zA-Z0-9._-]+$/.test(effort))throw new Error('思考档位参数无效');
    }
    reply(200,await service.setChatModel(chatType,chatId,{provider,model,...(effort?{reasoningEffort:effort}:{})}));break;
   }
   // 清空现在的会话重新加一遍：解绑 + 归档旧会话 + 按聊天名重建。
   case'resetSessions':reply(200,await service.resetSessions());break;
   // 只重置一个聊天：解绑 + 归档这一条的旧会话 + 重建干净会话，其他聊天不动。
   case'resetChat':{
    const values=body.values;
    if(!values||typeof values!=='object'||Array.isArray(values))throw new Error('重置会话参数无效');
    const chatType=values.chatType,chatId=values.chatId;
    if(!['private','group'].includes(chatType)||typeof chatId!=='string'||!chatId)throw new Error('需要指定聊天');
    reply(200,await service.resetChat(chatType,chatId));break;
   }
   default:throw new Error('不支持的面板操作');
  }
 }catch(error){
   if(!res.headersSent&&error?.code==='persona.revision-conflict'){
     reply(409,{ok:false,code:error.code,error:error.message,currentEditRevision:error.currentEditRevision});return;
   }
   if(!res.headersSent)reply(error?.code==='config.version-conflict'?409:400,{ok:false,error:redactDiagnostic(error?.message)||'操作未完成，请刷新查看运行状态',code:redactDiagnostic(error?.code)||'management.failed',hint:redactDiagnostic(error?.hint)||'请检查输入参数或刷新运行状态后重试'});}
};}
export function assetHandler(fileName, { assetsDir, resolveAsset } = {}) {
  if (!PANEL_ASSETS.includes(fileName)) throw new Error('未知面板资源文件');
  return async (req, res) => {
    if (!localRequest(req)) {
      res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8', 'x-content-type-options': 'nosniff' });
      res.end('forbidden');
      req.resume();
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { 'content-type': 'text/plain; charset=utf-8', 'x-content-type-options': 'nosniff' });
      res.end('method not allowed');
      req.resume();
      return;
    }
    try {
      const { buffer, contentType } = resolveAsset ? await resolveAsset(fileName) : await builtInAsset(fileName, assetsDir);
      res.writeHead(200, {
        'content-type': contentType,
        'content-length': String(buffer.length),
        'cache-control': 'no-cache',
        'x-content-type-options': 'nosniff',
      });
      res.end(req.method === 'HEAD' ? undefined : buffer);
    } catch {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8', 'x-content-type-options': 'nosniff' });
      res.end('not found');
    }
  };
}
export function extensionRouteHandler(service){
  return async(req,res)=>{
    const reply=(status,value)=>{
      if(res.destroyed||res.writableEnded)return;
      res.writeHead(status,{'content-type':'application/json; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff'});
      res.end(JSON.stringify(value));
    };
    const secFetchSite=req.headers['sec-fetch-site'];
    const badFetchSite=typeof secFetchSite==='string'&&!['same-origin','none'].includes(secFetchSite.toLowerCase());
    const isRead=req.method==='GET'||req.method==='HEAD';
    if(!localRequest(req)||badFetchSite||(!isRead&&req.headers['x-yuyu-management']!=='1')){
      reply(403,{ok:false,code:'extension.forbidden',error:'扩展路由仅允许本机 DSH 面板访问'});req.resume();return;
    }
    const fullUrl=String(req.url??'');
    const qIdx=fullUrl.indexOf('?');
    const rawPath=qIdx<0?fullUrl:fullUrl.slice(0,qIdx);
    const query=new URLSearchParams(qIdx<0?'':fullUrl.slice(qIdx+1));
    if(/%(?:2e|2f|5c|00)/i.test(rawPath)){
      reply(400,{ok:false,code:'extension.bad-path',error:'扩展路由路径包含非法转义字符'});req.resume();return;
    }
    let decodedPath;
    try{decodedPath=decodeURIComponent(rawPath);}
    catch{reply(400,{ok:false,code:'extension.bad-path',error:'扩展路由路径编码无效'});req.resume();return;}
    const prefix='/api/yuyu/ext/';
    if(!decodedPath.startsWith(prefix)||decodedPath.includes('..')||decodedPath.includes('\\')||decodedPath.includes('\0')){
      reply(400,{ok:false,code:'extension.bad-path',error:'扩展路由路径无效'});req.resume();return;
    }
    const rest=decodedPath.slice(prefix.length);
    const slash=rest.indexOf('/');
    const extId=slash<0?rest:rest.slice(0,slash);
    const subPath=slash<0?'/':rest.slice(slash)||'/';
    if(!/^[a-z][a-z0-9_-]{1,31}$/.test(extId)){
      reply(400,{ok:false,code:'extension.bad-id',error:'扩展 ID 无效'});req.resume();return;
    }
    await service.extensionRouteHandler(extId,req.method,subPath,req,res,{query});
  };
}
export function apply(ctx){
  ctx.effect(()=>ctx.webServer.register({kind:'exact',path:'/api/yuyu/manage',handler:managementHandler(ctx.yuyu)}),'羽羽面板路由');
  if(typeof ctx.yuyu.wechatWizard==='function')ctx.effect(()=>ctx.webServer.register({kind:'exact',path:'/api/yuyu/wizard-upload',handler:wizardUploadHandler(ctx.yuyu)}),'微信离线驱动上传');
  const assets=ctx.yuyu.panelAssets;
  if(assets)ctx.effect(()=>ctx.webServer.register({kind:'exact',path:'/api/yuyu/asset-upload',handler:assetUploadHandler(ctx.yuyu)}),'羽羽面板图片上传');
  if(typeof ctx.yuyu.personaAdmin==='function')ctx.effect(()=>ctx.webServer.register({kind:'exact',path:'/api/yuyu/persona',handler:personaHandler(ctx.yuyu)}),'羽羽人设路由');
  if(typeof ctx.yuyu.extensionRouteHandler==='function')ctx.effect(()=>ctx.webServer.register({kind:'prefix',path:'/api/yuyu/ext',handler:extensionRouteHandler(ctx.yuyu)}),'羽羽扩展路由');
  for(const fileName of PANEL_ASSETS){
    ctx.effect(()=>ctx.webServer.register({kind:'exact',path:'/api/yuyu/assets/'+fileName,handler:assetHandler(fileName,{resolveAsset:assets?.resolveFile})}),'羽羽面板资源:'+fileName);
  }
}

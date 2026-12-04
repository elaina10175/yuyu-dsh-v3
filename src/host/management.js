export const name='yuyu-management';
export const inject=['webServer','yuyu'];
const loopback=address=>['127.0.0.1','::1','::ffff:127.0.0.1'].includes(address);
const biliOptions={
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
export function managementHandler(service){return async(req,res)=>{
 const reply=(status,value)=>{res.writeHead(status,{'content-type':'application/json; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff'});res.end(JSON.stringify(value));};
 const host=req.headers.host??'';
 const origin=req.headers.origin;
 if(!loopback(req.socket.remoteAddress)||!/^127\.0\.0\.1:\d+$/.test(host)||req.headers['x-yuyu-management']!=='1'||(origin!==undefined&&origin!=='http://'+host)){
  reply(403,{ok:false,code:'management.forbidden',error:'仅允许本机 DSH 面板访问',hint:'请从本机 DSH 面板进行操作'});req.resume();return;
 }
 if(req.method!=='POST'||req.headers['content-type']?.split(';')[0]!=='application/json'){reply(405,{ok:false,code:'management.method-not-allowed',error:'需要 JSON POST',hint:'请使用 JSON 格式提交管理请求'});req.resume();return;}
 try{
  let size=0;const chunks=[];for await(const part of req){size+=part.length;if(size>4096){reply(413,{ok:false,code:'management.payload-too-large',error:'请求过大',hint:'请缩小单次提交的配置内容'});req.resume();return;}chunks.push(part);}
  const body=JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if(Object.keys(body).some(k=>!['action','query','values'].includes(k)))throw new Error('不接受账号、人物或会话范围参数');
  switch(body.action){
   case'status':reply(200,service.managementSnapshot());break;
   case'models':reply(200,await service.listModels());break;
   case'configure':reply(200,await service.configure(body.values));break;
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
    reply(200,await service.memoryAdmin(values.op,values));break;
   }
   case'growth':{
    const values=body.values;
    if(!values||typeof values!=='object'||Array.isArray(values)||typeof values.op!=='string'||!values.op)throw new Error('成长记事操作参数无效');
    reply(200,await service.growthAdmin(values.op,values));break;
   }
   case'diary':{
    const values=body.values;
    if(!values||typeof values!=='object'||Array.isArray(values)||typeof values.op!=='string')throw new Error('日记操作参数无效');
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
    if(body.query!==undefined||!values||typeof values!=='object'||Array.isArray(values)
      ||Object.keys(values).some(key=>key!=='op')||!['status','pollDynamics','triggerShare','triggerOutreach','previewDynamics','previewShare','previewOutreach',
        'previewGreetings','triggerMorningGreeting','triggerEveningGreeting'].includes(values.op))
      throw new Error('主动触达操作参数无效');
    reply(200,await service.proactiveAdmin(values.op));break;
   }
   case'backup':reply(200,await service.backupLocal());break;
   case'chats':reply(200,{items:service.chats()});break;
   // 逐条打开/关闭回应：这是「先建会话但默认不回」的开关。
   case'replying':{
    const values=body.values;
    if(!values||typeof values!=='object'||Array.isArray(values))throw new Error('回应开关参数无效');
    const chatType=values.chatType,chatId=values.chatId;
    if(!['private','group'].includes(chatType)||typeof chatId!=='string'||!chatId)throw new Error('需要指定聊天');
    reply(200,service.setReplying(chatType,chatId,values.replying===true));break;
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
 }catch(error){if(!res.headersSent)reply(400,{ok:false,error:error?.message||'操作未完成，请刷新查看运行状态',code:error?.code||'management.failed',hint:error?.hint||'请检查输入参数或刷新运行状态后重试'});}
};}
export function apply(ctx){ctx.effect(()=>ctx.webServer.register({kind:'exact',path:'/api/yuyu/manage',handler:managementHandler(ctx.yuyu)}),'羽羽面板路由');}

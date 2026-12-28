import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import https from 'node:https';
import http from 'node:http';
import {streamDshText} from './dsh-models.js';
import path from 'node:path';

// 识图只做一件事：把一张本地图片变成一句短描述。不碰会话、不碰记忆、不写日志正文。
const MAX_BYTES=8*1024*1024;
export const DEFAULT_VISION_BASE_URL='https://dashscope.aliyuncs.com/compatible-mode/v1';
export function originOf(url){
  try{return new URL(url).origin;}catch{return '';}
}
const MIME={'.jpg':'image/jpeg','.jpeg':'image/jpeg','.png':'image/png','.gif':'image/gif','.webp':'image/webp','.bmp':'image/bmp'};

export function validateVisionConfig(value){
  if(value===undefined)return null;
  if(!value||typeof value!=='object'||Array.isArray(value))throw new Error('vision 配置必须是对象');
  if(value.enabled!==undefined&&typeof value.enabled!=='boolean')throw new Error('vision.enabled 必须是布尔值');
  if(value.authMode!==undefined&&!['local-key','dsh-provider','file'].includes(value.authMode))throw new Error('vision.authMode 无效');
  for(const key of ['backend','provider','model','baseUrl','apiKey'])if(value[key]!==undefined&&(typeof value[key]!=='string'||value[key].length>500))throw new Error('vision.'+key+' 必须是字符串');
  for(const key of ['compactChars','screenshotChars','maxPerTurn','cacheMinutes','timeoutMs'])if(value[key]!==undefined&&(!Number.isInteger(value[key])||value[key]<0||value[key]>1000000))throw new Error('vision.'+key+' 必须是非负整数');
  return value;
}

async function keyFromFile(file,baseUrl){
  if(!file)return '';
  try{
    const raw=JSON.parse(await readFile(file,'utf8'));
    if(baseUrl&&raw?.origin&&raw.origin!==originOf(baseUrl))return '';
    const key=raw?.vision?.apiKey??raw?.apiKey??raw?.keys?.qwen??raw?.visionApiKey;
    return typeof key==='string'?key.trim():'';
  }catch{return '';}
}

export async function readLegacyVisionKey(config){
  return config?.apiKey?.trim()||keyFromFile(config?.apiKeyFile,config?.baseUrl||DEFAULT_VISION_BASE_URL);
}

export async function loadVision(config, {ctx,secretFile=ctx?.dshHomePath?.('yuyu-v3','vision.secret.json'),fetchImpl}={}){
  if(!config&&ctx?.dshHomePath){
    try{config=validateVisionConfig(JSON.parse(await readFile(ctx.dshHomePath('yuyu-v3','vision.config.json'),'utf8')));}
    catch{config=null;}
  }
  config??={};
  const localKey=await keyFromFile(secretFile,config.baseUrl||DEFAULT_VISION_BASE_URL);
  let authMode=config.authMode;
  if(authMode==null){
    if(config.apiKeyFile&&!localKey&&!config.apiKey)authMode='file';
    else if(localKey||config.apiKey||config.baseUrl)authMode='local-key';
    else authMode=typeof ctx?.get?.('llm')?.stream==='function'?'dsh-provider':'local-key';
  }
  const apiKey=authMode==='file'?await readLegacyVisionKey(config):localKey||config.apiKey||'';
  return createVision({...config,authMode,apiKey},{ctx,fetchImpl});
}

const promptFor=chars=>`你在帮一个微信聊天 AI 看对方发来的图片。先用不超过 12 字判断类型：微信聊天截图 / 界面截图 / 照片 / 表情包 / 其他。若是微信聊天截图：只看气泡位置判断说话人（左侧=对方，右侧绿色=本人），禁止按内容猜测，只写最后 2~3 条要点（谁说了什么）。其他图片：写 1~3 句客观描述。看不清就写「模糊」，不要编造。总字数不超过 ${chars} 字，不要复述这段提示。`;

// 截图与长截图要的是「上面写了什么」，120 字的概括会把内容弄丢，所以单独一套。
const shotPrompt=chars=>`你在帮一个微信聊天 AI 看对方发来的截图。规则：①只看气泡位置判断说话人——左侧一律写「对方：」、右侧绿色气泡一律写「本人：」，禁止按内容猜，也不要把「主人」「羽羽」当成说话人标签；②从上到下逐条转写文字，群名、时间、未读数也写；③不是聊天界面就按位置说清标题、按钮、数字；④最后一行用一句话总结这张图在说什么；⑤看不清的字写「模糊」，绝不编造；⑥总字数不超过 ${chars} 字，宁可条目短一点也不要漏掉人和话。不要复述这段规则。`;

// 只认文件头，不信扩展名：微信侧常把 wxgf/HEVC 伪装成 .jpg。
export function sniffMime(bytes,file=''){
  if(bytes.length>=3&&bytes[0]===0xff&&bytes[1]===0xd8&&bytes[2]===0xff)return 'image/jpeg';
  if(bytes.length>=8&&bytes.subarray(0,8).equals(Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a])))return 'image/png';
  if(bytes.length>=6&&bytes.subarray(0,4).toString('latin1')==='GIF8')return 'image/gif';
  if(bytes.length>=12&&bytes.subarray(0,4).toString('latin1')==='RIFF'&&bytes.subarray(8,12).toString('latin1')==='WEBP')return 'image/webp';
  if(bytes.length>=2&&bytes[0]===0x42&&bytes[1]===0x4d)return 'image/bmp';
  if(bytes.length>=4&&bytes.subarray(0,4).toString('latin1')==='ftyp')return 'video/hevc';
  return MIME[path.extname(file).toLowerCase()]??null;
}

const agent=new https.Agent({keepAlive:false});

// 直连：不走 HTTP(S)_PROXY。这台机器上 NODE_USE_ENV_PROXY=1 + Clash 会让默认 agent/fetch 走 127.0.0.1:7897，
// 而那条路径到 DashScope 的 TLS 握手会被打断（ECONNRESET），直连反而正常。
function postJson(url,{headers,body,signal}){
  return new Promise((resolve,reject)=>{
    const target=new URL(url);
    const local=target.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(target.hostname);
    if(!local&&target.protocol!=='https:')throw new Error('仅支持 HTTPS 或本机 HTTP');
    const request=(local?http:https).request(target,{
      method:'POST',signal,agent:local?false:agent,headers:{...headers,'content-length':Buffer.byteLength(body)}},response=>{
      const chunks=[];
      response.on('data',chunk=>chunks.push(chunk));
      response.on('end',()=>{
        const payload=Buffer.concat(chunks).toString('utf8');
        resolve({status:response.statusCode??0,ok:(response.statusCode??0)>=200&&(response.statusCode??0)<300,
          json:async()=>{try{return JSON.parse(payload);}catch{return null;}}});
      });
      response.on('error',reject);
    });
    request.on('error',reject);
    request.end(body);
  });
}

export function createVision(config={}, {ctx,fetchImpl,now=Date.now}={}){
  const apiKey=config.apiKey?.trim()??'';
  const dsh=config.authMode==='dsh-provider';
  const settings={enabled:config.enabled===true,authMode:config.authMode??'local-key',provider:config.provider??'',
    backend:config.backend??'dashscope',model:config.model??(dsh?'auto':'qwen-vl-max-latest'),
    baseUrl:config.baseUrl||DEFAULT_VISION_BASE_URL,
    keyConfigured:Boolean(apiKey),keyHint:apiKey?'••••'+(apiKey.length>4?apiKey.slice(-4):''):'',
    hasLegacyKeyFile:Boolean(config.apiKeyFile),
    compactChars:config.compactChars??120,screenshotChars:config.screenshotChars??600,maxPerTurn:config.maxPerTurn??3,cacheMinutes:config.cacheMinutes??10,
    timeoutMs:config.timeoutMs??60000,fallbackText:config.fallbackText??'[图片]'};
  const cache=new Map();
  const stats={calls:0,ok:0,failed:0,cached:0,lastError:null,lastMs:null,lastAt:null};
  const cacheKey=(digest,prompt)=>createHash('sha1').update(digest+'\0'+prompt).digest('hex');

  async function request(bytes,mime,prompt,maxTokens,signal,probe){
    if(dsh){
      if(!ctx?.get?.('llm')?.stream)return{error:'DSH 模型服务不可用'};
      // 探测与正常识图使用相同的附件引用，重复图片由宿主按 SHA-256 去重。
      const attachments=ctx.get('attachments');
      const image=typeof attachments?.saveImage==='function'
        ?{type:'image',attachment:await attachments.saveImage({data:new Uint8Array(bytes),mediaType:mime})}
        :{type:'image',mediaType:mime,data:bytes.toString('base64')};
      const result=await streamDshText(ctx,{provider:settings.provider,model:settings.model,image,userText:prompt,
        maxTokens,temperature:0.1,timeoutMs:settings.timeoutMs,signal,recordUsage:!probe});
      if(result.ok&&result.text)return{text:result.text};
      if(result.error==='image-unsupported')return{error:'所选 DSH 模型不支持图片输入，请选择多模态模型'};
      if(result.error==='no-dsh-model')return{error:'未找到所选 DSH 模型'};
      if(result.error==='timeout')return{error:'timeout'};
      // error 也可能是供应商的原始异常正文，只透出短错误码。
      if(typeof result.error==='string'&&/^[A-Z][A-Z0-9_]{1,63}$/u.test(result.error)&&!(apiKey&&result.error.includes(apiKey)))
        return{error:`DSH 识图流失败（${result.error}）`};
      return{error:'DSH 识图流失败，请确认所选模型支持图片输入'};
    }
    const body={model:settings.model,temperature:0.1,max_tokens:maxTokens,
      messages:[{role:'user',content:[{type:'image_url',image_url:{url:`data:${mime};base64,${bytes.toString('base64')}`}},{type:'text',text:prompt}]}]};
    const url=settings.baseUrl.replace(/\/+$/,'')+'/chat/completions';
    const init={method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+apiKey},body:JSON.stringify(body),signal};
    const response=await (fetchImpl?fetchImpl(url,init):postJson(url,init));
    if(response.status===401||response.status===403)return{error:'unauthorized'};
    if(!response.ok)return{error:'http-'+response.status};
    const data=await response.json().catch(()=>null);
    const text=data?.choices?.[0]?.message?.content;
    if(typeof text!=='string'||!text.trim())return{error:'bad-response'};
    return{text};
  }

  async function describeFile(file,options){
    if(!settings.enabled)return{error:'disabled'};
    if(!dsh&&!apiKey)return{error:'no-key'};
    let bytes;
    try{bytes=await readFile(file);}catch{return{error:'unreadable'};}
    return describeBuffer(bytes,{...options,file});
  }

  async function describeBuffer(bytes,{file='',prompt,maxTokens=256,cap=settings.compactChars,probe=false,signal}={}){
    if(!settings.enabled)return{error:'disabled'};
    if(!dsh&&!apiKey)return{error:'no-key'};
    if(bytes.length>MAX_BYTES)return{error:'too-large'};
    const mime=sniffMime(bytes,file);
    if(!mime)return{error:'unsupported-type'};
    if(mime==='video/hevc')return{error:'wxgf'};
    const digest=createHash('sha256').update(bytes).digest('hex');
    const effectivePrompt=prompt||promptFor(settings.compactChars);
    const key=cacheKey(digest,effectivePrompt);
    const hit=!probe&&cache.get(key);
    if(hit&&now()-hit.at<settings.cacheMinutes*60000){stats.cached++;return{text:hit.text,cached:true,ms:0};}
    stats.calls++;const started=now();
    for(let attempt=0;;attempt++){
      const timeout=AbortSignal.timeout(attempt?Math.max(1000,Math.floor(settings.timeoutMs/2)):settings.timeoutMs);
      const abort=signal?AbortSignal.any([timeout,signal]):timeout;
      let result;
      try{
        abort.throwIfAborted();
        result=await Promise.race([
          request(bytes,mime,effectivePrompt,maxTokens,abort,probe),
          new Promise((_,reject)=>abort.addEventListener('abort',()=>reject(abort.reason),{once:true})),
        ]);
      }catch(error){
        const timedOut=timeout.aborted||error?.name==='AbortError'||error?.code==='ABORT_ERR'||error?.name==='TimeoutError';
        result={error:signal?.aborted?'aborted':timedOut?'timeout':dsh?'DSH 识图失败，请检查模型的图片支持与附件服务':'network'};
      }
      if(result.error==='timeout'&&!probe&&!attempt)continue;
      stats.lastAt=Date.now();stats.lastMs=now()-started;stats.lastError=result.error??null;
      if(result.error){stats.failed++;return result;}
      let text=result.text.trim().replace(/[ \t]+/gu,' ');
      if(apiKey&&text.includes(apiKey))text='[已隐藏]';
      if(text.length>cap){
        const cut=text.slice(0,cap),line=cut.lastIndexOf('\n');
        text=(line>cap*0.5?cut.slice(0,line):cut).trimEnd();
      }
      if(cache.size>=40)cache.delete(cache.keys().next().value);
      cache.set(key,{text,at:now()});
      stats.ok++;
      return{text,ms:stats.lastMs,cached:false};
    }
  }

  return{settings,stats,describeFile,describeBuffer,
    async augment(event){
      const media=event?.media;
      if(!settings.enabled||media?.error)return null;
      const parts=Array.isArray(media?.parts)&&media.parts.length?media.parts:(media?.path?[media.path]:[]);
      if(!parts.length)return null;
      const kind=media.kind==='sticker'?'sticker':'image';
      // 长截图（含切段）与竖向截图走「逐条转写」，表情包/横向照片走短描述。
      const ratio=media.width&&media.height?media.height/media.width:0;
      const shot=parts.length>1||(kind==='image'&&(media.long===true||ratio>=1.5));
      const chars=shot?settings.screenshotChars:settings.compactChars;
      const texts=[];let cachedAll=true;let ms=0;
      for(const [index,file] of parts.entries()){
        const base=shot?shotPrompt(chars):promptFor(chars);
        const prompt=shot&&parts.length>1?`这是同一张长截图从上往下的第 ${index+1}/${parts.length} 段。\n`+base:base;
        const result=await describeFile(file,{prompt,cap:chars,maxTokens:shot?700:256});
        if(result.error){if(index===0)return{error:result.error,kind};continue;}
        cachedAll=cachedAll&&result.cached===true;
        ms+=result.ms??0;
        texts.push(result.text);
      }
      const text=texts.join('\n').trim();
      if(!text)return{error:'empty',kind};
      return{text,kind,cached:cachedAll,ms};
    }};
}

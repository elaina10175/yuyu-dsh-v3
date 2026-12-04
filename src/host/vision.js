import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import https from 'node:https';
import path from 'node:path';

// 识图只做一件事：把一张本地图片变成一句短描述。不碰会话、不碰记忆、不写日志正文。
const MAX_BYTES=8*1024*1024;
const MIME={'.jpg':'image/jpeg','.jpeg':'image/jpeg','.png':'image/png','.gif':'image/gif','.webp':'image/webp','.bmp':'image/bmp'};

export function validateVisionConfig(value){
  if(value===undefined)return null;
  if(!value||typeof value!=='object'||Array.isArray(value))throw new Error('vision 配置必须是对象');
  if(value.enabled!==undefined&&typeof value.enabled!=='boolean')throw new Error('vision.enabled 必须是布尔值');
  for(const key of ['backend','model','baseUrl','apiKey'])if(value[key]!==undefined&&(typeof value[key]!=='string'||value[key].length>500))throw new Error('vision.'+key+' 必须是字符串');
  for(const key of ['compactChars','screenshotChars','maxPerTurn','cacheMinutes','timeoutMs'])if(value[key]!==undefined&&(!Number.isInteger(value[key])||value[key]<0||value[key]>1000000))throw new Error('vision.'+key+' 必须是非负整数');
  return value;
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
    const request=https.request({hostname:target.hostname,port:target.port||443,path:target.pathname+target.search,
      method:'POST',agent,headers:{...headers,'content-length':Buffer.byteLength(body)}},response=>{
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
    if(signal){
      if(signal.aborted)request.destroy(Object.assign(new Error('aborted'),{name:'AbortError'}));
      else signal.addEventListener('abort',()=>request.destroy(Object.assign(new Error('aborted'),{name:'AbortError'})),{once:true});
    }
    request.end(body);
  });
}

export function createVision(config={}, {fetchImpl, now=Date.now}={}){
  const settings={enabled:config.enabled===true,backend:config.backend??'dashscope',model:config.model??'qwen-vl-max-latest',
    baseUrl:config.baseUrl??'https://dashscope.aliyuncs.com/compatible-mode/v1',apiKey:config.apiKey??'',
    compactChars:config.compactChars??120,screenshotChars:config.screenshotChars??600,maxPerTurn:config.maxPerTurn??3,cacheMinutes:config.cacheMinutes??10,
    timeoutMs:config.timeoutMs??60000,fallbackText:config.fallbackText??'[图片]'};
  const cache=new Map();
  const stats={calls:0,ok:0,failed:0,cached:0,lastError:null,lastMs:null,lastAt:null};
  const cacheKey=(digest,prompt)=>createHash('sha1').update(digest+'\0'+prompt).digest('hex');

  async function request(body,signal,cap=settings.compactChars){
    const url=settings.baseUrl.replace(/\/+$/,'')+'/chat/completions';
    const init={method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+settings.apiKey},body:JSON.stringify(body),signal};
    const response=await (fetchImpl?fetchImpl(url,init):postJson(url,init));
    if(response.status===401||response.status===403)return{error:'unauthorized'};
    if(!response.ok)return{error:'http-'+response.status};
    const data=await response.json().catch(()=>null);
    const text=data?.choices?.[0]?.message?.content;
    if(typeof text!=='string'||!text.trim())return{error:'bad-response'};
    let out=text.trim().replace(/[ \t]+/gu,' ');
    if(out.length>cap){
      const cut=out.slice(0,cap);
      const line=cut.lastIndexOf('\n');
      out=(line>cap*0.5?cut.slice(0,line):cut).trimEnd();
    }
    return{text:out};
  }

  async function describeFile(file,{prompt,maxTokens=256,cap=settings.compactChars}={}){
    if(!settings.enabled)return{error:'disabled'};
    if(!settings.apiKey)return{error:'no-key'};
    let bytes;
    try{bytes=await readFile(file);}catch{return{error:'unreadable'};}
    if(bytes.length>MAX_BYTES)return{error:'too-large'};
    const mime=sniffMime(bytes,file);
    if(!mime)return{error:'unsupported-type'};
    if(mime==='video/hevc')return{error:'wxgf'};
    const digest=createHash('sha256').update(bytes).digest('hex');
    const effectivePrompt=prompt||promptFor(settings.compactChars);
    const key=cacheKey(digest,effectivePrompt);
    const hit=cache.get(key);
    if(hit&&now()-hit.at<settings.cacheMinutes*60000){stats.cached++;return{text:hit.text,cached:true,ms:0};}
    const body={model:settings.model,temperature:0.1,max_tokens:maxTokens,
      messages:[{role:'user',content:[{type:'image_url',image_url:{url:`data:${mime};base64,${bytes.toString('base64')}`}},{type:'text',text:effectivePrompt}]}]};
    stats.calls++;const started=now();
    for(const attempt of [0,1]){
      const controller=new AbortController();
      const timer=setTimeout(()=>controller.abort(),attempt===0?settings.timeoutMs:Math.max(1000,Math.floor(settings.timeoutMs/2)));
      timer.unref?.();
      try{
        const result=await request(body,controller.signal,cap);
        if(!result.error){
          if(cache.size>=40)cache.delete(cache.keys().next().value);
          cache.set(key,{text:result.text,at:now()});
          stats.ok++;stats.lastMs=now()-started;stats.lastAt=Date.now();stats.lastError=null;
          return{...result,ms:now()-started,cached:false};
        }
        if(!['timeout','unauthorized'].includes(result.error)||attempt===1||result.error==='unauthorized'){
          stats.failed++;stats.lastError=result.error;stats.lastAt=Date.now();
          return result;
        }
      }catch(error){
        const timedOut=error?.name==='AbortError'||error?.code==='ABORT_ERR'||error?.name==='TimeoutError';
        if(!timedOut||attempt===1){stats.failed++;stats.lastError=timedOut?'timeout':'network';stats.lastAt=Date.now();return{error:timedOut?'timeout':'network'};}
      }finally{clearTimeout(timer);}
    }
    return{error:'timeout'};
  }

  return{settings,stats,describeFile,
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

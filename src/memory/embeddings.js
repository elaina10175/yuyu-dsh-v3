import {readFileSync} from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';

// 统一的 Embedding 入口：v4 原生模式读取 yuyu-v3/embedding/config.json，不读取 SurfCore 目录，也不把 apiKey 写进日志/异常。
const defaultCloudConfig=()=>path.join(process.env.DSH_HOME||path.join(os.homedir(),'.dsh'),'yuyu-v3','embedding','config.json');
// Node 24 在 NODE_USE_ENV_PROXY=1 时会把环境代理注入全局 http(s) 请求；显式 agent 才是真正的直连。
const DIRECT_HTTPS_AGENT=new https.Agent({keepAlive:false});
const DIRECT_HTTP_AGENT=new http.Agent({keepAlive:false});
const cleanText=text=>String(text??'').replace(/\s+/g,' ').trim().slice(0,6000);

export function readCloudProfile({configFile=defaultCloudConfig()}={}){
 let raw;
 try{raw=JSON.parse(readFileSync(configFile,'utf8'));}catch(error){const err=new Error('Embedding 云端配置不可读');err.code='embedding.no-profile';err.hint=configFile;throw err;}
 const id=raw?.active,profile=raw?.providers?.[id];
 if(!id||!profile)throw Object.assign(new Error('Embedding 云端配置缺少 active provider'),{code:'embedding.no-profile'});
 if(profile.allowRemote===false)throw Object.assign(new Error('Embedding 云端配置禁止远程调用'),{code:'embedding.remote-disabled'});
 if(!profile.apiKey)throw Object.assign(new Error('Embedding 云端配置缺少 apiKey'),{code:'embedding.no-key'});
 for(const key of ['endpoint','model','modelSpace'])if(typeof profile[key]!=='string'||!profile[key])throw Object.assign(new Error(`Embedding 云端配置缺少 ${key}`),{code:'embedding.no-profile'});
 return{id,endpoint:profile.endpoint,model:profile.model,modelSpace:profile.modelSpace,apiKey:profile.apiKey,allowRemote:profile.allowRemote!==false,configFile};
}

// 直连不走 fetch：Node 24 的 fetch 会继承 HTTP(S)_PROXY，本机代理未启动时会直接 ECONNREFUSED。
export async function embedDirect({texts,profile,timeoutMs=8000,signal,strict=false}={}){
 const list=(Array.isArray(texts)?texts:[]).map(strict?text=>text:cleanText);
 if(!list.length)return{vectors:[],dimension:0,modelSpace:profile?.modelSpace??'',usage:{},source:'direct-profile'};
 if(list.some(text=>!text))throw Object.assign(new Error('Embedding 输入包含空文本'),{code:'embedding.empty-text'});
 if(!profile)profile=readCloudProfile();
 const url=new URL(profile.endpoint);
 const body=JSON.stringify({model:profile.model,input:list,encoding_format:'float'});
 const transport=url.protocol==='https:'?'https':'http';
 const timeout=Math.max(200,Math.min(30000,Number(timeoutMs)||8000));
 return new Promise((resolve,reject)=>{
  let settled=false;
  const finish=(error,value)=>{if(settled)return;settled=true;error?reject(error):resolve(value);};
  const controller=new AbortController();
  if(signal){
   if(signal.aborted)return finish(Object.assign(new Error('Embedding 查询已取消'),{code:'embedding.aborted'}));
   signal.addEventListener('abort',()=>{controller.abort();finish(Object.assign(new Error('Embedding 查询已取消'),{code:'embedding.aborted'}));},{once:true});
  }
  const req=(transport==='https'?https:http).request({
   protocol:url.protocol,hostname:url.hostname,port:url.port||undefined,path:url.pathname+url.search,method:'POST',
   agent:transport==='https'?DIRECT_HTTPS_AGENT:DIRECT_HTTP_AGENT,
   headers:{'Content-Type':'application/json','Content-Length':Buffer.byteLength(body),...(profile.apiKey?{Authorization:`Bearer ${profile.apiKey}`}:{})},
   signal:controller.signal
  },res=>{
   const chunks=[];
   res.on('data',chunk=>chunks.push(chunk));
   res.on('end',()=>{
    const text=Buffer.concat(chunks).toString('utf8');
    let payload=null;try{payload=JSON.parse(text);}catch{}
    if(res.statusCode<200||res.statusCode>=300){
     const err=Object.assign(new Error(`Embedding 服务返回 HTTP ${res.statusCode}`),{code:`embedding.http-${res.statusCode}`,hint:payload?.hint??''});
     return finish(err);
    }
    if(strict){
     if(!Array.isArray(payload?.data))return finish(Object.assign(new Error('Embedding 返回无效'),{code:'embedding.bad-response'}));
     return finish(null,payload);
    }
    const rows=Array.isArray(payload?.data)?[...payload.data].sort((a,b)=>Number(a?.index??0)-Number(b?.index??0)):[];
    if(rows.length!==list.length)return finish(Object.assign(new Error('Embedding 返回数量与输入不一致'),{code:'embedding.bad-response'}));
    const dimension=Number(payload?.dimension)||rows[0]?.embedding?.length||0;
    if(!dimension)return finish(Object.assign(new Error('Embedding 返回空向量'),{code:'embedding.bad-response'}));
    if(payload?.model_space&&payload.model_space!==profile.modelSpace)return finish(Object.assign(new Error(`模型空间不匹配：服务为 ${payload.model_space}，配置为 ${profile.modelSpace}`),{code:'embedding.model-space-mismatch'}));
    finish(null,{vectors:rows.map(row=>Array.isArray(row?.embedding)?row.embedding.map(Number):[]),dimension,
     modelSpace:payload?.model_space??profile.modelSpace,usage:payload?.usage??{},source:'direct-profile'});
   });
  });
  req.setTimeout(timeout,()=>{controller.abort();finish(Object.assign(new Error('Embedding 查询超时'),{code:'embedding.timeout'}));});
  req.on('error',error=>finish(Object.assign(new Error(`Embedding 服务不可达：${error?.message??error}`),{code:'embedding.service-down'})));
  req.end(body);
 });
}

/** 有界、可降级的 Embedding 客户端（支持原生 profile 直连或注入宿主 service.embed）。 */
export class EmbeddingClient {
 constructor({service=null,profile=null,profileFile=defaultCloudConfig(),timeoutMs=2000,directFallback=false,now=Date.now}={}){
  Object.assign(this,{service,profile,profileFile,timeoutMs,directFallback,now});
  this.last={at:null,source:null,ms:null,code:null};
 }
 status(){return{configured:Boolean(this.service||this.profile||this.profileFile),service:Boolean(this.service),directFallback:this.directFallback,last:this.last};}
 async embed(texts,{timeoutMs=this.timeoutMs,signal}={}){
  const started=this.now();
  const service=typeof this.service==='function'?this.service():this.service;
  const budget=Math.max(200,Math.min(15000,Number(timeoutMs)||this.timeoutMs));
  let result,primaryError=null;
  try{
   result=service?await service.embed({texts,timeoutMs:budget,signal}):await embedDirect({texts,profile:this.profile??readCloudProfile({configFile:this.profileFile}),timeoutMs:budget,signal});
  }catch(error){
   primaryError=error;
   // 宿主服务不可达或超时：直连是同一个云端 profile 的受控兜底，不改变模型空间。
   if(!service||!this.directFallback||signal?.aborted)throw error;
   try{result=await embedDirect({texts,profile:this.profile??readCloudProfile({configFile:this.profileFile}),timeoutMs:budget,signal});}
   catch{throw primaryError;}
  }
  try{
   const vectors=Array.isArray(result?.vectors)?result.vectors:[];
   if(vectors.length!==texts.length)throw Object.assign(new Error('Embedding 返回数量与输入不一致'),{code:'embedding.bad-response'});
   this.last={at:this.now(),source:result?.source??(service?'surfcore-service':'direct-profile'),ms:this.now()-started,code:null};
   return{vectors,dimension:Number(result?.dimension)||vectors[0]?.length||0,modelSpace:result?.modelSpace??'',source:this.last.source};
  }catch(error){
   this.last={at:this.now(),source:service?'surfcore-service':'direct-profile',ms:this.now()-started,code:error?.code??'embedding.error'};
   throw error;
  }
 }
}

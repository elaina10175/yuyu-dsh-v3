import {readFileSync,openSync,writeFileSync,closeSync,fsyncSync,renameSync,unlinkSync,mkdirSync} from 'node:fs';
import {dirname} from 'node:path';
import {randomUUID} from 'node:crypto';
import {unit} from './index-storage.js';
import {embedDirect} from './embeddings.js';

const preset=(endpoint,model,dimension,maxBatchSize=16)=>({endpoint,model,dimension,maxBatchSize,
 modelSpace:model+'@'+dimension+'-cloud-v1',allowRemote:true,apiKey:''});
const providers={
 alibaba:{...preset('https://dashscope.aliyuncs.com/compatible-mode/v1/embeddings','text-embedding-v3',1024,10),maxInputTokens:8192},
 siliconflow:preset('https://api.siliconflow.cn/v1/embeddings','BAAI/bge-m3',1024),
 zhipu:preset('https://open.bigmodel.cn/api/paas/v4/embeddings','embedding-3',2048),
 openai:preset('https://api.openai.com/v1/embeddings','text-embedding-3-small',1536),
 custom:{endpoint:'',model:'',modelSpace:'',apiKey:'',maxBatchSize:10,allowRemote:true}
};
const local={enabled:false,endpoint:'http://127.0.0.1:11434/v1/embeddings',model:'',modelSpace:'',maxBatchSize:16};
const MESSAGES={
 endpoint:'向量接口端点地址无效（云端需 HTTPS，本地支持本机或局域网 HTTP）',
 'new-space-required':'修改模型名称后请同时填写新的模型空间标识（modelSpace），避免维度混算',
 'duplicate-space':'模型空间标识与其他厂商重复，请换用唯一标识',
 config:'向量配置缺少必填项（模型名/端点/模型空间）',
 'unreadable-config':'向量配置文件损坏，请核对后重写',
};
const fail=code=>Object.assign(new Error(MESSAGES[code]??'Embedding 请求或配置无效'),{code:'embedding.'+code});
const valid=value=>typeof value==='string'&&value.trim()&&value.length<=512&&!/[\p{C}]/u.test(value);
function isPrivateLanHost(hostname){
 const m=String(hostname??'').match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
 if(!m)return false;
 const parts=m.slice(1).map(Number);
 if(parts.some(n=>n>255))return false;
 return parts[0]===10||(parts[0]===192&&parts[1]===168)||(parts[0]===172&&parts[1]>=16&&parts[1]<=31);
}
function endpoint(value,isLocal){
 let url;
 try{url=new URL(value);}catch{throw fail('endpoint');}
 const host=url.hostname.toLowerCase();
 const loopback=['127.0.0.1','[::1]','localhost'].includes(host);
 const localAllowed=loopback||isPrivateLanHost(host);
 const queryHasCreds=/(?:^|&)(?:api[_-]?key|key|token|secret|password|auth)=/i.test(url.search.slice(1));
 if(!valid(value)||url.username||url.password||url.hash||queryHasCreds||!['http:','https:'].includes(url.protocol)||
    (isLocal&&!localAllowed)||(!localAllowed&&url.protocol!=='https:'))throw fail('endpoint');
 return value;
}
function normalize(raw={}){
 if(!raw||typeof raw!=='object')raw={};
 const active=raw.activeProvider??raw.active??'alibaba';
 const activeProvider=Object.hasOwn(providers,active)?active:'custom';
 const result={schema:3,mode:raw.mode??(raw.active?'cloud':'disabled'),activeProvider,configVersion:raw.configVersion??0,
  providers:{},local:{...local,...raw.local}};
 for(const [key,base] of Object.entries(providers)){
  const input=raw.providers?.[key===activeProvider?active:key]??{};
  result.providers[key]={...base,...input,maxBatchSize:Math.min(base.maxBatchSize,Number.isSafeInteger(input.maxBatchSize)&&input.maxBatchSize>0?input.maxBatchSize:base.maxBatchSize)};
  if(input.model&&input.model!==base.model&&!input.dimension)delete result.providers[key].dimension;
  if(key==='alibaba')result.providers[key].maxInputTokens=8192;
  if(raw.allowRemote===false)result.providers[key].allowRemote=false;
 }
 result.local.maxBatchSize=Math.max(1,Math.min(16,Number(result.local.maxBatchSize)||16));
 if(!Number.isSafeInteger(result.local.maxBatchSize))result.local.maxBatchSize=16;
 if(!['disabled','cloud','local'].includes(result.mode))result.mode='disabled';
 return result;
}
function atomic(file,value){
 mkdirSync(dirname(file),{recursive:true});
 const tmp=file+'.'+randomUUID()+'.tmp';
 try{
  const fd=openSync(tmp,'wx',0o600);
  try{writeFileSync(fd,JSON.stringify(value,null,2));fsyncSync(fd);}finally{closeSync(fd);}
  renameSync(tmp,file);
 }finally{try{unlinkSync(tmp);}catch{}}
}

export class EmbeddingHub {
 constructor({configFile,profileFile,config,transport,fetchImpl}={}){
  this.file=configFile??profileFile;
  if(!config&&this.file){
   try{config=JSON.parse(readFileSync(this.file,'utf8'));}catch(error){if(error.code!=='ENOENT')this.invalid=true;}
  }
  this.config=normalize(config);
  this.transport=transport;
  this.fetchImpl=fetchImpl;
  this.dimensions=new Map();
 }
 get profile(){
  const c=this.config;
  return c.mode==='local'?c.local:c.mode==='cloud'?c.providers[c.activeProvider]:null;
 }
 get modelSpace(){return this.profile?.modelSpace||'';}
 get maxBatchSize(){return this.profile?.maxBatchSize??0;}
 get available(){
  const p=this.profile;
  if(!p||!valid(p.model)||!valid(p.modelSpace))return false;
  if([...Object.values(this.config.providers),this.config.local].some(item=>item!==p&&item.modelSpace===p.modelSpace))return false;
  try{endpoint(p.endpoint,this.config.mode==='local');}catch{return false;}
  return this.config.mode==='local'?p.enabled===true:p.allowRemote!==false&&Boolean(p.apiKey);
 }
 status(){return this.publicStatus();}
 publicStatus(){
  const {mode,activeProvider,configVersion,providers,local}=this.config;
  const safe=(p,isLocal=false)=>{
   let address='';
   try{address=endpoint(p.endpoint,isLocal);}catch{}
   return {endpoint:address,model:p.model,modelSpace:p.modelSpace,dimension:p.dimension,maxBatchSize:p.maxBatchSize,
    maxInputTokens:p.maxInputTokens,allowRemote:p.allowRemote,enabled:p.enabled,hasKey:Boolean(p.apiKey),keyMasked:p.apiKey?'••••••••':''};
  };
  return {mode,activeProvider,configVersion,configured:this.available,modelSpace:this.modelSpace,maxBatchSize:this.maxBatchSize,
   providers:Object.fromEntries(Object.entries(providers).map(([key,p])=>[key,safe(p)])),local:safe(local,true)};
 }
 saveConfig(values){
  if(this.invalid)throw fail('unreadable-config');
  const next=structuredClone(this.config);
  if(values.expectedConfigVersion!==undefined&&values.expectedConfigVersion!==next.configVersion)
   throw Object.assign(new Error('向量配置已更新，请刷新后重试'),{code:'config.version-conflict'});
  const id=values.provider??values.activeProvider??next.activeProvider;
  if(!Object.hasOwn(providers,id)||!Object.hasOwn(providers,values.activeProvider??id)||
    !['disabled','cloud','local'].includes(values.mode??next.mode))throw fail('config');
  next.mode=values.mode??next.mode;
  next.activeProvider=values.activeProvider??id;
  const p=next.providers[id];
  for(const key of ['model','modelSpace','endpoint','apiKey','localEndpoint','localModel','localModelSpace']){
   if(values[key]===undefined)continue;
   if(next.mode==='disabled'&&key!=='apiKey'&&values[key]==='')continue;
   if(!valid(values[key])&&!(key==='apiKey'&&values[key]===''))throw fail('config');
   if(key.startsWith('local'))next.local[key[5].toLowerCase()+key.slice(6)]=values[key].trim();
   else p[key]=values[key].trim();
  }
  if(values.allowRemote!==undefined){
   if(typeof values.allowRemote!=='boolean')throw fail('config');
   p.allowRemote=values.allowRemote;
  }
  if(p.endpoint)endpoint(p.endpoint,false);
  endpoint(next.local.endpoint,true);
  for(const [before,after] of [[this.config.providers[id],p],[this.config.local,next.local]]){
   if(before.model&&before.model!==after.model&&before.modelSpace===after.modelSpace)throw fail('new-space-required');
   if(before.model!==after.model)delete after.dimension;
  }
  if(p.endpoint!==this.config.providers[id].endpoint&&values.apiKey===undefined)p.apiKey='';
  next.local.enabled=next.mode==='local';
  const chosen=next.mode==='local'?next.local:next.providers[next.activeProvider];
  if(next.mode!=='disabled'&&(!chosen.model||!chosen.modelSpace||!chosen.endpoint))throw fail('config');
  if(next.mode!=='disabled'&&[...Object.values(next.providers),next.local].some(item=>item!==chosen&&item.modelSpace===chosen.modelSpace))
   throw fail('duplicate-space');
  next.configVersion++;
  if(this.file)atomic(this.file,next);
  this.config=next;
  return this.publicStatus();
 }
 async embed(texts,{purpose='query',modelSpace=this.modelSpace,timeoutMs=8000,deadline=Infinity,signal}={}){
  const p=this.profile;
  if(!this.available||modelSpace!==p.modelSpace)throw fail('unavailable');
  if(!Array.isArray(texts)||!texts.length||texts.some(t=>typeof t!=='string'||!t.trim()||t.length>(p.maxInputTokens??8192)))throw fail('input');
  const end=Math.min(deadline,Date.now()+timeoutMs);
  const vectors=[];
  let dimension=p.dimension||this.dimensions.get(modelSpace);
  for(let i=0;i<texts.length;i+=p.maxBatchSize){
   const batch=texts.slice(i,i+p.maxBatchSize),remaining=end-Date.now();
   if(remaining<=0||signal?.aborted)throw fail('timeout');
   const controller=new AbortController();
   const abort=()=>controller.abort();
   signal?.addEventListener('abort',abort,{once:true});
   const timer=setTimeout(abort,remaining);
   try{
    const request=async()=>{
     const args={profile:p,texts:batch,modelSpace,purpose,timeoutMs:remaining,signal:controller.signal};
     if(this.transport)return this.transport(args);
     if(!this.fetchImpl)return embedDirect({...args,strict:true});
     const res=await this.fetchImpl(p.endpoint,{method:'POST',redirect:'error',signal:controller.signal,
      headers:{'Content-Type':'application/json',...(p.apiKey?{Authorization:'Bearer '+p.apiKey}:{})},
      body:JSON.stringify({input:batch,model:p.model,encoding_format:'float'})});
     if(res.ok===false||res.status>=400)throw fail('http-'+res.status);
     return res.json();
    };
    const response=await Promise.race([request(),new Promise((_,reject)=>controller.signal.addEventListener('abort',()=>reject(fail('timeout')),{once:true}))]);
    if(controller.signal.aborted||Date.now()>end||this.profile!==p)throw fail('timeout');
    if(response?.status>=400)throw fail('http-'+response.status);
    if((response?.model_space??response?.modelSpace??modelSpace)!==modelSpace)throw fail('model-space-mismatch');
    const rows=response?.data??response?.vectors?.map((embedding,index)=>({embedding,index}));
    if(!Array.isArray(rows)||rows.length!==batch.length)throw fail('bad-response');
    const ordered=new Array(batch.length);
    for(const r of rows){
     const idx=batch.length===1&&r?.index===undefined?0:r?.index;
     if(!Number.isSafeInteger(idx)||idx<0||idx>=batch.length||ordered[idx]!==undefined)throw fail('bad-response');
     ordered[idx]=r;
    }
    dimension??=ordered[0]?.embedding?.length;
    if((response.dimension!=null&&response.dimension!==dimension)||ordered.some(r=>!Array.isArray(r.embedding)||!unit(r.embedding,dimension)))throw fail('dimension-mismatch');
    vectors.push(...ordered.map(r=>r.embedding));
   }catch(error){
    throw fail(/^embedding\.(?:http-\d{3}|bad-response|dimension-mismatch|model-space-mismatch|timeout)$/.test(error?.code)?error.code.slice(10):'service-down');
   }finally{clearTimeout(timer);signal?.removeEventListener('abort',abort);}
  }
  this.dimensions.set(modelSpace,dimension);
  return {vectors,dimension,modelSpace,source:this.config.mode};
 }
}

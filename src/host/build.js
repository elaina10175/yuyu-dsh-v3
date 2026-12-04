// H0：让「已加载构建」与「磁盘构建」可分别核对。
// 已加载版本在本模块被载入时读取一次，之后磁盘被替换也不会改变它；
// 指纹算法与 transport/python/yuyu_transport/build.py 完全一致（相对路径排序 + 每文件 sha256）。
import {createHash} from 'node:crypto';
import {readdirSync,readFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const packageFile=fileURLToPath(new URL('../../package.json',import.meta.url));
const transportRoot=fileURLToPath(new URL('../../transport/python/',import.meta.url));
const fingerprintCache=new Map();

function readBuild(file){
  let value={};
  try{value=JSON.parse(readFileSync(file,'utf8'));}catch{}
  return Object.freeze({name:typeof value.name==='string'?value.name:'',version:typeof value.version==='string'?value.version:''});
}

// 读取器同时持有「载入时刻」与「此刻磁盘」两个视角；拆出来是为了能在测试里
// 真的改一次磁盘上的 package.json，验证已加载版本不会跟着变。
export function createBuildReader(file){
  const loaded=readBuild(file);
  return {loaded,disk:()=>readBuild(file)};
}

const reader=createBuildReader(packageFile);

// 进程内实际加载的构建（模块载入时刻读取）。
export const LOADED_BUILD=reader.loaded;

// 磁盘上当前构建（每次询问时读取，用来发现「装了新版但进程仍跑旧代码」）。
export function diskBuild(){return reader.disk();}

function fingerprint(root){
  const files=[];
  const walk=(dir,prefix)=>{
    for(const entry of readdirSync(dir,{withFileTypes:true})){
      if(entry.name==='__pycache__')continue;
      const rel=prefix?prefix+'/'+entry.name:entry.name;
      if(entry.isDirectory()){walk(path.join(dir,entry.name),rel);continue;}
      if(entry.name.endsWith('.py'))files.push({rel,file:path.join(dir,entry.name)});
    }
  };
  walk(root,'');
  files.sort((a,b)=>a.rel<b.rel?-1:a.rel>b.rel?1:0);
  const outer=createHash('sha256');
  for(const item of files){
    const inner=createHash('sha256').update(readFileSync(item.file)).digest('hex');
    outer.update(item.rel);outer.update(Buffer.from([0]));outer.update(inner);outer.update(Buffer.from('\n'));
  }
  return {value:outer.digest('hex'),files:files.length};
}

// 磁盘上 Python transport 的指纹；默认根 10 秒内复用，避免面板轮询反复读盘。
// 传入自定义根（测试夹具）时不走缓存。
export function transportFingerprint(root=transportRoot){
  const cache=root===transportRoot,now=Date.now(),cached=cache?fingerprintCache.get(root):null;
  if(cached&&now-cached.at<10000)return cached.value;
  let value;
  try{value=fingerprint(root);}catch{value={value:null,files:0};}
  if(cache)fingerprintCache.set(root,{at:now,value});
  return value;
}

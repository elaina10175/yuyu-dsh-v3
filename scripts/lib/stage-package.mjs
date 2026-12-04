import { gunzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync, existsSync, symlinkSync } from 'node:fs';
import path from 'node:path';
import { project } from './paths.mjs';

// 仅为临时 API 原型解包精确发布包；不运行 npm install 或生命周期脚本。
export async function stagePackage(name,version) {
  const response=await fetch(`https://registry.npmjs.org/${name}/${version}`,{signal:AbortSignal.timeout(30000)});
  if(!response.ok)throw new Error(`发布包元数据 HTTP ${response.status}`);
  const meta=await response.json();
  const responseTar=await fetch(meta.dist.tarball,{signal:AbortSignal.timeout(30000)});
  if(!responseTar.ok)throw new Error(`发布包 HTTP ${responseTar.status}`);
  const bytes=Buffer.from(await responseTar.arrayBuffer());
  if('sha512-'+createHash('sha512').update(bytes).digest('base64')!==meta.dist.integrity)throw new Error('包完整性不匹配');
  const dir=path.join(project,'local/probes',`${name}-${version}`);
  const tar=gunzipSync(bytes);
  for(let offset=0;offset+512<=tar.length;){
    const header=tar.subarray(offset,offset+512);if(header.every(b=>b===0))break;
    const str=(a,b)=>header.subarray(a,b).toString('utf8').replace(/\0.*$/s,'');
    const prefix=str(345,500),shortName=str(0,100),entry=prefix?prefix+'/'+shortName:shortName;
    const size=parseInt(str(124,136).trim(),8)||0,type=str(156,157);
    if((type==='0'||type==='')&&entry.startsWith('package/')){
      const relative=entry.slice(8),target=path.resolve(dir,relative);
      if(!target.startsWith(path.resolve(dir)+path.sep)||relative.includes('..')||path.isAbsolute(relative))throw new Error('不安全的 tar 路径');
      if(offset+512+size>tar.length)throw new Error('tar 文件截断');
      mkdirSync(path.dirname(target),{recursive:true});writeFileSync(target,tar.subarray(offset+512,offset+512+size));
    }
    offset+=512+Math.ceil(size/512)*512;
  }
  const modules=path.join(dir,'node_modules');
  if(!existsSync(modules))symlinkSync(path.join(path.resolve(process.env.YUYU_DSH_APP),'node_modules'),modules,'junction');
  return {dir,integrity:meta.dist.integrity};
}

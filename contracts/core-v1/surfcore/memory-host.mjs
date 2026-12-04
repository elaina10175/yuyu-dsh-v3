import { access, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { DatabaseSync, backup } from 'node:sqlite';
import path from 'node:path';

const databases=['memory.sqlite','revocations.sqlite'];
const exists=async filename=>{
  try{await access(filename);return true;}catch(error){if(error.code==='ENOENT')return false;throw error;}
};

export function createYuyuMemoryHost({directory}){
  let active;
  return Object.freeze({
    version:1,
    async open({legacyDirectory,openEngine,...options}){
      if(active)throw new Error('SurfCore 羽羽记忆服务已有写入者');
      if(path.resolve(directory)===path.resolve(legacyDirectory))throw new Error('SurfCore 与旧记忆库需要独立目录');
      active=true;
      let legacyWriter;
      try{
        await mkdir(legacyDirectory,{recursive:true});
        legacyWriter=new DatabaseSync(path.join(legacyDirectory,'memory-writer.sqlite'));
        legacyWriter.exec('PRAGMA busy_timeout=0; BEGIN EXCLUSIVE');
        await migrate(directory,legacyDirectory);
        const engine=await openEngine({directory,...options});
        let stopping;
        return {...engine,stop(){return stopping??=engine.stop().finally(()=>{legacyWriter.close();active=false;});}};
      }catch(error){legacyWriter?.close();active=false;throw error;}
    }
  });
}

async function migrate(directory,legacyDirectory){
  const marker=path.join(directory,'migration-v1.json');
  if(await exists(directory)){
    if(!await exists(marker))throw new Error('SurfCore 记忆目录缺少迁移记录，请核对后重试');
    const state=JSON.parse(await readFile(marker,'utf8'));
    const present=await Promise.all(databases.map(name=>exists(path.join(directory,name))));
    if(state.version!==1||((state.migrated||present.some(Boolean))&&!present.every(Boolean))){
      throw new Error('SurfCore 记忆库或撤回日志不齐，请核对备份');
    }
    return;
  }
  const present=await Promise.all(databases.map(name=>exists(path.join(legacyDirectory,name))));
  if(present.some(Boolean)&&!present.every(Boolean))throw new Error('旧记忆库与撤回日志不齐，请恢复备份后重试');
  await mkdir(path.dirname(directory),{recursive:true});
  const staged=await mkdtemp(directory+'.staging-');
  try{
    if(present.every(Boolean)){
      for(const name of databases){
        const source=new DatabaseSync(path.join(legacyDirectory,name),{readOnly:true});
        try{await backup(source,path.join(staged,name));}finally{source.close();}
        const copy=new DatabaseSync(path.join(staged,name),{readOnly:true});
        try{
          if(copy.prepare('PRAGMA quick_check').get()?.quick_check!=='ok')throw new Error('SurfCore 记忆库副本未通过完整性检查');
        }finally{copy.close();}
      }
    }
    await writeFile(path.join(staged,'migration-v1.json'),JSON.stringify({version:1,migrated:present.every(Boolean)}),{flag:'wx'});
    await rename(staged,directory);
  }finally{
    if(path.dirname(staged)===path.dirname(directory)&&staged.startsWith(directory+'.staging-'))
      await rm(staged,{recursive:true,force:true});
  }
}

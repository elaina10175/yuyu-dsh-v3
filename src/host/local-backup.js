import {DatabaseSync,backup} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {copyFile,cp,mkdir,rename,rm,stat,writeFile} from 'node:fs/promises';
import path from 'node:path';
export async function backupPausedRuntime(dataDir,folder,memoryDirectory=dataDir,personaDir,extDataDir){
 const staging=folder+'.tmp-'+randomUUID();
 try{
  await stageBackup(dataDir,staging,memoryDirectory,personaDir,extDataDir);
  await rename(staging,folder);
  return{saved:true,folder,paused:true};
 }finally{await rm(staging,{recursive:true,force:true});}
}
async function stageBackup(dataDir,folder,memoryDirectory,personaDir,extDataDir){
 await mkdir(folder,{recursive:true});const files=[];
 for(const name of ['host.sqlite','transport.sqlite','memory.sqlite','revocations.sqlite','work.sqlite','core-turns.sqlite']){
  const source=path.join(['memory.sqlite','revocations.sqlite','work.sqlite'].includes(name)?memoryDirectory:dataDir,name);
  try{await stat(source);}catch(error){if(error.code==='ENOENT'&&name!=='host.sqlite')continue;throw error;}
  const db=new DatabaseSync(source,{readOnly:true});try{await backup(db,path.join(folder,name));files.push(name);}finally{db.close();}
 }
 for(const name of ['proactive-outreach.json','proactive-bili-dynamics.json','proactive-bili-share.json','bili-public-interests.json','wechat-bili-alignments.json','bili-feed-cache.json']){
  try{await copyFile(path.join(dataDir,name),path.join(folder,name));files.push(name);}
  catch(error){if(error.code!=='ENOENT')throw error;}
 }
 if(extDataDir){
  try{
   await copyFile(path.join(extDataDir,'extensions-state.json'),path.join(folder,'extensions-state.json'));
   files.push('extensions-state.json');
  }catch(error){if(error.code!=='ENOENT')throw error;}
  // 热备 B 站扩展站内动作账本与非敏感配置（严禁将 credentials/ 凭据放入普通备份包）
  const biliActions=path.join(extDataDir,'bilibili','actions.sqlite');
  if(await stat(biliActions).catch(error=>{if(error.code==='ENOENT')return null;throw error;})){
   const db=new DatabaseSync(biliActions,{readOnly:true});
   try{await backup(db,path.join(folder,'bili-actions.sqlite'));files.push('bili-actions.sqlite');}
   finally{db.close();}
  }
  try{
   await copyFile(path.join(extDataDir,'bilibili','bili.config.json'),path.join(folder,'bili.config.json'));
   files.push('bili.config.json');
  }catch(error){if(error.code!=='ENOENT')throw error;}
  try{
   await copyFile(path.join(extDataDir,'bilibili','bili-feed-cache.json'),path.join(folder,'bili-ext-feed-cache.json'));
   files.push('bili-ext-feed-cache.json');
  }catch(error){if(error.code!=='ENOENT')throw error;}
  const biliStateDir=path.join(extDataDir,'bilibili','state');
  if(await stat(biliStateDir).catch(error=>{if(error.code==='ENOENT')return null;throw error;})){
   const pendingState=path.join(folder,'.bili-state-'+randomUUID());
   try{
    await cp(biliStateDir,pendingState,{
     recursive:true,
     filter:src=>{
      const base=path.basename(src);
      return !base.endsWith('.tmp')&&!/^dm-.*\.json$/iu.test(base);
     },
    });
    await rename(pendingState,path.join(folder,'bili-state'));
    files.push('bili-state');
   }finally{await rm(pendingState,{recursive:true,force:true});}
  }
 }
 if(personaDir&&await stat(personaDir).catch(error=>{if(error.code!=='ENOENT')throw error;})){
  const pending=path.join(folder,'.persona-'+randomUUID());
  try{
   await cp(personaDir,pending,{recursive:true});
   await rename(pending,path.join(folder,'persona'));
   files.push('persona');
  }finally{await rm(pending,{recursive:true,force:true});}
 }
 await writeFile(path.join(folder,'manifest.json'),JSON.stringify({at:new Date().toISOString(),files,restorePolicy:'保留当前撤销日志和渠道投递账本。恢复旧桌宠账本时先轮换适配器代次。'},null,2));
}

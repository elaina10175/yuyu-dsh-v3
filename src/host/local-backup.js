import {DatabaseSync,backup} from 'node:sqlite';
import {copyFile,mkdir,stat,writeFile} from 'node:fs/promises';
import path from 'node:path';
export async function backupPausedRuntime(dataDir,folder,memoryDirectory=dataDir){
 await mkdir(folder,{recursive:true});const files=[];
 for(const name of ['host.sqlite','transport.sqlite','memory.sqlite','revocations.sqlite','core-turns.sqlite']){
  const source=path.join(['memory.sqlite','revocations.sqlite'].includes(name)?memoryDirectory:dataDir,name);
  try{await stat(source);}catch(error){if(error.code==='ENOENT'&&!['host.sqlite','transport.sqlite'].includes(name))continue;throw error;}
  const db=new DatabaseSync(source,{readOnly:true});try{await backup(db,path.join(folder,name));files.push(name);}finally{db.close();}
 }
 for(const name of ['proactive-outreach.json','proactive-bili-dynamics.json','proactive-bili-share.json','bili-public-interests.json','wechat-bili-alignments.json','bili-feed-cache.json']){
  try{await copyFile(path.join(dataDir,name),path.join(folder,name));files.push(name);}
  catch(error){if(error.code!=='ENOENT')throw error;}
 }
 await writeFile(path.join(folder,'manifest.json'),JSON.stringify({at:new Date().toISOString(),files,restorePolicy:'保留当前撤销日志和渠道投递账本。恢复旧桌宠账本时先轮换适配器代次。'},null,2));
 return{saved:true,folder,paused:true};
}

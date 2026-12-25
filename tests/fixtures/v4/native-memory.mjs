import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {openMemoryEngine} from '../../../src/memory/engine.js';
import {EmbeddingHub} from '../../../src/memory/embedding-hub.js';

export const day=86400000;
export function stubHub(transport){
 return new EmbeddingHub({config:{mode:'local',local:{enabled:true,model:'tiny',modelSpace:'tiny@2'}},
  transport:transport??(({texts})=>({vectors:texts.map(()=>[1,0])}))});
}
export async function fixture(t,options={}){
 const root=mkdtempSync(join(tmpdir(),'yuyu-1bc-'));
 const config={accountId:'a',generation:'g',peers:[{chatId:'p',chatType:'private',isMaster:true}]};
 const open=extra=>openMemoryEngine({directory:join(root,'memory'),config,index:false,nativeNarrative:true,...options,...extra});
 let core=await open();
 t.after(async()=>{await core.stop();rmSync(root,{recursive:true,force:true});});
 const entry=(id,text,extra={})=>({accountId:'a',epoch:'g',channel:'wechat',chatType:'private',chatId:'p',
   subject:'p',role:'user',occurredAt:Date.now(),text,eventId:'wxdb:'+id,...extra});
 return {root,entry,get core(){return core;},get db(){return core.store.db;},
  get destination(){return core.identity.wechat({...config,chatId:'p',chatType:'private',senderId:'p',eventId:'wxdb:now'});},
  add(...args){core.narrative.addDialogue(entry(...args));},
  fact(id,text){
   return core.store.bind({accountId:'a',chatType:'private',chatId:'p',senderId:'p'},
    {kind:'admitted-message',eventId:'wxdb:'+id,text,sentAt:Date.now()}).operator(text,text);
  },
  async restart(extra={}){await core.stop();core=await open(extra);}
 };
}

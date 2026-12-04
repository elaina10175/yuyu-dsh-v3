import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {PersonaService} from '../src/agent/persona-service.js';

function fixture(t){
 const dir=mkdtempSync(path.join(tmpdir(),'yuyu-persona-'));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 writeFileSync(path.join(dir,'character.md'),'核心：嘴硬心软。');
 writeFileSync(path.join(dir,'voice.md'),'口吻：短句，先怼后关心。');
 writeFileSync(path.join(dir,'style.json'),JSON.stringify({savage:3}));
 mkdirSync(path.join(dir,'scenes'));
 writeFileSync(path.join(dir,'scenes','wechat-private.md'),'私聊场景：更亲近。');
 return dir;
}

test('没有 SurfCore 服务时退回本地三件套，并保留场景文件',t=>{
 const dir=fixture(t);
 const persona=new PersonaService({localDir:dir});
 persona.initialize();
 const snap=persona.snapshot('wechat-private');
 assert.match(snap.text,/核心：嘴硬心软。/);
 assert.match(snap.text,/口吻：短句/);
 assert.match(snap.text,/私聊场景/);
 assert.equal(snap.source,'local');
});

test('首次没有角色才迁移；已有角色不拿本地旧文件覆盖控制台版本',t=>{
 const dir=fixture(t);
 const calls=[];
 const service={initialized:false,status(){return{initialized:this.initialized};},ensure(values){calls.push(values);this.initialized=true;return{ok:true,revision:'r1'};},snapshot(){return{ok:true,text:'远程版本',revision:'r1'};}};
 const persona=new PersonaService({localDir:dir,service});
 persona.initialize();
 persona.initialize();
 assert.equal(calls.length,1);
 assert.equal(calls[0].name,'羽羽');
 assert.match(calls[0].core,/核心/);
});

test('回合开始冻结人设快照，回合中远端变化不影响已提交的会话',t=>{
 const dir=fixture(t);
 let version=1;
 const service={
  status(){return{initialized:true};},
  snapshot(){return{ok:true,text:'版本'+version,revision:'r'+version};}
 };
 const persona=new PersonaService({localDir:dir,service});
 persona.initialize();
 const first=persona.beginTurn('s1','wechat-private');
 assert.equal(first.text,'版本1');
 version=2;
 assert.equal(persona.textFor('s1'),'版本1');
 const second=persona.beginTurn('s2','wechat-group');
 assert.equal(second.text,'版本2');
 assert.equal(persona.status().turns,2);
 assert.equal(persona.status().last.source,'surfcore');
});

test('回复长度和口吻档位使用当前回合的远程快照',t=>{
 const dir=fixture(t);
 const style={privateMaxChars:240,groupMaxChars:160,emojiLevel:'低'};
 const service={snapshot(){return {ok:true,text:'远程人设',style,revision:'r1'};}};
 const persona=new PersonaService({localDir:dir,service});
 persona.initialize();
 persona.beginTurn('chat','wechat-group');
 style.groupMaxChars=280;
 assert.equal(persona.styleFor('chat').groupMaxChars,160);
 const returned=persona.styleFor('chat');
 returned.groupMaxChars=999;
 assert.equal(persona.styleFor('chat').groupMaxChars,160);
 persona.beginTurn('chat','wechat-group');
 assert.equal(persona.styleFor('chat').groupMaxChars,280);
});

test('同一微信事件重试时复用人设与长度，新消息采用新版本',t=>{
 const dir=fixture(t);
 let version=1;
 const persona=new PersonaService({localDir:dir,service:{
   snapshot(){return {ok:true,text:'版本'+version,style:{groupMaxChars:version*100},revision:'r'+version};},
 }});
 persona.initialize();
 persona.beginTurn('chat','wechat-group','event-1');
 version=2;
 persona.beginTurn('chat','wechat-group','event-1');
 assert.equal(persona.textFor('chat'),'版本1');
 assert.equal(persona.styleFor('chat').groupMaxChars,100);
 persona.beginTurn('chat','wechat-group','event-2');
 assert.equal(persona.textFor('chat'),'版本2');
 assert.equal(persona.styleFor('chat').groupMaxChars,200);
});

test('桌宠场景在进程重启后回退到最近成功发布的人设',t=>{
 const dir=fixture(t);
 const cacheDir=path.join(dir,'cache');
 const first=new PersonaService({localDir:dir,cacheDir,service:{snapshot:()=>({
  ok:true,characterId:'yuyu',text:'已发布的桌宠角色',style:{privateMaxChars:80},revision:'remote-1',
 })}});
 first.initialize();
 assert.equal(first.snapshot('desktop-private').degraded,false);
 const restarted=new PersonaService({localDir:dir,cacheDir,service:{snapshot:()=>{throw new Error('fixture offline');}}});
 restarted.initialize();
 const snap=restarted.snapshot('desktop-private');
 assert.equal(snap.revision,'remote-1');
 assert.equal(snap.text,'已发布的桌宠角色');
 assert.equal(snap.source,'last-success');
 assert.equal(snap.degraded,true);
});

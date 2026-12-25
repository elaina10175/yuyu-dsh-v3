import {readFileSync} from 'node:fs';
import {writeFileDurableAtomicSync} from '../host/atomic-file.js';
import path from 'node:path';
import {createHash} from 'node:crypto';

const hash=value=>createHash('sha256').update(value).digest('hex');
const read=(file,fallback='')=>{try{return readFileSync(file,'utf8');}catch{return fallback;}};
const scenes=new Set(['wechat-private','wechat-group','desktop-private','work-private']);

/**
 * 原生模式只读取发布版本。旧后端保留远端服务与本地只读回退。
 */
export class PersonaService {
 constructor({store=null,service=null,localDir,cacheDir,logger=()=>{}}={}){
  Object.assign(this,{store,serviceSource:service,localDir,cacheDir,logger});
  this.turns=new Map();
  this.published=new Map();
  this.local={core:'',tone:'',style:{},revision:null};
  this.last={scene:null,revision:null,source:'local',at:null,error:null};
  this.remoteReady=false;
 }
 // SurfCore 插件可能比羽羽晚加载；每次用时再解析，不把 null 固化在构造时。
 resolveService(){const value=this.serviceSource;try{return typeof value==='function'?value():value;}catch{return null;}}
 initialize(){
  if(this.store){
   const status=this.store.initialize({seedDir:this.localDir});
   this.last.source=status.source;
   return status;
  }
  const core=read(path.join(this.localDir,'character.md'));
  const tone=read(path.join(this.localDir,'voice.md'));
  let style={};try{style=JSON.parse(read(path.join(this.localDir,'style.json'),'{}'));}catch{}
  this.local={core,tone,style,revision:hash(JSON.stringify({core,tone,style}))};
  const service=this.resolveService();
  if(service?.ensure&&!this.remoteReady){
   try{
    // 首次迁移才从本地三件套建角色；之后 SurfCore 里的羽羽角色是唯一真源，
    // 重启不能用旧本地文件覆盖用户在控制台保存的新版本。
    const remote=service.status?.();
    if(remote?.initialized){this.remoteReady=true;this.last.source='surfcore';}
    else{service.ensure({name:'羽羽',core,tone,style});this.remoteReady=true;this.last.source='surfcore';}
   }catch(error){this.last.error=error?.code??'persona.ensure-failed';this.logger('[yuyu] 人设迁移到 SurfCore 失败，暂用本地文件：'+String(error?.message??error));}
  }else if(service?.snapshot){this.remoteReady=true;}
  return this.local;
 }
 localSnapshot(scene){
  const sceneText=read(path.join(this.localDir,'scenes',`${scene}.md`));
  const text=[this.local.core,this.local.tone,sceneText].map(value=>String(value??'').trim()).filter(Boolean).join('\n\n');
  return{characterId:'yuyu',scene,text,style:this.local.style,revision:this.local.revision,source:'local',degraded:true,appliedAt:new Date().toISOString()};
 }
 rememberSnapshot(scene,snapshot){
  const previous=this.published.get(scene);
  if(previous?.revision===snapshot.revision&&previous?.text===snapshot.text)return;
  this.published.set(scene,snapshot);
  if(!this.cacheDir)return;
  try{
   const file=path.join(this.cacheDir,scene+'.json');
   writeFileDurableAtomicSync(file,JSON.stringify(snapshot),{mode:0o600});
  }catch{this.last.error='persona.cache-write-failed';}
 }
 cachedSnapshot(scene){
  if(this.published.has(scene))return this.published.get(scene);
  if(!this.cacheDir)return null;
  try{
   const snap=JSON.parse(read(path.join(this.cacheDir,scene+'.json')));
   if(snap.characterId!=='yuyu'||snap.scene!==scene||typeof snap.text!=='string'||!snap.text||typeof snap.revision!=='string'||!snap.revision)return null;
   this.published.set(scene,snap);
   return snap;
  }catch{return null;}
 }
 applyMode(snapshot,mode='full'){
  if(mode==='compact'&&typeof snapshot?.tone==='string'&&snapshot.tone.trim()){
   const compactText=[snapshot.tone,snapshot.sceneText].map(v=>String(v??'').trim()).filter(Boolean).join('\n\n');
   if(compactText)return{...snapshot,text:compactText,mode:'compact'};
  }
  return{...snapshot,mode:'full'};
 }
 snapshot(scene='wechat-private',{mode='full'}={}){
  if(this.store){
   const snap=this.withGrowth(this.store.snapshot(scene,{mode}));
   this.last={scene,mode,revision:snap.revision,source:snap.source,at:Date.now(),error:null,layers:snap.layers,truncated:snap.truncated};
   return snap;
  }
  if(!scenes.has(scene))throw new Error('不支持的羽羽场景');
  let service=this.resolveService();
  if(service?.ensure&&!this.remoteReady){this.initialize();service=this.resolveService();}
  let problem='persona.service-unavailable';
  if(service?.snapshot){
   try{
    const snap=service.snapshot({scene});
    if(snap?.ok&&snap.text&&typeof snap.revision==='string'&&snap.revision&&(!snap.characterId||snap.characterId==='yuyu')){
     const view={...snap,characterId:'yuyu',scene,source:'surfcore',degraded:false};
     this.rememberSnapshot(scene,view);
     const shaped=this.applyMode(view,mode);
     this.last={scene,revision:shaped.revision,source:'surfcore',at:Date.now(),error:null,mode:shaped.mode,layers:snap.layers??null,truncated:Boolean(snap.truncated)};
     return this.withGrowth(shaped);
    }
    problem=snap?.code??'persona.snapshot-invalid';
   }catch(error){problem=error?.code??'persona.snapshot-failed';}
  }
  const cached=this.cachedSnapshot(scene);
  const rawFallback=cached?{...cached,source:'last-success',degraded:true}:this.localSnapshot(scene);
  const fallback=this.applyMode(rawFallback,mode);
  this.last={scene,revision:fallback.revision,source:fallback.source,at:Date.now(),error:problem,mode:fallback.mode,layers:rawFallback.layers??null,truncated:Boolean(rawFallback.truncated)};
  return this.withGrowth(fallback);
 }
 withGrowth(snapshot){
  let highlightSourceIds=[];
  const growth=this.highlightsContext?.({onSources:ids=>{highlightSourceIds=ids;}});
  if(!growth)return snapshot;
  const text=snapshot.text+'\n\n'+growth;
  const revision=hash(snapshot.revision+'\n'+growth);
  return{...snapshot,text,revision,...(this.store?{runtimeRevision:revision}:{}),highlightSourceIds,textWithoutHighlights:snapshot.text};
 }
 highlightsRevoked(snapshot){return snapshot?.highlightSourceIds?.some(id=>this.highlightSourceIsRevoked?.(id))===true;}
 // 回合开始时冻结；同一个 session 的工具调用、重试、超时恢复都读这份文本。
 beginTurn(sessionId,scene='wechat-private',turnKey=null,{mode='full'}={}){
  const current=this.turns.get(sessionId);
  if(turnKey&&current?.turnKey===turnKey&&current.scene===scene&&current.mode===mode&&!this.highlightsRevoked(current))return current;
  const snap=this.snapshot(scene,{mode});
  const frozen={...snap,style:structuredClone(snap.style??this.local.style),scene,mode:snap.mode??mode,turnKey,at:Date.now()};
  this.turns.set(sessionId,frozen);
  return frozen;
 }
 endTurn(sessionId){this.turns.delete(sessionId);}
 useTurnSnapshot(sessionId,snapshot){this.turns.set(sessionId,structuredClone(snapshot));}
 turnScene(sessionId){return this.turns.get(sessionId)?.scene??null;}
 textFor(sessionId){
  const turn=this.turns.get(sessionId);
  return (this.highlightsRevoked(turn)?turn.textWithoutHighlights:turn?.text)??(this.store?this.store.snapshot('wechat-private'):this.localSnapshot('wechat-private')).text;
 }
 styleFor(sessionId){return structuredClone(this.turns.get(sessionId)?.style??(this.store?this.store.snapshot().style:this.local.style));}
 revisionFor(scene,{mode='full'}={}){
  if(!scenes.has(scene))throw new Error('不支持的羽羽场景');
  if(this.store)return this.withGrowth(this.store.snapshot(scene,{mode})).revision;
  let remote;
  try { remote=this.resolveService()?.snapshot?.({scene}); } catch {}
  const valid=remote?.ok&&remote.text&&remote.revision&&(!remote.characterId||remote.characterId==='yuyu');
  const view=valid?remote:this.published.get(scene)??this.localSnapshot(scene);
  return this.withGrowth(this.applyMode(view,mode)).revision;
 }
 status(){
  if(this.store){
   const native=this.store.status();
   return{...native,native,remote:null,turns:this.turns.size,last:this.last,
    runtimeRevision:native.initialized?this.revisionFor(this.last.scene??'wechat-private',{mode:this.last.mode}):null};
  }
  let remote=null;
  try{remote=this.resolveService()?.status?.()??null;}catch{}
  return{localRevision:this.local.revision,turns:this.turns.size,last:this.last,remote};
 }
}

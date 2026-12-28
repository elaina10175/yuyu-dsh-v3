import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { writeFileDurableAtomicSync as write } from '../host/atomic-file.js';

export const PERSONA_SCENES = Object.freeze(['wechat-private','wechat-group','desktop-private','work-private']);
const keys = ['core','tone','style','scenes'];
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const validVersion = value => typeof value === 'string' && /^v[1-9]\d{0,9}$/.test(value);
const number = version => Number(version.slice(1));
const json = file => JSON.parse(readFileSync(file,'utf8'));
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const fields = (value, allowed) => {
  if (!object(value) || Object.keys(value).some(key => !allowed.includes(key))) throw new Error('人设字段无效');
};
function bounded(value, limit) {
  if (typeof value !== 'string' || [...value].length > limit) throw new Error('人设内容类型或长度无效');
  return value;
}
export function resolvePersonaIdentity(style) {
  return {
    botName: typeof style?.botName === 'string' && style.botName.trim() || '羽羽',
    ownerTitle: typeof style?.ownerTitle === 'string' ? style.ownerTitle.trim() : '主人',
  };
}
export function validateMaterials(value) {
  fields(value,keys);
  const {core,tone,style,scenes} = value;
  fields(scenes,PERSONA_SCENES);
  if (!object(style) || !bounded(core,20000).trim()) throw new Error('人设核心或风格无效');
  for (const key of ['botName', 'ownerTitle']) {
    const text = style[key];
    if (text === undefined) continue;
    if (key === 'botName' && (typeof text !== 'string' || !text.trim())) throw new Error('机器人名字（botName）不能为空（最多 20 字）');
    if (typeof text !== 'string' || /[\x00-\x1f]/u.test(text) || [...text.trim()].length > 20)
      throw new Error(key === 'botName' ? '机器人名字（botName）无效（最多 20 字，不含控制字符）' : '对主人称呼（ownerTitle）无效（最多 20 字，不含控制字符）');
  }
  bounded(JSON.stringify(style),8000);
  return {core,tone:bounded(tone,12000),style:structuredClone(style),
    scenes:Object.fromEntries(PERSONA_SCENES.map(key=>[key,bounded(Object.hasOwn(scenes,key)?scenes[key]:'',12000)]))};
}
function readMaterials(dir, seed = false) {
  const read = name => readFileSync(path.join(dir,name),'utf8');
  return validateMaterials({core:read('character.md'),tone:read('voice.md'),style:JSON.parse(read('style.json')),
    scenes:Object.fromEntries(PERSONA_SCENES.map(scene=>{
      const file='scenes/'+scene+'.md';
      return [scene,seed && !existsSync(path.join(dir,file)) ? '' : read(file)];
    }))});
}

export function assemblePersona(materials,scene,mode='full') {
  if (!PERSONA_SCENES.includes(scene) || !['full','compact'].includes(mode)) throw new Error('人设场景或模式无效');
  const {core,tone,style,scenes} = materials;
  const sceneText = scenes[scene];
  const parts = {core:core.trim(),tone:tone.trim(),scene:sceneText.trim()};
  const layers = (mode==='compact' && parts.tone ? ['tone','scene'] : ['core','tone','scene']).filter(k=>parts[k]);
  const maxChars=6000;
  // 为语气与场景保留位置，避免长核心把群聊或工作约束全部挤掉。
  const original = layers.map(k=>parts[k]).join('\n\n');
  const budget=mode==='compact'&&!parts.tone?Math.min(maxChars,1800):maxChars;
  let remaining=budget-2*(layers.length-1);
  const selected={};
  for(const key of [...layers].reverse()){
    const value=[...parts[key]].slice(0,Math.max(0,remaining));
    selected[key]=value.join('');
    remaining-=value.length;
  }
  const chars=[...layers.map(k=>selected[k]).filter(Boolean).join('\n\n')];
  const text = chars.slice(0,maxChars).join('');
  return {ok:true,characterId:'yuyu',scene,mode,text,style,core,tone,sceneText,layers,maxChars,
    chars:Math.min(chars.length,maxChars),truncated:[...original].length>budget,source:'yuyu-native',degraded:false};
}

export class PersonaStore {
  constructor(dir) {
    this.dir=dir;
    this.pointer=path.join(dir,'current.json');
    this.releases=path.join(dir,'releases');
    this.snapshots=path.join(dir,'snapshots');
    this.error=null;
  }
  #versions() {
    return existsSync(this.releases) ? readdirSync(this.releases).filter(validVersion).sort((a,b)=>number(b)-number(a)) : [];
  }
  hasValidRelease() {
    return this.#versions().some(version=>{
      try { this.#read(version); return true; } catch { return false; }
    });
  }
  #read(version) {
    if (!validVersion(version)) throw new Error('无效的人设版本');
    const dir=path.join(this.releases,version);
    const manifest=json(path.join(dir,'manifest.json'));
    const materials=readMaterials(dir);
    if (manifest.version!==version || manifest.editRevision!==hash([version,materials])) throw new Error('人设发布摘要校验失败');
    return {...manifest,materials};
  }
  #current() {
    const pointer=json(this.pointer);
    const release=this.#read(pointer.version);
    if (release.editRevision!==pointer.editRevision || release.updatedAt!==pointer.updatedAt) throw new Error('人设指针校验失败');
    return release;
  }
  #point({version,editRevision,updatedAt}) {
    write(this.pointer,JSON.stringify({version,editRevision,updatedAt}));
  }
  initialize({seedDir,materials}={}) {
    const versions=this.#versions();
    if (!versions.length && !existsSync(this.pointer)) {
      this.#publish(materials ? validateMaterials(materials) : readMaterials(seedDir,true),{});
    } else {
      try { this.#current(); }
      catch {
        let recovered;
        for (const version of versions) {
          try { recovered=this.#read(version); break; } catch {}
        }
        if (!recovered) throw new Error('人设发布损坏，无有效历史版本可恢复');
        this.#point(recovered);
        this.error='persona.recovered';
      }
    }
    return this.status();
  }
  status() {
    const base={source:'yuyu-native',initialized:false,currentVersion:null,editRevision:null,updatedAt:null};
    if (!existsSync(this.pointer)) return {ok:true,...base,error:this.error};
    try {
      const {version,editRevision,updatedAt,materials:m}=this.#current();
      return {ok:true,...base,initialized:true,currentVersion:version,editRevision,updatedAt,
        chars:{core:[...m.core].length,tone:[...m.tone].length,style:[...JSON.stringify(m.style)].length},
        scenes:PERSONA_SCENES.map(scene=>({scene,chars:[...m.scenes[scene]].length})),error:this.error};
    } catch { return {ok:false,...base,error:'persona.invalid-release'}; }
  }
  listVersions() {
    return this.#versions().flatMap(version=>{
      try {
        const manifest=json(path.join(this.releases,version,'manifest.json'));
        const file=path.join(this.snapshots,version+'.json');
        return [{...manifest,...(existsSync(file)?json(file):{})}];
      } catch { return []; }
    });
  }
  load() {
    const status=this.status();
    return {...status,materials:this.#current().materials,versions:this.listVersions(),scenesMeta:status.scenes};
  }
  #check(expected) {
    const current=this.#current();
    if (current.editRevision!==expected) throw Object.assign(new Error('人设已更新，请重新载入后再保存'),{
      code:'persona.revision-conflict',currentEditRevision:current.editRevision});
    return current;
  }
  #publish(materials,{note='',label='',restoredFrom=null}) {
    bounded(note,1000); bounded(label,100);
    const version='v'+(number(this.#versions()[0] ?? 'v0')+1);
    const updatedAt=Date.now(), editRevision=hash([version,materials]);
    const manifest={version,editRevision,updatedAt,note,label:label.trim(),restoredFrom};
    const pending=path.join(this.releases,'.pending-'+randomUUID());
    const put=(file,content)=>write(path.join(pending,file),content);
    try {
      put('character.md',materials.core);
      put('voice.md',materials.tone);
      put('style.json',JSON.stringify(materials.style));
      for(const scene of PERSONA_SCENES) put('scenes/'+scene+'.md',materials.scenes[scene]);
      put('manifest.json',JSON.stringify(manifest));
      if(hash([version,readMaterials(pending)])!==editRevision) throw new Error('人设发布回读失败');
      renameSync(pending,path.join(this.releases,version));
    } finally { rmSync(pending,{recursive:true,force:true}); }
    write(path.join(this.snapshots,version+'.json'),JSON.stringify(manifest));
    this.#point(this.#read(version));
    this.error=null;
    // 指针已提交。清理失败留给下一次发布，不能误报本次提交失败。
    try {
      for(const item of this.listVersions().filter(v=>!v.label).slice(30)) {
        if(item.version===version || !validVersion(item.version)) continue;
        rmSync(path.join(this.releases,item.version),{recursive:true,force:true});
        rmSync(path.join(this.snapshots,item.version+'.json'),{force:true});
      }
    } catch { this.error='persona.prune-failed'; }
    return {ok:true,version,editRevision,savedAt:updatedAt};
  }
  save(value) {
    fields(value,[...keys,'expectedEditRevision','note','label']);
    const {expectedEditRevision,note,label,...materials}=value;
    this.#check(expectedEditRevision);
    return this.#publish(validateMaterials(materials),{note,label});
  }
  snapshot(scene='wechat-private',{mode='full',draft}={}) {
    const {version,editRevision,materials}=this.#current();
    if (draft!=null) {
      fields(draft,keys);
      if(Object.hasOwn(draft,'scenes')) fields(draft.scenes,PERSONA_SCENES);
    }
    const value=draft==null ? materials : validateMaterials({...materials,...draft,
      scenes:{...materials.scenes,...draft.scenes}});
    const revision=hash([editRevision,scene,mode,draft==null?null:value]);
    return {...assemblePersona(value,scene,mode),version,editRevision,revision,runtimeRevision:revision};
  }
  createSnapshot({label,note='',expectedEditRevision}) {
    const {materials,...manifest}=expectedEditRevision===undefined?this.#current():this.#check(expectedEditRevision);
    if (!bounded(label,100).trim()) throw new Error('快照需要名称');
    bounded(note,1000);
    const {version}=manifest;
    const file=path.join(this.snapshots,version+'.json');
    const previous=existsSync(file)?json(file):{};
    write(file,JSON.stringify({...previous,...manifest,label:label.trim(),
      note:note.trim()?note:previous.note?.trim()?previous.note:manifest.note}));
    return {ok:true,version,label:label.trim()};
  }
  restore({version,expectedEditRevision}) {
    this.#check(expectedEditRevision);
    return this.#publish(this.#read(version).materials,{restoredFrom:version});
  }
  diff(fromVersion,toVersion) {
    const a=this.#read(fromVersion).materials,b=this.#read(toVersion).materials;
    const changes=[];
    const compare=(field,from,to)=>{if(JSON.stringify(from)!==JSON.stringify(to)) changes.push({field,from,to});};
    for(const key of ['core','tone','style']) compare(key,a[key],b[key]);
    for(const key of PERSONA_SCENES) compare('scenes.'+key,a.scenes[key],b.scenes[key]);
    return {ok:true,fromVersion,toVersion,changes};
  }
}

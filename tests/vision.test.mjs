import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {loadWakeJudge} from '../src/host/bridge-runtime.js';
import {createVision,readLegacyVisionKey,sniffMime,validateVisionConfig} from '../src/host/vision.js';

const PNG=Buffer.concat([Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]),Buffer.alloc(64,1)]);
const JPEG=Buffer.concat([Buffer.from([0xff,0xd8,0xff]),Buffer.alloc(64,1)]);

function tempImage(bytes,name='a.png'){
  const root=mkdtempSync(path.join(tmpdir(),'yuyu-vision-'));
  const file=path.join(root,name);writeFileSync(file,bytes);return{root,file};
}
const reply=text=>({status:200,ok:true,json:async()=>({choices:[{message:{content:text}}]})});
const settings={enabled:true,apiKey:'k'.repeat(8),baseUrl:'http://127.0.0.1:1/v1',model:'qwen-vl-max-latest',compactChars:120};

test('旧密钥文件校验默认来源，唤醒模型只复用同源识图密钥',async t=>{
  const {root,file}=tempImage(JSON.stringify({origin:'https://vision.example',apiKey:'fixture'}),'secret.json');
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  assert.equal(await readLegacyVisionKey({apiKeyFile:file}),'');
  const vision={apiKeyFile:file,baseUrl:'https://vision.example/v1'};
  const enabled=async(baseUrl,config=vision)=>(await loadWakeJudge({groupChat:{wakeJudge:{mode:'rules+model',baseUrl}}},config)).settings.enabled;
  assert.equal(await enabled('https://vision.example/v2'),true);
  assert.equal(await enabled('https://vision.example:444/v1'),false);
  assert.equal(await enabled(undefined),false);
  assert.equal(await enabled('https://other.example',{apiKey:'fixture'}),false);
});

test('文件头优先于扩展名：wxgf/HEVC 不会被当成图片',()=>{
  const wxgf=Buffer.concat([Buffer.from('ftyp','latin1'),Buffer.alloc(16,0)]);
  assert.equal(sniffMime(wxgf,'x.jpg'),'video/hevc');
  assert.equal(sniffMime(PNG,'x.bin'),'image/png');
  assert.equal(sniffMime(JPEG,'x.png'),'image/jpeg');
});

test('识图成功返回截断后的中文描述，并按图片内容命中缓存',async()=>{
  let calls=0;
  const vision=createVision(settings,{fetchImpl:async()=>{calls++;return reply('微信聊天截图。左：对方问在吗。右：我说在。'.repeat(3));}});
  const {root,file}=tempImage(PNG);
  try{
    const first=await vision.describeFile(file);
    assert.equal(first.cached,false);assert.equal(calls,1);
    assert.ok(first.text.length<=120);
    const second=await vision.describeFile(file);
    assert.equal(second.cached,true);assert.equal(calls,1);
    assert.equal(vision.stats.cached,1);
  }finally{rmSync(root,{recursive:true,force:true});}
});

test('没有 key、超大图、HEVC 都只返回错误码，不抛异常',async()=>{
  const noKey=createVision({...settings,apiKey:''});
  const {root,file}=tempImage(PNG);
  try{
    assert.equal((await noKey.describeFile(file)).error,'no-key');
    const hevc=tempImage(Buffer.concat([Buffer.from('ftyp','latin1'),Buffer.alloc(32,0)]),'a.jpg');
    try{assert.equal((await createVision(settings,{fetchImpl:async()=>reply('x')}).describeFile(hevc.file)).error,'wxgf');}finally{rmSync(hevc.root,{recursive:true,force:true});}
    const big=tempImage(Buffer.alloc(8*1024*1024+1,2),'a.jpg');
    try{assert.equal((await createVision(settings,{fetchImpl:async()=>reply('x')}).describeFile(big.file)).error,'too-large');}finally{rmSync(big.root,{recursive:true,force:true});}
  }finally{rmSync(root,{recursive:true,force:true});}
});

test('401 报 unauthorized，网络错误报 network 且只重试一次',async()=>{
  const unauthorized=createVision(settings,{fetchImpl:async()=>({status:401,ok:false,json:async()=>({})})});
  const {root,file}=tempImage(PNG);
  try{
    assert.equal((await unauthorized.describeFile(file)).error,'unauthorized');
    let attempts=0;
    const broken=createVision(settings,{fetchImpl:async()=>{attempts++;throw Object.assign(new Error('boom'),{code:'ECONNREFUSED'});}});
    assert.equal((await broken.describeFile(file)).error,'network');
    assert.equal(attempts,1);
  }finally{rmSync(root,{recursive:true,force:true});}
});

test('augment 只处理带本地路径的图片事件；取图失败的事件直接跳过',async()=>{
  const vision=createVision(settings,{fetchImpl:async()=>reply('一张猫的照片')});
  const {root,file}=tempImage(JPEG,'b.jpg');
  try{
    const ok=await vision.augment({kind:'image',media:{path:file,kind:'image'}});
    assert.equal(ok.text,'一张猫的照片');assert.equal(ok.kind,'image');
    assert.equal(await vision.augment({kind:'image',media:{error:'not-local'}}),null);
    assert.equal(await vision.augment({kind:'text',text:'hi'}),null);
  }finally{rmSync(root,{recursive:true,force:true});}
});

test('长截图分多段：每段各调一次、用转写提示词、拼成一条',async()=>{
  const bodies=[];
  const vision=createVision({...settings,screenshotChars:600},{fetchImpl:async(_url,init)=>{
    bodies.push(JSON.parse(init.body));return reply('对方：这一段的内容');}});
  const first=tempImage(JPEG,'p0.jpg');const second=tempImage(JPEG,'p1.jpg');
  try{
    const result=await vision.augment({kind:'image',media:{path:first.file,parts:[first.file,second.file],kind:'image',long:true,width:600,height:2400}});
    assert.equal(bodies.length,2);
    assert.match(bodies[0].messages[0].content[1].text,/第 1\/2 段/);
    assert.match(bodies[0].messages[0].content[1].text,/逐条转写/);
    assert.match(bodies[1].messages[0].content[1].text,/第 2\/2 段/);
    assert.equal(result.text,'对方：这一段的内容\n对方：这一段的内容');
    assert.equal(result.kind,'image');
  }finally{rmSync(first.root,{recursive:true,force:true});rmSync(second.root,{recursive:true,force:true});}
});

test('表情包走短描述、竖向截图走转写',async()=>{
  const bodies=[];
  const vision=createVision(settings,{fetchImpl:async(_url,init)=>{bodies.push(JSON.parse(init.body));return reply('表情包：一只猫在笑');}});
  const {root,file}=tempImage(JPEG,'s.jpg');
  try{
    await vision.augment({kind:'sticker',media:{path:file,kind:'sticker',width:200,height:200}});
    assert.doesNotMatch(bodies[0].messages[0].content[1].text,/逐条转写/);
    await vision.augment({kind:'image',media:{path:file,kind:'image',width:800,height:2000}});
    assert.match(bodies[1].messages[0].content[1].text,/逐条转写/);
    assert.equal(bodies[1].max_tokens,700);
  }finally{rmSync(root,{recursive:true,force:true});}
});

test('配置校验：只接受已知键的类型，不吞错值',()=>{
  assert.equal(validateVisionConfig(undefined),null);
  assert.throws(()=>validateVisionConfig({enabled:'yes'}),/vision\.enabled/);
  assert.throws(()=>validateVisionConfig({maxPerTurn:-1}),/vision\.maxPerTurn/);
  assert.deepEqual(validateVisionConfig({enabled:true,model:'qwen-vl-max-latest'}),{enabled:true,model:'qwen-vl-max-latest'});
});

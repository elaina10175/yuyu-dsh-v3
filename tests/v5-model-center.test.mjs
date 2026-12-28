import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,statSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'node:http';
import {EventEmitter} from 'node:events';
import {DatabaseSync} from 'node:sqlite';
import {crc32,inflateSync} from 'node:zlib';
import {syncBuiltinESMExports} from 'node:module';
import children from 'node:child_process';
import fsPromises from 'node:fs/promises';
import {apply} from '../src/host/index.js';
import {loadVision} from '../src/host/bridge-runtime.js';
import {listDshModels} from '../src/host/dsh-models.js';
import {managementHandler} from '../src/host/management.js';
import {ExtensionHost} from '../src/extensions/host.js';

const key='fixture-secret-5387';
const custom={mode:'custom',provider:'small',model:'light'};
const defaults={provider:'global',model:'main'};
const read=file=>JSON.parse(readFileSync(file,'utf8'));
const bridge={version:1,mode:'test-private',paused:true,accountId:'bot',generation:'epoch',pythonPath:'mock',
  dbRoot:'mock',accountDirectory:'mock',keysFile:'mock',peers:[],memoryBackend:'native',memoryEnabled:true};

async function fixture(t,{config,llm}={}){
  const home=mkdtempSync(join(tmpdir(),'yuyu-v5-'));
  const file=(...parts)=>join(home,'yuyu-v3',...parts);
  const cleanups=[],listeners=[],warnings=[];
  t.after(async()=>{
    for(const close of cleanups.reverse())await close();
    rmSync(home,{recursive:true,force:true});
  });
  mkdirSync(file());
  if(config)writeFileSync(file('bridge.local.json'),JSON.stringify(config));
  const services={llm,agentDefaultModel:llm?{currentSelection:()=>defaults}:null};
  const ctx={
    dshHomePath:(...parts)=>join(home,...parts),agents:new Map(),sessions:{},
    workspaceRegistry:{create:async path=>({id:'native',path})},
    effect:fn=>cleanups.push(fn()),provide:(name,value)=>{services[name]=value;},get:name=>services[name],
    on:(name,cb)=>{if(name==='session/event')listeners.push(cb);},
    logger:{warn:message=>warnings.push(message),error:message=>warnings.push(message)},
  };
  await apply(ctx);
  const service=services.yuyu;
  return {file,ctx,service,warnings,emit:(session,event)=>listeners.forEach(fn=>fn(session,event)),
    admin:(op,values,signal)=>service.modelCenterAdmin(op,values,signal)};
}

async function localServer(t,handler){
  const server=createServer(handler);
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>{server.closeAllConnections();server.close(resolve);}));
  return 'http://127.0.0.1:'+server.address().port;
}

test('无微信、无模型、无向量的原生聊天支持词法召回，按真实用户轮次隔离',async t=>{
  const {file,service,admin,emit,warnings}=await fixture(t);
  const snap=await admin('snapshot');
  assert.equal(snap.hasWechatConfig,false);
  assert.equal(snap.dshModels.available,false);
  assert.equal(service.memoryEnabled,true);
  assert.equal(service.growthEnabled,true);
  assert.equal(service.growthToolsEnabled,false);
  assert.equal(service.managementSnapshot().core.state,'ready');
  assert.equal(snap.slots.embedding.configured,false);
  assert.equal(snap.slots.embedding.optional,true);
  assert.equal(snap.slots.embedding.fallbackMode,'lexical');
  assert.equal(snap.slots.vision.enabled,false);
  assert.equal(snap.slots.biliDraft.active,false);
  assert.equal(existsSync(file('embedding','config.json')),false);
  let seq=0;
  const say=(id,text,agentPreset='yuyu-v3',kind='user')=>emit({id,header:{agentPreset}},
    {type:'user/message',seq:++seq,time:Date.now(),data:{source:{kind},content:[{type:'text',text}]}});
  say('a','记住：喜欢茉莉花');
  emit({id:'a'},{type:'turn/end',data:{}});
  assert.throws(()=>service.memoryForSession('a'));
  say('a','喜欢什么花？');
  assert.match(service.memoryContext('a'),/喜欢茉莉花/u);
  assert.equal(service.memoryForSession('a').search('茉莉')[0].platform,'dsh');
  assert.throws(()=>service.memoryForSession('a').candidate('杜撰','未说过的引文'),/引文/);
  say('b','我喜欢什么？');
  assert.deepEqual(service.memoryForSession('b').search('茉莉'),[]);
  say('c','记住：不应保存','yuyu-work');
  say('d','记住：不应保存','yuyu-v3','tool');
  for(const id of ['c','d'])assert.throws(()=>service.memoryForSession(id));
  say('a','更正：喜欢茉莉花 => 喜欢月季');
  assert.equal(service.memoryForSession('a').search('月季').length,1);
  say('a','忘记：喜欢月季');
  assert.equal(service.memoryForSession('a').search('喜欢').length,0);
  assert.deepEqual(warnings,[]);
});

test('桥接暂停时按绑定区分微信与日常记忆，投影服务不可用时回退到事件和会话头',async t=>{
  const {ctx,file,service,emit}=await fixture(t,{config:bridge});
  const db=new DatabaseSync(file('runtime','host.sqlite'));
  try{db.exec("INSERT INTO conversation_bindings VALUES ('k','bot','epoch','private','friend','ws','wx')");}
  finally{db.close();}
  const say=(session,seq)=>emit(session,{type:'user/message',seq,time:Date.now(),
    data:{source:{kind:'user'},content:[{type:'text',text:'记住：喜欢桂花'}]}});
  const header={agentPreset:'yuyu-v3'};
  Object.defineProperty(ctx,'sessionProjections',{get(){throw Error('未注入');}});
  say({id:'daily',header},1);
  assert.equal(service.isWechatSession('daily'),false);
  assert.match(service.describeSession('daily'),/DSH 日常聊天.*原生长期记忆已启用.*不直接外发微信/);
  assert.match(service.memoryContext('daily'),/喜欢桂花/);
  const get=ctx.get;
  ctx.get=name=>name==='sessionProjections'?{stateOf(){throw Error('投影未就绪');}}:get(name);
  say({id:'selected',ownEvents:()=>[{type:'agent-preset/selected',data:header}]},2);
  assert.equal(service.memoryForSession('selected').search('桂花')[0].platform,'dsh');
  say({id:'wx',header},3);
  assert.equal(service.isWechatSession('wx'),true);
  assert.equal(service.describeSession('wx'),null);
  assert.equal(service.memoryContext('wx'),'');
  assert.throws(()=>service.memoryForSession('wx'),/可信记忆轮次/);
});

test('已有桥接配置继续要求显式启用记忆，模型中心可读取缺省槽位',async t=>{
  const {service,admin}=await fixture(t,{config:{...bridge,memoryEnabled:false,localLlm:{obsolete:true}}});
  const snapshot=service.managementSnapshot();
  assert.ok(!('localLlm' in snapshot) && !('localLlm' in snapshot.capabilities));
  assert.equal(service.memoryEnabled,false);
  assert.equal(service.growthEnabled,false);
  assert.equal(snapshot.memory,null);
  const {hasWechatConfig,slots}=await admin('snapshot');
  assert.equal(hasWechatConfig,true);
  assert.equal(slots.background.personDossier.mode,'auto');
  assert.equal(slots.embedding.configured,false);
});

test('模型中心槽位聚合、独立识图密钥原子保存、保留、清除及版本冲突',async t=>{
  const llm={listProviders:()=>[{id:'global',apiKey:key}],listModels:async()=>[{id:'main'}]};
  const {admin,file,ctx}=await fixture(t,{llm});
  const opened=t.mock.method(fsPromises,'open');
  syncBuiltinESMExports();
  t.after(()=>{opened.mock.restore();syncBuiltinESMExports();});
  const {configVersion,slots,dshModels}=await admin('snapshot');
  assert.deepEqual(slots.chat.agentDefaultModel,defaults);
  assert.deepEqual(slots.chat.overrides,{private:[],group:[]});
  assert.equal(dshModels.providers[0].models[0].id,'main');
  assert.deepEqual(Object.keys(slots.background),['wakeJudge','groupObserver','personDossier','diary']);
  for(const [task,item] of Object.entries(slots.background))
    assert.equal(item.requiresWechat,['wakeJudge','groupObserver'].includes(task));
  const vision={enabled:true,authMode:'local-key',provider:'',model:'test-vl',baseUrl:'https://example.invalid/v1',
    compactChars:90,screenshotChars:800,maxPerTurn:4,cacheMinutes:2,timeoutMs:8000};
  const result=await admin('saveVision',{...vision,apiKey:key,expectedConfigVersion:configVersion});
  assert.ok(result.configVersion>configVersion);
  const secret=file('vision.secret.json');
  assert.deepEqual(read(secret),{apiKey:key,origin:'https://example.invalid'});
  const pending=opened.mock.calls.find(c=>String(c.arguments[0]).startsWith(secret+'.'));
  assert.deepEqual(pending.arguments.slice(1),['wx',0o600]);
  assert.equal(existsSync(pending.arguments[0]),false);
  assert.equal((await loadVision(undefined,{ctx})).settings.model,vision.model);
  if(process.platform!=='win32')assert.equal(statSync(secret).mode&0o777,0o600);
  assert.deepEqual(read(file('vision.config.json')),vision);
  assert.equal(existsSync(file('bridge.local.json')),false);
  await assert.rejects(admin('saveVision',{clearApiKey:true,expectedConfigVersion:configVersion}),{code:'config.version-conflict'});
  await admin('saveVision',{apiKey:''});
  const saved=await admin('snapshot');
  assert.equal(saved.slots.vision.keyConfigured,true);
  assert.match(saved.slots.vision.keyHint,/5387$/);
  assert.equal(saved.slots.vision.stats.calls,0);
  assert.ok(!JSON.stringify([saved,result]).includes(key));
  await admin('saveVision',{clearApiKey:true});
  assert.equal(existsSync(secret),false);
  assert.equal((await admin('snapshot')).slots.vision.keyConfigured,false);
});

test('识图密钥仅同源复用，跨源测试不读取旧格式密钥，保存时清除或替换',async t=>{
  const {admin,file,ctx}=await fixture(t);
  const secret=file('vision.secret.json');
  await admin('saveVision',{apiKey:key});
  assert.equal(read(secret).origin,'https://dashscope.aliyuncs.com');
  const same=await loadVision({baseUrl:'https://dashscope.aliyuncs.com:443/v2'},{ctx});
  assert.equal(same.settings.keyConfigured,true);
  const baseUrl='https://other.invalid/v1';
  assert.equal((await loadVision({baseUrl},{ctx})).settings.keyConfigured,false);
  writeFileSync(secret,JSON.stringify({apiKey:key}));
  const request=t.mock.method((await import('node:https')).default,'request',()=>{throw Error('禁止请求');});
  assert.equal((await admin('testVision',{baseUrl})).error,'no-key');
  assert.equal(request.mock.callCount(),0);
  assert.equal(read(secret).apiKey,key);
  await admin('saveVision',{baseUrl});
  assert.equal(existsSync(secret),false);
  await admin('saveVision',{apiKey:key});
  assert.equal(read(secret).origin,'https://other.invalid');
  await admin('saveVision',{baseUrl:'https://new.invalid',apiKey:'replacement'});
  assert.deepEqual(read(secret),{apiKey:'replacement',origin:'https://new.invalid'});
});

function assertProbePng(png){
  assert.equal(png.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
  let offset=8;
  function chunk(type){
    const end=offset+8+png.readUInt32BE(offset);
    assert.equal(png.toString('ascii',offset+4,offset+8),type);
    assert.equal(crc32(png.subarray(offset+4,end)),png.readUInt32BE(end));
    const data=png.subarray(offset+8,end);
    offset=end+4;
    return data;
  }
  assert.deepEqual([...chunk('IHDR')],[0,0,0,16,0,0,0,16,8,2,0,0,0]);
  const rows=inflateSync(chunk('IDAT'));
  const stride=1+16*3;
  assert.equal(rows.length,16*stride);
  for(let i=0;i<rows.length;i+=stride)assert.ok(rows[i]<=4);
  assert.equal(chunk('IEND').length,0);
  assert.equal(offset,png.length);
}

test('testVision 用 16×16 RGB PNG 请求 OpenAI 兼容端点，试填密钥不落盘、响应不泄密',async t=>{
  const {file,admin}=await fixture(t);
  const requests=[];
  const baseUrl=await localServer(t,async(req,res)=>{
    let payload='';for await(const chunk of req)payload+=chunk;
    requests.push({url:req.url,auth:req.headers.authorization,body:JSON.parse(payload)});
    res.end(JSON.stringify({choices:[{message:{content:'黑色 '+key}}]}));
  });
  const result=await admin('testVision',{authMode:'local-key',apiKey:key,baseUrl,model:'tiny'});
  assert.equal(result.ok,true);
  assert.ok(result.ms>=0);
  assert.equal(result.error,null);
  assert.ok(result.text);
  assert.ok(!JSON.stringify(result).includes(key));
  assert.equal(requests.length,1);
  assert.equal(requests[0].url,'/chat/completions');
  assert.equal(requests[0].auth,'Bearer '+key);
  const png=Buffer.from(requests[0].body.messages[0].content[0].image_url.url.split(',')[1],'base64');
  assertProbePng(png);
  assert.equal(existsSync(file('vision.config.json')),false);
  assert.equal(existsSync(file('vision.secret.json')),false);
});

test('全新配置默认使用 DSH，探测和正常识图都只发送宿主附件引用',async t=>{
  const calls=[];
  const {admin,ctx}=await fixture(t,{llm:{async *stream(request){
    calls.push(request);
    yield {type:'text-delta',text:'蓝色'};
    yield {type:'finish',reason:{kind:'stop'}};
  }}});
  const attachment={attachmentId:'example'};
  const saveImage=t.mock.fn(async()=>attachment);
  ctx.provide('attachments',{saveImage});
  const {vision}=(await admin('snapshot')).slots;
  assert.equal(vision.authMode,'dsh-provider');
  assert.equal(vision.model,'auto');
  assert.equal(vision.enabled,false);
  assert.equal((await admin('testVision')).text,'蓝色');
  assert.equal(saveImage.mock.callCount(),1);
  const {data,mediaType}=saveImage.mock.calls[0].arguments[0];
  assert.equal(data.constructor,Uint8Array);
  assert.equal(mediaType,'image/png');
  const png=Buffer.from(data);
  assertProbePng(png);
  const runtime=await loadVision({enabled:true,authMode:'dsh-provider'},{ctx});
  assert.equal((await runtime.describeBuffer(png)).text,'蓝色');
  assert.equal(saveImage.mock.callCount(),2);
  assert.equal(calls.length,2);
  for(const request of calls)assert.deepEqual(request.messages[0].content[0],{type:'image',attachment});
  saveImage.mock.mockImplementation(()=>{throw Error(key);});
  const failed=await admin('testVision',{authMode:'dsh-provider'});
  assert.equal(failed.ok,false);
  assert.ok(!JSON.stringify(failed).includes(key));
  assert.equal(calls.length,2);
});

test('识图默认模式保留旧密钥文件、独立地址、本机密钥和显式选择',async t=>{
  const {ctx,file}=await fixture(t,{llm:{async *stream(){}}});
  const apiKeyFile=file('legacy.json');
  writeFileSync(apiKeyFile,JSON.stringify({apiKey:key}));
  const mode=async config=>(await loadVision(config,{ctx})).settings.authMode;
  const baseUrl='https://example.invalid/v1';
  assert.equal(await mode({apiKeyFile,baseUrl}),'file');
  assert.equal(await mode({apiKeyFile,apiKey:key}),'local-key');
  assert.equal(await mode({baseUrl}),'local-key');
  assert.equal(await mode({authMode:'local-key'}),'local-key');
  assert.equal((await loadVision({})).settings.authMode,'local-key');
  writeFileSync(file('vision.secret.json'),JSON.stringify({apiKey:key}));
  assert.equal(await mode({}),'local-key');
  assert.equal(await mode({authMode:'dsh-provider'}),'dsh-provider');
});

test('listDshModels 优先使用目录声明，补查图片能力并保留推理档位，未知时省略标记',async()=>{
  const llm={
    listProviders:()=>[{id:'p'}],
    listModels:()=>[{id:'vl',inputModalities:['text','image']},{id:'text',inputModalities:['text']},
      {id:'resolved',reasoning:{efforts:['low']}},{id:'unknown'}],
    resolveModelInfo:(_p,m)=>m==='unknown'?{}:{inputModalities:m==='text'?['image']:m==='vl'?['text']:['image'],reasoning:{efforts:['high']}},
  };
  const {providers}=await listDshModels({get:name=>name==='llm'?llm:null});
  const [vl,text,resolved,unknown]=providers[0].models;
  assert.equal(vl.supportsImage,true);
  assert.equal(text.supportsImage,false);
  assert.equal(resolved.supportsImage,true);
  assert.deepEqual(resolved.reasoningEfforts,['low']);
  assert.ok(!('supportsImage' in unknown));
});

test('DSH 无附件服务时回退内联图片，保留错误码并隐藏异常正文',async t=>{
  const calls=[];
  const llm={resolveModelInfo:async(p,m)=>m==='no-images'?{inputModalities:['text']}:null,async *stream(request){
    calls.push(request);
    if(request.model==='text-only')throw Error('unsupported image '+key);
    if(request.model==='stream-error'){
      yield {type:'error',error:{code:'INVALID_IMAGE',message:key}};
      return;
    }
    if(request.model==='unsupported'){
      yield {type:'finish',reason:{kind:'error',failure:{code:'UNSUPPORTED_CONTENT',message:key}}};
      return;
    }
    yield {type:'text-delta',text:'白色'};
    yield {type:'finish',reason:{kind:'stop'}};
  }};
  const {admin,file}=await fixture(t,{llm});
  const settings={authMode:'dsh-provider',provider:'p',model:'vl',enabled:true};
  await admin('saveVision',settings);
  const before=read(file('vision.config.json'));
  const result=await admin('testVision');
  assert.equal(result.text,'白色');
  assert.equal(calls[0].provider,'p');
  assert.equal(calls[0].model,'vl');
  assert.equal(calls[0].messages[0].role,'user');
  const image=calls[0].messages[0].content.find(part=>part.type==='image');
  assert.equal(image.mediaType,'image/png');
  assertProbePng(Buffer.from(image.data,'base64'));
  assert.match((await admin('testVision',{model:'no-images'})).error,/不支持图片/);
  assert.equal(calls.length,1);
  const failed=await admin('testVision',{model:'text-only'});
  assert.equal(failed.ok,false);
  assert.match(failed.error,/图片/);
  assert.ok(!JSON.stringify(failed).includes(key));
  const unsupported=await admin('testVision',{model:'unsupported'});
  assert.match(unsupported.error,/UNSUPPORTED_CONTENT/);
  assert.ok(!JSON.stringify(unsupported).includes(key));
  const streamError=await admin('testVision',{model:'stream-error'});
  assert.match(streamError.error,/INVALID_IMAGE/);
  assert.ok(!JSON.stringify(streamError).includes(key));
  assert.deepEqual(before,read(file('vision.config.json')));
  assert.equal(existsSync(file('vision.secret.json')),false);
});

test('微信配置优先、旧内联密钥迁移与旧 apiKeyFile 兼容，不回写明文',async t=>{
  const {admin,file}=await fixture(t,{config:{...bridge,vision:{enabled:true,apiKey:key,model:'old'}}});
  const standalone=file('vision.config.json');
  writeFileSync(standalone,JSON.stringify({model:'ignored'}));
  const initial=await admin('snapshot');
  assert.equal(initial.slots.vision.model,'old');
  assert.ok(!JSON.stringify(initial).includes(key));
  await admin('saveBackground',{task:'wakeJudge',judgeMode:'rules+model',...custom});
  const config=file('bridge.local.json');
  assert.equal(read(config).vision.apiKey,undefined);
  assert.deepEqual(read(file('vision.secret.json')),{apiKey:key,origin:'https://dashscope.aliyuncs.com'});
  await admin('saveVision',{model:'new',apiKey:'second-fixture-key'});
  assert.equal(read(config).vision.model,'new');
  assert.equal(read(config).mediaEnabled,true);
  assert.ok(!JSON.stringify(read(config)).includes('second-fixture-key'));
  assert.equal(read(standalone).model,'ignored');
  const legacy=file('legacy.json');
  writeFileSync(legacy,JSON.stringify({keys:{qwen:key}}));
  const old=await loadVision({apiKeyFile:legacy});
  assert.equal(old.settings.authMode,'file');
  assert.match(old.settings.keyHint,/5387$/);
  const local=await loadVision({apiKeyFile:legacy},{secretFile:file('vision.secret.json')});
  assert.equal(local.settings.authMode,'local-key');
  const explicit=await loadVision({apiKeyFile:legacy,authMode:'file'},{secretFile:file('vision.secret.json')});
  assert.equal(explicit.settings.hasLegacyKeyFile,true);
  assert.match(explicit.settings.keyHint,/5387$/);
});

test('无微信批量应用跳过两个微信任务，人物档案和日记使用原有设置',async t=>{
  const {admin,service,file}=await fixture(t);
  const result=await admin('applyBackgroundAll',custom);
  assert.deepEqual(result.applied,['personDossier','diary']);
  assert.deepEqual(result.skipped.map(item=>item.task),['wakeJudge','groupObserver']);
  assert.ok(result.skipped.every(item=>item.reason.includes('微信')));
  assert.deepEqual(service.diaryAdmin('view').modelConfig,custom);
  assert.equal((await admin('snapshot')).slots.background.personDossier.model,'light');
  await admin('saveBackground',{task:'diary',mode:'auto'});
  assert.deepEqual(service.diaryAdmin('view').modelConfig,{mode:'auto'});
  await admin('applyBackgroundAll',{mode:'auto'});
  assert.equal((await admin('snapshot')).slots.background.personDossier.mode,'auto');
  assert.equal(existsSync(file('bridge.local.json')),false);
});

test('有微信批量应用保留唤醒方式、摘要参数与暂停状态，支持恢复自动选模',async t=>{
  const {admin,file}=await fixture(t,{config:{...bridge,groupObserver:{summaryMinMessages:22}}});
  await admin('saveBackground',{...custom,task:'wakeJudge',judgeMode:'rules+model'});
  const applied=await admin('applyBackgroundAll',{...custom,model:'fast'});
  assert.equal(applied.applied.length,4);
  assert.deepEqual(applied.skipped,[]);
  const {background}= (await admin('snapshot')).slots;
  for(const task of Object.values(background))assert.equal(task.model,'fast');
  assert.equal(background.wakeJudge.judgeMode,'rules+model');
  await admin('applyBackgroundAll',{mode:'auto'});
  const cfg=read(file('bridge.local.json'));
  assert.equal(cfg.groupChat.wakeJudge.mode,'rules+model');
  assert.equal(cfg.groupChat.wakeJudge.model,'auto');
  assert.equal(cfg.groupObserver.model,'auto');
  assert.equal(cfg.groupObserver.summaryMinMessages,22);
  assert.equal(cfg.paused,true);
});

test('B 站拟稿实时消费扩展 draftModel，清除后使用 DSH 默认路由',async t=>{
  let boundary;
  const original=ExtensionHost.prototype.getService;
  t.mock.method(ExtensionHost.prototype,'getService',function(name){
    const service=original.call(this,name);
    if(name==='bilibili.runtime'&&service)boundary=service.boundary;
    return service;
  });
  const calls=[];
  const {service,admin,file}=await fixture(t,{llm:{async *stream(req){
    calls.push({provider:req.provider,model:req.model});
    yield {type:'text-delta',text:'这个转场真好看'};
    yield {type:'finish',reason:{kind:'stop'}};
  }}});
  await service.extensionsAdmin('enable',{id:'bilibili'});
  service.managementSnapshot();
  await admin('saveBiliDraft',custom);
  assert.deepEqual((await admin('snapshot')).slots.biliDraft,{active:true,...custom});
  assert.equal((await boundary.draftPublicReply({untrustedMaterial:'这期剪辑不错'})).ok,true);
  assert.deepEqual(calls.at(-1),{provider:'small',model:'light'});
  await admin('saveBiliDraft',{mode:'auto'});
  assert.equal(read(file('ext-data','bilibili','bili.config.json')).draftModel,undefined);
  await boundary.draftPublicReply({untrustedMaterial:'好看'});
  assert.deepEqual(calls.at(-1),defaults);
});

test('微信运行中保存识图设置只重启一次，微信子进程不接触识图密钥',async t=>{
  const workers=[];
  const spawn=t.mock.method(children,'spawn',()=>{
    const worker=new EventEmitter();
    worker.stdout=new EventEmitter();
    worker.stderr=new EventEmitter();
    worker.stdin={on(){},write(value){workers.push(JSON.parse(value));},end(){worker.emit('exit',0);}};
    return worker;
  });
  syncBuiltinESMExports();
  t.after(()=>{spawn.mock.restore();syncBuiltinESMExports();});
  const {admin,file,emit,service}=await fixture(t,{config:{...bridge,paused:false,mediaEnabled:false,vision:{enabled:false,apiKey:key}}});
  const result=await admin('saveVision',{enabled:true,authMode:'local-key',model:'new-vl'});
  assert.equal(result.restarted,true);
  assert.equal(workers.length,2);
  assert.equal(workers[1].mediaEnabled,true);
  emit({id:'daily',header:{agentPreset:'yuyu-v3'}},{type:'user/message',seq:1,time:Date.now(),
    data:{source:{kind:'user'},content:[{type:'text',text:'记住：喜欢茉莉花'}]}});
  assert.match(service.memoryContext('daily'),/喜欢茉莉花/);
  assert.equal(service.memoryForSession('daily').search('茉莉')[0].platform,'dsh');
  assert.ok(!JSON.stringify(workers).includes(key));
  assert.ok(!JSON.stringify(read(file('bridge.local.json'))).includes(key));
  const {vision}=(await admin('snapshot')).slots;
  assert.equal(vision.keyConfigured,true);
  assert.equal(vision.model,'new-vl');
});

test('聊天槽位从登记簿分别汇总私聊和群聊覆盖',async t=>{
  const config={...bridge,peers:[{chatType:'private',chatId:'owner',displayName:'主人',alias:'master',focusPolicy:'background-only'}],
    groups:[{chatType:'group',chatId:'10001@chatroom',displayName:'群聊',focusPolicy:'background-only',groupMode:'regular'}]};
  const {admin,service}=await fixture(t,{config});
  await service.setChatModel('private','owner',{provider:'p1',model:'m1'});
  await service.setChatModel('group','10001@chatroom',{provider:'p2',model:'m2'});
  const {overrides}=(await admin('snapshot')).slots.chat;
  assert.equal(overrides.private[0].model,'m1');
  assert.equal(overrides.group[0].model,'m2');
});

test('管理接口维持本机鉴权、4 KiB 上限与字段白名单，向量使用独立配置版本',async t=>{
  const {service,admin}=await fixture(t);
  const url=await localServer(t,managementHandler(service));
  const post=(values,headers={})=>fetch(url,{method:'POST',headers:{'content-type':'application/json','x-yuyu-management':'1',...headers},
    body:JSON.stringify({action:'modelCenter',values})});
  assert.equal((await post({op:'snapshot'},{'x-yuyu-management':'0'})).status,403);
  assert.equal((await post({op:'snapshot',extra:1})).status,400);
  assert.equal((await post({op:'saveVision',apiKeyFile:'x'})).status,400);
  assert.equal((await post({op:'saveVision',apiKey:'x'.repeat(4096)})).status,413);
  assert.equal((await post({op:'saveVision',authMode:'local-key',apiKey:key})).status,200);
  const snap=await (await post({op:'snapshot'})).json();
  assert.ok(!JSON.stringify(snap).includes(key));
  const values={op:'saveEmbedding',apiKey:key,mode:'disabled',expectedConfigVersion:snap.slots.embedding.configVersion};
  const saved=await (await post(values)).json();
  assert.equal(saved.ok,true);
  assert.ok(!JSON.stringify(saved).includes(key));
  assert.equal((await post(values)).status,409);
  assert.equal((await admin('snapshot')).slots.embedding.configVersion,saved.configVersion);
});

test('识图旧文件绑定来源，普通配置换源不继承文件',async t=>{
  const baseUrl='https://first.invalid/v1';
  const {file,service}=await fixture(t,{config:{...bridge,vision:{authMode:'file',baseUrl,apiKeyFile:'legacy.json'}}});
  const apiKeyFile=file('legacy.json');
  writeFileSync(apiKeyFile,JSON.stringify({origin:'https://first.invalid',apiKey:key}));
  const legacy={authMode:'file',apiKeyFile,baseUrl};
  assert.equal((await loadVision(legacy)).settings.keyConfigured,true);
  assert.equal((await loadVision({...legacy,baseUrl:'https://other.invalid'})).settings.keyConfigured,false);
  await service.configure({vision:{baseUrl:'https://first.invalid/v2'}});
  assert.equal(read(file('bridge.local.json')).vision.apiKeyFile,'legacy.json');
  await service.configure({vision:{baseUrl:'https://other.invalid'}});
  assert.equal(read(file('bridge.local.json')).vision.apiKeyFile,undefined);
});

test('模型中心用新密钥替换旧文件认证，移除文件引用',async t=>{
  const {file,admin}=await fixture(t,{config:{...bridge,vision:{authMode:'file',apiKeyFile:'legacy.json'}}});
  await admin('saveVision',{apiKey:'replacement'});
  assert.equal(read(file('bridge.local.json')).vision.apiKeyFile,undefined);
  assert.equal(read(file('bridge.local.json')).vision.authMode,'local-key');
  assert.equal(read(file('vision.secret.json')).apiKey,'replacement');
});

test('允许推理时仍检查图片输入能力，不强行关闭推理',async()=>{
  const {streamDshText}=await import('../src/host/dsh-models.js');
  const inputModalities=['text'], requests=[];
  const llm={resolveModelInfo:async()=>({inputModalities,reasoning:{efforts:[{id:'off'}]}}),
    async *stream(req){requests.push(req);yield {type:'text-delta',text:'ok'};yield {type:'finish',reason:{kind:'stop'}};}};
  const run=()=>streamDshText({get:k=>k==='llm'?llm:null},{...defaults,image:{type:'image'},disableReasoning:false});
  assert.equal((await run()).error,'image-unsupported');
  assert.equal(requests.length,0);
  inputModalities.push('image');
  assert.equal((await run()).ok,true);
  assert.equal(requests[0].reasoningEffort,undefined);
});

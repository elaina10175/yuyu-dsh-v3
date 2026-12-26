import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {resolve,join} from 'node:path';
import {createServer} from 'node:http';
import {CoreTurns} from '../src/core/turns.js';
import {apply as workAgent} from '../src/agent/work-agent.js';
import {PersonaStore,resolvePersonaIdentity,validateMaterials} from '../src/agent/persona-store.js';
import {PersonaService} from '../src/agent/persona-service.js';
import {TRIAL_PRESETS,runPersonaTrial} from '../src/host/persona-trial.js';
import {apply as host} from '../src/host/index.js';
import {apply as management} from '../src/host/management.js';

function fixture(t) {
  const root=mkdtempSync(join(tmpdir(),'yuyu-persona-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  return root;
}
const seedDir=resolve('persona');
test('身份兼容旧配置，名字非空，称呼可留空，长度按 Unicode 字符计算',()=>{
  assert.deepEqual(resolvePersonaIdentity(),{botName:'羽羽',ownerTitle:'主人'});
  assert.deepEqual(resolvePersonaIdentity({botName:'  ',ownerTitle:'  '}),{botName:'羽羽',ownerTitle:''});
  const validate=style=>validateMaterials({core:'正文',tone:'',style,scenes:{}});
  const name='🐳'.repeat(20);
  assert.doesNotThrow(()=>validate({botName:' '+name+' ',ownerTitle:''}));
  assert.throws(()=>validate({botName:'  '}));
  for(const key of ['botName','ownerTitle']){
    for(const value of [null,1,name+'鲸','换\n行','制表符\t','\x00']){
      assert.throws(()=>validate({[key]:value}),new RegExp(key));
    }
  }
});
test('人设回合冻结与编辑锁独立，保护命名版、回滚、指针损坏回退',t=>{
  const dir=fixture(t),store=new PersonaStore(dir),service=new PersonaService({store,localDir:seedDir});
  service.initialize();
  const first=store.load();
  assert.equal(first.currentVersion,'v1');
  assert.equal(first.materials.core,readFileSync(join(seedDir,'character.md'),'utf8'));
  let highlight='临时高光一';
  service.highlightsContext=({onSources})=>{onSources(['sample']);return highlight;};
  const a=service.beginTurn('session','wechat-private','turn');
  highlight='临时高光二';
  assert.equal(service.beginTurn('session','wechat-private','turn').revision,a.revision);
  assert.notEqual(service.snapshot().runtimeRevision,a.runtimeRevision);
  assert.equal(service.status().editRevision,first.editRevision);
  service.highlightSourceIsRevoked=()=>true;
  assert.doesNotMatch(service.textFor('session'),/临时高光/);
  store.createSnapshot({label:'出厂版',note:'保留'});
  let expectedEditRevision=first.editRevision;
  for(let i=0;i<32;i++){
    const result=store.save({...first.materials,core:'第'+i+'次发布',tone:'轻快',expectedEditRevision});
    expectedEditRevision=result.editRevision;
  }
  assert.equal(store.listVersions().length,31);
  assert.equal(store.listVersions().at(-1).label,'出厂版');
  assert.ok(store.diff('v1','v33').changes.some(c=>c.field==='core'));
  assert.doesNotMatch(store.snapshot('wechat-group',{mode:'compact'}).text,/次发布/);
  assert.throws(()=>store.save({...first.materials,expectedEditRevision:first.editRevision}),{code:'persona.revision-conflict',currentEditRevision:expectedEditRevision});
  assert.throws(()=>store.save({...first.materials,expectedEditRevision,core:'x'.repeat(20001)}));
  assert.throws(()=>store.save({...first.materials,expectedEditRevision,unknown:1}));
  const restored=store.restore({version:'v1',expectedEditRevision});
  assert.equal(restored.version,'v34');
  assert.deepEqual(store.load().materials,first.materials);
  assert.notEqual(restored.editRevision,first.editRevision);
  writeFileSync(join(dir,'current.json'),'{');
  assert.equal(new PersonaStore(dir).initialize({seedDir:'不存在'}).error,'persona.recovered');
  assert.equal(store.status().currentVersion,'v34');
});
test('六种试聊只读当前发布与草稿，无记忆、高光、工具、用量账本',async t=>{
  const store=new PersonaStore(fixture(t));store.initialize({seedDir});
  const before=store.load();
  const calls=[];
  const ctx={get:()=>assert.fail('不应访问其他服务'),llm:{async *stream(req){
    calls.push(req);yield {type:'text-delta',text:'试聊回复'};yield {type:'finish',reason:{kind:'stop'},usage:{inputTokens:7}};
  }}};
  assert.equal(TRIAL_PRESETS.length,6);
  for(const preset of TRIAL_PRESETS){
    const result=await runPersonaTrial({ctx,personaStore:store,personaService:{snapshot(){assert.fail();}},
      presetId:preset.id,provider:'mock',model:'fixture',draft:{core:'草稿对照'}});
    assert.equal(result.current.text,'试聊回复');
    assert.ok(result.draft.ok);
    assert.doesNotMatch(calls.at(-2).system,/草稿对照/);
    assert.match(calls.at(-1).system,/草稿对照/);
  }
  assert.equal(calls.length,12);
  assert.ok(calls.every(req=>!req.tools&&!req.sessionId&&req.messages.length===1));
  assert.match(calls.at(-1).system,/严禁使用主人私聊记忆/);
  assert.deepEqual(store.load(),before);
});
test('原生宿主管理契约、64 KiB 和 409、桌宠实际回环健康检查',{timeout:30000},async t=>{
  const root=mkdtempSync(join(tmpdir(),'yuyu-persona-route-'));
  const services=new Map(),routes=new Map(),cleanups=[],forbidden=[];
  const local=(...parts)=>{if(parts[0]==='surfcore')forbidden.push(parts);return join(root,...parts);};
  new PersonaStore(local('yuyu-v3','persona')).initialize({seedDir});
  const dir=local('yuyu-v3','coopanion');
  mkdirSync(dir,{recursive:true});
  writeFileSync(join(dir,'registration.json'),JSON.stringify({accountId:'desk',epoch:'ep'}));
  const token='a'.repeat(64);writeFileSync(join(dir,'adapter.token'),token);
  writeFileSync(local('yuyu-v3','bridge.local.json'),JSON.stringify({version:1,mode:'test-private',paused:true,accountId:'bot',generation:'epoch',
    pythonPath:'mock',dbRoot:'db',accountDirectory:'test',keysFile:'none',peers:[],memoryEnabled:true,memoryBackend:'native'}));
  const ctx={dshHomePath:local,workspaceRegistry:{create:async path=>({path,id:'ws'})},effect:fn=>cleanups.push(fn()),
    provide:(key,value)=>services.set(key,value),get:key=>{if(key.startsWith('surfcore'))forbidden.push(key);return services.get(key);},on(){},
    webServer:{register(route){assert.ok(['exact','prefix'].includes(route.kind));routes.set(route.path,route.handler);return ()=>routes.delete(route.path);}}};
  const server=createServer((req,res)=>routes.get(req.url)(req,res));
  const discoveryFile=join(dir,'discovery.json');
  t.after(async()=>{
    server.close();
    for(const close of cleanups.reverse())await close?.();
    assert.equal(existsSync(discoveryFile),false);
    rmSync(root,{recursive:true,force:true});
  });
  await host(ctx);ctx.yuyu=services.get('yuyu');management(ctx);
  assert.ok(services.has('yuyu.work-memory.v1'));
  const ext=(op,actionId)=>ctx.yuyu.extensionsAdmin(op,{id:'coopanion',actionId});
  const initialStatus=ctx.yuyu.managementSnapshot();
  assert.equal(initialStatus.coopanionActive,false);
  assert.deepEqual(initialStatus.core.adapters.coopanion,{state:'disabled',enabled:false});
  assert.equal(existsSync(discoveryFile),false);
  assert.equal((await ext('enable')).ok,true);
  assert.equal((await ext('enable')).already,true);
  assert.equal(ctx.yuyu.managementSnapshot().coopanionActive,true);
  assert.equal((await ext('panelData')).panels[0].data.state,'waiting');
  let discovery=JSON.parse(readFileSync(discoveryFile));
  const health=async()=> (await fetch(discovery.endpoint+'/v1/health',{headers:{authorization:'Bearer '+token}})).json();
  const desktop=ctx.yuyu.personaSnapshot('desktop-private',{mode:'full'});
  assert.equal((await health()).state,'ready');
  const panel=(await ext('panelData')).panels[0];
  assert.equal(panel.data.state,'connected');
  assert.ok(panel.data.lastSeenAt);
  assert.equal((await ext('action','pauseDesktop')).panel.panels[0].data.state,'paused');
  assert.equal((await health()).state,'paused');
  assert.equal((await ext('action','resumeDesktop')).panel.panels[0].data.state,'connected');
  for(const scene of ['wechat-group','wechat-private','wechat-group']){
    const other=ctx.yuyu.personaSnapshot(scene,{mode:'compact'});
    assert.notEqual(other.revision,desktop.revision);
    assert.equal((await health()).personaRevision,desktop.revision);
    assert.equal(ctx.yuyu.personaStatus().last.revision,other.revision);
  }
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const post=async(endpoint,body,headers={},signal)=>{
    const res=await fetch('http://127.0.0.1:'+server.address().port+'/api/yuyu/'+endpoint,{method:'POST',
      headers:{'content-type':'application/json','x-yuyu-management':'1',...headers},signal,body:JSON.stringify(body)});
    return {status:res.status,...await res.json()};
  };
  const light=(op,args)=>post('manage',{action:'persona',values:{op,...args}});
  const initial=await light('load');
  assert.equal(initial.trialPresets.length,6);
  assert.equal(initial.source,'yuyu-native');
  assert.equal((await post('manage',{action:'migrationStatus'})).state,'native-ready');
  assert.equal((await post('persona',{op:'preview',draft:null})).text,ctx.yuyu.personaSnapshot().text);
  assert.equal((await post('manage',{action:'status'})).persona.materials,undefined);
  assert.equal((await post('manage',{action:'persona',values:{op:'save'}})).status,400);
  assert.equal((await post('manage',{action:'status',query:'x'.repeat(4097)})).status,413);
  assert.equal((await post('persona',{op:'load'})).status,400);
  assert.equal((await post('persona',{op:'preview'},{origin:'https://example.invalid'})).status,403);
  const sample={op:'preview',scene:'wechat-private',draft:{core:'样',tone:'',style:{},scenes:{'wechat-group':'','work-private':'','desktop-private':''}}};
  const room=65536-Buffer.byteLength(JSON.stringify(sample));
  sample.draft.core+='x'.repeat(19000);
  sample.draft.tone='t'.repeat(11000);
  sample.draft.scenes['wechat-group']='g'.repeat(12000);
  sample.draft.scenes['work-private']='w'.repeat(12000);
  sample.draft.scenes['desktop-private']='d'.repeat(room-54000);
  assert.equal(Buffer.byteLength(JSON.stringify(sample)),65536);
  assert.equal((await post('persona',sample)).status,200);
  sample.draft.core+='x';
  assert.equal((await post('persona',sample)).status,413);
  const huge=await post('persona',{op:'preview',draft:{core:'羽'.repeat(22000)}});
  assert.equal(huge.status,413);assert.equal(huge.code,'persona.payload-too-large');
  const draft={...initial.materials,core:'样'.repeat(8000),style:{...initial.materials.style,botName:' 小蓝 ',ownerTitle:''}};
  const preview=await post('persona',{op:'preview',draft,scene:'wechat-private'});
  assert.equal(preview.chars,6000);assert.equal(preview.truncated,true);
  services.set('llm',{async *stream(){yield {type:'text-delta',text:'模拟回复'};yield {type:'finish',reason:{kind:'stop'}};}});
  const trial=await post('persona',{op:'trial',presetId:'work-assist',provider:'mock',model:'fixture',draft});
  assert.equal(trial.current.text,'模拟回复');
  assert.equal(trial.draft.text,'模拟回复');
  const started=Promise.withResolvers(),cancelled=Promise.withResolvers(),release=Promise.withResolvers();
  let running=0;
  services.set('llm',{async *stream({signal}){
    if(++running===2)started.resolve();
    await Promise.race([release.promise,new Promise(resolve=>signal.addEventListener('abort',()=>{
      cancelled.resolve();resolve();
    },{once:true}))]);
    signal.throwIfAborted();
    yield {type:'finish',reason:{kind:'stop'}};
  }});
  const controller=new AbortController();
  const body={op:'trial',presetId:'owner-daily',provider:'mock',model:'fixture',draft:{core:'对照'}};
  const a=post('persona',body,{},controller.signal),b=post('persona',{...body,draft:null});
  try{
    await started.promise;
    const busy=await post('persona',body);
    assert.equal(busy.status,400);
    assert.equal(busy.code,'persona.trial-busy');
    controller.abort();
    await assert.rejects(a,{name:'AbortError'});
    await cancelled.promise;
    assert.equal(running,2);
  }finally{release.resolve();await Promise.allSettled([a,b]);}
  assert.equal((await b).status,200);
  assert.equal((await post('persona',{...body,draft:null})).status,200);
  assert.equal(running,3);
  const invalidations=t.mock.method(CoreTurns.prototype,'invalidate');
  const save={op:'save',...draft,expectedEditRevision:initial.editRevision};
  const saved=await post('persona',save);
  assert.equal(saved.status,200);
  assert.deepEqual((await post('manage',{action:'status'})).personaIdentity,{botName:'小蓝',ownerTitle:''});
  assert.match(ctx.yuyu.describeSession('daily'),/^当前为小蓝 DSH 日常聊天/);
  assert.equal(invalidations.mock.callCount(),1);
  assert.notEqual((await health()).personaRevision,desktop.revision);
  const stale=await post('persona',save);
  assert.equal(stale.status,409);assert.equal(stale.currentEditRevision,saved.editRevision);
  assert.equal((await light('versions')).versions.length,2);
  assert.deepEqual((await light('diff',{fromVersion:'v1',toVersion:'v2'})).changes.map(c=>c.field),['core','style']);
  assert.equal((await light('snapshot',{label:'过期',expectedEditRevision:initial.editRevision})).status,409);
  assert.equal((await light('snapshot',{label:'第二版',expectedEditRevision:saved.editRevision})).version,'v2');
  assert.equal(invalidations.mock.callCount(),1);
  assert.equal((await light('restore',{version:'v1',expectedEditRevision:saved.editRevision})).version,'v3');
  assert.equal(invalidations.mock.callCount(),2);
  assert.equal((await health()).personaRevision,ctx.yuyu.personaSnapshot('desktop-private').revision);
  assert.deepEqual(ctx.yuyu.managementSnapshot().personaIdentity,{botName:'小鲸鱼',ownerTitle:'主人'});
  await ext('disable');
  assert.equal(existsSync(discoveryFile),false);
  await assert.rejects(health());
  assert.deepEqual(ctx.yuyu.managementSnapshot().core.adapters.coopanion,{state:'disabled',enabled:false});
  await ext('enable');
  discovery=JSON.parse(readFileSync(discoveryFile));
  writeFileSync(local('yuyu-v3','persona','current.json'),'{');
  const degraded=await health();
  assert.equal(degraded.state,'degraded');
  assert.equal(degraded.personaRevision,null);
  assert.deepEqual(forbidden,[]);
});

test('命名快照保留当前完整元数据、恢复来源和备注，版本不匹配拒绝写入',t=>{
  const root=fixture(t),store=new PersonaStore(root);
  store.initialize({seedDir});
  const first=store.load();
  const saved=store.save({...first.materials,note:'发布备注',expectedEditRevision:first.editRevision});
  const read=version=>JSON.parse(readFileSync(join(root,'snapshots',version+'.json')));
  const manifest=read('v2');
  for(const note of [undefined,'','  ']){
    store.createSnapshot({label:'重命名',note,expectedEditRevision:saved.editRevision});
    assert.deepEqual(read('v2'),{...manifest,label:'重命名'});
  }
  const restored=store.restore({version:'v1',expectedEditRevision:saved.editRevision});
  const original=read('v3');
  assert.equal(original.restoredFrom,'v1');
  store.createSnapshot({label:'回滚',note:'恢复后备注',expectedEditRevision:restored.editRevision});
  store.createSnapshot({label:'更名'});
  assert.throws(()=>store.createSnapshot({label:'覆盖',expectedEditRevision:saved.editRevision}),{code:'persona.revision-conflict'});
  assert.deepEqual(read('v3'),{...original,label:'更名',note:'恢复后备注'});
  assert.deepEqual(store.snapshot('work-private',{draft:null}),store.snapshot('work-private'));
});
test('试聊错误脱敏并限长，首轮中止后不发起草稿请求',async t=>{
  const store=new PersonaStore(fixture(t));store.initialize({seedDir});
  const controller=new AbortController();
  let calls=0;
  const args={personaStore:store,presetId:'desktop-chat',draft:{core:'试试'},model:'test',provider:'mock',
    signal:controller.signal,ctx:{llm:{async *stream(){
      calls++;
      if(calls===3)controller.abort();
      throw new Error('Bearer mocksecret sk-sample wxid_example '+ 'a'.repeat(200));
    }}}};
  const result=await runPersonaTrial(args);
  for(const error of [result.current.error,result.draft.error]){
    assert.doesNotMatch(error,/mocksecret|sk-sample|wxid_example/);
    assert.equal(error.length,160);
  }
  const aborted=await runPersonaTrial(args);
  assert.deepEqual(aborted.draft,{ok:false,text:'',ms:0,route:null,error:'aborted'});
  assert.equal(calls,3);
});
test('旧安装阻断所有宿主人设入口，工作提示安全降级',async t=>{
  const root=fixture(t),services=new Map(),cleanup=[];
  const local=(...parts)=>join(root,...parts);
  mkdirSync(local('yuyu-v3','runtime'),{recursive:true});
  writeFileSync(local('yuyu-v3','runtime','core-turns.sqlite'),'old');
  writeFileSync(local('yuyu-v3','bridge.local.json'),JSON.stringify({version:1,mode:'test-private',paused:true,accountId:'bot',generation:'epoch',
    pythonPath:'mock',dbRoot:'db',accountDirectory:'test',keysFile:'none',peers:[],memoryEnabled:true,memoryBackend:'native'}));
  const ctx={dshHomePath:local,workspaceRegistry:{create:async path=>({path,id:'ws'})},effect:fn=>cleanup.push(fn()),
    provide:(key,value)=>services.set(key,value),get:key=>services.get(key),on(){}};
  try{
    await host(ctx);
    const yuyu=services.get('yuyu');
    assert.equal(yuyu.migrationStatus().state,'needs-migration');
    for(const read of [yuyu.personaSnapshot,yuyu.personaText,yuyu.personaStyle,services.get('yuyu.core.v1').snapshot])
      assert.throws(()=>read(),/请先完成原生数据迁移/);
    let section;
    workAgent({...ctx,yuyu,commands:{register:()=>()=>{}},systemPrompt:{section:s=>{section=s;},context(){}}});
    assert.match(section.text({agent:{}}),/先完成原生数据迁移/);
  }finally{for(const close of cleanup.reverse())await close?.();}
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {apply as host} from '../src/host/index.js';
import {PersonaStore} from '../src/agent/persona-store.js';
import {mkdtempSync,rmSync,mkdirSync,writeFileSync,readFileSync,readdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createCore} from '../src/core/service.js';
import {openDiary} from '../src/memory/diary.js';
import {createWorkStore,WORK_MEMORY_NATIVE,redact} from '../src/memory/work-store.js';
import {apply as archive,workProject,whenWorkArchiveIdle,workArchiveState} from '../src/agent/work-archive.js';
import {apply as agent} from '../src/agent/work-agent.js';

test('工作库项目隔离、去重、纯文本凭据与代码过滤',async t=>{
  const root=mkdtempSync(join(tmpdir(),'yuyu-work-'));
  const store=createWorkStore(join(root,'work.sqlite'));
  t.after(()=>{store.close();rmSync(root,{recursive:true,force:true});});
  const data={project:'one',sessionId:'sess',turn:1,endedAt:777,summary:{goal:'检查项目',outcome:'API_KEY=hidden'}};
  assert.equal(store.save(data),true);
  assert.equal(store.save({...data,turn:2}),false);
  assert.equal(store.save({...data,project:'two'}),true);
  assert.equal(store.recent('one','sess').length,0);
  assert.equal(store.recent('one').length,1);
  assert.equal(store.listForDiary({start:700,end:800}).length,2);
  assert.doesNotMatch(JSON.stringify(store.recent('one')),/hidden/);
  for(const secret of ['Bearer hidden','TOKEN=hidden','password: hidden','Cookie: a=hidden; b=hidden','secret=hidden',
    '-----BEGIN RSA PRIVATE KEY-----\nhidden\n-----END RSA PRIVATE KEY-----','```js\nhidden\n```'])
    assert.doesNotMatch(redact(secret),/hidden/);
  await store.idle();
});
test('原生工作归档队列、240 条候选选 5 条、私密日记引用',async t=>{
  const root=mkdtempSync(join(tmpdir(),'yuyu-work-agent-'));
  const core=await createCore({},{dataDir:join(root,'runtime'),config:{accountId:'bot',memoryEnabled:true,memoryBackend:'native'}});
  const signal=new AbortController(),cleanup=[];
  t.after(async()=>{signal.abort();for(const fn of cleanup)fn?.();await core.stop();rmSync(root,{recursive:true,force:true});});
  const store=core.workMemory,handlers={},now=Date.now();
  const route={provider:'mock',model:'sample'};
  const events=[{type:'turn/start',data:{turn:1}},
    {type:'user/message',data:{source:{kind:'user'},content:[{type:'text',text:'记住本次发布包核对\nPASSWORD=hidden'}]}},
    {type:'assistant/message',data:{message:{content:[{type:'text',text:'已验证归档'}]}}}];
  const session={id:'s',header:{cwd:root},ownEvents:()=>events,requestHeader:()=>({config:route})};
  const project=workProject(session);
  let section,request;
  const ctx={get:key=>{assert.equal(key,WORK_MEMORY_NATIVE);return store;},on:(key,fn)=>{handlers[key]=fn;},
    effect:fn=>cleanup.push(fn()),sessionProjections:{stateOf:()=> 'yuyu-work'},commands:{register:()=>()=>{}},
    systemPrompt:{section(){},context(value){section=value;}},logger:{warn:()=>{}},llm:{async *stream(req){
      request=req;yield {type:'text-delta',text:JSON.stringify({goal:'发布包核对',outcome:'完成私有验证'})};yield {type:'finish',reason:{kind:'stop'}};
    }}};
  archive(ctx);agent(ctx);
  handlers['session/event'](session,{type:'turn/end',data:{turn:1,reason:{kind:'completed'}},time:now});
  await whenWorkArchiveIdle();
  assert.equal(workArchiveState(session),'saved');
  assert.doesNotMatch(JSON.stringify(request),/hidden/);
  for(let i=0;i<8;i++)store.save({project,sessionId:'older',turn:i,endedAt:now-1-i,summary:{goal:'发布包核对样例'+i}});
  const other={...session,id:'other'};
  await handlers['agent/pre-step']({agent:{session:other},messages:[events[1].data]},()=>{});
  const text=section.text({agent:{session:other}});
  assert.match(text,/完成私有验证/);
  assert.equal(text.match(/任务｜/g).length,5);
  const diary=openDiary({core,ctx:{on(){}},signal:signal.signal,workFile:store.file,withSources:fn=>fn(()=>true)});
  const range={start:now-10,end:now+1};
  const sources=diary.readSource('private',range);
  assert.ok(sources.some(s=>s.scope==='work'&&s.text.includes('完成私有验证')));
  assert.equal(diary.readSource('public',range).length,0);
});

test('工作脱敏保留正常中文和凭据后的说明，识别裸密钥、认证串与站点凭据',()=>{
  for(const normal of ['优化了 token 统计逻辑并完成 20 项单测','修复了 cookie 过期后刷新逻辑','调整 API_KEY 配置说明','新增 password 校验规则'])
    assert.equal(redact(normal),normal);
  assert.equal(redact('Cookie: a=hidden; b=hidden 后续说明'),'[凭据已省略] 后续说明');
  for(const secret of ['sk-testhidden123','AIzaTesthidden123','Basic hidden123==','SESSDATA=hidden123%7C',
    'bili_jct: hidden123','ac_time_value：hidden123','token hidden123','api-key="hidden123 secret"','Authorization: Bearer hidden123']){
    const result=redact('更新 '+secret+'，保留后续说明');
    assert.doesNotMatch(result,/hidden/);
    assert.match(result,/保留后续说明$/);
  }
});
test('宿主备份和停机中止在途及排队归档，工作库无写穿，备份含完整原生人设',{timeout:30000},async t=>{
  const root=mkdtempSync(join(tmpdir(),'yuyu-archive-gate-'));
  const home=(...parts)=>join(root,...parts);
  const services=new Map(),cleanup=[],listeners=[];
  mkdirSync(home('yuyu-v3'));
  writeFileSync(home('yuyu-v3','bridge.local.json'),JSON.stringify({version:1,mode:'test-private',paused:true,accountId:'bot',generation:'epoch',
    pythonPath:'mock',dbRoot:'db',accountDirectory:'test',keysFile:'none',peers:[],memoryEnabled:true,memoryBackend:'native'}));
  const ctx={dshHomePath:home,workspaceRegistry:{create:async path=>({path,id:'ws'})},effect:fn=>cleanup.push(fn()),
    provide:(key,value)=>services.set(key,value),get:key=>services.get(key),on:(key,fn)=>{if(key==='session/event')listeners.push(fn);},
    sessionProjections:{stateOf:()=> 'yuyu-work'},logger:{warn:()=>{}}};
  const close=async()=>{while(cleanup.length)await cleanup.shift()?.();};
  t.after(async()=>{await close();rmSync(root,{recursive:true,force:true});});
  await host(ctx);
  const transport=new DatabaseSync(home('yuyu-v3','runtime','transport.sqlite'));
  transport.exec('CREATE TABLE sample(id INTEGER)');transport.close();
  const service=services.get('yuyu'),memory=services.get(WORK_MEMORY_NATIVE);
  const loaded=service.personaAdmin('load');
  service.personaAdmin('save',{...loaded.materials,core:'备份前的发布人设',expectedEditRevision:loaded.editRevision});
  let started,calls=0;
  ctx.llm={async *stream({signal}){
    calls++;
    started.resolve(signal);
    await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));
    yield {type:'text-delta',text:JSON.stringify({goal:'禁止写穿'})};
    yield {type:'finish',reason:{kind:'stop'}};
  }};
  archive(ctx);
  const fire=id=>{
    const session={id,header:{cwd:root},requestHeader:()=>({config:{provider:'mock',model:'demo'}}),ownEvents:()=>[
      {type:'turn/start',data:{turn:1}},
      {type:'user/message',data:{source:{kind:'user'},content:[{type:'text',text:'记住这次工作'}]}},
      {type:'assistant/message',data:{message:{content:[{type:'text',text:'完成核验'}]}}}
    ]};
    listeners.at(-1)(session,{type:'turn/end',data:{turn:1,reason:{kind:'completed'}},time:Date.now()});
    return session;
  };
  const count=file=>{
    const db=new DatabaseSync(file,{readOnly:true});
    try{return db.prepare('SELECT count(*) n FROM work_summaries').get().n;}finally{db.close();}
  };
  for(const action of ['backup','stop']){
    assert.equal(memory.blocked,false);
    started=Promise.withResolvers();
    const first=fire(action),queued=fire(action+'-queued');
    const signal=await started.promise;
    const cancelled=new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));
    const done=action==='backup'?service.backupLocal():close();
    await cancelled;
    assert.equal(memory.blocked,true);
    assert.equal(workArchiveState(fire('blocked')),undefined);
    assert.equal(memory.save({project:'p',sessionId:'s',turn:1,endedAt:1,summary:{goal:'禁止直接写入'}}),false);
    const result=await done;
    await whenWorkArchiveIdle();
    assert.equal(workArchiveState(first),'cancelled');
    assert.equal(workArchiveState(queued),'cancelled');
    assert.equal(count(memory.file),0);
    if(action==='backup'){
      const {folder}=result;
      assert.equal(count(join(folder,'work.sqlite')),0);
      assert.ok(JSON.parse(readFileSync(join(folder,'manifest.json'))).files.includes('persona'));
      assert.deepEqual(new PersonaStore(join(folder,'persona')).load(),new PersonaStore(home('yuyu-v3','persona')).load());
      assert.equal(readdirSync(folder).some(name=>name.startsWith('.persona-')),false);
    }
  }
  assert.equal(memory.blocked,true);
  assert.equal(calls,2);
});

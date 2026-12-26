import test from 'node:test';
import assert from 'node:assert/strict';
import {Ledger} from '../src/delivery/ledger.js';
import {DatabaseSync} from 'node:sqlite';
import {createCore} from '../src/core/service.js';
import {spawn} from 'node:child_process';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {startBridge,validateBridgeConfig,workerEnvironment} from '../src/host/bridge-runtime.js';
const config={version:1,mode:'test-private',accountId:'fixture-account',generation:'epoch-a',pythonPath:path.resolve('../whale-girl-3.4.6-full/runtime/python/python.exe'),dbRoot:'fixture',accountDirectory:'fixture',keysFile:'fixture',peers:[{chatType:'private',chatId:'friend',displayName:'fixture',alias:'fixture',focusPolicy:'background-only'}]};
test('运行时接受多个私聊与自动发现，但拒绝无账号和非法聊天',()=>{
  assert.equal(validateBridgeConfig(config),config);
  // dev.63：一个聊天一个会话。多条私聊与 0 条（纯自动发现）都合法。
  assert.equal(validateBridgeConfig({...config,peers:[...config.peers,{...config.peers[0],chatId:'friend-two',displayName:'二号'}]}).peers.length,2);
  assert.equal(validateBridgeConfig({...config,peers:[]}).peers.length,0);
  for(const change of [{mode:'all'},{peers:[{...config.peers[0],chatType:'group'}]},{approvedReplayEventIds:['*']},
    {peers:[config.peers[0],{...config.peers[0]}]},
    {peers:Array.from({length:21},(_,i)=>({...config.peers[0],chatId:'friend-'+i}))}])assert.throws(()=>validateBridgeConfig({...config,...change}));
  // 测试群的授权发送人必须在已配置私聊里，不再依赖 peers[0] 的顺序。
  assert.throws(()=>validateBridgeConfig({...config,peers:[],testGroup:{chatType:'group',chatId:'123@chatroom',displayName:'群',
    triggerSenderId:'friend',focusPolicy:'background-only',triggerText:'羽羽群聊联调1234',operatorAnchor:'羽羽群聊验收，这是一条测试消息（abcdef12）。'}}));
  assert.deepEqual(workerEnvironment({SYSTEMROOT:'fixture',OPENAI_API_KEY:'secret',DSH_TOKEN:'secret'}),{SYSTEMROOT:'fixture',PYTHONIOENCODING:'utf-8',PYTHONUTF8:'1',OPENBLAS_NUM_THREADS:'1',OMP_NUM_THREADS:'1',MKL_NUM_THREADS:'1'});
});
test('真实子进程由运行时启动并随停止退出，状态落盘且可再次启动',async()=>{
  const root=await mkdtemp(path.join(tmpdir(),'yuyu-worker-'));
  const ctx={agents:{get(){throw new Error('不得唤醒没有绑定的会话');}},sessions:{},sessionController:{}};
  const children=[];
  try{
    for(let i=0;i<2;i++){
      const runtime=await startBridge(ctx,{id:'workspace'},{...config,memoryEnabled:i===1},{dataDir:root,ownerDir:root,spawnWorker:(exe,argv,options)=>{
        assert.equal(argv.length,1);assert.ok(argv[0].endsWith('worker_main.py'));
        const child=spawn(exe,['tests/fixtures/idle-worker.py'],options);children.push(child);return child;
      }});
      const until=Date.now()+5000;
      while(runtime.state!=='ready'&&Date.now()<until)await new Promise(r=>setTimeout(r,20));
      assert.equal(runtime.state,'ready');
      children.at(-1).stdout.emit('data',JSON.stringify({type:'health',chats:3,chatsFailing:1,
        failingChats:['private-id'],storageBytes:230000000,storageLimitBytes:268435456,storageWarning:true,
        inboundUnacked:4,openCommands:2,oversizedEvents:1})+'\n');
      const db=new Ledger(path.join(root,'host.sqlite'));
      try{
        db.receive([{version:1,eventId:'wxdb:0123456789a'+i,accountId:config.accountId,generation:config.generation,
          chatType:'private',chatId:'friend',senderId:'friend',sourceCursor:'cursor',sentAt:i+1,kind:'text',text:'不可展示'}]);
        const [trace]=runtime.snapshot().deliveryTraces;
        assert.equal(trace.category,'partial-unavailable');
        assert.equal(trace.steps.length,5);
        assert.doesNotMatch(JSON.stringify(trace),/不可展示|friend/);
      }finally{db.close();}
      const {health,workerDiagnostics}=runtime.snapshot();
      assert.equal(health.state,'chat-unavailable');
      assert.equal(health.chatsFailing,1);
      assert.equal(health.storageBytes,230000000);
      assert.equal(health.storageLimitBytes,268435456);
      assert.equal(health.storageWarning,true);
      assert.equal(health.inboundUnacked,4);
      assert.equal(workerDiagnostics.at(-1).oversizedEvents,1);
      assert.ok(!JSON.stringify({health,workerDiagnostics}).includes('private-id'));
      assert.equal(runtime.memoryEnabled,i===1);
      assert.equal(runtime.growthEnabled,i===1);
      if(i===1){
        assert.throws(()=>runtime.memoryForSession('ordinary'));
        assert.ok(runtime.snapshot().memory.growth);
        assert.ok(Array.isArray(runtime.growthAdmin('stats',{}).stages));
        assert.equal(runtime.growthContext('ordinary'),'');
      }
      await Promise.all([runtime.stop(),runtime.stop()]);
      assert.equal(children.at(-1).exitCode,0);
      assert.equal(JSON.parse(await readFile(path.join(root,'status.json'),'utf8')).state,'stopped');
    }
  }finally{for(const c of children)if(c.exitCode===null)c.kill();await rm(root,{recursive:true,force:true});}
});

test('常规群静默拦下的传输观察进入成长回查，负反馈零分且不产高光',async t=>{
  const directory=await mkdtemp(path.join(tmpdir(),'yuyu-group-followup-'));
  const ctx={agents:{get(){throw new Error('测试不创建会话');}},sessions:{},sessionController:{}};
  const chatId='123@chatroom';
  const binding={version:1,accountId:config.accountId,generation:config.generation};
  const options={...config,peers:[],groups:[{chatId,chatType:'group',groupMode:'regular',displayName:'合成群',focusPolicy:'background-only'}],
    memoryEnabled:true,memoryGroupEnabled:true,groupChat:{enabled:true,freeChatChance:0}};
  const core=await createCore(ctx,{dataDir:directory,config:options,index:false});
  let workerConfig,runtime,transport,host;
  try {
    runtime=await startBridge(ctx,{id:'fixture'},options,{dataDir:directory,ownerDir:directory,core,spawnWorker:(exe,_args,opts)=>{
      const child=spawn(exe,['tests/fixtures/idle-worker.py'],opts);
      const write=child.stdin.write.bind(child.stdin);
      child.stdin.write=(text,...args)=>{
        workerConfig??=JSON.parse(text);
        return write(text,...args);
      };
      return child;
    }});
    const post=async(route,events)=>{
      const response=await fetch(workerConfig.url+'/'+route,{method:'POST',headers:{
        authorization:'Bearer '+workerConfig.token,'content-type':'application/json'},
        body:JSON.stringify({...binding,events})});
      const body=await response.json();
      assert.equal(response.status,200,JSON.stringify(body));
      return body;
    };
    transport=new DatabaseSync(path.join(directory,'transport.sqlite'));
    transport.exec('CREATE TABLE observations(source_id TEXT PRIMARY KEY,payload TEXT NOT NULL)');
    host=new DatabaseSync(path.join(directory,'host.sqlite'),{readOnly:true});
    const insert=transport.prepare('INSERT INTO observations VALUES (?,?)');
    const now=Date.now();
    const wx=n=>'wxdb:'+n.toString(16).padStart(64,'0');
    const growth=core.selfGrowth;
    const scope=JSON.stringify(['wechat',binding.accountId,binding.generation,'group',chatId]);
    for(const [index,text] of ['@羽羽 闭嘴','滚'].entries()){
      const sentAt=now+index*20000;
      const event={...binding,eventId:wx(20+index),chatId,chatType:'group',kind:'text',text,sentAt,
        senderId:'fixture-member',mentionedSelf:index===0,groupTrigger:index===0?'mention':'sample',
        sourceCursor:JSON.stringify({shard:'group',localId:index+1})};
      insert.run(event.eventId,JSON.stringify({...event,sourceId:event.eventId,disposition:'text',sourceType:'文本'}));
      assert.deepEqual((await post('group-admit',[event])).accepted,[]);
      assert.equal((await post('events',[event])).receipts[0].ignored,true);
      assert.equal(host.prepare('SELECT 1 FROM inbox WHERE event_id=?').get(event.eventId),undefined);
      const replyId=wx(index+4);
      const reply='今晚的窗边好安静，我想多坐一会儿。';
      growth.capture({scope,inputId:wx(index+1),replyId,input:'晚上喜欢坐在哪儿？',reply,at:sentAt-100});
      const exchange=growth.db.prepare('SELECT * FROM self_growth_exchanges WHERE reply_id=?').get(replyId);
      assert.equal(growth.followupEvidence(exchange),null,'只有群内相邻发言，无法确定在回应哪条消息');
      transport.prepare(`UPDATE observations SET payload=json_set(payload,'$.groupAnchorId',?) WHERE source_id=?`)
        .run(replyId,event.eventId);
      assert.equal(growth.followupEvidence(exchange),null,'群来源锚点不是引用');
      transport.prepare(`UPDATE observations SET payload=json_set(json_remove(payload,'$.groupAnchorId'),
        '$.isQuote',1,'$.quotedSourceId',?,'$.quotedSenderId',?,'$.quoteToSelf',1) WHERE source_id=?`)
        .run(replyId,binding.accountId,event.eventId);
      assert.deepEqual(growth.followupEvidence(exchange),{id:event.eventId,originId:null,text,negative:true});
      growth.apply([exchange],{observations:[{kind:'interest',topic:'life.night',text:'我喜欢晚上在窗边坐着放空。',reason:'聊到晚上',
        direction:'support',evidence:[{id:exchange.id,valence:'positive'}]}],
        highlight:{exchangeId:exchange.id,replyText:reply,contextHint:'晚上随口聊几句',sceneTag:'闲聊'}});
      assert.equal(growth.db.prepare('SELECT followup_valence FROM self_growth_exchanges WHERE id=?').get(exchange.id).followup_valence,'negative');
    }
    assert.deepEqual(growth.list(),[]);
    assert.deepEqual(growth.admin('highlights').items,[]);
    const at=now-1000000;
    growth.capture({scope,inputId:wx(70),replyId:wx(71),speakerId:'member-a',input:'配乐选哪首？',reply:'试试钢琴配乐。',at});
    const row=growth.db.prepare('SELECT * FROM self_growth_exchanges WHERE reply_id=?').get(wx(71));
    const entry={...binding,chatId,chatType:'group',kind:'text',text:'地铁好烦',sentAt:at+10,
      senderId:'member-b',eventId:wx(72),sourceCursor:'cursor'};
    insert.run(entry.eventId,JSON.stringify({...entry,disposition:'text',sourceType:'文本'}));
    assert.equal(growth.followupFor(row),null);
    const ledger=new Ledger(path.join(directory,'host.sqlite'));
    try {
      ledger.receive([{...entry,eventId:wx(73),senderId:'member-a',sentAt:at+20,text:'钢琴配乐确实好听'}],at+20);
      assert.equal(growth.followupFor(row),'钢琴配乐确实好听');
      const referenced={...entry,eventId:wx(74),sentAt:at+30,text:'谢谢推荐',isQuote:true,
        quotedSourceId:wx(71),quotedSenderId:binding.accountId,quoteToSelf:true};
      insert.run(referenced.eventId,JSON.stringify({...referenced,disposition:'text',sourceType:'文本'}));
      assert.equal(growth.followupFor(row),'谢谢推荐');
      for(let i=0;i<20;i++)insert.run(wx(100+i),JSON.stringify({...entry,sentAt:at+40+i,disposition:'text',sourceType:'文本'}));
      const candidates=growth.wechatFollowup({...binding,epoch:binding.generation,chatId,chatType:'group'},at,at+600000);
      assert.equal(candidates.length,13,'一条 inbox 和十二条 observations');
    } finally { ledger.close(); }
  } finally {
    host?.close();
    transport?.close();
    await runtime?.stop();
    await core.stop();
    await rm(directory,{recursive:true,force:true});
  }
});

test('快照 SQLite 故障仍先暂停门禁并通知 worker 停止',async t=>{
  const root=await mkdtemp(path.join(tmpdir(),'yuyu-stop-'));
  const {EventEmitter}=await import('node:events');
  const worker=new EventEmitter();
  let wire,stop;
  worker.stdout=new EventEmitter();
  worker.stderr=new EventEmitter();
  worker.stdin={on(){},write:data=>{wire=JSON.parse(data);},end:data=>{stop=JSON.parse(data);}};
  worker.kill=()=>worker.emit('exit',0);
  const runtime=await startBridge({agents:new Map(),sessions:{}},{id:'w'},{...config,memoryEnabled:false},
    {dataDir:root,ownerDir:root,spawnWorker:()=>worker});
  t.mock.method(Ledger.prototype,'listBindings',()=>{throw Error('SQLITE_BUSY');});
  assert.throws(()=>runtime.snapshot(),/SQLITE_BUSY/);
  const pending=runtime.stop();
  try{
    assert.equal(runtime.state,'stopping');
    assert.deepEqual(stop,{type:'stop'});
    const request=(route,extra={})=>fetch(wire.url+'/'+route,{method:'POST',headers:{authorization:'Bearer '+wire.token,'content-type':'application/json'},
      body:JSON.stringify({version:1,accountId:config.accountId,generation:config.generation,...extra})});
    for(const route of ['claim','executing'])assert.equal((await request(route)).status,503);
    const check=await (await request('executing',{recheck:true,commandId:'x',leaseId:'y'})).json();
    assert.equal(check.cancelled,true);
    assert.equal(check.reason,'paused');
  }finally{worker.emit('exit',0);await pending;await rm(root,{recursive:true,force:true});}
});

test('无长期记忆时已撤回来源在主动提醒入箱前拦截',async()=>{
  const {createOwnerRemindersStore}=await import('../src/harness/owner-reminders.js');
  const {DEFAULT_BILI_BRIDGE,normalizeProactiveConfig}=await import('../src/host/config-schema.js');
  const {EventEmitter}=await import('node:events');
  const root=await mkdtemp(path.join(tmpdir(),'yuyu-no-memory-'));
  const worker=new EventEmitter();
  worker.stdout=new EventEmitter();worker.stderr=new EventEmitter();
  worker.stdin={on(){},write(){},end(){worker.emit('exit',0);}};
  const peer={...config.peers[0],isMaster:true,replying:true};
  const runtime=await startBridge({agents:new Map(),sessions:{}},{id:'w'},{...config,memoryEnabled:false,peers:[peer]},
    {dataDir:root,ownerDir:root,spawnWorker:()=>worker,proactiveServices:{active:()=>true,config:()=>normalizeProactiveConfig(),biliConfig:()=>DEFAULT_BILI_BRIDGE}});
  const ledger=new Ledger(path.join(root,'host.sqlite'));
  try{
    const now=Date.now()-61000,sourceEventId='wxdb:test',accountId=config.accountId,chatId=peer.chatId;
    ledger.receive([{version:1,accountId,generation:config.generation,chatId,chatType:'private',senderId:chatId,kind:'text',
      eventId:sourceEventId,sourceCursor:JSON.stringify({shard:'s',localId:1}),sentAt:now,text:'提醒我喝水'}]);
    const reminders=createOwnerRemindersStore(ledger.db,{now:()=>now});
    const reminder=reminders.create({accountId,chatId,sourceEventId,inMinutes:1,text:'喝水'});
    ledger.db.prepare("UPDATE inbox SET state='skipped',payload=json_set(payload,'$.kind','revoked') WHERE event_id=?").run(sourceEventId);
    worker.stdout.emit('data','{"type":"state","state":"ready"}\n');
    await runtime.proactiveAdmin('pollReminders');
    assert.equal(ledger.db.prepare('SELECT status FROM owner_reminders WHERE id=?').get(reminder.id).status,'cancelled');
    assert.equal(ledger.db.prepare("SELECT count(*) n FROM inbox WHERE event_id LIKE 'proactive:%'").get().n,0);
    assert.equal(ledger.db.prepare('SELECT count(*) n FROM outbox').get().n,0);
  }finally{ledger.close();await runtime.stop();await rm(root,{recursive:true,force:true});}
});

test('宿主读取当前主人边界，手动预览不写账本，拒绝夹带视频但不禁问候', async () => {
  const { DEFAULT_BILI_BRIDGE, normalizeProactiveConfig } = await import('../src/host/config-schema.js');
  const { EventEmitter } = await import('node:events');
  const root = await mkdtemp(path.join(tmpdir(), 'yuyu-owner-contact-'));
  const worker = new EventEmitter();
  worker.stdout = new EventEmitter();
  worker.stderr = new EventEmitter();
  worker.stdin = { on() {}, write() {}, end() { worker.emit('exit', 0); } };
  const peer = { ...config.peers[0], isMaster: true, replying: true };
  const runtime = await startBridge({ agents: new Map(), sessions: {} }, { id: 'w' },
    { ...config, memoryEnabled: false, peers: [peer] }, { dataDir: root, ownerDir: root, spawnWorker: () => worker,
      proactiveServices: { active: () => true, config: () => normalizeProactiveConfig({ quietStart: '00:00', quietEnd: '00:00' }),
        biliConfig: () => ({ ...DEFAULT_BILI_BRIDGE, enabled: true, shareEnabled: true, shareAllowOwnerPrivate: true }) } });
  const ledger = new Ledger(path.join(root, 'host.sqlite'));
  try {
    const event = { version: 1, accountId: config.accountId, generation: config.generation, chatId: peer.chatId,
      chatType: 'private', senderId: peer.chatId, kind: 'text', sentAt: Date.now() - 1000, sourceCursor: '1',
      eventId: 'wxdb:video', text: '别给我推视频了' };
    ledger.receive([event]);
    ledger.skip(event.eventId);
    worker.stdout.emit('data', '{"type":"state","state":"ready"}\n');
    const prior = ledger.db.prepare('PRAGMA data_version').get().data_version;
    assert.equal((await runtime.proactiveAdmin('previewShare')).reason, 'channel-ban');
    assert.notEqual((await runtime.proactiveAdmin('previewGreetings')).candidates[0].reason, 'temporary-quiet');
    assert.equal(ledger.db.prepare('PRAGMA data_version').get().data_version, prior);
    assert.equal(ledger.db.prepare('SELECT count(*) n FROM outbox').get().n, 0);
  } finally { ledger.close(); await runtime.stop(); await rm(root, { recursive: true, force: true }); }
});


test('旧群配置局部热更新保留嵌套字段，严格校验与加载共用时效范围', async () => {
  const { applyCapabilityConfig } = await import('../src/host/config-schema.js');
  const prior = { ...config, groupChat: { wakeJudge: { minChars: 9, mode: 'rules+model' } } };
  const patch = (current, wakeJudge) => applyCapabilityConfig(current, { groupChat: { wakeJudge } });
  const disabled = patch(prior, { maxAutonomousAgeSec: 0 });
  assert.equal(disabled.groupChat.wakeJudge.minChars, 9);
  assert.equal(disabled.groupChat.wakeJudge.mode, 'rules+model');
  assert.equal(patch(disabled, { minChars: 5 }).groupChat.wakeJudge.maxAutonomousAgeSec, 0);
  assert.equal(patch(prior, { minChars: 5 }).groupChat.wakeJudge.maxAutonomousAgeSec, 45);
  for (const maxAutonomousAgeSec of [601, -1, 1.1, '10']) {
    assert.throws(() => patch(prior, { maxAutonomousAgeSec }));
    assert.throws(() => validateBridgeConfig({ ...config, groupChat: { wakeJudge: { maxAutonomousAgeSec } } }));
  }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {startBridge,validateBridgeConfig,workerEnvironment} from '../src/host/bridge-runtime.js';
import {resolveTestPython} from './fixtures/python-path.mjs';
const config={version:1,mode:'test-private',accountId:'fixture-account',generation:'epoch-a',pythonPath:resolveTestPython(),dbRoot:'fixture',accountDirectory:'fixture',keysFile:'fixture',peers:[{chatType:'private',chatId:'friend',displayName:'fixture',alias:'fixture',focusPolicy:'background-only'}]};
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

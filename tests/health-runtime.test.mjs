import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {EventEmitter} from 'node:events';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {PassThrough} from 'node:stream';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {startBridge} from '../src/host/bridge-runtime.js';
import {resolveTestPython} from './fixtures/python-path.mjs';

const python=resolveTestPython();
const config={
  version:1,mode:'test-private',accountId:'fixture-account',generation:'epoch-a',
  pythonPath:python,dbRoot:'fixture',accountDirectory:'fixture',keysFile:'fixture',
  peers:[{chatType:'private',chatId:'friend',displayName:'fixture',alias:'fixture',focusPolicy:'background-only'}]
};

test('worker 心跳进入快照与 status.json，且不夹带正文与路径',async()=>{
  const root=await mkdtemp(path.join(tmpdir(),'yuyu-health-'));
  const ctx={agents:{get(){throw new Error('不得唤醒没有绑定的会话');}},sessions:{},sessionController:{}};
  const children=[];
  let runtime;
  try{
    runtime=await startBridge(ctx,{id:'workspace'},config,{dataDir:root,ownerDir:root,spawnWorker:(exe,argv,options)=>{
      const child=spawn(exe,['tests/fixtures/health-worker.py'],options);children.push(child);return child;
    }});
    const until=Date.now()+8000;
    while(runtime.state!=='ready'&&Date.now()<until)await new Promise(r=>setTimeout(r,20));
    assert.equal(runtime.state,'ready');

    // 等到模拟失败的心跳到达，并且 throttled 落盘的那一次写入发生过。
    let written=null;
    while(Date.now()<until){
      try{
        const raw=JSON.parse(await readFile(path.join(root,'status.json'),'utf8'));
        if(raw.health?.consecutiveReadFailures===1&&raw.build){written=raw;break;}
      }catch{}
      await new Promise(r=>setTimeout(r,50));
    }
    assert.ok(written,'status.json 应带上心跳与构建信息');

    const snapshot=runtime.snapshot();
    assert.equal(snapshot.health.consecutiveReadFailures,1);
    assert.equal(snapshot.health.lastReadFailureCode,'source-unavailable');
    assert.equal(typeof snapshot.health.lastReadOkAt,'number');
    assert.ok(snapshot.health.lastReadOkAgeSec>=5,'最近成功读取应停在失败之前的时间点');
    assert.equal(snapshot.health.backlog.inboundOpen,0);
    assert.equal(snapshot.health.worker.alive,true);
    assert.equal(typeof snapshot.health.worker.pid,'number');
    assert.deepEqual(snapshot.health.owner,{held:true,acquiredAt:snapshot.health.owner.acquiredAt});
    assert.equal(snapshot.health.lastProblem,undefined);

    // 构建两个视角：包内版本一致，transport 与假 worker 报的哈希不一致。
    assert.equal(snapshot.build.packageMatches,true);
    assert.equal(snapshot.build.transportMatches,false);
    assert.equal(snapshot.build.worker.transportHash,'a'.repeat(64));
    assert.match(snapshot.build.transportDisk.hash,/^[a-f0-9]{64}$/);

    // 心跳协议之外的字段一律不进状态文件。
    const text=JSON.stringify(written);
    assert.ok(!text.includes('C:/secret/path'));
    assert.ok(!text.includes('不该出现在状态里的正文'));
  }finally{
    await runtime?.stop();
    for(const c of children)if(c.exitCode===null)c.kill();
    await rm(root,{recursive:true,force:true});
  }
});

test('worker 状态接受数字并拒绝非法字符与超长状态',async()=>{
  const root=await mkdtemp(path.join(tmpdir(),'yuyu-health-'));
  const ctx={agents:{get(){throw new Error('不得唤醒没有绑定的会话');}},sessions:{},sessionController:{}};
  const child=new EventEmitter();
  child.stdin=new PassThrough();
  child.stdout=new PassThrough();
  child.stderr=new PassThrough();
  child.stdin.once('finish',()=>child.emit('exit',0));
  const emitState=state=>child.stdout.write(JSON.stringify({type:'state',state})+'\n');
  let runtime;
  try{
    runtime=await startBridge(ctx,{id:'workspace'},config,{dataDir:root,ownerDir:root,spawnWorker:()=>child});
    const state='blocked:RuntimeError:host-protocol-rejected-request:-HTTP-409';
    emitState(state);
    assert.equal(runtime.state,state);
    const {lastProblem}=runtime.snapshot();
    assert.equal(lastProblem.code,state);
    for(const invalid of ['blocked:bad/state','blocked:'+ 'x'.repeat(73)]){
      emitState(invalid);
      assert.equal(runtime.state,state);
      assert.deepEqual(runtime.snapshot().lastProblem,lastProblem);
    }
  }finally{
    await runtime?.stop();
    await rm(root,{recursive:true,force:true});
  }
});

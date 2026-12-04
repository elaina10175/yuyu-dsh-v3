import test from 'node:test';
import assert from 'node:assert/strict';
import {NativeSessions} from '../src/harness/sessions.js';

const signal={throwIfAborted(){}};

function ctxFor({live=false}={}){
  const calls={prompt:0,flush:0};
  const session={id:'session-group'};
  const ctx={
    agents:{get(id){return id==='session-group'?{session,status:'idle'}:undefined;}},
    sessions:{
      get(id){return live?session:undefined;},
      async flush(){calls.flush+=1;if(!live)throw new Error('session "session-group" is not live in this store');}
    },
    sessionController:{
      async inspect(){return{events:[],meta:{agentPreset:'yuyu-v3'}};},
      async prompt(){calls.prompt+=1;return{accepted:true,status:'queued'};}
    }
  };
  return {ctx,calls};
}

test('冷恢复的群会话没有 live session 时跳过 flush，不把正常提交判死',async()=>{
  const {ctx,calls}=ctxFor({live:false});
  const sessions=new NativeSessions(ctx);
  const result=await sessions.submit({sessionId:'session-group',requestId:'r1',text:'在吗'},signal);
  assert.equal(result.accepted,true);
  assert.equal(calls.prompt,1);
  assert.equal(calls.flush,0);
});

test('live session 仍执行持久屏障',async()=>{
  const {ctx,calls}=ctxFor({live:true});
  const sessions=new NativeSessions(ctx);
  await sessions.submit({sessionId:'session-group',requestId:'r2',text:'在吗'},signal);
  assert.equal(calls.flush,1);
});

function repairCtxFor({events,nodes,live=true,sessionFlush=null}={}){
  const calls={appends:[],flush:0,sessionFlush:0};
  const stateNodes=[...nodes];
  let nextSeq=1000;
  const session={
    id:'session-priv',
    surface:{get nodes(){return stateNodes;}},
    ownEvents:()=>events,
    ...(sessionFlush?{async flush(){calls.sessionFlush+=1;}}:{}),
    append(type,data,opts={}){
      const seq=++nextSeq;
      const entry={seq,type,data,...opts};
      events.push(entry);
      if(opts.surfaceOp?.op==='replace'){
        const a=stateNodes.indexOf(opts.surfaceOp.startSeq);
        const b=stateNodes.indexOf(opts.surfaceOp.endSeq);
        if(a<0||b<a)throw new Error('replace range not found on surface');
        for(const s of stateNodes.slice(a,b+1)){
          const target=events.find(e=>e.seq===s);
          if(target?.type==='system/message'&&type!=='system/message')throw new Error('cannot replace system/message with '+type);
        }
        stateNodes.splice(a,b-a+1,seq);
      }
      calls.appends.push(entry);
    },
  };
  const ctx={
    agents:{get(id){return id==='session-priv'?{session,status:'idle',whenIdle:async()=>{},runMaintenance:fn=>fn()}:undefined;}},
    sessions:{
      get(id){return live?session:undefined;},
      async flush(){calls.flush+=1;if(!live)throw new Error('session "session-priv" is not live in this store');},
    },
    sessionController:{
      async inspect(){return{events:[],meta:{agentPreset:'yuyu-v3'}};},
    },
  };
  return {ctx,calls,stateNodes};
}

test('repairHistory 只检查当前可见表面节点，不因已被替换的历史死节点或冷恢复卡死',async()=>{
  const events=[
    {seq:9,type:'user/message',data:{source:{kind:'user',rpcId:'unsafe-9'}}},
    {seq:225,type:'user/message',data:{source:{kind:'plugin:yuyu-source-repair'}},sourceEventSeqs:[9]},
    {seq:231,type:'user/message',data:{source:{kind:'user',rpcId:'safe-231'}}},
    {seq:232,type:'assistant/message',data:{}},
    {seq:541,type:'system/message',data:{}},
  ];
  const {ctx,calls,stateNodes}=repairCtxFor({events,nodes:[541,225,231,232],live:false});
  const sessions=new NativeSessions(ctx);
  const retained=await sessions.repairHistory('session-priv',{
    preserve:true,
    requests:[{requestIds:['unsafe-9'],safe:false},{requestIds:['safe-231'],safe:true}],
  },signal);
  assert.deepEqual(retained,['safe-231']);
  assert.equal(calls.appends.length,0,'已清理的历史死节点不应再次触发替换');
  assert.equal(calls.flush,0,'无变更且冷恢复时不调用 store.flush');
  assert.deepEqual(stateNodes,[541,225,231,232]);
});

test('repairHistory 仍清理表面压缩摘要依赖的不安全来源，并保留系统提示词',async()=>{
  const events=[
    {seq:20,type:'user/message',data:{source:{kind:'user',rpcId:'unsafe-20'}}},
    {seq:225,type:'user/message',data:{source:{kind:'plugin:yuyu-source-repair'}},sourceEventSeqs:[9]},
    {seq:231,type:'user/message',data:{source:{kind:'user',rpcId:'safe-231'}}},
    {seq:300,type:'user/message',data:{source:{kind:'plugin:fixture-compaction'}},sourceEventSeqs:[20]},
    {seq:541,type:'system/message',data:{}},
  ];
  const {ctx,calls,stateNodes}=repairCtxFor({events,nodes:[541,225,231,300],live:true});
  const sessions=new NativeSessions(ctx);
  const retained=await sessions.repairHistory('session-priv',{
    preserve:true,
    requests:[{requestIds:['unsafe-20'],safe:false},{requestIds:['safe-231'],safe:true}],
  },signal);
  assert.deepEqual(retained,['safe-231']);
  assert.equal(calls.appends.length,1);
  assert.deepEqual(calls.appends[0].surfaceOp,{op:'replace',startSeq:300,endSeq:300});
  assert.equal(calls.flush,1);
  assert.equal(stateNodes[0],541);
  assert.deepEqual(stateNodes.slice(0,3),[541,225,231]);
});

test('repairHistory preserve=false 全清时保留 system/message 且冷恢复走 session.flush',async()=>{
  const events=[
    {seq:225,type:'user/message',data:{source:{kind:'plugin:yuyu-source-repair'}}},
    {seq:231,type:'user/message',data:{source:{kind:'user',rpcId:'safe-231'}}},
    {seq:232,type:'assistant/message',data:{}},
    {seq:541,type:'system/message',data:{}},
  ];
  const {ctx,calls,stateNodes}=repairCtxFor({events,nodes:[541,225,231,232],live:false,sessionFlush:true});
  const sessions=new NativeSessions(ctx);
  const retained=await sessions.repairHistory('session-priv',{preserve:false,requests:[]},signal);
  assert.deepEqual(retained,[]);
  assert.equal(calls.appends.length,1);
  assert.deepEqual(calls.appends[0].surfaceOp,{op:'replace',startSeq:225,endSeq:232});
  assert.equal(calls.flush,0);
  assert.equal(calls.sessionFlush,1);
  assert.equal(stateNodes[0],541);
  assert.equal(stateNodes.length,2);
});

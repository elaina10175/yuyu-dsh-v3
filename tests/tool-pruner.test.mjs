// 工具结果裁剪：宿主开关打开时才动会话里的 tool/result，关掉或没装插件都安静跳过。
import test from 'node:test';
import assert from 'node:assert/strict';
import {registerToolPruner,TOOL_PRUNE_DEFAULTS} from '../src/agent/pruner.js';

function harness({enabled=true,pruner=true}={}){
  const handlers=[];
  const pruned=[];
  const ctx={
    yuyu:{toolPruneEnabled:enabled},
    get(name){return name==='toolResultPruner'&&pruner?{pruneSession:session=>pruned.push(session)}:undefined;},
    on(name,handler,options){handlers.push({name,handler,options});},
  };
  registerToolPruner(ctx);
  return {handlers,pruned,run:async agent=>handlers[0].handler({agent},async()=>({kind:'enter'}))};
}

test('默认只留 1400 字头、300 字尾，阈值 2000',()=>{
  assert.deepEqual(TOOL_PRUNE_DEFAULTS,{thresholdChars:2000,headChars:1400,tailChars:300});
});

test('开关打开时在 pre-step 之前裁剪会话，再把控制权交回去',async()=>{
  const {handlers,pruned,run}=harness();
  assert.equal(handlers[0].name,'agent/pre-step');
  assert.deepEqual(handlers[0].options,{prepend:true});
  const session={id:'s'};
  assert.deepEqual(await run({session}),{kind:'enter'});
  assert.deepEqual(pruned,[session]);
});

test('开关关掉、没有会话或没装裁剪插件时不调用，也不抛错',async()=>{
  assert.deepEqual(await harness({enabled:false}).run({session:{}}),{kind:'enter'});
  assert.equal(harness({enabled:false}).pruned.length,0);
  assert.deepEqual(await harness().run({}),{kind:'enter'});
  assert.equal(harness().pruned.length,0);
  assert.deepEqual(await harness({pruner:false}).run({session:{}}),{kind:'enter'});
});

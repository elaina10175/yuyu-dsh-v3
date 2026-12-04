import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { registerHooks, stripTypeScriptTypes } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { patchRecoveryLoop } from '../contracts/core-v1/coopanion/recovery-loop.mjs';

const app = process.env.COOPANION_APP_DIR ?? fileURLToPath(new URL('../../Coopanion/resources/app/', import.meta.url));
const src = pathToFileURL(path.join(app, 'build/cortico/src') + path.sep);
const loopURL = new URL('core/loop.ts', src).href;

test('Coopanion 实际启动补投在清理和连续重启后仍只选择缺失的事件', {
  skip: existsSync(fileURLToPath(loopURL)) ? false : '需要 Coopanion 桌宠源码目录',
}, async t => {
  const contextURL = new URL('protocol/open-responses/context.ts', src).href;
  const hooks = registerHooks({
    resolve(name, ctx, next) {
      if (name === 'cortico/protocol/open-responses/context.ts') return {url:contextURL, shortCircuit:true};
      return next(name, ctx);
    },
    load(url, ctx, next) {
      if (!url.startsWith(src.href) || !url.endsWith('.ts')) return next(url, ctx);
      let source = readFileSync(fileURLToPath(url), 'utf8');
      if (url === loopURL && !source.includes('  restoreSessionDeliveries(')) source = patchRecoveryLoop(source);
      return {format:'module', shortCircuit:true, source:stripTypeScriptTypes(source, {mode:'transform'})};
    },
  });
  t.after(() => hooks.deregister());
  const { MainLoop } = await import(loopURL);
  const { SessionLog } = await import(new URL('core/session.ts', src));
  const { CoreState } = await import(new URL('core/state.ts', src));
  const { message } = await import(contextURL);
  const { SharedYuyu } = await import('../contracts/core-v1/coopanion/native-persona.ts');
  const dir = mkdtempSync(path.join(tmpdir(), 'yuyu-gap-'));
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  const state = new CoreState(dir);
  state.load();
  state.data.lastDeliveredCursor = 7;
  state.save();
  const events = [8,9].map(cursor => ({cursor, origin:'external', contextDelivery:'deliver'}));
  const record = message('user', 'fixture', {frame:{events:[{cursor:9}]}});
  new SessionLog(dir).append(record);
  writeFileSync(path.join(dir, 'yuyu-shared-session.v1'), '1');
  writeFileSync(path.join(dir, 'yuyu-shared-handoff.pending'), '1');

  function restart(settleMissing) {
    const state = new CoreState(dir);
    state.load();
    const session = new SessionLog(dir);
    const store = {latestCursor:()=>9, get:id=>events.find(e=>e.cursor === id),
      range:({fromCursor})=>events.filter(e=>e.cursor >= fromCursor)};
    const queued = [];
    const loop = new MainLoop({state,store,session,cfg:{timezone:'UTC'},
      bus:{push:({event})=>queued.push(event.cursor)},log:{info(){},warn(){}}});
    const adapter = new SharedYuyu({epoch:'fixture'});
    adapter.call = async () => ({state:'offline'});
    try {
      adapter.start({state, session, store, loop}, dir);
      session.load();
      loop.requeueUndelivered();
      if (settleMissing) loop.acknowledgeDiscarded([events[0]]);
      return {queued, through:state.data.lastDeliveredCursor};
    } finally { adapter.stop(); }
  }

  assert.deepEqual(restart(false), {queued:[8], through:7});
  assert.equal(readFileSync(path.join(dir,'session-main.jsonl'),'utf8'), '');
  assert.deepEqual(restart(true), {queued:[8], through:9});
  assert.deepEqual(restart(false), {queued:[], through:9});
});

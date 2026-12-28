import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  DEFAULT_LOW_POWER,
  createLowPowerManager,
  normalizeLowPowerConfig,
  parsePowercfgSchemes,
  validateLowPowerManagement,
} from '../src/host/low-power.js';
import { applyCapabilityConfig } from '../src/host/config-schema.js';
import { managementHandler } from '../src/host/management.js';

function fakeProcess() {
  const proc = new EventEmitter();
  proc.killed = false;
  proc.exitCode = null;
  proc.stdin = { ended: false, end() { this.ended = true; } };
  proc.stdout = new EventEmitter();
  proc.kill = () => {
    proc.killed = true;
    proc.exitCode = 0;
    proc.emit('exit', 0);
  };
  proc.unref = () => {};
  return proc;
}

function createFakeSystem({ brightness = 80, watch, failures = {}, replies = {} } = {}) {
  const balancedGuid = '381b4222-f694-41f0-9685-ff5bb260df2e';
  const schemes = new Map([[balancedGuid, { guid: balancedGuid, name: '平衡', values: {} }]]);
  let activeGuid = balancedGuid;
  let currentBrightness = brightness;
  let nextDupIndex = 1;
  const displays = [
    { deviceName: '\\\\.\\DISPLAY1', adapterName: 'RTX 5070 Ti', primary: true, width: 2560, height: 1440, bitsPerPel: 32, frequency: 275, supportedFrequencies: [60, 120, 144, 240, 275], isVirtual: false },
    { deviceName: '\\\\.\\DISPLAY2', adapterName: 'RTX 5070 Ti', primary: false, width: 2560, height: 1600, bitsPerPel: 32, frequency: 300, supportedFrequencies: [60, 240, 300], isVirtual: false },
  ];
  let virtualMode = 'hidden'; // hidden | extended | only
  const physicalTargets = [
    { friendlyName: 'LECOO N2521SQ', monitorPath: '\\\\?\\DISPLAY#LEC2507#UID4353', targetId: 4353, active: true, gdiDeviceName: '\\\\.\\DISPLAY1', sourceMode: { width: 2560, height: 1440, posX: 0, posY: 0, pixelFormat: 4 } },
    { friendlyName: 'NE160QDM-NZL', monitorPath: '\\\\?\\DISPLAY#BOE0D55#UID4352', targetId: 4352, active: true, gdiDeviceName: '\\\\.\\DISPLAY2', sourceMode: { width: 2560, height: 1600, posX: 2560, posY: 0, pixelFormat: 4 } },
  ];
  const currentDisplays = () => {
    const vddDisp = { deviceName: '\\\\.\\DISPLAY20', adapterName: 'Virtual Display Driver', primary: virtualMode === 'only', width: 1920, height: 1080, bitsPerPel: 32, frequency: 60, supportedFrequencies: [60], isVirtual: true };
    if (virtualMode === 'only') return [vddDisp];
    if (virtualMode === 'extended') return [...displays, vddDisp];
    return [...displays];
  };
  const currentVirtualInfo = () => ({
    installed: true,
    active: virtualMode !== 'hidden',
    onlyVirtual: virtualMode === 'only',
    friendlyName: 'VDD by MTT',
    monitorPath: '\\\\?\\DISPLAY#MTT1337#UID256',
    gdiDeviceName: virtualMode === 'hidden' ? '' : '\\\\.\\DISPLAY20',
    physicalTargets: physicalTargets.map(t => ({ ...t, active: virtualMode !== 'only' })),
  });
  const calls = [];
  const spawned = [];

  const execFile = async (file, args) => {
    calls.push({ file, args: [...args] });
    if (file === 'powercfg.exe') {
      const cmd = args[0];
      if (cmd === '/list') {
        const lines = [...schemes.values()].map(s => `电源方案 GUID: ${s.guid}  (${s.name})${s.guid === activeGuid ? ' *' : ''}`);
        return { stdout: lines.join('\r\n'), stderr: '' };
      }
      if (cmd === '/getactivescheme') {
        const s = schemes.get(activeGuid);
        return { stdout: `电源方案 GUID: ${s.guid}  (${s.name})`, stderr: '' };
      }
      if (cmd === '/duplicatescheme') {
        const guid = `11111111-2222-3333-4444-${String(nextDupIndex++).padStart(12, '0')}`;
        schemes.set(guid, { guid, name: '平衡', values: {} });
        return { stdout: `电源方案 GUID: ${guid}  (平衡)`, stderr: '' };
      }
      if (cmd === '/changename') {
        const s = schemes.get(args[1]);
        if (s) s.name = args[2];
        return { stdout: '', stderr: '' };
      }
      if (cmd === '/setacvalueindex') {
        const s = schemes.get(args[1]);
        if (s) s.values[`${args[2]}:${args[3]}`] = args[4];
        return { stdout: '', stderr: '' };
      }
      if (cmd === '/setactive') {
        if (failures.power) throw new Error(failures.power);
        if (!schemes.has(args[1])) throw new Error('missing scheme');
        activeGuid = args[1];
        return { stdout: '', stderr: '' };
      }
    }
    if (failures[args[1]]) throw new Error(failures[args[1]]);
    if (replies[args[1]]) return { stdout: JSON.stringify(replies[args[1]]) };
    if (args[1] === 'probe') {
      return { stdout: JSON.stringify({ ok: true, supported: true, displays: currentDisplays(), virtualDisplay: currentVirtualInfo() }), stderr: '' };
    }
    if (args[1] === 'switch-virtual-only') {
      virtualMode = 'only';
      if (failures.afterSwitch) {
        failures.probe = 'probe timeout';
        throw new Error(failures.afterSwitch);
      }
      return { stdout: JSON.stringify({ ok: true, probe: { ok: true, supported: true, displays: currentDisplays(), virtualDisplay: currentVirtualInfo() } }), stderr: '' };
    }
    if (args[1] === 'switch-physical-only') {
      virtualMode = 'hidden';
      return { stdout: JSON.stringify({ ok: true, probe: { ok: true, supported: true, displays: currentDisplays(), virtualDisplay: currentVirtualInfo() } }), stderr: '' };
    }
    if (args[1] === 'set-refresh') {
      const spec = JSON.parse(args[3]);
      const results = [];
      if (Array.isArray(spec.targets)) {
        for (const t of spec.targets) {
          const d = displays.find(x => x.deviceName === t.deviceName);
          if (!d) continue;
          const prev = d.frequency;
          d.frequency = t.frequency;
          results.push({ deviceName: d.deviceName, previousHz: prev, appliedHz: d.frequency, changed: prev !== d.frequency, ok: true });
        }
      } else if (spec.preferHighest) {
        for (const d of displays) {
          const prev = d.frequency;
          d.frequency = Math.max(...d.supportedFrequencies);
          results.push({ deviceName: d.deviceName, previousHz: prev, appliedHz: d.frequency, changed: prev !== d.frequency, ok: true });
        }
      } else {
        for (const d of displays) {
          const prev = d.frequency;
          const target = d.supportedFrequencies.includes(spec.targetHz) ? spec.targetHz : Math.min(...d.supportedFrequencies);
          d.frequency = target;
          results.push({ deviceName: d.deviceName, previousHz: prev, appliedHz: d.frequency, changed: prev !== d.frequency, ok: true });
        }
      }
      return { stdout: JSON.stringify({ ok: true, supported: true, results, displays }), stderr: '' };
    }
    if (file === 'powershell.exe') {
      const script = args[args.length - 1] ?? '';
      if (script.includes('WmiMonitorBrightness ')) {
        return { stdout: `${currentBrightness}\r\n`, stderr: '' };
      }
      const m = script.match(/Brightness = \[byte\](\d+)/);
      if (m) {
        if (failures.brightness) throw new Error(failures.brightness);
        currentBrightness = Number(m[1]);
        return { stdout: '', stderr: '' };
      }
    }
    throw new Error(`unexpected execFile: ${file} ${args.join(' ')}`);
  };

  const spawn = (file, args) => {
    const proc = fakeProcess();
    if (args[1] === 'virtual-watch') {
      if (watch) watch(proc);
      else queueMicrotask(() => {
        proc.stdout.emit('data', '{"event":"rea');
        proc.stdout.emit('data', 'dy","ok":true}\r\n');
      });
    }
    spawned.push({ file, args: [...args], proc });
    return proc;
  };

  return {
    balancedGuid,
    schemes,
    displays,
    calls,
    spawned,
    getVirtualMode: () => virtualMode,
    setVirtualMode: m => { virtualMode = m; },
    getActiveGuid: () => activeGuid,
    getBrightness: () => currentBrightness,
    execFile,
    spawn,
  };
}

test('lowPower config normalization and management validation enforce bounds and allowlists', () => {
  assert.deepEqual(normalizeLowPowerConfig(), DEFAULT_LOW_POWER);
  const custom = normalizeLowPowerConfig({
    preset: 'ultra',
    targetRefreshHz: 60,
    withBlackout: true,
    restoreOnExit: true,
  });
  assert.equal(custom.preset, 'ultra');
  assert.equal(custom.withBlackout, true);
  assert.equal(custom.dimInternalDisplay, false);

  assert.throws(() => normalizeLowPowerConfig({ preset: 'turbo' }), /preset/);
  assert.throws(() => normalizeLowPowerConfig({ targetRefreshHz: 240 }), /targetRefreshHz/);
  assert.throws(() => normalizeLowPowerConfig({ targetBrightness: 101 }), /targetBrightness/);
  assert.throws(() => normalizeLowPowerConfig({ extra: 1 }), /不接受/);

  validateLowPowerManagement({ op: 'enable', withBlackout: true, preset: 'ultra' });
  validateLowPowerManagement({ op: 'startBlackout', enableLowPower: true });
  assert.throws(() => validateLowPowerManagement({ op: 'unknown' }), /参数无效/);
  assert.throws(() => validateLowPowerManagement({ op: 'disable', extra: true }), /不接受/);

  const baseBridge = {
    version: 1,
    mode: 'test-private',
    accountId: 'wxid_test',
    generation: 'gen-1',
    pythonPath: 'python.exe',
    dbRoot: 'C:\\xwechat_files',
    accountDirectory: 'wxid_test_1',
    keysFile: 'C:\\keys.json',
    peers: [],
  };
  const updated = applyCapabilityConfig(baseBridge, { lowPower: { preset: 'gentle', withBlackout: true } });
  assert.equal(updated.lowPower.preset, 'gentle');
  assert.equal(updated.lowPower.withBlackout, true);
});

test('parsePowercfgSchemes parses localized and English powercfg output', () => {
  const sample = [
    '现有电源使用方案 (* Active)',
    '电源方案 GUID: 381b4222-f694-41f0-9685-ff5bb260df2e  (平衡) *',
    'Power Scheme GUID: 11111111-2222-3333-4444-000000000001  (Yuyu Low Power)',
  ].join('\r\n');
  const parsed = parsePowercfgSchemes(sample);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].active, true);
  assert.equal(parsed[0].name, '平衡');
  assert.equal(parsed[1].active, false);
  assert.equal(parsed[1].name, 'Yuyu Low Power');
});

test('lowPower manager creates dedicated scheme, lowers dual displays to 60Hz, preserves originals on re-enable, and restores cleanly', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'yuyu-lp-'));
  try {
    const sys = createFakeSystem({ brightness: 75 });
    let cfg = { ...DEFAULT_LOW_POWER, preset: 'balanced', lowerRefreshRate: true, targetRefreshHz: 60 };
    const mgr = createLowPowerManager({
      dataDir: dir,
      getConfig: () => cfg,
      getPythonPath: () => 'python.exe',
      platform: 'win32',
      execFile: sys.execFile,
      spawn: sys.spawn,
    });

    await mgr.init();
    const enabled = await mgr.enable();
    assert.equal(enabled.active, true);
    assert.equal(enabled.preset, 'balanced');
    assert.notEqual(sys.getActiveGuid(), sys.balancedGuid);
    assert.equal(sys.schemes.size, 2);
    // Original Balanced scheme must remain completely untouched
    assert.deepEqual(sys.schemes.get(sys.balancedGuid).values, {});
    const dedicated = sys.schemes.get(enabled.dedicatedSchemeGuid);
    assert.equal(dedicated.name, 'Yuyu Low Power');
    assert.equal(dedicated.values['54533251-82be-4824-96c1-47b60b740d00:be337238-0d82-4146-a960-4f3749d470c7'], '0');
    assert.equal(dedicated.values['54533251-82be-4824-96c1-47b60b740d00:75b0ae3f-bce0-45a7-8c89-c9611c25e100'], '1800');
    assert.equal(sys.displays[0].frequency, 60);
    assert.equal(sys.displays[1].frequency, 60);
    assert.equal(sys.getBrightness(), 75); // dimInternalDisplay defaults to false

    // Switch preset while active: must reuse dedicated scheme and NOT overwrite original 275Hz/300Hz
    cfg = { ...cfg, preset: 'ultra' };
    const updated = await mgr.onConfigUpdated();
    assert.equal(updated.preset, 'ultra');
    assert.equal(sys.schemes.size, 2);
    assert.equal(updated.previousSchemeGuid, sys.balancedGuid);
    assert.deepEqual(updated.savedDisplays.map(d => d.frequency), [275, 300]);
    assert.equal(dedicated.values['54533251-82be-4824-96c1-47b60b740d00:75b0ae3f-bce0-45a7-8c89-c9611c25e100'], '1600');

    // Disable restores Balanced scheme and exact 275Hz / 300Hz
    const disabled = await mgr.disable();
    assert.equal(disabled.active, false);
    assert.equal(sys.getActiveGuid(), sys.balancedGuid);
    assert.equal(sys.displays[0].frequency, 275);
    assert.equal(sys.displays[1].frequency, 300);

    const savedJson = JSON.parse(await readFile(path.join(dir, 'low-power-state.json'), 'utf8'));
    assert.equal(savedJson.active, false);
    assert.equal(savedJson.dedicatedSchemeGuid, enabled.dedicatedSchemeGuid);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('blackout linkage dims brightness via manager and auto-restores full power when user exits blackout', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'yuyu-lp-blackout-'));
  try {
    const sys = createFakeSystem({ brightness: 82 });
    const cfg = { ...DEFAULT_LOW_POWER, blackoutDimInternal: true, restoreOnBlackoutExit: true };
    const mgr = createLowPowerManager({
      dataDir: dir,
      getConfig: () => cfg,
      getPythonPath: () => 'python.exe',
      platform: 'win32',
      execFile: sys.execFile,
      spawn: sys.spawn,
    });
    await mgr.init();

    const s1 = await mgr.startBlackout({ enableLowPower: true });
    assert.equal(s1.active, true);
    assert.equal(s1.blackoutRunning, true);
    assert.equal(sys.displays[0].frequency, 60);
    assert.equal(sys.getBrightness(), 0);

    const blackoutSpawn = sys.spawned.find(s => s.file === 'powershell.exe');
    assert.ok(blackoutSpawn);
    assert.ok(blackoutSpawn.args.includes('-NoDim'));

    // Simulate user pressing Esc to close blackout overlay
    blackoutSpawn.proc.exitCode = 0;
    blackoutSpawn.proc.emit('exit', 0);
    // Allow queued auto-disable to finish
    await mgr.status();
    const after = mgr.snapshot();
    assert.equal(after.active, false);
    assert.equal(after.blackoutRunning, false);
    assert.equal(sys.getActiveGuid(), sys.balancedGuid);
    assert.equal(sys.displays[0].frequency, 275);
    assert.equal(sys.displays[1].frequency, 300);
    assert.equal(sys.getBrightness(), 82);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('dispose auto-restores full power when restoreOnExit is true and forceRestore recovers without savedDisplays', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'yuyu-lp-dispose-'));
  try {
    const sys = createFakeSystem({ brightness: 65 });
    const mgr = createLowPowerManager({
      dataDir: dir,
      getConfig: () => ({ ...DEFAULT_LOW_POWER, restoreOnExit: true }),
      getPythonPath: () => 'python.exe',
      platform: 'win32',
      execFile: sys.execFile,
      spawn: sys.spawn,
    });
    await mgr.init();
    await mgr.enable();
    assert.equal(sys.displays[0].frequency, 60);

    await mgr.dispose();
    assert.equal(sys.getActiveGuid(), sys.balancedGuid);
    assert.equal(sys.displays[0].frequency, 275);
    assert.equal(sys.displays[1].frequency, 300);

    // Simulate external 60Hz stuck state with empty savedDisplays -> forceRestore picks highest
    sys.displays[0].frequency = 60;
    sys.displays[1].frequency = 60;
    const mgr2 = createLowPowerManager({
      dataDir: dir,
      getConfig: () => ({ ...DEFAULT_LOW_POWER }),
      getPythonPath: () => 'python.exe',
      platform: 'win32',
      execFile: sys.execFile,
      spawn: sys.spawn,
    });
    await mgr2.init();
    const forced = await mgr2.admin('forceRestore');
    assert.equal(forced.active, false);
    assert.equal(sys.displays[0].frequency, 275);
    assert.equal(sys.displays[1].frequency, 300);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('managementHandler routes valid lowPower requests and rejects malformed ones', async () => {
  const seen = [];
  const handler = managementHandler({
    lowPowerAdmin: async (op, values) => {
      seen.push({ op, values });
      return { active: op === 'enable', supported: true };
    },
  });

  const invoke = async payload => {
    const req = new EventEmitter();
    req.method = 'POST';
    req.socket = { remoteAddress: '127.0.0.1' };
    req.headers = { host: '127.0.0.1:4310', 'content-type': 'application/json', 'x-yuyu-management': '1' };
    req.resume = () => {};
    req[Symbol.asyncIterator] = async function* () {
      yield Buffer.from(JSON.stringify(payload), 'utf8');
    };
    let status = 0;
    let body = '';
    const res = {
      headersSent: false,
      writeHead(code) { status = code; this.headersSent = true; },
      end(text) { body = text; },
    };
    await handler(req, res);
    return { status, json: JSON.parse(body) };
  };

  const okRes = await invoke({ action: 'lowPower', values: { op: 'enable', withBlackout: true } });
  assert.equal(okRes.status, 200);
  assert.equal(okRes.json.active, true);
  assert.equal(seen[0].op, 'enable');

  const badRes = await invoke({ action: 'lowPower', values: { op: 'enable', hack: 1 } });
  assert.equal(badRes.status, 400);
});

test('virtual screen true-off saves physical dual monitors, restores via hotkey or 15s test timeout, and always restores on dispose', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'yuyu-lp-vdd-'));
  try {
    const sys = createFakeSystem();
    sys.setVirtualMode('extended');
    const cfg = { ...DEFAULT_LOW_POWER, restoreOnVirtualExit: true, restoreOnExit: false };
    const mgr = createLowPowerManager({
      dataDir: dir,
      getConfig: () => cfg,
      getPythonPath: () => 'python.exe',
      platform: 'win32',
      execFile: sys.execFile,
      spawn: sys.spawn,
    });
    await mgr.init();

    // Hide redundant 3rd virtual display first
    const hidden = await mgr.admin('hideVirtualDisplay');
    assert.equal(sys.getVirtualMode(), 'hidden');
    assert.equal(hidden.virtualDisplay.active, false);

    // 15s safe trial enters virtual-only + low power, then timeout auto-restores full power & dual physical screens
    const trial = await mgr.admin('startVirtualScreen', { enableLowPower: true, testSeconds: 15 });
    assert.equal(trial.active, true);
    assert.equal(trial.virtualScreenActive, true);
    assert.equal(sys.getVirtualMode(), 'only');
    assert.equal(trial.savedPhysicalTargets.length, 2);
    const watcher1 = sys.spawned.find(s => s.args.includes('virtual-watch'));
    assert.ok(watcher1 && watcher1.args.includes('15'));
    watcher1.proc.stdout.emit('data', '{"event":"timeout"}\n');
    await mgr.status();
    assert.equal(sys.getVirtualMode(), 'hidden');
    assert.equal(mgr.snapshot().active, false);
    assert.equal(sys.getActiveGuid(), sys.balancedGuid);

    // Full hang mode -> hotkey wake restores everything
    await mgr.admin('startVirtualScreen', { enableLowPower: true, testSeconds: 0 });
    assert.equal(sys.getVirtualMode(), 'only');
    const watcher2 = sys.spawned.filter(s => s.args.includes('virtual-watch')).at(-1);
    watcher2.proc.stdout.emit('data', '{"event":"hotkey","key":"Ctrl+Alt+F12"}\n');
    await mgr.status();
    assert.equal(sys.getVirtualMode(), 'hidden');
    assert.equal(mgr.snapshot().active, false);

    // Even when restoreOnExit is false, dispose MUST restore physical monitors so user is never left black-screened
    await mgr.admin('startVirtualScreen', { enableLowPower: true, testSeconds: 0 });
    assert.equal(sys.getVirtualMode(), 'only');
    await mgr.dispose();
    assert.equal(sys.getVirtualMode(), 'hidden');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

async function virtualFixture(t, { config = {}, now, watchReadyTimeoutMs = 50, ...options } = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'yuyu-lp-safe-'));
  const sys = createFakeSystem(options);
  const mgr = createLowPowerManager({
    dataDir: dir, platform: 'win32', getPythonPath: () => 'python.exe',
    getConfig: () => ({ ...DEFAULT_LOW_POWER, ...config }),
    spawn: sys.spawn, execFile: sys.execFile, now, watchReadyTimeoutMs,
  });
  t.after(async () => {
    await mgr.dispose();
    await rm(dir, { recursive: true, force: true });
  });
  await mgr.init();
  return {
    mgr, sys, dir,
    switches: () => sys.calls.filter(c => c.args[1] === 'switch-virtual-only'),
    watchers: () => sys.spawned.filter(c => c.args[1] === 'virtual-watch'),
  };
}

for (const failure of ['spawn', 'silent', 'exit', 'error', 'negative', 'missing-ok']) {
  test('virtual screen requires ready before switching / ' + failure, async t => {
    const { mgr, sys, switches, watchers } = await virtualFixture(t, {
      watch(proc) {
        if (failure === 'spawn') throw new Error('spawn failed');
        queueMicrotask(() => {
          if (failure === 'exit') proc.emit('exit', 1);
          if (failure === 'error') proc.emit('error', new Error('watch failed'));
          if (failure === 'negative') proc.stdout.emit('data', '{"event":"ready","ok":false,"error":"no keys"}\n');
          if (failure === 'missing-ok') proc.stdout.emit('data', '{"event":"ready"}\n');
        });
      },
    });
    await assert.rejects(mgr.startVirtualScreen({ testSeconds: 15 }));
    assert.equal(switches().length, 0);
    assert.equal(sys.getActiveGuid(), sys.balancedGuid);
    assert.equal(mgr.snapshot().active, false);
    assert.equal(mgr.snapshot().virtualWatchRunning, false);
    assert.ok(watchers().every(w => w.proc.killed));
  });
}

for (const enableLowPower of [true, false]) {
  test('switch and probe timeout retain recovery layout / low power ' + enableLowPower, async t => {
    const failures = { afterSwitch: 'switch timeout', 'switch-physical-only': 'restore timeout' };
    const { mgr, sys, watchers, dir } = await virtualFixture(t, { failures });
    await assert.rejects(mgr.startVirtualScreen({ enableLowPower }), /switch timeout/);
    const failed = mgr.snapshot();
    assert.equal(failed.virtualScreenActive, true);
    assert.equal(failed.restoreFailed, true);
    assert.equal(failed.virtualWatchRunning, true);
    assert.equal(watchers()[0].proc.killed, false);
    assert.deepEqual(failed.savedPhysicalTargets.map(t => [t.targetId, t.sourceMode.posX]), [[4353, 0], [4352, 2560]]);
    const saved = JSON.parse(await readFile(path.join(dir, 'low-power-state.json'), 'utf8'));
    assert.equal(saved.restoreFailed, true);
    assert.deepEqual(saved.savedPhysicalTargets, failed.savedPhysicalTargets);
    delete failures.probe;
    delete failures['switch-physical-only'];
    const restored = await mgr.admin('forceRestore');
    const retry = sys.calls.filter(c => c.args[1] === 'switch-physical-only').at(-1);
    assert.deepEqual(JSON.parse(retry.args[3]).savedTargets, saved.savedPhysicalTargets);
    assert.equal(restored.restoreFailed, false);
    assert.equal(watchers()[0].proc.killed, true);
    assert.deepEqual(restored.savedPhysicalTargets, []);
    assert.equal(sys.getActiveGuid(), sys.balancedGuid);
  });
}

test('physical switch requires a successful probe with a live physical output', async t => {
  const replies = {};
  const { mgr, watchers } = await virtualFixture(t, { replies });
  const initial = await mgr.startVirtualScreen();
  const vd = { installed: false, active: false, onlyVirtual: false };
  for (const probe of [
    { ok: true, displays: [], virtualDisplay: { ...vd, error: 'query-ccd-5' } },
    { ok: true, displays: [], virtualDisplay: { ...vd, physicalTargets: [{ active: false }] } },
    { ok: false, displays: [{ isVirtual: false }], virtualDisplay: vd },
    { ok: true, displays: [{ isVirtual: false }] },
    { ok: true, displays: [{ isVirtual: false }], virtualDisplay: { ...vd, error: 'query-ccd-5' } },
    undefined,
  ]) {
    replies['switch-physical-only'] = { ok: true, probe };
    const failed = await mgr.stopVirtualScreen();
    assert.equal(failed.restoreFailed, true);
    assert.equal(failed.virtualScreenActive, true);
    assert.deepEqual(failed.savedPhysicalTargets, initial.savedPhysicalTargets);
    assert.equal(watchers()[0].proc.killed, false);
    await assert.rejects(mgr.admin('hideVirtualDisplay'), /断开虚拟屏失败/);
    assert.deepEqual(mgr.snapshot().savedPhysicalTargets, initial.savedPhysicalTargets);
    assert.equal(watchers()[0].proc.killed, false);
  }
  delete replies['switch-physical-only'];
  assert.equal((await mgr.admin('forceRestore')).restoreFailed, false);
});

test('failed scheme restore retains the original targets until retry', async t => {
  const failures = {};
  const { mgr } = await virtualFixture(t, { failures, config: { lowerRefreshRate: true } });
  const initial = await mgr.enable({ withVirtualScreen: false, withBlackout: false });
  failures.power = 'busy';
  const failed = await mgr.disable();
  assert.equal(failed.active, false);
  assert.equal(failed.restoreFailed, true);
  assert.equal(failed.lastAction, 'restore-failed');
  assert.equal(failed.previousSchemeGuid, initial.previousSchemeGuid);
  assert.deepEqual(failed.savedDisplays, initial.savedDisplays);
  delete failures.power;
  await mgr.dispose();
  assert.equal(mgr.snapshot().active, false);
  assert.equal(mgr.snapshot().restoreFailed, false);
  assert.equal(mgr.snapshot().activeScheme.guid, initial.previousSchemeGuid);
});

test('failed refresh and brightness restores retry the original values', async t => {
  const failures = {};
  const replies = {};
  const { mgr, sys } = await virtualFixture(t, {
    failures, replies, brightness: 73,
    config: { lowerRefreshRate: true, dimInternalDisplay: true, targetBrightness: 9 },
  });
  const initial = await mgr.enable({ withVirtualScreen: false, withBlackout: false });
  assert.equal(sys.getBrightness(), 9);
  assert.deepEqual(sys.displays.map(d => d.frequency), [60, 60]);
  failures.brightness = 'WMI failed';
  replies['set-refresh'] = { ok: false };
  const failed = await mgr.disable();
  assert.equal(failed.active, false);
  assert.equal(failed.restoreFailed, true);
  assert.equal(failed.lastAction, 'restore-failed');
  assert.match(failed.lastError, /恢复刷新率失败/);
  assert.match(failed.lastError, /恢复屏幕亮度失败/);
  assert.equal(failed.refreshLowered, true);
  assert.equal(failed.brightnessDimmed, true);
  assert.equal(failed.savedBrightness, 73);
  assert.deepEqual(failed.savedDisplays, initial.savedDisplays);
  delete replies['set-refresh'];
  failures['set-refresh'] = 'timeout';
  assert.deepEqual((await mgr.disable()).savedDisplays, initial.savedDisplays);
  delete failures['set-refresh'];
  delete failures.brightness;
  const restored = await mgr.admin('forceRestore');
  const retry = sys.calls.filter(c => c.args[1] === 'set-refresh').at(-1);
  assert.deepEqual(JSON.parse(retry.args[3]).targets, initial.savedDisplays);
  assert.deepEqual(sys.displays.map(d => d.frequency), [275, 300]);
  assert.equal(sys.getBrightness(), 73);
  assert.deepEqual(restored.savedDisplays, []);
  assert.equal(restored.savedBrightness, null);
  assert.equal(restored.lastError, null);
});

test('stopBlackout retries failed brightness restoration', async t => {
  const failures = {};
  const { mgr, sys } = await virtualFixture(t, { failures, config: { blackoutDimInternal: true } });
  await mgr.startBlackout();
  failures.brightness = 'WMI failed';
  const failed = await mgr.stopBlackout();
  assert.equal(failed.savedBrightness, 80);
  assert.match(failed.lastError, /恢复屏幕亮度失败/);
  delete failures.brightness;
  const restored = await mgr.stopBlackout();
  assert.equal(restored.lastError, null);
  assert.equal(restored.savedBrightness, null);
  assert.equal(sys.getBrightness(), 80);
});

test('failed switch rolls back power, refresh, brightness and watcher', async t => {
  const { mgr, sys, switches } = await virtualFixture(t, {
    failures: { 'switch-virtual-only': 'switch failed' },
    config: { keepAwake: true, lowerRefreshRate: true, dimInternalDisplay: true, targetBrightness: 10 },
  });
  await mgr.enable({ withVirtualScreen: false, withBlackout: false });
  assert.equal(sys.getBrightness(), 10);
  assert.deepEqual(sys.displays.map(d => d.frequency), [60, 60]);
  await assert.rejects(mgr.startVirtualScreen(), /switch failed/);
  assert.equal(switches().length, 1);
  assert.equal(sys.getActiveGuid(), sys.balancedGuid);
  assert.equal(sys.getBrightness(), 80);
  assert.deepEqual(sys.displays.map(d => d.frequency), [275, 300]);
  const s = mgr.snapshot();
  assert.equal(s.active, false);
  assert.equal(s.keepAwakeActive, false);
  assert.equal(s.virtualWatchRunning, false);
  assert.deepEqual(s.savedPhysicalTargets, []);
});

for (const op of ['disable', 'stopVirtualScreen']) {
  test(op + ' retains wake and exact layout until forceRestore succeeds', async t => {
    const failures = { 'switch-physical-only': 'restore failed' };
    const { mgr, sys, dir, watchers } = await virtualFixture(t, { failures });
    const original = await mgr.startVirtualScreen();
    assert.equal(original.savedPhysicalTargets.length, 2);
    const failed = await mgr.admin(op);
    if (op === 'disable') assert.equal(failed.active, false);
    assert.equal(failed.virtualScreenActive, true);
    assert.equal(failed.virtualWatchRunning, true);
    assert.equal(failed.restoreFailed, true);
    assert.match(failed.lastError, /restore failed/);
    assert.deepEqual(failed.savedPhysicalTargets, original.savedPhysicalTargets);
    assert.deepEqual(JSON.parse(await readFile(path.join(dir, 'low-power-state.json'), 'utf8')).savedPhysicalTargets,
      original.savedPhysicalTargets);
    assert.equal(watchers()[0].proc.killed, false);
    delete failures['switch-physical-only'];
    const restored = await mgr.admin('forceRestore');
    assert.deepEqual(JSON.parse(sys.calls.filter(c => c.args[1] === 'switch-physical-only').at(-1).args[3]).savedTargets,
      original.savedPhysicalTargets);
    assert.equal(restored.restoreFailed, false);
    assert.equal(restored.virtualScreenActive, false);
    assert.equal(restored.virtualWatchRunning, false);
    assert.deepEqual(restored.savedPhysicalTargets, []);
    assert.equal(restored.lastError, null);
  });
}

test('config save renews only remaining trial seconds without switching again', async t => {
  let time = Date.now();
  const { mgr, sys, watchers, switches } = await virtualFixture(t, { now: () => new Date(time) });
  const trial = await mgr.startVirtualScreen({ testSeconds: 15 });
  assert.equal(Date.parse(trial.virtualTestUntil), time + 15000);
  time += 4200;
  const saved = await mgr.onConfigUpdated();
  assert.equal(saved.virtualTestUntil, trial.virtualTestUntil);
  assert.equal(switches().length, 1);
  assert.deepEqual(watchers().map(w => w.args.at(-1)), ['15', '11']);
  assert.equal(watchers()[0].proc.killed, true);
  assert.equal(saved.virtualWatchRunning, true);
  watchers().at(-1).proc.stdout.emit('data', '{"event":"timeout"}\n');
  await mgr.status();
  assert.equal(sys.getActiveGuid(), sys.balancedGuid);
  assert.equal(sys.getVirtualMode(), 'hidden');
});

test('卸载 VDD 后普通开启降级，显式开启虚拟屏仍提示缺少驱动', async t => {
  const { mgr, switches } = await virtualFixture(t, {
    config: { withVirtualScreen: true },
    replies: { probe: { ok: true, displays: [], virtualDisplay: { installed: false } } },
  });
  const result = await mgr.admin('enable');
  assert.equal(result.active, true);
  assert.equal(result.virtualScreenActive, false);
  assert.equal(result.config.withVirtualScreen, true);
  await assert.rejects(mgr.admin('startVirtualScreen'), /未检测到.*驱动/);
  assert.equal(switches().length, 0);
});

test('explicit blackout overrides virtual preference and rejects conflicting requests', async t => {
  const { mgr, switches, watchers } = await virtualFixture(t, { config: { withVirtualScreen: true } });
  for (const values of [{ enableLowPower: true }, { enableLowPower: true, withVirtualScreen: false }]) {
    validateLowPowerManagement({ op: 'startBlackout', ...values });
    const s = await mgr.admin('startBlackout', values);
    assert.equal(s.blackoutRunning, true);
    assert.equal(s.virtualScreenActive, false);
  }
  assert.throws(() => validateLowPowerManagement({ op: 'startBlackout', withVirtualScreen: true }));
  await assert.rejects(mgr.admin('startBlackout', { withVirtualScreen: true }));
  assert.equal(switches().length, 0);
  assert.equal(watchers().length, 0);
});

test('watcher exit after ready triggers physical recovery', async t => {
  const { mgr, sys, watchers } = await virtualFixture(t);
  await mgr.startVirtualScreen();
  watchers()[0].proc.kill();
  const s = await mgr.status();
  assert.equal(s.virtualScreenActive, false);
  assert.equal(sys.getVirtualMode(), 'hidden');
});

test('failed hotkey recovery replaces the consumed watcher and accepts another wake', async t => {
  const failures = { 'switch-physical-only': 'busy' };
  const { mgr, watchers } = await virtualFixture(t, { failures });
  const original = await mgr.startVirtualScreen();
  watchers()[0].proc.stdout.emit('data', '{"event":"hotkey"}\n');
  const failed = await mgr.status();
  assert.equal(failed.restoreFailed, true);
  assert.deepEqual(failed.savedPhysicalTargets, original.savedPhysicalTargets);
  assert.equal(watchers().length, 2);
  assert.equal(failed.virtualWatchRunning, true);
  delete failures['switch-physical-only'];
  watchers()[1].proc.stdout.emit('data', '{"event":"hotkey"}\n');
  assert.equal((await mgr.status()).virtualScreenActive, false);
});

test('failed trial renewal keeps original watcher alive and expired config save restores', async t => {
  let time = Date.now();
  let count = 0;
  const { mgr, sys, watchers, switches } = await virtualFixture(t, {
    now: () => new Date(time),
    watch(proc) {
      const ok = ++count === 1;
      queueMicrotask(() => proc.stdout.emit('data', JSON.stringify({ event: 'ready', ok }) + '\n'));
    },
  });
  const trial = await mgr.startVirtualScreen({ testSeconds: 15 });
  time += 14500;
  await assert.rejects(mgr.onConfigUpdated());
  assert.equal(watchers()[1].args.at(-1), '1');
  assert.equal(watchers()[1].proc.killed, true);
  assert.equal(watchers()[0].proc.killed, false);
  assert.equal(mgr.snapshot().virtualTestUntil, trial.virtualTestUntil);
  time += 500;
  const s = await mgr.onConfigUpdated();
  assert.equal(s.virtualScreenActive, false);
  assert.equal(sys.getActiveGuid(), sys.balancedGuid);
  assert.equal(switches().length, 1);
  assert.equal(watchers().length, 2);
});

test('switch waits for a complete ready line and persisted layout', async t => {
  const pending = Promise.withResolvers();
  const { mgr, switches, dir } = await virtualFixture(t, {
    watchReadyTimeoutMs: 3000,
    watch(proc) {
      pending.resolve(proc);
    },
  });
  const entering = mgr.startVirtualScreen();
  const proc = await pending.promise;
  proc.stdout.emit('data', '{"event":"ready","ok":true}');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(switches().length, 0);
  const saved = JSON.parse(await readFile(path.join(dir, 'low-power-state.json'), 'utf8'));
  assert.equal(saved.savedPhysicalTargets.length, 2);
  proc.stdout.emit('data', '\n');
  await entering;
  assert.equal(switches().length, 1);
});

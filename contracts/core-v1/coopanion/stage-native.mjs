import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { patchReplyOrigin } from './reply-origin.mjs';
import { patchRecoveryLoop } from './recovery-loop.mjs';

const [source, destination] = process.argv.slice(2);
assert.ok(source && destination, 'Supply the original Coopanion app directory and a new staging directory');
const app = resolve(source);
const target = resolve(destination);
assert.notEqual(app, target);
const pkg = JSON.parse(readFileSync(join(app, 'package.json'), 'utf8'));
assert.ok(['0.2.20','0.2.21'].includes(pkg.version), 'Coopanion version is not verified for the sharing patch');
const bytes = readFileSync(join(app, 'core', 'companion.ts'));
assert.equal(createHash('sha256').update(bytes).digest('hex'),
  '9d9f4a4f435fad2ad3ac07f53e1074b5a99c652aa189c70e6c66f9f1045a8816');
let code = bytes.toString('utf8');
function replace(from, to) {
  assert.equal(code.split(from).length, 2, 'Unexpected Coopanion assembly layout: ' + from);
  code = code.replace(from, to);
}
replace("import { coopanionPersona, type CoopanionPersona } from './persona.ts';",
  "import { coopanionPersona, type CoopanionPersona } from './persona.ts';\nimport { SharedYuyu, sharedYuyuConnection } from './yuyu-native.ts';");
replace('  const home = deploymentRoot();',
  "  const home = deploymentRoot();\n  const sharedConnection = sharedYuyuConnection(home);\n  const shared = sharedConnection ? new SharedYuyu(sharedConnection) : null;");
replace('      const persona = new base.Persona({',
  `      const Persona = shared ? class extends base.Persona {
        override attach(api: Parameters<CoopanionPersona['attach']>[0]): void {
          super.attach(api);
          shared!.attach(api);
        }
        override async systemSegments(ctx: Parameters<CoopanionPersona['systemSegments']>[0]) {
          return shared!.segments(await super.systemSegments(ctx));
        }
        override onDelivery(ctx: Parameters<CoopanionPersona['onDelivery']>[0]) {
          super.onDelivery(ctx);
          return shared!.deliver(ctx.events);
        }
        protected override tools() { return []; }
        override webUi(): ReturnType<CoopanionPersona['webUi']> { return {}; }
        override onOpening(): void {}
        override onBatchEnd(): void { shared!.finishBatch(); }
        override async onHandoff(): Promise<{tail: []}> { return {tail: []}; }
      } : base.Persona;
      const persona = new Persona({`);
replace('      persona.snapshot(APP_VERSION);', '      if (!shared) persona.snapshot(APP_VERSION);');
replace('onStart: () => persona.startRhythm(),',
  'onStart: ({core}) => { shared?.start(core, loaded.dataDir); persona.startRhythm(); },');
replace('onStop: () => persona.stopRhythm(),', 'onStop: () => { shared?.stop(); persona.stopRhythm(); },');
replace('  bus = bot.core.bus;', '  shared?.intercept(bot.core);\n  bus = bot.core.bus;');
const loop = join(app, 'build', 'cortico', 'src', 'core', 'loop.ts');
const recoveryLoop = patchRecoveryLoop(readFileSync(loop, 'utf8'));
const world = join(app, 'node_modules', 'cortico-world-desktop-pet', 'src', 'world.ts');
const desktopWorld = existsSync(world) ? patchReplyOrigin(readFileSync(world, 'utf8')) : null;
mkdirSync(target);
writeFileSync(join(target, 'companion.ts'), code, {flag: 'wx'});
copyFileSync(new URL('./native-persona.ts', import.meta.url), join(target, 'yuyu-native.ts'));
writeFileSync(join(target, 'loop.ts'), recoveryLoop, {flag:'wx'});
if (desktopWorld) writeFileSync(join(target, 'desktop-pet-world.ts'), desktopWorld, {flag:'wx'});

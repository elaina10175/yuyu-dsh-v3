import { createHash, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { CoreTurns } from '../../core/turns.js';
import { startCoreApi } from '../../core/api.js';
import { isCoreId } from '../../core/protocol.js';
import { createDesktopGenerator } from './generate.js';
import { createDesktopMemorySources } from './memory-sources.js';
import { createNativeContext } from './native-context.js';

const capabilities = Object.freeze(['event:user.text', 'event:user.transcript', 'turn:cancel', 'reply:read', 'receipt:write',
  'persona:read', 'context:read', 'memory:command']);
const digest = value => createHash('sha256').update(value).digest();

export async function openDesktop(ctx, workspace, core, {
  dataDir, configDir, wechatState, getWechatConfig = () => null, verifyWechatSources, generate,
}) {
  const dir = path.join(configDir, 'coopanion');
  let config;
  try { config = JSON.parse((await readFile(path.join(dir, 'registration.json'), 'utf8')).replace(/^\uFEFF/u, '')); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  if (!isCoreId(config?.accountId) || !isCoreId(config.epoch) || !core.identity) {
    throw new Error('桌宠登记需要有效安装标识和已启用的羽羽记忆库');
  }
  const token = (await readFile(path.join(dir, 'adapter.token'), 'utf8')).trim();
  if (!/^[a-f0-9]{64}$/u.test(token)) throw new Error('桌宠凭据无效，请重新生成本机登记');
  const secret = digest(token);
  core.identity.registerCoopanion(config);
  const memorySources = createDesktopMemorySources({
    core, ledgerFile: path.join(dataDir, 'host.sqlite'), transportFile: path.join(dataDir, 'transport.sqlite'),
    getConfig: getWechatConfig, verify: verifyWechatSources,
  });
  generate ??= createDesktopGenerator(ctx, workspace, core, memorySources);
  const currentIdentity = () => {
    const destination = core.identity.coopanion(config);
    return {
      channel: 'coopanion', accountId: config.accountId, epoch: config.epoch,
      conversationId: 'desktop-private', principalId: core.identity.principal(destination),
      capabilities:core.dialogue?[...capabilities,'memory:dialogue']:capabilities,
    };
  };
  const snapshot = () => {
    const persona = core.persona.snapshot('desktop-private');
    return {
      characterId: 'yuyu', scene: 'desktop-private', personaRevision: persona.revision,
      styleRevision: digest(JSON.stringify(persona.style ?? {})).toString('hex'),
      policyRevision: core.policy.revision, degraded: persona.degraded, context: { persona },
    };
  };
  let api;
  let paused = false;
  let suspended = false;
  let commandInProgress = null;
  const accepting = () => !paused && !suspended;
  const native = createNativeContext({core,memorySources,snapshot,currentIdentity,accepting});
  const turns = new CoreTurns({
    file: path.join(dataDir, 'core-turns.sqlite'), snapshot,
    checkSources: memorySources.check,
    generate: input => {
      const signal = AbortSignal.any([input.signal, AbortSignal.timeout(90_000)]);
      const destination = core.identity.coopanion(input.identity);
      commandInProgress = input.turnId;
      try {
        const command = core.policy.desktopCommand({ destination, event: input.event });
        if (command) {
          input.snapshot.policyRevision = core.policy.revision;
          return { text: command.text, privateCommand: true, presentation: { expression: 'neutral', speak: true } };
        }
      } finally { commandInProgress = null; }
      return generate({ ...input, signal, recent: turns.recent?.({
        identity: input.identity, turnId: input.turnId, policyRevision: input.snapshot.policyRevision,
      }) ?? [] });
    },
    authorize: ({ identity, snapshot }) => {
      const current = currentIdentity();
      return !paused && !suspended && current.epoch === identity.epoch && current.principalId === identity.principalId
        && snapshot.policyRevision === core.policy.revision;
    },
  });
  try {
    api = await startCoreApi({
      turns, snapshot, native, accepting, discoveryFile: path.join(dir, 'discovery.json'),
      authenticate: candidate => timingSafeEqual(secret, digest(candidate)) ? currentIdentity() : null,
      health: () => {
        const state = core.persona.status();
        const personaReady = Boolean(state.native?.initialized || state.remote?.initialized);
        return {
          protocolVersion: 1, state: paused||suspended ? 'paused' : !personaReady || state.native?.error || state.last.error ? 'degraded' : 'ready',
          personaRevision: state.native && !state.native.initialized ? null :
            core.persona.revisionFor('desktop-private',{mode:'full'}),
          memorySchema: Number(core.store.meta('schema_version')??0),
          adapters: { wechat: wechatState(), coopanion: paused||suspended ? 'paused' : 'connected' },
        };
      },
    });
    turns.wake(currentIdentity());
  } catch (error) {
    try { await api?.close(); } finally { await turns.close(); }
    throw error;
  }
  return {
    config,
    invalidate() {
      native.invalidate();
      turns.invalidate(turn => turn.turnId !== commandInProgress && Boolean(turn.snapshot));
    },
    setPaused(value) {
      paused = value;
      if (paused) {
        native.invalidate();
        turns.invalidate(() => true);
      }
    },
    async suspend() {
      suspended=true;
      native.invalidate();
      turns.invalidate(()=>true);
      await turns.whenIdle();
    },
    resumeAfterBackup() { suspended=false; },
    status() {
      const lastSeenAt = api.lastSeenAt;
      return { state: paused ? 'paused' : lastSeenAt && Date.now()-lastSeenAt < 15_000 ? 'connected' : 'waiting',
        lastSeenAt, turns: turns.status() };
    },
    async close() {
      paused = true;
      try { await api.close(); } finally { await turns.close(); }
    },
  };
}

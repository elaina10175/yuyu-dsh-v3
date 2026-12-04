import { copyFileSync, constants, existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import type { Core } from 'cortico/core/core.ts';
import type { CoreApi, CoreConfig, EventEnvelope, PrefixSegment } from 'cortico/core/types.ts';
import type { GenerateOptions, ResponseClient } from 'cortico/core/generation.ts';
import { inputItem, message, type ContextRecord } from 'cortico/protocol/open-responses/context.ts';

type Connection = { discoveryFile: string; tokenFile: string; epoch: string };
type Context = { contextId: string; personaText: string; memoryText: string; hasMemory: boolean; personaRevision: string; policyRevision: string };
type DialogueEntry = {cursor:number;kind:'withdraw';target:number} |
  {cursor:number;kind:'user'|'assistant';occurredAt:string;text:string;replyTo?:number};
const note = 'Use the shared Yuyu persona supplied with the current model request. Shared memory is reference data with its own permissions. For an explicit remember, correct or forget request, report the shared service receipt. Do not infer that a failed request was saved.';
const deliveryKey = 'yuyu.shared.deliveredCursors';

function checkpointDeliveries(core: Core<CoreConfig>, records: readonly ContextRecord[]): number[] {
  const { persona, lastDeliveredCursor } = core.state.data;
  const latest = core.store.latestCursor();
  const outstanding = (id: unknown): id is number =>
    typeof id === 'number' && Number.isSafeInteger(id) && id > lastDeliveredCursor && id <= latest;
  const prior = persona[deliveryKey];
  const cursors = new Set<number>(Array.isArray(prior) ? prior.filter(outstanding) : []);
  for (const {context} of records) {
    for (const ref of context.frame?.events ?? []) {
      if (outstanding(ref.cursor)) cursors.add(ref.cursor);
    }
  }
  const next = [...cursors].sort((a, b) => a - b);
  if (next.length || prior !== undefined) {
    if (next.length) persona[deliveryKey] = next;
    else delete persona[deliveryKey];
    // Retry the durable write even if a preceding save failed after mutating state.
    core.state.save();
  }
  return next;
}

function resetSession(core: Core<CoreConfig>, dataDir: string, savePrevious: boolean): void {
  const marker = join(dataDir, 'yuyu-shared-session.v1');
  const session = join(dataDir, 'session-main.jsonl');
  const saved = join(dataDir, 'session-main.before-yuyu.jsonl');
  if (existsSync(session)) {
    if (savePrevious && !existsSync(saved)) copyFileSync(session, saved, constants.COPYFILE_EXCL);
    const empty = join(dataDir, 'session-main.yuyu-pending');
    writeFileSync(empty, '');
    renameSync(empty, session);
  }
  if (savePrevious) {
    // This cutover must not treat an already rendered or queued old event as a new prompt.
    core.state.data.lastDeliveredCursor = Math.max(core.state.data.lastDeliveredCursor, core.store.latestCursor());
    core.state.save();
    writeFileSync(marker, '1\n', {flag:'wx'});
  }
}

export function sharedYuyuConnection(home: string): Connection | null {
  let raw;
  try { raw = JSON.parse(readFileSync(join(home, 'yuyu-shared.json'), 'utf8').replace(/^\uFEFF/u, '')); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  if (typeof raw?.discoveryFile !== 'string' || !isAbsolute(raw.discoveryFile) ||
      typeof raw.tokenFile !== 'string' || !isAbsolute(raw.tokenFile) ||
      typeof raw.epoch !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/u.test(raw.epoch)) {
    throw new Error('Invalid local Yuyu shared persona registration');
  }
  return raw;
}

export class SharedYuyu {
  private readonly connection: Connection;
  private query = '';
  private receipt = '';
  private usedMemory = false;
  private handoffPending = false;
  private bridge?: CoreApi;
  private heartbeat?: ReturnType<typeof setInterval>;
  private dataDir?: string;
  private detachDeliveryCheckpoint?: () => void;
  private activeContexts = new Set<string>();
  private lastCheckedPersona = '';
  private lastCheckedPolicy = '';
  private syncingDialogue = false;

  constructor(connection: Connection) {
    this.connection = connection;
  }

  private async call<T>(route: string, body?: object, signal?: AbortSignal): Promise<T> {
    const { endpoint, protocolVersion } = JSON.parse(readFileSync(this.connection.discoveryFile, 'utf8'));
    const token = readFileSync(this.connection.tokenFile, 'utf8').trim();
    if (protocolVersion !== 1 || typeof endpoint !== 'string' || !/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/u.test(endpoint) ||
        !/^[a-f0-9]{64}$/u.test(token)) throw new Error('Invalid Yuyu Core discovery');
    const timeout = AbortSignal.timeout(5500);
    const response = await fetch(endpoint + route, {
      method: body ? 'POST' : 'GET',
      headers: { authorization: 'Bearer ' + token, ...(body ? {'content-type': 'application/json'} : {}) },
      body: body ? JSON.stringify(body) : undefined, redirect: 'error',
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (!response.ok) throw new Error('Yuyu shared context unavailable (HTTP ' + response.status + ')');
    return await response.json() as T;
  }

  attach(api: CoreApi): void { this.bridge = api; }

  start(core: Core<CoreConfig>, dataDir: string): void {
    this.dataDir = dataDir;
    const first = !existsSync(join(dataDir, 'yuyu-shared-session.v1'));
    const pendingReset = first ||
      existsSync(join(dataDir, 'yuyu-shared-memory.pending')) ||
      existsSync(join(dataDir, 'yuyu-shared-handoff.pending'));
    if (!first) {
      // The host normally loads the session after this hook. Recover its delivery
      // metadata before replacing it, including on the first boot of an upgrade.
      if (pendingReset) core.session.load();
      const delivered = checkpointDeliveries(core, pendingReset ? core.session.records : []);
      if (delivered.length) core.loop.restoreSessionDeliveries(delivered);
    }
    if (pendingReset) {
      resetSession(core, dataDir, first);
      rmSync(join(dataDir, 'yuyu-shared-policy.v1'), {force:true});
    }
    rmSync(join(dataDir, 'yuyu-shared-memory.pending'), {force:true});
    rmSync(join(dataDir, 'yuyu-shared-handoff.pending'), {force:true});
    this.activeContexts.clear();
    this.handoffPending = false;
    const policyMarker = this.policyFile();
    this.lastCheckedPolicy = policyMarker && existsSync(policyMarker) ? readFileSync(policyMarker, 'utf8').trim() : '';
    this.usedMemory = Boolean(this.lastCheckedPolicy);
    // A live handoff also replaces the session. Persist only delivery IDs before
    // the replace, so a failed checkpoint leaves the old session recoverable.
    this.detachDeliveryCheckpoint?.();
    const session = core.session;
    const reset = session.reset;
    const checkpointedReset: typeof reset = records => {
      checkpointDeliveries(core, session.records);
      reset.call(session, records);
    };
    session.reset = checkpointedReset;
    this.detachDeliveryCheckpoint = () => {
      if (session.reset === checkpointedReset) session.reset = reset;
    };
    core.session.onReset(records => {
      if (records.every(({item}) => item.type === 'message' && item.role === 'system')) this.clearBatchMemory();
    });
    const poll = () => {
      void this.call<{state: string; personaRevision: string}>('/v1/health').then(async status => {
        if (status.state === 'ready') void this.syncDialogue(core, dataDir);
        if (!this.usedMemory && !this.handoffPending) return;
        if (this.handoffPending || status.state !== 'ready') {
          this.bridge?.requestContextHandoff();
          return;
        }
        if (this.lastCheckedPersona && status.personaRevision !== this.lastCheckedPersona) {
          this.markHandoffPending();
          this.bridge?.requestContextHandoff();
          return;
        }
        if (this.lastCheckedPolicy) {
          const snap = await this.call<{policyRevision?: string}>('/v1/persona/snapshot');
          if (snap.policyRevision && snap.policyRevision !== this.lastCheckedPolicy) {
            this.markHandoffPending();
            this.bridge?.requestContextHandoff();
          }
        }
      }).catch(() => {
        if (this.usedMemory || this.handoffPending) this.bridge?.requestContextHandoff();
      });
    };
    poll();
    this.heartbeat = setInterval(poll, 5000);
    this.heartbeat.unref();
  }

  stop(): void {
    clearInterval(this.heartbeat);
    this.detachDeliveryCheckpoint?.();
    this.detachDeliveryCheckpoint = undefined;
  }

  private async syncDialogue(core: Core<CoreConfig>, dataDir: string): Promise<void> {
    if (this.syncingDialogue) return;
    this.syncingDialogue = true;
    const file = join(dataDir, 'yuyu-dialogue-cursor.' + this.connection.epoch + '.json');
    try {
      let cursor = 0;
      if (existsSync(file)) {
        const saved = JSON.parse(readFileSync(file, 'utf8'));
        if (!Number.isSafeInteger(saved) || saved < 0) throw new Error('Invalid dialogue cursor');
        cursor = saved;
      }
      const through = Math.min(core.store.latestCursor(), cursor + 400);
      if (through <= cursor) return;
      const events = core.store.range({source:'desktop-pet',fromCursor:cursor+1,toCursor:through});
      const items = events.flatMap<DialogueEntry>(event => {
        const meta = event.meta ?? {};
        if (event.type === 'desktop-pet.self' && meta.kind === 'withdrawn' && typeof meta.cursor==='number'&&Number.isSafeInteger(meta.cursor)) {
          return [{cursor:event.cursor,kind:'withdraw',target:meta.cursor}];
        }
        const user = event.origin === 'external' &&
          ['desktop-pet.message','desktop-pet.speech','desktop-pet.answer'].includes(event.type) && meta.dismissed!==true;
        let text = user ? meta.text : null;
        if (event.type === 'desktop-pet.self' && meta.kind === 'say' && Array.isArray(meta.beats)) {
          text = meta.beats.map(beat => typeof beat?.text==='string'?beat.text:'').filter(Boolean).join('\n');
        } else if (event.type === 'desktop-pet.self' && meta.kind === 'ask') text=meta.question;
        if (typeof text !== 'string' || !text.trim()) return [];
        const replyTo = !user && typeof meta.replyTo === 'number' && Number.isSafeInteger(meta.replyTo) &&
          meta.replyTo > 0 && meta.replyTo < event.cursor ? meta.replyTo : undefined;
        return [{cursor:event.cursor,occurredAt:new Date(event.ts).toISOString(),kind:user?'user':'assistant',
          text:Array.from(text).slice(0,4000).join(''),...(replyTo === undefined ? {} : {replyTo})}];
      });
      for (let start=0;start<items.length;start+=4) {
        const batch=items.slice(start,start+4);
        const result=await this.call<{through:number}>('/v1/native/memory/dialogue',{epoch:this.connection.epoch,items:batch});
        if(result.through!==batch.at(-1)?.cursor)throw new Error('Incomplete dialogue acknowledgement');
      }
      const temporary=file+'.pending';
      writeFileSync(temporary,JSON.stringify(through));
      renameSync(temporary,file);
    } catch {
      // The original event store remains durable. Retry from the previous acknowledgement.
    } finally { this.syncingDialogue=false; }
  }

  private policyFile(): string | null {
    return this.dataDir ? join(this.dataDir, 'yuyu-shared-policy.v1') : null;
  }

  private handoffPendingFile(): string | null {
    return this.dataDir ? join(this.dataDir, 'yuyu-shared-handoff.pending') : null;
  }

  private markHandoffPending(): void {
    this.handoffPending = true;
    const file = this.handoffPendingFile();
    if (file && !existsSync(file)) writeFileSync(file, '1\n');
  }

  private markMemory(policyRevision?: string): void {
    this.usedMemory = true;
    if (policyRevision) {
      this.lastCheckedPolicy = policyRevision;
      const file = this.policyFile();
      if (file) writeFileSync(file, policyRevision + '\n');
    }
  }

  private clearBatchMemory(): void {
    if (this.dataDir) {
      rmSync(join(this.dataDir, 'yuyu-shared-memory.pending'), {force:true});
      rmSync(join(this.dataDir, 'yuyu-shared-handoff.pending'), {force:true});
      rmSync(join(this.dataDir, 'yuyu-shared-policy.v1'), {force:true});
    }
    this.usedMemory = false;
    this.handoffPending = false;
    this.lastCheckedPolicy = '';
    this.activeContexts.clear();
  }

  segments(segments: PrefixSegment[]): PrefixSegment[] {
    return [{title: 'Yuyu shared persona', text: note},
      ...segments.filter(s => s.title.startsWith('ENVIRONMENT'))];
  }

  async deliver(events: EventEnvelope[]): Promise<void> {
    for (const event of events) {
      const direct = event.source === 'desktop-pet' && event.origin === 'external' &&
        (event.type === 'desktop-pet.message' || event.type === 'desktop-pet.speech');
      if (!direct || typeof event.meta?.text !== 'string') continue;
      const text = Array.from(event.meta.text.trim()).slice(0, 4000).join('');
      if (!text) continue;
      this.query = text;
      this.receipt = '';
      if (!/^(?:记住(?:并共享)?|更正|忘记)[:：]/u.test(text)) continue;
      this.query = '';
      this.markMemory();
      if (/^(?:更正|忘记)[:：]/u.test(text)) this.markHandoffPending();
      try {
        const result = await this.call<{handled: boolean; text?: string}>('/v1/native/memory/command', {
          protocolVersion: 1, eventId: 'native-desktop:' + event.cursor,
          epoch: this.connection.epoch, channel: 'coopanion', conversationId: 'desktop-private',
          type: event.type === 'desktop-pet.speech' ? 'user.transcript' : 'user.text',
          occurredAt: event.ts, payload: {text},
        });
        this.receipt = result.handled && typeof result.text === 'string' ? result.text : '记忆指令格式无效。';
      } catch {
        this.receipt = '暂时无法确认这条记忆指令是否已处理，请检查羽羽 Core 的记忆状态。';
      }
    }
  }

  finishBatch(): void {
    this.query = '';
    this.receipt = '';
    this.activeContexts.clear();
  }

  intercept(core: Core<CoreConfig>): void {
    const client = core.llm;
    const respond = client.respond.bind(client);
    client.respond = this.wrap(respond);
    if (client.bind) {
      const bind = client.bind.bind(client);
      client.bind = () => {
        const bound = bind();
        return {respond: this.wrap(bound.respond.bind(bound))};
      };
    }
  }

  private wrap(respond: ResponseClient['respond']): ResponseClient['respond'] {
    return async (request, options) => {
      if (!options?.context || options.diagnostic) return respond(request, options);
      const signal = options.signal;
      const recall = options.role === 'main' ? this.query : '';
      const check = (contextId: string) => this.call('/v1/native/context/check', {contextId}, signal);
      for (const id of this.activeContexts) await check(id);
      const context = await this.call<Context>('/v1/native/context', {query: recall}, signal);
      if (typeof context.personaText !== 'string' || !context.personaText.trim() ||
          typeof context.memoryText !== 'string' || typeof context.contextId !== 'string') throw new Error('Invalid Yuyu context');
      await check(context.contextId);
      signal?.throwIfAborted();
      const policyChanged = Boolean(this.usedMemory && this.lastCheckedPolicy && context.policyRevision &&
        context.policyRevision !== this.lastCheckedPolicy);
      const needsCleanup = this.handoffPending || policyChanged;
      this.lastCheckedPersona = context.personaRevision;
      if (needsCleanup) {
        this.markHandoffPending();
        if (context.hasMemory) {
          this.usedMemory = true;
          this.activeContexts.add(context.contextId);
        }
      } else if (context.hasMemory) {
        this.markMemory(context.policyRevision);
        this.activeContexts.add(context.contextId);
      }
      const prefix = [message('system', context.personaText)];
      const memory = [context.memoryText, options.role === 'main' && this.receipt].filter(Boolean).join('\n');
      const rawBase = [...options.context];
      let boundary = 0;
      for (const {item} of rawBase) {
        if (item.type !== 'message' || item.role !== 'system') break;
        boundary++;
      }
      // 平时保留桌宠完整短期上下文，仅在权限版本/撤回状态变更时清除历史，防止旧撤回信息继续留在对话里。
      let tail = rawBase.slice(boundary);
      if (needsCleanup) {
        const isUserMsg = (entry: (typeof rawBase)[number] | undefined) =>
          entry?.item?.type === 'message' && entry.item.role === 'user';
        let idx = tail.length - 1;
        while (idx >= 0 && !isUserMsg(tail[idx])) idx--;
        let keepFrom = tail.length;
        if (idx >= 0) {
          while (idx > 0 && isUserMsg(tail[idx - 1])) idx--;
          keepFrom = idx;
        }
        tail = tail.slice(keepFrom);
      }
      const base = [...rawBase.slice(0, boundary), ...tail];
      const reference = memory ? [message('user', '<shared-memory-reference>\n' + memory + '\n</shared-memory-reference>')] : [];
      const outbound = [...prefix, ...base.slice(0, boundary), ...reference, ...base.slice(boundary)];
      const frames: Parameters<NonNullable<GenerateOptions['onEvent']>>[0][] = [];
      const onEvent = options.onEvent;
      const guarded = Boolean(onEvent);
      let result;
      try {
        result = await respond({...request, input: outbound.map(inputItem)}, {
          ...options, context: outbound,
          onEvent: guarded ? event => {
            if (frames.length >= 24_000) throw new Error('Yuyu generation exceeded its presentation buffer');
            frames.push(event);
          } : onEvent,
        });
        for (const id of this.activeContexts) {
          if (id !== context.contextId) await check(id);
        }
        await check(context.contextId);
        signal?.throwIfAborted();
      } catch (error) {
        if (needsCleanup) this.bridge?.requestContextHandoff();
        throw error;
      }
      for (const frame of frames) onEvent?.(frame);
      if (needsCleanup) this.bridge?.requestContextHandoff();
      return result;
    };
  }
}

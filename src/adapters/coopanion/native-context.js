import { createHash, randomUUID } from 'node:crypto';
import { CoreRequestError, publicSnapshot } from '../../core/protocol.js';
import { parseMemoryCommand } from '../../core/policy.js';
import { formatRecentCrossChannel } from '../../memory/cross-channel.js';
import { renderPersonCards } from '../../memory/person-card.js';

const maxContexts = 64;
const ttl = 120_000;
const stale = () => new CoreRequestError(409, 'core.context-stale', '羽羽共享上下文已变更', '请重新读取人设和记忆');
const scope = identity => JSON.stringify([identity.accountId, identity.epoch, identity.principalId, identity.conversationId]);

export function createNativeContext({ core, memorySources, snapshot, currentIdentity, accepting, now = Date.now }) {
  const contexts = new Map();
  const recallDiary = () => {
    try { return core.diary?.recentRecall({ book: 'private', now: now() })?.text ?? ''; }
    catch { return ''; }
  };
  const journal = core.identity.db;
  journal.exec(`CREATE TABLE IF NOT EXISTS core_native_commands (
    scope TEXT NOT NULL, event_id TEXT NOT NULL, digest TEXT NOT NULL, result TEXT,
    PRIMARY KEY(scope,event_id)
  )`);
  const commands = journal.prepare('SELECT digest,result FROM core_native_commands WHERE scope=? AND event_id=?');
  const claim = journal.prepare('INSERT INTO core_native_commands(scope,event_id,digest) VALUES (?,?,?)');
  const complete = journal.prepare('UPDATE core_native_commands SET result=? WHERE scope=? AND event_id=?');
  const release = journal.prepare('DELETE FROM core_native_commands WHERE scope=? AND event_id=? AND digest=? AND result IS NULL');
  const pendingResults = new Map();
  const evidenceEventIdFor = (destination, event) =>
    'coopanion:' + JSON.stringify([destination.accountId, destination.epoch, event.eventId]);
  const hasCommittedFact = (destination, event) => Boolean(
    core.store.db.prepare('SELECT 1 FROM facts WHERE event_id=? LIMIT 1').get(evidenceEventIdFor(destination, event))
  );
  const recoverCommitted = (destination, event, parsed) => {
    const existing = core.store.db.prepare('SELECT id,created_at FROM facts WHERE event_id=? ORDER BY created_at DESC LIMIT 1')
      .get(evidenceEventIdFor(destination, event));
    if (!existing) return null;
    if (parsed.kind === 'remember') {
      const shared = parsed.share && core.policy.shareOwnerFact(destination, existing.id);
      return shared ? '已记住，已允许主人跨端使用。' :
        parsed.share ? '已记住，仅在当前桌宠会话使用。' : '已记住。';
    }
    if (parsed.kind === 'correct') {
      const leftovers = core.policy.matchingFacts(destination, parsed.text)
        .filter(row => row.id !== existing.id && row.created_at <= existing.created_at);
      for (const duplicate of leftovers) core.store.adminRevoke(duplicate.id, 'corrected');
      return '已更正这条记忆。';
    }
    return null;
  };

  function personCard(destination,sourceIds,revocationIds) {
    let personCardText = '';
    const owner = destination.chatType === 'desktop' && destination.chatId === 'desktop-private' &&
      core.identity.principal(destination) === 'person:owner';
    if ((core.growth || core.store?.personDossiers) && owner) {
      personCardText = renderPersonCards({
        store: core.store,
        growth: core.growth,
        policy: core.policy,
        destination,
        scope: destination.scope,
        targets: [destination.subjectId],sourceIds,revocationIds,
        maxChars: 360,
        nameOf: () => '主人',
      });
    }
    return { owner, personCardText };
  }

  function assertCurrent(identity, revision, signal) {
    signal.throwIfAborted();
    if (!accepting() || scope(identity) !== scope(currentIdentity()) || revision !== core.policy.revision) throw stale();
  }

  return {
    invalidate() { contexts.clear(); },
    async prepare({query}, identity, signal) {
      const destination = core.identity.coopanion(identity);
      const revision = core.policy.revision;
      assertCurrent(identity, revision, signal);
      const character = snapshot();
      let memory = {text: '', bridgeText: '', references: []};
      const excluded=new Set();
      const {owner,personCardText}=personCard(destination,excluded,excluded);
      if (query.trim()) {
        const bridge = core.retrieval.recentCrossChannel?.(destination) ?? { items: [], text: '' };
        for(const item of bridge.items??[])for(const id of [item.sourceEventId,...item.sourceEventIds??[]])excluded.add(id);
        const recalled = await core.retrieval.recall({sessionId:'native-desktop:' + identity.accountId, query, destination, signal,excludeEventIds:excluded});
        memory = await memorySources.prepare(recalled, destination, signal, {
          bridgeItems: bridge.items,
          renderBridge: items => formatRecentCrossChannel(items, { maxChars: 420 }),
        });
      }
      assertCurrent(identity, revision, signal);
      const diaryText = owner ? recallDiary() : '';
      const contextId = randomUUID();
      const expiresAt = now() + ttl;
      for (const [id, item] of contexts) if (item.expiresAt <= now()) contexts.delete(id);
      contexts.set(contextId, {
        owner: scope(identity), revision, personaRevision: character.personaRevision, expiresAt, refs: memory.references, diaryText, personCardText,
      });
      if (contexts.size > maxContexts) contexts.delete(contexts.keys().next().value);
      const memoryText = [memory.text, personCardText, memory.bridgeText, diaryText].filter(Boolean).join('\n\n');
      return {
        ...publicSnapshot(character), contextId, expiresAt,
        personaText: character.context.persona.text, memoryText, hasMemory: memory.references.length > 0 || Boolean(personCardText || diaryText),
      };
    },
    async check({contextId}, identity, signal) {
      const item = contexts.get(contextId);
      if (!item || item.owner !== scope(identity) || item.expiresAt <= now()) throw stale();
      assertCurrent(identity, item.revision, signal);
      if (item.personaRevision !== snapshot().personaRevision ||
          item.diaryText && item.diaryText !== recallDiary() ||
          !await memorySources.checkContext(item.refs, identity, signal)) throw stale();
      assertCurrent(identity, item.revision, signal);
      if (item.personCardText !== personCard(core.identity.coopanion(identity)).personCardText) throw stale();
      if (contexts.get(contextId) !== item || item.expiresAt <= now()) throw stale();
      return {ok:true};
    },
    dialogue({epoch,items},identity,signal){
      assertCurrent(identity,core.policy.revision,signal);
      if(!core.dialogue||epoch!==identity.epoch)throw new CoreRequestError(403,'core.forbidden','桌宠对话归档未经授权','请核对羽羽记忆与桌宠登记');
      let previous=-1;
      for(const item of items){
        if(item.cursor<=previous||(item.kind==='withdraw'&&item.target>=item.cursor)||
          (item.kind==='assistant'&&item.replyTo!==undefined&&item.replyTo>=item.cursor)){
          throw new CoreRequestError(400,'core.invalid-request','桌宠对话游标顺序无效','请核对桌宠对话归档版本');
        }
        previous=item.cursor;
      }
      core.dialogue.recordDesktop(core.identity.coopanion(identity),items);
      return {through:previous};
    },
    command(event, identity, signal) {
      assertCurrent(identity, core.policy.revision, signal);
      if (identity.epoch !== event.epoch || identity.conversationId !== event.conversationId) {
        throw new CoreRequestError(403, 'core.forbidden', '事件与桌宠登记不符', '请重新载入桌宠登记');
      }
      const parsed = parseMemoryCommand(event.payload.text);
      if (!parsed) return {handled:false};
      // Own the operation by installation and epoch even if the principal later changes.
      const operationScope = JSON.stringify([identity.accountId, identity.epoch]);
      const digest = createHash('sha256').update(JSON.stringify([scope(identity), event.type, event.payload.text])).digest('hex');
      const commandKey = `${operationScope}\0${event.eventId}`;
      const prior = commands.get(operationScope, event.eventId);
      if (prior) {
        if (prior.digest !== digest) {
          throw new CoreRequestError(409, 'core.memory-command-conflict', '此记忆指令已受理或内容冲突', '请检查记忆状态');
        }
        if (prior.result) return {handled:true, text:prior.result};
        // 若上一回因锁库或异常导致 result 仍为 NULL：优先复用本进程暂存或核验 store 已落盘结果，否则释放空占位允许重跑。
        const cached = pendingResults.get(commandKey);
        if (cached && cached.digest === digest) {
          complete.run(cached.text, operationScope, event.eventId);
          pendingResults.delete(commandKey);
          return {handled:true, text:cached.text};
        }
        const destination = core.identity.coopanion(identity);
        const recovered = recoverCommitted(destination, event, parsed);
        if (recovered) {
          complete.run(recovered, operationScope, event.eventId);
          return {handled:true, text:recovered};
        }
        release.run(operationScope, event.eventId, digest);
      }
      claim.run(operationScope, event.eventId, digest);
      const destination = core.identity.coopanion(identity);
      let result;
      try {
        result = core.policy.desktopCommand({destination,event});
      } catch (error) {
        let shouldRelease = false;
        try { shouldRelease = !hasCommittedFact(destination, event); } catch {}
        if (shouldRelease) {
          try { release.run(operationScope, event.eventId, digest); } catch {}
        }
        throw error;
      }
      pendingResults.set(commandKey, {digest, text: result.text});
      complete.run(result.text, operationScope, event.eventId);
      pendingResults.delete(commandKey);
      return {handled:true, text:result.text};
    },
  };
}

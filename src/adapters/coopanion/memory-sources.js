import { DatabaseSync } from 'node:sqlite';
import { maxSources, withWechatSourceReader } from '../wechat/memory-boundary.js';

export function createDesktopMemorySources({ core, ledgerFile, transportFile, getConfig, verify }) {
  const getFact = core.store.db.prepare('SELECT * FROM facts WHERE id=?');
  let getDialogue = null;

  function inspect(ref, destination) {
    if(core.retrieval.reference)return core.retrieval.reference(ref,destination);
    if (ref.kind === 'dialogue' && ref.sourceEventId) {
      if (core.policy.sourceIsRevoked(ref.sourceEventId) ||
          (ref.sourceEventIds ?? []).some(id => core.policy.sourceIsRevoked(id))) return null;
      const epoch = ref.epoch ?? destination.epoch;
      const originId = (ref.sourceEventIds ?? []).find(id => id !== ref.sourceEventId) ?? null;
      let originText = null;
      if (originId) {
        try {
          getDialogue ??= core.store.db.prepare('SELECT body FROM dialogue_messages WHERE channel=? AND account_id=? AND epoch=? AND event_id=?');
          const row = getDialogue.get(ref.platform, ref.accountId, epoch, originId);
          originText = typeof row?.body === 'string' ? row.body : null;
        } catch {
          originText = null;
        }
      }
      if (!core.policy.authorizeDialogueRead?.(destination, {
        platform: ref.platform, accountId: ref.accountId, epoch,
        chatId: ref.chatId, chatType: ref.chatType, subject: ref.subject,
        isSelf: ref.isSelf === true, text: ref.text, eventId: ref.sourceEventId,
        originId, originText,
      })) return null;
      const wxIds = [...new Set([ref.sourceEventId, ...(ref.sourceEventIds ?? [])].filter(id => id?.startsWith('wxdb:')))];
      return ref.platform === 'wechat' && !wxIds.length ? null : (wxIds.length <= maxSources ? wxIds : null);
    }
    const row = getFact.get(ref.id);
    if (!core.policy.authorizeMemoryRead(destination, row) ||
        row.record_revision !== ref.recordRevision || row.content_hash !== ref.contentHash) return null;
    let ids;
    try { ids = JSON.parse(row.source_event_ids); } catch { return null; }
    if (!Array.isArray(ids) || !ids.every(id => typeof id === 'string')) return null;
    const sourceIds = [...new Set([row.event_id, ...ids])];
    const wechatIds = sourceIds.filter(id => id?.startsWith('wxdb:'));
    // An explicit correction has its own admitted evidence, independent of the replaced value.
    if (row.platform === 'wechat' && !wechatIds.length &&
        !(row.source_kind === 'correction' && sourceIds.every(id => id?.startsWith('coopanion:')))) return null;
    return wechatIds.length <= maxSources ? wechatIds : null;
  }

  function collect(entries) {
    const config = getConfig();
    if (!config) return [];
    let db;
    try {
      db = new DatabaseSync(ledgerFile, { readOnly: true });
      return withWechatSourceReader(db, config, transportFile, source => entries
        .map(entry => ({ ...entry, proofs: entry.ids.map(source) }))
        .filter(entry => !entry.proofs.includes(null)));
    } catch {
      return [];
    } finally {
      db?.close();
    }
  }

  async function current(entries, signal) {
    const proofs = [...new Map(entries.flatMap(entry => entry.proofs)
      .map(proof => [proof.sourceEventId, proof])).values()];
    if (!proofs.length || proofs.length > maxSources) return false;
    const result = await verify(proofs, signal);
    if (signal?.aborted) return false;
    if (result.status === 'changed' && proofs.some(proof => proof.sourceEventId === result.sourceEventId)) {
      core.policy.revokeWechatSource(result.sourceEventId);
    }
    return result.status === 'valid';
  }

  return {
    async prepare(recalled, destination, signal, { bridgeItems = [], renderBridge = null } = {}) {
      const local = [];
      const borrowed = [];
      const classify = (item, kind) => {
        const ref = item.kind === 'dialogue' && !core.retrieval?.reference
          ? item
          : { id: item.id, recordRevision: item.recordRevision, contentHash: item.contentHash };
        const ids = inspect(ref, destination);
        if (!ids) return;
        if (ids.length) borrowed.push({ ref, ids, item, kind });
        else local.push({ ref, item, kind });
      };
      for (const item of recalled?.items ?? []) classify(item, 'recall');
      const seenIds = new Set((recalled?.items ?? []).map(item => item.id));
      for (const item of bridgeItems ?? []) {
        if (!seenIds.has(item.id)) classify(item, 'bridge');
      }
      const entries = borrowed.length ? collect(borrowed) : [];
      const verified = await current(entries, signal) ? entries : [];
      signal.throwIfAborted();
      const adoptedEntries = [...local, ...verified].filter(entry => inspect(entry.ref, destination));
      const adopted = new Set(adoptedEntries.filter(e => e.kind === 'recall').map(e => e.ref.id));
      const adoptedBridge = adoptedEntries.filter(e => e.kind === 'bridge').map(e => e.item);
      const bridgeText = typeof renderBridge === 'function' && adoptedBridge.length ? renderBridge(adoptedBridge) : '';
      return {
        text: core.retrieval.render({
          current: (recalled?.current ?? []).filter(item => adopted.has(item.id)),
          old: (recalled?.old ?? []).filter(item => adopted.has(item.id)),
        }),
        bridgeText,
        sourceFacts: verified.filter(e => e.kind === 'recall' && adopted.has(e.ref.id)).map(e => e.ref),
        references: adoptedEntries.map(e => e.ref),
      };
    },
    async checkContext(refs, identity, signal) {
      const destination = core.identity.coopanion(identity);
      const entries = refs.map(ref => ({ ref, ids: inspect(ref, destination) }));
      if (entries.some(entry => !entry.ids)) return false;
      const borrowed = entries.filter(entry => entry.ids.length);
      if (borrowed.length) {
        const resolved = collect(borrowed);
        if (resolved.length !== borrowed.length || !await current(resolved, signal)) return false;
      }
      return !signal.aborted && refs.every(ref => inspect(ref, destination) !== null);
    },
    async check(refs, identity, signal) {
      const destination = core.identity.coopanion(identity);
      const entries = refs.map(ref => ({ ref, ids: inspect(ref, destination) }));
      if (entries.some(entry => !entry.ids?.length)) return false;
      const resolved = collect(entries);
      return resolved.length === entries.length && await current(resolved, signal) &&
        refs.every(ref => inspect(ref, destination)?.length);
    },
  };
}

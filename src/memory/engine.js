import { mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { MemoryStore } from './store.js';
import { GrowthJournal } from './growth.js';
import { EmbeddingClient } from './embeddings.js';
import { MemoryRetrieval } from './retrieval.js';
import { MemoryIndexer } from './indexer.js';
import { IdentityService } from '../core/identity.js';
import { MemoryPolicy, normalizeMemorySharing } from '../core/policy.js';
import { DialogueArchive } from './dialogue.js';
import { createNarrativeRetrieval } from './narrative-retrieval.js';

const POLICY_STATE_KEY = 'wechat.sharing-policy';

function talkRank(mode) {
  if (mode === 'all') return 2;
  if (mode === 'private-sees-groups') return 1;
  return 0;
}

function effectiveTalkMode(talk, chatId = null) {
  if (chatId && talk?.perChat?.[chatId]?.mode !== undefined) return talk.perChat[chatId].mode;
  return talk?.perChat?.['*']?.mode ?? talk?.mode ?? 'off';
}

function crossTalkTightened(prev, next) {
  if (talkRank(effectiveTalkMode(next)) < talkRank(effectiveTalkMode(prev))) return true;
  const chatIds = new Set([...Object.keys(prev?.perChat ?? {}), ...Object.keys(next?.perChat ?? {})]);
  for (const chatId of chatIds) {
    if (chatId === '*') continue;
    if (talkRank(effectiveTalkMode(next, chatId)) < talkRank(effectiveTalkMode(prev, chatId))) return true;
  }
  return false;
}

function memorySharingTightened(prev, next) {
  if (prev.ownerUnified && !next.ownerUnified) return true;
  const nextTrusted = new Set(next.trustedChats ?? []);
  return (prev.trustedChats ?? []).some(id => !nextTrusted.has(id));
}

function effectiveTrustedBridgeSet(sharing) {
  const trusted = new Set(sharing?.trustedChats ?? []);
  const out = new Set();
  for (const id of sharing?.trustedRecentBridgeChats ?? []) {
    if (trusted.has(id)) out.add(id);
  }
  return out;
}

function trustedBridgeTightening(prev, next) {
  const prevActive = effectiveTrustedBridgeSet(prev);
  const nextActive = effectiveTrustedBridgeSet(next);
  let chatRemoved = false;
  for (const id of prevActive) {
    if (!nextActive.has(id)) {
      chatRemoved = true;
      break;
    }
  }
  const modeTightened = prevActive.size > 0 && nextActive.size > 0
    && prev.trustedRecentBridgeMode === 'overlap-or-recent'
    && next.trustedRecentBridgeMode === 'overlap-only';
  return { tightened: chatRemoved || modeTightened, modeTightened };
}

export async function openMemoryEngine({directory, config, embeddingService, profileFile, index,narrative}) {
  await mkdir(directory, {recursive:true});
  const writer = new DatabaseSync(path.join(directory,'memory-writer.sqlite'));
  let store, indexer, narrativeTimer;
  try {
    writer.exec('PRAGMA busy_timeout=0; BEGIN EXCLUSIVE');
    const journalFile = path.join(directory, 'revocations.sqlite');
    const hadJournal = existsSync(journalFile);
    store = new MemoryStore(path.join(directory,'memory.sqlite'),journalFile);
    store.semanticIndexEnabled=!narrative;
    const growth = new GrowthJournal(store);
    const embedding = new EmbeddingClient({service:embeddingService,profileFile,timeoutMs:2000,directFallback:true});
    const legacyRetrieval = new MemoryRetrieval({store,embedding});
    let retrieval = legacyRetrieval;
    if(!narrative)indexer = new MemoryIndexer({store,embedding});
    let crossTalk = config.crossTalk ?? {}, memorySharing = normalizeMemorySharing(config.memorySharing), dialogue;
    let invalidate = () => {};
    const onInvalidate=change=>{
      retrieval.clear();
      dialogue?.redactRevoked();
      invalidate(change);
    };
    const identity = new IdentityService(store.journal,{onInvalidate});
    const policy = new MemoryPolicy({store,identity,crossTalk:()=>crossTalk,memorySharing:()=>memorySharing,onInvalidate});
    const readPolicyState = identity.db.prepare('SELECT value FROM core_policy_state WHERE key=?');
    const writePolicyState = identity.db.prepare('INSERT OR REPLACE INTO core_policy_state(key,value,updated_at) VALUES (?,?,?)');
    const reconcilePolicyState = (nextTalk, nextSharing, { reason, invalidate: shouldInvalidate = true }) => {
      const normalizedTalk = nextTalk ?? {};
      const normalizedSharing = normalizeMemorySharing(nextSharing);
      const encoded = JSON.stringify({ version: 2, crossTalk: normalizedTalk, memorySharing: normalizedSharing });
      const save = () => writePolicyState.run(POLICY_STATE_KEY, encoded, identity.now());
      const existing = readPolicyState.get(POLICY_STATE_KEY);
      if (!existing && !hadJournal && !shouldInvalidate) {
        save();
        return;
      }
      let baseline;
      try {
        baseline = existing && JSON.parse(existing.value);
      } catch {
        baseline = null;
      }
      // 3.2.6 had no baseline; 3.2.7 could adopt one without invalidating older contexts.
      if (baseline?.version !== 2 || !baseline.crossTalk || !baseline.memorySharing) {
        identity.change('memory.policy-baseline-migrated', {
          actorId: 'local-admin', reason: 'Established a verified sharing baseline for existing memory',
        }, save, { invalidate: shouldInvalidate });
        return;
      }
      const prevTalk = baseline.crossTalk;
      const prevSharing = normalizeMemorySharing(baseline.memorySharing);
      if (JSON.stringify(normalizedTalk) === JSON.stringify(prevTalk) &&
          JSON.stringify(normalizedSharing) === JSON.stringify(prevSharing)) {
        return;
      }
      const talkTight = crossTalkTightened(prevTalk, normalizedTalk);
      const sharingTight = memorySharingTightened(prevSharing, normalizedSharing);
      const bridgeTight = trustedBridgeTightening(prevSharing, normalizedSharing);
      if (talkTight || sharingTight || bridgeTight.tightened) {
        const kind = talkTight
          ? 'wechat.crosstalk'
          : (bridgeTight.tightened ? 'memory.trusted-bridge-tightened' : 'memory.sharing-tightened');
        const changeReason = bridgeTight.modeTightened ? `${reason} [trusted-bridge-mode]` : reason;
        identity.change(kind, { actorId: 'local-admin', reason: changeReason },
          save, { invalidate: shouldInvalidate });
      } else {
        save();
        if (shouldInvalidate) retrieval.clear();
      }
    };
    reconcilePolicyState(crossTalk, memorySharing, {
      reason: 'Reconciled tightened memory sharing settings on startup',
      invalidate: false,
    });
    for(const peer of config.peers ?? []){
      if(peer.chatType==='private'&&peer.isMaster===true){
        identity.ensureWechatOwner({accountId:config.accountId,subjectId:peer.chatId});
      }
    }
    dialogue = new DialogueArchive({store,policy,narrative});
    legacyRetrieval.dialogue = dialogue;
    dialogue.redactRevoked();
    let narrativeError=false;
    if(narrative){
      retrieval=createNarrativeRetrieval({native:narrative,store,policy,dialogue,render:legacyRetrieval.render.bind(legacyRetrieval)});
      dialogue.onMention=(entry,destination)=>{
        void retrieval.recall({query:entry.text,destination,scopeOnly:true,
          mention:{id:entry.eventId,at:entry.occurredAt}}).catch(()=>{});
      };
      dialogue.migrateNarrative();
      retrieval.flush();
      narrativeTimer=setInterval(()=>{
        try{retrieval.flush();narrativeError=false;}
        catch{narrativeError=true;}
      },5000);
      narrativeTimer.unref?.();
    }
    if(index)indexer?.start();
    let stopping;
    return {
      directory,store,growth,embedding,retrieval,indexer,identity,policy,dialogue,
      ...(narrative?{narrativeState:()=>({mode:'narrative',state:narrativeError?'error':'ready'}),
        reviewNarrative:options=>retrieval.review(options),forgetNarrative:id=>retrieval.forget(id)}:{}),
      setInvalidationListener(listener){invalidate=listener;},
      updateWechatPolicy(next){
        const updated=next.crossTalk??{};
        const updatedSharing=normalizeMemorySharing(next.memorySharing);
        const talkChanged=JSON.stringify(updated)!==JSON.stringify(crossTalk);
        const sharingChanged=JSON.stringify(updatedSharing)!==JSON.stringify(memorySharing);
        crossTalk=updated;
        memorySharing=updatedSharing;
        reconcilePolicyState(updated, updatedSharing, {
          reason: 'Tightened memory sharing settings',
          invalidate: true,
        });
        if (!talkChanged && !sharingChanged) return;
      },
      stop(){
        stopping??=(async()=>{
          clearInterval(narrativeTimer);
          try{retrieval.flush?.();await indexer?.stop();}finally{try{store.close();}finally{writer.close();}}
        })();
        return stopping;
      }
    };
  }catch(error){
    clearInterval(narrativeTimer);
    try{await indexer?.stop();}finally{try{store?.close();}finally{writer.close();}}
    throw error;
  }
}

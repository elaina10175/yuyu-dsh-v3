import { mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { NarrativeStore } from './narrative-store.js';
import { MemoryStore } from './store.js';
import { GrowthJournal } from './growth.js';
import { GroupLexicon } from './group-lexicon.js';
import { EmbeddingHub } from './embedding-hub.js';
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

export async function openMemoryEngine({directory, config, embeddingService, profileFile, index,narrative,nativeNarrative=false,nativeSemanticIndex=false,embeddingHub,transport,fetchImpl,cleanupFault}) {
  await mkdir(directory, {recursive:true});
  const writer = new DatabaseSync(path.join(directory,'memory-writer.sqlite'));
  let store, indexer, narrativeTimer;
  try {
    writer.exec('PRAGMA busy_timeout=0; BEGIN EXCLUSIVE');
    const journalFile = path.join(directory, 'revocations.sqlite');
    const hadJournal = existsSync(journalFile);
    store = new MemoryStore(path.join(directory,'memory.sqlite'),journalFile);
    if(nativeNarrative)embeddingHub??=new EmbeddingHub({configFile:profileFile??path.join(directory,'..','embedding','config.json'),transport,fetchImpl});
    store.semanticIndexEnabled=nativeNarrative?Boolean(embeddingHub.available||nativeSemanticIndex):!narrative;
    store.embeddingMode=nativeNarrative?(embeddingHub.config?.mode??'disabled'):'cloud';
    const engineAbort=new AbortController();
    store.cleanupFault=cleanupFault;
    const growth = new GrowthJournal(store);
    const groupLexicon = store.groupLexicon = new GroupLexicon(store);
    const embedding = embeddingHub??new EmbeddingClient({service:embeddingService,profileFile,timeoutMs:2000,directFallback:true});
    const legacyRetrieval = new MemoryRetrieval({store,embedding});
    let retrieval = legacyRetrieval;
    if(nativeNarrative||store.semanticIndexEnabled)indexer = new MemoryIndexer({store,embedding,embeddingHub});
    if(nativeNarrative&&nativeSemanticIndex)store.semanticIndexEnabled=true;
    let crossTalk = config.crossTalk ?? {}, memorySharing = normalizeMemorySharing(config.memorySharing), dialogue;
    let invalidate = () => {};
    let policy;
    const onInvalidate=change=>{
      retrieval.clear();
      if (['identity.configured','identity.linked','identity.unlinked','adapter.registered'].includes(change.reason)) {
        const links = policy.identity.links();
        const removed = links.filter(link => link.revision === change.revision && !link.active);
        const conflict = links.some(link => link.active && link.channel === 'wechat' &&
          policy.identity.wechatOwnerConflict(link.accountId));
        if (removed.length || conflict || change.reason === 'adapter.registered')
          store.personDossiers.invalidateOwners(removed.map(link => link.subjectId));
      }
      if (change.reason === 'dossier.changed') return invalidate(change);
      if (change.reason === 'memory.sources-revoked' || change.reason === 'memory.source-changed')
        store.dossierRevocationRevision = change.revision;
      if(nativeNarrative)store.vectorCache.clear();
      try{
        dialogue?.redactRevoked();
        if(policy)groupLexicon.redactRevoked(id=>policy.sourceIsRevoked(id));
      }catch(error){
        // Native cleanup will retry the durable job even when eager redaction fails.
        if(!nativeNarrative||!['memory.sources-revoked','memory.source-changed','corrected','forgotten'].includes(change.reason))throw error;
      }finally{invalidate(change);}
    };
    const identity = new IdentityService(store.journal,{onInvalidate});
    policy = new MemoryPolicy({store,identity,crossTalk:()=>crossTalk,memorySharing:()=>memorySharing,onInvalidate});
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
    identity.reconcileWechatOwners(config.accountId, config.peers ?? []);
    if(nativeNarrative)narrative=new NarrativeStore(store);
    dialogue = new DialogueArchive({store,policy,narrative});
    legacyRetrieval.dialogue = dialogue;
    dialogue.redactRevoked();
    groupLexicon.redactRevoked(id=>policy.sourceIsRevoked(id));
    let narrativeError=false;
    if(narrative){
      retrieval=createNarrativeRetrieval({native:narrative,store,policy,dialogue,embeddingHub,render:legacyRetrieval.render.bind(legacyRetrieval)});
      dialogue.onMention=(entry,destination)=>{
        if(engineAbort.signal.aborted)return;
        void retrieval.recall({query:entry.text,destination,scopeOnly:true,useVector:false,signal:engineAbort.signal,
          mention:{id:entry.eventId,at:entry.occurredAt}}).catch(()=>{});
      };
      dialogue.migrateNarrative();
      retrieval.flush();
      if(!nativeNarrative)narrativeTimer=setInterval(()=>{
        try{retrieval.flush();narrativeError=false;}
        catch{narrativeError=true;}
      },5000);
      narrativeTimer?.unref?.();
    }
    let maintenancePaused=false,decayDay;
    function maintain(force=false){
      if(maintenancePaused||!nativeNarrative)return;
      store.runCleanupJobs({force});
      const today=Math.floor((store.now()+28800000)/86400000);
      if(today!==decayDay){
        const result=narrative.runDecay({});
        decayDay=today;
        result?.catch?.(()=>{decayDay=undefined;narrativeError=true;});
      }
    }
    const drain=()=>{
      if(!nativeNarrative)return;
      while(store.runCleanupJobs({limit:32})>0){}
    };
    let activeSpace=embeddingHub?.modelSpace||'';
    function activate(rebuild=false){
      const nextSpace=embeddingHub.modelSpace||'';
      const spaceChanged=nextSpace!==activeSpace;
      activeSpace=nextSpace;
      store.semanticIndexEnabled=Boolean(embeddingHub.available||nativeSemanticIndex);
      store.embeddingMode=embeddingHub.config?.mode??'disabled';
      store.indexSpace=nextSpace||null;
      if(spaceChanged||!embeddingHub.available){
        indexer.backfillToken=null;
        indexer.controller?.abort();
      }
      if(!embeddingHub.available){
        if(!nativeSemanticIndex)void indexer.stop();
        return;
      }
      if(rebuild||index===false)indexer.enqueueBackfill(nextSpace,{rebuild});
      else if(!maintenancePaused&&!indexer.paused)indexer.scheduleBackfill();
      if(index!==false&&!maintenancePaused)indexer.start();
    }
    if(nativeNarrative){
      maintain(true);
      narrativeTimer=setInterval(()=>{try{maintain();narrativeError=false;}catch{narrativeError=true;}},5000);
      narrativeTimer.unref?.();
      activate();
    }else if(index)indexer?.start();
    function embeddingAdmin({op,...values}){
      if(!nativeNarrative)throw Error('请先启用原生记忆');
      switch(op){
        case 'status':break;
        case 'saveConfig':embeddingHub.saveConfig(values);activate();break;
        case 'pause':indexer.pause();break;
        case 'resume':indexer.resume();activate();break;
        case 'retryFailed':indexer.retryFailed();break;
        case 'rebuild':activate(true);break;
        case 'purgeSpace':indexer.purgeSpace(values.modelSpace);break;
        default:throw Error('无效索引操作');
      }
      const cleanupJobs={pending:0,failed:0};
      for(const r of store.journal.prepare("SELECT status,count(*) n FROM cleanup_jobs WHERE status!='done' GROUP BY status").all())cleanupJobs[r.status]=r.n;
      return {ok:true,...embeddingHub.publicStatus(),paused:indexer.paused,index:indexer.progress(),cleanupJobs};
    }
    let stopping;
    return {
      directory,store,growth,groupLexicon,embedding,embeddingHub,embeddingAdmin,retrieval,identity,policy,dialogue,narrative,
      get indexer(){return nativeNarrative&&!store.semanticIndexEnabled?undefined:indexer;},
      runCleanupJobs:options=>store.runCleanupJobs(options),
      async pauseMaintenance(){maintenancePaused=true;await indexer?.stop();await indexer?.idle();await store.segments?.decay;drain();},
      resumeMaintenance(){
        maintenancePaused=false;
        if(nativeNarrative)activate();
        else if(store.semanticIndexEnabled)indexer?.start();
      },
      ...(narrative?{narrativeState:()=>({mode:'narrative',state:narrativeError?'error':'ready'}),
        reviewNarrative:options=>retrieval.review(options),forgetNarrative:id=>retrieval.forget(id)}:{}),
      setInvalidationListener(listener){invalidate=listener;},
      updateWechatPolicy(next){
        const updated=next.crossTalk??{};
        const updatedSharing=normalizeMemorySharing(next.memorySharing);
        const talkChanged=JSON.stringify(updated)!==JSON.stringify(crossTalk);
        const sharingChanged=JSON.stringify(updatedSharing)!==JSON.stringify(memorySharing);
        identity.reconcileWechatOwners(next.accountId ?? config.accountId, next.peers);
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
          engineAbort.abort();
          clearInterval(narrativeTimer);
          try{retrieval.flush?.();await indexer?.stop();await indexer?.idle();await store.segments?.decay;drain();}finally{try{store.close();}finally{writer.close();}}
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

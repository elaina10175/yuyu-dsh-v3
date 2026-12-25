import {createHybrid,renderHybrid} from './hybrid-recall.js';
import { formatItem, shareLexicalScore, wechatShareCandidates } from './retrieval.js';
import { sanitizeMemoryText } from '../text/reply-text.js';
import { parseMemoryCommand } from '../core/policy.js';
import { isGroupDialogueNoise } from './dialogue.js';
import { collectRecentCrossChannel, collectTrustedGroupOwnerBridge, keywordsFor } from './cross-channel.js';
import {refersToSentVideo,shareRecallQuery} from './share-recall.js';

export { keywordsFor };
export const isArchiveQuestion = text => refersToSentVideo(text) ||
  /还记得|记不记得|回忆|查找记忆|翻一下|查一下.{0,16}(?:上次|以前|之前)|(?:上次|上回|以前|之前|聊过|说过|提过|约好的).{0,50}(?:[吗么呢？?]|什么|哪[个天次里]|是谁|多少)/u.test(text??'');
const keywordQuery = query => shareRecallQuery(query.replace(/^(?:@[^\s]+[\s\u2005]+)?(?:羽羽[，、：:\s]*)?/u,'')
  .replace(/还记得|记不记得|你记得|上次|上回|以前|之前|提过的?|说过的?|聊过的?|帮我查|查找记忆|回忆一下/gu,' '))
  .replace(/^(?:我们|你|我|那个|这个)\s*/u,'').replace(/[吗么呢啊？?。！!]+$/u,'').trim();
const day=86_400_000;
const SAME_BAND_WINDOW_MS=6*3_600_000;
const localDay=at=>Math.floor((at+8*3_600_000)/day);
const exchanges=new Set(['group-exchange','desktop-exchange','private-exchange']);

export function createNarrativeRetrieval({native,store,policy,dialogue,render,embeddingHub,now=store.now??Date.now}){
  const readFact=store.db.prepare('SELECT * FROM facts WHERE id=?');
  const facts=store.db.prepare(`SELECT * FROM facts
    WHERE rowid>? AND rowid<=? AND status='active' AND type IN ('fact','episode')
      AND platform IN ('wechat','coopanion') ORDER BY rowid`);
  const lastFact=store.db.prepare('SELECT COALESCE(MAX(rowid),0) AS cursor FROM facts');
  store.db.exec(`CREATE TABLE IF NOT EXISTS narrative_retention (
    id TEXT PRIMARY KEY, scope TEXT NOT NULL, pinned INTEGER, last_seen INTEGER, seen_day INTEGER, recalls INTEGER NOT NULL DEFAULT 0
  ); CREATE INDEX IF NOT EXISTS narrative_retention_scope ON narrative_retention(scope,last_seen);`);
  const retained=store.db.prepare('SELECT * FROM narrative_retention WHERE id=?');
  const available=store.db.prepare(`SELECT * FROM narrative_retention WHERE scope=? AND (pinned=1 OR last_seen>=?)
    ORDER BY pinned DESC,last_seen DESC LIMIT 40`);
  const touch=store.db.prepare(`INSERT INTO narrative_retention(id,scope,last_seen,seen_day,recalls) VALUES (?,?,?,?,1)
    ON CONFLICT(id) DO UPDATE SET last_seen=excluded.last_seen,seen_day=excluded.seen_day,recalls=min(6,narrative_retention.recalls+1)
    WHERE narrative_retention.seen_day IS NULL OR excluded.seen_day>narrative_retention.seen_day`);
  const stats={calls:0,empty:0,lastMs:null};
  let cursor=0;

  const local=native.source==='yuyu-native';
  const hybrid=local&&createHybrid({store,policy,native,now,embeddingHub,isArchiveQuestion,keywordQuery});
  function flush(){
    if(local)return;
    const next=lastFact.get().cursor;
    if(cursor!==next){
      native.batch(()=>{
        for(const row of facts.iterate(next<cursor?0:cursor,next))if(policy.isActive(row))native.addFact(row);
      });
      cursor=next;
    }
    native.flush();
  }

  function active(record,destination){
    if(!record?.narrative)return null;
    if(record.source==='yuyu-fact'){
      const row=readFact.get(record.id.slice('yuyu-fact:'.length));
      if(row?.content_hash!==record.narrative.digest)return null;
      return (destination?policy.authorizeMemoryRead(destination,row):policy.isActive(row))?row:null;
    }
    if(record.source!=='yuyu-dialogue')return null;
    const {accountId,epoch,chatId,chatType,subject,eventId,originId,quotedSourceId,digest,legacyDigest}=record.narrative;
    const platform=record.platform==='wechat'?'wechat':'coopanion';
    if(policy.sourceIsRevoked(eventId)||policy.sourceIsRevoked(originId)||policy.sourceIsRevoked(quotedSourceId))return null;
    if(destination){
      const origin=originId?native.dialogue?.({channel:platform,accountId,epoch,eventId:originId}):null;
      const originText=typeof origin?.text==='string'?origin.text:null;
      if(!policy.authorizeDialogueRead(destination,{platform,accountId,epoch,chatId,chatType,subject,isSelf:record.isSelf===true,text:record.text,eventId,originId:originId||null,originText}))return null;
    }
    const at=Date.parse(record.createdAt);
    const isShare = platform==='wechat'&&chatType==='private'&&record.isSelf&&!originId;
    return {id:record.id,character_id:'yuyu',platform,account_id:accountId,chat_id:chatId,chat_type:chatType,subject,
      scope:JSON.stringify([accountId,chatType,chatId]),event_id:eventId,source_event_ids:JSON.stringify([eventId,originId,quotedSourceId].filter(Boolean)),
      status:'active',type:isShare?'dialogue':'episode',source_kind:'dialogue',record_revision:1,content_hash:digest,
      legacy_content_hash:legacyDigest??null,created_at:at,occurred_at:at,
      importance:record.importance,text:record.text,quote:'',sensitive:0,visibility:chatType==='group'?'group':'private'};
  }

  function sourceIds(row){
    const ids=[...new Set([row.event_id,...JSON.parse(row.source_event_ids??'[]')].filter(Boolean))];
    const wechat=ids.filter(id=>id.startsWith('wxdb:'));
    if(row.platform==='wechat'&&!wechat.length&&
      !(row.source_kind==='correction'&&ids.every(id=>id.startsWith('coopanion:'))))return null;
    return wechat;
  }

  function diarySource(record, { allowsScope, owner, book, start, end }) {
    const row = active(record);
    if (!row || row.occurred_at < start || row.occurred_at >= end ||
        !allowsScope(record.narrative, row.platform, book)) return null;
    const dependencies = [...new Set([row.event_id, ...JSON.parse(row.source_event_ids ?? '[]')].filter(Boolean))];
    const restricted = relatedFacts.all(JSON.stringify(dependencies)).some(fact => {
      if (!policy.isActive(fact)) return false;
      const audience = policy.audience(fact);
      return audience.explicit && audience.kind === 'explicit-set' && !audience.ids.includes(owner);
    });
    if (restricted) return null;
    if (record.source !== 'yuyu-dialogue') {
      if (book === 'public' || !['fact','episode'].includes(row.type) ||
          !dependencies.some(id => id.startsWith('wxdb:') || id.startsWith('coopanion:'))) return null;
      return { id: record.id, digest: row.content_hash, text: record.text, scope: row.chat_type, occurredAt: row.occurred_at, eventIds: dependencies };
    }
    const { accountId, epoch, originId, chatId, chatType } = record.narrative;
    if (!record.isSelf) return null;
    if (!originId) {
      if (row.platform !== 'coopanion' || chatType !== 'desktop' || isGroupDialogueNoise(record.text)) return null;
      return { id: record.id, digest: row.content_hash, legacyDigest: row.legacy_content_hash ?? null, text: record.text, scope: chatType, occurredAt: row.occurred_at, proactive: true, eventIds: dependencies };
    }
    const origin = native.dialogue({ channel:row.platform, accountId, epoch, eventId:originId });
    if (!origin || origin.isSelf || origin.narrative.chatId !== chatId || origin.narrative.chatType !== chatType ||
        !active(origin) || isGroupDialogueNoise(origin.text) || isGroupDialogueNoise(record.text)) return null;
    return { id: record.id, digest:row.content_hash, legacyDigest: row.legacy_content_hash ?? null, text:record.text, input:origin.text, scope:chatType, occurredAt: row.occurred_at,
      eventIds: [...new Set([...dependencies, originId,origin.narrative.quotedSourceId].filter(Boolean))] };
  }

  const relatedFacts = store.db.prepare(`SELECT * FROM facts WHERE status='active' AND
    (event_id IN (SELECT value FROM json_each(?1)) OR EXISTS (SELECT 1 FROM json_each(source_event_ids)
      WHERE value IN (SELECT value FROM json_each(?1))))`);

  return {
    flush,render:local?renderHybrid:render,clear(){},
    ...(local?{debugRecall:hybrid.debugRecall}:{}),
    status(){return {...stats,source:local?'yuyu-native':'surfcore-narrative',config:{injectMaxChars:600}};},
    reference(ref,destination){
      if(!policy.identity.principal(destination))return null;
      if(local&&ref.id.startsWith('segment:'))return hybrid.reference(ref,destination);
      if(ref.id.startsWith('wxdb:'))return dialogue?.wechatShareReference(destination,ref)??null;
      const id=ref.id.startsWith('yuyu-dialogue:')?ref.id:'yuyu-fact:'+ref.id;
      const row=active(native.get(id),destination);
      const hashOk=row&&(row.content_hash===ref.contentHash||(typeof row.legacy_content_hash==='string'&&row.legacy_content_hash===ref.contentHash));
      if(!row||row.record_revision!==ref.recordRevision||!hashOk)return null;
      return sourceIds(row);
    },
    pin(id,value){
      if(typeof value!=='boolean')return false;
      const record=native.get(id);
      const row=active(record);
      if(!row)return false;
      const save=()=>{
        store.db.prepare(`INSERT INTO narrative_retention(id,scope,pinned) VALUES (?,?,?)
          ON CONFLICT(id) DO UPDATE SET pinned=excluded.pinned`).run(id,row.scope,Number(value));
        if(local){
          store.db.prepare('UPDATE narrative_entries SET pinned=? WHERE id=?').run(Number(value),id);
          const affected=store.db.prepare('SELECT DISTINCT segment_id FROM segment_sources WHERE entry_id=?').all(id);
          const agg=store.db.prepare(`SELECT
            MAX(CASE WHEN e.pinned=1 THEN 1 ELSE 0 END) AS has_pin,
            MAX(CASE WHEN e.pinned=0 THEN 1 ELSE 0 END) AS has_unpin
            FROM segment_sources s JOIN narrative_entries e ON e.id=s.entry_id
            WHERE s.segment_id=? AND e.visible_state='active' AND e.text<>''`);
          const updateSeg=store.db.prepare(`UPDATE memory_segments
            SET pinned=?,tier=CASE WHEN ?=1 OR last_seen_at>=? THEN 'hot' ELSE 'archived' END
            WHERE id=?`);
          const cutoff=now()-21*day;
          for(const {segment_id:segId} of affected){
            const state=agg.get(segId);
            const segPinned=state?.has_pin?1:(state?.has_unpin?0:null);
            updateSeg.run(segPinned,segPinned??0,cutoff,segId);
          }
        }
      };
      if(local)store.tx(save);else save();
      return true;
    },
    async recall(options={}){
      if(local){
        const result=await hybrid.recall(options);
        stats.calls++;stats.lastMs=result.ms;if(!result.items.length)stats.empty++;
        return result;
      }
      const {query='',destination,scope=destination?.scope,scopeOnly=false,archive,signal,mention,excludeEventIds=null}=options;
      if(!policy.identity.principal(destination)||scope!==destination.scope)throw new Error('召回需要可信目的会话');
      signal?.throwIfAborted?.();
      const started=now();
      flush();
      const excluded=excludeEventIds instanceof Set
        ?excludeEventIds
        :new Set(Array.isArray(excludeEventIds)?excludeEventIds:[]);
      const isExcluded=row=>{
        if(!excluded.size||!row)return false;
        let ids=[];
        try{ids=JSON.parse(row.source_event_ids??'[]');}catch{}
        return [row.event_id,...(Array.isArray(ids)?ids:[])].some(id=>typeof id==='string'&&id&&excluded.has(id));
      };
      const explicit=archive??(destination.chatType!=='group'&&isArchiveQuestion(query));
      const keywords=explicit?keywordQuery(String(query).slice(0,500)):String(query).trim().slice(0,500);
      const accepts=record=>{
        const row=active(record,destination);
        return Boolean(row&&!isExcluded(row)&&(!scopeOnly||row.scope===scope&&row.platform===destination.channel)&&
          !(destination.chatType==='group'&&record.source==='yuyu-dialogue'&&isGroupDialogueNoise(record.text))&&
          (record.source==='yuyu-fact'||(!record.isSelf&&record.text.trim()!==String(query).trim())||explicit||
            (row.platform==='wechat'&&row.chat_type==='private'&&record.isSelf&&!record.narrative.originId)));
      };
      let records=[];
      const command=parseMemoryCommand(String(query).trim());
      if(!command){
        if(explicit)records=native.search({query:keywords,accepts,limit:4});
        else if(keywords)records=native.daily({query:keywords,accepts,limit:16});
      }
      const terms=keywordsFor(keywords);
      const relevance=record=>{
        const lower=String(record.text??'').toLowerCase();
        return terms.filter(term=>lower.includes(term)).length;
      };
      const passesThreshold=(hits,termCount)=>{
        if(!termCount)return false;
        if(termCount<=2)return hits>=1&&hits/termCount>=0.5;
        return hits>=2||hits/termCount>=0.34;
      };
      const bandOf=(hits,ratio)=>(ratio>=0.67?3:(ratio>=0.45||hits>=4)?2:1);
      const occurredAtOf=record=>{
        const row=active(record,destination);
        const ts=Number(row?.occurred_at??row?.created_at??Date.parse(record.createdAt));
        return Number.isFinite(ts)?ts:0;
      };
      if(!explicit&&!command){
        if(!terms.length){
          records=[];
        }else{
          const extras=available.all(scope,started-(local?21:14)*day).flatMap(state=>{
            const record=native.get(state.id);
            if(!record||!accepts(record))return [];
            return [record];
          });
          const merged=new Map();
          for(const record of [...records,...extras]){
            if(!record?.id||merged.has(record.id))continue;
            const hits=relevance(record);
            if(!passesThreshold(hits,terms.length))continue;
            const ratio=hits/terms.length;
            merged.set(record.id,{
              record:{...record,matchScore:ratio},
              hits,
              ratio,
              band:bandOf(hits,ratio),
              occurredAt:occurredAtOf(record),
              pinned:(retained.get(record.id)?.pinned??Number(record.pinned))===1?1:0,
            });
          }
          records=[...merged.values()]
            .sort((a,b)=>{
              if(b.band!==a.band)return b.band-a.band;
              if(Math.abs(a.occurredAt-b.occurredAt)>SAME_BAND_WINDOW_MS)return b.occurredAt-a.occurredAt;
              if(b.pinned!==a.pinned)return b.pinned-a.pinned;
              if(Math.abs(b.ratio-a.ratio)>1e-6)return b.ratio-a.ratio;
              return b.occurredAt-a.occurredAt;
            })
            .slice(0,4)
            .map(entry=>entry.record);
        }
      }
      if(mention?.id&&Number.isFinite(mention.at)&&mention.at<=started+30_000&&mention.at>=started-5*60_000&&
        !policy.sourceIsRevoked(mention.id)&&terms.length>=2){
        for(const record of records.filter(record=>{
          const row=active(record,destination);
          return row?.scope===scope&&row.platform===destination.channel&&!JSON.parse(row.source_event_ids).includes(mention.id)&&
            relevance(record)>=Math.max(2,Math.ceil(terms.length*0.35));
        }).slice(0,2))touch.run(record.id,scope,mention.at,localDay(mention.at));
      }
      const found=records.flatMap(record=>{
        const row=active(record,destination);
        if(!row)return [];
        const item=formatItem({...row,text:record.text,quote:'',isSelf:record.isSelf===true},record.matchScore,scope);
        return item.text?[item]:[];
      });
      const covered=new Set(found.filter(item=>exchanges.has(item.sourceKind)).flatMap(item=>item.sourceEventIds));
      const shareRef=refersToSentVideo(query);
      const rawShares=wechatShareCandidates(dialogue,destination,keywords,excluded)
        .map(row=>({row,score:shareLexicalScore(keywords,row.text)}));
      const matchedShares=rawShares.filter(item=>item.score>=(shareRef?0.3:0.45));
      const sharePool=matchedShares.length?matchedShares
        :(shareRef?rawShares.map(item=>({row:item.row,score:Math.max(item.score,0.35)})):[]);
      const shares=sharePool
        .sort((a,b)=>b.score-a.score||b.row.occurred_at-a.row.occurred_at)
        .slice(0,shareRef?2:1)
        .map(item=>formatItem(item.row,item.score,scope));
      const shared=new Set(shares.map(item=>item.sourceEventId));
      const items=[...shares,...found.filter(item=>!shared.has(item.sourceEventId)).filter(item=>item.sourceKind!=='dialogue'||!covered.has(item.sourceEventId))].slice(0,4);
      const current=items.filter(item=>item.type!=='episode'&&item.type!=='dialogue');
      const old=items.filter(item=>item.type==='episode'||item.type==='dialogue');
      const ms=now()-started;
      stats.calls++;
      if(!items.length)stats.empty++;
      stats.lastMs=ms;
      return {items,current,old,text:render({current,old}),degraded:items.length?'ok':'no-match',
        source:local?'yuyu-native':explicit?'surfcore-full':'surfcore-decayed',scope,ms,policyRevision:policy.revision};
    },
    review({platform,card,query,place,limit,scopeFilter,tier}){
      if(tier!==undefined&&!['all','hot','archived'].includes(tier))throw Error('无效记忆层级');
      flush();
      const accepts=record=>record.platform===platform&&(!place||record.narrative?.chatType===place)&&
        (!scopeFilter||scopeFilter(record.narrative))&&Boolean(active(record));
      const filter=tier??(card==='full'?'all':'hot');
      const state=local&&store.db.prepare(`SELECT m.tier,m.clarity,m.recalls,m.pinned FROM segment_sources s
        JOIN memory_segments m ON s.segment_id=m.id WHERE s.entry_id=? AND m.visible_state='active' LIMIT 1`);
      const records=local?native.search({query,accepts,limit:Infinity}).map(r=>{
        const info=state.get(r.id)??{tier:r.source==='yuyu-fact'||r.pinned||Date.parse(r.createdAt)>=now()-21*day?'hot':'archived'};
        return {...r,...info};
      }).filter(r=>filter==='all'||r.tier===filter).slice(0,limit??50):
        card==='full'?native.search({query,accepts,limit}):native.daily({query,accepts,limit});
      return {counts:native.stats(record=>Boolean(active(record))),items:records.map(record=>({
        id:record.id,text:sanitizeMemoryText(record.text),date:record.createdAt,chatType:record.narrative.chatType,
        self:record.isSelf,kind:record.kind,clarity:record.clarity,tier:record.tier??(card==='full'?'archived':'hot'),
        recalls:record.recalls??0,pinned:(retained.get(record.id)?.pinned??Number(record.pinned))===1,
      }))};
    },
    visibleToAdmin(id,filter){
      const record=native.get(id);
      return Boolean(record&&active(record)&&filter(record.narrative,record.platform));
    },
    diarySources(options, scope) {
      flush();
      const items = new Map();
      const records = native.search({limit:96, accepts:record=>{
        if (record.narrative?.chatType !== scope) return false;
        const item = diarySource(record,options);
        if (item) items.set(record.id,item);
        return Boolean(item);
      }});
      return records.map(record=>items.get(record.id));
    },
    diaryReference(id, options) {
      return diarySource(native.get(id), options);
    },
    forget(id){
      flush();
      const record=native.get(id);
      const row=active(record);
      if(!row)return false;
      if(record.source==='yuyu-fact')store.adminRevoke(row.id,'forgotten');
      else policy.revokeSource(record.narrative.eventId,local?'yuyu-local-admin':'surfcore-local-admin');
      return true;
    },
    forgetWechatShares(destination,text){
      dialogue?.forgetWechatShares(destination,text);
    },
    recentCrossChannel(destination, options = {}) {
      flush();
      return collectRecentCrossChannel({ store, policy, native, destination, now, ...options });
    },
    recentTrustedGroupBridge(destination, options = {}) {
      flush();
      return collectTrustedGroupOwnerBridge({ store, policy, native, destination, now, ...options });
    },
  };
}

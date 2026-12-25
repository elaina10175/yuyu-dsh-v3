import { createHash } from 'node:crypto';
import { parseMemoryCommand } from '../core/policy.js';
import { isProxyToolNudge, PROXY_STREAM_ERROR, sanitizeMemoryText } from '../text/reply-text.js';
import { isSilentReply } from '../text/silence.js';
import {extractShareBvid,shareForgetMatches} from './share-recall.js';
const preference=/^我(?:更|比较|一直|最)?(?:喜欢|不喜欢|偏好|习惯)[^\n？?!！]{2,70}[。.]?$/u;
const localDay=stamp=>Math.floor((stamp+8*3600000)/86400000);
const greeting=/^(?:在吗|在么|在不在|你好|您好|哈喽|嗨|早安|晚安|早|晚上好|中午好|hi|hello|收到|知道了|好的|行|[好嗯哈啊哦噢嘿牛6]+|笑死|ok)[。！？!?，,.～~…\s]*$/iu;
const promise=/约定|约好|说好|答应|承诺|下次一起|每周|每月|记得.{2,20}(?:来|带|开|发|交)|周[一二三四五六日天].{0,18}(?:报名|集合|开会|打团)/u;
const first=/第一次|头一次|初次|纪念日|刚认识/u;
const feelings=/开心|委屈|难过|失望|感动|生气|误会|道歉|对不起|和好|谢谢你/u;
const boundary=/别(?:再)?叫我|不要叫我|请叫我|别开这种玩笑|不要开这种玩笑/u;

function groupMessageText(text) {
  return String(text??'').replace(/^(?:@[^\s]+[\s\u2005]+)+/u,'').trim();
}

export function isGroupDialogueNoise(text) {
  const body=groupMessageText(text);
  const clean=sanitizeMemoryText(body);
  return !/[\p{L}\p{N}]/u.test(clean)||greeting.test(clean)||Boolean(parseMemoryCommand(body))||
    isSilentReply(body)||isProxyToolNudge(body)||PROXY_STREAM_ERROR.test(body);
}

function groupImportance(event) {
  if(event.kind!=='text'||event.groupTrigger==='context'||isGroupDialogueNoise(event.text))return 0;
  const body=groupMessageText(event.text);
  if([...body].length<6)return 0;
  const direct=event.mentionedSelf===true||event.quoteToSelf===true;
  const meaningful=preference.test(body)||boundary.test(body);
  const extra=Number(first.test(body))*30+Number(promise.test(body))*16+Number(feelings.test(body))*14;
  if(!direct&&!meaningful&&!extra)return 0;
  return Math.min(90,30+(direct?12:0)+(meaningful?18:0)+extra);
}

function clip(text,limit) {
  const cleaned=String(text??'').replace(/\s+/gu,' ').trim();
  return cleaned.length>limit?cleaned.slice(0,limit-1)+'…':cleaned;
}

export class DialogueArchive {
  constructor({store,policy,narrative}) {
    this.store=store;
    store.dialogue=this;
    this.policy=policy;
    this.narrative=narrative;
    if(narrative)store.narrative=narrative;
    store.db.exec(`
      CREATE TABLE IF NOT EXISTS dialogue_messages(
        channel TEXT NOT NULL, account_id TEXT NOT NULL, epoch TEXT NOT NULL, conversation_id TEXT NOT NULL,
        event_id TEXT NOT NULL, speaker_id TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('user','assistant')),
        occurred_at INTEGER NOT NULL, body TEXT NOT NULL, origin_id TEXT, content_hash TEXT NOT NULL,
        PRIMARY KEY(channel,account_id,epoch,event_id)
      );
      CREATE INDEX IF NOT EXISTS dialogue_by_conversation ON dialogue_messages(channel,account_id,conversation_id,occurred_at);
    `);
    this.insert=store.db.prepare('INSERT OR IGNORE INTO dialogue_messages VALUES (?,?,?,?,?,?,?,?,?,?,?)');
    this.lookup=store.db.prepare('SELECT content_hash,origin_id,body,occurred_at,event_id,conversation_id,speaker_id FROM dialogue_messages WHERE channel=? AND account_id=? AND epoch=? AND event_id=?');
    this.redact=store.db.prepare(`UPDATE dialogue_messages SET body='' WHERE body!='' AND (event_id IN
      (SELECT event_id FROM revocations.core_revoked_sources) OR origin_id IN (SELECT event_id FROM revocations.core_revoked_sources))`);
    this.priorPreference=store.db.prepare(`SELECT event_id,occurred_at FROM dialogue_messages
      WHERE channel=? AND account_id=? AND epoch=? AND conversation_id=? AND speaker_id=?
        AND role='user' AND body=? AND occurred_at<? ORDER BY occurred_at DESC LIMIT 16`);
    this.samePreference=store.db.prepare(`SELECT * FROM facts WHERE scope=? AND subject=? AND text=?
      AND type='fact' AND status='active' LIMIT 1`);
  }

  record({channel,accountId,epoch,conversationId,eventId,speakerId,role,occurredAt,text,originId=null,quotedSourceId=null,chatType},{archiveOnly=false}={}) {
    if(typeof text!=='string'||!text.trim())return false;
    if(!Number.isSafeInteger(occurredAt)||occurredAt<0)throw new TypeError('无效记忆来源时间');
    if(this.policy.sourceIsRevoked(eventId)||(originId&&this.policy.sourceIsRevoked(originId)))return false;
    if(archiveOnly||this.narrative){
      if(parseMemoryCommand(text.trim()))return false;
    }
    if(this.narrative&&(!archiveOnly||this.narrative.source==='yuyu-native')){
      const added=this.narrative.addDialogue({channel,accountId,epoch,conversationId,eventId,speakerId,role,occurredAt,text,originId,quotedSourceId,
        chatType:chatType??(channel==='coopanion'?'desktop':conversationId.endsWith('@chatroom')?'group':'private')});
      if(added!==false)this.store.narrativeRevision=(this.store.narrativeRevision??0)+1;
      return added;
    }
    const values=[channel,accountId,epoch,conversationId,eventId,speakerId,role,occurredAt,text,originId];
    const digest=createHash('sha256').update(JSON.stringify(values)).digest('hex');
    const inserted=this.insert.run(...values,digest).changes>0;
    if(!inserted&&this.lookup.get(channel,accountId,epoch,eventId)?.content_hash!==digest){
      throw new Error('同一记忆来源的内容冲突');
    }
    return inserted;
  }

  recordWechatInput(event) {
    if(event.origin==='proactive'||event.kind!=='text'||!event.eventId.startsWith('wxdb:'))return false;
    if(event.chatType==='group'&&!groupImportance(event)&&
      !(this.narrative?.source==='yuyu-native'&&(event.quotedSourceId||event.groupAnchorId)))return false;
    const entry={channel:'wechat',accountId:event.accountId,epoch:event.generation,conversationId:event.chatId,
      eventId:event.eventId,speakerId:event.senderId,role:'user',occurredAt:event.sentAt,text:event.text,chatType:event.chatType,
      originId:event.groupAnchorId??null,quotedSourceId:event.quotedSourceId??null};
    const inserted=this.record(entry);
    if(event.groupTrigger!=='context')this.organizePreference(entry,this.policy.resolveWechat(event));
    return inserted;
  }

  nextNarrativeInput(conversation,after,through) {
    return this.narrativeInputs(conversation,after,through,1)[0]??null;
  }

  narrativeInputs({channel,accountId,epoch,chatId,chatType},after,through,count=12) {
    if(typeof this.narrative?.conversation!=='function')return [];
    const limit=200;
    const records=this.narrative.conversation({accountId,epoch,chatId,chatType},limit);
    // A truncated window cannot establish which message was next.
    if(records.length===limit&&records.every(row=>Date.parse(row.createdAt)>after))return [];
    return records.filter(row=>{
      const meta=row.narrative;
      const at=Date.parse(row.createdAt);
      return row.source==='yuyu-dialogue'&&row.platform===(channel==='coopanion'?'pet':channel)&&
        row.isSelf===false&&meta?.accountId===accountId&&meta.epoch===epoch&&meta.chatId===chatId&&meta.chatType===chatType&&
        typeof meta.subject==='string'&&meta.subject!==accountId&&typeof meta.eventId==='string'&&at>after&&at<=through;
    }).sort((a,b)=>Date.parse(a.createdAt)-Date.parse(b.createdAt)).slice(0,count).map(row=>{
      const entry=fromNarrative(row);
      if(channel!=='wechat'||chatType!=='group')return entry;
      return {...entry,sender_id:entry.speaker_id,quoted_source_id:row.narrative.quotedSourceId??null,
        is_quote:row.narrative.isQuote,quoted_sender_id:row.narrative.quotedSenderId};
    });
  }

  recordWechatShare(origin,evidence) {
    if(origin.origin!=='proactive'||origin.proactiveKind!=='bili-share'||origin.chatType!=='private'||
      evidence.kind!=='observed-self-message'||!/^wxdb:[a-f0-9]{64}$/u.test(evidence.messageId)||
      this.policy.identity.resolveSubject('wechat',origin.accountId,origin.chatId)!=='person:owner')return false;
    return this.record({channel:'wechat',accountId:origin.accountId,epoch:origin.generation,conversationId:origin.chatId,
      eventId:evidence.messageId,speakerId:origin.accountId,role:'assistant',occurredAt:evidence.observedAt,
      text:evidence.text,originId:null,chatType:'private'},{archiveOnly:true});
  }

  wechatShares(destination,terms,{recentFallback=false,limit=120}={}) {
    if(destination?.channel!=='wechat'||destination.chatType!=='private'||
       this.policy.identity.principal(destination)!=='person:owner')return [];
    const cleanTerms=(Array.isArray(terms)?terms:[]).filter(Boolean);
    if(this.narrative?.confirmedShares)return this.narrative.confirmedShares(destination,cleanTerms,{recentFallback,limit});
    if(cleanTerms.length){
      const sql=`SELECT event_id,body,content_hash,occurred_at FROM dialogue_messages
        WHERE channel='wechat' AND account_id=? AND epoch=? AND conversation_id=? AND role='assistant'
          AND speaker_id=account_id AND origin_id IS NULL AND body!=''
          AND EXISTS(SELECT 1 FROM json_each(?) WHERE instr(lower(body),value)>0)
        ORDER BY occurred_at DESC${Number.isInteger(limit)&&limit>0?` LIMIT ${limit}`:''}`;
      const rows=this.store.db.prepare(sql)
        .all(destination.accountId,destination.epoch,destination.chatId,JSON.stringify(cleanTerms))
        .filter(row=>!this.policy.sourceIsRevoked(row.event_id));
      if(rows.length||!recentFallback)return rows;
    }
    if(!recentFallback)return [];
    const rows=this.store.db.prepare(`SELECT event_id,body,content_hash,occurred_at FROM dialogue_messages
      WHERE channel='wechat' AND account_id=? AND epoch=? AND conversation_id=? AND role='assistant'
        AND speaker_id=account_id AND origin_id IS NULL AND body!=''
      ORDER BY occurred_at DESC LIMIT 20`).all(destination.accountId,destination.epoch,destination.chatId);
    return rows.filter(row=>!this.policy.sourceIsRevoked(row.event_id)).slice(0,2);
  }

  forgetWechatShares(destination,text) {
    const clean=String(text??'').trim();
    if(!clean)return;
    const needle=extractShareBvid(clean)??clean.toLowerCase();
    for(const row of this.wechatShares(destination,[needle],{limit:0})){
      if(shareForgetMatches(row.body,clean))this.policy.revokeSource(row.event_id,'wechat-owner-forget');
    }
  }

  wechatShareReference(destination,ref) {
    if(destination?.channel!=='wechat'||destination.chatType!=='private'||ref.recordRevision!==1||
       this.policy.identity.principal(destination)!=='person:owner'||this.policy.sourceIsRevoked(ref.id))return null;
    if(this.narrative?.confirmedShares){
      const row=this.narrative.dialogue({...destination,eventId:ref.id});
      const hashOk=row&&(row.narrative.digest===ref.contentHash||(typeof row.narrative.legacyDigest==='string'&&row.narrative.legacyDigest===ref.contentHash));
      return row?.isSelf&&!row.narrative.originId&&row.narrative.chatId===destination.chatId&&
        row.narrative.subject===destination.accountId&&hashOk?[ref.id]:null;
    }
    const row=this.store.db.prepare(`SELECT content_hash FROM dialogue_messages WHERE channel='wechat' AND account_id=?
      AND epoch=? AND conversation_id=? AND event_id=? AND role='assistant' AND speaker_id=account_id
      AND body!='' AND origin_id IS NULL`).get(destination.accountId,destination.epoch,destination.chatId,ref.id);
    return row?.content_hash===ref.contentHash?[ref.id]:null;
  }

  captureWechatExchange(origin,evidence,injectedTraitIds=[]) {
    if(origin.origin!=='proactive'&&origin.kind==='text'&&evidence.kind==='observed-self-message'&&
      evidence.messageId?.startsWith('wxdb:')&&!parseMemoryCommand(origin.text?.trim())&&
      !this.policy.sourceIsRevoked(origin.eventId)&&!this.policy.sourceIsRevoked(evidence.messageId)){
      this.onSelfExchange?.({scope:JSON.stringify(['wechat',origin.accountId,origin.generation,origin.chatType,origin.chatId]),
        inputId:origin.eventId,replyId:evidence.messageId,input:origin.text,reply:evidence.text,at:evidence.observedAt,
        speakerId:origin.senderId,injectedTraitIds});
    }
  }

  recordWechatReply(origin,evidence,{pairGroup=false,pairPrivate=false,injectedTraitIds=[]}={}) {
    if(origin.origin==='proactive')return false;
    if(this.narrative?.source==='yuyu-native'&&(evidence?.kind!=='observed-self-message'||!evidence.messageId?.startsWith('wxdb:')))return false;
    this.captureWechatExchange(origin,evidence,injectedTraitIds);
    if(this.narrative&&parseMemoryCommand(origin.text?.trim()))return false;
    const group=origin.chatType==='group';
    const linked=this.narrative?.source==='yuyu-native'&&(origin.quotedSourceId||origin.groupAnchorId);
    const importance=group?(groupImportance(origin)||(linked?32:0)):groupImportance({...origin,mentionedSelf:true});
    if(group&&(!importance||evidence.kind!=='observed-self-message'||!evidence.messageId?.startsWith('wxdb:')||
      this.policy.sourceIsRevoked(origin.eventId)||this.policy.sourceIsRevoked(evidence.messageId)))return false;
    const recordReply=()=>this.record({channel:'wechat',accountId:origin.accountId,epoch:origin.generation,conversationId:origin.chatId,
      eventId:evidence.messageId,speakerId:origin.accountId,role:'assistant',occurredAt:evidence.observedAt,
      text:evidence.text,originId:origin.eventId,chatType:origin.chatType});
    if(!(group?pairGroup:pairPrivate)||!importance||!this.narrative||
      this.policy.sourceIsRevoked(origin.eventId)||this.policy.sourceIsRevoked(evidence.messageId))return recordReply();
    return this.narrative.batch(()=>{
      this.recordWechatInput(origin);
      const inserted=recordReply();
      this.recordWechatExchange(origin,evidence,importance);
      return inserted;
    });
  }

  recordWechatExchange(origin,evidence,importance) {
    const dialogue=eventId=>this.narrative.dialogue({channel:'wechat',accountId:origin.accountId,epoch:origin.generation,eventId});
    const input=dialogue(origin.eventId);
    const reply=dialogue(evidence.messageId);
    if(!input||!reply||reply.narrative.originId!==origin.eventId||input.isSelf||!reply.isSelf||input.narrative.subject!==origin.senderId||
      input.narrative.chatId!==origin.chatId||reply.narrative.chatId!==origin.chatId)return;
    // Use the already redacted archive text. A changed original cannot
    // supply an exact, safe quote for the derived record.
    const sourceText=origin.text.replace(/\r\n?/g,'\n');
    if(input.text!==sourceText.trim())return;
    const quote=groupMessageText(input.text).slice(0,180).trim();
    const original=clip(sanitizeMemoryText(quote),180), answer=clip(sanitizeMemoryText(reply.text),240);
    if(!original||!answer)return;
    const destination=this.policy.resolveWechat(origin);
    if(!destination)return;
    const group=origin.chatType==='group';
    try{
      this.store.bind({accountId:origin.accountId,chatType:origin.chatType,chatId:origin.chatId,senderId:origin.senderId,destination},
        {kind:'admitted-message',eventId:origin.eventId,text:sourceText,sentAt:origin.sentAt})
        .episode(`${group?'群友':'对方'}：${original}\n羽羽：${answer}`,quote,{
          eventIds:[origin.eventId,evidence.messageId],occurredAt:origin.sentAt,importance,sourceKind:group?'group-exchange':'private-exchange',
        });
    }catch(error){
      if(!String(error?.message).startsWith('内容已撤销'))throw error;
    }
  }

  redactRevoked(){this.redact.run();this.narrative?.redact?.();}

  organizePreference(entry,destination){
    const quote=entry.text.trim();
    if(!destination||!preference.test(quote)||this.policy.sourceIsRevoked(entry.eventId))return;
    const {channel,accountId,epoch,conversationId,speakerId,occurredAt}=entry;
    const before=(localDay(occurredAt)*86400000)-8*3600000;
    const records=this.narrative
      ? this.narrative.conversation({accountId,epoch,chatId:conversationId,chatType:destination.chatType},200)
        .filter(record=>!record.isSelf&&record.narrative.subject===speakerId&&record.text===quote&&Date.parse(record.createdAt)<before)
        .map(fromNarrative)
      : this.priorPreference.all(channel,accountId,epoch,conversationId,speakerId,entry.text,before);
    const prior=records
      .find(row=>!this.policy.sourceIsRevoked(row.event_id));
    if(!prior)return;
    const known=this.samePreference.get(destination.scope,speakerId,quote);
    if(known&&this.policy.isActive(known))return;
    try{
      this.store.bind({accountId,chatType:channel==='coopanion'?'desktop':destination.chatType,chatId:conversationId,
        senderId:speakerId,destination},
        {kind:'admitted-message',eventId:entry.eventId,text:entry.text,sentAt:occurredAt})
        .confirmedPreference(quote,[prior.event_id,entry.eventId]);
    }catch(error){
      if(!String(error?.message).startsWith('内容已撤销'))throw error;
    }
  }

  recordDesktop(destination,items){
    if(this.narrative){
      // 撤回使用独立连接，在主库事务之外先提交阻断记录。
      if(this.narrative.source==='yuyu-native'){
        this.recordDesktopItems(destination,items.filter(item=>item.kind==='withdraw'));
        items=items.filter(item=>item.kind!=='withdraw');
      }
      const mentioned=this.narrative.batch(()=>this.recordDesktopItems(destination,items));
      for(const entry of mentioned.slice(-2))this.onMention?.(entry,destination);
      return;
    }
    return this.recordDesktopItems(destination,items);
  }

  recordDesktopItems(destination,items){
    const {accountId,epoch,chatId,subjectId}=destination;
    const id=(kind,cursor)=>'coopanion:'+JSON.stringify([accountId,epoch,'native-'+kind+':'+cursor]);
    const mentioned=[];
    for(const item of items){
      if(item.kind==='withdraw'){
        this.policy.revokeSource(id('desktop',item.target),'coopanion');
        continue;
      }
      const occurredAt=Date.parse(item.occurredAt);
      const isUser=item.kind==='user';
      const eventId=id(isUser?'desktop':'say',item.cursor);
      const lookup=id=>this.narrative
        ? fromNarrative(this.narrative.dialogue({channel:'coopanion',accountId,epoch,eventId:id}))
        : this.lookup.get('coopanion',accountId,epoch,id);
      const existing=isUser?null:lookup(eventId);
      const exact=isUser||item.replyTo===undefined?null:id('desktop',item.replyTo);
      const originId=existing?.origin_id??(existing?null:exact);
      const source=originId?lookup(originId):null;
      const prior=source?.conversation_id===chatId&&source.speaker_id===subjectId&&source.occurred_at<=occurredAt?source:null;
      const entry={channel:'coopanion',accountId,epoch,conversationId:chatId,eventId,speakerId:isUser?subjectId:accountId,
        role:isUser?'user':'assistant',occurredAt,text:item.text,originId:prior?.event_id??exact};
      const inserted=this.record(entry);
      if(isUser){
        this.organizePreference(entry,destination);
        if(inserted)mentioned.push(entry);
      }
      if(!exact||!prior?.body||prior.event_id!==exact||parseMemoryCommand(prior.body)||this.policy.sourceIsRevoked(eventId)||this.policy.sourceIsRevoked(prior.event_id))continue;
      const delivered=this.narrative?lookup(eventId)?.body:item.text;
      this.onSelfExchange?.({scope:JSON.stringify(['coopanion',accountId,epoch,chatId]),inputId:prior.event_id,
        replyId:eventId,input:prior.body,reply:delivered,at:occurredAt,speakerId:subjectId});
      const original=sanitizeMemoryText(prior.body).slice(0,220).trim(), reply=sanitizeMemoryText(delivered).slice(0,260).trim();
      if(!original||!reply)continue;
      try{
        this.store.bind({accountId,chatType:'desktop',chatId,senderId:subjectId,destination},
          {kind:'admitted-message',eventId:prior.event_id,text:prior.body,sentAt:prior.occurred_at})
          .episode(`主人：${original}\n羽羽：${reply}`,prior.body.slice(0,220).trim(),
            {eventIds:[prior.event_id,eventId],importance:45,sourceKind:'desktop-exchange'});
      }catch(error){
        if(!String(error?.message).startsWith('内容已撤销'))throw error;
      }
    }
    return mentioned;
  }

  importWechat(ledger,config,{canRememberGroup=()=>false}={}){
    const key='dialogue_wechat_import_v1:'+JSON.stringify([config.accountId,config.generation]);
    if(this.store.meta(key))return;
    const inputs=ledger.db.prepare(`SELECT i.payload FROM inbox i
      WHERE json_extract(i.payload,'$.accountId')=? AND json_extract(i.payload,'$.generation')=?
      AND (json_extract(i.payload,'$.groupAnchorId') IS NOT NULL
        OR EXISTS (SELECT 1 FROM event_work w WHERE w.event_id=i.event_id))`);
    const replies=ledger.db.prepare(`SELECT i.payload,o.result FROM outbox o JOIN inbox i USING(event_id)
      WHERE o.status='confirmed' AND o.account_id=? AND json_extract(i.payload,'$.generation')=?`);
    const importRecords=()=>{
      for(const {payload} of inputs.iterate(config.accountId,config.generation)){
        const event=JSON.parse(payload);
        if(event.chatType!=='group'||canRememberGroup(event.chatId))this.recordWechatInput(event);
      }
      for(const {payload,result} of replies.iterate(config.accountId,config.generation)){
        const evidence=JSON.parse(result)?.evidence;
        const origin=JSON.parse(payload);
        if(origin.origin!=='proactive'&&evidence?.kind==='observed-self-message'&&(origin.chatType!=='group'||canRememberGroup(origin.chatId)))
          this.recordWechatReply(origin,evidence);
      }
    };
    if(this.narrative)this.narrative.batch(importRecords);
    else this.store.tx(importRecords);
    this.store.setMeta(key,'1');
  }

  migrateNarrative(){
    const native=this.narrative?.source==='yuyu-native';
    const key=native?'native_narrative_dialogue_v1':'surfcore_narrative_dialogue_v1';
    if(!this.narrative||this.store.meta(key))return;
    const rows=this.store.db.prepare(`SELECT d.*,origin.body AS origin_body FROM dialogue_messages d
      LEFT JOIN dialogue_messages origin ON origin.channel=d.channel AND origin.account_id=d.account_id
        AND origin.epoch=d.epoch AND origin.event_id=d.origin_id
      WHERE d.body!='' ORDER BY d.occurred_at,d.rowid`);
    this.narrative.batch(()=>{
      for(const row of rows.iterate()){
        if(!native&&row.channel==='wechat'&&row.role==='assistant'&&!row.origin_id)continue;
        if(parseMemoryCommand(row.origin_body?.trim()))continue;
        this.record({channel:row.channel,accountId:row.account_id,epoch:row.epoch,conversationId:row.conversation_id,
          eventId:row.event_id,speakerId:row.speaker_id,role:row.role,occurredAt:row.occurred_at,text:row.body,originId:row.origin_id});
      }
    });
    this.store.setMeta(key,'1');
  }
}

function fromNarrative(record){
  return record&&{event_id:record.narrative.eventId,origin_id:record.narrative.originId,body:record.text,
    conversation_id:record.narrative.chatId,speaker_id:record.narrative.subject,
    occurred_at:Date.parse(record.createdAt)};
}

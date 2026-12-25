import {createHash} from 'node:crypto';
import {validateEvent} from '../delivery/ledger.js';
import {looksLikeUnfinished} from './batch-collector.js';

const stamp = event => createHash('sha256').update(JSON.stringify([
  event.accountId,event.generation,event.chatId,event.eventId,event.sourceCursor,event.senderId,
  event.sentAt,event.kind,event.text,event.groupTrigger,event.mentionedSelf===true,
  ...(event.kind==='pat'?[event.patKind??null]:[]),
  ...(event.isQuote?[event.isQuote,event.quotedSourceId,event.quotedSenderId,event.quoteToSelf===true]:[]),
])).digest('hex');

export const groupBatchWait = (direct, unfinished = false) => direct ? (unfinished ? 3000 : 1000) : 2200;

export function groupCaptureAdmission({ledger,now,maxAgeMs,decide,peerFor,observe,mustReply=()=>false,batchReplies=false,inboundCoalesceMs=0,inboundCoalesceMaxWaitMs=8000}){
  ledger.db.exec(`CREATE TABLE IF NOT EXISTS group_capture_grants (
    event_id TEXT PRIMARY KEY, chat_id TEXT NOT NULL, sent_at INTEGER NOT NULL,
    admitted_at INTEGER NOT NULL, digest TEXT NOT NULL, reason TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS group_capture_grants_chat ON group_capture_grants(chat_id,admitted_at);`);
  const read=ledger.db.prepare('SELECT * FROM group_capture_grants WHERE event_id=?');
  const insert=ledger.db.prepare('INSERT INTO group_capture_grants VALUES (?,?,?,?,?,?)');
  // 只在同群已有「尚未开始处理」的待接话准入（IS NULL / received）时折叠后续非直接唤醒，
  // 避免上一轮正在生成（processing）或逐条发气泡（outbox）期间把新来的续聊消息直接拒收并永久划过游标。
  const waiting=ledger.db.prepare(`SELECT 1 FROM group_capture_grants g LEFT JOIN inbox i USING(event_id)
    WHERE g.chat_id=? AND g.admitted_at>=? AND (i.state IS NULL OR i.state='received') LIMIT 1`);
  const firstPending=ledger.db.prepare(`SELECT g.*, json_extract(i.payload,'$.text') AS text FROM group_capture_grants g LEFT JOIN inbox i USING(event_id)
    WHERE g.chat_id=? AND g.admitted_at>=? AND (i.state IS NULL OR i.state='received')
    ORDER BY g.admitted_at,g.rowid LIMIT 1`);
  function reason(event){
    const grant=read.get(event.eventId);
    return grant?.digest===stamp(event)?grant.reason:null;
  }
  return {
    reason,
    admittedAt:eventId=>read.get(eventId)?.admitted_at,
    batchWindow(chatId){
      if(!batchReplies)return null;
      const peer=peerFor(chatId);
      if(peer?.chatType!=='group'||peer.groupMode!=='regular'||peer.replying!==true)return null;
      const time=now();
      const anchor=firstPending.get(chatId,time-maxAgeMs);
      if(!anchor||anchor.reason==='pat')return null;
      const wait=inboundCoalesceMs>0?Math.min(inboundCoalesceMs,inboundCoalesceMaxWaitMs):
        groupBatchWait(anchor.reason==='mentioned',looksLikeUnfinished(anchor.text));
      const until=anchor.admitted_at+wait;
      return time<until?{anchorId:anchor.event_id,sentAt:anchor.sent_at,until}:null;
    },
    admitObserved(eventsOrEvent,wakeReason='model-wake'){
      const list=Array.isArray(eventsOrEvent)?eventsOrEvent:[eventsOrEvent];
      for(const event of list){
        validateEvent(event);
        if(!event.eventId.startsWith('wxdb:')||event.chatType!=='group'||event.kind!=='text')throw new TypeError('无效旁听群消息');
      }
      const time=now();
      let count=0;
      for(const event of list){
        const peer=peerFor(event.chatId);
        if(peer?.chatType!=='group'||peer.replying!==true||event.sentAt<time-maxAgeMs||event.sentAt>time+30_000)continue;
        const previous=read.get(event.eventId);
        if(previous)continue;
        if(waiting.get(event.chatId,time-maxAgeMs))continue;
        insert.run(event.eventId,event.chatId,event.sentAt,time,stamp(event),String(wakeReason||'model-wake'));
        count++;
      }
      return Array.isArray(eventsOrEvent)?count:count>0;
    },
    admit(events){
      for(const event of events){
        validateEvent(event);
        if(!event.eventId.startsWith('wxdb:')||!['sample','mention','conversation','pat'].includes(event.groupTrigger))throw new TypeError('无效群消息候选');
      }
      const accepted=[];
      for(const event of events){
        const time=now();
        const peer=peerFor(event.chatId);
        if(peer?.chatType!=='group'||peer.replying!==true||event.sentAt<time-maxAgeMs||event.sentAt>time+30_000)continue;
        const previous=read.get(event.eventId);
        if(previous){
          if(previous.digest===stamp(event))accepted.push(event.eventId);
          continue;
        }
        observe?.(event,peer);
        if(!['mention','pat'].includes(event.groupTrigger)&&!mustReply(event,peer)&&waiting.get(event.chatId,time-maxAgeMs))continue;
        const wake=decide(event,peer);
        if(!wake)continue;
        insert.run(event.eventId,event.chatId,event.sentAt,time,stamp(event),wake);
        accepted.push(event.eventId);
      }
      return accepted;
    },
    includes(event){
      if(peerFor(event.chatId)?.replying!==true)return false;
      if(event.groupTrigger!=='context')return Boolean(reason(event));
      const anchor=event.groupAnchorId&&read.get(event.groupAnchorId);
      if(!anchor||anchor.chat_id!==event.chatId||event.sentAt<anchor.sent_at-300_000)return false;
      if(event.sentAt<=anchor.sent_at)return true;
      const window=this.batchWindow(event.chatId);
      return event.kind==='text'&&window?.anchorId===anchor.event_id&&event.sentAt<window.until;
    },
  };
}

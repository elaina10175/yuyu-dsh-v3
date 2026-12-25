import {isSecretText} from '../core/policy.js';

/** 唯一的模型侧访问入口：从持久工作与私聊绑定解析身份，不接收模型 scope。 */
export class MemoryGateway {
 constructor({store,ledger,accountId,generation,workspaceId}){Object.assign(this,{store,ledger,accountId,generation,workspaceId});}
 turn(sessionId,requestId){
  const statement=this.ledger.db.prepare(`SELECT w.event_id,w.input_text,w.turn_speakers,i.payload,b.account_id,b.generation,b.chat_type,b.chat_id,b.workspace_id
   FROM event_work w JOIN inbox i ON i.event_id=w.event_id JOIN conversation_bindings b ON b.session_id=w.session_id
   WHERE w.session_id=? AND w.request_id=?`);
  const work=statement.get(sessionId,requestId);
  if(!work||work.account_id!==this.accountId||work.generation!==this.generation||work.workspace_id!==this.workspaceId)throw new Error('未绑定当前微信轮次，记忆入口不可用');
  const event=JSON.parse(work.payload);
  // 私聊和群都走同一套可信联表；群记忆天然被 scope=[accountId,'group',chatId] 隔离在本群。
  if(!['private','group'].includes(event.chatType)
     ||event.accountId!==work.account_id||event.generation!==work.generation||event.chatType!==work.chat_type||event.chatId!==work.chat_id
     ||event.eventId!==work.event_id||!event.eventId.startsWith('wxdb:')||event.kind!=='text')throw new Error('入站证据与会话绑定冲突');
  const principal={accountId:event.accountId,chatType:event.chatType,chatId:event.chatId,senderId:event.senderId};
  const destination=this.store.policy?.resolveWechat(event);
  principal.destination=destination;
  const bound=this.store.bind(principal,{kind:'admitted-message',eventId:event.eventId,text:event.text,sentAt:event.sentAt});
  const checked=method=>(...args)=>{
   if(JSON.stringify(statement.get(sessionId,requestId))!==JSON.stringify(work))throw new Error('可信轮次已变更，旧记忆句柄失效');
   return bound[method](...args);
  };
  let lineSpeakers=null;
  if(typeof work.turn_speakers==='string'&&work.turn_speakers){
   try{const parsed=JSON.parse(work.turn_speakers);if(Array.isArray(parsed))lineSpeakers=parsed;}catch{}
  }
  if(event.chatType==='private'){
   const rows=this.ledger.db.prepare(`SELECT i.payload FROM event_work w
    JOIN json_each(CASE WHEN json_valid(w.batch_source_ids) THEN w.batch_source_ids END) ids
    JOIN inbox i ON i.event_id=ids.value
    WHERE w.event_id=?`).all(event.eventId);
   lineSpeakers=rows.map(row=>JSON.parse(row.payload)).filter(item=>item.origin!=='proactive'&&item.kind==='text'&&
    item.accountId===event.accountId&&item.generation===event.generation&&item.chatType===event.chatType&&
    item.chatId===event.chatId&&item.senderId===event.senderId);
  }
  return{scope:JSON.stringify([event.accountId,event.chatType,event.chatId]),principal,destination,event,bound,
   // 本回合实际喂给模型的正文（含群聊历史行）；成长记事的引文校验以它为准。
   inputText:typeof work.input_text==='string'?work.input_text:null,
   lineSpeakers,
   visible:Object.freeze(Object.fromEntries(['search','recent','get','candidate','rememberExplicit'].map(name=>[name,checked(name)])))};
 }
 groupQuote(turn, quote, boundary){
  if(turn.event.chatType!=='group'||typeof quote!=='string'||!quote.trim()||quote.length>500)return null;
  const {event}=turn;
  const evidence=new Map([[event.eventId,event]]);
  const find=this.ledger.db.prepare('SELECT payload FROM inbox WHERE event_id=?');
  for(const row of turn.lineSpeakers??[]){
   if(row.isSelf||row.section!=='batch'||!row.text?.includes(quote)||evidence.has(row.eventId))continue;
   const item=find.get(row.eventId);
   if(item)evidence.set(row.eventId,JSON.parse(item.payload));
  }
  const matches=[...evidence.values()].filter(item=>item.eventId.startsWith('wxdb:')&&item.origin!=='proactive'&&
   item.accountId===event.accountId&&item.generation===event.generation&&item.chatType==='group'&&
   item.chatId===event.chatId&&item.kind==='text'&&item.text?.includes(quote)&&
   !isSecretText(item.text)&&
   !boundary?.sourceRevoked?.(item.eventId)&&!this.store.policy?.sourceIsRevoked?.(item.eventId));
  return matches.length===1?matches[0]:null;
 }
 forTurn(sessionId,requestId){return this.turn(sessionId,requestId).visible;}
}

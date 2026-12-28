import {createServer} from 'node:http';
import {timingSafeEqual} from 'node:crypto';
import {isReservedProactiveEvent} from './ledger.js';
import {hasRevokedObservation,readWechatSource} from '../adapters/wechat/memory-boundary.js';

// 独立协议组件；不创建模型轮次、不启动 Python。
// registry 模式（dev.63 起）：聊天清单来自自动发现，scope 每次请求现取，
// 未登记的新聊天也能入站——是否回复由 dispatcher 按每条的 replying 决定。
export async function createTransportServer({ledger,accountId,generation,token,allowedChats,registry,onDiscover,boundary,transportFile,dialogue,shareArchive=dialogue,groupAdmission,canRememberGroup=()=>false,canSendProactive=()=>true,pairGroupMemory=false,pairPrivateMemory=false,onDeliveryEvent=null,now=Date.now,maxBytes=524288}){
  if(typeof token!=='string'||Buffer.byteLength(token)<32)throw new TypeError('需要至少 32 字节的专用 token');
  if(!accountId||!generation)throw new TypeError('需要明确账号与代际');
  const secret=Buffer.from('Bearer '+token);
  let paused=false;
  // 兼容两种模式：老的白名单（测试/独立组件）与动态登记簿。
  const staticScope=allowedChats?.map(c=>c.chatType+':'+c.chatId);
  // claim 只发「允许回应」的聊天：replying 关掉的聊天即使账本里还有残留任务也不会被发出去。
  const claimScope=()=>registry?registry.list().filter(chat=>chat.replying).map(chat=>chat.chatType+':'+chat.chatId):staticScope;
  // 入站：登记簿模式下所有格式合法的聊天都可入库（发现晚到的消息不能丢），
  // 白名单模式保持老行为。
  const allowed=event=>registry?true:(!staticScope||staticScope.includes(event.chatType+':'+event.chatId));
  const own=commandId=>{
    const origin=ledger.origin(commandId);
    if(!origin||origin.accountId!==accountId||origin.generation!==generation)throw new Error('command-binding');
    return origin;
  };
  const sourceRevoked=id=>ledger.wechatRevoked(id)||boundary?.sourceRevoked?.(id)===true;
  if(!ledger.contactSourceRevoked)ledger.contactSourceRevoked=sourceRevoked;
  const deliverySources=origin=>{
    if(ledger.wechatRevoked(origin.eventId))return null;
    if(boundary){
      if(!boundary.canReply(origin.eventId))return null;
      const sources=boundary.dependencies(origin.eventId);
      if(sources===null||origin.proactiveKind!=='owner-reminder')return sources;
      const tracked=new Map(sources.map(source=>[source.sourceEventId,source]));
      for(const id of origin.sourceIds??[]){
        if(tracked.has(id))continue;
        const source=boundary.source(id);
        if(!source||source.chatType!=='private'||source.chatId!==origin.chatId||source.senderId!==origin.chatId)return null;
        tracked.set(id,source);
      }
      return [...tracked.values()];
    }
    if(origin.origin==='proactive'){
      if(origin.proactiveKind!=='owner-reminder')return [];
      const sources=(origin.sourceIds??[]).map(id=>readWechatSource(ledger.db,{accountId,generation},id));
      return sources.every(s=>s?.chatType==='private'&&s.chatId===origin.chatId&&s.senderId===origin.chatId)?sources:null;
    }
    const rows=ledger.db.prepare('SELECT event_id FROM absorbed_group_events WHERE parent_event_id=?').all(origin.eventId);
    if(rows.some(row=>ledger.wechatRevoked(row.event_id)))return null;
    const sources=rows.map(row=>readWechatSource(ledger.db,{accountId,generation},row.event_id));
    return sources.every(source=>source?.chatId===origin.chatId&&source.chatType===origin.chatType)?sources:null;
  };
  const proactiveBlock=(origin,row)=>{
    const restriction=ledger.ownerContactBlock({...origin,output:row.text},now(),{sync:true,sourceRevoked});
    if(restriction)return restriction;
    const revokedReminder=origin.proactiveKind==='owner-reminder'&&origin.sourceIds?.some(sourceRevoked);
    const reason=revokedReminder?'proactive-memory-source-changed':ledger.proactiveSuperseded(origin)
      ?'proactive-superseded-by-inbound':!canSendProactive(origin)?'proactive-disabled':null;
    return reason;
  };
  const guardProactive=(row,origin,stage)=>{
    if(origin.origin!=='proactive')return true;
    const reason=proactiveBlock(origin,row);
    if(!reason)return true;
    ledger.cancelProactive(row,reason);
    onDeliveryEvent?.({stage,outcome:'cancelled',chatType:origin.chatType,code:reason,reason});
    return false;
  };
  const server=createServer(async(req,res)=>{
    const reply=(status,value)=>{res.writeHead(status,{'content-type':'application/json; charset=utf-8','cache-control':'no-store','connection':'close'});res.end(JSON.stringify(value));};
    const authorization=Buffer.from(req.headers.authorization??'');
    if(authorization.length!==secret.length||!timingSafeEqual(authorization,secret)||req.headers.origin!==undefined||!/^127\.0\.0\.1:\d+$/.test(req.headers.host??'')){
      reply(401,{error:'unauthorized'});req.resume();return;
    }
    if(req.method!=='POST'||!['/yuyu/v1/revocations','/yuyu/v1/events','/yuyu/v1/claim','/yuyu/v1/defer','/yuyu/v1/executing','/yuyu/v1/receipts','/yuyu/v1/discover','/yuyu/v1/group-admit'].includes(req.url)){
      reply(404,{error:'not-found'});req.resume();return;
    }
    if(req.headers['content-type']?.split(';')[0]!=='application/json'){reply(415,{error:'json-required'});req.resume();return;}
    let size=0;
    try{
      const parts=[];
      for await(const part of req){size+=part.length;if(size>maxBytes){reply(413,{error:'body-too-large'});req.resume();return;}parts.push(part);}
      let body;try{body=JSON.parse(Buffer.concat(parts).toString('utf8'));}catch{reply(400,{error:'invalid-json'});return;}
      if(body?.version!==1||body.accountId!==accountId||body.generation!==generation){reply(409,{error:'binding-mismatch'});return;}
      if(paused&&req.url==='/yuyu/v1/executing'&&body.recheck===true){
        reply(200,{version:1,commandId:body.commandId,leaseId:body.leaseId,executing:false,cancelled:true,reason:'paused'});return;
      }
      if(paused&&req.url!=='/yuyu/v1/receipts'){reply(503,{error:'paused'});return;}
      let result;
      switch(req.url){
        case '/yuyu/v1/revocations':{
          const notice=body.revocation;
          if(notice?.accountId!==accountId||notice.generation!==generation||!allowed(notice))
            throw new TypeError('invalid-revocation-binding');
          const receiver=boundary??{hasRevokedObservation:item=>hasRevokedObservation(transportFile,item)};
          result=ledger.revokeWechatSource(notice,receiver,now());
          break;
        }
        case '/yuyu/v1/events':
          if(!Array.isArray(body.events)||!body.events.length||body.events.length>100||body.events.some(e=>e?.accountId!==accountId||e.generation!==generation||!allowed(e)||e.kind==='revoked'||e.source==='operator-self-test'||isReservedProactiveEvent(e)))throw new TypeError('invalid-events');
          const accepted=body.events.filter(event=>!groupAdmission||event.chatType!=='group'||groupAdmission.includes(event));
          const receipts=new Map(ledger.receive(accepted,now()).map((receipt,index)=>[accepted[index],receipt]));
          result={receipts:body.events.map(event=>receipts.get(event)??{eventId:event.eventId,durable:true,duplicate:false,ignored:true})};
          const archiveInputs=()=>{for(const event of accepted){
            if(receipts.get(event)?.duplicate===true)continue;
            if(registry?.get(event.chatId)?.replying&&(event.chatType==='private'&&event.senderId===event.chatId||
              event.chatType==='group'&&event.groupTrigger&&canRememberGroup(event.chatId)))dialogue?.recordWechatInput(event);
          }};
          if(dialogue?.narrative)dialogue.narrative.batch(archiveInputs);
          else archiveInputs();
          break;
        case '/yuyu/v1/group-admit':
          if(!groupAdmission||!Array.isArray(body.events)||body.events.length>100||
            body.events.some(event=>event?.accountId!==accountId||event.generation!==generation||!allowed(event)||event.kind==='revoked'||isReservedProactiveEvent(event))||
            (body.batchChatId!==undefined&&(body.events.length||typeof body.batchChatId!=='string')))
            throw new TypeError('invalid-group-candidates');
          if(body.batchChatId!==undefined){
            result={window:groupAdmission.batchWindow?.(body.batchChatId)??null};
            break;
          }
          result=body.events.length?{accepted:groupAdmission.admit(body.events)}
            :{chats:registry?.list().filter(chat=>chat.chatType==='group'&&chat.replying).map(chat=>chat.chatId)??[]};
          break;
        case '/yuyu/v1/discover':{
          // transport 的自动发现上报：登记新聊天，宿主据此懒建会话。
          // 允许空数组（本次没有任何新聊天）——重复上报是常态，登记是幂等的。
          if(!Array.isArray(body.chats)||body.chats.length>500)throw new TypeError('invalid-chats');
          const rawChats=body.chats.filter(chat=>chat&&typeof chat.chatId==='string'&&chat.chatId&&['private','group'].includes(chat.chatType));
          if(rawChats.length!==body.chats.length)throw new TypeError('invalid-chats');
          const chats=rawChats.map(chat=>{
            if(chat.members===undefined||chat.members===null)return chat;
            if(typeof chat.members!=='object'||Array.isArray(chat.members)){
              const {members:_drop,...rest}=chat;
              return rest;
            }
            const cleanMembers={};
            let count=0;
            for(const [uid,label] of Object.entries(chat.members)){
              if(count>=500)break;
              if(typeof uid==='string'&&uid&&typeof label==='string'){
                cleanMembers[uid]=label.replace(/\s+/gu,' ').trim().slice(0,40);
                count++;
              }
            }
            return Object.keys(cleanMembers).length?{...chat,members:cleanMembers}:(({members:_drop,...rest})=>rest)(chat);
          });
          const applied=onDiscover?await onDiscover(chats):{created:0,updated:0};
          result={discovered:chats.length,created:applied?.created??0,updated:applied?.updated??0};break;
        }
        case '/yuyu/v1/claim':{
          const awaitingRepair=boundary?.prune();
          const row=ledger.claim(accountId,now(),30000,generation,claimScope(),sourceRevoked,awaitingRepair);
          if(!row){result={command:null};break;}
          const origin=own(row.command_id);
          const proactive=origin.origin==='proactive';
          if(!guardProactive(row,origin,'claim')){result={command:null};break;}
          const sources=deliverySources(origin);
          if(sources===null){
            if(['thread-followup','owner-reminder'].includes(origin.proactiveKind)){
              ledger.cancelProactive(row,'memory-boundary-check-failed');
              onDeliveryEvent?.({stage:'claim',outcome:'cancelled',chatType:origin.chatType,code:'memory-boundary-check-failed'});
              result={command:null};break;
            }
            const checkReason=boundary?.sessionCurrent?.(row.session_id)===false?'session-stale-or-repaired':'memory-boundary-check-failed';
            console.warn('[yuyu] claim dropped reply: memory boundary check failed',origin.eventId,row.command_id,checkReason);
            ledger.result({commandId:row.command_id,leaseId:row.lease_id,status:'failed'},now(),null,sourceRevoked);
            ledger.db.prepare('UPDATE outbox SET result=? WHERE command_id=?').run(JSON.stringify({status:'failed',code:'memory-boundary-check-failed',reason:checkReason,evidence:null}),row.command_id);
            onDeliveryEvent?.({stage:'claim',outcome:'failed',chatType:origin.chatType,code:'memory-boundary-check-failed',reason:checkReason,hint:'记忆上下文或授权策略已变化，回复已安全拦截'});
            result={command:null};break;
          }
          const checkedAt=now();
          if(row.expires_at<=checkedAt){
            ledger.releaseExpiredClaim(row,checkedAt,sourceRevoked);
            result={command:null};break;
          }
          result={command:{version:1,commandId:row.command_id,accountId,generation,chatType:origin.chatType,chatId:origin.chatId,kind:'text',text:row.text,
            sourceEventId:origin.eventId,sentAt:origin.sentAt,
            focusPolicy:row.focus_policy,expiresAt:row.expires_at,leaseId:row.lease_id,leaseUntil:row.lease_until,
            ...(proactive?{proactiveOrigin:true,senderId:accountId,anchorText:'',memorySources:sources??[]}
              :{sourceCursor:origin.sourceCursor,senderId:origin.senderId,anchorText:origin.text,...(sources?.length?{memorySources:sources}:{})})}};break;
        }
        case '/yuyu/v1/defer':{
          const origin=own(body.commandId);
          result=ledger.defer({commandId:body.commandId,leaseId:body.leaseId,reason:body.reason,delayMs:body.delayMs},now(),sourceRevoked);
          if(result.deferred){
            onDeliveryEvent?.({stage:'defer',outcome:'deferred',chatType:origin.chatType,code:body.reason??'draft-busy'});
          }
          break;
        }
        case '/yuyu/v1/executing':{
          if(body.recheck===true){
            const {commandId,leaseId}=body;
            result={commandId,leaseId,executing:false,cancelled:true};
            const row=ledger.status(commandId);
            if(row?.status!=='executing'||row.lease_id!==leaseId||row.lease_until<=now()||row.expires_at<=now())break;
            const origin=own(commandId);
            const blocked=origin.origin==='proactive'&&proactiveBlock(origin,row);
            if(blocked)result.reason=blocked;
            else if(registry&&!registry.get(origin.chatId)?.replying)result.reason='replying-disabled';
            else if(boundary&&!boundary.canReply(origin.eventId)){boundary.prune();result.reason='memory-policy-changed';}
            else if(deliverySources(origin)===null)result.reason='memory-boundary-check-failed';
            else if(row.expires_at>now()&&row.lease_until>now())result={commandId,leaseId,executing:true};
            break;
          }
          const origin=own(body.commandId);
          const row=ledger.status(body.commandId);
          if(origin.origin!=='proactive'&&row.status==='cancelled'&&row.lease_id===body.leaseId&&row.executed_at===null){
            result={commandId:body.commandId,leaseId:body.leaseId,executing:false,cancelled:true};break;
          }
          if(origin.origin==='proactive'){
            if(row.status!=='leased'||row.lease_id!==body.leaseId)throw new Error('command-lease');
            if(!guardProactive(row,origin,'executing')){
              result={commandId:row.command_id,leaseId:row.lease_id,executing:false};break;
            }
            if(['thread-followup','owner-reminder'].includes(origin.proactiveKind)&&deliverySources(origin)===null){
              ledger.cancelProactive(row,'memory-boundary-check-failed');
              onDeliveryEvent?.({stage:'executing',outcome:'cancelled',chatType:origin.chatType,code:'memory-boundary-check-failed'});
              result={commandId:row.command_id,leaseId:row.lease_id,executing:false};break;
            }
          }
          if(registry&&!registry.get(origin.chatId)?.replying)throw new Error('replying-disabled');
          if(boundary&&!boundary.canReply(origin.eventId)){boundary.prune();throw new Error('memory-policy-changed');}
          result=ledger.executing(body.commandId,body.leaseId,now(),{allowCancelled:origin.origin!=='proactive'});break;
        }
        case '/yuyu/v1/receipts':{
          const origin=own(body.receipt?.commandId);
          if(origin.proactiveKind==='thread-followup'&&body.receipt.status==='confirmed'&&
              !/^wxdb:[a-f0-9]{64}$/u.test(body.receipt.evidence?.messageId)){
            throw new TypeError('invalid-thread-followup-proof');
          }
          const proof=body.receipt.evidence;
          const changedSource=body.receipt.status==='failed'&&proof?.kind==='changed-memory-source'&&typeof proof.sourceEventId==='string'
            ? proof.sourceEventId : null;
          result=ledger.result(body.receipt,now(),proof=>{
            boundary?.recordThreadFollowup?.(origin,proof,body.receipt.commandId);
            const peer=registry?.get(origin.chatId)??allowedChats?.find(chat=>chat.chatId===origin.chatId&&chat.chatType==='private');
            if(origin.origin==='proactive'&&origin.chatType==='private'&&origin.proactiveKind==='bili-share'&&
                peer?.chatType==='private'&&peer.isMaster===true&&/^wxdb:[a-f0-9]{64}$/u.test(proof.messageId)){
              shareArchive?.recordWechatShare?.(origin,proof);
            }
          },changedSource&&boundary?null:id=>id===changedSource||sourceRevoked(id));
          if((dialogue||shareArchive)&&!sourceRevoked(origin.eventId)&&origin.origin!=='proactive'&&body.receipt.status==='confirmed'&&proof?.kind==='observed-self-message'&&
            (origin.chatType!=='group'||canRememberGroup(origin.chatId))){
            const work=ledger.db.prepare('SELECT injected_trait_ids FROM event_work WHERE event_id=?').get(origin.eventId);
            const injectedTraitIds=JSON.parse(work?.injected_trait_ids??'[]');
            if(dialogue)dialogue.recordWechatReply(origin,proof,{pairGroup:pairGroupMemory,pairPrivate:pairPrivateMemory,injectedTraitIds});
            else shareArchive?.captureWechatExchange?.(origin,proof,injectedTraitIds);
          }
          if(changedSource)boundary?.sourceChanged(origin.eventId,changedSource);
          if(!result.duplicate&&(body.receipt.status==='confirmed'||body.receipt.status==='failed')){
            const durationMs=Number.isFinite(proof?.observedAt)&&Number.isFinite(origin.sentAt)?Math.max(0,proof.observedAt-origin.sentAt):null;
            onDeliveryEvent?.({stage:'receipt',outcome:body.receipt.status,chatType:origin.chatType,durationMs,code:body.receipt.status==='failed'?(changedSource?'changed-memory-source':'delivery-failed'):undefined});
          }
          break;
        }
      }
      reply(200,{version:1,...result});
    }catch(error){if(!res.headersSent)reply(error instanceof TypeError?400:409,{error:error instanceof TypeError?'invalid-request':'state-conflict'});}
  });
  server.requestTimeout=10000;server.headersTimeout=10000;
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  return{url:`http://127.0.0.1:${server.address().port}/yuyu/v1`,pause(){paused=true;},async close(){paused=true;server.closeAllConnections();await new Promise((resolve,reject)=>server.close(e=>e?reject(e):resolve()));}};
}

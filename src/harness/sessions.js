import {selectBoundTurn,selectFinalReply,lastRawChunk} from './final-reply.js';
import {isSilentReply} from '../text/silence.js';
import { randomUUID } from 'node:crypto';

export function readOptionalService(ctx,name){
  if(typeof ctx?.get==='function'){
    const found=ctx.get(name);
    if(found!==undefined&&found!==null)return found;
  }
  try{return ctx?.[name]??null;}
  catch{return null;}
}

export function normalizeModelSelection(value){
  if(!value||typeof value!=='object')return null;
  const provider=typeof value.provider==='string'?value.provider.trim():'';
  const model=typeof value.model==='string'?value.model.trim():'';
  if(!provider||!model)return null;
  const effort=typeof value.reasoningEffort==='string'?value.reasoningEffort.trim():'';
  return effort?{provider,model,reasoningEffort:effort}:{provider,model};
}

export function selectionFromEvents(events){
  if(!Array.isArray(events))return null;
  for(let i=events.length-1;i>=0;i-=1){
    const evt=events[i];
    if(evt?.type==='model/selection'){
      const sel=normalizeModelSelection(evt.data);
      if(sel)return sel;
    }
    if(evt?.type==='request/header'){
      const cfg=evt.data?.header?.config;
      const adapterDefaults=evt.data?.header?.adapterDefaults;
      const sel=normalizeModelSelection(cfg?{
        provider:cfg.provider,
        model:cfg.model,
        ...(adapterDefaults?.reasoningEffort===true?{}:{reasoningEffort:cfg.reasoningEffort}),
      }:null);
      if(sel)return sel;
    }
  }
  return null;
}

export class NativeSessions {
  constructor(ctx,{preset='yuyu-v3',lastAssistantStreamChunk=lastRawChunk}={}) {
    this.ctx=ctx;this.preset=preset;this.lastChunk=lastAssistantStreamChunk;
    this.submissions=new Map();
  }
  peekModelSelection(sessionId){
    if(!sessionId)return null;
    const agent=this.ctx?.agents?.get?.(sessionId);
    if(!agent)return null;
    const recorded=normalizeModelSelection(agent.model?.recordedSelection?.());
    if(recorded)return recorded;
    const fromHeader=normalizeModelSelection(agent.session?.requestHeader?.()?.config);
    if(fromHeader)return fromHeader;
    const fromEvents=selectionFromEvents(agent.session?.ownEvents?.());
    if(fromEvents)return fromEvents;
    return null;
  }
  async inspectRaw(sessionId,signal){
    signal?.throwIfAborted?.();
    const attached=this.ctx?.sessions?.get?.(sessionId);
    if(attached!==undefined&&attached?.header&&typeof attached.snapshotEvents==='function'){
      return{
        meta:attached.header,
        inheritedEventCount:attached.inheritedEventCount,
        events:attached.snapshotEvents(),
      };
    }
    const sessionQuery=readOptionalService(this.ctx,'sessionQuery');
    if(typeof sessionQuery?.observeSession==='function'){
      try{
        const obs=await sessionQuery.observeSession(sessionId,{
          ...(signal===undefined?{}:{signal}),
          projectionMode:'none',
        });
        try{
          signal?.throwIfAborted?.();
          if(!obs||obs.header?.cwd===undefined){
            const err=new Error(`session "${sessionId}" not found`);
            err.code='session/not-found';
            throw err;
          }
          return{
            meta:obs.header,
            inheritedEventCount:obs.inheritedEventCount,
            events:obs.events?[...obs.events]:[],
          };
        }finally{
          if(typeof obs?.[Symbol.dispose]==='function')obs[Symbol.dispose]();
          else if(typeof obs?.dispose==='function')obs.dispose();
        }
      }catch(error){
        if(error?.code==='SESSION_QUERY_SESSION_NOT_FOUND'){
          const err=new Error(`session "${sessionId}" not found`);
          err.code='session/not-found';
          throw err;
        }
        throw error;
      }
    }
    if(typeof this.ctx?.sessionController?.inspect==='function'){
      return this.ctx.sessionController.inspect(sessionId,signal);
    }
    throw new Error('宿主缺少会话读取接口（sessionQuery / sessionController.inspect）');
  }
  async readModelSelection(sessionId,signal){
    if(!sessionId)return null;
    signal?.throwIfAborted?.();
    const live=this.peekModelSelection(sessionId);
    if(live)return live;
    try{
      const snapshot=await this.inspectRaw(sessionId,signal);
      signal?.throwIfAborted?.();
      return selectionFromEvents(snapshot?.events)??normalizeModelSelection(snapshot?.meta?.config);
    }catch(error){
      if(signal?.aborted)throw error;
      return null;
    }
  }
  async applyModelSelection(sessionId,selection,signal,{allowGlobalFallback=true}={}){
    const selected=normalizeModelSelection(selection);
    if(!sessionId||!selected)return false;
    signal?.throwIfAborted?.();
    const llm=readOptionalService(this.ctx,'llm');
    if(typeof llm?.resolveCallConfig==='function'){
      try{await llm.resolveCallConfig(selected);}
      catch(error){
        if(signal?.aborted)throw error;
        this.ctx?.logger?.warn?.(`[yuyu] skip inheriting unavailable model ${selected.provider}/${selected.model}: ${error?.message??error}`);
        return false;
      }
    }
    signal?.throwIfAborted?.();
    let agent=this.ctx?.agents?.get?.(sessionId);
    if(!agent&&typeof this.ctx?.sessionController?.resolveAgent==='function'){
      try{
        const resolved=await this.ctx.sessionController.resolveAgent(sessionId);
        if(!resolved?.error)agent=resolved?.agent??this.ctx?.agents?.get?.(sessionId);
      }catch(error){
        if(signal?.aborted)throw error;
      }
    }
    signal?.throwIfAborted?.();
    if(typeof agent?.model?.select==='function'){
      agent.model.select(selected);
      try{await this.flushLive(sessionId,signal);}catch(error){if(signal?.aborted)throw error;}
      return true;
    }
    if(allowGlobalFallback&&typeof this.ctx?.sessionController?.selectModel==='function'){
      try{
        await this.ctx.sessionController.selectModel({sessionId,...selected});
        return true;
      }catch(error){
        if(signal?.aborted)throw error;
        this.ctx?.logger?.warn?.(`[yuyu] selectModel fallback failed for ${sessionId}: ${error?.message??error}`);
      }
    }
    return false;
  }
  async inheritModelSelection(fromSessionId,toSessionId,signal){
    if(!fromSessionId||!toSessionId||fromSessionId===toSessionId)return false;
    const selection=await this.readModelSelection(fromSessionId,signal);
    if(!selection)return false;
    return this.applyModelSelection(toSessionId,selection,signal);
  }
  // 群会话可能是从磁盘冷恢复的 agent：agent 还在，但 session 已经不在 live store 里。
  // 这时 flush 会抛 "session ... is not live in this store"，把一轮正常生成的回复判死。
  // 只有同一对象仍在 live store 时才需要持久屏障；否则直接跳过，后面用 inspect 读盘。
  async flushLive(sessionId,signal){
    const attached=this.ctx.agents.get(sessionId);
    if(!attached?.session)return false;
    const session=attached.session;
    if(typeof this.ctx.sessions.get==='function'&&this.ctx.sessions.get(session.id)!==session)return false;
    await this.ctx.sessions.flush(session);
    signal?.throwIfAborted?.();
    return true;
  }
  async createInWorkspace(workspaceId,signal){
    signal.throwIfAborted();
    const created=await this.ctx.sessionController.create({workspaceId,agentPreset:this.preset});
    signal.throwIfAborted();
    if(!created.sessionId||created.agentPreset!==this.preset)throw new Error('宿主未创建所需羽羽 preset 会话');
    return created.sessionId;
  }
  async create(cwd,signal) {
    signal.throwIfAborted();
    const created=await this.ctx.sessionController.create({cwd,agentPreset:this.preset});
    signal.throwIfAborted();
    if(!created.sessionId||created.agentPreset!==this.preset)throw new Error('宿主未创建所需羽羽 preset 会话');
    return created.sessionId;
  }
  // 只回答「这个会话还归不归本 preset」，不抛错：群从测试模式切成常规模式后，
  // 旧绑定指向另一个 preset 的会话，调用方据此重建绑定而不是把消息判死。
  async belongsTo(sessionId,signal) {
    try{await this.inspect(sessionId,signal);return true;}
    catch(error){
      if(error?.code==='session/not-found'||String(error?.message??'').includes('不属于羽羽 preset'))return false;
      throw error;
    }
  }
  async inspect(sessionId,signal) {
    signal.throwIfAborted();
    const snapshot=await this.inspectRaw(sessionId,signal);
    const selected=snapshot.events.filter(e=>e.type==='agent-preset/selected').at(-1)?.data.agentPreset??snapshot.meta.agentPreset;
    if(selected!==this.preset)throw new Error('绑定会话不属于羽羽 preset');
    return snapshot;
  }

  async repairHistory(sessionId,plan,signal) {
    await this.inspect(sessionId,signal);
    let agent=this.ctx.agents.get(sessionId);
    if(!agent){
      const result=await this.ctx.sessionController.resolveAgent(sessionId);
      if(result.error)throw result.error;
      agent=this.ctx.agents.get(sessionId);
    }
    await agent.whenIdle();
    signal.throwIfAborted();
    let mutated=false;
    const retained=await agent.runMaintenance(()=>{
      const session=agent.session;
      const events=session.ownEvents();
      const bySeq=new Map(events.map(event=>[event.seq,event]));
      const unsafe=new Set(plan.requests.filter(request=>!request.safe).flatMap(request=>request.requestIds));
      const nodes=[...session.surface.nodes];
      const isRepairNote=event=>event?.data?.source?.kind==='plugin:yuyu-source-repair';
      const hasUnsafeOrigin=(seq,seen=new Set())=>{
        if(seen.has(seq))return false;
        seen.add(seq);
        const event=bySeq.get(seq);
        if(!event||event.type==='system/message'||isRepairNote(event))return false;
        if(event.type==='user/message'&&unsafe.has(event.data?.source?.rpcId))return true;
        return Boolean(event.sourceEventSeqs?.some(src=>hasUnsafeOrigin(src,seen)));
      };
      const start=nodes.findIndex(seq=>{
        const event=bySeq.get(seq);
        if(!event||event.type==='system/message')return false;
        return !plan.preserve||hasUnsafeOrigin(seq);
      });
      if(start>=0){
        const shadowed=nodes.slice(start);
        if(shadowed.length){
          session.append('user/message',{
            id:randomUUID(),role:'user',source:{kind:'plugin:yuyu-source-repair'},
            content:[{type:'text',text:'【上下文已更新】受撤回或权限变化影响的历史片段已清理，请依据保留的对话和当前消息继续。'}],
          },{surfaceOp:{op:'replace',startSeq:shadowed[0],endSeq:shadowed.at(-1)},sourceEventSeqs:shadowed});
          mutated=true;
        }
      }
      // Compacted nodes still depend on the messages they summarize. Keep
      // those source proofs even when their original RPC is no longer visible.
      const kept=new Set();
      const visited=new Set();
      const collect=seq=>{
        if(visited.has(seq))return;
        visited.add(seq);
        const event=bySeq.get(seq);
        if(!event||isRepairNote(event))return;
        if(event.type==='user/message'&&event.data.source?.kind==='user')kept.add(event.data.source.rpcId);
        for(const source of event.sourceEventSeqs??[])collect(source);
      };
      for(const seq of session.surface.nodes)collect(seq);
      return [...kept];
    });
    // Flush before acknowledging the repaired projection in the host ledger.
    if(mutated){
      const candidates=[agent.ctx?.get?.('sessions'),this.ctx.sessions].filter(Boolean);
      const store=candidates.find(s=>typeof s.get!=='function'||s.get(agent.session.id)===agent.session);
      if(store)await store.flush(agent.session);
      else if(typeof agent.session.flush==='function')await agent.session.flush();
    }
    signal.throwIfAborted();
    return retained;
  }
  async submit({sessionId,requestId,text},signal) {
    signal.throwIfAborted();
    if(!requestId||typeof text!=='string'||!text.trim())throw new TypeError('输入身份和文字不能为空');
    const key=JSON.stringify([sessionId,requestId]);
    const prior=this.submissions.get(key);
    if(prior){
      if(prior.text!==text)throw new Error('同一 requestId 的输入内容冲突');
      const result=await prior.promise;signal.throwIfAborted();return{...result,duplicate:true};
    }
    const promise=(async()=>{
      const snapshot=await this.inspect(sessionId,signal);
      // 原生去重只检查当前 inbox 和 user/message；本层还核对已经持久记账的
      // inbox 插入，覆盖“已领取但尚未写入用户消息”的交接窗口。
      const admitted=[];
      const queues={'next-step':[],'next-turn':[]};
      for(const event of snapshot.events){
        if(event.type==='user/message')admitted.push(event.data);
        if(event.type==='agent/inbox/spliced'){
          admitted.push(...event.data.inserted??[]);
          const queue=queues[event.data.target];
          if(queue)queue.splice(event.data.start,event.data.removedCount??0,...event.data.inserted??[]);
        }
      }
      const matches=admitted.filter(m=>m.source?.kind==='user'&&m.source.rpcId===requestId);
      if(matches.some(m=>m.content.filter(b=>b.type==='text').map(b=>b.text).join('')!==text))throw new Error('同一 requestId 的输入内容冲突');
      const own=m=>m.source?.kind==='user'&&m.source.rpcId===requestId;
      const hasUser=snapshot.events.some(e=>e.type==='user/message'&&own(e.data));
      const hasQueued=Object.values(queues).some(q=>q.some(own));
      // 正常卸载会清空原生 inbox。只有历史插入而未写 user/message 的项，可以重交接；
      // 活跃轮次里 queue→user 的间隙仍按已准入处理。
      const live=this.ctx.agents.get(sessionId);
      const gap=matches.length&&live?.status==='running';
      const known=hasUser||hasQueued||gap;
      let shouldAdmit=!known;
      if(hasQueued&&!live){
        const state=selectFinalReply(snapshot.events,requestId,this.lastChunk);
        if(['absent','pending'].includes(state.status)){
          const resumed=await this.ctx.sessionController.resolveAgent(sessionId);
          if(resumed.error)throw resumed.error;
          signal.throwIfAborted();
          // rc.2 的冷恢复可能保留 inbox 但不唤醒 idle 循环。通过公开队列 API
          // 只移除自己尚未消费的一项，再以相同 requestId 准入；不调用私有 kick。
          const agent=this.ctx.agents.get(sessionId);
          const queued=[...agent.inbox.nextTurn,...agent.inbox.nextStep].filter(own);
          if(agent.status==='idle'&&queued.length===1){
            try{
              await this.ctx.sessionController.updateQueue({sessionId,itemId:queued[0].id,action:{kind:'remove'}});
              shouldAdmit=true;
            }catch(error){if(error.code!=='session/queue-item-not-found')throw error;}
          }else if(queued.length>1)throw new Error('同一 requestId 存在多个待消费项');
        }
      }
      const result=shouldAdmit?await this.ctx.sessionController.prompt({sessionId,requestId,content:[{type:'text',text}],clientTimeZone:'Asia/Shanghai'},signal):
        {accepted:true,duplicate:true,status:'handoff-recorded'};
      await this.flushLive(sessionId,signal);
      signal.throwIfAborted();return result;
    })();
    this.submissions.set(key,{text,promise});
    try{return await promise;}finally{if(this.submissions.get(key)?.promise===promise)this.submissions.delete(key);}
  }
  activeTurn(sessionId,requestId,call) {
    const session=this.ctx.agents.get(sessionId)?.session;
    if(!session)return null;
    const bound=selectBoundTurn(session.ownEvents(),requestId,{active:true});
    if(bound.status!=='ready')return null;
    if(!call)return bound.turnId;
    const assistant=bound.turn.events.findLast(event=>event.type==='assistant/message'&&String(event.data.turn)===bound.turnId);
    if(!assistant?.data.message.content.some(block=>block.type==='tool-call'&&block.id===call.id&&block.name===call.name))return null;
    return bound.turnId;
  }

  hasActiveRequest(sessionId,requestId) {
    const session=this.ctx.agents.get(sessionId)?.session;
    if(!session)return false;
    const bound=selectBoundTurn(session.ownEvents(),requestId,{active:true});
    return bound.status==='ready'||(bound.status==='rejected'&&bound.reason==='mixed-input-sources');
  }

  async final(sessionId,requestId,signal,{toolOnly=false}={}) {
    const select=toolOnly?events=>{
      const result=selectBoundTurn(events,requestId);
      if(result.status!=='ready')return result;
      const assistant=result.turn.events.findLast(event=>event.type==='assistant/message'&&event.data.turn===result.turn.id);
      const text=assistant?.data.message.content.filter(block=>block.type==='text').map(block=>block.text).join('\n').trim();
      const strict=selectFinalReply(events,requestId,this.lastChunk);
      return {
        status:'ready',
        turnId:result.turnId,
        hasPlainAnswer:Boolean(text&&!isSilentReply(text)),
        safePlainText:strict.status==='ready'?strict.text:'',
        plainRejectedReason:strict.status==='rejected'?strict.reason:null,
      };
    }:events=>selectFinalReply(events,requestId,this.lastChunk);
    let snapshot=await this.inspect(sessionId,signal);
    const candidate=select(snapshot.events);
    if(candidate.status!=='ready')return candidate;
    // 轮次完成和可从磁盘恢复是不同事实，出站入库前等待持久屏障；
    // 冷恢复的群会话不在 live store 里时跳过 flush，避免把 ready 回复判死。
    if(await this.flushLive(sessionId,signal)){
      snapshot=await this.inspect(sessionId,signal);
    }
    return select(snapshot.events);
  }
}

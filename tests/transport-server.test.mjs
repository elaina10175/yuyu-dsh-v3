import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createServer,request as httpRequest} from 'node:http';
import {spawn} from 'node:child_process';
import {Ledger} from '../src/delivery/ledger.js';
import {ChatRegistry} from '../src/delivery/chat-registry.js';
import {createTransportServer} from '../src/delivery/transport-server.js';
import {analyzeLatency} from '../scripts/wechat-reply-latency.mjs';
const token='fixture-only-'.padEnd(48,'x');
const binding={version:1,accountId:'fixture-account',generation:'epoch-a'};
const event=(id='event-a',chatId='chat-a')=>({...binding,eventId:id,chatType:'group',chatId,senderId:'sender-a',sourceCursor:id,sentAt:1000,kind:'text',text:'同一句话'});
async function fixture(t,options={}){
  const root=mkdtempSync(path.join(tmpdir(),'yuyu-protocol-'));const ledger=new Ledger(path.join(root,'ledger.sqlite'));
  const clock={value:2000};const server=await createTransportServer({ledger,...binding,token,now:()=>clock.value,...options});
  t.after(async()=>{await server.close();ledger.close();rmSync(root,{recursive:true,force:true});});
  const post=async(route,payload={},headers={})=>{const response=await fetch(server.url+'/'+route,{method:'POST',headers:{'authorization':'Bearer '+token,'content-type':'application/json',...headers},body:JSON.stringify({...binding,...payload})});return{status:response.status,body:await response.json()};};
  return{root,ledger,clock,server,post};
}
const enqueue=(ledger,id='event-a')=>ledger.enqueue({eventId:id,sessionId:'fixture-session',turnId:id,texts:['测试回复'],expiresAt:100000});
const proof=(ledger,c)=>({kind:'observed-self-message',messageId:'fixture-msg-'+c.commandId,...Object.fromEntries(['accountId','generation','chatId','chatType'].map(k=>[k,ledger.origin(c.commandId)[k]])),text:c.text,observedAt:3000});

test('分享归档暂时写入失败时允许补报同一送达回执，成功重放不重复归档',async t=>{
 const owner={chatType:'private',chatId:'owner',isMaster:true};
 const archives=[];
 let writeLocked=true;
 const {ledger,post}=await fixture(t,{allowedChats:[owner],shareArchive:{recordWechatShare(origin,evidence){
  assert.equal(origin.proactiveKind,'bili-share');
  if(writeLocked)throw new Error('fixture: memory database busy');
  archives.push(evidence.text);
 }}});
 const eventId='proactive:bili-share:fixture';
 ledger.receiveProactive({...binding,chatType:owner.chatType,chatId:owner.chatId,eventId,sourceCursor:eventId,
  kind:'text',origin:'proactive',proactiveKind:'bili-share',senderId:binding.accountId,text:'内部草稿',sentAt:1000});
 enqueue(ledger,eventId);
 const command=(await post('claim')).body.command;
 const base={commandId:command.commandId,leaseId:command.leaseId};
 assert.equal((await post('executing',base)).body.executing,true);
 const receipt={...base,status:'confirmed',evidence:{...proof(ledger,command),messageId:'wxdb:'+'b'.repeat(64)}};
 assert.equal((await post('receipts',{receipt})).status,409);
 assert.equal(ledger.status(command.commandId).status,'executing');
 assert.equal(ledger.db.prepare('SELECT count(*) n FROM send_evidence').get().n,0);
 writeLocked=false;
 assert.equal((await post('receipts',{receipt})).body.duplicate,false);
 assert.equal((await post('receipts',{receipt})).body.duplicate,true);
 assert.deepEqual(archives,[command.text]);
});

test('本机协议拒绝无 token、浏览器 Origin、错误 host 和远端绑定',async t=>{
 const {post,server}=await fixture(t);
 assert.equal((await post('events',{events:[event()]},{authorization:'Bearer wrong'})).status,401);
 assert.equal((await post('events',{events:[event()]},{origin:'https://untrusted.example'})).status,401);
 const wrongHost=await new Promise((resolve,reject)=>{
  const req=httpRequest(server.url+'/events',{method:'POST',headers:{host:'untrusted.example',authorization:'Bearer '+token,'content-type':'application/json'}},res=>{res.resume();res.on('end',()=>resolve(res.statusCode));});
  req.on('error',reject);req.end(JSON.stringify({...binding,events:[event()]}));
 });assert.equal(wrongHost,401);
 assert.equal((await post('events',{generation:'other',events:[event()]})).status,409);
});
test('HTTP 持久确认丢失后重投只有一份，跨代际批次不提交前半批',async t=>{
 const {ledger,post}=await fixture(t);
 await post('events',{events:[event()]}); // 模拟客户端没有保存本次确认。
 const retry=await post('events',{events:[event()]});assert.equal(retry.body.receipts[0].duplicate,true);
 assert.equal((await post('events',{events:[event('event-b'),{...event('event-c'),generation:'other'}]})).status,400);
 assert.equal(ledger.db.prepare('SELECT count(*) n FROM inbox').get().n,1);
});
test('群观察样本的上下文补传返回持久确认且不重复归档',async t=>{
 const archived=[];
 const dialogue={recordWechatInput:event=>archived.push(event)};
 const registry={get:()=>({replying:true})};
 const {ledger,post}=await fixture(t,{dialogue,registry,canRememberGroup:()=>true});
 const sample={...event(),groupTrigger:'sample',mentionedSelf:false};
 const context={...sample,groupTrigger:'context',groupAnchorId:'wxdb:'+'a'.repeat(64)};
 ledger.receive([sample]);
 dialogue.recordWechatInput(sample);
 const next={...event('event-b'),groupTrigger:'mention',mentionedSelf:true};
 const upload=await post('events',{events:[context,next,next]});
 assert.equal(upload.status,200);
 assert.deepEqual(upload.body.receipts,[
  {eventId:sample.eventId,durable:true,duplicate:true},
  {eventId:next.eventId,durable:true,duplicate:false},
  {eventId:next.eventId,durable:true,duplicate:true},
 ]);
 assert.deepEqual(archived,[sample,next]);
 assert.deepEqual(JSON.parse(ledger.db.prepare('SELECT payload FROM inbox WHERE event_id=?').get(sample.eventId).payload),sample);

 for(const changes of [{text:'fixture edit'},{senderId:'other-sender'},{sentAt:1001},{sourceCursor:'other-cursor'}]){
  assert.equal((await post('events',{events:[{...context,...changes}]})).status,409);
 }
 assert.equal((await post('events',{events:[{...sample,groupTrigger:'conversation'}]})).status,409);
 assert.equal((await post('events',{events:[{...event(),chatType:'private'}]})).status,409);
 assert.deepEqual(archived,[sample,next]);
});
test('宿主授权先持久化、同租约授权重试幂等，过期后不能开始',async t=>{
 const {ledger,post,clock}=await fixture(t);await post('events',{events:[event()]});enqueue(ledger);
 const c=(await post('claim')).body.command;
 const first=await post('executing',{commandId:c.commandId,leaseId:c.leaseId});
 assert.equal(first.body.executing,true);assert.equal(ledger.status(c.commandId).status,'executing');
 assert.deepEqual((await post('executing',{commandId:c.commandId,leaseId:c.leaseId})).body,first.body);
 clock.value=32000;assert.equal((await post('executing',{commandId:c.commandId,leaseId:c.leaseId})).status,409);
});
test('取消先落账时原租约收到 HTTP 200 撤稿，执行先落账时撤稿失败',async t=>{
 const {ledger,post,clock}=await fixture(t);
 for(const executingFirst of [false,true]){
  const id=executingFirst?'executing-first':'cancel-first';
  await post('events',{events:[event(id)]});
  const [commandId]=enqueue(ledger,id);
  ledger.db.prepare('INSERT INTO event_work(event_id,session_id,request_id,created_at,expires_at) VALUES (?,?,?,?,?)')
   .run(id,'fixture-session','request-'+id,clock.value,100000);
  const {command}= (await post('claim')).body;
  const auth={commandId,leaseId:command.leaseId};
  if(executingFirst)assert.equal((await post('executing',auth)).body.executing,true);
  assert.equal(ledger.cancelStaleGroupDraft(id,{now:clock.value,isStale:()=>true}),!executingFirst);
  if(executingFirst){
   assert.equal(ledger.status(commandId).executed_at,clock.value);
   assert.equal((await post('executing',auth)).body.executing,true);
  }else{
   assert.equal((await post('executing',{...auth,leaseId:'wrong-lease'})).status,409);
   const cancelled={status:200,body:{version:1,...auth,executing:false,cancelled:true}};
   assert.deepEqual(await post('executing',auth),cancelled);
   assert.deepEqual(await post('executing',auth),cancelled);
   const receipt={...auth,status:'failed'};
   assert.equal((await post('receipts',{receipt})).body.duplicate,true);
   assert.equal(ledger.status(commandId).status,'cancelled');
   assert.equal(ledger.status(commandId).executed_at,null);
  }
 }
});
test('确认必须匹配本人消息的账号、目标、正文、执行时间，回执可幂等补报',async t=>{
 const {ledger,post}=await fixture(t);await post('events',{events:[event()]});enqueue(ledger);
 const c=(await post('claim')).body.command;await post('executing',{commandId:c.commandId,leaseId:c.leaseId});
 const receipt={commandId:c.commandId,leaseId:c.leaseId,status:'confirmed',evidence:proof(ledger,c)};
 for(const changes of [{chatId:'other'},{generation:'other'},{text:'wrong'},{observedAt:1999}])assert.equal((await post('receipts',{receipt:{...receipt,evidence:{...receipt.evidence,...changes}}})).status,409);
 assert.equal(ledger.status(c.commandId).status,'executing');
 assert.equal((await post('receipts',{receipt})).body.duplicate,false);
 assert.equal((await post('receipts',{receipt})).body.duplicate,true);
 assert.equal((await post('claim')).body.command,null);
});
test('双气泡诊断按宿主首次确认计算间隔，证据时间和回执重放不改变结果',async t=>{
 const {ledger,post,clock}=await fixture(t);
 ledger.receive([{...event(),groupTrigger:'sample'}],1200);
 ledger.db.prepare(`INSERT INTO event_work(event_id,session_id,request_id,created_at,expires_at,wake_reason)
   VALUES ('event-a','fixture-session','rpc-a',1500,100000,'model-wake')`).run();
 ledger.enqueue({eventId:'event-a',sessionId:'fixture-session',turnId:'turn-a',texts:['第一条','第二条'],expiresAt:100000});
 for(const start of [2000,4000]){
  clock.value=start;
  const c=(await post('claim')).body.command;
  const lease={commandId:c.commandId,leaseId:c.leaseId};
  clock.value+=100;
  assert.equal((await post('executing',lease)).body.executing,true);
  const receipt={...lease,status:'confirmed',evidence:{...proof(ledger,c),observedAt:start+500}};
  clock.value=start===2000?2800:5100;
  assert.equal((await post('receipts',{receipt})).body.duplicate,false);
  clock.value+=100;
  assert.equal((await post('receipts',{receipt})).body.duplicate,true);
 }
 const {byTrigger,bubblePairs:pairs}=analyzeLatency({db:ledger.db}).group;
 assert.equal(byTrigger['group:sample'].stagesMs.total.p50,1800);
 assert.equal(pairs.paired,1);
 assert.equal(pairs.missingMarks,1);
 assert.equal(pairs.reclaimedAttempts,null);
 assert.equal(pairs.bubble0ConfirmedToBubble1Claim.p50,1200);
 assert.equal(pairs.bubble0ConfirmedToBubble1Confirmed.p50,2300);
 assert.equal(pairs.bubble1ExecutionToConfirmation.p50,1000);
});
test('同一本人消息 ID 不能确认两个命令；旧代际的待发任务不会分配给新代际',async t=>{
 const {ledger,post}=await fixture(t);await post('events',{events:[event(),event('event-b')]});enqueue(ledger);enqueue(ledger,'event-b');
 const first=(await post('claim')).body.command;await post('executing',{commandId:first.commandId,leaseId:first.leaseId});
 const evidence=proof(ledger,first);await post('receipts',{receipt:{commandId:first.commandId,leaseId:first.leaseId,status:'confirmed',evidence}});
 const second=(await post('claim')).body.command;await post('executing',{commandId:second.commandId,leaseId:second.leaseId});
 assert.equal((await post('receipts',{receipt:{commandId:second.commandId,leaseId:second.leaseId,status:'confirmed',evidence}})).status,409);
 ledger.receive([{...event('old-epoch','other-chat'),generation:'old-epoch'}]);enqueue(ledger,'old-epoch');
 ledger.result({commandId:second.commandId,leaseId:second.leaseId,status:'failed'});
 assert.equal((await post('claim')).body.command,null);
});
test('Python spool→HTTP→宿主账本→虚拟动作→持久回执跨语言闭环',async t=>{
 const revoked=[];
 const {root,ledger,server}=await fixture(t,{boundary:{prune:()=>[],canReply:()=>true,dependencies:()=>[],
   revokeWechatSource:id=>revoked.push(id)}});
 // 待发来源由宿主可信事件派生，fixture 只执行固定模拟动作，不导入微信库。
 ledger.receive([event()]);enqueue(ledger);
 // Drop the TCP response after the real host has committed the request.
 const drops=new Set(['/yuyu/v1/events','/yuyu/v1/receipts','/yuyu/v1/revocations']);
 const upstream=new URL(server.url);
 const proxy=createServer((req,res)=>{
  const forwarded=httpRequest(new URL(req.url,upstream),{
   method:req.method,headers:{...req.headers,host:upstream.host},
  },reply=>{
   if(reply.statusCode===200&&drops.delete(req.url)){
    reply.resume();
    reply.once('end',()=>res.destroy());
    return;
   }
   res.writeHead(reply.statusCode,reply.headers);
   reply.pipe(res);
  });
  forwarded.on('error',()=>res.destroy());
  req.pipe(forwarded);
 });
 await new Promise(resolve=>proxy.listen(0,'127.0.0.1',resolve));
 t.after(()=>new Promise(resolve=>proxy.close(resolve)));
 const faultUrl=`http://127.0.0.1:${proxy.address().port}/yuyu/v1`;
 const python=path.resolve('../whale-girl-3.4.6-full/runtime/python/python.exe');
 const run=await new Promise((resolve,reject)=>{
  const child=spawn(python,['tests/fixtures/transport-roundtrip.py',faultUrl,root],{windowsHide:true,env:{...process.env,YUYU_FIXTURE_TOKEN:token},stdio:['ignore','pipe','pipe']});
  let out='',err='';child.stdout.on('data',b=>out+=b);child.stderr.on('data',b=>err+=b);
  const timeout=setTimeout(()=>{child.kill();reject(new Error('Python fixture timeout'));},15000);
  child.on('error',e=>{clearTimeout(timeout);reject(e);});child.on('exit',code=>{clearTimeout(timeout);resolve({code,out,err});});
 });
 assert.equal(run.code,0,run.err);const result=JSON.parse(run.out);assert.equal(result.virtualActions,1);assert.equal(result.receiptReplays,1);assert.equal(result.pendingReceipts,0);
 assert.equal(drops.size,0);
 assert.equal(revoked.length,1);
 assert.equal(ledger.db.prepare('SELECT state FROM inbox WHERE event_id=?').get(revoked[0]).state,'cancelled');
 assert.equal(ledger.db.prepare('SELECT count(*) n FROM inbox').get().n,2);
 assert.equal(ledger.db.prepare('SELECT count(*) n FROM send_evidence').get().n,1);
 assert.equal(ledger.db.prepare("SELECT count(*) n FROM outbox WHERE status='confirmed'").get().n,1);
});
test('传输请求体超限被拒绝，不落入站记录',async t=>{
 const {ledger,post}=await fixture(t);assert.equal((await post('events',{events:[{...event(),text:'x'.repeat(524288)}]})).status,413);
 assert.equal(ledger.db.prepare('SELECT count(*) n FROM inbox').get().n,0);
});

test('私聊范围同时限制入站和任务领取，暂停后只允许回执补报',async t=>{
 const {ledger,post,server}=await fixture(t,{allowedChats:[{chatType:'group',chatId:'chat-a'}]});
 assert.equal((await post('events',{events:[event('outside','chat-b')]})).status,400);
 assert.equal((await post('events',{events:[{...event(),source:'operator-self-test'}]})).status,400);
 ledger.receive([event('outside','chat-b')]);enqueue(ledger,'outside');
 assert.equal((await post('claim')).body.command,null);
 await post('events',{events:[event()]});enqueue(ledger);
 const c=(await post('claim')).body.command;assert.equal(c.anchorText,event().text);
 await post('executing',{commandId:c.commandId,leaseId:c.leaseId});server.pause();
 assert.equal((await post('claim')).status,503);
 assert.equal((await post('events',{events:[event('after-pause')]})).status,503);
 assert.equal((await post('receipts',{receipt:{commandId:c.commandId,leaseId:c.leaseId,status:'confirmed',evidence:proof(ledger,c)}})).status,200);
});

test('登记簿模式：未知聊天也能入站，但只有开了回应的才发任务',async t=>{
 const root=mkdtempSync(path.join(tmpdir(),'yuyu-registry-'));
 const ledger=new Ledger(path.join(root,'ledger.sqlite'));
 const registry=new ChatRegistry({ledger,accountId:binding.accountId,generation:binding.generation,
   seeds:[{chatType:'group',chatId:'chat-a',displayName:'甲群',focusPolicy:'background-only',groupMode:'regular'}]});
 const discovered=[];
 const server=await createTransportServer({ledger,...binding,token,now:()=>2000,registry,onDiscover:async chats=>{
   discovered.push(...chats);return registry.upsertDiscovered(chats);}});
 t.after(async()=>{await server.close();ledger.close();rmSync(root,{recursive:true,force:true});});
 const post=async(route,payload={})=>{const response=await fetch(server.url+'/'+route,{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify({...binding,...payload})});return{status:response.status,body:await response.json()};};

 // 种子聊天按配置就是「回」，所以它的任务能被领取。
 ledger.receive([event('event-a','chat-a')]);enqueue(ledger,'event-a');
 const first=(await post('claim')).body.command;
 assert.equal(first.chatId,'chat-a');
 // 账本对同一账号是全局串行的：这条任务没落地前，后面的 claim 一律返回 null。
 // 这里直接把它标成已送达，模拟 transport 完成，避免用它掩盖下面要验证的行为。
 ledger.db.prepare("UPDATE outbox SET status='confirmed' WHERE command_id=?").run(first.commandId);

 // 未登记的聊天：入站照样收（发现晚到也不能丢消息），但不会发任务。
 assert.equal((await post('events',{events:[event('event-new','chat-new')]})).status,200);
 assert.equal(ledger.db.prepare('SELECT count(*) n FROM inbox').get().n,2);
 ledger.enqueue({eventId:'event-new',sessionId:'fixture-session',turnId:'event-new',texts:['x'],expiresAt:100000});
 assert.equal((await post('claim')).body.command,null);

 // 发现上报把它登记进登记簿：默认不回，仍然不发任务；打开回应后才发。
 const found=await post('discover',{chats:[{chatId:'chat-new',chatType:'group',displayName:'新群'}]});
 assert.deepEqual({...found.body},{version:1,discovered:1,created:1,updated:0});
 assert.equal(registry.get('chat-new').replying,false);
 assert.equal((await post('claim')).body.command,null);
 registry.setReplying('group','chat-new',true);
 assert.equal((await post('claim')).body.command.chatId,'chat-new');
 assert.equal(discovered.length,1);

 // 重复上报是幂等的，不算新发现。
 assert.deepEqual({...((await post('discover',{chats:[{chatId:'chat-new',chatType:'group',displayName:'新群'}]})).body)},{version:1,discovered:1,created:0,updated:0});
 // 非法聊天清单整批拒绝。
 assert.equal((await post('discover',{chats:[{chatId:'x',chatType:'channel'}]})).status,400);
 assert.equal((await post('discover',{chats:'nope'})).status,400);
});

test('同秒禁推在领取、授权、末次复核均生效，已执行与未知保持对账状态', async t => {
  for (const phase of ['claim', 'executing', 'recheck', 'unknown']) {
    const { ledger, post } = await fixture(t);
    const owner = { chatId: 'owner', chatType: 'private', isMaster: true };
    new ChatRegistry({ ...binding, ledger, seeds: [owner] });
    const eventId = 'proactive:bili-share:current';
    ledger.receiveProactive({ ...binding, eventId, sourceCursor: eventId, chatId: owner.chatId, chatType: 'private',
      senderId: binding.accountId, kind: 'text', origin: 'proactive', proactiveKind: 'bili-share', text: '视频', sentAt: 1000 }, 1000);
    enqueue(ledger, eventId);
    const cmd = phase !== 'claim' && (await post('claim')).body.command;
    const permit = cmd && { commandId: cmd.commandId, leaseId: cmd.leaseId };
    if (['recheck', 'unknown'].includes(phase)) assert.equal((await post('executing', permit)).body.executing, true);
    if (phase === 'unknown') ledger.result({ ...permit, status: 'unknown' }, 2000);
    const control = { ...event('wxdb:owner', owner.chatId), chatType: 'private', senderId: owner.chatId, text: '别给我推视频了' };
    assert.equal((await post('events', { events: [control] })).status, 200);
    if (phase === 'claim' || phase === 'unknown') assert.equal((await post('claim')).body.command, null);
    else assert.equal((await post('executing', { ...permit, recheck: phase === 'recheck' })).body.executing, false);
    assert.equal(ledger.db.prepare('SELECT status FROM outbox').get().status,
      phase === 'unknown' ? 'unknown' : phase === 'recheck' ? 'executing' : 'cancelled');
  }
});

test('撤回路由核对账号、代际、原行与时间，拒绝伪造并幂等保留待核对回执',async t=>{
  const {createHash}=await import('node:crypto');
  for(const phase of ['leased','executing','unknown','confirmed']){
    const revoked=[];
    const boundary={revokeWechatSource:id=>revoked.push(id),prune:()=>[],canReply:()=>true,dependencies:()=>[]};
    const {ledger,post}=await fixture(t,{boundary});
    const chatId='a@chatroom',shard='message\\message_0.db',localId=7;
    const id='wxdb:'+createHash('sha256').update(JSON.stringify([binding.accountId,binding.generation,chatId,shard,localId])).digest('hex');
    const original={...event(id,chatId),sourceCursor:JSON.stringify({localId,shard})};
    const notice={...binding,chatId,chatType:'group',sentAt:1000,shard,localId,kind:'revoked',sourceEventId:id,eventId:'revoke:'+id};
    assert.equal((await post('events',{events:[{...original,kind:'revoked'}]})).status,400);
    assert.equal((await post('revocations',{revocation:notice})).status,400);
    assert.equal((await post('events',{events:[original]})).status,200);
    for(const change of [{generation:'other'},{accountId:'other'},{sentAt:1001},{chatId:'b@chatroom'},{chatType:'private'},
      {sourceEventId:'other'},{eventId:'other'},{shard:'other'},{localId:8}])
      assert.equal((await post('revocations',{revocation:{...notice,...change}})).status,400);
    assert.equal((await post('revocations',{revocation:notice},{authorization:'wrong'})).status,401);
    assert.deepEqual(revoked,[]);
    const [commandId]=enqueue(ledger,id);
    const command=(await post('claim')).body.command;
    const permit={commandId,leaseId:command.leaseId};
    if(phase!=='leased')await post('executing',permit);
    const receipt={...permit,status:'confirmed',evidence:proof(ledger,command)};
    if(phase==='unknown')await post('receipts',{receipt:{...permit,status:'unknown'}});
    if(phase==='confirmed')await post('receipts',{receipt});
    for(const duplicate of [false,true]){
      const {body}=await post('revocations',{revocation:notice});
      assert.deepEqual(body,{version:1,eventId:notice.eventId,durable:true,duplicate});
    }
    assert.deepEqual(revoked,[id]);
    assert.equal(ledger.status(commandId).status,phase==='leased'?'cancelled':phase);
    if(phase!=='leased'){
      assert.equal((await post('receipts',{receipt})).status,200);
      assert.equal(ledger.status(commandId).status,'confirmed');
    }
    assert.equal((await post('claim')).body.command,null);
  }
});

test('到期毫秒不再领取、授权或通过末次复核',async t=>{
  for(const phase of ['claim','authorize','recheck']){
    const {ledger,post,clock}=await fixture(t);
    ledger.receive([event()]);
    const [commandId]=enqueue(ledger);
    clock.value=99999;
    const command=phase!=='claim'&&(await post('claim')).body.command;
    const permit={commandId,leaseId:command?.leaseId};
    if(phase==='recheck')await post('executing',permit);
    clock.value=100000;
    if(phase==='claim')assert.equal((await post('claim')).body.command,null);
    else if(phase==='authorize')assert.equal((await post('executing',permit)).status,409);
    else assert.equal((await post('executing',{...permit,recheck:true})).body.executing,false);
  }
});

test('记忆关闭时仍确认并持久化可信撤回，再启用后仅向原账号代际补同步',async t=>{
  const {createHash}=await import('node:crypto');
  const {ledger,post}=await fixture(t);
  const chatId='owner',shard='fixture.db',localId=2;
  const id='wxdb:'+createHash('sha256').update(JSON.stringify([binding.accountId,binding.generation,chatId,shard,localId])).digest('hex');
  const original={...event(id,chatId),chatType:'private',senderId:chatId,sourceCursor:JSON.stringify({shard,localId})};
  const notice={...binding,chatId,chatType:'private',sentAt:original.sentAt,shard,localId,kind:'revoked',sourceEventId:id,eventId:'revoke:'+id};
  await post('events',{events:[original]});
  const [commandId]=enqueue(ledger,id);
  assert.equal((await post('revocations',{revocation:notice})).body.durable,true);
  assert.equal(ledger.status(commandId).status,'cancelled');
  const revoked=[];
  const boundary={sourceRevoked:key=>revoked.includes(key),revokeWechatSource:key=>revoked.push(key)};
  ledger.syncWechatRevocations(binding.accountId,'other',boundary);
  assert.deepEqual(revoked,[]);
  for(let i=0;i<2;i++)ledger.syncWechatRevocations(binding.accountId,binding.generation,boundary);
  assert.deepEqual(revoked,[id]);
});

test('复核来源耗时跨过到期毫秒时不下发，旧库含内部标记的待发草稿也不可领取',async t=>{
  let clock=99999;
  const {ledger,post}=await fixture(t,{now:()=>clock,boundary:{prune:()=>[],canReply:()=>true,dependencies:()=>{clock++;return [];}}});
  ledger.receive([event(),event('old')]);
  const [commandId]=enqueue(ledger);
  const [old]=enqueue(ledger,'old');
  ledger.db.prepare("UPDATE outbox SET text=? WHERE command_id=?").run('我在\nanalysis: hidden',old);
  assert.equal((await post('claim')).body.command,null);
  assert.equal(ledger.status(commandId).status,'expired');
  clock=99998;
  assert.equal((await post('claim')).body.command,null);
  assert.equal(ledger.status(old).status,'cancelled');
});

test('/defer 路由按会话延后重排草稿冲突命令并拒绝已执行命令退单',async t=>{
  const {ledger,post,clock}=await fixture(t,{allowedChats:[{chatType:'group',chatId:'chat-a'},{chatType:'group',chatId:'chat-b'}]});
  ledger.receive([event('e1','chat-a'),event('e2','chat-b')]);
  const [id1]=enqueue(ledger,'e1','t1');
  const [id2]=enqueue(ledger,'e2','t2');
  clock.value=1000;
  const c1=(await post('claim')).body.command;
  assert.equal(c1.commandId,id1);
  const d1=await post('defer',{commandId:id1,leaseId:c1.leaseId,reason:'draft-busy',delayMs:5000});
  assert.equal(d1.status,200);
  assert.equal(d1.body.deferred,true);
  assert.equal(d1.body.notBefore,6000);
  // 全局锁释放，chat-b 立即领到
  const c2=(await post('claim')).body.command;
  assert.equal(c2.commandId,id2);
  await post('executing',{commandId:id2,leaseId:c2.leaseId});
  const bad=await post('defer',{commandId:id2,leaseId:c2.leaseId,reason:'draft-busy',delayMs:5000});
  assert.equal(bad.status,409);
  // 确认 c2 后，到 6000ms 时重新领出 c1
  await post('receipts',{receipt:{commandId:id2,leaseId:c2.leaseId,status:'confirmed',evidence:proof(ledger,c2)}});
  clock.value=5999;
  assert.equal((await post('claim')).body.command,null);
  clock.value=6000;
  const retry=(await post('claim')).body.command;
  assert.equal(retry.commandId,id1);
  assert.notEqual(retry.leaseId,c1.leaseId);
});

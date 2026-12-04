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
import {resolveTestPython} from './fixtures/python-path.mjs';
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
 const {root,ledger,server}=await fixture(t);
 // 待发来源由宿主可信事件派生，fixture 只执行固定模拟动作，不导入微信库。
 ledger.receive([event()]);enqueue(ledger);
 // Drop the TCP response after the real host has committed the request.
 const drops=new Set(['/yuyu/v1/events','/yuyu/v1/receipts']);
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
 const python=resolveTestPython();
 const run=await new Promise((resolve,reject)=>{
  const child=spawn(python,['tests/fixtures/transport-roundtrip.py',faultUrl,root],{windowsHide:true,env:{...process.env,YUYU_FIXTURE_TOKEN:token},stdio:['ignore','pipe','pipe']});
  let out='',err='';child.stdout.on('data',b=>out+=b);child.stderr.on('data',b=>err+=b);
  const timeout=setTimeout(()=>{child.kill();reject(new Error('Python fixture timeout'));},15000);
  child.on('error',e=>{clearTimeout(timeout);reject(e);});child.on('exit',code=>{clearTimeout(timeout);resolve({code,out,err});});
 });
 assert.equal(run.code,0,run.err);const result=JSON.parse(run.out);assert.equal(result.virtualActions,1);assert.equal(result.receiptReplays,1);assert.equal(result.pendingReceipts,0);
 assert.equal(drops.size,0);
 assert.equal(ledger.db.prepare('SELECT count(*) n FROM inbox').get().n,1);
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

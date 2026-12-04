import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Ledger } from '../src/delivery/ledger.js';
import { DatabaseSync } from 'node:sqlite';
const event=(id,chat='chat-a')=>({version:1,eventId:id,accountId:'account-a',generation:'epoch-a',chatType:'group',chatId:chat,senderId:'user-a',sourceCursor:id,sentAt:1,kind:'text',text:'同一句话'});
const reply=(eventId,texts=['回复'],turnId=eventId)=>({eventId,sessionId:'session',turnId,texts,expiresAt:10000});
function fixture(t){const dir=mkdtempSync(path.join(tmpdir(),'yuyu-ledger-'));const l=new Ledger(path.join(dir,'test.sqlite'));t.after(()=>{l.close();rmSync(dir,{recursive:true,force:true});});return l;}
const confirmed=(l,c,now=500)=>l.result({commandId:c.command_id,leaseId:c.lease_id,status:'confirmed',evidence:{kind:'observed-self-message',messageId:'wx-'+c.command_id,...Object.fromEntries(['accountId','generation','chatId','chatType'].map(k=>[k,l.origin(c.command_id)[k]])),text:c.text,observedAt:500}},now);

test('同一事件交接十次只有一份，两条真实相同文字按主键分别保留',t=>{
 const l=fixture(t);for(let i=0;i<10;i++)l.receive([event('one')]);l.receive([event('two')]);
 assert.equal(l.db.prepare('SELECT count(*) n FROM inbox').get().n,2);
 const reordered=Object.fromEntries(Object.entries(event('one')).reverse());assert.equal(l.receive([reordered])[0].duplicate,true);
 assert.throws(()=>l.receive([{...event('one'),text:'冲突'}]),/冲突/);
});
test('群观察样本补传为上下文时仅忽略触发元数据差异',t=>{
 const l=fixture(t);
 const sample={...event('observed'),groupTrigger:'sample',mentionedSelf:false};
 const context={...sample,groupTrigger:'context',groupAnchorId:'wxdb:'+'a'.repeat(64)};
 const stored=()=>l.db.prepare('SELECT * FROM inbox WHERE event_id=?').get(sample.eventId);
 l.receive([sample],100);
 const original=stored();
 assert.deepEqual(l.receive([context],200),[{eventId:sample.eventId,durable:true,duplicate:true}]);
 assert.deepEqual(stored(),original);
 assert.equal(JSON.parse(stored().payload).groupTrigger,'sample');
 for(const changes of [{text:'fixture edit'},{senderId:'other-user'},{sentAt:2},{sourceCursor:'other-cursor'},{mentionedSelf:true}]){
  assert.throws(()=>l.receive([{...context,...changes}]),{message:'相同 eventId 的内容冲突'});
 }
 assert.throws(()=>l.receive([{...sample,groupTrigger:'conversation'}]),{message:'相同 eventId 的内容冲突'});
 assert.throws(()=>l.receive([{...event(sample.eventId),chatType:'private'}]),{message:'相同 eventId 的内容冲突'});
 assert.deepEqual(stored(),original);
});
test('执行中进程关闭并重新打开后仍需核对，不盲重发',()=>{
 const dir=mkdtempSync(path.join(tmpdir(),'yuyu-restart-'));const file=path.join(dir,'restart.sqlite');let l;
 try{
  l=new Ledger(file);l.receive([event('one')]);const [id]=l.enqueue(reply('one'));const c=l.claim('account-a',1,10);l.executing(c.command_id,c.lease_id,2);l.close();
  l=new Ledger(file);assert.equal(l.claim('account-a',12),null);assert.equal(l.status(id).status,'unknown');confirmed(l,c);assert.equal(l.claim('account-a',13),null);
 }finally{l?.close();rmSync(dir,{recursive:true,force:true});}
});
test('收件批次失败原子回滚，不能提前确认前半批',t=>{
 const l=fixture(t);assert.throws(()=>l.receive([event('one'),{...event('bad'),version:2}]));
 assert.equal(l.db.prepare('SELECT count(*) n FROM inbox').get().n,0);
});
test('完成轮次重复补建不新增任务，内容冲突拒绝',t=>{
 const l=fixture(t);l.receive([event('one')]);const ids=l.enqueue(reply('one'));
 assert.deepEqual(l.enqueue(reply('one')),ids);assert.throws(()=>l.enqueue(reply('one',['其他'])),/冲突/);
});
test('回执后满 450 ms 才领下一气泡，中途失败取消剩余气泡',t=>{
 const l=fixture(t);l.receive([event('one')]);const ids=l.enqueue(reply('one',['第一','第二','第三']));
 const c=l.claim('account-a',1);l.executing(c.command_id,c.lease_id,2);confirmed(l,c,600);
 assert.equal(c.command_id,ids[0]);
 assert.equal(l.claim('account-a',1049),null);
 const second=l.claim('account-a',1050);assert.equal(second.command_id,ids[1]);l.executing(second.command_id,second.lease_id,1051);
 l.result({commandId:second.command_id,leaseId:second.lease_id,status:'failed'});
 assert.equal(l.claim('account-a',1052),null);assert.equal(l.status(ids[0]).status,'confirmed');
 assert.equal(l.status(ids[2]).status,'cancelled');
});

test('claim uses the active outbox index and skips recovery and writes for idle accounts',t=>{
 const l=fixture(t);
 const plan=l.db.prepare(`EXPLAIN QUERY PLAN SELECT 1 FROM outbox
   WHERE account_id=? AND status IN ('pending','leased','executing','unknown') LIMIT 1`).all('account-a');
 assert.match(plan.map(row=>row.detail).join('\n'),/outbox_active_status/);
 const tx=t.mock.method(l,'tx');
 const recover=t.mock.method(l,'recover');
 assert.equal(l.claim('account-a',1),null);
 assert.equal(tx.mock.callCount(),0);
 assert.equal(recover.mock.callCount(),0);

 l.receive([event('one')]);
 const [id]=l.enqueue(reply('one'));
 const first=l.claim('account-a',1,10);
 const again=l.claim('account-a',11,10);
 assert.equal(again.command_id,id);
 assert.notEqual(again.lease_id,first.lease_id);
 l.executing(id,again.lease_id,12);
 assert.equal(l.claim('account-a',21),null);
 assert.equal(l.status(id).status,'unknown');
 assert.equal(l.claim('account-a',310_000),null);
 assert.equal(l.status(id).status,'expired');
 assert.equal(recover.mock.callCount(),4);

 tx.mock.resetCalls();
 recover.mock.resetCalls();
 assert.equal(l.claim('account-a',310_001),null);
 assert.equal(tx.mock.callCount(),0);
 assert.equal(recover.mock.callCount(),0);
});

test('同轮首条发送结果未知时后续气泡等回执，过期后也不补发',t=>{
 const l=fixture(t);l.receive([event('one'),event('two')]);
 const [first,second]=l.enqueue(reply('one',['第一','第二']));
 const [next]=l.enqueue({...reply('two'),expiresAt:20000});
 const c=l.claim('account-a',1,10);l.executing(c.command_id,c.lease_id,2);
 assert.equal(l.claim('account-a',12),null);
 assert.equal(l.status(first).status,'unknown');
 assert.equal(l.claim('account-a',10000).command_id,next);
 assert.equal(l.status(second).status,'expired');
});
test('启动重排只把未执行的 leased 退回 pending，已执行的不动',t=>{
  const l=fixture(t);l.receive([event('one')]);
  const [id]=l.enqueue(reply('one'));
  const c=l.claim('account-a',1);
  assert.equal(l.status(id).status,'leased');
  l.requeueLeased();
  assert.equal(l.status(id).status,'pending');
  const again=l.claim('account-a',2);
  assert.equal(again.command_id,c.command_id);
  l.executing(again.command_id,again.lease_id,3);
  l.requeueLeased();
  assert.equal(l.status(id).status,'executing');
});
test('执行中超时进入 unknown，阻塞本聊天，其他聊天仍能领取',t=>{
 const l=fixture(t);l.receive([event('one'),event('two'),event('other','chat-b')]);
 const ids=l.enqueue(reply('one'));l.enqueue(reply('two'));const other=l.enqueue(reply('other'));
 const c=l.claim('account-a',1,10);l.executing(c.command_id,c.lease_id,2);
 assert.equal(l.claim('account-a',3),null);
 assert.equal(l.claim('account-a',12).command_id,other[0]);assert.equal(l.status(ids[0]).status,'unknown');
 confirmed(l,c);assert.equal(l.status(ids[0]).status,'confirmed');
});
test('误判 unknown 的任务过期后被放行，不再永久堵住本聊天',t=>{
  // 真机事故：2026-11-07 20:41 私聊一条撤回消息被判 unknown，
  // 挡住了同会话后续回复，直到 Python 侧 expire_stale_unknown 才放行。
  // 宿主这里必须有一致的兜底，否则只修一半。
  const l=fixture(t);l.receive([event('one'),event('two')]);
  const first=l.enqueue(reply('one'));
  // 第二条必须比第一条活得久，否则放行时它自己也过期了，测不到「会话被解锁」。
  l.enqueue({...reply('two'),expiresAt:10**12});
  const c=l.claim('account-a',1,10);l.executing(c.command_id,c.lease_id,2);
  // 租约到期后 claim 会把它判 unknown（recover 只在 claim 里跑）
  assert.equal(l.claim('account-a',12),null);
  assert.equal(l.status(first[0]).status,'unknown');  // 仍阻塞
  // 业务期限（reply 的 expiresAt=10000）+ 宽限期之后才放行
  const next=l.claim('account-a',10000+5*60*1000+1);
  assert.ok(next,'放行后应能领到后面的任务');
  assert.equal(l.status(first[0]).status,'expired');
});
test('被判 expired 之后核对出证据，仍能改回 confirmed（否则记录会永远说没发）',t=>{
  const l=fixture(t);l.receive([event('one')]);
  const [id]=l.enqueue(reply('one'));
  const c=l.claim('account-a',1,10);l.executing(c.command_id,c.lease_id,2);
  l.claim('account-a',12);                                  // → unknown
  l.claim('account-a',10000+5*60*1000+1);                   // 超宽限期 → expired
  assert.equal(l.status(id).status,'expired');
  const result=l.result({commandId:c.command_id,leaseId:c.lease_id,status:'confirmed',evidence:{
    kind:'observed-self-message',messageId:'wx-late-1',accountId:'account-a',generation:'epoch-a',
    chatId:'chat-a',chatType:'group',text:c.text,observedAt:500}});
  assert.equal(result.duplicate,false);
  assert.equal(l.status(id).status,'confirmed');
  // 反方向必须仍然被拒：不能借这个开口回到可重发状态。
  assert.throws(()=>l.result({commandId:c.command_id,leaseId:c.lease_id,status:'failed'}),/冲突/);
});
test('领取后未执行的过期租约可以重领，旧租约无法执行',t=>{
 const l=fixture(t);l.receive([event('one')]);l.enqueue(reply('one'));
 const c=l.claim('account-a',1,10);const again=l.claim('account-a',12);
 assert.notEqual(c.lease_id,again.lease_id);assert.throws(()=>l.executing(c.command_id,c.lease_id,13),/失效/);
});
test('确认回执丢失仅幂等补报，不再次发送；无证据确认被拒绝',t=>{
 const l=fixture(t);l.receive([event('one')]);l.enqueue(reply('one'));const c=l.claim('account-a',1);l.executing(c.command_id,c.lease_id,2);
 assert.throws(()=>l.result({commandId:c.command_id,leaseId:c.lease_id,status:'confirmed'}),/证据/);
 assert.equal(confirmed(l,c).duplicate,false);assert.equal(confirmed(l,c).duplicate,true);assert.equal(l.claim('account-a',3),null);
});
test('积压过期后明确 expired，活动库备份恢复保留收件和发送状态',async t=>{
 const l=fixture(t);l.receive([event('one')]);const ids=l.enqueue(reply('one'));assert.equal(l.claim('account-a',10001),null);
 assert.equal(l.status(ids[0]).status,'expired');
 const dir=mkdtempSync(path.join(tmpdir(),'yuyu-backup-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
 await l.backup(path.join(dir,'copy.sqlite'));const restored=new Ledger(path.join(dir,'copy.sqlite'));
 assert.equal(restored.status(ids[0]).status,'expired');restored.close();
});

test('v1 离线库原位升级到 v6，保留待发任务并增加执行时间、聊天登记表与会话摘要',()=>{
 const dir=mkdtempSync(path.join(tmpdir(),'yuyu-upgrade-'));const file=path.join(dir,'old.sqlite');let l;
 try{
  l=new Ledger(file);l.receive([event('one')]);const [id]=l.enqueue(reply('one'));l.close();l=null;
  const old=new DatabaseSync(file);old.exec('ALTER TABLE outbox DROP COLUMN executed_at; DROP TABLE chats; UPDATE schema_version SET version=1');old.close();
  l=new Ledger(file);assert.equal(l.db.prepare('SELECT version FROM schema_version').get().version,6);
  // 从 v4 及更早升上来的库要标记一次，宿主据此把旧会话解绑归档重来。
  assert.equal(l.migratedFrom,4);
  // 已经是 v6 的库不再标记：重建只做一次，之后启动不动用户会话。
  l.close();l=new Ledger(file);assert.equal(l.migratedFrom,undefined);
  // 老库升级不预填聊天：清单由自动发现上报，配置里的 peers/groups 走 seed。
  assert.deepEqual(l.listChats('account-a','epoch-a'),[]);
  assert.equal(l.status(id).status,'pending');const c=l.claim('account-a',1);l.executing(c.command_id,c.lease_id,2);assert.equal(l.status(id).executed_at,2);
 }finally{l?.close();rmSync(dir,{recursive:true,force:true});}
});
test('聊天登记：新发现默认不回，已开的不被覆盖，可逐条开关',()=>{
 const dir=mkdtempSync(path.join(tmpdir(),'yuyu-chats-'));let l;
 try{
  l=new Ledger(path.join(dir,'chats.sqlite'));
  const first=l.upsertChat('account-a','epoch-a',{chatType:'private',chatId:'wxid-a',displayName:'甲'},1);
  assert.deepEqual(first,{created:true,changed:true});
  assert.equal(l.getChat('account-a','epoch-a','private','wxid-a').replying,0);
  // 重复上报同名同 ID：不算变更（避免每轮发现都触发重建会话）。
  assert.deepEqual(l.upsertChat('account-a','epoch-a',{chatType:'private',chatId:'wxid-a',displayName:'甲'},2),{created:false,changed:false});
  // 改名算变更，但不把用户关掉的回应重新打开。
  assert.deepEqual(l.upsertChat('account-a','epoch-a',{chatType:'private',chatId:'wxid-a',displayName:'甲改名'},3),{created:false,changed:true});
  assert.equal(l.getChat('account-a','epoch-a','private','wxid-a').replying,0);
  l.setReplying('account-a','epoch-a','private','wxid-a',true,4);
  assert.equal(l.getChat('account-a','epoch-a','private','wxid-a').replying,1);
  assert.deepEqual(l.upsertChat('account-a','epoch-a',{chatType:'private',chatId:'wxid-a',displayName:'甲改名'},5),{created:false,changed:false});
  assert.equal(l.getChat('account-a','epoch-a','private','wxid-a').replying,1);
  assert.equal(l.listChats('account-a','epoch-a').length,1);
  // 解绑返回被解绑的行，供宿主归档旧会话。
  l.db.prepare('INSERT INTO conversation_bindings VALUES (?,?,?,?,?,?,?)').run('bk','account-a','epoch-a','private','wxid-a','ws','session-x');
  assert.deepEqual(l.clearBindings('account-a','epoch-a').map(row=>row.session_id),['session-x']);
  assert.deepEqual(l.listBindings('account-a','epoch-a'),[]);
 }finally{l?.close();rmSync(dir,{recursive:true,force:true});}
});
test('不同 JSON 字段顺序的重复回执语义一致',t=>{
 const l=fixture(t);l.receive([event('one')]);l.enqueue(reply('one'));const c=l.claim('account-a',1);l.executing(c.command_id,c.lease_id,2);confirmed(l,c);
 const stored=JSON.parse(l.status(c.command_id).result);
 const reversed=Object.fromEntries(Object.entries(stored.evidence).reverse());
 assert.equal(l.result({commandId:c.command_id,leaseId:c.lease_id,status:'confirmed',evidence:reversed}).duplicate,true);
});
test('图片事件：有路径入库，取图失败但有原因码也入库，两样都没有才拒绝',t=>{
 const l=fixture(t);
 const image=(id,media)=>({...event(id),kind:'image',text:'[图片]',media});
 l.receive([image('ok',{kind:'image',path:'C:/tmp/a.jpg',sha1:'x'})]);
 l.receive([image('failed',{kind:'image',error:'not-local',localId:7})]);
 assert.equal(l.db.prepare('SELECT count(*) n FROM inbox').get().n,2);
 assert.throws(()=>l.receive([image('bare',{kind:'image',localId:7})]),/路径或失败原因/);
});


for(const state of ['leased','pending','expired'])test('执行前失败回执可以结束 '+state+'，重复回执幂等',t=>{
  const l=fixture(t);l.receive([event('pre-action')]);l.enqueue(reply('pre-action'));
  const c=l.claim('account-a',1,10);
  if(state==='pending')l.requeueLeased();
  if(state==='expired')l.recover(10001);
  assert.equal(l.status(c.command_id).status,state);
  const receipt={commandId:c.command_id,leaseId:c.lease_id,status:'failed'};
  assert.equal(l.result(receipt).duplicate,false);
  assert.equal(l.status(c.command_id).status,'failed');
  assert.equal(l.result(receipt).duplicate,true);
});
test('重领之后旧租约的失败回执不能覆盖新任务',t=>{
  const l=fixture(t);l.receive([event('renew')]);l.enqueue(reply('renew'));
  const old=l.claim('account-a',1,10);l.requeueLeased();
  const fresh=l.claim('account-a',2,10);
  assert.throws(()=>l.result({commandId:old.command_id,leaseId:old.lease_id,status:'failed'}),/租约/);
  assert.equal(l.status(fresh.command_id).status,'leased');
});


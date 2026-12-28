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


test('五步诊断按授权、代际和时间筛选，原因与回执只输出安全文案',t=>{
 const l=fixture(t),chatId='123456@chatroom',chat={chatType:'group',chatId,displayName:'wxid_private'};
 const read=options=>l.recentTraces('account-a','epoch-a',[chat],options);
 const id='wxdb:123456abcdef1234',secret='暗文 token=abc C:/private/keys';
 const base={...event(id,chatId),senderId:'wxid_sender',text:secret,sentAt:10};
 l.receive([base,{...base,eventId:'other',generation:'other'},{...base,eventId:'wrong-account',accountId:'other'},
   event('unauthorized'),{...base,eventId:'context',groupTrigger:'context',sentAt:1}]);
 l.db.prepare('INSERT INTO event_work(event_id,session_id,request_id,created_at,expires_at,input_text) VALUES (?,?,?,?,?,?)')
   .run(id,'secret-session','req',1,999,secret);
 l.receiveProactive({...base,eventId:'proactive:probe',origin:'proactive',proactiveKind:'system-alert',
   sourceCursor:'proactive:probe',senderId:base.accountId,sentAt:50});
 assert.equal(read().length,2);
 assert.equal(read()[1].category,'ignored');
 const check=(category,options={})=>{
   const [trace]=read({...options,limit:1});
   assert.equal(trace.category,category);
   assert.equal(trace.id,'123456abcdef');
   assert.equal(trace.chatName,'已授权群');
   assert.equal(trace.canResend,false);
   assert.deepEqual(trace.steps.map(x=>x.step),['receive','scope','model','send','receipt']);
   assert.doesNotMatch(JSON.stringify(trace),/暗文|token|private|keys|wxid|chatroom|secret-session|123456abcdef1234/);
   return trace.steps;
 };
 check('model-waiting');
 assert.equal(read({runtimeState:'dispatcher-error'})[0].category,'paused');
 assert.equal(l.recentTraces('account-a','epoch-a',[{...chat,replying:false}])[0].steps[1].code,'not-replying');
 assert.equal(check('paused',{ownerConflict:true})[1].code,'owner-changed');
 check('partial-unavailable',{workerHealth:{chatsFailing:1}});
 check('paused',{runtimeState:'worker-start-failed'});
 l.db.prepare('UPDATE inbox SET group_deferred=1 WHERE event_id=?').run(id);
 assert.equal(check('waiting')[0].code,'group-deferred');
 for(const [reason,category] of [['local-filter:'+secret,'ignored'],['no-reply','ignored'],['owner-changed','paused'],
   ['memory-source-changed','revoked'],['outbound-leak-guard','failed']]){
   l.skip(id,reason);check(category);
 }
 l.db.prepare('UPDATE event_work SET reason=NULL WHERE event_id=?').run(id);
 const [a,b]=l.enqueue(reply(id,[secret,secret+'2']));
 const set=(key,status,code)=>l.db.prepare('UPDATE outbox SET status=?,result=? WHERE command_id=?')
   .run(status,JSON.stringify({evidence:{code,text:secret}}),key);
 set(a,'failed','blocked:target-mismatch');check('blocked-duplicate');
 set(a,'failed','blocked:source-changed');check('revoked');
 set(a,'failed','blocked:zero-'+secret);assert.equal(check('failed')[3].code,'blocked:zero-other');
 set(a,'pending','blocked:draft-busy');assert.equal(check('waiting')[3].code,'blocked:draft-busy');
 set(a,'leased');assert.equal(check('waiting')[3].code,'leased');
 set(a,'executing');assert.equal(check('waiting')[3].code,'executing');
 set(a,'unknown',secret);assert.equal(check('unknown')[4].canResend,false);
 set(a,'confirmed');assert.equal(check('waiting')[4].code,'partial');
 set(b,'confirmed');check('confirmed',{runtimeState:'stopped'});
 assert.deepEqual(read({limit:0}),[]);
});

test('诊断跨会话按时间取最近十五条，读取不修改账本',t=>{
 const l=fixture(t);
 const chats=['a','b'].map(chatId=>({chatType:'group',chatId,displayName:'测试群'+chatId}));
 l.receive(Array.from({length:21},(_,i)=>({...event('wxdb:'+String(i).padStart(12,'0'),chats[i%2].chatId),sentAt:21-i})));
 l.db.exec('PRAGMA query_only=ON');
 const traces=l.recentTraces('account-a','epoch-a',chats);
 assert.deepEqual(traces.map(x=>x.at),Array.from({length:15},(_,i)=>21-i));
 assert.equal(traces[0].chatName,'测试群a');
 assert.equal(traces[1].chatName,'测试群b');
});

for(const [code,summary] of [
  ['target-mismatch','重名或目标不符，已拦截发送'],
  ['source-changed','发送前原消息撤回或来源失效，已拦截'],
  ['draft-busy','输入框有草稿，已拦截发送'],
  ['zero-gbk-unsupported','零剪贴板模式不支持 GBK 以外字符，已拦截发送'],
  ['zero-chat-mismatch','发送前微信会话状态发生变化，已拦截发送'],
  ['zero-draft-mismatch','输入框文本校对不符，已拦截发送'],
  ['zero-uipi-denied','微信权限高于桥接进程（UIPI），无法后台发送'],
  ['expired','发送租约已超时过期，已取消发送'],
]){
  test('回执顶层原因码直接生成受限摘要 '+code,t=>{
    const l=fixture(t);
    l.receive([event('wxdb:abcd')]);
    l.enqueue(reply('wxdb:abcd'));
    const row=l.claim('account-a',100,1000,'epoch-a');
    const receipt={commandId:row.command_id,leaseId:row.lease_id,status:'failed',code:'blocked:'+code,evidence:null};
    l.executing(receipt.commandId,receipt.leaseId,101);
    l.result(receipt,102);
    assert.equal(l.result(receipt,103).duplicate,true);
    assert.equal(JSON.parse(l.status(row.command_id).result).code,receipt.code);
    const [trace]=l.recentTraces('account-a','epoch-a',[{chatId:'chat-a',chatType:'group'}]);
    if(code==='target-mismatch')assert.equal(trace.category,'blocked-duplicate');
    assert.equal(trace.steps[3].code,receipt.code);
    assert.equal(trace.steps[3].summary,summary);
    assert.equal(trace.summary,summary);
  });
}

test('旧版失败和不支持回执允许补带诊断码重放，仍拒绝状态、证据和已有原因码冲突',t=>{
  const l=fixture(t);
  for(const status of ['failed','unsupported']){
    l.receive([event(status)]);
    l.enqueue(reply(status));
    const row=l.claim('account-a',100,1000,'epoch-a');
    l.executing(row.command_id,row.lease_id,101);
    const receipt={commandId:row.command_id,leaseId:row.lease_id,status};
    l.result(receipt,102);
    const legacy=`{"evidence":null,"status":"${status}"}`;
    assert.equal(l.status(row.command_id).result,legacy);
    const replay={...receipt,code:'blocked:zero-chat-mismatch'};
    assert.deepEqual(l.result(replay,103),{duplicate:true});
    assert.equal(l.status(row.command_id).result,legacy);
    assert.throws(()=>l.result({...replay,status:status==='failed'?'unsupported':'failed'}),/结果状态冲突/);
    assert.throws(()=>l.result({...replay,evidence:{kind:'changed-memory-source'}}),/结果状态冲突/);
    l.db.prepare('UPDATE outbox SET result=? WHERE command_id=?')
      .run(JSON.stringify({status,evidence:null,code:'blocked:expired'}),row.command_id);
    assert.throws(()=>l.result(replay),/结果状态冲突/);
  }
});

test('不支持回执保留固定原因码，敏感或未知原因不落账',t=>{
  const l=fixture(t);
  for(const code of ['blocked:zero-gbk-unsupported','blocked:zero-wxid-secret','token:secret','blocked:wxid-secret','Bearer fake','a'.repeat(65)]){
    const id='case-'+code.length+'-'+code[0];
    l.receive([event(id)]);
    l.enqueue(reply(id));
    const row=l.claim('account-a',100,1000,'epoch-a');
    l.executing(row.command_id,row.lease_id,101);
    const receipt={commandId:row.command_id,leaseId:row.lease_id,status:'unsupported',code};
    l.result(receipt,102);
    assert.equal(l.result(receipt,103).duplicate,true);
    assert.equal(JSON.parse(l.status(row.command_id).result).code,code==='blocked:zero-gbk-unsupported'?code:undefined);
  }
});

test('peerActivity 只读统计各会话最近活跃与北京今日已确认条数，隔离跨日与失败回执', t => {
  const l = fixture(t);
  const dayStart = Date.parse('2026-12-18T00:00:00+08:00');
  const yestTs = dayStart - 3600_000;
  const today1 = dayStart + 600_000;
  const today2 = dayStart + 1200_000;
  const now = dayStart + 1800_000;

  // 昨天和今天的入站与出站
  l.receive([
    { ...event('e-yest', 'chat-a'), sentAt: yestTs },
    { ...event('e-t1', 'chat-a'), sentAt: today1 },
    { ...event('e-t2', 'chat-b'), sentAt: today2 },
  ]);
  l.enqueue({ ...reply('e-yest', ['昨天的消息']), chatId: 'chat-a', expiresAt: now + 999999 });
  l.enqueue({ ...reply('e-t1', ['今天确认1', '今天失败2']), chatId: 'chat-a', expiresAt: now + 999999 });

  const c1 = l.claim('account-a', yestTs + 1000, 10000);
  l.executing(c1.command_id, c1.lease_id, yestTs + 1500);
  l.result({ commandId: c1.command_id, leaseId: c1.lease_id, status: 'confirmed', evidence: {
    kind: 'observed-self-message', messageId: 'm-yest', accountId: 'account-a', generation: 'epoch-a',
    chatId: 'chat-a', chatType: 'group', text: c1.text, observedAt: yestTs + 2000 } }, yestTs + 2000);

  const c2 = l.claim('account-a', today1 + 1000, 10000);
  l.executing(c2.command_id, c2.lease_id, today1 + 1500);
  l.result({ commandId: c2.command_id, leaseId: c2.lease_id, status: 'confirmed', evidence: {
    kind: 'observed-self-message', messageId: 'm-t1', accountId: 'account-a', generation: 'epoch-a',
    chatId: 'chat-a', chatType: 'group', text: c2.text, observedAt: today1 + 2000 } }, today1 + 2000);

  const c3 = l.claim('account-a', today1 + 3000, 10000);
  l.executing(c3.command_id, c3.lease_id, today1 + 3500);
  l.result({ commandId: c3.command_id, leaseId: c3.lease_id, status: 'failed', evidence: null }, today1 + 4000);

  l.db.exec('PRAGMA query_only=ON');
  const stats = l.peerActivity('account-a', 'epoch-a', now);
  assert.equal(stats.get('chat-a').todayConfirmed, 1, '仅统计北京今日 confirmed，不含昨日和 failed');
  assert.equal(stats.get('chat-a').lastActiveAt, today1 + 3500);
  assert.equal(stats.get('chat-b').todayConfirmed, 0);
  assert.equal(stats.get('chat-b').lastActiveAt, today2);
});

test('3.8.3 版本 6 库无损增量建表，重启和 21 条新入站不延长时限，撤回与换绑隔离', async t => {
  const { ChatRegistry } = await import('../src/delivery/chat-registry.js');
  const root = mkdtempSync(path.join(tmpdir(), 'owner-boundary-'));
  const file = path.join(root, 'host.sqlite');
  let l = new Ledger(file);
  t.after(() => { l.close(); rmSync(root, { recursive: true, force: true }); });
  const at = Date.parse('2026-12-22T18:00:00+08:00'), hour = 3600000;
  const binding = { accountId: 'account-a', generation: 'epoch-a' };
  const bind = chatId => new ChatRegistry({ ledger: l, ...binding, seeds: [{ chatId, chatType: 'private', isMaster: true }] });
  bind('owner');
  l.receive([event('legacy')], at);
  l.db.exec('DROP TABLE owner_contact_boundaries');
  l.close();
  l = new Ledger(file);
  assert.equal(l.db.prepare('SELECT version FROM schema_version').get().version, 6);
  assert.equal(l.db.prepare('SELECT state FROM inbox WHERE event_id=?').get('legacy').state, 'received');
  const msg = (n, text, extra = {}) => ({ ...event('wxdb:' + n, 'owner'), chatType: 'private', senderId: 'owner',
    text, sentAt: at, sourceCursor: JSON.stringify({ shard: 's', localId: n }), ...extra });
  const probe = { ...binding, chatType: 'private', chatId: 'owner', proactiveKind: 'owner-outreach' };
  const block = (time, extra = {}) => l.ownerContactBlock({ ...probe, ...extra }, time, { sync: true });
  l.receive([msg(1, '两小时别找我'), msg(2, '别再给我发恐怖游戏了'), msg(3, '别给我推视频了')], at);
  l.receive([msg(1, '两小时别找我'), ...Array.from({ length: 21 }, (_, i) => msg(i+4, '天气如何？', { sentAt: at + 1000 + i }))], at + 2000);
  l.close();
  l = new Ledger(file);
  const rows = l.db.prepare('SELECT * FROM owner_contact_boundaries ORDER BY id').all();
  assert.equal(rows.length, 3);
  assert.doesNotMatch(JSON.stringify(rows), /两小时|别再|给我|天气/);
  assert.equal(rows[0].expires_at, at + 2 * hour);
  assert.equal(block(at + 2 * hour - 1), 'temporary-quiet');
  assert.equal(block(at + 2 * hour), null);
  l.receive([msg(25, '可以来找我了', { sourceCursor: 'uncertain' })], at + 10000);
  assert.equal(block(at + 20000), 'temporary-quiet');
  l.receive([msg(26, '可以来找我了')], at + 20000);
  assert.equal(block(at + 30000), null);
  assert.equal(block(at + 30000, { text: '恐怖游戏' }), 'topic-ban');
  assert.equal(block(at + 30000, { proactiveKind: 'bili-share' }), 'channel-ban');
  l.receive([msg(27, '现在给我找一个'), msg(28, '可以继续给我推视频了')], at + 40000);
  assert.equal(block(at + 40000, { proactiveKind: 'bili-share' }), null);
  assert.equal(block(at + 40000, { text: '恐怖游戏' }), 'topic-ban');
  l.receive([msg(29, '可以继续给我发恐怖游戏了')], at + 40000);
  assert.equal(block(at + 40000, { text: '恐怖游戏' }), null);
  const revoked = new Set(['wxdb:26', 'wxdb:29']);
  l.contactSourceRevoked = id => revoked.has(id);
  assert.equal(block(at + 60000), 'temporary-quiet');
  revoked.add('wxdb:1');
  assert.equal(block(at + 60000), null);
  assert.equal(block(at + 60000, { text: '恐怖游戏' }), 'topic-ban');
  assert.equal(l.db.prepare("SELECT count(*) n FROM owner_contact_boundaries WHERE state='revoked'").get().n, 3);
  assert.equal(block(at + 60000, { generation: 'next', text: '恐怖游戏' }), null);
  bind('new-owner');
  assert.equal(block(at + 60000, { chatId: 'new-owner', text: '恐怖游戏' }), null);
  assert.equal(block(at + 60000), 'owner-target-changed');
});

test('免打扰终点按北京时间计算，仅可信主人私聊原文可落表', async t => {
  const { ownerContactIntent } = await import('../src/harness/owner-contact-policy.js');
  const { ChatRegistry } = await import('../src/delivery/chat-registry.js');
  const l = fixture(t), at = Date.parse('2026-12-22T18:00:00+08:00');
  for (const [line, hours] of [['今晚八点前别找我', 2], ['今天别主动发了', 6], ['到明早九点再找我', 15], ['24小时别找我', 24]]) {
    assert.equal(ownerContactIntent(line, at).rule?.expiresAt, at + hours * 3600000, line);
  }
  for (const line of ['我有点忙', '25小时别找我', '不是不喜欢', '我不喜欢这类', '他说两小时别找我']) {
    assert.ok(!ownerContactIntent(line, at).rule, line);
  }
  const base = { ...event('wxdb:private', 'owner'), senderId: 'owner', chatType: 'private', text: '两小时别找我', sentAt: at };
  const binding = { ledger: l, accountId: base.accountId, generation: base.generation };
  const owner = { chatId: 'owner', chatType: 'private', isMaster: true };
  new ChatRegistry({ ...binding, seeds: [owner] });
  l.contactSourceRevoked = id => id === 'wxdb:revoked';
  const bad = [{ chatType: 'group' }, { senderId: 'foreign' }, { origin: 'replay' }, { isReplay: true }, { forwarded: true },
    { isQuote: true, chatType: 'group' }, { eventId: 'wxdb:revoked' }, { accountId: 'other' }, { generation: 'other' }, { eventId: 'synthetic' }];
  l.receive(bad.map((over, i) => ({ ...base, eventId: 'wxdb:bad' + i, ...over })), at);
  new ChatRegistry({ ...binding, seeds: [owner, { ...owner, chatId: 'second' }] });
  l.receive([base], at);
  assert.equal(l.db.prepare('SELECT count(*) n FROM owner_contact_boundaries').get().n, 0);
});

test('关闭回应在同一事务作废生成中、已租和排队草稿，重新开启保留已执行回执',t=>{
  for(const phase of ['leased','executing','unknown']){
    const l=fixture(t);
    const scope=['account-a','epoch-a','group','chat-a'];
    l.upsertChat(...scope.slice(0,2),{chatType:'group',chatId:'chat-a',displayName:'群',replying:true},1);
    l.receive([event('one'),event('two'),event('working'),event('other','chat-b')]);
    const [first,second]=l.enqueue(reply('one',['第一','第二']));
    const [pending]=l.enqueue(reply('two'));
    const [other]=l.enqueue(reply('other'));
    l.db.exec("UPDATE inbox SET state='processing' WHERE event_id='working'; INSERT INTO event_work(event_id,session_id,request_id,created_at,expires_at) VALUES ('working','s','req',1,1000)");
    const cmd=l.claim('account-a',1);
    if(phase!=='leased')l.executing(first,cmd.lease_id,2);
    if(phase==='unknown')l.result({commandId:first,leaseId:cmd.lease_id,status:'unknown'},3);
    l.db.exec("CREATE TRIGGER reject_cancel BEFORE UPDATE OF reason ON event_work BEGIN SELECT RAISE(ABORT,'rollback'); END");
    assert.throws(()=>l.setReplying(...scope,false,4),/rollback/);
    assert.equal(l.getChat(...scope).replying,1);
    assert.equal(l.status(second).status,'pending');
    l.db.exec('DROP TRIGGER reject_cancel');
    l.setReplying(...scope,false,5);
    l.setReplying(...scope,true,6);
    assert.equal(l.status(first).status,phase==='leased'?'cancelled':phase);
    assert.equal(l.status(second).status,'cancelled');
    assert.equal(l.status(pending).status,'cancelled');
    assert.equal(l.status(other).status,'pending');
    assert.equal(l.db.prepare("SELECT reason FROM event_work WHERE event_id='working'").get().reason,'replying-disabled');
    assert.throws(()=>l.enqueue(reply('working')),/取消/);
    if(phase!=='leased')confirmed(l,cmd);
    assert.equal(l.claim('account-a',600,30000,'epoch-a',['group:chat-a']),null);
  }
});

test('多个独立连接同时初始化空库和 v1 旧库，只执行一次版本升级',async t=>{
  const {Worker}=await import('node:worker_threads');
  const dir=mkdtempSync(path.join(tmpdir(),'yuyu-ledger-lock-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  for(const legacy of [false,true]){
    const file=path.join(dir,String(legacy)+'.sqlite');
    if(legacy){
      const l=new Ledger(file);
      l.receive([event('legacy')]);
      l.db.exec('ALTER TABLE outbox DROP COLUMN executed_at; ALTER TABLE event_work DROP COLUMN wake_reason; UPDATE schema_version SET version=1');
      l.close();
    }
    const gate=new SharedArrayBuffer(4);
    const workers=Array.from({length:4},()=>new Worker(`
      const {parentPort,workerData:{gate,file,url}}=require('node:worker_threads');
      import(url).then(({Ledger})=>{
        const barrier=new Int32Array(gate);
        parentPort.postMessage('ready');
        Atomics.wait(barrier,0,0,10000);
        const l=new Ledger(file);
        const migrated=l.migratedFrom;
        l.close();
        parentPort.postMessage(migrated??0);
      });`,{eval:true,workerData:{gate,file,url:new URL('../src/delivery/ledger.js',import.meta.url).href}}));
    const wait=w=>new Promise((resolve,reject)=>{w.once('message',resolve);w.once('error',reject);});
    await Promise.all(workers.map(wait));
    const results=Promise.all(workers.map(wait));
    Atomics.store(new Int32Array(gate),0,1);
    Atomics.notify(new Int32Array(gate),0);
    assert.equal((await results).filter(v=>v===4).length,Number(legacy));
    const l=new Ledger(file);
    assert.equal(l.db.prepare('SELECT version FROM schema_version').get().version,6);
    assert.equal(l.db.prepare('SELECT count(*) n FROM inbox').get().n,Number(legacy));
    assert.ok(l.db.prepare('PRAGMA table_info(event_work)').all().some(col=>col.name==='wake_reason'));
    l.close();
  }
});

test('零焦点回执同时保留原命令与观测正文',t=>{
 const l=fixture(t), text='晚安🌙';
 l.receive([event('emoji')]);
 const [id]=l.enqueue(reply('emoji',[text]));
 const claim=l.claim('account-a',1,30000);
 l.executing(id,claim.lease_id,2);
 const evidence={kind:'observed-self-message',messageId:'wx-emoji',accountId:'account-a',generation:'epoch-a',
   chatType:'group',chatId:'chat-a',text,observedText:'晚安',observedAt:23002};
 l.result({commandId:id,leaseId:claim.lease_id,status:'confirmed',evidence},23003);
 assert.deepEqual(JSON.parse(l.db.prepare('SELECT result FROM outbox WHERE command_id=?').get(id).result).evidence,evidence);
});

test('按会话草稿延后重排立刻释放全局锁且不影响其他会话与轨迹状态',t=>{
 const l=fixture(t);
 l.upsertChat('account-a','epoch-a',{chatType:'private',chatId:'chat-a',displayName:'好友A',replying:true});
 l.upsertChat('account-a','epoch-a',{chatType:'private',chatId:'chat-b',displayName:'好友B',replying:true});
 l.receive([
   {...event('e-a'),chatType:'private',chatId:'chat-a',senderId:'chat-a'},
   {...event('e-b'),chatType:'private',chatId:'chat-b',senderId:'chat-b'},
 ]);
 const [idA]=l.enqueue({...reply('e-a',['收到A']),sessionId:'s-a',turnId:'t-a'});
 const [idB]=l.enqueue({...reply('e-b',['收到B']),sessionId:'s-b',turnId:'t-b'});
 const claimA=l.claim('account-a',1000,30000);
 assert.equal(claimA.command_id,idA);
 const deferred=l.defer({commandId:idA,leaseId:claimA.lease_id,reason:'draft-busy',delayMs:5000},1200);
 assert.deepEqual(deferred,{deferred:true,expired:false,notBefore:6200});
 // 延后期间会话 A 轨迹展示为等待草稿清空，而非失败
 const traces=l.recentTraces('account-a','epoch-a',[
   {chatType:'private',chatId:'chat-a',displayName:'好友A',replying:true},
 ]);
 assert.equal(traces[0].category,'waiting');
 assert.equal(traces[0].steps[3].code,'deferred:draft-busy');
 // 全局单飞锁已释放，会话 B 可在 1300ms 立刻领出并执行
 const claimB=l.claim('account-a',1300,30000);
 assert.equal(claimB.command_id,idB);
 l.executing(idB,claimB.lease_id,1400);
 // 已进入 executing 的命令绝不允许 defer
 assert.throws(()=>l.defer({commandId:idB,leaseId:claimB.lease_id,reason:'draft-busy',delayMs:5000},1500),/延后/);
 l.result({commandId:idB,leaseId:claimB.lease_id,status:'confirmed',evidence:{
   kind:'observed-self-message',messageId:'wx-b',accountId:'account-a',generation:'epoch-a',
   chatType:'private',chatId:'chat-b',text:'收到B',observedAt:1500,
 }},1500);
 // 未到 6200ms 前不重复领会话 A
 assert.equal(l.claim('account-a',6199,30000),null);
 // 到达 6200ms 后会话 A 重新被领出并自动清空 defer_reason
 const retryA=l.claim('account-a',6200,30000);
 assert.equal(retryA.command_id,idA);
 assert.notEqual(retryA.lease_id,claimA.lease_id);
 assert.equal(retryA.defer_reason,null);
 // 若 defer 时已到 expiresAt，则同事务标 expired 并取消同轮后续气泡
 l.receive([{...event('e-exp'),chatType:'private',chatId:'chat-a',senderId:'chat-a'}]);
 const [exp1,exp2]=l.enqueue({...reply('e-exp',['气泡1','气泡2']),sessionId:'s-a',turnId:'t-exp',expiresAt:7000});
 l.result({commandId:idA,leaseId:retryA.lease_id,status:'failed'},6300);
 const claimExp=l.claim('account-a',6900,30000);
 assert.equal(claimExp.command_id,exp1);
 const expRes=l.defer({commandId:exp1,leaseId:claimExp.lease_id,reason:'draft-busy',delayMs:5000},7000);
 assert.deepEqual(expRes,{deferred:false,expired:true});
 assert.equal(l.status(exp1).status,'expired');
 assert.equal(l.status(exp2).status,'cancelled');
});

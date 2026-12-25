import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture,day,stubHub} from './fixtures/v4/native-memory.mjs';

test('群友分开归并，短引用、确认拆泡、独立分享和长度边界',async t=>{
 const f=await fixture(t,{embeddingHub:stubHub()});
 const group={chatType:'group',chatId:'room@chatroom',subject:'甲'};
 for(const text of ['嗯','哈哈','好滴','收到','？','早','晚安'])f.add(text,text,group);
 f.add(1,'周五办理签证',group);
 f.add(2,'周五练习游泳',{...group,subject:'乙'});
 f.add(3,'改明天',{...group,quotedSourceId:'wxdb:1'});
 for(const id of [4,5])f.add(id,'收到消息'+id,{...group,role:'assistant',subject:'a',originId:'wxdb:1'});
 f.add(6,'过了',{...group,originId:'wxdb:1'});
 for(const id of [7,8])f.add(id,'主动分享'+id,{role:'assistant',subject:'a'});
 const rows=f.db.prepare('SELECT * FROM memory_segments ORDER BY rowid').all();
 assert.equal(rows.length,4);
 assert.equal(rows[0].version,5);
 assert.match(rows[0].summary_text,/签证.*改明天.*消息4.*消息5.*过了/s);
 assert.doesNotMatch(rows[0].summary_text,/游泳/);
 assert.equal(f.db.prepare('SELECT count(*) n FROM index_tasks').get().n,4);
 f.add(9,'星'.repeat(1190));f.add(10,'北极圈的星星特别亮');
 f.add(11,'风'.repeat(2400));
 assert.ok(f.db.prepare('SELECT * FROM memory_segments').all().every(s=>s.summary_text.length<=1200));
 assert.equal(f.db.prepare("SELECT count(*) n FROM segment_sources WHERE event_id='wxdb:11'").get().n,3);
});
test('自然变化与临时覆盖分离，冲突保守标注，明确纠错不复活',async t=>{
 const f=await fixture(t),{store,retrieval}=f.core;
 const a=f.fact(1,'喜欢绿茶'),b=f.fact(2,'更喜欢红茶'),c=f.fact(3,'今天只喝温水');
 const now=Date.now();
 const rel=(from,to,relation,untilAt)=>store.recordFactRelation({fromId:from.id,toId:to.id,relation,effectiveAt:now,untilAt});
 rel(b,a,'supersedes');rel(c,b,'temporary_override',now+1000);
 assert.ok(store.factEffectiveness(a.id,now).superseded);
 assert.equal(store.factEffectiveness(b.id,now).effective,false);
 assert.ok(store.factEffectiveness(b.id,now+1000).effective);
 const ask=archive=>retrieval.recall({destination:f.destination,query:'绿茶',archive});
 assert.equal((await ask(false)).items.length,0);
 assert.ok((await ask(true)).items[0].superseded);
 rel(c,b,'conflict');
 assert.ok(store.factEffectiveness(b.id,now+1000).conflicted);
 store.adminCorrect(a.id,'喜欢花茶','喜欢花茶');
 assert.equal((await ask(true)).items.length,0);
 assert.equal(store.factEffectiveness(a.id).active,false);
});
test('北京日界只衰减一次，置顶不冷，复提不能使用自身且每天一次',async t=>{
 const f=await fixture(t),n=f.core.narrative,at=Date.now();
 f.add(1,'天文学入门',{occurredAt:at});f.add(2,'永远记住地理课',{occurredAt:at+200000,pinned:1});
 const now=at+23*day;
 assert.equal(n.runDecay({now}),2);
 assert.equal(n.runDecay({now}),0);
 const [a,b]=f.db.prepare('SELECT * FROM memory_segments ORDER BY rowid').all();
 assert.deepEqual([a.tier,a.clarity,b.tier],['archived','hazy','hot']);
 assert.ok(a.importance<40);
 assert.equal(n.rehearseSegment(a.id,{now,eventId:'wxdb:1'}),false);
 for(let j=0;j<3;j++)n.rehearseSegment(a.id,{now,eventId:'wxdb:new'+j});
 const hot=n.segments.get(a.id);
 assert.deepEqual([hot.recalls,hot.tier,hot.clarity],[1,'hot','clear']);
 for(let j=1;j<=22;j++)n.rehearseSegment(a.id,{now:now+j*day,eventId:'wxdb:new'+j});
 assert.equal(n.segments.get(a.id).recalls,20);
});
test('清理中断后重放，混合片段只保留合法部分，两空间和在途任务清空',async t=>{
 const f=await fixture(t,{embeddingHub:stubHub(),cleanupFault:step=>{if(step==='purge-vectors')throw Error('不能写入错误日志的隐私');}});
 f.add(1,'周五去公园');f.add(2,'需要遗忘的原句');
 const fact=f.fact(2,'需要遗忘的原句');
 const {store,policy}=f.core;
 await f.core.indexer.tick();
 f.db.exec("INSERT INTO memory_embeddings SELECT target_kind,target_id,'old',content_hash,target_revision,dimension,vector,created_at FROM memory_embeddings");
 assert.equal(f.db.prepare('SELECT count(*) n FROM memory_embeddings').get().n,4);
 policy.revokeSource('wxdb:2','test');
 policy.revokeSource('wxdb:2','test');
 assert.equal(store.targets.read('fact',fact.id),null);
 const segment=f.db.prepare('SELECT * FROM memory_segments').get();
 assert.equal(store.targets.read('segment',segment.id),null);
 store.runCleanupJobs();
 const job=store.journal.prepare('SELECT * FROM cleanup_jobs').get();
 assert.deepEqual([job.status,job.step,job.attempts],['failed','purge-vectors',1]);
 assert.doesNotMatch(JSON.stringify(job),/隐私|原句/);
 await f.restart({cleanupFault:null});
 assert.equal(f.core.store.journal.prepare('SELECT status FROM cleanup_jobs').get().status,'done');
 assert.equal(f.db.prepare('SELECT count(*) n FROM memory_embeddings').get().n,0);
 const rebuilt=f.core.narrative.segments.get(segment.id);
 assert.equal(rebuilt.summary_text,'对方：周五去公园');
 assert.equal(rebuilt.version,segment.version+1);
 assert.equal(f.db.prepare("SELECT count(*) n FROM index_tasks WHERE target_kind='fact' OR status='running'").get().n,0);
 assert.equal(f.db.prepare("SELECT text FROM narrative_entries WHERE event_id='wxdb:2'").get().text,'');
});

test('分批衰减单飞，来源重复撤回可修复缺失任务，主库写错仍保留阻断',async t=>{
 const f=await fixture(t);
 const {store,narrative,policy}=f.core;
 for(let i=1;i<=4;i++)f.add(i,'沿江散步'+i,{occurredAt:Date.now()-i*200000});
 const now=Date.now()+25*day;
 const decay=narrative.runDecay({now,limit:1});
 assert.equal(decay,narrative.runDecay({now,limit:1}));
 assert.equal(await decay,4);
 const revision=policy.revision;
 store.journal.exec("CREATE TRIGGER reject_job BEFORE INSERT ON cleanup_jobs BEGIN SELECT RAISE(ABORT,'fixture');END;");
 assert.throws(()=>policy.revokeSource('wxdb:1','test'));
 assert.equal(policy.revision,revision);
 assert.equal(policy.sourceIsRevoked('wxdb:1'),false);
 store.journal.exec('DROP TRIGGER reject_job');
 policy.revokeSource('wxdb:1','test');
 store.journal.exec('DELETE FROM cleanup_jobs');
 policy.revokeSource('wxdb:1','test');
 assert.equal(store.runCleanupJobs(),1);
 assert.equal(f.db.prepare("SELECT count(*) n FROM memory_segments WHERE visible_state='revoked' AND summary_text=''").get().n,1);
});

test('P1-3/P1-8/P2-3/P2-4 事实撤回正文清空、同段多置顶互不误伤、异发言人不合段、self_growth 同步清理',async t=>{
 const f=await fixture(t,{embeddingHub:stubHub()});
 const {store,policy,retrieval}=f.core;
 const at=Date.now();
 // P1-3 + P2-4: fact 撤回后 facts.text/quote 清空且 status='revoked'，self_growth_exchanges 同步清理
 store.db.exec(`CREATE TABLE IF NOT EXISTS self_growth_exchanges(
  id TEXT PRIMARY KEY,scope TEXT NOT NULL,input_id TEXT NOT NULL,reply_id TEXT NOT NULL,
  input TEXT NOT NULL,reply TEXT NOT NULL,at INTEGER NOT NULL,processed INTEGER NOT NULL DEFAULT 0,
  followup_id TEXT,followup_origin_id TEXT)`);
 const fact=f.fact('rev1','需要彻底清理的旧事实');
 store.db.prepare("INSERT INTO self_growth_exchanges VALUES('sg1','s','wxdb:rev1','wxdb:rep1','in','out',?,0,NULL,NULL)").run(at);
 policy.revokeSource('wxdb:rev1','test');
 store.runCleanupJobs({force:true});
 const factRow=f.db.prepare('SELECT text,quote,status,revoked_at FROM facts WHERE id=?').get(fact.id);
 assert.equal(factRow.text,'');
 assert.equal(factRow.quote,'');
 assert.equal(factRow.status,'revoked');
 assert.ok(factRow.revoked_at!=null);
 assert.equal(f.db.prepare('SELECT count(*) n FROM self_growth_exchanges').get().n,0);

 // P1-8: 同片段内两条都置顶，取消其中一条不应导致整段失去置顶变冷
 const oldAt=at-30*day;
 f.add('pin1','同一片段第一句',{occurredAt:oldAt});
 f.add('pin2','同一片段第二句',{occurredAt:oldAt+1000});
 const e1=f.db.prepare("SELECT id FROM narrative_entries WHERE event_id='wxdb:pin1'").get().id;
 const e2=f.db.prepare("SELECT id FROM narrative_entries WHERE event_id='wxdb:pin2'").get().id;
 assert.equal(retrieval.pin(e1,true),true);
 assert.equal(retrieval.pin(e2,true),true);
 assert.equal(retrieval.pin(e1,false),true);
 let seg=f.db.prepare(`SELECT m.pinned,m.tier FROM memory_segments m JOIN segment_sources s ON s.segment_id=m.id WHERE s.entry_id=?`).get(e2);
 assert.deepEqual({...seg},{pinned:1,tier:'hot'});
 assert.equal(retrieval.pin(e2,false),true);
 seg=f.db.prepare(`SELECT m.pinned,m.tier FROM memory_segments m JOIN segment_sources s ON s.segment_id=m.id WHERE s.entry_id=?`).get(e2);
 assert.deepEqual({...seg},{pinned:0,tier:'archived'});

 // P2-3: 群聊不同发言人即使带同一 originId (groupAnchorId) 也不合并入同段
 const grp={chatType:'group',chatId:'g2@chatroom',subject:'群友甲'};
 f.add('g1','甲先发起群聊话题',{...grp,occurredAt:at});
 f.add('g2','乙紧跟回复同锚点',{...grp,subject:'群友乙',originId:'wxdb:g1',occurredAt:at+1000});
 const gSegs=f.db.prepare("SELECT subject,summary_text FROM memory_segments WHERE chat_id='g2@chatroom' ORDER BY rowid").all();
 assert.equal(gSegs.length,2);
 assert.equal(gSegs[0].subject,'群友甲');
 assert.equal(gSegs[1].subject,'群友乙');
});

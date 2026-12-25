import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,rmSync,readFileSync,writeFileSync,existsSync,mkdirSync,readdirSync,statSync,renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { execFileSync } from 'node:child_process';
import { createSurfcoreSample,wx } from './fixtures/v4/surfcore-sample.mjs';
import { runMigration } from '../scripts/migrate-from-surfcore.mjs';
import { PersonaStore } from '../src/agent/persona-store.js';
import { createCore } from '../src/core/service.js';

async function fixture(t) {
  const root=mkdtempSync(join(tmpdir(),'v4-migrate-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  return createSurfcoreSample(root);
}
function snapshot(dir) {
  return readdirSync(dir,{recursive:true}).sort().map(name=>{
    const file=join(dir,name),s=statSync(file);
    return [name,s.mtimeMs,s.isFile()?readFileSync(file):null];
  });
}
test('只读盘点、并集与互斥核账、重复激活保留配置、撤回和置顶状态',async t=>{
  const f=await fixture(t);
  const {source,target,at}=f;
  const initial=snapshot(source);
  const call=command=>runMigration({command,source,target,allowReview:true});
  const {summary}=call();
  assert.deepEqual(summary,{source:15,added:5,linked:3,duplicates:1,revoked:4,conflicts:1,parseFailed:1,
    difference:0,sqlite:5,facts:1,dossiers:1,retention:4,sourceRetention:4,missingFullCard:false,cleared:2,revokedSources:2,hot:2,work:2});
  const cli=execFileSync(process.execPath,['scripts/migrate-from-surfcore.mjs','--source',source,'--target',target],{encoding:'utf8'});
  assert.deepEqual(JSON.parse(cli).summary,summary);
  assert.equal(existsSync(target),false);
  const staged=call('stage');
  assert.deepEqual(staged.personaDifferences,['core']);
  assert.equal(call('stage').runId,staged.runId);
  for(const command of ['verify','activate']){
    const refused=runMigration({command,source,target});
    assert.equal(refused.ok,false);
    assert.match(refused.error,/冲突 1 行、解析失败 1 行/);
    assert.equal(existsSync(join(target,'memory')),false);
  }
  const verified=execFileSync(process.execPath,['scripts/migrate-from-surfcore.mjs','verify','--source',source,'--target',target,'--allow-review'],{encoding:'utf8'});
  assert.equal(JSON.parse(verified).checks.revokedBodies,0);
  assert.equal(call('recover').state,'staged');
  const file=join(target,'bridge.local.json');
  writeFileSync(file,JSON.stringify({memoryBackend:'surfcore',memoryEnabled:false,paused:true}));
  assert.equal(call('activate').state,'native-ready');
  assert.equal(JSON.parse(readFileSync(file)).memoryBackend,'surfcore');
  const marker=JSON.parse(readFileSync(join(target,'memory','migration-v4.json')));
  assert.equal(marker.allowReview,true);
  assert.deepEqual(marker.reviewed,{conflicts:1,parseFailed:1,total:2});
  runMigration({command:'activate',source,target,bridgeFile:file,allowReview:true});
  assert.deepEqual(JSON.parse(readFileSync(file)),{memoryBackend:'native',memoryEnabled:false,paused:true});
  assert.equal(call('stage').runId,staged.runId);
  assert.deepEqual(snapshot(source),initial);
  assert.deepEqual(new PersonaStore(join(target,'persona')).load().materials,f.materials);
  assert.ok(existsSync(join(target,'persona','snapshots','imported','auto-2026-12-24','persona.md')));
  const core=await createCore({},{dataDir:join(target,'runtime'),config:{...f.config,memoryBackend:'native',memoryEnabled:true}});
  try{
    assert.equal(core.migrationState,'native-ready');
    const db=core.store.db;
    const rows=db.prepare('SELECT * FROM narrative_entries').all();
    assert.equal(rows.length,5);
    const group=rows.find(row=>row.event_id===wx(6));
    assert.deepEqual([group.quoted_source_id,group.origin_id,group.importance,group.pinned],[wx(61),wx(60),90,1]);
    assert.equal(db.prepare('SELECT pinned FROM narrative_retention WHERE id=?').get(group.id).pinned,1);
    assert.doesNotMatch(JSON.stringify(rows),/纸船|灯笼|冲突内容/);
    const [share]=rows.filter(r=>r.event_id===wx(4));
    assert.deepEqual([share.occurred_at,share.chat_id,share.account_id,share.epoch],[at+4,'owner','sample','gen']);
    assert.equal(core.narrative.search({query:'桂花乌龙茶'})[0].source,'yuyu-fact');
    const retained=db.prepare('SELECT e.pinned,r.last_seen,r.seen_day,r.recalls FROM narrative_entries e JOIN narrative_retention r USING(id) WHERE event_id=?');
    assert.deepEqual({...retained.get(wx(1))},{pinned:1,last_seen:at,seen_day:20811,recalls:4});
    assert.deepEqual({...retained.get(wx(5))},{pinned:0,last_seen:at-200,seen_day:20810,recalls:2});
    assert.equal(core.policy.sourceIsRevoked(wx(3)),true);
    assert.equal(core.workMemory.recent('project-b').length,1);
    core.policy.revokeWechatSource(wx(4));
    core.dialogue.record({channel:'wechat',accountId:'sample',epoch:'gen',conversationId:'owner',eventId:wx(100),
      speakerId:'owner',role:'user',occurredAt:at+200,text:'激活后新增消息'});
  }finally{await core.stop();}
  assert.equal(call('verify').checks.revokedBodies,0);
  assert.equal(call('activate').runId,staged.runId);
});
test('中断阶段切换可继续且不覆盖未标记库，拒绝包含路径与篡改',async t=>{
  const {source,target}=await fixture(t);
  const call=command=>runMigration({command,source,target,allowReview:true});
  assert.throws(()=>runMigration({source,target:join(source,'x','..')}),/重叠/);
  mkdirSync(join(target,'memory'),{recursive:true});
  const collision=join(target,'memory','memory.sqlite');
  writeFileSync(collision,'keep');
  assert.throws(()=>call('stage'),/拒绝覆盖/);
  assert.equal(readFileSync(collision,'utf8'),'keep');
  rmSync(collision);
  const {stageDir}=call('stage');
  const stateFile=join(target,'migrations','v4','pending.json');
  writeFileSync(stateFile,JSON.stringify({...JSON.parse(readFileSync(stateFile)),phase:'building'}));
  rmSync(join(stageDir,'memory','work.sqlite'));
  assert.equal(call('recover').state,'staged');
  assert.ok(existsSync(join(stageDir,'memory','work.sqlite')));
  const file=join(stageDir,'embedding','config.json'),data=readFileSync(file);
  writeFileSync(file,'{}');
  assert.throws(()=>call('activate'),/改变/);
  writeFileSync(file,data);
  const pending=join(target,'migrations','v4','pending.json');
  writeFileSync(pending,JSON.stringify({...JSON.parse(readFileSync(pending)),phase:'activating'}));
  renameSync(join(stageDir,'persona'),join(target,'persona'));
  assert.equal(call('recover').state,'native-ready');
  assert.equal(call('recover').state,'native-ready');
  assert.equal(existsSync(pending),false);
  const db=new DatabaseSync(join(target,'memory','revocations.sqlite'));
  db.exec("UPDATE meta SET journal_id='invalid'");db.close();
  assert.throws(()=>call('verify'),/journal_id/);
});

test('引用撤回会清空旧 SQLite 正文，双卡其它字段差异仍需审阅',async t=>{
  const {source,target,memory}=await fixture(t);
  const journal=new DatabaseSync(join(source,'yuyu-memory','revocations.sqlite'));
  try{journal.prepare('INSERT INTO core_revoked_sources VALUES (?)').run(wx(61));}finally{journal.close();}
  const file=join(memory,'memory-card-full.jsonl');
  const lines=readFileSync(file,'utf8').trim().split('\n');
  const card=JSON.parse(lines[0]);
  card.narrative.quotedSourceId=wx(62);
  card.narrative.subject='different';
  lines[0]=JSON.stringify(card);
  writeFileSync(file,lines.join('\n'));
  const {summary,stageDir}=runMigration({command:'stage',source,target});
  assert.deepEqual([summary.revoked,summary.added,summary.conflicts,summary.difference],[6,4,2,0]);
  const db=new DatabaseSync(join(stageDir,'memory','memory.sqlite'),{readOnly:true});
  try{
    assert.equal(db.prepare('SELECT body FROM dialogue_messages WHERE event_id=?').get(wx(6)).body,'');
    assert.equal(db.prepare('SELECT 1 FROM narrative_entries WHERE event_id=?').get(wx(6)),undefined);
    assert.equal(db.prepare('SELECT quoted_source_id FROM narrative_entries WHERE event_id=?').get(wx(1)).quoted_source_id,null);
  }finally{db.close();}
});
test('多个旧卡别名归并到同一留存行，取消置顶优先且各项独立取最大值',async t=>{
  const {source,target,memory,at}=await fixture(t);
  const file=join(memory,'memory-card-full.jsonl');
  const lines=readFileSync(file,'utf8').trim().split('\n').filter(line=>!line.includes('冲突内容')&&!line.includes('{broken'));
  const card=JSON.parse(lines[0]);
  for(const id of ['alias-a','alias-b'])lines.push(JSON.stringify({...card,id,pinned:true}));
  writeFileSync(file,lines.join('\n'));
  const db=new DatabaseSync(join(source,'yuyu-memory','memory.sqlite'));
  try{
    const insert=db.prepare('INSERT INTO narrative_retention VALUES(?,?,?,?,?,?)');
    insert.run('alias-a','scope',0,at+5,20810,2);
    insert.run('alias-b','scope',null,at-1,20812,7);
  }finally{db.close();}
  const {summary,stageDir}=runMigration({command:'stage',source,target});
  assert.deepEqual([summary.sourceRetention,summary.retention,summary.difference],[6,4,0]);
  const staged=new DatabaseSync(join(stageDir,'memory','memory.sqlite'),{readOnly:true});
  try{
    const row=staged.prepare('SELECT r.pinned,r.last_seen,r.seen_day,r.recalls,e.pinned AS entryPin FROM narrative_retention r JOIN narrative_entries e USING(id) WHERE event_id=?').get(wx(1));
    assert.deepEqual({...row},{pinned:0,last_seen:at+5,seen_day:20812,recalls:7,entryPin:0});
  }finally{staged.close();}
  assert.equal(runMigration({command:'verify',source,target}).ok,true);
  assert.equal(runMigration({command:'activate',source,target}).state,'native-ready');
});
test('缺少全量 JSONL 仍可盘点、核验及激活，Windows 配置路径兼容大小写',async t=>{
  const {source,target,memory}=await fixture(t);
  rmSync(join(memory,'memory-card-full.jsonl'));
  const {summary}=runMigration({command:'stage',source,target});
  assert.equal(summary.missingFullCard,true);
  assert.deepEqual([summary.source,summary.added,summary.difference],[5,3,0]);
  assert.equal(runMigration({command:'verify',source,target}).ok,true);
  const realBridge=join(target,'bridge.local.json');
  writeFileSync(realBridge,JSON.stringify({memoryBackend:'surfcore',paused:true}));
  const bridgeFile=join(target,process.platform==='win32'?'BRIDGE.LOCAL.JSON':'bridge.local.json');
  assert.equal(runMigration({command:'activate',source,target,bridgeFile}).state,'native-ready');
  assert.equal(JSON.parse(readFileSync(realBridge)).memoryBackend,'native');
});

test('单独存在冲突或坏行时都必须明确放行，恢复中断切换也不能绕过',async t=>{
  for(const issue of ['conflicts','parseFailed']){
    const {source,target,memory}=await fixture(t);
    const file=join(memory,'memory-card-full.jsonl');
    const remove=issue==='conflicts'?'{broken':'冲突内容';
    writeFileSync(file,readFileSync(file,'utf8').split('\n').filter(line=>!line.includes(remove)).join('\n'));
    const {summary}=runMigration({command:'stage',source,target});
    assert.equal(summary[issue],1);
    assert.equal(summary.conflicts+summary.parseFailed,1);
    const pending=join(target,'migrations','v4','pending.json');
    writeFileSync(pending,JSON.stringify({...JSON.parse(readFileSync(pending)),phase:'activating'}));
    for(const command of ['verify','activate','recover']){
      const result=runMigration({command,source,target,allowReview:'true'});
      assert.equal(result.ok,false);
      assert.equal(result.state,'review-required');
      assert.equal(existsSync(join(target,'memory')),false);
    }
    assert.equal(runMigration({command:'recover',source,target,allowReview:true}).state,'native-ready');
    assert.equal(JSON.parse(readFileSync(join(target,'memory','migration-v4.json'))).reviewed[issue],1);
  }
});

test('P1-2 迁移保留旧卡 pinned=1、取消置顶项不被热卡强拉热层、verify 检查 memory_segments 泄漏',async t=>{
  const {source,target,memory,at}=await fixture(t);
  const file=join(memory,'memory-card-full.jsonl');
  const lines=readFileSync(file,'utf8').trim().split('\n').filter(l=>!l.includes('{broken')&&!l.includes('冲突内容'));
  const oldAt=Date.now()-45*86400000;
  const baseCard=JSON.parse(lines[0]);
  const pinCard={...baseCard,id:'pin-keep-id',pinned:true,createdAt:new Date(oldAt).toISOString(),
    narrative:{...baseCard.narrative,eventId:wx(90),occurredAt:oldAt}};
  const unpinAt=oldAt-600000;
  const unpinCard={...baseCard,id:'unpin-cold-id',pinned:true,createdAt:new Date(unpinAt).toISOString(),
    narrative:{...baseCard.narrative,eventId:wx(91),occurredAt:unpinAt}};
  lines.push(JSON.stringify({...pinCard,text:'旧卡置顶不能被 retention null 冲掉'}),JSON.stringify({...unpinCard,text:'手工取消置顶不能被热卡拉热'}));
  writeFileSync(file,lines.join('\n'));
  writeFileSync(join(memory,'memory-card.json'),JSON.stringify([pinCard,unpinCard]));
  const db=new DatabaseSync(join(source,'yuyu-memory','memory.sqlite'));
  try{
    const ins=db.prepare('INSERT INTO narrative_retention VALUES(?,?,?,?,?,?)');
    ins.run('pin-keep-id','scope',null,oldAt,20000,1);
    ins.run('unpin-cold-id','scope',0,oldAt,20000,0);
  }finally{db.close();}
  const {stageDir}=runMigration({command:'stage',source,target});
  const staged=new DatabaseSync(join(stageDir,'memory','memory.sqlite'));
  try{
    const pinSeg=staged.prepare(`SELECT m.pinned,m.tier FROM memory_segments m JOIN segment_sources s ON s.segment_id=m.id WHERE s.event_id=?`).get(wx(90));
    assert.deepEqual({...pinSeg},{pinned:1,tier:'hot'});
    const unpinSeg=staged.prepare(`SELECT m.pinned,m.tier FROM memory_segments m JOIN segment_sources s ON s.segment_id=m.id WHERE s.event_id=?`).get(wx(91));
    assert.deepEqual({...unpinSeg},{pinned:0,tier:'archived'});
    // 验证 verify() 能捕获 memory_segments 中残留的撤回来源正文
    staged.prepare("UPDATE memory_segments SET summary_text='泄露原文' WHERE id=(SELECT segment_id FROM segment_sources WHERE event_id=?)").run(wx(90));
    staged.prepare('ATTACH DATABASE ? AS rev').run(join(stageDir,'memory','revocations.sqlite'));
    staged.prepare('INSERT OR IGNORE INTO rev.core_revoked_sources VALUES (?)').run(wx(90));
  }finally{staged.close();}
  assert.throws(()=>runMigration({command:'verify',source,target}),/暂存资产已改变|撤回正文重现/);
});

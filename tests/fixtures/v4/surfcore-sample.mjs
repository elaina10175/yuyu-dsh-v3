import path from 'node:path';
import {mkdirSync,writeFileSync} from 'node:fs';
import {openMemoryEngine} from '../../../src/memory/engine.js';
import {createWorkStore} from '../../../src/memory/work-store.js';

export const wx = n => 'wxdb:'+n.toString(16).padStart(64,'0');
export async function createSurfcoreSample(root) {
  const source=path.join(root,'surfcore'),target=path.join(root,'yuyu-v3');
  const character=path.join(source,'characters','yuyu'), memory=path.join(character,'memory');
  const put=(file,value)=>{
    mkdirSync(path.dirname(file),{recursive:true});
    writeFileSync(file,typeof value==='string'?value:JSON.stringify(value));
  };
  const at=Date.parse('2026-12-24T08:00:00Z');
  const config={accountId:'sample',generation:'gen',peers:[{chatId:'owner',chatType:'private',isMaster:true}]};
  const engine=await openMemoryEngine({directory:path.join(source,'yuyu-memory'),config,index:false,profileFile:path.join(root,'unused')});
  const {store,dialogue,policy}=engine;
  const base={accountId:'sample',epoch:'gen',chatId:'owner',chatType:'private',subject:'owner'};
  const scope=JSON.stringify(['sample','private','owner']);
  const entry=(n,text,meta={})=>({id:'yuyu-dialogue:old-'+n,source:'yuyu-dialogue',platform:'wechat',text,isSelf:false,
    createdAt:new Date(at+n).toISOString(),importance:90,narrative:{...base,eventId:wx(n),digest:'old-hash',...meta}});
  const cards=[];
  try {
    const record=(n,text)=>dialogue.record({...base,channel:'wechat',conversationId:base.chatId,eventId:wx(n),
      speakerId:base.subject,role:'user',occurredAt:at+n,text});
    record(1,'  山谷里的蓝色风筝  ');
    record(2,'应当彻底遗忘的旧纸船');
    policy.revokeSource(wx(2),'sample-withdraw');
    record(3,'旧库清空的橙色灯笼');
    store.db.prepare("UPDATE dialogue_messages SET body='' WHERE event_id=?").run(wx(3));
    dialogue.recordWechatShare({origin:'proactive',proactiveKind:'bili-share',...base,generation:'gen'},
      {kind:'observed-self-message',messageId:wx(4),text:'灯塔航拍视频 BV1aa411c7mD',observedAt:at+4});
    dialogue.record({...base,channel:'wechat',conversationId:'club@chatroom',eventId:wx(6),speakerId:'friend',
      role:'user',occurredAt:at+6,text:'群里的天文望远镜',originId:wx(60)});
    store.db.exec(`CREATE TABLE narrative_retention(id TEXT PRIMARY KEY,scope TEXT NOT NULL,pinned INTEGER,
      last_seen INTEGER,seen_day INTEGER,recalls INTEGER NOT NULL DEFAULT 0)`);
    const retain=store.db.prepare('INSERT INTO narrative_retention VALUES (?,?,?,?,?,?)');
    retain.run('yuyu-dialogue:old-1',scope,1,at,20811,4);
    retain.run('yuyu-dialogue:old-5',scope,0,at-200,20810,2);
    retain.run('yuyu-dialogue:old-6',JSON.stringify(['sample','group','club@chatroom']),1,at,20811,3);
    retain.run('yuyu-dialogue:old-2',scope,1,at,20811,1);
    const value='偏爱桂花乌龙茶';
    store.bind({...base,senderId:'owner'},{kind:'admitted-message',eventId:wx(8),text:'记住：'+value,sentAt:at}).rememberExplicit();
    const fact=store.db.prepare('SELECT * FROM facts').get();
    store.db.prepare("INSERT INTO person_dossiers(uid,summary,status,source_event_ids,created_at,updated_at) VALUES (?,?,?,?,?,?)")
      .run('owner','风筝收藏爱好者','ready',JSON.stringify([wx(1)]),at,at);
    cards.push(entry(1,'山谷里的蓝色风筝'),entry(2,'应当彻底遗忘的旧纸船'),entry(3,'旧库清空的橙色灯笼'),
      {...entry(5,'秋天去看银杏树'),pinned:true},entry(5,'秋天去看银杏树'),entry(5,'冲突内容不应可检索'),
      entry(6,'群里的天文望远镜',{chatId:'club@chatroom',chatType:'group',subject:'friend',originId:wx(60),quotedSourceId:wx(61)}),
      {...entry(7,'桌宠的彩色积木',{accountId:'desk',epoch:'e1',chatType:'desktop',chatId:'desktop-private',
        subject:'sample-pet-owner',eventId:'coopanion:["desk","e1","native-desktop:1"]'}),platform:'pet'},
      {id:'yuyu-fact:'+fact.id,source:'yuyu-fact',platform:'wechat',text:value,createdAt:new Date(at).toISOString(),
        narrative:{...base,eventId:wx(8),digest:fact.content_hash}});
  } finally {await engine.stop();}
  put(path.join(memory,'memory-card-full.jsonl'),cards.map(row=>JSON.stringify(row)).join('\n')+'\n{broken\n');
  put(path.join(memory,'memory-card.json'),{entries:[cards[0],cards[3]]});
  const work=createWorkStore(path.join(memory,'work.sqlite'));
  try {
    for(const project of ['project-a','project-b'])work.save({project,sessionId:'demo',turn:1,endedAt:at,summary:{goal:'整理样例',outcome:'已验证'}});
  } finally {work.close();}
  const materials={core:'样例发布版羽羽',tone:'轻声说话',style:{emojiLevel:'关'},
    scenes:{'wechat-private':'自然接话','wechat-group':'简短接梗','desktop-private':'气泡交流','work-private':'分步核对'}};
  put(path.join(character,'yuyu-revision.json'),{materials});
  put(path.join(character,'yuyu-persona.json'),{name:'羽羽',core:materials.core});
  put(path.join(character,'persona.md'),'散文件草稿');
  put(path.join(character,'persona.tone.md'),materials.tone);
  put(path.join(character,'yuyu-style.json'),materials.style);
  for(const [name,text] of Object.entries(materials.scenes))put(path.join(character,'persona.scenes',name+'.md'),text);
  put(path.join(character,'snapshots','auto-2026-12-24','persona.md'),'历史样例');
  put(path.join(source,'embedding-packs','cloud','config.json'),{active:'demo',providers:{demo:{allowRemote:false,endpoint:'https://example.invalid'}}});
  return {source,target,at,config,character,memory,materials};
}

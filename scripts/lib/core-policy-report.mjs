import {copyFileSync,mkdtempSync,readFileSync,rmSync,rmdirSync,writeFileSync} from 'node:fs';
import path from 'node:path';
import {MemoryStore} from '../../src/memory/store.js';
import {IdentityService} from '../../src/core/identity.js';
import {MemoryPolicy} from '../../src/core/policy.js';

const [backup, output] = process.argv.slice(2);
if (!backup || !output) throw new Error('Usage: node scripts/lib/core-policy-report.mjs <P0 backup> <report JSON>');
const temp = mkdtempSync(path.join(path.resolve(backup),'policy-dry-run-'));
let store;
try {
  for (const name of ['memory.sqlite','revocations.sqlite'])
    copyFileSync(path.join(backup,'runtime',name),path.join(temp,name));
  const config = JSON.parse(readFileSync(path.join(backup,'settings','bridge.local.json'),'utf8').replace(/^\uFEFF/u,''));
  store = new MemoryStore(path.join(temp,'memory.sqlite'),path.join(temp,'revocations.sqlite'));
  const identity = new IdentityService(store.journal);
  const policy = new MemoryPolicy({store,identity,crossTalk:config.crossTalk});
  const configuredOwners = (config.peers??[]).filter(peer=>peer.isMaster===true&&peer.chatType==='private');
  for (const peer of configuredOwners) identity.ensureWechatOwner({accountId:config.accountId,subjectId:peer.chatId});
  identity.registerCoopanion({accountId:'synthetic-desktop',epoch:'synthetic-epoch'});
  const desktop = identity.coopanion({accountId:'synthetic-desktop',epoch:'synthetic-epoch'});
  const candidateRows = [...store.policyCandidates()];
  const recipients = {
    ownerPrivate: configuredOwners.map(peer=>identity.wechat({accountId:config.accountId,generation:config.generation,
      chatId:peer.chatId,chatType:'private',senderId:peer.chatId,eventId:'wxdb:synthetic-probe'})),
    unboundPrivate: [identity.wechat({accountId:config.accountId,generation:config.generation,chatId:'synthetic-private',
      chatType:'private',senderId:'synthetic-private',eventId:'wxdb:synthetic-probe'})],
    otherGroup: [identity.wechat({accountId:config.accountId,generation:config.generation,chatId:'synthetic-group',
      chatType:'group',senderId:'synthetic-person',eventId:'wxdb:synthetic-probe'})],
    desktopUnbound: [desktop]
  };
  const range = values => values.length ? {min:Math.min(...values),max:Math.max(...values)} : null;
  const compare = destinations => ({
    recipients:destinations.length,
    before:range(destinations.map(destination=>{
      if(destination.channel==='coopanion')return 0;
      const own=store.activeForRecall(destination.scope,{limit:100000});
      const global=store.globalFacts(destination.scope,{limit:100000});
      return new Set([...own,...global].map(row=>row.id)).size;
    })),
    after:range(destinations.map(destination=>candidateRows.filter(row=>policy.authorizeMemoryRead(destination,row)).length))
  });
  const visibility = Object.fromEntries(Object.entries(recipients).map(([label,destinations])=>[label,compare(destinations)]));
  identity.bindOwner({channel:'coopanion',accountId:desktop.accountId,subjectId:desktop.subjectId,actorId:'fixture',reason:'Dry-run binding'});
  visibility.desktopBoundWithoutGrant=compare([desktop]);
  const report = {
    stage:'P3', at:new Date().toISOString(), data:'private P0 copies, aggregate only',
    crossTalkMode:config.crossTalk?.mode??null,
    visibility,
    activeBySource:store.db.prepare("SELECT platform,chat_type,type,COUNT(*) AS count FROM facts WHERE status='active' GROUP BY 1,2,3").all(),
    unverifiedCandidates:candidateRows.filter(row=>!policy.describeAudience(row.id).sourceVerified).length,
    unscopedPersonNotes:store.db.prepare('SELECT COUNT(*) AS count FROM person_notes').get().count,
    localGrowth:store.db.prepare("SELECT COUNT(*) AS count FROM growth_entries WHERE stage IN ('stable','candidate')").get().count,
    chatSummaries:'contain no shared audience metadata, keep within source conversation',
    dryRunOnly:true
  };
  writeFileSync(output,JSON.stringify(report,null,2)+'\n');
} finally {
  store?.close();
  for (const name of ['memory.sqlite','revocations.sqlite']) {
    for (const suffix of ['', '-wal', '-shm']) rmSync(path.join(temp,name+suffix),{force:true});
  }
  rmdirSync(temp);
}

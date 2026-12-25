import { safeDisplayName } from '../delivery/ledger.js';
import { randomBytes, randomUUID } from 'node:crypto';
import { computeFamiliarity, FAMILIARITY_LABELS, validateDossierOperation } from '../memory/person-dossier.js';
import { currentExpiry } from '../memory/growth.js';
import { inspectPersonCard } from '../memory/person-card.js';
import { groupMemberAliases } from '../memory/group-members.js';

export function createMemoryAdmin({ memoryStore, growth, groupLexicon = null, registry, config, retrieval, memory, indexer, embedding, episodes,
  personDossier = null, personRelations = memoryStore?.personRelations }) {
  const dossiers=memoryStore?.personDossiers;
  const chatScopes=()=>registry.list().filter(chat=>chat.chatType==='private'||(chat.chatType==='group'&&config?.memoryGroupEnabled===true&&chat.groupMode==='regular'))
    .map(chat=>({chatId:chat.chatId,name:chat.displayName,chatType:chat.chatType,isMaster:chat.isMaster===true,
      scope:JSON.stringify([config.accountId,chat.chatType,chat.chatId])}));
  const chatLabelOf=scope=>{
    try{
      const parsed=JSON.parse(scope);
      const chat=registry.get(parsed[2]);
      const prefix=parsed[1]==='group'?'群聊 · ':'私聊 · ';
      return prefix+(chat?.displayName??parsed[2]);
    }catch{return scope;}
  };
  const ownerPrivateAllowed=scope=>{
    const parsed=JSON.parse(scope);
    if(parsed[0]!==config.accountId||parsed[1]!=='private')return false;
    const chat=registry.get(parsed[2]);
    if(memoryStore.policy?.identity?.wechatOwnerConflict?.(config.accountId))return false;
    if(chat?.isMaster===true)return true;
    return memoryStore?.policy?.identity?.resolveSubject?.('wechat',config.accountId,parsed[2])==='person:owner';
  };
  // 成长记事的范围校验与长期记忆同一套：只认当前账号、登记簿里的会话；
  // 群成长还必须显式打开群记忆且是 regular 群，避免私聊内容被误挂到群里。
  const growthScopeKnown=scope=>{
    let parsed;
    try{parsed=JSON.parse(scope);}catch{throw new Error('成长记事范围无效');}
    if(!Array.isArray(parsed)||parsed.length!==3)throw new Error('成长记事范围无效');
    if(parsed[0]!==config.accountId)throw new Error('成长记事范围不属于当前账号');
    if(!registry.has(parsed[1],parsed[2]))throw new Error('成长记事范围不属于当前已授权会话');
    if(parsed[1]==='group'&&!(config.memoryGroupEnabled===true&&registry.get(parsed[2])?.groupMode==='regular'))
      throw new Error('这个群没有开启成长记事');
    return String(scope);
  };
  const ensureGrowthId=id=>{
    const row=growth.db.prepare('SELECT scope FROM growth_entries WHERE id=?').get(String(id));
    if(!row)throw new Error('成长记录不存在');
    growthScopeKnown(row.scope);
    return String(id);
  };
  const authorizedPrivateScopes=()=>registry.list().filter(chat=>chat.chatType==='private').map(chat=>JSON.stringify([config.accountId,'private',chat.chatId]));
  const authorizedGroupScopes=()=>config?.memoryGroupEnabled===true
    ?registry.list().filter(chat=>chat.chatType==='group'&&chat.groupMode==='regular').map(chat=>JSON.stringify([config.accountId,'group',chat.chatId]))
    :[];
  const isOwner=uid=>{
    if(memoryStore.policy?.identity?.wechatOwnerConflict?.(config.accountId))return false;
    const chat=registry.get(uid);
    return (chat?.chatType==='private'&&chat.isMaster===true)||
      memoryStore.policy?.identity?.resolveSubject?.('wechat',config.accountId,uid)==='person:owner';
  };
  const requireRelationGroup=scope=>{
    if(!personRelations||!authorizedGroupScopes().includes(scope))throw new Error('群内关系仅限开启群记忆的常规群聊');
    return JSON.parse(scope)[2];
  };
  const personView=uid=>{
    const scopes=chatScopes();
    const destinationByScope=scope=>{
      try{
        const [accountId,chatType,chatId]=JSON.parse(scope);
        return memoryStore.policy?.identity?.wechat({accountId,generation:config.generation,chatType,chatId,
          senderId:chatType==='private'?chatId:uid,eventId:'wxdb:preview'});
      }catch{return null;}
    };
    const view=inspectPersonCard({store:memoryStore,growth,relations:personRelations,policy:memoryStore.policy,
      uid,personDossier,owner:isOwner(dossiers?.canonicalUid(uid)??uid),allowedScopes:scopes.map(item=>item.scope),accountId:config.accountId,chatLabelOf,destinationByScope,
      nameInScope:(scope,target)=>registry.get(JSON.parse(scope)[2])?.members?.[target]});
    return{...view,scopes};
  };
  const ownerConflict=()=>Boolean(config&&(config.peers?.filter(p=>p.isMaster===true).length>1||
    memoryStore?.policy?.identity?.wechatOwnerConflict?.(config.accountId)));
  const annotateAdminItem=item=>{
    const desktop=item.platform==='coopanion'||item.chatType==='desktop';
    const group=item.chatType==='group';
    const chat=!desktop&&item.chatId?registry.get(item.chatId):null;
    const name=safeDisplayName(chat?.displayName,item.chatId,item.subjectId);
    const sourceLabel=desktop?'桌宠':name?(group?'群聊 · ':'私聊 · ')+name:group?'已开启记忆群':'已授权私聊';
    const policy=memoryStore.policy;
    const audience=policy?.audience?.({...item,fingerprint:item.contentHash});
    const sharing=policy?.memorySharingConfig?.();
    const visibilityLabel=item.sensitive||(audience?.explicit&&audience.kind==='conversation')?'仅当前会话可见（已锁定）':
      audience?.kind==='explicit-set'?'仅指定联系人可见':
      audience?.kind==='public'?'公开记忆（允许跨端使用）':
      audience?.kind==='owner-private'?'主人私聊与桌宠可见':
      !group&&(desktop||chat?.isMaster||config?.peers?.some(p=>p.isMaster&&p.chatId===item.chatId))&&(sharing?.ownerUnified||sharing?.trustedChats?.includes(item.chatId))?'主人跨端可见（受共享策略）':
      item.visibility==='owner-unified'?'主人私聊与桌宠可见':
      group||item.visibility==='group'?(config?.memoryGroupEnabled?'仅本群可见':'群记忆已关闭'):desktop?'仅桌宠可见':'仅当前私聊可见';
    const kind=item.sourceKind;
    const sourceKindLabel=kind==='correction'||(kind==='operator'&&item.replaces)?'主人更正':
      kind==='operator'?'面板录入':['message','explicit','confirmed-preference'].includes(kind)?'聊天原话':
      ['inference','episode','group-observer-episode'].includes(kind)?'归纳候选':'系统记录';
    const view={...item,sourceLabel,visibilityLabel,sourceKindLabel,updatedAt:item.updatedAt??item.createdAt??item.saidAt,
      canCorrect:!['revoked','superseded'].includes(item.status)};
    if(!view.canCorrect&&'text' in view)view.text=view.quote=item.status==='revoked'?'[已遗忘]':'[已更正替代]';
    // 以事实 id 执行更正和遗忘。保留旧字段形状，不把微信标识带入条目展示。
    const mask=value=>typeof value==='string'&&/wxid_|@chatroom/i.test(value)?'已隐藏':value;
    for(const key of ['accountId','chatId','subjectId','about','sourceEventId']){
      if(key in view)view[key]=mask(view[key]);
    }
    if(Array.isArray(view.sourceEventIds))view.sourceEventIds=view.sourceEventIds.map(mask);
    if(view.scope)view.scope=JSON.stringify(JSON.parse(view.scope).map(mask));
    return view;
  };
  const growthStats=()=>{
    if(!growth)return null;
    const stats=growth.admin('stats',{});
    return{...stats,scopes:stats.scopes.filter(row=>{try{growthScopeKnown(row.scope);return true;}catch{return false;}})};
  };
  const knownScope=scope=>{
    const parsed=JSON.parse(scope);
    if(parsed[0]!==config.accountId)throw new Error('范围不属于当前账号');
    if(!registry.has(parsed[1],parsed[2]))throw new Error('范围不属于当前已授权会话');
    if(parsed[1]==='group'&&!authorizedGroupScopes().includes(scope))throw new Error('这个群没有开启群记忆');
    return scope;
  };
  const runScopedSearch=(query,{scopeMode='private',scope=null,limit=50}={})=>{
    if(!memoryStore)throw new Error('长期记忆未启用');
    const q=String(query??'').trim();
    if(scope!=null&&scope!==''){
      knownScope(scope);
      return memoryStore.adminSearch(q,{limit,scopes:[String(scope)]}).map(annotateAdminItem);
    }
    const mode=scopeMode||'private';
    let rows;
    if(mode==='private'){
      rows=memoryStore.adminSearch(q,{limit,scopes:authorizedPrivateScopes()});
    }else if(mode==='group'){
      rows=memoryStore.adminSearch(q,{limit,scopes:authorizedGroupScopes()});
    }else if(mode==='desktop'){
      rows=memoryStore.adminSearch(q,{limit,platforms:['coopanion']});
    }else if(mode==='all'){
      rows=memoryStore.adminSearch(q,{limit,scopes:[...authorizedPrivateScopes(),...authorizedGroupScopes()],platforms:['coopanion']});
    }else{
      throw new Error('搜索范围无效');
    }
    return rows.map(annotateAdminItem);
  };
  return { growthStats,
    searchMemory(query,options={}){return runScopedSearch(query,options);},
    memoryAdmin(action,values={}){
      if(!memoryStore)throw new Error('长期记忆未启用');
      const ensureId=id=>{
        const row=memoryStore.db.prepare('SELECT scope,platform FROM facts WHERE id=?').get(String(id));
        if(!row)throw new Error('记忆不存在');
        if(row.platform!=='coopanion')knownScope(row.scope);
        return id;
      };
      const refresh=extra=>({...extra,diagnostics:memoryStore.diagnostics(),growth:growthStats(),indexer:indexer?.status()??null,retrieval:retrieval?.status()??null,embedding:embedding?.status()??null,episodes:episodes?.status()??null});
      const canManageNarrative=(source,platform)=>{
        if(platform==='pet')return source.chatType==='desktop';
        return source.accountId===config.accountId&&(!source.epoch||source.epoch===config.generation)&&
          registry.has(source.chatType,source.chatId);
      };
      const resultFor=(uid,extra={})=>{
        const person=personView(uid);
        return{ok:true,...extra,person,dossier:person.dossier};
      };
      if(action.startsWith('dossier')||['personRemark','personMerge','personUnmerge'].includes(action)){
        const args=validateDossierOperation({...values,op:action});
        const {uid}=args;
        if(['dossierStatus','dossierModel','dossierConfig','dossierRefresh','dossierColdStart'].includes(action)&&!personDossier)
          throw new Error('人物档案整理服务未启用');
        switch(action){
          case 'dossierStatus':return personDossier.status();
          case 'dossierModel':return personDossier.setModel(args);
          case 'dossierConfig':return personDossier.setConfig(args);
          case 'dossierColdStart':return personDossier.coldStart(args);
          case 'dossierRefresh':return personDossier.synthesize(uid,{manual:true,force:args.force,reason:'manual'}).then(result=>
            resultFor(uid,{...result,ok:result.status==='ready'}));
          case 'dossierEdit':{
            if(args.privateImpression&&!isOwner(dossiers.canonicalUid(uid)))throw new Error('私下印象仅限主人档案');
            dossiers.edit(uid,args);
            return resultFor(uid);
          }
          case 'dossierLock':dossiers.setLocked(uid,args.locked,args);return resultFor(uid);
          case 'dossierRollback':dossiers.rollback(uid,args.versionId,{...args,isOwnerUid:isOwner});return resultFor(uid);
          case 'personRemark':dossiers.setRemark(uid,args.remark);return resultFor(uid);
          case 'personMerge':{
            const merged=dossiers.mergeAlias(args.aliasUid,args.canonicalUid,{note:args.note,isOwnerUid:isOwner});
            return resultFor(args.canonicalUid,merged);
          }
          case 'personUnmerge':return resultFor(args.aliasUid,{removed:dossiers.unmergeAlias(args.aliasUid)});
        }
      }
      switch(action){
        case 'narrative-review':{
          if(!retrieval?.visibleToAdmin)throw new Error('羽羽叙事记忆未启用');
          const platform=values.platform==='pet'?'pet':'wechat';
          return retrieval.review({platform,tier:values.tier,card:values.card==='full'?'full':'decayed',
            query:String(values.query??'').slice(0,200),limit:25,scopeFilter:source=>canManageNarrative(source,platform)});
        }
        case 'narrative-pin':{
          const id=String(values.id??'');
          if(!retrieval?.visibleToAdmin(id,canManageNarrative)||!retrieval.pin(id,values.pinned))
            throw new Error('这条记忆已失效或不在当前管理范围');
          return {ok:true};
        }
        // 管理员看得到的写入范围：私聊恒在；群只有明确打开群记忆后才出现，避免悄悄往群里写。
        case 'scopes':return{ownerConflict:ownerConflict(),items:chatScopes()};
        case 'search':return{ownerConflict:ownerConflict(),items:runScopedSearch(values.query,{scopeMode:values.scopeMode,scope:values.scope,limit:values.limit??50})};
        case 'list':return{ownerConflict:ownerConflict(),items:memoryStore.adminList(knownScope(values.scope),{limit:values.limit,includeRevoked:values.includeRevoked===true}).map(annotateAdminItem)};
        case 'get':return{item:annotateAdminItem(memoryStore.adminGet(ensureId(values.id)))};
        case 'add':{
          const peer=registry.list().find(chat=>chat.chatId===values.chatId&&(chat.chatType==='private'||(chat.chatType==='group'&&config.memoryGroupEnabled===true&&chat.groupMode==='regular')));
          if(!peer)throw new Error(config.memoryGroupEnabled===true?'只能写入已授权的私聊或已开启记忆的群':'只能写入已授权的私聊');
          const value=String(values.text??'').trim(),quote=String(values.quote??value).trim();
          if(!value||!quote)throw new Error('记忆内容不能为空');
          // 群记忆必须带一个真实发言人；管理员写入时用群主身份占位，来源标 operator。
          const senderId=peer.chatType==='group'?(String(values.senderId??'').trim()||peer.triggerSenderId||peer.chatId):peer.chatId;
          const fact=memoryStore.bind({accountId:config.accountId,chatType:peer.chatType,chatId:peer.chatId,senderId},
            {kind:'admitted-message',eventId:'operator:'+Date.now()+':'+randomBytes(4).toString('hex'),text:quote,sentAt:Date.now()}).operator(value,quote);
          retrieval?.clear();memory?.clearRecalls?.();
          return refresh({item:annotateAdminItem(fact)});
        }
        case 'correct':{
          const item=memoryStore.adminCorrect(ensureId(values.id),String(values.text??'').trim(),String(values.quote??values.text??'').trim());
          retrieval?.clear();memory?.clearRecalls?.();
          return refresh({item:annotateAdminItem(item)});
        }
        case 'forget':{
          const item=memoryStore.adminRevoke(ensureId(values.id),'forgotten');
          retrieval?.clear();memory?.clearRecalls?.();
          return refresh({item:annotateAdminItem(item)});
        }
        case 'diagnostics':return refresh({});
        // —— 人物档案：基于 GrowthJournal + facts.about 的聚合视图（兼容只读旧备注确认导入）——
        case 'people':{
          const scopes=chatScopes();
          const allowedScopes=scopes.map(item=>item.scope);
          const scopeArg=JSON.stringify(allowedScopes);
          const rows=memoryStore.db.prepare(`SELECT p.*,COUNT(n.id) AS notes FROM people p
            LEFT JOIN person_notes n ON n.uid=p.uid GROUP BY p.uid ORDER BY p.last_seen_at DESC,p.uid`).all();
          const now=memoryStore.now();
          const relationCounts=personRelations?.countByPerson({allowedScopes});
          const growthCounts=new Map((growth?memoryStore.db.prepare(`SELECT subject,COUNT(*) AS total_entries,
            COUNT(*) FILTER (WHERE stage IN ('candidate','stable','needs-review') AND
              (${currentExpiry} IS NULL OR ${currentExpiry}>?)) AS growth_count,
            COUNT(*) FILTER (WHERE stage IN ('candidate','stable','needs-review') AND ${currentExpiry}<=?) AS expired_count,
            COUNT(*) FILTER (WHERE stage IN ('archived','resolved','muted')) AS archived_count FROM growth_entries
            WHERE scope IN (SELECT value FROM json_each(?)) OR (source_kind='operator' AND visibility='owner-unified' AND account_id=?)
            GROUP BY subject`).all(now,now,scopeArg,config.accountId):[]).map(row=>[row.subject,row]));
          const facts=new Map(memoryStore.db.prepare(`SELECT f.about,COUNT(*) AS n FROM facts f
            WHERE f.about IS NOT NULL AND f.status='active' AND f.type IN ('fact','episode')
              AND (f.expires_at IS NULL OR f.expires_at>?) AND (f.sensitive<>1 OR f.scope IN (SELECT value FROM json_each(?)))
              AND NOT EXISTS(SELECT 1 FROM revocations.revocations r WHERE r.fact_id=f.id OR (r.scope=f.scope AND r.fingerprint=f.fingerprint))
            GROUP BY f.about`).all(memoryStore.now(),scopeArg).map(row=>[row.about,row.n]));
          const known=new Set(rows.map(row=>row.uid));
          for(const entry of scopes){
            if(entry.chatType==='private'&&entry.isMaster&&!known.has(entry.chatId)){
              rows.push({uid:entry.chatId,name:entry.name,chats:JSON.stringify(['private:'+entry.chatId]),
                first_seen_at:null,last_seen_at:null,count:0});
            }
          }
          // 冷启动可从历史归档发现未经过 notePerson 的人物。
          const stats=personDossier?.statistics?.()??new Map();
          const listed=new Set(rows.map(row=>row.uid));
          for(const {uid} of memoryStore.db.prepare("SELECT uid FROM person_dossiers WHERE status IN ('ready','stale')").all()){
            if(listed.has(uid))continue;
            const activity=stats.get(uid);
            rows.push({uid,count:0,chats:'[]',first_seen_at:null,last_seen_at:activity?.maxOccurredAt??null});
          }
          const aliases=memoryStore.db.prepare('SELECT alias_uid AS aliasUid,canonical_uid AS canonicalUid,note,created_at AS createdAt FROM person_aliases ORDER BY created_at').all();
          const byUid=new Map(rows.map(row=>[row.uid,row]));
          const combined=new Map();
          const mainOf=new Map(),aliasesOf=new Map();
          for(const {aliasUid,canonicalUid} of aliases){
            mainOf.set(aliasUid,canonicalUid);
            if(!aliasesOf.has(canonicalUid))aliasesOf.set(canonicalUid,[]);
            aliasesOf.get(canonicalUid).push(aliasUid);
          }
          for(const row of rows){
            const uid=mainOf.get(row.uid)??row.uid;
            if(!combined.has(uid)){
              const main=byUid.get(uid)??{...row,uid};
              combined.set(uid,{...memoryStore.personPublic(main),count:0,chats:[],notes:0,growthCount:0,
                expiredGrowthCount:0,archivedGrowthCount:0,totalEntries:0,factCount:0,relationCount:0,
                isOwner:isOwner(uid),aliasUids:aliasesOf.get(uid)??[]});
            }
            const item=combined.get(uid);
            item.count+=row.count;
            item.notes+=row.notes??0;
            item.chats=[...new Set([...item.chats,...memoryStore.personPublic(row).chats])];
            if(row.first_seen_at!=null&&(item.firstSeenAt==null||item.firstSeenAt>row.first_seen_at))item.firstSeenAt=row.first_seen_at;
            if(row.last_seen_at!=null&&(item.lastSeenAt==null||item.lastSeenAt<row.last_seen_at))item.lastSeenAt=row.last_seen_at;
          }
          const items=[...combined.values()];
          for(const item of items){
            // 别名可以只有成长记事、尚无 people 行。与详情使用相同的主体集合。
            for(const subject of [item.uid,...item.aliasUids]){
              const entries=growthCounts.get(subject);
              item.growthCount+=entries?.growth_count??0;
              item.expiredGrowthCount+=entries?.expired_count??0;
              item.archivedGrowthCount+=entries?.archived_count??0;
              item.totalEntries+=entries?.total_entries??0;
              item.factCount+=facts.get(subject)??0;
              item.relationCount+=relationCounts?.get(subject)??0;
            }
            const row=dossiers.get(item.uid),activity=stats.get(item.uid);
            if(!item.count&&activity)item.count=activity.totalCount;
            const familiarity=item.isOwner?'owner':activity?.familiarity??row?.familiarity??computeFamiliarity({msgCount:item.count});
            const sourceRevoked=Boolean(row?.sourceRevoked),dossierInvalidated=sourceRevoked||row?.status==='stale';
            Object.assign(item,{hasDossier:row?.status==='ready'&&!dossierInvalidated,sourceRevoked,dossierInvalidated,familiarity,familiarityLabel:FAMILIARITY_LABELS[familiarity],
              dossierSummary:dossierInvalidated?'':row?.summary??'',dossierUpdatedAt:row?.updatedAt??null,dossierLocked:row?.locked??false,
              pendingNewMessages:activity?.pendingNewMessages??0});
          }
          const rank=item=>item.isOwner?0:item.hasDossier||['close','familiar'].includes(item.familiarity)?1:
            item.notes||item.growthCount||item.factCount||item.relationCount||(!personDossier&&item.totalEntries)?2:3;
          items.sort((a,b)=>rank(a)-rank(b)||b.lastSeenAt-a.lastSeenAt);
          // 未接入整理器的旧调用保留原分页默认值。
          const limit=Number.isInteger(values.limit)?Math.max(1,Math.min(500,values.limit)):personDossier?500:200;
          return{scopes,items:items.slice(0,limit),dossierStatus:personDossier?.status()??null,aliases,aliasCount:aliases.length};
        }
        case 'person':{
          const uid=String(values.uid??'').trim();
          if(!uid)throw new Error('需要指定人物');
          return personView(uid);
        }
        case 'relationAdd':{
          const {scope,subjectA,subjectB,relation,quote}=values;
          const chatId=requireRelationGroup(scope);
          const members=groupMemberAliases(memoryStore,registry.get(chatId));
          if(!members.has(subjectA)||!members.has(subjectB)||subjectA===subjectB)throw new Error('需要两个不同的真实群成员');
          personRelations.observe({scope,accountId:config.accountId,chatId,subjectA,subjectB,relation,quote,
            eventId:'operator:'+randomUUID(),sourceKind:'operator'});
          return{ok:true,person:personView(subjectA)};
        }
        case 'relationRemove':{
          const {id}=values;
          if(typeof id!=='string'||!/^relation:[0-9a-f]{64}$/u.test(id))throw new Error('关系编号无效');
          memoryStore.tx(()=>{
            const row=personRelations?.db.prepare('SELECT scope FROM person_relations WHERE id=?').get(id);
            if(!row)throw new Error('群内关系不存在');
            requireRelationGroup(row.scope);
            personRelations.remove({id,scope:row.scope});
          });
          return{ok:true};
        }
        case 'importLegacyNote':{
          if(!growth)throw new Error('成长记事未启用');
          const db=memoryStore.db;
          const noteId=Number(values.id);
          const targetScope=growthScopeKnown(String(values.scope??''));
          const visibility=values.visibility==='owner-unified'?'owner-unified':undefined;
          if(visibility==='owner-unified'&&!ownerPrivateAllowed(targetScope)){
            throw new Error('仅主人的私聊范围支持设为「主人私聊+桌宠」可见');
          }
          const result=memoryStore.tx(()=>{
            const note=db.prepare('SELECT * FROM person_notes WHERE id=?').get(noteId);
            if(!note)throw new Error('历史备注不存在');
            const existing=db.prepare(`SELECT g.* FROM legacy_note_imports i
              JOIN growth_entries g ON g.id=i.growth_id WHERE i.note_id=? AND g.stage<>'archived'`).get(noteId);
            if(existing){
              growthScopeKnown(existing.scope);
              return{imported:growth.public(existing),alreadyImported:true};
            }
            const kindMap={pref:'fact',trait:'impression',thread:'thread',note:'fact'};
            const imported=growth.admin('add',{
              scope:targetScope,
              subject:note.uid,
              kind:kindMap[note.kind]??'fact',
              topic:String(values.topic||'legacy.note'),
              text:note.text,
              quote:note.text,
              basis:'历史备注确认导入',
              ...(visibility?{visibility}:{}),
              ...(values.expiresInDays!==undefined?{expiresInDays:values.expiresInDays}:{}),
            });
            db.prepare(`INSERT INTO legacy_note_imports(note_id,growth_id,imported_at) VALUES (?,?,?)
              ON CONFLICT(note_id) DO UPDATE SET growth_id=excluded.growth_id,imported_at=excluded.imported_at`)
              .run(note.id,imported.id,memoryStore.now());
            return{imported};
          });
          const allowedScopes=chatScopes().map(item=>item.scope);
          return{
            ...result,
            person:inspectPersonCard({store:memoryStore,growth,relations:personRelations,policy:memoryStore.policy,
              uid:result.imported.subject,allowedScopes,accountId:config.accountId,chatLabelOf}),
          };
        }
        case 'personNote':{
          const uid=String(values.uid??'').trim(),note=String(values.text??'').trim();
          if(!uid||!note)throw new Error('需要指定人物和内容');
          const kind=['trait','pref','thread','note'].includes(values.kind)?values.kind:'note';
          memoryStore.addPersonNote(uid,note,{kind});
          return{items:memoryStore.personNotes(uid,{limit:20}).map(row=>({id:row.id,text:row.text,kind:row.kind,createdAt:row.created_at}))};
        }
        case 'personNoteRemove':{
          const uid=String(values.uid??'').trim();
          if(!uid)throw new Error('需要指定人物');
          memoryStore.removePersonNote(uid,Number(values.id));
          return{items:memoryStore.personNotes(uid,{limit:20}).map(row=>({id:row.id,text:row.text,kind:row.kind,createdAt:row.created_at}))};
        }
        default:throw new Error('不支持的管理动作');
      }
    },
    growthAdmin(action,values={}){
      if(!growth)throw new Error('成长记事未启用');
      switch(action){
        case 'scopes':return{items:chatScopes()};
        case 'list':{
          const {scopes:_ignored,chatId,chatType,...rest}=values??{};
          if(rest.scope){
            growthScopeKnown(rest.scope);
            return growth.admin('list',rest);
          }
          if(chatId){
            if(!['private','group'].includes(chatType))throw new Error('成长记事范围无效');
            const scope=JSON.stringify([config.accountId,chatType,String(chatId)]);
            growthScopeKnown(scope);
            return growth.admin('list',{...rest,scope});
          }
          const allowedScopes=chatScopes().map(chat=>JSON.stringify([config.accountId,chat.chatType,chat.chatId]));
          return growth.admin('list',{...rest,scopes:allowedScopes});
        }
        case 'get':return growth.admin('get',{...values,id:ensureGrowthId(values.id)});
        case 'evidence':return growth.admin('evidence',{...values,id:ensureGrowthId(values.id)});
        case 'update':{
          const id=ensureGrowthId(values.id);
          if(values.visibility==='owner-unified'){
            const row=growth.db.prepare('SELECT scope FROM growth_entries WHERE id=?').get(id);
            if(!ownerPrivateAllowed(row.scope))throw new Error('仅主人私聊条目可设为「主人私聊+桌宠」可见');
          }
          return{item:growth.admin('update',{...values,id})};
        }
        case 'resolve':return{item:growth.admin('resolve',{...values,id:ensureGrowthId(values.id)})};
        case 'mute':return{item:growth.admin('mute',{...values,id:ensureGrowthId(values.id)})};
        case 'unmute':return{item:growth.admin('unmute',{...values,id:ensureGrowthId(values.id)})};
        case 'wrong-person':return growth.admin('wrong-person',{...values,id:ensureGrowthId(values.id)});
        case 'archive':return{item:growth.admin('archive',{...values,id:ensureGrowthId(values.id)})};
        case 'restore':return{item:growth.admin('restore',{...values,id:ensureGrowthId(values.id)})};
        case 'rollback':return{item:growth.admin('rollback',{...values,id:ensureGrowthId(values.id)})};
        case 'remove':return growth.admin('remove',{...values,id:ensureGrowthId(values.id)});
        case 'add':{
          growthScopeKnown(values.scope);
          if(values.visibility==='owner-unified'&&!ownerPrivateAllowed(values.scope)){
            throw new Error('仅主人私聊范围可设为「主人私聊+桌宠」可见');
          }
          return{item:growth.admin('add',values)};
        }
        case 'stats':return growthStats();
        default:throw new Error('不支持的成长管理动作');
      }
    },
    lexiconAdmin(action,values={}){
      if(!groupLexicon)throw new Error('群用语功能未启用');
      if(config?.memoryGroupEnabled!==true)throw new Error('群记忆未开启，无法管理群用语');
      const allowedGroups=registry.list().filter(chat=>chat.chatType==='group'&&chat.groupMode==='regular');
      const allowedIds=new Set(allowedGroups.map(chat=>chat.chatId));
      const groupNameOf=chatId=>allowedGroups.find(chat=>chat.chatId===chatId)?.displayName??chatId;
      const ensureLexicon=id=>{
        const item=groupLexicon.get(String(id??''));
        if(!item)throw new Error('群用语词条不存在');
        if(item.accountId!==config.accountId||item.generation!==config.generation||!allowedIds.has(item.chatId)){
          throw new Error('该群用语词条不在当前已授权常规群范围内');
        }
        return item.id;
      };
      const annotate=item=>item?{...item,chatName:groupNameOf(item.chatId)}:null;
      switch(action){
        case 'list':{
          const chatId=values.chatId?String(values.chatId):null;
          if(chatId&&!allowedIds.has(chatId))throw new Error('指定群不在已开启群记忆的常规群范围内');
          const items=groupLexicon.list({
            accountId:config.accountId,
            generation:config.generation,
            chatId,
            status:values.status?String(values.status):null,
            limit:values.limit??100,
          }).filter(item=>allowedIds.has(item.chatId)).map(annotate);
          return {
            groups:allowedGroups.map(chat=>({chatId:chat.chatId,name:chat.displayName??chat.chatId})),
            items,
          };
        }
        case 'confirm':return {item:annotate(groupLexicon.confirm(ensureLexicon(values.id),{...(values.meaning!==undefined?{meaning:values.meaning}:{})}))};
        case 'edit':return {item:annotate(groupLexicon.edit(ensureLexicon(values.id),{meaning:values.meaning}))};
        case 'ignore':return {item:annotate(groupLexicon.ignore(ensureLexicon(values.id)))};
        default:throw new Error('不支持的群用语管理动作');
      }
    },
  };
}

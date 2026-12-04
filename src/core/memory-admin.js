import { randomBytes } from 'node:crypto';
import { inspectPersonCard } from '../memory/person-card.js';

export function createMemoryAdmin({ memoryStore, growth, registry, config, retrieval, memory, indexer, embedding, episodes }) {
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
  const annotateSearchItem=item=>{
    if(item.platform==='coopanion'||item.chatType==='desktop')return{...item,sourceLabel:'桌宠'};
    const chat=item.chatId?registry.get(item.chatId):null;
    const label=chat?.displayName||(item.chatType==='group'?'已开启记忆群':'已授权私聊');
    return{...item,sourceLabel:(item.chatType==='group'?'群聊 · ':'私聊 · ')+label};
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
    return scope;
  };
  const runScopedSearch=(query,{scopeMode='private',scope=null,limit=50}={})=>{
    if(!memoryStore)throw new Error('长期记忆未启用');
    const q=String(query??'').trim();
    if(scope!=null&&scope!==''){
      knownScope(scope);
      return memoryStore.adminSearch(q,{limit,scopes:[String(scope)]}).map(annotateSearchItem);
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
    return rows.map(annotateSearchItem);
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
      switch(action){
        case 'narrative-review':{
          if(!retrieval?.visibleToAdmin)throw new Error('SurfCore 双卡未启用');
          const platform=values.platform==='pet'?'pet':'wechat';
          return retrieval.review({platform,card:values.card==='full'?'full':'decayed',
            query:String(values.query??'').slice(0,200),limit:25,scopeFilter:source=>canManageNarrative(source,platform)});
        }
        case 'narrative-pin':{
          const id=String(values.id??'');
          if(!retrieval?.visibleToAdmin(id,canManageNarrative)||!retrieval.pin(id,values.pinned))
            throw new Error('这条记忆已失效或不在当前管理范围');
          return {ok:true};
        }
        // 管理员看得到的写入范围：私聊恒在；群只有明确打开群记忆后才出现，避免悄悄往群里写。
        case 'scopes':return{items:chatScopes()};
        case 'search':return{items:runScopedSearch(values.query,{scopeMode:values.scopeMode,scope:values.scope,limit:values.limit??50})};
        case 'list':return{items:memoryStore.adminList(knownScope(values.scope),{limit:values.limit})};
        case 'get':return{item:memoryStore.adminGet(ensureId(values.id))};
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
          return refresh({item:fact});
        }
        case 'correct':{
          const item=memoryStore.adminCorrect(ensureId(values.id),String(values.text??'').trim(),String(values.quote??values.text??'').trim());
          retrieval?.clear();memory?.clearRecalls?.();
          return refresh({item});
        }
        case 'forget':{
          const item=memoryStore.adminRevoke(ensureId(values.id),'forgotten');
          retrieval?.clear();memory?.clearRecalls?.();
          return refresh({item});
        }
        case 'diagnostics':return refresh({});
        // —— 人物档案：基于 GrowthJournal + facts.about 的聚合视图（兼容只读旧备注确认导入）——
        case 'people':{
          const rows=memoryStore.db.prepare(`SELECT p.*,COUNT(n.id) AS notes FROM people p
            LEFT JOIN person_notes n ON n.uid=p.uid GROUP BY p.uid ORDER BY p.last_seen_at DESC LIMIT 200`).all();
          const allowedScopes=chatScopes().map(item=>item.scope);
          const countGrowth=growth
            ?memoryStore.db.prepare(`SELECT COUNT(*) AS n FROM growth_entries
               WHERE subject=? AND stage IN ('candidate','stable')
                 AND (scope IN (SELECT value FROM json_each(?)) OR (source_kind='operator' AND visibility='owner-unified' AND account_id=?))`)
            :null;
          return{
            scopes:chatScopes(),
            items:rows.map(row=>{
              const pub=memoryStore.personPublic(row);
              const growthCount=countGrowth?Number(countGrowth.get(row.uid,JSON.stringify(allowedScopes),config.accountId)?.n??0):0;
              return{...pub,notes:Number(row.notes??0),growthCount};
            }),
          };
        }
        case 'person':{
          const uid=String(values.uid??'').trim();
          if(!uid)throw new Error('需要指定人物');
          const allowedScopes=chatScopes().map(item=>item.scope);
          const destByScope=scope=>{
            if(!memoryStore.policy?.identity)return null;
            try{
              const [acc,ct,cid]=JSON.parse(scope);
              return memoryStore.policy.identity.wechat({
                accountId:acc,generation:config.generation,chatType:ct,chatId:cid,
                senderId:ct==='private'?cid:uid,eventId:'wxdb:preview',
              });
            }catch{return null;}
          };
          const view=inspectPersonCard({
            store:memoryStore,growth,policy:memoryStore.policy,uid,allowedScopes,
            accountId:config.accountId,chatLabelOf,destinationByScope:destByScope,
          });
          return{...view,scopes:chatScopes()};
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
            person:inspectPersonCard({store:memoryStore,growth,policy:memoryStore.policy,uid:result.imported.subject,allowedScopes,accountId:config.accountId,chatLabelOf}),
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
  };
}

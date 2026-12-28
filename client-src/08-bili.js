  // ---------------------------------------------------------------- 分区 5：B 站（见闻与远控 + 推送分享 + 脱敏兴趣与身份对齐）
  const publicReadSettings={
    webSearch:{title:'联网搜索与网页阅读',icon:'search',switches:[['enabled','总开关'],['allowPrivate','私聊可用'],['allowGroup','群聊可用'],['allowLinkRead','允许安全读取公开网页链接（SSRF 防护）'],['geminiNativeSearch','Gemini 会话优先使用原生 Google 搜索（非 Gemini 会话仍走 MCP）']],
      numbers:[['maxCallsPerTurn','每轮最多搜索次数',1,2,'次'],['maxResultChars','摘要截断字数',400,4000,'字'],['timeoutMs','超时秒数',3,30,'秒',1000]]},
    biliBridge:{title:'B 站见闻（按需查阅）',icon:'eye',switches:[['enabled','总开关'],['allowPrivateRead','私聊可查阅'],['allowGroupRead','群聊可查阅']],
      numbers:[['refreshIntervalSec','刷新间隔秒数',60,7200,'秒']]},
  };

  const PublicReadCard=({capability,data,busy,onSaveCapability,onRefresh})=>{
    const [draft,setDraft]=React.useState(null);
    const baseVerRef=React.useRef(null);
    const config=data?.capabilities?.[capability];
    if(!config)return null;
    const {title,icon,switches,numbers}=publicReadSettings[capability];
    const form=draft??config;
    const patchDraft=next=>{
      if(baseVerRef.current===null&&Number.isSafeInteger(data?.configVersion))baseVerRef.current=data.configVersion;
      setDraft({...form,...next});
    };
    const stats=data?.webSearch?.stats;
    const bili=data?.bili;
    const saving=busy===capability;
    const refreshing=busy==='biliRefresh';
    const items=capability==='webSearch'
      ? [['搜索调用',stats?.calls??0],['搜索成功',stats?.ok??0],['搜索拦截',stats?.blocked??0],
          ['Gemini 原生搜索',`调用 ${stats?.geminiCalls??0} · 成功 ${stats?.geminiOk??0} · 回退/失败 ${stats?.geminiFailed??0}`],
          ['网页阅读',`调用 ${stats?.linkCalls??0} · 成功 ${stats?.linkOk??0} · 拦截 ${stats?.linkBlocked??0}`]]
      : [['公开见闻',`${bili?.shareable??0} 条`],['最近刷新',fmtTime(bili?.lastRefreshAt??bili?.generatedAt)]];
    return h(Card,{title,icon},h(KV,{items}),
      h('form',{style:{marginTop:10},onSubmit:async e=>{
        e.preventDefault();
        const values=Object.fromEntries(switches.map(([key])=>[key,form[key]]));
        for(const [key] of numbers)values[key]=Number(form[key]);
        if(await onSaveCapability(capability,values,baseVerRef.current)){baseVerRef.current=null;setDraft(null);}
      }},
        h('div',{className:'yuyu-setting-list'},...switches.map(([key,label])=>
          h(SwitchRow,{key,checked:form[key],onChange:value=>patchDraft({[key]:value}),label}))),
        h('div',{className:'yuyu-num-grid'},...numbers.map(([key,label,min,max,unit,scale=1])=>
          h(NumField,{key,label,min,max,unit,step:1/scale,value:form[key]===''?'':Number(form[key])/scale,
            onChange:value=>patchDraft({[key]:value===''?'':Math.round(Number(value)*scale)})}))),
        h('div',{className:'yuyu-form-footer'},
          h('button',{className:'yuyu-btn','data-primary':true,type:'submit',disabled:saving||refreshing},h(Icon,{name:'check',size:14}),saving?'正在保存…':'保存'),
          onRefresh?h('button',{className:'yuyu-btn',type:'button',disabled:saving||refreshing,onClick:onRefresh},h(Icon,{name:'refresh',size:13}),refreshing?'正在刷新…':'立即刷新'):null)));
  };

  const reverseBiliSwitches=[['interestSyncEnabled','自动同步公开兴趣'],
    ['interestIncludeOwnerPrivate','允许从主人非敏感私聊记忆提取公开兴趣'],['alignmentEnabled','启用跨平台身份对齐']];
  const reverseBiliNumbers=[['interestSyncIntervalSec','兴趣同步间隔',60,7200,'秒'],['interestMaxItems','同步兴趣上限',1,30,'条']];
  const alignmentFields=[['wechatId','微信 ID',128,true],['wechatName','微信昵称或备注',40],['biliMid','B 站 UID',15,true],
    ['biliName','B 站昵称',40],['label','统一称呼',24,true],['note','公开备注',60]];
  const biliSyncStates={'synced':'已同步','pending-sync':'待同步','pending-cleanup':'待清理','corrupted':'本地状态损坏','disabled-clean':'已清理'};

  const BiliSyncStatus=({value,count,recover,busy})=>h(React.Fragment??'div',null,
    h(KV,{items:[['开关',value?.enabled?'已启用':'已关闭'],['本地已保存',count],
      ['B 站文件',biliSyncStates[value?.syncState]??'待核验'],['有生效内容',value?.biliWritten?'有':'无'],
      ['上次核验',fmtTime(value?.lastVerifiedAt)],value?.lastError?['同步提示',value.lastError]:null]}),
    value?.corrupted?h('div',{className:'yuyu-alert yuyu-banner',role:'alert',style:{marginTop:8,marginBottom:8}},
      h(Icon,{name:'alert',size:15}),
      h('span',{style:{flex:1}},'本地状态文件已损坏，同步已暂停。'),
      h('button',{className:'yuyu-btn','data-tone':'danger','data-size':'sm',type:'button',disabled:!!busy,onClick:recover},'备份故障文件并重置')):null,
    h('details',{className:'yuyu-disclosure',style:{marginTop:8,marginBottom:8}},
      h('summary',null,
        h('span',{className:'yuyu-row'},h(Icon,{name:'eye',size:14}),'查看 B 站会看到的内容'),
        h(Icon,{name:'chevron',size:14,className:'yuyu-disclosure-chev'})),
      h('div',{className:'yuyu-disclosure-body'},
        value?.biliPreview?h('pre',{style:{whiteSpace:'pre-wrap',fontSize:12,margin:'10px 0 0',color:'var(--yuyu-ink)'}},value.biliPreview):h('p',{className:'yuyu-muted',style:{margin:'10px 0 0'}},'暂无可预览的公开内容'))));

  const ReverseBiliCard=({data,busy,onSaveCapability,onBiliAction})=>{
    const [draft,setDraft]=React.useState({});
    const [topic,setTopic]=React.useState('');
    const [entry,setEntry]=React.useState({});
    const [includeBlocked,setIncludeBlocked]=React.useState(false);
    const [confirmation,setConfirmation]=React.useState(null);
    const baseVerRef=React.useRef(null);
    const patchDraft=(key,value)=>{
      if(baseVerRef.current===null&&Number.isSafeInteger(data?.configVersion))baseVerRef.current=data.configVersion;
      setDraft(prev=>({...prev,[key]:value}));
    };
    const config=data?.capabilities?.biliBridge;
    if(!config)return null;
    const interests=data.bili?.interests;
    const alignments=data.bili?.alignments;
    const form={...config,...draft};
    const known=new Map();
    for(const peer of data.peers??[]){
      if(peer.chatType==='private'&&peer.chatId)known.set(peer.chatId,peer.name??'');
      for(const [id,name] of Object.entries(peer.members??{})){
        if(id&&!known.has(id)&&typeof name==='string')known.set(id,name);
      }
    }
    const button=(label,onClick)=>h('button',{className:'yuyu-btn','data-size':'sm',type:'button',disabled:!!busy,onClick},label);
    const submit=label=>h('button',{className:'yuyu-btn','data-primary':true,type:'submit',disabled:!!busy},h(Icon,{name:'check',size:14}),label);
    const rows=(items,kind)=>items?.length?h('ul',{className:'yuyu-list'},...items.map(item=>{
      const label=typeof item==='string'?item:item.topic;
      return h('li',{key:item.id??label,style:{display:'flex',alignItems:'center',justifyContent:'space-between',gap:8,flexWrap:'wrap'}},
        h('span',null,label,item.source==='memory'?'（记忆）':item.source==='manual'?'（手动）':''),
        h('div',{className:'yuyu-row'},
          kind==='blocked'?button('恢复',()=>onBiliAction('unblockInterest',{topic:label})):
            h(React.Fragment??'span',null,
              kind==='manual'?button('移除',()=>onBiliAction('removeInterest',{id:item.id,block:false})):null,
              button('屏蔽',()=>onBiliAction('removeInterest',{id:item.id,block:true})))));
    })):h('p',{className:'yuyu-muted',style:{margin:0}},'暂无条目');
    const editEntry=value=>{setConfirmation(null);setEntry(value);};
    const saveAlignment=async values=>{
      if(await onBiliAction('upsertAlignment',values))editEntry({});
    };
    const linkSummary=link=>`${link.wechatName||link.wechatId} → ${link.biliName||'B 站'} ${link.biliMid} · ${link.label}${link.isOwner?'（主人）':''}`;
    return h(Card,{title:'B 站反向脱敏兴趣与跨平台身份对齐',icon:'shield'},
      h('form',{onSubmit:async event=>{
        event.preventDefault();
        const values={...draft};
        for(const [key] of reverseBiliNumbers)if(Object.hasOwn(values,key))values[key]=Number(values[key]);
        if(await onSaveCapability('biliBridge',values,baseVerRef.current)){baseVerRef.current=null;setDraft({});}
      }},
        h('div',{className:'yuyu-setting-list'},...reverseBiliSwitches.map(([key,label])=>h(SwitchRow,{key,label,checked:form[key],
          onChange:value=>patchDraft(key,value)}))),
        h('div',{className:'yuyu-num-grid'},...reverseBiliNumbers.map(([key,label,min,max,unit])=>h(NumField,{key,label,min,max,unit,
          value:form[key],required:true,onChange:value=>patchDraft(key,value)}))),
        h('div',{className:'yuyu-form-footer'},submit('保存配置'))),

      h('div',{className:'yuyu-subcard',style:{marginTop:14}},
        h('div',{className:'yuyu-subcard-head'},h('span',{className:'yuyu-subcard-title'},h(Icon,{name:'sparkle',size:14}),'反向公开兴趣')),
        h('p',{className:'yuyu-muted',style:{margin:'0 0 8px'}},'仅提取抽象公开兴趣，自动过滤微信号、群名、聊天原文与敏感数字。'),
        h(BiliSyncStatus,{value:interests,count:`手动 ${interests?.manualCount??0} 条，屏蔽 ${interests?.blockedCount??0} 条`,busy,
          recover:()=>onBiliAction('recoverInterests')}),
        h('div',{className:'yuyu-grid-2',style:{marginTop:10}},
          h('div',{className:'yuyu-subcard',style:{marginTop:0}},
            h('div',{className:'yuyu-subcard-head'},h('span',{className:'yuyu-subcard-title'},'已同步')),
            rows(interests?.synced,'synced')),
          h('div',{className:'yuyu-subcard',style:{marginTop:0}},
            h('div',{className:'yuyu-subcard-head'},h('span',{className:'yuyu-subcard-title'},'手动兴趣')),
            rows(interests?.manual,'manual'))),
        h('div',{className:'yuyu-subcard'},
          h('div',{className:'yuyu-subcard-head'},h('span',{className:'yuyu-subcard-title'},'已屏蔽')),
          rows(interests?.blocked,'blocked')),
        h('form',{style:{marginTop:10},onSubmit:async event=>{
          event.preventDefault();
          if(await onBiliAction('addInterest',{topic:topic.trim()}))setTopic('');
        }},
          h('label',{className:'yuyu-num-field'},'公开主题',h('input',{className:'yuyu-input',value:topic,maxLength:80,required:true,style:{flex:'1 1 200px'},onChange:event=>setTopic(event.target.value)})),
          h('div',{className:'yuyu-form-footer'},
            submit('添加公开兴趣'),
            button('立即同步',()=>onBiliAction('syncInterests',{force:true})),
            button('清空兴趣',()=>onBiliAction('clearInterests',{includeBlocked})),
            h('label',{className:'yuyu-row',style:{fontSize:12.5,color:'var(--yuyu-ink-2)',cursor:'pointer'}},
              h('input',{type:'checkbox',checked:includeBlocked,onChange:event=>setIncludeBlocked(event.target.checked)}),'同时清空屏蔽列表'))),
        h('p',{className:'yuyu-muted',style:{margin:'8px 0 0'}},'清空后，符合条件且未屏蔽的记忆兴趣可在下次同步时重新出现。')),

      h('div',{className:'yuyu-subcard',style:{marginTop:14}},
        h('div',{className:'yuyu-subcard-head'},h('span',{className:'yuyu-subcard-title'},h(Icon,{name:'users',size:14}),'跨平台身份对齐')),
        h(BiliSyncStatus,{value:alignments,count:`${alignments?.count??0} 条对齐记录`,busy,
          recover:()=>onBiliAction('recoverAlignments')}),
        alignments?.links?.length?h('div',{className:'yuyu-table-wrap',style:{marginTop:8}},h('table',{className:'yuyu-table'},
          h('thead',null,h('tr',null,...['统一称呼','主人','微信 ID / 备注','B 站昵称 / UID','操作'].map(label=>h('th',{key:label},label)))),
          h('tbody',null,...alignments.links.map(link=>h('tr',{key:link.id},
            h('td',null,h('strong',null,link.label)),
            h('td',null,link.isOwner?h(Tag,{tone:'gold'},'主人'):'—'),
            h('td',null,link.wechatId,link.wechatName?` · ${link.wechatName}`:'',link.note?` · ${link.note}`:''),
            h('td',null,link.biliName?`${link.biliName} · `:'',link.biliMid),
            h('td',null,h('div',{className:'yuyu-row'},
              button('编辑',()=>editEntry(link)),
              button('移除',async()=>{
                if(await onBiliAction('removeAlignment',{id:link.id})&&entry.id===link.id)editEntry({});
              }))))))))
          :h('p',{className:'yuyu-muted',style:{margin:'8px 0'}},'暂无跨平台对齐记录'),
        h('form',{style:{marginTop:10},onSubmit:async event=>{
          event.preventDefault();
          const values=Object.fromEntries(alignmentFields.map(([key])=>[key,(entry[key]??'').trim()]));
          if(entry.id)values.id=entry.id;
          values.isOwner=entry.isOwner===true;
          const preview=await onBiliAction('previewAlignment',values);
          if(!preview?.ok)return;
          if(preview.ownerTransferFrom||preview.willReplace.some(link=>link.biliMid!==values.biliMid||link.wechatId!==values.wechatId)){
            setConfirmation({values,preview});
          }else await saveAlignment(values);
        }},
          h('label',{className:'yuyu-num-field'},'从已知私聊或群成员选择',h('select',{className:'yuyu-input',value:known.has(entry.wechatId)?entry.wechatId:'',
            onChange:event=>{
              const id=event.target.value;
              editEntry({...entry,wechatId:id,wechatName:known.get(id)??''});
            }},h('option',{value:''},'手填微信 ID'),...Array.from(known,([id,name])=>h('option',{key:id,value:id},name&&name!==id?`${name} · ${id}`:id)))),
          h('div',{className:'yuyu-num-grid'},...alignmentFields.map(([key,label,maxLength,required])=>h('label',{key,className:'yuyu-num-field'},label,
            h('input',{className:'yuyu-input',value:entry[key]??'',maxLength,required,inputMode:key==='biliMid'?'numeric':undefined,
              pattern:key==='biliMid'?'[0-9]{4,15}':undefined,style:{width:128},onChange:event=>editEntry({...entry,[key]:event.target.value})})))),
          h('div',{style:{marginTop:8}},
            h(SwitchRow,{label:'设为主人',checked:entry.isOwner===true,onChange:value=>editEntry({...entry,isOwner:value})})),
          h('div',{className:'yuyu-form-footer'},
            submit('保存并同步'),
            entry.id?button('取消编辑',()=>editEntry({})):null,
            button('同步对齐文件',()=>onBiliAction('syncAlignments')))),
        confirmation?h('div',{className:'yuyu-warn yuyu-banner',style:{marginTop:10,marginBottom:0,flexDirection:'column',alignItems:'stretch'},role:'region','aria-label':'确认身份对齐变更'},
          h('strong',{style:{fontSize:13}},'确认身份对齐变更'),
          h('ul',{className:'yuyu-list',style:{margin:'6px 0'}},...confirmation.preview.willReplace.map(link=>h('li',{key:link.id},'原绑定　',linkSummary(link))),
            confirmation.preview.ownerTransferFrom?h('li',{key:'owner'},'原主人标记将移除　',linkSummary(confirmation.preview.ownerTransferFrom)):null,
            h('li',{key:'proposed'},'保存后　',linkSummary(confirmation.preview.proposed))),
          h('div',{className:'yuyu-row'},
            h('button',{className:'yuyu-btn','data-primary':true,'data-size':'sm',type:'button',disabled:!!busy,onClick:()=>saveAlignment(confirmation.values)},'确认变更并同步'),
            button('取消变更',()=>setConfirmation(null)))):null));
  };

  const biliPushSwitches=[
    ['dynamicsEnabled','B 站新动态同步'],
    ['dynamicsAllowOwnerPrivate','同步动态给主人'],
    ['shareEnabled','B 站高分视频分享'],
    ['shareAllowOwnerPrivate','分享视频给主人'],
    ['includeLink','附带可点击 B 站链接'],
  ];
  const biliPushNumbers={
    biliBridge:[
      ['dynamicsPollIntervalSec','动态轮询秒数',60,3600,'秒'],
      ['shareMinScore','视频最低评分',0,20,'分'],
      ['shareDedupeDays','BV 去重天数',1,30,'天'],
    ],
    proactive:[
      ['groupDailyShareCap','群每日分享上限',0,3,'次'],
    ],
  };
  const biliPushActions=[
    ['previewDynamics','pollDynamics','B 站新动态','已启用的主人私聊及白名单群'],
    ['previewShare','triggerShare','B 站视频分享','已启用的主人私聊及白名单群'],
  ];

  const BiliPushCard=({data,busy,onSave,onTrigger})=>{
    const [draft,setDraft]=React.useState({});
    const baseVerRef=React.useRef(null);
    const caps=data?.capabilities;
    if(!caps?.proactive||!caps.biliBridge)return null;
    const status=data.proactive;
    const groups=(data.peers??[]).filter(peer=>peer.chatType==='group');
    const masterPeer=(data.peers??[]).find(peer=>peer.chatType==='private'&&peer.isMaster);
    const form={proactive:{...caps.proactive,...draft.proactive},biliBridge:{...caps.biliBridge,...draft.biliBridge}};
    const change=(section,key,value)=>{
      if(baseVerRef.current===null&&Number.isSafeInteger(data?.configVersion))baseVerRef.current=data.configVersion;
      setDraft(prev=>({...prev,[section]:{...prev[section],[key]:value}}));
    };
    const allowlists=[['dynamicsAllowedGroups','同步动态的群'],['shareAllowedGroups','分享视频的群']];
    return h(Card,{title:'B 站动态同步与视频分享',icon:'clock'},
      h(KV,{items:[
        ['最近动态检查',fmtTime(status?.dynamics?.lastPollAt)],
        ['最近动态推送',fmtTime(status?.dynamics?.lastPushedAt)],
        ['最近视频分享',fmtTime(status?.share?.lastSharedAt)],
        status?.dynamics?.lastError?['动态提示',status.dynamics.lastError]:null,
      ]}),
      h('form',{style:{marginTop:10},onSubmit:async event=>{
        event.preventDefault();
        const values=Object.fromEntries(Object.entries(draft).map(([section,fields])=>[section,Object.fromEntries(
          Object.entries(fields).map(([key,value])=>[key,(biliPushNumbers[section]??[]).some(([field])=>field===key)?Number(value):value]))]));
        if(await onSave(values,baseVerRef.current)){baseVerRef.current=null;setDraft({});}
      }},
        h('div',{className:'yuyu-setting-list'},...biliPushSwitches.map(([key,label,hint])=>
          h(SwitchRow,{key,label,hint,checked:form.biliBridge[key]===true,onChange:value=>change('biliBridge',key,value)}))),
        h('div',{className:'yuyu-num-grid'},
          ...Object.entries(biliPushNumbers).flatMap(([section,fields])=>fields.map(([key,label,min,max,unit])=>
            h(NumField,{key,label,min,max,unit,required:true,value:form[section][key],onChange:value=>change(section,key,value)})))),
        ...allowlists.map(([key,label])=>h('div',{key,className:'yuyu-subcard'},
          h('div',{className:'yuyu-subcard-head'},h('span',{className:'yuyu-subcard-title'},label)),
          h('div',{className:'yuyu-setting-list'},
            groups.length?groups.map(peer=>{
              const allowed=form.biliBridge[key]??[];
              return h(SwitchRow,{key:peer.chatId,label:peer.name??peer.chatId,checked:allowed.includes(peer.chatId),
                hint:peer.replying===false?'需要开启回应后才能推送':null,
                onChange:checked=>change('biliBridge',key,checked?[...allowed,peer.chatId]:allowed.filter(id=>id!==peer.chatId))});
            }):h('p',{className:'yuyu-muted',style:{margin:0}},'暂无已登记的群聊')))),
        h('div',{className:'yuyu-form-footer'},
          h('button',{className:'yuyu-btn','data-primary':true,type:'submit',disabled:!!busy||!Object.keys(draft).length},h(Icon,{name:'check',size:14}),'保存 B 站推送设置'))),
      h(ProactiveActionList,{actions:biliPushActions,status,masterPeer,busy,onTrigger}));
  };

  const BiliControlCard=({data,busy,onSaveCapability,onBiliAction})=>{
    const [draft,setDraft]=React.useState(null);
    const [message,setMessage]=React.useState('');
    const baseVerRef=React.useRef(null);
    const config=data?.capabilities?.biliBridge;
    if(!config)return null;
    const control=data.bili?.control;
    const available=control?.available===true;
    const quota=control?.quotaToday, limits=control?.limits;
    const peakOffload=control?.peakOffload===true;
    const scheduler=control?.loggedIn===false?'未登录':control?.scheduler?.running?'运行中':'已停止';
    const act=async(op,values)=>{
      setMessage('');
      const result=await onBiliAction(op,values);
      if(result?.skipped){
        const waits=result.reason==='cooldown'?`请等待 ${result.cooldownRemainingSec} 秒`:
          ['peak','peak-hours','peak-offload','peak-window'].includes(result.reason)?'当前是高峰时段':
          ['budget','daily-budget','quota'].includes(result.reason)?'已达到额度':
          result.reason==='budget-unavailable'?'token 预算暂不可用':
          result.reason==='night-window'?'当前不在夜间巡逻时段（20:00–24:00），如需立即执行请点「强制巡逻」':
          result.reason==='disabled'?'对应功能开关未开启':
          result.reason==='paused'||result.reason==='already-paused'?'巡逻当前已处于暂停状态':
          result.reason==='already-running'?'巡逻已在运行中':
          result.reason==='not-logged-in'?'尚未扫码登录 B 站公开号':
          result.reason==='busy'?'已有任务在运行':'当前条件不允许执行';
        setMessage(`本次跳过 · ${waits}`);
      }else if(result?.ok){
        if(op==='controlWake')setMessage('已投递巡逻指令（后台排队）');
        else if(op==='controlListen')setMessage(result.triggered?'已检查评论并唤醒处理':'已检查评论，暂无新消息');
        else setMessage('操作已完成');
      }
    };
    const button=(label,op,values)=>h('button',{key:label,className:'yuyu-btn','data-size':'sm',type:'button',
      disabled:!!busy||!available,onClick:()=>act(op,values)},label);
    const isNativeControl=Boolean(control?.native||data?.nativeBili||data?.migration?.memoryBackend==='native');
    return h(Card,{title:isNativeControl?'B 站账号远控（原生扩展）':'B 站账号远控（SurfCore）',icon:'bili',right:h(Tag,{tone:available?'ok':'idle'},available?(isNativeControl?'原生扩展已连接':'SurfCore 已连接'):'未就绪')},
      h(KV,{items:[[isNativeControl?'B 站扩展':'SurfCore 连接',available?'已连接':'未就绪'],
        available?['巡逻状态',scheduler]:null,
        available?['峰时顺延',`${peakOffload?'已开启':'已关闭'} · ${control.peakNow?'高峰时段':'空闲时段'}`]:null,
        available?['今日评论额度',`普通评论 ${quota?.comment??quota?.total??'—'} / ${limits?.daily??'—'} · 回复 ${quota?.reply??'—'} / ${limits?.replyDaily??'—'} · 提及 ${quota?.ta??'—'} / ${limits?.taDaily??'—'}`]:null,
        Number.isFinite(control?.memoryCard?.percent)?['SurfCore 记忆卡用量',`${control.memoryCard.percent}%`]:null]}),
      h('form',{style:{marginTop:10},onSubmit:async event=>{
        event.preventDefault();
        if(draft!==null&&await onSaveCapability('biliBridge',{ownerControlEnabled:draft},baseVerRef.current)){baseVerRef.current=null;setDraft(null);}
      }},
        h(SwitchRow,{label:'允许主人在微信私聊遥控 B 站',checked:draft??config.ownerControlEnabled??true,onChange:value=>{
          if(baseVerRef.current===null&&Number.isSafeInteger(data?.configVersion))baseVerRef.current=data.configVersion;
          setDraft(value);
        }}),
        h('div',{className:'yuyu-form-footer'},h('button',{className:'yuyu-btn','data-primary':true,type:'submit',
          disabled:!!busy||draft===null},h(Icon,{name:'check',size:14}),'保存远控设置'))),
      h('div',{className:'yuyu-form-footer'},button('暂停 B 站','controlPause'),button('恢复 B 站','controlResume'),
        button('立刻巡逻 B 站','controlWake'),button('强制巡逻 B 站（越过峰时）','controlWake',{force:true}),
        button('立刻检查评论','controlListen'),button('强制检查评论（越过峰时）','controlListen',{force:true}),
        button('切换峰时顺延','controlPeakOffload',{enabled:!peakOffload})),
      message?h('p',{className:'yuyu-muted',role:'status',style:{marginTop:8,marginBottom:0}},message):null);
  };

  const BiliAuthAndActionsCard=({data,onRefresh})=>{
    const [qr,setQr]=React.useState(null);
    const [qrStatus,setQrStatus]=React.useState('');
    const [notice,setNotice]=React.useState('');
    const [busyOp,setBusyOp]=React.useState('');
    const pollTimer=React.useRef(null);
    const mountedRef=React.useRef(true);
    const pollSeqRef=React.useRef(0);
    const activeQrIdRef=React.useRef(null);

    const nativeRt=data?.nativeBili??data?.bili?.nativeRuntime;
    const stopPoll=React.useCallback(()=>{
      pollSeqRef.current++;
      if(pollTimer.current){clearTimeout(pollTimer.current);pollTimer.current=null;}
    },[]);
    React.useEffect(()=>{
      mountedRef.current=true;
      return()=>{
        mountedRef.current=false;
        stopPoll();
        const id=activeQrIdRef.current;
        activeQrIdRef.current=null;
        if(id)fetch('/api/yuyu/ext/bilibili/qr/cancel',{method:'POST',headers:{'x-yuyu-management':'1','content-type':'application/json'},body:JSON.stringify({id})}).catch(()=>{});
      };
    },[stopPoll]);

    if(!nativeRt)return null;
    const accounts=nativeRt.accounts??{};
    const yuyu=accounts.yuyu??{};
    const owner=accounts.owner??{};
    const unknownActions=Array.isArray(nativeRt.actions?.unknown)?nativeRt.actions.unknown:[];
    const counts=nativeRt.actions?.counts??{};

    const extCall=async(method,subPath,body)=>{
      const opts={method,headers:{'x-yuyu-management':'1'}};
      if(body!==undefined){opts.headers['content-type']='application/json';opts.body=JSON.stringify(body);}
      const res=await fetch(`/api/yuyu/ext/bilibili${subPath}`,opts);
      const json=await res.json().catch(()=>({ok:false,error:`HTTP ${res.status}`}));
      if(!res.ok||json.ok===false)throw Object.assign(new Error(json.error||`HTTP ${res.status}`),{transient:json.transient===true});
      return json;
    };

    const schedulePoll=(qrId,target,mySeq)=>{
      pollTimer.current=setTimeout(async()=>{
        if(!mountedRef.current||pollSeqRef.current!==mySeq)return;
        try{
          const p=await extCall('GET',`/qr/poll?id=${encodeURIComponent(qrId)}`);
          if(!mountedRef.current||pollSeqRef.current!==mySeq)return;
          if(p.status==='scanned')setQrStatus('已扫码，请在手机上点击确认…');
          else if(p.status==='confirmed'){
            stopPoll();activeQrIdRef.current=null;setQr(null);
            setNotice(`${target==='owner'?'主人':'羽羽'}账号登录成功：${p.account?.name||p.account?.mid}`);
            if(onRefresh)await onRefresh();
            return;
          }else if(['expired','wrong-account','failed'].includes(p.status)){
            stopPoll();activeQrIdRef.current=null;setQr(null);
            setNotice(p.error||'二维码已过期或扫码取消');
            return;
          }
          schedulePoll(qrId,target,mySeq);
        }catch(err){
          if(!mountedRef.current||pollSeqRef.current!==mySeq)return;
          if(err?.transient){
            setQrStatus('网络波动，正在自动重试轮询…');
            schedulePoll(qrId,target,mySeq);
            return;
          }
          stopPoll();activeQrIdRef.current=null;setQr(null);setNotice(err.message);
        }
      },2000);
    };

    const startQr=async target=>{
      stopPoll();const mySeq=pollSeqRef.current;setBusyOp('qr:'+target);setNotice('');setQrStatus('');
      try{
        const res=await extCall('POST','/qr/start',{target});
        if(!mountedRef.current||pollSeqRef.current!==mySeq){
          if(res?.id)extCall('POST','/qr/cancel',{id:res.id}).catch(()=>{});
          return;
        }
        activeQrIdRef.current=res.id;
        setQr(res);setQrStatus('请用手机 B 站客户端扫码登录（二维码完全在本机生成）');
        schedulePoll(res.id,target,mySeq);
      }catch(err){if(mountedRef.current)setNotice(err.message);}
      finally{if(mountedRef.current)setBusyOp('');}
    };

    const cancelQr=async()=>{
      stopPoll();
      const id=activeQrIdRef.current??qr?.id;
      activeQrIdRef.current=null;
      setQr(null);setQrStatus('');
      if(id)await extCall('POST','/qr/cancel',{id}).catch(()=>{});
    };

    const verifyAccount=async target=>{
      setBusyOp('verify:'+target);setNotice('');
      try{
        const res=await extCall('POST','/auth/verify',{target});
        setNotice(`${target==='owner'?'主人':'羽羽'}登录态核验通过：${res.account?.name||res.account?.mid}（UID ${res.account?.mid}）`);
        if(onRefresh)await onRefresh();
      }catch(err){setNotice(err.message);}
      finally{setBusyOp('');}
    };

    const clearAccount=async target=>{
      setBusyOp('clear:'+target);setNotice('');
      try{
        await extCall('POST','/auth/clear',{target});
        setNotice(`已清除${target==='owner'?'主人':'羽羽'}账号凭据`);
        if(onRefresh)await onRefresh();
      }catch(err){setNotice(err.message);}
      finally{setBusyOp('');}
    };

    const verifyAction=async id=>{
      setBusyOp('act:'+id);setNotice('');
      try{
        const res=await extCall('POST','/actions/verify',{id});
        setNotice(res.found?'平台核查已确认该动作落地，已更新为 confirmed':(res.message||'暂未在平台看到该记录'));
        if(onRefresh)await onRefresh();
      }catch(err){setNotice(err.message);}
      finally{setBusyOp('');}
    };

    const resolveAction=async(id,status)=>{
      setBusyOp('act:'+id);setNotice('');
      try{
        await extCall('POST','/actions/resolve',{id,status,note:'面板人工核销'});
        setNotice(`已将该未决动作标记为 ${status}`);
        if(onRefresh)await onRefresh();
      }catch(err){setNotice(err.message);}
      finally{setBusyOp('');}
    };

    const bn=botNameOf(data);
    return h(Card,{title:'双身份扫码登录与站内动作账本',icon:'shield',
      right:h(Tag,{tone:unknownActions.length?'warn':(yuyu.configured?'ok':'idle')},
        unknownActions.length?`${unknownActions.length} 条未决动作`:(yuyu.configured?`${bn}已登录`:'未登录'))},
      h('p',{className:'yuyu-muted',style:{margin:'0 0 10px'}},`${bn}公开号与主人只读号严格隔离：主人凭据绝不作为${bn}公开发言备用身份，站内写动作写入 actions.sqlite 防重发。`),
      h('div',{className:'yuyu-grid-2'},
        h('div',{className:'yuyu-subcard',style:{marginTop:0}},
          h('div',{className:'yuyu-subcard-head'},h('span',{className:'yuyu-subcard-title'},`${bn}公开号（发言/互动专用）`),
            h(Tag,{tone:yuyu.configured?'ok':'idle'},yuyu.configured?'已登录':(yuyu.hasCookie?'待核验':'未登录'))),
          h(KV,{items:[['账号',yuyu.name||yuyu.configName||'未绑定'],['UID',yuyu.mid||yuyu.configMid||'—'],
            yuyu.savedAt?['保存于',fmtTime(yuyu.savedAt)]:null]}),
          h('div',{className:'yuyu-form-footer'},
            h('button',{className:'yuyu-btn','data-primary':true,'data-size':'sm',type:'button',disabled:!!busyOp,onClick:()=>startQr('yuyu')},`扫码登录${bn}号`),
            h('button',{className:'yuyu-btn','data-size':'sm',type:'button',disabled:!!busyOp||!(yuyu.configured||yuyu.hasCookie),onClick:()=>verifyAccount('yuyu')},'核验登录态'),
            h('button',{className:'yuyu-btn','data-size':'sm',type:'button',disabled:!!busyOp||!(yuyu.configured||yuyu.hasCookie),onClick:()=>clearAccount('yuyu')},'清除凭据'))),
        h('div',{className:'yuyu-subcard',style:{marginTop:0}},
          h('div',{className:'yuyu-subcard-head'},h('span',{className:'yuyu-subcard-title'},'主人账号（仅只读偏好）'),
            h(Tag,{tone:owner.configured?'ok':'idle'},owner.configured?'已登录':(owner.hasCookie?'待核验':'未登录'))),
          h(KV,{items:[['账号',owner.name||owner.configName||'未绑定'],['UID',owner.mid||owner.configMid||'—'],
            owner.savedAt?['保存于',fmtTime(owner.savedAt)]:null]}),
          h('div',{className:'yuyu-form-footer'},
            h('button',{className:'yuyu-btn','data-size':'sm',type:'button',disabled:!!busyOp,onClick:()=>startQr('owner')},'扫码登录主人号'),
            h('button',{className:'yuyu-btn','data-size':'sm',type:'button',disabled:!!busyOp||!(owner.configured||owner.hasCookie),onClick:()=>verifyAccount('owner')},'核验登录态'),
            h('button',{className:'yuyu-btn','data-size':'sm',type:'button',disabled:!!busyOp||!(owner.configured||owner.hasCookie),onClick:()=>clearAccount('owner')},'清除凭据')))),
      qr?h('div',{className:'yuyu-subcard',style:{marginTop:12,textAlign:'center'}},
        h('div',{className:'yuyu-subcard-head'},h('span',{className:'yuyu-subcard-title'},`扫码登录（${qr.target==='owner'?'主人号':`${bn}号`}）`),
          h('button',{className:'yuyu-btn','data-size':'sm',type:'button',onClick:cancelQr},'取消')),
        qr.image?h('img',{src:qr.image,alt:'B 站登录二维码',style:{width:180,height:180,borderRadius:8,border:'1px solid var(--yuyu-border)',margin:'8px auto',display:'block'}}):null,
        h('p',{className:'yuyu-muted',role:'status',style:{margin:'6px 0 0'}},qrStatus)):null,
      h('div',{className:'yuyu-subcard',style:{marginTop:12}},
        h('div',{className:'yuyu-subcard-head'},h('span',{className:'yuyu-subcard-title'},'站内防重发账本（actions.sqlite）'),
          h('span',{className:'yuyu-muted',style:{fontSize:12}},`已确认 ${counts.confirmed??0} · 未决 ${counts.unknown??0} · 失败 ${counts.failed??0}`)),
        unknownActions.length?h('ul',{className:'yuyu-list'},...unknownActions.map(act=>h('li',{key:act.id,style:{display:'flex',justifyContent:'space-between',alignItems:'center',gap:8,flexWrap:'wrap'}},
          h('span',null,`${act.actionType} · 目标 ${act.targetId}${act.error?`（${act.error}）`:''}`),
          h('div',{className:'yuyu-row'},
            h('button',{className:'yuyu-btn','data-primary':true,'data-size':'sm',type:'button',disabled:!!busyOp,onClick:()=>verifyAction(act.id)},'向平台核查'),
            h('button',{className:'yuyu-btn','data-size':'sm',type:'button',disabled:!!busyOp,onClick:()=>resolveAction(act.id,'confirmed')},'确认已发'),
            h('button',{className:'yuyu-btn','data-size':'sm',type:'button',disabled:!!busyOp,onClick:()=>resolveAction(act.id,'cancelled')},'取消动作')))))
          :h('p',{className:'yuyu-muted',style:{margin:0}},'当前没有未核实（unknown）的站内写动作')),
      notice?h('p',{className:'yuyu-muted',role:'status',style:{marginTop:8,marginBottom:0}},notice):null);
  };

  const BiliTab=({data,busy,onSaveCapability,onRefreshBili,onBiliAction,onSaveProactive,onTriggerProactive,onRefresh})=>{
    const [subRaw,setSub]=React.useState('overview');
    const sub=['overview','push','align'].includes(subRaw)?subRaw:'overview';
    const retryPending=Boolean(data?.bili?.interests?.retryPending||data?.bili?.alignments?.retryPending);
    return h('div',{className:'yuyu-pane'},
      h(SubTabs,{
        ariaLabel:'B 站子分区',
        active:sub,
        onChange:setSub,
        items:[
          ['overview','见闻与远控','bili'],
          ['push','动态与视频分享','clock'],
          ['align',retryPending?'脱敏兴趣与身份对齐 · 待重试':'脱敏兴趣与身份对齐','shield'],
        ],
      }),
      sub==='overview'?h('div',null,
        h(BiliAuthAndActionsCard,{data,onRefresh}),
        h(PublicReadCard,{capability:'biliBridge',data,busy,onSaveCapability,onRefresh:onRefreshBili}),
        h(BiliControlCard,{data,busy,onSaveCapability,onBiliAction})):null,
      sub==='push'?h(BiliPushCard,{data,busy,onSave:onSaveProactive,onTrigger:onTriggerProactive}):null,
      sub==='align'?h(ReverseBiliCard,{data,busy,onSaveCapability,onBiliAction}):null);
  };

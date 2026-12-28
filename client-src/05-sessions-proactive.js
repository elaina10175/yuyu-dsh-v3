  // ---------------------------------------------------------------- 分区 2：会话与提醒（合并会话 + 找主人与定时提醒）
  const ownerProactiveSwitches=[
    ['paused','暂停全部主动触达'],
    ['ownerOutreachEnabled','私聊主动找主人'],
    ['threadFollowupEnabled','主人私聊挂念回访','事情的约定时段过去后，可主动问一次结果，计入主人每日上限。'],
    ['topicSelectorEnabled','主人私聊综合主动选题','自动轮询时将挂念、B 站视频与近期话题统一按理由比较，都牵强则保持安静；关闭即切回原顺序。'],
    ['morningGreetingEnabled','早安问候（不占主动上限）'],
    ['eveningGreetingEnabled','晚安问候（不占主动上限）'],
    ['systemAlertsEnabled','接收 B 站/记忆系统告警'],
  ];
  const ownerProactiveNumbers=[
    ['dailyOwnerCap','主人每日上限',0,6,'次'],
    ['minIdleMinutes','空闲间隔分钟',30,1440,'分钟'],
    ['maxUnansweredStreak','未回退避次数',1,5,'次'],
    ['greetingWindowMinutes','问候窗口分钟',15,120,'分钟'],
  ];
  const ownerProactiveActions=[
    ['previewOutreach','triggerOutreach','主动找主人','主人私聊'],
    ['previewGreetings',['triggerMorningGreeting','triggerEveningGreeting'],'早安与晚安问候','主人私聊'],
    ['previewTopicSelection',null,'主人私聊综合选题（只读）','主人私聊'],
  ];
  const proactiveReasons={
    'paused-or-disabled':'主动触达已暂停',busy:'已有主动触达操作正在运行','paused-or-quiet':'当前暂停或处于安静时段',
    'no-owner':'没有可回复的主人私聊','owner-idle':'尚未达到空闲间隔','owner-unanswered':'正在等待主人回复',
    'owner-daily-cap':'已达到主人每日上限',cooldown:'仍在等待下一次尝试','no-material':'暂无适合开启的话题',
    'no-shareable-video':'暂无可分享的新视频','proactive-skip':'本次跳过',
    'delivery-in-flight':'有一条投递正在等待送达确认','delivery-failed':'发送失败',
    'failure-daily-cap':'已达到今日发送失败上限','failure-cooldown':'发送失败后冷却中',
    'group-daily-cap':'已达到该群今日的分享上限','no-share-target':'暂无已启用的分享对象',
    'no-account':'缺少 B 站账号凭据','baseline-needed':'首次检查将登记已有动态','no-new-dynamics':'暂无可发送的新动态',
    'no-dynamic-target':'暂无已启用的动态接收对象','no-active-dynamic-target':'动态接收对象暂不接收消息',
    'waiting-reverification':'有待发动态正在等待公开复核',
    'dynamics-unavailable':'B 站动态暂不可用',disabled:'该功能已关闭','budget-or-policy':'当前发送范围或配额不允许',
    'already-handled':'该日的问候已处理','outside-greeting-window':'当前不在问候窗口','owner-active-in-window':'主人已在问候窗口发过消息',
    'no-eligible-candidate':'暂无满足条件的候选，本轮保持安静','weak-candidates-stay-quiet':'候选理由偏弱，本轮保持安静',
    'selected-video-invalidated':'所选视频已失效，本次放弃','selected-thread-invalidated':'所选挂念已失效，本次放弃',
    'selected-topic-invalidated':'所选话题来源已失效，本次放弃',
  };

  const ProactiveActionList=({actions,status,masterPeer,busy,onTrigger})=>{
    const [message,setMessage]=React.useState('');
    const [preview,setPreview]=React.useState(null);
    const [confirmSend,setConfirmSend]=React.useState(null);
    const ownerOps=new Set(['triggerMorningGreeting','triggerEveningGreeting','triggerOutreach']);
    React.useEffect(()=>{
      if(confirmSend?.expectedOwnerChatId&&confirmSend.expectedOwnerChatId!==(masterPeer?.chatId??null)){
        setConfirmSend(null);
        setMessage('主人绑定已变化，已取消旧确认框，请重新确认。');
      }
    },[masterPeer?.chatId,confirmSend?.expectedOwnerChatId]);
    const operate=async(op,expectedOwnerChatId=null)=>{
      setMessage('');
      setConfirmSend(null);
      const extra=expectedOwnerChatId?{expectedOwnerChatId}:undefined;
      const result=await onTrigger(op,extra);
      if(!result)return;
      const count=result.pushed??result.accepted;
      const reason=result.reason??result.outcomes?.find(item=>item.reason)?.reason;
      const confirmed=result.confirmed??(result.deliveryStatus==='confirmed'?1:0);
      setMessage([confirmed?`已送达 ${confirmed} 条消息`:'',count&&result.deliveryStatus!=='confirmed'?`已排队 ${Number(count)} 条消息`:'',
        result.pending?'正在生成消息':'',reason?`已跳过 · ${proactiveReasons[reason]??reason}`:''].filter(Boolean).join(' · ')||'本次没有新消息');
    };
    const showPreview=async op=>{
      const result=await onTrigger(op);
      if(result)setPreview({op,result});
    };
    const formatTargets=peers=>(peers??[]).map(peer=>`${peer.name}（${peer.chatType==='group'?'群聊':'私聊'}）`).join('、')||'暂无';
    const requestSend=(op,label,scope)=>{
      const actionText=op==='triggerMorningGreeting'?'早安问候':op==='triggerEveningGreeting'?'晚安问候':label;
      const isOwnerOp=ownerOps.has(op);
      const targetText=isOwnerOp&&masterPeer
        ?`${masterPeer.name??masterPeer.displayName??'主人'}（私聊）`:scope;
      setConfirmSend({op,label:actionText,target:targetText,expectedOwnerChatId:isOwnerOp?(masterPeer?.chatId??null):null});
    };
    return h('div',null,
      ...actions.map(([readOp,sendOp,label,scope])=>h('div',{key:readOp,className:'yuyu-subcard'},
        h('div',{className:'yuyu-subcard-head'},
          h('span',{className:'yuyu-subcard-title'},label),
          h('div',{className:'yuyu-row'},
            h('button',{className:'yuyu-btn','data-size':'sm',type:'button',disabled:!!busy,onClick:()=>showPreview(readOp)},'预览候选（只读）'),
            ...(sendOp?[sendOp].flat():[]).map(op=>h('button',{key:op,className:'yuyu-btn','data-size':'sm',type:'button',
              disabled:!!busy||!status?.active||status.enabled===false||status.paused,onClick:()=>requestSend(op,label,scope)},
              op==='triggerMorningGreeting'?'立即发送早安':op==='triggerEveningGreeting'?'立即发送晚安':`立即发送 · ${scope}`)))),
        preview?.op===readOp?h('div',{className:'yuyu-quote-box',role:'status'},
          h('p',{style:{margin:'0 0 4px'}},preview.result.source,' · 目标 ',formatTargets(preview.result.targets)),
          readOp==='previewTopicSelection'?h('div',null,
            h('p',{style:{margin:'0 0 4px'}},preview.result.decision==='select'?`结论：选用「${preview.result.selected?.label}」（${preview.result.selected?.score} 分）`:
              preview.result.decision==='resume'?`结论：恢复在途任务「${preview.result.selected?.label}」`:
              preview.result.decision==='quiet'?`结论：保持安静 · ${preview.result.quietReason??proactiveReasons[preview.result.reason]??''}`:
              `结论：当前受限 · ${preview.result.quietReason??proactiveReasons[preview.result.reason]??preview.result.reason??''}`),
            preview.result.selected?h('div',null,
              h('p',{style:{whiteSpace:'pre-wrap',margin:'4px 0'}},`选中内容：${preview.result.selected.summary}`),
              preview.result.selected.reasons?.length?h('p',{className:'yuyu-muted',style:{margin:0}},`理由：${preview.result.selected.reasons.join('；')}`):null):null,
            ...(preview.result.candidates??[]).filter(item=>item.id!==preview.result.selected?.id).map((item,i)=>h('p',{key:`cand-${i}`,className:'yuyu-muted',style:{margin:'4px 0 0'}},
              `备选 · ${item.label}（${item.score} 分）：${item.summary}${item.reasons?.length?` — ${item.reasons.join('；')}`:''}`)),
            ...(preview.result.excluded??[]).map((item,i)=>h('p',{key:`excl-${i}`,className:'yuyu-muted',style:{margin:'4px 0 0'}},
              `排除 · ${item.label}：${item.detail??proactiveReasons[item.excludeReason]??item.excludeReason}`))):
          h(React.Fragment,null,
            preview.result.reason?h('p',{style:{margin:'0 0 4px'}},proactiveReasons[preview.result.reason]??preview.result.reason):null,
            ...(preview.result.candidates??[]).map((item,i)=>readOp==='previewGreetings'?h('p',{key:i,style:{margin:'2px 0'}},
              `${item.label} ${item.time} · ${item.deliveryStatus==='confirmed'?'今日已送达':item.deliveryStatus==='in-flight'?'今日发送中':item.deliveryStatus==='failed'?'上次发送失败':item.sentToday?'今日已排队或已发送':proactiveReasons[item.reason]??'可以发送'}`):h('div',{key:i,style:{marginTop:4}},
              h('p',{style:{margin:'0 0 2px'}},item.source,' · ',formatTargets(item.targets)),
              item.text?h('p',{style:{whiteSpace:'pre-wrap',margin:0}},item.text):h('p',{style:{margin:0}},proactiveReasons[item.reason]??item.reason))))):null)),
      confirmSend?h('div',{className:'yuyu-warn yuyu-banner',style:{marginTop:10,marginBottom:0,flexDirection:'column',alignItems:'stretch'},role:'region','aria-label':'确认主动外发'},
        h('p',{style:{margin:0}},`确认向「${confirmSend.target}」立即发送「${confirmSend.label}」？`),
        h('div',{className:'yuyu-row',style:{marginTop:8}},
          h('button',{className:'yuyu-btn','data-primary':true,'data-size':'sm',type:'button',disabled:!!busy,onClick:()=>operate(confirmSend.op,confirmSend.expectedOwnerChatId)},'确认发送'),
          h('button',{className:'yuyu-btn','data-size':'sm',type:'button',disabled:!!busy,onClick:()=>setConfirmSend(null)},'取消'))):null,
      message?h('p',{className:'yuyu-muted',style:{margin:'8px 0 0'},role:'status'},message):null);
  };

  const OwnerRemindersCard=({data,busy,onCreate,onCancel})=>{
    const [textRaw,setText]=React.useState('');
    const [modeRaw,setMode]=React.useState('minutes');
    const [minutesRaw,setMinutes]=React.useState('30');
    const [dueAtRaw,setDueAt]=React.useState('');
    const [feedbackRaw,setFeedback]=React.useState('');
    const submitKeyRef=React.useRef({sig:'',key:''});
    const editingOwnerRef=React.useRef('');
    const masterPeer=(data?.peers??[]).find(peer=>peer.chatType==='private'&&peer.isMaster);
    const currentOwnerId=typeof masterPeer?.chatId==='string'?masterPeer.chatId:'';
    const touchOwner=()=>{if(!editingOwnerRef.current&&currentOwnerId)editingOwnerRef.current=currentOwnerId;};
    const text=typeof textRaw==='string'?textRaw:'';
    const mode=modeRaw==='datetime'?'datetime':'minutes';
    const minutes=typeof minutesRaw==='string'||typeof minutesRaw==='number'?String(minutesRaw):'30';
    const dueAt=typeof dueAtRaw==='string'?dueAtRaw:'';
    const feedback=typeof feedbackRaw==='string'?feedbackRaw:'';
    const reminders=data?.proactive?.reminders??null;
    const pending=Array.isArray(reminders?.pending)?reminders.pending:[];
    const recent=Array.isArray(reminders?.recent)?reminders.recent:[];
    const reminderBadge=item=>{
      if(item.status==='fired'){
        if(item.deliveryStatus==='confirmed')return{label:'已送达',tone:'ok'};
        if(item.deliveryStatus==='partial')return{label:'部分送达',tone:'warn'};
        if(item.deliveryStatus==='failed')return{label:'发送失败',tone:'err'};
        if(item.deliveryStatus==='unknown')return{label:'待核对',tone:'warn'};
        return{label:'已排队',tone:'info'};
      }
      if(item.status==='pending')return{label:'待触发',tone:'info'};
      if(item.status==='cancelled')return{label:'已取消',tone:'idle'};
      if(item.status==='expired')return{label:'已过期',tone:'warn'};
      return{label:item.status??'未知',tone:'idle'};
    };
    const bridgePaused=data?.state==='stopped'||data?.capabilities?.proactive?.paused===true||data?.proactive?.paused===true;
    const submit=async event=>{
      event.preventDefault();
      setFeedback('');
      const clean=text.trim();
      const mins=Number(minutes);
      if(!clean)return;
      if(mode==='minutes'&&(!Number.isFinite(mins)||mins<1||mins>43200))return;
      if(mode==='datetime'&&!dueAt.trim())return;
      let resolvedDueAt=null;
      if(mode==='datetime'){
        const parsedMs=new Date(dueAt.trim()).getTime();
        if(!Number.isSafeInteger(parsedMs)){setFeedback('提醒时间格式无效，请重新选择。');return;}
        resolvedDueAt=parsedMs;
      }
      const ownerForSubmit=editingOwnerRef.current||currentOwnerId;
      const sig=`${ownerForSubmit}|${mode}|${clean}|${mode==='minutes'?mins:resolvedDueAt}`;
      if(submitKeyRef.current.sig!==sig||!submitKeyRef.current.key){
        submitKeyRef.current={sig,key:`panel:${Date.now()}:${Math.random().toString(36).slice(2,10)}`};
      }
      const payload={
        ...(mode==='minutes'?{text:clean,inMinutes:mins}:{text:clean,dueAt:resolvedDueAt}),
        idempotencyKey:submitKeyRef.current.key,
        ...(ownerForSubmit?{expectedOwnerChatId:ownerForSubmit}:{}),
      };
      const ok=await onCreate(payload);
      if(ok){submitKeyRef.current={sig:'',key:''};editingOwnerRef.current='';setText('');setDueAt('');setFeedback('已添加定时提醒，到点会主动私聊提醒主人。');}
    };
    const remove=async id=>{
      setFeedback('');
      const ok=await onCancel(id);
      if(ok)setFeedback('已取消这条提醒。');
    };
    return h(Card,{title:'主人定时提醒',icon:'alarm',right:h(Tag,{tone:pending.length?'info':'idle'},`待触发 ${pending.length} / 20`)},
      h('p',{className:'yuyu-muted',style:{margin:'0 0 10px'}},'在主人私聊说「晚上 8 点提醒我… / 半小时后叫我…」时会自动登记在这里，也可以直接手动添加。显式约定的提醒不占每日找主人上限，安静时段也会准点送达。'),
      bridgePaused?h('div',{className:'yuyu-warn yuyu-banner',role:'status',style:{margin:'0 0 10px'}},
        h(Icon,{name:'alert',size:15}),h('span',null,'当前微信桥接或主动消息处于暂停状态，定时提醒在恢复前不会自动发出。')):null,
      h('form',{onSubmit:submit,className:'yuyu-subcard',style:{marginTop:0,marginBottom:12}},
        h('div',{className:'yuyu-row',style:{marginBottom:8}},
          h('input',{className:'yuyu-input',value:text,maxLength:160,placeholder:'提醒内容（例如：晚上吃药、看锅、准备开会）','aria-label':'提醒内容',style:{flex:'1 1 260px'},onChange:e=>{
            const val=e.target.value;
            if(!val&&!dueAt)editingOwnerRef.current='';else touchOwner();
            setText(val);
          }}),
          h('div',{className:'yuyu-seg',role:'group','aria-label':'提醒时间方式'},
            h('button',{type:'button',className:'yuyu-seg-btn','aria-pressed':mode==='minutes',onClick:()=>{touchOwner();setMode('minutes');}},'多少分钟后'),
            h('button',{type:'button',className:'yuyu-seg-btn','aria-pressed':mode==='datetime',onClick:()=>{touchOwner();setMode('datetime');}},'指定时间'))),
        h('div',{className:'yuyu-row',style:{justifyContent:'space-between'}},
          mode==='minutes'
            ?h('div',{className:'yuyu-row'},
                h('input',{className:'yuyu-input',type:'number',min:1,max:43200,value:minutes,'aria-label':'相对分钟数',style:{width:82},onChange:e=>{touchOwner();setMinutes(e.target.value);}}),
                h('span',{className:'yuyu-muted'},'分钟后'),
                ...[15,30,60,120].map(m=>h('button',{key:m,type:'button',className:'yuyu-pill','aria-pressed':String(m)===String(minutes),onClick:()=>{touchOwner();setMinutes(String(m));}},m>=60?`${m/60} 小时`:`${m} 分`)))
            :h('input',{className:'yuyu-input',type:'datetime-local',value:dueAt,'aria-label':'提醒具体时间',onChange:e=>{
              const val=e.target.value;
              if(!val&&!text)editingOwnerRef.current='';else touchOwner();
              setDueAt(val);
            }}),
          h('button',{type:'submit',className:'yuyu-btn','data-primary':true,'data-size':'sm',
            disabled:!!busy||!text.trim()||(mode==='minutes'?!(Number.isFinite(Number(minutes))&&Number(minutes)>=1&&Number(minutes)<=43200):!dueAt.trim())},h(Icon,{name:'check',size:13}),'添加提醒'))),
      feedback?h('p',{className:'yuyu-muted',role:'status',style:{margin:'0 0 8px'}},feedback):null,
      pending.length
        ?h('ul',{className:'yuyu-list'},...pending.map(item=>h('li',{key:item.id,style:{display:'flex',alignItems:'center',justifyContent:'space-between',gap:10,flexWrap:'wrap'}},
            h('div',{style:{minWidth:0,flex:'1 1 240px'}},
              h('div',{className:'yuyu-row',style:{marginBottom:3}},
                h(Tag,{tone:'info'},fmtTime(item.dueAt)),
                h('span',{style:{fontWeight:500}},item.text))),
            h('button',{type:'button',className:'yuyu-btn','data-size':'sm','data-tone':'danger',disabled:!!busy,onClick:()=>void remove(item.id)},'取消'))))
        :h('p',{className:'yuyu-muted',style:{margin:0}},'当前没有待触发的定时提醒。'),
      recent.length
        ?h('details',{className:'yuyu-sub-details',style:{marginTop:10}},
            h('summary',null,`最近已处理提醒（${recent.length}）`),
            h('ul',{className:'yuyu-list'},...recent.slice(0,8).map(item=>{
              const badge=reminderBadge(item);
              return h('li',{key:item.id,style:{display:'flex',alignItems:'center',justifyContent:'space-between',gap:8,flexWrap:'wrap'}},
                h('span',null,fmtTime(item.dueAt),' · ',item.text),
                h(Tag,{tone:badge.tone},badge.label));
            })))
        :null);
  };

  const OwnerProactiveCard=({data,busy,onSave,onTrigger})=>{
    const [draft,setDraft]=React.useState({});
    const baseVerRef=React.useRef(null);
    const caps=data?.capabilities;
    if(!caps?.proactive)return h(Card,{title:'主动找主人与问候',icon:'bell'},
      h('p',{className:'yuyu-muted',style:{margin:0}},'主动找主人能力尚未就绪。'));
    const status=data.proactive;
    const masterPeer=(data.peers??[]).find(peer=>peer.chatType==='private'&&peer.isMaster);
    const form={...caps.proactive,...draft};
    const change=(key,value)=>{
      if(baseVerRef.current===null&&Number.isSafeInteger(data?.configVersion))baseVerRef.current=data.configVersion;
      setDraft(prev=>({...prev,[key]:value}));
    };
    const greetingText=(delivery,sentToday)=>delivery==='confirmed'?'已送达':delivery==='in-flight'?'发送中':
      delivery==='failed'?'发送失败':sentToday?'已排队或已发送':'未发送';
    const greetingStatus=period=>form[`${period}GreetingEnabled`]===false?'已关闭':
      greetingText(status?.greetings?.[`${period}Status`],status?.greetings?.[`${period}SentToday`]);
    const runState=status?.enabled===false?'已关闭':status?.paused?'已暂停':status?.quiet?'安静时段':status?.active?'运行中':'未就绪';
    const runTone=runState==='运行中'?'ok':runState==='安静时段'?'info':runState==='已暂停'?'warn':'idle';
    return h(React.Fragment,null,
      h(Card,{title:'主动找主人与早晚安',icon:'bell',right:h(Tag,{tone:runTone},runState)},
        h(KV,{items:[
          ['今日找主人',`${status?.dailyOwnerCount??0} / ${form.dailyOwnerCap}`],
          ['连续未回复',`${status?.unansweredStreak??0} / ${form.maxUnansweredStreak}`],
          ['主人私聊已送达',status?.confirmedCount??0],
          ['今日早安',greetingStatus('morning')],
          ['今日晚安',greetingStatus('evening')],
          ['今日主动失败',status?.dailyFailedCount??0],
          ['今日主人投递总失败',status?.ownerDeliveryFailedToday??status?.dailyFailedCount??0],
          status?.cooldownUntil>0?['冷却截至',fmtTime(status.cooldownUntil)]:null,
          status?.lastError?['运行提示',status.lastError]:null,
        ]}),
        h('form',{style:{marginTop:12},onSubmit:async event=>{
          event.preventDefault();
          const numKeys=new Set(ownerProactiveNumbers.map(([field])=>field));
          const proactivePatch=Object.fromEntries(Object.entries(draft).map(([key,value])=>[key,numKeys.has(key)?Number(value):value]));
          if(await onSave({proactive:proactivePatch},baseVerRef.current)){baseVerRef.current=null;setDraft({});}
        }},
          h('div',{className:'yuyu-setting-list'},...ownerProactiveSwitches.map(([key,label,hint])=>
            h(SwitchRow,{key,label,hint,checked:form[key]===true,onChange:value=>change(key,value)}))),
          h('div',{className:'yuyu-num-grid'},
            ...[['quietStart','安静时段开始'],['quietEnd','安静时段结束'],['morningGreetingTime','早安时间'],['eveningGreetingTime','晚安时间']]
              .map(([key,label])=>h('label',{key,className:'yuyu-num-field'},label,
                h('input',{className:'yuyu-input',type:'time',required:true,value:form[key],onChange:event=>change(key,event.target.value)}))),
            ...ownerProactiveNumbers.map(([key,label,min,max,unit])=>
              h(NumField,{key,label,min,max,unit,required:true,value:form[key],onChange:value=>change(key,value)}))),
          h('div',{className:'yuyu-form-footer'},
            h('button',{className:'yuyu-btn','data-primary':true,type:'submit',disabled:!!busy||!Object.keys(draft).length},h(Icon,{name:'check',size:14}),'保存找主人设置')))),
      h(Card,{title:'候选预览与手动触发',icon:'clock'},
        h('p',{className:'yuyu-muted',style:{margin:'0 0 6px'}},'所有「预览候选」均为只读检查，不会外发微信；点击「立即发送」后会弹出二次确认。'),
        h(ProactiveActionList,{actions:ownerProactiveActions,status,masterPeer,busy,onTrigger})));
  };

  const Sessions=props=>{
    const data=props.data;
    const peers=data?.peers??[],conversations=data?.conversations??[];
    const gate=data?.dispatcher?.groupChat??null;
    const registry=data?.dispatcher?.registry??null;
    const busy=props.busy??'';
    const [subRaw,setSub]=React.useState(props.defaultSub||'chats');
    const [searchRaw,setSearch]=React.useState('');
    const [filterRaw,setFilter]=React.useState('all');
    const [sortByActiveRaw,setSortByActive]=React.useState(true);
    const [modelCatalog,setModelCatalog]=React.useState(null);
    const [modelLoadErr,setModelLoadErr]=React.useState('');
    const [savingModelKey,setSavingModelKey]=React.useState('');
    const [modelNotice,setModelNotice]=React.useState('');
    const [modelErr,setModelErr]=React.useState('');
    // 方案 A：会话页 1 步直达「+ 添加私聊 / 群聊」
    const [pickerOpen,setPickerOpen]=React.useState(false);
    const [pickerBusy,setPickerBusy]=React.useState('');
    const [pickerErr,setPickerErr]=React.useState('');
    const [pickerNotice,setPickerNotice]=React.useState('');
    const [pickerFilter,setPickerFilter]=React.useState('');
    const [pickerAccount,setPickerAccount]=React.useState(null);
    const [pickerData,setPickerData]=React.useState(null);
    const [pickerPeers,setPickerPeers]=React.useState({});
    const [pickerGroups,setPickerGroups]=React.useState({});
    const [pickerOwner,setPickerOwner]=React.useState('');
    const [pickerBaseVersion,setPickerBaseVersion]=React.useState(null);

    const loadPickerChats=async()=>{
      setPickerOpen(true);setPickerBusy('discover');setPickerErr('');setPickerNotice('');
      const baseVer=Number.isSafeInteger(data?.configVersion)?data.configVersion:null;
      setPickerBaseVersion(baseVer);
      try{
        const st=await call('wechatWizard',{values:{op:'status'}});
        if(!st?.boundAccount){
          throw new Error('尚未完成微信初始配置，请先前往「设置 → 微信一键接入向导」完成绑定。');
        }
        setPickerAccount(st.boundAccount);
        const res=await call('wechatWizard',{values:{
          op:'discoverChats',
          dbRoot:st.boundAccount.dbRoot,
          accountDirectory:st.boundAccount.accountDirectory,
          accountId:st.boundAccount.accountId,
        }});
        if(res?.ok===false)throw new Error((res.error||'读取微信聊天列表失败')+(res.hint?`（${res.hint}）`:''));
        const privList=[...(res.privateChats??[])];
        const grpList=[...(res.groups??[])];
        const privIds=new Set(privList.map(c=>c.chatId));
        const grpIds=new Set(grpList.map(g=>g.chatId));
        const prePeers={},preGroups={};
        let preOwner='';
        const cfgChats=st.configuredChats;
        for(const p of cfgChats?.peers??[]){
          if(!p?.chatId)continue;
          prePeers[p.chatId]=true;
          if(p.isMaster===true)preOwner=p.chatId;
          if(!privIds.has(p.chatId)){privList.unshift({chatId:p.chatId,name:p.name||p.chatId});privIds.add(p.chatId);}
        }
        for(const g of cfgChats?.groups??[]){
          if(!g?.chatId)continue;
          preGroups[g.chatId]=true;
          if(!grpIds.has(g.chatId)){grpList.unshift({chatId:g.chatId,name:g.name||g.chatId});grpIds.add(g.chatId);}
        }
        setPickerData({privateChats:privList,groups:grpList});
        setPickerPeers(prePeers);
        setPickerGroups(preGroups);
        setPickerOwner(preOwner);
        setPickerNotice(`已读取 ${privList.length} 个私聊与 ${grpList.length} 个群聊（已保留原有 ${Object.keys(prePeers).length+Object.keys(preGroups).length} 个已配置聊天）。`);
      }catch(e){
        setPickerErr(e?.message||'读取微信聊天列表失败');
      }finally{
        setPickerBusy('');
      }
    };

    const savePickerChats=async()=>{
      if(!pickerAccount||!pickerData)return;
      const nextPeers=(pickerData.privateChats??[])
        .filter(c=>pickerPeers[c.chatId]||c.chatId===pickerOwner)
        .map(c=>({chatId:c.chatId,name:c.name||c.chatId,isMaster:c.chatId===pickerOwner}));
      const nextGroups=(pickerData.groups??[])
        .filter(g=>pickerGroups[g.chatId])
        .map(g=>({chatId:g.chatId,name:g.name||g.chatId}));
      if(!nextPeers.length&&!nextGroups.length){setPickerErr('请至少保留一个私聊或群聊');return;}
      const nextIds=new Set([...nextPeers.map(p=>`private:${p.chatId}`),...nextGroups.map(g=>`group:${g.chatId}`)]);
      const removed=peers.filter(p=>p?.chatId&&!nextIds.has(`${p.chatType==='group'?'group':'private'}:${p.chatId}`));
      const prevOwner=peers.find(p=>p?.chatType!=='group'&&p.isMaster===true)?.chatId??'';
      const ownerChanged=Boolean(prevOwner&&prevOwner!==pickerOwner);
      if((removed.length>0||ownerChanged)&&typeof window!=='undefined'&&typeof window.confirm==='function'){
        const parts=[];
        if(removed.length>0)parts.push(`移除原有 ${removed.length} 个已配置聊天的监听与回复权限并取消其待发草稿`);
        if(ownerChanged)parts.push(pickerOwner?'变更主人账号绑定':'解除原有主人绑定');
        if(!window.confirm(`本次保存将${parts.join('，并')}。确认继续吗？`))return;
      }
      setPickerBusy('save');setPickerErr('');setPickerNotice('');
      try{
        const ownerObj=nextPeers.find(p=>p.isMaster);
        const startNow=data?.state!=='stopped';
        const res=await call('wechatWizard',{values:{
          op:'applyConfig',
          dbRoot:pickerAccount.dbRoot,
          accountDirectory:pickerAccount.accountDirectory,
          accountId:pickerAccount.accountId,
          ownerChatId:ownerObj?.chatId,
          ownerName:ownerObj?.name,
          selectedPeers:nextPeers,
          selectedGroups:nextGroups,
          startNow,
          ...(pickerBaseVersion!=null?{expectedConfigVersion:pickerBaseVersion}:{}),
        }});
        if(res?.ok===false)throw new Error((res.error||'保存聊天名单失败')+(res.hint?`（${res.hint}）`:''));
        setPickerOpen(false);
        setModelNotice(`已更新聊天名单（私聊 ${nextPeers.length} · 群聊 ${nextGroups.length}），微信桥接已平滑生效。`);
        await props.onRefresh?.();
      }catch(e){
        setPickerErr(e?.message||'保存聊天名单失败');
      }finally{
        setPickerBusy('');
      }
    };
    React.useEffect(()=>{
      const ac=new AbortController();
      call('models',null,ac.signal).then(res=>{
        if(!ac.signal.aborted){setModelCatalog(res??null);setModelLoadErr('');}
      }).catch(err=>{
        if(!ac.signal.aborted)setModelLoadErr(err?.message||'读取模型列表失败');
      });
      return()=>ac.abort();
    },[]);
    React.useEffect(()=>{
      const pending=props.initialSearchRef?.current;
      if(pending){
        props.initialSearchRef.current='';
        setSub('chats');
        setSearch(pending);
        setFilter('all');
      }
      const pendingSub=props.pendingSubRef?.current;
      if(pendingSub){
        props.pendingSubRef.current='';
        setSub(pendingSub);
      }
    },[props.initialSearchRef,props.pendingSubRef]);
    const sub=['chats','reminders','gate'].includes(subRaw)?subRaw:'chats';
    const search=typeof searchRaw==='string'?searchRaw:'';
    const filter=typeof filterRaw==='string'&&filterRaw?filterRaw:'all';
    const sortByActive=sortByActiveRaw!==false;

    const sessionOf={};
    for(const c of conversations)if(c.chat_id)sessionOf[c.chat_id]=c.session_id;

    const focusText=policy=>policy==='background-only'?'后台（不抢前台）':policy==='foreground-allowed'?'允许切前台':'—';
    const replyRule=p=>{
      if(p.replying===false)return '不回应（只记录）';
      if(p.chatType!=='group')return '所有消息';
      if(p.groupMode!=='regular')return '指定发送人 + 验收标记';
      if(!gate?.enabled)return '真实 @ 她';
      return gate.freeChatChance>0?'真实 @ 她，并可能按概率接话':'真实 @ 她（概率插话已设为 0）';
    };
    const toggle=(p,next)=>h('button',{className:'yuyu-btn','data-size':'sm','data-primary':next&&p.replying===false,disabled:busy==='replying',
      onClick:()=>props.onReplying?.(p,next),
      title:next?'开始回应这个聊天':'关闭私聊回复/暂停群接话：保留本地入站接收与记录，但停止生成和发送回复'},
      h(Icon,{name:next?'play':'pause',size:12}),
      next?(p.chatType==='group'?'打开接话':'打开回应'):'关闭回应');

    const sharing=data?.capabilities?.memorySharing??null;
    const trustedList=sharing?.trustedChats??[];
    const trustedChats=new Set(trustedList);
    const bridgeChats=new Set((sharing?.trustedRecentBridgeChats??[]).filter(id=>trustedChats.has(id)));
    const peerNameById={};
    for(const peer of peers)if(peer?.chatId)peerNameById[peer.chatId]=peer.name??peer.displayName??peer.chatId;
    const trustedNames=trustedList.map(id=>peerNameById[id]??id);

    const memoryShareCell=p=>{
      if(p.isMaster){
        if(sharing?.ownerUnified)return h(Tag,{tone:'ok'},'主人域全通');
        if(trustedList.length>0)return h(Tag,{tone:'warn',title:trustedNames.length?'已信任可读取主人非敏感记忆的会话：'+trustedNames.join('、'):undefined},`主人域关闭（另有 ${trustedList.length} 个信任会话可读）`);
        return h(Tag,{tone:'idle'},'仅本会话');
      }
      if(!p.chatId)return '—';
      const isOpen=trustedChats.has(p.chatId);
      const mainBtn=h('button',{className:'yuyu-btn','data-size':'sm',disabled:busy==='memorySharing'||!sharing,
        onClick:()=>props.onToggleTrustedChat?.(p,!isOpen),
        title:'设为信任全通后，可引用其他非敏感跨端记忆（仍硬拦保密、密码与撤回内容）'},
        h(Icon,{name:'shield',size:12}),isOpen?'关闭全通':'信任全通');
      if(p.chatType!=='group'||!isOpen)return mainBtn;
      const bridgeOn=bridgeChats.has(p.chatId);
      const bridgeBtn=h('button',{className:'yuyu-btn','data-size':'sm','data-primary':bridgeOn,disabled:busy==='memorySharing'||!sharing,
        onClick:()=>props.onToggleTrustedRecentBridge?.(p,!bridgeOn),
        title:hasCoopanionExt(data)
          ?'仅当主人在该信任群亲自说话时，才轻带主人私聊/桌宠近期非敏感动态（群友说话 0 注入）'
          :'仅当主人在该信任群亲自说话时，才轻带主人私聊近期非敏感动态（群友说话 0 注入）'},
        bridgeOn?'关闭近期桥接':'主人近期桥接');
      return [mainBtn,bridgeBtn];
    };

    const q=search.trim().toLowerCase();
    const filteredBase=peers.filter(p=>{
      if(filter==='replying'&&p.replying===false)return false;
      if(filter==='group'&&p.chatType!=='group')return false;
      if(filter==='private'&&p.chatType!=='private')return false;
      if(filter==='trusted'&&!p.isMaster&&!trustedChats.has(p.chatId))return false;
      if(!q)return true;
      const label=String(p.name??p.displayName??p.chatId??'').toLowerCase();
      return label.includes(q)||String(p.chatId??'').toLowerCase().includes(q);
    });
    const filtered=sortByActive?[...filteredBase].sort((a,b)=>{
      if(Boolean(a.isMaster)!==Boolean(b.isMaster))return a.isMaster?-1:1;
      const ta=Number(a.lastActiveAt)||0,tb=Number(b.lastActiveAt)||0;
      if(ta!==tb)return tb-ta;
      return (Number(b.todayConfirmed)||0)-(Number(a.todayConfirmed)||0);
    }):filteredBase;

    const catalogProviders=Array.isArray(modelCatalog?.providers)?modelCatalog.providers:[];
    const effortsFor=(provider,model)=>{
      const pEntry=catalogProviders.find(item=>item?.id===provider);
      const mEntry=pEntry?.models?.find(item=>item?.id===model);
      return Array.isArray(mEntry?.reasoningEfforts)?mEntry.reasoningEfforts:[];
    };
    const modelOptionsFor=currentDefault=>{
      const listedKeys=new Set();
      const groups=[];
      for(const providerEntry of catalogProviders){
        const pid=providerEntry?.id;
        const models=Array.isArray(providerEntry?.models)?providerEntry.models:[];
        if(!pid||!models.length)continue;
        for(const m of models)if(m?.id)listedKeys.add(routeKey(pid,m.id));
        groups.push(h('optgroup',{key:pid,label:providerEntry.name||pid},
          ...models.filter(m=>m?.id).map(m=>h('option',{key:`${pid}::${m.id}`,value:routeKey(pid,m.id)},m.name&&m.name!==m.id?`${m.name} (${m.id})`:m.id))));
      }
      const fallbackOption=currentDefault?.provider&&currentDefault?.model&&!listedKeys.has(routeKey(currentDefault.provider,currentDefault.model))
        ?h('option',{key:`custom::${currentDefault.provider}::${currentDefault.model}`,value:routeKey(currentDefault.provider,currentDefault.model)},`${currentDefault.provider} / ${currentDefault.model}`)
        :null;
      const autoLabel=modelCatalog?.defaultRoute?.model?`跟随全局默认（${modelCatalog.defaultRoute.model}）`:'跟随全局默认';
      return [h('option',{key:'auto',value:'auto'},autoLabel),...(fallbackOption?[fallbackOption]:[]),...groups];
    };
    const changeChatModel=async(p,payload)=>{
      const rowKey=`${p.chatType}:${p.chatId}`;
      setSavingModelKey(rowKey);setModelNotice('');setModelErr('');
      try{
        const res=await props.onSetChatModel?.(p,payload);
        if(res?.ok===false){
          setModelErr(res.error||'切换会话默认模型失败');
        }else if(res?.ok){
          const label=p.name??p.displayName??p.chatId;
          if(payload.mode==='auto'){
            setModelNotice(res.pendingSession
              ?`已将「${label}」设为跟随全局默认，新建会话时生效。`
              :`已将「${label}」恢复跟随全局默认${res.appliedToSession?'。':'（下次新建或轮转会话时生效）。'}`);
          }else{
            const targetLabel=payload.reasoningEffort?`${payload.model} · ${payload.reasoningEffort}`:payload.model;
            setModelNotice(res.pendingSession
              ?`已为「${label}」预设默认模型 ${targetLabel}，新建会话时生效。`
              :`已将「${label}」默认模型切换为 ${targetLabel}。`);
          }
        }
      }finally{
        setSavingModelKey('');
      }
    };

    const toolbar=h('div',{className:'yuyu-row',style:{marginBottom:12,justifyContent:'space-between'}},
      h('div',{className:'yuyu-search'},
        h(Icon,{name:'search',size:14,className:'yuyu-search-ico'}),
        h('input',{className:'yuyu-input',value:search,placeholder:'筛选群名、昵称或 wxid…','aria-label':'筛选会话',onChange:e=>setSearch(e.target.value)})),
      h('div',{className:'yuyu-row'},
        ...[['all','全部'],['replying','回应中'],['group','群聊'],['private','私聊'],['trusted','记忆共享']].map(([id,label])=>
          h('button',{key:id,type:'button',className:'yuyu-pill','aria-pressed':filter===id,onClick:()=>setFilter(id)},label)),
        h('button',{type:'button',className:'yuyu-pill','aria-pressed':sortByActive,onClick:()=>setSortByActive(v=>!v)},'按最近活跃')));

    const rowsList=peers.length===0
      ?h('p',{className:'yuyu-muted',style:{margin:0}},
          data?.hasWechatConfig
            ?(registry?.enabled?'还没有发现任何聊天。微信里出现过会话后，这里会自动列出来。':'当前为白名单模式，点击右上角「+ 添加私聊 / 群聊」即可勾选需要聊天的群或好友。')
            :'尚未接入微信。前往「设置 → 微信一键接入向导」完成 3 步绑定后即可在此管理聊天。')
      :(filtered.length===0
        ?h('p',{className:'yuyu-muted',style:{margin:0}},'没有符合筛选条件的聊天。')
        :h('div',null,...filtered.map((p,i)=>{
            const sessionId=sessionOf[p.chatId]??p.sessionId??null;
            const defaultModel=p.defaultModel?.provider&&p.defaultModel?.model?p.defaultModel:null;
            const modelSel=p.modelSelection??defaultModel??null;
            const modelText=modelSel?.model?(modelSel.reasoningEffort?`${modelSel.model} · ${modelSel.reasoningEffort}`:modelSel.model):'';
            const modelTitle=defaultModel
              ?`已指定默认模型：${defaultModel.provider}/${defaultModel.model}${defaultModel.reasoningEffort?`（思考档位：${defaultModel.reasoningEffort}）`:''} · 轮转或重置时自动保持`
              :(modelSel?.model?`当前会话模型：${modelSel.provider?`${modelSel.provider}/`:''}${modelSel.model}${modelSel.reasoningEffort?`（思考档位：${modelSel.reasoningEffort}）`:''}（跟随全局默认）`:undefined);
            const chatLabel=p.name??p.displayName??p.chatId;
            const rowKey=`${p.chatType}:${p.chatId}`;
            const isSavingModel=savingModelKey===rowKey;
            const selectedModelKey=defaultModel?routeKey(defaultModel.provider,defaultModel.model):'auto';
            const supportedEfforts=defaultModel?effortsFor(defaultModel.provider,defaultModel.model):[];
            const effortOptions=defaultModel
              ?[...new Set([...supportedEfforts,...(defaultModel.reasoningEffort?[defaultModel.reasoningEffort]:[])])]
              :[];
            const showEffortSelect=Boolean(defaultModel&&effortOptions.length>0);
            const handleModelSelect=event=>{
              const val=event.target.value;
              if(val==='auto'){void changeChatModel(p,{mode:'auto'});return;}
              const parsed=parseRouteKey(val);
              if(!parsed.provider||!parsed.model||parsed.model==='auto')return;
              const nextSupported=effortsFor(parsed.provider,parsed.model);
              const keepEffort=defaultModel?.reasoningEffort&&nextSupported.includes(defaultModel.reasoningEffort)?defaultModel.reasoningEffort:'';
              void changeChatModel(p,{mode:'custom',provider:parsed.provider,model:parsed.model,...(keepEffort?{reasoningEffort:keepEffort}:{})});
            };
            const handleEffortSelect=event=>{
              const effort=event.target.value;
              if(!defaultModel)return;
              void changeChatModel(p,{mode:'custom',provider:defaultModel.provider,model:defaultModel.model,...(effort?{reasoningEffort:effort}:{})});
            };
            const activeLabel=fmtAgoTs(p.lastActiveAt);
            const todayCnt=Number(p.todayConfirmed)||0;
            return h('div',{key:p.chatId??i,className:'yuyu-session-item','data-master':p.isMaster?'true':'false'},
              h('div',{className:'yuyu-session-main'},
                h('span',{className:'yuyu-icon-tile'},h(Icon,{name:p.chatType==='group'?'users':'user',size:15})),
                h('div',{className:'yuyu-session-meta'},
                  h('div',{className:'yuyu-session-name'},
                    h('span',null,chatLabel),
                    h(Tag,{tone:p.replying===false?'idle':'info'},p.chatType==='group'?'群聊':'私聊'),
                    p.isMaster?h(Tag,{tone:'gold'},'主人'):null,
                    modelText?h(Tag,{tone:'ribbon',title:modelTitle},modelText):null,
                    todayCnt>0?h(Tag,{tone:'ok'},`今日送达 ${todayCnt} 条`):null),
                  h('div',{className:'yuyu-session-sub'},'回应条件：',replyRule(p),' · 焦点：',focusText(p.focusPolicy),activeLabel?` · 活跃于 ${activeLabel}`:''))),
              h('div',{className:'yuyu-session-ops'},
                h('div',{className:'yuyu-session-model-ctrl'},
                  h('select',{className:'yuyu-input yuyu-session-model-select',value:selectedModelKey,'aria-label':`会话默认模型：${chatLabel}`,title:'仅修改当前会话默认模型，不影响全局默认；轮转或重置时自动保持',disabled:isSavingModel,onChange:handleModelSelect},
                    ...modelOptionsFor(defaultModel)),
                  showEffortSelect
                    ?h('select',{className:'yuyu-input yuyu-session-effort-select',value:defaultModel.reasoningEffort??'','aria-label':`思考档位：${chatLabel}`,disabled:isSavingModel,onChange:handleEffortSelect},
                        h('option',{value:''},'默认档位'),
                        ...effortOptions.map(effort=>h('option',{key:effort,value:effort},effort)))
                    :null),
                memoryShareCell(p),
                toggle(p,p.replying===false),
                sessionId
                  ?h('button',{className:'yuyu-btn','data-size':'sm',onClick:()=>props.uiWorkspace.openSession(sessionId)},h(Icon,{name:'external',size:12}),'打开会话')
                  :h('span',{className:'yuyu-muted'},'会话待建立'),
                h('button',{className:'yuyu-btn','data-size':'sm','data-tone':'danger',disabled:busy==='resetChat'||!sessionId,
                  onClick:()=>props.onResetChat?.(p),title:'只重置这个聊天：解绑并归档旧会话，重建干净新会话并自动继承当前模型；其他聊天不动'},
                  h(Icon,{name:'reset',size:12}),busy==='resetChat'?'重置中…':'重置')));
          })));

    const discoveryLine=registry?.enabled
      ?`自动发现已开启：共登记 ${registry.total??peers.length} 个聊天，其中 ${registry.replying??0} 个会回应。新聊天默认只记录、不回应。`
      :'当前只监听配置里明确列出的聊天；没有自动发现。';

    const gateState=data?.dispatcher?.groupChatState??{};
    const gateRows=Object.entries(gateState).map(([chatId,item])=>h('tr',{key:chatId},
      h('td',null,(item.name??'已授权的群')+(item.tier==='large'?'（大群）':item.tier==='small'?'（小群）':'')),
      h('td',null,wakeText(item.lastReason)),
      h('td',null,(item.repliesLastHour??0)+' 条'),
      h('td',null,item.engaged?h(Tag,{tone:'ok'},'正在接着聊'):'—'),
      h('td',null,item.buffered!=null?item.buffered+' 条':'—')));
    const gateCard=gate
      ?h(Card,{title:'群里接话的最近判断',icon:'activity'},
          gateRows.length===0
            ?h('p',{className:'yuyu-muted',style:{margin:0}},gate.enabled?'还没有群消息进入观察。':'群聊接话没有开启，群里只有真实 @ 才会回应。')
            :h('div',{className:'yuyu-table-wrap'},
                h('table',{className:'yuyu-table'},
                  h('thead',null,h('tr',null,h('th',null,'群'),h('th',null,'最近判断'),h('th',null,'近一小时已发送'),h('th',null,'互动窗口'),h('th',null,'观察中'))),
                  h('tbody',null,...gateRows))),
          h('p',{className:'yuyu-muted',style:{margin:'10px 0 0'}},'这里只显示判断原因，不显示群消息正文。配额按 transport 确认送达的账本记录统计，重启后会从最近一小时恢复。'))
      :null;

    const conversationList=conversations.length===0
      ?h('p',{className:'yuyu-muted',style:{margin:'8px 0 0'}},'还没有创建过会话。')
      :h('ul',{className:'yuyu-list'},...conversations.map(c=>h('li',{key:c.session_id,style:{display:'flex',alignItems:'center',gap:10,flexWrap:'wrap'}},
          h('button',{className:'yuyu-btn','data-size':'sm',onClick:()=>props.uiWorkspace.openSession(c.session_id)},h(Icon,{name:'external',size:12}),'打开对应 DSH 会话'),
          h('span',{className:'yuyu-code-chip'},c.session_id.slice(0,18)+'…'))));

    const pendingRemCount=Array.isArray(data?.proactive?.reminders?.pending)?data.proactive.reminders.pending.length:0;

    const pickerQ=pickerFilter.trim().toLowerCase();
    const pickerPrivList=(pickerData?.privateChats??[]).filter(c=>!pickerQ||(c.name||'').toLowerCase().includes(pickerQ)||(c.chatId||'').toLowerCase().includes(pickerQ));
    const pickerGrpList=(pickerData?.groups??[]).filter(g=>!pickerQ||(g.name||'').toLowerCase().includes(pickerQ)||(g.chatId||'').toLowerCase().includes(pickerQ));
    const pickerDrawer=pickerOpen
      ?h('div',{className:'yuyu-subcard',style:{marginBottom:12,borderColor:'var(--yuyu-accent-border, rgba(110,55,95,0.35))'}},
          h('div',{className:'yuyu-row',style:{justifyContent:'space-between',flexWrap:'wrap',gap:8,marginBottom:8}},
            h('strong',{style:{fontSize:13.5}},'添加或调整授权聊天（白名单 1 步直达）'),
            h('div',{className:'yuyu-row',style:{gap:6}},
              h('button',{type:'button',className:'yuyu-btn','data-size':'sm',disabled:!!pickerBusy,onClick:()=>void loadPickerChats()},
                h(Icon,{name:'refresh',size:12}),pickerBusy==='discover'?'读取中…':'重新读取微信列表'),
              h('button',{type:'button',className:'yuyu-btn','data-size':'sm',disabled:!!pickerBusy,onClick:()=>setPickerOpen(false)},'收起'))),
          h('p',{className:'yuyu-muted',style:{margin:'0 0 8px',fontSize:12}},
            '勾上新加的微信群保存后会自动平滑重启微信连接（约 2~3 秒）并立刻开启接话。刚加的新群若暂未出现，请先在微信里打开该群发一句消息再点「重新读取微信列表」。'),
          pickerErr?h('div',{className:'yuyu-alert yuyu-banner',role:'alert',style:{margin:'0 0 8px'}},h(Icon,{name:'alert',size:14}),h('span',null,pickerErr)):null,
          pickerNotice?h('p',{className:'yuyu-muted',role:'status',style:{margin:'0 0 8px',fontSize:12}},pickerNotice):null,
          pickerData?h('div',null,
            h('input',{className:'yuyu-input',style:{width:'100%',marginBottom:8},placeholder:'搜索微信群名或联系人…',value:pickerFilter,onChange:e=>setPickerFilter(e.target.value)}),
            h('div',{className:'yuyu-grid-2',style:{gap:10}},
              h('div',{className:'yuyu-subcard'},
                h('strong',{style:{fontSize:12.5}},`授权群聊（已选 ${Object.keys(pickerGroups).filter(k=>pickerGroups[k]).length}/100）`),
                h('div',{style:{maxHeight:210,overflowY:'auto',marginTop:6,display:'flex',flexDirection:'column',gap:5}},
                  pickerGrpList.length===0?h('span',{className:'yuyu-muted',style:{fontSize:12}},'无匹配群聊'):null,
                  ...pickerGrpList.slice(0,80).map(g=>h('label',{key:g.chatId,style:{display:'flex',alignItems:'center',gap:6,cursor:'pointer',fontSize:12.5}},
                    h('input',{type:'checkbox',checked:!!pickerGroups[g.chatId],onChange:()=>setPickerGroups(prev=>({...prev,[g.chatId]:!prev[g.chatId]}))}),
                    h('span',{style:{overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}},`${g.name||g.chatId}${g.memberCount?`（${g.memberCount}人）`:''}`))),
                  pickerGrpList.length>80?h('span',{className:'yuyu-muted',style:{fontSize:11.5}},`仅展示前 80 / ${pickerGrpList.length} 个，请用上方搜索框定位`):null)),
              h('div',{className:'yuyu-subcard'},
                h('strong',{style:{fontSize:12.5}},`私聊对象（已选 ${Object.keys(pickerPeers).filter(k=>pickerPeers[k]||k===pickerOwner).length}/20）`),
                h('div',{style:{maxHeight:210,overflowY:'auto',marginTop:6,display:'flex',flexDirection:'column',gap:5}},
                  pickerPrivList.length===0?h('span',{className:'yuyu-muted',style:{fontSize:12}},'无匹配私聊'):null,
                  ...pickerPrivList.slice(0,80).map(c=>h('div',{key:c.chatId,style:{display:'flex',alignItems:'center',justifyContent:'space-between',gap:6,fontSize:12.5}},
                    h('label',{style:{display:'flex',alignItems:'center',gap:6,cursor:'pointer',minWidth:0}},
                      h('input',{type:'checkbox',checked:!!pickerPeers[c.chatId],onChange:()=>setPickerPeers(prev=>{
                        const next=!prev[c.chatId];
                        if(!next&&c.chatId===pickerOwner)setPickerOwner('');
                        return {...prev,[c.chatId]:next};
                      })}),
                      h('span',{style:{overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}},c.name||c.chatId)),
                    h('button',{type:'button',className:'yuyu-btn','data-size':'sm','data-primary':pickerOwner===c.chatId,
                      onClick:()=>{setPickerOwner(c.chatId);setPickerPeers(prev=>({...prev,[c.chatId]:true}));}},pickerOwner===c.chatId?'★ 主人':'设为主人'))),
                  pickerPrivList.length>80?h('span',{className:'yuyu-muted',style:{fontSize:11.5}},`仅展示前 80 / ${pickerPrivList.length} 个，请用上方搜索框定位`):null))),
            h('div',{className:'yuyu-form-footer',style:{marginTop:10}},
              h('button',{type:'button',className:'yuyu-btn','data-primary':true,disabled:!!pickerBusy,onClick:()=>void savePickerChats()},
                h(Icon,{name:'check',size:13}),pickerBusy==='save'?'保存并重启连接中…':'保存并生效'))):null)
      :null;

    return h('div',{className:'yuyu-pane'},
      h(SubTabs,{
        ariaLabel:'会话与提醒子分区',
        active:sub,
        onChange:setSub,
        items:[
          ['chats',`全部聊天（${peers.length}）`,'sessions'],
          ['reminders',`找主人与定时提醒${pendingRemCount?` · ${pendingRemCount}`:''}`,'bell'],
          ['gate','群接话判断','activity'],
        ],
      }),
      sub==='chats'?h('div',null,
        h(Card,{title:'全部聊天',icon:'sessions',
          right:h('div',{className:'yuyu-row',style:{gap:8}},
            data?.hasWechatConfig
              ?h('button',{type:'button',className:'yuyu-btn','data-size':'sm','data-primary':!pickerOpen,disabled:!!pickerBusy,
                  onClick:()=>pickerOpen?setPickerOpen(false):void loadPickerChats()},
                  h(Icon,{name:'sessions',size:13}),pickerBusy==='discover'?'读取中…':(pickerOpen?'收起添加面板':'+ 添加私聊 / 群聊'))
              :(props.onOpenWechatWizard
                ?h('button',{type:'button',className:'yuyu-btn','data-size':'sm','data-primary':true,onClick:()=>props.onOpenWechatWizard()},'去接入微信 →')
                :null),
            h(Tag,{tone:registry?.enabled?'info':'idle'},registry?.enabled?'自动发现已开启':'白名单模式'))},
          pickerDrawer,
          toolbar,
          modelErr?h('div',{className:'yuyu-alert yuyu-banner',role:'alert',style:{margin:'0 0 8px'}},h(Icon,{name:'alert',size:15}),h('span',null,modelErr)):null,
          modelNotice?h('p',{className:'yuyu-muted',role:'status',style:{margin:'0 0 8px'}},modelNotice):null,
          modelLoadErr?h('p',{className:'yuyu-muted',role:'status',style:{margin:'0 0 8px',color:'var(--yuyu-warn)'}},`读取模型列表失败：${modelLoadErr}（仍可保留或恢复已选模型）`):null,
          rowsList,
          h('p',{className:'yuyu-muted',style:{margin:'10px 0 0'}},discoveryLine),
          h('p',{className:'yuyu-muted',style:{margin:'4px 0 0'}},'关闭私聊回复与暂停群采集区别：关闭「私聊回复」后仍会本地接收并记录消息、仅停发回复；关闭「群接话」且未启用旁听或局部群发生采集异常时，仅暂停对应群采集或只做记录，不影响其余聊天。')),
        h('details',{className:'yuyu-disclosure'},
          h('summary',null,
            h('span',{className:'yuyu-row'},h(Icon,{name:'archive',size:15}),'重建会话与已有的 DSH 会话（',conversations.length,'）'),
            h(Icon,{name:'chevron',size:15,className:'yuyu-disclosure-chev'})),
          h('div',{className:'yuyu-disclosure-body'},
            h('p',{className:'yuyu-muted',style:{margin:'12px 0 8px'}},'解绑现在的会话，把旧会话归档，再按聊天名重新建一遍。旧会话里的对话不会丢，只是从侧栏收起来；重建后每个聊天一个干净的新会话。'),
            h('button',{className:'yuyu-btn','data-tone':'danger',disabled:busy==='resetSessions',onClick:()=>props.onReset?.()},
              h(Icon,{name:'reset',size:14}),busy==='resetSessions'?'正在重建…':'清空并重建全部会话'),
            h('hr',{className:'yuyu-hr'}),
            h('p',{className:'yuyu-muted',style:{margin:'0 0 6px',fontWeight:600}},'已有的 DSH 会话'),
            conversationList)),
        h('p',{className:'yuyu-muted'},'会话是聊天记录，目标是是否回应，两者分开管理。')):null,
      sub==='reminders'?h('div',null,
        h(OwnerRemindersCard,{data,busy,onCreate:props.onReminderCreate,onCancel:props.onReminderCancel}),
        h(OwnerProactiveCard,{data,busy,onSave:props.onSaveProactive,onTrigger:props.onTriggerProactive})):null,
      sub==='gate'?(gateCard??h(Card,{title:'群里接话的最近判断',icon:'activity'},h('p',{className:'yuyu-muted',style:{margin:0}},'当前未启用群聊接话状态记录。'))):null);
  };

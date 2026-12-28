  // ---------------------------------------------------------------- 分区 6：设置（左侧 5 大类导航 + 完整配置项）
  const NaturalChatCard=({data:d,busy:cardBusy,onSave})=>{
    const caps=d?.capabilities;
    const [draft,setDraft]=React.useState(null);
    const baseVerRef=React.useRef(null);
    if(!caps)return null;
    const defaults={
      privateTools:caps.privateChat?.toolReplies!==false,
      closureEnabled:caps.closure?.enabled!==false,
      closureNoOpenQ:caps.closure?.requireNoOpenQuestion!==false,
      policyEnabled:caps.groupPolicy?.enabled!==false,
      smallMax:caps.groupPolicy?.smallGroupMaxMembers??8,
      activeMax:caps.groupPolicy?.activeMessagesPer10Min??12,
      filterEnabled:caps.localFilter?.enabled!==false,
      filterDryRun:caps.localFilter?.dryRun===true,
    };
    const form=draft??defaults;
    const patchDraft=next=>{
      if(baseVerRef.current===null&&Number.isSafeInteger(d?.configVersion))baseVerRef.current=d.configVersion;
      setDraft({...form,...next});
    };
    return h(Card,{title:'自然对话与分层过滤',icon:'feather'},
      h('form',{onSubmit:async e=>{
        e.preventDefault();
        const ok=await onSave({
          privateChat:{toolReplies:form.privateTools},
          closure:{enabled:form.closureEnabled,requireNoOpenQuestion:form.closureNoOpenQ},
          groupPolicy:{enabled:form.policyEnabled,smallGroupMaxMembers:Number(form.smallMax),activeMessagesPer10Min:Number(form.activeMax)},
          localFilter:{enabled:form.filterEnabled,dryRun:form.filterDryRun},
        },baseVerRef.current);
        if(ok){baseVerRef.current=null;setDraft(null);}
      }},
        h('div',{className:'yuyu-setting-list'},
          h(SwitchRow,{checked:form.privateTools,onChange:v=>patchDraft({privateTools:v}),label:'私聊工具化自然对话（原生分气泡发送 + 收尾工具）'}),
          h(SwitchRow,{checked:form.closureEnabled,onChange:v=>patchDraft({closureEnabled:v}),label:'允许自然收尾（不硬凑下一句）'}),
          h(SwitchRow,{checked:form.closureNoOpenQ,onChange:v=>patchDraft({closureNoOpenQ:v}),label:'对方还在提问时不许收尾'}),
          h(SwitchRow,{checked:form.policyEnabled,onChange:v=>patchDraft({policyEnabled:v}),label:'群分层（小群积极，大群少主动插话）'}),
          h(SwitchRow,{checked:form.filterEnabled,onChange:v=>patchDraft({filterEnabled:v}),label:'本地水贴漏斗（只拦软触发，@ 必回）'}),
          h(SwitchRow,{checked:form.filterDryRun,onChange:v=>patchDraft({filterDryRun:v}),label:'仅统计不拦截（dry-run）'})),
        h('div',{className:'yuyu-num-grid'},
          h(NumField,{label:'小群人数上限',min:2,max:500,value:form.smallMax,onChange:v=>patchDraft({smallMax:v}),unit:'人'}),
          h(NumField,{label:'10分钟活跃阈值',min:3,max:500,value:form.activeMax,onChange:v=>patchDraft({activeMax:v}),unit:'条'})),
        h('div',{className:'yuyu-form-footer'},
          h('button',{className:'yuyu-btn','data-primary':true,type:'submit',disabled:!!cardBusy},h(Icon,{name:'check',size:14}),cardBusy?'正在保存…':'保存对话策略'),
          h('span',{className:'yuyu-muted'},'保存会重启一次微信连接（约 2 秒）。'))));
  };

  const GroupObserverCard=props=>{
    const data=props.data;
    const gate=data?.dispatcher?.groupChat??{};
    const wj=gate?.wakeJudge??{};
    const obs=data?.capabilities?.groupObserver??data?.dispatcher?.groupObserver?.config??{};
    const stats=data?.dispatcher?.groupObserver??null;
    const judgeStats=stats?.wakeJudge??null;
    const metrics=stats?.metrics??null;

    const buildDraft=()=>({
      wakeJudgeMode:wj.mode??'rules',
      judgeRoute:routeKey(wj.provider??'',wj.model??'auto'),
      burstSettleSec:String(wj.burstSettleSec??4),
      burstTriggerCount:String(wj.burstTriggerCount??5),
      minIntervalSec:String(wj.minIntervalSec??120),
      maxPerHourPerChat:String(wj.maxPerHourPerChat??6),
      minChars:String(wj.minChars??4),
      maxChars:String(wj.maxChars??80),
      summaryEnabled:Boolean(obs.summaryEnabled),
      summaryRoute:routeKey(obs.provider??'',obs.model??'auto'),
      retroactiveVision:obs.retroactiveVision!==false,
      summaryMinMessages:String(obs.summaryMinMessages??35),
      summaryIdleSec:String(obs.summaryIdleSec??300),
      summaryMinIntervalSec:String(obs.summaryMinIntervalSec??600),
      summaryMaxChars:String(obs.summaryMaxChars??160),
      snapshotUnreadTurns:String(obs.snapshotUnreadTurns??12),
      topicGapMinutes:String(obs.topicGapMinutes??30),
      memoryExtractEnabled:Boolean(obs.memoryExtractEnabled),
      memoryExtractMinMessages:String(obs.memoryExtractMinMessages??20),
      memoryExtractIdleSec:String(obs.memoryExtractIdleSec??300),
      memoryExtractMinIntervalSec:String(obs.memoryExtractMinIntervalSec??600),
      memoryExtractMaxDailyCalls:String(obs.memoryExtractMaxDailyCalls??30),
    });

    const[draft,setDraft]=React.useState(buildDraft);
    const[catalog,setCatalog]=React.useState(()=>({available:false,defaultRoute:null,providers:[]}));
    const[modelsLoading,setModelsLoading]=React.useState(false);
    const[modelError,setModelError]=React.useState('');
    const baseVerRef=React.useRef(null);
    const editObserver=updater=>{
      if(baseVerRef.current===null&&Number.isSafeInteger(data?.configVersion))baseVerRef.current=data.configVersion;
      setDraft(updater);
    };

    const sig=JSON.stringify([
      wj.mode,wj.provider,wj.model,wj.burstSettleSec,wj.burstTriggerCount,wj.minIntervalSec,wj.maxPerHourPerChat,wj.minChars,wj.maxChars,
      obs.summaryEnabled,obs.provider,obs.model,obs.retroactiveVision,obs.summaryMinMessages,obs.summaryIdleSec,obs.summaryMinIntervalSec,obs.summaryMaxChars,obs.snapshotUnreadTurns,obs.topicGapMinutes,
      obs.memoryExtractEnabled,obs.memoryExtractMinMessages,obs.memoryExtractIdleSec,obs.memoryExtractMinIntervalSec,obs.memoryExtractMaxDailyCalls,
    ]);
    React.useEffect(()=>{baseVerRef.current=null;setDraft(buildDraft);},[sig]);

    const loadModels=async signal=>{
      setModelsLoading(true);setModelError('');
      try{
        const res=await call('models',null,signal);
        if(signal?.aborted)return;
        if(res&&Array.isArray(res.providers))setCatalog(res);
      }catch(error){
        if(error?.name!=='AbortError'&&!signal?.aborted)setModelError(error?.message||'读取 DSH 模型列表失败');
      }finally{
        if(!signal?.aborted)setModelsLoading(false);
      }
    };

    React.useEffect(()=>{
      const ac=new AbortController();
      loadModels(ac.signal);
      return()=>ac.abort();
    },[]);

    const providers=Array.isArray(catalog?.providers)?catalog.providers:[];
    const listedKeys=new Set();
    for(const p of providers){
      for(const m of(p.models??[]))listedKeys.add(routeKey(p.id,m.id));
    }
    const defaultLabel=catalog?.defaultRoute?.provider&&catalog?.defaultRoute?.model
      ?`${catalog.defaultRoute.provider} / ${catalog.defaultRoute.model}`:'';

    const renderRouteSelect=(ariaLabel,selectedVal,defaultOptionLabel,onChangeVal)=>{
      const parsed=parseRouteKey(selectedVal);
      const needsFallback=selectedVal!=='auto'&&!listedKeys.has(selectedVal);
      const fallbackLabel=parsed.provider?`${parsed.provider} / ${parsed.model}`:parsed.model;
      return h('select',{className:'yuyu-input','aria-label':ariaLabel,value:selectedVal,style:{minWidth:230,maxWidth:'100%'},onChange:e=>onChangeVal(e.target.value)},
        h('option',{value:'auto'},defaultOptionLabel),
        needsFallback&&h('option',{value:selectedVal},'当前已保存：'+fallbackLabel),
        providers.filter(p=>Array.isArray(p.models)&&p.models.length>0).map(p=>
          h('optgroup',{key:p.id,label:p.name||p.id},
            p.models.map(m=>h('option',{key:p.id+'::'+m.id,value:routeKey(p.id,m.id)},m.name&&m.name!==m.id?`${m.name} (${m.id})`:m.id)))));
    };

    const sw=(label,hint,checked,onChange)=>h('label',{className:'yuyu-switch-row'},
      h('span',{className:'yuyu-switch-copy'},h('strong',null,label),h('span',{className:'yuyu-muted'},hint)),
      h('span',{className:'yuyu-switch'},h('input',{type:'checkbox',checked:!!checked,onChange:e=>onChange(e.target.checked)}),h('span',{className:'yuyu-switch-track'},h('span',{className:'yuyu-switch-thumb'}))));

    const numField=(label,value,unit,onChange)=>h('label',{className:'yuyu-num-field'},
      h('span',null,label),
      h('span',{className:'yuyu-num-ctrl'},
        h('input',{className:'yuyu-input',type:'number',style:{width:64},value:value??'',onChange:e=>onChange(e.target.value)}),
        unit&&h('span',{className:'yuyu-unit'},unit)));

    const cardBusy=!!props.busy;
    const totalModels=providers.reduce((sum,p)=>sum+(p.models?.length??0),0);

    return h(Card,{title:'群聊旁听小模型与话题梗概',icon:'core',right:h('button',{type:'button',className:'yuyu-btn','data-size':'sm',disabled:modelsLoading,onClick:()=>loadModels()},modelsLoading?'刷新中…':'刷新 DSH 模型')},
      h('p',{className:'yuyu-muted',style:{margin:'0 0 10px'}},
        '直接调用你在 DeepSeek Harness 里已经配置好的模型：话题判定小模型决定连续旁听时哪一波适合插话；背景梗概模型则在后台低频梳理前情，让羽羽接话不突兀。'),
      h('form',{onSubmit:async e=>{
        e.preventDefault();
        const jr=parseRouteKey(draft.judgeRoute);
        const sr=parseRouteKey(draft.summaryRoute);
        const ok=await props.onSave?.({
          groupChat:{
            wakeJudge:{
              mode:draft.wakeJudgeMode,
              provider:jr.provider,
              model:jr.model,
              burstSettleSec:Number(draft.burstSettleSec),
              burstTriggerCount:Number(draft.burstTriggerCount),
              minIntervalSec:Number(draft.minIntervalSec),
              maxPerHourPerChat:Number(draft.maxPerHourPerChat),
              minChars:Number(draft.minChars),
              maxChars:Number(draft.maxChars),
            },
          },
          groupObserver:{
            summaryEnabled:!!draft.summaryEnabled,
            provider:sr.provider,
            model:sr.model,
            retroactiveVision:!!draft.retroactiveVision,
            summaryMinMessages:Number(draft.summaryMinMessages),
            summaryIdleSec:Number(draft.summaryIdleSec),
            summaryMinIntervalSec:Number(draft.summaryMinIntervalSec),
            summaryMaxChars:Number(draft.summaryMaxChars),
            snapshotUnreadTurns:Number(draft.snapshotUnreadTurns),
            topicGapMinutes:Number(draft.topicGapMinutes),
            memoryExtractEnabled:!!draft.memoryExtractEnabled,
            memoryExtractMinMessages:Number(draft.memoryExtractMinMessages),
            memoryExtractIdleSec:Number(draft.memoryExtractIdleSec),
            memoryExtractMinIntervalSec:Number(draft.memoryExtractMinIntervalSec),
            memoryExtractMaxDailyCalls:Number(draft.memoryExtractMaxDailyCalls),
          },
        },baseVerRef.current);
        if(ok)baseVerRef.current=null;
      }},
        h('div',{className:'yuyu-setting-list'},
          h('div',{className:'yuyu-switch-row',style:{cursor:'default'}},
            h('span',{className:'yuyu-switch-copy'},
              h('strong',null,'连续旁听插话判定'),
              h('span',{className:'yuyu-muted'},'「仅本地规则」零额外模型调用；「规则 + 小模型话题判定」会在一波消息停顿后请小模型挑最自然的一条唤醒。')),
            h('select',{className:'yuyu-input','aria-label':'判定模式',value:draft.wakeJudgeMode,onChange:e=>editObserver(prev=>({...prev,wakeJudgeMode:e.target.value}))},
              h('option',{value:'rules'},'仅本地规则'),
              h('option',{value:'rules+model'},'规则 + 小模型话题判定'))),
          h('div',{className:'yuyu-switch-row',style:{cursor:'default'}},
            h('span',{className:'yuyu-switch-copy'},
              h('strong',null,'话题判定小模型（DSH 已配置模型）'),
              h('span',{className:'yuyu-muted'},totalModels>0?`已发现 ${providers.length} 个供应方、共 ${totalModels} 个模型，推荐选轻量/快速模型。`:'选「跟随 DSH 默认模型」或先点击右上角「刷新 DSH 模型」。')),
            renderRouteSelect(
              '判定小模型',
              draft.judgeRoute,
              defaultLabel?`跟随 DSH 默认模型（${defaultLabel}）`:'跟随 DSH 默认模型',
              val=>editObserver(prev=>({...prev,judgeRoute:val})))),
          sw('开启后台群聊话题梗概卡',
            '高活跃群里消息太快刷过现场窗口时，后台定时用小模型压缩一份近期梗概，唤醒时先读梗概再看现场。',
            draft.summaryEnabled,v=>editObserver(prev=>({...prev,summaryEnabled:v}))),
          h('div',{className:'yuyu-switch-row',style:{cursor:'default'}},
            h('span',{className:'yuyu-switch-copy'},
              h('strong',null,'话题梗概模型（可选独立模型）'),
              h('span',{className:'yuyu-muted'},'不单独指定时默认跟随上面的判定模型 / DSH 默认模型。')),
            renderRouteSelect(
              '话题梗概模型',
              draft.summaryRoute,
              defaultLabel?`跟随判定模型 / DSH 默认（${defaultLabel}）`:'跟随判定模型 / DSH 默认',
              val=>editObserver(prev=>({...prev,summaryRoute:val})))),
          sw('唤醒时回溯最近群图识图',
            '平常旁听看到图片不打扰，只在真正唤醒接话时把最近 5 分钟内的群图片送去识图。',
            draft.retroactiveVision,v=>editObserver(prev=>({...prev,retroactiveVision:v}))),
          sw('开启后台群聊长期记忆提炼（连续旁听）',
            '仅对连续观察模式下开启群记忆的常规群生效，默认关闭。低频顺序扫描未消费群消息并按原话校验写入群友人物卡与群经历。',
            draft.memoryExtractEnabled,v=>editObserver(prev=>({...prev,memoryExtractEnabled:v})))),
        h('div',{className:'yuyu-num-grid'},
          numField('停顿聚合秒数',draft.burstSettleSec,'秒',v=>editObserver(prev=>({...prev,burstSettleSec:v}))),
          numField('攒够条数即判',draft.burstTriggerCount,'条',v=>editObserver(prev=>({...prev,burstTriggerCount:v}))),
          numField('同群最短间隔',draft.minIntervalSec,'秒',v=>editObserver(prev=>({...prev,minIntervalSec:v}))),
          numField('每群每小时上限',draft.maxPerHourPerChat,'次',v=>editObserver(prev=>({...prev,maxPerHourPerChat:v}))),
          numField('最少字数',draft.minChars,'字',v=>editObserver(prev=>({...prev,minChars:v}))),
          numField('最长字数',draft.maxChars,'字',v=>editObserver(prev=>({...prev,maxChars:v}))),
          numField('现场展开未读',draft.snapshotUnreadTurns,'条',v=>editObserver(prev=>({...prev,snapshotUnreadTurns:v}))),
          numField('话题断档分界',draft.topicGapMinutes,'分钟',v=>editObserver(prev=>({...prev,topicGapMinutes:v}))),
          numField('梗概至少累积',draft.summaryMinMessages,'条',v=>editObserver(prev=>({...prev,summaryMinMessages:v}))),
          numField('停聊兜底总结',draft.summaryIdleSec,'秒',v=>editObserver(prev=>({...prev,summaryIdleSec:v}))),
          numField('梗概最短间隔',draft.summaryMinIntervalSec,'秒',v=>editObserver(prev=>({...prev,summaryMinIntervalSec:v}))),
          numField('梗概字数上限',draft.summaryMaxChars,'字',v=>editObserver(prev=>({...prev,summaryMaxChars:v}))),
          numField('提炼积累条数',draft.memoryExtractMinMessages,'条',v=>editObserver(prev=>({...prev,memoryExtractMinMessages:v}))),
          numField('提炼空闲等待',draft.memoryExtractIdleSec,'秒',v=>editObserver(prev=>({...prev,memoryExtractIdleSec:v}))),
          numField('提炼最短间隔',draft.memoryExtractMinIntervalSec,'秒',v=>editObserver(prev=>({...prev,memoryExtractMinIntervalSec:v}))),
          numField('每日提炼总上限',draft.memoryExtractMaxDailyCalls,'次',v=>editObserver(prev=>({...prev,memoryExtractMaxDailyCalls:v})))),
        modelError&&h('p',{className:'yuyu-muted',style:{color:'var(--yuyu-err)',margin:'8px 0 0'}},modelError),
        (judgeStats||metrics)&&h('div',{className:'yuyu-chips',style:{marginTop:10}},
          metrics&&h('span',{className:'yuyu-chip'},`小模型判题 ${metrics.judgeChecks??0} 次 · 唤醒 ${metrics.judgeWakes??0} 次`),
          (metrics?.judgeFallbackWakes>0||metrics?.judgeCircuitSkips>0)&&h('span',{className:'yuyu-chip'},`故障兜底 ${metrics?.judgeFallbackWakes??0} 次 · 熔断跳过 ${metrics?.judgeCircuitSkips??0} 次`),
          judgeStats&&h('span',{className:'yuyu-chip'},`命中 ${judgeStats.accepted??0} / 拒接 ${judgeStats.refused??0} / 失败 ${judgeStats.failed??0}`),
          metrics&&h('span',{className:'yuyu-chip'},`已缓存梗概 ${metrics.summaryChats??0} 群（累计生成 ${metrics.summariesBuilt??0} 次）`),
          metrics&&h('span',{className:'yuyu-chip'},`后台记忆提炼 ${metrics.extractRuns??0} 次 · 人物 +${metrics.extractPeopleWritten??0} / 经历 +${metrics.extractEpisodesWritten??0} · 今日 ${metrics.dailyCallsToday??0}/${draft.memoryExtractMaxDailyCalls}`),
          judgeStats?.lastRoute&&h('span',{className:'yuyu-chip'},`最近判定路由：${judgeStats.lastRoute}`),
          judgeStats?.lastError&&h('span',{className:'yuyu-chip'},`最近判定异常：${judgeStats.lastError}`)),
        h('div',{className:'yuyu-form-footer'},
          h('button',{className:'yuyu-btn','data-primary':true,type:'submit',disabled:!!cardBusy},h(Icon,{name:'check',size:14}),cardBusy?'正在保存…':'保存小模型与梗概设置'),
          h('span',{className:'yuyu-muted'},'保存会写入设置并平滑刷新调度与旁听器。'))));
  };

  const MemorySharingCard=({data:d,busy:cardBusy,onSave,onInspectSession})=>{
    const sharing=d?.capabilities?.memorySharing??null;
    const [draft,setDraft]=React.useState(null);
    const baseVerRef=React.useRef(null);
    if(!sharing)return null;
    const peerNameById={};
    for(const p of d?.peers??[])if(p?.chatId)peerNameById[p.chatId]=p.name??p.displayName??p.chatId;
    const trustedList=Array.isArray(sharing.trustedChats)?sharing.trustedChats:[];
    const trustedSet=new Set(trustedList);
    const bridgeChatsList=(Array.isArray(sharing.trustedRecentBridgeChats)?sharing.trustedRecentBridgeChats:[]).filter(id=>trustedSet.has(id));
    const bridgeNames=bridgeChatsList.map(id=>peerNameById[id]??id);
    const trustedNames=trustedList.map(id=>peerNameById[id]??id);
    const form=draft??{
      ownerUnified:sharing.ownerUnified===true,
      ownerRecentBridge:sharing.ownerRecentBridge===true,
      ownerRecentHours:sharing.ownerRecentHours??4,
      ownerRecentItems:sharing.ownerRecentItems??4,
      trustedRecentBridgeMode:sharing.trustedRecentBridgeMode==='overlap-only'?'overlap-only':'overlap-or-recent',
    };
    const patchDraft=next=>{
      if(baseVerRef.current===null&&Number.isSafeInteger(d?.configVersion))baseVerRef.current=d.configVersion;
      setDraft({...form,...next});
    };
    const showDesktop=hasCoopanionExt(d);
    const waitingOwnerUnified=!form.ownerUnified&&form.ownerRecentBridge;
    const fallbackScopes=()=>{
      const bridgeSet=new Set(bridgeChatsList);
      const bridgeModeLabel=form.trustedRecentBridgeMode==='overlap-only'?'保守模式（仅关键词重叠）':'自然模式（方案B）';
      const list=showDesktop?[{
        kind:'desktop',
        label:'桌宠（Coopanion）',
        longTerm:form.ownerUnified?'主人非敏感长期记忆 + 跨端互通':'仅桌宠本端记忆',
        recentBridge:form.ownerRecentBridge
          ?(form.ownerUnified?`可带入最近 ${form.ownerRecentHours} 小时（最多 ${form.ownerRecentItems} 条）`:'等待开启主人域全通')
          :'未开启',
        recentBridgeState:form.ownerRecentBridge?(form.ownerUnified?'active':'waiting'):'off',
        rule:form.ownerUnified?'主人域全通':'主人域全通（已关闭）',
      }]:[];
      for(const p of d?.peers??[]){
        if(!p?.chatId)continue;
        if(p.isMaster){
          list.push({
            kind:'owner-private',chatId:p.chatId,chatType:'private',label:p.name??p.displayName??p.chatId,
            longTerm:form.ownerUnified?'主人非敏感长期记忆 + 跨端互通':(trustedSet.has(p.chatId)?'跨端非敏感长期记忆（互通）':'仅本会话'),
            recentBridge:form.ownerRecentBridge?(form.ownerUnified?`可带入最近 ${form.ownerRecentHours} 小时（最多 ${form.ownerRecentItems} 条）`:'等待开启主人域全通'):'未开启',
            recentBridgeState:form.ownerRecentBridge?(form.ownerUnified?'active':'waiting'):'off',
            rule:form.ownerUnified?'主人域全通':(trustedSet.has(p.chatId)?'指定受信全通':'仅本会话'),
          });
        }else if(trustedSet.has(p.chatId)){
          const chatType=p.chatType??'group';
          const bridgeOn=chatType==='group'&&bridgeSet.has(p.chatId);
          list.push({
            kind:'trusted-chat',chatId:p.chatId,chatType,label:p.name??p.displayName??p.chatId,
            longTerm:'跨端非敏感长期记忆（互通）',
            recentBridge:chatType==='group'
              ?(bridgeOn?`主人在场可轻带近期动态（${bridgeModeLabel}）`:'未开启（仅主人在场可开）')
              :'仅限主人非群会话',
            recentBridgeState:bridgeOn?'active':'off',
            rule:'指定受信全通',
          });
        }else{
          list.push({
            kind:p.chatType==='group'?'regular-group':'other-private',chatId:p.chatId,chatType:p.chatType??'private',label:p.name??p.displayName??p.chatId,
            longTerm:p.chatType==='group'?'仅本群（需开启群记忆）':'仅本私聊会话',recentBridge:'不带入',recentBridgeState:'off',rule:'默认会话隔离',
          });
        }
      }
      return{hiddenOrdinaryCount:0,items:list};
    };
    const effective=sharing.effectiveScopes??fallbackScopes();
    const scopeRows=(Array.isArray(effective?.items)?effective.items:[]).filter(it=>showDesktop||it?.kind!=='desktop');
    return h(Card,{title:'跨端统一记忆',icon:'shield'},
      h('form',{onSubmit:async e=>{
        e.preventDefault();
        const ok=await onSave({
          ownerUnified:form.ownerUnified,
          ownerRecentBridge:form.ownerRecentBridge,
          ownerRecentHours:Number(form.ownerRecentHours),
          ownerRecentItems:Number(form.ownerRecentItems),
          trustedRecentBridgeMode:form.trustedRecentBridgeMode==='overlap-only'?'overlap-only':'overlap-or-recent',
        },baseVerRef.current);
        if(ok){baseVerRef.current=null;setDraft(null);}
      }},
        h('div',{className:'yuyu-setting-list'},
          h(SwitchRow,{checked:form.ownerUnified,onChange:v=>patchDraft({ownerUnified:v}),label:showDesktop?'主人域全通（桌宠 ↔ 微信主人私聊 ↔ 群经历自动互通）':'主人域全通（微信主人私聊 ↔ 群经历自动互通）'}),
          h(SwitchRow,{checked:form.ownerRecentBridge,onChange:v=>patchDraft({ownerRecentBridge:v}),
            label:'跨端近期动态桥接（自然接上另一端刚聊过的话题）',
            hint:waitingOwnerUnified?'等待开启主人域全通：已保留以下时间与条数，但暂不实际注入':null}),
          h('div',{className:'yuyu-switch-row',style:{cursor:'default'}},
            h('span',{className:'yuyu-switch-copy'},
              h('strong',null,'已信任群内主人在场近期桥接策略'),
              h('span',{className:'yuyu-muted'},'仅在「会话与提醒」页单独打开「主人近期桥接」的信任群里、且本轮由主人亲自发言时生效；群友发言回合始终 0 注入。')),
            h('select',{className:'yuyu-input','aria-label':'信任群主人近期桥接模式',value:form.trustedRecentBridgeMode,
              onChange:e=>patchDraft({trustedRecentBridgeMode:e.target.value})},
              h('option',{value:'overlap-or-recent'},'自然模式（方案B：有话题重合带 1—2 条；无重合时轻带 2 小时内 1 条短动态）'),
              h('option',{value:'overlap-only'},'保守模式（方案A：仅当主人话里出现重合关键词时带入）')))),
        h('div',{className:'yuyu-num-grid'},
          h(NumField,{label:'回顾最近',min:1,max:24,value:form.ownerRecentHours,onChange:v=>patchDraft({ownerRecentHours:v}),unit:'小时'}),
          h(NumField,{label:'最多带',min:1,max:8,value:form.ownerRecentItems,onChange:v=>patchDraft({ownerRecentItems:v}),unit:'条'})),
        waitingOwnerUnified
          ?h('div',{className:'yuyu-row',style:{marginTop:8}},
              h(Tag,{tone:'warn'},'等待开启主人域全通'),
              h('span',{className:'yuyu-muted'},'近期桥接的时间（',form.ownerRecentHours,' 小时）和条数（',form.ownerRecentItems,' 条）已保留，打开「主人域全通」后自动生效。'))
          :null,
        h('p',{className:'yuyu-muted',style:{margin:'8px 0 0'}},showDesktop?'仅对已绑定主人的桌宠与私聊生效；标为保密、密码口令与已撤回消息始终硬拦截。已信任会话（':'仅对已绑定主人的私聊生效；标为保密、密码口令与已撤回消息始终硬拦截。已信任会话（',trustedList.length,'）：',trustedNames.length?trustedNames.join('、'):'无','；其中开启主人在场近期桥接（',bridgeChatsList.length,' 群）：',bridgeNames.length?bridgeNames.join('、'):'无','。'),
        !form.ownerUnified&&trustedList.length>0
          ?h('p',{className:'yuyu-warn yuyu-banner',style:{marginTop:8,marginBottom:0}},h(Icon,{name:'info',size:15}),'提示：虽然当前关闭了「主人域全通」，上面列出的已信任会话仍可读取主人非敏感长期记忆；如需彻底隔离，请到「会话与提醒」页逐个关闭。')
          :null,
        h('div',{className:'yuyu-form-footer'},
          h('button',{className:'yuyu-btn','data-primary':true,type:'submit',disabled:!!cardBusy},h(Icon,{name:'check',size:14}),cardBusy?'正在保存…':'保存统一记忆设置'),
          h('span',{className:'yuyu-muted'},'保存后立即更新授权（微信运行中会自动重启连接，暂停时仅保存配置）。'))),
      h('details',{className:'yuyu-disclosure',style:{marginTop:12,marginBottom:0}},
        h('summary',null,
          h('span',{className:'yuyu-row'},h(Icon,{name:'eye',size:15}),'查看生效范围（',scopeRows.length,' 项）'),
          h(Icon,{name:'chevron',size:15,className:'yuyu-disclosure-chev'})),
        h('div',{className:'yuyu-disclosure-body'},
          scopeRows.length===0
            ?h('p',{className:'yuyu-muted',style:{margin:'10px 0 0'}},'暂无已登记会话。')
            :h('div',{className:'yuyu-table-wrap',style:{marginTop:8}},
                h('table',{className:'yuyu-table'},
                  h('thead',null,h('tr',null,h('th',null,'对象 / 会话'),h('th',null,'长期记忆'),h('th',null,'近期对话桥接'),h('th',null,'生效设置'))),
                  h('tbody',null,...scopeRows.map((item,idx)=>h('tr',{key:item.chatId??item.kind??idx},
                    h('td',null,item.chatId&&onInspectSession
                      ?h('button',{type:'button',className:'yuyu-link-btn',onClick:()=>onInspectSession(item.label??item.chatId),title:'跳转到「会话与提醒」页对应授权行'},item.label??item.chatId)
                      :h('strong',null,item.label??'桌宠')),
                    h('td',null,item.longTerm),
                    h('td',null,item.recentBridgeState==='waiting'
                      ?h(Tag,{tone:'warn'},item.recentBridge)
                      :item.recentBridgeState==='active'
                        ?h(Tag,{tone:'ok'},item.recentBridge)
                        :item.recentBridge),
                    h('td',null,item.rule)))))),
          effective?.hiddenOrdinaryCount>0
            ?h('p',{className:'yuyu-muted',style:{margin:'8px 0 0'}},'另有 ',effective.hiddenOrdinaryCount,' 个普通会话未展开，均遵循默认会话隔离。')
            :null)));
  };

  const DiagLogCard=({data})=>{
    const [items,setItems]=React.useState([]);
    const [chatLabels,setChatLabels]=React.useState({});
    const [todayFile,setTodayFile]=React.useState('');
    const [level,setLevel]=React.useState('all');
    const [modFilter,setModFilter]=React.useState('all');
    const [loading,setLoading]=React.useState(false);
    const [exporting,setExporting]=React.useState(false);
    const [notice,setNotice]=React.useState('');
    const [err,setErr]=React.useState('');

    const loadLogs=React.useCallback(async(nextLevel=level,nextMod=modFilter)=>{
      setLoading(true);setErr('');
      try{
        const res=await call('diagLogs',{values:{op:'list',level:nextLevel,module:nextMod,limit:200}});
        setItems(Array.isArray(res?.items)?res.items:[]);
        setChatLabels(res?.chatLabels&&typeof res.chatLabels==='object'?res.chatLabels:{});
        setTodayFile(res?.todayFile||'');
      }catch(e){
        setErr(e?.message||'读取运行日志失败');
      }finally{
        setLoading(false);
      }
    },[level,modFilter]);

    React.useEffect(()=>{void loadLogs(level,modFilter);},[level,modFilter]);

    const doExport=async mode=>{
      setExporting(true);setErr('');setNotice('');
      try{
        const res=await call('diagLogs',{values:{op:'export',level,module:modFilter,limit:250}});
        const text=String(res?.text||'');
        if(!text)throw new Error('暂无可导出的诊断内容');
        if(mode==='copy'){
          if(navigator?.clipboard?.writeText){
            await navigator.clipboard.writeText(text);
            setNotice('已复制脱敏排障报告到剪贴板，可直接发给开发者排查。');
          }else{
            throw new Error('当前环境不支持剪贴板写入，请改用「下载排障文件」。');
          }
        }else{
          const blob=new Blob([text],{type:'text/plain;charset=utf-8'});
          const url=URL.createObjectURL(blob);
          const a=document.createElement('a');
          a.href=url;
          a.download=res?.fileName||`yuyu-diag-${new Date().toISOString().slice(0,10)}.txt`;
          document.body.appendChild(a);
          a.click();
          a.remove();
          setTimeout(()=>URL.revokeObjectURL(url),1000);
          setNotice(`已导出脱敏排障文件 ${a.download}。`);
        }
      }catch(e){
        setErr(e?.message||'导出排障报告失败');
      }finally{
        setExporting(false);
      }
    };

    const fmtEntryTime=ms=>{
      if(!Number.isFinite(ms))return '--:--:--';
      const d=new Date(ms);
      return `${String(d.getHours()).padStart(2,'0')}:${String(d.getMinutes()).padStart(2,'0')}:${String(d.getSeconds()).padStart(2,'0')}`;
    };

    const shown=[...items].reverse();
    return h(Card,{title:'运行日志与一键排障',icon:'activity',
      right:h('div',{className:'yuyu-row',style:{gap:6}},
        h('button',{type:'button',className:'yuyu-btn','data-size':'sm',disabled:loading,onClick:()=>void loadLogs(level,modFilter)},
          h(Icon,{name:'refresh',size:12}),loading?'刷新中…':'刷新'),
        h('button',{type:'button',className:'yuyu-btn','data-size':'sm',disabled:exporting,onClick:()=>void doExport('copy')},'一键复制脱敏报告'),
        h('button',{type:'button',className:'yuyu-btn','data-size':'sm','data-primary':true,disabled:exporting,onClick:()=>void doExport('download')},
          h(Icon,{name:'download',size:12}),'导出排障文件 (.txt)'))},
      h('p',{className:'yuyu-muted',style:{margin:'0 0 8px',fontSize:12}},
        `日志自动按天脱敏落盘于 ~/.dsh/yuyu-v3/logs/${todayFile||'yuyu-YYYY-MM-DD.jsonl'}（保留 7 天，已自动隐藏聊天正文、微信号与所有密钥；本机查看时自动映射群名，导出报告仅保留匿名短指纹）。`),
      h('div',{className:'yuyu-row',style:{flexWrap:'wrap',gap:6,marginBottom:8}},
        ...[['all','全部级别'],['warn','仅警告与错误'],['error','仅错误']].map(([id,label])=>
          h('button',{key:id,type:'button',className:'yuyu-pill','aria-pressed':level===id,onClick:()=>setLevel(id)},label)),
        h('span',{className:'yuyu-muted',style:{margin:'0 4px'}},'|'),
        ...[['all','全部模块'],['worker','微信投递/零焦点'],['host.delivery','宿主投递'],['host.dispatcher','模型与生成'],['host','桥接与向导']].map(([id,label])=>
          h('button',{key:id,type:'button',className:'yuyu-pill','aria-pressed':modFilter===id,onClick:()=>setModFilter(id)},label))),
      notice?h('p',{className:'yuyu-muted',role:'status',style:{margin:'0 0 8px',color:'var(--yuyu-ok, #2e7d5b)',fontSize:12}},notice):null,
      err?h('div',{className:'yuyu-alert yuyu-banner',role:'alert',style:{margin:'0 0 8px'}},h(Icon,{name:'alert',size:14}),h('span',null,err)):null,
      shown.length===0
        ?h('p',{className:'yuyu-muted',style:{margin:0,fontSize:12.5}},'当前筛选条件下暂无日志记录。')
        :h('div',{style:{maxHeight:300,overflowY:'auto',border:'1px solid var(--yuyu-border, rgba(120,90,110,0.18))',borderRadius:10,padding:'6px 8px',background:'var(--yuyu-surface-sub, rgba(255,255,255,0.45))',fontFamily:'ui-monospace, Consolas, monospace',fontSize:11.5,lineHeight:1.55}},
            ...shown.map((it,idx)=>{
              const lv=String(it.level||'info');
              const lvColor=lv==='error'?'var(--yuyu-err, #b42318)':(lv==='warn'?'var(--yuyu-warn, #b54708)':'var(--yuyu-muted, #666)');
              const chatLabel=it.chatHash&&chatLabels[it.chatHash]?chatLabels[it.chatHash]:(it.chatHash?`${it.chatType||'chat'}:${it.chatHash}`:(it.chatType||''));
              const bits=[
                it.outcome?`outcome=${it.outcome}`:'',
                it.code&&it.code!==it.outcome?`code=${it.code}`:'',
                chatLabel?`[${chatLabel}]`:'',
                it.bubbles!=null?`${it.bubbles}气泡`:'',
                it.latencyMs!=null?`${it.latencyMs}ms`:'',
                it.reason?`reason=${it.reason}`:'',
                it.detail?`detail=${it.detail}`:'',
                it.marks?`marks=${JSON.stringify(it.marks)}`:'',
              ].filter(Boolean).join(' · ');
              return h('div',{key:`${it.at}-${idx}`,style:{padding:'3px 0',borderBottom:idx<shown.length-1?'1px dashed rgba(120,90,110,0.12)':'none',overflowWrap:'anywhere'}},
                h('span',{style:{color:'var(--yuyu-muted, #777)',marginRight:6}},fmtEntryTime(it.at)),
                h('span',{style:{color:lvColor,fontWeight:600,marginRight:6}},lv.toUpperCase()),
                h('span',{style:{fontWeight:600,marginRight:6}},`${it.module}.${it.stage}`),
                h('span',null,bits||'—'));
            })));
  };

  const Settings=props=>{
    const data=props.data,vision=data?.vision,health=data?.health,build=data?.build;
    // hooks 顺序严格保持为 draft, gateDraft, groupDraft, crossDraft, rotationDraft, catRaw
    const state=React.useState(null);
    const draft=state[0],setDraft=state[1];
    const draftVerRef=React.useRef(null);
    const patchDraft=next=>{
      if(draftVerRef.current===null&&Number.isSafeInteger(data?.configVersion))draftVerRef.current=data.configVersion;
      setDraft(next);
    };
    React.useEffect(()=>{
      if(!vision)return;
      setDraft(current=>current??{
        enabled:vision.enabled!==false,
        model:vision.model??'',
        maxPerTurn:vision.maxPerTurn??3,
        cacheMinutes:vision.cacheMinutes??10,
        screenshotChars:vision.screenshotChars??600
      });
    },[vision?.model,vision?.enabled]);

    const gate=data?.dispatcher?.groupChat??null;
    const sparseGroupCapture=data?.dispatcher?.sparseGroupCapture===true;
    const gateState=React.useState(null);
    const gateDraft=gateState[0],setGateDraft=gateState[1];
    const gateVerRef=React.useRef(null);
    const patchGate=next=>{
      if(gateVerRef.current===null&&Number.isSafeInteger(data?.configVersion))gateVerRef.current=data.configVersion;
      setGateDraft(next);
    };
    React.useEffect(()=>{
      if(!gate)return;
      setGateDraft(current=>current??{
        enabled:gate.enabled===true,
        freeChatChance:Math.round((gate.freeChatChance??0)*100),
        engagedMinutes:gate.engagedMinutes??3,
        cooldownSec:gate.cooldownSec??0,
        maxRepliesPerMinute:gate.maxRepliesPerMinute??3,
        maxRepliesPerTenMinutes:gate.maxRepliesPerTenMinutes??8,
        maxRepliesPerHour:gate.maxRepliesPerHour??40,
        quiet:gate.quiet===true,
        silentMinutes:gate.silentMinutes??10,
        masterAlwaysReply:gate.masterAlwaysReply!==false,
        requireAt:gate.requireAt!==false,
        questionMarkGuard:gate.questionMarkGuard!==false,
        coldReplyPer10Min:gate.coldReplyPer10Min??1,
        engagedQuota:gate.engagedQuota!==false,
        globalRepliesPerMinute:gate.globalRepliesPerMinute??30,
        maxBubbles:gate.maxBubbles??1,
        continuous:gate.continuous===true,
        wakeJudgeMode:(gate.wakeJudge?.mode??'rules')==='rules+model'?'rules+model':'rules',
        wakeJudgeMinChars:gate.wakeJudge?.minChars??4,
        wakeJudgeMaxChars:gate.wakeJudge?.maxChars??80,
        wakeJudgeMinIntervalSec:gate.wakeJudge?.minIntervalSec??120,
        wakeJudgeMaxPerHour:gate.wakeJudge?.maxPerHourPerChat??6
      });
    },[gate?.enabled,gate?.freeChatChance,gate?.maxRepliesPerHour,gate?.wakeJudge?.mode]);

    const groupMemory=data?.dispatcher?.groupMemory??data?.capabilities?.groupMemory??null;
    const groupState=React.useState(null);
    const groupDraft=groupState[0],setGroupDraft=groupState[1];
    const groupVerRef=React.useRef(null);
    const patchGroup=next=>{
      if(groupVerRef.current===null&&Number.isSafeInteger(data?.configVersion))groupVerRef.current=data.configVersion;
      setGroupDraft(next);
    };
    React.useEffect(()=>{
      if(!groupMemory)return;
      setGroupDraft(current=>current??{
        enabled:groupMemory.enabled===true,
        budgetChars:groupMemory.budgetChars??1600,
        mentionedTurns:groupMemory.mentionedTurns??12,
        activeTurns:groupMemory.activeTurns??6,
        mentionedRecallCharacters:groupMemory.mentionedRecallCharacters??0,
        recallCharacters:groupMemory.recallCharacters??240,
        dedupe:groupMemory.dedupe!==false
      });
    },[groupMemory?.enabled]);

    const crossTalk=data?.dispatcher?.crossTalk??null;
    const crossState=React.useState(null);
    const crossDraft=crossState[0],setCrossDraft=crossState[1];
    const crossVerRef=React.useRef(null);
    const patchCross=next=>{
      if(crossVerRef.current===null&&Number.isSafeInteger(data?.configVersion))crossVerRef.current=data.configVersion;
      setCrossDraft(next);
    };
    React.useEffect(()=>{
      if(!crossTalk)return;
      setCrossDraft(current=>current??{
        mode:crossTalk.mode??'all',
        messages:crossTalk.messages??4,
        chars:crossTalk.chars??60
      });
    },[crossTalk?.mode]);

    const rotation=data?.capabilities?.sessionRotation??data?.dispatcher?.sessionRotation??null;
    const rotationState=React.useState(()=>rotation?{
      enabled:rotation.enabled===true,
      maxTurns:rotation.maxTurns??20,
      maxChars:rotation.maxChars??40000,
      summaryEvery:rotation.summaryEvery??30
    }:null);
    const rotationDraft=rotationState[0],setRotationDraft=rotationState[1];
    const rotationVerRef=React.useRef(null);
    const patchRotation=next=>{
      if(rotationVerRef.current===null&&Number.isSafeInteger(data?.configVersion))rotationVerRef.current=data.configVersion;
      setRotationDraft(next);
    };
    React.useEffect(()=>{
      if(!rotation)return;
      rotationVerRef.current=null;
      setRotationDraft({
        enabled:rotation.enabled===true,
        maxTurns:rotation.maxTurns??20,
        maxChars:rotation.maxChars??40000,
        summaryEvery:rotation.summaryEvery??30
      });
    },[rotation?.enabled,rotation?.maxTurns,rotation?.maxChars,rotation?.summaryEvery]);

    const [catRaw,setCat]=React.useState('models');
    const cat=['models','wechat-wizard','chat','memory','hardware','media','system'].includes(catRaw)?catRaw:'models';

    const jump=id=>{try{document.getElementById(id)?.scrollIntoView?.({behavior:'smooth',block:'start'});}catch{}};
    const jumpSection=id=>{
      if(id==='yuyu-sec-model-center')setCat('models');
      else if(id==='yuyu-sec-wechat-wizard')setCat('wechat-wizard');
      else if(id==='yuyu-sec-low-power')setCat('hardware');
      else if(id==='yuyu-sec-gate')setCat('chat');
      else if(id==='yuyu-sec-memory')setCat('memory');
      else if(id==='yuyu-sec-vision'||id==='yuyu-sec-public-read')setCat('media');
      else if(id==='yuyu-sec-system')setCat('system');
      setTimeout(()=>jump(id),30);
    };
    React.useEffect(()=>{
      const pending=props.pendingSectionRef?.current;
      if(pending){
        props.pendingSectionRef.current='';
        jumpSection(pending);
      }
    },[props.pendingSectionRef]);

    const visionStats=vision?.stats
      ?h('p',{className:'yuyu-muted',style:{margin:'0 0 10px'}},
          '本进程调用 ',vision.stats.calls??0,' 次，成功 ',vision.stats.ok??0,' 次',
          vision.stats.failed>0?'，失败 '+vision.stats.failed+' 次（'+(visionError(vision.stats.lastError)??'')+'）':'',
          vision.stats.lastMs!=null?'，最近一次 '+(Math.round(vision.stats.lastMs/100)/10)+' 秒':'')
      :null;

    const visionForm=vision&&draft
      ?h('form',{onSubmit:async e=>{
          e.preventDefault();
          const ok=await props.onSaveVision({
            enabled:draft.enabled,
            model:draft.model.trim(),
            maxPerTurn:Number(draft.maxPerTurn),
            cacheMinutes:Number(draft.cacheMinutes),
            screenshotChars:Number(draft.screenshotChars)
          },draftVerRef.current);
          if(ok)draftVerRef.current=null;
        }},
          h('div',{className:'yuyu-setting-list'},
            h(SwitchRow,{checked:draft.enabled,onChange:v=>patchDraft({...draft,enabled:v}),label:'启用识图'})),
          h('div',{className:'yuyu-row',style:{marginTop:8}},
            h('label',{className:'yuyu-num-field',style:{flex:'1 1 260px'}},
              h('span',null,'模型'),
              h('input',{className:'yuyu-input',value:draft.model,onChange:e=>patchDraft({...draft,model:e.target.value}),maxLength:80,style:{width:190}}))),
          h('div',{className:'yuyu-num-grid'},
            h(NumField,{label:'每回合最多',min:1,max:10,value:draft.maxPerTurn,onChange:v=>patchDraft({...draft,maxPerTurn:v}),unit:'张'}),
            h(NumField,{label:'缓存',min:0,max:1440,value:draft.cacheMinutes,onChange:v=>patchDraft({...draft,cacheMinutes:v}),unit:'分钟'}),
            h(NumField,{label:'转写上限',min:200,max:2000,step:50,value:draft.screenshotChars,onChange:v=>patchDraft({...draft,screenshotChars:v}),unit:'字',width:78})),
          h('div',{className:'yuyu-form-footer'},
            h('button',{className:'yuyu-btn','data-primary':true,type:'submit',disabled:!!props.busy},h(Icon,{name:'check',size:14}),props.busy?'正在保存…':'保存识图设置'),
            h('span',{className:'yuyu-muted'},'保存会重启一次微信连接（约 2 秒）。')))
      :null;

    const abilityItems=[
      ['人设资产',data?.version?((data?.migration?.memoryBackend==='native'?'原生（':'v3（')+data.version+'）'):'—'],
      ['已加载构建',build?.loaded?.version??'—'],
      ['磁盘构建',build?.disk?.version??'—'],
      ['文字收发','已启用'],
      ['群聊回应',!(data?.peers??[]).some(p=>p.chatType==='group'&&p.replying!==false)?'未启用'
        :(gate?.enabled?'已启用（真实 @ + 概率接话）':'已启用（只认真实 @）')],
      ['图片识别',!build?.media?'尚未接入':(!build.media.enabled?'未启用':(build.media.keyReady?'已启用':'缺少图片密钥'))],
      ['语音合成','尚未接入']
    ];

    const gateForm=(gate&&gateDraft)
      ?h('form',{onSubmit:async e=>{
          e.preventDefault();
          const ok=await props.onSaveGroupChat({
            enabled:gateDraft.enabled,
            freeChatChance:Number(gateDraft.freeChatChance)/100,
            engagedMinutes:Number(gateDraft.engagedMinutes),
            cooldownSec:Number(gateDraft.cooldownSec),
            maxRepliesPerMinute:Number(gateDraft.maxRepliesPerMinute),
            maxRepliesPerTenMinutes:Number(gateDraft.maxRepliesPerTenMinutes),
            maxRepliesPerHour:Number(gateDraft.maxRepliesPerHour),
            quiet:gateDraft.quiet,
            silentMinutes:Number(gateDraft.silentMinutes),
            masterAlwaysReply:gateDraft.masterAlwaysReply,
            requireAt:gateDraft.requireAt,
            questionMarkGuard:gateDraft.questionMarkGuard,
            coldReplyPer10Min:Number(gateDraft.coldReplyPer10Min),
            engagedQuota:gateDraft.engagedQuota,
            globalRepliesPerMinute:Number(gateDraft.globalRepliesPerMinute),
            maxBubbles:Number(gateDraft.maxBubbles),
            continuous:gateDraft.continuous,
            ...(!sparseGroupCapture?{wakeJudge:{
              mode:gateDraft.wakeJudgeMode,
              minChars:Number(gateDraft.wakeJudgeMinChars),
              maxChars:Number(gateDraft.wakeJudgeMaxChars),
              minIntervalSec:Number(gateDraft.wakeJudgeMinIntervalSec),
              maxPerHourPerChat:Number(gateDraft.wakeJudgeMaxPerHour)
            }}:{})
          },gateVerRef.current);
          if(ok)gateVerRef.current=null;
        }},
          h('div',{className:'yuyu-setting-list'},
            h(SwitchRow,{checked:gateDraft.enabled,onChange:v=>patchGate({...gateDraft,enabled:v}),label:'启用群聊接话（关掉后只有真实 @ 才回，行为和以前完全一样）'}),
            h(SwitchRow,{checked:gateDraft.continuous,onChange:v=>patchGate({...gateDraft,continuous:v}),label:'连续观察已开启回应的常规群'}),
            h(SwitchRow,{checked:gateDraft.quiet,onChange:v=>patchGate({...gateDraft,quiet:v}),label:'群静默（只回 @）'}),
            !sparseGroupCapture&&h(SwitchRow,{checked:gateDraft.masterAlwaysReply,onChange:v=>patchGate({...gateDraft,masterAlwaysReply:v}),label:'主人永远回（主人的私聊账号在群里发言时绕过闸门）'}),
            !sparseGroupCapture&&h(SwitchRow,{checked:gateDraft.requireAt,onChange:v=>patchGate({...gateDraft,requireAt:v}),label:'必须 @ 才算叫她（关掉后叫名字也会接）'}),
            h(SwitchRow,{checked:gateDraft.questionMarkGuard,onChange:v=>patchGate({...gateDraft,questionMarkGuard:v}),label:'单发「？」不接（正在聊或 90 秒内刚说完除外）'}),
            !sparseGroupCapture&&h(SwitchRow,{checked:gateDraft.engagedQuota,onChange:v=>patchGate({...gateDraft,engagedQuota:v}),label:'续聊也受配额限制'})),
          h('div',{className:'yuyu-num-grid'},
            h(NumField,{label:'主动接话概率',min:0,max:100,step:1,value:gateDraft.freeChatChance,onChange:v=>patchGate({...gateDraft,freeChatChance:v}),unit:'%'}),
            h(NumField,{label:'互动窗口',min:1,max:120,value:gateDraft.engagedMinutes,onChange:v=>patchGate({...gateDraft,engagedMinutes:v}),unit:'分钟'}),
            h(NumField,{label:'两次主动接话至少隔',min:0,max:3600,value:gateDraft.cooldownSec,onChange:v=>patchGate({...gateDraft,cooldownSec:v}),unit:'秒'}),
            h(NumField,{label:'每分钟最多',min:0,max:100,value:gateDraft.maxRepliesPerMinute,onChange:v=>patchGate({...gateDraft,maxRepliesPerMinute:v}),unit:'条'}),
            h(NumField,{label:'十分钟',min:0,max:1000,value:gateDraft.maxRepliesPerTenMinutes,onChange:v=>patchGate({...gateDraft,maxRepliesPerTenMinutes:v}),unit:'条'}),
            h(NumField,{label:'每小时',min:0,max:5000,value:gateDraft.maxRepliesPerHour,onChange:v=>patchGate({...gateDraft,maxRepliesPerHour:v}),unit:'条'}),
            h(NumField,{label:'被说「别说了」后静默',min:0,max:120,value:gateDraft.silentMinutes,onChange:v=>patchGate({...gateDraft,silentMinutes:v}),unit:'分钟'}),
            h(NumField,{label:'主动接话十分钟最多',min:0,max:100,value:gateDraft.coldReplyPer10Min,onChange:v=>patchGate({...gateDraft,coldReplyPer10Min:v}),unit:'条'}),
            h(NumField,{label:'全局每分钟最多',min:0,max:1000,value:gateDraft.globalRepliesPerMinute,onChange:v=>patchGate({...gateDraft,globalRepliesPerMinute:v}),unit:'条'}),
            h(NumField,{label:'一次回复最多气泡',min:1,max:3,value:gateDraft.maxBubbles,onChange:v=>patchGate({...gateDraft,maxBubbles:v}),unit:'个'})),
          h('p',{className:'yuyu-muted',style:{margin:'8px 0 0'}},'概率设成 0 就不会主动插话；配额填 0 表示不限。被真实 @ 时一律回，不受配额和概率限制；静默只压闲聊，@ 照回；长回复按段落或完整句子拆分。'),
          !sparseGroupCapture&&h('hr',{className:'yuyu-hr'}),
          !sparseGroupCapture&&h('div',{className:'yuyu-row'},
            h('label',{className:'yuyu-num-field',style:{flex:'1 1 280px'}},
              h('span',null,'接话判断'),
              h('select',{className:'yuyu-input',value:gateDraft.wakeJudgeMode,onChange:e=>patchGate({...gateDraft,wakeJudgeMode:e.target.value})},
                h('option',{value:'rules'},'只看规则（提到第三人就不接）'),
                h('option',{value:'rules+model'},'规则粗筛 + 模型判断（更像真人）')))),
          h('p',{className:'yuyu-muted',style:{margin:'8px 0 0'}},gateDraft.continuous?'群聊现场保留最近 100 条，接话时附带最多 12 条新消息和 4 条前文；可按需翻阅。参与后按互动窗口继续观察。':sparseGroupCapture?'抽中或被原生 @ 时才读取群消息正文。':'选「规则 + 模型」时：规则先筛掉 @、拍一拍、在点名别人这些确定的；剩下拿不准的才问一次模型，问不出来就当不接。'),
          !sparseGroupCapture&&h('div',{className:'yuyu-num-grid'},
            h('label',{className:'yuyu-num-field'},
              h('span',null,'模型只看字数'),
              h('span',{className:'yuyu-num-ctrl'},
                h('input',{className:'yuyu-input',type:'number',min:1,max:50,value:gateDraft.wakeJudgeMinChars,onChange:e=>patchGate({...gateDraft,wakeJudgeMinChars:e.target.value}),style:{width:54}}),
                h('span',{className:'yuyu-unit'},'—'),
                h('input',{className:'yuyu-input',type:'number',min:2,max:300,value:gateDraft.wakeJudgeMaxChars,onChange:e=>patchGate({...gateDraft,wakeJudgeMaxChars:e.target.value}),style:{width:58}}),
                h('span',{className:'yuyu-unit'},'字'))),
            h(NumField,{label:'同一个群至少隔',min:0,max:3600,value:gateDraft.wakeJudgeMinIntervalSec,onChange:v=>patchGate({...gateDraft,wakeJudgeMinIntervalSec:v}),unit:'秒才再问'}),
            h(NumField,{label:'每小时最多问',min:0,max:100,value:gateDraft.wakeJudgeMaxPerHour,onChange:v=>patchGate({...gateDraft,wakeJudgeMaxPerHour:v}),unit:'次'})),
          h('div',{className:'yuyu-form-footer'},
            h('button',{className:'yuyu-btn','data-primary':true,type:'submit',disabled:!!props.busy},h(Icon,{name:'check',size:14}),props.busy?'正在保存…':'保存群聊设置'),
            h('span',{className:'yuyu-muted'},'保存会重启一次微信连接（约 2 秒）。')))
      :null;

    const groupForm=gate?.continuous
      ?h('p',{className:'yuyu-muted',style:{margin:0}},'连续群聊使用最近 100 条消息窗口，每次附带最多 12 条新消息和 4 条前文，总预算约 6000 字。互动观察时长在「对话与群聊 → 互动窗口」设置。')
      :(groupMemory&&groupDraft)
      ?h('form',{onSubmit:async e=>{
          e.preventDefault();
          const ok=await props.onSaveGroupContext({
            memoryGroupEnabled:groupDraft.enabled,
            groupContextBudgetChars:Number(groupDraft.budgetChars),
            memoryGroupMentionedContextTurns:Number(groupDraft.mentionedTurns),
            memoryGroupActiveContextTurns:Number(groupDraft.activeTurns),
            memoryGroupMentionedRecallCharacters:Number(groupDraft.mentionedRecallCharacters),
            memoryGroupRecallCharacters:Number(groupDraft.recallCharacters),
            memoryGroupDedupeContext:groupDraft.dedupe
          },groupVerRef.current);
          if(ok)groupVerRef.current=null;
        }},
          h('div',{className:'yuyu-setting-list'},
            h(SwitchRow,{checked:groupDraft.enabled,onChange:v=>patchGroup({...groupDraft,enabled:v}),label:'启用群记忆（在群里读取本群事实）'}),
            h(SwitchRow,{checked:groupDraft.dedupe,onChange:v=>patchGroup({...groupDraft,dedupe:v}),label:'上下文按行去重'})),
          h('div',{className:'yuyu-num-grid'},
            h(NumField,{label:'整段上下文总预算',min:200,max:2000,step:50,value:groupDraft.budgetChars,onChange:v=>patchGroup({...groupDraft,budgetChars:v}),unit:'字',width:78}),
            h(NumField,{label:'被 @ 时带最近',min:0,max:sparseGroupCapture?4:30,value:groupDraft.mentionedTurns,onChange:v=>patchGroup({...groupDraft,mentionedTurns:v}),unit:'条群聊'}),
            h(NumField,{label:'被 @ 时带最近记忆',min:0,max:1200,step:20,value:groupDraft.mentionedRecallCharacters,onChange:v=>patchGroup({...groupDraft,mentionedRecallCharacters:v}),unit:'字',width:72}),
            h(NumField,{label:'主动接话带',min:0,max:sparseGroupCapture?3:30,value:groupDraft.activeTurns,onChange:v=>patchGroup({...groupDraft,activeTurns:v}),unit:'条群聊'}),
            h(NumField,{label:'主动接话带最近记忆',min:0,max:1200,step:20,value:groupDraft.recallCharacters,onChange:v=>patchGroup({...groupDraft,recallCharacters:v}),unit:'字',width:72})),
          h('p',{className:'yuyu-muted',style:{margin:'8px 0 0'}},'「最近群聊」和「刚才在聊」现在是同一条路径：已经进过本群会话的消息不会重复再喂一遍。条数填 0 = 完全不带群上下文（行为和以前一样）。'),
          h('div',{className:'yuyu-form-footer'},
            h('button',{className:'yuyu-btn','data-primary':true,type:'submit',disabled:!!props.busy},h(Icon,{name:'check',size:14}),props.busy?'正在保存…':'保存群上下文设置'),
            h('span',{className:'yuyu-muted'},'保存会重启一次微信连接（约 2 秒）。')))
      :null;

    const crossForm=(crossTalk&&crossDraft)
      ?h('form',{onSubmit:async e=>{
          e.preventDefault();
          const ok=await props.onSaveCrossTalk({
            mode:crossDraft.mode,
            messages:Number(crossDraft.messages),
            chars:Number(crossDraft.chars)
          },crossVerRef.current);
          if(ok)crossVerRef.current=null;
        }},
          h('div',{className:'yuyu-row'},
            h('label',{className:'yuyu-num-field',style:{flex:'1 1 260px'}},
              h('span',null,'可见范围'),
              h('select',{className:'yuyu-input',value:crossDraft.mode,onChange:e=>patchCross({...crossDraft,mode:e.target.value})},
                h('option',{value:'off'},'完全不看别的聊天'),
                h('option',{value:'private-sees-groups'},'只有私聊能看群聊'),
                h('option',{value:'all'},'都能看（群之间也互相看）')))),
          h('div',{className:'yuyu-num-grid'},
            h(NumField,{label:'最多带',min:1,max:8,value:crossDraft.messages,onChange:v=>patchCross({...crossDraft,messages:v}),unit:'条'}),
            h(NumField,{label:'每条截断',min:30,max:200,step:10,value:crossDraft.chars,onChange:v=>patchCross({...crossDraft,chars:v}),unit:'字',width:72})),
          h('p',{className:'yuyu-muted',style:{margin:'8px 0 0'}},'只当背景，不会写进任何聊天的记忆。'),
          h('div',{className:'yuyu-form-footer'},
            h('button',{className:'yuyu-btn','data-primary':true,type:'submit',disabled:!!props.busy},h(Icon,{name:'check',size:14}),props.busy?'正在保存…':'保存跨会话设置'),
            h('span',{className:'yuyu-muted'},'保存会重启一次微信连接（约 2 秒）。')))
      :null;

    const rotationForm=(rotation&&rotationDraft)
      ?h('form',{onSubmit:async e=>{
          e.preventDefault();
          const ok=await props.onSaveSessionRotation({
            enabled:rotationDraft.enabled,
            maxTurns:Number(rotationDraft.maxTurns),
            maxChars:Number(rotationDraft.maxChars),
            summaryEvery:Number(rotationDraft.summaryEvery)
          },rotationVerRef.current);
          if(ok)rotationVerRef.current=null;
        }},
          h('div',{className:'yuyu-setting-list'},
            h(SwitchRow,{checked:rotationDraft.enabled,onChange:v=>patchRotation({...rotationDraft,enabled:v}),label:'启用会话轮转（自动换新会话并继承当前模型）'})),
          h('div',{className:'yuyu-num-grid'},
            h(NumField,{label:'超过轮数',min:1,max:200,value:rotationDraft.maxTurns,onChange:v=>patchRotation({...rotationDraft,maxTurns:v}),unit:'轮换新会话'}),
            h(NumField,{label:'或超过字数',min:1000,max:400000,step:1000,value:rotationDraft.maxChars,onChange:v=>patchRotation({...rotationDraft,maxChars:v}),unit:'字',width:88}),
            h(NumField,{label:'滚动摘要间隔',min:1,max:200,value:rotationDraft.summaryEvery,onChange:v=>patchRotation({...rotationDraft,summaryEvery:v}),unit:'条消息'})),
          h('p',{className:'yuyu-muted',style:{margin:'8px 0 0'}},'达到上限后自动开启干净新会话，防止单轮输入 Token 线性飙升；新会话会自动继承该聊天所选模型，旧会话保留不删除。'),
          (data?.rollingSummary?.skipped!==false&&(data?.rollingSummary?.reason||data?.memoryEnabled||!rotationDraft.enabled))
            ?h('p',{className:'yuyu-muted',style:{margin:'6px 0 0'}},
                '滚动摘要当前已跳过：',
                data?.rollingSummary?.reason||(data?.memoryEnabled
                  ?'当前启用长期记忆边界（由核心记忆与会话轮转管理上下文，跳过旧版滚动摘要）'
                  :'未开启会话轮转，跳过滚动摘要'))
            :null,
          h('div',{className:'yuyu-form-footer'},
            h('button',{className:'yuyu-btn','data-primary':true,type:'submit',disabled:!!props.busy},h(Icon,{name:'check',size:14}),props.busy?'正在保存…':'保存会话轮转'),
            h('button',{className:'yuyu-btn',type:'button',disabled:!!props.busy,
              onClick:()=>patchRotation({enabled:true,maxTurns:20,maxChars:40000,summaryEvery:30})},
              '填入推荐值（20轮/4万字）'),
            h('span',{className:'yuyu-muted'},'保存会重启一次微信连接（约 2 秒）。')))
      :null;

    const growthCap=data?.capabilities?.memoryGrowth??null;
    const growthEnabledVal=growthCap?growthCap.enabled!==false:(data?.growthEnabled!==false);
    const growthToolsVal=growthCap?growthCap.toolsEnabled===true:(data?.growthToolsEnabled===true);
    const growthCard=growthCap||typeof data?.growthEnabled==='boolean'
      ?h(Card,{title:'成长系统与省 Token',icon:'sparkle',right:h(Tag,{tone:growthToolsVal?'warn':'ok'},growthToolsVal?'实时写入已开':'轻量省 Token')},
          h('div',{className:'yuyu-setting-list'},
            h(SwitchRow,{checked:growthEnabledVal,disabled:Boolean(props.busy),
              onChange:v=>{if(!props.busy)void props.onSaveMemoryGrowth?.({memoryGrowthEnabled:v});},
              label:'后台性格演化与高光语感',
              hint:'保持开启可继续在后台提炼羽羽的性格习惯与高光回复，并保留已有成长档案的背景注入。'}),
            h(SwitchRow,{checked:growthToolsVal,disabled:Boolean(props.busy)||!growthEnabledVal,
              onChange:v=>{if(!props.busy)void props.onSaveMemoryGrowth?.({memoryGrowthToolsEnabled:v});},
              label:'聊天期实时成长写入工具（默认关闭以省 Token）',
              hint:'关闭后每轮不再注入 yuyu_growth_observe / boundary / group_relation 工具定义与长规则，可省约 1,000+ 输入 Token/轮并减少额外工具往返；切换后重启 DSH 或新建会话生效。'})))
      :null;

    const healthItems=[
      ['状态检查于',fmtTime(health?.at)],
      ['最近成功读取',health?.lastReadOkAt?fmtTime(health.lastReadOkAt)+'（'+fmtAgo(health.lastReadOkAgeSec)+'）':'还没有成功过'],
      ['连续失败',(health?.consecutiveReadFailures??0)+' 次'],
      ['读取尝试',(health?.readAttempts??'—')+' 次'],
      ['transport',build?.transportMatches?'与 worker 一致':'与 worker 不一致或未握手']
    ];

    const backupLine=props.backupFolder
      ?h('p',{className:'yuyu-muted',role:'status',style:{overflowWrap:'anywhere',marginTop:8,marginBottom:0}},'已保存到 ',props.backupFolder)
      :null;

    const categories=[
      ['models','模型中心','sparkle'],
      ['wechat-wizard','微信一键接入','wechat'],
      ['chat','对话与群聊','wechat'],
      ['memory','记忆与上下文','shield'],
      ['hardware','低功耗与显示','moon'],
      ['media','识图与联网','eye'],
      ['system','诊断与备份','activity'],
    ];

    const hasWechat=data?.hasWechatConfig??Boolean((data?.peers?.length??0)>0||(data?.state&&data.state!=='unconfigured'));
    const wechatNeedCard=(title,desc)=>h(Card,{title,icon:'wechat',right:h('button',{type:'button',className:'yuyu-btn','data-size':'sm','data-primary':true,onClick:()=>setCat('wechat-wizard')},'前往微信一键接入 →')},
      h('p',{className:'yuyu-muted',style:{margin:0}},desc||'此设置仅用于微信桥接；完成「微信一键接入」3 步向导后即可配置。不接微信完全不影响 DSH 日常聊天与原生记忆。'));

    // 7 个分类面板保持挂载并用 data-active 切换可见性，保护未保存草稿与跨卡 configVersion 冲突校验
    return h('div',{className:'yuyu-pane yuyu-settings-layout'},
      h('nav',{className:'yuyu-settings-rail','aria-label':'设置分类导航'},
        ...categories.map(([id,label,iconName])=>h('button',{key:id,type:'button',className:'yuyu-rail-btn','aria-current':cat===id?'true':undefined,onClick:()=>setCat(id)},
          h(Icon,{name:iconName,size:15}),label))),
      h('div',{style:{minWidth:0}},
        h('div',{className:'yuyu-set-pane','data-active':cat==='models'?'true':'false'},
          h(ModelCenterPanel,{data,onOpenSessions:props.onOpenSessions,onJumpSection:jumpSection,onRefresh:props.onRefresh})),
        h('div',{className:'yuyu-set-pane','data-active':cat==='wechat-wizard'?'true':'false'},
          h(WechatWizardPanel,{data,onRefresh:props.onRefresh})),
        h('div',{className:'yuyu-set-pane','data-active':cat==='chat'?'true':'false',id:'yuyu-sec-gate'},
          hasWechat
            ?[h(Card,{key:'gate',title:'群聊接话',icon:'wechat'},gateForm),
              h(NaturalChatCard,{key:'nat',data,busy:props.busy,onSave:props.onSaveNaturalChat}),
              h(GroupObserverCard,{key:'obs',data,busy:props.observerBusy,onSave:props.onSaveGroupObserver})]
            :wechatNeedCard('微信对话与群聊策略','当前尚未接入微信。完成 3 步「微信一键接入」后，可在此细调群聊接话频率、自然节奏与旁观总结。')),
        h('div',{className:'yuyu-set-pane','data-active':cat==='memory'?'true':'false',id:'yuyu-sec-memory'},
          hasWechat
            ?[h(MemorySharingCard,{key:'share',data,busy:props.busy,onSave:props.onSaveMemorySharing,onInspectSession:props.onInspectSession}),
              growthCard,
              rotationForm&&h(Card,{key:'rot',title:'会话轮转',icon:'refresh',right:h(Tag,{tone:rotation?.enabled?'ok':'idle'},rotation?.enabled?'已开启':'未开启')},rotationForm),
              typeof data?.capabilities?.moodEnabled==='boolean'&&h(Card,{key:'mood',title:'事件心境',icon:'feather'},
                h(SwitchRow,{checked:data.capabilities.moodEnabled,onChange:v=>{if(!props.busy)void props.onSaveGroupChat({moodEnabled:v});},
                  label:'按真实互动调整语气',disabled:Boolean(props.busy)})),
              h(Card,{key:'grp',title:'群上下文',icon:'sessions'},groupForm),
              h(Card,{key:'cross',title:'跨会话',icon:'users'},crossForm)]
            :[wechatNeedCard('微信记忆边界与跨会话上下文','纯 DSH 日常聊天已默认开启原生记忆与词法召回。接入微信后，可在此配置跨群共享范围、群上下文与会话轮转。')]),
        h('div',{className:'yuyu-set-pane','data-active':cat==='hardware'?'true':'false'},
          h('div',{id:'yuyu-sec-low-power'},
            h(LowPowerSettingsCard,{data,busy:props.lowPowerBusy,onLowPowerAction:props.onLowPowerAction,onSaveLowPower:props.onSaveLowPower}))),
        h('div',{className:'yuyu-set-pane','data-active':cat==='media'?'true':'false'},
          h('div',{id:'yuyu-sec-vision'},
            hasWechat
              ?h(Card,{title:'识图',icon:'eye',right:h('button',{type:'button',className:'yuyu-btn','data-size':'sm',onClick:()=>jumpSection('yuyu-sec-model-center')},'在模型中心配置密钥与连通测试 →')},visionStats,visionForm)
              :h(Card,{title:'识图模型配置',icon:'eye',right:h('button',{type:'button',className:'yuyu-btn','data-size':'sm','data-primary':true,onClick:()=>jumpSection('yuyu-sec-model-center')},'前往模型中心配置 →')},
                h('p',{className:'yuyu-muted',style:{margin:0}},'无需接入微信也可在「模型中心」直接配置 DSH 多模态识图模型并测试连通。'))),
          h('div',{id:'yuyu-sec-public-read'},
            hasWechat
              ?h(PublicReadCard,{capability:'webSearch',data,busy:props.publicReadBusy,onSaveCapability:props.onSaveCapability})
              :wechatNeedCard('微信联网搜索与网页阅读','接入微信后，可在此控制微信聊天中的联网搜索与网页正文阅读权限。'))),
        h('div',{className:'yuyu-set-pane','data-active':cat==='system'?'true':'false',id:'yuyu-sec-system'},
          h('div',{className:'yuyu-grid-2'},
            h(Card,{title:'人设与能力',icon:'core'},h(KV,{items:abilityItems})),
            h(Card,{title:'健康与构建',icon:'activity'},h(KV,{items:healthItems}))),
          h(DiagLogCard,{data}),
          h(Card,{title:'备份',icon:'download'},
            h('p',{className:'yuyu-muted',style:{margin:'0 0 10px'}},hasWechat?'备份会先暂停微信连接，完成后需手动在「总览」页点击「恢复微信」。':'一键热备原生记忆库、人物手帐、双本日记与人设快照到本地目录（无需微信即可使用）。'),
            h('button',{className:'yuyu-btn','data-tone':hasWechat?'danger':undefined,'data-primary':!hasWechat,disabled:!!props.busy,onClick:()=>props.onAction('backup')},h(Icon,{name:'download',size:14}),hasWechat?'暂停并备份':'立即本地备份'),
            backupLine))));
  };

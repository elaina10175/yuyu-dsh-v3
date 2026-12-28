  // ---------------------------------------------------------------- 分区 1：总览（精简工作台）
  const Overview=props=>{
    const data=props.data;
    const [traceIdxRaw,setTraceIdx]=React.useState(0);
    const state=data?.state??'';
    const isBlocked=typeof state==='string'&&state.startsWith('blocked');
    const isDeferred=typeof state==='string'&&state.startsWith('deferred:');
    const running=['ready','starting','loading-ui','chat-unavailable','source-unavailable','queue-capacity','storage-capacity'].includes(state)||isBlocked||isDeferred;
    const paused=['stopped','worker-stopped'].includes(state);
    const failedStart=['worker-start-failed','worker-start-timeout','dispatcher-error'].includes(state);
    const unconfigured=state==='disabled'&&!(data?.peers?.length>0);
    const health=data?.health,build=data?.build,backlog=health?.backlog;
    const ownerConflict=data?.ownerConflict===true||data?.proactive?.ownerConflict===true;
    const liveProblem=problemLive(data);
    const liveHardProblem=liveProblem&&data?.lastProblem?.code!=='deferred:draft-busy';
    const tone=state==='ready'&&!ownerConflict&&!liveProblem?'ok':(failedStart||ownerConflict||isBlocked||liveHardProblem?'err':(isDeferred||liveProblem||['chat-unavailable','source-unavailable','queue-capacity','storage-capacity'].includes(state)?'warn':(paused||state==='disabled'?'idle':'warn')));
    const actionKind=running?'pause':(paused||failedStart||(state==='disabled'&&!unconfigured)?'resume':null);

    const peers=data?.peers??[];
    const registry=data?.dispatcher?.registry??null;
    const replyingPeers=peers.filter(p=>p.replying!==false);
    const replyingCount=replyingPeers.length;
    const traces=Array.isArray(data?.deliveryTraces)?data.deliveryTraces:[];
    const traceIdx=Number.isInteger(traceIdxRaw)&&traceIdxRaw>=0&&traceIdxRaw<traces.length?traceIdxRaw:0;
    const recent=(data?.deliveries??[]).slice(0,5);
    const unknownCount=Math.max(
      (data?.deliveries??[]).filter(row=>Array.isArray(row.outbound)&&row.outbound.includes('unknown')).length,
      traces.filter(tr=>tr?.category==='unknown').length,
    );
    const pendingReminders=Array.isArray(data?.proactive?.reminders?.pending)?data.proactive.reminders.pending:[];
    const nextReminder=pendingReminders[0]??null;
    const primaryModelPeer=replyingPeers.find(p=>p.modelSelection?.model)??peers.find(p=>p.modelSelection?.model)??null;
    const chatModelLabel=primaryModelPeer?.modelSelection?.model
      ?`${primaryModelPeer.modelSelection.provider?`${primaryModelPeer.modelSelection.provider} / `:''}${primaryModelPeer.modelSelection.model}${primaryModelPeer.modelSelection.reasoningEffort?` · ${primaryModelPeer.modelSelection.reasoningEffort}`:''}`
      :'跟随 DSH 默认模型';
    const biliRetryPending=Boolean(data?.bili?.interests?.retryPending||data?.bili?.alignments?.retryPending);

    const readinessAnswer=(()=>{
      if(ownerConflict)return{label:'主人身份冲突，已锁定高权限回复',tone:'err',detail:'检测到多个主人标记或身份冲突，主动触达与高权限记忆读写已降级保护，请前往会话与对齐设置核对。'};
      if(isBlocked)return{label:'运行受阻（部分发送已拦截）',tone:'err',detail:problemText(state)||'微信界面或发送前提未通过安全核对，可点击暂停或查看需要处理提示。'};
      if(isDeferred)return{label:'运行中 · 等待输入框草稿清空',tone:'warn',detail:'检测到有会话输入框存在草稿，其他聊天正常收发，草稿清空或发出后将自动补发。'};
      if(failedStart)return{label:`暂不能回（${runtimeStates[state]??'启动或派发异常'}）`,tone:'err',detail:problemText(state)||'微信连接或会话派发异常中断，可点击右侧重试恢复。'};
      if(unconfigured)return{label:'DSH 聊天可用 · 微信未接入（可选）',tone:'ok',detail:'当前可在 DSH 中直接选择「日常聊天」对话并使用原生记忆；尚未完成私聊配置，如需微信自动回复可点击右侧完成 3 步向导。'};
      if(paused||state==='disabled')return{label:'暂不能回（当前已暂停）',tone:'idle',detail:'微信连接处于暂停状态，恢复后会继续接收消息并按会话规则回复。'};
      if(state==='storage-capacity')return{label:'本地传输缓存达到上限（暂缓新采集）',tone:'warn',detail:'本地传输缓存已接近或达到 256 MiB 上限，系统将优先排空待发积压后再恢复采集。'};
      if(state==='queue-capacity')return{label:'入站等待队列达到上限（优先消化积压）',tone:'warn',detail:'待处理队列已满，暂缓接收新消息，待当前积压消化后自动恢复。'};
      if(state==='source-unavailable')return{label:'读取微信库暂受阻（正在自动重试）',tone:'warn',detail:'当前无法读取微信本地消息数据库，系统正在等待下一轮自动重试恢复。'};
      if(state==='chat-unavailable'||(health?.chatsFailing??0)>0)return{label:`部分会话暂不可用（约 ${health?.chatsFailing??1} 个停收）`,tone:'warn',detail:'受影响聊天读取异常；未受影响的其余授权聊天仍可正常回复。'};
      if(state==='starting'||state==='loading-ui')return{label:'正在启动微信连接',tone:'info',detail:'连接就绪后立即开始接收并按规则回复。'};
      if(replyingCount===0)return{label:'已连接 · 当前仅记录不回应',tone:'warn',detail:'已登记聊天均设为不回应，可在会话页逐条打开回复开关。'};
      return{label:`可以正常回复（${replyingCount} 个聊天开启回应）`,tone:'ok',detail:'微信消息接收与回复链路就绪。'};
    })();

    const recoveryActions=[];
    if(failedStart)recoveryActions.push(h('button',{key:'retry-conn',className:'yuyu-btn','data-primary':true,type:'button',disabled:!!props.busy,onClick:()=>props.onAction('resume')},h(Icon,{name:'reset',size:13}),'重试恢复连接'));
    else if(paused||(state==='disabled'&&!unconfigured))recoveryActions.push(h('button',{key:'resume-wx',className:'yuyu-btn','data-primary':true,type:'button',disabled:!!props.busy,onClick:()=>props.onAction('resume')},h(Icon,{name:'play',size:13}),'恢复微信'));
    if(unconfigured)recoveryActions.push(h('button',{key:'go-setup',className:'yuyu-btn','data-primary':true,type:'button',onClick:()=>(props.onOpenWechatWizard||props.onOpenSettings)?.()},h(Icon,{name:'wechat',size:13}),'前往完成配置（微信一键接入向导）'));
    if(props.onOpenModelCenter)recoveryActions.push(h('button',{key:'go-models',className:'yuyu-btn',type:'button',onClick:()=>props.onOpenModelCenter?.()},h(Icon,{name:'sparkle',size:13}),'模型中心'));
    if(ownerConflict||state==='chat-unavailable'||(health?.chatsFailing??0)>0)recoveryActions.push(h('button',{key:'go-sess',className:'yuyu-btn',type:'button',onClick:()=>props.onOpenSessions?.()},h(Icon,{name:'sessions',size:13}),ownerConflict?'核对主人绑定':'查看会话状态'));
    if(biliRetryPending)recoveryActions.push(h('button',{key:'retry-bili',className:'yuyu-btn',type:'button',disabled:!!props.busy,onClick:()=>props.onRetryBiliSync?.()},h(Icon,{name:'refresh',size:13}),'重试 B 站同步'));

    const botName=botNameOf(data);
    const showCoopanion=hasCoopanionExt(data);
    const readinessCard=h(Card,{title:`${botName}现在能不能回消息`,icon:'wechat',
      right:h('div',{className:'yuyu-row'},h(Tag,{tone:readinessAnswer.tone},readinessAnswer.label),...recoveryActions)},
      h('p',{className:'yuyu-muted',style:{margin:0}},readinessAnswer.detail),
      biliRetryPending?h('div',{className:'yuyu-warn yuyu-banner',role:'status',style:{marginTop:8,marginBottom:0}},
        h(Icon,{name:'alert',size:14}),
        h('span',null,'B 站兴趣或身份对齐导出处于待重试状态，可点击上方「重试 B 站同步」或前往 B 站页处理。')):null,
      h('div',{className:'yuyu-ready-grid'},
        h('div',{className:'yuyu-ready-cell'},
          h('span',{className:'yuyu-ready-k'},'微信接收'),
          h('span',{className:'yuyu-ready-v'},health?.lastReadOkAt?`正常 · ${fmtAgo(health.lastReadOkAgeSec)}`:(running?'等待首次读取':'未接收'))),
        h('div',{className:'yuyu-ready-cell'},
          h('span',{className:'yuyu-ready-k'},'当前聊天模型'),
          h('span',{className:'yuyu-ready-v'},chatModelLabel)),
        h('div',{className:'yuyu-ready-cell'},
          h('span',{className:'yuyu-ready-k'},'下一条提醒'),
          h('span',{className:'yuyu-ready-v'},nextReminder?`${nextReminder.text??'定时提醒'}（${fmtTime(nextReminder.dueAt)}）`:'暂无待触发提醒')),
        h('div',{className:'yuyu-ready-cell'},
          h('span',{className:'yuyu-ready-k'},'待核对 (unknown)'),
          h('span',{className:'yuyu-ready-v'},unknownCount>0?`${unknownCount} 条结果待核对（严禁重发）`:'0 条')),
        h('div',{className:'yuyu-ready-cell'},
          h('span',{className:'yuyu-ready-k'},'缓存与会话健康'),
          h('span',{className:'yuyu-ready-v'},
            health?.storageWarning||health?.chatsFailing>0
              ?[health?.storageWarning?`缓存预警 ${fmtBytes(health.storageBytes)}/${fmtBytes(health.storageLimitBytes??268435456)}`:null,
                health?.chatsFailing>0?`${health.chatsFailing} 个会话停收`:null].filter(Boolean).join(' · ')
              :(health?.storageBytes!=null?`缓存 ${fmtBytes(health.storageBytes)} · 无停收会话`:'正常 · 无停收会话')))));

    const warning=!problemLive(data)
      ?null
      :h('div',{className:'yuyu-warn yuyu-banner',role:'status'},
          h(Icon,{name:'alert',size:16}),
          h('span',null,data.lastProblem.code==='deferred:draft-busy'?'等待补发：':'需要处理：',problemText(data.lastProblem.code),'（',fmtTime(data.lastProblem.at),'）'));

    const recoveredLine=(data?.lastProblem&&!problemLive(data))
      ?h('p',{className:'yuyu-muted',role:'status',style:{margin:'8px 0 0'}},
          '最近一次异常已自行恢复：',problemText(data.lastProblem.code),'（',fmtTime(data.lastProblem.at),'）')
      :null;

    const button=actionKind
      ?h('button',{className:'yuyu-btn','data-primary':true,disabled:!!props.busy,onClick:()=>props.onAction(actionKind)},
          h(Icon,{name:actionKind==='pause'?'pause':'play',size:14}),
          props.busy?(actionKind==='pause'?'正在暂停…':'正在恢复…'):(actionKind==='pause'?'暂停微信':(failedStart?'重试恢复微信':'恢复微信')))
      :(unconfigured?h('button',{className:'yuyu-btn','data-primary':true,onClick:()=>(props.onOpenWechatWizard||props.onOpenSettings)?.()},h(Icon,{name:'wechat',size:14}),'前往配置'):null);

    const readLine=h('p',{className:'yuyu-muted',style:{margin:'10px 0 0'}},
      '运行时状态更新于 ',fmtTime(health?.at??data?.stateSince),
      '；最近一次成功读取微信消息 ',health?.lastReadOkAt?fmtTime(health.lastReadOkAt):'还没有成功过',
      health?.lastReadOkAgeSec!=null?'（'+fmtAgo(health.lastReadOkAgeSec)+'）':'');

    const failLine=health?.lastReadFailureCode
      ?h('p',{className:'yuyu-muted',style:{margin:'4px 0 0'}},
          '最近一次读取失败：',problemText(health.lastReadFailureCode),'（连续 ',health.consecutiveReadFailures??0,' 次）')
      :null;

    const errorLine=props.actionError?h('div',{className:'yuyu-alert yuyu-banner',role:'alert',style:{marginTop:10,marginBottom:0}},h(Icon,{name:'alert',size:15}),props.actionError):null;

    const storageWarnLine=health?.storageWarning
      ?h('div',{className:'yuyu-warn yuyu-banner',role:'status',style:{marginTop:8,marginBottom:0}},
          h(Icon,{name:'alert',size:15}),
          h('span',null,'传输缓存预警：',fmtBytes(health.storageBytes),' / ',fmtBytes(health.storageLimitBytes??268435456),'（达到上限将优先排空积压并暂停新采集）'))
      :null;
    const chatFailLine=health?.chatsFailing>0
      ?h('div',{className:'yuyu-warn yuyu-banner',role:'status',style:{marginTop:8,marginBottom:0}},
          h(Icon,{name:'alert',size:15}),
          h('span',null,'部分会话同步异常：当前有 ',health.chatsFailing,' 个聊天读取失败',health.chats?`（共 ${health.chats} 个）`:'','。'))
      :null;

    const stateCard=h(Card,{title:'微信状态',icon:'wechat',right:button},
      h('div',{className:'yuyu-row'},
        h(Tag,{tone},runtimeStates[state]??(state.startsWith('blocked')?'当前操作被阻挡':(state?'状态异常':'正在读取'))),
        health?.worker?.alive?h(Tag,{tone:'info'},'PID ',health.worker.pid??'—'):null),
      readLine,failLine,storageWarnLine,chatFailLine,recoveredLine,errorLine);

    const desktop=showCoopanion?data?.core?.adapters?.coopanion:null;
    const desktopLabel={connected:'已连接',waiting:'等待连接',paused:'已暂停',disabled:'未配置',error:'启动失败'}[desktop?.state];
    const coreAction=showCoopanion&&['paused','connected','waiting'].includes(desktop?.state)
      ?h('button',{className:'yuyu-btn','data-size':'sm',disabled:!!props.busy,
          onClick:()=>props.onAction(desktop.state==='paused'?'resumeDesktop':'pauseDesktop')},
          h(Icon,{name:desktop.state==='paused'?'play':'pause',size:13}),
          desktop.state==='paused'?'恢复桌宠':'暂停桌宠')
      :null;
    const coreCard=data?.core?h(Card,{title:`${botName} Core`,icon:'core',right:coreAction},
      h(KV,{items:[
        ['Core',data.core.state==='ready'?'运行中':data.core.state==='blocked'?'等待迁移/受阻':'正在停止'],
        ['人设版本',data.persona?.currentVersion??data.persona?.last?.revision??data.persona?.remote?.revision??(data.persona?.editRevision!=null?`rev-${data.persona.editRevision}`:'待加载')],
        ['共享策略',data.core.policyRevision],
        ['记忆索引',data.core.indexer?.running?'运行中，待处理 '+(data.core.indexer.pending??'—'):'未启用'],
        showCoopanion?['桌宠',desktopLabel??'未配置']:null,
        showCoopanion&&desktop?.lastSeenAt?['桌宠最近连接',fmtTime(desktop.lastSeenAt)]:null
      ]}),
      showCoopanion&&desktop?.error?h('div',{className:'yuyu-alert yuyu-banner',role:'alert',style:{marginTop:10,marginBottom:0}},h(Icon,{name:'alert',size:15}),desktop.error):null):null;

    const t=data?.telemetry;
    const tok=data?.tokenUsage??null;
    const todayTok=tok?.today??null;
    const weekTok=tok?.last7Days??null;
    const biliTok=tok?.bili??null;
    const biliAvailable=biliTok?.available===true;
    const biliTokens=biliAvailable?Math.max(0,Number(biliTok.tokens)||0):0;
    const todayTotal=Math.max(0,Number(todayTok?.totalTokens)||0);
    const todayInput=Math.max(0,Number(todayTok?.inputTokens)||0);
    const todayCache=Math.max(0,Number(todayTok?.cacheReadTokens)||0);
    const todayCacheWrite=Math.max(0,Number(todayTok?.cacheWriteTokens)||0);
    const todayOutput=Math.max(0,Number(todayTok?.outputTokens)||0);
    const todayAccounted=todayInput+todayCache+todayCacheWrite+todayOutput;
    const todayOther=Math.max(0,todayTotal-todayAccounted);
    const barDenom=Math.max(1,todayTotal,todayAccounted);
    const pctOf=v=>Math.round((v/barDenom)*1000)/10;
    const cachePct=pctOf(todayCache),cacheWritePct=pctOf(todayCacheWrite),inputPct=pctOf(todayInput),outPct=pctOf(todayOutput),otherPct=pctOf(todayOther);
    const series=Array.isArray(weekTok?.series)?weekTok.series:[];
    const maxDayTokens=series.reduce((m,d)=>Math.max(m,Number(d?.totalTokens)||0),0);

    const kpiStrip=h('div',{className:'yuyu-kpi-grid'},
      h('div',{className:'yuyu-kpi','data-accent':true,title:todayTok?`微信 ${fmtExactTokens(todayTok.chat?.totalTokens??0)} · 后台 ${fmtExactTokens(todayTok.background?.totalTokens??0)}`:undefined},
        h('span',{className:'yuyu-kpi-label'},h(Icon,{name:'zap',size:13}),'今日 Token'),
        h('span',{className:'yuyu-kpi-val'},todayTok?fmtTokens(todayTotal):'—'),
        h('span',{className:'yuyu-kpi-sub'},todayTok
          ?(todayTotal>0
            ?`${todayTok.cacheHitRate!=null?`命中率 ${todayTok.cacheHitRate}% · `:''}微信 ${fmtTokens(todayTok.chat?.totalTokens??0)} / 后台 ${fmtTokens(todayTok.background?.totalTokens??0)}${biliAvailable&&biliTokens>0?` · B站 ${fmtTokens(biliTokens)}`:''}`
            :(biliAvailable&&biliTokens>0?`微信暂无 · B站 ${fmtTokens(biliTokens)}`:'今日暂未产生调用'))
          :'统计未就绪')),
      h('div',{className:'yuyu-kpi',title:weekTok?`近 7 天合计 ${fmtExactTokens(weekTok.totalTokens)}`:undefined},
        h('span',{className:'yuyu-kpi-label'},h(Icon,{name:'activity',size:13}),'近 7 天 Token'),
        h('span',{className:'yuyu-kpi-val'},weekTok?fmtTokens(weekTok.totalTokens):'—'),
        h('span',{className:'yuyu-kpi-sub'},weekTok?`日均 ${fmtTokens(weekTok.avgPerDay)} · ${weekTok.calls??0} 次调用`:'等待记录')),
      h('div',{className:'yuyu-kpi'},
        h('span',{className:'yuyu-kpi-label'},h(Icon,{name:'users',size:13}),'启用会话'),
        h('span',{className:'yuyu-kpi-val'},peers.length?`${replyingCount} / ${peers.length}`:'未发现'),
        h('span',{className:'yuyu-kpi-sub'},peers.length?'会回应 / 已登记':'暂无聊天')),
      h('div',{className:'yuyu-kpi'},
        h('span',{className:'yuyu-kpi-label'},h(Icon,{name:'sessions',size:13}),'24h 唤醒 / 送达'),
        h('span',{className:'yuyu-kpi-val'},t?`${t.wakes.total} / ${t.outcomes.confirmed??0}`:'—'),
        h('span',{className:'yuyu-kpi-sub'},backlog
          ?`积压 ${backlog.inboundOpen} 入 · ${backlog.outboundOpen} 出${t?.leakBlocked?` · 拦漏 ${t.leakBlocked}`:''}`
          :(t?'近24小时真实统计':'遥测未开启'))));

    const tokenDetailCard=tok?h(Card,{title:'Token 消耗概览',icon:'zap',
      right:h('div',{className:'yuyu-row'},
        todayTok?.cacheHitRate!=null?h(Tag,{tone:'ok'},`缓存命中 ${todayTok.cacheHitRate}%`):null,
        tok.todayDay?h(Tag,{tone:'info'},tok.todayDay):null)},
      h('div',{className:'yuyu-token-grid'},
        h('div',null,
          h('div',{className:'yuyu-chips'},
            h('span',{className:'yuyu-chip',title:`${fmtExactTokens(todayTok?.chat?.totalTokens??0)} tokens`},
              h('strong',null,'微信对话'),h('span',null,`${fmtTokens(todayTok?.chat?.totalTokens??0)}（${todayTok?.chat?.calls??0} 次）`)),
            h('span',{className:'yuyu-chip',title:`${fmtExactTokens(todayTok?.background?.totalTokens??0)} tokens`},
              h('strong',null,'后台任务'),h('span',null,`${fmtTokens(todayTok?.background?.totalTokens??0)}（${todayTok?.background?.calls??0} 次）`)),
            (biliAvailable||hasBiliExt(data))?h('span',{className:'yuyu-chip','data-off':!biliAvailable,title:biliAvailable?`${fmtExactTokens(biliTokens)} tokens`:((biliTok?.source==='native'||data?.migration?.memoryBackend==='native')?'今日暂无 B 站扩展记录':'未读取到 SurfCore 今日 B 站记录')},
              h('strong',null,(biliTok?.source==='native'||data?.migration?.memoryBackend==='native')?'B 站':'B 站（只读）'),h('span',null,biliAvailable
                ?`${fmtTokens(biliTokens)}${Number(biliTok.cost)>0?` · ¥${Number(biliTok.cost).toFixed(2)}`:''}`
                :'暂无今日记录')):null),
          h('div',{className:'yuyu-token-bar','aria-label':'今日 Token 构成比例'},
            todayCache>0?h('div',{className:'yuyu-token-seg-cache',style:{width:cachePct+'%'},title:`缓存命中 ${fmtExactTokens(todayCache)}`}):null,
            todayCacheWrite>0?h('div',{className:'yuyu-token-seg-cache-write',style:{width:cacheWritePct+'%'},title:`缓存写入 ${fmtExactTokens(todayCacheWrite)}`}):null,
            todayInput>0?h('div',{className:'yuyu-token-seg-input',style:{width:inputPct+'%'},title:`未命中输入 ${fmtExactTokens(todayInput)}`}):null,
            todayOutput>0?h('div',{className:'yuyu-token-seg-out',style:{width:outPct+'%'},title:`输出 ${fmtExactTokens(todayOutput)}`}):null,
            todayOther>0?h('div',{className:'yuyu-token-seg-other',style:{width:otherPct+'%'},title:`未分类 ${fmtExactTokens(todayOther)}`}):null),
          h('div',{className:'yuyu-token-legend'},
            h('span',{className:'yuyu-token-legend-item'},h('span',{className:'yuyu-legend-dot',style:{background:'var(--yuyu-wisteria)'}}),`缓存命中 ${fmtTokens(todayCache)}`),
            todayCacheWrite>0?h('span',{className:'yuyu-token-legend-item'},h('span',{className:'yuyu-legend-dot',style:{background:'#A98BB8'}}),`缓存写入 ${fmtTokens(todayCacheWrite)}`):null,
            h('span',{className:'yuyu-token-legend-item'},h('span',{className:'yuyu-legend-dot',style:{background:'var(--yuyu-plum)'}}),`未命中输入 ${fmtTokens(todayInput)}`),
            h('span',{className:'yuyu-token-legend-item'},h('span',{className:'yuyu-legend-dot',style:{background:'var(--yuyu-berry)'}}),`输出 ${fmtTokens(todayOutput)}`),
            todayOther>0?h('span',{className:'yuyu-token-legend-item'},h('span',{className:'yuyu-legend-dot',style:{background:'rgba(122,134,156,.55)'}}),`未分类 ${fmtTokens(todayOther)}`):null)),
        series.length?h('div',null,
          h('div',{className:'yuyu-muted',style:{marginBottom:5,display:'flex',justifyContent:'space-between'}},
            h('span',null,'近 7 天微信 + 后台走势'),
            h('span',null,`峰值 ${fmtTokens(maxDayTokens)}`)),
          h('div',{className:'yuyu-spark'},...series.map(item=>{
            const val=Number(item?.totalTokens)||0;
            const hPct=maxDayTokens>0?Math.max(val>0?8:3,Math.round((val/maxDayTokens)*100)):3;
            const isToday=item.day===tok.todayDay;
            return h('div',{key:item.day,className:'yuyu-spark-col','data-today':isToday,
              title:`${item.day}：共 ${fmtExactTokens(val)}（微信 ${fmtExactTokens(item.chatTokens??0)} / 后台 ${fmtExactTokens(item.backgroundTokens??0)}）`},
              h('div',{className:'yuyu-spark-track'},h('div',{className:'yuyu-spark-fill',style:{height:hPct+'%'}})),
              h('span',{className:'yuyu-spark-day'},String(item.day??'').slice(5)));
          }))):null)):null;

    const traceBadgeText={
      confirmed:'已确认送达',waiting:'处理或等待中',unknown:'发送结果待核对',ignored:'已主动跳过',
      'blocked-duplicate':'重名/目标拦截',revoked:'原消息撤回','model-waiting':'等待模型处理',
      'partial-unavailable':'部分会话停收',paused:'已暂停或受限',failed:'未送达（原因已记录）',
    };
    const traceBadgeTone={
      confirmed:'ok',waiting:'info',unknown:'warn',ignored:'ribbon',
      'blocked-duplicate':'err',revoked:'warn','model-waiting':'info',
      'partial-unavailable':'warn',paused:'idle',failed:'err',
    };
    const stepStatusLabel={ok:'通过',waiting:'进行中',warn:'注意',err:'拦截',skipped:'跳过',unknown:'未知'};
    const shownTrace=traces[traceIdx]??null;
    const traceCard=h(Card,{title:'最近入站处理 · 这条为什么没回',icon:'activity',
      right:shownTrace?h(Tag,{tone:traceBadgeTone[shownTrace.category]??'idle'},traceBadgeText[shownTrace.category]??'已记录'):null},
      traces.length>1?h('div',{className:'yuyu-row',style:{marginBottom:10}},
        ...traces.slice(0,4).map((tr,i)=>h('button',{key:tr.id??i,type:'button',className:'yuyu-pill','aria-pressed':traceIdx===i,
          onClick:()=>setTraceIdx(i)},`${tr.chatName} · ${traceBadgeText[tr.category]??'已记录'}`))):null,
      !shownTrace
        ?h('p',{className:'yuyu-muted',style:{margin:0}},'还没有最近入站处理轨迹。')
        :[
          h('div',{key:'head',className:'yuyu-row',style:{justifyContent:'space-between'}},
            h('span',{style:{fontSize:13,fontWeight:550}},
              fmtTime(shownTrace.at),' · ',shownTrace.chatType==='group'?'群聊':'私聊','（',shownTrace.chatName,'）'),
            h('span',{className:'yuyu-muted'},shownTrace.summary)),
          h('div',{key:'steps',className:'yuyu-trace-steps'},
            ...(Array.isArray(shownTrace.steps)?shownTrace.steps:[]).map(st=>h('div',{key:st.step,className:'yuyu-trace-step','data-status':st.status},
              h('div',{className:'yuyu-trace-head'},
                h('span',null,st.label),
                h('span',{className:'yuyu-muted',style:{fontSize:11}},stepStatusLabel[st.status]??'未知')),
              h('span',{className:'yuyu-trace-desc'},st.summary)))),
          shownTrace.category==='unknown'
            ?h('p',{key:'unk-note',className:'yuyu-muted',style:{margin:'8px 0 0'}},'已执行发送动作但回执未知：请对照微信聊天窗口确认，禁止重复发送。')
            :null,
          traces.length>1?h('details',{key:'more',className:'yuyu-sub-details',style:{marginTop:8}},
            h('summary',null,`查看最近 ${Math.min(traces.length,15)} 条入站处理记录`),
            h('ul',{className:'yuyu-list',style:{marginTop:6}},...traces.slice(0,15).map((tr,idx)=>h('li',{key:tr.id??idx,style:{display:'flex',alignItems:'center',justifyContent:'space-between',gap:8,flexWrap:'wrap',cursor:'pointer'},onClick:()=>setTraceIdx(idx),title:'点击查看该条 5 阶段处理详情'},
              h('span',null,fmtTime(tr.at),' · ',tr.chatName,' · ',tr.summary),
              h(Tag,{tone:traceBadgeTone[tr.category]??'idle'},traceBadgeText[tr.category]??tr.category))))):null,
        ]);

    const activityCard=h(Card,{title:'最近活动',icon:'sessions',right:unknownCount>0?h(Tag,{tone:'warn'},'待核对 ',unknownCount,' 条'):null},
      unknownCount>0
        ?h('div',{className:'yuyu-warn yuyu-banner',role:'status',style:{marginBottom:10}},
            h(Icon,{name:'alert',size:15}),
            h('span',null,'当前有 ',unknownCount,' 条「发送结果待核对」记录，请先对照微信聊天确认，不要重发。'))
        :null,
      recent.length===0
        ?h('p',{className:'yuyu-muted',style:{margin:0}},'还没有投递记录。')
        :h('ul',{className:'yuyu-list'},...recent.map(row=>{
            const result=row.outbound.length
              ?row.outbound.map(s=>outStatus[s]??s).join('、')
              :(inboundState[row.inbound]??row.inbound);
            return h('li',{key:row.id,style:{display:'flex',alignItems:'center',justifyContent:'space-between',gap:8,flexWrap:'wrap'}},
              h('span',null,fmtTime(row.sentAt),' · ',row.chatType==='group'?'群聊':'私聊'),
              h(Tag,{tone:row.outbound.includes('confirmed')?'ok':row.outbound.includes('unknown')?'warn':row.outbound.includes('failed')?'err':'idle'},result));
          })));

    const peerChips=peers.length===0
      ?h('p',{className:'yuyu-muted',style:{margin:0}},'还没有发现任何聊天。')
      :h('div',{className:'yuyu-chips'},...peers.map((p,i)=>h('span',{key:p.chatId??i,className:'yuyu-chip','data-off':p.replying===false},
          h(Icon,{name:p.chatType==='group'?'users':'user',size:12}),
          h('strong',null,p.name),
          h('span',null,p.chatType==='group'?'群聊':'私聊',' · ',p.replying===false?'不回应':'会回应'))));
    const scopeCard=h(Card,{title:'启用的范围',icon:'users'},peerChips,
      h('p',{className:'yuyu-muted',style:{margin:'10px 0 0'}},
        registry?.enabled
          ?`每个微信聊天都有独立的 DSH 会话。共 ${peers.length} 个聊天，其中 ${replyingCount} 个会回应；其余只记录不回应，可在会话页逐条打开。`
          :'只处理这里列出的会话；群聊需要真实 @ 才会回应。'));

    const backlogItems=[
      ['入站待处理',backlog?backlog.inboundOpen+' 条'+(backlog.oldestInboundAgeSec!=null?'（最老 '+fmtAgo(backlog.oldestInboundAgeSec)+'）':''):'—'],
      ['出站待发送',backlog?backlog.outboundOpen+' 条'+(backlog.oldestOutboundAgeSec!=null?'（最老 '+fmtAgo(backlog.oldestOutboundAgeSec)+'）':''):'—'],
      (health?.storageBytes!=null||health?.storageLimitBytes!=null)?['传输缓存',`${fmtBytes(health.storageBytes)} / ${fmtBytes(health.storageLimitBytes??268435456)}${health.storageWarning?'（已触发预警）':''}`]:null,
      health?.chatsFailing>0?['异常会话',`${health.chatsFailing} 个聊天暂不可用`]:null,
      ['微信连接',health?.worker?.alive?'运行中（PID '+(health.worker.pid??'—')+'）':'未连接'],
      ['独占锁',health?.owner?.held?'已持有':'未持有']
    ];
    const backlogCard=h(Card,{title:'等待与积压',icon:'clock'},h(KV,{items:backlogItems}));

    const buildLine=h('div',{className:'yuyu-footer'},
      h('span',null,'代码版本：已加载 ',build?.loaded?.version??'—',' · 磁盘 ',build?.disk?.version??'—',build&&!build.packageMatches?'（需要重启 DSH 才会生效）':''),
      h('span',null,'worker ',build?.transportMatches?'与 transport 一致':'等待握手'));

    return h('div',{className:'yuyu-pane'},
      warning,
      readinessCard,
      kpiStrip,
      h('div',{className:'yuyu-grid-ov'},
        h('div',null,stateCard,traceCard,activityCard),
        h('div',null,tokenDetailCard,coreCard?coreCard:null,backlogCard)),
      h(LowPowerQuickCard,{data,busy:props.lowPowerBusy,onLowPowerAction:props.onLowPowerAction,onOpenSettings:props.onOpenLowPowerSettings}),
      scopeCard,
      h('details',{className:'yuyu-disclosure yuyu-ov-diag'},
        h('summary',null,
          h('span',{className:'yuyu-row'},h(Icon,{name:'activity',size:15}),'诊断、延迟与构建详情',t?.turnLatencyMs?.count?h('span',{className:'yuyu-muted'},'（生成 P50 ',t.turnLatencyMs.p50,'ms · 投递 P50 ',t?.latencyMs?.count?t.latencyMs.p50:'—','ms）'):null),
          h(Icon,{name:'chevron',size:15,className:'yuyu-disclosure-chev'})),
        h('div',{className:'yuyu-disclosure-body'},
          h(DiagnosticsCard,{data}),
          buildLine)));
  };

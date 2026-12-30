  // ---------------------------------------------------------------- 扩展中心（Extension Host v2）
  const EXT_KIND_META={
    builtin:{label:'官方内置',tone:'ok'},
    'local-js':{label:'本机 JS',tone:'warn'},
    declarative:{label:'声明式 JSON',tone:'idle'},
  };
  const EXT_STATUS_META={
    active:{label:'运行中',tone:'ok'},
    disabled:{label:'已停用',tone:'idle'},
    'needs-review':{label:'待复核权限',tone:'warn'},
    error:{label:'加载异常',tone:'err'},
  };

  const ExtensionsTab=({data,onRefresh})=>{
    const initial=data?.extensions??null;
    const [snapshot,setSnapshot]=React.useState(initial);
    const [filter,setFilter]=React.useState('all');
    const [selectedId,setSelectedId]=React.useState('');
    const [busy,setBusy]=React.useState('');
    const [notice,setNotice]=React.useState('');
    const [error,setError]=React.useState('');
    const [pendingReviewId,setPendingReviewId]=React.useState('');
    const [trustChecked,setTrustChecked]=React.useState(false);
    const [panelInfo,setPanelInfo]=React.useState(null);
    const [panelError,setPanelError]=React.useState('');
    const [configDraft,setConfigDraft]=React.useState(null);

    const selectedIdRef=React.useRef('');
    const panelSeqRef=React.useRef(0);
    const localMutationAtRef=React.useRef(0);

    React.useEffect(()=>{
      if(!data?.extensions)return;
      if(Date.now()-localMutationAtRef.current<2500)return;
      setSnapshot(data.extensions);
    },[data?.extensions]);

    const items=Array.isArray(snapshot?.items)?snapshot.items:[];
    const filtered=items.filter(item=>{
      if(filter==='builtin')return item.kind==='builtin';
      if(filter==='user')return item.source==='user';
      if(filter==='active')return item.status==='active';
      return true;
    });
    const selected=items.find(it=>it.id===selectedId)??filtered[0]??items[0]??null;
    const selectedCapKey=Array.isArray(selected?.capabilityIds)?selected.capabilityIds.join(','):'';
    selectedIdRef.current=selected?.id??'';

    React.useEffect(()=>{
      if(selected){
        setConfigDraft({});
      }else{
        setConfigDraft(null);
      }
      setPendingReviewId('');
      setTrustChecked(false);
      setPanelError('');
    },[selected?.id,selected?.generation,selected?.status,selectedCapKey]);

    const loadPanelData=React.useCallback(async id=>{
      if(!id)return;
      const seq=++panelSeqRef.current;
      setPanelError('');
      try{
        const res=await call('extensions',{values:{op:'panelData',id}});
        if(seq!==panelSeqRef.current||selectedIdRef.current!==id)return;
        setPanelInfo(res);
      }catch(err){
        if(seq!==panelSeqRef.current||selectedIdRef.current!==id)return;
        setPanelInfo(null);
        setPanelError(err?.message||'刷新面板数据失败');
      }
    },[]);

    React.useEffect(()=>{
      if(selected?.active){
        void loadPanelData(selected.id);
      }else{
        ++panelSeqRef.current;
        setPanelInfo(null);
        setPanelError('');
      }
    },[selected?.id,selected?.active,selected?.generation,loadPanelData]);

    const markLocalSnapshot=next=>{
      localMutationAtRef.current=Date.now();
      setSnapshot(next);
    };

    const rescan=async()=>{
      setBusy('rescan');setError('');setNotice('');
      try{
        const next=await call('extensions',{values:{op:'list',rescan:true}});
        markLocalSnapshot(next);
        setNotice(`已重新扫描扩展目录，共发现 ${next?.counts?.total??0} 个扩展`);
        await onRefresh?.();
      }catch(err){setError(err.message);}
      finally{setBusy('');}
    };

    const doEnable=async(ext,{confirmTrust=false,approveCapabilities=null}={})=>{
      setBusy('enable:'+ext.id);setError('');setNotice('');
      try{
        const res=await call('extensions',{values:{op:'enable',id:ext.id,confirmTrust,approveCapabilities}});
        if(res?.ok===false){
          setError(res.error||'启用失败');
        }else{
          setPendingReviewId('');
          setTrustChecked(false);
          setNotice(`已启用扩展「${ext.name}」`);
        }
        const next=await call('extensions',{values:{op:'list'}});
        markLocalSnapshot(next);
        if(res?.ok!==false&&selectedIdRef.current===ext.id)await loadPanelData(ext.id);
        await onRefresh?.();
      }catch(err){setError(err.message);}
      finally{setBusy('');}
    };

    const requestEnable=ext=>{
      if(ext.needsTrust||ext.needsReview||(ext.addedCapabilities?.length>0)){
        setPendingReviewId(ext.id);
        setTrustChecked(false);
        return;
      }
      void doEnable(ext,{confirmTrust:false,approveCapabilities:ext.capabilityIds});
    };

    const doDisable=async ext=>{
      setBusy('disable:'+ext.id);setError('');setNotice('');
      try{
        await call('extensions',{values:{op:'disable',id:ext.id}});
        setNotice(`已停用扩展「${ext.name}」，所有注册工具、路由与上下文已即时回收`);
        const next=await call('extensions',{values:{op:'list'}});
        markLocalSnapshot(next);
        if(selectedIdRef.current===ext.id){++panelSeqRef.current;setPanelInfo(null);setPanelError('');}
        await onRefresh?.();
      }catch(err){setError(err.message);}
      finally{setBusy('');}
    };

    const doReload=async ext=>{
      setBusy('reload:'+ext.id);setError('');setNotice('');
      try{
        const res=await call('extensions',{values:{op:'reload',id:ext.id}});
        if(res?.ok===false)setError(res.error||'重载未完成');
        else setNotice(`已重载扩展「${ext.name}」`);
        const next=await call('extensions',{values:{op:'list'}});
        markLocalSnapshot(next);
        if(res?.ok!==false&&selectedIdRef.current===ext.id)await loadPanelData(ext.id);
        await onRefresh?.();
      }catch(err){setError(err.message);}
      finally{setBusy('');}
    };

    const doSaveConfig=async(event,ext)=>{
      event?.preventDefault?.();
      const targetId=ext.id;
      const schema=Array.isArray(ext.configSchema)?ext.configSchema:[];
      const payload=Object.fromEntries(Object.entries(configDraft??{}).filter(([key,value])=>!Object.is(value,ext.config?.[key])));
      for(const field of schema){
        if(Object.hasOwn(payload,field.key)&&field.type==='number'&&(payload[field.key]===''||payload[field.key]==null||!Number.isFinite(Number(payload[field.key])))){
          setError(`配置项「${field.label}」不能为空，请填写有效数字`);
          return;
        }
      }
      setBusy('config:'+targetId);setError('');setNotice('');
      try{
        const res=await call('extensions',{values:{op:'saveConfig',id:targetId,config:payload}});
        if(res?.config&&selectedIdRef.current===targetId)setConfigDraft({});
        setNotice(`已保存「${ext.name}」配置`);
        const next=await call('extensions',{values:{op:'list'}});
        markLocalSnapshot(next);
        if(ext.active&&selectedIdRef.current===targetId)await loadPanelData(targetId);
      }catch(err){setError(err.message);}
      finally{setBusy('');}
    };

    const doPanelAction=async(ext,action)=>{
      const targetId=ext.id;
      setBusy('action:'+action.id);setError('');setNotice('');
      try{
        const res=await call('extensions',{values:{op:'action',id:targetId,actionId:action.id,payload:action.payload??{}}});
        if(res?.panel&&selectedIdRef.current===targetId)setPanelInfo(res.panel);
        setNotice(res?.result?.message||`已执行「${action.label}」`);
        const next=await call('extensions',{values:{op:'list'}});
        markLocalSnapshot(next);
      }catch(err){setError(err.message);}
      finally{setBusy('');}
    };

    const counts=snapshot?.counts??{total:items.length,active:items.filter(i=>i.status==='active').length,needsReview:0,errors:0};
    const discoveryErrors=Array.isArray(snapshot?.discoveryErrors)?snapshot.discoveryErrors:[];
    const recentSignals=Array.isArray(snapshot?.recentSignals)?snapshot.recentSignals:[];

    const renderDynamicPanel=ext=>{
      const matchedPanelInfo=panelInfo?.id===ext.id?panelInfo:null;
      const livePanels=Array.isArray(matchedPanelInfo?.panels)?matchedPanelInfo.panels:(ext.sockets?.panels??[]);
      const declarativePanels=livePanels.filter(p=>p.mode!=='tab');
      if(!ext.active||!declarativePanels.length)return null;
      return declarativePanels.map(panel=>{
        const pData=panel.data??{};
        const cards=Array.isArray(panel.cards)?panel.cards:[];
        const actions=Array.isArray(panel.actions)?panel.actions:[];
        return h(Card,{key:panel.id,title:panel.title||ext.name,icon:'sparkle',
          right:h('button',{type:'button',className:'yuyu-btn','data-size':'sm',onClick:()=>void loadPanelData(ext.id)},h(Icon,{name:'refresh',size:12}),'刷新面板')},
          panel.description?h('p',{className:'yuyu-muted',style:{marginTop:0}},panel.description):null,
          panelError?h('div',{className:'yuyu-alert yuyu-banner',role:'alert'},h(Icon,{name:'alert',size:15}),h('span',null,'面板刷新失败：',panelError)):null,
          pData.error?h('div',{className:'yuyu-alert yuyu-banner',role:'alert'},h(Icon,{name:'alert',size:15}),h('span',null,'面板数据刷新失败：',pData.error)):null,
          cards.length?h('div',{className:'yuyu-ext-cards'},
            ...cards.map(c=>{
              const val=c.field&&pData[c.field]!==undefined?String(pData[c.field]):(c.configKey&&ext.config?.[c.configKey]!==undefined?String(ext.config[c.configKey]):(c.value||c.body||'—'));
              return h('div',{key:c.id,className:'yuyu-ext-dcard'},
                h('span',{className:'yuyu-muted',style:{fontSize:11.5}},c.title||c.id),
                h('div',{style:{fontSize:13,whiteSpace:'pre-wrap',lineHeight:1.5,color:'var(--yuyu-ink)'}},val));
            })):null,
          actions.length?h('div',{className:'yuyu-row',style:{marginTop:10,flexWrap:'wrap'}},
            ...actions.map(act=>h('button',{key:act.id,type:'button',className:'yuyu-btn','data-primary':act.primary===true,
              disabled:Boolean(busy),title:act.description||'',onClick:()=>void doPanelAction(ext,act)},
              busy==='action:'+act.id?'执行中…':act.label))):null);
      });
    };

    const renderConfigForm=ext=>{
      const schema=Array.isArray(ext.configSchema)?ext.configSchema:[];
      if(!schema.length)return null;
      const draft={...ext.config,...configDraft};
      const setField=(key,val)=>setConfigDraft(cur=>({...cur,[key]:val}));
      return h(Card,{title:'扩展配置',icon:'settings'},
        h('form',{onSubmit:e=>void doSaveConfig(e,ext),style:{display:'flex',flexDirection:'column',gap:10}},
          ...schema.map(field=>{
            if(field.type==='boolean'){
              return h(SwitchRow,{key:field.key,label:field.label,hint:field.description,
                checked:Boolean(draft[field.key]),onChange:v=>setField(field.key,v)});
            }
            if(field.type==='number'){
              return h('div',{key:field.key,style:{display:'flex',flexDirection:'column',gap:4}},
                h(NumField,{label:field.label,value:draft[field.key]??field.default??0,min:field.min,max:field.max,
                  onChange:v=>setField(field.key,v===''?'':Number(v)),width:96}),
                field.description?h('span',{className:'yuyu-muted',style:{fontSize:12}},field.description):null);
            }
            if(field.type==='select'){
              return h('label',{key:field.key,style:{display:'flex',flexDirection:'column',gap:4}},
                h('span',{style:{fontSize:13,fontWeight:500}},field.label),
                h('select',{className:'yuyu-input',value:String(draft[field.key]??field.default??''),onChange:e=>setField(field.key,e.target.value)},
                  ...(field.options??[]).map(opt=>h('option',{key:opt.value,value:opt.value},opt.label))),
                field.description?h('span',{className:'yuyu-muted',style:{fontSize:12}},field.description):null);
            }
            const configuredHint=field.secret&&draft[`${field.key}__configured`]?'（已配置，留空保持不变）':'';
            return h('label',{key:field.key,style:{display:'flex',flexDirection:'column',gap:4}},
              h('span',{style:{fontSize:13,fontWeight:500}},field.label,configuredHint),
              h('input',{className:'yuyu-input',type:field.secret?'password':'text',placeholder:field.placeholder||'',
                value:String(draft[field.key]??''),onChange:e=>setField(field.key,e.target.value)}),
              field.description?h('span',{className:'yuyu-muted',style:{fontSize:12}},field.description):null);
          }),
          h('div',{className:'yuyu-row',style:{marginTop:4}},
            h('button',{type:'submit',className:'yuyu-btn','data-primary':true,disabled:Boolean(busy)},
              busy==='config:'+ext.id?'保存中…':'保存配置'))));
    };

    const renderDetail=ext=>{
      if(!ext)return h(Card,{title:'尚未选择扩展',icon:'puzzle'},
        h('p',{className:'yuyu-muted',style:{margin:0}},'在左侧选择一个扩展查看权限宣言、运行状态与配置；也可以将自写 JS 或声明式 JSON 扩展放入本机扩展目录后点击「重新扫描」。'));
      const kMeta=EXT_KIND_META[ext.kind]??{label:ext.kind,tone:'idle'};
      const sMeta=EXT_STATUS_META[ext.status]??{label:ext.status,tone:'idle'};
      const addedSet=new Set((ext.addedCapabilities??[]).map(c=>c.id));
      const showReview=pendingReviewId===ext.id;
      const sockets=ext.sockets??{routes:[],tools:[],panels:[],contextProviders:[],platforms:[],channels:[]};

      return h('div',{style:{display:'flex',flexDirection:'column',gap:12}},
        h(Card,{title:ext.name,icon:'puzzle',
          right:h('div',{className:'yuyu-row'},
            h(Tag,{tone:kMeta.tone},kMeta.label),
            h(Tag,{tone:sMeta.tone},sMeta.label))},
          h('p',{style:{margin:'0 0 10px',lineHeight:1.6}},ext.description||'暂无简介'),
          h(KV,{items:[
            ['扩展标识',h('span',{className:'yuyu-code-chip'},ext.id)],
            ['版本与作者',`v${ext.version} · ${ext.author||'local'} · Host API v${ext.hostApiVersion??2}`],
            ['适用作用域',(ext.scopes??[]).join(' / ')||'owner-private'],
            ext.active?['运行代次',`#${ext.generation}${ext.startedAt?' · 启动于 '+fmtTime(ext.startedAt):''}`]:null,
          ]}),
          ext.lastError?h('div',{className:'yuyu-alert yuyu-banner',role:'alert',style:{marginTop:10}},
            h(Icon,{name:'alert',size:15}),h('span',null,'最近异常：',ext.lastError)):null,
          h('div',{style:{marginTop:12}},
            h('div',{className:'yuyu-muted',style:{fontSize:12,marginBottom:6}},'声明的权限能力：'),
            h('div',{className:'yuyu-row',style:{flexWrap:'wrap',gap:6}},
              ...(ext.capabilities??[]).map(cap=>h('span',{key:cap.id,className:'yuyu-ext-cap','data-risk':cap.risk,'data-added':addedSet.has(cap.id)?'true':'false',title:cap.description},
                addedSet.has(cap.id)?'新增 · ':'',cap.label,' (',cap.id,')')))),
          showReview?h('div',{className:'yuyu-ext-trust',role:'region','aria-label':'扩展权限与信任确认'},
            h('strong',{style:{color:'var(--yuyu-plum)',fontSize:13.5}},
              ext.needsTrust?'启用本机 JS 扩展前请确认信任边界':'扩展权限有新增，请复核后再启用'),
            ext.needsTrust?h('p',{style:{margin:0,fontSize:12.5,lineHeight:1.55}},
              '本机用户自写 JS 扩展与羽羽运行在同一 Node 进程中，不具备操作系统级恶意代码沙箱隔离；请仅开启你自己编写或完全信任的本机代码。'):null,
            ext.addedCapabilities?.length?h('p',{style:{margin:0,fontSize:12.5}},
              '新增待复核能力：',ext.addedCapabilities.map(c=>`${c.label} (${c.id})`).join('、')):null,
            h('ul',{className:'yuyu-list',style:{margin:'2px 0'}},
              ...(ext.capabilities??[]).map(cap=>h('li',{key:cap.id},h('strong',null,cap.label),'：',cap.description))),
            ext.needsTrust?h('label',{style:{display:'flex',alignItems:'center',gap:8,fontSize:12.5,cursor:'pointer'}},
              h('input',{type:'checkbox',checked:trustChecked,onChange:e=>setTrustChecked(e.target.checked)}),
              '我了解同进程执行风险，确认信任并启用此本机 JS 扩展'):null,
            h('div',{className:'yuyu-row'},
              h('button',{type:'button',className:'yuyu-btn','data-primary':true,
                disabled:Boolean(busy)||(ext.needsTrust&&!trustChecked),
                onClick:()=>void doEnable(ext,{confirmTrust:ext.needsTrust||trustChecked,approveCapabilities:ext.capabilityIds})},
                '确认权限并启用'),
              h('button',{type:'button',className:'yuyu-btn',onClick:()=>{setPendingReviewId('');setTrustChecked(false);}},'取消'))):null,
          h('div',{className:'yuyu-row',style:{marginTop:12,flexWrap:'wrap'}},
            ext.active
              ?h('button',{type:'button',className:'yuyu-btn',disabled:Boolean(busy),onClick:()=>void doDisable(ext)},
                  h(Icon,{name:'pause',size:13}),busy==='disable:'+ext.id?'停用中…':'停用扩展')
              :h('button',{type:'button',className:'yuyu-btn','data-primary':true,disabled:Boolean(busy),onClick:()=>requestEnable(ext)},
                  h(Icon,{name:'play',size:13}),busy==='enable:'+ext.id?'启用中…':(ext.status==='needs-review'?'复核并启用':'启用扩展')),
            ext.active?h('button',{type:'button',className:'yuyu-btn',disabled:Boolean(busy),onClick:()=>void doReload(ext)},
              h(Icon,{name:'refresh',size:13}),busy==='reload:'+ext.id?'重载中…':'热重载'):null)),
        renderDynamicPanel(ext),
        renderConfigForm(ext),
        ext.active?h(Card,{title:'已挂载能力插座',icon:'core'},
          h(KV,{items:[
            ['动态工具',sockets.tools.length?sockets.tools.map(t=>`${t.name} (${t.scopes.join('/')})`).join('；'):'无'],
            ['局部路由',sockets.routes.length?sockets.routes.map(r=>`${r.method} ${r.path}`).join('；'):'无'],
            ['实时上下文',sockets.contextProviders.length?sockets.contextProviders.map(c=>`${c.title} ≤${c.maxChars}字 / ${c.timeoutMs}ms`).join('；'):'无'],
            ['平台与通道',[...sockets.platforms.map(p=>`平台:${p.name}`),...sockets.channels.map(c=>`通道:${c.platform}/${c.id}`)].join('；')||'无'],
          ]})):null,
        (ext.logs?.length>0)?h('details',{className:'yuyu-disclosure'},
          h('summary',null,'最近运行日志（'+ext.logs.length+' 条）',h(Icon,{name:'chevron',size:14,className:'yuyu-disclosure-chev'})),
          h('div',{className:'yuyu-disclosure-body'},
            h('ul',{className:'yuyu-list'},
              ...ext.logs.slice().reverse().map((l,idx)=>h('li',{key:idx},
                fmtTime(l.at),' · [',l.level,'] ',l.message))))):null);
    };

    return h('div',{style:{display:'flex',flexDirection:'column',gap:12}},
      h(Card,{title:'扩展中心',icon:'puzzle',
        right:h('button',{type:'button',className:'yuyu-btn','data-size':'sm',disabled:busy==='rescan',onClick:rescan},
          h(Icon,{name:'refresh',size:13}),busy==='rescan'?'扫描中…':'重新扫描目录')},
        h('p',{className:'yuyu-muted',style:{marginTop:0}},
          '统一管理官方内置扩展、本机用户自写 JS 扩展与无代码声明式 JSON 扩展。所有用户扩展默认停用，启用与停用实时生效、无需重启 DSH。'),
        h('div',{className:'yuyu-kpi-grid',style:{marginBottom:10}},
          h('div',{className:'yuyu-kpi'},h('span',{className:'yuyu-kpi-label'},'已发现扩展'),h('strong',{className:'yuyu-kpi-val'},counts.total)),
          h('div',{className:'yuyu-kpi'},h('span',{className:'yuyu-kpi-label'},'运行中'),h('strong',{className:'yuyu-kpi-val'},counts.active)),
          h('div',{className:'yuyu-kpi'},h('span',{className:'yuyu-kpi-label'},'待复核权限'),h('strong',{className:'yuyu-kpi-val'},counts.needsReview)),
          h('div',{className:'yuyu-kpi'},h('span',{className:'yuyu-kpi-label'},'加载 / 发现告警'),h('strong',{className:'yuyu-kpi-val'},counts.errors))),
        snapshot?.userDir?h('div',{className:'yuyu-row',style:{fontSize:12,color:'var(--yuyu-ink-2)',flexWrap:'wrap'}},
          h('span',null,'本机用户扩展目录（升级羽羽包不覆盖）：'),
          h('span',{className:'yuyu-code-chip'},snapshot.userDir)):null),
      notice?h('div',{className:'yuyu-banner',role:'status',style:{background:'var(--yuyu-ok-soft)',color:'var(--yuyu-ok)',border:'1px solid rgba(45,138,107,.28)'}},
        h(Icon,{name:'check',size:15}),h('span',null,notice)):null,
      error?h('div',{className:'yuyu-alert yuyu-banner',role:'alert'},h(Icon,{name:'alert',size:15}),h('span',null,error)):null,
      discoveryErrors.length?h('div',{className:'yuyu-warn yuyu-banner',role:'alert'},
        h(Icon,{name:'alert',size:15}),
        h('span',null,'发现 ',discoveryErrors.length,' 个扩展清单问题：',
          discoveryErrors.map(e=>`${e.id||'目录'}: ${e.error}`).join('；'))):null,
      h(SubTabs,{active:filter,onChange:setFilter,ariaLabel:'筛选扩展类型',items:[
        ['all',`全部 (${items.length})`],
        ['builtin',`官方内置 (${items.filter(i=>i.kind==='builtin').length})`],
        ['user',`本机扩展 (${items.filter(i=>i.source==='user').length})`],
        ['active',`运行中 (${items.filter(i=>i.status==='active').length})`],
      ]}),
      h('div',{className:'yuyu-ext-split'},
        h('div',{style:{display:'flex',flexDirection:'column',gap:8}},
          filtered.length===0
            ?h(Card,{title:'暂无匹配扩展',icon:'info'},
                h('p',{className:'yuyu-muted',style:{margin:0}},'当前筛选下没有扩展。可将扩展文件夹（含 manifest.json）放入本机扩展目录后点击「重新扫描目录」。'))
            :filtered.map(ext=>{
              const kMeta=EXT_KIND_META[ext.kind]??{label:ext.kind,tone:'idle'};
              const sMeta=EXT_STATUS_META[ext.status]??{label:ext.status,tone:'idle'};
              return h('button',{key:ext.id,type:'button',className:'yuyu-ext-item','data-selected':selected?.id===ext.id?'true':'false',
                onClick:()=>setSelectedId(ext.id)},
                h('div',{className:'yuyu-row',style:{justifyContent:'space-between',width:'100%'}},
                  h('strong',{style:{fontSize:14,color:'var(--yuyu-plum)'}},ext.name),
                  h(Tag,{tone:sMeta.tone},sMeta.label)),
                h('span',{className:'yuyu-muted',style:{fontSize:12,lineHeight:1.45}},ext.description||'暂无简介'),
                h('div',{className:'yuyu-row',style:{flexWrap:'wrap',gap:6}},
                  h(Tag,{tone:kMeta.tone},kMeta.label),
                  h('span',{className:'yuyu-muted',style:{fontSize:11.5}},'v',ext.version,' · ',ext.id)));
            })),
        renderDetail(selected)),
      recentSignals.length?h(Card,{title:'最近扩展主动信号（经羽羽护栏）',icon:'bell'},
        h('ul',{className:'yuyu-list'},
          ...recentSignals.slice(0,5).map(sig=>h('li',{key:sig.id},
            fmtTime(sig.at),' · [',sig.extId,'/',sig.kind,'] ',sig.summary)))):null);
  };

  // 官方内置扩展挂载的一级动态导航视图（关闭扩展后由主面板自动切回扩展中心）
  const ExtensionDynamicTab=({navTab,data,onOpenExtensions})=>{
    const ext=(data?.extensions?.items??[]).find(it=>it.id===navTab?.extId)??null;
    const [panelInfo,setPanelInfo]=React.useState(null);
    const [err,setErr]=React.useState('');
    React.useEffect(()=>{
      let alive=true;
      if(!navTab?.extId)return;
      call('extensions',{values:{op:'panelData',id:navTab.extId}})
        .then(res=>{if(alive){setPanelInfo(res);setErr('');}})
        .catch(e=>{if(alive)setErr(e?.message||'加载扩展视图失败');});
      return()=>{alive=false;};
    },[navTab?.extId,ext?.generation]);
    const panels=Array.isArray(panelInfo?.panels)?panelInfo.panels:(ext?.sockets?.panels??[]);
    return h('div',{style:{display:'flex',flexDirection:'column',gap:12}},
      h(Card,{title:navTab?.label||ext?.name||'扩展视图',icon:ICON_PATHS[navTab?.icon]?navTab.icon:'puzzle',
        right:h('button',{type:'button',className:'yuyu-btn','data-size':'sm',onClick:onOpenExtensions},'前往扩展中心管理')},
        ext?.description?h('p',{className:'yuyu-muted',style:{marginTop:0}},ext.description):null,
        err?h('div',{className:'yuyu-alert yuyu-banner',role:'alert'},h(Icon,{name:'alert',size:15}),h('span',null,err)):null,
        panels.map(p=>h('div',{key:p.id,style:{marginTop:8}},
          p.title?h('strong',{style:{fontSize:13.5,color:'var(--yuyu-plum)'}},p.title):null,
          Array.isArray(p.cards)&&p.cards.length?h('div',{className:'yuyu-ext-cards'},
            ...p.cards.map(c=>{
              const val=c.field&&p.data?.[c.field]!==undefined?String(p.data[c.field]):(c.value||c.body||'—');
              return h('div',{key:c.id,className:'yuyu-ext-dcard'},
                h('span',{className:'yuyu-muted',style:{fontSize:11.5}},c.title||c.id),
                h('div',{style:{fontSize:13,whiteSpace:'pre-wrap'}},val));
            })):null))));
  };

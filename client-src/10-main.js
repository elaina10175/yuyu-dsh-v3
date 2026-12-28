  // ---------------------------------------------------------------- 主组件（6 分区导航 + 2.5D 立绘迎宾卡 + 3D 画廊 + 围裙小鲸鱼侧栏图标）
  const Panel=props=>{
    const [data,setData]=React.useState(null);
    const [connectionError,setConnectionError]=React.useState('');
    const [actionError,setActionError]=React.useState('');
    const [busy,setBusy]=React.useState('');
    const [tab,setTab]=React.useState('overview');
    const [query,setQuery]=React.useState('');
    const [items,setItems]=React.useState(null);
    const [backupFolder,setBackupFolder]=React.useState('');
    const [galleryTab,setGalleryTab]=React.useState(null);

    const pendingSessionFilter=React.useRef('');
    const pendingSessionSub=React.useRef('');
    const pendingSettingsSection=React.useRef('');
    const inspectSession=React.useCallback(target=>{
      pendingSessionFilter.current=String(target??'');
      setTab('sessions');
    },[]);
    const openLowPowerSettings=React.useCallback(()=>{
      pendingSettingsSection.current='yuyu-sec-low-power';
      setTab('settings');
    },[]);
    const openModelCenter=React.useCallback(()=>{
      pendingSettingsSection.current='yuyu-sec-model-center';
      setTab('settings');
    },[]);
    const openWechatWizard=React.useCallback(()=>{
      pendingSettingsSection.current='yuyu-sec-wechat-wizard';
      setTab('settings');
    },[]);
    const searchSeq=React.useRef(0);
    const clearSearchItems=React.useCallback(()=>{++searchSeq.current;setItems(null);},[]);

    // 递增序号：手动操作后发出的请求才能覆盖数据，迟到的旧轮询结果被丢弃。
    const seq=React.useRef(0);
    const applyData=React.useCallback(value=>{
      setData(current=>{
        const sameHost=!(value?.hostSessionId&&current?.hostSessionId&&value.hostSessionId!==current.hostSessionId);
        if(sameHost&&current&&Number.isSafeInteger(value?.configVersion)&&Number.isSafeInteger(current?.configVersion)&&value.configVersion<current.configVersion)return current;
        if(sameHost&&current&&value?.stateSince!=null&&current.stateSince!=null&&value.stateSince<current.stateSince)return current;
        return value;
      });
    },[]);
    const refresh=React.useCallback(async signal=>{
      const mine=++seq.current;
      try{
        const value=await call('status',null,signal);
        if(signal?.aborted||mine!==seq.current)return;
        applyData(value);
        setConnectionError('');
      }catch(error){
        if(!signal?.aborted&&mine===seq.current)setConnectionError(error.message);
      }
    },[applyData]);
    React.useEffect(()=>{
      const abort=new AbortController();
      refresh(abort.signal);
      const timer=setInterval(()=>refresh(abort.signal),6000);
      return()=>{abort.abort();clearInterval(timer);};
    },[refresh]);
    React.useEffect(()=>{
      if(typeof document==='undefined'||!document?.head)return;
      const tag=document.createElement('style');
      tag.dataset.dyn='@yvyv/dsh-plugin-yuyu';
      tag.textContent=CSS;
      document.head.append(tag);
      return()=>tag.remove();
    },[]);

    const control=async action=>{
      setBusy(action);setActionError('');
      try{
        if(['pauseDesktop','resumeDesktop'].includes(action))await call('core',{values:{op:action}});
        else{
          const res=await call(action);
          if(action==='backup'&&res?.folder)setBackupFolder(res.folder);
        }
        await refresh();
      }catch(error){setActionError(error.message);}
      finally{setBusy('');}
    };
    const saveSettings=async (capability,values,expectedOverride)=>{
      setBusy(capability);setActionError('');
      const saveSeq=++seq.current;
      try{
        const expected=Number.isSafeInteger(expectedOverride)?expectedOverride:data?.configVersion;
        const payload={values,...(Number.isSafeInteger(expected)?{expectedConfigVersion:expected}:{})};
        const value=await call('configure',payload);
        seq.current=Math.max(seq.current,saveSeq)+1;
        applyData({...data,...value});
        return true;
      }catch(error){setActionError(error.message);return false;}
      finally{setBusy('');}
    };
    const saveVision=async (values,expectedVersion)=>saveSettings('vision',{vision:values},expectedVersion);
    const saveCapability=(capability,values,expectedVersion)=>saveSettings(capability,{[capability]:values},expectedVersion);
    const triggerProactive=async(op,extra)=>{
      setBusy(op);setActionError('');
      try{
        const result=await call('proactive',{values:{op,...(extra&&typeof extra==='object'?extra:{})}});
        if(!op.startsWith('preview'))await refresh();
        if(result.ok===false&&result.pending!==true)throw new Error(result.error??result.lastError??'主动触达暂未完成');
        return result;
      }catch(error){setActionError(error.message);return null;}
      finally{setBusy('');}
    };
    const refreshBili=async()=>{
      setBusy('biliRefresh');setActionError('');
      try{
        await call('bili',{values:{op:'refresh'}});
        await refresh();
      }catch(error){setActionError(error.message);}
      finally{setBusy('');}
    };
    const biliAction=async (op,values={})=>{
      setBusy(op);setActionError('');
      try{
        const result=await call('bili',{values:{op,...values}});
        if(op!=='previewAlignment')await refresh();
        if(result.ok===false)throw new Error(result.lastError??result.error??'B 站操作未完成');
        return result;
      }catch(error){setActionError(error.message);return false;}
      finally{setBusy('');}
    };
    const saveGroupChat=async (values,expectedVersion)=>saveSettings('groupChat',{groupChat:values},expectedVersion);
    const saveGroupContext=async (values,expectedVersion)=>saveSettings('groupContext',values,expectedVersion);
    const saveCrossTalk=async (values,expectedVersion)=>saveSettings('crossTalk',{crossTalk:values},expectedVersion);
    const saveSessionRotation=async (values,expectedVersion)=>saveSettings('sessionRotation',{sessionRotation:values},expectedVersion);
    const saveMemoryGrowth=async (values,expectedVersion)=>saveSettings('memoryGrowth',values,expectedVersion);
    const saveNaturalChat=async (values,expectedVersion)=>saveSettings('naturalChat',values,expectedVersion);
    const saveGroupObserver=async (values,expectedVersion)=>saveSettings('groupObserver',values,expectedVersion);
    const saveMemorySharing=async (values,expectedVersion)=>saveSettings('memorySharing',{memorySharing:values},expectedVersion);
    const toggleTrustedChat=async(chat,enable)=>{
      const current=data?.capabilities?.memorySharing?.trustedChats??[];
      const next=enable?[...new Set([...current,chat.chatId])]:current.filter(id=>id!==chat.chatId);
      const currentBridge=data?.capabilities?.memorySharing?.trustedRecentBridgeChats??[];
      const patch={trustedChats:next};
      if(!enable&&currentBridge.includes(chat.chatId)){
        patch.trustedRecentBridgeChats=currentBridge.filter(id=>id!==chat.chatId);
      }
      await saveSettings('memorySharing',{memorySharing:patch});
    };
    const toggleTrustedRecentBridge=async(chat,enable)=>{
      const current=data?.capabilities?.memorySharing?.trustedRecentBridgeChats??[];
      const next=enable?[...new Set([...current,chat.chatId])]:current.filter(id=>id!==chat.chatId);
      await saveSettings('memorySharing',{memorySharing:{trustedRecentBridgeChats:next}});
    };
    const doSearch=async(event,scopeMode='private')=>{
      event.preventDefault();
      const mine=++searchSeq.current;
      setActionError('');setItems(null);
      try{
        const extra=scopeMode&&scopeMode!=='private'?{query,values:{scopeMode}}:{query};
        const res=await call('search',extra);
        if(mine!==searchSeq.current)return;
        setItems(res.items);
      }
      catch(error){if(mine===searchSeq.current)setActionError(error.message);}
    };
    const setReplying=async(chat,next)=>{
      setBusy('replying');setActionError('');
      try{
        await call('replying',{values:{chatType:chat.chatType,chatId:chat.chatId,replying:next}});
        await refresh();
      }catch(error){setActionError(error.message);}
      finally{setBusy('');}
    };
    const setChatModel=async(chat,values)=>{
      setBusy('chatModel');setActionError('');
      try{
        const result=await call('chatModel',{values:{chatType:chat.chatType,chatId:chat.chatId,...values}});
        await refresh();
        return result;
      }catch(error){setActionError(error.message);return{ok:false,error:error.message};}
      finally{setBusy('');}
    };
    const resetSessions=async()=>{
      setBusy('resetSessions');setActionError('');
      try{
        const value=await call('resetSessions');
        await refresh();
        if(value?.unbound!=null)setActionError(`已解绑 ${value.unbound} 个会话，归档 ${value.archived??0} 个，重建中…`);
      }catch(error){setActionError(error.message);}
      finally{setBusy('');}
    };
    const resetChat=async(chat)=>{
      setBusy('resetChat');setActionError('');
      try{
        const value=await call('resetChat',{values:{chatType:chat.chatType,chatId:chat.chatId}});
        await refresh();
        const inheritedNote=value?.modelInherited&&value?.modelSelection?.model?`，已继承模型 ${value.modelSelection.model}`:'';
        setActionError(`「${chat.name??chat.chatId}」已重置：解绑 ${value?.unbound??0} 个会话，归档 ${value?.archived??0} 个${inheritedNote}，重建中…`);
      }catch(error){setActionError(error.message);}
      finally{setBusy('');}
    };

    const createReminder=async values=>{
      setBusy('reminderCreate');setActionError('');
      try{
        const res=await call('reminderCreate',{values});
        await refresh();
        if(res?.ok===false){setActionError(res.error??'创建提醒失败');return false;}
        return true;
      }catch(error){setActionError(error.message);return false;}
      finally{setBusy('');}
    };
    const cancelReminder=async id=>{
      setBusy('reminderCancel');setActionError('');
      try{
        const res=await call('reminderCancel',{values:{id}});
        await refresh();
        if(res?.ok===false){setActionError(res.error??'提醒已触发或不存在，无法取消');return false;}
        return true;
      }catch(error){setActionError(error.message);return false;}
      finally{setBusy('');}
    };
    const lowPowerAction=async(op,values={})=>{
      setBusy('lowPower');setActionError('');
      try{
        const next=await call('lowPower',{values:{op,...values}});
        setData(current=>current?{...current,lowPower:next}:current);
        await refresh();
        return next;
      }catch(error){setActionError(error.message);return null;}
      finally{setBusy('');}
    };
    const saveLowPower=async (values,expectedVersion)=>saveSettings('lowPowerConfig',{lowPower:values},expectedVersion);

    const extItems=Array.isArray(data?.extensions?.items)?data.extensions.items:null;
    const biliExtItem=extItems?extItems.find(it=>it&&it.id==='bilibili'):null;
    const showBiliTab=Boolean(data)&&(!biliExtItem||biliExtItem.active===true);
    const coreTabIds=new Set(['overview','sessions','memory','journal',...(showBiliTab?['bili']:[]),'extensions','settings']);
    const reservedDynamicIds=new Set(['overview','sessions','memory','journal','bili','extensions','settings']);
    const dynamicNavTabs=(Array.isArray(data?.extensions?.navTabs)?data.extensions.navTabs:[])
      .filter(nt=>nt&&typeof nt.id==='string'&&nt.id&&!reservedDynamicIds.has(nt.id));
    const tabs=[
      ['overview','总览','overview'],
      ['sessions','会话与提醒','sessions'],
      ['memory','记忆','memory'],
      ['journal',botNameOf(data),'feather'],
      ...(showBiliTab?[['bili','B 站','bili']]:[]),
      ...dynamicNavTabs.map(nt=>[nt.id,nt.label||nt.id,ICON_PATHS[nt.icon]?nt.icon:'puzzle']),
      ['extensions','扩展中心','puzzle'],
      ['settings','设置','settings'],
    ];
    // 兼容旧分区标识直达对应新分区及子标签；已停用的动态扩展标签自动回退到「扩展中心」
    const mappedTab=tab==='proactive'?'sessions':(['diary','growth','persona'].includes(tab)?'journal':tab);
    const activeDynamicTab=dynamicNavTabs.find(nt=>nt.id===mappedTab)??null;
    const activeTab=coreTabIds.has(mappedTab)||activeDynamicTab?mappedTab:'extensions';
    React.useEffect(()=>{
      if(!coreTabIds.has(mappedTab)&&!activeDynamicTab)setTab('extensions');
    },[mappedTab,Boolean(activeDynamicTab),showBiliTab]);
    const onKeyDown=event=>{
      if(event.key!=='ArrowRight'&&event.key!=='ArrowLeft')return;
      event.preventDefault();
      const i=tabs.findIndex(t=>t[0]===activeTab);
      const step=event.key==='ArrowRight'?1:tabs.length-1;
      setTab(tabs[(Math.max(0,i)+step)%tabs.length][0]);
    };
    const tabButtons=tabs.map(([id,label,iconName])=>h('button',{key:id,className:'yuyu-tab',role:'tab','aria-selected':activeTab===id,onClick:()=>setTab(id),onKeyDown},
      h(Icon,{name:iconName,size:14}),label));

    const online=!connectionError;
    const staleBanner=connectionError
      ?h('div',{className:'yuyu-warn yuyu-banner',role:'alert'},h(Icon,{name:'alert',size:16}),h('span',null,'暂时连不上面板接口：',connectionError,'。下面显示的是最后一次拿到的数据，可能已经过期。'))
      :null;
    const errorBanner=actionError?h('div',{className:'yuyu-alert yuyu-banner',role:'alert'},h(Icon,{name:'alert',size:16}),h('span',null,actionError)):null;

    const stateStr=data?.state??'';
    const isBlockedStr=stateStr.startsWith('blocked');
    const running=data?(['ready','starting','loading-ui','chat-unavailable','source-unavailable','queue-capacity','storage-capacity'].includes(stateStr)||isBlockedStr):false;
    const paused=data?['stopped','worker-stopped','worker-start-failed','worker-start-timeout','dispatcher-error'].includes(stateStr):false;
    const failedStart=data?['worker-start-failed','worker-start-timeout','dispatcher-error'].includes(stateStr):false;
    const unconfigured=stateStr==='disabled'&&!(data?.peers?.length>0);
    const headTone=!data?'idle':(stateStr==='ready'?'ok':(['starting','loading-ui','chat-unavailable','source-unavailable','queue-capacity','storage-capacity'].includes(stateStr)?'warn':(problemLive(data)||failedStart||isBlockedStr?'err':'idle')));
    const headTag=data?h(Tag,{tone:headTone},runtimeStates[stateStr]??(stateStr.startsWith('blocked')?'当前操作被阻挡':'未知状态')):null;
    const verChip=data?.build?.loaded?.version?h('span',{className:'yuyu-ver'},'v',data.build.loaded.version):null;
    const sub=data?.health?.at?' · 面板数据更新于 '+fmtTime(data.health.at):'';
    const topActionKind=running?'pause':(paused||(stateStr==='disabled'&&!unconfigured)?'resume':null);
    const topBtn=topActionKind
      ?h('button',{className:'yuyu-btn','data-primary':paused,disabled:['pause','resume'].includes(busy),onClick:()=>control(topActionKind)},
          h(Icon,{name:topActionKind==='pause'?'pause':(failedStart?'reset':'play'),size:14}),
          busy===topActionKind?(topActionKind==='pause'?'正在暂停…':'正在恢复…'):(topActionKind==='pause'?'暂停微信':(failedStart?'重试恢复':'恢复微信')))
      :(unconfigured?h('button',{className:'yuyu-btn','data-primary':true,onClick:()=>setTab('settings')},h(Icon,{name:'settings',size:14}),'前往配置'):null);

    const calmMode=Boolean(data?.lowPower?.active||data?.lowPower?.virtualScreenActive||data?.lowPower?.blackoutRunning);
    const onLowPowerToggle=()=>{
      const lp=data?.lowPower;
      if(lp?.active||lp?.virtualScreenActive)void lowPowerAction('disable');
      else if(lp?.blackoutRunning)void lowPowerAction('stopBlackout');
      else void lowPowerAction('enable');
    };
    const openGallery=React.useCallback(view=>setGalleryTab(view||'sheet'),[]);

    const openSettings=React.useCallback(()=>setTab('settings'),[]);
    const openSessions=React.useCallback(()=>setTab('sessions'),[]);
    const openBili=React.useCallback(()=>setTab('bili'),[]);
    const retryBiliSync=React.useCallback(async()=>{
      if(!data?.bili?.interests?.retryPending&&!data?.bili?.alignments?.retryPending){setTab('bili');return;}
      await biliAction('retryExport',{});
    },[data?.bili?.interests?.retryPending,data?.bili?.alignments?.retryPending,biliAction]);
    const handleMemoryMutated=React.useCallback(async(id,op,updated)=>{
      setItems(current=>{
        if(!Array.isArray(current))return current;
        if(op==='forget')return current.filter(it=>it.id!==id);
        if(op==='correct'&&updated)return current.map(it=>it.id===id?updated:it);
        return current;
      });
      await refresh();
    },[refresh]);

    let body=null;
    if(activeTab==='overview'){
      body=h(Overview,{data,onAction:control,busy:['pause','resume','pauseDesktop','resumeDesktop'].includes(busy),lowPowerBusy:busy,onLowPowerAction:lowPowerAction,onOpenLowPowerSettings:openLowPowerSettings,onOpenSettings:openSettings,onOpenModelCenter:openModelCenter,onOpenWechatWizard:openWechatWizard,onOpenSessions:openSessions,onOpenBili:openBili,onRetryBiliSync:retryBiliSync,actionError:''});
    }else if(activeTab==='sessions'){
      body=h(Sessions,{data,uiWorkspace:props.uiWorkspace,busy,defaultSub:tab==='proactive'?'reminders':'chats',pendingSubRef:pendingSessionSub,onReplying:setReplying,onSetChatModel:setChatModel,onToggleTrustedChat:toggleTrustedChat,onToggleTrustedRecentBridge:toggleTrustedRecentBridge,onReset:resetSessions,onResetChat:resetChat,onRefresh:refresh,onOpenWechatWizard:openWechatWizard,initialSearchRef:pendingSessionFilter,onSaveProactive:(values,expectedVersion)=>saveSettings('proactive',values,expectedVersion),onTriggerProactive:triggerProactive,onReminderCreate:createReminder,onReminderCancel:cancelReminder});
    }else if(activeTab==='memory'){
      body=h(Memory,{data,query,setQuery,items,onSearch:doSearch,onClearItems:clearSearchItems,onMemoryMutated:handleMemoryMutated,onOpenGallery:openGallery,busy:busy==='search'});
    }else if(activeTab==='journal'){
      body=h(JournalHub,{data,defaultSub:tab==='growth'?'growth':(tab==='persona'?'persona':'diary'),onOpenGallery:openGallery,onRefresh:refresh});
    }else if(activeTab==='bili'){
      body=h(BiliTab,{data,busy,onSaveCapability:saveCapability,onRefreshBili:refreshBili,onBiliAction:biliAction,
        onSaveProactive:(values,expectedVersion)=>saveSettings('proactive',values,expectedVersion),onTriggerProactive:triggerProactive,onRefresh:refresh});
    }else if(activeDynamicTab){
      body=h(ExtensionDynamicTab,{navTab:activeDynamicTab,data,onOpenExtensions:()=>setTab('extensions')});
    }else if(activeTab==='extensions'){
      body=h(ExtensionsTab,{data,onRefresh:refresh});
    }else{
      body=h(Settings,{data,busy:busy==='vision'||busy==='groupChat'||busy==='groupContext'||busy==='crossTalk'||busy==='sessionRotation'||busy==='memoryGrowth'||busy==='naturalChat'||busy==='memorySharing',observerBusy:busy==='groupObserver',lowPowerBusy:busy,onLowPowerAction:lowPowerAction,onSaveLowPower:saveLowPower,pendingSectionRef:pendingSettingsSection,onAction:control,onInspectSession:inspectSession,onOpenSessions:openSessions,onRefresh:refresh,onSaveVision:saveVision,onSaveGroupChat:saveGroupChat,onSaveGroupContext:saveGroupContext,onSaveCrossTalk:saveCrossTalk,onSaveSessionRotation:saveSessionRotation,onSaveMemoryGrowth:saveMemoryGrowth,onSaveNaturalChat:saveNaturalChat,onSaveGroupObserver:saveGroupObserver,onSaveMemorySharing:saveMemorySharing,publicReadBusy:busy,onSaveCapability:saveCapability,backupFolder});
    }

    React.useEffect(()=>{
      const avatar=data?.panelAssets?.urls?.avatar;
      if(!avatar)return;
      try{window?.dispatchEvent?.(new CustomEvent('yuyu-panel-assets-updated',{detail:data.panelAssets}));}catch{}
    },[data?.panelAssets?.urls?.avatar]);

    return h('main',{className:'yuyu-panel','data-calm':calmMode?'true':'false'},
      h('div',{className:'yuyu-inner'},
        h(HeroStage,{data,headTone,headTag,verChip,sub,topBtn,calmMode,busy,onLowPowerToggle,onOpenGallery:openGallery}),
        errorBanner,staleBanner,
        h('div',{className:'yuyu-tabs',role:'tablist','aria-label':'羽羽面板分区'},...tabButtons),
        online||data?body:h('p',{className:'yuyu-muted'},'正在连接面板…')),
      galleryTab?h(GalleryModal,{data,initialTab:galleryTab,onClose:()=>setGalleryTab(null)}):null);
  };

  const SidebarAvatar=()=>{
    const [src,setSrc]=React.useState(ASSET_URL.avatar);
    const [failed,setFailed]=React.useState(false);
    React.useEffect(()=>{
      const onUpdate=e=>{
        const nextUrl=e?.detail?.urls?.avatar;
        if(typeof nextUrl==='string'&&nextUrl){setFailed(false);setSrc(nextUrl);}
      };
      window?.addEventListener?.('yuyu-panel-assets-updated',onUpdate);
      return()=>window?.removeEventListener?.('yuyu-panel-assets-updated',onUpdate);
    },[]);
    return h('span',{className:'yuyu-side-icon'},
      failed
        ?h(Icon,{name:'whale',size:18})
        :h('img',{src,alt:'羽羽',onError:()=>setFailed(true),style:{width:18,height:18,borderRadius:'50%',objectFit:'cover',display:'block'}}));
  };

  return{inject:['slots','layout','uiWorkspace'],apply(ctx){
    ctx.slots.inject('main',()=>ctx.slots.register({name:'main',key:'yuyu',inject:()=>({uiWorkspace:ctx.uiWorkspace})},Panel));
    ctx.slots.inject('sidebar.panellist',()=>ctx.slots.register({name:'sidebar.panellist',id:'yuyu',order:8,label:()=>'羽羽'},SidebarAvatar));
  }};

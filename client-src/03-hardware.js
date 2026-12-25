  // ---------------------------------------------------------------- 低功耗挂机与本地模型卡片
  const LOW_POWER_PRESET_CARDS=[
    {id:'ultra',label:'极致静音',sub:'关睿频 · 1.6GHz · 节能 100%'},
    {id:'balanced',label:'均衡省电',tag:'推荐',sub:'关睿频 · 1.8GHz · 节能 95%'},
    {id:'gentle',label:'温和降耗',sub:'关睿频 · 2.2GHz · 节能 85%'},
  ];

  const formatDisplayChips=(displays,savedDisplays)=>{
    const list=Array.isArray(displays)?displays:[];
    const savedByDev=new Map((Array.isArray(savedDisplays)?savedDisplays:[]).map(d=>[d.deviceName,d]));
    return list.map((d,idx)=>{
      const shortName=String(d.deviceName??'').replace(/^\\\\\.\\/, '')||('屏幕'+(idx+1));
      const orig=savedByDev.get(d.deviceName);
      const origNote=orig&&orig.frequency&&orig.frequency!==d.frequency?`（原 ${orig.frequency}Hz）`:'';
      const role=d.isVirtual?'虚拟屏':(d.primary?`${shortName} 主屏`:shortName);
      return h('span',{key:d.deviceName??idx,className:'yuyu-chip'},
        h('strong',null,role),
        h('span',null,`${d.width}×${d.height} · ${d.frequency}Hz${origNote}`));
    });
  };

  const LowPowerQuickCard=({data,busy,onLowPowerAction,onOpenSettings})=>{
    const lp=data?.lowPower;
    if(!lp)return null;
    const supported=lp.supported!==false;
    const active=lp.active===true;
    const blackout=lp.blackoutRunning===true;
    const virtualOn=lp.virtualScreenActive===true;
    const vd=lp.virtualDisplay;
    const vddReady=Boolean(vd?.installed);
    const vddExtraShown=Boolean(vddReady&&vd?.active&&!vd?.onlyVirtual);
    const restoreFailed=lp.restoreFailed===true;
    const testRemainSec=virtualOn?remainingSecOf(lp.virtualTestUntil):0;
    const acting=busy==='lowPower';
    const schemeName=lp.activeScheme?.name==='Yuyu Low Power'?'羽羽低功耗挂机':(lp.activeScheme?.name??(active?'羽羽低功耗挂机':'默认电源方案'));
    const chips=formatDisplayChips(lp.displays,lp.savedDisplays);
    const summaryParts=[
      `电源：${schemeName}`,
      active?(lp.presetSummary||'已降频省电'):`目标档位：${lp.presetLabel||'均衡省电'}`,
      virtualOn?'实体双屏已彻底断电 · 连按 3 次 Esc 或 Ctrl+Alt+空格 唤醒':(lp.config?.lowerRefreshRate!==false?`挂机降 ${lp.config?.targetRefreshHz??60}Hz`:'刷新率不变'),
      lp.config?.restoreOnExit!==false?'退出 DSH 自动恢复满血':'手动保持开关',
    ];
    return h('section',{className:'yuyu-card yuyu-lp-bar','data-active':(active||virtualOn)?'true':'false'},
      h('div',{className:'yuyu-lp-head'},
        h('div',{className:'yuyu-lp-meta'},
          h('span',{className:'yuyu-icon-tile'},h(Icon,{name:virtualOn?'monitor':(active?'moon':'power'),size:16})),
          h('div',{style:{minWidth:0}},
            h('div',{className:'yuyu-row',style:{gap:7}},
              h('h2',{style:{margin:0,fontSize:14.5,fontWeight:650}},'低功耗挂机模式'),
              h(Tag,{tone:active?'ok':'idle'},active?'低功耗运行中':'正常满血'),
              virtualOn?h(Tag,{tone:'info'},'虚拟屏真熄屏中'):null,
              testRemainSec>0?h(Tag,{tone:'info'},`试用剩余 ${testRemainSec}s`):null,
              restoreFailed?h(Tag,{tone:'err'},'恢复实体屏失败'):null,
              blackout?h(Tag,{tone:'info'},'黑屏遮罩中'):null,
              vddReady&&!virtualOn?h(Tag,{tone:'ok'},'虚拟屏就绪'):null,
              !supported?h(Tag,{tone:'warn'},'仅支持 Windows'):null),
            h('p',{className:'yuyu-muted',style:{margin:'3px 0 0'}},summaryParts.join(' · ')))),
        h('div',{className:'yuyu-lp-ops'},
          supported?h('button',{className:'yuyu-btn','data-primary':!active&&!virtualOn,'data-tone':(active||virtualOn)?'danger':undefined,type:'button',disabled:acting,
            onClick:()=>onLowPowerAction?.((active||virtualOn)?'disable':'enable')},
            h(Icon,{name:'power',size:14}),acting?'正在切换…':((active||virtualOn)?'恢复满血模式':'开启低功耗')):null,
          supported&&vddReady?h('button',{className:'yuyu-btn','data-primary':!virtualOn&&active,type:'button',disabled:acting,
            onClick:()=>onLowPowerAction?.(virtualOn?'stopVirtualScreen':'startVirtualScreen',virtualOn?{}:{enableLowPower:true,testSeconds:0}),
            title:'只启用 1080p@60Hz 虚拟屏并彻底断开两块实体屏；连按 3 次 Esc 或按 Ctrl+Alt+空格 / Ctrl+Alt+F12 秒恢复'},
            h(Icon,{name:'monitor',size:14}),virtualOn?'恢复实体双屏':'低功耗 + 虚拟屏真熄屏'):null,
          supported?h('button',{className:'yuyu-btn',type:'button',disabled:acting,
            onClick:()=>onLowPowerAction?.(blackout?'stopBlackout':'startBlackout',blackout?{}:{enableLowPower:true,withVirtualScreen:false}),
            title:'仅启用纯黑遮罩与降频省电，绝不切换虚拟屏'},
            h(Icon,{name:'moon',size:14}),blackout?'停止黑屏':'黑屏遮罩（不切虚拟屏）'):null,
          onOpenSettings?h('button',{className:'yuyu-btn','data-size':'sm',type:'button',onClick:onOpenSettings},
            h(Icon,{name:'settings',size:13}),'设置'):null)),
      (chips.length||vddExtraShown)?h('div',{className:'yuyu-lp-displays'},
        ...chips,
        vddExtraShown?h('button',{className:'yuyu-btn','data-size':'sm',type:'button',disabled:acting,
          onClick:()=>onLowPowerAction?.('hideVirtualDisplay'),
          title:'平时将虚拟屏断开隐形，不占桌面的第 3 块屏'},
          h(Icon,{name:'monitor',size:12}),'隐藏虚拟屏（平时隐形）'):null):null,
      restoreFailed?h('div',{className:'yuyu-alert yuyu-banner',role:'alert',style:{marginTop:8,marginBottom:0,justifyContent:'space-between'}},
        h('span',{className:'yuyu-row',style:{gap:8}},
          h(Icon,{name:'alert',size:14}),
          h('span',null,'实体屏恢复失败：已保留原双屏布局与唤醒热键。',lp.lastError?`（${lp.lastError}）`:'')),
        supported?h('button',{className:'yuyu-btn','data-size':'sm','data-tone':'danger',type:'button',disabled:acting,
          onClick:()=>onLowPowerAction?.('forceRestore')},
          h(Icon,{name:'reset',size:13}),'重试恢复实体屏'):null):null,
      (!restoreFailed&&lp.lastError)?h('div',{className:'yuyu-warn yuyu-banner',role:'status',style:{marginTop:8,marginBottom:0}},
        h(Icon,{name:'alert',size:14}),h('span',null,lp.lastError)):null);
  };

  const LowPowerSettingsCard=({data,busy,onLowPowerAction,onSaveLowPower})=>{
    const lp=data?.lowPower;
    const cfg=data?.capabilities?.lowPower??lp?.config??null;
    const [draftRaw,setDraft]=React.useState(null);
    const baseVerRef=React.useRef(null);
    if(!lp&&!cfg)return null;
    const supported=lp?.supported!==false;
    const active=lp?.active===true;
    const blackout=lp?.blackoutRunning===true;
    const virtualOn=lp?.virtualScreenActive===true;
    const restoreFailed=lp?.restoreFailed===true;
    const testRemainSec=virtualOn?remainingSecOf(lp?.virtualTestUntil):0;
    const vd=lp?.virtualDisplay;
    const vddReady=Boolean(vd?.installed);
    const vddExtraShown=Boolean(vddReady&&vd?.active&&!vd?.onlyVirtual);
    const acting=busy==='lowPower';
    const saving=busy==='lowPowerConfig';
    const defaults={
      preset:cfg?.preset??'balanced',
      lowerRefreshRate:cfg?.lowerRefreshRate!==false,
      targetRefreshHz:cfg?.targetRefreshHz??60,
      keepAwake:cfg?.keepAwake!==false,
      dimInternalDisplay:cfg?.dimInternalDisplay===true,
      targetBrightness:cfg?.targetBrightness??0,
      withBlackout:cfg?.withBlackout===true,
      blackoutDimInternal:cfg?.blackoutDimInternal!==false,
      restoreOnBlackoutExit:cfg?.restoreOnBlackoutExit!==false,
      withVirtualScreen:cfg?.withVirtualScreen===true,
      restoreOnVirtualExit:cfg?.restoreOnVirtualExit!==false,
      restoreOnExit:cfg?.restoreOnExit!==false,
    };
    const draft=draftRaw&&typeof draftRaw==='object'?draftRaw:null;
    const form=draft??defaults;
    const patch=next=>{
      if(baseVerRef.current===null&&Number.isSafeInteger(data?.configVersion))baseVerRef.current=data.configVersion;
      setDraft({...form,...next});
    };
    const schemeName=lp?.activeScheme?.name==='Yuyu Low Power'?'羽羽低功耗挂机（专属方案）':(lp?.activeScheme?.name??'待检测');
    const vddStatusText=!vddReady
      ?'未检测到（可安装开源 Virtual Display Driver）'
      :(virtualOn
        ?`${vd.friendlyName||'VDD by MTT'} · 真熄屏挂机中（连按 3 次 Esc 或 Ctrl+Alt+空格 唤醒）`
        :(vd.active?`${vd.friendlyName||'VDD by MTT'} · 当前作为扩展屏开启（建议点下方隐藏）`:`${vd.friendlyName||'VDD by MTT'} · 已就绪（平时已隐形断开）`));
    const chips=formatDisplayChips(lp?.displays,lp?.savedDisplays);
    return h(Card,{title:'低功耗挂机、虚拟屏真熄屏与黑屏联动',icon:'moon',
      right:h('div',{className:'yuyu-row'},
        h(Tag,{tone:active?'ok':'idle'},active?'低功耗运行中':'正常满血'),
        virtualOn?h(Tag,{tone:'info'},'虚拟屏真熄屏中'):null,
        testRemainSec>0?h(Tag,{tone:'info'},`试用剩余 ${testRemainSec}s`):null,
        restoreFailed?h(Tag,{tone:'err'},'恢复实体屏失败'):null,
        blackout?h(Tag,{tone:'info'},'黑屏遮罩中'):null)},
      h('div',{className:'yuyu-moon-strip'},
        h('img',{src:ASSET_URL.moon,alt:'深夜挂机意境'}),
        h('div',{className:'yuyu-moon-strip-cap'},
          h('strong',{style:{fontSize:14}},'夜间低功耗 · 虚拟屏真熄屏守护'),
          h('span',{style:{fontSize:11.5,opacity:.9}},'开启后界面自动切入静谧省电模式并切换抱小鲸鱼立绘；连按 3 次 Esc 或 Ctrl+Alt+空格 秒唤醒'))),
      h('div',{className:'yuyu-subcard',style:{marginBottom:12,marginTop:0}},
        h('div',{className:'yuyu-subcard-title'},h(Icon,{name:'power',size:14}),'实时状态与一键控制'),
        h(KV,{items:[
          ['当前电源方案',schemeName],
          ['原方案备份',lp?.previousSchemeName?`${lp.previousSchemeName}（恢复时原样切回，不改原方案）`:'未激活（保持原平衡方案）'],
          ['虚拟显示器',vddStatusText],
          testRemainSec>0?['真熄屏试用',`运行中（剩余 ${testRemainSec} 秒，到期自动亮屏）`]:null,
          ['防休眠保活',lp?.keepAwakeActive?'已开启（不睡眠、合盖不掉线）':'未开启'],
          ['黑屏遮罩',blackout?'运行中（按 Esc / 空格 / 双击屏幕唤醒）':'未开启'],
          lp?.activatedAt?['开启于',fmtTime(lp.activatedAt)]:null,
        ]}),
        chips.length?h('div',{className:'yuyu-lp-displays'},...chips):null,
        restoreFailed?h('div',{className:'yuyu-alert yuyu-banner',role:'alert',style:{marginTop:8,marginBottom:0,justifyContent:'space-between'}},
          h('span',{className:'yuyu-row',style:{gap:8}},
            h(Icon,{name:'alert',size:14}),
            h('span',null,'实体屏恢复失败：已保留原双屏布局与唤醒热键。',lp?.lastError?`（${lp.lastError}）`:'')),
          supported?h('button',{className:'yuyu-btn','data-size':'sm','data-tone':'danger',type:'button',disabled:acting||saving,
            onClick:()=>onLowPowerAction?.('forceRestore')},
            h(Icon,{name:'reset',size:13}),'重试恢复实体屏'):null):null,
        (!restoreFailed&&lp?.lastError)?h('div',{className:'yuyu-warn yuyu-banner',role:'status',style:{marginTop:8,marginBottom:0}},
          h(Icon,{name:'alert',size:14}),h('span',null,lp.lastError)):null,
        h('div',{className:'yuyu-row',style:{marginTop:10}},
          supported?h('button',{className:'yuyu-btn','data-primary':!active&&!virtualOn,'data-tone':(active||virtualOn)?'danger':undefined,type:'button',disabled:acting||saving,
            onClick:()=>onLowPowerAction?.((active||virtualOn)?'disable':'enable')},
            h(Icon,{name:'power',size:14}),acting?'正在切换…':((active||virtualOn)?'恢复满血模式':'开启低功耗')):null,
          supported&&vddReady?h('button',{className:'yuyu-btn',type:'button',disabled:acting||saving,
            onClick:()=>onLowPowerAction?.(virtualOn?'stopVirtualScreen':'startVirtualScreen',virtualOn?{}:{enableLowPower:true,testSeconds:0})},
            h(Icon,{name:'monitor',size:14}),virtualOn?'恢复实体双屏':'低功耗 + 虚拟屏真熄屏'):null,
          supported&&vddReady&&!virtualOn?h('button',{className:'yuyu-btn',type:'button',disabled:acting||saving,
            onClick:()=>onLowPowerAction?.('startVirtualScreen',{enableLowPower:true,testSeconds:15}),
            title:'安全试用 15 秒：自动熄灭两块实体屏，15 秒后自动亮屏恢复，也可随时连按 3 次 Esc 或 Ctrl+Alt+空格 提前唤醒'},
            h(Icon,{name:'shield',size:14}),'15 秒安全试用真熄屏'):null,
          supported&&vddExtraShown?h('button',{className:'yuyu-btn',type:'button',disabled:acting||saving,
            onClick:()=>onLowPowerAction?.('hideVirtualDisplay')},
            h(Icon,{name:'monitor',size:14}),'隐藏虚拟屏（平时隐形）'):null,
          supported?h('button',{className:'yuyu-btn',type:'button',disabled:acting||saving,
            onClick:()=>onLowPowerAction?.(blackout?'stopBlackout':'startBlackout',blackout?{}:{enableLowPower:true,withVirtualScreen:false}),
            title:'仅启用纯黑遮罩与降频省电，绝不切换虚拟屏'},
            h(Icon,{name:'moon',size:14}),blackout?'停止黑屏遮罩':'低功耗 + 黑屏遮罩（不切虚拟屏）'):null,
          supported?h('button',{className:'yuyu-btn',type:'button',disabled:acting||saving,
            onClick:()=>onLowPowerAction?.('status',{probe:true})},
            h(Icon,{name:'refresh',size:14}),'刷新检测'):null,
          supported?h('button',{className:'yuyu-btn','data-tone':'danger',type:'button',disabled:acting||saving,
            onClick:()=>onLowPowerAction?.('forceRestore')},
            h(Icon,{name:'reset',size:14}),'强制恢复满血与双屏'):null)),
      h('form',{onSubmit:async e=>{
        e.preventDefault();
        const ok=await onSaveLowPower?.({
          preset:form.preset,
          lowerRefreshRate:form.lowerRefreshRate,
          targetRefreshHz:Number(form.targetRefreshHz),
          keepAwake:form.keepAwake,
          dimInternalDisplay:form.dimInternalDisplay,
          targetBrightness:Number(form.targetBrightness),
          withBlackout:form.withBlackout,
          blackoutDimInternal:form.blackoutDimInternal,
          restoreOnBlackoutExit:form.restoreOnBlackoutExit,
          withVirtualScreen:form.withVirtualScreen,
          restoreOnVirtualExit:form.restoreOnVirtualExit,
          restoreOnExit:form.restoreOnExit,
        },baseVerRef.current);
        if(ok){baseVerRef.current=null;setDraft(null);}
      }},
        h('div',{className:'yuyu-subcard',style:{marginBottom:12}},
          h('div',{className:'yuyu-subcard-title'},h(Icon,{name:'zap',size:14}),'CPU 节能档位（独立电源方案，不改动原平衡方案）'),
          h('div',{className:'yuyu-lp-presets',role:'group','aria-label':'CPU 节能档位'},
            ...LOW_POWER_PRESET_CARDS.map(item=>h('button',{
              key:item.id,type:'button',className:'yuyu-lp-preset','aria-pressed':form.preset===item.id,
              disabled:acting||saving,onClick:()=>patch({preset:item.id}),
            },
              h('span',{className:'yuyu-lp-preset-title'},item.label,item.tag?h(Tag,{tone:'info'},item.tag):null),
              h('span',{className:'yuyu-lp-preset-sub'},item.sub)))),
          h('div',{className:'yuyu-setting-list'},
            h(SwitchRow,{checked:form.lowerRefreshRate,onChange:v=>patch({lowerRefreshRate:v}),
              label:'同步降低屏幕刷新率',hint:'挂机时动态降至目标刷新率（不改注册表），退出自动恢复原高刷'}),
            h(SwitchRow,{checked:form.keepAwake,onChange:v=>patch({keepAwake:v}),
              label:'防休眠与合盖保活',hint:'挂机期间防止系统自动睡眠或熄屏锁屏，保证羽羽不断线'}),
            h(SwitchRow,{checked:form.dimInternalDisplay,onChange:v=>patch({dimInternalDisplay:v}),
              label:'仅低功耗模式下也调低笔记本亮度',hint:'默认保持原亮度不变；开启后将在无黑屏遮罩时也调暗内置屏，退出自动恢复'}),
            h(SwitchRow,{checked:form.restoreOnExit,onChange:v=>patch({restoreOnExit:v}),
              label:'退出 DSH 时自动恢复满血模式',hint:'防止关掉 DSH 去打游戏时忘了关闭低功耗模式'})),
          h('div',{className:'yuyu-num-grid'},
            h(NumField,{label:'目标刷新率',min:30,max:144,value:form.targetRefreshHz,onChange:v=>patch({targetRefreshHz:v}),unit:'Hz'}),
            h(NumField,{label:'调暗目标亮度',min:0,max:100,value:form.targetBrightness,onChange:v=>patch({targetBrightness:v}),unit:'%'}))),
        h('div',{className:'yuyu-subcard',style:{marginBottom:12}},
          h('div',{className:'yuyu-subcard-title'},h(Icon,{name:'monitor',size:14}),'虚拟屏真熄屏（开盖通风 · 两块实体屏彻底断电）'),
          h('p',{className:'yuyu-muted',style:{margin:'0 0 8px'}},'开启后系统只运行 1080p@60Hz 虚拟屏，笔记本内屏彻底熄灭断背光、外接屏自动待机，无需合盖。4 重防呆保险：随时连按 3 次 Esc 或按 Ctrl+Alt+空格 / Ctrl+Alt+F12 / Ctrl+Alt+W 秒唤醒、支持 15 秒安全试用、退出 DSH 必恢复、也可手机 UU 远程或 Win+P 兜底。'),
          h('div',{className:'yuyu-setting-list'},
            h(SwitchRow,{checked:form.withVirtualScreen,onChange:v=>patch({withVirtualScreen:v,...(v?{withBlackout:false}:{})}),
              label:'点击「开启低功耗」时自动切到虚拟屏真熄屏',hint:'开启后无需再叠黑屏遮罩；日常切回后虚拟屏会自动断开隐形'}),
            h(SwitchRow,{checked:form.restoreOnVirtualExit,onChange:v=>patch({restoreOnVirtualExit:v}),
              label:'按热键唤醒实体双屏时同步恢复满血模式',hint:'连按 3 次 Esc 或按 Ctrl+Alt+空格 亮屏后直接恢复原电源方案与高刷'}))),
        h('div',{className:'yuyu-subcard'},
          h('div',{className:'yuyu-subcard-title'},h(Icon,{name:'moon',size:14}),'与黑屏遮罩联动（备用）'),
          h('div',{className:'yuyu-setting-list'},
            h(SwitchRow,{checked:form.withBlackout,onChange:v=>patch({withBlackout:v,...(v?{withVirtualScreen:false}:{})}),
              label:'点击「开启低功耗」时自动联动黑屏遮罩',hint:'全屏纯黑窗口护屏，按 Esc / 空格 / 双击任意位置立即唤醒'}),
            h(SwitchRow,{checked:form.blackoutDimInternal,onChange:v=>patch({blackoutDimInternal:v}),
              label:'黑屏遮罩时同步把笔记本背光拉到最低',hint:'彻底消除背光漏光，退出黑屏自动恢复原始亮度'}),
            h(SwitchRow,{checked:form.restoreOnBlackoutExit,onChange:v=>patch({restoreOnBlackoutExit:v}),
              label:'退出黑屏遮罩时同步恢复满血模式',hint:'按 Esc 或双击唤醒屏幕后，直接自动切回原电源方案和原高刷新率'}))),
        h('div',{className:'yuyu-form-footer'},
          h('button',{className:'yuyu-btn','data-primary':true,type:'submit',disabled:acting||saving},
            h(Icon,{name:'check',size:14}),saving?'正在保存…':'保存低功耗设置'),
          h('span',{className:'yuyu-muted'},'保存不会重启微信连接；若当前已开启低功耗，新参数会立即生效。'))));
  };

  const LOCAL_LLM_SLEEP_PRESETS=[
    {sec:0,label:'不休眠'},
    {sec:300,label:'5 分钟'},
    {sec:600,label:'10 分钟（推荐）'},
    {sec:1800,label:'30 分钟'},
  ];

  const fmtSleepIdle=sec=>{
    const n=Number(sec)||0;
    if(n<=0)return '不自动休眠';
    if(n%60===0)return `${n/60} 分钟闲置休眠`;
    return `${n} 秒闲置休眠`;
  };

  const LocalLlmFormFields=({cfg,configVersion,busy,saving,onSaveLocalLlm,compact=false})=>{
    const [draftRaw,setDraft]=React.useState(null);
    const baseVerRef=React.useRef(null);
    const defaults={
      enabled:cfg?.enabled===true,
      autoStopOnExit:cfg?.autoStopOnExit!==false,
      serverBin:cfg?.serverBin??'D:\\yuyu-train\\tools\\llama-cpp\\llama-server.exe',
      modelPath:cfg?.modelPath??'D:\\yuyu-train\\outputs\\yuyu-qwen3-8b-v1-Q5_K_M.gguf',
      alias:cfg?.alias??'yuyu-qwen3-8b',
      host:cfg?.host??'127.0.0.1',
      port:cfg?.port??8080,
      ctxSize:cfg?.ctxSize??32768,
      gpuLayers:cfg?.gpuLayers??99,
      kvCacheTypeK:cfg?.kvCacheTypeK??'q8_0',
      kvCacheTypeV:cfg?.kvCacheTypeV??'q8_0',
      sleepIdleSeconds:cfg?.sleepIdleSeconds??600,
      reasoningOff:cfg?.reasoningOff!==false,
    };
    const draft=draftRaw&&typeof draftRaw==='object'?draftRaw:null;
    const form=draft??defaults;
    const patch=next=>{
      if(baseVerRef.current===null&&Number.isSafeInteger(configVersion))baseVerRef.current=configVersion;
      setDraft({...form,...next});
    };
    return h('form',{onSubmit:async e=>{
      e.preventDefault();
      const ok=await onSaveLocalLlm?.({
        enabled:form.enabled,
        autoStopOnExit:form.autoStopOnExit,
        serverBin:String(form.serverBin??'').trim(),
        modelPath:String(form.modelPath??'').trim(),
        alias:String(form.alias??'').trim(),
        host:String(form.host??'127.0.0.1').trim(),
        port:Number(form.port),
        ctxSize:Number(form.ctxSize),
        gpuLayers:Number(form.gpuLayers),
        kvCacheTypeK:form.kvCacheTypeK,
        kvCacheTypeV:form.kvCacheTypeV,
        sleepIdleSeconds:Number(form.sleepIdleSeconds),
        reasoningOff:form.reasoningOff,
      },baseVerRef.current);
      if(ok){baseVerRef.current=null;setDraft(null);}
    }},
      h('div',{className:'yuyu-setting-list',style:{marginBottom:10}},
        h(SwitchRow,{checked:form.enabled,disabled:busy||saving,onChange:v=>patch({enabled:v}),
          label:'随 DSH 启动自动拉起本地模型',hint:'打开 DSH 时自动后台无窗启动本地羽羽推理服务（不弹黑窗）'}),
        h(SwitchRow,{checked:form.autoStopOnExit,disabled:busy||saving,onChange:v=>patch({autoStopOnExit:v}),
          label:'退出 DSH 时自动停止本地模型',hint:'关闭 DSH 时释放显存；若服务由外部窗口手动启动则不会误杀'}),
        h(SwitchRow,{checked:form.reasoningOff,disabled:busy||saving,onChange:v=>patch({reasoningOff:v}),
          label:'默认关闭思考模式（--reasoning off）',hint:'与羽羽微调格式保持一致，避免输出思考过程或拖慢回复'})),
      h('div',{className:'yuyu-row',style:{gap:6,marginBottom:10,flexWrap:'wrap'}},
        h('span',{className:'yuyu-muted',style:{fontSize:12}},'闲置自动休眠卸载显存：'),
        ...LOCAL_LLM_SLEEP_PRESETS.map(p=>h('button',{
          key:p.sec,type:'button',className:'yuyu-pill','aria-pressed':Number(form.sleepIdleSeconds)===p.sec,
          disabled:busy||saving,onClick:()=>patch({sleepIdleSeconds:p.sec}),
        },p.label))),
      h('div',{className:'yuyu-num-grid',style:{marginBottom:10}},
        h(NumField,{label:'闲置休眠秒数（0 为关闭）',min:0,max:86400,value:form.sleepIdleSeconds,onChange:v=>patch({sleepIdleSeconds:v}),unit:'秒'}),
        h(NumField,{label:'上下文窗口（ctx）',min:4096,max:131072,value:form.ctxSize,onChange:v=>patch({ctxSize:v}),unit:'tok'}),
        h(NumField,{label:'监听端口',min:1024,max:65535,value:form.port,onChange:v=>patch({port:v}),unit:''}),
        h(NumField,{label:'GPU 卸载层数（-ngl）',min:0,max:999,value:form.gpuLayers,onChange:v=>patch({gpuLayers:v}),unit:'层'})),
      !compact?h('div',{className:'yuyu-grid-2',style:{gap:10,marginBottom:10}},
        h('label',{className:'yuyu-field'},
          h('span',{className:'yuyu-field-label'},'K 缓存量化（--cache-type-k）'),
          h('select',{className:'yuyu-input',value:form.kvCacheTypeK,disabled:busy||saving,onChange:e=>patch({kvCacheTypeK:e.target.value})},
            h('option',{value:'q8_0'},'q8_0（推荐·均衡）'),
            h('option',{value:'q4_0'},'q4_0（更省显存）'),
            h('option',{value:'f16'},'f16（无损·占显存）'))),
        h('label',{className:'yuyu-field'},
          h('span',{className:'yuyu-field-label'},'V 缓存量化（--cache-type-v）'),
          h('select',{className:'yuyu-input',value:form.kvCacheTypeV,disabled:busy||saving,onChange:e=>patch({kvCacheTypeV:e.target.value})},
            h('option',{value:'q8_0'},'q8_0（推荐·均衡）'),
            h('option',{value:'q4_0'},'q4_0（省 ~600MB 显存）'),
            h('option',{value:'f16'},'f16（无损·占显存）')))):null,
      h('div',{style:{display:'grid',gap:8,marginBottom:10}},
        h('label',{className:'yuyu-field'},
          h('span',{className:'yuyu-field-label'},'模型别名（需与 cordis.patch.yml 的 model id 一致）'),
          h('input',{className:'yuyu-input',type:'text',value:form.alias,disabled:busy||saving,onChange:e=>patch({alias:e.target.value})})),
        h('label',{className:'yuyu-field'},
          h('span',{className:'yuyu-field-label'},'llama-server.exe 路径'),
          h('input',{className:'yuyu-input',type:'text',value:form.serverBin,disabled:busy||saving,onChange:e=>patch({serverBin:e.target.value})})),
        h('label',{className:'yuyu-field'},
          h('span',{className:'yuyu-field-label'},'GGUF 模型文件路径'),
          h('input',{className:'yuyu-input',type:'text',value:form.modelPath,disabled:busy||saving,onChange:e=>patch({modelPath:e.target.value})}))),
      h('div',{className:'yuyu-form-footer'},
        h('button',{className:'yuyu-btn','data-primary':true,type:'submit',disabled:busy||saving},
          h(Icon,{name:'check',size:14}),saving?'正在保存…':'保存本地模型设置'),
        h('span',{className:'yuyu-muted'},'保存不会重启微信连接；若本地服务正在运行，点「重启本地模型」即可应用新参数。')));
  };

  const LocalLlmQuickCard=({data,busy,onLocalLlmAction,onSaveLocalLlm,onOpenSettings})=>{
    const llm=data?.localLlm;
    if(!llm)return null;
    const cfg=data?.capabilities?.localLlm??llm.config??{};
    const running=llm.running===true;
    const managed=llm.managed===true;
    const ext=llm.externalRunning===true;
    const dirty=llm.configDirty===true;
    const acting=busy==='localLlm';
    const saving=busy==='localLlmConfig';
    const filesOk=llm.filesReady?.serverBin!==false&&llm.filesReady?.modelPath!==false;
    const statusText=managed?'运行中（羽羽托管）':(ext?'运行中（外部进程）':(filesOk?'未启动':'路径缺失'));
    const statusTone=running?'ok':(filesOk?'idle':'warn');
    const activeAddr=(llm.baseUrl||`http://${cfg.host||'127.0.0.1'}:${cfg.port??8080}/v1`).replace(/^https?:\/\//,'').replace(/\/v1$/,'');
    const pendingAddr=llm.pendingBaseUrl?llm.pendingBaseUrl.replace(/^https?:\/\//,'').replace(/\/v1$/,''):null;
    const summaryParts=[
      `模型：${cfg.alias||'yuyu-qwen3-8b'}`,
      `生效地址：${activeAddr}`,
      ...(dirty&&pendingAddr&&pendingAddr!==activeAddr?[`待重启新地址：${pendingAddr}`]:[]),
      `上下文：${Number(cfg.ctxSize??32768).toLocaleString()}`,
      fmtSleepIdle(cfg.sleepIdleSeconds??600),
      cfg.enabled?'随 DSH 自启：开':'随 DSH 自启：关',
    ];
    const gpu=llm.gpu;
    return h('section',{className:'yuyu-card yuyu-lp-bar','data-active':running?'true':'false'},
      h('div',{className:'yuyu-lp-head'},
        h('div',{className:'yuyu-lp-meta'},
          h('span',{className:'yuyu-icon-tile'},h(Icon,{name:'core',size:16})),
          h('div',{style:{minWidth:0}},
            h('div',{className:'yuyu-row',style:{gap:7}},
              h('h2',{style:{margin:0,fontSize:14.5,fontWeight:650}},'本地羽羽模型'),
              h(Tag,{tone:statusTone},statusText),
              dirty?h(Tag,{tone:'warn'},'配置已改 · 待重启生效'):null,
              Number(cfg.sleepIdleSeconds)>0?h(Tag,{tone:'info'},fmtSleepIdle(cfg.sleepIdleSeconds)):null),
            h('p',{className:'yuyu-muted',style:{margin:'3px 0 0'}},summaryParts.join(' · ')))),
        h('div',{className:'yuyu-lp-ops'},
          !running?h('button',{className:'yuyu-btn','data-primary':true,type:'button',disabled:acting||saving||!filesOk,
            onClick:()=>onLocalLlmAction?.('start')},
            h(Icon,{name:'play',size:14}),acting?'正在启动…':'启动本地模型'):null,
          managed?h('button',{className:'yuyu-btn','data-primary':dirty,type:'button',disabled:acting||saving,
            onClick:()=>onLocalLlmAction?.('restart')},
            h(Icon,{name:'refresh',size:14}),acting?'正在重启…':'重启本地模型'):null,
          managed?h('button',{className:'yuyu-btn','data-tone':'danger',type:'button',disabled:acting||saving,
            onClick:()=>onLocalLlmAction?.('stop')},
            h(Icon,{name:'pause',size:14}),'停止释放显存'):null,
          h('button',{className:'yuyu-btn','data-size':'sm',type:'button',disabled:acting||saving,
            onClick:()=>onLocalLlmAction?.('status',{probe:true})},
            h(Icon,{name:'activity',size:13}),'刷新显存/状态'),
          onOpenSettings?h('button',{className:'yuyu-btn','data-size':'sm',type:'button',onClick:onOpenSettings},
            h(Icon,{name:'settings',size:13}),'全部设置'):null)),
      ext?h('p',{className:'yuyu-muted',style:{margin:'8px 0 0',fontSize:12}},'检测到端口已有外部 llama-server 在运行；关闭外部黑窗后可点击「启动本地模型」改由羽羽主页一键托管。'):null,
      llm.lastError?h('div',{className:'yuyu-warn yuyu-banner',role:'status',style:{marginTop:8,marginBottom:0}},
        h(Icon,{name:'alert',size:14}),h('span',null,llm.lastError)):null,
      h('details',{className:'yuyu-disclosure',style:{marginTop:10,marginBottom:0}},
        h('summary',null,
          h('span',{className:'yuyu-row'},h(Icon,{name:'settings',size:14}),'启动、显存与闲置休眠参数（随 DSH 自启 / GPU 指标 / 模型路径）'),
          h(Icon,{name:'chevron',size:14,className:'yuyu-disclosure-chev'})),
        h('div',{className:'yuyu-disclosure-body'},
          gpu?h('div',{className:'yuyu-lp-displays',style:{marginBottom:10,marginTop:10}},
            h('span',{className:'yuyu-chip'},`GPU ${gpu.tempC??'—'}°C · ${gpu.powerW??'—'}W · ${gpu.pstate||'—'}`),
            h('span',{className:'yuyu-chip'},`显存 ${gpu.vramUsedMiB??'—'} / ${gpu.vramTotalMiB??'—'} MiB`)):null,
          h(LocalLlmFormFields,{cfg,configVersion:data?.configVersion,busy:acting,saving,onSaveLocalLlm,compact:false}))));
  };

  const LocalLlmSettingsCard=({data,busy,onLocalLlmAction,onSaveLocalLlm})=>{
    const llm=data?.localLlm;
    const cfg=data?.capabilities?.localLlm??llm?.config??null;
    if(!llm&&!cfg)return null;
    const running=llm?.running===true;
    const managed=llm?.managed===true;
    const acting=busy==='localLlm';
    const saving=busy==='localLlmConfig';
    return h(Card,{title:'本地羽羽模型服务（llama-server）',icon:'core',
      right:h('div',{className:'yuyu-row'},
        h(Tag,{tone:running?'ok':'idle'},managed?'羽羽托管运行中':(running?'外部运行中':'未启动')),
        llm?.configDirty?h(Tag,{tone:'warn'},'待重启生效'):null)},
      h('div',{className:'yuyu-subcard',style:{marginBottom:12,marginTop:0}},
        h('div',{className:'yuyu-subcard-title'},h(Icon,{name:'activity',size:14}),'服务状态与控制'),
        h(KV,{items:[
          ['生效接口地址',llm?.baseUrl??`http://${cfg?.host??'127.0.0.1'}:${cfg?.port??8080}/v1`],
          llm?.configDirty?['待重启新配置',llm?.pendingBaseUrl&&llm.pendingBaseUrl!==llm?.baseUrl?`${llm.pendingBaseUrl}（重启本地模型后生效）`:'服务程序或启动参数已修改，请重启本地模型']:null,
          ['健康状态',llm?.health??'offline'],
          llm?.pid?['进程 PID',String(llm.pid)]:null,
          llm?.startedAt?['启动于',fmtTime(llm.startedAt)]:null,
          llm?.gpu?['GPU 实时',`${llm.gpu.tempC??'—'}°C · ${llm.gpu.powerW??'—'}W · 显存 ${llm.gpu.vramUsedMiB}/${llm.gpu.vramTotalMiB} MiB (${llm.gpu.pstate||'—'})`]:null,
        ]}),
        llm?.lastError?h('div',{className:'yuyu-warn yuyu-banner',role:'status',style:{marginTop:8,marginBottom:0}},
          h(Icon,{name:'alert',size:14}),h('span',null,llm.lastError)):null,
        h('div',{className:'yuyu-row',style:{marginTop:10}},
          !running?h('button',{className:'yuyu-btn','data-primary':true,type:'button',disabled:acting||saving,onClick:()=>onLocalLlmAction?.('start')},
            h(Icon,{name:'play',size:14}),acting?'正在启动…':'启动本地模型'):null,
          managed?h('button',{className:'yuyu-btn',type:'button',disabled:acting||saving,onClick:()=>onLocalLlmAction?.('restart')},
            h(Icon,{name:'refresh',size:14}),'重启本地模型'):null,
          managed?h('button',{className:'yuyu-btn','data-tone':'danger',type:'button',disabled:acting||saving,onClick:()=>onLocalLlmAction?.('stop')},
            h(Icon,{name:'pause',size:14}),'停止释放显存'):null,
          h('button',{className:'yuyu-btn',type:'button',disabled:acting||saving,onClick:()=>onLocalLlmAction?.('status',{probe:true})},
            h(Icon,{name:'refresh',size:14}),'刷新检测'))),
      h(LocalLlmFormFields,{cfg,configVersion:data?.configVersion,busy:acting,saving,onSaveLocalLlm,compact:false}));
  };

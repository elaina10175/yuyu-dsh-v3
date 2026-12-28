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
    const isVirtualFail=Boolean(lp.virtualScreenActive||!lp.lastError||/物理显示器|实体屏|虚拟屏/.test(String(lp.lastError)));
    const testRemainSec=virtualOn?remainingSecOf(lp.virtualTestUntil):0;
    const acting=busy==='lowPower';
    const schemeName=lp.activeScheme?.name==='Yuyu Low Power'?'羽羽低功耗挂机':(lp.activeScheme?.name??(active?'羽羽低功耗挂机':'默认电源方案'));
    const chips=formatDisplayChips(lp.displays,lp.savedDisplays);
    const summaryParts=[
      `电源：${schemeName}`,
      active?(lp.presetSummary||'已降频省电'):`目标档位：${lp.presetLabel||'均衡省电'}`,
      virtualOn?'实体显示器已断电 · 连按 3 次 Esc 或 Ctrl+Alt+空格 唤醒':(lp.config?.lowerRefreshRate!==false?`挂机降 ${lp.config?.targetRefreshHz??60}Hz`:'刷新率不变'),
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
              restoreFailed?h(Tag,{tone:'err'},isVirtualFail?'恢复实体屏失败':'部分状态待恢复'):null,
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
            title:'只启用 1080p@60Hz 虚拟屏并断开实体显示器；连按 3 次 Esc 或按 Ctrl+Alt+空格 / Ctrl+Alt+F12 / Ctrl+Alt+W 秒恢复'},
            h(Icon,{name:'monitor',size:14}),virtualOn?'恢复实体显示器':'低功耗 + 虚拟屏真熄屏'):null,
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
          h('span',null,isVirtualFail?'实体显示器恢复失败：已保留原显示布局与唤醒热键（也可按 Win+P 切回实体屏）。':'部分硬件状态未自动恢复（已保留原配置，可点击右侧重试）。',lp.lastError?`（${lp.lastError}）`:'')),
        supported?h('button',{className:'yuyu-btn','data-size':'sm','data-tone':'danger',type:'button',disabled:acting,
          onClick:()=>onLowPowerAction?.('forceRestore')},
          h(Icon,{name:'reset',size:13}),isVirtualFail?'重试恢复实体屏':'重试恢复'):null):null,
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
    const isVirtualFail=Boolean(lp?.virtualScreenActive||!lp?.lastError||/物理显示器|实体屏|虚拟屏/.test(String(lp?.lastError)));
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
        restoreFailed?h(Tag,{tone:'err'},isVirtualFail?'恢复实体屏失败':'部分状态待恢复'):null,
        blackout?h(Tag,{tone:'info'},'黑屏遮罩中'):null)},
      h('div',{className:'yuyu-moon-strip'},
        h('img',{src:assetUrl(data,'moon'),alt:'深夜挂机意境',onError:assetOnError('moon')}),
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
            h('span',null,isVirtualFail?'实体显示器恢复失败：已保留原显示布局与唤醒热键（也可按 Win+P 切回实体屏）。':'部分硬件状态未自动恢复（已保留原配置，可点击右侧重试）。',lp?.lastError?`（${lp.lastError}）`:'')),
          supported?h('button',{className:'yuyu-btn','data-size':'sm','data-tone':'danger',type:'button',disabled:acting||saving,
            onClick:()=>onLowPowerAction?.('forceRestore')},
            h(Icon,{name:'reset',size:13}),isVirtualFail?'重试恢复实体屏':'重试恢复'):null):null,
        (!restoreFailed&&lp?.lastError)?h('div',{className:'yuyu-warn yuyu-banner',role:'status',style:{marginTop:8,marginBottom:0}},
          h(Icon,{name:'alert',size:14}),h('span',null,lp.lastError)):null,
        h('div',{className:'yuyu-row',style:{marginTop:10}},
          supported?h('button',{className:'yuyu-btn','data-primary':!active&&!virtualOn,'data-tone':(active||virtualOn)?'danger':undefined,type:'button',disabled:acting||saving,
            onClick:()=>onLowPowerAction?.((active||virtualOn)?'disable':'enable')},
            h(Icon,{name:'power',size:14}),acting?'正在切换…':((active||virtualOn)?'恢复满血模式':'开启低功耗')):null,
          supported&&vddReady?h('button',{className:'yuyu-btn',type:'button',disabled:acting||saving,
            onClick:()=>onLowPowerAction?.(virtualOn?'stopVirtualScreen':'startVirtualScreen',virtualOn?{}:{enableLowPower:true,testSeconds:0})},
            h(Icon,{name:'monitor',size:14}),virtualOn?'恢复实体显示器':'低功耗 + 虚拟屏真熄屏'):null,
          supported&&vddReady&&!virtualOn?h('button',{className:'yuyu-btn',type:'button',disabled:acting||saving,
            onClick:()=>onLowPowerAction?.('startVirtualScreen',{enableLowPower:true,testSeconds:15}),
            title:'安全试用 15 秒：自动熄灭实体显示器，15 秒后自动亮屏恢复，也可随时连按 3 次 Esc 或 Ctrl+Alt+空格 提前唤醒'},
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
            h(Icon,{name:'reset',size:14}),'强制恢复满血与实体显示器'):null)),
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
          withVirtualScreen:vddReady?form.withVirtualScreen:false,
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
          h('div',{className:'yuyu-row',style:{justifyContent:'space-between',flexWrap:'wrap',gap:6,marginBottom:6}},
            h('div',{className:'yuyu-subcard-title',style:{marginBottom:0}},h(Icon,{name:'monitor',size:14}),'虚拟屏真熄屏（可选扩展 · 实体显示器彻底断电挂机）'),
            h(Tag,{tone:vddReady?'ok':'warn'},vddReady?'开源 VDD 驱动已就绪':'未安装虚拟屏驱动（可选）')),
          h('p',{className:'yuyu-muted',style:{margin:'0 0 8px'}},'开启后系统只运行 1080p@60Hz 虚拟显示器，笔记本内屏彻底熄灭断背光、外接实体显示器自动待机，无需合盖。不安装此驱动完全不影响羽羽聊天、微信回复、常规低功耗降频与黑屏遮罩。'),
          !vddReady?h('div',{className:'yuyu-banner',style:{margin:'0 0 10px',flexDirection:'column',alignItems:'flex-start',gap:8,background:'rgba(59,130,246,0.06)',borderColor:'rgba(59,130,246,0.28)'}},
            h('div',{style:{fontSize:12.5}},'如需体验虚拟屏真熄屏，请先前往 GitHub 官方仓库下载并安装第三方开源驱动 ',h('strong',null,'Virtual Display Driver（MTT VDD）'),'（安装需 Windows 管理员确认），安装完成后点击下方重新检测即可自动启用：'),
            h('div',{className:'yuyu-row',style:{flexWrap:'wrap',gap:8}},
              h('a',{href:'https://github.com/VirtualDrivers/Virtual-Display-Driver/releases',target:'_blank',rel:'noopener noreferrer',className:'yuyu-btn','data-size':'sm','data-primary':true,style:{textDecoration:'none'}},
                h(Icon,{name:'download',size:13}),'前往下载 Virtual Display Driver（GitHub 官方）'),
              supported?h('button',{type:'button',className:'yuyu-btn','data-size':'sm',disabled:acting||saving,
                onClick:()=>onLowPowerAction?.('status',{probe:true})},
                h(Icon,{name:'refresh',size:13}),'我已安装，重新检测'):null)):null,
          h('div',{className:'yuyu-warn yuyu-banner',style:{margin:'0 0 10px',flexDirection:'column',alignItems:'flex-start',gap:5,fontSize:12}},
            h('strong',{style:{fontSize:12.5}},'⚠️ 切回实体显示器的方法（使用前务必先记牢）'),
            h('div',null,'1. 羽羽内置秒唤醒热键：随时连续按 ',h('strong',null,'3 次 Esc'),'，或按 ',h('strong',null,'Ctrl + Alt + 空格'),' / ',h('strong',null,'Ctrl + Alt + F12'),' / ',h('strong',null,'Ctrl + Alt + W'),' 立即切回实体显示器；'),
            h('div',null,'2. 首次强烈建议先点上方 ',h('strong',null,'「15 秒安全试用真熄屏」'),'：到期自动亮屏恢复，确认本机显卡和显示器兼容后再长期开启；'),
            h('div',null,'3. Windows 原生盲操兜底：若程序异常退出导致未自动亮屏，请按 ',h('strong',null,'Win + P'),' → 按方向键上下切换投影模式并按 ',h('strong',null,'Enter'),'（或按 ',h('strong',null,'Win + Ctrl + Shift + B'),' 重置显卡驱动）；'),
            h('div',null,'4. 终极兜底：通过手机远程桌面切回显示器，或直接重启电脑（重启后自动恢复实体显示器输出）。'),
            h('div',{className:'yuyu-muted',style:{marginTop:2,fontSize:11.5}},
              '免责声明：Virtual Display Driver（MTT VDD）为第三方开源 Windows 显示驱动，不属于羽羽本体，需由您自行前往官方仓库下载并授权安装。修改系统显示拓扑可能因不同显卡驱动、笔记本双显卡切换或外接显示器兼容性差异导致短暂黑屏、分辨率变化或桌面图标重排；请务必在保存好当前工作并熟记上述切回实体显示器方法后谨慎启用，因安装第三方驱动或切换显示拓扑引发的异常风险由使用者自行承担。')),
          h('div',{className:'yuyu-setting-list'},
            h(SwitchRow,{checked:vddReady&&form.withVirtualScreen,disabled:!vddReady||acting||saving,onChange:v=>patch({withVirtualScreen:v,...(v?{withBlackout:false}:{})}),
              label:'点击「开启低功耗」时自动切到虚拟屏真熄屏',hint:vddReady?'开启后无需再叠黑屏遮罩；日常切回后虚拟屏会自动断开隐形':(form.withVirtualScreen?'未检测到 VDD 驱动：点击下方保存将自动清除原有虚拟屏联动，不影响普通低功耗模式':'请先安装 Virtual Display Driver 并点击「我已安装，重新检测」后再启用')}),
            h(SwitchRow,{checked:form.restoreOnVirtualExit,disabled:!vddReady||acting||saving,onChange:v=>patch({restoreOnVirtualExit:v}),
              label:'按热键唤醒实体显示器时同步恢复满血模式',hint:'连按 3 次 Esc 或按 Ctrl+Alt+空格 亮屏后直接恢复原电源方案与高刷'}))),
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

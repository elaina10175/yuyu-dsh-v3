  // ---------------------------------------------------------------- 基础 UI 原语与 2.5D 角色迎宾卡
  const Icon=({name,size=16,className})=>{
    const shapes=ICON_PATHS[name];
    if(!shapes)return null;
    return h('svg',{
      width:size,height:size,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor',
      strokeWidth:'1.75',strokeLinecap:'round',strokeLinejoin:'round',
      className:className?'yuyu-icon '+className:'yuyu-icon','aria-hidden':'true'
    },...shapes.map(([tag,attrs],i)=>h(tag,{key:i,...attrs})));
  };

  const Tag=props=>h('span',{className:'yuyu-tag','data-tone':props.tone??'idle',title:props.title},
    h('span',{className:'yuyu-dot','aria-hidden':'true'}),props.children);

  const Card=props=>h('section',{className:props.className?'yuyu-card '+props.className:'yuyu-card',id:props.id},
    props.title?h('div',{className:'yuyu-card-head'},
      h('div',{className:'yuyu-card-title'},
        props.icon?h('span',{className:'yuyu-icon-tile'},h(Icon,{name:props.icon,size:15})):null,
        h('h2',null,props.title)),
      props.right??null):null,
    props.children);

  const KV=props=>{
    const cells=[];
    props.items.forEach((item,i)=>{
      if(!item)return;
      cells.push(h('dt',{key:'k'+i},item[0]));
      cells.push(h('dd',{key:'d'+i},item[1]));
    });
    return h('dl',{className:'yuyu-kv'},...cells);
  };

  const SwitchRow=({checked,onChange,label,hint,disabled})=>h('label',{className:'yuyu-switch-row'},
    h('span',{className:'yuyu-switch-copy'},
      h('span',null,label),
      hint?h('span',{className:'yuyu-muted'},hint):null),
    h('span',{className:'yuyu-switch'},
      h('input',{type:'checkbox',checked:Boolean(checked),disabled,onChange:e=>onChange(e.target.checked)}),
      h('span',{className:'yuyu-switch-track','aria-hidden':'true'},h('span',{className:'yuyu-switch-thumb'}))));

  const NumField=({label,value,onChange,min,max,step,unit,width=68,required=false})=>h('label',{className:'yuyu-num-field'},
    h('span',null,label),
    h('span',{className:'yuyu-num-ctrl'},
      h('input',{className:'yuyu-input',type:'number',min,max,step,required,value:value??'',onChange:e=>onChange(e.target.value),style:{width}}),
      unit?h('span',{className:'yuyu-unit'},unit):null));

  const SubTabs=({items,active,onChange,ariaLabel})=>h('div',{className:'yuyu-seg',role:'group','aria-label':ariaLabel,style:{marginBottom:14}},
    ...items.map(([id,label,iconName])=>h('button',{key:id,type:'button',className:'yuyu-seg-btn','aria-pressed':active===id,onClick:()=>onChange(id)},
      iconName?h(Icon,{name:iconName,size:13}):null,label)));

  const HeroStage=({data,headTone,headTag,verChip,sub,topBtn,calmMode,busy,onLowPowerToggle,onLocalLlmToggle,onOpenGallery})=>{
    const [spriteOverride,setSpriteOverride]=React.useState(null);
    const stageRef=React.useRef(null);
    const sheenRef=React.useRef(null);
    const spriteKey=resolveSpriteKey(data,spriteOverride);
    const mood=data?.mood??null;
    const moodLabel=mood?.name||'松弛平静';
    const moodDetail=mood?.reason?` · ${mood.reason}`:(mood?.hint?` · ${mood.hint}`:'');
    const lp=data?.lowPower;
    const lpOn=Boolean(lp?.active||lp?.virtualScreenActive||lp?.blackoutRunning);
    const llm=data?.localLlm;
    const llmOn=llm?.running===true;

    const handleMove=e=>{
      if(calmMode||!stageRef.current)return;
      const rect=stageRef.current.getBoundingClientRect?.();
      if(!rect||!rect.width||!rect.height)return;
      const px=(e.clientX-rect.left)/rect.width;
      const py=(e.clientY-rect.top)/rect.height;
      const rx=(-(py-0.5)*7.5).toFixed(2);
      const ry=((px-0.5)*7.5).toFixed(2);
      stageRef.current.style.transform=`rotateX(${rx}deg) rotateY(${ry}deg)`;
      if(sheenRef.current){
        sheenRef.current.style.setProperty('--mx',(px*100).toFixed(1)+'%');
        sheenRef.current.style.setProperty('--my',(py*100).toFixed(1)+'%');
      }
    };
    const handleLeave=()=>{
      if(stageRef.current)stageRef.current.style.transform='rotateX(0deg) rotateY(0deg)';
    };

    const cycleSprite=()=>{
      const order=SPRITE_LABELS.map(([k])=>k);
      const idx=order.indexOf(spriteKey);
      setSpriteOverride(order[(idx+1)%order.length]);
    };

    return h('div',{className:'yuyu-hero-persp'},
      h('header',{ref:stageRef,className:'yuyu-hero','data-sprite':spriteKey,onPointerMove:handleMove,onPointerLeave:handleLeave},
        h('div',{className:'yuyu-hero-aura','aria-hidden':'true'}),
        h('div',{ref:sheenRef,className:'yuyu-hero-sheen','aria-hidden':'true'}),
        h('div',{className:'yuyu-hero-left'},
          h('div',{className:'yuyu-head-title'},h('h1',null,'羽羽'),headTag,verChip),
          h('button',{type:'button',className:'yuyu-mood-bubble',onClick:cycleSprite,title:'当前心境来自后端 mood-state；点击可切换预览 5 套高清立绘差分'},
            h('span',{className:'yuyu-mood-spark','aria-hidden':'true'},'✦'),
            h('span',{className:'yuyu-mood-name'},moodLabel),
            moodDetail?h('span',{className:'yuyu-muted'},moodDetail):null),
          h('p',{className:'yuyu-sub'},'微信会话与长期记忆',sub),
          h('div',{className:'yuyu-hero-actions'},
            topBtn,
            lp&&lp.supported!==false?h('button',{type:'button',className:'yuyu-qcap','data-on':lpOn?'true':'false',disabled:busy==='lowPower',onClick:onLowPowerToggle},
              h('span',{className:'yuyu-qcap-dot'}),lpOn?(lp.virtualScreenActive?'低功耗 · 虚拟屏熄屏':'低功耗 · 静谧挂机'):'低功耗 · 满血中'):null,
            llm?h('button',{type:'button',className:'yuyu-qcap','data-on':llmOn?'true':'false',disabled:busy==='localLlm'||(!llmOn&&(llm.filesReady?.serverBin===false||llm.filesReady?.modelPath===false)),onClick:onLocalLlmToggle},
              h('span',{className:'yuyu-qcap-dot'}),llmOn?(llm.managed?(llm.gpu?.vramUsedMiB?`本地模型 · ${(llm.gpu.vramUsedMiB/1024).toFixed(1)} GiB`:'本地模型 · 运行中'):'本地模型 · 外部运行'):'本地模型 · 未启动'):null,
            h('button',{type:'button',className:'yuyu-btn','data-size':'sm',onClick:()=>onOpenGallery?.('sheet')},
              h(Icon,{name:'image',size:13}),'设定画廊')),
          h('div',{className:'yuyu-sprite-pills',role:'group','aria-label':'切换立绘差分'},
            ...SPRITE_LABELS.map(([key,label])=>h('button',{key,type:'button',className:'yuyu-sp-btn','aria-pressed':spriteKey===key,
              onClick:()=>setSpriteOverride(spriteOverride===key?null:key)},label)))),
        h('div',{className:'yuyu-hero-portrait',onClick:()=>onOpenGallery?.('lineup'),title:'点击查看高清设定三视图与 5 套立绘差分'},
          h('div',{className:'yuyu-portrait-ring','aria-hidden':'true'}),
          h('div',{className:'yuyu-whale-float','aria-hidden':'true'},h(Icon,{name:'whale',size:18})),
          h('img',{className:'yuyu-portrait-img',src:ASSET_URL[spriteKey],alt:'羽羽'}),
          h('span',{className:'yuyu-sheet-hint'},'✦ 设定图鉴'))));
  };

  const GalleryModal=({initialTab,onClose})=>{
    const [viewKey,setViewKey]=React.useState(initialTab||'sheet');
    if(!initialTab)return null;
    const items=[
      ['sheet','三视图设定稿','羽羽 · 设定三视图（FRONT / SIDE / BACK）'],
      ['lineup','5 套立绘差分','5 套高清情绪立绘一览'],
      ['diary','午后手帐','午后窗边写手帐 · 公开本插画'],
      ['moon','满月白花海','满月白花海 · 私密本与深夜挂机'],
      ['memoryJars','记忆星砂瓶','记忆星砂玻璃瓶 · 分会话隔离意象'],
    ];
    const current=items.find(it=>it[0]===viewKey)??items[0];
    return h('div',{className:'yuyu-modal-bg',role:'dialog','aria-modal':'true','aria-label':'羽羽高清设定画廊',
      onClick:e=>{if(e.target===e.currentTarget)onClose?.();}},
      h('div',{className:'yuyu-modal-stage'},
        h('div',{className:'yuyu-modal-card'},
          h('div',{className:'yuyu-row',style:{justifyContent:'space-between',marginBottom:10}},
            h('strong',{style:{fontSize:15,color:'var(--yuyu-plum)'}},current[2]),
            h('button',{type:'button',className:'yuyu-btn','data-size':'sm',onClick:onClose},'关闭')),
          h('div',{className:'yuyu-gallery-view'},
            viewKey==='lineup'
              ?h('div',{className:'yuyu-lineup'},
                  ...SPRITE_LABELS.map(([k,lbl])=>h('div',{key:k,className:'yuyu-lineup-cell'},
                    h('img',{src:ASSET_URL[k],alt:lbl}),
                    h('span',{className:'yuyu-muted',style:{fontSize:11}},lbl))))
              :h('img',{className:'yuyu-gallery-img',src:ASSET_URL[viewKey],alt:current[2]})),
          h('div',{className:'yuyu-row',style:{marginTop:10}},
            ...items.map(([k,label])=>h('button',{key:k,type:'button',className:'yuyu-pill','aria-pressed':viewKey===k,onClick:()=>setViewKey(k)},label))))));
  };

  // ---------------------------------------------------------------- 诊断卡片
  const DiagnosticsCard=({data:d})=>{
    const t=d?.telemetry;
    const hlt=d?.health;
    const diag=d?.workerDiagnostics??[];
    const modeLabel=d?.dispatcher?.privateToolReplies?'工具化多气泡 + 自然收尾':'传统直出模式';
    const fmtLatency=m=>`P50 ${m.p50}ms · P90 ${m.p90}ms · 最大 ${m.max}ms（样本 ${m.count}）`;
    const items=[
      ['私聊对话模式',modeLabel],
      t?['近24小时唤醒',`${t.wakes.total} 次（私聊 ${t.wakes.private} / 群 ${t.wakes.group} / 软唤醒 ${t.wakes.soft}）`]:['近24小时唤醒','运行时未开启'],
      t?['近24小时回复',`已确认送达 ${t.outcomes.confirmed??0} 条 · 待发入队 ${t.outcomes.enqueued??0} 轮（${t.outcomes.bubbles??0} 气泡）· 自然收尾 ${t.outcomes.closed} · 旁听 ${t.outcomes.skipped} · 失败 ${t.outcomes.failed}`]:null,
      t?.turnLatencyMs?.count?['生成耗时',fmtLatency(t.turnLatencyMs)]:null,
      t?.latencyMs?.count?['投递耗时',fmtLatency(t.latencyMs)]:null,
      t?['本地水贴漏斗',`已评估 ${t.localFilter.evaluated} · 拦截 ${t.localFilter.dropped} · 仅统计命中 ${t.localFilter.wouldDrop}`]:null,
      t?['外发防泄漏守卫',`已拦截 ${t.leakBlocked??0} 次`]:null,
      (hlt?.storageBytes!=null||hlt?.storageLimitBytes!=null)?['传输缓存 (transport.sqlite)',`${fmtBytes(hlt.storageBytes)} / ${fmtBytes(hlt.storageLimitBytes??268435456)}${hlt.storageWarning?'（已触发 80% 预警）':''}`]:null,
      hlt?.chatsFailing>0?['会话同步故障',`${hlt.chatsFailing} 个聊天暂不可用${hlt.chats?`（共 ${hlt.chats} 个）`:''}`]:null,
      hlt?.oversizedEvents>0?['超限事件隔离',`${hlt.oversizedEvents} 条单条超限事件已暂时隔离`]:null,
    ];
    const failures=(t?.recentFailures??[]).slice(0,5);
    return h(Card,{title:'运行诊断与遥测',icon:'activity',className:'yuyu-diagnostics-card'},
      (hlt?.storageWarning||hlt?.chatsFailing>0||hlt?.oversizedEvents>0)?h('div',{className:'yuyu-warn yuyu-banner',role:'status',style:{marginBottom:10}},
        h(Icon,{name:'alert',size:15}),
        h('span',null,[
          hlt.storageWarning?`本地传输缓存 ${fmtBytes(hlt.storageBytes)} / ${fmtBytes(hlt.storageLimitBytes??268435456)} 已触发预警，达到上限后将暂停新采集并优先排空积压`:null,
          hlt.chatsFailing>0?`${hlt.chatsFailing} 个聊天读取暂不可用`:null,
          hlt.oversizedEvents>0?`${hlt.oversizedEvents} 条单条超限事件已隔离`:null,
        ].filter(Boolean).join('；'))):null,
      h(KV,{items}),
      failures.length?h('div',{style:{marginTop:10}},
        h('p',{className:'yuyu-muted',style:{margin:'0 0 4px'}},'最近失败（仅原因与提示，不含聊天正文）：'),
        h('ul',{className:'yuyu-list'},...failures.map((item,idx)=>h('li',{key:idx},
          fmtTime(item.at),' · ',item.chatType==='group'?'群聊':item.chatType==='private'?'私聊':'系统',' · ',
          problemText(item.code)??item.code,item.hint?'（'+item.hint+'）':'')))):null,
      diag.length?h('p',{className:'yuyu-muted',style:{marginTop:8,marginBottom:0}},'Worker 最近诊断（已脱敏）：',diag[diag.length-1].summary):null);
  };

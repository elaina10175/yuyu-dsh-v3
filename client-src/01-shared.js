  // ---------------------------------------------------------------- 文案与映射
  const runtimeStates={ready:'运行中',starting:'正在启动','loading-ui':'正在准备微信','deferred:draft-busy':'草稿避让等待中',stopped:'已暂停',stopping:'正在停止','worker-stopped':'微信连接已停止','worker-start-failed':'微信连接启动失败','worker-start-timeout':'微信连接启动超时','dispatcher-error':'会话处理暂时中断','chat-unavailable':'部分会话暂不可用',disabled:'未配置私聊','source-unavailable':'消息读取暂不可用','queue-capacity':'入站队列已满','storage-capacity':'缓存空间已满'};
  const outStatus={pending:'待发',leased:'正在核对目标',executing:'正在发送',confirmed:'已确认',unknown:'发送结果待核对',failed:'失败',expired:'已过期',cancelled:'已取消'};
  const inboundState={received:'已收到',processing:'正在生成',ignored:'已跳过',failed:'处理失败',expired:'入站已过期','outbox-created':'已生成回复'};
  const problems={'blocked:uia-unavailable':'微信聊天界面不可用','blocked:profile-unavailable':'无法核对微信名片','blocked:dialog-open':'微信里有其他弹窗','blocked:account-mismatch':'微信登录账号不一致','blocked:target-mismatch':'当前聊天与授权目标不一致','blocked:foreground-unavailable':'微信暂时无法显示在前台','blocked:draft-busy':'输入框里已有草稿','deferred:draft-busy':'输入框里有草稿，正等待清空或发出后自动补发','blocked:fullscreen':'前台正在全屏，等待可发送时机','blocked:source-unavailable':'发送前核对消息库暂不可用','blocked:memory-source-invalid':'历史记忆来源校验未通过，已拦截发送（可尝试重置该会话）','blocked:ui-guard':'操作前核对未通过','blocked:group-anchor-unavailable':'群聊锚点消息已滚出视口','blocked:group-window-unverified':'群聊窗口核对未通过','blocked:group-chat-unavailable':'打不开目标群聊','blocked:popup-open':'微信里有弹窗需要先关掉','blocked:source-changed':'原消息已撤回或被改，已取消回复','blocked:ValueError:source-observation-identity-conflict':'消息观察记录冲突，已暂停推进','blocked:ValueError:':'内部数据校验异常','blocked:RuntimeError:':'桥接同步暂时受阻','source-unavailable':'消息读取暂不可用','chat-unavailable':'部分私聊或群聊同步暂不可用','queue-capacity':'入站队列已满','storage-warning':'本地传输缓存接近 256 MiB 上限，已触发预警','storage-capacity':'本地传输缓存已达上限','event-too-large':'存在单条超限事件被暂时隔离','worker-stopped':'微信连接已停止','worker-start-failed':'微信连接未能启动','worker-start-timeout':'微信连接启动超时','dispatcher-error':'会话处理暂时中断'};
  const problemText=code=>{
    if(code==='blocked:memory-source-changed')return '历史来源已撤回或被改，已阻止本次发送';
    if(!code)return null;
    if(problems[code])return problems[code];
    const keys=Object.keys(problems);
    for(let i=0;i<keys.length;i++){const key=keys[i];if(key.endsWith(':')&&code.startsWith(key))return problems[key];}
    return '当前步骤暂时无法完成';
  };
  const visionError=code=>{
    if(!code)return null;
    if(code==='unauthorized')return 'Key 无效或没有看图权限';
    if(code==='network')return '视觉服务网络不可达';
    if(code==='too-large')return '图片超过 8MB，未发给视觉模型';
    if(String(code).startsWith('wxgf'))return '图片是微信自有格式，转码失败';
    if(code==='timeout')return '视觉服务超时';
    if(String(code).startsWith('http-'))return '视觉服务返回 '+String(code).slice(5);
    return code;
  };
  const wakeReasonText={mentioned:'有人 @ 了她',quiet:'群静默期',engaged:'接着刚才的话',followup:'正文提到了她','talking-to-others':'在跟别人聊（点了别人的名）','not-addressed':'不是在跟她说话','free-chat':'按概率主动接话',disabled:'群聊接话未开启',master:'主人发言',named:'名字被提到',silence:'被要求安静','question-mark':'单发问号','cold-limit':'主动接话十分钟额度用完',pat:'被拍了拍',directed:'被点名说两句',
    'closure-cooldown':'刚才自然收尾，暂不主动接话','serious-cooldown':'群里正在聊正事/严肃话题，暂不插嘴','large-group-quiet':'大群安静策略（只回 @）',
    'local-filter:junk':'本地漏斗：水贴/纯表情','local-filter:too-short':'本地漏斗：太短不接','local-filter:recent-soft-window':'本地漏斗：刚问过','local-filter:soft-rate-limit':'本地漏斗：软唤醒频控',
    'model-wake':'模型判断是在跟她说话','model-wake-pending':'正在问模型','model-wake-refused':'模型判断不是在跟她说话','model-wake-unclear':'模型没给明确结论，按不接','model-wake-failed':'问模型失败，按不接','model-wake-timeout':'问模型超时，按不接','model-wake-no-key':'没有模型 key，只走规则','model-wake-throttled':'问模型太频繁，这次不问','model-wake-http-401':'模型 key 无效','too-short':'太短，不值得问模型','too-long':'太长，不值得问模型'};
  const quotaReasonText={'quota-minute':'超出每分钟上限','quota-ten-minutes':'超出十分钟上限','quota-hour':'超出每小时上限','quota-global':'超出全局每分钟上限'};
  const wakeText=code=>code?(quotaReasonText[code]??wakeReasonText[code]??code):'—';

  const problemLive=data=>{
    const problem=data?.lastProblem;
    if(!problem)return false;
    if(problem.code==='source-unavailable'){
      return(data?.health?.consecutiveReadFailures??0)>0||(data?.state??'')==='source-unavailable';
    }
    if(problem.code==='deferred:draft-busy'){
      return(data?.state??'')==='deferred:draft-busy'||(data?.health?.backlog?.outboundOpen??0)>0;
    }
    return true;
  };

  // ---------------------------------------------------------------- 高清本地静态资源映射
  const ASSET_URL={
    happy:'/api/yuyu/assets/happy.webp',
    proud:'/api/yuyu/assets/proud.webp',
    shy:'/api/yuyu/assets/shy.webp',
    sleepy:'/api/yuyu/assets/sleepy.webp',
    pout:'/api/yuyu/assets/pout.webp',
    sheet:'/api/yuyu/assets/sheet.webp',
    diary:'/api/yuyu/assets/diary.webp',
    moon:'/api/yuyu/assets/moon.webp',
    memoryJars:'/api/yuyu/assets/memory-jars.webp',
    avatar:'/api/yuyu/assets/avatar.webp',
  };
  const assetUrl=(data,key)=>data?.panelAssets?.urls?.[key]??ASSET_URL[key]??'';
  const assetOnError=key=>e=>{
    const el=e?.currentTarget,fb=ASSET_URL[key];
    if(el&&fb&&el.dataset.yuyuFallback!=='1'){el.dataset.yuyuFallback='1';el.src=fb;}
  };
  const originOfUrl=u=>{try{return new URL(String(u||'').trim()).origin;}catch{return '';}};
  const botNameOf=data=>String(data?.personaIdentity?.botName??'').trim()||'羽羽';
  const ownerTitleOf=data=>data?.personaIdentity?.ownerTitle!==undefined?String(data.personaIdentity.ownerTitle).trim():'主人';
  const hasCoopanionExt=data=>{
    if(data?.coopanionActive===true)return true;
    if(data?.coopanionActive===false)return false;
    const items=Array.isArray(data?.extensions?.items)?data.extensions.items:null;
    if(items){
      const item=items.find(it=>it&&it.id==='coopanion');
      if(item)return item.active===true;
    }
    return true;
  };
  const hasBiliExt=data=>{
    const items=Array.isArray(data?.extensions?.items)?data.extensions.items:null;
    if(items){
      const item=items.find(it=>it&&it.id==='bilibili');
      if(item)return item.active===true;
    }
    return Boolean(data?.nativeBili||data?.bili?.control?.available);
  };

  const SPRITE_LABELS=[
    ['happy','比心 · 开心'],
    ['proud','托腮 · 得意'],
    ['shy','脸红 · 害羞'],
    ['sleepy','抱鲸 · 犯困'],
    ['pout','抱胸 · 傲娇'],
  ];

  const resolveSpriteKey=(data,overrideKey)=>{
    if(overrideKey&&ASSET_URL[overrideKey])return overrideKey;
    const lp=data?.lowPower;
    if(lp?.active===true||lp?.virtualScreenActive===true||lp?.blackoutRunning===true)return 'sleepy';
    const st=data?.state??'';
    if(st==='stopped'||st==='worker-stopped'||st.startsWith('blocked')||['worker-start-failed','worker-start-timeout','dispatcher-error'].includes(st))return 'pout';
    const moodName=data?.mood?.name??'';
    if(moodName==='心情不错')return 'happy';
    if(moodName==='有点得意'||moodName==='松弛平静')return 'proud';
    if(moodName==='小别扭')return 'shy';
    if(moodName==='有点困'||moodName==='有点累')return 'sleepy';
    if(moodName==='有点烦')return 'pout';
    return 'happy';
  };

  // ---------------------------------------------------------------- 纯工具
  const fmtTime=value=>value==null?'—':new Date(value).toLocaleString();
  const fmtAgo=sec=>{
    if(sec==null)return '—';
    if(sec<60)return Math.max(0,Math.round(sec))+' 秒前';
    if(sec<3600)return Math.round(sec/60)+' 分钟前';
    if(sec<86400)return Math.round(sec/3600)+' 小时前';
    return Math.round(sec/86400)+' 天前';
  };
  const fmtAgoTs=ts=>{
    if(!Number.isFinite(ts)||ts<=0)return '';
    const diff=Math.max(0,Math.round((Date.now()-ts)/1000));
    if(diff<60)return '刚刚';
    return fmtAgo(diff);
  };
  const fmtTokens=value=>{
    const n=Number(value);
    if(!Number.isFinite(n)||n<0)return '—';
    if(n===0)return '0';
    if(n<1000)return String(Math.round(n));
    if(n<1_000_000)return (n/1000).toFixed(n<10_000?1:n<100_000?1:0)+'k';
    return (n/1_000_000).toFixed(2)+'M';
  };
  const fmtExactTokens=value=>{
    const n=Number(value);
    return Number.isFinite(n)?Math.round(n).toLocaleString():'—';
  };
  const fmtBytes=bytes=>{
    const n=Number(bytes);
    if(!Number.isFinite(n)||n<0)return '—';
    if(n<1024)return n+' B';
    if(n<1048576)return (n/1024).toFixed(1)+' KiB';
    return (n/1048576).toFixed(1)+' MiB';
  };
  const remainingSecOf=iso=>{
    if(!iso)return 0;
    const ms=Date.parse(iso)-Date.now();
    return Number.isFinite(ms)&&ms>0?Math.ceil(ms/1000):0;
  };
  const routeKey=(provider,model)=>{
    const p=String(provider??'').trim(),m=String(model??'').trim();
    if(!m||m==='auto')return'auto';
    return p?JSON.stringify([p,m]):'raw:'+m;
  };
  const parseRouteKey=val=>{
    if(!val||val==='auto')return{provider:'',model:'auto'};
    if(val.startsWith('raw:'))return{provider:'',model:val.slice(4)||'auto'};
    try{
      const arr=JSON.parse(val);
      if(Array.isArray(arr)&&arr.length>=2)return{provider:String(arr[0]||''),model:String(arr[1]||'auto')};
    }catch{}
    return{provider:'',model:String(val)};
  };
  const call=async(action,extra,signal)=>{
    const response=await fetch('/api/yuyu/manage',{method:'POST',headers:{'content-type':'application/json','x-yuyu-management':'1'},body:JSON.stringify({action,...extra??{}}),signal});
    const value=await response.json();
    if(!response.ok){
      const msg=(value.error??'请求失败')+(value.hint?'（'+value.hint+'）':'');
      const err=new Error(msg);
      err.status=response.status;err.code=value.code;err.currentEditRevision=value.currentEditRevision;
      throw err;
    }
    return value;
  };
  const callPersona=async(payload,signal)=>{
    const response=await fetch('/api/yuyu/persona',{method:'POST',headers:{'content-type':'application/json','x-yuyu-management':'1'},body:JSON.stringify(payload??{}),signal});
    const value=await response.json();
    if(!response.ok){
      const msg=(value.error??'人设操作失败')+(value.hint?'（'+value.hint+'）':'');
      const err=new Error(msg);
      err.status=response.status;err.code=value.code;err.currentEditRevision=value.currentEditRevision;
      throw err;
    }
    return value;
  };

  // ---------------------------------------------------------------- 统一线性图标系统（含围裙喷水小鲸鱼）
  const ICON_PATHS={
    whale:[
      ['path',{d:'M4 14.5C4 10.5 7.4 8 11.8 8c3.6 0 6.2 1.9 6.6 4.7.2 1.2 1.2 1.6 2.2 1.1.7-.4 1.3-1.2 1.6-2 .5 1.3.4 2.8-.5 3.9-.8 1-2.1 1.4-3.4 1.2-1.2 1.3-3.4 2.1-6.5 2.1C7.3 19 4 17.5 4 14.5z'}],
      ['circle',{cx:8.2,cy:13.2,r:0.9,fill:'currentColor',stroke:'none'}],
      ['path',{d:'M11.5 8V5.2M11.5 5.2C11.5 4 10.4 3.5 9.6 4.2M11.5 5.2C11.5 4 12.6 3.5 13.4 4.2'}]
    ],
    feather:[
      ['path',{d:'M20.24 12.24a6 6 0 0 0-8.49-8.49L5 10.5V19h8.5z'}],
      ['line',{x1:16,y1:8,x2:2,y2:22}],
      ['line',{x1:17.5,y1:15,x2:9,y2:15}]
    ],
    overview:[
      ['rect',{x:3,y:3,width:7,height:7,rx:1.5}],
      ['rect',{x:14,y:3,width:7,height:7,rx:1.5}],
      ['rect',{x:14,y:14,width:7,height:7,rx:1.5}],
      ['rect',{x:3,y:14,width:7,height:7,rx:1.5}]
    ],
    sessions:[
      ['path',{d:'M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z'}]
    ],
    memory:[
      ['path',{d:'M12 3l1.9 5.2L19 10l-5.1 1.8L12 17l-1.9-5.2L5 10l5.1-1.8L12 3z'}],
      ['path',{d:'M19 15l.9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9L19 15z'}]
    ],
    growth:[
      ['path',{d:'M7 20h10'}],['path',{d:'M12 20v-9'}],
      ['path',{d:'M12 13c-4 0-6-3-6-6 3.5 0 6 2 6 6z'}],
      ['path',{d:'M12 11c0-3.5 2.5-6 6-6 0 3.5-2 6-6 6z'}]
    ],
    diary:[
      ['path',{d:'M2 4.5A2.5 2.5 0 0 1 4.5 2H11a1 1 0 0 1 1 1v17a1 1 0 0 1-1 1H4.5A2.5 2.5 0 0 0 2 21V4.5z'}],
      ['path',{d:'M22 4.5A2.5 2.5 0 0 0 19.5 2H13a1 1 0 0 0-1 1v17a1 1 0 0 0 1 1h6.5a2.5 2.5 0 0 1 2.5 2.5V4.5z'}]
    ],
    bili:[
      ['rect',{x:3,y:6,width:18,height:13,rx:3}],
      ['path',{d:'M8 3l3 3M16 3l-3 3'}],
      ['circle',{cx:9.5,cy:12.5,r:1,fill:'currentColor',stroke:'none'}],
      ['circle',{cx:14.5,cy:12.5,r:1,fill:'currentColor',stroke:'none'}]
    ],
    settings:[
      ['line',{x1:4,y1:21,x2:4,y2:14}],['line',{x1:4,y1:10,x2:4,y2:3}],
      ['line',{x1:12,y1:21,x2:12,y2:12}],['line',{x1:12,y1:8,x2:12,y2:3}],
      ['line',{x1:20,y1:21,x2:20,y2:16}],['line',{x1:20,y1:12,x2:20,y2:3}],
      ['line',{x1:1,y1:14,x2:7,y2:14}],['line',{x1:9,y1:8,x2:15,y2:8}],['line',{x1:17,y1:16,x2:23,y2:16}]
    ],
    wechat:[
      ['path',{d:'M8.5 14.5A5.5 5.5 0 1 1 14 9'}],['path',{d:'M3 16l1.1-2.5'}],
      ['path',{d:'M15.5 10a4.5 4.5 0 1 1-4.5 4.5 4.5 4.5 0 0 1 4.5-4.5z'}],['path',{d:'M20 19l-.9-1.9'}]
    ],
    core:[
      ['rect',{x:5,y:5,width:14,height:14,rx:2.5}],['rect',{x:9,y:9,width:6,height:6,rx:1}],
      ['line',{x1:9,y1:2,x2:9,y2:5}],['line',{x1:15,y1:2,x2:15,y2:5}],
      ['line',{x1:9,y1:19,x2:9,y2:22}],['line',{x1:15,y1:19,x2:15,y2:22}],
      ['line',{x1:2,y1:9,x2:5,y2:9}],['line',{x1:2,y1:15,x2:5,y2:15}],
      ['line',{x1:19,y1:9,x2:22,y2:9}],['line',{x1:19,y1:15,x2:22,y2:15}]
    ],
    user:[['path',{d:'M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2'}],['circle',{cx:12,cy:7,r:4}]],
    users:[['path',{d:'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2'}],['circle',{cx:9,cy:7,r:3.5}],['path',{d:'M22 21v-2a4 4 0 0 0-3-3.87'}],['path',{d:'M16 3.13a3.5 3.5 0 0 1 0 6.75'}]],
    shield:[['path',{d:'M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z'}],['path',{d:'M9 12l2 2 4-4'}]],
    eye:[['path',{d:'M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7z'}],['circle',{cx:12,cy:12,r:3}]],
    search:[['circle',{cx:11,cy:11,r:7}],['line',{x1:21,y1:21,x2:16.65,y2:16.65}]],
    pin:[['path',{d:'M12 17v5'}],['path',{d:'M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z'}]],
    refresh:[['polyline',{points:'23 4 23 10 17 10'}],['path',{d:'M20.49 15a9 9 0 1 1-2.12-9.36L23 10'}]],
    copy:[['rect',{x:9,y:9,width:12,height:12,rx:2}],['path',{d:'M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1'}]],
    check:[['polyline',{points:'20 6 9 17 4 12'}]],
    alert:[['path',{d:'M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z'}],['line',{x1:12,y1:9,x2:12,y2:13}],['line',{x1:12,y1:17,x2:12.01,y2:17}]],
    info:[['circle',{cx:12,cy:12,r:9}],['line',{x1:12,y1:16,x2:12,y2:12}],['line',{x1:12,y1:8,x2:12.01,y2:8}]],
    clock:[['circle',{cx:12,cy:12,r:9}],['polyline',{points:'12 7 12 12 15.5 14'}]],
    activity:[['polyline',{points:'22 12 18 12 15 20 9 4 6 12 2 12'}]],
    external:[['path',{d:'M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6'}],['polyline',{points:'15 3 21 3 21 9'}],['line',{x1:10,y1:14,x2:21,y2:3}]],
    reset:[['polyline',{points:'1 4 1 10 7 10'}],['path',{d:'M3.51 15a9 9 0 1 0 2.13-9.36L1 10'}]],
    trash:[['polyline',{points:'3 6 5 6 21 6'}],['path',{d:'M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2'}]],
    edit:[['path',{d:'M12 20h9'}],['path',{d:'M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z'}]],
    archive:[['rect',{x:2,y:4,width:20,height:5,rx:1}],['path',{d:'M4 9v10a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9'}],['path',{d:'M10 13h4'}]],
    download:[['path',{d:'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4'}],['polyline',{points:'7 10 12 15 17 10'}],['line',{x1:12,y1:15,x2:12,y2:3}]],
    pause:[['rect',{x:6,y:4,width:4,height:16,rx:1}],['rect',{x:14,y:4,width:4,height:16,rx:1}]],
    play:[['polygon',{points:'6 4 20 12 6 20 6 4'}]],
    chevron:[['polyline',{points:'6 9 12 15 18 9'}]],
    bell:[['path',{d:'M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9'}],['path',{d:'M13.73 21a2 2 0 0 1-3.46 0'}]],
    alarm:[['circle',{cx:12,cy:13,r:8}],['polyline',{points:'12 9 12 13 15 15'}],['path',{d:'M5 3L2 6'}],['path',{d:'M22 6l-3-3'}]],
    zap:[['polygon',{points:'13 2 3 14 12 14 11 22 21 10 12 10 13 2'}]],
    sparkle:[['path',{d:'M12 2l2.2 6.2L20 10.5l-5.8 2.2L12 19l-2.2-6.3L4 10.5l5.8-2.3L12 2z'}],['path',{d:'M19 15l1 2.2L22 18l-2 .8-1 2.2-1-2.2L16 18l2-.8 1-2.2z'}]],
    moon:[['path',{d:'M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z'}]],
    power:[['path',{d:'M18.36 6.64a9 9 0 1 1-12.73 0'}],['line',{x1:12,y1:2,x2:12,y2:12}]],
    monitor:[['rect',{x:2,y:3,width:20,height:14,rx:2}],['line',{x1:8,y1:21,x2:16,y2:21}],['line',{x1:12,y1:17,x2:12,y2:21}]],
    image:[['rect',{x:3,y:4,width:18,height:16,rx:2}],['circle',{cx:9,cy:10,r:2}],['path',{d:'M21 16l-5-5-6 6'}]],
    puzzle:[['path',{d:'M19.439 7.85c-.049.322.059.648.289.878l1.568 1.568c.47.47.706 1.087.706 1.704s-.235 1.233-.706 1.704l-1.611 1.611a.98.98 0 0 1-.837.276c-.47-.07-.802-.48-.968-.925a2.501 2.501 0 1 0-3.214 3.214c.446.166.855.497.925.968a.979.979 0 0 1-.276.837l-1.61 1.61a2.404 2.404 0 0 1-1.705.707 2.402 2.402 0 0 1-1.704-.706l-1.568-1.568a1.026 1.026 0 0 0-.877-.29c-.493.074-.84.504-1.02.968a2.5 2.5 0 1 1-3.237-3.237c.464-.18.894-.527.967-1.02a1.026 1.026 0 0 0-.289-.877l-1.568-1.568A2.402 2.402 0 0 1 1.998 12c0-.617.236-1.234.706-1.704L4.23 8.77c.24-.24.581-.353.917-.303.515.077.877.528 1.073 1.01a2.5 2.5 0 1 0 3.259-3.259c-.482-.196-.933-.558-1.01-1.073-.05-.336.062-.676.303-.917l1.525-1.525A2.402 2.402 0 0 1 12 2c.617 0 1.234.236 1.704.706l1.568 1.568c.23.23.556.338.877.29.493-.074.84-.504 1.02-.968a2.5 2.5 0 1 1 3.237 3.237c-.464.18-.894.527-.967 1.02Z'}]],
  };

  // ---------------------------------------------------------------- 设定集暖纸 × 梅子紫 × 雾紫浅色主题样式
  const CSS=[
    '.yuyu-side-icon{display:inline-flex;align-items:center;justify-content:center;width:18px;height:18px;color:inherit}',
    '.yuyu-panel{--yuyu-paper:#FAF7F2;--yuyu-paper-deep:#F2EBE2;--yuyu-paper-line:rgba(130,102,114,.085);--yuyu-surface:#FFFDFB;--yuyu-subtle:#FAF6F2;--yuyu-tile:#F1E9F4;--yuyu-stroke:rgba(97,56,78,.11);--yuyu-stroke-2:rgba(97,56,78,.22);--yuyu-plum:#61384E;--yuyu-plum-hover:#4D2A3D;--yuyu-wisteria:#967A9B;--yuyu-berry:#B85282;--yuyu-blush:#FBE9F1;--yuyu-ribbon:#7A869C;--yuyu-ribbon-soft:#ECEFF5;--yuyu-whale:#3E4355;--yuyu-ok:#2D8A6B;--yuyu-ok-soft:#E6F5EF;--yuyu-warn:#B87520;--yuyu-warn-soft:#FDF3E1;--yuyu-err:#BC3F57;--yuyu-err-soft:#FCEBEF;--yuyu-ink:#362B33;--yuyu-ink-2:#6D5D69;--yuyu-ink-3:#998996;--yuyu-blue:var(--yuyu-plum);--yuyu-sky:var(--yuyu-wisteria);--yuyu-gold:#C9A24B;--yuyu-ease:cubic-bezier(.22,1,.36,1);--yuyu-spring:cubic-bezier(.34,1.56,.64,1);min-height:100%;height:100%;overflow:auto;box-sizing:border-box;padding:var(--dsh-frame-top-clearance,44px) 24px 52px;color:var(--yuyu-ink);font-variant-numeric:tabular-nums;background:radial-gradient(640px 280px at 88% 0%,rgba(184,82,130,.065),transparent 65%),radial-gradient(520px 260px at 8% 12%,rgba(150,122,155,.07),transparent 68%),var(--yuyu-paper)}',
    '.yuyu-inner{max-width:1040px;margin:0 auto}',
    '.yuyu-icon{flex-shrink:0;display:block}',
    // 顶部 2.5D 视差立绘迎宾卡
    '.yuyu-hero-persp{perspective:1100px;margin:0 0 16px}',
    '.yuyu-hero{position:relative;display:grid;grid-template-columns:minmax(0,1fr) 256px;gap:16px;align-items:center;min-height:212px;padding:18px 22px 16px;border-radius:18px;border:1px solid var(--yuyu-stroke);box-shadow:0 12px 30px -10px rgba(72,42,60,.11),0 2px 6px rgba(72,42,60,.04);overflow:hidden;transform-style:preserve-3d;transition:transform .24s var(--yuyu-ease),box-shadow .24s var(--yuyu-ease),border-color .24s ease;background:repeating-linear-gradient(180deg,transparent 0,transparent 35px,var(--yuyu-paper-line) 35px,var(--yuyu-paper-line) 36px),linear-gradient(132deg,#FFFDFB 0%,#FBF6F4 55%,#F5ECF2 100%)}',
    '.yuyu-hero:hover{box-shadow:0 22px 44px -14px rgba(72,42,60,.17),0 4px 12px rgba(97,56,78,.06);border-color:rgba(150,122,155,.36)}',
    '.yuyu-hero::after{content:"";position:absolute;left:16px;right:16px;bottom:0;height:3px;background:radial-gradient(circle at 6px 3px,rgba(150,122,155,.28) 2px,transparent 2.5px) repeat-x;background-size:12px 4px;pointer-events:none}',
    '.yuyu-hero-aura{position:absolute;right:-10px;top:-40px;width:360px;height:290px;border-radius:50%;pointer-events:none;transition:background .5s ease;background:radial-gradient(circle,rgba(184,82,130,.16) 0%,rgba(150,122,155,.08) 46%,transparent 72%)}',
    '.yuyu-hero[data-sprite=proud] .yuyu-hero-aura{background:radial-gradient(circle,rgba(208,126,158,.22) 0%,rgba(212,165,92,.12) 50%,transparent 74%)}',
    '.yuyu-hero[data-sprite=shy] .yuyu-hero-aura{background:radial-gradient(circle,rgba(232,114,156,.24) 0%,rgba(251,214,228,.14) 50%,transparent 74%)}',
    '.yuyu-hero[data-sprite=sleepy] .yuyu-hero-aura{background:radial-gradient(circle,rgba(110,134,178,.22) 0%,rgba(150,122,155,.10) 48%,transparent 72%)}',
    '.yuyu-hero[data-sprite=pout] .yuyu-hero-aura{background:radial-gradient(circle,rgba(188,63,87,.18) 0%,rgba(97,56,78,.09) 50%,transparent 72%)}',
    '.yuyu-hero-sheen{position:absolute;inset:0;pointer-events:none;opacity:0;transition:opacity .28s ease;background:radial-gradient(320px circle at var(--mx,72%) var(--my,30%),rgba(255,255,255,.52),rgba(251,233,241,.14) 36%,transparent 66%);mix-blend-mode:soft-light;z-index:4}',
    '.yuyu-hero:hover .yuyu-hero-sheen{opacity:1}',
    '.yuyu-hero-left{position:relative;z-index:3;display:flex;flex-direction:column;gap:10px;min-width:0;transform:translateZ(16px)}',
    '.yuyu-head-title{display:flex;align-items:center;gap:8px;flex-wrap:wrap}',
    '.yuyu-head-title h1{font-size:23px;font-weight:700;margin:0;letter-spacing:-0.02em;color:var(--yuyu-plum)}',
    '.yuyu-ver{display:inline-flex;align-items:center;padding:2px 8px;border-radius:999px;font-size:11px;font-weight:600;color:var(--yuyu-ribbon);background:var(--yuyu-ribbon-soft);border:1px solid rgba(122,134,156,.25)}',
    '.yuyu-mood-bubble{appearance:none;display:inline-flex;align-items:center;gap:7px;align-self:flex-start;padding:5px 12px;border-radius:12px 12px 12px 4px;background:rgba(255,253,251,.94);border:1px solid rgba(184,82,130,.24);box-shadow:0 3px 10px -2px rgba(184,82,130,.11);color:var(--yuyu-ink);font-size:12.5px;cursor:pointer;transition:transform .18s var(--yuyu-spring),border-color .18s ease}',
    '.yuyu-mood-bubble:hover{transform:translateY(-1px);border-color:rgba(184,82,130,.46)}',
    '.yuyu-mood-spark{color:var(--yuyu-berry);animation:yuyuPulse 2.6s ease-in-out infinite}',
    '.yuyu-mood-name{font-weight:650;color:var(--yuyu-plum)}',
    '.yuyu-sub{color:var(--yuyu-ink-2);font-size:12px;margin:0;display:flex;align-items:center;gap:6px;flex-wrap:wrap}',
    '.yuyu-hero-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap}',
    '.yuyu-sprite-pills{display:flex;align-items:center;gap:5px;flex-wrap:wrap}',
    '.yuyu-sp-btn{appearance:none;border:1px solid var(--yuyu-stroke);background:rgba(255,253,251,.82);color:var(--yuyu-ink-2);border-radius:999px;padding:2px 8px;font-size:11px;font-weight:500;cursor:pointer;transition:all .16s ease}',
    '.yuyu-sp-btn:hover{border-color:var(--yuyu-wisteria);color:var(--yuyu-plum)}',
    '.yuyu-sp-btn[aria-pressed=true]{background:var(--yuyu-plum);border-color:var(--yuyu-plum);color:#fff;font-weight:600}',
    '.yuyu-hero-portrait{position:relative;height:204px;display:flex;align-items:flex-end;justify-content:center;transform-style:preserve-3d;z-index:3;cursor:pointer}',
    '.yuyu-portrait-ring{position:absolute;bottom:6px;width:186px;height:186px;border-radius:50%;background:radial-gradient(circle at 50% 42%,rgba(255,253,251,.94),rgba(241,233,244,.68) 68%,rgba(251,233,241,.24) 100%);border:1px dashed rgba(150,122,155,.36);transform:translateZ(12px);pointer-events:none}',
    '.yuyu-whale-float{position:absolute;left:4px;bottom:14px;width:32px;height:32px;border-radius:10px;background:rgba(255,253,251,.94);border:1px solid var(--yuyu-stroke);box-shadow:0 3px 10px rgba(72,42,60,.08);display:flex;align-items:center;justify-content:center;color:var(--yuyu-whale);transform:translateZ(42px);animation:yuyuWhaleBob 3.8s ease-in-out infinite}',
    '.yuyu-portrait-img{position:relative;height:236px;width:auto;object-fit:contain;margin-bottom:-22px;filter:drop-shadow(0 12px 18px rgba(72,42,60,.16));transform:translateZ(34px);animation:yuyuBreathe 4.2s ease-in-out infinite;user-select:none;pointer-events:none;transition:opacity .18s ease}',
    '.yuyu-sheet-hint{position:absolute;right:0;bottom:4px;padding:3px 8px;border-radius:999px;background:rgba(97,56,78,.84);color:#fff;font-size:10.5px;font-weight:500;transform:translateZ(48px);opacity:.88;transition:all .18s var(--yuyu-spring)}',
    '.yuyu-hero-portrait:hover .yuyu-sheet-hint{opacity:1;transform:translateZ(52px) translateY(-2px)}',
    '.yuyu-panel[data-calm=true] .yuyu-portrait-img,.yuyu-panel[data-calm=true] .yuyu-whale-float,.yuyu-panel[data-calm=true] .yuyu-mood-spark{animation:none !important}',
    '@keyframes yuyuBreathe{0%,100%{transform:translateZ(34px) translateY(0)}50%{transform:translateZ(34px) translateY(-4px)}}',
    '@keyframes yuyuWhaleBob{0%,100%{transform:translateZ(42px) translateY(0) rotate(-3deg)}50%{transform:translateZ(42px) translateY(-5px) rotate(3deg)}}',
    '@keyframes yuyuPulse{0%,100%{opacity:1;transform:scale(1)}50%{opacity:.62;transform:scale(.92)}}',
    '@keyframes yuyuFadeUp{from{opacity:0;transform:translateY(5px)}to{opacity:1;transform:translateY(0)}}',
    // 快捷硬件胶囊
    '.yuyu-qcap{appearance:none;display:inline-flex;align-items:center;gap:6px;padding:5px 10px;border-radius:9px;border:1px solid var(--yuyu-stroke-2);background:rgba(255,253,251,.88);color:var(--yuyu-ink);font-size:12px;font-weight:500;cursor:pointer;transition:all .18s var(--yuyu-ease)}',
    '.yuyu-qcap:hover:not(:disabled){border-color:var(--yuyu-wisteria);background:#fff;transform:translateY(-1px)}',
    '.yuyu-qcap:disabled{opacity:.5;cursor:not-allowed}',
    '.yuyu-qcap[data-on=true]{background:var(--yuyu-ok-soft);border-color:rgba(45,138,107,.34);color:#1F6B51}',
    '.yuyu-qcap-dot{width:7px;height:7px;border-radius:999px;background:var(--yuyu-ink-3);flex-shrink:0}',
    '.yuyu-qcap[data-on=true] .yuyu-qcap-dot{background:var(--yuyu-ok);box-shadow:0 0 0 3px rgba(45,138,107,.18)}',
    // 标签徽章
    '.yuyu-tag{display:inline-flex;align-items:center;gap:5px;border-radius:999px;padding:2px 9px;font-size:11.5px;font-weight:600;color:var(--yuyu-ink-2);background:var(--yuyu-paper-deep);border:1px solid var(--yuyu-stroke);white-space:nowrap}',
    '.yuyu-dot{width:6px;height:6px;border-radius:999px;background:currentColor;flex-shrink:0}',
    '.yuyu-tag[data-tone=ok]{color:var(--yuyu-ok);background:var(--yuyu-ok-soft);border-color:rgba(45,138,107,.24)}',
    '.yuyu-tag[data-tone=warn]{color:var(--yuyu-warn);background:var(--yuyu-warn-soft);border-color:rgba(184,117,32,.26)}',
    '.yuyu-tag[data-tone=err]{color:var(--yuyu-err);background:var(--yuyu-err-soft);border-color:rgba(188,63,87,.26)}',
    '.yuyu-tag[data-tone=info]{color:var(--yuyu-plum);background:var(--yuyu-tile);border-color:rgba(150,122,155,.30)}',
    '.yuyu-tag[data-tone=gold]{color:var(--yuyu-berry);background:var(--yuyu-blush);border-color:rgba(184,82,130,.28)}',
    '.yuyu-tag[data-tone=ribbon]{color:var(--yuyu-ribbon);background:var(--yuyu-ribbon-soft);border-color:rgba(122,134,156,.25)}',
    // 6 分区主导航栏 + 滑动胶囊
    '.yuyu-tabs{position:relative;display:inline-flex;align-items:center;gap:3px;padding:5px;border-radius:14px;background:var(--yuyu-paper-deep);border:1px solid var(--yuyu-stroke);margin:0 0 16px;flex-wrap:wrap;max-width:100%}',
    '.yuyu-tab{position:relative;z-index:2;appearance:none;background:transparent;border:0;border-radius:10px;padding:7px 14px;font-size:13px;font-weight:500;color:var(--yuyu-ink-2);cursor:pointer;display:inline-flex;align-items:center;gap:6px;white-space:nowrap;transition:background .16s ease,color .16s ease,box-shadow .16s ease}',
    '.yuyu-tab:hover{color:var(--yuyu-plum);background:rgba(255,253,251,.55)}',
    '.yuyu-tab[aria-selected=true]{background:var(--yuyu-surface);color:var(--yuyu-plum);font-weight:650;box-shadow:0 2px 8px rgba(72,42,60,.08),0 0 0 1px var(--yuyu-stroke)}',
    '.yuyu-tab:focus-visible{outline:2px solid var(--yuyu-plum);outline-offset:1px}',
    '.yuyu-tab-badge{font-size:10.5px;padding:1px 6px;border-radius:999px;background:rgba(97,56,78,.09);color:var(--yuyu-plum);font-weight:600}',
    // 二级分段控制
    '.yuyu-seg{display:inline-flex;align-items:center;gap:3px;padding:4px;border-radius:11px;background:var(--yuyu-paper-deep);border:1px solid var(--yuyu-stroke);flex-wrap:wrap}',
    '.yuyu-seg-btn{appearance:none;border:0;background:transparent;color:var(--yuyu-ink-2);border-radius:8px;padding:5px 12px;font-size:12.5px;font-weight:500;cursor:pointer;display:inline-flex;align-items:center;gap:5px;transition:all .16s ease}',
    '.yuyu-seg-btn:hover{color:var(--yuyu-plum)}',
    '.yuyu-seg-btn[aria-pressed=true]{background:var(--yuyu-surface);color:var(--yuyu-plum);font-weight:600;box-shadow:0 1px 3px rgba(72,42,60,.07),0 0 0 1px var(--yuyu-stroke)}',
    // 卡片、KPI 与栅格
    '.yuyu-pane{animation:yuyuFadeUp .22s var(--yuyu-ease)}',
    '.yuyu-grid-2{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:13px;margin:0 0 13px}',
    '.yuyu-grid-ov{display:grid;grid-template-columns:minmax(0,1.16fr) minmax(0,.92fr);gap:13px;margin:0 0 13px;align-items:start}',
    '.yuyu-kpi-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:11px;margin:0 0 13px}',
    '.yuyu-kpi{border:1px solid var(--yuyu-stroke);border-radius:14px;padding:13px 14px;background:var(--yuyu-surface);box-shadow:0 2px 8px rgba(72,42,60,.04);display:flex;flex-direction:column;gap:4px;transition:transform .2s var(--yuyu-spring),border-color .2s ease,box-shadow .2s ease}',
    '.yuyu-kpi:hover{transform:translateY(-2px);border-color:rgba(150,122,155,.34);box-shadow:0 10px 24px -10px rgba(72,42,60,.12)}',
    '.yuyu-kpi[data-accent=true]{border-color:rgba(150,122,155,.30);background:linear-gradient(150deg,#FFFDFB 36%,#F8EFF6 100%)}',
    '.yuyu-kpi-label{display:flex;align-items:center;gap:6px;font-size:12px;color:var(--yuyu-ink-2)}',
    '.yuyu-kpi-val{font-size:20px;font-weight:700;color:var(--yuyu-plum);letter-spacing:-0.02em;line-height:1.2}',
    '.yuyu-kpi-sub{font-size:11.5px;color:var(--yuyu-ink-3);line-height:1.35}',
    '.yuyu-card{border:1px solid var(--yuyu-stroke);border-radius:15px;padding:16px 18px;margin:0 0 13px;background:var(--yuyu-surface);box-shadow:0 3px 12px -2px rgba(72,42,60,.05),0 1px 2px rgba(72,42,60,.03);transition:border-color .18s ease}',
    '.yuyu-card:hover{border-color:rgba(150,122,155,.26)}',
    '.yuyu-grid-2>.yuyu-card{margin:0}',
    '.yuyu-card-head{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;margin:0 0 12px}',
    '.yuyu-card-title{display:flex;align-items:center;gap:9px;min-width:0}',
    '.yuyu-icon-tile{width:28px;height:28px;border-radius:8px;display:inline-flex;align-items:center;justify-content:center;color:var(--yuyu-plum);background:var(--yuyu-tile);flex-shrink:0}',
    '.yuyu-card h2{font-size:14.5px;font-weight:650;margin:0;letter-spacing:-0.01em;color:var(--yuyu-ink)}',
    '.yuyu-row{display:flex;gap:8px;flex-wrap:wrap;align-items:center}',
    '.yuyu-kv{display:grid;grid-template-columns:minmax(96px,auto) 1fr;gap:7px 14px;font-size:13px;margin:0;align-items:baseline}',
    '.yuyu-kv dt{color:var(--yuyu-ink-2);font-size:12.5px}',
    '.yuyu-kv dd{margin:0;overflow-wrap:anywhere}',
    // Token 明细与 7 日柱状图
    '.yuyu-token-grid{display:grid;grid-template-columns:minmax(0,1.2fr) minmax(0,1fr);gap:14px;align-items:end}',
    '.yuyu-token-bar{display:flex;height:9px;border-radius:999px;overflow:hidden;background:var(--yuyu-paper-deep);margin:10px 0 8px}',
    '.yuyu-token-seg-cache{background:var(--yuyu-wisteria);transition:width .25s ease}',
    '.yuyu-token-seg-cache-write{background:#A98BB8;transition:width .25s ease}',
    '.yuyu-token-seg-input{background:var(--yuyu-plum);transition:width .25s ease}',
    '.yuyu-token-seg-out{background:var(--yuyu-berry);transition:width .25s ease}',
    '.yuyu-token-seg-other{background:rgba(122,134,156,.45);transition:width .25s ease}',
    '.yuyu-token-legend{display:flex;flex-wrap:wrap;gap:8px 13px;font-size:12px;color:var(--yuyu-ink-2)}',
    '.yuyu-token-legend-item{display:inline-flex;align-items:center;gap:5px}',
    '.yuyu-legend-dot{width:8px;height:8px;border-radius:999px;flex-shrink:0}',
    '.yuyu-spark{display:flex;align-items:flex-end;gap:6px;height:74px;padding:8px 8px 0;border-radius:11px;background:var(--yuyu-paper);border:1px solid var(--yuyu-stroke)}',
    '.yuyu-spark-col{flex:1;min-width:0;display:flex;flex-direction:column;align-items:center;justify-content:flex-end;gap:4px;height:100%}',
    '.yuyu-spark-track{width:100%;max-width:26px;flex:1;display:flex;align-items:flex-end;justify-content:center}',
    '.yuyu-spark-fill{width:100%;border-radius:5px 5px 2px 2px;background:linear-gradient(180deg,var(--yuyu-wisteria),rgba(150,122,155,.5));min-height:3px;transition:height .22s ease,transform .16s ease}',
    '.yuyu-spark-col[data-today=true] .yuyu-spark-fill{background:linear-gradient(180deg,var(--yuyu-berry),var(--yuyu-plum))}',
    '.yuyu-spark-col:hover .yuyu-spark-fill{transform:scaleY(1.06)}',
    '.yuyu-spark-day{font-size:10.5px;color:var(--yuyu-ink-3);padding-bottom:4px;white-space:nowrap}',
    // 按钮
    '.yuyu-btn{appearance:none;border:1px solid var(--yuyu-stroke-2);background:var(--yuyu-surface);color:var(--yuyu-ink);border-radius:9px;padding:6px 12px;font-size:12.5px;font-weight:550;cursor:pointer;display:inline-flex;align-items:center;gap:6px;line-height:1.35;transition:all .15s var(--yuyu-ease)}',
    '.yuyu-btn:hover:not(:disabled){background:#FBF6F9;border-color:var(--yuyu-wisteria);color:var(--yuyu-plum);transform:translateY(-1px)}',
    '.yuyu-btn:active:not(:disabled){transform:scale(.98)}',
    '.yuyu-btn[data-primary=true]{background:var(--yuyu-plum);border-color:var(--yuyu-plum);color:#ffffff;box-shadow:0 3px 10px -2px rgba(97,56,78,.32)}',
    '.yuyu-btn[data-primary=true]:hover:not(:disabled){background:var(--yuyu-plum-hover);border-color:var(--yuyu-plum-hover);color:#ffffff}',
    '.yuyu-btn[data-tone=danger]:hover:not(:disabled){background:var(--yuyu-err-soft);border-color:rgba(188,63,87,.42);color:var(--yuyu-err)}',
    '.yuyu-btn[data-size=sm]{padding:4px 10px;font-size:12px;border-radius:7px}',
    '.yuyu-btn:disabled{opacity:.48;cursor:not-allowed}',
    '.yuyu-btn:focus-visible{outline:2px solid var(--yuyu-plum);outline-offset:2px}',
    // 提示条、子分组、列表与表单
    '.yuyu-muted{color:var(--yuyu-ink-2);font-size:12px;line-height:1.5}',
    '.yuyu-banner{display:flex;align-items:flex-start;gap:9px;border-radius:11px;padding:10px 13px;font-size:12.5px;margin:0 0 12px;line-height:1.5}',
    '.yuyu-alert{border:1px solid rgba(188,63,87,.28);background:var(--yuyu-err-soft);color:var(--yuyu-err)}',
    '.yuyu-warn{border:1px solid rgba(184,117,32,.30);background:var(--yuyu-warn-soft);color:#8A5311}',
    '.yuyu-subcard{margin-top:10px;padding:12px 14px;border-radius:11px;background:var(--yuyu-paper);border:1px solid var(--yuyu-stroke)}',
    '.yuyu-subcard-head{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin:0 0 8px}',
    '.yuyu-subcard-title{font-size:13px;font-weight:600;color:var(--yuyu-plum);margin:0;display:inline-flex;align-items:center;gap:6px}',
    '.yuyu-highlight-item{padding:11px 13px;border-radius:11px;background:var(--yuyu-paper);border:1px solid var(--yuyu-stroke);border-left:3px solid var(--yuyu-berry);margin-bottom:9px}',
    '.yuyu-highlight-item:last-child{margin-bottom:0}',
    '.yuyu-highlight-quote{margin:6px 0 0;font-size:13.5px;line-height:1.68;color:var(--yuyu-ink);white-space:pre-wrap}',
    '.yuyu-list{list-style:none;padding:0;margin:0}',
    '.yuyu-list li{padding:9px 0;border-bottom:1px solid var(--yuyu-stroke);font-size:13px}',
    '.yuyu-list li:last-child{border-bottom:0;padding-bottom:2px}',
    '.yuyu-table-wrap{overflow-x:auto}',
    '.yuyu-table{width:100%;border-collapse:collapse;font-size:13px}',
    '.yuyu-table th{text-align:left;color:var(--yuyu-ink-2);font-weight:550;font-size:12px;padding:8px 10px;border-bottom:1px solid var(--yuyu-stroke)}',
    '.yuyu-table td{padding:9px 10px;border-bottom:1px solid var(--yuyu-stroke);vertical-align:middle}',
    '.yuyu-table tbody tr:last-child td{border-bottom:0}',
    '.yuyu-input{border:1px solid var(--yuyu-stroke-2);background:var(--yuyu-surface);color:var(--yuyu-ink);border-radius:9px;padding:5px 10px;font-size:13px;line-height:1.35;transition:border-color .14s ease,box-shadow .14s ease}',
    '.yuyu-input:focus,.yuyu-input:focus-visible{outline:none;border-color:var(--yuyu-plum);box-shadow:0 0 0 3px rgba(97,56,78,.12)}',
    '.yuyu-field{display:flex;flex-direction:column;gap:4px;font-size:12.5px}',
    '.yuyu-field-label{color:var(--yuyu-ink-2);font-size:12px;font-weight:500}',
    '.yuyu-search{position:relative;display:inline-flex;align-items:center;flex:1 1 220px}',
    '.yuyu-search-ico{position:absolute;left:10px;color:var(--yuyu-ink-3);pointer-events:none}',
    '.yuyu-search .yuyu-input{width:100%;padding-left:32px;box-sizing:border-box}',
    '.yuyu-chips{display:flex;gap:6px;flex-wrap:wrap}',
    '.yuyu-chip{display:inline-flex;align-items:center;gap:6px;padding:4px 10px;border-radius:999px;font-size:12px;border:1px solid var(--yuyu-stroke);background:var(--yuyu-paper);color:var(--yuyu-ink)}',
    '.yuyu-chip[data-off=true]{opacity:.68;color:var(--yuyu-ink-2)}',
    '.yuyu-pill{appearance:none;border:1px solid var(--yuyu-stroke);background:var(--yuyu-paper);color:var(--yuyu-ink-2);border-radius:999px;padding:4px 11px;font-size:12px;font-weight:500;cursor:pointer;transition:all .14s ease}',
    '.yuyu-pill[aria-pressed=true]{background:var(--yuyu-tile);border-color:rgba(150,122,155,.42);color:var(--yuyu-plum);font-weight:600}',
    // 会话行
    '.yuyu-session-item{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:11px 13px;border-radius:12px;background:var(--yuyu-paper);border:1px solid var(--yuyu-stroke);margin-bottom:8px;flex-wrap:wrap;transition:transform .18s var(--yuyu-spring),border-color .18s ease}',
    '.yuyu-session-item:hover{border-color:rgba(150,122,155,.34);transform:translateY(-1px)}',
    '.yuyu-session-item[data-master=true]{background:linear-gradient(125deg,#FFFDFB 52%,#FDF2F7 100%);border-color:rgba(184,82,130,.24)}',
    '.yuyu-session-main{display:flex;align-items:center;gap:10px;min-width:220px;flex:1 1 280px}',
    '.yuyu-session-meta{display:flex;flex-direction:column;gap:3px;min-width:0}',
    '.yuyu-session-name{display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:13.5px;font-weight:600}',
    '.yuyu-session-sub{font-size:12px;color:var(--yuyu-ink-2)}',
    '.yuyu-session-ops{display:flex;align-items:center;gap:6px;flex-wrap:wrap}',
    '.yuyu-session-model-ctrl{display:inline-flex;align-items:center;gap:5px;flex-wrap:wrap}',
    '.yuyu-session-model-select{font-size:12px;padding:4px 8px;border-radius:7px;max-width:210px;min-width:136px}',
    '.yuyu-session-effort-select{font-size:12px;padding:4px 7px;border-radius:7px;max-width:96px}',
    // 人物档案双栏 Master-Detail + 方案 A 记忆星砂瓶卡片
    '.yuyu-people-split{display:grid;grid-template-columns:252px minmax(0,1fr);gap:14px;align-items:start}',
    '.yuyu-person-list{display:flex;flex-direction:column;gap:7px;max-height:460px;overflow-y:auto;padding-right:2px}',
    '.yuyu-person-card{appearance:none;width:100%;text-align:left;padding:10px 12px;border-radius:12px;background:var(--yuyu-surface);border:1px solid var(--yuyu-stroke);cursor:pointer;display:flex;align-items:center;gap:10px;transition:transform .2s var(--yuyu-spring),border-color .18s ease,box-shadow .18s ease}',
    '.yuyu-person-card:hover{transform:translateY(-2px);border-color:rgba(150,122,155,.42);box-shadow:0 6px 16px -6px rgba(72,42,60,.14)}',
    '.yuyu-person-card[aria-selected=true]{background:linear-gradient(135deg,#FFFDFB,#F8EFF7);border-color:var(--yuyu-plum);box-shadow:0 6px 18px -6px rgba(97,56,78,.22)}',
    '.yuyu-person-av{width:34px;height:34px;border-radius:10px;background:var(--yuyu-tile);color:var(--yuyu-plum);font-weight:700;font-size:13px;display:inline-flex;align-items:center;justify-content:center;flex-shrink:0}',
    '.yuyu-person-card[data-owner=true] .yuyu-person-av{background:linear-gradient(145deg,var(--yuyu-berry),var(--yuyu-plum));color:#fff}',
    '.yuyu-mem-postcard{margin-top:10px;border-radius:13px;overflow:hidden;border:1px solid var(--yuyu-stroke);background:var(--yuyu-surface);box-shadow:0 3px 10px -2px rgba(72,42,60,.06);cursor:pointer;transition:transform .22s var(--yuyu-spring),box-shadow .22s ease}',
    '.yuyu-mem-postcard:hover{transform:translateY(-2px);box-shadow:0 10px 22px -8px rgba(72,42,60,.15)}',
    '.yuyu-mem-postcard img{width:100%;height:166px;object-fit:cover;object-position:center 28%;display:block}',
    '.yuyu-mem-postcard-cap{padding:9px 11px;font-size:11.5px;color:var(--yuyu-ink-2);line-height:1.45}',
    // 开关与表单行
    '.yuyu-setting-list{display:flex;flex-direction:column;gap:8px}',
    '.yuyu-switch-row{display:flex;align-items:center;justify-content:space-between;gap:14px;padding:9px 12px;border-radius:11px;background:var(--yuyu-paper);border:1px solid var(--yuyu-stroke);cursor:pointer;transition:border-color .14s ease}',
    '.yuyu-switch-row:hover{border-color:rgba(150,122,155,.34)}',
    '.yuyu-switch-copy{display:flex;flex-direction:column;gap:2px;font-size:13px;line-height:1.4}',
    '.yuyu-switch{position:relative;display:inline-flex;align-items:center;width:38px;height:21px;flex-shrink:0}',
    '.yuyu-switch input{position:absolute;opacity:0;width:1px;height:1px;margin:0}',
    '.yuyu-switch-track{width:38px;height:21px;border-radius:999px;background:rgba(122,134,156,.34);transition:background .16s ease;position:relative}',
    '.yuyu-switch input:checked+.yuyu-switch-track{background:var(--yuyu-plum)}',
    '.yuyu-switch input:focus-visible+.yuyu-switch-track{outline:2px solid var(--yuyu-plum);outline-offset:2px}',
    '.yuyu-switch-thumb{position:absolute;top:2.5px;left:2.5px;width:16px;height:16px;border-radius:999px;background:#ffffff;box-shadow:0 1px 3px rgba(54,43,51,.22);transition:transform .22s var(--yuyu-spring)}',
    '.yuyu-switch input:checked+.yuyu-switch-track .yuyu-switch-thumb{transform:translateX(17px)}',
    '.yuyu-num-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(196px,1fr));gap:8px;margin-top:8px}',
    '.yuyu-num-field{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 10px;border-radius:10px;background:var(--yuyu-paper);border:1px solid var(--yuyu-stroke);font-size:12.5px}',
    '.yuyu-num-ctrl{display:inline-flex;align-items:center;gap:5px;flex-shrink:0}',
    '.yuyu-num-ctrl .yuyu-input{padding:3px 7px;text-align:right}',
    '.yuyu-unit{font-size:12px;color:var(--yuyu-ink-2)}',
    '.yuyu-form-footer{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-top:12px;padding-top:10px;border-top:1px solid var(--yuyu-stroke)}',
    '.yuyu-hr{border:none;border-top:1px solid var(--yuyu-stroke);margin:12px 0}',
    // 日记双场景横幅 + 月历 + 3D 翻页手帐本
    '.yuyu-diary-banner{position:relative;height:168px;border-radius:16px;overflow:hidden;margin:0 0 14px;border:1px solid var(--yuyu-stroke);box-shadow:0 4px 14px -4px rgba(72,42,60,.08);cursor:pointer;background:var(--yuyu-paper)}',
    '.yuyu-diary-banner img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;transition:opacity .45s var(--yuyu-ease),transform .6s var(--yuyu-ease)}',
    '.yuyu-diary-banner .yuyu-db-pub{object-position:center 26%;opacity:1}',
    '.yuyu-diary-banner .yuyu-db-prv{object-position:center 32%;opacity:0}',
    '.yuyu-diary-banner[data-book=private] .yuyu-db-pub{opacity:0;transform:scale(1.03)}',
    '.yuyu-diary-banner[data-book=private] .yuyu-db-prv{opacity:1}',
    '.yuyu-diary-banner-ov{position:absolute;inset:0;padding:16px 20px;display:flex;flex-direction:column;justify-content:flex-end;background:linear-gradient(90deg,rgba(250,247,242,.92) 0%,rgba(250,247,242,.55) 38%,rgba(250,247,242,.04) 72%);transition:background .45s ease}',
    '.yuyu-diary-banner[data-book=private] .yuyu-diary-banner-ov{background:linear-gradient(90deg,rgba(24,34,68,.82) 0%,rgba(36,46,84,.42) 44%,transparent 76%);color:#fff}',
    '.yuyu-diary-banner-title{margin:0 0 3px;font-size:16px;font-weight:700;color:var(--yuyu-plum)}',
    '.yuyu-diary-banner[data-book=private] .yuyu-diary-banner-title{color:#FFF8FC}',
    '.yuyu-diary-banner[data-book=private] .yuyu-muted{color:rgba(235,242,255,.84)}',
    '.yuyu-diary-layout{display:grid;grid-template-columns:258px minmax(0,1fr);gap:14px;align-items:start}',
    '.yuyu-cal-card{background:var(--yuyu-surface);border:1px solid var(--yuyu-stroke);border-radius:15px;padding:13px 14px;box-shadow:0 2px 10px -2px rgba(72,42,60,.05)}',
    '.yuyu-cal-head{display:flex;align-items:center;justify-content:space-between;margin-bottom:9px;font-weight:650;color:var(--yuyu-plum);font-size:13px}',
    '.yuyu-cal-week,.yuyu-cal-grid{display:grid;grid-template-columns:repeat(7,1fr);gap:3px;text-align:center}',
    '.yuyu-cal-week span{font-size:11px;color:var(--yuyu-ink-3);padding-bottom:4px}',
    '.yuyu-cal-day{appearance:none;border:1px solid transparent;background:transparent;border-radius:8px;padding:5px 0 3px;font-size:12px;color:var(--yuyu-ink-2);cursor:pointer;display:flex;flex-direction:column;align-items:center;gap:2px;transition:all .14s ease}',
    '.yuyu-cal-day:hover:not(:disabled){background:var(--yuyu-paper-deep);color:var(--yuyu-plum)}',
    '.yuyu-cal-day[data-has=true]{color:var(--yuyu-ink);font-weight:600}',
    '.yuyu-cal-day[aria-pressed=true]{background:var(--yuyu-plum);color:#fff}',
    '.yuyu-cal-day:disabled{opacity:.34;cursor:default}',
    '.yuyu-cal-dots{display:flex;gap:2px;height:4px}',
    '.yuyu-cal-dot{width:4px;height:4px;border-radius:999px}',
    '.yuyu-diary-stage{perspective:1300px}',
    '.yuyu-paper{position:relative;margin:0 0 12px;padding:22px 26px 24px 32px;border-radius:15px;background:repeating-linear-gradient(180deg,transparent 0,transparent 31px,rgba(150,122,155,.075) 31px,rgba(150,122,155,.075) 32px),linear-gradient(180deg,#FFFDF9 0%,#FBF7F0 100%);border:1px solid rgba(150,122,155,.26);box-shadow:-5px 0 0 -1px #EFE7DD,-6px 0 0 0 rgba(97,56,78,.14),0 10px 26px -10px rgba(72,42,60,.11);transform-origin:left center;transition:transform .3s var(--yuyu-ease),opacity .22s ease;overflow:hidden}',
    '.yuyu-paper::before{content:"";position:absolute;left:15px;top:14px;bottom:14px;width:1px;border-left:1px dashed rgba(184,82,130,.28)}',
    '.yuyu-paper::after{content:"";position:absolute;top:0;left:0;right:0;height:5px;background:radial-gradient(circle at 7px 0,rgba(150,122,155,.24) 4px,transparent 4.5px) repeat-x;background-size:14px 6px}',
    '.yuyu-paper[data-book=private]{background:repeating-linear-gradient(180deg,transparent 0,transparent 31px,rgba(184,82,130,.07) 31px,rgba(184,82,130,.07) 32px),linear-gradient(180deg,#FFFDFE 0%,#FAF3F7 100%);border-color:rgba(184,82,130,.28)}',
    '.yuyu-paper[data-flip=true]{transform:rotateY(-11deg) scale(.985);opacity:.5}',
    '.yuyu-paper h3{font-size:18px;font-weight:700;color:var(--yuyu-plum);margin:10px 0;padding-bottom:8px;border-bottom:1px solid var(--yuyu-stroke)}',
    '.yuyu-paper p{white-space:pre-wrap;line-height:1.95;margin:0;font-size:13.5px;max-width:64ch}',
    '.yuyu-diary-wm{position:absolute;right:16px;bottom:12px;opacity:.10;color:var(--yuyu-whale);pointer-events:none}',
    // 引用块、折叠面板、设置双栏与月下条
    '.yuyu-quote-box{margin-top:6px;padding:8px 11px;border-radius:9px;background:var(--yuyu-paper);border-left:3px solid var(--yuyu-berry);font-size:12px;color:var(--yuyu-ink-2);line-height:1.55}',
    '.yuyu-code-chip{display:inline-flex;align-items:center;padding:3px 9px;border-radius:6px;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:12px;background:var(--yuyu-paper-deep);color:var(--yuyu-plum)}',
    '.yuyu-disclosure{border:1px solid var(--yuyu-stroke);border-radius:12px;background:var(--yuyu-surface);margin:0 0 12px;overflow:hidden}',
    '.yuyu-disclosure summary{list-style:none;cursor:pointer;padding:11px 15px;font-size:13px;font-weight:600;color:var(--yuyu-plum);display:flex;align-items:center;justify-content:space-between;gap:8px;user-select:none}',
    '.yuyu-disclosure summary::-webkit-details-marker{display:none}',
    '.yuyu-disclosure-chev{transition:transform .16s ease;color:var(--yuyu-ink-2)}',
    '.yuyu-disclosure[open] .yuyu-disclosure-chev{transform:rotate(180deg)}',
    '.yuyu-disclosure-body{padding:0 15px 14px;border-top:1px solid var(--yuyu-stroke)}',
    '.yuyu-sub-details{margin-top:6px;border:1px solid var(--yuyu-stroke);border-radius:9px;padding:7px 11px;background:var(--yuyu-paper)}',
    '.yuyu-sub-details summary{cursor:pointer;font-size:12px;font-weight:600;color:var(--yuyu-plum)}',
    '.yuyu-settings-layout{display:grid;grid-template-columns:198px minmax(0,1fr);gap:14px;align-items:start}',
    '.yuyu-settings-rail{position:sticky;top:12px;background:var(--yuyu-surface);border:1px solid var(--yuyu-stroke);border-radius:14px;padding:7px;display:flex;flex-direction:column;gap:3px;box-shadow:0 2px 8px rgba(72,42,60,.04)}',
    '.yuyu-rail-btn{appearance:none;border:0;background:transparent;text-align:left;padding:9px 11px;border-radius:9px;font-size:13px;font-weight:500;color:var(--yuyu-ink-2);cursor:pointer;display:flex;align-items:center;gap:8px;transition:all .15s ease}',
    '.yuyu-rail-btn:hover{background:var(--yuyu-paper);color:var(--yuyu-plum)}',
    '.yuyu-rail-btn[aria-current=true]{background:var(--yuyu-tile);color:var(--yuyu-plum);font-weight:650}',
    '.yuyu-set-pane{display:none}',
    '.yuyu-set-pane[data-active=true]{display:block;animation:yuyuFadeUp .2s var(--yuyu-ease)}',
    '.yuyu-moon-strip{position:relative;height:82px;border-radius:12px;overflow:hidden;margin-bottom:12px;border:1px solid var(--yuyu-stroke)}',
    '.yuyu-moon-strip img{width:100%;height:100%;object-fit:cover;object-position:center 35%;display:block}',
    '.yuyu-moon-strip-cap{position:absolute;inset:0;padding:10px 15px;display:flex;flex-direction:column;justify-content:center;background:linear-gradient(90deg,rgba(22,32,66,.80),rgba(22,32,66,.26) 66%,transparent);color:#fff}',
    // 低功耗、五步诊断与就绪网格
    '.yuyu-lp-bar{border-left:3px solid var(--yuyu-stroke);transition:border-color .16s ease,background .16s ease}',
    '.yuyu-lp-bar[data-active=true]{border-left-color:var(--yuyu-ok);background:linear-gradient(135deg,rgba(45,138,107,.07) 0%,var(--yuyu-surface) 60%)}',
    '.yuyu-lp-head{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}',
    '.yuyu-lp-meta{display:flex;align-items:center;gap:10px;min-width:0;flex:1 1 260px}',
    '.yuyu-lp-ops{display:flex;align-items:center;gap:7px;flex-wrap:wrap}',
    '.yuyu-lp-presets{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;margin:8px 0 12px}',
    '.yuyu-lp-preset{appearance:none;text-align:left;padding:10px 12px;border-radius:11px;border:1px solid var(--yuyu-stroke);background:var(--yuyu-paper);color:var(--yuyu-ink);cursor:pointer;display:flex;flex-direction:column;gap:3px;transition:all .15s var(--yuyu-spring)}',
    '.yuyu-lp-preset:hover{transform:translateY(-1px);border-color:var(--yuyu-wisteria)}',
    '.yuyu-lp-preset[aria-pressed=true]{background:linear-gradient(145deg,#FFFDFB,#F4EAF7);border-color:var(--yuyu-plum);box-shadow:0 4px 12px -4px rgba(97,56,78,.22)}',
    '.yuyu-lp-preset-title{font-size:13px;font-weight:600;display:flex;align-items:center;gap:6px}',
    '.yuyu-lp-preset-sub{font-size:11.5px;color:var(--yuyu-ink-2)}',
    '.yuyu-lp-displays{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px}',
    '.yuyu-link-btn{appearance:none;background:transparent;border:0;padding:0;margin:0;color:var(--yuyu-plum);font:inherit;font-weight:600;cursor:pointer;text-decoration:underline;text-underline-offset:2px;text-align:left}',
    '.yuyu-ov-diag .yuyu-diagnostics-card{border:0;box-shadow:none;padding:10px 0 0;margin:0;background:transparent}',
    '.yuyu-ready-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:8px;margin-top:10px}',
    '.yuyu-ready-cell{padding:8px 10px;border-radius:10px;background:var(--yuyu-paper);border:1px solid var(--yuyu-stroke);display:flex;flex-direction:column;gap:2px}',
    '.yuyu-ready-k{font-size:11.5px;color:var(--yuyu-ink-2)}',
    '.yuyu-ready-v{font-size:12.5px;font-weight:550;color:var(--yuyu-ink);overflow-wrap:anywhere}',
    '.yuyu-trace-steps{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:7px;margin-top:10px}',
    '.yuyu-trace-step{padding:8px 9px;border-radius:10px;background:var(--yuyu-paper);border:1px solid var(--yuyu-stroke);display:flex;flex-direction:column;gap:3px;min-width:0}',
    '.yuyu-trace-step[data-status=ok]{border-color:rgba(45,138,107,.32);background:linear-gradient(180deg,#FFFDFB,#F4FBF8)}',
    '.yuyu-trace-step[data-status=waiting]{border-color:rgba(150,122,155,.42)}',
    '.yuyu-trace-step[data-status=warn],.yuyu-trace-step[data-status=unknown]{border-color:rgba(184,117,32,.38);background:linear-gradient(180deg,#FFFDFB,#FEF8EC)}',
    '.yuyu-trace-step[data-status=err]{border-color:rgba(188,63,87,.38);background:linear-gradient(180deg,#FFFDFB,#FDF1F3)}',
    '.yuyu-trace-head{display:flex;align-items:center;justify-content:space-between;gap:4px;font-size:11.5px;font-weight:650}',
    '.yuyu-trace-desc{font-size:11.5px;color:var(--yuyu-ink-2);line-height:1.4;overflow-wrap:anywhere}',
    '.yuyu-footer{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-top:10px;padding:8px 0 0;border-top:1px solid var(--yuyu-stroke);font-size:12px;color:var(--yuyu-ink-2)}',
    // 3D 设定画廊弹窗
    '.yuyu-modal-bg{position:fixed;inset:0;z-index:900;background:rgba(44,34,42,.52);backdrop-filter:blur(8px);display:flex;align-items:center;justify-content:center;padding:18px}',
    '.yuyu-modal-stage{perspective:1300px;max-width:880px;width:100%}',
    '.yuyu-modal-card{background:var(--yuyu-paper);border:1px solid rgba(150,122,155,.38);border-radius:18px;padding:16px 20px;box-shadow:0 28px 60px -16px rgba(32,18,28,.40)}',
    '.yuyu-gallery-view{height:min(54vh,450px);border-radius:13px;overflow:hidden;border:1px solid var(--yuyu-stroke);background:repeating-linear-gradient(180deg,transparent 0,transparent 35px,var(--yuyu-paper-line) 35px,var(--yuyu-paper-line) 36px),#FAF7F2;display:flex;align-items:center;justify-content:center}',
    '.yuyu-gallery-img{max-width:100%;max-height:100%;object-fit:contain;display:block}',
    '.yuyu-lineup{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:8px;width:100%;height:100%;padding:12px;align-items:end}',
    '.yuyu-lineup-cell{display:flex;flex-direction:column;align-items:center;justify-content:flex-end;gap:6px;height:100%;background:rgba(255,253,251,.75);border:1px solid var(--yuyu-stroke);border-radius:11px;padding:8px 6px}',
    '.yuyu-lineup-cell img{max-height:calc(100% - 24px);max-width:100%;object-fit:contain;filter:drop-shadow(0 6px 10px rgba(72,42,60,.14))}',
    // 扩展中心
    '.yuyu-ext-split{display:grid;grid-template-columns:minmax(260px,340px) minmax(0,1fr);gap:14px;align-items:start}',
    '.yuyu-ext-item{width:100%;text-align:left;appearance:none;border:1px solid var(--yuyu-stroke);border-radius:13px;background:var(--yuyu-surface);padding:12px 13px;cursor:pointer;display:flex;flex-direction:column;gap:6px;transition:all .16s var(--yuyu-ease)}',
    '.yuyu-ext-item:hover{border-color:var(--yuyu-wisteria);transform:translateY(-1px)}',
    '.yuyu-ext-item[data-selected=true]{border-color:var(--yuyu-plum);background:linear-gradient(145deg,#FFFDFB,#F6EFF8);box-shadow:0 6px 16px -8px rgba(97,56,78,.25)}',
    '.yuyu-ext-cap{display:inline-flex;align-items:center;gap:4px;padding:3px 8px;border-radius:999px;font-size:11.5px;border:1px solid var(--yuyu-stroke);background:var(--yuyu-paper);color:var(--yuyu-ink-2)}',
    '.yuyu-ext-cap[data-risk=high]{border-color:rgba(188,63,87,.35);background:var(--yuyu-err-soft);color:var(--yuyu-err)}',
    '.yuyu-ext-cap[data-risk=medium]{border-color:rgba(184,117,32,.32);background:var(--yuyu-warn-soft);color:var(--yuyu-warn)}',
    '.yuyu-ext-cap[data-added=true]{border-color:var(--yuyu-berry);background:var(--yuyu-blush);color:var(--yuyu-plum);font-weight:600}',
    '.yuyu-ext-trust{margin:10px 0;padding:12px 14px;border-radius:12px;border:1px solid rgba(184,117,32,.36);background:var(--yuyu-warn-soft);display:flex;flex-direction:column;gap:8px}',
    '.yuyu-ext-cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:10px;margin:10px 0}',
    '.yuyu-ext-dcard{padding:11px 13px;border-radius:11px;background:var(--yuyu-paper);border:1px solid var(--yuyu-stroke);display:flex;flex-direction:column;gap:4px}',
    '@media (max-width:860px){.yuyu-ext-split{grid-template-columns:1fr}}',
    // 窄屏响应（含 857px 最小窗）
    '@media (max-width:860px){.yuyu-hero{grid-template-columns:1fr}.yuyu-hero-portrait{height:172px}.yuyu-portrait-img{height:192px;margin-bottom:-18px}.yuyu-kpi-grid{grid-template-columns:repeat(2,minmax(0,1fr))}.yuyu-grid-2,.yuyu-grid-ov,.yuyu-people-split,.yuyu-diary-layout,.yuyu-settings-layout,.yuyu-token-grid{grid-template-columns:1fr}.yuyu-settings-rail{position:static;flex-direction:row;overflow-x:auto}.yuyu-rail-btn{white-space:nowrap}.yuyu-trace-steps{grid-template-columns:repeat(2,minmax(0,1fr))}}',
    '@media (max-width:560px){.yuyu-panel{padding:var(--dsh-frame-top-clearance,36px) 14px 36px}.yuyu-kpi-grid,.yuyu-lp-presets,.yuyu-trace-steps{grid-template-columns:1fr}.yuyu-tab{padding:6px 10px;font-size:12.5px}}'
  ].join('\n');

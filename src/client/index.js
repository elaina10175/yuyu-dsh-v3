// 羽羽面板（UI-C · 设定集轻盈手帐风）：由 client-src/*.js 自动拼装，请修改 client-src 后运行 npm run build:client。
// 约束（HANDOFF §11）：只用已有接口与白名单静态资产；不伪造统计；unknown 不算失败；不提供一键重发；
// 旧 status 响应不能覆盖刚完成的操作结果；低功耗模式自动暂停循环动画。
window.__ModuleLoader__.load({id:'@yvyv/dsh-plugin-yuyu',factory:require=>{
  const React=require('react'),h=React.createElement;

  // ================================ 01-shared.js ================================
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

  // ================================ 02-primitives.js ================================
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

  const HeroStage=({data,headTone,headTag,verChip,sub,topBtn,calmMode,busy,onLowPowerToggle,onOpenGallery})=>{
    const [spriteOverride,setSpriteOverride]=React.useState(null);
    const stageRef=React.useRef(null);
    const sheenRef=React.useRef(null);
    const spriteKey=resolveSpriteKey(data,spriteOverride);
    const mood=data?.mood??null;
    const moodLabel=mood?.name||'松弛平静';
    const moodDetail=mood?.reason?` · ${mood.reason}`:(mood?.hint?` · ${mood.hint}`:'');
    const lp=data?.lowPower;
    const lpOn=Boolean(lp?.active||lp?.virtualScreenActive||lp?.blackoutRunning);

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
          h('div',{className:'yuyu-head-title'},h('h1',null,botNameOf(data)),headTag,verChip),
          h('button',{type:'button',className:'yuyu-mood-bubble',onClick:cycleSprite,title:'当前心境来自后端 mood-state；点击可切换预览 5 套高清立绘差分'},
            h('span',{className:'yuyu-mood-spark','aria-hidden':'true'},'✦'),
            h('span',{className:'yuyu-mood-name'},moodLabel),
            moodDetail?h('span',{className:'yuyu-muted'},moodDetail):null),
          h('p',{className:'yuyu-sub'},'微信会话与长期记忆',sub),
          h('div',{className:'yuyu-hero-actions'},
            topBtn,
            lp&&lp.supported!==false?h('button',{type:'button',className:'yuyu-qcap','data-on':lpOn?'true':'false',disabled:busy==='lowPower',onClick:onLowPowerToggle},
              h('span',{className:'yuyu-qcap-dot'}),lpOn?(lp.virtualScreenActive?'低功耗 · 虚拟屏熄屏':'低功耗 · 静谧挂机'):'低功耗 · 满血中'):null,
            h('button',{type:'button',className:'yuyu-btn','data-size':'sm',onClick:()=>onOpenGallery?.('sheet')},
              h(Icon,{name:'image',size:13}),'设定画廊')),
          h('div',{className:'yuyu-sprite-pills',role:'group','aria-label':'切换立绘差分'},
            ...SPRITE_LABELS.map(([key,label])=>h('button',{key,type:'button',className:'yuyu-sp-btn','aria-pressed':spriteKey===key,
              onClick:()=>setSpriteOverride(spriteOverride===key?null:key)},label)))),
        h('div',{className:'yuyu-hero-portrait',onClick:()=>onOpenGallery?.('lineup'),title:'点击查看高清设定三视图与 5 套立绘差分'},
          h('div',{className:'yuyu-portrait-ring','aria-hidden':'true'}),
          h('div',{className:'yuyu-whale-float','aria-hidden':'true'},h(Icon,{name:'whale',size:18})),
          h('img',{className:'yuyu-portrait-img',src:assetUrl(data,spriteKey),alt:botNameOf(data),onError:assetOnError(spriteKey)}),
          h('span',{className:'yuyu-sheet-hint'},'✦ 设定图鉴'))));
  };

  const GalleryModal=({data,initialTab,onClose})=>{
    const [viewKey,setViewKey]=React.useState(initialTab||'sheet');
    if(!initialTab)return null;
    const bn=botNameOf(data);
    const items=[
      ['sheet','三视图设定稿',`${bn} · 设定三视图（FRONT / SIDE / BACK）`],
      ['lineup','5 套立绘差分','5 套高清情绪立绘一览'],
      ['diary','午后手帐','午后窗边写手帐 · 公开本插画'],
      ['moon','满月白花海','满月白花海 · 私密本与深夜挂机'],
      ['memoryJars','记忆星砂瓶','记忆星砂玻璃瓶 · 分会话隔离意象'],
    ];
    const current=items.find(it=>it[0]===viewKey)??items[0];
    return h('div',{className:'yuyu-modal-bg',role:'dialog','aria-modal':'true','aria-label':`${bn}高清设定画廊`,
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
                    h('img',{src:assetUrl(data,k),alt:lbl,onError:assetOnError(k)}),
                    h('span',{className:'yuyu-muted',style:{fontSize:11}},lbl))))
              :h('img',{className:'yuyu-gallery-img',src:assetUrl(data,viewKey),alt:current[2],onError:assetOnError(viewKey)})),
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

  // ================================ 03-hardware.js ================================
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

  // ================================ 04-overview.js ================================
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

  // ================================ 05-sessions-proactive.js ================================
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

  // ================================ 06-memory.js ================================
  // ---------------------------------------------------------------- 分区 3：记忆（双栏人物档案 + 方案 A 记忆星砂瓶 + 检索 + 群用语 + 置顶）
  const MemoryCardControls=({showDesktop=true}={})=>{
    const [platformRaw,setPlatform]=React.useState('wechat');
    const [tierRaw,setTier]=React.useState('all');
    const [queryRaw,setQuery]=React.useState('');
    const [itemsRaw,setItems]=React.useState(null);
    const [busy,setBusy]=React.useState(false);
    const [error,setError]=React.useState('');
    const querySeq=React.useRef(0);
    const platform=showDesktop&&platformRaw==='pet'?'pet':'wechat';
    const tier=['hot','archived'].includes(tierRaw)?tierRaw:'all';
    const query=typeof queryRaw==='string'?queryRaw:'';
    const items=Array.isArray(itemsRaw)?itemsRaw:null;

    const act=async item=>{
      const mine=++querySeq.current;
      setBusy(true);setError('');
      try{
        if(item)await call('memory',{values:{op:'narrative-pin',id:item.id,pinned:!item.pinned}});
        const res=await call('memory',{values:{op:'narrative-review',platform,card:'full',tier,query:query.trim()}});
        if(mine!==querySeq.current)return;
        setItems(res.items);
      }catch(problem){if(mine===querySeq.current)setError(problem.message);}
      finally{if(mine===querySeq.current)setBusy(false);}
    };
    const clarityText={vivid:'清晰',clear:'清楚',hazy:'模糊'};
    return h(Card,{title:'记忆卡置顶与热冷归档',icon:'pin'},
      h('form',{className:'yuyu-row',onSubmit:event=>{event.preventDefault();void act();}},
        h('select',{className:'yuyu-input','aria-label':'记忆来源',disabled:Boolean(busy),value:platform,onChange:event=>{
          ++querySeq.current;setPlatform(event.target.value);setItems(null);setError('');
        }},h('option',{value:'wechat'},'微信'),showDesktop?h('option',{value:'pet'},'桌宠'):null),
        h('select',{className:'yuyu-input','aria-label':'热冷层级',disabled:Boolean(busy),value:tier,onChange:event=>{
          ++querySeq.current;setTier(event.target.value);setItems(null);setError('');
        }},h('option',{value:'all'},'全部层级'),h('option',{value:'hot'},'热层（日常可见）'),h('option',{value:'archived'},'冷层（全量归档）')),
        h('div',{className:'yuyu-search'},
          h(Icon,{name:'search',size:14,className:'yuyu-search-ico'}),
          h('input',{className:'yuyu-input',value:query,maxLength:200,placeholder:'查找一件想置顶的事','aria-label':'查找记忆卡',
            onChange:event=>setQuery(event.target.value)})),
        h('button',{className:'yuyu-btn',type:'submit',disabled:Boolean(busy)},h(Icon,{name:'search',size:13}),'查档')),
      error?h('div',{className:'yuyu-alert yuyu-banner',role:'alert',style:{marginTop:10,marginBottom:0}},h(Icon,{name:'alert',size:15}),error):null,
      items?.length?h('ul',{className:'yuyu-list',style:{marginTop:8}},...items.map(item=>h('li',{key:item.id,style:{display:'flex',alignItems:'center',justifyContent:'space-between',gap:10,flexWrap:'wrap'}},
        h('div',{style:{flex:'1 1 260px',minWidth:0}},
          h('div',{className:'yuyu-row',style:{marginBottom:3}},
            item.tier?h(Tag,{tone:item.tier==='hot'?'ok':'idle'},item.tier==='hot'?'热层':'冷层'):null,
            item.clarity?h(Tag,{tone:'ribbon'},clarityText[item.clarity]??item.clarity):null,
            Number(item.recalls)>0?h(Tag,{tone:'info'},`复提 ${item.recalls} 次`):null),
          h('span',null,item.text)),
        h('button',{className:'yuyu-btn','data-size':'sm','data-primary':!item.pinned,type:'button',disabled:Boolean(busy),onClick:()=>void act(item)},
          h(Icon,{name:'pin',size:12}),item.pinned?'取消置顶':'置顶'))))
        :items?h('p',{className:'yuyu-muted',role:'status',style:{marginTop:8,marginBottom:0}},'没有找到相关记忆'):null);
  };

  const EMBEDDING_PROVIDER_LABELS={
    alibaba:'阿里云 DashScope（text-embedding-v3 · 10条/批）',
    siliconflow:'硅基流动 SiliconFlow（BAAI/bge-m3）',
    zhipu:'智谱 BigModel（embedding-3）',
    openai:'OpenAI（text-embedding-3-small）',
    custom:'自定义 OpenAI 兼容端点',
  };

  const suggestModelSpace=(model,suffix)=>{
    const clean=String(model??'').trim().replace(/[^a-zA-Z0-9._/@:-]+/g,'-').replace(/^-+|-+$/g,'');
    return clean?`${clean}@${suffix}`:'';
  };

  const VectorAndDebugPanel=({data})=>{
    const isNonNative=Boolean(data?.migration?.memoryBackend&&data.migration.memoryBackend!=='native');
    const [emb,setEmb]=React.useState(null);
    const [form,setForm]=React.useState(null);
    const [embBusy,setEmbBusy]=React.useState('');
    const [embError,setEmbError]=React.useState('');
    const [embNotice,setEmbNotice]=React.useState('');

    const [debugTarget,setDebugTarget]=React.useState('');
    const [debugQuery,setDebugQuery]=React.useState('');
    const [debugArchive,setDebugArchive]=React.useState(false);
    const [debugUseVector,setDebugUseVector]=React.useState(true);
    const [debugBusy,setDebugBusy]=React.useState(false);
    const [debugError,setDebugError]=React.useState('');
    const [debugRes,setDebugRes]=React.useState(null);

    const mountedRef=React.useRef(true);
    const embSeq=React.useRef(0);
    const debugSeq=React.useRef(0);
    const abortRef=React.useRef(null);

    const syncForm=(st,{keepKey=false}={})=>{
      if(!st)return;
      const pid=st.activeProvider&&st.providers?.[st.activeProvider]?st.activeProvider:'alibaba';
      const p=st.providers?.[pid]??{};
      const l=st.local??{};
      setForm(prev=>({
        mode:st.mode??'disabled',
        activeProvider:pid,
        endpoint:p.endpoint??'',
        model:p.model??'',
        modelSpace:p.modelSpace??'',
        allowRemote:p.allowRemote!==false,
        apiKey:keepKey?(prev?.apiKey??''):'',
        clearApiKey:false,
        localEndpoint:l.endpoint??'http://127.0.0.1:11434/v1/embeddings',
        localModel:l.model??'',
        localModelSpace:l.modelSpace??'',
      }));
    };

    const loadStatus=async({silent=false,keepForm=false}={})=>{
      if(isNonNative)return;
      const seq=++embSeq.current;
      if(!silent){setEmbBusy('load');setEmbError('');}
      try{
        const res=await call('embedding',{values:{op:'status'}});
        if(!mountedRef.current||seq!==embSeq.current)return;
        setEmb(res);
        if(!keepForm)syncForm(res);
      }catch(err){
        if(mountedRef.current&&seq===embSeq.current&&!silent)setEmbError(err.message);
      }finally{
        if(mountedRef.current&&seq===embSeq.current&&!silent)setEmbBusy('');
      }
    };

    React.useEffect(()=>{
      mountedRef.current=true;
      if(!isNonNative)void loadStatus();
      return()=>{
        mountedRef.current=false;
        embSeq.current++;debugSeq.current++;
        try{abortRef.current?.abort();}catch{}
        abortRef.current=null;
      };
    },[isNonNative]);

    const idxPending=Number(emb?.index?.pending??0)+Number(emb?.index?.running??0);
    React.useEffect(()=>{
      if(isNonNative||emb?.paused||idxPending<=0)return;
      const timer=setTimeout(()=>{if(mountedRef.current)void loadStatus({silent:true,keepForm:true});},4000);
      timer?.unref?.();
      return()=>clearTimeout(timer);
    },[isNonNative,emb?.paused,idxPending,emb?.index?.ready]);

    if(isNonNative){
      return h(Card,{title:'向量引擎与召回调试',icon:'zap'},
        h('div',{className:'yuyu-warn yuyu-banner',role:'status',style:{marginBottom:10}},
          h(Icon,{name:'alert',size:15}),
          '当前仍运行在旧版 SurfCore 记忆后端，原生向量枢纽与混合召回调试尚未激活。'),
        h('p',{className:'yuyu-muted',style:{margin:0}},
          '请先在停写状态下执行离线迁移并切换至原生记忆后端（memoryBackend: "native"），重启 DSH 后即可在此配置多模型向量引擎、管理补建队列并使用只读召回调试台。'));
    }

    const embAction=async(op,extra={})=>{
      const seq=++embSeq.current;
      setEmbBusy(op);setEmbError('');setEmbNotice('');
      try{
        const res=await call('embedding',{values:{op,...extra}});
        if(!mountedRef.current||seq!==embSeq.current)return;
        setEmb(res);
        if(op==='saveConfig'){
          syncForm(res);
          setEmbNotice('向量模型配置已保存，后台索引器已按当前模型空间同步。');
        }else if(op==='pause')setEmbNotice('后台向量补建已暂停（可随时继续，断点不丢）。');
        else if(op==='resume')setEmbNotice('后台向量补建已恢复运行。');
        else if(op==='retryFailed')setEmbNotice('已重新排队失败的向量任务。');
        else if(op==='rebuild')setEmbNotice('已触发当前模型空间的增量补建扫描。');
        else if(op==='purgeSpace')setEmbNotice(`已清理旧模型空间 ${extra.modelSpace} 的向量缓存。`);
      }catch(err){
        if(mountedRef.current&&seq===embSeq.current)setEmbError(err.message);
      }finally{
        if(mountedRef.current&&seq===embSeq.current)setEmbBusy('');
      }
    };

    const onSelectProvider=nextId=>{
      const p=emb?.providers?.[nextId]??{};
      setForm(prev=>({
        ...(prev??{}),
        activeProvider:nextId,
        endpoint:p.endpoint??'',
        model:p.model??'',
        modelSpace:p.modelSpace??'',
        allowRemote:p.allowRemote!==false,
        apiKey:'',
        clearApiKey:false,
      }));
    };

    const onCloudModelChange=nextModel=>{
      const saved=emb?.providers?.[form?.activeProvider]??{};
      setForm(prev=>{
        if(!prev)return prev;
        const autoMatch=!prev.modelSpace||prev.modelSpace===saved.modelSpace||prev.modelSpace===suggestModelSpace(prev.model,'cloud-v1');
        const nextSpace=autoMatch&&nextModel.trim()&&nextModel.trim()!==saved.model
          ?suggestModelSpace(nextModel,'cloud-v1')
          :(autoMatch&&nextModel.trim()===saved.model&&saved.modelSpace?saved.modelSpace:prev.modelSpace);
        return {...prev,model:nextModel,modelSpace:nextSpace};
      });
    };

    const onLocalModelChange=nextModel=>{
      const saved=emb?.local??{};
      setForm(prev=>{
        if(!prev)return prev;
        const autoMatch=!prev.localModelSpace||prev.localModelSpace===saved.modelSpace||prev.localModelSpace===suggestModelSpace(prev.localModel,'local-v1');
        const nextSpace=autoMatch&&nextModel.trim()&&nextModel.trim()!==saved.model
          ?suggestModelSpace(nextModel,'local-v1')
          :(autoMatch&&nextModel.trim()===saved.model&&saved.modelSpace?saved.modelSpace:prev.localModelSpace);
        return {...prev,localModel:nextModel,localModelSpace:nextSpace};
      });
    };

    const saveConfig=async e=>{
      e?.preventDefault?.();
      if(!form)return;
      const values={
        mode:form.mode,
        ...(Number.isSafeInteger(emb?.configVersion)?{expectedConfigVersion:emb.configVersion}:{}),
      };
      if(form.mode==='cloud'){
        values.activeProvider=form.activeProvider;
        values.provider=form.activeProvider;
        if(form.endpoint.trim())values.endpoint=form.endpoint.trim();
        if(form.model.trim())values.model=form.model.trim();
        if(form.modelSpace.trim())values.modelSpace=form.modelSpace.trim();
        values.allowRemote=Boolean(form.allowRemote);
        if(form.clearApiKey)values.apiKey='';
        else if(form.apiKey.trim())values.apiKey=form.apiKey.trim();
      }else if(form.mode==='local'){
        if(form.localEndpoint.trim())values.localEndpoint=form.localEndpoint.trim();
        if(form.localModel.trim())values.localModel=form.localModel.trim();
        if(form.localModelSpace.trim())values.localModelSpace=form.localModelSpace.trim();
      }
      await embAction('saveConfig',values);
    };

    const debugPeers=[];
    const groupMemOn=Boolean(data?.dispatcher?.groupMemory?.enabled??data?.capabilities?.groupMemory?.enabled);
    for(const peer of data?.peers??[]){
      if(!peer?.chatId)continue;
      if(peer.chatType==='group'&&(!groupMemOn||peer.groupMode!=='regular'))continue;
      debugPeers.push({key:`${peer.chatType}:${peer.chatId}`,chatType:peer.chatType,chatId:peer.chatId,
        label:`${peer.chatType==='group'?'群聊':'私聊'} · ${peer.name??peer.chatId}${peer.isMaster?'（主人）':''}${peer.replying===false?'（仅记录）':''}`});
    }
    if(data?.core?.adapters?.coopanion?.state&&data.core.adapters.coopanion.state!=='disabled'){
      debugPeers.push({key:'desktop:desktop-private',chatType:'desktop',chatId:'desktop-private',label:'桌宠 · Coopanion'});
    }
    const effectiveDebugTarget=debugPeers.some(p=>p.key===debugTarget)?debugTarget:(debugPeers[0]?.key??'');

    const runDebug=async e=>{
      e?.preventDefault?.();
      const chosen=debugPeers.find(p=>p.key===effectiveDebugTarget);
      if(!chosen){setDebugError('当前没有可供调试的已授权会话');return;}
      if(!debugQuery.trim()){setDebugError('请输入测试问句');return;}
      const seq=++debugSeq.current;
      try{abortRef.current?.abort();}catch{}
      const controller=new AbortController();
      abortRef.current=controller;
      setDebugBusy(true);setDebugError('');
      try{
        const payload={
          chatType:chosen.chatType,
          query:debugQuery.trim(),
          archive:Boolean(debugArchive),
          useVector:Boolean(debugUseVector),
          ...(chosen.chatType==='desktop'?{}:{chatId:chosen.chatId}),
        };
        const res=await call('memoryDebug',{values:payload},controller.signal);
        if(!mountedRef.current||seq!==debugSeq.current||controller.signal.aborted)return;
        setDebugRes(res);
      }catch(err){
        if(mountedRef.current&&seq===debugSeq.current&&!controller.signal.aborted)setDebugError(err.message);
      }finally{
        if(mountedRef.current&&seq===debugSeq.current)setDebugBusy(false);
      }
    };

    const idx=emb?.index??null;
    const ready=Number(idx?.ready??0);
    const total=Number(idx?.totalTargets??0);
    const pct=total>0?Math.min(100,Math.round(ready*100/total)):0;
    const modeLabels={cloud:'云端向量',local:'本地模型',disabled:'已关闭（仅词面）'};
    const modeTone=emb?.mode==='disabled'?'idle':(emb?.configured?'ok':'warn');
    const currentCloudProfile=form?.activeProvider?emb?.providers?.[form.activeProvider]:null;
    const reasonText={adopted:'已采纳',threshold:'低于相关阈值',budget:'超出条数/字数上限',duplicate:'来源或内容重复',empty:'空文本'};
    const recallModeText={hybrid:'混合召回（向量 + 词面）','lexical-only':'纯词面检索','lexical-fallback':'向量降级 → 词面兜底'};

    return h('div',null,
      h(Card,{title:'向量引擎与后台补建索引',icon:'zap',
        right:h('div',{className:'yuyu-row'},
          emb?h(Tag,{tone:modeTone},modeLabels[emb.mode]??emb.mode):null,
          emb?.modelSpace?h(Tag,{tone:'info'},emb.modelSpace):null,
          emb?.paused?h(Tag,{tone:'warn'},'索引已暂停'):null,
          h('button',{type:'button',className:'yuyu-btn','data-size':'sm',disabled:Boolean(embBusy),onClick:()=>loadStatus({keepForm:true})},
            h(Icon,{name:'refresh',size:13}),'刷新'))},
        h('p',{className:'yuyu-muted',style:{margin:'0 0 10px'}},
          '支持阿里云 DashScope、硅基流动、智谱、OpenAI、自定义端点及本地 Ollama/HTTP；不同模型严格按 model_space 隔离，切模型不删旧空间，离线或超时自动无感降级词面检索。'),
        embError?h('div',{className:'yuyu-alert yuyu-banner',role:'alert'},h(Icon,{name:'alert',size:15}),embError):null,
        embNotice?h('div',{className:'yuyu-subcard',role:'status',style:{marginBottom:10,borderColor:'rgba(45,138,107,.35)',background:'var(--yuyu-ok-soft)',color:'#1F6B51'}},embNotice):null,
        (emb?.cleanupJobs?.pending>0||emb?.cleanupJobs?.failed>0)?h('div',{className:'yuyu-warn yuyu-banner',role:'status'},
          h(Icon,{name:'alert',size:15}),
          `跨库撤回清理队列：待执行 ${emb.cleanupJobs.pending??0} 项，失败待重试 ${emb.cleanupJobs.failed??0} 项（已阻断读取，后台自动重放）。`):null,
        idx?h('div',{className:'yuyu-subcard',style:{marginBottom:12}},
          h('div',{className:'yuyu-row',style:{justifyContent:'space-between',marginBottom:6}},
            h('strong',null,`当前空间补建进度：${ready} / ${total} 条（${pct}%）`),
            h('span',{className:'yuyu-muted'},
              `待建 ${idx.pending??0} · 运行中 ${idx.running??0} · 失败 ${idx.failed??0}`,
              idx.ratePerMin>0?` · 速率 ${idx.ratePerMin} 条/分`:'',
              idx.etaSec!=null?` · 预计剩余 ${Math.max(1,Math.ceil(idx.etaSec/60))} 分钟`:'')),
          h('div',{style:{height:8,borderRadius:999,background:'var(--yuyu-paper-deep)',overflow:'hidden',marginBottom:10}},
            h('div',{style:{width:`${pct}%`,height:'100%',background:'var(--yuyu-plum)',transition:'width .3s ease'}})),
          idx.lastError?h('p',{className:'yuyu-muted',style:{margin:'0 0 8px',color:'var(--yuyu-err)'}},'最近索引异常：',idx.lastError):null,
          h('div',{className:'yuyu-row'},
            emb?.paused
              ?h('button',{type:'button',className:'yuyu-btn','data-size':'sm','data-primary':true,disabled:Boolean(embBusy),onClick:()=>embAction('resume')},h(Icon,{name:'play',size:12}),'继续补建')
              :h('button',{type:'button',className:'yuyu-btn','data-size':'sm',disabled:Boolean(embBusy),onClick:()=>embAction('pause')},h(Icon,{name:'pause',size:12}),'暂停补建'),
            h('button',{type:'button',className:'yuyu-btn','data-size':'sm',disabled:Boolean(embBusy),onClick:()=>embAction('rebuild')},h(Icon,{name:'refresh',size:12}),'扫描补建'),
            (idx.failed??0)>0?h('button',{type:'button',className:'yuyu-btn','data-size':'sm',disabled:Boolean(embBusy),onClick:()=>embAction('retryFailed')},h(Icon,{name:'reset',size:12}),'重试失败'):null)):null,

        form?h('form',{onSubmit:saveConfig,className:'yuyu-subcard',style:{marginBottom:12}},
          h('div',{className:'yuyu-subcard-head'},
            h('span',{className:'yuyu-subcard-title'},'多模型 Embedding 枢纽配置'),
            emb?.maxBatchSize?h(Tag,{tone:'ribbon'},`单批上限 ${emb.maxBatchSize} 条`):null),
          h('div',{className:'yuyu-row',style:{marginBottom:8}},
            h('label',{className:'yuyu-num-field'},h('span',null,'运行模式'),
              h('select',{className:'yuyu-input','aria-label':'向量运行模式',value:form.mode,onChange:e=>setForm(p=>({...p,mode:e.target.value}))},
                h('option',{value:'cloud'},'云端向量模型'),
                h('option',{value:'local'},'本地模型（Ollama / HTTP）'),
                h('option',{value:'disabled'},'关闭向量（仅词面检索）'))),
            form.mode==='cloud'?h('label',{className:'yuyu-num-field'},h('span',null,'云端厂商'),
              h('select',{className:'yuyu-input','aria-label':'云端向量厂商',value:form.activeProvider,onChange:e=>onSelectProvider(e.target.value)},
                ...Object.entries(EMBEDDING_PROVIDER_LABELS).map(([k,label])=>h('option',{key:k,value:k},label)))):null),
          form.mode==='cloud'?h('div',null,
            h('div',{className:'yuyu-grid-2',style:{marginBottom:8}},
              h('label',{style:{display:'flex',flexDirection:'column',gap:4,fontSize:12}},'接口端点（HTTPS）',
                h('input',{className:'yuyu-input',type:'text','aria-label':'云端接口端点',value:form.endpoint,onChange:e=>setForm(p=>({...p,endpoint:e.target.value}))})),
              h('label',{style:{display:'flex',flexDirection:'column',gap:4,fontSize:12}},'模型名称',
                h('input',{className:'yuyu-input',type:'text','aria-label':'云端模型名称',value:form.model,onChange:e=>onCloudModelChange(e.target.value)})),
              h('label',{style:{display:'flex',flexDirection:'column',gap:4,fontSize:12}},'模型空间标识（改模型名会自动建议新标识）',
                h('input',{className:'yuyu-input',type:'text','aria-label':'云端模型空间',value:form.modelSpace,onChange:e=>setForm(p=>({...p,modelSpace:e.target.value}))})),
              h('label',{style:{display:'flex',flexDirection:'column',gap:4,fontSize:12}},
                h('span',{className:'yuyu-row',style:{justifyContent:'space-between'}},
                  h('span',null,`API Key ${currentCloudProfile?.hasKey?(form.clearApiKey?'（保存后清空）':'（已保存，留空沿用）'):'（未配置）'}`),
                  currentCloudProfile?.hasKey?h('button',{type:'button',className:'yuyu-link-btn',style:{fontSize:11.5},
                    onClick:()=>setForm(p=>({...p,clearApiKey:!p.clearApiKey,apiKey:''}))},form.clearApiKey?'取消清空':'清空已保存密钥'):null),
                h('input',{className:'yuyu-input',type:'password','aria-label':'云端 API Key',disabled:Boolean(form.clearApiKey),
                  placeholder:form.clearApiKey?'保存后将清空已保存的 API Key':(currentCloudProfile?.hasKey?'••••••••（留空不改）':'请输入 API Key'),
                  value:form.apiKey,onChange:e=>setForm(p=>({...p,apiKey:e.target.value,clearApiKey:false}))}))),
            h(SwitchRow,{label:'允许调用该云端远程接口',hint:'关闭后仅使用本地词面检索',checked:form.allowRemote,onChange:v=>setForm(p=>({...p,allowRemote:v}))})):null,
          form.mode==='local'?h('div',null,
            h('div',{className:'yuyu-grid-2',style:{marginBottom:8}},
              h('label',{style:{display:'flex',flexDirection:'column',gap:4,fontSize:12}},'本地 / 局域网端点（127.0.0.1 / localhost / 内网 IP）',
                h('input',{className:'yuyu-input',type:'text','aria-label':'本地向量端点',value:form.localEndpoint,onChange:e=>setForm(p=>({...p,localEndpoint:e.target.value}))})),
              h('label',{style:{display:'flex',flexDirection:'column',gap:4,fontSize:12}},'本地模型名',
                h('input',{className:'yuyu-input',type:'text','aria-label':'本地向量模型',placeholder:'如 bge-m3 / nomic-embed-text',value:form.localModel,onChange:e=>onLocalModelChange(e.target.value)})),
              h('label',{style:{display:'flex',flexDirection:'column',gap:4,fontSize:12}},'本地模型空间标识',
                h('input',{className:'yuyu-input',type:'text','aria-label':'本地模型空间',placeholder:'如 bge-m3@1024-local-v1',value:form.localModelSpace,onChange:e=>setForm(p=>({...p,localModelSpace:e.target.value}))}))),
            h('p',{className:'yuyu-muted',style:{margin:'0 0 8px'}},'本地模型故障或离线时仅自动退回本地词面检索，绝不暗中切向云端接口。')):null,
          h('div',{className:'yuyu-row',style:{marginTop:8}},
            h('button',{type:'submit',className:'yuyu-btn','data-primary':true,disabled:Boolean(embBusy)},
              h(Icon,{name:'check',size:14}),embBusy==='saveConfig'?'保存中…':'保存向量配置'))):null,

        (idx?.spaces?.length??0)>0?h('div',null,
          h('p',{className:'yuyu-muted',style:{margin:'0 0 6px'}},'已存储的向量模型空间：'),
          h('ul',{className:'yuyu-list'},...idx.spaces.map(sp=>{
            const active=sp.modelSpace===emb?.modelSpace;
            return h('li',{key:sp.modelSpace,style:{display:'flex',alignItems:'center',justifyContent:'space-between',gap:8,flexWrap:'wrap'}},
              h('div',{className:'yuyu-row'},
                h('strong',null,sp.modelSpace),
                active?h(Tag,{tone:'ok'},'当前激活'):null,
                h(Tag,{tone:'idle'},`${sp.ready??0} 条向量`)),
              !active?h('button',{type:'button',className:'yuyu-btn','data-size':'sm',disabled:Boolean(embBusy),
                onClick:()=>embAction('purgeSpace',{modelSpace:sp.modelSpace})},h(Icon,{name:'trash',size:12}),'清理旧空间'):null);
          }))):null),

      h(Card,{title:'只读召回调试台（透视词面 / 向量打分）',icon:'search'},
        h('p',{className:'yuyu-muted',style:{margin:'0 0 10px'}},
          '输入一句测试话查看混合召回的真实漏斗、阶段耗时与最终注入文本。严格只读：不触发复提计数、不写入记忆、绝不暴露无权或已撤回记录的正文。'),
        h('form',{onSubmit:runDebug},
          h('div',{className:'yuyu-row',style:{marginBottom:8}},
            h('select',{className:'yuyu-input','aria-label':'调试目标会话',value:effectiveDebugTarget,disabled:debugBusy||!debugPeers.length,
              onChange:e=>setDebugTarget(e.target.value)},
              debugPeers.length
                ?debugPeers.map(p=>h('option',{key:p.key,value:p.key},p.label))
                :h('option',{value:''},'暂无已授权会话')),
            h('div',{className:'yuyu-search',style:{flex:'1 1 240px'}},
              h(Icon,{name:'search',size:14,className:'yuyu-search-ico'}),
              h('input',{className:'yuyu-input','aria-label':'召回调试问句',value:debugQuery,maxLength:300,placeholder:'例如：上次你发的手冲视频呢',
                onChange:e=>setDebugQuery(e.target.value)})),
            h('button',{type:'submit',className:'yuyu-btn','data-primary':true,disabled:debugBusy||!effectiveDebugTarget||!debugQuery.trim()},
              h(Icon,{name:'play',size:13}),debugBusy?'分析中…':'运行召回分析')),
          h('div',{className:'yuyu-row',style:{marginBottom:8}},
            h('label',{className:'yuyu-row',style:{fontSize:12.5,cursor:'pointer'}},
              h('input',{type:'checkbox',checked:debugArchive,onChange:e=>setDebugArchive(e.target.checked)}),'模拟问旧事（穿透冷层归档）'),
            h('label',{className:'yuyu-row',style:{fontSize:12.5,cursor:'pointer'}},
              h('input',{type:'checkbox',checked:debugUseVector,onChange:e=>setDebugUseVector(e.target.checked)}),'启用向量语义路'))),
        debugError?h('div',{className:'yuyu-alert yuyu-banner',role:'alert'},h(Icon,{name:'alert',size:15}),debugError):null,
        debugRes?h('div',{style:{marginTop:10}},
          h('div',{className:'yuyu-row',style:{marginBottom:8}},
            h(Tag,{tone:debugRes.mode==='hybrid'?'ok':(debugRes.degraded?'warn':'info')},recallModeText[debugRes.mode]??debugRes.mode),
            debugRes.modelSpace?h(Tag,{tone:'ribbon'},debugRes.modelSpace):null,
            h(Tag,{tone:'idle'},`总耗时 ${Math.round(debugRes.timings?.totalMs??0)}ms（过滤 ${Math.round(debugRes.timings?.filterMs??0)} / 词面 ${Math.round(debugRes.timings?.lexicalMs??0)} / 向量 ${Math.round(debugRes.timings?.vectorMs??0)} / 重排 ${Math.round(debugRes.timings?.rankMs??0)}）`)),
          h('div',{className:'yuyu-row',style:{marginBottom:10}},
            h(Tag,{tone:'idle'},`授权事实 ${debugRes.counts?.authorizedFacts??0}`),
            h(Tag,{tone:'idle'},`授权片段 ${debugRes.counts?.authorizedSegments??0}`),
            h(Tag,{tone:'idle'},`向量候选 ${debugRes.counts?.vectorCandidates??0}`),
            h(Tag,{tone:'idle'},`已采纳 ${debugRes.counts?.adopted??0} / 4`),
            (debugRes.counts?.filteredOutRevoked??0)>0?h(Tag,{tone:'warn'},`撤回拦截 ${debugRes.counts.filteredOutRevoked}`):null,
            (debugRes.counts?.filteredOutPolicy??0)>0?h(Tag,{tone:'ribbon'},`权限拦截 ${debugRes.counts.filteredOutPolicy}`):null),
          h('div',{className:'yuyu-subcard',style:{marginBottom:10}},
            h('div',{className:'yuyu-subcard-head'},
              h('span',{className:'yuyu-subcard-title'},'最终注入提示词预览'),
              h(Tag,{tone:'info'},`${debugRes.injectedChars??0} / ${debugRes.maxChars??600} 字`)),
            debugRes.injectedText
              ?h('pre',{style:{margin:0,whiteSpace:'pre-wrap',fontFamily:'inherit',fontSize:12,lineHeight:1.55}},debugRes.injectedText)
              :h('p',{className:'yuyu-muted',style:{margin:0}},'本轮未达到相关度阈值，安全保持空白（0 条注入）。')),
          (debugRes.candidates?.length??0)>0?h('ul',{className:'yuyu-list'},
            ...debugRes.candidates.map((c,i)=>h('li',{key:i},
              h('div',{className:'yuyu-row',style:{marginBottom:3}},
                h(Tag,{tone:c.adopted?'ok':'idle'},reasonText[c.reason]??c.reason),
                h(Tag,{tone:'ribbon'},c.kind==='fact'?'事实':'片段'),
                c.superseded?h(Tag,{tone:'warn'},'已有新偏好覆盖'):null,
                c.conflicted?h(Tag,{tone:'warn'},'存在冲突'):null,
                h('span',{className:'yuyu-muted'},
                  `综合 ${(Number(c.score??0)).toFixed(3)} · 词面 ${(Number(c.lexical??0)).toFixed(2)}`,
                  c.semantic!=null?` · 语义 ${Number(c.semantic).toFixed(3)}`:' · 无向量')),
              h('div',{style:{fontSize:12.5}},c.preview)))):null):null));
  };

  const PersonCards=({data,onOpenGallery})=>{
    const [peopleRaw,setPeople]=React.useState([]);
    const [scopesRaw,setScopes]=React.useState([]);
    const [filterRaw,setFilter]=React.useState('');
    const [selectedUidRaw,setSelectedUid]=React.useState('');
    const [detailRaw,setDetail]=React.useState(null);
    const [busyRaw,setBusy]=React.useState(false);
    const [errorRaw,setError]=React.useState('');
    const [noticeRaw,setNotice]=React.useState('');
    const [draftTextRaw,setDraftText]=React.useState('');
    const [draftKindRaw,setDraftKind]=React.useState('fact');
    const [draftScopeRaw,setDraftScope]=React.useState('');
    const [draftOwnerUnifiedRaw,setDraftOwnerUnified]=React.useState(false);
    const [draftDaysRaw,setDraftDays]=React.useState('');
    const [editingIdRaw,setEditingId]=React.useState('');
    const [editTextRaw,setEditText]=React.useState('');
    const [importScopeMapRaw,setImportScopeMap]=React.useState({});
    const [personRefresh,setPersonRefresh]=React.useState(0);
    const [showAllPeopleRaw,setShowAllPeople]=React.useState(false);
    const [relScopeRaw,setRelScope]=React.useState('');
    const [relOtherRaw,setRelOther]=React.useState('');
    const [relTextRaw,setRelText]=React.useState('');
    const [dossierStatusRaw,setDossierStatus]=React.useState(null);
    const [catalogRaw,setCatalog]=React.useState(null);
    const [cfgOpenRaw,setCfgOpen]=React.useState(false);
    const [cfgDraftRaw,setCfgDraft]=React.useState(null);
    const [dossierEditRaw,setDossierEdit]=React.useState(null);
    const [remarkEditRaw,setRemarkEdit]=React.useState(null);
    const [mergeTargetRaw,setMergeTarget]=React.useState('');
    const [pollErrorRaw,setPollError]=React.useState('');
    const people=Array.isArray(peopleRaw)?peopleRaw:[];
    const scopes=Array.isArray(scopesRaw)?scopesRaw:[];
    const filter=typeof filterRaw==='string'?filterRaw:'';
    const detail=detailRaw&&typeof detailRaw==='object'&&!Array.isArray(detailRaw)?detailRaw:null;
    const busy=busyRaw===true;
    const error=typeof errorRaw==='string'?errorRaw:'';
    const notice=typeof noticeRaw==='string'?noticeRaw:'';
    const draftText=typeof draftTextRaw==='string'?draftTextRaw:'';
    const draftKind=typeof draftKindRaw==='string'&&draftKindRaw?draftKindRaw:'fact';
    const draftScope=typeof draftScopeRaw==='string'?draftScopeRaw:'';
    const draftOwnerUnified=draftOwnerUnifiedRaw===true;
    const draftDays=typeof draftDaysRaw==='string'||typeof draftDaysRaw==='number'?String(draftDaysRaw):'';
    const editingId=typeof editingIdRaw==='string'?editingIdRaw:'';
    const editText=typeof editTextRaw==='string'?editTextRaw:'';
    const importScopeMap=importScopeMapRaw&&typeof importScopeMapRaw==='object'&&!Array.isArray(importScopeMapRaw)?importScopeMapRaw:{};
    const showAllPeople=showAllPeopleRaw===true;
    const relScope=typeof relScopeRaw==='string'?relScopeRaw:'';
    const relOther=typeof relOtherRaw==='string'?relOtherRaw:'';
    const relText=typeof relTextRaw==='string'?relTextRaw:'';
    const dossierStatus=dossierStatusRaw&&typeof dossierStatusRaw==='object'?dossierStatusRaw:null;
    const catalog=catalogRaw&&typeof catalogRaw==='object'?catalogRaw:null;
    const cfgOpen=cfgOpenRaw===true;
    const cfgDraft=cfgDraftRaw&&typeof cfgDraftRaw==='object'?cfgDraftRaw:null;
    const dossierEdit=dossierEditRaw&&typeof dossierEditRaw==='object'?dossierEditRaw:null;
    const remarkEdit=remarkEditRaw===null?null:String(remarkEditRaw);
    const mergeTarget=typeof mergeTargetRaw==='string'?mergeTargetRaw:'';
    const pollError=typeof pollErrorRaw==='string'?pollErrorRaw:'';

    const famLabels={owner:'主人',close:'很熟',familiar:'熟人',acquaintance:'脸熟',passerby:'路人'};
    const famTone=f=>f==='owner'?'gold':f==='close'?'ok':f==='familiar'?'info':f==='acquaintance'?'ribbon':'idle';
    const hasProfile=p=>Boolean(p?.isOwner||p?.hasDossier||p?.dossierInvalidated||(Number(p?.growthCount)||0)>0||(Number(p?.factCount)||0)>0||(Number(p?.relationCount)||0)>0||(Number(p?.notes)||0)>0);
    const rankOf=p=>p?.isOwner?0:(p?.hasDossier||p?.dossierInvalidated||['close','familiar'].includes(p?.familiarity))?1:hasProfile(p)?2:3;
    const sortedPeople=[...people].sort((a,b)=>{
      const ra=rankOf(a),rb=rankOf(b);
      if(ra!==rb)return ra-rb;
      const sa=(a.hasDossier?3:0)+(Number(a.growthCount)||0)+(Number(a.factCount)||0)+(Number(a.relationCount)||0)+(Number(a.notes)||0);
      const sb=(b.hasDossier?3:0)+(Number(b.growthCount)||0)+(Number(b.factCount)||0)+(Number(b.relationCount)||0)+(Number(b.notes)||0);
      if(sa!==sb)return sb-sa;
      return (Number(b.count)||0)-(Number(a.count)||0)||(Number(b.lastSeenAt)||0)-(Number(a.lastSeenAt)||0);
    });
    const profiledCount=sortedPeople.filter(hasProfile).length;
    const dossierCount=sortedPeople.filter(p=>p?.hasDossier).length;
    const q=filter.trim().toLowerCase();
    const visiblePeople=sortedPeople.filter(p=>{
      if(q)return String(p.displayName??'').toLowerCase().includes(q)||String(p.remark??'').toLowerCase().includes(q)||String(p.uid??'').toLowerCase().includes(q)||(Array.isArray(p.aliasUids)&&p.aliasUids.some(a=>String(a).toLowerCase().includes(q)));
      if(!showAllPeople)return hasProfile(p);
      return true;
    });
    const selectedUid=visiblePeople.some(p=>p.uid===selectedUidRaw)?selectedUidRaw:(visiblePeople[0]?.uid??'');
    const detailReady=Boolean(selectedUid&&detail?.uid===selectedUid);
    const scopeOptions=detailReady&&Array.isArray(detail.scopes)?detail.scopes:scopes;
    const selectedPersonObj=sortedPeople.find(p=>p.uid===selectedUid)??null;
    const selectedPersonChats=Array.isArray(detail?.person?.chats)?detail.person.chats:(Array.isArray(selectedPersonObj?.chats)?selectedPersonObj.chats:null);
    const allGroupScopes=scopeOptions.filter(s=>s.chatType==='group');
    const groupScopeOptions=selectedPersonChats?allGroupScopes.filter(s=>selectedPersonChats.includes('group:'+s.chatId)):allGroupScopes;
    const selectedRelScopeObj=groupScopeOptions.find(s=>s.scope===relScope)??groupScopeOptions[0]??null;
    const targetGroupKey=selectedRelScopeObj?'group:'+selectedRelScopeObj.chatId:null;
    const otherCandidates=sortedPeople.filter(p=>{
      if(!p.uid||p.uid===selectedUid)return false;
      if(targetGroupKey&&Array.isArray(p.chats))return p.chats.includes(targetGroupKey);
      return true;
    });
    const mergeCandidates=sortedPeople.filter(p=>p.uid&&p.uid!==selectedUid&&!p.isOwner);
    const selectedScopeObj=scopeOptions.find(s=>s.scope===draftScope)
      ??scopeOptions.find(s=>s.chatType==='private'&&s.chatId===selectedUid)??scopeOptions[0]??null;
    const canShareIn=scope=>Boolean(hasCoopanionExt(data)&&detailReady&&detail.isOwner&&scope?.chatType==='private'&&scope.isMaster!==false);
    const canShareOwner=canShareIn(selectedScopeObj);
    const importScopeFor=note=>scopeOptions.find(s=>s.scope===importScopeMap[note.id]?.scope)??selectedScopeObj;
    const canSubmit=detailReady&&!busy;

    const peopleSeq=React.useRef(0);
    const selectedUidRef=React.useRef(selectedUid);
    selectedUidRef.current=selectedUid;
    const opSeqRef=React.useRef(0);
    const selectPerson=uid=>{
      setEditingId('');setEditText('');
      setDraftText('');setDraftKind('fact');setDraftDays('');
      setDraftScope('');setDraftOwnerUnified(false);setImportScopeMap({});
      setRelScope('');setRelOther('');setRelText('');
      setDossierEdit(null);setRemarkEdit(null);setMergeTarget('');
      setDetail(null);setError('');setNotice('');
      selectedUidRef.current=uid;
      setSelectedUid(uid);
    };
    const loadPeople=async signal=>{
      const mine=++peopleSeq.current;
      try{
        const res=await call('memory',{values:{op:'people'}},signal);
        if(signal?.aborted||mine!==peopleSeq.current)return;
        setPeople(Array.isArray(res?.items)?res.items:[]);
        setScopes(Array.isArray(res?.scopes)?res.scopes:[]);
        if(res?.dossierStatus)setDossierStatus(res.dossierStatus);
      }catch(err){if(!signal?.aborted&&mine===peopleSeq.current)setError(err.message);}
    };
    React.useEffect(()=>{
      const ac=new AbortController();
      void loadPeople(ac.signal);
      call('models',{},ac.signal).then(res=>{
        if(!ac.signal.aborted&&res&&Array.isArray(res.providers))setCatalog(res);
      }).catch(()=>{});
      return()=>ac.abort();
    },[]);
    React.useEffect(()=>{
      if(!dossierStatus?.running){setPollError('');return;}
      const ac=new AbortController();
      let failures=0,timer=null,disposed=false;
      const schedule=delay=>{
        if(disposed||ac.signal.aborted)return;
        timer=setTimeout(()=>{
          call('memory',{values:{op:'dossierStatus'}},ac.signal).then(st=>{
            if(disposed||ac.signal.aborted)return;
            if(!st)throw new Error('整理状态返回为空');
            failures=0;setPollError('');
            setDossierStatus(st);
            if(!st.running)void refreshPerson();
            else schedule(3000);
          }).catch(err=>{
            if(disposed||ac.signal.aborted)return;
            failures++;
            setPollError(`轮询整理进度失败（第 ${failures} 次）：${err?.message||'网络异常'}；可点右上角「刷新」重新获取。`);
            schedule(Math.min(12000,3000*Math.pow(2,Math.min(failures-1,2))));
          });
        },delay);
      };
      schedule(3000);
      return()=>{disposed=true;ac.abort();if(timer)clearTimeout(timer);};
    },[dossierStatus?.running]);
    React.useEffect(()=>{
      if(selectedUidRaw!==selectedUid)selectPerson(selectedUid);
    },[selectedUidRaw,selectedUid]);
    React.useEffect(()=>{
      if(!selectedUid)return;
      const ac=new AbortController();
      call('memory',{values:{op:'person',uid:selectedUid}},ac.signal).then(res=>{
        if(!ac.signal.aborted)setDetail(res);
      }).catch(err=>{if(!ac.signal.aborted)setError(err.message);});
      return()=>ac.abort();
    },[selectedUid,personRefresh]);
    const refreshPerson=()=>{
      setPersonRefresh(prev=>prev+1);
      return loadPeople();
    };

    const expectedConcurrency=()=>({
      expectedCanonicalUid:detail?.canonicalUid??selectedUid,
      expectedRevision:Number.isSafeInteger(detail?.dossier?.revision)?detail.dossier.revision:0,
    });
    const runMemoryOp=async(op,values,okMsg='')=>{
      const isGlobalOp=['dossierStatus','dossierModel','dossierConfig','dossierColdStart'].includes(op);
      const originUid=selectedUidRef.current;
      const targetUid=isGlobalOp?null:(values?.canonicalUid??values?.uid??originUid);
      const mine=++opSeqRef.current;
      setBusy(true);setError('');setNotice('');
      try{
        const res=await call('memory',{values:{op,...values}});
        const stillSameView=isGlobalOp||selectedUidRef.current===originUid||(targetUid&&selectedUidRef.current===targetUid);
        if(res?.dossierStatus)setDossierStatus(res.dossierStatus);
        if(op==='dossierStatus'||op==='dossierModel'||op==='dossierConfig')setDossierStatus(res);
        if(stillSameView){
          if(res?.person&&(res.person.uid===selectedUidRef.current||res.person.canonicalUid===selectedUidRef.current))setDetail(res.person);
          if(okMsg)setNotice(okMsg);
        }
        await refreshPerson();
        return stillSameView?res:null;
      }catch(err){
        if(isGlobalOp||selectedUidRef.current===originUid)setError(err.message);
        return null;
      }
      finally{if(mine===opSeqRef.current)setBusy(false);}
    };
    const runGrowth=async(op,values)=>{
      if(!canSubmit)return false;
      setBusy(true);setError('');setNotice('');
      try{
        await call('growth',{values:{op,...values}});
        await refreshPerson();
        return true;
      }catch(err){setError(err.message);return false;}
      finally{setBusy(false);}
    };
    const addEntry=async event=>{
      event.preventDefault();
      if(!canSubmit||detail?.uid!==selectedUid||!selectedScopeObj?.scope||draftText.trim().length<4)return;
      const ok=await runGrowth('add',{
        scope:selectedScopeObj.scope,subject:selectedUid,kind:draftKind,topic:'profile.note',text:draftText.trim(),
        visibility:(canShareOwner&&draftOwnerUnified)?'owner-unified':undefined,
        ...(draftKind==='thread'&&Number(draftDays)>0?{expiresInDays:Number(draftDays)}:{}),
      });
      if(ok)setDraftText('');
    };
    const saveEdit=async item=>{
      const ok=await runGrowth('update',{id:item.id,text:editText.trim()});
      if(ok){setEditingId('');setEditText('');}
    };
    const importLegacy=async note=>{
      if(!canSubmit||detail?.uid!==selectedUid)return;
      const chosenObj=importScopeFor(note);
      if(!chosenObj)return;
      const choice=importScopeMap[note.id];
      const ownerShare=canShareIn(chosenObj)&&choice?.scope===chosenObj.scope&&choice.ownerUnified===true;
      setBusy(true);setError('');
      try{
        await call('memory',{values:{op:'importLegacyNote',id:note.id,scope:chosenObj.scope,...(ownerShare?{visibility:'owner-unified'}:{})}});
        await refreshPerson();
      }catch(err){setError(err.message);}
      finally{setBusy(false);}
    };
    const addRelation=async event=>{
      event.preventDefault();
      if(!canSubmit||detail?.uid!==selectedUid||!selectedRelScopeObj?.scope||!relOther||relText.trim().length<2)return;
      const res=await runMemoryOp('relationAdd',{scope:selectedRelScopeObj.scope,subjectA:selectedUid,subjectB:relOther,relation:relText.trim(),quote:`管理员补充关系：${relText.trim()}`},'已添加群内关系。');
      if(res)setRelText('');
    };
    const removeRelation=async id=>{
      if(!canSubmit)return;
      await runMemoryOp('relationRemove',{id},'已移除群内关系。');
    };
    const saveDossierModel=async val=>{
      const parsed=parseRouteKey(val);
      const payload=val==='auto'||!parsed.provider||parsed.model==='auto'
        ?{mode:'auto'}
        :{mode:'custom',provider:parsed.provider,model:parsed.model};
      await runMemoryOp('dossierModel',payload,'已更新人物整理模型。');
    };
    const saveDossierConfig=async event=>{
      event?.preventDefault?.();
      if(!cfgDraft)return;
      const minNew=Math.max(3,Math.min(100,Math.trunc(Number(cfgDraft.minNewMessages)||10)));
      const cool=Math.max(1,Math.min(168,Math.trunc(Number(cfgDraft.cooldownHours)||6)));
      const dailyMax=Math.max(1,Math.min(100,Math.trunc(Number(cfgDraft.dailyMaxCalls)||20)));
      const minGap=Math.max(0,Math.min(1440,Number.isFinite(Number(cfgDraft.minAutoIntervalMinutes))?Math.trunc(Number(cfgDraft.minAutoIntervalMinutes)):5));
      const res=await runMemoryOp('dossierConfig',{enabled:Boolean(cfgDraft.enabled),minNewMessages:minNew,cooldownHours:cool,dailyMaxCalls:dailyMax,minAutoIntervalMinutes:minGap},'已保存自动整理设置。');
      if(res)setCfgDraft(null);
    };
    const startColdStart=async()=>{
      const res=await runMemoryOp('dossierColdStart',{limit:15});
      if(res?.status){
        setDossierStatus(res.status);
        setNotice(res.started?`已启动首批冷启动整理（共 ${res.total} 人），后台逐人生成中…`:'当前已有整理任务在运行。');
      }
    };
    const refreshErrorText=res=>{
      const labels={'model-unavailable':'整理模型暂不可用','invalid-output':'模型输出未通过安全或格式校验','source-revoked':'整理期间原消息被撤回','materials-unavailable':'暂无法读取聊天素材','storage-failed':'保存档案失败',insufficient:'近期有效发言还不够整理出一版印象',locked:'当前印象已锁定，请先解锁再整理',busy:'后台正在整理其他人，请稍候再试',limited:'已达到今日自动整理上限，可稍后再试',cancelled:'整理已取消（档案或权限已变更）'};
      const key=res?.error||res?.status;
      const base=labels[key]??'本次整理未更新原有印象';
      return res?.error&&labels[res.error]?`${base}（${res.error}）`:(res?.error?`${base}（${res.error}）`:base);
    };
    const refreshDossier=async()=>{
      if(!canSubmit)return;
      const res=await runMemoryOp('dossierRefresh',{uid:selectedUid,force:false});
      if(!res)return;
      if(res.status==='ready')setNotice('已更新羽羽对 TA 的活印象。');
      else setError(refreshErrorText(res));
    };
    const saveDossierEdit=async event=>{
      event.preventDefault();
      if(!canSubmit||!dossierEdit)return;
      const flat=v=>String(v??'').replace(/[\r\n\t]+/gu,' ').trim();
      const payload={
        uid:selectedUid,
        summary:flat(dossierEdit.summary),
        impression:flat(dossierEdit.impression),
        lock:dossierEdit.lock!==false,
        ...expectedConcurrency(),
      };
      if(detail?.isOwner)payload.privateImpression=flat(dossierEdit.privateImpression);
      const res=await runMemoryOp('dossierEdit',payload,'已保存手写印象并按设定锁定。');
      if(res)setDossierEdit(null);
    };
    const saveRemark=async event=>{
      event.preventDefault();
      if(!canSubmit||remarkEdit===null)return;
      const res=await runMemoryOp('personRemark',{uid:selectedUid,remark:remarkEdit.trim()},remarkEdit.trim()?'已更新备注名。':'已清空备注名。');
      if(res)setRemarkEdit(null);
    };
    const mergeAlias=async()=>{
      if(!canSubmit||!mergeTarget)return;
      const res=await runMemoryOp('personMerge',{aliasUid:mergeTarget,canonicalUid:selectedUid});
      if(res){
        setMergeTarget('');
        setNotice(res.needsRefresh?'已合并到当前人物档案；主号尚无印象，请点击「立即整理」重新生成。':'已合并到当前人物档案。');
      }
    };

    const stageLabels={stable:'已生效',candidate:'未证实',thread:'挂念',resolved:'已结项',muted:'已静默','needs-review':'待核对',archived:'已归档'};
    const kindLabels={fact:'事实',impression:'印象',habit:'习惯',emotion:'情绪',thread:'挂念',boundary:'边界'};
    const initialOf=p=>{
      const s=String(p?.remark||p?.displayName||p?.uid||'?').trim();
      return s?Array.from(s)[0]:'?';
    };

    const dsModelCfg=dossierStatus?.modelConfig??{mode:'auto'};
    const dsModelKey=dsModelCfg.mode==='custom'&&dsModelCfg.provider&&dsModelCfg.model?routeKey(dsModelCfg.provider,dsModelCfg.model):'auto';
    const dsRouteLabel=dossierStatus?.effectiveRoute?.provider&&dossierStatus?.effectiveRoute?.model
      ?`${dossierStatus.effectiveRoute.provider} / ${dossierStatus.effectiveRoute.model}`:'自动首选 DeepSeek V4.1 Flash';
    const dsCfg=cfgDraft??dossierStatus?.config??{enabled:true,minNewMessages:10,cooldownHours:6,dailyMaxCalls:20,minAutoIntervalMinutes:5};
    const dailyMaxCalls=dsCfg.dailyMaxCalls??dossierStatus?.dailyMaxCalls??20;
    const minAutoIntervalMinutes=dsCfg.minAutoIntervalMinutes??5;
    const autoCallsToday=dossierStatus?.autoCallsToday;
    const providers=Array.isArray(catalog?.providers)?catalog.providers:[];
    const modelGroups=new Map(),listedModels=new Set();
    for(const prov of providers){
      const pid=prov?.id??prov?.provider;
      for(const m of (prov?.models??[])){
        const mid=typeof m==='string'?m:m?.id;
        if(!pid||!mid)continue;
        listedModels.add(routeKey(pid,mid));
        if(!modelGroups.has(pid))modelGroups.set(pid,[]);
        modelGroups.get(pid).push(mid);
      }
    }
    const modelNeedsFallback=dsModelKey!=='auto'&&!listedModels.has(dsModelKey);

    const dossier=detail?.dossier??null;
    const activeEntries=Array.isArray(detail?.activeEntries)?detail.activeEntries:
      (Array.isArray(detail?.entries)?detail.entries.filter(it=>!it.isExpired&&['candidate','stable','needs-review'].includes(it.stage)):[]);
    const historyEntries=Array.isArray(detail?.historyEntries)?detail.historyEntries:
      (Array.isArray(detail?.entries)?detail.entries.filter(it=>it.isExpired||!['candidate','stable','needs-review'].includes(it.stage)):[]);
    const factsList=Array.isArray(detail?.facts)?detail.facts:[];
    const dossierVersions=Array.isArray(dossier?.versions)?dossier.versions:[];
    const aliasUids=Array.isArray(detail?.aliasUids)?detail.aliasUids:[];
    const personFam=dossier?.familiarity??selectedPersonObj?.familiarity??(detail?.isOwner?'owner':'passerby');
    const personFamLabel=dossier?.familiarityLabel??famLabels[personFam]??'路人';
    const dossierInvalidated=Boolean(dossier?.sourceRevoked||dossier?.status==='stale');
    const dossierReady=dossier?.status==='ready'&&!dossierInvalidated&&Boolean(dossier?.impression);
    const isRunning=dossierStatus?.running===true;

    const bn=botNameOf(data);
    return h(Card,{title:`${bn}的人物手帐（活人物档案）`,icon:'users',
      right:h('div',{className:'yuyu-row'},
        people.length>0?h(Tag,{tone:'info'},`有档案 ${profiledCount} / 共见过 ${people.length} 人`):null,
        dossierCount>0?h(Tag,{tone:'ok'},`活印象 ${dossierCount}`):null,
        h('button',{type:'button',className:'yuyu-btn','data-size':'sm',disabled:busy,onClick:()=>{setError('');setNotice('');void refreshPerson();}},h(Icon,{name:'refresh',size:12}),'刷新'))},
      h('p',{className:'yuyu-muted',style:{margin:'0 0 10px'}},`一人一档记录${bn}对 TA 的第一人称活印象。主人与已开回应联系人的主印象跨群聊与私聊自然打通，未开回应的私聊不参与整理；密码/保密内容严格过滤，主人专属「私下小默契」仍绝不进群。`),
      dossierStatus?h('div',{className:'yuyu-subcard',style:{marginTop:0,marginBottom:12}},
        h('div',{className:'yuyu-row',style:{justifyContent:'space-between',gap:10,flexWrap:'wrap'}},
          h('div',{className:'yuyu-row',style:{gap:8,flexWrap:'wrap'}},
            h(Tag,{tone:isRunning?'info':dsCfg.enabled?'ok':'idle'},isRunning?'后台整理中':dsCfg.enabled?'自动整理开启':'自动整理关闭'),
            h('span',{className:'yuyu-muted',style:{fontSize:12}},`模型：${dsRouteLabel}`),
            h('span',{className:'yuyu-muted',style:{fontSize:12}},`新增 ${dsCfg.minNewMessages} 条 · 冷却 ${dsCfg.cooldownHours}h · 日上限 ${autoCallsToday!=null?`${autoCallsToday}/`:''}${dailyMaxCalls} 次`)),
          h('div',{className:'yuyu-row',style:{gap:6,flexWrap:'wrap'}},
            h('select',{className:'yuyu-input','aria-label':'人物整理模型',disabled:busy||isRunning,value:dsModelKey,onChange:e=>void saveDossierModel(e.target.value),style:{maxWidth:210}},
              h('option',{value:'auto'},'自动首选 DeepSeek V4.1 Flash'),
              modelNeedsFallback?h('option',{value:dsModelKey},`当前：${dsModelCfg.provider} / ${dsModelCfg.model}`):null,
              ...[...modelGroups.entries()].map(([pid,models])=>h('optgroup',{key:pid,label:pid},
                ...models.map(mid=>h('option',{key:pid+'::'+mid,value:routeKey(pid,mid)},`${pid} / ${mid}`))))),
            h('button',{type:'button',className:'yuyu-btn','data-size':'sm',disabled:busy,onClick:()=>{if(cfgOpen){setCfgOpen(false);setCfgDraft(null);}else{setCfgDraft({...dsCfg});setCfgOpen(true);}}},'整理设置'),
            h('button',{type:'button',className:'yuyu-btn','data-size':'sm','data-primary':true,disabled:busy||isRunning,onClick:()=>void startColdStart()},
              h(Icon,{name:'sparkle',size:12}),isRunning?`整理中 ${dossierStatus.completed??0}/${dossierStatus.total??0}`:'首批冷启动整理（主人 + 前 15 熟人）'))),
        isRunning?h('p',{className:'yuyu-muted',role:'status',style:{margin:'8px 0 0',fontSize:12}},
          `正在整理：${dossierStatus.currentName||'熟人'}（已完成 ${dossierStatus.completed??0} / ${dossierStatus.total??0}${dossierStatus.failed?`，失败 ${dossierStatus.failed}`:''}）`):null,
        pollError?h('div',{className:'yuyu-alert yuyu-banner',role:'alert',style:{margin:'8px 0 0'}},h(Icon,{name:'alert',size:14}),pollError):null,
        !isRunning&&dossierStatus.lastError?h('p',{className:'yuyu-muted',style:{margin:'6px 0 0',fontSize:12}},`上次整理提示：${dossierStatus.lastError}`):null,
        cfgOpen?h('form',{onSubmit:saveDossierConfig,className:'yuyu-row',style:{marginTop:10,paddingTop:8,borderTop:'1px solid var(--yuyu-stroke)',gap:10,flexWrap:'wrap'}},
          h('label',{className:'yuyu-row',style:{fontSize:12.5}},
            h('input',{type:'checkbox','aria-label':'启用后台自动整理',checked:Boolean(dsCfg.enabled),onChange:e=>setCfgDraft({...dsCfg,enabled:e.target.checked})}),
            '启用后台自动整理'),
          h(NumField,{label:'新增发言阈值',min:3,max:100,value:dsCfg.minNewMessages,unit:'条',onChange:v=>setCfgDraft({...dsCfg,minNewMessages:v})}),
          h(NumField,{label:'冷却间隔',min:1,max:168,value:dsCfg.cooldownHours,unit:'小时',onChange:v=>setCfgDraft({...dsCfg,cooldownHours:v})}),
          h(NumField,{label:'每日自动上限',min:1,max:100,value:dailyMaxCalls,unit:'次',onChange:v=>setCfgDraft({...dsCfg,dailyMaxCalls:v})}),
          h(NumField,{label:'自动最小间隔',min:0,max:1440,value:minAutoIntervalMinutes,unit:'分钟',onChange:v=>setCfgDraft({...dsCfg,minAutoIntervalMinutes:v})}),
          h('button',{type:'submit',className:'yuyu-btn','data-size':'sm','data-primary':true,disabled:busy},'保存整理设置')):null):null,
      error?h('div',{className:'yuyu-alert yuyu-banner',role:'alert'},h(Icon,{name:'alert',size:15}),error):null,
      notice?h('div',{className:'yuyu-banner',role:'status',style:{background:'var(--yuyu-ok-soft)',color:'var(--yuyu-ok)',borderColor:'rgba(45,138,107,.24)'}},h(Icon,{name:'check',size:15}),notice):null,
      h('div',{className:'yuyu-people-split'},
        h('div',null,
          h('div',{className:'yuyu-search',style:{marginBottom:8}},
            h(Icon,{name:'search',size:14,className:'yuyu-search-ico'}),
            h('input',{className:'yuyu-input',value:filter,placeholder:'筛选名字、备注、小号或 wxid…','aria-label':'筛选人物',onChange:e=>setFilter(e.target.value)})),
          people.length>profiledCount
            ?h('label',{className:'yuyu-row',style:{fontSize:12,color:'var(--yuyu-ink-2)',cursor:'pointer',marginBottom:8}},
                h('input',{type:'checkbox','aria-label':'显示全部见过的人',checked:showAllPeople,onChange:e=>setShowAllPeople(e.target.checked)}),
                `显示路人 / 全部见过的人（${people.length}）`)
            :null,
          visiblePeople.length>0?h('div',{className:'yuyu-person-list',role:'listbox','aria-label':'人物名片列表'},
            ...visiblePeople.map(p=>{
              const pFam=p.familiarity??(p.isOwner?'owner':'passerby');
              const pFamLbl=p.familiarityLabel??famLabels[pFam]??'路人';
              const metaParts=[
                p.hasDossier?'活印象':(p.dossierInvalidated?'待重算':null),
                p.growthCount?`${p.growthCount} 有效`:null,
                p.relationCount?`${p.relationCount} 关系`:null,
                p.notes?`${p.notes} 历史`:null,
                !p.hasDossier&&!p.dossierInvalidated&&!p.growthCount&&!p.relationCount&&!p.notes&&p.count?`${p.count} 条发言`:null,
              ].filter(Boolean);
              return h('button',{key:p.uid,type:'button',className:'yuyu-person-card','data-owner':p.isOwner?'true':'false',role:'option','aria-selected':p.uid===selectedUid,
                onClick:()=>selectPerson(p.uid)},
                h('span',{className:'yuyu-person-av'},initialOf(p)),
                h('div',{style:{minWidth:0,flex:1}},
                  h('div',{className:'yuyu-row',style:{gap:5,flexWrap:'nowrap'}},
                    h('strong',{style:{fontSize:13,overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}},p.remark||p.displayName||p.uid),
                    h(Tag,{tone:famTone(pFam)},pFamLbl)),
                  p.dossierSummary?h('div',{style:{fontSize:11.5,color:'var(--yuyu-plum)',overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap',marginTop:2}},p.dossierSummary):null,
                  h('div',{className:'yuyu-muted',style:{fontSize:11.5,marginTop:1}},metaParts.length?metaParts.join(' · '):'暂无有效档案')));
            })):null,
          h('div',{className:'yuyu-mem-postcard',onClick:()=>onOpenGallery?.('memoryJars'),title:'点击在高清画廊查看大图'},
            h('img',{src:assetUrl(data,'memoryJars'),alt:'羽羽的记忆星砂玻璃瓶',onError:assetOnError('memoryJars')}),
            h('div',{className:'yuyu-mem-postcard-cap'},
              h('strong',{style:{color:'var(--yuyu-plum)',display:'block',marginBottom:2}},'记忆星砂瓶 · 分会话隔离'),
              '熟悉感与公开印象跨群自然延续，私聊秘密与专属称呼仍锁在私聊瓶中。'))),
        h('div',null,
          people.length===0
            ?h('p',{className:'yuyu-muted',style:{margin:0}},'还没有建立任何人物档案。聊天出现后会自动建档。')
            :visiblePeople.length===0
              ?h('p',{className:'yuyu-muted',role:'status',style:{margin:0}},q?'没有匹配的人物。':`已见过 ${people.length} 人，目前还没有已建档的人物；可勾选「显示路人 / 全部见过的人」查看。`)
            :(!detailReady
              ?h('p',{className:'yuyu-muted',style:{margin:0}},'正在读取人物详情…')
              :h('div',null,
                  h('div',{className:'yuyu-subcard',style:{marginTop:0,marginBottom:12}},
                    h('div',{className:'yuyu-row',style:{justifyContent:'space-between',gap:8,flexWrap:'wrap'}},
                      h('div',{className:'yuyu-row',style:{gap:6,flexWrap:'wrap'}},
                        h('strong',{style:{fontSize:15,color:'var(--yuyu-plum)'}},detail.remark||detail.person?.displayName||selectedPersonObj?.displayName||selectedUid),
                        detail.remark&&detail.person?.nickname?h('span',{className:'yuyu-muted',style:{fontSize:12}},`（原名：${detail.person.nickname}）`):null,
                        h(Tag,{tone:famTone(personFam)},personFamLabel),
                        selectedPersonObj?.count?h('span',{className:'yuyu-muted',style:{fontSize:12}},`${selectedPersonObj.count} 条发言`):null,
                        selectedPersonChats?.length?h('span',{className:'yuyu-muted',style:{fontSize:12}},`跨 ${selectedPersonChats.length} 个聊天`):null),
                      h('div',{className:'yuyu-row',style:{gap:6}},
                        remarkEdit===null
                          ?h('button',{type:'button',className:'yuyu-btn','data-size':'sm',disabled:busy,onClick:()=>setRemarkEdit(detail.remark??'')},h(Icon,{name:'edit',size:12}),detail.remark?'改备注名':'加备注名')
                          :null)),
                    remarkEdit!==null?h('form',{onSubmit:saveRemark,className:'yuyu-row',style:{marginTop:8,gap:6}},
                      h('input',{className:'yuyu-input','aria-label':'人工备注名',maxLength:40,value:remarkEdit,placeholder:'输入备注名（留空保存可恢复微信昵称）',style:{flex:'1 1 180px'},onChange:e=>setRemarkEdit(e.target.value)}),
                      h('button',{type:'submit',className:'yuyu-btn','data-size':'sm','data-primary':true,disabled:busy},'保存备注'),
                      h('button',{type:'button',className:'yuyu-btn','data-size':'sm',onClick:()=>setRemarkEdit(null)},'取消')):null,
                    (aliasUids.length>0||mergeCandidates.length>0)?h('div',{className:'yuyu-row',style:{marginTop:8,gap:6,flexWrap:'wrap',fontSize:12}},
                      aliasUids.length?h('span',{className:'yuyu-muted'},'已合并小号：'):null,
                      ...aliasUids.map(aUid=>h('span',{key:aUid,className:'yuyu-code-chip',style:{gap:4}},
                        String(aUid),
                        h('button',{type:'button',className:'yuyu-link-btn',disabled:busy,title:'解除合并',onClick:()=>void runMemoryOp('personUnmerge',{aliasUid:aUid},'已解除小号合并。')},'×'))),
                      mergeCandidates.length>0?h('div',{className:'yuyu-row',style:{gap:5}},
                        h('select',{className:'yuyu-input','aria-label':'选择要合并的小号',value:mergeTarget,disabled:busy,onChange:e=>setMergeTarget(e.target.value),style:{maxWidth:180}},
                          h('option',{value:''},'合并同人小号…'),
                          ...mergeCandidates.map(c=>h('option',{key:c.uid,value:c.uid},`${c.remark||c.displayName||c.uid}${c.count?`（${c.count}）`:''}`))),
                        mergeTarget?h('button',{type:'button',className:'yuyu-btn','data-size':'sm',disabled:busy,onClick:()=>void mergeAlias()},'确认合并'):null):null):null),

                  h('div',{className:'yuyu-subcard',style:{marginTop:0,marginBottom:12,background:'linear-gradient(180deg,#FFFDF9,#FAF4F8)'}},
                    h('div',{className:'yuyu-subcard-head',style:{flexWrap:'wrap',gap:8}},
                      h('span',{className:'yuyu-subcard-title'},`${bn}对 TA 的活印象（第一人称手帐）`),
                      h('div',{className:'yuyu-row',style:{gap:5,flexWrap:'wrap'}},
                        dossier?.locked?h(Tag,{tone:'gold'},'已锁定'):null,
                        dossierInvalidated?h(Tag,{tone:'warn'},dossier?.sourceRevoked?'来源已撤回':'待重算'):null,
                        dossierReady&&dossier?.revision?h(Tag,{tone:'ribbon'},`v${dossier.revision}`):null,
                        dossier?.pendingNewMessages>0?h(Tag,{tone:'info'},`待融合 +${dossier.pendingNewMessages}`):null)),
                    dossierEdit
                      ?h('form',{onSubmit:saveDossierEdit,style:{display:'flex',flexDirection:'column',gap:8}},
                          h('input',{className:'yuyu-input','aria-label':'一句话印象',maxLength:50,value:dossierEdit.summary,placeholder:'一句话印象（4–50 字）',onChange:e=>setDossierEdit({...dossierEdit,summary:e.target.value})}),
                          h('span',{className:'yuyu-muted',style:{fontSize:11.5,marginTop:-4}},`一句话摘要 ${[...String(dossierEdit.summary??'').replace(/[\r\n\t]+/gu,' ').trim()].length} / 50 字（至少 4 字）`),
                          h('textarea',{className:'yuyu-input','aria-label':'跨群活印象正文',maxLength:220,rows:3,value:dossierEdit.impression,placeholder:`${bn}第一人称共享活印象（4–220 字，勿写密码、保密内容、私密称呼或群号）`,onChange:e=>setDossierEdit({...dossierEdit,impression:e.target.value})}),
                          detail.isOwner
                            ?h('textarea',{className:'yuyu-input','aria-label':'私聊专属印象',maxLength:180,rows:2,value:dossierEdit.privateImpression,placeholder:'主人私聊/桌宠专属印象（可选，0–180 字，绝不进群）',onChange:e=>setDossierEdit({...dossierEdit,privateImpression:e.target.value})})
                            :null,
                          h('div',{className:'yuyu-row',style:{justifyContent:'space-between',flexWrap:'wrap'}},
                            h('label',{className:'yuyu-row',style:{fontSize:12}},
                              h('input',{type:'checkbox',checked:dossierEdit.lock!==false,onChange:e=>setDossierEdit({...dossierEdit,lock:e.target.checked})}),
                              '保存后锁定（防止后台覆盖）'),
                            h('div',{className:'yuyu-row',style:{gap:6}},
                              h('button',{type:'submit',className:'yuyu-btn','data-size':'sm','data-primary':true,disabled:busy||[...String(dossierEdit.summary??'').replace(/[\r\n\t]+/gu,' ').trim()].length<4||[...String(dossierEdit.impression??'').replace(/[\r\n\t]+/gu,' ').trim()].length<4},'保存印象'),
                              h('button',{type:'button',className:'yuyu-btn','data-size':'sm',onClick:()=>setDossierEdit(null)},'取消'))))
                      :h('div',null,
                          dossierInvalidated?h('div',{className:'yuyu-alert yuyu-banner',role:'alert',style:{marginBottom:8}},h(Icon,{name:'alert',size:14}),dossier?.sourceRevoked?'原消息已撤回，该印象已暂停注入；等待自动重算或可点击「立即整理」。':'档案来源或身份已变更，等待自动重算或可点击「立即整理」。'):null,
                          dossierReady
                            ?h('div',null,
                                h('div',{style:{fontWeight:650,color:'var(--yuyu-plum)',marginBottom:6,fontSize:14}},dossier.summary),
                                h('div',{className:'yuyu-quote-box',style:{marginTop:0,fontSize:13,lineHeight:1.75}},dossier.impression),
                                dossier.privateImpression?h('div',{style:{marginTop:8,padding:'8px 11px',borderRadius:9,background:'var(--yuyu-blush)',borderLeft:'3px solid var(--yuyu-berry)',fontSize:12.5,lineHeight:1.6}},
                                  h('strong',{style:{color:'var(--yuyu-plum)',display:'block',marginBottom:2}},detail.isOwner?(hasCoopanionExt(data)?'主人私聊 / 桌宠专属印象（绝不进群）':'主人私聊专属印象（绝不进群）'):'旧版私聊印象（重新整理后将统一归并）'),
                                  dossier.privateImpression):null,
                                dossier.updatedAt?h('div',{className:'yuyu-muted',style:{fontSize:11.5,marginTop:6}},`最近整理：${fmtTime(dossier.updatedAt)} · 来源依据 ${(dossier.sourceEventIds?.length??0)+(dossier.privateSourceEventIds?.length??0)} 条`):null)
                            :h('p',{className:'yuyu-muted',style:{margin:'0 0 6px'}},dossierInvalidated?'当前无有效活印象，请点击「立即整理」重新生成。':(dossier?.lastError?`上次整理未成功：${dossier.lastError}`:'还没有为 TA 生成羽羽的活印象。可点「立即整理」或顶部「首批冷启动整理」。')),
                          h('div',{className:'yuyu-row',style:{marginTop:8,gap:6,flexWrap:'wrap'}},
                            h('button',{type:'button',className:'yuyu-btn','data-size':'sm','data-primary':true,disabled:busy||isRunning||dossier?.locked,onClick:()=>void refreshDossier()},h(Icon,{name:'sparkle',size:12}),'立即整理'),
                            h('button',{type:'button',className:'yuyu-btn','data-size':'sm',disabled:busy,onClick:()=>setDossierEdit({summary:dossierReady?(dossier?.summary??''):'',impression:dossierReady?(dossier?.impression??''):'',privateImpression:detail.isOwner&&dossierReady?(dossier?.privateImpression??''):'',lock:true})},h(Icon,{name:'edit',size:12}),'手动改写'),
                            h('button',{type:'button',className:'yuyu-btn','data-size':'sm',disabled:busy,onClick:()=>void runMemoryOp('dossierLock',{uid:selectedUid,locked:!dossier?.locked,...expectedConcurrency()},dossier?.locked?'已解锁，允许后台继续更新。':'已锁定，后台不会覆盖。')},dossier?.locked?'解锁':'锁定'),
                            dossierVersions.length>0?h('button',{type:'button',className:'yuyu-btn','data-size':'sm',disabled:busy,onClick:()=>void runMemoryOp('dossierRollback',{uid:selectedUid,...expectedConcurrency()},'已回滚至上一版印象。')},h(Icon,{name:'reset',size:12}),'回滚上一版'):null))),

                  detail.previews?.length>0
                    ?h('div',{className:'yuyu-quote-box',style:{marginBottom:12,marginTop:0}},
                        h('strong',{style:{color:'var(--yuyu-plum)'}},'聊天注入预览（【关于TA】）：'),
                        ...detail.previews.map(pv=>h('div',{key:pv.scope,style:{marginTop:4}},
                          h('span',{className:'yuyu-muted'},pv.label,'：'),h('span',null,pv.text))))
                    :h('p',{className:'yuyu-muted',style:{margin:'0 0 10px'}},'当前范围下暂没有会注入【关于TA】的条目。'),
                  scopeOptions.length>0
                    ?h('form',{onSubmit:addEntry,className:'yuyu-subcard',style:{marginTop:0,marginBottom:12}},
                        h('div',{className:'yuyu-row',style:{marginBottom:8}},
                          h('select',{className:'yuyu-input','aria-label':'新增人物条目类别',value:draftKind,onChange:e=>setDraftKind(e.target.value)},
                            h('option',{value:'fact'},'偏好/事实'),
                            h('option',{value:'impression'},'性格印象'),
                            h('option',{value:'habit'},'习惯'),
                            h('option',{value:'thread'},'近期挂念 (thread)'),
                            h('option',{value:'boundary'},'相处边界')),
                          h('select',{className:'yuyu-input','aria-label':'新增人物条目范围',value:selectedScopeObj?.scope??'',onChange:e=>{setDraftScope(e.target.value);setDraftOwnerUnified(false);}},
                            ...scopeOptions.map(s=>h('option',{key:s.scope,value:s.scope},(s.chatType==='group'?'仅此群：':'仅此私聊：')+s.name))),
                          draftKind==='thread'
                            ?h('input',{className:'yuyu-input',type:'number',min:1,max:30,placeholder:'7',style:{width:76},value:draftDays,'aria-label':'挂念天数',onChange:e=>setDraftDays(e.target.value)})
                            :null),
                        canShareOwner
                          ?h('label',{className:'yuyu-row',style:{marginBottom:8,fontSize:12.5}},
                              h('input',{type:'checkbox',checked:draftOwnerUnified,onChange:e=>setDraftOwnerUnified(e.target.checked)}),
                              '同时给主人私聊和桌宠可见（owner-unified）')
                          :null,
                        h('div',{className:'yuyu-row'},
                          h('input',{className:'yuyu-input',value:draftText,maxLength:240,placeholder:'写一句对 TA 的明确偏好、边界或近期挂念（至少 4 字）','aria-label':'新增人物卡内容',style:{flex:'1 1 220px'},onChange:e=>setDraftText(e.target.value)}),
                          h('button',{type:'submit',className:'yuyu-btn','data-primary':true,disabled:busy||draftText.trim().length<4},h(Icon,{name:'check',size:13}),'写入人物卡')))
                    :null,
                  activeEntries.length>0
                    ?h('div',{className:'yuyu-subcard',style:{marginTop:0,marginBottom:12}},
                        h('div',{className:'yuyu-subcard-head'},
                          h('span',{className:'yuyu-subcard-title'},'有效偏好 / 边界 / 挂念'),
                          h(Tag,{tone:'ok'},`${activeEntries.length} 条`)),
                        h('ul',{className:'yuyu-list'},...activeEntries.map(item=>h('li',{key:item.id},
                          h('div',{className:'yuyu-row',style:{marginBottom:4}},
                            h(Tag,{tone:item.stage==='stable'?'ok':item.stage==='candidate'?'info':'idle'},stageLabels[item.stage]??item.stage),
                            h(Tag,{tone:'ribbon'},kindLabels[item.kind]??item.kind),
                            h('span',{className:'yuyu-muted',style:{fontSize:12}},item.scopeLabel),
                            h('span',{style:{fontWeight:500}},item.text)),
                          (item.quote||item.updatedAt)?h('div',{className:'yuyu-muted',style:{fontSize:11.5,marginBottom:4}},
                            item.quote?`原话：${item.quote}`:'',
                            item.quote&&item.updatedAt?' · ':'',
                            item.updatedAt?`更新于 ${fmtTime(item.updatedAt)}`:''):null,
                          editingId===item.id
                            ?h('div',{className:'yuyu-row',style:{marginTop:6}},
                                h('input',{className:'yuyu-input',value:editText,maxLength:240,'aria-label':'编辑人物条目',style:{flex:'1 1 220px'},onChange:e=>setEditText(e.target.value)}),
                                h('button',{type:'button',className:'yuyu-btn','data-size':'sm','data-primary':true,disabled:busy||editText.trim().length<4,onClick:()=>void saveEdit(item)},'保存'),
                                h('button',{type:'button',className:'yuyu-btn','data-size':'sm',onClick:()=>{setEditingId('');setEditText('');}},'取消'))
                            :h('div',{className:'yuyu-row',style:{marginTop:6}},
                                item.stage==='candidate'?h('button',{type:'button',className:'yuyu-btn','data-size':'sm','data-primary':true,disabled:busy,onClick:()=>void runGrowth('update',{id:item.id,stage:'stable'})},'确认生效'):null,
                                h('button',{type:'button',className:'yuyu-btn','data-size':'sm',disabled:busy,onClick:()=>{setEditingId(item.id);setEditText(item.text);}},'修改'),
                                item.kind==='thread'&&item.stage!=='resolved'?h('button',{type:'button',className:'yuyu-btn','data-size':'sm',disabled:busy,onClick:()=>void runGrowth('resolve',{id:item.id})},'结项'):null,
                                item.stage==='muted'
                                  ?h('button',{type:'button',className:'yuyu-btn','data-size':'sm',disabled:busy,onClick:()=>void runGrowth('unmute',{id:item.id})},'恢复提及')
                                  :(item.stage==='stable'||item.stage==='candidate'?h('button',{type:'button',className:'yuyu-btn','data-size':'sm',disabled:busy,onClick:()=>void runGrowth('mute',{id:item.id})},'静默'):null),
                                h('button',{type:'button',className:'yuyu-btn','data-size':'sm',disabled:busy,onClick:()=>void runGrowth('wrong-person',{id:item.id})},'记错人了'),
                                h('button',{type:'button',className:'yuyu-btn','data-size':'sm','data-tone':'danger',disabled:busy,onClick:()=>void runGrowth('archive',{id:item.id})},'归档'))))))
                    :h('p',{className:'yuyu-muted',style:{margin:'0 0 8px'}},'当前没有未过期的结构化偏好、边界或挂念。'),
                  factsList.length>0
                    ?h('div',{className:'yuyu-subcard',style:{marginTop:0,marginBottom:12}},
                        h('div',{className:'yuyu-subcard-head'},
                          h('span',{className:'yuyu-subcard-title'},'关于 TA 的已知事实'),
                          h(Tag,{tone:'info'},`${factsList.length} 条`)),
                        h('ul',{className:'yuyu-list'},...factsList.map(fact=>h('li',{key:fact.id},
                          h('div',{className:'yuyu-row',style:{marginBottom:2}},
                            h(Tag,{tone:'ribbon'},fact.scopeLabel??(fact.chatType==='group'?'微信群':'私聊')),
                            h('span',{style:{fontWeight:500}},fact.text)),
                          fact.quote?h('div',{className:'yuyu-muted',style:{fontSize:11.5}},`原话：${fact.quote}`):null))))
                    :null,
                  (detail.relations?.length>0||groupScopeOptions.length>0)
                    ?h('div',{className:'yuyu-subcard'},
                        h('div',{className:'yuyu-subcard-head'},
                          h('span',{className:'yuyu-subcard-title'},'群内人物关系（按群隔离）'),
                          detail.relations?.length>0?h(Tag,{tone:'info'},`${detail.relations.length} 条`):null),
                        detail.relations?.length>0
                          ?h('ul',{className:'yuyu-list',style:{marginBottom:groupScopeOptions.length>0?8:0}},...detail.relations.map(rel=>h('li',{key:rel.id,style:{display:'flex',alignItems:'center',justifyContent:'space-between',gap:8,flexWrap:'wrap'}},
                              h('div',{style:{minWidth:0,flex:'1 1 220px'}},
                                h('div',{className:'yuyu-row',style:{marginBottom:2}},
                                  h(Tag,{tone:'ribbon'},rel.scopeLabel??rel.chatId),
                                  h('span',{style:{fontWeight:500}},`和 ${rel.otherName??rel.otherUid}：${rel.relation}`)),
                                rel.quote?h('div',{className:'yuyu-muted',style:{fontSize:12}},'依据：',rel.quote):null),
                              h('button',{type:'button',className:'yuyu-btn','data-size':'sm','data-tone':'danger',disabled:busy,onClick:()=>void removeRelation(rel.id)},'移除'))))
                          :h('p',{className:'yuyu-muted',style:{margin:'0 0 8px'}},'暂未记录该对象在群内与其他成员的关系。'),
                        groupScopeOptions.length>0&&otherCandidates.length>0
                          ?h('form',{onSubmit:addRelation,className:'yuyu-row',style:{marginTop:6}},
                              h('select',{className:'yuyu-input','aria-label':'关系所属群聊',value:selectedRelScopeObj?.scope??'',onChange:e=>{setRelScope(e.target.value);setRelOther('');}},
                                ...groupScopeOptions.map(s=>h('option',{key:s.scope,value:s.scope},s.name))),
                              h('select',{className:'yuyu-input','aria-label':'关系另一方',value:relOther,onChange:e=>setRelOther(e.target.value)},
                                h('option',{value:''},'选择另一位成员…'),
                                ...otherCandidates.map(p=>h('option',{key:p.uid,value:p.uid},p.remark||p.displayName||p.uid))),
                              h('input',{className:'yuyu-input',value:relText,maxLength:40,placeholder:'关系（如：室友、同学、老铁）','aria-label':'群内关系描述',style:{flex:'1 1 150px'},onChange:e=>setRelText(e.target.value)}),
                              h('button',{type:'submit',className:'yuyu-btn','data-size':'sm','data-primary':true,disabled:busy||!selectedRelScopeObj||!relOther||relText.trim().length<2},'添加关系'))
                          :null)
                    :null,
                  historyEntries.length>0
                    ?h('details',{className:'yuyu-sub-details',style:{marginTop:10}},
                        h('summary',null,`已过期 / 已归档记录（${historyEntries.length} 条）`),
                        h('ul',{className:'yuyu-list',style:{marginTop:8}},...historyEntries.map(item=>h('li',{key:item.id},
                          h('div',{className:'yuyu-row',style:{marginBottom:2}},
                            h(Tag,{tone:'idle'},item.isExpired?'已过期':(stageLabels[item.stage]??item.stage)),
                            h(Tag,{tone:'ribbon'},kindLabels[item.kind]??item.kind),
                            h('span',{className:'yuyu-muted',style:{fontSize:12}},item.scopeLabel),
                            h('span',{className:'yuyu-muted'},item.text)),
                          item.reviewReason?h('div',{className:'yuyu-muted',style:{fontSize:11.5}},`说明：${item.reviewReason}`):null))))
                    :null,
                  detail.legacyNotes?.length>0
                    ?h('div',{style:{marginTop:10,paddingTop:8,borderTop:'1px solid var(--yuyu-stroke)'}},
                        h('div',{style:{fontWeight:600,fontSize:13,marginBottom:6}},'历史备注 · 待确认范围（只读保留旧表）'),
                        h('ul',{className:'yuyu-list'},...detail.legacyNotes.map(note=>{
                          const chosen=importScopeFor(note);
                          const choice=importScopeMap[note.id];
                          const setImportChoice=(scope,ownerUnified)=>setImportScopeMap(prev=>({...prev,[note.id]:{scope,ownerUnified}}));
                          return h('li',{key:note.id,className:'yuyu-row',style:{justifyContent:'space-between'}},
                            h('span',null,note.text),
                            note.imported
                              ?h(Tag,{tone:'ok'},'已导入')
                              :h('span',{className:'yuyu-row'},
                                  scopeOptions.length>0?h('select',{className:'yuyu-input','aria-label':'导入目标范围',value:chosen?.scope??'',disabled:busy,onChange:e=>setImportChoice(e.target.value,false)},
                                    ...scopeOptions.map(s=>h('option',{key:s.scope,value:s.scope},s.name))):null,
                                  canShareIn(chosen)?h('label',{className:'yuyu-row'},
                                    h('input',{type:'checkbox','aria-label':'导入时同时给主人私聊和桌宠可见',checked:choice?.scope===chosen.scope&&choice?.ownerUnified===true,disabled:busy,onChange:e=>setImportChoice(chosen.scope,e.target.checked)}),
                                    '同时给主人私聊和桌宠可见（owner-unified）'):null,
                                  h('button',{type:'button',className:'yuyu-btn','data-size':'sm','data-primary':true,disabled:busy||!chosen,onClick:()=>void importLegacy(note)},'确认导入')));
                        })))
                    :null)))));
  };

  const GroupLexiconCard=({enabled})=>{
    const [items,setItems]=React.useState([]);
    const [groups,setGroups]=React.useState([]);
    const [chatFilter,setChatFilter]=React.useState('');
    const [editing,setEditing]=React.useState({});
    const [error,setError]=React.useState('');
    const [busy,setBusy]=React.useState(false);
    const reqSeq=React.useRef(0);
    const active=React.useRef(false);
    const chatFilterRef=React.useRef('');
    chatFilterRef.current=chatFilter;
    const load=async(chatId=chatFilterRef.current)=>{
      if(!active.current)return;
      const seq=++reqSeq.current;
      setBusy(true);setError('');
      try{
        const res=await call('lexicon',{values:{op:'list',...(chatId?{chatId}:{})}});
        if(seq!==reqSeq.current||!active.current)return;
        setItems(res.items??[]);
        setGroups(res.groups??[]);
      }catch(err){if(seq===reqSeq.current&&active.current)setError(err.message);}
      finally{if(seq===reqSeq.current&&active.current)setBusy(false);}
    };
    React.useEffect(()=>{
      active.current=enabled;
      if(enabled){chatFilterRef.current='';setChatFilter('');void load('');}
      else{setItems([]);setGroups([]);setError('');}
      return()=>{active.current=false;reqSeq.current++;};
    },[enabled]);
    if(!enabled)return h(Card,{title:'按群用语审核',icon:'edit'},h('p',{className:'yuyu-muted',style:{margin:0}},'需在设置中开启「群记忆」后才会收集常规群用语候选。'));
    const act=async(op,id,meaning)=>{
      const startedFilter=chatFilterRef.current;
      setBusy(true);setError('');
      try{
        await call('lexicon',{values:{op,id,...(meaning!==undefined?{meaning}:{})}});
        if(!active.current)return;
        setEditing(prev=>{const next={...prev};delete next[id];return next;});
        if(chatFilterRef.current===startedFilter)await load(startedFilter);
      }catch(err){if(active.current&&chatFilterRef.current===startedFilter)setError(err.message);}
      finally{if(active.current&&chatFilterRef.current===startedFilter)setBusy(false);}
    };
    const statusLabel={candidate:'待确认候选',confirmed:'已确认（本群理解）',ignored:'本群已忽略'};
    const statusTone={candidate:'info',confirmed:'ok',ignored:'idle'};
    return h(Card,{title:'按群用语审核',icon:'edit',
      right:h('button',{className:'yuyu-btn','data-size':'sm',disabled:busy,onClick:()=>load()},h(Icon,{name:'refresh',size:13}),'刷新')},
      h('p',{className:'yuyu-muted',style:{margin:'0 0 8px'}},'每个群的用语完全隔离保存，不进入人物卡与公共人设。确认后仅在同群当轮消息命中时提供理解参考，来源撤回或群记忆关闭后自动失效。'),
      groups.length>1?h('div',{className:'yuyu-row',style:{marginBottom:8}},
        h('select',{className:'yuyu-input',value:chatFilter,onChange:e=>{setChatFilter(e.target.value);void load(e.target.value);}},
          h('option',{value:''},'全部已开启记忆的常规群'),
          ...groups.map(g=>h('option',{key:g.chatId,value:g.chatId},g.name)))):null,
      error?h('div',{className:'yuyu-warn yuyu-banner',role:'alert'},h(Icon,{name:'alert',size:15}),error):null,
      items.length?h('ul',{className:'yuyu-list'},...items.map(item=>{
        const draftMeaning=editing[item.id];
        return h('li',{key:item.id},
          h('div',{className:'yuyu-row',style:{justifyContent:'space-between',marginBottom:4}},
            h('div',{className:'yuyu-row'},
              h(Tag,{tone:statusTone[item.status]??'idle'},statusLabel[item.status]??item.status),
              h('strong',null,`「${item.term}」`),
              h('span',{className:'yuyu-muted'},`${item.chatName??item.chatId} · 证据 ${item.evidenceCount} 份 · r${item.revision}`)),
            h('div',{className:'yuyu-row'},
              item.status!=='confirmed'?h('button',{className:'yuyu-btn','data-size':'sm','data-primary':true,disabled:busy,onClick:()=>act('confirm',item.id,draftMeaning)},'确认'):null,
              h('button',{className:'yuyu-btn','data-size':'sm',disabled:busy,onClick:()=>setEditing(prev=>({...prev,[item.id]:prev[item.id]??item.meaning}))},'改释义'),
              item.status!=='ignored'?h('button',{className:'yuyu-btn','data-size':'sm',disabled:busy,onClick:()=>act('ignore',item.id)},'忽略'):null)),
          draftMeaning!==undefined?h('div',{className:'yuyu-row',style:{margin:'6px 0'}},
            h('input',{className:'yuyu-input',style:{flex:1},maxLength:80,value:draftMeaning,onChange:e=>setEditing(prev=>({...prev,[item.id]:e.target.value}))}),
            h('button',{className:'yuyu-btn','data-size':'sm','data-primary':true,disabled:busy,onClick:()=>act('edit',item.id,draftMeaning)},'保存释义'),
            h('button',{className:'yuyu-btn','data-size':'sm',disabled:busy,onClick:()=>setEditing(prev=>{const next={...prev};delete next[item.id];return next;})},'取消')):
            h('p',{style:{margin:'4px 0'}},item.meaning),
          (item.evidence??[]).length?h('p',{className:'yuyu-muted',style:{margin:0,fontSize:12}},'原话依据：',item.evidence.map(ev=>`“${ev.quote}”`).join(' / ')):null);
      })):h('p',{className:'yuyu-muted',style:{margin:0}},'暂无待审核或已确认的群用语。'));
  };

  const Memory=props=>{
    const data=props.data,items=props.items;
    const [subRaw,setSub]=React.useState('people');
    const [scopeModeRaw,setScopeMode]=React.useState('private');
    const [editRaw,setEditMem]=React.useState(null);
    const [memBusyRaw,setMemBusy]=React.useState('');
    const [memFeedbackRaw,setMemFeedback]=React.useState('');
    const sub=['people','search','vector','lexicon','pins'].includes(subRaw)?subRaw:'people';
    const editMem=editRaw&&typeof editRaw==='object'?editRaw:null;
    const memBusy=typeof memBusyRaw==='string'?memBusyRaw:'';
    const memFeedback=typeof memFeedbackRaw==='string'?memFeedbackRaw:'';
    const showDesktop=hasCoopanionExt(data);
    const scopeMode=['private','group',...(showDesktop?['desktop']:[]),'all'].includes(scopeModeRaw)?scopeModeRaw:'private';
    const groupMemory=data?.dispatcher?.groupMemory??data?.capabilities?.groupMemory??null;
    const ownerConflict=data?.ownerConflict===true||data?.proactive?.ownerConflict===true;
    const scopeText=data?.memoryEnabled
      ?(groupMemory?.enabled
        ?'搜索框默认只搜当前账号已授权私聊（群聊记忆各自隔离在各自的群里）；切换范围后会明确标出每条记忆的来源、可见范围与最近更新。'
        :'搜索框默认只搜当前账号已授权私聊；切换范围后会明确标出每条记忆的来源、可见范围与最近更新。')
      :'长期记忆还没有开启。';

    const saveEdit=async event=>{
      event.preventDefault();
      if(!editMem?.id)return;
      const clean=String(editMem.text??'').trim();
      if(!clean)return;
      setMemBusy(editMem.id);setMemFeedback('');
      try{
        const res=await call('memory',{values:{op:'correct',id:editMem.id,text:clean,quote:String(editMem.quote??clean).trim()||clean}});
        setEditMem(null);
        setMemFeedback('已提交更正，将重建会话上下文以启用新记忆。');
        await props.onMemoryMutated?.(editMem.id,'correct',res?.item??null);
      }catch(error){setMemFeedback(error.message||'更正失败');}
      finally{setMemBusy('');}
    };
    const forgetItem=async item=>{
      if(!item?.id)return;
      setMemBusy(item.id);setMemFeedback('');
      try{
        await call('memory',{values:{op:'forget',id:item.id}});
        if(editMem?.id===item.id)setEditMem(null);
        setMemFeedback('已遗忘该条记忆，将在后续对话中停止引用。');
        await props.onMemoryMutated?.(item.id,'forget',null);
      }catch(error){setMemFeedback(error.message||'遗忘失败');}
      finally{setMemBusy('');}
    };

    let results=null;
    if(items!==null){
      results=items.length===0
        ?h('p',{className:'yuyu-muted',role:'status',style:{marginTop:8,marginBottom:0}},'没有找到匹配的记忆。')
        :h('ul',{className:'yuyu-list',style:{marginTop:8}},...items.map(item=>h('li',{key:item.id},
            h('div',{className:'yuyu-row',style:{justifyContent:'space-between',marginBottom:4}},
              h('div',{style:{fontWeight:500,flex:'1 1 240px'}},item.text),
              h('div',{className:'yuyu-row',style:{gap:6}},
                h(Tag,{tone:'info'},item.sourceLabel??(item.chatType==='group'?'群聊':item.chatType==='desktop'?'桌宠':'私聊')),
                item.visibilityLabel?h(Tag,{tone:'ribbon'},item.visibilityLabel):null,
                item.sourceKindLabel?h(Tag,{tone:'idle'},item.sourceKindLabel):null)),
            h('div',{className:'yuyu-quote-box'},
              '原话：',item.quote,' · 原生时间 ',fmtTime(item.saidAt),
              item.updatedAt?` · 最近更新 ${fmtTime(item.updatedAt)}`:''),
            (item.canCorrect!==false&&item.id)?h('div',{className:'yuyu-row',style:{marginTop:6,gap:6}},
              h('button',{className:'yuyu-btn','data-size':'sm',type:'button',disabled:memBusy===item.id,
                onClick:()=>{setEditMem({id:item.id,text:item.text??'',quote:item.quote??item.text??''});setMemFeedback('');}},
                h(Icon,{name:'edit',size:12}),'更正'),
              h('button',{className:'yuyu-btn','data-size':'sm','data-tone':'danger',type:'button',disabled:memBusy===item.id,
                onClick:()=>forgetItem(item)},
                h(Icon,{name:'trash',size:12}),memBusy===item.id?'处理中…':'遗忘')):null,
            editMem?.id===item.id?h('form',{onSubmit:saveEdit,className:'yuyu-row',style:{marginTop:8,gap:6}},
              h('input',{className:'yuyu-input','aria-label':'更正后的记忆内容',value:editMem.text,maxLength:400,style:{flex:'1 1 220px'},
                onChange:e=>setEditMem({...editMem,text:e.target.value})}),
              h('button',{className:'yuyu-btn','data-size':'sm','data-primary':true,type:'submit',disabled:memBusy===item.id||!String(editMem.text??'').trim()},'保存更正'),
              h('button',{className:'yuyu-btn','data-size':'sm',type:'button',onClick:()=>setEditMem(null)},'取消')):null)));
    }

    const counts=(data?.memories??[]).length>0
      ?h('p',{className:'yuyu-muted',style:{marginTop:8,marginBottom:0}},
          data.memories.map(m=>(m.status==='active'?'有效 ':m.status==='revoked'?'已撤销 ':'候选 ')+m.count+' 条').join(' · '))
      :null;

    const form=h('form',{className:'yuyu-row',onSubmit:e=>props.onSearch?.(e,scopeMode)},
      h('select',{className:'yuyu-input','aria-label':'搜索范围',value:scopeMode,disabled:!!props.busy||!data?.memoryEnabled,
        onChange:e=>{setScopeMode(e.target.value);props.onClearItems?.();}},
        h('option',{value:'private'},'仅已授权私聊（默认）'),
        groupMemory?.enabled?h('option',{value:'group'},'已开启记忆的群聊'):null,
        showDesktop?h('option',{value:'desktop'},'桌宠记忆'):null,
        h('option',{value:'all'},'全部已授权来源')),
      h('div',{className:'yuyu-search'},
        h(Icon,{name:'search',size:14,className:'yuyu-search-ico'}),
        h('input',{className:'yuyu-input',value:props.query,onChange:e=>props.setQuery(e.target.value),
          placeholder:scopeMode==='private'?'搜索当前私聊可见的事实':'按选定范围搜索长期记忆','aria-label':'搜索记忆',maxLength:200})),
      h('button',{className:'yuyu-btn','data-primary':true,type:'submit',disabled:!!props.busy||!props.query.trim()||!data?.memoryEnabled},
        h(Icon,{name:'search',size:13}),'搜索'));

    const legacy=data?.memoryEnabled?(data?.memory?.diagnostics?.legacyMigration??null):null;
    const migration=legacy&&legacy.total>0
      ?h(Card,{title:'旧资料审核',icon:'archive'},
          h('p',{className:'yuyu-muted',style:{margin:'0 0 6px'}},
            '当前 SurfCore 记忆库（共 ',legacy.batches,' 批归档',legacy.latestBatchId?'，最近批次 '+String(legacy.latestBatchId).slice(0,18):'','）记录 ',legacy.total,' 条旧资料：',
            (legacy.categories?.invalidated??0),' 条作废、',(legacy.categories?.pending??0),' 条待核对',
            (legacy.categories?.unmapped??0)>0?'、'+legacy.categories.unmapped+' 条未映射':'','。'),
          h('p',{className:'yuyu-muted',style:{margin:0}},
            '全部保持未激活——聊天里的临时话语不能直接当成长期事实。需要哪条请单独说明。'))
      :null;

    const guideCard=h(Card,{title:'怎么更正或忘记',icon:'edit'},
      h('p',{style:{margin:'0 0 8px',fontSize:13}},'在私聊里直接说：'),
      h('div',{className:'yuyu-chips',style:{marginBottom:8}},
        h('span',{className:'yuyu-code-chip'},'记住：内容'),
        h('span',{className:'yuyu-code-chip'},'更正：旧内容 => 新内容'),
        h('span',{className:'yuyu-code-chip'},'忘记：原内容')),
      h('p',{className:'yuyu-muted',style:{margin:0}},'更正或忘记之后会重开聊天上下文，旧聊天归档仍然保留。'));

    return h('div',{className:'yuyu-pane'},
      ownerConflict?h('div',{className:'yuyu-alert yuyu-banner',role:'alert'},
        h(Icon,{name:'alert',size:16}),
        h('span',null,'检测到主人身份配置冲突：主人私聊与跨端敏感记忆读写已自动收紧保护，请核对身份绑定。')):null,
      !data?.memoryEnabled?h(Card,{title:'当前可见范围',icon:'shield'},
        h('p',{style:{margin:0,fontSize:13}},'长期记忆还没有开启。')):null,
      data?.memoryEnabled?h(SubTabs,{
        ariaLabel:'记忆子分区',
        active:sub,
        onChange:setSub,
        items:[
          ['people','人物档案与【关于TA】','users'],
          ['search','长期记忆检索','search'],
          ['vector','向量引擎与召回调试','zap'],
          ['lexicon','按群用语审核','edit'],
          ['pins','置顶与旧档','pin'],
        ],
      }):null,
      data?.memoryEnabled&&sub==='people'?h(PersonCards,{data,onOpenGallery:props.onOpenGallery}):null,
      data?.memoryEnabled&&sub==='vector'?h(VectorAndDebugPanel,{data}):null,
      (sub==='search'||!data?.memoryEnabled)?h('div',null,
        data?.memoryEnabled?h(Card,{title:'当前可见范围',icon:'shield'},
          h('p',{style:{margin:'0 0 6px',fontSize:13}},scopeText),
          h('p',{className:'yuyu-muted',style:{margin:0}},groupMemory?.enabled
            ?`群聊记忆已开启：每回合带最近 ${groupMemory.contextTurns} 条群聊（${groupMemory.contextChars} 字以内），群回忆预算 ${groupMemory.recallCharacters} 字；只在本群读写。`
            :'群聊内容默认不会出现在私聊搜索里，如需排查可在搜索范围中显式切换。')):null,
        h(Card,{title:'搜索',icon:'search'},form,
          memFeedback?h('p',{className:'yuyu-muted',role:'status',style:{marginTop:8,marginBottom:0}},memFeedback):null,
          results,counts),
        guideCard):null,
      data?.memoryEnabled&&sub==='lexicon'?h(GroupLexiconCard,{enabled:Boolean(groupMemory?.enabled)}):null,
      data?.memoryEnabled&&sub==='pins'?h('div',null,
        h(MemoryCardControls,{showDesktop}),
        migration?h('div',{className:'yuyu-grid-2'},migration,guideCard):guideCard):null);
  };

  // ================================ 07-journal.js ================================
  // ---------------------------------------------------------------- 分区 4：手帐（3D 翻页日记本 + 成长与高光语感）
  const SelfGrowth=({enabled,data})=>{
    const [itemsRaw,setItems]=React.useState([]),[error,setError]=React.useState(''),[busy,setBusy]=React.useState(false);
    const [highlightResult,setHighlights]=React.useState(null);
    const [showArchived,setShowArchived]=React.useState(false);
    const reqSeq=React.useRef(0),active=React.useRef(false),genRef=React.useRef(0);
    const items=Array.isArray(itemsRaw)?itemsRaw:[];
    const highlights=Array.isArray(highlightResult?.items)?highlightResult.items:[];
    const approved=highlightResult?.approvedCount??0;
    const limit=highlightResult?.limit??5;
    const load=async(expectedGen=genRef.current)=>{
      if(!active.current||expectedGen!==genRef.current)return;
      const seq=++reqSeq.current;
      try{
        const [traits,samples]=await Promise.all([
          call('growth',{values:{op:'self-list'}}),call('growth',{values:{op:'self-highlights'}}),
        ]);
        if(seq!==reqSeq.current||!active.current||expectedGen!==genRef.current)return;
        setItems(traits.items);setHighlights(samples);setError('');
      }
      catch(value){if(seq===reqSeq.current&&active.current&&expectedGen===genRef.current)setError(value.message);}
    };
    React.useEffect(()=>{
      const gen=++genRef.current;
      active.current=enabled;
      if(enabled)void load(gen);
      else{setItems([]);setHighlights(null);setShowArchived(false);setError('');setBusy(false);}
      return()=>{active.current=false;genRef.current++;reqSeq.current++;};
    },[enabled]);
    const act=async(op,id)=>{
      const gen=genRef.current;
      setBusy(true);
      try{
        await call('growth',{values:{op:'self-'+op,id}});
        if(!active.current||gen!==genRef.current)return;
        await load(gen);
      }
      catch(value){if(active.current&&gen===genRef.current)setError(value.message);}
      finally{if(active.current&&gen===genRef.current)setBusy(false);}
    };
    const bn=botNameOf(data);
    if(!enabled)return h(Card,{title:`${bn}自己的成长`,icon:'feather'},
      h('p',{className:'yuyu-muted',style:{margin:0}},'个性成长未启用'));
    const kinds={interest:'兴趣与圈子',taste:'审美与偏好',opinion:'看法',boundary:'小脾气与底线',temperament:'性情',style:'说话风格（已停用注入）'};
    const stages={candidate:'正在萌芽',stable:'已经形成',dormant:'近来淡下来了',superseded:'曾经的倾向',archived:'已停用','needs-review':'来源待核对'};
    const stageTone={stable:'ok',candidate:'info',dormant:'idle',superseded:'idle',archived:'idle','needs-review':'warn'};
    const sampleStates={candidate:'待审',approved:'已启用',rejected:'已驳回','needs-review':'来源已失效'};
    const sampleButton=(item,op,label)=>h('button',{type:'button',className:'yuyu-btn','data-size':'sm',
      disabled:Boolean(busy),onClick:()=>act('highlight-'+op,item.id)},label);
    const activeItems=items.filter(item=>item.stage!=='archived');
    const archivedItems=items.filter(item=>item.stage==='archived');
    const displayedItems=showArchived?items:activeItems;
    const renderTrait=item=>h('li',{key:item.id},
      h('div',{className:'yuyu-row',style:{justifyContent:'space-between',marginBottom:4}},
        h('div',{className:'yuyu-row'},
          h(Tag,{tone:stageTone[item.stage]??'idle'},stages[item.stage]??item.stage),
          h(Tag,{tone:'ribbon'},kinds[item.kind]??item.kind)),
        item.stage==='superseded'
          ?h('button',{className:'yuyu-btn','data-size':'sm',disabled:Boolean(busy),onClick:()=>act('rollback',item.id)},h(Icon,{name:'reset',size:12}),'回退到这个变化')
          :h('button',{className:'yuyu-btn','data-size':'sm',disabled:Boolean(busy),onClick:()=>act(item.stage==='archived'?'restore':'archive',item.id)},
              h(Icon,{name:item.stage==='archived'?'refresh':'archive',size:12}),item.stage==='archived'?'重新观察':'停用')),
      h('p',{style:{margin:'4px 0',fontWeight:500}},item.text),
      item.prior_text?h(Tag,{tone:'idle'},'曾改观：'+item.prior_text):null,
      h('p',{className:'yuyu-muted',style:{margin:'0 0 4px'}},item.reason),
      h('details',{className:'yuyu-sub-details'},
        h('summary',null,'形成经历 · ',(item.evidence??[]).length,' 轮'),
        ...(item.evidence??[]).map(source=>h('div',{key:source.id,style:{marginTop:6,paddingTop:6,borderTop:'1px solid var(--yuyu-stroke)'}},
          h('div',{className:'yuyu-muted'},fmtTime(source.at)),
          h('div',{style:{fontSize:12.5,margin:'2px 0'}},h('strong',null,'对方说：'),source.input),
          h('div',{style:{fontSize:12.5,color:'var(--yuyu-plum)'}},h('strong',null,`${bn}说：`),source.reply)))));

    return h(React.Fragment,null,
      h(Card,{title:'高光语感样本',icon:'sparkle',
        right:h('div',{className:'yuyu-row'},
          h(Tag,{tone:'info'},`已启用 ${approved} / ${limit}`),
          h('button',{className:'yuyu-btn','data-size':'sm',disabled:Boolean(busy),onClick:()=>load()},h(Icon,{name:'refresh',size:13}),'刷新'))},
        h('p',{className:'yuyu-muted',style:{margin:'0 0 10px'}},`你亲自挑选的自然回复范例（最多启用 5 条），用来校准${bn}的语感与节奏。`),
        error?h('div',{className:'yuyu-warn yuyu-banner',role:'alert'},h(Icon,{name:'alert',size:15}),error):null,
        highlights.length
          ?h('div',null,...highlights.map(item=>h('div',{key:item.id,className:'yuyu-highlight-item'},
              h('div',{className:'yuyu-row',style:{justifyContent:'space-between'}},
                h('div',{className:'yuyu-row'},
                  h(Tag,{tone:item.status==='approved'?'ok':item.status==='needs-review'?'warn':'idle'},sampleStates[item.status]??item.status),
                  item.scene_tag?h(Tag,{tone:'ribbon'},item.scene_tag):null),
                h('div',{className:'yuyu-row'},
                  item.status==='approved'?sampleButton(item,'disable','停用'):null,
                  ['candidate','rejected'].includes(item.status)?sampleButton(item,'approve','选用'):null,
                  item.status==='candidate'?sampleButton(item,'reject','驳回'):null)),
              item.context_hint?h('p',{className:'yuyu-muted',style:{margin:'5px 0 0'}},item.context_hint):null,
              item.reply_text?h('p',{className:'yuyu-highlight-quote'},item.reply_text):null)))
          :h('p',{className:'yuyu-muted',style:{margin:0}},'暂无高光样本。')),
      h(Card,{title:`${bn}自己的成长`,icon:'feather',
        right:h('div',{className:'yuyu-row'},
          archivedItems.length>0?h('button',{type:'button',className:'yuyu-btn','data-size':'sm',onClick:()=>setShowArchived(v=>!v)},
            showArchived?`隐藏已停用（${archivedItems.length}）`:`显示已停用（${archivedItems.length}）`):null,
          h('button',{className:'yuyu-btn','data-size':'sm',disabled:Boolean(busy),onClick:()=>load()},h(Icon,{name:'refresh',size:13}),'刷新'))},
        h('p',{className:'yuyu-muted',style:{margin:'0 0 10px'}},'从她实际参与的聊天中形成兴趣、观点和性情。稳定后的倾向在聊到相关话题时才会带出。'),
        displayedItems.length
          ?h('ul',{className:'yuyu-list'},...displayedItems.map(renderTrait))
          :h('p',{className:'yuyu-muted',style:{margin:0}},
              archivedItems.length>0?'当前没有活跃中的个性成长条目，可点击右上角查看已停用记录。':'还在积累经历。兴趣与口吻会逐渐萌芽，性情需要更长时间。')));
  };

  const Growth=props=>{
    const data=props.data;
    const [itemsRaw,setItems]=React.useState(null);
    const [error,setError]=React.useState('');
    const [busyRaw,setBusy]=React.useState('');
    const [chatRaw,setChat]=React.useState('');
    const [editing,setEditing]=React.useState('');
    const [draftRaw,setDraft]=React.useState('');
    const [pageMetaRaw,setPageMeta]=React.useState(null);
    const [refreshErrorRaw,setRefreshError]=React.useState('');
    const items=Array.isArray(itemsRaw)?itemsRaw:null;
    const busy=typeof busyRaw==='string'?busyRaw:'';
    const chat=typeof chatRaw==='string'?chatRaw:'';
    const draft=typeof draftRaw==='string'?draftRaw:'';
    const pageMeta=pageMetaRaw&&typeof pageMetaRaw==='object'&&!Array.isArray(pageMetaRaw)?pageMetaRaw:{total:items?.length??0,hasMore:false};
    const refreshError=typeof refreshErrorRaw==='string'?refreshErrorRaw:'';

    const chats=[];
    for(const peer of data?.peers??[]){
      if(peer.chatType==='group'&&!data?.dispatcher?.groupMemory?.enabled)continue;
      if(peer.chatId)chats.push({chatId:peer.chatId,name:peer.name??peer.chatId,chatType:peer.chatType});
    }

    const fetchPage=async(targetChat=chat,{offset=0,append=false,preserveOnError=false}={})=>{
      setRefreshError('');
      if(!append&&!preserveOnError)setError('');
      const selected=targetChat?chats.find(c=>c.chatId===targetChat):null;
      const values={op:'list',limit:100,offset};
      if(selected){values.chatType=selected.chatType;values.chatId=selected.chatId;}
      try{
        const res=await call('growth',{values});
        const nextItems=Array.isArray(res?.items)?res.items:[];
        const nextTotal=Number.isFinite(res?.total)?res.total:nextItems.length;
        const nextHasMore=typeof res?.hasMore==='boolean'?res.hasMore:(offset+nextItems.length<nextTotal);
        setItems(prev=>append&&Array.isArray(prev)?[...prev,...nextItems]:nextItems);
        setPageMeta({total:nextTotal,hasMore:nextHasMore});
      }catch(value){
        if(preserveOnError)setRefreshError(value.message);
        else{setError(value.message);if(!append)setItems([]);}
      }
    };
    React.useEffect(()=>{void fetchPage(chat,{offset:0,append:false});},[chat]);

    const act=async(op,values)=>{
      setBusy(op);setError('');setRefreshError('');
      try{await call('growth',{values:{op,...values}});}
      catch(value){setError(value.message);setBusy('');return false;}
      setBusy('');
      await fetchPage(chat,{offset:0,append:false,preserveOnError:true});
      return true;
    };
    const saveEdit=async item=>{
      setBusy('update');setError('');setRefreshError('');
      let updated=null;
      try{
        const res=await call('growth',{values:{op:'update',id:item.id,text:draft.trim()}});
        updated=res?.item??null;
      }catch(value){setError(value.message);setBusy('');return false;}
      setEditing('');setDraft('');setBusy('');
      if(updated)setItems(prev=>Array.isArray(prev)?prev.map(row=>row.id===item.id?updated:row):prev);
      await fetchPage(chat,{offset:0,append:false,preserveOnError:true});
      return true;
    };

    const stats=data?.memory?.growth??null;
    const stageText={stable:'稳定习惯',candidate:'初步印象',emotion:'此刻情绪',thread:'近期挂念',resolved:'已结项',muted:'已静默','needs-review':'待核对',archived:'已归档'};
    const stageTone={stable:'ok',candidate:'info',emotion:'gold',thread:'info',resolved:'idle',muted:'idle','needs-review':'warn',archived:'idle'};
    const kindText={fact:'事实',impression:'印象',habit:'习惯',emotion:'情绪',thread:'挂念',boundary:'边界'};
    const shown=items??[];
    const rows=shown.length===0
      ?h('p',{className:'yuyu-muted',role:'status',style:{margin:0}},items===null?'正在读取…':'还没有形成成长记事。')
      :h('ul',{className:'yuyu-list'},...shown.map(item=>h('li',{key:item.id},
          h('div',{className:'yuyu-row',style:{marginBottom:4}},
            h(Tag,{tone:stageTone[item.stage]??'idle'},stageText[item.stage]??item.stage),
            h(Tag,{tone:'ribbon'},kindText[item.kind]??item.kind),
            h('span',{style:{fontWeight:500}},item.text)),
          h('div',{className:'yuyu-quote-box'},
            h('div',null,'适用对象：',item.subject==='__self__'?'羽羽自己':item.subject,' · 原话：',item.quote),
            h('div',{style:{marginTop:2}},'判断依据：',item.basis,' · ',item.sourceKind,' · ',fmtTime(item.updatedAt),' · 出现 ',item.occurrences,' 次 · 来源消息：',item.eventId??'（无）')),
          item.reviewReason?h('div',{className:'yuyu-warn yuyu-banner',style:{marginTop:6,marginBottom:0}},h(Icon,{name:'alert',size:14}),item.reviewReason):null,
          editing===item.id
            ?h('div',{className:'yuyu-row',style:{marginTop:8}},
                h('input',{className:'yuyu-input',value:draft,onChange:e=>setDraft(e.target.value),maxLength:240,'aria-label':'修改成长记事',style:{flex:'1 1 240px'}}),
                h('button',{className:'yuyu-btn','data-size':'sm','data-primary':true,disabled:!!busy||draft.trim().length<4,onClick:()=>void saveEdit(item)},h(Icon,{name:'check',size:12}),busy==='update'?'正在保存…':(error?'重试保存':'保存')),
                h('button',{className:'yuyu-btn','data-size':'sm',disabled:busy==='update',onClick:()=>{setEditing('');setDraft('');setError('');}},'取消'))
            :h('div',{className:'yuyu-row',style:{marginTop:8}},
                h('button',{className:'yuyu-btn','data-size':'sm',disabled:!!busy,onClick:()=>{setEditing(item.id);setDraft(item.text);setError('');}},h(Icon,{name:'edit',size:12}),'修改'),
                item.stage==='archived'
                  ?h('button',{className:'yuyu-btn','data-size':'sm',disabled:!!busy,onClick:()=>act('restore',{id:item.id})},h(Icon,{name:'refresh',size:12}),'恢复')
                  :h('button',{className:'yuyu-btn','data-size':'sm',disabled:!!busy,onClick:()=>act('archive',{id:item.id})},h(Icon,{name:'archive',size:12}),'归档'),
                item.revision>1?h('button',{className:'yuyu-btn','data-size':'sm',disabled:!!busy,onClick:()=>act('rollback',{id:item.id,revision:item.revision-1})},h(Icon,{name:'reset',size:12}),'回退上一版'):null,
                h('button',{className:'yuyu-btn','data-size':'sm','data-tone':'danger',disabled:!!busy,onClick:()=>{if(globalThis.confirm?.('永久删除这条成长记事？'))act('remove',{id:item.id});}},h(Icon,{name:'trash',size:12}),'删除')))));

    const footer=shown.length>0&&(pageMeta.hasMore||pageMeta.total>shown.length)
      ?h('div',{className:'yuyu-row',style:{marginTop:10,justifyContent:'space-between'}},
          h('span',{className:'yuyu-muted'},'已显示 ',shown.length,' / ',pageMeta.total,' 条'),
          pageMeta.hasMore?h('button',{className:'yuyu-btn','data-size':'sm',disabled:!!busy,onClick:()=>void fetchPage(chat,{offset:shown.length,append:true,preserveOnError:true})},h(Icon,{name:'refresh',size:12}),'加载更多'):null)
      :null;

    const countText=stats?(stats.stages??[]).map(row=>(stageText[row.stage]??row.stage)+' '+row.count+' 条').join(' · '):'成长记事还没有开启。';

    return h('div',null,
      h(SelfGrowth,{enabled:data?.memoryEnabled===true&&data?.growthEnabled===true,data}),
      h(Card,{title:'她形成了什么',icon:'growth',
        right:chats.length>0?h('select',{className:'yuyu-input',value:chat,onChange:e=>{setEditing('');setDraft('');setItems(null);setPageMeta(null);setChat(e.target.value);},'aria-label':'筛选聊天'},
          h('option',{value:''},'全部已授权聊天'),
          ...chats.map(peer=>h('option',{key:peer.chatType+':'+peer.chatId,value:peer.chatId},peer.name+'（'+peer.chatType+'）'))):null},
        h('p',{style:{margin:'0 0 6px',fontSize:13}},'成长记事只记录有来源的变化：明确偏好和边界会立即生效；普通印象先是候选，反复出现才会变成稳定习惯。'),
        h('p',{className:'yuyu-muted',style:{margin:'0 0 10px'}},countText),
        error?h('div',{className:'yuyu-alert yuyu-banner',role:'alert'},h(Icon,{name:'alert',size:15}),error):null,
        refreshError?h('div',{className:'yuyu-warn yuyu-banner',role:'status',style:{justifyContent:'space-between'}},
          h('span',{className:'yuyu-row'},h(Icon,{name:'alert',size:15}),'已保存修改，但刷新列表失败：',refreshError),
          h('button',{type:'button',className:'yuyu-btn','data-size':'sm',onClick:()=>void fetchPage(chat,{offset:0,append:false,preserveOnError:true})},'刷新列表')):null,
        rows,footer),
      h(Card,{title:'怎么起作用',icon:'info'},
        h('p',{className:'yuyu-muted',style:{margin:'0 0 4px'}},'每条都带原话、时间、适用对象和形成依据。更正或忘记它依据的那条记忆后，这里会自动标成「待核对」并停止召回，等你确认后再恢复。'),
        h('p',{className:'yuyu-muted',style:{margin:0}},'她不会用成长记事改写姓名、主人身份或权限规则；私聊记事也不会出现在群里。')));
  };

  const Diary=({data,onOpenGallery})=>{
    const [dateRaw,setDate]=React.useState('');
    const [bookRaw,setBook]=React.useState('public');
    const [view,setView]=React.useState(null);
    const [time,setTime]=React.useState(null);
    const [busy,setBusy]=React.useState('');
    const [error,setError]=React.useState('');
    const [copied,setCopied]=React.useState(false);
    const [modeDraft,setModeDraft]=React.useState(null);
    const [loadError,setLoadError]=React.useState('');
    const [modelDraft,setModelDraft]=React.useState(null);
    const [copyPreview,setCopyPreview]=React.useState(null);
    const [flipping,setFlipping]=React.useState(false);
    const [calMonthRaw,setCalMonth]=React.useState('');
    const date=typeof dateRaw==='string'?dateRaw:'';
    const book=bookRaw==='private'?'private':'public';
    const request=(op,values={},signal)=>call('diary',{values:{op,...values}},signal);
    React.useEffect(()=>{
      const controller=new AbortController();
      const refresh=()=>request('view',{date:date||undefined},controller.signal).then(value=>{
        if(!controller.signal.aborted){setView(value);setLoadError('');}
      }).catch(value=>{if(!controller.signal.aborted){setView(null);setLoadError(value.message);}});
      refresh();
      const timer=setInterval(refresh,10000);
      return()=>{controller.abort();clearInterval(timer);};
    },[date]);
    const current=view?.books?.find(item=>item.book===book);
    const otherBook=view?.books?.find(item=>item.book!==book);
    const effectiveTime=time??view?.time??'00:05';
    const effectiveMode=modeDraft??view?.mode??'after-midnight';
    const savedModelConfig=view?.modelConfig?.mode==='custom'&&view.modelConfig.provider&&view.modelConfig.model?view.modelConfig:{mode:'auto'};
    const savedModelKey=savedModelConfig.mode==='custom'?routeKey(savedModelConfig.provider,savedModelConfig.model):'auto';
    const effectiveModelVal=modelDraft??savedModelKey;
    const listedModels=Array.isArray(view?.availableModels)?view.availableModels:[];
    const canWriteBoth=Boolean(current&&otherBook&&current.status!=='ready'&&otherBook.status!=='ready'&&current.status!=='writing'&&otherBook.status!=='writing');
    const eveningAfterMidnightWarn=effectiveMode==='after-midnight'&&effectiveTime>='18:00';

    const activeDate=date||view?.date||'';
    const calendarEntries=Array.isArray(view?.calendar)?view.calendar:[];
    const calMap=new Map(calendarEntries.map(e=>[e.date,e]));
    const readyDates=calendarEntries.filter(e=>e.publicStatus==='ready'||e.privateStatus==='ready').map(e=>e.date).sort();
    const curMonthStr=(typeof calMonthRaw==='string'&&/^\d{4}-\d{2}$/.test(calMonthRaw))?calMonthRaw:(activeDate?activeDate.slice(0,7):'');

    const triggerFlip=()=>{
      setFlipping(true);
      setTimeout(()=>setFlipping(false),160);
    };
    const pickDate=nextDate=>{
      if(!nextDate||nextDate===activeDate)return;
      triggerFlip();
      setCopied(false);setCopyPreview(null);setError('');setView(null);setDate(nextDate);
      if(nextDate.length>=7)setCalMonth(nextDate.slice(0,7));
    };
    const shiftMonth=delta=>{
      if(!curMonthStr)return;
      const [y,m]=curMonthStr.split('-').map(Number);
      const d=new Date(Date.UTC(y,m-1+delta,1));
      setCalMonth(`${d.getUTCFullYear()}-${String(d.getUTCMonth()+1).padStart(2,'0')}`);
    };
    const renderCalendar=()=>{
      if(!curMonthStr)return null;
      const [y,m]=curMonthStr.split('-').map(Number);
      const firstDow=(new Date(Date.UTC(y,m-1,1)).getUTCDay()+6)%7;
      const daysInMonth=new Date(Date.UTC(y,m,0)).getUTCDate();
      const cells=[];
      for(let i=0;i<firstDow;i++)cells.push(h('span',{key:'b'+i}));
      for(let day=1;day<=daysInMonth;day++){
        const ds=`${curMonthStr}-${String(day).padStart(2,'0')}`;
        const info=calMap.get(ds);
        const pubOk=info?.publicStatus==='ready';
        const prvOk=info?.privateStatus==='ready';
        const hasRetry=info?.publicStatus==='retry'||info?.privateStatus==='retry'||info?.publicStatus==='hidden'||info?.privateStatus==='hidden';
        const disabled=Boolean(view?.latest&&ds>view.latest);
        const statusNote=[pubOk?'公开本已就绪':null,prvOk?'私密本已就绪':null,hasRetry?'待补写':null].filter(Boolean).join(' · ');
        cells.push(h('button',{key:ds,type:'button',className:'yuyu-cal-day','data-has':(pubOk||prvOk)?'true':'false',
          title:statusNote?`${ds}（${statusNote}）`:ds,'aria-label':ds,
          'aria-pressed':ds===activeDate,disabled:disabled||!!busy,onClick:()=>pickDate(ds)},
          h('span',null,day),
          h('span',{className:'yuyu-cal-dots'},
            pubOk?h('span',{className:'yuyu-cal-dot',style:{background:ds===activeDate?'#F1DCF5':'var(--yuyu-wisteria)'}}):null,
            prvOk?h('span',{className:'yuyu-cal-dot',style:{background:ds===activeDate?'#FFD0E4':'var(--yuyu-berry)'}}):null,
            hasRetry?h('span',{className:'yuyu-cal-dot',style:{background:'var(--yuyu-warn)'}}):null)));
      }
      return h('div',{className:'yuyu-cal-card'},
        h('div',{className:'yuyu-cal-head'},
          h('button',{type:'button',className:'yuyu-btn','data-size':'sm',onClick:()=>shiftMonth(-1),'aria-label':'上个月'},'‹'),
          h('span',null,`${y} 年 ${m} 月`),
          h('button',{type:'button',className:'yuyu-btn','data-size':'sm',onClick:()=>shiftMonth(1),'aria-label':'下个月'},'›')),
        h('div',{className:'yuyu-cal-week'},...['一','二','三','四','五','六','日'].map(w=>h('span',{key:w},w))),
        h('div',{className:'yuyu-cal-grid'},...cells),
        h('div',{className:'yuyu-row',style:{marginTop:10,paddingTop:8,borderTop:'1px solid var(--yuyu-stroke)',fontSize:11,color:'var(--yuyu-ink-2)'}},
          h('span',{className:'yuyu-row',style:{gap:4}},h('span',{className:'yuyu-cal-dot',style:{background:'var(--yuyu-wisteria)'}}),'公开本'),
          h('span',{className:'yuyu-row',style:{gap:4}},h('span',{className:'yuyu-cal-dot',style:{background:'var(--yuyu-berry)'}}),'私密本'),
          h('span',{className:'yuyu-row',style:{gap:4}},h('span',{className:'yuyu-cal-dot',style:{background:'var(--yuyu-warn)'}}),'待补写')),
        h('div',{style:{marginTop:10}},
          h('input',{type:'date',className:'yuyu-input','aria-label':'日记日期',value:activeDate,max:view?.latest,disabled:!!busy,style:{width:'100%'},
            onChange:e=>pickDate(e.target.value)})));
    };

    const act=async(op,overrideValues={})=>{
      setBusy(op);setError('');setCopied(false);
      try{
        if(op==='time'){
          const next=await request('time',{time:effectiveTime,mode:effectiveMode});
          setTime(null);setModeDraft(null);
          if(next?.date===view?.date||!date)setView(next);
          else setView(await request('view',{date:date||undefined}));
          return;
        }
        if(op==='model'){
          const selected=effectiveModelVal;
          const parsed=parseRouteKey(selected);
          const payload=selected==='auto'||!parsed.provider||parsed.model==='auto'?{mode:'auto'}:{mode:'custom',provider:parsed.provider,model:parsed.model};
          const next=await request('model',payload);
          setModelDraft(null);
          if(next?.date===view?.date||!date)setView(next);
          else setView(await request('view',{date:date||undefined}));
          return;
        }
        if(op==='copy'){
          const latest=await request('view',{date:view.date});
          setView(latest);
          const item=latest.books.find(entry=>entry.book==='public');
          if(item?.status!=='ready')throw new Error('这篇公开日记当前不可复制');
          setCopyPreview({date:latest.date||view.date,title:item.title||'',body:item.body||''});
          return;
        }
        if(op==='copyConfirm'){
          const latest=await request('view',{date:copyPreview?.date??view.date});
          setView(latest);
          const item=latest.books.find(entry=>entry.book==='public');
          if(item?.status!=='ready')throw new Error('这篇公开日记当前不可复制');
          const latestDate=latest.date||view.date;
          const nextTitle=item.title||'',nextBody=item.body||'';
          if(!copyPreview||copyPreview.date!==latestDate||(copyPreview.title||'')!==nextTitle||(copyPreview.body||'')!==nextBody){
            setCopyPreview({date:latestDate,title:nextTitle,body:nextBody});
            setError('公开本内容刚刚已更新，请重新核对上方预览后再确认复制');
            return;
          }
          await navigator.clipboard.writeText([latestDate,item.title,item.body].join('\n\n'));
          setCopyPreview(null);setCopied(true);
          return;
        }
        const targetDate=overrideValues.date??view.date;
        const targetBook=overrideValues.book??book;
        const force=op==='rewrite'||overrideValues.force===true;
        if(overrideValues.date&&overrideValues.date!==date)setDate(overrideValues.date);
        if((targetBook==='public'||targetBook==='private')&&targetBook!==book)setBook(targetBook);
        const updated=await request('write',{date:targetDate,book:targetBook,force});
        setView(updated?.date===targetDate?updated:await request('view',{date:targetDate||undefined}));
      }catch(value){setError(value.message);}
      finally{setBusy('');}
    };

    const state={pending:'待写',writing:'正在写',retry:'暂未写成，稍后自动重试',empty:'这一天没有日记',hidden:'来源有变化，可以补写'};
    const shownError=error||loadError;
    const readyIdx=readyDates.indexOf(activeDate);

    return h('div',null,
      h('div',{className:'yuyu-diary-banner','data-book':book,onClick:()=>onOpenGallery?.(book==='private'?'moon':'diary'),title:'点击查看高清原画'},
        h('img',{className:'yuyu-db-pub',src:assetUrl(data,'diary'),alt:'午后窗边写手帐',onError:assetOnError('diary')}),
        h('img',{className:'yuyu-db-prv',src:assetUrl(data,'moon'),alt:'满月白花海',onError:assetOnError('moon')}),
        h('div',{className:'yuyu-diary-banner-ov'},
          h('h2',{className:'yuyu-diary-banner-title'},book==='private'?'满月白花海 · 私密本夜话':'午后窗边的手帐本 · 公开本'),
          h('span',{className:'yuyu-muted'},book==='private'?'含主人私聊与全部允许来源，仅供本机翻阅':(hasCoopanionExt(data)?'桌宠与公开群聊记事 · 切换「私密本」进入满月夜话画幅':'公开群聊与日常记事 · 切换「私密本」进入满月夜话画幅')))),
      h('div',{className:curMonthStr?'yuyu-diary-layout':undefined},
        renderCalendar(),
        h('div',null,
          h(Card,{title:`${botNameOf(data)}的日记`,icon:'diary',
            right:h('div',{className:'yuyu-row'},
              !curMonthStr?h('input',{type:'date',className:'yuyu-input','aria-label':'日记日期',value:activeDate,max:view?.latest,disabled:!!busy,onChange:e=>pickDate(e.target.value)}):null,
              readyDates.length>1?h('button',{type:'button',className:'yuyu-btn','data-size':'sm',disabled:!!busy||readyIdx<=0,onClick:()=>{if(readyIdx>0)pickDate(readyDates[readyIdx-1]);}},'← 上一篇'):null,
              readyDates.length>1?h('button',{type:'button',className:'yuyu-btn','data-size':'sm',disabled:!!busy||readyIdx<0||readyIdx>=readyDates.length-1,onClick:()=>{if(readyIdx>=0&&readyIdx<readyDates.length-1)pickDate(readyDates[readyIdx+1]);}},'下一篇 →'):null,
              h('div',{className:'yuyu-seg',role:'group','aria-label':'日记版本'},
                ...['public','private'].map(value=>h('button',{key:value,className:'yuyu-seg-btn',type:'button','aria-pressed':book===value,disabled:!!busy,
                  onClick:()=>{if(book!==value)triggerFlip();setBook(value);setCopyPreview(null);setError('');setCopied(false);}},value==='public'?'公开本':'私密本'))))},
            h('div',{className:'yuyu-diary-stage'},
              current?.status==='ready'
                ?h('article',{className:'yuyu-paper','data-book':book,'data-flip':flipping?'true':'false'},
                    h('div',{className:'yuyu-row',style:{justifyContent:'space-between'}},
                      h(Tag,{tone:book==='private'?'gold':'info'},`${activeDate||'最近'} · ${book==='private'?'私密本':'公开本'}`),
                      current.updatedAt?h('span',{className:'yuyu-muted'},fmtTime(current.updatedAt)):null),
                    h('h3',null,current.title),
                    h('p',null,current.body),
                    h('span',{className:'yuyu-diary-wm','aria-hidden':'true'},h(Icon,{name:'whale',size:58})))
                :current?.status==='retry'
                  ?h('div',{className:'yuyu-warn yuyu-banner',role:'status',style:{margin:'10px 0'}},
                      h(Icon,{name:'alert',size:15}),
                      h('div',null,
                        h('div',null,current.autoRetryPaused?'自动重试已暂停，可直接手动补写或检查模型配置':state.retry,current.errorCode?'（'+current.errorCode+'）':''),
                        current.errorDetail?h('div',{className:'yuyu-muted',style:{marginTop:3,color:'inherit',opacity:.9}},current.errorDetail):null))
                  :current?.status==='empty'&&current?.recheckAt
                    ?h('p',{className:'yuyu-muted',role:'status',style:{margin:'10px 0'}},'当前暂无足够素材，已记为暂时空缺；到计划时间（',fmtTime(current.recheckAt),'）后会自动再检查一次。')
                    :h('p',{className:'yuyu-muted',role:'status',style:{margin:'10px 0'}},state[current?.status]??'正在读取日记…')),
            shownError?h('div',{className:'yuyu-alert yuyu-banner',role:'alert'},h(Icon,{name:'alert',size:15}),shownError):null,
            h('div',{className:'yuyu-row'},
              current?.status==='ready'&&book==='public'?h('button',{className:'yuyu-btn','data-primary':true,disabled:!!busy,onClick:()=>act('copy')},h(Icon,{name:copied?'check':'copy',size:14}),copied?'已复制':'复制公开本'):null,
              current?.status==='ready'?h('button',{className:'yuyu-btn',disabled:!!busy,onClick:()=>act('rewrite')},h(Icon,{name:'refresh',size:14}),busy==='rewrite'?'正在重写…':'重新生成'):null,
              current&&current.status!=='ready'&&current.status!=='writing'?h('button',{className:'yuyu-btn','data-primary':true,disabled:!!busy,onClick:()=>act('write')},h(Icon,{name:'edit',size:14}),busy==='write'?'正在写…':'补写这一本'):null,
              canWriteBoth?h('button',{className:'yuyu-btn',disabled:!!busy,onClick:()=>act('writeBoth',{book:'both'})},h(Icon,{name:'edit',size:14}),busy==='writeBoth'?'正在补写两本…':'一键补写两本'):null),
            copyPreview&&book==='public'?h('div',{className:'yuyu-subcard',role:'region','aria-label':'复制前预览确认',style:{marginTop:10}},
              h('div',{className:'yuyu-subcard-head'},
                h('p',{className:'yuyu-subcard-title'},'复制公开本预览确认'),
                h('span',{className:'yuyu-muted'},copyPreview.date)),
              h('pre',{style:{margin:'0 0 8px',whiteSpace:'pre-wrap',fontFamily:'inherit',fontSize:12.5,lineHeight:1.6}},[copyPreview.date,copyPreview.title,copyPreview.body].join('\n\n')),
              h('p',{className:'yuyu-muted',style:{margin:'0 0 8px'}},'公开本不含自动脱敏，请核对上方文本后再确认写入剪贴板。'),
              h('div',{className:'yuyu-row'},
                h('button',{type:'button',className:'yuyu-btn','data-primary':true,'data-size':'sm',disabled:!!busy,onClick:()=>act('copyConfirm')},h(Icon,{name:'check',size:13}),busy==='copyConfirm'?'复制中…':'确认复制'),
                h('button',{type:'button',className:'yuyu-btn','data-size':'sm',disabled:!!busy,onClick:()=>setCopyPreview(null)},'取消'))):null,
            h('p',{className:'yuyu-muted',style:{margin:'8px 0 0'}},book==='public'
              ?'公开本使用'+(hasCoopanionExt(data)?'桌宠与公开群聊':'公开群聊与日常')+'原始记忆，不再自动脱敏（仅过滤密码口令与明确不记入日记的话）；点「复制公开本」分享前请先预览确认。'
              :'私密本使用全部允许来源的原始记忆（含敏感记忆与主人私聊，仅过滤密码口令与明确不记入日记的话），仅供本机翻阅。'),
            view?.retryableDates?.length?h('div',{style:{marginTop:14}},
              h('p',{className:'yuyu-muted',style:{margin:'0 0 6px'}},'最近待补写 / 重试记录：'),
              h('ul',{className:'yuyu-list'},...view.retryableDates.map((entry,idx)=>h('li',{key:idx,style:{display:'flex',alignItems:'center',justifyContent:'space-between',gap:8,flexWrap:'wrap'}},
                h('div',{style:{minWidth:0,flex:'1 1 260px'}},
                  h('div',null,entry.date,' · ',entry.book==='public'?'公开本':'私密本',' · ',
                    entry.autoRetryPaused?'已暂停自动重试':(state[entry.status]??entry.status),
                    entry.errorCode?'（'+entry.errorCode+'）':''),
                  entry.errorDetail?h('div',{className:'yuyu-muted',title:entry.errorDetail,style:{marginTop:2,overflowWrap:'anywhere'}},entry.errorDetail):null),
                h('button',{className:'yuyu-btn','data-size':'sm',disabled:!!busy,onClick:()=>void act('write',{date:entry.date,book:entry.book})},h(Icon,{name:'edit',size:12}),'补写'))))):null),
          h('details',{className:'yuyu-disclosure'},
            h('summary',null,
              h('span',{className:'yuyu-row'},h(Icon,{name:'settings',size:14}),'写作时间与日记模型路由设置（每日写作时间 / 模型锁定）'),
              h(Icon,{name:'chevron',size:14,className:'yuyu-disclosure-chev'})),
            h('div',{className:'yuyu-disclosure-body'},
              h('div',{className:'yuyu-subcard'},
                h('div',{className:'yuyu-subcard-head'},h('span',{className:'yuyu-subcard-title'},h(Icon,{name:'clock',size:14}),'每日写作时间')),
                h('p',{className:'yuyu-muted',style:{margin:'0 0 10px'}},'按北京时间触发。会自动检查并补写最近 7 天遗漏的日期（当晚模式还会包含今天）。'),
                h('form',{className:'yuyu-row',onSubmit:e=>{e.preventDefault();void act('time');}},
                  h('select',{className:'yuyu-input','aria-label':'写作时机',value:effectiveMode,disabled:!view||!!busy,onChange:e=>setModeDraft(e.target.value)},
                    h('option',{value:'after-midnight'},'凌晨写昨天（刚结束的一天）'),
                    h('option',{value:'same-day'},'当晚写当天（睡前总结今天）')),
                  h('input',{type:'time',className:'yuyu-input','aria-label':'每日写作时间',value:effectiveTime,disabled:!view||!!busy,onChange:e=>setTime(e.target.value)}),
                  h('button',{type:'submit',className:'yuyu-btn','data-primary':true,disabled:!view||!!busy||(effectiveTime===(view?.time??'00:05')&&effectiveMode===(view?.mode??'after-midnight'))},h(Icon,{name:'check',size:14}),'保存设置')),
                eveningAfterMidnightWarn?h('div',{className:'yuyu-warn yuyu-banner',style:{marginTop:10,marginBottom:0}},
                  h(Icon,{name:'alert',size:15}),'当前为「凌晨写昨天」模式：把时间设在 ',effectiveTime,' 会等到次日晚上才补写前一天。若想每天睡前总结当天，请改选「当晚写当天」；若想过零点立即写，请设为 00:05。'):null),
              h('div',{className:'yuyu-subcard'},
                h('div',{className:'yuyu-subcard-head'},h('span',{className:'yuyu-subcard-title'},h(Icon,{name:'core',size:14}),'日记模型路由')),
                h('p',{className:'yuyu-muted',style:{margin:'0 0 10px'}},'可为日记与补写单独指定模型：自动模式下若主路线网络受阻会按备用顺序回退；指定具体模型时则严格锁定该模型路线，不自动切换至其他或付费模型。Google / Google-Free 会自动通过本机系统代理访问。'),
                h('form',{className:'yuyu-row',onSubmit:e=>{e.preventDefault();void act('model');}},
                  (()=>{
                    const parsed=parseRouteKey(effectiveModelVal);
                    const groups=new Map();
                    const listedSet=new Set();
                    for(const item of listedModels){
                      if(!item?.provider||!item?.model)continue;
                      const k=routeKey(item.provider,item.model);
                      listedSet.add(k);
                      if(!groups.has(item.provider))groups.set(item.provider,[]);
                      groups.get(item.provider).push(item.model);
                    }
                    const needsFallback=effectiveModelVal!=='auto'&&!listedSet.has(effectiveModelVal)&&parsed.provider&&parsed.model!=='auto';
                    return h('select',{className:'yuyu-input','aria-label':'日记模型选择',value:effectiveModelVal,style:{minWidth:240,maxWidth:'100%'},
                      disabled:!view||!!busy,onChange:e=>setModelDraft(e.target.value)},
                      h('option',{value:'auto'},'自动（优先最近会话 / 默认模型）'),
                      needsFallback?h('option',{value:effectiveModelVal},'当前已保存：'+parsed.provider+' / '+parsed.model):null,
                      ...[...groups.entries()].map(([provider,models])=>h('optgroup',{key:provider,label:provider},
                        ...models.map(model=>h('option',{key:provider+'::'+model,value:routeKey(provider,model)},provider+' / '+model)))));
                  })(),
                  h('button',{type:'submit',className:'yuyu-btn','data-primary':true,disabled:!view||!!busy||effectiveModelVal===savedModelKey},
                    h(Icon,{name:'check',size:14}),busy==='model'?'保存中…':'保存模型')),
                view?.effectiveRoute?.provider&&view?.effectiveRoute?.model
                  ?h('p',{className:'yuyu-muted',style:{margin:'8px 0 0'}},'当前首选路线：',view.effectiveRoute.provider,' / ',view.effectiveRoute.model,savedModelConfig.mode==='custom'?'（已严格锁定，不自动回退其他模型）':'')
                  :h('p',{className:'yuyu-muted',style:{margin:'8px 0 0'}},'当前为自动路线，将按最近会话、默认模型及备用文本模型顺序尝试。')))))));
  };

  const PERSONA_SCENE_LABELS={
    'wechat-private':'微信私聊',
    'wechat-group':'微信群聊',
    'desktop-private':'桌宠私聊',
    'work-private':'工作模式',
  };
  const DEFAULT_TRIAL_PRESETS=[
    {id:'owner-daily',scene:'wechat-private',label:'主人日常闲聊',input:'今天散步看到一只很像面包的小狗。'},
    {id:'group-banter',scene:'wechat-group',label:'群聊调侃接话',input:'谁又把周一偷偷加长了？'},
    {id:'owner-low',scene:'wechat-private',label:'主人低落倾诉',input:'今天没做好，心里有点难过。'},
    {id:'desktop-chat',scene:'desktop-private',label:'桌宠气泡互动',input:'来陪我休息一小会儿吧。'},
    {id:'work-assist',scene:'work-private',label:'工作模式协作',input:'帮我列三步检查发布包的办法。'},
    {id:'bili-public',scene:'wechat-group',label:'B 站公开评论互动',input:'这期视频的转场是怎么想出来的？'},
  ];

  const PANEL_ASSET_GROUPS=[
    {
      title:'头像与 5 套情绪立绘',
      slots:[
        ['avatar','avatar','面板头像','用于侧栏与人物展示'],
        ['happy','happy','开心立绘','日常好心情 / 欢迎态'],
        ['proud','proud','得意立绘','自信吐槽 / 得意态'],
        ['shy','shy','害羞立绘','被夸 / 别扭态'],
        ['sleepy','sleepy','犯困立绘','低功耗挂机 / 深夜态'],
        ['pout','pout','傲娇立绘','嘴硬 / 闹别扭态'],
      ],
    },
    {
      title:'4 张场景插画',
      slots:[
        ['sheet','sheet','设定三视图','设定画廊主图'],
        ['diary','diary','公开日记横幅','午后手帐公开本插画'],
        ['moon','moon','深夜与私密横幅','低功耗与私密日记插画'],
        ['memory-jars','memoryJars','记忆星砂瓶','记忆页右侧明信片插画'],
      ],
    },
  ];

  const PanelAssetsCard=({data,onRefresh})=>{
    const [assetsState,setAssetsState]=React.useState(null);
    const [busySlot,setBusySlot]=React.useState('');
    const [notice,setNotice]=React.useState('');
    const [err,setErr]=React.useState('');

    const items=Array.isArray(assetsState?.items)?assetsState.items:(Array.isArray(data?.panelAssets?.items)?data.panelAssets.items:[]);
    const bySlot=new Map(items.map(it=>[it.slot,it]));
    const customCount=items.filter(it=>it.customized).length;

    const uploadAsset=async(slot,file)=>{
      if(!file)return;
      setBusySlot(slot);setErr('');setNotice('');
      try{
        if(file.size>8*1024*1024)throw new Error('图片大小不能超过 8 MiB');
        if(typeof createImageBitmap==='function'){
          try{
            const bmp=await createImageBitmap(file);
            bmp?.close?.();
          }catch{
            throw new Error('图片文件已损坏或无法解码，请更换有效的 PNG / JPG / WebP / GIF 图片');
          }
        }
        const res=await fetch('/api/yuyu/asset-upload',{
          method:'POST',
          headers:{
            'content-type':'application/octet-stream',
            'x-yuyu-management':'1',
            'x-yuyu-asset-slot':slot,
          },
          body:file,
        });
        const value=await res.json();
        if(!res.ok||value?.ok===false)throw new Error(value?.error||'上传图片失败');
        setAssetsState(value);
        try{window?.dispatchEvent?.(new CustomEvent('yuyu-panel-assets-updated',{detail:value}));}catch{}
        const slotLabel=PANEL_ASSET_GROUPS.flatMap(g=>g.slots).find(s=>s[0]===slot)?.[2]??slot;
        setNotice(`已替换「${slotLabel}」图片，立即生效（无需重启 DSH）。`);
        await onRefresh?.();
      }catch(e){
        setErr(e?.message||'上传图片失败');
      }finally{
        setBusySlot('');
      }
    };

    const resetAsset=async slot=>{
      if(!slot&&typeof window!=='undefined'&&typeof window.confirm==='function'){
        if(!window.confirm(`确定要将全部 ${customCount} 张自定义立绘/插画恢复为内置默认图片吗？（此操作不可撤销）`))return;
      }
      setBusySlot(slot||'__all__');setErr('');setNotice('');
      try{
        const res=await call('panelAssets',{values:slot?{op:'reset',slot}:{op:'resetAll'}});
        setAssetsState(res);
        try{window?.dispatchEvent?.(new CustomEvent('yuyu-panel-assets-updated',{detail:res}));}catch{}
        const slotLabel=slot?(PANEL_ASSET_GROUPS.flatMap(g=>g.slots).find(s=>s[0]===slot)?.[2]??slot):'';
        setNotice(slot?`已恢复「${slotLabel}」为默认图片。`:'已全部恢复为默认图片。');
        await onRefresh?.();
      }catch(e){
        setErr(e?.message||'恢复默认图片失败');
      }finally{
        setBusySlot('');
      }
    };

    return h(Card,{title:'立绘与面板插画自定义（支持 PNG / JPG / WebP / GIF）',icon:'image',
      right:h('div',{className:'yuyu-row'},
        h(Tag,{tone:customCount>0?'ok':'idle'},customCount>0?`已自定义 ${customCount} / 10`:'全部默认'),
        customCount>0?h('button',{type:'button',className:'yuyu-btn','data-size':'sm',disabled:!!busySlot,onClick:()=>void resetAsset(null)},
          h(Icon,{name:'reset',size:12}),busySlot==='__all__'?'恢复中…':'全部恢复默认'):null)},
      h('p',{className:'yuyu-muted',style:{margin:'0 0 10px'}},
        '自定义图片保存在本机 ~/.dsh/yuyu-v3/assets/ 目录（单张 ≤ 8 MiB），升级插件不会丢失，替换后立即刷新全站立绘与插画。'),
      notice?h('div',{className:'yuyu-banner',role:'status',style:{margin:'0 0 10px',background:'rgba(56,142,108,0.1)',borderColor:'rgba(56,142,108,0.35)'}},
        h(Icon,{name:'check',size:14}),h('span',null,notice)):null,
      err?h('div',{className:'yuyu-alert yuyu-banner',role:'alert',style:{margin:'0 0 10px'}},
        h(Icon,{name:'alert',size:14}),h('span',null,err)):null,
      ...PANEL_ASSET_GROUPS.map(group=>h('div',{key:group.title,style:{marginBottom:12}},
        h('div',{style:{fontSize:12.5,fontWeight:600,marginBottom:8,color:'var(--yuyu-plum)'}},group.title),
        h('div',{style:{display:'grid',gridTemplateColumns:'repeat(auto-fill,minmax(175px,1fr))',gap:10}},
          ...group.slots.map(([slot,urlKey,label,hint])=>{
            const info=bySlot.get(slot);
            const src=info?.url??assetUrl(data,urlKey);
            const isCustom=info?.customized===true;
            const isBusy=busySlot===slot||busySlot==='__all__';
            return h('div',{key:slot,className:'yuyu-subcard',style:{display:'flex',flexDirection:'column',gap:6,padding:10}},
              h('div',{style:{height:96,borderRadius:8,overflow:'hidden',background:'rgba(0,0,0,0.04)',display:'flex',alignItems:'center',justifyContent:'center'}},
                h('img',{src,alt:label,onError:assetOnError(urlKey),style:{maxWidth:'100%',maxHeight:'100%',objectFit:'contain'}})),
              h('div',{className:'yuyu-row',style:{justifyContent:'space-between',gap:4}},
                h('strong',{style:{fontSize:12.5}},label),
                h(Tag,{tone:isCustom?'ok':'idle'},isCustom?'自定义':'默认')),
              h('div',{className:'yuyu-muted',style:{fontSize:11}},hint),
              h('div',{className:'yuyu-row',style:{gap:6,marginTop:'auto'}},
                h('label',{className:'yuyu-btn','data-size':'sm',style:{cursor:isBusy?'wait':'pointer',flex:'1 1 auto',justifyContent:'center'}},
                  h(Icon,{name:'download',size:12}),isBusy?'处理中…':'替换图片',
                  h('input',{type:'file',accept:'image/png,image/jpeg,image/webp,image/gif',style:{display:'none'},disabled:!!busySlot,
                    onChange:e=>{const f=e.target.files?.[0];e.target.value='';void uploadAsset(slot,f);}})),
                isCustom?h('button',{type:'button',className:'yuyu-btn','data-size':'sm',disabled:!!busySlot,onClick:()=>void resetAsset(slot),title:'恢复默认图片'},
                  h(Icon,{name:'reset',size:12}),'还原'):null));
          })))));
  };

  const PersonaStudio=({data,onRefresh})=>{
    const [loaded,setLoaded]=React.useState(null);
    const [draft,setDraft]=React.useState(null);
    const [styleText,setStyleText]=React.useState('{}');
    const [activeField,setActiveField]=React.useState('core');
    const [saveNote,setSaveNote]=React.useState('');
    const [saveLabel,setSaveLabel]=React.useState('');
    const [snapshotLabel,setSnapshotLabel]=React.useState('');
    const [snapshotNote,setSnapshotNote]=React.useState('');
    const [previewScene,setPreviewScene]=React.useState('wechat-private');
    const [previewMode,setPreviewMode]=React.useState('full');
    const [previewRes,setPreviewRes]=React.useState(null);
    const [trialPresetId,setTrialPresetId]=React.useState('owner-daily');
    const [trialInput,setTrialInput]=React.useState(DEFAULT_TRIAL_PRESETS[0].input);
    const [trialModelKey,setTrialModelKey]=React.useState('auto');
    const [trialModels,setTrialModels]=React.useState([]);
    const [trialRes,setTrialRes]=React.useState(null);
    const [busy,setBusy]=React.useState('');
    const [notice,setNotice]=React.useState('');
    const [error,setError]=React.useState('');
    const [conflictRev,setConflictRev]=React.useState('');
    const loadSeq=React.useRef(0);
    const mountedRef=React.useRef(true);
    const abortRef=React.useRef(null);
    const dirtyRef=React.useRef(false);

    const utf8Bytes=str=>{
      try{if(typeof TextEncoder!=='undefined')return new TextEncoder().encode(String(str??'')).length;}catch{}
      return String(str??'').length*3;
    };

    const nextSignal=()=>{
      try{abortRef.current?.abort();}catch{}
      const controller=new AbortController();
      abortRef.current=controller;
      return controller.signal;
    };

    const syncFromLoaded=(res,{keepDraft=false}={})=>{
      setLoaded(res);
      if(!keepDraft&&res?.materials){
        setDraft({
          core:res.materials.core??'',
          tone:res.materials.tone??'',
          style:res.materials.style??{},
          scenes:{...(res.materials.scenes??{})},
        });
        setStyleText(JSON.stringify(res.materials.style??{},null,2));
      }
    };

    const loadAll=async({keepDraft=false,silentError=false}={})=>{
      const seq=++loadSeq.current;
      const signal=nextSignal();
      setBusy('load');if(!silentError)setError('');
      try{
        const [res,models]=await Promise.all([
          call('persona',{values:{op:'load'}},signal),
          call('models',null,signal).catch(()=>null),
        ]);
        if(!mountedRef.current||seq!==loadSeq.current||signal.aborted)return;
        syncFromLoaded(res,{keepDraft});
        setConflictRev('');
        if(Array.isArray(models?.providers)){
          const flat=[];
          for(const p of models.providers){
            for(const m of p.models??[])flat.push({provider:p.id,model:m.id});
          }
          setTrialModels(flat);
        }
      }catch(err){
        if(!mountedRef.current||seq!==loadSeq.current||signal.aborted)return;
        if(!silentError)setError(err.message);
      }finally{
        if(mountedRef.current&&seq===loadSeq.current)setBusy('');
      }
    };

    React.useEffect(()=>{
      mountedRef.current=true;
      void loadAll();
      return()=>{
        mountedRef.current=false;
        loadSeq.current++;
        try{abortRef.current?.abort();}catch{}
        abortRef.current=null;
      };
    },[]);

    const presets=Array.isArray(loaded?.trialPresets)&&loaded.trialPresets.length?loaded.trialPresets:DEFAULT_TRIAL_PRESETS;
    const versions=Array.isArray(loaded?.versions)?loaded.versions:[];
    const currentMaterials=loaded?.materials??null;

    const parseStyleDraft=()=>{
      try{
        const parsed=JSON.parse(styleText||'{}');
        if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))return{ok:false,error:'风格配置必须是 JSON 对象'};
        return{ok:true,value:parsed};
      }catch{
        return{ok:false,error:'style.json 格式有误，请检查 JSON 语法'};
      }
    };

    const buildDraftPayload=()=>{
      if(!draft)return{ok:false,error:'尚未载入人设内容'};
      const styleParsed=parseStyleDraft();
      if(!styleParsed.ok)return styleParsed;
      return{
        ok:true,
        value:{
          core:draft.core??'',
          tone:draft.tone??'',
          style:styleParsed.value,
          scenes:{
            'wechat-private':draft.scenes?.['wechat-private']??'',
            'wechat-group':draft.scenes?.['wechat-group']??'',
            'desktop-private':draft.scenes?.['desktop-private']??'',
            'work-private':draft.scenes?.['work-private']??'',
          },
        },
      };
    };

    const dirty=Boolean(currentMaterials&&draft&&(
      draft.core!==(currentMaterials.core??'')||
      draft.tone!==(currentMaterials.tone??'')||
      styleText.trim()!==JSON.stringify(currentMaterials.style??{},null,2).trim()||
      Object.keys(PERSONA_SCENE_LABELS).some(k=>(draft.scenes?.[k]??'')!==(currentMaterials.scenes?.[k]??''))
    ));
    dirtyRef.current=dirty;

    const estimatedPayloadBytes=draft?utf8Bytes(JSON.stringify({
      op:'save',
      expectedEditRevision:loaded?.editRevision??'',
      core:draft.core??'',
      tone:draft.tone??'',
      style:parseStyleDraft().ok?parseStyleDraft().value:{},
      scenes:{
        'wechat-private':draft.scenes?.['wechat-private']??'',
        'wechat-group':draft.scenes?.['wechat-group']??'',
        'desktop-private':draft.scenes?.['desktop-private']??'',
        'work-private':draft.scenes?.['work-private']??'',
      },
      note:saveNote.trim(),
      label:saveLabel.trim(),
    })):0;
    const payloadOverLimit=estimatedPayloadBytes>65536;

    const handleConflictError=(err,actionLabel)=>{
      if(err.status===409||err.code==='persona.revision-conflict'){
        setConflictRev(err.currentEditRevision||'updated');
        setError(`检测到人设已在别处更新（${actionLabel}被安全拦截），已完整保留你的编辑草稿。可选择「同步最新修订号（保留草稿）」后再覆盖发布，或「放弃草稿载入新版」。`);
        return true;
      }
      setError(err.message);
      return false;
    };

    const saveRelease=async e=>{
      e?.preventDefault?.();
      const built=buildDraftPayload();
      if(!built.ok){setError(built.error);return;}
      if(payloadOverLimit){
        setError(`当前整包体积约 ${(estimatedPayloadBytes/1024).toFixed(1)} KiB，已超过 64.0 KiB 安全上限，请先精简较长章节后再发布。`);
        return;
      }
      const seq=++loadSeq.current;
      const signal=nextSignal();
      setBusy('save');setError('');setNotice('');setConflictRev('');
      try{
        const res=await callPersona({
          op:'save',
          expectedEditRevision:loaded?.editRevision,
          ...built.value,
          note:saveNote.trim(),
          label:saveLabel.trim(),
        },signal);
        if(!mountedRef.current||seq!==loadSeq.current||signal.aborted)return;
        setSaveNote('');setSaveLabel('');
        // 先原地同步最新已发布版本与材料，避免紧接着列表刷新失败时退回旧修订号导致误撞 409。
        setLoaded(prev=>prev?{
          ...prev,
          currentVersion:res.version??prev.currentVersion,
          editRevision:res.editRevision??prev.editRevision,
          materials:built.value,
        }:prev);
        setNotice(`已发布新版本 ${res.version}（修订 ${String(res.editRevision||'').slice(0,8)}），下一轮对话立即生效。`);
        await loadAll({keepDraft:false,silentError:true});
        await onRefresh?.();
      }catch(err){
        if(!mountedRef.current||seq!==loadSeq.current||signal.aborted)return;
        handleConflictError(err,'发布');
      }finally{if(mountedRef.current&&seq===loadSeq.current)setBusy('');}
    };

    const runPreview=async()=>{
      const built=buildDraftPayload();
      if(!built.ok){setError(built.error);return;}
      const seq=++loadSeq.current;
      const signal=nextSignal();
      setBusy('preview');setError('');
      try{
        const res=await callPersona({op:'preview',scene:previewScene,mode:previewMode,draft:built.value},signal);
        if(!mountedRef.current||seq!==loadSeq.current||signal.aborted)return;
        setPreviewRes(res);
      }catch(err){
        if(mountedRef.current&&seq===loadSeq.current&&!signal.aborted)setError(err.message);
      }finally{if(mountedRef.current&&seq===loadSeq.current)setBusy('');}
    };

    const runTrial=async e=>{
      e?.preventDefault?.();
      const preset=presets.find(p=>p.id===trialPresetId)??presets[0];
      const built=buildDraftPayload();
      if(dirty&&!built.ok){setError(built.error);return;}
      const route=parseRouteKey(trialModelKey);
      const seq=++loadSeq.current;
      const signal=nextSignal();
      setBusy('trial');setError('');setNotice('');
      try{
        const payload={
          op:'trial',
          presetId:preset.id,
          scene:preset.scene,
          input:trialInput.trim()||preset.input,
          ...(dirty&&built.ok?{draft:built.value}:{}),
          ...(route.provider?{provider:route.provider}:{}),
          ...(route.model&&route.model!=='auto'?{model:route.model}:{}),
        };
        const res=await callPersona(payload,signal);
        if(!mountedRef.current||seq!==loadSeq.current||signal.aborted)return;
        setTrialRes(res);
      }catch(err){
        if(mountedRef.current&&seq===loadSeq.current&&!signal.aborted)setError(err.message);
      }finally{if(mountedRef.current&&seq===loadSeq.current)setBusy('');}
    };

    const createNamedSnapshot=async e=>{
      e?.preventDefault?.();
      if(!snapshotLabel.trim()){setError('请填写快照名称');return;}
      const seq=++loadSeq.current;
      const signal=nextSignal();
      setBusy('snapshot');setError('');setNotice('');setConflictRev('');
      try{
        const res=await call('persona',{values:{
          op:'snapshot',
          label:snapshotLabel.trim(),
          note:snapshotNote.trim(),
          ...(loaded?.editRevision?{expectedEditRevision:loaded.editRevision}:{}),
        }},signal);
        if(!mountedRef.current||seq!==loadSeq.current||signal.aborted)return;
        setSnapshotLabel('');setSnapshotNote('');
        setNotice(`已为当前版本 ${res.version} 保存命名快照「${res.label}」（永久保护不被自动清理）。`);
        // 读取实时 dirtyRef，避免保存快照期间用户输入新字被返回刷新静默抹掉。
        await loadAll({keepDraft:dirtyRef.current,silentError:true});
      }catch(err){
        if(!mountedRef.current||seq!==loadSeq.current||signal.aborted)return;
        handleConflictError(err,'保存快照');
      }finally{if(mountedRef.current&&seq===loadSeq.current)setBusy('');}
    };

    const restoreVersion=async version=>{
      const seq=++loadSeq.current;
      const signal=nextSignal();
      setBusy('restore:'+version);setError('');setNotice('');setConflictRev('');
      try{
        const res=await call('persona',{values:{op:'restore',version,expectedEditRevision:loaded?.editRevision}},signal);
        if(!mountedRef.current||seq!==loadSeq.current||signal.aborted)return;
        setLoaded(prev=>prev?{...prev,currentVersion:res.version??prev.currentVersion,editRevision:res.editRevision??prev.editRevision}:prev);
        setNotice(`已从历史版本 ${version} 恢复并发布为新版本 ${res.version}。`);
        await loadAll({keepDraft:false,silentError:true});
        await onRefresh?.();
      }catch(err){
        if(!mountedRef.current||seq!==loadSeq.current||signal.aborted)return;
        handleConflictError(err,'回滚');
      }finally{if(mountedRef.current&&seq===loadSeq.current)setBusy('');}
    };

    const showDesktop=hasCoopanionExt(data);
    const visibleScenes=Object.entries(PERSONA_SCENE_LABELS).filter(([k])=>showDesktop||k!=='desktop-private'||activeField==='scene:desktop-private');
    const fieldTabs=[
      ['core','核心人设',20000],
      ['tone','说话口吻',12000],
      ['style','风格参数',8000],
      ...visibleScenes.map(([k,label])=>['scene:'+k,label,12000]),
    ];

    const parsedStyleForIdentity=parseStyleDraft();
    const styleObjForIdentity=parsedStyleForIdentity.ok?parsedStyleForIdentity.value:(draft?.style??{});
    const draftBotName=typeof styleObjForIdentity.botName==='string'?styleObjForIdentity.botName:botNameOf(data);
    const draftOwnerTitle=typeof styleObjForIdentity.ownerTitle==='string'?styleObjForIdentity.ownerTitle:ownerTitleOf(data);
    const patchStyleIdentity=(key,val)=>{
      const base=parsedStyleForIdentity.ok?{...parsedStyleForIdentity.value}:{...(draft?.style??{})};
      base[key]=val;
      setStyleText(JSON.stringify(base,null,2));
    };

    const currentFieldVal=activeField==='core'
      ?(draft?.core??'')
      :activeField==='tone'
        ?(draft?.tone??'')
        :activeField==='style'
          ?styleText
          :(draft?.scenes?.[activeField.slice(6)]??'');
    const currentLimit=(fieldTabs.find(t=>t[0]===activeField)?.[2])??12000;
    const currentLen=[...String(currentFieldVal??'')].length;

    const onFieldChange=val=>{
      if(activeField==='style'){setStyleText(val);return;}
      setDraft(prev=>{
        const base=prev??{core:'',tone:'',style:{},scenes:{}};
        if(activeField==='core')return{...base,core:val};
        if(activeField==='tone')return{...base,tone:val};
        const sc=activeField.slice(6);
        return{...base,scenes:{...(base.scenes??{}),[sc]:val}};
      });
    };

    const nativeAvailable=Boolean(loaded?.initialized||data?.persona?.source==='yuyu-native');

    return h('div',null,
      h(Card,{title:'人设唯一真源与发布',icon:'feather',
        right:h('div',{className:'yuyu-row'},
          loaded?.currentVersion?h(Tag,{tone:'info'},'当前 ',loaded.currentVersion):null,
          h(Tag,{tone:nativeAvailable?'ok':'warn'},loaded?.source==='yuyu-native'?'原生真源':(data?.persona?.source??'读取中')),
          dirty?h(Tag,{tone:'gold'},'有未保存草稿'):null,
          h('button',{type:'button',className:'yuyu-btn','data-size':'sm',disabled:Boolean(busy),onClick:()=>loadAll({keepDraft:dirtyRef.current})},
            h(Icon,{name:'refresh',size:13}),dirty?'刷新版本（保留草稿）':'刷新'))},
        h('p',{className:'yuyu-muted',style:{margin:'0 0 10px'}},
          '羽羽的核心人设、口吻、风格参数与四套场景模板统一保存在本机原生目录（专设 64 KiB 通道与乐观并发保护）。高光语感变更不会干扰人设保存。'),
        error?h('div',{className:conflictRev?'yuyu-warn yuyu-banner':'yuyu-alert yuyu-banner',role:'alert'},
          h(Icon,{name:'alert',size:15}),
          h('div',{style:{flex:1}},error),
          conflictRev?h('div',{className:'yuyu-row'},
            h('button',{type:'button',className:'yuyu-btn','data-size':'sm',disabled:Boolean(busy),onClick:()=>loadAll({keepDraft:true})},'同步最新修订号（保留草稿）'),
            h('button',{type:'button',className:'yuyu-btn','data-size':'sm',disabled:Boolean(busy),onClick:()=>loadAll({keepDraft:false})},'放弃草稿载入新版')):null):null,
        notice?h('div',{className:'yuyu-subcard',role:'status',style:{marginBottom:10,borderColor:'rgba(45,138,107,.35)',background:'var(--yuyu-ok-soft)',color:'#1F6B51'}},notice):null,
        h('div',{className:'yuyu-subcard',style:{marginBottom:10}},
          h('div',{className:'yuyu-row',style:{flexWrap:'wrap',gap:10}},
            h('label',{className:'yuyu-num-field',style:{flex:'1 1 200px'}},
              h('span',null,'机器人名字'),
              h('input',{className:'yuyu-input','aria-label':'机器人名字',value:draftBotName,maxLength:20,disabled:!draft||busy==='save',
                placeholder:'如：小鲸鱼 / 羽羽',onChange:e=>patchStyleIdentity('botName',e.target.value)})),
            h('label',{className:'yuyu-num-field',style:{flex:'1 1 220px'}},
              h('span',null,'对主人的称呼'),
              h('input',{className:'yuyu-input','aria-label':'对主人的称呼',value:draftOwnerTitle,maxLength:20,disabled:!draft||busy==='save',
                placeholder:'如：主人 / 老板（留空则按微信备注称呼）',onChange:e=>patchStyleIdentity('ownerTitle',e.target.value)}))),
          h('p',{className:'yuyu-muted',style:{margin:'6px 0 0',fontSize:11.5}},
            '保存在 style.json 中，点击下方「发布新版本」后立即同步更新面板显示与对话称呼（无需重启 DSH）。')),
        h('div',{className:'yuyu-seg',role:'group','aria-label':'人设编辑项',style:{marginBottom:10}},
          ...fieldTabs.map(([key,label])=>h('button',{key,type:'button',className:'yuyu-seg-btn','aria-pressed':activeField===key,onClick:()=>setActiveField(key)},label))),
        h('div',{className:'yuyu-row',style:{justifyContent:'space-between',marginBottom:6}},
          h('span',{className:'yuyu-muted'},'当前编辑：',fieldTabs.find(t=>t[0]===activeField)?.[1]??activeField),
          h('span',{className:'yuyu-row'},
            h('span',{className:'yuyu-muted'},`${currentLen} / ${currentLimit} 字`),
            h(Tag,{tone:payloadOverLimit?'err':(estimatedPayloadBytes>60000?'warn':'idle')},`整包 ${(estimatedPayloadBytes/1024).toFixed(1)} / 64.0 KiB`))),
        h('textarea',{
          className:'yuyu-input',
          'aria-label':'人设编辑内容',
          rows:activeField==='core'?14:8,
          style:{width:'100%',boxSizing:'border-box',fontFamily:activeField==='style'?'ui-monospace,Consolas,monospace':'inherit',lineHeight:1.6,resize:'vertical'},
          value:currentFieldVal,
          disabled:!draft||busy==='save',
          onChange:e=>onFieldChange(e.target.value),
        }),
        h('form',{className:'yuyu-row',style:{marginTop:10},onSubmit:saveRelease},
          h('input',{className:'yuyu-input',type:'text',placeholder:'可选：本次修改说明（如 收紧群聊吐槽节奏）',value:saveNote,maxLength:200,style:{flex:'1 1 220px'},onChange:e=>setSaveNote(e.target.value)}),
          h('input',{className:'yuyu-input',type:'text',placeholder:'可选：同时打保护快照名',value:saveLabel,maxLength:60,style:{flex:'0 1 180px'},onChange:e=>setSaveLabel(e.target.value)}),
          h('button',{type:'submit',className:'yuyu-btn','data-primary':true,disabled:!draft||Boolean(busy)||payloadOverLimit},
            h(Icon,{name:'check',size:14}),busy==='save'?'发布中…':'发布新版本'),
          dirty?h('button',{type:'button',className:'yuyu-btn',disabled:Boolean(busy),onClick:()=>syncFromLoaded(loaded)},'放弃草稿'):null)),

      h('div',{className:'yuyu-grid-2'},
        h(Card,{title:'组装结果预览',icon:'eye'},
          h('p',{className:'yuyu-muted',style:{margin:'0 0 8px'}},'查看任意场景在 6,000 字预算下的实际拼接顺序与截断情况（使用当前编辑草稿）。'),
          h('div',{className:'yuyu-row',style:{marginBottom:10}},
            h('select',{className:'yuyu-input','aria-label':'预览场景',value:previewScene,onChange:e=>setPreviewScene(e.target.value)},
              ...visibleScenes.map(([k,label])=>h('option',{key:k,value:k},label))),
            h('select',{className:'yuyu-input','aria-label':'预览模式',value:previewMode,onChange:e=>setPreviewMode(e.target.value)},
              h('option',{value:'full'},'完整模式（full）'),
              h('option',{value:'compact'},'紧凑模式（compact）')),
            h('button',{type:'button',className:'yuyu-btn','data-size':'sm',disabled:!draft||Boolean(busy),onClick:runPreview},
              h(Icon,{name:'eye',size:13}),busy==='preview'?'组装中…':'预览组装结果')),
          previewRes
            ?h('div',{className:'yuyu-subcard'},
                h('div',{className:'yuyu-row',style:{marginBottom:6}},
                  h(Tag,{tone:previewRes.truncated?'warn':'ok'},`${previewRes.chars} / ${previewRes.maxChars} 字${previewRes.truncated?'（已截断）':''}`),
                  ...(previewRes.layers??[]).map(l=>h(Tag,{key:l,tone:'ribbon'},l))),
                h('pre',{style:{margin:0,maxHeight:240,overflow:'auto',whiteSpace:'pre-wrap',fontFamily:'inherit',fontSize:12,lineHeight:1.55}},previewRes.text))
            :h('p',{className:'yuyu-muted',style:{margin:0}},'点击「预览组装结果」查看当前草稿的实际提示词。')),

        h(Card,{title:'版本历史与快照回滚',icon:'archive'},
          h('form',{className:'yuyu-row',style:{marginBottom:10},onSubmit:createNamedSnapshot},
            h('input',{className:'yuyu-input',type:'text',placeholder:'命名快照（如 v4稳定版）',value:snapshotLabel,maxLength:60,style:{flex:'1 1 140px'},onChange:e=>setSnapshotLabel(e.target.value)}),
            h('input',{className:'yuyu-input',type:'text',placeholder:'备注（可选）',value:snapshotNote,maxLength:120,style:{flex:'1 1 120px'},onChange:e=>setSnapshotNote(e.target.value)}),
            h('button',{type:'submit',className:'yuyu-btn','data-size':'sm',disabled:!loaded?.currentVersion||Boolean(busy)},
              h(Icon,{name:'pin',size:12}),busy==='snapshot'?'保存中…':'保存快照')),
          versions.length
            ?h('ul',{className:'yuyu-list',style:{maxHeight:260,overflow:'auto'}},
                ...versions.map(v=>{
                  const isCurrent=v.version===loaded?.currentVersion;
                  return h('li',{key:v.version,style:{display:'flex',alignItems:'center',justifyContent:'space-between',gap:8,flexWrap:'wrap'}},
                    h('div',{style:{minWidth:0,flex:'1 1 180px'}},
                      h('div',{className:'yuyu-row'},
                        h('strong',null,v.version),
                        isCurrent?h(Tag,{tone:'ok'},'当前生效'):null,
                        v.label?h(Tag,{tone:'gold'},v.label):null,
                        v.restoredFrom?h(Tag,{tone:'ribbon'},'恢复自 ',v.restoredFrom):null),
                      h('div',{className:'yuyu-muted',style:{marginTop:2}},
                        fmtTime(v.updatedAt),v.note?' · '+v.note:'')),
                    !isCurrent
                      ?h('button',{type:'button',className:'yuyu-btn','data-size':'sm',disabled:Boolean(busy),onClick:()=>restoreVersion(v.version)},
                          h(Icon,{name:'reset',size:12}),busy==='restore:'+v.version?'回滚中…':'回滚到此版')
                      :null);
                }))
            :h('p',{className:'yuyu-muted',style:{margin:0}},'自动保留最近 30 个发布版本，命名快照永久保护。'))),

      h(Card,{title:'六场景隔离试聊（现役版 vs 草稿对比）',icon:'sparkle'},
        h('p',{className:'yuyu-muted',style:{margin:'0 0 10px'}},
          '隔离试聊完全不加载真实记忆、不注入主人私聊高光、不调用工具、不写入聊天账本或成长记录，可放心反复对比调教人设。'),
        h('div',{className:'yuyu-seg',role:'group','aria-label':'六场景试聊预设',style:{marginBottom:10}},
          ...presets.map(p=>h('button',{key:p.id,type:'button',className:'yuyu-seg-btn','aria-pressed':trialPresetId===p.id,
            onClick:()=>{setTrialPresetId(p.id);setTrialInput(p.input);}},p.label))),
        h('form',{onSubmit:runTrial},
          h('div',{className:'yuyu-row',style:{marginBottom:8}},
            h('input',{className:'yuyu-input',type:'text','aria-label':'试聊输入台词',value:trialInput,maxLength:500,style:{flex:'1 1 280px'},onChange:e=>setTrialInput(e.target.value)}),
            h('select',{className:'yuyu-input','aria-label':'试聊模型选择',value:trialModelKey,style:{maxWidth:220},onChange:e=>setTrialModelKey(e.target.value)},
              h('option',{value:'auto'},'跟随默认模型'),
              ...trialModels.map(m=>h('option',{key:m.provider+'::'+m.model,value:routeKey(m.provider,m.model)},m.provider+' / '+m.model))),
            h('button',{type:'submit',className:'yuyu-btn','data-primary':true,disabled:!loaded?.initialized||Boolean(busy)},
              h(Icon,{name:'play',size:13}),busy==='trial'?'试聊生成中…':(dirty?'对比现役与草稿':'试聊现役版本')))),
        trialRes
          ?h('div',{className:trialRes.draft?'yuyu-grid-2':undefined,style:{marginTop:10}},
              h('div',{className:'yuyu-subcard'},
                h('div',{className:'yuyu-subcard-head'},
                  h('span',{className:'yuyu-subcard-title'},'当前生效版回复'),
                  h(Tag,{tone:trialRes.current?.ok?'ok':'err'},trialRes.current?.ok?`${trialRes.current.ms??0}ms`:(trialRes.current?.error||'失败'))),
                trialRes.current?.route?h('div',{className:'yuyu-muted',style:{marginBottom:6}},trialRes.current.route.provider,' / ',trialRes.current.route.model):null,
                h('p',{style:{margin:0,whiteSpace:'pre-wrap',lineHeight:1.6}},trialRes.current?.text||'（无输出）')),
              trialRes.draft
                ?h('div',{className:'yuyu-subcard',style:{borderColor:'rgba(184,82,130,.32)'}},
                    h('div',{className:'yuyu-subcard-head'},
                      h('span',{className:'yuyu-subcard-title'},'当前编辑草稿回复'),
                      h(Tag,{tone:trialRes.draft?.ok?'gold':'err'},trialRes.draft?.ok?`${trialRes.draft.ms??0}ms`:(trialRes.draft?.error||'失败'))),
                    trialRes.draft?.route?h('div',{className:'yuyu-muted',style:{marginBottom:6}},trialRes.draft.route.provider,' / ',trialRes.draft.route.model):null,
                    h('p',{style:{margin:0,whiteSpace:'pre-wrap',lineHeight:1.6}},trialRes.draft?.text||'（无输出）'))
                :null)
          :null),
      h(PanelAssetsCard,{data,onRefresh}));
  };

  const JournalHub=({data,defaultSub='diary',onOpenGallery,onRefresh})=>{
    const [subRaw,setSub]=React.useState(defaultSub);
    const sub=subRaw==='growth'?'growth':(subRaw==='persona'?'persona':'diary');
    const bn=botNameOf(data);
    return h('div',{className:'yuyu-pane'},
      h(SubTabs,{
        ariaLabel:`${bn}子分区`,
        active:sub,
        onChange:setSub,
        items:[
          ['diary',`${bn}的日记本`,'diary'],
          ['growth','成长与高光语感','growth'],
          ['persona','人设与快照','feather'],
        ],
      }),
      sub==='diary'?h(Diary,{data,onOpenGallery}):(sub==='growth'?h(Growth,{data}):h(PersonaStudio,{data,onRefresh})));
  };

  // ================================ 08-bili.js ================================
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

  const BiliControlCard=({data,busy,onSaveCapability,onBiliAction,onRefresh})=>{
    const [draft,setDraft]=React.useState(null);
    const [message,setMessage]=React.useState('');
    const baseVerRef=React.useRef(null);
    const config=data?.capabilities?.biliBridge;
    if(!config)return null;
    const control=data.bili?.control;
    const nativeCtrl=data?.nativeBili?.control??data?.bili?.nativeRuntime?.control;
    const available=control?.available===true;
    const quota=control?.quotaToday, limits=control?.limits;
    const peakOffload=control?.peakOffload===true;
    const realLastError=nativeCtrl?.scheduler?.lastError||control?.scheduler?.lastError||null;
    const scheduler=control?.scheduler?.reason==='cookie-expired'?'登录态已过期':control?.loggedIn===false?'未登录':control?.scheduler?.running?'运行中':'已停止';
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
          result.reason==='cookie-expired'?'B 站账号登录态已过期，请重新扫码':
          result.reason==='not-logged-in'?'尚未扫码登录 B 站公开号':
          result.reason==='busy'?'已有任务在运行':'当前条件不允许执行';
        setMessage(`本次跳过 · ${waits}`);
      }else if(result?.ok){
        if(op==='controlWake'){
          const c=result.count??0, sc=result.scored??0, fv=result.favorited??0, cm=result.commented??0;
          setMessage(`巡逻完成 · 看片 ${c} 条 · 打分 ${sc} 条 · 收藏 ${fv} 条 · 评论 ${cm} 条`);
        }else if(op==='controlListen'){
          setMessage(result.triggered?`已检查评论 · 发现 ${result.checked??0} 条新消息（回复 ${result.replies??0} / 提及 ${result.mentions??0}）`:'已检查评论，暂无新消息');
        }else setMessage('操作已完成');
        if(onRefresh)await onRefresh();
      }else if(result?.error){
        setMessage(`执行未完成 · ${result.error}`);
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
        available&&realLastError?['最近异常',realLastError]:null,
        Number.isFinite(control?.memoryCard?.percent)?['SurfCore 记忆卡用量',`${control.memoryCard.percent}%`]:null]}),
      available&&realLastError?h('div',{className:'yuyu-alert yuyu-banner',role:'alert',style:{marginTop:8,marginBottom:0}},
        h(Icon,{name:'alert',size:15}),h('span',null,realLastError)):null,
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
    const [noticeTone,setNoticeTone]=React.useState('info');
    const [busyOp,setBusyOp]=React.useState('');
    const [receipts,setReceipts]=React.useState({});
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
        if(id){
        fetch('/api/yuyu/manage',{
          method:'POST',
          headers:{'content-type':'application/json','x-yuyu-management':'1'},
          body:JSON.stringify({action:'extensions',values:{op:'action',id:'bilibili',actionId:'qr:cancel',payload:{id}}}),
        }).catch(()=>{});
      }
      };
    },[stopPoll]);

    if(!nativeRt)return null;
    const accounts=nativeRt.accounts??{};
    const yuyu=accounts.yuyu??{};
    const owner=accounts.owner??{};
    const unknownActions=Array.isArray(nativeRt.actions?.unknown)?nativeRt.actions.unknown:[];
    const counts=nativeRt.actions?.counts??{};
    const showNotice=(msg,tone='info')=>{setNotice(msg);setNoticeTone(tone);};

    const extAction=async(actionId,payload={})=>{
      const res=await fetch('/api/yuyu/manage',{
        method:'POST',
        headers:{'content-type':'application/json','x-yuyu-management':'1'},
        body:JSON.stringify({action:'extensions',values:{op:'action',id:'bilibili',actionId,payload}}),
      });
      const json=await res.json().catch(()=>({ok:false,error:`HTTP ${res.status}`}));
      if(!res.ok||json.ok===false)throw Object.assign(new Error(json.error||`HTTP ${res.status}`),{terminal:['expired','wrong-account','failed'].includes(json.status)});
      const out=json.result&&typeof json.result==='object'?json.result:json;
      if(out.ok===false)throw Object.assign(new Error(out.error||'操作未完成'),{terminal:['expired','wrong-account','failed'].includes(out.status)});
      return out;
    };

    const schedulePoll=(qrId,target,mySeq,retries=0)=>{
      pollTimer.current=setTimeout(async()=>{
        if(!mountedRef.current||pollSeqRef.current!==mySeq)return;
        try{
          const p=await extAction('qr:poll',{id:qrId});
          if(!mountedRef.current||pollSeqRef.current!==mySeq)return;
          if(p.status==='scanned')setQrStatus('已扫码，请在手机上点击确认…');
          else if(p.status==='confirmed'){
            stopPoll();activeQrIdRef.current=null;setQr(null);
            showNotice(`${target==='owner'?'主人':'羽羽'}账号登录成功：${p.account?.name||p.account?.mid}`,'ok');
            if(onRefresh)await onRefresh();
            return;
          }else if(['expired','wrong-account','failed'].includes(p.status)){
            stopPoll();activeQrIdRef.current=null;setQr(null);
            showNotice(p.error||'二维码已过期或扫码取消','err');
            return;
          }
          schedulePoll(qrId,target,mySeq);
        }catch(err){
          if(!mountedRef.current||pollSeqRef.current!==mySeq)return;
          if(!err?.terminal&&retries<5){
            setQrStatus('网络波动，正在自动重试轮询…');
            schedulePoll(qrId,target,mySeq,retries+1);
            return;
          }
          stopPoll();activeQrIdRef.current=null;setQr(null);showNotice(err.message,'err');
        }
      },2000);
    };

    const startQr=async target=>{
      stopPoll();const mySeq=pollSeqRef.current;setBusyOp('qr:'+target);showNotice('');setQrStatus('');
      try{
        const res=await extAction('qr:start',{target});
        if(!mountedRef.current||pollSeqRef.current!==mySeq){
          if(res?.id)extAction('qr:cancel',{id:res.id}).catch(()=>{});
          return;
        }
        activeQrIdRef.current=res.id;
        setQr(res);setQrStatus('请用手机 B 站客户端扫码登录（二维码完全在本机生成）');
        schedulePoll(res.id,target,mySeq);
      }catch(err){if(mountedRef.current)showNotice(err.message,'err');}
      finally{if(mountedRef.current)setBusyOp('');}
    };

    const cancelQr=async()=>{
      stopPoll();
      const id=activeQrIdRef.current??qr?.id;
      activeQrIdRef.current=null;
      setQr(null);setQrStatus('');
      if(id)await extAction('qr:cancel',{id}).catch(()=>{});
    };

    const verifyAccount=async target=>{
      setBusyOp('verify:'+target);showNotice('');
      try{
        const res=await extAction('auth:verify',{target});
        showNotice(`${target==='owner'?'主人':'羽羽'}登录态核验通过：${res.account?.name||res.account?.mid}（UID ${res.account?.mid}）`,'ok');
        if(onRefresh)await onRefresh();
      }catch(err){
        showNotice(err.message,'err');
        if(onRefresh)await onRefresh();
      }
      finally{setBusyOp('');}
    };

    const clearAccount=async target=>{
      setBusyOp('clear:'+target);showNotice('');
      try{
        await extAction('auth:clear',{target});
        showNotice(`已清除${target==='owner'?'主人':'羽羽'}账号凭据`,'info');
        if(onRefresh)await onRefresh();
      }catch(err){showNotice(err.message,'err');}
      finally{setBusyOp('');}
    };

    const verifyAction=async id=>{
      setBusyOp('act:'+id);showNotice('');
      try{
        const res=await extAction('actions:verify',{id});
        showNotice(res.found?'平台核查已确认该动作落地，已更新为 confirmed':(res.message||'暂未在平台看到该记录'),res.found?'ok':'info');
        if(onRefresh)await onRefresh();
      }catch(err){showNotice(err.message,'err');}
      finally{setBusyOp('');}
    };

    const receiptField=(id,key,label)=>h('input',{
      type:'text',inputMode:'numeric','aria-label':label,placeholder:label,value:receipts[id]?.[key]??'',
      onChange:event=>{
        const value=event.target.value.trim();
        setReceipts(prev=>({...prev,[id]:{...prev[id],[key]:value}}));
      },
    });
    const resolveAction=async(id,status)=>{
      const {receiptId,selfMid}=receipts[id]??{};
      setBusyOp('act:'+id);showNotice('');
      try{
        await extAction('actions:resolve',{id,status,...(status==='confirmed'?{receiptId,selfMid}:{}),note:'面板人工核销'});
        showNotice(`已将该未决动作标记为 ${status}`,'info');
        if(onRefresh)await onRefresh();
      }catch(err){showNotice(err.message,'err');}
      finally{setBusyOp('');}
    };

    const bn=botNameOf(data);
    const yuyuStatusTag=yuyu.expired?h(Tag,{tone:'err'},'登录态已过期'):h(Tag,{tone:yuyu.configured?'ok':'idle'},yuyu.configured?'已登录':(yuyu.hasCookie?'待核验':'未登录'));
    const ownerStatusTag=owner.expired?h(Tag,{tone:'err'},'登录态已过期'):h(Tag,{tone:owner.configured?'ok':'idle'},owner.configured?'已登录':(owner.hasCookie?'待核验':'未登录'));
    const headerTone=yuyu.expired?'err':(unknownActions.length?'warn':(yuyu.configured?'ok':'idle'));
    const headerLabel=yuyu.expired?`${bn}登录已过期`:(unknownActions.length?`${unknownActions.length} 条未决动作`:(yuyu.configured?`${bn}已登录`:'未登录'));
    return h(Card,{title:'双身份扫码登录与站内动作账本',icon:'shield',
      right:h(Tag,{tone:headerTone},headerLabel)},
      h('p',{className:'yuyu-muted',style:{margin:'0 0 10px'}},`${bn}公开号与主人只读号严格隔离：主人凭据绝不作为${bn}公开发言备用身份，站内写动作写入 actions.sqlite 防重发。`),
      (yuyu.expired||owner.expired)?h('div',{className:'yuyu-alert yuyu-banner',role:'alert',style:{marginBottom:10}},
        h(Icon,{name:'alert',size:15}),
        h('span',null,yuyu.expired?(yuyu.authError||`${bn}公开号登录态已过期，请重新扫码登录`):(owner.authError||'主人账号登录态已过期，请重新扫码登录'))):null,
      h('div',{className:'yuyu-grid-2'},
        h('div',{className:'yuyu-subcard',style:{marginTop:0}},
          h('div',{className:'yuyu-subcard-head'},h('span',{className:'yuyu-subcard-title'},`${bn}公开号（发言/互动专用）`),
            yuyuStatusTag),
          h(KV,{items:[['账号',yuyu.name||yuyu.configName||'未绑定'],['UID',yuyu.mid||yuyu.configMid||'—'],
            yuyu.savedAt?['保存于',fmtTime(yuyu.savedAt)]:null]}),
          h('div',{className:'yuyu-form-footer'},
            h('button',{className:'yuyu-btn','data-primary':true,'data-size':'sm',type:'button',disabled:!!busyOp,onClick:()=>startQr('yuyu')},busyOp==='qr:yuyu'?'正在获取二维码…':`扫码登录${bn}号`),
            h('button',{className:'yuyu-btn','data-size':'sm',type:'button',disabled:!!busyOp||!(yuyu.configured||yuyu.hasCookie),onClick:()=>verifyAccount('yuyu')},'核验登录态'),
            h('button',{className:'yuyu-btn','data-size':'sm',type:'button',disabled:!!busyOp||!(yuyu.configured||yuyu.hasCookie||yuyu.configMid),onClick:()=>clearAccount('yuyu')},'清除凭据'))),
        h('div',{className:'yuyu-subcard',style:{marginTop:0}},
          h('div',{className:'yuyu-subcard-head'},h('span',{className:'yuyu-subcard-title'},'主人账号（仅只读偏好）'),
            ownerStatusTag),
          h(KV,{items:[['账号',owner.name||owner.configName||'未绑定'],['UID',owner.mid||owner.configMid||'—'],
            owner.savedAt?['保存于',fmtTime(owner.savedAt)]:null]}),
          h('div',{className:'yuyu-form-footer'},
            h('button',{className:'yuyu-btn','data-size':'sm',type:'button',disabled:!!busyOp,onClick:()=>startQr('owner')},busyOp==='qr:owner'?'正在获取二维码…':'扫码登录主人号'),
            h('button',{className:'yuyu-btn','data-size':'sm',type:'button',disabled:!!busyOp||!(owner.configured||owner.hasCookie),onClick:()=>verifyAccount('owner')},'核验登录态'),
            h('button',{className:'yuyu-btn','data-size':'sm',type:'button',disabled:!!busyOp||!(owner.configured||owner.hasCookie||owner.configMid),onClick:()=>clearAccount('owner')},'清除凭据')))),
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
            act.actionType==='dynamic'?receiptField(act.id,'receiptId','已发布的动态 ID'):null,
            act.actionType==='dynamic'&&!act.payload?.selfMid?receiptField(act.id,'selfMid','历史动态作者 UID'):null,
            h('button',{className:'yuyu-btn','data-primary':true,'data-size':'sm',type:'button',disabled:!!busyOp,onClick:()=>verifyAction(act.id)},'向平台核查'),
            h('button',{className:'yuyu-btn','data-size':'sm',type:'button',disabled:!!busyOp,onClick:()=>resolveAction(act.id,'confirmed')},'确认已发'),
            h('button',{className:'yuyu-btn','data-size':'sm',type:'button',disabled:!!busyOp,onClick:()=>resolveAction(act.id,'cancelled')},'取消动作')))))
          :h('p',{className:'yuyu-muted',style:{margin:0}},'当前没有未核实（unknown）的站内写动作')),
      notice?(noticeTone==='err'
        ?h('div',{className:'yuyu-alert yuyu-banner',role:'alert',style:{marginTop:8,marginBottom:0}},h(Icon,{name:'alert',size:15}),h('span',null,notice))
        :h('p',{className:'yuyu-muted',role:'status',style:{marginTop:8,marginBottom:0}},notice)):null);
  };

  const BiliActivityAndModelCard=({data,onRefresh})=>{
    const nativeRt=data?.nativeBili??data?.bili?.nativeRuntime;
    const activity=nativeRt?.activity??null;
    const recentActions=Array.isArray(nativeRt?.actions?.recent)?nativeRt.actions.recent:[];
    const [catalog,setCatalog]=React.useState(null);
    const [selectedRoute,setSelectedRoute]=React.useState('');
    const [selectedEffort,setSelectedEffort]=React.useState('');
    const [dynKind,setDynKind]=React.useState('');
    const [preview,setPreview]=React.useState(null);
    const [busyOp,setBusyOp]=React.useState('');
    const [note,setNote]=React.useState('');
    const [noteTone,setNoteTone]=React.useState('info');

    const savedModel=activity?.draftModel??null;
    const savedRouteKey=savedModel?.provider&&savedModel?.model?routeKey(savedModel.provider,savedModel.model):'auto';
    const savedEffort=savedModel?.reasoningEffort??'';

    React.useEffect(()=>{
      setSelectedRoute(savedRouteKey);
      setSelectedEffort(savedEffort);
    },[savedRouteKey,savedEffort]);

    React.useEffect(()=>{
      const ac=new AbortController();
      call('models',null,ac.signal).then(res=>{
        if(!ac.signal.aborted)setCatalog(res??null);
      }).catch(()=>{});
      return()=>ac.abort();
    },[]);

    if(!nativeRt||!activity)return null;

    const extAction=async(actionId,payload={})=>{
      const res=await fetch('/api/yuyu/manage',{
        method:'POST',
        headers:{'content-type':'application/json','x-yuyu-management':'1'},
        body:JSON.stringify({action:'extensions',values:{op:'action',id:'bilibili',actionId,payload}}),
      });
      const json=await res.json().catch(()=>({ok:false,error:`HTTP ${res.status}`}));
      if(!res.ok||json.ok===false)throw new Error(json.error||`HTTP ${res.status}`);
      const out=json.result&&typeof json.result==='object'?json.result:json;
      if(out.ok===false)throw new Error(out.error||'操作未完成');
      return out;
    };

    const providers=Array.isArray(catalog?.providers)?catalog.providers:[];
    const currentKey=selectedRoute||'auto';
    const parsed=parseRouteKey(currentKey);
    const activeProvider=providers.find(p=>p?.id===parsed.provider);
    const activeModel=activeProvider?.models?.find(m=>m?.id===parsed.model);
    const efforts=Array.isArray(activeModel?.reasoningEfforts)?activeModel.reasoningEfforts:[];
    const defaultLabel=catalog?.defaultRoute?.provider&&catalog?.defaultRoute?.model
      ?`跟随 DSH 全局默认（${catalog.defaultRoute.provider} / ${catalog.defaultRoute.model}）`
      :'跟随 DSH 全局默认';
    const effectiveModelText=savedModel?.provider&&savedModel?.model
      ?`${savedModel.provider} / ${savedModel.model}${savedModel.reasoningEffort?` · 思考 ${savedModel.reasoningEffort}`:' · 默认开启思考'}`
      :`${defaultLabel} · 默认开启思考`;

    const modelOptions=()=>{
      const listed=new Set();
      const opts=[h('option',{key:'auto',value:'auto'},defaultLabel)];
      for(const p of providers){
        if(!p?.id||!Array.isArray(p.models)||!p.models.length)continue;
        for(const m of p.models)if(m?.id)listed.add(routeKey(p.id,m.id));
        opts.push(h('optgroup',{key:p.id,label:p.name||p.id},
          ...p.models.filter(m=>m?.id).map(m=>h('option',{key:`${p.id}::${m.id}`,value:routeKey(p.id,m.id)},m.name&&m.name!==m.id?`${m.name} (${m.id})`:m.id))));
      }
      if(currentKey!=='auto'&&!listed.has(currentKey)){
        opts.push(h('option',{key:currentKey,value:currentKey},`${parsed.provider?`${parsed.provider} / `:''}${parsed.model}（已保存）`));
      }
      return opts;
    };

    const saveModel=async event=>{
      event?.preventDefault?.();
      setBusyOp('saveModel');setNote('');
      try{
        const payload=currentKey==='auto'
          ?{clear:true}
          :{provider:parsed.provider,model:parsed.model,reasoningEffort:selectedEffort};
        await extAction('config:setDraftModel',payload);
        setNoteTone('ok');setNote('已保存 B 站专用模型（巡航打分、回评论、发动态共用，默认开启思考）');
        if(onRefresh)await onRefresh();
      }catch(err){setNoteTone('err');setNote(err.message);}
      finally{setBusyOp('');}
    };

    const runDynamic=async dry=>{
      setBusyOp(dry?'preview':'post');setNote('');
      if(dry)setPreview(null);
      try{
        const res=await extAction(dry?'dynamic:preview':'dynamic:run',dynKind?{kind:dynKind}:{});
        if(res.skipped){
          const map={'no-candidate':'未找到符合条件的候选视频','model-skip':'模型判断当前视频不适合发动态（[SKIP]）','already-posted':'今日该类动态已发布','not-in-slot':'当前不在对应时段','cookie-expired':'B 站登录态已过期，请先重新扫码','not-logged-in':'尚未扫码登录羽羽号','silent-mode':'当前为沉默逛模式','pending-unknown':'存在未核实站内动作（unknown），请先处理','busy':'已有动态任务运行中'};
          setNoteTone('info');setNote(`${dry?'预览':'发送'}跳过 · ${map[res.reason]||res.reason}`);
        }else if(dry){
          setPreview(res);
          setNoteTone('ok');setNote('已生成动态预览（未写入账本、未发到 B 站）');
        }else{
          setPreview(res);
          setNoteTone('ok');setNote(`动态已发布：${res.bvid||''}${res.card?'（视频卡片转发）':'（文字+链接）'}${res.dynId?` · ID ${res.dynId}`:''}`);
          if(onRefresh)await onRefresh();
        }
      }catch(err){setNoteTone('err');setNote(err.message);}
      finally{setBusyOp('');}
    };

    const dynStatusBadge=item=>{
      if(item.status==='posted')return h(Tag,{tone:'ok'},`已发 ${item.posted?.atText||''}`);
      if(item.status==='cooldown')return h(Tag,{tone:'warn'},`冷却至 ${item.retryAt?new Date(item.retryAt).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'}):'稍后'}`);
      if(item.status==='disabled')return h(Tag,{tone:'idle'},'已关闭');
      return h(Tag,{tone:'idle'},item.status==='due'?'待触发':'未到点');
    };
    const actStatusLabel={confirmed:'已确认',unknown:'待核实',failed:'失败',cancelled:'已取消',executing:'发送中'};
    const night=activity.night??{};
    const dynamics=Array.isArray(activity.dynamics)?activity.dynamics:[];
    const recentScores=Array.isArray(activity.recentScores)?activity.recentScores:[];
    const recentLogs=Array.isArray(activity.recentLogs)?activity.recentLogs:[];
    const dirtyModel=currentKey!==savedRouteKey||selectedEffort!==savedEffort;

    return h(Card,{title:'B 站运行动态、专用模型与动态预览',icon:'clock',right:h(Tag,{tone:'idle'},activity.today||'')},
      h(KV,{items:[
        ['B 站专用模型',effectiveModelText],
        ['最近巡航',night.lastWakeAt?`${fmtTime(night.lastWakeAt)}（今日 ${night.wakes??0} 次 · 看片 ${night.pickedCount??0} / 打分 ${night.scoredCount??0} / 收藏 ${night.favoritedCount??0} / 评论 ${night.commentedCount??0}）`:'暂无记录'],
        ['最近查评论',activity.listen?.lastListenAt?fmtTime(activity.listen.lastListenAt):'暂无记录'],
      ]}),
      h('form',{style:{marginTop:10},onSubmit:saveModel},
        h('div',{className:'yuyu-subcard',style:{marginTop:0}},
          h('div',{className:'yuyu-subcard-head'},h('span',{className:'yuyu-subcard-title'},'B 站专用模型（巡航打分 / 回评论 / 发动态共用 · 默认开启思考）')),
          h('div',{className:'yuyu-row',style:{gap:8,flexWrap:'wrap'}},
            h('select',{className:'yuyu-input','aria-label':'B 站专用模型',style:{flex:'1 1 240px'},value:currentKey,onChange:e=>{setSelectedRoute(e.target.value);setSelectedEffort('');}},...modelOptions()),
            efforts.length?h('select',{className:'yuyu-input','aria-label':'B 站模型思考档位',style:{width:160},value:selectedEffort,onChange:e=>setSelectedEffort(e.target.value)},
              h('option',{value:''},'默认（开启思考）'),
              ...efforts.map(ef=>h('option',{key:ef,value:ef},`思考：${ef}`))):null,
            h('button',{className:'yuyu-btn','data-primary':true,'data-size':'sm',type:'submit',disabled:!!busyOp||!dirtyModel},busyOp==='saveModel'?'保存中…':'保存模型')))),
      h('div',{className:'yuyu-subcard',style:{marginTop:12}},
        h('div',{className:'yuyu-subcard-head'},h('span',{className:'yuyu-subcard-title'},'今日四类动态进度与手动预览')),
        h('ul',{className:'yuyu-list'},...dynamics.map(d=>h('li',{key:d.kind,style:{display:'flex',justifyContent:'space-between',alignItems:'center',gap:8,flexWrap:'wrap'}},
          h('span',null,`${String(d.slot).padStart(2,'0')}:00 · ${d.label}${d.posted?.bvid?`（${d.posted.bvid}${d.posted.game?` · ${d.posted.game}`:''}）`:''}`),
          dynStatusBadge(d)))),
        h('div',{className:'yuyu-form-footer',style:{marginTop:8}},
          h('select',{className:'yuyu-input','aria-label':'选择动态类别',style:{width:180},value:dynKind,onChange:e=>setDynKind(e.target.value)},
            h('option',{value:''},'按当前时段自动选择'),
            h('option',{value:'best'},'今日高分视频 (best)'),
            h('option',{value:'game'},'游戏 AI 二创 (game)'),
            h('option',{value:'anime'},'动漫杂谈/新番 (anime)'),
            h('option',{value:'gaming'},'单机/游戏区 (gaming)')),
          h('button',{className:'yuyu-btn','data-size':'sm',type:'button',disabled:!!busyOp,onClick:()=>runDynamic(true)},busyOp==='preview'?'正在拟稿预览…':'预览动态（不真发）'),
          h('button',{className:'yuyu-btn','data-primary':true,'data-size':'sm',type:'button',disabled:!!busyOp,onClick:()=>runDynamic(false)},busyOp==='post'?'正在发布…':'立即发动态')),
        preview?h('div',{className:'yuyu-subcard',style:{marginTop:8,background:'var(--yuyu-bg-subtle, rgba(0,0,0,0.02))'}},
          h('div',{className:'yuyu-subcard-head'},
            h('span',{className:'yuyu-subcard-title'},`${preview.dry?'动态拟稿预览':'已发布动态'} · ${preview.label||preview.kind}`),
            h(Tag,{tone:preview.dry?'warn':'ok'},preview.card?'视频卡片转发':'文字 + 链接')),
          h(KV,{items:[
            ['选中视频',`${preview.title||'—'}${preview.bvid?` (${preview.bvid})`:''}`],
            preview.model?['使用模型',`${preview.provider?`${preview.provider} / `:''}${preview.model}`]:null,
          ]}),
          h('p',{style:{margin:'8px 0 0',whiteSpace:'pre-wrap',lineHeight:1.6}},preview.text||'—')):null),
      recentScores.length?h('div',{className:'yuyu-subcard',style:{marginTop:12}},
        h('div',{className:'yuyu-subcard-head'},h('span',{className:'yuyu-subcard-title'},`最近看片打分（${recentScores.length} 条）`)),
        h('ul',{className:'yuyu-list'},...recentScores.map((s,idx)=>h('li',{key:`${s.bvid}-${idx}`},
          h('strong',null,s.score!=null?`${s.score}/20 `:''),
          `${s.title||s.bvid}${s.bvid&&s.title?` (${s.bvid})`:''}`,
          s.reason?h('div',{className:'yuyu-muted',style:{fontSize:12}},s.reason):null)))):null,
      recentActions.length?h('div',{className:'yuyu-subcard',style:{marginTop:12}},
        h('div',{className:'yuyu-subcard-head'},h('span',{className:'yuyu-subcard-title'},`最近站内动作（${recentActions.length} 条）`)),
        h('ul',{className:'yuyu-list'},...recentActions.map(act=>h('li',{key:act.id},
          `${act.actionType} · ${actStatusLabel[act.status]||act.status} · ${act.targetId}${act.createdAt?` · ${fmtTime(act.createdAt)}`:''}`,
          act.payload?.text?h('div',{className:'yuyu-muted',style:{fontSize:12}},String(act.payload.text).slice(0,100)):null,
          act.error?h('div',{className:'yuyu-muted',style:{fontSize:12}},`原因：${act.error}`):null)))):null,
      h('details',{className:'yuyu-disclosure',style:{marginTop:12}},
        h('summary',null,h('span',{className:'yuyu-row'},h(Icon,{name:'eye',size:14}),`最近运行日志（${recentLogs.length} 条）`),h(Icon,{name:'chevron',size:14,className:'yuyu-disclosure-chev'})),
        h('div',{className:'yuyu-disclosure-body'},
          recentLogs.length?h('ul',{className:'yuyu-list',style:{marginTop:8}},...recentLogs.map((row,idx)=>h('li',{key:`log-${idx}`,style:{fontSize:12}},
            `${row.at?fmtTime(row.at)+' · ':''}[${row.kind}] ${row.target?row.target+' · ':''}${row.note||''}`)))
            :h('p',{className:'yuyu-muted',style:{margin:'8px 0 0'}},'暂无运行日志'))),
      note?(noteTone==='err'
        ?h('div',{className:'yuyu-alert yuyu-banner',role:'alert',style:{marginTop:8,marginBottom:0}},h(Icon,{name:'alert',size:15}),h('span',null,note))
        :h('p',{className:'yuyu-muted',role:'status',style:{marginTop:8,marginBottom:0}},note)):null);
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
        h(BiliActivityAndModelCard,{data,onRefresh}),
        h(PublicReadCard,{capability:'biliBridge',data,busy,onSaveCapability,onRefresh:onRefreshBili}),
        h(BiliControlCard,{data,busy,onSaveCapability,onBiliAction,onRefresh})):null,
      sub==='push'?h(BiliPushCard,{data,busy,onSave:onSaveProactive,onTrigger:onTriggerProactive}):null,
      sub==='align'?h(ReverseBiliCard,{data,busy,onSaveCapability,onBiliAction}):null);
  };

  // ================================ 08-extensions.js ================================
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

  // ================================ 085-model-center.js ================================
  // ---------------------------------------------------------------- 分区 6A：统一模型中心（设置首子页）
  const ModelCenterPanel=({data,onOpenSessions,onJumpSection,onRefresh})=>{
    const [snap,setSnap]=React.useState(null);
    const [loading,setLoading]=React.useState(false);
    const [busyOp,setBusyOp]=React.useState('');
    const [notice,setNotice]=React.useState('');
    const [err,setErr]=React.useState('');

    // 识图表单草稿
    const [vDraft,setVDraft]=React.useState(null);
    const [vKeyInput,setVKeyInput]=React.useState('');
    const [vTestRes,setVTestRes]=React.useState(null);

    // 后台 4 项批量套用与单项草稿
    const [batchRoute,setBatchRoute]=React.useState('auto');
    const [bgDraft,setBgDraft]=React.useState(null);

    // 向量可选配置草稿
    const [embDraft,setEmbDraft]=React.useState(null);
    const [embKeyInput,setEmbKeyInput]=React.useState('');

    // B 站拟稿模型草稿
    const [biliRoute,setBiliRoute]=React.useState('auto');

    const syncFromSnap=React.useCallback(res=>{
      if(!res?.slots)return;
      setSnap(res);
      const v=res.slots.vision??{};
      setVDraft({
        enabled:v.enabled===true,
        authMode:v.authMode??'dsh-provider',
        provider:v.provider??'',
        model:v.model??'',
        baseUrl:v.baseUrl??'https://dashscope.aliyuncs.com/compatible-mode/v1',
        compactChars:v.compactChars??120,
        screenshotChars:v.screenshotChars??600,
        maxPerTurn:v.maxPerTurn??3,
        cacheMinutes:v.cacheMinutes??10,
        timeoutMs:v.timeoutMs??60000,
      });
      const bg=res.slots.background??{};
      setBgDraft({
        wakeJudge:{
          judgeMode:bg.wakeJudge?.judgeMode==='rules+model'?'rules+model':'rules',
          route:bg.wakeJudge?.mode==='custom'?routeKey(bg.wakeJudge.provider,bg.wakeJudge.model):'auto',
        },
        groupObserver:{
          route:bg.groupObserver?.mode==='custom'?routeKey(bg.groupObserver.provider,bg.groupObserver.model):'auto',
        },
        personDossier:{
          route:bg.personDossier?.mode==='custom'?routeKey(bg.personDossier.provider,bg.personDossier.model):'auto',
        },
        diary:{
          route:bg.diary?.mode==='custom'?routeKey(bg.diary.provider,bg.diary.model):'auto',
        },
      });
      const emb=res.slots.embedding??{};
      const ap=emb.activeProvider??'alibaba';
      const provObj=emb.providers?.[ap]??{};
      const locObj=emb.local??{};
      setEmbDraft({
        mode:emb.mode??'disabled',
        activeProvider:ap,
        endpoint:provObj.endpoint??'',
        model:provObj.model??'',
        modelSpace:provObj.modelSpace??'',
        localEndpoint:locObj.endpoint??'',
        localModel:locObj.model??'',
        localModelSpace:locObj.modelSpace??'',
      });
      const bd=res.slots.biliDraft??{};
      setBiliRoute(bd.mode==='custom'&&bd.provider&&bd.model?routeKey(bd.provider,bd.model):'auto');
    },[]);

    const loadSnapshot=React.useCallback(async signal=>{
      setLoading(true);setErr('');
      try{
        const res=await call('modelCenter',{values:{op:'snapshot'}},signal);
        if(!signal?.aborted)syncFromSnap(res);
      }catch(e){
        if(!signal?.aborted&&e?.name!=='AbortError')setErr(e?.message||'读取模型中心失败');
      }finally{
        if(!signal?.aborted)setLoading(false);
      }
    },[syncFromSnap]);

    React.useEffect(()=>{
      const ac=new AbortController();
      loadSnapshot(ac.signal);
      return()=>ac.abort();
    },[loadSnapshot]);

    const runOp=async(op,values,successMsg)=>{
      setBusyOp(op);setErr('');setNotice('');
      try{
        const extra=Number.isSafeInteger(snap?.configVersion)&&op!=='saveEmbedding'&&op!=='testVision'
          ?{expectedConfigVersion:snap.configVersion}:{};
        const res=await call('modelCenter',{values:{op,...values},...extra});
        if(op==='testVision'){
          setVTestRes(res);
          return res;
        }
        if(op==='saveVision')setVKeyInput('');
        if(op==='saveEmbedding')setEmbKeyInput('');
        await loadSnapshot();
        await onRefresh?.();
        if(successMsg)setNotice(typeof successMsg==='function'?successMsg(res):successMsg);
        return res;
      }catch(e){
        setErr(e?.message||'模型中心保存失败');
        return null;
      }finally{
        setBusyOp('');
      }
    };

    const dshModels=snap?.dshModels??{available:false,defaultRoute:null,providers:[]};
    const providers=Array.isArray(dshModels.providers)?dshModels.providers:[];
    const renderModelOptions=(currentKey,autoLabel='跟随 DSH 默认模型（推荐）',{markVision=false}={})=>{
      const seen=new Set(['auto']);
      const opts=[h('option',{key:'auto',value:'auto'},autoLabel)];
      const flat=[];
      for(const p of providers){
        for(const m of (p.models??[])){
          const k=routeKey(p.id,m.id);
          if(seen.has(k))continue;
          seen.add(k);
          flat.push({k,p,m});
        }
      }
      if(markVision){
        const rank=m=>m.supportsImage===true?0:(m.supportsImage===false?2:1);
        flat.sort((a,b)=>rank(a.m)-rank(b.m));
      }
      for(const {k,p,m} of flat){
        const suffix=markVision?(m.supportsImage===true?' · 支持识图':(m.supportsImage===false?'（仅文本）':'')):'';
        opts.push(h('option',{key:k,value:k},`${p.name||p.id} / ${m.name||m.id}${suffix}`));
      }
      if(currentKey&&!seen.has(currentKey)){
        const parsed=parseRouteKey(currentKey);
        opts.push(h('option',{key:currentKey,value:currentKey},`${parsed.provider?parsed.provider+' / ':''}${parsed.model}（已保存）`));
      }
      return opts;
    };

    const slots=snap?.slots??null;
    const chatSlot=slots?.chat??null;
    const visionSlot=slots?.vision??null;
    const bgSlot=slots?.background??null;
    const embSlot=slots?.embedding??null;
    const biliSlot=slots?.biliDraft??null;
    const hasWechat=snap?.hasWechatConfig===true;
    const defaultLabel=chatSlot?.agentDefaultModel?.model
      ?`${chatSlot.agentDefaultModel.provider} / ${chatSlot.agentDefaultModel.model}`
      :(dshModels.available?'跟随 DSH 当前全局默认':'未检测到 DSH 默认模型（请先在 DSH 设置中配置供应商）');
    const overrideCount=(chatSlot?.overrides?.private?.length??0)+(chatSlot?.overrides?.group?.length??0);

    const bgMeta=[
      ['wakeJudge','群聊唤醒裁判',true,'判断群消息是否需要羽羽接话（支持纯规则或轻模型复判）'],
      ['groupObserver','群聊观察摘要',true,'长对话自动提炼摘要与群记忆抽取'],
      ['personDossier','人物手帐整理',false,'定期异步整理熟人活印象与手帐档案'],
      ['diary','双本日记生成',false,'每日自动撰写公开日记与私密日记'],
    ];

    return h('div',{id:'yuyu-sec-model-center',style:{display:'flex',flexDirection:'column',gap:14}},
      h(Card,{title:'统一模型中心',icon:'sparkle',
        right:h('button',{type:'button',className:'yuyu-btn','data-size':'sm',disabled:loading||!!busyOp,onClick:()=>void loadSnapshot()},
          h(Icon,{name:'refresh',size:13}),loading?'刷新中…':'刷新目录')},
        h('p',{className:'yuyu-muted',style:{margin:0}},
          '在这里一站管理羽羽的聊天、识图、4 项后台轻任务、可选向量检索与 B 站拟稿模型。所有未单独指定的项均自动跟随 DSH 全局默认，',
          h('strong',null,'无需配置向量或识图即可直接启动与聊天'),
          '。'),
        notice?h('div',{className:'yuyu-banner',role:'status',style:{marginTop:10,marginBottom:0,background:'rgba(56,142,108,0.1)',borderColor:'rgba(56,142,108,0.35)'}},
          h(Icon,{name:'check',size:14}),h('span',null,notice)):null,
        err?h('div',{className:'yuyu-alert yuyu-banner',role:'alert',style:{marginTop:10,marginBottom:0}},
          h(Icon,{name:'alert',size:14}),h('span',null,err)):null),

      // 1. 聊天主模型
      h(Card,{title:'1 · 聊天主模型与单聊覆盖',icon:'wechat',
        right:h(Tag,{tone:dshModels.available?'ok':'warn'},dshModels.available?`已接入 ${providers.length} 个供应商`:'待配置 DSH 模型')},
        h(KV,{items:[
          ['DSH 全局默认模型',defaultLabel],
          ['单聊 / 群聊覆盖',overrideCount>0?`已单独指定 ${overrideCount} 个聊天（私聊 ${chatSlot.overrides.private.length} · 群聊 ${chatSlot.overrides.group.length}）`:'全部跟随全局默认'],
        ]}),
        overrideCount>0?h('div',{className:'yuyu-row',style:{marginTop:8,flexWrap:'wrap',gap:6}},
          ...(chatSlot.overrides.private??[]).map(o=>h(Tag,{key:'p-'+o.name,tone:'info'},`私聊 ${o.name}: ${o.provider}/${o.model}`)),
          ...(chatSlot.overrides.group??[]).map(o=>h(Tag,{key:'g-'+o.name,tone:'info'},`群 ${o.name}: ${o.provider}/${o.model}`))):null,
        h('div',{className:'yuyu-form-footer',style:{marginTop:10}},
          h('button',{type:'button',className:'yuyu-btn','data-size':'sm',onClick:()=>onOpenSessions?.()},
            h(Icon,{name:'sessions',size:13}),'按聊天单独指定模型'))),

      // 2. 识图模型
      h(Card,{title:'2 · 识图模型（图片与长截图理解）',icon:'eye',
        right:h(Tag,{tone:visionSlot?.enabled?(visionSlot.authMode==='dsh-provider'||visionSlot.keyConfigured?'ok':'warn'):'idle'},
          !visionSlot?.enabled?'未启用':(visionSlot.authMode==='dsh-provider'?'DSH 供应商直连':(visionSlot.keyConfigured?`本机密钥就绪 ${visionSlot.keyHint||''}`:'缺少密钥')))},
        vDraft?h('form',{onSubmit:async e=>{
          e.preventDefault();
          const payload={
            enabled:vDraft.enabled,
            authMode:vDraft.authMode,
            provider:vDraft.authMode==='dsh-provider'?vDraft.provider:'',
            model:vDraft.model.trim(),
            baseUrl:vDraft.baseUrl.trim(),
            compactChars:Number(vDraft.compactChars),
            screenshotChars:Number(vDraft.screenshotChars),
            maxPerTurn:Number(vDraft.maxPerTurn),
            cacheMinutes:Number(vDraft.cacheMinutes),
            timeoutMs:Number(vDraft.timeoutMs),
            ...(vDraft.authMode!=='dsh-provider'&&vKeyInput.trim()?{apiKey:vKeyInput.trim()}:{}),
          };
          await runOp('saveVision',payload,r=>`已保存识图配置${r?.restarted?'（已热重启微信连接）':''}${!vDraft.enabled?'（注意：当前尚未打开上方「启用识图」开关，打开后即可生效）':''}。`);
        }},
          h('div',{className:'yuyu-setting-list'},
            h(SwitchRow,{checked:vDraft.enabled,onChange:v=>{setVTestRes(null);setVDraft({...vDraft,enabled:v});},label:'启用识图（自动理解对方发来的图片、表情包与长截图；已接入微信时将同步开启图片采集）'})),
          h('div',{className:'yuyu-row',style:{marginTop:8,flexWrap:'wrap',gap:10}},
            h('label',{className:'yuyu-num-field',style:{flex:'1 1 200px'}},
              h('span',null,'凭据方式'),
              h('select',{className:'yuyu-input',value:vDraft.authMode,onChange:e=>{
                const nextMode=e.target.value;
                setVTestRes(null);
                setVKeyInput('');
                const hasDshEntry=nextMode==='dsh-provider'&&vDraft.provider&&dshProviders.some(p=>p.id===vDraft.provider&&p.models?.some(m=>m.id===vDraft.model));
                const nextProvider=nextMode==='dsh-provider'?(hasDshEntry?vDraft.provider:''):'';
                const nextModel=nextMode==='dsh-provider'?(hasDshEntry?vDraft.model:'auto'):(vDraft.model==='auto'?'qwen-vl-max-latest':vDraft.model);
                setVDraft({...vDraft,authMode:nextMode,provider:nextProvider,model:nextModel});
              }},
                h('option',{value:'dsh-provider'},'复用 DSH 已配置多模态模型（免填 Key）'),
                h('option',{value:'local-key'},'独立 OpenAI 兼容接口（本机 0600 密钥）'),
                visionSlot?.hasLegacyKeyFile?h('option',{value:'file'},'兼容旧 apiKeyFile 文件'):null)),
            vDraft.authMode==='dsh-provider'
              ?h('label',{className:'yuyu-num-field',style:{flex:'2 1 260px'}},
                  h('span',null,'DSH 识图模型'),
                  h('select',{className:'yuyu-input',
                    value:routeKey(vDraft.provider,vDraft.model||'auto'),
                    onChange:e=>{
                      const r=parseRouteKey(e.target.value);
                      setVTestRes(null);
                      setVDraft({...vDraft,provider:r.provider,model:r.model});
                    }},
                    ...renderModelOptions(routeKey(vDraft.provider,vDraft.model||'auto'),'跟随 DSH 默认模型（需支持识图）',{markVision:true})))
              :h('label',{className:'yuyu-num-field',style:{flex:'1 1 200px'}},
                  h('span',null,'识图模型名'),
                  h('input',{className:'yuyu-input',value:vDraft.model,placeholder:'如 qwen-vl-max-latest / gpt-4o-mini',
                    onChange:e=>{setVTestRes(null);setVDraft({...vDraft,model:e.target.value});},maxLength:120}))),
          vDraft.authMode!=='dsh-provider'?h('div',{className:'yuyu-row',style:{marginTop:8,flexWrap:'wrap',gap:10}},
            h('label',{className:'yuyu-num-field',style:{flex:'2 1 260px'}},
              h('span',null,'接口地址 (Base URL)'),
              h('input',{className:'yuyu-input',value:vDraft.baseUrl,placeholder:'https://dashscope.aliyuncs.com/compatible-mode/v1',
                onChange:e=>{
                  const nextUrl=e.target.value;
                  setVTestRes(null);
                  if(originOfUrl(nextUrl)!==originOfUrl(vDraft.baseUrl))setVKeyInput('');
                  setVDraft({...vDraft,baseUrl:nextUrl});
                },maxLength:300})),
            h('label',{className:'yuyu-num-field',style:{flex:'1 1 220px'}},
              h('span',null,'本机 API Key'),
              h('input',{className:'yuyu-input',type:'password',autoComplete:'off',value:vKeyInput,
                placeholder:(originOfUrl(vDraft.baseUrl)&&originOfUrl(visionSlot?.baseUrl)&&originOfUrl(vDraft.baseUrl)!==originOfUrl(visionSlot?.baseUrl))
                  ?'接口地址已变更，请填写新供应商 API Key'
                  :(vDraft.authMode==='file'
                    ?'填写新 Key 保存后将自动切换为本机 0600 专属密钥'
                    :(visionSlot?.keyConfigured?`已保存 ${visionSlot.keyHint||'••••'}（留空不改）`:'粘贴 API Key（仅存本机 0600 文件）')),
                onChange:e=>{setVTestRes(null);setVKeyInput(e.target.value);},maxLength:256}))):null,
          h('div',{className:'yuyu-num-grid',style:{marginTop:8}},
            h(NumField,{label:'每回合最多',min:1,max:10,value:vDraft.maxPerTurn,onChange:v=>setVDraft({...vDraft,maxPerTurn:v}),unit:'张'}),
            h(NumField,{label:'缓存',min:0,max:1440,value:vDraft.cacheMinutes,onChange:v=>setVDraft({...vDraft,cacheMinutes:v}),unit:'分钟'}),
            h(NumField,{label:'截图转写上限',min:200,max:2000,step:50,value:vDraft.screenshotChars,onChange:v=>setVDraft({...vDraft,screenshotChars:v}),unit:'字',width:78})),
          vTestRes?h('div',{className:vTestRes.ok?'yuyu-banner':'yuyu-alert yuyu-banner',role:'status',style:{marginTop:8,marginBottom:0,background:vTestRes.ok?'rgba(56,142,108,0.1)':undefined}},
            h(Icon,{name:vTestRes.ok?'check':'alert',size:14}),
            h('span',null,vTestRes.ok
              ?`识图连通正常（${vTestRes.ms??0} ms）：${vTestRes.text||'已收到描述'}${!vDraft.enabled?'（尚未打开上方「启用识图」开关，打开并保存后才会在聊天中生效）':''}`
              :`识图测试未通过（${vTestRes.ms??0} ms）：${visionError(vTestRes.error)||vTestRes.error||'未知错误'}`)):null,
          h('div',{className:'yuyu-form-footer',style:{marginTop:10}},
            h('button',{className:'yuyu-btn','data-primary':true,type:'submit',disabled:!!busyOp},
              h(Icon,{name:'check',size:14}),busyOp==='saveVision'?'保存中…':'保存识图配置'),
            h('button',{className:'yuyu-btn',type:'button',disabled:!!busyOp,onClick:()=>void runOp('testVision',{
              enabled:true,authMode:vDraft.authMode,
              provider:vDraft.authMode==='dsh-provider'?vDraft.provider:'',
              model:vDraft.model.trim(),baseUrl:vDraft.baseUrl.trim(),
              ...(vDraft.authMode!=='dsh-provider'&&vKeyInput.trim()?{apiKey:vKeyInput.trim()}:{}),
            })},h(Icon,{name:'activity',size:14}),busyOp==='testVision'?'测试中…':'测试连通'),
            vDraft.authMode==='local-key'&&visionSlot?.keyConfigured
              ?h('button',{className:'yuyu-btn','data-tone':'danger',type:'button',disabled:!!busyOp,
                  onClick:()=>void runOp('saveVision',{clearApiKey:true},'已清除本机保存的识图 Key。')},'清除已存 Key')
              :null)):h('p',{className:'yuyu-muted'},'正在读取识图配置…')),

      // 3. 4 项后台轻任务模型
      h(Card,{title:'3 · 后台轻任务模型（4 项可一键统一配置）',icon:'cpu',
        right:h(Tag,{tone:'info'},'推荐选便宜快速的轻量模型')},
        h('div',{className:'yuyu-subcard',style:{marginBottom:12,display:'flex',flexWrap:'wrap',alignItems:'center',gap:10}},
          h('strong',{style:{fontSize:13}},'一键套用同一轻量模型到全部 4 项：'),
          h('select',{className:'yuyu-input','aria-label':'批量轻量模型',style:{flex:'1 1 240px'},value:batchRoute,onChange:e=>setBatchRoute(e.target.value)},
            ...renderModelOptions(batchRoute,'全部恢复跟随 DSH 默认 (auto)')),
          h('button',{type:'button',className:'yuyu-btn','data-primary':true,disabled:!!busyOp,onClick:()=>{
            const parsed=parseRouteKey(batchRoute);
            const payload=parsed.model==='auto'||!parsed.provider
              ?{mode:'auto'}:{mode:'custom',provider:parsed.provider,model:parsed.model};
            const bgTitles=Object.fromEntries(bgMeta.map(([k,lbl])=>[k,lbl]));
            void runOp('applyBackgroundAll',payload,r=>{
              const okList=(r?.applied??[]).map(k=>bgTitles[k]??k).join('、')||'无';
              const skipList=(r?.skipped??[]).map(s=>`${bgTitles[s.task]??s.task}（${s.reason}）`).join('、');
              return `已批量套用到：${okList}${skipList?`；已跳过：${skipList}`:''}。`;
            });
          }},h(Icon,{name:'sparkle',size:13}),busyOp==='applyBackgroundAll'?'套用中…':'一键套用到全部 4 项')),
        bgDraft?h('div',{style:{display:'flex',flexDirection:'column',gap:10}},
          ...bgMeta.map(([task,label,needsWechat,desc])=>{
            const cur=bgDraft[task]??{route:'auto'};
            const disabledTask=needsWechat&&!hasWechat;
            const slotInfo=bgSlot?.[task]??{};
            return h('div',{key:task,className:'yuyu-subcard',style:{display:'flex',flexWrap:'wrap',alignItems:'center',justifyContent:'space-between',gap:8}},
              h('div',{style:{flex:'1 1 220px',minWidth:180}},
                h('div',{style:{display:'flex',alignItems:'center',gap:6}},
                  h('strong',null,label),
                  disabledTask?h(Tag,{tone:'idle'},'需先接入微信'):h(Tag,{tone:slotInfo.mode==='custom'?'ok':'info'},slotInfo.mode==='custom'?`${slotInfo.provider}/${slotInfo.model}`:'跟随默认')),
                h('div',{className:'yuyu-muted',style:{fontSize:12,marginTop:2}},desc)),
              h('div',{style:{display:'flex',flexWrap:'wrap',alignItems:'center',gap:6}},
                task==='wakeJudge'
                  ?h('select',{className:'yuyu-input','aria-label':'唤醒判定模式',disabled:disabledTask||!!busyOp,
                      value:cur.judgeMode??'rules',
                      onChange:e=>setBgDraft({...bgDraft,wakeJudge:{...cur,judgeMode:e.target.value}})},
                      h('option',{value:'rules'},'纯规则（零消耗）'),
                      h('option',{value:'rules+model'},'规则 + 轻模型复判'))
                  :null,
                h('select',{className:'yuyu-input','aria-label':label+'模型',disabled:disabledTask||!!busyOp,style:{minWidth:200},
                  value:cur.route??'auto',
                  onChange:e=>setBgDraft({...bgDraft,[task]:{...cur,route:e.target.value}})},
                  ...renderModelOptions(cur.route??'auto','跟随 DSH 默认 (auto)')),
                h('button',{type:'button',className:'yuyu-btn','data-size':'sm',disabled:disabledTask||!!busyOp,onClick:()=>{
                  const parsed=parseRouteKey(cur.route);
                  const payload={
                    task,
                    ...(task==='wakeJudge'?{judgeMode:cur.judgeMode??'rules'}:{}),
                    ...(parsed.model==='auto'||!parsed.provider?{mode:'auto'}:{mode:'custom',provider:parsed.provider,model:parsed.model}),
                  };
                  void runOp('saveBackground',payload,`已更新「${label}」模型。`);
                }},busyOp==='saveBackground'?'保存中…':'保存')));
          })):h('p',{className:'yuyu-muted'},'正在读取后台任务模型…')),

      // 4. 可选向量模型 & B 站拟稿模型
      h(Card,{title:'4 · 可选向量召回（Embedding）与 B 站拟稿模型',icon:'memory',
        right:h(Tag,{tone:'ok'},'可选 · 不配也能正常启动')},
        h('p',{className:'yuyu-muted',style:{margin:'0 0 10px'}},
          '向量检索仅用于语义增强召回。未配置或关闭时，羽羽自动使用原生关键词词法召回，完全不影响启动与日常对话。'),
        embDraft?h('form',{className:'yuyu-subcard',onSubmit:async e=>{
          e.preventDefault();
          const cloudModel=embDraft.model.trim();
          const cloudSpace=embDraft.modelSpace.trim()||(cloudModel?`${cloudModel}@cloud-v1`:'');
          const localModel=embDraft.localModel.trim();
          const localSpace=embDraft.localModelSpace.trim()||(localModel?`${localModel}@local-v1`:'');
          const payload={
            mode:embDraft.mode,
            activeProvider:embDraft.activeProvider,
            ...(embDraft.mode==='cloud'?{
              provider:embDraft.activeProvider,
              endpoint:embDraft.endpoint.trim(),
              model:cloudModel,
              modelSpace:cloudSpace,
              ...(embKeyInput.trim()?{apiKey:embKeyInput.trim()}:{}),
            }:embDraft.mode==='local'?{
              localEndpoint:embDraft.localEndpoint.trim(),
              localModel,
              localModelSpace:localSpace,
            }:{}),
            ...(Number.isSafeInteger(embSlot?.configVersion)?{expectedConfigVersion:embSlot.configVersion}:{}),
          };
          await runOp('saveEmbedding',payload,'已更新向量召回配置。');
        }},
          h('div',{className:'yuyu-row',style:{flexWrap:'wrap',gap:10}},
            h('label',{className:'yuyu-num-field',style:{flex:'1 1 180px'}},
              h('span',null,'向量模式'),
              h('select',{className:'yuyu-input',value:embDraft.mode,onChange:e=>setEmbDraft({...embDraft,mode:e.target.value})},
                h('option',{value:'disabled'},'关闭（纯词法召回 · 零额外费用）'),
                h('option',{value:'cloud'},'云端向量（阿里云 / SiliconFlow / 智谱 / OpenAI / 自定义）'),
                h('option',{value:'local'},'本机向量（Ollama / OpenAI 兼容本地服务）'))),
            embDraft.mode==='cloud'?h('label',{className:'yuyu-num-field',style:{flex:'1 1 160px'}},
              h('span',null,'云端供应商'),
              h('select',{className:'yuyu-input',value:embDraft.activeProvider,onChange:e=>{
                const nextAp=e.target.value;
                const pObj=embSlot?.providers?.[nextAp]??{};
                setEmbKeyInput('');
                setEmbDraft({...embDraft,activeProvider:nextAp,endpoint:pObj.endpoint??'',model:pObj.model??'',modelSpace:pObj.modelSpace??''});
              }},
                h('option',{value:'alibaba'},'阿里云 DashScope'),
                h('option',{value:'siliconflow'},'硅基流动 SiliconFlow'),
                h('option',{value:'zhipu'},'智谱 AI'),
                h('option',{value:'openai'},'OpenAI'),
                h('option',{value:'custom'},'自定义 OpenAI 兼容'))):null),
          embDraft.mode==='cloud'?h('div',{className:'yuyu-row',style:{marginTop:8,flexWrap:'wrap',gap:10}},
            h('label',{className:'yuyu-num-field',style:{flex:'2 1 220px'}},
              h('span',null,'向量 Endpoint'),
              h('input',{className:'yuyu-input',value:embDraft.endpoint,placeholder:'https://dashscope.aliyuncs.com/compatible-mode/v1/embeddings',onChange:e=>{
                const nextEp=e.target.value;
                if(originOfUrl(nextEp)!==originOfUrl(embDraft.endpoint))setEmbKeyInput('');
                setEmbDraft({...embDraft,endpoint:nextEp});
              }})),
            h('label',{className:'yuyu-num-field',style:{flex:'1 1 140px'}},
              h('span',null,'向量模型'),
              h('input',{className:'yuyu-input',value:embDraft.model,placeholder:'text-embedding-v3',onChange:e=>setEmbDraft({...embDraft,model:e.target.value})})),
            h('label',{className:'yuyu-num-field',style:{flex:'1 1 160px'}},
              h('span',null,'模型空间名'),
              h('input',{className:'yuyu-input',value:embDraft.modelSpace,placeholder:'留空自动按模型名生成',onChange:e=>setEmbDraft({...embDraft,modelSpace:e.target.value})})),
            h('label',{className:'yuyu-num-field',style:{flex:'1 1 180px'}},
              h('span',null,'API Key'),
              h('input',{className:'yuyu-input',type:'password',autoComplete:'off',value:embKeyInput,placeholder:embSlot?.providers?.[embDraft.activeProvider]?.hasKey?'已配置（留空不改）':'填入向量 API Key',onChange:e=>setEmbKeyInput(e.target.value)}))):null,
          embDraft.mode==='local'?h('div',{className:'yuyu-row',style:{marginTop:8,flexWrap:'wrap',gap:10}},
            h('label',{className:'yuyu-num-field',style:{flex:'2 1 220px'}},
              h('span',null,'本机 Endpoint'),
              h('input',{className:'yuyu-input',value:embDraft.localEndpoint,placeholder:'http://127.0.0.1:11434/v1/embeddings',onChange:e=>setEmbDraft({...embDraft,localEndpoint:e.target.value})})),
            h('label',{className:'yuyu-num-field',style:{flex:'1 1 150px'}},
              h('span',null,'本机模型名'),
              h('input',{className:'yuyu-input',value:embDraft.localModel,placeholder:'bge-m3 / nomic-embed-text',onChange:e=>setEmbDraft({...embDraft,localModel:e.target.value})})),
            h('label',{className:'yuyu-num-field',style:{flex:'1 1 160px'}},
              h('span',null,'本机空间名'),
              h('input',{className:'yuyu-input',value:embDraft.localModelSpace,placeholder:'留空自动按模型名生成',onChange:e=>setEmbDraft({...embDraft,localModelSpace:e.target.value})}))):null,
          h('div',{className:'yuyu-form-footer',style:{marginTop:10}},
            h('button',{type:'submit',className:'yuyu-btn','data-primary':true,disabled:!!busyOp},
              h(Icon,{name:'check',size:13}),busyOp==='saveEmbedding'?'保存中…':'保存向量设置'))):null,

        biliSlot?.active
          ?h('div',{className:'yuyu-subcard',style:{marginTop:12,display:'flex',flexWrap:'wrap',alignItems:'center',justifyContent:'space-between',gap:8}},
              h('div',null,
                h('strong',null,'B 站公开拟稿模型'),
                h('div',{className:'yuyu-muted',style:{fontSize:12}},'仅用于 B 站扩展公开评论与回复拟稿；未单独指定时跟随 DSH 默认模型。')),
              h('div',{style:{display:'flex',alignItems:'center',gap:6}},
                h('select',{className:'yuyu-input','aria-label':'B 站拟稿模型',value:biliRoute,onChange:e=>setBiliRoute(e.target.value)},
                  ...renderModelOptions(biliRoute,'跟随 DSH 默认 (auto)')),
                h('button',{type:'button',className:'yuyu-btn','data-size':'sm',disabled:!!busyOp,onClick:()=>{
                  const parsed=parseRouteKey(biliRoute);
                  const payload=parsed.model==='auto'||!parsed.provider?{mode:'auto'}:{mode:'custom',provider:parsed.provider,model:parsed.model};
                  void runOp('saveBiliDraft',payload,'已更新 B 站拟稿模型。');
                }},busyOp==='saveBiliDraft'?'保存中…':'保存')))
          :h('p',{className:'yuyu-muted',style:{margin:'10px 0 0',fontSize:12}},'B 站内置扩展当前未启用；启用后将在此处显示「B 站拟稿模型」配置项。')));
  };

  // ================================ 086-wechat-wizard.js ================================
  // ---------------------------------------------------------------- 分区 6B：微信一键接入向导（Plan C 在线/离线驱动 + 目录/密钥 + 聊天勾选）
  const WechatWizardPanel=({data,onRefresh})=>{
    const [status,setStatus]=React.useState(null);
    const [loading,setLoading]=React.useState(false);
    const [busyOp,setBusyOp]=React.useState('');
    const [notice,setNotice]=React.useState('');
    const [err,setErr]=React.useState('');

    // Step 1: Python & 驱动
    const [selectedPython,setSelectedPython]=React.useState('');
    const [offlinePath,setOfflinePath]=React.useState('');

    // Step 2: 微信目录 & keys.json
    const [customDbRoot,setCustomDbRoot]=React.useState('');
    const [scanResult,setScanResult]=React.useState(null);
    const [selectedAccountKey,setSelectedAccountKey]=React.useState('');
    const [keysPathInput,setKeysPathInput]=React.useState('');
    const [keysJsonInput,setKeysJsonInput]=React.useState('');

    // Step 3: 聊天发现 & 勾选
    const [discovered,setDiscovered]=React.useState(null);
    const [chatFilter,setChatFilter]=React.useState('');
    const [ownerChatId,setOwnerChatId]=React.useState('');
    const [selectedPeers,setSelectedPeers]=React.useState({});
    const [selectedGroups,setSelectedGroups]=React.useState({});
    const [startNow,setStartNow]=React.useState(true);
    const [wizardBaseVersion,setWizardBaseVersion]=React.useState(null);

    const loadStatus=React.useCallback(async signal=>{
      setLoading(true);
      try{
        const res=await call('wechatWizard',{values:{op:'status'}},signal);
        if(signal?.aborted)return;
        setStatus(res);
        if(res?.pythonPath){
          const list=Array.isArray(res.pythons)?res.pythons:[];
          const isReady=p=>Boolean(p&&p.workerCompatible!==false&&p.installed&&p.dbImportable&&p.uiaImportable);
          setSelectedPython(prev=>{
            if(!prev)return res.pythonPath;
            const prevInfo=list.find(p=>p.pythonPath===prev);
            const nextInfo=list.find(p=>p.pythonPath===res.pythonPath);
            if((!isReady(prevInfo)&&isReady(nextInfo))||res.installJob?.state==='done')return res.pythonPath;
            return prev;
          });
        }
      }catch(e){
        if(!signal?.aborted&&e?.name!=='AbortError')setErr(e?.message||'读取微信向导状态失败');
      }finally{
        if(!signal?.aborted)setLoading(false);
      }
    },[]);

    React.useEffect(()=>{
      const ac=new AbortController();
      loadStatus(ac.signal);
      return()=>ac.abort();
    },[]);

    const jobState=status?.installJob?.state??'idle';
    React.useEffect(()=>{
      if(jobState!=='running')return;
      const ac=new AbortController();
      const timer=setInterval(()=>void loadStatus(ac.signal),1800);
      return()=>{ac.abort();clearInterval(timer);};
    },[jobState,loadStatus]);

    const runWizard=async(op,values,onSuccess)=>{
      setBusyOp(op);setErr('');setNotice('');
      try{
        const res=await call('wechatWizard',{values:{op,...values}});
        if(res?.ok===false){
          setErr((res.error||'操作未完成')+(res.hint?`（${res.hint}）`:''));
          return res;
        }
        if(onSuccess)onSuccess(res);
        await loadStatus();
        return res;
      }catch(e){
        setErr(e?.message||'向导操作失败');
        return null;
      }finally{
        setBusyOp('');
      }
    };

    const uploadOfflineDriver=async file=>{
      if(!file)return;
      setBusyOp('uploadDriver');setErr('');setNotice('');
      try{
        const isZip=/\.zip$/i.test(file.name)&&!/[\\/\0\r\n]/.test(file.name);
        const isWhl=/^[\w.+-]+\.whl$/i.test(file.name);
        if(!isZip&&!isWhl){
          throw new Error('仅支持 .zip（任意文件名）或标准英文名 .whl 离线驱动包');
        }
        const response=await fetch('/api/yuyu/wizard-upload',{
          method:'POST',
          headers:{
            'content-type':'application/octet-stream',
            'x-yuyu-management':'1',
            'x-yuyu-filename':encodeURIComponent(file.name),
            ...(selectedPython?{'x-yuyu-python-path':encodeURIComponent(selectedPython)}:{}),
          },
          body:file,
        });
        const value=await response.json();
        if(!response.ok||value?.ok===false)throw new Error(value?.error||'离线包上传安装失败');
        setNotice(`已接收离线驱动包 ${file.name}，正在隔离虚拟环境中校验安装…`);
        await loadStatus();
      }catch(e){
        setErr(e?.message||'离线驱动包上传失败');
      }finally{
        setBusyOp('');
      }
    };

    const importKeysFile=async file=>{
      if(!file)return;
      try{
        const text=await file.text();
        await runWizard('importKeys',{keysJson:text,...(currentAccount?.accountId?{accountId:currentAccount.accountId}:{})},res=>{
          setNotice(`已导入 ${res.keyCount} 把本地数据库密钥（已以当前用户专属 0600 权限保存）。`);
        });
      }catch(e){
        setErr(e?.message||'读取本地 keys.json 失败');
      }
    };

    const resetDiscovered=()=>{
      setDiscovered(null);
      setOwnerChatId('');
      setSelectedPeers({});
      setSelectedGroups({});
    };
    const selectAccount=nextKey=>{
      if(nextKey!==selectedAccountKey)resetDiscovered();
      setSelectedAccountKey(nextKey);
    };

    const accounts=Array.isArray(scanResult?.accounts)?scanResult.accounts:[];
    const currentAccount=accounts.find(a=>`${a.dbRoot}::${a.accountDirectory}`===selectedAccountKey)??accounts[0]??null;
    const effectiveAccount=currentAccount??status?.boundAccount??null;
    const driver=status?.driver??{installed:false};
    const driverReady=Boolean(driver.installed&&driver.dbImportable&&driver.uiaImportable&&driver.workerCompatible!==false);
    const pythons=Array.isArray(status?.pythons)?status.pythons:[];
    const installJob=status?.installJob??{state:'idle',logs:[]};

    const filterText=chatFilter.trim().toLowerCase();
    const privList=(discovered?.privateChats??[]).filter(c=>!filterText||(c.name||'').toLowerCase().includes(filterText)||(c.chatId||'').toLowerCase().includes(filterText));
    const grpList=(discovered?.groups??[]).filter(g=>!filterText||(g.name||'').toLowerCase().includes(filterText)||(g.chatId||'').toLowerCase().includes(filterText));

    const togglePeer=chatId=>{
      setSelectedPeers(prev=>{
        const nextChecked=!prev[chatId];
        if(!nextChecked&&chatId===ownerChatId)setOwnerChatId('');
        return {...prev,[chatId]:nextChecked};
      });
    };
    const toggleGroup=chatId=>setSelectedGroups(prev=>({...prev,[chatId]:!prev[chatId]}));
    const pickOwner=chatId=>{
      setOwnerChatId(chatId);
      setSelectedPeers(prev=>({...prev,[chatId]:true}));
    };

    return h('div',{id:'yuyu-sec-wechat-wizard',style:{display:'flex',flexDirection:'column',gap:14}},
      h(Card,{title:'微信一键接入向导（3 步零命令行）',icon:'wechat',
        right:h('div',{className:'yuyu-row'},
          h(Tag,{tone:status?.hasConfig?'ok':'info'},status?.hasConfig?`已配置 · ${runtimeStates[status.bridgeState]??status.bridgeState}`:'尚未接入微信'),
          h('button',{type:'button',className:'yuyu-btn','data-size':'sm',disabled:loading||!!busyOp,onClick:()=>void loadStatus()},
            h(Icon,{name:'refresh',size:13}),loading?'检测中…':'重新检测'))},
        h('p',{className:'yuyu-muted',style:{margin:0}},
          '不用接微信也能直接在 DSH 中与「羽羽（日常聊天）」对话并使用原生记忆；如需让羽羽在微信中零焦点回复消息，按下面 3 步完成配置即可。'),
        notice?h('div',{className:'yuyu-banner',role:'status',style:{marginTop:10,marginBottom:0,background:'rgba(56,142,108,0.1)',borderColor:'rgba(56,142,108,0.35)'}},
          h(Icon,{name:'check',size:14}),h('span',null,notice)):null,
        err?h('div',{className:'yuyu-alert yuyu-banner',role:'alert',style:{marginTop:10,marginBottom:0}},
          h(Icon,{name:'alert',size:14}),h('span',null,err)):null),

      // Step 1 · Python 与驱动安装
      h(Card,{title:'第 1 步 · 准备 Python 环境与开源微信驱动',icon:'download',
        right:h(Tag,{tone:driverReady?'ok':(installJob.state==='running'?'info':'warn')},
          driverReady?`驱动就绪 v${driver.version||''}`:(installJob.state==='running'?'正在安装…':'待安装驱动'))},
        h('p',{className:'yuyu-muted',style:{margin:'0 0 10px'}},
          '驱动使用开源依赖 wechatauto-replica（Apache-2.0，不随插件本体打包），自动复用 DSH 内置 Python 3.12 并在 ~/.dsh/yuyu-v3/venv 隔离安装，不污染系统环境。'),
        h('div',{className:'yuyu-row',style:{flexWrap:'wrap',gap:10,marginBottom:10}},
          h('label',{className:'yuyu-num-field',style:{flex:'1 1 300px'}},
            h('span',null,'Python 解释器'),
            h('select',{className:'yuyu-input',value:selectedPython,onChange:e=>setSelectedPython(e.target.value)},
              pythons.length===0?h('option',{value:''},'未检测到本机 Python 3.12'):null,
              ...pythons.map(p=>h('option',{key:p.pythonPath,value:p.pythonPath},
                `${p.pythonVersion||'?'} · ${p.installed?`已装驱动 v${p.version}`:'未装驱动'}${p.workerCompatible===false?'（版本不兼容）':''} — ${p.pythonPath}`))))),
        h('div',{className:'yuyu-row',style:{flexWrap:'wrap',gap:8}},
          h('button',{type:'button',className:'yuyu-btn','data-primary':!driverReady,disabled:!!busyOp||installJob.state==='running',
            onClick:()=>void runWizard('installDriver',{mode:'online',...(selectedPython?{pythonPath:selectedPython}:{})},()=>setNotice('已开始在线安装驱动（国内镜像优先）…'))},
            h(Icon,{name:'download',size:14}),installJob.state==='running'?'正在安装…':(driverReady?'重新安装 / 修复驱动':'在线一键安装驱动（国内镜像优先）')),
          driverReady?h('button',{type:'button',className:'yuyu-btn',disabled:!!busyOp||installJob.state==='running',
            onClick:()=>void runWizard('installDriver',{mode:'online',upgrade:true,...(selectedPython?{pythonPath:selectedPython}:{})},()=>setNotice('已开始检查并更新驱动…'))},
            h(Icon,{name:'refresh',size:13}),'一键检查更新'):null),
        h('div',{className:'yuyu-subcard',style:{marginTop:10}},
          h('strong',{style:{fontSize:13}},'或：离线一键导入本地驱动包（.whl / .zip）'),
          h('div',{className:'yuyu-row',style:{marginTop:8,flexWrap:'wrap',gap:8}},
            h('label',{className:'yuyu-btn','data-size':'sm',style:{cursor:'pointer'}},
              h(Icon,{name:'download',size:13}),busyOp==='uploadDriver'?'上传中…':'选择 .whl / .zip 文件上传安装',
              h('input',{type:'file',accept:'.whl,.zip',style:{display:'none'},disabled:!!busyOp||installJob.state==='running',
                onChange:e=>{const f=e.target.files?.[0];e.target.value='';void uploadOfflineDriver(f);}})),
            h('input',{className:'yuyu-input',style:{flex:'1 1 240px'},placeholder:'或填写本机 .whl / .zip 完整路径',value:offlinePath,onChange:e=>setOfflinePath(e.target.value)}),
            h('button',{type:'button',className:'yuyu-btn','data-size':'sm',disabled:!offlinePath.trim()||!!busyOp||installJob.state==='running',
              onClick:()=>void runWizard('installDriver',{mode:'offline',filePath:offlinePath.trim(),...(selectedPython?{pythonPath:selectedPython}:{})},()=>setNotice('已开始从本机路径离线安装驱动…'))},
              '离线路径安装'))),
        installJob.state!=='idle'?h('div',{className:'yuyu-subcard',style:{marginTop:10}},
          h('div',{className:'yuyu-row',style:{justifyContent:'space-between'}},
            h('strong',null,'安装进度：',installJob.step||installJob.state),
            h(Tag,{tone:installJob.state==='done'?'ok':(installJob.state==='error'?'err':'info')},installJob.state)),
          installJob.error?h('p',{style:{color:'var(--yuyu-err)',margin:'6px 0 0',fontSize:12}},installJob.error):null,
          Array.isArray(installJob.logs)&&installJob.logs.length
            ?h('p',{className:'yuyu-muted',style:{margin:'6px 0 0',fontSize:12}},installJob.logs.slice(-4).join(' → ')):null):null),

      // Step 2 · 扫描微信目录 & 一键自动连接（或手动导入 keys.json）
      h(Card,{title:'第 2 步 · 扫描微信账号并一键连接（自动获取密钥）',icon:'shield',
        right:h(Tag,{tone:status?.hasKeys?'ok':'warn'},status?.hasKeys?'微信密钥已就绪':'待连接微信')},
        h('div',{className:'yuyu-row',style:{flexWrap:'wrap',gap:8,marginBottom:10}},
          h('button',{type:'button',className:'yuyu-btn','data-primary':driverReady&&!scanResult,disabled:!!busyOp,
            onClick:()=>void runWizard('scanWechat',{...(selectedPython?{pythonPath:selectedPython}:{}),...(customDbRoot.trim()?{dbRoot:customDbRoot.trim()}:{})},res=>{
              setScanResult(res);
              resetDiscovered();
              if(res.accounts?.length){
                const first=res.accounts[0];
                setSelectedAccountKey(`${first.dbRoot}::${first.accountDirectory}`);
                setNotice(`发现 ${res.accounts.length} 个本地微信账号目录，请点下方「一键自动连接已登录微信」。`);
              }else{
                setSelectedAccountKey('');
                setNotice('未在默认路径找到 xwechat_files，可在右侧手动填入微信数据根目录后重试。');
              }
            })},h(Icon,{name:'search',size:14}),busyOp==='scanWechat'?'扫描中…':'自动扫描本机微信目录'),
          h('input',{className:'yuyu-input',style:{flex:'1 1 240px'},placeholder:'可选：自定义 xwechat_files 路径（留空自动探测）',value:customDbRoot,onChange:e=>setCustomDbRoot(e.target.value)})),
        accounts.length>0?h('div',{style:{display:'flex',flexDirection:'column',gap:6,marginBottom:10}},
          ...accounts.map(acc=>{
            const k=`${acc.dbRoot}::${acc.accountDirectory}`;
            const checked=currentAccount&&`${currentAccount.dbRoot}::${currentAccount.accountDirectory}`===k;
            return h('label',{key:k,className:'yuyu-subcard',style:{display:'flex',alignItems:'center',gap:8,cursor:'pointer'}},
              h('input',{type:'radio',name:'yuyu-wx-acc',checked:!!checked,onChange:()=>selectAccount(k)}),
              h('div',{style:{minWidth:0}},
                h('strong',null,acc.accountId),' ',
                acc.isActive?h(Tag,{tone:'ok'},'当前已登录'):null,
                acc.isActive?' ':null,
                h(Tag,{tone:acc.hasMessageDb?'ok':'warn'},acc.hasMessageDb?'含消息库':'未见消息库'),
                h('div',{className:'yuyu-muted',style:{fontSize:12,overflowWrap:'anywhere'}},`${acc.dbRoot}\\${acc.accountDirectory}`)));
          })):null,
        h('div',{className:'yuyu-subcard'},
          h('div',{className:'yuyu-row',style:{justifyContent:'space-between',flexWrap:'wrap',gap:6}},
            h('strong',{style:{fontSize:13}},'自动读取当前已登录微信的本地数据库密钥'),
            status?.hasKeys?h(Tag,{tone:'ok'},`已就绪：${status.keysFile}`):null),
          h('p',{className:'yuyu-muted',style:{margin:'4px 0 10px',fontSize:12}},
            '与鲸鲸相同，直接调用第 1 步安装的 wechatauto-replica 从本机已登录微信自动读取并校验数据库密钥（首次约 10~25 秒，优先复用已有缓存），并以仅当前用户可读（0600）权限保存；日常后台运行仅只读该绑定密钥，不会静默串号。'),
          h('div',{className:'yuyu-row',style:{flexWrap:'wrap',gap:8}},
            h('button',{type:'button',className:'yuyu-btn','data-primary':driverReady&&!!currentAccount&&!status?.hasKeys,
              disabled:!driverReady||!currentAccount||!!busyOp,
              onClick:()=>void runWizard('extractKeys',{
                ...(selectedPython?{pythonPath:selectedPython}:{}),
                dbRoot:currentAccount.dbRoot,
                accountDirectory:currentAccount.accountDirectory,
              },res=>{
                if(res?.accountDirectory&&currentAccount?.dbRoot){
                  const nextKey=`${currentAccount.dbRoot}::${res.accountDirectory}`;
                  if(nextKey!==selectedAccountKey||res?.switchedAccount)resetDiscovered();
                  setSelectedAccountKey(nextKey);
                }
                if(res?.switchedAccount&&res?.accountId){
                  setNotice(`检测到当前微信实际登录的是 ${res.accountId}，已自动切换到该账号并保存 ${res.keyCount} 把密钥（0600 专属权限），现在可以直接进入第 3 步！`);
                }else{
                  setNotice(`已自动读取并保存 ${res.keyCount} 把本地微信数据库密钥（0600 专属权限），可以进入第 3 步读取聊天列表！`);
                }
              })},
              h(Icon,{name:'shield',size:14}),
              busyOp==='extractKeys'?'正在读取微信密钥（约 10~25 秒）…':(status?.hasKeys?'重新自动读取微信密钥':'一键自动连接已登录微信（自动读取密钥）')),
            !driverReady?h('span',{className:'yuyu-muted',style:{fontSize:12}},'请先完成第 1 步安装驱动'):(!currentAccount?h('span',{className:'yuyu-muted',style:{fontSize:12}},'请先点击上方「自动扫描本机微信目录」'):null)),
          h('details',{style:{marginTop:10}},
            h('summary',{className:'yuyu-muted',style:{cursor:'pointer',fontSize:12}},'高级选项：手动导入已有 keys.json（文件 / 路径 / 粘贴 JSON）'),
            status?.hasConfig&&!currentAccount
              ?h('p',{className:'yuyu-muted',style:{margin:'8px 0 0',fontSize:12}},'当前目录已绑定微信账号，手动导入前请先点击上方「自动扫描本机微信目录」以核对账号身份，避免覆盖旧账号密钥。'):null,
            h('div',{className:'yuyu-row',style:{flexWrap:'wrap',gap:8,marginTop:8}},
              h('label',{className:'yuyu-btn','data-size':'sm',style:{cursor:'pointer'}},
                h(Icon,{name:'download',size:13}),'选择本地 keys.json 文件导入',
                h('input',{type:'file',accept:'.json',style:{display:'none'},disabled:!!busyOp,
                  onChange:e=>{const f=e.target.files?.[0];e.target.value='';void importKeysFile(f);}})),
              h('input',{className:'yuyu-input',style:{flex:'1 1 220px'},placeholder:'或填写本机 keys.json 完整路径',value:keysPathInput,onChange:e=>setKeysPathInput(e.target.value)}),
              h('button',{type:'button',className:'yuyu-btn','data-size':'sm',disabled:!keysPathInput.trim()||!!busyOp,
                onClick:()=>void runWizard('importKeys',{sourcePath:keysPathInput.trim(),...(currentAccount?.accountId?{accountId:currentAccount.accountId}:{})},res=>{
                  setKeysPathInput('');
                  setNotice(`已从本机路径导入 ${res.keyCount} 把密钥。`);
                })},'路径导入')),
            h('div',{className:'yuyu-row',style:{marginTop:8,flexWrap:'wrap',gap:8,alignItems:'flex-start'}},
              h('textarea',{className:'yuyu-input',rows:2,style:{flex:'1 1 260px',fontFamily:'monospace',fontSize:12},
                placeholder:'或直接粘贴 keys.json 内容（保存后自动清空输入框）',value:keysJsonInput,onChange:e=>setKeysJsonInput(e.target.value)}),
              h('button',{type:'button',className:'yuyu-btn','data-size':'sm',disabled:!keysJsonInput.trim()||!!busyOp,
                onClick:()=>void runWizard('importKeys',{keysJson:keysJsonInput,...(currentAccount?.accountId?{accountId:currentAccount.accountId}:{})},res=>{
                  setKeysJsonInput('');
                  setNotice(`已导入 ${res.keyCount} 把密钥（0600 落盘）。`);
                })},'粘贴导入'))))),

      // Step 3 · 勾选主人与授权聊天 → 保存启动
      h(Card,{title:'第 3 步 · 勾选主人与授权聊天，保存并启动零焦点桥接',icon:'sessions',
        right:discovered?h(Tag,{tone:'ok'},`私聊 ${discovered.privateChats?.length??0} · 群聊 ${discovered.groups?.length??0}`):null},
        h('div',{className:'yuyu-row',style:{flexWrap:'wrap',gap:8,marginBottom:10}},
          h('button',{type:'button',className:'yuyu-btn','data-primary':driverReady&&status?.hasKeys&&!discovered,
            disabled:!effectiveAccount||!status?.hasKeys||!!busyOp,
            onClick:()=>{
              setWizardBaseVersion(Number.isSafeInteger(data?.configVersion)?data.configVersion:null);
              void runWizard('discoverChats',{
              ...(selectedPython?{pythonPath:selectedPython}:{}),
              dbRoot:effectiveAccount.dbRoot,
              accountDirectory:effectiveAccount.accountDirectory,
              accountId:effectiveAccount.accountId,
            },res=>{
              const sameBound=Boolean(effectiveAccount?.accountId&&(status?.boundAccountId===effectiveAccount.accountId||(!status?.boundAccountId&&status?.hasConfig)));
              const cfgChats=sameBound?status?.configuredChats:null;
              const existing=sameBound&&Array.isArray(data?.peers)?data.peers:[];
              const privList=[...(res.privateChats??[])];
              const grpList=[...(res.groups??[])];
              const privIds=new Set(privList.map(c=>c.chatId));
              const grpIds=new Set(grpList.map(g=>g.chatId));
              const prePeers={};
              const preGroups={};
              let preOwner='';
              if(cfgChats){
                for(const p of cfgChats.peers??[]){
                  if(!p?.chatId)continue;
                  prePeers[p.chatId]=true;
                  if(p.isMaster===true)preOwner=p.chatId;
                  if(!privIds.has(p.chatId)){privList.unshift({chatId:p.chatId,name:p.name||p.chatId});privIds.add(p.chatId);}
                }
                for(const g of cfgChats.groups??[]){
                  if(!g?.chatId)continue;
                  preGroups[g.chatId]=true;
                  if(!grpIds.has(g.chatId)){grpList.unshift({chatId:g.chatId,name:g.name||g.chatId});grpIds.add(g.chatId);}
                }
              }else{
                for(const p of existing){
                  if(!p?.chatId)continue;
                  if(p.chatType==='group'){
                    preGroups[p.chatId]=true;
                    if(!grpIds.has(p.chatId)){grpList.unshift({chatId:p.chatId,name:p.name||p.displayName||p.chatId});grpIds.add(p.chatId);}
                  }else{
                    prePeers[p.chatId]=true;
                    if(p.isMaster===true)preOwner=p.chatId;
                    if(!privIds.has(p.chatId)){privList.unshift({chatId:p.chatId,name:p.name||p.displayName||p.chatId});privIds.add(p.chatId);}
                  }
                }
              }
              setDiscovered({...res,privateChats:privList,groups:grpList});
              if(sameBound){
                setSelectedPeers(prePeers);
                setSelectedGroups(preGroups);
                setOwnerChatId(preOwner);
              }
              const restoredCount=Object.keys(prePeers).length+Object.keys(preGroups).length;
              setNotice(`已读取 ${privList.length} 个私聊与 ${grpList.length} 个群聊${restoredCount?`（已自动回填原有 ${restoredCount} 个已配置聊天${preOwner?'与主人绑定':''}）`:'（仅聊天身份，不含正文）'}。`);
            });}},h(Icon,{name:'sessions',size:14}),busyOp==='discoverChats'?'读取中…':'读取微信聊天与群列表'),
          !effectiveAccount?h('span',{className:'yuyu-muted',style:{fontSize:12}},'请先完成第 2 步扫描微信账号并自动读取或导入密钥'):null),
        h('p',{className:'yuyu-muted',style:{margin:'0 0 8px',fontSize:12}},'提示：刚加入的微信新群若暂未出现在列表中，请先在微信里打开该群发一句消息，再点上方「读取微信聊天与群列表」。'),
        discovered?h('div',null,
          h('input',{className:'yuyu-input',style:{width:'100%',marginBottom:10},placeholder:'搜索联系人或群聊名…',value:chatFilter,onChange:e=>setChatFilter(e.target.value)}),
          h('div',{className:'yuyu-grid-2',style:{gap:12}},
            h('div',{className:'yuyu-subcard'},
              h('strong',{style:{fontSize:13}},`私聊对象（已选 ${Object.keys(selectedPeers).filter(k=>selectedPeers[k]||k===ownerChatId).length}/20 · 单选「主人」${ownerTitleOf(data)!=='主人'?` · 对话称呼：${ownerTitleOf(data)||'按备注'}`:''}）`),
              h('div',{style:{maxHeight:220,overflowY:'auto',marginTop:8,display:'flex',flexDirection:'column',gap:6}},
                privList.length===0?h('span',{className:'yuyu-muted',style:{fontSize:12}},'无匹配私聊'):null,
                ...privList.slice(0,80).map(c=>h('div',{key:c.chatId,style:{display:'flex',alignItems:'center',justifyContent:'space-between',gap:6,fontSize:12.5}},
                  h('label',{style:{display:'flex',alignItems:'center',gap:6,cursor:'pointer',minWidth:0}},
                    h('input',{type:'checkbox',checked:!!selectedPeers[c.chatId],onChange:()=>togglePeer(c.chatId)}),
                    h('span',{style:{overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}},c.name||c.chatId)),
                  h('button',{type:'button',className:'yuyu-btn','data-size':'sm','data-primary':ownerChatId===c.chatId,
                    onClick:()=>pickOwner(c.chatId)},ownerChatId===c.chatId?'★ 主人':'设为主人'))),
                privList.length>80?h('span',{className:'yuyu-muted',style:{fontSize:11.5,marginTop:4}},`仅展示前 80 / ${privList.length} 个，请用上方搜索框快速定位其他联系人`):null)),
            h('div',{className:'yuyu-subcard'},
              h('strong',{style:{fontSize:13}},`授权群聊（已选 ${Object.keys(selectedGroups).filter(k=>selectedGroups[k]).length}/100 · 允许监听/接话的群）`),
              h('div',{style:{maxHeight:220,overflowY:'auto',marginTop:8,display:'flex',flexDirection:'column',gap:6}},
                grpList.length===0?h('span',{className:'yuyu-muted',style:{fontSize:12}},'无匹配群聊'):null,
                ...grpList.slice(0,80).map(g=>h('label',{key:g.chatId,style:{display:'flex',alignItems:'center',gap:6,cursor:'pointer',fontSize:12.5}},
                  h('input',{type:'checkbox',checked:!!selectedGroups[g.chatId],onChange:()=>toggleGroup(g.chatId)}),
                  h('span',{style:{overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}},
                    `${g.name||g.chatId}${g.memberCount?`（${g.memberCount}人）`:''}`))),
                grpList.length>80?h('span',{className:'yuyu-muted',style:{fontSize:11.5,marginTop:4}},`仅展示前 80 / ${grpList.length} 个，请用上方搜索框快速定位其他群聊`):null))),
          h('div',{className:'yuyu-setting-list',style:{marginTop:10}},
            h(SwitchRow,{checked:startNow,onChange:setStartNow,label:'保存后立即启动微信零焦点桥接'})),
          h('div',{className:'yuyu-form-footer',style:{marginTop:10}},
            h('button',{type:'button',className:'yuyu-btn','data-primary':true,disabled:!!busyOp,onClick:()=>{
              const peers=(discovered.privateChats??[])
                .filter(c=>selectedPeers[c.chatId]||c.chatId===ownerChatId)
                .map(c=>({chatId:c.chatId,name:c.name||c.chatId,isMaster:c.chatId===ownerChatId}));
              const groups=(discovered.groups??[])
                .filter(g=>selectedGroups[g.chatId])
                .map(g=>({chatId:g.chatId,name:g.name||g.chatId}));
              if(!peers.length&&!groups.length){setErr('请至少勾选一个私聊或群聊');return;}
              const sameBound=Boolean(effectiveAccount?.accountId&&(status?.boundAccountId===effectiveAccount.accountId||(!status?.boundAccountId&&status?.hasConfig)));
              if(sameBound&&Array.isArray(data?.peers)&&data.peers.length){
                const nextIds=new Set([...peers.map(p=>`private:${p.chatId}`),...groups.map(g=>`group:${g.chatId}`)]);
                const revoked=data.peers.filter(p=>p?.chatId&&!nextIds.has(`${p.chatType==='group'?'group':'private'}:${p.chatId}`));
                const prevOwner=data.peers.find(p=>p?.chatType!=='group'&&p.isMaster===true)?.chatId??'';
                const ownerChanged=Boolean(prevOwner&&prevOwner!==ownerChatId);
                if((revoked.length>0||ownerChanged)&&typeof window!=='undefined'&&typeof window.confirm==='function'){
                  const parts=[];
                  if(revoked.length>0)parts.push(`移除原有 ${revoked.length} 个已配置聊天的监听与回复权限并取消其待发草稿`);
                  if(ownerChanged)parts.push(ownerChatId?'变更主人账号绑定':'解除原有主人绑定');
                  if(!window.confirm(`本次保存将${parts.join('，并')}。确认继续保存吗？`))return;
                }
              }
              const ownerObj=peers.find(p=>p.isMaster);
              void runWizard('applyConfig',{
                ...(selectedPython?{pythonPath:selectedPython}:{}),
                dbRoot:effectiveAccount.dbRoot,
                accountDirectory:effectiveAccount.accountDirectory,
                accountId:effectiveAccount.accountId,
                ownerChatId:ownerObj?.chatId,
                ownerName:ownerObj?.name,
                selectedPeers:peers,
                selectedGroups:groups,
                startNow,
                ...(wizardBaseVersion!=null?{expectedConfigVersion:wizardBaseVersion}:{}),
              },async res=>{
                const st=res?.bridgeState??'';
                if(!res?.started){
                  setNotice('已保存 bridge.local.json（当前为暂停状态，稍后可在「总览」页点击「恢复微信」启动）。');
                }else if(st==='ready'){
                  setNotice('已保存 bridge.local.json，微信零焦点桥接已就绪！');
                }else if(st==='starting'||st==='connecting'||st==='loading-ui'){
                  setNotice('已保存 bridge.local.json，微信零焦点桥接正在后台启动准备中（请到「总览」页观察就绪状态）。');
                }else{
                  setErr(`配置已保存，但桥接当前状态为「${runtimeStates[st]??(st||'未就绪')}」，请到「总览」页查看诊断详情。`);
                }
                await onRefresh?.();
              });
            }},h(Icon,{name:'check',size:14}),busyOp==='applyConfig'?(startNow?'保存并启动中…':'保存中…'):(startNow?'保存配置并启动微信桥接':'仅保存微信配置（暂不启动）')))):null));
  };

  // ================================ 09-settings.js ================================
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

  // ================================ 10-main.js ================================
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
}});

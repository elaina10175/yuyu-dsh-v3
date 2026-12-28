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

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

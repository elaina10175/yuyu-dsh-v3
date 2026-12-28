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

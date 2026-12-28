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

import { contactBlock, contactIntervals, contactOrder, nativeOwnerText, ownerContactIntent } from '../harness/owner-contact-policy.js';
import { normalizeModelSelection } from '../harness/sessions.js';
import { isMixedReasoningReply } from '../text/meta-reply.js';
import { hasSilenceMarker } from '../text/silence.js';
import { DatabaseSync, backup } from 'node:sqlite';
import { createHash, randomUUID } from 'node:crypto';

function canonical(value) {
  if(Array.isArray(value))return value.map(canonical);
  if(value&&typeof value==='object')return Object.fromEntries(Object.keys(value).sort().map(k=>[k,canonical(value[k])]));
  return value;
}
const digest = value => createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');
const stripContextMeta = ({groupTrigger,groupAnchorId,...facts}) => facts;
const terminal = new Set(['confirmed','failed','expired','cancelled','unsupported']);
export function isUnsentReply(row) {
  if (row.status !== 'failed' && row.status !== 'cancelled') return false;
  if (row.executed_at === null) return true;
  if (row.status !== 'failed') return false;
  try { return JSON.parse(row.result)?.evidence?.kind === 'changed-memory-source'; }
  catch { return false; }
}
// 误判成 unknown 的任务要多久才允许判过期放行（与 Python 的 expire_stale_unknown 对齐）。
export const staleUnknownGraceMs = 0;
const required = (value, name) => {
  if(typeof value!=='string'||!value.trim())throw new TypeError(`${name} 必须为非空字符串`);
  return value;
};
const bubbleGapMs = 450;
export const isReservedProactiveEvent = event => event?.origin==='proactive'||String(event?.eventId??'').startsWith('proactive:');
export const inboundOriginSql = "COALESCE(json_extract(payload,'$.origin'),'')<>'proactive'";
const inboxChatSql = `json_extract(payload,'$.accountId')=? AND json_extract(payload,'$.generation')=?
  AND json_extract(payload,'$.chatType')=? AND json_extract(payload,'$.chatId')=?`;
export function validateEvent(event) {
  if(isReservedProactiveEvent(event))throw new TypeError('proactive 事件仅允许宿主内部创建');
  if(event?.version!==1)throw new TypeError('不支持的事件协议版本');
  for(const key of ['eventId','accountId','generation','chatId','senderId','sourceCursor'])required(event[key],key);
  if(!['private','group'].includes(event.chatType))throw new TypeError('无效 chatType');
  if(!['text','image','sticker','pat'].includes(event.kind)||typeof event.text!=='string')throw new TypeError('仅支持文字、图片、表情与拍一拍事件');
  if(event.groupTrigger!==undefined&&(event.chatType!=='group'||!['text','image','sticker','pat'].includes(event.kind)||
    (event.groupTrigger==='sample'&&event.kind!=='text')||
    !['mention','sample','conversation','context','pat'].includes(event.groupTrigger)||
    (event.groupTrigger==='mention'&&event.mentionedSelf!==true&&event.quoteToSelf!==true)||
    (event.groupTrigger==='pat'&&event.kind!=='pat')||
    (event.kind==='pat'&&event.groupTrigger!=='pat')))
    throw new TypeError('无效群消息触发类型');
  if(event.kind==='pat'&&!['call','play'].includes(event.patKind))throw new TypeError('无效拍一拍类型');
  if(event.kind!=='pat'&&event.patKind!==undefined)throw new TypeError('仅拍一拍事件允许 patKind');
  if(['isQuote','quotedSourceId','quotedSenderId','quoteToSelf'].some(key=>event[key]!==undefined)){
    const target=event.quotedSourceId!==undefined;
    if(event.chatType!=='group'||event.kind!=='text'||event.isQuote!==true||
      (target?(!/^wxdb:[a-f0-9]{64}$/u.test(event.quotedSourceId)||event.quotedSourceId===event.eventId||
        typeof event.quotedSenderId!=='string'||!event.quotedSenderId||
        event.quoteToSelf!==(event.quotedSenderId===event.accountId))
      :(event.quotedSenderId!==undefined||event.quoteToSelf!==undefined)))
      throw new TypeError('无效群消息引用');
  }
  if(event.groupAnchorId!==undefined&&(event.groupTrigger!=='context'||typeof event.groupAnchorId!=='string'||
    !/^wxdb:[a-f0-9]{64}$/u.test(event.groupAnchorId)||event.groupAnchorId===event.eventId))
    throw new TypeError('无效群上下文来源');
  if(event.kind==='image'||event.kind==='sticker'){
    // 取不到图也要成事件（正文降级成 [图片]/[表情]），所以 media 允许只有 error 没有 path。
    const media=event.media;
    const hasPath=typeof media?.path==='string'&&media.path;
    const hasError=typeof media?.error==='string'&&media.error;
    if(!hasPath&&!hasError)throw new TypeError('图片事件必须带本地路径或失败原因');
  }
  if(!Number.isSafeInteger(event.sentAt)||event.sentAt<0)throw new TypeError('sentAt 无效');
}

// 诊断和管理标签只使用登记名，拒绝身份、路径和凭据样式的值。
export function safeDisplayName(value,...ids) {
  const name=typeof value==='string'?value.trim():'';
  if(!name||name.length>64||ids.some(id=>id&&(name===id||(id.length>=5&&name.includes(id))))||
    /wxid|@chatroom|[\\/:=\x00-\x1f]|token|secret|password|key|bearer|basic |AIza|session|凭据|密钥|口令|sk-|[a-z0-9_-]{24,}/iu.test(name))return '';
  return name;
}

const sendBlockSummaries={
  'zero-chat-mismatch':'发送前微信会话状态发生变化，已拦截发送',
  'zero-draft-mismatch':'输入框文本校对不符，已拦截发送',
  'zero-encoding-unverified':'微信打字编码探测未通过，已拦截发送',
  'zero-no-send-button':'未找到微信发送按钮，已拦截发送',
  'zero-no-input-field':'微信控件树未就绪或未找到输入框，已拦截发送',
  'zero-input-not-empty':'输入框已有草稿，已拦截发送（为保护你正在打的字已避让）',
  'zero-input-unreadable':'无法读取微信输入框，已拦截发送',
  'zero-tree-not-ready':'微信控件树未就绪或未找到输入框，已拦截发送',
  'zero-uipi-denied':'微信权限高于桥接进程（UIPI），无法后台发送',
  'zero-window-changed':'微信窗口已变化，已拦截发送',
  'zero-pre-click-error':'点击发送前发生异常，已中止发送',
  'zero-empty-after-sanitize':'过滤不支持表情后无正文，已跳过发送',
  'zero-chat-not-found':'未在微信会话列表中找到目标，已拦截发送',
  'zero-need-switch':'需要切换微信会话，已拦截后台发送',
  'zero-no-window':'未找到微信窗口，无法后台发送',
  'zero-minimized':'微信窗口已最小化，无法后台发送',
  expired:'发送租约已超时过期，已取消发送',
  'host-unavailable':'宿主不可用，已取消发送',
  'source-unavailable':'无法核对原消息，已拦截发送',
  'memory-source-invalid':'历史记忆来源校验未通过，已拦截发送（可尝试重置该会话）',
  'authorization-revoked':'发送授权已撤销，已取消发送',
  'pre-send':'发送前检查失败，已拦截发送',
};

function traceFor(row,chat,bubbles,{runtimeState,ownerConflict,workerHealth}) {
  const {state,reason,chatType,at}=row;
  const group=chatType==='group';
  const name=safeDisplayName(chat.displayName??row.display_name,row.chatId,row.senderId);
  const chatName=name||(group?'已授权群':'已授权私聊');
  const id=/^[a-f0-9]{12}$/i.test(row.id)&&row.id!==row.senderId&&row.id!==row.chatId?
    row.id:digest(row.event_id).slice(0,12);
  const partial=runtimeState==='chat-unavailable'||workerHealth?.chatsFailing>0;
  const paused=!['ready','chat-unavailable'].includes(runtimeState);
  const deferred=state==='received'&&row.group_deferred>0;
  const labels={receive:'接收',scope:'回复范围',model:'模型处理',send:'发送',receipt:'回执'};
  const step=(step,status,code,summary)=>({step,label:labels[step],status,code,summary});
  const receive=partial?step('receive','warn','partial-unavailable','本条已接收，当前部分会话停收，受影响会话未知'):
    deferred?step('receive','waiting','group-deferred','群消息已接收，等待合批'):step('receive','ok','received','已收到消息');
  const owner=chat.isMaster||row.is_master||row.byOwner;
  const wake=!group?['private','私聊必回']:row.trigger==='mention'||row.mentioned?['mention','群内 @ 或引用触发']:
    owner?['owner','主人发言']:row.trigger==='pat'?['pat','拍一拍触发']:['conversation','群聊主动接话'];
  let scope=step('scope','ok',...wake);
  let model=step('model','skipped','skipped','未进入模型处理');
  let send=step('send','skipped','skipped','没有待发送气泡');
  let receipt=step('receipt','skipped','none','无出站回执');
  function finish(category,summary){
    return {id,at,chatType,chatName,category,summary,canResend:false,steps:[receive,scope,model,send,receipt]};
  }
  const changed=['source-changed','memory-source-changed','changed-memory-source','group-source-changed'];
  // 仅匹配已知原因，不能把 transport 的自由文本或证据原样送到面板。
  const codes=new Set([reason,...bubbles.flatMap(b=>[b.kind,b.code,b.reason,b.error,b.detail,b.signal,b.status])]
    .filter(v=>typeof v==='string').map(v=>v.replace(/^blocked:/,'')));
  const has=(...values)=>values.some(v=>codes.has(v));
  const confirmed=bubbles.filter(b=>b.status==='confirmed').length;
  const uncertain=bubbles.some(b=>b.status==='unknown'||(b.status==='expired'&&b.executed_at!=null));
  const waiting=bubbles.find(b=>['pending','leased','executing'].includes(b.status));
  const pending=waiting||['received','processing'].includes(state);
  const conflict=reason==='owner-changed'||(ownerConflict&&pending);
  if(conflict)scope=step('scope','err','owner-changed','主人身份冲突或已变更，回复受限');
  if(bubbles.length){
    model=step('model','ok','generated','已生成 '+bubbles.length+' 条气泡');
    if(uncertain){
      send=step('send','unknown','unknown','已执行发送，结果未知');
      receipt={...step('receipt','unknown','unknown','发送结果未知，请先对照微信聊天确认，严禁重发'),canResend:false};
      return finish('unknown',receipt.summary);
    }
    if(confirmed===bubbles.length){
      send=step('send','ok','sent','已执行发送');
      receipt=step('receipt','ok','confirmed','全部气泡已确认送达');
      return finish('confirmed',receipt.summary);
    }
  }
  if(conflict){
    if(bubbles.length)send=step('send','warn','owner-changed','主人身份变更，发送受限');
    else if(state==='processing')model=step('model','unknown','unknown','模型处理结果未知');
    if(!confirmed){
      if(bubbles.length)receipt=waiting?step('receipt','waiting','waiting','等待发送回执'):
        step('receipt','err','failed','主人身份变化，未确认送达');
      return finish('paused',scope.summary);
    }
  }
  const blockCode=Object.keys(sendBlockSummaries).find(code=>codes.has(code))||
    ([...codes].some(code=>code.startsWith('zero-'))?'zero-other':null);
  const sendBlock=blockCode||has('target-mismatch','duplicate-name','draft-busy')||
    (reason?.startsWith('blocked:')&&has(...changed));
  if(!bubbles.length&&sendBlock)model=step('model','unknown','unknown','模型处理结果未知');
  if(!bubbles.length&&!sendBlock){
    if(reason==='not-replying'||(['received','ignored'].includes(state)&&(chat.replying===false||row.replying===0)))
      scope=step('scope','skipped','not-replying','当前会话只记录不回应');
    else if(['no-reply','group-tool-skip','group-no-send-action'].includes(reason)){
      scope=step('scope','skipped','no-reply','本轮主动忽略');
      model=step('model','skipped',reason,'模型判断本轮暂不回复');
      return finish('ignored',model.summary);
    }else if(/^(local-filter:|quiet$|talking-to-others$|not-addressed$|repeat-guard$|group-dive$)/.test(reason))
      scope=step('scope','skipped','local-filter','接话策略主动忽略本条消息');
    else if(state==='ignored'||reason==='context-only')
      scope=step('scope','skipped','context-only',group?'群聊背景观察，不触发回复':'本条仅记录，不触发回复');
    if(scope.status==='skipped')return finish('ignored',scope.summary);
    if(has(...changed)){
      model=step('model','warn','source-changed','原消息撤回或记忆来源失效，已取消生成');
      return finish('revoked',model.summary);
    }
    if(reason==='outbound-leak-guard'||state==='failed'||has('failed','dispatcher-error')){
      model=reason==='outbound-leak-guard'?step('model','err','outbound-leak-guard','防泄漏检查已拦截回复'):
        step('model','err','failed','模型生成失败');
      return finish('failed',model.summary);
    }
    if(!pending){
      model=step('model','unknown','unknown','模型处理结果未知');
      return finish('unknown',model.summary);
    }
    model=step('model','waiting',state,deferred?'等待合批后处理':state==='received'?'等待模型处理':'模型处理中');
  }
  let category='waiting';
  if(has('target-mismatch','duplicate-name')){
    send=step('send','err','blocked:target-mismatch','重名或目标不符，已拦截发送');
    category='blocked-duplicate';
  }else if(has(...changed)){
    send=step('send','warn','blocked:source-changed','发送前原消息撤回或来源失效，已拦截');
    category='revoked';
  }else if(has('zero-gbk-unsupported')){
    send=step('send','warn','blocked:zero-gbk-unsupported','零剪贴板模式不支持 GBK 以外字符，已拦截发送');
    category='failed';
  }else if(has('draft-busy')){
    send=step('send','warn','blocked:draft-busy','输入框有草稿，已拦截发送');
    if(!waiting)category='failed';
  }else if(blockCode){
    send=step('send','warn','blocked:'+blockCode,sendBlockSummaries[blockCode]??'微信后台发送受阻，已拦截发送');
    category='failed';
  }else if(conflict)category='paused';
  else if(bubbles.some(b=>['failed','cancelled','expired','unsupported'].includes(b.status))){
    send=step('send','err','failed','发送失败、取消或已过期，具体原因未知');
    category='failed';
  }else if(paused||partial){
    category=paused?'paused':'partial-unavailable';
    send=step('send','warn',category,paused?'队列暂停，等待恢复':'部分会话停收，本条发送是否受影响未知');
  }else if(waiting&&waiting.deferReason==='draft-busy'){
    send=step('send','waiting','deferred:draft-busy','输入框有草稿，正等待清空后自动补发');
  }else if(waiting){
    send=step('send','waiting',waiting.status,{pending:'气泡排队中',leased:'正在核对发送目标',executing:'正在执行发送'}[waiting.status]);
  }else if(!bubbles.length){
    send=step('send','waiting','waiting','等待生成回复');
    return finish(deferred?'waiting':'model-waiting',deferred?receive.summary:model.summary);
  }else{
    send=step('send','unknown','unknown','发送状态未知');
    category='unknown';
  }
  if(confirmed){
    receipt=step('receipt','warn','partial','仅部分气泡已确认送达');
    return finish(category,receipt.summary+'，其余'+send.summary);
  }
  if(bubbles.length||sendBlock)receipt=category==='unknown'?step('receipt','unknown','unknown','回执未知'):
    waiting&&!['failed','revoked','blocked-duplicate'].includes(category)?step('receipt','waiting','waiting',waiting.deferReason==='draft-busy'?'草稿清空或发出后将自动补发':'等待发送回执'):step('receipt','err','failed','发送失败或被拦截，未确认送达');
  return finish(category,send.summary);
}

export class Ledger {
  constructor(file) {
    this.db=new DatabaseSync(file);
    try {
      this.db.exec('PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON');
      // WAL cannot be enabled inside a transaction. Concurrent first opens can
      // return SQLITE_BUSY immediately during the journal mode transition.
      const until=Date.now()+5000;
      for(;;){
        try { this.db.exec('PRAGMA journal_mode=WAL'); break; }
        catch(error){
          if(error.errcode!==5||Date.now()>=until)throw error;
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,20);
        }
      }
      this.db.exec('PRAGMA synchronous=FULL');
      this.tx(()=>this.#initializeSchema());
    } catch(error) {
      this.db.close();
      throw error;
    }
  }
  #initializeSchema() {
    if(this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='schema_version'").get()){
      const versions=this.db.prepare('SELECT version FROM schema_version').all();
      if(versions.length!==1||![1,2,3,4,5,6].includes(versions[0].version))throw new Error('数据库版本不受支持');
    }
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS schema_version(version INTEGER PRIMARY KEY);
      INSERT INTO schema_version SELECT 6 WHERE NOT EXISTS(SELECT 1 FROM schema_version);
      CREATE TABLE IF NOT EXISTS wechat_owner_scope(
        account_id TEXT NOT NULL,generation TEXT NOT NULL,chat_id TEXT,conflict INTEGER NOT NULL,
        PRIMARY KEY(account_id,generation));
      CREATE TABLE IF NOT EXISTS wechat_revocations(
        source_id TEXT PRIMARY KEY, notice_hash TEXT NOT NULL, account_id TEXT NOT NULL, generation TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS inbox(
        event_id TEXT PRIMARY KEY, payload TEXT NOT NULL, hash TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'received');
      CREATE TABLE IF NOT EXISTS outbox(
        seq INTEGER PRIMARY KEY AUTOINCREMENT, command_id TEXT UNIQUE NOT NULL,
        event_id TEXT NOT NULL REFERENCES inbox(event_id), account_id TEXT NOT NULL, chat_id TEXT NOT NULL,
        session_id TEXT NOT NULL, turn_id TEXT NOT NULL, bubble INTEGER NOT NULL, text TEXT NOT NULL,
        focus_policy TEXT NOT NULL, expires_at INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'pending',
        lease_id TEXT, lease_until INTEGER, executed_at INTEGER, result TEXT,
        UNIQUE(session_id,turn_id,bubble));
      CREATE INDEX IF NOT EXISTS outbox_target ON outbox(account_id,chat_id,seq);
      CREATE INDEX IF NOT EXISTS outbox_event ON outbox(event_id);
      CREATE INDEX IF NOT EXISTS outbox_active_status ON outbox(account_id, status, seq)
        WHERE status IN ('pending','leased','executing','unknown');
      CREATE TABLE IF NOT EXISTS send_evidence(
        account_id TEXT NOT NULL,generation TEXT NOT NULL,message_id TEXT NOT NULL,
        command_id TEXT NOT NULL UNIQUE REFERENCES outbox(command_id),
        PRIMARY KEY(account_id,generation,message_id));
      CREATE TABLE IF NOT EXISTS conversation_bindings(
        binding_key TEXT PRIMARY KEY,account_id TEXT NOT NULL,generation TEXT NOT NULL,chat_type TEXT NOT NULL,chat_id TEXT NOT NULL,
        workspace_id TEXT NOT NULL,session_id TEXT UNIQUE NOT NULL);
      CREATE TABLE IF NOT EXISTS event_work(
        event_id TEXT PRIMARY KEY REFERENCES inbox(event_id),session_id TEXT NOT NULL,request_id TEXT UNIQUE NOT NULL,
        created_at INTEGER NOT NULL,expires_at INTEGER NOT NULL,reason TEXT,input_text TEXT);
      -- 轮转按 session_id 记录清除水位，避免清空原生会话后旧 event_work 累计字符反复触发轮询清空。
      CREATE TABLE IF NOT EXISTS session_usage_resets(
        session_id TEXT PRIMARY KEY,
        after_rowid INTEGER NOT NULL,
        reset_at INTEGER NOT NULL
      );
      -- 聊天登记表：一个微信聊天（私聊/群）一行，DSH 侧对应一个会话。
      -- replying=0 表示「只建会话、只认人，不生成回复」——自动发现出来的新聊天默认就是这样。
      CREATE TABLE IF NOT EXISTS chats(
        account_id TEXT NOT NULL,generation TEXT NOT NULL,chat_type TEXT NOT NULL,chat_id TEXT NOT NULL,
        display_name TEXT NOT NULL,alias TEXT,is_master INTEGER NOT NULL DEFAULT 0,
        focus_policy TEXT NOT NULL DEFAULT 'background-only',group_mode TEXT,members TEXT,
        trigger_text TEXT,trigger_sender_id TEXT,
        replying INTEGER NOT NULL DEFAULT 0,source TEXT NOT NULL DEFAULT 'discovered',
        -- v6：这个聊天最近一段「已经聊过什么」的摘要，以及它覆盖到的入站水位。
        -- 轮转时用它当开场背景；摘要只存文本，不存原始消息。
        summary TEXT,summary_upto INTEGER,summary_at INTEGER,
        discovered_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,
        PRIMARY KEY(account_id,generation,chat_type,chat_id));`);
    // 轮转要按会话统计轮次/字符，这条索引让 event_work 的 session 查询不扫全表。
    this.db.exec('CREATE INDEX IF NOT EXISTS event_work_session ON event_work(session_id,created_at)');
    if(this.db.prepare('SELECT version FROM schema_version').get().version===1){
      if(!this.db.prepare('PRAGMA table_info(outbox)').all().some(col=>col.name==='executed_at'))
        this.db.exec('ALTER TABLE outbox ADD COLUMN executed_at INTEGER');
      this.db.exec('UPDATE schema_version SET version=2');
    }
    if(this.db.prepare('SELECT version FROM schema_version').get().version===2)this.db.exec('UPDATE schema_version SET version=3');
    if(this.db.prepare('SELECT version FROM schema_version').get().version===3){
      const columns=this.db.prepare('PRAGMA table_info(event_work)').all();
      if(!columns.some(column=>column.name==='input_text'))this.db.exec('ALTER TABLE event_work ADD COLUMN input_text TEXT');
      this.db.exec('UPDATE schema_version SET version=4');
    }
    // v5：新增 chats 聊天登记表（上面 CREATE TABLE IF NOT EXISTS 已建好，这里只推进版本号）。
    // 老库升级不预填内容——真实的聊天列表由 transport 的自动发现上报，配置里的 peers/groups 作为种子。
    // 记下这次是不是从 v4 升上来的：升级意味着从「两个固定白名单聊天」变成
    // 「每个聊天一个会话」，旧会话要在首次启动时统一解绑归档重来（一次性迁移）。
    if(this.db.prepare('SELECT version FROM schema_version').get().version===4){
      this.migratedFrom=4;
      this.db.exec('UPDATE schema_version SET version=5');
    }
    // v6：chats 增加会话摘要（轮转时把旧会话压成一段背景），不清空任何既有数据。
    if(this.db.prepare('SELECT version FROM schema_version').get().version===5){
      const columns=this.db.prepare('PRAGMA table_info(chats)').all();
      if(!columns.some(column=>column.name==='summary'))this.db.exec('ALTER TABLE chats ADD COLUMN summary TEXT');
      if(!columns.some(column=>column.name==='summary_upto'))this.db.exec('ALTER TABLE chats ADD COLUMN summary_upto INTEGER');
      if(!columns.some(column=>column.name==='summary_at'))this.db.exec('ALTER TABLE chats ADD COLUMN summary_at INTEGER');
      this.db.exec('UPDATE schema_version SET version=6');
    }
    const versions=this.db.prepare('SELECT version FROM schema_version').all();
    if(versions.length!==1||versions[0].version!==6)throw new Error('数据库版本不受支持');
    // Additive columns keep the previous package usable for rollback.
    for(const [table,name,type] of [
      ['inbox','received_at','INTEGER'],
      ['inbox','group_deferred','INTEGER NOT NULL DEFAULT 0'],
      ['event_work','batch_source_ids','TEXT'],
      ['event_work','skipped_at','INTEGER'],
      ['event_work','turn_speakers','TEXT'],
      ['event_work','injected_trait_ids','TEXT'],
      ['event_work','wake_reason','TEXT'],
      ['outbox','confirmed_at','INTEGER'],
      ['outbox','not_before','INTEGER'],
      ['outbox','defer_reason','TEXT'],
      ['chats','default_model','TEXT'],
    ]){
      if(!this.db.prepare(`PRAGMA table_info(${table})`).all().some(column=>column.name===name)){
        this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);
      }
    }
    this.db.exec(`CREATE TABLE IF NOT EXISTS absorbed_group_events(
      event_id TEXT PRIMARY KEY,
      parent_event_id TEXT NOT NULL,
      request_id TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS absorbed_by_parent ON absorbed_group_events(parent_event_id,request_id);`);
    this.db.exec(`CREATE INDEX IF NOT EXISTS inbox_pending_chat ON inbox(
      json_extract(payload,'$.accountId'),json_extract(payload,'$.generation'),
      json_extract(payload,'$.chatType'),json_extract(payload,'$.chatId')) WHERE state='received'`);
    this.db.exec(`CREATE INDEX IF NOT EXISTS inbox_inbound_chat_time ON inbox(
      json_extract(payload,'$.accountId'),json_extract(payload,'$.generation'),
      json_extract(payload,'$.chatType'),json_extract(payload,'$.chatId'),json_extract(payload,'$.sentAt')) WHERE ${inboundOriginSql}`);
    // 保持 schema_version=6 兼容回滚；收尾表按 IF NOT EXISTS 增量建表并补齐来源溯源列。
    this.db.exec(`CREATE TABLE IF NOT EXISTS owner_contact_boundaries(
      id INTEGER PRIMARY KEY, account_id TEXT NOT NULL, generation TEXT NOT NULL, chat_id TEXT NOT NULL,
      boundary_type TEXT NOT NULL CHECK(boundary_type IN ('temporary-quiet','channel-ban','topic-ban','video-ban','quiet-lift','channel-allow','topic-allow')),
      target_kind TEXT NOT NULL CHECK(target_kind IN ('all-social','video','topic','bvid')), target_key TEXT NOT NULL,
      starts_at INTEGER NOT NULL, expires_at INTEGER, source_event_id TEXT NOT NULL UNIQUE, source_order TEXT,
      revision INTEGER NOT NULL DEFAULT 1, state TEXT NOT NULL CHECK(state IN ('active','lifted','revoked')),
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS owner_contact_scope ON owner_contact_boundaries(account_id,generation,chat_id,state)`);
    this.db.exec(`CREATE TABLE IF NOT EXISTS conversation_closure(
      binding_key TEXT PRIMARY KEY,
      chat_type TEXT NOT NULL,
      chat_id TEXT NOT NULL,
      closed_at INTEGER NOT NULL,
      cooldown_until INTEGER,
      reason TEXT,
      summary TEXT,
      next_opening TEXT,
      reopened_at INTEGER,
      reopen_reason TEXT,
      event_id TEXT,
      policy_revision TEXT,
      session_id TEXT,
      source_ids TEXT
    )`);
    for (const [name, type] of [
      ['event_id', 'TEXT'],
      ['policy_revision', 'TEXT'],
      ['session_id', 'TEXT'],
      ['source_ids', 'TEXT'],
    ]) {
      if (!this.db.prepare('PRAGMA table_info(conversation_closure)').all().some(col => col.name === name)) {
        this.db.exec(`ALTER TABLE conversation_closure ADD COLUMN ${name} ${type}`);
      }
    }
  }
  tx(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try{const value=fn();this.db.exec('COMMIT');return value;}catch(error){this.db.exec('ROLLBACK');throw error;}
  }
  groupInFlight(accountId,generation,chatId,now,excludeEventId=null) {
    const binds=[accountId,generation,'group',chatId,now,excludeEventId];
    const row=this.db.prepare(`SELECT (
        SELECT MIN(json_extract(payload,'$.sentAt')) FROM inbox i JOIN event_work w USING(event_id)
        WHERE ${inboxChatSql} AND ${inboundOriginSql} AND i.state='processing'
          AND w.expires_at>? AND i.event_id IS NOT ?
      ) AS processing_since, (
        SELECT MIN(json_extract(payload,'$.sentAt')) FROM outbox o JOIN inbox i USING(event_id)
        WHERE o.account_id=? AND o.chat_id=? AND json_extract(payload,'$.generation')=?
          AND json_extract(payload,'$.chatType')='group' AND ${inboundOriginSql}
          AND o.status IN ('pending','leased','executing') AND o.expires_at>? AND o.event_id IS NOT ?
      ) AS sending_since`).get(...binds,accountId,chatId,generation,now,excludeEventId);
    const processing=row.processing_since!==null,sending=row.sending_since!==null;
    return processing||sending?{processing,sending,since:Math.min(row.processing_since??Infinity,row.sending_since??Infinity)}:null;
  }
  restoreAbsorbed(eventId, sourceRevoked, { requestId = null, requireGroupGrant } = {}) {
    // Call within the transaction that discards the parent turn or its unsent replies.
    const parent = this.db.prepare('SELECT i.state,w.reason FROM inbox i LEFT JOIN event_work w USING(event_id) WHERE i.event_id=?').get(eventId);
    // Completed silent turns and stale drafts keep their absorption records for late arrivals.
    if (parent?.state === 'cancelled') return;
    if (parent?.state === 'skipped' && (parent.reason !== 'memory-source-changed' || !sourceRevoked?.(eventId))) return;
    const replies = this.db.prepare('SELECT status,executed_at,result FROM outbox WHERE event_id=?').all(eventId);
    if (replies.some(row => !isUnsentReply(row) &&
        !(row.executed_at === null && ['expired','unsupported'].includes(row.status)))) return;
    requireGroupGrant ??= Boolean(this.db.prepare("SELECT 1 FROM sqlite_master WHERE name='group_capture_grants'").get());
    const children = this.db.prepare(`SELECT a.event_id FROM absorbed_group_events a JOIN inbox i USING(event_id)
      WHERE a.parent_event_id=? AND (? IS NULL OR a.request_id=?) AND i.state='skipped'
        ${requireGroupGrant ? "AND (json_extract(i.payload,'$.chatType')<>'group' OR EXISTS (SELECT 1 FROM group_capture_grants g WHERE g.event_id=a.event_id))" : ''}`)
      .all(eventId, requestId, requestId);
    const restore = this.db.prepare("UPDATE inbox SET state='received' WHERE event_id=? AND state='skipped'");
    for (const child of children) {
      if (!sourceRevoked?.(child.event_id)) restore.run(child.event_id);
    }
    this.db.prepare('DELETE FROM absorbed_group_events WHERE parent_event_id=? AND (? IS NULL OR request_id=?)')
      .run(eventId, requestId, requestId);
  }
  // Views project revocations without writes, including the effect of revoking a lift.
  contactIntervals({accountId,generation,chatId}, now, {sync=false, sourceRevoked=this.contactSourceRevoked}={}) {
    // A missing transport proof is not a revocation. Prefer the host's explicit policy.
    const revoked=this.contactSourceRevoked??sourceRevoked;
    if(sync)this.#backfillQuiet(accountId,generation,chatId,now,revoked);
    const rows=this.db.prepare(`SELECT * FROM owner_contact_boundaries
      WHERE account_id=? AND generation=? AND chat_id=? AND state<>'revoked'`).all(accountId,generation,chatId);
    const update=(row,state)=>{
      if(sync && row.state!==state)this.db.prepare(`UPDATE owner_contact_boundaries SET state=?,revision=revision+1,updated_at=?
        WHERE id=? AND state<>'revoked'`).run(state,now,row.id);
    };
    const valid=rows.filter(row=>{
      if(!revoked?.(row.source_event_id))return true;
      update(row,'revoked');
      return false;
    });
    const intervals=contactIntervals(valid.filter(row=>row.starts_at<=now));
    for(const row of intervals)update(row,row.liftedAt!==null?'lifted':'active');
    return intervals;
  }

  // One snapshot per synchronous candidate pass. Delivery always takes a fresh snapshot.
  ownerContactFilter(event,now=Date.now(),options) {
    if(event.chatType!=='private'||!event.proactiveKind||['owner-reminder','system-alert'].includes(event.proactiveKind))return ()=>null;
    const scope=this.ownerScope(event.accountId,event.generation);
    if(scope && (scope.conflict||scope.chatId!==event.chatId))return ()=>'owner-target-changed';
    const intervals=this.contactIntervals(event,now,options);
    return item=>contactBlock(intervals,{...item,...event},now);
  }

  ownerContactBlock(event,now=Date.now(),options) {
    return this.ownerContactFilter(event,now,options)();
  }

  #backfillQuiet(accountId,generation,chatId,now,sourceRevoked) {
    const scope=this.ownerScope(accountId,generation);
    if(!scope||scope.conflict||scope.chatId!==chatId)return;
    const owners=this.db.prepare("SELECT chat_id FROM chats WHERE account_id=? AND generation=? AND chat_type='private' AND is_master=1")
      .all(accountId,generation);
    if(owners.length!==1||owners[0].chat_id!==chatId)return;
    const history=this.db.prepare(`SELECT event_id,payload FROM inbox WHERE ${inboxChatSql} AND ${inboundOriginSql}
      AND json_extract(payload,'$.sentAt') BETWEEN ? AND ? AND json_extract(payload,'$.kind')='text'
      AND (instr(json_extract(payload,'$.text'),'别') OR instr(json_extract(payload,'$.text'),'不')
        OR instr(json_extract(payload,'$.text'),'可'))
      AND NOT EXISTS(SELECT 1 FROM owner_contact_boundaries WHERE source_event_id=inbox.event_id)
      AND NOT EXISTS(SELECT 1 FROM wechat_revocations WHERE source_id=inbox.event_id)
      ORDER BY json_extract(payload,'$.sentAt'),rowid`).all(accountId,generation,'private',chatId,now-86400000,now);
    for(const {event_id:id,payload} of history){
      const event=JSON.parse(payload);
      if(id!==event.eventId||!nativeOwnerText(event,chatId)||this.contactReplayIds?.has(id)||
        sourceRevoked?.(id))continue;
      const {rule}=ownerContactIntent(event.text,event.sentAt);
      if(rule?.boundaryType==='quiet-lift'||(rule?.boundaryType==='temporary-quiet'&&rule.expiresAt>now))
        this.#insertContact(event,rule,now);
    }
  }

  #recordContact(event,now) {
    if(event.chatType!=='private'||event.kind!=='text')return;
    const {accountId,generation,chatId,eventId,sentAt}=event;
    const scope=this.ownerScope(accountId,generation);
    if(this.contactReplayIds?.has(eventId)||!scope || scope.conflict || !nativeOwnerText(event,scope.chatId) || this.contactSourceRevoked?.(eventId))return;
    const owners=this.db.prepare("SELECT chat_id FROM chats WHERE account_id=? AND generation=? AND chat_type='private' AND is_master=1")
      .all(accountId,generation);
    if(owners.length!==1||owners[0].chat_id!==chatId)return;
    let {rule,needsVideoReference}=ownerContactIntent(event.text,sentAt);
    if(needsVideoReference){
      // A demonstrative can refer to just one confirmed video since the owner's previous turn.
      const prior=this.db.prepare(`SELECT event_id,payload FROM inbox WHERE ${inboxChatSql} AND ${inboundOriginSql}
        AND event_id<>? AND json_extract(payload,'$.sentAt')<=? ORDER BY json_extract(payload,'$.sentAt') DESC`);
      let since=0;
      for(const row of prior.iterate(accountId,generation,'private',chatId,eventId,sentAt)){
        if(this.contactReplayIds?.has(row.event_id)||this.contactSourceRevoked?.(row.event_id))continue;
        since=JSON.parse(row.payload).sentAt;
        break;
      }
      const shares=this.db.prepare(`SELECT i.payload,o.text FROM outbox o JOIN inbox i USING(event_id)
        WHERE o.status='confirmed' AND o.confirmed_at>? AND o.confirmed_at<=?
        AND json_extract(i.payload,'$.origin')='proactive' AND ${inboxChatSql}`);
      const ids=new Set();
      for(const row of shares.iterate(since,sentAt,accountId,generation,'private',chatId)){
        const item=JSON.parse(row.payload);
        const evidence=[item.sharedBvid,item.requiredUrl,item.text,row.text].join(' ');
        for(const id of evidence.match(/BV[0-9A-Za-z]{10}/gu)??[])ids.add(id);
        if(ids.size>1)return;
      }
      if(ids.size===1)rule=ownerContactIntent(event.text,sentAt,{bvid:[...ids][0]}).rule;
    }
    if(!rule)return;
    this.#insertContact(event,rule,now);
    this.contactIntervals(event,now,{sync:true});
  }

  #insertContact(event,rule,now) {
    const {accountId,generation,chatId,sentAt,eventId}=event;
    this.db.prepare(`INSERT INTO owner_contact_boundaries(account_id,generation,chat_id,boundary_type,target_kind,target_key,
      starts_at,expires_at,source_event_id,source_order,state,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,'active',?,?) ON CONFLICT(source_event_id) DO NOTHING`)
      .run(accountId,generation,chatId,rule.boundaryType,rule.targetKind,rule.targetKey,sentAt,rule.expiresAt,eventId,contactOrder(event),now,now);
  }

  wechatRevoked(id) {
    return Boolean(this.db.prepare('SELECT 1 FROM wechat_revocations WHERE source_id=?').get(id));
  }

  syncWechatRevocations(accountId,generation,boundary) {
    if(!boundary)return;
    const rows=this.db.prepare('SELECT source_id FROM wechat_revocations WHERE account_id=? AND generation=?').all(accountId,generation);
    for(const {source_id:id} of rows)if(!boundary.sourceRevoked(id))boundary.revokeWechatSource(id);
  }

  revokeWechatSource(notice, boundary, now) {
    const {sourceEventId:id,accountId,generation,chatId,chatType,localId,shard,sentAt}=notice;
    required(accountId,'accountId');required(generation,'generation');required(chatId,'chatId');required(shard,'shard');
    if(notice.version!==1||notice.kind!=='revoked'||notice.eventId!=='revoke:'+id||
      chatType!==(chatId.endsWith('@chatroom')?'group':'private')||
      !Number.isSafeInteger(sentAt)||sentAt<0||!Number.isSafeInteger(localId)||localId<0||
      id!=='wxdb:'+digest([accountId,generation,chatId,shard,localId]))throw new TypeError('invalid-revocation');
    const hash=digest(notice);
    const prior=this.db.prepare('SELECT notice_hash FROM wechat_revocations WHERE source_id=?').get(id);
    if(prior){
      if(prior.notice_hash!==hash)throw new TypeError('revocation-conflict');
      return {eventId:notice.eventId,durable:true,duplicate:true};
    }
    const row=this.db.prepare('SELECT payload FROM inbox WHERE event_id=?').get(id);
    if(row){
      const origin=JSON.parse(row.payload);
      let cursor;
      try{cursor=JSON.parse(origin.sourceCursor);}catch{}
      if((cursor?.shard!==undefined&&(cursor.shard!==shard||cursor.localId!==localId))||origin.eventId!==id||isReservedProactiveEvent(origin)||origin.source==='operator-self-test'||
        ['accountId','generation','chatId','chatType','sentAt'].some(key=>origin[key]!==notice[key]))
        throw new TypeError('revocation-source-mismatch');
    }else if(!boundary.hasRevokedObservation?.(notice)){
      throw new TypeError('revocation-source-missing');
    }
    // Policy owns a separate journal and may call prune(). Commit it first so a
    // crash between writes is retried without acknowledging a lost invalidation.
    boundary.revokeWechatSource?.(id);
    this.tx(()=>{
      this.db.prepare('INSERT OR IGNORE INTO wechat_revocations VALUES (?,?,?,?)').run(id,hash,accountId,generation);
      this.#discardDraft(id,'memory-source-changed',now);
      const parents=this.db.prepare('SELECT parent_event_id FROM absorbed_group_events WHERE event_id=?').all(id);
      for(const {parent_event_id:parent} of parents)this.#discardDraft(parent,'memory-source-changed',now);
      this.db.prepare("UPDATE owner_contact_boundaries SET state='revoked',revision=revision+1,updated_at=? WHERE source_event_id=? AND state<>'revoked'").run(now,id);
    });
    return {eventId:notice.eventId,durable:true,duplicate:false};
  }

  receive(events,now=Date.now()) {
    return this.tx(()=>events.map(event=>this.#receiveInbound(event,now)));
  }
  #receiveInbound(event,now) {
    validateEvent(event);
    if(this.wechatRevoked(event.eventId))return {eventId:event.eventId,durable:true,duplicate:true,ignored:true};
    const payload=JSON.stringify(event), hash=digest(event);
    const existing=this.db.prepare('SELECT payload, hash FROM inbox WHERE event_id=?').get(event.eventId);
    if(existing){
      if(existing.hash!==hash){
        const existingEvent=JSON.parse(existing.payload);
        if(event.chatType!=='group'||event.groupTrigger!=='context'||existingEvent.chatType!=='group'||
          digest(stripContextMeta(existingEvent))!==digest(stripContextMeta(event)))
          throw new Error('相同 eventId 的内容冲突');
      }
      return {eventId:event.eventId,durable:true,duplicate:true};
    }
    const absorbed=event.groupTrigger==='context'?null:this.db.prepare(`SELECT 1 FROM absorbed_group_events a
      JOIN inbox p ON p.event_id=a.parent_event_id
      WHERE a.event_id=? AND p.state IN ('processing','outbox-created','skipped','cancelled')`).get(event.eventId);
    const initialState=event.groupTrigger==='context'?'ignored':(absorbed?'skipped':'received');
    const deferred=initialState==='received'&&event.chatType==='group'&&
      this.groupInFlight(event.accountId,event.generation,event.chatId,now);
    this.db.prepare('INSERT INTO inbox(event_id,payload,hash,state,received_at,group_deferred) VALUES (?,?,?,?,?,?)')
      .run(event.eventId,payload,hash,initialState,now,deferred?Math.max(1,deferred.since):0);
    this.#recordContact(event,now);
    return {eventId:event.eventId,durable:true,duplicate:false};
  }
  receiveProactive(event,now=Date.now()) {
    if(event?.version!==1||event.origin!=='proactive'||
      !['bili-dynamic','bili-share','owner-outreach','owner-reminder','thread-followup','morning-greeting','evening-greeting','system-alert'].includes(event.proactiveKind)||
      (event.proactiveKind==='owner-reminder'&&(event.chatType!=='private'||!event.eventId?.startsWith('proactive:reminder:'))))
      throw new TypeError('无效 proactive 事件');
    for(const name of ['eventId','accountId','generation','chatId','sourceCursor'])required(event[name],name);
    if(!/^proactive:.+/u.test(event.eventId)||!event.sourceCursor.startsWith('proactive:')||
      !['private','group'].includes(event.chatType)||event.senderId!==event.accountId||event.kind!=='text'||
      typeof event.text!=='string'||!Number.isSafeInteger(event.sentAt)||event.sentAt<0)
      throw new TypeError('无效 proactive 事件');
    const scope=this.ownerScope(event.accountId,event.generation);
    if(event.chatType==='private' && scope && scope.chatId!==event.chatId)throw new Error('主人绑定已变更或存在冲突');
    const hash=digest(event);
    const added=this.db.prepare(`INSERT INTO inbox(event_id,payload,hash,state,received_at) VALUES (?,?,?,?,?)
      ON CONFLICT(event_id) DO NOTHING`)
      .run(event.eventId,JSON.stringify(event),hash,'proactive',now);
    if(!added.changes&&this.db.prepare('SELECT hash FROM inbox WHERE event_id=?').get(event.eventId)?.hash!==hash)
      throw new Error('相同 eventId 的内容冲突');
    return {eventId:event.eventId,durable:true,duplicate:!added.changes};
  }
  hasNewerInboundMessage(accountId,generation,chatType,chatId,afterSentAt) {
    return Boolean(this.db.prepare(`SELECT 1 FROM inbox WHERE ${inboxChatSql} AND ${inboundOriginSql}
      AND json_extract(payload,'$.sentAt')>? LIMIT 1`).get(accountId,generation,chatType,chatId,afterSentAt));
  }
  proactiveSuperseded(event) {
    const {accountId,generation,chatType,chatId,sentAt,eventId,proactiveKind}=event;
    if(proactiveKind==='owner-reminder')return false;
    if(this.hasNewerInboundMessage(accountId,generation,chatType,chatId,sentAt))return true;
    if(proactiveKind!=='thread-followup')return false;
    // WeChat message times can be rounded to seconds. Use admission order as well
    // so late-arriving owner updates cancel a queued thread question.
    return Boolean(this.db.prepare(`SELECT 1 FROM inbox WHERE ${inboxChatSql} AND ${inboundOriginSql}
      AND rowid>(SELECT rowid FROM inbox WHERE event_id=?) LIMIT 1`).get(accountId,generation,chatType,chatId,eventId));
  }
  latestOwnerInboundAt(accountId,generation,ownerChatId) {
    return this.db.prepare(`SELECT MAX(json_extract(payload,'$.sentAt')) AS at FROM inbox
      WHERE ${inboxChatSql} AND ${inboundOriginSql} AND json_extract(payload,'$.senderId')=?`)
      .get(accountId,generation,'private',ownerChatId,ownerChatId).at;
  }
  proactiveMetrics(accountId,generation,chatType,chatId,dayStartMs,kinds=null) {
    const kindList=kinds&&JSON.stringify(kinds);
    const row=this.db.prepare(`SELECT COUNT(DISTINCT o.event_id) AS count,MAX(json_extract(payload,'$.sentAt')) AS lastAt
      FROM outbox o JOIN inbox i USING(event_id) WHERE o.account_id=? AND o.chat_id=? AND o.event_id GLOB 'proactive:*' AND ${inboxChatSql}
      AND json_extract(payload,'$.origin')='proactive' AND json_extract(payload,'$.sentAt')>=?
      AND o.status NOT IN ('cancelled','failed')
      AND (? IS NULL OR json_extract(payload,'$.proactiveKind') IN (SELECT value FROM json_each(?)))`)
      .get(accountId,chatId,accountId,generation,chatType,chatId,dayStartMs,kindList,kindList);
    return {count:row.count,lastAt:row.lastAt};
  }
  proactiveFailureMetrics(accountId,generation,chatType,chatId,dayStartMs,kinds=null) {
    const kindList=kinds&&JSON.stringify(kinds);
    const failedAt="COALESCE(json_extract(o.result,'$.failedAt'),o.executed_at,i.received_at)";
    const row=this.db.prepare(`SELECT COUNT(DISTINCT o.event_id) AS count,MAX(${failedAt}) AS lastFailedAt
      FROM outbox o JOIN inbox i USING(event_id) WHERE o.account_id=? AND o.chat_id=? AND o.event_id GLOB 'proactive:*' AND ${inboxChatSql}
      AND json_extract(payload,'$.origin')='proactive' AND ${failedAt}>=? AND o.status='failed'
      AND (o.executed_at IS NULL OR json_extract(payload,'$.proactiveKind') NOT IN ('bili-share','bili-dynamic'))
      AND (? IS NULL OR json_extract(payload,'$.proactiveKind') IN (SELECT value FROM json_each(?)))`)
      .get(accountId,chatId,accountId,generation,chatType,chatId,dayStartMs,kindList,kindList);
    return {count:row.count,lastFailedAt:row.lastFailedAt};
  }
  proactiveOutcomeStatus(eventId) {
    const event=this.db.prepare(`SELECT state,json_extract(payload,'$.proactiveKind') AS kind FROM inbox
      WHERE event_id=? AND json_extract(payload,'$.origin')='proactive'`).get(eventId);
    if(!event)return 'none';
    const rows=this.db.prepare('SELECT status,executed_at FROM outbox WHERE event_id=?').all(eventId);
    const statuses=rows.map(row=>row.status);
    if(statuses.some(status=>['pending','leased','executing'].includes(status)))return 'in-flight';
    const videoDelivery=['bili-dynamic','bili-share','owner-outreach'].includes(event.kind);
    if(rows.some(row=>row.status==='unknown'||(row.executed_at!==null&&
      (row.status==='expired'||(videoDelivery&&row.status!=='confirmed')))))
      return event.kind!=='owner-reminder'&&statuses.includes('confirmed')?'partial':'unknown';
    if(statuses.includes('confirmed'))return statuses.every(status=>status==='confirmed')?'confirmed':'partial';
    if(statuses.includes('failed'))return 'failed';
    if(event.kind==='owner-reminder'&&statuses.length)return 'failed';
    if(event.state==='proactive')return 'in-flight';
    return 'skipped';
  }
  cancelProactive(row,reason) {
    return this.tx(()=>{
      const result=JSON.stringify({status:'cancelled',reason,evidence:null});
      this.db.prepare(`UPDATE outbox SET status='cancelled',result=? WHERE event_id=? AND executed_at IS NULL
        AND (status='pending' OR (status='leased' AND lease_id=?))`).run(result,row.event_id,row.lease_id);
      this.db.prepare(`UPDATE inbox SET state='cancelled' WHERE event_id=? AND NOT EXISTS
        (SELECT 1 FROM outbox WHERE event_id=? AND status<>'cancelled')`).run(row.event_id,row.event_id);
    });
  }
  cancelStaleGroupDraft(eventId, { now=Date.now(), requestId=null, isStale, onCancelled }={}) {
    return this.tx(()=>{
      const work=this.db.prepare(`SELECT i.payload,i.state,w.* FROM inbox i JOIN event_work w USING(event_id)
        WHERE event_id=? AND ${inboundOriginSql}`).get(eventId);
      const beforeEnqueue=requestId!==null;
      if(!work||work.state!==(beforeEnqueue?'processing':'outbox-created')||work.expires_at<=now||
          (beforeEnqueue&&work.request_id!==requestId))return false;
      const event=JSON.parse(work.payload);
      if(this.getChat(event.accountId,event.generation,'group',event.chatId)?.group_mode==='test')return false;
      if(event.chatType!=='group'||event.mentionedSelf||event.quoteToSelf||event.directed||event.patKind||event.kind==='pat')return false;
      const replies=this.db.prepare('SELECT status,executed_at FROM outbox WHERE event_id=?').all(eventId);
      if(beforeEnqueue?replies.length!==0:(!replies.length||replies.some(row=>
        row.executed_at!==null||!['pending','leased'].includes(row.status))))return false;
      if(!isStale?.(event,work))return false;
      const reason='stale-group-topic';
      this.db.prepare("UPDATE outbox SET status='cancelled',result=? WHERE event_id=?")
        .run(JSON.stringify({status:'cancelled',reason,evidence:null}),eventId);
      this.db.prepare("UPDATE inbox SET state='cancelled' WHERE event_id=?").run(eventId);
      this.db.prepare('UPDATE event_work SET reason=? WHERE event_id=?').run(reason,eventId);
      onCancelled?.(event, replacement=>this.#receiveInbound(replacement,now));
      return true;
    });
  }
  // 目标只从持久入站事实派生，调用方无法另指定聊天目标。
  enqueue({eventId,sessionId,turnId,texts,expiresAt,focusPolicy='background-only',maxBubbles=3}) {
    required(sessionId,'sessionId');required(turnId,'turnId');
    if(!Array.isArray(texts)||!texts.length||texts.some(t=>typeof t!=='string'||!t.trim()))throw new TypeError('回复不能为空');
    if(!Number.isInteger(maxBubbles)||maxBubbles<1||maxBubbles>3||texts.length>maxBubbles)throw new TypeError('回复气泡超限');
    if(texts.some(text=>isMixedReasoningReply(text)||hasSilenceMarker(text)))throw new TypeError('回复包含内部说明');
    if(!Number.isSafeInteger(expiresAt)||expiresAt<=0)throw new TypeError('expiresAt 无效');
    if(!['background-only','foreground-allowed'].includes(focusPolicy))throw new TypeError('焦点策略无效');
    return this.tx(()=>{
      const row=this.db.prepare('SELECT payload,state FROM inbox WHERE event_id=?').get(eventId);
      if(row?.state==='cancelled'||this.wechatRevoked(eventId))throw new Error('来源事件已取消');
      if(!row)throw new Error('来源事件尚未持久接收');
      const event=JSON.parse(row.payload);
      if(event.chatType==='group'&&texts.length>(this.groupBubbleLimit?.()??3))throw new TypeError('回复气泡超限');
      if(event.origin==='proactive'&&focusPolicy!=='background-only')throw new TypeError('proactive 仅允许后台发送');
      const prior=this.db.prepare('SELECT * FROM outbox WHERE session_id=? AND turn_id=? ORDER BY bubble').all(sessionId,turnId);
      if(prior.length){
        if(prior.length!==texts.length||prior.some((p,i)=>p.event_id!==eventId||p.text!==texts[i]||p.expires_at!==expiresAt||p.focus_policy!==focusPolicy))throw new Error('相同轮次的回复内容冲突');
        return prior.map(p=>p.command_id);
      }
      const ids=texts.map((text,bubble)=>{
        const commandId=digest([event.accountId,sessionId,turnId,bubble]);
        this.db.prepare(`INSERT INTO outbox(command_id,event_id,account_id,chat_id,session_id,turn_id,bubble,text,focus_policy,expires_at)
          VALUES (?,?,?,?,?,?,?,?,?,?)`).run(commandId,eventId,event.accountId,event.chatId,sessionId,turnId,bubble,text,focusPolicy,expiresAt);
        return commandId;
      });
      this.db.prepare("UPDATE inbox SET state='outbox-created' WHERE event_id=?").run(eventId);
      return ids;
    });
  }
  // 合法的不回复：模型在没人 @ 的群回合里输出 [SKIP]/纯旁白，宿主把该事件
  // 记为 skipped，既不建 outbox，也不当成失败（失败会被后续重试/告警）。
  cancelRevokedReminder(eventId,now=Date.now()) {
    return this.tx(()=>{
      if(this.db.prepare('SELECT 1 FROM outbox WHERE event_id=?').get(eventId))return false;
      if(this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='owner_reminders'").get()){
        this.db.prepare(`UPDATE owner_reminders SET status='cancelled',updated_at=?
          WHERE status='pending' AND 'proactive:reminder:'||id=?`).run(now,eventId);
      }
      const changed=this.db.prepare("UPDATE inbox SET state='skipped' WHERE event_id=? AND state='proactive'").run(eventId);
      if(changed.changes)this.db.prepare("UPDATE event_work SET reason='proactive-memory-source-changed',skipped_at=? WHERE event_id=?").run(now,eventId);
      return true;
    });
  }
  skip(eventId,reason='no-reply',now=Date.now()) {
    return this.tx(()=>{
      if(!this.db.prepare("UPDATE inbox SET state='skipped' WHERE event_id=? AND state<>'cancelled'").run(eventId).changes)return;
      this.db.prepare('UPDATE event_work SET reason=?,skipped_at=? WHERE event_id=?').run(String(reason),now,eventId);
    });
  }
  requeueLeased() {
    // 运行时启动/恢复时，上一进程留下的 leased 任务不可能还在发送
    // （transport 进程已随 runtime 停止）。执行过的会带 executed_at，保留待核对；
    // 没执行的直接回 pending，否则 claim 会一直认为「已有任务在执行」而不再发。
    return this.db.prepare(
      "UPDATE outbox SET status='pending' WHERE status='leased' AND executed_at IS NULL"
    ).run();
  }
  recover(now,sourceRevoked) {
    // 已开始执行的任务即使未到租约时间，也不能在另一进程里重领。
    // 在线回收仅处理到期租约；重启后的执行核对由 transport 的持久记录补报。
    this.db.prepare("UPDATE outbox SET status='unknown' WHERE status='executing' AND lease_until<=?").run(now);
    // 保留上一租约身份，允许先补报尚未执行的失败回执；再次 claim 时会分配新租约。
    this.db.prepare("UPDATE outbox SET status='pending' WHERE status='leased' AND lease_until<=?").run(now);
    const expired=this.db.prepare("UPDATE outbox SET status='expired' WHERE status='pending' AND expires_at<=? RETURNING event_id").all(now);
    // unknown 会阻塞同会话后续任务（见 claim 里的 NOT EXISTS）。它只在三种情况下离开：
    // 核对出唯一本人消息证据（confirmed）、人工取消，或者这里——早已过期且核对不出证据。
    // 不处理的话，一条误判 unknown 就能把整个私聊/群聊永久堵死：真机 20:41 那条撤回
    // 消息把私聊堵了 8 分钟，靠的就是 Python 侧的 expire_stale_unknown；宿主侧此前没有等价逻辑。
    this.db.prepare("UPDATE outbox SET status='expired' WHERE status='unknown' AND expires_at<=?").run(now - staleUnknownGraceMs);
    this.db.prepare(`UPDATE outbox AS c SET status='cancelled' WHERE c.status='pending' AND c.bubble>0
      AND EXISTS(SELECT 1 FROM outbox p WHERE p.session_id=c.session_id AND p.turn_id=c.turn_id AND p.bubble<c.bubble
        AND p.status IN ('failed','unsupported','cancelled','expired'))`).run();
    if(sourceRevoked){
      for(const eventId of new Set(expired.map(row=>row.event_id)))this.restoreAbsorbed(eventId,sourceRevoked);
    }
  }
  releaseExpiredClaim(row,now,sourceRevoked) {
    return this.tx(()=>{
      const expired=this.db.prepare(`UPDATE outbox SET status='expired' WHERE command_id=? AND lease_id=?
        AND status='leased' AND executed_at IS NULL AND expires_at<=?`).run(row.command_id,row.lease_id,now);
      if(expired.changes)this.restoreAbsorbed(row.event_id,sourceRevoked);
    });
  }
  claim(accountId,now,leaseMs=30000,generation,allowedChats,sourceRevoked,awaitingRepair=[]) {
    required(accountId,'accountId');
    if(!Number.isSafeInteger(now)||!Number.isSafeInteger(leaseMs)||leaseMs<=0)throw new TypeError('租约时间无效');
    if(!this.db.prepare("SELECT 1 FROM outbox WHERE account_id=? AND status IN ('pending','leased','executing','unknown') LIMIT 1").get(accountId))return null;
    return this.tx(()=>{
      this.recover(now,sourceRevoked);
      // 一个微信账号的窗口动作只能串行。unknown 只阻塞它自己的会话。
      if(this.db.prepare("SELECT 1 FROM outbox WHERE account_id=? AND status IN ('leased','executing')").get(accountId))return null;
      const row=this.db.prepare(`SELECT c.* FROM outbox c JOIN inbox i ON i.event_id=c.event_id WHERE c.account_id=? AND c.status='pending'
        AND (c.not_before IS NULL OR c.not_before<=?)
        AND c.session_id NOT IN (SELECT value FROM json_each(?))
        AND (? IS NULL OR json_extract(i.payload,'$.generation')=?)
        AND (? IS NULL OR json_extract(i.payload,'$.chatType')||':'||c.chat_id IN(SELECT value FROM json_each(?)))
        AND (c.bubble=0 OR EXISTS(SELECT 1 FROM outbox p
          WHERE p.session_id=c.session_id AND p.turn_id=c.turn_id AND p.bubble=c.bubble-1
            AND p.status='confirmed' AND COALESCE(p.confirmed_at,json_extract(p.result,'$.evidence.observedAt'))+?<=?))
        AND NOT EXISTS(SELECT 1 FROM outbox p WHERE p.account_id=c.account_id AND p.chat_id=c.chat_id AND p.seq<c.seq
          AND p.status IN ('pending','leased','executing','unknown')) ORDER BY c.seq LIMIT 1`).get(accountId,now,JSON.stringify(awaitingRepair),generation??null,generation??null,allowedChats?JSON.stringify(allowedChats):null,allowedChats?JSON.stringify(allowedChats):null,bubbleGapMs,now);
      if(!row)return null;
      // A pre-upgrade draft may have bypassed the current enqueue guards.
      if(isMixedReasoningReply(row.text)||hasSilenceMarker(row.text)){
        this.#discardDraft(row.event_id,'outbound-leak-guard',now);
        return null;
      }
      const leaseId=randomUUID();
      this.db.prepare("UPDATE outbox SET status='leased',lease_id=?,lease_until=?,not_before=NULL,defer_reason=NULL WHERE command_id=?").run(leaseId,now+leaseMs,row.command_id);
      return {...row,status:'leased',lease_id:leaseId,lease_until:now+leaseMs,not_before:null,defer_reason:null};
    });
  }
  defer({commandId,leaseId,reason='draft-busy',delayMs=5000},now=Date.now(),sourceRevoked=null) {
    required(commandId,'commandId');
    required(leaseId,'leaseId');
    if(!['draft-busy'].includes(reason))throw new TypeError('不支持的延迟原因');
    const delay=Math.max(1000,Math.min(60000,Math.trunc(Number(delayMs)||5000)));
    return this.tx(()=>{
      const row=this.db.prepare('SELECT * FROM outbox WHERE command_id=?').get(commandId);
      if(!row||row.lease_id!==leaseId||row.status!=='leased'||row.executed_at!==null)throw new Error('仅未执行的当前租约允许延后重排');
      if(row.expires_at<=now){
        this.db.prepare("UPDATE outbox SET status='expired',lease_id=NULL,lease_until=NULL,not_before=NULL,defer_reason=NULL WHERE command_id=?").run(commandId);
        this.db.prepare("UPDATE outbox SET status='cancelled' WHERE session_id=? AND turn_id=? AND bubble>? AND status='pending'")
          .run(row.session_id,row.turn_id,row.bubble);
        if(sourceRevoked)this.restoreAbsorbed(row.event_id,sourceRevoked);
        return {deferred:false,expired:true};
      }
      const notBefore=Math.min(now+delay,row.expires_at);
      this.db.prepare("UPDATE outbox SET status='pending',lease_id=NULL,lease_until=NULL,not_before=?,defer_reason=? WHERE command_id=? AND lease_id=? AND status='leased' AND executed_at IS NULL")
        .run(notBefore,reason,commandId,leaseId);
      return {deferred:true,expired:false,notBefore};
    });
  }
  executing(commandId,leaseId,now,{allowCancelled=false}={}) {
    return this.tx(()=>{
      const row=this.status(commandId);
      // Recheck under the same write lock used by cancelStaleGroupDraft.
      if(allowCancelled&&row?.status==='cancelled'&&row.lease_id===leaseId&&row.executed_at===null){
        return {commandId,leaseId,executing:false,cancelled:true};
      }
      if(!row||row.lease_id!==leaseId||!['leased','executing'].includes(row.status)||row.lease_until<=now||row.expires_at<=now)throw new Error('租约失效，不可执行微信动作');
      if(row.status==='leased')this.db.prepare("UPDATE outbox SET status='executing',executed_at=? WHERE command_id=?").run(now,commandId);
      return{commandId,leaseId,executing:true};
    });
  }
  result({commandId,leaseId,status,code,evidence},now=Date.now(),onConfirmed=null,sourceRevoked=null) {
    if(!['confirmed','failed','unknown','unsupported'].includes(status))throw new TypeError('结果状态无效');
    const allowed=['failed','unsupported'].includes(status)&&typeof code==='string'&&/^[a-z0-9:-]{1,64}$/u.test(code)&&
      /^(?:blocked:)?(?:target-mismatch|duplicate-name|draft-busy|zero-(?:gbk-unsupported|chat-mismatch|draft-mismatch|encoding-unverified|no-send-button|no-input-field|input-not-empty|input-unreadable|tree-not-ready|uipi-denied|window-changed|pre-click-error|empty-after-sanitize|chat-not-found|need-switch|no-window|minimized)|authorization-revoked|expired|pre-send|host-unavailable|source-unavailable|memory-source-invalid|proactive-cancelled|(?:memory-|group-)?source-changed|changed-memory-source)$/u.test(code);
    const receipt={status,...(allowed?{code}:{}),evidence:evidence??null};
    const encoded=JSON.stringify(canonical(receipt));
    return this.tx(()=>{
      const row=this.db.prepare('SELECT * FROM outbox WHERE command_id=?').get(commandId);
      if(!row||row.lease_id!==leaseId)throw new Error('回执租约不匹配');
      if(row.result===encoded)return {duplicate:true};
      if(row.status===status&&['failed','unsupported'].includes(status)){
        let prev;
        try{prev={...JSON.parse(row.result),failedAt:undefined};}
        catch{throw new Error('结果状态冲突');}
        // 旧版回执未保存诊断码，仅在比较时补齐。
        if(allowed&&prev.code===undefined){
          prev.code=code;
          prev.evidence??=null;
        }
        if(JSON.stringify(canonical(prev))===encoded)return {duplicate:true};
      }
      // unknown 后允许同一执行租约补报已确认结果；不允许模型或其他租约覆盖。
      // expired 也不该是死胡同：dev.41 的过期放行会让「其实已经发出去」的命令被判 expired，
      // 之后核对出真实证据时必须能改回 confirmed，否则审计记录会永远说「没发」。
      // 这里只放开 expired → confirmed 一个方向；expired 绝不能被改回 pending/leased 重发。
      const expiredButConfirmed=row.status==='expired'&&status==='confirmed';
      // 源消息撤回、目标变化可以在执行授权前被拒绝。此时 transport 已持久失败，
      // 宿主仍可能是 leased，或重启后回到 pending；相同租约的失败必须能收尾。
      const failedBeforeAction=status==='failed'&&row.executed_at===null&&['leased','pending','expired'].includes(row.status);
      if(row.status==='cancelled'&&status==='failed'&&row.executed_at===null)return {duplicate:true};
      if(!expiredButConfirmed&&!failedBeforeAction&&(terminal.has(row.status)||!['executing','unknown'].includes(row.status)))throw new Error('结果状态冲突');
      if(row.status==='unknown'&&status!=='confirmed'&&status!=='unknown')throw new Error('未知结果需要核对证据');
      if(expiredButConfirmed&&(row.expires_at>Date.now()))throw new Error('未过期的命令不应被判过期');
      if(status==='confirmed'){
        const event=this.origin(commandId);
        if(!evidence||evidence.kind!=='observed-self-message'||typeof evidence.messageId!=='string'||!evidence.messageId.trim())throw new Error('确认发送必须带微信本人消息证据');
        if(['accountId','generation','chatId','chatType'].some(k=>evidence[k]!==event[k])||evidence.text!==row.text)throw new Error('确认消息的账号、目标或内容证据不匹配');
        if(!Number.isSafeInteger(evidence.observedAt)||row.executed_at===null||evidence.observedAt<row.executed_at)throw new Error('确认消息的时间证据无效');
        this.db.prepare('INSERT INTO send_evidence VALUES (?,?,?,?)').run(event.accountId,event.generation,evidence.messageId,commandId);
      }
      this.db.prepare('UPDATE outbox SET status=?,result=?,confirmed_at=? WHERE command_id=?')
        .run(status,status==='failed'&&row.event_id.startsWith('proactive:')
          ?JSON.stringify({...receipt,failedAt:now}):encoded,status==='confirmed'?now:null,commandId);
      if(status==='failed'||status==='unsupported'){
        this.db.prepare(`UPDATE outbox SET status='cancelled' WHERE session_id=? AND turn_id=? AND bubble>? AND status='pending'`)
          .run(row.session_id,row.turn_id,row.bubble);
        // The sender checks source changes before committing the send, including after execution authorization.
        if(sourceRevoked&&(failedBeforeAction||(status==='failed'&&evidence?.kind==='changed-memory-source'))){
          this.restoreAbsorbed(row.event_id,sourceRevoked);
        }
      }
      if(status==='confirmed')onConfirmed?.(evidence);
      return {duplicate:false};
    });
  }
  status(id) { return this.db.prepare('SELECT * FROM outbox WHERE command_id=?').get(id); }
  origin(id) { const row=this.db.prepare('SELECT i.payload FROM inbox i JOIN outbox o ON o.event_id=i.event_id WHERE o.command_id=?').get(id);return row?JSON.parse(row.payload):null; }
  // ---- 聊天登记（chats） ----
  // 一条聊天一行：发现的聊天、配置种子的聊天都记在这里。
  // replying 只在显式改过时才变，发现流程绝不会把已关掉的回应重新打开。
  ownerScope(accountId,generation) {
    return this.db.prepare('SELECT chat_id AS chatId,conflict FROM wechat_owner_scope WHERE account_id=? AND generation=?')
      .get(accountId,generation);
  }
  // Called inside the seed transaction. Never move an old task to a new target.
  reconcileOwner(accountId,generation,ownerId,conflict,now) {
    const previous=this.ownerScope(accountId,generation);
    const revoked=this.db.prepare(`UPDATE chats SET is_master=0,updated_at=? WHERE account_id=? AND generation=?
      AND chat_type='private' AND is_master=1 AND chat_id IS NOT ? RETURNING chat_id`).all(now,accountId,generation,ownerId);
    this.db.prepare('INSERT OR REPLACE INTO wechat_owner_scope VALUES (?,?,?,?)').run(accountId,generation,ownerId,Number(conflict));
    if(previous?.chatId===ownerId && !revoked.length && previous.conflict===Number(conflict))return;
    const oldIds=new Set(revoked.map(row=>row.chat_id));
    if(previous?.chatId && previous.chatId!==ownerId)oldIds.add(previous.chatId);
    const stale=this.db.prepare(`SELECT event_id FROM inbox WHERE (state IN ('proactive','processing') OR
      (state='outbox-created' AND EXISTS(SELECT 1 FROM outbox WHERE outbox.event_id=inbox.event_id AND status IN ('pending','leased'))))
      AND json_extract(payload,'$.accountId')=? AND json_extract(payload,'$.generation')=?
      AND json_extract(payload,'$.chatType')='private' AND json_extract(payload,'$.chatId') IS NOT ?
      AND (json_extract(payload,'$.origin')='proactive' OR json_extract(payload,'$.chatId') IN (SELECT value FROM json_each(?)))`)
      .all(accountId,generation,ownerId,JSON.stringify([...oldIds]));
    const cancel=this.db.prepare(`UPDATE outbox SET status='cancelled' WHERE event_id=? AND status IN ('pending','leased') AND executed_at IS NULL`);
    const expire=this.db.prepare("UPDATE event_work SET reason='owner-changed',expires_at=MIN(expires_at,?) WHERE event_id=?");
    const discard=this.db.prepare("UPDATE inbox SET state='cancelled' WHERE event_id=?");
    for(const {event_id:id} of stale){
      cancel.run(id);
      expire.run(now,id);
      discard.run(id);
    }
    if(this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='owner_reminders'").get()){
      this.db.prepare(`UPDATE owner_reminders SET status='cancelled',updated_at=?
        WHERE account_id=? AND chat_id IS NOT ? AND status='pending'`).run(now,accountId,ownerId);
    }
  }
  recentTraces(accountId,generation,chats,{runtimeState='ready',ownerConflict=false,workerHealth=null,limit=15}={}) {
    const allowed=new Map(chats.map(chat=>[chat.chatType+':'+chat.chatId,chat]));
    const size=Math.trunc(Number(limit));
    if(!allowed.size||!Number.isSafeInteger(size)||size<=0)return [];
    // 按会话使用 inbox_inbound_chat_time 倒序取候选，再合并最近 N 条。
    // 单条 SELECT 让接收、处理和回执来自同一 SQLite 读快照。
    const rows=this.db.prepare(`
      WITH recent AS MATERIALIZED (
        SELECT i.rowid AS rid,json_extract(i.payload,'$.sentAt') AS at
        FROM json_each($chats) AS chat CROSS JOIN inbox i
        WHERE i.rowid IN (
          SELECT rowid FROM inbox WHERE ${inboundOriginSql}
            AND json_extract(payload,'$.accountId')=$account AND json_extract(payload,'$.generation')=$generation
            AND json_extract(payload,'$.chatType')=json_extract(chat.value,'$[0]')
            AND json_extract(payload,'$.chatId')=json_extract(chat.value,'$[1]')
          ORDER BY json_extract(payload,'$.sentAt') DESC,rowid DESC LIMIT $size
        ) ORDER BY at DESC,rid DESC LIMIT $size
      )
      SELECT i.event_id,substr(i.event_id,6,12) AS id,i.state,i.group_deferred,w.reason,recent.at,
        json_extract(payload,'$.chatType') AS chatType,json_extract(payload,'$.chatId') AS chatId,
        json_extract(payload,'$.senderId') AS senderId,json_extract(payload,'$.groupTrigger') AS trigger,
        json_extract(payload,'$.mentionedSelf') AS mentioned,c.display_name,c.replying,c.is_master,
        EXISTS(SELECT 1 FROM chats m WHERE m.account_id=$account AND m.generation=$generation AND m.chat_type='private'
          AND m.is_master=1 AND m.chat_id=json_extract(payload,'$.senderId')) AS byOwner,
        (SELECT json_group_array(json_object('status',status,'executed_at',executed_at,
          'deferReason',defer_reason,
          'kind',json_extract(proof,'$.evidence.kind'),'code',json_extract(proof,'$.evidence.code'),
          'reason',json_extract(proof,'$.reason'),'error',json_extract(proof,'$.code'),
          'detail',json_extract(proof,'$.evidence.reason'),'signal',signal) ORDER BY bubble)
          FROM (SELECT status,executed_at,defer_reason,bubble,CASE WHEN json_valid(result) THEN result END proof,
            CASE WHEN result LIKE 'blocked:%' THEN result END signal FROM outbox WHERE event_id=i.event_id)) bubbles
      FROM recent JOIN inbox i ON i.rowid=recent.rid LEFT JOIN event_work w ON w.event_id=i.event_id
      LEFT JOIN chats c ON c.account_id=$account AND c.generation=$generation
        AND c.chat_type=json_extract(payload,'$.chatType') AND c.chat_id=json_extract(payload,'$.chatId')
      ORDER BY recent.at DESC,recent.rid DESC`).all({$account:accountId,$generation:generation,$size:size,
        $chats:JSON.stringify([...allowed.values()].map(chat=>[chat.chatType,chat.chatId]))});
    return rows.map(row=>traceFor(row,allowed.get(row.chatType+':'+row.chatId),JSON.parse(row.bubbles),
      {runtimeState,ownerConflict,workerHealth}));
  }
  listChats(accountId,generation) {
    return this.db.prepare('SELECT * FROM chats WHERE account_id=? AND generation=? ORDER BY chat_type,display_name').all(accountId,generation);
  }
  getChat(accountId,generation,chatType,chatId) {
    return this.db.prepare('SELECT * FROM chats WHERE account_id=? AND generation=? AND chat_type=? AND chat_id=?').get(accountId,generation,chatType,chatId);
  }
  /**
   * 登记或更新一条聊天。
   * @param {{chatType,chatId,displayName,alias?,isMaster?,focusPolicy?,groupMode?,members?,triggerText?,triggerSenderId?,replying?,source?}} chat
   * @returns {{created:boolean,changed:boolean}} 用于面板/日志判断是否要新建会话。
   */
  upsertChat(accountId,generation,chat,now=Date.now()) {
    const chatType=required(chat?.chatType,'chatType');
    if(!['private','group'].includes(chatType))throw new TypeError('无效 chatType');
    const chatId=required(chat?.chatId,'chatId');
    const displayName=typeof chat?.displayName==='string'&&chat.displayName.trim()?chat.displayName.trim():chatId;
    const focusPolicy=['background-only','foreground-allowed'].includes(chat?.focusPolicy)?chat.focusPolicy:'background-only';
    const existing=this.getChat(accountId,generation,chatType,chatId);
    const members=chat?.members&&typeof chat.members==='object'?JSON.stringify(chat.members):null;
    if(!existing){
      this.db.prepare(`INSERT INTO chats(account_id,generation,chat_type,chat_id,display_name,alias,is_master,focus_policy,group_mode,members,trigger_text,trigger_sender_id,replying,source,discovered_at,updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(accountId,generation,chatType,chatId,displayName,chat?.alias??null,
        chat?.isMaster?1:0,focusPolicy,chat?.groupMode??null,members,chat?.triggerText??null,chat?.triggerSenderId??null,
        chat?.replying?1:0,chat?.source??'discovered',now,now);
      return {created:true,changed:true};
    }
    // 只更新传输侧事实（名字/成员），不覆盖用户显式设置过的 replying 与焦点策略，
    // 除非调用方明确给了这两个值。
    const next={displayName,source:chat.source==='configured'?'configured':(existing.source==='removed'&&chat.source==='discovered'?'discovered':existing.source),alias:chat?.alias??existing.alias,isMaster:chat?.isMaster===undefined?existing.is_master:(chat.isMaster?1:0),
      focusPolicy:chat?.focusPolicy?focusPolicy:existing.focus_policy,
      groupMode:chat?.groupMode===undefined?existing.group_mode:chat.groupMode,
      members:members??existing.members,
      triggerText:chat?.triggerText===undefined?existing.trigger_text:chat.triggerText,
      triggerSenderId:chat?.triggerSenderId===undefined?existing.trigger_sender_id:chat.triggerSenderId,
      replying:chat?.replying===undefined?existing.replying:(chat.replying?1:0)};
    const changed=Object.entries(next).some(([k,v])=>({
      displayName:existing.display_name,source:existing.source,alias:existing.alias,isMaster:existing.is_master,focusPolicy:existing.focus_policy,
      groupMode:existing.group_mode,members:existing.members,triggerText:existing.trigger_text,
      triggerSenderId:existing.trigger_sender_id,replying:existing.replying,
    })[k]!==v);
    if(changed)this.db.prepare(`UPDATE chats SET display_name=?,source=?,alias=?,is_master=?,focus_policy=?,group_mode=?,members=?,
      trigger_text=?,trigger_sender_id=?,replying=?,updated_at=? WHERE account_id=? AND generation=? AND chat_type=? AND chat_id=?`)
      .run(next.displayName,next.source,next.alias,next.isMaster,next.focusPolicy,next.groupMode,next.members,next.triggerText,
        next.triggerSenderId,next.replying,now,accountId,generation,chatType,chatId);
    return {created:false,changed};
  }
  #discardDraft(id,reason,now) {
    this.db.prepare(`UPDATE outbox SET status='cancelled',result=? WHERE event_id=?
      AND status IN ('pending','leased') AND executed_at IS NULL`)
      .run(JSON.stringify({status:'cancelled',reason,evidence:null}),id);
    if(reason==='memory-source-changed')this.restoreAbsorbed(id,source=>this.wechatRevoked(source)||this.contactSourceRevoked?.(source));
    const changed=this.db.prepare(`UPDATE inbox SET state='cancelled' WHERE event_id=?
      AND NOT EXISTS(SELECT 1 FROM outbox WHERE event_id=? AND (executed_at IS NOT NULL OR status IN ('executing','unknown','confirmed')))`).run(id,id);
    if(changed.changes)this.db.prepare('UPDATE event_work SET reason=?,skipped_at=?,expires_at=MIN(expires_at,?) WHERE event_id=?')
      .run(reason,now,now,id);
  }
  setReplyingInTx(accountId,generation,chatType,chatId,replying,now=Date.now()) {
    const scope=[accountId,generation,chatType,chatId];
    const result=this.db.prepare('UPDATE chats SET replying=?,updated_at=? WHERE account_id=? AND generation=? AND chat_type=? AND chat_id=?')
      .run(replying?1:0,now,...scope);
    if(!replying&&result.changes){
      const drafts=this.db.prepare(`SELECT event_id FROM inbox WHERE ${inboxChatSql} AND
        (state IN ('received','processing','proactive','pending','leased','generating') OR
         EXISTS(SELECT 1 FROM outbox WHERE event_id=inbox.event_id AND status IN ('pending','leased') AND executed_at IS NULL))`).all(...scope);
      for(const {event_id:id} of drafts)this.#discardDraft(id,'replying-disabled',now);
    }
    return result;
  }
  setReplying(accountId,generation,chatType,chatId,replying,now=Date.now()) {
    return this.tx(()=>this.setReplyingInTx(accountId,generation,chatType,chatId,replying,now));
  }
  setChatSource(accountId,generation,chatType,chatId,source,now=Date.now()) {
    return this.db.prepare('UPDATE chats SET source=?,updated_at=? WHERE account_id=? AND generation=? AND chat_type=? AND chat_id=?')
      .run(source,now,accountId,generation,chatType,chatId);
  }
  getChatDefaultModel(accountId,generation,chatType,chatId) {
    const row=this.db.prepare('SELECT default_model FROM chats WHERE account_id=? AND generation=? AND chat_type=? AND chat_id=?')
      .get(accountId,generation,chatType,chatId);
    if(!row?.default_model||typeof row.default_model!=='string')return null;
    try{return normalizeModelSelection(JSON.parse(row.default_model));}
    catch{return null;}
  }
  setChatDefaultModel(accountId,generation,chatType,chatId,selection,now=Date.now()) {
    const normalized=selection==null?null:normalizeModelSelection(selection);
    if(selection!=null&&!normalized)throw new TypeError('无效会话默认模型');
    return this.db.prepare('UPDATE chats SET default_model=?,updated_at=? WHERE account_id=? AND generation=? AND chat_type=? AND chat_id=?')
      .run(normalized?JSON.stringify(normalized):null,now,accountId,generation,chatType,chatId);
  }
  resetSessionUsage(sessionId, now = Date.now()) {
    const id = String(sessionId);
    const row = this.db.prepare('SELECT COALESCE(MAX(rowid),0) AS rid FROM event_work WHERE session_id=?').get(id);
    const afterRowid = Number(row?.rid ?? 0);
    this.db.prepare(`INSERT INTO session_usage_resets(session_id,after_rowid,reset_at) VALUES (?,?,?)
      ON CONFLICT(session_id) DO UPDATE SET
        after_rowid=MAX(session_usage_resets.after_rowid, excluded.after_rowid),
        reset_at=excluded.reset_at`)
      .run(id, afterRowid, Number(now));
    return afterRowid;
  }
  // ---- 会话轮转 ----
  // 只统计真正派发过的回合：input_text 是本轮完整正文（含宿主注入的历史），
  // 字符数按它算才是模型每轮真正要读的量。
  sessionUsage(sessionId) {
    const id = String(sessionId);
    const afterRowid = Number(this.db.prepare('SELECT after_rowid FROM session_usage_resets WHERE session_id=?').get(id)?.after_rowid ?? 0);
    const row=this.db.prepare(`SELECT COUNT(*) AS turns,COALESCE(SUM(LENGTH(COALESCE(input_text,''))),0) AS chars
      FROM event_work WHERE session_id=? AND rowid>?`).get(id, afterRowid);
    return {turns:Number(row?.turns??0),chars:Number(row?.chars??0)};
  }
  // 最近几轮：给摘要用。回复只取已确认的 outbox，按气泡顺序拼起来。
  sessionTurns(sessionId,limit=40) {
    const id = String(sessionId);
    const size=Math.max(1,Math.min(200,Number(limit)||40));
    const afterRowid = Number(this.db.prepare('SELECT after_rowid FROM session_usage_resets WHERE session_id=?').get(id)?.after_rowid ?? 0);
    return this.db.prepare(`SELECT w.created_at AS at,json_extract(i.payload,'$.text') AS user,
      (SELECT group_concat(o.text,char(10)) FROM outbox o
        WHERE o.session_id=w.session_id AND o.event_id=w.event_id AND o.status='confirmed'
        ORDER BY o.bubble) AS reply
      FROM event_work w JOIN inbox i ON i.event_id=w.event_id
      WHERE w.session_id=? AND w.rowid>? AND ${inboundOriginSql} ORDER BY w.created_at DESC LIMIT ?`).all(id, afterRowid, size).reverse();
  }
  saveChatSummary(accountId,generation,chatType,chatId,{summary,upto,at=Date.now()}) {
    return this.db.prepare(`UPDATE chats SET summary=?,summary_upto=?,summary_at=?,updated_at=?
      WHERE account_id=? AND generation=? AND chat_type=? AND chat_id=?`)
      .run(String(summary??''),Number(upto)||0,at,at,accountId,generation,chatType,chatId);
  }
  // 摘要水位之后的入站条数（含没被回复的）：用来判断「又聊了够多，该更新摘要了」。
  pendingSince(accountId,generation,chatType,chatId,rowid=0) {
    const row=this.db.prepare(`SELECT COUNT(*) AS n FROM inbox WHERE json_extract(payload,'$.accountId')=?
      AND json_extract(payload,'$.generation')=? AND json_extract(payload,'$.chatType')=? AND json_extract(payload,'$.chatId')=?
      AND ${inboundOriginSql} AND rowid>?`).get(accountId,generation,chatType,chatId,Number(rowid)||0);
    return Number(row?.n??0);
  }
  /** 只读汇总每个会话的最近交互时间与今日已确认送达数（零正文）。 */
  peerActivity(accountId, generation, now = Date.now()) {
    const map = new Map();
    if (!accountId || !generation) return map;
    const offset = 8 * 3_600_000;
    const dayMs = 24 * 3_600_000;
    const todayStart = Math.floor((now + offset) / dayMs) * dayMs - offset;
    const ensure = chatId => {
      let item = map.get(chatId);
      if (!item) { item = { lastActiveAt: null, todayConfirmed: 0 }; map.set(chatId, item); }
      return item;
    };
    const outRows = this.db.prepare(`SELECT chat_id,
        MAX(executed_at) AS last_sent_at,
        SUM(CASE WHEN status='confirmed' AND executed_at>=? THEN 1 ELSE 0 END) AS today_confirmed
      FROM outbox WHERE account_id=? GROUP BY chat_id`).all(todayStart, accountId);
    for (const row of outRows) {
      if (!row?.chat_id) continue;
      const item = ensure(row.chat_id);
      if (Number.isFinite(row.last_sent_at) && row.last_sent_at > 0) item.lastActiveAt = row.last_sent_at;
      item.todayConfirmed = Math.max(0, Number(row.today_confirmed) || 0);
    }
    const inRows = this.db.prepare(`SELECT
        json_extract(payload,'$.chatId') AS chat_id,
        MAX(json_extract(payload,'$.sentAt')) AS last_in_at
      FROM (SELECT payload FROM inbox ORDER BY rowid DESC LIMIT 400)
      WHERE json_extract(payload,'$.accountId')=? AND json_extract(payload,'$.generation')=?
        AND COALESCE(json_extract(payload,'$.origin'),'')<>'proactive'
      GROUP BY chat_id`).all(accountId, generation);
    for (const row of inRows) {
      if (!row?.chat_id) continue;
      const item = ensure(row.chat_id);
      const ts = Number(row.last_in_at);
      if (Number.isFinite(ts) && ts > 0 && (item.lastActiveAt == null || ts > item.lastActiveAt)) {
        item.lastActiveAt = ts;
      }
    }
    return map;
  }
  maxInboxRowid(accountId,generation,chatType,chatId) {
    const row=this.db.prepare(`SELECT MAX(rowid) AS rid FROM inbox WHERE json_extract(payload,'$.accountId')=?
      AND json_extract(payload,'$.generation')=? AND json_extract(payload,'$.chatType')=? AND json_extract(payload,'$.chatId')=?
      AND ${inboundOriginSql}`)
      .get(accountId,generation,chatType,chatId);
    return Number(row?.rid??0);
  }
  /** 清理某账号某世代下的全部聊天登记（重建会话用）。 */
  clearChats(accountId,generation) {
    return this.db.prepare('DELETE FROM chats WHERE account_id=? AND generation=?').run(accountId,generation);
  }
  listBindings(accountId,generation) {
    return this.db.prepare('SELECT * FROM conversation_bindings WHERE account_id=? AND generation=? ORDER BY chat_type,chat_id').all(accountId,generation);
  }
  /** 解绑全部会话（重建会话用）；返回被解绑的会话 ID 清单，供宿主归档。 */
  clearBindings(accountId,generation) {
    return this.tx(()=>{
      const rows=this.listBindings(accountId,generation);
      for(const row of rows){
        this.db.prepare('DELETE FROM conversation_closure WHERE binding_key=?').run(row.binding_key);
        this.db.prepare('DELETE FROM session_usage_resets WHERE session_id=?').run(row.session_id);
      }
      this.db.prepare('DELETE FROM conversation_bindings WHERE account_id=? AND generation=?').run(accountId,generation);
      return rows;
    });
  }
  async backup(file) { await backup(this.db,file); }
  getClosure(bindingKey) {
    return this.db.prepare('SELECT * FROM conversation_closure WHERE binding_key=?').get(String(bindingKey)) ?? null;
  }
  recordClosure({ bindingKey, chatType, chatId, closedAt, cooldownUntil = null, reason = '', summary = '', nextOpening = '', eventId = null, policyRevision = null, sessionId = null, sourceIds = [] }) {
    const encodedSources = JSON.stringify([...new Set((Array.isArray(sourceIds) ? sourceIds : []).filter(Boolean))]);
    this.db.prepare(`INSERT INTO conversation_closure(binding_key,chat_type,chat_id,closed_at,cooldown_until,reason,summary,next_opening,reopened_at,reopen_reason,event_id,policy_revision,session_id,source_ids)
      VALUES (?,?,?,?,?,?,?,?,NULL,NULL,?,?,?,?)
      ON CONFLICT(binding_key) DO UPDATE SET
        chat_type=excluded.chat_type,chat_id=excluded.chat_id,closed_at=excluded.closed_at,
        cooldown_until=excluded.cooldown_until,reason=excluded.reason,summary=excluded.summary,
        next_opening=excluded.next_opening,reopened_at=NULL,reopen_reason=NULL,
        event_id=excluded.event_id,policy_revision=excluded.policy_revision,session_id=excluded.session_id,source_ids=excluded.source_ids`)
      .run(
        String(bindingKey), String(chatType), String(chatId), Number(closedAt),
        cooldownUntil == null ? null : Number(cooldownUntil), String(reason ?? ''), String(summary ?? ''), String(nextOpening ?? ''),
        eventId == null ? null : String(eventId), policyRevision == null ? null : String(policyRevision),
        sessionId == null ? null : String(sessionId), encodedSources,
      );
    return this.getClosure(bindingKey);
  }
  clearClosure(bindingKey) {
    return this.db.prepare('DELETE FROM conversation_closure WHERE binding_key=?').run(String(bindingKey));
  }
  reopenClosure(bindingKey, now = Date.now(), reason = 'incoming') {
    const existing = this.getClosure(bindingKey);
    if (!existing || existing.reopened_at != null) return existing;
    this.db.prepare('UPDATE conversation_closure SET cooldown_until=NULL,reopened_at=?,reopen_reason=? WHERE binding_key=?')
      .run(Number(now), String(reason ?? 'incoming'), String(bindingKey));
    return this.getClosure(bindingKey);
  }
  listActiveClosures(now = Date.now()) {
    return this.db.prepare('SELECT * FROM conversation_closure WHERE reopened_at IS NULL AND cooldown_until IS NOT NULL AND cooldown_until>?').all(Number(now));
  }
  close() { this.db.close(); }
}

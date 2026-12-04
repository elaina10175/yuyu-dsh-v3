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

export class Ledger {
  constructor(file) {
    this.db=new DatabaseSync(file);
    if(this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='schema_version'").get()){
      const versions=this.db.prepare('SELECT version FROM schema_version').all();
      if(versions.length!==1||![1,2,3,4,5,6].includes(versions[0].version)){this.db.close();throw new Error('数据库版本不受支持');}
    }
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS schema_version(version INTEGER PRIMARY KEY);
      INSERT INTO schema_version SELECT 6 WHERE NOT EXISTS(SELECT 1 FROM schema_version);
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
    if(this.db.prepare('SELECT version FROM schema_version').get().version===1)this.tx(()=>{
      this.db.exec('ALTER TABLE outbox ADD COLUMN executed_at INTEGER');
      this.db.exec('UPDATE schema_version SET version=2');
    });
    if(this.db.prepare('SELECT version FROM schema_version').get().version===2)this.db.exec('UPDATE schema_version SET version=3');
    if(this.db.prepare('SELECT version FROM schema_version').get().version===3)this.tx(()=>{
      const columns=this.db.prepare('PRAGMA table_info(event_work)').all();
      if(!columns.some(column=>column.name==='input_text'))this.db.exec('ALTER TABLE event_work ADD COLUMN input_text TEXT');
      this.db.exec('UPDATE schema_version SET version=4');
    });
    // v5：新增 chats 聊天登记表（上面 CREATE TABLE IF NOT EXISTS 已建好，这里只推进版本号）。
    // 老库升级不预填内容——真实的聊天列表由 transport 的自动发现上报，配置里的 peers/groups 作为种子。
    // 记下这次是不是从 v4 升上来的：升级意味着从「两个固定白名单聊天」变成
    // 「每个聊天一个会话」，旧会话要在首次启动时统一解绑归档重来（一次性迁移）。
    if(this.db.prepare('SELECT version FROM schema_version').get().version===4){
      this.migratedFrom=4;
      this.db.exec('UPDATE schema_version SET version=5');
    }
    // v6：chats 增加会话摘要（轮转时把旧会话压成一段背景），不清空任何既有数据。
    if(this.db.prepare('SELECT version FROM schema_version').get().version===5)this.tx(()=>{
      const columns=this.db.prepare('PRAGMA table_info(chats)').all();
      if(!columns.some(column=>column.name==='summary'))this.db.exec('ALTER TABLE chats ADD COLUMN summary TEXT');
      if(!columns.some(column=>column.name==='summary_upto'))this.db.exec('ALTER TABLE chats ADD COLUMN summary_upto INTEGER');
      if(!columns.some(column=>column.name==='summary_at'))this.db.exec('ALTER TABLE chats ADD COLUMN summary_at INTEGER');
      this.db.exec('UPDATE schema_version SET version=6');
    });
    const versions=this.db.prepare('SELECT version FROM schema_version').all();
    if(versions.length!==1||versions[0].version!==6){this.db.close();throw new Error('数据库版本不受支持');}
    // Additive columns keep the previous package usable for rollback.
    for(const [table,name,type] of [
      ['inbox','received_at','INTEGER'],
      ['event_work','batch_source_ids','TEXT'],
      ['event_work','skipped_at','INTEGER'],
      ['event_work','turn_speakers','TEXT'],
      ['event_work','wake_reason','TEXT'],
      ['outbox','confirmed_at','INTEGER'],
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
  receive(events,now=Date.now()) {
    return this.tx(()=>events.map(event=>{
      validateEvent(event);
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
        WHERE a.event_id=? AND p.state IN ('processing','outbox-created','skipped')`).get(event.eventId);
      const initialState=event.groupTrigger==='context'?'ignored':(absorbed?'skipped':'received');
      this.db.prepare('INSERT INTO inbox(event_id,payload,hash,state,received_at) VALUES (?,?,?,?,?)')
        .run(event.eventId,payload,hash,initialState,now);
      return {eventId:event.eventId,durable:true,duplicate:false};
    }));
  }
  receiveProactive(event,now=Date.now()) {
    if(event?.version!==1||event.origin!=='proactive'||
      !['bili-dynamic','bili-share','owner-outreach','thread-followup','morning-greeting','evening-greeting','system-alert'].includes(event.proactiveKind))
      throw new TypeError('无效 proactive 事件');
    for(const name of ['eventId','accountId','generation','chatId','sourceCursor'])required(event[name],name);
    if(!/^proactive:.+/u.test(event.eventId)||!event.sourceCursor.startsWith('proactive:')||
      !['private','group'].includes(event.chatType)||event.senderId!==event.accountId||event.kind!=='text'||
      typeof event.text!=='string'||!Number.isSafeInteger(event.sentAt)||event.sentAt<0)
      throw new TypeError('无效 proactive 事件');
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
      AND (? IS NULL OR json_extract(payload,'$.proactiveKind') IN (SELECT value FROM json_each(?)))`)
      .get(accountId,chatId,accountId,generation,chatType,chatId,dayStartMs,kindList,kindList);
    return {count:row.count,lastFailedAt:row.lastFailedAt};
  }
  proactiveOutcomeStatus(eventId) {
    const event=this.db.prepare("SELECT state FROM inbox WHERE event_id=? AND json_extract(payload,'$.origin')='proactive'").get(eventId);
    if(!event)return 'none';
    const statuses=this.db.prepare('SELECT status FROM outbox WHERE event_id=?').all(eventId).map(row=>row.status);
    if(statuses.some(status=>['pending','leased','executing','unknown'].includes(status)))return 'in-flight';
    if(statuses.includes('failed'))return 'failed';
    if(statuses.includes('confirmed'))return 'confirmed';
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
  // 目标只从持久入站事实派生，调用方无法另指定聊天目标。
  enqueue({eventId,sessionId,turnId,texts,expiresAt,focusPolicy='background-only'}) {
    required(sessionId,'sessionId');required(turnId,'turnId');
    if(!Array.isArray(texts)||!texts.length||texts.some(t=>typeof t!=='string'||!t.trim()))throw new TypeError('回复不能为空');
    if(!Number.isSafeInteger(expiresAt)||expiresAt<=0)throw new TypeError('expiresAt 无效');
    if(!['background-only','foreground-allowed'].includes(focusPolicy))throw new TypeError('焦点策略无效');
    return this.tx(()=>{
      const row=this.db.prepare('SELECT payload FROM inbox WHERE event_id=?').get(eventId);
      if(!row)throw new Error('来源事件尚未持久接收');
      const event=JSON.parse(row.payload);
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
  skip(eventId,reason='no-reply',now=Date.now()) {
    return this.tx(()=>{
      this.db.prepare("UPDATE inbox SET state='skipped' WHERE event_id=?").run(eventId);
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
  recover(now) {
    // 已开始执行的任务即使未到租约时间，也不能在另一进程里重领。
    // 在线回收仅处理到期租约；重启后的执行核对由 transport 的持久记录补报。
    this.db.prepare("UPDATE outbox SET status='unknown' WHERE status='executing' AND lease_until<=?").run(now);
    // 保留上一租约身份，允许先补报尚未执行的失败回执；再次 claim 时会分配新租约。
    this.db.prepare("UPDATE outbox SET status='pending' WHERE status='leased' AND lease_until<=?").run(now);
    this.db.prepare("UPDATE outbox SET status='expired' WHERE status='pending' AND expires_at<=?").run(now);
    // unknown 会阻塞同会话后续任务（见 claim 里的 NOT EXISTS）。它只在三种情况下离开：
    // 核对出唯一本人消息证据（confirmed）、人工取消，或者这里——早已过期且核对不出证据。
    // 不处理的话，一条误判 unknown 就能把整个私聊/群聊永久堵死：真机 20:41 那条撤回
    // 消息把私聊堵了 8 分钟，靠的就是 Python 侧的 expire_stale_unknown；宿主侧此前没有等价逻辑。
    this.db.prepare("UPDATE outbox SET status='expired' WHERE status='unknown' AND expires_at<=?").run(now - staleUnknownGraceMs);
    this.db.prepare(`UPDATE outbox AS c SET status='cancelled' WHERE c.status='pending' AND c.bubble>0
      AND EXISTS(SELECT 1 FROM outbox p WHERE p.session_id=c.session_id AND p.turn_id=c.turn_id AND p.bubble<c.bubble
        AND p.status IN ('failed','unsupported','cancelled','expired'))`).run();
  }
  claim(accountId,now,leaseMs=30000,generation,allowedChats) {
    required(accountId,'accountId');
    if(!Number.isSafeInteger(now)||!Number.isSafeInteger(leaseMs)||leaseMs<=0)throw new TypeError('租约时间无效');
    if(!this.db.prepare("SELECT 1 FROM outbox WHERE account_id=? AND status IN ('pending','leased','executing','unknown') LIMIT 1").get(accountId))return null;
    return this.tx(()=>{
      this.recover(now);
      // 一个微信账号的窗口动作只能串行。unknown 只阻塞它自己的会话。
      if(this.db.prepare("SELECT 1 FROM outbox WHERE account_id=? AND status IN ('leased','executing')").get(accountId))return null;
      const row=this.db.prepare(`SELECT c.* FROM outbox c JOIN inbox i ON i.event_id=c.event_id WHERE c.account_id=? AND c.status='pending'
        AND (? IS NULL OR json_extract(i.payload,'$.generation')=?)
        AND (? IS NULL OR json_extract(i.payload,'$.chatType')||':'||c.chat_id IN(SELECT value FROM json_each(?)))
        AND (c.bubble=0 OR EXISTS(SELECT 1 FROM outbox p
          WHERE p.session_id=c.session_id AND p.turn_id=c.turn_id AND p.bubble=c.bubble-1
            AND p.status='confirmed' AND COALESCE(p.confirmed_at,json_extract(p.result,'$.evidence.observedAt'))+?<=?))
        AND NOT EXISTS(SELECT 1 FROM outbox p WHERE p.account_id=c.account_id AND p.chat_id=c.chat_id AND p.seq<c.seq
          AND p.status IN ('pending','leased','executing','unknown')) ORDER BY c.seq LIMIT 1`).get(accountId,generation??null,generation??null,allowedChats?JSON.stringify(allowedChats):null,allowedChats?JSON.stringify(allowedChats):null,bubbleGapMs,now);
      if(!row)return null;
      const leaseId=randomUUID();
      this.db.prepare("UPDATE outbox SET status='leased',lease_id=?,lease_until=? WHERE command_id=?").run(leaseId,now+leaseMs,row.command_id);
      return {...row,status:'leased',lease_id:leaseId,lease_until:now+leaseMs};
    });
  }
  executing(commandId,leaseId,now) {
    return this.tx(()=>{
      const row=this.status(commandId);
      if(!row||row.lease_id!==leaseId||!['leased','executing'].includes(row.status)||row.lease_until<=now||row.expires_at<=now)throw new Error('租约失效，不可执行微信动作');
      if(row.status==='leased')this.db.prepare("UPDATE outbox SET status='executing',executed_at=? WHERE command_id=?").run(now,commandId);
      return{commandId,leaseId,executing:true};
    });
  }
  result({commandId,leaseId,status,evidence},now=Date.now(),onConfirmed=null) {
    if(!['confirmed','failed','unknown','unsupported'].includes(status))throw new TypeError('结果状态无效');
    const encoded=JSON.stringify(canonical({status,evidence:evidence??null}));
    return this.tx(()=>{
      const row=this.db.prepare('SELECT * FROM outbox WHERE command_id=?').get(commandId);
      if(!row||row.lease_id!==leaseId)throw new Error('回执租约不匹配');
      if(row.result===encoded||(status==='failed'&&row.status==='failed'&&
        JSON.stringify(canonical({status,evidence:JSON.parse(row.result??'{}').evidence??null}))===encoded))return {duplicate:true};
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
          ?JSON.stringify({status,evidence:evidence??null,failedAt:now}):encoded,status==='confirmed'?now:null,commandId);
      if(status==='failed'||status==='unsupported'){
        this.db.prepare(`UPDATE outbox SET status='cancelled' WHERE session_id=? AND turn_id=? AND bubble>? AND status='pending'`)
          .run(row.session_id,row.turn_id,row.bubble);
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
    const next={displayName,alias:chat?.alias??existing.alias,isMaster:chat?.isMaster===undefined?existing.is_master:(chat.isMaster?1:0),
      focusPolicy:chat?.focusPolicy?focusPolicy:existing.focus_policy,
      groupMode:chat?.groupMode===undefined?existing.group_mode:chat.groupMode,
      members:members??existing.members,
      triggerText:chat?.triggerText===undefined?existing.trigger_text:chat.triggerText,
      triggerSenderId:chat?.triggerSenderId===undefined?existing.trigger_sender_id:chat.triggerSenderId,
      replying:chat?.replying===undefined?existing.replying:(chat.replying?1:0)};
    const changed=Object.entries(next).some(([k,v])=>({
      displayName:existing.display_name,alias:existing.alias,isMaster:existing.is_master,focusPolicy:existing.focus_policy,
      groupMode:existing.group_mode,members:existing.members,triggerText:existing.trigger_text,
      triggerSenderId:existing.trigger_sender_id,replying:existing.replying,
    })[k]!==v);
    if(changed)this.db.prepare(`UPDATE chats SET display_name=?,alias=?,is_master=?,focus_policy=?,group_mode=?,members=?,
      trigger_text=?,trigger_sender_id=?,replying=?,updated_at=? WHERE account_id=? AND generation=? AND chat_type=? AND chat_id=?`)
      .run(next.displayName,next.alias,next.isMaster,next.focusPolicy,next.groupMode,next.members,next.triggerText,
        next.triggerSenderId,next.replying,now,accountId,generation,chatType,chatId);
    return {created:false,changed};
  }
  setReplying(accountId,generation,chatType,chatId,replying,now=Date.now()) {
    return this.db.prepare('UPDATE chats SET replying=?,updated_at=? WHERE account_id=? AND generation=? AND chat_type=? AND chat_id=?')
      .run(replying?1:0,now,accountId,generation,chatType,chatId);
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

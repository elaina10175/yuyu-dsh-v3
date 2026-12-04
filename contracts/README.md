# 收发协议 v1

已实现脱敏离线闭环，未挂入生产自动 host/微信桥接。另有一条显式操作员诊断实际发出并以数据库确认，物理动作由 computer-use 受控执行。宿主账本 schema v2，网络 version 1，两者独立。

## 连接与身份

仅绑定 127.0.0.1 临时端口，基路径 /yuyu/v1。POST 带 Authorization: Bearer <专用随机 token> 和 Content-Type: application/json。token 至少 32 字节，独立于模型/DSH 登录凭据，不进 URL 或日志；生产下发和生命周期待接入。

每次请求带 version:1、accountId、generation，与服务固定绑定一致。拒绝浏览器 Origin、非 loopback Host、超 512 KiB 请求、超 100 事件批次。Python 不跟随重定向。

generation 是持久账号/数据库代际，不是每次重启临时随机值。spool 绑定不匹配即拒绝，不能按昵称合并。

## 接口

| POST 路径 | 额外请求 | 成功响应（另含 version:1） |
|---|---|---|
| /events | events 数组 | receipts：eventId、durable:true、duplicate |
| /claim | 无 | command 或 null |
| /executing | commandId、leaseId | commandId、leaseId、executing:true |
| /receipts | receipt | duplicate |

401 未授权；404 路由；400 无效 JSON/事件；409 绑定/状态冲突；413 超限；415 非 JSON。错误体不回传私聊、token 或堆栈。收到并校验完整成功响应后才标本地确认。

## 入站文字

字段：version、eventId、accountId、generation、chatType(private/group)、chatId、senderId、sourceCursor、sentAt、kind:text、text。sentAt 为 UTC 毫秒，sourceCursor 为字符串。eventId 用稳定数据库身份，不按正文去重，不以昵称代替身份。严格 reader 按各分片 local_id 读入，sourceCursor 可为包含 shard/localId/sortSeq 的 JSON 字符串，保留 64 位序列。

支持两段读取的群文字事件标记 `groupTrigger`。原生 @ 用 `mention`，按稳定消息身份抽中的消息用 `sample`，触发后回取的背景用 `context`。背景入站时直接记为已忽略，仍可按来源校验后用作上下文。未命中的元数据页可以只提交水位。

宿主整批事务提交后确认；重复 ID 内容冲突回滚全批。Python 观察/事件/水位同事务。非文字、自发和未解析身份仅本地留档。

## 出站及授权

command：version、commandId、accountId、generation、chatType、chatId、kind:text、text、focusPolicy(background-only/foreground-allowed)、expiresAt、leaseId、leaseUntil。目标与代际从可信入站派生，模型不另指定目标。

领取不是执行许可。宿主先持久 executing 并返回授权，Python 收到后再持久 executing，才能调用 sender。当前只有虚拟动作，没有 UIA sender。

未执行过期租约可重分；executing 过期进入 unknown。unknown 阻塞本聊天；每账号仅一个 leased/executing。Python 重启将 executing 变 unknown，不重复开始。

## 回执与证据

receipt：commandId、leaseId、status(confirmed/failed/unknown/unsupported)、evidence。

confirmed 证据包含 kind:observed-self-message，accountId/generation/chatType/chatId、完整 text、稳定 messageId、执行后 observedAt（UTC 毫秒）。仅代表本机观察到本人消息，不代表对方收到或已读。目标、正文、代际或时间不符拒绝；同消息不能确认两个命令。

真实 sender 还须证明本人消息关联、新鲜度和目标身份，不能只按已有相同文字确认。不同 JSON 字段顺序的同语义回执幂等。unknown 仅可由同租约匹配证据补为 confirmed，不能改失败后自动重发。

严格分页/分片检测及真实只读检查已实现；常驻调度、完整切换所有者、媒体/@/引用、人工核对、容量/速率和停用收束仍待实现，受控单条真机诊断不能替代完整自动收发验收。

# 羽羽 Core v1

`schema.json` 的 `$defs` 定义消息形状。桌宠 API 使用环回 HTTP、JSON 与 `Authorization: Bearer <token>`。发现文件只含 endpoint、协议版本和进程 generation。token 通过单独的本机凭据配置交付。拒绝浏览器 Origin、未知字段、超限请求和越权操作。微信沿用本机已验证的 ledger / dispatcher 边界。QQ 与 B 站预留命名空间。

| 方法与路径 | 请求 | 成功响应 |
| --- | --- | --- |
| GET /v1/health | 无 | health |
| POST /v1/events | event | ack（新事件 HTTP 202，重复 HTTP 200） |
| GET /v1/stream?cursor=N | 从 0 开始的整数 cursor | stream（最多 100 条，单次 JSON 轮询） |
| POST /v1/receipts | receipt | HTTP 204 |
| POST /v1/turns/{id}/cancel | 无 | HTTP 204 |
| GET /v1/persona/snapshot | 无，凭据决定场景 | snapshot（版本元数据） |
| POST /v1/native/context | nativeContext，`query` 可为空 | snapshot、临时 contextId、expiresAt、人设和获准召回的正文 |
| POST /v1/native/context/check | nativeContextCheck | HTTP 200 表示人设版本、权限及来源仍有效。HTTP 409 要求丢弃上下文 |
| POST /v1/native/memory/command | event，原桌宠输入及稳定事件编号 | handled、处理成功时的记忆回执。同一编号重传返回原回执 |
| POST /v1/native/memory/dialogue | nativeDialogue，原版桌宠持久聊天事件及撤回标记 | through，已记账的最后一个游标。启用 SurfCore 记忆时开放 |

原生共享接法使用后面三个接口，分别要求 `context:read`、`memory:command` 能力。调用方保留模型、插件和回复呈现。共享上下文绑定登记身份，最长两分钟，不能作为长期记忆缓存。记忆命令只接受明确的用户输入。无法确认执行结果时按拒绝重放处理，实际记录可在统一记忆管理中核对。

失败使用相应 HTTP 状态和 error。eventId 必须在 channel/account/epoch 内稳定。epoch 由 Core 登记，独立于进程 generation。身份、账号、能力、角色及回合归属以 Core 登记为准。不同 eventId 可以有相同正文。同一个键重传返回原 turnId，改正文或类型返回 409。接纳先落库。已经开始生成的回合在进程异常退出时标为 unknown，避免第二次生成。每个 conversation 串行。已完成输出按 cursor 查询，仅返回凭据有权读取、仍有效的动作。桌宠在执行前持久化 actionId/effect；崩溃时将进行中的动作标记 unknown。回执以 actionId/effect 幂等。取消应停止尚未执行的输出并在适配器中打断本地呈现。

角色固定为 yuyu。回合第一次生成时捕获 persona、style、policy 版本，重试使用同一组版本。源变更、解绑、遗忘和权限收紧可使回合失效。微信投递证据、租约与 unknown 保留既有语义。声音、气泡和表情需要各自确认实际效果。API 接纳和模型生成不能用作呈现回执。

# 羽羽 (Yuyu / `yuyu-dsh-v3`)

> **本地优先、跨端共享的 AI 伴侣核心引擎：统一记忆与人物卡、拟人对话节奏、群聊分级门控、主动生活节律与零焦点可靠投递架构**
>
> *A local-first, cross-channel AI companion engine & reference architecture (Desktop Companion + WeChat Private/Group), featuring scoped long-term memory and person cards, human-like multi-bubble pacing, two-stage group gating, proactive life routines, and a fail-closed delivery ledger with zero-focus Windows UIA transport — verified by 730+ automated Node & Python tests runnable out of the box.*

---

## 目录

- [项目简介与开源定位](#项目简介与开源定位)
- [系统架构全景](#系统架构全景)
- [核心功能详解](#核心功能详解)
  - [1. 跨端统一内核与严格权限隔离](#1-跨端统一内核与严格权限隔离)
  - [2. 拟人对话节奏与多模态互动](#2-拟人对话节奏与多模态互动)
  - [3. 群聊分级门控与持续旁听](#3-群聊分级门控与持续旁听)
  - [4. 长期记忆、人物卡与双后端检索](#4-长期记忆人物卡与双后端检索)
  - [5. 主动生活感、作息问候与外部生态](#5-主动生活感作息问候与外部生态)
  - [6. 可靠投递账本与零焦点传输层](#6-可靠投递账本与零焦点传输层)
  - [7. 自动会话管理、Web 面板与本地备份](#7-自动会话管理web-面板与本地备份)
- [快速验证（零外部依赖）](#快速验证零外部依赖)
- [目录结构导览](#目录结构导览)
- [可插拔外部适配器与配置说明](#可插拔外部适配器与配置说明)
- [致谢与参考来源](#致谢与参考来源)
- [免责声明](#免责声明)

---

## 项目简介与开源定位

**羽羽（`yuyu-dsh-v3`）** 是一套面向桌面伴侣（DSH / Coopanion）与本地微信桥接场景设计的 **AI 伴侣引擎**。与简单的“接个聊天 API 自动回复”不同，本项目重点解决真实长期陪伴中的核心工程问题：

- **同一人格跨端延续而不串台**：桌宠端、微信主人私聊、好友私聊与多个群聊共享底层伴侣身份，但严格隔离不同联系人与群聊之间的记忆可见性。
- **像真人一样掌握聊天节奏**：支持连发合批、等对方说完再回、多气泡自然拆句、群聊克制插话、区分真实道别与情绪倾诉，并杜绝模型思考过程或系统标记外泄。
- **记得住、也听得懂变化**：本地 SQLite 长期记忆 + 语义检索 + 活的人物卡，既能沉淀偏好、关系、日记与跨日挂念，也能在对方改口、临时例外或撤回消息时即时修正。
- **面向真实桌面环境的可靠投递**：以持久化投递账本（Inbox / Outbox / Lease / Evidence）加零焦点 Windows UIA 通道，做到**不抢前台、不重发、不漏发、撤回即拦停**。

**本仓库作为架构展示与参考实现开源，约定如下：**

1. **零外部依赖可直接验跑核心逻辑**：只需 **Node.js ≥ 24**（原生 `node:sqlite` + `node:test`），克隆后执行 `npm test` 即可在离线环境跑通全部 **575 项** Node 核心测试；运行 Python 单元测试可额外验证 **164 项**传输层状态机与零焦点协议用例。
2. **不包含闭源运行时或平台解密代码**：不打包 DeepSeek Harness (DSH) 宿主、SurfCore 源码或任何第三方微信数据库解密/内存读取工具；Python 传输层通过 [`adapter.py`](transport/python/yuyu_transport/adapter.py) 暴露清晰的可插拔外部适配器接口（`YUYU_WECHAT_ADAPTER`）。
3. **人设与个人数据完全解耦**：内置 [`persona/character.md`](persona/character.md) 为通用脱敏模板，不含任何真实账号、群号、密钥或私人经历。

---

## 系统架构全景

```mermaid
flowchart TB
    subgraph Channels["多端交互入口"]
        CP["桌面宠物端 (Coopanion)<br/>contracts/core-v1/coopanion"]
        WX["微信桌面端 (私聊 / 群聊)<br/>文字 · 图片 · 表情 · 引用 · 拍一拍"]
    end

    subgraph PyTransport["Python 零焦点传输层 (transport/python)"]
        AD["adapter.py<br/>可插拔只读采集 / UIA 驱动"]
        DR["database_reader.py & capture.py<br/>分片校验 · 引用/拍一拍解码 · 媒体抓取"]
        SP["spool.py<br/>本地 SQLite 断点缓存与水位"]
        SD["sender.py & zero_focus.py<br/>零焦点发信 · 回读校验 · 消息取证"]
    end

    subgraph HostPlugin["Node.js 核心宿主与调度层 (src/)"]
        TS["transport-server.js<br/>本机回环认证协议 (/yuyu/v1/*)"]
        LG["ledger.js & chat-registry.js<br/>幂等收发账本 · 租约单飞 · 会话登记簿"]
        HR["harness/ 对话编排引擎<br/>合批 · 两段式群闸门 · 收尾 · 止血 · 气泡拆句"]
        PR["proactive-outreach.js & life.js<br/>作息问候 · 挂念回访 · 告警 · B站见闻"]
        AG["agent/ 工具与人设注入<br/>记忆/成长 · 视觉看图 · 联网搜索 · B站工具"]
        UI["client/index.js & host/management.js<br/>DSH Web 管理面板 · 遥测 · 一致性备份"]
    end

    subgraph CoreMem["跨端内核与范围化记忆引擎 (src/core & src/memory)"]
        PL["identity.js & policy.js<br/>统一身份 · 版本化权限策略 · 撤销账本"]
        MB["memory-boundary.js<br/>发送前源复核 · 会话修复 (Session Repair)"]
        MM["dialogue · episodes · diary · embeddings<br/>长期归档 · 语义检索 · 每日日记"]
        PC["growth · growth-preference · person-card · thread-timing<br/>人物卡 · 偏好改口 · 跨日挂念 · 自我成长"]
        BK["coordinator.js & narrative-retrieval.js<br/>双后端切换: 内置 Legacy SQLite / 可选 SurfCore"]
    end

    CP <--> PL
    WX <--> AD
    AD --> DR --> SP --> TS
    TS <--> LG
    LG <--> HR
    HR <--> AG
    HR <--> MB
    HR <--> CoreMem
    PR --> LG
    UI <--> HostPlugin
    MB -. "发送前核验 / 撤销拦截" .-> TS
    TS --> SD
    SD -. "observed-self-message / unknown 回执" .-> TS
```

---

## 核心功能详解

### 1. 跨端统一内核与严格权限隔离

核心源码：[`src/core/`](src/core/) · [`src/adapters/coopanion/`](src/adapters/coopanion/) · [`src/adapters/wechat/memory-boundary.js`](src/adapters/wechat/memory-boundary.js) · [`contracts/core-v1/`](contracts/core-v1/)

- **统一多端身份映射**：通过 [`identity.js`](src/core/identity.js) 与 [`service.js`](src/core/service.js) 将桌宠端、微信主人私聊、微信好友私聊和微信群聊统一映射到同一伴侣核心，保持称呼、关系和性格一致。
- **范围化权限与版本策略（`policy-1:x`）**：[`policy.js`](src/core/policy.js) 为每个会话和来源定义严格可见边界——主人私聊记忆绝不会跨会话泄漏给群聊或其他好友；桌宠与主人私聊之间的共享范围也可精细开关。
- **事务内会话修复（Session Repair）与即时拦截**：当离线收紧权限、管理员执行遗忘或源消息发生变更时，[`memory-boundary.js`](src/adapters/wechat/memory-boundary.js) 与 [`engine.js`](src/memory/engine.js) 在同一数据库事务内递增策略版本号、剔除失效上下文并原子取消尚未发送的排队回复，杜绝旧权限下生成的回复在重启或恢复后被误发。
- **跨端标准契约**：[`contracts/core-v1/`](contracts/core-v1/) 沉淀了与桌宠端（Coopanion）和外部记忆宿主交互的 JSON Schema、状态恢复与版本锁定义。

### 2. 拟人对话节奏与多模态互动

核心源码：[`src/harness/`](src/harness/) · [`src/text/`](src/text/) · [`src/agent/`](src/agent/) · [`src/host/vision.js`](src/host/vision.js)

- **连发合批与耐心等说完**：人类聊天习惯一句话拆几条连发。[`batch-collector.js`](src/harness/batch-collector.js) 会将短时间内的连发消息聚合成一个自然回合；配合私聊/群聊动作工具（[`private-conversation.js`](src/agent/private-conversation.js)、[`group-conversation.js`](src/agent/group-conversation.js)），模型可主动选择 `wait` 等对方把话说完，新消息到达后自动按最新批次重判。
- **拟人短气泡拆句**：[`reply-bubbles.js`](src/text/reply-bubbles.js)、[`private-reply.js`](src/text/private-reply.js) 与 [`group-reply.js`](src/text/group-reply.js) 将较长回复按自然语义断句，以接近真人的节奏逐条发出，而不是一次性甩出一整段论文式长文。
- **微信 4.x 原生互动与多模态看图**：
  - 精准解析群聊 `@`、引用回复的原消息归属（[`group_quote.py`](transport/python/yuyu_transport/group_quote.py)，防 XML 伪造引文）、以及微信 4.x 拍一拍事件（[`wechat_pat.py`](transport/python/yuyu_transport/wechat_pat.py)，校验 `patinfo` 与发送人防跨群伪造）；
  - 支持图片与动画表情采集及视觉模型理解（[`vision.js`](src/host/vision.js)、[`media.py`](transport/python/yuyu_transport/media.py)），包含体积限制、超时保护与微信 `wxgf` 异常兜底。
- **自然收尾与道别识别**：[`conversation-closure.js`](src/harness/conversation-closure.js) 按严格优先级区分**未答提问 / 续聊邀请 > 转述他人 / 过去回顾 / 失眠倾诉 > 明确离场道别 > 简短应答**，并与最近一条已确认送达的自身发言联动判断，不会把“我昨晚只睡了四小时”“我和她说了晚安还是睡不着”误判成道别，也不会在对方真正说“先睡啦”后强行没完没了。
- **多道正文清洗与防泄漏**：[`meta-reply.js`](src/text/meta-reply.js)、[`reply-text.js`](src/text/reply-text.js)、[`final-reply.js`](src/harness/final-reply.js) 与 [`turn-guard.js`](src/harness/turn-guard.js) 层层拦截模型内部思考（reasoning/thinking）、自我旁白（如“我接着调侃就行”）、XML 工具调用标签、错误栈以及残缺 `[SKIP` 标记；同时限制单轮工具步数与重试预算，防止死循环。
- **宿主提示词降噪与工具修剪**：[`src/agent/index.js`](src/agent/index.js) 与 [`pruner.js`](src/agent/pruner.js) 自动遮蔽通用编程 Agent 的工作目录/MCP 脚手架噪音，只向当前场景暴露最小必要工具集，避免破坏聊天角色沉浸感。

### 3. 群聊分级门控与持续旁听

核心源码：[`src/harness/group-gate.js`](src/harness/group-gate.js) · [`wake-filter.js`](src/harness/wake-filter.js) · [`wake-judge.js`](src/harness/wake-judge.js) · [`group-observer.js`](src/harness/group-observer.js) · [`group-policy.js`](src/harness/group-policy.js)

- **两段式接话闸门（省算力、不刷屏）**：
  1. **硬规则与本地漏斗（`wake-filter.js`）**：优先处理直接 `@`、引用羽羽、被拍一拍、点名提及、主人发言与安静指令（[`silence.js`](src/text/silence.js)）；同时直接滤掉水贴、过短纯表情、大群安静策略下的非 `@` 消息以及刚自然收尾后的冷却期。
  2. **轻量模型软唤醒判断（`wake-judge.js`）**：对边界模糊的群聊消息，先用低成本轻量模型判断是否在跟自己说话或适合插话，具备超时回退、频控与失败即不接的保守策略，判断通过后才唤醒主对话模型。
- **持续旁听与上下文按需回填**：[`group-observer.js`](src/harness/group-observer.js) 与 [`database_reader.py`](transport/python/yuyu_transport/database_reader.py) 支持两种群采集模式：稀疏模式仅在触发接话时按窗口解码前文；持续旁听模式则静默记录群消息和缓存图片，等真正被叫到时自动补齐前文语境，不产生额外回复开销。
- **多维配额与可观测决策**：支持按分钟 / 10 分钟 / 小时 / 全局多级频控与主动插话限额，每一次“为什么没接话”都记录标准原因码（如 `large-group-quiet`、`talking-to-others`、`closure-cooldown`、`model-wake-refused`），可在面板中直接排查。

### 4. 长期记忆、人物卡与双后端检索

核心源码：[`src/memory/`](src/memory/) · [`contracts/core-v1/surfcore/`](contracts/core-v1/surfcore/)

- **分层本地记忆架构（SQLite WAL）**：
  - **原始对话归档（[`dialogue.js`](src/memory/dialogue.js)）**：按账号、会话、发送人和确认状态持久化对话流水，支持会话轮转与上下文压缩（[`session-rotation.js`](src/harness/session-rotation.js)、[`compression.js`](src/agent/compression.js)）；
  - **语义向量与混合召回（[`embeddings.js`](src/memory/embeddings.js)、[`indexer.js`](src/memory/indexer.js)、[`retrieval.js`](src/memory/retrieval.js)）**：结合关键词与语义向量检索历史片段，并严格受权限策略约束；
  - **情景摘要、每日日记与工作归档（[`episodes.js`](src/memory/episodes.js)、[`diary.js`](src/memory/diary.js)、[`work-archive.js`](src/agent/work-archive.js)）**：将长期互动沉淀为可回顾的阶段事件、伴侣日记与事务档案。
- **会演化的人物卡系统（[`person-card.js`](src/memory/person-card.js)、[`growth.js`](src/memory/growth.js)、[`growth-preference.js`](src/memory/growth-preference.js)、[`group-extractor.js`](src/memory/group-extractor.js)）**：
  - 为每位联系人维护关系定位、称呼、长期偏好、禁忌边界、近况与待办挂念，同时支持前台工具写入与群聊后台静默抽取；
  - **语义改口与条件解析**：不再机械按文本相似度累加支持度——同条件重申自动去重补证据；明确改口时单事务归档旧偏好并记录新偏好（不把反例算成旧偏好证据）；区分长期偏好、短期临时例外（如“这周先不吃辣”）、互补条件（工作日 vs 周末）与转述他人（避免把别人说的话记到发言者头上）；
  - **跨日挂念时间窗口（[`thread-timing.js`](src/memory/thread-timing.js)）**：追踪事件日期、时段与跟进截止日，自然区分“准备中”“日子已过可顺口问一句”“已经问过”，避免反复追问同一件事。
- **双记忆后端解耦（[`coordinator.js`](src/memory/coordinator.js)、[`narrative-retrieval.js`](src/memory/narrative-retrieval.js)）**：
  - 默认内置纯本地 **`legacy` SQLite 后端**，零外部记忆服务依赖即可完整运行；
  - 同时支持通过 [`contracts/core-v1/surfcore/memory-host.mjs`](contracts/core-v1/surfcore/memory-host.mjs) 版本化契约可选接入 **SurfCore 叙事双卡后端**，实现底层存储引擎的可替换解耦。

### 5. 主动生活感、作息问候与外部生态

核心源码：[`src/harness/life.js`](src/harness/life.js) · [`proactive-outreach.js`](src/harness/proactive-outreach.js) · [`src/memory/self-growth.js`](src/memory/self-growth.js) · [`src/bili/`](src/bili/) · [`src/agent/web-search.js`](src/agent/web-search.js)

- **作息问候与静默守卫**：支持配置早安/晚安等问候时间窗、夜间免打扰静默期、主人静默时长感知与每日主动频次上限；如果主人在窗口内刚刚活跃过则自动抑制重复打招呼，支持跨重启状态恢复与幂等去重。
- **分级告警与可选挂念回访**：高优先级系统/状态告警（Level ≥ 3）可按规则穿透静默期且仅限主人私聊直达；主人私聊支持可开关的跨日挂念自然回访（`proactive.threadFollowupEnabled`，默认关闭），排队即占位、`unknown` 跨重启不重发、改期/结项/撤回即取消。
- **伴侣自我成长（[`self-growth.js`](src/memory/self-growth.js)）**：除记录他人外，还维护伴侣自身的状态变化、日常心得与日记沉淀，让跨天对话更具“活人感”。
- **B 站公开见闻、动态与受控工具**：
  - [`src/bili/`](src/bili/) 支持缓存公开 B 站内容与动态、脱敏兴趣对齐，并可在主人私聊中分享有趣视频；已确认送达的分享按 `messageId` 幂等归档（[`share-recall.js`](src/memory/share-recall.js)），后续主人随口问“你刚发的那个视频我看了”也能精准接上，且撤回/遗忘后即时失效；
  - 主人私聊专属的联网搜索（[`web-search.js`](src/agent/web-search.js)）、B 站只读笔记（[`bili-read.js`](src/agent/bili-read.js)）及带独立冷却、权限与输入来源校验的受控工具（[`bili-control.js`](src/agent/bili-control.js)），严格隔离群聊与非主人会话。

### 6. 可靠投递账本与零焦点传输层

核心源码：[`src/delivery/`](src/delivery/) · [`transport/python/yuyu_transport/`](transport/python/yuyu_transport/)

- **跨语言安全桥接**：Python 传输进程负责本地采集与 UIA 投递，内置本地 SQLite 断点缓存（[`spool.py`](transport/python/yuyu_transport/spool.py)）；Node 宿主通过 [`transport-server.js`](src/delivery/transport-server.js) 提供 `/yuyu/v1/*` 本地回环 HTTP 协议，强制 Token 鉴权、拒绝浏览器 `Origin` 与非本机绑定、限制请求体大小，确保跨进程重试幂等。
- **持久化投递账本（[`ledger.js`](src/delivery/ledger.js)）**：
  - 完整记录 `inbox`、`outbox`、`event_work` 与 `send_evidence`，通过事件 ID 去重、发送租约与单飞锁防止并发重发；
  - **发送前 fail-closed 复核（[`message_evidence.py`](transport/python/yuyu_transport/message_evidence.py)）**：私聊与群聊在执行 `prepare()` 前复核原消息行是否仍在、正文是否被撤回或编辑，以及所依赖的记忆/策略修订号是否仍然有效；任一不符立即 `blocked:source-changed` 取消发送；
  - **`unknown` 保守对账原则**：动作已发出但回执暂缺时标记为 `unknown` 等待迟到回执核对（通过数据库观察到真实 `observed-self-message` 才转 `confirmed`），**绝不盲目重试导致重复刷屏**。
- **零焦点 Windows UIA 发信通道（[`zero_focus.py`](transport/python/yuyu_transport/zero_focus.py)、[`sender.py`](transport/python/yuyu_transport/sender.py)）**：
  - 全程不调用 `SetForegroundWindow` / `SetFocus` / `SendInput` / `Escape`，**不抢占前台工作/游戏窗口、不移动真实鼠标**；
  - 切换会话时精确校验目标名称（自动处理未读数尾缀并拒绝重名平局），校验输入框无用户草稿，发信前校验编码防乱码，发送后先回读输入框确认清空再结束输入。

### 7. 自动会话管理、Web 面板与本地备份

核心源码：[`src/delivery/chat-registry.js`](src/delivery/chat-registry.js) · [`src/client/index.js`](src/client/index.js) · [`src/host/`](src/host/)

- **自动发现与登记簿授权**：传输层自动发现新出现的私聊和群聊（[`discover.py`](transport/python/yuyu_transport/discover.py)），经 [`chat-registry.js`](src/delivery/chat-registry.js) 登记入库；未显式开启回复权限的会话绝不会自动外发消息。
- **内置 DSH Web 管理面板（[`src/client/index.js`](src/client/index.js)）**：提供运行状态总览、私聊/群聊开关、群闸门拒接原因追踪、收发账本状态（`unknown` 不伪造为失败、不提供危险的一键盲重发）、记忆/人设与扩展能力管理。
- **可观测性与一致性本地备份**：[`telemetry.js`](src/host/telemetry.js) 与 worker 心跳（[`worker.py`](transport/python/yuyu_transport/worker.py)）监控读取健康状态且不泄露聊天正文与本机路径；[`local-backup.js`](src/host/local-backup.js) 在暂停态利用 `node:sqlite` 原生 `backup()` 生成一致性全库快照与恢复策略清单。

---

## 快速验证（零外部依赖）

### 1. 运行 Node.js 核心回归测试（575 项）

环境要求：**Node.js ≥ 24.0.0**（原生内置 `node:sqlite` 与 `node:test`，无需编译原生扩展）；其中 4 组跨进程桥接测试会调用系统 Python 3（可通过环境变量 `YUYU_TEST_PYTHON` 指定解释器路径）。

```bash
npm test
```

测试覆盖投递账本、跨代际去重、权限版本与 Session Repair、人物卡改口与跨日挂念、对话收尾与工具拒收、群聊两段式门控、多气泡与回复防泄漏、主动问候与 B 站受控工具、双记忆后端与 Web 面板渲染等全链路核心逻辑。

### 2. 运行 Python 传输层单元测试（164+ 项）

```bash
python transport/python/run_tests.py
```

> 默认未配置 `YUYU_WECHAT_ADAPTER` 时，依赖外部加密快照包的 13 项快照用例会自动跳过；其余 164 项 Spool、采集、引用/拍一拍解码、发件状态机、零焦点校验、消息取证与适配器 fail-closed 契约测试全部直接通过。

---

## 目录结构导览

```text
├── src/
│   ├── core/            # 统一身份、版本化权限策略、撤销管理与 Core 协议入口
│   ├── memory/          # SQLite 存储、对话归档、向量检索、情景、日记、人物卡、改口与跨日挂念
│   ├── delivery/        # 幂等投递账本 (Ledger)、本机回环 HTTP 服务端、会话登记簿
│   ├── adapters/        # 微信发送前记忆边界复核 (WechatMemoryBoundary) 与桌宠端 (Coopanion) 适配
│   ├── harness/         # 对话调度、连发合批、群聊两段式门控、持续旁听、收尾、主动触达与止血守卫
│   ├── agent/           # 人设注入、工具修剪、私聊/群聊动作、记忆/成长、联网搜索与 B 站工具
│   ├── text/            # 回复清洗、推理/旁白/残缺标记拦截、安静指令与多气泡拆句
│   ├── bili/            # B 站公开见闻、动态同步、视频分享归档与脱敏兴趣对齐
│   ├── host/            # DSH 宿主入口、唯一配置真源、视觉看图、遥测、管理接口与本地热备份
│   └── client/          # DSH Web 管理工作台 UI
├── transport/python/    # Python 传输层（可插拔 adapter.py、零焦点 UIA、spool、sender、取证）
├── contracts/core-v1/   # 跨端桌宠（Coopanion）与可选 SurfCore 记忆服务版本化契约
├── docs/core-migration/ # 核心迁移、权限隔离、群聊准入、撤回恢复与验收设计文档
├── persona/             # 脱敏示例人设模板与语风配置
├── tests/               # 575 项 Node 单元与集成回归测试
├── bridge.example.json  # 示例桥接配置（无敏感信息）
├── LICENSE              # MIT License
└── THIRD_PARTY_NOTICES.md
```

---

## 可插拔外部适配器与配置说明

本仓库刻意剥离了所有微信本地库解密及第三方 UIA 闭源实现。如需在本地参考对接兼容的外部只读适配器，配置环境变量：

```bash
export YUYU_WECHAT_ADAPTER=<your_adapter_package>
# 可选：启用模块文件 SHA-256 完整性校验（防依赖被意外替换）
export YUYU_WECHAT_ADAPTER_DB_SHA256=<sha256>
export YUYU_WECHAT_ADAPTER_UIA_SHA256=<sha256>
```

- 适配器需提供的子模块约定（`db` / `ui_automation` / 可选 `media` / 可选 `accessibility`）详见 [`transport/python/yuyu_transport/adapter.py`](transport/python/yuyu_transport/adapter.py)。
- 运行时桥接配置字段（账号绑定、私聊/群聊范围、群门控、主动触达与静默窗口等）可参考 [`bridge.example.json`](bridge.example.json) 与 [`src/host/config-schema.js`](src/host/config-schema.js)。

---

## 致谢与参考来源

- **Banan1cee**：本项目的微信本地桥接架构思路参考了 Banan1cee 的分享视频（<https://b23.tv/7AHy2BF>）。
- **SurfCore (`qq-bridge` / QSH)**（MIT License）：对话收尾、群分层策略、单轮止血与本地软唤醒等纯逻辑模块参考了 SurfCore 的设计思路，并支持通过版本化服务契约可选接入 SurfCore 叙事记忆与 B 站能力。
- **whale-girl（鲸鲸）**（MIT License）：参考了早期本地伴侣项目的交互与桥接背景。

完整第三方开源协议与版权声明见 [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md)。

---

## 免责声明

本项目仅作为**本地 AI 伴侣记忆系统、跨端权限隔离、对话状态机与可靠消息投递架构的学习与研究参考**，以 MIT 协议开源。项目不提供任何微信数据库解密、内存密钥提取、协议逆向或绕过平台风控的工具。任何基于本架构的二次开发与运行行为均由使用者自行承担责任，请严格遵守相关软件的服务条款与数据隐私法律法规。

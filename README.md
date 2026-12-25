# 羽羽 (Yuyu / `yuyu-dsh-v3`) · v4.0.1

> **本地优先、完全独立的跨端 AI 伴侣核心引擎：原生统一记忆与多模型向量混合召回、活人物手帐、可插拔扩展宿主 v2、官方内置 B 站扩展、拟人多气泡对话节奏与零焦点可靠投递架构**
>
> *A standalone, local-first, cross-channel AI companion engine & reference architecture (Desktop Companion + WeChat Private/Group + Built-in Bilibili Extension), featuring a unified SQLite memory engine with multi-provider hybrid vector retrieval, living person dossiers, Extension Host v2, UI-C hand-drawn journal Web panel, human-like multi-bubble pacing, two-stage group gating, and a fail-closed delivery ledger with zero-focus Windows UIA transport — verified by 1,200+ automated Node & Python tests runnable out of the box.*

---

## 目录

- [项目简介与 v4.0 里程碑](#项目简介与-v40-里程碑)
- [系统架构全景](#系统架构全景)
- [核心能力模块详解](#核心能力模块详解)
  - [1. 跨端统一内核与严格权限隔离](#1-跨端统一内核与严格权限隔离)
  - [2. 原生统一记忆、人物手帐与多模型向量混合召回](#2-原生统一记忆人物手帐与多模型向量混合召回)
  - [3. 原生人设发布真源与 6 场景隔离试聊](#3-原生人设发布真源与-6-场景隔离试聊)
  - [4. 扩展宿主 v2（Extension Host v2）与「扩展中心」](#4-扩展宿主-v2extension-host-v2与扩展中心)
  - [5. 官方内置 B 站扩展（`extensions/bilibili/`）](#5-官方内置-b-站扩展extensionsbilibili)
  - [6. 拟人对话节奏、群聊分级门控与主动生活节律](#6-拟人对话节奏群聊分级门控与主动生活节律)
  - [7. 可靠投递账本与零焦点传输层](#7-可靠投递账本与零焦点传输层)
  - [8. UI-C 手帐风 Web 面板与模块化前端源码](#8-ui-c-手帐风-web-面板与模块化前端源码)
- [快速验证（零外部依赖）](#快速验证零外部依赖)
- [目录结构导览](#目录结构导览)
- [可插拔外部适配器与离线迁移说明](#可插拔外部适配器与离线迁移说明)
- [致谢与参考来源](#致谢与参考来源)
- [免责声明](#免责声明)

---

## 项目简介与 v4.0 里程碑

**羽羽（`yuyu-dsh-v3`）** 是一套面向桌面伴侣（DSH / Coopanion）、本地微信桥接与 B 站互动场景设计的 **AI 伴侣引擎**。与简单的“接个聊天 API 自动回复”不同，本项目重点解决真实长期陪伴中的核心工程难题：

- **v4.0.0 完全脱离外部插件生态，自成独立闭环**：全新安装默认进入原生模式（`memoryBackend: "native"`），所有核心资产（统一记忆库、撤回账本、工作记忆、人设发布快照、向量索引、扩展数据与 B 站生态）统一落在 `~/.dsh/yuyu-v3/` 下，运行时**零依赖外部伴生插件**。
- **同一人格跨端延续而不串台**：桌面宠物（Coopanion）、微信主人私聊、好友私聊、常规群聊与 B 站公开区共享底层伴侣身份，但通过版本化策略（`policy-1:x`）与 `bili-public` 公开边界严格隔离不同场景的记忆可见性。
- **记得住、听得懂变化、搜得到语境**：原生 SQLite 记忆库融合有效片段归并、偏好变化与临时覆盖、冷热衰减与复提、跨库可重试撤回（`cleanup_jobs`），叠加多供应商向量枢纽（阿里云 DashScope / OpenAI 兼容云端 / 本机模型）与安全前置混合召回。
- **像真人一样掌握聊天节奏**：支持连发合批、等对方说完再回、多气泡自然拆句、群聊两段式门控、区分真实道别与情绪倾诉、按群习得常用语，并杜绝思考过程或系统标记外泄。
- **面向真实桌面环境的可靠投递**：持久化投递账本（Inbox / Outbox / Lease / Evidence）加零焦点 Windows UIA 通道，做到**不抢前台、不重发、不漏发、撤回即拦停**。

**本公开仓库作为架构展示与参考实现开源，约定如下：**

1. **零外部依赖可直接验跑全量核心测试**：只需 **Node.js ≥ 24**（原生 `node:sqlite` + `node:test`），克隆后执行 `npm test` 即可离线跑通 **1,020+ 项** Node 核心测试；运行 Python 单元测试可额外验证 **190+ 项**传输层状态机与零焦点协议用例。
2. **不包含闭源运行时或平台解密代码**：不打包 DeepSeek Harness (DSH) 宿主或任何第三方微信数据库解密/内存读取工具；Python 传输层通过 [`adapter.py`](transport/python/yuyu_transport/adapter.py) 暴露清晰的可插拔外部适配器接口（`YUYU_WECHAT_ADAPTER`）。
3. **人设与个人数据完全解耦**：内置 [`persona/character.md`](persona/character.md) 为通用脱敏示例模板，所有测试夹具均为合成数据，不含任何真实账号、群号、密钥或私人经历。

---

## 系统架构全景

```mermaid
flowchart TB
    subgraph Channels["多端交互入口"]
        CP["桌面宠物端 (Coopanion)<br/>contracts/core-v1/coopanion"]
        WX["微信桌面端 (私聊 / 群聊)<br/>文字 · 图片 · 表情 · 引用 · 拍一拍"]
        BL["官方内置 B 站扩展<br/>extensions/bilibili/"]
    end

    subgraph PyTransport["Python 零焦点传输层 (transport/python)"]
        AD["adapter.py<br/>可插拔只读采集 / UIA 驱动"]
        DR["database_reader.py & capture.py<br/>分片校验 · 原地撤回检测 · 媒体抓取"]
        SP["spool.py<br/>本地 SQLite 断点缓存与水位"]
        SD["sender.py & zero_focus.py<br/>零焦点发信 · 回读校验 · 消息取证"]
    end

    subgraph HostPlugin["Node.js 核心宿主与编排层 (src/)"]
        TS["transport-server.js<br/>本机回环认证协议 (/yuyu/v1/*)"]
        LG["ledger.js & chat-registry.js<br/>幂等收发账本 · 租约单飞 · 会话登记簿"]
        HR["harness/ 对话编排引擎<br/>合批 · 两段式群闸门 · 收尾 · 止血 · 气泡拆句"]
        PR["proactive-outreach.js & topic-selector<br/>作息问候 · 主动选题 · 定时提醒 · 挂念回访"]
        AG["agent/ 工具与动态扩展注册表<br/>记忆 · 视觉 · 联网搜索 · 工作模式 · 扩展工具"]
        EX["extensions/host.js<br/>Extension Host v2 (内置 JS / 本机 JS / 声明式 JSON)"]
        UI["client-src/ → src/client/index.js<br/>UI-C 手帐风 Web 面板 (7 标签 + 2.5D 立绘)"]
    end

    subgraph CoreMem["原生统一内核与混合向量记忆引擎 (src/core & src/memory)"]
        PL["identity.js & policy.js & cleanup.js<br/>统一身份 · 版本化策略 · 跨库可重试撤回"]
        PS["persona-store.js & persona-trial.js<br/>版本化人设真源 · 快照回滚 · 6 场景隔离试聊"]
        MB["memory-boundary.js<br/>发送前源复核 · 事务内会话修复 (Session Repair)"]
        NM["narrative-store · segments · hybrid-recall<br/>有效片段归并 · 偏好变化 · 词面+向量混合召回"]
        EB["embedding-hub.js & indexer.js<br/>多供应商向量枢纽 · 断点补建队列 · 召回调试台"]
        PD["person-dossier.js · diary.js · work-store.js<br/>羽羽的人物手帐 · 双本日记 · 项目隔离工作记忆"]
    end

    CP <--> PL
    WX <--> AD
    BL <--> EX
    AD --> DR --> SP --> TS
    TS <--> LG
    LG <--> HR
    HR <--> AG
    HR <--> MB
    HR <--> CoreMem
    EX <--> AG
    PR --> LG
    UI <--> HostPlugin
    MB -. "发送前核验 / 撤销拦截" .-> TS
    TS --> SD
    SD -. "observed-self-message / unknown 回执" .-> TS
```

---

## 核心能力模块详解

### 1. 跨端统一内核与严格权限隔离

核心源码：[`src/core/`](src/core/) · [`src/adapters/coopanion/`](src/adapters/coopanion/) · [`src/adapters/wechat/memory-boundary.js`](src/adapters/wechat/memory-boundary.js)

- **统一身份与作用域**：将微信私聊、群聊、桌面宠物（Coopanion）与扩展渠道映射到统一身份体系，支持跨端共享策略按需放宽或收紧（主人域共享、信任群桥接、换主/解绑即时失效）。
- **版本化策略（`policy-1:x`）与事务内会话修复**：权限收紧、联系人关闭回应或上游消息撤回时，在同一 SQLite 事务内推进策略版本、作废依赖旧上下文的待发草稿，并触发会话历史裁剪修复（Session Repair）。
- **纯净冷启动零外部依赖**：全新环境默认 `memoryBackend: "native"`，自动初始化原生人设发布版、工作记忆库与扩展宿主，绝不触碰任何历史外部插件目录。

### 2. 原生统一记忆、人物手帐与多模型向量混合召回

核心源码：[`src/memory/`](src/memory/)

- **统一存储与有效片段归并**：基于 Node 24 原生 `node:sqlite` 管理 `memory.sqlite`、`revocations.sqlite` 与 `work.sqlite`；支持 `narrative_entries` 叙事归档、多气泡/连发有效片段归并（`segments.js`）、偏好变更与临时覆盖关系（`fact_relations`）、以及自动冷热衰减与复提。
- **跨库可重试撤回闭环**：`cleanup.js` 通过持久化 `cleanup_jobs` 保证历史消息撤回或手动遗忘在断电重启后仍可幂等重放，同步清理叙事正文、人物手帐依据、向量索引与会话依赖，绝不复活已撤回正文。
- **羽羽的人物手帐（`person-dossier.js`）**：按「一人一档」维护羽羽第一人称活印象，支持主印象跨群打通、仅主人私聊专属 `private_impression` 严格隔离、同人小号合并/拆分、手动编辑锁定、乐观并发校验与版本回滚。
- **多供应商向量枢纽与混合召回（`embedding-hub.js` / `hybrid-recall.js` / `indexer.js`）**：
  - 统一接入阿里云 DashScope（10 条/批）、任意 OpenAI 兼容云端 API 及本机模型端点，支持独立模型空间、租约式后台断点续建、故障自动无感降级纯词面召回；
  - 召回遵循**安全前置过滤**（先过权限作用域、敏感标记与撤回账本，再做词面 + 向量融合打分），并在面板提供只读「召回调试页」（`memoryDebug`）透视每条记忆的词面/向量分与拦截原因。
- **双本日记、按群用语与工作记忆**：每日反思日记、按群自然习得常用梗词（`group-lexicon.js`）、以及按工作目录哈希隔离的 `work.sqlite` 项目工作日志。

### 3. 原生人设发布真源与 6 场景隔离试聊

核心源码：[`src/agent/persona-store.js`](src/agent/persona-store.js) · [`src/agent/persona-service.js`](src/agent/persona-service.js) · [`src/host/persona-trial.js`](src/host/persona-trial.js)

- **不可变版本发布与原子指针**：将人设核心设定、语感风格与分场景指令版本化发布至 `~/.dsh/yuyu-v3/persona/releases/`，支持乐观版本冲突校验、历史快照一键回滚与专属 64 KiB 保存路由。
- **6 场景隔离试聊**：支持在不污染正式聊天记忆与投递账本的前提下，针对私聊、熟人群、陌生群、桌宠、主动问候与 B 站公开区直接对比试聊口吻。

### 4. 扩展宿主 v2（Extension Host v2）与「扩展中心」

核心源码：[`src/extensions/host.js`](src/extensions/host.js) · [`src/agent/extensions.js`](src/agent/extensions.js) · [`extensions/sts2/`](extensions/sts2/)

- **三态扩展发现模型**：
  1. **官方内置 JS 扩展**（包内 `extensions/<id>/`，如 `bilibili`、`sts2`）；
  2. **本机用户 JS 扩展**（`~/.dsh/yuyu-v3/extensions/<id>/`，升级主包绝不覆盖，默认关闭、启用前需显式确认权限声明）；
  3. **无代码声明式 JSON 扩展**（`kind: "declarative"`，零用户 JS 执行）。
- **6 大标准能力插座（`activate(api)`）**：持久化配置/数据目录/独立 Token 桶、受保护回环 HTTP 路由（`/api/yuyu/ext/<id>/*`）、支持热启停与按作用域鉴权的动态 Agent 工具、声明式/主导航标签页 UI 挂载、有字数/超时封顶的实时上下文提供者（`registerContextProvider`，适合游戏联动），以及主动信号与外部渠道插座。
- **内置模板 `extensions/sts2/`**：默认关闭的《杀戮尖塔》联动扩展模板，完整演示配置校验、声明式卡片、动态工具、路由与实时战况上下文热插拔。

### 5. 官方内置 B 站扩展（`extensions/bilibili/`）

核心源码：[`extensions/bilibili/`](extensions/bilibili/) · [`src/bili/`](src/bili/)

- **纯 JS 二维码 + 双身份严格隔离**：零浏览器子进程，直连 B 站官方 Passport QR 协议（强制 `redirect: 'error'`）；羽羽公开发言账号与主人账号凭据物理隔离，**主人凭据绝不可作羽羽公开发言回退**。
- **站内防重发账本（`actions.sqlite`）**：所有站内写动作先落盘意图与唯一键，崩溃重启自动将未决 `executing` 转为 `unknown`，超时/网络异常绝不盲目重发，支持平台核查与手动核销。
- **公开边界隔离（`bili-public`）**：拟稿仅开放纯公开人设（剔除私聊高光与主人私密信息），不可信站内评论做显式数据隔离包装，单点记入独立 `bili` Token 桶。
- **核心完全解耦**：启用时动态挂载主导航「B 站」标签与主人私聊专属远控工具 `bili_control`；关闭扩展后自动隐藏标签并清理导出文件，微信、Coopanion、提醒与问候零报错运行。

### 6. 拟人对话节奏、群聊分级门控与主动生活节律

核心源码：[`src/harness/`](src/harness/) · [`src/text/`](src/text/)

- **自然节奏与正文清洗**：连发合批、`wait` 等待说完、多气泡自然拆句、单轮止血守卫、思考/旁白/系统标签防泄漏清洗。
- **群聊两段式唤醒闸门**：本地规则与水贴漏斗 → 轻量模型软唤醒判断（`wake-judge.js`）→ 主模型回复，配合分级配额与持续旁听摘要。
- **主动生活节律**：早晚作息问候、主人私聊主动选题器、定时提醒、跨日挂念回访、主人临时免打扰与内容边界策略（`owner_contact_boundaries`）。

### 7. 可靠投递账本与零焦点传输层

核心源码：[`src/delivery/`](src/delivery/) · [`transport/python/`](transport/python/)

- **幂等收发账本**：基于 SQLite WAL 的 Inbox / Outbox / Lease 机制，发送前强制复核源消息是否撤回或变更（不符即 `blocked:source-changed`）；无送达证据保持 `unknown` 绝不重复点击发送。
- **零焦点 Windows UIA 通道**：基于 `SPI_SETSCREENREADER` + `PostMessage` 实现后台不抢前台、不移动真实鼠标、发送后回读输入框确认清空再收尾；并支持原地 `revokemsg` 撤回检测与持久补投。

### 8. UI-C 手帐风 Web 面板与模块化前端源码

核心源码：[`client-src/`](client-src/) → [`scripts/build-client.mjs`](scripts/build-client.mjs) → [`src/client/index.js`](src/client/index.js) · [`src/client/assets/`](src/client/assets/)

- 7 主标签手帐风管理面板：**总览**（含 2.5D 立绘与分桶 Token 概览）、**会话与提醒**、**记忆**（人物手帐 / 向量引擎 / 召回调试页 / 按群用语）、**羽羽**（双本日记 / 成长高光 / 人设与 6 场景试聊）、**B 站**（扩展启用时动态挂载）、**扩展中心**、**设置**（低功耗、本地模型、一致性热备与诊断）。

---

## 快速验证（零外部依赖）

### 1. 运行 Node.js 全量测试（需 Node.js ≥ 24）

```bash
npm test
```

> 零第三方 npm 依赖，离线直接运行全部 **1,020+ 项**核心测试（覆盖记忆引擎、混合向量召回、人物手帐、人设发布、Extension Host v2、B 站官方扩展、投递账本、群聊门控、面板渲染与纯净冷启动）。

### 2. 重新构建模块化 Web 面板

```bash
npm run build:client
```

> 将 `client-src/` 下 11 个模块编译合并为 `src/client/index.js`。

### 3. 运行 Python 传输层单元测试（需 Python ≥ 3.10）

```bash
python transport/python/run_tests.py
```

> 未配置外部微信解密适配器时，所有协议、账本、撤回检测、零焦点逻辑、低功耗辅助与适配器契约测试均自动运行通过；强依赖外部解密包的快照用例自动优雅跳过。

---

## 目录结构导览

```text
yuyu-dsh-v3/
├── src/
│   ├── host/           # DSH 宿主入口、桥接运行时、管理接口、Token 统计、本地模型、一致性热备
│   ├── core/           # 跨端核心服务、统一身份、版本化权限策略、回合账本
│   ├── memory/         # 原生统一记忆、有效片段、人物手帐、多模型向量枢纽、混合召回、日记、工作库
│   ├── agent/          # Agent 工具集、动态扩展工具注入、人设存储与发布服务、工作模式归档
│   ├── extensions/     # Extension Host v2（三态扩展发现、能力鉴权、路由/工具/面板/上下文插座）
│   ├── harness/        # 对话编排、合批、两段式群闸门、主动问候/选题/提醒、收尾与止血
│   ├── delivery/       # 幂等投递账本、会话登记簿、回环传输服务
│   ├── adapters/       # 微信记忆边界与来源核验、Coopanion 桌宠适配
│   ├── bili/           # B 站见闻/动态/主动分享/兴趣同步/身份对齐桥接组件
│   ├── text/           # 正文清洗、防泄漏、多气泡拆句、去腔调过滤
│   └── client/         # 编译后的 DSH Web 面板及 2.5D 手帐立绘资源 (assets/*.webp)
├── client-src/         # 模块化 Web 面板源码 (01-constants.js ~ 11-footer.js)
├── extensions/
│   ├── bilibili/       # 官方内置 B 站扩展（扫码、actions.sqlite 账本、巡航、公开边界、路由）
│   └── sts2/           # 官方内置《杀戮尖塔》联动示例扩展模板（默认关闭）
├── transport/python/   # Python 零焦点 UIA 传输层、可插拔 adapter.py 接口与单元测试
├── persona/            # 通用脱敏示例人设模板与分场景指令
├── contracts/          # 跨端协议契约 (Coopanion / 历史兼容层)
├── migrations/         # 数据库结构分类与迁移定义
├── scripts/            # build-client.mjs（前端构建）与 migrate-from-surfcore.mjs（离线迁移工具）
├── docs/core-migration/# 核心架构与迁移设计记录
├── tests/              # 1,020+ 项 Node 自动化回归测试与合成夹具
├── bridge.example.json # 脱敏本地桥接配置模板（默认 memoryBackend: "native"）
├── LICENSE             # MIT License
└── THIRD_PARTY_NOTICES.md
```

---

## 可插拔外部适配器与离线迁移说明

### 1. 可插拔微信外部适配器（`YUYU_WECHAT_ADAPTER`）

参考 [`transport/python/yuyu_transport/adapter.py`](transport/python/yuyu_transport/adapter.py)：
- 运行时通过环境变量 `YUYU_WECHAT_ADAPTER=<python_package_name>` 注入兼容的本地只读数据库 / UIA 驱动包，并支持 `YUYU_WECHAT_ADAPTER_DB_SHA256` / `YUYU_WECHAT_ADAPTER_UIA_SHA256` 字节哈希钉死校验；
- 未配置外部适配器时，读取层 fail-closed 报错，绝不扫描进程内存或猜测路径。

### 2. 从旧版 SurfCore 离线迁移至 v4.0.0 原生模式

仓库附带独立离线运维脚本 [`scripts/migrate-from-surfcore.mjs`](scripts/migrate-from-surfcore.mjs)（不打入正式插件运行时包），支持 5 个幂等子命令：

```bash
# 1. 只读盘点核账（零写入，检查旧巡航活跃状态与零差额核账）
node scripts/migrate-from-surfcore.mjs inspect --source <legacy_surfcore_dir> --target <yuyu_v3_dir>

# 2. 暂存分块导入 → 完整性与撤回防复活核验 → 停写原子切换激活
node scripts/migrate-from-surfcore.mjs stage    --source <legacy_surfcore_dir> --target <yuyu_v3_dir>
node scripts/migrate-from-surfcore.mjs verify   --source <legacy_surfcore_dir> --target <yuyu_v3_dir>
node scripts/migrate-from-surfcore.mjs activate --source <legacy_surfcore_dir> --target <yuyu_v3_dir> --bridge <yuyu_v3_dir>/bridge.local.json
```

---

## 致谢与参考来源

详见 [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md)：
- **Banan1cee**：本地微信桥接方案思路参考（`https://b23.tv/7AHy2BF`）
- **SurfCore (`qq-bridge` / QSH)**（MIT License）：部分纯逻辑对话节奏与防呆模块设计参考及历史兼容契约
- **whale-girl (鲸鲸)**（MIT License）：早期桌面伴侣与本地桥接工作流背景参考

---

## 免责声明

本项目仅供个人学习、架构研究与本地 AI 伴侣工程实践参考。请勿用于任何违反第三方平台服务条款、骚扰他人或侵犯个人隐私的用途；任何第三方平台接口接入与合规责任均由使用者自行承担。

# 羽羽 (Yuyu / `yuyu-dsh-v3`) · v5.0.0

> **开箱即用、本地优先的跨端 AI 伴侣 DSH 原生插件：零配置原生记忆与可选多模型向量混合召回、统一模型中心（DSH 多模态直连识图）、微信 3 步零命令行一键接入向导、自定义名字/称呼/10 槽位立绘、可插拔扩展宿主 v2（内置 B 站 / Coopanion 桌宠 / 杀戮尖塔扩展）、拟人多气泡对话节奏与零焦点可靠投递架构**
>
> *An out-of-the-box, local-first AI companion plugin for DeepSeek Harness (DSH >= `0.3.0-rc.5`), featuring native SQLite memory with optional multi-provider hybrid vector retrieval, Unified Model Center (including DSH multimodal vision), a 3-step no-CLI WeChat setup wizard decoupled from `wechatauto-replica` (Apache-2.0), customizable bot name / owner title / 10-slot sprites, Extension Host v2 (Bilibili, Coopanion Desktop Pet, Slay the Spire template), human-like multi-bubble pacing, and a fail-closed zero-focus Windows UIA transport — verified by 1,290+ automated Node & Python tests.*

---

## 目录

- [v5.0.0 核心亮点（开箱即用大版本）](#v500-核心亮点开箱即用大版本)
- [快速安装到 DeepSeek Harness (DSH)](#快速安装到-deepseek-harness-dsh)
- [系统架构全景](#系统架构全景)
- [核心能力模块详解](#核心能力模块详解)
- [微信一键接入与第三方开源驱动声明（Plan C）](#微信一键接入与第三方开源驱动声明plan-c)
- [可选：虚拟屏真熄屏挂机与切回实体屏救砖方法](#可选虚拟屏真熄屏挂机与切回实体屏救砖方法)
- [开发者离线验证与沙盒测试](#开发者离线验证与沙盒测试)
- [目录结构导览](#目录结构导览)
- [致谢与开源协议](#致谢与开源协议)
- [免责声明](#免责声明)

---

## v5.0.0 核心亮点（开箱即用大版本）

相比 v4.x，**v5.0.0** 面向普通用户全面重构为**安装即用、全程可视化配置**的正式开源大版本：

1. **零配置开箱即用（原生记忆 + 日常聊天）**：
   - 安装插件后，无需配置微信、向量模型或识图模型，直接在 DSH 任意工作区选择 **「羽羽（日常聊天）」** 预设即可聊天，自动启用原生长期记忆（记住 / 更正 / 遗忘 / 词法召回）；
   - 接入微信后，DSH 内的普通日常聊天依然独立保留原生记忆，与微信会话互不串台。
2. **统一模型中心（设置 → 模型中心）**：
   - 一站式管理聊天主模型与单聊覆盖、识图模型、4 项后台轻任务模型（群唤醒裁判 / 群观察摘要 / 人物手帐 / 双本日记，支持**一键批量套用同一轻量模型**）、可选向量召回模型（不配完全不影响启动与聊天）与 B 站拟稿模型；
   - **识图模型默认首选 DSH 已配置多模态模型（免填 API Key）**，下拉列表自动将支持图片输入的模型置顶并标注 `· 支持识图`（如 `DeepSeek-V4.1-Flash · 支持识图`），也支持独立 OpenAI 兼容接口（本机 `0600` 密钥，按 `origin` 绑定防跨源复用），内置标准 16×16 PNG 一键连通性测试；开启识图自动联动开启微信图片采集。
3. **微信 3 步零命令行一键接入向导（设置 → 微信一键接入）**：
   - **第 1 步**：自动检测 DSH 内置 Python 3.12 并在 `~/.dsh/yuyu-v3/venv` 隔离安装开源驱动 [`wechatauto-replica`](https://pypi.org/project/wechatauto-replica/)（Apache-2.0，国内镜像优先，同时支持离线 `.whl / .zip` 文件上传或本机路径导入）；
   - **第 2 步**：自动扫描本机微信账号目录（高亮标记当前已登录账号），一键自动读取并校验本地数据库密钥（`0600` 当前用户独占权限落盘；同时保留折叠的手动导入 `keys.json` 高级入口）；
   - **第 3 步**：只读拉取私聊与群聊清单，可视化勾选主人与授权聊天，保存并启动零焦点微信桥接。
4. **完全可定制的角色形象、名字与称呼**：
   - 内置全新初始人设（生活在互联网里的傲娇小鲸鱼），在 **「人设与快照」** 页面可直接修改 **机器人名字**（默认 `小鲸鱼`）、**对主人的称呼**（默认 `主人`，留空则按微信备注自然称呼）、核心人设、口吻与场景指令，发布后**免重启全站实时生效**；
   - 新增 **10 槽位立绘与插画自定义**（侧栏与面板头像 + 5 套情绪立绘 + 设定三视图 / 日记 / 深夜 / 记忆星砂瓶 4 张插画，支持 PNG / JPG / WebP / GIF ≤ 8 MiB，存于 `~/.dsh/yuyu-v3/assets/`，升级不丢失，随时一键还原）。
5. **插件化轻装架构（扩展中心）**：
   - **Coopanion 桌面宠物接入（`extensions/coopanion/`）** 正式拆分为官方内置扩展，**默认关闭**：未开启时全界面彻底隐藏桌宠相关选项、后台不占端口，开源新用户零干扰；需要接入 Coopanion 桌宠时在「扩展中心」一键开启即可热启停。
   - **B 站自主生态（`extensions/bilibili/`）** 与 **杀戮尖塔联动模板（`extensions/sts2/`）** 同样作为官方内置扩展默认关闭，按需启用。
6. **零焦点微信发送加固（适配微信 4.2 & DSH `0.3.0-rc.5`）**：
   - 完整适配 DSH `0.3.0-rc.5` Cordis 严格代理、会话被删自动重建绑定、按聊天隔离的指数退避；
   - 零焦点 `WM_CHAR` 通道自动兼容微信 4.2 UTF-16 与 4 字节非 BMP Emoji 过滤，发生输入校对不符时自动清理自身残稿（绝不误删用户原有草稿），杜绝残稿自锁。

---

## 快速安装到 DeepSeek Harness (DSH)

> **运行环境要求**：DeepSeek Harness Desktop **`>= 0.3.0-rc.5 < 0.4.0`**，Node.js `>= 24.0.0`（DSH 已内置）；如需微信零焦点桥接需 Windows 10/11 + 微信 4.x 桌面端。

### 方式 1：直接安装 GitHub Release 打包好的 `.tgz`（推荐）

1. 前往本仓库 [Releases](https://github.com/elaina10175/yuyu-dsh-v3/releases) 下载最新 `yvyv-dsh-plugin-yuyu-5.0.0.tgz`。
2. **完全退出**正在运行的 DeepSeek Harness Desktop 客户端。
3. 在 PowerShell 中执行（替换为你的实际 `.tgz` 路径）：

```powershell
$dsh = Join-Path $env:LOCALAPPDATA "Programs\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd"
& $dsh plugin --profile desktop install "file:C:/path/to/yvyv-dsh-plugin-yuyu-5.0.0.tgz"
```

4. 重新打开 DeepSeek Harness Desktop：
   - 左侧栏出现插件入口，直接新建会话选择 **「羽羽（日常聊天）」** 即可开始带长期记忆的日常对话；
   - 如需接入微信、更换名字/立绘或配置识图/向量模型，点击左侧栏入口打开可视化管理面板完成配置。

### 方式 2：在隔离沙盒中试跑（不影响你现有的 `~/.dsh`）

克隆仓库后可直接运行附带的隔离沙盒脚本（默认落在 `%LOCALAPPDATA%\yuyu-dsh-sandbox`，内置多层保护严禁触碰现役 `~/.dsh`）：

```powershell
.\scripts\launch-dsh-sandbox.ps1
```

---

## 系统架构全景

```mermaid
flowchart TB
    subgraph Channels["多端交互入口（按需启用）"]
        DSH["DSH 日常聊天 (开箱即用)<br/>任意工作区 · 原生长期记忆"]
        WX["微信桌面端 (可选 · 3 步向导)<br/>私聊 / 群聊 · 文字 · 识图 · 引用 · 拍一拍"]
        BL["B 站扩展 (extensions/bilibili)<br/>默认关闭 · 扩展中心一键开启"]
        CP["Coopanion 桌宠 (extensions/coopanion)<br/>默认关闭 · 扩展中心一键开启"]
    end

    subgraph PyTransport["Python 零焦点传输层 (transport/python)"]
        WZ["wizard_helper.py & wechat-driver.js<br/>隔离 venv 安装 wechatauto-replica · 账号探测 · 0600 密钥"]
        DR["database_reader.py & capture.py<br/>只读快照分片校验 (v3/v4 stamp) · 撤回检测 · 媒体抓取"]
        SP["spool.py<br/>本地 SQLite 断点缓存与水位"]
        SD["sender.py & zero_focus.py<br/>零焦点发信 · 残稿自清理 · 消息取证"]
    end

    subgraph HostPlugin["Node.js 核心宿主与编排层 (src/)"]
        MC["model-center.js & vision.js<br/>统一模型中心 · DSH 多模态识图 · 4 项轻任务一键套用"]
        TS["transport-server.js & ledger.js<br/>回环认证 · 幂等收发账本 · 租约单飞 · 会话登记簿"]
        HR["harness/ 对话编排引擎<br/>合批 · 两段式群闸门 · 收尾 · 止血 · 气泡拆句"]
        EX["extensions/host.js<br/>Extension Host v2 (builtin / local-js / declarative)"]
        UI["client-src/ → src/client/index.js<br/>UI-C 手帐风 Web 面板 (自定义名字/称呼/10 槽位立绘)"]
    end

    subgraph CoreMem["原生统一内核与混合向量记忆引擎 (src/core & src/memory)"]
        PL["identity.js & policy.js & cleanup.js<br/>统一身份 · 版本化策略 · 跨库可重试撤回"]
        PS["persona-store.js & panel-assets.js<br/>版本化人设真源 · 快照回滚 · 6 场景试聊 · 自定义立绘"]
        NM["narrative-store · segments · hybrid-recall<br/>有效片段归并 · 偏好变化 · 词法/向量混合召回"]
        EB["embedding-hub.js & indexer.js<br/>可选多供应商向量枢纽 · 未配置自动走纯词法召回"]
        PD["person-dossier.js · diary.js · work-store.js<br/>人物手帐 · 双本日记 · 项目隔离工作记忆"]
    end

    DSH <--> CoreMem
    WX <--> WZ
    WX <--> DR
    BL <--> EX
    CP <--> EX
    DR --> SP --> TS
    TS <--> HR
    HR <--> MC
    HR <--> CoreMem
    EX <--> CoreMem
    UI <--> HostPlugin
    TS --> SD
```

---

## 核心能力模块详解

- **统一模型中心（`src/host/model-center.js` / `vision.js` / `dsh-models.js`）**：统一视图管理聊天、识图、4 项后台轻任务、可选向量检索与 B 站拟稿模型；独立 API Key 以 `0600` 权限落盘并绑定接口 `origin`，杜绝切换 Base URL 时跨源泄露旧 Key。
- **原生统一记忆与可选混合向量召回（`src/memory/`）**：基于 Node 24 原生 `node:sqlite` 管理 `memory.sqlite`、`revocations.sqlite` 与 `work.sqlite`；未配置向量模型时默认使用词法召回零报错运行；配置阿里云 / SiliconFlow / 智谱 / OpenAI / 本机 Ollama 向量模型后自动升级为安全前置的词法+向量混合召回。
- **原生人设真源、改名称呼与 10 槽位外观（`src/agent/persona-store.js` / `src/host/panel-assets.js`）**：版本化存储与 64 KiB 专属保存通道，支持自定义机器人名字、对主人的称呼、快照回滚、6 场景隔离试聊，以及 10 个立绘与面板插画槽位热替换。
- **扩展宿主 v2（`src/extensions/host.js`）**：支持官方内置 JS（`bilibili`、`coopanion`、`sts2`）、本机用户 JS（默认关闭、权限声明复核）与声明式 JSON 三态扩展，提供存储、回环路由、动态工具、面板、实时上下文与渠道插座。
- **拟人对话节奏与可靠投递账本（`src/harness/` / `src/delivery/` / `transport/python/`）**：连发合批、多气泡自然拆句、两段式群聊门控、发送前撤回复核、无证据置 `unknown` 绝不盲重发、零焦点发送不抢前台且不碰用户草稿。

---

## 微信一键接入与第三方开源驱动声明（Plan C）

本仓库与发行包（`.tgz`）**不包含、不随包分发**任何微信数据库解密库或 `.whl` / `.pyd` 二进制文件。

- 微信只读读取与 UI 辅助能力采用开源第三方依赖 **[`wechatauto-replica`](https://pypi.org/project/wechatauto-replica/)（Apache License 2.0）**（详见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)）。
- 仅当用户在面板 **「设置 → 微信一键接入」** 主动操作时，插件才会复用本机 Python 3.12 在隔离虚拟环境 `~/.dsh/yuyu-v3/venv` 中安装该开源依赖（支持在线镜像或用户自行导入离线 `.whl/.zip` 包）。
- 密钥文件 `keys.json` 仅以当前 Windows 用户专属可读权限（`0600` / Owner-only ACL）保存在本机 `~/.dsh/yuyu-v3/keys.json`，绝不上传网络、绝不写入日志。

---

## 可选：虚拟屏真熄屏挂机与切回实体屏救砖方法

在 **「设置 → 低功耗与显示」** 中，提供 Windows 电源降频保活、纯黑屏遮罩，以及可选的**虚拟屏真熄屏挂机**（不安装虚拟屏驱动完全不影响聊天、微信回复、常规低功耗与黑屏遮罩）：

- **第三方驱动入口**：如需体验真熄屏挂机，请自行前往 [Virtual Display Driver (MTT VDD) GitHub Releases](https://github.com/VirtualDrivers/Virtual-Display-Driver/releases) 下载并授权安装，安装后在面板点击「我已安装，重新检测」即可启用。
- **⚠️ 切回实体显示器的方法（使用前务必记牢）**：
  1. **内置秒唤醒热键**：随时连续按 **3 次 `Esc`**，或按 **`Ctrl + Alt + 空格`** / **`Ctrl + Alt + F12`** / **`Ctrl + Alt + W`** 立即切回实体显示器；
  2. **15 秒安全试用**：首次强烈建议先点面板里的 **「15 秒安全试用真熄屏」**，到期自动亮屏恢复，确认显卡与显示器兼容后再长期使用；
  3. **Windows 原生盲操兜底**：若程序异常退出未自动亮屏，按 **`Win + P`** → 方向键切换投影模式并回车（或按 **`Win + Ctrl + Shift + B`** 重置显卡驱动）；
  4. **终极兜底**：通过远程桌面切回或直接重启电脑（重启后自动恢复实体显示器输出）。
- **免责声明**：`Virtual Display Driver (MTT VDD)` 为第三方开源系统显示驱动，不属于本项目本体。修改系统显示拓扑可能因不同显卡驱动、双显卡切换或外接显示器兼容性差异导致短暂黑屏、分辨率变化或桌面图标重排，请在保存工作并熟记上述切回方法后谨慎启用，相关风险由使用者自行承担。

---

## 开发者离线验证与沙盒测试

```bash
# 1. 运行全部 Node.js 自动化测试（需 Node.js >= 24，零外部依赖）
npm test

# 2. 重新编译前端模块化面板（client-src/ → src/client/index.js）
npm run build:client

# 3. 运行 Python 传输层单元测试（需 Python >= 3.10）
python transport/python/run_tests.py
```

- 全部 **1,065 项 Node 测试** + **225 项 Python 测试**可离线完整通过；
- 如需从旧版 SurfCore 离线迁移历史数据，可使用仓库附带的 `scripts/migrate-from-surfcore.mjs`（不打入运行时发行包）。

---

## 目录结构导览

```text
yuyu-dsh-v3/
├── src/
│   ├── host/           # DSH 宿主入口、模型中心、微信向导/驱动、面板立绘管理、低功耗、一致性热备
│   ├── core/           # 跨端核心服务、统一身份、版本化权限策略、回合账本
│   ├── memory/         # 原生统一记忆、有效片段、人物手帐、可选多模型向量枢纽、混合召回、日记、工作库
│   ├── agent/          # Agent 工具集、动态扩展工具注入、人设存储与发布服务、工作模式归档
│   ├── extensions/     # Extension Host v2（builtin / local-js / declarative）
│   ├── harness/        # 对话编排、合批、两段式群闸门、主动问候/选题/提醒、收尾与止血
│   ├── delivery/       # 幂等投递账本、会话登记簿、回环传输服务
│   ├── adapters/       # 微信记忆边界与来源核验、Coopanion 桌宠适配
│   ├── bili/           # B 站见闻/动态/主动分享/兴趣同步/身份对齐桥接组件
│   ├── text/           # 正文清洗、防泄漏、多气泡拆句、去腔调过滤
│   └── client/         # 编译后的 DSH Web 面板及默认 2.5D 立绘资源 (assets/*.webp)
├── client-src/         # 模块化 Web 面板源码 (13 个模块)
├── extensions/
│   ├── bilibili/       # 官方内置 B 站扩展（默认关闭）
│   ├── coopanion/      # 官方内置 Coopanion 桌宠接入扩展（默认关闭）
│   └── sts2/           # 官方内置《杀戮尖塔》联动示例扩展模板（默认关闭）
├── transport/python/   # Python 零焦点 UIA 传输层、向导辅助脚本与 225 项单元测试
├── persona/            # 默认初始人设（小鲸鱼）、默认 style.json 与分场景指令
├── contracts/          # 跨端协议契约
├── migrations/         # 数据库结构分类与迁移定义
├── scripts/            # build-client.mjs / launch-dsh-sandbox.ps1 / migrate-from-surfcore.mjs
├── tests/              # 1,065 项 Node 自动化回归测试与脱敏合成夹具
├── bridge.example.json # 脱敏本地桥接配置模板
├── LICENSE             # MIT License
└── THIRD_PARTY_NOTICES.md
```

---

## 致谢与开源协议

- 本项目源码以 **[MIT License](LICENSE)** 开源。
- 第三方开源依赖与许可声明见 **[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)**（包含 `wechatauto-replica` Apache-2.0、可选 `Virtual Display Driver` 等致谢说明）。

## 免责声明

- 本项目仅用于个人学习、本地 AI 伴侣研究与经本人明确授权的桌面自动化辅助。
- 使用微信桥接或 B 站扩展时，请遵守对应平台的用户协议与当地法律法规；切勿用于垃圾群发、骚扰他人或未经授权的数据采集。因不当配置、第三方驱动或违规使用产生的风险由使用者自行承担。

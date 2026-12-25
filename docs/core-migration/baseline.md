# P0 开发基线与恢复

2026-11-13 19:43，北京时间。实时管理接口 HTTP 200，加载与安装均为 `0.3.0-dev.80`，微信状态为 `stopped`。工作区为 `0.3.0-dev.82`，Git 基线 `87cb779f86444fa5bb1330fea08db31f918b2bb1`。状态文件记录的是 11 月 12 日的历史快照。管理状态中的 worker 指纹属于最近一次握手。

- 角色权威为 SurfCore 固定角色 `yuyu`。私有角色包与设置单独归档。
- `memory.sqlite` 保存事实、经历、人物、成长和索引。配对的 `revocations.sqlite` 保存撤销记录。向量索引是派生数据。
- `host.sqlite` 保存入出站、绑定和证据，`transport.sqlite` 保存游标、命令和执行证据。两账本无未决出站，备份保留了既有租约和原始状态。
- Coopanion 数据备份覆盖 `home/companion` 设置、工作区及应用数据。已有语音模型和缓存可由原安装继续读取。
- SurfCore 现役目录是带本机改动的 v0.8.9 发布包。以安装清单识别 5 个修改、1 个新增，文件保存在私有 overlay。公开 v0.8.9 的 commit 与同版本发布清单的差异记录在 `artifacts/core-p0-surfcore-diff.json`。
- Coopanion 源码锁定 `092613e3ee7354025598a9239d71aa32b47c8df4`，Cortico 锁定 `78e43502acbb082d6b7a587273784f359e554505`。

## 备份与恢复

私有备份位置为 `<local-dsh-home>/yuyu-v3/backups/core-p0-sample`。Windows ACL 仅授予当前用户和系统。该目录包含 dev.80、dev.82 包、源码工作副本、设置、角色及四库，`private-manifest.json` 记录每个文件的 SHA-256。完整运行库和配置只在本机私有备份中保存。

1. 恢复演练先复制到空目录，使用清单比对 SHA-256，逐库执行 `PRAGMA integrity_check`，比对状态计数和两个库的 `meta.journal_id`。本次演练通过。
2. 生产回退优先恢复插件包。关闭相应适配器并等待 Core 退出后，保存当前四库、设置和最新撤销日志。核对 dev.80 包哈希，在目标 profile 安装完整包，再重启 DSH 进程加载该版本。
3. 需要恢复历史主库时，保留当前撤销日志并核对其 `journal_id` 与目标主库一致。先在隔离 profile 打开副本，验证撤销传播，再安排切换。生产投递保留最新 host 和 transport 账本及证据，历史投递副本仅用于比对和恢复演练。
4. 恢复桌宠时退出隔离实例，使用原安装及其原数据目录。恢复 SurfCore 时按私有 overlay 的清单核对目标版本，再恢复对应文件与设置。

dev.82 原始基线通过 JS 286 项、Python 121 项以及包检查。脚本审计起初有 5 个旧脚本缺分类，实施分支已补分类。原 dev.82 候选包和 dev.80 回退包哈希见 `artifacts/core-p0-baseline.json`。本次验收使用隔离数据与假发送。

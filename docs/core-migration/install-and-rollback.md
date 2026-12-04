# 羽羽 Core 隔离安装与回退

桌宠重试修复的候选版本为 `0.3.0-dev.83.core.6`，现场已验收版本为 Core .5。部署至独立 DSH home/profile 时，按目标 profile 原有的本机 tarball 安装流程添加候选 `.tgz`，并启用包内 `cordis.patch.yml`。使用带 `paused:true`、`memoryEnabled:true` 的合成 bridge 配置和本地假模型。Embedding 直连回退从当前 DSH home 读取配置。微信发送与桌宠召回都使用包内 Python 快照组件，升级或回退须使用完整包。

```powershell
$env:YUYU_DSH_APP = '<DSH resources/app>'
node scripts/probe-core-native.mjs --verify-wechat --verify-desktop-retry
```

原生 DSH 端到端计时可加 `--measure`。若要测试解包后的候选，在运行命令前将 `YUYU_CORE_CANDIDATE_DIR` 设为解包后的 `package` 目录。

## SurfCore 与桌宠

SurfCore 锁定 v0.8.9。对独立工作副本，先按锁定提交应用 `01-existing-yuyu-v0.8.9.patch`，再应用 `02-core-persona-and-status.patch`。已有同版本定制副本且其文件符合 `version-lock.json` 时可直接检查并应用第二份补丁。使用 `git apply --check` 核对目标，重启目标 DSH 实例后加载。项目候选内带有完整路径的补丁和锁定文件。SurfCore 原版、插件及运行时依赖沿用该固定版本。

展开 Coopanion 便携候选至单独目录。首次配置时先准备隔离 DSH home 的 `yuyu-v3/coopanion` 目录。仅为当前 Windows 用户和系统设置该目录访问权。生成随机 32 字节十六进制凭据，单独写入 `adapter.token`。下面示例中的安装标识和 epoch 应使用新 UUID，两处 epoch 必须相同。

```json
{"accountId":"new-installation-id","epoch":"new-installation-epoch"}
```

将上述内容保存为 `yuyu-v3/coopanion/registration.json`。目标 DSH 启动后会在同一目录生成 `discovery.json`。桌宠包目录的 `data/home/brain.json` 指向隔离 home 的两个绝对路径。

```json
{
  "mode": "yuyu-core",
  "discoveryFile": "C:/isolated-dsh/yuyu-v3/coopanion/discovery.json",
  "tokenFile": "C:/isolated-dsh/yuyu-v3/coopanion/adapter.token",
  "epoch": "new-installation-epoch"
}
```

启动候选 `Coopanion.exe` 后查看桌宠连线状态。外部模式默认独立 principal。需要共享时，在 SurfCore 的羽羽页填写变更原因并绑定为主人，然后使用明确命令 `记住并共享：内容` 或通过本机管理 API 为已核验条目设定受众。更正使用 `更正：旧内容 => 新内容`，遗忘使用 `忘记：内容`。暂停按钮分别控制微信和桌宠。操作错误会显示在面板。

## 备份与回退

1. 暂停适配器，退出候选桌宠。内置模式使用原 Coopanion 或将测试数据目录的 `brain.json` 改为 `{"mode":"builtin"}` 后重启。原记忆目录为 `companion`，外部模式的呈现与恢复状态为 `companion-yuyu`。
2. 停止目标 DSH，备份当前账本、主库、撤销日志、人设和设置。Core .6 可用 Core .5 的完整包回退，隔离演练验证了第 2 版桌宠账本的回合和动作可读。回到统一 Core 之前的安装可使用 P0 保存的 dev.80 完整包。保留最新 `host.sqlite`、`transport.sqlite`、`revocations.sqlite` 和 `core-turns.sqlite`。Core .4 起将桌宠账本升级到第 2 版，升级时清空旧的短期对话和待播内容，保留回合去重与回执。回退至 Core .4 可读取第 2 版桌宠账本。回退至 Core .3 时，在独立 profile 中换用新的桌宠回合账本、登记 epoch 和桥接状态目录。保留第 2 版账本备份供恢复新版本使用。
3. 需要还原早期记忆库时，只在匹配的最新撤销日志下做隔离验证，再替换主库。数据库快照和新鲜撤销日志的组合已经用合成数据验证。
4. SurfCore 回退时恢复隔离安装的旧版文件或反向应用场景补丁。保留人设原文和发布历史。生产切换需要另行执行。

候选 Coopanion ZIP 复用了本机 v0.2.16 的 Electron 壳和同版 MinGit，应用层来自锁定源码构建。这样绕过了上游 MinGit 下载连接重置。解包后的真实 Electron 窗口已完成隔离气泡、音节语音和表情测试。Core .5 的现场桌宠已用 F8 完成麦克风转写和扬声器播放验收。Core .6 继续使用这份桌宠包。

# Coopanion 外部 Core 验证

Coopanion [v0.2.16](https://github.com/Pal-AI-Lab/Coopanion/releases/tag/v0.2.16) 锁定在 `092613e3ee7354025598a9239d71aa32b47c8df4`，Cortico 子模块为 `78e43502acbb082d6b7a587273784f359e554505`。桌宠 World 为 0.2.0。

外部模式在 Coopanion 启动时选择独立装配。Cortico 的 `Persona.onDelivery` 提供已持久化的原始事件游标和 `meta.text`。桥接器用 `desktop-pet:<cursor>` 发出文字或转写，DSH Core 根据凭据解析身份。Cortico 的本地机械 Provider 返回空结果。分支在 Cormini 初始化之前返回，无 Cormini 人设、节律或记忆工具。外部配置、事件记录和桥接状态位于 `companion-yuyu`。已接纳的桥接事件删除临时待发正文，Cortico 的本地聊天记录仍存在。

已有桌宠 WebSocket、气泡、音节语音和动作词表继续负责呈现。扩展的呈现消息传递字面文字和有时限的 actionId。气泡文字显示完整、语音播放完成、词表动作发给当前形象分别回执。断开时在途效果以 unknown 收尾，恢复后从本地 cursor 继续。新输入及语音开始可打断旧回合。缺少动作词或语音不可用时回报 failed。客户端显示 Core 离线与重新发送提示。

## 重放与运行

在单独目录检出固定源码，然后应用 [补丁](../../contracts/core-v1/coopanion/0001-yuyu-core-mode.patch)。

```powershell
git clone --depth 1 --branch v0.2.16 --recurse-submodules https://github.com/Pal-AI-Lab/Coopanion.git coopanion-yuyu
Set-Location coopanion-yuyu
git apply --check <补丁绝对路径>
git apply <补丁绝对路径>
pnpm install --frozen-lockfile
pnpm run build:cortico
pnpm exec vitest run tests/yuyu-core.test.ts tests/pet-status.test.js
```

选用新的私有数据目录，在其 `home/brain.json` 放入以下配置。使用 Core 的实际登记 epoch。发现文件路径与仅含 Bearer 字符串的凭据文件路径分别配置。Windows 上限制凭据及数据目录的 ACL。

```json
{
  "mode": "yuyu-core",
  "discoveryFile": "C:/private/yuyu-core/discovery.json",
  "tokenFile": "C:/private/yuyu-core/coopanion.token",
  "epoch": "registered-installation-epoch"
}
```

源码启动时用 `CORTICO_COMPANION_DATA` 指向独立目录，然后运行 `pnpm start`。可用 `$env:COOPANION_CHANNEL='portable'` 和 `pnpm run build:installer` 构建便携 ZIP。安装时将便携包展开到独立目录，使用目录内 `data/home/brain.json`。本地音节语音在设置中开启，麦克风可选使用已有语音引擎。身份解绑和凭据撤销由 Core 执行。

退出外部模式实例即可打开原 Coopanion。需要在同一个测试数据根恢复内置模式时，将 `brain.json` 的 `mode` 改为 `builtin` 并重启。两个模式的目录分别为 `companion-yuyu` 和 `companion`。跨端切换保留桥接水位及当前 epoch，避免回到旧 cursor。

## 已验证和待验收

- 隔离的真 Cortico 事件库、WorldHost 与桌宠 WebSocket 连接假 Core，验证文字、原始事件游标、打断迟到回复、掉线后恢复、合成 ASR 转写及独立回执。
- 实际桌宠渲染脚本在 JSDOM 中执行。测试验证字面气泡、等待语音结论、打断活动语音和取消排队气泡。硬件麦克风、声卡和物理桌面窗口仍需验收。
- Cormini 的 PARTNER fixture 逐字节一致。外部模式无 LLM 网络调用，电脑操作工具未装配。尚待真实微信和桌宠共用记忆的操作验收。
- Coopanion World 套件 201 项通过，渲染专项 20 项通过。通用套件中的 npm Registry 路由超时，随后 Windows 临时目录清理报 EPERM。
- 原生 DSH 假模型经真实 Coopanion World 返回一次气泡。测试渲染端发出的完成回执已在 DSH 账本核对。该实例未启用语音。
- 便携候选的 Electron 壳及 MinGit 取自锁定的本机 0.2.16。隔离解包后，随包 Electron 成功启动外部模式 Core，未建立内置模式目录。构建和回退细节见 [隔离安装与回退](install-and-rollback.md)。

# 原版 Coopanion 共享人设与记忆

Coopanion 0.2.20 沿用自己的模型选择、桌宠呈现和插件装配。羽羽 Core 提供 SurfCore 人设、按权限检索的共享记忆和明确记忆指令的回执。聊天请求由 Coopanion 发送给当前选择的模型。

使用原版的 `data/home/companion`、`data/home/providers` 和 `data/extensions`。同一套配置、插件和插件数据仍沿原路径读取。模型自行写入长期工作区记忆的工具在共享模式暂停。原工作区保留在磁盘。新接法也会留一份切换前的会话文件。

本机补丁支持 Coopanion 0.2.20 和 0.2.21，两个版本共用经过核对的装配文件哈希。先用以下命令核对版本和源文件，再生成安装文件。

```powershell
node contracts/core-v1/coopanion/stage-native.mjs "<原版 resources/app>" "<新的隔离目录>"
```

停止原版并备份 `resources/app/core/companion.ts` 和数据配置后，再替换生成的 `core/companion.ts` 并放入 `core/yuyu-native.ts`。在实际使用的数据目录 `home/yuyu-shared.json` 写入现役桌宠登记的 discoveryFile、tokenFile 和 epoch。需配合羽羽 Core .7。切换前应先确认原版当前模型端点可用。若 `127.0.0.1:8787` 的旧服务已经退役，在 Coopanion 选择可用模型。

桌宠经历依靠回话携带的已投递消息游标。配合 Core .19 使用时将生成的 `desktop-pet-world.ts` 装入 `node_modules/cortico-world-desktop-pet/src/world.ts`。仅在同一批可确认一条原消息时记录关联。旧客户端的无关联消息仍可归档，未提供的关联保持为空。回退时将 world 文件与共享适配文件一并恢复。

从羽羽 3.2.7 的共享版升级到 3.2.8 时，先退出桌宠，备份 `resources/app/core/yuyu-native.ts` 和 `resources/app/build/cortico/src/core/loop.ts`。将生成的 `yuyu-native.ts` 和 `loop.ts` 分别覆盖这两个文件后再启动。适配器在清理会话前保存已投递事件的编号，主循环用这些编号补投尚未处理的消息。回退时一并恢复这两个文件。

负责呈现的模型请求在发出前和返回后检查共享来源。共享上下文正文只添加到当次请求，不写入本地持久会话。使用共享记忆的回合结束后重置模型的短期上下文，仍可在原生聊天记录里看此前回复。

回退时正常退出桌宠，保存新会话文件，然后恢复原始装配文件，停用 `yuyu-shared.json`，按需从备份恢复切换前的原版会话文件。现有插件数据继续保存在原部署。旧便携桥接版仍可用 Core .7 的原协议。

现役 Coopanion 使用原来的插件目录和 `qwen3.8-flash`。本机系统代理对 DashScope 的 TLS 握手失败。Coopanion 的 `core/system-proxy.ts` 对 `dashscope.aliyuncs.com` 直连，其他域名继续由系统代理判断。回退时可在同一份切换备份中找到 `system-proxy.original.ts`。应用更新会覆盖共享适配文件，更新后可在源文件哈希一致的版本重放补丁。

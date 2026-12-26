# 第三方软件声明

1. **微信传输适配器（可选）**：使用外部 Python 包 [wechatauto-replica](https://github.com/fanyuantaier/wechatauto-replica)，由上游以 [Apache License 2.0](https://www.apache.org/licenses/LICENSE-2.0) 许可发布。插件不分发该包及其二进制依赖，用户可通过面板在线安装，或自行提供可信来源的离线 wheel 包。
2. **虚拟屏真熄屏驱动（可选，仅 Windows）**：低功耗虚拟屏真熄屏功能依赖用户自行从官方仓库安装的第三方开源显示驱动 [Virtual Display Driver (MTT VDD)](https://github.com/VirtualDrivers/Virtual-Display-Driver/releases)。插件不内置、不静默下载、不自动安装该系统驱动；未安装时仅隐藏虚拟屏功能，不影响聊天、微信桥接、常规低功耗降频与黑屏遮罩。

各第三方项目的版权、许可和免责声明以相应上游发行包为准。

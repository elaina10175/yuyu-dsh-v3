# 第三方软件声明与致谢（Third-Party Notices & Acknowledgements）

本项目（`yuyu-dsh-v3`，v5.0.1）以 **MIT License** 开源（详见 [LICENSE](LICENSE)）。  
自 v4.0.0 起，羽羽已完全独立运行，内置原生统一记忆引擎、可选多模型向量混合召回、人设发布与自定义立绘系统、统一模型中心、Extension Host v2 与官方内置扩展；v5.0.0 进一步将所有第三方微信驱动与系统显示驱动彻底解耦，本仓库与发行包（`.tgz`）**不包含、不随包分发**任何闭源运行库、微信解密轮子（`.whl` / `.pyd`）或系统驱动二进制文件。

本项目在技术架构设计、纯逻辑参考与可选运行依赖中涉及以下社区工作与开源项目，其原始许可与致谢声明完整保留如下：

---

## 1. Banan1cee & 鲸鲸团队 — 微信本地桥接方案参考与致谢

- **参考来源**：Banan1cee 的 B 站分享视频（`https://b23.tv/7AHy2BF`）
- **特别致谢**：衷心感谢 **鲸鲸团队** 在本地 AI 伴侣与微信桌面桥接方向上的开创性分享与工程启发。
- **范围说明**：启发了本项目 `transport/python/` 的本地桥接整体思路与非侵入式消息传输理念。

---

## 2. SurfCore (`qq-bridge` / QSH) — MIT License

- **范围说明**：
  - 部分纯逻辑对话节奏与防呆模块（`src/harness/conversation-closure.js`、`src/harness/group-policy.js`、`src/harness/turn-guard.js`、`src/harness/wake-filter.js`）参考了 SurfCore 的设计思路；
  - 历史兼容契约（`contracts/core-v1/surfcore/`）与独立离线迁移工具（`scripts/migrate-from-surfcore.mjs`）用于兼容旧版 SurfCore 用户平滑迁移至羽羽原生存储。

```text
MIT License

Copyright (c) 2026 Derpyu520 and qq-bridge / QSH contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

---

## 3. whale-girl（鲸鲸）— MIT License

- **范围说明**：早期本地 AI 伴侣理念、可选叙事记忆契约与桌面桥接工作流背景参考。

```text
MIT License

Copyright (c) 2026 鲸鲸 / whale-girl contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

---

## 4. `wechatauto-replica`（可选微信传输依赖）— Apache License 2.0

- **项目地址**：[https://github.com/fanyuantaier/wechatauto-replica](https://github.com/fanyuantaier/wechatauto-replica)（PyPI: [`wechatauto-replica`](https://pypi.org/project/wechatauto-replica/)）
- **开源协议**：[Apache License 2.0](https://www.apache.org/licenses/LICENSE-2.0)
- **解耦声明（Plan C）**：本插件**不内置、不随包分发**该包及其任何 `.whl` / `.pyd` 二进制文件。仅当用户在面板「设置 → 微信一键接入」主动点击安装时，才会在本机隔离虚拟环境 `~/.dsh/yuyu-v3/venv` 中在线安装，或由用户自行导入可信来源的离线 `.whl / .zip` 包。

---

## 5. `Virtual Display Driver (MTT VDD)`（可选 Windows 虚拟屏驱动）

- **项目地址**：[https://github.com/VirtualDrivers/Virtual-Display-Driver/releases](https://github.com/VirtualDrivers/Virtual-Display-Driver/releases)
- **解耦声明**：低功耗「虚拟屏真熄屏挂机」为可选功能，依赖用户自行前往上游官方 Releases 下载并授权安装的第三方开源系统显示驱动。本插件不内置、不静默下载、不自动安装该驱动；未安装时不影响聊天、微信桥接、常规低功耗降频与黑屏遮罩。

---

各第三方项目的版权、许可条款与免责声明均以相应上游官方仓库及发行包为准。

# 语义召回验收

2026-11-14 在 AMD Ryzen 9 8945HX 上使用 ONNX Runtime 1.22.0、CPU 四线程，运行 Xenova 量化 BAAI BGE-M3。向量维度为 1024。模型和 tokenizer 联合 SHA-256 为 `ffe847c61bd6eaa2ba7d4747e93c1d462225e1d0e5f5d365495a59dfff9b433d`。事实、请求、身份及账本全部为合成数据。测试使用独立 SQLite 和当前版本的索引、受众策略与召回代码。

| 样本 | BGE-M3 混合召回 | 仅字面 |
| --- | ---: | ---: |
| 改写后正确条目排首位 | 10/10 | 6/10 |
| 无关问题保持空结果 | 5/5 | 5/5 |
| 更正与遗忘 | 5/5 | 5/5 |
| 受众范围 | 5/5 | 5/5 |
| 来源冲突、解绑与撤销 | 5/5 | 5/5 |
| 合计 | 30/30 | 26/30 |

禁止读取的条目在排序前全部排除。26 条请求执行了本机向量查询，预热后召回增量 P50 为 23 毫秒，P95 为 28 毫秒。其余请求没有可见的向量候选。计时包括候选过滤、模型编码与排序。它不包含 DSH 对话生成、桌宠呈现或微信发送。

Ollama 的原始 BGE-M3 发行包下载超时，改用 ModelScope 镜像的量化 ONNX 权重。较小的中文模型通过 27/30，其中改写 7/10。三次漏召回的正确条目均为余弦首位，但相似度分别为 0.656、0.460 和 0.564，低于纯语义准入阈值 0.66。两组使用同一套现有排序参数。

复跑时在隔离目录安装 `onnxruntime-node@1.22.0` 和 `@huggingface/tokenizers@0.1.3`。模型目录保留 `config.json`、`tokenizer.json`、`tokenizer_config.json` 和 `onnx/model_quantized.onnx`。

```powershell
node scripts/probe-core-recall.mjs --onnx <模型目录> <测试依赖目录>
```

也可给探针传入已启动的本机 Ollama 端口和模型名。逐样本脱敏结果保存至 `artifacts/core-p6-semantic-recall.json`。实际生产 Embedding 配置、历史私聊质量和长期运行表现仍需部署后验收。

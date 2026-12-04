import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

export async function openLocalBge(modelDir, dependencyDir) {
  const require = createRequire(path.resolve(dependencyDir, 'package.json'));
  const ort = require('onnxruntime-node');
  const { Tokenizer } = require('@huggingface/tokenizers');
  const tokenizerFile = readFileSync(path.join(modelDir, 'tokenizer.json'));
  const tokenizerConfig = readFileSync(path.join(modelDir, 'tokenizer_config.json'));
  const modelFile = path.join(modelDir, 'onnx', 'model_quantized.onnx');
  const config = JSON.parse(readFileSync(path.join(modelDir, 'config.json'), 'utf8'));
  const digest = createHash('sha256').update(readFileSync(modelFile)).update(tokenizerFile).update(tokenizerConfig).digest('hex');
  const tokenizer = new Tokenizer(JSON.parse(tokenizerFile), JSON.parse(tokenizerConfig));
  const session = await ort.InferenceSession.create(modelFile, { executionProviders: ['cpu'], intraOpNumThreads: 4 });
  return {
    model: `${config._name_or_path??path.basename(modelDir)} (Xenova quantized ONNX)`, digest, version: ort.env.versions.node,
    source: 'onnx-local',
    async embed(texts, { signal } = {}) {
      const vectors = [];
      for (const text of texts) {
        signal?.throwIfAborted();
        const tokens = tokenizer.encode(text, { add_special_tokens: true });
        const size = tokens.ids.length;
        const tensor = values => new ort.Tensor('int64', BigInt64Array.from(values, BigInt), [1, size]);
        const feeds = {
          input_ids: tensor(tokens.ids), attention_mask: tensor(tokens.attention_mask), token_type_ids: tensor(Array(size).fill(0)),
        };
        const { last_hidden_state: output } = await session.run(Object.fromEntries(session.inputNames.map(name=>[name,feeds[name]])));
        vectors.push(Array.from(output.data.slice(0, output.dims.at(-1))));
      }
      signal?.throwIfAborted();
      return vectors;
    },
    close: () => session.release(),
  };
}

# Third-Party Notices & Acknowledgements

This repository (`yuyu-dsh-v3`, v4.0.1) is distributed under the MIT License (see `LICENSE`).
As of **v4.0.0**, Yuyu runs completely independently with its own native memory engine, hybrid vector retrieval, persona publishing store, Extension Host v2, and built-in Bilibili extension — requiring no external plugin runtime. Its historical design references the following open-source projects and community works, whose original licenses and attributions are preserved below. No proprietary runtimes, closed-source wheels, or decryption tools are bundled in this repository.

---

## 1. Banan1cee — WeChat Bridge Reference

- **Reference**: Banan1cee's Bilibili video on local WeChat bridging design (`https://b23.tv/7AHy2BF`)
- **Scope**: Inspired the overall local bridge architecture and non-intrusive messaging transport concepts in `transport/python/`.

---

## 2. SurfCore (`qq-bridge` / QSH) — MIT License

- **Scope**:
  - Pure-logic dialogue rhythm & safety modules (`src/harness/conversation-closure.js`, `src/harness/group-policy.js`, `src/harness/turn-guard.js`, `src/harness/wake-filter.js`) reference design patterns from SurfCore.
  - Historical compatibility contracts (`contracts/core-v1/surfcore/`) and the standalone offline migration utility (`scripts/migrate-from-surfcore.mjs`) support migrating data from legacy SurfCore installations into Yuyu v4's native storage.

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

## 3. whale-girl (鲸鲸) — MIT License

- **Scope**: Early local AI companion concepts and desktop bridge workflow background.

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

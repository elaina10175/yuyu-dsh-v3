// 零依赖纯 JS QR 码生成器（ISO/IEC 18004 Byte Mode, Error Correction Level L, Version 1–10）。
// 专为本机 B 站扫码登录设计：登录链接完全在本机渲染为 SVG，绝不发送给任何第三方二维码接口。

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
}

function gfMul(a, b) {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGenerator(ecLen) {
  let poly = [1];
  for (let i = 0; i < ecLen; i++) {
    const next = new Array(poly.length + 1).fill(0);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function rsRemainder(data, ecLen) {
  const gen = rsGenerator(ecLen);
  const res = new Uint8Array(data.length + ecLen);
  res.set(data);
  for (let i = 0; i < data.length; i++) {
    const coef = res[i];
    if (coef !== 0) {
      for (let j = 0; j < gen.length; j++) {
        res[i + j] ^= gfMul(gen[j], coef);
      }
    }
  }
  return res.slice(data.length);
}

// Level L 参数表（Version 1..10）：[totalCodewords, ecPerBlock, blocksGroup1, dataPerBlock1, blocksGroup2, dataPerBlock2, alignmentCenters]
const VERSION_L = [
  null,
  [26, 7, 1, 19, 0, 0, []],
  [44, 10, 1, 34, 0, 0, [6, 18]],
  [70, 15, 1, 55, 0, 0, [6, 22]],
  [100, 20, 1, 80, 0, 0, [6, 26]],
  [134, 26, 1, 108, 0, 0, [6, 30]],
  [172, 18, 2, 68, 0, 0, [6, 34]],
  [196, 20, 2, 78, 0, 0, [6, 22, 38]],
  [242, 24, 2, 97, 0, 0, [6, 24, 42]],
  [292, 30, 2, 116, 0, 0, [6, 26, 46]],
  [346, 18, 2, 68, 2, 69, [6, 28, 50]],
];

const VERSION_BITS = {
  7: 0x07c94,
  8: 0x085bc,
  9: 0x09a99,
  10: 0x0a4d3,
};

function selectVersion(byteLen) {
  for (let v = 1; v < VERSION_L.length; v++) {
    const [, , b1, d1, b2, d2] = VERSION_L[v];
    const dataBytes = b1 * d1 + b2 * d2;
    const countBits = v <= 9 ? 8 : 16;
    const capacityBytes = Math.floor((dataBytes * 8 - 4 - countBits) / 8);
    if (byteLen <= capacityBytes) return v;
  }
  throw new Error('QR 内容超出支持长度');
}

function encodeData(bytes, version) {
  const [, ecPerBlock, b1, d1, b2, d2] = VERSION_L[version];
  const totalData = b1 * d1 + b2 * d2;
  const bits = [];
  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
  };
  pushBits(0b0100, 4); // Byte mode
  pushBits(bytes.length, version <= 9 ? 8 : 16);
  for (const b of bytes) pushBits(b, 8);
  const maxBits = totalData * 8;
  const term = Math.min(4, maxBits - bits.length);
  for (let i = 0; i < term; i++) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);
  const padBytes = [0xec, 0x11];
  let p = 0;
  while (bits.length < maxBits) {
    pushBits(padBytes[p & 1], 8);
    p++;
  }
  const codewords = new Uint8Array(totalData);
  for (let i = 0; i < totalData; i++) {
    let val = 0;
    for (let b = 0; b < 8; b++) val = (val << 1) | bits[i * 8 + b];
    codewords[i] = val;
  }

  const dataBlocks = [];
  const ecBlocks = [];
  let offset = 0;
  for (let i = 0; i < b1; i++) {
    const block = codewords.slice(offset, offset + d1);
    offset += d1;
    dataBlocks.push(block);
    ecBlocks.push(rsRemainder(block, ecPerBlock));
  }
  for (let i = 0; i < b2; i++) {
    const block = codewords.slice(offset, offset + d2);
    offset += d2;
    dataBlocks.push(block);
    ecBlocks.push(rsRemainder(block, ecPerBlock));
  }

  const interleaved = [];
  const maxDataLen = Math.max(d1, d2);
  for (let i = 0; i < maxDataLen; i++) {
    for (const blk of dataBlocks) if (i < blk.length) interleaved.push(blk[i]);
  }
  for (let i = 0; i < ecPerBlock; i++) {
    for (const blk of ecBlocks) interleaved.push(blk[i]);
  }
  return interleaved;
}

function makeMatrix(size) {
  return Array.from({ length: size }, () => new Uint8Array(size));
}

function buildTemplate(version) {
  const size = version * 4 + 17;
  const mods = makeMatrix(size);
  const func = makeMatrix(size);
  const setFunc = (r, c, val) => {
    if (r < 0 || c < 0 || r >= size || c >= size) return;
    mods[r][c] = val ? 1 : 0;
    func[r][c] = 1;
  };
  const finder = (tr, tc) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = tr + dr, c = tc + dc;
        if (r < 0 || c < 0 || r >= size || c >= size) continue;
        const on = (dr >= 0 && dr <= 6 && (dc === 0 || dc === 6))
          || (dc >= 0 && dc <= 6 && (dr === 0 || dr === 6))
          || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4);
        setFunc(r, c, on);
      }
    }
  };
  finder(0, 0);
  finder(0, size - 7);
  finder(size - 7, 0);

  for (let i = 8; i < size - 8; i++) {
    setFunc(6, i, i % 2 === 0);
    setFunc(i, 6, i % 2 === 0);
  }

  const centers = VERSION_L[version][6];
  for (const r of centers) {
    for (const c of centers) {
      // 仅跳过与三个定位图形重叠的角点；Version 7+ 落在第 6 行/列计时线上的对齐图形不可跳过
      const inFinder = (r <= 8 && c <= 8) || (r <= 8 && c >= size - 9) || (r >= size - 9 && c <= 8);
      if (inFinder) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const on = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
          setFunc(r + dr, c + dc, on);
        }
      }
    }
  }

  // Reserve format info + dark module
  for (let i = 0; i <= 8; i++) {
    if (i !== 6) {
      setFunc(8, i, 0);
      setFunc(i, 8, 0);
    }
  }
  for (let i = 0; i < 8; i++) setFunc(8, size - 1 - i, 0);
  for (let i = 0; i < 7; i++) setFunc(size - 1 - i, 8, 0);
  setFunc(size - 8, 8, 1);

  if (version >= 7) {
    const bits = VERSION_BITS[version];
    for (let i = 0; i < 18; i++) {
      const bit = (bits >>> i) & 1;
      const a = Math.floor(i / 3);
      const b = size - 11 + (i % 3);
      setFunc(a, b, bit);
      setFunc(b, a, bit);
    }
  }
  return { size, mods, func };
}

function placeData(size, mods, func, codewords) {
  let bitIdx = 0;
  const totalBits = codewords.length * 8;
  let up = true;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < size; step++) {
      const r = up ? size - 1 - step : step;
      for (let dx = 0; dx < 2; dx++) {
        const c = right - dx;
        if (func[r][c]) continue;
        let bit = 0;
        if (bitIdx < totalBits) {
          bit = (codewords[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1;
          bitIdx++;
        }
        mods[r][c] = bit;
      }
    }
    up = !up;
  }
}

function formatBitsL(mask) {
  const data = (0b01 << 3) | mask; // EC Level L = 01
  let rem = data << 10;
  for (let i = 14; i >= 10; i--) {
    if ((rem >>> i) & 1) rem ^= 0x537 << (i - 10);
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function applyMaskAndFormat(size, baseMods, func, mask) {
  const mods = baseMods.map(row => new Uint8Array(row));
  const invert = (r, c) => {
    switch (mask) {
      case 0: return (r + c) % 2 === 0;
      case 1: return r % 2 === 0;
      case 2: return c % 3 === 0;
      case 3: return (r + c) % 3 === 0;
      case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
      case 5: return ((r * c) % 2 + (r * c) % 3) === 0;
      case 6: return (((r * c) % 2 + (r * c) % 3) % 2) === 0;
      default: return (((r + c) % 2 + (r * c) % 3) % 2) === 0;
    }
  };
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (!func[r][c] && invert(r, c)) mods[r][c] ^= 1;
    }
  }
  const bits = formatBitsL(mask);
  for (let i = 0; i <= 5; i++) mods[8][i] = (bits >>> (14 - i)) & 1;
  mods[8][7] = (bits >>> 8) & 1;
  mods[8][8] = (bits >>> 7) & 1;
  mods[7][8] = (bits >>> 6) & 1;
  for (let i = 0; i <= 5; i++) mods[5 - i][8] = (bits >>> (5 - i)) & 1;
  for (let i = 0; i < 8; i++) mods[8][size - 1 - i] = (bits >>> i) & 1;
  for (let i = 0; i < 7; i++) mods[size - 7 + i][8] = (bits >>> (8 + i)) & 1;
  return mods;
}

function penaltyScore(size, mods) {
  let score = 0;
  for (let r = 0; r < size; r++) {
    let run = 1;
    for (let c = 1; c < size; c++) {
      if (mods[r][c] === mods[r][c - 1]) {
        run++;
        if (run === 5) score += 3;
        else if (run > 5) score += 1;
      } else run = 1;
    }
  }
  for (let c = 0; c < size; c++) {
    let run = 1;
    for (let r = 1; r < size; r++) {
      if (mods[r][c] === mods[r - 1][c]) {
        run++;
        if (run === 5) score += 3;
        else if (run > 5) score += 1;
      } else run = 1;
    }
  }
  for (let r = 0; r < size - 1; r++) {
    for (let c = 0; c < size - 1; c++) {
      const v = mods[r][c];
      if (v === mods[r][c + 1] && v === mods[r + 1][c] && v === mods[r + 1][c + 1]) score += 3;
    }
  }
  let dark = 0;
  for (let i = 0; i < size; i++) {
    let row = 0;
    let column = 0;
    for (let j = 0; j < size; j++) {
      dark += Number(mods[i][j]);
      row = ((row << 1) | Number(mods[i][j])) & 0x7ff;
      column = ((column << 1) | Number(mods[j][i])) & 0x7ff;
      if (j < 10) continue;
      for (const bits of [row, column]) {
        if (bits === 0b00001011101 || bits === 0b10111010000) score += 40;
      }
    }
  }
  const area = size * size;
  return score + 10 * Math.floor(Math.abs(20 * dark - 10 * area) / area);
}

export function generateQrMatrix(text) {
  const bytes = Buffer.from(String(text ?? ''), 'utf8');
  if (!bytes.length) throw new Error('QR 内容不能为空');
  const version = selectVersion(bytes.length);
  const codewords = encodeData(bytes, version);
  const { size, mods, func } = buildTemplate(version);
  placeData(size, mods, func, codewords);
  let best = null;
  let bestScore = Infinity;
  for (let mask = 0; mask < 8; mask++) {
    const candidate = applyMaskAndFormat(size, mods, func, mask);
    const sc = penaltyScore(size, candidate);
    if (sc < bestScore) {
      bestScore = sc;
      best = candidate;
    }
  }
  return { version, size, modules: best };
}

export function generateQrSvgDataUri(text, { margin = 4, scale = 5 } = {}) {
  const { size, modules } = generateQrMatrix(text);
  const dim = (size + margin * 2) * scale;
  const paths = [];
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (modules[r][c]) {
        paths.push(`M${(c + margin) * scale},${(r + margin) * scale}h${scale}v${scale}h-${scale}z`);
      }
    }
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${dim} ${dim}" width="${dim}" height="${dim}" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="#ffffff"/><path d="${paths.join('')}" fill="#1a1625"/></svg>`;
  return `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`;
}

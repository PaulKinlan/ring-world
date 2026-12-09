// Deterministic BC4/BC5 block encoder, decoder, and mipmap chain generator for
// Arcward's hybrid surface library (docs/tasks/assets-surface-library.md).
//
// Produces standard hardware BC5 (`VK_FORMAT_BC5_UNORM_BLOCK` / WebGPU `bc5-rg-unorm`)
// blocks with optional rate-distortion conditioning so KTX2 ZLIB supercompression stays
// well within the 1K (< 12 MB) and 2K (< 40 MB) library download budgets while preserving
// crisp micro-topography and exact 3D-renormalized tangent-space normal mipmaps.

export interface Bc4RdoOptions {
  /** Collapse 4x4 blocks whose max - min <= flatEps to constant endpoints (zero selectors). */
  flatEps: number;
  /** Endpoint quantization step for flat/binary/quad modes (1 = none, 4/8 = RDO). */
  endStep: number;
  /** Max RMSE (/255) allowed for 2x2 binary (2-level) selector mode (0 = disable). */
  binRmse: number;
  /** Max RMSE (/255) allowed for 2x2 quad (4-level) selector mode (0 = disable). */
  quadRmse: number;
  /** Max RMSE (/255) allowed for full 4x4 per-pixel 2-level ({0,1}) selector mode (0 = disable). */
  pixBinRmse: number;
  /** Endpoint quantization step for full 4x4 high-contrast blocks (1..4). */
  fullEndStep: number;
}

/** High-fidelity RDO preset for height and roughness maps (~38-45 dB PSNR). */
export const BC4_HR_RDO: Bc4RdoOptions = {
  flatEps: 6,
  endStep: 4,
  binRmse: 6,
  quadRmse: 8,
  pixBinRmse: 12,
  fullEndStep: 2,
};

/** Balanced RDO preset for 2-channel tangent-space normal maps (~28-37 dB PSNR, sharp cracks crisp). */
export const BC4_NORMAL_RDO: Bc4RdoOptions = {
  flatEps: 8,
  endStep: 6,
  binRmse: 9,
  quadRmse: 12,
  pixBinRmse: 18,
  fullEndStep: 4,
};

/** Lossless-reference (unconditioned) BC4 options for tests and tiny mips. */
export const BC4_EXACT: Bc4RdoOptions = {
  flatEps: 0,
  endStep: 1,
  binRmse: 0,
  quadRmse: 0,
  pixBinRmse: 0,
  fullEndStep: 1,
};

export interface EncodedBc5Mip {
  width: number;
  height: number;
  bytes: Uint8Array;
  psnrR: number;
  psnrG: number;
}

// BC4 8-entry interpolation palette ordering when e0 > e1:
//   index 0 = e0 (7/7), index 1 = e1 (0/7),
//   indices 2..7 = (6/7, 5/7, 4/7, 3/7, 2/7, 1/7).
// Evenly spaced 4-level subset (0/7, 2/7, 5/7, 7/7):
const QUAD4_IDX = [1, 6, 3, 0] as const;
// Binary 2-level subset (0/7, 7/7):
const BIN2_IDX = [1, 0] as const;

/** Upper dimension bound (64K) preventing signed 32-bit shift overflow and runaway buffers. */
const MAX_BC5_DIM = 65_536;

function sanitizeRdoOptions(opts: Bc4RdoOptions | null | undefined): Bc4RdoOptions {
  if (!opts || typeof opts !== 'object') return BC4_EXACT;
  const nonNeg = (v: number): number => (Number.isFinite(v) && v >= 0 ? v : 0);
  const stepVal = (v: number): number => (Number.isFinite(v) && v >= 1 ? Math.min(255, v) : 1);
  return {
    flatEps: nonNeg(opts.flatEps),
    endStep: stepVal(opts.endStep),
    binRmse: nonNeg(opts.binRmse),
    quadRmse: nonNeg(opts.quadRmse),
    pixBinRmse: nonNeg(opts.pixBinRmse),
    fullEndStep: stepVal(opts.fullEndStep),
  };
}

function assertPositiveDim(label: string, width: number, height: number): void {
  if (
    !Number.isSafeInteger(width) ||
    width < 1 ||
    width > MAX_BC5_DIM ||
    !Number.isSafeInteger(height) ||
    height < 1 ||
    height > MAX_BC5_DIM
  ) {
    throw new RangeError(`${label}: invalid dimensions ${width}x${height}`);
  }
}

function assertPow2Size(label: string, size: number): void {
  if (!Number.isSafeInteger(size) || size < 1 || size > MAX_BC5_DIM || (size & (size - 1)) !== 0) {
    throw new RangeError(`${label}: size (${size}) must be a power of two in [1, ${MAX_BC5_DIM}]`);
  }
}

function quantizeEndpoint(v: number, step: number): number {
  if (!Number.isFinite(v)) return 0;
  if (!Number.isFinite(step) || step <= 1) return Math.max(0, Math.min(255, Math.round(v)));
  return Math.max(0, Math.min(255, Math.round(v / step) * step));
}

function writeSelectors(out: Uint8Array, off: number, idx16: Uint8Array): void {
  let lo = 0;
  let hi = 0;
  for (let p = 0; p < 16; p++) {
    const bitPos = p * 3;
    const idx = idx16[p] ?? 0;
    if (bitPos < 24) {
      lo |= idx << bitPos;
    } else {
      hi |= idx << (bitPos - 24);
    }
  }
  out[off + 2] = lo & 0xff;
  out[off + 3] = (lo >>> 8) & 0xff;
  out[off + 4] = (lo >>> 16) & 0xff;
  out[off + 5] = hi & 0xff;
  out[off + 6] = (hi >>> 8) & 0xff;
  out[off + 7] = (hi >>> 16) & 0xff;
}

/** Decode a single 8-byte BC4 UNORM block into 16 uint8 pixel values (row-major 4x4). */
export function decodeBc4Block(src: Uint8Array, off: number, dst: Uint8Array): void {
  if (!(src instanceof Uint8Array) || !(dst instanceof Uint8Array)) {
    throw new TypeError('decodeBc4Block: expected Uint8Array buffers');
  }
  if (!Number.isSafeInteger(off) || off < 0 || off + 8 > src.byteLength) {
    throw new RangeError(`decodeBc4Block: block offset ${off} out of bounds (${src.byteLength})`);
  }
  if (dst.byteLength < 16) {
    throw new RangeError(`decodeBc4Block: dst needs >= 16 bytes, got ${dst.byteLength}`);
  }
  const e0 = src[off] ?? 0;
  const e1 = src[off + 1] ?? 0;
  const palette = new Uint8Array(8);
  palette[0] = e0;
  palette[1] = e1;
  if (e0 > e1) {
    for (let j = 1; j <= 6; j++) {
      palette[j + 1] = Math.floor(((7 - j) * e0 + j * e1 + 3) / 7);
    }
  } else {
    for (let j = 1; j <= 4; j++) {
      palette[j + 1] = Math.floor(((5 - j) * e0 + j * e1 + 2) / 5);
    }
    palette[6] = 0;
    palette[7] = 255;
  }
  const lo = (src[off + 2] ?? 0) | ((src[off + 3] ?? 0) << 8) | ((src[off + 4] ?? 0) << 16);
  const hi = (src[off + 5] ?? 0) | ((src[off + 6] ?? 0) << 8) | ((src[off + 7] ?? 0) << 16);
  for (let p = 0; p < 16; p++) {
    const bitPos = p * 3;
    const idx = bitPos < 24 ? (lo >>> bitPos) & 7 : (hi >>> (bitPos - 24)) & 7;
    dst[p] = palette[idx] ?? 0;
  }
}

/** Encode a single 4x4 uint8 block into 8 BC4 bytes and return block sum of squared errors. */
export function encodeBc4Block(
  px16: Uint8Array,
  out: Uint8Array,
  off: number,
  opts: Bc4RdoOptions,
): number {
  if (!(px16 instanceof Uint8Array) || !(out instanceof Uint8Array)) {
    throw new TypeError('encodeBc4Block: expected Uint8Array buffers');
  }
  if (px16.byteLength < 16) {
    throw new RangeError(`encodeBc4Block: px16 needs >= 16 bytes, got ${px16.byteLength}`);
  }
  if (!Number.isSafeInteger(off) || off < 0 || off + 8 > out.byteLength) {
    throw new RangeError(`encodeBc4Block: block offset ${off} out of bounds (${out.byteLength})`);
  }
  const safeOpts = sanitizeRdoOptions(opts);
  let minV = 255;
  let maxV = 0;
  let sum = 0;
  for (let p = 0; p < 16; p++) {
    const v = px16[p] ?? 0;
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
    sum += v;
  }

  // 1. Flat block collapse.
  if (maxV - minV <= safeOpts.flatEps) {
    const qm = quantizeEndpoint(sum / 16, safeOpts.endStep);
    out[off] = qm;
    out[off + 1] = qm;
    out[off + 2] = 0;
    out[off + 3] = 0;
    out[off + 4] = 0;
    out[off + 5] = 0;
    out[off + 6] = 0;
    out[off + 7] = 0;
    let sse = 0;
    for (let p = 0; p < 16; p++) {
      const d = (px16[p] ?? 0) - qm;
      sse += d * d;
    }
    return sse;
  }

  const idx16 = new Uint8Array(16);

  // 2. 2x2 binary (14 patterns) and 2x2 quad (256 patterns) RDO modes.
  if (safeOpts.binRmse > 0 || safeOpts.quadRmse > 0) {
    const q0 = ((px16[0] ?? 0) + (px16[1] ?? 0) + (px16[4] ?? 0) + (px16[5] ?? 0)) * 0.25;
    const q1 = ((px16[2] ?? 0) + (px16[3] ?? 0) + (px16[6] ?? 0) + (px16[7] ?? 0)) * 0.25;
    const q2 = ((px16[8] ?? 0) + (px16[9] ?? 0) + (px16[12] ?? 0) + (px16[13] ?? 0)) * 0.25;
    const q3 = ((px16[10] ?? 0) + (px16[11] ?? 0) + (px16[14] ?? 0) + (px16[15] ?? 0)) * 0.25;
    const qm = [q0, q1, q2, q3] as const;

    if (safeOpts.binRmse > 0) {
      const qMean = (q0 + q1 + q2 + q3) * 0.25;
      let loSum = 0;
      let loCnt = 0;
      let hiSum = 0;
      let hiCnt = 0;
      const pick = [0, 0, 0, 0];
      for (let q = 0; q < 4; q++) {
        const val = qm[q] ?? 0;
        if (val >= qMean) {
          pick[q] = 1;
          hiSum += val;
          hiCnt++;
        } else {
          pick[q] = 0;
          loSum += val;
          loCnt++;
        }
      }
      if (loCnt > 0 && hiCnt > 0) {
        let be0 = quantizeEndpoint(hiSum / hiCnt, safeOpts.endStep);
        let be1 = quantizeEndpoint(loSum / loCnt, safeOpts.endStep);
        const step = Math.max(1, safeOpts.endStep);
        if (be0 <= be1) {
          if (be1 + step <= 255) be0 = be1 + step;
          else {
            be0 = 255;
            be1 = Math.max(0, 255 - step);
          }
        }
        let bSse = 0;
        for (let py = 0; py < 4; py++) {
          for (let px = 0; px < 4; px++) {
            const qi = (py >> 1) * 2 + (px >> 1);
            const pred = pick[qi] === 1 ? be0 : be1;
            const d = (px16[py * 4 + px] ?? 0) - pred;
            bSse += d * d;
          }
        }
        if (bSse <= safeOpts.binRmse * safeOpts.binRmse * 16) {
          out[off] = be0;
          out[off + 1] = be1;
          for (let py = 0; py < 4; py++) {
            for (let px = 0; px < 4; px++) {
              const qi = (py >> 1) * 2 + (px >> 1);
              idx16[py * 4 + px] = BIN2_IDX[pick[qi] ?? 0] ?? 0;
            }
          }
          writeSelectors(out, off, idx16);
          return bSse;
        }
      }
    }

    if (safeOpts.quadRmse > 0) {
      let qe0 = quantizeEndpoint(Math.max(q0, q1, q2, q3), safeOpts.endStep);
      let qe1 = quantizeEndpoint(Math.min(q0, q1, q2, q3), safeOpts.endStep);
      const step = Math.max(1, safeOpts.endStep);
      if (qe0 <= qe1) {
        if (qe1 + step <= 255) qe0 = qe1 + step;
        else {
          qe0 = 255;
          qe1 = Math.max(0, 255 - step);
        }
      }
      const qVals = [
        qe1,
        Math.floor((2 * qe0 + 5 * qe1 + 3) / 7),
        Math.floor((5 * qe0 + 2 * qe1 + 3) / 7),
        qe0,
      ] as const;
      const pick = [0, 0, 0, 0];
      for (let q = 0; q < 4; q++) {
        const val = qm[q] ?? 0;
        let best = 0;
        let bestD = 999;
        for (let k = 0; k < 4; k++) {
          const d = Math.abs(val - (qVals[k] ?? 0));
          if (d < bestD) {
            bestD = d;
            best = k;
          }
        }
        pick[q] = best;
      }
      let qSse = 0;
      for (let py = 0; py < 4; py++) {
        for (let px = 0; px < 4; px++) {
          const qi = (py >> 1) * 2 + (px >> 1);
          const d = (px16[py * 4 + px] ?? 0) - (qVals[pick[qi] ?? 0] ?? 0);
          qSse += d * d;
        }
      }
      if (qSse <= safeOpts.quadRmse * safeOpts.quadRmse * 16) {
        out[off] = qe0;
        out[off + 1] = qe1;
        for (let py = 0; py < 4; py++) {
          for (let px = 0; px < 4; px++) {
            const qi = (py >> 1) * 2 + (px >> 1);
            idx16[py * 4 + px] = QUAD4_IDX[pick[qi] ?? 0] ?? 0;
          }
        }
        writeSelectors(out, off, idx16);
        return qSse;
      }
    }
  }

  // 3. Full-resolution 4x4 per-pixel 2-level ({0, 1} selector) mode: preserves 1-texel edges
  // while setting 32 of 48 selector bits to 0 so ZLIB compresses 2.5-3x better than 8-level noise.
  if (safeOpts.pixBinRmse > 0) {
    const mean = sum / 16;
    let loSum = 0;
    let loCnt = 0;
    let hiSum = 0;
    let hiCnt = 0;
    for (let p = 0; p < 16; p++) {
      const v = px16[p] ?? 0;
      if (v >= mean) {
        hiSum += v;
        hiCnt++;
      } else {
        loSum += v;
        loCnt++;
      }
    }
    if (loCnt > 0 && hiCnt > 0) {
      let pe0 = quantizeEndpoint(hiSum / hiCnt, safeOpts.endStep);
      let pe1 = quantizeEndpoint(loSum / loCnt, safeOpts.endStep);
      const step = Math.max(1, safeOpts.endStep);
      if (pe0 <= pe1) {
        if (pe1 + step <= 255) pe0 = pe1 + step;
        else {
          pe0 = 255;
          pe1 = Math.max(0, 255 - step);
        }
      }
      let pSse = 0;
      for (let p = 0; p < 16; p++) {
        const v = px16[p] ?? 0;
        const dHi = Math.abs(v - pe0);
        const dLo = Math.abs(v - pe1);
        if (dHi <= dLo) {
          idx16[p] = 0;
          pSse += dHi * dHi;
        } else {
          idx16[p] = 1;
          pSse += dLo * dLo;
        }
      }
      if (pSse <= safeOpts.pixBinRmse * safeOpts.pixBinRmse * 16) {
        out[off] = pe0;
        out[off + 1] = pe1;
        writeSelectors(out, off, idx16);
        return pSse;
      }
    }
  }

  // 4. Full-resolution 4x4 8-level BC4 block for extreme-contrast cracks and edges.
  let e0 = quantizeEndpoint(maxV, safeOpts.fullEndStep);
  let e1 = quantizeEndpoint(minV, safeOpts.fullEndStep);
  if (e0 <= e1) {
    if (e1 < 255) e0 = e1 + 1;
    else {
      e0 = 255;
      e1 = 254;
    }
  }
  out[off] = e0;
  out[off + 1] = e1;
  const palette = new Uint8Array(8);
  palette[0] = e0;
  palette[1] = e1;
  for (let j = 1; j <= 6; j++) {
    palette[j + 1] = Math.floor(((7 - j) * e0 + j * e1 + 3) / 7);
  }
  let sse = 0;
  for (let p = 0; p < 16; p++) {
    const v = px16[p] ?? 0;
    let bestJ = 0;
    let bestD = 999;
    for (let j = 0; j < 8; j++) {
      const d = Math.abs(v - (palette[j] ?? 0));
      if (d < bestD) {
        bestD = d;
        bestJ = j;
      }
    }
    idx16[p] = bestJ;
    sse += bestD * bestD;
  }
  writeSelectors(out, off, idx16);
  return sse;
}

/** Encode a two-channel uint8 image `(planeR, planeG)` into interleaved 16-byte BC5 blocks. */
export function encodeBc5Mip(
  planeR: Uint8Array,
  planeG: Uint8Array,
  width: number,
  height: number,
  opts: Bc4RdoOptions,
): EncodedBc5Mip {
  if (!(planeR instanceof Uint8Array) || !(planeG instanceof Uint8Array)) {
    throw new TypeError('encodeBc5Mip: expected Uint8Array planes');
  }
  assertPositiveDim('encodeBc5Mip', width, height);
  const pixelTotal = width * height;
  if (planeR.byteLength < pixelTotal || planeG.byteLength < pixelTotal) {
    throw new RangeError(
      `encodeBc5Mip: planes need >= ${pixelTotal} bytes, got (${planeR.byteLength}, ${planeG.byteLength})`,
    );
  }
  const bw = Math.max(1, (width + 3) >> 2);
  const bh = Math.max(1, (height + 3) >> 2);
  const bytes = new Uint8Array(bw * bh * 16);
  const blkR = new Uint8Array(16);
  const blkG = new Uint8Array(16);
  // Keep very small mips exact so far-distance averages remain unquantized.
  const effOpts = width <= 32 || height <= 32 ? BC4_EXACT : sanitizeRdoOptions(opts);
  let sseR = 0;
  let sseG = 0;
  let blockIdx = 0;

  for (let by = 0; by < bh; by++) {
    for (let bx = 0; bx < bw; bx++) {
      for (let py = 0; py < 4; py++) {
        const sy = Math.min(height - 1, by * 4 + py);
        for (let px = 0; px < 4; px++) {
          const sx = Math.min(width - 1, bx * 4 + px);
          const si = sy * width + sx;
          const di = py * 4 + px;
          blkR[di] = planeR[si] ?? 0;
          blkG[di] = planeG[si] ?? 0;
        }
      }
      const off = blockIdx * 16;
      sseR += encodeBc4Block(blkR, bytes, off, effOpts);
      sseG += encodeBc4Block(blkG, bytes, off + 8, effOpts);
      blockIdx++;
    }
  }

  const pixelCount = Math.max(1, bw * bh * 16);
  const rmseR = Math.sqrt(sseR / pixelCount);
  const rmseG = Math.sqrt(sseG / pixelCount);
  const psnrR = rmseR > 0 ? 20 * Math.log10(255 / rmseR) : 99.9;
  const psnrG = rmseG > 0 ? 20 * Math.log10(255 / rmseG) : 99.9;
  return { width, height, bytes, psnrR, psnrG };
}

/** Decode a BC5 mip buffer back into `(planeR, planeG)` uint8 planes of `width x height`. */
export function decodeBc5Mip(
  bytes: Uint8Array,
  width: number,
  height: number,
): { r: Uint8Array; g: Uint8Array } {
  if (!(bytes instanceof Uint8Array)) {
    throw new TypeError('decodeBc5Mip: expected Uint8Array');
  }
  assertPositiveDim('decodeBc5Mip', width, height);
  const bw = Math.max(1, (width + 3) >> 2);
  const bh = Math.max(1, (height + 3) >> 2);
  const expectedBytes = bw * bh * 16;
  if (bytes.byteLength < expectedBytes) {
    throw new RangeError(
      `decodeBc5Mip: buffer needs >= ${expectedBytes} bytes, got ${bytes.byteLength}`,
    );
  }
  const r = new Uint8Array(width * height);
  const g = new Uint8Array(width * height);
  const blkR = new Uint8Array(16);
  const blkG = new Uint8Array(16);
  let blockIdx = 0;

  for (let by = 0; by < bh; by++) {
    for (let bx = 0; bx < bw; bx++) {
      const off = blockIdx * 16;
      decodeBc4Block(bytes, off, blkR);
      decodeBc4Block(bytes, off + 8, blkG);
      for (let py = 0; py < 4; py++) {
        const sy = by * 4 + py;
        if (sy >= height) continue;
        for (let px = 0; px < 4; px++) {
          const sx = bx * 4 + px;
          if (sx >= width) continue;
          const di = sy * width + sx;
          const bi = py * 4 + px;
          r[di] = blkR[bi] ?? 0;
          g[di] = blkG[bi] ?? 0;
        }
      }
      blockIdx++;
    }
  }
  return { r, g };
}

/** Compute the full mip chain for a linear scalar channel (2x2 box average with wrap). */
export function generateScalarMipChain(
  base: Uint8Array,
  size: number,
): { width: number; height: number; data: Uint8Array }[] {
  if (!(base instanceof Uint8Array)) {
    throw new TypeError('generateScalarMipChain: expected Uint8Array');
  }
  assertPow2Size('generateScalarMipChain', size);
  if (base.byteLength < size * size) {
    throw new RangeError(
      `generateScalarMipChain: base needs >= ${size * size} bytes, got ${base.byteLength}`,
    );
  }
  const mips: { width: number; height: number; data: Uint8Array }[] = [
    { width: size, height: size, data: base },
  ];
  let w = size;
  let prev = base;
  while (w > 1) {
    const nw = w >> 1;
    const next = new Uint8Array(nw * nw);
    for (let y = 0; y < nw; y++) {
      const y0 = y * 2;
      const y1 = y0 + 1;
      for (let x = 0; x < nw; x++) {
        const x0 = x * 2;
        const x1 = x0 + 1;
        const sum =
          (prev[y0 * w + x0] ?? 0) +
          (prev[y0 * w + x1] ?? 0) +
          (prev[y1 * w + x0] ?? 0) +
          (prev[y1 * w + x1] ?? 0);
        next[y * nw + x] = (sum + 2) >> 2;
      }
    }
    mips.push({ width: nw, height: nw, data: next });
    w = nw;
    prev = next;
  }
  return mips;
}

/**
 * Reconstruct the positive Z component of a tangent-space normal encoded in `(nx, ny)` bytes
 * (`[0..255]` mapped to `[-1..1]`), returning `[0..255]` mapped from `[0..1] -> [128..255]`.
 */
export function reconstructNormalZByte(nxByte: number, nyByte: number): number {
  if (!Number.isFinite(nxByte) || !Number.isFinite(nyByte)) return 255;
  const nx = (nxByte / 255) * 2 - 1;
  const ny = (nyByte / 255) * 2 - 1;
  const nz = Math.sqrt(Math.max(0, 1 - nx * nx - ny * ny));
  return Math.max(128, Math.min(255, Math.round((nz * 0.5 + 0.5) * 255)));
}

/**
 * Compute the full mip chain for a 2-channel OpenGL tangent-space normal map by averaging
 * reconstructed 3D unit vectors `(nx, ny, nz)` and renormalizing each mip level to unit length.
 */
export function generateNormalMipChain(
  baseNx: Uint8Array,
  baseNy: Uint8Array,
  size: number,
): { width: number; height: number; nx: Uint8Array; ny: Uint8Array }[] {
  if (!(baseNx instanceof Uint8Array) || !(baseNy instanceof Uint8Array)) {
    throw new TypeError('generateNormalMipChain: expected Uint8Array planes');
  }
  assertPow2Size('generateNormalMipChain', size);
  const expected = size * size;
  if (baseNx.byteLength < expected || baseNy.byteLength < expected) {
    throw new RangeError(
      `generateNormalMipChain: planes need >= ${expected} bytes, got (${baseNx.byteLength}, ${baseNy.byteLength})`,
    );
  }
  const mips: { width: number; height: number; nx: Uint8Array; ny: Uint8Array }[] = [
    { width: size, height: size, nx: baseNx, ny: baseNy },
  ];
  let w = size;
  let prevX = baseNx;
  let prevY = baseNy;
  while (w > 1) {
    const nw = w >> 1;
    const nextX = new Uint8Array(nw * nw);
    const nextY = new Uint8Array(nw * nw);
    for (let y = 0; y < nw; y++) {
      const y0 = y * 2;
      const y1 = y0 + 1;
      for (let x = 0; x < nw; x++) {
        const x0 = x * 2;
        const x1 = x0 + 1;
        const idxs = [y0 * w + x0, y0 * w + x1, y1 * w + x0, y1 * w + x1] as const;
        let sx = 0;
        let sy = 0;
        let sz = 0;
        for (const idx of idxs) {
          const vx = ((prevX[idx] ?? 128) / 255) * 2 - 1;
          const vy = ((prevY[idx] ?? 128) / 255) * 2 - 1;
          const vz = Math.sqrt(Math.max(0, 1 - vx * vx - vy * vy));
          sx += vx;
          sy += vy;
          sz += vz;
        }
        const len = Math.hypot(sx, sy, sz);
        const nx = len > 1e-6 ? sx / len : 0;
        const ny = len > 1e-6 ? sy / len : 0;
        nextX[y * nw + x] = Math.max(0, Math.min(255, Math.round((nx * 0.5 + 0.5) * 255)));
        nextY[y * nw + x] = Math.max(0, Math.min(255, Math.round((ny * 0.5 + 0.5) * 255)));
      }
    }
    mips.push({ width: nw, height: nw, nx: nextX, ny: nextY });
    w = nw;
    prevX = nextX;
    prevY = nextY;
  }
  return mips;
}

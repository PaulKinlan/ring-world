// Self-contained height-to-PBR, toroidal seam repair, BC5 4-tier RDO, ZLIB KTX2,
// and RGB8 PNG codecs for Arcward's offline fauna skin packer (Node built-ins only).
import { deflateSync } from 'node:zlib';

export interface FaunaSkinSeamlessMetrics {
  readonly seamRatioH: number;
  readonly seamRatioV: number;
  readonly crossEnergyRatio: number;
  readonly tiltMagnitude: number;
  readonly passed: boolean;
}

export interface Bc4RdoConfig {
  readonly flatEps: number;
  readonly endStep: number;
  readonly binRmse: number;
  readonly quadRmse: number;
  readonly pixBinRmse: number;
  readonly fullEndStep: number;
}

export const FAUNA_SEAM_RATIO_MAX = 1.35;
export const FAUNA_TILT_MAX = 0.04;

export const FAUNA_NORMAL_RDO: Bc4RdoConfig = {
  flatEps: 9,
  endStep: 6,
  binRmse: 10,
  quadRmse: 13,
  pixBinRmse: 20,
  fullEndStep: 4,
};
export const FAUNA_MR_RDO: Bc4RdoConfig = {
  flatEps: 10,
  endStep: 8,
  binRmse: 11,
  quadRmse: 14,
  pixBinRmse: 19,
  fullEndStep: 3,
};
export const FAUNA_EXACT_RDO: Bc4RdoConfig = {
  flatEps: 0,
  endStep: 1,
  binRmse: 0,
  quadRmse: 0,
  pixBinRmse: 0,
  fullEndStep: 1,
};

const SRGB_LUT = Float32Array.from({ length: 256 }, (_, i) =>
  i / 255 <= 0.04045 ? i / 255 / 12.92 : ((i / 255 + 0.055) / 1.055) ** 2.4,
);
const KTX2_MAGIC = new Uint8Array([
  0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a,
]);
const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

export const round4 = (v: number): number => Math.round(v * 10_000) / 10_000 || 0;

export function rgb24ToLinearLuma(rgb24: Uint8Array, size: number): Float32Array {
  const n = size * size;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const o = i * 3;
    out[i] =
      0.2126 * (SRGB_LUT[rgb24[o] ?? 0] ?? 0) +
      0.7152 * (SRGB_LUT[rgb24[o + 1] ?? 0] ?? 0) +
      0.0722 * (SRGB_LUT[rgb24[o + 2] ?? 0] ?? 0);
  }
  return out;
}

export function boxDownsampleFloat(src: Float32Array, from: number, to: number): Float32Array {
  let cur = src;
  let n = from;
  while (n > to) {
    const h = n >> 1;
    const nxt = new Float32Array(h * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < h; x++) {
        const i = y * 2 * n + x * 2;
        nxt[y * h + x] =
          0.25 * ((cur[i] ?? 0) + (cur[i + 1] ?? 0) + (cur[i + n] ?? 0) + (cur[i + n + 1] ?? 0));
      }
    }
    cur = nxt;
    n = h;
  }
  return cur;
}

export function toroidalGaussianBlur(src: Float32Array, size: number, sigma: number): Float32Array {
  const r = Math.max(
    1,
    Math.min((size >> 1) - 1, Math.round(Math.hypot(2 * sigma, 1) * 0.5 - 0.5)),
  );
  const invW = 1 / (2 * r + 1);
  const mask = size - 1;
  const cur = new Float32Array(src);
  const tmp = new Float32Array(size * size);
  const pass = (a: Float32Array, b: Float32Array, vert: boolean): void => {
    for (let i = 0; i < size; i++) {
      let sum = 0;
      for (let k = -r; k <= r; k++)
        sum += a[vert ? (k & mask) * size + i : i * size + (k & mask)] ?? 0;
      for (let j = 0; j < size; j++) {
        b[vert ? j * size + i : i * size + j] = sum * invW;
        const hi = a[vert ? ((j + r + 1) & mask) * size + i : i * size + ((j + r + 1) & mask)] ?? 0;
        const lo = a[vert ? ((j - r) & mask) * size + i : i * size + ((j - r) & mask)] ?? 0;
        sum += hi - lo;
      }
    }
  };
  for (let p = 0; p < 3; p++) {
    pass(cur, tmp, false);
    pass(tmp, cur, true);
  }
  return cur;
}

export function measureSkinSeamless(plane: Float32Array, size: number): FaunaSkinSeamlessMetrics {
  let [wH, iH, wV, iV, u2, su, sv] = [0, 0, 0, 0, 0, 0, 0];
  for (let y = 0; y < size; y++) {
    const [row, fy] = [y * size, (y + 0.5) / size - 0.5];
    u2 += fy * fy;
    wH += ((plane[row] ?? 0) - (plane[row + size - 1] ?? 0)) ** 2;
    wV += ((plane[y] ?? 0) - (plane[(size - 1) * size + y] ?? 0)) ** 2;
    let rs = 0;
    for (let x = 0; x < size; x++) {
      const v = plane[row + x] ?? 0;
      su += ((x + 0.5) / size - 0.5) * v;
      rs += v;
      if (x < size - 1) {
        iH += ((plane[row + x + 1] ?? 0) - v) ** 2;
        iV += ((plane[(x + 1) * size + y] ?? 0) - (plane[x * size + y] ?? 0)) ** 2;
      }
    }
    sv += fy * rs;
  }
  const norm = size * (size - 1);
  const [intH, intV] = [Math.max(Math.sqrt(iH / norm), 1e-4), Math.max(Math.sqrt(iV / norm), 1e-4)];
  const [seamRatioH, seamRatioV] = [
    round4(Math.sqrt(wH / size) / intH),
    round4(Math.sqrt(wV / size) / intV),
  ];
  const tiltMagnitude = u2 > 0 ? round4(Math.hypot(su / (size * u2), sv / (size * u2))) : 0;
  const half = size >> 1;
  let [cH, cV] = [0, 0];
  for (let i = 0; i < size; i++) {
    cH += ((plane[i * size + half] ?? 0) - (plane[i * size + half - 1] ?? 0)) ** 2;
    cV += ((plane[half * size + i] ?? 0) - (plane[(half - 1) * size + i] ?? 0)) ** 2;
  }
  const crossEnergyRatio = round4(
    Math.max(Math.sqrt(cH / size) / intH, Math.sqrt(cV / size) / intV),
  );
  return {
    seamRatioH,
    seamRatioV,
    crossEnergyRatio,
    tiltMagnitude,
    passed:
      seamRatioH <= FAUNA_SEAM_RATIO_MAX &&
      seamRatioV <= FAUNA_SEAM_RATIO_MAX &&
      tiltMagnitude <= FAUNA_TILT_MAX,
  };
}

function repairAxis(src: Float32Array, size: number, horiz: boolean): Float32Array {
  const mask = size - 1;
  let [bestS, bestSq] = [size >> 1, Number.POSITIVE_INFINITY];
  for (let s = Math.max(1, (size * 3) >> 3); s <= Math.min(size - 1, (size * 5) >> 3); s++) {
    let sq = 0;
    for (let i = 0; i < size; i++) {
      const d =
        (src[horiz ? i * size + s : s * size + i] ?? 0) -
        (src[horiz ? i * size + s - 1 : (s - 1) * size + i] ?? 0);
      sq += d * d;
    }
    if (sq < bestSq) [bestSq, bestS] = [sq, s];
  }
  const rc = (c: number, hb: number): number => {
    const d = Math.abs((c + 0.5) / size - 0.5);
    return d <= 0.25 - hb
      ? 1
      : d >= 0.25 + hb
        ? 0
        : 0.5 + 0.5 * Math.cos((Math.PI * (d - 0.25 + hb)) / (2 * hb));
  };
  const low = toroidalGaussianBlur(src, size, Math.max(2, size / 32));
  const wHi = Float32Array.from({ length: size }, (_, i) => rc(i, 0.07));
  const wLo = Float32Array.from({ length: size }, (_, i) => rc(i, 0.11));
  const out = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const iA = y * size + x;
      const iB = horiz ? y * size + ((x + bestS) & mask) : ((y + bestS) & mask) * size + x;
      const [wl, wh, la, lb] = [
        (horiz ? wLo[x] : wLo[y]) ?? 0,
        (horiz ? wHi[x] : wHi[y]) ?? 0,
        low[iA] ?? 0,
        low[iB] ?? 0,
      ];
      out[iA] =
        wl * la + (1 - wl) * lb + wh * ((src[iA] ?? 0) - la) + (1 - wh) * ((src[iB] ?? 0) - lb);
    }
  }
  return out;
}

export function repairSkinSeam(plane: Float32Array, size: number): Float32Array {
  return repairAxis(repairAxis(plane, size, true), size, false);
}

export function scharrGrad(h: Float32Array, size: number): [Float32Array, Float32Array] {
  const [m, gx, gy] = [size - 1, new Float32Array(size * size), new Float32Array(size * size)];
  for (let y = 0; y < size; y++) {
    const [ym, y0, yp] = [((y - 1) & m) * size, y * size, ((y + 1) & m) * size];
    for (let x = 0; x < size; x++) {
      const [xm, xp] = [(x - 1) & m, (x + 1) & m];
      const [tl, tr, bl, br] = [h[ym + xm] ?? 0, h[ym + xp] ?? 0, h[yp + xm] ?? 0, h[yp + xp] ?? 0];
      gx[y0 + x] =
        (-3 * tl + 3 * tr - 10 * (h[y0 + xm] ?? 0) + 10 * (h[y0 + xp] ?? 0) - 3 * bl + 3 * br) *
        0.03125;
      gy[y0 + x] =
        (-3 * tl - 10 * (h[ym + x] ?? 0) - 3 * tr + 3 * bl + 10 * (h[yp + x] ?? 0) + 3 * br) *
        0.03125;
    }
  }
  return [gx, gy];
}

export function addUpsampledGrad(
  dst: Float32Array,
  src: Float32Array,
  sN: number,
  dN: number,
  weight: number,
): void {
  const [scale, m] = [dN / sN, sN - 1];
  for (let y = 0; y < dN; y++) {
    const fy = (y + 0.5) / scale - 0.5;
    const y0i = Math.floor(fy);
    const [ty, y0, y1] = [fy - y0i, (y0i & m) * sN, ((y0i + 1) & m) * sN];
    for (let x = 0; x < dN; x++) {
      const fx = (x + 0.5) / scale - 0.5;
      const x0i = Math.floor(fx);
      const [tx, x0, x1] = [fx - x0i, x0i & m, (x0i + 1) & m];
      const top = (src[y0 + x0] ?? 0) * (1 - tx) + (src[y0 + x1] ?? 0) * tx;
      const bot = (src[y1 + x0] ?? 0) * (1 - tx) + (src[y1 + x1] ?? 0) * tx;
      dst[y * dN + x] = (dst[y * dN + x] ?? 0) + weight * (top * (1 - ty) + bot * ty);
    }
  }
}

const quantStep = (v: number, s: number): number =>
  Math.max(0, Math.min(255, s <= 1 ? Math.round(v) : Math.round(v / s) * s));

function orderedPair(e0: number, e1: number, step: number): [number, number] {
  if (e0 > e1) return [e0, e1];
  return e1 + step <= 255 ? [e1 + step, e1] : [255, Math.max(0, 255 - step)];
}

function writeBc4Selectors(
  out: Uint8Array,
  off: number,
  e0: number,
  e1: number,
  idx: Uint8Array,
): void {
  out[off] = e0;
  out[off + 1] = e1;
  let lo = 0;
  let hi = 0;
  for (let p = 0; p < 16; p++) {
    const b = p * 3;
    if (b < 24) lo |= (idx[p] ?? 0) << b;
    else hi |= (idx[p] ?? 0) << (b - 24);
  }
  out[off + 2] = lo & 0xff;
  out[off + 3] = (lo >>> 8) & 0xff;
  out[off + 4] = (lo >>> 16) & 0xff;
  out[off + 5] = hi & 0xff;
  out[off + 6] = (hi >>> 8) & 0xff;
  out[off + 7] = (hi >>> 16) & 0xff;
}

function splitMeans(vals: ArrayLike<number>, mean: number): [number, number] | null {
  let [loS, loC, hiS, hiC] = [0, 0, 0, 0];
  for (let i = 0; i < vals.length; i++) {
    const v = vals[i] ?? 0;
    if (v >= mean) {
      hiS += v;
      hiC++;
    } else {
      loS += v;
      loC++;
    }
  }
  return loC > 0 && hiC > 0 ? [hiS / hiC, loS / loC] : null;
}

function encodeBc4Block(px: Uint8Array, out: Uint8Array, off: number, rdo: Bc4RdoConfig): number {
  let [minV, maxV, sum] = [255, 0, 0];
  for (let p = 0; p < 16; p++) {
    const v = px[p] ?? 0;
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
    sum += v;
  }
  const idx = new Uint8Array(16);
  if (maxV - minV <= rdo.flatEps) {
    const qm = quantStep(sum / 16, rdo.endStep);
    writeBc4Selectors(out, off, qm, qm, idx);
    let sse = 0;
    for (let p = 0; p < 16; p++) sse += ((px[p] ?? 0) - qm) ** 2;
    return sse;
  }
  const step = Math.max(1, rdo.endStep);
  if (rdo.binRmse > 0 || rdo.quadRmse > 0) {
    const qm = [0, 2, 8, 10].map(
      (b) => ((px[b] ?? 0) + (px[b + 1] ?? 0) + (px[b + 4] ?? 0) + (px[b + 5] ?? 0)) * 0.25,
    );
    if (rdo.binRmse > 0) {
      const mean = ((qm[0] ?? 0) + (qm[1] ?? 0) + (qm[2] ?? 0) + (qm[3] ?? 0)) * 0.25;
      const sp = splitMeans(qm, mean);
      if (sp) {
        const [e0, e1] = orderedPair(quantStep(sp[0], step), quantStep(sp[1], step), step);
        let sse = 0;
        for (let p = 0; p < 16; p++) {
          const isHi = (qm[(p >> 3) * 2 + ((p & 3) >> 1)] ?? 0) >= mean;
          idx[p] = isHi ? 0 : 1;
          sse += ((px[p] ?? 0) - (isHi ? e0 : e1)) ** 2;
        }
        if (sse <= rdo.binRmse * rdo.binRmse * 16) {
          writeBc4Selectors(out, off, e0, e1, idx);
          return sse;
        }
      }
    }
    if (rdo.quadRmse > 0) {
      const [e0, e1] = orderedPair(
        quantStep(Math.max(...qm), step),
        quantStep(Math.min(...qm), step),
        step,
      );
      const qv = [
        e1,
        Math.floor((2 * e0 + 5 * e1 + 3) / 7),
        Math.floor((5 * e0 + 2 * e1 + 3) / 7),
        e0,
      ];
      const qi = [1, 6, 3, 0];
      const pick = qm.map((v) =>
        qv.reduce((b, x, k) => (Math.abs(v - x) < Math.abs(v - (qv[b] ?? 0)) ? k : b), 0),
      );
      let sse = 0;
      for (let p = 0; p < 16; p++) {
        const k = pick[(p >> 3) * 2 + ((p & 3) >> 1)] ?? 0;
        idx[p] = qi[k] ?? 0;
        sse += ((px[p] ?? 0) - (qv[k] ?? 0)) ** 2;
      }
      if (sse <= rdo.quadRmse * rdo.quadRmse * 16) {
        writeBc4Selectors(out, off, e0, e1, idx);
        return sse;
      }
    }
  }
  if (rdo.pixBinRmse > 0) {
    const sp = splitMeans(px, sum / 16);
    if (sp) {
      const [e0, e1] = orderedPair(quantStep(sp[0], step), quantStep(sp[1], step), step);
      let sse = 0;
      for (let p = 0; p < 16; p++) {
        const [dH, dL] = [Math.abs((px[p] ?? 0) - e0), Math.abs((px[p] ?? 0) - e1)];
        idx[p] = dH <= dL ? 0 : 1;
        sse += Math.min(dH, dL) ** 2;
      }
      if (sse <= rdo.pixBinRmse * rdo.pixBinRmse * 16) {
        writeBc4Selectors(out, off, e0, e1, idx);
        return sse;
      }
    }
  }
  const [e0, e1] = orderedPair(
    quantStep(maxV, rdo.fullEndStep),
    quantStep(minV, rdo.fullEndStep),
    1,
  );
  const pal = [
    e0,
    e1,
    ...[1, 2, 3, 4, 5, 6].map((j) => Math.floor(((7 - j) * e0 + j * e1 + 3) / 7)),
  ];
  let sse = 0;
  for (let p = 0; p < 16; p++) {
    const v = px[p] ?? 0;
    let [bestJ, bestD] = [0, 999];
    for (let j = 0; j < 8; j++) {
      const d = Math.abs(v - (pal[j] ?? 0));
      if (d < bestD) [bestJ, bestD] = [j, d];
    }
    idx[p] = bestJ;
    sse += bestD * bestD;
  }
  writeBc4Selectors(out, off, e0, e1, idx);
  return sse;
}

export function encodeBc5Plane(
  r: Uint8Array,
  g: Uint8Array,
  size: number,
  rdo: Bc4RdoConfig,
): { readonly bytes: Uint8Array; readonly psnrDb: number } {
  const bx = Math.max(1, (size + 3) >> 2);
  const out = new Uint8Array(bx * bx * 16);
  const bR = new Uint8Array(16);
  const bG = new Uint8Array(16);
  let sse = 0;
  for (let by = 0; by < bx; by++) {
    for (let bxi = 0; bxi < bx; bxi++) {
      for (let py = 0; py < 4; py++) {
        const y = Math.min(size - 1, by * 4 + py);
        for (let px = 0; px < 4; px++) {
          const i = y * size + Math.min(size - 1, bxi * 4 + px);
          bR[py * 4 + px] = r[i] ?? 0;
          bG[py * 4 + px] = g[i] ?? 0;
        }
      }
      const o = (by * bx + bxi) * 16;
      sse += encodeBc4Block(bR, out, o, rdo) + encodeBc4Block(bG, out, o + 8, rdo);
    }
  }
  const mse = sse / (2 * bx * bx * 16);
  return { bytes: out, psnrDb: mse <= 1e-12 ? 99 : round4(10 * Math.log10((255 * 255) / mse)) };
}

export function downsampleRgPlanes(
  r: Uint8Array,
  g: Uint8Array,
  size: number,
  isNormal: boolean,
): [Uint8Array, Uint8Array] {
  const h = size >> 1;
  const oR = new Uint8Array(h * h);
  const oG = new Uint8Array(h * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < h; x++) {
      const i0 = y * 2 * size + x * 2;
      const i1 = i0 + 1;
      const i2 = i0 + size;
      const i3 = i2 + 1;
      if (isNormal) {
        let sx = 0;
        let sy = 0;
        let sz = 0;
        for (const i of [i0, i1, i2, i3]) {
          const nx = ((r[i] ?? 128) / 255) * 2 - 1;
          const ny = ((g[i] ?? 128) / 255) * 2 - 1;
          sx += nx;
          sy += ny;
          sz += Math.sqrt(Math.max(0.0025, 1 - nx * nx - ny * ny));
        }
        const inv = 1 / Math.max(1e-6, Math.hypot(sx, sy, sz));
        oR[y * h + x] = quantStep((sx * inv * 0.5 + 0.5) * 255, 1);
        oG[y * h + x] = quantStep((sy * inv * 0.5 + 0.5) * 255, 1);
      } else {
        oR[y * h + x] = Math.round(
          ((r[i0] ?? 0) + (r[i1] ?? 0) + (r[i2] ?? 0) + (r[i3] ?? 0)) * 0.25,
        );
        oG[y * h + x] = Math.round(
          ((g[i0] ?? 0) + (g[i1] ?? 0) + (g[i2] ?? 0) + (g[i3] ?? 0)) * 0.25,
        );
      }
    }
  }
  return [oR, oG];
}

export function writeBc5Ktx2(
  width: number,
  levels: readonly Uint8Array[],
  channel: string,
): Uint8Array {
  const dfd = new Uint8Array(60);
  const dv = new DataView(dfd.buffer);
  const dfdW = [
    60,
    0,
    2 | (56 << 16),
    132 | (1 << 16),
    3 | (3 << 8),
    16,
    0,
    63 << 16,
    0,
    0,
    0xffffffff,
    64 | (63 << 16) | (1 << 24),
    0,
    0,
    0xffffffff,
  ];
  for (let i = 0; i < dfdW.length; i++) dv.setUint32(i * 4, (dfdW[i] ?? 0) >>> 0, true);
  const enc = new TextEncoder();
  const kvs = Object.entries({
    KTXorientation: 'rd',
    KTXwriter: 'arcward-fauna-skin-packer 1.0',
    arcwardChannel: channel,
  })
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => [enc.encode(k), enc.encode(v)] as const);
  const kvd = new Uint8Array(
    kvs.reduce((t, [k, v]) => t + 4 + ((k.length + v.length + 5) & ~3), 0),
  );
  const kvDv = new DataView(kvd.buffer);
  let kp = 0;
  for (const [k, v] of kvs) {
    kvDv.setUint32(kp, k.length + v.length + 2, true);
    kvd.set(k, kp + 4);
    kvd.set(v, kp + 5 + k.length);
    kp += 4 + ((k.length + v.length + 5) & ~3);
  }
  const comp = levels.map((raw) => new Uint8Array(deflateSync(raw, { level: 9 })));
  const [dfdOff, kvdOff] = [80 + levels.length * 24, 140 + levels.length * 24];
  let cur = kvdOff + kvd.byteLength;
  const offs = new Array<number>(levels.length);
  for (let l = levels.length - 1; l >= 0; l--) {
    offs[l] = cur;
    cur += (comp[l] as Uint8Array).byteLength;
  }
  const out = new Uint8Array(cur);
  const v = new DataView(out.buffer);
  out.set(KTX2_MAGIC, 0);
  const hdr = [141, 1, width, width, 0, 0, 1, levels.length, 3, dfdOff, 60, kvdOff, kvd.byteLength];
  for (let i = 0; i < hdr.length; i++) v.setUint32(12 + i * 4, (hdr[i] ?? 0) >>> 0, true);
  for (let l = 0; l < levels.length; l++) {
    v.setBigUint64(80 + l * 24, BigInt(offs[l] ?? 0), true);
    v.setBigUint64(88 + l * 24, BigInt((comp[l] as Uint8Array).byteLength), true);
    v.setBigUint64(96 + l * 24, BigInt((levels[l] as Uint8Array).byteLength), true);
  }
  out.set(dfd, dfdOff);
  out.set(kvd, kvdOff);
  for (let l = 0; l < levels.length; l++) out.set(comp[l] as Uint8Array, offs[l] ?? 0);
  return out;
}

export function writeRgbPng(width: number, rgb: Uint8Array): Uint8Array {
  const chunk = (type: string, data: Uint8Array): Uint8Array => {
    const out = new Uint8Array(12 + data.byteLength);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, data.byteLength, false);
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
    out.set(data, 8);
    let crc = 0xffffffff;
    for (let i = 4; i < 8 + data.byteLength; i++) {
      crc = (CRC_TABLE[(crc ^ (out[i] ?? 0)) & 0xff] ?? 0) ^ (crc >>> 8);
    }
    dv.setUint32(8 + data.byteLength, (crc ^ 0xffffffff) >>> 0, false);
    return out;
  };
  const ihdr = new Uint8Array(13);
  const idv = new DataView(ihdr.buffer);
  idv.setUint32(0, width, false);
  idv.setUint32(4, width, false);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const stride = width * 3;
  const raw = new Uint8Array(width * (stride + 1));
  for (let y = 0; y < width; y++) {
    const dst = y * (stride + 1);
    raw[dst] = 1;
    const src = y * stride;
    for (let i = 0; i < stride; i++) {
      raw[dst + 1 + i] = ((rgb[src + i] ?? 0) - (i >= 3 ? (rgb[src + i - 3] ?? 0) : 0)) & 0xff;
    }
  }
  const parts = [
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', new Uint8Array(deflateSync(raw, { level: 9 }))),
    chunk('IEND', new Uint8Array(0)),
  ];
  const out = new Uint8Array(parts.reduce((s, p) => s + p.byteLength, 0));
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.byteLength;
  }
  return out;
}

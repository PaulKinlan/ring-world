// Offline height/relief-to-PBR converter, toroidal seamlessness verifier, and CLI
// (Design 71 §2, task surfaces-nano-banana-pbr-converter; zero external npm dependencies).
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { reconstructNormalZByte } from './bc5.ts';
import type { RoughnessProfile } from './catalog.ts';
import type { RawSurfacePlanes } from './pack.ts';
import { writeRgbPng } from './png.ts';

export type { RoughnessProfile } from './catalog.ts';

export const SEAM_RATIO_MAX = 1.35;
export const CROSS_ENERGY_RATIO_MAX = 1.5;
export const RAW_TILT_MAX = 0.16;
export const POST_TILT_MAX = 0.04;
export const DEFAULT_OCTAVE_WEIGHTS: readonly [number, number, number] = [0.5, 0.35, 0.15];
export const DEFAULT_ROUGHNESS_PROFILE: RoughnessProfile = {
  baseRoughness: 0.55,
  cavityBoost: 0.25,
  slopeRoughen: 0.14,
  microDetailWeight: 0.06,
  minRoughness: 0.12,
  maxRoughness: 0.96,
};

export interface SeamlessMetrics {
  readonly seamRatioH: number;
  readonly seamRatioV: number;
  readonly crossEnergyRatio: number;
  readonly tiltMagnitude: number;
  readonly passed: boolean;
}

export interface FromHeightOptions {
  readonly size: number;
  readonly normalStrength: number;
  readonly heightInvert?: boolean;
  readonly repairSeam?: boolean;
  readonly allowSeamFailure?: boolean;
  readonly octaveWeights?: readonly [number, number, number];
  readonly roughnessProfile?: RoughnessProfile;
  readonly roughnessHintRgb24?: Uint8Array;
}

export interface DerivedSurfacePlanes {
  readonly planes: RawSurfacePlanes;
  readonly seamless: SeamlessMetrics;
  readonly rawTilt: number;
  readonly postTilt: number;
  readonly repaired: boolean;
  readonly normalStats: {
    readonly meanNx: number;
    readonly meanNy: number;
    readonly steepFraction: number;
  };
}

type GradPair = { readonly gx: Float32Array; readonly gy: Float32Array };
const SRGB_LUT = Float32Array.from({ length: 256 }, (_, i) =>
  i / 255 <= 0.04045 ? i / 255 / 12.92 : ((i / 255 + 0.055) / 1.055) ** 2.4,
);
const clamp01 = (v: number): number => Math.max(0, Math.min(1, v));
const round4 = (v: number): number => Math.round(v * 10_000) / 10_000 || 0;
const sha256 = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex');

function assertPow2(size: number, label: string, min = 8): void {
  if (!Number.isSafeInteger(size) || size < min || size > 65_536 || (size & (size - 1)) !== 0)
    throw new RangeError(`${label}: size (${size}) must be a power of two >= ${min}`);
}

function assertInput(p: Float32Array, size: number, label: string, min = 4): void {
  assertPow2(size, label, min);
  if (!(p instanceof Float32Array) || p.length < size * size)
    throw new RangeError(`${label}: expected Float32Array >= ${size * size}`);
}

/** Decode an image via `ffmpeg` to a square `size x size` RGB24 buffer. */
export function decodeRgb24ViaFfmpeg(filePath: string, size: number): Uint8Array {
  assertPow2(size, 'decodeRgb24ViaFfmpeg', 4);
  const tail = `-vf scale=${size}:${size}:flags=area -f rawvideo -pix_fmt rgb24 -`.split(' ');
  const rgb = execFileSync('ffmpeg', ['-v', 'error', '-i', filePath, ...tail], {
    maxBuffer: 64 * 1024 * 1024,
  });
  if (rgb.byteLength !== size * size * 3)
    throw new Error(`ffmpeg rgb24 decode failed: ${filePath}`);
  return new Uint8Array(rgb.buffer, rgb.byteOffset, rgb.byteLength);
}

/** Extract strictly colour-free Rec. 709 linear luminance from packed sRGB RGB24 bytes. */
export function stripColorToLinearLuminance(rgb24: Uint8Array, size: number): Float32Array {
  assertPow2(size, 'stripColorToLinearLuminance', 4);
  if (!(rgb24 instanceof Uint8Array)) throw new TypeError('expected Uint8Array');
  const n = size * size;
  if (rgb24.byteLength !== n * 3)
    throw new RangeError(`expected ${n * 3} bytes, got ${rgb24.byteLength}`);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const o = i * 3;
    const r = SRGB_LUT[rgb24[o] ?? 0] ?? 0;
    const g = SRGB_LUT[rgb24[o + 1] ?? 0] ?? 0;
    out[i] = 0.2126 * r + 0.7152 * g + 0.0722 * (SRGB_LUT[rgb24[o + 2] ?? 0] ?? 0);
  }
  return out;
}

function fitLinearTilt(plane: Float32Array, size: number): number {
  let [u2, su, sv] = [0, 0, 0];
  for (let i = 0; i < size; i++) u2 += ((i + 0.5) / size - 0.5) ** 2;
  if (u2 <= 0) return 0;
  for (let y = 0; y < size; y++) {
    let rs = 0;
    for (let x = 0; x < size; x++) {
      const v = plane[y * size + x] ?? 0;
      su += ((x + 0.5) / size - 0.5) * v;
      rs += v;
    }
    sv += ((y + 0.5) / size - 0.5) * rs;
  }
  return Math.hypot(su / (size * u2), sv / (size * u2));
}

function toroidalGaussianBlur(src: Float32Array, size: number, sigma: number): Float32Array {
  const r = Math.max(
    1,
    Math.min((size >> 1) - 1, Math.round(Math.hypot(2 * sigma, 1) * 0.5 - 0.5)),
  );
  const [invW, m] = [1 / (2 * r + 1), size - 1];
  const [cur, tmp] = [new Float32Array(src), new Float32Array(size * size)];
  const pass = (a: Float32Array, b: Float32Array, v: boolean): void => {
    for (let i = 0; i < size; i++) {
      let sum = 0;
      for (let k = -r; k <= r; k++) sum += a[v ? (k & m) * size + i : i * size + (k & m)] ?? 0;
      for (let j = 0; j < size; j++) {
        b[v ? j * size + i : i * size + j] = sum * invW;
        const hi = a[v ? ((j + r + 1) & m) * size + i : i * size + ((j + r + 1) & m)] ?? 0;
        sum += hi - (a[v ? ((j - r) & m) * size + i : i * size + ((j - r) & m)] ?? 0);
      }
    }
  };
  for (let p = 0; p < 3; p++) [pass(cur, tmp, false), pass(tmp, cur, true)];
  return cur;
}

/** Remove macro illumination envelopes via separable toroidal Gaussian subtraction (`sigma = size / 10`). */
export function detrendToroidalLuminance(luma: Float32Array, size: number) {
  assertInput(luma, size, 'detrendToroidalLuminance');
  const n = size * size;
  let sum = 0;
  for (let i = 0; i < n; i++) sum += luma[i] ?? 0;
  const mean = sum / n;
  const macro = toroidalGaussianBlur(luma, size, Math.max(1, size / 10));
  const detrended = new Float32Array(n);
  for (let i = 0; i < n; i++) detrended[i] = (luma[i] ?? 0) - ((macro[i] ?? mean) - mean);
  const rawTilt = round4(fitLinearTilt(luma, size));
  return { detrended, rawTilt, postTilt: round4(fitLinearTilt(detrended, size)) };
}

function fft1d(re: Float64Array, im: Float64Array, off: number, st: number, n: number): void {
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; (j & bit) !== 0; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      const [a, b] = [off + i * st, off + j * st];
      [re[a], re[b]] = [re[b] ?? 0, re[a] ?? 0];
      [im[a], im[b]] = [im[b] ?? 0, im[a] ?? 0];
    }
  }
  for (let step = 2; step <= n; step <<= 1) {
    const half = step >> 1;
    const [wrS, wiS] = [Math.cos((-2 * Math.PI) / step), Math.sin((-2 * Math.PI) / step)];
    for (let s = 0; s < n; s += step) {
      for (let k = 0, wr = 1, wi = 0; k < half; k++) {
        const [ev, od] = [off + (s + k) * st, off + (s + k + half) * st];
        const tR = wr * (re[od] ?? 0) - wi * (im[od] ?? 0);
        const tI = wr * (im[od] ?? 0) + wi * (re[od] ?? 0);
        [re[od], im[od]] = [(re[ev] ?? 0) - tR, (im[ev] ?? 0) - tI];
        [re[ev], im[ev]] = [(re[ev] ?? 0) + tR, (im[ev] ?? 0) + tI];
        [wr, wi] = [wr * wrS - wi * wiS, wr * wiS + wi * wrS];
      }
    }
  }
}

function computeRolledSpectralCrossRatio(plane: Float32Array, size: number): number {
  const m = Math.min(128, size);
  const [mask, blk] = [size - 1, size / m];
  const h = Float64Array.from({ length: m }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / m));
  const measure = (shift: number) => {
    const [re, im] = [new Float64Array(m * m), new Float64Array(m * m)];
    let mean = 0;
    for (let my = 0; my < m; my++) {
      for (let mx = 0; mx < m; mx++) {
        let acc = 0;
        for (let dy = 0; dy < blk; dy++) {
          const ry = ((my * blk + dy + shift) & mask) * size;
          for (let dx = 0; dx < blk; dx++) acc += plane[ry + ((mx * blk + dx + shift) & mask)] ?? 0;
        }
        const v = acc / (blk * blk);
        re[my * m + mx] = v;
        mean += v;
      }
    }
    mean /= m * m;
    for (let y = 0; y < m; y++)
      for (let x = 0; x < m; x++)
        re[y * m + x] = ((re[y * m + x] ?? 0) - mean) * (h[y] ?? 0) * (h[x] ?? 0);
    for (let i = 0; i < m; i++) fft1d(re, im, i * m, 1, m);
    for (let i = 0; i < m; i++) fft1d(re, im, i, m, m);
    const pwr = (u: number, v: number) =>
      (re[(v & (m - 1)) * m + (u & (m - 1))] ?? 0) ** 2 +
      (im[(v & (m - 1)) * m + (u & (m - 1))] ?? 0) ** 2;
    let [totalE, axis, off] = [0, 0, 0];
    for (let i = 1; i < m * m; i++) totalE += (re[i] ?? 0) ** 2 + (im[i] ?? 0) ** 2;
    const [kMin, kMax] = [Math.max(4, m >> 3), m >> 1];
    for (let k = kMin; k <= kMax; k++) {
      axis += pwr(k, 0) + pwr(0, k);
      for (const d of [1, 2, m - 2, m - 1]) off += pwr(k, d) + pwr(d, k);
    }
    const bins = kMax - kMin + 1;
    return { totalE, axisMean: axis / (2 * bins), offMean: off / (8 * bins) };
  };
  const rolled = measure(size >> 1);
  if (rolled.totalE <= 1e-12) return 1;
  const base = Math.max(rolled.offMean, measure(0).axisMean, 0.01 * (rolled.totalE / (m * m)));
  return Math.min(1000, rolled.axisMean / Math.max(base, 1e-18));
}

/** Verify toroidal seamlessness using boundary wrap RMSE ratios and rolled 2D FFT cross-energy. */
export function verifySeamlessness(plane: Float32Array, size: number): SeamlessMetrics {
  assertInput(plane, size, 'verifySeamlessness', 8);
  let [wH, iH, wV, iV] = [0, 0, 0, 0];
  for (let y = 0; y < size; y++) {
    const row = y * size;
    wH += ((plane[row] ?? 0) - (plane[row + size - 1] ?? 0)) ** 2;
    wV += ((plane[y] ?? 0) - (plane[(size - 1) * size + y] ?? 0)) ** 2;
    for (let x = 0; x < size - 1; x++) {
      iH += ((plane[row + x + 1] ?? 0) - (plane[row + x] ?? 0)) ** 2;
      iV += ((plane[(x + 1) * size + y] ?? 0) - (plane[x * size + y] ?? 0)) ** 2;
    }
  }
  const norm = size * (size - 1);
  const seamRatioH = round4(Math.sqrt(wH / size) / Math.max(Math.sqrt(iH / norm), 1e-4));
  const seamRatioV = round4(Math.sqrt(wV / size) / Math.max(Math.sqrt(iV / norm), 1e-4));
  const crossEnergyRatio = round4(computeRolledSpectralCrossRatio(plane, size));
  const tiltMagnitude = round4(fitLinearTilt(plane, size));
  const passed =
    seamRatioH <= SEAM_RATIO_MAX &&
    seamRatioV <= SEAM_RATIO_MAX &&
    crossEnergyRatio <= CROSS_ENERGY_RATIO_MAX;
  return { seamRatioH, seamRatioV, crossEnergyRatio, tiltMagnitude, passed };
}

function repairAxisSeam(src: Float32Array, size: number, horiz: boolean): Float32Array {
  const mask = size - 1;
  let [bestS, bestSq] = [size >> 1, Number.POSITIVE_INFINITY];
  for (let s = Math.max(1, (size * 3) >> 3); s <= Math.min(size - 1, (size * 5) >> 3); s++) {
    let sq = 0;
    for (let i = 0; i < size; i++) {
      const a = src[horiz ? i * size + s : s * size + i] ?? 0;
      const b = src[horiz ? i * size + s - 1 : (s - 1) * size + i] ?? 0;
      sq += (a - b) * (a - b);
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

/** Deterministic half-tile offset + raised-cosine multi-band seam feather (`14%` overlap). */
export function repairToroidalSeam(plane: Float32Array, size: number): Float32Array {
  assertInput(plane, size, 'repairToroidalSeam', 8);
  return repairAxisSeam(repairAxisSeam(plane, size, true), size, false);
}

function scharrOctave(h: Float32Array, size: number): GradPair {
  const m = size - 1;
  const [gx, gy] = [new Float32Array(size * size), new Float32Array(size * size)];
  for (let y = 0; y < size; y++) {
    const [ym, y0, yp] = [((y - 1) & m) * size, y * size, ((y + 1) & m) * size];
    for (let x = 0; x < size; x++) {
      const [xm, xp] = [(x - 1) & m, (x + 1) & m];
      const [tl, tr, bl, br] = [h[ym + xm] ?? 0, h[ym + xp] ?? 0, h[yp + xm] ?? 0, h[yp + xp] ?? 0];
      const sx =
        -3 * tl + 3 * tr - 10 * (h[y0 + xm] ?? 0) + 10 * (h[y0 + xp] ?? 0) - 3 * bl + 3 * br;
      const sy = -3 * tl - 10 * (h[ym + x] ?? 0) - 3 * tr + 3 * bl + 10 * (h[yp + x] ?? 0) + 3 * br;
      gx[y0 + x] = sx * 0.03125;
      gy[y0 + x] = sy * 0.03125;
    }
  }
  return { gx, gy };
}

function addUpsampled(dst: Float32Array, src: Float32Array, sN: number, dN: number, w: number) {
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
      dst[y * dN + x] = (dst[y * dN + x] ?? 0) + w * (top * (1 - ty) + bot * ty);
    }
  }
}

function computeCombinedScharr(h0: Float32Array, size: number, w = DEFAULT_OCTAVE_WEIGHTS) {
  const sum = w[0] + w[1] + w[2];
  if (!Number.isFinite(sum) || w[0] < 0 || w[1] < 0 || w[2] < 0 || sum <= 0)
    throw new RangeError('octaveWeights must be three finite non-negative numbers');
  const down2 = (s: Float32Array, n: number) => {
    const [h, o] = [n >> 1, new Float32Array((n >> 1) ** 2)];
    for (let y = 0; y < h; y++)
      for (let x = 0; x < h; x++) {
        const i = y * 2 * n + x * 2;
        o[y * h + x] =
          0.25 * ((s[i] ?? 0) + (s[i + 1] ?? 0) + (s[i + n] ?? 0) + (s[i + n + 1] ?? 0));
      }
    return o;
  };
  const s0 = scharrOctave(h0, size);
  const [gx, gy] = [new Float32Array(size * size), new Float32Array(size * size)];
  for (let i = 0; i < gx.length; i++) {
    gx[i] = (s0.gx[i] ?? 0) * (w[0] / sum);
    gy[i] = (s0.gy[i] ?? 0) * (w[0] / sum);
  }
  if (size >= 8) {
    const h1 = down2(h0, size);
    const s1 = scharrOctave(h1, size >> 1);
    const s2 = scharrOctave(down2(h1, size >> 1), size >> 2);
    addUpsampled(gx, s1.gx, size >> 1, size, w[1] / sum);
    addUpsampled(gy, s1.gy, size >> 1, size, w[1] / sum);
    addUpsampled(gx, s2.gx, size >> 2, size, w[2] / sum);
    addUpsampled(gy, s2.gy, size >> 2, size, w[2] / sum);
  }
  return { gx, gy };
}

/** 3-octave toroidal Scharr pyramid emitting OpenGL `+Y` normals (`nx = -gx * s`, `ny = +gy * s`, `nz >= 0.05`). */
export function deriveOpenGlNormals(
  height01: Float32Array,
  size: number,
  normalStrength: number,
  octaveWeights = DEFAULT_OCTAVE_WEIGHTS,
  precomputed?: GradPair,
) {
  assertInput(height01, size, 'deriveOpenGlNormals');
  if (!Number.isFinite(normalStrength) || normalStrength < 0)
    throw new RangeError(`deriveOpenGlNormals: invalid normalStrength (${normalStrength})`);
  const { gx, gy } = precomputed ?? computeCombinedScharr(height01, size, octaveWeights);
  const [n, maxXy] = [size * size, Math.sqrt(1 - 0.05 * 0.05)];
  const [normalX, normalY] = [new Uint8Array(n), new Uint8Array(n)];
  let [sumNx, sumNy, steep] = [0, 0, 0];
  for (let i = 0; i < n; i++) {
    let [nx, ny] = [-(gx[i] ?? 0) * normalStrength, (gy[i] ?? 0) * normalStrength];
    const inv = 1 / Math.hypot(nx, ny, 1);
    [nx, ny] = [nx * inv, ny * inv];
    let nz = inv;
    if (nz < 0.05) {
      nz = 0.05;
      const xy = Math.hypot(nx, ny);
      if (xy > 1e-8) [nx, ny] = [(nx * maxXy) / xy, (ny * maxXy) / xy];
    }
    if (nz < 0.35) steep++;
    sumNx += nx;
    sumNy += ny;
    normalX[i] = Math.round(clamp01(nx * 0.5 + 0.5) * 255);
    normalY[i] = Math.round(clamp01(ny * 0.5 + 0.5) * 255);
  }
  const meanNx = round4(sumNx / n);
  const meanNy = round4(sumNy / n);
  return { normalX, normalY, meanNx, meanNy, steepFraction: round4(steep / n) };
}

function validateProfile(p: RoughnessProfile): void {
  const ok = !Object.values(p).some((v) => typeof v !== 'number' || !Number.isFinite(v));
  if (!ok || p.minRoughness < 0 || p.maxRoughness > 1 || p.minRoughness > p.maxRoughness)
    throw new RangeError(`Invalid minRoughness..maxRoughness`);
}

/** Synthesize toroidal cavity-AO and slope-aware linear roughness bounded by `profile`. */
export function deriveLinearRoughness(
  height01: Float32Array,
  size: number,
  profile: RoughnessProfile,
  roughnessHint01?: Float32Array,
  precomputed?: GradPair,
): Uint8Array {
  assertInput(height01, size, 'deriveLinearRoughness');
  validateProfile(profile);
  const n = size * size;
  if (roughnessHint01 !== undefined && roughnessHint01.length < n)
    throw new RangeError(`deriveLinearRoughness: roughnessHint01 length < ${n}`);
  const hBlur = toroidalGaussianBlur(height01, size, Math.max(2, size / 64));
  const { gx, gy } = precomputed ?? computeCombinedScharr(height01, size);
  const out = new Uint8Array(n);
  const [lo, hi] = [profile.minRoughness, profile.maxRoughness];
  const clampR = (v: number): number => Math.max(lo, Math.min(hi, v));
  for (let i = 0; i < n; i++) {
    const h = height01[i] ?? 0.5;
    const cav = clamp01(((hBlur[i] ?? h) - h) * 3);
    const slp = clamp01(Math.hypot(gx[i] ?? 0, gy[i] ?? 0) * 4);
    const raw = profile.baseRoughness + cav * profile.cavityBoost + slp * profile.slopeRoughen;
    let r = clampR(raw + (0.5 - h) * profile.microDetailWeight);
    if (roughnessHint01 !== undefined) {
      r = clampR(0.5 * (r + lo + clamp01(roughnessHint01[i] ?? 0.5) * (hi - lo)));
    }
    out[i] = Math.round(clamp01(r) * 255);
  }
  return out;
}

function normalizeQuantiles(plane: Float32Array, invert: boolean) {
  const n = plane.length;
  let [minV, maxV] = [Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY];
  for (let i = 0; i < n; i++) {
    const v = plane[i] ?? 0;
    [minV, maxV] = [Math.min(minV, v), Math.max(maxV, v)];
  }
  const [height01, height] = [new Float32Array(n).fill(0.5), new Uint8Array(n).fill(128)];
  const span = maxV - minV;
  if (!Number.isFinite(span) || span <= 1e-7) return { height01, height };
  const bins = 65_536;
  const hist = new Uint32Array(bins);
  for (let i = 0; i < n; i++) {
    const b = Math.min(
      bins - 1,
      Math.max(0, Math.floor((((plane[i] ?? minV) - minV) / span) * (bins - 1))),
    );
    hist[b] = (hist[b] ?? 0) + 1;
  }
  const qAt = (q: number): number => {
    for (let b = 0, acc = 0; b < bins; b++) {
      acc += hist[b] ?? 0;
      if (acc >= q * n) return minV + (b / (bins - 1)) * span;
    }
    return maxV;
  };
  let [lo, hi] = [qAt(0.02), qAt(0.98)];
  if (hi - lo <= 1e-7) [lo, hi] = [minV, maxV];
  for (let i = 0; i < n; i++) {
    const raw = 0.04 + (((plane[i] ?? lo) - lo) / (hi - lo)) * 0.92;
    const h = clamp01(invert ? 1 - raw : raw);
    [height01[i], height[i]] = [h, Math.round(h * 255)];
  }
  return { height01, height };
}

/** Pure deterministic end-to-end RGB24 relief plate -> height, OpenGL +Y normal, and roughness planes. */
export function convertRgbPlateToSurfacePlanes(
  rgb24: Uint8Array,
  opts: FromHeightOptions,
): DerivedSurfacePlanes {
  const s = opts.size;
  assertPow2(s, 'convertRgbPlateToSurfacePlanes', 8);
  if (!Number.isFinite(opts.normalStrength) || opts.normalStrength < 0)
    throw new RangeError(`invalid normalStrength (${opts.normalStrength})`);
  const profile = opts.roughnessProfile ?? DEFAULT_ROUGHNESS_PROFILE;
  validateProfile(profile);
  const luma = stripColorToLinearLuminance(rgb24, s);
  const det = detrendToroidalLuminance(luma, s);
  let [working, repaired, postTilt] = [det.detrended, false, det.postTilt];
  let seamless = verifySeamlessness(working, s);
  if (!seamless.passed && opts.repairSeam) {
    working = detrendToroidalLuminance(repairToroidalSeam(luma, s), s).detrended;
    seamless = verifySeamlessness(working, s);
    [postTilt, repaired] = [seamless.tiltMagnitude, true];
  }
  if (!seamless.passed && !opts.allowSeamFailure)
    throw new Error(`Seamlessness verification failed: ${JSON.stringify(seamless)}`);
  const { height01, height } = normalizeQuantiles(working, opts.heightInvert === true);
  const w = opts.octaveWeights ?? DEFAULT_OCTAVE_WEIGHTS;
  const scharr = computeCombinedScharr(height01, s, w);
  const n = deriveOpenGlNormals(height01, s, opts.normalStrength, w, scharr);
  const hintRgb = opts.roughnessHintRgb24;
  const hint = hintRgb ? stripColorToLinearLuminance(hintRgb, s) : undefined;
  const roughness = deriveLinearRoughness(height01, s, profile, hint, scharr);
  const { normalX, normalY, meanNx, meanNy, steepFraction } = n;
  return {
    planes: { size: s, height, roughness, normalX, normalY },
    seamless,
    rawTilt: det.rawTilt,
    postTilt,
    repaired,
    normalStats: { meanNx, meanNy, steepFraction },
  };
}

export function parseFromHeightCliArgs(argv: readonly string[]) {
  let [inPath, outDir, size, normalStrength] = ['', '', 2048, 3.6];
  let [repairSeam, invert, json] = [false, false, false];
  let roughnessPath: string | undefined;
  const val = (f: string, i: number): string => {
    const v = argv[i + 1];
    if (typeof v !== 'string' || !v.trim() || v.startsWith('--'))
      throw new RangeError(`missing ${f}`);
    return v;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--in') inPath = val(a, i++);
    else if (a === '--out') outDir = val(a, i++);
    else if (a === '--size') size = Number(val(a, i++));
    else if (a === '--normal-strength') normalStrength = Number(val(a, i++));
    else if (a === '--roughness') roughnessPath = val(a, i++);
    else if (a === '--repair-seam') repairSeam = true;
    else if (a === '--invert') invert = true;
    else if (a === '--json') json = true;
    else throw new RangeError(`unknown argument: ${String(a)}`);
  }
  if (!inPath || !outDir) throw new RangeError('missing required --in and --out');
  assertPow2(size, '--size', 8);
  if (!Number.isFinite(normalStrength) || normalStrength < 0)
    throw new RangeError('invalid strength');
  const rp = roughnessPath ? resolve(roughnessPath) : undefined;
  return {
    inPath: resolve(inPath),
    outDir: resolve(outDir),
    size,
    normalStrength,
    repairSeam,
    invert,
    roughnessPath: rp,
    json,
  };
}

if (import.meta.main) {
  const a = parseFromHeightCliArgs(process.argv.slice(2));
  const hint = a.roughnessPath ? decodeRgb24ViaFfmpeg(a.roughnessPath, a.size) : undefined;
  const d = convertRgbPlateToSurfacePlanes(decodeRgb24ViaFfmpeg(a.inPath, a.size), {
    size: a.size,
    normalStrength: a.normalStrength,
    heightInvert: a.invert,
    repairSeam: a.repairSeam,
    roughnessHintRgb24: hint,
  });
  const px = a.size * a.size;
  const toGray = (g: Uint8Array) => {
    const rgb = new Uint8Array(px * 3);
    for (let i = 0; i < px; i++) rgb[i * 3] = rgb[i * 3 + 1] = rgb[i * 3 + 2] = g[i] ?? 0;
    return writeRgbPng(rgb, a.size, a.size);
  };
  const nRgb = new Uint8Array(px * 3);
  for (let i = 0; i < px; i++) {
    const [bx, by] = [d.planes.normalX[i] ?? 128, d.planes.normalY[i] ?? 128];
    [nRgb[i * 3], nRgb[i * 3 + 1], nRgb[i * 3 + 2]] = [bx, by, reconstructNormalZByte(bx, by)];
  }
  const hPng = toGray(d.planes.height);
  const nPng = writeRgbPng(nRgb, a.size, a.size);
  const rPng = toGray(d.planes.roughness);
  mkdirSync(a.outDir, { recursive: true });
  writeFileSync(join(a.outDir, 'height.png'), hPng);
  writeFileSync(join(a.outDir, 'normal.png'), nPng);
  writeFileSync(join(a.outDir, 'roughness.png'), rPng);
  const fRef = (b: Uint8Array) => ({ bytes: b.byteLength, sha256: sha256(b) });
  const { repaired, rawTilt, postTilt, seamless, normalStats } = d;
  const files = { height: fRef(hPng), normal: fRef(nPng), roughness: fRef(rPng) };
  const txt = `${JSON.stringify({ size: a.size, normalStrength: a.normalStrength, repaired, rawTilt, postTilt, seamless, normalStats, files }, null, 2)}\n`;
  writeFileSync(join(a.outDir, 'metrics.json'), txt);
  if (a.json) process.stdout.write(txt);
  else
    console.log(
      `[from-height] ${a.size}x${a.size} ok seam=${seamless.seamRatioH}/${seamless.seamRatioV}`,
    );
}

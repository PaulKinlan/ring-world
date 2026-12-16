// Pure CPU mip sizing, normalized upsample blending, and Karis firefly mirror math for compute bloom.
import {
  BASE_WEIGHTS,
  BLOOM_LEVELS,
  type BloomMipSize,
  DEFAULT_FIREFLY_STRENGTH,
  MAX_FP16,
  QUARTER_BLOOM_MIN_DIM,
  type RgbTuple,
} from './bloom-shaders.ts';
import { luminanceRec709 } from './exposure.ts';

/** Computes `levels` progressive half-resolution mip dimensions, each clamped to at least 1×1. */
export function computeBloomMips(
  width: number,
  height: number,
  levels: number = BLOOM_LEVELS,
): BloomMipSize[] {
  const out: BloomMipSize[] = [];
  const count = Number.isFinite(levels) ? Math.max(0, Math.floor(levels)) : 0;
  let w = Number.isFinite(width) ? Math.max(1, Math.floor(width)) : 1;
  let h = Number.isFinite(height) ? Math.max(1, Math.floor(height)) : 1;
  for (let i = 0; i < count; i++) {
    w = Math.max(1, Math.floor(w / 2));
    h = Math.max(1, Math.floor(h / 2));
    out.push({ width: w, height: h });
  }
  return out;
}

/**
 * Computes the active pyramid dimensions for `BloomPyramid`: full-size scenes (`min >= 512px`)
 * skip the expensive half-res level via a single 4×4 box Karis downsample (`levels - 2` mips,
 * capping barrier/dispatch latency on 4 quarter-res octaves), while smaller diagnostic targets
 * keep the half-res chain.
 */
export function computePyramidSizes(
  width: number,
  height: number,
  levels: number = BLOOM_LEVELS,
  maxQuarterLevels?: number,
): { readonly sizes: BloomMipSize[]; readonly quarterMode: boolean } {
  const count = Number.isFinite(levels) ? Math.max(0, Math.floor(levels)) : 0;
  const srcW = Number.isFinite(width) ? Math.max(1, Math.floor(width)) : 1;
  const srcH = Number.isFinite(height) ? Math.max(1, Math.floor(height)) : 1;
  if (count === 0) return { sizes: [], quarterMode: false };
  const quarterMode = Math.min(srcW, srcH) >= QUARTER_BLOOM_MIN_DIM;
  if (!quarterMode) {
    return { sizes: computeBloomMips(srcW, srcH, count), quarterMode: false };
  }
  const defaultTarget = count > 2 ? count - 2 : 1;
  const targetLevels =
    maxQuarterLevels !== undefined && Number.isFinite(maxQuarterLevels)
      ? Math.min(defaultTarget, Math.max(1, Math.floor(maxQuarterLevels)))
      : defaultTarget;
  let w = Math.max(1, Math.floor(srcW / 4));
  let h = Math.max(1, Math.floor(srcH / 4));
  const out: BloomMipSize[] = [{ width: w, height: h }];
  for (let i = 1; i < targetLevels; i++) {
    w = Math.max(1, Math.floor(w / 2));
    h = Math.max(1, Math.floor(h / 2));
    out.push({ width: w, height: h });
  }
  return { sizes: out, quarterMode: true };
}

/**
 * Source blend weight `w` used when combining upsampled level `levelIndex + 1` into `levelIndex`
 * (`dst = mix(base, blurredCoarse, w)`). Yields an exact uniform `1 / levels` weight per octave.
 */
export function bloomUpsampleWeight(levelIndex: number, levels: number = BLOOM_LEVELS): number {
  if (!Number.isFinite(levelIndex) || !Number.isFinite(levels)) return 0;
  const combinedCount = levels - 1 - levelIndex;
  if (combinedCount <= 0) return 0;
  return combinedCount / (combinedCount + 1);
}

/** Evaluates the combined pyramid output for spatially uniform per-level luminances. */
export function simulateUniformBloomEnergy(levelLuminances: readonly number[]): number {
  const n = levelLuminances?.length ?? 0;
  if (n === 0) return 0;
  const last = levelLuminances[n - 1];
  let acc = typeof last === 'number' && Number.isFinite(last) ? last : 0;
  for (let i = n - 2; i >= 0; i--) {
    const w = bloomUpsampleWeight(i, n);
    const v = levelLuminances[i];
    const safeV = typeof v === 'number' && Number.isFinite(v) ? v : 0;
    acc = safeV * (1 - w) + acc * w;
  }
  return acc;
}

function sanitizeChannel(v: number | undefined): number {
  if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) return 0;
  return Math.min(v, MAX_FP16);
}

/** CPU mirror of level-0 `csDownFirst` Dual-Kawase downsample with Karis firefly weighting. */
export function karisDownsampleCpu(
  taps: readonly [RgbTuple, RgbTuple, RgbTuple, RgbTuple, RgbTuple],
  fireflyStrength: number = DEFAULT_FIREFLY_STRENGTH,
): [number, number, number] {
  let r = 0;
  let g = 0;
  let b = 0;
  let wSum = 0;
  const k = Number.isFinite(fireflyStrength)
    ? Math.max(0, fireflyStrength)
    : DEFAULT_FIREFLY_STRENGTH;
  for (let i = 0; i < 5; i++) {
    const tap = taps?.[i];
    const sr = sanitizeChannel(tap?.[0]);
    const sg = sanitizeChannel(tap?.[1]);
    const sb = sanitizeChannel(tap?.[2]);
    const base = BASE_WEIGHTS[i] as number;
    const w = k > 0 ? base / (1 + luminanceRec709(sr, sg, sb) * k) : base;
    r += sr * w;
    g += sg * w;
    b += sb * w;
    wSum += w;
  }
  const invW = 1 / Math.max(wSum, 1e-6);
  return [r * invW, g * invW, b * invW];
}

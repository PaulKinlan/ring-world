// One-shot per-device hand-over of a zero-barrier, zero-workgroup-memory 1/4-res Karis bloom
// seed from the compute temporal resolve (order 800) to the post pass (order 850) (Refs #4722).
//
// On WebGPU devices supporting `subgroups` with `subgroupMinSize >= 32` (such as Apple Metal 3
// SIMD32), `csResolveSeed` (@workgroup_size(32, 1, 1)) reduces each 8x4 tile into two 4x4 Karis
// cells purely via register-to-register `subgroupShuffleXor` instructions — 0 B workgroup memory
// and 0 workgroupBarrier() stalls — and stores them directly to a 1/4-res rgba16float target.
// PostPass then consumes that 1/4-res seed with a single lightweight `csDown` (1/4 -> 1/8 res),
// eliminating the full-resolution resolved history readback (~41.5 MB at Retina 2880x1800) while
// keeping 100% graceful fallback on devices without `subgroups` or when resolve skips seeding.
import { deviceSubgroupInfo } from '../device/device.ts';
import { BLOOM_LEVELS, computePyramidSizes } from '../post/bloom.ts';

/** Quarter-res levels PostPass asks BloomPyramid for (`sizes[0]` = 1/4-res, `sizes[1]` = 1/8-res). */
export const POST_BLOOM_MAX_QUARTER_LEVELS = 2;

/** Default Karis firefly strength until a post pass publishes its own. */
const DEFAULT_SEED_FIREFLY = 0;

/** Largest finite value representable in `rgba16float`. */
const MAX_FP16 = 65504;

export interface BloomSeedFrame {
  readonly view: GPUTextureView;
  readonly seedWidth: number;
  readonly seedHeight: number;
}

export interface BloomSeedChannel {
  /** Post passes on this device that will consume a seed. Resolve skips seeding when 0. */
  consumers: number;
  /** Karis firefly strength the consuming post pass applies on level 0. */
  fireflyStrength: number;
  readyView: GPUTextureView | null;
  readySource: GPUTextureView | null;
  readyWidth: number;
  readyHeight: number;
  readySeedWidth: number;
  readySeedHeight: number;
}

let seedEnabled = true;
const channels = new WeakMap<object, BloomSeedChannel>();

/** Turns the subgroup-fused resolve bloom seed on or off globally (on by default). */
export function setResolveBloomSeedEnabled(enabled: boolean): void {
  seedEnabled = enabled === true;
}

export function isResolveBloomSeedEnabled(): boolean {
  return seedEnabled;
}

/**
 * True when `device` supports WebGPU `subgroups` with `subgroupMinSize >= 32`, guaranteeing
 * that every 32-thread `@workgroup_size(32, 1, 1)` workgroup executes in a single subgroup
 * with lanes `0..31` active for `subgroupShuffleXor` 8x4 Karis reduction.
 */
export function supportsSubgroup32BloomSeed(device: GPUDevice | null | undefined): boolean {
  if (!device || typeof device.features?.has !== 'function') return false;
  if (!device.features.has('subgroups')) return false;
  const info = deviceSubgroupInfo(device);
  return info !== null && info.minSize >= 32;
}

/** Returns (creating lazily) the per-device hand-over channel for `device`. */
export function bloomSeedChannel(device: GPUDevice): BloomSeedChannel {
  const key = device as unknown as object;
  let ch = channels.get(key);
  if (!ch) {
    ch = {
      consumers: 0,
      fireflyStrength: DEFAULT_SEED_FIREFLY,
      readyView: null,
      readySource: null,
      readyWidth: 0,
      readyHeight: 0,
      readySeedWidth: 0,
      readySeedHeight: 0,
    };
    channels.set(key, ch);
  }
  return ch;
}

/**
 * Quarter-res (`1/4`) seed dimensions written by `csResolveSeed` for a `width` x `height`
 * resolved image, or `null` when PostPass uses the half-res chain (`min(w, h) < 512`).
 */
export function bloomSeedQuarterSize(
  width: number,
  height: number,
): { readonly width: number; readonly height: number } | null {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1) return null;
  const { sizes, quarterMode } = computePyramidSizes(
    Math.floor(width),
    Math.floor(height),
    BLOOM_LEVELS,
    POST_BLOOM_MAX_QUARTER_LEVELS,
  );
  if (!quarterMode || sizes.length !== POST_BLOOM_MAX_QUARTER_LEVELS) return null;
  const q0 = sizes[0];
  if (!q0 || q0.width < 1 || q0.height < 1) return null;
  return q0;
}

/** Final `1/8`-res bloom output size corresponding to `bloomSeedQuarterSize`. */
export function bloomSeedFinalSize(
  width: number,
  height: number,
): { readonly width: number; readonly height: number } | null {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1) return null;
  const { sizes, quarterMode } = computePyramidSizes(
    Math.floor(width),
    Math.floor(height),
    BLOOM_LEVELS,
    POST_BLOOM_MAX_QUARTER_LEVELS,
  );
  if (!quarterMode || sizes.length !== POST_BLOOM_MAX_QUARTER_LEVELS) return null;
  const last = sizes[sizes.length - 1];
  if (!last || last.width < 1 || last.height < 1) return null;
  return last;
}

/** Whether ResolvePass should emit a bloom seed this frame. */
export function wantsBloomSeed(ch: BloomSeedChannel | null): boolean {
  return seedEnabled && ch !== null && ch.consumers > 0;
}

/** Records this frame's 1/4-res bloom seed written for exact `source` at `width` x `height`. */
export function publishBloomSeed(
  ch: BloomSeedChannel,
  source: GPUTextureView,
  width: number,
  height: number,
  view: GPUTextureView,
  seedWidth: number,
  seedHeight: number,
): void {
  ch.readyView = view;
  ch.readySource = source;
  ch.readyWidth = Math.floor(width);
  ch.readyHeight = Math.floor(height);
  ch.readySeedWidth = Math.floor(seedWidth);
  ch.readySeedHeight = Math.floor(seedHeight);
}

/** Clears any unconsumed seed. */
export function clearBloomSeed(ch: BloomSeedChannel): void {
  ch.readyView = null;
  ch.readySource = null;
  ch.readyWidth = 0;
  ch.readyHeight = 0;
  ch.readySeedWidth = 0;
  ch.readySeedHeight = 0;
}

/**
 * Consumes this frame's seed if it matches `source` and `width` x `height` exactly.
 * Always clears the channel so a seed is never reused on a later frame.
 */
export function takeBloomSeed(
  ch: BloomSeedChannel,
  source: GPUTextureView,
  width: number,
  height: number,
): BloomSeedFrame | null {
  const view = ch.readyView;
  const matches =
    seedEnabled &&
    view !== null &&
    ch.readySource === source &&
    ch.readyWidth === Math.floor(width) &&
    ch.readyHeight === Math.floor(height) &&
    ch.readySeedWidth >= 1 &&
    ch.readySeedHeight >= 1;
  const out: BloomSeedFrame | null = matches
    ? { view, seedWidth: ch.readySeedWidth, seedHeight: ch.readySeedHeight }
    : null;
  clearBloomSeed(ch);
  return out;
}

function sanitizeChannel(v: number): number {
  if (!Number.isFinite(v) || v <= 0) return v > 0 ? MAX_FP16 : 0;
  return Math.min(v, MAX_FP16);
}

/**
 * Exact CPU mirror of `csResolveSeed`'s 4x4 Karis quarter-res reduction on a linear HDR
 * RGBA float buffer (`width * height * 4`). Returns `{ width, height, rgb }` where `rgb`
 * holds `seedW * seedH * 3` floats.
 */
export function bloomQuarterSeedCpu(
  rgba: Float32Array,
  width: number,
  height: number,
  fireflyStrength: number,
): { readonly width: number; readonly height: number; readonly rgb: Float32Array } | null {
  const sz = bloomSeedQuarterSize(width, height);
  if (!sz) return null;
  const w = Math.floor(width);
  const h = Math.floor(height);
  const k = Number.isFinite(fireflyStrength) && fireflyStrength > 0 ? fireflyStrength : 0;
  const out = new Float32Array(sz.width * sz.height * 3);

  const px = (x: number, y: number, c: number): number => {
    if (x < 0 || y < 0 || x >= w || y >= h) return 0;
    return sanitizeChannel(rgba[(y * w + x) * 4 + c] ?? 0);
  };

  for (let cy = 0; cy < sz.height; cy++) {
    const by = cy * 4;
    for (let cx = 0; cx < sz.width; cx++) {
      const bx = cx * 4;
      let sumR = 0;
      let sumG = 0;
      let sumB = 0;
      let sumW = 0;
      for (let qy = 0; qy < 2; qy++) {
        const py = by + qy * 2;
        for (let qx = 0; qx < 2; qx++) {
          const px0 = bx + qx * 2;
          const qr =
            (px(px0, py, 0) + px(px0 + 1, py, 0) + px(px0, py + 1, 0) + px(px0 + 1, py + 1, 0)) *
            0.25;
          const qg =
            (px(px0, py, 1) + px(px0 + 1, py, 1) + px(px0, py + 1, 1) + px(px0 + 1, py + 1, 1)) *
            0.25;
          const qb =
            (px(px0, py, 2) + px(px0 + 1, py, 2) + px(px0, py + 1, 2) + px(px0 + 1, py + 1, 2)) *
            0.25;
          const luma = 0.2126 * qr + 0.7152 * qg + 0.0722 * qb;
          const weight = k > 0 ? 1 / (1 + luma * k) : 1;
          sumR += qr * weight;
          sumG += qg * weight;
          sumB += qb * weight;
          sumW += weight;
        }
      }
      const invW = 1 / Math.max(sumW, 1e-6);
      const o = (cy * sz.width + cx) * 3;
      out[o] = Math.min(sumR * invW, MAX_FP16);
      out[o + 1] = Math.min(sumG * invW, MAX_FP16);
      out[o + 2] = Math.min(sumB * invW, MAX_FP16);
    }
  }
  return { width: sz.width, height: sz.height, rgb: out };
}

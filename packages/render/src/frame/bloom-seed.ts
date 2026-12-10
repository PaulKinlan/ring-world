// Hand-over of the fused quarter-res bloom seed from the temporal resolve (order 800) to the
// post pass (order 850) within one frame (Refs #4722).
//
// The compute resolve can write the 1/8-res Karis bloom mip while it still has each 8x8 block
// of resolved pixels in workgroup memory (resolve/resolve-seed.wgsl). That saves the post pass
// from reading the whole resolved image back just to start its bloom pyramid: about 29.5 MB a
// frame at 2429x1518. Both passes live in this package, so the hand-over is a small per-device
// channel rather than a new frame-context field:
//   - the post pass registers as a consumer and publishes its Karis firefly strength;
//   - the resolve publishes a seed for the exact `historyWrite` view and size it wrote;
//   - the post pass takes it once, only for that same source view and size, and otherwise
//     falls back to its own downsample. A seed is never reused on a later frame.
import { BLOOM_LEVELS, computePyramidSizes } from '../post/bloom.ts';

/** Quarter-res levels the post pass asks its bloom pyramid for; the seed is the last of them. */
export const POST_BLOOM_MAX_QUARTER_LEVELS = 2;

/** Default Karis firefly strength until a post pass publishes its own. */
const DEFAULT_SEED_FIREFLY = 0;

export interface BloomSeedChannel {
  /** Post passes on this device that will take a seed. The resolve writes none without one. */
  consumers: number;
  /** Karis firefly strength the consuming post pass uses on its first bloom level. */
  fireflyStrength: number;
  readyView: GPUTextureView | null;
  readySource: GPUTextureView | null;
  readyWidth: number;
  readyHeight: number;
}

let seedEnabled = true;
const channels = new WeakMap<object, BloomSeedChannel>();

/** Turns the fused resolve bloom seed on or off for every device (on by default). */
export function setResolveBloomSeedEnabled(enabled: boolean): void {
  seedEnabled = enabled === true;
}

export function isResolveBloomSeedEnabled(): boolean {
  return seedEnabled;
}

/** The channel for `device`, made on first use. */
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
    };
    channels.set(key, ch);
  }
  return ch;
}

/**
 * Size of the seed for a `width` x `height` resolved image: the last level of the post
 * pass's quarter-res pyramid, or null when the post pass would not use the quarter-res path
 * (outputs under 512 px keep the half-res chain).
 */
export function bloomSeedSize(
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

/** Whether the resolve should write a seed this frame. */
export function wantsBloomSeed(ch: BloomSeedChannel | null): boolean {
  return seedEnabled && ch !== null && ch.consumers > 0;
}

/** Records the seed the resolve wrote this frame for `source` (its `historyWrite` view). */
export function publishBloomSeed(
  ch: BloomSeedChannel,
  source: GPUTextureView,
  width: number,
  height: number,
  view: GPUTextureView,
): void {
  ch.readyView = view;
  ch.readySource = source;
  ch.readyWidth = Math.floor(width);
  ch.readyHeight = Math.floor(height);
}

/** Drops any seed not yet taken. */
export function clearBloomSeed(ch: BloomSeedChannel): void {
  ch.readyView = null;
  ch.readySource = null;
  ch.readyWidth = 0;
  ch.readyHeight = 0;
}

/**
 * Takes this frame's seed if it was written for exactly `source` at `width` x `height`.
 * Always clears the channel, so a seed is used at most once.
 */
export function takeBloomSeed(
  ch: BloomSeedChannel,
  source: GPUTextureView,
  width: number,
  height: number,
): GPUTextureView | null {
  const view = ch.readyView;
  const match =
    seedEnabled &&
    view !== null &&
    ch.readySource === source &&
    ch.readyWidth === Math.floor(width) &&
    ch.readyHeight === Math.floor(height);
  clearBloomSeed(ch);
  return match ? view : null;
}

const SEED_LUMA_R = 0.2126;
const SEED_LUMA_G = 0.7152;
const SEED_LUMA_B = 0.0722;
const SEED_MAX_FP16 = 65504;
const f16round: (x: number) => number =
  (Math as unknown as { f16round?: (x: number) => number }).f16round ?? ((x: number) => x);

function seedChannel(v: number | undefined): number {
  if (typeof v !== 'number' || !(v >= 0)) return 0;
  return f16round(Math.min(v, SEED_MAX_FP16));
}

/**
 * CPU mirror of `csResolveSeed` (resolve/resolve-seed.wgsl) for tests and workbenches:
 * `rgb` is a row-major `width * height * 3` resolved image; returns the
 * `seedWidth * seedHeight * 3` seed, or an empty array when no seed applies.
 */
export function bloomSeedCpu(
  rgb: ArrayLike<number>,
  width: number,
  height: number,
  fireflyStrength: number,
): Float32Array {
  const size = bloomSeedSize(width, height);
  if (!size) return new Float32Array(0);
  const w = Math.floor(width);
  const k = Number.isFinite(fireflyStrength) ? Math.max(0, fireflyStrength) : 0;
  const out = new Float32Array(size.width * size.height * 3);
  const sub = [0, 0, 0];
  for (let sy = 0; sy < size.height; sy++) {
    for (let sx = 0; sx < size.width; sx++) {
      let ar = 0;
      let ag = 0;
      let ab = 0;
      for (let cy = 0; cy < 2; cy++) {
        for (let cx = 0; cx < 2; cx++) {
          let cr = 0;
          let cg = 0;
          let cb = 0;
          let wSum = 0;
          for (let by = 0; by < 2; by++) {
            for (let bx = 0; bx < 2; bx++) {
              sub[0] = sub[1] = sub[2] = 0;
              for (let py = 0; py < 2; py++) {
                for (let px = 0; px < 2; px++) {
                  const x = sx * 8 + cx * 4 + bx * 2 + px;
                  const y = sy * 8 + cy * 4 + by * 2 + py;
                  const i = (y * w + x) * 3;
                  sub[0] += seedChannel(rgb[i]);
                  sub[1] += seedChannel(rgb[i + 1]);
                  sub[2] += seedChannel(rgb[i + 2]);
                }
              }
              const r = sub[0] * 0.25;
              const g = sub[1] * 0.25;
              const b = sub[2] * 0.25;
              const wt =
                k > 0 ? 1 / (1 + (r * SEED_LUMA_R + g * SEED_LUMA_G + b * SEED_LUMA_B) * k) : 1;
              cr += r * wt;
              cg += g * wt;
              cb += b * wt;
              wSum += wt;
            }
          }
          const inv = 1 / Math.max(wSum, 1e-6);
          ar += cr * inv;
          ag += cg * inv;
          ab += cb * inv;
        }
      }
      const o = (sy * size.width + sx) * 3;
      out[o] = Math.min(ar * 0.25, SEED_MAX_FP16);
      out[o + 1] = Math.min(ag * 0.25, SEED_MAX_FP16);
      out[o + 2] = Math.min(ab * 0.25, SEED_MAX_FP16);
    }
  }
  return out;
}

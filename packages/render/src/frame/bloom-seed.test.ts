// Node tests for the fused resolve -> post bloom seed hand-over and its CPU mirror (Refs #4722).
import { describe, expect, it } from 'vitest';
import {
  BLOOM_LEVELS,
  computePyramidSizes,
  DEFAULT_FIREFLY_STRENGTH,
  QUARTER_BLOOM_MIN_DIM,
} from '../post/bloom.ts';
import {
  bloomSeedChannel,
  bloomSeedCpu,
  bloomSeedSize,
  clearBloomSeed,
  isResolveBloomSeedEnabled,
  POST_BLOOM_MAX_QUARTER_LEVELS,
  publishBloomSeed,
  setResolveBloomSeedEnabled,
  takeBloomSeed,
  wantsBloomSeed,
} from './bloom-seed.ts';

const LUMA = [0.2126, 0.7152, 0.0722] as const;
const f16 =
  (Math as unknown as { f16round?: (x: number) => number }).f16round ?? ((x: number) => x);

/** Deterministic xorshift32 in [0, 1). */
function rng(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    s >>>= 0;
    return s / 4294967296;
  };
}

/** Bilinear sample of a row-major RGB image at continuous texel coords (clamp to edge), like linSampler. */
function bilinear(
  img: Float32Array,
  w: number,
  h: number,
  x: number,
  y: number,
  out: number[],
): void {
  const fx = x - 0.5;
  const fy = y - 0.5;
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const tx = fx - x0;
  const ty = fy - y0;
  const cx = (v: number) => Math.min(w - 1, Math.max(0, v));
  const cy = (v: number) => Math.min(h - 1, Math.max(0, v));
  for (let c = 0; c < 3; c++) {
    const p00 = img[(cy(y0) * w + cx(x0)) * 3 + c] as number;
    const p10 = img[(cy(y0) * w + cx(x0 + 1)) * 3 + c] as number;
    const p01 = img[(cy(y0 + 1) * w + cx(x0)) * 3 + c] as number;
    const p11 = img[(cy(y0 + 1) * w + cx(x0 + 1)) * 3 + c] as number;
    out[c] = (p00 * (1 - tx) + p10 * tx) * (1 - ty) + (p01 * (1 - tx) + p11 * tx) * ty;
  }
}

/**
 * CPU mirror of the post pass's own quarter-res path on `img` (already binary16): a 4-tap Karis
 * box (`csDownFirst` quarter / `csDownFused`) into floor(w/4) x floor(h/4), then one bilinear tap
 * per 1/8-res texel (`csDown`), which is the plain 2x2 mean when the step is exactly 2:1.
 */
function postQuarterBloom(img: Float32Array, w: number, h: number, k: number): Float32Array {
  const { sizes } = computePyramidSizes(w, h, BLOOM_LEVELS, POST_BLOOM_MAX_QUARTER_LEVELS);
  const q = sizes[0] as { width: number; height: number };
  const d = sizes[1] as { width: number; height: number };
  const quarter = new Float32Array(q.width * q.height * 3);
  const s = [0, 0, 0];
  for (let y = 0; y < q.height; y++) {
    for (let x = 0; x < q.width; x++) {
      const u = ((x + 0.5) / q.width) * w;
      const v = ((y + 0.5) / q.height) * h;
      let r = 0;
      let g = 0;
      let b = 0;
      let wSum = 0;
      for (const [ox, oy] of [
        [-1, -1],
        [1, -1],
        [-1, 1],
        [1, 1],
      ] as const) {
        bilinear(img, w, h, u + ox, v + oy, s);
        const sr = s[0] as number;
        const sg = s[1] as number;
        const sb = s[2] as number;
        const wt = k > 0 ? 1 / (1 + (sr * LUMA[0] + sg * LUMA[1] + sb * LUMA[2]) * k) : 1;
        r += sr * wt;
        g += sg * wt;
        b += sb * wt;
        wSum += wt;
      }
      const o = (y * q.width + x) * 3;
      quarter[o] = r / Math.max(wSum, 1e-6);
      quarter[o + 1] = g / Math.max(wSum, 1e-6);
      quarter[o + 2] = b / Math.max(wSum, 1e-6);
    }
  }
  const out = new Float32Array(d.width * d.height * 3);
  for (let y = 0; y < d.height; y++) {
    for (let x = 0; x < d.width; x++) {
      bilinear(
        quarter,
        q.width,
        q.height,
        ((x + 0.5) / d.width) * q.width,
        ((y + 0.5) / d.height) * q.height,
        s,
      );
      const o = (y * d.width + x) * 3;
      out[o] = s[0] as number;
      out[o + 1] = s[1] as number;
      out[o + 2] = s[2] as number;
    }
  }
  return out;
}

function makeImage(
  w: number,
  h: number,
  seed: number,
  fireflies: number,
  smooth = false,
): Float32Array {
  const next = rng(seed);
  const img = new Float32Array(w * h * 3);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 3;
      if (smooth) {
        img[o] = f16(0.4 + 0.3 * Math.sin(x * 0.011) * Math.cos(y * 0.017));
        img[o + 1] = f16(0.6 + 0.25 * Math.cos(x * 0.007 + y * 0.005));
        img[o + 2] = f16(0.8 + 0.2 * Math.sin((x + y) * 0.009));
      } else {
        img[o] = f16(next() * 2);
        img[o + 1] = f16(next() * 2);
        img[o + 2] = f16(next() * 2);
      }
    }
  }
  for (let i = 0; i < fireflies; i++) {
    const o = (Math.floor(next() * w * h) * 3) | 0;
    img[o] = img[o + 1] = img[o + 2] = f16(4000 + next() * 50000);
  }
  return img;
}

describe('fused resolve bloom seed (Refs #4722)', () => {
  it('sizes the seed as the last quarter-res bloom level and skips sub-512 px outputs', () => {
    expect(QUARTER_BLOOM_MIN_DIM).toBe(512);
    for (const [w, h] of [
      [2429, 1518],
      [1920, 1080],
      [1280, 720],
      [813, 517],
      [512, 512],
    ] as const) {
      const size = bloomSeedSize(w, h);
      const { sizes } = computePyramidSizes(w, h, BLOOM_LEVELS, POST_BLOOM_MAX_QUARTER_LEVELS);
      expect(size).toEqual(sizes[1]);
      expect(size).toEqual({ width: Math.floor(w / 8), height: Math.floor(h / 8) });
    }
    expect(bloomSeedSize(2429, 1518)).toEqual({ width: 303, height: 189 });
    expect(bloomSeedSize(511, 1080)).toBeNull();
    expect(bloomSeedSize(640, 360)).toBeNull();
    expect(bloomSeedSize(Number.NaN, 1080)).toBeNull();
    expect(bloomSeedSize(0, 0)).toBeNull();
  });

  it('hands a seed over once, only for the exact source view and size, per device', () => {
    const deviceA = {} as GPUDevice;
    const deviceB = {} as GPUDevice;
    const a = bloomSeedChannel(deviceA);
    expect(bloomSeedChannel(deviceA)).toBe(a);
    expect(bloomSeedChannel(deviceB)).not.toBe(a);
    expect(wantsBloomSeed(a)).toBe(false);
    expect(wantsBloomSeed(null)).toBe(false);
    a.consumers = 1;
    expect(wantsBloomSeed(a)).toBe(true);

    const historyA = {} as GPUTextureView;
    const historyB = {} as GPUTextureView;
    const seed = {} as GPUTextureView;
    publishBloomSeed(a, historyA, 1920.4, 1080, seed);
    expect(takeBloomSeed(a, historyB, 1920, 1080)).toBeNull();
    // A miss still clears it: a seed is never used on a later frame.
    expect(takeBloomSeed(a, historyA, 1920, 1080)).toBeNull();

    publishBloomSeed(a, historyA, 1920, 1080, seed);
    expect(takeBloomSeed(a, historyA, 1920, 1081)).toBeNull();
    publishBloomSeed(a, historyA, 1920, 1080, seed);
    expect(takeBloomSeed(a, historyA, 1920, 1080)).toBe(seed);
    expect(takeBloomSeed(a, historyA, 1920, 1080)).toBeNull();

    publishBloomSeed(a, historyA, 1920, 1080, seed);
    clearBloomSeed(a);
    expect(takeBloomSeed(a, historyA, 1920, 1080)).toBeNull();

    expect(isResolveBloomSeedEnabled()).toBe(true);
    try {
      setResolveBloomSeedEnabled(false);
      expect(wantsBloomSeed(a)).toBe(false);
      publishBloomSeed(a, historyA, 1920, 1080, seed);
      expect(takeBloomSeed(a, historyA, 1920, 1080)).toBeNull();
    } finally {
      setResolveBloomSeedEnabled(true);
    }
    expect(wantsBloomSeed(a)).toBe(true);
  });

  it('matches the post pass quarter-res Karis bloom exactly on 8-aligned outputs, fireflies included', () => {
    const w = 1024;
    const h = 576;
    const img = makeImage(w, h, 0x4722, 400);
    for (const k of [DEFAULT_FIREFLY_STRENGTH, 0, 1]) {
      const seed = bloomSeedCpu(img, w, h, k);
      const post = postQuarterBloom(img, w, h, k);
      expect(seed.length).toBe(post.length);
      expect(seed.length).toBe((w / 8) * (h / 8) * 3);
      let maxRel = 0;
      for (let i = 0; i < seed.length; i++) {
        const a = seed[i] as number;
        const b = post[i] as number;
        const rel = Math.abs(a - b) / Math.max(1e-3, Math.abs(b));
        if (rel > maxRel) maxRel = rel;
      }
      expect(maxRel).toBeLessThan(1e-4);
    }
  });

  it('equals the post bloom of the 8-aligned crop on odd Retina-like sizes and keeps its energy', () => {
    // 813 / 4 and 517 / 4 are odd, like 2429x1518. The post pass's own taps then drift by up
    // to half a 1/8-res texel toward the right and bottom edges; the seed reads the exact 8x8
    // blocks, i.e. what the post pass computes on the 8-aligned crop.
    const w = 813;
    const h = 517;
    const img = makeImage(w, h, 0x2429, 0, true);
    const k = DEFAULT_FIREFLY_STRENGTH;
    const seed = bloomSeedCpu(img, w, h, k);

    const cw = Math.floor(w / 8) * 8;
    const ch = Math.floor(h / 8) * 8;
    const crop = new Float32Array(cw * ch * 3);
    for (let y = 0; y < ch; y++) {
      crop.set(img.subarray(y * w * 3, (y * w + cw) * 3), y * cw * 3);
    }
    const aligned = postQuarterBloom(crop, cw, ch, k);
    expect(aligned.length).toBe(seed.length);
    let maxRelAligned = 0;
    for (let i = 0; i < seed.length; i++) {
      const b = aligned[i] as number;
      maxRelAligned = Math.max(
        maxRelAligned,
        Math.abs((seed[i] as number) - b) / Math.max(1e-3, Math.abs(b)),
      );
    }
    expect(maxRelAligned).toBeLessThan(1e-4);

    const post = postQuarterBloom(img, w, h, k);
    expect(post.length).toBe(seed.length);
    let maxAbs = 0;
    let sumSeed = 0;
    let sumPost = 0;
    for (let i = 0; i < seed.length; i++) {
      const a = seed[i] as number;
      const b = post[i] as number;
      maxAbs = Math.max(maxAbs, Math.abs(a - b));
      sumSeed += a;
      sumPost += b;
    }
    // Smooth content in [0.1, 1]: the drift moves at most a few hundredths, energy is unchanged.
    expect(maxAbs).toBeLessThan(0.05);
    expect(Math.abs(sumSeed - sumPost) / sumPost).toBeLessThan(0.005);
  });

  it('sanitizes NaN, negative and over-range texels like the binary16 history the post pass reads', () => {
    const w = 512;
    const h = 512;
    const img = new Float32Array(w * h * 3).fill(0.5);
    img[0] = Number.NaN;
    img[1] = -3;
    img[2] = Number.POSITIVE_INFINITY;
    const seed = bloomSeedCpu(img, w, h, 0);
    for (let i = 0; i < seed.length; i++) {
      expect(Number.isFinite(seed[i])).toBe(true);
      expect(seed[i]).toBeGreaterThanOrEqual(0);
      expect(seed[i]).toBeLessThanOrEqual(65504);
    }
    expect(bloomSeedCpu(img, 256, 256, 0).length).toBe(0);
  });
});

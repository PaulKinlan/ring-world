// Unit tests for the zero-barrier subgroup resolve -> post quarter-res bloom seed hand-over (#4722).
import { afterEach, describe, expect, it } from 'vitest';
import { registerDeviceSubgroupInfo } from '../device/device.ts';
import { BLOOM_LEVELS, computePyramidSizes } from '../post/bloom.ts';
import {
  bloomQuarterSeedCpu,
  bloomSeedChannel,
  bloomSeedFinalSize,
  bloomSeedQuarterSize,
  clearBloomSeed,
  isResolveBloomSeedEnabled,
  POST_BLOOM_MAX_QUARTER_LEVELS,
  publishBloomSeed,
  setResolveBloomSeedEnabled,
  supportsSubgroup32BloomSeed,
  takeBloomSeed,
  wantsBloomSeed,
} from './bloom-seed.ts';

afterEach(() => {
  setResolveBloomSeedEnabled(true);
});

/** Reference CPU evaluation of `csDownFirst` quarter-res 4x4 Karis box (4 bilinear taps at +/-1 texel). */
function postQuarterDown0Cpu(
  rgba: Float32Array,
  width: number,
  height: number,
  fireflyStrength: number,
): Float32Array {
  const qW = Math.floor(width / 4);
  const qH = Math.floor(height / 4);
  const out = new Float32Array(qW * qH * 3);
  const k = Math.max(0, fireflyStrength);

  const sampleBilinear = (u: number, v: number): [number, number, number] => {
    const fx = Math.min(Math.max(u * width - 0.5, 0), width - 1);
    const fy = Math.min(Math.max(v * height - 0.5, 0), height - 1);
    const x0 = Math.floor(fx);
    const y0 = Math.floor(fy);
    const x1 = Math.min(x0 + 1, width - 1);
    const y1 = Math.min(y0 + 1, height - 1);
    const tx = fx - x0;
    const ty = fy - y0;
    const w00 = (1 - tx) * (1 - ty);
    const w10 = tx * (1 - ty);
    const w01 = (1 - tx) * ty;
    const w11 = tx * ty;
    const at = (x: number, y: number, c: number) => {
      const val = rgba[(y * width + x) * 4 + c] ?? 0;
      return Number.isFinite(val) && val > 0 ? Math.min(val, 65504) : 0;
    };
    return [
      at(x0, y0, 0) * w00 + at(x1, y0, 0) * w10 + at(x0, y1, 0) * w01 + at(x1, y1, 0) * w11,
      at(x0, y0, 1) * w00 + at(x1, y0, 1) * w10 + at(x0, y1, 1) * w01 + at(x1, y1, 1) * w11,
      at(x0, y0, 2) * w00 + at(x1, y0, 2) * w10 + at(x0, y1, 2) * w01 + at(x1, y1, 2) * w11,
    ];
  };

  const offsets = [
    [-1, -1],
    [1, -1],
    [-1, 1],
    [1, 1],
  ] as const;

  for (let y = 0; y < qH; y++) {
    for (let x = 0; x < qW; x++) {
      const u = (x + 0.5) / qW;
      const v = (y + 0.5) / qH;
      let sr = 0;
      let sg = 0;
      let sb = 0;
      let sw = 0;
      for (const [ox, oy] of offsets) {
        const tap = sampleBilinear(u + ox / width, v + oy / height);
        const luma = 0.2126 * tap[0] + 0.7152 * tap[1] + 0.0722 * tap[2];
        const w = k > 0 ? 1 / (1 + luma * k) : 1;
        sr += tap[0] * w;
        sg += tap[1] * w;
        sb += tap[2] * w;
        sw += w;
      }
      const invW = 1 / Math.max(sw, 1e-6);
      const o = (y * qW + x) * 3;
      out[o] = sr * invW;
      out[o + 1] = sg * invW;
      out[o + 2] = sb * invW;
    }
  }
  return out;
}

describe('subgroup resolve -> post quarter-res bloom seed (#4722)', () => {
  it('matches BloomPyramid quarter-res sizes across Retina, 1080p, odd, and sub-512 targets', () => {
    for (const [w, h] of [
      [2880, 1800],
      [2429, 1518],
      [1920, 1080],
      [1280, 720],
      [813, 517],
      [512, 512],
    ] as const) {
      const pyr = computePyramidSizes(w, h, BLOOM_LEVELS, POST_BLOOM_MAX_QUARTER_LEVELS);
      expect(pyr.quarterMode).toBe(true);
      expect(bloomSeedQuarterSize(w, h)).toEqual(pyr.sizes[0]);
      expect(bloomSeedFinalSize(w, h)).toEqual(pyr.sizes[1]);
    }
    expect(bloomSeedQuarterSize(511, 512)).toBeNull();
    expect(bloomSeedQuarterSize(320, 180)).toBeNull();
    expect(bloomSeedQuarterSize(Number.NaN, 1080)).toBeNull();
  });

  it('enforces one-shot per-device hand-over, exact source/size match, and kill switch', () => {
    const devA = { features: new Set<string>() } as unknown as GPUDevice;
    const devB = { features: new Set<string>() } as unknown as GPUDevice;
    const chA = bloomSeedChannel(devA);
    const chB = bloomSeedChannel(devB);
    expect(chA).not.toBe(chB);

    expect(wantsBloomSeed(chA)).toBe(false);
    chA.consumers = 1;
    expect(wantsBloomSeed(chA)).toBe(true);

    const src1 = { label: 'hist1' } as unknown as GPUTextureView;
    const src2 = { label: 'hist2' } as unknown as GPUTextureView;
    const seed = { label: 'seed' } as unknown as GPUTextureView;

    publishBloomSeed(chA, src1, 2880, 1800, seed, 720, 450);
    // Wrong device never sees devA's seed.
    expect(takeBloomSeed(chB, src1, 2880, 1800)).toBeNull();
    // Exact match consumes once and clears.
    expect(takeBloomSeed(chA, src1, 2880, 1800)).toEqual({
      view: seed,
      seedWidth: 720,
      seedHeight: 450,
    });
    expect(takeBloomSeed(chA, src1, 2880, 1800)).toBeNull();

    // Mismatched source or dimensions return null AND still clear the stale seed.
    publishBloomSeed(chA, src1, 2880, 1800, seed, 720, 450);
    expect(takeBloomSeed(chA, src2, 2880, 1800)).toBeNull();
    expect(takeBloomSeed(chA, src1, 2880, 1800)).toBeNull();

    publishBloomSeed(chA, src1, 2880, 1800, seed, 720, 450);
    expect(takeBloomSeed(chA, src1, 1920, 1080)).toBeNull();
    expect(takeBloomSeed(chA, src1, 2880, 1800)).toBeNull();

    // Kill switch disables both production and consumption.
    publishBloomSeed(chA, src1, 2880, 1800, seed, 720, 450);
    setResolveBloomSeedEnabled(false);
    expect(isResolveBloomSeedEnabled()).toBe(false);
    expect(wantsBloomSeed(chA)).toBe(false);
    expect(takeBloomSeed(chA, src1, 2880, 1800)).toBeNull();
    clearBloomSeed(chA);
  });

  it('gates subgroup bloom seeding strictly on subgroups feature plus subgroupMinSize >= 32', () => {
    const noSub = { features: new Set(['shader-f16']) } as unknown as GPUDevice;
    expect(supportsSubgroup32BloomSeed(noSub)).toBe(false);

    const wave16 = { features: new Set(['subgroups']) } as unknown as GPUDevice;
    registerDeviceSubgroupInfo(wave16, 16, 32);
    expect(supportsSubgroup32BloomSeed(wave16)).toBe(false);

    const simd32 = { features: new Set(['subgroups']) } as unknown as GPUDevice;
    registerDeviceSubgroupInfo(simd32, 32, 32);
    expect(supportsSubgroup32BloomSeed(simd32)).toBe(true);

    const wave64 = {
      features: new Set(['subgroups']),
      adapterInfo: { subgroupMinSize: 32, subgroupMaxSize: 64 },
    } as unknown as GPUDevice;
    expect(supportsSubgroup32BloomSeed(wave64)).toBe(true);

    const unknownSize = { features: new Set(['subgroups']) } as unknown as GPUDevice;
    expect(supportsSubgroup32BloomSeed(unknownSize)).toBe(false);
  });

  it('matches PostPass quarter-res Karis box within < 1e-4 on 4-aligned HDR with fireflies', () => {
    const w = 512;
    const h = 512;
    const rgba = new Float32Array(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const o = (y * w + x) * 4;
        rgba[o] = 0.2 + 1.5 * ((x % 29) / 29);
        rgba[o + 1] = 0.1 + 1.2 * ((y % 23) / 23);
        rgba[o + 2] = 0.3 + 0.9 * (((x + y) % 19) / 19);
        rgba[o + 3] = 1;
      }
    }
    // Inject isolated bright fireflies.
    for (let i = 0; i < 200; i++) {
      const fx = (i * 73) % w;
      const fy = (i * 137) % h;
      const o = (fy * w + fx) * 4;
      rgba[o] = 400;
      rgba[o + 1] = 350;
      rgba[o + 2] = 300;
    }

    for (const k of [0, 0.25, 1.0]) {
      const seed = bloomQuarterSeedCpu(rgba, w, h, k);
      expect(seed).not.toBeNull();
      const ref = postQuarterDown0Cpu(rgba, w, h, k);
      const got = seed?.rgb ?? new Float32Array(0);
      expect(got.length).toBe(ref.length);
      let maxRel = 0;
      for (let i = 0; i < ref.length; i++) {
        const a = got[i] ?? 0;
        const b = ref[i] ?? 0;
        const rel = Math.abs(a - b) / Math.max(1e-4, Math.abs(b));
        if (rel > maxRel) maxRel = rel;
      }
      expect(maxRel).toBeLessThan(1e-4);
    }
  });

  it('sanitizes NaN, negative, and +Inf HDR texels in bloomQuarterSeedCpu', () => {
    const w = 512;
    const h = 512;
    const rgba = new Float32Array(w * h * 4);
    rgba[0] = Number.NaN;
    rgba[1] = -50;
    rgba[2] = Number.POSITIVE_INFINITY;
    rgba[4] = 2;
    rgba[5] = 4;
    rgba[6] = 6;
    const seed = bloomQuarterSeedCpu(rgba, w, h, 0.25);
    expect(seed).not.toBeNull();
    const rgb = seed?.rgb ?? new Float32Array(0);
    for (let i = 0; i < rgb.length; i++) {
      const v = rgb[i] ?? Number.NaN;
      expect(Number.isFinite(v)).toBe(true);
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(65504);
    }
  });
});

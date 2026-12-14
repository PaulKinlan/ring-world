import type { RingSpec } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { skyPresetById, withLightKind } from '../sky/presets.ts';
import {
  adaptExposure,
  binCenterLog2,
  buildLuminanceHistogram,
  computeHistogramTarget,
  DEFAULT_EXPOSURE_CONFIG,
  DEFAULT_MIN_EXPOSURE_LOG2,
  EXPOSURE_HISTOGRAM_WGSL,
  EXPOSURE_REDUCE_WGSL,
  ExposureStage,
  exposureRangeForRing,
  HISTOGRAM_BINS,
  HISTOGRAM_WORKGROUP_X,
  HISTOGRAM_WORKGROUP_Y,
  histogramStrideForQuality,
  isInsideStarDisc,
  luminanceToBin,
} from './exposure.ts';

function makeRing(
  id: 'great' | 'orbital' | 'tuned' | 'small' | 'bishop',
  overrides?: Partial<RingSpec>,
): RingSpec {
  return { ...skyPresetById(id).spec, ...overrides };
}

describe('exposure histogram binning and per-ring range', () => {
  it('uses 64 bins spanning the ring class log2 luminance range without switching on class names', () => {
    expect(HISTOGRAM_BINS).toBe(64);
    const orbital = exposureRangeForRing(makeRing('orbital'));
    const great = exposureRangeForRing(makeRing('great'));
    const failing = exposureRangeForRing(
      withLightKind(makeRing('small'), 'artificial', { condition: 0.25 }),
    );
    const customClass = exposureRangeForRing(makeRing('orbital', { ringClass: 'exotic-custom' }));

    expect(orbital.maxLog2Lum).toBeGreaterThan(orbital.minLog2Lum);
    // Great rings with shadow plates span a wider dynamic range than sunlit orbitals.
    expect(great.maxLog2Lum - great.minLog2Lum).toBeGreaterThan(
      orbital.maxLog2Lum - orbital.minLog2Lum,
    );
    // Dim artificial lighting shifts the histogram window darker.
    expect(failing.minLog2Lum).toBeLessThan(orbital.minLog2Lum);
    // Open ring-class contract: unknown class names with identical physical specs get identical ranges.
    expect(customClass).toEqual(orbital);
  });

  it('shifts range with physical star luminosity', () => {
    const base = makeRing('orbital');
    const redDwarf = makeRing('orbital', {
      star: { ...base.star, starClass: 'red', luminositySun: 0.03 },
    });
    const whiteStar = makeRing('orbital', {
      star: { ...base.star, starClass: 'white', luminositySun: 6.0 },
    });
    const rRed = exposureRangeForRing(redDwarf);
    const rWhite = exposureRangeForRing(whiteStar);
    expect(rRed.minLog2Lum).toBeLessThan(rWhite.minLog2Lum);
    expect(rRed.maxLog2Lum).toBeLessThan(rWhite.maxLog2Lum);
    // Night dark-adaptation gain stays bounded across star luminosities (habitable irradiance
    // and sky nightGlow are normalized) while preserving minExposure <= maxExposure.
    expect(rRed.minExposure).toBeLessThanOrEqual(rRed.maxExposure);
    expect(rWhite.minExposure).toBeLessThanOrEqual(rWhite.maxExposure);
    expect(rRed.maxExposure).toBeCloseTo(
      DEFAULT_EXPOSURE_CONFIG.keyValue / 2 ** DEFAULT_MIN_EXPOSURE_LOG2,
      6,
    );
    expect(rWhite.maxExposure).toBeCloseTo(
      DEFAULT_EXPOSURE_CONFIG.keyValue / 2 ** DEFAULT_MIN_EXPOSURE_LOG2,
      6,
    );
  });

  it('caps night dark-adaptation gain well above the histogram floor while keeping dusk unclamped (#579)', () => {
    const nightLum = 0.0061; // ~sky nightGlow linear luminance (~ -7.35 EV)
    const duskLum = 0.25; // -2.0 EV shaded/dusk midground
    for (const id of ['great', 'orbital', 'tuned', 'small'] as const) {
      const range = exposureRangeForRing(makeRing(id));
      expect(range.minLog2Lum).toBeLessThanOrEqual(-8);
      // Unclamped at dusk/shaded midground.
      const duskTarget = computeHistogramTarget(
        buildLuminanceHistogram([{ luminance: duskLum }], range),
        { ...DEFAULT_EXPOSURE_CONFIG, ...range },
      );
      expect(duskTarget.targetExposure).toBeGreaterThan(DEFAULT_EXPOSURE_CONFIG.keyValue / 0.28);
      expect(duskTarget.targetExposure).toBeLessThan(DEFAULT_EXPOSURE_CONFIG.keyValue / 0.22);
      // Bounded at starry night sky luminance (never lifted ~80x to middle-grey daylight).
      const nightTarget = computeHistogramTarget(
        buildLuminanceHistogram([{ luminance: nightLum }], range),
        { ...DEFAULT_EXPOSURE_CONFIG, ...range },
      );
      expect(nightTarget.targetExposure).toBeCloseTo(range.maxExposure, 6);
      expect(nightTarget.targetExposure).toBeLessThanOrEqual(3.2);
      expect(nightTarget.targetExposure * nightLum).toBeLessThan(0.025);
    }
    const failing = exposureRangeForRing(
      withLightKind(makeRing('small'), 'artificial', { condition: 0.125 }),
    );
    const healthy = exposureRangeForRing(
      withLightKind(makeRing('small'), 'artificial', { condition: 1.0 }),
    );
    expect(failing.maxExposure).toBeGreaterThan(healthy.maxExposure);
    expect(failing.maxExposure).toBeLessThanOrEqual(4.5);

    // Daylight meadow slopes (~0.16 linear) stay grounded instead of auto-boosting >2.2x (#1073).
    const meadowRange = exposureRangeForRing(makeRing('small'));
    const meadowTarget = computeHistogramTarget(
      buildLuminanceHistogram([{ luminance: 0.16 }], meadowRange),
      { ...DEFAULT_EXPOSURE_CONFIG, ...meadowRange },
    );
    expect(DEFAULT_EXPOSURE_CONFIG.keyValue).toBeLessThanOrEqual(0.36);
    expect(meadowTarget.targetExposure).toBeLessThanOrEqual(2.2);
  });

  it('maps luminances monotonically into [0, 63] and rejects non-positive / non-finite samples', () => {
    const minL = -8;
    const maxL = 8;
    expect(luminanceToBin(0, minL, maxL)).toBe(-1);
    expect(luminanceToBin(-1, minL, maxL)).toBe(-1);
    expect(luminanceToBin(Number.NaN, minL, maxL)).toBe(-1);
    expect(luminanceToBin(Number.POSITIVE_INFINITY, minL, maxL)).toBe(-1);

    let prev = 0;
    for (let ev = -10; ev <= 10; ev += 0.25) {
      const bin = luminanceToBin(2 ** ev, minL, maxL);
      expect(bin).toBeGreaterThanOrEqual(prev);
      expect(bin).toBeLessThan(HISTOGRAM_BINS);
      prev = bin;
    }
    expect(luminanceToBin(2 ** -12, minL, maxL)).toBe(0);
    expect(luminanceToBin(2 ** 12, minL, maxL)).toBe(HISTOGRAM_BINS - 1);
    // Extreme star-disc emitters above cutoff are rejected even when passed raw.
    expect(luminanceToBin(2 ** 20, minL, maxL, 2 ** (maxL + 4))).toBe(-1);
  });

  it('uses stride 1 on small test targets and subsamples full-resolution frames by quality tier', () => {
    expect(histogramStrideForQuality('low', 128, 72)).toBe(1);
    expect(histogramStrideForQuality('high', 64, 64)).toBe(1);
    expect(histogramStrideForQuality('low', 1920, 1080)).toBeGreaterThanOrEqual(
      histogramStrideForQuality('high', 2560, 1440),
    );
    expect(histogramStrideForQuality('high', 2560, 1440)).toBeGreaterThanOrEqual(2);
  });
});

describe('exposure target from synthetic histogram (50th to 90th percentile)', () => {
  const range = { minLog2Lum: -8, maxLog2Lum: 8, minExposure: 1 / 4096, maxExposure: 4096 };
  const cfg = { ...DEFAULT_EXPOSURE_CONFIG, ...range };

  it('recovers keyValue / luminance for a uniform single-bin histogram', () => {
    const bin = 36;
    const bins = new Uint32Array(HISTOGRAM_BINS);
    bins[bin] = 10_000;
    const res = computeHistogramTarget(bins, cfg);
    const expectedLum = 2 ** binCenterLog2(bin, range.minLog2Lum, range.maxLog2Lum);
    expect(res.totalCount).toBe(10_000);
    expect(res.usedCount).toBeCloseTo(4_000, 5); // 90% - 50% = 40%
    expect(res.avgLuminance).toBeCloseTo(expectedLum, 6);
    expect(res.targetExposure).toBeCloseTo(cfg.keyValue / expectedLum, 6);
  });

  it('ignores pixels below the 50th percentile and above the 90th percentile', () => {
    // 50% deep shadow (bin 8), 40% lit midground (bin 34), 10% blazing glare (bin 63).
    const bins = new Uint32Array(HISTOGRAM_BINS);
    bins[8] = 500;
    bins[34] = 400;
    bins[63] = 100;
    const res = computeHistogramTarget(bins, cfg);
    const expectedLog2 = binCenterLog2(34, range.minLog2Lum, range.maxLog2Lum);
    expect(res.avgLog2Lum).toBeCloseTo(expectedLog2, 6);
    expect(res.targetExposure).toBeCloseTo(cfg.keyValue / 2 ** expectedLog2, 6);
  });

  it('averages linearly in log2 across bins straddling the 50th–90th window', () => {
    // 40% in bin 20, 30% in bin 30 (20% inside window [50, 70]), 30% in bin 40 (20% inside window [70, 90]).
    const bins = new Uint32Array(HISTOGRAM_BINS);
    bins[20] = 400;
    bins[30] = 300;
    bins[40] = 300;
    const res = computeHistogramTarget(bins, cfg);
    const expectedLog2 =
      0.5 * binCenterLog2(30, range.minLog2Lum, range.maxLog2Lum) +
      0.5 * binCenterLog2(40, range.minLog2Lum, range.maxLog2Lum);
    expect(res.avgLog2Lum).toBeCloseTo(expectedLog2, 6);
  });

  it('falls back to defaultExposure when the histogram is empty', () => {
    const bins = new Uint32Array(HISTOGRAM_BINS);
    const res = computeHistogramTarget(bins, cfg);
    expect(res.totalCount).toBe(0);
    expect(res.targetExposure).toBe(cfg.defaultExposure);
  });

  it('excludes pixels inside the star disc (and immediate aureole margin) from the histogram', () => {
    const sunDir = [0, 0.2, Math.sqrt(1 - 0.04)] as const;
    const starRadius = 0.01; // rad
    expect(isInsideStarDisc(sunDir, sunDir, 1, starRadius)).toBe(true);
    expect(isInsideStarDisc([0, 0.2, Math.sqrt(1 - 0.04)], sunDir, 0, starRadius)).toBe(false);
    expect(isInsideStarDisc([0, 0, -1], sunDir, 1, starRadius)).toBe(false);

    const groundDir = [0, -0.3, Math.sqrt(1 - 0.09)] as const;
    const withoutStar = Array.from({ length: 100 }, () => ({ luminance: 1.0, rayDir: groundDir }));
    const withStar = [
      ...withoutStar,
      // 30% of samples hitting the blazing star disc (more than the 10% top trim!)
      ...Array.from({ length: 45 }, () => ({ luminance: 200.0, rayDir: sunDir })),
    ];
    const hWithout = buildLuminanceHistogram(withoutStar, range, {
      sunDir,
      sunVisible: 1,
      angularRadiusRad: starRadius,
    });
    const hWith = buildLuminanceHistogram(withStar, range, {
      sunDir,
      sunVisible: 1,
      angularRadiusRad: starRadius,
    });
    expect(Array.from(hWith)).toEqual(Array.from(hWithout));
    expect(computeHistogramTarget(hWith, cfg).targetExposure).toBeCloseTo(
      computeHistogramTarget(hWithout, cfg).targetExposure,
      6,
    );
  });
});

describe('exposure adaptation speed (1 s up / 3 s down)', () => {
  it('has defaults of 1.0 s brightening (up) and 3.0 s darkening (down)', () => {
    expect(DEFAULT_EXPOSURE_CONFIG.adaptUpTauS).toBe(1.0);
    expect(DEFAULT_EXPOSURE_CONFIG.adaptDownTauS).toBe(3.0);
  });

  it('closes 1 - 1/e (~63.2%) of the log2 stop gap in 1 s when scene brightens (exposure drops)', () => {
    const start = 4.0;
    const target = 0.25; // 4 stops brighter scene
    const after1s = adaptExposure(start, target, 1.0);
    const frac = (Math.log2(after1s) - Math.log2(start)) / (Math.log2(target) - Math.log2(start));
    expect(frac).toBeCloseTo(1 - Math.exp(-1), 6);
  });

  it('closes 1 - 1/e (~63.2%) of the log2 stop gap in 3 s when scene darkens (exposure rises)', () => {
    const start = 0.25;
    const target = 4.0; // 4 stops darker scene
    const after3s = adaptExposure(start, target, 3.0);
    const frac = (Math.log2(after3s) - Math.log2(start)) / (Math.log2(target) - Math.log2(start));
    expect(frac).toBeCloseTo(1 - Math.exp(-1), 6);

    const after1s = adaptExposure(start, target, 1.0);
    const frac1s = (Math.log2(after1s) - Math.log2(start)) / (Math.log2(target) - Math.log2(start));
    expect(frac1s).toBeCloseTo(1 - Math.exp(-1 / 3), 6);
    expect(frac1s).toBeLessThan(1 - Math.exp(-1));
  });

  it('is frame-rate independent across fixed substep sizes', () => {
    const start = 2.0;
    const target = 0.125;
    let e60 = start;
    for (let i = 0; i < 60; i++) e60 = adaptExposure(e60, target, 1 / 60);
    let e120 = start;
    for (let i = 0; i < 120; i++) e120 = adaptExposure(e120, target, 1 / 120);
    const e1 = adaptExposure(start, target, 1.0);
    expect(e60).toBeCloseTo(e1, 5);
    expect(e120).toBeCloseTo(e1, 5);
  });

  it('holds steady on dt <= 0 and snaps when current exposure is invalid or zero', () => {
    expect(adaptExposure(1.5, 0.2, 0)).toBe(1.5);
    expect(adaptExposure(1.5, 0.2, -0.5)).toBe(1.5);
    expect(adaptExposure(0, 0.8, 1 / 60)).toBe(0.8);
    expect(adaptExposure(Number.NaN, 0.8, 1 / 60)).toBe(0.8);
  });

  it('guards non-finite inputs across exposureRangeForRing, luminanceToBin, isInsideStarDisc, and computeHistogramTarget', () => {
    const base = makeRing('orbital');
    const badRange = exposureRangeForRing(
      { ...base, star: { ...base.star, luminositySun: Number.NaN } },
      Number.NaN,
    );
    expect(Number.isFinite(badRange.minLog2Lum)).toBe(true);
    expect(Number.isFinite(badRange.maxLog2Lum)).toBe(true);
    expect(badRange.minExposure).toBeGreaterThan(0);
    expect(badRange.maxExposure).toBeGreaterThanOrEqual(badRange.minExposure);

    expect(histogramStrideForQuality('low', Number.NaN, 1080)).toBe(1);
    expect(luminanceToBin(1, Number.NaN, 8)).toBe(-1);
    expect(luminanceToBin(1, -8, Number.POSITIVE_INFINITY)).toBe(-1);
    expect(luminanceToBin(1, -8, 8, Number.NaN)).toBeGreaterThanOrEqual(0);
    expect(isInsideStarDisc([0, 0, 1], [0, 0, 1], 1, 0.05, Number.NaN)).toBe(true);

    const bins = new Float64Array(HISTOGRAM_BINS);
    bins[20] = 100;
    bins[21] = Number.NaN;
    const res = computeHistogramTarget(bins, {
      ...DEFAULT_EXPOSURE_CONFIG,
      ...badRange,
      minExposure: 4,
      maxExposure: 0.5, // inverted limits must not yield NaN
      lowPercentile: Number.NaN,
    });
    expect(Number.isFinite(res.targetExposure)).toBe(true);
    expect(res.targetExposure).toBeGreaterThanOrEqual(0.5);
    expect(res.targetExposure).toBeLessThanOrEqual(4);
  });

  it('prevents collinear overflow in isInsideStarDisc and extreme log2/bin overflow in computeHistogramTarget (#970)', () => {
    expect(isInsideStarDisc([1e200, 0, 0], [1e200, 0, 0], 1, 0.05)).toBe(true);
    expect(isInsideStarDisc([-1e200, 0, 0], [1e200, 0, 0], 1, 0.05)).toBe(false);

    const bins = new Float64Array(HISTOGRAM_BINS);
    bins[32] = 1e308;
    bins[33] = 1e308;
    const res = computeHistogramTarget(bins, {
      ...DEFAULT_EXPOSURE_CONFIG,
      minLog2Lum: -2000,
      maxLog2Lum: 2000,
      minExposure: Number.NaN,
      maxExposure: Number.NaN,
    });
    expect(Number.isFinite(res.targetExposure)).toBe(true);
    expect(res.targetExposure).toBeGreaterThan(0);
    expect(Number.isFinite(res.avgLog2Lum)).toBe(true);
    expect(Number.isFinite(res.avgLuminance)).toBe(true);
    expect(Number.isFinite(res.totalCount)).toBe(true);
    expect(Number.isFinite(res.usedCount)).toBe(true);
    expect(res.usedCount).toBeGreaterThan(0);
  });

  it('clamps sceneTex bounds and positive stride in exposure.wgsl (#1671)', () => {
    expect(EXPOSURE_HISTOGRAM_WGSL).toContain(
      'let stride = max(u32(max(params.sampling.z, 1.0)), 1u);',
    );
    expect(EXPOSURE_HISTOGRAM_WGSL).toContain('let texDims = textureDimensions(sceneTex, 0);');
    expect(EXPOSURE_HISTOGRAM_WGSL).toContain(
      'let width = min(u32(max(params.sampling.x, 0.0)), texDims.x);',
    );
    expect(EXPOSURE_HISTOGRAM_WGSL).toContain(
      'let height = min(u32(max(params.sampling.y, 0.0)), texDims.y);',
    );
  });

  it('orders exposure clamp bounds in EXPOSURE_REDUCE_WGSL and guards nullish/prototype inputs', () => {
    expect(EXPOSURE_REDUCE_WGSL).toContain('let loExp = min(params.limits.y, params.limits.z);');
    expect(EXPOSURE_REDUCE_WGSL).toContain('let hiExp = max(params.limits.y, params.limits.z);');
    expect(EXPOSURE_REDUCE_WGSL).not.toContain(', params.limits.y, params.limits.z)');

    const nullRange = exposureRangeForRing(null as unknown as RingSpec);
    expect(Number.isFinite(nullRange.minLog2Lum)).toBe(true);
    expect(nullRange.maxExposure).toBeGreaterThanOrEqual(nullRange.minExposure);

    expect(histogramStrideForQuality('toString' as never, 1920, 1080)).toBe(32);
    expect(isInsideStarDisc(null as never, [0, 0, 1], 1, 0.05)).toBe(false);
    expect(isInsideStarDisc([0, 0, 1], null as never, 1, 0.05)).toBe(false);

    const emptyHist = buildLuminanceHistogram([null as never, { luminance: 1.0 }], nullRange);
    expect(emptyHist.reduce((a, b) => a + b, 0)).toBe(1);
    expect(buildLuminanceHistogram(null as never, nullRange).every((v) => v === 0)).toBe(true);

    const fallbackTarget = computeHistogramTarget(null as never, null as never);
    expect(Number.isFinite(fallbackTarget.targetExposure)).toBe(true);
    expect(fallbackTarget.totalCount).toBe(0);
  });

  it('uses (16, 2, 1) x 1x8 tiled histogram layout preserving 16x16 tile coverage and odd-size sampling', () => {
    expect(HISTOGRAM_BINS).toBe(64);
    expect(HISTOGRAM_WORKGROUP_X).toBe(16);
    expect(HISTOGRAM_WORKGROUP_Y).toBe(16);
    expect(EXPOSURE_HISTOGRAM_WGSL).toContain('@workgroup_size(16, 2, 1)');
    expect(EXPOSURE_HISTOGRAM_WGSL).toContain('atomicStore(&localHist[li + 32u], 0u);');
    expect(EXPOSURE_HISTOGRAM_WGSL).toContain('atomicAdd(&histogram[li + 32u], c1);');
    expect(EXPOSURE_HISTOGRAM_WGSL).toContain('for (var oy: u32 = 0u; oy < 8u; oy = oy + 1u)');
    expect(EXPOSURE_HISTOGRAM_WGSL).toContain('atomicAdd(&localHist[lastBin], lastCnt);');

    // Every sample coordinate covered by the tiled (16, 2, 1) x (1, 8) dispatch must match
    // the full-grid sample coordinates (x = sx * stride, y = sy * stride) 1-for-1.
    for (const [w, h, stride] of [
      [1279, 721, 1],
      [1279, 721, 3],
      [2560, 1440, 2],
    ] as const) {
      const sampleW = Math.ceil(w / stride);
      const sampleH = Math.ceil(h / stride);
      const wgX = Math.ceil(sampleW / HISTOGRAM_WORKGROUP_X);
      const wgY = Math.ceil(sampleH / HISTOGRAM_WORKGROUP_Y);
      const seen = new Uint8Array(w * h);
      let covered = 0;
      let duplicates = 0;
      for (let wy = 0; wy < wgY; wy++) {
        for (let wx = 0; wx < wgX; wx++) {
          for (let ly = 0; ly < 2; ly++) {
            for (let lx = 0; lx < 16; lx++) {
              const pxX = (wx * 16 + lx) * stride;
              const basePy = (wy * 2 + ly) * (8 * stride);
              if (pxX >= w) continue;
              for (let oy = 0; oy < 8; oy++) {
                const py = basePy + oy * stride;
                if (py >= h) break;
                const idx = py * w + pxX;
                if (seen[idx] !== 0) duplicates++;
                seen[idx] = 1;
                covered++;
              }
            }
          }
        }
      }
      expect(duplicates).toBe(0);
      expect(covered).toBe(sampleW * sampleH);
    }
  });

  it('deduplicates unchanged ExposureStage uniform uploads (#6261)', () => {
    let writeCount = 0;
    const device = {
      createBuffer: () => ({ destroy() {} }),
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createShaderModule: () => ({}),
      createComputePipeline: () => ({}),
      createBindGroup: () => ({}),
      queue: {
        writeBuffer(buf: { label?: string }) {
          if (buf !== undefined) writeCount++;
        },
      },
    } as unknown as GPUDevice;

    const stage = new ExposureStage(device);
    const writesAtInit = writeCount;
    const baseOpts = {
      frameUniforms: {} as GPUBuffer,
      sceneView: {} as GPUTextureView,
      width: 1920,
      height: 1080,
      stride: 32,
      dtS: 0.016,
      starAngularRadiusRad: 0,
      range: { minLog2Lum: -8, maxLog2Lum: 8, minExposure: 0.01, maxExposure: 10 },
    };

    stage.prepare(baseOpts);
    expect(stage.lastUploadedBytes).toBe(80);
    expect(writeCount).toBe(writesAtInit + 1);

    // Second frame clears #needsReset (p[15]: 1 -> 0), uploading once more.
    stage.prepare(baseOpts);
    expect(stage.lastUploadedBytes).toBe(80);
    expect(writeCount).toBe(writesAtInit + 2);

    // Steady-state identical frame skips redundant writeBuffer.
    stage.prepare(baseOpts);
    expect(stage.lastUploadedBytes).toBe(0);
    expect(writeCount).toBe(writesAtInit + 2);

    // Changing dtS triggers an upload again.
    stage.prepare({ ...baseOpts, dtS: 0.032 });
    expect(stage.lastUploadedBytes).toBe(80);
    expect(writeCount).toBe(writesAtInit + 3);

    stage.destroy();
    expect(stage.lastUploadedBytes).toBe(0);
  });
});

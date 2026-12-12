import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import {
  buildSkirtIndices,
  computeSkirtRange,
  horizonSkirtOneillBandPairCount,
  isHorizonSkirtPosInOneillWindow,
  packSkirtUniforms,
  SKIRT_ANGULAR_SEGS,
  SKIRT_BIAS_BASE_M,
  SKIRT_BIAS_SLOPE,
  SKIRT_HDR_CAP,
  SKIRT_INDEX_COUNT,
  SKIRT_OUTER_HIGH_ALT_MAX_M,
  SKIRT_OUTER_MAX_M,
  SKIRT_RADIAL_RINGS,
  SKIRT_UNIFORM_FLOATS,
  SKIRT_UNIQUE_VERTEX_COUNT,
  SKIRT_VERTEX_COUNT,
} from './geometry.ts';

describe('horizon-skirt geometry', () => {
  it('computes bounded exponential radial spans across ring presets and indexed grid topology', () => {
    for (const preset of [
      presets.small,
      presets.bishop,
      presets.tuned,
      presets.great,
      presets.orbital,
    ]) {
      const spec = ringSpecFromName('amber-hollow', preset).spec;
      const range = computeSkirtRange(spec);
      expect(range.innerM).toBeGreaterThan(0);
      expect(range.outerM).toBeGreaterThan(range.innerM);
      expect(range.outerM).toBeLessThanOrEqual(SKIRT_OUTER_MAX_M);
      expect(range.outerM).toBeLessThanOrEqual(spec.circumferenceM * 0.25);
      expect(range.logRatio).toBeCloseTo(Math.log(range.outerM / range.innerM), 10);
    }
    expect(SKIRT_VERTEX_COUNT).toBe(SKIRT_ANGULAR_SEGS * SKIRT_RADIAL_RINGS * 6);
    expect(SKIRT_INDEX_COUNT).toBe(SKIRT_VERTEX_COUNT);
    expect(SKIRT_UNIQUE_VERTEX_COUNT).toBe((SKIRT_ANGULAR_SEGS + 1) * (SKIRT_RADIAL_RINGS + 1));

    const indices = buildSkirtIndices();
    expect(indices).toBeInstanceOf(Uint16Array);
    expect(indices.length).toBe(SKIRT_INDEX_COUNT);
    let minIdx = Number.POSITIVE_INFINITY;
    let maxIdx = -1;
    const seen = new Uint8Array(SKIRT_UNIQUE_VERTEX_COUNT);
    for (let i = 0; i < indices.length; i++) {
      const idx = indices[i] as number;
      if (idx < minIdx) minIdx = idx;
      if (idx > maxIdx) maxIdx = idx;
      seen[idx] = 1;
    }
    expect(minIdx).toBe(0);
    expect(maxIdx).toBe(SKIRT_UNIQUE_VERTEX_COUNT - 1);
    expect(seen.every((v) => v === 1)).toBe(true);
    // Quad 0: (ri=0, ai=0)-(1,0)-(1,1) and (0,0)-(1,1)-(0,1).
    const stride = SKIRT_ANGULAR_SEGS + 1;
    expect(Array.from(indices.subarray(0, 6))).toEqual([0, stride, stride + 1, 0, stride + 1, 1]);
    // 16-column strip tiling advances radially (ri=1, ai=0) at quad 16 before wrapping to ai=16.
    expect(Array.from(indices.subarray(16 * 6, 16 * 6 + 6))).toEqual([
      stride,
      2 * stride,
      2 * stride + 1,
      stride,
      2 * stride + 1,
      stride + 1,
    ]);
  });

  it('reduces camSNorm in float64 across the ts0 = 0 seam and clamps rim offsets on presets.great', () => {
    const spec = ringSpecFromName('amber-hollow', presets.great).spec;
    const out = new Float32Array(SKIRT_UNIFORM_FLOATS);
    const tiles = Math.round(spec.circumferenceM / 64);
    packSkirtUniforms(spec, { ts0: tiles, s: 0, u: 12_500, h: 420 }, 16_384, 32, 14, out);
    expect(out[0]).toBe(0);
    expect(out[1]).toBe(420);
    expect(out[2]).toBe(Math.fround(-0.5 * spec.widthM - 12_500));
    expect(out[3]).toBe(Math.fround(0.5 * spec.widthM - 12_500));
    // Near the rim wall on presets.great, float64 subtraction preserves sub-metre distance before f32 store.
    const nearRim = new Float32Array(SKIRT_UNIFORM_FLOATS);
    packSkirtUniforms(
      spec,
      { ts0: 0, s: 0, u: 0.5 * spec.widthM - 50, h: 420 },
      16_384,
      32,
      14,
      nearRim,
    );
    expect(nearRim[3]).toBe(50);
    expect(out[6]).toBeCloseTo(12_500 / (0.5 * spec.widthM), 6);
    expect(out[10]).toBe(SKIRT_BIAS_BASE_M);
    expect(out[11]).toBe(Math.fround(SKIRT_BIAS_SLOPE));
    expect(out[12]).toBeCloseTo(1 / 16_384, 10);
    expect(out[13]).toBeCloseTo(1 / 32, 10);
    expect(out[14]).toBe(14);
    expect(out[15]).toBe(spec.atmosphere.density > 0 ? 1 : 0);
    for (let i = 0; i < SKIRT_UNIFORM_FLOATS; i++) {
      expect(Number.isFinite(out[i])).toBe(true);
    }
  });

  it('sanitizes non-finite and non-positive inputs in computeSkirtRange and packSkirtUniforms (#707)', () => {
    const base = ringSpecFromName('amber-hollow', presets.great).spec;
    const badRing = {
      ...base,
      circumferenceM: Number.NaN,
      widthM: 0,
      atmosphere: {
        ...base.atmosphere,
        density: Number.NaN,
        tintRGB: [Number.NaN, 0.5, Number.POSITIVE_INFINITY] as [number, number, number],
      },
    };
    const range = computeSkirtRange(badRing);
    expect(Number.isFinite(range.innerM)).toBe(true);
    expect(Number.isFinite(range.outerM)).toBe(true);
    expect(Number.isFinite(range.logRatio)).toBe(true);

    const out = new Float32Array(SKIRT_UNIFORM_FLOATS);
    packSkirtUniforms(
      badRing,
      { ts0: Number.NaN, s: Number.POSITIVE_INFINITY, u: Number.NaN, h: Number.NEGATIVE_INFINITY },
      0,
      Number.NaN,
      Number.NaN,
      out,
      { biasBaseM: Number.NaN, biasSlope: Number.POSITIVE_INFINITY },
    );
    for (let i = 0; i < SKIRT_UNIFORM_FLOATS; i++) {
      expect(Number.isFinite(out[i])).toBe(true);
    }
    expect(out[15]).toBe(0);
  });

  it('guards nullish ring, camPos, atmosphere, and negative tintRGB without throwing', () => {
    const range = computeSkirtRange(null as never);
    expect(Number.isFinite(range.innerM)).toBe(true);
    expect(Number.isFinite(range.outerM)).toBe(true);

    const out = new Float32Array(SKIRT_UNIFORM_FLOATS);
    packSkirtUniforms(null as never, null as never, 64, 16, 4, out);
    expect(out.every(Number.isFinite)).toBe(true);
    expect(out[0]).toBeGreaterThanOrEqual(0);
    expect(out[0]).toBeLessThan(1);

    const base = ringSpecFromName('amber-hollow', presets.small).spec;
    const negTintRing = {
      ...base,
      atmosphere: { ...base.atmosphere, tintRGB: [-1, -2, 0.5] as [number, number, number] },
    };
    packSkirtUniforms(negTintRing, { ts0: 0, s: 0, u: 0, h: 10 }, 64, 16, 4, out);
    expect(out[16]).toBe(0);
    expect(out[17]).toBe(0);
    expect(out[18]).toBe(0.5);
  });

  it('packs Option B O-Neill window bandPairs into out[20] while keeping open rings and Option A at 0 (#2219)', () => {
    const open = ringSpecFromName('amber-hollow', presets.small).spec;
    const out = new Float32Array(SKIRT_UNIFORM_FLOATS);
    packSkirtUniforms(open, { ts0: 0, s: 0, u: 0, h: 10 }, 64, 16, 4, out);
    expect(out[20]).toBe(0);

    const optA = {
      ...open,
      ends: 'caps' as const,
      bands: 1,
      radiusM: 3_200,
      circumferenceM: 20_480,
    };
    packSkirtUniforms(optA, { ts0: 0, s: 0, u: 0, h: 10 }, 64, 16, 4, out);
    expect(out[20]).toBe(0);

    const optB = {
      ...open,
      ends: 'caps' as const,
      bands: 6,
      radiusM: 3_200,
      circumferenceM: 20_480,
    };
    packSkirtUniforms(optB, { ts0: 0, s: 0, u: 0, h: 10 }, 64, 16, 4, out);
    expect(out[20]).toBe(3);
  });

  it('packs terrain-aware innerMinM, nearFloorH, and nearReleaseM cleanly across open and O-Neill rings', () => {
    const small = ringSpecFromName('delvor-furraszen', presets.small).spec;
    const out = new Float32Array(SKIRT_UNIFORM_FLOATS);
    packSkirtUniforms(small, { ts0: 0, s: 0, u: 0, h: 229 }, 4096, 64, 12, out, {
      terrain: { innerMinM: 14_000, nearFloorH: -267, nearReleaseM: 24_000 },
    });
    expect(out[8]).toBe(14_000);
    expect(out[9]).toBeCloseTo(Math.log(SKIRT_OUTER_MAX_M / 14_000), 5);
    expect(out[21]).toBe(-267);
    expect(out[22]).toBe(24_000);
    expect(out[23]).toBe(1);

    // Compact O'Neill cylinder clamps innerMinM <= 0.5 * outerM and nearReleaseM <= 0.65 * outerM.
    const oneill = {
      ...small,
      ends: 'caps' as const,
      bands: 6,
      radiusM: 3_200,
      circumferenceM: 20_480,
    };
    const range = computeSkirtRange(oneill);
    packSkirtUniforms(oneill, { ts0: 0, s: 0, u: 0, h: 200 }, 512, 32, 9, out, {
      terrain: { innerMinM: 14_000, nearFloorH: -250, nearReleaseM: 24_000 },
    });
    expect(out[8]).toBeCloseTo(range.outerM * 0.5, 4);
    expect(out[9]).toBeCloseTo(Math.log(range.outerM / (range.outerM * 0.5)), 5);
    expect(out[20]).toBe(3);
    expect(out[21]).toBe(-250);
    expect(out[22]).toBeCloseTo(range.outerM * 0.65, 4);
    expect(out[23]).toBe(1);

    // Standalone (no terrain occlusion): preserves exact default innerM and inactive band.yzw = 0.
    packSkirtUniforms(small, { ts0: 0, s: 0, u: 0, h: 229 }, 4096, 64, 12, out, { terrain: null });
    expect(out[8]).toBe(computeSkirtRange(small).innerM);
    expect(out[21]).toBe(0);
    expect(out[22]).toBe(0);
    expect(out[23]).toBe(0);

    // Defaulted oneill-banded-v1 (ends: 'caps', omitted bands) normalizes to 3 pairs (3L+3W)
    // and wraps multi-tile RingPos cleanly across circumferenceM.
    const defaultedOptB = {
      ...small,
      ends: 'caps' as const,
      generator: 'oneill-banded-v1' as const,
      radiusM: 3_200,
      circumferenceM: 20_480,
    };
    const optA = { ...defaultedOptB, bands: 1, generator: 'oneill-habitat-v1' as const };
    expect(SKIRT_HDR_CAP).toBe(8);
    expect(horizonSkirtOneillBandPairCount(small)).toBe(0);
    expect(horizonSkirtOneillBandPairCount(optA)).toBe(0);
    expect(horizonSkirtOneillBandPairCount(defaultedOptB)).toBe(3);
    expect(horizonSkirtOneillBandPairCount({ ...defaultedOptB, bands: 3 })).toBe(3);
    expect(
      horizonSkirtOneillBandPairCount({
        ends: 'caps',
        bands: Number.NaN,
        generator: ' Oneill-Banded-V1 ',
      }),
    ).toBe(3);
    expect(isHorizonSkirtPosInOneillWindow(defaultedOptB, { ts0: 16, s: 0 })).toBe(false);
    expect(isHorizonSkirtPosInOneillWindow(defaultedOptB, { ts0: 64, s: 0 })).toBe(true);
    expect(isHorizonSkirtPosInOneillWindow(defaultedOptB, { ts0: 384, s: 0 })).toBe(true);
    const hugeExactMultiple = 5 * 2 ** 1018;
    expect(Number.isFinite(hugeExactMultiple)).toBe(true);
    expect(Number.isFinite(hugeExactMultiple * 64)).toBe(false);
    expect(
      isHorizonSkirtPosInOneillWindow(defaultedOptB, { ts0: hugeExactMultiple, s: 4_096 }),
    ).toBe(true);
    expect(
      isHorizonSkirtPosInOneillWindow(defaultedOptB, { ts0: hugeExactMultiple, s: 1_024 }),
    ).toBe(false);
    expect(isHorizonSkirtPosInOneillWindow(optA, { ts0: 64, s: 0 })).toBe(false);
    packSkirtUniforms(defaultedOptB, { ts0: 0, s: 0, u: 0, h: 10 }, 64, 16, 4, out);
    expect(out[20]).toBe(3);
  });

  it('extends outer horizon range smoothly above 5 km altitude and packs arch convergence uniforms (#5361)', () => {
    const small = ringSpecFromName('harza-kelsun-viste', presets.small).spec;
    expect(computeSkirtRange(small, 0).outerM).toBe(SKIRT_OUTER_MAX_M);
    expect(computeSkirtRange(small, 5_000).outerM).toBe(SKIRT_OUTER_MAX_M);
    expect(computeSkirtRange(small, Number.NaN).outerM).toBe(SKIRT_OUTER_MAX_M);

    const at50km = computeSkirtRange(small, 50_000);
    expect(at50km.outerM).toBeGreaterThan(1_500_000);
    expect(at50km.outerM).toBeLessThanOrEqual(SKIRT_OUTER_HIGH_ALT_MAX_M);

    const at150km = computeSkirtRange(small, 150_000);
    expect(at150km.outerM).toBe(SKIRT_OUTER_HIGH_ALT_MAX_M);

    // Compact rings still remain clamped to 0.25 * circumferenceM even at extreme altitude.
    const bishop = ringSpecFromName('amber-hollow', presets.bishop).spec;
    expect(computeSkirtRange(bishop, 150_000).outerM).toBeLessThanOrEqual(
      bishop.circumferenceM * 0.25,
    );

    const out = new Float32Array(SKIRT_UNIFORM_FLOATS);
    packSkirtUniforms(small, { ts0: 0, s: 0, u: 0, h: 50_000 }, 1024, 128, 7, out, {
      terrain: { innerMinM: 40_000, nearFloorH: -120, nearReleaseM: 550_000 },
      hasHifiSky: true,
    });
    expect(out[25] ?? 0).toBeCloseTo(at50km.outerM, 1);
    expect(out[19] ?? 0).toBeCloseTo(1 / at50km.outerM, 8);
    expect(out[24] ?? 0).toBeGreaterThanOrEqual(550_000 * 1.25 - 1);
    expect(out[24] ?? 0).toBeLessThan(out[25] ?? 0);
    expect(out[26]).toBeGreaterThanOrEqual(0.05);
    expect(out[27]).toBe(1);

    // M1 fallback leaves hasHifiSky = 0 and archStarLum = 1, even with non-finite star luminosity.
    const nanLumRing = {
      ...small,
      star: { ...small.star, luminositySun: Number.NaN },
    };
    packSkirtUniforms(nanLumRing, { ts0: 0, s: 0, u: 0, h: 50_000 }, 1024, 128, 7, out, {
      hasHifiSky: false,
    });
    expect(out[26]).toBe(1);
    expect(out[27]).toBe(0);
    packSkirtUniforms(nanLumRing, { ts0: 0, s: 0, u: 0, h: 50_000 }, 1024, 128, 7, out, {
      hasHifiSky: true,
    });
    expect(out[26]).toBe(1);
    expect(out[27]).toBe(1);
  });
});

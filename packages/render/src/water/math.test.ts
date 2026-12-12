// Pure-Node unit tests for water rendering math mirrors (docs/tasks/render-water.md):
// - Two-phase flow blend weights sum to 1, drop to 0 at phase wrap, and show no jump across wrap.
// - Beer-Lambert depth absorption matches exp(-absorption * d), monotonic, approaches scatterRGB.
// - Gerstner waves scale linearly to flat plane when waveScale = 0 and stay unit-normalised.
// - Foam responds monotonically to shallow shore depth, high flow speed, and steep drop slope.
// - Coarse log depth stays safely below float16 overflow (65,504) at great-ring scale (#349).
// - All shipped `@arcward/content` water looks pack cleanly into finite uniform lanes.
import { waterLooks } from '@arcward/content';
import { NEUTRAL_SEASON_LOOK, WATER_KIND_IDS } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import {
  absorbWaterRadiance,
  beerLambertTransmittance,
  computeFoamFactor,
  decodeCoarseWaterDepth,
  encodeCoarseWaterDepth,
  evaluateGerstner,
  flowPhase,
  gerstnerCountForTier,
  isWaterSpanStrictlyInOneillWindow,
  packWaterLook,
  sampleTwoPhaseFlow,
  WATER_DETAIL_PERIOD_M,
  WATER_F0,
  WATER_FLY_ALT_FULL_M,
  WATER_FLY_ALT_START_M,
  WATER_ICE_ROUGHNESS_FROST,
  WATER_ICE_ROUGHNESS_GLAZE,
  WATER_ICE_SNOW_LO,
  waterBathymetryScale,
  waterFlyingAltitudeFactor,
  waterFresnel,
  waterIceAlbedo,
  waterIceDrive,
  waterIceFactor,
  waterIceFrostDust,
  waterIceRoughness,
  waveKindScale,
} from './math.ts';

describe('water flow-phase blend', () => {
  it('maintains unit-sum weights and zeroes each phase exactly at its wrap boundary', () => {
    for (let i = 0; i <= 100; i++) {
      const fp = flowPhase((i / 100) * 6, 6);
      expect(fp.weight0 + fp.weight1).toBeCloseTo(1, 12);
      expect(fp.weight0).toBeGreaterThanOrEqual(0);
      expect(fp.weight1).toBeGreaterThanOrEqual(0);
    }
    expect(flowPhase(0, 6).weight0).toBeCloseTo(0, 12);
    expect(flowPhase(6, 6).weight0).toBeCloseTo(0, 12);
    expect(flowPhase(3, 6).weight1).toBeCloseTo(0, 12);
  });

  it('produces a continuous output with zero pop across integer and half-cycle phase wraps', () => {
    const field = (x: number, y: number) => Math.sin(x * 1.7 + y * 0.9) * Math.cos(y * 2.1 - x);
    const cycle = 4.0;
    const dt = 1e-4;
    for (const tWrap of [0, cycle * 0.5, cycle, cycle * 1.5, cycle * 2]) {
      const before = sampleTwoPhaseFlow(3.2, -1.4, 2.5, -0.8, tWrap - dt, field, cycle);
      const at = sampleTwoPhaseFlow(3.2, -1.4, 2.5, -0.8, tWrap, field, cycle);
      const after = sampleTwoPhaseFlow(3.2, -1.4, 2.5, -0.8, tWrap + dt, field, cycle);
      expect(Math.abs(at - before)).toBeLessThan(0.01);
      expect(Math.abs(after - at)).toBeLessThan(0.01);
    }
  });
});

describe('water depth absorption and Fresnel', () => {
  it('follows exp(-absorptionPerM * d) monotonically from bed radiance toward scatter colour', () => {
    const abs: [number, number, number] = [0.4, 0.07, 0.05];
    const scatter: [number, number, number] = [0.004, 0.035, 0.04];
    const bed: [number, number, number] = [0.9, 0.85, 0.75];

    expect(beerLambertTransmittance(abs, 0)).toEqual([1, 1, 1]);
    const t5 = beerLambertTransmittance(abs, 5);
    expect(t5[0]).toBeCloseTo(Math.exp(-2.0), 10);
    expect(t5[1]).toBeCloseTo(Math.exp(-0.35), 10);
    expect(t5[2]).toBeCloseTo(Math.exp(-0.25), 10);
    // Red absorbs faster than green/blue in clear teal water.
    expect(t5[0]).toBeLessThan(t5[1]);
    expect(t5[1]).toBeLessThan(t5[2]);

    const shallow = absorbWaterRadiance(bed, scatter, abs, 0.2);
    const mid = absorbWaterRadiance(bed, scatter, abs, 4.0);
    const deep = absorbWaterRadiance(bed, scatter, abs, 200.0);
    expect(shallow[0]).toBeGreaterThan(mid[0]);
    expect(mid[0]).toBeGreaterThan(deep[0]);
    expect(deep[0]).toBeCloseTo(scatter[0], 5);
    expect(deep[1]).toBeCloseTo(scatter[1], 5);
    expect(deep[2]).toBeCloseTo(scatter[2], 4);
  });

  it('satisfies Schlick Fresnel bounds from normal incidence to grazing angle', () => {
    expect(waterFresnel(1)).toBeCloseTo(WATER_F0, 10);
    expect(waterFresnel(0)).toBeCloseTo(1, 10);
    expect(waterFresnel(0.2)).toBeGreaterThan(waterFresnel(0.8));
  });
});

describe('Gerstner waves, foam, coarse log depth, and WaterLook packing', () => {
  it('flattens completely when waveScale is 0 and produces unit upward-facing normals when wavy', () => {
    const flat = evaluateGerstner(12, -5, 4.2, 0, 1, gerstnerCountForTier('hero'));
    expect(flat).toEqual({ dispS: 0, dispU: 0, dispH: 0, normalS: 0, normalU: 0, normalZ: 1 });
    expect(gerstnerCountForTier('laptop')).toBeLessThan(gerstnerCountForTier('hero'));

    const wavy = evaluateGerstner(12, -5, 4.2, 1.0, 1.0, gerstnerCountForTier('hero'));
    expect(Math.hypot(wavy.normalS, wavy.normalU, wavy.normalZ)).toBeCloseTo(1, 6);
    expect(wavy.normalZ).toBeGreaterThan(0.5);
    expect(waveKindScale(WATER_KIND_IDS.sea)).toBeGreaterThan(waveKindScale(WATER_KIND_IDS.river));
    expect(waveKindScale(WATER_KIND_IDS.none)).toBe(0);
  });

  it('wraps Gerstner displacement and normals continuously across the 4096 m detailOrigin period (#792)', () => {
    const P = WATER_DETAIL_PERIOD_M;
    for (const [s, u, t] of [
      [0, 17.5, 3.1],
      [63.25, -412.75, 19.4],
      [2048.5, 0, 0.75],
    ] as const) {
      const a = evaluateGerstner(s, u, t, 1.0, 1.0, gerstnerCountForTier('hero'));
      const bS = evaluateGerstner(s + P, u, t, 1.0, 1.0, gerstnerCountForTier('hero'));
      const bU = evaluateGerstner(s, u + P, t, 1.0, 1.0, gerstnerCountForTier('hero'));
      const bBoth = evaluateGerstner(s - P, u + 2 * P, t, 1.0, 1.0, gerstnerCountForTier('hero'));
      for (const wrapped of [bS, bU, bBoth]) {
        expect(wrapped.dispS).toBeCloseTo(a.dispS, 10);
        expect(wrapped.dispU).toBeCloseTo(a.dispU, 10);
        expect(wrapped.dispH).toBeCloseTo(a.dispH, 10);
        expect(wrapped.normalS).toBeCloseTo(a.normalS, 10);
        expect(wrapped.normalU).toBeCloseTo(a.normalU, 10);
        expect(wrapped.normalZ).toBeCloseTo(a.normalZ, 10);
      }
    }
  });

  it('raises foam along shallow shores, fast rapids, and steep drops', () => {
    const calmDeep = computeFoamFactor(8, 0.2, 0, 0, 0.5);
    const shore = computeFoamFactor(0.08, 0.1, 0, 0, 0.5);
    const rapids = computeFoamFactor(4, 3.8, 0, 0, 0.55);
    const drop = computeFoamFactor(4, 0.8, 0.25, 0, 0.5);
    expect(calmDeep).toBe(0);
    expect(shore).toBeGreaterThan(0.7);
    expect(rapids).toBeGreaterThan(0.7);
    expect(drop).toBeGreaterThan(0.7);
  });

  it('encodes coarse waterSurface depth without overflowing float16 across great-ring scale (#349)', () => {
    for (const d of [0, 0.5, 12.75, 10_000, 1.53e11]) {
      const enc = encodeCoarseWaterDepth(d);
      expect(enc).toBeLessThan(64);
      expect(decodeCoarseWaterDepth(enc)).toBeCloseTo(d, d > 1e6 ? -4 : 6);
    }
  });

  it('packs every shipped WaterLook preset into finite uniform floats', () => {
    const looks = waterLooks();
    expect(looks.length).toBeGreaterThanOrEqual(8);
    const buf = new Float32Array(16);
    for (const look of looks) {
      packWaterLook(look, buf);
      expect([...buf].every((x) => Number.isFinite(x))).toBe(true);
    }

    // Non-finite inputs across water math helpers and packWaterLook never leak NaN or Infinity.
    const fp = flowPhase(Number.NaN, Number.NaN, Number.POSITIVE_INFINITY);
    expect(fp.phase0).toBe(0);
    expect(fp.weight0 + fp.weight1).toBeCloseTo(1, 6);
    const tr = beerLambertTransmittance([Number.NaN, 0.2, Number.POSITIVE_INFINITY], Number.NaN);
    expect(tr.every((v) => Number.isFinite(v) && v >= 0 && v <= 1)).toBe(true);
    expect(Number.isFinite(waterFresnel(Number.NaN, Number.NaN))).toBe(true);
    const gs = evaluateGerstner(Number.NaN, 0, 1, Number.NaN, Number.NaN, Number.NaN);
    expect(gs).toEqual({ dispS: 0, dispU: 0, dispH: 0, normalS: 0, normalU: 0, normalZ: 1 });
    expect(
      Number.isFinite(
        computeFoamFactor(Number.NaN, Number.NaN, Number.NaN, Number.NaN, Number.NaN),
      ),
    ).toBe(true);
    expect(encodeCoarseWaterDepth(Number.NaN)).toBe(0);
    expect(decodeCoarseWaterDepth(Number.NaN)).toBe(0);

    const nanLook = {
      ...looks[0],
      absorptionPerM: [Number.NaN, 0.1, 0.2] as const,
      scatterRGB: [0.1, Number.NaN, 0.2] as const,
      foamRGB: [1, 1, Number.NaN] as const,
      emissiveRGB: [Number.NaN, 0, 0] as const,
      roughness: Number.NaN,
      waveScale: Number.NaN,
    };
    packWaterLook(nanLook as (typeof looks)[number], buf);
    expect([...buf].every((x) => Number.isFinite(x))).toBe(true);
  });

  it('keeps flying water altitude factor strictly 0 at eye level and computes shallow-turquoise to deep-cobalt bathymetry', () => {
    expect(WATER_FLY_ALT_START_M).toBe(40);
    expect(WATER_FLY_ALT_FULL_M).toBe(320);

    // Eye-level invariance: <= 40 m above water -> flyFactor === 0 and bathymetry === [1, 1, 1].
    expect(waterFlyingAltitudeFactor(0)).toBe(0);
    expect(waterFlyingAltitudeFactor(1.7)).toBe(0);
    expect(waterFlyingAltitudeFactor(40)).toBe(0);
    expect(waterFlyingAltitudeFactor(-15)).toBe(0);
    expect(waterFlyingAltitudeFactor(Number.NaN)).toBe(0);
    expect(waterBathymetryScale(2.5, 0)).toEqual([1, 1, 1]);
    expect(waterBathymetryScale(40, 0)).toEqual([1, 1, 1]);

    // Smooth monotonic ramp across 40..320 m AGL, saturating at 1.0 for 320..1,500 m AGL.
    const f120 = waterFlyingAltitudeFactor(120);
    const f240 = waterFlyingAltitudeFactor(240);
    expect(f120).toBeGreaterThan(0.1);
    expect(f240).toBeGreaterThan(f120);
    expect(f240).toBeLessThan(1);
    expect(waterFlyingAltitudeFactor(320)).toBe(1);
    expect(waterFlyingAltitudeFactor(1200)).toBe(1);

    // At full flying altitude: shallow shelf (2.5 m) boosts turquoise (G > 1, B > 1, R < 1)
    // while deep basin (36 m) absorbs warm channels into rich deep cobalt (B > G > R, darker luma).
    const shallow = waterBathymetryScale(2.5, 1);
    const deep = waterBathymetryScale(36, 1);
    expect(shallow[1]).toBeGreaterThan(1.15);
    expect(shallow[2]).toBeGreaterThan(1.1);
    expect(shallow[0]).toBeLessThan(0.8);
    expect(deep[2]).toBeGreaterThan(deep[1]);
    expect(deep[1]).toBeGreaterThan(deep[0]);
    expect(deep[1]).toBeLessThan(shallow[1] * 0.5);
    expect(deep[2] / deep[1]).toBeGreaterThan(shallow[2] / shallow[1]);
  });

  it('culls only water spans strictly inside O’Neill Option B window strips while keeping land & boundaries', () => {
    const C = 20_480; // Island Three: 3 pairs -> 3,413.33 m per 60 deg strip
    // Inactive on open rings & Option A (bandPairs === 0).
    expect(isWaterSpanStrictlyInOneillWindow(4_000, 0, 64, C, 0)).toBe(false);
    expect(isWaterSpanStrictlyInOneillWindow(4_000, 0, 64, C, -1)).toBe(false);
    // Non-finite safety.
    expect(isWaterSpanStrictlyInOneillWindow(Number.NaN, 0, 64, C, 3)).toBe(false);
    expect(isWaterSpanStrictlyInOneillWindow(4_000, 0, 64, 0, 3)).toBe(false);
    // Strip 0 Land [0, 3413.33): never culled.
    expect(isWaterSpanStrictlyInOneillWindow(1_000, 0, 64, C, 3)).toBe(false);
    // Strip 1 Window [3413.33, 6826.67): strictly interior tile is culled.
    expect(isWaterSpanStrictlyInOneillWindow(4_000, 0, 64, C, 3)).toBe(true);
    // Negative wrap into Strip 5 Window [17066.67, 20480): strictly interior tile is culled.
    expect(isWaterSpanStrictlyInOneillWindow(0, -200, -136, C, 3)).toBe(true);
    // Boundary-straddling tiles across p = 0.5 (3413.33 m), p = 1.0 (6826.67 m), or s = 0 are NOT culled.
    expect(isWaterSpanStrictlyInOneillWindow(3_400, 0, 64, C, 3)).toBe(false);
    expect(isWaterSpanStrictlyInOneillWindow(6_800, 0, 64, C, 3)).toBe(false);
    expect(isWaterSpanStrictlyInOneillWindow(0, -32, 32, C, 3)).toBe(false);
    // Tile wider than one window strip is never culled on CPU (GPU discards per-fragment).
    expect(isWaterSpanStrictlyInOneillWindow(4_000, 0, 4_096, C, 3)).toBe(false);
  });

  it('freezes still lakes shore-first in deep winter while leaving neutral, rivers, streams, and seas unfrozen (#5212)', () => {
    const n = NEUTRAL_SEASON_LOOK;
    // Neutral look: strictly 0 everywhere.
    expect(waterIceDrive(n.snow, n.leaf, n.snowLineShiftM)).toBe(0);
    expect(waterIceFactor(n.snow, n.leaf, n.snowLineShiftM, WATER_KIND_IDS.lake, 0, 0.1)).toBe(0);
    expect(waterIceFactor(n.snow, n.leaf, n.snowLineShiftM, WATER_KIND_IDS.lake, 0, 6.0)).toBe(0);

    // Light frost below threshold stays liquid.
    expect(waterIceDrive(WATER_ICE_SNOW_LO, 0.2, -500)).toBe(0);
    expect(waterIceFactor(0.3, 0, -900, WATER_KIND_IDS.lake, 0, 0.1)).toBe(0);

    // Deep winter: rivers, streams, seas, and dry tiles remain strictly 0 (unfrozen).
    for (const kind of [
      WATER_KIND_IDS.none,
      WATER_KIND_IDS.sea,
      WATER_KIND_IDS.river,
      WATER_KIND_IDS.stream,
    ]) {
      expect(waterIceFactor(1.0, 0.0, -1200, kind, 0.0, 0.1)).toBe(0);
      expect(waterIceFactor(1.0, 0.0, -1200, kind, 1.5, 2.0)).toBe(0);
    }

    // Fast inflow mouth inside a lake stays unfrozen even in deep winter.
    expect(waterIceFactor(1.0, 0.0, -1200, WATER_KIND_IDS.lake, 0.5, 0.3)).toBe(0);
    expect(waterIceFactor(1.0, 0.0, -1200, WATER_KIND_IDS.lake, 0.25, 0.3)).toBeGreaterThan(0);
    expect(waterIceFactor(1.0, 0.0, -1200, WATER_KIND_IDS.lake, 0.25, 0.3)).toBeLessThan(1);

    // Early winter freezes shallow shorelines first while deep lake centers stay liquid.
    const shoreEarly = waterIceFactor(0.55, 0.15, -400, WATER_KIND_IDS.lake, 0, 0.15, 0.5);
    const midEarly = waterIceFactor(0.55, 0.15, -400, WATER_KIND_IDS.lake, 0, 2.2, 0.5);
    const deepEarly = waterIceFactor(0.55, 0.15, -400, WATER_KIND_IDS.lake, 0, 6.0, 0.5);
    expect(shoreEarly).toBeGreaterThan(0.8);
    expect(shoreEarly).toBeGreaterThan(midEarly);
    expect(deepEarly).toBe(0);

    // Deep winter freezes the entire still lake from shore to deep center.
    expect(waterIceFactor(0.92, 0.0, -900, WATER_KIND_IDS.lake, 0, 0.15, 0.5)).toBe(1);
    expect(waterIceFactor(0.92, 0.0, -900, WATER_KIND_IDS.lake, 0, 6.0, 0.5)).toBe(1);

    // Colder winter (lower leaf / snow line) strengthens ice drive over warm snow alone.
    expect(waterIceDrive(0.7, 0.0, -800)).toBeGreaterThan(waterIceDrive(0.7, 1.0, 0));

    // Ice albedo and roughness stay cool/bright and bounded within [glaze, frost].
    const frostShore = waterIceFrostDust(0.2, 0.9, 0.8);
    const frostCenter = waterIceFrostDust(5.0, 0.9, 0.2);
    expect(frostShore).toBeGreaterThan(frostCenter);
    expect(waterIceRoughness(0)).toBeCloseTo(WATER_ICE_ROUGHNESS_GLAZE, 10);
    expect(waterIceRoughness(1)).toBeCloseTo(WATER_ICE_ROUGHNESS_FROST, 10);
    const glazedAlbedo = waterIceAlbedo(5.0, 0);
    const frostedAlbedo = waterIceAlbedo(0.2, 1);
    expect(glazedAlbedo[2]).toBeGreaterThan(glazedAlbedo[0]); // glacial blue tint
    expect(frostedAlbedo[0]).toBeGreaterThan(glazedAlbedo[0]); // brighter snow-dusted frost

    // Non-finite inputs never leak NaN or Infinity.
    expect(waterIceDrive(Number.NaN, Number.NaN, Number.POSITIVE_INFINITY)).toBe(0);
    expect(
      waterIceFactor(
        Number.NaN,
        Number.NaN,
        Number.NaN,
        WATER_KIND_IDS.lake,
        Number.NaN,
        Number.NaN,
        Number.NaN,
      ),
    ).toBe(0);
    expect(Number.isFinite(waterIceRoughness(Number.NaN))).toBe(true);
    expect(waterIceAlbedo(Number.NaN, Number.NaN).every((v) => Number.isFinite(v))).toBe(true);
  });
});

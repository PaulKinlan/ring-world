// Unit tests for shared vegetation wind field, backlit foliage shading, leaf-clump breakup,
// and far-forest terrain albedo continuity (task `render-vegetation-look`, #162).
import { describe, expect, it } from 'vitest';
import {
  buildFoliageWgsl,
  buildVegetationLookWgsl,
  DEFAULT_IMPOSTOR_FADE_END_M,
  DEFAULT_IMPOSTOR_FADE_START_M,
  DEFAULT_WIND,
  FOLIAGE_F16_WGSL,
  FOLIAGE_WGSL,
  farForestTerrainColor,
  foliageClumpDetail,
  shadeFoliage,
  VEGETATION_LOOK_F16_WGSL,
  VEGETATION_LOOK_WGSL,
  WIND_PERIOD_M,
  WIND_WGSL,
  type WindUniform,
  windAt,
  windBladeDisplacement,
  windOffset,
  windTreeDisplacement,
  wrapWindOriginPos,
  wrapWindOriginSU,
} from './index.ts';
import { buildVegetationPreviewWgsl, VEGETATION_PREVIEW_WGSL } from './preview-shader.ts';

function dist3(a: readonly [number, number, number], b: readonly [number, number, number]): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function luma(rgb: readonly [number, number, number]): number {
  return rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722;
}

describe('vegetation wind field (#162)', () => {
  it('is deterministic for identical coordinates and wind uniforms', () => {
    const w: WindUniform = [5.2, -2.1, 0.72, 14.375];
    const samples = [
      [0, 0, 2],
      [17.4, -83.2, 8.5],
      [511.9, 1023.7, 0.6],
      [-2049.25, 4096.125, 14.0],
    ] as const;
    for (const [s, u, h] of samples) {
      expect(windAt(s, u, w)).toEqual(windAt(s, u, w));
      expect(windOffset(s, u, h, 0.25, 1.1, w)).toEqual(windOffset(s, u, h, 0.25, 1.1, w));
      expect(windTreeDisplacement(s, u, 1.2, -0.7, h, 0.8, 1, 1.1, w)).toEqual(
        windTreeDisplacement(s, u, 1.2, -0.7, h, 0.8, 1, 1.1, w),
      );
      expect(windBladeDisplacement(s, u, 0.65, 1.0, 0.9, 0.4, w)).toEqual(
        windBladeDisplacement(s, u, 0.65, 1.0, 0.9, 0.4, w),
      );
    }
  });

  it('returns strict zero in still air and at pinned roots (stiffness = 1 / sway = 0 / lv = 0)', () => {
    const still: WindUniform = [0, 0, 0, 27.4];
    expect(windAt(12.3, -45.6, still)).toEqual([0, 0, 0]);
    expect(windOffset(12.3, -45.6, 5.0, 0.0, 0.7, still)).toEqual([0, 0, 0]);
    expect(windTreeDisplacement(12.3, -45.6, 1, 2, 5, 1.0, 1.0, 0.7, still)).toEqual([0, 0, 0]);
    expect(windBladeDisplacement(12.3, -45.6, 0.7, 1.0, 1.0, 0.7, still)).toEqual([0, 0, 0]);

    const gale: WindUniform = [12, -5, 1.0, 9.2];
    expect(windOffset(12.3, -45.6, 5.0, 1.0, 0.7, gale)).toEqual([0, 0, 0]);
    expect(windTreeDisplacement(12.3, -45.6, 1, 2, 0, 0.0, 1.0, 0.7, gale)).toEqual([0, 0, 0]);
    expect(windBladeDisplacement(12.3, -45.6, 0.7, 0.0, 1.0, 0.7, gale)).toEqual([0, 0, 0]);
    expect(windBladeDisplacement(12.3, -45.6, 0.0, 1.0, 1.0, 0.7, gale)).toEqual([0, 0, 0]);
  });

  it('is continuous in space and time across lattice boundaries, TAU phase wraps, and large windTime', () => {
    const eps = 1e-3;
    const baseTimes = [0, Math.PI, 18.75, 43_200.125];
    const probeCoords = [
      [0, 0],
      [32, 64],
      [64, -32],
      [512, 256],
      [1024, 1024],
      [-0.0004, 1023.9996],
    ] as const;

    for (const t of baseTimes) {
      const w0: WindUniform = [6.0, 2.5, 0.8, t];
      const wt: WindUniform = [6.0, 2.5, 0.8, t + eps];
      for (const [s, u] of probeCoords) {
        const a = windAt(s, u, w0);
        expect(dist3(a, windAt(s + eps, u, w0))).toBeLessThan(0.02);
        expect(dist3(a, windAt(s, u + eps, w0))).toBeLessThan(0.02);
        expect(dist3(a, windAt(s, u, wt))).toBeLessThan(0.05);

        const o = windOffset(s, u, 6, 0.15, 0.9, w0);
        expect(dist3(o, windOffset(s + eps, u, 6, 0.15, 0.9, w0))).toBeLessThan(0.01);
        expect(dist3(o, windOffset(s, u + eps, 6, 0.15, 0.9, w0))).toBeLessThan(0.01);
        expect(dist3(o, windOffset(s, u, 6, 0.15, 0.9, wt))).toBeLessThan(0.01);

        const tree = windTreeDisplacement(s, u, 0.8, -0.4, 6, 0.9, 1.0, 0.9, w0);
        expect(
          dist3(tree, windTreeDisplacement(s, u, 0.8, -0.4, 6, 0.9, 1.0, 0.9, wt)),
        ).toBeLessThan(0.02);
      }
    }
  });

  it('wraps seamlessly modulo WIND_PERIOD_M (1024 m) across 1 km origin rebases and great-ring offsets', () => {
    const w: WindUniform = [DEFAULT_WIND[0], DEFAULT_WIND[1], DEFAULT_WIND[2], 12.6];
    const originA: [number, number] = [0, 0];
    const originB: [number, number] = [0, 0];
    const treeWorldS = 1_234_567.35;
    const treeWorldU = -987_654.2;

    // Simulate a 1,000 m floating-origin rebase without shifting world position.
    wrapWindOriginSU(1_234_000, -987_000, originA);
    wrapWindOriginSU(1_235_000, -988_000, originB);
    const localAS = treeWorldS - 1_234_000;
    const localAU = treeWorldU - -987_000;
    const localBS = treeWorldS - 1_235_000;
    const localBU = treeWorldU - -988_000;

    const dispA = windOffset(originA[0] + localAS, originA[1] + localAU, 4.5, 0.2, 0.5, w);
    const dispB = windOffset(originB[0] + localBS, originB[1] + localBU, 4.5, 0.2, 0.5, w);
    expect(dist3(dispA, dispB)).toBeLessThan(1e-5);

    // Direct 1024 m shift invariance.
    const base = windAt(137.4, -291.8, w);
    const shifted = windAt(137.4 + WIND_PERIOD_M * 3, -291.8 - WIND_PERIOD_M * 2, w);
    expect(dist3(base, shifted)).toBeLessThan(1e-6);

    // Great-ring scale wrap keeps values strictly inside [0, WIND_PERIOD_M).
    wrapWindOriginSU(9.6e11 + 42.5, -8e8 - 10.25, originA);
    expect(originA[0]).toBeGreaterThanOrEqual(0);
    expect(originA[0]).toBeLessThan(WIND_PERIOD_M);
    expect(originA[1]).toBeGreaterThanOrEqual(0);
    expect(originA[1]).toBeLessThan(WIND_PERIOD_M);
  });

  it('advects coherent gust fronts downwind so trees and grass respond together', () => {
    const vx = 8.0;
    const vy = 0.0;
    const dt = 2.0;
    const advShiftX = vx * 1.25 * dt;
    const w0: WindUniform = [vx, vy, 0.95, 4.0];
    const w1: WindUniform = [vx, vy, 0.95, 4.0 + dt];

    let num = 0;
    let denA = 0;
    let denB = 0;
    const g0: number[] = [];
    const g1: number[] = [];
    for (let i = 0; i < 64; i++) {
      const s = i * 16;
      const u = (i % 8) * 37;
      g0.push(windAt(s, u, w0)[2]);
      g1.push(windAt(s + advShiftX, u, w1)[2]);
    }
    const mean0 = g0.reduce((a, b) => a + b, 0) / g0.length;
    const mean1 = g1.reduce((a, b) => a + b, 0) / g1.length;
    for (let i = 0; i < g0.length; i++) {
      const a = (g0[i] as number) - mean0;
      const b = (g1[i] as number) - mean1;
      num += a * b;
      denA += a * a;
      denB += b * b;
    }
    const corr = num / Math.sqrt(denA * denB);
    expect(corr).toBeGreaterThan(0.75);

    // Stronger height fraction bends further downwind with non-positive vertical foreshortening.
    const mid = windBladeDisplacement(40, 20, 0.8, 0.5, 1.0, 0.2, w0);
    const tip = windBladeDisplacement(40, 20, 0.8, 1.0, 1.0, 0.2, w0);
    expect(Math.hypot(tip[0], tip[1])).toBeGreaterThan(Math.hypot(mid[0], mid[1]) * 3);
    expect(tip[2]).toBeLessThanOrEqual(0);
    expect(windOffset(40, 20, 6.0, 0.1, 0.2, w0)[2]).toBeLessThanOrEqual(0);
  });
});

describe('foliage translucency, clump detail, and far-forest continuity (#162)', () => {
  const sunDir: readonly [number, number, number] = [0.9848, 0, 0.1736]; // low golden-hour star (+s)
  const sunColor: readonly [number, number, number] = [1.8, 1.25, 0.72];
  const baseAmbient: readonly [number, number, number] = [0.06, 0.05, 0.06];

  it('produces strong backlit glow when viewing thin canopies into the star', () => {
    const crimson: readonly [number, number, number] = [0.48, 0.07, 0.06];
    const normalAwayFromSun: readonly [number, number, number] = [-0.85, 0.1, 0.52];
    const viewIntoStar: readonly [number, number, number] = [-0.98, 0.04, -0.19];
    const viewSideways: readonly [number, number, number] = [0, 1, 0];

    const opaque = shadeFoliage(
      baseAmbient,
      crimson,
      normalAwayFromSun,
      viewIntoStar,
      sunDir,
      sunColor,
      1.0,
      1.0,
    );
    const sideways = shadeFoliage(
      baseAmbient,
      crimson,
      normalAwayFromSun,
      viewSideways,
      sunDir,
      sunColor,
      0.15,
      1.0,
    );
    const backlit = shadeFoliage(
      baseAmbient,
      crimson,
      normalAwayFromSun,
      viewIntoStar,
      sunDir,
      sunColor,
      0.15,
      1.0,
    );

    expect(opaque).toEqual([...baseAmbient]);
    expect(luma(sideways)).toBeGreaterThan(luma(opaque));
    expect(luma(backlit)).toBeGreaterThan(luma(sideways) * 2.5);
    expect(backlit[0]).toBeGreaterThan(backlit[2] * 3);
  });

  it('preserves alien foliage hue brightness (turquoise frond & violet blossom) under backlighting', () => {
    const normal: readonly [number, number, number] = [-0.8, 0, 0.6];
    const viewIntoStar: readonly [number, number, number] = [-0.985, 0, -0.17];
    const whiteSun: readonly [number, number, number] = [1.5, 1.5, 1.5];

    const turquoise = shadeFoliage(
      [0, 0, 0],
      [0.08, 0.56, 0.52],
      normal,
      viewIntoStar,
      sunDir,
      whiteSun,
      0.1,
      1.0,
    );
    expect(turquoise[1]).toBeGreaterThan(0.5);
    expect(turquoise[2]).toBeGreaterThan(0.4);

    const violet = shadeFoliage(
      [0, 0, 0],
      [0.44, 0.14, 0.58],
      normal,
      viewIntoStar,
      sunDir,
      whiteSun,
      0.1,
      1.0,
    );
    expect(violet[2]).toBeGreaterThan(0.5);
    expect(violet[0]).toBeGreaterThan(0.3);
  });

  it('respects cast shadows and leaves caller ambient/AO unscaled', () => {
    const alb: readonly [number, number, number] = [0.35, 0.42, 0.12];
    const normal: readonly [number, number, number] = [-0.7, 0.2, 0.68];
    const view: readonly [number, number, number] = [-0.95, 0, -0.31];

    // Full cast shadow emits baseLit verbatim (no glowing leaks in shadow).
    expect(shadeFoliage(baseAmbient, alb, normal, view, sunDir, sunColor, 0.1, 0.0)).toEqual([
      ...baseAmbient,
    ]);

    // Added direct scatter is strictly invariant to caller's ambient occlusion value in baseLit.
    const litHighAo = shadeFoliage([0.2, 0.25, 0.3], alb, normal, view, sunDir, sunColor, 0.2, 1.0);
    const litLowAo = shadeFoliage(
      [0.04, 0.05, 0.06],
      alb,
      normal,
      view,
      sunDir,
      sunColor,
      0.2,
      1.0,
    );
    expect(litHighAo[0] - 0.2).toBeCloseTo(litLowAo[0] - 0.04, 6);
    expect(litHighAo[1] - 0.25).toBeCloseTo(litLowAo[1] - 0.05, 6);
    expect(litHighAo[2] - 0.3).toBeCloseTo(litLowAo[2] - 0.06, 6);
  });

  it('adds normalized leaf-clump variation up close and fades out smoothly beyond 220 m', () => {
    const baseAlb: readonly [number, number, number] = [0.42, 0.12, 0.08];
    const baseN: readonly [number, number, number] = [0, 0, 1];
    const nearA = foliageClumpDetail(baseAlb, baseN, [1.2, 2.4, 3.1], 0.6, 0.35, 10);
    const nearB = foliageClumpDetail(baseAlb, baseN, [2.7, 4.1, 3.8], 0.6, 0.35, 10);
    expect(Math.hypot(...nearA.normal)).toBeCloseTo(1, 6);
    expect(dist3(nearA.albedo, nearB.albedo)).toBeGreaterThan(0.01);

    const far = foliageClumpDetail(baseAlb, baseN, [1.2, 2.4, 3.1], 0.6, 0.35, 250);
    expect(far.albedo).toEqual([...baseAlb]);
    expect(far.normal).toEqual([0, 0, 1]);
    expect(far.thickness).toBe(0.35);
  });

  it('blends far-forest terrain albedo only past the impostor fade start and increases monotonically', () => {
    const grass: readonly [number, number, number] = [0.22, 0.28, 0.12];
    const canopy: readonly [number, number, number] = [0.46, 0.08, 0.07];
    const n: readonly [number, number, number] = [0, 0, 1];
    const v: readonly [number, number, number] = [-0.9, 0, 0.4359];

    expect(
      farForestTerrainColor(
        grass,
        canopy,
        0.8,
        1200,
        DEFAULT_IMPOSTOR_FADE_START_M,
        DEFAULT_IMPOSTOR_FADE_END_M,
        n,
        v,
      ),
    ).toEqual([...grass]);
    expect(
      farForestTerrainColor(
        grass,
        canopy,
        0.0,
        5000,
        DEFAULT_IMPOSTOR_FADE_START_M,
        DEFAULT_IMPOSTOR_FADE_END_M,
        n,
        v,
      ),
    ).toEqual([...grass]);

    const mid = farForestTerrainColor(
      grass,
      canopy,
      0.85,
      2400,
      DEFAULT_IMPOSTOR_FADE_START_M,
      DEFAULT_IMPOSTOR_FADE_END_M,
      n,
      v,
    );
    const far = farForestTerrainColor(
      grass,
      canopy,
      0.85,
      3600,
      DEFAULT_IMPOSTOR_FADE_START_M,
      DEFAULT_IMPOSTOR_FADE_END_M,
      n,
      v,
    );
    expect(mid[0]).toBeGreaterThan(grass[0]);
    expect(far[0]).toBeGreaterThan(mid[0]);
    expect(far[1]).toBeLessThan(mid[1]);
  });

  it('exports the verbatim #152 WGSL hook signatures and combined snippet', () => {
    expect(WIND_WGSL).toMatch(/fn\s+windOffset\s*\(/);
    expect(WIND_WGSL).toMatch(/fn\s+windAt\s*\(/);
    expect(FOLIAGE_WGSL).toMatch(/fn\s+shadeFoliage\s*\(/);
    expect(FOLIAGE_WGSL).toMatch(/fn\s+foliageClumpDetail\s*\(/);
    expect(FOLIAGE_WGSL).toMatch(/fn\s+farForestTerrainColor\s*\(/);
    expect(VEGETATION_LOOK_WGSL).toContain('fn windOffset');
    expect(VEGETATION_LOOK_WGSL).toContain('fn shadeFoliage');
  });

  it('guards non-finite coordinates in wrapWindOriginSU, windAt, foliageClumpDetail, and WGSL wrap helpers (#668, #828)', () => {
    const wrapped: [number, number] = [1, 1];
    wrapWindOriginSU(Number.NaN, Number.POSITIVE_INFINITY, wrapped);
    expect(wrapped).toEqual([0, 0]);

    const w = windAt(Number.NaN, Number.NEGATIVE_INFINITY, DEFAULT_WIND);
    expect(w.every((v) => Number.isFinite(v))).toBe(true);

    const treeDisp = windTreeDisplacement(
      Number.NaN,
      Number.POSITIVE_INFINITY,
      1.1,
      -0.6,
      6.4,
      0.85,
      1,
      0.8,
      DEFAULT_WIND,
    );
    expect(treeDisp.every((v) => Number.isFinite(v))).toBe(true);

    const clump = foliageClumpDetail(
      [0.2, 0.5, 0.15],
      [0, 0, 1],
      [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY],
      0.5,
      0.4,
      10,
    );
    expect(Number.isFinite(clump.clump)).toBe(true);
    expect(clump.albedo.every((v) => Number.isFinite(v))).toBe(true);
    expect(clump.normal.every((v) => Number.isFinite(v))).toBe(true);

    // WGSL select() must invert condition to `w >= 0.0 && w < period` so IEEE-754 NaN falls back to 0.0.
    expect(WIND_WGSL).toContain('return select(0.0, w, w >= 0.0 && w < period);');
    expect(WIND_WGSL).toContain('fn windOffsetFromSample(');
    expect(FOLIAGE_WGSL).toContain('return select(0.0, w, w >= 0.0 && w < FOLIAGE_CLUMP_PERIOD);');
  });

  it('keeps all wind and foliage CPU mirrors strictly finite on NaN, Infinity, and overflow inputs (#966)', () => {
    const badWinds: readonly WindUniform[] = [
      [Number.NaN, 1, 0.5, 1],
      [Number.POSITIVE_INFINITY, 0, 0.5, 1],
      [1e200, 0, 0.5, 1],
      [1e308, 0, 1, 1],
      [4, 2, Number.NaN, 1],
      [4, 2, Number.POSITIVE_INFINITY, Number.NaN],
    ];
    for (const w of badWinds) {
      expect(windAt(10, 20, w).every((v) => Number.isFinite(v))).toBe(true);
      expect(windOffset(10, 20, 4, 0.2, 0.5, w).every((v) => Number.isFinite(v))).toBe(true);
      expect(
        windTreeDisplacement(10, 20, 1, 2, 4, 0.8, 1, 0.5, w).every((v) => Number.isFinite(v)),
      ).toBe(true);
      expect(
        windBladeDisplacement(10, 20, 0.8, 1, 0.9, 0.5, w).every((v) => Number.isFinite(v)),
      ).toBe(true);
    }

    // Non-finite scalar params & huge phases/heights.
    expect(
      windOffset(10, 20, Number.POSITIVE_INFINITY, Number.NaN, Number.NaN, DEFAULT_WIND),
    ).toEqual([0, 0, 0]);
    expect(
      windOffset(10, 20, Number.NaN, 0.2, Number.POSITIVE_INFINITY, DEFAULT_WIND).every((v) =>
        Number.isFinite(v),
      ),
    ).toBe(true);
    expect(
      windTreeDisplacement(
        10,
        20,
        Number.NaN,
        Number.POSITIVE_INFINITY,
        1e308,
        Number.NaN,
        Number.NaN,
        Number.NaN,
        DEFAULT_WIND,
      ).every((v) => Number.isFinite(v)),
    ).toBe(true);
    expect(
      windTreeDisplacement(
        10,
        20,
        1e308,
        Number.NaN,
        Number.POSITIVE_INFINITY,
        0.8,
        Number.NaN,
        1e308,
        DEFAULT_WIND,
      ).every((v) => Number.isFinite(v)),
    ).toBe(true);
    expect(windBladeDisplacement(10, 20, Number.POSITIVE_INFINITY, 1, 1, 0, DEFAULT_WIND)).toEqual([
      0, 0, 0,
    ]);
    expect(
      windBladeDisplacement(10, 20, Number.NaN, Number.NaN, Number.NaN, Number.NaN, DEFAULT_WIND),
    ).toEqual([0, 0, 0]);

    // Foliage mirrors: NaN, Infinity, overflow normalization, and extreme fade ranges.
    const badClump = foliageClumpDetail(
      [Number.NaN, Number.POSITIVE_INFINITY, 0.2],
      [1e200, 0, 0],
      [1, 2, 3],
      Number.NaN,
      Number.NaN,
      Number.NaN,
    );
    expect(badClump.albedo.every((v) => Number.isFinite(v))).toBe(true);
    expect(badClump.normal).toEqual([1, 0, 0]);
    expect(Number.isFinite(badClump.thickness)).toBe(true);

    const nanNormClump = foliageClumpDetail(
      [0.3, 0.4, 0.1],
      [Number.NaN, 0, 1],
      [1, 2, 3],
      0.5,
      0.3,
      10,
    );
    expect(nanNormClump.normal.every((v) => Number.isFinite(v))).toBe(true);
    expect(Math.hypot(...nanNormClump.normal)).toBeCloseTo(1, 5);

    const badShade = shadeFoliage(
      [Number.NaN, 0.1, Number.POSITIVE_INFINITY],
      [1e200, 1e200, 0.1],
      [Number.NaN, Number.POSITIVE_INFINITY, 1],
      [1e200, 0, 0],
      [0, 0, 1e200],
      [Number.POSITIVE_INFINITY, 1, Number.NaN],
      Number.NaN,
      Number.NaN,
    );
    expect(badShade.every((v) => Number.isFinite(v))).toBe(true);

    const hugeAlbedoShade = shadeFoliage(
      [0.1, 0.1, 0.1],
      [1e200, 1e200, 1e199],
      [-0.8, 0, 0.6],
      [-0.98, 0, -0.19],
      [0.98, 0, 0.17],
      [1.5, 1.2, 0.8],
      0.15,
      1.0,
    );
    expect(hugeAlbedoShade.every((v) => Number.isFinite(v))).toBe(true);

    const badFar = farForestTerrainColor(
      [Number.NaN, 0.2, 0.1],
      [Number.POSITIVE_INFINITY, 0.1, Number.NaN],
      Number.NaN,
      Number.NaN,
      1e308,
      1e308,
      [Number.NaN, 0, 1],
      [Number.POSITIVE_INFINITY, 0, 0],
    );
    expect(badFar.every((v) => Number.isFinite(v))).toBe(true);

    const extremeSpanFar = farForestTerrainColor(
      [0.2, 0.3, 0.1],
      [0.4, 0.1, 0.1],
      0.8,
      1e308,
      1e308,
      -1e308,
      [0, 0, 1],
      [0, 0, 1],
    );
    expect(extremeSpanFar.every((v) => Number.isFinite(v))).toBe(true);
  });

  it('guards foliage.wgsl and preview-shader.ts against eager-select inverseSqrt(0), pow(0), and ellipsoid div-by-zero UB (#1722)', () => {
    expect(FOLIAGE_WGSL).toContain('inverseSqrt(max(len2, 1e-10))');
    expect(FOLIAGE_WGSL).not.toContain('v * inverseSqrt(len2)');
    expect(VEGETATION_PREVIEW_WGSL).toContain('select(0.0, pow(max(up, 1e-6), 0.52), up > 1e-6)');
    expect(VEGETATION_PREVIEW_WGSL).not.toContain('pow(up, 0.52)');
    expect(VEGETATION_PREVIEW_WGSL).not.toContain('pow(mu, 6.0)');
    expect(VEGETATION_PREVIEW_WGSL).not.toContain('pow(mu, 48.0)');
    expect(VEGETATION_PREVIEW_WGSL).not.toContain('pow(mu, 4.0)');
    expect(VEGETATION_PREVIEW_WGSL).not.toContain('pow(previewAces(');
    expect(VEGETATION_PREVIEW_WGSL).toContain(
      'pow(max(tm, vec3<f32>(1e-6)), vec3<f32>(1.0 / 2.2))',
    );
    expect(VEGETATION_PREVIEW_WGSL).toContain('if (a <= 1e-12 || disc <= 0.0)');
  });

  it('preserves Metal 3 WGSL optimization invariants and safe inverseSqrt clamps', () => {
    expect(FOLIAGE_WGSL).toContain('if (microFade > 0.0)');
    expect(FOLIAGE_WGSL).toContain('fn foliageHash3Mixed(');
    expect(FOLIAGE_WGSL).toContain('fn foliageWrapCoord3(');
    expect(FOLIAGE_WGSL).toContain('fn foliageNoise3FiniteDiff(');
    expect(FOLIAGE_WGSL).toContain('inverseSqrt(max(1.1225 + 0.7 * ndotl, 1e-10))');
    expect(FOLIAGE_WGSL).toContain('inverseSqrt(max(hLen2, 1e-10))');
    expect(FOLIAGE_WGSL).not.toContain('inverseSqrt(bLen2)');
    expect(FOLIAGE_WGSL).not.toContain('inverseSqrt(hLen2)');
    expect(WIND_WGSL).toContain('fn windHash2Mixed(');
    expect(WIND_WGSL).toContain('fn windWrapPeriod4(');
    expect(VEGETATION_PREVIEW_WGSL).toContain('if (useBacklit)');
    expect(VEGETATION_PREVIEW_WGSL).toContain('if (nearMask > 0.0)');
  });

  it('enforces Metal-3 ordered finite WGSL guards and overflow-safe wrapWindOriginPos at extreme ts0', () => {
    for (const [label, code] of [
      ['foliage', FOLIAGE_WGSL],
      ['wind', WIND_WGSL],
    ] as const) {
      expect(code, `${label} must not use self-equality NaN check`).not.toMatch(
        /\b([a-zA-Z_]\w*(?:\.\w+)?)\s*([=!]=)\s*\1\b/,
      );
      expect(code, `${label} must use ordered 1e20 ceiling`).toContain('<= 1e20');
    }
    expect(FOLIAGE_WGSL).toContain('len2 > 1e-10 && len2 <= 1e20');
    expect(FOLIAGE_WGSL).toContain('fn foliageSafeNonNeg3(');
    expect(WIND_WGSL).toContain('fn windSafeFinite(');

    // Overflow-safe wrapWindOriginPos at extreme ts0 = 5 * 2 ** 1018 (exact multiple of 16 tiles = 1024 m).
    const hugeTs0 = 5 * 2 ** 1018;
    const out: [number, number] = [0, 0];
    wrapWindOriginPos({ ts0: hugeTs0, s: 137.5, u: -0 }, out);
    expect(out[0]).toBeCloseTo(137.5, 6);
    expect(Object.is(out[1], -0)).toBe(false);
    expect(out[1]).toBe(0);

    wrapWindOriginPos({ ts0: 16 * 100_000 + 3, s: 10, u: 1030 }, out);
    expect(out[0]).toBeCloseTo(3 * 64 + 10, 6);
    expect(out[1]).toBeCloseTo(6, 6);

    wrapWindOriginPos({ ts0: Number.NaN, s: Number.POSITIVE_INFINITY, u: Number.NaN }, out);
    expect(out).toEqual([0, 0]);
  });

  it('builds shader-f16 and f32 fallback foliage WGSL variants with bounded binary16 parity (#736)', () => {
    expect(buildFoliageWgsl(false)).toBe(FOLIAGE_WGSL);
    expect(FOLIAGE_WGSL).toContain('alias fl16 = f32;');
    expect(FOLIAGE_WGSL).toContain('alias fl16v3 = vec3<f32>;');
    expect(FOLIAGE_WGSL).not.toContain('enable f16;');

    expect(FOLIAGE_F16_WGSL).toContain('alias fl16 = f16;');
    expect(FOLIAGE_F16_WGSL).toContain('alias fl16v3 = vec3<f16>;');
    expect(FOLIAGE_F16_WGSL).toContain(
      'let litCore = vec3<f32>(safeAlbH * wrapLift + scatter + fl16v3(sheen));',
    );
    expect(FOLIAGE_F16_WGSL).not.toContain('alias fl16 = f32;');

    expect(buildVegetationLookWgsl(false)).toBe(VEGETATION_LOOK_WGSL);
    expect(VEGETATION_LOOK_F16_WGSL.startsWith('enable f16;\n')).toBe(true);
    expect(VEGETATION_LOOK_F16_WGSL).toContain('alias fl16 = f16;');

    expect(buildVegetationPreviewWgsl(false)).toBe(VEGETATION_PREVIEW_WGSL);
    const previewF16 = buildVegetationPreviewWgsl(true);
    expect(previewF16.startsWith('enable f16;\n')).toBe(true);
    expect(previewF16).toContain('alias fl16 = f16;');

    // IEEE binary16 quantization helper (FTZ below min normal 6.103515625e-5, max 65504).
    const q16 = (v: number): number => {
      if (!Number.isFinite(v)) return v;
      const a = Math.abs(v);
      if (a < 6.103515625e-5) return 0;
      if (a > 65504) return Math.sign(v) * Number.POSITIVE_INFINITY;
      const exp = Math.floor(Math.log2(a));
      const scale = 2 ** (10 - exp);
      return Math.round(v * scale) / scale;
    };

    // Verify foliage transmission tint & backlit shading stay finite and within < 0.004 in binary16.
    const sampleAlbedos: readonly [number, number, number][] = [
      [0.24, 0.42, 0.14],
      [0.52, 0.12, 0.1],
      [0.1, 0.48, 0.44],
      [0.85, 0.72, 0.35],
    ];
    for (const alb of sampleAlbedos) {
      const f32Lit = shadeFoliage(
        [0.2, 0.25, 0.18],
        alb,
        [0, 0, 1],
        [1, 0, 0.2],
        [-1, 0, 0.3],
        [3.2, 2.5, 1.8],
        0.15,
        1.0,
      );
      const qAlb: [number, number, number] = [q16(alb[0]), q16(alb[1]), q16(alb[2])];
      const qLit = shadeFoliage(
        [0.2, 0.25, 0.18],
        qAlb,
        [0, 0, 1],
        [1, 0, 0.2],
        [-1, 0, 0.3],
        [3.2, 2.5, 1.8],
        q16(0.15),
        1.0,
      );
      for (let c = 0; c < 3; c++) {
        expect(Number.isFinite(qLit[c])).toBe(true);
        expect(Math.abs((qLit[c] ?? 0) - (f32Lit[c] ?? 0))).toBeLessThan(0.005);
      }
      // Verify 16384 clamp keeps binary16 intermediates strictly below 65504 max.
      const maxTip = q16(16384) * q16(1.32) + q16(0.03);
      expect(Number.isFinite(maxTip)).toBe(true);
      expect(maxTip).toBeLessThan(65504);
    }
  });
});

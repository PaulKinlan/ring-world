// CPU unit tests for GTAO analytic slice visibility, flat-plane unity, interior corner darkening,
// trunk-edge distance falloff (no haloing), and ambient-only shading composition.
import { describe, expect, it } from 'vitest';
import {
  applyAmbientOcclusion,
  combineAmbientOcclusion,
  DEFAULT_GTAO_CONFIG,
  gtaoDistanceFalloff,
  gtaoIntegrateSlice,
  temporalVarianceClamp,
} from './gtao.ts';

const HALF_PI = Math.PI * 0.5;

describe('GTAO slice integration (Jimenez 2016)', () => {
  it('evaluates to exactly 1.0 on flat planes at every view tilt angle', () => {
    for (const tilt of [-1.35, -0.9, -0.4, 0, 0.4, 0.9, 1.35]) {
      const h1 = tilt - HALF_PI;
      const h2 = tilt + HALF_PI;
      expect(gtaoIntegrateSlice(h1, h2, tilt)).toBeCloseTo(1.0, 6);
    }
  });

  it('evaluates to 0.5 in a symmetric 90-degree dihedral interior corner and 0 when fully enclosed', () => {
    expect(gtaoIntegrateSlice(-HALF_PI, 0, 0)).toBeCloseTo(0.5, 6);
    expect(gtaoIntegrateSlice(0, HALF_PI, 0)).toBeCloseTo(0.5, 6);
    expect(gtaoIntegrateSlice(0, 0, 0)).toBeCloseTo(0.0, 6);
  });

  it('decreases strictly as horizon angles tighten inward toward the view vector', () => {
    let prev = gtaoIntegrateSlice(-HALF_PI, HALF_PI, 0.25);
    for (const frac of [0.85, 0.65, 0.45, 0.25, 0.05]) {
      const cur = gtaoIntegrateSlice((0.25 - HALF_PI) * frac, (0.25 + HALF_PI) * frac, 0.25);
      expect(cur).toBeLessThan(prev);
      prev = cur;
    }
  });

  it('attenuates distant depth discontinuities to zero so foreground trunks cast no halo', () => {
    const r = DEFAULT_GTAO_CONFIG.radiusM;
    expect(gtaoDistanceFalloff(0.1 * r, r, DEFAULT_GTAO_CONFIG.falloffStartRatio)).toBe(1);
    const mid = gtaoDistanceFalloff(0.6 * r, r, DEFAULT_GTAO_CONFIG.falloffStartRatio);
    expect(mid).toBeGreaterThan(0);
    expect(mid).toBeLessThan(1);
    // Background terrain 12 m behind a foreground trunk lies far past radiusM -> zero occlusion weight.
    expect(gtaoDistanceFalloff(r, r, DEFAULT_GTAO_CONFIG.falloffStartRatio)).toBe(0);
    expect(gtaoDistanceFalloff(12, r, DEFAULT_GTAO_CONFIG.falloffStartRatio)).toBe(0);
  });
});

describe('ambientAt combination and temporal variance clamp', () => {
  it('returns baked horizon AO verbatim on laptop tier (gtaoStrength = 0) and scales ambient only', () => {
    expect(combineAmbientOcclusion(0.64, 0.1, 0)).toBeCloseTo(0.64, 6);
    expect(combineAmbientOcclusion(0.8, 1.0, 1)).toBeCloseTo(0.8, 6);
    expect(combineAmbientOcclusion(1.0, 0.45, 1)).toBeCloseTo(0.45, 6);
    const both = combineAmbientOcclusion(0.6, 0.5, 1);
    expect(both).toBeLessThanOrEqual(0.5);
    expect(both).toBeGreaterThanOrEqual(0.3);

    const direct: readonly [number, number, number] = [2.4, 1.8, 1.1];
    const ambient: readonly [number, number, number] = [0.2, 0.4, 0.6];
    const litFull = applyAmbientOcclusion(direct, ambient, 1);
    const litZero = applyAmbientOcclusion(direct, ambient, 0);
    // Direct sunlight is completely unaffected even when AO = 0.
    expect(litZero).toEqual([2.4, 1.8, 1.1]);
    expect(litFull[0] - litZero[0]).toBeCloseTo(0.2, 6);
    expect(litFull[1] - litZero[1]).toBeCloseTo(0.4, 6);
    expect(litFull[2] - litZero[2]).toBeCloseTo(0.6, 6);
  });

  it('clamps stale temporal history inside the neighbourhood mean +/- gamma * sigma window', () => {
    const samples = [0.8, 0.82, 0.79, 0.81, 0.8, 0.83, 0.78, 0.81, 0.8];
    const clampedDark = temporalVarianceClamp(0.1, samples, 1.25);
    const clampedBright = temporalVarianceClamp(1.0, samples, 1.25);
    expect(clampedDark).toBeGreaterThan(0.75);
    expect(clampedBright).toBeLessThan(0.86);
  });
});

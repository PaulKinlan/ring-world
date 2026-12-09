import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import {
  computeCameraWrapInto,
  computeMicroLifeBlendInto,
  MICRO_LIFE_ALT_FADE_END_M,
  MICRO_LIFE_ALT_FADE_START_M,
  MICRO_LIFE_BOX_XY_M,
  MICRO_LIFE_BOX_Z_M,
  MICRO_LIFE_HIGH_COUNT,
  MICRO_LIFE_LOW_COUNT,
  MICRO_LIFE_MAX_PULSE_HZ,
  MICRO_LIFE_UNIFORM_FLOATS,
  packMicroLifeUniforms,
  particleCountForQuality,
  seedToU32,
} from './config.ts';

describe('micro-life deterministic config (#192 PR 2)', () => {
  it('returns zero gains on vacuum rings and non-zero atmospheric populations with air', () => {
    const ring = debugRing();
    const vacuum = { ...ring, atmosphere: { ...ring.atmosphere, density: 0 } };
    const out = { pollenGain: 1, fireflyGain: 1, debrisGain: 1, coolTint: 1 };

    computeMicroLifeBlendInto(vacuum, 0.8, 1, 0.5, out);
    expect(out.pollenGain).toBe(0);
    expect(out.fireflyGain).toBe(0);
    expect(out.debrisGain).toBe(0);

    // Bright daylight favors pollen + wind debris and suppresses fireflies.
    computeMicroLifeBlendInto(ring, 0.95, 1.0, 0.4, out);
    expect(out.pollenGain).toBeGreaterThan(0.8);
    expect(out.fireflyGain).toBe(0);
    expect(out.debrisGain).toBeGreaterThan(0.5);

    // Deep night & eclipse twilight wakes bioluminescent fireflies and quiets sunlit pollen.
    computeMicroLifeBlendInto(ring, 0.03, 0.0, 0.2, out);
    expect(out.fireflyGain).toBeGreaterThan(0.8);
    expect(out.pollenGain).toBe(0);

    // High-altitude views (>= 420 m, e.g. 520 m–12 km overlooks) and underwater fade cleanly to zero (#1177).
    computeMicroLifeBlendInto(ring, 0.95, 1.0, 0.5, out, 50);
    expect(out.pollenGain).toBeGreaterThan(0.8);
    const lowPollen = out.pollenGain;
    computeMicroLifeBlendInto(
      ring,
      0.95,
      1.0,
      0.5,
      out,
      (MICRO_LIFE_ALT_FADE_START_M + MICRO_LIFE_ALT_FADE_END_M) * 0.5,
    );
    expect(out.pollenGain).toBeGreaterThan(0.1);
    expect(out.pollenGain).toBeLessThan(lowPollen * 0.75);
    computeMicroLifeBlendInto(ring, 0.95, 1.0, 0.5, out, 520);
    expect(out.pollenGain).toBe(0);
    expect(out.fireflyGain).toBe(0);
    expect(out.debrisGain).toBe(0);
    computeMicroLifeBlendInto(ring, 0.95, 1.0, 0.5, out, -2);
    expect(out.pollenGain).toBe(0);
    expect(out.debrisGain).toBe(0);
  });

  it('biases crystalline diamond-dust tint smoothly on low-luminosity stars without class branching', () => {
    const warmRing = debugRing();
    const coolRing = {
      ...warmRing,
      star: { ...warmRing.star, luminositySun: 0.2 },
    };
    const a = { pollenGain: 0, fireflyGain: 0, debrisGain: 0, coolTint: 0 };
    const b = { pollenGain: 0, fireflyGain: 0, debrisGain: 0, coolTint: 0 };
    computeMicroLifeBlendInto(warmRing, 0.8, 1, 0.5, a);
    computeMicroLifeBlendInto(coolRing, 0.8, 1, 0.5, b);
    expect(a.coolTint).toBe(0);
    expect(b.coolTint).toBe(1);
  });

  it('keeps float64 torus-wrap offsets strictly inside [0, 1) across 10^9 m Great Ring coordinates', () => {
    const wrap = { sFrac: 0, uFrac: 0, hFrac: 0 };
    computeCameraWrapInto(1_000_000_000 + MICRO_LIFE_BOX_XY_M * 0.25, -12, 3.5, wrap);
    expect(wrap.sFrac).toBeGreaterThanOrEqual(0);
    expect(wrap.sFrac).toBeLessThan(1);
    expect(wrap.uFrac).toBeGreaterThanOrEqual(0);
    expect(wrap.uFrac).toBeLessThan(1);
    expect(wrap.hFrac).toBeCloseTo(3.5 / MICRO_LIFE_BOX_Z_M, 6);

    // Moving by exactly one box period wraps cleanly back to the same fractional offset.
    const a = { sFrac: 0, uFrac: 0, hFrac: 0 };
    const b = { sFrac: 0, uFrac: 0, hFrac: 0 };
    computeCameraWrapInto(123_456.75, -500, 10, a);
    computeCameraWrapInto(123_456.75 + MICRO_LIFE_BOX_XY_M, -500 + MICRO_LIFE_BOX_XY_M, 10, b);
    expect(b.sFrac).toBeCloseTo(a.sFrac, 6);
    expect(b.uFrac).toBeCloseTo(a.uFrac, 6);
  });

  it('tiers quality counts, enforces WCAG <= 3 Hz pulse limit, and packs orthonormal camera basis', () => {
    expect(particleCountForQuality('low')).toBe(MICRO_LIFE_LOW_COUNT);
    expect(particleCountForQuality('high')).toBe(MICRO_LIFE_HIGH_COUNT);
    expect(MICRO_LIFE_LOW_COUNT).toBeLessThan(MICRO_LIFE_HIGH_COUNT);
    expect(MICRO_LIFE_MAX_PULSE_HZ).toBeLessThanOrEqual(0.6);
    // Compact eye-level torus volume keeps walking-height local density high (>= 0.04/m^3 on high).
    const boxVolM3 = MICRO_LIFE_BOX_XY_M * MICRO_LIFE_BOX_XY_M * MICRO_LIFE_BOX_Z_M;
    expect(boxVolM3).toBeLessThanOrEqual(10_000);
    expect(MICRO_LIFE_HIGH_COUNT / boxVolM3).toBeGreaterThanOrEqual(0.04);

    const buf = new Float32Array(MICRO_LIFE_UNIFORM_FLOATS);
    packMicroLifeUniforms(
      buf,
      { sFrac: 0.2, uFrac: 0.4, hFrac: 0.6 },
      0.7,
      0.3,
      12.5,
      seedToU32(9876543210123n),
      { pollenGain: 0.5, fireflyGain: 0.8, debrisGain: 0.4, coolTint: 0.2 },
      [1, 0.96, 0.9],
      [0, 0, 1],
    );
    const rx = buf[8] ?? 0;
    const ry = buf[9] ?? 0;
    const rz = buf[10] ?? 0;
    const ux = buf[12] ?? 0;
    const uy = buf[13] ?? 0;
    const uz = buf[14] ?? 0;
    const fx = buf[16] ?? 0;
    const fy = buf[17] ?? 0;
    const fz = buf[18] ?? 0;
    expect(Math.hypot(rx, ry, rz)).toBeCloseTo(1, 5);
    expect(Math.hypot(ux, uy, uz)).toBeCloseTo(1, 5);
    expect(Math.hypot(fx, fy, fz)).toBeCloseTo(1, 5);
    expect(Math.abs(rx * ux + ry * uy + rz * uz)).toBeLessThan(1e-5);
    expect(Math.abs(rx * fx + ry * fy + rz * fz)).toBeLessThan(1e-5);
    expect(Math.abs(ux * fx + uy * fy + uz * fz)).toBeLessThan(1e-5);
  });

  it('guards non-finite lighting, wrap coordinates, and uniform packing inputs (#709)', () => {
    const ring = debugRing();
    const blend = { pollenGain: 1, fireflyGain: 1, debrisGain: 1, coolTint: 1 };
    computeMicroLifeBlendInto(ring, Number.NaN, Number.NaN, Number.NaN, blend);
    expect(Number.isFinite(blend.pollenGain)).toBe(true);
    expect(Number.isFinite(blend.fireflyGain)).toBe(true);
    expect(Number.isFinite(blend.debrisGain)).toBe(true);
    expect(Number.isFinite(blend.coolTint)).toBe(true);

    const wrap = { sFrac: 1, uFrac: 1, hFrac: 1 };
    computeCameraWrapInto(Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, wrap);
    expect(wrap).toEqual({ sFrac: 0, uFrac: 0, hFrac: 0 });

    const buf = new Float32Array(MICRO_LIFE_UNIFORM_FLOATS);
    packMicroLifeUniforms(
      buf,
      { sFrac: Number.NaN, uFrac: 0, hFrac: 0 },
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NaN,
      1,
      { pollenGain: Number.NaN, fireflyGain: Number.NaN, debrisGain: Number.NaN, coolTint: 0 },
      [Number.NaN, 1, 1],
      [Number.NaN, 0, Number.POSITIVE_INFINITY],
    );
    for (let i = 0; i < buf.length; i++) {
      expect(Number.isFinite(buf[i])).toBe(true);
    }

    // Strict [0, 1) wrap on tiny negative & negative exact multiples (never 1.0 or -0), plus nullish/negative uniform guards.
    computeCameraWrapInto(-1e-17, -MICRO_LIFE_BOX_XY_M, -MICRO_LIFE_BOX_Z_M, wrap);
    expect(wrap.sFrac).toBe(0);
    expect(Object.is(wrap.sFrac, -0)).toBe(false);
    expect(wrap.uFrac).toBe(0);
    expect(Object.is(wrap.uFrac, -0)).toBe(false);
    expect(wrap.hFrac).toBe(0);
    expect(Object.is(wrap.hFrac, -0)).toBe(false);

    computeMicroLifeBlendInto(null as unknown as typeof ring, 0.9, 1, 0.5, blend);
    expect(blend).toEqual({ pollenGain: 0, fireflyGain: 0, debrisGain: 0, coolTint: 0 });

    packMicroLifeUniforms(
      buf,
      null as unknown as typeof wrap,
      0,
      0,
      0,
      Number.NaN,
      null as unknown as typeof blend,
      [-2, Number.NaN, 1],
      null as unknown as readonly [number, number, number],
    );
    for (let i = 0; i < buf.length; i++) {
      expect(Number.isFinite(buf[i]), `buf[${i}]`).toBe(true);
    }
    expect(buf[24]).toBe(0);
    expect(buf[25]).toBe(1);
  });
});

import type { RingSpec } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import {
  CAVE_GLOW_HIGH_COUNT,
  CAVE_GLOW_LOW_COUNT,
  CAVE_GLOW_MAX_PULSE_HZ,
  CAVE_GLOW_UNIFORM_FLOATS,
  caveGlowCountForQuality,
  caveSeedToU32,
  computeCaveGlowStateInto,
  computeCaveWrapInto,
  createCaveGlowState,
  packCaveGlowUniforms,
} from './config.ts';

function sampleRing(overrides: Partial<RingSpec> = {}): RingSpec {
  return { ...debugRing(), seed: 919191n, ...overrides };
}

describe('underground-caves deterministic config (#1111)', () => {
  it('returns exact zero gains when above ground and open sky', () => {
    const ring = sampleRing();
    const state = createCaveGlowState();
    computeCaveGlowStateInto(ring, 0, 0, state);
    expect(state.fungalGain).toBe(0);
    expect(state.mineralGain).toBe(0);
    expect(state.emberGain).toBe(0);
    expect(state.depthFactor).toBe(0);

    computeCaveGlowStateInto(ring, 0.8, 0.01, state);
    expect(state.fungalGain).toBe(0);
    expect(state.mineralGain).toBe(0);
    expect(state.emberGain).toBe(0);
  });

  it('ramps fungal, mineral, and deep-ember bioluminescence monotonically with subterranean depth', () => {
    const ring = sampleRing();
    const shallow = createCaveGlowState();
    const mid = createCaveGlowState();
    const deep = createCaveGlowState();

    computeCaveGlowStateInto(ring, 5, 0.6, shallow);
    computeCaveGlowStateInto(ring, 24, 0.9, mid);
    computeCaveGlowStateInto(ring, 140, 1.0, deep);

    expect(shallow.fungalGain).toBeGreaterThan(0.1);
    expect(mid.mineralGain).toBeGreaterThan(shallow.mineralGain);
    expect(deep.emberGain).toBeGreaterThan(0.5);
    expect(shallow.emberGain).toBe(0);
    expect(deep.depthFactor).toBe(1);
  });

  it('suppresses organic fungal spores on vacuum rings while preserving mineral veins', () => {
    const vacuum = sampleRing({
      atmosphere: { ...sampleRing().atmosphere, density: 0 },
    });
    const state = createCaveGlowState();
    computeCaveGlowStateInto(vacuum, 30, 0.8, state);
    expect(state.fungalGain).toBe(0);
    expect(state.mineralGain).toBeGreaterThan(0.4);
  });

  it('handles NaN, Infinity, and huge Great-Ring coordinates safely', () => {
    const ring = sampleRing();
    const state = createCaveGlowState();
    computeCaveGlowStateInto(ring, Number.NaN, Number.POSITIVE_INFINITY, state);
    expect(state.fungalGain).toBe(0);
    expect(state.mineralGain).toBe(0);
    expect(state.emberGain).toBe(0);

    const wrap = { sFrac: 0, uFrac: 0, hFrac: 0 };
    computeCaveWrapInto(1e12 + 7.5, -1e9 - 3.25, -420.5, wrap);
    expect(wrap.sFrac).toBeGreaterThanOrEqual(0);
    expect(wrap.sFrac).toBeLessThan(1);
    expect(wrap.uFrac).toBeGreaterThanOrEqual(0);
    expect(wrap.uFrac).toBeLessThan(1);
    expect(wrap.hFrac).toBeGreaterThanOrEqual(0);
    expect(wrap.hFrac).toBeLessThan(1);

    computeCaveWrapInto(Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, wrap);
    expect(wrap).toEqual({ sFrac: 0, uFrac: 0, hFrac: 0 });

    const out = new Float32Array(CAVE_GLOW_UNIFORM_FLOATS);
    packCaveGlowUniforms(out, wrap, Number.NaN, Number.POSITIVE_INFINITY, Number.NaN, 42, state);
    for (let i = 0; i < out.length; i++) {
      expect(Number.isFinite(out[i]), `uniform[${i}]`).toBe(true);
    }
    expect(out[7]).toBeCloseTo(CAVE_GLOW_MAX_PULSE_HZ, 6);
    expect(CAVE_GLOW_MAX_PULSE_HZ).toBeLessThan(3);
  });

  it('produces deterministic ring-seeded palettes and scales instance counts by quality', () => {
    const r1 = sampleRing({ seed: 111_222_333n });
    const r2 = sampleRing({ seed: 999_888_777n });
    const s1a = createCaveGlowState();
    const s1b = createCaveGlowState();
    const s2 = createCaveGlowState();

    computeCaveGlowStateInto(r1, 25, 0.8, s1a);
    computeCaveGlowStateInto(r1, 25, 0.8, s1b);
    computeCaveGlowStateInto(r2, 25, 0.8, s2);

    expect(s1a).toEqual(s1b);
    expect(caveSeedToU32(r1.seed)).not.toBe(caveSeedToU32(r2.seed));
    expect(s1a.mineralRgb).not.toEqual(s2.mineralRgb);

    expect(caveGlowCountForQuality('low')).toBe(CAVE_GLOW_LOW_COUNT);
    expect(caveGlowCountForQuality('high')).toBe(CAVE_GLOW_HIGH_COUNT);
  });

  it('keeps wrap fractions strictly inside [0, 1) without -0 and guards nullish/negative uniform inputs (#2068)', () => {
    const wrap = { sFrac: 0, uFrac: 0, hFrac: 0 };
    computeCaveWrapInto(-1e-17, -24, -14, wrap);
    expect(wrap.sFrac).toBe(0);
    expect(Object.is(wrap.sFrac, -0)).toBe(false);
    expect(wrap.uFrac).toBe(0);
    expect(Object.is(wrap.uFrac, -0)).toBe(false);
    expect(wrap.hFrac).toBe(0);
    expect(Object.is(wrap.hFrac, -0)).toBe(false);

    const state = createCaveGlowState();
    computeCaveGlowStateInto(null as unknown as RingSpec, 25, 0.8, state);
    expect(state.fungalGain).toBe(0);
    expect(state.mineralGain).toBeGreaterThan(0);

    const out = new Float32Array(CAVE_GLOW_UNIFORM_FLOATS);
    const badState = createCaveGlowState();
    badState.fungalRgb = [-1, Number.NaN, 2];
    badState.mineralRgb = [Number.NEGATIVE_INFINITY, -0.5, 1];
    badState.emberRgb = [0.5, -2, Number.POSITIVE_INFINITY];
    packCaveGlowUniforms(
      out,
      null as unknown as { sFrac: number; uFrac: number; hFrac: number },
      0,
      0,
      0,
      Number.NaN,
      badState,
    );
    for (let i = 0; i < out.length; i++) {
      expect(Number.isFinite(out[i]), `uniform[${i}]`).toBe(true);
    }
    expect(out[6]).toBeGreaterThanOrEqual(0);
    expect(out[6]).toBeLessThan(1);
    expect(out[24]).toBe(0);
    expect(out[25]).toBeCloseTo(0.9, 5);
    expect(out[29]).toBe(0);
    expect(out[33]).toBe(0);

    // Nullish output targets & short Float32Array buffers return cleanly without throwing.
    expect(() =>
      computeCaveWrapInto(
        10,
        20,
        -5,
        null as unknown as { sFrac: number; uFrac: number; hFrac: number },
      ),
    ).not.toThrow();
    expect(() =>
      computeCaveGlowStateInto(
        sampleRing(),
        25,
        0.8,
        null as unknown as ReturnType<typeof createCaveGlowState>,
      ),
    ).not.toThrow();
    const shortOut = new Float32Array(4);
    expect(() => packCaveGlowUniforms(shortOut, wrap, 0, 0, 0, 1, state)).not.toThrow();
    expect(Array.from(shortOut)).toEqual([0, 0, 0, 0]);
  });
});

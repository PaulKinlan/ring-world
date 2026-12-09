import type { RingSpec } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import {
  computeNightGain,
  computeSisterRings,
  createArchStormPool,
  createCoronaParams,
  createMeteorPool,
  eclipseEdgeSignFromDayFraction,
  evaluateArchStormsInto,
  evaluateCoronaInto,
  evaluateMeteorsInto,
  type LightQuerySample,
} from './schedule.ts';

function squaresRing(): RingSpec {
  const base = debugRing();
  return {
    ...base,
    seed: 123456789n,
    light: {
      kind: 'squares',
      plates: {
        count: 20,
        plateRadiusM: base.radiusM * 0.28,
        angularLength: Math.PI / 20,
        periodS: 86_400,
        phase: 0,
      },
    },
  };
}

function makeLightSample(sunVisible: number, skyLight = 0.2): LightQuerySample {
  return {
    sunDirLocal: [0.2, 0.05, 0.978],
    sunVisible,
    skyLight,
  };
}

describe('sky delighters deterministic scheduling (#192)', () => {
  it('maps skyLight smoothly into nightGain (1 at night, 0 at noon)', () => {
    expect(computeNightGain(0)).toBe(1);
    expect(computeNightGain(0.04)).toBe(1);
    expect(computeNightGain(0.2)).toBeGreaterThan(0.1);
    expect(computeNightGain(0.2)).toBeLessThan(0.9);
    expect(computeNightGain(0.5)).toBe(0);
    expect(computeNightGain(1)).toBe(0);
  });

  it('produces deterministic unit-normalized sister rings across seeds', () => {
    const a = computeSisterRings(12345);
    const b = computeSisterRings(12345);
    expect(a).toEqual(b);

    let withOneOrTwo = 0;
    for (let seed = 1; seed <= 50; seed++) {
      const rings = computeSisterRings(seed * 97);
      expect(rings.length).toBeLessThanOrEqual(2);
      if (rings.length > 0) withOneOrTwo++;
      for (const r of rings) {
        const cLen = Math.hypot(...r.centerDir);
        const aLen = Math.hypot(...r.axis);
        expect(cLen).toBeCloseTo(1, 5);
        expect(aLen).toBeCloseTo(1, 5);
        expect(r.angularRadiusRad).toBeGreaterThan(0.008);
        expect(r.angularRadiusRad).toBeLessThan(0.05);
      }
    }
    expect(withOneOrTwo).toBeGreaterThan(30);
  });

  it('generates sparse, deterministic, WCAG-smooth shooting stars strictly at night', () => {
    const poolA = createMeteorPool();
    const poolB = createMeteorPool();

    expect(evaluateMeteorsInto(42, 12.3, 0, poolA)).toBe(0);
    expect(poolA.every((m) => !m.active)).toBe(true);

    // Sweep 60 seconds in 0.1 s steps and verify meteors appear sparsely with smooth intensity.
    let activeSamples = 0;
    let peakBrightness = 0;
    let maxStepDelta = 0;
    let prevSlot0Lum = 0;
    for (let step = 0; step < 600; step++) {
      const t = step * 0.1;
      const countA = evaluateMeteorsInto(42, t, 1, poolA);
      const countB = evaluateMeteorsInto(42, t, 1, poolB);
      expect(countA).toBe(countB);
      expect(poolA).toEqual(poolB);
      if (countA > 0) activeSamples++;
      const s0 = poolA[0];
      const lum = s0?.active ? Math.max(s0.r, s0.g, s0.b) : 0;
      if (lum > peakBrightness) peakBrightness = lum;
      if (step > 0) maxStepDelta = Math.max(maxStepDelta, Math.abs(lum - prevSlot0Lum));
      prevSlot0Lum = lum;
      for (const m of poolA) {
        if (!m.active) continue;
        expect(Math.hypot(m.startX, m.startY, m.startZ)).toBeCloseTo(1, 4);
        expect(Math.hypot(m.tanX, m.tanY, m.tanZ)).toBeCloseTo(1, 4);
        // Tangent is orthogonal to startDir.
        expect(Math.abs(m.startX * m.tanX + m.startY * m.tanY + m.startZ * m.tanZ)).toBeLessThan(
          1e-3,
        );
      }
    }
    // Sparse: active less than 40% of the time yet definitely visible across 60 seconds.
    expect(activeSamples).toBeGreaterThan(15);
    expect(activeSamples).toBeLessThan(260);
    expect(peakBrightness).toBeGreaterThan(0.8);
    // Smooth sin^2 fade: intensity never jumps violently in a 0.1 s step.
    expect(maxStepDelta).toBeLessThan(1.2);
  });

  it('activates shadow-plate diamond-ring corona only during partial eclipse on shadow-squares rings', () => {
    const ring = squaresRing();
    const corona = createCoronaParams();

    // Full noon -> 0
    expect(evaluateCoronaInto(ring, makeLightSample(1.0, 1.0), corona)).toBe(0);
    // Deep eclipse -> 0
    expect(evaluateCoronaInto(ring, makeLightSample(0.0, 0.0), corona)).toBe(0);
    // Partial shadow-plate occultation -> strong smooth corona
    const peak = evaluateCoronaInto(ring, makeLightSample(0.2, 0.12), corona);
    expect(peak).toBeGreaterThan(0.8);
    expect(Math.hypot(corona.diamondX, corona.diamondY, corona.diamondZ)).toBeCloseTo(1, 4);
    expect(
      Math.abs(
        corona.starX * corona.diamondX +
          corona.starY * corona.diamondY +
          corona.starZ * corona.diamondZ,
      ),
    ).toBeLessThan(1e-4);

    // Non-shadow-square rings emit 0 corona.
    const orbital = {
      ...ring,
      light: { kind: 'orbital' as const, orbit: { dayLengthS: 86_400, phase: 0, tiltRad: 0.2 } },
    };
    expect(evaluateCoronaInto(orbital, makeLightSample(0.2, 0.12), corona)).toBe(0);
    expect(corona.diamondFlare).toBe(0);
  });

  it('couples burnt-orange diamond-ring diffraction flare and ingress/egress limb to live eclipse phase (WCAG smooth)', () => {
    const ring = squaresRing();
    expect(eclipseEdgeSignFromDayFraction(0.75)).toBe(1);
    expect(eclipseEdgeSignFromDayFraction(0.5)).toBe(1);
    expect(eclipseEdgeSignFromDayFraction(0.25)).toBe(-1);
    expect(eclipseEdgeSignFromDayFraction(0)).toBe(-1);
    expect(eclipseEdgeSignFromDayFraction(Number.NaN)).toBe(1);

    const ingress = createCoronaParams();
    const egress = createCoronaParams();
    expect(evaluateCoronaInto(ring, makeLightSample(0.12, 0.1), ingress, 1)).toBeGreaterThan(0.8);
    expect(evaluateCoronaInto(ring, makeLightSample(0.12, 0.1), egress, -1)).toBeGreaterThan(0.8);
    expect(ingress.edgeSign).toBe(1);
    expect(egress.edgeSign).toBe(-1);
    expect(ingress.diamondFlare).toBeCloseTo(1, 5);
    expect(egress.diamondFlare).toBeCloseTo(1, 5);
    // Ingress (+s) and egress (-s) place the diamond-ring bead on exact opposite limbs of the star.
    const dot =
      ingress.diamondX * egress.diamondX +
      ingress.diamondY * egress.diamondY +
      ingress.diamondZ * egress.diamondZ;
    expect(dot).toBeCloseTo(-1, 4);

    // Mid-partial eclipse (0.65) keeps a gentle penumbra corona while diamondFlare drops to 0.
    const midPartial = createCoronaParams();
    expect(evaluateCoronaInto(ring, makeLightSample(0.65, 0.55), midPartial, 1)).toBeGreaterThan(
      0.2,
    );
    expect(midPartial.diamondFlare).toBe(0);

    // Deep eclipse and full daylight strictly zero both strength and diamondFlare.
    const zeroed = createCoronaParams();
    expect(evaluateCoronaInto(ring, makeLightSample(0.004, 0.0), zeroed, 1)).toBe(0);
    expect(zeroed.diamondFlare).toBe(0);
    expect(evaluateCoronaInto(ring, makeLightSample(0.97, 1.0), zeroed, 1)).toBe(0);
    expect(zeroed.diamondFlare).toBe(0);

    // Smooth WCAG-calm sweep across sunVisible in [0, 1] (zero discontinuous jumps).
    const sweep = createCoronaParams();
    let prevStrength = 0;
    let prevFlare = 0;
    let maxStrengthStep = 0;
    let maxFlareStep = 0;
    for (let i = 0; i <= 200; i++) {
      const vis = i / 200;
      const s = evaluateCoronaInto(ring, makeLightSample(vis, vis), sweep, 1);
      if (i > 0) {
        maxStrengthStep = Math.max(maxStrengthStep, Math.abs(s - prevStrength));
        maxFlareStep = Math.max(maxFlareStep, Math.abs(sweep.diamondFlare - prevFlare));
      }
      prevStrength = s;
      prevFlare = sweep.diamondFlare;
    }
    expect(maxStrengthStep).toBeLessThan(0.1);
    expect(maxFlareStep).toBeLessThan(0.12);
  });

  it('produces slow distant arch storm pinpricks only on atmospheric rings at night', () => {
    const ring = debugRing();
    const storms = createArchStormPool();
    expect(evaluateArchStormsInto(ring, 0, 0, 5.0, 0.0, storms)).toBe(0);

    let hits = 0;
    for (let t = 0; t < 30; t += 0.25) {
      hits += evaluateArchStormsInto(ring, 0, 0, t, 1.0, storms);
    }
    expect(hits).toBeGreaterThan(2);

    const vacuum = { ...ring, atmosphere: { ...ring.atmosphere, density: 0 } };
    expect(evaluateArchStormsInto(vacuum, 0, 0, 5.0, 1.0, storms)).toBe(0);
  });

  it('guards non-finite skyLight, sunDirLocal, timeS, and coordinates (#707)', () => {
    expect(computeNightGain(Number.NaN)).toBe(0);
    expect(computeNightGain(Number.POSITIVE_INFINITY)).toBe(0);
    expect(computeNightGain(Number.NEGATIVE_INFINITY)).toBe(1);

    const meteors = createMeteorPool();
    expect(evaluateMeteorsInto(42, Number.NaN, Number.NaN, meteors)).toBe(0);

    const ring = squaresRing();
    const corona = createCoronaParams();
    expect(evaluateCoronaInto(ring, makeLightSample(Number.NaN, 0.2), corona)).toBe(0);
    const infSun = evaluateCoronaInto(
      ring,
      { sunDirLocal: [Number.POSITIVE_INFINITY, 0, 1], sunVisible: 0.2, skyLight: 0.2 },
      corona,
    );
    expect(infSun).toBeGreaterThan(0);
    expect(Number.isFinite(corona.diamondX)).toBe(true);
    expect(Number.isFinite(corona.diamondY)).toBe(true);
    expect(Number.isFinite(corona.diamondZ)).toBe(true);

    const storms = createArchStormPool();
    expect(evaluateArchStormsInto(ring, Number.NaN, 0, 5, 1, storms)).toBe(0);
    expect(evaluateArchStormsInto(ring, 0, Number.POSITIVE_INFINITY, 5, 1, storms)).toBe(0);
  });
});

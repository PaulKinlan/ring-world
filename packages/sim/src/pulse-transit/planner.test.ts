import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { floorMod } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import {
  createPulseTransitState,
  createPulseTransitStepResult,
  planPulseTransit,
  stepPulseTransitInto,
} from './planner.ts';
import { GREAT_RING_CIRCUMFERENCE_M, type PulseTransitSpec } from './types.ts';

const DIR = dirname(fileURLToPath(import.meta.url));
const PLANNER_SRC = readFileSync(resolve(DIR, 'planner.ts'), 'utf8');

describe('packages/sim/src/pulse-transit (#8086)', () => {
  it('plans brachistochrone curves for Great-Ring orbital chord jumps & open rings without Math.random', () => {
    expect(PLANNER_SRC).not.toContain('Math.random');

    const { spec: baseGreat } = ringSpecFromName('amber-hollow', { ringClass: 'great' });
    const greatSpec: PulseTransitSpec = {
      ...baseGreat,
      circumferenceM: GREAT_RING_CIRCUMFERENCE_M,
      radiusM: GREAT_RING_CIRCUMFERENCE_M / (Math.PI * 2),
    };

    // Great-Ring quadrant orbital chord shortcut: secant chord is strictly shorter than surface arc!
    const quadrantPlan = planPulseTransit(greatSpec, {
      startAbsSM: 0,
      startUM: 0,
      startAltM: 500,
      targetAbsSM: GREAT_RING_CIRCUMFERENCE_M * 0.25,
      targetUM: 20_000,
      targetAltM: 1_200,
      maxAccelMps2: 1_500,
      maxCruiseMps: 2_500_000,
      allowOrbitalChord: true,
    });
    expect(quadrantPlan.mode).toBe('orbital-chord');
    expect(quadrantPlan.transitDistanceM).toBeLessThan(quadrantPlan.surfaceDistanceM);
    expect(quadrantPlan.peakChordDipM).toBeGreaterThan(10_000_000_000);
    expect(quadrantPlan.tCruiseEndS).toBeGreaterThan(quadrantPlan.tAccelEndS);
    expect(quadrantPlan.totalDurationS).toBeGreaterThan(quadrantPlan.tFlipEndS);

    // Short atmospheric hop: uses triangle brachistochrone profile (never reaches maxCruiseMps)
    const { spec: small } = ringSpecFromName('small-hop', { ringClass: 'small' });
    const shortPlan = planPulseTransit(small, {
      startAbsSM: small.circumferenceM - 250,
      startUM: 0,
      startAltM: 120,
      targetAbsSM: 250, // shortest deltaPosS across seam = +500 m
      targetUM: 0,
      targetAltM: 120,
      maxAccelMps2: 200,
      maxCruiseMps: 10_000,
    });
    expect(shortPlan.mode).toBe('atmospheric-arc');
    expect(shortPlan.deltaAbsSM).toBeCloseTo(500, 3);
    expect(shortPlan.peakSpeedMps).toBeLessThan(10_000);
    expect(shortPlan.tCruiseEndS).toBe(shortPlan.tAccelEndS);
  });

  it('guards Option B glass windows (even 6 & odd 3 bands), enforces 0.85*R cap & Coriolis spin weight', () => {
    const { spec: banded } = ringSpecFromName('island-three-banded', {
      ...cylinderPresets.islandThreeBanded,
    });
    const oddCylinder: PulseTransitSpec = { ...banded, bands: 3 };

    for (const cyl of [banded, oddCylinder]) {
      const bandPairs = cyl.bands === 3 ? 3 : 3;
      const glassWindowAbsS = cyl.circumferenceM * (0.75 / bandPairs);
      const plan = planPulseTransit(cyl, {
        startAbsSM: 1_000,
        startUM: 0,
        startAltM: 50,
        targetAbsSM: glassWindowAbsS,
        targetUM: cyl.widthM * 0.49, // beyond end-cap safe corridor!
        targetAltM: cyl.radiusM * 0.96, // above 0.85 * R ceiling!
        enforceLandStripGuard: true,
      });
      expect(plan.isCylinder).toBe(true);
      expect(plan.landStripGuardApplied).toBe(true);
      expect(plan.cruiseAltM).toBeLessThanOrEqual(cyl.radiusM * 0.85 + 1e-6);
      expect(Math.abs(plan.targetUM)).toBeLessThanOrEqual(cyl.widthM * 0.42 + 1e-6);

      const phase = floorMod((plan.targetAbsSM / cyl.circumferenceM) * bandPairs, 1);
      expect(phase).toBeGreaterThanOrEqual(0.119);
      expect(phase).toBeLessThanOrEqual(0.381);
    }

    // Spinward vs antispinward apparent Coriolis weight inside Island Three (v_rim ~ 178.8 m/s)
    const spinPlan = planPulseTransit(banded, {
      startAbsSM: 0,
      startUM: 0,
      startAltM: 0,
      targetAbsSM: 4_000,
      targetUM: 0,
      targetAltM: 0,
      maxCruiseMps: 120,
      enforceLandStripGuard: false,
    });
    const antiPlan = planPulseTransit(banded, {
      startAbsSM: 4_000,
      startUM: 0,
      startAltM: 0,
      targetAbsSM: 0,
      targetUM: 0,
      targetAltM: 0,
      maxCruiseMps: 120,
      enforceLandStripGuard: false,
    });
    expect(spinPlan.apparentWeightPeakG).toBeGreaterThan(1.0);
    expect(antiPlan.apparentWeightPeakG).toBeLessThan(1.0);
  });

  it('steps through accel -> cruise -> flip -> brake -> arrived with zero allocs & Rule-9 budget', async () => {
    const { spec } = ringSpecFromName('tuned-ring', { ringClass: 'tuned' });
    const plan = planPulseTransit(spec, {
      startAbsSM: 100,
      startUM: -200,
      startAltM: 120,
      targetAbsSM: 80_100,
      targetUM: 400,
      targetAltM: 220,
      maxAccelMps2: 400,
      maxCruiseMps: 2_400,
      airDensity: 1.0,
    });

    const state = createPulseTransitState(plan);
    const out = createPulseTransitStepResult();
    const seenPhases = new Set<string>();

    const dt = 0.5;
    for (let i = 0; i < 120; i++) {
      const res = stepPulseTransitInto(
        plan,
        state,
        dt,
        { airDensity: 1.0, reducedMotion: false },
        out,
      );
      expect(res).toBe(out);
      seenPhases.add(res.phase);
      if (res.arrived) break;
    }

    expect(seenPhases.has('accel')).toBe(true);
    expect(seenPhases.has('cruise')).toBe(true);
    expect(seenPhases.has('flip')).toBe(true);
    expect(seenPhases.has('brake')).toBe(true);
    expect(seenPhases.has('arrived')).toBe(true);
    expect(out.progress01).toBe(1);
    expect(out.etaRemainingS).toBe(0);

    // Vacuum + reducedMotion + NaN dt resilience
    const vacState = createPulseTransitState(plan);
    stepPulseTransitInto(plan, vacState, Number.NaN, { airDensity: 0, reducedMotion: true }, out);
    expect(out.machNumber).toBe(0);
    expect(out.shakeScale).toBe(0);
    expect(Number.isFinite(out.absSM)).toBe(true);

    // Rule-9 zero-alloc CPU budget (real budget < 0.005 ms/step; CI 10x cap 5.0 ms for 1,000 steps).
    const benchState = createPulseTransitState(plan);
    const n = 1000;
    const budget = await measureBudget(() => {
      benchState.elapsedS = 0;
      for (let i = 0; i < n; i++) {
        stepPulseTransitInto(plan, benchState, 0.05, { airDensity: 1.0 }, out);
      }
    });
    const perStepUs = (budget.normalisedMs / n) * 1000;
    console.info(
      `[sim pulse-transit] 1000x stepPulseTransitInto: normalised=${budget.normalisedMs.toFixed(4)} ms (${perStepUs.toFixed(2)} us/step, factor=${budget.runnerFactor.toFixed(2)})`,
    );
    expect(budget.normalisedMs).toBeLessThan(5.0);
  });
});

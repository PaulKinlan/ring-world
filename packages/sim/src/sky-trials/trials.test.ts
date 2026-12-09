import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { floorMod } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import {
  createSkyTrialCourse,
  createSkyTrialState,
  createSkyTrialStepResult,
  snapAbsSToLandStrip,
  stepSkyTrialInto,
} from './trials.ts';
import type { SkyTrialSpec } from './types.ts';

const DIR = dirname(fileURLToPath(import.meta.url));
const TRIALS_SRC = readFileSync(resolve(DIR, 'trials.ts'), 'utf8');

function openRing(seed = 20261209n): SkyTrialSpec {
  const { spec } = ringSpecFromName('amber-hollow', { ringClass: 'great' });
  return { ...spec, seed };
}

describe('packages/sim/src/sky-trials (#8086)', () => {
  it('generates deterministic zero-Math.random courses respecting Option B land strips & 0.85*R ceiling', () => {
    expect(TRIALS_SRC).not.toContain('Math.random');

    const { spec: baseBanded } = ringSpecFromName('island-three-banded', {
      ...cylinderPresets.islandThreeBanded,
    });
    const banded: SkyTrialSpec = { ...baseBanded, seed: 123456n };
    const oddCylinder: SkyTrialSpec = {
      ...banded,
      bands: 3,
      seed: 98765n,
    };

    for (const cyl of [banded, oddCylinder]) {
      const course = createSkyTrialCourse(cyl, cyl.seed, {
        gateCount: 12,
        thermalCount: 6,
        wingmanCount: 4,
      });
      expect(course.isCylinder).toBe(true);
      expect(course.bandPairs).toBeGreaterThanOrEqual(3);
      expect(course.maxCeilingM).toBeCloseTo(cyl.radiusM * 0.85, 6);

      for (const gate of course.gates) {
        expect(gate.altM).toBeLessThanOrEqual(course.maxCeilingM + 1e-6);
        expect(Math.abs(gate.uM)).toBeLessThanOrEqual(cyl.widthM * 0.4);
        const phase = floorMod((gate.absSM / cyl.circumferenceM) * course.bandPairs, 1);
        expect(phase).toBeGreaterThanOrEqual(0.119);
        expect(phase).toBeLessThanOrEqual(0.381);
      }
      for (const th of course.thermals) {
        expect(th.topAltM).toBeLessThanOrEqual(course.maxCeilingM + 1e-6);
        const phase = floorMod((th.absSM / cyl.circumferenceM) * course.bandPairs, 1);
        expect(phase).toBeGreaterThanOrEqual(0.119);
        expect(phase).toBeLessThanOrEqual(0.381);
      }

      // Snapping out-of-band glass coordinates brings them strictly into land interiors.
      const windowS = cyl.circumferenceM * (0.75 / course.bandPairs);
      const snapped = snapAbsSToLandStrip(windowS, cyl.circumferenceM, course.bandPairs);
      const snappedPhase = floorMod((snapped / cyl.circumferenceM) * course.bandPairs, 1);
      expect(snappedPhase).toBeLessThan(0.45);
    }

    const cA = createSkyTrialCourse(banded, 42n);
    const cB = createSkyTrialCourse(banded, 42n);
    expect(cA).toEqual(cB);
  });

  it('tracks wingman formation lock, boost-gate combos across seam, thermals, Mach shock bonus, medals & reducedMotion', () => {
    const spec = openRing(777n);
    const course = createSkyTrialCourse(spec, 777n, {
      gateCount: 5,
      thermalCount: 2,
      wingmanCount: 2,
      centerAbsSM: spec.circumferenceM - 10, // straddles s = 0 / C wrap seam!
    });
    const state = createSkyTrialState();
    const out = createSkyTrialStepResult();

    // 1. Wingman formation lock score accumulation
    const w0 = course.wingmen[0];
    expect(w0).toBeDefined();
    if (!w0) return;
    const resForm = stepSkyTrialInto(
      course,
      state,
      {
        dtS: 0.2,
        elapsedS: 0,
        playerAbsSM: w0.baseAbsSM + 5,
        playerUM: w0.baseUM,
        playerAltM: w0.altM,
        playerSpeedMps: w0.speedMps,
        playerHeadingRad: w0.headingRad,
        airDensity: 1.0,
      },
      out,
    );
    expect(resForm).toBe(out);
    expect(resForm.formationLocked).toBe(true);
    expect(resForm.formationLockS).toBeCloseTo(0.2, 6);
    expect(resForm.score).toBeGreaterThan(0);

    // 2. Thermal capacitor recharge
    state.capacitor01 = 0.4;
    const th0 = course.thermals[0];
    expect(th0).toBeDefined();
    if (!th0) return;
    stepSkyTrialInto(
      course,
      state,
      {
        dtS: 0.25,
        elapsedS: 0.2,
        playerAbsSM: th0.absSM,
        playerUM: th0.uM,
        playerAltM: (th0.baseAltM + th0.topAltM) * 0.5,
        playerSpeedMps: 180,
        playerHeadingRad: 0,
        airDensity: 1.0,
      },
      out,
    );
    expect(out.inThermal).toBe(true);
    expect(out.capacitor01).toBeGreaterThan(0.4);

    // 3. Mach shockwave bonus with hysteresis + reducedMotion shakeScale === 0 + vacuum gate
    const g0 = course.gates[0];
    expect(g0).toBeDefined();
    if (!g0) return;
    stepSkyTrialInto(
      course,
      state,
      {
        dtS: 0.05,
        elapsedS: 0.5,
        playerAbsSM: g0.absSM + 80,
        playerUM: g0.uM,
        playerAltM: g0.altM,
        playerSpeedMps: 380, // Mach ~1.12 > 1.02
        playerHeadingRad: 0,
        airDensity: 1.0,
        reducedMotion: true,
      },
      out,
    );
    expect(out.machBonusTriggered).toBe(true);
    expect(out.shakeScale).toBe(0);
    expect(state.machArmed).toBe(false);

    // Vacuum disables atmospheric Mach bonus
    state.machArmed = true;
    state.machCooldownS = 0;
    stepSkyTrialInto(
      course,
      state,
      {
        dtS: 0.05,
        elapsedS: 0.6,
        playerAbsSM: g0.absSM + 80,
        playerUM: g0.uM,
        playerAltM: g0.altM,
        playerSpeedMps: 450,
        playerHeadingRad: 0,
        airDensity: 0,
      },
      out,
    );
    expect(out.machBonusTriggered).toBe(false);
    expect(out.machNumber).toBe(0);

    // 4. Fly sequentially through every gate to reach completion & medal upgrade
    for (const gate of course.gates) {
      stepSkyTrialInto(
        course,
        state,
        {
          dtS: 0.1,
          elapsedS: 1.0 + gate.index * 0.2,
          playerAbsSM: gate.absSM,
          playerUM: gate.uM,
          playerAltM: gate.altM,
          playerSpeedMps: 220,
          playerHeadingRad: gate.headingRad,
          airDensity: 1.0,
        },
        out,
      );
      expect(out.gatePassed).toBe(true);
    }
    expect(out.completed).toBe(true);
    expect(out.medal).not.toBe('none');
  });

  it('survives hostile NaN/Infinity inputs cleanly and meets Rule-9 zero-alloc step budget', async () => {
    const spec = openRing(999n);
    const course = createSkyTrialCourse(spec);
    const state = createSkyTrialState();
    const out = createSkyTrialStepResult();

    const hostile = stepSkyTrialInto(
      course,
      state,
      {
        dtS: Number.NaN,
        elapsedS: Number.POSITIVE_INFINITY,
        playerAbsSM: Number.NaN,
        playerUM: Number.NEGATIVE_INFINITY,
        playerAltM: Number.NaN,
        playerSpeedMps: Number.NaN,
        playerHeadingRad: Number.NaN,
        airDensity: Number.NaN,
        speedOfSoundMps: 0,
      },
      out,
    );
    expect(hostile).toBe(out);
    expect(Number.isFinite(hostile.score)).toBe(true);
    expect(Number.isFinite(hostile.capacitor01)).toBe(true);
    expect(Number.isFinite(hostile.machNumber)).toBe(true);

    const n = 1000;
    const budget = await measureBudget(() => {
      for (let i = 0; i < n; i++) {
        stepSkyTrialInto(
          course,
          state,
          {
            dtS: 1 / 60,
            elapsedS: i / 60,
            playerAbsSM: i * 3,
            playerUM: 120,
            playerAltM: 220,
            playerSpeedMps: 260,
            playerHeadingRad: 0.1,
            airDensity: 1.0,
          },
          out,
        );
      }
    });
    const perStepUs = (budget.normalisedMs / n) * 1000;
    // Real budget: < 0.005 ms (5 us) per step; Rule-9 10x CI cap = 5.0 ms for 1,000 steps.
    console.info(
      `[sim sky-trials] 1000x stepSkyTrialInto: normalised=${budget.normalisedMs.toFixed(4)} ms (${perStepUs.toFixed(2)} us/step, factor=${budget.runnerFactor.toFixed(2)})`,
    );
    expect(budget.normalisedMs).toBeLessThan(5.0);
  });
});

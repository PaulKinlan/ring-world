// Unit & performance tests for M5 Survival Thermal Exposure, Shelter-Enclosure Warmth Coupling,
// O'Neill Option B Glass-Strip Exposure, Variable-G Traversal & Gather Yield Tables (#4763).
import type { RingPos } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import {
  computeGravityTraversalCost,
  createSurvivalExposureSample,
  evaluateSurvivalExposureInto,
  evaluateSurvivalGatherYield,
  isSurvivalPosOnOptionBWindow,
  resolveSurvivalOptionBBandPairs,
  SURVIVAL_GATHER_YIELD_TABLE,
} from './index.ts';

describe('sim-survival M5 Thermal Exposure, Option B Glass, Variable-G & Yield Tables (#4763)', () => {
  it('couples shelter enclosure, hearth warmth, insulated cloak/torch, and vacuum/pressurized honesty', async () => {
    const base = ringSpecFromName('amber-hollow', { ringClass: 'bishop' }).spec;
    const pos: RingPos = { ts0: 4, s: 12, u: 0, h: 15 };
    const sample = createSurvivalExposureSample();

    // Exposed in cold wind & rain -> chilly, negative warmth delta
    evaluateSurvivalExposureInto(
      base,
      pos,
      {
        ambientTempC: -4,
        windMps: 14,
        wetness: 0.7,
        sunVisible: 0.1,
        enclosureFactor: 0,
        hearthWarmth: 0,
      },
      sample,
    );
    expect(sample.effectiveTempC).toBeLessThan(-8);
    expect(sample.warmthDeltaPerS).toBeLessThan(0);
    expect(sample.vacuumExposed).toBe(false);
    expect(sample.forageAllowed).toBe(true);
    const exposedTemp = sample.effectiveTempC;

    // Cloak + ember torch improve perceived temperature cleanly
    evaluateSurvivalExposureInto(
      base,
      pos,
      {
        ambientTempC: -4,
        windMps: 14,
        wetness: 0.7,
        sunVisible: 0.1,
        insulatedCloak: true,
        emberTorch: true,
      },
      sample,
    );
    expect(sample.effectiveTempC).toBeGreaterThan(exposedTemp + 10);

    // Full shelter enclosure + hearth flips warmth recovery strongly positive
    evaluateSurvivalExposureInto(
      base,
      pos,
      {
        ambientTempC: -4,
        windMps: 14,
        wetness: 0.2,
        sunVisible: 0,
        enclosureFactor: 0.95,
        hearthWarmth: 0.9,
      },
      sample,
    );
    expect(sample.effectiveTempC).toBeGreaterThan(10);
    expect(sample.warmthDeltaPerS).toBeGreaterThan(8);

    // Vacuum ring honesty: unprotected vacuum (density = 0) fails air & warmth; pressurized dome restores 20 °C / 1.0 air
    const vacuumRing = { ...base, atmosphere: { ...base.atmosphere, density: 0 } };
    evaluateSurvivalExposureInto(
      vacuumRing,
      pos,
      { sunVisible: 0, pressurizedDome: false },
      sample,
    );
    expect(sample.vacuumExposed).toBe(true);
    expect(sample.effectiveAirDensity).toBe(0);
    expect(sample.forageAllowed).toBe(false);
    expect(sample.warmthDeltaPerS).toBeLessThan(-4);

    evaluateSurvivalExposureInto(vacuumRing, pos, { sunVisible: 0, pressurizedDome: true }, sample);
    expect(sample.vacuumExposed).toBe(false);
    expect(sample.pressurizedSafe).toBe(true);
    expect(sample.effectiveAirDensity).toBe(1);
    expect(sample.effectiveTempC).toBe(20);
    expect(sample.warmthDeltaPerS).toBeGreaterThan(10);

    // Rule-9 zero-alloc hot-path budget (< 0.05 ms real / < 0.50 ms 10x CI cap)
    const n = 2_000;
    const budget = await measureBudget(
      () => {
        for (let i = 0; i < n; i++) {
          evaluateSurvivalExposureInto(
            base,
            pos,
            { ambientTempC: 10, windMps: 6, enclosureFactor: 0.8, hearthWarmth: 0.7 },
            sample,
          );
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 5 },
    );
    const perCallMs = budget.normalisedMs / n;
    console.log(
      `[sim-survival-exposure] evaluateSurvivalExposureInto=${(perCallMs * 1000).toFixed(3)}us/call (factor=${budget.runnerFactor.toFixed(2)}, budget=50us)`,
    );
    expect(perCallMs).toBeLessThan(0.5);
  });

  it("enforces O'Neill Option B even bands=6 & odd bands=3 glass-bay exposure, variable-G stamina, and salvage yields", () => {
    const base = ringSpecFromName('island-three', { ringClass: 'bishop' }).spec;
    const oneillEven = {
      ...base,
      ends: 'caps' as const,
      bands: 6,
      circumferenceM: 20_480,
      radiusM: 3_259,
      widthM: 32_000,
      gravityG: 1.0,
      condition: 'failing' as const,
      generator: 'oneill-banded-v1' as const,
    };
    const oneillOdd = { ...oneillEven, bands: 3 };
    const oneillOptionA = { ...oneillEven, bands: 1, generator: 'oneill-habitat-v1' as const };

    expect(resolveSurvivalOptionBBandPairs(base)).toBe(0);
    expect(resolveSurvivalOptionBBandPairs(oneillOptionA)).toBe(0);
    expect(resolveSurvivalOptionBBandPairs(oneillEven)).toBe(3);
    expect(resolveSurvivalOptionBBandPairs(oneillOdd)).toBe(3);

    const glassAbsS = oneillEven.circumferenceM * (0.72 / 3);
    const glassPos: RingPos = { ts0: Math.floor(glassAbsS / 64), s: glassAbsS % 64, u: 0, h: 10 };
    const landAbsS = oneillEven.circumferenceM * (0.25 / 3);
    const landPos: RingPos = { ts0: Math.floor(landAbsS / 64), s: landAbsS % 64, u: 0, h: 10 };

    const sampleLand = createSurvivalExposureSample();
    const sampleGlass = createSurvivalExposureSample();

    for (const cyl of [oneillEven, oneillOdd]) {
      expect(isSurvivalPosOnOptionBWindow(cyl, glassPos)).toBe(true);
      expect(isSurvivalPosOnOptionBWindow(cyl, landPos)).toBe(false);

      evaluateSurvivalExposureInto(cyl, landPos, { ambientTempC: 24, sunVisible: 1 }, sampleLand);
      evaluateSurvivalExposureInto(cyl, glassPos, { ambientTempC: 24, sunVisible: 1 }, sampleGlass);
      expect(sampleGlass.onOptionBWindow).toBe(true);
      expect(sampleGlass.forageAllowed).toBe(false);
      expect(sampleLand.forageAllowed).toBe(true);
      // Sunlit glass bay has higher radiant heat & hydration multiplier
      expect(sampleGlass.effectiveTempC).toBeGreaterThan(sampleLand.effectiveTempC + 4);
      expect(sampleGlass.hydrationMultiplier).toBeGreaterThan(sampleLand.hydrationMultiplier);

      // Organic foraging blocked on glass, allowed on Land Strip; builder-salvage allowed on both
      const glassForage = evaluateSurvivalGatherYield(cyl, glassPos, 'forage-flora');
      expect(glassForage.allowed).toBe(false);
      expect(glassForage.reason).toBe('option-b-window');
      expect(glassForage.nutrition).toBe(0);

      const landForage = evaluateSurvivalGatherYield(cyl, landPos, 'forage-flora');
      expect(landForage.allowed).toBe(true);
      expect(landForage.nutrition).toBe(SURVIVAL_GATHER_YIELD_TABLE['forage-flora'].nutrition);

      const glassSalvage = evaluateSurvivalGatherYield(cyl, glassPos, 'builder-salvage');
      expect(glassSalvage.allowed).toBe(true);
      expect(glassSalvage.salvage).toBeGreaterThan(
        SURVIVAL_GATHER_YIELD_TABLE['builder-salvage'].salvage,
      );
    }

    // Variable gravity 0.2g .. 2.5g stamina scaling
    const lowG = computeGravityTraversalCost({ gravityG: 0.25 }, true);
    const earthG = computeGravityTraversalCost({ gravityG: 1.0 }, true);
    const highG = computeGravityTraversalCost({ gravityG: 2.2 }, true);
    expect(lowG.staminaDrainMultiplier).toBeLessThan(earthG.staminaDrainMultiplier);
    expect(highG.staminaDrainMultiplier).toBeGreaterThan(earthG.staminaDrainMultiplier);
    expect(highG.highGravityStrain).toBe(true);
    expect(lowG.jumpHeightFactor).toBeGreaterThan(earthG.jumpHeightFactor);
  });
});

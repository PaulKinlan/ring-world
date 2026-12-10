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
  isSurvivalVacuumRing,
  resolveSurvivalOptionBBandPairs,
  SURVIVAL_GATHER_YIELD_TABLE,
  snapSurvivalPosToLandStripInto,
  wrapSurvivalAbsS,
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

  it('handles defaulted oneill-banded-v1 Option B bands, overflow-safe ts0 wrap, land-strip snap, and NaN exposure inputs', () => {
    const base = ringSpecFromName('island-three-defaulted', { ringClass: 'bishop' }).spec;
    const oneillDefaulted = {
      ...base,
      ends: 'caps' as const,
      bands: undefined,
      circumferenceM: 20_480,
      radiusM: 3_259,
      widthM: 32_000,
      gravityG: 1.0,
      generator: 'oneill-banded-v1' as const,
    };
    const oneillNanBands = { ...oneillDefaulted, bands: Number.NaN };
    const oneillExplicitOptionA = { ...oneillDefaulted, bands: 1 };

    expect(resolveSurvivalOptionBBandPairs(oneillDefaulted)).toBe(3);
    expect(resolveSurvivalOptionBBandPairs(oneillNanBands)).toBe(3);
    expect(resolveSurvivalOptionBBandPairs(oneillExplicitOptionA)).toBe(0);
    expect(isSurvivalVacuumRing(base)).toBe(false);
    expect(isSurvivalVacuumRing({ ...base, atmosphere: { ...base.atmosphere, density: 0 } })).toBe(
      true,
    );

    const glassAbsS = oneillDefaulted.circumferenceM * (0.72 / 3);
    const glassPos: RingPos = {
      ts0: Math.floor(glassAbsS / 64),
      s: glassAbsS % 64,
      u: 18,
      h: 12,
    };
    expect(isSurvivalPosOnOptionBWindow(oneillDefaulted, glassPos)).toBe(true);
    expect(evaluateSurvivalGatherYield(oneillDefaulted, glassPos, 'forage-flora').allowed).toBe(
      false,
    );

    // Extreme multi-tile ts0 must pre-wrap cleanly without overflowing into Infinity/NaN.
    const tilesPerRing = oneillDefaulted.circumferenceM / 64; // 320 exact
    const hugeTs0Pos: RingPos = {
      ts0: tilesPerRing * 1e12 + glassPos.ts0,
      s: glassPos.s,
      u: 0,
      h: 10,
    };
    expect(wrapSurvivalAbsS(hugeTs0Pos, oneillDefaulted.circumferenceM)).toBeCloseTo(glassAbsS, 3);
    expect(isSurvivalPosOnOptionBWindow(oneillDefaulted, hugeTs0Pos)).toBe(true);
    expect(
      isSurvivalPosOnOptionBWindow(oneillDefaulted, {
        ts0: Number.NaN,
        s: 0,
        u: 0,
        h: 0,
      }),
    ).toBe(false);
    expect(isSurvivalPosOnOptionBWindow(oneillDefaulted, glassPos, Number.NaN)).toBe(true);

    // Zero-alloc land-strip snap pushes first-half glass, second-half glass, and low seam onto safe land.
    const snapped: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
    for (const fracP of [0.01, 0.65, 0.85]) {
      const sM = oneillDefaulted.circumferenceM * (fracP / 3);
      const raw: RingPos = { ts0: Math.floor(sM / 64), s: sM % 64, u: -42, h: 9.5 };
      expect(snapSurvivalPosToLandStripInto(oneillDefaulted, raw, snapped)).toBe(true);
      expect(isSurvivalPosOnOptionBWindow(oneillDefaulted, snapped)).toBe(false);
      expect(snapped.u).toBe(-42);
      expect(snapped.h).toBe(9.5);
    }
    const safeLandAbsS = oneillDefaulted.circumferenceM * (0.25 / 3);
    const safeLandPos: RingPos = {
      ts0: Math.floor(safeLandAbsS / 64),
      s: safeLandAbsS % 64,
      u: 5,
      h: 3,
    };
    expect(snapSurvivalPosToLandStripInto(oneillDefaulted, safeLandPos, snapped)).toBe(false);
    expect(snapped).toEqual(safeLandPos);

    // Non-finite exposure inputs must never poison SurvivalExposureSample outputs.
    const sample = createSurvivalExposureSample();
    evaluateSurvivalExposureInto(
      oneillDefaulted,
      glassPos,
      {
        ambientTempC: Number.NaN,
        windMps: Number.POSITIVE_INFINITY,
        wetness: Number.NaN,
        sunVisible: Number.NaN,
        enclosureFactor: Number.NaN,
        hearthWarmth: Number.POSITIVE_INFINITY,
      },
      sample,
    );
    expect(Number.isFinite(sample.effectiveTempC)).toBe(true);
    expect(Number.isFinite(sample.thermalComfort)).toBe(true);
    expect(Number.isFinite(sample.warmthDeltaPerS)).toBe(true);
    expect(Number.isFinite(sample.hydrationMultiplier)).toBe(true);
    expect(Number.isFinite(sample.windChillC)).toBe(true);
    expect(sample.onOptionBWindow).toBe(true);
    expect(sample.forageAllowed).toBe(false);
  });
});

import type { RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { survivalProfileOf } from '@arcward/worldgen';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSurvivalState, stepSurvivalState } from './model.ts';
import { DEFAULT_SURVIVAL_TUNING } from './tuning.ts';
import type { SurvivalStepInputs } from './types.ts';

function temperateWalkingInputs(address?: string): SurvivalStepInputs {
  return {
    altitudeM: 10,
    exerting: false,
    inWater: false,
    inFreshwater: false,
    sheltered: false,
    pressurized: false,
    airDensity: 1,
    sunVisible: 1,
    biomeHeatC: 0,
    precipCooling: 0,
    windMps: 2,
    stalledPlate: false,
    breachProximity: 0,
    landingSpeedMps: 0,
    fallDampingFactor: 1,
    crouchDrink: false,
    address,
  };
}

function makeProfileRing(name: string, specOverrides: Partial<RingSpec> = {}): RingSpec {
  const base = presets.tuned ?? presets.small;
  if (!base) throw new Error('Missing ring preset');
  return {
    ...structuredClone(ringSpecFromName(name, base).spec),
    ...specOverrides,
  };
}

describe('sim/survival play-time pacing (Design 75 §4, #5961)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('gives 2 to 3 drinks (~25 min each) and about 1 meal (~75 min) across 1 hour of temperate walking', () => {
    const inputs = temperateWalkingInputs();

    // Measure full-to-empty times in 1-second play-time steps.
    const timed = createSurvivalState(true);
    let drinkEmptyS = -1;
    let mealEmptyS = -1;
    for (let s = 1; s <= 5_400; s++) {
      stepSurvivalState(timed, inputs, 1, DEFAULT_SURVIVAL_TUNING);
      if (drinkEmptyS < 0 && timed.hydration <= 0) drinkEmptyS = s;
      if (mealEmptyS < 0 && timed.nutrition <= 0) mealEmptyS = s;
      // Keep the other need topped up only for health isolation after hydration empties.
      if (timed.hydration <= 0) timed.health = 100;
    }
    expect(drinkEmptyS).toBeGreaterThanOrEqual(22 * 60);
    expect(drinkEmptyS).toBeLessThanOrEqual(28 * 60);
    expect(mealEmptyS).toBeGreaterThanOrEqual(68 * 60);
    expect(mealEmptyS).toBeLessThanOrEqual(82 * 60);

    // Simulate 1 scripted hour (3,600 s) refilling when a need drops below 25 (quarter cue).
    const walker = createSurvivalState(true);
    let drinksTaken = 0;
    let mealsTaken = 0;
    let totalHydrationDrained = 0;
    let totalNutritionDrained = 0;
    for (let s = 0; s < 3_600; s++) {
      const hBefore = walker.hydration;
      const nBefore = walker.nutrition;
      stepSurvivalState(walker, inputs, 1, DEFAULT_SURVIVAL_TUNING);
      totalHydrationDrained += hBefore - walker.hydration;
      totalNutritionDrained += nBefore - walker.nutrition;
      if (walker.cue.hydration === 'quarter' || walker.cue.hydration === 'tenth') {
        walker.hydration = Math.min(100, walker.hydration + 75);
        drinksTaken++;
      }
      if (walker.cue.nutrition === 'quarter' || walker.cue.nutrition === 'tenth') {
        walker.nutrition = Math.min(100, walker.nutrition + 75);
        mealsTaken++;
      }
    }

    // 240% water drained in 1h => 2.4 full bars (2-3 drinks); 80% food drained => ~1 meal.
    expect(totalHydrationDrained).toBeGreaterThanOrEqual(200);
    expect(totalHydrationDrained).toBeLessThanOrEqual(300);
    expect(drinksTaken).toBeGreaterThanOrEqual(2);
    expect(drinksTaken).toBeLessThanOrEqual(3);
    expect(totalNutritionDrained).toBeGreaterThanOrEqual(65);
    expect(totalNutritionDrained).toBeLessThanOrEqual(100);
    expect(mealsTaken).toBe(1);
  });

  it('scales need drain and nocturnal temperature using SurvivalProfile (pristine slower, dry faster)', () => {
    const pristineProfile = survivalProfileOf(
      makeProfileRing('pristine-pacing', { condition: 'pristine', oceanFraction: 0.75 }),
    );
    const temperateProfile = survivalProfileOf(
      makeProfileRing('temperate-pacing', { condition: 'weathered', oceanFraction: 0.45 }),
    );
    const dryProfile = survivalProfileOf(
      makeProfileRing('dry-pacing', {
        condition: 'failing',
        oceanFraction: 0.02,
        generator: 'desert-dunes-v1',
      }),
    );

    const inputs = temperateWalkingInputs();
    const sNone = createSurvivalState(true);
    const sPristine = createSurvivalState(true);
    const sTemperate = createSurvivalState(true);
    const sDry = createSurvivalState(true);

    // 10 minutes (600 s) walking in each ring profile.
    for (let s = 0; s < 600; s++) {
      stepSurvivalState(sNone, inputs, 1, DEFAULT_SURVIVAL_TUNING);
      stepSurvivalState(sPristine, inputs, 1, DEFAULT_SURVIVAL_TUNING, pristineProfile);
      stepSurvivalState(sTemperate, inputs, 1, DEFAULT_SURVIVAL_TUNING, temperateProfile);
      stepSurvivalState(sDry, inputs, 1, DEFAULT_SURVIVAL_TUNING, dryProfile);
    }

    // Pristine drains slower than temperate; dry/failing drains faster than temperate.
    expect(sPristine.hydration).toBeGreaterThan(sTemperate.hydration);
    expect(sPristine.nutrition).toBeGreaterThan(sTemperate.nutrition);
    expect(sDry.hydration).toBeLessThan(sTemperate.hydration);
    expect(sDry.nutrition).toBeLessThan(sTemperate.nutrition);

    // Default omitted profile equals neutral (waterRate = 1, foodRate = 1 -> 60% remaining after 10 min).
    expect(sNone.hydration).toBeCloseTo(60, 1);
    expect(sNone.hydration).toBeLessThan(sPristine.hydration);
    expect(sNone.hydration).toBeGreaterThan(sDry.hydration);

    // Nocturnal shadow chill uses profile.coldNightDropC and profile.heatBiasC when provided.
    const nightInputs = { ...temperateWalkingInputs(), sunVisible: 0 };
    const nightPristine = createSurvivalState(true);
    const nightDry = createSurvivalState(true);
    stepSurvivalState(nightPristine, nightInputs, 1, DEFAULT_SURVIVAL_TUNING, pristineProfile);
    stepSurvivalState(nightDry, nightInputs, 1, DEFAULT_SURVIVAL_TUNING, dryProfile);
    expect(nightDry.ambientTempC).toBeLessThan(nightPristine.ambientTempC);
  });

  it('drains full health to zero over 4 to 6 minutes when one need is empty', () => {
    const state = createSurvivalState(true);
    state.hydration = 0;
    state.nutrition = 100;
    state.warmth = 100;
    state.air = 100;
    state.health = 100;

    // Keep other needs from hitting 0 by refilling nutrition before it depletes.
    const inputs = temperateWalkingInputs();
    let collapseS = -1;
    for (let s = 1; s <= 600; s++) {
      state.nutrition = 100;
      state.warmth = 100;
      state.air = 100;
      stepSurvivalState(state, inputs, 1, DEFAULT_SURVIVAL_TUNING);
      if (collapseS < 0 && state.health <= 0) {
        collapseS = s;
        break;
      }
    }

    expect(collapseS).toBeGreaterThanOrEqual(4 * 60);
    expect(collapseS).toBeLessThanOrEqual(6 * 60);
    expect(state.needsRespawn).toBe(true);
    expect(state.hazards.incapacitated).toBe(true);
  });

  it('computes per-need cue thresholds (none/half/quarter/tenth) and emits survival.need_quarter once per crossing with address', () => {
    const spy = vi.spyOn(obs, 'event');
    const state = createSurvivalState(true);
    const address = '/r/amber-hollow/tavu-mirel/12.5,-4';
    const inputs = temperateWalkingInputs(address);

    expect(state.cue).toEqual({
      hydration: 'none',
      nutrition: 'none',
      warmth: 'none',
      air: 'none',
    });

    // Step 1: hydration above 50 -> 'none'.
    state.hydration = 60;
    stepSurvivalState(state, inputs, 1, DEFAULT_SURVIVAL_TUNING);
    expect(state.cue.hydration).toBe('none');
    expect(spy).not.toHaveBeenCalled();

    // Cross into half (<= 50, > 25) -> 'half', still no quarter telemetry.
    state.hydration = 50;
    stepSurvivalState(state, inputs, 1, DEFAULT_SURVIVAL_TUNING);
    expect(state.cue.hydration).toBe('half');
    expect(spy).not.toHaveBeenCalled();

    // Cross down across 25 -> 'quarter' and emit survival.need_quarter once with need & address.
    state.hydration = 25.03;
    stepSurvivalState(state, inputs, 1, DEFAULT_SURVIVAL_TUNING);
    expect(state.hydration).toBeLessThanOrEqual(25);
    expect(state.cue.hydration).toBe('quarter');
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith('survival.need_quarter', {
      need: 'hydration',
      address,
    });

    // Subsequent ticks while still <= 25 (including dropping to 'tenth' <= 10) do not spam event.
    stepSurvivalState(state, inputs, 1, DEFAULT_SURVIVAL_TUNING);
    expect(spy).toHaveBeenCalledTimes(1);
    state.hydration = 10;
    stepSurvivalState(state, inputs, 1, DEFAULT_SURVIVAL_TUNING);
    expect(state.cue.hydration).toBe('tenth');
    expect(spy).toHaveBeenCalledTimes(1);

    // Recovering above 25 clears the quarter cue and re-arms future crossings.
    state.hydration = 60;
    stepSurvivalState(state, inputs, 1, DEFAULT_SURVIVAL_TUNING);
    expect(state.cue.hydration).toBe('none');

    // Air and warmth crossing quarter also emit survival.need_quarter with their respective need names.
    state.air = 26;
    const thinInputs: SurvivalStepInputs = { ...inputs, airDensity: 0.2 };
    stepSurvivalState(state, thinInputs, 1, DEFAULT_SURVIVAL_TUNING);
    expect(state.cue.air).toBe('quarter');
    expect(spy).toHaveBeenCalledWith('survival.need_quarter', {
      need: 'air',
      address,
    });
  });

  it('steps need drain by play-time dtS only and never reads ringNowS', () => {
    const inputs = temperateWalkingInputs();
    const a = createSurvivalState(true);
    const b = createSurvivalState(true);

    // Same play-time budget via fine 0.1 s steps vs coarse 10 s steps produces matching drain.
    for (let i = 0; i < 6_000; i++) {
      stepSurvivalState(a, inputs, 0.1, DEFAULT_SURVIVAL_TUNING);
    }
    for (let i = 0; i < 60; i++) {
      stepSurvivalState(b, inputs, 10, DEFAULT_SURVIVAL_TUNING);
    }

    expect(a.hydration).toBeCloseTo(b.hydration, 4);
    expect(a.nutrition).toBeCloseTo(b.nutrition, 4);
    expect(a.hydration).toBeCloseTo(60, 1); // 600 s = 40% of 25-min water pool => 60 remaining
  });
});

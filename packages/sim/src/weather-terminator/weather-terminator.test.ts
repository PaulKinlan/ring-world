// Deterministic unit and measureBudget CPU tests for `terminator-microclimate` PR 1/2
// (docs/tasks/terminator-microclimate.md, #1106).
import type { RingSpec } from '@arcward/core';
import { timeForDayFraction } from '@arcward/light';
import { measureBudget } from '@arcward/perfkit';
import { ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { stepWorld } from '../core/sim.ts';
import { discoverSystems } from '../core/systems.ts';
import { input } from '../core/test-fixtures.ts';
import { createWorld, setRing, teleport } from '../core/world.ts';
import {
  createTerminatorMicroclimateSample,
  evaluateTerminatorMicroclimateInto,
  evaluateTerminatorMicroclimateIntoTs,
} from './field.ts';
import {
  isTerminatorPosInOptionBWindow,
  isTerminatorRingVacuumOrWrecked,
  resolveTerminatorOptionBBandPairs,
} from './option-b.ts';
import {
  getTerminatorWeatherState,
  setTerminatorWeatherClimateProvider,
  stepTerminatorWeather,
  terminatorWeatherEnabled,
} from './state.ts';
import { DEFAULT_TERMINATOR_WEATHER_TUNING, TERMINATOR_WEATHER_FLAG } from './types.ts';

function cloneSpec(spec: RingSpec): RingSpec {
  return structuredClone(spec);
}

describe('terminator-microclimate PR 1/2 — deterministic field solver (#1106)', () => {
  it('produces dawn mist + dew glint on warming edge and stronger dusk gusts on cooling edge across squares and orbital rings', () => {
    for (const ringClass of ['great', 'small'] as const) {
      const spec = ringSpecFromName('amber-reach', { ringClass }).spec;
      const absS = 10_000;
      const dawnT = timeForDayFraction(spec, absS, 0.25);
      const noonT = timeForDayFraction(spec, absS, 0.5);
      const duskT = timeForDayFraction(spec, absS, 0.75);
      const midnightT = timeForDayFraction(spec, absS, 0.0);

      const dampOpts = { wetness: 0.72, tempC: 12 };
      const dawn = evaluateTerminatorMicroclimateInto(
        spec,
        absS,
        0,
        12,
        2,
        dawnT,
        dampOpts,
        createTerminatorMicroclimateSample(),
      );
      const dusk = evaluateTerminatorMicroclimateInto(
        spec,
        absS,
        0,
        12,
        2,
        duskT,
        dampOpts,
        createTerminatorMicroclimateSample(),
      );
      const noon = evaluateTerminatorMicroclimateInto(
        spec,
        absS,
        0,
        12,
        2,
        noonT,
        dampOpts,
        createTerminatorMicroclimateSample(),
      );
      const midnight = evaluateTerminatorMicroclimateInto(
        spec,
        absS,
        0,
        12,
        2,
        midnightT,
        dampOpts,
        createTerminatorMicroclimateSample(),
      );

      expect(dawn.phase).toBe('dawn');
      expect(dawn.penumbra).toBeGreaterThan(0.5);
      expect(dawn.mistDensity).toBeGreaterThan(0.2);
      expect(dawn.mistHeightM).toBeGreaterThan(10);
      expect(dawn.dewGlint).toBeGreaterThan(0.2);
      expect(dawn.gustMps).toBeGreaterThan(0);

      expect(dusk.phase).toBe('dusk');
      expect(dusk.penumbra).toBeGreaterThan(0.5);
      expect(dusk.gustMps).toBeGreaterThan(dawn.gustMps);
      expect(dusk.audioGustLevel).toBeGreaterThan(dawn.audioGustLevel);
      expect(dawn.mistDensity).toBeGreaterThan(dusk.mistDensity);
      expect(dawn.dewGlint).toBeGreaterThan(dusk.dewGlint);

      expect(noon.phase).toBe('none');
      expect(noon.mistDensity).toBe(0);
      expect(noon.dewGlint).toBe(0);
      expect(noon.gustMps).toBe(0);

      expect(midnight.phase).toBe('none');
      expect(midnight.mistDensity).toBe(0);
      expect(midnight.dewGlint).toBe(0);
      expect(midnight.gustMps).toBe(0);

      // Identical inputs must yield bit-exact deterministic results.
      const dawnRepeat = evaluateTerminatorMicroclimateInto(
        spec,
        absS,
        0,
        12,
        2,
        dawnT,
        dampOpts,
        createTerminatorMicroclimateSample(),
      );
      expect(dawnRepeat).toEqual(dawn);
    }
  });

  it('handles artificial light schemes cleanly: rejects noon/midnight brownout flicker and responds to repairedMask', () => {
    const base = ringSpecFromName('amber-reach', { ringClass: 'small' }).spec;
    const spec = cloneSpec(base);
    spec.light = {
      kind: 'artificial',
      artificial: {
        kind: 'axis-line',
        dayLengthS: 20_000,
        phase: 0,
        condition: 0.45,
      },
    };
    const absS = 4_000;
    const noonT = timeForDayFraction(spec, absS, 0.5);
    const midnightT = timeForDayFraction(spec, absS, 0.0);
    const dawnT = timeForDayFraction(spec, absS, 0.25);

    const noon = evaluateTerminatorMicroclimateInto(spec, absS, 0, 10, 2, noonT);
    const midnight = evaluateTerminatorMicroclimateInto(spec, absS, 0, 10, 2, midnightT);
    expect(noon.phase).toBe('none');
    expect(noon.gustMps).toBe(0);
    expect(midnight.phase).toBe('none');
    expect(midnight.mistDensity).toBe(0);

    const degradedDawn = evaluateTerminatorMicroclimateInto(spec, absS, 0, 10, 2, dawnT, {
      wetness: 0.7,
      repairedMask: 0,
    });
    const repairedDawn = evaluateTerminatorMicroclimateInto(spec, absS, 0, 10, 2, dawnT, {
      wetness: 0.7,
      repairedMask: 0xffffff,
    });
    expect(repairedDawn.phase).toBe('dawn');
    expect(repairedDawn.mistDensity).toBeGreaterThanOrEqual(degradedDawn.mistDensity);

    // Dead artificial ring (`condition: 0`): only repaired segment `seg0` activates; `seg12` stays dark.
    const deadSpec = cloneSpec(spec);
    deadSpec.light = {
      kind: 'artificial',
      artificial: {
        kind: 'axis-line',
        dayLengthS: 20_000,
        phase: 0,
        condition: 0,
      },
    };
    const seg0S = deadSpec.circumferenceM * (0.5 / 24);
    const seg12S = deadSpec.circumferenceM * (12.5 / 24);
    const seg0DawnT = timeForDayFraction(deadSpec, seg0S, 0.25);
    const repairedSeg0 = evaluateTerminatorMicroclimateInto(deadSpec, seg0S, 0, 10, 2, seg0DawnT, {
      wetness: 0.75,
      repairedMask: 1,
    });
    const darkSeg12 = evaluateTerminatorMicroclimateInto(deadSpec, seg12S, 0, 10, 2, seg0DawnT, {
      wetness: 0.75,
      repairedMask: 1,
    });
    expect(repairedSeg0.phase).toBe('dawn');
    expect(repairedSeg0.mistDensity).toBeGreaterThan(0.2);
    expect(darkSeg12.phase).toBe('none');
    expect(darkSeg12.mistDensity).toBe(0);
  });

  it('scales mist/dew with moisture, boosts downslope flow near rim walls, and zeroes cleanly in vacuum / high altitude / non-finite inputs', () => {
    const base = ringSpecFromName('amber-reach', { ringClass: 'great' }).spec;
    const absS = 25_000;
    const dawnT = timeForDayFraction(base, absS, 0.25);
    const duskT = timeForDayFraction(base, absS, 0.75);

    // Moisture sensitivity: wet climate vs arid desert.
    const wet = evaluateTerminatorMicroclimateInto(base, absS, 0, 10, 2, dawnT, {
      wetness: 0.85,
      tempC: 12,
    });
    const arid = evaluateTerminatorMicroclimateInto(base, absS, 0, 10, 2, dawnT, {
      wetness: 0.08,
      tempC: 30,
    });
    expect(wet.mistDensity).toBeGreaterThan(arid.mistDensity * 2);
    expect(wet.dewGlint).toBeGreaterThan(arid.dewGlint * 2);

    // Rim-wall downslope breeze flows inward toward u = 0 (`gustU < 0` near `+W/2`, `gustU > 0` near `-W/2`).
    const rimU = base.widthM * 0.48;
    const posRim = evaluateTerminatorMicroclimateInto(base, absS, rimU, 10, 2, duskT, {
      wetness: 0.5,
    });
    const negRim = evaluateTerminatorMicroclimateInto(base, absS, -rimU, 10, 2, duskT, {
      wetness: 0.5,
    });
    expect(posRim.gustU).toBeLessThan(0);
    expect(negRim.gustU).toBeGreaterThan(0);

    // Vacuum ring -> exact zero everywhere (including near rim walls).
    const vac = cloneSpec(base);
    vac.atmosphere = { ...vac.atmosphere, density: 0 };
    const vacSample = evaluateTerminatorMicroclimateInto(vac, absS, rimU, 10, 2, dawnT, {
      wetness: 0.9,
    });
    expect(vacSample.phase).toBe('none');
    expect(vacSample.airDensity).toBe(0);
    expect(vacSample.mistDensity).toBe(0);
    expect(vacSample.dewGlint).toBe(0);
    expect(vacSample.gustMps).toBe(0);
    expect(vacSample.gustU).toBe(0);

    // High altitude above microclimate ceiling -> exact zero, and high AGL tapers ground mist/dew.
    const highAlt = evaluateTerminatorMicroclimateInto(base, absS, 0, 10_000, 10_000, dawnT, {
      wetness: 0.85,
    });
    expect(highAlt.phase).toBe('none');
    expect(highAlt.mistDensity).toBe(0);
    expect(highAlt.gustMps).toBe(0);

    const highAgl = evaluateTerminatorMicroclimateInto(base, absS, 0, 320, 320, dawnT, {
      wetness: 0.85,
      tempC: 12,
    });
    expect(highAgl.phase).toBe('dawn');
    expect(highAgl.mistDensity).toBe(0);
    expect(highAgl.dewGlint).toBe(0);
    expect(highAgl.gustMps).toBeGreaterThan(0);

    // Non-finite inputs and huge astronomical timestamps (`1e15 s`) remain finite and safe.
    const nanSample = evaluateTerminatorMicroclimateInto(
      base,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NaN,
      Number.NaN,
      Number.NaN,
    );
    expect(nanSample.phase).toBe('none');
    expect(nanSample.mistDensity).toBe(0);
    expect(nanSample.gustMps).toBe(0);

    const farFuture = evaluateTerminatorMicroclimateInto(base, absS, 0, 10, 2, 1e15, {
      wetness: 0.6,
    });
    expect(Number.isFinite(farFuture.mistDensity)).toBe(true);
    expect(Number.isFinite(farFuture.gustMps)).toBe(true);
  });
});

describe('terminator-microclimate PR 1/2 — system discovery, flag dormancy & measureBudget (#1106)', () => {
  it('auto-discovers at order 224, stays inert when flag is absent, updates when enabled, and meets CPU budgets', async () => {
    const systems = discoverSystems();
    const weatherSys = systems.find((s) => s.name === 'weather-terminator');
    const echoSys = systems.find((s) => s.name === 'echo-stones');
    expect(weatherSys?.order).toBe(224);
    expect((weatherSys?.order ?? 0) > (echoSys?.order ?? 0)).toBe(true);

    const spec = ringSpecFromName('amber-reach', { ringClass: 'small' }).spec;
    const dawnT = timeForDayFraction(spec, 1_000, 0.25);

    // 1. Flag off: completely dormant (`null` getter, zero allocations).
    const idleWorld = createWorld([]);
    setRing(idleWorld, spec, { ts0: 15, s: 40, u: 0, h: 12 }, [0, 0]);
    idleWorld.clock.timeS = dawnT;
    expect(terminatorWeatherEnabled(idleWorld)).toBe(false);
    expect(getTerminatorWeatherState(idleWorld)).toBeNull();
    const consumed = { x: 0, y: 0 };
    stepWorld(idleWorld, [weatherSys as NonNullable<typeof weatherSys>], input(), consumed);
    expect(getTerminatorWeatherState(idleWorld)).toBeNull();

    // 2. Flag on: deterministic state updates with injected lightweight climate provider.
    const activeWorld = createWorld([TERMINATOR_WEATHER_FLAG]);
    setRing(activeWorld, spec, { ts0: 15, s: 40, u: 0, h: 12 }, [0, 0]);
    activeWorld.clock.timeS = dawnT;
    setTerminatorWeatherClimateProvider(activeWorld, (_spec, _sNorm, _uNorm, out) => {
      out.rainMm = 1_800;
      out.tempC = 11;
      out.wetness = 0.78;
    });
    expect(terminatorWeatherEnabled(activeWorld)).toBe(true);
    stepTerminatorWeather(activeWorld);
    const dawnState = getTerminatorWeatherState(activeWorld);
    expect(dawnState?.phase).toBe('dawn');
    expect(dawnState?.mistDensity).toBeGreaterThan(0.2);

    // Move across time to noon -> clears cleanly.
    activeWorld.clock.timeS = timeForDayFraction(spec, 1_000, 0.5);
    teleport(activeWorld, { ts0: 15, s: 40, u: 0, h: 12 }, [0, 0]);
    stepTerminatorWeather(activeWorld);
    expect(getTerminatorWeatherState(activeWorld)?.phase).toBe('none');
    expect(getTerminatorWeatherState(activeWorld)?.mistDensity).toBe(0);

    // Restoring default `@arcward/worldgen` climate path resolves cleanly at dawn.
    setTerminatorWeatherClimateProvider(activeWorld, null);
    activeWorld.clock.timeS = dawnT;
    stepTerminatorWeather(activeWorld);
    const worldgenDawn = getTerminatorWeatherState(activeWorld);
    expect(worldgenDawn?.phase).toBe('dawn');
    expect(Number.isFinite(worldgenDawn?.moisture ?? Number.NaN)).toBe(true);
    expect(worldgenDawn?.gustMps).toBeGreaterThan(0);

    // 3. CPU budgets via `@arcward/perfkit` `measureBudget` (`10x` Rule 9 CI guard).
    const scratch = createTerminatorMicroclimateSample();
    const evalBudget = await measureBudget(() => {
      for (let i = 0; i < 100; i++) {
        evaluateTerminatorMicroclimateInto(
          spec,
          1_000 + i * 5,
          0,
          12,
          2,
          dawnT,
          { wetness: 0.7 },
          scratch,
        );
      }
    });
    const evalMs = evalBudget.normalisedMs / 100;
    console.log(
      `[terminator-weather] evaluateTerminatorMicroclimateInto: ${(evalMs * 1000).toFixed(2)} us/call (factor ${evalBudget.runnerFactor.toFixed(2)}, budget 20 us)`,
    );
    expect(evalMs).toBeLessThan(0.2); // real budget 0.02 ms (10x Rule 9 CI guard)

    const idleBudget = await measureBudget(() => {
      for (let i = 0; i < 1_000; i++) {
        stepTerminatorWeather(idleWorld);
      }
    });
    const idleMs = idleBudget.normalisedMs / 1_000;
    console.log(
      `[terminator-weather] idle stepTerminatorWeather: ${(idleMs * 1000).toFixed(3)} us/tick (factor ${idleBudget.runnerFactor.toFixed(2)}, budget 5 us)`,
    );
    expect(idleMs).toBeLessThan(0.05); // real budget 0.005 ms (10x Rule 9 CI guard)

    activeWorld.clock.timeS = dawnT;
    const activeBudget = await measureBudget(() => {
      for (let i = 0; i < 100; i++) {
        stepTerminatorWeather(activeWorld);
      }
    });
    const activeMs = activeBudget.normalisedMs / 100;
    console.log(
      `[terminator-weather] active stepTerminatorWeather: ${(activeMs * 1000).toFixed(2)} us/tick (factor ${activeBudget.runnerFactor.toFixed(2)}, budget 20 us)`,
    );
    expect(activeMs).toBeLessThan(0.2); // real budget 0.02 ms (10x Rule 9 CI guard)
  });

  it('isolates getTerminatorWeatherState across ring switches, clears invalid-ring state, and resets lastPhase on ring switch / NaN pose (#1564)', () => {
    const specA = ringSpecFromName('amber-reach', { ringClass: 'small' }).spec;
    const specB = ringSpecFromName('silver-arch', { ringClass: 'small' }).spec;
    const dawnA = timeForDayFraction(specA, 1_000, 0.25);
    const dawnB = timeForDayFraction(specB, 1_000, 0.25);

    const w = createWorld([TERMINATOR_WEATHER_FLAG]);
    setTerminatorWeatherClimateProvider(w, (_spec, _sNorm, _uNorm, out) => {
      out.rainMm = 1_600;
      out.tempC = 11;
      out.wetness = 0.78;
    });
    setRing(w, specA, { ts0: 15, s: 40, u: 0, h: 12 }, [0, 0]);
    w.clock.timeS = dawnA;
    stepTerminatorWeather(w);
    expect(getTerminatorWeatherState(w)?.phase).toBe('dawn');

    // Switching to specB must immediately hide specA's stale sample before the next tick runs.
    setRing(w, specB, { ts0: 15, s: 40, u: 0, h: 12 }, [0, 0]);
    expect(getTerminatorWeatherState(w)).toBeNull();

    // Stepping on specB at dawn repopulates cleanly for specB.
    w.clock.timeS = dawnB;
    stepTerminatorWeather(w);
    expect(getTerminatorWeatherState(w)?.phase).toBe('dawn');

    // Non-finite pose resets sample and phase to 'none', then recovers cleanly on finite pose.
    w.view.pos.s = Number.NaN;
    stepTerminatorWeather(w);
    expect(getTerminatorWeatherState(w)?.phase).toBe('none');
    teleport(w, { ts0: 15, s: 40, u: 0, h: 12 }, [0, 0]);
    stepTerminatorWeather(w);
    expect(getTerminatorWeatherState(w)?.phase).toBe('dawn');

    // Invalid ring geometry clears prior runtime sample instead of retaining stale state.
    w.ring = { ...specB, circumferenceM: 0 };
    stepTerminatorWeather(w);
    expect(getTerminatorWeatherState(w)).toBeNull();
  });

  it('guards smoothWave/tuning NaN, resets runtime on flag-disable, and handles ts0/distance overflow (#1774)', () => {
    const base = ringSpecFromName('amber-reach', { ringClass: 'small' }).spec;

    // 1. Non-finite/inverted custom tuning fields and extreme u keep all outputs finite.
    const dawnT = timeForDayFraction(base, 1_000, 0.25);
    const badTuning = evaluateTerminatorMicroclimateInto(base, 1_000, 1e308, 10, 2, dawnT, {
      wetness: 0.7,
      tuning: {
        ...DEFAULT_TERMINATOR_WEATHER_TUNING,
        minCeilingM: 4_000,
        maxCeilingM: 1_000,
        ceilingScaleH: Number.NaN,
        baseMistHeightM: Number.NaN,
        dawnMaxGustMps: Number.POSITIVE_INFINITY,
        rimDownslopeMaxMps: Number.NaN,
        audioGustReferenceMps: Number.NaN,
      },
    });
    expect(badTuning.phase).toBe('dawn');
    expect(Number.isFinite(badTuning.mistHeightM)).toBe(true);
    expect(Number.isFinite(badTuning.mistDensity)).toBe(true);
    expect(Number.isFinite(badTuning.gustS)).toBe(true);
    expect(Number.isFinite(badTuning.gustU)).toBe(true);
    expect(Number.isFinite(badTuning.gustMps)).toBe(true);
    expect(Number.isFinite(badTuning.audioGustLevel)).toBe(true);

    // 2. Flag disable clears cached climate/surfaceH/lastPhase so re-enabling refreshes cleanly.
    let providerCalls = 0;
    const w = createWorld([TERMINATOR_WEATHER_FLAG]);
    setRing(w, base, { ts0: 15, s: 40, u: 0, h: 12 }, [0, 0]);
    w.clock.timeS = dawnT;
    setTerminatorWeatherClimateProvider(w, (_spec, _sNorm, _uNorm, out) => {
      providerCalls++;
      out.rainMm = 1_500;
      out.tempC = 12;
      out.wetness = 0.75;
    });
    stepTerminatorWeather(w);
    expect(providerCalls).toBe(1);
    expect(getTerminatorWeatherState(w)?.phase).toBe('dawn');

    const flags = w.flags as Set<string>;
    flags.delete(TERMINATOR_WEATHER_FLAG);
    stepTerminatorWeather(w);
    expect(getTerminatorWeatherState(w)).toBeNull();

    flags.add(TERMINATOR_WEATHER_FLAG);
    // Still null before the next tick (clearRuntimeState cleared hasSample).
    expect(getTerminatorWeatherState(w)).toBeNull();
    stepTerminatorWeather(w);
    expect(providerCalls).toBe(2);
    expect(getTerminatorWeatherState(w)?.phase).toBe('dawn');

    // 3. Extreme ts0 overflow (`pos.ts0 * TILE_BASE_M -> Infinity`) resets sample cleanly without
    // passing NaN to climateProvider; extreme u jump refreshes climate instead of skipping on NaN.
    w.view.pos.ts0 = 1e307;
    stepTerminatorWeather(w);
    expect(providerCalls).toBe(2);
    expect(getTerminatorWeatherState(w)?.phase).toBe('none');

    teleport(w, { ts0: 15, s: 40, u: -1e308, h: 12 }, [0, 0]);
    stepTerminatorWeather(w);
    const callsAfterNegExtreme = providerCalls;
    teleport(w, { ts0: 15, s: 40, u: 1e308, h: 12 }, [0, 0]);
    stepTerminatorWeather(w);
    expect(providerCalls).toBe(callsAfterNegExtreme + 1);
    expect(Number.isFinite(getTerminatorWeatherState(w)?.gustMps ?? Number.NaN)).toBe(true);
  });

  it('guards nullish specs/light/world and isolates throwing climateProvider without crashing ticks', () => {
    const base = ringSpecFromName('amber-reach', { ringClass: 'great' }).spec;

    // Nullish spec or missing spec.light returns clean zeroed sample.
    const nullSample = evaluateTerminatorMicroclimateInto(
      null as unknown as RingSpec,
      0,
      0,
      10,
      2,
      100,
    );
    expect(nullSample.phase).toBe('none');
    expect(nullSample.gustMps).toBe(0);

    const noLightSample = evaluateTerminatorMicroclimateInto(
      { ...base, light: null as unknown as RingSpec['light'] },
      0,
      0,
      10,
      2,
      100,
    );
    expect(noLightSample.phase).toBe('none');

    // Nullish world guards.
    expect(
      terminatorWeatherEnabled(null as unknown as Parameters<typeof terminatorWeatherEnabled>[0]),
    ).toBe(false);
    expect(() =>
      stepTerminatorWeather(null as unknown as Parameters<typeof stepTerminatorWeather>[0]),
    ).not.toThrow();

    // Throwing climateProvider falls back cleanly and does not crash stepTerminatorWeather.
    const w = createWorld([TERMINATOR_WEATHER_FLAG]);
    const absS = 1000;
    const dawnT = timeForDayFraction(base, absS, 0.25);
    setRing(w, base, { ts0: 15, s: 40, u: 0, h: 12 }, [0, 0]);
    w.clock.timeS = dawnT;
    setTerminatorWeatherClimateProvider(w, () => {
      throw new Error('transient climate provider error');
    });
    expect(() => stepTerminatorWeather(w)).not.toThrow();
    const state = getTerminatorWeatherState(w);
    expect(state).not.toBeNull();
    expect(state?.phase).toBe('dawn');
    expect(Number.isFinite(state?.gustMps ?? Number.NaN)).toBe(true);
  });

  it('guards missing light sub-configs, sanitizes NaN climateProvider outputs, and passes 64-trial fuzz', () => {
    function makePrng(seed: number): () => number {
      let state = seed >>> 0;
      return () => {
        state = (state + 0x6d2b79f5) >>> 0;
        let t = Math.imul(state ^ (state >>> 15), 1 | state);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
      };
    }

    const baseSpec = ringSpecFromName('amber-reach', { ringClass: 'small' }).spec;
    const partialArtificial = {
      ...cloneSpec(baseSpec),
      light: { kind: 'artificial' } as unknown as RingSpec['light'],
    };
    const partialSquares = {
      ...cloneSpec(baseSpec),
      light: { kind: 'squares' } as unknown as RingSpec['light'],
    };

    const sample = createTerminatorMicroclimateSample();
    evaluateTerminatorMicroclimateInto(partialArtificial, 1000, 0, 10, 2, 1200, undefined, sample);
    expect(Number.isFinite(sample.gustMps)).toBe(true);
    expect(Number.isFinite(sample.mistDensity)).toBe(true);
    evaluateTerminatorMicroclimateInto(partialSquares, 1000, 0, 10, 2, 1200, undefined, sample);
    expect(Number.isFinite(sample.gustMps)).toBe(true);

    // Custom climateProvider mutating NaN/Infinity fields gets sanitized cleanly before solver.
    const w = createWorld([TERMINATOR_WEATHER_FLAG]);
    setRing(w, baseSpec, { ts0: 10, s: 12, u: 0, h: 10 }, [0, 0]);
    w.clock.timeS = timeForDayFraction(baseSpec, 652, 0.25);
    setTerminatorWeatherClimateProvider(w, (_ring, _sNorm, _uNorm, out) => {
      out.wetness = Number.NaN;
      out.tempC = Number.POSITIVE_INFINITY;
      out.rainMm = Number.NEGATIVE_INFINITY;
    });
    stepTerminatorWeather(w);
    const snap = getTerminatorWeatherState(w);
    expect(snap).not.toBeNull();
    expect(Number.isFinite(snap?.moisture ?? Number.NaN)).toBe(true);
    expect(Number.isFinite(snap?.mistDensity ?? Number.NaN)).toBe(true);
    expect(Number.isFinite(snap?.gustMps ?? Number.NaN)).toBe(true);
    expect(Number.isFinite(snap?.dewGlint ?? Number.NaN)).toBe(true);

    // Deterministic 64-trial fuzz across all 3 ring classes & malformed scalar inputs.
    const classes = ['great', 'small', 'orbital'] as const;
    const specs = classes.map((ringClass) => ringSpecFromName('amber-fuzz', { ringClass }).spec);
    const nextRand = makePrng(0x5ea01234);
    for (let trial = 0; trial < 64; trial++) {
      const spec = trial % 11 === 0 ? partialArtificial : (specs[trial % specs.length] ?? baseSpec);
      const absS = trial % 7 === 0 ? Number.NaN : (nextRand() - 0.5) * 1e9;
      const u = trial % 9 === 0 ? Number.POSITIVE_INFINITY : (nextRand() - 0.5) * 1e7;
      const h = trial % 5 === 0 ? Number.NaN : nextRand() * 4_000;
      const agl = trial % 6 === 0 ? -50 : nextRand() * 200;
      const tS = trial % 8 === 0 ? 1e308 : nextRand() * 1e6;
      const climate =
        trial % 4 === 0
          ? {
              wetness: Number.NaN,
              tempC: Number.POSITIVE_INFINITY,
              rainMm: Number.NaN,
            }
          : {
              wetness: nextRand() * 2 - 0.5,
              tempC: nextRand() * 60 - 20,
              rainMm: nextRand() * 25,
            };
      evaluateTerminatorMicroclimateInto(
        spec,
        absS,
        u,
        h,
        agl,
        tS,
        { ...climate, tuning: DEFAULT_TERMINATOR_WEATHER_TUNING },
        sample,
      );
      expect(Number.isFinite(sample.mistDensity)).toBe(true);
      expect(Number.isFinite(sample.gustMps)).toBe(true);
      expect(Number.isFinite(sample.dewGlint)).toBe(true);
      expect(Number.isFinite(sample.gustS)).toBe(true);
      expect(Number.isFinite(sample.gustU)).toBe(true);
    }

    // Overflow-safe climate cache refresh threshold (`1e160` du without Math.hypot).
    const cacheW = createWorld([TERMINATOR_WEATHER_FLAG]);
    let providerCalls = 0;
    setTerminatorWeatherClimateProvider(cacheW, (_ring, _sNorm, _uNorm, out) => {
      providerCalls++;
      out.wetness = 0.6;
      out.tempC = 16;
      out.rainMm = 120;
    });
    setRing(cacheW, baseSpec, { ts0: 10, s: 12, u: 0, h: 10 }, [0, 0]);
    cacheW.clock.timeS = timeForDayFraction(baseSpec, 652, 0.25);
    stepTerminatorWeather(cacheW);
    expect(providerCalls).toBe(1);
    setRing(cacheW, baseSpec, { ts0: 10, s: 12 + 5, u: 5, h: 10 }, [0, 0]);
    stepTerminatorWeather(cacheW);
    expect(providerCalls).toBe(1);
    setRing(
      cacheW,
      baseSpec,
      { ts0: 10, s: 12, u: DEFAULT_TERMINATOR_WEATHER_TUNING.climateRefreshDistM + 10, h: 10 },
      [0, 0],
    );
    stepTerminatorWeather(cacheW);
    expect(providerCalls).toBe(2);
    setRing(cacheW, baseSpec, { ts0: 10, s: 12, u: -1e160, h: 10 }, [0, 0]);
    stepTerminatorWeather(cacheW);
    expect(providerCalls).toBe(3);
    setRing(cacheW, baseSpec, { ts0: 10, s: 12, u: 1e160, h: 10 }, [0, 0]);
    stepTerminatorWeather(cacheW);
    expect(providerCalls).toBe(4);
  });

  it("enforces defaulted O'Neill Option B glass-bay surface condensation suppression and vacuum/wrecked honesty with exact WASM/TS parity", () => {
    const base = ringSpecFromName('island-three-terminator', { ringClass: 'small' }).spec;
    const oneillDefaulted: RingSpec = {
      ...cloneSpec(base),
      ends: 'caps',
      bands: undefined,
      circumferenceM: 20_480,
      radiusM: 3_259,
      widthM: 32_000,
      condition: 'weathered',
      generator: 'oneill-banded-v1',
    };
    expect(resolveTerminatorOptionBBandPairs(base)).toBe(0);
    expect(resolveTerminatorOptionBBandPairs({ ...oneillDefaulted, bands: 1 })).toBe(0);
    expect(resolveTerminatorOptionBBandPairs({ ...oneillDefaulted, bands: 6 })).toBe(3);
    expect(resolveTerminatorOptionBBandPairs({ ...oneillDefaulted, bands: 3 })).toBe(3);
    expect(resolveTerminatorOptionBBandPairs(oneillDefaulted)).toBe(3);
    expect(resolveTerminatorOptionBBandPairs({ ...oneillDefaulted, bands: Number.NaN })).toBe(3);

    const C = oneillDefaulted.circumferenceM;
    const glassAbsS = C * (0.72 / 3);
    const landAbsS = C * (0.25 / 3);
    const glassPos = { ts0: Math.floor(glassAbsS / 64), s: glassAbsS % 64, u: 0, h: 12 };
    const landPos = { ts0: Math.floor(landAbsS / 64), s: landAbsS % 64, u: 0, h: 12 };
    const hugeTs0GlassPos = { ts0: (C / 64) * 1e12 + glassPos.ts0, s: glassPos.s, u: 0, h: 12 };

    expect(isTerminatorPosInOptionBWindow(oneillDefaulted, glassPos)).toBe(true);
    expect(isTerminatorPosInOptionBWindow(oneillDefaulted, hugeTs0GlassPos)).toBe(true);
    expect(isTerminatorPosInOptionBWindow(oneillDefaulted, landPos)).toBe(false);
    expect(
      isTerminatorPosInOptionBWindow(oneillDefaulted, { ts0: Number.NaN, s: 0, u: 0, h: 0 }),
    ).toBe(false);

    // At dawn over a defaulted Option B glass bay, ground mist & dew glint are suppressed to 0
    // while interior phase & wind gusts stay intact, matching pure-TS reference identically.
    const glassDawnT = timeForDayFraction(oneillDefaulted, glassAbsS, 0.25);
    const landDawnT = timeForDayFraction(oneillDefaulted, landAbsS, 0.25);
    const dampOpts = { wetness: 0.8, tempC: 12 };

    const glassWasm = evaluateTerminatorMicroclimateInto(
      oneillDefaulted,
      glassAbsS,
      0,
      12,
      2,
      glassDawnT,
      dampOpts,
      createTerminatorMicroclimateSample(),
    );
    const glassTs = evaluateTerminatorMicroclimateIntoTs(
      oneillDefaulted,
      glassAbsS,
      0,
      12,
      2,
      glassDawnT,
      dampOpts,
      createTerminatorMicroclimateSample(),
    );
    const landWasm = evaluateTerminatorMicroclimateInto(
      oneillDefaulted,
      landAbsS,
      0,
      12,
      2,
      landDawnT,
      dampOpts,
      createTerminatorMicroclimateSample(),
    );

    expect(glassWasm.phase).toBe('dawn');
    expect(glassWasm.mistDensity).toBe(0);
    expect(glassWasm.mistHeightM).toBe(0);
    expect(glassWasm.dewGlint).toBe(0);
    expect(glassWasm.gustMps).toBeGreaterThan(0);
    expect(glassTs.phase).toBe('dawn');
    expect(glassTs.mistDensity).toBe(0);
    expect(glassTs.dewGlint).toBe(0);
    expect(glassWasm.gustMps).toBeCloseTo(glassTs.gustMps, 5);

    expect(landWasm.phase).toBe('dawn');
    expect(landWasm.mistDensity).toBeGreaterThan(0.2);
    expect(landWasm.dewGlint).toBeGreaterThan(0.2);

    // Airless near-vacuum (density < 0.08) and wrecked hulks report exact zero in both WASM & TS.
    const thinVac = { ...cloneSpec(base), atmosphere: { ...base.atmosphere, density: 0.04 } };
    const wrecked = { ...cloneSpec(base), condition: 'wrecked' as const };
    expect(isTerminatorRingVacuumOrWrecked(base)).toBe(false);
    expect(isTerminatorRingVacuumOrWrecked(thinVac)).toBe(true);
    expect(isTerminatorRingVacuumOrWrecked(wrecked)).toBe(true);
    const baseDawnT = timeForDayFraction(base, 1_000, 0.25);
    for (const deadSpec of [thinVac, wrecked]) {
      const wRes = evaluateTerminatorMicroclimateInto(
        deadSpec,
        1_000,
        0,
        10,
        2,
        baseDawnT,
        dampOpts,
      );
      const tRes = evaluateTerminatorMicroclimateIntoTs(
        deadSpec,
        1_000,
        0,
        10,
        2,
        baseDawnT,
        dampOpts,
      );
      expect(wRes.phase).toBe('none');
      expect(wRes.mistDensity).toBe(0);
      expect(wRes.gustMps).toBe(0);
      expect(tRes.phase).toBe('none');
      expect(tRes.gustMps).toBe(0);
    }
  });
});

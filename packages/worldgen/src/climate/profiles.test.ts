// Unit, determinism, WASM-parity, and @arcward/perfkit measureBudget tests for
// M3 Climate O'Neill Option B (3L+3W) window-bay dryness & 24-generator biome honesty.
import { TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, presets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it } from 'vitest';
import { ringContext } from '../context/ring-context.ts';
import { listWorldGenerators } from '../generators/registry.ts';
import {
  climateAt,
  climateInto,
  createClimateSample,
  MAX_RAIN_MM,
  MIN_RAIN_MM,
  marchAcross,
  marchRow,
  ringClimate,
} from './climate.ts';
import {
  hasCuratedClimateProfile,
  isClimatePosInOneillWindow,
  isOneillOptionBClimateWindow,
  MAX_CLIMATE_OPTION_B_PAIRS,
  ONEILL_CLIMATE_WINDOW_MARGIN_FRAC,
  oneillClimateBandPairCount,
  resolveGeneratorClimateProfile,
  wrapClimateAbsS,
} from './profiles.ts';
import { setClimateWasmDisabledForTest } from './wasm/index.ts';

describe('M3 Climate Option B 3L+3W window dryness & 24-generator profiles', () => {
  afterEach(() => {
    setClimateWasmDisabledForTest(false);
  });

  it('normalizes Option B band pairs (even 6, odd 3, defaulted oneill-banded-v1) and checks multi-tile positions accurately', () => {
    const openSpec = ringSpecFromName('climate-open', presets.small).spec;
    expect(oneillClimateBandPairCount(openSpec)).toBe(0);
    expect(isOneillOptionBClimateWindow(openSpec, 0.25)).toBe(false);
    expect(isClimatePosInOneillWindow(openSpec, 100, 12)).toBe(false);

    const optASpec = {
      ...ringSpecFromName('climate-opt-a', cylinderPresets.islandThree).spec,
      ends: 'caps' as const,
      bands: 0,
      generator: 'oneill-habitat-v1' as const,
    };
    expect(oneillClimateBandPairCount(optASpec)).toBe(0);
    expect(isOneillOptionBClimateWindow(optASpec, 0.25)).toBe(false);

    for (const bands of [6, 3, undefined] as const) {
      const optBSpec = {
        ...ringSpecFromName(`climate-opt-b-${String(bands)}`, cylinderPresets.islandThree).spec,
        ends: 'caps' as const,
        bands,
        generator: 'oneill-banded-v1' as const,
      };
      expect(oneillClimateBandPairCount(optBSpec)).toBe(3);

      // Pair 0: Land [0, 1/6), Window [1/6, 2/6).
      expect(isOneillOptionBClimateWindow(optBSpec, 1 / 12)).toBe(false);
      expect(isOneillOptionBClimateWindow(optBSpec, 3 / 12)).toBe(true);
      // Seam margin guards boundary mullion at sNorm = 1/6.
      expect(
        isOneillOptionBClimateWindow(optBSpec, 1 / 6 - 0.005, ONEILL_CLIMATE_WINDOW_MARGIN_FRAC),
      ).toBe(true);

      // Multi-tile (ts0, s) position wrapped around circumferenceM.
      const C = optBSpec.circumferenceM;
      const landAbsS = (1 / 12) * C;
      const winAbsS = (3 / 12) * C;
      const landTs0 = Math.floor(landAbsS / TILE_BASE_M);
      const winTs0 = Math.floor(winAbsS / TILE_BASE_M);
      expect(isClimatePosInOneillWindow(optBSpec, landTs0, landAbsS - landTs0 * TILE_BASE_M)).toBe(
        false,
      );
      expect(isClimatePosInOneillWindow(optBSpec, winTs0, winAbsS - winTs0 * TILE_BASE_M)).toBe(
        true,
      );
      // Multi-lap wrap equivalence.
      const extraWrapTiles = Math.round(C / TILE_BASE_M);
      expect(
        isClimatePosInOneillWindow(
          optBSpec,
          winTs0 + extraWrapTiles,
          winAbsS - winTs0 * TILE_BASE_M,
        ),
      ).toBe(true);
    }

    // Invalid inputs fail safe.
    expect(isOneillOptionBClimateWindow(undefined, 0.25)).toBe(false);
    expect(isClimatePosInOneillWindow(openSpec, Number.NaN, 0)).toBe(false);
  });

  it('keeps Option B 3L+3W glass window strips drier than irrigated Land Strips (never evaporating oceans)', () => {
    for (const bands of [6, 3]) {
      const spec = {
        ...ringSpecFromName(`climate-optb-dry-${bands}`, cylinderPresets.islandThree).spec,
        ends: 'caps' as const,
        bands,
        generator: 'oneill-banded-v1' as const,
      };
      const ctx = ringContext(spec);
      const g = ringClimate(ctx);

      // Sample mid-Land vs mid-Window across all 3 pairs at the same elevation (h = 10 m).
      let landRainSum = 0;
      let winRainSum = 0;
      let landWetSum = 0;
      let winWetSum = 0;
      for (let pair = 0; pair < 3; pair++) {
        const landS = (pair + 0.25) / 3;
        const winS = (pair + 0.75) / 3;
        const landC = climateAt(ctx, landS, 0, 10);
        const winC = climateAt(ctx, winS, 0, 10);
        landRainSum += landC.rainMm;
        winRainSum += winC.rainMm;
        landWetSum += landC.wetness;
        winWetSum += winC.wetness;
        expect(landC.rainMm).toBeGreaterThanOrEqual(MIN_RAIN_MM);
        expect(landC.rainMm).toBeLessThanOrEqual(MAX_RAIN_MM);
        expect(winC.rainMm).toBeGreaterThanOrEqual(MIN_RAIN_MM);
        expect(winC.rainMm).toBeLessThanOrEqual(MAX_RAIN_MM);
      }

      expect(g.ns).toBeGreaterThanOrEqual(256);
      expect(landRainSum / 3).toBeGreaterThan((winRainSum / 3) * 1.8);
      expect(landWetSum / 3).toBeGreaterThan(winWetSum / 3);
    }
  });

  it('provides physically honest climate profiles across all 26+ live built-in generators with 0-ULP WASM sample parity', () => {
    const live = listWorldGenerators();
    expect(live.length).toBeGreaterThanOrEqual(26);

    // Canonical ring-v1 stays strictly neutral.
    const ringProf = resolveGeneratorClimateProfile('ring-v1');
    expect(ringProf.tempOffsetC).toBe(0);
    expect(ringProf.rainScale).toBe(1);
    expect(ringProf.rainFloorFactor).toBe(0);

    // Every registered generator has an explicit curated (non-fallback) profile.
    for (const gen of live) {
      expect(
        hasCuratedClimateProfile(gen.id),
        `missing curated climate profile for live generator ${gen.id}`,
      ).toBe(true);
      const prof = resolveGeneratorClimateProfile(gen.id);
      expect(prof.generatorId).toBe(gen.id);
      expect(prof.rainScale).toBeGreaterThan(0);
      expect(prof.flavor.length).toBeGreaterThan(8);
    }

    // Future unknown generator falls back cleanly to neutral.
    expect(hasCuratedClimateProfile('future-crystal-ring-v99')).toBe(false);
    const unknown = resolveGeneratorClimateProfile('future-crystal-ring-v99');
    expect(unknown.tempOffsetC).toBe(0);
    expect(unknown.rainScale).toBe(1);
    expect(unknown.rainFloorFactor).toBe(0);

    // Physical biome ordering on identical seed & preset:
    // glacial-icecap < obsidian-steppes < mangrove-deltas / desert-dunes temperature,
    // desert-dunes / salt-flats << mangrove-deltas / cloud-forest rainfall & wetness!
    const sampleMean = (generator: string) => {
      const ctx = ringContext(
        ringSpecFromName('climate-biome-compare', {
          ...presets.small,
          generator,
        }).spec,
      );
      let tempSum = 0;
      let rainSum = 0;
      let wetSum = 0;
      const n = 24;
      for (let i = 0; i < n; i++) {
        const c = climateAt(ctx, (i + 0.5) / n, 0, 20);
        tempSum += c.tempC;
        rainSum += c.rainMm;
        wetSum += c.wetness;
      }
      return { tempC: tempSum / n, rainMm: rainSum / n, wetness: wetSum / n };
    };

    const ice = sampleMean('glacial-icecap-v1');
    const lagoons = sampleMean('glacial-lagoons-v1');
    const obsidian = sampleMean('obsidian-steppes-v1');
    const desert = sampleMean('desert-dunes-v1');
    const salt = sampleMean('salt-flats-v1');
    const mangrove = sampleMean('mangrove-deltas-v1');
    const cloudForest = sampleMean('cloud-forest-v1');
    const fjords = sampleMean('bioluminescent-fjords-v1');
    const redwoods = sampleMean('redwood-calderas-v1');

    expect(ice.tempC).toBeLessThan(0);
    expect(lagoons.tempC).toBeLessThan(obsidian.tempC);
    expect(fjords.tempC).toBeLessThan(redwoods.tempC);
    expect(obsidian.tempC).toBeLessThan(mangrove.tempC);
    expect(desert.tempC).toBeGreaterThan(obsidian.tempC + 10);

    expect(desert.rainMm).toBeLessThan(350);
    expect(salt.rainMm).toBeLessThan(300);
    expect(fjords.rainMm).toBeGreaterThan(desert.rainMm * 2.5);
    expect(redwoods.rainMm).toBeGreaterThan(desert.rainMm * 3);
    expect(mangrove.rainMm).toBeGreaterThan(desert.rainMm * 3);
    expect(cloudForest.rainMm).toBeGreaterThan(desert.rainMm * 3);
    expect(mangrove.wetness).toBeGreaterThan(desert.wetness + 0.25);

    // Exact TS vs WASM climateInto parity on non-default generators (fjords, redwoods, mangrove, obsidian, Option B).
    for (const cfg of [
      ringSpecFromName('parity-fjords', {
        ...presets.small,
        generator: 'bioluminescent-fjords-v1',
      }).spec,
      ringSpecFromName('parity-redwoods', {
        ...presets.small,
        generator: 'redwood-calderas-v1',
      }).spec,
      ringSpecFromName('parity-mangrove', { ...presets.small, generator: 'mangrove-deltas-v1' })
        .spec,
      ringSpecFromName('parity-obsidian', { ...presets.small, generator: 'obsidian-steppes-v1' })
        .spec,
      {
        ...ringSpecFromName('parity-optb', cylinderPresets.islandThree).spec,
        ends: 'caps' as const,
        bands: 6,
        generator: 'oneill-banded-v1' as const,
      },
    ]) {
      const ctx = ringContext(cfg);
      const wOut = createClimateSample();
      const tOut = createClimateSample();
      for (let i = 0; i < 16; i++) {
        const s = (i + 0.31) / 16;
        const u = -0.8 + (1.6 * i) / 15;
        setClimateWasmDisabledForTest(false);
        climateInto(ctx, s, u, wOut);
        setClimateWasmDisabledForTest(true);
        climateInto(ctx, s, u, tOut);
        setClimateWasmDisabledForTest(false);
        expect(Math.abs(wOut.rainMm - tOut.rainMm)).toBeLessThanOrEqual(1e-9);
        expect(Math.abs(wOut.tempC - tOut.tempC)).toBeLessThanOrEqual(1e-9);
        expect(Math.abs(wOut.wetness - tOut.wetness)).toBeLessThanOrEqual(1e-9);
      }
    }
  });

  it('meets Rule-9 10x normalisedMs climate build + sample budget on pluggable generators via @arcward/perfkit measureBudget', async () => {
    const spec = ringSpecFromName('climate-perf-mangrove', {
      ...presets.small,
      generator: 'mangrove-deltas-v1',
    }).spec;

    const buildM = await measureBudget(
      () => {
        const fresh = ringContext(spec);
        return ringClimate(fresh);
      },
      { rounds: 3, warmups: 1 },
    );

    const ctx = ringContext(spec);
    ringClimate(ctx);
    const out = createClimateSample();
    const sampleM = await measureBudget(
      () => {
        let sum = 0;
        for (let i = 0; i < 4096; i++) {
          climateInto(ctx, (i * 0.6180339887) % 1, ((i * 0.414213562) % 2) - 1, out);
          sum += out.wetness;
        }
        return sum;
      },
      { rounds: 5, warmups: 2 },
    );

    console.info(
      `[climate-profiles] mangrove-deltas-v1 build=${buildM.ms.toFixed(2)} ms (norm=${buildM.normalisedMs.toFixed(2)} ms), sample(4096)=${sampleM.ms.toFixed(3)} ms (norm=${sampleM.normalisedMs.toFixed(3)} ms, factor=${sampleM.runnerFactor.toFixed(2)})`,
    );

    // Real budget: 35 ms grid build (Rule-9 10x cap 350 ms), 5 ms / 4096 samples (Rule-9 10x cap 50 ms).
    expect(buildM.normalisedMs).toBeLessThan(350);
    expect(sampleM.normalisedMs).toBeLessThan(50);
  });

  it('guards prototype keys, mixed-case generators, band-pair caps, ts0=1e305 wrap, and array/typed-array validation', () => {
    // Prototype keys must never return Object.prototype methods (previously returned Function!)
    for (const protoKey of ['toString', 'constructor', '__proto__', 'valueOf']) {
      expect(hasCuratedClimateProfile(protoKey)).toBe(false);
      const prof = resolveGeneratorClimateProfile(protoKey);
      expect(typeof prof).toBe('object');
      expect(prof.tempOffsetC).toBe(0);
      expect(prof.rainScale).toBe(1);
      expect(prof.rainFloorFactor).toBe(0);
    }
    expect(resolveGeneratorClimateProfile('  GLACIAL-ICECAP-V1  ').tempOffsetC).toBe(-18);
    expect(hasCuratedClimateProfile('  GLACIAL-ICECAP-V1  ')).toBe(true);
    expect(resolveGeneratorClimateProfile(123 as unknown as string).generatorId).toBe('ring-v1');

    // Band pair cap, explicit Option A override, trimmed mixed-case generator, and array spec rejection
    const baseCyl = ringSpecFromName('climate-cap', cylinderPresets.islandThree).spec;
    expect(oneillClimateBandPairCount({ ...baseCyl, bands: 1e9 })).toBe(MAX_CLIMATE_OPTION_B_PAIRS);
    expect(
      oneillClimateBandPairCount({ ...baseCyl, bands: 1, generator: 'oneill-banded-v1' }),
    ).toBe(0);
    expect(
      oneillClimateBandPairCount({
        ...baseCyl,
        bands: undefined,
        generator: ' ONEILL-BANDED-V1 ',
      }),
    ).toBe(3);
    expect(oneillClimateBandPairCount([] as unknown as typeof baseCyl)).toBe(0);

    // Overflow-safe multi-tile wrap at ts0 = 1e305
    const wrapped = wrapClimateAbsS(1e305, 16, baseCyl.circumferenceM);
    expect(Number.isFinite(wrapped)).toBe(true);
    expect(wrapped).toBeGreaterThanOrEqual(0);
    expect(wrapped).toBeLessThan(baseCyl.circumferenceM);
    expect(
      typeof isClimatePosInOneillWindow(
        { ...baseCyl, bands: 6, generator: 'oneill-banded-v1' },
        1e305,
        16,
      ),
    ).toBe('boolean');

    // Array ctx/out and non-TypedArray march buffers throw descriptive RangeError
    expect(() => ringClimate([] as never)).toThrow(RangeError);
    expect(() => climateInto(ringContext(baseCyl), 0, 0, [] as never)).toThrow(RangeError);
    expect(() => marchRow([] as never, 1, 0, 1000, 1000, 1000, new Float64Array(1))).toThrow(
      RangeError,
    );
    expect(() => marchAcross(new Float32Array(3), 0.5, 0, 1000, 1000, 1000, [] as never)).toThrow(
      RangeError,
    );
  });

  it('serves a curated topopolis-v1 climate profile distinct from oneill-habitat-v1', () => {
    expect(hasCuratedClimateProfile('topopolis-v1')).toBe(true);
    const topo = resolveGeneratorClimateProfile('topopolis-v1');
    const oneill = resolveGeneratorClimateProfile('oneill-habitat-v1');
    expect(topo.generatorId).toBe('topopolis-v1');
    expect(topo.tempOffsetC).toBe(-2);
    expect(topo.rainScale).toBe(1.28);
    expect(topo.rainFloorFactor).toBe(0.24);
    expect(topo).not.toEqual({ ...oneill, generatorId: 'topopolis-v1' });
  });
});

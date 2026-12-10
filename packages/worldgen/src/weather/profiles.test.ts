// Unit, Option B 3L+3W skylight honesty, TS/WASM parity, and @arcward/perfkit measureBudget
// tests for M3/M5 Weather Option B & generator meteorological profiles (`packages/worldgen/src/weather/`).
import { type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, presets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it } from 'vitest';
import { ringContext } from '../context/ring-context.ts';
import { listWorldGenerators } from '../generators/registry.ts';
import { sampleWeatherBand, weatherAt, weatherInto } from './field.ts';
import {
  isOneillOptionBWeatherWindow,
  isWeatherPosInOneillWindow,
  MAX_WEATHER_OPTION_B_PAIRS,
  ONEILL_WEATHER_WINDOW_MARGIN_FRAC,
  oneillWeatherBandPairCount,
  resolveGeneratorWeatherProfile,
  resolveWeatherProfileForSpec,
  wrapWeatherAbsS,
} from './profiles.ts';
import { createWeatherSample } from './types.ts';
import { setWeatherPointWasmDisabled } from './wasm/point-runtime.ts';
import { setWeatherBandWasmDisabled } from './wasm/runtime.ts';

describe('M3/M5 Weather O’Neill Option B 3L+3W glass-bay honesty & generator profiles', () => {
  afterEach(() => {
    setWeatherPointWasmDisabled(false);
    setWeatherBandWasmDisabled(false);
  });

  it('normalizes Option B band pairs (even 6, odd 3, defaulted oneill-banded-v1) and checks multi-tile RingPos accurately', () => {
    const openSpec = ringSpecFromName('weather-open', presets.small).spec;
    expect(oneillWeatherBandPairCount(openSpec)).toBe(0);
    expect(isOneillOptionBWeatherWindow(openSpec, 0.25)).toBe(false);
    expect(isWeatherPosInOneillWindow(openSpec, { ts0: 40, s: 12 })).toBe(false);

    const optASpec = {
      ...ringSpecFromName('weather-opt-a', cylinderPresets.islandThree).spec,
      ends: 'caps' as const,
      bands: 0,
      generator: undefined,
    };
    expect(oneillWeatherBandPairCount(optASpec)).toBe(0);
    expect(resolveWeatherProfileForSpec(optASpec).generatorId).toBe('oneill-habitat-v1');

    const defaultOptB = {
      ...ringSpecFromName('weather-default-opt-b', cylinderPresets.islandThree).spec,
      ends: 'caps' as const,
      bands: 6,
      generator: undefined,
    };
    expect(resolveWeatherProfileForSpec(defaultOptB).generatorId).toBe('oneill-banded-v1');

    for (const bands of [6, 3, undefined] as const) {
      const optBSpec = {
        ...ringSpecFromName(`weather-opt-b-${String(bands)}`, cylinderPresets.islandThree).spec,
        ends: 'caps' as const,
        bands,
        generator: 'oneill-banded-v1' as const,
      };
      expect(oneillWeatherBandPairCount(optBSpec)).toBe(3);
      expect(isOneillOptionBWeatherWindow(optBSpec, 1 / 12)).toBe(false);
      expect(isOneillOptionBWeatherWindow(optBSpec, 3 / 12)).toBe(true);
      expect(
        isOneillOptionBWeatherWindow(optBSpec, 1 / 6 - 0.005, ONEILL_WEATHER_WINDOW_MARGIN_FRAC),
      ).toBe(true);

      const C = optBSpec.circumferenceM;
      const landAbsS = (1 / 12) * C;
      const winAbsS = (3 / 12) * C;
      const landTs0 = Math.floor(landAbsS / TILE_BASE_M);
      const winTs0 = Math.floor(winAbsS / TILE_BASE_M);
      expect(
        isWeatherPosInOneillWindow(optBSpec, { ts0: landTs0, s: landAbsS - landTs0 * TILE_BASE_M }),
      ).toBe(false);
      expect(
        isWeatherPosInOneillWindow(optBSpec, { ts0: winTs0, s: winAbsS - winTs0 * TILE_BASE_M }),
      ).toBe(true);
      expect(
        isWeatherPosInOneillWindow(optBSpec, {
          ts0: winTs0 + Math.round(C / TILE_BASE_M),
          s: winAbsS - winTs0 * TILE_BASE_M,
        }),
      ).toBe(true);
    }

    expect(isWeatherPosInOneillWindow(undefined, { ts0: 0, s: 0 })).toBe(false);
    expect(isWeatherPosInOneillWindow(openSpec, { ts0: Number.NaN, s: 0 })).toBe(false);
  });

  it('keeps Option B 3L+3W glass window strips precipitation-free & clear in both weatherAt and sampleWeatherBand', () => {
    for (const bands of [6, 3]) {
      const spec = {
        ...ringSpecFromName(`weather-optb-sky-${bands}`, cylinderPresets.islandThree).spec,
        ends: 'caps' as const,
        bands,
        generator: 'oneill-banded-v1' as const,
      };
      const ctx = ringContext(spec);
      const C = spec.circumferenceM;

      let landCloudSum = 0;
      let winCloudSum = 0;
      for (let pair = 0; pair < 3; pair++) {
        const winAbsS = ((pair + 0.75) / 3) * C;
        const winTs0 = Math.floor(winAbsS / TILE_BASE_M);
        const winSample = weatherAt(
          ctx,
          { ts0: winTs0, s: winAbsS - winTs0 * TILE_BASE_M, u: 0, h: 15 },
          3600,
        );
        expect(winSample.precipKind).toBe('none');
        expect(winSample.precipRate).toBe(0);
        expect(winSample.visibilityM).toBeGreaterThanOrEqual(60_000);
        winCloudSum += winSample.cloudCover;

        const landAbsS = ((pair + 0.25) / 3) * C;
        const landTs0 = Math.floor(landAbsS / TILE_BASE_M);
        const landSample = weatherAt(
          ctx,
          { ts0: landTs0, s: landAbsS - landTs0 * TILE_BASE_M, u: 0, h: 15 },
          3600,
        );
        landCloudSum += landSample.cloudCover;
      }
      expect(landCloudSum).toBeGreaterThan(winCloudSum * 1.5);

      // Overhead weather band clears precipitation & damps clouds cleanly over glass bays.
      const w = 96;
      const h = 16;
      const outCloud = new Uint8Array(w * h);
      const outPrecip = new Uint8Array(w * h);
      sampleWeatherBand(ctx, w, h, 3600, outCloud, outPrecip);
      let bandLandCloud = 0;
      let bandWinCloud = 0;
      for (let x = 0; x < w; x++) {
        const inGlass = isOneillOptionBWeatherWindow(spec, x / w);
        for (let y = 0; y < h; y++) {
          const idx = y * w + x;
          if (inGlass) {
            expect(outPrecip[idx]).toBe(0);
            bandWinCloud += outCloud[idx] as number;
          } else {
            bandLandCloud += outCloud[idx] as number;
          }
        }
      }
      expect(bandLandCloud).toBeGreaterThan(bandWinCloud * 1.5);
    }
  });

  it('resolves tailored meteorological profiles across >= 24 live generators with exact TS/WASM parity & biome ordering', () => {
    const live = listWorldGenerators();
    expect(live.length).toBeGreaterThanOrEqual(24);

    // Canonical ring-v1 stays strictly neutral.
    const ringProf = resolveGeneratorWeatherProfile('ring-v1');
    expect(ringProf.windScale).toBe(1);
    expect(ringProf.cloudBias).toBe(0);
    expect(ringProf.precipScale).toBe(1);
    expect(ringProf.mistScale).toBe(1);

    // Every registered generator resolves cleanly (including future 26+ generators).
    for (const g of live) {
      const prof = resolveGeneratorWeatherProfile(g.id);
      expect(prof.generatorId).toBe(g.id);
      expect(prof.windScale).toBeGreaterThan(0.4);
      expect(prof.precipScale).toBeGreaterThan(0.4);
      expect(prof.mistScale).toBeGreaterThan(0.4);
    }

    // Future unknown generator falls back cleanly to neutral.
    const unknown = resolveGeneratorWeatherProfile('future-aurora-ring-v99');
    expect(unknown.windScale).toBe(1);
    expect(unknown.cloudBias).toBe(0);
    expect(unknown.precipScale).toBe(1);
    expect(unknown.mistScale).toBe(1);

    // Physical biome ordering on identical seed & time:
    // cloud-forest / mangrove have higher cloud cover & mist than desert-dunes / salt-flats;
    // obsidian-steppes / glacial-icecap are windier than oneill-banded-v1.
    const meanWeather = (generator: string) => {
      const ctx = ringContext(
        ringSpecFromName('weather-biome-compare', { ...presets.small, generator }).spec,
      );
      let cloud = 0;
      let wind = 0;
      let vis = 0;
      const n = 24;
      for (let i = 0; i < n; i++) {
        const ts0 = Math.floor(((i + 0.5) / n) * ctx.tilesAround0);
        const w = weatherAt(ctx, { ts0, s: 12, u: 0, h: 40 }, 7200);
        cloud += w.cloudCover;
        wind += Math.hypot(w.windS_mps, w.windU_mps);
        vis += w.visibilityM;
      }
      return { cloud: cloud / n, wind: wind / n, vis: vis / n };
    };

    const cloudForest = meanWeather('cloud-forest-v1');
    const mangrove = meanWeather('mangrove-deltas-v1');
    const desert = meanWeather('desert-dunes-v1');
    const salt = meanWeather('salt-flats-v1');
    const obsidian = meanWeather('obsidian-steppes-v1');
    const oneill = meanWeather('oneill-banded-v1');

    expect(cloudForest.cloud).toBeGreaterThan(desert.cloud + 0.2);
    expect(mangrove.cloud).toBeGreaterThan(salt.cloud + 0.2);
    expect(obsidian.wind).toBeGreaterThan(oneill.wind * 1.4);
    expect(salt.vis).toBeGreaterThan(cloudForest.vis);

    // Exact TS vs WASM parity for weatherInto & sampleWeatherBand on non-default generators & Option B.
    for (const cfg of [
      ringSpecFromName('w-parity-mangrove', { ...presets.small, generator: 'mangrove-deltas-v1' })
        .spec,
      ringSpecFromName('w-parity-obsidian', { ...presets.small, generator: 'obsidian-steppes-v1' })
        .spec,
      {
        ...ringSpecFromName('w-parity-optb', cylinderPresets.islandThree).spec,
        ends: 'caps' as const,
        bands: 6,
        generator: 'oneill-banded-v1' as const,
      },
    ]) {
      const ctx = ringContext(cfg);
      const wOut = createWeatherSample();
      const tOut = createWeatherSample();
      for (let i = 0; i < 12; i++) {
        const ts0 = Math.floor(((i + 0.2) / 12) * ctx.tilesAround0);
        setWeatherPointWasmDisabled(false);
        weatherInto(ctx, { ts0, s: 10, u: (i - 6) * 120, h: 30 }, 5400, wOut);
        setWeatherPointWasmDisabled(true);
        weatherInto(ctx, { ts0, s: 10, u: (i - 6) * 120, h: 30 }, 5400, tOut);
        setWeatherPointWasmDisabled(false);
        expect(wOut.precipKind).toBe(tOut.precipKind);
        expect(Math.abs(wOut.precipRate - tOut.precipRate)).toBeLessThanOrEqual(1e-9);
        expect(Math.abs(wOut.cloudCover - tOut.cloudCover)).toBeLessThanOrEqual(1e-9);
        expect(Math.abs(wOut.windS_mps - tOut.windS_mps)).toBeLessThanOrEqual(1e-9);
        expect(Math.abs(wOut.windU_mps - tOut.windU_mps)).toBeLessThanOrEqual(1e-9);
        expect(Math.abs(wOut.visibilityM - tOut.visibilityM)).toBeLessThanOrEqual(1e-6);
      }

      const wCloud = new Uint8Array(64 * 8);
      const wPrecip = new Uint8Array(64 * 8);
      const tCloud = new Uint8Array(64 * 8);
      const tPrecip = new Uint8Array(64 * 8);
      setWeatherBandWasmDisabled(false);
      sampleWeatherBand(ctx, 64, 8, 5400, wCloud, wPrecip);
      setWeatherBandWasmDisabled(true);
      sampleWeatherBand(ctx, 64, 8, 5400, tCloud, tPrecip);
      setWeatherBandWasmDisabled(false);
      expect(wCloud).toEqual(tCloud);
      expect(wPrecip).toEqual(tPrecip);
    }
  });

  it('meets Rule-9 10x normalisedMs weatherInto budget on Option B cylinders via @arcward/perfkit measureBudget', async () => {
    const spec = {
      ...ringSpecFromName('weather-optb-perf', cylinderPresets.islandThree).spec,
      ends: 'caps' as const,
      bands: 6,
      generator: 'oneill-banded-v1' as const,
    };
    const ctx = ringContext(spec);
    const out = createWeatherSample();
    weatherInto(ctx, { ts0: 0, s: 0, u: 0, h: 15 }, 3600, out);

    const m = await measureBudget(
      () => {
        let sum = 0;
        for (let i = 0; i < 2048; i++) {
          weatherInto(ctx, { ts0: (i * 5) % ctx.tilesAround0, s: 12, u: 0, h: 15 }, 3600, out);
          sum += out.cloudCover;
        }
        return sum;
      },
      { rounds: 5, warmups: 2 },
    );

    console.info(
      `[weather-profiles] Option B weatherInto(2048)=${m.ms.toFixed(3)} ms (norm=${m.normalisedMs.toFixed(3)} ms, factor=${m.runnerFactor.toFixed(2)})`,
    );
    // Real budget: 6 ms / 2048 samples -> Rule-9 10x cap 60 ms.
    expect(m.normalisedMs).toBeLessThan(60);
  });

  it('blocks prototype-key leaks, caps Option B pairs, wraps extreme ts0 = 1e305 safely, and rejects array inputs', () => {
    for (const bad of ['toString', 'constructor', '__proto__', 'valueOf', 'hasOwnProperty']) {
      const prof = resolveGeneratorWeatherProfile(bad);
      expect(typeof prof).toBe('object');
      expect(prof.generatorId).toBe(bad);
      expect(prof.windScale).toBe(1);
      expect(prof.cloudBias).toBe(0);
    }

    expect(resolveGeneratorWeatherProfile('  CLOUD-FOREST-V1  ').generatorId).toBe(
      'cloud-forest-v1',
    );
    expect(resolveWeatherProfileForSpec([] as unknown as RingSpec).generatorId).toBe('ring-v1');

    expect(MAX_WEATHER_OPTION_B_PAIRS).toBe(12);
    expect(oneillWeatherBandPairCount({ ends: 'caps', bands: 1e12 })).toBe(
      MAX_WEATHER_OPTION_B_PAIRS,
    );
    expect(
      oneillWeatherBandPairCount({ ends: 'caps', bands: 0, generator: 'oneill-banded-v1' }),
    ).toBe(0);
    expect(oneillWeatherBandPairCount({ ends: 'caps', generator: '  ONEILL-BANDED-V1  ' })).toBe(3);
    expect(oneillWeatherBandPairCount([] as unknown as RingSpec)).toBe(0);

    const spec = {
      ...ringSpecFromName('weather-extreme-ts0', cylinderPresets.islandThree).spec,
      ends: 'caps' as const,
      bands: 6,
      generator: 'oneill-banded-v1' as const,
    };
    const C = spec.circumferenceM;
    const wrapped = wrapWeatherAbsS(1e305, 14, C);
    expect(Number.isFinite(wrapped)).toBe(true);
    expect(wrapped).toBeGreaterThanOrEqual(0);
    expect(wrapped).toBeLessThan(C);
    expect(Object.is(wrapWeatherAbsS(0, -0, C), 0)).toBe(true);
    expect(isWeatherPosInOneillWindow(spec, { ts0: 1e305, s: C / 12 - wrapped + 14 })).toBe(false);
    expect(isWeatherPosInOneillWindow(spec, { ts0: 1e305, s: (3 * C) / 12 - wrapped + 14 })).toBe(
      true,
    );
    expect(isWeatherPosInOneillWindow([] as unknown as RingSpec, { ts0: 0, s: 0 })).toBe(false);
    expect(isWeatherPosInOneillWindow(spec, [] as unknown as RingPos)).toBe(false);
  });
});

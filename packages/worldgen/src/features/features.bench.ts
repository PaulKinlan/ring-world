// Paired pure-JS/TS-first vs. WASM benchmark suite for `@arcward/worldgen` features,
// caves, climate, weather, and subsurface volume fields (#5637, Design 70).
//
// Specifically surfaces ROI on `features-grid/probe` (and pure-TS waterfalls/walk-probe),
// `caves-kernel`, `climate-kernel`, `weather-band/point`, and `volume-kernel`.
import { BUDGETS, type RingPos, type RingSpec } from '@arcward/core';
import { presets, ringSpecFromSeed } from '@arcward/ringspec';
import { expect, test } from 'vitest';
import { queryNearbyCaveEntrances } from '../caves/entrances.ts';
import { caveSampleIntoTs, caveSampleIntoWithWasm } from '../caves/sdf.ts';
import { createCaveSample } from '../caves/types.ts';
import { climateAt, climateInto, createClimateSample } from '../climate/climate.ts';
import { setClimateWasmDisabledForTest } from '../climate/wasm/index.ts';
import { ringContext } from '../context/ring-context.ts';
import { collectBlockWaterfalls, type WaterfallCandidate } from '../features/probe.ts';
import { sectorFeatures } from '../features/sector.ts';
import { featuresNear } from '../features/walking.ts';
import { baseDensityAt, sampleVolumeInto } from '../volume/field.ts';
import { createVolumeStore } from '../volume/store.ts';
import type { VolumeSample } from '../volume/types.ts';
import { setForceVolumeTsFallback } from '../volume/wasm/runtime.ts';
import { provinceCarve } from '../water/carve/prepare.ts';
import { sampleWeatherBand, weatherAt } from '../weather/field.ts';
import { setWeatherPointWasmDisabled } from '../weather/wasm/point-runtime.ts';
import { setWeatherBandWasmDisabled } from '../weather/wasm/runtime.ts';

const BENCH_OPTS = { time: 45, warmupTime: 10 } as const;
const SMALL_SPEC: RingSpec = ringSpecFromSeed(0x2026_5637n, 'small', presets.small).spec;
const GREAT_SPEC: RingSpec = ringSpecFromSeed(0x2026_5638n, 'great', presets.great).spec;

let sink = 0;

function printFeatureRow(
  label: string,
  tsUs: number,
  wasmUs: number,
  ramNote: string,
  budgetNote: string,
): void {
  const speedup = wasmUs > 0 ? tsUs / wasmUs : 0;
  const verdict =
    speedup < 1.35 ? 'JS_WINS_REVERT' : speedup < 2.5 ? 'CONSOLIDATE_SHARED' : 'WAT_KEEP';
  console.log(
    `worldgen-feat\t${label.padEnd(26)}\tts ${tsUs.toFixed(1).padStart(8)} us\twasm ${wasmUs.toFixed(1).padStart(8)} us\t${speedup.toFixed(2).padStart(5)}x\t${ramNote.padEnd(16)}\t${budgetNote}\t-> ${verdict}`,
  );
}

test('features & waterfalls: featuresNear (cold/warm), sectorFeatures & collectBlockWaterfalls baseline', async ({
  bench,
}) => {
  const ctx = ringContext(SMALL_SPEC);
  const pos: RingPos = {
    ts0: Math.floor(ctx.tilesAround0 * 0.25),
    s: 12.5,
    u: 450,
    h: 35,
  };

  // Cold vs warm featuresNear measurement (exact repeat hits query LRU; 16 shifted positions bypass it)
  const t0 = Number(process.hrtime.bigint());
  const coldList = featuresNear(ctx, pos, 8000);
  const coldMs = (Number(process.hrtime.bigint()) - t0) / 1e6;
  sink += coldList.length;
  const shiftedPositions: RingPos[] = [];
  for (let i = 0; i < 16; i++) {
    const sp: RingPos = { ts0: pos.ts0, s: pos.s + i * 48, u: pos.u, h: pos.h };
    shiftedPositions.push(sp);
    sink += featuresNear(ctx, sp, 8000).length;
  }
  let shiftIdx = 0;
  const provCarve = provinceCarve(ctx, 1);
  const wfOut: WaterfallCandidate[] = [];

  const r = await bench.compare(
    bench('probeWaterfall(prov) pure-ts', () => {
      wfOut.length = 0;
      collectBlockWaterfalls(
        provCarve,
        ctx.spec.circumferenceM,
        0,
        ctx.spec.circumferenceM,
        -ctx.halfWidthM,
        ctx.halfWidthM,
        wfOut,
      );
      sink += wfOut.length;
    }),
    bench('featuresNear(warm) pure-ts', () => {
      sink += featuresNear(ctx, pos, 8000).length;
    }),
    bench('featuresNear(warm-shifted) pure-ts', () => {
      const sp = shiftedPositions[shiftIdx & 15] as RingPos;
      shiftIdx++;
      sink += featuresNear(ctx, sp, 8000).length;
    }),
    bench('sectorFeatures(new) grid-wasm', () => {
      sink += sectorFeatures(ringContext(SMALL_SPEC), 4, 0).features.length;
    }),
    BENCH_OPTS,
  );

  console.log(
    `\nworldgen-feat\tfeaturesNear cold=${coldMs.toFixed(2)} ms | featureLookupUs budget=${BUDGETS.featureLookupUs} us | sectorFeaturesMs budget=${BUDGETS.sectorFeaturesMs} ms`,
  );
  const wfUs = r.get('probeWaterfall(prov) pure-ts').latency.mean * 1000;
  const fnUs = r.get('featuresNear(warm) pure-ts').latency.mean * 1000;
  const fnShiftUs = r.get('featuresNear(warm-shifted) pure-ts').latency.mean * 1000;
  const sfUs = r.get('sectorFeatures(new) grid-wasm').latency.mean * 1000;
  console.log(
    `worldgen-feat\t${'features/probeWaterfall'.padEnd(26)}\tts ${wfUs.toFixed(1).padStart(8)} us\tprov-waterfalls\t-> TS_ONLY`,
  );
  console.log(
    `worldgen-feat\t${'features/featuresNear-warm'.padEnd(26)}\tts ${fnUs.toFixed(1).padStart(8)} us\tbudget=${BUDGETS.featureLookupUs}us\t-> TS_ONLY`,
  );
  console.log(
    `worldgen-feat\t${'features/featuresNear-shft'.padEnd(26)}\tts ${fnShiftUs.toFixed(1).padStart(8)} us\t16-pos WalkBlock\t-> TS_ONLY`,
  );
  console.log(
    `worldgen-feat\t${'features/sectorFeatures'.padEnd(26)}\twasm ${sfUs.toFixed(1).padStart(8)} us\tbudget=${BUDGETS.sectorFeaturesMs * 1000}us\t-> grid+probe-wasm`,
  );

  // Tracked cold featuresNear benchmark: unique seeds (sector + carve + walk) vs fresh WalkCache only.
  let coldSeedIdx = 0;
  const coldRes = await bench.compare(
    bench('featuresNear(cold) r=8000', () => {
      const spec = ringSpecFromSeed(
        0x2026_7000n + BigInt(coldSeedIdx++),
        'small',
        presets.small,
      ).spec;
      const c = ringContext(spec);
      sink += featuresNear(
        c,
        { ts0: Math.floor(c.tilesAround0 * 0.25), s: 12.5, u: 450, h: 35 },
        8000,
      ).length;
    }),
    bench('featuresNear(walk-cold) r=8000', () => {
      sink += featuresNear(ringContext(SMALL_SPEC), pos, 8000).length;
    }),
    { time: 200, warmupIterations: 1, iterations: 4 },
  );
  const coldMeanMs = coldRes.get('featuresNear(cold) r=8000').latency.mean;
  const walkColdMs = coldRes.get('featuresNear(walk-cold) r=8000').latency.mean;
  console.log(
    `worldgen-feat\t${'features/featuresNear-cold'.padEnd(26)}\twasm ${coldMeanMs.toFixed(2).padStart(7)} ms\tunique-seed r=8km`,
  );
  console.log(
    `worldgen-feat\t${'features/featuresNear-wcld'.padEnd(26)}\twasm ${walkColdMs.toFixed(2).padStart(7)} ms\tfresh-ctx r=8km`,
  );
  expect(Number.isFinite(sink)).toBe(true);
});

test('caves, climate, weather & volume: pure-ts FIRST vs WASM comparisons', async ({ bench }) => {
  const ctx = ringContext(GREAT_SPEC);
  const smallCtx = ringContext(SMALL_SPEC);
  const ts0 = Math.floor(ctx.tilesAround0 * 0.25);
  const pos: RingPos = { ts0, s: 18, u: 600, h: 12 };
  const caveOut = createCaveSample();
  const climOut = createClimateSample();
  const store = createVolumeStore(ctx);
  const volOut: VolumeSample = { densityM: 0, material: 0 };
  const outCloud = new Uint8Array(256 * 32);
  const outPrecip = new Uint8Array(256 * 32);

  try {
    const r = await bench.compare(
      bench('caveSampleInto pure-ts', () => {
        caveSampleIntoTs(ctx, ts0, 18, 600, 12, 85, -20, caveOut);
        sink += caveOut.carveM;
      }),
      bench('caveSampleInto wasm', () => {
        caveSampleIntoWithWasm(ctx, ts0, 18, 600, 12, 85, -20, caveOut);
        sink += caveOut.carveM;
      }),
      bench('queryNearbyCaveEntrances', () => {
        const list = queryNearbyCaveEntrances(ctx, pos, 2000);
        sink += list.length;
      }),
      bench('climateInto pure-ts', () => {
        setClimateWasmDisabledForTest(true);
        climateInto(ctx, 0.25, 0.1, climOut, 120);
        sink += climOut.tempC + climOut.rainMm;
      }),
      bench('climateInto wasm', () => {
        setClimateWasmDisabledForTest(false);
        climateInto(ctx, 0.25, 0.1, climOut, 120);
        sink += climOut.tempC + climOut.rainMm;
      }),
      bench('climateAt pure-ts', () => {
        setClimateWasmDisabledForTest(true);
        const c = climateAt(smallCtx, 0.25, 0.1, 120);
        sink += c.tempC;
      }),
      bench('weatherBand(256x32) pure-ts', () => {
        setWeatherBandWasmDisabled(true);
        setWeatherPointWasmDisabled(true);
        sampleWeatherBand(smallCtx, 256, 32, 120, outCloud, outPrecip);
        sink += outCloud[0] ?? 0;
      }),
      bench('weatherBand(256x32) wasm', () => {
        setWeatherBandWasmDisabled(false);
        setWeatherPointWasmDisabled(false);
        sampleWeatherBand(smallCtx, 256, 32, 120, outCloud, outPrecip);
        sink += outCloud[0] ?? 0;
      }),
      bench('weatherAt', () => {
        sink += weatherAt(ctx, pos, 120).cloudCover;
      }),
      bench('volume sample pure-ts', () => {
        setForceVolumeTsFallback(true);
        sampleVolumeInto(ctx, store, ts0, 18, 600, 12, volOut);
        sink += volOut.densityM;
      }),
      bench('volume sample wasm', () => {
        setForceVolumeTsFallback(false);
        sampleVolumeInto(ctx, store, ts0, 18, 600, 12, volOut);
        sink += volOut.densityM;
      }),
      bench('volume baseDensityAt', () => {
        setForceVolumeTsFallback(false);
        sink += baseDensityAt(ctx, ts0, 18, 600, 12);
      }),
      BENCH_OPTS,
    );

    printFeatureRow(
      'caves/caveSampleInto',
      r.get('caveSampleInto pure-ts').latency.mean * 1000,
      r.get('caveSampleInto wasm').latency.mean * 1000,
      'caves-kernel(ts)',
      '0-ulp-caves',
    );
    printFeatureRow(
      'climate/climateInto',
      r.get('climateInto pure-ts').latency.mean * 1000,
      r.get('climateInto wasm').latency.mean * 1000,
      'climate-1pg',
      'per-query',
    );
    printFeatureRow(
      'weather/band-256x32',
      r.get('weatherBand(256x32) pure-ts').latency.mean * 1000,
      r.get('weatherBand(256x32) wasm').latency.mean * 1000,
      'weather-band',
      'sky-cloud-band',
    );
    printFeatureRow(
      'volume/sampleVolumeInto',
      r.get('volume sample pure-ts').latency.mean * 1000,
      r.get('volume sample wasm').latency.mean * 1000,
      'volume-kernel',
      'chunk-density',
    );
    expect(Number.isFinite(sink)).toBe(true);
  } finally {
    setClimateWasmDisabledForTest(false);
    setWeatherBandWasmDisabled(false);
    setWeatherPointWasmDisabled(false);
    setForceVolumeTsFallback(false);
  }
});

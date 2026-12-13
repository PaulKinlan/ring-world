// Paired pure-JS/TS-first vs. WASM benchmarks for `@arcward/sim` living-world systems
// (#5638, Design 70):
//   - `fauna`: `stepFauna` (stationary & 150 m/s), `advanceHerdsInPlace` (72 herds),
//     `stepCreaturesInPlace` (192 creatures / 72 herds)
//   - `ecology`: `stepEcologySim` (stationary / moving / active-stepping — verifying pure-TS
//     `local-cache` win) & batch-64 `sampleAndSummarizeBatch` / `stepDispersalAndMetrics` vs.
//     tree-shaken `ecology-kernel.wasm`
//   - `survival`: `stepSurvivalState` (single tick) & `stepSurvivalHorizon` (60-step horizon) vs.
//     tree-shaken `survival-kernel.wasm`
//   - `weather-terminator`: `evaluateTerminatorMicroclimateInto` (scalar & 64-point batch)
import { type Ground, type RingPos, type RingSpec, tilesAround } from '@arcward/core';
import { presets, ringSpecFromSeed } from '@arcward/ringspec';
import {
  createEcologyGrid,
  generateFaunaCatalog,
  generateTreeOfLife,
  ringContext,
} from '@arcward/worldgen';
import { expect, test } from 'vitest';
import { TICK_S } from './core/sim.ts';
import { createWorld, setMode, setRing, teleport } from './core/world.ts';
import { getEcologyGrid, setEcologySimOptions, stepEcologySim } from './ecology/state.ts';
import { ECOLOGY_SIM_FLAG } from './ecology/types.ts';
import {
  createBatchSampleSummaryOutput,
  sampleAndSummarizeBatch,
  sampleAndSummarizeBatchTs,
  setEcologyWasmFallbackForTest,
  stepDispersalAndMetrics,
  stepDispersalAndMetricsTs,
} from './ecology/wasm/index.ts';
import { setFaunaHerdWasmDisabledForTest } from './fauna/herd-wasm/runtime.ts';
import { SIM_FAUNA_FLAG, stepFauna } from './fauna/state.ts';
import {
  advanceHerdsInPlace,
  advanceHerdsInPlaceTs,
  createFaunaGroundCache,
  stepCreaturesInPlace,
  stepCreaturesInPlaceTs,
} from './fauna/steering.ts';
import {
  type ActiveHerdBuffer,
  FAUNA_MAX_ACTIVE_HERDS,
  FAUNA_MAX_CREATURES,
  type FaunaCreatureBuffer,
} from './fauna/types.ts';
import { setFaunaWasmDisabledForTest } from './fauna/wasm/index.ts';
import { setFlySpeed } from './fly/fly.ts';
import { defaultGroundForRing } from './player/system.ts';
import { createSurvivalState, stepSurvivalHorizon, stepSurvivalState } from './survival/model.ts';
import type { SurvivalStepInputs } from './survival/types.ts';
import { setForceSurvivalTsFallback } from './survival/wasm/index.ts';
import {
  createTerminatorMicroclimateSample,
  evaluateTerminatorMicroclimateInto,
  evaluateTerminatorMicroclimateIntoTs,
} from './weather-terminator/field.ts';
import {
  evaluateTerminatorMicroclimateBatchWasmInto,
  setForceTerminatorTsFallback,
} from './weather-terminator/wasm/index.ts';

const BENCH_OPTS = { time: 70, warmupTime: 25 } as const;
const GREAT_RING: RingSpec = ringSpecFromSeed(0x2026_5638n, 'great', presets.great).spec;
const SMALL_RING: RingSpec = ringSpecFromSeed(0x2026_5639n, 'small', presets.small).spec;

let sink = 0;

function makeFlatGround(elevationM = 24): Ground {
  return {
    heightAt: () => elevationM,
    sweepCapsule: () => ({
      hit: false,
      fraction: 1,
      pos: { ts0: 0, s: 0, u: 0, h: elevationM },
      normal: [0, 0, 1],
      surface: 'terrain',
    }),
  } as unknown as Ground;
}

function createPopulatedHerdsAndCreatures(
  ring: RingSpec,
  catalog: ReturnType<typeof generateFaunaCatalog>,
): {
  readonly herds: ActiveHerdBuffer;
  readonly creatures: FaunaCreatureBuffer;
} {
  const spCount = Math.max(1, catalog.species.length);
  const herds: ActiveHerdBuffer = {
    count: FAUNA_MAX_ACTIVE_HERDS, // 72 herds
    anchorTs0: new Float64Array(FAUNA_MAX_ACTIVE_HERDS),
    anchorS: new Float32Array(FAUNA_MAX_ACTIVE_HERDS),
    anchorU: new Float64Array(FAUNA_MAX_ACTIVE_HERDS),
    baseH: new Float32Array(FAUNA_MAX_ACTIVE_HERDS),
    headingRad: new Float32Array(FAUNA_MAX_ACTIVE_HERDS),
    targetCount: new Uint8Array(FAUNA_MAX_ACTIVE_HERDS),
    speciesId: new Uint16Array(FAUNA_MAX_ACTIVE_HERDS),
    seed: new Uint32Array(FAUNA_MAX_ACTIVE_HERDS),
    materialized: new Uint8Array(FAUNA_MAX_ACTIVE_HERDS),
    fleeTimerS: new Float32Array(FAUNA_MAX_ACTIVE_HERDS),
    beckonTimerS: new Float32Array(FAUNA_MAX_ACTIVE_HERDS),
  };
  for (let h = 0; h < FAUNA_MAX_ACTIVE_HERDS; h++) {
    herds.anchorTs0[h] = 100 + ((h % 9) - 4);
    herds.anchorS[h] = (h * 7.3) % 64;
    herds.anchorU[h] = ((h % 12) - 6) * 28;
    herds.baseH[h] = 24;
    herds.headingRad[h] = ((h * 0.73) % (2 * Math.PI)) - Math.PI;
    herds.targetCount[h] = 3;
    herds.speciesId[h] = h % spCount;
    herds.seed[h] = (0x9e37_79b9 + h * 1013) >>> 0;
    herds.materialized[h] = 1;
    herds.fleeTimerS[h] = (h & 7) === 0 ? 1.5 : 0;
    if (herds.beckonTimerS) herds.beckonTimerS[h] = (h & 15) === 0 ? 2.0 : 0;
  }

  const creatures: FaunaCreatureBuffer = {
    capacity: FAUNA_MAX_CREATURES, // 192 creatures
    count: FAUNA_MAX_CREATURES,
    ts0: new Float64Array(FAUNA_MAX_CREATURES),
    s: new Float32Array(FAUNA_MAX_CREATURES),
    u: new Float64Array(FAUNA_MAX_CREATURES),
    h: new Float32Array(FAUNA_MAX_CREATURES),
    velS: new Float32Array(FAUNA_MAX_CREATURES),
    velU: new Float32Array(FAUNA_MAX_CREATURES),
    velH: new Float32Array(FAUNA_MAX_CREATURES),
    yawRad: new Float32Array(FAUNA_MAX_CREATURES),
    gaitPhase: new Float32Array(FAUNA_MAX_CREATURES),
    speciesId: new Uint16Array(FAUNA_MAX_CREATURES),
    behaviorId: new Uint8Array(FAUNA_MAX_CREATURES),
    herdIndex: new Uint16Array(FAUNA_MAX_CREATURES),
    seed: new Uint32Array(FAUNA_MAX_CREATURES),
  };
  for (let i = 0; i < FAUNA_MAX_CREATURES; i++) {
    const hIdx = i % FAUNA_MAX_ACTIVE_HERDS;
    creatures.ts0[i] = herds.anchorTs0[hIdx] ?? 100;
    creatures.s[i] = ((herds.anchorS[hIdx] ?? 0) + (i % 5) * 4.2) % 64;
    creatures.u[i] = (herds.anchorU[hIdx] ?? 0) + ((i % 7) - 3) * 6;
    creatures.h[i] = 24;
    creatures.velS[i] = 1.5;
    creatures.velU[i] = ((i % 3) - 1) * 0.6;
    creatures.velH[i] = 0;
    creatures.yawRad[i] = herds.headingRad[hIdx] ?? 0;
    creatures.gaitPhase[i] = (i * 0.31) % (2 * Math.PI);
    creatures.speciesId[i] = herds.speciesId[hIdx] ?? 0;
    creatures.behaviorId[i] = 0;
    creatures.herdIndex[i] = hIdx;
    creatures.seed[i] = (0x517c_c1b7 + i * 2654435761) >>> 0;
  }
  // Keep reference to ring dimensions for callers.
  expect(ring.circumferenceM).toBeGreaterThan(0);
  return { herds, creatures };
}

// ---------------------------------------------------------------------------
// 1. Fauna: advanceHerdsInPlace (72 herds) & stepCreaturesInPlace (192 / 72)
// ---------------------------------------------------------------------------

test('living/fauna: advanceHerdsInPlace (72 herds, pure-ts FIRST vs herd-kernel.wasm)', async ({
  bench,
}) => {
  const catalog = generateFaunaCatalog(SMALL_RING);
  const { herds: tsHerds } = createPopulatedHerdsAndCreatures(SMALL_RING, catalog);
  const { herds: wasmHerds } = createPopulatedHerdsAndCreatures(SMALL_RING, catalog);
  const halfWidthM = SMALL_RING.widthM * 0.5;
  const tiles0 = tilesAround(0, SMALL_RING.circumferenceM);

  try {
    const r = await bench.compare(
      bench('pure-ts (72 herds)', () => {
        setFaunaHerdWasmDisabledForTest(true);
        advanceHerdsInPlaceTs(tsHerds, catalog, halfWidthM, tiles0, TICK_S);
        sink += (tsHerds.anchorS[0] ?? 0) + (tsHerds.headingRad[71] ?? 0);
      }),
      bench('wasm herd-kernel (72 herds)', () => {
        setFaunaHerdWasmDisabledForTest(false);
        advanceHerdsInPlace(wasmHerds, catalog, halfWidthM, tiles0, TICK_S);
        sink += (wasmHerds.anchorS[0] ?? 0) + (wasmHerds.headingRad[71] ?? 0);
      }),
      BENCH_OPTS,
    );
    const tsUs = r.get('pure-ts (72 herds)').latency.mean * 1000;
    const wasmUs = r.get('wasm herd-kernel (72 herds)').latency.mean * 1000;
    console.log(
      `living\tfauna/advanceHerds(72)\tts ${tsUs.toFixed(2)} us\twasm ${wasmUs.toFixed(2)} us\tspeedup ${(tsUs / wasmUs).toFixed(2)}x`,
    );
    expect(Number.isFinite(sink)).toBe(true);
  } finally {
    setFaunaHerdWasmDisabledForTest(false);
  }
});

test('living/fauna: stepCreaturesInPlace (192 creatures / 72 herds, pure-ts FIRST vs wasm)', async ({
  bench,
}) => {
  const catalog = generateFaunaCatalog(SMALL_RING);
  const tsState = createPopulatedHerdsAndCreatures(SMALL_RING, catalog);
  const wasmState = createPopulatedHerdsAndCreatures(SMALL_RING, catalog);
  const tsCache = createFaunaGroundCache();
  const wasmCache = createFaunaGroundCache();
  const ground = makeFlatGround(24);
  const playerPos: RingPos = { ts0: 100, s: 12, u: 0, h: 26 };
  const halfWidthM = SMALL_RING.widthM * 0.5;
  const tiles0 = tilesAround(0, SMALL_RING.circumferenceM);
  let tsTick = 1;
  let wasmTick = 1;

  try {
    const r = await bench.compare(
      bench('pure-ts (192 creatures / 72 herds)', () => {
        setFaunaWasmDisabledForTest(true);
        setFaunaHerdWasmDisabledForTest(true);
        stepCreaturesInPlaceTs(
          tsState.creatures,
          tsState.herds,
          catalog,
          playerPos,
          12,
          0.7,
          0,
          halfWidthM,
          SMALL_RING.circumferenceM,
          tiles0,
          tsTick++,
          TICK_S,
          ground,
          tsCache,
        );
        sink += (tsState.creatures.s[0] ?? 0) + (tsState.creatures.yawRad[191] ?? 0);
      }),
      bench('wasm fauna+herd kernels (192 / 72)', () => {
        setFaunaWasmDisabledForTest(false);
        setFaunaHerdWasmDisabledForTest(false);
        stepCreaturesInPlace(
          wasmState.creatures,
          wasmState.herds,
          catalog,
          playerPos,
          12,
          0.7,
          0,
          halfWidthM,
          SMALL_RING.circumferenceM,
          tiles0,
          wasmTick++,
          TICK_S,
          ground,
          wasmCache,
        );
        sink += (wasmState.creatures.s[0] ?? 0) + (wasmState.creatures.yawRad[191] ?? 0);
      }),
      BENCH_OPTS,
    );
    const tsUs = r.get('pure-ts (192 creatures / 72 herds)').latency.mean * 1000;
    const wasmUs = r.get('wasm fauna+herd kernels (192 / 72)').latency.mean * 1000;
    console.log(
      `living\tfauna/stepCreatures(192/72)\tts ${tsUs.toFixed(2)} us\twasm ${wasmUs.toFixed(2)} us\tspeedup ${(tsUs / wasmUs).toFixed(2)}x`,
    );
    expect(Number.isFinite(sink)).toBe(true);
  } finally {
    setFaunaWasmDisabledForTest(false);
    setFaunaHerdWasmDisabledForTest(false);
  }
});

test('living/fauna: full stepFauna driver (stationary vs 150 m/s flight, pure-ts FIRST vs wasm)', async ({
  bench,
}) => {
  const makeFaunaWorld = (speedMps: number) => {
    const w = createWorld([SIM_FAUNA_FLAG, 'fly']);
    const ground = defaultGroundForRing(GREAT_RING);
    const h = ground.heightAt(100, 12, 45);
    const spawn = { ts0: 100, s: 12, u: 45, h: h + 12 };
    setRing(w, GREAT_RING, spawn, [0, 0]);
    teleport(w, spawn, [0, 0]);
    setMode(w, 'fly');
    setFlySpeed(w.fly, Math.log10(Math.max(1, speedMps)));
    // Warm up 10 ticks to populate active herds & creature slots.
    for (let i = 0; i < 10; i++) stepFauna(w, TICK_S);
    return w;
  };

  const tsWorld = makeFaunaWorld(150);
  const wasmWorld = makeFaunaWorld(150);

  try {
    const r = await bench.compare(
      bench('stepFauna pure-ts (150 m/s)', () => {
        setFaunaWasmDisabledForTest(true);
        setFaunaHerdWasmDisabledForTest(true);
        tsWorld.view.pos.s = (tsWorld.view.pos.s + 2.5) % 64;
        if (tsWorld.view.pos.s < 2.5) tsWorld.view.pos.ts0 += 1;
        tsWorld.tick += 1;
        stepFauna(tsWorld, TICK_S);
        sink += tsWorld.view.pos.s;
      }),
      bench('stepFauna wasm (150 m/s)', () => {
        setFaunaWasmDisabledForTest(false);
        setFaunaHerdWasmDisabledForTest(false);
        wasmWorld.view.pos.s = (wasmWorld.view.pos.s + 2.5) % 64;
        if (wasmWorld.view.pos.s < 2.5) wasmWorld.view.pos.ts0 += 1;
        wasmWorld.tick += 1;
        stepFauna(wasmWorld, TICK_S);
        sink += wasmWorld.view.pos.s;
      }),
      BENCH_OPTS,
    );
    const tsUs = r.get('stepFauna pure-ts (150 m/s)').latency.mean * 1000;
    const wasmUs = r.get('stepFauna wasm (150 m/s)').latency.mean * 1000;
    console.log(
      `living\tfauna/stepFauna(150m/s)\tts ${tsUs.toFixed(2)} us\twasm ${wasmUs.toFixed(2)} us\tspeedup ${(tsUs / wasmUs).toFixed(2)}x`,
    );
    expect(Number.isFinite(sink)).toBe(true);
  } finally {
    setFaunaWasmDisabledForTest(false);
    setFaunaHerdWasmDisabledForTest(false);
  }
});

// ---------------------------------------------------------------------------
// 2. Ecology: pure-TS local-cache (stationary/moving/active) vs. tree-shaken ecology-kernel.wasm
// ---------------------------------------------------------------------------

test('living/ecology: stepEcologySim pure-TS local-cache (stationary vs moving vs active-stepping)', async ({
  bench,
}) => {
  const makeEcoWorld = () => {
    const w = createWorld([ECOLOGY_SIM_FLAG]);
    setRing(w, SMALL_RING, { ts0: 10, s: 12, u: 0, h: 10 }, [0, 0]);
    setEcologySimOptions(w, { stepGameS: 600 });
    stepEcologySim(w);
    return w;
  };
  const statWorld = makeEcoWorld();
  const moveWorld = makeEcoWorld();
  const activeWorld = makeEcoWorld();
  setEcologySimOptions(activeWorld, { stepGameS: TICK_S, colsPerTick: 4 });

  const r = await bench.compare(
    bench('ecology stationary (local-cache hit)', () => {
      statWorld.clock.timeS += TICK_S;
      stepEcologySim(statWorld);
      sink += statWorld.clock.timeS;
    }),
    bench('ecology moving (cell crossing)', () => {
      moveWorld.clock.timeS += TICK_S;
      moveWorld.view.pos.ts0 += 8;
      stepEcologySim(moveWorld);
      sink += moveWorld.view.pos.ts0;
    }),
    bench('ecology active-stepping (frame-sliced)', () => {
      activeWorld.clock.timeS += TICK_S;
      stepEcologySim(activeWorld);
      sink += activeWorld.clock.timeS;
    }),
    BENCH_OPTS,
  );
  const statUs = r.get('ecology stationary (local-cache hit)').latency.mean * 1000;
  const moveUs = r.get('ecology moving (cell crossing)').latency.mean * 1000;
  const actUs = r.get('ecology active-stepping (frame-sliced)').latency.mean * 1000;
  console.log(
    `living\tecology/local-cache\tstationary ${statUs.toFixed(2)} us\tmoving ${moveUs.toFixed(2)} us\tactive-step ${actUs.toFixed(2)} us`,
  );
  expect(getEcologyGrid(statWorld)).not.toBeNull();
});

test('living/ecology: batch-64 sampleAndSummarize & stepDispersal (pure-ts FIRST vs tree-shaken ecology-kernel.wasm)', async ({
  bench,
}) => {
  const ctx = ringContext(SMALL_RING);
  const tol = generateTreeOfLife(SMALL_RING);
  const gridTs = createEcologyGrid(ctx, tol);
  const gridWasm = createEcologyGrid(ctx, tol);
  const N_QUERIES = 64;
  const coords = new Float32Array(N_QUERIES * 2);
  for (let i = 0; i < N_QUERIES; i++) {
    coords[i * 2] = (i / N_QUERIES + 0.017) % 1;
    coords[i * 2 + 1] = ((i * 0.137) % 0.8) + 0.1;
  }
  const outTs = createBatchSampleSummaryOutput(N_QUERIES, gridTs.layout.speciesCount);
  const outWasm = createBatchSampleSummaryOutput(N_QUERIES, gridWasm.layout.speciesCount);
  const dispersalParams = {
    startCol: 0,
    sliceCols: Math.min(16, gridTs.layout.cols),
    prodBoostQ16: 655,
    mortDecayQ16: 320,
    dispersalQ16: 1200,
    recoveryQ16: 480,
  };

  try {
    const r = await bench.compare(
      bench('batch-64 sample pure-ts', () => {
        setEcologyWasmFallbackForTest(true);
        sampleAndSummarizeBatchTs(gridTs, coords, N_QUERIES, outTs);
        sink += outTs.totalProducer[0] ?? 0;
      }),
      bench('batch-64 sample wasm (tree-shaken)', () => {
        setEcologyWasmFallbackForTest(false);
        sampleAndSummarizeBatch(gridWasm, coords, N_QUERIES, outWasm);
        sink += outWasm.totalProducer[0] ?? 0;
      }),
      bench('dispersal slice pure-ts', () => {
        setEcologyWasmFallbackForTest(true);
        const m = stepDispersalAndMetricsTs(gridTs, dispersalParams);
        sink += m.sumProducerQ16;
      }),
      bench('dispersal slice wasm (tree-shaken)', () => {
        setEcologyWasmFallbackForTest(false);
        const m = stepDispersalAndMetrics(gridWasm, dispersalParams);
        sink += m.sumProducerQ16;
      }),
      BENCH_OPTS,
    );
    const sTs = r.get('batch-64 sample pure-ts').latency.mean * 1000;
    const sWasm = r.get('batch-64 sample wasm (tree-shaken)').latency.mean * 1000;
    const dTs = r.get('dispersal slice pure-ts').latency.mean * 1000;
    const dWasm = r.get('dispersal slice wasm (tree-shaken)').latency.mean * 1000;
    console.log(
      `living\tecology/batch-64\tts ${sTs.toFixed(2)} us\twasm ${sWasm.toFixed(2)} us (${(sTs / sWasm).toFixed(2)}x)\tdispersal ts ${dTs.toFixed(2)} us\twasm ${dWasm.toFixed(2)} us (${(dTs / dWasm).toFixed(2)}x)`,
    );
    expect(Number.isFinite(sink)).toBe(true);
  } finally {
    setEcologyWasmFallbackForTest(false);
  }
});

// ---------------------------------------------------------------------------
// 3. Survival: single-tick pure-TS vs. 60-step horizon (tree-shaken survival-kernel.wasm)
// ---------------------------------------------------------------------------

test('living/survival: stepSurvivalHorizon (60 ticks, pure-ts FIRST vs tree-shaken survival-kernel.wasm)', async ({
  bench,
}) => {
  const inputs: SurvivalStepInputs = {
    altitudeM: 1_650,
    exerting: true,
    inWater: false,
    inFreshwater: false,
    sheltered: false,
    pressurized: false,
    airDensity: 0.78,
    sunVisible: 0.35,
    biomeHeatC: -8,
    precipCooling: 0.55,
    windMps: 14,
    stalledPlate: false,
    breachProximity: 0.1,
    landingSpeedMps: 0,
    fallDampingFactor: 0,
    crouchDrink: false,
  };
  const sSingle = createSurvivalState(true);
  const sTs = createSurvivalState(true);
  const sWasm = createSurvivalState(true);

  try {
    const r = await bench.compare(
      bench('survival single-tick pure-ts', () => {
        sSingle.hydration = 80;
        sSingle.nutrition = 80;
        sSingle.warmth = 75;
        sSingle.air = 90;
        sSingle.health = 95;
        stepSurvivalState(sSingle, inputs, TICK_S);
        sink += sSingle.warmth + sSingle.hydration;
      }),
      bench('survival horizon-60 pure-ts', () => {
        setForceSurvivalTsFallback(true);
        sTs.hydration = 80;
        sTs.nutrition = 80;
        sTs.warmth = 75;
        sTs.air = 90;
        sTs.health = 95;
        stepSurvivalHorizon(sTs, inputs, TICK_S, 60);
        sink += sTs.warmth + sTs.hydration;
      }),
      bench('survival horizon-60 wasm (tree-shaken)', () => {
        setForceSurvivalTsFallback(false);
        sWasm.hydration = 80;
        sWasm.nutrition = 80;
        sWasm.warmth = 75;
        sWasm.air = 90;
        sWasm.health = 95;
        stepSurvivalHorizon(sWasm, inputs, TICK_S, 60);
        sink += sWasm.warmth + sWasm.hydration;
      }),
      BENCH_OPTS,
    );
    const singleUs = r.get('survival single-tick pure-ts').latency.mean * 1000;
    const hTs = r.get('survival horizon-60 pure-ts').latency.mean * 1000;
    const hWasm = r.get('survival horizon-60 wasm (tree-shaken)').latency.mean * 1000;
    console.log(
      `living\tsurvival\tsingle-ts ${singleUs.toFixed(3)} us\thorizon60 ts ${hTs.toFixed(2)} us\twasm ${hWasm.toFixed(2)} us\tspeedup ${(hTs / hWasm).toFixed(2)}x`,
    );
    expect(Number.isFinite(sink)).toBe(true);
  } finally {
    setForceSurvivalTsFallback(false);
  }
});

// ---------------------------------------------------------------------------
// 4. Weather-Terminator: scalar & 64-point batch (pure-ts FIRST vs terminator-kernel.wasm)
// ---------------------------------------------------------------------------

test('living/weather-terminator: scalar & batch-64 microclimate (pure-ts FIRST vs wasm)', async ({
  bench,
}) => {
  const N = 64;
  const absS = new Float64Array(N);
  const uArr = new Float64Array(N);
  const hArr = new Float64Array(N);
  const aglArr = new Float64Array(N);
  const outTs = Array.from({ length: N }, () => createTerminatorMicroclimateSample());
  const outWasm = Array.from({ length: N }, () => createTerminatorMicroclimateSample());
  const scalarOut = createTerminatorMicroclimateSample();
  for (let i = 0; i < N; i++) {
    absS[i] = (i / N) * GREAT_RING.circumferenceM;
    uArr[i] = ((i % 9) - 4) * 25_000;
    hArr[i] = 120 + (i % 7) * 80;
    aglArr[i] = 15 + (i % 5) * 40;
  }

  try {
    const r = await bench.compare(
      bench('terminator scalar pure-ts', () => {
        setForceTerminatorTsFallback(true);
        evaluateTerminatorMicroclimateIntoTs(
          GREAT_RING,
          absS[0] ?? 0,
          uArr[0] ?? 0,
          hArr[0] ?? 120,
          aglArr[0] ?? 15,
          12_345,
          undefined,
          scalarOut,
        );
        sink += scalarOut.mistDensity + scalarOut.gustMps;
      }),
      bench('terminator scalar wasm', () => {
        setForceTerminatorTsFallback(false);
        evaluateTerminatorMicroclimateInto(
          GREAT_RING,
          absS[0] ?? 0,
          uArr[0] ?? 0,
          hArr[0] ?? 120,
          aglArr[0] ?? 15,
          12_345,
          undefined,
          scalarOut,
        );
        sink += scalarOut.mistDensity + scalarOut.gustMps;
      }),
      bench('terminator batch-64 pure-ts', () => {
        setForceTerminatorTsFallback(true);
        for (let i = 0; i < N; i++) {
          evaluateTerminatorMicroclimateIntoTs(
            GREAT_RING,
            absS[i] ?? 0,
            uArr[i] ?? 0,
            hArr[i] ?? 120,
            aglArr[i] ?? 15,
            12_345,
            undefined,
            outTs[i],
          );
        }
        sink += (outTs[0]?.gustMps ?? 0) + (outTs[63]?.mistDensity ?? 0);
      }),
      bench('terminator batch-64 wasm', () => {
        setForceTerminatorTsFallback(false);
        evaluateTerminatorMicroclimateBatchWasmInto(
          GREAT_RING,
          12_345,
          N,
          absS,
          uArr,
          hArr,
          aglArr,
          outWasm,
        );
        sink += (outWasm[0]?.gustMps ?? 0) + (outWasm[63]?.mistDensity ?? 0);
      }),
      BENCH_OPTS,
    );
    const scTs = r.get('terminator scalar pure-ts').latency.mean * 1000;
    const scWasm = r.get('terminator scalar wasm').latency.mean * 1000;
    const bTs = r.get('terminator batch-64 pure-ts').latency.mean * 1000;
    const bWasm = r.get('terminator batch-64 wasm').latency.mean * 1000;
    console.log(
      `living\tweather-terminator\tscalar ts ${scTs.toFixed(2)} us / wasm ${scWasm.toFixed(2)} us (${(scTs / scWasm).toFixed(2)}x)\tbatch64 ts ${bTs.toFixed(2)} us / wasm ${bWasm.toFixed(2)} us (${(bTs / bWasm).toFixed(2)}x)`,
    );
    expect(Number.isFinite(sink)).toBe(true);
  } finally {
    setForceTerminatorTsFallback(false);
  }
});

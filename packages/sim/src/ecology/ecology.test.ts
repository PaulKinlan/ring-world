import { floorMod, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { ringSpecFromName } from '@arcward/ringspec';
import {
  createEcologyGrid,
  encodeEcologyState,
  generateTreeOfLife,
  ringContext,
  stepEcologyGrid,
} from '@arcward/worldgen';
import { describe, expect, it } from 'vitest';
import { stepWorld } from '../core/sim.ts';
import { discoverSystems } from '../core/systems.ts';
import { input, testRing } from '../core/test-fixtures.ts';
import { createWorld, setRing } from '../core/world.ts';
import {
  isEcologyPosInOptionBWindow,
  isEcologyRingSterile,
  resolveEcologyOptionBBandPairs,
} from './option-b.ts';
import {
  ecologySimEnabled,
  exportEcologySnapshot,
  getEcologyDriverStatus,
  getEcologyGrid,
  getEcologyTreeOfLife,
  getLocalEcologySample,
  importEcologySnapshot,
  queueEcologyDamage,
  queueEcologyDelta,
  sampleLocalEcologyAt,
  sampleLocalEcologyBatch,
  setEcologySimOptions,
  stepEcologySim,
} from './state.ts';
import { createEcologyLocalSample, ECOLOGY_SIM_FLAG } from './types.ts';
import {
  createBatchSampleSummaryOutput,
  sampleAndSummarizeBatch,
  sampleAndSummarizeBatchTs,
  stepDispersalAndMetrics,
  stepDispersalAndMetricsTs,
} from './wasm/index.ts';

const ORIGIN_POS = { ts0: 0, s: 12, u: 0, h: 10 };

function makeEnabledWorld(ringName = 'amber-arc') {
  const ring = ringSpecFromName(ringName).spec;
  const world = createWorld([ECOLOGY_SIM_FLAG]);
  setRing(world, ring, ORIGIN_POS, [0, 0]);
  return { world, ring };
}

describe('sim/ecology frame-sliced driver (#1222)', () => {
  it('auto-discovers at order 226 strictly after weather-terminator (224)', () => {
    const systems = discoverSystems();
    const eco = systems.find((s) => s.name === 'ecology');
    const term = systems.find((s) => s.name === 'weather-terminator');
    expect(eco).toBeDefined();
    expect(eco?.order).toBe(226);
    if (eco && term) {
      expect(eco.order).toBeGreaterThan(term.order);
    }
  });

  it('stays completely dormant and zero-alloc when ?flags=ecology is absent', () => {
    const ring = ringSpecFromName('amber-arc').spec;
    const world = createWorld();
    setRing(world, ring, ORIGIN_POS, [0, 0]);
    const systems = discoverSystems();
    const consumed = { x: 0, y: 0 };

    expect(ecologySimEnabled(world)).toBe(false);
    for (let i = 0; i < 5; i++) {
      stepWorld(world, systems, input(), consumed);
    }

    expect(getEcologyGrid(world)).toBeNull();
    expect(getEcologyTreeOfLife(world)).toBeNull();
    expect(getLocalEcologySample(world)).toBeNull();
    expect(sampleLocalEcologyAt(world, ORIGIN_POS)).toBeNull();
    expect(getEcologyDriverStatus(world)).toBeNull();
    expect(exportEcologySnapshot(world)).toBeNull();
    expect(queueEcologyDelta(world, 0, 0, 0, 500)).toBe(false);
    expect(queueEcologyDamage(world, 0, 0, 500)).toBe(false);
    expect(importEcologySnapshot(world, new Uint8Array(8))).toBe(false);
  });

  it('produces byte-identical whole-ring state across frame-sliced colsPerTick=3 vs stepEcologyGrid', () => {
    const { world, ring } = makeEnabledWorld('verdant-halo');
    const opts = {
      maxCells: 128,
      warmupSteps: 4,
      colsPerTick: 3,
      stepGameS: 60,
    } as const;
    setEcologySimOptions(world, opts);
    expect(ecologySimEnabled(world)).toBe(true);

    // Build independent reference grid directly from @arcward/worldgen.
    const refCtx = ringContext(ring);
    const refTree = generateTreeOfLife(ring);
    const refGrid = createEcologyGrid(refCtx, refTree, {
      maxCells: opts.maxCells,
      warmupSteps: opts.warmupSteps,
      stepGameS: opts.stepGameS,
    });

    // Initialise grid at t=0.
    stepEcologySim(world);
    const simGrid = getEcologyGrid(world);
    expect(simGrid).not.toBeNull();
    expect(getEcologyTreeOfLife(world)).not.toBeNull();
    if (!simGrid) throw new Error('expected simGrid');
    expect(simGrid.stepIndex).toBe(0);
    expect(encodeEcologyState(simGrid)).toEqual(encodeEcologyState(refGrid));

    const cols = simGrid.layout.cols;
    const ticksPerStep = Math.ceil(cols / opts.colsPerTick);
    expect(ticksPerStep).toBeGreaterThan(1);

    // Advance 3 full ecology steps via sliced ticks and verify intermediate inStep state.
    let sawMidSlice = false;
    for (let step = 1; step <= 3; step++) {
      world.clock.timeS = step * opts.stepGameS;
      for (let t = 0; t < ticksPerStep; t++) {
        stepEcologySim(world);
        const status = getEcologyDriverStatus(world);
        expect(status).not.toBeNull();
        if (status && t < ticksPerStep - 1) {
          expect(status.inStep).toBe(true);
          expect(status.cursorCol).toBeGreaterThan(0);
          expect(status.cursorCol).toBeLessThan(cols);
          sawMidSlice = true;
        }
      }
      stepEcologyGrid(refGrid);
      expect(getEcologyDriverStatus(world)?.inStep).toBe(false);
      expect(simGrid.stepIndex).toBe(step);
      expect(encodeEcologyState(simGrid)).toEqual(encodeEcologyState(refGrid));
    }
    expect(sawMidSlice).toBe(true);
  });

  it('buffers mid-slice deltas and damage without throwing and flushes right after commit', () => {
    const { world } = makeEnabledWorld('amber-arc');
    setEcologySimOptions(world, {
      maxCells: 128,
      warmupSteps: 2,
      colsPerTick: 2,
      stepGameS: 60,
    });
    stepEcologySim(world);

    // Enter a mid-slice state.
    world.clock.timeS = 60;
    stepEcologySim(world);
    const midStatus = getEcologyDriverStatus(world);
    expect(midStatus?.inStep).toBe(true);

    // Queue delta and damage while inStep === true.
    expect(queueEcologyDelta(world, 1, 0, 0, 12_000)).toBe(true);
    expect(queueEcologyDamage(world, 1, 0, 24_000)).toBe(true);
    const queuedStatus = getEcologyDriverStatus(world);
    expect(queuedStatus?.queuedDeltas).toBe(1);
    expect(queuedStatus?.queuedDamages).toBe(1);

    // Invalid inputs throw RangeError cleanly.
    expect(() => queueEcologyDelta(world, 0.5, 0, 0, 100)).toThrow(RangeError);
    expect(() => queueEcologyDelta(world, 0, 0, 999, 100)).toThrow(RangeError);
    expect(() => queueEcologyDamage(world, 0, 0, Number.NaN)).toThrow(RangeError);

    // Complete remaining column slices of the active step.
    const grid = getEcologyGrid(world);
    if (!grid) throw new Error('expected grid');
    let safety = 0;
    while (grid.inStep && safety < 256) {
      stepEcologySim(world);
      safety++;
    }
    expect(grid.inStep).toBe(false);
    expect(grid.stepIndex).toBe(1);
    const postStatus = getEcologyDriverStatus(world);
    expect(postStatus?.queuedDeltas).toBe(0);
    expect(postStatus?.queuedDamages).toBe(0);

    // Flushed damage is applied at cell (1, 0) immediately after commit.
    const cellIdx = 1 * grid.layout.rows + 0;
    expect(grid.damageQ16[cellIdx]).toBe(24_000);
  });

  it('commits mid-slice cleanly on exportEcologySnapshot and round-trips via importEcologySnapshot', () => {
    const { world: worldA } = makeEnabledWorld('amber-arc');
    const opts = {
      maxCells: 128,
      warmupSteps: 2,
      colsPerTick: 2,
      stepGameS: 60,
    } as const;
    setEcologySimOptions(worldA, opts);
    stepEcologySim(worldA);

    // Start a step and pause mid-slice before exporting.
    worldA.clock.timeS = 60;
    stepEcologySim(worldA);
    expect(getEcologyDriverStatus(worldA)?.inStep).toBe(true);

    const bytes = exportEcologySnapshot(worldA);
    expect(bytes).not.toBeNull();
    if (!bytes) throw new Error('expected snapshot bytes');
    expect(getEcologyDriverStatus(worldA)?.inStep).toBe(false);
    expect(getEcologyDriverStatus(worldA)?.stepIndex).toBe(1);

    // Restore into a fresh world on the same ring after its clock has already jumped ahead
    // (e.g. saved session loaded at t = 3600 s) and verify no spurious catch-up steps queue.
    const { world: worldB } = makeEnabledWorld('amber-arc');
    setEcologySimOptions(worldB, opts);
    stepEcologySim(worldB);
    worldB.clock.timeS = 3600;
    expect(importEcologySnapshot(worldB, bytes)).toBe(true);
    expect(getEcologyDriverStatus(worldB)?.stepIndex).toBe(1);
    expect(exportEcologySnapshot(worldB)).toEqual(bytes);
    stepEcologySim(worldB);
    expect(getEcologyDriverStatus(worldB)?.inStep).toBe(false);
    expect(getEcologyDriverStatus(worldB)?.stepIndex).toBe(1);

    // Fail-closed restore on corrupt payload leaves active slice state intact.
    worldB.clock.timeS = 3660;
    stepEcologySim(worldB);
    const beforeCorrupt = getEcologyDriverStatus(worldB);
    expect(beforeCorrupt?.inStep).toBe(true);
    expect(() => importEcologySnapshot(worldB, new Uint8Array([1, 2, 3, 4]))).toThrow();
    const afterCorrupt = getEcologyDriverStatus(worldB);
    expect(afterCorrupt?.inStep).toBe(beforeCorrupt?.inStep);
    expect(afterCorrupt?.cursorCol).toBe(beforeCorrupt?.cursorCol);
  });

  it('resets state cleanly on ring hot-swap and handles non-finite RingPos queries safely', () => {
    const { world } = makeEnabledWorld('amber-arc');
    setEcologySimOptions(world, { maxCells: 96, warmupSteps: 1, colsPerTick: 4 });
    stepEcologySim(world);

    const firstKey = getEcologyDriverStatus(world)?.ringKey;
    const sample = getLocalEcologySample(world);
    expect(firstKey).toBeTruthy();
    expect(sample).not.toBeNull();
    if (!sample) throw new Error('expected sample');
    expect(sample.speciesCount).toBeGreaterThan(0);
    expect(Number.isFinite(sample.totalBiomass)).toBe(true);
    expect(sample.totalBiomass).toBeCloseTo(sample.totalProducer + sample.totalConsumer, 5);

    // Arbitrary query with non-finite coordinates degrades safely without throwing.
    const scratch = createEcologyLocalSample(sample.speciesCount);
    const fallback = sampleLocalEcologyAt(
      world,
      { ts0: Number.NaN, s: Number.POSITIVE_INFINITY, u: Number.NaN, h: 0 },
      scratch,
    );
    expect(fallback).toBe(scratch);
    expect(Number.isFinite(fallback?.totalBiomass)).toBe(true);

    // Hot-swap to a second full ring -> immediate stale-ring guard returns null across all
    // read/export helpers before the next stepEcologySim builds the new ring's grid.
    setRing(world, ringSpecFromName('lapis-reef').spec, ORIGIN_POS, [0, 0]);
    expect(getEcologyGrid(world)).toBeNull();
    expect(getEcologyTreeOfLife(world)).toBeNull();
    expect(getLocalEcologySample(world)).toBeNull();
    expect(sampleLocalEcologyAt(world, ORIGIN_POS)).toBeNull();
    expect(getEcologyDriverStatus(world)).toBeNull();
    expect(exportEcologySnapshot(world)).toBeNull();

    stepEcologySim(world);
    const secondKey = getEcologyDriverStatus(world)?.ringKey;
    expect(secondKey).toBeTruthy();
    expect(secondKey).not.toBe(firstKey);

    // Minimal non-full RingSpec stub clears active grid cleanly (both before & after tick).
    setRing(world, testRing(), ORIGIN_POS, [0, 0]);
    expect(getEcologyGrid(world)).toBeNull();
    expect(exportEcologySnapshot(world)).toBeNull();
    stepEcologySim(world);
    expect(getEcologyGrid(world)).toBeNull();
  });

  it('stays well inside its 0.25 ms per-tick CPU budget while actively stepping slices', {
    retry: 0,
  }, async () => {
    const { world } = makeEnabledWorld('amber-arc');
    setEcologySimOptions(world, {
      maxCells: 1024,
      warmupSteps: 4,
      colsPerTick: 8,
      stepGameS: 60,
    });
    // One-time grid initialisation outside per-tick measurement.
    stepEcologySim(world);
    expect(getEcologyGrid(world)).not.toBeNull();

    const ticks = 64;
    let clock = 60;
    const m = await measureBudget(
      () => {
        for (let i = 0; i < ticks; i++) {
          if (i % 8 === 0) {
            clock += 60;
            world.clock.timeS = clock;
          }
          stepEcologySim(world);
        }
      },
      { rounds: 3, warmups: 1, pauseMs: 5 },
    );
    const perTickMs = m.normalisedMs / ticks;
    console.log(
      `sim ecology sliced tick (1024 cells, 8 cols/tick): ${(perTickMs * 1000).toFixed(1)} us/tick ` +
        `(runner factor ${m.runnerFactor.toFixed(2)})`,
    );
    // Budget 0.25 ms/tick; fails only at 10x (2.5 ms) per AGENTS.md rule 9.
    expect(perTickMs).toBeLessThan(2.5);
  });

  it('resets runtime on flag-disable, guards degenerate RingSpec, and zeroes sparse coordsScratch in sampleLocalEcologyBatch (#1765)', () => {
    const { world, ring } = makeEnabledWorld('amber-arc');
    setEcologySimOptions(world, {
      maxCells: 96,
      warmupSteps: 1,
      colsPerTick: 2,
      stepGameS: 60,
    });
    stepEcologySim(world);
    expect(getEcologyGrid(world)).not.toBeNull();

    // Enter a mid-slice state with queued impulses.
    world.clock.timeS = 60;
    stepEcologySim(world);
    expect(getEcologyDriverStatus(world)?.inStep).toBe(true);
    expect(queueEcologyDelta(world, 0, 0, 0, 5000)).toBe(true);
    expect(queueEcologyDamage(world, 0, 0, 5000)).toBe(true);

    // 1. Disabling ?flags=ecology and ticking resets grid, slice state, clock & queued impulses.
    world.flags = new Set();
    stepEcologySim(world);
    world.flags = new Set([ECOLOGY_SIM_FLAG]);
    // Before next tick, grid must already be cleared (not exposing stale pre-disable state).
    expect(getEcologyGrid(world)).toBeNull();
    expect(getEcologyDriverStatus(world)).toBeNull();

    // Re-enabling at a later clock time must start cleanly without stale queued impulses or catch-up bursts.
    world.clock.timeS = 600;
    stepEcologySim(world);
    const freshStatus = getEcologyDriverStatus(world);
    expect(freshStatus).not.toBeNull();
    expect(freshStatus?.inStep).toBe(false);
    expect(freshStatus?.queuedDeltas).toBe(0);
    expect(freshStatus?.queuedDamages).toBe(0);

    // 2. sampleLocalEcologyBatch zeroes reused coordsScratch slots when positions contains sparse/undefined holes.
    const scratch = new Float32Array([0.75, -0.5, 0.9, 0.8]);
    const sparse = [ORIGIN_POS, undefined as unknown as typeof ORIGIN_POS];
    const batch = sampleLocalEcologyBatch(world, sparse, scratch);
    expect(batch).not.toBeNull();
    expect(scratch[2]).toBe(0);
    expect(scratch[3]).toBe(0);

    // 3. Degenerate RingSpec (circumferenceM <= 0 or widthM <= 0) returns null cleanly without throwing.
    world.ring = { ...ring, circumferenceM: 0 };
    expect(() => stepEcologySim(world)).not.toThrow();
    expect(getEcologyGrid(world)).toBeNull();
    world.ring = { ...ring, widthM: Number.NaN };
    expect(() => stepEcologySim(world)).not.toThrow();
    expect(getEcologyGrid(world)).toBeNull();
  });

  it('preserves sub-tile precision at massive ts0, sanitizes WASM bounds/negative slices, and passes 64-trial fuzz', () => {
    function makePrng(seed: number): () => number {
      let state = seed >>> 0;
      return () => {
        state = (state + 0x6d2b79f5) >>> 0;
        let t = Math.imul(state ^ (state >>> 15), 1 | state);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
      };
    }

    // 1. Massive ts0=1e307 must wrap modulo tilesPerRing without overflowing to NaN or wrong bin.
    const { world: greatW, ring: greatRing } = makeEnabledWorld('amber-arc');
    stepEcologySim(greatW);
    const tiles = greatRing.circumferenceM / TILE_BASE_M;
    const hugeTs0 = 1e307;
    const wrappedTs0 = floorMod(hugeTs0, tiles);
    const sampleHuge = sampleLocalEcologyAt(greatW, { ts0: hugeTs0, s: 12.5, u: 0, h: 0 });
    const sampleWrap = sampleLocalEcologyAt(greatW, { ts0: wrappedTs0, s: 12.5, u: 0, h: 0 });
    expect(sampleHuge).not.toBeNull();
    expect(sampleWrap).not.toBeNull();
    expect(Number.isFinite(sampleHuge?.totalProducer ?? Number.NaN)).toBe(true);
    expect(sampleHuge?.totalProducer).toBeCloseTo(sampleWrap?.totalProducer ?? -1, 5);
    expect(sampleHuge?.totalConsumer).toBeCloseTo(sampleWrap?.totalConsumer ?? -1, 5);

    // Non-finite query coordinate fields stay finite (never NaN).
    const nanSample = sampleLocalEcologyAt(greatW, {
      ts0: Number.NaN,
      s: Number.POSITIVE_INFINITY,
      u: Number.NEGATIVE_INFINITY,
      h: Number.NaN,
    });
    expect(nanSample).not.toBeNull();
    expect(Number.isFinite(nanSample?.totalProducer ?? Number.NaN)).toBe(true);
    expect(Number.isFinite(nanSample?.damage ?? Number.NaN)).toBe(true);

    // 2. Degenerate createBatchSampleSummaryOutput dimensions do not throw RangeError.
    const badOut = createBatchSampleSummaryOutput(Number.NaN, -5);
    expect(badOut.totalProducer.length).toBeGreaterThan(0);

    // 3. sampleAndSummarizeBatch handles NaN/Inf coords + oversized nQueries with strict TS parity.
    const gridWasm = getEcologyGrid(greatW);
    if (!gridWasm) throw new Error('expected ecology grid');
    const coords = new Float32Array([Number.NaN, 2.5, Number.POSITIVE_INFINITY, -3.0]);
    const wasmOut = createBatchSampleSummaryOutput(2, gridWasm.layout.speciesCount);
    const tsOut = createBatchSampleSummaryOutput(2, gridWasm.layout.speciesCount);
    sampleAndSummarizeBatch(gridWasm, coords, 999, wasmOut);
    sampleAndSummarizeBatchTs(gridWasm, coords, 999, tsOut);
    for (let i = 0; i < 2; i++) {
      expect(Number.isFinite(wasmOut.totalProducer[i])).toBe(true);
      expect(Number.isFinite(wasmOut.damage[i])).toBe(true);
      expect(wasmOut.totalProducer[i]).toBeCloseTo(tsOut.totalProducer[i] ?? -1, 5);
      expect(wasmOut.totalConsumer[i]).toBeCloseTo(tsOut.totalConsumer[i] ?? -1, 5);
      expect(wasmOut.damage[i]).toBeCloseTo(tsOut.damage[i] ?? -1, 5);
    }

    // 4. stepDispersalAndMetrics wraps negative startCol and clamps sliceCols > cols with TS parity.
    const ctx = ringContext(greatRing);
    const tol = generateTreeOfLife(greatRing);
    const gA = createEcologyGrid(ctx, tol);
    const gB = createEcologyGrid(ctx, tol);
    const stepParams = {
      startCol: -3,
      sliceCols: gA.layout.cols + 50,
      prodBoostQ16: 4000,
      mortDecayQ16: 2000,
      dispersalQ16: 1500,
      recoveryQ16: 1000,
    };
    const mWasm = stepDispersalAndMetrics(gA, stepParams);
    const mTs = stepDispersalAndMetricsTs(gB, stepParams);
    expect(mWasm.sumProducerQ16).toBe(mTs.sumProducerQ16);
    expect(mWasm.sumConsumerQ16).toBe(mTs.sumConsumerQ16);
    expect(mWasm.sumDamageQ16).toBe(mTs.sumDamageQ16);
    expect(gA.next).toEqual(gB.next);
    expect(gA.damageQ16).toEqual(gB.damageQ16);

    // 5. Strict validation on invalid queue inputs + 64-trial deterministic fuzz with malformed positions & huge dtS.
    expect(() => queueEcologyDelta(greatW, Number.NaN, 0, 0, 1)).toThrow(RangeError);
    expect(() => queueEcologyDamage(greatW, Number.NaN, 0, 1)).toThrow(RangeError);
    expect(() => queueEcologyDelta(greatW, 0, 0, 9999, 1)).toThrow(RangeError);
    const nextRand = makePrng(0xec001234);
    for (let trial = 0; trial < 64; trial++) {
      const r0 = nextRand();
      const pos = {
        ts0: r0 < 0.25 ? 1e307 : r0 < 0.35 ? Number.NaN : (nextRand() - 0.5) * 1e6,
        s: r0 < 0.2 ? Number.POSITIVE_INFINITY : (nextRand() - 0.5) * 200,
        u: r0 < 0.2 ? -1e308 : (nextRand() - 0.5) * greatRing.widthM * 2,
        h: nextRand() * 100,
      };
      greatW.view.pos.ts0 = pos.ts0;
      greatW.view.pos.s = pos.s;
      greatW.view.pos.u = pos.u;
      greatW.view.pos.h = pos.h;
      const dtS = trial % 7 === 0 ? 1e308 : trial % 5 === 0 ? Number.NaN : nextRand() * 10;
      const col = Math.floor(nextRand() * 100_000) - 50_000;
      const row = Math.floor(nextRand() * 100) - 50;
      const slot = Math.floor(nextRand() * gridWasm.layout.speciesCount);
      queueEcologyDelta(greatW, col, row, slot, Math.round((nextRand() - 0.5) * 5000));
      queueEcologyDamage(greatW, col, row, Math.round(nextRand() * 5000));
      greatW.clock.timeS += Number.isFinite(dtS) ? Math.min(dtS, 60) : 1;
      stepEcologySim(greatW);
      const queried = sampleLocalEcologyAt(greatW, pos);
      expect(queried).not.toBeNull();
      expect(Number.isFinite(queried?.totalProducer ?? Number.NaN)).toBe(true);
      const local = getLocalEcologySample(greatW);
      if (local) {
        expect(Number.isFinite(local.totalProducer)).toBe(true);
        expect(Number.isFinite(local.totalConsumer)).toBe(true);
        expect(Number.isFinite(local.damage)).toBe(true);
      }
      const status = getEcologyDriverStatus(greatW);
      expect(status).not.toBeNull();
      expect(Number.isFinite(status?.stepIndex ?? Number.NaN)).toBe(true);
    }
  });

  it("enforces defaulted O'Neill Option B glass-bay & vacuum/wrecked zero-biomass honesty in scalar and batch sampling", () => {
    const base = ringSpecFromName('island-three-ecology', { ringClass: 'bishop' }).spec;
    const oneillDefaulted = {
      ...base,
      ends: 'caps' as const,
      bands: undefined,
      circumferenceM: 20_480,
      radiusM: 3_259,
      widthM: 32_000,
      gravityG: 1.0,
      condition: 'weathered' as const,
      generator: 'oneill-banded-v1' as const,
    };
    expect(resolveEcologyOptionBBandPairs(base)).toBe(0);
    expect(resolveEcologyOptionBBandPairs({ ...oneillDefaulted, bands: 1 })).toBe(0);
    expect(resolveEcologyOptionBBandPairs({ ...oneillDefaulted, bands: 6 })).toBe(3);
    expect(resolveEcologyOptionBBandPairs({ ...oneillDefaulted, bands: 3 })).toBe(3);
    expect(resolveEcologyOptionBBandPairs(oneillDefaulted)).toBe(3);
    expect(resolveEcologyOptionBBandPairs({ ...oneillDefaulted, bands: Number.NaN })).toBe(3);

    const glassAbsS = oneillDefaulted.circumferenceM * (0.72 / 3);
    const glassPos = { ts0: Math.floor(glassAbsS / 64), s: glassAbsS % 64, u: 0, h: 10 };
    const seamGlassAbsS = oneillDefaulted.circumferenceM * (0.48 / 3);
    const seamGlassPos = {
      ts0: Math.floor(seamGlassAbsS / 64),
      s: seamGlassAbsS % 64,
      u: 0,
      h: 10,
    };
    const landAbsS = oneillDefaulted.circumferenceM * (0.25 / 3);
    const landPos = { ts0: Math.floor(landAbsS / 64), s: landAbsS % 64, u: 0, h: 10 };
    const tiles = oneillDefaulted.circumferenceM / TILE_BASE_M;
    const hugeTs0GlassPos = { ts0: tiles * 1e12 + glassPos.ts0, s: glassPos.s, u: 0, h: 10 };

    expect(isEcologyPosInOptionBWindow(oneillDefaulted, glassPos)).toBe(true);
    expect(isEcologyPosInOptionBWindow(oneillDefaulted, seamGlassPos)).toBe(true);
    expect(isEcologyPosInOptionBWindow(oneillDefaulted, hugeTs0GlassPos)).toBe(true);
    expect(isEcologyPosInOptionBWindow(oneillDefaulted, landPos)).toBe(false);
    expect(
      isEcologyPosInOptionBWindow(oneillDefaulted, { ts0: Number.NaN, s: 0, u: 0, h: 0 }),
    ).toBe(false);

    const wOneill = createWorld([ECOLOGY_SIM_FLAG]);
    setRing(wOneill, oneillDefaulted, glassPos, [0, 0]);
    setEcologySimOptions(wOneill, { maxCells: 128, warmupSteps: 2, colsPerTick: 16 });
    stepEcologySim(wOneill);

    // Local view over Option B glass bay must report exact 0 biomass & null dominant species.
    const glassLocal = getLocalEcologySample(wOneill);
    expect(glassLocal).not.toBeNull();
    expect(glassLocal?.totalProducer).toBe(0);
    expect(glassLocal?.totalConsumer).toBe(0);
    expect(glassLocal?.totalBiomass).toBe(0);
    expect(glassLocal?.dominantSpeciesId).toBeNull();
    expect(glassLocal?.dominantRole).toBeNull();
    expect(glassLocal?.dominantDensity).toBe(0);

    // Scalar sampling on seam glass vs Land Strip, plus stale trailing density cleanup.
    const grid = getEcologyGrid(wOneill);
    if (!grid) throw new Error('expected grid');
    const oversizedOut = createEcologyLocalSample(grid.layout.speciesCount + 4);
    oversizedOut.densities.fill(0.99);
    sampleLocalEcologyAt(wOneill, landPos, oversizedOut);
    expect(oversizedOut.densities[grid.layout.speciesCount]).toBe(0);
    expect(oversizedOut.densities[grid.layout.speciesCount + 3]).toBe(0);
    const seamSample = sampleLocalEcologyAt(wOneill, seamGlassPos);
    expect(seamSample?.totalBiomass).toBe(0);
    expect(seamSample?.dominantSpeciesId).toBeNull();

    // Batch sampling zeroes Option B glass probes while matching Land Strip probes.
    const probes = [landPos, glassPos, seamGlassPos, hugeTs0GlassPos];
    const batch = sampleLocalEcologyBatch(wOneill, probes);
    expect(batch).not.toBeNull();
    if (!batch) throw new Error('expected batch');
    for (const idx of [1, 2, 3]) {
      expect(batch.totalProducer[idx]).toBe(0);
      expect(batch.totalConsumer[idx]).toBe(0);
      expect(batch.dominantDensity[idx]).toBe(0);
      expect(batch.dominantSlot[idx]).toBe(-1);
      for (let sp = 0; sp < grid.layout.speciesCount; sp++) {
        expect(batch.densities[idx * grid.layout.speciesCount + sp]).toBe(0);
      }
    }

    // Airless vacuum ring and wrecked hulk report exact 0 surface biomass in scalar & batch.
    const vacuumRing = { ...base, atmosphere: { ...base.atmosphere, density: 0 } };
    const wreckedRing = { ...base, condition: 'wrecked' as const };
    expect(isEcologyRingSterile(base)).toBe(false);
    expect(isEcologyRingSterile(vacuumRing)).toBe(true);
    expect(isEcologyRingSterile(wreckedRing)).toBe(true);

    for (const sterileSpec of [vacuumRing, wreckedRing]) {
      const wSterile = createWorld([ECOLOGY_SIM_FLAG]);
      setRing(wSterile, sterileSpec, ORIGIN_POS, [0, 0]);
      setEcologySimOptions(wSterile, { maxCells: 96, warmupSteps: 1, colsPerTick: 16 });
      stepEcologySim(wSterile);
      const s = getLocalEcologySample(wSterile);
      expect(s?.totalBiomass).toBe(0);
      expect(s?.dominantSpeciesId).toBeNull();
      const sb = sampleLocalEcologyBatch(wSterile, [ORIGIN_POS, landPos]);
      expect(sb?.totalProducer[0]).toBe(0);
      expect(sb?.totalConsumer[0]).toBe(0);
      expect(sb?.dominantSlot[0]).toBe(-1);
      expect(sb?.totalProducer[1]).toBe(0);
      expect(sb?.dominantSlot[1]).toBe(-1);
    }
  });

  it('computes deterministic seed migration bias, biomass/damage gradients, and biome microclimate fields', () => {
    const baseSpec = ringSpecFromName('amber-arc').spec;
    const ringA = { ...baseSpec, seed: 0x71001n };
    const ringB = { ...baseSpec, seed: 0x9e377n };
    const wA = createWorld([ECOLOGY_SIM_FLAG]);
    const wB = createWorld([ECOLOGY_SIM_FLAG]);
    setRing(wA, ringA, { ts0: 0, s: 0, u: 0, h: 0 }, [0, 0]);
    setRing(wB, ringB, { ts0: 0, s: 0, u: 0, h: 0 }, [0, 0]);
    stepEcologySim(wA);
    stepEcologySim(wB);

    const gridA = getEcologyGrid(wA);
    const gridB = getEcologyGrid(wB);
    expect(gridA).not.toBeNull();
    expect(gridB).not.toBeNull();
    if (!gridA || !gridB) return;

    const sA = getLocalEcologySample(wA);
    const sB = getLocalEcologySample(wB);
    expect(sA).not.toBeNull();
    expect(sB).not.toBeNull();
    if (!sA || !sB) return;

    expect(Number.isFinite(sA.biomeTempC)).toBe(true);
    expect(sA.biomeWetness >= 0 && sA.biomeWetness <= 1).toBe(true);
    expect(Math.abs(sA.seedMigrationBiasRad)).toBeLessThanOrEqual(0.55);
    expect(Math.abs(sB.seedMigrationBiasRad)).toBeLessThanOrEqual(0.55);
    expect(sA.seedMigrationBiasRad).not.toBeCloseTo(sB.seedMigrationBiasRad, 4);

    // Damage the spinward neighbor (+1 col) and verify migrationGradS steers west (-s) away from damage.
    const { cols, rows } = gridA.layout;
    const midRow = Math.floor(rows / 2);
    const westCol = floorMod(0 - 1, cols);
    const eastCol = floorMod(0 + 1, cols);
    queueEcologyDelta(wA, westCol, midRow, 0, 12_000);
    queueEcologyDamage(wA, eastCol, midRow, 55_000);
    stepEcologySim(wA);

    const afterGrad = sampleLocalEcologyAt(wA, { ts0: 0, s: 0, u: 0, h: 0 });
    expect(afterGrad).not.toBeNull();
    expect(afterGrad?.migrationGradS ?? 0).toBeLessThan(0);
    expect(Math.abs(afterGrad?.migrationGradU ?? 0)).toBeLessThanOrEqual(1);
  });

  it('preserves 0-ULP stationary/moving parity and immediately invalidates localSample cache across mutations', () => {
    const { world, ring } = makeEnabledWorld('amber-arc');
    setEcologySimOptions(world, { maxCells: 256, warmupSteps: 2, colsPerTick: 8, stepGameS: 60 });
    stepEcologySim(world);

    const grid = getEcologyGrid(world);
    expect(grid).not.toBeNull();
    if (!grid) return;

    // 1. Stationary ticks: cached getLocalEcologySample() matches uncached sampleLocalEcologyAt() bit-for-bit.
    for (let t = 0; t < 4; t++) {
      world.clock.timeS += 1 / 60;
      stepEcologySim(world);
    }
    const stationaryCached = getLocalEcologySample(world);
    const stationaryDirect = sampleLocalEcologyAt(world, world.view.pos);
    expect(stationaryCached).not.toBeNull();
    expect(stationaryDirect).not.toBeNull();
    if (!stationaryCached || !stationaryDirect) return;
    expect(Object.is(stationaryCached.totalBiomass, stationaryDirect.totalBiomass)).toBe(true);
    expect(Object.is(stationaryCached.migrationGradS, stationaryDirect.migrationGradS)).toBe(true);
    expect(Object.is(stationaryCached.migrationGradU, stationaryDirect.migrationGradU)).toBe(true);
    expect(
      Object.is(stationaryCached.seedMigrationBiasRad, stationaryDirect.seedMigrationBiasRad),
    ).toBe(true);
    expect(Array.from(stationaryCached.densities)).toEqual(Array.from(stationaryDirect.densities));

    // 2. Immediate queueEcologyDelta & queueEcologyDamage at step boundary invalidate pose cache.
    const { cols, rows } = grid.layout;
    const sNorm = floorMod(
      world.view.pos.ts0 * TILE_BASE_M + world.view.pos.s,
      ring.circumferenceM,
    );
    const col = Math.min(cols - 1, Math.floor((sNorm / ring.circumferenceM) * cols));
    const row = Math.floor(rows * 0.5);
    const snap = exportEcologySnapshot(world);
    expect(snap).not.toBeNull();
    if (!snap) return;

    const beforeDelta = stationaryCached.totalProducer;
    expect(queueEcologyDelta(world, col, row, 0, 20_000)).toBe(true);
    stepEcologySim(world);
    const afterDelta = getLocalEcologySample(world);
    expect(afterDelta).not.toBeNull();
    expect(afterDelta?.totalProducer).toBeGreaterThan(beforeDelta);

    expect(queueEcologyDamage(world, col, row, 50_000)).toBe(true);
    stepEcologySim(world);
    const afterDamage = getLocalEcologySample(world);
    expect(afterDamage).not.toBeNull();
    expect(afterDamage?.damage ?? 0).toBeGreaterThan(0.5);

    // 3. Moving view pose & snapshot import invalidate/refresh localSample with 0-ULP accuracy.
    const origS = world.view.pos.s;
    world.view.pos.s += 9.5;
    stepEcologySim(world);
    const movedCached = getLocalEcologySample(world);
    const movedDirect = sampleLocalEcologyAt(world, world.view.pos);
    expect(movedCached).not.toBeNull();
    expect(movedDirect).not.toBeNull();
    expect(Object.is(movedCached?.totalBiomass, movedDirect?.totalBiomass)).toBe(true);

    world.view.pos.s = origS;
    expect(importEcologySnapshot(world, snap)).toBe(true);
    const restored = getLocalEcologySample(world);
    expect(Object.is(restored?.totalProducer, beforeDelta)).toBe(true);
    expect(Object.is(restored?.damage, stationaryDirect.damage)).toBe(true);

    // 4. Commit step invalidates cache and refreshes localSample at new stepIndex.
    const prevStep = grid.stepIndex;
    world.clock.timeS += 60;
    const neededTicks = Math.ceil(cols / 8) + 1;
    for (let i = 0; i < neededTicks; i++) {
      stepEcologySim(world);
    }
    expect(grid.stepIndex).toBe(prevStep + 1);
    const afterCommit = getLocalEcologySample(world);
    const afterCommitDirect = sampleLocalEcologyAt(world, world.view.pos);
    expect(afterCommit?.stepIndex).toBe(grid.stepIndex);
    expect(Object.is(afterCommit?.totalBiomass, afterCommitDirect?.totalBiomass)).toBe(true);
  });
});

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
  markSimEcologyGridDirty,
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
      { rounds: 3, warmups: 1 },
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

  it('guards nullish world/options/buffers, wraps extreme ts0 without overflow, and prevents WASM NaN traps & negative startCol drift', () => {
    const nullWorld = null as unknown as ReturnType<typeof createWorld>;
    expect(ecologySimEnabled(nullWorld)).toBe(false);
    expect(() => setEcologySimOptions(nullWorld, null as never)).not.toThrow();
    expect(queueEcologyDelta(nullWorld, 0, 0, 0, 10)).toBe(false);
    expect(queueEcologyDamage(nullWorld, 0, 0, 10)).toBe(false);
    expect(() => stepEcologySim(nullWorld)).not.toThrow();
    expect(getEcologyGrid(nullWorld)).toBeNull();
    expect(getEcologyTreeOfLife(nullWorld)).toBeNull();
    expect(getLocalEcologySample(nullWorld)).toBeNull();
    expect(sampleLocalEcologyAt(nullWorld, ORIGIN_POS)).toBeNull();
    expect(sampleLocalEcologyBatch(nullWorld, [ORIGIN_POS])).toBeNull();
    expect(getEcologyDriverStatus(nullWorld)).toBeNull();
    expect(exportEcologySnapshot(nullWorld)).toBeNull();
    expect(importEcologySnapshot(nullWorld, new Uint8Array(4))).toBe(false);
    expect(() => markSimEcologyGridDirty(null as never)).not.toThrow();

    // Non-finite dimensions in createBatchSampleSummaryOutput fall back safely to length 1.
    const safeAlloc = createBatchSampleSummaryOutput(Number.NaN, Number.POSITIVE_INFINITY);
    expect(safeAlloc.densities.length).toBe(1);
    expect(safeAlloc.totalProducer.length).toBe(1);

    const { world, ring } = makeEnabledWorld('amber-arc');
    setEcologySimOptions(world, null as never);
    setEcologySimOptions(world, { maxCells: 96, warmupSteps: 1, colsPerTick: 4, stepGameS: 60 });
    stepEcologySim(world);
    const grid = getEcologyGrid(world);
    if (!grid) throw new Error('expected active ecology grid');

    // Extreme finite pos.ts0 (1e307) overflows ts0 * TILE_BASE_M to Infinity if unguarded;
    // component-wise modulo wrapping preserves non-zero sNorm cleanly.
    const tiles = ring.circumferenceM / 64;
    const hugeTs0 = Math.floor(1e307 / tiles) * tiles + tiles * 0.5;
    const coords = new Float32Array(2);
    const batch = sampleLocalEcologyBatch(
      world,
      [{ ts0: hugeTs0, s: 12, u: 0, h: 0 }],
      coords,
      // Intentionally undersized batchOut triggers safe reallocation instead of RangeError.
      createBatchSampleSummaryOutput(0, 0),
    );
    expect(batch).not.toBeNull();
    expect(coords[0]).toBeGreaterThan(0);
    expect(coords[0]).toBeLessThan(1);
    expect(sampleLocalEcologyBatch(world, null as never)).toBeNull();
    expect(sampleLocalEcologyAt(world, null as never)).not.toBeNull();

    // NaN / Infinity batch coordinates must not trap WASM or poison output summaries.
    const badCoords = new Float32Array([
      Number.NaN,
      Number.POSITIVE_INFINITY,
      0.25,
      Number.NEGATIVE_INFINITY,
    ]);
    const outWasm = createBatchSampleSummaryOutput(2, grid.layout.speciesCount);
    const outTs = createBatchSampleSummaryOutput(2, grid.layout.speciesCount);
    sampleAndSummarizeBatch(grid, badCoords, 2, outWasm);
    sampleAndSummarizeBatchTs(grid, badCoords, 2, outTs);
    expect(outWasm.densities).toEqual(outTs.densities);
    for (let i = 0; i < outWasm.densities.length; i++) {
      expect(Number.isFinite(outWasm.densities[i])).toBe(true);
    }
    expect(Number.isFinite(outWasm.totalProducer[0])).toBe(true);
    expect(Number.isFinite(outWasm.totalConsumer[0])).toBe(true);
    expect(Number.isFinite(outWasm.damage[0])).toBe(true);

    // Negative startCol wraps identically in both TS and WASM dispersal kernels.
    const gWasm = createEcologyGrid(ringContext(ring), generateTreeOfLife(ring), {
      maxCells: 96,
      warmupSteps: 1,
    });
    const gTs = createEcologyGrid(ringContext(ring), generateTreeOfLife(ring), {
      maxCells: 96,
      warmupSteps: 1,
    });
    const negParams = {
      startCol: -2,
      sliceCols: 4,
      prodBoostQ16: 65536,
      mortDecayQ16: 2621,
      dispersalQ16: 8192,
      recoveryQ16: 320,
    };
    const mWasm = stepDispersalAndMetrics(gWasm, negParams);
    const mTs = stepDispersalAndMetricsTs(gTs, negParams);
    expect(mWasm.sumProducerQ16).toBe(mTs.sumProducerQ16);
    expect(mWasm.sumConsumerQ16).toBe(mTs.sumConsumerQ16);
    expect(mWasm.sumDamageQ16).toBe(mTs.sumDamageQ16);
    expect(gWasm.next).toEqual(gTs.next);
    expect(stepDispersalAndMetrics(null as never, negParams).usedWasm).toBe(false);
    expect(stepDispersalAndMetrics(gWasm, null as never).usedWasm).toBe(false);
  });
});

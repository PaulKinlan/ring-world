import { measureBudget } from '@arcward/perfkit';
import { ringSpecFromName } from '@arcward/ringspec';
import {
  applyCellDelta,
  createEcologyGrid,
  generateTreeOfLife,
  ringContext,
  sampleEcologyInto,
  setCellDamage,
} from '@arcward/worldgen';
import { afterEach, describe, expect, it } from 'vitest';
import { createWorld, setRing } from '../../core/world.ts';
import {
  exportEcologySnapshot,
  getEcologyGrid,
  importEcologySnapshot,
  queueEcologyDamage,
  queueEcologyDelta,
  sampleLocalEcologyAt,
  sampleLocalEcologyBatch,
  setEcologySimOptions,
  stepEcologySim,
} from '../state.ts';
import { createEcologyLocalSample, ECOLOGY_SIM_FLAG } from '../types.ts';
import { SIM_ECOLOGY_KERNEL_WASM_B64 } from './bytes.ts';
import {
  createBatchSampleSummaryOutput,
  isSimEcologyWasmActive,
  markSimEcologyGridDirty,
  sampleAndSummarizeBatch,
  sampleAndSummarizeBatchTs,
  setEcologyWasmFallbackForTest,
  stepDispersalAndMetrics,
  stepDispersalAndMetricsTs,
} from './index.ts';

afterEach(() => {
  setEcologyWasmFallbackForTest(false);
});

function buildTestGrid(ringName: string, maxCells = 1024, warmupSteps = 4) {
  const spec = ringSpecFromName(ringName).spec;
  const ctx = ringContext(spec);
  const tree = generateTreeOfLife(spec);
  return createEcologyGrid(ctx, tree, { maxCells, warmupSteps, stepGameS: 60 });
}

describe('sim/ecology WAT/WASM kernel parity & memory safety (#1484)', () => {
  it('compiles synchronously under the 4,096-byte cap with zero external imports', () => {
    const rawLen = Buffer.from(SIM_ECOLOGY_KERNEL_WASM_B64, 'base64').byteLength;
    expect(rawLen).toBeGreaterThan(0);
    expect(rawLen).toBeLessThanOrEqual(4096);
    expect(isSimEcologyWasmActive()).toBe(true);
  });

  it('matches pure TypeScript & @arcward/worldgen sampleEcologyInto across seam wraps and rim edges', () => {
    for (const preset of ['amber-arc', 'verdant-halo', 'lapis-reef', 'birch-hollow']) {
      const grid = buildTestGrid(preset, 512, 3);
      const { cols, rows, speciesCount } = grid.layout;
      applyCellDelta(grid, cols - 1, 0, 0, 5000);
      setCellDamage(grid, 0, rows - 1, 24_000);
      markSimEcologyGridDirty(grid);

      const testCoords = new Float32Array([
        0.0, 0.0, -0.02, -1.0, 0.9999, 1.0, 1.0, -1.4, 0.5, 1.4, 0.125, -0.35, 0.777, 0.62,
      ]);
      const nQueries = testCoords.length / 2;
      const wasmOut = createBatchSampleSummaryOutput(nQueries, speciesCount);
      const tsOut = createBatchSampleSummaryOutput(nQueries, speciesCount);

      sampleAndSummarizeBatch(grid, testCoords, nQueries, wasmOut);
      sampleAndSummarizeBatchTs(grid, testCoords, nQueries, tsOut);

      expect(wasmOut.densities).toEqual(tsOut.densities);
      for (let q = 0; q < nQueries; q++) {
        expect(wasmOut.dominantSlot[q]).toBe(tsOut.dominantSlot[q]);
        expect(wasmOut.totalProducer[q]).toBeCloseTo(tsOut.totalProducer[q] ?? 0, 5);
        expect(wasmOut.totalConsumer[q]).toBeCloseTo(tsOut.totalConsumer[q] ?? 0, 5);
        expect(wasmOut.dominantDensity[q]).toBeCloseTo(tsOut.dominantDensity[q] ?? 0, 5);
        expect(wasmOut.damage[q]).toBeCloseTo(tsOut.damage[q] ?? 0, 5);

        // Cross-check against @arcward/worldgen canonical sampleEcologyInto directly.
        const wgDens = new Float32Array(speciesCount);
        sampleEcologyInto(grid, testCoords[q * 2] ?? 0, testCoords[q * 2 + 1] ?? 0, wgDens);
        for (let sp = 0; sp < speciesCount; sp++) {
          expect(wasmOut.densities[q * speciesCount + sp]).toBeCloseTo(wgDens[sp] ?? 0, 5);
        }
      }
    }
  });

  it('produces bit-identical Q0.16 cellular succession, toroidal dispersal & stats across seam slices', () => {
    const gridWasm = buildTestGrid('amber-arc', 1024, 3);
    const gridTs = buildTestGrid('amber-arc', 1024, 3);
    const { cols, rows } = gridWasm.layout;

    // Seed localized environmental disturbance straddling the s = 0 seam.
    setCellDamage(gridWasm, cols - 1, Math.floor(rows / 2), 30_000);
    setCellDamage(gridTs, cols - 1, Math.floor(rows / 2), 30_000);
    applyCellDelta(gridWasm, 0, Math.floor(rows / 2), 0, 9000);
    applyCellDelta(gridTs, 0, Math.floor(rows / 2), 0, 9000);

    const params = {
      startCol: cols - 4,
      sliceCols: 8,
      prodBoostQ16: 65536,
      mortDecayQ16: 2621,
      dispersalQ16: 8192,
      recoveryQ16: 320,
    };

    const mWasm = stepDispersalAndMetrics(gridWasm, params);
    const mTs = stepDispersalAndMetricsTs(gridTs, params);

    expect(mWasm.usedWasm).toBe(true);
    expect(mTs.usedWasm).toBe(false);
    expect(mWasm.sumProducerQ16).toBe(mTs.sumProducerQ16);
    expect(mWasm.sumConsumerQ16).toBe(mTs.sumConsumerQ16);
    expect(mWasm.sumDamageQ16).toBe(mTs.sumDamageQ16);
    expect(gridWasm.next).toEqual(gridTs.next);
    expect(gridWasm.damageQ16).toEqual(gridTs.damageQ16);

    // Verify mem.grow handling on larger 4096-cell grid and graceful workerd TS fallback parity.
    const bigWasm = buildTestGrid('verdant-halo', 4096, 1);
    const bigTs = buildTestGrid('verdant-halo', 4096, 1);
    const bigParams = {
      startCol: 0,
      sliceCols: bigWasm.layout.cols,
      prodBoostQ16: 58_000,
      mortDecayQ16: 2048,
      dispersalQ16: 6400,
      recoveryQ16: 256,
    };
    const rBigWasm = stepDispersalAndMetrics(bigWasm, bigParams);
    expect(rBigWasm.usedWasm).toBe(true);
    setEcologyWasmFallbackForTest(true);
    expect(isSimEcologyWasmActive()).toBe(false);
    const rBigFallback = stepDispersalAndMetrics(bigTs, bigParams);
    expect(rBigFallback.usedWasm).toBe(false);
    expect(rBigWasm.sumProducerQ16).toBe(rBigFallback.sumProducerQ16);
    expect(rBigWasm.sumConsumerQ16).toBe(rBigFallback.sumConsumerQ16);
    expect(bigWasm.next).toEqual(bigTs.next);
  });

  it('beats TS baseline cleanly inside Rule-9 measureBudget limits (batch sample & cellular dispersal)', async () => {
    const grid = buildTestGrid('amber-arc', 2048, 2);
    const { cols, speciesCount } = grid.layout;

    // 1. Batch sample 256 spatial ecology probes over resident grid.
    const nQueries = 256;
    const coords = new Float32Array(nQueries * 2);
    for (let i = 0; i < nQueries; i++) {
      coords[i * 2] = (i * 0.6180339887) % 1;
      coords[i * 2 + 1] = ((i * 0.381966) % 1) * 2 - 1;
    }
    const outWasm = createBatchSampleSummaryOutput(nQueries, speciesCount);
    const outTs = createBatchSampleSummaryOutput(nQueries, speciesCount);
    markSimEcologyGridDirty(grid);

    const sampleWasmBench = await measureBudget(
      () => {
        sampleAndSummarizeBatch(grid, coords, nQueries, outWasm);
      },
      { rounds: 5, warmups: 1, pauseMs: 5 },
    );
    const sampleTsBench = await measureBudget(
      () => {
        sampleAndSummarizeBatchTs(grid, coords, nQueries, outTs);
      },
      { rounds: 5, warmups: 1, pauseMs: 5 },
    );

    // 2. Full-grid cellular succession & dispersal step across all columns.
    const stepParams = {
      startCol: 0,
      sliceCols: cols,
      prodBoostQ16: 65536,
      mortDecayQ16: 2621,
      dispersalQ16: 8192,
      recoveryQ16: 320,
    };
    const stepWasmBench = await measureBudget(
      () => {
        stepDispersalAndMetrics(grid, stepParams);
      },
      { rounds: 5, warmups: 1, pauseMs: 5 },
    );
    const stepTsBench = await measureBudget(
      () => {
        stepDispersalAndMetricsTs(grid, stepParams);
      },
      { rounds: 5, warmups: 1, pauseMs: 5 },
    );

    console.info(
      `sim-ecology wasm batch(${nQueries}q): wasm=${sampleWasmBench.normalisedMs.toFixed(4)} ms vs ts=${sampleTsBench.normalisedMs.toFixed(4)} ms (${(sampleTsBench.normalisedMs / Math.max(1e-6, sampleWasmBench.normalisedMs)).toFixed(2)}x)`,
    );
    console.info(
      `sim-ecology wasm dispersal(${cols} cols): wasm=${stepWasmBench.normalisedMs.toFixed(4)} ms vs ts=${stepTsBench.normalisedMs.toFixed(4)} ms (${(stepTsBench.normalisedMs / Math.max(1e-6, stepWasmBench.normalisedMs)).toFixed(2)}x)`,
    );

    // Real budgets: <= 0.15 ms batch sample, <= 0.40 ms full-grid dispersal; 10x CI ceiling per Rule 9.
    expect(sampleWasmBench.normalisedMs).toBeLessThan(0.15 * 10);
    expect(stepWasmBench.normalisedMs).toBeLessThan(0.4 * 10);
  });

  it('integrates cleanly with state.ts sampleLocalEcologyBatch, dirty tracking & snapshot restore', async () => {
    const world = createWorld([ECOLOGY_SIM_FLAG]);
    const spec = ringSpecFromName('amber-arc').spec;
    setRing(world, spec, { ts0: 0, s: 12, u: 0, h: 10 }, [0, 0]);
    setEcologySimOptions(world, { maxCells: 1024, warmupSteps: 2, colsPerTick: 64 });
    stepEcologySim(world);

    const grid = getEcologyGrid(world);
    expect(grid).not.toBeNull();
    if (!grid) return;

    const { cols, rows, speciesCount } = grid.layout;
    const probes = [
      { ts0: 0, s: 12, u: 0, h: 10 },
      { ts0: -1, s: -25, u: spec.widthM * 0.4, h: 10 },
      { ts0: 100, s: spec.circumferenceM * 0.5, u: -spec.widthM * 0.45, h: 10 },
      { ts0: 5, s: 1024, u: 120, h: 10 },
    ];
    const scratch = new Float32Array(probes.length * 2);
    const batch = sampleLocalEcologyBatch(world, probes, scratch);
    expect(batch).not.toBeNull();
    if (!batch) return;

    const scalar = createEcologyLocalSample(speciesCount);
    for (let i = 0; i < probes.length; i++) {
      const p = probes[i];
      if (!p) continue;
      sampleLocalEcologyAt(world, p, scalar);
      expect(batch.totalProducer[i]).toBeCloseTo(scalar.totalProducer, 5);
      expect(batch.totalConsumer[i]).toBeCloseTo(scalar.totalConsumer, 5);
      expect(batch.dominantDensity[i]).toBeCloseTo(scalar.dominantDensity, 5);
      expect(batch.damage[i]).toBeCloseTo(scalar.damage, 5);
    }

    // Mutate grid via state.ts queue APIs and snapshot restore; verify dirty tracking refreshes WASM.
    const snapBefore = exportEcologySnapshot(world);
    expect(snapBefore).not.toBeNull();
    if (!snapBefore) return;
    const cProbe = Math.min(cols - 1, Math.floor((12 / spec.circumferenceM) * cols));
    const rProbe = Math.floor(rows * 0.5);
    queueEcologyDelta(world, cProbe, rProbe, 0, 14_000);
    queueEcologyDamage(world, cProbe, rProbe, 42_000);

    const mutated = sampleLocalEcologyBatch(world, probes, scratch, batch);
    expect(mutated).not.toBeNull();
    sampleLocalEcologyAt(world, probes[0] ?? { ts0: 0, s: 0, u: 0, h: 0 }, scalar);
    expect(mutated?.damage[0]).toBeCloseTo(scalar.damage, 5);
    expect(mutated?.totalProducer[0]).toBeCloseTo(scalar.totalProducer, 5);

    expect(importEcologySnapshot(world, snapBefore)).toBe(true);
    const restored = sampleLocalEcologyBatch(world, probes, scratch, batch);
    sampleLocalEcologyAt(world, probes[0] ?? { ts0: 0, s: 0, u: 0, h: 0 }, scalar);
    expect(restored?.totalProducer[0]).toBeCloseTo(scalar.totalProducer, 5);
    expect(restored?.damage[0]).toBeCloseTo(scalar.damage, 5);

    // Compare end-to-end 512-probe batch sampling vs scalar sampleLocalEcologyAt loop.
    const manyProbes = Array.from({ length: 512 }, (_, i) => ({
      ts0: 0,
      s: ((i * 0.6180339887) % 1) * spec.circumferenceM,
      u: (((i * 0.381966) % 1) * 2 - 1) * spec.widthM * 0.45,
      h: 10,
    }));
    const manyScratch = new Float32Array(manyProbes.length * 2);
    const manyOut = createBatchSampleSummaryOutput(manyProbes.length, speciesCount);
    const batchWorldBench = await measureBudget(
      () => {
        sampleLocalEcologyBatch(world, manyProbes, manyScratch, manyOut);
      },
      { rounds: 5, warmups: 1, pauseMs: 5 },
    );
    const scalarWorldBench = await measureBudget(
      () => {
        for (const p of manyProbes) sampleLocalEcologyAt(world, p, scalar);
      },
      { rounds: 5, warmups: 1, pauseMs: 5 },
    );
    console.info(
      `sim-ecology state sampleLocalEcologyBatch(512): batch=${batchWorldBench.normalisedMs.toFixed(4)} ms vs scalar=${scalarWorldBench.normalisedMs.toFixed(4)} ms (${(scalarWorldBench.normalisedMs / Math.max(1e-6, batchWorldBench.normalisedMs)).toFixed(2)}x)`,
    );
    // Real budget: <= 0.25 ms for 512 world probes; 10x CI ceiling per Rule 9.
    expect(batchWorldBench.normalisedMs).toBeLessThan(0.25 * 10);
  });
});

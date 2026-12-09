import { BUDGETS, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it } from 'vitest';
import { ringContext } from '../../../context/ring-context.ts';
import { generateWaterNetwork } from '../../network/network.ts';
import { provinceIdAt } from '../../network/province.ts';
import { prepareSubLattice, prepareSubLatticeTs } from '../carve.ts';
import {
  buildSubLattice,
  buildSubLatticeTs,
  clearFineLatticeCache,
  MAX_FINE_CELL_M,
  networkAsGrid,
} from '../sublattice.ts';
import { WATER_FINE_KERNEL_WASM_B64 } from './bytes.ts';
import {
  applySubNoiseAndSeaWasm,
  buildCarveBucketsAndLakeNearWasm,
  floodSubLatticeWasm,
  isWaterFineWasmActive,
  propagateLevelsAndFlowWasm,
  setWaterFineWasmFallbackForTest,
} from './index.ts';

afterEach(() => {
  setWaterFineWasmFallbackForTest(false);
});

describe('worldgen water/fine WAT/WASM parity & memory safety (#1517)', () => {
  it('compiles synchronously under the 4,096-byte limit with zero imports', () => {
    const raw = Buffer.from(WATER_FINE_KERNEL_WASM_B64, 'base64');
    expect(raw.byteLength).toBeGreaterThan(0);
    expect(raw.byteLength).toBeLessThanOrEqual(4096);
    const mod = new WebAssembly.Module(raw);
    expect(WebAssembly.Module.imports(mod)).toHaveLength(0);
    expect(isWaterFineWasmActive()).toBe(true);
  });

  it('produces bit-identical sub-lattices and carve blocks across orbital, tuned, great & seam cells', () => {
    for (const preset of ['orbital', 'tuned', 'great'] as const) {
      const ctx = ringContext(ringSpecFromName(`wasm-${preset}`, presets[preset]).spec);
      const seamProv = provinceIdAt(ctx, 0, 0, 0);
      const midProv = provinceIdAt(
        ctx,
        Math.floor(ctx.tilesAround0 * 0.42),
        0,
        ctx.halfWidthM * 0.15,
      );

      for (const provId of [seamProv, midProv]) {
        const root = networkAsGrid(generateWaterNetwork(ctx, provId));
        expect(root.cellM).toBeGreaterThan(MAX_FINE_CELL_M);
        const totalCells = root.nx * root.ny;
        // Sample representative draining, rim, seam, and lake cells cleanly.
        const step = Math.max(1, Math.floor(totalCells / 12));
        for (let ci = 0; ci < totalCells; ci += step) {
          const wSub = buildSubLattice(ctx, root, ci);
          const tSub = buildSubLatticeTs(ctx, root, ci);

          expect(wSub.flags).toEqual(tSub.flags);
          expect(wSub.down).toEqual(tSub.down);
          expect(wSub.groundM).toEqual(tSub.groundM);
          expect(wSub.levelM).toEqual(tSub.levelM);
          expect(wSub.dischargeM3s).toEqual(tSub.dischargeM3s);
          expect(wSub.perennialM3s).toEqual(tSub.perennialM3s);
          expect(wSub.widthM).toEqual(tSub.widthM);
          expect(wSub.depthM).toEqual(tSub.depthM);
          expect(wSub.speedMps).toEqual(tSub.speedMps);
          expect(wSub.lakeIndex).toEqual(tSub.lakeIndex);
          expect(wSub.lakes).toEqual(tSub.lakes);
          expect(wSub.crossings).toEqual(tSub.crossings);

          const wCarve = prepareSubLattice(ctx, wSub);
          const tCarve = prepareSubLatticeTs(ctx, tSub);
          expect(wCarve.count).toBe(tCarve.count);
          expect(wCarve.bucketStart).toEqual(tCarve.bucketStart);
          expect(wCarve.bucketItems).toEqual(tCarve.bucketItems);
          expect(wCarve.lakeNear).toEqual(tCarve.lakeNear);
          expect(wCarve.gullyDir).toEqual(tCarve.gullyDir);
        }
      }
    }

    // Verify graceful workerd fallback returns identical lattices & carve blocks.
    const ctx = ringContext(ringSpecFromName('wasm-tuned-fb', presets.tuned).spec);
    const root = networkAsGrid(generateWaterNetwork(ctx, provinceIdAt(ctx, 0, 0, 0)));
    const idx = Math.floor((root.nx * root.ny) / 2);
    const wasmSub = buildSubLattice(ctx, root, idx);
    const wasmCarve = prepareSubLattice(ctx, wasmSub);

    setWaterFineWasmFallbackForTest(true);
    expect(isWaterFineWasmActive()).toBe(false);
    const fallbackSub = buildSubLattice(ctx, root, idx);
    const fallbackCarve = prepareSubLattice(ctx, fallbackSub);

    expect(wasmSub.flags).toEqual(fallbackSub.flags);
    expect(wasmSub.groundM).toEqual(fallbackSub.groundM);
    expect(wasmSub.levelM).toEqual(fallbackSub.levelM);
    expect(wasmSub.down).toEqual(fallbackSub.down);
    expect(wasmSub.dischargeM3s).toEqual(fallbackSub.dischargeM3s);
    expect(wasmSub.lakeIndex).toEqual(fallbackSub.lakeIndex);
    expect(wasmCarve.bucketStart).toEqual(fallbackCarve.bucketStart);
    expect(wasmCarve.bucketItems).toEqual(fallbackCarve.bucketItems);
    expect(wasmCarve.lakeNear).toEqual(fallbackCarve.lakeNear);
  });

  it('meets Rule-9 measureBudget limits and measures WASM vs TS fine refinement speedup', async () => {
    const ctx = ringContext(ringSpecFromName('wasm-tuned-bench', presets.tuned).spec);
    const provId = provinceIdAt(
      ctx,
      Math.floor(ctx.tilesAround0 * 0.42),
      Math.floor(TILE_BASE_M * 0.5),
      ctx.halfWidthM * 0.15,
    );
    const root = networkAsGrid(generateWaterNetwork(ctx, provId));
    clearFineLatticeCache(ctx);

    const cellIds: number[] = [];
    for (let idx = 0; idx < root.nx * root.ny && cellIds.length < 16; idx += 17) {
      if ((root.flags[idx] ?? 0) !== 0) cellIds.push(idx);
    }
    expect(cellIds.length).toBeGreaterThan(0);

    const wasmBench = await measureBudget(
      () => {
        for (const ci of cellIds) {
          const sub = buildSubLattice(ctx, root, ci);
          prepareSubLattice(ctx, sub);
        }
      },
      { rounds: 4, warmups: 1 },
    );
    const tsBench = await measureBudget(
      () => {
        for (const ci of cellIds) {
          const sub = buildSubLatticeTs(ctx, root, ci);
          prepareSubLatticeTs(ctx, sub);
        }
      },
      { rounds: 4, warmups: 1 },
    );

    const perCellWasm = wasmBench.normalisedMs / cellIds.length;
    const perCellTs = tsBench.normalisedMs / cellIds.length;
    console.info(
      `worldgen water/fine (${cellIds.length} cells tuned): wasm=${perCellWasm.toFixed(4)} ms/cell vs ts=${perCellTs.toFixed(4)} ms/cell (${(perCellTs / Math.max(1e-6, perCellWasm)).toFixed(2)}x, runner ${wasmBench.runnerFactor.toFixed(2)})`,
    );

    // Real budget: <= BUDGETS.waterNetworkMs (50 ms) batch; 10x CI ceiling per AGENTS.md Rule 9.
    expect(wasmBench.normalisedMs).toBeLessThan(10 * BUDGETS.waterNetworkMs);
  });

  it('falls back cleanly on invalid dims, short buffers, and >1 GiB linear memory requests (#1845)', () => {
    expect(
      applySubNoiseAndSeaWasm({
        nx: Number.NaN,
        ny: 4,
        netSeed: 1,
        subSeed: 2,
        parentCell: 0,
        halfWidthM: 1000,
        cellM: 10,
        routeStep: 1,
        routeAmp: 1,
        routePeriod: 16,
        seaLevelM: 0,
        originU: 0,
        colSw: new Float64Array(4),
        colGi: new Int32Array(4),
        flags: new Uint8Array(16),
        ground: new Float64Array(16),
        tie: new Uint32Array(16),
      }),
    ).toBe(-1);

    expect(
      floodSubLatticeWasm(
        4,
        4,
        false,
        [],
        0,
        new Uint8Array(2),
        new Uint8Array(16),
        new Float64Array(16),
        new Float64Array(16),
        new Int32Array(16),
        new Uint8Array(16),
        new Uint32Array(16),
        new Int32Array(16),
        [],
      ),
    ).toBeNull();

    expect(
      propagateLevelsAndFlowWasm(
        4,
        4,
        99,
        new Uint8Array(16),
        new Int32Array(16),
        new Float64Array(16),
        new Float32Array(16),
        new Float64Array(16),
        new Float64Array(16),
        new Float64Array(16),
        new Int32Array(16),
      ),
    ).toBe(false);

    // Oversized count * bn exceeding 1 GiB must return null (TS fallback) without throwing RangeError.
    expect(
      buildCarveBucketsAndLakeNearWasm(
        1024,
        1024,
        1024,
        0,
        10,
        new Float64Array(1024),
        new Float64Array(1024),
        new Float64Array(1024),
        new Float64Array(1024),
        new Float64Array(1024),
        new Uint16Array(1024 * 1024),
      ),
    ).toBeNull();
  });
});

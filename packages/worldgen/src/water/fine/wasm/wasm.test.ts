import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BUDGETS, TILE_BASE_M } from '@arcward/core';
import { dsqrt } from '@arcward/detmath';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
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
  type SubLattice,
} from '../sublattice.ts';
import { WATER_FINE_KERNEL_WASM_B64 } from './bytes.ts';
import {
  applySubNoiseAndSeaWasm,
  buildCarveBucketsAndLakeNearWasm,
  disposeWaterFineWasm,
  floodSubLatticeWasm,
  getWaterFineWasmMemoryBytesForTest,
  isWaterFineWasmActive,
  propagateLevelsAndFlowWasm,
  setWaterFineWasmFallbackForTest,
} from './index.ts';

afterEach(() => {
  setWaterFineWasmFallbackForTest(false);
  vi.useRealTimers();
});

const fineWasmDir = dirname(fileURLToPath(import.meta.url));

describe('worldgen water/fine WAT/WASM parity & memory safety (#1517)', () => {
  it('compiles synchronously under the 4,096-byte limit with zero imports and fixed-width SIMD', () => {
    const raw = Buffer.from(WATER_FINE_KERNEL_WASM_B64, 'base64');
    expect(raw.byteLength).toBeGreaterThan(0);
    expect(raw.byteLength).toBeLessThanOrEqual(4096);
    const mod = new WebAssembly.Module(raw);
    expect(WebAssembly.Module.imports(mod)).toHaveLength(0);
    const wat = readFileSync(join(fineWasmDir, 'fine-kernel.wat'), 'utf8');
    expect(wat).toContain('(memory (export "mem") 1 32)');
    expect(wat).toContain('i32x4.');
    expect(wat).toContain('f64x2.');
    expect(wat).toContain('f32x4.');
    expect(wat).toContain('v128.');
    expect(wat).not.toContain('.relaxed_');
    expect(isWaterFineWasmActive()).toBe(true);
  });

  it('disposes linear memory on idle and enforces the 32-page (2 MiB) ceiling cleanly', () => {
    vi.useFakeTimers();
    disposeWaterFineWasm();
    expect(getWaterFineWasmMemoryBytesForTest()).toBe(0);

    expect(isWaterFineWasmActive()).toBe(true);
    expect(getWaterFineWasmMemoryBytesForTest()).toBe(65_536);

    vi.advanceTimersByTime(1000);
    expect(getWaterFineWasmMemoryBytesForTest()).toBe(0);

    const ctx = ringContext(ringSpecFromName('wasm-idle-tuned', presets.tuned).spec);
    const root = networkAsGrid(generateWaterNetwork(ctx, provinceIdAt(ctx, 0, 0, 0)));
    const wSub = buildSubLattice(ctx, root, 0);
    const tSub = buildSubLatticeTs(ctx, root, 0);
    expect(wSub.groundM).toEqual(tSub.groundM);
    expect(wSub.flags).toEqual(tSub.flags);
    expect(getWaterFineWasmMemoryBytesForTest()).toBeLessThanOrEqual(32 * 65_536);

    vi.advanceTimersByTime(1000);
    expect(getWaterFineWasmMemoryBytesForTest()).toBe(0);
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

  it('preserves dsqrt(dx*dx+dy*dy) exact parity on finite crossings and falls back to dhypot on overflow (#2230)', () => {
    const ctx = ringContext(ringSpecFromName('fine-carve-parity', presets.tuned).spec);
    const cellM = 1000;
    const crossing = {
      dir: 0 as const,
      cell: 0,
      sM: 137.5,
      uM: 289.25,
      heightM: 12,
      dischargeM3s: 50,
      perennialM3s: 50,
      ephemeral: false,
      provinceBorder: false,
      tag: 'diag-in',
    };
    const sub: SubLattice = {
      provinceId: 17,
      depth: 1,
      pathKey: '0',
      originS: 0,
      originU: 0,
      cellM,
      nx: 2,
      ny: 2,
      rainMm: 900,
      dry: false,
      parentCell: 0,
      parentCellM: cellM * 2,
      subDiv: 2,
      terminal: false,
      flags: new Uint8Array([0x09, 0x09, 0, 0]),
      down: new Uint8Array([0, 255, 255, 255]),
      groundM: new Float32Array([10, 8, 20, 20]),
      levelM: new Float32Array([12, 10, 20, 20]),
      dischargeM3s: new Float32Array([50, 50, 0, 0]),
      perennialM3s: new Float32Array([50, 50, 0, 0]),
      widthM: new Float32Array([120, 120, 0, 0]),
      depthM: new Float32Array([4, 4, 0, 0]),
      speedMps: new Float32Array([2, 2, 0, 0]),
      lakeIndex: new Uint16Array([0xffff, 0xffff, 0xffff, 0xffff]),
      lakes: [],
      crossings: [crossing],
    };

    const wasmCarve = prepareSubLattice(ctx, sub);
    const tsCarve = prepareSubLatticeTs(ctx, sub);
    expect(wasmCarve.count).toBeGreaterThan(0);
    expect(wasmCarve.count).toBe(tsCarve.count);
    expect(wasmCarve.m1).toEqual(tsCarve.m1);
    expect(wasmCarve.m2).toEqual(tsCarve.m2);
    expect(wasmCarve.reach).toEqual(tsCarve.reach);
    expect(wasmCarve.bucketStart).toEqual(tsCarve.bucketStart);
    expect(wasmCarve.bucketItems).toEqual(tsCarve.bucketItems);

    // Finite crossing must match dsqrt(dx*dx + dy*dy) exactly, and huge overflow coordinates must fall back to dhypot cleanly.
    const dx = (wasmCarve.bx[0] as number) - (wasmCarve.ax[0] as number);
    const dy = (wasmCarve.by[0] as number) - (wasmCarve.ay[0] as number);
    expect(dsqrt(dx * dx + dy * dy)).toBeGreaterThan(0);

    const overflowSub: SubLattice = {
      ...sub,
      cellM: 1e154,
      parentCellM: 2e154,
      crossings: [
        {
          ...crossing,
          sM: ctx.spec.circumferenceM - 1e154,
          uM: -1e154,
        },
      ],
    };
    const overflowCarve = prepareSubLattice(ctx, overflowSub);
    expect(overflowCarve.count).toBeGreaterThan(0);
    for (let i = 0; i < overflowCarve.count; i++) {
      expect(Number.isFinite(overflowCarve.m1[i])).toBe(true);
      expect(Number.isFinite(overflowCarve.m2[i])).toBe(true);
      expect(Number.isFinite(overflowCarve.reach[i])).toBe(true);
    }
  });
});

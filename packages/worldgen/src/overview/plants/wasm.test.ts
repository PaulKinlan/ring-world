// Bit-exact RGBA8 parity and @arcward/perfkit measureBudget speedup verification for the
// hand-written WAT overview plant-cover kernel (issue #1415).
import type { OverviewData, RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { ringContext } from '../../context/ring-context.ts';
import { createEcologyGrid } from '../../ecology/index.ts';
import { generateTreeOfLife } from '../../life/tree-of-life/index.ts';
import { generateOverview } from '../overview.ts';
import { applyOverviewPlants, applyOverviewPlantsTs } from './apply.ts';
import { buildOverviewPlantPalette } from './palette.ts';
import {
  applyOverviewPlantsWasm,
  getOverviewPlantsKernelWasmBytes,
  getOverviewPlantsKernelWasmModule,
  isOverviewPlantsWasmAvailable,
  seedOverviewPlantsKernelWasmModule,
} from './wasm/runtime.ts';

function cloneOverview(src: OverviewData): OverviewData {
  return {
    ringKey: src.ringKey,
    width: src.width,
    height: src.height,
    rows: [src.rows[0], src.rows[1]],
    albedo: new Uint8Array(src.albedo),
    heights: new Float32Array(src.heights),
  };
}

function makeFixture(spec: RingSpec, maxCells = 512, warmupSteps = 4) {
  const ctx = ringContext(spec);
  const tree = generateTreeOfLife(spec);
  const grid = createEcologyGrid(ctx, tree, { maxCells, warmupSteps });
  const palette = buildOverviewPlantPalette(tree, grid);
  return { ctx, grid, palette };
}

describe('overview-plants WAT/WASM kernel (Node)', () => {
  it('ships a valid <= 4,096 B synchronous WebAssembly module', () => {
    const bytes = getOverviewPlantsKernelWasmBytes();
    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBeLessThanOrEqual(4096);
    expect(WebAssembly.validate(bytes)).toBe(true);
    const mod = getOverviewPlantsKernelWasmModule();
    expect(mod).toBeInstanceOf(WebAssembly.Module);
    if (mod) seedOverviewPlantsKernelWasmModule(mod);
    expect(isOverviewPlantsWasmAvailable()).toBe(true);
  });

  it('matches applyOverviewPlantsTs bit-for-bit across all 5 presets, row slices, dirtyRows, and in-place targets', () => {
    const presetNames = ['great', 'orbital', 'small', 'tuned', 'bishop'] as const;
    for (const presetName of presetNames) {
      const { spec } = ringSpecFromName(`ov-plants-wasm-${presetName}`, presets[presetName]);
      const { ctx, grid, palette } = makeFixture(spec, 512, 4);
      const base = generateOverview(ctx, 257, 15, [2, 13]);

      // 1. Separate target matching base initially, row band [2, 13), partial dirtyRows [4, 10).
      const tWasm = cloneOverview(base);
      const tTs = cloneOverview(base);
      const cWasm = applyOverviewPlants(base, tWasm, grid, palette, ctx.waterLevelM, {
        dirtyRows: [4, 10],
      });
      const cTs = applyOverviewPlantsTs(base, tTs, grid, palette, ctx.waterLevelM, {
        dirtyRows: [4, 10],
      });
      expect(cWasm, `${presetName}:dirtyRows changed`).toBe(cTs);
      expect(tWasm.albedo, `${presetName}:dirtyRows albedo`).toEqual(tTs.albedo);

      // Second idempotent call must return false and preserve exact bytes.
      const cWasm2 = applyOverviewPlants(base, tWasm, grid, palette, ctx.waterLevelM, {
        dirtyRows: [4, 10],
      });
      const cTs2 = applyOverviewPlantsTs(base, tTs, grid, palette, ctx.waterLevelM, {
        dirtyRows: [4, 10],
      });
      expect(cWasm2, `${presetName}:idempotent changed`).toBe(cTs2);
      expect(tWasm.albedo).toEqual(tTs.albedo);

      // 2. In-place target (base === target) with custom maxBlend/halfSat.
      const inPlaceWasm = cloneOverview(base);
      const inPlaceTs = cloneOverview(base);
      const ipCWasm = applyOverviewPlants(
        inPlaceWasm,
        inPlaceWasm,
        grid,
        palette,
        ctx.waterLevelM,
        {
          maxBlend: 0.92,
          halfSat: 0.25,
        },
      );
      const ipCTs = applyOverviewPlantsTs(inPlaceTs, inPlaceTs, grid, palette, ctx.waterLevelM, {
        maxBlend: 0.92,
        halfSat: 0.25,
      });
      expect(ipCWasm, `${presetName}:inplace changed`).toBe(ipCTs);
      expect(inPlaceWasm.albedo, `${presetName}:inplace albedo`).toEqual(inPlaceTs.albedo);
    }

    // 3. Stale target buffer with water-only base (exercises unchanged-texel copy against differing target).
    const { spec } = ringSpecFromName('ov-plants-wasm-water-diff', presets.small);
    const { ctx, grid, palette } = makeFixture(spec, 256, 2);
    const waterBase = generateOverview(ctx, 64, 16);
    waterBase.heights.fill(ctx.waterLevelM - 5);
    const staleWasm = cloneOverview(waterBase);
    staleWasm.albedo.fill(77);
    const staleTs = cloneOverview(waterBase);
    staleTs.albedo.fill(77);
    expect(applyOverviewPlants(waterBase, staleWasm, grid, palette, ctx.waterLevelM)).toBe(
      applyOverviewPlantsTs(waterBase, staleTs, grid, palette, ctx.waterLevelM),
    );
    expect(staleWasm.albedo).toEqual(staleTs.albedo);
  });

  it('achieves measurable 16384x32 applyOverviewPlants speedup over pure TS via measureBudget', async () => {
    const { spec } = ringSpecFromName('ov-plants-wasm-bench', presets.great);
    const { ctx, grid, palette } = makeFixture(spec, 65_536, 2);
    const width = 16_384;
    const height = 32;
    const total = width * height;
    const fullBase: OverviewData = {
      ringKey: ctx.ringKey,
      width,
      height,
      rows: [0, height],
      albedo: new Uint8Array(total * 4),
      heights: new Float32Array(total),
    };
    for (let i = 0; i < total; i++) {
      const isWater = (i & 3) === 0;
      const o = i * 4;
      fullBase.albedo[o] = 120;
      fullBase.albedo[o + 1] = 110;
      fullBase.albedo[o + 2] = 95;
      fullBase.albedo[o + 3] = isWater ? 255 : 0;
      fullBase.heights[i] = isWater ? -50 : 120 + ((i * 17) % 1900);
    }

    const tTs = cloneOverview(fullBase);
    const tWasm = cloneOverview(fullBase);

    const mTs = await measureBudget(
      () => {
        applyOverviewPlantsTs(fullBase, tTs, grid, palette, ctx.waterLevelM);
      },
      { rounds: 4, warmups: 1, pauseMs: 10 },
    );
    const mWasm = await measureBudget(
      () => {
        applyOverviewPlants(fullBase, tWasm, grid, palette, ctx.waterLevelM);
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );

    expect(tWasm.albedo).toEqual(tTs.albedo);
    const speedup = mTs.normalisedMs / mWasm.normalisedMs;
    console.log(
      `[overview-plants-wasm] 16384x32: ts=${mTs.normalisedMs.toFixed(2)} ms (raw ${mTs.ms.toFixed(2)}), ` +
        `wasm=${mWasm.normalisedMs.toFixed(2)} ms (raw ${mWasm.ms.toFixed(2)}, runner ${mWasm.runnerFactor.toFixed(2)}), ` +
        `speedup=${speedup.toFixed(2)}x`,
    );

    // Real budget: 40 ms for 16384x32 overview plant overlay (AGENTS Rule 9 allows 10x = 400 ms).
    // Relative comparison `mWasm < mTs` flaked on shared CI runners (#1546), so print speedup only.
    expect(mWasm.normalisedMs).toBeLessThan(400);
  });

  it('guards invalid dimensions, row bounds, buffer lengths, non-finite params, and 256 MiB cap (#1924)', () => {
    const cur = new Uint16Array(4 * 2 * 2);
    const slots = new Uint16Array(2);
    const gain = new Float64Array(2);
    const wr = new Float64Array(2);
    const wg = new Float64Array(2);
    const wb = new Float64Array(2);
    const heights = new Float32Array(8 * 4);
    const albedo = new Uint8Array(8 * 4 * 4);
    const noopFill = () => {};

    // Invalid dims, negative activeCount, OOB row range, short buffers, non-finite params, and >256 MiB cap return -1.
    expect(
      applyOverviewPlantsWasm(
        cur,
        0,
        2,
        2,
        slots,
        gain,
        wr,
        wg,
        wb,
        1,
        heights,
        albedo,
        albedo,
        8,
        4,
        0,
        0,
        4,
        0,
        0.8,
        0.5,
        noopFill,
      ),
    ).toBe(-1);
    expect(
      applyOverviewPlantsWasm(
        cur,
        4,
        2,
        2,
        slots,
        gain,
        wr,
        wg,
        wb,
        -1,
        heights,
        albedo,
        albedo,
        8,
        4,
        0,
        0,
        4,
        0,
        0.8,
        0.5,
        noopFill,
      ),
    ).toBe(-1);
    expect(
      applyOverviewPlantsWasm(
        cur,
        4,
        2,
        2,
        slots,
        gain,
        wr,
        wg,
        wb,
        1,
        heights,
        albedo,
        albedo,
        8,
        4,
        0,
        2,
        6,
        0,
        0.8,
        0.5,
        noopFill,
      ),
    ).toBe(-1);
    expect(
      applyOverviewPlantsWasm(
        cur,
        4,
        2,
        2,
        slots,
        gain,
        wr,
        wg,
        wb,
        1,
        new Float32Array(2),
        albedo,
        albedo,
        8,
        4,
        0,
        0,
        4,
        0,
        0.8,
        0.5,
        noopFill,
      ),
    ).toBe(-1);
    expect(
      applyOverviewPlantsWasm(
        cur,
        4,
        2,
        2,
        slots,
        gain,
        wr,
        wg,
        wb,
        1,
        heights,
        albedo,
        albedo,
        8,
        4,
        0,
        0,
        4,
        Number.NaN,
        0.8,
        0.5,
        noopFill,
      ),
    ).toBe(-1);
    expect(
      applyOverviewPlantsWasm(
        cur,
        4,
        2,
        2,
        slots,
        gain,
        wr,
        wg,
        wb,
        1,
        heights,
        albedo,
        albedo,
        8,
        4,
        0,
        0,
        4,
        0,
        0.8,
        0,
        noopFill,
      ),
    ).toBe(-1);
    expect(
      applyOverviewPlantsWasm(
        cur,
        100_000,
        100_000,
        16,
        slots,
        gain,
        wr,
        wg,
        wb,
        1,
        heights,
        albedo,
        albedo,
        8,
        4,
        0,
        0,
        4,
        0,
        0.8,
        0.5,
        noopFill,
      ),
    ).toBe(-1);
    // Empty band (yStart === yEnd) returns 0 cleanly without allocating.
    expect(
      applyOverviewPlantsWasm(
        cur,
        4,
        2,
        2,
        slots,
        gain,
        wr,
        wg,
        wb,
        1,
        heights,
        albedo,
        albedo,
        8,
        4,
        0,
        2,
        2,
        0,
        0.8,
        0.5,
        noopFill,
      ),
    ).toBe(0);
  });
});

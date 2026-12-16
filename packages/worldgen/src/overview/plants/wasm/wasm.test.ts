import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it, vi } from 'vitest';
import { ringContext } from '../../../context/ring-context.ts';
import { createEcologyGrid } from '../../../ecology/index.ts';
import { generateTreeOfLife } from '../../../life/tree-of-life/index.ts';
import { generateOverview } from '../../overview.ts';
import { applyOverviewPlants, applyOverviewPlantsTs } from '../apply.ts';
import { buildOverviewPlantPalette } from '../palette.ts';
import { OVERVIEW_PLANTS_KERNEL_WASM_B64 } from './bytes.ts';
import { disposeOverviewPlantsWasmInstance, isOverviewPlantsWasmAvailable } from './runtime.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));

describe('overview-plants Fixed-Width SIMD, bounded memory & disposable lifecycle (#5645, #6707)', () => {
  it('bounds plants-kernel.wasm to (2, 256) pages, uses Fixed-Width SIMD with 0 Relaxed SIMD, and preserves 0-ULP parity across dispose/re-instantiation and odd dims', () => {
    const wasmBytes = new Uint8Array(readFileSync(join(wasmDir, 'plants-kernel.wasm')));
    const b64Bytes = Buffer.from(OVERVIEW_PLANTS_KERNEL_WASM_B64, 'base64');
    expect(wasmBytes.byteLength).toBeLessThanOrEqual(4096);
    expect(Buffer.compare(wasmBytes, b64Bytes)).toBe(0);
    expect(WebAssembly.validate(wasmBytes)).toBe(true);

    const mod = new WebAssembly.Module(wasmBytes);
    expect(WebAssembly.Module.imports(mod)).toHaveLength(0);
    const inst = new WebAssembly.Instance(mod);
    const mem = inst.exports.mem as WebAssembly.Memory;
    expect(mem.buffer.byteLength).toBe(2 * 65_536);
    expect(() => mem.grow(255)).toThrow(RangeError);

    const wat = readFileSync(join(wasmDir, 'plants-kernel.wat'), 'utf8');
    expect(wat).toContain('f64x2.');
    expect(wat).toContain('i32x4.');
    expect(wat).not.toMatch(/\brelaxed_/);

    const { spec } = ringSpecFromName('ov-plants-dispose-owned', presets.small);
    const ctx = ringContext(spec);
    const tree = generateTreeOfLife(spec);
    const grid = createEcologyGrid(ctx, tree, { maxCells: 256, warmupSteps: 2 });
    const palette = buildOverviewPlantPalette(tree, grid);

    // Odd & edge dimensions (1x1, 1x7, 3x5, 17x13, 129x9 slice) must match TS bit-for-bit.
    const dims: ReadonlyArray<{ w: number; h: number; rows?: [number, number] }> = [
      { w: 1, h: 1 },
      { w: 1, h: 7 },
      { w: 3, h: 5 },
      { w: 17, h: 13 },
      { w: 129, h: 9, rows: [2, 7] },
    ];
    for (const d of dims) {
      const base = generateOverview(ctx, d.w, d.h, d.rows);
      const outWasm = {
        ...base,
        rows: [base.rows[0], base.rows[1]] as [number, number],
        albedo: new Uint8Array(base.albedo),
        heights: new Float32Array(base.heights),
      };
      const outTs = {
        ...base,
        rows: [base.rows[0], base.rows[1]] as [number, number],
        albedo: new Uint8Array(base.albedo),
        heights: new Float32Array(base.heights),
      };
      const cW = applyOverviewPlants(base, outWasm, grid, palette, ctx.waterLevelM);
      const cT = applyOverviewPlantsTs(base, outTs, grid, palette, ctx.waterLevelM);
      expect(cW, `${d.w}x${d.h}`).toBe(cT);
      expect(outWasm.albedo, `${d.w}x${d.h}`).toEqual(outTs.albedo);
    }

    const base = generateOverview(ctx, 129, 9, [2, 7]);
    const out1 = {
      ...base,
      rows: [base.rows[0], base.rows[1]] as [number, number],
      albedo: new Uint8Array(base.albedo),
      heights: new Float32Array(base.heights),
    };
    const out2 = {
      ...base,
      rows: [base.rows[0], base.rows[1]] as [number, number],
      albedo: new Uint8Array(base.albedo),
      heights: new Float32Array(base.heights),
    };

    const changed1 = applyOverviewPlants(base, out1, grid, palette, ctx.waterLevelM);
    disposeOverviewPlantsWasmInstance();
    expect(isOverviewPlantsWasmAvailable()).toBe(true);

    const changed2 = applyOverviewPlants(base, out2, grid, palette, ctx.waterLevelM);
    expect(changed2).toBe(changed1);
    expect(out2.albedo).toEqual(out1.albedo);
  });

  it('keeps instance warm under active calls and disposes automatically on idle without Date.now()', () => {
    vi.useFakeTimers();
    disposeOverviewPlantsWasmInstance();
    const OrigInstance = WebAssembly.Instance;
    let instCount = 0;
    const spy = vi.spyOn(WebAssembly, 'Instance').mockImplementation(function MockInstance(
      mod: WebAssembly.Module,
      imports?: WebAssembly.Imports,
    ) {
      instCount++;
      return new OrigInstance(mod, imports);
    } as unknown as typeof WebAssembly.Instance);

    try {
      const { spec } = ringSpecFromName('ov-plants-idle-second-chance', presets.small);
      const ctx = ringContext(spec);
      const tree = generateTreeOfLife(spec);
      const grid = createEcologyGrid(ctx, tree, { maxCells: 128, warmupSteps: 2 });
      const palette = buildOverviewPlantPalette(tree, grid);
      const base = generateOverview(ctx, 32, 8);
      const outA = {
        ...base,
        rows: [base.rows[0], base.rows[1]] as [number, number],
        albedo: new Uint8Array(base.albedo),
        heights: new Float32Array(base.heights),
      };
      const outB = {
        ...base,
        rows: [base.rows[0], base.rows[1]] as [number, number],
        albedo: new Uint8Array(base.albedo),
        heights: new Float32Array(base.heights),
      };

      applyOverviewPlants(base, outA, grid, palette, ctx.waterLevelM);
      expect(instCount).toBe(1);
      for (let i = 0; i < 4; i++) {
        vi.advanceTimersByTime(150);
        applyOverviewPlants(base, outB, grid, palette, ctx.waterLevelM);
      }
      expect(instCount).toBe(1);

      vi.advanceTimersByTime(600);
      applyOverviewPlants(base, outB, grid, palette, ctx.waterLevelM);
      expect(instCount).toBe(2);
      expect(outB.albedo).toEqual(outA.albedo);
    } finally {
      spy.mockRestore();
      disposeOverviewPlantsWasmInstance();
      vi.useRealTimers();
    }
  });
});

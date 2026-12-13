import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { ringContext } from '../../../context/ring-context.ts';
import { createEcologyGrid } from '../../../ecology/index.ts';
import { generateTreeOfLife } from '../../../life/tree-of-life/index.ts';
import { generateOverview } from '../../overview.ts';
import { applyOverviewPlants } from '../apply.ts';
import { buildOverviewPlantPalette } from '../palette.ts';
import { disposeOverviewPlantsWasmInstance, isOverviewPlantsWasmAvailable } from './runtime.ts';

describe('overview-plants WASM bounded memory & disposable lifecycle (#5645)', () => {
  it('bounds plants-kernel.wasm maxPages to 4096 and preserves 0-ULP output across dispose/re-instantiation', () => {
    const wasmBytes = new Uint8Array(
      readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'plants-kernel.wasm')),
    );
    const inst = new WebAssembly.Instance(new WebAssembly.Module(wasmBytes));
    const mem = inst.exports.mem as WebAssembly.Memory;
    expect(mem.buffer.byteLength).toBe(12 * 65536);
    expect(() => mem.grow(4096)).toThrow(RangeError);

    const { spec } = ringSpecFromName('ov-plants-dispose-owned', presets.small);
    const ctx = ringContext(spec);
    const tree = generateTreeOfLife(spec);
    const grid = createEcologyGrid(ctx, tree, { maxCells: 256, warmupSteps: 2 });
    const palette = buildOverviewPlantPalette(tree, grid);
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
});

// Regression tests for #6277: verifies that `terrainVersion: 2` worlds ground every placed tree
// on exact V2 terrain elevation (never V1 unwarped heights) and that all V1-only WASM base-height
// fast paths fall back cleanly to canonical V2 evaluation while keeping V1 fast paths intact.
import { PLANT_FIELD, PLANT_INSTANCE_FLOATS, PLANT_TILE_LEVEL, TILE_BASE_M } from '@arcward/core';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { ringContext } from '../../context/ring-context.ts';
import { acquireFaunaWasmRuntime } from '../../fauna/wasm/runtime.ts';
import { evalBaseHeightAbsWasm, fillSectorBaseHeightsWasm } from '../../features/wasm/runtime.ts';
import { fillTelescopeBaseHeightsWasm } from '../../telescope/wasm/runtime.ts';
import { heightAt, materialAt } from '../../terrain/layers.ts';
import { evalBaseHeightWasm } from '../../volume/wasm/runtime.ts';
import { fillWaterBaseGridWasm } from '../../water/wasm/runtime.ts';
import { placePlants } from './place.ts';

describe('terrainVersion: 2 plant grounding and WASM fast-path gating (#6277)', () => {
  it('places every tree on exact V2 terrain height above water across single- and multi-province tiles', () => {
    const names = ['amber-hollow', 'verdant-arch', 'gudu-lilro'] as const;
    let totalChecked = 0;

    for (const name of names) {
      const { spec } = ringSpecFromName(name, presets.small, { terrainVersion: 2 });
      expect(spec.terrainVersion).toBe(2);
      const ctx = ringContext(spec);
      const ids = ctx.materialIds;

      const keys = [
        { level: PLANT_TILE_LEVEL, ts: 0, tu: 0 },
        { level: PLANT_TILE_LEVEL, ts: 1, tu: 0 },
        { level: PLANT_TILE_LEVEL, ts: 4, tu: 1 },
        { level: PLANT_TILE_LEVEL, ts: 12, tu: -1 },
        { level: PLANT_TILE_LEVEL, ts: 28, tu: 2 },
      ];

      for (const key of keys) {
        const tile = placePlants(ctx, key);
        const baseTs0 = key.ts << PLANT_TILE_LEVEL;
        const uTileMin = key.tu * (TILE_BASE_M << PLANT_TILE_LEVEL);
        for (let i = 0; i < tile.count; i++) {
          const off = i * PLANT_INSTANCE_FLOATS;
          const ds = tile.instances[off + PLANT_FIELD.ds] as number;
          const du = tile.instances[off + PLANT_FIELD.du] as number;
          const hInst = tile.instances[off + PLANT_FIELD.h] as number;
          const subTileS = Math.floor(ds / TILE_BASE_M);
          const ts0 = baseTs0 + subTileS;
          const localS = ds - subTileS * TILE_BASE_M;
          const u = uTileMin + du;

          const exactH = heightAt(ctx, ts0, localS, u);
          expect(
            exactH,
            `${name} (${key.ts},${key.tu}) inst ${i} must be above water`,
          ).toBeGreaterThan(ctx.waterLevelM);
          expect(
            hInst,
            `${name} (${key.ts},${key.tu}) inst ${i} must not float above V2 ground`,
          ).toBeLessThanOrEqual(Math.fround(exactH));
          expect(
            hInst,
            `${name} (${key.ts},${key.tu}) inst ${i} must not sink below slope-embed cap`,
          ).toBeGreaterThanOrEqual(Math.fround(exactH - 0.75));
          expect(hInst).toBeGreaterThan(ctx.waterLevelM);

          const mat = materialAt(ctx, ts0, localS, u);
          expect(mat, `${name} tree must not spawn on water`).not.toBe(ids.water);
          expect(mat, `${name} tree must not spawn on foundation`).not.toBe(ids.foundation);
          totalChecked++;
        }
      }
    }

    expect(totalChecked).toBeGreaterThan(50);
  });

  it('accepts water but rejects V1-only WASM base-height paths on terrainVersion: 2 contexts', () => {
    const { spec } = ringSpecFromName('amber-hollow', presets.small, { terrainVersion: 2 });
    const ctxV2 = ringContext(spec);

    const waterMask = new Uint8Array([1, 1, 1, 1]);
    const waterOut = new Float64Array(4);
    expect(fillWaterBaseGridWasm(ctxV2, 0, 0, 64, 2, 2, 12, waterMask, waterOut)).toBe(true);

    expect(acquireFaunaWasmRuntime(ctxV2)).toBeNull();

    const colTs0 = new Float64Array([0, 1]);
    const colS = new Float64Array([0, 0]);
    const rowU = new Float64Array([0, 64]);
    const rowValid = new Uint8Array([1, 1]);
    const teleOut = new Float64Array(4);
    expect(fillTelescopeBaseHeightsWasm(ctxV2, 2, colTs0, colS, rowU, rowValid, 12, teleOut)).toBe(
      false,
    );

    const xs = new Float64Array([0, 64]);
    const ys = new Float64Array([0, 64]);
    const featOut = new Float64Array(4);
    expect(fillSectorBaseHeightsWasm(ctxV2, xs, ys, 2, 2, 12, featOut)).toBe(false);
    expect(evalBaseHeightAbsWasm(ctxV2, 32, 32, 12)).toBeNull();

    expect(evalBaseHeightWasm(ctxV2, 0, 16, 16, 12)).toBeNull();
  });
});

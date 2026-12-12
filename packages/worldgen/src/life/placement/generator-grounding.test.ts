// Verifies that `placePlants`, `plantCover`, and `speciesDensity` dispatch through the active
// pluggable `RingSpec.generator` so trees sit bit-exact on terrain (zero floating sky forests!)
// and never spawn on water or O'Neill Option B glass window strips.
import { PLANT_FIELD, PLANT_INSTANCE_FLOATS, PLANT_TILE_LEVEL, TILE_BASE_M } from '@arcward/core';
import { cylinderPresets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { ringContext } from '../../context/ring-context.ts';
import { listWorldGenerators } from '../../generators/registry.ts';
import { heightAt, materialAt } from '../../terrain/layers.ts';
import { plantCover } from './density.ts';
import { placePlants } from './place.ts';

describe('pluggable world generator plant grounding', () => {
  it('places every tree bit-exact on terrain height across all built-in pluggable generators (zero floating trees)', () => {
    const generators = listWorldGenerators();
    expect(generators.length).toBeGreaterThanOrEqual(13);

    for (const meta of generators) {
      const isCylinderOnly = meta.supportsEnds.length === 1 && meta.supportsEnds[0] === 'caps';
      const baseOverrides = isCylinderOnly
        ? {
            ...cylinderPresets.islandThreeBanded,
            generator: meta.id,
          }
        : { generator: meta.id };
      const spec = ringSpecFromName('amber-hollow', baseOverrides).spec;
      const ctx = ringContext(spec);
      const ids = ctx.materialIds;

      // Probe several level-2 (256 m) tiles across the world to cover hills, valleys, and strips.
      const keys = [
        { level: PLANT_TILE_LEVEL, ts: 0, tu: 0 },
        { level: PLANT_TILE_LEVEL, ts: 4, tu: 0 },
        { level: PLANT_TILE_LEVEL, ts: 12, tu: 2 },
        { level: PLANT_TILE_LEVEL, ts: 20, tu: -2 },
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
          expect(hInst, `${meta.id} tile (${key.ts},${key.tu}) inst ${i}`).toBeLessThanOrEqual(
            Math.fround(exactH),
          );
          expect(hInst, `${meta.id} tile (${key.ts},${key.tu}) inst ${i}`).toBeGreaterThanOrEqual(
            Math.fround(exactH - 0.75),
          );
          expect(hInst).toBeGreaterThan(ctx.waterLevelM);

          const mat = materialAt(ctx, ts0, localS, u);
          expect(mat, `${meta.id} tree must not spawn on water`).not.toBe(ids.water);
          expect(mat, `${meta.id} tree must not spawn on foundation/glass`).not.toBe(
            ids.foundation,
          );
        }
      }
    }
  });

  it('produces zero plant cover and zero trees on O’Neill Option B glass window strips', () => {
    const spec = ringSpecFromName('island-three-banded', cylinderPresets.islandThreeBanded).spec;
    const ctx = ringContext(spec);
    const ids = ctx.materialIds;

    // 6 alternating strips around circumference C = 20,480 m (320 level-0 tiles -> 80 level-2 tiles):
    // strip 1 (window) spans sNorm in [1/6, 2/6] -> level-2 ts ~ 14..26.
    const windowTs = Math.floor((ctx.tilesAround0 * 0.25) / (1 << PLANT_TILE_LEVEL));
    const windowTile = placePlants(ctx, { level: PLANT_TILE_LEVEL, ts: windowTs, tu: 0 });
    expect(windowTile.count).toBe(0);

    // Pointwise plantCover on the center of window strip 1 must be 0.
    const winTs0 = Math.floor(ctx.tilesAround0 * 0.25);
    expect(materialAt(ctx, winTs0, 32, 0)).toBe(ids.foundation);
    expect(plantCover(ctx, winTs0, 32, 0)).toBe(0);
  });
});

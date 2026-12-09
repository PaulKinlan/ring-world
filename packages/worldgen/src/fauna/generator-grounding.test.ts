// Verifies that `groundAndWaterAt`, `createWater(ctx).waterAt`, and `placeFaunaCell` dispatch
// through the active pluggable `RingSpec.generator` across all built-in generators — preventing
// floating/buried herds, phantom ring-v1 water, and land/sea fauna on O'Neill Option B windows.
import { WATER_KIND_IDS } from '@arcward/core';
import { cylinderPresets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { ringContext } from '../context/ring-context.ts';
import { listWorldGenerators } from '../generators/registry.ts';
import { groundAndWaterAt, heightAt, materialAt } from '../terrain/layers.ts';
import { emptyWaterInfo } from '../water/carve/valley.ts';
import { createWater } from '../water/water-at.ts';
import { generateFaunaCatalog } from './catalog.ts';
import { placeFaunaCell } from './place.ts';

describe('pluggable world generator water & fauna grounding', () => {
  it('matches heightAt in groundAndWaterAt/createWater and grounds every land herd across all built-in generators', () => {
    const generators = listWorldGenerators();
    expect(generators.length).toBeGreaterThanOrEqual(13);

    const waterInfo = emptyWaterInfo();
    for (const meta of generators) {
      const isCylinderOnly = meta.supportsEnds.length === 1 && meta.supportsEnds[0] === 'caps';
      const overrides = isCylinderOnly
        ? { ...cylinderPresets.islandThreeBanded, generator: meta.id }
        : { generator: meta.id };
      const spec = ringSpecFromName('amber-hollow', overrides).spec;
      const ctx = ringContext(spec);
      const water = createWater(ctx);
      const catalog = generateFaunaCatalog(spec);

      // 1. Verify groundAndWaterAt & createWater match heightAt on non-default generators.
      if (meta.id !== 'ring-v1') {
        for (const [ts0, s, u] of [
          [0, 16, 0],
          [12, 32, 480],
          [24, 48, -480],
        ] as const) {
          const expectedH = heightAt(ctx, ts0, s, u);
          const expectedMat = materialAt(ctx, ts0, s, u);
          const gwH = groundAndWaterAt(ctx, ts0, s, u, waterInfo);
          expect(gwH, `${meta.id} groundAndWaterAt`).toBe(expectedH);
          const sample = water.waterAt(ts0, s, u);
          if (expectedH < ctx.waterLevelM && expectedMat !== ctx.materialIds.foundation) {
            expect(waterInfo.kind).toBe(WATER_KIND_IDS.sea);
            expect(sample.kind).toBe('sea');
            expect(sample.depthM).toBeCloseTo(ctx.waterLevelM - expectedH, 6);
          } else {
            expect(waterInfo.kind).toBe(WATER_KIND_IDS.none);
            expect(sample.kind).toBe('none');
            expect(sample.depthM).toBe(0);
          }
        }
      }

      // 2. Verify placeFaunaCell grounds every land herd bit-exact on active generator terrain.
      for (const [cellS, cellU] of [
        [0, 0],
        [2, 0],
        [5, 1],
        [9, -1],
      ] as const) {
        const tile = placeFaunaCell(ctx, catalog, cellS, cellU, 0.25);
        const ts0Base = tile.cellS * 8;
        for (let i = 0; i < tile.herdCount; i++) {
          const sp = catalog.species[tile.speciesId[i] as number];
          expect(sp).toBeDefined();
          const localS = tile.s[i] as number;
          const worldU = tile.u[i] as number;
          const hInst = tile.h[i] as number;
          const exactH = heightAt(ctx, ts0Base, localS, worldU);

          if (
            sp?.bodyPlan === 'grazer' ||
            sp?.bodyPlan === 'burrower' ||
            sp?.bodyPlan === 'construct'
          ) {
            expect(hInst, `${meta.id} land herd (${cellS},${cellU})#${i}`).toBe(
              Math.fround(exactH),
            );
            expect(hInst).toBeGreaterThanOrEqual(ctx.waterLevelM);
            expect(materialAt(ctx, ts0Base, localS, worldU)).not.toBe(ctx.materialIds.foundation);
          } else if (sp?.bodyPlan === 'shoaler') {
            expect(hInst).toBeLessThan(ctx.waterLevelM);
            expect(exactH).toBeLessThanOrEqual(ctx.waterLevelM - 0.5);
          } else if (sp?.bodyPlan === 'glider') {
            expect(hInst).toBeGreaterThanOrEqual(Math.max(exactH, ctx.waterLevelM) + 15);
          }
        }
      }
    }
  });

  it('never places land or sea fauna or phantom sea water on O’Neill Option B glass window strips', () => {
    const spec = ringSpecFromName('island-three-banded', cylinderPresets.islandThreeBanded).spec;
    const ctx = ringContext(spec);
    const catalog = generateFaunaCatalog(spec);
    const water = createWater(ctx);

    // Strip 1 (window) spans sNorm in [1/6, 2/6]; recessed glass sits at -8 m with foundation mat.
    const winTs0 = Math.floor(ctx.tilesAround0 * 0.25);
    expect(materialAt(ctx, winTs0, 32, 0)).toBe(ctx.materialIds.foundation);
    const winWater = water.waterAt(winTs0, 32, 0);
    expect(winWater.kind).toBe('none');
    expect(winWater.depthM).toBe(0);

    // 40 level-3 (512 m) cells around C = 20,480 m.
    const windowCellS = Math.floor(winTs0 / 8);
    const tile = placeFaunaCell(ctx, catalog, windowCellS, 0, 0.25);
    const ts0Base = tile.cellS * 8;
    for (let i = 0; i < tile.herdCount; i++) {
      const sp = catalog.species[tile.speciesId[i] as number];
      const mat = materialAt(ctx, ts0Base, tile.s[i] as number, tile.u[i] as number);
      if (mat === ctx.materialIds.foundation) {
        // Only soaring aerial gliders may fly over glass window strips.
        expect(sp?.bodyPlan).toBe('glider');
      }
    }
  });
});

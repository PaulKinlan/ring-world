// Tests for pluggable world generators: `karst-towers-v1` & `braided-delta-v1` (#2219).
import {
  TILE_BASE_M,
  TILE_HEIGHT_SAMPLES,
  TILE_MATERIAL_SAMPLES,
  tilesAround,
} from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { ringContext } from '../context/ring-context.ts';
import { heightAt } from '../terrain/layers.ts';
import { generateTile } from '../terrain/tile.ts';
import { braidedDeltaV1Generator } from './braided-delta-v1.ts';
import { karstTowersV1Generator } from './karst-towers-v1.ts';
import { generatorForSpec, hasWorldGenerator, listWorldGenerators } from './registry.ts';

describe('pluggable world generators: karst-towers-v1 & braided-delta-v1 (#2219)', () => {
  const openBase = ringSpecFromName('jade-reach', { ringClass: 'bishop' }).spec;
  const cylinderBase = ringSpecFromName('jade-reach', cylinderPresets.islandThree).spec;

  it('registers karst-towers-v1 & braided-delta-v1 alongside all 13 built-in generators and dispatches live', () => {
    const ids = listWorldGenerators().map((g) => g.id);
    expect(ids.length).toBeGreaterThanOrEqual(13);
    for (const expected of [
      'alpine-fjord-v1',
      'archipelago-v1',
      'braided-delta-v1',
      'canyon-rift-v1',
      'coral-atoll-v1',
      'desert-dunes-v1',
      'glacial-icecap-v1',
      'karst-towers-v1',
      'oneill-banded-v1',
      'oneill-habitat-v1',
      'ring-v1',
      'terraced-garden-v1',
      'volcanic-caldera-v1',
    ]) {
      expect(ids).toContain(expected);
      expect(hasWorldGenerator(expected)).toBe(true);
    }

    const karstSpec = { ...openBase, generator: 'karst-towers-v1' as const };
    const deltaSpec = { ...openBase, generator: 'braided-delta-v1' as const };
    expect(generatorForSpec(karstSpec)).toBe(karstTowersV1Generator);
    expect(generatorForSpec(deltaSpec)).toBe(braidedDeltaV1Generator);

    const karstCtx = ringContext(karstSpec);
    expect(heightAt(karstCtx, 4, 15, 420)).toBe(
      karstTowersV1Generator.heightAt(karstCtx, 4, 15, 420),
    );
    expect(generateTile(karstCtx, { level: 0, ts: 4, tu: 0 }).heights).toEqual(
      karstTowersV1Generator.generateTile(karstCtx, { level: 0, ts: 4, tu: 0 }).heights,
    );

    const deltaCtx = ringContext(deltaSpec);
    expect(heightAt(deltaCtx, 4, 15, 420)).toBe(
      braidedDeltaV1Generator.heightAt(deltaCtx, 4, 15, 420),
    );
    expect(generateTile(deltaCtx, { level: 0, ts: 4, tu: 0 }).heights).toEqual(
      braidedDeltaV1Generator.generateTile(deltaCtx, { level: 0, ts: 4, tu: 0 }).heights,
    );
  });

  it('karst-towers-v1 generates limestone spire clusters, emerald rivers, sinkholes, smooth CDLOD shoulders, and exact s = 0 wrap', async () => {
    const openSpec = { ...openBase, generator: 'karst-towers-v1' as const };
    const ctx = ringContext(openSpec);
    const ids = ctx.materialIds;

    expect(karstTowersV1Generator.id).toBe('karst-towers-v1');
    expect(karstTowersV1Generator.supportsEnds).toEqual(['rim', 'caps']);

    let minH = Number.POSITIVE_INFINITY;
    let maxH = Number.NEGATIVE_INFINITY;
    let grassCount = 0;
    let rockCount = 0;
    let waterCount = 0;

    const totalS = 72;
    const totalU = 40;
    for (let iu = 0; iu < totalU; iu++) {
      const uNorm = -0.9 + (iu / (totalU - 1)) * 1.8;
      for (let is = 0; is < totalS; is++) {
        const sNorm = is / totalS;
        const s = karstTowersV1Generator.sampleCoarse(ctx, sNorm, uNorm);
        if (s.heightM < minH) minH = s.heightM;
        if (s.heightM > maxH) maxH = s.heightM;
        if (s.water) waterCount++;
        if (s.material === ids.grass) grassCount++;
        if (s.material === ids.rock) rockCount++;
      }
    }

    expect(minH).toBeLessThan(-3);
    expect(maxH).toBeGreaterThan(220);
    expect(grassCount).toBeGreaterThan(300);
    expect(rockCount).toBeGreaterThan(250);
    expect(waterCount).toBeGreaterThan(120);

    // Exact s = 0 / C wrap seam & tile-vs-pointwise parity
    const tiles0 = tilesAround(0, openSpec.circumferenceM);
    const hZero = karstTowersV1Generator.heightAt(ctx, 0, 0, 900);
    const hWrap = karstTowersV1Generator.heightAt(ctx, tiles0, 0, 900);
    expect(hWrap).toBe(hZero);

    const tileA = karstTowersV1Generator.generateTile(ctx, { level: 0, ts: tiles0 - 1, tu: 1 });
    const tileB = karstTowersV1Generator.generateTile(ctx, { level: 0, ts: 0, tu: 1 });
    expect(tileA.heights.length).toBe(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);
    expect(tileA.material.length).toBe(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES);
    for (let row = 1; row < TILE_HEIGHT_SAMPLES - 1; row++) {
      expect(tileA.heights[row * TILE_HEIGHT_SAMPLES + 65]).toBeCloseTo(
        tileB.heights[row * TILE_HEIGHT_SAMPLES + 1] as number,
        3,
      );
    }
    const sampleH = karstTowersV1Generator.heightAt(ctx, 0, 14, TILE_BASE_M + 11);
    expect(tileB.heights[(11 + 1) * TILE_HEIGHT_SAMPLES + (14 + 1)]).toBeCloseTo(sampleH, 2);

    // CDLOD shoulder smoothness guard (no sub-cell triangle needles on coarse L3 tiles)
    const coarseTile = karstTowersV1Generator.generateTile(ctx, { level: 3, ts: 1, tu: 0 });
    const coarseStepM = 1 << 3;
    let maxCoarseSlope = 0;
    for (let row = 1; row < TILE_HEIGHT_SAMPLES - 1; row++) {
      for (let col = 1; col < TILE_HEIGHT_SAMPLES - 1; col++) {
        const h = coarseTile.heights[row * TILE_HEIGHT_SAMPLES + col] as number;
        const hx = coarseTile.heights[row * TILE_HEIGHT_SAMPLES + (col + 1)] as number;
        const hy = coarseTile.heights[(row + 1) * TILE_HEIGHT_SAMPLES + col] as number;
        const slopeX = Math.abs(hx - h) / coarseStepM;
        const slopeY = Math.abs(hy - h) / coarseStepM;
        if (slopeX > maxCoarseSlope) maxCoarseSlope = slopeX;
        if (slopeY > maxCoarseSlope) maxCoarseSlope = slopeY;
      }
    }
    expect(maxCoarseSlope).toBeLessThan(2.2);

    // Closed O'Neill cylinder scaling stays bounded well inside radius
    const cylSpec = { ...cylinderBase, generator: 'karst-towers-v1' as const };
    const cylCtx = ringContext(cylSpec);
    const cylOverview = karstTowersV1Generator.generateOverview(cylCtx, 32, 16);
    let cylMaxH = Number.NEGATIVE_INFINITY;
    for (const h of cylOverview.heights) {
      if (h > cylMaxH) cylMaxH = h;
    }
    expect(cylMaxH).toBeGreaterThan(35);
    expect(cylMaxH).toBeLessThan(cylSpec.radiusM * 0.2);

    const ground = karstTowersV1Generator.groundFor(cylCtx);
    const gPos = { ts0: 3, s: 20, u: 1400, h: 0 };
    const gh = ground.heightAt(gPos.ts0, gPos.s, gPos.u);
    const hit = ground.sweepCapsule({ ...gPos, h: gh + 20 }, { ...gPos, h: gh - 20 }, 0.4, 1.8);
    expect(hit.hitNormal).toBeDefined();
    expect(hit.hitNormal?.[2]).toBeGreaterThan(0);

    // Rule-9 L0 tile budget: real budget 20 ms, CI cap 10x = 200 ms
    const budget = await measureBudget(
      () => {
        karstTowersV1Generator.generateTile(ctx, { level: 0, ts: 6, tu: 2 });
      },
      { rounds: 3, warmups: 1 },
    );
    console.log(
      `karst-towers-v1 L0 tile: ${budget.normalisedMs.toFixed(2)} ms after runner factor ${budget.runnerFactor.toFixed(2)} (real budget 20 ms)`,
    );
    expect(budget.normalisedMs).toBeLessThan(200);
  });

  it('braided-delta-v1 generates shallow sunlit braided channels (-1..-6 m), sand shoals, alluvial islands, and exact s = 0 wrap', async () => {
    const openSpec = { ...openBase, generator: 'braided-delta-v1' as const };
    const ctx = ringContext(openSpec);
    const ids = ctx.materialIds;

    expect(braidedDeltaV1Generator.id).toBe('braided-delta-v1');
    expect(braidedDeltaV1Generator.supportsEnds).toEqual(['rim', 'caps']);

    let minH = Number.POSITIVE_INFINITY;
    let maxH = Number.NEGATIVE_INFINITY;
    let shallowWaterCount = 0;
    let sandCount = 0;
    let grassCount = 0;

    const totalS = 72;
    const totalU = 40;
    for (let iu = 0; iu < totalU; iu++) {
      const uNorm = -0.92 + (iu / (totalU - 1)) * 1.84;
      for (let is = 0; is < totalS; is++) {
        const sNorm = is / totalS;
        const s = braidedDeltaV1Generator.sampleCoarse(ctx, sNorm, uNorm);
        if (s.heightM < minH) minH = s.heightM;
        if (s.heightM > maxH) maxH = s.heightM;
        if (s.water && s.heightM >= -10 && s.heightM <= -0.3) shallowWaterCount++;
        if (s.material === ids.sand) sandCount++;
        if (s.material === ids.grass) grassCount++;
      }
    }

    // Rich shallow turquoise bathymetry sweet spot (-10..-0.3 m) for water-caustics & sandbars
    expect(minH).toBeLessThan(-1.5);
    expect(minH).toBeGreaterThan(-15);
    expect(maxH).toBeGreaterThan(55);
    expect(shallowWaterCount).toBeGreaterThan(220);
    expect(sandCount).toBeGreaterThan(120);
    expect(grassCount).toBeGreaterThan(500);

    // Exact s = 0 / C wrap seam & C0 continuity across s = -0.01 vs +0.01 (guards oxbow phaseA * 0.5 wrap)
    const tiles0 = tilesAround(0, openSpec.circumferenceM);
    const hZero = braidedDeltaV1Generator.heightAt(ctx, 0, 0, 600);
    const hWrap = braidedDeltaV1Generator.heightAt(ctx, tiles0, 0, 600);
    expect(hWrap).toBe(hZero);
    for (let iu = 0; iu < 24; iu++) {
      const uM = (-0.85 + (iu / 23) * 1.7) * ctx.halfWidthM;
      const hLeft = braidedDeltaV1Generator.heightAt(ctx, tiles0 - 1, TILE_BASE_M - 0.01, uM);
      const hRight = braidedDeltaV1Generator.heightAt(ctx, 0, 0.01, uM);
      expect(Math.abs(hRight - hLeft)).toBeLessThan(0.25);
    }

    const tileA = braidedDeltaV1Generator.generateTile(ctx, { level: 0, ts: tiles0 - 1, tu: 0 });
    const tileB = braidedDeltaV1Generator.generateTile(ctx, { level: 0, ts: 0, tu: 0 });
    for (let row = 1; row < TILE_HEIGHT_SAMPLES - 1; row++) {
      expect(tileA.heights[row * TILE_HEIGHT_SAMPLES + 65]).toBeCloseTo(
        tileB.heights[row * TILE_HEIGHT_SAMPLES + 1] as number,
        3,
      );
    }
    const sampleH = braidedDeltaV1Generator.heightAt(ctx, 0, 18, 10);
    expect(tileB.heights[(10 + 1) * TILE_HEIGHT_SAMPLES + (18 + 1)]).toBeCloseTo(sampleH, 2);

    // Closed O'Neill cylinder scaling stays bounded well inside radius & continuous across s = 0 / C
    const cylSpec = { ...cylinderBase, generator: 'braided-delta-v1' as const };
    const cylCtx = ringContext(cylSpec);
    const cylTiles0 = tilesAround(0, cylSpec.circumferenceM);
    for (let iu = 0; iu < 16; iu++) {
      const uM = (-0.8 + (iu / 15) * 1.6) * cylCtx.halfWidthM;
      const hLeft = braidedDeltaV1Generator.heightAt(cylCtx, cylTiles0 - 1, TILE_BASE_M - 0.01, uM);
      const hRight = braidedDeltaV1Generator.heightAt(cylCtx, 0, 0.01, uM);
      expect(Math.abs(hRight - hLeft)).toBeLessThan(0.25);
    }
    const cylOverview = braidedDeltaV1Generator.generateOverview(cylCtx, 32, 16);
    let cylMaxH = Number.NEGATIVE_INFINITY;
    for (const h of cylOverview.heights) {
      if (h > cylMaxH) cylMaxH = h;
    }
    expect(cylMaxH).toBeGreaterThan(25);
    expect(cylMaxH).toBeLessThan(cylSpec.radiusM * 0.15);

    const ground = braidedDeltaV1Generator.groundFor(cylCtx);
    const gPos = { ts0: 2, s: 14, u: 800, h: 0 };
    const gh = ground.heightAt(gPos.ts0, gPos.s, gPos.u);
    const hit = ground.sweepCapsule({ ...gPos, h: gh + 20 }, { ...gPos, h: gh - 20 }, 0.4, 1.8);
    expect(hit.hitNormal).toBeDefined();
    expect(hit.hitNormal?.[2]).toBeGreaterThan(0);

    // Rule-9 L0 tile budget: real budget 20 ms, CI cap 10x = 200 ms
    const budget = await measureBudget(
      () => {
        braidedDeltaV1Generator.generateTile(ctx, { level: 0, ts: 5, tu: 1 });
      },
      { rounds: 3, warmups: 1 },
    );
    console.log(
      `braided-delta-v1 L0 tile: ${budget.normalisedMs.toFixed(2)} ms after runner factor ${budget.runnerFactor.toFixed(2)} (real budget 20 ms)`,
    );
    expect(budget.normalisedMs).toBeLessThan(200);
  });

  it('preserves non-PoT coarse-LOD tiles on islandThree L7 ts = 2 without premature wrapping (#2875, #2928)', () => {
    for (const gen of [karstTowersV1Generator, braidedDeltaV1Generator]) {
      const cylSpec = {
        ...cylinderBase,
        generator: gen.id as 'karst-towers-v1' | 'braided-delta-v1',
      };
      const cylCtx = ringContext(cylSpec);
      expect(cylCtx.tilesAround0 % (1 << 7)).not.toBe(0);

      const tileL7Ts2 = gen.generateTile(cylCtx, { level: 7, ts: 2, tu: 0 });
      const tileL7Ts0 = gen.generateTile(cylCtx, { level: 7, ts: 0, tu: 0 });
      const expectedTs0 = 2 * (1 << 7); // 256
      const pointAt2 = gen.heightAt(cylCtx, expectedTs0, 0, 0, 1);
      const tileOrigin = tileL7Ts2.heights[TILE_HEIGHT_SAMPLES + 1] as number;
      expect(tileOrigin).toBeCloseTo(pointAt2, 2);

      let maxDiff = 0;
      for (let i = 0; i < tileL7Ts2.heights.length; i++) {
        maxDiff = Math.max(
          maxDiff,
          Math.abs((tileL7Ts2.heights[i] ?? 0) - (tileL7Ts0.heights[i] ?? 0)),
        );
      }
      expect(maxDiff).toBeGreaterThan(0.5);
    }
  });
});

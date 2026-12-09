// Tests for pluggable world generators: `desert-dunes-v1` & `glacial-icecap-v1` (#2219).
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
import { heightAt, octavesForLevel } from '../terrain/layers.ts';
import { generateTile } from '../terrain/tile.ts';
import { desertDunesV1Generator } from './desert-dunes-v1.ts';
import { glacialIcecapV1Generator } from './glacial-icecap-v1.ts';
import { generatorForSpec, hasWorldGenerator, listWorldGenerators } from './registry.ts';

describe('pluggable world generators: desert-dunes-v1 & glacial-icecap-v1 (#2219)', () => {
  const openBase = ringSpecFromName('velvet-ridge', { ringClass: 'bishop' }).spec;
  const cylinderBase = ringSpecFromName('velvet-ridge', cylinderPresets.islandThree).spec;

  it('registers desert-dunes-v1 & glacial-icecap-v1 alongside all 11 built-in generators and dispatches live', () => {
    const ids = listWorldGenerators().map((g) => g.id);
    expect(ids.length).toBeGreaterThanOrEqual(11);
    for (const expected of [
      'alpine-fjord-v1',
      'archipelago-v1',
      'canyon-rift-v1',
      'coral-atoll-v1',
      'desert-dunes-v1',
      'glacial-icecap-v1',
      'oneill-banded-v1',
      'oneill-habitat-v1',
      'ring-v1',
      'terraced-garden-v1',
      'volcanic-caldera-v1',
    ]) {
      expect(ids).toContain(expected);
      expect(hasWorldGenerator(expected)).toBe(true);
    }

    const dunesSpec = { ...openBase, generator: 'desert-dunes-v1' as const };
    const iceSpec = { ...openBase, generator: 'glacial-icecap-v1' as const };
    expect(generatorForSpec(dunesSpec)).toBe(desertDunesV1Generator);
    expect(generatorForSpec(iceSpec)).toBe(glacialIcecapV1Generator);

    const dunesCtx = ringContext(dunesSpec);
    expect(heightAt(dunesCtx, 3, 12, 600)).toBe(
      desertDunesV1Generator.heightAt(dunesCtx, 3, 12, 600),
    );
    expect(generateTile(dunesCtx, { level: 0, ts: 3, tu: 0 }).heights).toEqual(
      desertDunesV1Generator.generateTile(dunesCtx, { level: 0, ts: 3, tu: 0 }).heights,
    );

    const iceCtx = ringContext(iceSpec);
    expect(heightAt(iceCtx, 3, 12, 600)).toBe(
      glacialIcecapV1Generator.heightAt(iceCtx, 3, 12, 600),
    );
    expect(generateTile(iceCtx, { level: 0, ts: 3, tu: 0 }).heights).toEqual(
      glacialIcecapV1Generator.generateTile(iceCtx, { level: 0, ts: 3, tu: 0 }).heights,
    );
  });

  it('desert-dunes-v1 generates asymmetric sand ergs, yardang mesas, emerald oasis pools, cylinder scaling, and exact s = 0 wrap', async () => {
    const openSpec = { ...openBase, generator: 'desert-dunes-v1' as const };
    const ctx = ringContext(openSpec);
    const ids = ctx.materialIds;

    expect(desertDunesV1Generator.id).toBe('desert-dunes-v1');
    expect(desertDunesV1Generator.supportsEnds).toEqual(['rim', 'caps']);

    let minH = Number.POSITIVE_INFINITY;
    let maxH = Number.NEGATIVE_INFINITY;
    let sandCount = 0;
    let rockCount = 0;
    let oasisWaterCount = 0;
    let oasisGrassCount = 0;

    const totalS = 72;
    const totalU = 40;
    for (let iu = 0; iu < totalU; iu++) {
      const uNorm = -0.9 + (iu / (totalU - 1)) * 1.8;
      for (let is = 0; is < totalS; is++) {
        const sNorm = is / totalS;
        const s = desertDunesV1Generator.sampleCoarse(ctx, sNorm, uNorm);
        if (s.heightM < minH) minH = s.heightM;
        if (s.heightM > maxH) maxH = s.heightM;
        if (s.water) oasisWaterCount++;
        if (s.material === ids.sand) sandCount++;
        if (s.material === ids.rock) rockCount++;
        if (s.material === ids.grass) oasisGrassCount++;
      }
    }

    expect(minH).toBeLessThan(-2);
    expect(maxH).toBeGreaterThan(120);
    expect(sandCount).toBeGreaterThan(totalS * totalU * 0.55);
    expect(rockCount).toBeGreaterThan(50);
    expect(oasisWaterCount).toBeGreaterThan(10);
    expect(oasisGrassCount).toBeGreaterThan(5);

    // Exact s = 0 / C wrap seam & tile-vs-pointwise parity
    const tiles0 = tilesAround(0, openSpec.circumferenceM);
    const hZero = desertDunesV1Generator.heightAt(ctx, 0, 0, 1200);
    const hWrap = desertDunesV1Generator.heightAt(ctx, tiles0, 0, 1200);
    expect(hWrap).toBe(hZero);

    const tileA = desertDunesV1Generator.generateTile(ctx, { level: 0, ts: tiles0 - 1, tu: 0 });
    const tileB = desertDunesV1Generator.generateTile(ctx, { level: 0, ts: 0, tu: 0 });
    expect(tileA.heights.length).toBe(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);
    expect(tileA.material.length).toBe(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES);
    for (let row = 1; row < TILE_HEIGHT_SAMPLES - 1; row++) {
      expect(tileA.heights[row * TILE_HEIGHT_SAMPLES + 65]).toBeCloseTo(
        tileB.heights[row * TILE_HEIGHT_SAMPLES + 1] as number,
        3,
      );
    }
    const sampleH = desertDunesV1Generator.heightAt(ctx, 0, 15, 9);
    expect(tileB.heights[(9 + 1) * TILE_HEIGHT_SAMPLES + (15 + 1)]).toBeCloseTo(sampleH, 2);

    // Closed O'Neill cylinder scaling stays bounded well inside radius
    const cylSpec = { ...cylinderBase, generator: 'desert-dunes-v1' as const };
    const cylCtx = ringContext(cylSpec);
    const cylOverview = desertDunesV1Generator.generateOverview(cylCtx, 32, 16);
    let cylMaxH = Number.NEGATIVE_INFINITY;
    for (const h of cylOverview.heights) {
      if (h > cylMaxH) cylMaxH = h;
    }
    expect(cylMaxH).toBeGreaterThan(40);
    expect(cylMaxH).toBeLessThan(cylSpec.radiusM * 0.2);

    const ground = desertDunesV1Generator.groundFor(cylCtx);
    const gPos = { ts0: 4, s: 12, u: 1600, h: 0 };
    const gh = ground.heightAt(gPos.ts0, gPos.s, gPos.u);
    const hit = ground.sweepCapsule({ ...gPos, h: gh + 20 }, { ...gPos, h: gh - 20 }, 0.4, 1.8);
    expect(hit.hitNormal).toBeDefined();
    expect(hit.hitNormal?.[2]).toBeGreaterThan(0);

    // Rule-9 L0 tile budget: real budget 20 ms, CI cap 10x = 200 ms
    const budget = await measureBudget(
      () => {
        desertDunesV1Generator.generateTile(ctx, { level: 0, ts: 7, tu: 2 });
      },
      { rounds: 3, warmups: 1 },
    );
    console.log(
      `desert-dunes-v1 L0 tile: ${budget.normalisedMs.toFixed(2)} ms after runner factor ${budget.runnerFactor.toFixed(2)} (real budget 20 ms)`,
    );
    expect(budget.normalisedMs).toBeLessThan(200);
  });

  it('glacial-icecap-v1 generates polar ice-dome plateaus, granite nunatak spires, meltwater outlet bays, and exact s = 0 wrap', async () => {
    const openSpec = { ...openBase, generator: 'glacial-icecap-v1' as const };
    const ctx = ringContext(openSpec);
    const ids = ctx.materialIds;

    expect(glacialIcecapV1Generator.id).toBe('glacial-icecap-v1');
    expect(glacialIcecapV1Generator.supportsEnds).toEqual(['rim', 'caps']);

    let minH = Number.POSITIVE_INFINITY;
    let maxH = Number.NEGATIVE_INFINITY;
    let snowCount = 0;
    let nunatakRockCount = 0;
    let waterCount = 0;

    const totalS = 72;
    const totalU = 40;
    for (let iu = 0; iu < totalU; iu++) {
      const uNorm = -0.94 + (iu / (totalU - 1)) * 1.88;
      for (let is = 0; is < totalS; is++) {
        const sNorm = is / totalS;
        const s = glacialIcecapV1Generator.sampleCoarse(ctx, sNorm, uNorm);
        if (s.heightM < minH) minH = s.heightM;
        if (s.heightM > maxH) maxH = s.heightM;
        if (s.water) waterCount++;
        if (s.material === ids.snow) snowCount++;
        if (s.material === ids.rock) nunatakRockCount++;
      }
    }

    expect(minH).toBeLessThan(-50);
    expect(maxH).toBeGreaterThan(320);
    expect(snowCount).toBeGreaterThan(totalS * totalU * 0.45);
    expect(nunatakRockCount).toBeGreaterThan(30);
    expect(waterCount).toBeGreaterThan(150);

    // Exact s = 0 / C wrap seam & tile-vs-pointwise parity
    const tiles0 = tilesAround(0, openSpec.circumferenceM);
    const hZero = glacialIcecapV1Generator.heightAt(ctx, 0, 0, 1200);
    const hWrap = glacialIcecapV1Generator.heightAt(ctx, tiles0, 0, 1200);
    expect(hWrap).toBe(hZero);

    const tileA = glacialIcecapV1Generator.generateTile(ctx, { level: 0, ts: tiles0 - 1, tu: 2 });
    const tileB = glacialIcecapV1Generator.generateTile(ctx, { level: 0, ts: 0, tu: 2 });
    for (let row = 1; row < TILE_HEIGHT_SAMPLES - 1; row++) {
      expect(tileA.heights[row * TILE_HEIGHT_SAMPLES + 65]).toBeCloseTo(
        tileB.heights[row * TILE_HEIGHT_SAMPLES + 1] as number,
        3,
      );
    }
    const sampleH = glacialIcecapV1Generator.heightAt(ctx, 0, 12, 2 * TILE_BASE_M + 8);
    expect(tileB.heights[(8 + 1) * TILE_HEIGHT_SAMPLES + (12 + 1)]).toBeCloseTo(sampleH, 2);

    // Broad-shouldered nunataks: pin max peak-to-neighbor slope gradient across coarse CDLOD (L3, 8 m)
    // and fine (L0, 1 m) tiles so foreground granite massifs never collapse into razor-thin needles.
    const coarseTile = glacialIcecapV1Generator.generateTile(ctx, { level: 3, ts: 2, tu: 0 });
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
    expect(maxCoarseSlope).toBeLessThan(1.75);

    let maxFineSlope = 0;
    for (let row = 1; row < TILE_HEIGHT_SAMPLES - 1; row++) {
      for (let col = 1; col < TILE_HEIGHT_SAMPLES - 1; col++) {
        const h = tileB.heights[row * TILE_HEIGHT_SAMPLES + col] as number;
        const hx = tileB.heights[row * TILE_HEIGHT_SAMPLES + (col + 1)] as number;
        const hy = tileB.heights[(row + 1) * TILE_HEIGHT_SAMPLES + col] as number;
        const slopeX = Math.abs(hx - h);
        const slopeY = Math.abs(hy - h);
        if (slopeX > maxFineSlope) maxFineSlope = slopeX;
        if (slopeY > maxFineSlope) maxFineSlope = slopeY;
      }
    }
    expect(maxFineSlope).toBeLessThan(2.0);

    // Closed O'Neill cylinder scaling stays bounded well inside radius
    const cylSpec = { ...cylinderBase, generator: 'glacial-icecap-v1' as const };
    const cylCtx = ringContext(cylSpec);
    const cylOverview = glacialIcecapV1Generator.generateOverview(cylCtx, 32, 16);
    let cylMaxH = Number.NEGATIVE_INFINITY;
    for (const h of cylOverview.heights) {
      if (h > cylMaxH) cylMaxH = h;
    }
    expect(cylMaxH).toBeGreaterThan(45);
    expect(cylMaxH).toBeLessThan(cylSpec.radiusM * 0.25);

    const ground = glacialIcecapV1Generator.groundFor(cylCtx);
    const gPos = { ts0: 2, s: 18, u: 1200, h: 0 };
    const gh = ground.heightAt(gPos.ts0, gPos.s, gPos.u);
    const hit = ground.sweepCapsule({ ...gPos, h: gh + 20 }, { ...gPos, h: gh - 20 }, 0.4, 1.8);
    expect(hit.hitNormal).toBeDefined();
    expect(hit.hitNormal?.[2]).toBeGreaterThan(0);

    // Rule-9 L0 tile budget: real budget 20 ms, CI cap 10x = 200 ms
    const budget = await measureBudget(
      () => {
        glacialIcecapV1Generator.generateTile(ctx, { level: 0, ts: 5, tu: 3 });
      },
      { rounds: 3, warmups: 1 },
    );
    console.log(
      `glacial-icecap-v1 L0 tile: ${budget.normalisedMs.toFixed(2)} ms after runner factor ${budget.runnerFactor.toFixed(2)} (real budget 20 ms)`,
    );
    expect(budget.normalisedMs).toBeLessThan(200);
  });

  it('preserves distinct non-PoT coarse-LOD tiles (islandThree level 7 ts = 2 vs ts = 0) without modular aliasing (#2840)', () => {
    for (const gen of [desertDunesV1Generator, glacialIcecapV1Generator]) {
      const cylSpec = { ...cylinderBase, generator: gen.id };
      const cylCtx = ringContext(cylSpec);
      expect(cylCtx.tilesAround0).toBe(320);

      const tile0 = gen.generateTile(cylCtx, { level: 7, ts: 0, tu: 0 });
      const tile2 = gen.generateTile(cylCtx, { level: 7, ts: 2, tu: 0 });
      const expectedAt2 = gen.heightAt(cylCtx, 2 * 128, 0, 0, octavesForLevel(7));
      const tile2OriginH = tile2.heights[1 * TILE_HEIGHT_SAMPLES + 1] as number;
      expect(tile2OriginH).toBeCloseTo(expectedAt2, 2);

      let maxDiff = 0;
      for (let i = 0; i < tile0.heights.length; i++) {
        const d = Math.abs((tile2.heights[i] as number) - (tile0.heights[i] as number));
        if (d > maxDiff) maxDiff = d;
      }
      expect(maxDiff).toBeGreaterThan(1);
    }
  });
});

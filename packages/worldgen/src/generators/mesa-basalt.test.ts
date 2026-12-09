// Tests for pluggable world generators: `mesa-buttes-v1` & `basalt-columns-v1` (#2219).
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
import { basaltColumnsV1Generator } from './basalt-columns-v1.ts';
import { mesaButtesV1Generator } from './mesa-buttes-v1.ts';
import { generatorForSpec, hasWorldGenerator, listWorldGenerators } from './registry.ts';

function maxTileSlope(heights: Float32Array, stepM: number): number {
  let maxSlope = 0;
  for (let row = 1; row < TILE_HEIGHT_SAMPLES - 1; row++) {
    for (let col = 1; col < TILE_HEIGHT_SAMPLES - 1; col++) {
      const h = heights[row * TILE_HEIGHT_SAMPLES + col] as number;
      const hx = heights[row * TILE_HEIGHT_SAMPLES + (col + 1)] as number;
      const hy = heights[(row + 1) * TILE_HEIGHT_SAMPLES + col] as number;
      const sx = Math.abs(hx - h) / stepM;
      const sy = Math.abs(hy - h) / stepM;
      if (sx > maxSlope) maxSlope = sx;
      if (sy > maxSlope) maxSlope = sy;
    }
  }
  return maxSlope;
}

describe('pluggable world generators: mesa-buttes-v1 & basalt-columns-v1 (#2219)', () => {
  const openBase = ringSpecFromName('red-canyon', { ringClass: 'bishop' }).spec;
  const cylinderBase = ringSpecFromName('red-canyon', cylinderPresets.islandThree).spec;

  it('registers mesa-buttes-v1 & basalt-columns-v1 alongside all 15 built-in generators and dispatches live', () => {
    const ids = listWorldGenerators().map((g) => g.id);
    expect(ids.length).toBeGreaterThanOrEqual(15);
    for (const expected of [
      'alpine-fjord-v1',
      'archipelago-v1',
      'basalt-columns-v1',
      'braided-delta-v1',
      'canyon-rift-v1',
      'coral-atoll-v1',
      'desert-dunes-v1',
      'glacial-icecap-v1',
      'karst-towers-v1',
      'mesa-buttes-v1',
      'oneill-banded-v1',
      'oneill-habitat-v1',
      'ring-v1',
      'terraced-garden-v1',
      'volcanic-caldera-v1',
    ]) {
      expect(ids).toContain(expected);
      expect(hasWorldGenerator(expected)).toBe(true);
    }

    const mesaSpec = { ...openBase, generator: 'mesa-buttes-v1' as const };
    const basaltSpec = { ...openBase, generator: 'basalt-columns-v1' as const };
    expect(generatorForSpec(mesaSpec)).toBe(mesaButtesV1Generator);
    expect(generatorForSpec(basaltSpec)).toBe(basaltColumnsV1Generator);

    const mesaCtx = ringContext(mesaSpec);
    expect(heightAt(mesaCtx, 3, 18, 520)).toBe(mesaButtesV1Generator.heightAt(mesaCtx, 3, 18, 520));
    expect(generateTile(mesaCtx, { level: 0, ts: 3, tu: 0 }).heights).toEqual(
      mesaButtesV1Generator.generateTile(mesaCtx, { level: 0, ts: 3, tu: 0 }).heights,
    );

    const basaltCtx = ringContext(basaltSpec);
    expect(heightAt(basaltCtx, 3, 18, 520)).toBe(
      basaltColumnsV1Generator.heightAt(basaltCtx, 3, 18, 520),
    );
    expect(generateTile(basaltCtx, { level: 0, ts: 3, tu: 0 }).heights).toEqual(
      basaltColumnsV1Generator.generateTile(basaltCtx, { level: 0, ts: 3, tu: 0 }).heights,
    );
  });

  it('mesa-buttes-v1 generates stratified red-rock mesas, arroyos, oasis basins, smooth CDLOD shoulders, and exact s = 0 wrap', async () => {
    const openSpec = { ...openBase, generator: 'mesa-buttes-v1' as const };
    const ctx = ringContext(openSpec);
    const ids = ctx.materialIds;

    expect(mesaButtesV1Generator.id).toBe('mesa-buttes-v1');
    expect(mesaButtesV1Generator.supportsEnds).toEqual(['rim', 'caps']);

    let minH = Number.POSITIVE_INFINITY;
    let maxH = Number.NEGATIVE_INFINITY;
    let sandCount = 0;
    let rockCount = 0;
    let oasisWaterCount = 0;

    const totalS = 72;
    const totalU = 40;
    for (let iu = 0; iu < totalU; iu++) {
      const uNorm = -0.9 + (iu / (totalU - 1)) * 1.8;
      for (let is = 0; is < totalS; is++) {
        const sNorm = is / totalS;
        const s = mesaButtesV1Generator.sampleCoarse(ctx, sNorm, uNorm);
        if (s.heightM < minH) minH = s.heightM;
        if (s.heightM > maxH) maxH = s.heightM;
        if (s.water) oasisWaterCount++;
        if (s.material === ids.sand) sandCount++;
        if (s.material === ids.rock) rockCount++;
      }
    }

    expect(minH).toBeLessThan(-1);
    expect(maxH).toBeGreaterThan(220);
    expect(sandCount).toBeGreaterThan(400);
    expect(rockCount).toBeGreaterThan(400);
    expect(oasisWaterCount).toBeGreaterThan(5);

    // Exact s = 0 / C wrap seam & 24-slice open-ring C0 continuity
    const tiles0 = tilesAround(0, openSpec.circumferenceM);
    const hZero = mesaButtesV1Generator.heightAt(ctx, 0, 0, 700);
    const hWrap = mesaButtesV1Generator.heightAt(ctx, tiles0, 0, 700);
    expect(hWrap).toBe(hZero);
    for (let iu = 0; iu < 24; iu++) {
      const uM = (-0.85 + (iu / 23) * 1.7) * ctx.halfWidthM;
      const hLeft = mesaButtesV1Generator.heightAt(ctx, tiles0 - 1, TILE_BASE_M - 0.01, uM);
      const hRight = mesaButtesV1Generator.heightAt(ctx, 0, 0.01, uM);
      expect(Math.abs(hRight - hLeft)).toBeLessThan(0.25);
    }

    // Tile seam parity, pointwise parity & CDLOD L3/L0 slope guards
    const tileA = mesaButtesV1Generator.generateTile(ctx, { level: 0, ts: tiles0 - 1, tu: 0 });
    const tileB = mesaButtesV1Generator.generateTile(ctx, { level: 0, ts: 0, tu: 0 });
    expect(tileA.heights.length).toBe(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);
    expect(tileA.material.length).toBe(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES);
    for (let row = 1; row < TILE_HEIGHT_SAMPLES - 1; row++) {
      expect(tileA.heights[row * TILE_HEIGHT_SAMPLES + 65]).toBeCloseTo(
        tileB.heights[row * TILE_HEIGHT_SAMPLES + 1] as number,
        3,
      );
    }
    const sampleH = mesaButtesV1Generator.heightAt(ctx, 0, 16, 12);
    expect(tileB.heights[(12 + 1) * TILE_HEIGHT_SAMPLES + (16 + 1)]).toBeCloseTo(sampleH, 2);

    const coarseTile = mesaButtesV1Generator.generateTile(ctx, { level: 3, ts: 2, tu: 0 });
    expect(maxTileSlope(coarseTile.heights, 1 << 3)).toBeLessThan(2.0);
    expect(maxTileSlope(tileB.heights, 1)).toBeLessThan(2.2);

    // Closed O'Neill cylinder scaling + 16-slice C0 wrap continuity + capsule sweep
    const cylSpec = { ...cylinderBase, generator: 'mesa-buttes-v1' as const };
    const cylCtx = ringContext(cylSpec);
    // Non-PoT tilesAround0 (islandThree: 320 tiles) must not mis-wrap coarse LOD level 7 (step 128)
    const l7Step = 1 << 7;
    const cylCoarseTile = mesaButtesV1Generator.generateTile(cylCtx, { level: 7, ts: 2, tu: 0 });
    const l7Col = 14;
    const l7Row = 10;
    const l7OffsetS = l7Col * l7Step;
    const l7Ts0 = 2 * l7Step + Math.floor(l7OffsetS / TILE_BASE_M);
    const l7S = l7OffsetS % TILE_BASE_M;
    expect(cylCoarseTile.heights[(l7Row + 1) * TILE_HEIGHT_SAMPLES + (l7Col + 1)]).toBeCloseTo(
      mesaButtesV1Generator.heightAt(cylCtx, l7Ts0, l7S, l7Row * l7Step, octavesForLevel(7)),
      2,
    );
    const cylTiles0 = tilesAround(0, cylSpec.circumferenceM);
    for (let iu = 0; iu < 16; iu++) {
      const uM = (-0.8 + (iu / 15) * 1.6) * cylCtx.halfWidthM;
      const hLeft = mesaButtesV1Generator.heightAt(cylCtx, cylTiles0 - 1, TILE_BASE_M - 0.01, uM);
      const hRight = mesaButtesV1Generator.heightAt(cylCtx, 0, 0.01, uM);
      expect(Math.abs(hRight - hLeft)).toBeLessThan(0.25);
    }
    const cylOverview = mesaButtesV1Generator.generateOverview(cylCtx, 32, 16);
    let cylMaxH = Number.NEGATIVE_INFINITY;
    for (const h of cylOverview.heights) {
      if (h > cylMaxH) cylMaxH = h;
    }
    expect(cylMaxH).toBeGreaterThan(30);
    expect(cylMaxH).toBeLessThan(cylSpec.radiusM * 0.2);

    const ground = mesaButtesV1Generator.groundFor(cylCtx);
    const gPos = { ts0: 2, s: 12, u: 1000, h: 0 };
    const gh = ground.heightAt(gPos.ts0, gPos.s, gPos.u);
    const hit = ground.sweepCapsule({ ...gPos, h: gh + 20 }, { ...gPos, h: gh - 20 }, 0.4, 1.8);
    expect(hit.hitNormal).toBeDefined();
    expect(hit.hitNormal?.[2]).toBeGreaterThan(0);

    // Rule-9 L0 tile budget: real budget 20 ms, CI cap 10x = 200 ms
    const budget = await measureBudget(
      () => {
        mesaButtesV1Generator.generateTile(ctx, { level: 0, ts: 5, tu: 1 });
      },
      { rounds: 3, warmups: 1 },
    );
    console.log(
      `mesa-buttes-v1 L0 tile: ${budget.normalisedMs.toFixed(2)} ms after runner factor ${budget.runnerFactor.toFixed(2)} (real budget 20 ms)`,
    );
    expect(budget.normalisedMs).toBeLessThan(200);
  });

  it('basalt-columns-v1 generates coastal basalt headlands, stepped shelves, sea-stacks, coves, smooth CDLOD slopes, and exact s = 0 wrap', async () => {
    const openSpec = { ...openBase, generator: 'basalt-columns-v1' as const };
    const ctx = ringContext(openSpec);
    const ids = ctx.materialIds;

    expect(basaltColumnsV1Generator.id).toBe('basalt-columns-v1');
    expect(basaltColumnsV1Generator.supportsEnds).toEqual(['rim', 'caps']);

    let minH = Number.POSITIVE_INFINITY;
    let maxH = Number.NEGATIVE_INFINITY;
    let waterCount = 0;
    let rockCount = 0;
    let grassCount = 0;

    const totalS = 72;
    const totalU = 40;
    for (let iu = 0; iu < totalU; iu++) {
      const uNorm = -0.92 + (iu / (totalU - 1)) * 1.84;
      for (let is = 0; is < totalS; is++) {
        const sNorm = is / totalS;
        const s = basaltColumnsV1Generator.sampleCoarse(ctx, sNorm, uNorm);
        if (s.heightM < minH) minH = s.heightM;
        if (s.heightM > maxH) maxH = s.heightM;
        if (s.water) waterCount++;
        if (s.material === ids.rock) rockCount++;
        if (s.material === ids.grass) grassCount++;
      }
    }

    expect(minH).toBeLessThan(-6);
    expect(maxH).toBeGreaterThan(180);
    expect(waterCount).toBeGreaterThan(400);
    expect(rockCount).toBeGreaterThan(200);
    expect(grassCount).toBeGreaterThan(300);

    // Exact s = 0 / C wrap seam & 24-slice open-ring C0 continuity
    const tiles0 = tilesAround(0, openSpec.circumferenceM);
    const hZero = basaltColumnsV1Generator.heightAt(ctx, 0, 0, 800);
    const hWrap = basaltColumnsV1Generator.heightAt(ctx, tiles0, 0, 800);
    expect(hWrap).toBe(hZero);
    for (let iu = 0; iu < 24; iu++) {
      const uM = (-0.85 + (iu / 23) * 1.7) * ctx.halfWidthM;
      const hLeft = basaltColumnsV1Generator.heightAt(ctx, tiles0 - 1, TILE_BASE_M - 0.01, uM);
      const hRight = basaltColumnsV1Generator.heightAt(ctx, 0, 0.01, uM);
      expect(Math.abs(hRight - hLeft)).toBeLessThan(0.25);
    }

    // Tile seam parity, pointwise parity & CDLOD L3/L0 slope guards
    const tileA = basaltColumnsV1Generator.generateTile(ctx, { level: 0, ts: tiles0 - 1, tu: 2 });
    const tileB = basaltColumnsV1Generator.generateTile(ctx, { level: 0, ts: 0, tu: 2 });
    for (let row = 1; row < TILE_HEIGHT_SAMPLES - 1; row++) {
      expect(tileA.heights[row * TILE_HEIGHT_SAMPLES + 65]).toBeCloseTo(
        tileB.heights[row * TILE_HEIGHT_SAMPLES + 1] as number,
        3,
      );
    }
    const sampleH = basaltColumnsV1Generator.heightAt(ctx, 0, 14, 2 * TILE_BASE_M + 10);
    expect(tileB.heights[(10 + 1) * TILE_HEIGHT_SAMPLES + (14 + 1)]).toBeCloseTo(sampleH, 2);

    const coarseTile = basaltColumnsV1Generator.generateTile(ctx, { level: 3, ts: 2, tu: 1 });
    expect(maxTileSlope(coarseTile.heights, 1 << 3)).toBeLessThan(2.0);
    expect(maxTileSlope(tileB.heights, 1)).toBeLessThan(2.2);

    // Closed O'Neill cylinder scaling + 16-slice C0 wrap continuity + capsule sweep
    const cylSpec = { ...cylinderBase, generator: 'basalt-columns-v1' as const };
    const cylCtx = ringContext(cylSpec);
    // Non-PoT tilesAround0 (islandThree: 320 tiles) must not mis-wrap coarse LOD level 7 (step 128)
    const l7Step = 1 << 7;
    const cylCoarseTile = basaltColumnsV1Generator.generateTile(cylCtx, { level: 7, ts: 2, tu: 0 });
    const l7Col = 14;
    const l7Row = 10;
    const l7OffsetS = l7Col * l7Step;
    const l7Ts0 = 2 * l7Step + Math.floor(l7OffsetS / TILE_BASE_M);
    const l7S = l7OffsetS % TILE_BASE_M;
    expect(cylCoarseTile.heights[(l7Row + 1) * TILE_HEIGHT_SAMPLES + (l7Col + 1)]).toBeCloseTo(
      basaltColumnsV1Generator.heightAt(cylCtx, l7Ts0, l7S, l7Row * l7Step, octavesForLevel(7)),
      2,
    );
    const cylTiles0 = tilesAround(0, cylSpec.circumferenceM);
    for (let iu = 0; iu < 16; iu++) {
      const uM = (-0.8 + (iu / 15) * 1.6) * cylCtx.halfWidthM;
      const hLeft = basaltColumnsV1Generator.heightAt(
        cylCtx,
        cylTiles0 - 1,
        TILE_BASE_M - 0.01,
        uM,
      );
      const hRight = basaltColumnsV1Generator.heightAt(cylCtx, 0, 0.01, uM);
      expect(Math.abs(hRight - hLeft)).toBeLessThan(0.25);
    }
    const cylOverview = basaltColumnsV1Generator.generateOverview(cylCtx, 32, 16);
    let cylMaxH = Number.NEGATIVE_INFINITY;
    for (const h of cylOverview.heights) {
      if (h > cylMaxH) cylMaxH = h;
    }
    expect(cylMaxH).toBeGreaterThan(25);
    expect(cylMaxH).toBeLessThan(cylSpec.radiusM * 0.2);

    const ground = basaltColumnsV1Generator.groundFor(cylCtx);
    const gPos = { ts0: 3, s: 16, u: 1200, h: 0 };
    const gh = ground.heightAt(gPos.ts0, gPos.s, gPos.u);
    const hit = ground.sweepCapsule({ ...gPos, h: gh + 20 }, { ...gPos, h: gh - 20 }, 0.4, 1.8);
    expect(hit.hitNormal).toBeDefined();
    expect(hit.hitNormal?.[2]).toBeGreaterThan(0);

    // Rule-9 L0 tile budget: real budget 20 ms, CI cap 10x = 200 ms
    const budget = await measureBudget(
      () => {
        basaltColumnsV1Generator.generateTile(ctx, { level: 0, ts: 6, tu: 2 });
      },
      { rounds: 3, warmups: 1 },
    );
    console.log(
      `basalt-columns-v1 L0 tile: ${budget.normalisedMs.toFixed(2)} ms after runner factor ${budget.runnerFactor.toFixed(2)} (real budget 20 ms)`,
    );
    expect(budget.normalisedMs).toBeLessThan(200);
  });
});

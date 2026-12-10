// Tests for pluggable world generators: `sea-stacks-v1` & `limestone-cenotes-v1` (#2219).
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
import { limestoneCenotesV1Generator } from './limestone-cenotes-v1.ts';
import { generatorForSpec, hasWorldGenerator, listWorldGenerators } from './registry.ts';
import { seaStacksV1Generator } from './sea-stacks-v1.ts';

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

describe('pluggable world generators: sea-stacks-v1 & limestone-cenotes-v1 (#2219)', () => {
  const openBase = ringSpecFromName('big-sur-yucatan', { ringClass: 'bishop' }).spec;
  const cylinderBase = ringSpecFromName('big-sur-yucatan', cylinderPresets.islandThree).spec;

  it('registers sea-stacks-v1 & limestone-cenotes-v1 alongside all 22 built-in generators and dispatches live', () => {
    const ids = listWorldGenerators().map((g) => g.id);
    expect(ids.length).toBeGreaterThanOrEqual(22);
    for (const expected of [
      'alpine-fjord-v1',
      'archipelago-v1',
      'badlands-hoodoos-v1',
      'basalt-columns-v1',
      'braided-delta-v1',
      'canyon-rift-v1',
      'cloud-forest-v1',
      'coral-atoll-v1',
      'desert-dunes-v1',
      'fist-of-god-v1',
      'glacial-icecap-v1',
      'glacial-lagoons-v1',
      'karst-towers-v1',
      'limestone-cenotes-v1',
      'mesa-buttes-v1',
      'oneill-banded-v1',
      'oneill-habitat-v1',
      'ring-v1',
      'salt-flats-v1',
      'sea-stacks-v1',
      'terraced-garden-v1',
      'volcanic-caldera-v1',
    ]) {
      expect(ids).toContain(expected);
      expect(hasWorldGenerator(expected)).toBe(true);
    }

    const stacksSpec = { ...openBase, generator: 'sea-stacks-v1' as const };
    const cenotesSpec = { ...openBase, generator: 'limestone-cenotes-v1' as const };
    expect(generatorForSpec(stacksSpec)).toBe(seaStacksV1Generator);
    expect(generatorForSpec(cenotesSpec)).toBe(limestoneCenotesV1Generator);

    const stacksCtx = ringContext(stacksSpec);
    expect(heightAt(stacksCtx, 3, 18, 520)).toBe(
      seaStacksV1Generator.heightAt(stacksCtx, 3, 18, 520),
    );
    expect(generateTile(stacksCtx, { level: 0, ts: 3, tu: 0 }).heights).toEqual(
      seaStacksV1Generator.generateTile(stacksCtx, { level: 0, ts: 3, tu: 0 }).heights,
    );

    const cenotesCtx = ringContext(cenotesSpec);
    expect(heightAt(cenotesCtx, 3, 18, 520)).toBe(
      limestoneCenotesV1Generator.heightAt(cenotesCtx, 3, 18, 520),
    );
    expect(generateTile(cenotesCtx, { level: 0, ts: 3, tu: 0 }).heights).toEqual(
      limestoneCenotesV1Generator.generateTile(cenotesCtx, { level: 0, ts: 3, tu: 0 }).heights,
    );
  });

  it('sea-stacks-v1 generates sculpted coastal headlands, crescent sand coves, offshore sea-stacks, smooth CDLOD slopes, and exact s = 0 wrap', async () => {
    const openSpec = { ...openBase, generator: 'sea-stacks-v1' as const };
    const ctx = ringContext(openSpec);
    const ids = ctx.materialIds;

    expect(seaStacksV1Generator.id).toBe('sea-stacks-v1');
    expect(seaStacksV1Generator.supportsEnds).toEqual(['rim', 'caps']);

    let minH = Number.POSITIVE_INFINITY;
    let maxH = Number.NEGATIVE_INFINITY;
    let waterCount = 0;
    let sandCount = 0;
    let rockCount = 0;
    let grassCount = 0;

    const totalS = 72;
    const totalU = 40;
    for (let iu = 0; iu < totalU; iu++) {
      const uNorm = -0.92 + (iu / (totalU - 1)) * 1.84;
      for (let is = 0; is < totalS; is++) {
        const sNorm = is / totalS;
        const s = seaStacksV1Generator.sampleCoarse(ctx, sNorm, uNorm);
        if (s.heightM < minH) minH = s.heightM;
        if (s.heightM > maxH) maxH = s.heightM;
        if (s.water) waterCount++;
        if (s.material === ids.sand) sandCount++;
        if (s.material === ids.rock) rockCount++;
        if (s.material === ids.grass) grassCount++;
      }
    }

    expect(minH).toBeLessThan(-8);
    expect(maxH).toBeGreaterThan(180);
    expect(waterCount).toBeGreaterThan(400);
    expect(sandCount).toBeGreaterThan(20);
    expect(rockCount).toBeGreaterThan(200);
    expect(grassCount).toBeGreaterThan(400);

    // Exact s = 0 / C wrap seam & 24-slice open-ring C0 continuity (< 0.25 m)
    const tiles0 = tilesAround(0, openSpec.circumferenceM);
    const hZero = seaStacksV1Generator.heightAt(ctx, 0, 0, 700);
    const hWrap = seaStacksV1Generator.heightAt(ctx, tiles0, 0, 700);
    expect(hWrap).toBe(hZero);
    for (let iu = 0; iu < 24; iu++) {
      const uM = (-0.85 + (iu / 23) * 1.7) * ctx.halfWidthM;
      const hLeft = seaStacksV1Generator.heightAt(ctx, tiles0 - 1, TILE_BASE_M - 0.01, uM);
      const hRight = seaStacksV1Generator.heightAt(ctx, 0, 0.01, uM);
      expect(Math.abs(hRight - hLeft)).toBeLessThan(0.25);
    }

    // Tile seam parity, pointwise parity & CDLOD L3 (< 2.0) / L0 (< 2.2) slope guards
    const tileA = seaStacksV1Generator.generateTile(ctx, { level: 0, ts: tiles0 - 1, tu: 0 });
    const tileB = seaStacksV1Generator.generateTile(ctx, { level: 0, ts: 0, tu: 0 });
    expect(tileA.heights.length).toBe(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);
    expect(tileA.material.length).toBe(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES);
    for (let row = 1; row < TILE_HEIGHT_SAMPLES - 1; row++) {
      expect(tileA.heights[row * TILE_HEIGHT_SAMPLES + 65]).toBeCloseTo(
        tileB.heights[row * TILE_HEIGHT_SAMPLES + 1] as number,
        3,
      );
    }
    const sampleH = seaStacksV1Generator.heightAt(ctx, 0, 16, 12);
    expect(tileB.heights[(12 + 1) * TILE_HEIGHT_SAMPLES + (16 + 1)]).toBeCloseTo(sampleH, 2);

    const coarseTile = seaStacksV1Generator.generateTile(ctx, { level: 3, ts: 2, tu: 0 });
    expect(maxTileSlope(coarseTile.heights, 1 << 3)).toBeLessThan(2.0);
    expect(maxTileSlope(tileB.heights, 1)).toBeLessThan(2.2);

    // Closed O'Neill cylinder scaling + 16-slice C0 wrap continuity + capsule sweep
    const cylSpec = { ...cylinderBase, generator: 'sea-stacks-v1' as const };
    const cylCtx = ringContext(cylSpec);
    const cylTiles0 = tilesAround(0, cylSpec.circumferenceM);
    for (let iu = 0; iu < 16; iu++) {
      const uM = (-0.8 + (iu / 15) * 1.6) * cylCtx.halfWidthM;
      const hLeft = seaStacksV1Generator.heightAt(cylCtx, cylTiles0 - 1, TILE_BASE_M - 0.01, uM);
      const hRight = seaStacksV1Generator.heightAt(cylCtx, 0, 0.01, uM);
      expect(Math.abs(hRight - hLeft)).toBeLessThan(0.25);
    }
    const cylOverview = seaStacksV1Generator.generateOverview(cylCtx, 32, 16);
    let cylMaxH = Number.NEGATIVE_INFINITY;
    for (const h of cylOverview.heights) {
      if (h > cylMaxH) cylMaxH = h;
    }
    expect(cylMaxH).toBeGreaterThan(25);
    expect(cylMaxH).toBeLessThan(cylSpec.radiusM * 0.2);

    const ground = seaStacksV1Generator.groundFor(cylCtx);
    const gPos = { ts0: 2, s: 12, u: 1000, h: 0 };
    const gh = ground.heightAt(gPos.ts0, gPos.s, gPos.u);
    const hit = ground.sweepCapsule({ ...gPos, h: gh + 20 }, { ...gPos, h: gh - 20 }, 0.4, 1.8);
    expect(hit.hitNormal).toBeDefined();
    expect(hit.hitNormal?.[2]).toBeGreaterThan(0);

    // Rule-9 heightAt & L0 tile budgets: real heightAt < 2 us (CI cap 20 us), L0 tile 20 ms (CI cap 200 ms)
    const heightBudget = await measureBudget(
      () => {
        let acc = 0;
        for (let i = 0; i < 2000; i++) {
          acc += seaStacksV1Generator.heightAt(
            ctx,
            (i * 7) % tiles0,
            (i * 13) % 64,
            (i - 1000) * 1.5,
          );
        }
        return acc;
      },
      { rounds: 3, warmups: 1 },
    );
    const heightUsPerCall = (heightBudget.normalisedMs * 1000) / 2000;
    console.log(
      `sea-stacks-v1 heightAt: ${heightUsPerCall.toFixed(3)} us/call after runner factor ${heightBudget.runnerFactor.toFixed(2)} (real budget 2.0 us)`,
    );
    expect(heightUsPerCall).toBeLessThan(20);

    const budget = await measureBudget(
      () => {
        seaStacksV1Generator.generateTile(ctx, { level: 0, ts: 5, tu: 1 });
      },
      { rounds: 3, warmups: 1 },
    );
    console.log(
      `sea-stacks-v1 L0 tile: ${budget.normalisedMs.toFixed(2)} ms after runner factor ${budget.runnerFactor.toFixed(2)} (real budget 20 ms)`,
    );
    expect(budget.normalisedMs).toBeLessThan(200);
  });

  it('limestone-cenotes-v1 generates sunlit limestone plateaus, deep turquoise sinkhole cenotes, scalloped rim benches, smooth CDLOD slopes, and exact s = 0 wrap', async () => {
    const openSpec = { ...openBase, generator: 'limestone-cenotes-v1' as const };
    const ctx = ringContext(openSpec);
    const ids = ctx.materialIds;

    expect(limestoneCenotesV1Generator.id).toBe('limestone-cenotes-v1');
    expect(limestoneCenotesV1Generator.supportsEnds).toEqual(['rim', 'caps']);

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
        const s = limestoneCenotesV1Generator.sampleCoarse(ctx, sNorm, uNorm);
        if (s.heightM < minH) minH = s.heightM;
        if (s.heightM > maxH) maxH = s.heightM;
        if (s.water) waterCount++;
        if (s.material === ids.rock) rockCount++;
        if (s.material === ids.grass) grassCount++;
      }
    }

    expect(minH).toBeLessThan(-4);
    expect(maxH).toBeGreaterThan(150);
    expect(waterCount).toBeGreaterThan(80);
    expect(rockCount).toBeGreaterThan(100);
    expect(grassCount).toBeGreaterThan(800);

    // Exact s = 0 / C wrap seam & 24-slice open-ring C0 continuity (< 0.25 m)
    const tiles0 = tilesAround(0, openSpec.circumferenceM);
    const hZero = limestoneCenotesV1Generator.heightAt(ctx, 0, 0, 800);
    const hWrap = limestoneCenotesV1Generator.heightAt(ctx, tiles0, 0, 800);
    expect(hWrap).toBe(hZero);
    for (let iu = 0; iu < 24; iu++) {
      const uM = (-0.85 + (iu / 23) * 1.7) * ctx.halfWidthM;
      const hLeft = limestoneCenotesV1Generator.heightAt(ctx, tiles0 - 1, TILE_BASE_M - 0.01, uM);
      const hRight = limestoneCenotesV1Generator.heightAt(ctx, 0, 0.01, uM);
      expect(Math.abs(hRight - hLeft)).toBeLessThan(0.25);
    }

    // Tile seam parity, pointwise parity & CDLOD L3 (< 2.0) / L0 (< 2.2) slope guards
    const tileA = limestoneCenotesV1Generator.generateTile(ctx, {
      level: 0,
      ts: tiles0 - 1,
      tu: 2,
    });
    const tileB = limestoneCenotesV1Generator.generateTile(ctx, { level: 0, ts: 0, tu: 2 });
    for (let row = 1; row < TILE_HEIGHT_SAMPLES - 1; row++) {
      expect(tileA.heights[row * TILE_HEIGHT_SAMPLES + 65]).toBeCloseTo(
        tileB.heights[row * TILE_HEIGHT_SAMPLES + 1] as number,
        3,
      );
    }
    const sampleH = limestoneCenotesV1Generator.heightAt(ctx, 0, 14, 2 * TILE_BASE_M + 10);
    expect(tileB.heights[(10 + 1) * TILE_HEIGHT_SAMPLES + (14 + 1)]).toBeCloseTo(sampleH, 2);

    const coarseTile = limestoneCenotesV1Generator.generateTile(ctx, { level: 3, ts: 2, tu: 1 });
    expect(maxTileSlope(coarseTile.heights, 1 << 3)).toBeLessThan(2.0);
    expect(maxTileSlope(tileB.heights, 1)).toBeLessThan(2.2);

    // Closed O'Neill cylinder scaling + 16-slice C0 wrap continuity + capsule sweep
    const cylSpec = { ...cylinderBase, generator: 'limestone-cenotes-v1' as const };
    const cylCtx = ringContext(cylSpec);
    const cylTiles0 = tilesAround(0, cylSpec.circumferenceM);
    for (let iu = 0; iu < 16; iu++) {
      const uM = (-0.8 + (iu / 15) * 1.6) * cylCtx.halfWidthM;
      const hLeft = limestoneCenotesV1Generator.heightAt(
        cylCtx,
        cylTiles0 - 1,
        TILE_BASE_M - 0.01,
        uM,
      );
      const hRight = limestoneCenotesV1Generator.heightAt(cylCtx, 0, 0.01, uM);
      expect(Math.abs(hRight - hLeft)).toBeLessThan(0.25);
    }
    const cylOverview = limestoneCenotesV1Generator.generateOverview(cylCtx, 32, 16);
    let cylMaxH = Number.NEGATIVE_INFINITY;
    for (const h of cylOverview.heights) {
      if (h > cylMaxH) cylMaxH = h;
    }
    expect(cylMaxH).toBeGreaterThan(20);
    expect(cylMaxH).toBeLessThan(cylSpec.radiusM * 0.2);

    const ground = limestoneCenotesV1Generator.groundFor(cylCtx);
    const gPos = { ts0: 3, s: 16, u: 1200, h: 0 };
    const gh = ground.heightAt(gPos.ts0, gPos.s, gPos.u);
    const hit = ground.sweepCapsule({ ...gPos, h: gh + 20 }, { ...gPos, h: gh - 20 }, 0.4, 1.8);
    expect(hit.hitNormal).toBeDefined();
    expect(hit.hitNormal?.[2]).toBeGreaterThan(0);

    // Rule-9 heightAt & L0 tile budgets: real heightAt < 2 us (CI cap 20 us), L0 tile 20 ms (CI cap 200 ms)
    const heightBudget = await measureBudget(
      () => {
        let acc = 0;
        for (let i = 0; i < 2000; i++) {
          acc += limestoneCenotesV1Generator.heightAt(
            ctx,
            (i * 7) % tiles0,
            (i * 13) % 64,
            (i - 1000) * 1.5,
          );
        }
        return acc;
      },
      { rounds: 3, warmups: 1 },
    );
    const heightUsPerCall = (heightBudget.normalisedMs * 1000) / 2000;
    console.log(
      `limestone-cenotes-v1 heightAt: ${heightUsPerCall.toFixed(3)} us/call after runner factor ${heightBudget.runnerFactor.toFixed(2)} (real budget 2.0 us)`,
    );
    expect(heightUsPerCall).toBeLessThan(20);

    const budget = await measureBudget(
      () => {
        limestoneCenotesV1Generator.generateTile(ctx, { level: 0, ts: 6, tu: 2 });
      },
      { rounds: 3, warmups: 1 },
    );
    console.log(
      `limestone-cenotes-v1 L0 tile: ${budget.normalisedMs.toFixed(2)} ms after runner factor ${budget.runnerFactor.toFixed(2)} (real budget 20 ms)`,
    );
    expect(budget.normalisedMs).toBeLessThan(200);
  });
});

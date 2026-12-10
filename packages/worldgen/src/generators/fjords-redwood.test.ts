// Tests for pluggable world generators: `bioluminescent-fjords-v1` & `redwood-calderas-v1` (24 -> 26, #2219).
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
import { bioluminescentFjordsV1Generator } from './bioluminescent-fjords-v1.ts';
import { redwoodCalderasV1Generator } from './redwood-calderas-v1.ts';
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

describe('pluggable world generators: bioluminescent-fjords-v1 & redwood-calderas-v1 (24 -> 26, #2219)', () => {
  const openBase = ringSpecFromName('lysefjord-redwood', { ringClass: 'bishop' }).spec;
  const cylinderBase = ringSpecFromName('lysefjord-redwood', cylinderPresets.islandThree).spec;

  it('registers bioluminescent-fjords-v1 & redwood-calderas-v1 alongside all 26 built-in generators and dispatches live', () => {
    const ids = listWorldGenerators().map((g) => g.id);
    expect(ids.length).toBeGreaterThanOrEqual(26);
    for (const expected of [
      'alpine-fjord-v1',
      'archipelago-v1',
      'badlands-hoodoos-v1',
      'basalt-columns-v1',
      'bioluminescent-fjords-v1',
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
      'mangrove-deltas-v1',
      'mesa-buttes-v1',
      'obsidian-steppes-v1',
      'oneill-banded-v1',
      'oneill-habitat-v1',
      'redwood-calderas-v1',
      'ring-v1',
      'salt-flats-v1',
      'sea-stacks-v1',
      'terraced-garden-v1',
      'volcanic-caldera-v1',
    ]) {
      expect(ids).toContain(expected);
      expect(hasWorldGenerator(expected)).toBe(true);
    }

    const fjordSpec = { ...openBase, generator: 'bioluminescent-fjords-v1' as const };
    const redwoodSpec = { ...openBase, generator: 'redwood-calderas-v1' as const };
    expect(generatorForSpec(fjordSpec)).toBe(bioluminescentFjordsV1Generator);
    expect(generatorForSpec(redwoodSpec)).toBe(redwoodCalderasV1Generator);

    const fjordCtx = ringContext(fjordSpec);
    expect(heightAt(fjordCtx, 4, 22, 480)).toBe(
      bioluminescentFjordsV1Generator.heightAt(fjordCtx, 4, 22, 480),
    );
    expect(generateTile(fjordCtx, { level: 0, ts: 4, tu: 0 }).heights).toEqual(
      bioluminescentFjordsV1Generator.generateTile(fjordCtx, { level: 0, ts: 4, tu: 0 }).heights,
    );

    const redwoodCtx = ringContext(redwoodSpec);
    expect(heightAt(redwoodCtx, 4, 22, 480)).toBe(
      redwoodCalderasV1Generator.heightAt(redwoodCtx, 4, 22, 480),
    );
    expect(generateTile(redwoodCtx, { level: 0, ts: 4, tu: 0 }).heights).toEqual(
      redwoodCalderasV1Generator.generateTile(redwoodCtx, { level: 0, ts: 4, tu: 0 }).heights,
    );
  });

  it('bioluminescent-fjords-v1 generates deep fjords, hanging benches, cirque snow, Option B 3L+3W glazing, smooth CDLOD slopes & s = 0 wrap', async () => {
    const openSpec = { ...openBase, generator: 'bioluminescent-fjords-v1' as const };
    const ctx = ringContext(openSpec);
    const ids = ctx.materialIds;

    expect(bioluminescentFjordsV1Generator.id).toBe('bioluminescent-fjords-v1');
    expect(bioluminescentFjordsV1Generator.label).toBe('Bioluminescent Fjords');
    expect(bioluminescentFjordsV1Generator.supportsEnds).toEqual(['rim', 'caps']);

    let minH = Number.POSITIVE_INFINITY;
    let maxH = Number.NEGATIVE_INFINITY;
    let waterCount = 0;
    let sandCount = 0;
    let rockCount = 0;
    let snowCount = 0;
    let grassCount = 0;

    const totalS = 72;
    const totalU = 40;
    for (let iu = 0; iu < totalU; iu++) {
      const uNorm = -0.92 + (iu / (totalU - 1)) * 1.84;
      for (let is = 0; is < totalS; is++) {
        const sNorm = is / totalS;
        const s = bioluminescentFjordsV1Generator.sampleCoarse(ctx, sNorm, uNorm);
        if (s.heightM < minH) minH = s.heightM;
        if (s.heightM > maxH) maxH = s.heightM;
        if (s.water) waterCount++;
        if (s.material === ids.sand) sandCount++;
        if (s.material === ids.rock) rockCount++;
        if (s.material === ids.snow) snowCount++;
        if (s.material === ids.grass) grassCount++;
      }
    }

    expect(minH).toBeLessThan(-7);
    expect(maxH).toBeGreaterThan(220);
    expect(waterCount).toBeGreaterThan(150);
    expect(sandCount).toBeGreaterThan(10);
    expect(rockCount).toBeGreaterThan(200);
    expect(snowCount).toBeGreaterThan(20);
    expect(grassCount).toBeGreaterThan(200);

    // Exact s = 0 / C wrap seam & 24-slice open-ring C0 continuity (< 0.25 m)
    const tiles0 = tilesAround(0, openSpec.circumferenceM);
    const hZero = bioluminescentFjordsV1Generator.heightAt(ctx, 0, 0, 650);
    const hWrap = bioluminescentFjordsV1Generator.heightAt(ctx, tiles0, 0, 650);
    expect(hWrap).toBe(hZero);
    for (let iu = 0; iu < 24; iu++) {
      const uM = (-0.85 + (iu / 23) * 1.7) * ctx.halfWidthM;
      const hLeft = bioluminescentFjordsV1Generator.heightAt(
        ctx,
        tiles0 - 1,
        TILE_BASE_M - 0.01,
        uM,
      );
      const hRight = bioluminescentFjordsV1Generator.heightAt(ctx, 0, 0.01, uM);
      expect(Math.abs(hRight - hLeft)).toBeLessThan(0.25);
    }

    // Tile seam parity, pointwise parity & CDLOD L3 (< 2.0) / L0 (< 2.2) slope guards
    const tileA = bioluminescentFjordsV1Generator.generateTile(ctx, {
      level: 0,
      ts: tiles0 - 1,
      tu: 0,
    });
    const tileB = bioluminescentFjordsV1Generator.generateTile(ctx, { level: 0, ts: 0, tu: 0 });
    expect(tileA.heights.length).toBe(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);
    expect(tileA.material.length).toBe(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES);
    for (let row = 1; row < TILE_HEIGHT_SAMPLES - 1; row++) {
      expect(tileA.heights[row * TILE_HEIGHT_SAMPLES + 65]).toBeCloseTo(
        tileB.heights[row * TILE_HEIGHT_SAMPLES + 1] as number,
        3,
      );
    }
    const sampleH = bioluminescentFjordsV1Generator.heightAt(ctx, 0, 16, 12);
    expect(tileB.heights[(12 + 1) * TILE_HEIGHT_SAMPLES + (16 + 1)]).toBeCloseTo(sampleH, 2);

    const coarseTile = bioluminescentFjordsV1Generator.generateTile(ctx, {
      level: 3,
      ts: 2,
      tu: 0,
    });
    expect(maxTileSlope(coarseTile.heights, 1 << 3)).toBeLessThan(2.0);
    expect(maxTileSlope(tileB.heights, 1)).toBeLessThan(2.2);

    // Closed O'Neill Option A & Option B (3L+3W even 6 & odd 3) compatibility + capsule sweep
    const cylSpec = { ...cylinderBase, generator: 'bioluminescent-fjords-v1' as const };
    const cylCtx = ringContext(cylSpec);
    const cylTiles0 = tilesAround(0, cylSpec.circumferenceM);
    for (let iu = 0; iu < 16; iu++) {
      const uM = (-0.8 + (iu / 15) * 1.6) * cylCtx.halfWidthM;
      const hLeft = bioluminescentFjordsV1Generator.heightAt(
        cylCtx,
        cylTiles0 - 1,
        TILE_BASE_M - 0.01,
        uM,
      );
      const hRight = bioluminescentFjordsV1Generator.heightAt(cylCtx, 0, 0.01, uM);
      expect(Math.abs(hRight - hLeft)).toBeLessThan(0.25);
    }

    for (const bands of [6, 3]) {
      const optBSpec = {
        ...cylinderBase,
        ends: 'caps' as const,
        bands,
        generator: 'bioluminescent-fjords-v1' as const,
      };
      const optBCtx = ringContext(optBSpec);
      // Window strip center (sNorm = 3/12) sits at -8 m glazing deck with foundation material & water = false.
      const winCoarse = bioluminescentFjordsV1Generator.sampleCoarse(optBCtx, 3 / 12, 0);
      expect(winCoarse.heightM).toBeCloseTo(-8, 2);
      expect(winCoarse.material).toBe(optBCtx.materialIds.foundation);
      expect(winCoarse.water).toBe(false);
      // Land strip center (sNorm = 1/12) carries living fjord relief.
      const landTileTs = Math.floor(((1 / 12) * optBSpec.circumferenceM) / TILE_BASE_M);
      const winTileTs = Math.floor(((3 / 12) * optBSpec.circumferenceM) / TILE_BASE_M);
      const optBLandTile = bioluminescentFjordsV1Generator.generateTile(optBCtx, {
        level: 0,
        ts: landTileTs,
        tu: 0,
      });
      const optBWinTile = bioluminescentFjordsV1Generator.generateTile(optBCtx, {
        level: 0,
        ts: winTileTs,
        tu: 0,
      });
      expect(optBWinTile.minH).toBeCloseTo(-8, 2);
      expect(optBLandTile.maxH).toBeGreaterThan(-4);
    }

    const ground = bioluminescentFjordsV1Generator.groundFor(cylCtx);
    const gPos = { ts0: 2, s: 12, u: 900, h: 0 };
    const gh = ground.heightAt(gPos.ts0, gPos.s, gPos.u);
    const hit = ground.sweepCapsule({ ...gPos, h: gh + 20 }, { ...gPos, h: gh - 20 }, 0.4, 1.8);
    expect(hit.hitNormal).toBeDefined();
    expect(hit.hitNormal?.[2]).toBeGreaterThan(0);

    // Rule-9 budgets
    const heightBudget = await measureBudget(
      () => {
        let acc = 0;
        for (let i = 0; i < 2000; i++) {
          acc += bioluminescentFjordsV1Generator.heightAt(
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
      `bioluminescent-fjords-v1 heightAt: ${heightUsPerCall.toFixed(3)} us/call after runner factor ${heightBudget.runnerFactor.toFixed(2)} (real budget 2.0 us)`,
    );
    expect(heightUsPerCall).toBeLessThan(20);

    const budget = await measureBudget(
      () => {
        bioluminescentFjordsV1Generator.generateTile(ctx, { level: 0, ts: 5, tu: 1 });
      },
      { rounds: 3, warmups: 1 },
    );
    console.log(
      `bioluminescent-fjords-v1 L0 tile: ${budget.normalisedMs.toFixed(2)} ms after runner factor ${budget.runnerFactor.toFixed(2)} (real budget 20 ms)`,
    );
    expect(budget.normalisedMs).toBeLessThan(200);
  });

  it('redwood-calderas-v1 generates ringed caldera basins, stepped crater rims, thermal-spring lakes, Option B 3L+3W glazing & s = 0 wrap', async () => {
    const openSpec = { ...openBase, generator: 'redwood-calderas-v1' as const };
    const ctx = ringContext(openSpec);
    const ids = ctx.materialIds;

    expect(redwoodCalderasV1Generator.id).toBe('redwood-calderas-v1');
    expect(redwoodCalderasV1Generator.label).toBe('Redwood Mist Calderas');
    expect(redwoodCalderasV1Generator.supportsEnds).toEqual(['rim', 'caps']);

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
        const s = redwoodCalderasV1Generator.sampleCoarse(ctx, sNorm, uNorm);
        if (s.heightM < minH) minH = s.heightM;
        if (s.heightM > maxH) maxH = s.heightM;
        if (s.water) waterCount++;
        if (s.material === ids.sand) sandCount++;
        if (s.material === ids.rock) rockCount++;
        if (s.material === ids.grass) grassCount++;
      }
    }

    expect(minH).toBeLessThan(-5);
    expect(maxH).toBeGreaterThan(180);
    expect(waterCount).toBeGreaterThan(40);
    expect(sandCount).toBeGreaterThan(8);
    expect(rockCount).toBeGreaterThan(200);
    expect(grassCount).toBeGreaterThan(400);

    // Exact s = 0 / C wrap seam & 24-slice open-ring C0 continuity (< 0.25 m)
    const tiles0 = tilesAround(0, openSpec.circumferenceM);
    const hZero = redwoodCalderasV1Generator.heightAt(ctx, 0, 0, 800);
    const hWrap = redwoodCalderasV1Generator.heightAt(ctx, tiles0, 0, 800);
    expect(hWrap).toBe(hZero);
    for (let iu = 0; iu < 24; iu++) {
      const uM = (-0.85 + (iu / 23) * 1.7) * ctx.halfWidthM;
      const hLeft = redwoodCalderasV1Generator.heightAt(ctx, tiles0 - 1, TILE_BASE_M - 0.01, uM);
      const hRight = redwoodCalderasV1Generator.heightAt(ctx, 0, 0.01, uM);
      expect(Math.abs(hRight - hLeft)).toBeLessThan(0.25);
    }

    // Tile seam parity, pointwise parity & CDLOD L3 (< 2.0) / L0 (< 2.2) slope guards
    const tileA = redwoodCalderasV1Generator.generateTile(ctx, {
      level: 0,
      ts: tiles0 - 1,
      tu: 2,
    });
    const tileB = redwoodCalderasV1Generator.generateTile(ctx, { level: 0, ts: 0, tu: 2 });
    for (let row = 1; row < TILE_HEIGHT_SAMPLES - 1; row++) {
      expect(tileA.heights[row * TILE_HEIGHT_SAMPLES + 65]).toBeCloseTo(
        tileB.heights[row * TILE_HEIGHT_SAMPLES + 1] as number,
        3,
      );
    }
    const sampleH = redwoodCalderasV1Generator.heightAt(ctx, 0, 14, 2 * TILE_BASE_M + 10);
    expect(tileB.heights[(10 + 1) * TILE_HEIGHT_SAMPLES + (14 + 1)]).toBeCloseTo(sampleH, 2);

    const coarseTile = redwoodCalderasV1Generator.generateTile(ctx, { level: 3, ts: 2, tu: 1 });
    expect(maxTileSlope(coarseTile.heights, 1 << 3)).toBeLessThan(2.0);
    expect(maxTileSlope(tileB.heights, 1)).toBeLessThan(2.2);

    // Closed O'Neill Option A & Option B (3L+3W even 6 & odd 3) compatibility + capsule sweep
    const cylSpec = { ...cylinderBase, generator: 'redwood-calderas-v1' as const };
    const cylCtx = ringContext(cylSpec);
    const cylTiles0 = tilesAround(0, cylSpec.circumferenceM);
    for (let iu = 0; iu < 16; iu++) {
      const uM = (-0.8 + (iu / 15) * 1.6) * cylCtx.halfWidthM;
      const hLeft = redwoodCalderasV1Generator.heightAt(
        cylCtx,
        cylTiles0 - 1,
        TILE_BASE_M - 0.01,
        uM,
      );
      const hRight = redwoodCalderasV1Generator.heightAt(cylCtx, 0, 0.01, uM);
      expect(Math.abs(hRight - hLeft)).toBeLessThan(0.25);
    }

    for (const bands of [6, 3]) {
      const optBSpec = {
        ...cylinderBase,
        ends: 'caps' as const,
        bands,
        generator: 'redwood-calderas-v1' as const,
      };
      const optBCtx = ringContext(optBSpec);
      const winCoarse = redwoodCalderasV1Generator.sampleCoarse(optBCtx, 3 / 12, 0);
      expect(winCoarse.heightM).toBeCloseTo(-8, 2);
      expect(winCoarse.material).toBe(optBCtx.materialIds.foundation);
      expect(winCoarse.water).toBe(false);
    }

    const cylOverview = redwoodCalderasV1Generator.generateOverview(cylCtx, 32, 16);
    let cylMaxH = Number.NEGATIVE_INFINITY;
    for (const h of cylOverview.heights) {
      if (h > cylMaxH) cylMaxH = h;
    }
    expect(cylMaxH).toBeGreaterThan(25);
    expect(cylMaxH).toBeLessThan(cylSpec.radiusM * 0.2);

    const ground = redwoodCalderasV1Generator.groundFor(cylCtx);
    const gPos = { ts0: 3, s: 16, u: 1200, h: 0 };
    const gh = ground.heightAt(gPos.ts0, gPos.s, gPos.u);
    const hit = ground.sweepCapsule({ ...gPos, h: gh + 20 }, { ...gPos, h: gh - 20 }, 0.4, 1.8);
    expect(hit.hitNormal).toBeDefined();
    expect(hit.hitNormal?.[2]).toBeGreaterThan(0);

    // Rule-9 budgets
    const heightBudget = await measureBudget(
      () => {
        let acc = 0;
        for (let i = 0; i < 2000; i++) {
          acc += redwoodCalderasV1Generator.heightAt(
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
      `redwood-calderas-v1 heightAt: ${heightUsPerCall.toFixed(3)} us/call after runner factor ${heightBudget.runnerFactor.toFixed(2)} (real budget 2.0 us)`,
    );
    expect(heightUsPerCall).toBeLessThan(20);

    const budget = await measureBudget(
      () => {
        redwoodCalderasV1Generator.generateTile(ctx, { level: 0, ts: 6, tu: 2 });
      },
      { rounds: 3, warmups: 1 },
    );
    console.log(
      `redwood-calderas-v1 L0 tile: ${budget.normalisedMs.toFixed(2)} ms after runner factor ${budget.runnerFactor.toFixed(2)} (real budget 20 ms)`,
    );
    expect(budget.normalisedMs).toBeLessThan(200);
  });
});

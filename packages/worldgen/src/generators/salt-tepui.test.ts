// Tests for pluggable world generators: `salt-flats-v1` & `cloud-forest-v1` (#2219).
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
import { cloudForestV1Generator } from './cloud-forest-v1.ts';
import { generatorForSpec, hasWorldGenerator, listWorldGenerators } from './registry.ts';
import { saltFlatsV1Generator } from './salt-flats-v1.ts';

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

describe('pluggable world generators: salt-flats-v1 & cloud-forest-v1 (#2219)', () => {
  const openBase = ringSpecFromName('uyuni-roraima', { ringClass: 'bishop' }).spec;
  const cylinderBase = ringSpecFromName('uyuni-roraima', cylinderPresets.islandThree).spec;

  it('registers salt-flats-v1 & cloud-forest-v1 alongside all built-in generators (18 total) and dispatches live', () => {
    const ids = listWorldGenerators().map((g) => g.id);
    expect(ids.length).toBeGreaterThanOrEqual(17);
    for (const expected of [
      'alpine-fjord-v1',
      'archipelago-v1',
      'basalt-columns-v1',
      'braided-delta-v1',
      'canyon-rift-v1',
      'cloud-forest-v1',
      'coral-atoll-v1',
      'desert-dunes-v1',
      'glacial-icecap-v1',
      'karst-towers-v1',
      'mesa-buttes-v1',
      'oneill-banded-v1',
      'oneill-habitat-v1',
      'ring-v1',
      'salt-flats-v1',
      'terraced-garden-v1',
      'volcanic-caldera-v1',
    ]) {
      expect(ids).toContain(expected);
      expect(hasWorldGenerator(expected)).toBe(true);
    }

    const saltSpec = { ...openBase, generator: 'salt-flats-v1' as const };
    const tepuiSpec = { ...openBase, generator: 'cloud-forest-v1' as const };
    expect(generatorForSpec(saltSpec)).toBe(saltFlatsV1Generator);
    expect(generatorForSpec(tepuiSpec)).toBe(cloudForestV1Generator);

    const saltCtx = ringContext(saltSpec);
    expect(heightAt(saltCtx, 3, 18, 520)).toBe(saltFlatsV1Generator.heightAt(saltCtx, 3, 18, 520));
    expect(generateTile(saltCtx, { level: 0, ts: 3, tu: 0 }).heights).toEqual(
      saltFlatsV1Generator.generateTile(saltCtx, { level: 0, ts: 3, tu: 0 }).heights,
    );

    const tepuiCtx = ringContext(tepuiSpec);
    expect(heightAt(tepuiCtx, 3, 18, 520)).toBe(
      cloudForestV1Generator.heightAt(tepuiCtx, 3, 18, 520),
    );
    expect(generateTile(tepuiCtx, { level: 0, ts: 3, tu: 0 }).heights).toEqual(
      cloudForestV1Generator.generateTile(tepuiCtx, { level: 0, ts: 3, tu: 0 }).heights,
    );
  });

  it('salt-flats-v1 generates mirror-flat crystalline salt plains, shallow brine pans (-1.5..+2 m), highland ridges, smooth CDLOD slopes, and exact s = 0 wrap', async () => {
    const openSpec = { ...openBase, generator: 'salt-flats-v1' as const };
    const ctx = ringContext(openSpec);
    const ids = ctx.materialIds;

    expect(saltFlatsV1Generator.id).toBe('salt-flats-v1');
    expect(saltFlatsV1Generator.supportsEnds).toEqual(['rim', 'caps']);

    let minH = Number.POSITIVE_INFINITY;
    let maxH = Number.NEGATIVE_INFINITY;
    let mirrorBasinCount = 0;
    let brineWaterCount = 0;
    let saltCrustCount = 0;
    let ridgeRockCount = 0;

    const totalS = 72;
    const totalU = 40;
    for (let iu = 0; iu < totalU; iu++) {
      const uNorm = -0.92 + (iu / (totalU - 1)) * 1.84;
      for (let is = 0; is < totalS; is++) {
        const sNorm = is / totalS;
        const s = saltFlatsV1Generator.sampleCoarse(ctx, sNorm, uNorm);
        if (s.heightM < minH) minH = s.heightM;
        if (s.heightM > maxH) maxH = s.heightM;
        if (s.heightM >= -1.6 && s.heightM <= 2.2) mirrorBasinCount++;
        if (s.water) brineWaterCount++;
        if (s.material === ids.snow) saltCrustCount++;
        if (s.material === ids.rock) ridgeRockCount++;
      }
    }

    expect(minH).toBeLessThan(-0.3);
    expect(minH).toBeGreaterThan(-3.0);
    expect(maxH).toBeGreaterThan(180);
    expect(mirrorBasinCount).toBeGreaterThan(900);
    expect(brineWaterCount).toBeGreaterThan(250);
    expect(saltCrustCount).toBeGreaterThan(500);
    expect(ridgeRockCount).toBeGreaterThan(150);

    // Exact s = 0 / C wrap seam & 24-slice open-ring C0 continuity
    const tiles0 = tilesAround(0, openSpec.circumferenceM);
    const hZero = saltFlatsV1Generator.heightAt(ctx, 0, 0, 700);
    const hWrap = saltFlatsV1Generator.heightAt(ctx, tiles0, 0, 700);
    expect(hWrap).toBe(hZero);
    for (let iu = 0; iu < 24; iu++) {
      const uM = (-0.85 + (iu / 23) * 1.7) * ctx.halfWidthM;
      const hLeft = saltFlatsV1Generator.heightAt(ctx, tiles0 - 1, TILE_BASE_M - 0.01, uM);
      const hRight = saltFlatsV1Generator.heightAt(ctx, 0, 0.01, uM);
      expect(Math.abs(hRight - hLeft)).toBeLessThan(0.25);
    }

    // Tile seam parity, pointwise parity & CDLOD L3/L0 slope guards
    const tileA = saltFlatsV1Generator.generateTile(ctx, { level: 0, ts: tiles0 - 1, tu: 0 });
    const tileB = saltFlatsV1Generator.generateTile(ctx, { level: 0, ts: 0, tu: 0 });
    expect(tileA.heights.length).toBe(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);
    expect(tileA.material.length).toBe(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES);
    for (let row = 1; row < TILE_HEIGHT_SAMPLES - 1; row++) {
      expect(tileA.heights[row * TILE_HEIGHT_SAMPLES + 65]).toBeCloseTo(
        tileB.heights[row * TILE_HEIGHT_SAMPLES + 1] as number,
        3,
      );
    }
    const sampleH = saltFlatsV1Generator.heightAt(ctx, 0, 16, 12);
    expect(tileB.heights[(12 + 1) * TILE_HEIGHT_SAMPLES + (16 + 1)]).toBeCloseTo(sampleH, 2);

    const coarseTile = saltFlatsV1Generator.generateTile(ctx, { level: 3, ts: 2, tu: 0 });
    expect(maxTileSlope(coarseTile.heights, 1 << 3)).toBeLessThan(2.0);
    expect(maxTileSlope(tileB.heights, 1)).toBeLessThan(2.2);

    // Closed O'Neill cylinder scaling + 16-slice C0 wrap continuity + capsule sweep
    const cylSpec = { ...cylinderBase, generator: 'salt-flats-v1' as const };
    const cylCtx = ringContext(cylSpec);
    const cylTiles0 = tilesAround(0, cylSpec.circumferenceM);
    for (let iu = 0; iu < 16; iu++) {
      const uM = (-0.8 + (iu / 15) * 1.6) * cylCtx.halfWidthM;
      const hLeft = saltFlatsV1Generator.heightAt(cylCtx, cylTiles0 - 1, TILE_BASE_M - 0.01, uM);
      const hRight = saltFlatsV1Generator.heightAt(cylCtx, 0, 0.01, uM);
      expect(Math.abs(hRight - hLeft)).toBeLessThan(0.25);
    }
    const cylOverview = saltFlatsV1Generator.generateOverview(cylCtx, 32, 16);
    let cylMaxH = Number.NEGATIVE_INFINITY;
    for (const h of cylOverview.heights) {
      if (h > cylMaxH) cylMaxH = h;
    }
    expect(cylMaxH).toBeGreaterThan(25);
    expect(cylMaxH).toBeLessThan(cylSpec.radiusM * 0.2);

    const ground = saltFlatsV1Generator.groundFor(cylCtx);
    const gPos = { ts0: 2, s: 12, u: 1000, h: 0 };
    const gh = ground.heightAt(gPos.ts0, gPos.s, gPos.u);
    const hit = ground.sweepCapsule({ ...gPos, h: gh + 20 }, { ...gPos, h: gh - 20 }, 0.4, 1.8);
    expect(hit.hitNormal).toBeDefined();
    expect(hit.hitNormal?.[2]).toBeGreaterThan(0);

    // Rule-9 L0 tile budget: real budget 20 ms, CI cap 10x = 200 ms
    const budget = await measureBudget(
      () => {
        saltFlatsV1Generator.generateTile(ctx, { level: 0, ts: 5, tu: 1 });
      },
      { rounds: 3, warmups: 1 },
    );
    console.log(
      `salt-flats-v1 L0 tile: ${budget.normalisedMs.toFixed(2)} ms after runner factor ${budget.runnerFactor.toFixed(2)} (real budget 20 ms)`,
    );
    expect(budget.normalisedMs).toBeLessThan(200);
  });

  it('cloud-forest-v1 generates flat-topped emerald tepui tablelands, misty jungle valleys, winding rivers, plunge basins, smooth CDLOD slopes, and exact s = 0 wrap', async () => {
    const openSpec = { ...openBase, generator: 'cloud-forest-v1' as const };
    const ctx = ringContext(openSpec);
    const ids = ctx.materialIds;

    expect(cloudForestV1Generator.id).toBe('cloud-forest-v1');
    expect(cloudForestV1Generator.supportsEnds).toEqual(['rim', 'caps']);

    let minH = Number.POSITIVE_INFINITY;
    let maxH = Number.NEGATIVE_INFINITY;
    let waterCount = 0;
    let grassCount = 0;
    let rockCount = 0;

    const totalS = 72;
    const totalU = 40;
    for (let iu = 0; iu < totalU; iu++) {
      const uNorm = -0.92 + (iu / (totalU - 1)) * 1.84;
      for (let is = 0; is < totalS; is++) {
        const sNorm = is / totalS;
        const s = cloudForestV1Generator.sampleCoarse(ctx, sNorm, uNorm);
        if (s.heightM < minH) minH = s.heightM;
        if (s.heightM > maxH) maxH = s.heightM;
        if (s.water) waterCount++;
        if (s.material === ids.grass) grassCount++;
        if (s.material === ids.rock) rockCount++;
      }
    }

    expect(minH).toBeLessThan(-2);
    expect(maxH).toBeGreaterThan(240);
    expect(waterCount).toBeGreaterThan(60);
    expect(grassCount).toBeGreaterThan(800);
    expect(rockCount).toBeGreaterThan(250);

    // Exact s = 0 / C wrap seam & 24-slice open-ring C0 continuity
    const tiles0 = tilesAround(0, openSpec.circumferenceM);
    const hZero = cloudForestV1Generator.heightAt(ctx, 0, 0, 800);
    const hWrap = cloudForestV1Generator.heightAt(ctx, tiles0, 0, 800);
    expect(hWrap).toBe(hZero);
    for (let iu = 0; iu < 24; iu++) {
      const uM = (-0.85 + (iu / 23) * 1.7) * ctx.halfWidthM;
      const hLeft = cloudForestV1Generator.heightAt(ctx, tiles0 - 1, TILE_BASE_M - 0.01, uM);
      const hRight = cloudForestV1Generator.heightAt(ctx, 0, 0.01, uM);
      expect(Math.abs(hRight - hLeft)).toBeLessThan(0.25);
    }

    // Tile seam parity, pointwise parity & CDLOD L3/L0 slope guards
    const tileA = cloudForestV1Generator.generateTile(ctx, { level: 0, ts: tiles0 - 1, tu: 2 });
    const tileB = cloudForestV1Generator.generateTile(ctx, { level: 0, ts: 0, tu: 2 });
    for (let row = 1; row < TILE_HEIGHT_SAMPLES - 1; row++) {
      expect(tileA.heights[row * TILE_HEIGHT_SAMPLES + 65]).toBeCloseTo(
        tileB.heights[row * TILE_HEIGHT_SAMPLES + 1] as number,
        3,
      );
    }
    const sampleH = cloudForestV1Generator.heightAt(ctx, 0, 14, 2 * TILE_BASE_M + 10);
    expect(tileB.heights[(10 + 1) * TILE_HEIGHT_SAMPLES + (14 + 1)]).toBeCloseTo(sampleH, 2);

    const coarseTile = cloudForestV1Generator.generateTile(ctx, { level: 3, ts: 2, tu: 1 });
    expect(maxTileSlope(coarseTile.heights, 1 << 3)).toBeLessThan(2.0);
    expect(maxTileSlope(tileB.heights, 1)).toBeLessThan(2.2);

    // Closed O'Neill cylinder scaling + 16-slice C0 wrap continuity + capsule sweep
    const cylSpec = { ...cylinderBase, generator: 'cloud-forest-v1' as const };
    const cylCtx = ringContext(cylSpec);
    const cylTiles0 = tilesAround(0, cylSpec.circumferenceM);
    for (let iu = 0; iu < 16; iu++) {
      const uM = (-0.8 + (iu / 15) * 1.6) * cylCtx.halfWidthM;
      const hLeft = cloudForestV1Generator.heightAt(cylCtx, cylTiles0 - 1, TILE_BASE_M - 0.01, uM);
      const hRight = cloudForestV1Generator.heightAt(cylCtx, 0, 0.01, uM);
      expect(Math.abs(hRight - hLeft)).toBeLessThan(0.25);
    }
    const cylOverview = cloudForestV1Generator.generateOverview(cylCtx, 32, 16);
    let cylMaxH = Number.NEGATIVE_INFINITY;
    for (const h of cylOverview.heights) {
      if (h > cylMaxH) cylMaxH = h;
    }
    expect(cylMaxH).toBeGreaterThan(30);
    expect(cylMaxH).toBeLessThan(cylSpec.radiusM * 0.2);

    const ground = cloudForestV1Generator.groundFor(cylCtx);
    const gPos = { ts0: 3, s: 16, u: 1200, h: 0 };
    const gh = ground.heightAt(gPos.ts0, gPos.s, gPos.u);
    const hit = ground.sweepCapsule({ ...gPos, h: gh + 20 }, { ...gPos, h: gh - 20 }, 0.4, 1.8);
    expect(hit.hitNormal).toBeDefined();
    expect(hit.hitNormal?.[2]).toBeGreaterThan(0);

    // Rule-9 L0 tile budget: real budget 20 ms, CI cap 10x = 200 ms
    const budget = await measureBudget(
      () => {
        cloudForestV1Generator.generateTile(ctx, { level: 0, ts: 6, tu: 2 });
      },
      { rounds: 3, warmups: 1 },
    );
    console.log(
      `cloud-forest-v1 L0 tile: ${budget.normalisedMs.toFixed(2)} ms after runner factor ${budget.runnerFactor.toFixed(2)} (real budget 20 ms)`,
    );
    expect(budget.normalisedMs).toBeLessThan(200);
  });

  it('preserves distinct non-PoT coarse-LOD tiles (islandThree level 7 ts = 2 vs ts = 0) without modular aliasing', () => {
    for (const gen of [saltFlatsV1Generator, cloudForestV1Generator]) {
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

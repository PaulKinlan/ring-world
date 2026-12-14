// Tests for pluggable world generators: `alpine-fjord-v1` & `terraced-garden-v1` (#2219).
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
import { featuresNear } from '../features/walking.ts';
import { measureRingFacts } from '../identity/facts.ts';
import { heightAt, octavesForLevel } from '../terrain/layers.ts';
import { generateTile } from '../terrain/tile.ts';
import { alpineFjordV1Generator } from './alpine-fjord-v1.ts';
import {
  generatorForSpec,
  hasWorldGenerator,
  listWorldGenerators,
  registerAllWorldGenerators,
} from './registry.ts';
import { terracedGardenV1Generator } from './terraced-garden-v1.ts';

describe('pluggable world generators: alpine-fjord-v1 & terraced-garden-v1 (#2219)', () => {
  const openBase = ringSpecFromName('velvet-ridge', { ringClass: 'bishop' }).spec;
  const cylinderBase = ringSpecFromName('velvet-ridge', cylinderPresets.islandThree).spec;

  it('registers alpine-fjord-v1 and terraced-garden-v1 and dispatches live heightAt & generateTile', () => {
    const ids = listWorldGenerators().map((g) => g.id);
    expect(ids).toContain('alpine-fjord-v1');
    expect(ids).toContain('terraced-garden-v1');
    expect(ids).toContain('ring-v1');
    expect(new Set(ids).size).toBe(ids.length);
    expect(hasWorldGenerator('alpine-fjord-v1')).toBe(true);
    expect(hasWorldGenerator('terraced-garden-v1')).toBe(true);

    const fjordSpec = { ...openBase, generator: 'alpine-fjord-v1' as const };
    const gardenSpec = { ...openBase, generator: 'terraced-garden-v1' as const };
    expect(generatorForSpec(fjordSpec)).toBe(alpineFjordV1Generator);
    expect(generatorForSpec(gardenSpec)).toBe(terracedGardenV1Generator);

    const fjordCtx = ringContext(fjordSpec);
    expect(heightAt(fjordCtx, 2, 16, 400)).toBe(
      alpineFjordV1Generator.heightAt(fjordCtx, 2, 16, 400),
    );
    const fjordTile = generateTile(fjordCtx, { level: 0, ts: 2, tu: 0 });
    expect(fjordTile.heights).toEqual(
      alpineFjordV1Generator.generateTile(fjordCtx, { level: 0, ts: 2, tu: 0 }).heights,
    );

    const gardenCtx = ringContext(gardenSpec);
    expect(heightAt(gardenCtx, 2, 16, 0)).toBe(
      terracedGardenV1Generator.heightAt(gardenCtx, 2, 16, 0),
    );
    const gardenTile = generateTile(gardenCtx, { level: 0, ts: 2, tu: 0 });
    expect(gardenTile.heights).toEqual(
      terracedGardenV1Generator.generateTile(gardenCtx, { level: 0, ts: 2, tu: 0 }).heights,
    );
  });

  it('alpine-fjord-v1 generates deep U-shaped sea-inlets, snow-capped cirque peaks, hanging tarns, cylinder scaling, and exact s = 0 wrap', async () => {
    const openSpec = { ...openBase, generator: 'alpine-fjord-v1' as const };
    const ctx = ringContext(openSpec);
    const ids = ctx.materialIds;

    expect(alpineFjordV1Generator.id).toBe('alpine-fjord-v1');
    expect(alpineFjordV1Generator.supportsEnds).toEqual(['rim', 'caps']);

    let minH = Number.POSITIVE_INFINITY;
    let maxH = Number.NEGATIVE_INFINITY;
    let waterCount = 0;
    let snowCount = 0;
    let rockCount = 0;
    let grassCount = 0;
    let hangingTarnCount = 0;

    const totalS = 64;
    const totalU = 32;
    for (let iu = 0; iu < totalU; iu++) {
      const uNorm = -0.9 + (iu / (totalU - 1)) * 1.8;
      for (let is = 0; is < totalS; is++) {
        const sNorm = is / totalS;
        const s = alpineFjordV1Generator.sampleCoarse(ctx, sNorm, uNorm);
        if (s.heightM < minH) minH = s.heightM;
        if (s.heightM > maxH) maxH = s.heightM;
        if (s.water) waterCount++;
        if (s.water && s.heightM > 20) hangingTarnCount++;
        if (s.material === ids.snow) snowCount++;
        if (s.material === ids.rock) rockCount++;
        if (s.material === ids.grass) grassCount++;
      }
    }

    expect(minH).toBeLessThan(-100);
    expect(maxH).toBeGreaterThan(500);
    expect(waterCount).toBeGreaterThan(totalS * totalU * 0.15);
    expect(snowCount).toBeGreaterThan(20);
    expect(rockCount).toBeGreaterThan(20);
    expect(grassCount).toBeGreaterThan(20);
    expect(hangingTarnCount).toBeGreaterThan(0);

    // Exact s = 0 / C wrap seam & tile-vs-pointwise parity
    const tiles0 = tilesAround(0, openSpec.circumferenceM);
    const hZero = alpineFjordV1Generator.heightAt(ctx, 0, 0, 1200);
    const hWrap = alpineFjordV1Generator.heightAt(ctx, tiles0, 0, 1200);
    expect(hWrap).toBe(hZero);

    const tileA = alpineFjordV1Generator.generateTile(ctx, { level: 0, ts: tiles0 - 1, tu: 0 });
    const tileB = alpineFjordV1Generator.generateTile(ctx, { level: 0, ts: 0, tu: 0 });
    expect(tileA.heights.length).toBe(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);
    expect(tileA.material.length).toBe(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES);
    for (let row = 1; row < TILE_HEIGHT_SAMPLES - 1; row++) {
      expect(tileA.heights[row * TILE_HEIGHT_SAMPLES + 65]).toBeCloseTo(
        tileB.heights[row * TILE_HEIGHT_SAMPLES + 1] as number,
        3,
      );
    }
    const sampleH = alpineFjordV1Generator.heightAt(ctx, 0, 12, 8);
    expect(tileB.heights[(8 + 1) * TILE_HEIGHT_SAMPLES + (12 + 1)]).toBeCloseTo(sampleH, 2);

    // Closed O'Neill cylinder scaling stays bounded well inside radius
    const cylSpec = { ...cylinderBase, generator: 'alpine-fjord-v1' as const };
    const cylCtx = ringContext(cylSpec);
    const cylOverview = alpineFjordV1Generator.generateOverview(cylCtx, 32, 16);
    expect(cylOverview.heights.length).toBe(32 * 16);
    expect(cylOverview.albedo.length).toBe(32 * 16 * 4);
    let cylMaxH = Number.NEGATIVE_INFINITY;
    let cylMinH = Number.POSITIVE_INFINITY;
    for (const h of cylOverview.heights) {
      if (h > cylMaxH) cylMaxH = h;
      if (h < cylMinH) cylMinH = h;
    }
    expect(cylMinH).toBeLessThan(-15);
    expect(cylMaxH).toBeGreaterThan(40);
    expect(cylMaxH).toBeLessThan(cylSpec.radiusM * 0.25);

    // Ground interface & capsule sweep
    const ground = alpineFjordV1Generator.groundFor(cylCtx);
    const gPos = { ts0: 5, s: 10, u: 2500, h: 0 };
    const gh = ground.heightAt(gPos.ts0, gPos.s, gPos.u);
    expect(Number.isFinite(gh)).toBe(true);
    const hit = ground.sweepCapsule({ ...gPos, h: gh + 20 }, { ...gPos, h: gh - 20 }, 0.4, 1.8);
    expect(hit.hitNormal).toBeDefined();
    expect(hit.hitNormal?.[2]).toBeGreaterThan(0);

    // Rule-9 L0 tile budget: real budget 20 ms, CI cap 10x = 200 ms
    const budget = await measureBudget(
      () => {
        alpineFjordV1Generator.generateTile(ctx, { level: 0, ts: 7, tu: 2 });
      },
      { rounds: 3, warmups: 1 },
    );
    console.log(
      `alpine-fjord-v1 L0 tile: ${budget.normalisedMs.toFixed(2)} ms after runner factor ${budget.runnerFactor.toFixed(2)} (real budget 20 ms)`,
    );
    expect(budget.normalisedMs).toBeLessThan(200);
  });

  it('lands on a dry terrace across the grand canal seam without filling the canal (#6102)', () => {
    registerAllWorldGenerators();
    const { spec } = ringSpecFromName('verdant-reach', { generator: 'terraced-garden-v1' });
    const ctx = ringContext(spec);
    expect(measureRingFacts(spec).landingM).toBe(0);
    const garden = terracedGardenV1Generator;
    const h = heightAt(ctx, 0, 0, 0);
    expect(h).toBeGreaterThan(0);
    expect(featuresNear(ctx, { ts0: 0, s: 0, u: 0, h }, 4_000).length).toBeGreaterThan(0);
    expect(garden.sampleCoarse(ctx, 0, 0).water).toBe(false);
    expect(garden.materialAt(ctx, 0, 0, 0)).toBe(ctx.materialIds.grass);
    for (const sign of [-1, 1]) {
      expect(heightAt(ctx, 0, sign * 32, sign * 32)).toBe(h);
      expect(heightAt(ctx, 0, sign * 600, 0)).toBeLessThan(0);
      expect(heightAt(ctx, 0, 0, sign * 600)).toBeLessThan(0);
    }
  });

  it('terraced-garden-v1 generates stepped agricultural terraces, geometric irrigation canals, cylinder scaling, and exact s = 0 wrap', async () => {
    const openSpec = { ...openBase, generator: 'terraced-garden-v1' as const };
    const ctx = ringContext(openSpec);
    const ids = ctx.materialIds;

    expect(terracedGardenV1Generator.id).toBe('terraced-garden-v1');
    expect(terracedGardenV1Generator.supportsEnds).toEqual(['rim', 'caps']);

    // Central axial grand canal at u = 0 is underwater
    const canalH = terracedGardenV1Generator.heightAt(ctx, 10, 0, 0);
    expect(canalH).toBeLessThan(0);
    expect(terracedGardenV1Generator.materialAt(ctx, 10, 0, 0)).toBe(ids.water);

    let grassCount = 0;
    let rockCount = 0;
    let waterCount = 0;
    let minH = Number.POSITIVE_INFINITY;
    let maxH = Number.NEGATIVE_INFINITY;
    const totalS = 64;
    const totalU = 40;
    for (let iu = 0; iu < totalU; iu++) {
      const uNorm = -0.92 + (iu / (totalU - 1)) * 1.84;
      for (let is = 0; is < totalS; is++) {
        const sNorm = is / totalS;
        const s = terracedGardenV1Generator.sampleCoarse(ctx, sNorm, uNorm);
        if (s.heightM < minH) minH = s.heightM;
        if (s.heightM > maxH) maxH = s.heightM;
        if (s.water) waterCount++;
        if (s.material === ids.grass) grassCount++;
        if (s.material === ids.rock) rockCount++;
      }
    }

    expect(minH).toBeLessThan(-10);
    expect(maxH).toBeGreaterThan(180);
    expect(waterCount).toBeGreaterThan(40);
    expect(grassCount).toBeGreaterThan(totalS * totalU * 0.45);
    expect(rockCount).toBeGreaterThan(40);

    // Exact s = 0 / C wrap seam & tile-vs-pointwise parity
    const tiles0 = tilesAround(0, openSpec.circumferenceM);
    const hZero = terracedGardenV1Generator.heightAt(ctx, 0, 0, 4200);
    const hWrap = terracedGardenV1Generator.heightAt(ctx, tiles0, 0, 4200);
    expect(hWrap).toBe(hZero);

    const tileA = terracedGardenV1Generator.generateTile(ctx, { level: 0, ts: tiles0 - 1, tu: 4 });
    const tileB = terracedGardenV1Generator.generateTile(ctx, { level: 0, ts: 0, tu: 4 });
    for (let row = 1; row < TILE_HEIGHT_SAMPLES - 1; row++) {
      expect(tileA.heights[row * TILE_HEIGHT_SAMPLES + 65]).toBeCloseTo(
        tileB.heights[row * TILE_HEIGHT_SAMPLES + 1] as number,
        3,
      );
    }
    const sampleH = terracedGardenV1Generator.heightAt(ctx, 0, 15, 4 * TILE_BASE_M + 10);
    expect(tileB.heights[(10 + 1) * TILE_HEIGHT_SAMPLES + (15 + 1)]).toBeCloseTo(sampleH, 2);

    // Closed O'Neill cylinder scaling stays gently bounded inside radius
    const cylSpec = { ...cylinderBase, generator: 'terraced-garden-v1' as const };
    const cylCtx = ringContext(cylSpec);
    const cylOverview = terracedGardenV1Generator.generateOverview(cylCtx, 32, 16);
    let cylMaxH = Number.NEGATIVE_INFINITY;
    for (const h of cylOverview.heights) {
      if (h > cylMaxH) cylMaxH = h;
    }
    expect(cylMaxH).toBeGreaterThan(35);
    expect(cylMaxH).toBeLessThan(cylSpec.radiusM * 0.15);

    // Ground sweep
    const ground = terracedGardenV1Generator.groundFor(cylCtx);
    const gPos = { ts0: 3, s: 22, u: 3000, h: 0 };
    const gh = ground.heightAt(gPos.ts0, gPos.s, gPos.u);
    const hit = ground.sweepCapsule({ ...gPos, h: gh + 15 }, { ...gPos, h: gh - 15 }, 0.4, 1.8);
    expect(hit.hitNormal).toBeDefined();
    expect(hit.hitNormal?.[2]).toBeGreaterThan(0);

    // Rule-9 L0 tile budget: real budget 20 ms, CI cap 10x = 200 ms
    const budget = await measureBudget(
      () => {
        terracedGardenV1Generator.generateTile(ctx, { level: 0, ts: 5, tu: 3 });
      },
      { rounds: 3, warmups: 1 },
    );
    console.log(
      `terraced-garden-v1 L0 tile: ${budget.normalisedMs.toFixed(2)} ms after runner factor ${budget.runnerFactor.toFixed(2)} (real budget 20 ms)`,
    );
    expect(budget.normalisedMs).toBeLessThan(200);
  });

  it('preserves s = 0 seam continuity on odd builderPeriodS and avoids coarse-LOD mis-wrap on non-PoT cylinders (#2723)', () => {
    // 1. Odd builderPeriodS (7) in terraced-garden-v1 must produce continuous orchard basins across s = 0 / C.
    const gardenSpec = { ...openBase, generator: 'terraced-garden-v1' as const };
    const baseCtx = ringContext(gardenSpec);
    const oddPeriodCtx = {
      ...baseCtx,
      builderPeriodS: 7,
      builderOctaves: { ...baseCtx.builderOctaves, firstPeriodX: 7 },
    };
    const tiles0 = tilesAround(0, gardenSpec.circumferenceM);
    for (const uFrac of [0.25, 0.35, 0.5, 0.65, 0.75]) {
      const uM = oddPeriodCtx.halfWidthM * uFrac;
      const hRight = terracedGardenV1Generator.heightAt(oddPeriodCtx, 0, 0.01, uM);
      const hLeft = terracedGardenV1Generator.heightAt(oddPeriodCtx, tiles0 - 1, 63.99, uM);
      expect(Math.abs(hRight - hLeft)).toBeLessThan(0.5);
    }

    // 2. Non-PoT cylinder (islandThree: tilesAround0 = 320) at level 7 (step = 128): ts = 2 starts at ts0 = 256 (16,384 m), NOT wrapped to ts = 0.
    for (const gen of [alpineFjordV1Generator, terracedGardenV1Generator]) {
      const cylSpec = { ...cylinderBase, generator: gen.id };
      const cylCtx = ringContext(cylSpec);
      expect(cylCtx.tilesAround0).toBe(320);

      const tile0 = gen.generateTile(cylCtx, { level: 7, ts: 0, tu: 0 });
      const tile2 = gen.generateTile(cylCtx, { level: 7, ts: 2, tu: 0 });
      // Interior sample (col = 1, row = 1) sits at s = ts * 128 * 64, u = 0 with level-7 octaves.
      const s2Expected = gen.heightAt(cylCtx, 2 * 128, 0, 0, octavesForLevel(7));
      const tile2OriginH = tile2.heights[1 * TILE_HEIGHT_SAMPLES + 1] as number;
      expect(tile2OriginH).toBeCloseTo(s2Expected, 2);

      // Verify tile2 is genuinely distinct from tile0 across interior samples.
      let maxDiff = 0;
      for (let i = 0; i < tile0.heights.length; i++) {
        const d = Math.abs((tile2.heights[i] as number) - (tile0.heights[i] as number));
        if (d > maxDiff) maxDiff = d;
      }
      expect(maxDiff).toBeGreaterThan(1e-2);
    }
  });
});

// Tests for pluggable world generators: `volcanic-caldera-v1` & `coral-atoll-v1` (#2219).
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
import { coralAtollV1Generator } from './coral-atoll-v1.ts';
import { generatorForSpec, hasWorldGenerator, listWorldGenerators } from './registry.ts';
import { volcanicCalderaV1Generator } from './volcanic-caldera-v1.ts';

describe('pluggable world generators: volcanic-caldera-v1 & coral-atoll-v1 (#2219)', () => {
  const openBase = ringSpecFromName('velvet-ridge', { ringClass: 'bishop' }).spec;
  const cylinderBase = ringSpecFromName('velvet-ridge', cylinderPresets.islandThree).spec;

  it('registers volcanic-caldera-v1 & coral-atoll-v1 alongside all built-in generators and dispatches live', () => {
    const ids = listWorldGenerators().map((g) => g.id);
    expect(ids.length).toBeGreaterThanOrEqual(9);
    for (const expected of [
      'alpine-fjord-v1',
      'archipelago-v1',
      'canyon-rift-v1',
      'coral-atoll-v1',
      'oneill-banded-v1',
      'oneill-habitat-v1',
      'ring-v1',
      'terraced-garden-v1',
      'volcanic-caldera-v1',
    ]) {
      expect(ids).toContain(expected);
      expect(hasWorldGenerator(expected)).toBe(true);
    }

    const calderaSpec = { ...openBase, generator: 'volcanic-caldera-v1' as const };
    const atollSpec = { ...openBase, generator: 'coral-atoll-v1' as const };
    expect(generatorForSpec(calderaSpec)).toBe(volcanicCalderaV1Generator);
    expect(generatorForSpec(atollSpec)).toBe(coralAtollV1Generator);

    const calderaCtx = ringContext(calderaSpec);
    expect(heightAt(calderaCtx, 3, 12, 600)).toBe(
      volcanicCalderaV1Generator.heightAt(calderaCtx, 3, 12, 600),
    );
    expect(generateTile(calderaCtx, { level: 0, ts: 3, tu: 0 }).heights).toEqual(
      volcanicCalderaV1Generator.generateTile(calderaCtx, { level: 0, ts: 3, tu: 0 }).heights,
    );

    const atollCtx = ringContext(atollSpec);
    expect(heightAt(atollCtx, 3, 12, 600)).toBe(
      coralAtollV1Generator.heightAt(atollCtx, 3, 12, 600),
    );
    expect(generateTile(atollCtx, { level: 0, ts: 3, tu: 0 }).heights).toEqual(
      coralAtollV1Generator.generateTile(atollCtx, { level: 0, ts: 3, tu: 0 }).heights,
    );
  });

  it('volcanic-caldera-v1 generates basalt rim walls, sunken turquoise crater lakes, cylinder scaling, and exact s = 0 wrap', async () => {
    const openSpec = { ...openBase, generator: 'volcanic-caldera-v1' as const };
    const ctx = ringContext(openSpec);
    const ids = ctx.materialIds;

    expect(volcanicCalderaV1Generator.id).toBe('volcanic-caldera-v1');
    expect(volcanicCalderaV1Generator.supportsEnds).toEqual(['rim', 'caps']);

    let maxH = Number.NEGATIVE_INFINITY;
    let rockCount = 0;
    let craterLakeCount = 0;
    let landCount = 0;

    const totalS = 64;
    const totalU = 36;
    for (let iu = 0; iu < totalU; iu++) {
      const uNorm = -0.9 + (iu / (totalU - 1)) * 1.8;
      for (let is = 0; is < totalS; is++) {
        const sNorm = is / totalS;
        const s = volcanicCalderaV1Generator.sampleCoarse(ctx, sNorm, uNorm);
        if (s.heightM > maxH) maxH = s.heightM;
        if (s.material === ids.rock) rockCount++;
        if (s.water && s.heightM > 0) craterLakeCount++;
        if (!s.water) landCount++;
      }
    }

    expect(maxH).toBeGreaterThan(450);
    expect(rockCount).toBeGreaterThan(100);
    expect(craterLakeCount).toBeGreaterThan(10);
    expect(landCount).toBeGreaterThan(totalS * totalU * 0.5);

    // Exact s = 0 / C wrap seam & tile-vs-pointwise parity
    const tiles0 = tilesAround(0, openSpec.circumferenceM);
    const hZero = volcanicCalderaV1Generator.heightAt(ctx, 0, 0, 1200);
    const hWrap = volcanicCalderaV1Generator.heightAt(ctx, tiles0, 0, 1200);
    expect(hWrap).toBe(hZero);

    const tileA = volcanicCalderaV1Generator.generateTile(ctx, { level: 0, ts: tiles0 - 1, tu: 0 });
    const tileB = volcanicCalderaV1Generator.generateTile(ctx, { level: 0, ts: 0, tu: 0 });
    expect(tileA.heights.length).toBe(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);
    expect(tileA.material.length).toBe(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES);
    for (let row = 1; row < TILE_HEIGHT_SAMPLES - 1; row++) {
      expect(tileA.heights[row * TILE_HEIGHT_SAMPLES + 65]).toBeCloseTo(
        tileB.heights[row * TILE_HEIGHT_SAMPLES + 1] as number,
        3,
      );
    }
    const sampleH = volcanicCalderaV1Generator.heightAt(ctx, 0, 14, 9);
    expect(tileB.heights[(9 + 1) * TILE_HEIGHT_SAMPLES + (14 + 1)]).toBeCloseTo(sampleH, 2);

    // Closed O'Neill cylinder scaling stays bounded well inside radius
    const cylSpec = { ...cylinderBase, generator: 'volcanic-caldera-v1' as const };
    const cylCtx = ringContext(cylSpec);
    const cylOverview = volcanicCalderaV1Generator.generateOverview(cylCtx, 32, 16);
    let cylMaxH = Number.NEGATIVE_INFINITY;
    for (const h of cylOverview.heights) {
      if (h > cylMaxH) cylMaxH = h;
    }
    expect(cylMaxH).toBeGreaterThan(50);
    expect(cylMaxH).toBeLessThan(cylSpec.radiusM * 0.25);

    const ground = volcanicCalderaV1Generator.groundFor(cylCtx);
    const gPos = { ts0: 4, s: 12, u: 1800, h: 0 };
    const gh = ground.heightAt(gPos.ts0, gPos.s, gPos.u);
    const hit = ground.sweepCapsule({ ...gPos, h: gh + 20 }, { ...gPos, h: gh - 20 }, 0.4, 1.8);
    expect(hit.hitNormal).toBeDefined();
    expect(hit.hitNormal?.[2]).toBeGreaterThan(0);

    // Rule-9 L0 tile budget: real budget 20 ms, CI cap 10x = 200 ms
    const budget = await measureBudget(
      () => {
        volcanicCalderaV1Generator.generateTile(ctx, { level: 0, ts: 7, tu: 2 });
      },
      { rounds: 3, warmups: 1 },
    );
    console.log(
      `volcanic-caldera-v1 L0 tile: ${budget.normalisedMs.toFixed(2)} ms after runner factor ${budget.runnerFactor.toFixed(2)} (real budget 20 ms)`,
    );
    expect(budget.normalisedMs).toBeLessThan(200);
  });

  it('coral-atoll-v1 generates shallow turquoise lagoon rings (-1.5..-6 m), white-sand barrier reefs, cobalt trenches, and exact s = 0 wrap', async () => {
    const openSpec = { ...openBase, generator: 'coral-atoll-v1' as const };
    const ctx = ringContext(openSpec);
    const ids = ctx.materialIds;

    expect(coralAtollV1Generator.id).toBe('coral-atoll-v1');
    expect(coralAtollV1Generator.supportsEnds).toEqual(['rim', 'caps']);

    let minH = Number.POSITIVE_INFINITY;
    let maxH = Number.NEGATIVE_INFINITY;
    let shallowLagoonCount = 0;
    let deepTrenchCount = 0;
    let sandCount = 0;
    let grassCount = 0;

    const totalS = 72;
    const totalU = 40;
    for (let iu = 0; iu < totalU; iu++) {
      const uNorm = -0.9 + (iu / (totalU - 1)) * 1.8;
      for (let is = 0; is < totalS; is++) {
        const sNorm = is / totalS;
        const s = coralAtollV1Generator.sampleCoarse(ctx, sNorm, uNorm);
        if (s.heightM < minH) minH = s.heightM;
        if (s.heightM > maxH) maxH = s.heightM;
        if (s.water && s.heightM >= -7.5 && s.heightM <= -0.5) shallowLagoonCount++;
        if (s.water && s.heightM < -120) deepTrenchCount++;
        if (s.material === ids.sand) sandCount++;
        if (s.material === ids.grass) grassCount++;
      }
    }

    expect(minH).toBeLessThan(-150);
    expect(maxH).toBeGreaterThan(8);
    expect(shallowLagoonCount).toBeGreaterThan(80);
    expect(deepTrenchCount).toBeGreaterThan(200);
    expect(sandCount).toBeGreaterThan(25);
    expect(grassCount).toBeGreaterThan(15);

    // Exact s = 0 / C wrap seam & tile-vs-pointwise parity
    const tiles0 = tilesAround(0, openSpec.circumferenceM);
    const hZero = coralAtollV1Generator.heightAt(ctx, 0, 0, 1200);
    const hWrap = coralAtollV1Generator.heightAt(ctx, tiles0, 0, 1200);
    expect(hWrap).toBe(hZero);

    const tileA = coralAtollV1Generator.generateTile(ctx, { level: 0, ts: tiles0 - 1, tu: 2 });
    const tileB = coralAtollV1Generator.generateTile(ctx, { level: 0, ts: 0, tu: 2 });
    for (let row = 1; row < TILE_HEIGHT_SAMPLES - 1; row++) {
      expect(tileA.heights[row * TILE_HEIGHT_SAMPLES + 65]).toBeCloseTo(
        tileB.heights[row * TILE_HEIGHT_SAMPLES + 1] as number,
        3,
      );
    }
    const sampleH = coralAtollV1Generator.heightAt(ctx, 0, 11, 2 * TILE_BASE_M + 7);
    expect(tileB.heights[(7 + 1) * TILE_HEIGHT_SAMPLES + (11 + 1)]).toBeCloseTo(sampleH, 2);

    // Closed O'Neill cylinder scaling stays gently bounded inside radius
    const cylSpec = { ...cylinderBase, generator: 'coral-atoll-v1' as const };
    const cylCtx = ringContext(cylSpec);
    const cylOverview = coralAtollV1Generator.generateOverview(cylCtx, 32, 16);
    let cylMinH = Number.POSITIVE_INFINITY;
    let cylMaxH = Number.NEGATIVE_INFINITY;
    for (const h of cylOverview.heights) {
      if (h < cylMinH) cylMinH = h;
      if (h > cylMaxH) cylMaxH = h;
    }
    expect(cylMinH).toBeLessThan(-25);
    expect(cylMaxH).toBeLessThan(cylSpec.radiusM * 0.15);

    const ground = coralAtollV1Generator.groundFor(cylCtx);
    const gPos = { ts0: 2, s: 18, u: 1200, h: 0 };
    const gh = ground.heightAt(gPos.ts0, gPos.s, gPos.u);
    const hit = ground.sweepCapsule({ ...gPos, h: gh + 20 }, { ...gPos, h: gh - 20 }, 0.4, 1.8);
    expect(hit.hitNormal).toBeDefined();
    expect(hit.hitNormal?.[2]).toBeGreaterThan(0);

    // Rule-9 L0 tile budget: real budget 20 ms, CI cap 10x = 200 ms
    const budget = await measureBudget(
      () => {
        coralAtollV1Generator.generateTile(ctx, { level: 0, ts: 4, tu: 1 });
      },
      { rounds: 3, warmups: 1 },
    );
    console.log(
      `coral-atoll-v1 L0 tile: ${budget.normalisedMs.toFixed(2)} ms after runner factor ${budget.runnerFactor.toFixed(2)} (real budget 20 ms)`,
    );
    expect(budget.normalisedMs).toBeLessThan(200);
  });
});

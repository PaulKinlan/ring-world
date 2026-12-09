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

  it('maintains 1 m cross-seam, cross-cell-border, and internal continuity plus islandThree L7 ts=2 wrap (#2797)', () => {
    for (const gen of [volcanicCalderaV1Generator, coralAtollV1Generator]) {
      for (const base of [openBase, cylinderBase]) {
        const spec = { ...base, generator: gen.id as 'volcanic-caldera-v1' | 'coral-atoll-v1' };
        const ctx = ringContext(spec);
        const C = spec.circumferenceM;
        const halfW = spec.widthM * 0.5;
        const cellsS =
          gen.id === 'volcanic-caldera-v1'
            ? Math.max(4, Math.min(20, Math.round(ctx.builderPeriodS * 0.75)))
            : Math.max(5, Math.min(24, Math.round(ctx.builderPeriodS)));
        const tiles0 = ctx.tilesAround0;

        // 1. Cross-seam continuity (s = C - 1 m vs s = 0) across u slices.
        const maxStepM = gen.id === 'volcanic-caldera-v1' ? 12 : 12;
        for (let iu = -8; iu <= 8; iu++) {
          const u = (iu / 9) * halfW * 0.9;
          const hBefore = gen.heightAt(ctx, tiles0 - 1, TILE_BASE_M - 1, u);
          const hAtZero = gen.heightAt(ctx, 0, 0, u);
          const hAfter = gen.heightAt(ctx, 0, 1, u);
          expect(Math.abs(hAtZero - hBefore)).toBeLessThan(maxStepM);
          expect(Math.abs(hAfter - hAtZero)).toBeLessThan(maxStepM);
        }

        // 2. Cross-cell-border continuity along sNorm = k / cellsS (±1 m) and uNorm = ±1/3 (±1 m).
        for (let k = 0; k < cellsS; k++) {
          const borderS = (k / cellsS) * C;
          const u = ((k % 5) - 2) * halfW * 0.35;
          const sLeft = borderS - 1;
          const sRight = borderS + 1;
          const tsL = Math.floor(sLeft / TILE_BASE_M);
          const tsR = Math.floor(sRight / TILE_BASE_M);
          const hL = gen.heightAt(ctx, tsL, sLeft - tsL * TILE_BASE_M, u);
          const hR = gen.heightAt(ctx, tsR, sRight - tsR * TILE_BASE_M, u);
          expect(Math.abs(hR - hL)).toBeLessThan(maxStepM);
        }
        for (const uBorder of [-halfW / 3, halfW / 3]) {
          for (let k = 0; k < 16; k++) {
            const absS = ((k + 0.37) / 16) * C;
            const ts = Math.floor(absS / TILE_BASE_M);
            const sOff = absS - ts * TILE_BASE_M;
            const hA = gen.heightAt(ctx, ts, sOff, uBorder - 1);
            const hB = gen.heightAt(ctx, ts, sOff, uBorder + 1);
            expect(Math.abs(hB - hA)).toBeLessThan(maxStepM);
          }
        }
      }

      // 3. Coarse-LOD islandThree L7 ts = 2 (tilesAround0 = 320, step = 128 -> 320 % 128 !== 0)
      // must NOT wrap ts = 2 back onto ts = 0!
      const cylSpec = {
        ...cylinderBase,
        generator: gen.id as 'volcanic-caldera-v1' | 'coral-atoll-v1',
      };
      const cylCtx = ringContext(cylSpec);
      const tileL7Ts2 = gen.generateTile(cylCtx, { level: 7, ts: 2, tu: 0 });
      const expectedAbsS = 2 * 128 * TILE_BASE_M; // 16,384 m
      const expectedTs0 = expectedAbsS / TILE_BASE_M; // 256
      // Column 1, row 1 is the tile's origin sample (s = expectedAbsS, u = 0) at level-7 octaves.
      const oct7 = 1;
      const pointAt2 = gen.heightAt(cylCtx, expectedTs0, 0, 0, oct7);
      const pointAt0 = gen.heightAt(cylCtx, 0, 0, 0, oct7);
      const tileSample = tileL7Ts2.heights[TILE_HEIGHT_SAMPLES + 1] as number;
      expect(tileSample).toBeCloseTo(pointAt2, 2);
      // Confirm across multiple rows/cols that tile ts=2 is genuinely distinct from tile ts=0.
      const tileL7Ts0 = gen.generateTile(cylCtx, { level: 7, ts: 0, tu: 0 });
      let maxDiff = Math.abs(pointAt2 - pointAt0);
      for (let i = 0; i < tileL7Ts2.heights.length; i++) {
        maxDiff = Math.max(
          maxDiff,
          Math.abs((tileL7Ts2.heights[i] as number) - (tileL7Ts0.heights[i] as number)),
        );
      }
      expect(maxDiff).toBeGreaterThan(1);
    }
  });
});

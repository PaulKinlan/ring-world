// Tests for Larry Niven's Fist-of-God pluggable Ringworld generator (`'fist-of-god-v1'`, #2219).
import {
  TILE_BASE_M,
  TILE_HEIGHT_SAMPLES,
  TILE_MATERIAL_SAMPLES,
  tilesAround,
} from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { type RingContext, ringContext } from '../context/ring-context.ts';
import { heightAt, octavesForLevel } from '../terrain/layers.ts';
import { generateTile } from '../terrain/tile.ts';
import { fistOfGodV1Generator } from './fist-of-god-v1.ts';
import {
  generatorForSpec,
  hasWorldGenerator,
  listWorldGenerators,
  registerAllWorldGenerators,
} from './registry.ts';

describe('pluggable world generator: fist-of-god-v1 (#2219)', () => {
  const openBase = ringSpecFromName('fist-impact-prime', { ringClass: 'bishop' }).spec;
  const cylinderBase = ringSpecFromName('fist-impact-cylinder', cylinderPresets.islandThree).spec;

  it('registers fist-of-god-v1 cleanly and dispatches live heightAt & generateTile', () => {
    registerAllWorldGenerators();
    expect(hasWorldGenerator('fist-of-god-v1')).toBe(true);
    const ids = listWorldGenerators().map((g) => g.id);
    expect(ids).toContain('fist-of-god-v1');
    expect(ids).toContain('ring-v1');

    const spec = { ...openBase, generator: 'fist-of-god-v1' as const };
    expect(generatorForSpec(spec)).toBe(fistOfGodV1Generator);
    expect(fistOfGodV1Generator.id).toBe('fist-of-god-v1');
    expect(fistOfGodV1Generator.supportsEnds).toEqual(['rim', 'caps']);

    const ctx = ringContext(spec);
    expect(heightAt(ctx, 4, 24, 300)).toBe(fistOfGodV1Generator.heightAt(ctx, 4, 24, 300));
    const tile = generateTile(ctx, { level: 0, ts: 4, tu: 0 });
    expect(tile.heights).toEqual(
      fistOfGodV1Generator.generateTile(ctx, { level: 0, ts: 4, tu: 0 }).heights,
    );
  });

  it('generates central stratospheric spires, terraced caldera walls, meltwater canyons, deep coastal bathymetry, and spill-mountain ridges', () => {
    const spec = { ...openBase, generator: 'fist-of-god-v1' as const };
    const ctx = ringContext(spec);
    const ids = ctx.materialIds;

    let minH = Number.POSITIVE_INFINITY;
    let maxH = Number.NEGATIVE_INFINITY;
    let waterCount = 0;
    let deepSeaCount = 0;
    let glacialWaterCount = 0;
    let sandCount = 0;
    let grassCount = 0;
    let rockCount = 0;
    let snowCount = 0;
    let summitScarCount = 0;

    const totalS = 96;
    const totalU = 40;
    for (let iu = 0; iu < totalU; iu++) {
      const uNorm = -0.94 + (iu / (totalU - 1)) * 1.88;
      for (let is = 0; is < totalS; is++) {
        const sNorm = is / totalS;
        const s = fistOfGodV1Generator.sampleCoarse(ctx, sNorm, uNorm);
        if (s.heightM < minH) minH = s.heightM;
        if (s.heightM > maxH) maxH = s.heightM;
        if (s.water) waterCount++;
        if (s.heightM < -120) deepSeaCount++;
        if (s.water && s.heightM > 20) glacialWaterCount++;
        if (s.material === ids.sand) sandCount++;
        if (s.material === ids.grass) grassCount++;
        if (s.material === ids.rock) rockCount++;
        if (s.material === ids.snow) snowCount++;
        if (s.material === ids.foundation) summitScarCount++;
      }
    }

    // Realistic deep ocean bathymetry (< 0) + towering stratospheric central spire
    expect(minH).toBeLessThan(-180);
    expect(maxH).toBeGreaterThan(1_200);
    expect(waterCount).toBeGreaterThan(totalS * totalU * 0.15);
    expect(deepSeaCount).toBeGreaterThan(totalS * totalU * 0.1);
    expect(glacialWaterCount).toBeGreaterThan(0);
    expect(sandCount).toBeGreaterThan(10);
    expect(grassCount).toBeGreaterThan(40);
    expect(rockCount).toBeGreaterThan(80);
    expect(snowCount).toBeGreaterThan(80);
    expect(summitScarCount).toBeGreaterThan(0);

    // Sweeping flanking spill-mountain ridges near the Ringworld rim edges (|uNorm| = 0.96)
    let rimMeanH = 0;
    for (let is = 0; is < 32; is++) {
      rimMeanH += fistOfGodV1Generator.sampleCoarse(ctx, is / 32, 0.96).heightM;
    }
    rimMeanH /= 32;
    expect(rimMeanH).toBeGreaterThan(250);
  });

  it('maintains exact circumferential s = 0 / C seam continuity for BOTH odd (builderPeriodS = 7) and even periods', () => {
    const spec = { ...openBase, generator: 'fist-of-god-v1' as const };
    const baseCtx = ringContext(spec);
    const tiles0 = tilesAround(0, spec.circumferenceM);

    for (const periodS of [7, 8, 11, 12]) {
      const testCtx: RingContext = {
        ...baseCtx,
        builderPeriodS: periodS,
        builderOctaves: {
          ...baseCtx.builderOctaves,
          firstPeriodX: periodS,
        },
      };

      for (const uFrac of [-0.85, -0.45, 0, 0.45, 0.85]) {
        const u = uFrac * testCtx.halfWidthM;
        const hZero = fistOfGodV1Generator.heightAt(testCtx, 0, 0, u);
        const hWrap = fistOfGodV1Generator.heightAt(testCtx, tiles0, 0, u);
        expect(hWrap).toBe(hZero);

        // Smooth continuity right across the s = C -> 0 boundary (0.02 m & explicit 1 m step)
        const hLeft = fistOfGodV1Generator.heightAt(testCtx, tiles0 - 1, TILE_BASE_M - 0.01, u);
        const hRight = fistOfGodV1Generator.heightAt(testCtx, 0, 0.01, u);
        expect(Math.abs(hLeft - hRight)).toBeLessThan(1.5);

        const hMinus1M = fistOfGodV1Generator.heightAt(testCtx, tiles0 - 1, TILE_BASE_M - 1, u);
        expect(Math.abs(hZero - hMinus1M)).toBeLessThan(15);

        const cZero = fistOfGodV1Generator.sampleCoarse(testCtx, 0, uFrac).heightM;
        const cNearOne = fistOfGodV1Generator.sampleCoarse(testCtx, 1 - 1e-6, uFrac).heightM;
        expect(Math.abs(cZero - cNearOne)).toBeLessThan(5.0);
      }

      // Explicit 1 m cross-cell-border continuity at EVERY impact-sector cell boundary (dx: +1 -> -1)
      const impactCount = Math.max(2, Math.min(10, Math.floor(Math.max(2, periodS) * 0.5)));
      const phaseShift = (((testCtx.builderBandPhase / (2 * Math.PI)) % 1) + 1) % 1;
      for (let k = 0; k < impactCount; k++) {
        const borderSNorm = ((((k - phaseShift) / impactCount) % 1) + 1) % 1;
        const borderSM = borderSNorm * spec.circumferenceM;
        for (const uFrac of [-0.6, 0, 0.6]) {
          const u = uFrac * testCtx.halfWidthM;
          const sA = borderSM - 0.5;
          const sB = borderSM + 0.5;
          const tsA = Math.floor(sA / TILE_BASE_M);
          const tsB = Math.floor(sB / TILE_BASE_M);
          const hA = fistOfGodV1Generator.heightAt(testCtx, tsA, sA - tsA * TILE_BASE_M, u);
          const hB = fistOfGodV1Generator.heightAt(testCtx, tsB, sB - tsB * TILE_BASE_M, u);
          expect(Math.abs(hB - hA)).toBeLessThan(15);
        }
      }

      // Dense 1 m interior radial sweep across spire -> annular moat -> terraced caldera -> outer sea
      // verifies zero discontinuous boolean height cliffs anywhere inside the impact sector.
      if (periodS === 8) {
        const centerSNorm = ((((0.5 - phaseShift) / impactCount) % 1) + 1) % 1;
        const centerSM = centerSNorm * spec.circumferenceM;
        const halfSectorM = spec.circumferenceM / (2 * impactCount);
        let maxInteriorStepM = 0;
        for (let i = 0; i < 400; i++) {
          const sA = centerSM + (i / 400) * halfSectorM;
          const sB = sA + 1;
          const tsA = Math.floor(sA / TILE_BASE_M);
          const tsB = Math.floor(sB / TILE_BASE_M);
          const hA = fistOfGodV1Generator.heightAt(testCtx, tsA, sA - tsA * TILE_BASE_M, 0);
          const hB = fistOfGodV1Generator.heightAt(testCtx, tsB, sB - tsB * TILE_BASE_M, 0);
          const stepM = Math.abs(hB - hA);
          if (stepM > maxInteriorStepM) maxInteriorStepM = stepM;
        }
        expect(maxInteriorStepM).toBeLessThan(25);
      }

      // Exact tile-border seam parity between ts = tiles0 - 1 (col 65) and ts = 0 (col 1)
      const tileLast = fistOfGodV1Generator.generateTile(testCtx, {
        level: 0,
        ts: tiles0 - 1,
        tu: 0,
      });
      const tileFirst = fistOfGodV1Generator.generateTile(testCtx, {
        level: 0,
        ts: 0,
        tu: 0,
      });
      for (let row = 1; row < TILE_HEIGHT_SAMPLES - 1; row++) {
        expect(tileLast.heights[row * TILE_HEIGHT_SAMPLES + 65]).toBeCloseTo(
          tileFirst.heights[row * TILE_HEIGHT_SAMPLES + 1] ?? 0,
          3,
        );
      }
    }
  });

  it('preserves exact coarse-LOD wrapping on non-power-of-two tilesAround0 (islandThree: 320 at level 7, ts = 2)', () => {
    const cylSpec = { ...cylinderBase, generator: 'fist-of-god-v1' as const };
    const cylCtx = ringContext(cylSpec);
    expect(cylCtx.tilesAround0).toBe(320);

    // Level 7 -> step = 128; 320 % 128 === 64 !== 0, so ts = 2 MUST stay at s = 16,384 m (NOT wrap to ts = 0!)
    const tileTs0 = fistOfGodV1Generator.generateTile(cylCtx, { level: 7, ts: 0, tu: 0 });
    const tileTs2 = fistOfGodV1Generator.generateTile(cylCtx, { level: 7, ts: 2, tu: 0 });
    const expectedAt16384 = fistOfGodV1Generator.heightAt(cylCtx, 256, 0, 0, octavesForLevel(7));
    const tileTs2Origin = tileTs2.heights[TILE_HEIGHT_SAMPLES + 1] ?? 0;
    expect(tileTs2Origin).toBeCloseTo(expectedAt16384, 2);

    // Confirm tileTs2 is genuinely distinct from tileTs0
    let maxDiff = 0;
    for (let i = 0; i < tileTs2.heights.length; i++) {
      const d = Math.abs((tileTs2.heights[i] ?? 0) - (tileTs0.heights[i] ?? 0));
      if (d > maxDiff) maxDiff = d;
    }
    expect(maxDiff).toBeGreaterThan(10);

    // Level 6 -> step = 64; 320 % 64 === 0, so ts = 5 wraps identically to ts = 0
    const tileL6A = fistOfGodV1Generator.generateTile(cylCtx, { level: 6, ts: 0, tu: 0 });
    const tileL6B = fistOfGodV1Generator.generateTile(cylCtx, { level: 6, ts: 5, tu: 0 });
    expect(tileL6B.heights).toEqual(tileL6A.heights);
  });

  it('scales safely on closed O’Neill cylinders, slices overview rows, sweeps ground capsules, and meets Rule-9 L0 tile budget', async () => {
    const cylSpec = { ...cylinderBase, generator: 'fist-of-god-v1' as const };
    const cylCtx = ringContext(cylSpec);

    const ovFull = fistOfGodV1Generator.generateOverview(cylCtx, 32, 16);
    const ovTop = fistOfGodV1Generator.generateOverview(cylCtx, 32, 16, [0, 8]);
    const ovBot = fistOfGodV1Generator.generateOverview(cylCtx, 32, 16, [8, 16]);
    expect(ovFull.heights.length).toBe(32 * 16);
    expect(ovTop.heights.length).toBe(32 * 8);
    expect(ovBot.heights.length).toBe(32 * 8);
    expect(Array.from(ovFull.heights.subarray(0, 32 * 8))).toEqual(Array.from(ovTop.heights));
    expect(Array.from(ovFull.heights.subarray(32 * 8))).toEqual(Array.from(ovBot.heights));

    let cylMinH = Number.POSITIVE_INFINITY;
    let cylMaxH = Number.NEGATIVE_INFINITY;
    for (const h of ovFull.heights) {
      if (h < cylMinH) cylMinH = h;
      if (h > cylMaxH) cylMaxH = h;
    }
    expect(cylMinH).toBeLessThan(-15);
    expect(cylMaxH).toBeGreaterThan(60);
    expect(cylMaxH).toBeLessThan(cylSpec.radiusM * 0.25);

    // Pointwise heightAt matches generateTile interior sample + non-finite guards stay finite
    const tile0 = fistOfGodV1Generator.generateTile(cylCtx, { level: 0, ts: 0, tu: 0 });
    expect(tile0.heights.length).toBe(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);
    expect(tile0.material.length).toBe(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES);
    const pointH = fistOfGodV1Generator.heightAt(cylCtx, 0, 19, 11);
    expect(tile0.heights[(11 + 1) * TILE_HEIGHT_SAMPLES + (19 + 1)]).toBeCloseTo(pointH, 2);
    expect(Number.isFinite(fistOfGodV1Generator.heightAt(cylCtx, Number.NaN, 0, 0))).toBe(true);
    expect(() => fistOfGodV1Generator.generateTile(cylCtx, { level: 0, ts: 1.5, tu: 0 })).toThrow(
      RangeError,
    );

    // Ground interface & capsule sweep produce finite unit normal
    const ground = fistOfGodV1Generator.groundFor(cylCtx);
    const gPos = { ts0: 6, s: 14, u: 1200, h: 0 };
    const gh = ground.heightAt(gPos.ts0, gPos.s, gPos.u);
    expect(Number.isFinite(gh)).toBe(true);
    const hit = ground.sweepCapsule({ ...gPos, h: gh + 25 }, { ...gPos, h: gh - 25 }, 0.4, 1.8);
    expect(hit.hitNormal).toBeDefined();
    const [nx, ny, nz] = hit.hitNormal ?? [0, 0, 0];
    expect(Math.hypot(nx, ny, nz)).toBeCloseTo(1, 5);
    expect(nz).toBeGreaterThan(0);

    // Determinism check on small open ring preset
    const smallSpec = ringSpecFromName('fist-small', {
      ...presets.small,
      generator: 'fist-of-god-v1',
    }).spec;
    const smallCtx = ringContext(smallSpec);
    const t1 = fistOfGodV1Generator.generateTile(smallCtx, { level: 0, ts: 3, tu: 1 });
    const t2 = fistOfGodV1Generator.generateTile(smallCtx, { level: 0, ts: 3, tu: 1 });
    expect(t1.heights).toEqual(t2.heights);
    expect(t1.material).toEqual(t2.material);

    // Rule-9 L0 tile budget: real budget 20 ms, CI cap 10x = 200 ms (no ratio assertions, no raw performance.now)
    const openCtx = ringContext({ ...openBase, generator: 'fist-of-god-v1' as const });
    const budget = await measureBudget(
      () => {
        fistOfGodV1Generator.generateTile(openCtx, { level: 0, ts: 7, tu: 2 });
      },
      { rounds: 3, warmups: 1 },
    );
    console.info(
      `fist-of-god-v1 L0 tile: ${budget.normalisedMs.toFixed(2)} ms after runner factor ${budget.runnerFactor.toFixed(2)} (real budget 20 ms)`,
    );
    expect(budget.normalisedMs).toBeLessThan(200);
  });
});

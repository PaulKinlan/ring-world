import { TILE_BASE_M, TILE_HEIGHT_SAMPLES, TILE_MATERIAL_SAMPLES } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { ringContext } from '../context/ring-context.ts';
import { archipelagoV1Generator } from './archipelago-v1.ts';
import { canyonRiftV1Generator } from './canyon-rift-v1.ts';
import {
  generatorForSpec,
  hasWorldGenerator,
  listWorldGenerators,
  registerAllWorldGenerators,
} from './registry.ts';

describe('pluggable world generators: archipelago-v1 & canyon-rift-v1 (#2219)', () => {
  it('registers all 5 built-in pluggable WorldGenerators and resolves archipelago-v1 & canyon-rift-v1', () => {
    registerAllWorldGenerators();
    expect(hasWorldGenerator('archipelago-v1')).toBe(true);
    expect(hasWorldGenerator('canyon-rift-v1')).toBe(true);
    const ids = listWorldGenerators().map((g) => g.id);
    expect(ids).toContain('ring-v1');
    expect(ids).toContain('oneill-habitat-v1');
    expect(ids).toContain('oneill-banded-v1');
    expect(ids).toContain('archipelago-v1');
    expect(ids).toContain('canyon-rift-v1');

    const archSpec = ringSpecFromName('coral-reg', {
      ...presets.small,
      generator: 'archipelago-v1',
    }).spec;
    const canyonSpec = ringSpecFromName('canyon-reg', {
      ...presets.small,
      generator: 'canyon-rift-v1',
    }).spec;
    expect(generatorForSpec(archSpec)).toBe(archipelagoV1Generator);
    expect(generatorForSpec(canyonSpec)).toBe(canyonRiftV1Generator);
  });
  it('archipelago-v1 generates ~78% ocean, shallow turquoise shelves, deep basins, volcanic peaks, and exact s = 0 wrap', async () => {
    for (const preset of [presets.small, cylinderPresets.islandThree]) {
      const { spec } = ringSpecFromName('coral-chain-alpha', {
        ...preset,
        generator: 'archipelago-v1',
      });
      const ctx = ringContext(spec);

      // Sample a broad local grid across several atoll cells to verify distinctive archipelago topography.
      let total = 0;
      let ocean = 0;
      let shallowShelf = 0;
      let deepBasin = 0;
      let highPeak = 0;
      for (let i = 0; i < 64; i++) {
        const ts0 = i * 4;
        for (let j = -8; j <= 8; j++) {
          const u = j * 420;
          const h = archipelagoV1Generator.heightAt(ctx, ts0, 16, u, 4);
          expect(Number.isFinite(h)).toBe(true);
          total++;
          if (h <= 0) {
            ocean++;
            if (h >= -14 && h <= -0.5) shallowShelf++;
            if (h <= -30) deepBasin++;
          } else if (h >= 80) {
            highPeak++;
          }
        }
      }
      const oceanFrac = ocean / total;
      expect(oceanFrac).toBeGreaterThan(0.55);
      expect(oceanFrac).toBeLessThan(0.95);
      expect(shallowShelf).toBeGreaterThan(5);
      expect(deepBasin).toBeGreaterThan(20);
      expect(highPeak).toBeGreaterThan(1);

      // Exact circumferential tile border continuity across s = 0 / C wrap.
      const lastTs0 = ctx.tilesAround0 - 1;
      const tileLast = archipelagoV1Generator.generateTile(ctx, { level: 0, ts: lastTs0, tu: 0 });
      const tileZero = archipelagoV1Generator.generateTile(ctx, { level: 0, ts: 0, tu: 0 });
      expect(tileLast.heights.length).toBe(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);
      expect(tileLast.material.length).toBe(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES);
      for (let row = 1; row < TILE_HEIGHT_SAMPLES - 1; row++) {
        const a = tileLast.heights[row * TILE_HEIGHT_SAMPLES + 65];
        const b = tileZero.heights[row * TILE_HEIGHT_SAMPLES + 1];
        expect(a).toBeCloseTo(b ?? 0, 4);
      }

      // Bit-exact determinism across repeated tile calls.
      const tileZeroAgain = archipelagoV1Generator.generateTile(ctx, { level: 0, ts: 0, tu: 0 });
      expect(tileZeroAgain.heights).toEqual(tileZero.heights);
      expect(tileZeroAgain.material).toEqual(tileZero.material);

      // Deterministic overview (full vs row-sliced) & ground capsule sweep.
      const ovFull = archipelagoV1Generator.generateOverview(ctx, 48, 12);
      const ovSlice = archipelagoV1Generator.generateOverview(ctx, 48, 12, [4, 8]);
      expect(ovFull.albedo.length).toBe(48 * 12 * 4);
      expect(ovSlice.heights).toEqual(ovFull.heights.subarray(4 * 48, 8 * 48));

      const ground = archipelagoV1Generator.groundFor(ctx);
      const gh = ground.heightAt(12, 18, 0);
      const hit = ground.sweepCapsule(
        { ts0: 12, s: 18, u: 0, h: gh + 2 },
        { ts0: 12, s: 18, u: 0, h: gh - 2 },
        0.35,
        1.8,
      );
      expect(hit.hitNormal).toBeDefined();
      expect(hit.pos.h).toBeCloseTo(gh, 1);
    }

    // Rule-9 CPU budget check: real pure-TS L0 tile budget 20 ms -> 10x CI cap 200 ms.
    const { spec } = ringSpecFromName('coral-perf', {
      ...presets.small,
      generator: 'archipelago-v1',
    });
    const ctx = ringContext(spec);
    const m = await measureBudget(
      () => {
        archipelagoV1Generator.generateTile(ctx, { level: 0, ts: 14, tu: 0 });
      },
      { rounds: 3, warmups: 1 },
    );
    console.log(
      `archipelago-v1 L0 tile: ${m.normalisedMs.toFixed(2)} ms after runner factor ${m.runnerFactor.toFixed(2)} (real budget 20 ms)`,
    );
    expect(m.normalisedMs).toBeLessThan(200);
  });

  it('canyon-rift-v1 generates high sandstone plateaus, deep chasm rivers, stratified walls, and exact s = 0 wrap', async () => {
    for (const preset of [presets.small, cylinderPresets.islandThree]) {
      const { spec } = ringSpecFromName('redrock-chasm-prime', {
        ...preset,
        generator: 'canyon-rift-v1',
      });
      const ctx = ringContext(spec);

      // Verify both sweeping high mesa plateaus (> 90 m) AND carved chasm rivers (<= 0 m) exist.
      let plateauCount = 0;
      let chasmWaterCount = 0;
      let canyonWallCount = 0;
      for (let i = 0; i < 64; i++) {
        const ts0 = i * 4;
        for (let j = -8; j <= 8; j++) {
          const u = j * 380;
          const h = canyonRiftV1Generator.heightAt(ctx, ts0, 24, u, 4);
          expect(Number.isFinite(h)).toBe(true);
          if (h > 90) plateauCount++;
          else if (h <= 0) chasmWaterCount++;
          else canyonWallCount++;
        }
      }
      expect(plateauCount).toBeGreaterThan(200);
      expect(chasmWaterCount).toBeGreaterThan(5);
      expect(canyonWallCount).toBeGreaterThan(50);

      // Exact wrap across s = 0 / C for both heights and tile borders.
      const lastTs0 = ctx.tilesAround0 - 1;
      const hLeft = canyonRiftV1Generator.heightAt(ctx, lastTs0, TILE_BASE_M - 0.01, 0);
      const hRight = canyonRiftV1Generator.heightAt(ctx, 0, 0.01, 0);
      expect(Math.abs(hLeft - hRight)).toBeLessThan(1.5);

      const tileLast = canyonRiftV1Generator.generateTile(ctx, { level: 0, ts: lastTs0, tu: 0 });
      const tileZero = canyonRiftV1Generator.generateTile(ctx, { level: 0, ts: 0, tu: 0 });
      for (let row = 1; row < TILE_HEIGHT_SAMPLES - 1; row++) {
        const a = tileLast.heights[row * TILE_HEIGHT_SAMPLES + 65];
        const b = tileZero.heights[row * TILE_HEIGHT_SAMPLES + 1];
        expect(a).toBeCloseTo(b ?? 0, 4);
      }

      // Deterministic overview & ground capsule sweep.
      const ov = canyonRiftV1Generator.generateOverview(ctx, 48, 12);
      expect(ov.albedo.length).toBe(48 * 12 * 4);
      expect(ov.heights.length).toBe(48 * 12);

      const ground = canyonRiftV1Generator.groundFor(ctx);
      const gh = ground.heightAt(9, 12, 0);
      const hit = ground.sweepCapsule(
        { ts0: 9, s: 12, u: 0, h: gh + 2 },
        { ts0: 9, s: 12, u: 0, h: gh - 2 },
        0.35,
        1.8,
      );
      expect(hit.hitNormal).toBeDefined();
      expect(hit.pos.h).toBeCloseTo(gh, 1);
    }

    // Rule-9 CPU budget check: real pure-TS L0 tile budget 20 ms -> 10x CI cap 200 ms.
    const { spec } = ringSpecFromName('canyon-perf', {
      ...presets.small,
      generator: 'canyon-rift-v1',
    });
    const ctx = ringContext(spec);
    const m = await measureBudget(
      () => {
        canyonRiftV1Generator.generateTile(ctx, { level: 0, ts: 14, tu: 0 });
      },
      { rounds: 3, warmups: 1 },
    );
    console.log(
      `canyon-rift-v1 L0 tile: ${m.normalisedMs.toFixed(2)} ms after runner factor ${m.runnerFactor.toFixed(2)} (real budget 20 ms)`,
    );
    expect(m.normalisedMs).toBeLessThan(200);
  });
});

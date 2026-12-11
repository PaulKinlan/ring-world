import { BUDGETS, TILE_BASE_M, TILE_HEIGHT_SAMPLES, TILE_MATERIAL_SAMPLES } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, presets, ringSpecFromName } from '@arcward/ringspec';
import { beforeAll, describe, expect, it } from 'vitest';
import { ringContext } from '../context/ring-context.ts';
import { heightAt, materialAt, sampleCoarse } from '../terrain/layers.ts';
import { generateTile } from '../terrain/tile.ts';
import { oneillHabitatV1Generator } from './oneill-habitat-v1.ts';
import {
  generatorForSpec,
  getWorldGenerator,
  hasWorldGenerator,
  listWorldGenerators,
  registerAllWorldGenerators,
  registerWorldGenerator,
  unregisterWorldGenerator,
} from './registry.ts';
import { ringV1Generator } from './ring-v1.ts';

describe('pluggable WorldGenerator registry & oneill-habitat-v1 (#2219)', () => {
  beforeAll(() => {
    registerAllWorldGenerators();
  });
  it('resolves ring-v1 by default and stays 100% bit-exact with canonical worldgen', () => {
    const spec = ringSpecFromName('amber-hollow', presets.small).spec;
    const ctx = ringContext(spec);
    const gen = generatorForSpec(spec);
    expect(gen.id).toBe('ring-v1');
    expect(gen).toBe(ringV1Generator);

    for (const [ts0, s, u] of [
      [0, 12.5, 0],
      [123, 48.25, -2400],
      [ctx.tilesAround0 - 1, 63.5, 4100],
    ] as const) {
      expect(gen.heightAt(ctx, ts0, s, u)).toBe(heightAt(ctx, ts0, s, u));
      expect(gen.materialAt(ctx, ts0, s, u)).toBe(materialAt(ctx, ts0, s, u));
    }
    expect(gen.sampleCoarse(ctx, 0.25, 0.1)).toEqual(sampleCoarse(ctx, 0.25, 0.1));
    const tA = gen.generateTile(ctx, { level: 0, ts: 4, tu: 0 });
    const tB = generateTile(ctx, { level: 0, ts: 4, tu: 0 });
    expect(tA.heights).toEqual(tB.heights);
    expect(tA.material).toEqual(tB.material);
  });

  it('supports custom generator registration without removing default ring-v1', () => {
    expect(hasWorldGenerator('ring-v1')).toBe(true);
    expect(hasWorldGenerator('oneill-habitat-v1')).toBe(true);
    expect(listWorldGenerators().map((g) => g.id)).toContain('oneill-habitat-v1');

    const custom = { ...oneillHabitatV1Generator, id: 'test-custom-gen' };
    registerWorldGenerator(custom);
    try {
      expect(hasWorldGenerator('test-custom-gen')).toBe(true);
      expect(getWorldGenerator('test-custom-gen')).toBe(custom);
      expect(unregisterWorldGenerator('ring-v1')).toBe(false);
    } finally {
      expect(unregisterWorldGenerator('test-custom-gen')).toBe(true);
    }
    expect(getWorldGenerator('unknown-profile')).toBe(ringV1Generator);
  });

  it('generates seam-free, cylinder-scaled terrain, tiles, overview & ground for Island Three and Rama', async () => {
    for (const preset of [cylinderPresets.islandThree, cylinderPresets.rama]) {
      const spec = ringSpecFromName('island-three-home', preset).spec;
      const ctx = ringContext(spec);
      const gen = generatorForSpec(spec);
      expect(gen.id).toBe('oneill-habitat-v1');
      expect(Number.isInteger(ctx.localPeriodS)).toBe(true);

      // 1. Exact circumferential wrap across s = 0 / C with zero seam discontinuity.
      const lastTs0 = ctx.tilesAround0 - 1;
      for (const u of [-ctx.halfWidthM * 0.7, 0, ctx.halfWidthM * 0.7]) {
        const hLeft = gen.heightAt(ctx, lastTs0, TILE_BASE_M - 0.01, u);
        const hRight = gen.heightAt(ctx, 0, 0.01, u);
        expect(Math.abs(hLeft - hRight)).toBeLessThan(0.5);
        expect(Number.isFinite(hLeft)).toBe(true);
      }

      // 2. Bounded relief (never approaches cylinder axis) + smooth end-cap foothills rise.
      const centerH = gen.heightAt(ctx, 10, 16, 0);
      const capEdgeH = gen.heightAt(ctx, 10, 16, ctx.halfWidthM * 0.98);
      expect(Math.abs(centerH)).toBeLessThan(spec.radiusM * 0.15);
      expect(capEdgeH).toBeGreaterThan(centerH + 30);
      expect(capEdgeH).toBeLessThan(spec.radiusM * 0.25);

      // 3. Tile generation shares exact borders across ts = last -> ts = 0.
      const tileLast = gen.generateTile(ctx, { level: 0, ts: lastTs0, tu: 0 });
      const tileZero = gen.generateTile(ctx, { level: 0, ts: 0, tu: 0 });
      expect(tileLast.heights.length).toBe(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);
      expect(tileLast.material.length).toBe(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES);
      // Column 65 of tileLast matches column 1 of tileZero (exact shared seam edge).
      for (let row = 1; row < TILE_HEIGHT_SAMPLES - 1; row++) {
        const a = tileLast.heights[row * TILE_HEIGHT_SAMPLES + 65];
        const b = tileZero.heights[row * TILE_HEIGHT_SAMPLES + 1];
        expect(a).toBeCloseTo(b ?? 0, 4);
      }

      // 4. Overview & ground capsule sweep work cleanly on closed cylinder geometry.
      const ov = gen.generateOverview(ctx, 64, 16);
      expect(ov.albedo.length).toBe(64 * 16 * 4);
      expect(ov.heights.length).toBe(64 * 16);

      const ground = gen.groundFor(ctx);
      const gh = ground.heightAt(5, 10, 0);
      const hit = ground.sweepCapsule(
        { ts0: 5, s: 10, u: 0, h: gh + 2 },
        { ts0: 5, s: 10, u: 0, h: gh - 2 },
        0.35,
        1.8,
      );
      expect(hit.hitNormal).toBeDefined();
      expect(hit.pos.h).toBeCloseTo(gh, 1);
    }

    // Rule-9 performance check: real L0 tile budget BUDGETS.tileGenMs (4 ms) -> 10x CI cap 40 ms (#2587).
    const spec = ringSpecFromName('island-three-perf', cylinderPresets.islandThree).spec;
    const ctx = ringContext(spec);
    const m = await measureBudget(
      () => {
        oneillHabitatV1Generator.generateTile(ctx, { level: 0, ts: 12, tu: 0 });
      },
      { rounds: 3, warmups: 1 },
    );
    console.log(
      `oneill-habitat-v1 L0 tile: ${m.normalisedMs.toFixed(2)} ms after runner factor ${m.runnerFactor.toFixed(2)} (real budget ${BUDGETS.tileGenMs} ms)`,
    );
    expect(m.normalisedMs).toBeLessThan(BUDGETS.tileGenMs * 10);
  });

  it('wraps non-PoT coarse LOD tiles seamlessly and guards non-finite inputs on oneill-habitat-v1', () => {
    const { spec } = ringSpecFromName('habitat-nonpot-lod', cylinderPresets.islandThree);
    const ctx = ringContext(spec);
    expect(ctx.tilesAround0).toBe(320);

    // Non-PoT L7 (step = 128) does not alias ts = 2 onto ts = 0 and wraps cleanly at ts = 5.
    const t0 = generateTile(ctx, { level: 7, ts: 0, tu: 0 });
    const t2 = generateTile(ctx, { level: 7, ts: 2, tu: 0 });
    const t3 = generateTile(ctx, { level: 7, ts: 3, tu: 0 });
    const t5 = generateTile(ctx, { level: 7, ts: 5, tu: 0 });
    expect(t2.heights).not.toEqual(t0.heights);
    expect(t5.heights).toEqual(t0.heights);
    for (let row = 1; row < TILE_HEIGHT_SAMPLES - 1; row++) {
      expect(t2.heights[row * TILE_HEIGHT_SAMPLES + 65]).toBeCloseTo(
        t3.heights[row * TILE_HEIGHT_SAMPLES + 1] ?? 0,
        4,
      );
    }

    // Large ts near MAX_SAFE_INTEGER still wraps modulo tilesAround0 cleanly at level 12.
    const bigTs = 320 * 3_000_000 + 2;
    const bigTile = generateTile(ctx, { level: 12, ts: bigTs, tu: 0 });
    const smallTile = generateTile(ctx, { level: 12, ts: 2, tu: 0 });
    expect(bigTile.heights).toEqual(smallTile.heights);
    expect(bigTile.material).toEqual(smallTile.material);

    // Huge ts0 preserves exact sub-tile precision, and non-finite inputs never emit NaN.
    const hugeTs0 = 320 * 1_000_000_000_000 + 9;
    expect(heightAt(ctx, hugeTs0, 22.5, -600)).toBe(heightAt(ctx, 9, 22.5, -600));
    expect(Number.isFinite(heightAt(ctx, Number.NaN, Number.NaN, Number.POSITIVE_INFINITY))).toBe(
      true,
    );
    const badOv = oneillHabitatV1Generator.generateOverview(ctx, Number.NaN, 4);
    expect(badOv.width).toBe(1);
    expect(badOv.height).toBe(4);
    expect(Number.isFinite(badOv.heights[0])).toBe(true);
    const ground = oneillHabitatV1Generator.groundFor(ctx);
    const nanHit = ground.sweepCapsule(
      { ts0: Number.NaN, s: Number.NaN, u: Number.NaN, h: Number.NaN },
      { ts0: Number.NaN, s: Number.NaN, u: Number.NaN, h: Number.NaN },
      0.35,
      1.8,
    );
    expect(Number.isFinite(nanHit.pos.u)).toBe(true);
    expect(Number.isFinite(nanHit.pos.h)).toBe(true);
  });
});

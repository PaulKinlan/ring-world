import {
  type RingSpec,
  TILE_HEIGHT_SAMPLES,
  TILE_LEVELS,
  TILE_MATERIAL_SAMPLES,
} from '@arcward/core';
import { cylinderPresets, presets, ringSpecFromName } from '@arcward/ringspec';
import { beforeAll, describe, expect, it } from 'vitest';
import { ringContext } from '../context/ring-context.ts';
import { generateOverview } from '../overview/overview.ts';
import { groundFor } from '../terrain/ground.ts';
import { heightAt, materialAt, sampleCoarse } from '../terrain/layers.ts';
import { generateTile } from '../terrain/tile.ts';
import { resolveNonDefaultGenerator } from './dispatch.ts';
import { oneillHabitatV1Generator } from './oneill-habitat-v1.ts';
import {
  generatorForSpec,
  getWorldGenerator,
  hasWorldGenerator,
  registerAllWorldGenerators,
  registerWorldGenerator,
  unregisterWorldGenerator,
} from './registry.ts';
import { ringV1Generator } from './ring-v1.ts';

describe('live WorldGenerator entrypoint dispatch (#2219, #3198)', () => {
  beforeAll(() => {
    registerAllWorldGenerators();
  });
  it('fast-paths open rings bit-exact with canonical ring-v1', () => {
    const { spec } = ringSpecFromName('amber-hollow', presets.small);
    const ctx = ringContext(spec);
    expect(resolveNonDefaultGenerator(spec)).toBeNull();

    expect(heightAt(ctx, 12, 16, 400)).toBe(ringV1Generator.heightAt(ctx, 12, 16, 400));
    expect(materialAt(ctx, 12, 16, 400)).toBe(ringV1Generator.materialAt(ctx, 12, 16, 400));
    expect(sampleCoarse(ctx, 0.3, -0.2)).toEqual(ringV1Generator.sampleCoarse(ctx, 0.3, -0.2));

    const tile = generateTile(ctx, { level: 0, ts: 5, tu: 0 });
    const refTile = ringV1Generator.generateTile(ctx, { level: 0, ts: 5, tu: 0 });
    expect(tile.heights).toEqual(refTile.heights);
    expect(tile.material).toEqual(refTile.material);

    const ov = generateOverview(ctx, 32, 8);
    const refOv = ringV1Generator.generateOverview(ctx, 32, 8);
    expect(ov.heights).toEqual(refOv.heights);
    expect(ov.albedo).toEqual(refOv.albedo);
  });

  it('dispatches Island Three (C = 20,480 m) & Rama live across all tile levels 0..12 with bounded relief', () => {
    for (const preset of [cylinderPresets.islandThree, cylinderPresets.rama]) {
      const { spec } = ringSpecFromName('island-live-dispatch', preset);
      const ctx = ringContext(spec);
      expect(resolveNonDefaultGenerator(spec)).toBe(oneillHabitatV1Generator);

      // Live entrypoints match oneillHabitatV1Generator identically across all 6 methods.
      expect(heightAt(ctx, 4, 20, 0)).toBe(oneillHabitatV1Generator.heightAt(ctx, 4, 20, 0));
      expect(materialAt(ctx, 4, 20, 0)).toBe(oneillHabitatV1Generator.materialAt(ctx, 4, 20, 0));
      expect(sampleCoarse(ctx, 0.125, 0)).toEqual(
        oneillHabitatV1Generator.sampleCoarse(ctx, 0.125, 0),
      );

      // Every LOD level 0..12 generates cleanly on C = 20,480 m without throwing and stays well below cylinder radius.
      for (let level = 0; level < TILE_LEVELS; level++) {
        const tile = generateTile(ctx, { level, ts: 0, tu: 0 });
        expect(tile.heights.length).toBe(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);
        expect(tile.material.length).toBe(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES);
        expect(Number.isFinite(tile.minH)).toBe(true);
        expect(Number.isFinite(tile.maxH)).toBe(true);
        // Never generates giant 2.8 km Ringworld mountains inside a 3.2 km cylinder!
        expect(tile.maxH).toBeLessThan(spec.radiusM * 0.25);
        expect(tile.minH).toBeGreaterThan(-spec.radiusM * 0.25);
      }

      const ov = generateOverview(ctx, 64, 16);
      const refOv = oneillHabitatV1Generator.generateOverview(ctx, 64, 16);
      expect(ov.heights).toEqual(refOv.heights);
      expect(ov.albedo).toEqual(refOv.albedo);

      const ground = groundFor(ctx);
      expect(ground.heightAt(4, 20, 0)).toBe(oneillHabitatV1Generator.heightAt(ctx, 4, 20, 0));
    }

    // Explicit generator: 'ring-v1' on a cylinder spec stays on canonical ring-v1 (no override).
    const { spec: ramaSpec } = ringSpecFromName('rama-explicit-ringv1', cylinderPresets.rama);
    expect(resolveNonDefaultGenerator({ ...ramaSpec, generator: 'ring-v1' })).toBeNull();
    // Closed cylinder with omitted generator auto-selects oneill-habitat-v1.
    const { spec: omittedGen } = ringSpecFromName('cyl-omitted-gen', {
      ...cylinderPresets.islandThree,
      generator: undefined,
    });
    expect(resolveNonDefaultGenerator(omittedGen)).toBe(oneillHabitatV1Generator);
  });

  it('dispatches custom registered WorldGenerators through all 6 live entrypoints without recursion', () => {
    const flatH = 42.5;
    const customId = 'test-live-dispatch-flat';
    registerWorldGenerator({
      id: customId,
      label: 'Test Flat',
      summary: 'Flat plateau test generator.',
      supportsEnds: ['rim', 'caps'],
      heightAt: () => flatH,
      materialAt: (ctx) => ctx.materialIds.sand,
      sampleCoarse: (ctx) => ({
        heightM: flatH,
        albedo: [0.9, 0.8, 0.5],
        water: false,
        material: ctx.materialIds.sand,
      }),
      generateTile: (ctx, key) => ({
        key,
        ringKey: ctx.ringKey,
        heights: new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES).fill(flatH),
        material: new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES).fill(
          ctx.materialIds.sand,
        ),
        minH: flatH,
        maxH: flatH,
      }),
      generateOverview: (ctx, width, height, rows) => {
        const r0 = rows ? rows[0] : 0;
        const r1 = rows ? rows[1] : height;
        const n = width * (r1 - r0);
        return {
          ringKey: ctx.ringKey,
          width,
          height,
          rows: [r0, r1],
          albedo: new Uint8Array(n * 4).fill(128),
          heights: new Float32Array(n).fill(flatH),
        };
      },
      groundFor: () => ({
        heightAt: () => flatH,
        sweepCapsule: (_from, to) => ({ pos: { ...to, h: flatH }, hitNormal: [0, 0, 1] }),
      }),
    });

    try {
      const { spec } = ringSpecFromName('custom-dispatch', {
        ...presets.small,
        generator: customId,
      });
      const ctx = ringContext(spec);
      expect(heightAt(ctx, 1, 2, 3)).toBe(flatH);
      expect(materialAt(ctx, 1, 2, 3)).toBe(ctx.materialIds.sand);
      expect(sampleCoarse(ctx, 0.5, 0).heightM).toBe(flatH);
      const tile = generateTile(ctx, { level: 0, ts: 2, tu: 0 });
      expect(tile.minH).toBe(flatH);
      expect(tile.maxH).toBe(flatH);
      expect(tile.heights[0]).toBe(flatH);
      const ov = generateOverview(ctx, 16, 4);
      expect(ov.heights[0]).toBe(flatH);
      const ground = groundFor(ctx);
      expect(ground.heightAt(1, 2, 3)).toBe(flatH);

      // Explicitly calling ringV1Generator on this custom spec still executes ring-v1 without recursing!
      const rawTile = ringV1Generator.generateTile(ctx, { level: 0, ts: 2, tu: 0 });
      expect(rawTile.heights[0]).not.toBe(flatH);
    } finally {
      expect(unregisterWorldGenerator(customId)).toBe(true);
    }
  });

  it('rejects array specs/generators and control-char ids while resolving trimmed mixed-case built-ins', () => {
    expect(resolveNonDefaultGenerator([] as unknown as RingSpec)).toBeNull();
    expect(resolveNonDefaultGenerator({ ends: 'rim', generator: '  RING-V1  ' })).toBeNull();
    expect(resolveNonDefaultGenerator({ ends: 'rim', generator: '  CORAL-ATOLL-V1  ' })?.id).toBe(
      'coral-atoll-v1',
    );
    expect(hasWorldGenerator('  ONEILL-BANDED-V1  ')).toBe(true);
    expect(getWorldGenerator('  ONEILL-BANDED-V1  ').id).toBe('oneill-banded-v1');
    expect(generatorForSpec([] as unknown as RingSpec).id).toBe('ring-v1');
    expect(unregisterWorldGenerator('  RING-V1  ')).toBe(false);
    expect(() => registerWorldGenerator([] as unknown as typeof ringV1Generator)).toThrow(
      RangeError,
    );
    expect(() => registerWorldGenerator({ ...ringV1Generator, id: 'bad\nid' })).toThrow(RangeError);
    expect(() => registerWorldGenerator({ ...ringV1Generator, id: 'a'.repeat(129) })).toThrow(
      RangeError,
    );
  });
});

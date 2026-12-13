// Unit tests for `ModularFaunaAtlas`: species-keyed slot deduplication, 32-slot cap,
// Wave 39 `#5648` skinLayer mapping, `?flags=no-modular-fauna` fallback, ring-switch GPU
// buffer cleanup (zero VRAM leak), and zero-allocation warm lookup (`#5675`).
import type { RingKey } from '@arcward/core';
import { describe, expect, it, vi } from 'vitest';
import { createSampleMorphologyGenome } from './modular/public.ts';
import {
  isModularFaunaEnabled,
  MAX_FAUNA_SPECIES_SLOTS,
  ModularFaunaAtlas,
  type ModularFaunaSpeciesSpec,
  NO_MODULAR_FAUNA_FLAG,
  skinLayerForBodyPlan,
} from './modular-atlas.ts';
import { FAUNA_BODY_PLANS, FAUNA_PLAN_ID } from './types.ts';

interface MockBufferRecord {
  readonly label: string;
  readonly size: number;
  readonly usage: number;
  destroyed: boolean;
  writtenBytes: number;
}

function createMockGpuDevice(): {
  readonly device: GPUDevice;
  readonly buffers: MockBufferRecord[];
} {
  const buffers: MockBufferRecord[] = [];
  const device = {
    createBuffer: vi.fn((desc: GPUBufferDescriptor) => {
      const rec: MockBufferRecord = {
        label: desc.label ?? '',
        size: desc.size,
        usage: desc.usage,
        destroyed: false,
        writtenBytes: 0,
      };
      buffers.push(rec);
      return {
        label: rec.label,
        size: rec.size,
        usage: rec.usage,
        destroy: vi.fn(() => {
          rec.destroyed = true;
        }),
        __rec: rec,
      } as unknown as GPUBuffer;
    }),
    queue: {
      writeBuffer: vi.fn(
        (
          buf: GPUBuffer,
          _offset: number,
          _src: BufferSource,
          _srcOffset?: number,
          size?: number,
        ) => {
          const rec = (buf as unknown as { __rec?: MockBufferRecord }).__rec;
          if (rec) rec.writtenBytes += size ?? 0;
        },
      ),
    },
  } as unknown as GPUDevice;
  return { device, buffers };
}

function makeSpecies(
  id: number,
  bodyPlan: (typeof FAUNA_BODY_PLANS)[number],
  seed: number,
  withMorphology = true,
): ModularFaunaSpeciesSpec {
  return {
    id,
    bodyPlan,
    bodyLengthM: 2.4,
    shoulderHeightM: 1.2,
    cruiseSpeedMps: 4.5,
    baseRgb: [0.32, 0.28, 0.22],
    accentRgb: [0.55, 0.42, 0.18],
    ...(withMorphology
      ? { morphology: createSampleMorphologyGenome(bodyPlan, seed, { strangeness: 0.6 }) }
      : {}),
  };
}

describe('ModularFaunaAtlas (#5675)', () => {
  it('compiles, uploads, deduplicates by (speciesId, genomeHash), and maps Wave 39 skinLayer 0..4', () => {
    const { device, buffers } = createMockGpuDevice();
    const atlas = new ModularFaunaAtlas(device);
    const ringA = 'ring-alpha' as RingKey;

    const species: ModularFaunaSpeciesSpec[] = [
      makeSpecies(0, 'grazer', 10),
      makeSpecies(1, 'glider', 20),
      makeSpecies(2, 'shoaler', 30),
      makeSpecies(3, 'burrower', 40),
      makeSpecies(4, 'construct', 50),
      // Legacy species without morphology must remain `null` (fallback to 5 static plans).
      makeSpecies(5, 'grazer', 60, false),
      // Out-of-range slot ID must be ignored safely.
      makeSpecies(MAX_FAUNA_SPECIES_SLOTS, 'glider', 70),
    ];

    atlas.syncRingSpecies(ringA, species);
    expect(atlas.stats()).toMatchObject({
      activeSlots: 5,
      totalCompiles: 5,
      totalCacheHits: 0,
      activeRingKey: ringA,
      disabledByFlag: false,
    });
    expect(buffers).toHaveLength(10); // 5 species x (vertexBuffer + indexBuffer)
    expect(buffers.every((b) => !b.destroyed && b.writtenBytes === b.size && b.size > 0)).toBe(
      true,
    );

    for (let i = 0; i < FAUNA_BODY_PLANS.length; i++) {
      const plan = FAUNA_BODY_PLANS[i] as (typeof FAUNA_BODY_PLANS)[number];
      expect(skinLayerForBodyPlan(plan)).toBe(FAUNA_PLAN_ID[plan]);
      const slot = atlas.resolveSlot(i);
      expect(slot).not.toBeNull();
      expect(slot?.skinLayer).toBe(FAUNA_PLAN_ID[plan]);
      expect(atlas.resolveLodRange(i, 0)?.indexCount).toBeGreaterThan(0);
      expect(atlas.resolveLodRange(i, 1)?.indexCount).toBeGreaterThan(0);
      expect(atlas.resolveLodRange(i, 2)?.indexCount).toBeGreaterThan(0);
    }
    expect(atlas.resolveSlot(5)).toBeNull();
    expect(atlas.resolveSlot(MAX_FAUNA_SPECIES_SLOTS)).toBeNull();

    // Repeated sync with same (speciesId, genomeHash) produces zero re-compiles and zero GPU allocs.
    atlas.syncRingSpecies(ringA, species);
    expect(buffers).toHaveLength(10);
    expect(atlas.stats().totalCompiles).toBe(5);
    expect(atlas.stats().totalCacheHits).toBe(5);

    // Warm lookup returns identical object references with zero allocations across 2,000 frames.
    const slot0 = atlas.resolveSlot(0);
    const lod0 = atlas.resolveLodRange(0, 0);
    for (let k = 0; k < 2000; k++) {
      expect(atlas.resolveSlot(0)).toBe(slot0);
      expect(atlas.resolveLodRange(0, 0)).toBe(lod0);
    }

    // Two distinct species sharing identical genomeHash reuse the compiled CPU mesh.
    const shared = species[0]?.morphology;
    atlas.syncRingSpecies(ringA, [
      ...species,
      { ...makeSpecies(6, 'grazer', 99, false), morphology: shared },
    ]);
    expect(atlas.stats().totalCompiles).toBe(5);
    expect(atlas.resolveSlot(6)?.genomeHash).toBe(shared?.genomeHash);
  });

  it('destroys 100% of prior GPU buffers on ring switch, ?flags=no-modular-fauna, and destroy()', () => {
    const { device, buffers } = createMockGpuDevice();
    expect(isModularFaunaEnabled(new Set())).toBe(true);
    expect(isModularFaunaEnabled(new Set([NO_MODULAR_FAUNA_FLAG]))).toBe(false);

    const atlas = new ModularFaunaAtlas(device);
    const ringA = 'ring-one' as RingKey;
    const ringB = 'ring-two' as RingKey;

    atlas.syncRingSpecies(ringA, [makeSpecies(0, 'grazer', 1), makeSpecies(1, 'glider', 2)]);
    expect(buffers).toHaveLength(4);

    // Switching ring must destroy all 4 prior buffers before uploading ringB.
    atlas.syncRingSpecies(ringB, [makeSpecies(0, 'shoaler', 3)]);
    expect(buffers.slice(0, 4).every((b) => b.destroyed)).toBe(true);
    expect(buffers.slice(4).every((b) => !b.destroyed)).toBe(true);
    expect(atlas.stats().activeSlots).toBe(1);
    expect(atlas.resolveSlot(1)).toBeNull();

    // Toggling `?flags=no-modular-fauna` frees active GPU buffers and falls back to legacy plans.
    atlas.setDisabledByFlag(true);
    expect(buffers.every((b) => b.destroyed)).toBe(true);
    expect(atlas.resolveSlot(0)).toBeNull();
    expect(atlas.stats().activeSlots).toBe(0);
    expect(atlas.stats().totalGpuBytes).toBe(0);

    // Syncing while disabled allocates zero GPU buffers.
    const countBefore = buffers.length;
    atlas.syncRingSpecies(ringB, [makeSpecies(0, 'construct', 4)]);
    expect(buffers).toHaveLength(countBefore);

    // Re-enabling and calling destroy() cleans up completely.
    atlas.setDisabledByFlag(false);
    atlas.syncRingSpecies(ringB, [makeSpecies(0, 'construct', 4)]);
    expect(atlas.resolveSlot(0)).not.toBeNull();
    atlas.destroy();
    expect(buffers.every((b) => b.destroyed)).toBe(true);
    expect(atlas.stats().activeRingKey).toBeNull();
  });
});

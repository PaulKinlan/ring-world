import { materials as contentMaterials } from '@arcward/content';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_TERRAIN_MATERIALS,
  linearToSrgbByte,
  MAX_TERRAIN_MATERIALS,
  packTerrainMaterials,
  packTerrainMaterialsRgba8Srgb,
  resolveWaterMaterial,
} from './materials.ts';

describe('terrain materials (@arcward/content)', () => {
  it('sources DEFAULT_TERRAIN_MATERIALS directly from @arcward/content', () => {
    expect(DEFAULT_TERRAIN_MATERIALS).toBe(contentMaterials);
    expect(DEFAULT_TERRAIN_MATERIALS.length).toBeGreaterThanOrEqual(6);
  });

  it('packs every content material into the GPU uniform array at its numeric id', () => {
    const out = new Float32Array(MAX_TERRAIN_MATERIALS * 4);
    packTerrainMaterials(DEFAULT_TERRAIN_MATERIALS, out);
    for (const m of contentMaterials) {
      const o = m.id * 4;
      expect(out[o]).toBeCloseTo(m.baseColorRGB[0], 5);
      expect(out[o + 1]).toBeCloseTo(m.baseColorRGB[1], 5);
      expect(out[o + 2]).toBeCloseTo(m.baseColorRGB[2], 5);
      expect(out[o + 3]).toBeCloseTo(m.roughness, 5);
    }
  });

  it('supports the full r8uint material id range through 255', () => {
    expect(MAX_TERRAIN_MATERIALS).toBe(256);
    const out = new Float32Array(MAX_TERRAIN_MATERIALS * 4);
    packTerrainMaterials(
      [
        ...DEFAULT_TERRAIN_MATERIALS,
        { id: 255, key: 'basalt-255', baseColorRGB: [0.12, 0.34, 0.56], roughness: 0.78 },
      ],
      out,
    );
    const o = 255 * 4;
    expect(out[o]).toBeCloseTo(0.12, 5);
    expect(out[o + 1]).toBeCloseTo(0.34, 5);
    expect(out[o + 2]).toBeCloseTo(0.56, 5);
    expect(out[o + 3]).toBeCloseTo(0.78, 5);
    // Slot 15 remains the default rock-like fallback rather than aliasing id 255.
    expect(out[15 * 4]).toBeCloseTo(0.22, 5);
  });

  it('packs sRGB RGBA8 palette bytes accurately for hardware-filtered rgba8unorm-srgb', () => {
    const out = new Uint8Array(MAX_TERRAIN_MATERIALS * 4);
    packTerrainMaterialsRgba8Srgb(DEFAULT_TERRAIN_MATERIALS, out);
    for (const m of contentMaterials) {
      const o = m.id * 4;
      expect(out[o]).toBe(linearToSrgbByte(m.baseColorRGB[0]));
      expect(out[o + 1]).toBe(linearToSrgbByte(m.baseColorRGB[1]));
      expect(out[o + 2]).toBe(linearToSrgbByte(m.baseColorRGB[2]));
      expect(out[o + 3]).toBe(Math.round(m.roughness * 255));
    }
    expect(linearToSrgbByte(0)).toBe(0);
    expect(linearToSrgbByte(1)).toBe(255);
  });

  it('resolves the water material by key or falls back to id 0', () => {
    const water = resolveWaterMaterial(DEFAULT_TERRAIN_MATERIALS);
    expect(water.key).toBe('water');
    expect(water.id).toBe(0);

    const custom = resolveWaterMaterial([
      { id: 7, key: 'water', baseColorRGB: [0.04, 0.12, 0.2], roughness: 0.08 },
      { id: 2, key: 'grass', baseColorRGB: [0.1, 0.28, 0.06], roughness: 0.8 },
    ]);
    expect(custom.id).toBe(7);
    expect(custom.baseColorRGB).toEqual([0.04, 0.12, 0.2]);
  });

  it('guards non-finite material colors and roughness without emitting NaN (#691)', () => {
    expect(linearToSrgbByte(Number.NaN)).toBe(0);
    expect(linearToSrgbByte(Number.NEGATIVE_INFINITY)).toBe(0);
    expect(linearToSrgbByte(Number.POSITIVE_INFINITY)).toBe(0);

    const f32 = new Float32Array(MAX_TERRAIN_MATERIALS * 4);
    const u8 = new Uint8Array(MAX_TERRAIN_MATERIALS * 4);
    const bad = [
      {
        id: 5,
        key: 'bad',
        baseColorRGB: [Number.NaN, Number.POSITIVE_INFINITY, -Number.POSITIVE_INFINITY] as const,
        roughness: Number.NaN,
      },
    ];
    packTerrainMaterials(bad, f32);
    packTerrainMaterialsRgba8Srgb(bad, u8);
    expect(f32[5 * 4]).toBeCloseTo(0.22, 5);
    expect(f32[5 * 4 + 1]).toBeCloseTo(0.2, 5);
    expect(f32[5 * 4 + 2]).toBeCloseTo(0.19, 5);
    expect(f32[5 * 4 + 3]).toBeCloseTo(0.85, 5);
    expect(u8[5 * 4]).toBe(0);
    expect(u8[5 * 4 + 3]).toBe(Math.round(0.85 * 255));
  });
});

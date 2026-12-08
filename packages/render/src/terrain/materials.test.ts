import { materials as contentMaterials } from '@arcward/content';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_TERRAIN_MATERIALS,
  linearToSrgbByte,
  MAX_TERRAIN_MATERIALS,
  packTerrainMaterials,
  packTerrainMaterialsRgba8Srgb,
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
});

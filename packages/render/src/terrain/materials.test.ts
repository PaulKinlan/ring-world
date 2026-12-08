import { materials as contentMaterials } from '@arcward/content';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_TERRAIN_MATERIALS,
  MAX_TERRAIN_MATERIALS,
  packTerrainMaterials,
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
});

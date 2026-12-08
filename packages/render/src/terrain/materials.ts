// Terrain material palette (linear RGB albedo + roughness), matching the 6 M1 materials in
// packages/content/src/materials/*.json.
//
// Workaround for issue #149: @arcward/render does not yet list @arcward/content in
// package.json. Keeping the table isolated here makes it a one-line swap to
// `import { materials } from '@arcward/content'` once a dependencies PR adds it.
import type { MaterialId, Rgb } from '@arcward/core';

export const MAX_TERRAIN_MATERIALS = 16;

export interface TerrainMaterialColor {
  readonly id: MaterialId;
  readonly key: string;
  /** Linear RGB albedo. */
  readonly baseColorRGB: Rgb;
  readonly roughness: number;
}

/** Exact mirror of packages/content/src/materials/{water,sand,grass,rock,snow,foundation}.json. */
export const DEFAULT_TERRAIN_MATERIALS: readonly TerrainMaterialColor[] = [
  { id: 0, key: 'water', baseColorRGB: [0.02, 0.08, 0.1], roughness: 0.05 },
  { id: 1, key: 'sand', baseColorRGB: [0.55, 0.45, 0.3], roughness: 0.9 },
  { id: 2, key: 'grass', baseColorRGB: [0.1, 0.28, 0.06], roughness: 0.8 },
  { id: 3, key: 'rock', baseColorRGB: [0.22, 0.2, 0.19], roughness: 0.85 },
  { id: 4, key: 'snow', baseColorRGB: [0.85, 0.88, 0.92], roughness: 0.6 },
  { id: 5, key: 'foundation', baseColorRGB: [0.3, 0.32, 0.36], roughness: 0.35 },
];

/** Packs up to MAX_TERRAIN_MATERIALS entries into `out` (4 floats per entry: r, g, b, roughness). */
export function packTerrainMaterials(
  materials: readonly TerrainMaterialColor[],
  out: Float32Array,
  offsetFloats = 0,
): void {
  // Default fallback colour (rock-like grey) for unpopulated slots.
  for (let i = 0; i < MAX_TERRAIN_MATERIALS; i++) {
    const o = offsetFloats + i * 4;
    out[o] = 0.22;
    out[o + 1] = 0.2;
    out[o + 2] = 0.19;
    out[o + 3] = 0.85;
  }
  for (const m of materials) {
    if (m.id < 0 || m.id >= MAX_TERRAIN_MATERIALS) continue;
    const o = offsetFloats + m.id * 4;
    out[o] = m.baseColorRGB[0];
    out[o + 1] = m.baseColorRGB[1];
    out[o + 2] = m.baseColorRGB[2];
    out[o + 3] = m.roughness;
  }
}

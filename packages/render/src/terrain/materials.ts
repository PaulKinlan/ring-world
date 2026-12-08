// Terrain material palette (linear RGB albedo + roughness), sourced directly from
// @arcward/content (one JSON file per material in packages/content/src/materials/).
import { materials as contentMaterials } from '@arcward/content';
import type { MaterialId, Rgb } from '@arcward/core';

export const MAX_TERRAIN_MATERIALS = 256;

export interface TerrainMaterialColor {
  readonly id: MaterialId;
  readonly key: string;
  /** Linear RGB albedo. */
  readonly baseColorRGB: Rgb;
  readonly roughness: number;
}

/** Terrain materials loaded from @arcward/content. */
export const DEFAULT_TERRAIN_MATERIALS: readonly TerrainMaterialColor[] = contentMaterials;

const FALLBACK_WATER_MATERIAL: TerrainMaterialColor = {
  id: 0,
  key: 'water',
  baseColorRGB: [0.02, 0.08, 0.1],
  roughness: 0.05,
};

/** Resolves the configured water material (`key === 'water'`, falling back to id 0). */
export function resolveWaterMaterial(
  materials: readonly TerrainMaterialColor[] = DEFAULT_TERRAIN_MATERIALS,
): TerrainMaterialColor {
  return (
    materials.find((m) => m.key === 'water') ??
    materials.find((m) => m.id === 0) ??
    FALLBACK_WATER_MATERIAL
  );
}

const FALLBACK_COAST_MATERIAL: TerrainMaterialColor = {
  id: 1,
  key: 'sand',
  baseColorRGB: [0.55, 0.45, 0.3],
  roughness: 0.9,
};

/** Resolves a deterministic coastal fallback material (`sand`, or the first non-water material). */
export function resolveCoastalFallbackMaterial(
  materials: readonly TerrainMaterialColor[] = DEFAULT_TERRAIN_MATERIALS,
): TerrainMaterialColor {
  const waterId = resolveWaterMaterial(materials).id;
  return (
    materials.find((m) => m.key === 'sand' && m.id !== waterId) ??
    materials.find((m) => m.id !== waterId) ??
    FALLBACK_COAST_MATERIAL
  );
}

/** Packs up to MAX_TERRAIN_MATERIALS entries into `out` (4 linear floats per entry: r, g, b, roughness). */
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
    if (!Number.isInteger(m.id) || m.id < 0 || m.id >= MAX_TERRAIN_MATERIALS) continue;
    const o = offsetFloats + m.id * 4;
    out[o] = Number.isFinite(m.baseColorRGB[0]) ? m.baseColorRGB[0] : 0.22;
    out[o + 1] = Number.isFinite(m.baseColorRGB[1]) ? m.baseColorRGB[1] : 0.2;
    out[o + 2] = Number.isFinite(m.baseColorRGB[2]) ? m.baseColorRGB[2] : 0.19;
    out[o + 3] = Number.isFinite(m.roughness) ? m.roughness : 0.85;
  }
}

/** Converts a linear channel in [0, 1] to an IEC 61966-2-1 sRGB byte. */
export function linearToSrgbByte(linear: number): number {
  if (!Number.isFinite(linear) || linear <= 0) return 0;
  const c = Math.min(1, linear);
  const s = c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055;
  return Math.max(0, Math.min(255, Math.round(s * 255)));
}

/**
 * Packs up to MAX_TERRAIN_MATERIALS entries into `out` (4 bytes per entry: sRGB R, G, B and linear roughness A)
 * for direct upload into an `rgba8unorm-srgb` hardware-filtered texture array.
 */
export function packTerrainMaterialsRgba8Srgb(
  materials: readonly TerrainMaterialColor[],
  out: Uint8Array,
): void {
  const defR = linearToSrgbByte(0.22);
  const defG = linearToSrgbByte(0.2);
  const defB = linearToSrgbByte(0.19);
  const defA = Math.round(0.85 * 255);
  for (let i = 0; i < MAX_TERRAIN_MATERIALS; i++) {
    const o = i * 4;
    out[o] = defR;
    out[o + 1] = defG;
    out[o + 2] = defB;
    out[o + 3] = defA;
  }
  for (const m of materials) {
    if (!Number.isInteger(m.id) || m.id < 0 || m.id >= MAX_TERRAIN_MATERIALS) continue;
    const o = m.id * 4;
    out[o] = linearToSrgbByte(m.baseColorRGB[0]);
    out[o + 1] = linearToSrgbByte(m.baseColorRGB[1]);
    out[o + 2] = linearToSrgbByte(m.baseColorRGB[2]);
    const rough = Number.isFinite(m.roughness) ? m.roughness : 0.85;
    out[o + 3] = Math.max(0, Math.min(255, Math.round(Math.max(0, Math.min(1, rough)) * 255)));
  }
}

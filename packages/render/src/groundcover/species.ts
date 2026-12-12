// Packs @arcward/content groundcover species and terrain material classifiers into fixed-size
// GPU uniform arrays. Supports optional provinceStyleId filtering.
import {
  type GroundcoverSpecies,
  leafHabitOf,
  plantSpecies,
  plantSpeciesFor,
} from '@arcward/content';
import { DEFAULT_TERRAIN_MATERIALS, type TerrainMaterialColor } from '../terrain/materials.ts';
import { CELLS_PER_HA } from './cell.ts';

export const MAX_GROUNDCOVER_SPECIES = 8;
export const SPECIES_GPU_FLOATS = 20; // 5 x vec4<f32> = 80 bytes per species
export const SPECIES_BLOCK_FLOATS = MAX_GROUNDCOVER_SPECIES * SPECIES_GPU_FLOATS;

export const MAX_GROUNDCOVER_MATERIALS = 8;
export const MATERIAL_BLOCK_FLOATS = MAX_GROUNDCOVER_MATERIALS * 4;

export interface GroundCoverMaterialSpec {
  readonly materials: readonly TerrainMaterialColor[];
  readonly waterId: number;
  readonly rockId: number;
  readonly sandId: number;
  readonly snowId: number;
  readonly grassId: number;
  readonly materialCount: number;
}

/** Resolves all @arcward/content groundcover species (optionally scoped to one province style). */
export function resolveGroundCoverSpecies(
  provinceStyleId?: string,
  override?: readonly GroundcoverSpecies[],
): readonly GroundcoverSpecies[] {
  if (override && override.length > 0) {
    return override.slice(0, MAX_GROUNDCOVER_SPECIES);
  }
  const all = plantSpecies();
  if (provinceStyleId) {
    const out: GroundcoverSpecies[] = [];
    for (const idx of plantSpeciesFor(provinceStyleId)) {
      const sp = all[idx];
      if (sp?.kind === 'groundcover') out.push(sp);
    }
    if (out.length > 0) return out.slice(0, MAX_GROUNDCOVER_SPECIES);
  }
  return all
    .filter((sp): sp is GroundcoverSpecies => sp.kind === 'groundcover')
    .slice(0, MAX_GROUNDCOVER_SPECIES);
}

/** Packs terrain material centroids (`r, g, b, roughness`) ordered by id `0..7` for WGSL matching. */
export function packMaterialClassifiers(
  materials: readonly TerrainMaterialColor[] = DEFAULT_TERRAIN_MATERIALS,
  out: Float32Array,
  offsetFloats = 0,
): GroundCoverMaterialSpec {
  out.fill(0, offsetFloats, offsetFloats + MATERIAL_BLOCK_FLOATS);
  let maxId = -1;
  let waterId = 0;
  let rockId = 255;
  let sandId = 255;
  let snowId = 255;
  let grassId = 255;
  for (const m of materials) {
    if (m.key === 'water') waterId = m.id;
    else if (m.key === 'rock') rockId = m.id;
    else if (m.key === 'sand') sandId = m.id;
    else if (m.key === 'snow') snowId = m.id;
    else if (m.key === 'grass') grassId = m.id;
    if (m.id < 0 || m.id >= MAX_GROUNDCOVER_MATERIALS) continue;
    if (m.id > maxId) maxId = m.id;
    const o = offsetFloats + m.id * 4;
    out[o] = m.baseColorRGB[0];
    out[o + 1] = m.baseColorRGB[1];
    out[o + 2] = m.baseColorRGB[2];
    out[o + 3] = m.roughness;
  }
  return {
    materials,
    waterId,
    rockId,
    sandId,
    snowId,
    grassId,
    materialCount: Math.max(1, maxId + 1),
  };
}

/** Computes a bitmask of allowed MaterialIds from `sp.materials` keys. */
export function materialMaskForSpecies(
  sp: GroundcoverSpecies,
  materials: readonly TerrainMaterialColor[],
): number {
  let mask = 0;
  for (const key of sp.materials) {
    const mat = materials.find((m) => m.key === key);
    if (mat && mat.id >= 0 && mat.id < MAX_GROUNDCOVER_MATERIALS) {
      mask |= 1 << mat.id;
    }
  }
  return mask >>> 0;
}

/** Packs up to MAX_GROUNDCOVER_SPECIES into `outF32` / `outU32` (aliased views of one buffer). */
export function packSpeciesUniforms(
  speciesList: readonly GroundcoverSpecies[],
  materials: readonly TerrainMaterialColor[],
  outF32: Float32Array,
  outU32: Uint32Array,
  offsetFloats = 0,
): number {
  const count = Math.min(MAX_GROUNDCOVER_SPECIES, speciesList.length);
  outF32.fill(0, offsetFloats, offsetFloats + SPECIES_BLOCK_FLOATS);
  for (let i = 0; i < count; i++) {
    const sp = speciesList[i] as GroundcoverSpecies;
    const o = offsetFloats + i * SPECIES_GPU_FLOATS;
    const densityProb = Math.max(0, Math.min(1, sp.densityPerHa / CELLS_PER_HA));
    const slopeMaxTan = Math.tan((Math.max(0, Math.min(89, sp.slopeMaxDeg)) * Math.PI) / 180);
    const mask = materialMaskForSpecies(sp, materials);

    // meta0: densityProb, clumping, heightMin, heightMax
    outF32[o] = densityProb;
    outF32[o + 1] = sp.clumping;
    outF32[o + 2] = sp.heightM[0];
    outF32[o + 3] = sp.heightM[1];

    // meta1: slopeMaxTan, altMin, altMax, materialMask (bitcast u32)
    outF32[o + 4] = slopeMaxTan;
    outF32[o + 5] = sp.altitudeM[0];
    outF32[o + 6] = sp.altitudeM[1];
    outU32[o + 7] = mask;

    // stem: barkColour.rgb, waterAffinity
    outF32[o + 8] = sp.barkColour[0];
    outF32[o + 9] = sp.barkColour[1];
    outF32[o + 10] = sp.barkColour[2];
    outF32[o + 11] = sp.waterAffinity;

    // leafA: leafColours[0].rgb, signed bladeWidthScale (>0 deciduous, <0 evergreen via leafHabitOf)
    const widthScale = sp.id === 'scarlet-fern' ? 1.45 : sp.id === 'salt-sedge' ? 1.1 : 1.0;
    const habitSign = leafHabitOf(sp) === 'evergreen' ? -1 : 1;
    outF32[o + 12] = sp.leafColours[0][0];
    outF32[o + 13] = sp.leafColours[0][1];
    outF32[o + 14] = sp.leafColours[0][2];
    outF32[o + 15] = widthScale * habitSign;

    // leafB: leafColours[1].rgb, bloomAccent
    outF32[o + 16] = sp.leafColours[1][0];
    outF32[o + 17] = sp.leafColours[1][1];
    outF32[o + 18] = sp.leafColours[1][2];
    outF32[o + 19] = sp.id === 'meadow-bloom' ? 1.0 : 0.35;
  }
  return count;
}

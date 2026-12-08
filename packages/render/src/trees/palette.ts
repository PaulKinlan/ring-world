// Species bark and foliage colour palette packed from @arcward/content for GPU tree shading.
import { type PlantSpecies, plantSpecies } from '@arcward/content';

/** Maximum distinct plant species slots in the GPU species colour uniform buffer. */
export const MAX_TREE_SPECIES = 64;
/** Three vec4<f32> entries per species: bark (rgba), leafA (rgba), leafB (rgba). */
export const SPECIES_COLOR_FLOATS = 12;
export const SPECIES_PALETTE_BYTES = MAX_TREE_SPECIES * SPECIES_COLOR_FLOATS * 4;

const FALLBACK_BARK: readonly [number, number, number] = [0.22, 0.14, 0.08];
const FALLBACK_LEAF_A: readonly [number, number, number] = [0.14, 0.34, 0.11];
const FALLBACK_LEAF_B: readonly [number, number, number] = [0.28, 0.52, 0.16];

/** Returns the default content plant species catalogue (tree + groundcover in ASCII id order). */
export function defaultPlantSpecies(): readonly PlantSpecies[] {
  return plantSpecies();
}

/**
 * Packs species linear RGB `barkColour` and `leafColours: [a, b]` into a caller-owned
 * Float32Array of length `MAX_TREE_SPECIES * SPECIES_COLOR_FLOATS`. Out-of-range indices receive
 * a deterministic neutral woodland fallback so synthetic species indices stay visible.
 */
export function packSpeciesPalette(species: readonly PlantSpecies[], out: Float32Array): void {
  const count = Math.min(MAX_TREE_SPECIES, Math.floor(out.length / SPECIES_COLOR_FLOATS));
  for (let i = 0; i < count; i++) {
    const sp = species[i];
    const bark = sp ? sp.barkColour : FALLBACK_BARK;
    const leafA = sp ? sp.leafColours[0] : FALLBACK_LEAF_A;
    const leafB = sp ? sp.leafColours[1] : FALLBACK_LEAF_B;
    const o = i * SPECIES_COLOR_FLOATS;
    out[o] = bark[0];
    out[o + 1] = bark[1];
    out[o + 2] = bark[2];
    out[o + 3] = 1;
    out[o + 4] = leafA[0];
    out[o + 5] = leafA[1];
    out[o + 6] = leafA[2];
    out[o + 7] = 1;
    out[o + 8] = leafB[0];
    out[o + 9] = leafB[1];
    out[o + 10] = leafB[2];
    out[o + 11] = 1;
  }
}

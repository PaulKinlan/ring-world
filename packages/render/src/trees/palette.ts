// Species bark, foliage, leaf habit, and autumn colour palette packed from @arcward/content (#5208).
import {
  autumnColourOf,
  DEFAULT_AUTUMN_COLOUR,
  leafHabitOf,
  type PlantSpecies,
  plantSpecies,
} from '@arcward/content';

/** Maximum distinct plant species slots in the GPU species colour uniform buffer. */
export const MAX_TREE_SPECIES = 64;
/**
 * Four vec4<f32> entries per species:
 * - `bark` (rgb, 1)
 * - `leafA` (rgb, isDeciduous 0 | 1)
 * - `leafB` (rgb, 1)
 * - `autumn` (rgb linear autumn tint, isDeciduous 0 | 1)
 */
export const SPECIES_COLOR_FLOATS = 16;
export const SPECIES_PALETTE_BYTES = MAX_TREE_SPECIES * SPECIES_COLOR_FLOATS * 4;

const FALLBACK_BARK: readonly [number, number, number] = [0.22, 0.14, 0.08];
const FALLBACK_LEAF_A: readonly [number, number, number] = [0.14, 0.34, 0.11];
const FALLBACK_LEAF_B: readonly [number, number, number] = [0.28, 0.52, 0.16];

/** Returns the default content plant species catalogue (tree + groundcover in ASCII id order). */
export function defaultPlantSpecies(): readonly PlantSpecies[] {
  return plantSpecies();
}

/** Optional per-species palette override compatible with `@arcward/worldgen` `FloraGrammar`. */
export interface SpeciesPaletteOverride {
  readonly barkColour: readonly [number, number, number];
  readonly leafColours: readonly [
    readonly [number, number, number],
    readonly [number, number, number],
  ];
  readonly autumnColour?: readonly [number, number, number];
}

/**
 * Packs species linear RGB `barkColour`, `leafColours: [a, b]`, leaf habit (`0` evergreen / `1`
 * deciduous via `leafHabitOf`), and autumn colour (`autumnColourOf`) into a caller-owned
 * Float32Array of length `MAX_TREE_SPECIES * SPECIES_COLOR_FLOATS`. Optional `grammars` overrides
 * bark/leaf/autumn colours cleanly with ring-seeded `FloraGrammar` palettes (#5677).
 */
export function packSpeciesPalette(
  species: readonly PlantSpecies[],
  out: Float32Array,
  grammars?:
    | ReadonlyMap<string, SpeciesPaletteOverride>
    | Readonly<Record<string, SpeciesPaletteOverride>>
    | null,
): void {
  const count = Math.min(MAX_TREE_SPECIES, Math.floor(out.length / SPECIES_COLOR_FLOATS));
  for (let i = 0; i < count; i++) {
    const sp = species[i];
    const gr =
      sp && grammars
        ? grammars instanceof Map ||
          typeof (grammars as ReadonlyMap<string, SpeciesPaletteOverride>).get === 'function'
          ? (grammars as ReadonlyMap<string, SpeciesPaletteOverride>).get(sp.id)
          : Object.hasOwn(grammars, sp.id)
            ? (grammars as Readonly<Record<string, SpeciesPaletteOverride>>)[sp.id]
            : undefined
        : undefined;
    const bark = gr ? gr.barkColour : sp ? sp.barkColour : FALLBACK_BARK;
    const leafA = gr ? gr.leafColours[0] : sp ? sp.leafColours[0] : FALLBACK_LEAF_A;
    const leafB = gr ? gr.leafColours[1] : sp ? sp.leafColours[1] : FALLBACK_LEAF_B;
    const isDeciduous = sp && leafHabitOf(sp) === 'deciduous' ? 1 : 0;
    const autumn = gr?.autumnColour ?? (sp ? autumnColourOf(sp) : DEFAULT_AUTUMN_COLOUR);
    const o = i * SPECIES_COLOR_FLOATS;
    out[o] = bark[0];
    out[o + 1] = bark[1];
    out[o + 2] = bark[2];
    out[o + 3] = 1;
    out[o + 4] = leafA[0];
    out[o + 5] = leafA[1];
    out[o + 6] = leafA[2];
    out[o + 7] = isDeciduous;
    out[o + 8] = leafB[0];
    out[o + 9] = leafB[1];
    out[o + 10] = leafB[2];
    out[o + 11] = 1;
    out[o + 12] = autumn[0];
    out[o + 13] = autumn[1];
    out[o + 14] = autumn[2];
    out[o + 15] = isDeciduous;
  }
}

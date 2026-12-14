// Ring-seeded alien canopy archetypes, star-spectrum flora palette packing, and frond-card mapping
// for Wave 40 Pillar 2B (`render-trees-procedural-canopies-and-fronds`, #5677).
// Structural interface matches `@arcward/worldgen` `FloraGrammar` (#5673) cleanly across the
// `@arcward/render` Layer 6 boundary.
import {
  autumnColourOf,
  DEFAULT_AUTUMN_COLOUR,
  leafHabitOf,
  type PlantSpecies,
} from '@arcward/content';
import type { Rgb } from '@arcward/core';
import { TREE_LIGHTING_WGSL } from './lighting.ts';
import { MAX_TREE_SPECIES, packSpeciesPalette, SPECIES_COLOR_FLOATS } from './palette.ts';

/** Canonical 5 ring-native alien canopy archetypes mirrored from `#5673` (`FloraGrammar`). */
export const ALIEN_CANOPY_ARCHETYPES = [
  'ribbed-dome',
  'spiral-spire',
  'lantern-bough',
  'terraced-fungal-shelf',
  'crystal-reed-cluster',
] as const;

export type AlienCanopyArchetype = (typeof ALIEN_CANOPY_ARCHETYPES)[number];

/** Canonical 4 colour-free alien frond relief card IDs (Design 71 §3.3 / Design 72 §4.3). */
export const FROND_CARD_IDS = [
  'crimson-dome-frond',
  'orchid-spire-petal',
  'turquoise-frond-fan',
  'mirror-willow-ribbon',
] as const;

export type FrondCardId = (typeof FROND_CARD_IDS)[number];

export const FROND_CARD_INDEX: Readonly<Record<FrondCardId, number>> = Object.freeze({
  'crimson-dome-frond': 0,
  'orchid-spire-petal': 1,
  'turquoise-frond-fan': 2,
  'mirror-willow-ribbon': 3,
});

export const FROND_CARD_COUNT = FROND_CARD_IDS.length;

/**
 * Ring-seeded botanical grammar consumed by `TreesPass` palette & frond card binding.
 * Structurally matches `@arcward/worldgen`'s `FloraGrammar` (#5673) with optional geometry fields.
 */
export interface FloraGrammarInput {
  readonly archetype: AlienCanopyArchetype;
  readonly frondCardId: FrondCardId;
  readonly trunkTwistRadPerM?: number;
  readonly phyllotaxisDeg?: number;
  readonly branchSymmetry?: number;
  readonly tierCount?: number;
  readonly canopyAspectRatio?: number;
  readonly gravityScale?: number;
  readonly barkColour: Rgb;
  readonly leafColours: readonly [Rgb, Rgb];
  readonly autumnColour?: Rgb;
  readonly duskGlowRgb?: Rgb;
  readonly duskGlowStrength?: number;
}

/** Per-archetype close-range LOD0 frond shading & wind-sway profile. */
export interface CanopyArchetypeRenderProfile {
  readonly archetype: AlienCanopyArchetype;
  readonly defaultFrondCardId: FrondCardId;
  /** SDF alpha-cutout threshold in `[0.38, 0.56]` (0.50 = exact iso-contour). */
  readonly cutoutAlphaThreshold: number;
  /** Multiplier on backlit subsurface transmission thickness (`at.g`). */
  readonly backlitTransmissionScale: number;
  /** Tangent-space vein normal relief strength on close-range LOD0 fronds. */
  readonly veinNormalStrength: number;
  /** Weight of dusk bioluminescent lantern-tip emission `[0, 1]`. */
  readonly duskGlowWeight: number;
  /** Wind sway amplitude multiplier tuned to trunk stiffness. */
  readonly swayAmpScale: number;
}

export const CANOPY_ARCHETYPE_PROFILES: Readonly<
  Record<AlienCanopyArchetype, CanopyArchetypeRenderProfile>
> = Object.freeze({
  'ribbed-dome': Object.freeze({
    archetype: 'ribbed-dome',
    defaultFrondCardId: 'crimson-dome-frond',
    cutoutAlphaThreshold: 0.48,
    backlitTransmissionScale: 0.85,
    veinNormalStrength: 0.9,
    duskGlowWeight: 0.12,
    swayAmpScale: 0.85,
  }),
  'spiral-spire': Object.freeze({
    archetype: 'spiral-spire',
    defaultFrondCardId: 'orchid-spire-petal',
    cutoutAlphaThreshold: 0.5,
    backlitTransmissionScale: 1.0,
    veinNormalStrength: 0.8,
    duskGlowWeight: 0.18,
    swayAmpScale: 0.95,
  }),
  'lantern-bough': Object.freeze({
    archetype: 'lantern-bough',
    defaultFrondCardId: 'mirror-willow-ribbon',
    cutoutAlphaThreshold: 0.46,
    backlitTransmissionScale: 1.15,
    veinNormalStrength: 0.72,
    duskGlowWeight: 0.92,
    swayAmpScale: 1.25,
  }),
  'terraced-fungal-shelf': Object.freeze({
    archetype: 'terraced-fungal-shelf',
    defaultFrondCardId: 'crimson-dome-frond',
    cutoutAlphaThreshold: 0.52,
    backlitTransmissionScale: 0.65,
    veinNormalStrength: 1.0,
    duskGlowWeight: 0.35,
    swayAmpScale: 0.42,
  }),
  'crystal-reed-cluster': Object.freeze({
    archetype: 'crystal-reed-cluster',
    defaultFrondCardId: 'turquoise-frond-fan',
    cutoutAlphaThreshold: 0.49,
    backlitTransmissionScale: 0.95,
    veinNormalStrength: 0.88,
    duskGlowWeight: 0.25,
    swayAmpScale: 1.35,
  }),
});

/** Deterministic content species -> Design 71 §3.3 frond card mapping. */
const CONTENT_SPECIES_FROND_MAP: Readonly<Record<string, FrondCardId>> = Object.freeze({
  'crimson-dome': 'crimson-dome-frond',
  'sunburst-crown': 'crimson-dome-frond',
  'ember-parasol': 'crimson-dome-frond',
  'orchid-spire': 'orchid-spire-petal',
  'meadow-bloom': 'orchid-spire-petal',
  'glacier-cone': 'orchid-spire-petal',
  'turquoise-frond': 'turquoise-frond-fan',
  'scarlet-fern': 'turquoise-frond-fan',
  'frost-larch': 'turquoise-frond-fan',
  'mirror-willow': 'mirror-willow-ribbon',
  'salt-sedge': 'mirror-willow-ribbon',
  'rime-heather': 'mirror-willow-ribbon',
});

function clampRgb(rgb: Rgb, fallback: Rgb): Rgb {
  const r = Number.isFinite(rgb?.[0]) ? Math.max(0.02, Math.min(0.96, rgb[0])) : fallback[0];
  const g = Number.isFinite(rgb?.[1]) ? Math.max(0.02, Math.min(0.96, rgb[1])) : fallback[1];
  const b = Number.isFinite(rgb?.[2]) ? Math.max(0.02, Math.min(0.96, rgb[2])) : fallback[2];
  return [r, g, b];
}

/** Resolves the colour-free frond card layer index (`0..3`) for any content or procedural species. */
export function resolveFrondCardIndexForSpecies(
  species: Pick<PlantSpecies, 'id' | 'kind'> & { readonly shape?: { readonly leaf?: string } },
  grammar?: FloraGrammarInput | null,
): number {
  if (grammar && Object.hasOwn(FROND_CARD_INDEX, grammar.frondCardId)) {
    return FROND_CARD_INDEX[grammar.frondCardId];
  }
  if (Object.hasOwn(CONTENT_SPECIES_FROND_MAP, species.id)) {
    const mapped = CONTENT_SPECIES_FROND_MAP[species.id];
    if (mapped) return FROND_CARD_INDEX[mapped];
  }
  const leaf = species.shape?.leaf;
  if (leaf === 'frond') return FROND_CARD_INDEX['turquoise-frond-fan'];
  if (leaf === 'needle') return FROND_CARD_INDEX['orchid-spire-petal'];
  return FROND_CARD_INDEX['crimson-dome-frond'];
}

/**
 * Per-species frond/glow metadata packed alongside `SpeciesPalette` (`64 x vec4<f32>` = 1024 B):
 * - `x`: frondCardLayer (`0..3`)
 * - `y`: cutoutAlphaThreshold (`0.46..0.52`)
 * - `z`: backlitTransmissionScale (`0.65..1.15`)
 * - `w`: duskGlowStrength (`0..1`, boosted for `lantern-bough` twilight groves)
 */
export const SPECIES_FROND_META_FLOATS = 4;
export const SPECIES_FROND_META_BYTES = MAX_TREE_SPECIES * SPECIES_FROND_META_FLOATS * 4;

function lookupGrammar(
  grammars:
    | ReadonlyMap<string, FloraGrammarInput>
    | Readonly<Record<string, FloraGrammarInput>>
    | null
    | undefined,
  id: string,
): FloraGrammarInput | undefined {
  if (!grammars) return undefined;
  if (grammars instanceof Map) return grammars.get(id);
  const mapLike = grammars as ReadonlyMap<string, FloraGrammarInput>;
  if (typeof mapLike.get === 'function') return mapLike.get(id);
  const rec = grammars as Readonly<Record<string, FloraGrammarInput>>;
  return Object.hasOwn(rec, id) ? rec[id] : undefined;
}

/**
 * Packs species colours (overridden cleanly by per-ring `FloraGrammar` star-spectrum pigments when
 * present) into `paletteOut` (`64 * 16` floats) and matching frond/dusk-glow traits into `metaOut`
 * (`64 * 4` floats) with zero per-frame allocations.
 */
export function packFloraGrammarPalette(
  species: readonly PlantSpecies[],
  grammars:
    | ReadonlyMap<string, FloraGrammarInput>
    | Readonly<Record<string, FloraGrammarInput>>
    | null
    | undefined,
  paletteOut: Float32Array,
  metaOut?: Float32Array,
): void {
  const count = Math.min(MAX_TREE_SPECIES, Math.floor(paletteOut.length / SPECIES_COLOR_FLOATS));
  const fallbackBark: Rgb = [0.22, 0.14, 0.08];
  const fallbackLeafA: Rgb = [0.14, 0.34, 0.11];
  const fallbackLeafB: Rgb = [0.28, 0.52, 0.16];

  for (let i = 0; i < count; i++) {
    const sp = species[i];
    const gr = sp ? lookupGrammar(grammars, sp.id) : undefined;
    const bark = gr
      ? clampRgb(gr.barkColour, fallbackBark)
      : sp
        ? clampRgb(sp.barkColour, fallbackBark)
        : fallbackBark;
    const leafA = gr
      ? clampRgb(gr.leafColours[0], fallbackLeafA)
      : sp
        ? clampRgb(sp.leafColours[0], fallbackLeafA)
        : fallbackLeafA;
    const leafB = gr
      ? clampRgb(gr.leafColours[1], fallbackLeafB)
      : sp
        ? clampRgb(sp.leafColours[1], fallbackLeafB)
        : fallbackLeafB;
    const isDeciduous = sp && leafHabitOf(sp) === 'deciduous' ? 1 : 0;
    const autumn = gr?.autumnColour
      ? clampRgb(gr.autumnColour, DEFAULT_AUTUMN_COLOUR)
      : sp
        ? autumnColourOf(sp)
        : DEFAULT_AUTUMN_COLOUR;

    const po = i * SPECIES_COLOR_FLOATS;
    paletteOut[po] = bark[0];
    paletteOut[po + 1] = bark[1];
    paletteOut[po + 2] = bark[2];
    paletteOut[po + 3] = 1;
    paletteOut[po + 4] = leafA[0];
    paletteOut[po + 5] = leafA[1];
    paletteOut[po + 6] = leafA[2];
    paletteOut[po + 7] = isDeciduous;
    paletteOut[po + 8] = leafB[0];
    paletteOut[po + 9] = leafB[1];
    paletteOut[po + 10] = leafB[2];
    paletteOut[po + 11] = 1;
    paletteOut[po + 12] = autumn[0];
    paletteOut[po + 13] = autumn[1];
    paletteOut[po + 14] = autumn[2];
    paletteOut[po + 15] = isDeciduous;

    if (metaOut && metaOut.length >= (i + 1) * SPECIES_FROND_META_FLOATS) {
      const profile = gr
        ? CANOPY_ARCHETYPE_PROFILES[gr.archetype]
        : CANOPY_ARCHETYPE_PROFILES['ribbed-dome'];
      const layer = sp ? resolveFrondCardIndexForSpecies(sp, gr) : 0;
      const duskGlow =
        gr && typeof gr.duskGlowStrength === 'number' && Number.isFinite(gr.duskGlowStrength)
          ? Math.max(0, Math.min(1, gr.duskGlowStrength)) * profile.duskGlowWeight
          : 0;
      const mo = i * SPECIES_FROND_META_FLOATS;
      metaOut[mo] = layer;
      metaOut[mo + 1] = profile.cutoutAlphaThreshold;
      metaOut[mo + 2] = profile.backlitTransmissionScale;
      metaOut[mo + 3] = duskGlow;
    }
  }
}

const SCRATCH_PALETTE_UNUSED = new Float32Array(MAX_TREE_SPECIES * SPECIES_COLOR_FLOATS);

/** Packs both `speciesPaletteData` (preserving exact `@arcward/content` defaults) and `frondMetaData`. */
export function syncTreeSpeciesPalettes(
  species: readonly PlantSpecies[],
  grammars:
    | ReadonlyMap<string, FloraGrammarInput>
    | Readonly<Record<string, FloraGrammarInput>>
    | null,
  paletteOut: Float32Array,
  metaOut: Float32Array,
): void {
  if (grammars) {
    packFloraGrammarPalette(species, grammars, paletteOut, metaOut);
    return;
  }
  packSpeciesPalette(species, paletteOut);
  packFloraGrammarPalette(species, null, SCRATCH_PALETTE_UNUSED, metaOut);
}

const TREE_LIGHT_LIT_SIG_ANCHOR = [
  'fn shadeTreeLit(',
  '  shadedAlbedo: vec3<f32>,',
  '  worldN: vec3<f32>,',
  '  isLeaf: f32,',
  '  backScatter: f32,',
  ') -> vec3<f32> {',
].join('\n');
const TREE_LIGHT_LIT_SIG_HOOKED = [
  'fn shadeTreeLit(',
  '  shadedAlbedo: vec3<f32>,',
  '  worldN: vec3<f32>,',
  '  isLeaf: f32,',
  '  backScatter: f32,',
  '  viewDir: vec3<f32>,',
  '  distM: f32,',
  '  camRelPos: vec3<f32>,',
  '  screenUv: vec2<f32>,',
  '  invLinZ: f32,',
  ') -> vec3<f32> {',
].join('\n');
const TREE_LIGHT_SIG_ANCHOR = [
  'fn shadeTreeSurface(',
  '  albedo: vec3<f32>,',
  '  worldN: vec3<f32>,',
  '  viewDir: vec3<f32>,',
  '  distM: f32,',
  '  isLeaf: f32,',
  ') -> vec3<f32> {',
].join('\n');
const TREE_LIGHT_SIG_HOOKED = [
  'fn shadeTreeSurface(',
  '  albedo: vec3<f32>,',
  '  worldN: vec3<f32>,',
  '  viewDir: vec3<f32>,',
  '  distM: f32,',
  '  isLeaf: f32,',
  '  camRelPos: vec3<f32>,',
  '  screenUv: vec2<f32>,',
  ') -> vec3<f32> {',
].join('\n');
const TREE_LIGHT_SURFACE_RET_ANCHOR =
  '  return shadeTreeLit(calmedAlbedo * brightTrim, worldN, isLeaf, backScatter);';
const TREE_LIGHT_SURFACE_RET_HOOKED =
  '  return shadeTreeLit(calmedAlbedo * brightTrim, worldN, isLeaf, backScatter, viewDir, distM, camRelPos, screenUv, 1.0 / max(distM, 1e-4));';
const TREE_LIGHT_RET_ANCHOR =
  '  return treeHdrClamp(shadedAlbedo * (hemi + sunCol * ((litTerm + backScatter) * (sunVis * 2.2))) + rimAdd);';
const TREE_LIGHT_RET_HOOKED = [
  '  var ao = 1.0;',
  '  // AmbientPass fades GTAO smoothly to 1.0 by 220 m linear depth; skip the 4-tap bilateral fetch past 240 m.',
  '  if (invLinZ > (1.0 / 240.0)) {',
  '    ao = ambientAt(screenUv, 1.0, distM);',
  '  }',
  '  let ambLit = shadedAlbedo * hemi * ao;',
  '  if (sunVis <= 1e-5) {',
  '    return treeHdrClamp(ambLit);',
  '  }',
  '  let sh = shadowAt(camRelPos, N);',
  '  if (sh <= 0.0) {',
  '    return treeHdrClamp(ambLit);',
  '  }',
  '  let direct = shadedAlbedo * sunCol * ((litTerm + backScatter) * sunVis * 2.2) * sh;',
  '  let baseLit = ambLit + direct + rimAdd * sh;',
  '  if (isLeaf <= 0.0) {',
  '    return treeHdrClamp(baseLit);',
  '  }',
  '  let thickness = mix(1.0, 0.35, isLeaf);',
  '  return treeHdrClamp(shadeFoliage(baseLit, shadedAlbedo, N, viewDir, L, sunCol * sunVis, thickness, sh));',
].join('\n');

function replaceTreeAnchor(
  src: string,
  anchor: string,
  replacement: string,
  label: string,
): string {
  if (!src.includes(anchor)) throw new Error(`${label} anchor not found`);
  return src.replace(anchor, replacement);
}

/** Hooks shared M1.5 shadow/ambient/foliage samplers into `TREE_LIGHTING_WGSL`. */
export function buildTreeLightingWgsl(): string {
  let hooked = replaceTreeAnchor(
    TREE_LIGHTING_WGSL,
    TREE_LIGHT_LIT_SIG_ANCHOR,
    TREE_LIGHT_LIT_SIG_HOOKED,
    'trees/lighting.ts shadeTreeLit signature',
  );
  hooked = replaceTreeAnchor(
    hooked,
    TREE_LIGHT_RET_ANCHOR,
    TREE_LIGHT_RET_HOOKED,
    'trees/lighting.ts',
  );
  hooked = replaceTreeAnchor(
    hooked,
    TREE_LIGHT_SIG_ANCHOR,
    TREE_LIGHT_SIG_HOOKED,
    'trees/lighting.ts shadeTreeSurface signature',
  );
  return replaceTreeAnchor(
    hooked,
    TREE_LIGHT_SURFACE_RET_ANCHOR,
    TREE_LIGHT_SURFACE_RET_HOOKED,
    'trees/lighting.ts shadeTreeSurface call',
  );
}

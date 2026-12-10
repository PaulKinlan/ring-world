// Curated M5 Modular Shelter Biome Architectural Palettes & Material Hints covering
// all 26 live `@arcward/worldgen` generators (including `bioluminescent-fjords-v1` &
// `redwood-calderas-v1`) plus deterministic future `27+` fallback (#5185, #5486).
import type { RingSpec } from '@arcward/core';
import type { BuildingEnclosureMaterial } from './enclosure.ts';
import type { BuildingPartKind } from './types.ts';

export interface BuildingBiomeMaterialHint {
  readonly generator: string;
  readonly biomeName: string;
  readonly paletteName: string;
  readonly recommendedMaterial: BuildingEnclosureMaterial;
  readonly recommendedPart: BuildingPartKind;
  readonly recommendedYawDeg: number;
  readonly starterKit: readonly BuildingPartKind[];
  readonly materialHint: string;
}

/** Curated shelter architectural palettes & anchoring hints across all 26 live worldgen generators. */
export const BUILDING_BIOME_HINTS: Readonly<Record<string, BuildingBiomeMaterialHint>> =
  Object.freeze({
    'alpine-fjord-v1': Object.freeze({
      generator: 'alpine-fjord-v1',
      biomeName: 'Alpine Fjord',
      paletteName: 'Granite Gale Shelter',
      recommendedMaterial: 'stone',
      recommendedPart: 'stone-wall',
      recommendedYawDeg: 0,
      starterKit: Object.freeze(['stone-wall', 'roof-slate', 'shelter-beacon'] as const),
      materialHint: 'Brace granite stone walls against katabatic gusts; seal with roof slate.',
    }),
    'archipelago-v1': Object.freeze({
      generator: 'archipelago-v1',
      biomeName: 'Volcanic Archipelago',
      paletteName: 'Basalt Tide Pavilion',
      recommendedMaterial: 'timber',
      recommendedPart: 'timber-beam',
      recommendedYawDeg: 90,
      starterKit: Object.freeze(['timber-beam', 'roof-slate', 'shelter-beacon'] as const),
      materialHint: 'Elevate timber beams above storm surge; anchor hearth beacon on basalt shelf.',
    }),
    'badlands-hoodoos-v1': Object.freeze({
      generator: 'badlands-hoodoos-v1',
      biomeName: 'Badlands Hoodoos',
      paletteName: 'Ochre Thermal Bastion',
      recommendedMaterial: 'stone',
      recommendedPart: 'stone-wall',
      recommendedYawDeg: 0,
      starterKit: Object.freeze(['stone-wall', 'roof-slate', 'shelter-beacon'] as const),
      materialHint: 'Thick stone walls buffer desert thermal swings; shade under roof slate.',
    }),
    'basalt-columns-v1': Object.freeze({
      generator: 'basalt-columns-v1',
      biomeName: 'Basalt Columns',
      paletteName: 'Hex-Column Strut Deck',
      recommendedMaterial: 'stone',
      recommendedPart: 'alloy-strut',
      recommendedYawDeg: 0,
      starterKit: Object.freeze(['alloy-strut', 'stone-wall', 'roof-slate'] as const),
      materialHint: 'Level hex-basalt ledges with alloy struts before raising stone shelter walls.',
    }),
    'bioluminescent-fjords-v1': Object.freeze({
      generator: 'bioluminescent-fjords-v1',
      biomeName: 'Bioluminescent Fjords',
      paletteName: 'Fjord Phosphor Beacon',
      recommendedMaterial: 'stone',
      recommendedPart: 'shelter-beacon',
      recommendedYawDeg: 0,
      starterKit: Object.freeze(['shelter-beacon', 'stone-wall', 'roof-slate'] as const),
      materialHint:
        'Anchor stone walls along luminous fjord ledges; place beacon for glacial night.',
    }),
    'braided-delta-v1': Object.freeze({
      generator: 'braided-delta-v1',
      biomeName: 'Braided Delta',
      paletteName: 'Gravel-Bar Timber Frame',
      recommendedMaterial: 'timber',
      recommendedPart: 'timber-beam',
      recommendedYawDeg: 90,
      starterKit: Object.freeze(['timber-beam', 'alloy-strut', 'roof-slate'] as const),
      materialHint:
        'Frame lightweight timber beams on dry gravel bars above shifting silt channels.',
    }),
    'canyon-rift-v1': Object.freeze({
      generator: 'canyon-rift-v1',
      biomeName: 'Canyon Rift',
      paletteName: 'Redrock Leeward Keep',
      recommendedMaterial: 'stone',
      recommendedPart: 'stone-wall',
      recommendedYawDeg: 90,
      starterKit: Object.freeze(['stone-wall', 'roof-slate', 'alloy-strut'] as const),
      materialHint:
        'Tuck stone walls into leeward canyon benches; roof slate shields against rockfall.',
    }),
    'cloud-forest-v1': Object.freeze({
      generator: 'cloud-forest-v1',
      biomeName: 'Cloud Forest',
      paletteName: 'Highland Mist Roofline',
      recommendedMaterial: 'timber',
      recommendedPart: 'roof-slate',
      recommendedYawDeg: 0,
      starterKit: Object.freeze(['roof-slate', 'timber-beam', 'shelter-beacon'] as const),
      materialHint: 'Pair timber beams with pitched roof slate to shed constant highland mist.',
    }),
    'coral-atoll-v1': Object.freeze({
      generator: 'coral-atoll-v1',
      biomeName: 'Coral Atoll',
      paletteName: 'Lagoon Breezeway Deck',
      recommendedMaterial: 'timber',
      recommendedPart: 'timber-beam',
      recommendedYawDeg: 0,
      starterKit: Object.freeze(['timber-beam', 'roof-slate', 'shelter-beacon'] as const),
      materialHint: 'Build ventilated timber shelters on inner lagoon cays above high tide.',
    }),
    'desert-dunes-v1': Object.freeze({
      generator: 'desert-dunes-v1',
      biomeName: 'Desert Dunes',
      paletteName: 'Dune Windbreak Vault',
      recommendedMaterial: 'stone',
      recommendedPart: 'stone-wall',
      recommendedYawDeg: 90,
      starterKit: Object.freeze(['stone-wall', 'roof-slate', 'shelter-beacon'] as const),
      materialHint:
        'Enclose stone walls tight against drifting sand; anchor beacon for night cold.',
    }),
    'fist-of-god-v1': Object.freeze({
      generator: 'fist-of-god-v1',
      biomeName: 'Fist of God Spire',
      paletteName: 'High-Altitude Pressurized Pod',
      recommendedMaterial: 'composite',
      recommendedPart: 'shelter-beacon',
      recommendedYawDeg: 0,
      starterKit: Object.freeze(['shelter-beacon', 'alloy-strut', 'stone-wall'] as const),
      materialHint: 'Composite shelter beacons withstand thin-air pressure drops on spire slopes.',
    }),
    'glacial-icecap-v1': Object.freeze({
      generator: 'glacial-icecap-v1',
      biomeName: 'Glacial Icecap',
      paletteName: 'Cryo Hearth Refuge',
      recommendedMaterial: 'composite',
      recommendedPart: 'shelter-beacon',
      recommendedYawDeg: 0,
      starterKit: Object.freeze(['shelter-beacon', 'stone-wall', 'roof-slate'] as const),
      materialHint: 'Close 4 stone walls + roof slate + hearth beacon immediately for cryo-warmth.',
    }),
    'glacial-lagoons-v1': Object.freeze({
      generator: 'glacial-lagoons-v1',
      biomeName: 'Glacial Lagoons',
      paletteName: 'Moraine Hearth Outpost',
      recommendedMaterial: 'stone',
      recommendedPart: 'stone-wall',
      recommendedYawDeg: 0,
      starterKit: Object.freeze(['stone-wall', 'shelter-beacon', 'roof-slate'] as const),
      materialHint:
        'Build on moraine ridges above meltwater bays; add hearth beacon against chill.',
    }),
    'karst-towers-v1': Object.freeze({
      generator: 'karst-towers-v1',
      biomeName: 'Karst Towers',
      paletteName: 'Limestone Saddle Cantilever',
      recommendedMaterial: 'stone',
      recommendedPart: 'alloy-strut',
      recommendedYawDeg: 90,
      starterKit: Object.freeze(['alloy-strut', 'stone-wall', 'roof-slate'] as const),
      materialHint: 'Brace steep limestone saddles with alloy struts and sheltered stone bays.',
    }),
    'limestone-cenotes-v1': Object.freeze({
      generator: 'limestone-cenotes-v1',
      biomeName: 'Limestone Cenotes',
      paletteName: 'Travertine Rim Terrace',
      recommendedMaterial: 'stone',
      recommendedPart: 'stone-wall',
      recommendedYawDeg: 0,
      starterKit: Object.freeze(['stone-wall', 'timber-beam', 'roof-slate'] as const),
      materialHint:
        'Set travertine stone piers along sinkhole rims; elevate timber decks above mist.',
    }),
    'mangrove-deltas-v1': Object.freeze({
      generator: 'mangrove-deltas-v1',
      biomeName: 'Mangrove Deltas',
      paletteName: 'Root-Shelf Stilt Lodge',
      recommendedMaterial: 'timber',
      recommendedPart: 'timber-beam',
      recommendedYawDeg: 90,
      starterKit: Object.freeze(['timber-beam', 'roof-slate', 'shelter-beacon'] as const),
      materialHint:
        'Raise timber beams on root-shelf pilings; keep hearth beacon above brackish tide.',
    }),
    'mesa-buttes-v1': Object.freeze({
      generator: 'mesa-buttes-v1',
      biomeName: 'Mesa Buttes',
      paletteName: 'Sandstone Plateau Keep',
      recommendedMaterial: 'stone',
      recommendedPart: 'stone-wall',
      recommendedYawDeg: 0,
      starterKit: Object.freeze(['stone-wall', 'roof-slate', 'shelter-beacon'] as const),
      materialHint:
        'Lock sandstone walls to flat plateau rims; roof slate breaks plateau crosswinds.',
    }),
    'obsidian-steppes-v1': Object.freeze({
      generator: 'obsidian-steppes-v1',
      biomeName: 'Obsidian Steppes',
      paletteName: 'Ash-Steppe Basalt Fort',
      recommendedMaterial: 'stone',
      recommendedPart: 'stone-wall',
      recommendedYawDeg: 90,
      starterKit: Object.freeze(['stone-wall', 'shelter-beacon', 'roof-slate'] as const),
      materialHint:
        'Anchor wind-braced stone walls into volcanic flats; beacon cuts ash-steppe gusts.',
    }),
    'oneill-banded-v1': Object.freeze({
      generator: 'oneill-banded-v1',
      biomeName: "O'Neill Banded Cylinder",
      paletteName: '3L+3W Land-Strip Module',
      recommendedMaterial: 'composite',
      recommendedPart: 'shelter-beacon',
      recommendedYawDeg: 0,
      starterKit: Object.freeze(['shelter-beacon', 'alloy-strut', 'stone-wall'] as const),
      materialHint:
        'Anchor foundations strictly on 3L+3W Land Strips — glass window bays are protected.',
    }),
    'oneill-habitat-v1': Object.freeze({
      generator: 'oneill-habitat-v1',
      biomeName: "O'Neill Habitat Cylinder",
      paletteName: 'Hull-Terrace Timber Pavilion',
      recommendedMaterial: 'timber',
      recommendedPart: 'timber-beam',
      recommendedYawDeg: 0,
      starterKit: Object.freeze(['timber-beam', 'roof-slate', 'shelter-beacon'] as const),
      materialHint:
        'Mild cylinder weather favors timber pavilions anchored along full-hull terraces.',
    }),
    'topopolis-v1': Object.freeze({
      generator: 'topopolis-v1',
      biomeName: 'Topopolis Cylinder',
      paletteName: 'Hull-Terrace Timber Pavilion',
      recommendedMaterial: 'timber',
      recommendedPart: 'timber-beam',
      recommendedYawDeg: 0,
      starterKit: Object.freeze(['timber-beam', 'roof-slate', 'shelter-beacon'] as const),
      materialHint:
        'Mild cylinder weather favors timber pavilions anchored along full-hull terraces.',
    }),
    'redwood-calderas-v1': Object.freeze({
      generator: 'redwood-calderas-v1',
      biomeName: 'Redwood Calderas',
      paletteName: 'Caldera Cedar Lodge',
      recommendedMaterial: 'timber',
      recommendedPart: 'timber-beam',
      recommendedYawDeg: 0,
      starterKit: Object.freeze(['timber-beam', 'roof-slate', 'shelter-beacon'] as const),
      materialHint:
        'Frame timber shelters under sheltered mist-basin canopies; seal with roof slate.',
    }),
    'ring-v1': Object.freeze({
      generator: 'ring-v1',
      biomeName: 'Arcward Ringworld',
      paletteName: 'Classic Stone Hearth',
      recommendedMaterial: 'stone',
      recommendedPart: 'stone-wall',
      recommendedYawDeg: 0,
      starterKit: Object.freeze(['stone-wall', 'roof-slate', 'shelter-beacon'] as const),
      materialHint:
        'Combine 3+ stone walls, roof slate, and a hearth beacon for full shelter warmth.',
    }),
    'salt-flats-v1': Object.freeze({
      generator: 'salt-flats-v1',
      biomeName: 'Salt Flats',
      paletteName: 'Playa Glare Shade Canopy',
      recommendedMaterial: 'composite',
      recommendedPart: 'roof-slate',
      recommendedYawDeg: 0,
      starterKit: Object.freeze(['roof-slate', 'alloy-strut', 'stone-wall'] as const),
      materialHint: 'Roof slate shades relentless playa glare; stake stone walls on firm crust.',
    }),
    'sea-stacks-v1': Object.freeze({
      generator: 'sea-stacks-v1',
      biomeName: 'Sea Stacks',
      paletteName: 'Spray-Clad Basalt Watch',
      recommendedMaterial: 'stone',
      recommendedPart: 'stone-wall',
      recommendedYawDeg: 90,
      starterKit: Object.freeze(['stone-wall', 'roof-slate', 'shelter-beacon'] as const),
      materialHint:
        'Anchor basalt stone walls above tidal spray; lock roof slate against coastal gales.',
    }),
    'terraced-garden-v1': Object.freeze({
      generator: 'terraced-garden-v1',
      biomeName: 'Terraced Garden',
      paletteName: 'Contour Pergola Frame',
      recommendedMaterial: 'timber',
      recommendedPart: 'timber-beam',
      recommendedYawDeg: 0,
      starterKit: Object.freeze(['timber-beam', 'alloy-strut', 'roof-slate'] as const),
      materialHint:
        'Alloy struts and timber beams integrate cleanly across irrigated contour benches.',
    }),
    'volcanic-caldera-v1': Object.freeze({
      generator: 'volcanic-caldera-v1',
      biomeName: 'Volcanic Caldera',
      paletteName: 'Ashfall Basalt Sanctuary',
      recommendedMaterial: 'stone',
      recommendedPart: 'stone-wall',
      recommendedYawDeg: 0,
      starterKit: Object.freeze(['stone-wall', 'roof-slate', 'shelter-beacon'] as const),
      materialHint: 'Basalt stone walls and slate roofs resist ashfall along caldera rim ridges.',
    }),
  });

/** Frozen list of all curated building biome hint generator keys (`26` live built-in generators). */
export const BUILDING_HINT_GENERATORS: readonly string[] = Object.freeze(
  Object.keys(BUILDING_BIOME_HINTS),
);

const MAX_GENERATOR_SLUG_LEN = 128;

function stripControlChars(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) continue;
    out += raw[i];
  }
  return out;
}

/** True when `generator` has an own curated architectural palette entry (case-insensitive, prototype-safe). */
export function hasCuratedBuildingBiomeHint(generator: string | null | undefined): boolean {
  if (typeof generator !== 'string') return false;
  const normalized = stripControlChars(generator).trim().toLowerCase();
  return normalized.length > 0 && Object.hasOwn(BUILDING_BIOME_HINTS, normalized);
}

function titleCaseWord(word: string): string {
  if (!word) return '';
  return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
}

function humanizeGeneratorSlug(slug: string): string {
  const parts = slug
    .trim()
    .replace(/-v\d+$/i, '')
    .split(/[^a-zA-Z0-9]+/)
    .filter((p) => p.length > 0);
  if (parts.length === 0) return 'Ring Sector';
  return parts.map(titleCaseWord).join(' ');
}

function inferDefaultGenerator(
  spec:
    | (Pick<RingSpec, 'generator'> & Partial<Pick<RingSpec, 'ends' | 'bands'>>)
    | null
    | undefined,
): string {
  const safeSpec = spec && typeof spec === 'object' && !Array.isArray(spec) ? spec : null;
  if (typeof safeSpec?.generator === 'string') {
    const cleaned = stripControlChars(safeSpec.generator).trim().slice(0, MAX_GENERATOR_SLUG_LEN);
    if (cleaned.length > 0) return cleaned;
  }
  if (safeSpec?.ends === 'caps') {
    const bands =
      typeof safeSpec.bands === 'number' && Number.isFinite(safeSpec.bands)
        ? Math.floor(safeSpec.bands)
        : 0;
    return bands >= 2 ? 'oneill-banded-v1' : 'oneill-habitat-v1';
  }
  return 'ring-v1';
}

/**
 * Resolves curated shelter architectural palette & anchoring hints for all 26 live
 * `@arcward/worldgen` generators, with prototype-safe lookup, omitted-generator O'Neill
 * inference, and deterministic fallback for future `27+` generator slugs.
 */
export function resolveBuildingBiomeMaterialHint(
  spec:
    | (Pick<RingSpec, 'generator'> & Partial<Pick<RingSpec, 'ends' | 'bands'>>)
    | null
    | undefined,
): BuildingBiomeMaterialHint {
  const raw = inferDefaultGenerator(spec);
  const normalized = raw.toLowerCase();
  if (Object.hasOwn(BUILDING_BIOME_HINTS, normalized)) {
    const exact = BUILDING_BIOME_HINTS[normalized];
    if (exact) return exact;
  }
  const biomeName = humanizeGeneratorSlug(raw);
  return {
    generator: raw,
    biomeName,
    paletteName: `${biomeName} Field Kit`,
    recommendedMaterial: 'stone',
    recommendedPart: 'stone-wall',
    recommendedYawDeg: 0,
    starterKit: Object.freeze(['stone-wall', 'roof-slate', 'shelter-beacon'] as const),
    materialHint: `Anchor 3+ stone walls, roof slate, and a hearth beacon across ${biomeName} terrain.`,
  };
}

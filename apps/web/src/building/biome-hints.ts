// Curated M5 Modular Shelter Biome Material Hints covering all 24 live
// `@arcward/worldgen` generators + upcoming `bioluminescent-fjords-v1` &
// `redwood-calderas-v1` (`26` curated entries) plus future `27+` fallback (#5185).
import type { RingSpec } from '@arcward/core';
import type { BuildingEnclosureMaterial } from './enclosure.ts';
import type { BuildingPartKind } from './types.ts';

export interface BuildingBiomeMaterialHint {
  readonly generator: string;
  readonly biomeName: string;
  readonly recommendedMaterial: BuildingEnclosureMaterial;
  readonly recommendedPart: BuildingPartKind;
  readonly materialHint: string;
}

/** Curated shelter material & anchoring hints across 26 built-in worldgen generators. */
export const BUILDING_BIOME_HINTS: Readonly<Record<string, BuildingBiomeMaterialHint>> =
  Object.freeze({
    'alpine-fjord-v1': Object.freeze({
      generator: 'alpine-fjord-v1',
      biomeName: 'Alpine Fjord',
      recommendedMaterial: 'stone',
      recommendedPart: 'stone-wall',
      materialHint: 'Brace granite stone walls against katabatic gusts; seal with roof slate.',
    }),
    'archipelago-v1': Object.freeze({
      generator: 'archipelago-v1',
      biomeName: 'Volcanic Archipelago',
      recommendedMaterial: 'timber',
      recommendedPart: 'timber-beam',
      materialHint: 'Elevate timber beams above storm surge; anchor hearth beacon on basalt shelf.',
    }),
    'badlands-hoodoos-v1': Object.freeze({
      generator: 'badlands-hoodoos-v1',
      biomeName: 'Badlands Hoodoos',
      recommendedMaterial: 'stone',
      recommendedPart: 'stone-wall',
      materialHint: 'Thick stone walls buffer desert thermal swings; shade under roof slate.',
    }),
    'basalt-columns-v1': Object.freeze({
      generator: 'basalt-columns-v1',
      biomeName: 'Basalt Columns',
      recommendedMaterial: 'stone',
      recommendedPart: 'alloy-strut',
      materialHint: 'Level hex-basalt ledges with alloy struts before raising stone shelter walls.',
    }),
    'bioluminescent-fjords-v1': Object.freeze({
      generator: 'bioluminescent-fjords-v1',
      biomeName: 'Bioluminescent Fjords',
      recommendedMaterial: 'stone',
      recommendedPart: 'shelter-beacon',
      materialHint:
        'Anchor stone walls along luminous fjord ledges; place beacon for glacial night.',
    }),
    'braided-delta-v1': Object.freeze({
      generator: 'braided-delta-v1',
      biomeName: 'Braided Delta',
      recommendedMaterial: 'timber',
      recommendedPart: 'timber-beam',
      materialHint:
        'Frame lightweight timber beams on dry gravel bars above shifting silt channels.',
    }),
    'canyon-rift-v1': Object.freeze({
      generator: 'canyon-rift-v1',
      biomeName: 'Canyon Rift',
      recommendedMaterial: 'stone',
      recommendedPart: 'stone-wall',
      materialHint:
        'Tuck stone walls into leeward canyon benches; roof slate shields against rockfall.',
    }),
    'cloud-forest-v1': Object.freeze({
      generator: 'cloud-forest-v1',
      biomeName: 'Cloud Forest',
      recommendedMaterial: 'timber',
      recommendedPart: 'roof-slate',
      materialHint: 'Pair timber beams with pitched roof slate to shed constant highland mist.',
    }),
    'coral-atoll-v1': Object.freeze({
      generator: 'coral-atoll-v1',
      biomeName: 'Coral Atoll',
      recommendedMaterial: 'timber',
      recommendedPart: 'timber-beam',
      materialHint: 'Build ventilated timber shelters on inner lagoon cays above high tide.',
    }),
    'desert-dunes-v1': Object.freeze({
      generator: 'desert-dunes-v1',
      biomeName: 'Desert Dunes',
      recommendedMaterial: 'stone',
      recommendedPart: 'stone-wall',
      materialHint:
        'Enclose stone walls tight against drifting sand; anchor beacon for night cold.',
    }),
    'fist-of-god-v1': Object.freeze({
      generator: 'fist-of-god-v1',
      biomeName: 'Fist of God Spire',
      recommendedMaterial: 'composite',
      recommendedPart: 'shelter-beacon',
      materialHint: 'Composite shelter beacons withstand thin-air pressure drops on spire slopes.',
    }),
    'glacial-icecap-v1': Object.freeze({
      generator: 'glacial-icecap-v1',
      biomeName: 'Glacial Icecap',
      recommendedMaterial: 'composite',
      recommendedPart: 'shelter-beacon',
      materialHint: 'Close 4 stone walls + roof slate + hearth beacon immediately for cryo-warmth.',
    }),
    'glacial-lagoons-v1': Object.freeze({
      generator: 'glacial-lagoons-v1',
      biomeName: 'Glacial Lagoons',
      recommendedMaterial: 'stone',
      recommendedPart: 'stone-wall',
      materialHint:
        'Build on moraine ridges above meltwater bays; add hearth beacon against chill.',
    }),
    'karst-towers-v1': Object.freeze({
      generator: 'karst-towers-v1',
      biomeName: 'Karst Towers',
      recommendedMaterial: 'stone',
      recommendedPart: 'alloy-strut',
      materialHint: 'Brace steep limestone saddles with alloy struts and sheltered stone bays.',
    }),
    'limestone-cenotes-v1': Object.freeze({
      generator: 'limestone-cenotes-v1',
      biomeName: 'Limestone Cenotes',
      recommendedMaterial: 'stone',
      recommendedPart: 'stone-wall',
      materialHint:
        'Set travertine stone piers along sinkhole rims; elevate timber decks above mist.',
    }),
    'mangrove-deltas-v1': Object.freeze({
      generator: 'mangrove-deltas-v1',
      biomeName: 'Mangrove Deltas',
      recommendedMaterial: 'timber',
      recommendedPart: 'timber-beam',
      materialHint:
        'Raise timber beams on root-shelf pilings; keep hearth beacon above brackish tide.',
    }),
    'mesa-buttes-v1': Object.freeze({
      generator: 'mesa-buttes-v1',
      biomeName: 'Mesa Buttes',
      recommendedMaterial: 'stone',
      recommendedPart: 'stone-wall',
      materialHint:
        'Lock sandstone walls to flat plateau rims; roof slate breaks plateau crosswinds.',
    }),
    'obsidian-steppes-v1': Object.freeze({
      generator: 'obsidian-steppes-v1',
      biomeName: 'Obsidian Steppes',
      recommendedMaterial: 'stone',
      recommendedPart: 'stone-wall',
      materialHint:
        'Anchor wind-braced stone walls into volcanic flats; beacon cuts ash-steppe gusts.',
    }),
    'oneill-banded-v1': Object.freeze({
      generator: 'oneill-banded-v1',
      biomeName: "O'Neill Banded Cylinder",
      recommendedMaterial: 'composite',
      recommendedPart: 'shelter-beacon',
      materialHint:
        'Anchor foundations strictly on 3L+3W Land Strips — glass window bays are protected.',
    }),
    'oneill-habitat-v1': Object.freeze({
      generator: 'oneill-habitat-v1',
      biomeName: "O'Neill Habitat Cylinder",
      recommendedMaterial: 'timber',
      recommendedPart: 'timber-beam',
      materialHint:
        'Mild cylinder weather favors timber pavilions anchored along full-hull terraces.',
    }),
    'redwood-calderas-v1': Object.freeze({
      generator: 'redwood-calderas-v1',
      biomeName: 'Redwood Calderas',
      recommendedMaterial: 'timber',
      recommendedPart: 'timber-beam',
      materialHint:
        'Frame timber shelters under sheltered mist-basin canopies; seal with roof slate.',
    }),
    'ring-v1': Object.freeze({
      generator: 'ring-v1',
      biomeName: 'Arcward Ringworld',
      recommendedMaterial: 'stone',
      recommendedPart: 'stone-wall',
      materialHint:
        'Combine 3+ stone walls, roof slate, and a hearth beacon for full shelter warmth.',
    }),
    'salt-flats-v1': Object.freeze({
      generator: 'salt-flats-v1',
      biomeName: 'Salt Flats',
      recommendedMaterial: 'composite',
      recommendedPart: 'roof-slate',
      materialHint: 'Roof slate shades relentless playa glare; stake stone walls on firm crust.',
    }),
    'sea-stacks-v1': Object.freeze({
      generator: 'sea-stacks-v1',
      biomeName: 'Sea Stacks',
      recommendedMaterial: 'stone',
      recommendedPart: 'stone-wall',
      materialHint:
        'Anchor basalt stone walls above tidal spray; lock roof slate against coastal gales.',
    }),
    'terraced-garden-v1': Object.freeze({
      generator: 'terraced-garden-v1',
      biomeName: 'Terraced Garden',
      recommendedMaterial: 'timber',
      recommendedPart: 'timber-beam',
      materialHint:
        'Alloy struts and timber beams integrate cleanly across irrigated contour benches.',
    }),
    'volcanic-caldera-v1': Object.freeze({
      generator: 'volcanic-caldera-v1',
      biomeName: 'Volcanic Caldera',
      recommendedMaterial: 'stone',
      recommendedPart: 'stone-wall',
      materialHint: 'Basalt stone walls and slate roofs resist ashfall along caldera rim ridges.',
    }),
  });

/** Frozen list of all curated building biome hint generator keys (`26` built-in generators). */
export const BUILDING_HINT_GENERATORS: readonly string[] = Object.freeze(
  Object.keys(BUILDING_BIOME_HINTS),
);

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

/**
 * Resolves curated shelter material & anchoring hints for all 24+ live `@arcward/worldgen`
 * generators, with deterministic fallback for future `27+` generator slugs.
 */
export function resolveBuildingBiomeMaterialHint(
  spec: Pick<RingSpec, 'generator'> | null | undefined,
): BuildingBiomeMaterialHint {
  const raw =
    typeof spec?.generator === 'string' && spec.generator.trim().length > 0
      ? spec.generator.trim()
      : 'ring-v1';
  const exact = BUILDING_BIOME_HINTS[raw];
  if (exact) return exact;
  const biomeName = humanizeGeneratorSlug(raw);
  return {
    generator: raw,
    biomeName,
    recommendedMaterial: 'stone',
    recommendedPart: 'stone-wall',
    materialHint: `Anchor 3+ stone walls, roof slate, and a hearth beacon across ${biomeName} terrain.`,
  };
}

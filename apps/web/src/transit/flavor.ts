// Curated M4 Transit Corridor & Station Flavor Catalog covering all 26 live
// `@arcward/worldgen` generators plus graceful fallback for future `27+` slugs (#5124).
import type { RingSpec } from '@arcward/core';

export interface WebTransitGeneratorFlavor {
  readonly generator: string;
  readonly corridorTitle: string;
  readonly tubeProfile: string;
  readonly stationPrefix: string;
}

/** Curated corridor & station flavor across all 26 registered worldgen generators. */
export const TRANSIT_GENERATOR_FLAVORS: Readonly<Record<string, WebTransitGeneratorFlavor>> =
  Object.freeze({
    'alpine-fjord-v1': Object.freeze({
      generator: 'alpine-fjord-v1',
      corridorTitle: 'Fjord Granite Bore',
      tubeProfile: 'Sub-glacial gneiss tunnels & avalanche-shielded rim portals',
      stationPrefix: 'Fjord',
    }),
    'archipelago-v1': Object.freeze({
      generator: 'archipelago-v1',
      corridorTitle: 'Archipelago Sub-Sea Tube',
      tubeProfile: 'Pressure-sealed under-floor maglev linking volcanic island shelves',
      stationPrefix: 'Atoll',
    }),
    'badlands-hoodoos-v1': Object.freeze({
      generator: 'badlands-hoodoos-v1',
      corridorTitle: 'Redrock Spire Cut',
      tubeProfile: 'Sandstone undercroft trunk threading eroded hoodoo mesas',
      stationPrefix: 'Hoodoo',
    }),
    'basalt-columns-v1': Object.freeze({
      generator: 'basalt-columns-v1',
      corridorTitle: 'Hex-Basalt Spine',
      tubeProfile: 'Columnar-lava sub-floor conduit anchored in cooled basalt bedrock',
      stationPrefix: 'Basalt',
    }),
    'bioluminescent-fjords-v1': Object.freeze({
      generator: 'bioluminescent-fjords-v1',
      corridorTitle: 'Bioluminescent Fjord Bore',
      tubeProfile: 'Sub-tidal crystalline conduit beneath glowing glacial sound channels',
      stationPrefix: 'Luminous',
    }),
    'braided-delta-v1': Object.freeze({
      generator: 'braided-delta-v1',
      corridorTitle: 'Delta Alluvial Vault',
      tubeProfile: 'Deep-piled under-floor maglev beneath shifting silt channels',
      stationPrefix: 'Delta',
    }),
    'canyon-rift-v1': Object.freeze({
      generator: 'canyon-rift-v1',
      corridorTitle: 'Rift-Wall Express',
      tubeProfile: 'Shear-wall viaduct & deep canyon undercroft line',
      stationPrefix: 'Rift',
    }),
    'cloud-forest-v1': Object.freeze({
      generator: 'cloud-forest-v1',
      corridorTitle: 'Canopy Mist Trunk',
      tubeProfile: 'Root-vaulted maglev rises surfacing into mossy highland stations',
      stationPrefix: 'Canopy',
    }),
    'coral-atoll-v1': Object.freeze({
      generator: 'coral-atoll-v1',
      corridorTitle: 'Reef-Shelf Caisson',
      tubeProfile: 'Carbonate-sheathed marine tube spanning turquoise lagoon rings',
      stationPrefix: 'Reef',
    }),
    'desert-dunes-v1': Object.freeze({
      generator: 'desert-dunes-v1',
      corridorTitle: 'Erg Sub-Sand Line',
      tubeProfile: 'Sand-locked pressure bore beneath migrating dune seas',
      stationPrefix: 'Dune',
    }),
    'fist-of-god-v1': Object.freeze({
      generator: 'fist-of-god-v1',
      corridorTitle: 'Impact-Basin Loop',
      tubeProfile: 'Shock-braced sub-crustal conduit circling the central spire',
      stationPrefix: 'Spire',
    }),
    'glacial-icecap-v1': Object.freeze({
      generator: 'glacial-icecap-v1',
      corridorTitle: 'Cryo-Bedrock Bore',
      tubeProfile: 'Thermally insulated maglev beneath continental ice sheets',
      stationPrefix: 'Glacier',
    }),
    'glacial-lagoons-v1': Object.freeze({
      generator: 'glacial-lagoons-v1',
      corridorTitle: 'Meltwater Moraine Line',
      tubeProfile: 'Sub-lagoon pressure tube linking braided glacial outwash bays',
      stationPrefix: 'Lagoon',
    }),
    'karst-towers-v1': Object.freeze({
      generator: 'karst-towers-v1',
      corridorTitle: 'Karst Cavern Spine',
      tubeProfile: 'Reinforced limestone gallery threading mist-veiled pinnacle valleys',
      stationPrefix: 'Karst',
    }),
    'limestone-cenotes-v1': Object.freeze({
      generator: 'limestone-cenotes-v1',
      corridorTitle: 'Cenote Aqueduct Vault',
      tubeProfile: 'Subterranean travertine tube skirting flooded sinkhole caverns',
      stationPrefix: 'Cenote',
    }),
    'mangrove-deltas-v1': Object.freeze({
      generator: 'mangrove-deltas-v1',
      corridorTitle: 'Mangrove Piling Viaduct',
      tubeProfile: 'Tidal-sealed root-shelf conduit bridging brackish estuary flats',
      stationPrefix: 'Mangrove',
    }),
    'mesa-buttes-v1': Object.freeze({
      generator: 'mesa-buttes-v1',
      corridorTitle: 'Tableland Escarpment Trunk',
      tubeProfile: 'Stratified plateau bore climbing terraced sandstone rim walls',
      stationPrefix: 'Mesa',
    }),
    'obsidian-steppes-v1': Object.freeze({
      generator: 'obsidian-steppes-v1',
      corridorTitle: 'Obsidian Glass Tunnel',
      tubeProfile: 'Vitrified lava-tube corridor cut through black volcanic plains',
      stationPrefix: 'Obsidian',
    }),
    'redwood-calderas-v1': Object.freeze({
      generator: 'redwood-calderas-v1',
      corridorTitle: 'Redwood Caldera Spine',
      tubeProfile: 'Deep-rooted volcanic rim bore threading mist-filled giant-timber basins',
      stationPrefix: 'Redwood',
    }),
    'oneill-banded-v1': Object.freeze({
      generator: 'oneill-banded-v1',
      corridorTitle: 'Banded Cylinder Spine',
      tubeProfile: '3L+3W Land-Strip hubs linked by pressure-shielded glass-bay crossings',
      stationPrefix: 'Land-Strip',
    }),
    'oneill-habitat-v1': Object.freeze({
      generator: 'oneill-habitat-v1',
      corridorTitle: 'Cylinder Axial Trunk',
      tubeProfile: 'Full-hull spinward loop with low-g endcap axial ascents',
      stationPrefix: 'Axial',
    }),
    'topopolis-v1': Object.freeze({
      generator: 'topopolis-v1',
      corridorTitle: 'Cylinder Axial Trunk',
      tubeProfile: 'Full-hull spinward loop with low-g endcap axial ascents',
      stationPrefix: 'Axial',
    }),
    'ring-v1': Object.freeze({
      generator: 'ring-v1',
      corridorTitle: 'Foundation Under-Floor Trunk',
      tubeProfile: 'High-speed sub-floor maglev & anti-spinward rim-wall express',
      stationPrefix: 'Arc',
    }),
    'salt-flats-v1': Object.freeze({
      generator: 'salt-flats-v1',
      corridorTitle: 'Playa Brine Conduit',
      tubeProfile: 'Laser-level sub-crustal speedway beneath crystalline evaporite pans',
      stationPrefix: 'Playa',
    }),
    'sea-stacks-v1': Object.freeze({
      generator: 'sea-stacks-v1',
      corridorTitle: 'Sea-Stack Causeway',
      tubeProfile: 'Wave-baffled coastal sub-floor tube linking sheer basalt headlands',
      stationPrefix: 'Headland',
    }),
    'terraced-garden-v1': Object.freeze({
      generator: 'terraced-garden-v1',
      corridorTitle: 'Terrace Weir Conduit',
      tubeProfile: 'Stepped irrigation-vault line rising along cultivated contour benches',
      stationPrefix: 'Terrace',
    }),
    'volcanic-caldera-v1': Object.freeze({
      generator: 'volcanic-caldera-v1',
      corridorTitle: 'Caldera Thermal Shieldway',
      tubeProfile: 'Heat-jacketed basalt tube spanning dormant magma-chamber rims',
      stationPrefix: 'Caldera',
    }),
  });

/** Frozen list of all curated transit flavor generator keys (`26` live worldgen generators). */
export const TRANSIT_FLAVOR_GENERATORS: readonly string[] = Object.freeze(
  Object.keys(TRANSIT_GENERATOR_FLAVORS),
);

/** Prototype-key-safe check for whether `id` has a curated transit corridor flavor (`26/26` live generators). */
export function hasCuratedTransitGenerator(id: string | null | undefined): boolean {
  if (typeof id !== 'string') return false;
  const trimmed = id.trim();
  if (trimmed.length === 0) return false;
  return (
    Object.hasOwn(TRANSIT_GENERATOR_FLAVORS, trimmed) ||
    Object.hasOwn(TRANSIT_GENERATOR_FLAVORS, trimmed.toLowerCase())
  );
}

function titleCaseWord(word: string): string {
  if (!word) return '';
  return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
}

function humanizeGeneratorSlug(slug: string): string {
  const cleaned = slug
    .trim()
    .replace(/-v\d+$/i, '')
    .split(/[^a-zA-Z0-9]+/)
    .filter((part) => part.length > 0);
  if (cleaned.length === 0) return 'Ring Sector';
  return cleaned.map(titleCaseWord).join(' ');
}

/**
 * Resolves curated transit corridor flavor for all 26 live `@arcward/worldgen` generators
 * (prototype-key-safe and case-insensitive), with a deterministic fallback for future `27+` slugs.
 */
export function resolveWebTransitGeneratorFlavor(
  spec: Pick<RingSpec, 'generator'> | null | undefined,
): WebTransitGeneratorFlavor {
  const raw =
    typeof spec?.generator === 'string' && spec.generator.trim().length > 0
      ? spec.generator.trim()
      : 'ring-v1';
  if (Object.hasOwn(TRANSIT_GENERATOR_FLAVORS, raw)) {
    return TRANSIT_GENERATOR_FLAVORS[raw] as WebTransitGeneratorFlavor;
  }
  const lower = raw.toLowerCase();
  if (Object.hasOwn(TRANSIT_GENERATOR_FLAVORS, lower)) {
    return TRANSIT_GENERATOR_FLAVORS[lower] as WebTransitGeneratorFlavor;
  }
  const label = humanizeGeneratorSlug(raw);
  return {
    generator: raw,
    corridorTitle: `${label} Corridor`,
    tubeProfile: 'Pressure-sealed under-floor maglev & rim-wall express trunk',
    stationPrefix: label.split(' ')[0] ?? 'Arc',
  };
}

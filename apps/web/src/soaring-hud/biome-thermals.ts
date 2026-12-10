// Curated M2/M6 Soaring & Thermal Context covering all 26 live built-in
// `@arcward/worldgen` generators (including `bioluminescent-fjords-v1` &
// `redwood-calderas-v1`) plus deterministic fallback for future `27+` slugs (#5304).
import type { RingSpec } from '@arcward/core';

export type SoaringThermalRegimeClass = 'strong' | 'ridge' | 'wave' | 'marine' | 'orbital';

export interface SoaringBiomeThermalContext {
  readonly generator: string;
  readonly biomeName: string;
  readonly thermalClass: SoaringThermalRegimeClass;
  readonly liftBiasLabel: string;
  readonly ridgeTip: string;
}

/** Curated soaring & thermal lift profiles across all 26 built-in worldgen generators. */
export const SOARING_BIOME_THERMALS: Readonly<Record<string, SoaringBiomeThermalContext>> =
  Object.freeze({
    'alpine-fjord-v1': Object.freeze({
      generator: 'alpine-fjord-v1',
      biomeName: 'Alpine Fjord',
      thermalClass: 'wave',
      liftBiasLabel: 'Fjord Lee-Wave · +3.4 m/s',
      ridgeTip: 'Work sunlit granite headwalls for laminar lee-wave climbs above glacier troughs.',
    }),
    'archipelago-v1': Object.freeze({
      generator: 'archipelago-v1',
      biomeName: 'Volcanic Archipelago',
      thermalClass: 'marine',
      liftBiasLabel: 'Island Convergence · +2.4 m/s',
      ridgeTip:
        'Hop leeward volcanic cones where sea-breeze convergence builds crisp cumulus streets.',
    }),
    'badlands-hoodoos-v1': Object.freeze({
      generator: 'badlands-hoodoos-v1',
      biomeName: 'Badlands Hoodoos',
      thermalClass: 'strong',
      liftBiasLabel: 'Dry Redrock Cores · +4.6 m/s',
      ridgeTip: 'Tight sunlit hoodoo towers trigger punchy narrow thermals up to cloudbase.',
    }),
    'basalt-columns-v1': Object.freeze({
      generator: 'basalt-columns-v1',
      biomeName: 'Basalt Columns',
      thermalClass: 'ridge',
      liftBiasLabel: 'Dark Basalt Ridge · +3.2 m/s',
      ridgeTip: 'Black columnar cliffs radiate steady midday lift along coastal windward shelves.',
    }),
    'bioluminescent-fjords-v1': Object.freeze({
      generator: 'bioluminescent-fjords-v1',
      biomeName: 'Bioluminescent Fjords',
      thermalClass: 'wave',
      liftBiasLabel: 'Luminous Fjord Wave · +2.8 m/s',
      ridgeTip: 'Glide smooth katabatic air off snow-dusted cirques above glowing tidal channels.',
    }),
    'braided-delta-v1': Object.freeze({
      generator: 'braided-delta-v1',
      biomeName: 'Braided Delta',
      thermalClass: 'marine',
      liftBiasLabel: 'Gravel-Bar Bubbles · +1.9 m/s',
      ridgeTip:
        'Center dry sunlit gravel bars between cool river braids to sustain low-altitude glides.',
    }),
    'canyon-rift-v1': Object.freeze({
      generator: 'canyon-rift-v1',
      biomeName: 'Canyon Rift',
      thermalClass: 'ridge',
      liftBiasLabel: 'Rift-Wall Updraft · +4.1 m/s',
      ridgeTip: 'Track sun-baked canyon walls for uninterrupted ridge-lift highways.',
    }),
    'cloud-forest-v1': Object.freeze({
      generator: 'cloud-forest-v1',
      biomeName: 'Cloud Forest',
      thermalClass: 'ridge',
      liftBiasLabel: 'Tepui Mist Lift · +2.9 m/s',
      ridgeTip: 'Ride moist orographic upslope flows curling over highland plateau rims.',
    }),
    'coral-atoll-v1': Object.freeze({
      generator: 'coral-atoll-v1',
      biomeName: 'Coral Atoll',
      thermalClass: 'marine',
      liftBiasLabel: 'Lagoon Sea-Breeze · +1.8 m/s',
      ridgeTip: 'Link bright coral cays and cumulus wisps for gentle marine cross-country hops.',
    }),
    'desert-dunes-v1': Object.freeze({
      generator: 'desert-dunes-v1',
      biomeName: 'Desert Dunes',
      thermalClass: 'strong',
      liftBiasLabel: 'Erg Blue Thermals · +5.0 m/s',
      ridgeTip: 'Wide blue thermals over sunlit slip-faces sustain rapid cross-country speed runs.',
    }),
    'fist-of-god-v1': Object.freeze({
      generator: 'fist-of-god-v1',
      biomeName: 'Fist of God Spire',
      thermalClass: 'wave',
      liftBiasLabel: 'Spire Mountain Wave · +5.4 m/s',
      ridgeTip: 'Spiral the monumental central massif for high-altitude stratospheric wave lift.',
    }),
    'glacial-icecap-v1': Object.freeze({
      generator: 'glacial-icecap-v1',
      biomeName: 'Glacial Icecap',
      thermalClass: 'wave',
      liftBiasLabel: 'Katabatic Wave · +2.6 m/s',
      ridgeTip: 'Use windward nunatak ridges where cold downslope flows rebound into wave bars.',
    }),
    'glacial-lagoons-v1': Object.freeze({
      generator: 'glacial-lagoons-v1',
      biomeName: 'Glacial Lagoons',
      thermalClass: 'marine',
      liftBiasLabel: 'Moraine Shear Lift · +2.2 m/s',
      ridgeTip: 'Follow dark moraine ridges bordering turquoise meltwater bays for clean climbs.',
    }),
    'karst-towers-v1': Object.freeze({
      generator: 'karst-towers-v1',
      biomeName: 'Karst Towers',
      thermalClass: 'ridge',
      liftBiasLabel: 'Pinnacle Chimney · +3.6 m/s',
      ridgeTip: 'Sunlit limestone spires focus tight thermal chimneys between mist-veiled valleys.',
    }),
    'limestone-cenotes-v1': Object.freeze({
      generator: 'limestone-cenotes-v1',
      biomeName: 'Limestone Cenotes',
      thermalClass: 'ridge',
      liftBiasLabel: 'Karst Rim Lift · +2.5 m/s',
      ridgeTip:
        'Skim warm limestone flats around cool flooded sinkholes to stay above sink pockets.',
    }),
    'mangrove-deltas-v1': Object.freeze({
      generator: 'mangrove-deltas-v1',
      biomeName: 'Mangrove Deltas',
      thermalClass: 'marine',
      liftBiasLabel: 'Estuary Breeze · +1.7 m/s',
      ridgeTip: 'Follow bright sandbanks and warm canopy edges across humid tidal channels.',
    }),
    'mesa-buttes-v1': Object.freeze({
      generator: 'mesa-buttes-v1',
      biomeName: 'Mesa Buttes',
      thermalClass: 'strong',
      liftBiasLabel: 'Tableland Street · +4.4 m/s',
      ridgeTip: 'Link flat plateau escarpments for textbook ridge-to-thermal transitions.',
    }),
    'obsidian-steppes-v1': Object.freeze({
      generator: 'obsidian-steppes-v1',
      biomeName: 'Obsidian Steppes',
      thermalClass: 'strong',
      liftBiasLabel: 'Black-Glass Superthermal · +5.2 m/s',
      ridgeTip:
        'Dark volcanic flats generate intense midday cores; expect crisp turbulence at entry.',
    }),
    'oneill-banded-v1': Object.freeze({
      generator: 'oneill-banded-v1',
      biomeName: "O'Neill Banded Cylinder",
      thermalClass: 'orbital',
      liftBiasLabel: '3L+3W Low-G Axis · 0.85 R Cap',
      ridgeTip:
        'Climb above Land Strips for low-g L/D boost; avoid landing over recessed glass bays.',
    }),
    'oneill-habitat-v1': Object.freeze({
      generator: 'oneill-habitat-v1',
      biomeName: "O'Neill Habitat Cylinder",
      thermalClass: 'orbital',
      liftBiasLabel: 'Full-Hull Axial Boost · 0.85 R Cap',
      ridgeTip:
        'Gentle axial updrafts carry sailplanes toward low-gravity high-L/D cruise corridors.',
    }),
    'topopolis-v1': Object.freeze({
      generator: 'topopolis-v1',
      biomeName: 'Topopolis Cylinder',
      thermalClass: 'orbital',
      liftBiasLabel: 'Full-Hull Axial Boost · 0.85 R Cap',
      ridgeTip:
        'Gentle axial updrafts carry sailplanes toward low-gravity high-L/D cruise corridors.',
    }),
    'redwood-calderas-v1': Object.freeze({
      generator: 'redwood-calderas-v1',
      biomeName: 'Redwood Calderas',
      thermalClass: 'ridge',
      liftBiasLabel: 'Caldera Rim Lift · +3.1 m/s',
      ridgeTip:
        'Work sunlit crater amphitheaters and warm spring plumes above giant-timber basins.',
    }),
    'ring-v1': Object.freeze({
      generator: 'ring-v1',
      biomeName: 'Arcward Ringworld',
      thermalClass: 'ridge',
      liftBiasLabel: 'Ring Thermal Street · +3.0 m/s',
      ridgeTip: 'Center sunlit slopes and cloud streets; climb toward the high-altitude rim arch.',
    }),
    'salt-flats-v1': Object.freeze({
      generator: 'salt-flats-v1',
      biomeName: 'Salt Flats',
      thermalClass: 'strong',
      liftBiasLabel: 'Playa Dust-Devil · +3.8 m/s',
      ridgeTip: 'Track subtle dark crust boundaries where broad, smooth playa thermals release.',
    }),
    'sea-stacks-v1': Object.freeze({
      generator: 'sea-stacks-v1',
      biomeName: 'Sea Stacks',
      thermalClass: 'marine',
      liftBiasLabel: 'Headland Dynamic Soar · +3.5 m/s',
      ridgeTip: 'Carve brisk ocean winds along sheer sea-stack cliffs for relentless dynamic lift.',
    }),
    'terraced-garden-v1': Object.freeze({
      generator: 'terraced-garden-v1',
      biomeName: 'Terraced Garden',
      thermalClass: 'ridge',
      liftBiasLabel: 'Terrace Slope Lift · +2.6 m/s',
      ridgeTip: 'Sun-warmed stone retaining walls create gentle, predictable stepped updrafts.',
    }),
    'volcanic-caldera-v1': Object.freeze({
      generator: 'volcanic-caldera-v1',
      biomeName: 'Volcanic Caldera',
      thermalClass: 'strong',
      liftBiasLabel: 'Geothermal Plume · +5.6 m/s',
      ridgeTip:
        'Strong fumarole and crater-rim plumes rocket gliders straight to high cloud decks.',
    }),
  });

/** Frozen list of all curated soaring thermal generator keys (`26` built-in generators). */
export const SOARING_BIOME_GENERATORS: readonly string[] = Object.freeze(
  Object.keys(SOARING_BIOME_THERMALS),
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

/** Returns `true` iff `slug` matches one of the 26 curated soaring biome generator keys (own-property & case-insensitive). */
export function hasCuratedSoaringBiomeGenerator(slug: unknown): boolean {
  if (typeof slug !== 'string') return false;
  const key = slug.trim().toLowerCase();
  return key.length > 0 && Object.hasOwn(SOARING_BIOME_THERMALS, key);
}

/**
 * Resolves curated soaring & thermal context for all 26 live `@arcward/worldgen` generators
 * plus deterministic fallback for future `27+` generator slugs.
 */
export function resolveSoaringBiomeThermalContext(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator'> | null | undefined,
): SoaringBiomeThermalContext {
  const safeSpec = spec && typeof spec === 'object' && !Array.isArray(spec) ? spec : undefined;
  const explicit = typeof safeSpec?.generator === 'string' ? safeSpec.generator.trim() : '';
  const raw =
    explicit.length > 0
      ? explicit.toLowerCase()
      : safeSpec?.ends === 'caps'
        ? typeof safeSpec.bands === 'number' &&
          Number.isFinite(safeSpec.bands) &&
          safeSpec.bands >= 2
          ? 'oneill-banded-v1'
          : 'oneill-habitat-v1'
        : 'ring-v1';
  if (Object.hasOwn(SOARING_BIOME_THERMALS, raw)) {
    const exact = SOARING_BIOME_THERMALS[raw];
    if (exact) return exact;
  }
  const biomeName = humanizeGeneratorSlug(raw);
  return {
    generator: raw,
    biomeName,
    thermalClass: 'ridge',
    liftBiasLabel: `${biomeName} Ridge · +2.8 m/s`,
    ridgeTip: `Work sunlit slopes and cumulus streets across ${biomeName} terrain.`,
  };
}

// M3/M4/M6 Transit: curated per-generator under-floor transit corridor profiles across all 26
// built-in pluggable world generators (with deterministic fallback for future 27+ slugs).
// Pure TypeScript — zero banned `Math.*`, zero changes to canonical `'ring-v1'` lattice or
// route golden fingerprints.
import type { RingSpec } from '@arcward/core';
import { hasByLineage, lineageValues, resolveByLineage } from '../generators/lineage.ts';
import { resolveTransitOptionBBandPairs } from './option-b.ts';
import type { TransitStationKind } from './types.ts';

/** Architectural guideway tier characterizing a generator's regional transit line. */
export type TransitNetworkTier =
  | 'maglev-tube'
  | 'viaduct-arch'
  | 'sub-aquatic-tube'
  | 'canyon-cableway'
  | 'cryo-tunnel'
  | 'cylinder-spine';

/** Curated regional transit corridor metadata for a pluggable world generator. */
export interface GeneratorTransitProfile {
  readonly generatorId: string;
  readonly networkTier: TransitNetworkTier;
  readonly preferredStationKind: TransitStationKind;
  /** Nominal regional maglev cruise speed in km/h (display & route metadata only). */
  readonly nominalCruiseKph: number;
  readonly corridorName: string;
  readonly advisoryNote: string;
}

const NEUTRAL_TRANSIT_PROFILE: GeneratorTransitProfile = Object.freeze({
  generatorId: 'ring-v1',
  networkTier: 'maglev-tube',
  preferredStationKind: 'surface-hub',
  nominalCruiseKph: 720,
  corridorName: 'Canonical Foundation Maglev Lattice',
  advisoryNote:
    'Dual-track under-floor foundation tubes linking continental surface hubs and rim-wall terminals.',
});

const GENERATOR_TRANSIT_PROFILES: Readonly<Record<string, GeneratorTransitProfile>> = Object.freeze(
  {
    'ring-v1': NEUTRAL_TRANSIT_PROFILE,
    'bioluminescent-fjords-v1': Object.freeze({
      generatorId: 'bioluminescent-fjords-v1',
      networkTier: 'sub-aquatic-tube',
      preferredStationKind: 'surface-hub',
      nominalCruiseKph: 640,
      corridorName: 'Phosphor-Fjord Submerged Causeway',
      advisoryNote:
        'Pressure-sealed bedrock tubes diving beneath deep glacial fjord inlets to link hanging coastal benches.',
    }),
    'redwood-calderas-v1': Object.freeze({
      generatorId: 'redwood-calderas-v1',
      networkTier: 'viaduct-arch',
      preferredStationKind: 'surface-hub',
      nominalCruiseKph: 580,
      corridorName: 'Caldera Rim-Terrace Viaduct',
      advisoryNote:
        'Quiet magnetic-arch spans hugging ancient crater rims above sheltered mist-basin groves and thermal lakes.',
    }),
    'alpine-fjord-v1': Object.freeze({
      generatorId: 'alpine-fjord-v1',
      networkTier: 'cryo-tunnel',
      preferredStationKind: 'surface-hub',
      nominalCruiseKph: 620,
      corridorName: 'Cirque-Granite Bore Line',
      advisoryNote:
        'Avalanche-shielded granite bores threading high alpine ridges and steep fjord shoulders.',
    }),
    'archipelago-v1': Object.freeze({
      generatorId: 'archipelago-v1',
      networkTier: 'sub-aquatic-tube',
      preferredStationKind: 'surface-hub',
      nominalCruiseKph: 760,
      corridorName: 'Strait-Crossing Reef Tunnel',
      advisoryNote:
        'Sub-seabed foundation corridors bridging volcanic island chains across wide ringwide channels.',
    }),
    'badlands-hoodoos-v1': Object.freeze({
      generatorId: 'badlands-hoodoos-v1',
      networkTier: 'canyon-cableway',
      preferredStationKind: 'surface-hub',
      nominalCruiseKph: 600,
      corridorName: 'Red-Spire Wash Viaduct',
      advisoryNote:
        'Elevated dust-sealed viaducts and bedrock vaults clearing flash-flood badlands gullies.',
    }),
    'basalt-columns-v1': Object.freeze({
      generatorId: 'basalt-columns-v1',
      networkTier: 'viaduct-arch',
      preferredStationKind: 'surface-hub',
      nominalCruiseKph: 660,
      corridorName: 'Basalt-Colonnade Coastal Line',
      advisoryNote: 'Storm-armored basalt causeways anchored into hexagonal sea-cliff foundations.',
    }),
    'braided-delta-v1': Object.freeze({
      generatorId: 'braided-delta-v1',
      networkTier: 'viaduct-arch',
      preferredStationKind: 'surface-hub',
      nominalCruiseKph: 680,
      corridorName: 'Alluvial Floodplain Span',
      advisoryNote:
        'Low-vibration pier viaducts gliding across shifting braided river channels and sandbars.',
    }),
    'canyon-rift-v1': Object.freeze({
      generatorId: 'canyon-rift-v1',
      networkTier: 'canyon-cableway',
      preferredStationKind: 'buried-undercroft',
      nominalCruiseKph: 640,
      corridorName: 'Rift-Wall Suspension Corridor',
      advisoryNote:
        'Deep fault-anchored cross-canyon spans linking rimrock hubs with subterranean rift vaults.',
    }),
    'cloud-forest-v1': Object.freeze({
      generatorId: 'cloud-forest-v1',
      networkTier: 'viaduct-arch',
      preferredStationKind: 'surface-hub',
      nominalCruiseKph: 540,
      corridorName: 'Tepui Skybridge Transitway',
      advisoryNote:
        'Mist-clearing high-plateau arches stepping between cloud-forest summits without disturbing canopy floors.',
    }),
    'coral-atoll-v1': Object.freeze({
      generatorId: 'coral-atoll-v1',
      networkTier: 'sub-aquatic-tube',
      preferredStationKind: 'surface-hub',
      nominalCruiseKph: 700,
      corridorName: 'Lagoon-Ring Sub-Reef Tube',
      advisoryNote:
        'Silent under-lagoon tubes preserving fragile shallow-water coral rings and tidal passes.',
    }),
    'desert-dunes-v1': Object.freeze({
      generatorId: 'desert-dunes-v1',
      networkTier: 'maglev-tube',
      preferredStationKind: 'buried-undercroft',
      nominalCruiseKph: 840,
      corridorName: 'Erg-Sea Sub-Sand Express',
      advisoryNote:
        'Deep sand-shielded express conduits delivering high-speed transit beneath migrating erg dunes.',
    }),
    'fist-of-god-v1': Object.freeze({
      generatorId: 'fist-of-god-v1',
      networkTier: 'maglev-tube',
      preferredStationKind: 'rim-terminal',
      nominalCruiseKph: 780,
      corridorName: 'Impact-Ring Perimeter Bypass',
      advisoryNote:
        'Heavily reinforced foundation bypass loops skirting the central impact spire toward rim terminals.',
    }),
    'glacial-icecap-v1': Object.freeze({
      generatorId: 'glacial-icecap-v1',
      networkTier: 'cryo-tunnel',
      preferredStationKind: 'buried-undercroft',
      nominalCruiseKph: 740,
      corridorName: 'Sub-Glacial Heated Tube',
      advisoryNote:
        'Thermally jacketed under-ice maglev tunnels insulated from katabatic surface gales.',
    }),
    'glacial-lagoons-v1': Object.freeze({
      generatorId: 'glacial-lagoons-v1',
      networkTier: 'cryo-tunnel',
      preferredStationKind: 'surface-hub',
      nominalCruiseKph: 660,
      corridorName: 'Moraine Coast Cryo-Line',
      advisoryNote:
        'Ice-hardened shoreline portals and sub-bay tubes avoiding active calving lagoon faces.',
    }),
    'karst-towers-v1': Object.freeze({
      generatorId: 'karst-towers-v1',
      networkTier: 'canyon-cableway',
      preferredStationKind: 'surface-hub',
      nominalCruiseKph: 560,
      corridorName: 'Karst-Pinnacle Valley Line',
      advisoryNote:
        'Precision limestone tunnels threading towering karst spires and river-basin surface hubs.',
    }),
    'limestone-cenotes-v1': Object.freeze({
      generatorId: 'limestone-cenotes-v1',
      networkTier: 'sub-aquatic-tube',
      preferredStationKind: 'buried-undercroft',
      nominalCruiseKph: 620,
      corridorName: 'Karst-Aquifer Gallery Line',
      advisoryNote:
        'Watertight limestone conduits routed around phreatic cenote shafts and flooded sinkholes.',
    }),
    'mangrove-deltas-v1': Object.freeze({
      generatorId: 'mangrove-deltas-v1',
      networkTier: 'viaduct-arch',
      preferredStationKind: 'surface-hub',
      nominalCruiseKph: 580,
      corridorName: 'Estuary Stilt-Arch Line',
      advisoryNote:
        'Corrosion-resistant tidal viaducts stepping cleanly above dense brackish mangrove root networks.',
    }),
    'mesa-buttes-v1': Object.freeze({
      generatorId: 'mesa-buttes-v1',
      networkTier: 'canyon-cableway',
      preferredStationKind: 'surface-hub',
      nominalCruiseKph: 700,
      corridorName: 'Tableland Mesa Causeway',
      advisoryNote:
        'Long-span rimrock viaducts linking flat-topped butte platforms across dry basin floors.',
    }),
    'obsidian-steppes-v1': Object.freeze({
      generatorId: 'obsidian-steppes-v1',
      networkTier: 'maglev-tube',
      preferredStationKind: 'surface-hub',
      nominalCruiseKph: 800,
      corridorName: 'Basalt-Steppe High-Speed Trunk',
      advisoryNote:
        'Rigid volcanic-glass bedrock tracks supporting uninterrupted high-velocity steppe runs.',
    }),
    'oneill-banded-v1': Object.freeze({
      generatorId: 'oneill-banded-v1',
      networkTier: 'cylinder-spine',
      preferredStationKind: 'surface-hub',
      nominalCruiseKph: 480,
      corridorName: 'Three-Strip Land-Spine Loop',
      advisoryNote:
        'Hull-integrated axial & circumferential loops strictly anchored under solid Option B Land Strips.',
    }),
    'oneill-habitat-v1': Object.freeze({
      generatorId: 'oneill-habitat-v1',
      networkTier: 'cylinder-spine',
      preferredStationKind: 'surface-hub',
      nominalCruiseKph: 520,
      corridorName: 'Closed-Cylinder Hull Ring',
      advisoryNote:
        'Continuous under-hull maglev loops linking interior valleys with end-cap axial docks.',
    }),
    'topopolis-v1': Object.freeze({
      generatorId: 'topopolis-v1',
      networkTier: 'cylinder-spine',
      preferredStationKind: 'surface-hub',
      nominalCruiseKph: 980,
      corridorName: 'Sub-Hull Helical Vacuum Maglev',
      advisoryNote:
        'Dual-depth (-22 m local, -48 m express) helical vacuum corridors and stay elevators linking river segments and Spin-Transfer docks.',
    }),
    'salt-flats-v1': Object.freeze({
      generatorId: 'salt-flats-v1',
      networkTier: 'maglev-tube',
      preferredStationKind: 'surface-hub',
      nominalCruiseKph: 920,
      corridorName: 'Salar Linear Maglev Runway',
      advisoryNote:
        'Laser-level evaporite expressway achieving peak ringwide linear cruise speeds across flat salt pans.',
    }),
    'sea-stacks-v1': Object.freeze({
      generatorId: 'sea-stacks-v1',
      networkTier: 'sub-aquatic-tube',
      preferredStationKind: 'surface-hub',
      nominalCruiseKph: 640,
      corridorName: 'Headland Surge-Cliff Tube',
      advisoryNote:
        'Deep bedrock tubes passing safely under storm-swept coastal stacks and surf-carved headlands.',
    }),
    'terraced-garden-v1': Object.freeze({
      generatorId: 'terraced-garden-v1',
      networkTier: 'viaduct-arch',
      preferredStationKind: 'surface-hub',
      nominalCruiseKph: 540,
      corridorName: 'Terrace-Step Scenic Line',
      advisoryNote:
        'Low-noise contour-following arches gliding gracefully along irrigated agricultural terraces.',
    }),
    'volcanic-caldera-v1': Object.freeze({
      generatorId: 'volcanic-caldera-v1',
      networkTier: 'maglev-tube',
      preferredStationKind: 'buried-undercroft',
      nominalCruiseKph: 680,
      corridorName: 'Thermal-Shielded Caldera Ring',
      advisoryNote:
        'Heat-baffled basalt tunnels skirting active sulfur highlands and geothermal vent fields.',
    }),
  },
);

const TRANSIT_PROFILE_LIST: readonly GeneratorTransitProfile[] = Object.freeze(
  lineageValues(GENERATOR_TRANSIT_PROFILES, 'generatorId').sort((a, b) =>
    a.generatorId < b.generatorId ? -1 : a.generatorId > b.generatorId ? 1 : 0,
  ),
);

/**
 * Resolves the curated regional transit profile for any built-in or future world generator ID.
 * Returns strictly neutral canonical defaults for `'ring-v1'`, `undefined`, or future `27+` IDs.
 */
export function resolveGeneratorTransitProfile(generatorId?: string): GeneratorTransitProfile {
  if (typeof generatorId !== 'string') return NEUTRAL_TRANSIT_PROFILE;
  const trimmed = generatorId.trim();
  if (trimmed.length === 0) return NEUTRAL_TRANSIT_PROFILE;
  const lower = trimmed.toLowerCase();
  if (lower === 'ring-v1') return NEUTRAL_TRANSIT_PROFILE;
  const known = resolveByLineage(GENERATOR_TRANSIT_PROFILES, lower, 'generatorId');
  if (known) return known;
  return Object.freeze({
    ...NEUTRAL_TRANSIT_PROFILE,
    generatorId: trimmed,
  });
}

/**
 * Resolves the curated transit profile for a `RingSpec`, inferring `'oneill-banded-v1'` (Option B)
 * or `'oneill-habitat-v1'` (Option A) on omitted-`generator` closed cylinders while keeping open
 * `'ring-v1'` strictly neutral.
 */
export function resolveTransitProfileForSpec(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator'> | null | undefined,
): GeneratorTransitProfile {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return NEUTRAL_TRANSIT_PROFILE;
  const explicit = typeof spec.generator === 'string' ? spec.generator.trim() : '';
  if (explicit.length > 0) return resolveGeneratorTransitProfile(explicit);
  if (spec.ends !== 'caps') return NEUTRAL_TRANSIT_PROFILE;
  if (resolveTransitOptionBBandPairs(spec) > 0) {
    return resolveGeneratorTransitProfile('oneill-banded-v1');
  }
  return resolveGeneratorTransitProfile('oneill-habitat-v1');
}

/** Returns `true` when `generatorId` has an explicit curated transit profile entry (prototype-safe). */
export function hasCuratedTransitProfile(generatorId?: string): boolean {
  if (typeof generatorId !== 'string') return false;
  const lower = generatorId.trim().toLowerCase();
  return lower.length > 0 && hasByLineage(GENERATOR_TRANSIT_PROFILES, lower);
}

/** Lists all curated generator transit profiles in deterministic sorted ID order. */
export function listGeneratorTransitProfiles(): readonly GeneratorTransitProfile[] {
  return TRANSIT_PROFILE_LIST;
}

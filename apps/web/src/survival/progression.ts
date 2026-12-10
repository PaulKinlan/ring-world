// Pure M5 Opt-In Survival & Craft Progression engine (`?flags=survival`, Wave M5):
// - 20+-generator climate & biome harvest profiles (future-proof for 22+ generators)
// - O'Neill Option B even (6) & odd (3) strip awareness (glass strips refuse flora/dig/camps)
// - Deterministic 120 m wrap-safe cell foraging (flora), terrain gathering, and Builders' ruins salvaging
// - Crafted gear gameplay: Insulated Rim Cloak passive warmth, Resin Ember Torch field warmth,
//   Shelter Respawn Beacon camp deployment, and Transit Relay Repair Kit station restoration
// - 5 clear M5 progression milestones + persisted per-ring camp & relay storage.
import { absS, deltaPosS, floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import {
  countPackItem,
  getInventoryItemDef,
  grantPackItem,
  type InventoryPack,
  type InventoryRecipeStatus,
  removePackItem,
} from '@arcward/sim';

/** CustomEvent carrying live M5 progression, biome, camp & relay status. */
export const SURVIVAL_PROGRESSION_EVENT = 'arcward:survival-progression';
/** CustomEvent requesting a field action (`forage`, `gather`, `salvage`, `deploy-beacon`, `repair-relay`, `light-torch`). */
export const SURVIVAL_FIELD_ACTION_EVENT = 'arcward:survival-field-action';
/** Passive M5 modular shelter enclosure & hearth warmth event (`#3334`). */
export const SURVIVAL_BUILDING_ENCLOSURE_EVENT = 'arcward:building-enclosure';
/** Passive M3 seasonal ecology forcing event (`?flags=ecology`). */
export const SURVIVAL_ECOLOGY_EVENT = 'arcward:ecology';
/** Passive M2/M6 craft flight-envelope event (`#3410`). */
export const SURVIVAL_CRAFT_ENVELOPE_EVENT = 'arcward:craft-flight-envelope';
/** Collision-free shortcut (`Alt+Shift+B`) toggling the M5 Field Craft & Camp dialog. */
export const SURVIVAL_FIELD_TOGGLE_KEY = 'KeyB';

export type SurvivalCraftEnvelopeRegime =
  | 'surface-aero'
  | 'stratosphere-blend'
  | 'exosphere-rcs'
  | 'orbital-handoff'
  | 'oneill-axial-lowg';

export interface SurvivalBuildingEnclosureState {
  readonly active: boolean;
  readonly sheltered: boolean;
  readonly enclosure: number;
  readonly hearthWarmth: number;
  readonly hasBeacon: boolean;
  readonly material: string;
}

export type SurvivalEcologySeasonKind = 'orbital' | 'squares' | 'artificial' | 'none';

export type SurvivalEcologySeasonQuarter =
  | 'spring-bloom'
  | 'summer-peak'
  | 'autumn-drift'
  | 'winter-refuge';

export interface SurvivalEcologySeasonState {
  readonly seasonKind: SurvivalEcologySeasonKind;
  readonly seasonQuarter: SurvivalEcologySeasonQuarter | null;
  readonly seasonPhaseDeg: number | null;
  readonly tempDeltaC: number;
  readonly wetnessScale: number;
  readonly seasonLabel: string;
}

export interface SurvivalCraftEnvelopeState {
  readonly regime: SurvivalCraftEnvelopeRegime;
  readonly mounted: boolean;
  readonly shielded: boolean;
  readonly label: string;
}

export const SURVIVAL_PROGRESS_STORAGE_PREFIX = 'arcward.survival.progress.v1.';
/** Maximum serialized byte size parsed from storage to prevent main-thread JSON.parse stalls. */
export const MAX_SURVIVAL_STORAGE_BYTES = 262_144;
/** Maximum O'Neill Option B strip count (`12` land+window pairs = `24` strips). */
export const MAX_SURVIVAL_OPTION_B_STRIPS = 24;
export const SURVIVAL_HARVEST_CELL_M = 120;
export const SURVIVAL_RELAY_SECTOR_M = 2_000;
export const SURVIVAL_MAX_CAMPS = 12;
export const SURVIVAL_MAX_REPAIRED_RELAYS = 24;
export const SURVIVAL_MAX_DEPLETED_CELLS = 256;

const UTF8_ENCODER = typeof TextEncoder === 'function' ? new TextEncoder() : null;

/** True when a raw storage string exceeds `MAX_SURVIVAL_STORAGE_BYTES` before `JSON.parse`. */
export function exceedsSurvivalStorageLimit(raw: string): boolean {
  if (raw.length > MAX_SURVIVAL_STORAGE_BYTES) return true;
  if (UTF8_ENCODER && raw.length > Math.floor(MAX_SURVIVAL_STORAGE_BYTES / 3)) {
    return UTF8_ENCODER.encode(raw).byteLength > MAX_SURVIVAL_STORAGE_BYTES;
  }
  return false;
}

function ownProp(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

export type SurvivalFieldActionKind =
  | 'forage'
  | 'gather'
  | 'salvage'
  | 'deploy-beacon'
  | 'repair-relay'
  | 'light-torch';

export interface SurvivalFieldActionDetail {
  readonly action: SurvivalFieldActionKind;
  readonly label?: string;
}

export interface SurvivalBiomeProfile {
  readonly id: string;
  readonly label: string;
  readonly biomeHeatC: number;
  readonly floraPool: readonly string[];
  readonly terrainPool: readonly string[];
  readonly salvagePool: readonly string[];
  readonly climateHint: string;
}

export interface SurvivalCampBeacon {
  readonly id: string;
  readonly label: string;
  readonly pos: RingPos;
  readonly placedAt: number;
}

export interface SurvivalRepairedRelay {
  readonly sectorId: string;
  readonly label: string;
  readonly sAbsM: number;
  readonly uM: number;
  readonly repairedAt: number;
}

export interface SurvivalMilestone {
  readonly id: 'forager' | 'hand-crafter' | 'salvager' | 'homesteader' | 'relay-engineer';
  readonly label: string;
  readonly detail: string;
  readonly done: boolean;
}

export interface SurvivalProgressState {
  camps: SurvivalCampBeacon[];
  repairedRelays: SurvivalRepairedRelay[];
  depletedCells: string[];
  torchesLit: number;
}

export interface SurvivalProgressionSnapshot {
  readonly active: boolean;
  readonly visible: boolean;
  readonly ringKey: string;
  readonly biomeId: string;
  readonly biomeLabel: string;
  readonly biomeHeatC: number;
  readonly climateHint: string;
  readonly habitatLabel: string;
  readonly onOptionBWindow: boolean;
  readonly sheltered: boolean;
  readonly shelterDistanceM: number;
  readonly campCount: number;
  readonly activeCampLabel: string;
  readonly repairedRelayCount: number;
  readonly currentSectorId: string;
  readonly currentSectorRepaired: boolean;
  readonly hasInsulatedCloak: boolean;
  readonly torchCount: number;
  readonly beaconCount: number;
  readonly relayKitCount: number;
  readonly harvestedCount: number;
  readonly craftedCount: number;
  readonly salvagedCount: number;
  readonly milestones: readonly SurvivalMilestone[];
  readonly completedMilestones: number;
  readonly totalMilestones: number;
  readonly recipes: readonly InventoryRecipeStatus[];
  readonly notice: string;
  readonly buildingSheltered?: boolean;
  readonly hearthWarmth?: number;
  readonly seasonTempDeltaC?: number;
  readonly seasonLabel?: string;
  readonly craftEnvelopeRegime?: SurvivalCraftEnvelopeRegime;
  readonly craftEnvelopeShielded?: boolean;
}

export interface SurvivalFieldOutcome {
  readonly ok: boolean;
  readonly action: SurvivalFieldActionKind;
  readonly itemId?: string;
  readonly count?: number;
  readonly message: string;
}

const DEFAULT_BIOME: SurvivalBiomeProfile = {
  id: 'ring-v1',
  label: 'Classic Ringworld',
  biomeHeatC: 0,
  floraPool: ['reed-fibre', 'native-fruit', 'resin-wood', 'moss-kelp'],
  terrainPool: ['soil', 'clay', 'stone', 'sand'],
  salvagePool: ['builder-alloy', 'conduit-cell', 'resonator-shard'],
  climateHint: 'Temperate ring plains & river valleys',
};

const BIOME_PROFILES: Readonly<Record<string, SurvivalBiomeProfile>> = {
  'ring-v1': DEFAULT_BIOME,
  'oneill-habitat-v1': {
    id: 'oneill-habitat-v1',
    label: "O'Neill Cylinder",
    biomeHeatC: 1,
    floraPool: ['reed-fibre', 'native-fruit', 'resin-wood'],
    terrainPool: ['soil', 'clay', 'stone'],
    salvagePool: ['builder-alloy', 'conduit-cell', 'resonator-shard'],
    climateHint: 'Regulated pressurized habitat valley',
  },
  'topopolis-v1': {
    id: 'topopolis-v1',
    label: 'Topopolis',
    biomeHeatC: 1,
    floraPool: ['reed-fibre', 'native-fruit', 'resin-wood'],
    terrainPool: ['soil', 'clay', 'stone'],
    salvagePool: ['builder-alloy', 'conduit-cell', 'resonator-shard'],
    climateHint: 'Regulated pressurized habitat valley',
  },
  'oneill-banded-v1': {
    id: 'oneill-banded-v1',
    label: "O'Neill 3+3 Banded",
    biomeHeatC: 1,
    floraPool: ['reed-fibre', 'native-fruit', 'resin-wood', 'moss-kelp'],
    terrainPool: ['soil', 'clay', 'stone'],
    salvagePool: ['builder-alloy', 'conduit-cell', 'resonator-shard'],
    climateHint: 'Alternating sunlit land strips & glass windows',
  },
  'archipelago-v1': {
    id: 'archipelago-v1',
    label: 'Volcanic Archipelago',
    biomeHeatC: 5,
    floraPool: ['moss-kelp', 'native-fruit', 'reed-fibre', 'resin-wood'],
    terrainPool: ['sand', 'basalt', 'clay'],
    salvagePool: ['builder-alloy', 'resonator-shard', 'conduit-cell'],
    climateHint: 'Warm maritime islands & basalt shoals',
  },
  'canyon-rift-v1': {
    id: 'canyon-rift-v1',
    label: 'Grand Canyon Rift',
    biomeHeatC: 7,
    floraPool: ['reed-fibre', 'resin-wood', 'native-fruit'],
    terrainPool: ['stone', 'sand', 'clay'],
    salvagePool: ['builder-alloy', 'conduit-cell', 'resonator-shard'],
    climateHint: 'Warm sun-baked gorges & sandstone rims',
  },
  'alpine-fjord-v1': {
    id: 'alpine-fjord-v1',
    label: 'Alpine Fjord',
    biomeHeatC: -6,
    floraPool: ['resin-wood', 'moss-kelp', 'reed-fibre'],
    terrainPool: ['stone', 'basalt', 'clay'],
    salvagePool: ['builder-alloy', 'conduit-cell', 'resonator-shard'],
    climateHint: 'Crisp high-relief peaks & frigid inlets',
  },
  'terraced-garden-v1': {
    id: 'terraced-garden-v1',
    label: 'Terraced Garden',
    biomeHeatC: 3,
    floraPool: ['native-fruit', 'reed-fibre', 'resin-wood', 'moss-kelp'],
    terrainPool: ['soil', 'clay', 'stone'],
    salvagePool: ['resonator-shard', 'builder-alloy', 'conduit-cell'],
    climateHint: 'Fertile irrigated steps & orchard groves',
  },
  'volcanic-caldera-v1': {
    id: 'volcanic-caldera-v1',
    label: 'Volcanic Caldera',
    biomeHeatC: 15,
    floraPool: ['resin-wood', 'reed-fibre'],
    terrainPool: ['basalt', 'stone', 'sand'],
    salvagePool: ['conduit-cell', 'builder-alloy', 'resonator-shard'],
    climateHint: 'Geothermal basalt rim & cinder heat',
  },
  'coral-atoll-v1': {
    id: 'coral-atoll-v1',
    label: 'Coral Atoll',
    biomeHeatC: 6,
    floraPool: ['moss-kelp', 'native-fruit', 'reed-fibre'],
    terrainPool: ['sand', 'clay', 'stone'],
    salvagePool: ['resonator-shard', 'builder-alloy', 'conduit-cell'],
    climateHint: 'Warm turquoise lagoons & barrier sands',
  },
  'desert-dunes-v1': {
    id: 'desert-dunes-v1',
    label: 'Desert Dunes',
    biomeHeatC: 14,
    floraPool: ['reed-fibre', 'native-fruit'],
    terrainPool: ['sand', 'stone', 'clay'],
    salvagePool: ['builder-alloy', 'conduit-cell', 'resonator-shard'],
    climateHint: 'Arid ergs — conserve hydration & carry cloak for nights',
  },
  'glacial-icecap-v1': {
    id: 'glacial-icecap-v1',
    label: 'Glacial Icecap',
    biomeHeatC: -16,
    floraPool: ['moss-kelp', 'resin-wood'],
    terrainPool: ['stone', 'basalt', 'clay'],
    salvagePool: ['conduit-cell', 'builder-alloy', 'resonator-shard'],
    climateHint: 'Severe polar cold — craft Insulated Rim Cloak & Ember Torches',
  },
  'karst-towers-v1': {
    id: 'karst-towers-v1',
    label: 'Karst Towers',
    biomeHeatC: 2,
    floraPool: ['reed-fibre', 'resin-wood', 'native-fruit'],
    terrainPool: ['stone', 'clay', 'soil'],
    salvagePool: ['resonator-shard', 'builder-alloy', 'conduit-cell'],
    climateHint: 'Humid limestone spires & mossy valleys',
  },
  'braided-delta-v1': {
    id: 'braided-delta-v1',
    label: 'Braided Delta',
    biomeHeatC: 4,
    floraPool: ['reed-fibre', 'moss-kelp', 'native-fruit'],
    terrainPool: ['clay', 'sand', 'soil'],
    salvagePool: ['builder-alloy', 'resonator-shard', 'conduit-cell'],
    climateHint: 'Rich alluvial siltbars & freshwater channels',
  },
  'fist-of-god-v1': {
    id: 'fist-of-god-v1',
    label: 'Fist-of-God Spire',
    biomeHeatC: -4,
    floraPool: ['resin-wood', 'reed-fibre'],
    terrainPool: ['basalt', 'stone'],
    salvagePool: ['builder-alloy', 'conduit-cell', 'resonator-shard'],
    climateHint: 'High-altitude impact massif — thin air near summit',
  },
  'mesa-buttes-v1': {
    id: 'mesa-buttes-v1',
    label: 'Mesa Buttes',
    biomeHeatC: 9,
    floraPool: ['reed-fibre', 'resin-wood', 'native-fruit'],
    terrainPool: ['stone', 'sand', 'clay'],
    salvagePool: ['builder-alloy', 'conduit-cell', 'resonator-shard'],
    climateHint: 'Dry flat-topped sandstone plateaus',
  },
  'basalt-columns-v1': {
    id: 'basalt-columns-v1',
    label: 'Basalt Columns',
    biomeHeatC: -2,
    floraPool: ['moss-kelp', 'resin-wood', 'reed-fibre'],
    terrainPool: ['basalt', 'stone', 'clay'],
    salvagePool: ['conduit-cell', 'builder-alloy', 'resonator-shard'],
    climateHint: 'Cool volcanic headlands & hexagonal cliffs',
  },
  'salt-flats-v1': {
    id: 'salt-flats-v1',
    label: 'Salar Salt Flats',
    biomeHeatC: 12,
    floraPool: ['reed-fibre', 'moss-kelp'],
    terrainPool: ['sand', 'clay', 'stone'],
    salvagePool: ['resonator-shard', 'conduit-cell', 'builder-alloy'],
    climateHint: 'Sun-blasted evaporite crust — high daytime glare',
  },
  'cloud-forest-v1': {
    id: 'cloud-forest-v1',
    label: 'Tepui Cloud Forest',
    biomeHeatC: 2,
    floraPool: ['native-fruit', 'resin-wood', 'reed-fibre', 'moss-kelp'],
    terrainPool: ['soil', 'clay', 'stone'],
    salvagePool: ['resonator-shard', 'builder-alloy', 'conduit-cell'],
    climateHint: 'Mist-drenched emerald tablelands & abundant flora',
  },
  'badlands-hoodoos-v1': {
    id: 'badlands-hoodoos-v1',
    label: 'Painted Badlands & Hoodoos',
    biomeHeatC: 11,
    floraPool: ['reed-fibre', 'native-fruit'],
    terrainPool: ['clay', 'stone', 'sand'],
    salvagePool: ['builder-alloy', 'conduit-cell', 'resonator-shard'],
    climateHint: 'Hot banded ochre spires & dry arroyos',
  },
  'glacial-lagoons-v1': {
    id: 'glacial-lagoons-v1',
    label: 'Iceberg Glacial Lagoons',
    biomeHeatC: -11,
    floraPool: ['moss-kelp', 'resin-wood', 'reed-fibre'],
    terrainPool: ['stone', 'clay', 'basalt'],
    salvagePool: ['conduit-cell', 'builder-alloy', 'resonator-shard'],
    climateHint: 'Sub-zero calving lagoons — keep shelter beacons nearby',
  },
  'sea-stacks-v1': {
    id: 'sea-stacks-v1',
    label: 'Sea-Stack Headland Coast',
    biomeHeatC: 1,
    floraPool: ['moss-kelp', 'reed-fibre', 'resin-wood'],
    terrainPool: ['basalt', 'sand', 'stone'],
    salvagePool: ['builder-alloy', 'conduit-cell', 'resonator-shard'],
    climateHint: 'Brisk coastal headlands, spray bluffs & sheltered sand coves',
  },
  'limestone-cenotes-v1': {
    id: 'limestone-cenotes-v1',
    label: 'Turquoise Cenote Karst',
    biomeHeatC: 6,
    floraPool: ['native-fruit', 'moss-kelp', 'reed-fibre', 'resin-wood'],
    terrainPool: ['stone', 'clay', 'soil'],
    salvagePool: ['resonator-shard', 'builder-alloy', 'conduit-cell'],
    climateHint: 'Warm sunlit limestone sinkholes & abundant freshwater cenotes',
  },
  'mangrove-deltas-v1': {
    id: 'mangrove-deltas-v1',
    label: 'Tidal Mangrove Deltas',
    biomeHeatC: 7,
    floraPool: ['moss-kelp', 'reed-fibre', 'native-fruit', 'resin-wood'],
    terrainPool: ['clay', 'soil', 'sand'],
    salvagePool: ['builder-alloy', 'resonator-shard', 'conduit-cell'],
    climateHint: 'Humid estuarine delta channels & dense mangrove hummocks',
  },
  'obsidian-steppes-v1': {
    id: 'obsidian-steppes-v1',
    label: 'Obsidian Basalt Steppes',
    biomeHeatC: -3,
    floraPool: ['resin-wood', 'reed-fibre'],
    terrainPool: ['basalt', 'stone', 'clay'],
    salvagePool: ['conduit-cell', 'builder-alloy', 'resonator-shard'],
    climateHint: 'Windswept volcanic tablelands & cold tectonic rift lakes',
  },
  'bioluminescent-fjords-v1': {
    id: 'bioluminescent-fjords-v1',
    label: 'Bioluminescent Glacial Fjords',
    biomeHeatC: -4,
    floraPool: ['moss-kelp', 'resin-wood', 'reed-fibre'],
    terrainPool: ['basalt', 'stone', 'clay'],
    salvagePool: ['resonator-shard', 'conduit-cell', 'builder-alloy'],
    climateHint: 'Phosphorescent tidal fjords — watch cold spray along cliff ledges',
  },
  'redwood-calderas-v1': {
    id: 'redwood-calderas-v1',
    label: 'Redwood Mist Calderas',
    biomeHeatC: 4,
    floraPool: ['resin-wood', 'native-fruit', 'moss-kelp', 'reed-fibre'],
    terrainPool: ['soil', 'stone', 'basalt'],
    salvagePool: ['builder-alloy', 'resonator-shard', 'conduit-cell'],
    climateHint: 'Towering coastal redwoods & warm caldera springs — rich timber & forage',
  },
};

/** Returns all curated generator IDs mapped in survival biome profiles (`26/26` live parity). */
export function listSurvivalBiomeGeneratorIds(): readonly string[] {
  return Object.keys(BIOME_PROFILES);
}

const MAX_SURVIVAL_GENERATOR_LEN = 128;

function stripControlChars(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) continue;
    out += raw[i];
  }
  return out;
}

/** Prototype-key-safe check for whether a world generator ID has a curated survival biome profile. */
export function hasCuratedSurvivalBiomeProfile(id: string | null | undefined): boolean {
  if (typeof id !== 'string') return false;
  const clean = stripControlChars(id).trim().toLowerCase();
  return clean.length > 0 && Object.hasOwn(BIOME_PROFILES, clean);
}

/** Resolves human-readable fallback title for future 27+ world generators cleanly. */
function titleCaseGeneratorId(id: string): string {
  const clean = id
    .replace(/-v\d+$/i, '')
    .replace(/[-_]+/g, ' ')
    .trim();
  if (!clean) return DEFAULT_BIOME.label;
  return clean.replace(/\b[a-z]/g, (ch) => ch.toUpperCase());
}

/** Resolves biome climate & harvest pools for any built-in or future `@arcward/worldgen` generator. */
export function resolveSurvivalBiomeProfile(
  spec: RingSpec | null | undefined,
): SurvivalBiomeProfile {
  const safeSpec = spec && typeof spec === 'object' && !Array.isArray(spec) ? spec : null;
  const raw =
    typeof safeSpec?.generator === 'string'
      ? stripControlChars(safeSpec.generator)
          .trim()
          .slice(0, MAX_SURVIVAL_GENERATOR_LEN)
          .toLowerCase()
      : '';
  const id = raw || 'ring-v1';
  if (Object.hasOwn(BIOME_PROFILES, id)) {
    return BIOME_PROFILES[id] as SurvivalBiomeProfile;
  }
  return {
    ...DEFAULT_BIOME,
    id,
    label: titleCaseGeneratorId(id),
  };
}

/**
 * Normalizes O'Neill Option B strip count (even `bands: 6`, odd `bands: 3`, and defaulted
 * `generator: 'oneill-banded-v1'` with omitted `bands` -> `6` strips = 3L+3W).
 */
export function resolveSurvivalOptionBStripCount(spec: RingSpec | null | undefined): number {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec) || spec.ends !== 'caps') return 0;
  if (typeof spec.bands === 'number' && Number.isFinite(spec.bands)) {
    const raw = Math.floor(spec.bands);
    if (raw < 2) return 0;
    const even = raw % 2 === 0 ? raw : raw * 2;
    return Math.min(MAX_SURVIVAL_OPTION_B_STRIPS, even);
  }
  const gen = typeof spec.generator === 'string' ? spec.generator.trim().toLowerCase() : '';
  return gen === 'oneill-banded-v1' ? 6 : 0;
}

/** Parses passive `arcward:building-enclosure` detail safely into hearth/shelter state. */
export function parseSurvivalBuildingEnclosure(
  raw: unknown,
): SurvivalBuildingEnclosureState | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const d = raw as Record<string, unknown>;
  const active = ownProp(d, 'active') !== false;
  if (!active) {
    return {
      active: false,
      sheltered: false,
      enclosure: 0,
      hearthWarmth: 0,
      hasBeacon: false,
      material: 'timber',
    };
  }
  const rawEnclosure = ownProp(d, 'enclosure');
  const rawSheltered = ownProp(d, 'sheltered');
  const rawHearthWarmth = ownProp(d, 'hearthWarmth');
  const rawHasBeacon = ownProp(d, 'hasBeacon');
  const rawMaterial = ownProp(d, 'material');
  const enclosure =
    typeof rawEnclosure === 'number' && Number.isFinite(rawEnclosure)
      ? Math.max(0, Math.min(1, rawEnclosure))
      : rawSheltered === true
        ? 1
        : 0;
  const hearthWarmth =
    typeof rawHearthWarmth === 'number' && Number.isFinite(rawHearthWarmth)
      ? Math.max(0, Math.min(1, rawHearthWarmth))
      : 0;
  const sheltered = rawSheltered === true || enclosure >= 0.5;
  const hasBeacon = rawHasBeacon === true;
  const material =
    typeof rawMaterial === 'string' && rawMaterial.trim()
      ? rawMaterial.trim().slice(0, 24)
      : 'timber';
  return { active: true, sheltered, enclosure, hearthWarmth, hasBeacon, material };
}

const ECOLOGY_QUARTER_LABELS: Record<SurvivalEcologySeasonQuarter, string> = {
  'spring-bloom': 'Spring Bloom',
  'summer-peak': 'Summer Peak',
  'autumn-drift': 'Autumn Drift',
  'winter-refuge': 'Winter Refuge',
};

const ECOLOGY_QUARTER_BY_INDEX: readonly SurvivalEcologySeasonQuarter[] = [
  'spring-bloom',
  'summer-peak',
  'autumn-drift',
  'winter-refuge',
];

function normalizeEcologySeasonQuarter(
  rawQuarter: unknown,
  phaseDeg: number | null,
): SurvivalEcologySeasonQuarter | null {
  if (typeof rawQuarter === 'string') {
    const q = rawQuarter.trim().toLowerCase();
    if (
      q === 'spring-bloom' ||
      q === 'summer-peak' ||
      q === 'autumn-drift' ||
      q === 'winter-refuge'
    ) {
      return q;
    }
    if (q === 'spring') return 'spring-bloom';
    if (q === 'summer') return 'summer-peak';
    if (q === 'autumn' || q === 'fall') return 'autumn-drift';
    if (q === 'winter') return 'winter-refuge';
  } else if (typeof rawQuarter === 'number' && Number.isFinite(rawQuarter)) {
    const idx = floorMod(Math.floor(rawQuarter), 4);
    return ECOLOGY_QUARTER_BY_INDEX[idx] ?? null;
  }
  if (phaseDeg !== null) {
    const idx = floorMod(Math.floor(phaseDeg / 90), 4);
    return ECOLOGY_QUARTER_BY_INDEX[idx] ?? null;
  }
  return null;
}

/**
 * Parses passive `arcward:ecology` detail aligned 1:1 with live `EcologyHudSnapshot`
 * (`seasonKind: 'orbital' | 'squares' | 'artificial'`, `seasonQuarter`, `seasonPhaseDeg`,
 * `tempDeltaC`, `wetnessScale`).
 */
export function parseSurvivalEcologyEvent(raw: unknown): SurvivalEcologySeasonState | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const d = raw as Record<string, unknown>;
  const rawSeasonKind = ownProp(d, 'seasonKind');
  const rawSeasonPhaseDeg = ownProp(d, 'seasonPhaseDeg');
  const rawSeasonQuarter = ownProp(d, 'seasonQuarter');
  const rawTempDeltaC = ownProp(d, 'tempDeltaC');
  const rawWetnessScale = ownProp(d, 'wetnessScale');
  const rawKind = typeof rawSeasonKind === 'string' ? rawSeasonKind.trim().toLowerCase() : '';
  const seasonKind: SurvivalEcologySeasonKind =
    rawKind === 'orbital' || rawKind === 'squares' || rawKind === 'artificial' ? rawKind : 'none';
  const seasonPhaseDeg =
    typeof rawSeasonPhaseDeg === 'number' && Number.isFinite(rawSeasonPhaseDeg)
      ? floorMod(rawSeasonPhaseDeg, 360)
      : null;
  const seasonQuarter = normalizeEcologySeasonQuarter(rawSeasonQuarter, seasonPhaseDeg);
  const tempDeltaC =
    typeof rawTempDeltaC === 'number' && Number.isFinite(rawTempDeltaC)
      ? Math.max(-25, Math.min(25, rawTempDeltaC))
      : 0;
  const wetnessScale =
    typeof rawWetnessScale === 'number' && Number.isFinite(rawWetnessScale)
      ? Math.max(0.25, Math.min(2.5, rawWetnessScale))
      : 1;
  const seasonLabel = seasonQuarter
    ? ECOLOGY_QUARTER_LABELS[seasonQuarter]
    : seasonKind === 'orbital'
      ? 'Orbital Season'
      : seasonKind === 'squares'
        ? 'Shadow-Square Season'
        : seasonKind === 'artificial'
          ? 'Artificial Season'
          : 'Equinox';
  return {
    seasonKind,
    seasonQuarter,
    seasonPhaseDeg,
    tempDeltaC,
    wetnessScale,
    seasonLabel,
  };
}

const VALID_CRAFT_REGIMES = new Set<SurvivalCraftEnvelopeRegime>([
  'surface-aero',
  'stratosphere-blend',
  'exosphere-rcs',
  'orbital-handoff',
  'oneill-axial-lowg',
]);

const CRAFT_REGIME_LABELS: Record<SurvivalCraftEnvelopeRegime, string> = {
  'surface-aero': 'Surface Aero',
  'stratosphere-blend': 'Aero/RCS Blend',
  'exosphere-rcs': 'RCS Exosphere',
  'orbital-handoff': 'Orbital Handoff',
  'oneill-axial-lowg': 'Axial Low-G',
};

/** Parses passive `arcward:craft-flight-envelope` detail aligned with all 5 live `#3410` regimes. */
export function parseSurvivalCraftEnvelope(raw: unknown): SurvivalCraftEnvelopeState | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const d = raw as Record<string, unknown>;
  const rawRegimeVal = ownProp(d, 'regime');
  const rawRegime = typeof rawRegimeVal === 'string' ? rawRegimeVal.trim().toLowerCase() : '';
  if (!VALID_CRAFT_REGIMES.has(rawRegime as SurvivalCraftEnvelopeRegime)) return null;
  const regime = rawRegime as SurvivalCraftEnvelopeRegime;
  const mounted = ownProp(d, 'mounted') !== false;
  const shielded = mounted && regime !== 'surface-aero';
  return {
    regime,
    mounted,
    shielded,
    label: CRAFT_REGIME_LABELS[regime],
  };
}

/** True when `sAbsM` falls over an O'Neill Option B transparent glass window strip. */
export function isSurvivalOnOptionBWindow(
  spec: RingSpec | null | undefined,
  sAbsM: number,
): boolean {
  const stripCount = resolveSurvivalOptionBStripCount(spec);
  if (stripCount < 2) return false;
  const circ =
    typeof spec?.circumferenceM === 'number' &&
    Number.isFinite(spec.circumferenceM) &&
    spec.circumferenceM > 0
      ? spec.circumferenceM
      : 0;
  if (circ <= 0 || !Number.isFinite(sAbsM)) return false;
  const frac = floorMod(sAbsM, circ) / circ;
  const idx = Math.floor(frac * stripCount) % stripCount;
  return idx % 2 === 1;
}

/** Formats concise habitat strip label for the M5 Field Craft header. */
export function formatSurvivalHabitatLabel(
  spec: RingSpec | null | undefined,
  sAbsM: number,
): string {
  if (spec?.ends !== 'caps') return 'Open Ring';
  const stripCount = resolveSurvivalOptionBStripCount(spec);
  if (stripCount < 2) return "O'Neill Solid";
  const pairs = Math.floor(stripCount / 2);
  return isSurvivalOnOptionBWindow(spec, sAbsM)
    ? `O'Neill ${pairs}+${pairs} · Glass Window`
    : `O'Neill ${pairs}+${pairs} · Land Strip`;
}

/** Safe wrapped along-ring coordinate in `[0, circumferenceM)` without `f64` overflow/precision collapse. */
export function resolveSafeAbsS(pos: RingPos, circumferenceM: number): number {
  if (!(circumferenceM > 0) || !Number.isFinite(circumferenceM)) return 0;
  const tiles = circumferenceM / TILE_BASE_M;
  if (tiles > 0 && Number.isFinite(tiles)) {
    const wrapped = floorMod(
      floorMod(pos.ts0, tiles) * TILE_BASE_M + floorMod(pos.s, circumferenceM),
      circumferenceM,
    );
    if (Number.isFinite(wrapped)) return wrapped;
  }
  const raw = absS(pos);
  if (Number.isFinite(raw)) return floorMod(raw, circumferenceM);
  return 0;
}

/** Overflow-safe signed shortest along-ring delta in `[-circumferenceM / 2, circumferenceM / 2)`. */
export function resolveSafeDeltaS(a: RingPos, b: RingPos, circumferenceM: number): number {
  if (!(circumferenceM > 0) || !Number.isFinite(circumferenceM)) return 0;
  if (Math.abs(a.ts0) < 1e11 && Math.abs(b.ts0) < 1e11) {
    const direct = deltaPosS(a, b, circumferenceM);
    if (Number.isFinite(direct)) return direct;
  }
  const sa = resolveSafeAbsS(a, circumferenceM);
  const sb = resolveSafeAbsS(b, circumferenceM);
  const half = circumferenceM * 0.5;
  return floorMod(sa - sb + half, circumferenceM) - half;
}

/** Deterministic 32-bit FNV-1a hash for cell-seeded foraging/salvage without `Math.random()`. */
function hashCellKey(key: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** Computes wrap-safe 120 m harvest cell key for `(action, pos)`. */
export function computeHarvestCellKey(
  action: 'forage' | 'gather' | 'salvage',
  spec: RingSpec,
  pos: RingPos,
): string {
  const circ =
    typeof spec.circumferenceM === 'number' &&
    Number.isFinite(spec.circumferenceM) &&
    spec.circumferenceM > 0
      ? spec.circumferenceM
      : 262_144;
  const sAbs = resolveSafeAbsS(pos, circ);
  const cellsAround = Math.max(1, Math.round(circ / SURVIVAL_HARVEST_CELL_M));
  const cellS = floorMod(Math.floor(sAbs / SURVIVAL_HARVEST_CELL_M), cellsAround);
  const cellU = Math.floor((Number.isFinite(pos.u) ? pos.u : 0) / SURVIVAL_HARVEST_CELL_M);
  return `${action}:${cellS}:${cellU}`;
}

/** Computes wrap-safe 2 km Transit Relay sector identifier at `pos`. */
export function computeRelaySectorId(spec: RingSpec, pos: RingPos): string {
  const circ =
    typeof spec.circumferenceM === 'number' &&
    Number.isFinite(spec.circumferenceM) &&
    spec.circumferenceM > 0
      ? spec.circumferenceM
      : 262_144;
  const sAbs = resolveSafeAbsS(pos, circ);
  const sectorsAround = Math.max(1, Math.round(circ / SURVIVAL_RELAY_SECTOR_M));
  const secS = floorMod(Math.floor(sAbs / SURVIVAL_RELAY_SECTOR_M), sectorsAround);
  const secU = Math.round((Number.isFinite(pos.u) ? pos.u : 0) / SURVIVAL_RELAY_SECTOR_M);
  return `S${secS}:U${secU}`;
}

/** Creates an empty mutable M5 progression state for a ring. */
export function createSurvivalProgressState(): SurvivalProgressState {
  return {
    camps: [],
    repairedRelays: [],
    depletedCells: [],
    torchesLit: 0,
  };
}

/** Loads persisted M5 camp/relay/harvest progression for `ringKey` cleanly. */
export function loadSurvivalProgressState(
  ringKey: string,
  storage?: Pick<Storage, 'getItem'> | null,
): SurvivalProgressState {
  const state = createSurvivalProgressState();
  const store = storage === undefined ? globalThis.localStorage : storage;
  if (typeof ringKey !== 'string' || !ringKey || !store) return state;
  try {
    const raw = store.getItem(`${SURVIVAL_PROGRESS_STORAGE_PREFIX}${ringKey}`);
    if (typeof raw !== 'string' || !raw || exceedsSurvivalStorageLimit(raw)) return state;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return state;
    const obj = parsed as Record<string, unknown>;
    const rawCamps = ownProp(obj, 'camps');
    if (Array.isArray(rawCamps)) {
      for (const c of rawCamps) {
        if (state.camps.length >= SURVIVAL_MAX_CAMPS) break;
        if (!c || typeof c !== 'object' || Array.isArray(c)) continue;
        const rec = c as Record<string, unknown>;
        const idVal = ownProp(rec, 'id');
        const labelVal = ownProp(rec, 'label');
        const posVal = ownProp(rec, 'pos');
        const placedAtVal = ownProp(rec, 'placedAt');
        if (!posVal || typeof posVal !== 'object' || Array.isArray(posVal)) continue;
        const p = posVal as Record<string, unknown>;
        const ts0 = ownProp(p, 'ts0');
        const s = ownProp(p, 's');
        const u = ownProp(p, 'u');
        const h = ownProp(p, 'h');
        if (
          typeof idVal === 'string' &&
          typeof labelVal === 'string' &&
          typeof ts0 === 'number' &&
          Number.isFinite(ts0) &&
          typeof s === 'number' &&
          Number.isFinite(s) &&
          typeof u === 'number' &&
          Number.isFinite(u) &&
          typeof h === 'number' &&
          Number.isFinite(h)
        ) {
          state.camps.push({
            id: idVal.slice(0, 48),
            label: labelVal.slice(0, 48) || 'Shelter Camp',
            pos: { ts0, s, u, h },
            placedAt:
              typeof placedAtVal === 'number' && Number.isFinite(placedAtVal) ? placedAtVal : 0,
          });
        }
      }
    }
    const rawRelays = ownProp(obj, 'repairedRelays');
    if (Array.isArray(rawRelays)) {
      const seen = new Set<string>();
      for (const r of rawRelays) {
        if (state.repairedRelays.length >= SURVIVAL_MAX_REPAIRED_RELAYS) break;
        if (!r || typeof r !== 'object' || Array.isArray(r)) continue;
        const rec = r as Record<string, unknown>;
        const sectorId = ownProp(rec, 'sectorId');
        if (typeof sectorId !== 'string' || !sectorId || seen.has(sectorId)) continue;
        seen.add(sectorId);
        const labelVal = ownProp(rec, 'label');
        const sAbsMVal = ownProp(rec, 'sAbsM');
        const uMVal = ownProp(rec, 'uM');
        const repairedAtVal = ownProp(rec, 'repairedAt');
        state.repairedRelays.push({
          sectorId: sectorId.slice(0, 32),
          label: typeof labelVal === 'string' && labelVal ? labelVal.slice(0, 48) : sectorId,
          sAbsM: typeof sAbsMVal === 'number' && Number.isFinite(sAbsMVal) ? sAbsMVal : 0,
          uM: typeof uMVal === 'number' && Number.isFinite(uMVal) ? uMVal : 0,
          repairedAt:
            typeof repairedAtVal === 'number' && Number.isFinite(repairedAtVal) ? repairedAtVal : 0,
        });
      }
    }
    const rawDepleted = ownProp(obj, 'depletedCells');
    if (Array.isArray(rawDepleted)) {
      for (const k of rawDepleted) {
        if (state.depletedCells.length >= SURVIVAL_MAX_DEPLETED_CELLS) break;
        if (typeof k === 'string' && k.length > 0 && k.length <= 48) {
          state.depletedCells.push(k);
        }
      }
    }
    const rawTorches = ownProp(obj, 'torchesLit');
    if (typeof rawTorches === 'number' && Number.isFinite(rawTorches) && rawTorches > 0) {
      state.torchesLit = Math.min(100_000, Math.floor(rawTorches));
    }
  } catch {
    return createSurvivalProgressState();
  }
  return state;
}

/** Saves M5 progression state to `localStorage` safely. */
export function saveSurvivalProgressState(
  ringKey: string,
  state: Readonly<SurvivalProgressState>,
  storage?: Pick<Storage, 'setItem'> | null,
): void {
  const store = storage === undefined ? globalThis.localStorage : storage;
  if (typeof ringKey !== 'string' || !ringKey || !store) return;
  try {
    store.setItem(
      `${SURVIVAL_PROGRESS_STORAGE_PREFIX}${ringKey}`,
      JSON.stringify({
        v: 1,
        camps: state.camps.slice(-SURVIVAL_MAX_CAMPS),
        repairedRelays: state.repairedRelays.slice(-SURVIVAL_MAX_REPAIRED_RELAYS),
        depletedCells: state.depletedCells.slice(-SURVIVAL_MAX_DEPLETED_CELLS),
        torchesLit: state.torchesLit,
      }),
    );
  } catch {
    // Ignore storage quota or private-mode restrictions cleanly.
  }
}

/** Passive thermal boost (`°C`) granted when carrying an Insulated Rim Cloak in cold environments. */
export function computeInsulatedCloakBonusC(
  pack: Readonly<InventoryPack>,
  rawBiomeHeatC: number,
): number {
  if (countPackItem(pack, 'insulated-wrap') <= 0) return 0;
  // Shields cold biomes up to temperate comfort without causing desert overheating.
  return rawBiomeHeatC < 4 ? Math.min(10, 4 - rawBiomeHeatC + 4) : 0;
}

/** Executes deterministic cell-seeded Forage / Gather / Salvage into `pack`. */
export function performFieldHarvest(
  action: 'forage' | 'gather' | 'salvage',
  spec: RingSpec,
  pos: RingPos,
  groundH: number,
  waterLevelM: number,
  pack: InventoryPack,
  progress: SurvivalProgressState,
): SurvivalFieldOutcome {
  const circ =
    typeof spec.circumferenceM === 'number' &&
    Number.isFinite(spec.circumferenceM) &&
    spec.circumferenceM > 0
      ? spec.circumferenceM
      : 262_144;
  const sAbs = resolveSafeAbsS(pos, circ);

  if (isSurvivalOnOptionBWindow(spec, sAbs)) {
    return {
      ok: false,
      action,
      message: "Standing on O'Neill glass window strip — move onto a solid Land Strip to harvest.",
    };
  }
  const safeGroundH = Number.isFinite(groundH) ? groundH : 0;
  const safeWaterLevelM = Number.isFinite(waterLevelM) ? waterLevelM : 0;
  if (action === 'gather' && safeGroundH < safeWaterLevelM - 2) {
    return {
      ok: false,
      action,
      message: 'Deep water below — gather terrain along shorelines or dry land.',
    };
  }

  const cellKey = computeHarvestCellKey(action, spec, pos);
  if (progress.depletedCells.includes(cellKey)) {
    return {
      ok: false,
      action,
      message: `Local 120 m sector already ${action === 'salvage' ? 'salvaged' : 'harvested'} — explore further along the ring.`,
    };
  }

  const profile = resolveSurvivalBiomeProfile(spec);
  const hash = hashCellKey(`${spec.name ?? 'ring'}|${profile.id}|${cellKey}`);
  const pool =
    action === 'forage'
      ? profile.floraPool
      : action === 'gather'
        ? profile.terrainPool
        : profile.salvagePool;
  let itemId = pool[hash % pool.length] ?? 'reed-fibre';
  if (action === 'forage' && safeGroundH <= safeWaterLevelM + 2.5 && pool.includes('moss-kelp')) {
    itemId = 'moss-kelp';
  }
  const qty = action === 'salvage' ? 1 + ((hash >>> 8) % 2) : 2 + ((hash >>> 8) % 2);
  const grant = grantPackItem(pack, itemId, qty, true);
  if (grant.granted <= 0) {
    return {
      ok: false,
      action,
      message:
        grant.reason === 'weight-limit'
          ? 'Pack weight limit reached — consume, craft, or drop items first.'
          : 'Pack is full — clear a slot or craft items first.',
    };
  }

  if (action === 'salvage') {
    pack.salvagedCount += grant.granted;
  } else {
    pack.harvestedCount += grant.granted;
  }
  progress.depletedCells.push(cellKey);
  if (progress.depletedCells.length > SURVIVAL_MAX_DEPLETED_CELLS) {
    progress.depletedCells.splice(0, progress.depletedCells.length - SURVIVAL_MAX_DEPLETED_CELLS);
  }

  const def = getInventoryItemDef(itemId);
  const label = def?.label ?? itemId;
  const verb = action === 'salvage' ? 'Salvaged' : action === 'gather' ? 'Gathered' : 'Foraged';
  return {
    ok: true,
    action,
    itemId,
    count: grant.granted,
    message: `${verb} ${grant.granted}× ${label} (${profile.label}).`,
  };
}

/** Deploys a crafted `shelter-beacon` at `pos`, relocating the active shelter & respawn camp. */
export function deployShelterBeacon(
  spec: RingSpec,
  pos: RingPos,
  groundH: number,
  waterLevelM: number,
  pack: InventoryPack,
  progress: SurvivalProgressState,
  nowMs: number,
  customLabel?: string,
): { readonly outcome: SurvivalFieldOutcome; readonly camp?: SurvivalCampBeacon } {
  const circ =
    typeof spec.circumferenceM === 'number' &&
    Number.isFinite(spec.circumferenceM) &&
    spec.circumferenceM > 0
      ? spec.circumferenceM
      : 262_144;
  const sAbs = resolveSafeAbsS(pos, circ);

  if (isSurvivalOnOptionBWindow(spec, sAbs)) {
    return {
      outcome: {
        ok: false,
        action: 'deploy-beacon',
        message:
          "Cannot anchor Shelter Beacon on an O'Neill glass window strip — step onto solid land.",
      },
    };
  }
  const safeGroundH = Number.isFinite(groundH) ? groundH : 0;
  const safeWaterLevelM = Number.isFinite(waterLevelM) ? waterLevelM : 0;
  if (safeGroundH < safeWaterLevelM - 0.5) {
    return {
      outcome: {
        ok: false,
        action: 'deploy-beacon',
        message: 'Cannot anchor Shelter Beacon over water — move onto dry terrain.',
      },
    };
  }
  if (countPackItem(pack, 'shelter-beacon') < 1) {
    return {
      outcome: {
        ok: false,
        action: 'deploy-beacon',
        message:
          'Craft a Shelter Respawn Beacon first (4 Stone + 2 Resin Wood + 1 Builder Alloy at shelter).',
      },
    };
  }

  const removed = removePackItem(pack, 'shelter-beacon', 1);
  if (removed < 1) {
    return {
      outcome: {
        ok: false,
        action: 'deploy-beacon',
        message: 'Shelter Respawn Beacon unavailable in pack.',
      },
    };
  }

  const profile = resolveSurvivalBiomeProfile(spec);
  const idx = progress.camps.length + 1;
  const safeNowMs = Number.isFinite(nowMs) ? Math.max(0, Math.floor(nowMs)) : 0;
  const label = (
    typeof customLabel === 'string' && customLabel.trim()
      ? customLabel.trim()
      : `${profile.label} Camp ${idx}`
  ).slice(0, 48);
  const camp: SurvivalCampBeacon = {
    id: `camp-${safeNowMs.toString(36)}-${idx}`,
    label,
    pos: { ts0: pos.ts0, s: pos.s, u: pos.u, h: pos.h },
    placedAt: safeNowMs,
  };
  progress.camps.push(camp);
  if (progress.camps.length > SURVIVAL_MAX_CAMPS) {
    progress.camps.splice(0, progress.camps.length - SURVIVAL_MAX_CAMPS);
  }
  return {
    camp,
    outcome: {
      ok: true,
      action: 'deploy-beacon',
      itemId: 'shelter-beacon',
      count: 1,
      message: `Anchored ${label} — active shelter & respawn camp relocated.`,
    },
  };
}

/** Consumes a crafted `transit-relay-kit` to repair the local 2 km sector's Transit Relay. */
export function repairTransitRelay(
  spec: RingSpec,
  pos: RingPos,
  pack: InventoryPack,
  progress: SurvivalProgressState,
  nowMs: number,
): SurvivalFieldOutcome {
  const circ =
    typeof spec.circumferenceM === 'number' &&
    Number.isFinite(spec.circumferenceM) &&
    spec.circumferenceM > 0
      ? spec.circumferenceM
      : 262_144;
  const sAbs = resolveSafeAbsS(pos, circ);

  if (isSurvivalOnOptionBWindow(spec, sAbs)) {
    return {
      ok: false,
      action: 'repair-relay',
      message: 'No Transit Relay conduit under glass window strip — step onto solid Land Strip.',
    };
  }
  const sectorId = computeRelaySectorId(spec, pos);
  if (progress.repairedRelays.some((r) => r.sectorId === sectorId)) {
    return {
      ok: false,
      action: 'repair-relay',
      message: `Transit Relay ${sectorId} is already online — travel 2 km to restore another sector.`,
    };
  }
  if (countPackItem(pack, 'transit-relay-kit') < 1) {
    return {
      ok: false,
      action: 'repair-relay',
      message:
        'Craft a Transit Relay Repair Kit first (2 Builder Alloy + 1 Conduit Cell + 1 Resonator Shard at shelter).',
    };
  }
  if (removePackItem(pack, 'transit-relay-kit', 1) < 1) {
    return {
      ok: false,
      action: 'repair-relay',
      message: 'Transit Relay Repair Kit unavailable in pack.',
    };
  }

  const profile = resolveSurvivalBiomeProfile(spec);
  const safeNowMs = Number.isFinite(nowMs) ? Math.max(0, Math.floor(nowMs)) : 0;
  progress.repairedRelays.push({
    sectorId,
    label: `${profile.label} Relay ${sectorId}`,
    sAbsM: Math.round(sAbs),
    uM: Math.round(Number.isFinite(pos.u) ? pos.u : 0),
    repairedAt: safeNowMs,
  });
  if (progress.repairedRelays.length > SURVIVAL_MAX_REPAIRED_RELAYS) {
    progress.repairedRelays.splice(
      0,
      progress.repairedRelays.length - SURVIVAL_MAX_REPAIRED_RELAYS,
    );
  }
  return {
    ok: true,
    action: 'repair-relay',
    itemId: 'transit-relay-kit',
    count: 1,
    message: `Transit Relay ${sectorId} restored online (${progress.repairedRelays.length} total)!`,
  };
}

/** Evaluates all 5 M5 Survival & Craft Progression milestones. */
export function evaluateSurvivalMilestones(
  pack: Readonly<InventoryPack>,
  progress: Readonly<SurvivalProgressState>,
): SurvivalMilestone[] {
  return [
    {
      id: 'forager',
      label: 'Field Forager',
      detail: 'Forage or gather 3+ resources',
      done: pack.harvestedCount >= 3,
    },
    {
      id: 'hand-crafter',
      label: 'Field Crafter',
      detail: 'Craft 1+ hand or shelter item',
      done: pack.craftedCount >= 1,
    },
    {
      id: 'salvager',
      label: 'Builders’ Salvager',
      detail: 'Salvage 2+ ancient ruin components',
      done: pack.salvagedCount >= 2,
    },
    {
      id: 'homesteader',
      label: 'Shelter Homesteader',
      detail: 'Deploy a Shelter Respawn Beacon',
      done: progress.camps.length >= 1,
    },
    {
      id: 'relay-engineer',
      label: 'Transit Relay Engineer',
      detail: 'Repair a sector Transit Relay',
      done: progress.repairedRelays.length >= 1,
    },
  ];
}

/** Computes wrapped distance in meters from `pos` to `shelterPos`. */
export function computeShelterDistanceM(
  spec: RingSpec | null | undefined,
  pos: RingPos | null | undefined,
  shelterPos: RingPos | null | undefined,
): number {
  if (!spec || !pos || !shelterPos) return 0;
  const circ =
    typeof spec.circumferenceM === 'number' &&
    Number.isFinite(spec.circumferenceM) &&
    spec.circumferenceM > 0
      ? spec.circumferenceM
      : 262_144;
  const ds = resolveSafeDeltaS(pos, shelterPos, circ);
  const du = pos.u - shelterPos.u;
  const dist = Math.hypot(ds, du);
  return Number.isFinite(dist) ? Math.max(0, Math.round(dist)) : 0;
}

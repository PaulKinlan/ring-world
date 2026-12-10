// M3/M5 Cavern Mineralogy Catalog (`26` curated generators + future `27+` fallback)
// and O'Neill Option B `3L+3W` multi-tile `absS(pos)` glass-bay exclusion aligned 1:1
// with `@arcward/worldgen` (`#3519`, `#5265`).
import { floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import {
  type CaveTheme,
  isCavePosInOneillWindow,
  optionBCaveWindowPairCount,
  resolveCaveProfileForSpec,
} from '@arcward/worldgen';

export interface CaveMineralogyProfile {
  readonly generator: string;
  readonly biomeName: string;
  readonly caveTheme: CaveTheme;
  readonly mineralLabel: string;
  readonly headlampTintRgb: readonly [number, number, number];
  readonly flavor: string;
}

export interface CaveOptionBHabitatInfo {
  readonly optionBPairs: number;
  readonly landStripIndex: number;
  readonly onOptionBWindow: boolean;
  readonly anchorLabel: string;
}

const DEFAULT_HEADLAMP_RGB: readonly [number, number, number] = Object.freeze([
  1.0, 0.94, 0.85,
] as const);

function tint(r: number, g: number, b: number): readonly [number, number, number] {
  return Object.freeze([r, g, b] as const);
}

/** Curated cavern mineralogy & subterranean lighting profiles across 26 built-in generators. */
export const CAVE_MINERALOGY_PROFILES: Readonly<Record<string, CaveMineralogyProfile>> =
  Object.freeze({
    'alpine-fjord-v1': Object.freeze({
      generator: 'alpine-fjord-v1',
      biomeName: 'Alpine Fjord',
      caveTheme: 'ice-hollow',
      mineralLabel: 'Granite Cirque · Glacial Ice-Hollow',
      headlampTintRgb: tint(0.92, 0.96, 1.0),
      flavor: 'High-Granite Cirque Galleries & Glacial Hollows',
    }),
    'archipelago-v1': Object.freeze({
      generator: 'archipelago-v1',
      biomeName: 'Volcanic Archipelago',
      caveTheme: 'sea-cave',
      mineralLabel: 'Basalt Sea-Cave · Tidal Grotto',
      headlampTintRgb: tint(0.94, 0.97, 0.96),
      flavor: 'Volcanic Island Sea-Arches & Coastal Grottoes',
    }),
    'badlands-hoodoos-v1': Object.freeze({
      generator: 'badlands-hoodoos-v1',
      biomeName: 'Badlands Hoodoos',
      caveTheme: 'slot-cave',
      mineralLabel: 'Redrock Slot-Cave · Ironstone Seam',
      headlampTintRgb: tint(1.0, 0.92, 0.8),
      flavor: 'Stratified Red-Rock Slot Passages & Hoodoo Overhangs',
    }),
    'basalt-columns-v1': Object.freeze({
      generator: 'basalt-columns-v1',
      biomeName: 'Basalt Columns',
      caveTheme: 'ember-tube',
      mineralLabel: 'Columnar Basalt · Cooling Lava-Tube',
      headlampTintRgb: tint(1.0, 0.9, 0.78),
      flavor: 'Columnar Basalt Sea-Vaults & Cooling Lava Tubes',
    }),
    'bioluminescent-fjords-v1': Object.freeze({
      generator: 'bioluminescent-fjords-v1',
      biomeName: 'Bioluminescent Fjords',
      caveTheme: 'sea-cave',
      mineralLabel: 'Luminous Sea-Cave · Glowing Calcite',
      headlampTintRgb: tint(0.86, 0.98, 1.0),
      flavor: 'Bioluminescent Tidal Sea-Caves & Phosphorescent Fjord Grottoes',
    }),
    'braided-delta-v1': Object.freeze({
      generator: 'braided-delta-v1',
      biomeName: 'Braided Delta',
      caveTheme: 'sea-cave',
      mineralLabel: 'Alluvial Sea-Cave · Seepage Siltstone',
      headlampTintRgb: tint(0.95, 0.96, 0.9),
      flavor: 'Alluvial Seepage Tunnels & Flooded Delta Channels',
    }),
    'canyon-rift-v1': Object.freeze({
      generator: 'canyon-rift-v1',
      biomeName: 'Canyon Rift',
      caveTheme: 'slot-cave',
      mineralLabel: 'Sandstone Slot-Cave · Alcove Gallery',
      headlampTintRgb: tint(1.0, 0.93, 0.82),
      flavor: 'Deep Sandstone Slot Canyons & Alcove Galleries',
    }),
    'cloud-forest-v1': Object.freeze({
      generator: 'cloud-forest-v1',
      biomeName: 'Cloud Forest',
      caveTheme: 'root-hall',
      mineralLabel: 'Limestone Root-Hall · Mossy Dripstone',
      headlampTintRgb: tint(0.96, 0.98, 0.88),
      flavor: 'Tepui Summit Chasms & Root-Draped Limestone Halls',
    }),
    'coral-atoll-v1': Object.freeze({
      generator: 'coral-atoll-v1',
      biomeName: 'Coral Atoll',
      caveTheme: 'sea-cave',
      mineralLabel: 'Reef Blue-Hole · Aragonite Cavern',
      headlampTintRgb: tint(0.9, 0.98, 1.0),
      flavor: 'Reef-Shelf Blue Holes & Tidal Sea Grottoes',
    }),
    'desert-dunes-v1': Object.freeze({
      generator: 'desert-dunes-v1',
      biomeName: 'Desert Dunes',
      caveTheme: 'undercroft',
      mineralLabel: 'Buried Undercroft · Sandstone Cistern',
      headlampTintRgb: tint(1.0, 0.93, 0.8),
      flavor: 'Sand-Buried Builders’ Undercroft Vaults & Oasis Cisterns',
    }),
    'fist-of-god-v1': Object.freeze({
      generator: 'fist-of-god-v1',
      biomeName: 'Fist of God Spire',
      caveTheme: 'undercroft',
      mineralLabel: 'Foundation Undercroft · Impact Starwell',
      headlampTintRgb: tint(0.96, 0.95, 1.0),
      flavor: 'Impact-Fractured Foundation Vaults & Deep Starwells',
    }),
    'glacial-icecap-v1': Object.freeze({
      generator: 'glacial-icecap-v1',
      biomeName: 'Glacial Icecap',
      caveTheme: 'ice-hollow',
      mineralLabel: 'Cryo Ice-Hollow · Blue Glacier Moulin',
      headlampTintRgb: tint(0.9, 0.96, 1.0),
      flavor: 'Blue Glacial Ice-Caves & Meltwater Moulins',
    }),
    'glacial-lagoons-v1': Object.freeze({
      generator: 'glacial-lagoons-v1',
      biomeName: 'Glacial Lagoons',
      caveTheme: 'ice-hollow',
      mineralLabel: 'Subglacial Ice-Hollow · Moraine Grotto',
      headlampTintRgb: tint(0.91, 0.97, 1.0),
      flavor: 'Subglacial Meltwater Grottoes & Ice Vaults',
    }),
    'karst-towers-v1': Object.freeze({
      generator: 'karst-towers-v1',
      biomeName: 'Karst Towers',
      caveTheme: 'root-hall',
      mineralLabel: 'Karst Root-Hall · Calcite Speleothem',
      headlampTintRgb: tint(0.98, 0.96, 0.86),
      flavor: 'Limestone Karst Sinkholes & Root-Vault Caverns',
    }),
    'limestone-cenotes-v1': Object.freeze({
      generator: 'limestone-cenotes-v1',
      biomeName: 'Limestone Cenotes',
      caveTheme: 'sea-cave',
      mineralLabel: 'Phreatic Sea-Cave · Travertine Cenote',
      headlampTintRgb: tint(0.9, 0.98, 0.98),
      flavor: 'Flooded Turquoise Cenotes & Limestone Phreatic Tunnels',
    }),
    'mangrove-deltas-v1': Object.freeze({
      generator: 'mangrove-deltas-v1',
      biomeName: 'Mangrove Deltas',
      caveTheme: 'root-hall',
      mineralLabel: 'Mangrove Root-Hall · Tidal Peat Vault',
      headlampTintRgb: tint(0.96, 0.96, 0.84),
      flavor: 'Tidal Mangrove Root-Vaults & Brackish Estuary Grottoes',
    }),
    'mesa-buttes-v1': Object.freeze({
      generator: 'mesa-buttes-v1',
      biomeName: 'Mesa Buttes',
      caveTheme: 'slot-cave',
      mineralLabel: 'Rimrock Slot-Cave · Banded Sandstone',
      headlampTintRgb: tint(1.0, 0.92, 0.82),
      flavor: 'Butte-Core Wind Caves & Rimrock Fault Slots',
    }),
    'obsidian-steppes-v1': Object.freeze({
      generator: 'obsidian-steppes-v1',
      biomeName: 'Obsidian Steppes',
      caveTheme: 'ember-tube',
      mineralLabel: 'Obsidian Ember-Tube · Vitrified Basalt',
      headlampTintRgb: tint(1.0, 0.88, 0.78),
      flavor: 'Fractured Obsidian Lava-Tubes & Basalt Rift Caverns',
    }),
    'oneill-banded-v1': Object.freeze({
      generator: 'oneill-banded-v1',
      biomeName: "O'Neill Banded Cylinder",
      caveTheme: 'undercroft',
      mineralLabel: 'Land-Strip Undercroft · 3L+3W Hull Gallery',
      headlampTintRgb: tint(0.96, 0.96, 1.0),
      flavor: 'O’Neill Land-Strip Hull Undercroft & Service Galleries',
    }),
    'oneill-habitat-v1': Object.freeze({
      generator: 'oneill-habitat-v1',
      biomeName: "O'Neill Habitat Cylinder",
      caveTheme: 'undercroft',
      mineralLabel: 'Cylinder Undercroft · Full-Hull Conduit',
      headlampTintRgb: tint(0.96, 0.96, 1.0),
      flavor: 'Closed-Cylinder Hull Undercroft & Structural Conduits',
    }),
    'topopolis-v1': Object.freeze({
      generator: 'topopolis-v1',
      biomeName: 'Topopolis Cylinder',
      caveTheme: 'undercroft',
      mineralLabel: 'Cylinder Undercroft · Full-Hull Conduit',
      headlampTintRgb: tint(0.96, 0.96, 1.0),
      flavor: 'Closed-Cylinder Hull Undercroft & Structural Conduits',
    }),
    'redwood-calderas-v1': Object.freeze({
      generator: 'redwood-calderas-v1',
      biomeName: 'Redwood Calderas',
      caveTheme: 'root-hall',
      mineralLabel: 'Redwood Root-Hall · Mist-Basin Basalt',
      headlampTintRgb: tint(0.98, 0.95, 0.84),
      flavor: 'Giant-Root Caldera Halls & Thermal Spring Grottoes',
    }),
    'ring-v1': Object.freeze({
      generator: 'ring-v1',
      biomeName: 'Arcward Ringworld',
      caveTheme: 'root-hall',
      mineralLabel: 'Natural Caverns · Multi-Province Karst',
      headlampTintRgb: DEFAULT_HEADLAMP_RGB,
      flavor: 'Multi-Province Natural Caverns & Undercroft',
    }),
    'salt-flats-v1': Object.freeze({
      generator: 'salt-flats-v1',
      biomeName: 'Salt Flats',
      caveTheme: 'undercroft',
      mineralLabel: 'Halite Undercroft · Evaporite Vault',
      headlampTintRgb: tint(1.0, 0.97, 0.92),
      flavor: 'Crystalline Halite Chambers & Sub-Crust Undercroft',
    }),
    'sea-stacks-v1': Object.freeze({
      generator: 'sea-stacks-v1',
      biomeName: 'Sea Stacks',
      caveTheme: 'sea-cave',
      mineralLabel: 'Coastal Sea-Cave · Basalt Tide-Vault',
      headlampTintRgb: tint(0.93, 0.97, 0.98),
      flavor: 'Headland Tide-Caves & Hollowed Sea-Stack Vaults',
    }),
    'terraced-garden-v1': Object.freeze({
      generator: 'terraced-garden-v1',
      biomeName: 'Terraced Garden',
      caveTheme: 'root-hall',
      mineralLabel: 'Cistern Root-Hall · Irrigated Vault',
      headlampTintRgb: tint(0.98, 0.96, 0.86),
      flavor: 'Subterranean Cisterns & Terraced Root Galleries',
    }),
    'volcanic-caldera-v1': Object.freeze({
      generator: 'volcanic-caldera-v1',
      biomeName: 'Volcanic Caldera',
      caveTheme: 'ember-tube',
      mineralLabel: 'Caldera Ember-Tube · Magma Conduit',
      headlampTintRgb: tint(1.0, 0.86, 0.74),
      flavor: 'Winding Basalt Lava-Tube Caverns & Magma Vents',
    }),
  });

/** Frozen list of all curated cave mineralogy generator keys (`26` built-in generators). */
export const CAVE_MINERALOGY_GENERATORS: readonly string[] = Object.freeze(
  Object.keys(CAVE_MINERALOGY_PROFILES),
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

function mulModFinite(a: number, b: number, mod: number): number {
  const m = Math.abs(mod);
  if (!Number.isFinite(a) || !Number.isFinite(b) || !Number.isFinite(m) || m <= 0) return 0;
  const sign = a < 0 !== b < 0 ? -1 : 1;
  const x = Math.abs(a) % m;
  const y = Math.abs(b) % m;
  if (x === 0 || y === 0) return 0;
  if (x * y < 9e15) {
    const r = (x * y) % m;
    return r === 0 ? 0 : sign * r;
  }
  let intPart = Math.floor(x);
  const fracPart = x - intPart;
  let acc = (fracPart * y) % m;
  let add = y;
  while (intPart > 0) {
    if (intPart % 2 === 1) {
      acc = (acc + add) % m;
    }
    add = (add + add) % m;
    intPart = Math.floor(intPart / 2);
  }
  return acc === 0 ? 0 : sign * acc;
}

/** Overflow-safe wrap of `pos` into `[0, circ)`, finite at `ts0 = 1e305`/`s = 1e308`, `-0 -> 0`. */
export function wrapCaveMineralogyAbsS(
  pos: Readonly<RingPos> | null | undefined,
  circ: number,
): number {
  if (
    !pos ||
    typeof pos !== 'object' ||
    Array.isArray(pos) ||
    !Number.isFinite(circ) ||
    circ <= 0
  ) {
    return 0;
  }
  const safeTs0 = typeof pos.ts0 === 'number' && Number.isFinite(pos.ts0) ? pos.ts0 : 0;
  const safeS = typeof pos.s === 'number' && Number.isFinite(pos.s) ? pos.s : 0;
  let wrapped: number;
  if (Math.abs(safeTs0) <= 1e10 && Math.abs(safeS) <= 1e12) {
    wrapped = floorMod(safeTs0 * TILE_BASE_M + safeS, circ);
  } else {
    const tileMod = floorMod(TILE_BASE_M, circ);
    const tsPart = mulModFinite(safeTs0 % circ, tileMod, circ);
    const sPart = safeS % circ;
    wrapped = floorMod(tsPart + sPart, circ);
  }
  return !Number.isFinite(wrapped) || wrapped === 0 ? 0 : wrapped;
}

/**
 * Resolves curated cavern mineralogy & subterranean headlamp tint for all 24+ live
 * `@arcward/worldgen` generators (aligned with `#3519` `resolveCaveProfileForSpec`)
 * plus deterministic fallback for future `27+` generator slugs.
 */
export function resolveCaveMineralogy(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator'> | null | undefined,
): CaveMineralogyProfile {
  const safeSpec = spec && typeof spec === 'object' && !Array.isArray(spec) ? spec : undefined;
  const worldgenProfile = resolveCaveProfileForSpec(safeSpec);
  const rawId =
    typeof safeSpec?.generator === 'string' && safeSpec.generator.trim().length > 0
      ? safeSpec.generator.trim()
      : worldgenProfile.generatorId;
  const normalizedKey = rawId.toLowerCase();
  if (Object.hasOwn(CAVE_MINERALOGY_PROFILES, normalizedKey)) {
    const exact = CAVE_MINERALOGY_PROFILES[normalizedKey];
    if (exact) return exact;
  }
  const biomeName = humanizeGeneratorSlug(rawId);
  return {
    generator: rawId,
    biomeName,
    caveTheme: worldgenProfile.themeOverride ?? 'root-hall',
    mineralLabel: `${biomeName} · Natural Cavern`,
    headlampTintRgb: DEFAULT_HEADLAMP_RGB,
    flavor: worldgenProfile.flavor || `${biomeName} Natural Caverns & Undercroft`,
  };
}

/**
 * Normalizes O'Neill Option B land/window pair count (`3` for even `bands: 6`, odd `bands: 3`,
 * and defaulted/omitted `bands` on `generator === 'oneill-banded-v1'`; `0` on Option A / open rings).
 */
export function resolveCavesOptionBPairCount(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator'> | null | undefined,
): number {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return 0;
  return optionBCaveWindowPairCount(spec);
}

/**
 * True when multi-tile `pos` falls inside (or within the 1.5% seam margin of) an O'Neill
 * Option B structural glass window strip (`#3519` `isCavePosInOneillWindow`).
 */
export function isCavePosOnOptionBWindow(
  spec: Pick<RingSpec, 'circumferenceM' | 'ends' | 'bands' | 'generator'> | null | undefined,
  pos: Readonly<RingPos> | null | undefined,
): boolean {
  if (
    !spec ||
    typeof spec !== 'object' ||
    Array.isArray(spec) ||
    !pos ||
    typeof pos !== 'object' ||
    Array.isArray(pos)
  ) {
    return false;
  }
  return isCavePosInOneillWindow(spec, pos.ts0, pos.s);
}

/**
 * Classifies subterranean habitat context across O'Neill Option B `3L+3W` strips using
 * overflow-safe multi-tile `wrapCaveMineralogyAbsS`.
 */
export function classifyCaveOptionBHabitat(
  spec: Pick<RingSpec, 'circumferenceM' | 'ends' | 'bands' | 'generator'> | null | undefined,
  pos: Readonly<RingPos> | null | undefined,
): CaveOptionBHabitatInfo {
  const safeSpec = spec && typeof spec === 'object' && !Array.isArray(spec) ? spec : undefined;
  const pairs = resolveCavesOptionBPairCount(safeSpec);
  const circ =
    typeof safeSpec?.circumferenceM === 'number' &&
    Number.isFinite(safeSpec.circumferenceM) &&
    safeSpec.circumferenceM > 0
      ? safeSpec.circumferenceM
      : 0;
  if (pairs <= 0 || circ <= 0 || !pos || typeof pos !== 'object' || Array.isArray(pos)) {
    return {
      optionBPairs: pairs,
      landStripIndex: 0,
      onOptionBWindow: false,
      anchorLabel:
        safeSpec?.ends === 'caps' && pairs === 0
          ? "O'Neill Option A · Full-Hull Undercroft"
          : 'Open Ring Subterranean',
    };
  }
  const wrapped = wrapCaveMineralogyAbsS(pos, circ);
  const pairIdx = Math.floor((wrapped / circ) * pairs) % pairs;
  const landStripIndex = pairIdx + 1;
  const onWindow = isCavePosOnOptionBWindow(safeSpec, pos);
  return {
    optionBPairs: pairs,
    landStripIndex,
    onOptionBWindow: onWindow,
    anchorLabel: onWindow
      ? `Glass Bay Protected (${pairs}L+${pairs}W) · No Caverns`
      : `O'Neill ${pairs}L+${pairs}W · Land Strip ${landStripIndex}/${pairs} Undercroft`,
  };
}

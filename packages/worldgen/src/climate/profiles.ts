// M3 Climate: O'Neill Option B (`3L+3W`) window-bay dryness helpers and physically honest
// climate profiles across all 26 built-in pluggable world generators.
// Pure deterministic arithmetic via @arcward/core (zero Math.sin/cos/exp/pow).
import { floorMod, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { hasByLineage, resolveByLineage } from '../generators/lineage.ts';

/** Default normalized circumferential safety margin around Option B mullion seams (`1.5%`). */
export const ONEILL_CLIMATE_WINDOW_MARGIN_FRAC = 0.015;

/** Maximum Option B land/window band pairs allowed before capping (`24` strips). */
export const MAX_CLIMATE_OPTION_B_PAIRS = 12;

/** Dryness multiplier applied to climate grid rain over structural Option B glass window strips. */
export const ONEILL_CLIMATE_WINDOW_RAIN_DAMP = 0.25;

/** Tailored sea-level temperature & rainfall profile for a pluggable world generator. */
export interface GeneratorClimateProfile {
  readonly generatorId: string;
  /** Additive sea-level mean temperature offset in °C (`0` for canonical `'ring-v1'`). */
  readonly tempOffsetC: number;
  /** Multiplicative rainfall factor (`1.0` for canonical `'ring-v1'`). */
  readonly rainScale: number;
  /** Minimum baseline moisture factor before noise & scaling (`0` for canonical `'ring-v1'`). */
  readonly rainFloorFactor: number;
  /** Short climate biome characterization for field guides & telemetry. */
  readonly flavor: string;
}

const NEUTRAL_CLIMATE_PROFILE: GeneratorClimateProfile = Object.freeze({
  generatorId: 'ring-v1',
  tempOffsetC: 0,
  rainScale: 1.0,
  rainFloorFactor: 0,
  flavor: 'Canonical Multi-Province Ringworld Climate',
});

const GENERATOR_CLIMATE_PROFILES: Readonly<Record<string, GeneratorClimateProfile>> = {
  'ring-v1': NEUTRAL_CLIMATE_PROFILE,
  'glacial-icecap-v1': {
    generatorId: 'glacial-icecap-v1',
    tempOffsetC: -18,
    rainScale: 0.72,
    rainFloorFactor: 0.08,
    flavor: 'Polar Ice-Sheet & Katabatic Snowfield',
  },
  'glacial-lagoons-v1': {
    generatorId: 'glacial-lagoons-v1',
    tempOffsetC: -11,
    rainScale: 0.96,
    rainFloorFactor: 0.14,
    flavor: 'Sub-Arctic Proglacial Coast & Ice-Calving Lagoons',
  },
  'alpine-fjord-v1': {
    generatorId: 'alpine-fjord-v1',
    tempOffsetC: -7,
    rainScale: 1.38,
    rainFloorFactor: 0.18,
    flavor: 'Maritime Sub-Alpine Fjord & Cirque',
  },
  'bioluminescent-fjords-v1': {
    generatorId: 'bioluminescent-fjords-v1',
    tempOffsetC: -4,
    rainScale: 1.46,
    rainFloorFactor: 0.22,
    flavor: 'Cool Maritime Phosphorescent Fjord & Hanging Mist Bench',
  },
  'redwood-calderas-v1': {
    generatorId: 'redwood-calderas-v1',
    tempOffsetC: 1,
    rainScale: 1.62,
    rainFloorFactor: 0.26,
    flavor: 'Temperate Coastal Redwood Caldera & Sheltered Thermal Mist Basin',
  },
  'desert-dunes-v1': {
    generatorId: 'desert-dunes-v1',
    tempOffsetC: 11,
    rainScale: 0.18,
    rainFloorFactor: 0,
    flavor: 'Hyper-Arid Erg Dune Sea & Oasis Basin',
  },
  'salt-flats-v1': {
    generatorId: 'salt-flats-v1',
    tempOffsetC: 9,
    rainScale: 0.14,
    rainFloorFactor: 0,
    flavor: 'Endorheic Evaporite Salar & Alkaline Pan',
  },
  'badlands-hoodoos-v1': {
    generatorId: 'badlands-hoodoos-v1',
    tempOffsetC: 7,
    rainScale: 0.34,
    rainFloorFactor: 0,
    flavor: 'Semi-Arid Red-Rock Badlands & Monsoon Wash',
  },
  'canyon-rift-v1': {
    generatorId: 'canyon-rift-v1',
    tempOffsetC: 6,
    rainScale: 0.38,
    rainFloorFactor: 0,
    flavor: 'Arid Tectonic Slot-Canyon & Rimrock Steppe',
  },
  'mesa-buttes-v1': {
    generatorId: 'mesa-buttes-v1',
    tempOffsetC: 5,
    rainScale: 0.42,
    rainFloorFactor: 0,
    flavor: 'High Desert Tableland & Dry Scrub Mesa',
  },
  'mangrove-deltas-v1': {
    generatorId: 'mangrove-deltas-v1',
    tempOffsetC: 10,
    rainScale: 1.65,
    rainFloorFactor: 0.28,
    flavor: 'Warm Humid Tropical Mangrove Estuary & Tidal Delta',
  },
  'cloud-forest-v1': {
    generatorId: 'cloud-forest-v1',
    tempOffsetC: 3,
    rainScale: 1.85,
    rainFloorFactor: 0.32,
    flavor: 'Montane Cloud-Forest Tepui & Perpetual Mist',
  },
  'limestone-cenotes-v1': {
    generatorId: 'limestone-cenotes-v1',
    tempOffsetC: 8,
    rainScale: 1.48,
    rainFloorFactor: 0.22,
    flavor: 'Humid Subtropical Karst Shelf & Cenote Jungle',
  },
  'karst-towers-v1': {
    generatorId: 'karst-towers-v1',
    tempOffsetC: 6,
    rainScale: 1.52,
    rainFloorFactor: 0.24,
    flavor: 'Monsoon Limestone Tower Karst & River Valley',
  },
  'coral-atoll-v1': {
    generatorId: 'coral-atoll-v1',
    tempOffsetC: 9,
    rainScale: 1.32,
    rainFloorFactor: 0.2,
    flavor: 'Warm Maritime Coral Lagoon & Trade-Wind Atoll',
  },
  'archipelago-v1': {
    generatorId: 'archipelago-v1',
    tempOffsetC: 5,
    rainScale: 1.36,
    rainFloorFactor: 0.2,
    flavor: 'Oceanic Volcanic Island Chain & Maritime Squalls',
  },
  'braided-delta-v1': {
    generatorId: 'braided-delta-v1',
    tempOffsetC: 4,
    rainScale: 1.42,
    rainFloorFactor: 0.22,
    flavor: 'Temperate Alluvial Floodplain & Braided River Basin',
  },
  'terraced-garden-v1': {
    generatorId: 'terraced-garden-v1',
    tempOffsetC: 2,
    rainScale: 1.24,
    rainFloorFactor: 0.16,
    flavor: 'Mild Cultivated Terraced Highlands & Spring Mist',
  },
  'sea-stacks-v1': {
    generatorId: 'sea-stacks-v1',
    tempOffsetC: -2,
    rainScale: 1.34,
    rainFloorFactor: 0.18,
    flavor: 'Cool North-Maritime Sea-Stack Headlands & Salt Spray',
  },
  'volcanic-caldera-v1': {
    generatorId: 'volcanic-caldera-v1',
    tempOffsetC: 4,
    rainScale: 0.92,
    rainFloorFactor: 0.06,
    flavor: 'Geothermal Volcanic Caldera & Sulfur Highlands',
  },
  'basalt-columns-v1': {
    generatorId: 'basalt-columns-v1',
    tempOffsetC: -3,
    rainScale: 1.28,
    rainFloorFactor: 0.16,
    flavor: 'Cool North-Atlantic Basalt Coast & Storm Spray',
  },
  'obsidian-steppes-v1': {
    generatorId: 'obsidian-steppes-v1',
    tempOffsetC: -4,
    rainScale: 0.68,
    rainFloorFactor: 0.04,
    flavor: 'Windswept Cool Basalt Tablelands & Cold Rift Lakes',
  },
  'fist-of-god-v1': {
    generatorId: 'fist-of-god-v1',
    tempOffsetC: -3,
    rainScale: 0.85,
    rainFloorFactor: 0.06,
    flavor: 'High-Relief Impact-Mountain Orographic Rain-Shadow',
  },
  'oneill-banded-v1': {
    generatorId: 'oneill-banded-v1',
    tempOffsetC: 2,
    rainScale: 1.08,
    rainFloorFactor: 0.14,
    flavor: 'Engineered O’Neill Option B 3L+3W Temperate Land-Strips',
  },
  'oneill-habitat-v1': {
    generatorId: 'oneill-habitat-v1',
    tempOffsetC: 2,
    rainScale: 1.06,
    rainFloorFactor: 0.14,
    flavor: 'Engineered O’Neill Closed-Cylinder Temperate Basin',
  },
  'topopolis-v1': {
    generatorId: 'topopolis-v1',
    tempOffsetC: -2,
    rainScale: 1.28,
    rainFloorFactor: 0.24,
    flavor: 'Boreal-to-Temperate Quad-River Axial Valley & Regulated Baffle Microclimate',
  },
};

/**
 * Resolves the tailored climate profile for any built-in or future world generator ID.
 * Returns strictly neutral values (`tempOffsetC = 0`, `rainScale = 1`, `rainFloorFactor = 0`)
 * for `'ring-v1'` / `undefined` / unknown future IDs so canonical `'ring-v1'` golden hashes
 * and WASM parity stay 100% bit-exact.
 */
export function resolveGeneratorClimateProfile(generatorId?: string): GeneratorClimateProfile {
  if (typeof generatorId !== 'string') return NEUTRAL_CLIMATE_PROFILE;
  const clean = generatorId.trim().toLowerCase();
  if (!clean || clean === 'ring-v1') return NEUTRAL_CLIMATE_PROFILE;
  const known = resolveByLineage(GENERATOR_CLIMATE_PROFILES, clean, 'generatorId');
  if (known) return known;
  return {
    ...NEUTRAL_CLIMATE_PROFILE,
    generatorId: clean,
  };
}

/** Returns `true` when `generatorId` has an explicit curated climate profile entry. */
export function hasCuratedClimateProfile(generatorId?: string): boolean {
  if (typeof generatorId !== 'string') return false;
  const clean = generatorId.trim().toLowerCase();
  if (!clean) return false;
  return hasByLineage(GENERATOR_CLIMATE_PROFILES, clean);
}

/**
 * Normalizes O'Neill Option B band-pair count (`even 6 -> 3 pairs`, `odd 3 -> 3 pairs`,
 * defaulted `oneill-banded-v1` -> `3 pairs`; `0` for open rings and Option A cylinders).
 */
export function oneillClimateBandPairCount(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator'> | null | undefined,
): number {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec) || spec.ends !== 'caps') return 0;
  const rawBands = spec.bands;
  if (typeof rawBands === 'number' && Number.isFinite(rawBands)) {
    if (rawBands < 2) return 0;
    const b = Math.floor(rawBands);
    const pairs = b % 2 === 0 ? b / 2 : b;
    return Math.min(MAX_CLIMATE_OPTION_B_PAIRS, Math.max(1, pairs));
  }
  const gen = typeof spec.generator === 'string' ? spec.generator.trim().toLowerCase() : '';
  if (gen === 'oneill-banded-v1') return 3;
  return 0;
}

/**
 * Wraps multi-tile `(ts0, s)` into `[0, circumferenceM)` safely even when `ts0 * TILE_BASE_M`
 * overflows float64 (`ts0 = 1e305`).
 */
export function wrapClimateAbsS(ts0: number, s: number, circumferenceM: number): number {
  if (!Number.isFinite(circumferenceM) || circumferenceM <= 0) return 0;
  if (!Number.isFinite(ts0) || !Number.isFinite(s)) return 0;
  const raw = ts0 * TILE_BASE_M + s;
  if (Number.isFinite(raw)) {
    const wrapped = floorMod(raw, circumferenceM);
    return wrapped === 0 ? 0 : wrapped;
  }
  const tilesAround = circumferenceM / TILE_BASE_M;
  const wrappedTs0 =
    Number.isFinite(tilesAround) && tilesAround > 0 ? floorMod(ts0, tilesAround) : 0;
  const wrappedS = floorMod(s, circumferenceM);
  const combined = wrappedTs0 * TILE_BASE_M + wrappedS;
  if (!Number.isFinite(combined)) return 0;
  const wrapped = floorMod(combined, circumferenceM);
  return wrapped === 0 ? 0 : wrapped;
}

/**
 * Returns `true` when normalized circumferential coordinate `sNorm` (plus optional `±marginFrac`)
 * lies inside an O'Neill Option B recessed `-8 m` glass window strip.
 */
export function isOneillOptionBClimateWindow(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator'> | null | undefined,
  sNorm: number,
  marginFrac = 0,
): boolean {
  const pairs = oneillClimateBandPairCount(spec);
  if (pairs <= 0 || !Number.isFinite(sNorm)) return false;
  const check = (u: number): boolean => floorMod(floorMod(u, 1) * pairs, 1) >= 0.5;
  if (!(Number.isFinite(marginFrac) && marginFrac > 0)) {
    return check(sNorm);
  }
  const m = Math.min(0.2, marginFrac);
  return check(sNorm) || check(sNorm - m) || check(sNorm + m);
}

/**
 * Multi-tile `(ts0, s)` Option B window-bay check using overflow-safe modular wrapping around
 * `spec.circumferenceM`.
 */
export function isClimatePosInOneillWindow(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator' | 'circumferenceM'> | null | undefined,
  ts0: number,
  s: number,
  marginFrac = 0,
): boolean {
  if (
    !spec ||
    typeof spec !== 'object' ||
    Array.isArray(spec) ||
    !Number.isFinite(spec.circumferenceM) ||
    spec.circumferenceM <= 0
  ) {
    return false;
  }
  if (!Number.isFinite(ts0) || !Number.isFinite(s)) return false;
  const absS = wrapClimateAbsS(ts0, s, spec.circumferenceM);
  const sNorm = floorMod(absS / spec.circumferenceM, 1);
  return isOneillOptionBClimateWindow(spec, sNorm, marginFrac);
}

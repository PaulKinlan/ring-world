// M3/M4/M5 3D Model Site Placement: O'Neill Option B (`3L+3W`) multi-tile glass-bay & mullion
// exclusion plus tailored settlement profiles across all 24+ built-in pluggable world generators.
// Pure deterministic arithmetic via @arcward/core (zero Math.sin/cos/exp/pow).
import { floorMod, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { resolveByLineage } from '../generators/lineage.ts';

/** Default normalized circumferential safety margin clearing Option B glass + 2.5% mullion beams. */
export const ONEILL_MODEL_SITE_WINDOW_MARGIN_FRAC = 0.025;

/** Maximum alternating O'Neill Option B land/window pair count honored by model site placement. */
export const MAX_MODEL_SITE_OPTION_B_PAIRS = 12;

/** Tailored 3D architectural settlement profile for a pluggable world generator. */
export interface GeneratorModelSiteProfile {
  readonly generatorId: string;
  /** Multiplier on base cluster density (`1.0` for canonical `'ring-v1'`). */
  readonly densityScale: number;
  /** Multiplier on anchor station probability (`1.0` for canonical `'ring-v1'`). */
  readonly stationBias: number;
  /** Short architectural settlement character label for telemetry & field guides. */
  readonly flavor: string;
}

const NEUTRAL_MODEL_SITE_PROFILE: GeneratorModelSiteProfile = Object.freeze({
  generatorId: 'ring-v1',
  densityScale: 1.0,
  stationBias: 1.0,
  flavor: 'Canonical Ringworld Settlement Belts & Ruins',
});

const GENERATOR_MODEL_SITE_PROFILES: Readonly<Record<string, GeneratorModelSiteProfile>> = {
  'ring-v1': NEUTRAL_MODEL_SITE_PROFILE,
  'oneill-banded-v1': {
    generatorId: 'oneill-banded-v1',
    densityScale: 1.28,
    stationBias: 1.35,
    flavor: 'O’Neill Option B Land-Strip Pastoral Stations & Transit Outposts',
  },
  'oneill-habitat-v1': {
    generatorId: 'oneill-habitat-v1',
    densityScale: 1.24,
    stationBias: 1.3,
    flavor: 'Closed-Cylinder Habitat Terraces & Engineering Stations',
  },
  'topopolis-v1': {
    generatorId: 'topopolis-v1',
    densityScale: 1.24,
    stationBias: 1.3,
    flavor: 'Closed-Cylinder Habitat Terraces & Engineering Stations',
  },
  'terraced-garden-v1': {
    generatorId: 'terraced-garden-v1',
    densityScale: 1.32,
    stationBias: 1.28,
    flavor: 'Cultivated Terraced Estates & Garden Pavilions',
  },
  'mangrove-deltas-v1': {
    generatorId: 'mangrove-deltas-v1',
    densityScale: 1.08,
    stationBias: 1.18,
    flavor: 'Tidal Stilt Outposts & Estuarine Channel Beacons',
  },
  'obsidian-steppes-v1': {
    generatorId: 'obsidian-steppes-v1',
    densityScale: 0.94,
    stationBias: 0.78,
    flavor: 'Basalt Monolith Ruins & High-Steppe Relay Beacons',
  },
  'bioluminescent-fjords-v1': {
    generatorId: 'bioluminescent-fjords-v1',
    densityScale: 1.04,
    stationBias: 1.16,
    flavor: 'Fjord Tide-Beacons & Hanging-Valley Overlook Stations',
  },
  'redwood-calderas-v1': {
    generatorId: 'redwood-calderas-v1',
    densityScale: 1.06,
    stationBias: 0.92,
    flavor: 'Ancient Caldera Canopy Towers & Mist-Basin Sanctuaries',
  },
  'sea-stacks-v1': {
    generatorId: 'sea-stacks-v1',
    densityScale: 0.96,
    stationBias: 1.22,
    flavor: 'Headland Signal Lighthouses & Sea-Stack Waystations',
  },
  'limestone-cenotes-v1': {
    generatorId: 'limestone-cenotes-v1',
    densityScale: 1.12,
    stationBias: 0.84,
    flavor: 'Cenote Rim Temples & Karst-Shelf Ruins',
  },
  'glacial-lagoons-v1': {
    generatorId: 'glacial-lagoons-v1',
    densityScale: 0.9,
    stationBias: 1.2,
    flavor: 'Proglacial Research Shelters & Moraine Wayfinders',
  },
  'badlands-hoodoos-v1': {
    generatorId: 'badlands-hoodoos-v1',
    densityScale: 0.92,
    stationBias: 0.74,
    flavor: 'Eroded Sandstone Canyon Ruins & Wind-Carved Spires',
  },
  'cloud-forest-v1': {
    generatorId: 'cloud-forest-v1',
    densityScale: 1.02,
    stationBias: 0.88,
    flavor: 'Tepui Mist Observatories & Root-Bound Stone Ruins',
  },
  'salt-flats-v1': {
    generatorId: 'salt-flats-v1',
    densityScale: 0.82,
    stationBias: 1.24,
    flavor: 'Salar Tracking Pylons & Evaporite Basin Relay Stations',
  },
  'basalt-columns-v1': {
    generatorId: 'basalt-columns-v1',
    densityScale: 0.98,
    stationBias: 0.86,
    flavor: 'Columnar Coastal Citadels & Storm-Cliff Outposts',
  },
  'mesa-buttes-v1': {
    generatorId: 'mesa-buttes-v1',
    densityScale: 1.04,
    stationBias: 0.82,
    flavor: 'Mesa-Top Signal Citadels & Desert Caravan Ruins',
  },
  'braided-delta-v1': {
    generatorId: 'braided-delta-v1',
    densityScale: 1.14,
    stationBias: 1.12,
    flavor: 'Alluvial Ferry Landings & Floodplain Market Ruins',
  },
  'karst-towers-v1': {
    generatorId: 'karst-towers-v1',
    densityScale: 1.08,
    stationBias: 0.82,
    flavor: 'Karst-Saddle Shrines & Limestone Valley Ruins',
  },
  'fist-of-god-v1': {
    generatorId: 'fist-of-god-v1',
    densityScale: 0.96,
    stationBias: 0.72,
    flavor: 'Impact-Rim Builders’ Reliquaries & High-Altitude Beacons',
  },
  'glacial-icecap-v1': {
    generatorId: 'glacial-icecap-v1',
    densityScale: 0.78,
    stationBias: 1.26,
    flavor: 'Polar Thermal Bivouac Stations & Ice-Sheet Beacons',
  },
  'desert-dunes-v1': {
    generatorId: 'desert-dunes-v1',
    densityScale: 0.84,
    stationBias: 0.76,
    flavor: 'Half-Buried Erg Monoliths & Oasis Waystations',
  },
  'coral-atoll-v1': {
    generatorId: 'coral-atoll-v1',
    densityScale: 1.06,
    stationBias: 1.24,
    flavor: 'Coral-Atoll Tidal Observatories & Reef Harbors',
  },
  'volcanic-caldera-v1': {
    generatorId: 'volcanic-caldera-v1',
    densityScale: 0.92,
    stationBias: 1.1,
    flavor: 'Geothermal Rim Stations & Caldera Observatory Ruins',
  },
  'alpine-fjord-v1': {
    generatorId: 'alpine-fjord-v1',
    densityScale: 1.02,
    stationBias: 1.12,
    flavor: 'Alpine Ridge Cable Stations & Fjord Landings',
  },
  'canyon-rift-v1': {
    generatorId: 'canyon-rift-v1',
    densityScale: 0.98,
    stationBias: 0.8,
    flavor: 'Rift-Rim Bridgeheads & Cliffside Ruin Clusters',
  },
  'archipelago-v1': {
    generatorId: 'archipelago-v1',
    densityScale: 1.08,
    stationBias: 1.18,
    flavor: 'Island-Chain Harbor Stations & Lighthouse Ruins',
  },
};

/**
 * Resolves the settlement profile for any built-in or future world generator ID.
 * Returns strictly neutral (`1.0 / 1.0`) for `'ring-v1'` / `undefined` / unknown future IDs
 * so canonical open `'ring-v1'` site hashes and WASM parity stay 100% bit-exact.
 */
export function resolveGeneratorModelSiteProfile(generatorId?: string): GeneratorModelSiteProfile {
  if (typeof generatorId !== 'string') return NEUTRAL_MODEL_SITE_PROFILE;
  const trimmed = generatorId.trim();
  if (trimmed.length === 0) return NEUTRAL_MODEL_SITE_PROFILE;
  const lower = trimmed.toLowerCase();
  if (lower === 'ring-v1') return NEUTRAL_MODEL_SITE_PROFILE;
  const known = resolveByLineage(GENERATOR_MODEL_SITE_PROFILES, lower, 'generatorId');
  if (known) return known;
  return Object.freeze({
    ...NEUTRAL_MODEL_SITE_PROFILE,
    generatorId: trimmed,
  });
}

/**
 * Resolves the settlement profile for a `RingSpec`, automatically mapping closed O'Neill
 * cylinders with omitted `generator` to `'oneill-banded-v1'` (`bands >= 2`) or
 * `'oneill-habitat-v1'` while leaving open `'ring-v1'` strictly neutral.
 */
export function resolveModelSiteProfileForSpec(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator'> | null | undefined,
): GeneratorModelSiteProfile {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return NEUTRAL_MODEL_SITE_PROFILE;
  const explicit = typeof spec.generator === 'string' ? spec.generator.trim() : '';
  if (explicit) return resolveGeneratorModelSiteProfile(explicit);
  if (spec.ends !== 'caps') return NEUTRAL_MODEL_SITE_PROFILE;
  if (typeof spec.bands === 'number' && Number.isFinite(spec.bands) && spec.bands >= 2) {
    return resolveGeneratorModelSiteProfile('oneill-banded-v1');
  }
  return resolveGeneratorModelSiteProfile('oneill-habitat-v1');
}

/**
 * Normalizes O'Neill Option B band-pair count (`even 6 -> 3 pairs`, `odd 3 -> 3 pairs`, capped at
 * `MAX_MODEL_SITE_OPTION_B_PAIRS = 12`; defaulted `oneill-banded-v1` -> `3 pairs`; `0` for open
 * rings and explicit Option A `bands < 2`).
 */
export function oneillModelSiteBandPairCount(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator'> | null | undefined,
): number {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec) || spec.ends !== 'caps') return 0;
  const rawBands = spec.bands;
  if (typeof rawBands === 'number' && Number.isFinite(rawBands)) {
    const b = Math.floor(rawBands);
    if (b < 2) return 0;
    const pairs = b % 2 === 0 ? b / 2 : b;
    return Math.min(MAX_MODEL_SITE_OPTION_B_PAIRS, Math.max(1, pairs));
  }
  if (
    typeof spec.generator === 'string' &&
    spec.generator.trim().toLowerCase() === 'oneill-banded-v1'
  ) {
    return 3;
  }
  return 0;
}

/**
 * Overflow- and precision-safe wrap of `(ts0, s)` into `[0, circumferenceM)` using `TILE_BASE_M`,
 * staying exact at extreme `ts0 = 1e305` and normalizing `-0 -> 0`.
 */
export function wrapModelSiteAbsS(ts0: number, s: number, circumferenceM: number): number {
  if (
    !Number.isFinite(ts0) ||
    !Number.isFinite(s) ||
    !Number.isFinite(circumferenceM) ||
    circumferenceM <= 0
  ) {
    return 0;
  }
  let wrapped: number;
  if (Math.abs(ts0) <= 1e13 && Math.abs(s) <= 1e15) {
    wrapped = floorMod(ts0 * TILE_BASE_M + s, circumferenceM);
  } else {
    const tilesPerRing = circumferenceM / TILE_BASE_M;
    const tsPart =
      Number.isInteger(tilesPerRing) && tilesPerRing > 0
        ? floorMod(ts0, tilesPerRing) * TILE_BASE_M
        : floorMod(floorMod(ts0, circumferenceM) * TILE_BASE_M, circumferenceM);
    const sPart = floorMod(s, circumferenceM);
    wrapped = floorMod(tsPart + sPart, circumferenceM);
  }
  if (!Number.isFinite(wrapped) || wrapped === 0) return 0;
  return wrapped;
}

/**
 * Returns `true` when normalized circumferential coordinate `sNorm` (plus `±marginFrac`,
 * defaulting to `2.5%` to clear structural mullions) sits inside an Option B glass window strip.
 */
export function isOneillOptionBModelWindow(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator'> | null | undefined,
  sNorm: number,
  marginFrac = ONEILL_MODEL_SITE_WINDOW_MARGIN_FRAC,
): boolean {
  const pairs = oneillModelSiteBandPairCount(spec);
  if (pairs <= 0 || !Number.isFinite(sNorm)) return false;
  const check = (u: number): boolean => floorMod(floorMod(u, 1) * pairs, 1) >= 0.5;
  if (!(Number.isFinite(marginFrac) && marginFrac > 0)) {
    return check(sNorm);
  }
  const m = Math.min(0.2, marginFrac);
  return check(sNorm) || check(sNorm - m) || check(sNorm + m);
}

/**
 * Multi-tile `(ts0, s)` Option B window-bay & mullion check using precision-safe `wrapModelSiteAbsS`.
 */
export function isModelSitePosInOneillWindow(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator' | 'circumferenceM'> | null | undefined,
  ts0: number,
  s: number,
  marginFrac = ONEILL_MODEL_SITE_WINDOW_MARGIN_FRAC,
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
  const wrappedS = wrapModelSiteAbsS(ts0, s, spec.circumferenceM);
  const sNorm = wrappedS / spec.circumferenceM;
  if (!Number.isFinite(sNorm)) return false;
  return isOneillOptionBModelWindow(spec, sNorm, marginFrac);
}

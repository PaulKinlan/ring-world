// M3-D generator-aware cave & Builders' Undercroft profiles and O'Neill Option B glass-window
// exclusion (`packages/worldgen/src/caves/profiles.ts`). Pure exact arithmetic only.
import { floorMod, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { hasByLineage, resolveByLineage } from '../generators/lineage.ts';
import type { CaveTheme } from './types.ts';

/** Default normalized circumferential safety margin around Option B mullion seams (`1.5%`). */
export const ONEILL_CAVE_WINDOW_MARGIN_FRAC = 0.015;

/** Maximum alternating O'Neill Option B land/window pair count honored by cave profiles. */
export const MAX_CAVE_OPTION_B_PAIRS = 12;

/** Generator-specific cave density, starwell scale, and geological theme profile. */
export interface GeneratorCaveProfile {
  readonly generatorId: string;
  /** Optional geological theme override (`null` preserves canonical province themes on `ring-v1`). */
  readonly themeOverride: CaveTheme | null;
  /** Multiplier on winding tunnel threshold (`1.0` = canonical `ring-v1`). */
  readonly tunnelScale: number;
  /** Multiplier on deep cavern amplitude (`1.0` = canonical `ring-v1`). */
  readonly cavernScale: number;
  /** Multiplier on surface sinkhole / cave-mouth frequency (`1.0` = canonical `ring-v1`). */
  readonly sinkholeScale: number;
  /** Multiplier on starwell shaft radius (`1.0` = canonical `ring-v1`). */
  readonly starwellRadiusScale: number;
  /** Multiplier on vertical stretch (`> 1` produces tall slot-canyon vaults). */
  readonly verticalStretchScale: number;
  /** Short geological flavor label for field guides & telemetry. */
  readonly flavor: string;
}

const NEUTRAL_GENERATOR_PROFILE: GeneratorCaveProfile = Object.freeze({
  generatorId: 'ring-v1',
  themeOverride: null,
  tunnelScale: 1.0,
  cavernScale: 1.0,
  sinkholeScale: 1.0,
  starwellRadiusScale: 1.0,
  verticalStretchScale: 1.0,
  flavor: 'Multi-Province Natural Caverns & Undercroft',
});

const GENERATOR_CAVE_PROFILES: Readonly<Record<string, GeneratorCaveProfile>> = {
  'ring-v1': NEUTRAL_GENERATOR_PROFILE,
  'karst-towers-v1': {
    generatorId: 'karst-towers-v1',
    themeOverride: 'root-hall',
    tunnelScale: 1.18,
    cavernScale: 1.28,
    sinkholeScale: 1.65,
    starwellRadiusScale: 1.15,
    verticalStretchScale: 1.05,
    flavor: 'Limestone Karst Sinkholes & Root-Vault Caverns',
  },
  'limestone-cenotes-v1': {
    generatorId: 'limestone-cenotes-v1',
    themeOverride: 'sea-cave',
    tunnelScale: 1.2,
    cavernScale: 1.32,
    sinkholeScale: 1.75,
    starwellRadiusScale: 1.18,
    verticalStretchScale: 0.92,
    flavor: 'Flooded Turquoise Cenotes & Limestone Phreatic Tunnels',
  },
  'volcanic-caldera-v1': {
    generatorId: 'volcanic-caldera-v1',
    themeOverride: 'ember-tube',
    tunnelScale: 1.25,
    cavernScale: 1.18,
    sinkholeScale: 1.12,
    starwellRadiusScale: 1.08,
    verticalStretchScale: 0.85,
    flavor: 'Winding Basalt Lava-Tube Caverns & Magma Vents',
  },
  'basalt-columns-v1': {
    generatorId: 'basalt-columns-v1',
    themeOverride: 'ember-tube',
    tunnelScale: 1.16,
    cavernScale: 1.1,
    sinkholeScale: 1.05,
    starwellRadiusScale: 1.0,
    verticalStretchScale: 0.95,
    flavor: 'Columnar Basalt Sea-Vaults & Cooling Lava Tubes',
  },
  'glacial-icecap-v1': {
    generatorId: 'glacial-icecap-v1',
    themeOverride: 'ice-hollow',
    tunnelScale: 1.05,
    cavernScale: 1.22,
    sinkholeScale: 1.25,
    starwellRadiusScale: 1.12,
    verticalStretchScale: 1.0,
    flavor: 'Blue Glacial Ice-Caves & Meltwater Moulins',
  },
  'glacial-lagoons-v1': {
    generatorId: 'glacial-lagoons-v1',
    themeOverride: 'ice-hollow',
    tunnelScale: 1.08,
    cavernScale: 1.18,
    sinkholeScale: 1.2,
    starwellRadiusScale: 1.06,
    verticalStretchScale: 0.96,
    flavor: 'Subglacial Meltwater Grottoes & Ice Vaults',
  },
  'alpine-fjord-v1': {
    generatorId: 'alpine-fjord-v1',
    themeOverride: 'ice-hollow',
    tunnelScale: 1.06,
    cavernScale: 1.12,
    sinkholeScale: 1.1,
    starwellRadiusScale: 1.05,
    verticalStretchScale: 1.15,
    flavor: 'High-Granite Cirque Galleries & Glacial Hollows',
  },
  'bioluminescent-fjords-v1': {
    generatorId: 'bioluminescent-fjords-v1',
    themeOverride: 'sea-cave',
    tunnelScale: 1.14,
    cavernScale: 1.18,
    sinkholeScale: 1.32,
    starwellRadiusScale: 1.06,
    verticalStretchScale: 1.12,
    flavor: 'Bioluminescent Tidal Sea-Caves & Fjord Cliff Grottoes',
  },
  'redwood-calderas-v1': {
    generatorId: 'redwood-calderas-v1',
    themeOverride: 'root-hall',
    tunnelScale: 1.1,
    cavernScale: 1.2,
    sinkholeScale: 1.42,
    starwellRadiusScale: 1.12,
    verticalStretchScale: 1.06,
    flavor: 'Ancient Redwood Root-Vaults & Geothermal Caldera Grottos',
  },
  'canyon-rift-v1': {
    generatorId: 'canyon-rift-v1',
    themeOverride: 'slot-cave',
    tunnelScale: 1.15,
    cavernScale: 0.94,
    sinkholeScale: 0.92,
    starwellRadiusScale: 1.0,
    verticalStretchScale: 1.45,
    flavor: 'Deep Sandstone Slot Canyons & Alcove Galleries',
  },
  'badlands-hoodoos-v1': {
    generatorId: 'badlands-hoodoos-v1',
    themeOverride: 'slot-cave',
    tunnelScale: 1.12,
    cavernScale: 0.9,
    sinkholeScale: 0.88,
    starwellRadiusScale: 0.95,
    verticalStretchScale: 1.4,
    flavor: 'Stratified Red-Rock Slot Passages & Hoodoo Overhangs',
  },
  'mesa-buttes-v1': {
    generatorId: 'mesa-buttes-v1',
    themeOverride: 'slot-cave',
    tunnelScale: 1.08,
    cavernScale: 0.92,
    sinkholeScale: 0.85,
    starwellRadiusScale: 0.96,
    verticalStretchScale: 1.32,
    flavor: 'Butte-Core Wind Caves & Rimrock Fault Slots',
  },
  'coral-atoll-v1': {
    generatorId: 'coral-atoll-v1',
    themeOverride: 'sea-cave',
    tunnelScale: 1.04,
    cavernScale: 1.0,
    sinkholeScale: 1.3,
    starwellRadiusScale: 0.96,
    verticalStretchScale: 0.8,
    flavor: 'Reef-Shelf Blue Holes & Tidal Sea Grottoes',
  },
  'archipelago-v1': {
    generatorId: 'archipelago-v1',
    themeOverride: 'sea-cave',
    tunnelScale: 1.06,
    cavernScale: 1.02,
    sinkholeScale: 1.24,
    starwellRadiusScale: 1.0,
    verticalStretchScale: 0.86,
    flavor: 'Volcanic Island Sea-Arches & Coastal Grottoes',
  },
  'sea-stacks-v1': {
    generatorId: 'sea-stacks-v1',
    themeOverride: 'sea-cave',
    tunnelScale: 1.1,
    cavernScale: 1.04,
    sinkholeScale: 1.26,
    starwellRadiusScale: 1.0,
    verticalStretchScale: 1.12,
    flavor: 'Headland Tide-Caves & Hollowed Sea-Stack Vaults',
  },
  'braided-delta-v1': {
    generatorId: 'braided-delta-v1',
    themeOverride: 'sea-cave',
    tunnelScale: 0.92,
    cavernScale: 0.86,
    sinkholeScale: 1.18,
    starwellRadiusScale: 0.92,
    verticalStretchScale: 0.78,
    flavor: 'Alluvial Seepage Tunnels & Flooded Delta Channels',
  },
  'mangrove-deltas-v1': {
    generatorId: 'mangrove-deltas-v1',
    themeOverride: 'root-hall',
    tunnelScale: 0.96,
    cavernScale: 0.9,
    sinkholeScale: 1.24,
    starwellRadiusScale: 0.94,
    verticalStretchScale: 0.82,
    flavor: 'Tidal Mangrove Root-Vaults & Brackish Estuary Grottoes',
  },
  'obsidian-steppes-v1': {
    generatorId: 'obsidian-steppes-v1',
    themeOverride: 'ember-tube',
    tunnelScale: 1.18,
    cavernScale: 1.12,
    sinkholeScale: 1.06,
    starwellRadiusScale: 1.04,
    verticalStretchScale: 1.08,
    flavor: 'Fractured Obsidian Lava-Tubes & Basalt Rift Caverns',
  },
  'cloud-forest-v1': {
    generatorId: 'cloud-forest-v1',
    themeOverride: 'root-hall',
    tunnelScale: 1.12,
    cavernScale: 1.14,
    sinkholeScale: 1.38,
    starwellRadiusScale: 1.08,
    verticalStretchScale: 1.05,
    flavor: 'Tepui Summit Chasms & Root-Draped Limestone Halls',
  },
  'terraced-garden-v1': {
    generatorId: 'terraced-garden-v1',
    themeOverride: 'root-hall',
    tunnelScale: 0.96,
    cavernScale: 0.92,
    sinkholeScale: 1.15,
    starwellRadiusScale: 1.0,
    verticalStretchScale: 0.9,
    flavor: 'Subterranean Cisterns & Terraced Root Galleries',
  },
  'desert-dunes-v1': {
    generatorId: 'desert-dunes-v1',
    themeOverride: 'undercroft',
    tunnelScale: 0.74,
    cavernScale: 0.8,
    sinkholeScale: 0.68,
    starwellRadiusScale: 0.95,
    verticalStretchScale: 1.0,
    flavor: 'Sand-Buried Builders’ Undercroft Vaults & Oasis Cisterns',
  },
  'salt-flats-v1': {
    generatorId: 'salt-flats-v1',
    themeOverride: 'undercroft',
    tunnelScale: 0.76,
    cavernScale: 0.82,
    sinkholeScale: 0.72,
    starwellRadiusScale: 0.94,
    verticalStretchScale: 0.82,
    flavor: 'Crystalline Halite Chambers & Sub-Crust Undercroft',
  },
  'fist-of-god-v1': {
    generatorId: 'fist-of-god-v1',
    themeOverride: 'undercroft',
    tunnelScale: 1.14,
    cavernScale: 1.25,
    sinkholeScale: 1.15,
    starwellRadiusScale: 1.16,
    verticalStretchScale: 1.25,
    flavor: 'Impact-Fractured Foundation Vaults & Deep Starwells',
  },
  'oneill-banded-v1': {
    generatorId: 'oneill-banded-v1',
    themeOverride: 'undercroft',
    tunnelScale: 0.88,
    cavernScale: 0.84,
    sinkholeScale: 0.82,
    starwellRadiusScale: 0.88,
    verticalStretchScale: 0.92,
    flavor: 'O’Neill Land-Strip Hull Undercroft & Service Galleries',
  },
  'oneill-habitat-v1': {
    generatorId: 'oneill-habitat-v1',
    themeOverride: 'undercroft',
    tunnelScale: 0.9,
    cavernScale: 0.86,
    sinkholeScale: 0.84,
    starwellRadiusScale: 0.9,
    verticalStretchScale: 0.95,
    flavor: 'Closed-Cylinder Hull Undercroft & Structural Conduits',
  },
  'topopolis-v1': {
    generatorId: 'topopolis-v1',
    themeOverride: 'undercroft',
    tunnelScale: 0.9,
    cavernScale: 0.86,
    sinkholeScale: 0.84,
    starwellRadiusScale: 0.9,
    verticalStretchScale: 0.95,
    flavor: 'Closed-Cylinder Hull Undercroft & Structural Conduits',
  },
};

/**
 * Resolves the geological cave & undercroft profile for any built-in or future generator ID.
 * Always returns neutral `1.0` multipliers for `'ring-v1'` / `undefined` so canonical `ring-v1`
 * golden hashes and WASM parity stay bit-exact. Rejects prototype keys (`toString`, `__proto__`).
 */
export function resolveGeneratorCaveProfile(generatorId?: string): GeneratorCaveProfile {
  if (typeof generatorId !== 'string') return NEUTRAL_GENERATOR_PROFILE;
  const trimmed = generatorId.trim();
  if (trimmed.length === 0) return NEUTRAL_GENERATOR_PROFILE;
  const lower = trimmed.toLowerCase();
  if (lower === 'ring-v1') return NEUTRAL_GENERATOR_PROFILE;
  const known = resolveByLineage(GENERATOR_CAVE_PROFILES, lower, 'generatorId');
  if (known) return known;
  return Object.freeze({
    ...NEUTRAL_GENERATOR_PROFILE,
    generatorId: trimmed,
  });
}

/** Returns `true` when `generatorId` has an explicit curated cave profile entry (prototype-safe). */
export function hasCuratedCaveProfile(generatorId?: string): boolean {
  if (typeof generatorId !== 'string') return false;
  const lower = generatorId.trim().toLowerCase();
  return lower.length > 0 && hasByLineage(GENERATOR_CAVE_PROFILES, lower);
}

/**
 * Resolves the geological cave & undercroft profile for a `RingSpec`, automatically mapping
 * closed O'Neill cylinders with omitted `generator` to `'oneill-banded-v1'` (`bands >= 2`) or
 * `'oneill-habitat-v1'` while keeping open `'ring-v1'` strictly neutral (`1.0` multipliers).
 */
export function resolveCaveProfileForSpec(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator'> | null | undefined,
): GeneratorCaveProfile {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return NEUTRAL_GENERATOR_PROFILE;
  const explicit = typeof spec.generator === 'string' ? spec.generator.trim() : '';
  if (explicit) return resolveGeneratorCaveProfile(explicit);
  if (spec.ends !== 'caps') return NEUTRAL_GENERATOR_PROFILE;
  if (typeof spec.bands === 'number' && Number.isFinite(spec.bands) && spec.bands >= 2) {
    return resolveGeneratorCaveProfile('oneill-banded-v1');
  }
  return resolveGeneratorCaveProfile('oneill-habitat-v1');
}

/**
 * Normalizes O'Neill Option B band pairs (`even 6 -> 3 pairs`, `odd 3 -> 3 pairs`, capped at
 * `MAX_CAVE_OPTION_B_PAIRS = 12`; defaulted `oneill-banded-v1` -> `3 pairs`; `0` for open rings
 * and explicit Option A `bands < 2`).
 */
export function optionBCaveWindowPairCount(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator'> | null | undefined,
): number {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec) || spec.ends !== 'caps') return 0;
  const rawBands = spec.bands;
  if (typeof rawBands === 'number' && Number.isFinite(rawBands)) {
    const b = Math.floor(rawBands);
    if (b < 2) return 0;
    const pairs = b % 2 === 0 ? b / 2 : b;
    return Math.min(MAX_CAVE_OPTION_B_PAIRS, Math.max(1, pairs));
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
 * Overflow-safe wrap of `(ts0, s)` into `[0, circumferenceM)` using `TILE_BASE_M`, staying finite
 * even at extreme `ts0 = 1e305` and normalizing `-0 -> 0`.
 */
export function wrapCaveAbsS(ts0: number, s: number, circumferenceM: number): number {
  if (
    !Number.isFinite(ts0) ||
    !Number.isFinite(s) ||
    !Number.isFinite(circumferenceM) ||
    circumferenceM <= 0
  ) {
    return 0;
  }
  const direct = ts0 * TILE_BASE_M + s;
  let wrapped: number;
  if (Number.isFinite(direct)) {
    wrapped = floorMod(direct, circumferenceM);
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
 * Returns `true` when normalized circumferential position `sNorm` (plus `±marginFrac`, defaulting
 * to `1.5%`) sits inside an O'Neill Option B recessed `-8 m` glass window strip.
 */
export function isOneillOptionBCaveWindow(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator'> | null | undefined,
  sNorm: number,
  marginFrac = ONEILL_CAVE_WINDOW_MARGIN_FRAC,
): boolean {
  const pairs = optionBCaveWindowPairCount(spec);
  if (pairs <= 0 || !Number.isFinite(sNorm)) return false;
  const check = (u: number): boolean => floorMod(floorMod(u, 1) * pairs, 1) >= 0.5;
  if (!(Number.isFinite(marginFrac) && marginFrac > 0)) {
    return check(sNorm);
  }
  const m = Math.min(0.2, marginFrac);
  return check(sNorm) || check(sNorm - m) || check(sNorm + m);
}

/**
 * Multi-tile `(ts0, s)` Option B window-bay check using overflow-safe `wrapCaveAbsS` and
 * `floorMod` wrapping around `spec.circumferenceM`.
 */
export function isCavePosInOneillWindow(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator' | 'circumferenceM'> | null | undefined,
  ts0: number,
  s: number,
  marginFrac = ONEILL_CAVE_WINDOW_MARGIN_FRAC,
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
  const absS = wrapCaveAbsS(ts0, s, spec.circumferenceM);
  const sNorm = floorMod(absS / spec.circumferenceM, 1);
  if (!Number.isFinite(sNorm)) return false;
  return isOneillOptionBCaveWindow(spec, sNorm, marginFrac);
}

// O'Neill Option B (3L+3W) structural glass-bay exclusion & 24+ built-in world generator
// fauna habitat profiles for `packages/worldgen/src/fauna/` (M3 Living Ring Ecosystem).
// Pure @arcward/core arithmetic (zero host Math.sin/cos/atan2/sqrt), zero per-call allocations
// on hot paths, and 100% neutral passthrough on canonical open `'ring-v1'`.
import { floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { resolveByLineage } from '../generators/lineage.ts';

/**
 * Default fractional buffer margin around O'Neill Option B recessed glass window bays
 * (`0.015` = 1.5% of circumference, clearing recessed glazing and structural mullion transitions).
 */
export const ONEILL_FAUNA_WINDOW_MARGIN_FRAC = 0.015;

/** Maximum alternating O'Neill Option B land/window pair count honored by fauna profiles. */
export const MAX_FAUNA_OPTION_B_PAIRS = 12;

/** Per-generator fauna pool-weighting multipliers across land, sea, air, and construct niches. */
export interface GeneratorFaunaProfile {
  readonly generatorId: string;
  /** Terrestrial grazer & burrower weight multiplier (`1.0` = neutral `'ring-v1'`). */
  readonly landScale: number;
  /** Marine shoaler weight multiplier (`1.0` = neutral `'ring-v1'`). */
  readonly seaScale: number;
  /** Aerial glider weight multiplier (`1.0` = neutral `'ring-v1'`). */
  readonly airScale: number;
  /** Builder construct weight multiplier (`1.0` = neutral `'ring-v1'`). */
  readonly constructScale: number;
}

const NEUTRAL_FAUNA_PROFILE: GeneratorFaunaProfile = Object.freeze({
  generatorId: 'ring-v1',
  landScale: 1,
  seaScale: 1,
  airScale: 1,
  constructScale: 1,
});

const GENERATOR_FAUNA_PROFILES: Readonly<Record<string, GeneratorFaunaProfile>> = Object.freeze({
  'ring-v1': NEUTRAL_FAUNA_PROFILE,
  'oneill-habitat-v1': Object.freeze({
    generatorId: 'oneill-habitat-v1',
    landScale: 1.12,
    seaScale: 0.9,
    airScale: 1.05,
    constructScale: 1.25,
  }),
  'oneill-banded-v1': Object.freeze({
    generatorId: 'oneill-banded-v1',
    landScale: 1.14,
    seaScale: 0.85,
    airScale: 1.15,
    constructScale: 1.28,
  }),
  'topopolis-v1': Object.freeze({
    generatorId: 'topopolis-v1',
    landScale: 1.06,
    seaScale: 1.34,
    airScale: 1.16,
    constructScale: 1.35,
  }),
  'archipelago-v1': Object.freeze({
    generatorId: 'archipelago-v1',
    landScale: 0.9,
    seaScale: 1.32,
    airScale: 1.18,
    constructScale: 0.95,
  }),
  'canyon-rift-v1': Object.freeze({
    generatorId: 'canyon-rift-v1',
    landScale: 0.92,
    seaScale: 0.82,
    airScale: 1.28,
    constructScale: 1.04,
  }),
  'alpine-fjord-v1': Object.freeze({
    generatorId: 'alpine-fjord-v1',
    landScale: 0.96,
    seaScale: 1.2,
    airScale: 1.22,
    constructScale: 0.92,
  }),
  'terraced-garden-v1': Object.freeze({
    generatorId: 'terraced-garden-v1',
    landScale: 1.24,
    seaScale: 0.94,
    airScale: 1.08,
    constructScale: 1.3,
  }),
  'volcanic-caldera-v1': Object.freeze({
    generatorId: 'volcanic-caldera-v1',
    landScale: 0.86,
    seaScale: 0.9,
    airScale: 1.24,
    constructScale: 1.08,
  }),
  'coral-atoll-v1': Object.freeze({
    generatorId: 'coral-atoll-v1',
    landScale: 0.84,
    seaScale: 1.38,
    airScale: 1.16,
    constructScale: 0.92,
  }),
  'desert-dunes-v1': Object.freeze({
    generatorId: 'desert-dunes-v1',
    landScale: 0.82,
    seaScale: 0.72,
    airScale: 1.22,
    constructScale: 1.12,
  }),
  'glacial-icecap-v1': Object.freeze({
    generatorId: 'glacial-icecap-v1',
    landScale: 0.78,
    seaScale: 1.22,
    airScale: 1.14,
    constructScale: 0.96,
  }),
  'fist-of-god-v1': Object.freeze({
    generatorId: 'fist-of-god-v1',
    landScale: 0.88,
    seaScale: 0.85,
    airScale: 1.34,
    constructScale: 1.15,
  }),
  'karst-towers-v1': Object.freeze({
    generatorId: 'karst-towers-v1',
    landScale: 0.96,
    seaScale: 1.05,
    airScale: 1.32,
    constructScale: 1.0,
  }),
  'braided-delta-v1': Object.freeze({
    generatorId: 'braided-delta-v1',
    landScale: 1.18,
    seaScale: 1.24,
    airScale: 1.14,
    constructScale: 0.96,
  }),
  'mesa-buttes-v1': Object.freeze({
    generatorId: 'mesa-buttes-v1',
    landScale: 0.9,
    seaScale: 0.78,
    airScale: 1.26,
    constructScale: 1.06,
  }),
  'basalt-columns-v1': Object.freeze({
    generatorId: 'basalt-columns-v1',
    landScale: 0.9,
    seaScale: 1.18,
    airScale: 1.2,
    constructScale: 1.04,
  }),
  'salt-flats-v1': Object.freeze({
    generatorId: 'salt-flats-v1',
    landScale: 0.76,
    seaScale: 0.74,
    airScale: 1.28,
    constructScale: 1.18,
  }),
  'cloud-forest-v1': Object.freeze({
    generatorId: 'cloud-forest-v1',
    landScale: 1.26,
    seaScale: 0.96,
    airScale: 1.22,
    constructScale: 0.92,
  }),
  'badlands-hoodoos-v1': Object.freeze({
    generatorId: 'badlands-hoodoos-v1',
    landScale: 0.86,
    seaScale: 0.76,
    airScale: 1.24,
    constructScale: 1.06,
  }),
  'glacial-lagoons-v1': Object.freeze({
    generatorId: 'glacial-lagoons-v1',
    landScale: 0.9,
    seaScale: 1.28,
    airScale: 1.18,
    constructScale: 0.94,
  }),
  'sea-stacks-v1': Object.freeze({
    generatorId: 'sea-stacks-v1',
    landScale: 0.88,
    seaScale: 1.3,
    airScale: 1.26,
    constructScale: 0.96,
  }),
  'limestone-cenotes-v1': Object.freeze({
    generatorId: 'limestone-cenotes-v1',
    landScale: 1.14,
    seaScale: 1.22,
    airScale: 1.1,
    constructScale: 1.02,
  }),
  'mangrove-deltas-v1': Object.freeze({
    generatorId: 'mangrove-deltas-v1',
    landScale: 1.24,
    seaScale: 1.28,
    airScale: 1.18,
    constructScale: 0.9,
  }),
  'obsidian-steppes-v1': Object.freeze({
    generatorId: 'obsidian-steppes-v1',
    landScale: 0.88,
    seaScale: 0.82,
    airScale: 1.18,
    constructScale: 1.16,
  }),
  'bioluminescent-fjords-v1': Object.freeze({
    generatorId: 'bioluminescent-fjords-v1',
    landScale: 0.96,
    seaScale: 1.36,
    airScale: 1.24,
    constructScale: 0.94,
  }),
  'redwood-calderas-v1': Object.freeze({
    generatorId: 'redwood-calderas-v1',
    landScale: 1.28,
    seaScale: 0.94,
    airScale: 1.22,
    constructScale: 0.92,
  }),
});

/**
 * Normalizes O'Neill Option B alternating `(Land + Window)` band pairs:
 * - even `bands: 6` -> `3` pairs (`3L+3W`)
 * - odd `bands: 3` -> `3` pairs (`3L+3W`)
 * - omitted/defaulted `bands` when `ends === 'caps'` and `generator === 'oneill-banded-v1'` -> `3` pairs
 * - open rings (`ends !== 'caps'`) or Option A (`bands < 2` on non-banded caps) -> `0` pairs
 */
export function oneillFaunaBandPairCount(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator'> | null | undefined,
): number {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec) || spec.ends !== 'caps') return 0;
  const rawBands = spec.bands;
  if (rawBands === undefined) {
    return typeof spec.generator === 'string' &&
      spec.generator.trim().toLowerCase() === 'oneill-banded-v1'
      ? 3
      : 0;
  }
  if (typeof rawBands !== 'number' || !Number.isFinite(rawBands) || rawBands < 2) return 0;
  const b = Math.floor(rawBands);
  const pairs = b % 2 === 0 ? b / 2 : b;
  return Math.min(MAX_FAUNA_OPTION_B_PAIRS, Math.max(1, pairs));
}

/**
 * Overflow-safe wrap of `(ts0, s)` into `[0, circumferenceM)` using `TILE_BASE_M`, staying finite
 * at extreme `ts0 = 1e305` and normalizing `-0 -> 0`.
 */
export function wrapFaunaAbsS(ts0: number, s: number, circumferenceM: number): number {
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
 * Returns `true` when normalized circumferential position `sNorm` (`[0, 1)`) falls inside an
 * O'Neill Option B structural glass window bay (`[0.5, 1.0)` of each alternating pair) or within
 * `marginFrac` of its mullion edges.
 */
export function isOneillOptionBFaunaWindow(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator'> | null | undefined,
  sNorm: number,
  marginFrac = ONEILL_FAUNA_WINDOW_MARGIN_FRAC,
): boolean {
  const pairs = oneillFaunaBandPairCount(spec);
  if (pairs <= 0 || !Number.isFinite(sNorm)) return false;
  const m = Number.isFinite(marginFrac) && marginFrac > 0 ? Math.min(0.2, marginFrac) : 0;
  const u = floorMod(sNorm, 1);
  const check = (x: number): boolean => floorMod(floorMod(x, 1) * pairs, 1) >= 0.5;
  return check(u) || check(u - m) || check(u + m);
}

/**
 * Multi-tile precision check returning `true` when `(ts0, localS)` sits inside an O'Neill Option B
 * structural glass window bay or mullion margin using overflow-safe `wrapFaunaAbsS`.
 */
export function isFaunaPosInOneillWindow(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator' | 'circumferenceM'> | null | undefined,
  ts0: number,
  localS: number,
  marginFrac = ONEILL_FAUNA_WINDOW_MARGIN_FRAC,
): boolean {
  if (
    !spec ||
    typeof spec !== 'object' ||
    Array.isArray(spec) ||
    !Number.isFinite(ts0) ||
    !Number.isFinite(localS)
  ) {
    return false;
  }
  const c = spec.circumferenceM;
  if (!Number.isFinite(c) || c <= 0) return false;
  const sNorm = wrapFaunaAbsS(ts0, localS, c) / c;
  if (!Number.isFinite(sNorm)) return false;
  return isOneillOptionBFaunaWindow(spec, sNorm, marginFrac);
}

/**
 * Multi-tile precision check returning `true` when `RingPos` sits inside an O'Neill Option B
 * structural glass window bay or mullion margin using overflow-safe `wrapFaunaAbsS`.
 */
export function isFaunaRingPosInOneillWindow(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator' | 'circumferenceM'> | null | undefined,
  pos: Pick<RingPos, 'ts0' | 's'> | null | undefined,
  marginFrac = ONEILL_FAUNA_WINDOW_MARGIN_FRAC,
): boolean {
  if (
    !spec ||
    typeof spec !== 'object' ||
    Array.isArray(spec) ||
    !pos ||
    typeof pos !== 'object' ||
    Array.isArray(pos) ||
    !Number.isFinite(pos.ts0) ||
    !Number.isFinite(pos.s)
  ) {
    return false;
  }
  const c = spec.circumferenceM;
  if (!Number.isFinite(c) || c <= 0) return false;
  const sNorm = wrapFaunaAbsS(pos.ts0, pos.s, c) / c;
  if (!Number.isFinite(sNorm)) return false;
  return isOneillOptionBFaunaWindow(spec, sNorm, marginFrac);
}

/** Resolves the tailored `GeneratorFaunaProfile` for a generator ID (prototype-safe, neutral fallback). */
export function resolveGeneratorFaunaProfile(
  generatorId: string | null | undefined,
): GeneratorFaunaProfile {
  if (typeof generatorId !== 'string') return NEUTRAL_FAUNA_PROFILE;
  const key = generatorId.trim();
  if (key.length === 0) return NEUTRAL_FAUNA_PROFILE;
  const lower = key.toLowerCase();
  const found = resolveByLineage(GENERATOR_FAUNA_PROFILES, lower, 'generatorId');
  if (found) return found;
  return Object.freeze({
    generatorId: key,
    landScale: 1,
    seaScale: 1,
    airScale: 1,
    constructScale: 1,
  });
}

/**
 * Resolves the effective `GeneratorFaunaProfile` for a `RingSpec`, inferring `'oneill-banded-v1'`
 * vs `'oneill-habitat-v1'` on closed cylinders with omitted `generator` and `'ring-v1'` on open rings.
 */
export function resolveFaunaProfileForSpec(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator'> | null | undefined,
): GeneratorFaunaProfile {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return NEUTRAL_FAUNA_PROFILE;
  if (typeof spec.generator === 'string' && spec.generator.trim().length > 0) {
    return resolveGeneratorFaunaProfile(spec.generator);
  }
  if (spec.ends === 'caps') {
    const rawBands = spec.bands;
    const hasBands = typeof rawBands === 'number' && Number.isFinite(rawBands) && rawBands >= 2;
    return resolveGeneratorFaunaProfile(hasBands ? 'oneill-banded-v1' : 'oneill-habitat-v1');
  }
  return NEUTRAL_FAUNA_PROFILE;
}

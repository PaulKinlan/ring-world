// O'Neill Option B (3L+3W) structural glass-bay exclusion & 24+ built-in world generator
// ecology profiles for `packages/worldgen/src/ecology/` (M3 Living Ring Ecosystem, design 12).
// Pure @arcward/core arithmetic (zero host Math.sin/cos/atan2/sqrt), zero per-call allocations
// on hot paths, and 100% neutral passthrough on canonical open `'ring-v1'`.
import { floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { resolveByLineage } from '../generators/lineage.ts';
import type { Habitat } from '../life/tree-of-life/index.ts';

/**
 * Default fractional buffer margin around O'Neill Option B recessed glass window bays
 * (`0.015` = 1.5% of circumference, matching structural mullion transitions).
 */
export const ONEILL_ECOLOGY_WINDOW_MARGIN_FRAC = 0.015;

/** Maximum alternating O'Neill Option B land/window pair count honored by ecology profiles. */
export const MAX_ECOLOGY_OPTION_B_PAIRS = 12;

/** Per-generator ecological productivity, migration vigor, seasonality, and habitat profile. */
export interface GeneratorEcologyProfile {
  readonly generatorId: string;
  /** Static habitat productivity multiplier (`1.0` = neutral canonical `'ring-v1'`). */
  readonly productivityScale: number;
  /** Seasonal migration flow vigor multiplier (`1.0` = neutral canonical `'ring-v1'`). */
  readonly migrationScale: number;
  /** Seasonal forcing amplitude multiplier (`1.0` = neutral canonical `'ring-v1'`). */
  readonly seasonalityScale: number;
  /** Signature dominant habitat for ecological corridor emphasis. */
  readonly preferredHabitat: Habitat;
}

const NEUTRAL_ECOLOGY_PROFILE: GeneratorEcologyProfile = Object.freeze({
  generatorId: 'ring-v1',
  productivityScale: 1,
  migrationScale: 1,
  seasonalityScale: 1,
  preferredHabitat: 'land',
});

const GENERATOR_ECOLOGY_PROFILES: Readonly<Record<string, GeneratorEcologyProfile>> = Object.freeze(
  {
    'ring-v1': NEUTRAL_ECOLOGY_PROFILE,
    'oneill-habitat-v1': Object.freeze({
      generatorId: 'oneill-habitat-v1',
      productivityScale: 1.08,
      migrationScale: 0.92,
      seasonalityScale: 0.78,
      preferredHabitat: 'land',
    }),
    'topopolis-v1': Object.freeze({
      generatorId: 'topopolis-v1',
      productivityScale: 1.08,
      migrationScale: 0.92,
      seasonalityScale: 0.78,
      preferredHabitat: 'land',
    }),
    'oneill-banded-v1': Object.freeze({
      generatorId: 'oneill-banded-v1',
      productivityScale: 1.06,
      migrationScale: 0.9,
      seasonalityScale: 0.75,
      preferredHabitat: 'land',
    }),
    'archipelago-v1': Object.freeze({
      generatorId: 'archipelago-v1',
      productivityScale: 1.12,
      migrationScale: 1.24,
      seasonalityScale: 0.9,
      preferredHabitat: 'sea',
    }),
    'canyon-rift-v1': Object.freeze({
      generatorId: 'canyon-rift-v1',
      productivityScale: 0.84,
      migrationScale: 0.88,
      seasonalityScale: 1.12,
      preferredHabitat: 'wall',
    }),
    'alpine-fjord-v1': Object.freeze({
      generatorId: 'alpine-fjord-v1',
      productivityScale: 0.94,
      migrationScale: 1.14,
      seasonalityScale: 1.22,
      preferredHabitat: 'sea',
    }),
    'terraced-garden-v1': Object.freeze({
      generatorId: 'terraced-garden-v1',
      productivityScale: 1.26,
      migrationScale: 1.06,
      seasonalityScale: 0.85,
      preferredHabitat: 'land',
    }),
    'volcanic-caldera-v1': Object.freeze({
      generatorId: 'volcanic-caldera-v1',
      productivityScale: 0.9,
      migrationScale: 0.96,
      seasonalityScale: 1.08,
      preferredHabitat: 'wall',
    }),
    'coral-atoll-v1': Object.freeze({
      generatorId: 'coral-atoll-v1',
      productivityScale: 1.22,
      migrationScale: 1.26,
      seasonalityScale: 0.82,
      preferredHabitat: 'sea',
    }),
    'desert-dunes-v1': Object.freeze({
      generatorId: 'desert-dunes-v1',
      productivityScale: 0.68,
      migrationScale: 1.16,
      seasonalityScale: 1.18,
      preferredHabitat: 'land',
    }),
    'glacial-icecap-v1': Object.freeze({
      generatorId: 'glacial-icecap-v1',
      productivityScale: 0.64,
      migrationScale: 1.12,
      seasonalityScale: 1.26,
      preferredHabitat: 'sea',
    }),
    'fist-of-god-v1': Object.freeze({
      generatorId: 'fist-of-god-v1',
      productivityScale: 0.86,
      migrationScale: 1.08,
      seasonalityScale: 1.16,
      preferredHabitat: 'wall',
    }),
    'karst-towers-v1': Object.freeze({
      generatorId: 'karst-towers-v1',
      productivityScale: 1.14,
      migrationScale: 0.86,
      seasonalityScale: 0.92,
      preferredHabitat: 'wall',
    }),
    'braided-delta-v1': Object.freeze({
      generatorId: 'braided-delta-v1',
      productivityScale: 1.24,
      migrationScale: 1.18,
      seasonalityScale: 0.94,
      preferredHabitat: 'land',
    }),
    'mesa-buttes-v1': Object.freeze({
      generatorId: 'mesa-buttes-v1',
      productivityScale: 0.78,
      migrationScale: 0.94,
      seasonalityScale: 1.14,
      preferredHabitat: 'wall',
    }),
    'basalt-columns-v1': Object.freeze({
      generatorId: 'basalt-columns-v1',
      productivityScale: 0.88,
      migrationScale: 1.04,
      seasonalityScale: 1.1,
      preferredHabitat: 'sea',
    }),
    'salt-flats-v1': Object.freeze({
      generatorId: 'salt-flats-v1',
      productivityScale: 0.62,
      migrationScale: 1.15,
      seasonalityScale: 1.2,
      preferredHabitat: 'air',
    }),
    'cloud-forest-v1': Object.freeze({
      generatorId: 'cloud-forest-v1',
      productivityScale: 1.28,
      migrationScale: 1.05,
      seasonalityScale: 0.84,
      preferredHabitat: 'land',
    }),
    'badlands-hoodoos-v1': Object.freeze({
      generatorId: 'badlands-hoodoos-v1',
      productivityScale: 0.74,
      migrationScale: 0.95,
      seasonalityScale: 1.16,
      preferredHabitat: 'wall',
    }),
    'glacial-lagoons-v1': Object.freeze({
      generatorId: 'glacial-lagoons-v1',
      productivityScale: 0.92,
      migrationScale: 1.2,
      seasonalityScale: 1.24,
      preferredHabitat: 'sea',
    }),
    'sea-stacks-v1': Object.freeze({
      generatorId: 'sea-stacks-v1',
      productivityScale: 1.04,
      migrationScale: 1.22,
      seasonalityScale: 1.06,
      preferredHabitat: 'sea',
    }),
    'limestone-cenotes-v1': Object.freeze({
      generatorId: 'limestone-cenotes-v1',
      productivityScale: 1.18,
      migrationScale: 0.96,
      seasonalityScale: 0.88,
      preferredHabitat: 'land',
    }),
    'mangrove-deltas-v1': Object.freeze({
      generatorId: 'mangrove-deltas-v1',
      productivityScale: 1.3,
      migrationScale: 1.16,
      seasonalityScale: 0.86,
      preferredHabitat: 'land',
    }),
    'obsidian-steppes-v1': Object.freeze({
      generatorId: 'obsidian-steppes-v1',
      productivityScale: 0.7,
      migrationScale: 1.08,
      seasonalityScale: 1.18,
      preferredHabitat: 'land',
    }),
    'bioluminescent-fjords-v1': Object.freeze({
      generatorId: 'bioluminescent-fjords-v1',
      productivityScale: 1.16,
      migrationScale: 1.25,
      seasonalityScale: 1.12,
      preferredHabitat: 'sea',
    }),
    'redwood-calderas-v1': Object.freeze({
      generatorId: 'redwood-calderas-v1',
      productivityScale: 1.28,
      migrationScale: 1.04,
      seasonalityScale: 0.9,
      preferredHabitat: 'land',
    }),
  },
);

/**
 * Normalizes O'Neill Option B alternating `(Land + Window)` band pairs:
 * - even `bands: 6` -> `3` pairs (`3L+3W`)
 * - odd `bands: 3` -> `3` pairs (`3L+3W`)
 * - omitted/defaulted `bands` when `ends === 'caps'` and `generator === 'oneill-banded-v1'` -> `3` pairs
 * - open rings (`ends !== 'caps'`) or Option A (`bands < 2` on non-banded caps) -> `0` pairs
 */
export function oneillEcologyBandPairCount(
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
  return Math.min(MAX_ECOLOGY_OPTION_B_PAIRS, Math.max(1, pairs));
}

/**
 * Overflow-safe wrap of `(ts0, s)` into `[0, circumferenceM)` using `TILE_BASE_M`, staying finite
 * at extreme `ts0 = 1e305` and normalizing `-0 -> 0`.
 */
export function wrapEcologyAbsS(ts0: number, s: number, circumferenceM: number): number {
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
 * Returns `true` when circumferential coordinate `sM` (with optional fractional margin `marginFrac`)
 * sits inside an O'Neill Option B recessed glass window bay (`[0.5, 1.0)` of each Land+Window pair).
 */
export function isOneillOptionBWindowAtS(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator' | 'circumferenceM'> | null | undefined,
  sM: number,
  marginFrac = ONEILL_ECOLOGY_WINDOW_MARGIN_FRAC,
): boolean {
  const pairs = oneillEcologyBandPairCount(spec);
  if (pairs <= 0 || !spec) return false;
  const c = spec.circumferenceM;
  if (!Number.isFinite(c) || c <= 0 || !Number.isFinite(sM)) return false;
  const rawNorm = sM / c;
  const sNorm = Number.isFinite(rawNorm) ? floorMod(rawNorm, 1) : floorMod(sM, c) / c;
  if (!Number.isFinite(sNorm)) return false;
  const m = Number.isFinite(marginFrac) && marginFrac > 0 ? Math.min(0.2, marginFrac) : 0;
  const check = (u: number): boolean => floorMod(floorMod(u, 1) * pairs, 1) >= 0.5;
  return check(sNorm) || check(sNorm - m) || check(sNorm + m);
}

/**
 * Multi-tile precision helper returning `true` when `RingPos` sits inside an O'Neill Option B
 * structural glass window bay (or mullion margin) using overflow-safe `wrapEcologyAbsS`.
 */
export function isEcologyPosInOneillWindow(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator' | 'circumferenceM'> | null | undefined,
  pos: Pick<RingPos, 'ts0' | 's'> | null | undefined,
  marginFrac = ONEILL_ECOLOGY_WINDOW_MARGIN_FRAC,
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
  const c = spec.circumferenceM;
  if (!Number.isFinite(c) || c <= 0 || !Number.isFinite(pos.ts0) || !Number.isFinite(pos.s)) {
    return false;
  }
  return isOneillOptionBWindowAtS(spec, wrapEcologyAbsS(pos.ts0, pos.s, c), marginFrac);
}

/** Resolves the tailored `GeneratorEcologyProfile` for a generator ID (prototype-safe, neutral fallback). */
export function resolveGeneratorEcologyProfile(
  generatorId: string | null | undefined,
): GeneratorEcologyProfile {
  if (typeof generatorId !== 'string') return NEUTRAL_ECOLOGY_PROFILE;
  const key = generatorId.trim();
  if (key.length === 0) return NEUTRAL_ECOLOGY_PROFILE;
  const lower = key.toLowerCase();
  const found = resolveByLineage(GENERATOR_ECOLOGY_PROFILES, lower, 'generatorId');
  if (found) return found;
  return Object.freeze({
    generatorId: key,
    productivityScale: 1,
    migrationScale: 1,
    seasonalityScale: 1,
    preferredHabitat: 'land',
  });
}

/**
 * Resolves the effective `GeneratorEcologyProfile` for a `RingSpec`, inferring `'oneill-banded-v1'`
 * vs `'oneill-habitat-v1'` on closed cylinders with omitted `generator` and `'ring-v1'` on open rings.
 */
export function resolveEcologyProfileForSpec(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator'> | null | undefined,
): GeneratorEcologyProfile {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return NEUTRAL_ECOLOGY_PROFILE;
  if (typeof spec.generator === 'string' && spec.generator.trim().length > 0) {
    return resolveGeneratorEcologyProfile(spec.generator);
  }
  if (spec.ends === 'caps') {
    const rawBands = spec.bands;
    const hasBands = typeof rawBands === 'number' && Number.isFinite(rawBands) && rawBands >= 2;
    return resolveGeneratorEcologyProfile(hasBands ? 'oneill-banded-v1' : 'oneill-habitat-v1');
  }
  return NEUTRAL_ECOLOGY_PROFILE;
}

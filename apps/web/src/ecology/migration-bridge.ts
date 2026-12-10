// M3 Live Seasonal Migration Corridors & O'Neill Option B Ecology Bridge
// (`apps/web/src/ecology/migration-bridge.ts`).
// Strictly lazy-loaded behind `?flags=ecology` — zero default-bundle cost, zero per-poll
// heap allocations on `sampleWebEcologyMigrationInto`, and 100% Option B even `6`/odd `3`
// glass-strip honesty (`0` vegetation/growth/terrestrial migration over glass bays).
import { floorMod, type RingSpec } from '@arcward/core';
import {
  createEcologyMigrationFlow,
  type EcologyGrid,
  type EcologyMigrationFlow,
  listActiveMigrationCorridors,
  type MigrationCorridor,
  type SeasonForcing,
  type SeasonQuarter,
  sampleMigrationFlowInto,
} from '@arcward/worldgen';
import {
  classifyEcologyOptionBStrip,
  classifyEcologyOptionBStripAtNorm,
  ECOLOGY_GENERATOR_FLAVORS,
  type EcologyGeneratorFlavor,
  type EcologyOptionBStripInfo,
  hasCuratedEcologyGenerator,
  listEcologyFlavorGeneratorIds,
  resolveEcologyMigrationFlavor,
  resolveEcologyOptionBPairCount,
} from './flavor.ts';

/** Angular clearance margin (fraction of one Option B band pair) along land/glass seams. */
export const ECOLOGY_OPTION_B_MARGIN_FRAC = 0.015;

export type EcologyMigrationBearing =
  | 'spinward'
  | 'antispinward'
  | 'rimward'
  | 'hubward'
  | 'spinward-rimward'
  | 'spinward-hubward'
  | 'antispinward-rimward'
  | 'antispinward-hubward'
  | 'local';

export interface WebEcologyMigrationSummary {
  seasonQuarter: SeasonQuarter;
  headingRad: number;
  headingDeg: number;
  headingLabel: EcologyMigrationBearing;
  dirS: number;
  dirU: number;
  intensity: number;
  forageIndex: number;
  dominantSpeciesId: string | null;
  onOptionBGlass: boolean;
  activeCorridorCount: number;
}

const RAD_TO_DEG = 180 / Math.PI;

/**
 * Normalizes O'Neill Option B band pair count (`even 6 -> 3`, `odd 3 -> 3`, `0` for open rings
 * or Option A cylinders without window bands).
 */
export function optionBEcologyBandPairs(spec: RingSpec | null | undefined): number {
  return resolveEcologyOptionBPairCount(spec);
}

/**
 * Returns `true` when normalized circumferential position `sNorm ∈ [0, 1)` falls inside an
 * O'Neill Option B recessed glass window bay (including safety seam margin).
 */
export function isOneillOptionBEcologyWindow(
  spec: RingSpec | null | undefined,
  sNorm: number,
  marginFrac = ECOLOGY_OPTION_B_MARGIN_FRAC,
): boolean {
  const pairs = optionBEcologyBandPairs(spec);
  if (pairs <= 0 || !Number.isFinite(sNorm)) return false;
  const m = Math.max(0, Math.min(0.2, Number.isFinite(marginFrac) ? marginFrac : 0));
  const check = (u: number): boolean => floorMod(floorMod(u, 1) * pairs, 1) >= 0.5;
  return check(sNorm) || check(sNorm - m) || check(sNorm + m);
}

/** Maps a unit flow vector `(dirS, dirU)` + `intensity` into ring-native compass wording. */
export function formatMigrationBearing(
  dirS: number,
  dirU: number,
  intensity: number,
): EcologyMigrationBearing {
  if (!Number.isFinite(intensity) || intensity < 0.05) return 'local';
  const s = Number.isFinite(dirS) ? dirS : 0;
  const u = Number.isFinite(dirU) ? dirU : 0;
  const hasS = Math.abs(s) >= 0.35;
  const hasU = Math.abs(u) >= 0.35;
  if (hasS && hasU) {
    if (s >= 0 && u >= 0) return 'spinward-rimward';
    if (s >= 0 && u < 0) return 'spinward-hubward';
    if (s < 0 && u >= 0) return 'antispinward-rimward';
    return 'antispinward-hubward';
  }
  if (hasS) return s >= 0 ? 'spinward' : 'antispinward';
  if (hasU) return u >= 0 ? 'rimward' : 'hubward';
  return 'local';
}

/** Formats concise Migration HUD row text without allocating intermediate arrays. */
export function formatMigrationHudText(summary: Readonly<WebEcologyMigrationSummary>): string {
  if (!summary || typeof summary !== 'object') return 'steady';
  if (summary.onOptionBGlass) {
    return 'glass bay (structural)';
  }
  const safeIntensity = Number.isFinite(summary.intensity) ? summary.intensity : 0;
  if (safeIntensity < 0.05 || summary.headingLabel === 'local') {
    return `${summary.seasonQuarter || 'spring-bloom'} · steady`;
  }
  const pct = Math.round(Math.max(0, Math.min(1, safeIntensity)) * 100);
  const safeCorr =
    typeof summary.activeCorridorCount === 'number' && Number.isFinite(summary.activeCorridorCount)
      ? Math.max(0, Math.floor(summary.activeCorridorCount))
      : 0;
  return `${summary.headingLabel} ${pct}% (${safeCorr} corr)`;
}

/** Allocates a reusable `WebEcologyMigrationSummary` scratch struct. */
export function createWebEcologyMigrationSummary(): WebEcologyMigrationSummary {
  return {
    seasonQuarter: 'spring-bloom',
    headingRad: 0,
    headingDeg: 0,
    headingLabel: 'local',
    dirS: 1,
    dirU: 0,
    intensity: 0,
    forageIndex: 0,
    dominantSpeciesId: null,
    onOptionBGlass: false,
    activeCorridorCount: 0,
  };
}

/** Resets a `WebEcologyMigrationSummary` cleanly on ring swap or teardown. */
export function resetWebEcologyMigrationSummary(out: WebEcologyMigrationSummary): void {
  out.seasonQuarter = 'spring-bloom';
  out.headingRad = 0;
  out.headingDeg = 0;
  out.headingLabel = 'local';
  out.dirS = 1;
  out.dirU = 0;
  out.intensity = 0;
  out.forageIndex = 0;
  out.dominantSpeciesId = null;
  out.onOptionBGlass = false;
  out.activeCorridorCount = 0;
}

/**
 * Samples live `@arcward/worldgen` seasonal migration flow at `(sNorm, uNorm)` strictly in place
 * with zero heap allocations, honoring O'Neill Option B glass-bay exclusion.
 */
export function sampleWebEcologyMigrationInto(
  grid: Readonly<EcologyGrid>,
  spec: RingSpec,
  sNorm: number,
  uNorm: number,
  seasonForcing: Readonly<SeasonForcing>,
  activeCorridorCount: number,
  flowScratch: EcologyMigrationFlow,
  out: WebEcologyMigrationSummary,
): WebEcologyMigrationSummary {
  if (!out || typeof out !== 'object') {
    return createWebEcologyMigrationSummary();
  }
  if (!spec || typeof spec !== 'object' || !grid || !flowScratch) {
    resetWebEcologyMigrationSummary(out);
    return out;
  }
  const safeSNorm = Number.isFinite(sNorm) ? sNorm : 0;
  const safeUNorm = Number.isFinite(uNorm) ? uNorm : 0;
  const onOptionBGlass = isOneillOptionBEcologyWindow(spec, safeSNorm);
  const c = spec.circumferenceM;
  const halfW = spec.widthM * 0.5;
  const sM = Number.isFinite(c) && c > 0 ? floorMod(safeSNorm, 1) * c : 0;
  const uM = Number.isFinite(halfW) && halfW > 0 ? Math.max(-1, Math.min(1, safeUNorm)) * halfW : 0;

  sampleMigrationFlowInto(grid, sM, uM, flowScratch, {
    seasonForcing,
    ring: spec,
  });

  out.seasonQuarter = flowScratch.seasonQuarter;
  out.onOptionBGlass = onOptionBGlass;
  out.activeCorridorCount = Number.isFinite(activeCorridorCount)
    ? Math.max(0, Math.floor(activeCorridorCount))
    : 0;

  if (onOptionBGlass) {
    out.dirS = 1;
    out.dirU = 0;
    out.headingRad = 0;
    out.headingDeg = 0;
    out.headingLabel = 'local';
    out.intensity = 0;
    out.forageIndex = 0;
    out.dominantSpeciesId = null;
    return out;
  }

  const intensity = Number.isFinite(flowScratch.intensity)
    ? Math.max(0, Math.min(1, flowScratch.intensity))
    : 0;
  const forageIndex = Number.isFinite(flowScratch.forageIndex)
    ? Math.max(0, Math.min(1, flowScratch.forageIndex))
    : 0;
  const headingRad = Number.isFinite(flowScratch.headingRad) ? flowScratch.headingRad : 0;
  const headingDeg = floorMod(headingRad * RAD_TO_DEG, 360);

  out.dirS = Number.isFinite(flowScratch.dirS) ? flowScratch.dirS : 1;
  out.dirU = Number.isFinite(flowScratch.dirU) ? flowScratch.dirU : 0;
  out.headingRad = headingRad;
  out.headingDeg = headingDeg;
  out.headingLabel = formatMigrationBearing(out.dirS, out.dirU, intensity);
  out.intensity = intensity;
  out.forageIndex = forageIndex;
  out.dominantSpeciesId =
    flowScratch.dominantSpeciesId && flowScratch.dominantSpeciesId.length > 0
      ? flowScratch.dominantSpeciesId
      : null;
  return out;
}

/**
 * Computes active seasonal migration corridors for `grid` & `spec` excluding O'Neill Option B
 * structural glass bays for terrestrial corridors.
 */
export function computeWebMigrationCorridors(
  grid: Readonly<EcologyGrid>,
  spec: RingSpec,
  seasonForcing: Readonly<SeasonForcing>,
  maxCorridors = 8,
): readonly MigrationCorridor[] {
  const safeMax = Math.max(
    1,
    Math.min(32, Number.isFinite(maxCorridors) ? Math.floor(maxCorridors) : 8),
  );
  try {
    return listActiveMigrationCorridors(grid, {
      maxCorridors: safeMax,
      seasonForcing,
      ring: spec,
    });
  } catch {
    return [];
  }
}

export {
  classifyEcologyOptionBStrip,
  classifyEcologyOptionBStripAtNorm,
  createEcologyMigrationFlow,
  ECOLOGY_GENERATOR_FLAVORS,
  type EcologyGeneratorFlavor,
  type EcologyOptionBStripInfo,
  hasCuratedEcologyGenerator,
  listEcologyFlavorGeneratorIds,
  resolveEcologyMigrationFlavor,
  resolveEcologyOptionBPairCount,
};

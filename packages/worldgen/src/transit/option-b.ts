// O'Neill Option B glass-strip exclusion & Land-Strip anchoring for ring-wide transit
// (`packages/worldgen/src/transit/option-b.ts`, M3/M4/M6 Multi-Habitat Transit).
// Pure @arcward/detmath + @arcward/core arithmetic, zero per-call heap allocations on hot paths,
// and 100% identity bypass for open rings & Option A cylinders so golden/WASM parity stays bit-exact.
import { floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { clamp } from '@arcward/detmath';

/** Classic Island Three Option B alternating land/window pair count (`6` strips -> `3L+3W`). */
const DEFAULT_OPTION_B_BAND_PAIRS = 3;

/**
 * Phase half-width margin around Option B land/window boundaries (`2.5%` of each land+window pair),
 * matching `BAND_MULLION_HALF_PHASE` in `oneill-banded-v1.ts` so transit hubs and undercroft
 * vaults never spawn on transparent glazing or structural mullion sills.
 */
export const TRANSIT_ONEILL_SEAM_MARGIN_PHASE = 0.025;

/** Extra phase inset past the mullion seam when snapping a glass-bay anchor onto a Land Strip. */
const SNAP_INSET_PHASE = 0.02;

/**
 * Resolves the active O'Neill Option B alternating land/window pair count for transit placement:
 * - Open rings (`ends !== 'caps'`): `0` (Option B exclusion inactive).
 * - Even `bands >= 2` (canonical `ring-spec.ts` contract, e.g. `6` -> `3` pairs of `3L+3W`).
 * - Odd `bands >= 3` (defensive pair-count compatibility, e.g. `3` -> `3` pairs of `3L+3W`).
 * - `bands <= 1` or omitted: `3` pairs when `generator === 'oneill-banded-v1'`, else `0` (Option A).
 */
export function resolveTransitOptionBBandPairs(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator'> | null | undefined,
): number {
  if (spec?.ends !== 'caps') return 0;
  const isBandedGen = spec.generator === 'oneill-banded-v1';
  const raw = spec.bands;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const n = Math.floor(raw);
    if (n <= 1) return isBandedGen ? DEFAULT_OPTION_B_BAND_PAIRS : 0;
    const pairs = n % 2 === 0 ? n / 2 : n;
    return Math.min(12, Math.max(1, pairs));
  }
  return isBandedGen ? DEFAULT_OPTION_B_BAND_PAIRS : 0;
}

/**
 * Allocation-free check whether normalized circumferential coordinate `sNorm` lies inside an
 * O'Neill Option B transparent glass strip (`phase >= 0.5`) or its structural mullion seam margin
 * (`phase < seamMargin` or `phase >= 0.5 - seamMargin`).
 */
export function isTransitPhaseInOptionBWindow(
  sNorm: number,
  bandPairs: number,
  seamMarginPhase = TRANSIT_ONEILL_SEAM_MARGIN_PHASE,
): boolean {
  if (bandPairs <= 0) return false;
  if (!Number.isFinite(sNorm)) return true;
  const margin = Number.isFinite(seamMarginPhase) ? clamp(seamMarginPhase, 0, 0.2) : 0;
  const sFrac = floorMod(sNorm, 1);
  const phase = floorMod(sFrac * bandPairs, 1);
  return phase >= 0.5 - margin || phase < margin;
}

/**
 * True when continuous circumferential position `absSM` lies inside an O'Neill Option B
 * transparent glass strip or structural mullion seam margin for `spec`.
 */
export function isTransitPosInOneillOptionBWindow(
  spec: Pick<RingSpec, 'circumferenceM' | 'ends' | 'bands' | 'generator'> | null | undefined,
  absSM: number,
  seamMarginPhase = TRANSIT_ONEILL_SEAM_MARGIN_PHASE,
): boolean {
  const pairs = resolveTransitOptionBBandPairs(spec);
  if (pairs <= 0) return false;
  const C = spec?.circumferenceM ?? 0;
  if (!Number.isFinite(C) || C <= 0 || !Number.isFinite(absSM)) return true;
  const sNorm = floorMod(absSM, C) / C;
  return isTransitPhaseInOptionBWindow(sNorm, pairs, seamMarginPhase);
}

/**
 * Multi-tile `RingPos` (`ts0 * TILE_BASE_M + s`) Option B window-bay check,
 * wrapping around `spec.circumferenceM` via `floorMod`.
 */
export function isTransitRingPosInOneillOptionBWindow(
  spec: Pick<RingSpec, 'circumferenceM' | 'ends' | 'bands' | 'generator'> | null | undefined,
  pos: Pick<RingPos, 'ts0' | 's'> | null | undefined,
  seamMarginPhase = TRANSIT_ONEILL_SEAM_MARGIN_PHASE,
): boolean {
  const pairs = resolveTransitOptionBBandPairs(spec);
  if (pairs <= 0) return false;
  if (!pos || !Number.isFinite(pos.ts0) || !Number.isFinite(pos.s)) return true;
  return isTransitPosInOneillOptionBWindow(spec, pos.ts0 * TILE_BASE_M + pos.s, seamMarginPhase);
}

/**
 * Deterministically snaps any Option B glass-strip or mullion-seam circumferential coordinate
 * `absSM` along the shortest cylindrical arc onto the nearest solid Land Strip interior
 * (`[margin + inset, 0.5 - margin - inset]`). Returns wrapped `absSM` unchanged for open rings,
 * Option A cylinders, and coordinates already safely inside a Land Strip.
 */
export function snapTransitAbsSToOneillLandStrip(
  spec: Pick<RingSpec, 'circumferenceM' | 'ends' | 'bands' | 'generator'> | null | undefined,
  absSM: number,
  seamMarginPhase = TRANSIT_ONEILL_SEAM_MARGIN_PHASE,
): number {
  const C = spec?.circumferenceM ?? 0;
  if (!Number.isFinite(C) || C <= 0 || !Number.isFinite(absSM)) return 0;
  const wrapped = absSM >= 0 && absSM < C ? absSM : floorMod(absSM, C);
  const pairs = resolveTransitOptionBBandPairs(spec);
  if (pairs <= 0) return wrapped;

  const margin = Number.isFinite(seamMarginPhase) ? clamp(seamMarginPhase, 0, 0.2) : 0;
  const sFrac = wrapped / C;
  const scaled = sFrac * pairs;
  const pairIdx = Math.floor(scaled);
  const phase = scaled - pairIdx;

  if (phase >= margin && phase < 0.5 - margin) {
    return wrapped;
  }

  const safeLow = Math.min(0.25, margin + SNAP_INSET_PHASE);
  const safeHigh = Math.max(0.25, 0.5 - margin - SNAP_INSET_PHASE);
  let targetScaled: number;
  if (phase < margin) {
    targetScaled = pairIdx + safeLow;
  } else if (phase < 0.75) {
    targetScaled = pairIdx + safeHigh;
  } else {
    targetScaled = pairIdx + 1 + safeLow;
  }
  return floorMod(targetScaled / pairs, 1) * C;
}

/** Maximum circumferential displacement (metres) a glass-strip anchor can snap onto land. */
export function maxTransitOptionBSnapM(circumferenceM: number, bandPairs: number): number {
  if (bandPairs <= 0 || !Number.isFinite(circumferenceM) || circumferenceM <= 0) return 0;
  return (0.3 / bandPairs) * circumferenceM;
}

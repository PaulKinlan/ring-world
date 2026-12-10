// O'Neill Option B glass-strip exclusion & Land-Strip anchoring for ring-wide transit
// (`packages/worldgen/src/transit/option-b.ts`, M3/M4/M6 Multi-Habitat Transit).
// Pure @arcward/detmath + @arcward/core arithmetic, zero per-call heap allocations on hot paths,
// and 100% identity bypass for open rings & Option A cylinders so golden/WASM parity stays bit-exact.
import { floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { clamp } from '@arcward/detmath';

/** Classic Island Three Option B alternating land/window pair count (`6` strips -> `3L+3W`). */
const DEFAULT_OPTION_B_BAND_PAIRS = 3;

/** Maximum alternating O'Neill Option B land/window pair count honored by transit placement. */
export const MAX_TRANSIT_OPTION_B_PAIRS = 12;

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
  if (!spec || typeof spec !== 'object' || Array.isArray(spec) || spec.ends !== 'caps') return 0;
  const isBandedGen =
    typeof spec.generator === 'string' &&
    spec.generator.trim().toLowerCase() === 'oneill-banded-v1';
  const raw = spec.bands;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const n = Math.floor(raw);
    if (n <= 1) return isBandedGen ? DEFAULT_OPTION_B_BAND_PAIRS : 0;
    const pairs = n % 2 === 0 ? n / 2 : n;
    return Math.min(MAX_TRANSIT_OPTION_B_PAIRS, Math.max(1, pairs));
  }
  return isBandedGen ? DEFAULT_OPTION_B_BAND_PAIRS : 0;
}

/**
 * Overflow- and precision-safe wrap of `(ts0, s)` into `[0, circumferenceM)` using `TILE_BASE_M`,
 * staying exact at extreme `ts0 = 1e305` and normalizing `-0 -> 0`.
 */
export function wrapTransitAbsS(ts0: number, s: number, circumferenceM: number): number {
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
 * Allocation-free check whether normalized circumferential coordinate `sNorm` lies inside an
 * O'Neill Option B transparent glass strip (`phase >= 0.5`) or its structural mullion seam margin
 * (`phase < seamMargin` or `phase >= 0.5 - seamMargin`).
 */
export function isTransitPhaseInOptionBWindow(
  sNorm: number,
  bandPairs: number,
  seamMarginPhase = TRANSIT_ONEILL_SEAM_MARGIN_PHASE,
): boolean {
  if (!Number.isFinite(bandPairs) || bandPairs <= 0) return false;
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
 * Multi-tile `RingPos` Option B window-bay check using precision-safe `wrapTransitAbsS`.
 */
export function isTransitRingPosInOneillOptionBWindow(
  spec: Pick<RingSpec, 'circumferenceM' | 'ends' | 'bands' | 'generator'> | null | undefined,
  pos: Pick<RingPos, 'ts0' | 's'> | null | undefined,
  seamMarginPhase = TRANSIT_ONEILL_SEAM_MARGIN_PHASE,
): boolean {
  const pairs = resolveTransitOptionBBandPairs(spec);
  if (pairs <= 0) return false;
  if (
    !pos ||
    typeof pos !== 'object' ||
    Array.isArray(pos) ||
    !Number.isFinite(pos.ts0) ||
    !Number.isFinite(pos.s)
  ) {
    return true;
  }
  const C = spec?.circumferenceM ?? 0;
  if (!Number.isFinite(C) || C <= 0) return true;
  const wrappedS = wrapTransitAbsS(pos.ts0, pos.s, C);
  return isTransitPhaseInOptionBWindow(wrappedS / C, pairs, seamMarginPhase);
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
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return 0;
  const C = spec.circumferenceM ?? 0;
  if (!Number.isFinite(C) || C <= 0 || !Number.isFinite(absSM)) return 0;
  const rawWrapped = absSM >= 0 && absSM < C ? absSM : floorMod(absSM, C);
  const wrapped = rawWrapped === 0 ? 0 : rawWrapped;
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
  const snapped = floorMod(targetScaled / pairs, 1) * C;
  return snapped === 0 ? 0 : snapped;
}

/** Maximum circumferential displacement (metres) a glass-strip anchor can snap onto land. */
export function maxTransitOptionBSnapM(circumferenceM: number, bandPairs: number): number {
  if (
    !Number.isFinite(bandPairs) ||
    bandPairs <= 0 ||
    !Number.isFinite(circumferenceM) ||
    circumferenceM <= 0
  ) {
    return 0;
  }
  return (0.3 / bandPairs) * circumferenceM;
}

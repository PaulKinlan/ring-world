// Pure leaf O'Neill Option B (3L+3W) & sterile vacuum/wrecked habitat helpers for
// `sim/weather-terminator`. Zero circular imports (depends only on `@arcward/core`).
import { floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';

export const TERMINATOR_ONEILL_WINDOW_MARGIN_FRAC = 0.015;
const TERMINATOR_VACUUM_DENSITY_THRESHOLD = 0.08;

/**
 * Normalizes O'Neill Option B land/window pair count (`3` for even `bands: 6`, odd `bands: 3`,
 * or defaulted `ends === 'caps'` + `generator === 'oneill-banded-v1'` with omitted/non-finite
 * `bands`), returning `0` on open Ringworlds and explicit Option A (`bands < 2`) cylinders.
 */
export function resolveTerminatorOptionBBandPairs(
  ring:
    | (Pick<RingSpec, 'ends' | 'bands'> & Partial<Pick<RingSpec, 'generator'>>)
    | null
    | undefined,
): number {
  if (ring?.ends !== 'caps') return 0;
  const rawBands = ring.bands;
  if (typeof rawBands === 'number' && Number.isFinite(rawBands)) {
    if (rawBands < 2) return 0;
    const b = Math.floor(rawBands);
    return b % 2 === 0 ? Math.min(12, Math.floor(b / 2)) : Math.min(12, b);
  }
  return typeof ring.generator === 'string' &&
    ring.generator.trim().toLowerCase() === 'oneill-banded-v1'
    ? 3
    : 0;
}

/**
 * True when `ring` cannot sustain surface terminator weather (airless vacuum
 * `atmosphere.density < 0.08` or `'wrecked'` hulk condition).
 */
export function isTerminatorRingVacuumOrWrecked(
  ring: Partial<Pick<RingSpec, 'atmosphere' | 'condition'>> | null | undefined,
): boolean {
  if (!ring || typeof ring !== 'object' || Array.isArray(ring)) return false;
  if (ring.condition === 'wrecked') return true;
  const density = ring.atmosphere?.density;
  if (
    typeof density === 'number' &&
    Number.isFinite(density) &&
    density < TERMINATOR_VACUUM_DENSITY_THRESHOLD
  ) {
    return true;
  }
  return false;
}

/**
 * True when circumferential distance `absSM` falls inside an O'Neill Option B transparent window
 * strip (or within `marginFrac` of a retaining-wall seam). Strictly `false` on open rings and
 * explicit Option A cylinders.
 */
export function isTerminatorWindowStripS(
  ring:
    | (Pick<RingSpec, 'circumferenceM' | 'ends' | 'bands'> & Partial<Pick<RingSpec, 'generator'>>)
    | null
    | undefined,
  absSM: number,
  marginFrac = TERMINATOR_ONEILL_WINDOW_MARGIN_FRAC,
): boolean {
  if (!ring || !Number.isFinite(absSM)) return false;
  const pairs = resolveTerminatorOptionBBandPairs(ring);
  if (pairs <= 0) return false;
  const C = ring.circumferenceM;
  if (!Number.isFinite(C) || C <= 0) return false;
  const safeMargin = Number.isFinite(marginFrac)
    ? Math.max(0, Math.min(0.24, marginFrac))
    : TERMINATOR_ONEILL_WINDOW_MARGIN_FRAC;
  const sNorm = floorMod(absSM / C, 1);
  const check = (u: number): boolean => floorMod(floorMod(u, 1) * pairs, 1) >= 0.5;
  return check(sNorm) || check(sNorm - safeMargin) || check(sNorm + safeMargin);
}

/**
 * Overflow-safe multi-tile Option B glass-bay test for a `RingPos` (pre-wrapping `pos.ts0` modulo
 * `circumferenceM / TILE_BASE_M` so extreme tile coordinates never overflow `f64`).
 */
export function isTerminatorPosInOptionBWindow(
  ring:
    | (Pick<RingSpec, 'circumferenceM' | 'ends' | 'bands'> & Partial<Pick<RingSpec, 'generator'>>)
    | null
    | undefined,
  pos: Readonly<RingPos> | null | undefined,
  marginFrac = TERMINATOR_ONEILL_WINDOW_MARGIN_FRAC,
): boolean {
  if (!ring || !pos || typeof pos !== 'object' || Array.isArray(pos)) return false;
  if (!Number.isFinite(pos.ts0) || !Number.isFinite(pos.s)) return false;
  const C = ring.circumferenceM;
  if (!Number.isFinite(C) || C <= 0) return false;
  const pairs = resolveTerminatorOptionBBandPairs(ring);
  if (pairs <= 0) return false;
  const tiles = C / TILE_BASE_M;
  const sAbs =
    Number.isInteger(tiles) && tiles > 0
      ? floorMod(floorMod(pos.ts0, tiles) * TILE_BASE_M + floorMod(pos.s, C), C)
      : floorMod(floorMod(floorMod(pos.ts0, C) * TILE_BASE_M, C) + floorMod(pos.s, C), C);
  if (!Number.isFinite(sAbs)) return false;
  return isTerminatorWindowStripS(ring, sAbs, marginFrac);
}

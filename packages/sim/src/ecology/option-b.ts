// Pure leaf O'Neill Option B (3L+3W) & vacuum/wrecked-hulk sterility helpers for `sim/ecology`.
// Zero circular imports (depends only on `@arcward/core`).
import { floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';

const ECOLOGY_OPTION_B_WINDOW_MARGIN = 0.04;
const ECOLOGY_VACUUM_DENSITY_THRESHOLD = 0.08;

/**
 * Normalizes O'Neill Option B land/window pair count (`3` for even `bands: 6`, odd `bands: 3`,
 * or defaulted `ends === 'caps'` + `generator === 'oneill-banded-v1'` with omitted/non-finite
 * `bands`), returning `0` on open Ringworlds and explicit Option A (`bands < 2`) cylinders.
 */
export function resolveEcologyOptionBBandPairs(
  ring:
    | (Pick<RingSpec, 'ends' | 'bands'> & Partial<Pick<RingSpec, 'generator'>>)
    | null
    | undefined,
): number {
  if (ring?.ends !== 'caps') return 0;
  const raw = ring.bands;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    if (raw < 2) return 0;
    const n = Math.floor(raw);
    return n % 2 === 0 ? Math.min(12, Math.floor(n / 2)) : Math.min(12, n);
  }
  return typeof ring.generator === 'string' &&
    ring.generator.trim().toLowerCase() === 'oneill-banded-v1'
    ? 3
    : 0;
}

/**
 * True when `ring` cannot sustain surface biosphere life (airless vacuum `atmosphere.density < 0.08`
 * or `'wrecked'` hulk condition).
 */
export function isEcologyRingSterile(
  ring: Partial<Pick<RingSpec, 'atmosphere' | 'condition'>> | null | undefined,
): boolean {
  if (!ring || typeof ring !== 'object' || Array.isArray(ring)) return false;
  if (ring.condition === 'wrecked') return true;
  const density = ring.atmosphere?.density;
  if (
    typeof density === 'number' &&
    Number.isFinite(density) &&
    density < ECOLOGY_VACUUM_DENSITY_THRESHOLD
  ) {
    return true;
  }
  return false;
}

/**
 * Zero-allocation Option B glass-bay test from already-normalized circumferential coordinate
 * `sNorm` in `[0, 1)`. Strictly `false` on open rings and Option A cylinders.
 */
export function isEcologyNormSInOptionBWindow(
  ring:
    | (Pick<RingSpec, 'ends' | 'bands'> & Partial<Pick<RingSpec, 'generator'>>)
    | null
    | undefined,
  sNorm: number,
  margin = ECOLOGY_OPTION_B_WINDOW_MARGIN,
): boolean {
  if (!ring || !Number.isFinite(sNorm)) return false;
  const pairs = resolveEcologyOptionBBandPairs(ring);
  if (pairs <= 0) return false;
  const safeMargin = Number.isFinite(margin)
    ? Math.max(0, Math.min(0.24, margin))
    : ECOLOGY_OPTION_B_WINDOW_MARGIN;
  const f = floorMod(sNorm, 1);
  const p = floorMod(f * pairs, 1);
  return p >= 0.5 - safeMargin || p < safeMargin;
}

/**
 * Overflow-safe multi-tile Option B glass-bay test for a `RingPos` (pre-wrapping `pos.ts0` modulo
 * `circumferenceM / TILE_BASE_M` so extreme tile coordinates never overflow `f64`).
 */
export function isEcologyPosInOptionBWindow(
  ring:
    | (Pick<RingSpec, 'circumferenceM' | 'ends' | 'bands'> & Partial<Pick<RingSpec, 'generator'>>)
    | null
    | undefined,
  pos: Readonly<RingPos> | null | undefined,
  margin = ECOLOGY_OPTION_B_WINDOW_MARGIN,
): boolean {
  if (!ring || !pos || typeof pos !== 'object' || Array.isArray(pos)) return false;
  if (!Number.isFinite(pos.ts0) || !Number.isFinite(pos.s)) return false;
  const C = ring.circumferenceM;
  if (!Number.isFinite(C) || C <= 0) return false;
  const pairs = resolveEcologyOptionBBandPairs(ring);
  if (pairs <= 0) return false;
  const tiles = C / TILE_BASE_M;
  const sAbs =
    Number.isInteger(tiles) && tiles > 0
      ? floorMod(floorMod(pos.ts0, tiles) * TILE_BASE_M + floorMod(pos.s, C), C)
      : floorMod(floorMod(floorMod(pos.ts0, C) * TILE_BASE_M, C) + floorMod(pos.s, C), C);
  if (!Number.isFinite(sAbs)) return false;
  return isEcologyNormSInOptionBWindow(ring, sAbs / C, margin);
}

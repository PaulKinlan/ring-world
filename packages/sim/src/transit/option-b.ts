// Pure leaf O'Neill Option B 3L+3W Land-Strip safety helpers for `@arcward/sim/transit`.
// Zero hot-path allocations, overflow-safe multi-tile `ts0` wrap, zero circular imports.
import { floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { isFiniteRingPos } from '../player/capsule.ts';

const DEFAULT_OPTION_B_PAIR_COUNT = 3;
const OPTION_B_MARGIN = 0.04;
const INV_TILE_BASE = 1 / TILE_BASE_M;

function isOneillBandedGenerator(generator: unknown): boolean {
  return typeof generator === 'string' && generator.trim().toLowerCase() === 'oneill-banded-v1';
}

function safeWrappedAbsS(pos: Readonly<RingPos>, circumferenceM: number): number {
  const tilesPerRing = circumferenceM / TILE_BASE_M;
  if (Number.isInteger(tilesPerRing) && tilesPerRing > 0) {
    const wrappedTs0 = floorMod(pos.ts0, tilesPerRing);
    const wrappedS = floorMod(pos.s, circumferenceM);
    const wrapped = floorMod(wrappedTs0 * TILE_BASE_M + wrappedS, circumferenceM);
    if (Number.isFinite(wrapped)) return wrapped;
  }
  const ts0Mod = floorMod(pos.ts0, circumferenceM);
  const sMod = floorMod(pos.s, circumferenceM);
  const tileTerm = floorMod(ts0Mod * TILE_BASE_M, circumferenceM);
  return floorMod(tileTerm + sMod, circumferenceM);
}

/**
 * Normalizes O'Neill Option B land/window pair count (`3` for even `bands: 6`, odd `bands: 3`,
 * or omitted/non-finite `bands` on `ends === 'caps'` + `generator === 'oneill-banded-v1'`),
 * returning `0` on open Ringworlds and solid Option A cylinders (`bands < 2`).
 */
export function resolveTransitOptionBBandPairs(
  ring:
    | (Pick<RingSpec, 'ends' | 'bands'> & Partial<Pick<RingSpec, 'generator'>>)
    | null
    | undefined,
): number {
  if (ring?.ends !== 'caps') return 0;
  const raw = ring.bands;
  if (raw === undefined || raw === null || (typeof raw === 'number' && !Number.isFinite(raw))) {
    return isOneillBandedGenerator(ring.generator) ? DEFAULT_OPTION_B_PAIR_COUNT : 0;
  }
  if (typeof raw !== 'number' || raw < 2) return 0;
  const n = Math.floor(raw);
  return n % 2 === 0 ? Math.min(12, Math.floor(n / 2)) : Math.min(12, n);
}

/**
 * True when `pos` sits inside an O'Neill Option B transparent window strip (`p >= 0.46` or
 * `p < 0.04` retaining-wall seam margin). Strictly `false` on open rings, Option A cylinders,
 * and non-finite positions.
 */
export function isTransitPosOnOptionBWindow(
  ring:
    | (Pick<RingSpec, 'circumferenceM' | 'ends' | 'bands'> & Partial<Pick<RingSpec, 'generator'>>)
    | null
    | undefined,
  pos: Readonly<RingPos> | null | undefined,
  margin = OPTION_B_MARGIN,
): boolean {
  if (!ring || !pos || !isFiniteRingPos(pos)) return false;
  const pairs = resolveTransitOptionBBandPairs(ring);
  if (pairs <= 0 || !Number.isFinite(ring.circumferenceM) || ring.circumferenceM <= 0) {
    return false;
  }
  const wrapped = safeWrappedAbsS(pos, ring.circumferenceM);
  if (!Number.isFinite(wrapped)) return false;
  const safeMargin = Number.isFinite(margin)
    ? Math.max(0, Math.min(0.24, margin))
    : OPTION_B_MARGIN;
  const f = wrapped / ring.circumferenceM;
  const p = floorMod(f * pairs, 1);
  return p >= 0.5 - safeMargin || p < safeMargin;
}

/**
 * Zero-allocation projection keeping rim-wall / tube transit stops strictly on habitable
 * Option B Land Strips (`phase = 0.25`). Returns `true` when `out` was nudged off glass.
 */
export function snapTransitStopToLandStripInto(
  ring:
    | (Pick<RingSpec, 'circumferenceM' | 'ends' | 'bands'> & Partial<Pick<RingSpec, 'generator'>>)
    | null
    | undefined,
  pos: Readonly<RingPos>,
  out: RingPos,
): boolean {
  if (!out || typeof out !== 'object') return false;
  if (!pos || typeof pos !== 'object' || Array.isArray(pos)) {
    out.ts0 = 0;
    out.s = 0;
    out.u = 0;
    out.h = 0;
    return false;
  }
  out.ts0 = pos.ts0;
  out.s = pos.s;
  out.u = pos.u;
  out.h = pos.h;
  if (!ring || !isFiniteRingPos(pos)) return false;
  const pairs = resolveTransitOptionBBandPairs(ring);
  const C = ring.circumferenceM;
  if (pairs <= 0 || !Number.isFinite(C) || C <= 0) return false;
  const wrapped = safeWrappedAbsS(pos, C);
  if (!Number.isFinite(wrapped)) return false;
  const scaled = (wrapped / C) * pairs;
  const pairIdx = Math.floor(scaled);
  const phase = scaled - pairIdx;
  if (phase >= 0.06 && phase <= 0.44) return false;
  const targetPair = phase > 0.75 ? (pairIdx + 1) % pairs : pairIdx;
  const safeAbsS = floorMod(((targetPair + 0.25) / pairs) * C, C);
  const ts0 = Math.floor(safeAbsS * INV_TILE_BASE);
  out.ts0 = ts0;
  out.s = safeAbsS - ts0 * TILE_BASE_M;
  return true;
}

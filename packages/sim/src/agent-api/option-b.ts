// Pure O'Neill Option B skylight-band exclusion and overflow-safe arc helpers for `@arcward/sim`
// agent-api spatial awareness, local grid, and autopilot (Lens 4 Phase 1A, #2219).
// Imports ONLY `@arcward/core` so zero circular dependencies exist inside `packages/sim/src/agent-api`.
import { deltaPosS, floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';

const MAX_OPTION_B_BAND_PAIRS = 12;
const DIRECT_DELTA_MAX_TS0 = 1e11;
const DIRECT_DELTA_MAX_S = 1e12;

/**
 * Resolves O'Neill Option B alternating Land/Window strip pair count (`3` for `3L+3W`),
 * normalizing explicit even (`6`), odd (`3`), and defaulted/non-finite `bands` on
 * `ends === 'caps'` + trimmed lowercase `'oneill-banded-v1'`. Returns `0` for open rings
 * and explicit Option A cylinders (`bands < 2`).
 */
export function resolveAgentOptionBBandPairs(
  ring: Pick<RingSpec, 'ends' | 'bands' | 'generator'> | null | undefined,
): number {
  if (!ring || typeof ring !== 'object' || ring.ends !== 'caps') return 0;
  const raw = ring.bands;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    if (raw < 2) return 0;
    const n = Math.floor(raw);
    const pairs = n % 2 === 0 ? n / 2 : n;
    return Math.max(1, Math.min(MAX_OPTION_B_BAND_PAIRS, pairs));
  }
  const gen = typeof ring.generator === 'string' ? ring.generator.trim().toLowerCase() : '';
  return gen === 'oneill-banded-v1' ? 3 : 0;
}

/**
 * Overflow-safe wrapped circumferential coordinate in `[0, circumferenceM)`.
 * Wraps `pos.ts0` and `pos.s / TILE_BASE_M` modulo `tiles = circumferenceM / TILE_BASE_M`
 * independently so extreme tile indices (e.g. `1e308`) never overflow `ts0 * TILE_BASE_M` to `NaN`.
 */
export function wrapAgentAbsS(pos: Readonly<RingPos>, circumferenceM: number): number {
  if (!Number.isFinite(circumferenceM) || circumferenceM <= 0) return 0;
  const tiles = circumferenceM / TILE_BASE_M;
  if (!(tiles > 0) || !Number.isFinite(tiles)) return 0;
  const modTs0 = floorMod(pos.ts0, tiles);
  const modS = floorMod(pos.s / TILE_BASE_M, tiles);
  const wrappedTiles = floorMod(modTs0 + modS, tiles);
  const abs = wrappedTiles * TILE_BASE_M;
  if (!Number.isFinite(abs) || abs < 0 || abs >= circumferenceM) return 0;
  return abs === 0 ? 0 : abs;
}

/**
 * Overflow-safe shortest signed circumferential delta from `a` to `b` in `(-C/2, C/2]`.
 * Uses `@arcward/core`'s `deltaPosS` directly on normal-range coordinates for exact parity,
 * falling back to `wrapAgentAbsS` on extreme `ts0`/`s` magnitudes or non-quantized circumferences.
 */
export function wrapAgentDeltaS(
  a: Readonly<RingPos>,
  b: Readonly<RingPos>,
  circumferenceM: number,
): number {
  if (!Number.isFinite(circumferenceM) || circumferenceM <= 0) return Number.NaN;
  if (
    Math.abs(a.ts0) <= DIRECT_DELTA_MAX_TS0 &&
    Math.abs(b.ts0) <= DIRECT_DELTA_MAX_TS0 &&
    Math.abs(a.s) <= DIRECT_DELTA_MAX_S &&
    Math.abs(b.s) <= DIRECT_DELTA_MAX_S
  ) {
    try {
      const ds = deltaPosS(a, b, circumferenceM);
      if (Number.isFinite(ds)) return ds;
    } catch {
      // Fall through to overflow-safe modular wrap when circumferenceM is non-quantized.
    }
  }
  const sa = wrapAgentAbsS(a, circumferenceM);
  const sb = wrapAgentAbsS(b, circumferenceM);
  const halfC = circumferenceM * 0.5;
  let d = floorMod(sb - sa + halfC, circumferenceM) - halfC;
  if (d <= -halfC) d += circumferenceM;
  if (d > halfC) d -= circumferenceM;
  return d === 0 ? 0 : d;
}

/**
 * Returns `true` when `pos` falls on an O'Neill Option B transparent glass skylight strip
 * (`stripIdx % 2 === 1`). Always `false` on open rings and Option A cylinders.
 */
export function isAgentPosOnOptionBWindow(
  ring: Pick<RingSpec, 'ends' | 'bands' | 'generator' | 'circumferenceM'> | null | undefined,
  pos: Readonly<RingPos> | null | undefined,
): boolean {
  if (!ring || !pos || typeof pos !== 'object' || Array.isArray(pos)) return false;
  const pairs = resolveAgentOptionBBandPairs(ring);
  const C = ring.circumferenceM;
  if (pairs <= 0 || !Number.isFinite(C) || C <= 0) return false;
  if (!Number.isFinite(pos.ts0) || !Number.isFinite(pos.s)) return false;
  const stripCount = pairs * 2;
  const sNorm = wrapAgentAbsS(pos, C) / C;
  const stripIdx = floorMod(Math.floor(sNorm * stripCount), stripCount);
  return stripIdx % 2 === 1;
}

// Pure O'Neill Option B skylight-band exclusion, overflow-safe float64 arc wrapping,
// and sector-label hygiene for `@arcward/sim` ring-wide player presence (#1495, #2049).
// Imports ONLY `@arcward/core` so zero circular dependencies exist inside `packages/sim/src/presence`.
import { deltaPosS, floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';

const MAX_OPTION_B_BAND_PAIRS = 12;
const DIRECT_DELTA_MAX_TS0 = 1e11;
const DIRECT_DELTA_MAX_S = 1e12;

/**
 * Resolves O'Neill Option B alternating Land/Window strip pair count (`3` for `3L+3W`),
 * normalizing explicit even (`6`), odd (`3`), and defaulted/non-finite `bands` on
 * `ends === 'caps'` + `oneill-banded-v1`. Returns `0` for open rings and Option A (`bands < 2`).
 */
export function resolvePresenceOptionBBandPairs(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator'> | null | undefined,
): number {
  if (!spec || typeof spec !== 'object' || spec.ends !== 'caps') return 0;
  const raw = spec.bands;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    if (raw < 2) return 0;
    const n = Math.floor(raw);
    const pairs = n % 2 === 0 ? n / 2 : n;
    return Math.max(1, Math.min(MAX_OPTION_B_BAND_PAIRS, pairs));
  }
  const gen = typeof spec.generator === 'string' ? spec.generator.trim().toLowerCase() : '';
  return gen === 'oneill-banded-v1' ? 3 : 0;
}

/**
 * Returns `true` when normalized circumference coordinate `sNorm` falls on an O'Neill Option B
 * transparent glass skylight strip (`stripIdx % 2 === 1`). Always `false` for open/Option A rings.
 */
export function isPresenceSNormOnOptionBWindow(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator'> | null | undefined,
  sNorm: number,
): boolean {
  const pairs = resolvePresenceOptionBBandPairs(spec);
  if (pairs <= 0 || !Number.isFinite(sNorm)) return false;
  const stripCount = pairs * 2;
  const norm = floorMod(sNorm, 1);
  const stripIdx = floorMod(Math.floor(norm * stripCount), stripCount);
  return stripIdx % 2 === 1;
}

/**
 * Snaps `sNorm` into `[0, 1)` on the nearest solid Land Strip whenever `spec` is an O'Neill
 * Option B cylinder and `sNorm` lands on a transparent glass skylight strip (`stripIdx % 2 === 1`).
 * Preserves deterministic separation across distinct inputs and returns `floorMod(sNorm, 1)`
 * unchanged on open rings, Option A cylinders, or already-solid land strips.
 */
export function snapPresenceSNormToLandStrip(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator'> | null | undefined,
  sNorm: number,
): number {
  const norm = Number.isFinite(sNorm) ? floorMod(sNorm, 1) : 0;
  const pairs = resolvePresenceOptionBBandPairs(spec);
  if (pairs <= 0) return norm;
  const stripCount = pairs * 2;
  const scaled = norm * stripCount;
  const stripIdx = floorMod(Math.floor(scaled), stripCount);
  if (stripIdx % 2 === 0) return norm;
  const frac = scaled - Math.floor(scaled);
  if (frac < 0.5) {
    const targetLandIdx = floorMod(stripIdx - 1, stripCount);
    return floorMod((targetLandIdx + 0.85 - frac * 0.25) / stripCount, 1);
  }
  const targetLandIdx = floorMod(stripIdx + 1, stripCount);
  return floorMod((targetLandIdx + 0.15 + (1 - frac) * 0.25) / stripCount, 1);
}

/**
 * Overflow-safe wrapped circumferential coordinate in `[0, circumferenceM)`.
 * Wraps `pos.ts0` and `pos.s / TILE_BASE_M` modulo `tiles = circumferenceM / TILE_BASE_M`
 * independently so extreme tile indices (e.g. `1e308`) never overflow `ts0 * TILE_BASE_M` to `NaN`.
 */
export function wrapPresenceAbsS(pos: Readonly<RingPos>, circumferenceM: number): number {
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
 * Uses `@arcward/core`'s `deltaPosS` directly on normal-range coordinates for bit-exact
 * `0-ULP` parity, falling back to `wrapPresenceAbsS` only for extreme `ts0`/`s` magnitudes.
 */
export function wrapPresenceDeltaS(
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
      // Fall through to overflow-safe modular wrap if circumferenceM is non-quantized.
    }
  }
  const sa = wrapPresenceAbsS(a, circumferenceM);
  const sb = wrapPresenceAbsS(b, circumferenceM);
  const halfC = circumferenceM * 0.5;
  let d = floorMod(sb - sa + halfC, circumferenceM) - halfC;
  if (d <= -halfC) d += circumferenceM;
  if (d > halfC) d -= circumferenceM;
  return d === 0 ? 0 : d;
}

/**
 * Returns `true` when `pos` lies over an O'Neill Option B transparent glass skylight strip.
 * Uses overflow-safe `wrapPresenceAbsS` so extreme `ts0` values remain accurate.
 */
export function isPresencePosOnOptionBWindow(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator' | 'circumferenceM'> | null | undefined,
  pos: Readonly<RingPos> | null | undefined,
): boolean {
  if (!spec || !pos || typeof pos !== 'object' || Array.isArray(pos)) return false;
  const pairs = resolvePresenceOptionBBandPairs(spec);
  const C = spec.circumferenceM;
  if (pairs <= 0 || !Number.isFinite(C) || C <= 0) return false;
  if (!Number.isFinite(pos.ts0) || !Number.isFinite(pos.s)) return false;
  const sNorm = wrapPresenceAbsS(pos, C) / C;
  return isPresenceSNormOnOptionBWindow(spec, sNorm);
}

/**
 * Validates a presence sector label with zero allocations: rejects non-strings, empty or
 * whitespace-only strings, and any C0/DEL control byte (`< 0x20` or `0x7f`).
 */
export function isValidPresenceSector(sector: unknown): sector is string {
  if (typeof sector !== 'string' || sector.length === 0) return false;
  let hasVisible = false;
  for (let i = 0; i < sector.length; i++) {
    const cc = sector.charCodeAt(i);
    if (cc < 0x20 || cc === 0x7f) return false;
    if (cc > 0x20 && cc !== 0xa0 && cc !== 0xfeff) hasVisible = true;
  }
  return hasVisible;
}

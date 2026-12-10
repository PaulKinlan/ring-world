// Pure CPU model & uniform packing for Nocturnal Bioluminescent Shoreline Surf (`?flags=shore-glow`).
import { floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { isOneillWindowStrip, windowBandPairCount } from '../sky/oneill.ts';
import {
  SHORE_GLOW_HDR_CAP,
  SHORE_GLOW_MAX_ALT_M,
  SHORE_GLOW_MAX_DIST_M,
  SHORE_GLOW_MAX_H_M,
  SHORE_GLOW_MAX_SUN_VIS,
  SHORE_GLOW_MIN_H_M,
  type ShoreGlowDebugOverride,
} from './types.ts';

const COORD_WRAP_M = 4_096;

function finiteOr(v: number | undefined, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function smoothstepSG(lo: number, hi: number, x: number): number {
  if (lo === hi) return x >= hi ? 1 : 0;
  const t = clamp01((x - lo) / (hi - lo));
  return t * t * (3 - 2 * t);
}

function addModSafe(x: number, y: number, mod: number): number {
  const rem = mod - x;
  return y >= rem ? y - rem : x + y;
}

function mulModFinite(a: number, b: number, mod: number): number {
  const ma = floorMod(a, mod);
  const mb = floorMod(b, mod);
  const prod = ma * mb;
  if (Number.isFinite(prod) && prod < Number.MAX_SAFE_INTEGER) {
    return floorMod(prod, mod);
  }
  if (Number.isSafeInteger(mb) && mb >= 0) {
    let acc = 0;
    let base = ma;
    let k = mb;
    while (k > 0) {
      if ((k & 1) === 1) acc = addModSafe(acc, base, mod);
      base = addModSafe(base, base, mod);
      k = Math.floor(k / 2);
    }
    return acc === 0 ? 0 : acc;
  }
  return floorMod(ma * mb, mod);
}

/**
 * Overflow-safe wrapped circumferential coordinate in `[0, circumferenceM)` from `(ts0, s)`.
 * Exact even when `ts0 * TILE_BASE_M` would overflow IEEE-754 float64 (`-0 -> 0`).
 */
export function wrapShoreGlowAbsS(
  pos: Pick<RingPos, 'ts0' | 's'> | null | undefined,
  circumferenceM: number,
): number {
  if (!pos || !Number.isFinite(circumferenceM) || circumferenceM <= 0) return 0;
  const ts0 = Number.isFinite(pos.ts0) ? pos.ts0 : 0;
  const s = Number.isFinite(pos.s) ? pos.s : 0;
  const tilePart = mulModFinite(ts0, TILE_BASE_M, circumferenceM);
  const remPart = floorMod(s, circumferenceM);
  const wrapped = addModSafe(tilePart, remPart, circumferenceM);
  return wrapped === 0 ? 0 : wrapped;
}

/** Deterministic `[0, 1)` seed unit derived from `ring.seed`. */
export function shoreGlowSeedUnit(seed: bigint | number | undefined): number {
  let s = 0n;
  if (typeof seed === 'bigint') {
    s = seed;
  } else if (typeof seed === 'number' && Number.isFinite(seed)) {
    s = BigInt(Math.trunc(seed));
  }
  const mixed = BigInt.asUintN(64, (s ^ 0x9e3779b97f4a7c15n) * 0xbf58476d1ce4e5b9n);
  return Number(mixed & 0xffffffn) / 0x1000000;
}

/**
 * Ring-seeded bioluminescent hue accent spanning cyan-aqua -> marine teal -> emerald-turquoise.
 * Always maintains strong blue-green emission (`G + B >> R`) with zero neon magenta/red bias.
 */
export function shoreGlowHueAccent(
  seedUnit: number,
  out: [number, number, number] = [0.06, 0.88, 0.96],
): [number, number, number] {
  const s = clamp01(finiteOr(seedUnit, 0.5));
  if (s < 0.5) {
    const t = s * 2;
    // Cyan-aqua [0.07, 0.84, 1.00] -> marine teal [0.04, 0.94, 0.84]
    out[0] = 0.07 + (0.04 - 0.07) * t;
    out[1] = 0.84 + (0.94 - 0.84) * t;
    out[2] = 1.0 + (0.84 - 1.0) * t;
  } else {
    const t = (s - 0.5) * 2;
    // Marine teal [0.04, 0.94, 0.84] -> emerald-turquoise [0.08, 0.96, 0.64]
    out[0] = 0.04 + (0.08 - 0.04) * t;
    out[1] = 0.94 + (0.96 - 0.94) * t;
    out[2] = 0.84 + (0.64 - 0.84) * t;
  }
  return out;
}

/**
 * Smooth dusk/night/eclipse bioluminescence strength in `[0, 1]`.
 * Strictly `0` during bright daylight (`sunVis > 0.35`), rising cleanly through dusk and peaking at
 * night and shadow-square eclipse totality.
 */
export function computeShoreGlowNightStrength(sunVis: number, skyLight: number): number {
  if (!Number.isFinite(sunVis) || sunVis > SHORE_GLOW_MAX_SUN_VIS) return 0;
  const darkGate = 1 - smoothstepSG(0.02, SHORE_GLOW_MAX_SUN_VIS, Math.max(0, sunVis));
  const skyDim = 0.65 + 0.35 * (1 - clamp01(finiteOr(skyLight, 0)));
  return clamp01(darkGate * skyDim);
}

/**
 * Returns the number of alternating `(land + window)` strip pairs for an O'Neill Option B cylinder
 * (`0` on open rings and Option A continuous-land cylinders). Normalizes even `bands: 6`, odd
 * `bands: 3`, and omitted `bands` on `oneill-banded-v1` -> `3` pairs (`3L+3W`).
 */
export function shoreGlowOneillBandPairCount(
  ring:
    | Partial<Pick<RingSpec, 'ends' | 'bands' | 'generator'>>
    | { readonly ends?: unknown; readonly bands?: unknown; readonly generator?: unknown }
    | null
    | undefined,
): number {
  return windowBandPairCount(ring);
}

/**
 * Returns `true` when `pos` lies over an O'Neill Option B (`ends === 'caps'`, `3L+3W`) structural
 * Glass Window Strip where ocean surf and wet-sand bioluminescence cannot exist.
 * Always `false` on open Ringworlds and Option A continuous-land cylinders.
 */
export function isShoreGlowOnOneillWindow(
  ring:
    | Partial<Pick<RingSpec, 'ends' | 'bands' | 'circumferenceM' | 'generator'>>
    | {
        readonly ends?: unknown;
        readonly bands?: unknown;
        readonly circumferenceM?: number;
        readonly generator?: unknown;
      }
    | null
    | undefined,
  pos: RingPos | null | undefined,
): boolean {
  if (!ring || !pos) return false;
  const pairs = shoreGlowOneillBandPairCount(ring);
  if (pairs <= 0) return false;
  const circ = ring.circumferenceM;
  if (!(typeof circ === 'number' && Number.isFinite(circ) && circ > 0)) return false;
  if (!Number.isFinite(pos.ts0) || !Number.isFinite(pos.s)) return false;
  const sNorm = wrapShoreGlowAbsS(pos, circ) / circ;
  return isOneillWindowStrip(ring, sNorm);
}

/**
 * Returns `true` when `ShoreGlowPass` must fast-skip with `0` GPU draws:
 * - airless worlds (`atmosphere.density <= 0.01`)
 * - O'Neill Option B structural glass window strips (`isShoreGlowOnOneillWindow`)
 * - dry worlds with no oceans (`oceanFraction <= 0.01`, unless debug override forces active)
 * - bright daylight (`sunVis > 0.35`, unless debug override sets `nightStrength > 0`)
 * - extreme altitude (`camH > 2,500 m`) or non-finite camera/light state
 */
export function shouldSkipShoreGlow(
  ring:
    | (Pick<RingSpec, 'atmosphere' | 'oceanFraction'> &
        Partial<Pick<RingSpec, 'ends' | 'bands' | 'circumferenceM' | 'generator' | 'condition'>>)
    | null
    | undefined,
  sunVis: number,
  camH: number,
  override?: ShoreGlowDebugOverride | null,
  pos?: RingPos | null,
): boolean {
  if (!ring || !Number.isFinite(camH) || camH > SHORE_GLOW_MAX_ALT_M) return true;
  if (typeof ring.condition === 'string' && ring.condition.trim().toLowerCase() === 'wrecked') {
    return true;
  }
  const density = finiteOr(ring.atmosphere?.density, 0);
  if (density <= 0.01) return true;
  if (isShoreGlowOnOneillWindow(ring, pos)) return true;
  if (override?.nightStrength !== undefined && Number.isFinite(override.nightStrength)) {
    return override.nightStrength <= 1e-4;
  }
  const oceanFrac = finiteOr(ring.oceanFraction, 0);
  if (oceanFrac <= 0.01) return true;
  if (!Number.isFinite(sunVis) || sunVis > SHORE_GLOW_MAX_SUN_VIS) return true;
  return false;
}

export interface ShoreGlowUniformInput {
  readonly camAbsS: number;
  readonly camU: number;
  readonly camH: number;
  readonly animTimeS: number;
  readonly nightStrength: number;
  readonly accentRGB: readonly [number, number, number];
  readonly windS: number;
  readonly windU: number;
  readonly radiusM: number;
  readonly seedUnit: number;
  readonly reducedMotion: boolean;
}

/** Packs 5 x vec4<f32> (80 bytes) into `out` with zero allocations and full non-finite sanitization. */
export function packShoreGlowUniforms(out: Float32Array, p: ShoreGlowUniformInput): void {
  const wrappedS = Number.isFinite(p.camAbsS) ? floorMod(p.camAbsS, COORD_WRAP_M) : 0;
  const wrappedU = Number.isFinite(p.camU) ? floorMod(p.camU, COORD_WRAP_M) : 0;
  const camH = finiteOr(p.camH, 0);
  const wrappedTime = p.reducedMotion
    ? 0
    : Number.isFinite(p.animTimeS)
      ? floorMod(p.animTimeS, 3_600)
      : 0;
  const nightStrength = clamp01(finiteOr(p.nightStrength, 0));
  const radiusM = Math.max(1_000, finiteOr(p.radiusM, 100_000));
  const seedUnit = clamp01(finiteOr(p.seedUnit, 0.5));

  // cam0: wrappedS, wrappedU, camH, wrappedTimeS
  out[0] = wrappedS;
  out[1] = wrappedU;
  out[2] = camH;
  out[3] = wrappedTime;
  // params0: nightStrength, maxDistM, minH, maxH
  out[4] = nightStrength;
  out[5] = SHORE_GLOW_MAX_DIST_M;
  out[6] = SHORE_GLOW_MIN_H_M;
  out[7] = SHORE_GLOW_MAX_H_M;
  // accent: r, g, b, maxLuma
  out[8] = clamp01(finiteOr(p.accentRGB[0], 0.06));
  out[9] = clamp01(finiteOr(p.accentRGB[1], 0.88));
  out[10] = clamp01(finiteOr(p.accentRGB[2], 0.96));
  out[11] = SHORE_GLOW_HDR_CAP;
  // env: windS, windU, radiusM, seedUnit
  out[12] = finiteOr(p.windS, 2.0);
  out[13] = finiteOr(p.windU, 0.5);
  out[14] = radiusM;
  out[15] = seedUnit;
  // flags: reducedMotion, invMaxDistM, 0, 0
  out[16] = p.reducedMotion ? 1 : 0;
  out[17] = 1 / SHORE_GLOW_MAX_DIST_M;
  out[18] = 0;
  out[19] = 0;
}

// Pure CPU model & uniform packing for Dawn/Dusk Low-Lying Valley & River-Basin Ground Mist (`?flags=valley-mist`).
import { floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { isCappedCylinder, isOneillWindowStrip, windowBandPairCount } from '../sky/oneill.ts';
import {
  VALLEY_MIST_CEILING_M,
  VALLEY_MIST_MAX_ALPHA,
  VALLEY_MIST_MAX_CAM_H_M,
  VALLEY_MIST_MAX_SUN_Z,
  VALLEY_MIST_MIN_AIR_DENSITY,
  VALLEY_MIST_MIN_OCEAN_FRAC,
  VALLEY_MIST_SCALE_H_M,
  type ValleyMistDebugOverride,
} from './types.ts';
import { getValleyMistWasmKernel, VALLEY_MIST_WASM_UNIFORM_FLOATS } from './wasm/index.ts';

const COORD_WRAP_M = 4_096;

function finiteOr(v: number | undefined, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function zeroNorm(v: number): number {
  return v === 0 ? 0 : v;
}

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return v <= 0 ? 0 : Math.min(v, 1);
}

function smoothstepVM(lo: number, hi: number, x: number): number {
  if (!Number.isFinite(lo) || !Number.isFinite(hi) || !Number.isFinite(x)) return 0;
  if (!(hi > lo)) return x >= hi ? 1 : 0;
  const t = clamp01((x - lo) / (hi - lo));
  return t * t * (3 - 2 * t);
}

/**
 * Overflow-safe modular wrap of `(pos.ts0 * TILE_BASE_M + pos.s)` into `[0, circumferenceM)`.
 * Remains finite even at extreme tile indices (`ts0 = 1e305`) where `absS(pos)` overflows.
 */
export function wrapValleyMistAbsS(
  pos: Pick<RingPos, 'ts0' | 's'> | null | undefined,
  circumferenceM: number,
): number {
  if (!pos) return 0;
  const k = getValleyMistWasmKernel();
  if (k) {
    return k.exports.wrapMistAbsS(pos.ts0, pos.s, circumferenceM, TILE_BASE_M);
  }
  return wrapValleyMistAbsSTs(pos, circumferenceM);
}

/** Pure TypeScript reference implementation of `wrapValleyMistAbsS` for parity tests & fallback. */
export function wrapValleyMistAbsSTs(
  pos: Pick<RingPos, 'ts0' | 's'> | null | undefined,
  circumferenceM: number,
): number {
  if (
    !pos ||
    !(typeof circumferenceM === 'number' && Number.isFinite(circumferenceM) && circumferenceM > 0)
  ) {
    return 0;
  }
  const ts0 = pos.ts0;
  const s = pos.s;
  if (!Number.isFinite(ts0) || !Number.isFinite(s)) return 0;
  const tileRem = floorMod(TILE_BASE_M, circumferenceM);
  const ts0Mod = floorMod(ts0, circumferenceM);
  // Multiply `ts0Mod * tileRem (mod circumferenceM)` without float64 overflow.
  const prod = ts0Mod * tileRem;
  let baseS: number;
  if (Number.isFinite(prod)) {
    baseS = floorMod(prod, circumferenceM);
  } else {
    let acc = 0;
    let a = ts0Mod;
    let b = TILE_BASE_M;
    while (b >= 1) {
      if (b % 2 >= 1) {
        acc = floorMod(acc + a, circumferenceM);
      }
      a = floorMod(a + a, circumferenceM);
      b = Math.floor(b / 2);
    }
    baseS = acc;
  }
  const wrapped = floorMod(baseS + floorMod(s, circumferenceM), circumferenceM);
  return Number.isFinite(wrapped) ? zeroNorm(wrapped) : 0;
}

/**
 * Computes calm dawn/dusk/blue-hour valley mist strength in `[0, 1]`.
 * Strictly `0` on airless worlds (`density <= 0.02`) and bright high noon (`sunDirZ > 0.55`).
 * Peaks gracefully at golden dawn & cool blue-hour dusk, settling to gentle twilight mist at night.
 */
export function computeValleyMistStrength(
  sunDirZ: number,
  sunVis: number,
  skyLight: number,
  atmosDensity: number,
): number {
  const k = getValleyMistWasmKernel();
  if (k) {
    return k.exports.computeMistStrength(
      sunDirZ,
      sunVis,
      skyLight,
      atmosDensity,
      VALLEY_MIST_MIN_AIR_DENSITY,
      VALLEY_MIST_MAX_SUN_Z,
    );
  }
  return computeValleyMistStrengthTs(sunDirZ, sunVis, skyLight, atmosDensity);
}

/** Pure TypeScript reference implementation of `computeValleyMistStrength` for parity tests & fallback. */
export function computeValleyMistStrengthTs(
  sunDirZ: number,
  sunVis: number,
  skyLight: number,
  atmosDensity: number,
): number {
  if (
    !Number.isFinite(sunDirZ) ||
    !Number.isFinite(atmosDensity) ||
    atmosDensity <= VALLEY_MIST_MIN_AIR_DENSITY ||
    sunDirZ > VALLEY_MIST_MAX_SUN_Z
  ) {
    return 0;
  }
  const airScale = clamp01((atmosDensity - VALLEY_MIST_MIN_AIR_DENSITY) / 0.48);
  // Burns off smoothly as sun climbs toward high noon (0.28 -> 0.55).
  const noonBurnOff = 1 - smoothstepVM(0.24, VALLEY_MIST_MAX_SUN_Z, sunDirZ);
  // Peak around golden hour / blue hour (-0.12 .. +0.30), gentle nocturnal veil below -0.25.
  const twilightPeak = 0.42 + 0.58 * smoothstepVM(-0.35, 0.04, sunDirZ);
  // Overcast / eclipse dimming also lifts subtle cool mist.
  const eclipseLift =
    (1 - clamp01(finiteOr(sunVis, 0))) * (0.22 + 0.25 * clamp01(finiteOr(skyLight, 0)));
  return clamp01(airScale * noonBurnOff * Math.max(twilightPeak, eclipseLift));
}

/**
 * Returns `true` when `pos` lies over an O'Neill Option B (`ends === 'caps'`, even `6` or odd `3`
 * -> `3L+3W`) structural Glass Window Strip where low-lying river-basin mist cannot pool.
 * Always `false` on open Ringworlds and Option A continuous-land cylinders.
 */
export function isValleyMistOnOneillWindow(
  ring:
    | Pick<RingSpec, 'ends' | 'bands' | 'circumferenceM'>
    | {
        readonly ends?: unknown;
        readonly bands?: unknown;
        readonly generator?: unknown;
        readonly circumferenceM?: number;
      }
    | null
    | undefined,
  pos: RingPos | null | undefined,
): boolean {
  if (!ring || !pos || !isCappedCylinder(ring)) return false;
  if (windowBandPairCount(ring) <= 0) return false;
  const circ = ring.circumferenceM;
  if (!(typeof circ === 'number' && Number.isFinite(circ) && circ > 0)) return false;
  if (!Number.isFinite(pos.ts0) || !Number.isFinite(pos.s)) return false;
  const sNorm = wrapValleyMistAbsS(pos, circ) / circ;
  return isOneillWindowStrip(ring, sNorm);
}

/**
 * Returns `true` when `ValleyMistPass` must fast-skip with `0` GPU draws:
 * - airless worlds (`atmosphere.density <= 0.02`)
 * - dry deserts (`oceanFraction <= 0.01`, unless debug override forces `mistStrength > 0`)
 * - bright high noon (`sunDirZ > 0.55`, unless debug override forces `mistStrength > 0`)
 * - O'Neill Option B structural glass window strips (unless debug override forces `mistStrength > 0`)
 * - extreme orbit altitude (`camH > 4,000 m`) or non-finite inputs
 */
export function shouldSkipValleyMist(
  ring:
    | Pick<RingSpec, 'atmosphere' | 'oceanFraction' | 'ends' | 'bands' | 'circumferenceM'>
    | {
        readonly atmosphere?: RingSpec['atmosphere'];
        readonly oceanFraction?: number;
        readonly ends?: unknown;
        readonly bands?: unknown;
        readonly generator?: unknown;
        readonly circumferenceM?: number;
      }
    | null
    | undefined,
  sunDirZ: number,
  camH: number,
  override?: ValleyMistDebugOverride | null,
  camPos?: RingPos | null,
): boolean {
  if (!ring || !Number.isFinite(camH) || camH > VALLEY_MIST_MAX_CAM_H_M) return true;
  const density = finiteOr(ring.atmosphere?.density, 0);
  if (density <= VALLEY_MIST_MIN_AIR_DENSITY) return true;
  if (override?.mistStrength !== undefined && Number.isFinite(override.mistStrength)) {
    return override.mistStrength <= 1e-4;
  }
  if (camPos && isValleyMistOnOneillWindow(ring, camPos)) return true;
  const oceanFrac = finiteOr(ring.oceanFraction, 0);
  if (oceanFrac <= VALLEY_MIST_MIN_OCEAN_FRAC) return true;
  const effSunZ =
    override?.sunDirZ !== undefined && Number.isFinite(override.sunDirZ)
      ? override.sunDirZ
      : sunDirZ;
  if (!Number.isFinite(effSunZ) || effSunZ > VALLEY_MIST_MAX_SUN_Z) return true;
  return false;
}

export interface ValleyMistUniformInput {
  readonly camAbsS: number;
  readonly camU: number;
  readonly camH: number;
  readonly animTimeS: number;
  readonly mistStrength: number;
  readonly sunDir: readonly [number, number, number];
  readonly sunVis: number;
  readonly starRGB: readonly [number, number, number];
  readonly warmth: number;
  readonly tintRGB: readonly [number, number, number];
  readonly skyLight: number;
  readonly windS: number;
  readonly windU: number;
  readonly radiusM: number;
  readonly reducedMotion: boolean;
}

/** Packs 6 x vec4<f32> (96 bytes) into `out` with zero heap allocations and non-finite sanitization. */
export function packValleyMistUniforms(out: Float32Array, p: ValleyMistUniformInput): void {
  const k = out.length >= VALLEY_MIST_WASM_UNIFORM_FLOATS ? getValleyMistWasmKernel() : null;
  if (k) {
    const pf = k.paramsF64;
    pf[0] = p.camAbsS;
    pf[1] = p.camU;
    pf[2] = p.camH;
    pf[3] = p.animTimeS;
    pf[4] = p.mistStrength;
    pf[5] = p.sunDir?.[0] ?? Number.NaN;
    pf[6] = p.sunDir?.[1] ?? Number.NaN;
    pf[7] = p.sunDir?.[2] ?? Number.NaN;
    pf[8] = p.sunVis;
    pf[9] = p.starRGB?.[0] ?? Number.NaN;
    pf[10] = p.starRGB?.[1] ?? Number.NaN;
    pf[11] = p.starRGB?.[2] ?? Number.NaN;
    pf[12] = p.warmth;
    pf[13] = p.tintRGB?.[0] ?? Number.NaN;
    pf[14] = p.tintRGB?.[1] ?? Number.NaN;
    pf[15] = p.tintRGB?.[2] ?? Number.NaN;
    pf[16] = p.skyLight;
    pf[17] = p.windS;
    pf[18] = p.windU;
    pf[19] = p.radiusM;
    pf[20] = VALLEY_MIST_CEILING_M;
    pf[21] = 1 / VALLEY_MIST_SCALE_H_M;
    pf[22] = VALLEY_MIST_MAX_ALPHA;
    pf[23] = p.reducedMotion ? 1 : 0;
    k.exports.packMistUniforms();
    out.set(k.outF32, 0);
    return;
  }
  packValleyMistUniformsTs(out, p);
}

/** Pure TypeScript reference implementation of `packValleyMistUniforms` for parity tests & fallback. */
export function packValleyMistUniformsTs(out: Float32Array, p: ValleyMistUniformInput): void {
  const wrappedS = Number.isFinite(p.camAbsS) ? zeroNorm(floorMod(p.camAbsS, COORD_WRAP_M)) : 0;
  const wrappedU = Number.isFinite(p.camU) ? zeroNorm(floorMod(p.camU, COORD_WRAP_M)) : 0;
  const camH = zeroNorm(finiteOr(p.camH, 0));
  const wrappedTime = p.reducedMotion
    ? 0
    : Number.isFinite(p.animTimeS)
      ? zeroNorm(floorMod(p.animTimeS, 3_600))
      : 0;
  const sx = finiteOr(p.sunDir?.[0], 0);
  const sy = finiteOr(p.sunDir?.[1], 0);
  const sz = finiteOr(p.sunDir?.[2], 1);
  const sLen = Math.hypot(sx, sy, sz);
  const invSLen = Number.isFinite(sLen) && sLen > 1e-5 ? 1 / sLen : 0;

  // cam0: wrappedS, wrappedU, camH, wrappedAnimTimeS
  out[0] = wrappedS;
  out[1] = wrappedU;
  out[2] = camH;
  out[3] = wrappedTime;
  // mist0: mistStrength, ceilingM, invScaleHM, maxAlpha
  out[4] = zeroNorm(clamp01(finiteOr(p.mistStrength, 0)));
  out[5] = VALLEY_MIST_CEILING_M;
  out[6] = 1 / VALLEY_MIST_SCALE_H_M;
  out[7] = VALLEY_MIST_MAX_ALPHA;
  // sun0: unit sunDir xyz, sunVis
  out[8] = invSLen > 0 ? zeroNorm(sx * invSLen) : 0;
  out[9] = invSLen > 0 ? zeroNorm(sy * invSLen) : 0;
  out[10] = invSLen > 0 ? zeroNorm(sz * invSLen) : 1;
  out[11] = zeroNorm(clamp01(finiteOr(p.sunVis, 0)));
  // star0: starRGB, warmth
  out[12] = Math.min(4, Math.max(0, finiteOr(p.starRGB?.[0], 1)));
  out[13] = Math.min(4, Math.max(0, finiteOr(p.starRGB?.[1], 0.96)));
  out[14] = Math.min(4, Math.max(0, finiteOr(p.starRGB?.[2], 0.9)));
  out[15] = zeroNorm(clamp01(finiteOr(p.warmth, 0)));
  // atmos0: tintRGB, skyLight
  out[16] = Math.min(4, Math.max(0, finiteOr(p.tintRGB?.[0], 0.45)));
  out[17] = Math.min(4, Math.max(0, finiteOr(p.tintRGB?.[1], 0.65)));
  out[18] = Math.min(4, Math.max(0, finiteOr(p.tintRGB?.[2], 0.95)));
  out[19] = zeroNorm(clamp01(finiteOr(p.skyLight, 0)));
  // env0: windS, windU, radiusM, reducedMotion
  out[20] = zeroNorm(finiteOr(p.windS, 2.2));
  out[21] = zeroNorm(finiteOr(p.windU, 0.6));
  out[22] = Math.max(1_000, finiteOr(p.radiusM, 100_000));
  out[23] = p.reducedMotion ? 1 : 0;
}

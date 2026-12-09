// Pure CPU model & uniform packing for Dawn/Dusk Low-Lying Valley & River-Basin Ground Mist (`?flags=valley-mist`).
import type { RingSpec } from '@arcward/core';
import {
  VALLEY_MIST_CEILING_M,
  VALLEY_MIST_MAX_ALPHA,
  VALLEY_MIST_MAX_CAM_H_M,
  VALLEY_MIST_MAX_SUN_Z,
  VALLEY_MIST_MIN_AIR_DENSITY,
  VALLEY_MIST_MIN_OCEAN_FRAC,
  VALLEY_MIST_SCALE_H_M,
  VALLEY_MIST_UNIFORM_FLOATS,
  type ValleyMistDebugOverride,
} from './types.ts';
import { getValleyMistWasmKernel } from './wasm/index.ts';

const COORD_WRAP_M = 4_096;

function finiteOr(v: number | undefined, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function clamp01(v: number): number {
  if (v <= 0) return 0;
  if (v >= 1) return 1;
  return Number.isNaN(v) ? 0 : v;
}

function max0(v: number): number {
  if (v <= 0 || Number.isNaN(v)) return 0;
  return v;
}

function detRem(a: number, n: number): number {
  return a - Math.trunc(a / n) * n;
}

function detFloorMod(a: number, n: number): number {
  if (a >= 0 && a < n) return a === 0 ? 0 : a;
  let r = detRem(a, n);
  if (r === 0) return 0;
  if (r < 0) {
    r += n;
    return r >= n ? 0 : r;
  }
  return r >= n ? 0 : r;
}

function detHypot3(x: number, y: number, z: number): number {
  const ax = Math.abs(x);
  const ay = Math.abs(y);
  const az = Math.abs(z);
  const m = Math.max(ax, Math.max(ay, az));
  if (!(m > 0)) return 0;
  const nx = ax / m;
  const ny = ay / m;
  const nz = az / m;
  return m * Math.sqrt(nx * nx + ny * ny + nz * nz);
}

function smoothstepVM(lo: number, hi: number, x: number): number {
  if (lo === hi) return x >= hi ? 1 : 0;
  const t = clamp01((x - lo) / (hi - lo));
  return t * t * (3 - 2 * t);
}

/**
 * Pure TypeScript reference and fallback implementation of `computeValleyMistStrength`.
 */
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
  const kernel = getValleyMistWasmKernel();
  if (kernel) {
    return kernel.computeValleyMistStrength(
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

/**
 * Returns `true` when `ValleyMistPass` must fast-skip with `0` GPU draws:
 * - airless worlds (`atmosphere.density <= 0.02`)
 * - dry deserts (`oceanFraction <= 0.01`, unless debug override forces `mistStrength > 0`)
 * - bright high noon (`sunDirZ > 0.55`, unless debug override forces `mistStrength > 0`)
 * - extreme orbit altitude (`camH > 4,000 m`) or non-finite inputs
 */
export function shouldSkipValleyMist(
  ring: Pick<RingSpec, 'atmosphere' | 'oceanFraction'> | null | undefined,
  sunDirZ: number,
  camH: number,
  override?: ValleyMistDebugOverride | null,
): boolean {
  if (!ring || !Number.isFinite(camH) || camH > VALLEY_MIST_MAX_CAM_H_M) return true;
  const density = finiteOr(ring.atmosphere?.density, 0);
  if (density <= VALLEY_MIST_MIN_AIR_DENSITY) return true;
  if (override?.mistStrength !== undefined && Number.isFinite(override.mistStrength)) {
    return override.mistStrength <= 1e-4;
  }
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

/** Pure TypeScript reference and fallback implementation of `packValleyMistUniforms`. */
export function packValleyMistUniformsTs(out: Float32Array, p: ValleyMistUniformInput): void {
  const wrappedS = Number.isFinite(p.camAbsS) ? detFloorMod(p.camAbsS, COORD_WRAP_M) : 0;
  const wrappedU = Number.isFinite(p.camU) ? detFloorMod(p.camU, COORD_WRAP_M) : 0;
  const camH = finiteOr(p.camH, 0);
  const wrappedTime = p.reducedMotion
    ? 0
    : Number.isFinite(p.animTimeS)
      ? detFloorMod(p.animTimeS, 3_600)
      : 0;
  const sx = finiteOr(p.sunDir[0], 0);
  const sy = finiteOr(p.sunDir[1], 0);
  const sz = finiteOr(p.sunDir[2], 1);
  const sLen = detHypot3(sx, sy, sz);
  const invSLen = sLen > 1e-5 ? 1 / sLen : 0;

  // cam0: wrappedS, wrappedU, camH, wrappedAnimTimeS
  out[0] = wrappedS;
  out[1] = wrappedU;
  out[2] = camH;
  out[3] = wrappedTime;
  // mist0: mistStrength, ceilingM, invScaleHM, maxAlpha
  out[4] = clamp01(finiteOr(p.mistStrength, 0));
  out[5] = VALLEY_MIST_CEILING_M;
  out[6] = 1 / VALLEY_MIST_SCALE_H_M;
  out[7] = VALLEY_MIST_MAX_ALPHA;
  // sun0: unit sunDir xyz, sunVis
  out[8] = invSLen > 0 ? sx * invSLen : 0;
  out[9] = invSLen > 0 ? sy * invSLen : 0;
  out[10] = invSLen > 0 ? sz * invSLen : 1;
  out[11] = clamp01(finiteOr(p.sunVis, 0));
  // star0: starRGB, warmth
  out[12] = max0(finiteOr(p.starRGB[0], 1));
  out[13] = max0(finiteOr(p.starRGB[1], 0.96));
  out[14] = max0(finiteOr(p.starRGB[2], 0.9));
  out[15] = clamp01(finiteOr(p.warmth, 0));
  // atmos0: tintRGB, skyLight
  out[16] = max0(finiteOr(p.tintRGB[0], 0.45));
  out[17] = max0(finiteOr(p.tintRGB[1], 0.65));
  out[18] = max0(finiteOr(p.tintRGB[2], 0.95));
  out[19] = clamp01(finiteOr(p.skyLight, 0));
  // env0: windS, windU, radiusM, reducedMotion
  out[20] = finiteOr(p.windS, 2.2);
  out[21] = finiteOr(p.windU, 0.6);
  out[22] = Math.max(1_000, finiteOr(p.radiusM, 100_000));
  out[23] = p.reducedMotion ? 1 : 0;
}

/** Packs 6 x vec4<f32> (96 bytes) into `out` with zero heap allocations and non-finite sanitization. */
export function packValleyMistUniforms(out: Float32Array, p: ValleyMistUniformInput): void {
  const kernel = getValleyMistWasmKernel();
  if (!kernel) {
    packValleyMistUniformsTs(out, p);
    return;
  }
  const written = kernel.packValleyMistUniforms(
    p.camAbsS,
    p.camU,
    p.camH,
    p.animTimeS,
    p.mistStrength,
    p.sunDir[0],
    p.sunDir[1],
    p.sunDir[2],
    p.sunVis,
    p.starRGB[0],
    p.starRGB[1],
    p.starRGB[2],
    p.warmth,
    p.tintRGB[0],
    p.tintRGB[1],
    p.tintRGB[2],
    p.skyLight,
    p.windS,
    p.windU,
    p.radiusM,
    VALLEY_MIST_CEILING_M,
    VALLEY_MIST_SCALE_H_M,
    VALLEY_MIST_MAX_ALPHA,
    p.reducedMotion ? 1 : 0,
  );
  const { outF32 } = kernel;
  const n = Math.min(written, VALLEY_MIST_UNIFORM_FLOATS, out.length);
  for (let i = 0; i < n; i++) {
    out[i] = outF32[i] ?? 0;
  }
}

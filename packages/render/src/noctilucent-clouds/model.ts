// Deterministic deep-twilight electric-blue mesospheric noctilucent wave clouds model
// (`?flags=noctilucent-clouds`, unused order 366 = PASS_ORDER.clouds + 56).
// Exact left-handed Arcward camera basis matching `frame/camera.ts` (`camRight = (-sin(yaw), cos(yaw), 0)`,
// `camUp = cross(camFwd, camRight) = (-sp * cy, -sp * sy, cp)`), strict 0-draw fast-skips outside
// `sunElevRad in [-0.28, -0.08]`, closed O'Neill cylinder exclusion, and zero per-frame allocations.
import { floorMod, PASS_ORDER, type RingSpec, TILE_BASE_M, type ViewState } from '@arcward/core';
import { isCappedCylinder } from '../sky/oneill.ts';
import { getNoctilucentCloudsWasmKernel, NOCTILUCENT_WASM_UNIFORM_FLOATS } from './wasm/index.ts';

/** Feature flag gating deep-twilight mesospheric noctilucent wave clouds (`?flags=noctilucent-clouds`). */
export const NOCTILUCENT_CLOUDS_FLAG = 'noctilucent-clouds';

/**
 * Pass order: unused slot `PASS_ORDER.clouds + 56 = 366` (strictly after `cliff-spray` `365`
 * and strictly before `PASS_ORDER.resolve` `800`).
 */
export const NOCTILUCENT_CLOUDS_PASS_ORDER = PASS_ORDER.clouds + 56; // 366

/** Tight projected twilight-horizon ribbon mesh: 36 azimuth x 2 elevation quads = 432 vertices (1 draw). */
export const NOCTILUCENT_AZ_SEGMENTS = 36;
export const NOCTILUCENT_EL_SEGMENTS = 2;
export const NOCTILUCENT_VERTEX_COUNT = NOCTILUCENT_AZ_SEGMENTS * NOCTILUCENT_EL_SEGMENTS * 6;

/** 7 x vec4<f32> = 112 bytes per uniform block. */
export const NOCTILUCENT_UNIFORM_FLOATS = 28;
export const NOCTILUCENT_UNIFORM_BYTES = NOCTILUCENT_UNIFORM_FLOATS * 4;

/** Minimum atmospheric density below which no mesospheric ice crystals exist. */
export const NOCTILUCENT_MIN_DENSITY = 0.02;
/** Deep-twilight solar elevation bounds (rad): -16.0 deg to -4.6 deg below the horizon. */
export const NOCTILUCENT_MIN_SUN_ELEV_RAD = -0.28;
export const NOCTILUCENT_MAX_SUN_ELEV_RAD = -0.08;
/** WCAG-calm additive HDR radiance cap. */
export const NOCTILUCENT_MAX_HDR = 0.3;
/** Horizontal half-span of the noctilucent twilight ribbon around solar azimuth (rad, ~68 deg). */
export const NOCTILUCENT_HALF_AZ_RAD = 1.187;
/** Elevation span of the mesospheric cloud ribbon above the horizon (rad, ~0.8 deg to ~23.0 deg). */
export const NOCTILUCENT_MIN_ELEV_RAD = 0.014;
export const NOCTILUCENT_MAX_ELEV_RAD = 0.401;

export type NoctilucentSkipReason =
  | 'ok'
  | 'uninitialized'
  | 'inactive'
  | 'vacuum'
  | 'wrecked'
  | 'cylinder'
  | 'daylight'
  | 'deep-night'
  | 'away-from-solar-horizon'
  | 'zero-viewport';

export interface NoctilucentPassStats {
  drawCalls: number;
  lastCoalesced: boolean;
  lastSkipReason: NoctilucentSkipReason;
  lastStrength: number;
  usedF16: boolean;
  lastUploadedBytes: number;
}

export interface NoctilucentPackInput {
  readonly ring: RingSpec | null | undefined;
  readonly view: Readonly<ViewState>;
  readonly width: number;
  readonly height: number;
  readonly sunDir: readonly [number, number, number];
  readonly timeS: number;
  readonly active: boolean;
  readonly reducedMotion: boolean;
}

export interface NoctilucentPackResult {
  skipReason: NoctilucentSkipReason;
  strength: number;
}

function writeNoctilucentResult(
  dst: NoctilucentPackResult | undefined,
  skipReason: NoctilucentSkipReason,
  strength: number,
): NoctilucentPackResult {
  if (dst) {
    dst.skipReason = skipReason;
    dst.strength = strength;
    return dst;
  }
  return { skipReason, strength };
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 <= edge0) return x >= edge1 ? 1 : 0;
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Overflow-safe wrapped circumferential camera coordinate `s` on `[0, circumferenceM)`.
 * Avoids `ts0 * TILE_BASE_M` float overflow even at extreme `ts0 = 1e305`.
 */
export function wrapNoctilucentCloudsAbsS(
  pos: { readonly ts0: number; readonly s: number },
  circumferenceM: number,
): number {
  if (!Number.isFinite(circumferenceM) || circumferenceM <= 0) return 0;
  const ts0 = Number.isFinite(pos.ts0) ? pos.ts0 : 0;
  const s = Number.isFinite(pos.s) ? pos.s : 0;
  const tsMod = floorMod(ts0, circumferenceM);
  const tileMod = floorMod(TILE_BASE_M, circumferenceM);
  const base = floorMod(tsMod * tileMod, circumferenceM);
  const sMod = floorMod(s, circumferenceM);
  const wrapped = floorMod(base + sMod, circumferenceM);
  return wrapped === 0 ? 0 : wrapped;
}

/** Deterministic seed phase in `[0, 2*pi)` safe for `bigint` or numeric `RingSpec.seed`. */
export function noctilucentSeedPhase(seed: bigint | number | undefined): number {
  let lo = 0;
  if (typeof seed === 'bigint') {
    lo = Number(BigInt.asUintN(24, seed ^ (seed >> 17n)));
  } else if (typeof seed === 'number' && Number.isFinite(seed)) {
    lo = Math.floor(Math.abs(seed)) & 0xffffff;
  }
  const h = (((lo * 2654435761) >>> 0) & 0xffff) / 65536;
  return h * Math.PI * 2;
}

/**
 * Evaluates fast-skip gates guaranteeing `0` GPU work when inactive, airless, wrecked,
 * inside a closed O'Neill cylinder (`ends === 'caps'`), outside the deep-twilight solar
 * elevation window `[-0.28, -0.08]`, or zero viewport.
 */
export function noctilucentSkipReason(
  ring: RingSpec | null | undefined,
  sunElevRad: number,
  active = true,
): NoctilucentSkipReason {
  if (!active || !ring) return 'inactive';
  if (typeof ring.condition === 'string' && ring.condition.trim().toLowerCase() === 'wrecked') {
    return 'wrecked';
  }
  const density = ring.atmosphere?.density ?? 0;
  if (!Number.isFinite(density) || density <= NOCTILUCENT_MIN_DENSITY) return 'vacuum';
  if (isCappedCylinder(ring)) return 'cylinder';
  if (!Number.isFinite(sunElevRad)) return 'deep-night';
  if (sunElevRad > NOCTILUCENT_MAX_SUN_ELEV_RAD) return 'daylight';
  if (sunElevRad < NOCTILUCENT_MIN_SUN_ELEV_RAD) return 'deep-night';
  return 'ok';
}

const SKIP_BY_CODE: readonly NoctilucentSkipReason[] = [
  'ok',
  'uninitialized',
  'inactive',
  'vacuum',
  'wrecked',
  'cylinder',
  'daylight',
  'deep-night',
  'away-from-solar-horizon',
  'zero-viewport',
];

function sinPoly(r: number): number {
  const r2 = r * r;
  return (
    r *
    (1.0 +
      r2 *
        (-0.16666666666666666 +
          r2 *
            (0.008333333333333333 +
              r2 *
                (-0.0001984126984126984 +
                  r2 * (0.0000027557319223985893 + r2 * -2.505210838544172e-8)))))
  );
}

function cosPoly(r: number): number {
  const r2 = r * r;
  return (
    1.0 +
    r2 *
      (-0.5 +
        r2 *
          (0.041666666666666664 +
            r2 *
              (-0.001388888888888889 +
                r2 *
                  (0.0000248015873015873 +
                    r2 * (-0.00000027557319223985894 + r2 * 2.08767569878681e-9)))))
  );
}

function trigPoly(x: number, isCos: number): number {
  if (!Number.isFinite(x) || Math.abs(x) >= 1e9) return 0;
  const kf = Math.round(x * 0.6366197723675814);
  const r = x - kf * 1.570796012878418 - kf * 3.139164164167596e-7 - kf * 6.223372171896613e-14;
  const adjQ = ((kf | 0) + isCos) & 3;
  const val = (adjQ & 1) !== 0 ? cosPoly(r) : sinPoly(r);
  return adjQ >= 2 ? -val : val;
}

function atanPoly(z: number): number {
  const z2 = z * z;
  return (
    z *
    (1.0 +
      z2 *
        (-0.3333333333333333 +
          z2 *
            (0.2 +
              z2 *
                (-0.14285714285714285 +
                  z2 *
                    (0.1111111111111111 +
                      z2 *
                        (-0.09090909090909091 +
                          z2 *
                            (0.07692307692307693 +
                              z2 *
                                (-0.06666666666666667 +
                                  z2 * (0.058823529411764705 + z2 * -0.05263157894736842)))))))))
  );
}

function atanPosPoly(x: number): number {
  if (x <= 0) return 0;
  if (x > 1.0) return 1.5707963267948966 - atanPosPoly(1.0 / x);
  if (x > 0.41421356237309503) return 0.7853981633974483 + atanPoly((x - 1.0) / (x + 1.0));
  return atanPoly(x);
}

function asinHalfPoly(x: number): number {
  const x2 = x * x;
  return (
    x *
    (1.0 +
      x2 *
        (0.16666666666666666 +
          x2 *
            (0.075 +
              x2 *
                (0.044642857142857144 +
                  x2 *
                    (0.030381944444444444 +
                      x2 *
                        (0.022372159090909092 +
                          x2 * (0.017352764423076924 + x2 * 0.01396484375)))))))
  );
}

function asinPoly(x: number): number {
  const ax = Math.abs(x);
  const res =
    ax > 0.5
      ? 1.5707963267948966 - 2.0 * asinHalfPoly(Math.sqrt(Math.max(0.0, 0.5 * (1.0 - ax))))
      : asinHalfPoly(ax);
  return x < 0 ? -res : res;
}

/**
 * Packs 112-byte uniform block for `NoctilucentCloudsPass` using the exact left-handed Arcward
 * camera basis matching `frame/camera.ts`. Mutates `resultOut` in-place when supplied (0 allocs).
 */
export function packNoctilucentCloudsInto(
  input: NoctilucentPackInput,
  out: Float32Array,
  resultOut?: NoctilucentPackResult,
): NoctilucentPackResult {
  if (out.length < NOCTILUCENT_UNIFORM_FLOATS) {
    return writeNoctilucentResult(resultOut, 'uninitialized', 0);
  }
  const k = getNoctilucentCloudsWasmKernel();
  if (k && out.length >= NOCTILUCENT_WASM_UNIFORM_FLOATS) {
    const ring = input.ring;
    const isWrecked =
      typeof ring?.condition === 'string' && ring.condition.trim().toLowerCase() === 'wrecked';
    const isCyl = ring ? isCappedCylinder(ring) : false;
    const starRgb = ring?.star?.colorRGB;
    const starR = Number.isFinite(starRgb?.[0]) ? clamp(starRgb?.[0] ?? 1, 0.7, 1.3) : 1;
    const starG = Number.isFinite(starRgb?.[1]) ? clamp(starRgb?.[1] ?? 1, 0.7, 1.3) : 1;
    const starB = Number.isFinite(starRgb?.[2]) ? clamp(starRgb?.[2] ?? 1, 0.7, 1.3) : 1;

    const pf = k.paramsF64;
    pf[0] = input.width;
    pf[1] = input.height;
    pf[2] = input.sunDir[0] ?? 1;
    pf[3] = input.sunDir[1] ?? 0;
    pf[4] = input.sunDir[2] ?? -0.17;
    pf[5] = input.view.yaw;
    pf[6] = input.view.pitch;
    pf[7] = input.view.fovRad;
    pf[8] = input.timeS;
    pf[9] = ring?.atmosphere?.density ?? 0;
    pf[10] = ring ? noctilucentSeedPhase(ring.seed) : 0;
    pf[11] = starR;
    pf[12] = starG;
    pf[13] = starB;
    pf[14] = NOCTILUCENT_MIN_ELEV_RAD;
    pf[15] = NOCTILUCENT_MAX_ELEV_RAD;
    pf[16] = NOCTILUCENT_MIN_SUN_ELEV_RAD;
    pf[17] = NOCTILUCENT_MAX_SUN_ELEV_RAD;
    pf[18] = NOCTILUCENT_HALF_AZ_RAD;
    pf[19] = NOCTILUCENT_MAX_HDR;
    pf[20] = NOCTILUCENT_MIN_DENSITY;
    pf[21] = input.active && ring ? 1 : 0;
    pf[22] = isWrecked ? 4 : isCyl ? 5 : 0;
    pf[23] = input.reducedMotion ? 1 : 0;

    const code = k.exports.packNoctilucent();
    const reason = SKIP_BY_CODE[code] ?? 'inactive';
    if (reason !== 'ok') {
      return writeNoctilucentResult(resultOut, reason, 0);
    }
    out.set(k.outF32, 0);
    return writeNoctilucentResult(resultOut, 'ok', k.outStrengthF64[0] ?? 0);
  }
  return packNoctilucentCloudsIntoTs(input, out, resultOut);
}

/**
 * Pure TypeScript reference implementation of `packNoctilucentCloudsInto` for parity tests
 * and automatic runtime fallback when WebAssembly is unavailable.
 */
export function packNoctilucentCloudsIntoTs(
  input: NoctilucentPackInput,
  out: Float32Array,
  resultOut?: NoctilucentPackResult,
): NoctilucentPackResult {
  if (out.length < NOCTILUCENT_UNIFORM_FLOATS) {
    return writeNoctilucentResult(resultOut, 'uninitialized', 0);
  }
  if (!(input.width > 0) || !(input.height > 0)) {
    return writeNoctilucentResult(resultOut, 'zero-viewport', 0);
  }

  const rawSx = input.sunDir[0] ?? 1;
  const rawSy = input.sunDir[1] ?? 0;
  const rawSz = input.sunDir[2] ?? -0.17;
  const sLen = Math.hypot(rawSx, rawSy, rawSz);
  if (!Number.isFinite(sLen) || sLen <= 1e-5) {
    return writeNoctilucentResult(resultOut, 'deep-night', 0);
  }
  const sx = rawSx / sLen;
  const sy = rawSy / sLen;
  const sz = clamp(rawSz / sLen, -1, 1);
  const sunElevRad = asinPoly(sz);

  const skip = noctilucentSkipReason(input.ring, sunElevRad, input.active);
  if (skip !== 'ok' || !input.ring) {
    return writeNoctilucentResult(resultOut, skip, 0);
  }

  const horizSunLen = Math.hypot(sx, sy);
  if (horizSunLen <= 1e-4) {
    return writeNoctilucentResult(resultOut, 'deep-night', 0);
  }
  const sunHorizX = sx / horizSunLen;
  const sunHorizY = sy / horizSunLen;
  // Horizontal unit axis to the right of solar azimuth in Arcward's left-handed frame.
  const sunRightX = -sunHorizY;
  const sunRightY = sunHorizX;

  const yaw = Number.isFinite(input.view.yaw) ? input.view.yaw : 0;
  const pitch = Number.isFinite(input.view.pitch) ? clamp(input.view.pitch, -1.55, 1.55) : 0;
  const fovRad = Number.isFinite(input.view.fovRad) ? clamp(input.view.fovRad, 0.25, 2.4) : 1.1;

  const cy = trigPoly(yaw, 1);
  const syaw = trigPoly(yaw, 0);
  const cp = trigPoly(pitch, 1);
  const sp = trigPoly(pitch, 0);

  // Exact left-handed Arcward camera basis matching `packages/render/src/frame/camera.ts`.
  const fx = cp * cy;
  const fy = cp * syaw;
  const fz = sp;
  const rx = -syaw;
  const ry = cy;
  const rz = 0;
  // camUp = cross(camFwd, camRight) = (-sp * cy, -sp * sy, cp).
  const ux = -sp * cy;
  const uy = -sp * syaw;
  const uz = cp;

  const aspect = input.width / input.height;
  const tanHalfFov = trigPoly(fovRad * 0.5, 0) / trigPoly(fovRad * 0.5, 1);
  const halfDiagFov = atanPosPoly(tanHalfFov * Math.hypot(aspect, 1));

  // Conservative frustum cull: skip with 0 draws if the entire solar-horizon ribbon lies outside view.
  const ribbonMidElev = 0.5 * (NOCTILUCENT_MIN_ELEV_RAD + NOCTILUCENT_MAX_ELEV_RAD);
  const midCos = trigPoly(ribbonMidElev, 1);
  const midSin = trigPoly(ribbonMidElev, 0);
  const midDot = fx * (sunHorizX * midCos) + fy * (sunHorizY * midCos) + fz * midSin;
  // Angular bounding radius of the ribbon around its midpoint (~1.22 rad).
  const minDot = trigPoly(Math.min(Math.PI, 1.24 + halfDiagFov), 1);
  if (
    midDot < minDot ||
    pitch < NOCTILUCENT_MIN_ELEV_RAD - halfDiagFov - 0.04 ||
    pitch > NOCTILUCENT_MAX_ELEV_RAD + halfDiagFov + 0.04
  ) {
    return writeNoctilucentResult(resultOut, 'away-from-solar-horizon', 0);
  }

  // Deep-twilight prominence bell peaking around sunElev = -10 deg (-0.175 rad).
  const fadeFromDay = 1 - smoothstep(-0.125, NOCTILUCENT_MAX_SUN_ELEV_RAD, sunElevRad);
  const fadeToNight = smoothstep(NOCTILUCENT_MIN_SUN_ELEV_RAD, -0.225, sunElevRad);
  const densityGain = smoothstep(
    NOCTILUCENT_MIN_DENSITY,
    0.35,
    input.ring.atmosphere?.density ?? 1,
  );
  const strength = clamp(fadeFromDay * fadeToNight * densityGain, 0, 1);
  if (strength <= 0.005) {
    return writeNoctilucentResult(resultOut, sunElevRad > -0.18 ? 'daylight' : 'deep-night', 0);
  }

  // Lower sun -> slightly cooler deeper blue; higher twilight sun -> slightly warmer silver-cyan horizon lip.
  const twilightWarmth = clamp(
    (sunElevRad - NOCTILUCENT_MIN_SUN_ELEV_RAD) /
      (NOCTILUCENT_MAX_SUN_ELEV_RAD - NOCTILUCENT_MIN_SUN_ELEV_RAD),
    0,
    1,
  );
  const seedPhase = noctilucentSeedPhase(input.ring.seed);
  const animTimeS =
    input.reducedMotion || !Number.isFinite(input.timeS) ? 0 : floorMod(input.timeS, 3600);

  const starRgb = input.ring.star?.colorRGB;
  const starR = Number.isFinite(starRgb?.[0]) ? clamp(starRgb?.[0] ?? 1, 0.7, 1.3) : 1;
  const starG = Number.isFinite(starRgb?.[1]) ? clamp(starRgb?.[1] ?? 1, 0.7, 1.3) : 1;
  const starB = Number.isFinite(starRgb?.[2]) ? clamp(starRgb?.[2] ?? 1, 0.7, 1.3) : 1;

  const invTanHalfFov = 1 / tanHalfFov;
  const invTanHalfFovAspect = invTanHalfFov / aspect;

  // vec4[0]: unit camFwd.xyz, invTanHalfFov
  out[0] = fx;
  out[1] = fy;
  out[2] = fz;
  out[3] = invTanHalfFov;
  // vec4[1]: unit camRight.xyz, invTanHalfFovAspect
  out[4] = rx;
  out[5] = ry;
  out[6] = rz;
  out[7] = invTanHalfFovAspect;
  // vec4[2]: unit camUp.xyz, aspect
  out[8] = ux;
  out[9] = uy;
  out[10] = uz;
  out[11] = aspect;
  // vec4[3]: sunHoriz.xy, sunRight.xy
  out[12] = sunHorizX;
  out[13] = sunHorizY;
  out[14] = sunRightX;
  out[15] = sunRightY;
  // vec4[4]: params (strength, animTimeS, maxHdr, seedPhase)
  out[16] = strength;
  out[17] = animTimeS;
  out[18] = NOCTILUCENT_MAX_HDR;
  out[19] = seedPhase;
  // vec4[5]: starColor.rgb, twilightWarmth
  out[20] = starR;
  out[21] = starG;
  out[22] = starB;
  out[23] = twilightWarmth;
  // vec4[6]: ribbon bounds (halfAzRad, minElevRad, maxElevRad, sunElevRad)
  out[24] = NOCTILUCENT_HALF_AZ_RAD;
  out[25] = NOCTILUCENT_MIN_ELEV_RAD;
  out[26] = NOCTILUCENT_MAX_ELEV_RAD;
  out[27] = sunElevRad;

  return writeNoctilucentResult(resultOut, 'ok', strength);
}

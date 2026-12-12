// Pure deterministic water math helpers (TypeScript mirrors of `water.wgsl`, docs/design/35-water.md).
// Tested directly in Node without WebGPU:
// - Two-phase flow-map advection and continuous zero-pop triangular phase blend.
// - Beer-Lambert depth absorption matching `WaterLook.absorptionPerM`.
// - Multi-octave Gerstner wave elevation and normal derivatives scaled by `look.waveScale`.
// - Foam mask from shallow shoreline depth, flow speed, and surface slope/rapids drop.
// - Log-encoded coarse depth for `waterSurface` (`rgba16float`) so float16 never overflows (#349).
// - Schlick Fresnel reflectance (`F0 = 0.02` for air-water interface).
import type { WaterLook } from '@arcward/content';
import { floorMod, type QualityLevel, WATER_KIND_IDS } from '@arcward/core';

export const WATER_F0 = 0.02;
export const WATER_DETAIL_PERIOD_M = 4096;
export const DEFAULT_FLOW_CYCLE_S = 6.0;
export const DEFAULT_FLOW_STRENGTH_M = 1.6;
export const LAPTOP_GERSTNER_COUNT = 2;
export const HERO_GERSTNER_COUNT = 5;

export interface FlowPhaseSample {
  /** First scrolling phase in `[0, 1)`. */
  readonly phase0: number;
  /** Second scrolling phase in `[0, 1)`, shifted half a cycle from `phase0`. */
  readonly phase1: number;
  /** Weight of phase 0 in `[0, 1]` (`weight0 + weight1 === 1`). Equals 0 when `phase0` wraps. */
  readonly weight0: number;
  /** Weight of phase 1 in `[0, 1]` (`weight0 + weight1 === 1`). Equals 0 when `phase1` wraps. */
  readonly weight1: number;
}

function fract(x: number): number {
  if (!Number.isFinite(x)) return 0;
  const f = x - Math.floor(x);
  return f >= 1 || f < 0 ? 0 : f;
}

function clamp(x: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, x));
}

function finiteOr(v: number, fallback: number): number {
  return Number.isFinite(v) ? v : fallback;
}

function finiteClamp(v: number, lo: number, hi: number, fallback: number): number {
  return Number.isFinite(v) ? clamp(v, lo, hi) : fallback;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge0 === edge1) return x < edge0 ? 0 : 1;
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Computes two half-cycle-offset scrolling flow phases and their triangular blend weights.
 * At `phase0 = 0` (its wrap discontinuity), `weight0 = 0` so the reset is completely hidden;
 * at `phase1 = 0` (`phase0 = 0.5`), `weight1 = 0`.
 */
export function flowPhase(
  timeS: number,
  cycleS: number = DEFAULT_FLOW_CYCLE_S,
  phaseJitter = 0,
): FlowPhaseSample {
  const safeCycle = Math.max(1e-3, finiteOr(cycleS, DEFAULT_FLOW_CYCLE_S));
  const safeTime = finiteOr(timeS, 0);
  const safeJitter = finiteOr(phaseJitter, 0);
  const t = safeTime / safeCycle + safeJitter;
  const phase0 = fract(t);
  const phase1 = fract(t + 0.5);
  // Triangular wave: 0 at phase0 = 0 and 1, peaking at 1 when phase0 = 0.5.
  const weight0 = 1 - Math.abs(2 * phase0 - 1);
  const weight1 = 1 - weight0;
  return { phase0, phase1, weight0, weight1 };
}

/**
 * Evaluates a two-phase advected periodic field (advecting sample coordinates upstream by
 * `-flow * phase * strength` so visible ripples appear to travel downstream with `+flow`).
 */
export function sampleTwoPhaseFlow(
  x: number,
  y: number,
  flowS: number,
  flowU: number,
  timeS: number,
  field: (sx: number, sy: number) => number,
  cycleS: number = DEFAULT_FLOW_CYCLE_S,
  strengthM: number = DEFAULT_FLOW_STRENGTH_M,
  phaseJitter = 0,
): number {
  const fp = flowPhase(timeS, cycleS, phaseJitter);
  const d0 = (fp.phase0 - 0.5) * strengthM;
  const d1 = (fp.phase1 - 0.5) * strengthM;
  const s0 = field(x - flowS * d0, y - flowU * d0);
  const s1 = field(x - flowS * d1, y - flowU * d1);
  return s0 * fp.weight0 + s1 * fp.weight1;
}

/** Beer-Lambert RGB transmittance remaining after travelling `depthM` metres through water. */
export function beerLambertTransmittance(
  absorptionPerM: readonly [number, number, number],
  depthM: number,
): [number, number, number] {
  const d = Math.max(0, finiteOr(depthM, 0));
  return [
    Math.exp(-Math.max(0, finiteOr(absorptionPerM[0], 0)) * d),
    Math.exp(-Math.max(0, finiteOr(absorptionPerM[1], 0)) * d),
    Math.exp(-Math.max(0, finiteOr(absorptionPerM[2], 0)) * d),
  ];
}

/** Composites bed radiance behind `depthM` metres of absorbing and back-scattering water. */
export function absorbWaterRadiance(
  bedRGB: readonly [number, number, number],
  scatterRGB: readonly [number, number, number],
  absorptionPerM: readonly [number, number, number],
  depthM: number,
): [number, number, number] {
  const [tr, tg, tb] = beerLambertTransmittance(absorptionPerM, depthM);
  return [
    bedRGB[0] * tr + scatterRGB[0] * (1 - tr),
    bedRGB[1] * tg + scatterRGB[1] * (1 - tg),
    bedRGB[2] * tb + scatterRGB[2] * (1 - tb),
  ];
}

/** Air-water Schlick Fresnel reflectance (`F0 = 0.02`, clamped to `[F0, 1]`). */
export function waterFresnel(nDotV: number, f0: number = WATER_F0): number {
  const safeF0 = finiteClamp(f0, 0, 1, WATER_F0);
  const c = 1 - finiteClamp(nDotV, 0, 1, 0);
  const c2 = c * c;
  return safeF0 + (1 - safeF0) * c2 * c2 * c;
}

/**
 * Fixed 5-octave directional Gerstner wave spectrum (mirrors `GERSTNER_WAVES` in `water.wgsl`).
 * Each wave vector is quantized to exact integer harmonics `(harmonicS, harmonicU)` over
 * `WATER_DETAIL_PERIOD_M = 4096 m` so wave elevation, displacement, and normals are bit-continuous
 * across every `4096 m` `detailOrigin` wrap and the ring seam at `ts0 = 0` (#792).
 */
export interface GerstnerWaveSpec {
  readonly dirS: number;
  readonly dirU: number;
  readonly harmonicS: number;
  readonly harmonicU: number;
  readonly wavelengthM: number;
  readonly amplitudeM: number;
  readonly steepness: number;
  readonly speedScale: number;
}

function makePeriodicWave(
  harmonicS: number,
  harmonicU: number,
  amplitudeM: number,
  steepness: number,
  speedScale: number,
): GerstnerWaveSpec {
  const nLen = Math.hypot(harmonicS, harmonicU);
  return {
    dirS: harmonicS / nLen,
    dirU: harmonicU / nLen,
    harmonicS,
    harmonicU,
    wavelengthM: WATER_DETAIL_PERIOD_M / nLen,
    amplitudeM,
    steepness,
    speedScale,
  };
}

export const GERSTNER_WAVES: readonly GerstnerWaveSpec[] = [
  makePeriodicWave(126, 75, 0.42, 0.34, 1.0),
  makePeriodicWave(89, -217, 0.25, 0.3, 1.05),
  makePeriodicWave(-235, 298, 0.14, 0.26, 1.1),
  makePeriodicWave(602, -218, 0.075, 0.22, 1.15),
  makePeriodicWave(-277, -1072, 0.038, 0.18, 1.2),
];

export function gerstnerCountForTier(level: QualityLevel): number {
  return level === 'hero' ? HERO_GERSTNER_COUNT : LAPTOP_GERSTNER_COUNT;
}

/** Scales wave amplitude by water body kind so narrow streams stay cleanly inside their banks. */
export function waveKindScale(kindId: number): number {
  switch (kindId) {
    case WATER_KIND_IDS.sea:
      return 1.0;
    case WATER_KIND_IDS.lake:
      return 0.42;
    case WATER_KIND_IDS.river:
      return 0.14;
    case WATER_KIND_IDS.stream:
      return 0.06;
    default:
      return 0.0;
  }
}

export interface GerstnerSample {
  readonly dispS: number;
  readonly dispU: number;
  readonly dispH: number;
  readonly normalS: number;
  readonly normalU: number;
  readonly normalZ: number;
}

/** Evaluates `count` Gerstner wave octaves at local `(s, u)` and `timeS`, matching `water.wgsl`. */
export function evaluateGerstner(
  s: number,
  u: number,
  timeS: number,
  scale: number,
  gravityG: number,
  count: number,
): GerstnerSample {
  const ampScale = Math.max(0, finiteOr(scale, 0));
  const g = Math.max(0.5, finiteOr(gravityG, 1) * 9.80665);
  const n = Number.isFinite(count) ? Math.min(Math.floor(count), GERSTNER_WAVES.length) : 0;
  if (
    ampScale <= 1e-5 ||
    n <= 0 ||
    !Number.isFinite(s) ||
    !Number.isFinite(u) ||
    !Number.isFinite(timeS)
  ) {
    return { dispS: 0, dispU: 0, dispH: 0, normalS: 0, normalU: 0, normalZ: 1 };
  }
  let ds = 0;
  let du = 0;
  let dh = 0;
  let tSx = 1;
  let tSy = 0;
  let tSz = 0;
  let bUx = 0;
  let bUy = 1;
  let bUz = 0;
  const fracS = fract(s / WATER_DETAIL_PERIOD_M);
  const fracU = fract(u / WATER_DETAIL_PERIOD_M);
  for (let i = 0; i < n; i++) {
    const w = GERSTNER_WAVES[i] as GerstnerWaveSpec;
    const k = (2 * Math.PI) / w.wavelengthM;
    const omega = Math.sqrt(g * k) * w.speedScale;
    const a = w.amplitudeM * ampScale;
    const q = Math.min(w.steepness, 0.7 / Math.max(1e-4, k * a * n));
    const phase = fract(w.harmonicS * fracS + w.harmonicU * fracU) * (2 * Math.PI) - omega * timeS;
    const cp = Math.cos(phase);
    const sp = Math.sin(phase);
    const qa = q * a;
    const wa = k * a;
    ds += w.dirS * qa * cp;
    du += w.dirU * qa * cp;
    dh += a * sp;
    tSx -= w.dirS * w.dirS * q * wa * sp;
    tSy -= w.dirS * w.dirU * q * wa * sp;
    tSz += w.dirS * wa * cp;
    bUx -= w.dirS * w.dirU * q * wa * sp;
    bUy -= w.dirU * w.dirU * q * wa * sp;
    bUz += w.dirU * wa * cp;
  }
  const nx = tSy * bUz - tSz * bUy;
  const ny = tSz * bUx - tSx * bUz;
  const nz = tSx * bUy - tSy * bUx;
  const invLen = 1 / Math.max(1e-6, Math.hypot(nx, ny, nz));
  return {
    dispS: ds,
    dispU: du,
    dispH: dh,
    normalS: nx * invLen,
    normalU: ny * invLen,
    normalZ: nz * invLen,
  };
}

/**
 * Computes foam intensity in `[0, 1]` from shallow depth, downstream flow speed, steep surface
 * drop slope, and a procedural pattern value `noise01` in `[0, 1]`.
 */
export function computeFoamFactor(
  depthM: number,
  speedMps: number,
  surfaceSlope: number,
  waveCrest: number,
  noise01: number,
): number {
  const n = finiteClamp(noise01, 0, 1, 0);
  const shoreBand = 1 - smoothstep(0.05, 0.75, Math.max(0, finiteOr(depthM, 1)));
  const shoreFoam = shoreBand * smoothstep(0.22, 0.72, n + shoreBand * 0.48);
  const speedMask = smoothstep(1.1, 3.6, Math.max(0, finiteOr(speedMps, 0)));
  const rapidsFoam = speedMask * smoothstep(0.32, 0.78, n + speedMask * 0.35);
  const dropMask = smoothstep(0.05, 0.24, Math.max(0, finiteOr(surfaceSlope, 0)));
  const dropFoam = dropMask * smoothstep(0.2, 0.65, n + dropMask * 0.45);
  const crestFoam = smoothstep(0.55, 1.0, finiteOr(waveCrest, 0)) * smoothstep(0.35, 0.8, n) * 0.75;
  return clamp(Math.max(shoreFoam, rapidsFoam, dropFoam, crestFoam), 0, 1);
}

/**
 * Encodes positive view distance into a bounded value safe for `rgba16float` (`waterSurface.r`)
 * even across great-ring arch distances (~1.5e11 m -> ~37.1, well below float16 max 65,504; #349).
 */
export function encodeCoarseWaterDepth(viewDistM: number): number {
  return Math.log2(1 + Math.max(0, finiteOr(viewDistM, 0)));
}

/** Inverse of `encodeCoarseWaterDepth`. */
export function decodeCoarseWaterDepth(encoded: number): number {
  return Math.max(0, 2 ** Math.max(0, finiteOr(encoded, 0)) - 1);
}

/** Packs a `WaterLook` into 4 `vec4<f32>` lanes matching `WaterLookUniforms` in `water.wgsl`. */
export function packWaterLook(look: WaterLook, out: Float32Array, offset = 0): void {
  out[offset] = Math.max(0, finiteOr(look.absorptionPerM[0], 0));
  out[offset + 1] = Math.max(0, finiteOr(look.absorptionPerM[1], 0));
  out[offset + 2] = Math.max(0, finiteOr(look.absorptionPerM[2], 0));
  out[offset + 3] = finiteClamp(look.roughness, 0.004, 1, 0.05);

  out[offset + 4] = Math.max(0, finiteOr(look.scatterRGB[0], 0));
  out[offset + 5] = Math.max(0, finiteOr(look.scatterRGB[1], 0));
  out[offset + 6] = Math.max(0, finiteOr(look.scatterRGB[2], 0));
  out[offset + 7] = finiteClamp(look.waveScale, 0, 1, 0);

  out[offset + 8] = Math.max(0, finiteOr(look.foamRGB[0], 0));
  out[offset + 9] = Math.max(0, finiteOr(look.foamRGB[1], 0));
  out[offset + 10] = Math.max(0, finiteOr(look.foamRGB[2], 0));
  out[offset + 11] = 0;

  out[offset + 12] = Math.max(0, finiteOr(look.emissiveRGB[0], 0));
  out[offset + 13] = Math.max(0, finiteOr(look.emissiveRGB[1], 0));
  out[offset + 14] = Math.max(0, finiteOr(look.emissiveRGB[2], 0));
  out[offset + 15] = 0;
}

/** Altitude (m above water surface) where flying water bathymetry & macro swells begin blending in. */
export const WATER_FLY_ALT_START_M = 40;
/** Altitude (m above water surface) where flying water bathymetry & macro swells reach full strength. */
export const WATER_FLY_ALT_FULL_M = 320;

/**
 * Mirrors `flyFactor` in `water.wgsl`: strictly `0` at eye level (`<= 40 m` above the water
 * surface) and smoothly ramps to `1` across `40..320 m` AGL.
 */
export function waterFlyingAltitudeFactor(camAboveWaterM: number): number {
  const alt = Math.max(0, finiteOr(camAboveWaterM, 0));
  return smoothstep(WATER_FLY_ALT_START_M, WATER_FLY_ALT_FULL_M, alt);
}

/**
 * Mirrors the high-altitude bathymetric absorption multiplier `(r, g, b)` applied to `bodyCol`
 * in `water.wgsl`: strictly `[1, 1, 1]` when `flyFactor <= 0.001`, shifting shallow shelves
 * (`0.25..16 m`) toward luminous turquoise and deep basins (`> 5.5 m`) toward rich deep cobalt.
 */
export function waterBathymetryScale(
  depthM: number,
  flyFactor: number,
): readonly [number, number, number] {
  const f = finiteClamp(flyFactor, 0, 1, 0);
  if (f <= 0.001) return [1, 1, 1];
  const d = Math.max(0, finiteOr(depthM, 0));
  const shallowShelf = smoothstep(0.25, 2.2, d) * (1 - smoothstep(4.5, 16.0, d));
  const deepBasin = smoothstep(5.5, 34.0, d);
  const sw = shallowShelf * 0.72 * f;
  const dw = deepBasin * 0.8 * f;
  const deepLuma = 1 - 0.44 * deepBasin * f;
  const r = (1 + (0.58 - 1) * sw) * (1 + (0.26 - 1) * dw) * deepLuma;
  const g = (1 + (1.36 - 1) * sw) * (1 + (0.54 - 1) * dw) * deepLuma;
  const b = (1 + (1.3 - 1) * sw) * (1 + (0.92 - 1) * dw) * deepLuma;
  return [r, g, b];
}

/**
 * Returns true when an entire circumferential water span `[camAbsS + camDs0, camAbsS + camDs1]`
 * (padded by up to `2 m` for Gerstner horizontal excursion) lies strictly inside a single O'Neill
 * Option B transparent window strip (`p = fract(sNorm * bandPairs) >= 0.5`).
 * Always returns `false` for open rings (`bandPairs <= 0`), boundary-straddling tiles, or tiles
 * wider than one window strip so GPU fragment discard handles every boundary pixel-accurately.
 */
export function isWaterSpanStrictlyInOneillWindow(
  camAbsS: number,
  camDs0: number,
  camDs1: number,
  circumferenceM: number,
  bandPairs: number,
): boolean {
  if (
    !Number.isFinite(bandPairs) ||
    bandPairs <= 0 ||
    !Number.isFinite(circumferenceM) ||
    !(circumferenceM > 0) ||
    !Number.isFinite(camAbsS) ||
    !Number.isFinite(camDs0) ||
    !Number.isFinite(camDs1)
  ) {
    return false;
  }
  const spanS = camDs1 - camDs0;
  if (!(spanS >= 0)) return false;
  const windowWidthM = circumferenceM / (2 * bandPairs);
  const padM = Math.min(2, windowWidthM * 0.01);
  const totalSpan = spanS + 2 * padM;
  if (totalSpan >= windowWidthM) return false;
  const s0 = camAbsS + camDs0 - padM;
  const p0 = floorMod((floorMod(s0, circumferenceM) / circumferenceM) * bandPairs, 1);
  const pSpan = (totalSpan / circumferenceM) * bandPairs;
  return p0 >= 0.5 && p0 + pSpan <= 1.0;
}

/** Snow fraction where still water starts forming shore ice (deep winter, choice SL4 / #5212). */
export const WATER_ICE_SNOW_LO = 0.35;
/** Snow fraction where still-water freeze drive saturates before cold scaling. */
export const WATER_ICE_SNOW_HI = 0.85;
/** Downward snow-line shift (m) corresponding to full winter cold boost (~4 °C cooling). */
export const WATER_ICE_COLD_SHIFT_M = 600;
/** Air-ice Schlick Fresnel reflectance (`n_ice ≈ 1.31`). */
export const WATER_ICE_F0 = 0.018;
/** Glazed clear-ice roughness (shows crisp winter sky/arch reflections). */
export const WATER_ICE_ROUGHNESS_GLAZE = 0.14;
/** Frosted / snow-dusted ice roughness. */
export const WATER_ICE_ROUGHNESS_FROST = 0.42;

/**
 * Computes the global winter freeze drive in `[0, 1]` from `SeasonLook` fields
 * (`snow`, `leaf`, `snowLineShiftM`), mirroring `waterIceDriveW()` in `water.wgsl`.
 * Strictly `0` at `NEUTRAL_SEASON_LOOK` (`snow = 0, leaf = 1, snowLineShiftM = 0`) and for
 * light frost (`snow <= WATER_ICE_SNOW_LO`).
 */
export function waterIceDrive(snow: number, leaf: number, snowLineShiftM: number): number {
  const s = finiteClamp(snow, 0, 1, 0);
  if (s <= WATER_ICE_SNOW_LO) return 0;
  const l = finiteClamp(leaf, 0, 1, 1);
  const shift = finiteOr(snowLineShiftM, 0);
  const snowTerm = smoothstep(WATER_ICE_SNOW_LO, WATER_ICE_SNOW_HI, s);
  const coldShift = clamp(-shift / WATER_ICE_COLD_SHIFT_M, 0, 1);
  const coldCue = clamp(Math.max(1 - l, coldShift), 0, 1);
  return snowTerm * (0.55 + 0.45 * coldCue);
}

/**
 * Computes still-water winter ice coverage in `[0, 1]`, mirroring `waterIceFactorW()` in
 * `water.wgsl` (docs/tasks/render-water-ice.md, choice SL4):
 * - Strictly `0` at neutral and on flowing/open kinds (`river`, `stream`, `sea`, `none`).
 * - Strictly `0` in fast inflow/outflow mouths (`speedMps >= 0.45 m/s`).
 * - Freezes shallow shorelines first (`depthM` small) before advancing across deeper centers.
 */
export function waterIceFactor(
  snow: number,
  leaf: number,
  snowLineShiftM: number,
  kindId: number,
  speedMps: number,
  depthM: number,
  patchNoise01 = 0.5,
): number {
  if (kindId !== WATER_KIND_IDS.lake) return 0;
  const drive = waterIceDrive(snow, leaf, snowLineShiftM);
  if (drive <= 1e-4) return 0;
  const speed = Math.max(0, finiteOr(speedMps, 0));
  const stillMask = 1 - smoothstep(0.12, 0.45, speed);
  if (stillMask <= 1e-4) return 0;
  const depth = Math.max(0, finiteOr(depthM, 0));
  const noise = finiteClamp(patchNoise01, 0, 1, 0.5);
  const depthNorm = clamp(depth / 5.0, 0, 1);
  const threshold = 0.08 + depthNorm * 0.62 + (noise - 0.5) * 0.16;
  return smoothstep(threshold - 0.1, threshold + 0.14, drive) * stillMask;
}

/** Computes ice frost/snow dusting factor in `[0, 1]` from static noise, depth, and `snow`. */
export function waterIceFrostDust(depthM: number, snow: number, patchNoise01: number): number {
  const s = finiteClamp(snow, 0, 1, 0);
  const d = Math.max(0, finiteOr(depthM, 0));
  const n = finiteClamp(patchNoise01, 0, 1, 0.5);
  const frostPatch = smoothstep(0.32, 0.82, n) * (0.45 + 0.55 * s);
  const shoreDrift = (1 - smoothstep(0, 2.2, d)) * 0.25 * s;
  return clamp(frostPatch + shoreDrift, 0, 1);
}

/** Computes ice surface roughness in `[WATER_ICE_ROUGHNESS_GLAZE, WATER_ICE_ROUGHNESS_FROST]`. */
export function waterIceRoughness(frostDust: number): number {
  const f = finiteClamp(frostDust, 0, 1, 0);
  return WATER_ICE_ROUGHNESS_GLAZE + (WATER_ICE_ROUGHNESS_FROST - WATER_ICE_ROUGHNESS_GLAZE) * f;
}

/** Computes linear RGB ice albedo blending deeper glacial blue-ice with snow-dusted frost. */
export function waterIceAlbedo(
  depthM: number,
  frostDust: number,
): readonly [number, number, number] {
  const d = Math.max(0, finiteOr(depthM, 0));
  const f = finiteClamp(frostDust, 0, 1, 0);
  const deepT = smoothstep(0.5, 5.0, d);
  const baseR = 0.58 + (0.44 - 0.58) * deepT;
  const baseG = 0.72 + (0.61 - 0.72) * deepT;
  const baseB = 0.82 + (0.75 - 0.82) * deepT;
  return [baseR + (0.8 - baseR) * f, baseG + (0.86 - baseG) * f, baseB + (0.91 - baseB) * f];
}

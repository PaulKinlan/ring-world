// Pure deterministic TypeScript mirror of `packages/render/src/terrain/terrain-material.wgsl`
// layer selection, height-based blending, triplanar weights, strata bands, seasonal snow/dry grass,
// and distance fade.
import type { Rgb, SeasonLook } from '@arcward/core';
import {
  seasonDryTintCpu,
  seasonSnowLineMCpu,
  seasonSnowOnFlatCpu,
} from '../../season-look/index.ts';

export type Vec3 = readonly [number, number, number];
export type Vec4 = readonly [number, number, number, number];

export const DEFAULT_TRIPLANAR_SHARPNESS = 4.0;
export const DEFAULT_TRIPLANAR_COS_START = 0.78;
export const DEFAULT_TRIPLANAR_COS_END = 0.56;
export const DEFAULT_HEIGHT_CONTRAST = 0.18;

export interface LayerWeightInput {
  /** Surface steepness `1 - clamp(macroNormal.z, 0, 1)` in `[0, 1]`. */
  readonly slope: number;
  /** World surface elevation above datum in metres. */
  readonly heightM: number;
  /** Local wetness / shoreline proximity in `[0, 1]`. */
  readonly moisture: number;
  /** Terrain material id (`0=water, 1=sand, 2=grass, 3=rock, 4=snow, 5=foundation`). */
  readonly materialId: number;
  /** Active blend layer cap (`2` for laptop tier, `4` for hero tier). */
  readonly maxLayers: 2 | 4;
}

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return Math.max(lo, Math.min(v, hi));
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (!Number.isFinite(edge0) || !Number.isFinite(edge1) || !Number.isFinite(x)) return 0;
  if (edge0 === edge1) return x < edge0 ? 0 : 1;
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Computes C¹-continuous normalized triplanar axis blend weights `(wx, wy, wz)` summing to 1.
 * Matches `surfaceTriplanarWeights` in `terrain-material.wgsl`.
 */
export function computeTriplanarWeights(
  nx: number,
  ny: number,
  nz: number,
  sharpness = DEFAULT_TRIPLANAR_SHARPNESS,
): [number, number, number] {
  if (!Number.isFinite(nx) || !Number.isFinite(ny) || !Number.isFinite(nz)) {
    return [0, 0, 1];
  }
  const len = Math.hypot(nx, ny, nz);
  const ux = len > 1e-6 ? Math.abs(nx) / len : 0;
  const uy = len > 1e-6 ? Math.abs(ny) / len : 0;
  const uz = len > 1e-6 ? Math.abs(nz) / len : 1;
  const p = Number.isFinite(sharpness) ? Math.max(1, sharpness) : DEFAULT_TRIPLANAR_SHARPNESS;
  // Small symmetric floor prevents 0/0 without creating a corner kink.
  const bx = ux ** p + 1e-5;
  const by = uy ** p + 1e-5;
  const bz = uz ** p + 1e-5;
  const invSum = 1 / (bx + by + bz);
  return [bx * invSum, by * invSum, bz * invSum];
}

/**
 * Smooth gate in `[0, 1]` transitioning from top-down planar projection (`0` on flats) to full
 * triplanar projection (`1` on steep cliffs). Matches `surfaceTriplanarFactor`.
 */
export function computeTriplanarFactor(
  nz: number,
  cosStart = DEFAULT_TRIPLANAR_COS_START,
  cosEnd = DEFAULT_TRIPLANAR_COS_END,
): number {
  return smoothstep(cosStart, cosEnd, Math.abs(nz));
}

/**
 * Computes normalized base blend weights `[flat, slope, cliff, wet]` summing to 1.
 * When `maxLayers <= 2` (`laptop`), retains the two largest slots (ties broken by lower index)
 * and renormalizes them to sum to 1 so shaders issue at most two surface layer evaluations.
 * Matches `surfaceLayerWeights` in `terrain-material.wgsl`.
 */
export function computeLayerWeights(input: LayerWeightInput): [number, number, number, number] {
  const s = clamp(input.slope, 0, 1);
  const wetRaw = clamp(input.moisture, 0, 1);
  const highRock = smoothstep(550, 1400, input.heightM) * 0.22;

  let cliff = smoothstep(0.22, 0.48, s) + highRock * smoothstep(0.08, 0.26, s);
  let slopeW = smoothstep(0.06, 0.26, s) * (1 - clamp(cliff, 0, 1) * 0.68);
  let wet = wetRaw * (1 - smoothstep(0.1, 0.3, s));
  let flat = Math.max(0.04, 1 - Math.min(1, cliff * 0.92 + slopeW * 0.72 + wet * 0.85));

  if (input.materialId === 1) {
    // sand
    flat += 0.35 * (1 - smoothstep(0.25, 0.5, s));
    wet *= 1.15;
  } else if (input.materialId === 2) {
    // grass
    flat += 0.5 * (1 - smoothstep(0.22, 0.48, s));
  } else if (input.materialId === 3) {
    // rock
    cliff += 0.55;
    slopeW += 0.25;
    wet *= 0.35;
  } else if (input.materialId === 4) {
    // snow
    flat += 0.55 * (1 - smoothstep(0.28, 0.55, s));
    wet *= 0.1;
  } else if (input.materialId === 5) {
    // foundation / smooth cut masonry
    cliff += 0.45;
    flat += 0.45;
    slopeW *= 0.25;
    wet *= 0.1;
  }

  const dryAtten = 1 - clamp(wet, 0, 1) * 0.65;
  const w: [number, number, number, number] = [
    Math.max(0, flat * dryAtten),
    Math.max(0, slopeW * dryAtten),
    Math.max(0, cliff * dryAtten),
    Math.max(0, wet),
  ];

  if (input.maxLayers <= 2) {
    let i0 = 0;
    let i1 = 1;
    let v0 = w[0];
    let v1 = w[1];
    if (w[1] > w[0]) {
      i0 = 1;
      i1 = 0;
      v0 = w[1];
      v1 = w[0];
    }
    for (let i = 2; i < 4; i++) {
      const wi = w[i] ?? 0;
      if (wi > v0) {
        i1 = i0;
        v1 = v0;
        i0 = i;
        v0 = wi;
      } else if (wi > v1) {
        i1 = i;
        v1 = wi;
      }
    }
    const out: [number, number, number, number] = [0, 0, 0, 0];
    const sum2 = v0 + v1;
    if (sum2 > 1e-6) {
      out[i0] = v0 / sum2;
      out[i1] = v1 / sum2;
    } else {
      out[0] = 1;
    }
    return out;
  }

  const sum = w[0] + w[1] + w[2] + w[3];
  if (sum <= 1e-6) return [1, 0, 0, 0];
  const inv = 1 / sum;
  return [w[0] * inv, w[1] * inv, w[2] * inv, w[3] * inv];
}

/**
 * Continuous height-based blend sharpening (`terrain-material.wgsl` `surfaceHeightBlend`).
 * Zero-weight inputs remain strictly zero, high micro-relief surfaces poke cleanly through lower
 * layers across transition zones, and outputs always sum to 1.
 */
export function heightBlendWeights(
  baseWeights: Vec4,
  heights: Vec4,
  contrast = DEFAULT_HEIGHT_CONTRAST,
): [number, number, number, number] {
  const c = Number.isFinite(contrast) ? Math.max(0.02, contrast) : DEFAULT_HEIGHT_CONTRAST;
  const b0 = Number.isFinite(baseWeights[0]) ? Math.max(0, baseWeights[0]) : 0;
  const b1 = Number.isFinite(baseWeights[1]) ? Math.max(0, baseWeights[1]) : 0;
  const b2 = Number.isFinite(baseWeights[2]) ? Math.max(0, baseWeights[2]) : 0;
  const b3 = Number.isFinite(baseWeights[3]) ? Math.max(0, baseWeights[3]) : 0;
  const bSum = b0 + b1 + b2 + b3;
  if (bSum <= 1e-6) return [1, 0, 0, 0];

  const s0 = b0 * (1 + clamp(heights[0], 0, 1));
  const s1 = b1 * (1 + clamp(heights[1], 0, 1));
  const s2 = b2 * (1 + clamp(heights[2], 0, 1));
  const s3 = b3 * (1 + clamp(heights[3], 0, 1));

  const top = Math.max(b0 > 0 ? s0 : -1, b1 > 0 ? s1 : -1, b2 > 0 ? s2 : -1, b3 > 0 ? s3 : -1);
  const floorVal = top - c;
  const r0 = b0 > 0 ? Math.max(s0 - floorVal, 0) : 0;
  const r1 = b1 > 0 ? Math.max(s1 - floorVal, 0) : 0;
  const r2 = b2 > 0 ? Math.max(s2 - floorVal, 0) : 0;
  const r3 = b3 > 0 ? Math.max(s3 - floorVal, 0) : 0;
  const sum = r0 + r1 + r2 + r3;
  if (sum <= 1e-6) {
    const inv = 1 / bSum;
    return [b0 * inv, b1 * inv, b2 * inv, b3 * inv];
  }
  const inv = 1 / sum;
  return [r0 * inv, r1 * inv, r2 * inv, r3 * inv];
}

/** Monotonic distance fade factor (`1` up close, `0` once `distM >= endM`). */
export function computeDetailFade(distM: number, startM = 28.0, endM = 240.0): number {
  return 1 - smoothstep(startM, endM, Math.max(0, distM));
}

/** Altitude band (m) below the effective snow line where alpine snow begins to feather in. */
export const TERRAIN_SNOW_BAND_BELOW_M = 90;

/** Effective terrain snow line (m), shifted by `season.snowLineShiftM` (#5210). */
export function computeEffectiveSnowLineM(
  provinceSnowLineM: number,
  season?: Readonly<SeasonLook> | null,
): number {
  const base = Number.isFinite(provinceSnowLineM) ? provinceSnowLineM : 420;
  return season && Number.isFinite(season.snowLineShiftM) ? seasonSnowLineMCpu(season, base) : base;
}

/** Altitude (m) above which `surfaceSnowFactor` begins blending alpine snow (`effSnowLineM - 90`). */
export function computeTerrainSnowAltitudeThresholdM(
  provinceSnowLineM: number,
  season?: Readonly<SeasonLook> | null,
): number {
  return computeEffectiveSnowLineM(provinceSnowLineM, season) - TERRAIN_SNOW_BAND_BELOW_M;
}

/** True when the active season look has lying snow on open flat ground (`season.snow > 0`). */
export function hasSeasonLyingSnow(season?: Readonly<SeasonLook> | null): boolean {
  return Boolean(season && Number.isFinite(season.snow) && season.snow > 0);
}

/**
 * Smooth horizontal snow/frost factor derived from elevation, slope, material id, and optional
 * seasonal look (`seasonSnowLineM` + `seasonSnowOnFlat`, #5210). Matches `surfaceSnowFactor`.
 */
export function computeSnowFactor(
  heightM: number,
  slope: number,
  materialId: number,
  snowLineM: number,
  season?: Readonly<SeasonLook> | null,
): number {
  if (!Number.isFinite(heightM) || !Number.isFinite(slope) || !Number.isFinite(snowLineM)) {
    return 0;
  }
  const s = clamp(slope, 0, 1);
  const effSnowLineM = computeEffectiveSnowLineM(snowLineM, season);
  const lyingSnow =
    season && materialId !== 0 && Number.isFinite(season.snow) && season.snow > 0
      ? seasonSnowOnFlatCpu(season, 1 - s, s)
      : 0;
  const flatBias = 1 - smoothstep(0.28, 0.52, s);
  const altSnow =
    smoothstep(effSnowLineM - TERRAIN_SNOW_BAND_BELOW_M, effSnowLineM + 140, heightM) * flatBias;
  const baseSnow = materialId === 4 ? Math.max(altSnow, 0.85 * flatBias + 0.15) : altSnow;
  return Math.max(baseSnow, lyingSnow);
}

/**
 * Tints flat/rolling grass (`materialId === 2`) toward luma-matched straw by `season.dry` (#5210).
 * Matches `surfaceApplyDryGrass` in `terrain-material.wgsl`. Neutral (`dry <= 0`) returns `albedo`.
 */
export function applySeasonDryGrass(
  albedo: Rgb,
  slope: number,
  materialId: number,
  season?: Readonly<SeasonLook> | null,
): [number, number, number] {
  const r = Number.isFinite(albedo[0]) ? albedo[0] : 0;
  const g = Number.isFinite(albedo[1]) ? albedo[1] : 0;
  const b = Number.isFinite(albedo[2]) ? albedo[2] : 0;
  if (!season || materialId !== 2 || !Number.isFinite(season.dry) || season.dry <= 0) {
    return [r, g, b];
  }
  const s = clamp(slope, 0, 1);
  const grassMask = 1 - smoothstep(0.2, 0.42, s);
  if (grassMask <= 0.001) return [r, g, b];
  const dry = seasonDryTintCpu(season, [r, g, b]);
  return [r + (dry[0] - r) * grassMask, g + (dry[1] - g) * grassMask, b + (dry[2] - b) * grassMask];
}

/** Evaluates dual-scale gently warped sedimentary strata band tint (`surfaceStrataTint`). */
export function evaluateStrataTint(
  detailS: number,
  detailU: number,
  heightM: number,
  strength: number,
  invStepM: number,
  colorA: Rgb,
  colorB: Rgb,
): [number, number, number] {
  const st = clamp(strength, 0, 1);
  if (
    st <= 0 ||
    !Number.isFinite(invStepM) ||
    invStepM <= 0 ||
    !Number.isFinite(detailS) ||
    !Number.isFinite(detailU) ||
    !Number.isFinite(heightM)
  ) {
    return [1, 1, 1];
  }
  const tau = Math.PI * 2;
  const warp =
    Math.sin(detailS * 0.0065 + detailU * 0.0042) * 0.24 +
    Math.sin(detailS * 0.019 - detailU * 0.014) * 0.09;
  const phase = (heightM * invStepM + warp) * tau;
  const macro = 0.5 + 0.5 * Math.sin(phase);
  const fine = 0.5 + 0.5 * Math.sin(phase * 4.0 + 1.15);
  const ledge = 0.5 + 0.5 * Math.sin(phase * 9.0 + 2.3);
  const bandT = clamp(macro * 0.58 + fine * 0.28 + ledge * 0.14, 0, 1);
  const r = colorB[0] + (colorA[0] - colorB[0]) * bandT;
  const g = colorB[1] + (colorA[1] - colorB[1]) * bandT;
  const b = colorB[2] + (colorA[2] - colorB[2]) * bandT;
  const mean = Math.max(0.2126 * r + 0.7152 * g + 0.0722 * b, 0.12);
  // Apply strata both as relative luminance/chroma modulation anchored around neutral 1.0.
  const nr = r / mean;
  const ng = g / mean;
  const nb = b / mean;
  const lumMod = 0.68 + 0.58 * bandT;
  return [1 + (nr * lumMod - 1) * st, 1 + (ng * lumMod - 1) * st, 1 + (nb * lumMod - 1) * st];
}

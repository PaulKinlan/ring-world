// Seasonal appearance and snow-burial rules for ground cover (`#5209`, Design 62).
import { NEUTRAL_SEASON_LOOK, type SeasonLook } from '@arcward/core';
import {
  SEASON_DRY_MAX,
  SEASON_LUMA,
  SEASON_SNOW_SLOPE_EDGES,
  SEASON_SNOW_UP_EDGES,
  SEASON_STRAW,
  seasonDryTintCpu,
  seasonSnowOnFlatCpu,
  smoothstepWgsl,
} from '../season-look/index.ts';

/** Linear-RGB Rec. 709 luminance weights shared with `season-look`. */
export const GC_SEASON_LUMA: readonly [number, number, number] = SEASON_LUMA;
/** Straw target colour shared with `season-look`. */
export const GC_SEASON_STRAW: readonly [number, number, number] = SEASON_STRAW;
/** Maximum dry-grass shift toward straw shared with `season-look`. */
export const GC_SEASON_DRY_MAX = SEASON_DRY_MAX;
/** `normalUp` range over which flat ground holds snow (`SEASON_SNOW_UP_EDGES`). */
export const GC_SEASON_SNOW_UP_EDGES: readonly [number, number] = SEASON_SNOW_UP_EDGES;
/** `slope` (`0` flat .. `1` vertical) range over which snow slides off (`SEASON_SNOW_SLOPE_EDGES`). */
export const GC_SEASON_SNOW_SLOPE_EDGES: readonly [number, number] = SEASON_SNOW_SLOPE_EDGES;

/** Flat-ground snow cover at which all meadow grass clumps are fully buried and culled. */
export const GC_SNOW_FULL_BURIAL = 0.85;
/** Flat-ground snow cover at which tall shoreline reeds are fully buried and culled. */
export const GC_SNOW_REED_FULL_BURIAL = 0.9;
/** Flat-ground snow cover at which low forest-floor litter is fully buried and culled. */
export const GC_SNOW_LITTER_BURIAL = 0.3;
/** Maximum local snow cover that still allows warm-daylight pollen flecks. */
export const GC_SNOW_POLLEN_MAX = 0.1;
/** Minimum `leaf` factor required for warm-daylight pollen flecks. */
export const GC_LEAF_POLLEN_MIN = 0.35;
/** Minimum surviving grass clump height (m) matching `scatter.wgsl`. */
export const GC_MIN_CLUMP_HEIGHT_M = 0.015;
/** Maximum dormant-leaf straw shift on deciduous groundcover (`leaf -> 0`). */
export const GC_LEAF_STRAW_DECIDUOUS = 0.72;
/** Maximum dormant-leaf straw shift on evergreen groundcover (`leaf -> 0`). */
export const GC_LEAF_STRAW_EVERGREEN = 0.22;
/** Root snow-frosting blend strength so blades transition seamlessly into terrain snow. */
export const GC_SNOW_ROOT_BLEND = 0.72;
/** Spring flower tip blend strength at peak `bloom = 1` and `bloomAccent = 1`. */
export const GC_BLOOM_TIP_STRENGTH = 0.65;
/** Cool snow tint blended into partially buried blade roots. */
export const GC_SNOW_TINT_RGB: readonly [number, number, number] = [0.86, 0.9, 0.95];

/** Canonical season look presets used by unit and WebGPU tests. */
export const GROUNDCOVER_SEASON_PRESETS: Record<
  'neutral' | 'spring' | 'drySummer' | 'shallowSnow' | 'deepWinter',
  Readonly<SeasonLook>
> = {
  neutral: NEUTRAL_SEASON_LOOK,
  spring: {
    leaf: 1,
    turn: 0,
    snow: 0,
    dry: 0,
    bloom: 1,
    phaseSin: 1,
    phaseCos: 0,
    snowLineShiftM: 0,
  },
  drySummer: {
    leaf: 1,
    turn: 0.1,
    snow: 0,
    dry: 1,
    bloom: 0,
    phaseSin: 0,
    phaseCos: -1,
    snowLineShiftM: 200,
  },
  shallowSnow: {
    leaf: 0.2,
    turn: 0,
    snow: 0.45,
    dry: 0.4,
    bloom: 0,
    phaseSin: -0.7,
    phaseCos: 0.7,
    snowLineShiftM: -300,
  },
  deepWinter: {
    leaf: 0,
    turn: 0,
    snow: 1,
    dry: 0.5,
    bloom: 0,
    phaseSin: 0,
    phaseCos: 1,
    snowLineShiftM: -900,
  },
};

export type Rgb3 = readonly [number, number, number];

function clamp(x: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, x));
}

function mix1(a: number, b: number, t: number): number {
  return a * (1 - t) + b * t;
}

function mix3(a: Rgb3, b: Rgb3, t: number): [number, number, number] {
  return [mix1(a[0], b[0], t), mix1(a[1], b[1], t), mix1(a[2], b[2], t)];
}

/** CPU mirror of `seasonSnowOnFlat(terrainNormalUp, terrainSlopeSin)` from terrain `(dH/dS, dH/dU)`. */
export function groundCoverLocalSnow(
  look: Readonly<SeasonLook>,
  slopeS: number,
  slopeU: number,
): number {
  const slopeTan = Math.hypot(slopeS, slopeU);
  const normalUp = 1 / Math.sqrt(1 + slopeS * slopeS + slopeU * slopeU);
  const slopeSin = clamp(slopeTan * normalUp, 0, 1);
  return seasonSnowOnFlatCpu(look, normalUp, slopeSin);
}

/**
 * Height-aware snow visibility multiplier (`1` at no snow, `0` when fully buried).
 * Matches `scatter.wgsl` exactly: short blades bury first (~0.55 snow), taller clumps shorten
 * smoothly and reach full burial by `GC_SNOW_FULL_BURIAL` (`0.85`).
 */
export function groundCoverSnowVisibility(localSnow: number, rawHeightM: number): number {
  if (localSnow <= 1e-5) return 1;
  const threshold = clamp(0.55 + rawHeightM * 0.35, 0.55, GC_SNOW_FULL_BURIAL);
  return 1 - smoothstepWgsl(0.05, threshold, localSnow);
}

/** Returns `true` when a grass clump of `rawHeightM` is culled by snow burial in `scatter.wgsl`. */
export function groundCoverClumpBuried(
  look: Readonly<SeasonLook>,
  slopeS: number,
  slopeU: number,
  rawHeightM: number,
): boolean {
  const localSnow = groundCoverLocalSnow(look, slopeS, slopeU);
  if (localSnow >= GC_SNOW_FULL_BURIAL) return true;
  const vis = groundCoverSnowVisibility(localSnow, rawHeightM);
  return rawHeightM * vis < GC_MIN_CLUMP_HEIGHT_M;
}

/** CPU mirror of `seasonDryTint` + dormant-leaf straw tint applied in `scatter.wgsl`. */
export function groundCoverStrawTint(
  look: Readonly<SeasonLook>,
  rgb: Rgb3,
  isDeciduous: boolean,
): [number, number, number] {
  const dormant = clamp(1 - look.leaf, 0, 1);
  if (look.dry <= 1e-5 && dormant <= 1e-5) {
    return [rgb[0], rgb[1], rgb[2]];
  }
  const dry = seasonDryTintCpu(look, rgb);
  let out: [number, number, number] = [dry[0], dry[1], dry[2]];
  if (dormant > 1e-5) {
    const ls =
      SEASON_STRAW[0] * SEASON_LUMA[0] +
      SEASON_STRAW[1] * SEASON_LUMA[1] +
      SEASON_STRAW[2] * SEASON_LUMA[2];
    const lg2 = out[0] * SEASON_LUMA[0] + out[1] * SEASON_LUMA[1] + out[2] * SEASON_LUMA[2];
    const k2 = lg2 / ls;
    const straw2: Rgb3 = [SEASON_STRAW[0] * k2, SEASON_STRAW[1] * k2, SEASON_STRAW[2] * k2];
    const leafFactor = isDeciduous ? GC_LEAF_STRAW_DECIDUOUS : GC_LEAF_STRAW_EVERGREEN;
    out = mix3(out, straw2, dormant * leafFactor);
  }
  return out;
}

/** CPU mirror of seasonal bloom-accent packing in `scatter.wgsl`. */
export function groundCoverBloomAccent(
  look: Readonly<SeasonLook>,
  tint: number,
  rawTint: number,
  speciesBloomAccent: number,
): number {
  const base = tint * speciesBloomAccent;
  if (look.bloom <= 1e-5) return clamp(base, 0, 1);
  return clamp(base + look.bloom * speciesBloomAccent * (0.35 + 0.65 * rawTint), 0, 1);
}

/** CPU mirror of per-vertex spring flower tips & snow root frosting in `groundcover.wgsl`. */
export function groundCoverVertexSeasonColor(
  look: Readonly<SeasonLook>,
  bladeCol: Rgb3,
  foliageCol: Rgb3,
  lv: number,
  bloomAccent: number,
  localSnow: number,
): [number, number, number] {
  let out: [number, number, number] = [bladeCol[0], bladeCol[1], bladeCol[2]];
  if (look.bloom > 1e-5 && bloomAccent > 1e-5) {
    const tipMask = smoothstepWgsl(0.55, 0.96, lv) * bloomAccent * look.bloom;
    const petal: Rgb3 = [
      clamp(Math.max(foliageCol[0] * 1.45, 0.72), 0, 1),
      clamp(Math.max(foliageCol[1] * 1.2, 0.56), 0, 1),
      clamp(Math.max(foliageCol[2] * 1.55, 0.24), 0, 1),
    ];
    out = mix3(out, petal, tipMask * GC_BLOOM_TIP_STRENGTH);
  }
  if (localSnow > 1e-5) {
    const snowRoot = (1 - smoothstepWgsl(0, 0.7, lv)) * localSnow * GC_SNOW_ROOT_BLEND;
    out = mix3(out, GC_SNOW_TINT_RGB, snowRoot);
  }
  return out;
}

/** Whether warm-daylight pollen flecks may spawn under the given season look and slope. */
export function groundCoverPollenAllowed(
  look: Readonly<SeasonLook>,
  slopeS: number,
  slopeU: number,
): boolean {
  if (look.leaf < GC_LEAF_POLLEN_MIN) return false;
  return groundCoverLocalSnow(look, slopeS, slopeU) <= GC_SNOW_POLLEN_MAX;
}

// Distance LOD bands, rank-sorted prefix thinning, altitude-adaptive aerial extension,
// and cover-preserving cross-fade maths for instanced trees (docs/tasks/render-trees.md).
//
// Ground-level high-quality distances (metres, aglM <= 25 m); low quality halves every distance:
//   - Band 0 (full mesh, LOD 0):        0 .. 120 m  (dither cross-fade over 96 .. 120 m)
//   - Band 1 (simplified mesh, LOD 1): 96 .. 500 m  (fade in 96..120 m, fade out 400..500 m)
//   - Band 2 (impostor quads):        400 .. 3000 m (fade in 400..500 m)
//       * 100% -> 50% rank prefix over  800 .. 1000 m, kept scale grows 1 -> sqrt(2)
//       *  50% -> 20% rank prefix over 1440 .. 1800 m, kept scale grows sqrt(2) -> sqrt(5)
//       *  20% ->  0% horizon fade over 2400 .. 3000 m
//
// Flying extension (aglM > 25 m, full boost by 300 m AGL; low quality halves every distance):
//   - Band 1 expands smoothly 500 -> 750 m so 3D silhouettes hold beneath mid-altitude flight.
//   - Band 2 impostor skirt expands smoothly 3000 -> 5200 m with a 4th cover-preserving
//     ultra-far tier (20% -> 10% over 2720 .. 3400 m, kept scale grows sqrt(5) -> sqrt(10))
//     and a wider 30% horizon fade (3640 .. 5200 m) into far terrain canopy albedo.
//
// Kept impostor scale follows sqrt(1 + t), sqrt(2 + 3*t), and sqrt(5 + 5*t) so expected
// projected cover (fraction * weight * scale^2) stays identically 1.0 throughout thinning.
import type { Quality } from '@arcward/core';

/** Last fraction of each band spent cross-fading by dithered alpha (20%). */
export const BAND_FADE_FRACTION = 0.2;
/** AGL (m) below which ground-level tree LOD bands remain bit-identical. */
export const FLY_ALTITUDE_START_M = 25;
/** AGL (m) where flying tree draw-distance extension reaches 100%. */
export const FLY_ALTITUDE_FULL_M = 300;
/** High-quality end distance for the full-detail mesh band (m). */
export const FULL_BAND_END_HIGH_M = 120;
/** High-quality end distance for the simplified LOD-1 mesh band on the ground (m). */
export const SIMPLE_BAND_END_HIGH_M = 500;
/** High-quality end distance for the simplified LOD-1 mesh band when flying high (m). */
export const SIMPLE_BAND_END_FLY_HIGH_M = 750;
/** High-quality distance where impostor count finishes thinning from 100% to 50% on ground (m). */
export const IMPOSTOR_DENSE_END_HIGH_M = 1000;
/** High-quality distance where impostor count finishes thinning from 100% to 50% when flying (m). */
export const IMPOSTOR_DENSE_END_FLY_HIGH_M = 1400;
/** High-quality distance where impostor count finishes thinning from 50% to 20% on ground (m). */
export const IMPOSTOR_MID_END_HIGH_M = 1800;
/** High-quality distance where impostor count finishes thinning from 50% to 20% when flying (m). */
export const IMPOSTOR_MID_END_FLY_HIGH_M = 2500;
/** High-quality distance where flying ultra-far impostors finish thinning from 20% to 10% (m). */
export const IMPOSTOR_ULTRA_END_FLY_HIGH_M = 3400;
/** High-quality far distance where impostor quads finish fading out on ground (m). */
export const IMPOSTOR_BAND_END_HIGH_M = 3000;
/** High-quality far distance where impostor quads finish fading out when flying high (m). */
export const IMPOSTOR_BAND_END_FLY_HIGH_M = 5200;

/** Rank fraction retained past `impostorDenseEndM`. */
export const IMPOSTOR_MID_KEEP = 0.5;
/** Rank fraction retained past `impostorMidEndM`. */
export const IMPOSTOR_FAR_KEEP = 0.2;
/** Rank fraction retained past `impostorUltraEndM` when flying high. */
export const IMPOSTOR_ULTRA_KEEP = 0.1;
/** Area-preserving quad scale multiplier at 50% density: 1 / sqrt(0.5) = sqrt(2). */
export const IMPOSTOR_MID_SCALE = Math.SQRT2;
/** Area-preserving quad scale multiplier at 20% density: 1 / sqrt(0.2) = sqrt(5). */
export const IMPOSTOR_FAR_SCALE = Math.sqrt(5);
/** Area-preserving quad scale multiplier at 10% density: 1 / sqrt(0.1) = sqrt(10). */
export const IMPOSTOR_ULTRA_SCALE = Math.sqrt(10);

/** Bitflags for `TileBandSelection.bandMask`. */
export const BAND_BIT_FULL = 1;
export const BAND_BIT_SIMPLE = 2;
export const BAND_BIT_IMPOSTOR = 4;

export interface TreeBandDistances {
  readonly fullFadeStartM: number;
  readonly fullEndM: number;
  readonly simpleFadeStartM: number;
  readonly simpleEndM: number;
  readonly impostorDenseFadeStartM: number;
  readonly impostorDenseEndM: number;
  readonly impostorMidFadeStartM: number;
  readonly impostorMidEndM: number;
  /** Start of 20% -> 10% ultra-far thinning ramp when flying (`0` on ground = disabled). */
  readonly impostorUltraFadeStartM: number;
  /** End of 20% -> 10% ultra-far thinning ramp when flying (`0` on ground = disabled). */
  readonly impostorUltraEndM: number;
  readonly impostorFadeStartM: number;
  readonly impostorEndM: number;
}

export interface MutableTreeBandDistances {
  fullFadeStartM: number;
  fullEndM: number;
  simpleFadeStartM: number;
  simpleEndM: number;
  impostorDenseFadeStartM: number;
  impostorDenseEndM: number;
  impostorMidFadeStartM: number;
  impostorMidEndM: number;
  impostorUltraFadeStartM: number;
  impostorUltraEndM: number;
  impostorFadeStartM: number;
  impostorEndM: number;
}

/** Smooth altitude boost factor in `[0, 1]` (`0` at/below `25 m` AGL, `1` at/above `300 m` AGL). */
export function altitudeBandFactor(aglM: number): number {
  if (!Number.isFinite(aglM) || aglM <= FLY_ALTITUDE_START_M) return 0;
  if (aglM >= FLY_ALTITUDE_FULL_M) return 1;
  const t = (aglM - FLY_ALTITUDE_START_M) / (FLY_ALTITUDE_FULL_M - FLY_ALTITUDE_START_M);
  return Math.sqrt(t);
}

function writeBands(
  scale: number,
  altBoost: number,
  out: MutableTreeBandDistances,
): MutableTreeBandDistances {
  const keep = 1 - BAND_FADE_FRACTION;
  const fullEndM = FULL_BAND_END_HIGH_M * scale;
  const simpleEndM =
    (SIMPLE_BAND_END_HIGH_M + (SIMPLE_BAND_END_FLY_HIGH_M - SIMPLE_BAND_END_HIGH_M) * altBoost) *
    scale;
  const impostorDenseEndM =
    (IMPOSTOR_DENSE_END_HIGH_M +
      (IMPOSTOR_DENSE_END_FLY_HIGH_M - IMPOSTOR_DENSE_END_HIGH_M) * altBoost) *
    scale;
  const impostorMidEndM =
    (IMPOSTOR_MID_END_HIGH_M + (IMPOSTOR_MID_END_FLY_HIGH_M - IMPOSTOR_MID_END_HIGH_M) * altBoost) *
    scale;
  const impostorEndM =
    (IMPOSTOR_BAND_END_HIGH_M +
      (IMPOSTOR_BAND_END_FLY_HIGH_M - IMPOSTOR_BAND_END_HIGH_M) * altBoost) *
    scale;
  // Ground baseline fades the outer 20% (2400..3000 m); flying smoothly widens the dissolve
  // to 30% (3640..5200 m) while engaging the 20% -> 10% ultra-far tier continuously out of
  // 2400..3000 m -> 2720..3400 m so there is zero step discontinuity at 25 m AGL.
  const impostorFadeStartM =
    altBoost <= 0
      ? impostorEndM * keep
      : (IMPOSTOR_BAND_END_HIGH_M * keep +
          (IMPOSTOR_BAND_END_FLY_HIGH_M * 0.7 - IMPOSTOR_BAND_END_HIGH_M * keep) * altBoost) *
        scale;
  const impostorUltraEndM =
    altBoost <= 0
      ? 0
      : (IMPOSTOR_BAND_END_HIGH_M +
          (IMPOSTOR_ULTRA_END_FLY_HIGH_M - IMPOSTOR_BAND_END_HIGH_M) * altBoost) *
        scale;
  const impostorUltraFadeStartM = impostorUltraEndM * keep;

  out.fullFadeStartM = fullEndM * keep;
  out.fullEndM = fullEndM;
  out.simpleFadeStartM = simpleEndM * keep;
  out.simpleEndM = simpleEndM;
  out.impostorDenseFadeStartM = impostorDenseEndM * keep;
  out.impostorDenseEndM = impostorDenseEndM;
  out.impostorMidFadeStartM = impostorMidEndM * keep;
  out.impostorMidEndM = impostorMidEndM;
  out.impostorUltraFadeStartM = impostorUltraFadeStartM;
  out.impostorUltraEndM = impostorUltraEndM;
  out.impostorFadeStartM = impostorFadeStartM;
  out.impostorEndM = impostorEndM;
  return out;
}

function buildBands(scale: number, altBoost = 0): TreeBandDistances {
  return Object.freeze(
    writeBands(scale, altBoost, {
      fullFadeStartM: 0,
      fullEndM: 0,
      simpleFadeStartM: 0,
      simpleEndM: 0,
      impostorDenseFadeStartM: 0,
      impostorDenseEndM: 0,
      impostorMidFadeStartM: 0,
      impostorMidEndM: 0,
      impostorUltraFadeStartM: 0,
      impostorUltraEndM: 0,
      impostorFadeStartM: 0,
      impostorEndM: 0,
    }),
  );
}

const HIGH_BANDS = buildBands(1, 0);
const LOW_BANDS = buildBands(0.5, 0);

/**
 * Returns immutable band thresholds for `quality` and optional camera height above ground
 * `aglM` (`low` halves every distance; `aglM <= 25 m` returns cached ground constants).
 */
export function treeBandDistances(quality: Quality, aglM = 0): TreeBandDistances {
  const altBoost = altitudeBandFactor(aglM);
  const scale = quality === 'high' ? 1 : 0.5;
  if (altBoost <= 0) return quality === 'high' ? HIGH_BANDS : LOW_BANDS;
  return buildBands(scale, altBoost);
}

/** Allocation-free band lookup for per-frame `TreePass` encoding. */
export function treeBandDistancesInto(
  quality: Quality,
  aglM: number,
  out: MutableTreeBandDistances,
): TreeBandDistances {
  const altBoost = altitudeBandFactor(aglM);
  if (altBoost <= 0) return quality === 'high' ? HIGH_BANDS : LOW_BANDS;
  return writeBands(quality === 'high' ? 1 : 0.5, altBoost, out);
}

/**
 * Number of leading elements of a rank-sorted `PlantTile` required to cover every instance
 * with `rankNorm = index / totalCount < fraction`.
 */
export function prefixCountForFraction(totalCount: number, fraction: number): number {
  if (totalCount <= 0 || fraction <= 0) return 0;
  if (fraction >= 1) return totalCount;
  return Math.min(totalCount, Math.ceil(totalCount * fraction));
}

/** Rank-sorted prefix count active for a tile whose nearest point is `tileMinDistM` away. */
export function impostorPrefixCount(
  totalCount: number,
  tileMinDistM: number,
  bands: TreeBandDistances,
): number {
  if (totalCount <= 0 || tileMinDistM >= bands.impostorEndM) return 0;
  if (bands.impostorUltraEndM > 0 && tileMinDistM >= bands.impostorUltraEndM) {
    return prefixCountForFraction(totalCount, IMPOSTOR_ULTRA_KEEP);
  }
  if (tileMinDistM >= bands.impostorMidEndM) {
    return prefixCountForFraction(totalCount, IMPOSTOR_FAR_KEEP);
  }
  if (tileMinDistM >= bands.impostorDenseEndM) {
    return prefixCountForFraction(totalCount, IMPOSTOR_MID_KEEP);
  }
  return totalCount;
}

export interface TileBandSelection {
  full: boolean;
  simple: boolean;
  impostor: boolean;
  bandMask: number;
  activePrefix: number;
}

/**
 * Determines which LOD bands overlap a tile spanning `[tileMinDistM, tileMaxDistM]` and the
 * shortest safe rank-sorted instance prefix to evaluate for that tile.
 */
export function selectTileBands(
  tileMinDistM: number,
  tileMaxDistM: number,
  totalCount: number,
  bands: TreeBandDistances,
): TileBandSelection {
  if (totalCount <= 0 || tileMinDistM >= bands.impostorEndM || tileMaxDistM < 0) {
    return { full: false, simple: false, impostor: false, bandMask: 0, activePrefix: 0 };
  }
  const full = tileMinDistM < bands.fullEndM;
  const simple = tileMaxDistM >= bands.fullFadeStartM && tileMinDistM < bands.simpleEndM;
  const impostor = tileMaxDistM >= bands.simpleFadeStartM && tileMinDistM < bands.impostorEndM;
  const bandMask =
    (full ? BAND_BIT_FULL : 0) |
    (simple ? BAND_BIT_SIMPLE : 0) |
    (impostor ? BAND_BIT_IMPOSTOR : 0);
  const activePrefix =
    full || simple ? totalCount : impostorPrefixCount(totalCount, tileMinDistM, bands);
  return { full, simple, impostor, bandMask, activePrefix };
}

export interface TreeInstanceBandEval {
  /** Dither retention weight in [0, 1] for Band 0 (full mesh). */
  fullWeight: number;
  /** Dither retention weight in [0, 1] for Band 1 (simplified mesh). */
  simpleWeight: number;
  /** Dither retention weight in [0, 1] for Band 2 (impostor quad). */
  impostorWeight: number;
  /** Cover-preserving scale factor (>= 1) multiplied onto the impostor quad size. */
  impostorScale: number;
}

function ramp01(edge0: number, edge1: number, x: number): number {
  const span = edge1 - edge0;
  if (span <= 0) return x >= edge1 ? 1 : 0;
  const t = (x - edge0) / span;
  return t <= 0 ? 0 : Math.min(t, 1);
}

/** Pure TypeScript mirror of `cull.wgsl`'s per-instance cross-fade and impostor thinning math. */
export function evaluateTreeBands(
  distM: number,
  rankNorm: number,
  bands: TreeBandDistances,
): TreeInstanceBandEval {
  const t01 = ramp01(bands.fullFadeStartM, bands.fullEndM, distM);
  const t12 = ramp01(bands.simpleFadeStartM, bands.simpleEndM, distM);
  const fullWeight = 1 - t01;
  const simpleWeight =
    distM >= bands.fullFadeStartM && distM < bands.simpleEndM ? t01 * (1 - t12) : 0;

  let impostorWeight = 0;
  let impostorScale = 1;
  if (distM >= bands.simpleFadeStartM && distM < bands.impostorEndM) {
    const hasUltra = bands.impostorUltraEndM > 0;
    const tDense = ramp01(bands.impostorDenseFadeStartM, bands.impostorDenseEndM, distM);
    const tMid = ramp01(bands.impostorMidFadeStartM, bands.impostorMidEndM, distM);
    const tUltra = hasUltra
      ? ramp01(bands.impostorUltraFadeStartM, bands.impostorUltraEndM, distM)
      : 0;
    const tFar = ramp01(bands.impostorFadeStartM, bands.impostorEndM, distM);

    if (rankNorm >= IMPOSTOR_MID_KEEP) {
      impostorWeight = t12 * (1 - tDense);
      impostorScale = 1;
    } else if (rankNorm >= IMPOSTOR_FAR_KEEP) {
      impostorWeight = t12 * (1 - tMid);
      impostorScale = Math.sqrt(1 + tDense);
    } else if (hasUltra && rankNorm >= IMPOSTOR_ULTRA_KEEP) {
      impostorWeight = t12 * (1 - tUltra);
      impostorScale =
        distM < bands.impostorMidFadeStartM ? Math.sqrt(1 + tDense) : Math.sqrt(2 + 3 * tMid);
    } else {
      impostorWeight = t12 * (1 - tFar);
      if (distM < bands.impostorMidFadeStartM) {
        impostorScale = Math.sqrt(1 + tDense);
      } else if (!hasUltra || distM < bands.impostorUltraFadeStartM) {
        impostorScale = Math.sqrt(2 + 3 * tMid);
      } else {
        impostorScale = Math.sqrt(5 + 5 * tUltra);
      }
    }
  }
  return { fullWeight, simpleWeight, impostorWeight, impostorScale };
}

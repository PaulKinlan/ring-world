// Distance LOD bands, rank-sorted prefix thinning, and cover-preserving cross-fade maths
// for instanced trees (docs/tasks/render-trees.md).
//
// High quality distances (metres); low quality halves every distance:
//   - Band 0 (full mesh, LOD 0):        0 .. 120 m  (dither cross-fade over 96 .. 120 m)
//   - Band 1 (simplified mesh, LOD 1): 96 .. 500 m  (fade in 96..120 m, fade out 400..500 m)
//   - Band 2 (impostor quads):        400 .. 3000 m (fade in 400..500 m)
//       * 100% -> 50% rank prefix over  800 .. 1000 m, kept scale grows 1 -> sqrt(2)
//       *  50% -> 20% rank prefix over 1440 .. 1800 m, kept scale grows sqrt(2) -> sqrt(5)
//       *  20% ->  0% horizon fade over 2400 .. 3000 m
//
// Kept impostor scale follows sqrt(1 + t) and sqrt(2 + 3*t) so expected projected cover
// (fraction * weight * scale^2) stays identically 1.0 throughout every thinning ramp.
import type { Quality } from '@arcward/core';

/** Last fraction of each band spent cross-fading by dithered alpha (20%). */
export const BAND_FADE_FRACTION = 0.2;
/** High-quality end distance for the full-detail mesh band (m). */
export const FULL_BAND_END_HIGH_M = 120;
/** High-quality end distance for the simplified LOD-1 mesh band (m). */
export const SIMPLE_BAND_END_HIGH_M = 500;
/** High-quality distance where impostor count finishes thinning from 100% to 50% (m). */
export const IMPOSTOR_DENSE_END_HIGH_M = 1000;
/** High-quality distance where impostor count finishes thinning from 50% to 20% (m). */
export const IMPOSTOR_MID_END_HIGH_M = 1800;
/** High-quality far distance where impostor quads finish fading out (m). */
export const IMPOSTOR_BAND_END_HIGH_M = 3000;

/** Rank fraction retained past `impostorDenseEndM`. */
export const IMPOSTOR_MID_KEEP = 0.5;
/** Rank fraction retained past `impostorMidEndM`. */
export const IMPOSTOR_FAR_KEEP = 0.2;
/** Area-preserving quad scale multiplier at 50% density: 1 / sqrt(0.5) = sqrt(2). */
export const IMPOSTOR_MID_SCALE = Math.SQRT2;
/** Area-preserving quad scale multiplier at 20% density: 1 / sqrt(0.2) = sqrt(5). */
export const IMPOSTOR_FAR_SCALE = Math.sqrt(5);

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
  readonly impostorFadeStartM: number;
  readonly impostorEndM: number;
}

function buildBands(scale: number): TreeBandDistances {
  const keep = 1 - BAND_FADE_FRACTION;
  const fullEndM = FULL_BAND_END_HIGH_M * scale;
  const simpleEndM = SIMPLE_BAND_END_HIGH_M * scale;
  const impostorDenseEndM = IMPOSTOR_DENSE_END_HIGH_M * scale;
  const impostorMidEndM = IMPOSTOR_MID_END_HIGH_M * scale;
  const impostorEndM = IMPOSTOR_BAND_END_HIGH_M * scale;
  return Object.freeze({
    fullFadeStartM: fullEndM * keep,
    fullEndM,
    simpleFadeStartM: simpleEndM * keep,
    simpleEndM,
    impostorDenseFadeStartM: impostorDenseEndM * keep,
    impostorDenseEndM,
    impostorMidFadeStartM: impostorMidEndM * keep,
    impostorMidEndM,
    impostorFadeStartM: impostorEndM * keep,
    impostorEndM,
  });
}

const HIGH_BANDS = buildBands(1);
const LOW_BANDS = buildBands(0.5);

/** Returns immutable band thresholds for `quality` (`low` halves every distance). */
export function treeBandDistances(quality: Quality): TreeBandDistances {
  return quality === 'high' ? HIGH_BANDS : LOW_BANDS;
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
    const tDense = ramp01(bands.impostorDenseFadeStartM, bands.impostorDenseEndM, distM);
    const tMid = ramp01(bands.impostorMidFadeStartM, bands.impostorMidEndM, distM);
    const tFar = ramp01(bands.impostorFadeStartM, bands.impostorEndM, distM);

    if (rankNorm >= IMPOSTOR_MID_KEEP) {
      impostorWeight = t12 * (1 - tDense);
      impostorScale = 1;
    } else if (rankNorm >= IMPOSTOR_FAR_KEEP) {
      impostorWeight = t12 * (1 - tMid);
      impostorScale = Math.sqrt(1 + tDense);
    } else {
      impostorWeight = t12 * (1 - tFar);
      impostorScale =
        distM < bands.impostorMidFadeStartM ? Math.sqrt(1 + tDense) : Math.sqrt(2 + 3 * tMid);
    }
  }
  return { fullWeight, simpleWeight, impostorWeight, impostorScale };
}

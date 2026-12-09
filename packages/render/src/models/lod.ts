// Level-of-detail choice for model instances, by how big the model is on screen, with a
// cross-fade band at each threshold so a change of level never pops (render-model-pass, #1102).
//
// Pure functions, no GPU: the model pass calls them once per instance per frame, so they
// write into an object the caller owns and allocate nothing.
import { MODEL_LOD_COUNT } from '@arcward/core';

/**
 * Size on screen, in pixels of the internal resolution, of the model's bounding sphere
 * diameter at which each finer level takes over: level 0 at 160 px and over, level 1 from
 * 40 px, level 2 below that. One threshold between each pair of levels.
 *
 * With the import tool's triangle limits (prop 4000 / 1000 / 250, MODEL_LIMITS) this keeps
 * every level near or above 8 px² of screen per triangle, where small triangles stop
 * costing more than they show. Tune with the workbench (render-model-workbench) on real
 * hardware; the numbers here are a first guess, recorded in the log.
 */
export const MODEL_LOD_THRESHOLDS_PX: readonly number[] = [160, 40];

/**
 * Half-width of the cross-fade band round each threshold, in octaves (log2 of size). 0.2
 * octave is about ±15 %: an instance whose size is within it is drawn at both levels with
 * complementary dither, and the share moves linearly across the band.
 */
export const MODEL_LOD_BAND_OCTAVES = 0.2;

let lastBand = Number.NaN;
let lastRatio = 1;
/** 2 ** bandOctaves, remembered for the last band asked for. */
function bandRatio(bandOctaves: number): number {
  if (bandOctaves !== lastBand) {
    lastBand = bandOctaves;
    lastRatio = bandOctaves > 0 ? 2 ** bandOctaves : 1;
  }
  return lastRatio;
}

/** What `pickLod` chose. */
export interface LodPick {
  /** The level that covers most of the pixels: 0 is the finest. */
  lod: number;
  /** The other level drawn while in a cross-fade band, or -1 when there is none. */
  other: number;
  /** Share of pixels the `other` level covers, 0 .. 0.5 (0 when `other` is -1). */
  otherWeight: number;
}

export function createLodPick(): LodPick {
  return { lod: 0, other: -1, otherWeight: 0 };
}

/**
 * The level of detail for a model whose bounding sphere spans `projectedPx` pixels on
 * screen. Writes into `out` and returns it. Not finite or not positive counts as tiny
 * (coarsest level); infinite counts as huge (finest).
 */
export function pickLod(
  projectedPx: number,
  out: LodPick = createLodPick(),
  thresholds: readonly number[] = MODEL_LOD_THRESHOLDS_PX,
  bandOctaves: number = MODEL_LOD_BAND_OCTAVES,
): LodPick {
  const levels = Math.min(MODEL_LOD_COUNT, thresholds.length + 1);
  out.other = -1;
  out.otherWeight = 0;
  if (!(projectedPx > 0)) {
    // NaN, zero or negative.
    out.lod = levels - 1;
    return out;
  }
  if (projectedPx === Number.POSITIVE_INFINITY) {
    out.lod = 0;
    return out;
  }
  // Outside every band (the common case) needs no logarithm: compare with the band edges.
  const edge = bandRatio(bandOctaves);
  for (let i = 0; i < levels - 1; i++) {
    const t = thresholds[i] as number;
    if (projectedPx >= t * edge) {
      out.lod = i;
      return out;
    }
    if (projectedPx > t / edge && bandOctaves > 0) {
      // In the band: share of the finer level i goes 0 -> 1 as the size goes from the lower
      // edge to the upper, linearly in octaves.
      const d = Math.log2(projectedPx / t);
      const finer = (d + bandOctaves) / (2 * bandOctaves);
      if (finer >= 0.5) {
        out.lod = i;
        out.other = i + 1;
        out.otherWeight = 1 - finer;
      } else {
        out.lod = i + 1;
        out.other = i;
        out.otherWeight = finer;
      }
      if (out.otherWeight <= 0) out.other = -1;
      return out;
    }
  }
  out.lod = levels - 1;
  return out;
}

/**
 * Pixels on screen spanned by the diameter of a sphere of `radiusM` at `distanceM` from the
 * camera, for a vertical field of view `fovYRad` and a target `heightPx` tall. Inside the
 * sphere it is infinite.
 */
export function projectedSizePx(
  radiusM: number,
  distanceM: number,
  fovYRad: number,
  heightPx: number,
): number {
  if (!(radiusM > 0)) return 0;
  if (!(distanceM > radiusM)) return Number.POSITIVE_INFINITY;
  const focal = 1 / Math.tan(0.5 * fovYRad);
  return (radiusM / distanceM) * focal * heightPx;
}

/**
 * The dither keep range `[lo, hi)` of one drawn copy of an instance: a pixel is kept when its
 * screen noise (0..1) falls in it. The dominant level keeps the top `1 - otherWeight` of the
 * noise range and the other level the bottom `otherWeight`, so between them every pixel is
 * drawn once. The draw-distance `fade` (instance slot, 0..1) shrinks both ranges by the same
 * factor. Writes `[lo, hi]` into `out`.
 */
export function ditherKeepRange(
  dominant: boolean,
  otherWeight: number,
  fade: number,
  out: Float32Array | number[],
): void {
  const f = fade > 0 ? Math.min(fade, 1) : 0;
  const w = otherWeight > 0 ? Math.min(otherWeight, 0.5) : 0;
  if (dominant) {
    out[0] = w;
    out[1] = w + (1 - w) * f;
  } else {
    out[0] = 0;
    out[1] = w * f;
  }
}

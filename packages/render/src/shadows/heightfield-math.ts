// The numbers behind the height-field terrain shadow, with no WebGPU in them: how the
// levels are laid out round the camera, which terrain tiles fill a level, and the march
// towards the star. `heightfield.wgsl` does the same march on the GPU; the functions
// here are its mirror, so the tests can check it against exact geometry.
//
// The shadow lives in a small stack of square maps centred near the camera (levels).
// Level 0 has the finest texels; each level above has texels twice as large and covers
// twice the ground, so the stack reaches from the grass at your feet to ridges tens of
// kilometres away. A map is addressed by position on the ring, so any pass can look a
// point up without knowing which terrain tile it is on.
import { floorMod, type QualityLevel, TILE_BASE_M, TILE_QUADS } from '@arcward/core';

/** Texels along one side of a level. */
export const HF_TEXELS = 256;
/** Size of a level 0 texel, metres. Level i has texels of HF_TEXEL0_M * 2^i. */
export const HF_TEXEL0_M = 2;
/** A level's centre sits on multiples of this many texels. */
export const HF_SNAP_TEXELS = 32;
/** The camera may be this many texels from a level's centre before the level moves. */
export const HF_RECENTRE_TEXELS = 24;
/** Texels from the centre inside which a level is trusted (HF_TEXELS / 2 - HF_RECENTRE_TEXELS). */
export const HF_USABLE_TEXELS = HF_TEXELS / 2 - HF_RECENTRE_TEXELS;
/** How far a level marches towards the star, in its own texels. The level above takes over from there. */
export const HF_REACH_TEXELS = 96;
/**
 * Steps of one march: the first sample is three quarters of a texel out and each one
 * after is a texel further, so no texel on the way is jumped over.
 */
export const HF_STEPS = HF_REACH_TEXELS;
/** Height stored where no terrain tile was resident. Below any real ground. */
export const HF_NO_DATA = -1e30;
/** Rows of a level marched per frame on hero, so one update is spread over HF_TEXELS / this frames. */
export const HF_ROWS_PER_FRAME = 32;
/** Rows marched per frame by quality tier (laptop halves per-frame compute work to 16 rows). */
export const HF_ROWS_PER_FRAME_BY_LEVEL: Readonly<Record<QualityLevel, number>> = {
  laptop: 16,
  hero: HF_ROWS_PER_FRAME,
};

/** Size in metres of one texel of a level. */
export function hfTexelM(level: number): number {
  return HF_TEXEL0_M * 2 ** level;
}

/** Half the side of a level, metres. */
export function hfHalfM(level: number): number {
  return (HF_TEXELS / 2) * hfTexelM(level);
}

/** The terrain tile level whose samples are one level texel apart. */
export function hfTileLevel(level: number): number {
  return Math.round(Math.log2((hfTexelM(level) * TILE_QUADS) / TILE_BASE_M));
}

/**
 * Where a level should be centred for a camera at `cam` (one axis, absolute metres):
 * the nearest multiple of the snap distance.
 */
export function hfSnapCentre(cam: number, level: number): number {
  const snap = HF_SNAP_TEXELS * hfTexelM(level);
  return Math.round(cam / snap) * snap;
}

/** True when the camera has moved far enough from `centre` that the level should move. */
export function hfNeedsRecentre(
  camS: number,
  camU: number,
  centreS: number,
  centreU: number,
  level: number,
): boolean {
  const limit = HF_RECENTRE_TEXELS * hfTexelM(level);
  return Math.abs(camS - centreS) > limit || Math.abs(camU - centreU) > limit;
}

/** True when a point `d` metres from the centre (larger of the two axes) is inside the trusted part of a level. */
export function hfUsable(dS: number, dU: number, level: number): boolean {
  const limit = HF_USABLE_TEXELS * hfTexelM(level);
  return Math.abs(dS) < limit && Math.abs(dU) < limit;
}

/** One terrain tile copied into a level. Texel units are the level's. */
export interface HfBlit {
  /** Array layer of the terrain height texture. */
  layer: number;
  /** First level texel the tile covers, along s and u. May be negative or past the side. */
  x0: number;
  y0: number;
  /** Level texels the tile covers along a side. */
  span: number;
  /** Tile samples per level texel: 2 for a finer tile, 1 for a matching one, 0.5, 0.25, ... for coarser. */
  srcPerDst: number;
}

/** Finds the array layer of a resident tile, or -1. `ts` is already wrapped round the ring. */
export type HfLayerOf = (level: number, ts: number, tu: number) => number;

/** Coarser tile levels tried as fallbacks under the matching one. */
export const HF_COARSER_FALLBACKS = 3;
/** Most blits one level can need: 2 x 2, 2 x 2, 3 x 3, 5 x 5 and 9 x 9 tiles. */
export const HF_MAX_BLITS = 4 + 4 + 9 + 25 + 81;

/**
 * Lists the resident terrain tiles that cover a level, coarsest first, so drawing them in
 * order leaves the finest data on top. Tries tiles from HF_COARSER_FALLBACKS levels
 * coarser than the level's texels down to one level finer. Fills `out` and returns how
 * many it wrote; `out` must hold HF_MAX_BLITS entries.
 *
 * `centreS` and `centreU` are absolute metres and must be snapped (hfSnapCentre).
 */
export function hfPlanBlits(
  level: number,
  centreS: number,
  centreU: number,
  circumferenceM: number,
  layerOf: HfLayerOf,
  out: HfBlit[],
): number {
  const texel = hfTexelM(level);
  const half = hfHalfM(level);
  const minS = centreS - half;
  const minU = centreU - half;
  const ideal = hfTileLevel(level);
  let n = 0;
  for (let tl = ideal + HF_COARSER_FALLBACKS; tl >= ideal - 1; tl--) {
    if (tl < 0) continue;
    const edge = TILE_BASE_M * 2 ** tl;
    const around = circumferenceM / edge;
    // A tile level too coarse to fit round this ring does not exist.
    if (!Number.isInteger(around) || around < 1) continue;
    const span = edge / texel;
    const ts0 = Math.floor(minS / edge);
    const ts1 = Math.ceil((minS + 2 * half) / edge);
    const tu0 = Math.floor(minU / edge);
    const tu1 = Math.ceil((minU + 2 * half) / edge);
    for (let tu = tu0; tu < tu1; tu++) {
      for (let ts = ts0; ts < ts1; ts++) {
        const layer = layerOf(tl, floorMod(ts, around), tu);
        if (layer < 0 || n >= out.length) continue;
        const b = out[n++] as HfBlit;
        b.layer = layer;
        b.x0 = (ts * edge - minS) / texel;
        b.y0 = (tu * edge - minU) / texel;
        b.span = span;
        b.srcPerDst = TILE_QUADS / span;
      }
    }
  }
  return n;
}

/** What one march needs to know about the star. */
export interface HfMarchParams {
  /** Unit direction to the star in the local frame of the camera: x is +s, y is +u, z is up. */
  sunX: number;
  sunY: number;
  sunZ: number;
  /** Angular radius of the star, radians: sets how fast the penumbra widens. */
  sunAngularRadius: number;
}

/** Samples the ground height at an offset from the camera (metres along s and u), or HF_NO_DATA. */
export type HfHeightAt = (dS: number, dU: number) => number;

/** Result of one march: visibility of the star from 0 (in shadow) to 1 (lit), plus shadow ceiling heights. */
export interface HfVisibility {
  /** Counting every occluder up to the reach of this level, at the ground surface. */
  full: number;
  /** Counting only occluders in the far half of the reach: what the next finer level cannot see for itself. */
  far: number;
  /** Height (m above datum) below which a receiver stays at full shadow (`smoothstep` low edge). */
  darkFull?: number;
  /** Height (m above datum) above which a receiver clears all local occluders (`smoothstep` high edge). */
  clearFull?: number;
  /** Same lower height ceiling for occluders in the far half of the reach. */
  darkFar?: number;
  /** Same upper height ceiling for occluders in the far half of the reach. */
  clearFar?: number;
  /** True when at least one local occluder cast shadow (`v < 1`) in the full reach. */
  hasFull?: boolean;
  /** True when at least one local occluder cast shadow (`v < 1`) in the far half. */
  hasFar?: boolean;
}

/** The smallest penumbra half-angle used, radians: a sharper edge than this would alias on the texel grid. */
export const HF_MIN_SOFT_RAD = 0.01;
const HF_NIGHT_CEIL_M = 30_000;

function smoothstep01(x: number): number {
  const t = Math.min(Math.max(x, 0), 1);
  return t * t * (3 - 2 * t);
}

/**
 * Marches from a ground point towards the star and reports how much of the star is
 * visible. `dS`, `dU` are the point's offset from the camera in metres, `h` its height.
 * The same code, line for line, is `marchVisibility` in heightfield-march.wgsl.
 *
 * The ground is treated as flat under the march and the star's direction as the same
 * everywhere, which is the direction at the camera. Over the 33 km the coarsest level
 * covers that is the right model for relief; the ring's own curve hiding the star is the
 * light scheme's business (the task leaves shadows from the arch out).
 */
export function hfMarch(
  heightAt: HfHeightAt,
  level: number,
  dS: number,
  dU: number,
  h: number,
  p: HfMarchParams,
  out: HfVisibility,
): HfVisibility {
  out.full = 1;
  out.far = 1;
  out.darkFull = h > HF_NO_DATA * 0.5 ? h : 0;
  out.clearFull = out.darkFull;
  out.darkFar = out.darkFull;
  out.clearFar = out.darkFull;
  out.hasFull = false;
  out.hasFar = false;
  if (h <= HF_NO_DATA * 0.5) return out;
  if (p.sunZ <= 0) {
    out.full = 0;
    out.far = 0;
    out.darkFull = HF_NIGHT_CEIL_M;
    out.clearFull = HF_NIGHT_CEIL_M + 1;
    out.darkFar = HF_NIGHT_CEIL_M;
    out.clearFar = HF_NIGHT_CEIL_M + 1;
    out.hasFull = true;
    out.hasFar = true;
    return out;
  }
  const horiz = Math.hypot(p.sunX, p.sunY);
  if (horiz < 1e-5) return out; // star overhead: nothing can be in the way
  const dirS = p.sunX / horiz;
  const dirU = p.sunY / horiz;
  const tanE = p.sunZ / horiz;
  const texel = hfTexelM(level);
  const soft = Math.max(p.sunAngularRadius, HF_MIN_SOFT_RAD);
  // The ray starts a little above the ground, against rounding in the stored heights.
  const penBias = 0.02 + 0.02 * texel;
  const h0 = h + penBias;
  // The penumbra is never thinner than the height the ray gains over half a texel, so
  // the edge of a shadow is always about a texel wide on the ground: it then slides
  // smoothly as the star moves instead of jumping a texel at a time. Flat ground stays
  // exactly lit, because the first sample is already three quarters of a texel out.
  const minSoft = 0.5 * texel * tanE;
  const farFrom = HF_REACH_TEXELS * texel * 0.5;
  let t = texel * 0.75;
  let full = 1;
  let far = 1;
  let hasFull = false;
  let hasFar = false;
  let darkFull = h;
  let clearFull = h;
  let darkFar = h;
  let clearFar = h;
  for (let k = 0; k < HF_STEPS; k++) {
    const ground = heightAt(dS + dirS * t, dU + dirU * t);
    if (ground > HF_NO_DATA * 0.5) {
      const w = t * soft + minSoft;
      const rayH = h0 + t * tanE;
      const pen = (rayH - ground) / w;
      const v = Math.min(Math.max(pen * 0.5 + 0.5, 0), 1);
      full = Math.min(full, v);
      if (t >= farFrom) far = Math.min(far, v);
      if (v < 1) {
        const baseH = ground - t * tanE - penBias;
        const stepDark = baseH - w;
        const stepClear = baseH + w;
        if (!hasFull) {
          hasFull = true;
          darkFull = stepDark;
          clearFull = stepClear;
        } else {
          darkFull = Math.max(darkFull, stepDark);
          clearFull = Math.max(clearFull, stepClear);
        }
        if (t >= farFrom) {
          if (!hasFar) {
            hasFar = true;
            darkFar = stepDark;
            clearFar = stepClear;
          } else {
            darkFar = Math.max(darkFar, stepDark);
            clearFar = Math.max(clearFar, stepClear);
          }
        }
      }
    }
    t += texel;
  }
  out.full = full * full * (3 - 2 * full);
  out.far = far * far * (3 - 2 * far);
  out.darkFull = darkFull;
  out.clearFull = clearFull;
  out.darkFar = darkFar;
  out.clearFar = clearFar;
  out.hasFull = hasFull;
  out.hasFar = hasFar;
  return out;
}

/**
 * Visibility at a point as the finished maps hold it: this level's own march for what is
 * near, times the far part of every level above for what is beyond its reach, raised to
 * `receiverH` above the ring datum when the receiver sits above terrain occlusion.
 */
export function hfVisibility(
  heightAt: HfHeightAt,
  level: number,
  levels: number,
  dS: number,
  dU: number,
  h: number,
  p: HfMarchParams,
  scratch: HfVisibility,
  receiverH = h,
): number {
  const m0 = hfMarch(heightAt, level, dS, dU, h, p, scratch);
  let v = m0.full;
  let hasOcc = m0.hasFull ?? false;
  let dark = m0.darkFull ?? h;
  let clear = m0.clearFull ?? h;
  for (let j = level + 1; j < levels && v > 0; j++) {
    const mj = hfMarch(heightAt, j, dS, dU, h, p, scratch);
    v *= mj.far;
    if (mj.hasFar) {
      dark = hasOcc ? Math.max(dark, mj.darkFar ?? h) : (mj.darkFar ?? h);
      clear = hasOcc ? Math.max(clear, mj.clearFar ?? h) : (mj.clearFar ?? h);
      hasOcc = true;
    }
  }
  if (!hasOcc || receiverH <= h) return v;
  const elev = smoothstep01((receiverH - dark) / Math.max(clear - dark, 0.05));
  return Math.max(v, elev);
}

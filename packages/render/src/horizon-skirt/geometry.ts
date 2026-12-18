// Pure layout, radial-range, and uniform packing helpers for the curved overview horizon skirt
// (issue #266 PR 2 of 2). Draws behind resident CDLOD terrain (reversed-Z depthCompare: 'greater')
// using already-streamed OverviewData so teleporting or switching rings avoids raw sky gaps beneath
// distant terrain edges.
import type { RingPos, RingSpec } from '@arcward/core';
import { ringFraction } from '../frame/view.ts';
import { isCappedCylinder, isOneillWindowStrip, windowBandPairCount } from '../sky/oneill.ts';

/** Hue-preserving HDR radiance cap enforced on overview horizon skirt fragments. */
export const SKIRT_HDR_CAP = 8;

const DEFAULT_BANDED_STRIP = { ends: 'caps', bands: 6 } as const;

function isDefaultedBandedOneill(
  ring:
    | Pick<RingSpec, 'ends' | 'bands' | 'generator'>
    | { readonly ends?: unknown; readonly bands?: unknown; readonly generator?: unknown }
    | null
    | undefined,
): boolean {
  if (!ring || !isCappedCylinder(ring)) return false;
  const rawBands = 'bands' in ring ? ring.bands : undefined;
  const missingBands =
    rawBands === undefined ||
    rawBands === null ||
    (typeof rawBands === 'number' && !Number.isFinite(rawBands));
  if (!missingBands) return false;
  const gen = 'generator' in ring ? ring.generator : undefined;
  return typeof gen === 'string' && gen.trim().toLowerCase() === 'oneill-banded-v1';
}

/**
 * Number of O'Neill Option B `(land + window)` strip pairs for the horizon overview skirt.
 * Handles explicit `bands` (`6` -> `3` pairs, odd `3` -> `3` pairs) as well as defaulted
 * `ends: 'caps'` + `generator: 'oneill-banded-v1'` specs where `bands` is omitted or non-finite (`3` pairs).
 * Returns `0` for open rings and Option A continuous-land cylinders.
 */
export function horizonSkirtOneillBandPairCount(
  ring:
    | Pick<RingSpec, 'ends' | 'bands' | 'generator'>
    | { readonly ends?: unknown; readonly bands?: unknown; readonly generator?: unknown }
    | null
    | undefined,
): number {
  if (!isCappedCylinder(ring)) return 0;
  if (isDefaultedBandedOneill(ring)) {
    return windowBandPairCount(DEFAULT_BANDED_STRIP);
  }
  return windowBandPairCount(ring);
}

/**
 * Multi-tile wrap-safe and overflow-safe O'Neill Option B glass-bay predicate matching `oneill-banded-v1`
 * via `ringFraction(pos.ts0, pos.s, ring.circumferenceM)`.
 */
export function isHorizonSkirtPosInOneillWindow(
  ring: Pick<RingSpec, 'ends' | 'bands' | 'generator' | 'circumferenceM'> | null | undefined,
  pos: Pick<RingPos, 'ts0' | 's'>,
): boolean {
  const pairs = horizonSkirtOneillBandPairCount(ring);
  if (pairs <= 0 || !ring) return false;
  const C = ring.circumferenceM;
  if (!Number.isFinite(C) || C <= 0 || !Number.isFinite(pos.ts0) || !Number.isFinite(pos.s)) {
    return false;
  }
  const sNorm = ringFraction(pos.ts0, pos.s, C);
  if (isDefaultedBandedOneill(ring)) {
    return isOneillWindowStrip(DEFAULT_BANDED_STRIP, sNorm);
  }
  return isOneillWindowStrip(ring, sNorm);
}

/** Feature flag gating OverviewSkirtPass during rollout (`?flags=overview-skirt`). */
export const SKIRT_FLAG = 'overview-skirt';
/** Draw right after TerrainPass (200) and before SkyPass / AtmospherePass so Early-Z skips covered tiles. */
export const SKIRT_PASS_ORDER = 210;
/** Circumferential segments around the camera-centred exponential polar grid. */
export const SKIRT_ANGULAR_SEGS = 160;
/** Exponential radial rings from `innerM` out to `outerM` (160 * 32 * 2 = 10,240 triangles). */
export const SKIRT_RADIAL_RINGS = 32;
/** Total procedural triangle index count across the exponential polar skirt grid (`160 * 32 * 6 = 30,720`). */
export const SKIRT_VERTEX_COUNT = SKIRT_ANGULAR_SEGS * SKIRT_RADIAL_RINGS * 6;
/** Index count matching the indexed draw call (`SKIRT_ANGULAR_SEGS * SKIRT_RADIAL_RINGS * 6 = 30,720`). */
export const SKIRT_INDEX_COUNT = SKIRT_VERTEX_COUNT;
/** Unique vertices in the shared `(ANGULAR_SEGS + 1) x (RADIAL_RINGS + 1)` polar grid (`5,313`). */
export const SKIRT_UNIQUE_VERTEX_COUNT = (SKIRT_ANGULAR_SEGS + 1) * (SKIRT_RADIAL_RINGS + 1);
/** Uniform buffer layout size in float32 lanes (8 × vec4<f32> = 128 bytes). */
export const SKIRT_UNIFORM_FLOATS = 32;
export const SKIRT_UNIFORM_BYTES = SKIRT_UNIFORM_FLOATS * 4;

/** Default inner radius (metres) around the camera where the fallback skirt starts. */
export const SKIRT_INNER_MIN_M = 256;
/** Default outer horizon radius cap (metres) at low altitude, clamped further to one quarter of ring circumference. */
export const SKIRT_OUTER_MAX_M = 280_000;
/** Maximum outer horizon radius (metres) at high altitude (`camH > SKIRT_HIGH_ALT_START_M`). */
export const SKIRT_OUTER_HIGH_ALT_MAX_M = 2_400_000;
/** Altitude (metres) above which the outer skirt range expands smoothly beyond `SKIRT_OUTER_MAX_M`. */
export const SKIRT_HIGH_ALT_START_M = 5_000;
/** Additional outer radius (metres) per metre of camera altitude above `SKIRT_HIGH_ALT_START_M`. */
export const SKIRT_HIGH_ALT_SLOPE = 38;
/** Vertical downward bias (metres) + distance slope keeping the skirt strictly beneath settled CDLOD tiles. */
export const SKIRT_BIAS_BASE_M = 18;
export const SKIRT_BIAS_SLOPE = 0.008;
/** Distance cap (metres) beyond which downward bias stops growing so far mountains do not sink below the horizon. */
export const SKIRT_BIAS_MAX_RADIUS_M = 24_000;

export interface SkirtRange {
  readonly innerM: number;
  readonly outerM: number;
  readonly logRatio: number;
}

/**
 * Resident-terrain occlusion parameters keeping the coarse overview horizon skirt strictly
 * outside/beneath settled CDLOD terrain so coarse multi-km overview texels never float above
 * valleys, lakes, or foreground trees.
 */
export interface SkirtTerrainOcclusion {
  /** Minimum inner radius (m) to start the skirt outside resident CDLOD terrain. */
  readonly innerMinM?: number;
  /** Upper elevation clamp (m) applied to skirt vertices inside resident terrain coverage. */
  readonly nearFloorH?: number;
  /** Radius (m) up to which `nearFloorH` holds before smoothly releasing to true overview relief. */
  readonly nearReleaseM?: number;
}

function finiteOr(v: number | undefined, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

/**
 * Computes safe inner/outer radial bounds (metres) scaled to `ring.circumferenceM` and camera
 * altitude `camH` (`SKIRT_OUTER_MAX_M` at low altitude, extending smoothly up to
 * `SKIRT_OUTER_HIGH_ALT_MAX_M` when flying at high altitude).
 */
export function computeSkirtRange(ring: RingSpec, camH = 0): SkirtRange {
  const rawCirc =
    typeof ring?.circumferenceM === 'number' &&
    Number.isFinite(ring.circumferenceM) &&
    ring.circumferenceM > 0
      ? ring.circumferenceM
      : 2_000;
  const circ = Math.max(2_000, rawCirc);
  const safeAlt = typeof camH === 'number' && Number.isFinite(camH) && camH > 0 ? camH : 0;
  const altReach =
    safeAlt > SKIRT_HIGH_ALT_START_M
      ? SKIRT_OUTER_MAX_M + (safeAlt - SKIRT_HIGH_ALT_START_M) * SKIRT_HIGH_ALT_SLOPE
      : SKIRT_OUTER_MAX_M;
  const desiredOuter = Math.min(SKIRT_OUTER_HIGH_ALT_MAX_M, Math.max(SKIRT_OUTER_MAX_M, altReach));
  const outerM = Math.min(desiredOuter, circ * 0.25);
  const innerM = Math.min(SKIRT_INNER_MIN_M, outerM * 0.125);
  const logRatio = Math.log(Math.max(1.0001, outerM / Math.max(1, innerM)));
  return { innerM, outerM, logRatio };
}

/**
 * Packs float64-reduced camera coordinates, rim bounds, exponential radial spacing, overview
 * inverse texel sizes, and atmosphere tint into `out` (`length >= SKIRT_UNIFORM_FLOATS`).
 */
export function packSkirtUniforms(
  ring: RingSpec,
  camPos: RingPos,
  overviewWidth: number,
  overviewHeight: number,
  maxMip: number,
  out: Float32Array,
  options?: {
    readonly biasBaseM?: number;
    readonly biasSlope?: number;
    readonly terrain?: SkirtTerrainOcclusion | null;
    readonly hasHifiSky?: boolean;
    readonly hasOceanProbe?: boolean;
  },
): void {
  const circ = Math.max(
    1,
    typeof ring?.circumferenceM === 'number' &&
      Number.isFinite(ring.circumferenceM) &&
      ring.circumferenceM > 0
      ? ring.circumferenceM
      : 1,
  );
  const halfW = Math.max(
    1,
    typeof ring?.widthM === 'number' && Number.isFinite(ring.widthM) && ring.widthM > 0
      ? 0.5 * ring.widthM
      : 1,
  );
  const ts0 = finiteOr(camPos?.ts0, 0);
  const s = finiteOr(camPos?.s, 0);
  const rawSNorm = ringFraction(ts0, s, circ);
  const camSNorm = Number.isFinite(rawSNorm) && rawSNorm >= 0 && rawSNorm < 1 ? rawSNorm : 0;
  const camU = finiteOr(camPos?.u, 0);
  const camH = finiteOr(camPos?.h, 0);
  const range = computeSkirtRange(ring, camH);
  const terrain = options?.terrain;
  const rawInnerOverride = terrain?.innerMinM;
  const effInnerM =
    typeof rawInnerOverride === 'number' &&
    Number.isFinite(rawInnerOverride) &&
    rawInnerOverride > range.innerM
      ? Math.min(range.outerM * 0.5, rawInnerOverride)
      : range.innerM;
  const effLogRatio =
    effInnerM === range.innerM
      ? range.logRatio
      : Math.log(Math.max(1.0001, range.outerM / Math.max(1, effInnerM)));
  const biasBaseM = finiteOr(options?.biasBaseM, SKIRT_BIAS_BASE_M);
  const biasSlope = finiteOr(options?.biasSlope, SKIRT_BIAS_SLOPE);
  const tint = ring?.atmosphere?.tintRGB;
  const hasAir =
    typeof ring?.atmosphere?.density === 'number' &&
    Number.isFinite(ring.atmosphere.density) &&
    ring.atmosphere.density > 0
      ? 1
      : 0;
  const ow = Number.isFinite(overviewWidth) && overviewWidth > 0 ? overviewWidth : 1;
  const oh = Number.isFinite(overviewHeight) && overviewHeight > 0 ? overviewHeight : 1;

  // cam: x = camSNorm [0,1), y = camH (m), z = uMinRel (m), w = uMaxRel (m)
  out[0] = camSNorm;
  out[1] = camH;
  out[2] = -halfW - camU;
  out[3] = halfW - camU;
  // ring: x = 1 / circ, y = 1 / halfW, z = camUNorm, w = waterLevelM (datum = 0)
  out[4] = 1 / circ;
  out[5] = 1 / halfW;
  out[6] = camU / halfW;
  out[7] = 0;
  // radial: x = innerM, y = log(outerM / innerM), z = biasBaseM, w = biasSlope
  out[8] = effInnerM;
  out[9] = effLogRatio;
  out[10] = biasBaseM;
  out[11] = biasSlope;
  // tex: x = 1 / width, y = 1 / height, z = maxMip, w = hasAir
  out[12] = 1 / ow;
  out[13] = 1 / oh;
  out[14] = Math.max(0, finiteOr(maxMip, 0));
  out[15] = hasAir;
  // tint: xyz = linear atmosphere tint, w = 1 / (outerM) for mip/relief selection
  out[16] = Math.max(0, finiteOr(tint?.[0], 0));
  out[17] = Math.max(0, finiteOr(tint?.[1], 0));
  out[18] = Math.max(0, finiteOr(tint?.[2], 0));
  out[19] = 1 / range.outerM;
  // band: x = Option B O'Neill window bandPairs (0 on open rings & Option A; e.g. 3 for bands=6)
  //       y = nearFloorH (m), z = nearReleaseM (m), w = 1 when terrain-aware near clamp is active
  out[20] = horizonSkirtOneillBandPairCount(ring);
  const rawFloorH = terrain?.nearFloorH;
  const rawReleaseM = terrain?.nearReleaseM;
  let clampedNearRelease = 0;
  if (
    typeof rawFloorH === 'number' &&
    Number.isFinite(rawFloorH) &&
    typeof rawReleaseM === 'number' &&
    Number.isFinite(rawReleaseM) &&
    rawReleaseM > 0
  ) {
    clampedNearRelease = Math.min(range.outerM * 0.65, Math.max(effInnerM, rawReleaseM));
    out[21] = rawFloorH;
    out[22] = clampedNearRelease;
    out[23] = 1;
  } else {
    out[21] = 0;
    out[22] = 0;
    out[23] = 0;
  }
  // arch: x = archBlendStartM (m), y = outerM (m), z = archStarLum, w = hasHifiSky (0 or 1)
  const archBlendStartM = Math.min(
    range.outerM * 0.85,
    Math.max(range.outerM * 0.5, clampedNearRelease * 1.25),
  );
  const hasHifiSky = options?.hasHifiSky ? 1 : 0;
  const rawStarLum = finiteOr(ring?.star?.luminositySun, 1);
  const archStarLum = hasHifiSky > 0.5 ? Math.max(0.05, rawStarLum > 0 ? rawStarLum : 1) : 1;
  out[24] = archBlendStartM;
  out[25] = range.outerM;
  out[26] = archStarLum;
  out[27] = hasHifiSky;
  // ocean: x = hasOceanProbe (0 or 1), yzw = reserved
  out[28] = options?.hasOceanProbe ? 1 : 0;
  out[29] = 0;
  out[30] = 0;
  out[31] = 0;
}

const SKIRT_INDEX_TILE_COLS = 16;

/**
 * Builds the static `uint16` triangle index buffer sharing polar-grid corner vertices across
 * adjacent quads (`30,720` indices referencing `5,313` unique vertices instead of `30,720` VS runs),
 * ordered in 16-segment radial strips so adjacent ring vertices stay hot in the post-T&L cache.
 */
export function buildSkirtIndices(): Uint16Array {
  const indices = new Uint16Array(SKIRT_INDEX_COUNT);
  const stride = SKIRT_ANGULAR_SEGS + 1;
  let ptr = 0;
  for (let aBase = 0; aBase < SKIRT_ANGULAR_SEGS; aBase += SKIRT_INDEX_TILE_COLS) {
    const aEnd = Math.min(SKIRT_ANGULAR_SEGS, aBase + SKIRT_INDEX_TILE_COLS);
    for (let ri = 0; ri < SKIRT_RADIAL_RINGS; ri++) {
      for (let ai = aBase; ai < aEnd; ai++) {
        const v00 = ri * stride + ai;
        const v10 = (ri + 1) * stride + ai;
        const v11 = (ri + 1) * stride + (ai + 1);
        const v01 = ri * stride + (ai + 1);
        indices[ptr++] = v00;
        indices[ptr++] = v10;
        indices[ptr++] = v11;
        indices[ptr++] = v00;
        indices[ptr++] = v11;
        indices[ptr++] = v01;
      }
    }
  }
  return indices;
}

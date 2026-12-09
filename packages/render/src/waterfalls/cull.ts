// Distance, screen-size, frustum, and quality-tier mist culling for waterfalls & rim cascades (#325).
//
// Pure and allocation-free on its hot path (`cullWaterfallsInto`) so `WaterfallsPass.encode`
// evaluates every visible feature smoothly with zero per-frame allocations and zero popping.
import { TILE_BASE_M } from '@arcward/core';
import { deltaAlong } from '../frame/view.ts';
import { sincSafe } from '../wgsl/cylinder.ts';
import type { WaterfallFeature } from './features.ts';
import { tryCullFeaturesWasm } from './wasm/index.ts';

export type MistMode = 'none' | 'billboards' | 'volume';

export interface WaterfallCameraState {
  readonly camTs0: number;
  readonly camS: number;
  readonly camU: number;
  readonly camH: number;
  readonly yaw: number;
  readonly pitch: number;
  readonly fovRad: number;
  readonly aspect: number;
  readonly heightPx: number;
}

export interface VisibleWaterfall {
  feature: WaterfallFeature;
  /** Offset from camera to feature lip in local ring coords, metres. */
  lipMinusCamS: number;
  lipMinusCamU: number;
  /** Distance from camera to waterfall centre, metres. */
  distanceM: number;
  /** Vertical projected screen size at `distanceM`, CSS/device px. */
  projectedHeightPx: number;
  /** Horizontal projected screen size at `distanceM`, CSS/device px. */
  projectedWidthPx: number;
  /** Smooth distance + screen-size opacity multiplier in (0, 1]. */
  opacityScale: number;
  /** Selected mist representation for this tier, distance, and hero slot budget. */
  mistMode: MistMode;
  /** Smooth crossfade factor between billboard mist and hero ray-marched mist volume (0..1). */
  volumeWeight: number;
}

/** Maximum simultaneous ray-marched hero mist volumes per frame to keep fragment work bounded. */
export const MAX_HERO_MIST_VOLUMES = 8;
/** Minimum screen-space feature size (px) before interior waterfalls cull smoothly out. */
export const MIN_WATERFALL_SCREEN_PX = 1.25;
/** Minimum screen-space size (px) before km-scale rim cascades cull out (kept crisp at 200+ km). */
export const MIN_RIM_CASCADE_SCREEN_PX = 0.75;
/** Hard maximum distance (m) for rim cascades so they stay visible beyond 200 km on any ring. */
export const MAX_RIM_CASCADE_DIST_M = 500_000;
/** Maximum distance (m) for interior hero ray-marched volumes before blending into soft billboards. */
export const HERO_VOLUME_RANGE_M = 12_000;
/** Maximum distance (m) for rim cascade ray-marched mist volumes before billboard mist columns. */
export const RIM_VOLUME_RANGE_M = 180_000;

const scratchCamRel = new Float64Array(3);

/**
 * Allocation-free mirror of `cylinderCamRelPos` writing `[x, y, z]` into `out` at `offset`.
 * Keeps `cullWaterfallsInto` and `mist.ts` on one shared hot-path implementation.
 */
export function writeCylinderCamRelPos(
  ds: number,
  du: number,
  h: number,
  camH: number,
  radiusM: number,
  out: Float32Array | Float64Array,
  offset = 0,
): void {
  const cylR = Math.max(1000, radiusM);
  const theta = ds / cylR;
  const halfTheta = 0.5 * theta;
  const s1 = sincSafe(theta);
  const s2 = sincSafe(halfTheta);
  const sinHalf = halfTheta * s2;
  out[offset] = ds * s1 - h * (theta * s1);
  out[offset + 1] = du;
  out[offset + 2] = h - camH + ds * (s2 * sinHalf) - 2 * h * (sinHalf * sinHalf);
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

/** Max view distance for a feature in metres, scaling smoothly with drop height. */
export function maxWaterfallDistanceM(feature: Pick<WaterfallFeature, 'kind' | 'dropM'>): number {
  if (feature.kind === 'rimCascade' || feature.kind === 'dryCascade') {
    return MAX_RIM_CASCADE_DIST_M;
  }
  if (feature.kind === 'rapids') {
    return 6_000;
  }
  return Math.max(12_000, Math.min(80_000, feature.dropM * 140));
}

/** Evaluates culling, screen-space size, and tier mist mode for a single waterfall feature. */
export function evaluateWaterfallVisibility(
  feature: WaterfallFeature,
  cam: WaterfallCameraState,
  circumferenceM: number,
  radiusM: number,
  isHero: boolean,
  out?: VisibleWaterfall,
): VisibleWaterfall | null {
  if (
    feature.kind === 'rapids' ||
    !Number.isFinite(circumferenceM) ||
    !(circumferenceM > 0) ||
    !Number.isFinite(radiusM) ||
    !(radiusM > 0) ||
    !Number.isFinite(cam.camTs0) ||
    !Number.isFinite(cam.camS) ||
    !Number.isFinite(cam.camU) ||
    !Number.isFinite(cam.camH) ||
    !Number.isFinite(cam.yaw) ||
    !Number.isFinite(cam.pitch) ||
    !Number.isFinite(cam.fovRad) ||
    !(cam.fovRad > 0 && cam.fovRad < Math.PI) ||
    !Number.isFinite(cam.aspect) ||
    !(cam.aspect > 0) ||
    !Number.isFinite(cam.heightPx) ||
    !(cam.heightPx > 0) ||
    !Number.isFinite(feature.ts0) ||
    !Number.isFinite(feature.s) ||
    !Number.isFinite(feature.u) ||
    !Number.isFinite(feature.lipH) ||
    !Number.isFinite(feature.dropM) ||
    !(feature.dropM > 0) ||
    !Number.isFinite(feature.dischargeM3s) ||
    feature.dischargeM3s < 0 ||
    !Number.isFinite(feature.widthM) ||
    !(feature.widthM > 0) ||
    !Number.isFinite(feature.chuteRunM) ||
    feature.chuteRunM < 0 ||
    !Number.isFinite(feature.flowDirS) ||
    !Number.isFinite(feature.flowDirU) ||
    !(Math.hypot(feature.flowDirS, feature.flowDirU) > 1e-6)
  ) {
    return null;
  }

  const lipTs0 = feature.ts0;
  const lipS = feature.s;
  const lipMinusCamS = deltaAlong(cam.camTs0, cam.camS, lipTs0, lipS, circumferenceM);
  const lipMinusCamU = feature.u - cam.camU;

  // Center of fall (midpoint between crest lip and plunge base, plus downstream chute midpoint).
  const isRim = feature.kind === 'rimCascade' || feature.kind === 'dryCascade';
  const centerS = lipMinusCamS + feature.flowDirS * feature.chuteRunM * 0.5;
  const centerU = lipMinusCamU + feature.flowDirU * feature.chuteRunM * 0.5;
  const centerH = feature.lipH - feature.dropM * 0.5;
  writeCylinderCamRelPos(centerS, centerU, centerH, cam.camH, radiusM, scratchCamRel, 0);
  const distanceM = Math.hypot(
    scratchCamRel[0] as number,
    scratchCamRel[1] as number,
    scratchCamRel[2] as number,
  );

  const maxDist = maxWaterfallDistanceM(feature);
  if (!Number.isFinite(distanceM) || distanceM > maxDist) return null;

  // Approximate bounding sphere radius wrapping fall ribbon + mist plume/column.
  const plumeExtraH = isRim ? feature.dropM * 0.35 : Math.max(8, feature.dropM * 0.25);
  const plumeExtraW = isRim ? feature.widthM * 4.5 : feature.widthM * 2.5;
  const boundR =
    0.5 *
      Math.hypot(feature.dropM + plumeExtraH, feature.widthM + plumeExtraW + feature.chuteRunM) +
    12;

  // Loose sphere-cone frustum check against camera forward axis.
  if (distanceM > boundR) {
    const rx = scratchCamRel[0] as number;
    const ry = scratchCamRel[1] as number;
    const rz = scratchCamRel[2] as number;
    const cy = Math.cos(cam.yaw);
    const sy = Math.sin(cam.yaw);
    const cp = Math.cos(cam.pitch);
    const sp = Math.sin(cam.pitch);
    const fx = cp * cy;
    const fy = cp * sy;
    const fz = sp;
    const forwardDot = (rx * fx + ry * fy + rz * fz) / distanceM;
    const tanHalfY = Math.tan(cam.fovRad * 0.5);
    const tanHalfDiag = Math.hypot(tanHalfY * Math.max(1, cam.aspect), tanHalfY);
    const halfDiag = Math.atan(tanHalfDiag);
    const angularR = Math.asin(Math.min(1, boundR / distanceM));
    const minCos = Math.cos(Math.min(Math.PI, halfDiag + angularR + 0.08));
    if (forwardDot < minCos) return null;
  }

  const focalPx = (0.5 * Math.max(1, cam.heightPx)) / Math.max(1e-4, Math.tan(cam.fovRad * 0.5));
  const safeDist = Math.max(1, distanceM);
  const effHeightM = feature.dropM + plumeExtraH;
  const effWidthM = feature.widthM + (isRim ? plumeExtraW : feature.widthM);
  const projectedHeightPx = (effHeightM / safeDist) * focalPx;
  const projectedWidthPx = (effWidthM / safeDist) * focalPx;
  const maxPx = Math.max(projectedHeightPx, projectedWidthPx);
  const minPx = isRim ? MIN_RIM_CASCADE_SCREEN_PX : MIN_WATERFALL_SCREEN_PX;
  if (maxPx < minPx) return null;

  // Smooth fade over distance tail AND tiny pixel threshold -> zero popping.
  const distFade = 1 - smoothstep(maxDist * 0.72, maxDist, distanceM);
  const sizeFade = smoothstep(minPx, minPx * 2.4, maxPx);
  const opacityScale = distFade * sizeFade;
  if (opacityScale <= 0.002) return null;

  let mistMode: MistMode = 'none';
  let volumeWeight = 0;
  if (feature.kind !== 'dryCascade' && feature.dischargeM3s > 0) {
    const largeFall = isRim || feature.dropM >= 60 || feature.dischargeM3s >= 60;
    const volRange = isRim ? RIM_VOLUME_RANGE_M : HERO_VOLUME_RANGE_M;
    if (isHero && largeFall && distanceM < volRange) {
      mistMode = 'volume';
      volumeWeight = 1 - smoothstep(volRange * 0.75, volRange, distanceM);
    } else {
      mistMode = 'billboards';
    }
  }

  const target: VisibleWaterfall = out ?? {
    feature,
    lipMinusCamS,
    lipMinusCamU,
    distanceM,
    projectedHeightPx,
    projectedWidthPx,
    opacityScale,
    mistMode,
    volumeWeight,
  };
  target.feature = feature;
  target.lipMinusCamS = lipMinusCamS;
  target.lipMinusCamU = lipMinusCamU;
  target.distanceM = distanceM;
  target.projectedHeightPx = projectedHeightPx;
  target.projectedWidthPx = projectedWidthPx;
  target.opacityScale = opacityScale;
  target.mistMode = mistMode;
  target.volumeWeight = volumeWeight;
  return target;
}

function finalizeVisibleBatch(visible: VisibleWaterfall[], cap: number, isHero: boolean): number {
  // Sort back-to-front by world distance for clean HDR alpha blending.
  visible.sort((a, b) => b.distanceM - a.distanceM);

  if (visible.length > cap) {
    // Keep the nearest `cap` (at the end of the descending distance list).
    const drop = visible.length - cap;
    visible.copyWithin(0, drop);
    visible.length = cap;
  }

  // Enforce hero volumetric mist cap: nearest large falls win; overflow degrades smoothly to billboards.
  if (isHero) {
    let volumesUsed = 0;
    for (let i = visible.length - 1; i >= 0; i--) {
      const item = visible[i] as VisibleWaterfall;
      if (item.mistMode !== 'volume') continue;
      if (volumesUsed < MAX_HERO_MIST_VOLUMES) {
        volumesUsed++;
      } else {
        item.mistMode = 'billboards';
        item.volumeWeight = 0;
      }
    }
  }

  return visible.length;
}

/**
 * Pure TypeScript reference implementation of `cullWaterfallsInto` for parity tests and
 * fallback when synchronous WASM compilation is unavailable.
 */
export function cullWaterfallsIntoTs(
  features: readonly WaterfallFeature[],
  cam: WaterfallCameraState,
  circumferenceM: number,
  radiusM: number,
  isHero: boolean,
  maxInstances: number,
  pool: VisibleWaterfall[],
  visible: VisibleWaterfall[],
): number {
  visible.length = 0;
  const cap = Number.isFinite(maxInstances) ? Math.floor(maxInstances) : 0;
  const firstFeature = features[0];
  if (cap <= 0 || !firstFeature) return 0;

  let poolIdx = 0;
  for (let i = 0; i < features.length; i++) {
    const f = features[i] as WaterfallFeature;
    if (f.kind === 'rapids') continue;
    let slot = pool[poolIdx];
    if (!slot) {
      slot = {
        feature: firstFeature,
        lipMinusCamS: 0,
        lipMinusCamU: 0,
        distanceM: 0,
        projectedHeightPx: 0,
        projectedWidthPx: 0,
        opacityScale: 0,
        mistMode: 'none',
        volumeWeight: 0,
      };
      pool[poolIdx] = slot;
    }
    const vis = evaluateWaterfallVisibility(f, cam, circumferenceM, radiusM, isHero, slot);
    if (vis) {
      visible.push(vis);
      poolIdx++;
    }
  }

  return finalizeVisibleBatch(visible, cap, isHero);
}

/**
 * Allocation-free batch cull into caller-owned `pool` & `visible` array.
 * Sorts visible items back-to-front by `distanceM` for correct alpha compositing and caps
 * simultaneous ray-marched hero mist volumes to `MAX_HERO_MIST_VOLUMES`.
 * Uses the synchronous zero-import WASM kernel when available and falls back cleanly to pure TS.
 */
export function cullWaterfallsInto(
  features: readonly WaterfallFeature[],
  cam: WaterfallCameraState,
  circumferenceM: number,
  radiusM: number,
  isHero: boolean,
  maxInstances: number,
  pool: VisibleWaterfall[],
  visible: VisibleWaterfall[],
): number {
  visible.length = 0;
  const cap = Number.isFinite(maxInstances) ? Math.floor(maxInstances) : 0;
  const firstFeature = features[0];
  if (cap <= 0 || !firstFeature) return 0;

  if (
    tryCullFeaturesWasm(
      features,
      cam,
      circumferenceM,
      radiusM,
      isHero,
      pool,
      visible,
      evaluateWaterfallVisibility,
    )
  ) {
    return finalizeVisibleBatch(visible, cap, isHero);
  }
  return cullWaterfallsIntoTs(
    features,
    cam,
    circumferenceM,
    radiusM,
    isHero,
    maxInstances,
    pool,
    visible,
  );
}

/**
 * Convenience converter for callers that have a floating-origin camera (`obs`/`Renderer.view`).
 */
export function cameraStateFromAbsS(
  camAbsS: number,
  camU: number,
  camH: number,
  yaw: number,
  pitch: number,
  fovRad: number,
  aspect: number,
  heightPx: number,
  circumferenceM: number,
): WaterfallCameraState {
  const wrapped = ((camAbsS % circumferenceM) + circumferenceM) % circumferenceM;
  const camTs0 = Math.floor(wrapped / TILE_BASE_M);
  const camS = wrapped - camTs0 * TILE_BASE_M;
  return {
    camTs0,
    camS,
    camU,
    camH,
    yaw,
    pitch,
    fovRad,
    aspect,
    heightPx,
  };
}

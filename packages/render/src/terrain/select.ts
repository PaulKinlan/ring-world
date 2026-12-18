// Pure CDLOD quadtree tile selection over (s, u) around the camera (levels 0..12).
//
// Invariants guaranteed by construction:
// 1. Adjacent tiles differ by at most 1 level (including across the s = 0 wrap seam),
//    because split range(L) = C * edge(L) with C >= 3.5 > 2 * sqrt(2).
// 2. At every L / L+1 boundary, level L finishes morphing (dist >= morphEnd(L)) while
//    level L+1 has not started morphing (dist <= morphStart(L+1)), eliminating T-junctions.
// 3. Tiles wrap seamlessly in s modulo tilesAround(level, C) and respect rim walls +-W/2.
// 4. Deterministic for identical inputs; `selectTilesInto` allocates nothing per frame.
import { type Quality, TILE_BASE_M, TILE_QUADS, tileEdgeM } from '@arcward/core';
import { applyCurvatureBiasInto, CurvatureBiasScratch } from './curvature-cdlod.ts';
import {
  buildFrustumPlanes,
  computeMorphStartRatio,
  createSelectScratch,
  MAX_TILE_LEVEL,
  MIN_LOD_MULTIPLIER,
  type SelectedTile,
  type SelectParams,
  type SelectScratch,
} from './select-frustum.ts';
import { selectTilesIntoTs } from './select-ts.ts';
import { selectTilesIntoWasm } from './select-wasm.ts';
import { getTerrainSelectWasmKernel } from './wasm.ts';

export {
  computeMorphStartRatio,
  createSelectScratch,
  MAX_TILE_LEVEL,
  MIN_LOD_MULTIPLIER,
  type SelectedTile,
  type SelectParams,
  type SelectScratch,
};

/**
 * Highest CDLOD quadtree level (`0..MAX_TILE_LEVEL`) whose tile edge cleanly divides
 * `circumferenceM` (at least one full tile around the ring).
 * - Open rings (`C >= 262,144 m`, multiples of `CIRC_QUANTUM_M`): `12` (`262,144 m`).
 * - Rama cylinder (`C = 49,152 m = 3 × 16,384 m`): `8` (`16,384 m`, 3 roots around).
 * - Island Three cylinder (`C = 20,480 m = 5 × 4,096 m`): `6` (`4,096 m`, 5 roots around).
 */
export function maxTerrainLevelForCircumference(circumferenceM: number): number {
  if (!Number.isFinite(circumferenceM) || circumferenceM <= 0) return 0;
  for (let level = MAX_TILE_LEVEL; level >= 0; level--) {
    const edge = tileEdgeM(level);
    if (circumferenceM >= edge && circumferenceM % edge === 0) {
      return level;
    }
  }
  return 0;
}

/**
 * Base CDLOD split-multiplier cap for the `high` tier (#4722).
 * At the in-game camera FOV (`DEFAULT_FOV_RAD = 0.8820`, 80 deg horizontal), `sseC` reaches 5.59 at
 * 1080p and 7.85 at MacBook Retina 1518p. Capping base C at 3.85 (extending +14% to 4.389 in flight)
 * keeps outer-ring quads at 4.64 px (1080p) and 6.52 px (Retina 1518p) — both inside
 * `targetQuadPx = 8` — while cutting ~26–29% of drawn terrain tiles across prepass, color, and shadows.
 */
export const HIGH_LOD_BASE_CAP = 3.85;

/**
 * Computes the CDLOD split multiplier C (so range(L) = C * edge(L)) from screen-space error,
 * quality, and optional camera altitude above ground (`aglM`). Clamped to C >= 3.5 so 2:1 balance
 * (C > 2*sqrt(2)) and clean morph bands hold unconditionally across all viewport sizes and FOVs.
 * When flying (`aglM > 25 m`), smoothly extends C by up to +18% (high) / +12% (low) so mid/far
 * terrain tiles retain crisp silhouette and coastline detail without breaking cache capacity caps.
 */
export function computeLodMultiplier(
  quality: Quality,
  viewportHeight: number,
  fovRad: number,
  aglM = 0,
): number {
  const safeFov = Math.max(0.2, Math.min(2.8, Number.isFinite(fovRad) ? fovRad : 1.2));
  const safeHeight = Number.isFinite(viewportHeight) ? Math.max(1, viewportHeight) : 1;
  const focalPx = safeHeight / (2 * Math.tan(safeFov * 0.5));
  // Target screen-space size per quad: ~10 px on low, ~8 px on high (higher focalPx -> larger C).
  const targetQuadPx = quality === 'high' ? 8 : 10;
  // Since quadSize(L) = edge(L) / TILE_QUADS, range(L) / edge(L) = focalPx / (targetQuadPx * TILE_QUADS) * margin.
  // Multiply by 2.5 so geometric error stays around ~1-2 px for typical slopes.
  const sseC = (focalPx * 2.5) / (targetQuadPx * TILE_QUADS);
  const safeAgl = Number.isFinite(aglM) ? Math.max(0, aglM) : 0;
  const rawFlyT = safeAgl > 25 ? Math.min(1, (safeAgl - 25) / 325) : 0;
  const flyT = rawFlyT * rawFlyT * (3 - 2 * rawFlyT);
  if (quality === 'high') {
    // Cap high-tier base multiplier at HIGH_LOD_BASE_CAP (3.85; +14% -> 4.389 flying) so 1080p and
    // Retina internal buffers avoid quadratic C^2 tile/vertex blowups at DEFAULT_FOV_RAD (#4722).
    const base = Math.max(MIN_LOD_MULTIPLIER, Math.min(HIGH_LOD_BASE_CAP, sseC));
    return Math.min(5.0, base * (1 + 0.14 * flyT));
  }
  const base = Math.max(MIN_LOD_MULTIPLIER, Math.min(4.5, sseC));
  return Math.min(4.95, base * (1 + 0.12 * flyT));
}

/** Default draw horizon (m) by quality and camera altitude. */
export function defaultMaxDrawDist(
  quality: Quality,
  camHeightM: number,
  circumferenceM: number,
): number {
  if (!Number.isFinite(circumferenceM) || circumferenceM <= 0) return 0;
  const base = quality === 'high' ? 600_000 : 400_000;
  const safeAlt = Number.isFinite(camHeightM) ? Math.max(0, camHeightM) : 0;
  const fromAlt = safeAlt * 10;
  const desired = Math.min(1_000_000, Math.max(base, fromAlt));
  return Math.min(circumferenceM * 0.5, desired);
}

/**
 * Pure CDLOD tile selection writing into `scratch` (zero per-frame allocations once warm).
 * Returns the number of selected tiles in `scratch.tiles[0..count-1]`.
 */
export function selectTilesInto(params: SelectParams, scratch: SelectScratch): number {
  const { ring, cam, yaw, pitch, quality } = params;
  const C = ring.circumferenceM;
  const R = ring.radiusM;
  const halfW = ring.widthM * 0.5;
  if (
    !Number.isFinite(C) ||
    C <= 0 ||
    !Number.isFinite(R) ||
    R <= 0 ||
    !Number.isFinite(halfW) ||
    halfW <= 0 ||
    !Number.isFinite(cam.ts0) ||
    !Number.isFinite(cam.s) ||
    !Number.isFinite(cam.u) ||
    !Number.isFinite(cam.h) ||
    !Number.isFinite(yaw) ||
    !Number.isFinite(pitch)
  ) {
    scratch.count = 0;
    return 0;
  }
  const fovRad = Number.isFinite(params.fovRad) ? params.fovRad : 1.2;
  const aspect = Number.isFinite(params.aspect) ? params.aspect : 16 / 9;
  const viewportHeight = Number.isFinite(params.viewportHeight) ? params.viewportHeight : 1080;
  const refH = Number.isFinite(params.refH) ? params.refH : 0;
  const frustumCull = params.frustumCull ?? true;
  const baseDrawDist =
    params.maxDrawDistM !== undefined && Number.isFinite(params.maxDrawDistM)
      ? Math.max(0, Math.min(C * 0.5, params.maxDrawDistM))
      : defaultMaxDrawDist(quality, cam.h - refH, C);
  const cap =
    params.maxTiles !== undefined && Number.isFinite(params.maxTiles)
      ? Math.max(0, Math.floor(params.maxTiles))
      : Number.POSITIVE_INFINITY;
  if (cap === 0) {
    scratch.count = 0;
    return 0;
  }
  const dz = cam.h - refH;
  const baseLodC = computeLodMultiplier(quality, viewportHeight, fovRad, dz);
  const focalPx = Math.max(1, viewportHeight) / (2 * Math.tan(Math.max(0.1, fovRad) * 0.5));
  const minPhysH = -Math.min(R * 0.1, 20_000);
  const maxPhysH = Math.min(R * 0.9, Math.max(ring.rimWallHeightM + 20_000, 50_000));
  const planes = scratch.planes;

  if (frustumCull) {
    buildFrustumPlanes(yaw, pitch, fovRad, aspect, planes);
  }

  const rootLevel = maxTerrainLevelForCircumference(C);
  const wasm = getTerrainSelectWasmKernel();
  let selectedCount = -1;
  if (wasm && TILE_BASE_M === 64 && rootLevel === MAX_TILE_LEVEL && MAX_TILE_LEVEL === 12) {
    const status = selectTilesIntoWasm(
      wasm,
      params,
      C,
      R,
      halfW,
      dz,
      focalPx,
      baseLodC,
      baseDrawDist,
      cap,
      frustumCull,
      minPhysH,
      maxPhysH,
      planes,
      scratch,
    );
    if (status === 0) selectedCount = scratch.count;
  }
  if (selectedCount < 0) {
    selectedCount = selectTilesIntoTs(params, scratch, {
      C,
      R,
      halfW,
      rootLevel,
      fovRad,
      aspect,
      viewportHeight,
      refH,
      frustumCull,
      baseDrawDist,
      cap,
      baseLodC,
      focalPx,
      dz,
      minPhysH,
      maxPhysH,
    });
  }
  if (params.tileCurvature && selectedCount > 0) {
    scratch.curvature ??= new CurvatureBiasScratch();
    scratch.count = applyCurvatureBiasInto(
      {
        ring,
        cam,
        yaw,
        pitch,
        refH,
        baseLodC,
        morphStartRatio: computeMorphStartRatio(baseLodC),
        focalPx,
        maxLevel: rootLevel,
        cap,
        tileCurvature: params.tileCurvature,
      },
      scratch.tiles,
      selectedCount,
      scratch.curvature,
    );
  }
  return scratch.count;
}

/** Pure functional wrapper returning a freshly allocated list of selected tiles. */
export function selectTiles(params: SelectParams): SelectedTile[] {
  const scratch = createSelectScratch();
  const n = selectTilesInto(params, scratch);
  return Array.from({ length: n }, (_, i) => {
    const s = scratch.tiles[i] as SelectedTile;
    return {
      key: { level: s.key.level, ts: s.key.ts, tu: s.key.tu },
      morph: s.morph,
      morphStart: s.morphStart,
      morphEnd: s.morphEnd,
      distanceM: s.distanceM,
      screenPx: s.screenPx,
      viewDot: s.viewDot ?? 1,
    };
  });
}

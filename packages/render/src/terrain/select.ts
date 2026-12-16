// Pure CDLOD quadtree tile selection over (s, u) around the camera (levels 0..12).
//
// Invariants guaranteed by construction:
// 1. Adjacent tiles differ by at most 1 level (including across the s = 0 wrap seam),
//    because split range(L) = C * edge(L) with C >= 3.5 > 2 * sqrt(2).
// 2. At every L / L+1 boundary, level L finishes morphing (dist >= morphEnd(L)) while
//    level L+1 has not started morphing (dist <= morphStart(L+1)), eliminating T-junctions.
// 3. Tiles wrap seamlessly in s modulo tilesAround(level, C) and respect rim walls +-W/2.
// 4. Deterministic for identical inputs; `selectTilesInto` allocates nothing per frame.
import {
  floorMod,
  type Quality,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
  TILE_LEVELS,
  TILE_QUADS,
  type TileKey,
  tileEdgeM,
  tilesAround,
} from '@arcward/core';
import { NEAR_M } from '../frame/camera.ts';
import { deltaAlong } from '../frame/view.ts';
import { applyCurvatureBiasInto, CurvatureBiasScratch } from './curvature-cdlod.ts';
import {
  getTerrainSelectWasmKernel,
  TERRAIN_SELECT_FLAG_BOUNDS_QUERY,
  TERRAIN_SELECT_FLAG_EXPLICIT_BOUNDS,
  TERRAIN_SELECT_FLAG_FRUSTUM,
  TERRAIN_SELECT_FLAG_HAS_CAP,
  TERRAIN_SELECT_WASM_TILE_STRIDE,
  type TerrainSelectWasmKernel,
} from './wasm.ts';

export const MAX_TILE_LEVEL = TILE_LEVELS - 1;
/** Minimum CDLOD split multiplier C (> 2 * sqrt(2)) preserving 2:1 balance and morph alignment. */
export const MIN_LOD_MULTIPLIER = 3.5;

const LOCAL_TILE_BASE_M = TILE_BASE_M;
const LOCAL_MAX_TILE_LEVEL = MAX_TILE_LEVEL;
const LOCAL_MIN_LOD_MULTIPLIER = MIN_LOD_MULTIPLIER;
const WASM_TILE_STRIDE = TERRAIN_SELECT_WASM_TILE_STRIDE;
const LEVEL_EDGE_M = Float64Array.from({ length: 16 }, (_, l) => TILE_BASE_M * 2 ** l);
const LEVEL_HALF_SCALE0 = Int32Array.from({ length: 16 }, (_, l) => (1 << l) >> 1);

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

const LOD_CAP_SEARCH_STEPS = 6;
const DIST_CAP_SEARCH_STEPS = 16;

export interface SelectParams {
  ring: RingSpec;
  cam: RingPos;
  yaw: number;
  pitch: number;
  fovRad: number;
  aspect: number;
  viewportHeight: number;
  quality: Quality;
  /** Reference ground height under the camera (m); keeps fine LOD underfoot on high mountains. */
  refH: number;
  /** When true (default), culls tiles outside the camera frustum (keeping a near safety margin). */
  frustumCull?: boolean;
  /** Optional draw horizon override (m). */
  maxDrawDistM?: number;
  /**
   * Optional upper bound on selected tile count (e.g. `TerrainCache.capacity`).
   * When exceeded, the CDLOD multiplier is smoothly lowered down to `MIN_LOD_MULTIPLIER` (3.5,
   * preserving 2:1 quadtree balance and morph ranges), and if the view still overflows, the
   * effective draw distance is shortened until the selection fits.
   */
  maxTiles?: number;
  /** Explicit conservative terrain height band for frustum culling (m). */
  heightBoundsM?: readonly [number, number];
  /** Optional per-tile height bounds lookup (e.g. from resident tile / ancestor metadata). */
  tileHeightBounds?: (level: number, ts: number, tu: number) => readonly [number, number] | null;
  /** Optional per-tile geometric curvature deviation (m) for curvature-biased CDLOD (#5857). */
  tileCurvature?: (level: number, ts: number, tu: number) => number | null;
}

export interface SelectedTile {
  key: TileKey;
  /** Representative morph factor (0..1) at the tile's closest point to the camera. */
  morph: number;
  /** Distance (m) where this tile starts morphing into level + 1. */
  morphStart: number;
  /** Distance (m) where this tile finishes morphing into level + 1. */
  morphEnd: number;
  /** 3D distance (m) from camera to the tile's reference footprint, for streaming priority. */
  distanceM: number;
  /** Approximate projected screen width of this tile (px), for streaming priority. */
  screenPx: number;
  /** Cosine of angle from camera forward vector to the tile's nearest footprint (-1..1). */
  viewDot?: number;
}

/** Pre-allocated scratch buffers so per-frame selection in pass.ts allocates nothing. */
export interface SelectScratch {
  tiles: SelectedTile[];
  count: number;
  /** Reusable frustum planes (5 3D planes + 3 height-independent horizontal wedge planes, 4 floats each). */
  planes: Float64Array;
  curvature?: CurvatureBiasScratch;
}

function ensureSelectedSlot(tiles: SelectedTile[], idx: number): SelectedTile {
  let slot = tiles[idx];
  if (!slot) {
    slot = {
      key: { level: 0, ts: 0, tu: 0 },
      morph: 0,
      morphStart: 0,
      morphEnd: 0,
      distanceM: 0,
      screenPx: 0,
      viewDot: 1,
    };
    tiles[idx] = slot;
  }
  return slot;
}

export function createSelectScratch(initialCapacity = 512): SelectScratch {
  const tiles: SelectedTile[] = Array.from({ length: initialCapacity }, (_, i) =>
    ensureSelectedSlot([], i),
  );
  return { tiles, count: 0, planes: new Float64Array(8 * 4) };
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

/**
 * Computes morphStart / morphEnd ratio for multiplier C so every L / L+1 boundary has
 * fine.morph === 1 and coarse.morph === 0 simultaneously (zero T-junctions).
 */
export function computeMorphStartRatio(lodMultiplier: number): number {
  if (!Number.isFinite(lodMultiplier) || lodMultiplier <= 0) return 0.95;
  // Parent of a fine tile has minDist <= 0.5 * C * edgeParent, so every point of the parent
  // has dist <= (0.5 * C + sqrt(2)) * edgeParent. Adding 0.02 margin absorbs float rounding.
  const minRatio = (0.5 * lodMultiplier + Math.SQRT2 + 0.02) / lodMultiplier;
  return Math.min(0.95, Math.max(0.65, minRatio));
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

/** Builds the 5 clip-space frustum planes + 3 horizontal wedge planes in SoA (`nx[0..7], ny[0..7], nz[0..7], d[0..7]`). */
function buildFrustumPlanes(
  yaw: number,
  pitch: number,
  fovRad: number,
  aspect: number,
  out: Float64Array,
): void {
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);

  // Matches packages/render/src/frame/camera.ts exactly.
  const fx = cp * cy;
  const fy = cp * sy;
  const fz = sp;
  const rx = -sy;
  const ry = cy;
  // rz = 0
  const ux = -sp * cy;
  const uy = -sp * sy;
  const uz = cp;

  const f = 1 / Math.tan(Math.max(0.1, fovRad) * 0.5);
  const fa = f / Math.max(0.1, aspect);

  // Plane 0 (near): dot(forward, p) - NEAR_M >= 0
  out[0] = fx;
  out[8] = fy;
  out[16] = fz;
  out[24] = -NEAR_M;
  // Plane 1 (left): dot(forward + fa * right, p) >= 0
  out[1] = fx + fa * rx;
  out[9] = fy + fa * ry;
  out[17] = fz;
  out[25] = 0;
  // Plane 2 (right): dot(forward - fa * right, p) >= 0
  out[2] = fx - fa * rx;
  out[10] = fy - fa * ry;
  out[18] = fz;
  out[26] = 0;
  // Plane 3 (bottom): dot(forward + f * up, p) >= 0
  out[3] = fx + f * ux;
  out[11] = fy + f * uy;
  out[19] = fz + f * uz;
  out[27] = 0;
  // Plane 4 (top): dot(forward - f * up, p) >= 0
  out[4] = fx - f * ux;
  out[12] = fy - f * uy;
  out[20] = fz - f * uz;
  out[28] = 0;

  // Derived height-independent (nz = 0) horizontal wedge planes by eliminating z between
  // near/left/right and top/bottom. Whenever |pitch| + fov/2 < pi/2 (denom > 0), these are
  // exact non-negative linear combinations of the 5 frustum half-spaces, so they safely cull
  // behind-camera and out-of-wedge tiles even when a tile's height bounds are unknown or wide.
  const denom = cp - Math.abs(sp) / f;
  if (denom > 1e-4) {
    // Plane 5 (horizontal behind-camera cutoff): hFwd >= denom * NEAR_M
    out[5] = cy;
    out[13] = sy;
    out[21] = 0;
    out[29] = -denom * NEAR_M;
    // Plane 6 (horizontal left wedge): hFwd + (denom * fa) * hRight >= 0
    const df = denom * fa;
    out[6] = cy + df * rx;
    out[14] = sy + df * ry;
    out[22] = 0;
    out[30] = 0;
    // Plane 7 (horizontal right wedge): hFwd - (denom * fa) * hRight >= 0
    out[7] = cy - df * rx;
    out[15] = sy - df * ry;
    out[23] = 0;
    out[31] = 0;
  } else {
    out.fill(0, 5, 8);
    out.fill(0, 13, 16);
    out.fill(0, 21, 24);
    out.fill(1, 29, 32);
  }
}

const _frustumSampleDs = new Float64Array(6);
const HALF_PI = Math.PI * 0.5;

/**
 * Tests whether a curved cylinder tile [ds0, ds1] x [du0, du1] x [minH, maxH] intersects the
 * frustum. Zero heap allocations (reuses `_frustumSampleDs`) and evaluates trig once per sample.
 */
function tileIntersectsFrustum(
  ds0: number,
  ds1: number,
  du0: number,
  du1: number,
  minH: number,
  maxH: number,
  camH: number,
  radiusM: number,
  invR: number,
  planes: Float64Array,
  startPlane: number,
  endPlane: number,
): boolean {
  const samples = _frustumSampleDs;
  let sampleCount = 3;
  samples[0] = ds0;
  samples[1] = ds1;
  samples[2] = 0.5 * (ds0 + ds1);
  if (ds0 < 0 && ds1 > 0) samples[sampleCount++] = 0;
  const qtrC = radiusM * HALF_PI;
  if (ds0 < qtrC && ds1 > qtrC) samples[sampleCount++] = qtrC;
  if (ds0 < -qtrC && ds1 > -qtrC) samples[sampleCount++] = -qtrC;

  const rMin = radiusM - minH;
  const rMax = radiusM - maxH;
  const testZ = startPlane < 5;

  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minZ = Number.POSITIVE_INFINITY;
  let maxZ = Number.NEGATIVE_INFINITY;

  const zBaseMin = minH - camH;
  const zBaseMax = maxH - camH;
  for (let i = 0; i < sampleCount; i++) {
    const theta = (samples[i] as number) * invR;
    const sinTheta = Math.sin(theta);
    const x0 = rMin * sinTheta;
    const x1 = rMax * sinTheta;
    if (x0 < minX) minX = x0;
    if (x0 > maxX) maxX = x0;
    if (x1 < minX) minX = x1;
    if (x1 > maxX) maxX = x1;
    if (testZ) {
      const sinHalf = Math.sin(0.5 * theta);
      const twoSinHalf2 = 2 * sinHalf * sinHalf;
      const z0 = zBaseMin + rMin * twoSinHalf2;
      const z1 = zBaseMax + rMax * twoSinHalf2;
      if (z0 < minZ) minZ = z0;
      if (z0 > maxZ) maxZ = z0;
      if (z1 < minZ) minZ = z1;
      if (z1 > maxZ) maxZ = z1;
    }
  }

  // Conservative sagitta margin for very wide angular tiles on small rings.
  const spanTheta = Math.abs(ds1 - ds0) * invR;
  if (spanTheta > 0.02) {
    const sagitta = radiusM * (1 - Math.cos(0.5 * spanTheta));
    minX -= sagitta;
    maxX += sagitta;
    if (testZ) {
      minZ -= sagitta;
      maxZ += sagitta;
    }
  }

  for (let p = startPlane; p < endPlane; p++) {
    const nx = planes[p] as number;
    const ny = planes[8 + p] as number;
    const d = planes[24 + p] as number;
    const px = nx >= 0 ? maxX : minX;
    const py = ny >= 0 ? du1 : du0;
    let sum = nx * px + ny * py + d;
    if (testZ) {
      const nz = planes[16 + p] as number;
      sum += nz * (nz >= 0 ? maxZ : minZ);
    }
    if (sum < 0) return false;
  }
  return true;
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
  if (
    wasm &&
    LOCAL_TILE_BASE_M === 64 &&
    rootLevel === LOCAL_MAX_TILE_LEVEL &&
    LOCAL_MAX_TILE_LEVEL === 12
  ) {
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

function selectTilesIntoWasm(
  wasm: TerrainSelectWasmKernel,
  params: SelectParams,
  C: number,
  R: number,
  halfW: number,
  dz: number,
  focalPx: number,
  baseLodC: number,
  baseDrawDist: number,
  cap: number,
  frustumCull: boolean,
  minPhysH: number,
  maxPhysH: number,
  planes: Float64Array,
  scratch: SelectScratch,
): number {
  const { cam, yaw, pitch, heightBoundsM: explicitBounds, tileHeightBounds } = params;
  const { ts0: camTs0, s: camS, u: camU, h: camH } = cam;
  const rootEdge = LEVEL_EDGE_M[LOCAL_MAX_TILE_LEVEL] as number;
  const nAround = tilesAround(LOCAL_MAX_TILE_LEVEL, C);
  const camRootTs = floorMod(
    Math.floor((camTs0 + Math.floor(camS / LOCAL_TILE_BASE_M)) / (1 << LOCAL_MAX_TILE_LEVEL)),
    nAround,
  );
  const camRootTu = Math.floor(camU / rootEdge);
  const minRimTu = Math.floor(-halfW / rootEdge);
  const maxRimTu = Math.ceil(halfW / rootEdge) - 1;
  const cp = Math.cos(pitch);
  const hasExplicit = explicitBounds !== undefined;
  const hasCap = Number.isFinite(cap);

  let flags = 0;
  if (frustumCull) flags |= TERRAIN_SELECT_FLAG_FRUSTUM;
  if (tileHeightBounds) flags |= TERRAIN_SELECT_FLAG_BOUNDS_QUERY;
  if (hasExplicit) flags |= TERRAIN_SELECT_FLAG_EXPLICIT_BOUNDS;
  if (hasCap) flags |= TERRAIN_SELECT_FLAG_HAS_CAP;

  const cfg = wasm.cfg;
  cfg[0] = C;
  cfg[1] = R;
  cfg[2] = halfW;
  cfg[3] = camTs0;
  cfg[4] = camS;
  cfg[5] = camU;
  cfg[6] = camH;
  cfg[7] = dz;
  cfg[8] = focalPx;
  cfg[9] = cp * Math.cos(yaw);
  cfg[10] = cp * Math.sin(yaw);
  cfg[11] = Math.sin(pitch);
  cfg[12] = baseLodC;
  cfg[13] = baseDrawDist;
  cfg[14] = cap;
  cfg[15] = explicitBounds ? explicitBounds[0] : 0;
  cfg[16] = explicitBounds ? explicitBounds[1] : 0;
  cfg[17] = minPhysH;
  cfg[18] = maxPhysH;
  cfg[19] = rootEdge;
  cfg[20] = nAround;
  cfg[21] = camRootTs;
  cfg[22] = camRootTu;
  cfg[23] = minRimTu;
  cfg[24] = maxRimTu;
  cfg[25] = flags;

  if (frustumCull) {
    wasm.planes.set(planes);
  }

  let status = wasm.selectBegin();
  while (status === 1 && tileHeightBounds) {
    const qLevel = wasm.hdr[2] as number;
    const qTs = wasm.queryCoords[2] as number;
    const qTu = wasm.queryCoords[3] as number;
    const b = tileHeightBounds(qLevel, qTs, qTu);
    status = b ? wasm.selectResume(1, b[0], b[1]) : wasm.selectResume(0, 0, 0);
  }
  if (status !== 0) {
    return status;
  }

  const count = wasm.hdr[1] as number;
  const out = wasm.outTiles;
  const tiles = scratch.tiles;
  const stride = WASM_TILE_STRIDE;
  for (let i = 0; i < count; i++) {
    const o = i * stride;
    const slot = tiles[i] ?? ensureSelectedSlot(tiles, i);
    slot.key.level = out[o] as number;
    slot.key.ts = out[o + 1] as number;
    slot.key.tu = out[o + 2] as number;
    slot.morph = out[o + 3] as number;
    slot.morphStart = out[o + 4] as number;
    slot.morphEnd = out[o + 5] as number;
    slot.distanceM = out[o + 6] as number;
    slot.screenPx = out[o + 7] as number;
    slot.viewDot = out[o + 8] as number;
  }
  scratch.count = count;
  return 0;
}

function selectTilesIntoTs(
  params: SelectParams,
  scratch: SelectScratch,
  resolved: {
    readonly C: number;
    readonly R: number;
    readonly halfW: number;
    readonly rootLevel: number;
    readonly fovRad: number;
    readonly aspect: number;
    readonly viewportHeight: number;
    readonly refH: number;
    readonly frustumCull: boolean;
    readonly baseDrawDist: number;
    readonly cap: number;
    readonly baseLodC: number;
    readonly focalPx: number;
    readonly dz: number;
    readonly minPhysH: number;
    readonly maxPhysH: number;
  },
): number {
  const { cam, yaw, pitch } = params;
  const {
    C,
    R,
    halfW,
    rootLevel,
    frustumCull,
    baseDrawDist,
    cap,
    baseLodC,
    focalPx,
    dz,
    minPhysH,
    maxPhysH,
  } = resolved;
  const explicitBounds = params.heightBoundsM;
  const tileHeightBounds = params.tileHeightBounds;
  let lodC = baseLodC;
  let morphStartRatio = computeMorphStartRatio(lodC);
  let maxDrawDist = baseDrawDist;
  let countOnly = false;
  let stopAtCap = false;
  let overflowed = false;
  const planes = scratch.planes;
  const cp = Math.cos(pitch);
  const fwdX = cp * Math.cos(yaw);
  const fwdY = cp * Math.sin(yaw);
  const fwdZ = Math.sin(pitch);
  const invR = 1 / R;
  const circTiles = C / LOCAL_TILE_BASE_M;
  const halfCircTiles = circTiles * 0.5;
  const halfC = C * 0.5;
  const dzSq = dz * dz;
  const camTs0 = cam.ts0;
  const camS = cam.s;
  const camU = cam.u;
  const camH = cam.h;
  const halfBase = LOCAL_TILE_BASE_M * 0.5;

  const pushTile = (
    level: number,
    ts: number,
    tu: number,
    minDist: number,
    morphStart: number,
    morphEnd: number,
    edgeM: number,
    viewDot: number,
  ): void => {
    const idx = scratch.count++;
    if (stopAtCap && scratch.count > cap) {
      overflowed = true;
      return;
    }
    if (countOnly) return;
    const slot = scratch.tiles[idx] ?? ensureSelectedSlot(scratch.tiles, idx);
    slot.key.level = level;
    slot.key.ts = ts;
    slot.key.tu = tu;
    const rawMorph = (minDist - morphStart) / Math.max(1e-6, morphEnd - morphStart);
    slot.morph = rawMorph <= 0 ? 0 : Math.min(rawMorph, 1);
    slot.morphStart = morphStart;
    slot.morphEnd = morphEnd;
    slot.distanceM = minDist;
    slot.screenPx = (edgeM * focalPx) / Math.max(1, minDist);
    slot.viewDot = viewDot;
  };

  const visit = (level: number, ts: number, tu: number): void => {
    if (overflowed) return;
    const edgeM = LEVEL_EDGE_M[level] as number;
    const u0 = tu * edgeM;
    const u1 = u0 + edgeM;
    // Respect rim walls +-W/2: skip tiles entirely outside the ring width.
    if (u1 <= -halfW || u0 >= halfW) return;

    // Exact shortest signed distance from camera to tile center along s (exact wrap on any ring).
    const scale0 = 1 << level;
    const tileTs0 = ts * scale0;
    const centerTs0 = level === 0 ? tileTs0 : tileTs0 + (LEVEL_HALF_SCALE0[level] as number);
    const centerS = level === 0 ? halfBase : 0;
    let dt = (centerTs0 - camTs0) % circTiles;
    if (dt > halfCircTiles) dt -= circTiles;
    else if (dt < -halfCircTiles) dt += circTiles;
    let d = (dt * LOCAL_TILE_BASE_M + (centerS - camS)) % C;
    if (d > halfC) d -= C;
    else if (d <= -halfC) d += C;
    const dsCenter = Number.isFinite(d) ? d : deltaAlong(camTs0, camS, centerTs0, centerS, C);
    const halfEdge = edgeM * 0.5;
    const ds0 = dsCenter - halfEdge;
    const ds1 = dsCenter + halfEdge;
    const du0 = u0 - camU;
    const du1 = u1 - camU;

    // Exact 3D Euclidean distance from camera to the tile's reference footprint at h = refH.
    const clampS = ds0 > 0 ? ds0 : Math.min(ds1, 0);
    const clampU = du0 > 0 ? du0 : Math.min(du1, 0);
    const minDist = Math.sqrt(clampS * clampS + clampU * clampU + dzSq);

    if (minDist > maxDrawDist) return;

    if (frustumCull && minDist > Math.min(edgeM, 256)) {
      const bounds = tileHeightBounds?.(level, ts, tu) ?? explicitBounds ?? null;
      const clampedDu0 = Math.max(du0, -halfW - camU);
      const clampedDu1 = Math.min(du1, halfW - camU);
      const startPlane = bounds !== null ? 0 : 5;
      const h0 = bounds !== null ? bounds[0] : minPhysH;
      const h1 = bounds !== null ? bounds[1] : maxPhysH;
      if (
        !tileIntersectsFrustum(
          ds0,
          ds1,
          clampedDu0,
          clampedDu1,
          h0,
          h1,
          camH,
          R,
          invR,
          planes,
          startPlane,
          8,
        )
      ) {
        return;
      }
    }

    const morphEnd = lodC * edgeM;
    const childRange = morphEnd * 0.5; // === lodC * edge(level - 1)
    if (level > 0 && minDist <= childRange) {
      const childLevel = level - 1;
      const cts = ts * 2;
      const ctu = tu * 2;
      visit(childLevel, cts, ctu);
      if (overflowed) return;
      visit(childLevel, cts + 1, ctu);
      if (overflowed) return;
      visit(childLevel, cts, ctu + 1);
      if (overflowed) return;
      visit(childLevel, cts + 1, ctu + 1);
      return;
    }

    const morphStart = morphStartRatio * morphEnd;
    const viewDot =
      clampS === 0 && clampU === 0
        ? 1
        : Math.max(
            -1,
            Math.min(1, (clampS * fwdX + clampU * fwdY - dz * fwdZ) / Math.max(1e-6, minDist)),
          );
    pushTile(level, ts, tu, minDist, morphStart, morphEnd, edgeM, viewDot);
  };

  // Seed quadtree roots at `rootLevel` around the camera, handling small-ring wrap without duplicates.
  const rootEdge = LEVEL_EDGE_M[rootLevel] as number;
  const nAround = tilesAround(rootLevel, C);
  const camRootTs = floorMod(
    Math.floor((camTs0 + Math.floor(camS / LOCAL_TILE_BASE_M)) / (1 << rootLevel)),
    nAround,
  );
  const camRootTu = Math.floor(camU / rootEdge);
  const minRimTu = Math.floor(-halfW / rootEdge);
  const maxRimTu = Math.ceil(halfW / rootEdge) - 1;

  const traverse = (
    nextLodC: number,
    nextDrawDist: number,
    probeOnly: boolean,
    abortOnCap: boolean,
  ): number => {
    lodC = nextLodC;
    morphStartRatio = computeMorphStartRatio(nextLodC);
    maxDrawDist = nextDrawDist;
    countOnly = probeOnly;
    stopAtCap = abortOnCap;
    overflowed = false;
    scratch.count = 0;

    const span = Math.ceil(nextDrawDist / rootEdge) + 1;
    const tuStart = Math.max(minRimTu, camRootTu - span);
    const tuEnd = Math.min(maxRimTu, camRootTu + span);

    if (span * 2 + 1 >= nAround) {
      // Visit every root round the ring once in deterministic order relative to camera.
      for (let i = 0; i < nAround && !overflowed; i++) {
        const ts = floorMod(camRootTs + i, nAround);
        for (let tu = tuStart; tu <= tuEnd && !overflowed; tu++) {
          visit(rootLevel, ts, tu);
        }
      }
    } else {
      for (let dts = -span; dts <= span && !overflowed; dts++) {
        const ts = floorMod(camRootTs + dts, nAround);
        for (let tu = tuStart; tu <= tuEnd && !overflowed; tu++) {
          visit(rootLevel, ts, tu);
        }
      }
    }
    return scratch.count;
  };

  const hasCap = Number.isFinite(cap);
  if (traverse(baseLodC, baseDrawDist, false, hasCap) <= cap) {
    return scratch.count;
  }

  // First lower the split multiplier toward MIN_LOD_MULTIPLIER so the full horizon stays visible
  // while preserving strict 2:1 balance (C > 2 * sqrt(2)) and aligned morph ranges.
  if (
    baseLodC > LOCAL_MIN_LOD_MULTIPLIER &&
    traverse(LOCAL_MIN_LOD_MULTIPLIER, baseDrawDist, true, true) <= cap
  ) {
    let lo = LOCAL_MIN_LOD_MULTIPLIER;
    let hi = baseLodC;
    for (let i = 0; i < LOD_CAP_SEARCH_STEPS; i++) {
      const mid = 0.5 * (lo + hi);
      if (traverse(mid, baseDrawDist, true, true) <= cap) {
        lo = mid;
      } else {
        hi = mid;
      }
    }
    traverse(lo, baseDrawDist, false, false);
    return scratch.count;
  }

  // If even MIN_LOD_MULTIPLIER exceeds cap (e.g. tight cache capacity or wide unculled view),
  // shorten the effective draw distance instead of overflowing and pinning every cache layer.
  // Seed the lower bound at the camera-to-reference distance (clamped to the requested horizon)
  // so small positive caps still retain the underfoot tile.
  const floorLod = Math.min(baseLodC, LOCAL_MIN_LOD_MULTIPLIER);
  let hi = Math.max(0, baseDrawDist);
  const rimDistU = Math.max(0, Math.abs(cam.u) - halfW);
  let lo = Math.min(hi, Math.hypot(rimDistU, dz));
  for (let i = 0; i < DIST_CAP_SEARCH_STEPS; i++) {
    const mid = 0.5 * (lo + hi);
    if (traverse(floorLod, mid, true, true) <= cap) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  traverse(floorLod, lo, false, false);
  if (scratch.count > cap) {
    // Keep the closest `cap` tiles instead of truncating in traversal order, which would chop
    // one quadrant of the horizon into an asymmetric void (#1055).
    const n = scratch.count;
    for (let i = 1; i < n; i++) {
      const cur = scratch.tiles[i] as SelectedTile;
      let j = i - 1;
      while (j >= 0 && (scratch.tiles[j] as SelectedTile).distanceM > cur.distanceM) {
        scratch.tiles[j + 1] = scratch.tiles[j] as SelectedTile;
        j--;
      }
      scratch.tiles[j + 1] = cur;
    }
    scratch.count = cap;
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

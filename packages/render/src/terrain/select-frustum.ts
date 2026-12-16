// Frustum/wedge plane construction, curved-cylinder AABB intersection, and scratch types for terrain/select.
import {
  type Quality,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
  TILE_LEVELS,
  type TileKey,
} from '@arcward/core';
import { NEAR_M } from '../frame/camera.ts';
import type { CurvatureBiasScratch } from './curvature-cdlod.ts';

export const MAX_TILE_LEVEL = TILE_LEVELS - 1;
/** Minimum CDLOD split multiplier C (> 2 * sqrt(2)) preserving 2:1 balance and morph alignment. */
export const MIN_LOD_MULTIPLIER = 3.5;

export const LEVEL_EDGE_M = Float64Array.from({ length: 16 }, (_, l) => TILE_BASE_M * 2 ** l);
export const LEVEL_HALF_SCALE0 = Int32Array.from({ length: 16 }, (_, l) => (1 << l) >> 1);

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

export function ensureSelectedSlot(tiles: SelectedTile[], idx: number): SelectedTile {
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

/** Builds the 5 clip-space frustum planes + 3 horizontal wedge planes in SoA (`nx[0..7], ny[0..7], nz[0..7], d[0..7]`). */
export function buildFrustumPlanes(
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
export function tileIntersectsFrustum(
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

// Bounded per-RingContext LRU cache of immutable 16 × 16 base terrain column slices shared across
// `fillPaddedChunk` and `VolumeStore` edits (materialisation, brush application, pruning, unpack).
// Populated strictly lazily on volume edit or padded block bake; untouched worlds allocate nothing.
import { TILE_BASE_M } from '@arcward/core';
import { type RingContext, TERRAIN_OCTAVES } from '../context/ring-context.ts';
import { classifyMaterial, evalBaseHeightNormalised } from '../terrain/layers.ts';
import { carveInSet, createCarveSet, emptyWaterInfo, gatherRegion } from '../water/carve/valley.ts';
import { baseFoundationHeightAt, solidSurfaceMaterial } from './foundation.ts';
import {
  chunkOriginS,
  columnKeyId,
  VOLUME_CHUNK_VOXELS,
  voxelOriginS,
  voxelsAround0,
} from './types.ts';

const COL_CELLS = VOLUME_CHUNK_VOXELS * VOLUME_CHUNK_VOXELS; // 256
const MAX_CACHED_COLUMNS = 64; // 128 × 128 m active dig footprint; <= ~280 KiB per active RingContext
const HALF_CHUNK_M = (VOLUME_CHUNK_VOXELS - 1) * 0.5;
const LAST_LOCAL = VOLUME_CHUNK_VOXELS - 1;

const originScratch: [number, number] = [0, 0];
const carveSet = createCarveSet();
const waterInfo = emptyWaterInfo();
const ringCaches = new WeakMap<RingContext, Map<string, VolumeColumnSlice>>();

/** Immutable base terrain column data for one wrapped `(cs, cu)` 16 × 16 m volume stack. */
export interface VolumeColumnSlice {
  readonly cs: number;
  readonly cu: number;
  readonly ground: Float64Array;
  readonly waterSurface: Float64Array;
  foundation: Float64Array | null;
  surfaceMat: Uint8Array | null;
}

function evalEdgeHeight(ctx: RingContext, vsWrapped: number, vu: number): number {
  voxelOriginS(vsWrapped, originScratch);
  const ts0 = originScratch[0];
  const sc = originScratch[1];
  const base = evalBaseHeightNormalised(ctx, ts0, sc, vu, TERRAIN_OCTAVES);
  return carveInSet(carveSet, ts0 * TILE_BASE_M + sc, vu, base, true, null);
}

/** Returns the cached `16 × 16` column slice without populating or evicting on a miss. */
export function peekColumnSlice(
  ctx: RingContext,
  cs: number,
  cu: number,
): VolumeColumnSlice | undefined {
  return ringCaches.get(ctx)?.get(columnKeyId(cs, cu));
}

/** Returns the cached `16 × 16` carved ground/water column for wrapped `(cs, cu)`. */
export function getColumnSlice(ctx: RingContext, cs: number, cu: number): VolumeColumnSlice {
  let map = ringCaches.get(ctx);
  if (map === undefined) {
    map = new Map();
    ringCaches.set(ctx, map);
  }
  const key = columnKeyId(cs, cu);
  const hit = map.get(key);
  if (hit !== undefined) {
    // Refresh insertion order for LRU eviction.
    map.delete(key);
    map.set(key, hit);
    return hit;
  }

  chunkOriginS(cs, originScratch);
  const ts0 = originScratch[0];
  const baseS = originScratch[1];
  const baseU = cu * VOLUME_CHUNK_VOXELS;
  gatherRegion(
    ctx,
    ts0 * TILE_BASE_M + baseS + HALF_CHUNK_M,
    HALF_CHUNK_M,
    baseU,
    baseU + LAST_LOCAL,
    carveSet,
  );

  const ground = new Float64Array(COL_CELLS);
  const waterSurface = new Float64Array(COL_CELLS);
  for (let lu = 0; lu < VOLUME_CHUNK_VOXELS; lu++) {
    const vu = baseU + lu;
    const row = lu * VOLUME_CHUNK_VOXELS;
    for (let ls = 0; ls < VOLUME_CHUNK_VOXELS; ls++) {
      const sc = baseS + ls;
      const base = evalBaseHeightNormalised(ctx, ts0, sc, vu, TERRAIN_OCTAVES);
      ground[row + ls] = carveInSet(carveSet, ts0 * TILE_BASE_M + sc, vu, base, true, waterInfo);
      waterSurface[row + ls] = waterInfo.surfaceM;
    }
  }

  const slice: VolumeColumnSlice = {
    cs,
    cu,
    ground,
    waterSurface,
    foundation: null,
    surfaceMat: null,
  };
  map.set(key, slice);
  if (map.size > MAX_CACHED_COLUMNS) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  return slice;
}

/** Lazily populates and returns the `16 × 16` foundation elevations for `slice`. */
export function ensureColumnFoundation(ctx: RingContext, slice: VolumeColumnSlice): Float64Array {
  if (slice.foundation !== null) return slice.foundation;
  chunkOriginS(slice.cs, originScratch);
  const ts0 = originScratch[0];
  const baseS = originScratch[1];
  const baseU = slice.cu * VOLUME_CHUNK_VOXELS;
  const ground = slice.ground;
  const foundation = new Float64Array(COL_CELLS);
  for (let lu = 0; lu < VOLUME_CHUNK_VOXELS; lu++) {
    const vu = baseU + lu;
    const row = lu * VOLUME_CHUNK_VOXELS;
    for (let ls = 0; ls < VOLUME_CHUNK_VOXELS; ls++) {
      foundation[row + ls] = baseFoundationHeightAt(
        ctx,
        ts0,
        baseS + ls,
        vu,
        ground[row + ls] as number,
      );
    }
  }
  slice.foundation = foundation;
  return foundation;
}

/** Lazily populates and returns the `16 × 16` solid surface skin materials (never `water`). */
export function ensureColumnSurfaceMat(ctx: RingContext, slice: VolumeColumnSlice): Uint8Array {
  if (slice.surfaceMat !== null) return slice.surfaceMat;
  chunkOriginS(slice.cs, originScratch);
  const ts0 = originScratch[0];
  const baseS = originScratch[1];
  const baseVs = slice.cs * VOLUME_CHUNK_VOXELS;
  const baseU = slice.cu * VOLUME_CHUNK_VOXELS;
  const totalVoxels = voxelsAround0(ctx);
  gatherRegion(
    ctx,
    ts0 * TILE_BASE_M + baseS + HALF_CHUNK_M,
    HALF_CHUNK_M + 1,
    baseU - 1,
    baseU + VOLUME_CHUNK_VOXELS,
    carveSet,
  );

  const ground = slice.ground;
  const waterSurface = slice.waterSurface;
  const waterLevelM = ctx.waterLevelM;
  const sandId = ctx.materialIds.sand;
  const invHalfW = ctx.invHalfWidthM;
  const mat = new Uint8Array(COL_CELLS);

  for (let lu = 0; lu < VOLUME_CHUNK_VOXELS; lu++) {
    const vu = baseU + lu;
    const uAbs = Math.abs(vu * invHalfW);
    const row = lu * VOLUME_CHUNK_VOXELS;
    for (let ls = 0; ls < VOLUME_CHUNK_VOXELS; ls++) {
      const ci = row + ls;
      const g = ground[ci] as number;
      const surface = waterSurface[ci] as number;
      if (g <= waterLevelM || g < surface) {
        mat[ci] = sandId;
        continue;
      }
      const vs = baseVs + ls;
      const hSm =
        ls > 0
          ? (ground[ci - 1] as number)
          : evalEdgeHeight(ctx, vs === 0 ? totalVoxels - 1 : vs - 1, vu);
      const hSp =
        ls < LAST_LOCAL
          ? (ground[ci + 1] as number)
          : evalEdgeHeight(ctx, vs + 1 >= totalVoxels ? 0 : vs + 1, vu);
      const hUm =
        lu > 0 ? (ground[ci - VOLUME_CHUNK_VOXELS] as number) : evalEdgeHeight(ctx, vs, vu - 1);
      const hUp =
        lu < LAST_LOCAL
          ? (ground[ci + VOLUME_CHUNK_VOXELS] as number)
          : evalEdgeHeight(ctx, vs, vu + 1);
      const dhds = (hSp - hSm) * 0.5;
      const dhdu = (hUp - hUm) * 0.5;
      const slope = Math.sqrt(dhds * dhds + dhdu * dhdu);
      mat[ci] = solidSurfaceMaterial(ctx, classifyMaterial(ctx, g, slope, uAbs, surface));
    }
  }
  slice.surfaceMat = mat;
  return mat;
}

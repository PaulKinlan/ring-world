// Bounded per-RingContext LRU cache of immutable 16 × 16 base terrain column slices shared across
// `fillPaddedChunk` and `VolumeStore` edits (materialisation, brush application, pruning, unpack).
// Populated strictly lazily on volume edit or padded block bake; untouched worlds allocate nothing.
import { TILE_BASE_M } from '@arcward/core';
import { type RingContext, TERRAIN_OCTAVES } from '../context/ring-context.ts';
import { resolveNonDefaultGenerator } from '../generators/dispatch.ts';
import { classifyMaterial, evalBaseHeightNormalised } from '../terrain/layers.ts';
import { clearCarveSet } from '../water/carve/point-cache.ts';
import { carveInSet, createCarveSet, emptyWaterInfo, gatherRegion } from '../water/carve/valley.ts';
import { baseFoundationHeightAt, solidSurfaceMaterial } from './foundation.ts';
import { resolveVolumeOptionBBandPairs } from './profiles.ts';
import {
  chunkOriginS,
  columnKeyId,
  tryPackColumnKey,
  VOLUME_CHUNK_VOXELS,
  voxelOriginS,
  voxelsAround0,
} from './types.ts';
import { evalBaseHeightFast, fillBaseGridRectWasm } from './wasm/index.ts';

const COL_CELLS = VOLUME_CHUNK_VOXELS * VOLUME_CHUNK_VOXELS; // 256
const MAX_CACHED_COLUMNS = 64; // 128 × 128 m active dig footprint; <= ~280 KiB per active RingContext
const HALF_CHUNK_M = (VOLUME_CHUNK_VOXELS - 1) * 0.5;
const LAST_LOCAL = VOLUME_CHUNK_VOXELS - 1;

const originScratch: [number, number] = [0, 0];
const carveSet = createCarveSet();
const waterInfo = emptyWaterInfo();

interface RingColumnCache {
  readonly numMap: Map<number, VolumeColumnSlice>;
  readonly overflowMap: Map<string, VolumeColumnSlice>;
  lastCs: number;
  lastCu: number;
  lastSlice: VolumeColumnSlice | undefined;
  mruSlice: VolumeColumnSlice | undefined;
}

const ringCaches = new WeakMap<RingContext, RingColumnCache>();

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
  const base = evalBaseHeightFast(ctx, ts0, sc, vu, TERRAIN_OCTAVES);
  return carveInSet(carveSet, ts0 * TILE_BASE_M + sc, vu, base, true, null);
}

/** Returns the cached `16 × 16` column slice without populating or evicting on a miss. */
export function peekColumnSlice(
  ctx: RingContext,
  cs: number,
  cu: number,
): VolumeColumnSlice | undefined {
  if (!ctx || !Number.isSafeInteger(cs) || !Number.isSafeInteger(cu)) return undefined;
  const cache = ringCaches.get(ctx);
  if (cache === undefined) return undefined;
  if (cache.lastSlice !== undefined && cache.lastCs === cs && cache.lastCu === cu) {
    return cache.lastSlice;
  }
  const nk = tryPackColumnKey(cs, cu);
  return nk >= 0 ? cache.numMap.get(nk) : cache.overflowMap.get(columnKeyId(cs, cu));
}

/** Returns the cached `16 × 16` carved ground/water column for wrapped `(cs, cu)`. */
export function getColumnSlice(ctx: RingContext, cs: number, cu: number): VolumeColumnSlice {
  if (!ctx?.spec) {
    throw new RangeError('volume column cache: invalid ring context');
  }
  if (!Number.isSafeInteger(cs) || !Number.isSafeInteger(cu)) {
    throw new RangeError(`volume column cache: invalid chunk coords (${cs}, ${cu})`);
  }
  let cache = ringCaches.get(ctx);
  if (cache === undefined) {
    cache = {
      numMap: new Map(),
      overflowMap: new Map(),
      lastCs: 0,
      lastCu: 0,
      lastSlice: undefined,
      mruSlice: undefined,
    };
    ringCaches.set(ctx, cache);
  }
  if (cache.lastSlice !== undefined && cache.lastCs === cs && cache.lastCu === cu) {
    return cache.lastSlice;
  }
  const nk = tryPackColumnKey(cs, cu);
  const strKey = nk >= 0 ? '' : columnKeyId(cs, cu);
  const hit = nk >= 0 ? cache.numMap.get(nk) : cache.overflowMap.get(strKey);
  if (hit !== undefined) {
    // Refresh insertion order only when not already the MRU entry to avoid Map delete/set churn.
    if (cache.mruSlice !== hit) {
      if (nk >= 0) {
        cache.numMap.delete(nk);
        cache.numMap.set(nk, hit);
      } else {
        cache.overflowMap.delete(strKey);
        cache.overflowMap.set(strKey, hit);
      }
      cache.mruSlice = hit;
    }
    cache.lastCs = cs;
    cache.lastCu = cu;
    cache.lastSlice = hit;
    return hit;
  }

  chunkOriginS(cs, originScratch);
  const ts0 = originScratch[0];
  const baseS = originScratch[1];
  const baseU = cu * VOLUME_CHUNK_VOXELS;
  const ground = new Float64Array(COL_CELLS);
  const waterSurface = new Float64Array(COL_CELLS);
  const custom = resolveNonDefaultGenerator(ctx.spec);
  if (custom !== null) {
    waterSurface.fill(Number.NaN);
    for (let lu = 0; lu < VOLUME_CHUNK_VOXELS; lu++) {
      const vu = baseU + lu;
      const row = lu * VOLUME_CHUNK_VOXELS;
      for (let ls = 0; ls < VOLUME_CHUNK_VOXELS; ls++) {
        ground[row + ls] = custom.heightAt(ctx, ts0, baseS + ls, vu);
      }
    }
  } else {
    try {
      gatherRegion(
        ctx,
        ts0 * TILE_BASE_M + baseS + HALF_CHUNK_M,
        HALF_CHUNK_M,
        baseU,
        baseU + LAST_LOCAL,
        carveSet,
      );

      if (
        fillBaseGridRectWasm(
          ctx,
          ts0,
          baseS,
          baseU,
          VOLUME_CHUNK_VOXELS,
          VOLUME_CHUNK_VOXELS,
          1,
          ground,
        )
      ) {
        for (let lu = 0; lu < VOLUME_CHUNK_VOXELS; lu++) {
          const vu = baseU + lu;
          const row = lu * VOLUME_CHUNK_VOXELS;
          for (let ls = 0; ls < VOLUME_CHUNK_VOXELS; ls++) {
            const sc = baseS + ls;
            ground[row + ls] = carveInSet(
              carveSet,
              ts0 * TILE_BASE_M + sc,
              vu,
              ground[row + ls] as number,
              true,
              waterInfo,
            );
            waterSurface[row + ls] = waterInfo.surfaceM;
          }
        }
      } else {
        for (let lu = 0; lu < VOLUME_CHUNK_VOXELS; lu++) {
          const vu = baseU + lu;
          const row = lu * VOLUME_CHUNK_VOXELS;
          for (let ls = 0; ls < VOLUME_CHUNK_VOXELS; ls++) {
            const sc = baseS + ls;
            const base = evalBaseHeightNormalised(ctx, ts0, sc, vu, TERRAIN_OCTAVES);
            ground[row + ls] = carveInSet(
              carveSet,
              ts0 * TILE_BASE_M + sc,
              vu,
              base,
              true,
              waterInfo,
            );
            waterSurface[row + ls] = waterInfo.surfaceM;
          }
        }
      }
    } finally {
      clearCarveSet(carveSet);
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
  if (nk >= 0) {
    cache.numMap.set(nk, slice);
  } else {
    cache.overflowMap.set(strKey, slice);
  }
  if (cache.numMap.size + cache.overflowMap.size > MAX_CACHED_COLUMNS) {
    const oldestNum = cache.numMap.keys().next().value;
    if (oldestNum !== undefined) {
      cache.numMap.delete(oldestNum);
    } else {
      const oldestStr = cache.overflowMap.keys().next().value;
      if (oldestStr !== undefined) cache.overflowMap.delete(oldestStr);
    }
  }
  cache.mruSlice = slice;
  cache.lastCs = cs;
  cache.lastCu = cu;
  cache.lastSlice = slice;
  return slice;
}

/** Lazily populates and returns the `16 × 16` foundation elevations for `slice`. */
export function ensureColumnFoundation(ctx: RingContext, slice: VolumeColumnSlice): Float64Array {
  if (!ctx?.spec || !slice?.ground) {
    throw new RangeError('volume column cache: invalid context or slice');
  }
  if (slice.foundation !== null) return slice.foundation;
  chunkOriginS(slice.cs, originScratch);
  const ts0 = originScratch[0];
  const baseS = originScratch[1];
  const baseU = slice.cu * VOLUME_CHUNK_VOXELS;
  const ground = slice.ground;
  const surfaceMats =
    resolveVolumeOptionBBandPairs(ctx.spec) > 0 ? ensureColumnSurfaceMat(ctx, slice) : null;
  const foundation = new Float64Array(COL_CELLS);
  for (let lu = 0; lu < VOLUME_CHUNK_VOXELS; lu++) {
    const vu = baseU + lu;
    const row = lu * VOLUME_CHUNK_VOXELS;
    for (let ls = 0; ls < VOLUME_CHUNK_VOXELS; ls++) {
      const ci = row + ls;
      foundation[ci] = baseFoundationHeightAt(
        ctx,
        ts0,
        baseS + ls,
        vu,
        ground[ci] as number,
        surfaceMats !== null ? (surfaceMats[ci] as number) : undefined,
      );
    }
  }
  slice.foundation = foundation;
  return foundation;
}

/** Lazily populates and returns the `16 × 16` solid surface skin materials (never `water`). */
export function ensureColumnSurfaceMat(ctx: RingContext, slice: VolumeColumnSlice): Uint8Array {
  if (!ctx?.spec || !slice?.ground || !slice.waterSurface) {
    throw new RangeError('volume column cache: invalid context or slice');
  }
  if (slice.surfaceMat !== null) return slice.surfaceMat;
  chunkOriginS(slice.cs, originScratch);
  const ts0 = originScratch[0];
  const baseS = originScratch[1];
  const baseVs = slice.cs * VOLUME_CHUNK_VOXELS;
  const baseU = slice.cu * VOLUME_CHUNK_VOXELS;
  const ground = slice.ground;
  const mat = new Uint8Array(COL_CELLS);
  const custom = resolveNonDefaultGenerator(ctx.spec);
  if (custom !== null) {
    for (let lu = 0; lu < VOLUME_CHUNK_VOXELS; lu++) {
      const vu = baseU + lu;
      const row = lu * VOLUME_CHUNK_VOXELS;
      for (let ls = 0; ls < VOLUME_CHUNK_VOXELS; ls++) {
        const ci = row + ls;
        mat[ci] = solidSurfaceMaterial(
          ctx,
          custom.materialAt(ctx, ts0, baseS + ls, vu, ground[ci] as number),
        );
      }
    }
    slice.surfaceMat = mat;
    return mat;
  }
  const totalVoxels = voxelsAround0(ctx);
  try {
    gatherRegion(
      ctx,
      ts0 * TILE_BASE_M + baseS + HALF_CHUNK_M,
      HALF_CHUNK_M + 1,
      baseU - 1,
      baseU + VOLUME_CHUNK_VOXELS,
      carveSet,
    );

    const waterSurface = slice.waterSurface;
    const waterLevelM = ctx.waterLevelM;
    const sandId = ctx.materialIds.sand;
    const invHalfW = ctx.invHalfWidthM;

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
  } finally {
    clearCarveSet(carveSet);
  }
}

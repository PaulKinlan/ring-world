// Module-level zero-allocation scratch arrays, bounded LRU column cache, and apron height helper.
import { TILE_BASE_M } from '@arcward/core';
import { type RingContext, TERRAIN_OCTAVES } from '../context/ring-context.ts';
import { carveInSet, createCarveSet, emptyWaterInfo } from '../water/carve/valley.ts';
import type { VolumeColumnSlice } from './column-cache.ts';
import {
  tryPackColumnKey,
  VOLUME_CHUNK_VOXELS,
  type VolumeChunkRecord,
  voxelOriginS,
} from './types.ts';
import { evalBaseHeightFast } from './wasm/index.ts';

export const INV_TILE_BASE = 1 / TILE_BASE_M; // 2^-6, exact
export const INV_CHUNK_VOXELS = 1 / VOLUME_CHUNK_VOXELS; // 2^-4, exact
/** Maximum padded block side cached in the per-RingContext base column LRU (covers 18^3 and 34^3). */
export const MAX_CACHED_PADDED_SIZE = 36;
/** Bounded LRU capacity per RingContext (~160 KiB for 18^3 blocks; allocated strictly on fillPaddedChunk). */
const MAX_PADDED_COLUMN_CACHE = 32;

export const tsScratch: [number, number] = [0, 0];
export const apronCarveSet = createCarveSet();
export const apronWaterInfo = emptyWaterInfo();

interface PaddedColumnEntry {
  readonly ground: Float64Array;
  readonly waterSurface: Float64Array;
  readonly found: Float64Array;
  readonly mat: Uint8Array;
  readonly foundReady: Uint8Array;
  readonly matReady: Uint8Array;
}

interface PaddedCacheBucket {
  readonly numMap: Map<number, PaddedColumnEntry>;
  readonly overflowMap: Map<string, PaddedColumnEntry>;
  mruKey: number | string | null;
}

const paddedColumnCaches = new WeakMap<RingContext, PaddedCacheBucket>();

function packPaddedColKey(cs: number, cu: number, spanVoxels: number, stride: number): number {
  if (cs >= 0 && cs < 0x1000_0000 && spanVoxels <= 64) {
    const colNum = tryPackColumnKey(cs, cu);
    if (colNum >= 0) return colNum * 256 + (spanVoxels * 2 + (stride === 2 ? 1 : 0));
  }
  return -1;
}

let scratchSide = 0;
export let scratchVs = new Float64Array(0);
export let scratchCs = new Float64Array(0);
export let scratchLs = new Int32Array(0);
export let scratchVu = new Float64Array(0);
export let scratchCu = new Float64Array(0);
export let scratchLu = new Int32Array(0);
export let scratchUniqueCs = new Float64Array(0);
export let scratchUniqueCu = new Float64Array(0);
export let scratchLsToSRun = new Int32Array(0);
export let scratchLuToURun = new Int32Array(0);
let scratchSlabRecs: (VolumeChunkRecord | undefined)[] = [];
let scratchColGround = new Float64Array(0);
let scratchColWaterSurface = new Float64Array(0);
let scratchColFound = new Float64Array(0);
let scratchColMat = new Uint8Array(0);
let scratchColFoundReady = new Uint8Array(0);
let scratchColMatReady = new Uint8Array(0);
export let scratchColSlice: (VolumeColumnSlice | undefined)[] = [];

export function ensurePaddedScratch(size: number, needScratchCols: boolean): void {
  if (size > scratchSide) {
    scratchSide = size;
    scratchVs = new Float64Array(size);
    scratchCs = new Float64Array(size);
    scratchLs = new Int32Array(size);
    scratchVu = new Float64Array(size);
    scratchCu = new Float64Array(size);
    scratchLu = new Int32Array(size);
    scratchUniqueCs = new Float64Array(size);
    scratchUniqueCu = new Float64Array(size);
    scratchLsToSRun = new Int32Array(size);
    scratchLuToURun = new Int32Array(size);
    scratchColSlice = new Array<VolumeColumnSlice | undefined>(size * size);
  }
  const cols = size * size;
  if (needScratchCols && scratchColGround.length < cols) {
    scratchColGround = new Float64Array(cols);
    scratchColWaterSurface = new Float64Array(cols);
    scratchColFound = new Float64Array(cols);
    scratchColMat = new Uint8Array(cols);
    scratchColFoundReady = new Uint8Array(cols);
    scratchColMatReady = new Uint8Array(cols);
  }
}

export function ensureSlabRecScratch(slabCells: number): (VolumeChunkRecord | undefined)[] {
  if (scratchSlabRecs.length < slabCells) {
    scratchSlabRecs = new Array<VolumeChunkRecord | undefined>(slabCells);
  }
  return scratchSlabRecs;
}

export function acquirePaddedColumns(
  ctx: RingContext,
  baseCs: number,
  baseCu: number,
  spanVoxels: number,
  stride: number,
  size: number,
  cacheable: boolean,
): { readonly entry: PaddedColumnEntry; readonly cacheHit: boolean } {
  const cols = size * size;
  if (!cacheable) {
    scratchColFoundReady.fill(0, 0, cols);
    scratchColMatReady.fill(0, 0, cols);
    return {
      entry: {
        ground: scratchColGround,
        waterSurface: scratchColWaterSurface,
        found: scratchColFound,
        mat: scratchColMat,
        foundReady: scratchColFoundReady,
        matReady: scratchColMatReady,
      },
      cacheHit: false,
    };
  }

  let bucket = paddedColumnCaches.get(ctx);
  if (bucket === undefined) {
    bucket = { numMap: new Map(), overflowMap: new Map(), mruKey: null };
    paddedColumnCaches.set(ctx, bucket);
  }
  const nk = packPaddedColKey(baseCs, baseCu, spanVoxels, stride);
  const sk = nk >= 0 ? '' : `${baseCs}:${baseCu}:${spanVoxels}:${stride}`;
  const existing = nk >= 0 ? bucket.numMap.get(nk) : bucket.overflowMap.get(sk);
  if (existing !== undefined) {
    const cacheKey: number | string = nk >= 0 ? nk : sk;
    if (bucket.mruKey !== cacheKey) {
      if (nk >= 0) {
        bucket.numMap.delete(nk);
        bucket.numMap.set(nk, existing);
      } else {
        bucket.overflowMap.delete(sk);
        bucket.overflowMap.set(sk, existing);
      }
      bucket.mruKey = cacheKey;
    }
    return { entry: existing, cacheHit: true };
  }

  const entry: PaddedColumnEntry = {
    ground: new Float64Array(cols),
    waterSurface: new Float64Array(cols),
    found: new Float64Array(cols),
    mat: new Uint8Array(cols),
    foundReady: new Uint8Array(cols),
    matReady: new Uint8Array(cols),
  };
  if (nk >= 0) {
    bucket.numMap.set(nk, entry);
    bucket.mruKey = nk;
  } else {
    bucket.overflowMap.set(sk, entry);
    bucket.mruKey = sk;
  }
  if (bucket.numMap.size + bucket.overflowMap.size > MAX_PADDED_COLUMN_CACHE) {
    const oldestNum = bucket.numMap.keys().next().value;
    if (oldestNum !== undefined) {
      bucket.numMap.delete(oldestNum);
    } else {
      const oldestStr = bucket.overflowMap.keys().next().value;
      if (oldestStr !== undefined) bucket.overflowMap.delete(oldestStr);
    }
  }
  return { entry, cacheHit: false };
}

export function evalApronHeight(ctx: RingContext, vsWrapped: number, vu: number): number {
  voxelOriginS(vsWrapped, tsScratch);
  const ts0c = tsScratch[0];
  const sc = tsScratch[1];
  const base = evalBaseHeightFast(ctx, ts0c, sc, vu, TERRAIN_OCTAVES);
  return carveInSet(apronCarveSet, ts0c * TILE_BASE_M + sc, vu, base, true, null);
}

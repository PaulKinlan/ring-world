// Algorithmic O(1) coarse 3D AABB early-skip for digging SDF raymarching & recovery (#5878).
// Avoids O(editedChunkCount) `store.listEditedChunks()` allocations and `raycastVolume` scans
// whenever a bounded ray or walk capsule misses all padded edited chunk AABBs.
import { deltaPosS, floorMod, type RingPos, TILE_BASE_M } from '@arcward/core';
import {
  chunkOriginS,
  chunksAround0,
  normaliseSU,
  type RingContext,
  VOLUME_BAND_M,
  VOLUME_CHUNK_SPAN_M,
  type VolumeStore,
} from '@arcward/worldgen';
import { DIG_SDF_MAX_BATCH, getDigSdfWasmKernel, rayAabbBatchTs } from './wasm/index.ts';

/**
 * Conservative AABB padding around edited 16^3 volume chunks, matching
 * `packages/worldgen/src/volume/raycast.ts` (`VOLUME_BAND_M + 0.5 = 2.5 m`).
 */
export const DIG_VOLUME_AABB_PAD_M = VOLUME_BAND_M + 0.5;

const INV_CHUNK_SPAN = 1 / VOLUME_CHUNK_SPAN_M; // 2^-4, exact
const HALF_CHUNK_SPAN = VOLUME_CHUNK_SPAN_M * 0.5; // 8 m
const HALF_PADDED_SPAN = HALF_CHUNK_SPAN + DIG_VOLUME_AABB_PAD_M; // 10.5 m
/** Maximum horizontal column footprint scanned before falling back to safe `true`. */
const MAX_LOCAL_FOOTPRINT_COLS = 64;

const originScratch: [number, number] = [0, 0];
const chunkRefScratch: { ts0: number; s: number; u: number; h: number } = {
  ts0: 0,
  s: 0,
  u: 0,
  h: 0,
};

function slabRangeScalar(
  origin: number,
  dir: number,
  minB: number,
  maxB: number,
  tLo: number,
  tHi: number,
): boolean {
  if (Math.abs(dir) <= 1e-12) {
    return origin >= minB && origin <= maxB;
  }
  const inv = 1 / dir;
  let t0 = (minB - origin) * inv;
  let t1 = (maxB - origin) * inv;
  if (!Number.isFinite(t0) || !Number.isFinite(t1)) return false;
  if (t0 > t1) {
    const tmp = t0;
    t0 = t1;
    t1 = tmp;
  }
  const lo = Math.max(t0, tLo);
  const hi = Math.min(t1, tHi);
  return lo <= hi;
}

function slabRangeBounds(
  origin: number,
  dir: number,
  minB: number,
  maxB: number,
  tLo: number,
  tHi: number,
  out: [number, number],
): boolean {
  if (Math.abs(dir) <= 1e-12) {
    if (origin < minB || origin > maxB) return false;
    out[0] = tLo;
    out[1] = tHi;
    return true;
  }
  const inv = 1 / dir;
  let t0 = (minB - origin) * inv;
  let t1 = (maxB - origin) * inv;
  if (!Number.isFinite(t0) || !Number.isFinite(t1)) return false;
  if (t0 > t1) {
    const tmp = t0;
    t0 = t1;
    t1 = tmp;
  }
  const lo = Math.max(t0, tLo);
  const hi = Math.min(t1, tHi);
  if (lo > hi) return false;
  out[0] = lo;
  out[1] = hi;
  return true;
}

const slabScratch: [number, number] = [0, 0];

/**
 * Exact O(1) zero-allocation 3D coarse AABB test checking whether the ray segment
 * `[startPos, startPos + dir * segLen]` intersects ANY edited chunk's padded AABB
 * (`[chunkMin - 2.5 m, chunkMax + 2.5 m]`) in `store`.
 *
 * Returns `false` ONLY when `raycastVolume`'s `editedRayIntervals` is mathematically
 * guaranteed to be empty, allowing `digRaycastView` to skip `store.listEditedChunks()`
 * and delegate straight to `raycastGround`.
 */
export function rayIntersectsEditedVolumeAabb(
  ctx: RingContext,
  store: VolumeStore,
  startPos: Readonly<RingPos>,
  dir: readonly [number, number, number],
  segLen: number,
): boolean {
  if (store.editedChunkCount <= 0 || !Number.isFinite(segLen) || segLen <= 0) {
    return false;
  }
  const C = ctx.spec.circumferenceM;
  const totalChunks = chunksAround0(ctx);
  if (!Number.isFinite(C) || C <= 0 || !Number.isFinite(totalChunks) || totalChunks <= 0) {
    return true;
  }

  const dx = dir[0];
  const dy = dir[1];
  const dz = dir[2];
  const len = Math.hypot(dx, dy, dz);
  if (!Number.isFinite(len) || len <= 1e-12) return false;
  const ds = dx / len;
  const du = dy / len;
  const dh = dz / len;

  const norm = normaliseSU(ctx.tilesAround0, startPos.ts0, startPos.s);
  const startAbsS = norm.ts0 * TILE_BASE_M + norm.s;
  const endAbsS = startAbsS + ds * segLen;
  const sLo = Math.min(startAbsS, endAbsS) - DIG_VOLUME_AABB_PAD_M;
  const sHi = Math.max(startAbsS, endAbsS) + DIG_VOLUME_AABB_PAD_M;

  const startU = startPos.u;
  const endU = startU + du * segLen;
  const uLo = Math.min(startU, endU) - DIG_VOLUME_AABB_PAD_M;
  const uHi = Math.max(startU, endU) + DIG_VOLUME_AABB_PAD_M;

  const startH = startPos.h;
  const endH = startH + dh * segLen;
  const hLo = Math.min(startH, endH) - DIG_VOLUME_AABB_PAD_M;
  const hHi = Math.max(startH, endH) + DIG_VOLUME_AABB_PAD_M;

  const csMin = Math.floor(sLo * INV_CHUNK_SPAN);
  const csMax = Math.floor(sHi * INV_CHUNK_SPAN);
  const cuMin = Math.floor(uLo * INV_CHUNK_SPAN);
  const cuMax = Math.floor(uHi * INV_CHUNK_SPAN);
  const chRayMin = Math.floor(hLo * INV_CHUNK_SPAN);
  const chRayMax = Math.floor(hHi * INV_CHUNK_SPAN);

  if (
    !Number.isSafeInteger(csMin) ||
    !Number.isSafeInteger(csMax + 1) ||
    !Number.isSafeInteger(cuMin) ||
    !Number.isSafeInteger(cuMax + 1) ||
    !Number.isSafeInteger(chRayMin) ||
    !Number.isSafeInteger(chRayMax + 1)
  ) {
    return true;
  }

  const colCount = (csMax - csMin + 1) * (cuMax - cuMin + 1);
  if (colCount > MAX_LOCAL_FOOTPRINT_COLS) {
    return true;
  }

  const nStart: RingPos = {
    ts0: norm.ts0,
    s: norm.s,
    u: startU,
    h: startH,
  };

  for (let cu = cuMin; cu <= cuMax; cu++) {
    const colCenterU = (cu + 0.5) * VOLUME_CHUNK_SPAN_M;
    // Reject the entire u-strip before touching the store if the ray misses its u-slab.
    if (
      !slabRangeScalar(
        startU,
        du,
        colCenterU - HALF_PADDED_SPAN,
        colCenterU + HALF_PADDED_SPAN,
        0,
        segLen,
      )
    ) {
      continue;
    }
    for (let csRaw = csMin; csRaw <= csMax; csRaw++) {
      const cs = floorMod(csRaw, totalChunks);
      const span = store.getColumnSpan(cs, cu);
      if (span === undefined) continue;

      // Coarse vertical rejection against column's edited [minCh, maxCh] span.
      const colMinH = span.minCh * VOLUME_CHUNK_SPAN_M - DIG_VOLUME_AABB_PAD_M;
      const colMaxH = (span.maxCh + 1) * VOLUME_CHUNK_SPAN_M + DIG_VOLUME_AABB_PAD_M;
      if (hHi < colMinH || hLo > colMaxH) continue;

      // Exact 2D horizontal (s, u) slab intersection for this column.
      chunkOriginS(cs, originScratch);
      chunkRefScratch.ts0 = originScratch[0];
      chunkRefScratch.s = originScratch[1] + HALF_CHUNK_SPAN;
      chunkRefScratch.u = colCenterU;
      chunkRefScratch.h = 0;
      const relS = deltaPosS(nStart, chunkRefScratch, C);
      if (
        !slabRangeBounds(
          0,
          ds,
          relS - HALF_PADDED_SPAN,
          relS + HALF_PADDED_SPAN,
          0,
          segLen,
          slabScratch,
        )
      ) {
        continue;
      }
      if (
        !slabRangeBounds(
          startU,
          du,
          colCenterU - HALF_PADDED_SPAN,
          colCenterU + HALF_PADDED_SPAN,
          slabScratch[0],
          slabScratch[1],
          slabScratch,
        )
      ) {
        continue;
      }

      // Narrow vertical slab test against individual edited chunks in [minCh..maxCh] overlapping ray.
      const chLo = Math.max(span.minCh, chRayMin);
      const chHi = Math.min(span.maxCh, chRayMax);
      if (chLo > chHi) continue;

      for (let ch = chLo; ch <= chHi; ch++) {
        if (store.getRecord(cs, cu, ch) === undefined) continue;
        const chCenterH = (ch + 0.5) * VOLUME_CHUNK_SPAN_M;
        if (
          slabRangeScalar(
            startH,
            dh,
            chCenterH - HALF_PADDED_SPAN,
            chCenterH + HALF_PADDED_SPAN,
            slabScratch[0],
            slabScratch[1],
          )
        ) {
          return true;
        }
      }
    }
  }

  return false;
}

/**
 * Coarse 3D AABB check for a vertical column segment `[minH, maxH]` around `(ts0, s, u)` padded
 * horizontally by `padHorizM` and vertically by `padVertM`.
 */
export function columnRangeTouchesEditedVolume(
  ctx: RingContext,
  store: VolumeStore,
  ts0: number,
  s: number,
  u: number,
  minH: number,
  maxH: number,
  padHorizM = 1.0,
  padVertM = DIG_VOLUME_AABB_PAD_M,
): boolean {
  if (store.editedChunkCount <= 0) return false;
  const totalChunks = chunksAround0(ctx);
  if (!Number.isFinite(totalChunks) || totalChunks <= 0) return false;
  const norm = normaliseSU(ctx.tilesAround0, ts0, s);
  const sAbs = norm.ts0 * TILE_BASE_M + norm.s;
  const csMin = Math.floor((sAbs - padHorizM) * INV_CHUNK_SPAN);
  const csMax = Math.floor((sAbs + padHorizM) * INV_CHUNK_SPAN);
  const cuMin = Math.floor((u - padHorizM) * INV_CHUNK_SPAN);
  const cuMax = Math.floor((u + padHorizM) * INV_CHUNK_SPAN);
  if (
    !Number.isSafeInteger(csMin) ||
    !Number.isSafeInteger(csMax + 1) ||
    !Number.isSafeInteger(cuMin) ||
    !Number.isSafeInteger(cuMax + 1)
  ) {
    return true;
  }
  const hCheckLo = Math.min(minH, maxH);
  const hCheckHi = Math.max(minH, maxH);
  for (let cu = cuMin; cu <= cuMax; cu++) {
    for (let csRaw = csMin; csRaw <= csMax; csRaw++) {
      const span = store.getColumnSpan(floorMod(csRaw, totalChunks), cu);
      if (span === undefined) continue;
      if (!Number.isFinite(hCheckLo) || !Number.isFinite(hCheckHi)) return true;
      const colMinH = span.minCh * VOLUME_CHUNK_SPAN_M - padVertM;
      const colMaxH = (span.maxCh + 1) * VOLUME_CHUNK_SPAN_M + padVertM;
      if (hCheckHi >= colMinH && hCheckLo <= colMaxH) {
        return true;
      }
    }
  }
  return false;
}

const fallbackHitIdx = new Int32Array(DIG_SDF_MAX_BATCH);
const fallbackTEnter = new Float32Array(DIG_SDF_MAX_BATCH);
const fallbackTExit = new Float32Array(DIG_SDF_MAX_BATCH);

/**
 * Tests a ray against an arbitrary SoA batch of up to 1,024 candidate edited-chunk AABBs using
 * the Fixed-Width `v128` `f32x4` SIMD kernel (with automatic pure-TS fallback).
 */
export function cullCandidateChunkAabbs(
  count: number,
  ox: number,
  oy: number,
  oz: number,
  dx: number,
  dy: number,
  dz: number,
  tMin: number,
  tMax: number,
  boxMinS: Float32Array,
  boxMaxS: Float32Array,
  boxMinU: Float32Array,
  boxMaxU: Float32Array,
  boxMinH: Float32Array,
  boxMaxH: Float32Array,
  outHitIdx: Int32Array = fallbackHitIdx,
  outTEnter: Float32Array = fallbackTEnter,
  outTExit: Float32Array = fallbackTExit,
): number {
  const n = Math.min(count | 0, DIG_SDF_MAX_BATCH);
  if (n <= 0) return 0;
  const kernel = n >= 4 ? getDigSdfWasmKernel() : null;
  if (kernel) {
    kernel.boxMinS.set(n === boxMinS.length ? boxMinS : boxMinS.subarray(0, n));
    kernel.boxMaxS.set(n === boxMaxS.length ? boxMaxS : boxMaxS.subarray(0, n));
    kernel.boxMinU.set(n === boxMinU.length ? boxMinU : boxMinU.subarray(0, n));
    kernel.boxMaxU.set(n === boxMaxU.length ? boxMaxU : boxMaxU.subarray(0, n));
    kernel.boxMinH.set(n === boxMinH.length ? boxMinH : boxMinH.subarray(0, n));
    kernel.boxMaxH.set(n === boxMaxH.length ? boxMaxH : boxMaxH.subarray(0, n));
    const hits = kernel.rayAabbBatchSimd(n, ox, oy, oz, dx, dy, dz, tMin, tMax);
    for (let h = 0; h < hits; h++) {
      outHitIdx[h] = kernel.outHitIdx[h] as number;
      outTEnter[h] = kernel.outTEnter[h] as number;
      outTExit[h] = kernel.outTExit[h] as number;
    }
    return hits;
  }
  return rayAabbBatchTs(
    n,
    ox,
    oy,
    oz,
    dx,
    dy,
    dz,
    tMin,
    tMax,
    boxMinS,
    boxMaxS,
    boxMinU,
    boxMaxU,
    boxMinH,
    boxMaxH,
    outHitIdx,
    outTEnter,
    outTExit,
  );
}

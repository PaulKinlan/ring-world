// Zero-allocation batch terrain queries (`heightsBatchInto` & `groundAndWaterBatchInto`)
// built on `evalBaseHeightsInto` (SIMD WASM base pass + exact carving/custom fallback).
import { floorMod, TILE_BASE_M, WATER_KIND_IDS } from '@arcward/core';
import { type RingContext, TERRAIN_OCTAVES } from '../context/ring-context.ts';
import { resolveNonDefaultGenerator } from '../generators/dispatch.ts';
import type { WorldGenerator } from '../generators/types.ts';
import { carvePoint, type WaterInfo } from '../water/carve/valley.ts';
import { evalBaseHeightsInto } from './layers.ts';
import { SCALAR_BATCH_CHUNK_SIZE } from './wasm/scalar-runtime.ts';

export type WaterKindArray = Uint8Array | Int32Array | Float64Array | number[];
export type HeightArray = Float64Array | number[];

// Fixed-size module scratch buffers aligned to `SCALAR_BATCH_CHUNK_SIZE` (1,024) so arbitrary
// batch counts stream with strictly zero per-call heap allocations.
const chunkTs0 = new Float64Array(SCALAR_BATCH_CHUNK_SIZE);
const chunkS = new Float64Array(SCALAR_BATCH_CHUNK_SIZE);
const chunkU = new Float64Array(SCALAR_BATCH_CHUNK_SIZE);
const chunkBase = new Float64Array(SCALAR_BATCH_CHUNK_SIZE);
const scratchInfo: WaterInfo = { kind: 0, surfaceM: Number.NaN, flowS: 0, flowU: 0 };

const posFinite = (n: number): boolean => Number.isFinite(n) && n > 0;

function assertValidContext(ctx: RingContext): void {
  if (
    !ctx ||
    typeof ctx !== 'object' ||
    !posFinite(ctx.tilesAround0) ||
    !posFinite(ctx.invTilesAround0) ||
    !posFinite(ctx.invHalfWidthM)
  ) {
    throw new RangeError('terrain: invalid or degenerate RingContext');
  }
}

function evalCustomBatchInto<T extends HeightArray>(
  custom: WorldGenerator,
  ctx: RingContext,
  ts0s: ArrayLike<number>,
  ss: ArrayLike<number>,
  us: ArrayLike<number>,
  n: number,
  outHeights: T,
  outWaterKind: WaterKindArray | null,
  outWaterSurfaceM: HeightArray | null,
  outWaterFlowS: HeightArray | null,
  outWaterFlowU: HeightArray | null,
): T {
  const needWater =
    outWaterKind !== null ||
    outWaterSurfaceM !== null ||
    outWaterFlowS !== null ||
    outWaterFlowU !== null;
  for (let i = 0; i < n; i++) {
    const ts0 = ts0s[i] as number;
    const s = ss[i] as number;
    const u = us[i] as number;
    const h = custom.heightAt(ctx, ts0, s, u);
    outHeights[i] = h;
    if (needWater) {
      if (!custom.waterAt?.(ctx, ts0, s, u, h, scratchInfo)) {
        if (
          Number.isFinite(h) &&
          h < ctx.waterLevelM &&
          custom.materialAt(ctx, ts0, s, u, h) !== ctx.materialIds.foundation
        ) {
          scratchInfo.kind = WATER_KIND_IDS.sea;
          scratchInfo.surfaceM = ctx.waterLevelM;
        } else {
          scratchInfo.kind = WATER_KIND_IDS.none;
          scratchInfo.surfaceM = Number.NaN;
        }
        scratchInfo.flowS = 0;
        scratchInfo.flowU = 0;
      }
      if (outWaterKind !== null) outWaterKind[i] = scratchInfo.kind;
      if (outWaterSurfaceM !== null) outWaterSurfaceM[i] = scratchInfo.surfaceM;
      if (outWaterFlowS !== null) outWaterFlowS[i] = scratchInfo.flowS;
      if (outWaterFlowU !== null) outWaterFlowU[i] = scratchInfo.flowU;
    }
  }
  return outHeights;
}

function evalCarvedBatchInto<T extends HeightArray>(
  ctx: RingContext,
  ts0s: ArrayLike<number>,
  ss: ArrayLike<number>,
  us: ArrayLike<number>,
  count: number,
  outHeights: T,
  outWaterKind: WaterKindArray | null,
  outWaterSurfaceM: HeightArray | null,
  outWaterFlowS: HeightArray | null,
  outWaterFlowU: HeightArray | null,
): T {
  const custom = ctx && typeof ctx === 'object' ? resolveNonDefaultGenerator(ctx.spec) : null;
  if (!custom) assertValidContext(ctx);
  const n = count > 0 ? Math.min(Math.floor(count), ts0s.length, ss.length, us.length) : 0;
  if (n <= 0) return outHeights;

  if (custom) {
    return evalCustomBatchInto(
      custom,
      ctx,
      ts0s,
      ss,
      us,
      n,
      outHeights,
      outWaterKind,
      outWaterSurfaceM,
      outWaterFlowS,
      outWaterFlowU,
    );
  }

  const tilesAround0 = ctx.tilesAround0;
  const needWater =
    outWaterKind !== null ||
    outWaterSurfaceM !== null ||
    outWaterFlowS !== null ||
    outWaterFlowU !== null;
  const waterInfo = needWater ? scratchInfo : null;

  for (let offset = 0; offset < n; ) {
    const chunkLen = Math.min(SCALAR_BATCH_CHUNK_SIZE, n - offset);
    for (let i = 0; i < chunkLen; i++) {
      const srcIdx = offset + i;
      const rawTs0 = ts0s[srcIdx] as number;
      const rawS = ss[srcIdx] as number;
      const rawU = us[srcIdx] as number;
      let nTs0 = Number.isFinite(rawTs0) ? rawTs0 : 0;
      let nS = Number.isFinite(rawS) ? rawS : 0;
      if (nS < 0 || nS >= TILE_BASE_M) {
        let carry = Math.floor(nS / TILE_BASE_M);
        nS -= carry * TILE_BASE_M;
        if (nS >= TILE_BASE_M) {
          nS = 0;
          carry += 1;
        } else if (nS < 0) nS = 0;
        if (carry < 0 || carry >= tilesAround0) carry = floorMod(carry, tilesAround0);
        if (nTs0 < 0 || nTs0 >= tilesAround0) nTs0 = floorMod(nTs0, tilesAround0);
        nTs0 += carry;
      }
      if (nTs0 < 0 || nTs0 >= tilesAround0) nTs0 = floorMod(nTs0, tilesAround0);
      chunkTs0[i] = nTs0;
      chunkS[i] = nS;
      chunkU[i] = Number.isFinite(rawU) ? rawU : 0;
    }

    evalBaseHeightsInto(ctx, chunkTs0, chunkS, chunkU, chunkLen, TERRAIN_OCTAVES, chunkBase);

    for (let i = 0; i < chunkLen; i++) {
      const dstIdx = offset + i;
      const carved = carvePoint(
        ctx,
        chunkTs0[i] as number,
        chunkS[i] as number,
        chunkU[i] as number,
        chunkBase[i] as number,
        true,
        waterInfo,
      );
      outHeights[dstIdx] = carved;
      if (waterInfo !== null) {
        if (outWaterKind !== null) outWaterKind[dstIdx] = waterInfo.kind;
        if (outWaterSurfaceM !== null) outWaterSurfaceM[dstIdx] = waterInfo.surfaceM;
        if (outWaterFlowS !== null) outWaterFlowS[dstIdx] = waterInfo.flowS;
        if (outWaterFlowU !== null) outWaterFlowU[dstIdx] = waterInfo.flowU;
      }
    }
    offset += chunkLen;
  }

  return outHeights;
}

/**
 * Batch full-detail `heightAt` across `count` raw `(ts0, s, u)` points, normalising coordinates,
 * evaluating uncarved base heights via `evalBaseHeightsInto` (SIMD WASM / TS fallback), and
 * applying `carvePoint` (or dispatching custom `WorldGenerator.heightAt`). Allocates nothing.
 */
export function heightsBatchInto<T extends HeightArray>(
  ctx: RingContext,
  ts0s: ArrayLike<number>,
  ss: ArrayLike<number>,
  us: ArrayLike<number>,
  count: number,
  out: T,
): T {
  return evalCarvedBatchInto(ctx, ts0s, ss, us, count, out, null, null, null, null);
}

/**
 * Batch full-detail `groundAndWaterAt` across `count` raw `(ts0, s, u)` points into `outHeights`
 * and optional water output arrays (`kind`, `surfaceM`, `flowS`, `flowU`). Matches scalar
 * `groundAndWaterAt` bit-for-bit across `v1`, `v2`, custom generators, seams, and non-finite
 * inputs, with zero per-call heap allocations.
 */
export function groundAndWaterBatchInto<T extends HeightArray>(
  ctx: RingContext,
  ts0s: ArrayLike<number>,
  ss: ArrayLike<number>,
  us: ArrayLike<number>,
  count: number,
  outHeights: T,
  outWaterKind?: WaterKindArray | null,
  outWaterSurfaceM?: HeightArray | null,
  outWaterFlowS?: HeightArray | null,
  outWaterFlowU?: HeightArray | null,
): T {
  return evalCarvedBatchInto(
    ctx,
    ts0s,
    ss,
    us,
    count,
    outHeights,
    outWaterKind ?? null,
    outWaterSurfaceM ?? null,
    outWaterFlowS ?? null,
    outWaterFlowU ?? null,
  );
}

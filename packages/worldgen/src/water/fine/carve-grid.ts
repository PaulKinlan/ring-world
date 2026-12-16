// Fine carve block LRU cache, O(1) lookup grid, and region gathering helpers.
import { floorMod } from '@arcward/core';
import { clamp } from '@arcward/detmath';
import type { RingContext } from '../../context/ring-context.ts';
import type { ProvinceCarve } from '../carve/prepare.ts';
import { CELL_IN, latticeCellM } from '../network/tree.ts';
import { prepareSubLattice } from './carve-prepare.ts';
import {
  cachedSubLattice,
  cellIndexAt,
  fineLeafCellM,
  interiorRimU,
  MAX_FINE_CELL_M,
  needsFineLattice,
  resolveCoarseCell,
  type SubLattice,
  subDivForCellM,
} from './sublattice.ts';

// Matches MAX_SUB_LATTICES (128) so L11 (36) and L12 (up to 100) do not self-evict (#6561).
const MAX_FINE_CARVE_BLOCKS = 128;
const BLOCK_J_BIAS = 65536;
const BLOCK_J_STRIDE = 131072; // 2^17; fast numeric key when |bj| < 65536 and bi * stride + bjOffset <= MAX_SAFE_INTEGER
const fineCarveCache = new WeakMap<RingContext, Map<number | string, ProvinceCarve>>();

/** Collision-free cache key for fine carve block `(bi, bj)` across standard and arbitrary wide open rings. */
export function fineBlockCacheKey(bi: number, bj: number): number | string {
  const bjOffset = bj + BLOCK_J_BIAS;
  if (bjOffset >= 0 && bjOffset < BLOCK_J_STRIDE) {
    const key = bi * BLOCK_J_STRIDE + bjOffset;
    if (Number.isSafeInteger(key)) return key;
  }
  return `${bi}:${bj}`;
}

/** Leaf block edge length in metres (parent cell size of the finest leaf sub-lattice). */
export function fineBlockEdgeM(ctx: RingContext): number {
  if (!ctx || typeof ctx !== 'object' || !ctx.spec || typeof ctx.spec !== 'object') {
    throw new RangeError('fineBlockEdgeM: invalid RingContext');
  }
  let c = latticeCellM(ctx);
  if (!Number.isFinite(c) || c <= 0) {
    throw new RangeError(`fineBlockEdgeM: invalid cellM ${c}`);
  }
  let prev = c;
  while (c > MAX_FINE_CELL_M) {
    const d = subDivForCellM(c);
    if (d <= 1) break;
    prev = c;
    c /= d;
  }
  return prev;
}

/**
 * Cached prepared `ProvinceCarve` for the leaf sub-lattice covering `(sAbs, u)`.
 * Returns `null` on rings where `needsFineLattice(ctx)` is false or outside rim bounds.
 */
export function fineCarveBlockAt(ctx: RingContext, sAbs: number, u: number): ProvinceCarve | null {
  if (!needsFineLattice(ctx)) return null;
  if (!Number.isFinite(sAbs) || !Number.isFinite(u)) return null;
  if (u < -ctx.halfWidthM || u > ctx.halfWidthM) return null;

  const C = ctx.spec.circumferenceM;
  const sw = floorMod(sAbs, C);
  const uIn = interiorRimU(u, ctx.halfWidthM);
  const blockM = fineBlockEdgeM(ctx);
  const bi = Math.floor(sw / blockM);
  const bj = Math.floor(uIn / blockM);
  const blockKey = fineBlockCacheKey(bi, bj);

  let cache = fineCarveCache.get(ctx);
  if (!cache) {
    cache = new Map();
    fineCarveCache.set(ctx, cache);
  }
  const hit = cache.get(blockKey);
  if (hit) {
    if (cache.size > MAX_FINE_CARVE_BLOCKS >> 1) {
      cache.delete(blockKey);
      cache.set(blockKey, hit);
    }
    return hit;
  }

  const resolved = resolveCoarseCell(ctx, sw, uIn);
  if (!resolved) return null;

  let cur: SubLattice = cachedSubLattice(ctx, resolved.grid, resolved.cell);
  while (cur.cellM > MAX_FINE_CELL_M) {
    const idx = cellIndexAt(ctx, cur, sw, uIn);
    if (idx < 0 || ((cur.flags[idx] as number) & CELL_IN) === 0) return null;
    const next = cachedSubLattice(ctx, cur, idx);
    if (!(next.cellM < cur.cellM)) break;
    cur = next;
  }

  const carved = prepareSubLattice(ctx, cur);
  cache.set(blockKey, carved);
  while (cache.size > MAX_FINE_CARVE_BLOCKS) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
  return carved;
}

/**
 * Regular 2-D grid view of the leaf `ProvinceCarve` blocks gathered for a region so
 * `carveInSet` indexes the 1–4 blocks around each vertex (and the 2x2 cross-block lake
 * stencil) in O(1) time even on coarse L12 tiles spanning up to 100 leaf blocks.
 */
export interface FineCarveGrid {
  blockM: number;
  cellM: number;
  subDiv: number;
  blocksAround: number;
  bi0: number;
  bj0: number;
  cols: number;
  rows: number;
  hasSegments: boolean;
  hasLakes: boolean;
  blocks: (ProvinceCarve | null)[];
}

export function createFineCarveGrid(): FineCarveGrid {
  return {
    blockM: 0,
    cellM: 0,
    subDiv: 0,
    blocksAround: 1,
    bi0: 0,
    bj0: 0,
    cols: 0,
    rows: 0,
    hasSegments: true,
    hasLakes: true,
    blocks: [],
  };
}

/**
 * Collect every prepared leaf `ProvinceCarve` block whose fine-cell reach overlaps
 * `[sMid - halfS, sMid + halfS] x [u0, u1]` in canonical block-coordinate order.
 * When `gridOut` is provided, also populates the O(1) block lookup grid (reusing `gridOut.blocks`).
 * Allocates nothing on the warm cache path.
 */
export function gatherFineCarves(
  ctx: RingContext,
  sMid: number,
  halfS: number,
  u0: number,
  u1: number,
  out: ProvinceCarve[],
  gridOut?: FineCarveGrid,
): void {
  if (out) out.length = 0;
  if (gridOut) {
    gridOut.cols = 0;
    gridOut.rows = 0;
    gridOut.hasSegments = false;
    gridOut.hasLakes = false;
    if (gridOut.blocks) gridOut.blocks.length = 0;
  }
  if (
    !out ||
    !needsFineLattice(ctx) ||
    !Number.isFinite(sMid) ||
    !Number.isFinite(halfS) ||
    !Number.isFinite(u0) ||
    !Number.isFinite(u1) ||
    halfS < 0 ||
    u1 < u0
  ) {
    return;
  }
  const C = ctx.spec.circumferenceM;
  const blockM = fineBlockEdgeM(ctx);
  const pad = fineLeafCellM(ctx);
  const half = ctx.halfWidthM;
  const sMin = sMid - halfS - pad;
  const sMax = sMid + halfS + pad;
  if (!Number.isFinite(sMin) || !Number.isFinite(sMax)) return;
  const uMin = Math.max(-half, u0 - pad);
  const uMax = Math.min(half, u1 + pad);
  if (uMin > uMax) return;

  const blocksAround = Math.max(1, Math.round(C / blockM));
  const bi0 = Math.floor(sMin / blockM);
  const bi1 = Math.min(Math.floor(sMax / blockM), bi0 + blocksAround - 1);
  const bj0 = Math.floor(uMin / blockM);
  const bj1 = Math.floor(interiorRimU(uMax, half) / blockM);
  if (
    !Number.isSafeInteger(bi0) ||
    !Number.isSafeInteger(bi1) ||
    !Number.isSafeInteger(bj0) ||
    !Number.isSafeInteger(bj1) ||
    bi1 < bi0 ||
    bj1 < bj0
  ) {
    return;
  }
  const cols = bi1 - bi0 + 1;
  const rows = bj1 - bj0 + 1;

  if (gridOut) {
    gridOut.blockM = blockM;
    gridOut.cellM = pad;
    gridOut.subDiv = Math.round(blockM / pad);
    gridOut.blocksAround = blocksAround;
    gridOut.bi0 = bi0;
    gridOut.bj0 = bj0;
    gridOut.cols = cols;
    gridOut.rows = rows;
    gridOut.blocks.length = cols * rows;
  }

  let idx = 0;
  let hasSegments = false;
  let hasLakes = false;
  for (let bj = bj0; bj <= bj1; bj++) {
    const uSample = clamp((bj + 0.5) * blockM, -half, half);
    for (let bi = bi0; bi <= bi1; bi++) {
      const wbi = floorMod(bi, blocksAround);
      const sSample = floorMod((wbi + 0.5) * blockM, C);
      const block = fineCarveBlockAt(ctx, sSample, uSample);
      if (gridOut) gridOut.blocks[idx++] = block;
      if (block) {
        out.push(block);
        if (block.count > 0) hasSegments = true;
        if (block.lakeLevel.length > 0) hasLakes = true;
      }
    }
  }
  if (gridOut) {
    gridOut.hasSegments = hasSegments;
    gridOut.hasLakes = hasLakes;
  }
}

/** Clear fine carve caches for `ctx` (tests). */
export function clearFineCarveCache(ctx: RingContext): void {
  if (!ctx || typeof ctx !== 'object') return;
  fineCarveCache.delete(ctx);
}

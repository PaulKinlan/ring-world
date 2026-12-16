// Per-RingContext LRU caches and point lookup for nested fine drainage sub-lattices.
import { floorMod, TILE_BASE_M } from '@arcward/core';
import { clamp } from '@arcward/detmath';
import type { RingContext } from '../../context/ring-context.ts';
import { DRY_RAIN_MM, provinceIdAt } from '../network/province.ts';
import { buildTree, CELL_IN, finishTree, latticeCellM } from '../network/tree.ts';
import { buildSubLattice } from './sublattice-build.ts';
import { networkAsGrid } from './sublattice-crossings.ts';
import {
  hasValidFineCtx,
  interiorRimU,
  type LatticeGrid,
  MAX_FINE_CELL_M,
  needsFineLattice,
  type SubLattice,
} from './sublattice-types.ts';

// ---- LRU caches per RingContext ----------------------------------------------------------

const MAX_ROOT_GRIDS = 16;
const MAX_SUB_LATTICES = 128;
const rootCache = new WeakMap<RingContext, Map<number, LatticeGrid>>();
const subCache = new WeakMap<RingContext, Map<string, SubLattice>>();

/** Cached depth-0 province `LatticeGrid` for `(ctx, provinceId)`. */
export function cachedRootGrid(ctx: RingContext, provinceId: number): LatticeGrid {
  if (!hasValidFineCtx(ctx)) {
    throw new RangeError('cachedRootGrid: invalid RingContext');
  }
  if (!Number.isInteger(provinceId) || provinceId < 0) {
    throw new RangeError(`cachedRootGrid: invalid provinceId ${provinceId}`);
  }
  let m = rootCache.get(ctx);
  if (!m) {
    m = new Map();
    rootCache.set(ctx, m);
  }
  const hit = m.get(provinceId);
  if (hit) {
    m.delete(provinceId);
    m.set(provinceId, hit);
    return hit;
  }
  const { build: b, crossings, terminal } = buildTree(ctx, provinceId);
  const finished = finishTree(b);
  const grid = networkAsGrid(
    {
      provinceId,
      originS: b.originS,
      originU: b.originU,
      cellM: b.cellM,
      nx: b.nx,
      ny: b.ny,
      rainMm: Math.fround(b.node.rainMm),
      dry: b.node.rainMm < DRY_RAIN_MM,
      terminal,
      flags: b.flags,
      down: b.down,
      groundM: new Float32Array(b.ground),
      levelM: new Float32Array(b.level),
      dischargeM3s: new Float32Array(b.q),
      widthM: finished.widthM,
      depthM: finished.depthM,
      speedMps: finished.speedMps,
      lakeIndex: finished.lakeIndex,
      crossings,
      lakes: finished.lakes,
      features: [],
    },
    ctx,
    b.qPerennial,
  );
  m.set(provinceId, grid);
  while (m.size > MAX_ROOT_GRIDS) {
    const oldest = m.keys().next().value as number;
    m.delete(oldest);
  }
  return grid;
}

/**
 * Cached nested `SubLattice` for `cellIdx` inside `parent`.
 * Keyed by `(provinceId, depth, pathKey, cellIdx)` inside a WeakMap per `RingContext`.
 */
export function cachedSubLattice(
  ctx: RingContext,
  parent: LatticeGrid,
  cellIdx: number,
): SubLattice {
  if (!hasValidFineCtx(ctx) || !parent || typeof parent !== 'object') {
    throw new RangeError('cachedSubLattice: invalid ctx or parent');
  }
  let m = subCache.get(ctx);
  if (!m) {
    m = new Map();
    subCache.set(ctx, m);
  }
  const key = `${parent.provinceId}:${parent.depth}:${parent.pathKey}/${cellIdx}`;
  const hit = m.get(key);
  if (hit) {
    m.delete(key);
    m.set(key, hit);
    return hit;
  }
  const sub = buildSubLattice(ctx, parent, cellIdx);
  m.set(key, sub);
  while (m.size > MAX_SUB_LATTICES) {
    const oldest = m.keys().next().value as string;
    m.delete(oldest);
  }
  return sub;
}

/** Cell index inside `grid` containing absolute `(sAbs, u)`, or `-1` if outside `grid`. */
export function cellIndexAt(ctx: RingContext, grid: LatticeGrid, sAbs: number, u: number): number {
  if (
    !hasValidFineCtx(ctx) ||
    !grid ||
    typeof grid !== 'object' ||
    !Number.isFinite(sAbs) ||
    !Number.isFinite(u) ||
    !Number.isFinite(grid.cellM) ||
    grid.cellM <= 0 ||
    !Number.isInteger(grid.nx) ||
    grid.nx <= 0 ||
    !Number.isInteger(grid.ny) ||
    grid.ny <= 0
  ) {
    return -1;
  }
  const c = ctx.spec.circumferenceM;
  const spanS = grid.nx * grid.cellM;
  let rs = sAbs - grid.originS;
  if (rs > (spanS + c) * 0.5) rs -= c;
  else if (rs < (spanS - c) * 0.5) rs += c;
  const ci = Math.floor(rs / grid.cellM);
  const uIn = interiorRimU(u, ctx.halfWidthM);
  const cj = Math.floor((uIn - grid.originU) / grid.cellM);
  if (ci < 0 || cj < 0 || ci >= grid.nx || cj >= grid.ny) return -1;
  return cj * grid.nx + ci;
}

/** Resolve the depth-0 province `LatticeGrid` and in-province coarse cell covering `(sw, u)`. */
export function resolveCoarseCell(
  ctx: RingContext,
  sw: number,
  u: number,
): { grid: LatticeGrid; cell: number } | null {
  if (!hasValidFineCtx(ctx) || !Number.isFinite(sw) || !Number.isFinite(u)) return null;
  const C = ctx.spec.circumferenceM;
  const cellM0 = latticeCellM(ctx);
  if (!Number.isFinite(cellM0) || cellM0 <= 0) return null;
  const swWrapped = floorMod(sw, C);
  const uIn = interiorRimU(u, ctx.halfWidthM);
  const cellCenterS = floorMod((Math.floor(swWrapped / cellM0) + 0.5) * cellM0, C);
  const cellCenterU = clamp(
    (Math.floor(uIn / cellM0) + 0.5) * cellM0,
    -ctx.halfWidthM,
    ctx.halfWidthM,
  );
  const cTs0 = Math.floor(cellCenterS / TILE_BASE_M);
  const provA = provinceIdAt(ctx, cTs0, cellCenterS - cTs0 * TILE_BASE_M, cellCenterU);
  const gridA = cachedRootGrid(ctx, provA);
  const idxA = cellIndexAt(ctx, gridA, swWrapped, uIn);
  if (idxA >= 0 && ((gridA.flags[idxA] as number) & CELL_IN) !== 0) {
    return { grid: gridA, cell: idxA };
  }
  // Fallback for wrap seam / rim edges where coarse cell centre shifts across a province border.
  const ts0 = Math.floor(swWrapped / TILE_BASE_M);
  const provB = provinceIdAt(ctx, ts0, swWrapped - ts0 * TILE_BASE_M, uIn);
  if (provB !== provA) {
    const gridB = cachedRootGrid(ctx, provB);
    const idxB = cellIndexAt(ctx, gridB, swWrapped, uIn);
    if (idxB >= 0 && ((gridB.flags[idxB] as number) & CELL_IN) !== 0) {
      return { grid: gridB, cell: idxB };
    }
  }
  return null;
}

/**
 * Recursively refine the province cell covering `(ts0, s, u)` down to a walkable-scale
 * `1–4 km` leaf `SubLattice`, or return `null` when the ring's province lattice is already
 * fine (`<= MAX_FINE_CELL_M`, e.g. small and bishop rings) or `(ts0, s, u)` is outside bounds.
 */
export function fineSubLatticeAt(
  ctx: RingContext,
  ts0: number,
  s: number,
  u: number,
): SubLattice | null {
  if (!needsFineLattice(ctx)) return null;
  if (!Number.isFinite(ts0) || !Number.isFinite(s) || !Number.isFinite(u)) return null;
  if (u < -ctx.halfWidthM || u > ctx.halfWidthM) return null;

  const C = ctx.spec.circumferenceM;
  const rawS = ts0 * TILE_BASE_M + s;
  const sAbs =
    Number.isFinite(rawS) && Math.abs(ts0) < 1e12
      ? floorMod(rawS, C)
      : floorMod(floorMod(ts0, ctx.tilesAround0) * TILE_BASE_M + floorMod(s, C), C);
  const uIn = interiorRimU(u, ctx.halfWidthM);
  const resolved = resolveCoarseCell(ctx, sAbs, uIn);
  if (!resolved) return null;

  let cur: LatticeGrid = cachedSubLattice(ctx, resolved.grid, resolved.cell);
  while (cur.cellM > MAX_FINE_CELL_M) {
    const idx = cellIndexAt(ctx, cur, sAbs, uIn);
    if (idx < 0 || ((cur.flags[idx] as number) & CELL_IN) === 0) return cur as SubLattice;
    const next = cachedSubLattice(ctx, cur, idx);
    if (!(next.cellM < cur.cellM)) return cur as SubLattice;
    cur = next;
  }
  return cur as SubLattice;
}

/** Forget all cached root grids and nested sub-lattices for `ctx` (tests). */
export function clearFineLatticeCache(ctx: RingContext): void {
  if (!ctx || typeof ctx !== 'object') return;
  rootCache.delete(ctx);
  subCache.delete(ctx);
}

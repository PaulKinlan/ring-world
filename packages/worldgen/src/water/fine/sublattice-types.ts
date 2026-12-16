// Shared constants, types, validation, and depth/sizing helpers for nested fine drainage.
import { hash2 } from '@arcward/rng';
import type { RingContext } from '../../context/ring-context.ts';
import type { Lake } from '../network/lakes.ts';
import { latticeCellM } from '../network/tree.ts';

/** Maximum cell size of a walkable-scale fine lattice, metres (design 35: 1–4 km). */
export const MAX_FINE_CELL_M = 4096;

/** Target cell size when refining coarse cells on orbital, tuned and great rings, metres. */
export const TARGET_FINE_CELL_M = 2048;
/** Maximum subdivision factor in a single nested step (16x16 = 256 cells). */
export const MAX_SUB_DIV = 16;
/** Default subdivision factor when multiple recursive levels are required (16x16 = 256 cells). */
export const STEP_SUB_DIV = 16;

export const ROUTE_NOISE_CELLS = 6;

export interface SubCrossing {
  /** Position along the ring, metres, wrapped into `[0, circumference)`. */
  readonly sM: number;
  /** Position across the ring, metres from the centre line. */
  readonly uM: number;
  /** Bed / water level at the crossing, metres above the datum. */
  readonly heightM: number;
  /** Discharge through the crossing, m³/s. */
  readonly dischargeM3s: number;
  /** Perennial portion of `dischargeM3s`, m³/s (exact fractional accounting across nesting depths). */
  readonly perennialM3s: number;
  /** True when the river arriving/leaving is dry most of the time. */
  readonly ephemeral: boolean;
  /** 0 = flows into this lattice, 1 = flows out. */
  readonly dir: 0 | 1;
  /** Sub-cell index inside this lattice (`-1` if none). */
  readonly cell: number;
  /** True when this crossing originated at a province border (always carries a channel). */
  readonly provinceBorder: boolean;
  /** Canonical identifier for symmetry / agreement verification. */
  readonly tag: string;
}

/**
 * Uniform read-only view of either a depth-0 province `WaterNetwork` or a nested `SubLattice`,
 * allowing arbitrary recursive refinement with identical boundary-crossing rules at every depth.
 */
export interface LatticeGrid {
  readonly provinceId: number;
  /** 0 for the province network, 1+ for nested sub-lattices. */
  readonly depth: number;
  /** Stable path of parent cell indices from depth 0 (empty string at depth 0). */
  readonly pathKey: string;
  /** Unwrapped s of the lattice corner, metres (an integer multiple of `cellM`). */
  readonly originS: number;
  /** u of the lattice corner, metres (an integer multiple of `cellM`). */
  readonly originU: number;
  readonly cellM: number;
  readonly nx: number;
  readonly ny: number;
  readonly rainMm: number;
  readonly dry: boolean;
  readonly flags: Uint8Array;
  readonly down: Uint8Array;
  readonly groundM: Float32Array;
  readonly levelM: Float32Array;
  readonly dischargeM3s: Float32Array;
  readonly perennialM3s: Float32Array;
  readonly widthM: Float32Array;
  readonly depthM: Float32Array;
  readonly speedMps: Float32Array;
  readonly lakeIndex: Uint16Array;
  readonly lakes: readonly Lake[];
  readonly crossings: readonly SubCrossing[];
}

/** A single nested drainage tree refining one cell of its parent `LatticeGrid`. */
export interface SubLattice extends LatticeGrid {
  /** Cell index inside the immediate parent grid that this sub-lattice refines. */
  readonly parentCell: number;
  /** Parent cell size before subdivision, metres. */
  readonly parentCellM: number;
  /** Subdivision factor (`nx === ny === subDiv`). */
  readonly subDiv: number;
  /** True when this sub-lattice has no outflow and no sea/parent-lake outlet. */
  readonly terminal: boolean;
}

export function hasValidFineCtx(ctx: RingContext): boolean {
  return (
    ctx != null &&
    typeof ctx === 'object' &&
    ctx.spec != null &&
    typeof ctx.spec === 'object' &&
    Number.isFinite(ctx.spec.circumferenceM) &&
    ctx.spec.circumferenceM > 0 &&
    Number.isFinite(ctx.halfWidthM) &&
    ctx.halfWidthM > 0 &&
    Number.isFinite(ctx.tilesAround0) &&
    ctx.tilesAround0 > 0
  );
}

/** True when a ring's province lattice is coarser than Design 35's 1–4 km scale. */
export function needsFineLattice(ctx: RingContext): boolean {
  if (!hasValidFineCtx(ctx)) return false;
  const c = latticeCellM(ctx);
  return Number.isFinite(c) && c > MAX_FINE_CELL_M;
}

/**
 * Power-of-two subdivision factor for one refinement step from `parentCellM`:
 * - `<= 4,096 m`: `1` (already fine: small 1,024 m, bishop 2,048 m).
 * - `8,192 m`: `8` -> `1,024 m` (8x8 = 64 cells so local tributaries form).
 * - `16,384 m`: `8` -> `2,048 m`.
 * - `32,768 m` (orbital, and great depth 2->3): `8` -> `4,096 m` (8x8 = 64 cells, inside Design 35's 1–4 km).
 * - `65,536 m` (tuned): `16` -> `4,096 m` (16x16 = 256 cells, inside Design 35's 1–4 km).
 * - `131,072 m`: `8` -> `16,384 m` -> `8` -> `2,048 m`.
 * - `>= 262,144 m` (incl. great `8,388,608 m`): `16` per step -> `32,768 m` -> `8` -> `4,096 m` in 3 steps on great.
 */
export function subDivForCellM(parentCellM: number): number {
  if (!Number.isFinite(parentCellM) || parentCellM <= MAX_FINE_CELL_M) return 1;
  if (parentCellM <= MAX_FINE_CELL_M * 8) return 8;
  if (parentCellM === MAX_FINE_CELL_M * 32) return 8;
  return MAX_SUB_DIV;
}

/** Leaf cell size (metres) produced after recursive refinement on `ctx` (always 1–4 km). */
export function fineLeafCellM(ctx: RingContext): number {
  if (!hasValidFineCtx(ctx)) {
    throw new RangeError('fineLeafCellM: invalid RingContext');
  }
  let c = latticeCellM(ctx);
  if (!Number.isFinite(c) || c <= 0) {
    throw new RangeError(`fineLeafCellM: invalid cellM ${c}`);
  }
  while (c > MAX_FINE_CELL_M) {
    const d = subDivForCellM(c);
    if (d <= 1) break;
    c /= d;
  }
  return c;
}

/** Number of recursive nesting levels needed on `ctx` (0 on small/bishop, 1 on orbital/tuned, 3 on great). */
export function fineNestingDepth(ctx: RingContext): number {
  if (!hasValidFineCtx(ctx)) {
    throw new RangeError('fineNestingDepth: invalid RingContext');
  }
  let c = latticeCellM(ctx);
  if (!Number.isFinite(c) || c <= 0) {
    throw new RangeError(`fineNestingDepth: invalid cellM ${c}`);
  }
  let depth = 0;
  while (c > MAX_FINE_CELL_M) {
    const d = subDivForCellM(c);
    if (d <= 1) break;
    c /= d;
    depth++;
  }
  return depth;
}

export function subOctavesForCell(cellM: number): number {
  if (cellM <= 1024) return 3;
  if (cellM <= 2048) return 2;
  return 1;
}

/** Deterministic seed derived from province id, depth and path key. */
export function hashPath(
  baseSeed: number,
  provinceId: number,
  depth: number,
  parentCell: number,
): number {
  return hash2(baseSeed ^ (depth * 0x9e37_79b9), provinceId, parentCell);
}

/** Inset exact `+halfWidthM` onto the interior half-open lattice strip `[u0, u0 + cellM)`. */
export function interiorRimU(u: number, halfWidthM: number): number {
  if (!Number.isFinite(u) || !Number.isFinite(halfWidthM) || halfWidthM <= 0) return u;
  return u >= halfWidthM ? halfWidthM - Math.min(1e-3, halfWidthM * 1e-6) : u;
}

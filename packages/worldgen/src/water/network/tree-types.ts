// Drainage tree constants, shared network types, and O(1) lattice/channel helpers.
import { dpow } from '@arcward/detmath';
import type { RingContext } from '../../context/ring-context.ts';
import type { Crossing } from './crossings.ts';
import type { Lake } from './lakes.ts';
import { type ProvinceNode, provinceCellOf, siteX, siteY, unitS, unitU } from './province.ts';

/** Smallest lattice cell, metres (design 35: cells about 1 to 4 km). */
export const MIN_CELL_M = 1024;
/**
 * Most cells along either axis of a province's lattice. Provinces wider than
 * `MAX_CELLS_PER_AXIS * 4 km` (orbital, tuned and great rings) get coarser cells so one
 * network stays inside `BUDGETS.waterNetworkMs`; finer streams come from the carve task's
 * per-cell formula (proposed decision `2026-12-08-province-ids-and-water-lattice`).
 */
export const MAX_CELLS_PER_AXIS = 192;
/** Half-size of the lattice box around the site, province units (every province fits in 1.07). */
const BOX_HALF_UNITS = 1.1;

/** Lattice bounding box of one province's drainage grid (exact match to `buildTreeImpl`). */
export interface ProvinceLatticeBounds {
  originS: number;
  originU: number;
  nx: number;
  ny: number;
  cellM: number;
  spanS: number;
}

/**
 * Pure O(1) computation of a province's lattice bounding box (`originS`, `originU`, `nx`, `ny`,
 * `cellM`, `spanS`) without building its drainage tree. Shared by `buildTreeImpl` and
 * `gatherRegion` so region pre-filtering stays bit-identical to the built `ProvinceCarve`.
 */
export function provinceLatticeBoundsInto(
  ctx: RingContext,
  provinceId: number,
  out: ProvinceLatticeBounds,
): ProvinceLatticeBounds {
  const { cellS, cellU } = provinceCellOf(ctx, provinceId);
  const Ls = unitS(ctx);
  const Lu = unitU(ctx);
  const cellM = latticeCellM(ctx);
  const half = ctx.halfWidthM;
  const x = siteX(ctx, cellS, cellU);
  const y = siteY(ctx, cellS, cellU);
  const originS = Math.floor(((x - BOX_HALF_UNITS) * Ls) / cellM) * cellM;
  const endS = (x + BOX_HALF_UNITS) * Ls;
  const originU = Math.floor(Math.max((y - BOX_HALF_UNITS) * Lu, -half) / cellM) * cellM;
  const endU = Math.min((y + BOX_HALF_UNITS) * Lu, half);
  const nx = Math.max(1, Math.ceil((endS - originS) / cellM));
  const ny = Math.max(1, Math.ceil((endU - originU) / cellM));
  out.originS = originS;
  out.originU = originU;
  out.nx = nx;
  out.ny = ny;
  out.cellM = cellM;
  out.spanS = nx * cellM;
  return out;
}

/** Cell flag bits (`WaterNetwork.flags`). */
export const CELL_IN = 1;
export const CELL_SEA = 2;
export const CELL_LAKE = 4;
export const CELL_RIVER = 8;
export const CELL_STREAM = 16;
/** A river or stream that is dry most of the time (arid province). */
export const CELL_EPHEMERAL = 32;
/** A river that may braid (wet, flat, large). Flag only; the carve task draws it. */
export const CELL_BRAIDED = 64;
/** A cell with no downstream cell in this province (sea, outflow, closed basin). */
export const CELL_OUTLET = 128;

/** `down` codes 0..7 step to a neighbour (see `DOWN_DI`, `DOWN_DJ`). */
export const DOWN_DI = [1, 1, 0, -1, -1, -1, 0, 1] as const;
export const DOWN_DJ = [0, 1, 1, 1, 0, -1, -1, -1] as const;
/** The cell drains through the province's outflow crossing. */
export const DOWN_OUTFLOW = 8;
/** The cell drains nowhere further: sea, closed basin, or not in the province. */
export const DOWN_NONE = 255;

/** Discharge, m³/s, from which a channel counts as a stream, and as a river. */
export const STREAM_Q = 0.1;
export const RIVER_Q = 10;
/**
 * A cell carries a channel only when at least this many cells drain through it (or water
 * arrives from outside the province), whatever the cell size, so the network reads as a tree
 * at every ring scale rather than every cell being a river.
 */
export const CHANNEL_MIN_CELLS = 8;

export interface NetworkCrossing extends Crossing {
  /** 0 = flows into this province, 1 = flows out. */
  readonly dir: 0 | 1;
  /** The lattice cell the river enters at or leaves from (-1 if the province has none). */
  readonly cell: number;
}

export interface Feature {
  /** See `FEATURE_KIND`. */
  readonly kind: number;
  readonly cell: number;
  /** Metres from the lattice origin. */
  readonly sRelM: number;
  readonly uRelM: number;
  readonly dropM: number;
  readonly dischargeM3s: number;
}

/** One province's network, unpacked. Arrays are `nx * ny`, row-major in u (index j*nx+i). */
export interface WaterNetwork {
  readonly provinceId: number;
  /** s of the lattice corner, metres (unwrapped: may be < 0 or > circumference). */
  readonly originS: number;
  /** u of the lattice corner, metres. */
  readonly originU: number;
  readonly cellM: number;
  readonly nx: number;
  readonly ny: number;
  readonly rainMm: number;
  readonly dry: boolean;
  /** No outflow and no sea: the province is a closed basin. */
  readonly terminal: boolean;
  readonly flags: Uint8Array;
  readonly down: Uint8Array;
  /** Ground height at the cell centre the tree was grown on, metres. */
  readonly groundM: Float32Array;
  /** Water level: the channel bed for rivers, the surface for lakes and seas. Never rises downstream. */
  readonly levelM: Float32Array;
  readonly dischargeM3s: Float32Array;
  readonly widthM: Float32Array;
  readonly depthM: Float32Array;
  readonly speedMps: Float32Array;
  /** Index into `lakes`, or 0xffff. */
  readonly lakeIndex: Uint16Array;
  readonly crossings: readonly NetworkCrossing[];
  readonly lakes: readonly Lake[];
  readonly features: readonly Feature[];
}

/** Working state shared by tree.ts, lakes.ts and features.ts while a network is built. */
export interface Build {
  readonly ctx: RingContext;
  readonly node: ProvinceNode;
  readonly nx: number;
  readonly ny: number;
  readonly n: number;
  readonly cellM: number;
  readonly originS: number;
  readonly originU: number;
  readonly flags: Uint8Array;
  readonly down: Uint8Array;
  readonly ground: Float64Array;
  readonly level: Float64Array;
  readonly q: Float64Array;
  /** Discharge that came from outside the province (inflows, cascade). */
  readonly qExt: Float64Array;
  /** Perennial discharge (non-arid local runoff, perennial inflows, flowing rim cascade). */
  readonly qPerennial: Float64Array;
  /** Whether the province's ring-scale outflow crossing is ephemeral. */
  readonly outflowEphemeral: boolean;
  /** Cells upstream of each cell, itself included. */
  readonly area: Int32Array;
  /** Raw lake id from the flood, or -1. */
  readonly lakeRaw: Int32Array;
  /** Outlet cell of each raw lake. */
  readonly lakeOutlet: number[];
  /** Cells in flood pop order (downstream before upstream). */
  readonly order: Int32Array;
  orderLength: number;
  /** Start offsets in `order` of components seeded as closed basins, with their seed cell. */
  readonly basins: { start: number; end: number; seed: number }[];
  /** Lowest inflow crossing height (caps closed-basin lakes), +Infinity if none. */
  minInflowM: number;
  /** Raw lake ids made by `terminalLakes` (closed basins: no outlet). */
  readonly closedLakes: Set<number>;
}

/** Index of the cell `code` steps from `idx`, or -1. */
export function downIndex(b: { nx: number; ny: number; down: Uint8Array }, idx: number): number {
  const code = b.down[idx] as number;
  if (code >= 8) return -1;
  const i = (idx % b.nx) + (DOWN_DI[code] as number);
  const j = Math.floor(idx / b.nx) + (DOWN_DJ[code] as number);
  return j * b.nx + i;
}

/** Lattice cell size for a province of this ring (a power of two, at least MIN_CELL_M). */
export function latticeCellM(ctx: RingContext): number {
  const ext = Math.max(
    2 * BOX_HALF_UNITS * unitS(ctx),
    Math.min(2 * BOX_HALF_UNITS * unitU(ctx), 2 * ctx.halfWidthM),
  );
  let cellM = MIN_CELL_M;
  while (ext / cellM > MAX_CELLS_PER_AXIS) cellM *= 2;
  return cellM;
}

/** Width, depth and speed of a channel from its discharge (hydraulic geometry). */
export function channelShape(q: number): { widthM: number; depthM: number; speedMps: number } {
  if (q <= 0) return { widthM: 0, depthM: 0, speedMps: 0 };
  const widthM = 4 * dpow(q, 0.5);
  const depthM = 0.35 * dpow(q, 0.4);
  let speedMps = q / (widthM * depthM);
  if (speedMps < 0.2) speedMps = 0.2;
  if (speedMps > 6) speedMps = 6;
  return { widthM, depthM, speedMps };
}

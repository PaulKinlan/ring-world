// One province's drainage tree (design 35, "Province scale: the drainage network").
//
// A lattice of square cells covers the province. A priority flood grows the tree upstream
// from the outlets (sea cells, the outflow crossing, or the lowest cell of a closed basin),
// so every cell gets exactly one downstream neighbour and its level never rises downstream.
// Inflow crossings and rim cascades are fixed sources. Discharge is upstream area times
// rainfall plus the sources; width, depth and speed follow from discharge.
import { floorMod, TILE_BASE_M } from '@arcward/core';
import { dpow, dpowBatch } from '@arcward/detmath';
import { hash2, toUnit } from '@arcward/rng';
import { type RingContext, SEA_LEVEL_M } from '../../context/ring-context.ts';
import { evalBaseHeightNormalised } from '../../terrain/layers.ts';
import { fillWaterBaseGridWasm } from '../wasm/runtime.ts';
import { type Crossing, provinceCrossings } from './crossings.ts';
import { finishLakes, type Lake, terminalLakes } from './lakes.ts';
import {
  DRY_RAIN_MM,
  MAX_DISCHARGE_M3S,
  outflowPerennialDischarge,
  type ProvinceNode,
  provinceCellOf,
  provinceNode,
  RUNOFF_FRACTION,
  ringWaterGraph,
  SECONDS_PER_YEAR,
  siteX,
  siteY,
  unitS,
  unitU,
  WET_RAIN_MM,
} from './province.ts';
import {
  acquireBuildArrays,
  acquireTreeColScratch,
  ensureFinishScratch,
  FINISH_SCRATCH,
  TREE_TEMP_SCRATCH,
} from './scratch.ts';
import {
  accumulateDischargeWasm,
  applyRouteNoiseWasm,
  fillProvinceMaskWasm,
  solvePriorityFloodWasm,
} from './wasm/flood.ts';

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

const buildTreeBoundsScratch: ProvinceLatticeBounds = {
  originS: 0,
  originU: 0,
  nx: 1,
  ny: 1,
  cellM: MIN_CELL_M,
  spanS: MIN_CELL_M,
};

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

/** Spacing of the routing noise, in lattice cells. */
const ROUTE_NOISE_CELLS = 6;

/**
 * Routing noise, metres: smooth value noise a few cells across, so water on broad even slopes
 * gathers into branching valleys instead of running in parallel lines. Wraps with the ring.
 */
function routeNoise(ctx: RingContext, sW: number, uM: number, cellM: number, seed: number): number {
  const c = ctx.spec.circumferenceM;
  const period = Math.max(1, Math.round(c / (ROUTE_NOISE_CELLS * cellM)));
  const step = c / period;
  const x = sW / step;
  const y = uM / step;
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = x - x0;
  const fy = y - y0;
  const v = (i: number, j: number) => toUnit(hash2(seed, floorMod(i, period), j)) * 2 - 1;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const a = v(x0, y0) + (v(x0 + 1, y0) - v(x0, y0)) * sx;
  const b2 = v(x0, y0 + 1) + (v(x0 + 1, y0 + 1) - v(x0, y0 + 1)) * sx;
  const amp = Math.min(300, 0.003 * cellM);
  return (a + (b2 - a) * sy) * amp;
}

/** Ground height at a cell centre: the coarse octaves of the real terrain, plus routing noise. */
function sampleGround(
  ctx: RingContext,
  sM: number,
  uM: number,
  octaves: number,
  cellM: number,
  seed: number,
) {
  const c = ctx.spec.circumferenceM;
  const sw = floorMod(sM, c);
  let ts0 = Math.floor(sw / TILE_BASE_M);
  let s = sw - ts0 * TILE_BASE_M;
  if (ts0 >= ctx.tilesAround0) {
    ts0 = 0;
    s = 0;
  }
  const h = evalBaseHeightNormalised(ctx, ts0, s, uM, octaves);
  // Sub-metre jitter keyed by the global cell, so flats drain in varied, stable directions.
  const gi = Math.floor(sw / 512);
  const gj = Math.floor(uM / 512);
  return (
    h + (toUnit(hash2(seed, gi, gj)) - 0.5) * 0.5 + routeNoise(ctx, sw, uM, cellM, seed ^ 0x5a5a)
  );
}

/** Local terrain octaves worth sampling for a cell size: wavelengths of at least two cells. */
function octavesForCell(cellM: number): number {
  let k = 0;
  let wave = 4096;
  while (wave >= 2 * cellM * 2 && k < 4) {
    wave /= 2;
    k++;
  }
  return k + 1;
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

// ---- binary min-heap on (level, index) -------------------------------------------------

class Heap {
  private keys: Float64Array;
  private ids: Int32Array;
  size = 0;
  /** Per-cell tie-break between equal levels (filled flats): random, so flats drain in branches. */
  private readonly tie: Uint32Array;
  constructor(cap: number, tie: Uint32Array) {
    this.tie = tie;
    this.keys = new Float64Array(Math.max(16, cap));
    this.ids = new Int32Array(Math.max(16, cap));
  }
  private less(a: number, b: number): boolean {
    const ka = this.keys[a] as number;
    const kb = this.keys[b] as number;
    if (ka !== kb) return ka < kb;
    const ia = this.ids[a] as number;
    const ib = this.ids[b] as number;
    const ta = this.tie[ia] as number;
    const tb = this.tie[ib] as number;
    return ta < tb || (ta === tb && ia < ib);
  }
  push(key: number, id: number): void {
    if (this.size === this.keys.length) {
      const k = new Float64Array(this.size * 2);
      k.set(this.keys);
      this.keys = k;
      const d = new Int32Array(this.size * 2);
      d.set(this.ids);
      this.ids = d;
    }
    let i = this.size++;
    this.keys[i] = key;
    this.ids[i] = id;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (!this.less(i, p)) break;
      this.swap(i, p);
      i = p;
    }
  }
  /** Remove the minimum and return its id. */
  pop(): number {
    const top = this.ids[0] as number;
    this.size--;
    if (this.size > 0) {
      this.keys[0] = this.keys[this.size] as number;
      this.ids[0] = this.ids[this.size] as number;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < this.size && this.less(l, m)) m = l;
        if (r < this.size && this.less(r, m)) m = r;
        if (m === i) break;
        this.swap(i, m);
        i = m;
      }
    }
    return top;
  }
  private swap(a: number, b: number): void {
    const k = this.keys[a] as number;
    this.keys[a] = this.keys[b] as number;
    this.keys[b] = k;
    const d = this.ids[a] as number;
    this.ids[a] = this.ids[b] as number;
    this.ids[b] = d;
  }
}

/** The in-province cell nearest a point (metres, s unwrapped near the lattice), or -1. */
function nearestInCell(b: Build, sM: number, uM: number): number {
  const c = b.ctx.spec.circumferenceM;
  const midS = b.originS + (b.nx * b.cellM) / 2;
  const s = sM + Math.round((midS - sM) / c) * c;
  let best = -1;
  let bestD = Number.POSITIVE_INFINITY;
  for (let idx = 0; idx < b.n; idx++) {
    if (((b.flags[idx] as number) & CELL_IN) === 0) continue;
    const ds = b.originS + ((idx % b.nx) + 0.5) * b.cellM - s;
    const du = b.originU + (Math.floor(idx / b.nx) + 0.5) * b.cellM - uM;
    const d = ds * ds + du * du;
    if (d < bestD) {
      bestD = d;
      best = idx;
    }
  }
  return best;
}

/** Grow the drainage tree for one province. Pure and deterministic. */
export function buildTree(
  ctx: RingContext,
  provinceId: number,
): {
  build: Build;
  crossings: NetworkCrossing[];
  cascadeCell: number;
  terminal: boolean;
} {
  return buildTreeImpl(ctx, provinceId, true, false);
}

/** Internal pooled-array variant for `generateWaterNetwork` (arrays must not escape). */
export function buildTreePooled(
  ctx: RingContext,
  provinceId: number,
): {
  build: Build;
  crossings: NetworkCrossing[];
  cascadeCell: number;
  terminal: boolean;
} {
  return buildTreeImpl(ctx, provinceId, true, true);
}

/** Pure-TypeScript reference path for `buildTree` (parity tests and `workerd` fallback). */
export function buildTreeTs(
  ctx: RingContext,
  provinceId: number,
): {
  build: Build;
  crossings: NetworkCrossing[];
  cascadeCell: number;
  terminal: boolean;
} {
  return buildTreeImpl(ctx, provinceId, false, false);
}

function buildTreeImpl(
  ctx: RingContext,
  provinceId: number,
  useWasm: boolean,
  pooled: boolean,
): {
  build: Build;
  crossings: NetworkCrossing[];
  cascadeCell: number;
  terminal: boolean;
} {
  const bounds = provinceLatticeBoundsInto(ctx, provinceId, buildTreeBoundsScratch);
  const node = provinceNode(ctx, provinceId);
  const g = ringWaterGraph(ctx);
  const Ls = unitS(ctx);
  const Lu = unitU(ctx);
  const cellM = bounds.cellM;
  const half = ctx.halfWidthM;

  const originS = bounds.originS;
  const originU = bounds.originU;
  const nx = bounds.nx;
  const ny = bounds.ny;
  const n = nx * ny;

  const pooledArrays = pooled ? acquireBuildArrays(n) : null;
  const b: Build = {
    ctx,
    node,
    nx,
    ny,
    n,
    cellM,
    originS,
    originU,
    flags: new Uint8Array(n),
    down: new Uint8Array(n).fill(DOWN_NONE),
    ground: pooledArrays ? pooledArrays.ground : new Float64Array(n),
    level: pooledArrays ? pooledArrays.level : new Float64Array(n),
    q: pooledArrays ? pooledArrays.q : new Float64Array(n),
    qExt: pooledArrays ? pooledArrays.qExt : new Float64Array(n),
    qPerennial: pooledArrays ? pooledArrays.qPerennial : new Float64Array(n),
    outflowEphemeral: false,
    area: pooledArrays ? pooledArrays.area : new Int32Array(n),
    lakeRaw: pooledArrays ? pooledArrays.lakeRaw : new Int32Array(n).fill(-1),
    lakeOutlet: [],
    order: pooledArrays ? pooledArrays.order : new Int32Array(n),
    orderLength: 0,
    basins: [],
    minInflowM: Number.POSITIVE_INFINITY,
    closedLakes: new Set(),
  };

  // Membership and ground.
  const octaves = octavesForCell(cellM);
  // The nearest site to any point of the box is among the 5x5 grid cells around the site.
  const sx = TREE_TEMP_SCRATCH.sx;
  const sy = TREE_TEMP_SCRATCH.sy;
  const ddy2 = TREE_TEMP_SCRATCH.ddy2;
  let self = 0;
  for (let k = 0, dy = -2; dy <= 2; dy++) {
    for (let dx = -2; dx <= 2; dx++, k++) {
      sx[k] = siteX(ctx, node.cx + dx, node.cy + dy);
      sy[k] = siteY(ctx, node.cx + dx, node.cy + dy);
      if (dx === 0 && dy === 0) self = k;
    }
  }
  if (
    !(
      useWasm &&
      fillProvinceMaskWasm(nx, ny, originS, originU, cellM, half, Ls, Lu, self, sx, sy, b.flags)
    )
  ) {
    for (let j = 0; j < ny; j++) {
      const u0 = originU + j * cellM;
      if (u0 + cellM <= -half || u0 >= half) continue;
      const uC = u0 + 0.5 * cellM;
      // Clamp rim-straddling cell centres onto the ring floor so border queries stay valid.
      const uSample = uC < -half ? -half : Math.min(uC, half);
      const y = uSample / Lu;
      for (let k = 0; k < 25; k++) {
        const ddy = y - (sy[k] as number);
        ddy2[k] = ddy * ddy;
      }
      const rowOff = j * nx;
      for (let i = 0; i < nx; i++) {
        const sC = originS + (i + 0.5) * cellM;
        const x = sC / Ls;
        let best = 0;
        let bestD = Number.POSITIVE_INFINITY;
        for (let k = 0; k < 25; k++) {
          const ddx = x - (sx[k] as number);
          const d2 = ddx * ddx + (ddy2[k] as number);
          if (d2 < bestD) {
            bestD = d2;
            best = k;
          }
        }
        if (best === self) b.flags[rowOff + i] = CELL_IN;
      }
    }
  }

  const wasmOk =
    useWasm &&
    fillWaterBaseGridWasm(ctx, originS, originU, cellM, nx, ny, octaves, b.flags, b.ground);
  if (wasmOk) {
    const c = ctx.spec.circumferenceM;
    const routeSeed = g.netSeed ^ 0x5a5a;
    const colScratch = acquireTreeColScratch(nx);
    const colSw = colScratch.colSw;
    const colGiI32 = c < 1e12 ? colScratch.colGiI32 : null;
    const colGi = colGiI32 ? null : colScratch.colGi;
    for (let i = 0; i < nx; i++) {
      const sw = floorMod(originS + (i + 0.5) * cellM, c);
      colSw[i] = sw;
      const gi = Math.floor(sw / 512);
      if (colGiI32) colGiI32[i] = gi;
      else if (colGi) colGi[i] = gi;
    }
    const period = Math.max(1, Math.round(c / (ROUTE_NOISE_CELLS * cellM)));
    const step = c / period;
    const amp = Math.min(300, 0.003 * cellM);
    if (
      !colGiI32 ||
      !applyRouteNoiseWasm(
        nx,
        ny,
        originU,
        cellM,
        half,
        g.netSeed,
        routeSeed,
        period,
        step,
        amp,
        colSw,
        colGiI32,
        b.flags,
        b.ground,
      )
    ) {
      for (let j = 0; j < ny; j++) {
        const u0 = originU + j * cellM;
        if (u0 + cellM <= -half || u0 >= half) continue;
        const uC = u0 + 0.5 * cellM;
        const uSample = uC < -half ? -half : Math.min(uC, half);
        const gj = Math.floor(uSample / 512);
        const rowOff = j * nx;
        for (let i = 0; i < nx; i++) {
          const idx = rowOff + i;
          if (b.flags[idx] === 0) continue;
          const gi = colGiI32 ? (colGiI32[i] as number) : ((colGi as Float64Array)[i] as number);
          const h =
            (b.ground[idx] as number) +
            (toUnit(hash2(g.netSeed, gi, gj)) - 0.5) * 0.5 +
            routeNoise(ctx, colSw[i] as number, uSample, cellM, routeSeed);
          b.ground[idx] = h;
          if (h <= SEA_LEVEL_M) b.flags[idx] = CELL_IN | CELL_SEA;
        }
      }
    }
  } else {
    for (let j = 0; j < ny; j++) {
      const u0 = originU + j * cellM;
      if (u0 + cellM <= -half || u0 >= half) continue;
      const uC = u0 + 0.5 * cellM;
      const uSample = uC < -half ? -half : Math.min(uC, half);
      const rowOff = j * nx;
      for (let i = 0; i < nx; i++) {
        const idx = rowOff + i;
        if (b.flags[idx] === 0) continue;
        const sC = originS + (i + 0.5) * cellM;
        const h = sampleGround(ctx, sC, uSample, octaves, cellM, g.netSeed);
        b.ground[idx] = h;
        if (h <= SEA_LEVEL_M) b.flags[idx] = CELL_IN | CELL_SEA;
      }
    }
  }

  // Crossings and their cells.
  const { inflows, outflow } = provinceCrossings(ctx, provinceId);
  const crossings: NetworkCrossing[] = [];
  for (const c of inflows) {
    crossings.push({ ...c, dir: 0, cell: nearestInCell(b, c.sM, c.uM) });
    if (c.heightM < b.minInflowM) b.minInflowM = c.heightM;
  }
  if (outflow)
    crossings.push({ ...outflow, dir: 1, cell: nearestInCell(b, outflow.sM, outflow.uM) });

  // Rim cascade cell: nearest the foot of the wall straight out from the site.
  let cascadeCell = -1;
  if (node.cascade !== 0) {
    cascadeCell = nearestInCell(b, node.x * Ls, node.cascadeSide * half);
  }

  // Priority flood from the outlets: the outflow crossing's cell, then the sea.
  const outCell = outflow ? (crossings[crossings.length - 1] as NetworkCrossing).cell : -1;
  const outHeightM = outflow ? outflow.heightM : 0;
  let terminal = false;
  const floodSummary =
    useWasm && (!outflow || outCell < 0 || Number.isFinite(outHeightM))
      ? solvePriorityFloodWasm(
          nx,
          ny,
          g.netSeed,
          provinceId,
          outCell,
          outHeightM,
          b.flags,
          b.down,
          b.ground,
          b.level,
          b.lakeRaw,
          b.order,
          b.lakeOutlet,
          b.basins,
        )
      : null;

  if (floodSummary !== null) {
    b.orderLength = floodSummary.orderLength;
    terminal = floodSummary.terminal;
  } else {
    const tie = new Uint32Array(n);
    for (let idx = 0; idx < n; idx++) tie[idx] = hash2(g.netSeed ^ 0x7469_6521, idx, provinceId);
    const heap = new Heap(n, tie);
    const visited = new Uint8Array(n);
    if (outflow && outCell >= 0) {
      // The outflow cell is land even if the coarse ground dips below the sea there.
      b.flags[outCell] = CELL_IN | CELL_OUTLET;
      b.level[outCell] = outflow.heightM;
      b.down[outCell] = DOWN_OUTFLOW;
      visited[outCell] = 1;
      heap.push(outflow.heightM, outCell);
    }
    let hasSea = false;
    for (let idx = 0; idx < n; idx++) {
      if (idx === outCell || ((b.flags[idx] as number) & CELL_SEA) === 0) continue;
      hasSea = true;
      b.level[idx] = SEA_LEVEL_M;
      b.flags[idx] = (b.flags[idx] as number) | CELL_OUTLET;
      visited[idx] = 1;
      heap.push(SEA_LEVEL_M, idx);
    }

    const flood = (): void => {
      while (heap.size > 0) {
        const p = heap.pop();
        b.order[b.orderLength++] = p;
        const pi = p % nx;
        const pj = Math.floor(p / nx);
        const lp = b.level[p] as number;
        for (let d = 0; d < 8; d++) {
          const i = pi + (DOWN_DI[d] as number);
          const j = pj + (DOWN_DJ[d] as number);
          if (i < 0 || j < 0 || i >= nx || j >= ny) continue;
          const k = j * nx + i;
          if (visited[k] || ((b.flags[k] as number) & CELL_IN) === 0) continue;
          visited[k] = 1;
          b.down[k] = (d + 4) & 7; // points back at p
          const gk = b.ground[k] as number;
          if (gk < lp) {
            b.level[k] = lp;
            let lake = b.lakeRaw[p] as number;
            if (lake < 0) {
              lake = b.lakeOutlet.length;
              b.lakeOutlet.push(p);
            }
            b.lakeRaw[k] = lake;
          } else {
            b.level[k] = gk;
          }
          heap.push(b.level[k] as number, k);
        }
      }
    };
    flood();

    // Closed basins: whatever the flood did not reach drains to its own lowest cell.
    terminal = !hasSea && outCell < 0;
    for (;;) {
      let seed = -1;
      for (let idx = 0; idx < n; idx++) {
        if (visited[idx] || ((b.flags[idx] as number) & CELL_IN) === 0) continue;
        if (seed < 0 || (b.ground[idx] as number) < (b.ground[seed] as number)) seed = idx;
      }
      if (seed < 0) break;
      visited[seed] = 1;
      b.level[seed] = b.ground[seed] as number;
      b.flags[seed] = (b.flags[seed] as number) | CELL_OUTLET;
      const start = b.orderLength;
      heap.push(b.level[seed] as number, seed);
      flood();
      b.basins.push({ start, end: b.orderLength, seed });
    }
  }

  // Inflows are fixed sources: nothing downstream of one may stand above its crossing.
  let lakeCells: Map<number, number[]> | null = null;
  const getLakeCells = (): Map<number, number[]> => {
    if (lakeCells) return lakeCells;
    lakeCells = new Map<number, number[]>();
    for (let idx = 0; idx < n; idx++) {
      const l = b.lakeRaw[idx] as number;
      if (l < 0) continue;
      let list = lakeCells.get(l);
      if (!list) {
        list = [];
        lakeCells.set(l, list);
      }
      list.push(idx);
    }
    return lakeCells;
  };
  const cap = (start: number, h: number): void => {
    let c = start;
    let guard = n + 1;
    while (c >= 0 && guard-- > 0) {
      const l = b.lakeRaw[c] as number;
      if ((b.level[c] as number) > h) {
        if (l >= 0) for (const m of getLakeCells().get(l) ?? []) b.level[m] = h;
        else b.level[c] = h;
      }
      c = downIndex(b, c);
    }
  };
  for (const c of crossings) if (c.dir === 0 && c.cell >= 0) cap(c.cell, c.heightM);

  // Discharge: runoff from every cell plus the sources, summed downstream.
  const dry = node.rainMm < DRY_RAIN_MM;
  const runoff = (node.rainMm * 0.001 * cellM * cellM * RUNOFF_FRACTION) / SECONDS_PER_YEAR;
  for (let idx = 0; idx < n; idx++) {
    if (((b.flags[idx] as number) & CELL_IN) !== 0) {
      b.q[idx] = runoff;
      if (!dry) b.qPerennial[idx] = runoff;
      b.area[idx] = 1;
    }
  }
  for (const c of crossings) {
    if (c.dir === 0 && c.cell >= 0) {
      b.q[c.cell] = (b.q[c.cell] as number) + c.dischargeM3s;
      b.qExt[c.cell] = (b.qExt[c.cell] as number) + c.dischargeM3s;
      b.qPerennial[c.cell] =
        (b.qPerennial[c.cell] as number) + outflowPerennialDischarge(ctx, c.from);
    }
  }
  if (cascadeCell >= 0 && node.cascadeQ > 0) {
    b.q[cascadeCell] = (b.q[cascadeCell] as number) + node.cascadeQ;
    b.qExt[cascadeCell] = (b.qExt[cascadeCell] as number) + node.cascadeQ;
    b.qPerennial[cascadeCell] = (b.qPerennial[cascadeCell] as number) + node.cascadeQ;
  }
  if (
    !(
      useWasm &&
      accumulateDischargeWasm(
        b.orderLength,
        nx,
        n,
        b.order,
        b.down,
        b.q,
        b.qExt,
        b.qPerennial,
        b.area,
        MAX_DISCHARGE_M3S,
      )
    )
  ) {
    for (let k = b.orderLength - 1; k >= 0; k--) {
      const c = b.order[k] as number;
      const d = downIndex(b, c);
      if (d < 0) continue;
      b.q[d] = (b.q[d] as number) + (b.q[c] as number);
      b.qExt[d] = (b.qExt[d] as number) + (b.qExt[c] as number);
      b.qPerennial[d] = (b.qPerennial[d] as number) + (b.qPerennial[c] as number);
      b.area[d] = (b.area[d] as number) + (b.area[c] as number);
    }
    for (let idx = 0; idx < n; idx++) {
      const raw = b.q[idx] as number;
      if (raw <= 0) continue;
      const sat = (raw * MAX_DISCHARGE_M3S) / (raw + MAX_DISCHARGE_M3S);
      const scale = sat / raw;
      b.q[idx] = sat;
      // Keep the external and perennial shares, so dry/wet flags stay right across saturation.
      b.qExt[idx] = (b.qExt[idx] as number) * scale;
      b.qPerennial[idx] = (b.qPerennial[idx] as number) * scale;
    }
  }
  // The river leaves with the discharge and ephemeral state the ring-scale crossing promises
  // downstream, so both provinces size and classify the channel at the border alike.
  if (outflow && outCell >= 0) {
    const raw = b.q[outCell] as number;
    b.q[outCell] = outflow.dischargeM3s;
    b.qExt[outCell] = raw > 0 ? (b.qExt[outCell] as number) * (outflow.dischargeM3s / raw) : 0;
    b.qPerennial[outCell] = outflowPerennialDischarge(ctx, provinceId);
    (b as { outflowEphemeral: boolean }).outflowEphemeral = outflow.ephemeral;
  }

  terminalLakes(b);
  return { build: b, crossings, cascadeCell, terminal };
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

/** Classify channels, fill the shape arrays and lakes; returns the finished arrays. */
export function finishTree(
  b: Build,
  skipOutlines = false,
): {
  widthM: Float32Array;
  depthM: Float32Array;
  speedMps: Float32Array;
  lakeIndex: Uint16Array;
  lakes: Lake[];
} {
  const lakeResult = finishLakes(b, skipOutlines);
  const widthM = new Float32Array(b.n);
  const depthM = new Float32Array(b.n);
  const speedMps = new Float32Array(b.n);
  const wet = b.node.rainMm >= WET_RAIN_MM;
  let chanCount = 0;
  for (let idx = 0; idx < b.n; idx++) {
    const f = b.flags[idx] as number;
    if ((f & CELL_IN) === 0) continue;
    if ((f & (CELL_SEA | CELL_LAKE)) !== 0) {
      const d = (b.level[idx] as number) - (b.ground[idx] as number);
      depthM[idx] = Math.max(d, 0);
      continue;
    }
    const q = b.q[idx] as number;
    // The outflow cell always carries the channel that crosses the border.
    const isOutflow = b.down[idx] === DOWN_OUTFLOW;
    if (!isOutflow) {
      if (q < STREAM_Q) continue;
      if ((b.area[idx] as number) < CHANNEL_MIN_CELLS && (b.qExt[idx] as number) < STREAM_Q)
        continue;
    }
    let nf = f | (q >= RIVER_Q ? CELL_RIVER : CELL_STREAM);
    if (isOutflow ? b.outflowEphemeral : (b.qPerennial[idx] as number) < 0.5 * q) {
      nf |= CELL_EPHEMERAL;
    }
    if (q > 0) {
      ensureFinishScratch(chanCount + 1);
      FINISH_SCRATCH.chanIdx[chanCount] = idx;
      FINISH_SCRATCH.chanQ[chanCount] = q;
      chanCount++;
    }
    if (wet && q >= 50) {
      const d = downIndex(b, idx);
      if (d >= 0) {
        const code = b.down[idx] as number;
        const run = code & 1 ? b.cellM * Math.SQRT2 : b.cellM;
        const slope = ((b.level[idx] as number) - (b.level[d] as number)) / run;
        if (slope < 0.0015) nf |= CELL_BRAIDED;
      }
    }
    b.flags[idx] = nf;
  }
  if (chanCount > 0) {
    const qs = FINISH_SCRATCH.chanQ.subarray(0, chanCount);
    const o5 = FINISH_SCRATCH.outHalf.subarray(0, chanCount);
    const o4 = FINISH_SCRATCH.outFour.subarray(0, chanCount);
    dpowBatch(qs, FINISH_SCRATCH.expHalf.subarray(0, chanCount), o5);
    dpowBatch(qs, FINISH_SCRATCH.expFour.subarray(0, chanCount), o4);
    const chanIdx = FINISH_SCRATCH.chanIdx;
    for (let k = 0; k < chanCount; k++) {
      const c = chanIdx[k] as number;
      const q = qs[k] as number;
      const w = 4 * (o5[k] as number);
      const dep = 0.35 * (o4[k] as number);
      let spd = q / (w * dep);
      if (spd < 0.2) spd = 0.2;
      if (spd > 6) spd = 6;
      widthM[c] = w;
      depthM[c] = dep;
      speedMps[c] = spd;
    }
  }
  return { widthM, depthM, speedMps, ...lakeResult };
}

// Nested fine drainage lattice for large rings (design 35, issue #340).
//
// Small and bishop rings already have 1–2 km cells in their province WaterNetwork. Orbital
// (32 km), tuned (64 km) and great (8,388 km) rings exceed Design 35's 1–4 km cell scale so
// province generation stays inside BUDGETS.waterNetworkMs (50 ms).
//
// This module refines any coarse cell (cellM > MAX_FINE_CELL_M) recursively on demand into
// subDiv x subDiv child cells down to 1–2 km walkable-scale lattices. Adjacent cells agree
// bit for bit on shared boundary crossings (position, monotonic height, discharge, ephemeral
// state), and parent-level crossings (including province border crossings) are preserved down
// to the finest leaf. Pure deterministic arithmetic only (no Math.sin/cos/pow/etc.).
import { floorMod, TILE_BASE_M } from '@arcward/core';
import { clamp } from '@arcward/detmath';
import { hash2, toUnit } from '@arcward/rng';
import { type RingContext, SEA_LEVEL_M } from '../../context/ring-context.ts';
import { evalBaseHeightNormalised } from '../../terrain/layers.ts';
import {
  evaporationM,
  LAKE_CLOSED,
  LAKE_EPHEMERAL,
  LAKE_MIN_CELLS,
  LAKE_MIN_DEPTH_M,
  LAKE_SALTY,
  type Lake,
  MAX_LAKE_SHARE,
} from '../network/lakes.ts';
import {
  DRY_RAIN_MM,
  outflowPerennialDischarge,
  provinceIdAt,
  RUNOFF_FRACTION,
  ringWaterGraph,
  SECONDS_PER_YEAR,
  saturateDischarge,
} from '../network/province.ts';
import {
  buildTree,
  CELL_BRAIDED,
  CELL_EPHEMERAL,
  CELL_IN,
  CELL_LAKE,
  CELL_OUTLET,
  CELL_RIVER,
  CELL_SEA,
  CELL_STREAM,
  CHANNEL_MIN_CELLS,
  channelShape,
  DOWN_DI,
  DOWN_DJ,
  DOWN_NONE,
  DOWN_OUTFLOW,
  downIndex,
  finishTree,
  latticeCellM,
  RIVER_Q,
  STREAM_Q,
  type WaterNetwork,
} from '../network/tree.ts';
import { fillWaterBaseGridWasm } from '../wasm/runtime.ts';
import {
  applySubNoiseAndSeaWasm,
  floodSubLatticeWasm,
  propagateLevelsAndFlowWasm,
} from './wasm/index.ts';

/** Maximum cell size of a walkable-scale fine lattice, metres (design 35: 1–4 km). */
export const MAX_FINE_CELL_M = 4096;
/** Target cell size when refining coarse cells on orbital, tuned and great rings, metres. */
export const TARGET_FINE_CELL_M = 2048;
/** Maximum subdivision factor in a single nested step (16x16 = 256 cells). */
export const MAX_SUB_DIV = 16;
/** Default subdivision factor when multiple recursive levels are required (16x16 = 256 cells). */
export const STEP_SUB_DIV = 16;

/** A fixed river crossing entering or leaving a nested sub-lattice. */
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

function hasValidFineCtx(ctx: RingContext): boolean {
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

/** Adapt a depth-0 province `WaterNetwork` into a `LatticeGrid` without copying arrays. */
export function networkAsGrid(
  net: WaterNetwork,
  ctx?: RingContext,
  qPerennial?: Float64Array,
): LatticeGrid {
  if (
    !net ||
    typeof net !== 'object' ||
    !Number.isInteger(net.nx) ||
    net.nx <= 0 ||
    !Number.isInteger(net.ny) ||
    net.ny <= 0 ||
    !Number.isFinite(net.cellM) ||
    net.cellM <= 0 ||
    !Array.isArray(net.crossings)
  ) {
    throw new RangeError('networkAsGrid: invalid WaterNetwork');
  }
  const n = net.nx * net.ny;
  if (qPerennial && qPerennial.length < n) {
    throw new RangeError(`networkAsGrid: qPerennial length ${qPerennial.length} < ${n}`);
  }
  const useCtx = ctx !== undefined && hasValidFineCtx(ctx);
  const crossings: SubCrossing[] = net.crossings.map((x) => {
    const qM3s = Math.fround(x.dischargeM3s);
    const perennialM3s = useCtx
      ? Math.fround(clamp(outflowPerennialDischarge(ctx, x.from), 0, qM3s))
      : x.ephemeral
        ? 0
        : qM3s;
    return {
      sM: x.sM,
      uM: x.uM,
      heightM: Math.fround(x.heightM),
      dischargeM3s: qM3s,
      perennialM3s,
      ephemeral: x.ephemeral,
      dir: x.dir,
      cell: x.cell,
      provinceBorder: true,
      tag: `prov:${x.from}->${x.to}`,
    };
  });
  let perennialM3s: Float32Array;
  if (qPerennial) {
    perennialM3s = Float32Array.from(qPerennial.subarray(0, n));
  } else {
    perennialM3s = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const f = net.flags[i] as number;
      const isChan = (f & (CELL_RIVER | CELL_STREAM)) !== 0;
      const isDry = (f & CELL_EPHEMERAL) !== 0 || (!isChan && net.dry);
      perennialM3s[i] = isDry ? 0 : (net.dischargeM3s[i] as number);
    }
  }
  return {
    provinceId: net.provinceId,
    depth: 0,
    pathKey: '',
    originS: net.originS,
    originU: net.originU,
    cellM: net.cellM,
    nx: net.nx,
    ny: net.ny,
    rainMm: net.rainMm,
    dry: net.dry,
    flags: net.flags,
    down: net.down,
    groundM: net.groundM,
    levelM: net.levelM,
    dischargeM3s: net.dischargeM3s,
    perennialM3s,
    widthM: net.widthM,
    depthM: net.depthM,
    speedMps: net.speedMps,
    lakeIndex: net.lakeIndex,
    lakes: net.lakes,
    crossings,
  };
}

/**
 * Canonical crossing on the shared edge (cardinal) or corner (diagonal) between adjacent
 * cells `fromIdx -> toIdx` of `parent`. Both cells compute identical `(sM, uM, heightM, dischargeM3s, ephemeral)`.
 */
export function internalCrossing(
  ctx: RingContext,
  parent: LatticeGrid,
  fromIdx: number,
  toIdx: number,
  dir: 0 | 1,
): SubCrossing {
  if (!hasValidFineCtx(ctx) || !parent || typeof parent !== 'object') {
    throw new RangeError('internalCrossing: invalid ctx or parent');
  }
  const n = parent.nx * parent.ny;
  if (
    !Number.isInteger(fromIdx) ||
    fromIdx < 0 ||
    fromIdx >= n ||
    !Number.isInteger(toIdx) ||
    toIdx < 0 ||
    toIdx >= n
  ) {
    throw new RangeError(`internalCrossing: cell index out of range (${fromIdx} -> ${toIdx})`);
  }
  const fi = fromIdx % parent.nx;
  const fj = Math.floor(fromIdx / parent.nx);
  const ti = toIdx % parent.nx;
  const tj = Math.floor(toIdx / parent.nx);
  const di = ti - fi;
  const dj = tj - fj;
  const sRel = (fi + 0.5 + 0.5 * di) * parent.cellM;
  const uRel = (fj + 0.5 + 0.5 * dj) * parent.cellM;
  const sM = floorMod(parent.originS + sRel, ctx.spec.circumferenceM);
  const uM = clamp(parent.originU + uRel, -ctx.halfWidthM, ctx.halfWidthM);

  const lFrom = parent.levelM[fromIdx] as number;
  const lTo = parent.levelM[toIdx] as number;
  // Midpoint of float32 levels stays within [lTo, lFrom] under IEEE-754 rounding, so every
  // cell's inflows sit >= parent.levelM[cell] >= its outflow.
  const fromFlag = parent.flags[fromIdx] as number;
  const heightM =
    (fromFlag & CELL_LAKE) !== 0 ? Math.fround(lFrom) : Math.fround(0.5 * (lFrom + lTo));
  const dischargeM3s = Math.fround(parent.dischargeM3s[fromIdx] as number);
  const perennialM3s = Math.fround(clamp(parent.perennialM3s[fromIdx] as number, 0, dischargeM3s));
  const isChan = (fromFlag & (CELL_RIVER | CELL_STREAM)) !== 0;
  const ephemeral =
    (fromFlag & CELL_EPHEMERAL) !== 0 ||
    (!isChan &&
      (fromFlag & CELL_LAKE) === 0 &&
      (dischargeM3s > 0 ? perennialM3s < 0.5 * dischargeM3s : parent.dry));

  return {
    sM,
    uM,
    heightM,
    dischargeM3s,
    perennialM3s,
    ephemeral,
    dir,
    cell: -1,
    provinceBorder: false,
    tag: `d${parent.depth}:${parent.provinceId}:${parent.pathKey}:${fromIdx}->${toIdx}`,
  };
}

/**
 * Gather all fixed inflows and the outflow crossing (if any) of `cellIdx` inside `parent`.
 * Every inflow has `heightM >= outflow.heightM` by induction on `parent`'s monotonic levels.
 */
export function cellCrossings(
  ctx: RingContext,
  parent: LatticeGrid,
  cellIdx: number,
): { inflows: SubCrossing[]; outflow: SubCrossing | null } {
  if (!hasValidFineCtx(ctx) || !parent || typeof parent !== 'object') {
    throw new RangeError('cellCrossings: invalid ctx or parent');
  }
  const n = parent.nx * parent.ny;
  if (!Number.isInteger(cellIdx) || cellIdx < 0 || cellIdx >= n) {
    throw new RangeError(`cellCrossings: cellIdx ${cellIdx} out of range [0, ${n})`);
  }
  const inflows: SubCrossing[] = [];
  let outflow: SubCrossing | null = null;

  // 1. Parent-level crossings already anchored on `cellIdx` (province borders or higher sub-cells).
  for (const x of parent.crossings) {
    if (x.cell !== cellIdx) continue;
    if (x.dir === 0) inflows.push({ ...x, cell: -1 });
    else outflow = { ...x, cell: -1 };
  }

  const ci = cellIdx % parent.nx;
  const cj = Math.floor(cellIdx / parent.nx);
  const selfFlag = parent.flags[cellIdx] as number;
  const selfLake = (selfFlag & CELL_LAKE) !== 0;

  // 2. Internal inflows from the 8 neighbours of `cellIdx` in canonical direction order 0..7.
  for (let d = 0; d < 8; d++) {
    const ni = ci + (DOWN_DI[d] as number);
    const nj = cj + (DOWN_DJ[d] as number);
    if (ni < 0 || nj < 0 || ni >= parent.nx || nj >= parent.ny) continue;
    const uIdx = nj * parent.nx + ni;
    const uFlag = parent.flags[uIdx] as number;
    if ((uFlag & CELL_IN) === 0 || (uFlag & CELL_SEA) !== 0) continue;
    if (downIndex(parent, uIdx) !== cellIdx) continue;
    // Adjacent cells in the same coarse lake share a flat water surface rather than a channel crossing.
    if (selfLake && (uFlag & CELL_LAKE) !== 0) continue;
    if ((parent.dischargeM3s[uIdx] as number) <= 0) continue;
    inflows.push(internalCrossing(ctx, parent, uIdx, cellIdx, 0));
  }

  // 3. Internal outflow to the downstream neighbour of `cellIdx` (if not already a parent outflow).
  if (!outflow) {
    const code = parent.down[cellIdx] as number;
    if (code < 8) {
      const bIdx = downIndex(parent, cellIdx);
      if (bIdx >= 0) {
        const bFlag = parent.flags[bIdx] as number;
        if (!(selfLake && (bFlag & CELL_LAKE) !== 0)) {
          outflow = internalCrossing(ctx, parent, cellIdx, bIdx, 1);
        }
      }
    }
  }

  return { inflows, outflow };
}

// ---- deterministic routing noise & ground sampling ---------------------------------------

const ROUTE_NOISE_CELLS = 6;

function subRouteNoise(
  ctx: RingContext,
  sW: number,
  uM: number,
  cellM: number,
  seed: number,
): number {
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

function subOctavesForCell(cellM: number): number {
  if (cellM <= 1024) return 3;
  if (cellM <= 2048) return 2;
  return 1;
}

function sampleSubGround(
  ctx: RingContext,
  sM: number,
  uM: number,
  octaves: number,
  cellM: number,
  seed: number,
): number {
  const c = ctx.spec.circumferenceM;
  const sw = floorMod(sM, c);
  let ts0 = Math.floor(sw / TILE_BASE_M);
  let s = sw - ts0 * TILE_BASE_M;
  if (ts0 >= ctx.tilesAround0) {
    ts0 = 0;
    s = 0;
  }
  const h = evalBaseHeightNormalised(ctx, ts0, s, uM, octaves);
  const gi = Math.floor(sw / 512) | 0;
  const gj = Math.floor(uM / 512) | 0;
  return (
    h + (toUnit(hash2(seed, gi, gj)) - 0.5) * 0.5 + subRouteNoise(ctx, sw, uM, cellM, seed ^ 0x5a5a)
  );
}

// ---- binary min-heap on (level, index) with deterministic tie-breaker --------------------

class SubHeap {
  private keys: Float64Array;
  private ids: Int32Array;
  size = 0;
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

/** Nearest `CELL_IN` sub-cell to world `(sM, uM)`, or `-1` if the sub-lattice has no in-cells. */
function nearestInSubCell(
  ctx: RingContext,
  originS: number,
  originU: number,
  cellM: number,
  nx: number,
  ny: number,
  flags: Uint8Array,
  sM: number,
  uM: number,
): number {
  const c = ctx.spec.circumferenceM;
  const midS = originS + nx * cellM * 0.5;
  const s = sM + Math.round((midS - sM) / c) * c;
  // Fast clamp check first when all cells are inside rim bounds.
  const ci = Math.min(nx - 1, Math.max(0, Math.floor((s - originS) / cellM)));
  const cj = Math.min(ny - 1, Math.max(0, Math.floor((uM - originU) / cellM)));
  const direct = cj * nx + ci;
  if (((flags[direct] as number) & CELL_IN) !== 0) return direct;

  let best = -1;
  let bestD = Number.POSITIVE_INFINITY;
  const n = nx * ny;
  for (let idx = 0; idx < n; idx++) {
    if (((flags[idx] as number) & CELL_IN) === 0) continue;
    const ds = originS + ((idx % nx) + 0.5) * cellM - s;
    const du = originU + (Math.floor(idx / nx) + 0.5) * cellM - uM;
    const d = ds * ds + du * du;
    if (d < bestD) {
      bestD = d;
      best = idx;
    }
  }
  return best;
}

/** Keep the largest 4-connected component of `cells` in place (matches `lakes.ts`). */
function keepLargestComponent(nx: number, ny: number, cells: number[]): void {
  if (cells.length <= 1) return;
  const set = new Set(cells);
  const seen = new Set<number>();
  let best: number[] = [];
  for (const start of cells) {
    if (seen.has(start)) continue;
    const comp = [start];
    seen.add(start);
    for (let q = 0; q < comp.length; q++) {
      const c = comp[q] as number;
      const i = c % nx;
      const j = (c - i) / nx;
      if (i > 0 && set.has(c - 1) && !seen.has(c - 1)) {
        seen.add(c - 1);
        comp.push(c - 1);
      }
      if (i + 1 < nx && set.has(c + 1) && !seen.has(c + 1)) {
        seen.add(c + 1);
        comp.push(c + 1);
      }
      if (j > 0 && set.has(c - nx) && !seen.has(c - nx)) {
        seen.add(c - nx);
        comp.push(c - nx);
      }
      if (j + 1 < ny && set.has(c + nx) && !seen.has(c + nx)) {
        seen.add(c + nx);
        comp.push(c + nx);
      }
    }
    if (comp.length > best.length) best = comp;
  }
  cells.length = 0;
  for (const c of best) cells.push(c);
}

/** Deterministic seed derived from province id, depth and path key. */
function hashPath(baseSeed: number, provinceId: number, depth: number, parentCell: number): number {
  return hash2(baseSeed ^ (depth * 0x9e37_79b9), provinceId, parentCell);
}

/**
 * Grow one nested `SubLattice` refining `cellIdx` inside `parent`.
 * Pure and deterministic: the same `(ctx, parent, cellIdx)` yields byte-identical arrays.
 */
export function buildSubLattice(
  ctx: RingContext,
  parent: LatticeGrid,
  cellIdx: number,
): SubLattice {
  return buildSubLatticeImpl(ctx, parent, cellIdx, true);
}

/** Pure-TypeScript reference path for `buildSubLattice` (parity tests and `workerd` fallback). */
export function buildSubLatticeTs(
  ctx: RingContext,
  parent: LatticeGrid,
  cellIdx: number,
): SubLattice {
  return buildSubLatticeImpl(ctx, parent, cellIdx, false);
}

function buildSubLatticeImpl(
  ctx: RingContext,
  parent: LatticeGrid,
  cellIdx: number,
  useWasm: boolean,
): SubLattice {
  if (
    !hasValidFineCtx(ctx) ||
    !parent ||
    typeof parent !== 'object' ||
    !Number.isInteger(parent.nx) ||
    parent.nx <= 0 ||
    !Number.isInteger(parent.ny) ||
    parent.ny <= 0
  ) {
    throw new RangeError('buildSubLattice: invalid ctx or parent');
  }
  const parentN = parent.nx * parent.ny;
  if (!Number.isInteger(cellIdx) || cellIdx < 0 || cellIdx >= parentN) {
    throw new RangeError(`buildSubLattice: cellIdx ${cellIdx} out of range [0, ${parentN})`);
  }
  const subDiv = subDivForCellM(parent.cellM);
  if (subDiv <= 1) {
    throw new RangeError(
      `cellM ${parent.cellM} is already <= MAX_FINE_CELL_M (${MAX_FINE_CELL_M})`,
    );
  }
  const ci = cellIdx % parent.nx;
  const cj = Math.floor(cellIdx / parent.nx);
  const cellM = parent.cellM / subDiv;
  const originS = parent.originS + ci * parent.cellM;
  const originU = parent.originU + cj * parent.cellM;
  const nx = subDiv;
  const ny = subDiv;
  const n = nx * ny;
  const depth = parent.depth + 1;
  const pathKey = parent.pathKey ? `${parent.pathKey}/${cellIdx}` : `${cellIdx}`;
  const half = ctx.halfWidthM;
  const netSeed = ringWaterGraph(ctx).netSeed;
  const subSeed = hashPath(netSeed, parent.provinceId, depth, cellIdx);

  const flags = new Uint8Array(n);
  const down = new Uint8Array(n).fill(DOWN_NONE);
  const ground = new Float64Array(n);
  const level = new Float64Array(n);
  const q = new Float64Array(n);
  const qExt = new Float64Array(n);
  const qPerennial = new Float64Array(n);
  const area = new Int32Array(n);
  const lakeRaw = new Int32Array(n).fill(-1);
  const lakeOutlet: number[] = [];
  const closedLakes = new Set<number>();
  const parentLakeIds = new Set<number>();
  const order = new Int32Array(n);
  let orderLength = 0;

  // 1. Sub-cell membership and ground height.
  const octaves = subOctavesForCell(cellM);
  const parentFlag = parent.flags[cellIdx] as number;
  const parentIsLake = (parentFlag & CELL_LAKE) !== 0;
  const parentLakeH = parentIsLake ? (parent.levelM[cellIdx] as number) : Number.NEGATIVE_INFINITY;
  let inCount = 0;
  let seaCount = 0;
  for (let j = 0; j < ny; j++) {
    const u0 = originU + j * cellM;
    if (u0 + cellM <= -half || u0 >= half) continue;
    const rowOff = j * nx;
    for (let i = 0; i < nx; i++) {
      flags[rowOff + i] = CELL_IN;
      inCount++;
    }
  }

  const tie = new Uint32Array(n);
  let noiseAndTieReady = false;
  const wasmOk =
    inCount > 0 &&
    useWasm &&
    fillWaterBaseGridWasm(ctx, originS, originU, cellM, nx, ny, octaves, flags, ground);
  if (wasmOk) {
    const c = ctx.spec.circumferenceM;
    const routePeriod = Math.max(1, Math.round(c / (ROUTE_NOISE_CELLS * cellM)));
    const routeStep = c / routePeriod;
    const routeAmp = Math.min(300, 0.003 * cellM);
    const routeSeed = netSeed ^ 0x5a5a;
    const colSw = new Float64Array(nx);
    const colGi = new Int32Array(nx);
    for (let i = 0; i < nx; i++) {
      const sw = floorMod(originS + (i + 0.5) * cellM, c);
      colSw[i] = sw;
      colGi[i] = Math.floor(sw / 512) | 0;
    }
    const wasmSea = applySubNoiseAndSeaWasm({
      nx,
      ny,
      netSeed,
      subSeed,
      parentCell: cellIdx,
      halfWidthM: half,
      cellM,
      routeStep,
      routeAmp,
      routePeriod,
      seaLevelM: SEA_LEVEL_M,
      originU,
      colSw,
      colGi,
      flags,
      ground,
      tie,
    });
    if (wasmSea >= 0) {
      seaCount += wasmSea;
      noiseAndTieReady = true;
    } else {
      for (let j = 0; j < ny; j++) {
        const u0 = originU + j * cellM;
        if (u0 + cellM <= -half || u0 >= half) continue;
        const uC = u0 + 0.5 * cellM;
        const uSample = uC < -half ? -half : Math.min(uC, half);
        const gj = Math.floor(uSample / 512) | 0;
        const rowOff = j * nx;
        for (let i = 0; i < nx; i++) {
          const idx = rowOff + i;
          const h =
            (ground[idx] as number) +
            (toUnit(hash2(netSeed, colGi[i] as number, gj)) - 0.5) * 0.5 +
            subRouteNoise(ctx, colSw[i] as number, uSample, cellM, routeSeed);
          ground[idx] = h;
          if (h <= SEA_LEVEL_M) {
            flags[idx] = CELL_IN | CELL_SEA;
            seaCount++;
          }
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
        const sC = originS + (i + 0.5) * cellM;
        const h = sampleSubGround(ctx, sC, uSample, octaves, cellM, netSeed);
        ground[idx] = h;
        if (h <= SEA_LEVEL_M) {
          flags[idx] = CELL_IN | CELL_SEA;
          seaCount++;
        }
      }
    }
  }

  // 2. Fixed crossings from parent cell boundaries (plus inherited province crossings).
  const { inflows: rawIn, outflow: rawOut } = cellCrossings(ctx, parent, cellIdx);

  // Fast path: every in-cell is open sea and there are no crossings, so skip flood/lakes/channels.
  if (!parentIsLake && seaCount === inCount && rawIn.length === 0 && !rawOut) {
    const level32 = new Float32Array(n);
    const discharge32 = new Float32Array(n);
    const perennial32 = new Float32Array(n);
    const depthM = new Float32Array(n);
    const runoff = (parent.rainMm * 0.001 * cellM * cellM * RUNOFF_FRACTION) / SECONDS_PER_YEAR;
    const satRunoff = runoff > 0 ? Math.fround(saturateDischarge(runoff)) : 0;
    const perRunoff = parent.dry ? 0 : satRunoff;
    for (let idx = 0; idx < n; idx++) {
      if (((flags[idx] as number) & CELL_IN) === 0) continue;
      flags[idx] = (flags[idx] as number) | CELL_OUTLET;
      level32[idx] = SEA_LEVEL_M;
      discharge32[idx] = satRunoff;
      perennial32[idx] = perRunoff;
      depthM[idx] = Math.max(SEA_LEVEL_M - (ground[idx] as number), 0);
    }
    return {
      provinceId: parent.provinceId,
      depth,
      pathKey,
      parentCell: cellIdx,
      parentCellM: parent.cellM,
      subDiv,
      terminal: inCount === 0,
      originS,
      originU,
      cellM,
      nx,
      ny,
      rainMm: parent.rainMm,
      dry: parent.dry,
      flags,
      down,
      groundM: Float32Array.from(ground),
      levelM: level32,
      dischargeM3s: discharge32,
      perennialM3s: perennial32,
      widthM: new Float32Array(n),
      depthM,
      speedMps: new Float32Array(n),
      lakeIndex: new Uint16Array(n).fill(0xffff),
      lakes: [],
      crossings: [],
    };
  }

  const crossings: SubCrossing[] = [];
  let minInflowM = Number.POSITIVE_INFINITY;
  for (const x of rawIn) {
    const cell = nearestInSubCell(ctx, originS, originU, cellM, nx, ny, flags, x.sM, x.uM);
    crossings.push({ ...x, cell });
    if (x.heightM < minInflowM) minInflowM = x.heightM;
  }
  let outCrossing: SubCrossing | null = null;
  if (rawOut) {
    const cell = nearestInSubCell(
      ctx,
      originS,
      originU,
      cellM,
      nx,
      ny,
      flags,
      rawOut.sM,
      rawOut.uM,
    );
    outCrossing = { ...rawOut, cell };
    crossings.push(outCrossing);
  }

  // 3. Priority flood from outlets: outflow crossing, sea cells, and parent coarse-lake water.
  if (!noiseAndTieReady) {
    for (let idx = 0; idx < n; idx++) tie[idx] = hash2(subSeed ^ 0x7469_6521, idx, cellIdx);
  }
  const visited = new Uint8Array(n);
  const outCell = outCrossing ? outCrossing.cell : -1;
  const initIds: number[] = [];

  if (outCrossing && outCell >= 0) {
    flags[outCell] = CELL_IN | CELL_OUTLET;
    level[outCell] = outCrossing.heightM;
    down[outCell] = DOWN_OUTFLOW;
    visited[outCell] = 1;
    initIds.push(outCell);
  }

  // Coarse lake cells preserve a flat lake surface at `parentLakeH` across adjacent lake cells
  // (including deep lake-bed sub-cells whose ground dips below sea level), while islands and
  // shores rising above `parentLakeH` grow fine tributaries into the lake.
  let hasParentLake = false;
  if (parentIsLake && parentLakeH > SEA_LEVEL_M) {
    const plId = lakeOutlet.length;
    let added = false;
    for (let idx = 0; idx < n; idx++) {
      if (visited[idx] || ((flags[idx] as number) & CELL_IN) === 0) continue;
      if ((ground[idx] as number) <= parentLakeH) {
        if (!added) {
          lakeOutlet.push(-1);
          parentLakeIds.add(plId);
          added = true;
        }
        hasParentLake = true;
        visited[idx] = 1;
        level[idx] = parentLakeH;
        flags[idx] = ((flags[idx] as number) & ~CELL_SEA) | CELL_LAKE | CELL_OUTLET;
        lakeRaw[idx] = plId;
        initIds.push(idx);
      }
    }
  }

  let hasSea = false;
  for (let idx = 0; idx < n; idx++) {
    if (visited[idx] || idx === outCell || ((flags[idx] as number) & CELL_SEA) === 0) continue;
    hasSea = true;
    level[idx] = SEA_LEVEL_M;
    flags[idx] = (flags[idx] as number) | CELL_OUTLET;
    visited[idx] = 1;
    initIds.push(idx);
  }

  const terminal = !hasSea && !hasParentLake && outCell < 0;
  let basins: { start: number; end: number; seed: number }[] = [];

  const floodRes = useWasm
    ? floodSubLatticeWasm(
        nx,
        ny,
        hasParentLake,
        initIds,
        lakeOutlet.length,
        flags,
        down,
        ground,
        level,
        lakeRaw,
        visited,
        tie,
        order,
        lakeOutlet,
      )
    : null;

  if (floodRes) {
    orderLength = floodRes.orderLength;
    basins = floodRes.basins;
  } else {
    const heap = new SubHeap(n, tie);
    for (const id of initIds) heap.push(level[id] as number, id);

    const flood = (): void => {
      while (heap.size > 0) {
        const p = heap.pop();
        order[orderLength++] = p;
        const pi = p % nx;
        const pj = (p - pi) / nx;
        const lp = level[p] as number;
        for (let d = 0; d < 8; d++) {
          const i = pi + (DOWN_DI[d] as number);
          const j = pj + (DOWN_DJ[d] as number);
          if (i < 0 || j < 0 || i >= nx || j >= ny) continue;
          const k = j * nx + i;
          if (visited[k] || ((flags[k] as number) & CELL_IN) === 0) continue;
          visited[k] = 1;
          down[k] = (d + 4) & 7;
          const gk = ground[k] as number;
          if (gk < lp) {
            level[k] = lp;
            let lake = lakeRaw[p] as number;
            if (lake < 0 || parentLakeIds.has(lake)) {
              lake = lakeOutlet.length;
              lakeOutlet.push(p);
            }
            lakeRaw[k] = lake;
          } else {
            level[k] = gk;
          }
          heap.push(level[k] as number, k);
        }
      }
    };
    flood();

    // Closed basins (when parent cell itself was a closed terminal outlet).
    for (;;) {
      let seed = -1;
      for (let idx = 0; idx < n; idx++) {
        if (visited[idx] || ((flags[idx] as number) & CELL_IN) === 0) continue;
        if (seed < 0 || (ground[idx] as number) < (ground[seed] as number)) seed = idx;
      }
      if (seed < 0) break;
      visited[seed] = 1;
      level[seed] = ground[seed] as number;
      flags[seed] = (flags[seed] as number) | CELL_OUTLET;
      const start = orderLength;
      heap.push(level[seed] as number, seed);
      flood();
      basins.push({ start, end: orderLength, seed });
    }
  }

  // 4. Cap downstream of every inflow crossing so levels never exceed the arriving river.
  const lakeCells = new Map<number, number[]>();
  for (let idx = 0; idx < n; idx++) {
    const l = lakeRaw[idx] as number;
    if (l < 0) continue;
    let list = lakeCells.get(l);
    if (!list) {
      list = [];
      lakeCells.set(l, list);
    }
    list.push(idx);
  }
  const downRef = { nx, ny, down };
  const cap = (start: number, h: number): void => {
    let c = start;
    let guard = n + 1;
    while (c >= 0 && guard-- > 0) {
      const l = lakeRaw[c] as number;
      if ((level[c] as number) > h) {
        if (l >= 0 && !parentLakeIds.has(l)) {
          for (const m of lakeCells.get(l) ?? []) {
            if ((level[m] as number) > h) level[m] = h;
          }
        } else {
          level[c] = h;
        }
      }
      c = downIndex(downRef, c);
    }
  };
  for (const x of crossings) {
    if (x.dir === 0 && x.cell >= 0) cap(x.cell, x.heightM);
  }

  // Enforce float32 monotonicity topologically so float32 rounding never creates an uphill hair,
  // and accumulate upstream local runoff + inflow crossings downstream.
  const level32 = new Float32Array(n);
  const runoff = (parent.rainMm * 0.001 * cellM * cellM * RUNOFF_FRACTION) / SECONDS_PER_YEAR;
  for (let idx = 0; idx < n; idx++) {
    if (((flags[idx] as number) & CELL_IN) !== 0) {
      q[idx] = runoff;
      if (!parent.dry) qPerennial[idx] = runoff;
      area[idx] = 1;
    }
  }
  for (const x of crossings) {
    if (x.dir === 0 && x.cell >= 0) {
      q[x.cell] = (q[x.cell] as number) + x.dischargeM3s;
      qExt[x.cell] = (qExt[x.cell] as number) + x.dischargeM3s;
      qPerennial[x.cell] = (qPerennial[x.cell] as number) + x.perennialM3s;
    }
  }
  const propOk =
    useWasm &&
    propagateLevelsAndFlowWasm(
      nx,
      ny,
      orderLength,
      down,
      order,
      level,
      level32,
      q,
      qExt,
      qPerennial,
      area,
    );
  if (!propOk) {
    for (let idx = 0; idx < n; idx++) level32[idx] = Math.fround(level[idx] as number);
    for (let k = orderLength - 1; k >= 0; k--) {
      const c = order[k] as number;
      const d = downIndex(downRef, c);
      if (d < 0) continue;
      if ((level32[d] as number) > (level32[c] as number)) {
        level32[d] = level32[c] as number;
      }
      q[d] = (q[d] as number) + (q[c] as number);
      qExt[d] = (qExt[d] as number) + (qExt[c] as number);
      qPerennial[d] = (qPerennial[d] as number) + (qPerennial[c] as number);
      area[d] = (area[d] as number) + (area[c] as number);
    }
    for (let idx = 0; idx < n; idx++) level[idx] = level32[idx] as number;
  }
  for (let idx = 0; idx < n; idx++) {
    const raw = q[idx] as number;
    if (raw <= 0) continue;
    const sat = saturateDischarge(raw);
    const scale = sat / raw;
    q[idx] = sat;
    qExt[idx] = (qExt[idx] as number) * scale;
    qPerennial[idx] = (qPerennial[idx] as number) * scale;
  }
  if (outCrossing && outCell >= 0) {
    const raw = q[outCell] as number;
    q[outCell] = outCrossing.dischargeM3s;
    const scale = raw > 0 ? outCrossing.dischargeM3s / raw : 0;
    qExt[outCell] = (qExt[outCell] as number) * scale;
    qPerennial[outCell] = clamp(outCrossing.perennialM3s, 0, outCrossing.dischargeM3s);
  }

  // 6. Closed-basin terminal lakes (when no outflow / sea / parent lake exists).
  if (basins.length > 0) {
    const cellArea = cellM * cellM;
    const evap = evaporationM(parent.rainMm);
    const pos = new Int32Array(n).fill(-1);
    for (const basin of basins) {
      const size = basin.end - basin.start;
      const qIn = q[basin.seed] as number;
      let target = Math.round((qIn * SECONDS_PER_YEAR) / evap / cellArea);
      target = Math.min(Math.max(target, 1), size);
      const prefMax = new Float64Array(size);
      for (let t = 0; t < size; t++) {
        const c = order[basin.start + t] as number;
        pos[c] = t;
        const l = level[c] as number;
        prefMax[t] = t === 0 ? l : Math.max(prefMax[t - 1] as number, l);
      }
      const bad = new Int32Array(size + 2);
      for (let t = 1; t < size; t++) {
        const c = order[basin.start + t] as number;
        const d = downIndex(downRef, c);
        if (d < 0) continue;
        const pd = pos[d] as number;
        if (pd < 0 || pd >= t) continue;
        const lc = level[c] as number;
        let lo = pd + 1;
        let hi = t + 1;
        while (lo < hi) {
          const mid = (lo + hi) >> 1;
          if ((prefMax[mid - 1] as number) > lc) hi = mid;
          else lo = mid + 1;
        }
        if (lo <= t) {
          bad[lo] = (bad[lo] as number) + 1;
          bad[t + 1] = (bad[t + 1] as number) - 1;
        }
      }
      let k = 1;
      let run = 0;
      for (let kk = 1; kk <= target; kk++) {
        run += bad[kk] as number;
        if (run === 0 && (prefMax[kk - 1] as number) <= minInflowM) k = kk;
      }
      const lv = Math.fround(prefMax[k - 1] as number);
      const id = lakeOutlet.length;
      lakeOutlet.push(-1);
      closedLakes.add(id);
      for (let t = 0; t < k; t++) {
        const c = order[basin.start + t] as number;
        level[c] = lv;
        level32[c] = lv;
        lakeRaw[c] = id;
      }
      for (let t = 0; t < size; t++) pos[order[basin.start + t] as number] = -1;
    }
  }

  // 7. Finish lakes (parent-lake surfaces, closed lakes, and qualifying local depressions).
  const lakeIndex = new Uint16Array(n).fill(0xffff);
  const lakes: Lake[] = [];
  const groups: number[][] = [];
  for (let idx = 0; idx < n; idx++) {
    const l = lakeRaw[idx] as number;
    if (l < 0 || ((flags[idx] as number) & CELL_IN) === 0) continue;
    let g = groups[l];
    if (!g) {
      g = [];
      groups[l] = g;
    }
    g.push(idx);
  }
  const openCands: {
    raw: number;
    wet: number[];
    maxDepth: number;
    levelM: number;
    volume: number;
  }[] = [];
  const pushLake = (
    cells: number[],
    levelM: number,
    maxDepthM: number,
    outletCell: number,
    lakeFlags: number,
  ): void => {
    const li = lakes.length;
    for (const c of cells) {
      lakeIndex[c] = li;
      flags[c] = (flags[c] as number) | CELL_LAKE;
    }
    lakes.push({
      levelM: Math.fround(levelM),
      areaM2: cells.length * cellM * cellM,
      maxDepthM: Math.fround(Math.max(maxDepthM, 1)),
      outletCell,
      cellCount: cells.length,
      flags: lakeFlags,
      polygon: new Float32Array(0),
    });
  };
  const parentLakeIdx = parentIsLake ? (parent.lakeIndex[cellIdx] as number) : 0xffff;
  const parentLake = parentLakeIdx !== 0xffff ? parent.lakes[parentLakeIdx] : undefined;
  const parentLakeFlags = parentLake ? parentLake.flags : parent.dry ? LAKE_EPHEMERAL : 0;
  for (let raw = 0; raw < groups.length; raw++) {
    const cells = groups[raw];
    if (!cells || cells.length === 0) continue;
    if (parentLakeIds.has(raw)) {
      let maxD = 0;
      for (const c of cells) {
        const d = (level[c] as number) - (ground[c] as number);
        if (d > maxD) maxD = d;
      }
      pushLake(cells, parentLakeH, maxD, -1, parentLakeFlags);
      continue;
    }
    const closed = closedLakes.has(raw);
    const wet: number[] = [];
    for (const c of cells) {
      if ((level[c] as number) > (ground[c] as number) || closed) wet.push(c);
    }
    if (wet.length === 0) continue;
    keepLargestComponent(nx, ny, wet);
    let maxDepth = 0;
    let volume = 0;
    let lv = Number.NEGATIVE_INFINITY;
    for (const c of wet) {
      const d = (level[c] as number) - (ground[c] as number);
      if (d > 0) volume += d;
      if (d > maxDepth) maxDepth = d;
      if ((level[c] as number) > lv) lv = level[c] as number;
    }
    if (closed) {
      const lFlags = LAKE_CLOSED | (parent.dry ? LAKE_SALTY : 0);
      pushLake(wet, lv, maxDepth, -1, lFlags);
    } else if (
      wet.length >= LAKE_MIN_CELLS &&
      maxDepth >= LAKE_MIN_DEPTH_M &&
      wet.length <= inCount * MAX_LAKE_SHARE
    ) {
      openCands.push({ raw, wet, maxDepth, levelM: lv, volume });
    }
  }
  openCands.sort((a, b) => b.volume - a.volume || a.raw - b.raw);
  for (let i = 0; i < Math.min(2, openCands.length); i++) {
    const cand = openCands[i];
    if (!cand) continue;
    pushLake(
      cand.wet,
      cand.levelM,
      cand.maxDepth,
      lakeOutlet[cand.raw] ?? -1,
      parent.dry ? LAKE_EPHEMERAL : 0,
    );
  }

  // 8. Classify channels and compute hydraulic geometry (width, depth, speed).
  const widthM = new Float32Array(n);
  const depthM = new Float32Array(n);
  const speedMps = new Float32Array(n);
  for (let idx = 0; idx < n; idx++) {
    const f = flags[idx] as number;
    if ((f & CELL_IN) === 0) continue;
    if ((f & (CELL_SEA | CELL_LAKE)) !== 0) {
      const d = (level[idx] as number) - (ground[idx] as number);
      depthM[idx] = Math.max(d, 0);
      continue;
    }
    const qv = q[idx] as number;
    const isOutflow = down[idx] === DOWN_OUTFLOW;
    const forceChannel = isOutflow && Boolean(outCrossing?.provinceBorder);
    if (!forceChannel) {
      if (qv < STREAM_Q) continue;
      if (
        !isOutflow &&
        (area[idx] as number) < CHANNEL_MIN_CELLS &&
        (qExt[idx] as number) < STREAM_Q
      )
        continue;
    }
    let nf = f | (qv >= RIVER_Q ? CELL_RIVER : CELL_STREAM);
    if (isOutflow && outCrossing ? outCrossing.ephemeral : (qPerennial[idx] as number) < 0.5 * qv) {
      nf |= CELL_EPHEMERAL;
    }
    const shape = channelShape(qv);
    widthM[idx] = shape.widthM;
    depthM[idx] = shape.depthM;
    speedMps[idx] = shape.speedMps;
    if (!parent.dry && qv >= 50) {
      const d = downIndex(downRef, idx);
      if (d >= 0) {
        const code = down[idx] as number;
        const run = code & 1 ? cellM * Math.SQRT2 : cellM;
        const slope = ((level[idx] as number) - (level[d] as number)) / run;
        if (slope < 0.0015) nf |= CELL_BRAIDED;
      }
    }
    flags[idx] = nf;
  }

  return {
    provinceId: parent.provinceId,
    depth,
    pathKey,
    parentCell: cellIdx,
    parentCellM: parent.cellM,
    subDiv,
    terminal,
    originS,
    originU,
    cellM,
    nx,
    ny,
    rainMm: parent.rainMm,
    dry: parent.dry,
    flags,
    down,
    groundM: Float32Array.from(ground),
    levelM: level32,
    dischargeM3s: Float32Array.from(q),
    perennialM3s: Float32Array.from(qPerennial),
    widthM,
    depthM,
    speedMps,
    lakeIndex,
    lakes,
    crossings,
  };
}

// ---- LRU caches per RingContext ----------------------------------------------------------

const MAX_ROOT_GRIDS = 48;
const MAX_SUB_LATTICES = 1024;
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
      groundM: Float32Array.from(b.ground),
      levelM: Float32Array.from(b.level),
      dischargeM3s: Float32Array.from(b.q),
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

/** Inset exact `+halfWidthM` onto the interior half-open lattice strip `[u0, u0 + cellM)`. */
export function interiorRimU(u: number, halfWidthM: number): number {
  if (!Number.isFinite(u) || !Number.isFinite(halfWidthM) || halfWidthM <= 0) return u;
  return u >= halfWidthM ? halfWidthM - Math.min(1e-3, halfWidthM * 1e-6) : u;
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

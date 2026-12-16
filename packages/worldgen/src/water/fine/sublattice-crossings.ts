// Coarse-grid view, deterministic crossings, and fine sub-cell ground/nearest queries.
import { floorMod, TILE_BASE_M } from '@arcward/core';
import { clamp } from '@arcward/detmath';
import { hash2, toUnit } from '@arcward/rng';
import type { RingContext } from '../../context/ring-context.ts';
import { evalBaseHeightNormalised } from '../../terrain/layers.ts';
import { outflowPerennialDischarge } from '../network/province.ts';
import {
  CELL_EPHEMERAL,
  CELL_IN,
  CELL_LAKE,
  CELL_RIVER,
  CELL_SEA,
  CELL_STREAM,
  DOWN_DI,
  DOWN_DJ,
  downIndex,
  type WaterNetwork,
} from '../network/tree.ts';
import {
  hasValidFineCtx,
  type LatticeGrid,
  ROUTE_NOISE_CELLS,
  type SubCrossing,
} from './sublattice-types.ts';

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
    perennialM3s = new Float32Array(qPerennial.subarray(0, n));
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

export function subRouteNoise(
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

export function sampleSubGround(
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

/** Nearest `CELL_IN` sub-cell to world `(sM, uM)`, or `-1` if the sub-lattice has no in-cells. */
export function nearestInSubCell(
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
export function keepLargestComponent(nx: number, ny: number, cells: number[]): void {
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

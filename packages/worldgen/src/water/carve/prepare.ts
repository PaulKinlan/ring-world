// One province's water network turned into what carving and `waterAt` read per sample
// (task worldgen-water-carve, design 35 "Terrain is carved to agree").
//
// Rivers become segments from each channel cell's centre to its downstream cell's centre (or
// to the border crossing), with the water surface falling linearly along each one, so a
// surface never rises downstream. Lakes stay on the lattice: a smooth "lakeness" field over
// the lake cells' centres gives them rounded shores. A bucket grid lists, per lattice cell,
// the segments that can change the ground in it.
import { hash2, toUnit } from '@arcward/rng';
import type { RingContext } from '../../context/ring-context.ts';
import { LAKE_EPHEMERAL } from '../network/lakes.ts';
import { generateWaterNetworkForCarve } from '../network/network.ts';
import { ringWaterGraph } from '../network/province.ts';
import {
  CELL_EPHEMERAL,
  CELL_IN,
  CELL_LAKE,
  CELL_RIVER,
  CELL_SEA,
  CELL_STREAM,
  channelShape,
  DOWN_OUTFLOW,
  downIndex,
  latticeCellM,
  type WaterNetwork,
} from '../network/tree.ts';
import {
  CARVE_WASM_MAX_N,
  CARVE_WASM_MAX_OUTFLOW_CELLS,
  CARVE_WASM_MAX_SEGS,
  type CarveWasmRuntime,
  ensureBucketItemsCapacity,
  getWaterCarveWasmRuntime,
} from './wasm/index.ts';

/** Segment flag bits. */
export const SEG_RIVER = 1;
export const SEG_STREAM = 2;
/** Dry most of the time: the bed is carved, but `waterAt` says none. */
export const SEG_DRY = 4;
/** Runs into a sea or lake: near its end it only cuts, and has no banks. */
export const SEG_FADE_OUT = 8;
/** Starts inside a lake (the lake's outlet): near its start it only cuts. */
export const SEG_FADE_IN = 16;

/** Meander amplitude as a share of a segment's length. */
export const MEANDER_SHARE = 0.12;
/** Valley half-width beyond the channel: metres, plus this many channel widths. */
const VALLEY_BASE_M = 40;
const VALLEY_PER_WIDTH = 6;
/** No valley reaches further than this share of a lattice cell (keeps lookups local). */
const VALLEY_MAX_CELL_SHARE = 0.45;
/** Banks: the plateau beside the channel is at least this wide (m), and the levee reaches this far beyond it. */
export const LEVEE_REACH_M = 20;

/** No lake bed is carved deeper than this below its level, metres. */
const LAKE_MAX_CARVE_M = 150;
const LAKE_MIN_CARVE_M = 3;

/** One province's carve data. Coordinates are metres from the lattice origin. */
export interface ProvinceCarve {
  readonly provinceId: number;
  readonly originS: number;
  readonly originU: number;
  readonly cellM: number;
  readonly nx: number;
  readonly ny: number;
  /** Lattice extent along s, metres (nx * cellM). */
  readonly spanS: number;
  /** Segments, structure of arrays (`count` long). */
  readonly count: number;
  readonly ax: Float64Array;
  readonly ay: Float64Array;
  readonly bx: Float64Array;
  readonly by: Float64Array;
  /** Water surface at each end, metres. `sa >= sb`. */
  readonly sa: Float64Array;
  readonly sb: Float64Array;
  /** Channel half-width at each end, metres. */
  readonly ha: Float64Array;
  readonly hb: Float64Array;
  /** Channel depth at each end, metres. */
  readonly da: Float64Array;
  readonly db: Float64Array;
  /** Flow speed at each end, m/s. */
  readonly va: Float64Array;
  readonly vb: Float64Array;
  /** Valley radius from the centre line, metres. */
  readonly valley: Float64Array;
  /** Meander coefficients times amplitude, metres (one lobe and two lobes). */
  readonly m1: Float64Array;
  readonly m2: Float64Array;
  /** How far from the straight segment it can change the ground, metres. */
  readonly reach: Float64Array;
  readonly flags: Uint8Array;
  /** Bucket grid (CSR): segments that can reach lattice cell k are `items[start[k] .. start[k+1])`. */
  readonly bucketStart: Int32Array;
  readonly bucketItems: Int32Array;
  /** Optional halo padding in cells around `[0..nx-1] x [0..ny-1]` in the CSR bucket grid (0 or omitted for provinces, 1 for fine blocks). */
  readonly bucketPad?: number;
  /** Lake index per cell (0xffff none), lake cells only. */
  readonly lakeIndex: Uint16Array;
  readonly lakeLevel: Float64Array;
  readonly lakeDepth: Float64Array;
  readonly lakeDry: Uint8Array;
  /** Per cell: the 2x2 lakeness stencil starting here touches a lake cell. */
  readonly lakeNear: Uint8Array;
  /** Per cell: flow direction code 0..7 for gullies, or 255 for none (sea, lake, outside). */
  readonly gullyDir: Uint8Array;
}

/** Same layout as `DOWN_DI`/`DOWN_DJ` in tree.ts. */
const DI = [1, 1, 0, -1, -1, -1, 0, 1] as const;
const DJ = [0, 1, 1, 1, 0, -1, -1, -1] as const;

function outflowGullyDirection(
  ctx: RingContext,
  net: WaterNetwork,
  out: { readonly sM: number; readonly uM: number },
  c: number,
): number {
  const paX = ((c % net.nx) + 0.5) * net.cellM;
  const paY = (Math.floor(c / net.nx) + 0.5) * net.cellM;
  const C = ctx.spec.circumferenceM;
  let dx = out.sM - net.originS - paX;
  dx -= Math.round(dx / C) * C;
  const dy = out.uM - net.originU - paY;
  let best = 0;
  let bestDot = Number.NEGATIVE_INFINITY;
  for (let k = 0; k < 8; k++) {
    const dot = (dx * (DI[k] as number) + dy * (DJ[k] as number)) / (k & 1 ? Math.SQRT2 : 1);
    if (dot > bestDot) {
      bestDot = dot;
      best = k;
    }
  }
  return best;
}

function valleyRadius(halfW: number, cellM: number): number {
  const r = halfW + VALLEY_BASE_M + VALLEY_PER_WIDTH * 2 * halfW;
  const cap = VALLEY_MAX_CELL_SHARE * cellM;
  return Math.min(r, cap);
}

/** Plateau beside the channel before the levee falls away, metres. */
export function bankPlateauM(halfW: number): number {
  return Number.isFinite(halfW) ? Math.max(halfW * 0.5, 1) : 1;
}

// Reusable growable SoA scratch for `prepareProvince` (copied to exact-length arrays on return).
let segCap = 1024;
let segAx = new Float64Array(segCap);
let segAy = new Float64Array(segCap);
let segBx = new Float64Array(segCap);
let segBy = new Float64Array(segCap);
let segSa = new Float64Array(segCap);
let segSb = new Float64Array(segCap);
let segHa = new Float64Array(segCap);
let segHb = new Float64Array(segCap);
let segDa = new Float64Array(segCap);
let segDb = new Float64Array(segCap);
let segVa = new Float64Array(segCap);
let segVb = new Float64Array(segCap);
let segValley = new Float64Array(segCap);
let segM1 = new Float64Array(segCap);
let segM2 = new Float64Array(segCap);
let segReach = new Float64Array(segCap);
let segFlags = new Uint8Array(segCap);

function growSegScratch(): void {
  const nextCap = segCap * 2;
  const growF64 = (src: Float64Array) => {
    const dst = new Float64Array(nextCap);
    dst.set(src);
    return dst;
  };
  segAx = growF64(segAx);
  segAy = growF64(segAy);
  segBx = growF64(segBx);
  segBy = growF64(segBy);
  segSa = growF64(segSa);
  segSb = growF64(segSb);
  segHa = growF64(segHa);
  segHb = growF64(segHb);
  segDa = growF64(segDa);
  segDb = growF64(segDb);
  segVa = growF64(segVa);
  segVb = growF64(segVb);
  segValley = growF64(segValley);
  segM1 = growF64(segM1);
  segM2 = growF64(segM2);
  segReach = growF64(segReach);
  const nextFlags = new Uint8Array(nextCap);
  nextFlags.set(segFlags);
  segFlags = nextFlags;
  segCap = nextCap;
}

/** Build the carve data of one province from its network. Pure. */
export function prepareProvince(ctx: RingContext, net: WaterNetwork): ProvinceCarve {
  if (
    !ctx ||
    typeof ctx !== 'object' ||
    !ctx.spec ||
    !Number.isFinite(ctx.spec.circumferenceM) ||
    ctx.spec.circumferenceM <= 0
  ) {
    throw new RangeError('prepareProvince: invalid or degenerate RingContext');
  }
  if (
    !net ||
    typeof net !== 'object' ||
    !Number.isInteger(net.nx) ||
    !Number.isInteger(net.ny) ||
    net.nx <= 0 ||
    net.ny <= 0 ||
    !Number.isSafeInteger(net.nx * net.ny) ||
    !Number.isFinite(net.cellM) ||
    net.cellM <= 0
  ) {
    throw new RangeError('prepareProvince: invalid or degenerate WaterNetwork');
  }
  const { nx, ny, cellM } = net;
  const n = nx * ny;
  const seed = ringWaterGraph(ctx).netSeed ^ 0x6361_7276; // 'carv'
  const wasmRt: CarveWasmRuntime | null =
    n <= CARVE_WASM_MAX_N && n + net.crossings.length <= CARVE_WASM_MAX_SEGS
      ? getWaterCarveWasmRuntime()
      : null;

  let mainUp: Int32Array;
  let L: Float64Array;
  let activeCount = 0;

  if (wasmRt) {
    wasmRt.netDown.set(net.down.subarray(0, n));
    wasmRt.netDischarge.set(net.dischargeM3s.subarray(0, n));
    wasmRt.levelL.set(net.levelM.subarray(0, n));
    for (const x of net.crossings) {
      if (x.cell < 0 || x.cell >= n) continue;
      const h = Math.fround(x.heightM);
      if (h < (wasmRt.levelL[x.cell] as number)) wasmRt.levelL[x.cell] = h;
    }
    wasmRt.exports.prepTopoAndMainUp(n, nx);
    wasmRt.netFlags.set(net.flags.subarray(0, n));
    wasmRt.lakeIndex.set(net.lakeIndex.subarray(0, n));
    activeCount = wasmRt.exports.prepareCellMasksAndActive(n);
    mainUp = wasmRt.mainUp;
    L = wasmRt.levelL;
  } else {
    // The upstream cell carrying the most water into each cell: its segment narrows or
    // widens into the downstream cell's channel; other tributaries keep their own width.
    mainUp = new Int32Array(n).fill(-1);
    for (let c = 0; c < n; c++) {
      const d = downIndex(net, c);
      if (d < 0) continue;
      const m = mainUp[d] as number;
      if (
        m < 0 ||
        (net.dischargeM3s[c] as number) > (net.dischargeM3s[m] as number) ||
        ((net.dischargeM3s[c] as number) === (net.dischargeM3s[m] as number) && c < m)
      ) {
        mainUp[d] = c;
      }
    }

    // Water surface at each cell centre: the network's level, never above anything upstream.
    // (Levels are stored as float32 and crossing heights as float64, so a capped cell can round
    // a hair above the crossing that feeds it; this takes the hair off.)
    L = Float64Array.from(net.levelM);
    for (const x of net.crossings) {
      if (x.cell < 0 || x.cell >= n) continue;
      const h = Math.fround(x.heightM);
      if (h < (L[x.cell] as number)) L[x.cell] = h;
    }
    const indeg = new Int32Array(n);
    for (let c = 0; c < n; c++) {
      const d = downIndex(net, c);
      if (d >= 0) indeg[d] = (indeg[d] as number) + 1;
    }
    const queue: number[] = [];
    for (let c = 0; c < n; c++) if (indeg[c] === 0) queue.push(c);
    for (let q = 0; q < queue.length; q++) {
      const c = queue[q] as number;
      const d = downIndex(net, c);
      if (d < 0) continue;
      if ((L[c] as number) < (L[d] as number)) L[d] = L[c] as number;
      indeg[d] = (indeg[d] as number) - 1;
      if (indeg[d] === 0) queue.push(d);
    }
  }

  let count = 0;
  let paX = 0;
  let paY = 0;
  let pbX = 0;
  let pbY = 0;
  const push = (
    ax0: number,
    ay0: number,
    bx0: number,
    by0: number,
    sa0: number,
    sb0: number,
    wa: number,
    wb: number,
    da0: number,
    db0: number,
    va0: number,
    vb0: number,
    sFlags: number,
    salt: number,
  ): void => {
    if (count === segCap) growSegScratch();
    const idx = count++;
    if (wasmRt) {
      wasmRt.segAx[idx] = ax0;
      wasmRt.segAy[idx] = ay0;
      wasmRt.segBx[idx] = bx0;
      wasmRt.segBy[idx] = by0;
      wasmRt.segWa[idx] = wa;
      wasmRt.segWb[idx] = wb;
      wasmRt.segSalt[idx] = salt;
      segSa[idx] = sa0;
      segSb[idx] = Math.min(sb0, sa0);
      segDa[idx] = da0;
      segDb[idx] = db0;
      segVa[idx] = va0;
      segVb[idx] = vb0;
      segFlags[idx] = sFlags;
      return;
    }
    const halfMax = Math.max(wa, wb) * 0.5;
    const len = Math.sqrt((bx0 - ax0) * (bx0 - ax0) + (by0 - ay0) * (by0 - ay0));
    const amp = MEANDER_SHARE * len;
    const h = hash2(seed, salt, net.provinceId);
    const m10 = (toUnit(h) * 2 - 1) * amp;
    const m20 = (toUnit(hash2(seed ^ 0x9e37_79b9, salt, net.provinceId)) * 2 - 1) * amp;
    const valley0 = valleyRadius(halfMax, cellM);
    const levee = halfMax + bankPlateauM(halfMax) + LEVEE_REACH_M;
    const reach0 = Math.max(valley0, levee) + Math.abs(m10) + Math.abs(m20);
    segAx[idx] = ax0;
    segAy[idx] = ay0;
    segBx[idx] = bx0;
    segBy[idx] = by0;
    segSa[idx] = sa0;
    segSb[idx] = Math.min(sb0, sa0);
    segHa[idx] = wa * 0.5;
    segHb[idx] = wb * 0.5;
    segDa[idx] = da0;
    segDb[idx] = db0;
    segVa[idx] = va0;
    segVb[idx] = vb0;
    segValley[idx] = valley0;
    segM1[idx] = m10;
    segM2[idx] = m20;
    segReach[idx] = reach0;
    segFlags[idx] = sFlags;
  };

  const outCrossing = net.crossings.find((x) => x.dir === 1);
  const activeCells = wasmRt ? wasmRt.activeCells : null;
  const cellIterLen = activeCells ? activeCount : n;
  for (let ci = 0; ci < cellIterLen; ci++) {
    const c = activeCells ? (activeCells[ci] as number) : ci;
    const f = net.flags[c] as number;
    if ((f & CELL_IN) === 0) continue;
    const code = net.down[c] as number;
    if ((f & (CELL_RIVER | CELL_STREAM)) !== 0) {
      paX = ((c % nx) + 0.5) * cellM;
      paY = (Math.floor(c / nx) + 0.5) * cellM;
      const w = net.widthM[c] as number;
      const dep = net.depthM[c] as number;
      const v = net.speedMps[c] as number;
      const lv = L[c] as number;
      const sFlags =
        ((f & CELL_RIVER) !== 0 ? SEG_RIVER : SEG_STREAM) |
        ((f & CELL_EPHEMERAL) !== 0 ? SEG_DRY : 0);
      if (code === DOWN_OUTFLOW) {
        const out = outCrossing;
        if (!out) continue;
        const C = ctx.spec.circumferenceM;
        let bx = out.sM - net.originS;
        bx -= Math.round((bx - paX) / C) * C;
        const shape = channelShape(out.dischargeM3s);
        push(
          paX,
          paY,
          bx,
          out.uM - net.originU,
          lv,
          Math.fround(out.heightM),
          w,
          shape.widthM,
          dep,
          shape.depthM,
          v,
          shape.speedMps,
          sFlags,
          c,
        );
        continue;
      }
      const d = downIndex(net, c);
      if (d < 0) continue;
      pbX = ((d % nx) + 0.5) * cellM;
      pbY = (Math.floor(d / nx) + 0.5) * cellM;
      const fd = net.flags[d] as number;
      const into = (fd & (CELL_SEA | CELL_LAKE)) !== 0;
      const main = !into && mainUp[d] === c && (fd & (CELL_RIVER | CELL_STREAM)) !== 0;
      push(
        paX,
        paY,
        pbX,
        pbY,
        lv,
        L[d] as number,
        w,
        main ? (net.widthM[d] as number) : w,
        dep,
        main ? (net.depthM[d] as number) : dep,
        v,
        main ? (net.speedMps[d] as number) : v,
        sFlags | (into ? SEG_FADE_OUT : 0),
        c,
      );
    } else if ((f & CELL_LAKE) !== 0) {
      // A lake's outlet: the channel from the lake out to the first river cell.
      const d = downIndex(net, c);
      if (d < 0) continue;
      const fd = net.flags[d] as number;
      if ((fd & (CELL_LAKE | CELL_SEA)) !== 0 || (fd & (CELL_RIVER | CELL_STREAM)) === 0) continue;
      paX = ((c % nx) + 0.5) * cellM;
      paY = (Math.floor(c / nx) + 0.5) * cellM;
      pbX = ((d % nx) + 0.5) * cellM;
      pbY = (Math.floor(d / nx) + 0.5) * cellM;
      const lake = net.lakes[net.lakeIndex[c] as number];
      const top = lake ? lake.levelM : (net.levelM[c] as number);
      const w = net.widthM[d] as number;
      const dep = net.depthM[d] as number;
      const v = net.speedMps[d] as number;
      const dFlags =
        ((fd & CELL_RIVER) !== 0 ? SEG_RIVER : SEG_STREAM) |
        ((fd & CELL_EPHEMERAL) !== 0 ? SEG_DRY : 0);
      push(paX, paY, pbX, pbY, top, L[d] as number, w, w, dep, dep, v, v, dFlags | SEG_FADE_IN, c);
    }
  }
  // Rivers arriving over the border start at the crossing, at its height.
  for (const x of net.crossings) {
    if (x.dir !== 0 || x.cell < 0 || x.cell >= n) continue;
    const fc = net.flags[x.cell] as number;
    if ((fc & (CELL_RIVER | CELL_STREAM)) === 0) continue;
    pbX = ((x.cell % nx) + 0.5) * cellM;
    pbY = (Math.floor(x.cell / nx) + 0.5) * cellM;
    const C = ctx.spec.circumferenceM;
    let ax = x.sM - net.originS;
    ax -= Math.round((ax - pbX) / C) * C;
    const shape = channelShape(x.dischargeM3s);
    const inFlags =
      ((fc & CELL_RIVER) !== 0 ? SEG_RIVER : SEG_STREAM) | (x.ephemeral ? SEG_DRY : 0);
    push(
      ax,
      x.uM - net.originU,
      pbX,
      pbY,
      Math.fround(x.heightM),
      L[x.cell] as number,
      shape.widthM,
      net.widthM[x.cell] as number,
      shape.depthM,
      net.depthM[x.cell] as number,
      shape.speedMps,
      net.speedMps[x.cell] as number,
      inFlags,
      n + x.cell,
    );
  }

  let ax: Float64Array;
  let ay: Float64Array;
  let bx: Float64Array;
  let by: Float64Array;
  let ha: Float64Array;
  let hb: Float64Array;
  let valley: Float64Array;
  let m1: Float64Array;
  let m2: Float64Array;
  let reach: Float64Array;
  const flags = segFlags.slice(0, count);

  let bucketStart: Int32Array;
  let bucketItems: Int32Array;
  let lakeIndex: Uint16Array;
  let lakeNear: Uint8Array;
  let gullyDir: Uint8Array;

  if (wasmRt) {
    wasmRt.exports.finalizeSegmentProps(count, seed, net.provinceId, cellM);
    const totalItems = wasmRt.exports.buildBucketsPhase1(count, nx, ny, 1 / cellM);
    if (!ensureBucketItemsCapacity(wasmRt, totalItems)) {
      throw new Error('Failed to expand water-carve Wasm memory for CSR buckets');
    }
    wasmRt.exports.buildBucketsPhase2(count, nx, ny, 1 / cellM);
    wasmRt.exports.buildLakeNear(nx, ny);

    ax = wasmRt.segAx.slice(0, count);
    ay = wasmRt.segAy.slice(0, count);
    bx = wasmRt.segBx.slice(0, count);
    by = wasmRt.segBy.slice(0, count);
    ha = wasmRt.segHa.slice(0, count);
    hb = wasmRt.segHb.slice(0, count);
    valley = wasmRt.segValley.slice(0, count);
    m1 = wasmRt.segM1.slice(0, count);
    m2 = wasmRt.segM2.slice(0, count);
    reach = wasmRt.segReach.slice(0, count);
    bucketStart = wasmRt.bucketStart.slice(0, n + 1);
    bucketItems = wasmRt.bucketItems.slice(0, totalItems);
    lakeIndex = wasmRt.lakeIndex.slice(0, n);
    lakeNear = wasmRt.lakeNear.slice(0, n);
    gullyDir = wasmRt.gullyDir.slice(0, n);
    if (outCrossing) {
      const outflowCount = wasmRt.outflowMeta[0] as number;
      if (outflowCount <= CARVE_WASM_MAX_OUTFLOW_CELLS) {
        for (let oi = 0; oi < outflowCount; oi++) {
          const c = wasmRt.outflowMeta[oi + 1] as number;
          gullyDir[c] = outflowGullyDirection(ctx, net, outCrossing, c);
        }
      } else {
        for (let c = 0; c < n; c++) {
          const f = net.flags[c] as number;
          if ((f & CELL_IN) === 0 || (f & (CELL_SEA | CELL_LAKE)) !== 0) continue;
          if (net.down[c] === DOWN_OUTFLOW) {
            gullyDir[c] = outflowGullyDirection(ctx, net, outCrossing, c);
          }
        }
      }
    }
  } else {
    ax = segAx.slice(0, count);
    ay = segAy.slice(0, count);
    bx = segBx.slice(0, count);
    by = segBy.slice(0, count);
    ha = segHa.slice(0, count);
    hb = segHb.slice(0, count);
    valley = segValley.slice(0, count);
    m1 = segM1.slice(0, count);
    m2 = segM2.slice(0, count);
    reach = segReach.slice(0, count);

    // Buckets: every cell a segment's reach-expanded box overlaps.
    bucketStart = new Int32Array(n + 1);
    const invCellM = 1 / cellM;
    for (let i = 0; i < count; i++) {
      const r = reach[i] as number;
      const axI = ax[i] as number;
      const bxI = bx[i] as number;
      const ayI = ay[i] as number;
      const byI = by[i] as number;
      const x0 = Math.max(0, Math.floor((Math.min(axI, bxI) - r) * invCellM));
      const x1 = Math.min(nx - 1, Math.floor((Math.max(axI, bxI) + r) * invCellM));
      const y0 = Math.max(0, Math.floor((Math.min(ayI, byI) - r) * invCellM));
      const y1 = Math.min(ny - 1, Math.floor((Math.max(ayI, byI) + r) * invCellM));
      for (let j = y0; j <= y1; j++) {
        const rowOff = j * nx + 1;
        for (let k = x0; k <= x1; k++) {
          bucketStart[rowOff + k] = (bucketStart[rowOff + k] as number) + 1;
        }
      }
    }
    for (let k = 0; k < n; k++) {
      bucketStart[k + 1] = (bucketStart[k + 1] as number) + (bucketStart[k] as number);
    }
    const fill = bucketStart.slice();
    bucketItems = new Int32Array(bucketStart[n] as number);
    for (let i = 0; i < count; i++) {
      const r = reach[i] as number;
      const axI = ax[i] as number;
      const bxI = bx[i] as number;
      const ayI = ay[i] as number;
      const byI = by[i] as number;
      const x0 = Math.max(0, Math.floor((Math.min(axI, bxI) - r) * invCellM));
      const x1 = Math.min(nx - 1, Math.floor((Math.max(axI, bxI) + r) * invCellM));
      const y0 = Math.max(0, Math.floor((Math.min(ayI, byI) - r) * invCellM));
      const y1 = Math.min(ny - 1, Math.floor((Math.max(ayI, byI) + r) * invCellM));
      for (let j = y0; j <= y1; j++) {
        const rowOff = j * nx;
        for (let k = x0; k <= x1; k++) {
          const cell = rowOff + k;
          bucketItems[fill[cell] as number] = i;
          fill[cell] = (fill[cell] as number) + 1;
        }
      }
    }

    lakeIndex = new Uint16Array(n).fill(0xffff);
    for (let c = 0; c < n; c++) {
      if (((net.flags[c] as number) & CELL_LAKE) !== 0) lakeIndex[c] = net.lakeIndex[c] as number;
    }

    // lakeNear[c]: the stencil with lower-left corner cell c (c, c+1, c+nx, c+nx+1) has a lake cell.
    lakeNear = new Uint8Array(n);
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        let any = false;
        for (let dj = 0; dj <= 1 && !any; dj++)
          for (let di = 0; di <= 1; di++) {
            const ii = i + di;
            const jj = j + dj;
            if (ii < nx && jj < ny && lakeIndex[jj * nx + ii] !== 0xffff) {
              any = true;
              break;
            }
          }
        lakeNear[j * nx + i] = any ? 1 : 0;
      }
    }

    // Gullies follow each land cell's flow direction.
    gullyDir = new Uint8Array(n).fill(255);
    for (let c = 0; c < n; c++) {
      const f = net.flags[c] as number;
      if ((f & CELL_IN) === 0 || (f & (CELL_SEA | CELL_LAKE)) !== 0) continue;
      const code = net.down[c] as number;
      if (code < 8) gullyDir[c] = code;
      else if (code === DOWN_OUTFLOW && outCrossing) {
        gullyDir[c] = outflowGullyDirection(ctx, net, outCrossing, c);
      }
    }
  }
  const nl = net.lakes.length;
  const lakeLevel = new Float64Array(nl);
  const lakeDepth = new Float64Array(nl);
  const lakeDry = new Uint8Array(nl);
  for (let k = 0; k < nl; k++) {
    const l = net.lakes[k];
    if (!l) continue;
    lakeLevel[k] = l.levelM;
    lakeDepth[k] = Math.min(LAKE_MAX_CARVE_M, Math.max(LAKE_MIN_CARVE_M, l.maxDepthM));
    lakeDry[k] = (l.flags & LAKE_EPHEMERAL) !== 0 ? 1 : 0;
  }

  return {
    provinceId: net.provinceId,
    originS: net.originS,
    originU: net.originU,
    cellM,
    nx,
    ny,
    spanS: nx * cellM,
    count,
    ax,
    ay,
    bx,
    by,
    sa: segSa.slice(0, count),
    sb: segSb.slice(0, count),
    ha,
    hb,
    da: segDa.slice(0, count),
    db: segDb.slice(0, count),
    va: segVa.slice(0, count),
    vb: segVb.slice(0, count),
    valley,
    m1,
    m2,
    reach,
    flags,
    bucketStart,
    bucketItems,
    lakeIndex,
    lakeLevel,
    lakeDepth,
    lakeDry,
    lakeNear,
    gullyDir,
  };
}

// ---- cache -------------------------------------------------------------------------------

const MAX_PREPARED = 192;
const prepared = new WeakMap<RingContext, Map<number, ProvinceCarve>>();

/**
 * The carve data of a province, built on first use and kept (most recently used last).
 * Building grows the province's network from the uncarved ground, so it never recurses.
 */
export function provinceCarve(ctx: RingContext, provinceId: number): ProvinceCarve {
  if (!ctx || typeof ctx !== 'object') {
    throw new RangeError('provinceCarve: invalid RingContext');
  }
  if (!Number.isSafeInteger(provinceId)) {
    throw new RangeError(`provinceCarve: invalid provinceId ${provinceId}`);
  }
  let m = prepared.get(ctx);
  if (!m) {
    m = new Map();
    prepared.set(ctx, m);
  }
  const hit = m.get(provinceId);
  if (hit) {
    m.delete(provinceId);
    m.set(provinceId, hit);
    return hit;
  }
  const p = prepareProvince(ctx, generateWaterNetworkForCarve(ctx, provinceId));
  m.set(provinceId, p);
  while (m.size > MAX_PREPARED) {
    const oldest = m.keys().next().value as number;
    m.delete(oldest);
  }
  return p;
}

/** Forget every prepared province (tests). */
export function clearProvinceCarveCache(ctx: RingContext): void {
  if (ctx && typeof ctx === 'object') prepared.delete(ctx);
}

/** How far any province's water can change the ground beyond its own region, metres. */
export function gatherRadiusM(ctx: RingContext): number {
  if (!ctx || typeof ctx !== 'object') {
    throw new RangeError('gatherRadiusM: invalid RingContext');
  }
  return latticeCellM(ctx);
}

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
  latticeCellM,
  type WaterNetwork,
} from '../network/tree.ts';
import {
  buildTsBucketsAndMasks,
  outflowGullyDirection,
  prepareTsTopology,
} from './prepare-ts-fallback.ts';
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

function buildWasmProvinceCarve(
  ctx: RingContext,
  net: WaterNetwork,
  wasmRt: CarveWasmRuntime,
  seed: number,
  count: number,
  outCrossing: WaterNetwork['crossings'][number] | undefined,
): ProvinceCarve {
  const { nx, ny, cellM, originS, originU, provinceId } = net;
  const n = nx * ny;
  const netFlags = net.flags;
  const netDown = net.down;
  const netLakes = net.lakes;

  wasmRt.exports.finalizeSegmentProps(count, seed, provinceId, cellM);
  const totalItems = wasmRt.exports.buildBucketsPhase1(count, nx, ny, 1 / cellM);
  if (!ensureBucketItemsCapacity(wasmRt, totalItems)) {
    throw new Error('Failed to expand water-carve Wasm memory for CSR buckets');
  }
  wasmRt.exports.buildBucketsPhase2(count, nx, ny, 1 / cellM);
  wasmRt.exports.buildLakeNear(nx, ny);

  // Single contiguous ArrayBuffer slab for all 25 typed array fields (replaces 25 allocations with 1).
  const nl = netLakes.length;
  const totalBytes =
    (16 * count + 2 * nl) * 8 + (n + 1 + totalItems) * 4 + n * 2 + count + 2 * n + nl;
  const slab = new ArrayBuffer(totalBytes);
  let off = 0;
  const takeF64 = (src: Float64Array, len: number): Float64Array => {
    const out = new Float64Array(slab, off, len);
    off += len * 8;
    if (len > 0) out.set(src.subarray(0, len));
    return out;
  };
  const ax = takeF64(wasmRt.segAx, count);
  const ay = takeF64(wasmRt.segAy, count);
  const bx = takeF64(wasmRt.segBx, count);
  const by = takeF64(wasmRt.segBy, count);
  const sa = takeF64(segSa, count);
  const sb = takeF64(segSb, count);
  const ha = takeF64(wasmRt.segHa, count);
  const hb = takeF64(wasmRt.segHb, count);
  const da = takeF64(segDa, count);
  const db = takeF64(segDb, count);
  const va = takeF64(segVa, count);
  const vb = takeF64(segVb, count);
  const valley = takeF64(wasmRt.segValley, count);
  const m1 = takeF64(wasmRt.segM1, count);
  const m2 = takeF64(wasmRt.segM2, count);
  const reach = takeF64(wasmRt.segReach, count);
  const lakeLevel = new Float64Array(slab, off, nl);
  off += nl * 8;
  const lakeDepth = new Float64Array(slab, off, nl);
  off += nl * 8;

  const bucketStart = new Int32Array(slab, off, n + 1);
  off += (n + 1) * 4;
  bucketStart.set(wasmRt.bucketStart.subarray(0, n + 1));
  const bucketItems = new Int32Array(slab, off, totalItems);
  off += totalItems * 4;
  if (totalItems > 0) bucketItems.set(wasmRt.bucketItems.subarray(0, totalItems));

  const lakeIndex = new Uint16Array(slab, off, n);
  off += n * 2;
  if (n > 0) lakeIndex.set(wasmRt.lakeIndex.subarray(0, n));

  const flags = new Uint8Array(slab, off, count);
  off += count;
  if (count > 0) flags.set(segFlags.subarray(0, count));
  const lakeNear = new Uint8Array(slab, off, n);
  off += n;
  if (n > 0) lakeNear.set(wasmRt.lakeNear.subarray(0, n));
  const gullyDir = new Uint8Array(slab, off, n);
  off += n;
  if (n > 0) gullyDir.set(wasmRt.gullyDir.subarray(0, n));
  const lakeDry = new Uint8Array(slab, off, nl);

  if (outCrossing) {
    const outflowCount = wasmRt.outflowMeta[0] as number;
    if (outflowCount <= CARVE_WASM_MAX_OUTFLOW_CELLS) {
      for (let oi = 0; oi < outflowCount; oi++) {
        const c = wasmRt.outflowMeta[oi + 1] as number;
        gullyDir[c] = outflowGullyDirection(ctx, net, outCrossing, c);
      }
    } else {
      for (let c = 0; c < n; c++) {
        const f = netFlags[c] as number;
        if ((f & CELL_IN) === 0 || (f & (CELL_SEA | CELL_LAKE)) !== 0) continue;
        if (netDown[c] === DOWN_OUTFLOW) {
          gullyDir[c] = outflowGullyDirection(ctx, net, outCrossing, c);
        }
      }
    }
  }
  for (let k = 0; k < nl; k++) {
    const l = netLakes[k];
    if (!l) continue;
    lakeLevel[k] = l.levelM;
    lakeDepth[k] = Math.min(LAKE_MAX_CARVE_M, Math.max(LAKE_MIN_CARVE_M, l.maxDepthM));
    lakeDry[k] = (l.flags & LAKE_EPHEMERAL) !== 0 ? 1 : 0;
  }

  return {
    provinceId,
    originS,
    originU,
    cellM,
    nx,
    ny,
    spanS: nx * cellM,
    count,
    ax,
    ay,
    bx,
    by,
    sa,
    sb,
    ha,
    hb,
    da,
    db,
    va,
    vb,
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
  const { nx, ny, cellM, originS, originU, provinceId } = net;
  const n = nx * ny;
  const C = ctx.spec.circumferenceM;
  const seed = ringWaterGraph(ctx).netSeed ^ 0x6361_7276; // 'carv'
  const netCrossings = net.crossings;
  const netFlags = net.flags;
  const netDown = net.down;
  const netWidthM = net.widthM;
  const netDepthM = net.depthM;
  const netSpeedMps = net.speedMps;
  const netLakeIndex = net.lakeIndex;
  const netLakes = net.lakes;
  const wasmRt: CarveWasmRuntime | null =
    n <= CARVE_WASM_MAX_N && n + netCrossings.length <= CARVE_WASM_MAX_SEGS
      ? getWaterCarveWasmRuntime()
      : null;

  let mainUp: Int32Array;
  let L: Float64Array;
  let activeCount = 0;
  let outCrossing: WaterNetwork['crossings'][number] | undefined;

  if (wasmRt) {
    wasmRt.netDown.set(netDown.subarray(0, n));
    wasmRt.netDischarge.set(net.dischargeM3s.subarray(0, n));
    wasmRt.levelL.set(net.levelM.subarray(0, n));
    for (let xi = 0; xi < netCrossings.length; xi++) {
      const x = netCrossings[xi];
      if (!x) continue;
      if (x.dir === 1 && !outCrossing) outCrossing = x;
      if (x.cell < 0 || x.cell >= n) continue;
      const h = Math.fround(x.heightM);
      if (h < (wasmRt.levelL[x.cell] as number)) wasmRt.levelL[x.cell] = h;
    }
    wasmRt.exports.prepTopoAndMainUp(n, nx);
    wasmRt.netFlags.set(netFlags.subarray(0, n));
    wasmRt.lakeIndex.set(netLakeIndex.subarray(0, n));
    activeCount = wasmRt.exports.prepareCellMasksAndActive(n);
    mainUp = wasmRt.mainUp;
    L = wasmRt.levelL;
  } else {
    for (let xi = 0; xi < netCrossings.length; xi++) {
      const x = netCrossings[xi];
      if (!x) continue;
      if (x.dir === 1) {
        outCrossing = x;
        break;
      }
    }
    const tsTopo = prepareTsTopology(net, n);
    mainUp = tsTopo.mainUp;
    L = tsTopo.levelL;
  }

  let count = 0;
  let paX = 0;
  let paY = 0;
  let pbX = 0;
  let pbY = 0;
  const wSegAx = wasmRt ? wasmRt.segAx : segAx;
  const wSegAy = wasmRt ? wasmRt.segAy : segAy;
  const wSegBx = wasmRt ? wasmRt.segBx : segBx;
  const wSegBy = wasmRt ? wasmRt.segBy : segBy;
  const wSegWa = wasmRt ? wasmRt.segWa : null;
  const wSegWb = wasmRt ? wasmRt.segWb : null;
  const wSegSalt = wasmRt ? wasmRt.segSalt : null;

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
      wSegAx[idx] = ax0;
      wSegAy[idx] = ay0;
      wSegBx[idx] = bx0;
      wSegBy[idx] = by0;
      (wSegWa as Float64Array)[idx] = wa;
      (wSegWb as Float64Array)[idx] = wb;
      (wSegSalt as Int32Array)[idx] = salt;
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
    const h = hash2(seed, salt, provinceId);
    const m10 = (toUnit(h) * 2 - 1) * amp;
    const m20 = (toUnit(hash2(seed ^ 0x9e37_79b9, salt, provinceId)) * 2 - 1) * amp;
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

  const activeCells = wasmRt ? wasmRt.activeCells : null;
  const cellIterLen = activeCells ? activeCount : n;
  for (let ci = 0; ci < cellIterLen; ci++) {
    const c = activeCells ? (activeCells[ci] as number) : ci;
    const f = netFlags[c] as number;
    if (!activeCells && (f & CELL_IN) === 0) continue;
    const code = netDown[c] as number;
    const pi = c % nx;
    const pj = (c - pi) / nx;
    paX = (pi + 0.5) * cellM;
    paY = (pj + 0.5) * cellM;
    if ((f & (CELL_RIVER | CELL_STREAM)) !== 0) {
      const w = netWidthM[c] as number;
      const dep = netDepthM[c] as number;
      const v = netSpeedMps[c] as number;
      const lv = L[c] as number;
      const sFlags =
        ((f & CELL_RIVER) !== 0 ? SEG_RIVER : SEG_STREAM) |
        ((f & CELL_EPHEMERAL) !== 0 ? SEG_DRY : 0);
      if (code === DOWN_OUTFLOW) {
        if (!outCrossing) continue;
        let bx0 = outCrossing.sM - originS;
        bx0 -= Math.round((bx0 - paX) / C) * C;
        const shape = channelShape(outCrossing.dischargeM3s);
        push(
          paX,
          paY,
          bx0,
          outCrossing.uM - originU,
          lv,
          Math.fround(outCrossing.heightM),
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
      if (code >= 8) continue;
      const di = pi + (DI[code] as number);
      const dj = pj + (DJ[code] as number);
      const d = dj * nx + di;
      if (d < 0) continue;
      if (di >= 0 && di < nx) {
        pbX = (di + 0.5) * cellM;
        pbY = (dj + 0.5) * cellM;
      } else {
        const dpi = d % nx;
        pbX = (dpi + 0.5) * cellM;
        pbY = ((d - dpi) / nx + 0.5) * cellM;
      }
      const fd = netFlags[d] as number;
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
        main ? (netWidthM[d] as number) : w,
        dep,
        main ? (netDepthM[d] as number) : dep,
        v,
        main ? (netSpeedMps[d] as number) : v,
        sFlags | (into ? SEG_FADE_OUT : 0),
        c,
      );
    } else if ((f & CELL_LAKE) !== 0) {
      if (code >= 8) continue;
      const di = pi + (DI[code] as number);
      const dj = pj + (DJ[code] as number);
      const d = dj * nx + di;
      if (d < 0) continue;
      const fd = netFlags[d] as number;
      if ((fd & (CELL_LAKE | CELL_SEA)) !== 0 || (fd & (CELL_RIVER | CELL_STREAM)) === 0) continue;
      if (di >= 0 && di < nx) {
        pbX = (di + 0.5) * cellM;
        pbY = (dj + 0.5) * cellM;
      } else {
        const dpi = d % nx;
        pbX = (dpi + 0.5) * cellM;
        pbY = ((d - dpi) / nx + 0.5) * cellM;
      }
      const lake = netLakes[netLakeIndex[c] as number];
      const top = lake ? lake.levelM : (net.levelM[c] as number);
      const w = netWidthM[d] as number;
      const dep = netDepthM[d] as number;
      const v = netSpeedMps[d] as number;
      const dFlags =
        ((fd & CELL_RIVER) !== 0 ? SEG_RIVER : SEG_STREAM) |
        ((fd & CELL_EPHEMERAL) !== 0 ? SEG_DRY : 0);
      push(paX, paY, pbX, pbY, top, L[d] as number, w, w, dep, dep, v, v, dFlags | SEG_FADE_IN, c);
    }
  }
  // Rivers arriving over the border start at the crossing, at its height.
  for (let xi = 0; xi < netCrossings.length; xi++) {
    const x = netCrossings[xi];
    if (x?.dir !== 0 || x.cell < 0 || x.cell >= n) continue;
    const fc = netFlags[x.cell] as number;
    if ((fc & (CELL_RIVER | CELL_STREAM)) === 0) continue;
    const xpi = x.cell % nx;
    pbX = (xpi + 0.5) * cellM;
    pbY = ((x.cell - xpi) / nx + 0.5) * cellM;
    let ax0 = x.sM - originS;
    ax0 -= Math.round((ax0 - pbX) / C) * C;
    const shape = channelShape(x.dischargeM3s);
    const inFlags =
      ((fc & CELL_RIVER) !== 0 ? SEG_RIVER : SEG_STREAM) | (x.ephemeral ? SEG_DRY : 0);
    push(
      ax0,
      x.uM - originU,
      pbX,
      pbY,
      Math.fround(x.heightM),
      L[x.cell] as number,
      shape.widthM,
      netWidthM[x.cell] as number,
      shape.depthM,
      netDepthM[x.cell] as number,
      shape.speedMps,
      netSpeedMps[x.cell] as number,
      inFlags,
      n + x.cell,
    );
  }

  if (wasmRt) {
    return buildWasmProvinceCarve(ctx, net, wasmRt, seed, count, outCrossing);
  }

  const ax = segAx.slice(0, count);
  const ay = segAy.slice(0, count);
  const bx = segBx.slice(0, count);
  const by = segBy.slice(0, count);
  const reach = segReach.slice(0, count);
  const ts = buildTsBucketsAndMasks(ctx, net, n, count, ax, ay, bx, by, reach, outCrossing);
  const nl = netLakes.length;
  const lakeLevel = new Float64Array(nl);
  const lakeDepth = new Float64Array(nl);
  const lakeDry = new Uint8Array(nl);
  for (let k = 0; k < nl; k++) {
    const l = netLakes[k];
    if (!l) continue;
    lakeLevel[k] = l.levelM;
    lakeDepth[k] = Math.min(LAKE_MAX_CARVE_M, Math.max(LAKE_MIN_CARVE_M, l.maxDepthM));
    lakeDry[k] = (l.flags & LAKE_EPHEMERAL) !== 0 ? 1 : 0;
  }

  return {
    provinceId,
    originS,
    originU,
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
    ha: segHa.slice(0, count),
    hb: segHb.slice(0, count),
    da: segDa.slice(0, count),
    db: segDb.slice(0, count),
    va: segVa.slice(0, count),
    vb: segVb.slice(0, count),
    valley: segValley.slice(0, count),
    m1: segM1.slice(0, count),
    m2: segM2.slice(0, count),
    reach,
    flags: segFlags.slice(0, count),
    bucketStart: ts.bucketStart,
    bucketItems: ts.bucketItems,
    lakeIndex: ts.lakeIndex,
    lakeLevel,
    lakeDepth,
    lakeDry,
    lakeNear: ts.lakeNear,
    gullyDir: ts.gullyDir,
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

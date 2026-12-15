// Convert leaf nested sub-lattices into `ProvinceCarve` blocks for carving and `waterAt`
// on orbital, tuned and great rings (design 35, issue #340).
//
// Produces the exact same `ProvinceCarve` structure-of-arrays (segments, CSR buckets, lake
// fields, gully directions) as `carve/prepare.ts`, so `carveInSet` carves 1–2 km fine rivers
// and lakes with identical valley, bank, meander and shoreline math.
import { floorMod } from '@arcward/core';
import { clamp, dhypot, dsqrt } from '@arcward/detmath';
import { hash2, toUnit } from '@arcward/rng';
import type { RingContext } from '../../context/ring-context.ts';
import {
  bankPlateauM,
  LEVEE_REACH_M,
  MEANDER_SHARE,
  type ProvinceCarve,
  SEG_DRY,
  SEG_FADE_IN,
  SEG_FADE_OUT,
  SEG_RIVER,
  SEG_STREAM,
} from '../carve/prepare.ts';
import { LAKE_EPHEMERAL } from '../network/lakes.ts';
import { ringWaterGraph } from '../network/province.ts';
import {
  CELL_EPHEMERAL,
  CELL_IN,
  CELL_LAKE,
  CELL_RIVER,
  CELL_SEA,
  CELL_STREAM,
  channelShape,
  DOWN_DI,
  DOWN_DJ,
  DOWN_OUTFLOW,
  downIndex,
  latticeCellM,
} from '../network/tree.ts';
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
import { buildCarveBucketsAndLakeNearWasm } from './wasm/index.ts';

const VALLEY_BASE_M = 40;
const VALLEY_PER_WIDTH = 6;
const VALLEY_MAX_CELL_SHARE = 0.45;
const LAKE_MAX_CARVE_M = 150;
const LAKE_MIN_CARVE_M = 3;
/** Halo padding (cells) around each leaf block's CSR bucket grid so edge/diagonal segments are never clipped. */
const FINE_BUCKET_PAD = 1;
/** Maximum overhang (share of a fine cell) for exterior province-border crossing endpoints so reach stays inside the 1-cell halo. */
const BORDER_OVERHANG_SHARE = 0.25;

const EMPTY_F64 = new Float64Array(0);
const EMPTY_U8 = new Uint8Array(0);
const EMPTY_I32 = new Int32Array(0);

function valleyRadius(halfW: number, cellM: number): number {
  if (!Number.isFinite(halfW) || halfW < 0 || !Number.isFinite(cellM) || cellM <= 0) return 0;
  const r = halfW + VALLEY_BASE_M + VALLEY_PER_WIDTH * 2 * halfW;
  const cap = VALLEY_MAX_CELL_SHARE * cellM;
  return Math.min(r, cap);
}

/**
 * Ray-clamp an exterior crossing endpoint `(qx, qy)` from interior cell centre `(px, py)`
 * onto `[-margin, spanS + margin] x [-margin, spanU + margin]` so coarse Voronoi offsets
 * never create multi-cell overhangs or meanders outside the 1-cell bucket halo.
 */
function clampCrossingEndpoint(
  px: number,
  py: number,
  qx: number,
  qy: number,
  spanS: number,
  spanU: number,
  margin: number,
  out: [number, number],
): void {
  if (
    !Number.isFinite(px) ||
    !Number.isFinite(py) ||
    !Number.isFinite(qx) ||
    !Number.isFinite(qy) ||
    !Number.isFinite(spanS) ||
    !Number.isFinite(spanU) ||
    !Number.isFinite(margin)
  ) {
    out[0] = Number.isFinite(px) ? px : 0;
    out[1] = Number.isFinite(py) ? py : 0;
    return;
  }
  const minX = -margin;
  const maxX = spanS + margin;
  const minY = -margin;
  const maxY = spanU + margin;
  if (qx >= minX && qx <= maxX && qy >= minY && qy <= maxY) {
    out[0] = qx;
    out[1] = qy;
    return;
  }
  const dx = qx - px;
  const dy = qy - py;
  let t = 1;
  if (dx < 0 && qx < minX) t = Math.min(t, (minX - px) / dx);
  else if (dx > 0 && qx > maxX) t = Math.min(t, (maxX - px) / dx);
  if (dy < 0 && qy < minY) t = Math.min(t, (minY - py) / dy);
  else if (dy > 0 && qy > maxY) t = Math.min(t, (maxY - py) / dy);
  t = Number.isFinite(t) ? clamp(t, 0, 1) : 0;
  out[0] = px + dx * t;
  out[1] = py + dy * t;
}

/** Build a `ProvinceCarve` block from one leaf `SubLattice`. Pure and deterministic. */
/** Build fine `ProvinceCarve` channels, halo buckets, and lakes from `sub` using WASM with TS fallback. */
export function prepareSubLattice(ctx: RingContext, sub: SubLattice): ProvinceCarve {
  return prepareSubLatticeImpl(ctx, sub, true);
}

/** Pure-TypeScript reference implementation for `prepareSubLattice` (`workerd` fallback & tests). */
export function prepareSubLatticeTs(ctx: RingContext, sub: SubLattice): ProvinceCarve {
  return prepareSubLatticeImpl(ctx, sub, false);
}

function prepareSubLatticeImpl(ctx: RingContext, sub: SubLattice, useWasm: boolean): ProvinceCarve {
  if (
    !ctx ||
    typeof ctx !== 'object' ||
    !ctx.spec ||
    typeof ctx.spec !== 'object' ||
    !Number.isFinite(ctx.spec.circumferenceM) ||
    ctx.spec.circumferenceM <= 0
  ) {
    throw new RangeError('prepareSubLattice: invalid RingContext');
  }
  if (
    !sub ||
    typeof sub !== 'object' ||
    !Number.isInteger(sub.nx) ||
    sub.nx <= 0 ||
    !Number.isInteger(sub.ny) ||
    sub.ny <= 0 ||
    !Number.isFinite(sub.cellM) ||
    sub.cellM <= 0 ||
    !Array.isArray(sub.crossings) ||
    !Array.isArray(sub.lakes)
  ) {
    throw new RangeError('prepareSubLattice: invalid SubLattice');
  }
  const { nx, ny, cellM } = sub;
  const n = nx * ny;
  if (
    !Number.isSafeInteger(n) ||
    !sub.flags ||
    sub.flags.length < n ||
    !sub.down ||
    sub.down.length < n ||
    !sub.levelM ||
    sub.levelM.length < n ||
    !sub.dischargeM3s ||
    sub.dischargeM3s.length < n ||
    !sub.widthM ||
    sub.widthM.length < n ||
    !sub.depthM ||
    sub.depthM.length < n ||
    !sub.speedMps ||
    sub.speedMps.length < n ||
    !sub.lakeIndex ||
    sub.lakeIndex.length < n
  ) {
    throw new RangeError('prepareSubLattice: SubLattice buffers shorter than nx * ny');
  }
  const blockSalt = hash2(
    ringWaterGraph(ctx).netSeed ^ 0x6669_6e65,
    Math.floor(sub.originS / cellM) | 0,
    Math.floor(sub.originU / cellM) | 0,
  );
  const seed = blockSalt ^ 0x6361_7276;
  const centre = (idx: number, out: [number, number]): void => {
    out[0] = ((idx % nx) + 0.5) * cellM;
    out[1] = (Math.floor(idx / nx) + 0.5) * cellM;
  };

  // Main upstream tributary into each cell: blends width/depth/speed smoothly into downstream.
  const mainUp = new Int32Array(n).fill(-1);
  for (let c = 0; c < n; c++) {
    const d = downIndex(sub, c);
    if (d < 0) continue;
    const m = mainUp[d] as number;
    if (
      m < 0 ||
      (sub.dischargeM3s[c] as number) > (sub.dischargeM3s[m] as number) ||
      ((sub.dischargeM3s[c] as number) === (sub.dischargeM3s[m] as number) && c < m)
    ) {
      mainUp[d] = c;
    }
  }

  // Monotonic surface heights at sub-cell centres (float64 copy capped at inflows).
  const L = Float64Array.from(sub.levelM.subarray(0, n));
  for (const x of sub.crossings) {
    if (
      !x ||
      !Number.isInteger(x.cell) ||
      x.cell < 0 ||
      x.cell >= n ||
      !Number.isFinite(x.heightM)
    ) {
      continue;
    }
    const h = Math.fround(x.heightM);
    if (h < (L[x.cell] as number)) L[x.cell] = h;
  }
  const indeg = new Int32Array(n);
  for (let c = 0; c < n; c++) {
    const d = downIndex(sub, c);
    if (d >= 0) indeg[d] = (indeg[d] as number) + 1;
  }
  const queue: number[] = [];
  for (let c = 0; c < n; c++) if (indeg[c] === 0) queue.push(c);
  for (let qi = 0; qi < queue.length; qi++) {
    const c = queue[qi] as number;
    const d = downIndex(sub, c);
    if (d < 0) continue;
    if ((L[c] as number) < (L[d] as number)) L[d] = L[c] as number;
    indeg[d] = (indeg[d] as number) - 1;
    if (indeg[d] === 0) queue.push(d);
  }

  const segs: number[][] = [];
  const pa: [number, number] = [0, 0];
  const pb: [number, number] = [0, 0];
  const pc: [number, number] = [0, 0];
  const spanS = nx * cellM;
  const spanU = ny * cellM;
  const borderMargin = BORDER_OVERHANG_SHARE * cellM;
  const isChannel = (f: number) => (f & (CELL_RIVER | CELL_STREAM)) !== 0;
  const kindOf = (f: number) =>
    ((f & CELL_RIVER) !== 0 ? SEG_RIVER : SEG_STREAM) | ((f & CELL_EPHEMERAL) !== 0 ? SEG_DRY : 0);

  const push = (
    ax: number,
    ay: number,
    bx: number,
    by: number,
    sa: number,
    sb: number,
    wa: number,
    wb: number,
    da: number,
    db: number,
    va: number,
    vb: number,
    flags: number,
    salt: number,
  ): void => {
    if (
      !Number.isFinite(ax) ||
      !Number.isFinite(ay) ||
      !Number.isFinite(bx) ||
      !Number.isFinite(by) ||
      !Number.isFinite(sa) ||
      !Number.isFinite(sb) ||
      !Number.isFinite(wa) ||
      !Number.isFinite(wb) ||
      !Number.isFinite(da) ||
      !Number.isFinite(db) ||
      !Number.isFinite(va) ||
      !Number.isFinite(vb)
    ) {
      return;
    }
    const halfMax = Math.max(wa, wb) * 0.5;
    const dx = bx - ax;
    const dy = by - ay;
    const d2 = dx * dx + dy * dy;
    const len = Number.isFinite(d2) ? dsqrt(d2) : dhypot(dx, dy);
    if (!(len > 0) || !Number.isFinite(len)) return;
    const amp = MEANDER_SHARE * len;
    const h = hash2(seed, salt, sub.provinceId);
    const m1 = (toUnit(h) * 2 - 1) * amp;
    const m2 = (toUnit(hash2(seed ^ 0x9e37_79b9, salt, sub.provinceId)) * 2 - 1) * amp;
    const valley = valleyRadius(halfMax, cellM);
    const levee = halfMax + bankPlateauM(halfMax) + LEVEE_REACH_M;
    const reach = Math.max(valley, levee) + Math.abs(m1) + Math.abs(m2);
    segs.push([
      ax,
      ay,
      bx,
      by,
      sa,
      Math.min(sb, sa),
      wa * 0.5,
      wb * 0.5,
      da,
      db,
      va,
      vb,
      valley,
      m1,
      m2,
      reach,
      flags,
    ]);
  };

  const C = ctx.spec.circumferenceM;
  for (let c = 0; c < n; c++) {
    const f = sub.flags[c] as number;
    if ((f & CELL_IN) === 0) continue;
    const code = sub.down[c] as number;
    if (isChannel(f)) {
      centre(c, pa);
      const w = sub.widthM[c] as number;
      const dep = sub.depthM[c] as number;
      const v = sub.speedMps[c] as number;
      const lv = L[c] as number;
      if (code === DOWN_OUTFLOW) {
        const out = sub.crossings.find((x) => x.dir === 1);
        if (!out) continue;
        let bx = out.sM - sub.originS;
        bx -= Math.round((bx - pa[0]) / C) * C;
        clampCrossingEndpoint(
          pa[0],
          pa[1],
          bx,
          out.uM - sub.originU,
          spanS,
          spanU,
          borderMargin,
          pc,
        );
        const shape = channelShape(out.dischargeM3s);
        push(
          pa[0],
          pa[1],
          pc[0],
          pc[1],
          lv,
          Math.fround(out.heightM),
          w,
          shape.widthM,
          dep,
          shape.depthM,
          v,
          shape.speedMps,
          kindOf(f),
          c,
        );
        continue;
      }
      const d = downIndex(sub, c);
      if (d < 0) continue;
      centre(d, pb);
      const fd = sub.flags[d] as number;
      const into = (fd & (CELL_SEA | CELL_LAKE)) !== 0;
      const main = !into && mainUp[d] === c && isChannel(fd);
      push(
        pa[0],
        pa[1],
        pb[0],
        pb[1],
        lv,
        L[d] as number,
        w,
        main ? (sub.widthM[d] as number) : w,
        dep,
        main ? (sub.depthM[d] as number) : dep,
        v,
        main ? (sub.speedMps[d] as number) : v,
        kindOf(f) | (into ? SEG_FADE_OUT : 0),
        c,
      );
    } else if ((f & CELL_LAKE) !== 0) {
      const d = downIndex(sub, c);
      if (d < 0) continue;
      const fd = sub.flags[d] as number;
      if ((fd & (CELL_LAKE | CELL_SEA)) !== 0 || !isChannel(fd)) continue;
      centre(c, pa);
      centre(d, pb);
      const lake = sub.lakes[sub.lakeIndex[c] as number];
      const top = lake ? lake.levelM : (sub.levelM[c] as number);
      const w = sub.widthM[d] as number;
      const dep = sub.depthM[d] as number;
      const v = sub.speedMps[d] as number;
      push(
        pa[0],
        pa[1],
        pb[0],
        pb[1],
        top,
        L[d] as number,
        w,
        w,
        dep,
        dep,
        v,
        v,
        kindOf(fd) | SEG_FADE_IN,
        c,
      );
    }
  }

  // Inflow crossing segments start at the exact boundary crossing point & height.
  for (let xi = 0; xi < sub.crossings.length; xi++) {
    const x = sub.crossings[xi];
    if (x?.dir !== 0 || !Number.isInteger(x.cell) || x.cell < 0 || x.cell >= n) continue;
    const fc = sub.flags[x.cell] as number;
    if (!isChannel(fc)) continue;
    centre(x.cell, pb);
    let ax = x.sM - sub.originS;
    ax -= Math.round((ax - pb[0]) / C) * C;
    clampCrossingEndpoint(pb[0], pb[1], ax, x.uM - sub.originU, spanS, spanU, borderMargin, pc);
    const shape = channelShape(x.dischargeM3s);
    const segFlags =
      ((fc & CELL_RIVER) !== 0 ? SEG_RIVER : SEG_STREAM) | (x.ephemeral ? SEG_DRY : 0);
    push(
      pc[0],
      pc[1],
      pb[0],
      pb[1],
      Math.fround(x.heightM),
      L[x.cell] as number,
      shape.widthM,
      sub.widthM[x.cell] as number,
      shape.depthM,
      sub.depthM[x.cell] as number,
      shape.speedMps,
      sub.speedMps[x.cell] as number,
      segFlags,
      n + x.cell * 16 + xi,
    );
  }

  const count = segs.length;
  const field = (k: number) => {
    if (count === 0) return EMPTY_F64;
    const a = new Float64Array(count);
    for (let i = 0; i < count; i++) a[i] = (segs[i] as number[])[k] as number;
    return a;
  };
  const ax = field(0);
  const ay = field(1);
  const bx = field(2);
  const by = field(3);
  const reach = field(15);
  const flags = count === 0 ? EMPTY_U8 : new Uint8Array(count);
  for (let i = 0; i < count; i++) flags[i] = (segs[i] as number[])[16] as number;

  // Lakes index prepared ahead of spatial bucketing so Wasm computes buckets & lakeNear in one pass.
  const lakeIndex = new Uint16Array(n).fill(0xffff);
  for (let c = 0; c < n; c++) {
    if (((sub.flags[c] as number) & CELL_LAKE) !== 0) lakeIndex[c] = sub.lakeIndex[c] as number;
  }

  // CSR bucket grid with a 1-cell halo (`[-1..nx] x [-1..ny]`) so channel segments crossing
  // leaf edges, diagonal corners or province borders remain queryable in adjacent blocks.
  const wasmBuckets = useWasm
    ? buildCarveBucketsAndLakeNearWasm(
        nx,
        ny,
        count,
        FINE_BUCKET_PAD,
        cellM,
        ax,
        ay,
        bx,
        by,
        reach,
        lakeIndex,
      )
    : null;

  const bnx = nx + 2 * FINE_BUCKET_PAD;
  const bny = ny + 2 * FINE_BUCKET_PAD;
  const bn = bnx * bny;
  let bucketStart: Int32Array;
  let bucketItems: Int32Array;
  let lakeNear: Uint8Array;
  if (wasmBuckets) {
    bucketStart = wasmBuckets.bucketStart;
    bucketItems = wasmBuckets.bucketItems;
    lakeNear = wasmBuckets.lakeNear;
  } else {
    if (count === 0) {
      bucketStart = new Int32Array(bn + 1);
      bucketItems = EMPTY_I32;
    } else {
      const counts = new Int32Array(bn + 1);
      const rg = [0, 0, 0, 0];
      const cellRange = (i: number): void => {
        const r = reach[i] as number;
        const x0 = Math.min(ax[i] as number, bx[i] as number) - r;
        const x1 = Math.max(ax[i] as number, bx[i] as number) + r;
        const y0 = Math.min(ay[i] as number, by[i] as number) - r;
        const y1 = Math.max(ay[i] as number, by[i] as number) + r;
        if (
          !Number.isFinite(x0) ||
          !Number.isFinite(x1) ||
          !Number.isFinite(y0) ||
          !Number.isFinite(y1)
        ) {
          rg[0] = 1;
          rg[1] = 0;
          rg[2] = 1;
          rg[3] = 0;
          return;
        }
        rg[0] = Math.max(-FINE_BUCKET_PAD, Math.floor(x0 / cellM));
        rg[1] = Math.min(nx - 1 + FINE_BUCKET_PAD, Math.floor(x1 / cellM));
        rg[2] = Math.max(-FINE_BUCKET_PAD, Math.floor(y0 / cellM));
        rg[3] = Math.min(ny - 1 + FINE_BUCKET_PAD, Math.floor(y1 / cellM));
      };
      for (let i = 0; i < count; i++) {
        cellRange(i);
        for (let j = rg[2] as number; j <= (rg[3] as number); j++) {
          for (let k = rg[0] as number; k <= (rg[1] as number); k++) {
            const at = (j + FINE_BUCKET_PAD) * bnx + (k + FINE_BUCKET_PAD) + 1;
            counts[at] = (counts[at] as number) + 1;
          }
        }
      }
      for (let k = 0; k < bn; k++)
        counts[k + 1] = (counts[k + 1] as number) + (counts[k] as number);
      bucketStart = counts.slice();
      const fill = counts.slice();
      bucketItems = new Int32Array(counts[bn] as number);
      for (let i = 0; i < count; i++) {
        cellRange(i);
        for (let j = rg[2] as number; j <= (rg[3] as number); j++) {
          for (let k = rg[0] as number; k <= (rg[1] as number); k++) {
            const cell = (j + FINE_BUCKET_PAD) * bnx + (k + FINE_BUCKET_PAD);
            bucketItems[fill[cell] as number] = i;
            fill[cell] = (fill[cell] as number) + 1;
          }
        }
      }
    }
    lakeNear = new Uint8Array(n);
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        let any = false;
        for (let dj = 0; dj <= 1 && !any; dj++) {
          for (let di = 0; di <= 1; di++) {
            const ii = i + di;
            const jj = j + dj;
            if (ii < nx && jj < ny && lakeIndex[jj * nx + ii] !== 0xffff) {
              any = true;
              break;
            }
          }
        }
        lakeNear[j * nx + i] = any ? 1 : 0;
      }
    }
  }

  const nl = sub.lakes.length;
  const lakeLevel = new Float64Array(nl);
  const lakeDepth = new Float64Array(nl);
  const lakeDry = new Uint8Array(nl);
  for (let k = 0; k < nl; k++) {
    const l = sub.lakes[k];
    if (!l) continue;
    lakeLevel[k] = l.levelM;
    lakeDepth[k] = Math.min(LAKE_MAX_CARVE_M, Math.max(LAKE_MIN_CARVE_M, l.maxDepthM));
    lakeDry[k] = (l.flags & LAKE_EPHEMERAL) !== 0 ? 1 : 0;
  }

  // Gullies follow each land sub-cell's flow direction.
  const gullyDir = new Uint8Array(n).fill(255);
  for (let c = 0; c < n; c++) {
    const f = sub.flags[c] as number;
    if ((f & CELL_IN) === 0 || (f & (CELL_SEA | CELL_LAKE)) !== 0) continue;
    const code = sub.down[c] as number;
    if (code < 8) gullyDir[c] = code;
    else if (code === DOWN_OUTFLOW) {
      const out = sub.crossings.find((x) => x.dir === 1);
      if (!out) continue;
      centre(c, pa);
      let dx = out.sM - sub.originS - pa[0];
      dx -= Math.round(dx / C) * C;
      const dy = out.uM - sub.originU - pa[1];
      let best = 0;
      let bestDot = Number.NEGATIVE_INFINITY;
      for (let k = 0; k < 8; k++) {
        const dot =
          (dx * (DOWN_DI[k] as number) + dy * (DOWN_DJ[k] as number)) / (k & 1 ? Math.SQRT2 : 1);
        if (dot > bestDot) {
          bestDot = dot;
          best = k;
        }
      }
      gullyDir[c] = best;
    }
  }

  return {
    provinceId: sub.provinceId,
    originS: sub.originS,
    originU: sub.originU,
    cellM,
    nx,
    ny,
    spanS: nx * cellM,
    count,
    ax,
    ay,
    bx,
    by,
    sa: field(4),
    sb: field(5),
    ha: field(6),
    hb: field(7),
    da: field(8),
    db: field(9),
    va: field(10),
    vb: field(11),
    valley: field(12),
    m1: field(13),
    m2: field(14),
    reach,
    flags,
    bucketStart,
    bucketItems,
    bucketPad: FINE_BUCKET_PAD,
    lakeIndex,
    lakeLevel,
    lakeDepth,
    lakeDry,
    lakeNear,
    gullyDir,
  };
}

// ---- fine carve block cache & region gather ----------------------------------------------

// Sized to match MAX_SUB_LATTICES (128) in sublattice.ts so a single L11 (36 blocks) or
// L12 (up to 100 blocks on great/orbital) tile does not self-evict its prepared blocks (#6561).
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

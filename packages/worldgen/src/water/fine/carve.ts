// Convert leaf nested sub-lattices into `ProvinceCarve` blocks for carving and `waterAt`
// on orbital, tuned and great rings (design 35, issue #340).
//
// Produces the exact same `ProvinceCarve` structure-of-arrays (segments, CSR buckets, lake
// fields, gully directions) as `carve/prepare.ts`, so `carveInSet` carves 1–2 km fine rivers
// and lakes with identical valley, bank, meander and shoreline math.
import { floorMod } from '@arcward/core';
import { clamp } from '@arcward/detmath';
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
  MAX_FINE_CELL_M,
  needsFineLattice,
  resolveCoarseCell,
  type SubLattice,
  subDivForCellM,
} from './sublattice.ts';

const VALLEY_BASE_M = 40;
const VALLEY_PER_WIDTH = 6;
const VALLEY_MAX_CELL_SHARE = 0.45;
const LAKE_MAX_CARVE_M = 150;
const LAKE_MIN_CARVE_M = 3;

function valleyRadius(halfW: number, cellM: number): number {
  const r = halfW + VALLEY_BASE_M + VALLEY_PER_WIDTH * 2 * halfW;
  const cap = VALLEY_MAX_CELL_SHARE * cellM;
  return Math.min(r, cap);
}

/** Build a `ProvinceCarve` block from one leaf `SubLattice`. Pure and deterministic. */
export function prepareSubLattice(ctx: RingContext, sub: SubLattice): ProvinceCarve {
  const { nx, ny, cellM } = sub;
  const n = nx * ny;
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
  const L = Float64Array.from(sub.levelM);
  for (const x of sub.crossings) {
    if (x.cell < 0) continue;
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
    const halfMax = Math.max(wa, wb) * 0.5;
    const len = Math.sqrt((bx - ax) * (bx - ax) + (by - ay) * (by - ay));
    if (len <= 0) return;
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
        const shape = channelShape(out.dischargeM3s);
        push(
          pa[0],
          pa[1],
          bx,
          out.uM - sub.originU,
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
    if (x?.dir !== 0 || x.cell < 0) continue;
    const fc = sub.flags[x.cell] as number;
    if (!isChannel(fc)) continue;
    centre(x.cell, pb);
    let ax = x.sM - sub.originS;
    ax -= Math.round((ax - pb[0]) / C) * C;
    const shape = channelShape(x.dischargeM3s);
    const segFlags =
      ((fc & CELL_RIVER) !== 0 ? SEG_RIVER : SEG_STREAM) | (x.ephemeral ? SEG_DRY : 0);
    push(
      ax,
      x.uM - sub.originU,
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
    const a = new Float64Array(count);
    for (let i = 0; i < count; i++) a[i] = (segs[i] as number[])[k] as number;
    return a;
  };
  const ax = field(0);
  const ay = field(1);
  const bx = field(2);
  const by = field(3);
  const reach = field(15);
  const flags = new Uint8Array(count);
  for (let i = 0; i < count; i++) flags[i] = (segs[i] as number[])[16] as number;

  // CSR bucket grid per sub-cell.
  const counts = new Int32Array(n + 1);
  const rg = [0, 0, 0, 0];
  const cellRange = (i: number): void => {
    const r = reach[i] as number;
    const x0 = Math.min(ax[i] as number, bx[i] as number) - r;
    const x1 = Math.max(ax[i] as number, bx[i] as number) + r;
    const y0 = Math.min(ay[i] as number, by[i] as number) - r;
    const y1 = Math.max(ay[i] as number, by[i] as number) + r;
    rg[0] = Math.max(0, Math.floor(x0 / cellM));
    rg[1] = Math.min(nx - 1, Math.floor(x1 / cellM));
    rg[2] = Math.max(0, Math.floor(y0 / cellM));
    rg[3] = Math.min(ny - 1, Math.floor(y1 / cellM));
  };
  for (let i = 0; i < count; i++) {
    cellRange(i);
    for (let j = rg[2] as number; j <= (rg[3] as number); j++) {
      for (let k = rg[0] as number; k <= (rg[1] as number); k++) {
        const at = j * nx + k + 1;
        counts[at] = (counts[at] as number) + 1;
      }
    }
  }
  for (let k = 0; k < n; k++) counts[k + 1] = (counts[k + 1] as number) + (counts[k] as number);
  const bucketStart = counts.slice();
  const fill = counts.slice();
  const bucketItems = new Int32Array(counts[n] as number);
  for (let i = 0; i < count; i++) {
    cellRange(i);
    for (let j = rg[2] as number; j <= (rg[3] as number); j++) {
      for (let k = rg[0] as number; k <= (rg[1] as number); k++) {
        const cell = j * nx + k;
        bucketItems[fill[cell] as number] = i;
        fill[cell] = (fill[cell] as number) + 1;
      }
    }
  }

  // Lakes.
  const lakeIndex = new Uint16Array(n).fill(0xffff);
  for (let c = 0; c < n; c++) {
    if (((sub.flags[c] as number) & CELL_LAKE) !== 0) lakeIndex[c] = sub.lakeIndex[c] as number;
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
  const lakeNear = new Uint8Array(n);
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
    lakeIndex,
    lakeLevel,
    lakeDepth,
    lakeDry,
    lakeNear,
    gullyDir,
  };
}

// ---- fine carve block cache & region gather ----------------------------------------------

const MAX_FINE_CARVE_BLOCKS = 2048;
const BLOCK_J_BIAS = 65536;
const BLOCK_J_STRIDE = 131072; // 2^17; combined with wbi (< 2^30) stays exact in float64 (< 2^53)
const fineCarveCache = new WeakMap<RingContext, Map<number, ProvinceCarve>>();

/** Leaf block edge length in metres (parent cell size of the finest leaf sub-lattice). */
export function fineBlockEdgeM(ctx: RingContext): number {
  let c = latticeCellM(ctx);
  let prev = c;
  while (c > MAX_FINE_CELL_M) {
    prev = c;
    c /= subDivForCellM(c);
  }
  return prev;
}

/**
 * Cached prepared `ProvinceCarve` for the leaf sub-lattice covering `(sAbs, u)`.
 * Returns `null` on rings where `needsFineLattice(ctx)` is false or outside rim bounds.
 */
export function fineCarveBlockAt(ctx: RingContext, sAbs: number, u: number): ProvinceCarve | null {
  if (!needsFineLattice(ctx)) return null;
  if (u < -ctx.halfWidthM || u > ctx.halfWidthM) return null;

  const C = ctx.spec.circumferenceM;
  const sw = floorMod(sAbs, C);
  const blockM = fineBlockEdgeM(ctx);
  const bi = Math.floor(sw / blockM);
  const bj = Math.floor(u / blockM);
  const blockKey = bi * BLOCK_J_STRIDE + (bj + BLOCK_J_BIAS);

  let cache = fineCarveCache.get(ctx);
  if (!cache) {
    cache = new Map();
    fineCarveCache.set(ctx, cache);
  }
  const hit = cache.get(blockKey);
  if (hit) {
    return hit;
  }

  const resolved = resolveCoarseCell(ctx, sw, u);
  if (!resolved) return null;

  let cur: SubLattice = cachedSubLattice(ctx, resolved.grid, resolved.cell);
  while (cur.cellM > MAX_FINE_CELL_M) {
    const idx = cellIndexAt(ctx, cur, sw, u);
    if (idx < 0 || ((cur.flags[idx] as number) & CELL_IN) === 0) return null;
    cur = cachedSubLattice(ctx, cur, idx);
  }

  const carved = prepareSubLattice(ctx, cur);
  cache.set(blockKey, carved);
  while (cache.size > MAX_FINE_CARVE_BLOCKS) {
    const oldest = cache.keys().next().value as number;
    cache.delete(oldest);
  }
  return carved;
}

/**
 * Collect every prepared leaf `ProvinceCarve` block whose fine-cell reach overlaps
 * `[sMid - halfS, sMid + halfS] x [u0, u1]` in canonical block-coordinate order.
 * Allocates nothing on the warm cache path.
 */
export function gatherFineCarves(
  ctx: RingContext,
  sMid: number,
  halfS: number,
  u0: number,
  u1: number,
  out: ProvinceCarve[],
): void {
  out.length = 0;
  if (!needsFineLattice(ctx)) return;
  const C = ctx.spec.circumferenceM;
  const blockM = fineBlockEdgeM(ctx);
  const pad = fineLeafCellM(ctx);
  const half = ctx.halfWidthM;
  const sMin = sMid - halfS - pad;
  const sMax = sMid + halfS + pad;
  const uMin = Math.max(-half, u0 - pad);
  const uMax = Math.min(half, u1 + pad);
  if (uMin > uMax) return;

  const blocksAround = Math.max(1, Math.round(C / blockM));
  const bi0 = Math.floor(sMin / blockM);
  const bi1 = Math.min(Math.floor(sMax / blockM), bi0 + blocksAround - 1);
  const bj0 = Math.floor(uMin / blockM);
  const bj1 = Math.floor(uMax / blockM);

  for (let bj = bj0; bj <= bj1; bj++) {
    const uSample = clamp((bj + 0.5) * blockM, -half, half);
    for (let bi = bi0; bi <= bi1; bi++) {
      const wbi = floorMod(bi, blocksAround);
      const sSample = floorMod((wbi + 0.5) * blockM, C);
      const block = fineCarveBlockAt(ctx, sSample, uSample);
      if (block) out.push(block);
    }
  }
}

/** Clear fine carve caches for `ctx` (tests). */
export function clearFineCarveCache(ctx: RingContext): void {
  fineCarveCache.delete(ctx);
}

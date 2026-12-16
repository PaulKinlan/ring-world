// Convert leaf nested sub-lattices into `ProvinceCarve` blocks for fine rivers/lakes (design 35, #340).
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
} from '../network/tree.ts';
import { buildFineBucketsAndLakeNearFallback, FINE_BUCKET_PAD } from './carve-buckets.ts';
import type { SubLattice } from './sublattice.ts';
import { buildCarveBucketsAndLakeNearWasm } from './wasm/index.ts';

const VALLEY_BASE_M = 40;
const VALLEY_PER_WIDTH = 6;
const VALLEY_MAX_CELL_SHARE = 0.45;
const LAKE_MAX_CARVE_M = 150;
const LAKE_MIN_CARVE_M = 3;
/** Maximum overhang (share of a fine cell) for exterior province-border crossing endpoints so reach stays inside the 1-cell halo. */
const BORDER_OVERHANG_SHARE = 0.25;

const EMPTY_F64 = new Float64Array(0);
const EMPTY_U8 = new Uint8Array(0);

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
  const L = new Float64Array(sub.levelM.subarray(0, n));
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
  const mkF64 = () => (count === 0 ? EMPTY_F64 : new Float64Array(count));
  const ax = mkF64();
  const ay = mkF64();
  const bx = mkF64();
  const by = mkF64();
  const reach = mkF64();
  const rest = Array.from({ length: 11 }, mkF64);
  const flags = count === 0 ? EMPTY_U8 : new Uint8Array(count);
  for (let i = 0; i < count; i++) {
    const s = segs[i] as number[];
    ax[i] = s[0] as number;
    ay[i] = s[1] as number;
    bx[i] = s[2] as number;
    by[i] = s[3] as number;
    for (let k = 0; k < 11; k++) (rest[k] as Float64Array)[i] = s[k + 4] as number;
    reach[i] = s[15] as number;
    flags[i] = s[16] as number;
  }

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
  const { bucketStart, bucketItems, lakeNear } =
    wasmBuckets ??
    buildFineBucketsAndLakeNearFallback(nx, ny, count, cellM, ax, ay, bx, by, reach, lakeIndex);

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
    sa: rest[0] as Float64Array,
    sb: rest[1] as Float64Array,
    ha: rest[2] as Float64Array,
    hb: rest[3] as Float64Array,
    da: rest[4] as Float64Array,
    db: rest[5] as Float64Array,
    va: rest[6] as Float64Array,
    vb: rest[7] as Float64Array,
    valley: rest[8] as Float64Array,
    m1: rest[9] as Float64Array,
    m2: rest[10] as Float64Array,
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

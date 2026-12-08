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
import { generateWaterNetwork } from '../network/network.ts';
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
  return Math.max(halfW * 0.5, 1);
}

/** Build the carve data of one province from its network. Pure. */
export function prepareProvince(ctx: RingContext, net: WaterNetwork): ProvinceCarve {
  const { nx, ny, cellM } = net;
  const n = nx * ny;
  const seed = ringWaterGraph(ctx).netSeed ^ 0x6361_7276; // 'carv'
  const centre = (idx: number, out: [number, number]): void => {
    out[0] = ((idx % nx) + 0.5) * cellM;
    out[1] = (Math.floor(idx / nx) + 0.5) * cellM;
  };

  // The upstream cell carrying the most water into each cell: its segment narrows or
  // widens into the downstream cell's channel; other tributaries keep their own width.
  const mainUp = new Int32Array(n).fill(-1);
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
  const L = Float64Array.from(net.levelM);
  for (const x of net.crossings) {
    if (x.cell < 0) continue;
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
    const amp = MEANDER_SHARE * len;
    const h = hash2(seed, salt, net.provinceId);
    const m1 = (toUnit(h) * 2 - 1) * amp;
    const m2 = (toUnit(hash2(seed ^ 0x9e37_79b9, salt, net.provinceId)) * 2 - 1) * amp;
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

  for (let c = 0; c < n; c++) {
    const f = net.flags[c] as number;
    if ((f & CELL_IN) === 0) continue;
    const code = net.down[c] as number;
    if (isChannel(f)) {
      centre(c, pa);
      const w = net.widthM[c] as number;
      const dep = net.depthM[c] as number;
      const v = net.speedMps[c] as number;
      const lv = L[c] as number;
      if (code === DOWN_OUTFLOW) {
        const out = net.crossings.find((x) => x.dir === 1);
        if (!out) continue;
        const C = ctx.spec.circumferenceM;
        let bx = out.sM - net.originS;
        bx -= Math.round((bx - pa[0]) / C) * C;
        const shape = channelShape(out.dischargeM3s);
        push(
          pa[0],
          pa[1],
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
          kindOf(f),
          c,
        );
        continue;
      }
      const d = downIndex(net, c);
      if (d < 0) continue;
      centre(d, pb);
      const fd = net.flags[d] as number;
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
        main ? (net.widthM[d] as number) : w,
        dep,
        main ? (net.depthM[d] as number) : dep,
        v,
        main ? (net.speedMps[d] as number) : v,
        kindOf(f) | (into ? SEG_FADE_OUT : 0),
        c,
      );
    } else if ((f & CELL_LAKE) !== 0) {
      // A lake's outlet: the channel from the lake out to the first river cell.
      const d = downIndex(net, c);
      if (d < 0) continue;
      const fd = net.flags[d] as number;
      if ((fd & (CELL_LAKE | CELL_SEA)) !== 0 || !isChannel(fd)) continue;
      centre(c, pa);
      centre(d, pb);
      const lake = net.lakes[net.lakeIndex[c] as number];
      const top = lake ? lake.levelM : (net.levelM[c] as number);
      const w = net.widthM[d] as number;
      const dep = net.depthM[d] as number;
      const v = net.speedMps[d] as number;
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
  // Rivers arriving over the border start at the crossing, at its height.
  for (const x of net.crossings) {
    if (x.dir !== 0 || x.cell < 0) continue;
    const fc = net.flags[x.cell] as number;
    if (!isChannel(fc)) continue;
    centre(x.cell, pb);
    const C = ctx.spec.circumferenceM;
    let ax = x.sM - net.originS;
    ax -= Math.round((ax - pb[0]) / C) * C;
    const shape = channelShape(x.dischargeM3s);
    const inFlags =
      ((fc & CELL_RIVER) !== 0 ? SEG_RIVER : SEG_STREAM) | (x.ephemeral ? SEG_DRY : 0);
    push(
      ax,
      x.uM - net.originU,
      pb[0],
      pb[1],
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

  // Buckets: every cell a segment's reach-expanded box overlaps.
  const counts = new Int32Array(n + 1);
  const cellRange = (i: number, out: number[]): void => {
    const r = reach[i] as number;
    const x0 = Math.min(ax[i] as number, bx[i] as number) - r;
    const x1 = Math.max(ax[i] as number, bx[i] as number) + r;
    const y0 = Math.min(ay[i] as number, by[i] as number) - r;
    const y1 = Math.max(ay[i] as number, by[i] as number) + r;
    out[0] = Math.max(0, Math.floor(x0 / cellM));
    out[1] = Math.min(nx - 1, Math.floor(x1 / cellM));
    out[2] = Math.max(0, Math.floor(y0 / cellM));
    out[3] = Math.min(ny - 1, Math.floor(y1 / cellM));
  };
  const rg = [0, 0, 0, 0];
  for (let i = 0; i < count; i++) {
    cellRange(i, rg);
    for (let j = rg[2] as number; j <= (rg[3] as number); j++)
      for (let k = rg[0] as number; k <= (rg[1] as number); k++) {
        const at = j * nx + k + 1;
        counts[at] = (counts[at] as number) + 1;
      }
  }
  for (let k = 0; k < n; k++) counts[k + 1] = (counts[k + 1] as number) + (counts[k] as number);
  const bucketStart = counts.slice();
  const fill = counts.slice();
  const bucketItems = new Int32Array(counts[n] as number);
  for (let i = 0; i < count; i++) {
    cellRange(i, rg);
    for (let j = rg[2] as number; j <= (rg[3] as number); j++)
      for (let k = rg[0] as number; k <= (rg[1] as number); k++) {
        const cell = j * nx + k;
        bucketItems[fill[cell] as number] = i;
        fill[cell] = (fill[cell] as number) + 1;
      }
  }

  // Lakes.
  const lakeIndex = new Uint16Array(n).fill(0xffff);
  for (let c = 0; c < n; c++) {
    if (((net.flags[c] as number) & CELL_LAKE) !== 0) lakeIndex[c] = net.lakeIndex[c] as number;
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
  // lakeNear[c]: the stencil with lower-left corner cell c (c, c+1, c+nx, c+nx+1) has a lake cell.
  const lakeNear = new Uint8Array(n);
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
  const gullyDir = new Uint8Array(n).fill(255);
  for (let c = 0; c < n; c++) {
    const f = net.flags[c] as number;
    if ((f & CELL_IN) === 0 || (f & (CELL_SEA | CELL_LAKE)) !== 0) continue;
    const code = net.down[c] as number;
    if (code < 8) gullyDir[c] = code;
    else if (code === DOWN_OUTFLOW) {
      // Toward the crossing: the nearest of the 8 directions.
      const out = net.crossings.find((x) => x.dir === 1);
      if (!out) continue;
      centre(c, pa);
      const C = ctx.spec.circumferenceM;
      let dx = out.sM - net.originS - pa[0];
      dx -= Math.round(dx / C) * C;
      const dy = out.uM - net.originU - pa[1];
      let best = 0;
      let bestDot = Number.NEGATIVE_INFINITY;
      for (let k = 0; k < 8; k++) {
        const dot = (dx * (DI[k] as number) + dy * (DJ[k] as number)) / (k & 1 ? Math.SQRT2 : 1);
        if (dot > bestDot) {
          bestDot = dot;
          best = k;
        }
      }
      gullyDir[c] = best;
    }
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

// ---- cache -------------------------------------------------------------------------------

const MAX_PREPARED = 192;
const prepared = new WeakMap<RingContext, Map<number, ProvinceCarve>>();

/**
 * The carve data of a province, built on first use and kept (most recently used last).
 * Building grows the province's network from the uncarved ground, so it never recurses.
 */
export function provinceCarve(ctx: RingContext, provinceId: number): ProvinceCarve {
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
  const p = prepareProvince(ctx, generateWaterNetwork(ctx, provinceId));
  m.set(provinceId, p);
  while (m.size > MAX_PREPARED) {
    const oldest = m.keys().next().value as number;
    m.delete(oldest);
  }
  return p;
}

/** Forget every prepared province (tests). */
export function clearProvinceCarveCache(ctx: RingContext): void {
  prepared.delete(ctx);
}

/** How far any province's water can change the ground beyond its own region, metres. */
export function gatherRadiusM(ctx: RingContext): number {
  return latticeCellM(ctx);
}

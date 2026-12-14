// Carving the ground to the water, and the water at a place (design 35; task
// worldgen-water-carve).
//
// Every river segment and lake near a place proposes a carved height for it: a valley around
// a river (a parabolic channel below the surface, low banks just above it, a floor rising
// gently and then blending back into the terrain), and a bowl under a lake with a shore
// just above its level. The proposals combine as:
//
//   ground = base - (deepest cut) + (highest raise, damped inside any other channel)
//
// so channels stay open where valleys overlap and a bank never dams another river. Each
// proposal is a continuous function with slope at most 1 in the base height, so the result
// is too: tiles agree on their seams and coarse levels stay within the omitted-octave bound.
// Away from all water the base height is returned unchanged, to the last bit.
//
// Two ways in, with identical results: a single place (`carvePoint`, with a cache of the
// last 64 m block) and a region (`gatherRegion` + `carveInSet`) for tiles.
import { floorMod, WATER_KIND_IDS } from '@arcward/core';
import { lerp, smoothstep } from '@arcward/detmath';
import { hash2, toUnit } from '@arcward/rng';
import type { RingContext } from '../../context/ring-context.ts';
import { createFineCarveGrid, type FineCarveGrid, gatherFineCarves } from '../fine/carve.ts';
import { interiorRimU, needsFineLattice } from '../fine/sublattice.ts';
import {
  PROVINCE_ROW_MAX,
  PROVINCE_ROW_MIN,
  provinceIdOf,
  unitS,
  unitU,
} from '../network/province.ts';
import {
  latticeCellM,
  type ProvinceLatticeBounds,
  provinceLatticeBoundsInto,
} from '../network/tree.ts';
import { createPointBlockCache, POINT_BLOCK_M } from './point-cache.ts';
import {
  bankPlateauM,
  gatherRadiusM,
  LEVEE_REACH_M,
  type ProvinceCarve,
  provinceCarve,
  SEG_DRY,
  SEG_FADE_IN,
  SEG_FADE_OUT,
  SEG_RIVER,
} from './prepare.ts';
import { gullyDepth } from './streams.ts';

/** Banks stand at least this far above the water beside a channel, metres. */
export const BANK_M = 0.3;
/**
 * Inner face of a bank, metres per metre: under the 45 degree walkable limit, so a player can
 * step down into a river and climb back out (#374; it was 2, which the capsule took for a wall).
 */
export const BANK_INNER_SLOPE = 0.8;
/** Valley floor rise per metre from the channel edge, before it blends into the terrain. */
const VALLEY_FLOOR_SLOPE = 0.08;
/** Outer face of a bank (levee), metres per metre. */
const LEVEE_SLOPE = 0.6;
/** Used to sink a fading levee far below any ground (continuous, never chosen). */
const SINK_M = 1e5;
/** Lake shores: rise from the waterline, and bed slope under the water (metres per metre). */
const SHORE_SLOPE = 0.3;
const LAKE_BED_SLOPE = 0.15;
/** Lake shore band kept exactly to the shore profile before blending back, share of a cell. */
const SHORE_HOLD_SHARE = 0.15;
/** Width of the band beside a channel or lake inside which other banks are damped, metres. */
const DAMP_MIN_M = 2;

/** What `carve*` reports about the water at the place (when asked). */
export interface WaterInfo {
  /** A `WATER_KIND_IDS` value. */
  kind: number;
  surfaceM: number;
  flowS: number;
  flowU: number;
}

export function emptyWaterInfo(): WaterInfo {
  return { kind: 0, surfaceM: Number.NaN, flowS: 0, flowU: 0 };
}

/**
 * The provinces whose water can reach a region, in ascending id order. Reused; filled by
 * `gatherRegion`. Each place then reads only its own lattice cell's bucket in each, so a
 * tile and a single place see the same segments in the same order.
 */
export interface CarveSet {
  ctx: RingContext | null;
  provinces: ProvinceCarve[];
  /** Non-null when gathered from the nested fine lattice; enables O(1) block and cross-block lake lookup. */
  fineGrid: FineCarveGrid | null;
  /** Reusable backing buffer for `fineGrid` so warm `gatherRegion` calls allocate nothing. */
  fineGridBuf: FineCarveGrid;
}

export function createCarveSet(): CarveSet {
  return { ctx: null, provinces: [], fineGrid: null, fineGridBuf: createFineCarveGrid() };
}

/**
 * Release references held by a reusable `CarveSet` (the active `RingContext`, gathered
 * provinces, and fine-carve block grid) so ring switches never pin previous rings.
 */
export function clearCarveSet(set: CarveSet | null | undefined): void {
  if (!set) return;
  set.ctx = null;
  set.provinces.length = 0;
  set.fineGrid = null;
  const grid = set.fineGridBuf;
  grid.cols = 0;
  grid.rows = 0;
  grid.hasSegments = false;
  grid.hasLakes = false;
  grid.blocks.length = 0;
}

/** s relative to a province's lattice origin, on the same wrap as the lattice. */
function relS(p: ProvinceCarve, sAbs: number, C: number): number {
  let r = sAbs - p.originS;
  if (r > (p.spanS + C) * 0.5) r -= C;
  else if (r < (p.spanS - C) * 0.5) r += C;
  return r;
}

const candIds: number[] = [];
const siteXs: number[] = [];
const siteYs: number[] = [];
const siteIds: number[] = [];
const candBounds: ProvinceLatticeBounds = {
  originS: 0,
  originU: 0,
  nx: 1,
  ny: 1,
  cellM: 1024,
  spanS: 1024,
};
/** As province.ts / ring-context.ts: site jitter per 10-bit hash step. */
const JITTER_SCALE = 0.5 / 1024;

/**
 * Collect the provinces whose water can change the ground anywhere in the region
 * `[sMid - halfS, sMid + halfS] x [u0, u1]` (metres; s absolute, may wrap).
 */
export function gatherRegion(
  ctx: RingContext,
  sMid: number,
  halfS: number,
  u0: number,
  u1: number,
  set: CarveSet,
): void {
  if (!set || typeof set !== 'object') return;
  set.ctx = ctx && typeof ctx === 'object' ? ctx : null;
  set.provinces.length = 0;
  set.fineGrid = null;
  if (
    set.ctx === null ||
    !ctx.spec ||
    !Number.isFinite(ctx.spec.circumferenceM) ||
    ctx.spec.circumferenceM <= 0 ||
    !Number.isFinite(sMid) ||
    !Number.isFinite(halfS) ||
    !Number.isFinite(u0) ||
    !Number.isFinite(u1) ||
    halfS < 0 ||
    u1 < u0
  ) {
    return;
  }
  if (needsFineLattice(ctx)) {
    gatherFineCarves(ctx, sMid, halfS, u0, u1, set.provinces, set.fineGridBuf);
    if (set.fineGridBuf.cols > 0 && set.fineGridBuf.rows > 0) {
      set.fineGrid = set.fineGridBuf;
    }
    return;
  }
  const C = ctx.spec.circumferenceM;
  const Ls = unitS(ctx);
  const Lu = unitU(ctx);
  const minUnit = Math.min(Ls, Lu);
  if (
    !Number.isFinite(minUnit) ||
    minUnit <= 0 ||
    !Number.isFinite(ctx.provincePeriodS) ||
    ctx.provincePeriodS <= 0
  ) {
    return;
  }
  const half = ctx.halfWidthM;
  const cM = latticeCellM(ctx);
  if (!Number.isFinite(half) || half <= 0 || !Number.isFinite(cM) || cM <= 0) {
    return;
  }
  // Every province lattice box sits within `[floor(-half / cM) * cM, ceil(half / cM) * cM]` in u,
  // so regions completely outside that band (plus the 1-cell halo checked below) cannot overlap any
  // province. Exit before scanning sites or building any drainage trees.
  const minOriginU = Math.floor(-half / cM) * cM;
  const maxEndU = Math.ceil(half / cM) * cM;
  if (Math.floor((u1 - minOriginU) / cM) < -1 || u0 >= maxEndU + cM) {
    return;
  }
  const halfU = (u1 - u0) * 0.5;
  const uMid = u0 + halfU;
  const rUnits = (Math.sqrt(halfS * halfS + halfU * halfU) + gatherRadiusM(ctx)) / minUnit;
  if (!Number.isFinite(halfU) || !Number.isFinite(uMid) || !Number.isFinite(rUnits)) {
    return;
  }
  const x = floorMod(sMid, C) / Ls;
  const y = (uMid < -half ? -half : Math.min(uMid, half)) / Lu;
  const k = 1 + Math.ceil(rUnits);
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  if (
    !Number.isSafeInteger(k) ||
    !Number.isSafeInteger(ix - k) ||
    !Number.isSafeInteger(ix + k) ||
    !Number.isSafeInteger(iy - k) ||
    !Number.isSafeInteger(iy + k)
  ) {
    return;
  }

  // Every site in the window (one hash each, as `siteX`/`siteY` in province.ts), the
  // nearest of them, then every site whose region comes within the radius: the distance
  // from the centre to the bisector with the nearest site bounds the distance to the region.
  let ns = 0;
  let best = Number.POSITIVE_INFINITY;
  let ai = -1;
  for (let cy = iy - k; cy <= iy + k; cy++) {
    if (cy < PROVINCE_ROW_MIN || cy > PROVINCE_ROW_MAX) continue;
    for (let cx = ix - k; cx <= ix + k; cx++) {
      const wx = floorMod(cx, ctx.provincePeriodS);
      const h = hash2(ctx.provinceSeed, wx, cy);
      const sx = cx + 0.25 + (h & 0x3ff) * JITTER_SCALE;
      const sy = cy + 0.25 + ((h >>> 10) & 0x3ff) * JITTER_SCALE;
      siteXs[ns] = sx;
      siteYs[ns] = sy;
      siteIds[ns] = provinceIdOf(wx, cy);
      const dx = x - sx;
      const dy = y - sy;
      const d2 = dx * dx + dy * dy;
      if (d2 < best) {
        best = d2;
        ai = ns;
      }
      ns++;
    }
  }
  if (ai < 0 || ns === 0) return;
  const ax = siteXs[ai] as number;
  const ay = siteYs[ai] as number;
  candIds.length = 0;
  for (let i = 0; i < ns; i++) {
    if (i !== ai) {
      const bx = siteXs[i] as number;
      const by = siteYs[i] as number;
      const dx = x - bx;
      const dy = y - by;
      const abx = bx - ax;
      const aby = by - ay;
      const ab = Math.sqrt(abx * abx + aby * aby);
      if (ab === 0) continue;
      if ((dx * dx + dy * dy - best) / (2 * ab) >= rUnits) continue;
    }
    const id = siteIds[i] as number;
    if (!candIds.includes(id)) candIds.push(id);
  }
  candIds.sort((a, b) => a - b);
  for (const id of candIds) {
    // Check the province's exact O(1) lattice box BEFORE building/caching its drainage network
    // (`provinceCarve`) so out-of-box candidates never trigger wasted tree builds or LRU evictions.
    const box = provinceLatticeBoundsInto(ctx, id, candBounds);
    let rs = sMid - box.originS;
    if (rs > (box.spanS + C) * 0.5) rs -= C;
    else if (rs < (box.spanS - C) * 0.5) rs += C;
    const bcM = box.cellM;
    if (
      Math.floor((rs + halfS) / bcM) < -1 ||
      Math.floor((rs - halfS) / bcM) > box.nx ||
      Math.floor((u1 - box.originU) / bcM) < -1 ||
      Math.floor((u0 - box.originU) / bcM) > box.ny
    ) {
      continue;
    }
    set.provinces.push(provinceCarve(ctx, id));
  }
}

// Scratch for the active contributors at one place.
let cutA = new Float64Array(64);
let raiseA = new Float64Array(64);
let dampA = new Float64Array(64);

/** Make room for `n` contributors, keeping those already written. */
function ensureScratch(n: number): void {
  if (cutA.length >= n) return;
  const grow = (a: Float64Array) => {
    const b = new Float64Array(n * 2);
    b.set(a);
    return b;
  };
  cutA = grow(cutA);
  raiseA = grow(raiseA);
  dampA = grow(dampA);
}

/** Shoreline wobble: noise wavelength (share of a cell, capped), amplitude, fade near L = 0. */
const SHORE_WAVE_SHARE = 0.3;
const SHORE_WAVE_MAX_M = 400;
const SHORE_NOISE_SHARE = 0.35;
const SHORE_NOISE_FADE_L = 0.2;

/** Smooth 2-D value noise in [0, 1). */
function valueNoise2(seed: number, x: number, y: number): number {
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = x - x0;
  const fy = y - y0;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const a = toUnit(hash2(seed, x0, y0));
  const b = toUnit(hash2(seed, x0 + 1, y0));
  const c = toUnit(hash2(seed, x0, y0 + 1));
  const d = toUnit(hash2(seed, x0 + 1, y0 + 1));
  const top = a + (b - a) * sx;
  const bot = c + (d - c) * sx;
  return top + (bot - top) * sy;
}

/** Smooth 2-D value noise in [0, 1) periodic in x modulo `periodS` (continuous across block & wrap seams). */
function valueNoise2Periodic(seed: number, x: number, y: number, periodS: number): number {
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = x - x0;
  const fy = y - y0;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const wx0 = floorMod(x0, periodS);
  const wx1 = wx0 + 1 === periodS ? 0 : wx0 + 1;
  const a = toUnit(hash2(seed, wx0, y0));
  const b = toUnit(hash2(seed, wx1, y0));
  const c = toUnit(hash2(seed, wx0, y0 + 1));
  const d = toUnit(hash2(seed, wx1, y0 + 1));
  const top = a + (b - a) * sx;
  const bot = c + (d - c) * sx;
  return top + (bot - top) * sy;
}

/** Result slots of `segDistance`. Flow tangent is evaluated lazily only for the winning wet cell. */
const sd = { d: 0, t: 0 };

/**
 * Distance from (rs, ru) to segment k's meandering centre line and the position along it
 * (into `sd`), or false when the place is outside the segment's reach box.
 */
function segDistance(p: ProvinceCarve, k: number, rs: number, ru: number): boolean {
  const ax = p.ax[k] as number;
  const ay = p.ay[k] as number;
  const dx = (p.bx[k] as number) - ax;
  const dy = (p.by[k] as number) - ay;
  const px = rs - ax;
  const py = ru - ay;
  const reach = p.reach[k] as number;
  const minX = Math.min(dx, 0);
  const maxX = Math.max(dx, 0);
  const minY = Math.min(dy, 0);
  const maxY = Math.max(dy, 0);
  if (px < minX - reach || px > maxX + reach || py < minY - reach || py > maxY + reach)
    return false;
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return false;
  const along = (px * dx + py * dy) / len2;
  if (along <= 0) {
    sd.t = 0;
    sd.d = Math.sqrt(px * px + py * py);
  } else if (along >= 1) {
    sd.t = 1;
    const ex = px - dx;
    const ey = py - dy;
    sd.d = Math.sqrt(ex * ex + ey * ey);
  } else {
    const t = along;
    sd.t = t;
    const len = Math.sqrt(len2);
    const cross = (dx * py - dy * px) / len;
    const w = t * (1 - t);
    const m1 = p.m1[k] as number;
    const m2 = p.m2[k] as number;
    const q = 1 - 2 * t;
    const mean = m1 * 4 * w + m2 * 10.392 * w * q;
    const off = cross - mean;
    sd.d = off < 0 ? -off : off;
  }
  return true;
}

/** Unit tangent vector along segment `k` at normalised parameter `t`, matching meandering flow. */
function segFlowDir(
  p: ProvinceCarve,
  k: number,
  t: number,
  out: { flowDx: number; flowDy: number },
): void {
  const dx = (p.bx[k] as number) - (p.ax[k] as number);
  const dy = (p.by[k] as number) - (p.ay[k] as number);
  const len = Math.sqrt(dx * dx + dy * dy);
  if (!(len > 0) || !Number.isFinite(len)) {
    out.flowDx = 0;
    out.flowDy = 0;
    return;
  }
  const ux = dx / len;
  const uy = dy / len;
  if (t <= 0 || t >= 1) {
    out.flowDx = ux;
    out.flowDy = uy;
    return;
  }
  const w = t * (1 - t);
  const q = 1 - 2 * t;
  const slope = (p.m1[k] as number) * 4 * q + (p.m2[k] as number) * 10.392 * (q * q - 2 * w);
  const tx = len * ux - slope * uy;
  const ty = len * uy + slope * ux;
  const tl = Math.sqrt(tx * tx + ty * ty);
  if (!(tl > 0) || !Number.isFinite(tl)) {
    out.flowDx = ux;
    out.flowDy = uy;
    return;
  }
  out.flowDx = tx / tl;
  out.flowDy = ty / tl;
}

/** Lakeness result slots of `lakeAt`: lake index (or -1), and metres outward from the shore. */
const la = { lake: -1, x: 0 };
const lk = [0, 0, 0, 0];
const wk = [0, 0, 0, 0];
/** Scratch for the cross-block 2x2 fine lake stencil (zero allocation per sample). */
const flHas = new Uint8Array(4);
const flLevel = new Float64Array(4);
const flDepth = new Float64Array(4);
const flDry = new Uint8Array(4);
const flDone = new Uint8Array(4);

/** Look up the leaf block at `(bi, bj)` inside a `FineCarveGrid`, or `null` if outside. */
function fineGridBlockAt(fg: FineCarveGrid, bi: number, bj: number): ProvinceCarve | null {
  const row = bj - fg.bj0;
  if (row < 0 || row >= fg.rows) return null;
  let col = bi - fg.bi0;
  if (col < 0 || col >= fg.blocksAround) {
    col = floorMod(col, fg.blocksAround);
  }
  if (col >= fg.cols) return null;
  return fg.blocks[row * fg.cols + col] ?? null;
}

/** Populate one slot `c` of the 2x2 cross-block lake stencil from block `p` cell `cellIdx`. */
function fillFineLakeCorner(p: ProvinceCarve, cellIdx: number, c: number): boolean {
  const lid = p.lakeIndex[cellIdx] as number;
  if (lid === 0xffff) {
    flHas[c] = 0;
    return false;
  }
  flHas[c] = 1;
  flLevel[c] = p.lakeLevel[lid] as number;
  flDepth[c] = p.lakeDepth[lid] as number;
  flDry[c] = p.lakeDry[lid] as number;
  return true;
}

/** Reusable per-sample accumulator for `evalSegmentsInBlock` (zero closure allocations). */
interface CarveSampleState {
  m: number;
  wetSeg: number;
  wetBlock: ProvinceCarve | null;
  wetScore: number;
  wetT: number;
  flowDx: number;
  flowDy: number;
  wetFaded: boolean;
}

const cw: CarveSampleState = {
  m: 0,
  wetSeg: -1,
  wetBlock: null,
  wetScore: Number.POSITIVE_INFINITY,
  wetT: 0,
  flowDx: 0,
  flowDy: 0,
  wetFaded: false,
};

function resetCarveSampleState(): void {
  cw.m = 0;
  cw.wetSeg = -1;
  cw.wetBlock = null;
  cw.wetScore = Number.POSITIVE_INFINITY;
  cw.wetT = 0;
  cw.wetFaded = false;
}

function evalSegmentsInBlock(
  p: ProvinceCarve,
  rs: number,
  ru: number,
  b: number,
  wantInfo: boolean,
): void {
  if (p.count === 0) return;
  const ci = Math.floor(rs / p.cellM);
  const cj = Math.floor(ru / p.cellM);
  const pad = p.bucketPad ?? 0;
  const bci = ci + pad;
  const bcj = cj + pad;
  const bnx = p.nx + 2 * pad;
  const bny = p.ny + 2 * pad;
  if (bci < 0 || bcj < 0 || bci >= bnx || bcj >= bny) return;
  const bcell = bcj * bnx + bci;
  const s0 = p.bucketStart[bcell] as number;
  const s1 = p.bucketStart[bcell + 1] as number;
  if (s0 >= s1) return;

  let m = cw.m;
  if (s1 - s0 + m + 2 > cutA.length) ensureScratch(s1 - s0 + m + 2);
  for (let q = s0; q < s1; q++) {
    const k = p.bucketItems[q] as number;
    if (!segDistance(p, k, rs, ru)) continue;
    const d = sd.d;
    const t = sd.t;
    const valley = p.valley[k] as number;
    const hw = lerp(p.ha[k] as number, p.hb[k] as number, t);
    const plateau = bankPlateauM(hw);
    if (d >= valley && d >= hw + plateau + LEVEE_REACH_M) continue;

    const S = lerp(p.sa[k] as number, p.sb[k] as number, t);
    const D = lerp(p.da[k] as number, p.db[k] as number, t);
    const flags = p.flags[k] as number;
    let fade = 0;
    if ((flags & SEG_FADE_OUT) !== 0) fade = smoothstep(0.3, 0.55, t);
    else if ((flags & SEG_FADE_IN) !== 0) fade = 1 - smoothstep(0.45, 0.7, t);

    let V: number;
    if (d < hw) {
      const r = d / hw;
      V = S - D * (1 - r * r);
    } else {
      V = S + VALLEY_FLOOR_SLOPE * (d - hw);
    }
    const r0 = hw + 0.15 * (valley - hw);
    const tw = valley > r0 ? smoothstep(r0, valley, d) : d >= valley ? 1 : 0;
    let h = tw >= 1 ? b : V + (b - V) * tw;
    if (fade > 0 && h > b) h -= (h - b) * fade;
    if (d > hw) {
      const x = d - hw;
      let lev =
        S +
        Math.min(BANK_INNER_SLOPE * x, BANK_M) -
        LEVEE_SLOPE * (x > plateau ? x - plateau : 0) -
        SINK_M * smoothstep(plateau + 0.5 * LEVEE_REACH_M, plateau + LEVEE_REACH_M, x);
      if (fade > 0) lev -= SINK_M * fade;
      if (lev > h) h = lev;
    }
    const bw = Math.max(0.5 * hw, DAMP_MIN_M);
    cutA[m] = h < b ? b - h : 0;
    raiseA[m] = h > b ? h - b : 0;
    dampA[m] = d < hw ? 1 : 1 - smoothstep(hw, hw + bw, d);
    m++;

    // A reach running into (or out of) a sea or lake gives way to it where that water
    // covers the bed (see the end); until then the channel stays wet.
    if (wantInfo && d < hw && (flags & SEG_DRY) === 0) {
      const score = d / hw;
      if (score < cw.wetScore) {
        cw.wetScore = score;
        cw.wetSeg = k;
        cw.wetBlock = p;
        cw.wetT = t;
        cw.wetFaded = fade >= 0.5;
      }
    }
  }
  cw.m = m;
}

/** The lake whose shore field covers (rs, ru) in province p, into `la`; false if none. */
function lakeAt(p: ProvinceCarve, rs: number, ru: number): boolean {
  const fx = rs / p.cellM - 0.5;
  const fy = ru / p.cellM - 0.5;
  const i0 = Math.floor(fx);
  const j0 = Math.floor(fy);
  if (i0 < -1 || j0 < -1 || i0 >= p.nx || j0 >= p.ny) return false;
  const near =
    i0 >= 0 && j0 >= 0 ? (p.lakeNear[j0 * p.nx + i0] as number) : lakeNearEdge(p, i0, j0);
  if (near === 0) return false;
  const tx = fx - i0;
  const ty = fy - j0;
  wk[0] = (1 - tx) * (1 - ty);
  wk[1] = tx * (1 - ty);
  wk[2] = (1 - tx) * ty;
  wk[3] = tx * ty;
  let bestW = -1;
  let lake = -1;
  for (let c = 0; c < 4; c++) {
    const ii = i0 + (c & 1);
    const jj = j0 + (c >> 1);
    const id =
      ii >= 0 && jj >= 0 && ii < p.nx && jj < p.ny
        ? (p.lakeIndex[jj * p.nx + ii] as number)
        : 0xffff;
    lk[c] = id;
    const w = wk[c] as number;
    if (id !== 0xffff && (w > bestW || (w === bestW && id < lake))) {
      bestW = w;
      lake = id;
    }
  }
  if (lake < 0) return false;
  let L = 0;
  for (let c = 0; c < 4; c++) if (lk[c] === lake) L += wk[c] as number;
  if (L <= 0) return false;
  la.lake = lake;
  // The lattice field alone gives straight shores along cell edges: wobble the shoreline with
  // value noise, fading to nothing where the field ends (L -> 0) so the edge stays smooth.
  const wave = Math.min(SHORE_WAVE_SHARE * p.cellM, SHORE_WAVE_MAX_M);
  const n = valueNoise2(p.provinceId ^ 0x6c61_6b65, rs / wave, ru / wave) * 2 - 1;
  const fadeEdge = L < SHORE_NOISE_FADE_L ? L / SHORE_NOISE_FADE_L : 1;
  la.x = (0.5 - L) * p.cellM + n * fadeEdge * SHORE_NOISE_SHARE * wave * 2;
  return true;
}

/**
 * The carved ground at absolute `sAbs` (= ts0 * 64 + s), `u`, given the uncarved `base`
 * height, using a set gathered for a region containing the place. Fills `info` if given
 * (the water at the place, judged against the carved ground).
 */
export function carveInSet(
  set: CarveSet,
  sAbs: number,
  u: number,
  base: number,
  gullies: boolean,
  info: WaterInfo | null,
): number {
  const ctx = set && typeof set === 'object' ? set.ctx : null;
  if (
    ctx === null ||
    !ctx.spec ||
    !Number.isFinite(ctx.spec.circumferenceM) ||
    ctx.spec.circumferenceM <= 0 ||
    !Number.isFinite(sAbs) ||
    !Number.isFinite(u) ||
    !Number.isFinite(base)
  ) {
    if (info) {
      info.kind = WATER_KIND_IDS.none;
      info.surfaceM = Number.NaN;
      info.flowS = 0;
      info.flowU = 0;
    }
    return base;
  }
  const C = ctx.spec.circumferenceM;
  const provinces = set.provinces;
  const np = provinces.length;
  const fg = set.fineGrid;

  if (np === 0 && !fg) {
    if (info) {
      if (base < ctx.waterLevelM) {
        info.kind = WATER_KIND_IDS.sea;
        info.surfaceM = ctx.waterLevelM;
      } else {
        info.kind = WATER_KIND_IDS.none;
        info.surfaceM = Number.NaN;
      }
      info.flowS = 0;
      info.flowU = 0;
    }
    return base;
  }

  // Gullies first: they follow the flow direction of the lattice cell the place is in.
  let b = base;
  if (gullies) {
    if (fg && fg.cols > 0 && fg.rows > 0) {
      const sw = floorMod(sAbs, C);
      const uIn = interiorRimU(u, ctx.halfWidthM);
      const p = fineGridBlockAt(fg, Math.floor(sw / fg.blockM), Math.floor(uIn / fg.blockM));
      if (p) {
        const rs = relS(p, sw, C);
        const ru = uIn - p.originU;
        const ci = Math.floor(rs / p.cellM);
        const cj = Math.floor(ru / p.cellM);
        if (ci >= 0 && cj >= 0 && ci < p.nx && cj < p.ny) {
          const cell = cj * p.nx + ci;
          const dir = p.gullyDir[cell] as number;
          if (dir !== 255) {
            const g = gullyDepth(p, cell, dir, rs, ru);
            if (g > 0) b = base - g;
          }
        }
      }
    } else {
      for (let pi = 0; pi < np; pi++) {
        const p = provinces[pi] as ProvinceCarve;
        const rs = relS(p, sAbs, C);
        const ru = u - p.originU;
        const ci = Math.floor(rs / p.cellM);
        const cj = Math.floor(ru / p.cellM);
        if (ci < 0 || cj < 0 || ci >= p.nx || cj >= p.ny) continue;
        const cell = cj * p.nx + ci;
        const dir = p.gullyDir[cell] as number;
        if (dir === 255) continue;
        const g = gullyDepth(p, cell, dir, rs, ru);
        if (g > 0) b = base - g;
        break;
      }
    }
  }

  resetCarveSampleState();
  let lakeWetLevel = Number.NaN;
  const wantInfo = info !== null;

  if (fg) {
    if (fg.cols > 0 && fg.rows > 0 && (fg.hasSegments || fg.hasLakes)) {
      const sw = sAbs >= 0 && sAbs < C ? sAbs : floorMod(sAbs, C);
      const blockM = fg.blockM;
      const cellM = fg.cellM;
      // Only the 1–4 leaf blocks whose 1-cell halo overlaps `(sw, u)` can contribute segments.
      if (fg.hasSegments) {
        const biMin = Math.floor((sw - cellM) / blockM);
        const biMax = Math.floor((sw + cellM) / blockM);
        const bjMin = Math.floor((u - cellM) / blockM);
        const bjMax = Math.floor((u + cellM) / blockM);
        if (biMin === biMax && bjMin === bjMax) {
          const p = fineGridBlockAt(fg, biMin, bjMin);
          if (p && p.count > 0) {
            evalSegmentsInBlock(p, relS(p, sw, C), u - p.originU, b, wantInfo);
          }
        } else {
          for (let bj = bjMin; bj <= bjMax; bj++) {
            for (let bi = biMin; bi <= biMax; bi++) {
              const p = fineGridBlockAt(fg, bi, bj);
              if (!p || p.count === 0) continue;
              evalSegmentsInBlock(p, relS(p, sw, C), u - p.originU, b, wantInfo);
            }
          }
        }
      }

      // Cross-block 2x2 bilinear fine lake stencil: shares lake identity `(level, dry)` across
      // block edges, 4-block corners and the s = 0 wrap seam so multi-block lakes never get
      // artificial interior shores.
      if (fg.hasLakes) {
        const subDiv = fg.subDiv;
        const cellsAround = fg.blocksAround * subDiv;
        const fx = sw / cellM - 0.5;
        const fy = u / cellM - 0.5;
        const gi0 = Math.floor(fx);
        const gj0 = Math.floor(fy);
        let anyLake = false;
        const bi0 = Math.floor(gi0 / subDiv);
        const bj0 = Math.floor(gj0 / subDiv);
        const li0 = gi0 - bi0 * subDiv;
        const lj0 = gj0 - bj0 * subDiv;
        if (gi0 >= 0 && gi0 + 1 < cellsAround && li0 < subDiv - 1 && lj0 < subDiv - 1) {
          // Fast path (~88% of grid cells): all 4 stencil corners sit inside one block.
          // If that block has no lakes or `lakeNear` is 0, skip the entire stencil immediately.
          const p = fineGridBlockAt(fg, bi0, bj0);
          if (p && p.lakeLevel.length > 0 && (p.lakeNear[lj0 * p.nx + li0] as number) !== 0) {
            const row0 = lj0 * p.nx + li0;
            const row1 = row0 + p.nx;
            anyLake = fillFineLakeCorner(p, row0, 0);
            anyLake = fillFineLakeCorner(p, row0 + 1, 1) || anyLake;
            anyLake = fillFineLakeCorner(p, row1, 2) || anyLake;
            anyLake = fillFineLakeCorner(p, row1 + 1, 3) || anyLake;
          }
        } else {
          for (let c = 0; c < 4; c++) {
            const giRaw = gi0 + (c & 1);
            const gi = giRaw >= 0 && giRaw < cellsAround ? giRaw : floorMod(giRaw, cellsAround);
            const gj = gj0 + (c >> 1);
            const bi = Math.floor(gi / subDiv);
            const bj = Math.floor(gj / subDiv);
            const p = fineGridBlockAt(fg, bi, bj);
            if (!p || p.lakeLevel.length === 0) {
              flHas[c] = 0;
              continue;
            }
            const li = gi - bi * subDiv;
            const lj = gj - bj * subDiv;
            anyLake = fillFineLakeCorner(p, lj * p.nx + li, c) || anyLake;
          }
        }
        if (anyLake) {
          const tx = fx - gi0;
          const ty = fy - gj0;
          wk[0] = (1 - tx) * (1 - ty);
          wk[1] = tx * (1 - ty);
          wk[2] = (1 - tx) * ty;
          wk[3] = tx * ty;
          flDone[0] = 0;
          flDone[1] = 0;
          flDone[2] = 0;
          flDone[3] = 0;
          const wave = Math.min(SHORE_WAVE_SHARE * cellM, SHORE_WAVE_MAX_M);
          const periodS = Math.max(1, Math.round(C / wave));
          const waveS = C / periodS;
          const n =
            valueNoise2Periodic(ctx.provinceSeed ^ 0x6c61_6b65, sw / waveS, u / wave, periodS) * 2 -
            1;
          const hold = SHORE_HOLD_SHARE * cellM;
          let m = cw.m;
          for (let c = 0; c < 4; c++) {
            if (flHas[c] === 0 || flDone[c] !== 0) continue;
            const level = flLevel[c] as number;
            const dry = flDry[c] as number;
            let L = 0;
            let depthWeighted = 0;
            for (let d = c; d < 4; d++) {
              if (flHas[d] !== 0 && flDone[d] === 0 && flLevel[d] === level && flDry[d] === dry) {
                flDone[d] = 1;
                const w = wk[d] as number;
                L += w;
                depthWeighted += w * (flDepth[d] as number);
              }
            }
            if (L <= 0) continue;
            const dmax = depthWeighted / L;
            const fadeEdge = L < SHORE_NOISE_FADE_L ? L / SHORE_NOISE_FADE_L : 1;
            const x = (0.5 - L) * cellM + n * fadeEdge * SHORE_NOISE_SHARE * wave * 2;
            if (m + 1 > cutA.length) ensureScratch(m + 1);
            let up: number;
            let lo: number;
            if (x >= 0) {
              up = level + SHORE_SLOPE * x;
              lo = level + Math.min(SHORE_SLOPE * x, BANK_M);
            } else {
              const dd = LAKE_BED_SLOPE * -x;
              up = level - Math.min(dd, dmax);
              lo = level - dd;
            }
            const clamped = b < lo ? lo : Math.min(b, up);
            const wBlend = x <= hold ? 0 : smoothstep(hold, 0.5 * cellM, x);
            const h = wBlend >= 1 ? b : clamped + (b - clamped) * wBlend;
            cutA[m] = h < b ? b - h : 0;
            raiseA[m] = h > b ? h - b : 0;
            dampA[m] = x <= 0 ? 1 : 1 - smoothstep(0, DAMP_MIN_M, x);
            m++;
            if (
              info &&
              x < 0 &&
              dry === 0 &&
              (Number.isNaN(lakeWetLevel) || level > lakeWetLevel)
            ) {
              lakeWetLevel = level;
            }
          }
          cw.m = m;
        }
      }
    }
  } else {
    for (let pi = 0; pi < np; pi++) {
      const p = provinces[pi] as ProvinceCarve;
      const rs = relS(p, sAbs, C);
      const ru = u - p.originU;
      evalSegmentsInBlock(p, rs, ru, b, wantInfo);

      // Lakes: bilinear lakeness over the lake cells' centres.
      if (!lakeAt(p, rs, ru)) continue;
      let m = cw.m;
      if (m + 1 > cutA.length) ensureScratch(m + 1);
      const lake = la.lake;
      const level = p.lakeLevel[lake] as number;
      const x = la.x; // metres outward from the shore (negative under water)
      let up: number;
      let lo: number;
      if (x >= 0) {
        up = level + SHORE_SLOPE * x;
        lo = level + Math.min(SHORE_SLOPE * x, BANK_M);
      } else {
        const dd = LAKE_BED_SLOPE * -x;
        const dmax = p.lakeDepth[lake] as number;
        up = level - Math.min(dd, dmax);
        lo = level - dd;
      }
      const clamped = b < lo ? lo : Math.min(b, up);
      const hold = SHORE_HOLD_SHARE * p.cellM;
      const w = x <= hold ? 0 : smoothstep(hold, 0.5 * p.cellM, x);
      const h = w >= 1 ? b : clamped + (b - clamped) * w;
      cutA[m] = h < b ? b - h : 0;
      raiseA[m] = h > b ? h - b : 0;
      dampA[m] = x <= 0 ? 1 : 1 - smoothstep(0, DAMP_MIN_M, x);
      m++;
      cw.m = m;
      if (
        info &&
        x < 0 &&
        (p.lakeDry[lake] as number) === 0 &&
        (Number.isNaN(lakeWetLevel) || level > lakeWetLevel)
      ) {
        lakeWetLevel = level;
      }
    }
  }

  let out = b;
  const mTotal = cw.m;
  if (mTotal > 0) {
    let cut = 0;
    let raise = 0;
    for (let i = 0; i < mTotal; i++) {
      const c = cutA[i] as number;
      if (c > cut) cut = c;
      let r = raiseA[i] as number;
      if (r > 0) {
        for (let j = 0; j < mTotal; j++) if (j !== i) r *= 1 - (dampA[j] as number);
        if (r > raise) raise = r;
      }
    }
    if (cut > 0 || raise > 0) out = b - cut + raise;
  }

  const wb = cw.wetBlock;
  cw.wetBlock = null;
  if (info) {
    info.kind = WATER_KIND_IDS.none;
    info.surfaceM = Number.NaN;
    info.flowS = 0;
    info.flowU = 0;
    const still = out < lakeWetLevel || out < ctx.waterLevelM;
    if (cw.wetSeg >= 0 && wb !== null && !(cw.wetFaded && still)) {
      const S = lerp(wb.sa[cw.wetSeg] as number, wb.sb[cw.wetSeg] as number, cw.wetT);
      if (out < S) {
        const v = lerp(wb.va[cw.wetSeg] as number, wb.vb[cw.wetSeg] as number, cw.wetT);
        segFlowDir(wb, cw.wetSeg, cw.wetT, cw);
        info.kind =
          ((wb.flags[cw.wetSeg] as number) & SEG_RIVER) !== 0
            ? WATER_KIND_IDS.river
            : WATER_KIND_IDS.stream;
        info.surfaceM = S;
        info.flowS = cw.flowDx * v;
        info.flowU = cw.flowDy * v;
        return out;
      }
    }
    if (out < lakeWetLevel) {
      info.kind = WATER_KIND_IDS.lake;
      info.surfaceM = lakeWetLevel;
      return out;
    }
    if (out < ctx.waterLevelM) {
      info.kind = WATER_KIND_IDS.sea;
      info.surfaceM = ctx.waterLevelM;
    }
  }
  return out;
}

/** lakeNear for a stencil hanging off the lattice's low edge. */
function lakeNearEdge(p: ProvinceCarve, i0: number, j0: number): number {
  for (let c = 0; c < 4; c++) {
    const ii = i0 + (c & 1);
    const jj = j0 + (c >> 1);
    if (ii >= 0 && jj >= 0 && ii < p.nx && jj < p.ny && p.lakeIndex[jj * p.nx + ii] !== 0xffff)
      return 1;
  }
  return 0;
}

// ---- single places: a 4x4 (16-slot) cache of 64 m blocks, preventing seam thrash ------

const pointBlockCache = createPointBlockCache(createCarveSet, gatherRegion, clearCarveSet);

/** Carved ground at a normalised place (`ts0` whole tile, `0 <= s < 64`). */
export function carvePoint(
  ctx: RingContext,
  ts0: number,
  s: number,
  u: number,
  base: number,
  gullies: boolean,
  info: WaterInfo | null,
): number {
  const sAbs = ts0 * POINT_BLOCK_M + s;
  if (
    !ctx ||
    typeof ctx !== 'object' ||
    !Number.isFinite(ts0) ||
    !Number.isFinite(s) ||
    !Number.isFinite(sAbs) ||
    !Number.isFinite(u) ||
    !Number.isFinite(base)
  ) {
    if (info) {
      info.kind = WATER_KIND_IDS.none;
      info.surfaceM = Number.NaN;
      info.flowS = 0;
      info.flowU = 0;
    }
    return base;
  }
  const set = pointBlockCache.get(ctx, ts0, u);
  return carveInSet(set, sAbs, u, base, gullies, info);
}

/** Forget all cached 64 m blocks (tests). */
export function resetPointCache(): void {
  pointBlockCache.reset();
}

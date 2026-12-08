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
import { gatherFineCarves } from '../fine/carve.ts';
import { needsFineLattice } from '../fine/sublattice.ts';
import {
  PROVINCE_ROW_MAX,
  PROVINCE_ROW_MIN,
  provinceIdOf,
  unitS,
  unitU,
} from '../network/province.ts';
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
}

export function createCarveSet(): CarveSet {
  return { ctx: null, provinces: [] };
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
  set.ctx = ctx;
  set.provinces.length = 0;
  if (needsFineLattice(ctx)) {
    gatherFineCarves(ctx, sMid, halfS, u0, u1, set.provinces);
    return;
  }
  const C = ctx.spec.circumferenceM;
  const Ls = unitS(ctx);
  const Lu = unitU(ctx);
  const minUnit = Math.min(Ls, Lu);
  const halfU = (u1 - u0) * 0.5;
  const uMid = u0 + halfU;
  const rUnits = (Math.sqrt(halfS * halfS + halfU * halfU) + gatherRadiusM(ctx)) / minUnit;
  const x = floorMod(sMid, C) / Ls;
  const half = ctx.halfWidthM;
  const y = (uMid < -half ? -half : Math.min(uMid, half)) / Lu;
  const k = 1 + Math.ceil(rUnits);
  const ix = Math.floor(x);
  const iy = Math.floor(y);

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
    const p = provinceCarve(ctx, id);
    const rs = relS(p, sMid, C);
    const cM = p.cellM;
    if (
      Math.floor((rs + halfS) / cM) < -1 ||
      Math.floor((rs - halfS) / cM) > p.nx ||
      Math.floor((u1 - p.originU) / cM) < -1 ||
      Math.floor((u0 - p.originU) / cM) > p.ny
    ) {
      continue;
    }
    set.provinces.push(p);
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

/** Result slots of `segDistance`. */
const sd = { d: 0, t: 0, ex: 0, ey: 0 };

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
  const len = Math.sqrt(len2);
  sd.ex = dx / len;
  sd.ey = dy / len;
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
    const cross = (dx * py - dy * px) / len;
    const w = t * (1 - t);
    const m1 = p.m1[k] as number;
    const m2 = p.m2[k] as number;
    const q = 1 - 2 * t;
    const mean = m1 * 4 * w + m2 * 10.392 * w * q;
    const off = cross - mean;
    sd.d = off < 0 ? -off : off;
    // Flow follows the meander: tangent = d/dt (a + t d + mean(t) n), n = (-ey, ex).
    const slope = m1 * 4 * q + m2 * 10.392 * (q * q - 2 * w);
    const tx = len * sd.ex - slope * sd.ey;
    const ty = len * sd.ey + slope * sd.ex;
    const tl = Math.sqrt(tx * tx + ty * ty);
    sd.ex = tx / tl;
    sd.ey = ty / tl;
  }
  return true;
}

/** Lakeness result slots of `lakeAt`: lake index (or -1), and metres outward from the shore. */
const la = { lake: -1, x: 0 };
const lk = [0, 0, 0, 0];
const wk = [0, 0, 0, 0];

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
  const ctx = set.ctx as RingContext;
  const C = ctx.spec.circumferenceM;
  const provinces = set.provinces;
  const np = provinces.length;

  // Gullies first: they follow the flow direction of the lattice cell the place is in.
  let b = base;
  if (gullies) {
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

  let m = 0;
  let wetSeg = -1;
  let wetProv = -1;
  let wetScore = Number.POSITIVE_INFINITY;
  let wetT = 0;
  let wetDx = 0;
  let wetDy = 0;
  let wetFaded = false;
  let lakeWet = -1;
  let lakeWetProv = -1;

  for (let pi = 0; pi < np; pi++) {
    const p = provinces[pi] as ProvinceCarve;
    const rs = relS(p, sAbs, C);
    const ru = u - p.originU;
    const ci = Math.floor(rs / p.cellM);
    const cj = Math.floor(ru / p.cellM);
    const inLattice = ci >= 0 && cj >= 0 && ci < p.nx && cj < p.ny;
    const cell = cj * p.nx + ci;
    const s0 = inLattice ? (p.bucketStart[cell] as number) : 0;
    const s1 = inLattice ? (p.bucketStart[cell + 1] as number) : 0;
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
      if (info && d < hw && (flags & SEG_DRY) === 0) {
        const score = d / hw;
        if (score < wetScore) {
          wetScore = score;
          wetSeg = k;
          wetProv = pi;
          wetT = t;
          wetFaded = fade >= 0.5;
          wetDx = sd.ex;
          wetDy = sd.ey;
        }
      }
    }

    // Lakes: bilinear lakeness over the lake cells' centres.
    if (!lakeAt(p, rs, ru)) continue;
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
    if (info && x < 0 && (p.lakeDry[lake] as number) === 0 && lakeWet < 0) {
      lakeWet = lake;
      lakeWetProv = pi;
    }
  }

  let out = b;
  if (m > 0) {
    let cut = 0;
    let raise = 0;
    for (let i = 0; i < m; i++) {
      const c = cutA[i] as number;
      if (c > cut) cut = c;
      let r = raiseA[i] as number;
      if (r > 0) {
        for (let j = 0; j < m; j++) if (j !== i) r *= 1 - (dampA[j] as number);
        if (r > raise) raise = r;
      }
    }
    if (cut > 0 || raise > 0) out = b - cut + raise;
  }

  if (info) {
    info.kind = WATER_KIND_IDS.none;
    info.surfaceM = Number.NaN;
    info.flowS = 0;
    info.flowU = 0;
    const lakeLevel =
      lakeWet >= 0
        ? ((provinces[lakeWetProv] as ProvinceCarve).lakeLevel[lakeWet] as number)
        : Number.NaN;
    const still = out < lakeLevel || out < ctx.waterLevelM;
    if (wetSeg >= 0 && !(wetFaded && still)) {
      const p = provinces[wetProv] as ProvinceCarve;
      const S = lerp(p.sa[wetSeg] as number, p.sb[wetSeg] as number, wetT);
      if (out < S) {
        const v = lerp(p.va[wetSeg] as number, p.vb[wetSeg] as number, wetT);
        info.kind =
          ((p.flags[wetSeg] as number) & SEG_RIVER) !== 0
            ? WATER_KIND_IDS.river
            : WATER_KIND_IDS.stream;
        info.surfaceM = S;
        info.flowS = wetDx * v;
        info.flowU = wetDy * v;
        return out;
      }
    }
    if (out < lakeLevel) {
      info.kind = WATER_KIND_IDS.lake;
      info.surfaceM = lakeLevel;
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

// ---- single places: a set per 64 m block, kept while queries stay in the block ----------

const pointSet = createCarveSet();
let pointCtx: RingContext | null = null;
let pointTs0 = Number.NaN;
let pointUb = Number.NaN;

/** Block size for single-place queries: one level-0 tile. */
const BLOCK_M = 64;

function pointSetFor(ctx: RingContext, ts0: number, u: number): CarveSet {
  const ub = Math.floor(u / BLOCK_M);
  if (pointCtx !== ctx || pointTs0 !== ts0 || pointUb !== ub) {
    gatherRegion(
      ctx,
      ts0 * BLOCK_M + BLOCK_M * 0.5,
      BLOCK_M * 0.5,
      ub * BLOCK_M,
      (ub + 1) * BLOCK_M,
      pointSet,
    );
    pointCtx = ctx;
    pointTs0 = ts0;
    pointUb = ub;
  }
  return pointSet;
}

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
  const set = pointSetFor(ctx, ts0, u);
  return carveInSet(set, ts0 * BLOCK_M + s, u, base, gullies, info);
}

/** Forget the cached block (tests). */
export function resetPointCache(): void {
  pointCtx = null;
}

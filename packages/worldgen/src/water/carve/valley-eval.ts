// Segment, lake, and delta-combination evaluation for water carving.
import { floorMod } from '@arcward/core';
import { lerp, smoothstep } from '@arcward/detmath';
import { hash2, toUnit } from '@arcward/rng';
import type { RingContext } from '../../context/ring-context.ts';
import type { FineCarveGrid } from '../fine/carve.ts';
import {
  bankPlateauM,
  LEVEE_REACH_M,
  type ProvinceCarve,
  SEG_DRY,
  SEG_FADE_IN,
  SEG_FADE_OUT,
} from './prepare.ts';
import {
  BANK_INNER_SLOPE,
  BANK_M,
  DAMP_MIN_M,
  LAKE_BED_SLOPE,
  LEVEE_SLOPE,
  SHORE_HOLD_SHARE,
  SHORE_NOISE_FADE_L,
  SHORE_NOISE_SHARE,
  SHORE_SLOPE,
  SHORE_WAVE_MAX_M,
  SHORE_WAVE_SHARE,
  SINK_M,
  VALLEY_FLOOR_SLOPE,
} from './valley-types.ts';

// Reusable scratch across all contributors at a sample (zero per-sample allocation).
let cutA = new Float64Array(64);
let raiseA = new Float64Array(64);
let dampA = new Float64Array(64);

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
export function segFlowDir(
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
export function fineGridBlockAt(fg: FineCarveGrid, bi: number, bj: number): ProvinceCarve | null {
  const row = bj - fg.bj0;
  if (row < 0 || row >= fg.rows) return null;
  let col = bi - fg.bi0;
  if (col < 0 || col >= fg.blocksAround) {
    col = floorMod(col, fg.blocksAround);
  }
  if (col >= fg.cols) return null;
  return fg.blocks[row * fg.cols + col] ?? null;
}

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

/** Reusable per-sample accumulator (zero closure allocations). */
interface CarveSampleState {
  m: number;
  wetSeg: number;
  wetBlock: ProvinceCarve | null;
  wetScore: number;
  wetT: number;
  flowDx: number;
  flowDy: number;
  wetFaded: boolean;
  lakeWetLevel: number;
}

export const cw: CarveSampleState = {
  m: 0,
  wetSeg: -1,
  wetBlock: null,
  wetScore: Number.POSITIVE_INFINITY,
  wetT: 0,
  flowDx: 0,
  flowDy: 0,
  wetFaded: false,
  lakeWetLevel: Number.NaN,
};

export function resetCarveSampleState(): void {
  cw.m = 0;
  cw.wetSeg = -1;
  cw.wetBlock = null;
  cw.wetScore = Number.POSITIVE_INFINITY;
  cw.wetT = 0;
  cw.wetFaded = false;
  cw.lakeWetLevel = Number.NaN;
}

/** Evaluate all river/stream segments in block `p` overlapping `(rs, ru)`. */
export function evalSegmentsInBlock(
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
    const baseDamp = d < hw ? 1 : 1 - smoothstep(hw, hw + bw, d);
    dampA[m] = fade > 0 ? baseDamp * (1 - fade) : baseDamp;
    m++;

    // A reach running into (or out of) a sea or lake gives way to it where that water
    // covers the bed; until then the channel stays wet.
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

function pushLakeContribution(
  b: number,
  cellM: number,
  level: number,
  dmax: number,
  x: number,
  dry: number,
  wantInfo: boolean,
): void {
  const m = cw.m;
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
  const hold = SHORE_HOLD_SHARE * cellM;
  const wBlend = x <= hold ? 0 : smoothstep(hold, 0.5 * cellM, x);
  const h = wBlend >= 1 ? b : clamped + (b - clamped) * wBlend;
  cutA[m] = h < b ? b - h : 0;
  raiseA[m] = h > b ? h - b : 0;
  dampA[m] = x <= 0 ? 1 : 1 - smoothstep(0, DAMP_MIN_M, x);
  cw.m = m + 1;
  if (
    wantInfo &&
    x < 0 &&
    dry === 0 &&
    (Number.isNaN(cw.lakeWetLevel) || level > cw.lakeWetLevel)
  ) {
    cw.lakeWetLevel = level;
  }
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
 * Cross-block 2x2 bilinear fine lake stencil: shares lake identity `(level, dry)` across
 * block edges, 4-block corners and the s = 0 wrap seam so multi-block lakes never get
 * artificial interior shores.
 */
export function evalFineLakes(
  ctx: RingContext,
  fg: FineCarveGrid,
  C: number,
  sw: number,
  u: number,
  b: number,
  wantInfo: boolean,
): void {
  const cellM = fg.cellM;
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
  if (!anyLake) return;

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
    valueNoise2Periodic(ctx.provinceSeed ^ 0x6c61_6b65, sw / waveS, u / wave, periodS) * 2 - 1;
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
    pushLakeContribution(b, cellM, level, dmax, x, dry, wantInfo);
  }
}

/** Evaluate coarse-province lake lakeness at `(rs, ru)` and record its delta if active. */
export function evalCoarseLake(
  p: ProvinceCarve,
  rs: number,
  ru: number,
  b: number,
  wantInfo: boolean,
): void {
  if (!lakeAt(p, rs, ru)) return;
  const lake = la.lake;
  pushLakeContribution(
    b,
    p.cellM,
    p.lakeLevel[lake] as number,
    p.lakeDepth[lake] as number,
    la.x,
    p.lakeDry[lake] as number,
    wantInfo,
  );
}

/** Combine all accumulated cuts and damped raises against base elevation `b`. */
export function combineCarveDeltas(b: number): number {
  const mTotal = cw.m;
  if (mTotal <= 0) return b;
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
  return cut > 0 || raise > 0 ? b - cut + raise : b;
}

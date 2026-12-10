// Small streams and gullies inside one lattice cell (design 35, "Local scale"): a direct
// formula with no neighbour lookups. Parallel gullies follow the cell's flow direction with a
// meander from value noise, come and go along their length, and fade out near the cell's
// edges so neighbouring cells with other directions meet smoothly.
//
// They are dry: their beds follow the fine terrain, which the network does not see, so water
// in them could run uphill. The channels the network marks as streams carry the water.
import { smoothstep } from '@arcward/detmath';
import { hash2, toUnit } from '@arcward/rng';
import type { ProvinceCarve } from './prepare.ts';

/** Deepest a gully cuts, metres. Coarse tile levels leave gullies out (see layers.ts). */
export const GULLY_DEPTH_M = 0.8;
/** Gully half-width, metres. */
const GULLY_HALF_M = 2.5;
/** Distance between neighbouring gullies, metres. */
const GULLY_SPACING_M = 160;
/** Meander: wavelength and amplitude (share of the spacing). */
const MEANDER_WAVE_M = 90;
const MEANDER_SHARE = 0.18;
/** Gullies come and go along their length over about this distance, metres. */
const RUN_WAVE_M = 320;
/** Fade-out band at the cell's edges, metres (or a share of small cells). */
const EDGE_FADE_M = 120;

const INV_SQRT2 = Math.SQRT1_2;
const DI = [1, 1, 0, -1, -1, -1, 0, 1] as const;
const DJ = [0, 1, 1, 1, 0, -1, -1, -1] as const;

/** Smooth value noise in one dimension, in [0, 1). */
function vnoise(seed: number, line: number, x: number): number {
  const x0 = Math.floor(x);
  const f = x - x0;
  const a = toUnit(hash2(seed, line, x0));
  const b = toUnit(hash2(seed, line, x0 + 1));
  const s = f * f * (3 - 2 * f);
  return a + (b - a) * s;
}

// Exact memo of the last jitter and meander lattice values. Neighbouring tile samples share a
// cell, a gully line and (mostly) a meander lattice step, so these repeat far more often than not.
let memoJitterSeed = 0;
let memoJitterLine = 0;
let memoJitterValid = false;
let memoJitter = 0;
let memoMeanderSeed = 0;
let memoMeanderLine = 0;
let memoMeanderX0 = 0;
let memoMeanderValid = false;
let memoMeanderA = 0;
let memoMeanderB = 0;

function gullyJitter(seed: number, line: number): number {
  if (!memoJitterValid || memoJitterSeed !== seed || memoJitterLine !== line) {
    memoJitter = (toUnit(hash2(seed, line, 7)) - 0.5) * 0.4;
    memoJitterSeed = seed;
    memoJitterLine = line;
    memoJitterValid = true;
  }
  return memoJitter;
}

/** `vnoise(seed, line, x)`, bit-identical, reusing the last lattice pair when it repeats. */
function meanderNoise(seed: number, line: number, x: number): number {
  const x0 = Math.floor(x);
  if (
    !memoMeanderValid ||
    memoMeanderSeed !== seed ||
    memoMeanderLine !== line ||
    memoMeanderX0 !== x0
  ) {
    memoMeanderA = toUnit(hash2(seed, line, x0));
    memoMeanderB = toUnit(hash2(seed, line, x0 + 1));
    memoMeanderSeed = seed;
    memoMeanderLine = line;
    memoMeanderX0 = x0;
    memoMeanderValid = true;
  }
  const f = x - x0;
  const s = f * f * (3 - 2 * f);
  return memoMeanderA + (memoMeanderB - memoMeanderA) * s;
}

/**
 * Exact early-out bounds. `centre = (line + 0.5 + jitter + mean) * spacing` with
 * `jitter` in [-0.2, 0.2) and `mean` in [-MEANDER_SHARE, MEANDER_SHARE), so a gully can only be
 * within `GULLY_HALF_M` of `c` when `c` lies inside these bands; outside them `gullyDepth` is 0
 * whatever the hashes say. The margin absorbs floating-point rounding (metres).
 */
const BOUND_MARGIN_M = 1e-3;
const ANY_LO_M = (0.5 - 0.2 - MEANDER_SHARE) * GULLY_SPACING_M - GULLY_HALF_M - BOUND_MARGIN_M;
const ANY_HI_M = (0.5 + 0.2 + MEANDER_SHARE) * GULLY_SPACING_M + GULLY_HALF_M + BOUND_MARGIN_M;
const MEANDER_REACH_M = MEANDER_SHARE * GULLY_SPACING_M + GULLY_HALF_M + BOUND_MARGIN_M;

/**
 * How deep the gullies cut at a place, metres (0 away from them). `rs`, `ru` are metres
 * from the province lattice origin; `cell` contains them; `dir` is its flow direction code.
 */
export function gullyDepth(
  p: ProvinceCarve,
  cell: number,
  dir: number,
  rs: number,
  ru: number,
): number {
  if (
    !p ||
    !Number.isInteger(dir) ||
    dir < 0 ||
    dir >= 8 ||
    !Number.isFinite(rs) ||
    !Number.isFinite(ru) ||
    !Number.isFinite(p.cellM) ||
    p.cellM <= 0 ||
    !Number.isInteger(p.nx) ||
    p.nx <= 0
  ) {
    return 0;
  }
  const cM = p.cellM;
  const i = cell % p.nx;
  const j = (cell - i) / p.nx;
  const lx = rs - i * cM;
  const ly = ru - j * cM;
  const diag = (dir & 1) === 1;
  const ex = diag ? (DI[dir] as number) * INV_SQRT2 : (DI[dir] as number);
  const ey = diag ? (DJ[dir] as number) * INV_SQRT2 : (DJ[dir] as number);
  const a = lx * ex + ly * ey; // along the flow
  const c = lx * -ey + ly * ex; // across it
  const line = Math.floor(c / GULLY_SPACING_M);
  const safeBounds = c > -1e9 && c < 1e9;
  // No gully line can come within reach of `c` outside this band of its spacing cell.
  if (safeBounds) {
    const cInLine = c - line * GULLY_SPACING_M;
    if (cInLine <= ANY_LO_M || cInLine >= ANY_HI_M) return 0;
  }
  const seed = (p.provinceId * 0x9e37_79b1 + cell) | 0;
  const jitter = gullyJitter(seed, line);
  // With the jitter known, the meander alone moves the centre by under `MEANDER_SHARE` spacings.
  if (safeBounds) {
    const unmeandered = (line + 0.5 + jitter) * GULLY_SPACING_M;
    const roughOff = c - unmeandered;
    if (roughOff >= MEANDER_REACH_M || roughOff <= -MEANDER_REACH_M) return 0;
  }
  // The cell-edge fade (cheap, but needs a smoothstep) only matters for places near a gully, so it
  // runs after the hash-free and one-hash rejections above; each path returns 0 either way.
  let edge = lx;
  if (cM - lx < edge) edge = cM - lx;
  if (ly < edge) edge = ly;
  if (cM - ly < edge) edge = cM - ly;
  const band = Math.min(EDGE_FADE_M, 0.15 * cM);
  if (!(edge > 0) || !(band > 0)) return 0;
  const e = smoothstep(0, band, edge);
  if (!(e > 0)) return 0;
  const mean = (meanderNoise(seed ^ 0x51ed, line, a / MEANDER_WAVE_M) - 0.5) * 2 * MEANDER_SHARE;
  const centre = (line + 0.5 + jitter + mean) * GULLY_SPACING_M;
  const off = c - centre;
  const d = off < 0 ? -off : off;
  if (d >= GULLY_HALF_M) return 0;
  const run = smoothstep(0.4, 0.65, vnoise(seed ^ 0x2b7e, line, a / RUN_WAVE_M));
  if (run <= 0) return 0;
  const r = d / GULLY_HALF_M;
  const prof = (1 - r * r) * (1 - r * r);
  return GULLY_DEPTH_M * e * run * prof;
}

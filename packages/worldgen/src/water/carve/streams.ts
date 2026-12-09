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
  let edge = lx;
  if (cM - lx < edge) edge = cM - lx;
  if (ly < edge) edge = ly;
  if (cM - ly < edge) edge = cM - ly;
  const band = Math.min(EDGE_FADE_M, 0.15 * cM);
  if (!(edge > 0) || !(band > 0)) return 0;
  const e = smoothstep(0, band, edge);
  if (!(e > 0)) return 0;

  const diag = (dir & 1) === 1;
  const ex = diag ? (DI[dir] as number) * INV_SQRT2 : (DI[dir] as number);
  const ey = diag ? (DJ[dir] as number) * INV_SQRT2 : (DJ[dir] as number);
  const a = lx * ex + ly * ey; // along the flow
  const c = lx * -ey + ly * ex; // across it
  const line = Math.floor(c / GULLY_SPACING_M);
  const seed = (p.provinceId * 0x9e37_79b1 + cell) | 0;
  const jitter = (toUnit(hash2(seed, line, 7)) - 0.5) * 0.4;
  const mean = (vnoise(seed ^ 0x51ed, line, a / MEANDER_WAVE_M) - 0.5) * 2 * MEANDER_SHARE;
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

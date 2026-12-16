// Per-tile hoisted river/gully carving evaluator for Pass-2 plant placement (#6903).
import { floorMod } from '@arcward/detmath';
import { hash2 } from '@arcward/rng';
import type { RingContext } from '../../context/ring-context.ts';
import type { ProvinceCarve } from '../../water/carve/prepare.ts';
import { gullyDepth } from '../../water/carve/streams.ts';
import type { CarveSet } from '../../water/carve/valley.ts';
import type { LifePass2Kernel } from '../wasm/runtime.ts';

/**
 * Tile-level carving fast-path state derived once per tile from `CarveSet`:
 * - `mode = 0`: full `carveInSet` (tile overlaps a segment reach box, lake corner, or wrap seam).
 * - `mode = 1`: dry upland, zero segments, zero lakes, zero gullies (`carve = base`).
 * - `mode = 2`: dry upland, single gully cell covering the entire padded `258 m x 258 m` tile.
 * - `mode = 3`: dry upland, single `ProvinceCarve` block with 2..4 overlapping gully cells.
 * - `mode = 4`: dry upland straddling two vertically adjacent `fineGrid` blocks at `splitU`.
 */
export interface TileCarveFast {
  mode: 0 | 1 | 2 | 3 | 4;
  block: ProvinceCarve | null;
  blockB: ProvinceCarve | null;
  sShift: number;
  sShiftB: number;
  splitU: number;
  invCellM: number;
  invCellMB: number;
  cell: number;
  dir: number;
  /** Precomputed single-cell gully projection constants (valid when `mode === 2`). */
  cellOriginX: number;
  cellOriginY: number;
  gullyNegEy: number;
  gullyEx: number;
  gullySeed: number;
}

const GULLY_SPACING_M = 160;
const INV_GULLY_SPACING_M = 1 / GULLY_SPACING_M;
/** Maximum |c - (line + 0.5 + jitter) * 160| where gullyDepth can be nonzero: 0.18*160 + 2.5 = 31.3 m. */
const GULLY_BAND_HALF_M = 0.18 * GULLY_SPACING_M + 2.5 + 1e-6;
/** Margin added so a +-1 m stencil neighbour cannot enter the gully band when center is outside. */
export const GULLY_STENCIL_BAND_HALF_M = GULLY_BAND_HALF_M + 1.01;
const GULLY_DI = [1, 1, 0, -1, -1, -1, 0, 1] as const;
const GULLY_DJ = [0, 1, 1, 1, 0, -1, -1, -1] as const;
const INV_2_32 = 1 / 0x1_0000_0000;

export function createTileCarveFast(): TileCarveFast {
  return {
    mode: 0,
    block: null,
    blockB: null,
    sShift: 0,
    sShiftB: 0,
    splitU: 0,
    invCellM: 0,
    invCellMB: 0,
    cell: 0,
    dir: 255,
    cellOriginX: 0,
    cellOriginY: 0,
    gullyNegEy: 0,
    gullyEx: 0,
    gullySeed: 0,
  };
}

function relSOffset(p: ProvinceCarve, sAbs: number, C: number): number {
  const r = sAbs - p.originS;
  if (r > (p.spanS + C) * 0.5) return -C;
  if (r < (p.spanS - C) * 0.5) return C;
  return 0;
}

function blockHasAnyGullyInBox(
  p: ProvinceCarve,
  sMin: number,
  sMax: number,
  uMin: number,
  uMax: number,
  sShift: number,
): boolean {
  const invCM = 1 / p.cellM;
  const iMin = Math.max(0, Math.floor((sMin - p.originS + sShift) * invCM));
  const iMax = Math.min(p.nx - 1, Math.floor((sMax - p.originS + sShift) * invCM));
  const jMin = Math.max(0, Math.floor((uMin - p.originU) * invCM));
  const jMax = Math.min(p.ny - 1, Math.floor((uMax - p.originU) * invCM));
  for (let j = jMin; j <= jMax; j++) {
    const row = j * p.nx;
    for (let i = iMin; i <= iMax; i++) {
      if (p.gullyDir[row + i] !== 255) return true;
    }
  }
  return false;
}

/**
 * Inspect `set` once for the padded tile `[sMin, sMax] x [uMin, uMax]` to prove whether rivers
 * and lakes can reach the tile. When mathematically absent, classifies the tile's gully cells
 * so Pass 2 bypasses `carveInSet`'s per-sample block/segment/lake lookups with 0-ULP parity.
 */
export function prepareTileCarveFast(
  ctx: RingContext,
  set: CarveSet,
  sMin: number,
  sMax: number,
  uMin: number,
  uMax: number,
  out: TileCarveFast,
): void {
  out.mode = 0;
  out.block = null;
  out.blockB = null;
  const C = ctx.spec.circumferenceM;
  if (
    sMin < 0 ||
    sMax >= C ||
    uMax >= ctx.halfWidthM ||
    !Number.isFinite(sMin) ||
    !Number.isFinite(sMax)
  ) {
    return;
  }
  const provinces = set.provinces;
  const np = provinces.length;
  const fg = set.fineGrid;
  if (np === 0 && !fg) {
    out.mode = 1;
    return;
  }

  // Verify zero segments and zero lakes can touch any point in [sMin, sMax] x [uMin, uMax].
  for (let pi = 0; pi < np; pi++) {
    const p = provinces[pi] as ProvinceCarve;
    const sh0 = relSOffset(p, sMin, C);
    const sh1 = relSOffset(p, sMax, C);
    if (sh0 !== sh1) return;
    const rs0 = sMin - p.originS + sh0;
    const rs1 = sMax - p.originS + sh0;
    const ru0 = uMin - p.originU;
    const ru1 = uMax - p.originU;
    const cM = p.cellM;
    const invCM = 1 / cM;

    if (p.count > 0) {
      const pad = p.bucketPad ?? 0;
      const stride = p.nx + 2 * pad;
      const iMin = Math.max(-pad, Math.floor(rs0 * invCM));
      const iMax = Math.min(p.nx - 1 + pad, Math.floor(rs1 * invCM));
      const jMin = Math.max(-pad, Math.floor(ru0 * invCM));
      const jMax = Math.min(p.ny - 1 + pad, Math.floor(ru1 * invCM));
      const bStart = p.bucketStart;
      const bItems = p.bucketItems;
      for (let j = jMin; j <= jMax; j++) {
        const row = (j + pad) * stride + pad;
        for (let i = iMin; i <= iMax; i++) {
          const bk = row + i;
          const start = bStart[bk] as number;
          const end = bStart[bk + 1] as number;
          for (let m = start; m < end; m++) {
            const k = bItems[m] as number;
            const ax = p.ax[k] as number;
            const ay = p.ay[k] as number;
            const bx = p.bx[k] as number;
            const by = p.by[k] as number;
            const reach = p.reach[k] as number;
            const minX = Math.min(ax, bx) - reach;
            const maxX = Math.max(ax, bx) + reach;
            const minY = Math.min(ay, by) - reach;
            const maxY = Math.max(ay, by) + reach;
            if (rs1 >= minX && rs0 <= maxX && ru1 >= minY && ru0 <= maxY) {
              return;
            }
          }
        }
      }
    }

    if (p.lakeLevel.length > 0) {
      const liMin = Math.max(0, Math.floor(rs0 * invCM - 0.5));
      const liMax = Math.min(p.nx - 1, Math.floor(rs1 * invCM - 0.5) + 1);
      const ljMin = Math.max(0, Math.floor(ru0 * invCM - 0.5));
      const ljMax = Math.min(p.ny - 1, Math.floor(ru1 * invCM - 0.5) + 1);
      const lIdx = p.lakeIndex;
      for (let j = ljMin; j <= ljMax; j++) {
        const row = j * p.nx;
        for (let i = liMin; i <= liMax; i++) {
          if (lIdx[row + i] !== 0xffff) return;
        }
      }
    }
  }

  // Resolve the 1 (or 2 vertically adjacent across u = bj1 * blockM) gully blocks covering the tile.
  let gullyBlock: ProvinceCarve | null = null;
  if (fg && fg.cols > 0 && fg.rows > 0) {
    const bi0 = Math.floor(sMin / fg.blockM);
    const bi1 = Math.floor(sMax / fg.blockM);
    const bj0 = Math.floor(uMin / fg.blockM);
    const bj1 = Math.floor(uMax / fg.blockM);
    if (bi0 !== bi1 || bj1 - bj0 > 1) return;
    let di = bi0 - fg.bi0;
    if (di < 0 || di >= fg.cols) di = floorMod(di, fg.blocksAround);
    if (di < 0 || di >= fg.cols) return;
    const dj0 = bj0 - fg.bj0;
    const blkA =
      dj0 >= 0 && dj0 < fg.rows
        ? ((fg.blocks[dj0 * fg.cols + di] as ProvinceCarve | null | undefined) ?? null)
        : null;
    if (bj1 === bj0 + 1) {
      const dj1 = bj1 - fg.bj0;
      const blkB =
        dj1 >= 0 && dj1 < fg.rows
          ? ((fg.blocks[dj1 * fg.cols + di] as ProvinceCarve | null | undefined) ?? null)
          : null;
      const splitU = bj1 * fg.blockM;
      const shA = blkA ? relSOffset(blkA, sMin, C) : 0;
      const shB = blkB ? relSOffset(blkB, sMin, C) : 0;
      const hasA = blkA ? blockHasAnyGullyInBox(blkA, sMin, sMax, uMin, splitU, shA) : false;
      const hasB = blkB ? blockHasAnyGullyInBox(blkB, sMin, sMax, splitU, uMax, shB) : false;
      if (!hasA && !hasB) {
        out.mode = 1;
        return;
      }
      out.block = hasA ? blkA : null;
      out.blockB = hasB ? blkB : null;
      out.sShift = shA;
      out.sShiftB = shB;
      out.splitU = splitU;
      out.invCellM = blkA ? 1 / blkA.cellM : 0;
      out.invCellMB = blkB ? 1 / blkB.cellM : 0;
      out.mode = 4;
      return;
    }
    gullyBlock = blkA;
  } else if (np === 1) {
    gullyBlock = provinces[0] as ProvinceCarve;
  } else {
    return;
  }

  if (!gullyBlock) {
    out.mode = 1;
    return;
  }

  const sShift = relSOffset(gullyBlock, sMin, C);
  const rs0 = sMin - gullyBlock.originS + sShift;
  const rs1 = sMax - gullyBlock.originS + sShift;
  const ru0 = uMin - gullyBlock.originU;
  const ru1 = uMax - gullyBlock.originU;
  const invCM = 1 / gullyBlock.cellM;
  const iMin = Math.floor(rs0 * invCM);
  const iMax = Math.floor(rs1 * invCM);
  const jMin = Math.floor(ru0 * invCM);
  const jMax = Math.floor(ru1 * invCM);

  if (iMax < 0 || iMin >= gullyBlock.nx || jMax < 0 || jMin >= gullyBlock.ny) {
    out.mode = 1;
    return;
  }
  if (!blockHasAnyGullyInBox(gullyBlock, sMin, sMax, uMin, uMax, sShift)) {
    out.mode = 1;
    return;
  }

  out.block = gullyBlock;
  out.sShift = sShift;
  out.invCellM = invCM;
  if (iMin === iMax && jMin === jMax) {
    const cell = jMin * gullyBlock.nx + iMin;
    const dir = gullyBlock.gullyDir[cell] as number;
    out.cell = cell;
    out.dir = dir;
    out.cellOriginX = iMin * gullyBlock.cellM;
    out.cellOriginY = jMin * gullyBlock.cellM;
    const diag = (dir & 1) === 1;
    const ex = diag ? (GULLY_DI[dir] as number) * Math.SQRT1_2 : (GULLY_DI[dir] as number);
    const ey = diag ? (GULLY_DJ[dir] as number) * Math.SQRT1_2 : (GULLY_DJ[dir] as number);
    out.gullyNegEy = -ey;
    out.gullyEx = ex;
    out.gullySeed = (gullyBlock.provinceId * 0x9e37_79b1 + cell) | 0;
    out.mode = 2;
  } else {
    out.mode = 3;
  }
}

/**
 * Check whether `(sAbs, u)` in a single-cell dry upland tile (`mode === 2`) lies strictly outside
 * every possible gully band (including `+-1 m` stencil neighbours when `stencilMargin` is true).
 * Returns `true` when guaranteed `gullyDepth === 0` (eliminating `vnoise` hashes on ~61% of points).
 */
export function isOutsideSingleCellGullyBand(
  fast: TileCarveFast,
  sAbs: number,
  u: number,
  bandHalfM: number,
  pass2Kernel?: LifePass2Kernel | null,
): boolean {
  const p = fast.block as ProvinceCarve;
  const lx = sAbs - p.originS + fast.sShift - fast.cellOriginX;
  const ly = u - p.originU - fast.cellOriginY;
  if (pass2Kernel) {
    return (
      pass2Kernel.isOutsideGullyBand(
        lx,
        ly,
        fast.gullyNegEy,
        fast.gullyEx,
        fast.gullySeed,
        bandHalfM,
      ) !== 0
    );
  }
  const c = lx * fast.gullyNegEy + ly * fast.gullyEx;
  const line = Math.floor(c * INV_GULLY_SPACING_M);
  const jitter = ((hash2(fast.gullySeed, line, 7) >>> 0) * INV_2_32 - 0.5) * 0.4;
  const off = c - (line + 0.5 + jitter) * GULLY_SPACING_M;
  return (off < 0 ? -off : off) >= bandHalfM;
}

export function evalCarveFast(fast: TileCarveFast, sAbs: number, u: number, base: number): number {
  const mode = fast.mode;
  if (mode === 1) return base;
  if (mode === 2) {
    const p = fast.block as ProvinceCarve;
    const rs = sAbs - p.originS + fast.sShift;
    const ru = u - p.originU;
    const g = gullyDepth(p, fast.cell, fast.dir, rs, ru);
    return g > 0 ? base - g : base;
  }
  let p: ProvinceCarve | null;
  let shift: number;
  let invCM: number;
  if (mode === 4) {
    if (u < fast.splitU) {
      p = fast.block;
      shift = fast.sShift;
      invCM = fast.invCellM;
    } else {
      p = fast.blockB;
      shift = fast.sShiftB;
      invCM = fast.invCellMB;
    }
    if (!p) return base;
  } else {
    p = fast.block as ProvinceCarve;
    shift = fast.sShift;
    invCM = fast.invCellM;
  }
  const rs = sAbs - p.originS + shift;
  const ru = u - p.originU;
  const ci = Math.floor(rs * invCM);
  const cj = Math.floor(ru * invCM);
  if (ci >= 0 && cj >= 0 && ci < p.nx && cj < p.ny) {
    const cell = cj * p.nx + ci;
    const dir = p.gullyDir[cell] as number;
    if (dir !== 255) {
      const g = gullyDepth(p, cell, dir, rs, ru);
      if (g > 0) return base - g;
    }
  }
  return base;
}

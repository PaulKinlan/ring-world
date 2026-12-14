// Accelerated exact 0-ULP fine-view water carving for `telescopeView`
// (`packages/worldgen/src/telescope/view.ts`, #6153).
//
// Replaces the blind 16,900-call `carveInSet` loop with exact cell-run & segment bounding-box
// culling: texels outside any river segment bounding box or lake stencil skip `carveInSet`
// completely and evaluate pre-hoisted cell `gullyDepth` + `waterLevelM` sea checks directly,
// preserving strict 0-ULP bit-identical heights and water kinds across coarse provinces, fine
// sublattices, `s = 0` wrap seams, and rim boundaries.
import { floorMod, WATER_KIND_IDS } from '@arcward/core';
import type { RingContext } from '../context/ring-context.ts';
import type { ProvinceCarve } from '../water/carve/prepare.ts';
import { gullyDepth } from '../water/carve/streams.ts';
import { type CarveSet, carveInSet, emptyWaterInfo } from '../water/carve/valley.ts';
import type { FineCarveGrid } from '../water/fine/carve.ts';
import { interiorRimU } from '../water/fine/sublattice.ts';

const MAX_FINE_W = 130;
const GULLY_SPACING_M = 160;
const GULLY_HALF_M = 2.5;
const MEANDER_SHARE = 0.18;
const BOUND_MARGIN_M = 1e-3;
const ANY_LO_M = (0.5 - 0.2 - MEANDER_SHARE) * GULLY_SPACING_M - GULLY_HALF_M - BOUND_MARGIN_M;
const ANY_HI_M = (0.5 + 0.2 + MEANDER_SHARE) * GULLY_SPACING_M + GULLY_HALF_M + BOUND_MARGIN_M;
const INV_SQRT2 = Math.SQRT1_2;
const DI = [1, 1, 0, -1, -1, -1, 0, 1] as const;
const DJ = [0, 1, 1, 1, 0, -1, -1, -1] as const;

// Module-level pooled scratch (never retained across calls, zero heap allocs per call).
const scrMask = new Uint8Array(MAX_FINE_W * MAX_FINE_W);
const scrColSw = new Float64Array(MAX_FINE_W);
const scrColRs = new Float64Array(MAX_FINE_W);
const scrRowRu = new Float64Array(MAX_FINE_W);
const scrRowUIn = new Float64Array(MAX_FINE_W);
const scrColKey = new Int32Array(MAX_FINE_W);
const scrRowKey = new Int32Array(MAX_FINE_W);
const scrColLKey = new Int32Array(MAX_FINE_W);
const scrRowLKey = new Int32Array(MAX_FINE_W);
const scrColVal = new Int32Array(MAX_FINE_W);
const scrColC0 = new Int32Array(MAX_FINE_W);
const scrColC1 = new Int32Array(MAX_FINE_W);
const scrRowVal = new Int32Array(MAX_FINE_W);
const scrRowR0 = new Int32Array(MAX_FINE_W);
const scrRowR1 = new Int32Array(MAX_FINE_W);
const scrLColVal = new Int32Array(MAX_FINE_W);
const scrLColC0 = new Int32Array(MAX_FINE_W);
const scrLColC1 = new Int32Array(MAX_FINE_W);
const scrLRowVal = new Int32Array(MAX_FINE_W);
const scrLRowR0 = new Int32Array(MAX_FINE_W);
const scrLRowR1 = new Int32Array(MAX_FINE_W);
const scrFgBi = new Int32Array(MAX_FINE_W);
const scrFgBj = new Int32Array(MAX_FINE_W);
const scrFgBColVal = new Int32Array(MAX_FINE_W);
const scrFgBColC0 = new Int32Array(MAX_FINE_W);
const scrFgBColC1 = new Int32Array(MAX_FINE_W);
const scrFgBRowVal = new Int32Array(MAX_FINE_W);
const scrFgBRowR0 = new Int32Array(MAX_FINE_W);
const scrFgBRowR1 = new Int32Array(MAX_FINE_W);
const scrWaterInfo = emptyWaterInfo();

let scrSegMark = new Int32Array(1024);
let scrSegStamp = 0;

function nextSegStamp(count: number): number {
  if (scrSegMark.length < count) {
    scrSegMark = new Int32Array(Math.max(count, scrSegMark.length * 2));
  }
  scrSegStamp = (scrSegStamp + 1) | 0;
  if (scrSegStamp <= 0) {
    scrSegMark.fill(0);
    scrSegStamp = 1;
  }
  return scrSegStamp;
}

function relS(p: ProvinceCarve, sAbs: number, C: number): number {
  let r = sAbs - p.originS;
  if (r > (p.spanS + C) * 0.5) r -= C;
  else if (r < (p.spanS - C) * 0.5) r += C;
  return r;
}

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

function buildValidRuns(
  keys: Int32Array,
  n: number,
  minVal: number,
  maxVal: number,
  rowValid: Uint8Array | null,
  outVal: Int32Array,
  outStart: Int32Array,
  outEnd: Int32Array,
): number {
  let runs = 0;
  let active = false;
  let curVal = 0;
  let start = 0;
  for (let i = 0; i < n; i++) {
    const k = keys[i] as number;
    const valid = (!rowValid || (rowValid[i] as number) !== 0) && k >= minVal && k <= maxVal;
    if (!valid) {
      if (active) {
        outVal[runs] = curVal;
        outStart[runs] = start;
        outEnd[runs] = i - 1;
        runs++;
        active = false;
      }
      continue;
    }
    if (!active) {
      active = true;
      curVal = k;
      start = i;
    } else if (k !== curVal) {
      outVal[runs] = curVal;
      outStart[runs] = start;
      outEnd[runs] = i - 1;
      runs++;
      curVal = k;
      start = i;
    }
  }
  if (active) {
    outVal[runs] = curVal;
    outStart[runs] = start;
    outEnd[runs] = n - 1;
    runs++;
  }
  return runs;
}

function lakeNearEdge(p: ProvinceCarve, i0: number, j0: number): number {
  for (let c = 0; c < 4; c++) {
    const ii = i0 + (c & 1);
    const jj = j0 + (c >> 1);
    if (ii >= 0 && jj >= 0 && ii < p.nx && jj < p.ny && p.lakeIndex[jj * p.nx + ii] !== 0xffff) {
      return 1;
    }
  }
  return 0;
}

function markSegmentsForBlock(
  p: ProvinceCarve,
  W: number,
  C: number,
  sSrc: Float64Array,
  rowU: Float64Array,
  rowValid: Uint8Array,
): void {
  if (p.count <= 0) return;
  const cM = p.cellM;
  const pad = p.bucketPad ?? 0;
  const bnx = p.nx + 2 * pad;
  const bny = p.ny + 2 * pad;

  let bciMin = bnx;
  let bciMax = -1;
  let rsMin = Number.POSITIVE_INFINITY;
  let rsMax = Number.NEGATIVE_INFINITY;
  for (let c = 0; c < W; c++) {
    const rs = relS(p, sSrc[c] as number, C);
    scrColRs[c] = rs;
    const bci = Math.floor(rs / cM) + pad;
    scrColKey[c] = bci;
    if (bci >= 0 && bci < bnx) {
      if (bci < bciMin) bciMin = bci;
      if (bci > bciMax) bciMax = bci;
      if (rs < rsMin) rsMin = rs;
      if (rs > rsMax) rsMax = rs;
    }
  }
  if (bciMax < bciMin) return;

  let bcjMin = bny;
  let bcjMax = -1;
  let ruMin = Number.POSITIVE_INFINITY;
  let ruMax = Number.NEGATIVE_INFINITY;
  for (let r = 0; r < W; r++) {
    if ((rowValid[r] as number) === 0) {
      scrRowKey[r] = -1;
      continue;
    }
    const ru = (rowU[r] as number) - p.originU;
    scrRowRu[r] = ru;
    const bcj = Math.floor(ru / cM) + pad;
    scrRowKey[r] = bcj;
    if (bcj >= 0 && bcj < bny) {
      if (bcj < bcjMin) bcjMin = bcj;
      if (bcj > bcjMax) bcjMax = bcj;
      if (ru < ruMin) ruMin = ru;
      if (ru > ruMax) ruMax = ru;
    }
  }
  if (bcjMax < bcjMin) return;

  const stamp = nextSegStamp(p.count);
  const bStart = p.bucketStart;
  const bItems = p.bucketItems;
  for (let bj = bcjMin; bj <= bcjMax; bj++) {
    const rowOff = bj * bnx;
    for (let bi = bciMin; bi <= bciMax; bi++) {
      const cell = rowOff + bi;
      const s0 = bStart[cell] as number;
      const s1 = bStart[cell + 1] as number;
      for (let q = s0; q < s1; q++) {
        const k = bItems[q] as number;
        if (scrSegMark[k] === stamp) continue;
        scrSegMark[k] = stamp;

        const ax = p.ax[k] as number;
        const bx = p.bx[k] as number;
        const ay = p.ay[k] as number;
        const by = p.by[k] as number;
        const reach = p.reach[k] as number;
        const sMin = Math.min(ax, bx) - reach;
        const sMax = Math.max(ax, bx) + reach;
        if (sMax < rsMin || sMin > rsMax) continue;
        const uMin = Math.min(ay, by) - reach;
        const uMax = Math.max(ay, by) + reach;
        if (uMax < ruMin || uMin > ruMax) continue;

        for (let r = 0; r < W; r++) {
          if ((rowValid[r] as number) === 0) continue;
          const ru = scrRowRu[r] as number;
          if (ru < uMin || ru > uMax) continue;
          const row = r * W;
          for (let c = 0; c < W; c++) {
            const rs = scrColRs[c] as number;
            if (rs >= sMin && rs <= sMax) scrMask[row + c] = 1;
          }
        }
      }
    }
  }
}

function applyGulliesInCellRun(
  p: ProvinceCarve,
  cell: number,
  dir: number,
  ci: number,
  cj: number,
  c0: number,
  c1: number,
  r0: number,
  r1: number,
  W: number,
  waterLevelM: number,
  markClaimed: boolean,
  border: Float64Array,
  borderWater: Uint8Array,
): void {
  const cM = p.cellM;
  const cellX = ci * cM;
  const cellY = cj * cM;
  const diag = (dir & 1) === 1;
  const ex = diag ? (DI[dir] as number) * INV_SQRT2 : (DI[dir] as number);
  const ey = diag ? (DJ[dir] as number) * INV_SQRT2 : (DJ[dir] as number);

  for (let r = r0; r <= r1; r++) {
    const ru = scrRowRu[r] as number;
    const ly = ru - cellY;
    const row = r * W;
    for (let c = c0; c <= c1; c++) {
      const idx = row + c;
      if ((scrMask[idx] as number) !== 0) continue;
      if (markClaimed) scrMask[idx] = 2;
      const rs = scrColRs[c] as number;
      const cross = (rs - cellX) * -ey + ly * ex;
      if (cross > -1e9 && cross < 1e9) {
        const cInLine = cross - Math.floor(cross / GULLY_SPACING_M) * GULLY_SPACING_M;
        if (cInLine <= ANY_LO_M || cInLine >= ANY_HI_M) continue;
      }
      const g = gullyDepth(p, cell, dir, rs, ru);
      if (g > 0) {
        const nh = (border[idx] as number) - g;
        border[idx] = nh;
        if (nh < waterLevelM) borderWater[idx] = WATER_KIND_IDS.sea;
      }
    }
  }
}

/**
 * Populates `border` & `borderWater` across the `W x W` fine view grid with strict 0-ULP parity
 * vs calling `carveInSet(set, colSAbs[c], rowU[r], border[r*W+c], true, waterInfo)` per texel.
 */
export function carveFineTelescopeBorder(
  ctx: RingContext,
  set: CarveSet,
  W: number,
  colSAbs: Float64Array,
  rowU: Float64Array,
  rowValid: Uint8Array,
  border: Float64Array,
  borderWater: Uint8Array,
): void {
  const waterLevelM = ctx.waterLevelM;
  const total = W * W;
  const fg = set.fineGrid;
  const provinces = set.provinces;
  const np = provinces.length;

  // Initialize default sea / land water kinds and skip carveInSet entirely if no provinces overlap.
  for (let r = 0; r < W; r++) {
    const row = r * W;
    if ((rowValid[r] as number) === 0) {
      borderWater.fill(0, row, row + W);
      continue;
    }
    for (let c = 0; c < W; c++) {
      const idx = row + c;
      borderWater[idx] = (border[idx] as number) < waterLevelM ? WATER_KIND_IDS.sea : 0;
    }
  }

  if (np === 0 && !fg) return;

  const C = ctx.spec.circumferenceM;
  scrMask.fill(0, 0, total);

  if (fg !== null) {
    if (fg.cols > 0 && fg.rows > 0) {
      for (let c = 0; c < W; c++) {
        const sAbs = colSAbs[c] as number;
        scrColSw[c] = sAbs >= 0 && sAbs < C ? sAbs : floorMod(sAbs, C);
      }

      // Phase 1: mark segments and 2x2 cross-block lake cells in scrMask (`1`).
      if (fg.hasSegments) {
        const blocks = fg.blocks;
        const nBlocks = fg.rows * fg.cols;
        for (let bIdx = 0; bIdx < nBlocks; bIdx++) {
          const p = blocks[bIdx];
          if (p && p.count > 0) markSegmentsForBlock(p, W, C, scrColSw, rowU, rowValid);
        }
      }
      if (fg.hasLakes) {
        const cellM = fg.cellM;
        const subDiv = fg.subDiv;
        const cellsAround = fg.blocksAround * subDiv;
        for (let c = 0; c < W; c++) {
          scrColLKey[c] = Math.floor((scrColSw[c] as number) / cellM - 0.5);
        }
        for (let r = 0; r < W; r++) {
          scrRowLKey[r] =
            (rowValid[r] as number) !== 0 ? Math.floor((rowU[r] as number) / cellM - 0.5) : -999999;
        }
        const nColL = buildValidRuns(
          scrColLKey,
          W,
          -1_000_000,
          1_000_000_000,
          null,
          scrLColVal,
          scrLColC0,
          scrLColC1,
        );
        const nRowL = buildValidRuns(
          scrRowLKey,
          W,
          -1_000_000,
          1_000_000_000,
          rowValid,
          scrLRowVal,
          scrLRowR0,
          scrLRowR1,
        );
        for (let lr = 0; lr < nRowL; lr++) {
          const gj0 = scrLRowVal[lr] as number;
          const r0 = scrLRowR0[lr] as number;
          const r1 = scrLRowR1[lr] as number;
          for (let lc = 0; lc < nColL; lc++) {
            const gi0 = scrLColVal[lc] as number;
            const c0 = scrLColC0[lc] as number;
            const c1 = scrLColC1[lc] as number;
            const bi0 = Math.floor(gi0 / subDiv);
            const bj0 = Math.floor(gj0 / subDiv);
            const li0 = gi0 - bi0 * subDiv;
            const lj0 = gj0 - bj0 * subDiv;
            let anyLake = false;
            if (gi0 >= 0 && gi0 + 1 < cellsAround && li0 < subDiv - 1 && lj0 < subDiv - 1) {
              const p = fineGridBlockAt(fg, bi0, bj0);
              if (p && p.lakeLevel.length > 0 && (p.lakeNear[lj0 * p.nx + li0] as number) !== 0) {
                const row0 = lj0 * p.nx + li0;
                const row1 = row0 + p.nx;
                anyLake =
                  p.lakeIndex[row0] !== 0xffff ||
                  p.lakeIndex[row0 + 1] !== 0xffff ||
                  p.lakeIndex[row1] !== 0xffff ||
                  p.lakeIndex[row1 + 1] !== 0xffff;
              }
            } else {
              for (let corner = 0; corner < 4; corner++) {
                const giRaw = gi0 + (corner & 1);
                const gi = giRaw >= 0 && giRaw < cellsAround ? giRaw : floorMod(giRaw, cellsAround);
                const gj = gj0 + (corner >> 1);
                const bi = Math.floor(gi / subDiv);
                const bj = Math.floor(gj / subDiv);
                const p = fineGridBlockAt(fg, bi, bj);
                if (!p || p.lakeLevel.length === 0) continue;
                const lid = p.lakeIndex[(gj - bj * subDiv) * p.nx + (gi - bi * subDiv)] as number;
                if (lid !== 0xffff) {
                  anyLake = true;
                  break;
                }
              }
            }
            if (anyLake) {
              for (let r = r0; r <= r1; r++) scrMask.fill(1, r * W + c0, r * W + c1 + 1);
            }
          }
        }
      }

      // Phase 2: apply gullies on non-segment/non-lake texels grouped by fine block + cell.
      const blockM = fg.blockM;
      const halfW = ctx.halfWidthM;
      for (let c = 0; c < W; c++) scrFgBi[c] = Math.floor((scrColSw[c] as number) / blockM);
      for (let r = 0; r < W; r++) {
        if ((rowValid[r] as number) !== 0) {
          const uIn = interiorRimU(rowU[r] as number, halfW);
          scrRowUIn[r] = uIn;
          scrFgBj[r] = Math.floor(uIn / blockM);
        } else {
          scrFgBj[r] = -999999;
        }
      }
      const nBCol = buildValidRuns(
        scrFgBi,
        W,
        -1_000_000,
        1_000_000_000,
        null,
        scrFgBColVal,
        scrFgBColC0,
        scrFgBColC1,
      );
      const nBRow = buildValidRuns(
        scrFgBj,
        W,
        -1_000_000,
        1_000_000_000,
        rowValid,
        scrFgBRowVal,
        scrFgBRowR0,
        scrFgBRowR1,
      );
      for (let br = 0; br < nBRow; br++) {
        const bj = scrFgBRowVal[br] as number;
        const br0 = scrFgBRowR0[br] as number;
        const br1 = scrFgBRowR1[br] as number;
        for (let bc = 0; bc < nBCol; bc++) {
          const bi = scrFgBColVal[bc] as number;
          const bc0 = scrFgBColC0[bc] as number;
          const bc1 = scrFgBColC1[bc] as number;
          const p = fineGridBlockAt(fg, bi, bj);
          if (!p) continue;
          const cM = p.cellM;
          for (let c = bc0; c <= bc1; c++) {
            const rs = relS(p, scrColSw[c] as number, C);
            scrColRs[c] = rs;
            scrColKey[c] = Math.floor(rs / cM);
          }
          for (let r = br0; r <= br1; r++) {
            const ru = (scrRowUIn[r] as number) - p.originU;
            scrRowRu[r] = ru;
            scrRowKey[r] = Math.floor(ru / cM);
          }
          const nCi = buildValidRuns(
            scrColKey.subarray(bc0, bc1 + 1),
            bc1 - bc0 + 1,
            0,
            p.nx - 1,
            null,
            scrColVal,
            scrColC0,
            scrColC1,
          );
          const nCj = buildValidRuns(
            scrRowKey.subarray(br0, br1 + 1),
            br1 - br0 + 1,
            0,
            p.ny - 1,
            null,
            scrRowVal,
            scrRowR0,
            scrRowR1,
          );
          for (let jr = 0; jr < nCj; jr++) {
            const cj = scrRowVal[jr] as number;
            const rr0 = br0 + (scrRowR0[jr] as number);
            const rr1 = br0 + (scrRowR1[jr] as number);
            const rowOff = cj * p.nx;
            for (let ic = 0; ic < nCi; ic++) {
              const ci = scrColVal[ic] as number;
              const cell = rowOff + ci;
              const dir = p.gullyDir[cell] as number;
              if (dir === 255) continue;
              applyGulliesInCellRun(
                p,
                cell,
                dir,
                ci,
                cj,
                bc0 + (scrColC0[ic] as number),
                bc0 + (scrColC1[ic] as number),
                rr0,
                rr1,
                W,
                waterLevelM,
                false,
                border,
                borderWater,
              );
            }
          }
        }
      }
    }
  } else {
    // Coarse provinces: Phase 1 marks all segments & lakes before Phase 2 evaluates gullies.
    for (let pi = 0; pi < np; pi++) {
      const p = provinces[pi] as ProvinceCarve;
      if (p.count > 0) markSegmentsForBlock(p, W, C, colSAbs, rowU, rowValid);
      if (p.lakeLevel.length > 0) {
        const cM = p.cellM;
        for (let c = 0; c < W; c++) {
          const rs = relS(p, colSAbs[c] as number, C);
          scrColLKey[c] = Math.floor(rs / cM - 0.5);
        }
        for (let r = 0; r < W; r++) {
          scrRowLKey[r] =
            (rowValid[r] as number) !== 0
              ? Math.floor(((rowU[r] as number) - p.originU) / cM - 0.5)
              : -999999;
        }
        const nColL = buildValidRuns(
          scrColLKey,
          W,
          -1,
          p.nx - 1,
          null,
          scrLColVal,
          scrLColC0,
          scrLColC1,
        );
        const nRowL = buildValidRuns(
          scrRowLKey,
          W,
          -1,
          p.ny - 1,
          rowValid,
          scrLRowVal,
          scrLRowR0,
          scrLRowR1,
        );
        for (let lr = 0; lr < nRowL; lr++) {
          const j0 = scrLRowVal[lr] as number;
          const r0 = scrLRowR0[lr] as number;
          const r1 = scrLRowR1[lr] as number;
          for (let lc = 0; lc < nColL; lc++) {
            const i0 = scrLColVal[lc] as number;
            const near =
              i0 >= 0 && j0 >= 0 ? (p.lakeNear[j0 * p.nx + i0] as number) : lakeNearEdge(p, i0, j0);
            if (near === 0) continue;
            const c0 = scrLColC0[lc] as number;
            const c1 = scrLColC1[lc] as number;
            for (let r = r0; r <= r1; r++) scrMask.fill(1, r * W + c0, r * W + c1 + 1);
          }
        }
      }
    }

    const multiProv = np > 1;
    for (let pi = 0; pi < np; pi++) {
      const p = provinces[pi] as ProvinceCarve;
      const cM = p.cellM;
      for (let c = 0; c < W; c++) {
        const rs = relS(p, colSAbs[c] as number, C);
        scrColRs[c] = rs;
        scrColKey[c] = Math.floor(rs / cM);
      }
      for (let r = 0; r < W; r++) {
        if ((rowValid[r] as number) === 0) {
          scrRowKey[r] = -1;
          continue;
        }
        const ru = (rowU[r] as number) - p.originU;
        scrRowRu[r] = ru;
        scrRowKey[r] = Math.floor(ru / cM);
      }
      const nCi = buildValidRuns(scrColKey, W, 0, p.nx - 1, null, scrColVal, scrColC0, scrColC1);
      const nCj = buildValidRuns(
        scrRowKey,
        W,
        0,
        p.ny - 1,
        rowValid,
        scrRowVal,
        scrRowR0,
        scrRowR1,
      );
      for (let jr = 0; jr < nCj; jr++) {
        const cj = scrRowVal[jr] as number;
        const rr0 = scrRowR0[jr] as number;
        const rr1 = scrRowR1[jr] as number;
        const rowOff = cj * p.nx;
        for (let ic = 0; ic < nCi; ic++) {
          const ci = scrColVal[ic] as number;
          const cell = rowOff + ci;
          const dir = p.gullyDir[cell] as number;
          if (dir === 255) continue;
          applyGulliesInCellRun(
            p,
            cell,
            dir,
            ci,
            cj,
            scrColC0[ic] as number,
            scrColC1[ic] as number,
            rr0,
            rr1,
            W,
            waterLevelM,
            multiProv,
            border,
            borderWater,
          );
        }
      }
    }
  }

  // Phase 3: run exact `carveInSet` only on texels overlapping segment boxes or lakes (`scrMask === 1`).
  for (let r = 0; r < W; r++) {
    if ((rowValid[r] as number) === 0) continue;
    const row = r * W;
    const uc = rowU[r] as number;
    for (let c = 0; c < W; c++) {
      const idx = row + c;
      if ((scrMask[idx] as number) !== 1) continue;
      border[idx] = carveInSet(
        set,
        colSAbs[c] as number,
        uc,
        border[idx] as number,
        true,
        scrWaterInfo,
      );
      borderWater[idx] = scrWaterInfo.kind;
    }
  }
}

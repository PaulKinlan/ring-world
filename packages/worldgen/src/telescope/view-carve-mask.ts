// Pooled scratch buffers and cell-run/mask helpers for `carveFineTelescopeBorder`
// (`packages/worldgen/src/telescope/view-carve.ts`, #6153).
import { floorMod, TILE_HEIGHT_SAMPLES, WATER_KIND_IDS } from '@arcward/core';
import type { ProvinceCarve } from '../water/carve/prepare.ts';
import { gullyDepth } from '../water/carve/streams.ts';
import { emptyWaterInfo } from '../water/carve/valley.ts';
import type { FineCarveGrid } from '../water/fine/carve.ts';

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
export const scrMask = new Uint8Array(MAX_FINE_W * MAX_FINE_W);
export const scrColSw = new Float64Array(MAX_FINE_W);
export const scrColRs = new Float64Array(MAX_FINE_W);
export const scrRowRu = new Float64Array(MAX_FINE_W);
export const scrRowUIn = new Float64Array(MAX_FINE_W);
export const scrColKey = new Int32Array(MAX_FINE_W);
export const scrRowKey = new Int32Array(MAX_FINE_W);
export const scrColLKey = new Int32Array(MAX_FINE_W);
export const scrRowLKey = new Int32Array(MAX_FINE_W);
export const scrColVal = new Int32Array(MAX_FINE_W);
export const scrColC0 = new Int32Array(MAX_FINE_W);
export const scrColC1 = new Int32Array(MAX_FINE_W);
export const scrRowVal = new Int32Array(MAX_FINE_W);
export const scrRowR0 = new Int32Array(MAX_FINE_W);
export const scrRowR1 = new Int32Array(MAX_FINE_W);
export const scrLColVal = new Int32Array(MAX_FINE_W);
export const scrLColC0 = new Int32Array(MAX_FINE_W);
export const scrLColC1 = new Int32Array(MAX_FINE_W);
export const scrLRowVal = new Int32Array(MAX_FINE_W);
export const scrLRowR0 = new Int32Array(MAX_FINE_W);
export const scrLRowR1 = new Int32Array(MAX_FINE_W);
export const scrFgBi = new Int32Array(MAX_FINE_W);
export const scrFgBj = new Int32Array(MAX_FINE_W);
export const scrFgBColVal = new Int32Array(MAX_FINE_W);
export const scrFgBColC0 = new Int32Array(MAX_FINE_W);
export const scrFgBColC1 = new Int32Array(MAX_FINE_W);
export const scrFgBRowVal = new Int32Array(MAX_FINE_W);
export const scrFgBRowR0 = new Int32Array(MAX_FINE_W);
export const scrFgBRowR1 = new Int32Array(MAX_FINE_W);
export const scrWaterInfo = emptyWaterInfo();
export const scrSubColSAbs = new Float64Array(TILE_HEIGHT_SAMPLES);
export const scrSubBaseH = new Float64Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);
export const scrSubOutH = new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);
export const scrWasmBorder = new Float64Array(MAX_FINE_W * MAX_FINE_W);
export const scrWasmWater = new Uint8Array(MAX_FINE_W * MAX_FINE_W);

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

export function relS(p: ProvinceCarve, sAbs: number, C: number): number {
  let r = sAbs - p.originS;
  if (r > (p.spanS + C) * 0.5) r -= C;
  else if (r < (p.spanS - C) * 0.5) r += C;
  return r;
}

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

export function buildValidRuns(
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

export function lakeNearEdge(p: ProvinceCarve, i0: number, j0: number): number {
  for (let c = 0; c < 4; c++) {
    const ii = i0 + (c & 1);
    const jj = j0 + (c >> 1);
    if (ii >= 0 && jj >= 0 && ii < p.nx && jj < p.ny && p.lakeIndex[jj * p.nx + ii] !== 0xffff) {
      return 1;
    }
  }
  return 0;
}

export function markSegmentsForBlock(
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

export function applyGulliesInCellRun(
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

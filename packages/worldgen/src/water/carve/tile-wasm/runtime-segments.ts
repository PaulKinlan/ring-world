// Stage-2 segment batching and bucket clipping for tile-seg-kernel WASM dispatch.
import { TILE_HEIGHT_SAMPLES } from '@arcward/core';
import type { ProvinceCarve } from '../prepare.ts';
import {
  nextSegStamp,
  relS,
  scrActiveSegs,
  scrColBci,
  scrColSw,
  scrRowBcj,
  scrRowU,
  scrSegMark,
} from './runtime-scratch.ts';
import { SEG_BATCH_CAP, type TileCarveWasmRuntime } from './runtime-wasm.ts';

function packSegment(
  rt: TileCarveWasmRuntime,
  slot: number,
  p: ProvinceCarve,
  k: number,
  c0: number,
  c1: number,
  r0: number,
  r1: number,
): void {
  const fOff = slot * 20;
  const iOff = slot * 40;
  const f = rt.segBufF64;
  const iv = rt.segBufI32;
  f[fOff + 0] = p.ax[k] as number;
  f[fOff + 1] = p.ay[k] as number;
  f[fOff + 2] = p.bx[k] as number;
  f[fOff + 3] = p.by[k] as number;
  f[fOff + 4] = p.sa[k] as number;
  f[fOff + 5] = p.sb[k] as number;
  f[fOff + 6] = p.ha[k] as number;
  f[fOff + 7] = p.hb[k] as number;
  f[fOff + 8] = p.da[k] as number;
  f[fOff + 9] = p.db[k] as number;
  f[fOff + 10] = p.va[k] as number;
  f[fOff + 11] = p.vb[k] as number;
  f[fOff + 12] = p.valley[k] as number;
  f[fOff + 13] = p.m1[k] as number;
  f[fOff + 14] = p.m2[k] as number;
  f[fOff + 15] = p.reach[k] as number;
  iv[iOff + 32] = c0;
  iv[iOff + 33] = c1;
  iv[iOff + 34] = r0;
  iv[iOff + 35] = r1;
  iv[iOff + 36] = p.flags[k] as number;
}

function runSparseBlockSegments(
  rt: TileCarveWasmRuntime,
  p: ProvinceCarve,
  bnx: number,
  bny: number,
  validC0: number,
  validC1: number,
  validR0: number,
  validR1: number,
  ensureSegInit: () => void,
): void {
  const bStart = p.bucketStart;
  const bItems = p.bucketItems;
  let batchCount = 0;
  for (let r = validR0; r <= validR1; r++) {
    const bcj = scrRowBcj[r] as number;
    if (bcj < 0 || bcj >= bny) continue;
    const rowCellOff = bcj * bnx;
    for (let c = validC0; c <= validC1; c++) {
      const bci = scrColBci[c] as number;
      if (bci < 0 || bci >= bnx) continue;
      const bcell = rowCellOff + bci;
      const s0 = bStart[bcell] as number;
      const s1 = bStart[bcell + 1] as number;
      if (s0 >= s1) continue;
      const rs = rt.segColRs[c] as number;
      const ru = rt.segRowRu[r] as number;
      for (let q = s0; q < s1; q++) {
        const k = bItems[q] as number;
        const ax = p.ax[k] as number;
        const ay = p.ay[k] as number;
        const bx = p.bx[k] as number;
        const by = p.by[k] as number;
        const reach = p.reach[k] as number;
        if (rs < Math.min(ax, bx) - reach || rs > Math.max(ax, bx) + reach) continue;
        if (ru < Math.min(ay, by) - reach || ru > Math.max(ay, by) + reach) continue;
        ensureSegInit();
        packSegment(rt, batchCount++, p, k, c, c, r, r);
        if (batchCount === SEG_BATCH_CAP) {
          rt.segExports.applySegments(batchCount);
          batchCount = 0;
        }
      }
    }
  }
  if (batchCount > 0) rt.segExports.applySegments(batchCount);
}

/** Apply all active segments of block `p` overlapping the tile in strictly ascending `k` order. */
export function runBlockSegments(
  rt: TileCarveWasmRuntime,
  p: ProvinceCarve,
  step: number,
  C: number,
  colSAbs: Float64Array,
  useSw: boolean,
  ensureSegInit: () => void,
): void {
  if (p.count <= 0) return;
  const cM = p.cellM;
  const pad = p.bucketPad ?? 0;
  const bnx = p.nx + 2 * pad;
  const bny = p.ny + 2 * pad;
  const srcS = useSw ? scrColSw : colSAbs;
  const invStep = 1 / step;

  // O(1) row range clip (scrRowU is always strictly monotonic with stride `step`).
  const uFirst = scrRowU[0] as number;
  const uLast = scrRowU[TILE_HEIGHT_SAMPLES - 1] as number;
  const uMinB = p.originU - pad * cM;
  const uMaxB = p.originU + (p.ny + pad) * cM;
  if (uLast < uMinB || uFirst >= uMaxB) return;
  let rScan0 = Math.floor((uMinB - uFirst) * invStep) - 1;
  if (rScan0 < 0) rScan0 = 0;
  let rScan1 = Math.ceil((uMaxB - uFirst) * invStep) + 1;
  if (rScan1 >= TILE_HEIGHT_SAMPLES) rScan1 = TILE_HEIGHT_SAMPLES - 1;

  let validR0 = -1;
  let validR1 = -1;
  let bcjMin = bny;
  let bcjMax = -1;
  let ruMin = Number.POSITIVE_INFINITY;
  let ruMax = Number.NEGATIVE_INFINITY;
  for (let r = rScan0; r <= rScan1; r++) {
    const ru = (scrRowU[r] as number) - p.originU;
    rt.segRowRu[r] = ru;
    const bcj = Math.floor(ru / cM) + pad;
    scrRowBcj[r] = bcj;
    if (bcj >= 0 && bcj < bny) {
      if (validR0 < 0) validR0 = r;
      validR1 = r;
      if (bcj < bcjMin) bcjMin = bcj;
      if (bcj > bcjMax) bcjMax = bcj;
      if (ru < ruMin) ruMin = ru;
      if (ru > ruMax) ruMax = ru;
    }
  }
  if (validR0 < 0) return;

  // O(1) column range clip when tile columns are monotonic in block-relative s (99.9%+ of tiles).
  const rsFirst = relS(p, srcS[0] as number, C);
  const rsLast = relS(p, srcS[TILE_HEIGHT_SAMPLES - 1] as number, C);
  const rsMinB = -pad * cM;
  const rsMaxB = (p.nx + pad) * cM;
  let cScan0 = 0;
  let cScan1 = TILE_HEIGHT_SAMPLES - 1;
  const expectedSpan = (TILE_HEIGHT_SAMPLES - 1) * step;
  if (rsLast >= rsFirst && Math.abs(rsLast - rsFirst - expectedSpan) < step * 0.5) {
    if (rsLast < rsMinB || rsFirst >= rsMaxB) return;
    cScan0 = Math.floor((rsMinB - rsFirst) * invStep) - 1;
    if (cScan0 < 0) cScan0 = 0;
    cScan1 = Math.ceil((rsMaxB - rsFirst) * invStep) + 1;
    if (cScan1 >= TILE_HEIGHT_SAMPLES) cScan1 = TILE_HEIGHT_SAMPLES - 1;
  }

  let validC0 = -1;
  let validC1 = -1;
  let monoC = true;
  let prevRs = Number.NEGATIVE_INFINITY;
  let bciMin = bnx;
  let bciMax = -1;
  let rsMin = Number.POSITIVE_INFINITY;
  let rsMax = Number.NEGATIVE_INFINITY;
  let contiguousC = true;
  for (let c = cScan0; c <= cScan1; c++) {
    const rs = relS(p, srcS[c] as number, C);
    rt.segColRs[c] = rs;
    const bci = Math.floor(rs / cM) + pad;
    scrColBci[c] = bci;
    if (bci >= 0 && bci < bnx) {
      if (validC0 < 0) {
        validC0 = c;
      } else if (c !== validC1 + 1) {
        contiguousC = false;
      }
      validC1 = c;
      if (rs < prevRs) monoC = false;
      prevRs = rs;
      if (bci < bciMin) bciMin = bci;
      if (bci > bciMax) bciMax = bci;
      if (rs < rsMin) rsMin = rs;
      if (rs > rsMax) rsMax = rs;
    }
  }
  if (validC0 < 0) return;

  if (step >= cM || !contiguousC || !monoC) {
    runSparseBlockSegments(rt, p, bnx, bny, validC0, validC1, validR0, validR1, ensureSegInit);
    return;
  }

  // Fine/Mid LOD mode (step < cellM, L0..L9): deduplicate unique segments in ascending `k` order.
  const bStart = p.bucketStart;
  const bItems = p.bucketItems;
  scrActiveSegs.length = 0;
  const stamp = nextSegStamp(p.count);
  const anyMultiCell = bciMin !== bciMax || bcjMin !== bcjMax;
  for (let bj = bcjMin; bj <= bcjMax; bj++) {
    const rowCellOff = bj * bnx;
    for (let bi = bciMin; bi <= bciMax; bi++) {
      const bcell = rowCellOff + bi;
      const s0 = bStart[bcell] as number;
      const s1 = bStart[bcell + 1] as number;
      for (let q = s0; q < s1; q++) {
        const k = bItems[q] as number;
        if (scrSegMark[k] === stamp) continue;
        scrSegMark[k] = stamp;
        const ax = p.ax[k] as number;
        const ay = p.ay[k] as number;
        const bx = p.bx[k] as number;
        const by = p.by[k] as number;
        const reach = p.reach[k] as number;
        if (Math.max(ax, bx) + reach < rsMin || Math.min(ax, bx) - reach > rsMax) continue;
        if (Math.max(ay, by) + reach < ruMin || Math.min(ay, by) - reach > ruMax) continue;
        scrActiveSegs.push(k);
      }
    }
  }
  const nSegs = scrActiveSegs.length;
  if (nSegs === 0) return;
  if (anyMultiCell && nSegs > 1) {
    scrActiveSegs.sort((a, b) => a - b);
  }

  ensureSegInit();
  const rs0 = rt.segColRs[validC0] as number;
  const ru0 = rt.segRowRu[validR0] as number;
  let batchCount = 0;
  for (let i = 0; i < nSegs; i++) {
    const k = scrActiveSegs[i] as number;
    const ax = p.ax[k] as number;
    const ay = p.ay[k] as number;
    const bx = p.bx[k] as number;
    const by = p.by[k] as number;
    const reach = p.reach[k] as number;
    const segMinX = Math.min(ax, bx) - reach;
    const segMaxX = Math.max(ax, bx) + reach;
    const segMinY = Math.min(ay, by) - reach;
    const segMaxY = Math.max(ay, by) + reach;

    let c0 = validC0 + Math.floor((segMinX - rs0) * invStep) - 1;
    if (c0 < validC0) c0 = validC0;
    while (c0 <= validC1 && (rt.segColRs[c0] as number) < segMinX) c0++;
    let c1 = validC0 + Math.ceil((segMaxX - rs0) * invStep) + 1;
    if (c1 > validC1) c1 = validC1;
    while (c1 >= c0 && (rt.segColRs[c1] as number) > segMaxX) c1--;
    if (c0 > c1) continue;

    let r0 = validR0 + Math.floor((segMinY - ru0) * invStep) - 1;
    if (r0 < validR0) r0 = validR0;
    while (r0 <= validR1 && (rt.segRowRu[r0] as number) < segMinY) r0++;
    let r1 = validR0 + Math.ceil((segMaxY - ru0) * invStep) + 1;
    if (r1 > validR1) r1 = validR1;
    while (r1 >= r0 && (rt.segRowRu[r1] as number) > segMaxY) r1--;
    if (r0 > r1) continue;

    packSegment(rt, batchCount++, p, k, c0, c1, r0, r1);
    if (batchCount === SEG_BATCH_CAP) {
      rt.segExports.applySegments(batchCount);
      batchCount = 0;
    }
  }
  if (batchCount > 0) rt.segExports.applySegments(batchCount);
}

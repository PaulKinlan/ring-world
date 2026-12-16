// Stage-3 2x2 bilinear lake stencil batching for fine grids and coarse provinces.
import { floorMod, TILE_HEIGHT_SAMPLES } from '@arcward/core';
import type { FineCarveGrid } from '../../fine/carve.ts';
import type { ProvinceCarve } from '../prepare.ts';
import {
  buildF64Runs,
  fineGridBlockAt,
  lakeNearEdge,
  relS,
  scrColKey,
  scrColRunC0,
  scrColRunC1,
  scrColRunVal,
  scrColSw,
  scrFineRowHasLakes,
  scrRowKey,
  scrRowRunR0,
  scrRowRunR1,
  scrRowRunVal,
  scrRowU,
} from './runtime-scratch.ts';
import {
  LAKE_BATCH_CAP,
  LAKE_HIT_BYTES,
  LAKE_HITS_MAX,
  SHORE_WAVE_MAX_M,
  SHORE_WAVE_SHARE,
  type TileCarveWasmRuntime,
} from './runtime-wasm.ts';

function flushLakeBatch(
  rt: TileCarveWasmRuntime,
  count: number,
  seed: number,
  cellM: number,
  wave: number,
  waveS: number,
  periodS: number,
  isFine: number,
): void {
  if (count <= 0) return;
  const hits = rt.glExports.evalLakes(count, seed, cellM, wave, waveS, periodS, isFine);
  if (hits > 0) {
    const bytes = hits * LAKE_HIT_BYTES;
    rt.segLakeHitsU8.set(rt.glLakeHitsU8.subarray(0, bytes), 0);
    rt.segExports.applyLakeHits(hits);
  }
}

export function applyFineLakes(
  rt: TileCarveWasmRuntime,
  fg: FineCarveGrid,
  provinceSeed: number,
  C: number,
  ensureSegInit: () => void,
): void {
  const cellM = fg.cellM;
  const subDiv = fg.subDiv;
  const cellsAround = fg.blocksAround * subDiv;
  const wave = Math.min(SHORE_WAVE_SHARE * cellM, SHORE_WAVE_MAX_M);
  const periodS = Math.max(1, Math.round(C / wave));
  const waveS = C / periodS;
  const seed = (provinceSeed ^ 0x6c61_6b65) | 0;

  // Quick per-block-row lake presence mask so lakeless rows skip all 67 columns on L12.
  const fgRows = fg.rows;
  const fgCols = fg.cols;
  const fgBj0 = fg.bj0;
  const blocks = fg.blocks;
  const useRowMask = fgRows <= scrFineRowHasLakes.length;
  if (useRowMask) {
    for (let br = 0; br < fgRows; br++) {
      let rowHas = 0;
      const base = br * fgCols;
      for (let bc = 0; bc < fgCols; bc++) {
        const blk = blocks[base + bc];
        if (blk && blk.lakeLevel.length > 0) {
          rowHas = 1;
          break;
        }
      }
      scrFineRowHasLakes[br] = rowHas;
    }
  }

  for (let c = 0; c < TILE_HEIGHT_SAMPLES; c++) {
    const sw = scrColSw[c] as number;
    rt.glColRs[c] = sw;
    scrColKey[c] = Math.floor(sw / cellM - 0.5);
  }
  for (let r = 0; r < TILE_HEIGHT_SAMPLES; r++) {
    const u = scrRowU[r] as number;
    rt.glRowRu[r] = u;
    scrRowKey[r] = Math.floor(u / cellM - 0.5);
  }
  const nColRuns = buildF64Runs(
    scrColKey,
    0,
    TILE_HEIGHT_SAMPLES - 1,
    scrColRunVal,
    scrColRunC0,
    scrColRunC1,
  );
  const nRowRuns = buildF64Runs(
    scrRowKey,
    0,
    TILE_HEIGHT_SAMPLES - 1,
    scrRowRunVal,
    scrRowRunR0,
    scrRowRunR1,
  );

  let batchCount = 0;
  let pendingMaxHits = 0;
  const lf = rt.glLakeBufF64;
  const li = rt.glLakeBufI32;

  for (let rr = 0; rr < nRowRuns; rr++) {
    const gj0 = scrRowRunVal[rr] as number;
    const bj0 = Math.floor(gj0 / subDiv);
    const lj0 = gj0 - bj0 * subDiv;
    if (useRowMask) {
      const r0Idx: number = bj0 - fgBj0;
      const r1Idx: number = lj0 < subDiv - 1 ? r0Idx : r0Idx + 1;
      const has0 = r0Idx >= 0 && r0Idx < fgRows && scrFineRowHasLakes[r0Idx] === 1;
      const has1 = r1Idx >= 0 && r1Idx < fgRows && scrFineRowHasLakes[r1Idx] === 1;
      if (!has0 && !has1) continue;
    }
    const r0 = scrRowRunR0[rr] as number;
    const r1 = scrRowRunR1[rr] as number;

    for (let cc = 0; cc < nColRuns; cc++) {
      const gi0 = scrColRunVal[cc] as number;
      const bi0 = Math.floor(gi0 / subDiv);
      const li0 = gi0 - bi0 * subDiv;

      let hasMask = 0;
      let dryMask = 0;
      let l0 = 0,
        l1 = 0,
        l2 = 0,
        l3 = 0;
      let d0 = 0,
        d1 = 0,
        d2 = 0,
        d3 = 0;

      if (gi0 >= 0 && gi0 + 1 < cellsAround && li0 < subDiv - 1 && lj0 < subDiv - 1) {
        const p = fineGridBlockAt(fg, bi0, bj0);
        if (!p || p.lakeLevel.length === 0 || (p.lakeNear[lj0 * p.nx + li0] as number) === 0)
          continue;
        const row0 = lj0 * p.nx + li0;
        const row1 = row0 + p.nx;
        const k0 = p.lakeIndex[row0] as number;
        const k1 = p.lakeIndex[row0 + 1] as number;
        const k2 = p.lakeIndex[row1] as number;
        const k3 = p.lakeIndex[row1 + 1] as number;
        if (k0 !== 0xffff) {
          hasMask |= 1;
          l0 = p.lakeLevel[k0] as number;
          d0 = p.lakeDepth[k0] as number;
          if (p.lakeDry[k0]) dryMask |= 1;
        }
        if (k1 !== 0xffff) {
          hasMask |= 2;
          l1 = p.lakeLevel[k1] as number;
          d1 = p.lakeDepth[k1] as number;
          if (p.lakeDry[k1]) dryMask |= 2;
        }
        if (k2 !== 0xffff) {
          hasMask |= 4;
          l2 = p.lakeLevel[k2] as number;
          d2 = p.lakeDepth[k2] as number;
          if (p.lakeDry[k2]) dryMask |= 4;
        }
        if (k3 !== 0xffff) {
          hasMask |= 8;
          l3 = p.lakeLevel[k3] as number;
          d3 = p.lakeDepth[k3] as number;
          if (p.lakeDry[k3]) dryMask |= 8;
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
          if (lid === 0xffff) continue;
          hasMask |= 1 << corner;
          const lv = p.lakeLevel[lid] as number;
          const dp = p.lakeDepth[lid] as number;
          if (p.lakeDry[lid]) dryMask |= 1 << corner;
          if (corner === 0) {
            l0 = lv;
            d0 = dp;
          } else if (corner === 1) {
            l1 = lv;
            d1 = dp;
          } else if (corner === 2) {
            l2 = lv;
            d2 = dp;
          } else {
            l3 = lv;
            d3 = dp;
          }
        }
      }
      if (hasMask === 0) continue;

      ensureSegInit();
      const c0 = scrColRunC0[cc] as number;
      const c1 = scrColRunC1[cc] as number;
      const cols = c1 - c0 + 1;
      const maxStripRows = Math.max(1, Math.floor(LAKE_HITS_MAX / (cols * 4)));
      for (let sr0 = r0; sr0 <= r1; sr0 += maxStripRows) {
        const sr1 = Math.min(r1, sr0 + maxStripRows - 1);
        const maxHits = cols * (sr1 - sr0 + 1) * 4;
        if (batchCount === LAKE_BATCH_CAP || pendingMaxHits + maxHits > LAKE_HITS_MAX) {
          flushLakeBatch(rt, batchCount, seed, cellM, wave, waveS, periodS, 1);
          batchCount = 0;
          pendingMaxHits = 0;
        }
        const fOff = batchCount * 16;
        const iOff = batchCount * 32;
        lf[fOff + 0] = l0;
        lf[fOff + 1] = l1;
        lf[fOff + 2] = l2;
        lf[fOff + 3] = l3;
        lf[fOff + 4] = d0;
        lf[fOff + 5] = d1;
        lf[fOff + 6] = d2;
        lf[fOff + 7] = d3;
        lf[fOff + 8] = gi0;
        lf[fOff + 9] = gj0;
        li[iOff + 20] = c0;
        li[iOff + 21] = c1;
        li[iOff + 22] = sr0;
        li[iOff + 23] = sr1;
        li[iOff + 24] = hasMask;
        li[iOff + 28] = dryMask;
        batchCount++;
        pendingMaxHits += maxHits;
      }
    }
  }
  if (batchCount > 0) {
    flushLakeBatch(rt, batchCount, seed, cellM, wave, waveS, periodS, 1);
  }
}

export function applyCoarseProvinceLakes(
  rt: TileCarveWasmRuntime,
  p: ProvinceCarve,
  colSAbs: Float64Array,
  C: number,
  ensureSegInit: () => void,
): void {
  const cM = p.cellM;
  let anyCol = false;
  for (let c = 0; c < TILE_HEIGHT_SAMPLES; c++) {
    const rs = relS(p, colSAbs[c] as number, C);
    rt.glColRs[c] = rs;
    const i0 = Math.floor(rs / cM - 0.5);
    scrColKey[c] = i0;
    if (i0 >= -1 && i0 < p.nx) anyCol = true;
  }
  if (!anyCol) return;
  let anyRow = false;
  for (let r = 0; r < TILE_HEIGHT_SAMPLES; r++) {
    const ru = (scrRowU[r] as number) - p.originU;
    rt.glRowRu[r] = ru;
    const j0 = Math.floor(ru / cM - 0.5);
    scrRowKey[r] = j0;
    if (j0 >= -1 && j0 < p.ny) anyRow = true;
  }
  if (!anyRow) return;

  const nColRuns = buildF64Runs(
    scrColKey,
    0,
    TILE_HEIGHT_SAMPLES - 1,
    scrColRunVal,
    scrColRunC0,
    scrColRunC1,
  );
  const nRowRuns = buildF64Runs(
    scrRowKey,
    0,
    TILE_HEIGHT_SAMPLES - 1,
    scrRowRunVal,
    scrRowRunR0,
    scrRowRunR1,
  );

  const lf = rt.glLakeBufF64;
  const li = rt.glLakeBufI32;
  const wave = Math.min(SHORE_WAVE_SHARE * cM, SHORE_WAVE_MAX_M);
  const seed = (p.provinceId ^ 0x6c61_6b65) | 0;
  let batchCount = 0;
  let pendingMaxHits = 0;

  for (let rr = 0; rr < nRowRuns; rr++) {
    const j0 = scrRowRunVal[rr] as number;
    if (j0 < -1 || j0 >= p.ny) continue;
    const r0 = scrRowRunR0[rr] as number;
    const r1 = scrRowRunR1[rr] as number;
    for (let cc = 0; cc < nColRuns; cc++) {
      const i0 = scrColRunVal[cc] as number;
      if (i0 < -1 || i0 >= p.nx) continue;
      const near =
        i0 >= 0 && j0 >= 0 ? (p.lakeNear[j0 * p.nx + i0] as number) : lakeNearEdge(p, i0, j0);
      if (near === 0) continue;

      const id0 =
        i0 >= 0 && j0 >= 0 && i0 < p.nx && j0 < p.ny
          ? (p.lakeIndex[j0 * p.nx + i0] as number)
          : 0xffff;
      const id1 =
        i0 + 1 >= 0 && j0 >= 0 && i0 + 1 < p.nx && j0 < p.ny
          ? (p.lakeIndex[j0 * p.nx + i0 + 1] as number)
          : 0xffff;
      const id2 =
        i0 >= 0 && j0 + 1 >= 0 && i0 < p.nx && j0 + 1 < p.ny
          ? (p.lakeIndex[(j0 + 1) * p.nx + i0] as number)
          : 0xffff;
      const id3 =
        i0 + 1 >= 0 && j0 + 1 >= 0 && i0 + 1 < p.nx && j0 + 1 < p.ny
          ? (p.lakeIndex[(j0 + 1) * p.nx + i0 + 1] as number)
          : 0xffff;
      if (id0 === 0xffff && id1 === 0xffff && id2 === 0xffff && id3 === 0xffff) continue;

      ensureSegInit();
      let dryMask = 0;
      const l0 = id0 !== 0xffff ? (p.lakeLevel[id0] as number) : 0;
      const d0 = id0 !== 0xffff ? (p.lakeDepth[id0] as number) : 0;
      if (id0 !== 0xffff && p.lakeDry[id0]) dryMask |= 1;
      const l1 = id1 !== 0xffff ? (p.lakeLevel[id1] as number) : 0;
      const d1 = id1 !== 0xffff ? (p.lakeDepth[id1] as number) : 0;
      if (id1 !== 0xffff && p.lakeDry[id1]) dryMask |= 2;
      const l2 = id2 !== 0xffff ? (p.lakeLevel[id2] as number) : 0;
      const d2 = id2 !== 0xffff ? (p.lakeDepth[id2] as number) : 0;
      if (id2 !== 0xffff && p.lakeDry[id2]) dryMask |= 4;
      const l3 = id3 !== 0xffff ? (p.lakeLevel[id3] as number) : 0;
      const d3 = id3 !== 0xffff ? (p.lakeDepth[id3] as number) : 0;
      if (id3 !== 0xffff && p.lakeDry[id3]) dryMask |= 8;

      const c0 = scrColRunC0[cc] as number;
      const c1 = scrColRunC1[cc] as number;
      const cols = c1 - c0 + 1;
      const maxStripRows = Math.max(1, Math.floor(LAKE_HITS_MAX / cols));
      for (let sr0 = r0; sr0 <= r1; sr0 += maxStripRows) {
        const sr1 = Math.min(r1, sr0 + maxStripRows - 1);
        const maxHits = cols * (sr1 - sr0 + 1);
        if (batchCount === LAKE_BATCH_CAP || pendingMaxHits + maxHits > LAKE_HITS_MAX) {
          flushLakeBatch(rt, batchCount, seed, cM, wave, wave, 0, 0);
          batchCount = 0;
          pendingMaxHits = 0;
        }
        const fOff = batchCount * 16;
        const iOff = batchCount * 32;
        lf[fOff + 0] = l0;
        lf[fOff + 1] = l1;
        lf[fOff + 2] = l2;
        lf[fOff + 3] = l3;
        lf[fOff + 4] = d0;
        lf[fOff + 5] = d1;
        lf[fOff + 6] = d2;
        lf[fOff + 7] = d3;
        lf[fOff + 8] = i0;
        lf[fOff + 9] = j0;
        li[iOff + 20] = c0;
        li[iOff + 21] = c1;
        li[iOff + 22] = sr0;
        li[iOff + 23] = sr1;
        li[iOff + 24] = id0;
        li[iOff + 25] = id1;
        li[iOff + 26] = id2;
        li[iOff + 27] = id3;
        li[iOff + 28] = dryMask;
        batchCount++;
        pendingMaxHits += maxHits;
      }
    }
  }
  if (batchCount > 0) {
    flushLakeBatch(rt, batchCount, seed, cM, wave, wave, 0, 0);
  }
}

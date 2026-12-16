// Stage-1 gully carving helpers for fine lattice blocks and coarse province grids.
import { TILE_HEIGHT_SAMPLES } from '@arcward/core';
import type { FineCarveGrid } from '../../fine/carve.ts';
import type { ProvinceCarve } from '../prepare.ts';
import {
  buildF64Runs,
  buildValidI32Runs,
  fineGridBlockAt,
  relS,
  scrColKey,
  scrColRunC0,
  scrColRunC1,
  scrColRunVal,
  scrColSw,
  scrRowKey,
  scrRowRunR0,
  scrRowRunR1,
  scrRowRunVal,
  scrRowU,
  scrRowUIn,
  scrSubColC0,
  scrSubColC1,
  scrSubColVal,
  scrSubRowR0,
  scrSubRowR1,
  scrSubRowVal,
} from './runtime-scratch.ts';
import type { TileCarveWasmRuntime } from './runtime-wasm.ts';

function dispatchGullyRuns(
  rt: TileCarveWasmRuntime,
  p: ProvinceCarve,
  nCi: number,
  nCj: number,
  checkDone: number,
): void {
  const cM = p.cellM;
  for (let jr = 0; jr < nCj; jr++) {
    const cj = scrSubRowVal[jr] as number;
    const rr0 = scrSubRowR0[jr] as number;
    const rr1 = scrSubRowR1[jr] as number;
    const rowCellOff = cj * p.nx;
    const cellY = cj * cM;
    for (let ic = 0; ic < nCi; ic++) {
      const ci = scrSubColVal[ic] as number;
      const cell = rowCellOff + ci;
      const dir = p.gullyDir[cell] as number;
      if (dir === 255 || dir < 0 || dir >= 8) continue;
      const seed = (p.provinceId * 0x9e37_79b1 + cell) | 0;
      rt.glExports.applyGullyRect(
        scrSubColC0[ic] as number,
        scrSubColC1[ic] as number,
        rr0,
        rr1,
        dir,
        seed,
        ci * cM,
        cellY,
        cM,
        checkDone,
      );
    }
  }
}

export function applyFineGullies(rt: TileCarveWasmRuntime, fg: FineCarveGrid, C: number): void {
  const blockM = fg.blockM;
  for (let col = 0; col < TILE_HEIGHT_SAMPLES; col++) {
    scrColKey[col] = Math.floor((scrColSw[col] as number) / blockM);
  }
  for (let row = 0; row < TILE_HEIGHT_SAMPLES; row++) {
    scrRowKey[row] = Math.floor((scrRowUIn[row] as number) / blockM);
  }
  const nColBlocks = buildF64Runs(
    scrColKey,
    0,
    TILE_HEIGHT_SAMPLES - 1,
    scrColRunVal,
    scrColRunC0,
    scrColRunC1,
  );
  const nRowBlocks = buildF64Runs(
    scrRowKey,
    0,
    TILE_HEIGHT_SAMPLES - 1,
    scrRowRunVal,
    scrRowRunR0,
    scrRowRunR1,
  );
  for (let br = 0; br < nRowBlocks; br++) {
    const bj = scrRowRunVal[br] as number;
    const r0 = scrRowRunR0[br] as number;
    const r1 = scrRowRunR1[br] as number;
    for (let bc = 0; bc < nColBlocks; bc++) {
      const bi = scrColRunVal[bc] as number;
      const p = fineGridBlockAt(fg, bi, bj);
      if (!p || !Number.isFinite(p.cellM) || p.cellM <= 0 || p.nx <= 0 || p.ny <= 0) continue;
      const c0 = scrColRunC0[bc] as number;
      const c1 = scrColRunC1[bc] as number;
      for (let c = c0; c <= c1; c++) {
        rt.glColRs[c] = relS(p, scrColSw[c] as number, C);
      }
      for (let r = r0; r <= r1; r++) {
        rt.glRowRu[r] = (scrRowUIn[r] as number) - p.originU;
      }
      const nCi = buildValidI32Runs(
        rt.glColRs,
        c0,
        c1,
        p.cellM,
        p.nx,
        scrSubColVal,
        scrSubColC0,
        scrSubColC1,
      );
      const nCj = buildValidI32Runs(
        rt.glRowRu,
        r0,
        r1,
        p.cellM,
        p.ny,
        scrSubRowVal,
        scrSubRowR0,
        scrSubRowR1,
      );
      dispatchGullyRuns(rt, p, nCi, nCj, 0);
    }
  }
}

export function applyCoarseGullies(
  rt: TileCarveWasmRuntime,
  provinces: readonly ProvinceCarve[],
  colSAbs: Float64Array,
  C: number,
): void {
  const np = provinces.length;
  const checkDone = np > 1 ? 1 : 0;
  if (checkDone) rt.glExports.clearGullyDone();
  for (let pi = 0; pi < np; pi++) {
    const p = provinces[pi] as ProvinceCarve;
    if (!Number.isFinite(p.cellM) || p.cellM <= 0 || p.nx <= 0 || p.ny <= 0) continue;
    for (let c = 0; c < TILE_HEIGHT_SAMPLES; c++) {
      rt.glColRs[c] = relS(p, colSAbs[c] as number, C);
    }
    const nCi = buildValidI32Runs(
      rt.glColRs,
      0,
      TILE_HEIGHT_SAMPLES - 1,
      p.cellM,
      p.nx,
      scrSubColVal,
      scrSubColC0,
      scrSubColC1,
    );
    if (nCi === 0) continue;
    for (let r = 0; r < TILE_HEIGHT_SAMPLES; r++) {
      rt.glRowRu[r] = (scrRowU[r] as number) - p.originU;
    }
    const nCj = buildValidI32Runs(
      rt.glRowRu,
      0,
      TILE_HEIGHT_SAMPLES - 1,
      p.cellM,
      p.ny,
      scrSubRowVal,
      scrSubRowR0,
      scrSubRowR1,
    );
    if (nCj === 0) continue;
    dispatchGullyRuns(rt, p, nCi, nCj, checkDone);
  }
}

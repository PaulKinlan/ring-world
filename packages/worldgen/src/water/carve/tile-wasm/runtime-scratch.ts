// Reusable per-tile scratch buffers and coordinate/run helpers (zero per-tile allocations).
import { floorMod, TILE_HEIGHT_SAMPLES } from '@arcward/core';
import type { FineCarveGrid } from '../../fine/carve.ts';
import type { ProvinceCarve } from '../prepare.ts';
import { emptyWaterInfo } from '../valley.ts';

export const scrColSw = new Float64Array(TILE_HEIGHT_SAMPLES);
export const scrRowU = new Float64Array(TILE_HEIGHT_SAMPLES);
export const scrRowUIn = new Float64Array(TILE_HEIGHT_SAMPLES);
export const scrColKey = new Float64Array(TILE_HEIGHT_SAMPLES);
export const scrRowKey = new Float64Array(TILE_HEIGHT_SAMPLES);
export const scrColRunVal = new Float64Array(TILE_HEIGHT_SAMPLES);
export const scrColRunC0 = new Int32Array(TILE_HEIGHT_SAMPLES);
export const scrColRunC1 = new Int32Array(TILE_HEIGHT_SAMPLES);
export const scrRowRunVal = new Float64Array(TILE_HEIGHT_SAMPLES);
export const scrRowRunR0 = new Int32Array(TILE_HEIGHT_SAMPLES);
export const scrRowRunR1 = new Int32Array(TILE_HEIGHT_SAMPLES);
export const scrSubColVal = new Int32Array(TILE_HEIGHT_SAMPLES);
export const scrSubColC0 = new Int32Array(TILE_HEIGHT_SAMPLES);
export const scrSubColC1 = new Int32Array(TILE_HEIGHT_SAMPLES);
export const scrSubRowVal = new Int32Array(TILE_HEIGHT_SAMPLES);
export const scrSubRowR0 = new Int32Array(TILE_HEIGHT_SAMPLES);
export const scrSubRowR1 = new Int32Array(TILE_HEIGHT_SAMPLES);
export const scrColBci = new Int32Array(TILE_HEIGHT_SAMPLES);
export const scrRowBcj = new Int32Array(TILE_HEIGHT_SAMPLES);
export const scrActiveSegs: number[] = [];
export let scrSegMark = new Uint32Array(4096);
let scrSegStamp = 1;
export const scrFineRowHasLakes = new Uint8Array(64);
export const scrOverflowInfo = emptyWaterInfo();

export function nextSegStamp(maxCount: number): number {
  if (scrSegMark.length < maxCount) {
    scrSegMark = new Uint32Array(Math.max(maxCount, scrSegMark.length * 2));
    scrSegStamp = 1;
    return 1;
  }
  scrSegStamp = (scrSegStamp + 1) >>> 0;
  if (scrSegStamp === 0) {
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

/** Partition `keys[lo..hi]` into maximal contiguous equal-value runs. */
export function buildF64Runs(
  keys: Float64Array,
  lo: number,
  hi: number,
  outVal: Float64Array,
  outStart: Int32Array,
  outEnd: Int32Array,
): number {
  if (lo > hi) return 0;
  let n = 0;
  let cur = keys[lo] as number;
  let start = lo;
  for (let i = lo + 1; i <= hi; i++) {
    const v = keys[i] as number;
    if (v !== cur) {
      outVal[n] = cur;
      outStart[n] = start;
      outEnd[n] = i - 1;
      n++;
      cur = v;
      start = i;
    }
  }
  outVal[n] = cur;
  outStart[n] = start;
  outEnd[n] = hi;
  return n + 1;
}

export function buildValidI32Runs(
  vals: Float64Array,
  lo: number,
  hi: number,
  cellM: number,
  limit: number,
  outVal: Int32Array,
  outStart: Int32Array,
  outEnd: Int32Array,
): number {
  let n = 0;
  let cur = -1;
  let start = -1;
  for (let i = lo; i <= hi; i++) {
    const idx = Math.floor((vals[i] as number) / cellM);
    if (idx >= 0 && idx < limit) {
      if (start < 0) {
        cur = idx;
        start = i;
      } else if (idx !== cur) {
        outVal[n] = cur;
        outStart[n] = start;
        outEnd[n] = i - 1;
        n++;
        cur = idx;
        start = i;
      }
    } else if (start >= 0) {
      outVal[n] = cur;
      outStart[n] = start;
      outEnd[n] = i - 1;
      n++;
      start = -1;
    }
  }
  if (start >= 0) {
    outVal[n] = cur;
    outStart[n] = start;
    outEnd[n] = hi;
    n++;
  }
  return n;
}

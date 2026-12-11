// Synchronous WebAssembly runtime & batch 67x67 tile-carve orchestrator for `@arcward/worldgen`
// (`packages/worldgen/src/water/carve/tile-wasm/runtime.ts`).
//
// Two zero-import <= 4,096 B WAT/WASM kernels with static linear memory (zero `memory.grow`):
//   1. `tile-gully-lake-kernel.wasm` (3,994 B): gullies, coarse/fine lake stencils (with 1-cell
//      cached 2D value noise), and `finalizeSimple` for the 80–95% of tiles with 0 segments & 0 lakes.
//   2. `tile-seg-kernel.wasm` (3,345 B): batched segment valley/bank/levee/flow carving,
//      lake-hit merging, contributor damping, and `finalizeFull`.
//
// Preserves strict 0-ULP IEEE-754 parity vs `carveInSet` + `gullyDepth` (`valley.ts` / `streams.ts`)
// across all ring classes (`small`, `bishop`, `orbital`, `tuned`, `great`), all LODs (`L0..L12`),
// wrap seams (`s = 0`), rim boundaries, overlapping valleys, and multi-block fine lakes.
import {
  floorMod,
  quantiseWaterFlow,
  TILE_HEIGHT_SAMPLES,
  TILE_MATERIAL_SAMPLES,
  WATER_KIND_IDS,
} from '@arcward/core';
import type { RingContext } from '../../../context/ring-context.ts';
import type { FineCarveGrid } from '../../fine/carve.ts';
import { interiorRimU } from '../../fine/sublattice.ts';
import type { ProvinceCarve } from '../prepare.ts';
import { type CarveSet, carveInSet, emptyWaterInfo } from '../valley.ts';
import { TILE_GULLY_LAKE_KERNEL_WASM_B64, TILE_SEG_KERNEL_WASM_B64 } from './bytes.ts';

const HEIGHT_COUNT = TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES; // 4489
const MATERIAL_COUNT = TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES; // 4225
const SEG_BATCH_CAP = 64;
const SEG_STRIDE_B = 160;
const SEG_BUF_OFF = 398_912;
const LAKE_BATCH_CAP = 256;
const LAKE_STRIDE_B = 128;
const LAKE_BUF_OFF = 89_088;
const LAKE_HITS_MAX = 3_400;
const GL_LAKE_HITS_OFF = 121_856;
const SEG_LAKE_HITS_OFF = 409_152;
const LAKE_HIT_BYTES = 40;

const SHORE_WAVE_SHARE = 0.3;
const SHORE_WAVE_MAX_M = 400;

interface GullyLakeExports {
  mem: WebAssembly.Memory;
  clearGullyDone(): void;
  applyGullyRect(
    c0: number,
    c1: number,
    r0: number,
    r1: number,
    dir: number,
    seed: number,
    cellX: number,
    cellY: number,
    cM: number,
    checkDone: number,
  ): void;
  evalLakes(
    count: number,
    seed: number,
    cellM: number,
    wave: number,
    waveS: number,
    periodS: number,
    isFine: number,
  ): number;
  finalizeSimple(waterLevelM: number): number;
}

interface SegExports {
  mem: WebAssembly.Memory;
  resetCarveBuffers(): void;
  applyLakeHits(count: number): void;
  applySegments(count: number): void;
  finalizeFull(waterLevelM: number): number;
}

interface TileCarveWasmRuntime {
  readonly glExports: GullyLakeExports;
  readonly glBaseH: Float64Array;
  readonly glColRs: Float64Array;
  readonly glRowRu: Float64Array;
  readonly glOutHeights: Float32Array;
  readonly glOutWaterSurf: Float32Array;
  readonly glOutWaterFlow: Int8Array;
  readonly glOutWaterKind: Uint8Array;
  readonly glSummaryF64: Float64Array;
  readonly glLakeBufF64: Float64Array;
  readonly glLakeBufI32: Int32Array;
  readonly glLakeHitsU8: Uint8Array;

  readonly segExports: SegExports;
  readonly segBaseH: Float64Array;
  readonly segColRs: Float64Array;
  readonly segRowRu: Float64Array;
  readonly segOverflowList: Int32Array;
  readonly segOutHeights: Float32Array;
  readonly segOutWaterSurf: Float32Array;
  readonly segOutWaterFlow: Int8Array;
  readonly segOutWaterKind: Uint8Array;
  readonly segSummaryF64: Float64Array;
  readonly segBufF64: Float64Array;
  readonly segBufI32: Int32Array;
  readonly segLakeHitsU8: Uint8Array;
}

export interface CarveTileResult {
  readonly minH: number;
  readonly maxH: number;
  readonly anyWater: boolean;
  readonly waterSurface: Float32Array | undefined;
  readonly waterFlow: Int8Array | undefined;
  readonly waterKind: Uint8Array | undefined;
}

let cachedGlBytes: Uint8Array<ArrayBuffer> | null = null;
let cachedSegBytes: Uint8Array<ArrayBuffer> | null = null;
let cachedRuntime: TileCarveWasmRuntime | null | undefined;
let forceTsFallback = false;

export function setForceTileCarveTsFallback(fallback: boolean): void {
  forceTsFallback = fallback;
}

function decodeBase64(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function getTileGullyLakeKernelWasmBytes(): Uint8Array<ArrayBuffer> {
  if (cachedGlBytes === null) cachedGlBytes = decodeBase64(TILE_GULLY_LAKE_KERNEL_WASM_B64);
  return cachedGlBytes;
}

export function getTileSegKernelWasmBytes(): Uint8Array<ArrayBuffer> {
  if (cachedSegBytes === null) cachedSegBytes = decodeBase64(TILE_SEG_KERNEL_WASM_B64);
  return cachedSegBytes;
}

function getRuntime(): TileCarveWasmRuntime | null {
  if (forceTsFallback) return null;
  if (cachedRuntime === undefined) {
    if (typeof WebAssembly !== 'object' || typeof atob !== 'function') {
      cachedRuntime = null;
      return null;
    }
    try {
      const glMod = new WebAssembly.Module(getTileGullyLakeKernelWasmBytes());
      const segMod = new WebAssembly.Module(getTileSegKernelWasmBytes());
      const glInst = new WebAssembly.Instance(glMod, {});
      const segInst = new WebAssembly.Instance(segMod, {});
      const glExports = glInst.exports as unknown as GullyLakeExports;
      const segExports = segInst.exports as unknown as SegExports;
      const glBuf = glExports.mem.buffer;
      const segBuf = segExports.mem.buffer;
      cachedRuntime = {
        glExports,
        glBaseH: new Float64Array(glBuf, 0, HEIGHT_COUNT),
        glColRs: new Float64Array(glBuf, 35_920, TILE_HEIGHT_SAMPLES),
        glRowRu: new Float64Array(glBuf, 36_464, TILE_HEIGHT_SAMPLES),
        glOutHeights: new Float32Array(glBuf, 41_504, HEIGHT_COUNT),
        glOutWaterSurf: new Float32Array(glBuf, 59_464, MATERIAL_COUNT),
        glOutWaterFlow: new Int8Array(glBuf, 76_368, MATERIAL_COUNT * 2),
        glOutWaterKind: new Uint8Array(glBuf, 84_824, MATERIAL_COUNT),
        glSummaryF64: new Float64Array(glBuf, 89_056, 4),
        glLakeBufF64: new Float64Array(glBuf, LAKE_BUF_OFF, (LAKE_BATCH_CAP * LAKE_STRIDE_B) / 8),
        glLakeBufI32: new Int32Array(glBuf, LAKE_BUF_OFF, (LAKE_BATCH_CAP * LAKE_STRIDE_B) / 4),
        glLakeHitsU8: new Uint8Array(glBuf, GL_LAKE_HITS_OFF, LAKE_HITS_MAX * LAKE_HIT_BYTES + 320),

        segExports,
        segBaseH: new Float64Array(segBuf, 0, HEIGHT_COUNT),
        segColRs: new Float64Array(segBuf, 35_920, TILE_HEIGHT_SAMPLES),
        segRowRu: new Float64Array(segBuf, 36_464, TILE_HEIGHT_SAMPLES),
        segOverflowList: new Int32Array(segBuf, 333_360, HEIGHT_COUNT),
        segOutHeights: new Float32Array(segBuf, 351_320, HEIGHT_COUNT),
        segOutWaterSurf: new Float32Array(segBuf, 369_280, MATERIAL_COUNT),
        segOutWaterFlow: new Int8Array(segBuf, 386_184, MATERIAL_COUNT * 2),
        segOutWaterKind: new Uint8Array(segBuf, 394_640, MATERIAL_COUNT),
        segSummaryF64: new Float64Array(segBuf, 398_872, 4),
        segBufF64: new Float64Array(segBuf, SEG_BUF_OFF, (SEG_BATCH_CAP * SEG_STRIDE_B) / 8),
        segBufI32: new Int32Array(segBuf, SEG_BUF_OFF, (SEG_BATCH_CAP * SEG_STRIDE_B) / 4),
        segLakeHitsU8: new Uint8Array(
          segBuf,
          SEG_LAKE_HITS_OFF,
          LAKE_HITS_MAX * LAKE_HIT_BYTES + 320,
        ),
      };
    } catch {
      cachedRuntime = null;
      return null;
    }
  }
  return cachedRuntime;
}

export function hasTileCarveWasmRuntime(): boolean {
  return getRuntime() !== null;
}

// Reusable scratch arrays (zero per-tile allocations)
const scrColSw = new Float64Array(TILE_HEIGHT_SAMPLES);
const scrRowU = new Float64Array(TILE_HEIGHT_SAMPLES);
const scrRowUIn = new Float64Array(TILE_HEIGHT_SAMPLES);
const scrColKey = new Float64Array(TILE_HEIGHT_SAMPLES);
const scrRowKey = new Float64Array(TILE_HEIGHT_SAMPLES);
const scrColRunVal = new Float64Array(TILE_HEIGHT_SAMPLES);
const scrColRunC0 = new Int32Array(TILE_HEIGHT_SAMPLES);
const scrColRunC1 = new Int32Array(TILE_HEIGHT_SAMPLES);
const scrRowRunVal = new Float64Array(TILE_HEIGHT_SAMPLES);
const scrRowRunR0 = new Int32Array(TILE_HEIGHT_SAMPLES);
const scrRowRunR1 = new Int32Array(TILE_HEIGHT_SAMPLES);
const scrSubColVal = new Int32Array(TILE_HEIGHT_SAMPLES);
const scrSubColC0 = new Int32Array(TILE_HEIGHT_SAMPLES);
const scrSubColC1 = new Int32Array(TILE_HEIGHT_SAMPLES);
const scrSubRowVal = new Int32Array(TILE_HEIGHT_SAMPLES);
const scrSubRowR0 = new Int32Array(TILE_HEIGHT_SAMPLES);
const scrSubRowR1 = new Int32Array(TILE_HEIGHT_SAMPLES);
const scrColBci = new Int32Array(TILE_HEIGHT_SAMPLES);
const scrRowBcj = new Int32Array(TILE_HEIGHT_SAMPLES);
const scrActiveSegs: number[] = [];
let scrSegMark = new Uint32Array(4096);
let scrSegStamp = 1;
const scrFineRowHasLakes = new Uint8Array(64);
const scrOverflowInfo = emptyWaterInfo();

function nextSegStamp(maxCount: number): number {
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

function lakeNearEdge(p: ProvinceCarve, i0: number, j0: number): number {
  for (let c = 0; c < 4; c++) {
    const ii = i0 + (c & 1);
    const jj = j0 + (c >> 1);
    if (ii >= 0 && jj >= 0 && ii < p.nx && jj < p.ny && p.lakeIndex[jj * p.nx + ii] !== 0xffff)
      return 1;
  }
  return 0;
}

/** Partition `keys[lo..hi]` into maximal contiguous equal-value runs. */
function buildF64Runs(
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

function buildValidI32Runs(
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

/**
 * Batch-carve a full 67x67 tile grid in WebAssembly with strict 0-ULP parity vs `carveInSet`.
 * Returns `null` if Wasm is unavailable or inputs fall outside fast-path preconditions so the
 * caller transparently runs its pure-TS `carveInSet` loop.
 */
export function carveTileGridWasm(
  ctx: RingContext,
  tileSet: CarveSet,
  colSAbs: Float64Array,
  baseTuVert: number,
  step: number,
  baseH: Float64Array,
  gullies: boolean,
  outHeights: Float32Array,
): CarveTileResult | null {
  const rt = getRuntime();
  if (rt === null) return null;
  if (
    !ctx ||
    typeof ctx !== 'object' ||
    !ctx.spec ||
    !Number.isFinite(ctx.spec.circumferenceM) ||
    ctx.spec.circumferenceM <= 0 ||
    !Number.isFinite(ctx.waterLevelM) ||
    !Number.isFinite(ctx.halfWidthM) ||
    ctx.halfWidthM <= 0 ||
    !tileSet ||
    tileSet.ctx !== ctx ||
    !Number.isFinite(step) ||
    step <= 0 ||
    !Number.isFinite(baseTuVert) ||
    baseH.length < HEIGHT_COUNT ||
    colSAbs.length < TILE_HEIGHT_SAMPLES ||
    outHeights.length < HEIGHT_COUNT
  ) {
    return null;
  }

  const C = ctx.spec.circumferenceM;
  const fg = tileSet.fineGrid;
  if (fg !== null && fg.blocksAround < 3) {
    // Tiny synthetic test rings where fine block halo wraps onto itself use TS fallback.
    return null;
  }

  for (let col = 0; col < TILE_HEIGHT_SAMPLES; col++) {
    const sAbs = colSAbs[col] as number;
    if (!Number.isFinite(sAbs)) return null;
    scrColSw[col] = sAbs >= 0 && sAbs < C ? sAbs : floorMod(sAbs, C);
  }
  const halfW = ctx.halfWidthM;
  for (let row = 0; row < TILE_HEIGHT_SAMPLES; row++) {
    const u = (baseTuVert + (row - 1)) * step;
    if (!Number.isFinite(u)) return null;
    scrRowU[row] = u;
    if (gullies && fg !== null) {
      scrRowUIn[row] = interiorRimU(u, halfW);
    }
  }

  // Copy raw base heights into gully-lake WASM linear memory (35.9 KiB).
  rt.glBaseH.set(baseH.length === HEIGHT_COUNT ? baseH : baseH.subarray(0, HEIGHT_COUNT));

  // ---- Stage 1: Gullies (L0..L2 only) ----
  const provinces = tileSet.provinces;
  const np = provinces.length;
  if (gullies) {
    if (fg !== null && fg.cols > 0 && fg.rows > 0) {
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
                0,
              );
            }
          }
        }
      }
    } else if (fg === null && np > 0) {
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
    }
  }

  // ---- Stage 2 & 3: Lazy Segment & Lake Carving ----
  let segInited = false;
  const ensureSegInit = (): void => {
    if (!segInited) {
      rt.segBaseH.set(rt.glBaseH);
      rt.segExports.resetCarveBuffers();
      segInited = true;
    }
  };

  /** Apply all active segments of block `p` overlapping the tile in strictly ascending `k` order. */
  const runBlockSegments = (p: ProvinceCarve, useSw: boolean): boolean => {
    if (p.count <= 0) return true;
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
    if (uLast < uMinB || uFirst >= uMaxB) return true;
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
    if (validR0 < 0) return true;

    // O(1) column range clip when tile columns are monotonic in block-relative s (99.9%+ of tiles).
    const rsFirst = relS(p, srcS[0] as number, C);
    const rsLast = relS(p, srcS[TILE_HEIGHT_SAMPLES - 1] as number, C);
    const rsMinB = -pad * cM;
    const rsMaxB = (p.nx + pad) * cM;
    let cScan0 = 0;
    let cScan1 = TILE_HEIGHT_SAMPLES - 1;
    const expectedSpan = (TILE_HEIGHT_SAMPLES - 1) * step;
    if (rsLast >= rsFirst && Math.abs(rsLast - rsFirst - expectedSpan) < step * 0.5) {
      if (rsLast < rsMinB || rsFirst >= rsMaxB) return true;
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
    if (validC0 < 0) return true;

    // Sparse coarse-LOD mode (step >= cellM, e.g. L10..L12) OR non-contiguous wrap:
    // Each valid (row, col) sits in its own lattice cell; probe bucket directly without scanning empty cells.
    if (step >= cM || !contiguousC || !monoC) {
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
            const segMinX = Math.min(ax, bx) - reach;
            const segMaxX = Math.max(ax, bx) + reach;
            if (rs < segMinX || rs > segMaxX) continue;
            const segMinY = Math.min(ay, by) - reach;
            const segMaxY = Math.max(ay, by) + reach;
            if (ru < segMinY || ru > segMaxY) continue;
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
      return true;
    }

    // Fine/Mid LOD mode (step < cellM, L0..L9): scan only the 1..N overlapping bucket cells,
    // deduplicate unique segments in ascending `k` order, and clip each to its tight [c0..c1] x [r0..r1] box.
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
    if (nSegs === 0) return true;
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
    return true;
  };

  if (fg !== null) {
    if (fg.cols > 0 && fg.rows > 0 && (fg.hasSegments || fg.hasLakes)) {
      // 1. Fine segments in exact (bj, bi, k) canonical order matching valley.ts lines 712-718.
      if (fg.hasSegments) {
        const blocks = fg.blocks;
        const totalBlocks = fg.rows * fg.cols;
        for (let bIdx = 0; bIdx < totalBlocks; bIdx++) {
          const p = blocks[bIdx];
          if (!p || p.count === 0) continue;
          runBlockSegments(p, true);
        }
      }

      // 2. Fine cross-block 2x2 bilinear lake stencil matching valley.ts lines 725-832.
      if (fg.hasLakes) {
        const cellM = fg.cellM;
        const subDiv = fg.subDiv;
        const cellsAround = fg.blocksAround * subDiv;
        const wave = Math.min(SHORE_WAVE_SHARE * cellM, SHORE_WAVE_MAX_M);
        const periodS = Math.max(1, Math.round(C / wave));
        const waveS = C / periodS;
        const seed = (ctx.provinceSeed ^ 0x6c61_6b65) | 0;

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
    }
  } else {
    // Coarse provinces: preserve exact per-province `(segments, lakes)` order (`valley.ts` lines 835-876).
    const lf = rt.glLakeBufF64;
    const li = rt.glLakeBufI32;
    for (let pi = 0; pi < np; pi++) {
      const p = provinces[pi] as ProvinceCarve;
      if (p.count > 0) {
        runBlockSegments(p, false);
      }
      if (p.lakeLevel.length === 0) continue;

      const cM = p.cellM;
      let anyCol = false;
      for (let c = 0; c < TILE_HEIGHT_SAMPLES; c++) {
        const rs = relS(p, colSAbs[c] as number, C);
        rt.glColRs[c] = rs;
        const i0 = Math.floor(rs / cM - 0.5);
        scrColKey[c] = i0;
        if (i0 >= -1 && i0 < p.nx) anyCol = true;
      }
      if (!anyCol) continue;
      let anyRow = false;
      for (let r = 0; r < TILE_HEIGHT_SAMPLES; r++) {
        const ru = (scrRowU[r] as number) - p.originU;
        rt.glRowRu[r] = ru;
        const j0 = Math.floor(ru / cM - 0.5);
        scrRowKey[r] = j0;
        if (j0 >= -1 && j0 < p.ny) anyRow = true;
      }
      if (!anyRow) continue;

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
  }

  // ---- Stage 4: Finalize ----
  if (!segInited) {
    const anyWater = rt.glExports.finalizeSimple(ctx.waterLevelM) !== 0;
    outHeights.set(rt.glOutHeights);
    const minH = rt.glSummaryF64[0] as number;
    const maxH = rt.glSummaryF64[1] as number;
    if (!anyWater) {
      return {
        minH,
        maxH,
        anyWater: false,
        waterSurface: undefined,
        waterFlow: undefined,
        waterKind: undefined,
      };
    }
    const waterSurface = new Float32Array(MATERIAL_COUNT);
    const waterFlow = new Int8Array(MATERIAL_COUNT * 2);
    const waterKind = new Uint8Array(MATERIAL_COUNT);
    waterSurface.set(rt.glOutWaterSurf);
    waterFlow.set(rt.glOutWaterFlow);
    waterKind.set(rt.glOutWaterKind);
    return { minH, maxH, anyWater: true, waterSurface, waterFlow, waterKind };
  }

  const packed = rt.segExports.finalizeFull(ctx.waterLevelM);
  let anyWater = (packed & 1) !== 0;
  const ovCount = packed >>> 1;
  outHeights.set(rt.segOutHeights);
  let minH = rt.segSummaryF64[0] as number;
  let maxH = rt.segSummaryF64[1] as number;

  let waterSurface: Float32Array | undefined;
  let waterFlow: Int8Array | undefined;
  let waterKind: Uint8Array | undefined;
  if (anyWater) {
    waterSurface = new Float32Array(MATERIAL_COUNT);
    waterFlow = new Int8Array(MATERIAL_COUNT * 2);
    waterKind = new Uint8Array(MATERIAL_COUNT);
    waterSurface.set(rt.segOutWaterSurf);
    waterFlow.set(rt.segOutWaterFlow);
    waterKind.set(rt.segOutWaterKind);
  }

  // Exact 0-ULP tie-breaker for the rare pixels hit by 3+ overlapping contributors with raise > 0.
  if (ovCount > 0) {
    for (let oi = 0; oi < ovCount; oi++) {
      const idx = rt.segOverflowList[oi] as number;
      const row = (idx / TILE_HEIGHT_SAMPLES) | 0;
      const col = idx - row * TILE_HEIGHT_SAMPLES;
      const interior =
        row >= 1 && row <= TILE_MATERIAL_SAMPLES && col >= 1 && col <= TILE_MATERIAL_SAMPLES;
      const h = carveInSet(
        tileSet,
        colSAbs[col] as number,
        scrRowU[row] as number,
        baseH[idx] as number,
        gullies,
        interior ? scrOverflowInfo : null,
      );
      outHeights[idx] = Math.fround(h);
      if (interior) {
        const m = (row - 1) * TILE_MATERIAL_SAMPLES + (col - 1);
        if (scrOverflowInfo.kind !== WATER_KIND_IDS.none) {
          if (!waterSurface || !waterFlow || !waterKind) {
            waterSurface = new Float32Array(MATERIAL_COUNT);
            waterSurface.fill(Number.NaN);
            waterFlow = new Int8Array(MATERIAL_COUNT * 2);
            waterKind = new Uint8Array(MATERIAL_COUNT);
          }
          waterKind[m] = scrOverflowInfo.kind;
          waterSurface[m] = scrOverflowInfo.surfaceM;
          waterFlow[2 * m] =
            scrOverflowInfo.flowS !== 0 ? quantiseWaterFlow(scrOverflowInfo.flowS) : 0;
          waterFlow[2 * m + 1] =
            scrOverflowInfo.flowU !== 0 ? quantiseWaterFlow(scrOverflowInfo.flowU) : 0;
          anyWater = true;
        } else if (waterSurface && waterFlow && waterKind) {
          waterKind[m] = WATER_KIND_IDS.none;
          waterSurface[m] = Number.NaN;
          waterFlow[2 * m] = 0;
          waterFlow[2 * m + 1] = 0;
        }
      }
    }
    // Recompute exact minH / maxH (and confirm anyWater if an overflow pixel dried out).
    minH = Number.POSITIVE_INFINITY;
    maxH = Number.NEGATIVE_INFINITY;
    for (let i = 0; i < HEIGHT_COUNT; i++) {
      const hf = outHeights[i] as number;
      if (hf < minH) minH = hf;
      if (hf > maxH) maxH = hf;
    }
    if (anyWater && waterKind) {
      anyWater = false;
      for (let m = 0; m < MATERIAL_COUNT; m++) {
        if ((waterKind[m] as number) !== WATER_KIND_IDS.none) {
          anyWater = true;
          break;
        }
      }
      if (!anyWater) {
        waterSurface = undefined;
        waterFlow = undefined;
        waterKind = undefined;
      }
    }
  }

  return { minH, maxH, anyWater, waterSurface, waterFlow, waterKind };
}

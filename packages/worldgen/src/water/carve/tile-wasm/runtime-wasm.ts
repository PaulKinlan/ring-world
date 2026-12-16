// WASM module/instance cache, idle linear-memory disposal, and shared layout constants for 67x67 tile carving.
import { TILE_HEIGHT_SAMPLES, TILE_MATERIAL_SAMPLES } from '@arcward/core';
import { createWasmIdleController } from '../../../context/wasm-idle.ts';
import { TILE_GULLY_LAKE_KERNEL_WASM_B64, TILE_SEG_KERNEL_WASM_B64 } from './bytes.ts';

export const HEIGHT_COUNT = TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES; // 4489
export const MATERIAL_COUNT = TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES; // 4225
export const SEG_BATCH_CAP = 64;
const SEG_STRIDE_B = 160;
const SEG_BUF_OFF = 398_912;
export const LAKE_BATCH_CAP = 256;
const LAKE_STRIDE_B = 128;
const LAKE_BUF_OFF = 89_088;
export const LAKE_HITS_MAX = 3_400;
const GL_LAKE_HITS_OFF = 121_856;
const SEG_LAKE_HITS_OFF = 409_152;
export const LAKE_HIT_BYTES = 40;
const LAKE_HITS_BYTES = LAKE_HITS_MAX * LAKE_HIT_BYTES + 320;
export const SHORE_WAVE_SHARE = 0.3;
export const SHORE_WAVE_MAX_M = 400;

export interface GullyLakeExports {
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

export interface SegExports {
  mem: WebAssembly.Memory;
  resetCarveBuffers(): void;
  applyLakeHits(count: number): void;
  applySegments(count: number): void;
  finalizeFull(waterLevelM: number): number;
}

export interface TileCarveWasmRuntime {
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
let cachedGlMod: WebAssembly.Module | null = null;
let cachedSegMod: WebAssembly.Module | null = null;
let cachedRuntime: TileCarveWasmRuntime | null | undefined;
let forceTsFallback = false;
const idleController = createWasmIdleController(() => {
  cachedRuntime = undefined;
});

/** Drop linear-memory WASM instances (13 pages / 832 KiB) while keeping compiled modules cached. */
export function disposeTileCarveWasmInstances(): void {
  idleController.dispose();
}

export function touchTileCarveWasmIdle(): void {
  idleController.touch();
}

export function getTileCarveWasmMemoryBytesForTest(): number {
  return cachedRuntime
    ? cachedRuntime.glExports.mem.buffer.byteLength + cachedRuntime.segExports.mem.buffer.byteLength
    : 0;
}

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

/** Lazily compile/instantiate the bounded 13-page tile-carve WASM runtime and refresh idle timer. */
export function getTileCarveWasmRuntime(): TileCarveWasmRuntime | null {
  if (forceTsFallback) return null;
  if (cachedRuntime === undefined) {
    if (typeof WebAssembly !== 'object' || typeof atob !== 'function') {
      cachedRuntime = null;
      return null;
    }
    try {
      cachedGlMod ??= new WebAssembly.Module(getTileGullyLakeKernelWasmBytes());
      cachedSegMod ??= new WebAssembly.Module(getTileSegKernelWasmBytes());
      const glInst = new WebAssembly.Instance(cachedGlMod, {});
      const segInst = new WebAssembly.Instance(cachedSegMod, {});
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
        glLakeHitsU8: new Uint8Array(glBuf, GL_LAKE_HITS_OFF, LAKE_HITS_BYTES),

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
        segLakeHitsU8: new Uint8Array(segBuf, SEG_LAKE_HITS_OFF, LAKE_HITS_BYTES),
      };
    } catch {
      cachedRuntime = null;
      return null;
    }
  }
  if (cachedRuntime) idleController.touch();
  return cachedRuntime;
}

export function hasTileCarveWasmRuntime(): boolean {
  return getTileCarveWasmRuntime() !== null;
}

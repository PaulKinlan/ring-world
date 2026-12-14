// Synchronous WebAssembly runtime & TS fallback bridge for `@arcward/worldgen` water carve
// (`packages/worldgen/src/water/carve/wasm/index.ts`, #1492, #6130).
//
// `carve-kernel.wasm` is 3,889 bytes (<= 4,096 B) with Fixed-Width `v128` SIMD and zero external
// imports so `new WebAssembly.Module` compiles synchronously without async APIs.
// Environments blocking runtime Wasm compilation (such as Cloudflare Workers) fall back to pure TS.
import { CARVE_KERNEL_WASM_B64 } from './bytes.ts';

export const CARVE_WASM_MAX_N = 40_960;
export const CARVE_WASM_MAX_SEGS = 40_960;
export const CARVE_WASM_MAX_OUTFLOW_CELLS = 20_479;
const BUCKET_ITEMS_BYTE_OFFSET = 5_570_568;

interface CarveKernelExports {
  mem: WebAssembly.Memory;
  prepTopoAndMainUp(n: number, nx: number): void;
  prepareCellMasksAndActive(n: number): number;
  finalizeSegmentProps(count: number, seed: number, provinceId: number, cellM: number): void;
  buildBucketsPhase1(count: number, nx: number, ny: number, invCellM: number): number;
  buildBucketsPhase2(count: number, nx: number, ny: number, invCellM: number): void;
  buildLakeNear(nx: number, ny: number): void;
}

export interface CarveWasmRuntime {
  readonly exports: CarveKernelExports;
  lastBuf: ArrayBuffer;
  netDown: Uint8Array;
  netDischarge: Float32Array;
  levelL: Float64Array;
  mainUp: Int32Array;
  netFlags: Uint8Array;
  gullyDir: Uint8Array;
  outflowMeta: Int32Array;
  activeCells: Int32Array;
  lakeIndex: Uint16Array;
  lakeNear: Uint8Array;
  segAx: Float64Array;
  segAy: Float64Array;
  segBx: Float64Array;
  segBy: Float64Array;
  segWa: Float64Array;
  segWb: Float64Array;
  segHa: Float64Array;
  segHb: Float64Array;
  segM1: Float64Array;
  segM2: Float64Array;
  segValley: Float64Array;
  segReach: Float64Array;
  segSalt: Int32Array;
  bucketStart: Int32Array;
  bucketItems: Int32Array;
}

const CARVE_IDLE_RELEASE_MS = 250;

let cachedModule: WebAssembly.Module | null | undefined;
let cachedRuntime: CarveWasmRuntime | null | undefined;
let idleReleaseTimer: ReturnType<typeof setTimeout> | null = null;
let forceTsFallback = false;

export function setForceWaterCarveTsFallback(fallback: boolean): void {
  forceTsFallback = fallback;
}

function clearCarveIdleTimer(): void {
  if (idleReleaseTimer !== null) {
    clearTimeout(idleReleaseTimer);
    idleReleaseTimer = null;
  }
}

/** Releases the 96-page linear WASM instance while keeping the compiled Module cached. */
export function disposeCarveWasmInstance(): void {
  clearCarveIdleTimer();
  cachedRuntime = undefined;
}

function scheduleCarveIdleRelease(): void {
  clearCarveIdleTimer();
  if (typeof setTimeout !== 'function') return;
  const timer = setTimeout(() => {
    idleReleaseTimer = null;
    cachedRuntime = undefined;
  }, CARVE_IDLE_RELEASE_MS);
  if (typeof timer === 'object' && timer !== null && 'unref' in timer) {
    (timer as { unref?: () => void }).unref?.();
  }
  idleReleaseTimer = timer;
}

function getWaterCarveWasmModule(): WebAssembly.Module | null {
  if (cachedModule !== undefined) return cachedModule;
  if (typeof WebAssembly !== 'object' || typeof atob !== 'function') {
    cachedModule = null;
    return null;
  }
  try {
    cachedModule = new WebAssembly.Module(decodeBase64(CARVE_KERNEL_WASM_B64));
    return cachedModule;
  } catch {
    cachedModule = null;
    return null;
  }
}

function decodeBase64(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function bindViews(exports: CarveKernelExports, rt?: CarveWasmRuntime): CarveWasmRuntime {
  const buf = exports.mem.buffer;
  const maxItems = ((buf.byteLength - BUCKET_ITEMS_BYTE_OFFSET) / 4) | 0;
  if (!rt) {
    return {
      exports,
      lastBuf: buf,
      netDown: new Uint8Array(buf, 0, CARVE_WASM_MAX_N),
      netDischarge: new Float32Array(buf, 40_960, CARVE_WASM_MAX_N),
      levelL: new Float64Array(buf, 204_800, CARVE_WASM_MAX_N),
      mainUp: new Int32Array(buf, 532_480, CARVE_WASM_MAX_N),
      netFlags: new Uint8Array(buf, 696_320, CARVE_WASM_MAX_N),
      gullyDir: new Uint8Array(buf, 737_280, CARVE_WASM_MAX_N),
      outflowMeta: new Int32Array(buf, 778_240, CARVE_WASM_MAX_OUTFLOW_CELLS + 1),
      activeCells: new Int32Array(buf, 860_160, CARVE_WASM_MAX_N),
      lakeIndex: new Uint16Array(buf, 1_024_000, CARVE_WASM_MAX_N),
      lakeNear: new Uint8Array(buf, 1_105_920, CARVE_WASM_MAX_N),
      segAx: new Float64Array(buf, 1_146_880, CARVE_WASM_MAX_SEGS),
      segAy: new Float64Array(buf, 1_474_560, CARVE_WASM_MAX_SEGS),
      segBx: new Float64Array(buf, 1_802_240, CARVE_WASM_MAX_SEGS),
      segBy: new Float64Array(buf, 2_129_920, CARVE_WASM_MAX_SEGS),
      segWa: new Float64Array(buf, 2_457_600, CARVE_WASM_MAX_SEGS),
      segWb: new Float64Array(buf, 2_785_280, CARVE_WASM_MAX_SEGS),
      segHa: new Float64Array(buf, 3_112_960, CARVE_WASM_MAX_SEGS),
      segHb: new Float64Array(buf, 3_440_640, CARVE_WASM_MAX_SEGS),
      segM1: new Float64Array(buf, 3_768_320, CARVE_WASM_MAX_SEGS),
      segM2: new Float64Array(buf, 4_096_000, CARVE_WASM_MAX_SEGS),
      segValley: new Float64Array(buf, 4_423_680, CARVE_WASM_MAX_SEGS),
      segReach: new Float64Array(buf, 4_751_360, CARVE_WASM_MAX_SEGS),
      segSalt: new Int32Array(buf, 5_079_040, CARVE_WASM_MAX_SEGS),
      bucketStart: new Int32Array(buf, 5_242_880, CARVE_WASM_MAX_N + 1),
      bucketItems: new Int32Array(buf, BUCKET_ITEMS_BYTE_OFFSET, Math.max(0, maxItems)),
    };
  }
  rt.lastBuf = buf;
  rt.netDown = new Uint8Array(buf, 0, CARVE_WASM_MAX_N);
  rt.netDischarge = new Float32Array(buf, 40_960, CARVE_WASM_MAX_N);
  rt.levelL = new Float64Array(buf, 204_800, CARVE_WASM_MAX_N);
  rt.mainUp = new Int32Array(buf, 532_480, CARVE_WASM_MAX_N);
  rt.netFlags = new Uint8Array(buf, 696_320, CARVE_WASM_MAX_N);
  rt.gullyDir = new Uint8Array(buf, 737_280, CARVE_WASM_MAX_N);
  rt.outflowMeta = new Int32Array(buf, 778_240, CARVE_WASM_MAX_OUTFLOW_CELLS + 1);
  rt.activeCells = new Int32Array(buf, 860_160, CARVE_WASM_MAX_N);
  rt.lakeIndex = new Uint16Array(buf, 1_024_000, CARVE_WASM_MAX_N);
  rt.lakeNear = new Uint8Array(buf, 1_105_920, CARVE_WASM_MAX_N);
  rt.segAx = new Float64Array(buf, 1_146_880, CARVE_WASM_MAX_SEGS);
  rt.segAy = new Float64Array(buf, 1_474_560, CARVE_WASM_MAX_SEGS);
  rt.segBx = new Float64Array(buf, 1_802_240, CARVE_WASM_MAX_SEGS);
  rt.segBy = new Float64Array(buf, 2_129_920, CARVE_WASM_MAX_SEGS);
  rt.segWa = new Float64Array(buf, 2_457_600, CARVE_WASM_MAX_SEGS);
  rt.segWb = new Float64Array(buf, 2_785_280, CARVE_WASM_MAX_SEGS);
  rt.segHa = new Float64Array(buf, 3_112_960, CARVE_WASM_MAX_SEGS);
  rt.segHb = new Float64Array(buf, 3_440_640, CARVE_WASM_MAX_SEGS);
  rt.segM1 = new Float64Array(buf, 3_768_320, CARVE_WASM_MAX_SEGS);
  rt.segM2 = new Float64Array(buf, 4_096_000, CARVE_WASM_MAX_SEGS);
  rt.segValley = new Float64Array(buf, 4_423_680, CARVE_WASM_MAX_SEGS);
  rt.segReach = new Float64Array(buf, 4_751_360, CARVE_WASM_MAX_SEGS);
  rt.segSalt = new Int32Array(buf, 5_079_040, CARVE_WASM_MAX_SEGS);
  rt.bucketStart = new Int32Array(buf, 5_242_880, CARVE_WASM_MAX_N + 1);
  rt.bucketItems = new Int32Array(buf, BUCKET_ITEMS_BYTE_OFFSET, Math.max(0, maxItems));
  return rt;
}

export function getWaterCarveWasmRuntime(): CarveWasmRuntime | null {
  if (forceTsFallback) return null;
  if (cachedRuntime === undefined) {
    const mod = getWaterCarveWasmModule();
    if (!mod) {
      cachedRuntime = null;
      return null;
    }
    try {
      const inst = new WebAssembly.Instance(mod);
      cachedRuntime = bindViews(inst.exports as unknown as CarveKernelExports);
    } catch {
      cachedRuntime = null;
      return null;
    }
  }
  if (!cachedRuntime) return null;
  if (cachedRuntime.lastBuf !== cachedRuntime.exports.mem.buffer) {
    bindViews(cachedRuntime.exports, cachedRuntime);
  }
  scheduleCarveIdleRelease();
  return cachedRuntime;
}

const MAX_WASM_BYTES = 0x4000_0000;

export function ensureBucketItemsCapacity(rt: CarveWasmRuntime, totalItems: number): boolean {
  if (!Number.isSafeInteger(totalItems) || totalItems < 0) return false;
  const neededBytes = BUCKET_ITEMS_BYTE_OFFSET + totalItems * 4;
  if (!Number.isFinite(neededBytes) || neededBytes > MAX_WASM_BYTES) return false;
  const currentBytes = rt.exports.mem.buffer.byteLength;
  if (neededBytes <= currentBytes) return true;
  const extraPages = Math.ceil((neededBytes - currentBytes) / 65_536);
  try {
    rt.exports.mem.grow(extraPages);
    bindViews(rt.exports, rt);
    scheduleCarveIdleRelease();
    return rt.exports.mem.buffer.byteLength >= neededBytes;
  } catch {
    return false;
  }
}

export function hasWaterCarveWasmRuntime(): boolean {
  if (forceTsFallback) return false;
  return getWaterCarveWasmModule() !== null;
}

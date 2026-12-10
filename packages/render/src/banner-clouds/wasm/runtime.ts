// Lazy synchronous WebAssembly runtime for `packages/render/src/banner-clouds/placement.ts`.
// Zero WASM imports, zero `atob`/`Buffer` dependency, static 1-page memory (0 memory.grow),
// and zero per-frame heap allocations. Falls back cleanly to pure TS / ArrayBuffer backing.
import { RENDER_BANNER_CLOUDS_KERNEL_WASM_B64 } from './bytes.ts';

export const BANNER_CLOUDS_WASM_MAX_BYTES = 4096;
export const BANNER_CLOUDS_WASM_MAX_PAGES = 1;
export const BANNER_CLOUDS_BACKING_BYTES = 65_536;
export const BANNER_CLOUDS_MAX_OFFSET_PAIRS = 1024;
export const BANNER_CLOUDS_MAX_CACHE_ENTRIES = 2048;
export const BANNER_CLOUDS_HASH_BUCKETS = 4096;
export const BANNER_CLOUDS_MAX_SUMMIT_RECS = 368;
export const BANNER_CLOUDS_BATCH_MAX = 48;
export const BANNER_CLOUDS_WASM_INSTANCES = 96;
export const BANNER_CLOUDS_WASM_INSTANCE_FLOATS = 12;

export const OFF_CFG_F64 = 0;
export const OFF_CFG_I32 = 256;
export const OFF_OFFSETS = 320;
export const OFF_BUCKET_HEAD = 4416;
export const OFF_ENTRY_I = 12608;
export const OFF_ENTRY_J = 20800;
export const OFF_ENTRY_VAL = 28992;
export const OFF_REC_S_PEAK = 33088;
export const OFF_REC_U_PEAK = 36032;
export const OFF_REC_H_PEAK = 38976;
export const OFF_REC_LENGTH = 41920;
export const OFF_REC_HEIGHT = 44864;
export const OFF_REC_OPACITY = 47808;
export const OFF_REC_PHASE = 50752;
export const OFF_REC_CURL = 53696;
export const OFF_OUT_PACKED = 56640;
export const OFF_MISS_I = 61248;
export const OFF_MISS_J = 61440;
export const OFF_MISS_MODE = 61632;
export const OFF_MISS_S0 = 61824;
export const OFF_MISS_U0 = 62208;
export const OFF_MISS_H0 = 62592;
export const OFF_MISS_HPS = 62976;
export const OFF_MISS_HNS = 63360;
export const OFF_MISS_HPU = 63744;
export const OFF_MISS_HNU = 64128;

interface BannerCloudsWasmExports {
  readonly mem: WebAssembly.Memory;
  clearCache(): void;
  beginScan(): number;
  commitBatch(count: number): number;
}

export interface BannerCloudsWasmViews {
  readonly isWasm: boolean;
  readonly generation: number;
  readonly wasmByteLength: number;
  readonly cfgF64: Float64Array;
  readonly cfgI32: Int32Array;
  readonly offsets: Int16Array;
  readonly bucketHead: Int16Array;
  readonly entryI: Int32Array;
  readonly entryJ: Int32Array;
  readonly entryVal: Int16Array;
  readonly recSPeak: Float64Array;
  readonly recUPeak: Float64Array;
  readonly recHPeak: Float64Array;
  readonly recLength: Float64Array;
  readonly recHeight: Float64Array;
  readonly recOpacity: Float64Array;
  readonly recPhase: Float64Array;
  readonly recCurl: Float64Array;
  readonly outPacked: Float32Array;
  readonly missI: Int32Array;
  readonly missJ: Int32Array;
  readonly missMode: Int32Array;
  readonly missS0: Float64Array;
  readonly missU0: Float64Array;
  readonly missH0: Float64Array;
  readonly missHPosS: Float64Array;
  readonly missHNegS: Float64Array;
  readonly missHPosU: Float64Array;
  readonly missHNegU: Float64Array;
  readonly clearCache: (() => void) | null;
  readonly beginScan: (() => number) | null;
  readonly commitBatch: ((count: number) => number) | null;
}

let disabledForTest = false;
let wasmGeneration = 1;
let cachedBytes: Uint8Array<ArrayBuffer> | null = null;
let cachedModule: WebAssembly.Module | null | undefined;

const B64_LUT = new Int16Array(128).fill(-1);
{
  const alpha = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < alpha.length; i++) {
    B64_LUT[alpha.charCodeAt(i)] = i;
  }
}

export function decodeBannerCloudsWasmBase64(b64: string): Uint8Array<ArrayBuffer> {
  let cleanLen = b64.length;
  while (cleanLen > 0 && b64.charCodeAt(cleanLen - 1) === 61) cleanLen--;
  if (cleanLen === 0 || (cleanLen & 3) === 1) {
    return new Uint8Array(new ArrayBuffer(0));
  }
  const outLen = (cleanLen * 3) >> 2;
  const out = new Uint8Array(new ArrayBuffer(outLen));
  let p = 0;
  for (let i = 0; i < cleanLen; i += 4) {
    const c0 = b64.charCodeAt(i);
    const c1 = b64.charCodeAt(i + 1);
    const a = c0 < 128 ? (B64_LUT[c0] ?? -1) : -1;
    const b = c1 < 128 ? (B64_LUT[c1] ?? -1) : -1;
    const c2 = i + 2 < cleanLen ? b64.charCodeAt(i + 2) : 65;
    const c3 = i + 3 < cleanLen ? b64.charCodeAt(i + 3) : 65;
    const c = i + 2 < cleanLen ? (c2 < 128 ? (B64_LUT[c2] ?? -1) : -1) : 0;
    const d = i + 3 < cleanLen ? (c3 < 128 ? (B64_LUT[c3] ?? -1) : -1) : 0;
    if (a < 0 || b < 0 || c < 0 || d < 0) return new Uint8Array(new ArrayBuffer(0));
    out[p++] = (a << 2) | (b >> 4);
    if (i + 2 < cleanLen) out[p++] = ((b & 15) << 4) | (c >> 2);
    if (i + 3 < cleanLen) out[p++] = ((c & 3) << 6) | d;
  }
  return out;
}

export function getBannerCloudsWasmBytes(): Uint8Array<ArrayBuffer> {
  if (cachedBytes === null) {
    cachedBytes = decodeBannerCloudsWasmBase64(RENDER_BANNER_CLOUDS_KERNEL_WASM_B64);
  }
  return cachedBytes;
}

export function getBannerCloudsWasmModule(): WebAssembly.Module | null {
  if (disabledForTest) return null;
  if (cachedModule !== undefined) return cachedModule;
  if (typeof WebAssembly === 'undefined' || typeof WebAssembly.Module !== 'function') {
    cachedModule = null;
    return null;
  }
  try {
    const bytes = getBannerCloudsWasmBytes();
    if (bytes.byteLength === 0 || bytes.byteLength > BANNER_CLOUDS_WASM_MAX_BYTES) {
      cachedModule = null;
      return null;
    }
    const mod = new WebAssembly.Module(bytes);
    if (WebAssembly.Module.imports(mod).length !== 0) {
      cachedModule = null;
      return null;
    }
    cachedModule = mod;
    return cachedModule;
  } catch {
    cachedModule = null;
    return null;
  }
}

function bindViews(
  buf: ArrayBuffer,
  isWasm: boolean,
  generation: number,
  wasmByteLength: number,
  exports: BannerCloudsWasmExports | null,
): BannerCloudsWasmViews {
  const views: BannerCloudsWasmViews = {
    isWasm,
    generation,
    wasmByteLength,
    cfgF64: new Float64Array(buf, OFF_CFG_F64, 32),
    cfgI32: new Int32Array(buf, OFF_CFG_I32, 16),
    offsets: new Int16Array(buf, OFF_OFFSETS, BANNER_CLOUDS_MAX_OFFSET_PAIRS * 2),
    bucketHead: new Int16Array(buf, OFF_BUCKET_HEAD, BANNER_CLOUDS_HASH_BUCKETS),
    entryI: new Int32Array(buf, OFF_ENTRY_I, BANNER_CLOUDS_MAX_CACHE_ENTRIES),
    entryJ: new Int32Array(buf, OFF_ENTRY_J, BANNER_CLOUDS_MAX_CACHE_ENTRIES),
    entryVal: new Int16Array(buf, OFF_ENTRY_VAL, BANNER_CLOUDS_MAX_CACHE_ENTRIES),
    recSPeak: new Float64Array(buf, OFF_REC_S_PEAK, BANNER_CLOUDS_MAX_SUMMIT_RECS),
    recUPeak: new Float64Array(buf, OFF_REC_U_PEAK, BANNER_CLOUDS_MAX_SUMMIT_RECS),
    recHPeak: new Float64Array(buf, OFF_REC_H_PEAK, BANNER_CLOUDS_MAX_SUMMIT_RECS),
    recLength: new Float64Array(buf, OFF_REC_LENGTH, BANNER_CLOUDS_MAX_SUMMIT_RECS),
    recHeight: new Float64Array(buf, OFF_REC_HEIGHT, BANNER_CLOUDS_MAX_SUMMIT_RECS),
    recOpacity: new Float64Array(buf, OFF_REC_OPACITY, BANNER_CLOUDS_MAX_SUMMIT_RECS),
    recPhase: new Float64Array(buf, OFF_REC_PHASE, BANNER_CLOUDS_MAX_SUMMIT_RECS),
    recCurl: new Float64Array(buf, OFF_REC_CURL, BANNER_CLOUDS_MAX_SUMMIT_RECS),
    outPacked: new Float32Array(
      buf,
      OFF_OUT_PACKED,
      BANNER_CLOUDS_WASM_INSTANCES * BANNER_CLOUDS_WASM_INSTANCE_FLOATS,
    ),
    missI: new Int32Array(buf, OFF_MISS_I, BANNER_CLOUDS_BATCH_MAX),
    missJ: new Int32Array(buf, OFF_MISS_J, BANNER_CLOUDS_BATCH_MAX),
    missMode: new Int32Array(buf, OFF_MISS_MODE, BANNER_CLOUDS_BATCH_MAX),
    missS0: new Float64Array(buf, OFF_MISS_S0, BANNER_CLOUDS_BATCH_MAX),
    missU0: new Float64Array(buf, OFF_MISS_U0, BANNER_CLOUDS_BATCH_MAX),
    missH0: new Float64Array(buf, OFF_MISS_H0, BANNER_CLOUDS_BATCH_MAX),
    missHPosS: new Float64Array(buf, OFF_MISS_HPS, BANNER_CLOUDS_BATCH_MAX),
    missHNegS: new Float64Array(buf, OFF_MISS_HNS, BANNER_CLOUDS_BATCH_MAX),
    missHPosU: new Float64Array(buf, OFF_MISS_HPU, BANNER_CLOUDS_BATCH_MAX),
    missHNegU: new Float64Array(buf, OFF_MISS_HNU, BANNER_CLOUDS_BATCH_MAX),
    clearCache: exports ? exports.clearCache : null,
    beginScan: exports ? exports.beginScan : null,
    commitBatch: exports ? exports.commitBatch : null,
  };
  views.bucketHead.fill(-1);
  return views;
}

export function createBannerCloudsWasmViews(): BannerCloudsWasmViews {
  const mod = getBannerCloudsWasmModule();
  if (mod !== null) {
    try {
      const instance = new WebAssembly.Instance(mod);
      const exports = instance.exports as unknown as BannerCloudsWasmExports;
      if (
        exports.mem &&
        typeof exports.clearCache === 'function' &&
        typeof exports.beginScan === 'function' &&
        typeof exports.commitBatch === 'function' &&
        exports.mem.buffer.byteLength === BANNER_CLOUDS_WASM_MAX_PAGES * BANNER_CLOUDS_BACKING_BYTES
      ) {
        return bindViews(
          exports.mem.buffer,
          true,
          wasmGeneration,
          getBannerCloudsWasmBytes().byteLength,
          exports,
        );
      }
    } catch {
      // Fall back to pure-JS ArrayBuffer backing below.
    }
  }
  return bindViews(new ArrayBuffer(BANNER_CLOUDS_BACKING_BYTES), false, wasmGeneration, 0, null);
}

export function getBannerCloudsWasmGeneration(): number {
  return wasmGeneration;
}

export function isBannerCloudsWasmDisabledForTest(): boolean {
  return disabledForTest;
}

export function setBannerCloudsWasmDisabledForTest(disabled: boolean): void {
  disabledForTest = disabled;
}

export function resetBannerCloudsWasmForTest(): void {
  disabledForTest = false;
  cachedBytes = null;
  cachedModule = undefined;
  wasmGeneration++;
}

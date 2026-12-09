// Lazy synchronous WebAssembly runtime for @arcward/render horizon-skirt/geometry.
//
// `skirt-kernel.wasm` is <= 4,096 bytes with zero WASM imports and fixed 2-page static memory
// (131,072 bytes, 0 `memory.grow`), so `new WebAssembly.Module` and `new WebAssembly.Instance`
// run synchronously on main threads, Web Workers, and Node with transparent pure-TS fallback.
import { SKIRT_KERNEL_WASM_B64 } from './bytes.ts';

export const MAX_SYNC_SKIRT_WASM_BYTES = 4096;
export const SKIRT_WASM_MEMORY_PAGES = 2;
export const MAX_SKIRT_BATCH = 256;
export const SKIRT_BATCH_ARG_STRIDE = 16;
export const MAX_SKIRT_INDICES_CAP = 32768;

const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_LUT = new Int8Array(128).fill(-1);
for (let i = 0; i < B64_ALPHABET.length; i++) {
  B64_LUT[B64_ALPHABET.charCodeAt(i)] = i;
}

/** Pure-JS `atob`-free RFC 4648 base64 decoder. */
export function decodeBase64(b64: string): Uint8Array<ArrayBuffer> {
  const len = b64.length;
  if (len === 0) return new Uint8Array(new ArrayBuffer(0));
  let pad = 0;
  if (b64.charCodeAt(len - 1) === 61) pad++;
  if (len > 1 && b64.charCodeAt(len - 2) === 61) pad++;
  const outLen = ((len * 3) >> 2) - pad;
  const out = new Uint8Array(new ArrayBuffer(outLen));
  let o = 0;
  for (let i = 0; i < len; i += 4) {
    const a = B64_LUT[b64.charCodeAt(i) & 127] ?? -1;
    const b = B64_LUT[b64.charCodeAt(i + 1) & 127] ?? -1;
    const c = Math.max(B64_LUT[b64.charCodeAt(i + 2) & 127] ?? -1, 0);
    const d = Math.max(B64_LUT[b64.charCodeAt(i + 3) & 127] ?? -1, 0);
    const triplet = (a << 18) | (b << 12) | (c << 6) | d;
    if (o < outLen) out[o++] = (triplet >> 16) & 0xff;
    if (o < outLen) out[o++] = (triplet >> 8) & 0xff;
    if (o < outLen) out[o++] = triplet & 0xff;
  }
  return out;
}

interface SkirtKernelWasmExports {
  mem: WebAssembly.Memory;
  compute_skirt_range(rawCirc: number): void;
  compute_skirt_range_batch(count: number): void;
  pack_skirt_uniforms(
    rawCirc: number,
    rawWidth: number,
    rawTs0: number,
    rawS: number,
    rawU: number,
    rawH: number,
    rawOw: number,
    rawOh: number,
    rawMaxMip: number,
    rawBiasBase: number,
    rawBiasSlope: number,
    rawDensity: number,
    rawTintR: number,
    rawTintG: number,
    rawTintB: number,
    tileBaseM: number,
  ): void;
  pack_skirt_uniforms_batch(count: number, tileBaseM: number): void;
  build_skirt_indices(angularSegs: number, radialRings: number, tileCols: number): number;
}

export interface SkirtKernel {
  readonly wasmByteLength: number;
  readonly exports: SkirtKernelWasmExports;
  readonly scalarRangeF64: Float64Array;
  readonly scalarUniformsF32: Float32Array;
  readonly batchArgsF64: Float64Array;
  readonly batchUniformsF32: Float32Array;
  readonly batchRangeF64: Float64Array;
  readonly indicesU16: Uint16Array;
}

let cachedKernel: SkirtKernel | null = null;
let compileAttempted = false;
let disabledForTest = false;

/** Lazily compiles and caches the zero-import horizon-skirt WASM kernel, or returns `null`. */
export function getSkirtKernel(): SkirtKernel | null {
  if (disabledForTest) return null;
  if (compileAttempted) return cachedKernel;
  compileAttempted = true;
  if (typeof WebAssembly === 'undefined') {
    cachedKernel = null;
    return null;
  }
  try {
    const bytes = decodeBase64(SKIRT_KERNEL_WASM_B64);
    if (bytes.byteLength > MAX_SYNC_SKIRT_WASM_BYTES) {
      cachedKernel = null;
      return null;
    }
    const mod = new WebAssembly.Module(bytes);
    if (WebAssembly.Module.imports(mod).length !== 0) {
      cachedKernel = null;
      return null;
    }
    const instance = new WebAssembly.Instance(mod, {});
    const exports = instance.exports as unknown as SkirtKernelWasmExports;
    const buf = exports.mem.buffer;
    cachedKernel = {
      wasmByteLength: bytes.byteLength,
      exports,
      scalarRangeF64: new Float64Array(buf, 0, 3),
      scalarUniformsF32: new Float32Array(buf, 32, 20),
      batchArgsF64: new Float64Array(buf, 1024, MAX_SKIRT_BATCH * SKIRT_BATCH_ARG_STRIDE),
      batchUniformsF32: new Float32Array(buf, 34816, MAX_SKIRT_BATCH * 20),
      batchRangeF64: new Float64Array(buf, 57344, MAX_SKIRT_BATCH * 3),
      indicesU16: new Uint16Array(buf, 65536, MAX_SKIRT_INDICES_CAP),
    };
  } catch {
    cachedKernel = null;
  }
  return cachedKernel;
}

export function setSkirtWasmDisabledForTest(disabled: boolean): void {
  disabledForTest = disabled;
}

export function resetSkirtWasmForTest(): void {
  cachedKernel = null;
  compileAttempted = false;
  disabledForTest = false;
}

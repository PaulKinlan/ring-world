// Lazy synchronous WebAssembly runtime for @arcward/render arch-sunbeams/sunbeams.
//
// `sunbeams-kernel.wasm` is <= 4,096 bytes with zero WASM imports and fixed 2-page static memory
// (131,072 bytes, 0 `memory.grow`), so `new WebAssembly.Module` and `new WebAssembly.Instance`
// run synchronously on main threads, Web Workers, and Node with transparent pure-TS fallback.
import { SUNBEAMS_KERNEL_WASM_B64 } from './bytes.ts';

export const MAX_SYNC_SUNBEAMS_WASM_BYTES = 4096;
export const SUNBEAMS_WASM_MEMORY_PAGES = 2;
export const MAX_SUNBEAMS_CHUNK_SHAFTS = 1024;
export const SUNBEAMS_SHAFT_IN_STRIDE = 10;
export const SUNBEAMS_TRIG_FAST_RANGE = 1e6;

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

interface SunbeamsKernelWasmExports {
  mem: WebAssembly.Memory;
  pack_sunbeams_chunk(
    chunkCount: number,
    initialCount: number,
    maxShafts: number,
    viewTs0: number,
    viewS: number,
    viewU: number,
    camH: number,
    circM: number,
    radiusM: number,
    tileBaseM: number,
  ): number;
  pack_sunbeams_uniforms(
    count: number,
    timeS: number,
    reducedMotion: number,
    rawSx: number,
    rawSy: number,
    rawSz: number,
    penumbraFactor: number,
    rawStarR: number,
    rawStarG: number,
    rawStarB: number,
    airDensity: number,
    skyLight: number,
  ): void;
}

export interface SunbeamsKernel {
  readonly wasmByteLength: number;
  readonly exports: SunbeamsKernelWasmExports;
  readonly uniformOutF32: Float32Array;
  readonly storageOutF32: Float32Array;
  readonly shaftsInF64: Float64Array;
}

let cachedKernel: SunbeamsKernel | null = null;
let compileAttempted = false;
let disabledForTest = false;

/** Lazily compiles and caches the zero-import arch-sunbeams WASM kernel, or returns `null`. */
export function getSunbeamsKernel(): SunbeamsKernel | null {
  if (disabledForTest) return null;
  if (compileAttempted) return cachedKernel;
  compileAttempted = true;
  if (typeof WebAssembly === 'undefined') {
    cachedKernel = null;
    return null;
  }
  try {
    const bytes = decodeBase64(SUNBEAMS_KERNEL_WASM_B64);
    if (bytes.byteLength > MAX_SYNC_SUNBEAMS_WASM_BYTES) {
      cachedKernel = null;
      return null;
    }
    const mod = new WebAssembly.Module(bytes);
    if (WebAssembly.Module.imports(mod).length !== 0) {
      cachedKernel = null;
      return null;
    }
    const instance = new WebAssembly.Instance(mod, {});
    const exports = instance.exports as unknown as SunbeamsKernelWasmExports;
    const buf = exports.mem.buffer;
    cachedKernel = {
      wasmByteLength: bytes.byteLength,
      exports,
      uniformOutF32: new Float32Array(buf, 0, 12),
      storageOutF32: new Float32Array(buf, 64, 16 * 8),
      shaftsInF64: new Float64Array(
        buf,
        1024,
        MAX_SUNBEAMS_CHUNK_SHAFTS * SUNBEAMS_SHAFT_IN_STRIDE,
      ),
    };
  } catch {
    cachedKernel = null;
  }
  return cachedKernel;
}

export function setSunbeamsWasmDisabledForTest(disabled: boolean): void {
  disabledForTest = disabled;
}

export function resetSunbeamsWasmForTest(): void {
  cachedKernel = null;
  compileAttempted = false;
  disabledForTest = false;
}

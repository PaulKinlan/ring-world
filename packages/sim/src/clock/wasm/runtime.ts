// Lazy synchronous WebAssembly runtime for @arcward/sim clock.
//
// `clock-kernel.wasm` is <= 4,096 bytes with zero WASM imports and fixed 1-page static memory
// (65,536 bytes, 0 `memory.grow`), so `new WebAssembly.Module` and `new WebAssembly.Instance`
// run synchronously on main threads, Web Workers, and Node with transparent pure-TS fallback.
import { CLOCK_KERNEL_WASM_B64 } from './bytes.ts';

export const MAX_SYNC_CLOCK_WASM_BYTES = 4096;
export const CLOCK_WASM_MEMORY_PAGES = 1;
export const MAX_CLOCK_BATCH = 2048;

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

interface ClockKernelWasmExports {
  mem: WebAssembly.Memory;
  clamp_time_scale(x: number, maxScale: number): number;
  select_time(currentTimeS: number, nextTimeS: number): number;
  advance_clock_once(timeS: number, scale: number, dtS: number): number;
  advance_clock_steps(timeS: number, scale: number, dtS: number, steps: number): number;
  advance_clock_dts(timeS: number, scale: number, count: number): number;
  advance_clock_batch(count: number, dtS: number): void;
  clamp_time_scale_batch(count: number, maxScale: number): void;
}

export interface ClockKernel {
  readonly wasmByteLength: number;
  readonly exports: ClockKernelWasmExports;
  readonly batchTimesF64: Float64Array;
  readonly batchScalesF64: Float64Array;
  readonly batchDtsF64: Float64Array;
  readonly batchTrajOutF64: Float64Array;
}

let cachedKernel: ClockKernel | null = null;
let compileAttempted = false;
let disabledForTest = false;

/** Lazily compiles and caches the zero-import sim/clock WASM kernel, or returns `null`. */
export function getClockKernel(): ClockKernel | null {
  if (disabledForTest) return null;
  if (compileAttempted) return cachedKernel;
  compileAttempted = true;
  if (typeof WebAssembly === 'undefined') {
    cachedKernel = null;
    return null;
  }
  try {
    const bytes = decodeBase64(CLOCK_KERNEL_WASM_B64);
    if (bytes.byteLength > MAX_SYNC_CLOCK_WASM_BYTES) {
      cachedKernel = null;
      return null;
    }
    const mod = new WebAssembly.Module(bytes);
    if (WebAssembly.Module.imports(mod).length !== 0) {
      cachedKernel = null;
      return null;
    }
    const instance = new WebAssembly.Instance(mod, {});
    const exports = instance.exports as unknown as ClockKernelWasmExports;
    const buf = exports.mem.buffer;
    cachedKernel = {
      wasmByteLength: bytes.byteLength,
      exports,
      batchTimesF64: new Float64Array(buf, 0, MAX_CLOCK_BATCH),
      batchScalesF64: new Float64Array(buf, 16384, MAX_CLOCK_BATCH),
      batchDtsF64: new Float64Array(buf, 32768, MAX_CLOCK_BATCH),
      batchTrajOutF64: new Float64Array(buf, 49152, MAX_CLOCK_BATCH),
    };
  } catch {
    cachedKernel = null;
  }
  return cachedKernel;
}

export function setClockWasmDisabledForTest(disabled: boolean): void {
  disabledForTest = disabled;
}

export function resetClockWasmForTest(): void {
  cachedKernel = null;
  compileAttempted = false;
  disabledForTest = false;
}

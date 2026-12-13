// Lazy synchronous WebAssembly runtime and TS fallback control for `@arcward/audio`
// procedural fauna (`packages/audio/src/fauna/voice.ts`).
//
// `fauna-kernel.wasm` is 2,946 bytes (<= 4,096 B) with zero imports so
// `new WebAssembly.Module(bytes)` compiles synchronously in AudioWorklet, Worker, and Node.
import { decodeWasmBase64 } from '../../dsp-wasm/runtime.ts';
import { FAUNA_KERNEL_WASM_B64 } from './bytes.ts';

export const FAUNA_WASM_MAX_CHUNK = 4096;

interface FaunaKernelExports {
  readonly mem: WebAssembly.Memory;
  renderBlock(count: number, hasRight: number, mono: number): number;
}

export interface FaunaWasmRuntime {
  readonly exports: FaunaKernelExports;
  readonly u32: Uint32Array;
  readonly i32: Int32Array;
  readonly f32: Float32Array;
  readonly f64: Float64Array;
  readonly outL: Float32Array;
  readonly outR: Float32Array;
  readonly outL128: Float32Array;
  readonly outR128: Float32Array;
}

let cachedRuntime: FaunaWasmRuntime | null | undefined;
let forceTsFallback = false;

export function setForceFaunaTsFallback(fallback: boolean): void {
  forceTsFallback = fallback;
}

export function getFaunaWasmRuntime(): FaunaWasmRuntime | null {
  if (forceTsFallback) return null;
  if (cachedRuntime !== undefined) return cachedRuntime;
  if (typeof WebAssembly !== 'object') {
    cachedRuntime = null;
    return null;
  }
  try {
    const bytes = decodeWasmBase64(FAUNA_KERNEL_WASM_B64);
    const mod = new WebAssembly.Module(bytes);
    const instance = new WebAssembly.Instance(mod);
    const exports = instance.exports as unknown as FaunaKernelExports;
    if (!exports.mem || typeof exports.renderBlock !== 'function') {
      cachedRuntime = null;
      return null;
    }
    const buf = exports.mem.buffer;
    cachedRuntime = {
      exports,
      u32: new Uint32Array(buf, 0, 256),
      i32: new Int32Array(buf, 0, 256),
      f32: new Float32Array(buf, 0, 256),
      f64: new Float64Array(buf, 0, 128),
      outL: new Float32Array(buf, 1024, FAUNA_WASM_MAX_CHUNK),
      outR: new Float32Array(buf, 17408, FAUNA_WASM_MAX_CHUNK),
      outL128: new Float32Array(buf, 1024, 128),
      outR128: new Float32Array(buf, 17408, 128),
    };
    return cachedRuntime;
  } catch {
    cachedRuntime = null;
    return null;
  }
}

export function isFaunaWasmActive(): boolean {
  return getFaunaWasmRuntime() !== null;
}

/** Resets cached runtime handle (for unit testing unavailable/faulty WebAssembly paths). */
export function resetFaunaWasmCacheForTest(): void {
  cachedRuntime = undefined;
}

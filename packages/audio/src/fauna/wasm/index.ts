// Lazy synchronous WebAssembly runtime and TS fallback control for `@arcward/audio`
// procedural fauna (`packages/audio/src/fauna/voice.ts`).
//
// `fauna-kernel.wasm` is 2,946 bytes (<= 4,096 B) with zero imports so
// `new WebAssembly.Module(bytes)` compiles synchronously in AudioWorklet, Worker, and Node.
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

const B64_LUT = (() => {
  const lut = new Uint8Array(128).fill(255);
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < chars.length; i++) lut[chars.charCodeAt(i)] = i;
  return lut;
})();

function decodeBase64(b64: string): Uint8Array<ArrayBuffer> {
  if (typeof atob === 'function') {
    const bin = atob(b64);
    const out = new Uint8Array(new ArrayBuffer(bin.length));
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  // Pure-JS fallback for AudioWorkletGlobalScope implementations without `atob`.
  let pad = 0;
  if (b64.endsWith('==')) pad = 2;
  else if (b64.endsWith('=')) pad = 1;
  const len = (b64.length >> 2) * 3 - pad;
  const out = new Uint8Array(new ArrayBuffer(len));
  let o = 0;
  for (let i = 0; i < b64.length; i += 4) {
    const a = B64_LUT[b64.charCodeAt(i) & 127] ?? 0;
    const b = B64_LUT[b64.charCodeAt(i + 1) & 127] ?? 0;
    const c = B64_LUT[b64.charCodeAt(i + 2) & 127] ?? 0;
    const d = B64_LUT[b64.charCodeAt(i + 3) & 127] ?? 0;
    const n = (a << 18) | (b << 12) | (c << 6) | d;
    if (o < len) out[o++] = (n >>> 16) & 0xff;
    if (o < len) out[o++] = (n >>> 8) & 0xff;
    if (o < len) out[o++] = n & 0xff;
  }
  return out;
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
    const bytes = decodeBase64(FAUNA_KERNEL_WASM_B64);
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

// Lazy synchronous WebAssembly runtime and TS fallback control for `@arcward/audio`
// procedural ambience (`packages/audio/src/ambience/voice.ts`).
//
// `ambience-kernel.wasm` is 2,271 bytes (<= 4,096 B) with zero imports so
// `new WebAssembly.Module(bytes)` compiles synchronously in AudioWorklet, Worker, and Node.
import { AMBIENCE_KERNEL_WASM_B64 } from './bytes.ts';

export const AMBIENCE_WASM_MAX_CHUNK = 4096;

interface AmbienceKernelExports {
  readonly mem: WebAssembly.Memory;
  renderBlock(count: number, hasRight: number, mono: number): number;
}

export interface AmbienceWasmRuntime {
  readonly exports: AmbienceKernelExports;
  /** Length-4 RNG state view: [wnL, wnR, qnL, qnR] at bytes 0..15. */
  readonly rng: Uint32Array;
  /** Length-40 scalar/state view starting at byte 16. */
  readonly f64: Float64Array;
  /** Preallocated output views (0 per-block allocations). */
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

let cachedRuntime: AmbienceWasmRuntime | null | undefined;
let forceTsFallback = false;

export function setForceAmbienceTsFallback(fallback: boolean): void {
  forceTsFallback = fallback;
}

export function getAmbienceWasmRuntime(): AmbienceWasmRuntime | null {
  if (forceTsFallback) return null;
  if (cachedRuntime !== undefined) return cachedRuntime;
  if (typeof WebAssembly !== 'object') {
    cachedRuntime = null;
    return null;
  }
  try {
    const bytes = decodeBase64(AMBIENCE_KERNEL_WASM_B64);
    const mod = new WebAssembly.Module(bytes);
    const instance = new WebAssembly.Instance(mod);
    const exports = instance.exports as unknown as AmbienceKernelExports;
    if (!exports.mem || typeof exports.renderBlock !== 'function') {
      cachedRuntime = null;
      return null;
    }
    const buf = exports.mem.buffer;
    cachedRuntime = {
      exports,
      rng: new Uint32Array(buf, 0, 4),
      f64: new Float64Array(buf, 16, 40),
      outL: new Float32Array(buf, 512, AMBIENCE_WASM_MAX_CHUNK),
      outR: new Float32Array(buf, 16896, AMBIENCE_WASM_MAX_CHUNK),
      outL128: new Float32Array(buf, 512, 128),
      outR128: new Float32Array(buf, 16896, 128),
    };
    return cachedRuntime;
  } catch {
    cachedRuntime = null;
    return null;
  }
}

export function isAmbienceWasmActive(): boolean {
  return getAmbienceWasmRuntime() !== null;
}

/** Resets cached runtime handle (for unit testing unavailable/faulty WebAssembly paths). */
export function resetAmbienceWasmCacheForTest(): void {
  cachedRuntime = undefined;
}

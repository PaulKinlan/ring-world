// Lazy synchronous WebAssembly runtime and TS fallback control for `@arcward/audio`
// AudioWorklet wind voice (`packages/audio/src/worklet/wind-voice.ts`).
//
// `wind-kernel.wasm` is strictly <= 4,096 B with zero imports so
// `new WebAssembly.Module(bytes)` compiles synchronously inside `AudioWorkletGlobalScope`,
// and `decodeWindWasmBase64` avoids `atob` (unavailable in AudioWorklets).
import { WIND_KERNEL_WASM_B64 } from './bytes.ts';

export const WIND_WASM_MAX_BYTES = 4096;
export const WIND_WASM_MAX_CHUNK = 4096;

interface WindKernelExports {
  readonly mem: WebAssembly.Memory;
  renderWind(
    count: number,
    stereo: number,
    safeTarget: number,
    k: number,
    a1: number,
    a2: number,
    a3: number,
    gust: number,
  ): number;
}

export interface WindWasmRuntime {
  readonly exports: WindKernelExports;
  /** Length-2 Uint32 view for [rngL, rngR] at byte offsets 0 and 4. */
  readonly u32: Uint32Array;
  /** Length-5 Float64 view for [ic1L, ic2L, ic1R, ic2R, st] at bytes 8..47. */
  readonly f64: Float64Array;
  /** Full chunk Float32 output buffer (4096 samples) for Left channel. */
  readonly outL: Float32Array;
  /** Full chunk Float32 output buffer (4096 samples) for Right channel. */
  readonly outR: Float32Array;
  /** Pre-cached 128-frame Left view so AudioWorklet quantum copies allocate nothing. */
  readonly outL128: Float32Array;
  /** Pre-cached 128-frame Right view so AudioWorklet quantum copies allocate nothing. */
  readonly outR128: Float32Array;
}

const B64_LUT = (() => {
  const lut = new Uint8Array(128).fill(255);
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < chars.length; i++) lut[chars.charCodeAt(i)] = i;
  return lut;
})();

/** Pure-JS base64 decoder (`atob`-free, safe inside `AudioWorkletGlobalScope`). */
export function decodeWindWasmBase64(b64: string): Uint8Array<ArrayBuffer> {
  let pad = 0;
  if (b64.endsWith('==')) pad = 2;
  else if (b64.endsWith('=')) pad = 1;
  const len = (b64.length >> 2) * 3 - pad;
  const out = new Uint8Array(new ArrayBuffer(Math.max(0, len)));
  let o = 0;
  for (let i = 0; i + 3 < b64.length; i += 4) {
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

let cachedRuntime: WindWasmRuntime | null | undefined;
let cachedByteLength = 0;
let forceDisabledForTest = false;

/** Forces pure-TypeScript fallback (`true`) or restores default WASM dispatch (`false`). */
export function setWindWorkletWasmDisabledForTest(disabled: boolean): void {
  forceDisabledForTest = disabled;
}

/** Clears cached WASM module/instance state so fallback/init tests start fresh. */
export function resetWindWorkletWasmForTest(): void {
  cachedRuntime = undefined;
  cachedByteLength = 0;
  forceDisabledForTest = false;
}

/** True when synchronous WASM dispatch is active (not disabled and compiled cleanly). */
export function isWindWorkletWasmActive(): boolean {
  return getWindWasmRuntime() !== null;
}

/** Byte length of the compiled embedded `wind-kernel.wasm` binary (0 if unavailable). */
export function getWindWorkletWasmByteLength(): number {
  if (cachedByteLength === 0) {
    cachedByteLength = decodeWindWasmBase64(WIND_KERNEL_WASM_B64).byteLength;
  }
  return cachedByteLength;
}

/**
 * Compiles and instantiates `wind-kernel.wasm` once synchronously, returning `null` if disabled,
 * if `WebAssembly` is missing, or if synchronous compilation throws.
 */
export function getWindWasmRuntime(): WindWasmRuntime | null {
  if (forceDisabledForTest) return null;
  if (cachedRuntime !== undefined) return cachedRuntime;
  if (typeof WebAssembly !== 'object' || WebAssembly === null) {
    cachedRuntime = null;
    return null;
  }
  try {
    const bytes = decodeWindWasmBase64(WIND_KERNEL_WASM_B64);
    cachedByteLength = bytes.byteLength;
    if (bytes.byteLength === 0 || bytes.byteLength > WIND_WASM_MAX_BYTES) {
      cachedRuntime = null;
      return null;
    }
    const mod = new WebAssembly.Module(bytes);
    const instance = new WebAssembly.Instance(mod);
    const exports = instance.exports as unknown as WindKernelExports;
    if (!exports.mem || typeof exports.renderWind !== 'function') {
      cachedRuntime = null;
      return null;
    }
    const buf = exports.mem.buffer;
    if (buf.byteLength < 32832) {
      cachedRuntime = null;
      return null;
    }
    cachedRuntime = {
      exports,
      u32: new Uint32Array(buf, 0, 2),
      f64: new Float64Array(buf, 8, 5),
      outL: new Float32Array(buf, 64, WIND_WASM_MAX_CHUNK),
      outR: new Float32Array(buf, 16448, WIND_WASM_MAX_CHUNK),
      outL128: new Float32Array(buf, 64, 128),
      outR128: new Float32Array(buf, 16448, 128),
    };
    return cachedRuntime;
  } catch {
    cachedRuntime = null;
    return null;
  }
}

// Synchronous WebAssembly runtime & TS fallback bridge for `@arcward/sim/fly` (Refs #736).
//
// `fly-kernel.wasm` is 4,080 bytes (<= 4,096 B) with zero external host imports and static
// 1-page linear memory (65,536 B, zero `memory.grow`), so `new WebAssembly.Module` compiles
// synchronously on browser main threads, Web Workers, and Node.
import { FLY_KERNEL_WASM_B64 } from './bytes.ts';

export const FLY_WASM_MAX_BATCH = 512;

export interface FlyKernelExports {
  readonly mem: WebAssembly.Memory;
  flySpeed(speedLog10: number): number;
  flyStep(
    yaw: number,
    pitch: number,
    speedLog10: number,
    moveX: number,
    moveY: number,
    buttons: number,
    circumferenceM: number,
    dtS: number,
  ): void;
  flyStepSmooth(
    yaw: number,
    pitch: number,
    speedLog10: number,
    moveX: number,
    moveY: number,
    buttons: number,
    circumferenceM: number,
    dtS: number,
    dampingRatePerS: number,
  ): number;
  flyStepTrajectoryBatch(
    ticks: number,
    speedLog10: number,
    circumferenceM: number,
    dtS: number,
  ): void;
  flyStepSmoothTrajectoryBatch(
    ticks: number,
    speedLog10: number,
    circumferenceM: number,
    dtS: number,
    dampingRatePerS: number,
  ): void;
}

export interface FlyWasmRuntime {
  readonly exports: FlyKernelExports;
  /** Scalar state slots `f64[0..6]`: `[ts0, s, u, h, velS, velU, velH]`. */
  readonly stF64: Float64Array;
  /** Batch input `yaw` (`f64[512]` at byte offset `512`). */
  readonly in0: Float64Array;
  /** Batch input `pitch` (`f64[512]` at byte offset `4608`). */
  readonly in1: Float64Array;
  /** Batch input `moveX` (`f64[512]` at byte offset `8704`). */
  readonly in2: Float64Array;
  /** Batch input `moveY` (`f64[512]` at byte offset `12800`). */
  readonly in3: Float64Array;
  /** Batch input `buttons` bitmask (`i32[512]` at byte offset `16896`). */
  readonly inBtn: Int32Array;
  /** Batch output `ts0` (`f64[512]` at byte offset `20992`). */
  readonly out0: Float64Array;
  /** Batch output `s` (`f64[512]` at byte offset `25088`). */
  readonly out1: Float64Array;
  /** Batch output `u` (`f64[512]` at byte offset `29184`). */
  readonly out2: Float64Array;
  /** Batch output `h` (`f64[512]` at byte offset `33280`). */
  readonly out3: Float64Array;
  /** Batch output `speedMps` (`f64[512]` at byte offset `37376`). */
  readonly out4: Float64Array;
}

const B64_LUT = new Int8Array(128).fill(-1);
const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
for (let i = 0; i < B64_ALPHABET.length; i++) {
  B64_LUT[B64_ALPHABET.charCodeAt(i)] = i;
}

/** Pure-JS base64 decoder (`atob`-free) for deterministic universal WebAssembly loading. */
export function decodeFlyKernelBase64(b64: string): Uint8Array<ArrayBuffer> {
  const cleanLen = b64.length;
  let pad = 0;
  if (cleanLen >= 1 && b64.charCodeAt(cleanLen - 1) === 61) pad++;
  if (cleanLen >= 2 && b64.charCodeAt(cleanLen - 2) === 61) pad++;
  const outLen = ((cleanLen * 3) >> 2) - pad;
  const out = new Uint8Array(new ArrayBuffer(outLen));
  let o = 0;
  for (let i = 0; i < cleanLen; i += 4) {
    const c0 = b64.charCodeAt(i);
    const c1 = b64.charCodeAt(i + 1);
    const c2 = b64.charCodeAt(i + 2);
    const c3 = b64.charCodeAt(i + 3);
    const v0 = c0 < 128 ? (B64_LUT[c0] ?? -1) : -1;
    const v1 = c1 < 128 ? (B64_LUT[c1] ?? -1) : -1;
    const v2 = c2 === 61 ? 0 : c2 < 128 ? (B64_LUT[c2] ?? -1) : -1;
    const v3 = c3 === 61 ? 0 : c3 < 128 ? (B64_LUT[c3] ?? -1) : -1;
    if (v0 < 0 || v1 < 0 || v2 < 0 || v3 < 0) {
      throw new Error('Invalid base64 character in FLY_KERNEL_WASM_B64');
    }
    const triple = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3;
    if (o < outLen) out[o++] = (triple >>> 16) & 0xff;
    if (o < outLen) out[o++] = (triple >>> 8) & 0xff;
    if (o < outLen) out[o++] = triple & 0xff;
  }
  return out;
}

let cachedRuntime: FlyWasmRuntime | null | undefined;
let forceTsFallback = false;

function bindViews(exports: FlyKernelExports): FlyWasmRuntime {
  const { buffer } = exports.mem;
  return {
    exports,
    stF64: new Float64Array(buffer, 0, 7),
    in0: new Float64Array(buffer, 512, FLY_WASM_MAX_BATCH),
    in1: new Float64Array(buffer, 4608, FLY_WASM_MAX_BATCH),
    in2: new Float64Array(buffer, 8704, FLY_WASM_MAX_BATCH),
    in3: new Float64Array(buffer, 12800, FLY_WASM_MAX_BATCH),
    inBtn: new Int32Array(buffer, 16896, FLY_WASM_MAX_BATCH),
    out0: new Float64Array(buffer, 20992, FLY_WASM_MAX_BATCH),
    out1: new Float64Array(buffer, 25088, FLY_WASM_MAX_BATCH),
    out2: new Float64Array(buffer, 29184, FLY_WASM_MAX_BATCH),
    out3: new Float64Array(buffer, 33280, FLY_WASM_MAX_BATCH),
    out4: new Float64Array(buffer, 37376, FLY_WASM_MAX_BATCH),
  };
}

/** Returns the cached synchronous WASM runtime, or `null` when unavailable or disabled. */
export function getFlyWasmRuntime(): FlyWasmRuntime | null {
  if (forceTsFallback) return null;
  if (cachedRuntime !== undefined) {
    if (cachedRuntime !== null && cachedRuntime.stF64.buffer !== cachedRuntime.exports.mem.buffer) {
      cachedRuntime = bindViews(cachedRuntime.exports);
    }
    return cachedRuntime;
  }
  if (typeof WebAssembly !== 'object' || typeof WebAssembly.Module !== 'function') {
    cachedRuntime = null;
    return null;
  }
  try {
    const bytes = decodeFlyKernelBase64(FLY_KERNEL_WASM_B64);
    const mod = new WebAssembly.Module(bytes);
    const inst = new WebAssembly.Instance(mod);
    const exports = inst.exports as unknown as FlyKernelExports;
    cachedRuntime = bindViews(exports);
  } catch {
    cachedRuntime = null;
  }
  return cachedRuntime;
}

/** Returns true when synchronous `fly-kernel.wasm` is compiled and active. */
export function isFlyWasmActive(): boolean {
  return getFlyWasmRuntime() !== null;
}

/** Test-only toggle forcing pure TypeScript fallback paths to verify exact parity. */
export function setForceFlyTsFallback(force: boolean): void {
  forceTsFallback = force;
}

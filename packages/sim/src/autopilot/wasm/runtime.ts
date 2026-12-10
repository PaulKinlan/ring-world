// Zero-import WAT/WASM runtime for `@arcward/sim/autopilot` (Refs #736, #2219).
// Uses a pure-JS base64 LUT (no `atob`, no `Buffer`), static 1-page memory (65,536 B),
// and transparent fallback to pure-TS when `WebAssembly` is unavailable or compilation fails.
import { AUTOPILOT_KERNEL_WASM_B64 } from './bytes.ts';

export const AUTOPILOT_SLOT_STRIDE_F64 = 56;
export const AUTOPILOT_SLOT_STRIDE_BYTES = AUTOPILOT_SLOT_STRIDE_F64 * 8;
export const AUTOPILOT_MAX_BATCH = 144;

export interface AutopilotWasmExports {
  readonly mem: WebAssembly.Memory;
  readonly deltaPosS: (aTs0: number, aS: number, bTs0: number, bS: number, C: number) => number;
  readonly stepSlot: (baseByteOffset: number) => void;
  readonly stepBatch: (count: number) => void;
}

export interface AutopilotWasmRuntime {
  readonly exports: AutopilotWasmExports;
  readonly f64: Float64Array;
  readonly byteLength: number;
}

const B64_LUT = new Int8Array(128).fill(-1);
{
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < alphabet.length; i++) {
    B64_LUT[alphabet.charCodeAt(i)] = i;
  }
}

/** Pure-JS base64 decoder (`0` `atob`, `0` `Buffer`, safe in workers and worklets). */
export function decodeAutopilotWasmB64(b64: string): Uint8Array {
  let end = b64.length;
  while (end > 0 && b64.charCodeAt(end - 1) === 61) end--;
  const out = new Uint8Array((end * 3) >> 2);
  let outIdx = 0;
  let acc = 0;
  let bits = 0;
  for (let i = 0; i < end; i++) {
    const code = b64.charCodeAt(i);
    if (code >= 128) continue;
    const v = B64_LUT[code] ?? -1;
    if (v < 0) continue;
    acc = (acc << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[outIdx++] = (acc >> bits) & 0xff;
    }
  }
  return out.subarray(0, outIdx);
}

let cachedRuntime: AutopilotWasmRuntime | null = null;
let initAttempted = false;
let forceTsFallback = false;

/** Force pure-TS fallback (for deterministic parity tests and mid-stream fallback verification). */
export function setForceAutopilotTsFallback(force: boolean): void {
  forceTsFallback = Boolean(force);
}

/** Returns true when the zero-import autopilot WASM kernel is compiled and active. */
export function isAutopilotWasmActive(): boolean {
  return !forceTsFallback && getAutopilotWasmRuntime() !== null;
}

/** Lazily compiles and caches the <= 4,096 B autopilot WASM kernel; returns null on fallback. */
export function getAutopilotWasmRuntime(): AutopilotWasmRuntime | null {
  if (forceTsFallback) return null;
  if (cachedRuntime) return cachedRuntime;
  if (initAttempted) return null;
  initAttempted = true;
  if (
    typeof WebAssembly === 'undefined' ||
    typeof WebAssembly.Module !== 'function' ||
    typeof WebAssembly.Instance !== 'function'
  ) {
    return null;
  }
  try {
    const bytes = decodeAutopilotWasmB64(AUTOPILOT_KERNEL_WASM_B64);
    const mod = new WebAssembly.Module(bytes as unknown as BufferSource);
    const inst = new WebAssembly.Instance(mod);
    const exports = inst.exports as unknown as AutopilotWasmExports;
    if (!exports?.mem || typeof exports.stepSlot !== 'function') return null;
    cachedRuntime = {
      exports,
      f64: new Float64Array(exports.mem.buffer),
      byteLength: bytes.byteLength,
    };
    return cachedRuntime;
  } catch {
    return null;
  }
}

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

const IDLE_DISPOSE_MS = 1000;

let cachedModule: WebAssembly.Module | null = null;
let cachedByteLength = 0;
let cachedRuntime: AutopilotWasmRuntime | null = null;
let initFailed = false;
let forceTsFallback = false;
let idleTimer: ReturnType<typeof setTimeout> | null = null;

function clearIdleTimer(): void {
  if (idleTimer !== null) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
}

/** Releases the live 64 KiB autopilot WASM instance + linear memory while keeping Module cached. */
export function disposeAutopilotWasmInstance(): void {
  clearIdleTimer();
  cachedRuntime = null;
}

function touchIdleTimer(): void {
  clearIdleTimer();
  const timer = setTimeout(disposeAutopilotWasmInstance, IDLE_DISPOSE_MS);
  (timer as { unref?: () => void }).unref?.();
  idleTimer = timer;
}

/** Test helper returning active WASM linear-memory bytes (`0` when idle-disposed). */
export function getAutopilotWasmMemoryBytesForTest(): number {
  return cachedRuntime ? cachedRuntime.exports.mem.buffer.byteLength : 0;
}

/** Test helper returning whether the compiled `WebAssembly.Module` is currently cached. */
export function hasAutopilotWasmCompiledModuleForTest(): boolean {
  return cachedModule !== null;
}

/** Resets compiled module and idle timer state for deterministic unit tests. */
export function resetAutopilotWasmForTests(): void {
  clearIdleTimer();
  cachedModule = null;
  cachedByteLength = 0;
  cachedRuntime = null;
  initFailed = false;
  forceTsFallback = false;
}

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
  if (forceTsFallback || initFailed) return null;
  if (cachedRuntime) {
    touchIdleTimer();
    return cachedRuntime;
  }
  if (
    typeof WebAssembly === 'undefined' ||
    typeof WebAssembly.Module !== 'function' ||
    typeof WebAssembly.Instance !== 'function'
  ) {
    initFailed = true;
    return null;
  }
  try {
    if (cachedModule === null) {
      const bytes = decodeAutopilotWasmB64(AUTOPILOT_KERNEL_WASM_B64);
      cachedModule = new WebAssembly.Module(bytes as unknown as BufferSource);
      cachedByteLength = bytes.byteLength;
    }
    const inst = new WebAssembly.Instance(cachedModule);
    const exports = inst.exports as unknown as AutopilotWasmExports;
    if (!exports?.mem || typeof exports.stepSlot !== 'function') {
      initFailed = true;
      return null;
    }
    cachedRuntime = {
      exports,
      f64: new Float64Array(exports.mem.buffer),
      byteLength: cachedByteLength,
    };
    touchIdleTimer();
    return cachedRuntime;
  } catch {
    initFailed = true;
    return null;
  }
}

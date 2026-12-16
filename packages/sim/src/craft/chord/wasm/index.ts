// Synchronous WAT/WASM runtime bridge for packages/sim/src/craft/chord.
// Compiles the <= 4 KiB zero-import kernel synchronously on Node, browser main thread,
// and Web Workers, while degrading gracefully to pure TS under Cloudflare `workerd`.
import { TILE_BASE_M } from '@arcward/core';
import { CHORD_KERNEL_WASM_B64 } from './bytes.ts';

export interface ChordWasmKernel {
  readonly byteLength: number;
  readonly memF64: Float64Array;
  planChord(): number;
  solveBallistic(): void;
  stepCoast(steps: number): void;
}

const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function decodeBase64(b64: string): Uint8Array {
  if (typeof globalThis.atob === 'function') {
    const bin = globalThis.atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      out[i] = bin.charCodeAt(i);
    }
    return out;
  }
  const clean = b64.replace(/=+$/u, '');
  const bytes = new Uint8Array((clean.length * 3) >> 2);
  let p = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const a = B64_ALPHABET.indexOf(clean[i] ?? 'A');
    const b = B64_ALPHABET.indexOf(clean[i + 1] ?? 'A');
    const c = B64_ALPHABET.indexOf(clean[i + 2] ?? 'A');
    const d = B64_ALPHABET.indexOf(clean[i + 3] ?? 'A');
    const v = (a << 18) | (b << 12) | (Math.max(0, c) << 6) | Math.max(0, d);
    bytes[p++] = (v >>> 16) & 0xff;
    if (i + 2 < clean.length) bytes[p++] = (v >>> 8) & 0xff;
    if (i + 3 < clean.length) bytes[p++] = v & 0xff;
  }
  return bytes;
}

const IDLE_DISPOSE_MS = 1000;

let disabledForTest = false;
let initFailed = false;
let cachedModule: WebAssembly.Module | null = null;
let cachedByteLength = 0;
let cachedKernel: ChordWasmKernel | null = null;
let idleTimer: ReturnType<typeof setTimeout> | null = null;

function clearIdleTimer(): void {
  if (idleTimer !== null) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
}

/** Releases the live 64 KiB WASM instance + linear memory while keeping the compiled Module cached. */
export function disposeChordWasmInstance(): void {
  clearIdleTimer();
  cachedKernel = null;
}

function touchIdleTimer(): void {
  clearIdleTimer();
  const timer = setTimeout(disposeChordWasmInstance, IDLE_DISPOSE_MS);
  (timer as { unref?: () => void }).unref?.();
  idleTimer = timer;
}

function initKernel(): ChordWasmKernel | null {
  if (cachedKernel !== null) {
    touchIdleTimer();
    return cachedKernel;
  }
  if (initFailed) return null;
  try {
    if (typeof WebAssembly === 'undefined' || typeof WebAssembly.Module !== 'function') {
      initFailed = true;
      return null;
    }
    if (cachedModule === null) {
      const bytes = decodeBase64(CHORD_KERNEL_WASM_B64);
      cachedModule = new WebAssembly.Module(bytes as BufferSource);
      cachedByteLength = bytes.byteLength;
    }
    const instance = new WebAssembly.Instance(cachedModule);
    const exports = instance.exports as {
      mem?: WebAssembly.Memory;
      planChord?: () => number;
      solveBallistic?: () => void;
      stepCoast?: (steps: number) => void;
    };
    if (
      !exports.mem ||
      typeof exports.planChord !== 'function' ||
      typeof exports.solveBallistic !== 'function' ||
      typeof exports.stepCoast !== 'function'
    ) {
      initFailed = true;
      return null;
    }
    const mem = exports.mem;
    let memF64View = new Float64Array(mem.buffer);
    cachedKernel = {
      byteLength: cachedByteLength,
      get memF64(): Float64Array {
        if (memF64View.buffer !== mem.buffer) {
          memF64View = new Float64Array(mem.buffer);
        }
        return memF64View;
      },
      planChord: exports.planChord,
      solveBallistic: exports.solveBallistic,
      stepCoast: exports.stepCoast,
    };
    touchIdleTimer();
    return cachedKernel;
  } catch {
    // Cloudflare `workerd` forbids dynamic WebAssembly.Module; fall back cleanly to pure TS.
    initFailed = true;
    return null;
  }
}

/** Test helper returning active WASM linear-memory byte size (`0` when idle-disposed). */
export function getChordWasmMemoryBytesForTest(): number {
  return cachedKernel ? cachedKernel.memF64.buffer.byteLength : 0;
}

/** Test helper returning whether the compiled `WebAssembly.Module` is currently cached. */
export function hasChordWasmCompiledModuleForTest(): boolean {
  return cachedModule !== null;
}

/** Resets compiled module and idle timer state for deterministic unit tests. */
export function resetChordWasmForTests(): void {
  clearIdleTimer();
  disabledForTest = false;
  initFailed = false;
  cachedModule = null;
  cachedByteLength = 0;
  cachedKernel = null;
}

/** Returns the active synchronous WASM chord kernel, or `null` when unavailable/disabled. */
export function getChordWasmKernel(): ChordWasmKernel | null {
  if (disabledForTest) return null;
  return initKernel();
}

/** Toggles WASM execution in tests so pure-TS fallbacks and parity benchmarks remain covered. */
export function setChordWasmDisabledForTest(disabled: boolean): void {
  disabledForTest = disabled;
}

/** Returns true when synchronous WAT/WASM chord acceleration is enabled and loaded. */
export function isChordWasmActive(): boolean {
  return getChordWasmKernel() !== null;
}

/** Exposed constant matching WASM linear-memory sample layout (`TILE_BASE_M = 64`). */
export const CHORD_WASM_TILE_M = TILE_BASE_M;

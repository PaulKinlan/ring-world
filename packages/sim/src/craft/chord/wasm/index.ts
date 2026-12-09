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

let disabledForTest = false;
let initAttempted = false;
let cachedKernel: ChordWasmKernel | null = null;

function initKernel(): ChordWasmKernel | null {
  if (initAttempted) return cachedKernel;
  initAttempted = true;
  try {
    if (typeof WebAssembly === 'undefined' || typeof WebAssembly.Module !== 'function') {
      return null;
    }
    const bytes = decodeBase64(CHORD_KERNEL_WASM_B64);
    const mod = new WebAssembly.Module(bytes as BufferSource);
    const instance = new WebAssembly.Instance(mod);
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
      return null;
    }
    const mem = exports.mem;
    let memF64View = new Float64Array(mem.buffer);
    cachedKernel = {
      byteLength: bytes.byteLength,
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
    return cachedKernel;
  } catch {
    // Cloudflare `workerd` forbids dynamic WebAssembly.Module; fall back cleanly to pure TS.
    return null;
  }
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

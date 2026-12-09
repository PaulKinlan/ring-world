// Synchronous WAT/WASM runtime bridge for packages/audio/src/soundscape `CaveReverb` FDN DSP kernel.
// Compiles the <= 4,096 B zero-import kernel synchronously inside AudioWorkletGlobalScope,
// Web Workers, browser main threads, and Node, while falling back cleanly to pure TS when
// WebAssembly is unavailable or disabled (e.g. Cloudflare `workerd`).
import { REVERB_KERNEL_WASM_B64 } from './bytes.ts';

export const REVERB_WASM_MAX_BYTES = 4096;
export const REVERB_WASM_MAX_POOL_FLOATS = 15_360;
export const REVERB_WASM_CHUNK_FRAMES = 4096;
export const REVERB_WASM_STATE_F64_OFFSET = 8192; // 65536 / 8: [outL, outR, wet]
export const REVERB_WASM_TAIL_ACTIVE_I32_OFFSET = 16390; // 65560 / 4
export const REVERB_WASM_LEFT_F32_OFFSET = 16448; // 65792 / 4
export const REVERB_WASM_RIGHT_F32_OFFSET = 20544; // 82176 / 4

export interface CaveReverbWasmInstance {
  readonly byteLength: number;
  readonly mem: WebAssembly.Memory;
  readonly memF32: Float32Array;
  readonly memF64: Float64Array;
  readonly memI32: Int32Array;
  init(d0: number, d1: number, d2: number, d3: number, smoothRate: number): void;
  reset(): void;
  setParams(g0: number, g1: number, g2: number, g3: number, damp: number, metallic: number): void;
  stepSample(inL: number, inR: number, targetWet: number, mono: number): void;
  processBlock(count: number, hasRight: number, targetWet: number, mono: number): number;
}

interface RawReverbExports {
  mem?: WebAssembly.Memory;
  init?: (d0: number, d1: number, d2: number, d3: number, smoothRate: number) => void;
  reset?: () => void;
  setParams?: (
    g0: number,
    g1: number,
    g2: number,
    g3: number,
    damp: number,
    metallic: number,
  ) => void;
  stepSample?: (inL: number, inR: number, targetWet: number, mono: number) => void;
  processBlock?: (count: number, hasRight: number, targetWet: number, mono: number) => number;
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
let compileAttempted = false;
let cachedModule: WebAssembly.Module | null = null;
let cachedByteLength = 0;

/** Lazily compiles and caches the shared synchronous WASM module once across instances. */
export function getCaveReverbWasmModule(): WebAssembly.Module | null {
  if (disabledForTest) return null;
  if (compileAttempted) return cachedModule;
  compileAttempted = true;
  try {
    if (typeof WebAssembly === 'undefined' || typeof WebAssembly.Module !== 'function') {
      return null;
    }
    const bytes = decodeBase64(REVERB_KERNEL_WASM_B64);
    if (bytes.byteLength === 0 || bytes.byteLength > REVERB_WASM_MAX_BYTES) {
      return null;
    }
    cachedByteLength = bytes.byteLength;
    cachedModule = new WebAssembly.Module(bytes as BufferSource);
    return cachedModule;
  } catch {
    return null;
  }
}

/** Instantiates one zero-allocation WASM FDN instance for a `CaveReverb` voice, or `null`. */
export function createCaveReverbWasmInstance(): CaveReverbWasmInstance | null {
  const mod = getCaveReverbWasmModule();
  if (!mod) return null;
  try {
    const instance = new WebAssembly.Instance(mod);
    const ex = instance.exports as RawReverbExports;
    if (
      !(ex.mem instanceof WebAssembly.Memory) ||
      typeof ex.init !== 'function' ||
      typeof ex.reset !== 'function' ||
      typeof ex.setParams !== 'function' ||
      typeof ex.stepSample !== 'function' ||
      typeof ex.processBlock !== 'function'
    ) {
      return null;
    }
    const buf = ex.mem.buffer;
    return {
      byteLength: cachedByteLength,
      mem: ex.mem,
      memF32: new Float32Array(buf),
      memF64: new Float64Array(buf),
      memI32: new Int32Array(buf),
      init: ex.init,
      reset: ex.reset,
      setParams: ex.setParams,
      stepSample: ex.stepSample,
      processBlock: ex.processBlock,
    };
  } catch {
    return null;
  }
}

/** Toggles WASM execution in tests so pure-TS fallback and parity suites remain covered. */
export function setCaveReverbWasmDisabledForTest(disabled: boolean): void {
  disabledForTest = disabled;
}

/** Returns true when synchronous WAT/WASM CaveReverb acceleration is available and enabled. */
export function isCaveReverbWasmActive(): boolean {
  return getCaveReverbWasmModule() !== null;
}

/** Returns the compiled WASM kernel byte length when loaded, or `0`. */
export function getCaveReverbWasmByteLength(): number {
  getCaveReverbWasmModule();
  return cachedByteLength;
}

// Synchronous WAT/WASM runtime bridge for packages/audio/src/chimes `ChimeVoice` modal DSP kernel.
// Compiles the <= 4,096 B zero-import kernel synchronously inside AudioWorkletGlobalScope,
// Web Workers, browser main threads, and Node, while falling back cleanly to pure TS when
// WebAssembly is unavailable or disabled (e.g. Cloudflare `workerd`).
import { CHIME_KERNEL_WASM_B64 } from './bytes.ts';

export const CHIME_WASM_MAX_BYTES = 4096;
export const CHIME_WASM_TUBE_COUNT = 5;
export const CHIME_WASM_CHUNK_FRAMES = 4096;
export const CHIME_WASM_STATE_F64_OFFSET = 64; // 512 / 8: [currentGain, chimeLevel]
export const CHIME_WASM_NEXT_STRIKE_I32_OFFSET = 132; // 528 / 4
export const CHIME_WASM_LEFT_F32_OFFSET = 256; // 1024 / 4
export const CHIME_WASM_RIGHT_F32_OFFSET = 4352; // 17408 / 4

export interface ChimeWasmInstance {
  readonly byteLength: number;
  readonly mem: WebAssembly.Memory;
  readonly memF32: Float32Array;
  readonly memF64: Float64Array;
  readonly memI32: Int32Array;
  readonly a1: Float64Array;
  readonly a2: Float64Array;
  readonly sinW: Float64Array;
  readonly y1: Float64Array;
  readonly y2: Float64Array;
  readonly oa1: Float64Array;
  readonly oa2: Float64Array;
  readonly oSinW: Float64Array;
  readonly oy1: Float64Array;
  readonly oy2: Float64Array;
  readonly panL: Float32Array;
  readonly panR: Float32Array;
  init(sampleRate: number, rngSeed: number, gainAlpha: number, currentGain: number): void;
  syncMeta(currentGain: number, nextStrike: number): void;
  renderBlock(
    count: number,
    hasRight: number,
    mono: number,
    targetGain: number,
    strikeDrive: number,
    attackMix: number,
    overtoneMix: number,
    isLast: number,
  ): number;
}

interface RawChimeExports {
  mem?: WebAssembly.Memory;
  init?: (sampleRate: number, rngSeed: number, gainAlpha: number, currentGain: number) => void;
  syncMeta?: (currentGain: number, nextStrike: number) => void;
  renderBlock?: (
    count: number,
    hasRight: number,
    mono: number,
    targetGain: number,
    strikeDrive: number,
    attackMix: number,
    overtoneMix: number,
    isLast: number,
  ) => number;
}

const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function decodeBase64(b64: string): Uint8Array {
  if (typeof globalThis.atob === 'function') {
    try {
      const bin = globalThis.atob(b64);
      const out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) {
        out[i] = bin.charCodeAt(i);
      }
      return out;
    } catch {
      // Fall through to pure-JS decoder if `atob` rejects or is blocked.
    }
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
export function getChimeWasmModule(): WebAssembly.Module | null {
  if (disabledForTest) return null;
  if (compileAttempted) return cachedModule;
  compileAttempted = true;
  try {
    if (typeof WebAssembly === 'undefined' || typeof WebAssembly.Module !== 'function') {
      return null;
    }
    const bytes = decodeBase64(CHIME_KERNEL_WASM_B64);
    if (bytes.byteLength === 0 || bytes.byteLength > CHIME_WASM_MAX_BYTES) {
      return null;
    }
    cachedByteLength = bytes.byteLength;
    cachedModule = new WebAssembly.Module(bytes as BufferSource);
    return cachedModule;
  } catch {
    return null;
  }
}

/** Instantiates one zero-allocation WASM FDN chime resonator bank for `ChimeVoice`, or `null`. */
export function createChimeWasmInstance(): ChimeWasmInstance | null {
  const mod = getChimeWasmModule();
  if (!mod) return null;
  try {
    const instance = new WebAssembly.Instance(mod);
    const ex = instance.exports as RawChimeExports;
    if (
      !(ex.mem instanceof WebAssembly.Memory) ||
      typeof ex.init !== 'function' ||
      typeof ex.syncMeta !== 'function' ||
      typeof ex.renderBlock !== 'function'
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
      a1: new Float64Array(buf, 0, CHIME_WASM_TUBE_COUNT),
      a2: new Float64Array(buf, 40, CHIME_WASM_TUBE_COUNT),
      sinW: new Float64Array(buf, 80, CHIME_WASM_TUBE_COUNT),
      y1: new Float64Array(buf, 120, CHIME_WASM_TUBE_COUNT),
      y2: new Float64Array(buf, 160, CHIME_WASM_TUBE_COUNT),
      oa1: new Float64Array(buf, 200, CHIME_WASM_TUBE_COUNT),
      oa2: new Float64Array(buf, 240, CHIME_WASM_TUBE_COUNT),
      oSinW: new Float64Array(buf, 280, CHIME_WASM_TUBE_COUNT),
      oy1: new Float64Array(buf, 320, CHIME_WASM_TUBE_COUNT),
      oy2: new Float64Array(buf, 360, CHIME_WASM_TUBE_COUNT),
      panL: new Float32Array(buf, 400, CHIME_WASM_TUBE_COUNT),
      panR: new Float32Array(buf, 420, CHIME_WASM_TUBE_COUNT),
      init: ex.init,
      syncMeta: ex.syncMeta,
      renderBlock: ex.renderBlock,
    };
  } catch {
    return null;
  }
}

/** Toggles WASM execution in tests so pure-TS fallback and parity benchmarks remain covered. */
export function setChimeWasmDisabledForTest(disabled: boolean): void {
  disabledForTest = disabled;
}

/** Returns true when synchronous WAT/WASM ChimeVoice acceleration is available and enabled. */
export function isChimeWasmActive(): boolean {
  return getChimeWasmModule() !== null;
}

/** Returns the compiled WASM kernel byte length when loaded, or `0`. */
export function getChimeWasmByteLength(): number {
  getChimeWasmModule();
  return cachedByteLength;
}

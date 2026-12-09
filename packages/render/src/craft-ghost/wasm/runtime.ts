// Lazy synchronous WebAssembly runtime for @arcward/render craft-ghost/trail.
//
// `ghost-kernel.wasm` is <= 4,096 bytes with zero WASM imports and fixed 1-page static memory
// (65,536 bytes, 0 `memory.grow`), so `new WebAssembly.Module` and `new WebAssembly.Instance`
// run synchronously on main threads, Web Workers, and Node with transparent pure-TS fallback.
import { GHOST_KERNEL_WASM_B64 } from './bytes.ts';

export const MAX_SYNC_GHOST_WASM_BYTES = 4096;
export const GHOST_WASM_MEMORY_PAGES = 1;
export const MAX_GHOST_CHUNK_NODES = 1024;
export const GHOST_TRAIL_IN_STRIDE = 7;
export const GHOST_TRIG_FAST_RANGE = 1e6;

const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_LUT = new Int8Array(128).fill(-1);
for (let i = 0; i < B64_ALPHABET.length; i++) {
  B64_LUT[B64_ALPHABET.charCodeAt(i)] = i;
}

/** Pure-JS `atob`-free RFC 4648 base64 decoder. */
export function decodeBase64(b64: string): Uint8Array<ArrayBuffer> {
  const len = b64.length;
  if (len === 0) return new Uint8Array(new ArrayBuffer(0));
  let pad = 0;
  if (b64.charCodeAt(len - 1) === 61) pad++;
  if (len > 1 && b64.charCodeAt(len - 2) === 61) pad++;
  const outLen = ((len * 3) >> 2) - pad;
  const out = new Uint8Array(new ArrayBuffer(outLen));
  let o = 0;
  for (let i = 0; i < len; i += 4) {
    const a = B64_LUT[b64.charCodeAt(i) & 127] ?? -1;
    const b = B64_LUT[b64.charCodeAt(i + 1) & 127] ?? -1;
    const c = Math.max(B64_LUT[b64.charCodeAt(i + 2) & 127] ?? -1, 0);
    const d = Math.max(B64_LUT[b64.charCodeAt(i + 3) & 127] ?? -1, 0);
    const triplet = (a << 18) | (b << 12) | (c << 6) | d;
    if (o < outLen) out[o++] = (triplet >> 16) & 0xff;
    if (o < outLen) out[o++] = (triplet >> 8) & 0xff;
    if (o < outLen) out[o++] = triplet & 0xff;
  }
  return out;
}

interface GhostKernelWasmExports {
  mem: WebAssembly.Memory;
  begin_ghost_pack(ghostTs0: number, ghostS: number, ghostU: number): void;
  pack_ghost_trail_chunk(
    chunkCount: number,
    camTs0: number,
    camS: number,
    camU: number,
    camH: number,
    circM: number,
    radiusM: number,
    tileBaseM: number,
  ): number;
  finish_ghost_pack(
    gTs0: number,
    gS: number,
    rawGU: number,
    rawGH: number,
    rawGYaw: number,
    rawGRoll: number,
    rawGSpeed: number,
    gBoost: number,
    modeCode: number,
    camTs0: number,
    camS: number,
    camU: number,
    camH: number,
    camYaw: number,
    camPitch: number,
    timeS: number,
    reducedMotion: number,
    circM: number,
    radiusM: number,
    tileBaseM: number,
  ): number;
  pack_ghost_single(
    trailCount: number,
    gTs0: number,
    gS: number,
    rawGU: number,
    rawGH: number,
    rawGYaw: number,
    rawGRoll: number,
    rawGSpeed: number,
    gBoost: number,
    modeCode: number,
    camTs0: number,
    camS: number,
    camU: number,
    camH: number,
    camYaw: number,
    camPitch: number,
    timeS: number,
    reducedMotion: number,
    circM: number,
    radiusM: number,
    tileBaseM: number,
  ): number;
}

export interface GhostKernel {
  readonly wasmByteLength: number;
  readonly exports: GhostKernelWasmExports;
  readonly uniformOutF32: Float32Array;
  readonly trailInF64: Float64Array;
}

let cachedKernel: GhostKernel | null = null;
let compileAttempted = false;
let disabledForTest = false;

/** Lazily compiles and caches the zero-import craft-ghost WASM kernel, or returns `null`. */
export function getGhostKernel(): GhostKernel | null {
  if (disabledForTest) return null;
  if (compileAttempted) return cachedKernel;
  compileAttempted = true;
  if (typeof WebAssembly === 'undefined') {
    cachedKernel = null;
    return null;
  }
  try {
    const bytes = decodeBase64(GHOST_KERNEL_WASM_B64);
    if (bytes.byteLength > MAX_SYNC_GHOST_WASM_BYTES) {
      cachedKernel = null;
      return null;
    }
    const mod = new WebAssembly.Module(bytes);
    if (WebAssembly.Module.imports(mod).length !== 0) {
      cachedKernel = null;
      return null;
    }
    const instance = new WebAssembly.Instance(mod, {});
    const exports = instance.exports as unknown as GhostKernelWasmExports;
    const buf = exports.mem.buffer;
    cachedKernel = {
      wasmByteLength: bytes.byteLength,
      exports,
      uniformOutF32: new Float32Array(buf, 0, 280),
      trailInF64: new Float64Array(buf, 4096, MAX_GHOST_CHUNK_NODES * GHOST_TRAIL_IN_STRIDE),
    };
  } catch {
    cachedKernel = null;
  }
  return cachedKernel;
}

export function isWithinGhostTrigFastRange(x: number | undefined): boolean {
  return typeof x !== 'number' || !Number.isFinite(x) || Math.abs(x) <= GHOST_TRIG_FAST_RANGE;
}

export function setGhostWasmDisabledForTest(disabled: boolean): void {
  disabledForTest = disabled;
}

export function resetGhostWasmForTest(): void {
  cachedKernel = null;
  compileAttempted = false;
  disabledForTest = false;
}

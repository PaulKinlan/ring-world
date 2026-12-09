// Zero-allocation, `AudioWorkletGlobalScope`-safe WASM runtime wrapper for `TransitVoice` (`#736`, `#1598`).
// Uses pure arithmetic Base64 decoding (no `atob` / `Buffer` / `TextDecoder` / `URL`),
// zero external WASM imports, and synchronous `WebAssembly.Module` compilation (`<= 4,096 B`).
import { TRANSIT_KERNEL_WASM_B64 } from './bytes.ts';

export const TRANSIT_MAX_WASM_BLOCK = 4096;
export const TRANSIT_MAX_SLOTS = 8;
export const TRANSIT_TUNNEL_DELAY_L = 1999;
export const TRANSIT_TUNNEL_DELAY_R = 2593;

// Pure arithmetic Base64 decode safe in AudioWorkletGlobalScope, workerd, browser, and Node.
function decodeBase64Wasm(b64: string): Uint8Array<ArrayBuffer> {
  const len = b64.length;
  let pad = 0;
  if (len >= 2 && b64.charCodeAt(len - 1) === 61) pad++;
  if (len >= 2 && b64.charCodeAt(len - 2) === 61) pad++;
  const outLen = ((len * 3) >> 2) - pad;
  const out = new Uint8Array(new ArrayBuffer(outLen));
  const decodeChar = (c: number): number => {
    if (c >= 65 && c <= 90) return c - 65; // A-Z
    if (c >= 97 && c <= 122) return c - 71; // a-z
    if (c >= 48 && c <= 57) return c + 4; // 0-9
    if (c === 43) return 62; // +
    if (c === 47) return 63; // /
    return 0;
  };
  let j = 0;
  for (let i = 0; i < len; i += 4) {
    const a = decodeChar(b64.charCodeAt(i));
    const b = decodeChar(b64.charCodeAt(i + 1));
    const c = decodeChar(b64.charCodeAt(i + 2));
    const d = decodeChar(b64.charCodeAt(i + 3));
    const triple = (a << 18) | (b << 12) | (c << 6) | d;
    if (j < outLen) out[j++] = (triple >>> 16) & 0xff;
    if (j < outLen) out[j++] = (triple >>> 8) & 0xff;
    if (j < outLen) out[j++] = triple & 0xff;
  }
  return out;
}

export interface TransitVoiceWasmExports {
  readonly mem: WebAssembly.Memory;
  renderBlock(frames: number): number;
}

export interface TransitVoiceWasmRuntime {
  readonly exports: TransitVoiceWasmExports;
  readonly cfgF64: Float64Array;
  readonly cfgI32: Int32Array;
  readonly cfgU32: Uint32Array;
  readonly slotActive: Uint8Array;
  readonly slotKind: Uint8Array;
  readonly slotAge: Float32Array;
  readonly slotDur: Float32Array;
  readonly slotGain: Float32Array;
  readonly slotPanL: Float32Array;
  readonly slotPanR: Float32Array;
  readonly slotP0: Float32Array;
  readonly slotP1: Float32Array;
  readonly slotP2: Float32Array;
  readonly slotPitch: Float32Array;
  readonly delayL: Float32Array;
  readonly delayR: Float32Array;
  readonly outL: Float32Array;
  readonly outR: Float32Array;
  readonly outL128: Float32Array;
  readonly outR128: Float32Array;
}

let cachedBytes: Uint8Array<ArrayBuffer> | null = null;
let cachedModule: WebAssembly.Module | null = null;
let wasmUnavailable = false;
let forceTsFallback = false;

/** Decodes and caches the raw compiled `transit-kernel.wasm` bytes (`<= 4,096 B`). */
export function getTransitVoiceKernelWasmBytes(): Uint8Array<ArrayBuffer> {
  if (cachedBytes === null) cachedBytes = decodeBase64Wasm(TRANSIT_KERNEL_WASM_B64);
  return cachedBytes;
}

/** Compiles and caches the zero-import synchronous `WebAssembly.Module`, or `null` if unavailable. */
export function getTransitVoiceKernelWasmModule(): WebAssembly.Module | null {
  if (wasmUnavailable) return null;
  if (cachedModule !== null) return cachedModule;
  try {
    if (typeof WebAssembly !== 'object' || typeof WebAssembly.Module !== 'function') {
      wasmUnavailable = true;
      return null;
    }
    cachedModule = new WebAssembly.Module(getTransitVoiceKernelWasmBytes());
    return cachedModule;
  } catch {
    wasmUnavailable = true;
    return null;
  }
}

/** Forces pure-TypeScript fallback rendering for parity testing and runtime diagnostics. */
export function setForceTransitVoiceTsFallback(enabled: boolean): void {
  forceTsFallback = enabled;
}

/** Reports whether pure-TypeScript fallback mode is currently forced. */
export function isTransitVoiceTsFallbackForced(): boolean {
  return forceTsFallback;
}

/** Resets cached module availability after toggling global `WebAssembly` mocks in tests. */
export function resetTransitVoiceWasmCacheForTests(): void {
  cachedModule = null;
  wasmUnavailable = false;
}

/** Creates an isolated zero-copy WASM runtime instance + typed views for one `TransitVoice`. */
export function createTransitVoiceWasmRuntime(): TransitVoiceWasmRuntime | null {
  if (forceTsFallback || wasmUnavailable) return null;
  const mod = getTransitVoiceKernelWasmModule();
  if (mod === null) return null;
  try {
    const instance = new WebAssembly.Instance(mod);
    const exports = instance.exports as unknown as TransitVoiceWasmExports;
    const { buffer } = exports.mem;
    return {
      exports,
      cfgF64: new Float64Array(buffer, 0, 32),
      cfgI32: new Int32Array(buffer, 256, 8),
      cfgU32: new Uint32Array(buffer, 256, 8),
      slotActive: new Uint8Array(buffer, 320, TRANSIT_MAX_SLOTS),
      slotKind: new Uint8Array(buffer, 328, TRANSIT_MAX_SLOTS),
      slotAge: new Float32Array(buffer, 336, TRANSIT_MAX_SLOTS),
      slotDur: new Float32Array(buffer, 368, TRANSIT_MAX_SLOTS),
      slotGain: new Float32Array(buffer, 400, TRANSIT_MAX_SLOTS),
      slotPanL: new Float32Array(buffer, 432, TRANSIT_MAX_SLOTS),
      slotPanR: new Float32Array(buffer, 464, TRANSIT_MAX_SLOTS),
      slotP0: new Float32Array(buffer, 496, TRANSIT_MAX_SLOTS),
      slotP1: new Float32Array(buffer, 528, TRANSIT_MAX_SLOTS),
      slotP2: new Float32Array(buffer, 560, TRANSIT_MAX_SLOTS),
      slotPitch: new Float32Array(buffer, 592, TRANSIT_MAX_SLOTS),
      delayL: new Float32Array(buffer, 1024, TRANSIT_TUNNEL_DELAY_L),
      delayR: new Float32Array(buffer, 9024, TRANSIT_TUNNEL_DELAY_R),
      outL: new Float32Array(buffer, 19408, TRANSIT_MAX_WASM_BLOCK),
      outR: new Float32Array(buffer, 35792, TRANSIT_MAX_WASM_BLOCK),
      outL128: new Float32Array(buffer, 19408, 128),
      outR128: new Float32Array(buffer, 35792, 128),
    };
  } catch {
    return null;
  }
}

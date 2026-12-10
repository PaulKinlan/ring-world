// Lazy synchronous WebAssembly DSP runtime for `packages/audio/src/tidal-estuary/engine.ts`.
// Zero external imports, zero `atob`/`Buffer` dependency (`AudioWorkletGlobalScope` safe),
// static 1-page memory, and zero heap allocations in the hot `process` path.
import { TIDAL_ESTUARY_MAX_VOICES } from '../types.ts';
import { AUDIO_TIDAL_ESTUARY_KERNEL_WASM_B64 } from './bytes.ts';

export const TIDAL_ESTUARY_WASM_MAX_FRAMES = 4096;
export const TIDAL_ESTUARY_WASM_MAX_BYTES = 4096;
export const TIDAL_ESTUARY_WASM_MAX_PAGES = 1;
export const TIDAL_ESTUARY_STATE_F64_LEN = 41;
export const TIDAL_ESTUARY_STATE_I32_LEN = 12;

interface TidalEstuaryWasmExports {
  readonly mem: WebAssembly.Memory;
  renderBlock(frames: number, flushEnd: number): void;
}

export interface TidalEstuaryWasmKernel {
  readonly wasmByteLength: number;
  readonly stateF64: Float64Array;
  readonly stateI32: Int32Array;
  readonly vActive: Int32Array;
  readonly vKind: Int32Array;
  readonly vPhase: Float32Array;
  readonly vFreq: Float32Array;
  readonly vSweep: Float32Array;
  readonly vEnv: Float32Array;
  readonly vDecay: Float32Array;
  readonly vGainL: Float32Array;
  readonly vGainR: Float32Array;
  readonly vModPhase: Float32Array;
  readonly vModRate: Float32Array;
  readonly outL128: Float32Array;
  readonly outR128: Float32Array;
  readonly outL4096: Float32Array;
  readonly outR4096: Float32Array;
  renderBlock(frames: number, flushEnd: number): void;
  copyOutputs(left: Float32Array, right: Float32Array, offset: number, chunk: number): void;
}

let wasmEnabled = true;
let cachedModule: WebAssembly.Module | null | undefined;
let cachedKernel: TidalEstuaryWasmKernel | null | undefined;

const B64_LUT = new Int16Array(128).fill(-1);
{
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < alphabet.length; i++) {
    B64_LUT[alphabet.charCodeAt(i)] = i;
  }
}

/**
 * Pure-JS `atob`-free base64 decoder safe inside `AudioWorkletGlobalScope`, Web Workers, and Node.
 */
export function decodeTidalEstuaryWasmBase64(b64: string): Uint8Array<ArrayBuffer> {
  let cleanLen = b64.length;
  while (cleanLen > 0 && b64.charCodeAt(cleanLen - 1) === 61) cleanLen--;
  if (cleanLen === 0 || (cleanLen & 3) === 1) {
    return new Uint8Array(new ArrayBuffer(0));
  }
  const outLen = (cleanLen * 3) >> 2;
  const out = new Uint8Array(new ArrayBuffer(outLen));
  let p = 0;
  for (let i = 0; i < cleanLen; i += 4) {
    const c0 = b64.charCodeAt(i);
    const c1 = b64.charCodeAt(i + 1);
    const a = c0 < 128 ? (B64_LUT[c0] ?? -1) : -1;
    const b = c1 < 128 ? (B64_LUT[c1] ?? -1) : -1;
    const c2 = i + 2 < cleanLen ? b64.charCodeAt(i + 2) : 65;
    const c3 = i + 3 < cleanLen ? b64.charCodeAt(i + 3) : 65;
    const c = i + 2 < cleanLen ? (c2 < 128 ? (B64_LUT[c2] ?? -1) : -1) : 0;
    const d = i + 3 < cleanLen ? (c3 < 128 ? (B64_LUT[c3] ?? -1) : -1) : 0;
    if (a < 0 || b < 0 || c < 0 || d < 0) return new Uint8Array(new ArrayBuffer(0));
    out[p++] = (a << 2) | (b >> 4);
    if (i + 2 < cleanLen) out[p++] = ((b & 15) << 4) | (c >> 2);
    if (i + 3 < cleanLen) out[p++] = ((c & 3) << 6) | d;
  }
  return out;
}

export function getTidalEstuaryWasmBytes(): Uint8Array<ArrayBuffer> {
  return decodeTidalEstuaryWasmBase64(AUDIO_TIDAL_ESTUARY_KERNEL_WASM_B64);
}

export function getTidalEstuaryWasmModule(): WebAssembly.Module | null {
  if (cachedModule !== undefined) return cachedModule;
  if (typeof WebAssembly === 'undefined' || typeof WebAssembly.Module !== 'function') {
    cachedModule = null;
    return null;
  }
  try {
    const bytes = getTidalEstuaryWasmBytes();
    if (bytes.byteLength === 0 || bytes.byteLength > TIDAL_ESTUARY_WASM_MAX_BYTES) {
      cachedModule = null;
      return null;
    }
    const mod = new WebAssembly.Module(bytes);
    if (WebAssembly.Module.imports(mod).length !== 0) {
      cachedModule = null;
      return null;
    }
    cachedModule = mod;
    return cachedModule;
  } catch {
    cachedModule = null;
    return null;
  }
}

function initTidalEstuaryWasmKernel(): TidalEstuaryWasmKernel | null {
  const mod = getTidalEstuaryWasmModule();
  if (!mod) return null;
  try {
    const bytes = getTidalEstuaryWasmBytes();
    const instance = new WebAssembly.Instance(mod);
    const exports = instance.exports as unknown as TidalEstuaryWasmExports;
    if (!exports.mem || typeof exports.renderBlock !== 'function') return null;

    const buf = exports.mem.buffer;
    if (buf.byteLength > TIDAL_ESTUARY_WASM_MAX_PAGES * 65_536) return null;

    const stateF64 = new Float64Array(buf, 0, TIDAL_ESTUARY_STATE_F64_LEN);
    const stateI32 = new Int32Array(buf, 512, TIDAL_ESTUARY_STATE_I32_LEN);
    const vActive = new Int32Array(buf, 576, TIDAL_ESTUARY_MAX_VOICES);
    const vKind = new Int32Array(buf, 600, TIDAL_ESTUARY_MAX_VOICES);
    const vPhase = new Float32Array(buf, 624, TIDAL_ESTUARY_MAX_VOICES);
    const vFreq = new Float32Array(buf, 648, TIDAL_ESTUARY_MAX_VOICES);
    const vSweep = new Float32Array(buf, 672, TIDAL_ESTUARY_MAX_VOICES);
    const vEnv = new Float32Array(buf, 696, TIDAL_ESTUARY_MAX_VOICES);
    const vDecay = new Float32Array(buf, 720, TIDAL_ESTUARY_MAX_VOICES);
    const vGainL = new Float32Array(buf, 744, TIDAL_ESTUARY_MAX_VOICES);
    const vGainR = new Float32Array(buf, 768, TIDAL_ESTUARY_MAX_VOICES);
    const vModPhase = new Float32Array(buf, 792, TIDAL_ESTUARY_MAX_VOICES);
    const vModRate = new Float32Array(buf, 816, TIDAL_ESTUARY_MAX_VOICES);
    const outL4096 = new Float32Array(buf, 1024, TIDAL_ESTUARY_WASM_MAX_FRAMES);
    const outR4096 = new Float32Array(buf, 17408, TIDAL_ESTUARY_WASM_MAX_FRAMES);
    const outL128 = new Float32Array(buf, 1024, 128);
    const outR128 = new Float32Array(buf, 17408, 128);

    return {
      wasmByteLength: bytes.byteLength,
      stateF64,
      stateI32,
      vActive,
      vKind,
      vPhase,
      vFreq,
      vSweep,
      vEnv,
      vDecay,
      vGainL,
      vGainR,
      vModPhase,
      vModRate,
      outL128,
      outR128,
      outL4096,
      outR4096,
      renderBlock: exports.renderBlock,
      copyOutputs(left, right, offset, chunk) {
        if (chunk === 128) {
          left.set(outL128, offset);
          if (right !== left) right.set(outR128, offset);
          return;
        }
        if (chunk === TIDAL_ESTUARY_WASM_MAX_FRAMES) {
          left.set(outL4096, offset);
          if (right !== left) right.set(outR4096, offset);
          return;
        }
        for (let k = 0; k < chunk; k++) {
          left[offset + k] = outL4096[k] ?? 0;
          if (right !== left) right[offset + k] = outR4096[k] ?? 0;
        }
      },
    };
  } catch {
    return null;
  }
}

export function getTidalEstuaryWasmKernel(): TidalEstuaryWasmKernel | null {
  if (!wasmEnabled) return null;
  if (cachedKernel === undefined) {
    cachedKernel = initTidalEstuaryWasmKernel();
  }
  return cachedKernel;
}

/** True when the zero-import WebAssembly DSP kernel compiles and instantiates on this host. */
export function isTidalEstuaryWasmAvailable(): boolean {
  if (cachedKernel === undefined) {
    cachedKernel = initTidalEstuaryWasmKernel();
  }
  return cachedKernel !== null;
}

/** True when the WASM DSP kernel is currently enabled (falls back to pure TS if unavailable). */
export function isTidalEstuaryWasmEnabled(): boolean {
  return wasmEnabled;
}

/** Enables or disables the WASM DSP kernel (`false` forces pure-TS fallback). */
export function setTidalEstuaryWasmEnabled(enabled: boolean): void {
  wasmEnabled = Boolean(enabled);
}

export function resetTidalEstuaryWasmForTests(): void {
  wasmEnabled = true;
  cachedModule = undefined;
  cachedKernel = undefined;
}

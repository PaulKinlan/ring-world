// Lazy synchronous WebAssembly DSP runtime for `packages/audio/src/aurora-choir/engine.ts`.
// Zero external imports, zero `atob`/`Buffer` dependency (`AudioWorkletGlobalScope` safe),
// static 1-page memory, and zero heap allocations in the hot `process` path.
import { AUDIO_AURORA_CHOIR_KERNEL_WASM_B64 } from './bytes.ts';

export const AURORA_CHOIR_WASM_MAX_FRAMES = 4096;
export const AURORA_CHOIR_WASM_MAX_BYTES = 4096;
export const AURORA_CHOIR_WASM_MAX_PAGES = 1;
export const AURORA_CHOIR_WASM_MAX_VOICES = 6;
export const AURORA_CHOIR_STATE_F64_LEN = 34;
export const AURORA_CHOIR_STATE_I32_LEN = 16;

interface AuroraChoirWasmExports {
  readonly mem: WebAssembly.Memory;
  renderBlock(frames: number, flushEnd: number): void;
}

export interface AuroraChoirWasmKernel {
  readonly wasmByteLength: number;
  readonly stateF64: Float64Array;
  readonly stateI32: Int32Array;
  readonly stateU32: Uint32Array;
  readonly vPhase: Float64Array;
  readonly vPhase2: Float64Array;
  readonly vFreq: Float32Array;
  readonly vEnv: Float32Array;
  readonly vDecay: Float32Array;
  readonly vGainL: Float32Array;
  readonly vGainR: Float32Array;
  readonly outL128: Float32Array;
  readonly outR128: Float32Array;
  readonly outL4096: Float32Array;
  readonly outR4096: Float32Array;
  renderBlock(frames: number, flushEnd: number): void;
  copyOutputs(left: Float32Array, right: Float32Array, offset: number, chunk: number): void;
}

let wasmEnabled = true;
let cachedModule: WebAssembly.Module | null | undefined;
let cachedKernel: AuroraChoirWasmKernel | null | undefined;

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
export function decodeAuroraChoirWasmBase64(b64: string): Uint8Array<ArrayBuffer> {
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

export function getAuroraChoirWasmBytes(): Uint8Array<ArrayBuffer> {
  return decodeAuroraChoirWasmBase64(AUDIO_AURORA_CHOIR_KERNEL_WASM_B64);
}

export function getAuroraChoirWasmModule(): WebAssembly.Module | null {
  if (cachedModule !== undefined) return cachedModule;
  if (
    typeof WebAssembly === 'undefined' ||
    typeof WebAssembly.Module !== 'function' ||
    typeof WebAssembly.Instance !== 'function'
  ) {
    cachedModule = null;
    return null;
  }
  try {
    const bytes = getAuroraChoirWasmBytes();
    if (bytes.byteLength === 0 || bytes.byteLength > AURORA_CHOIR_WASM_MAX_BYTES) {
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

function initAuroraChoirWasmKernel(): AuroraChoirWasmKernel | null {
  const mod = getAuroraChoirWasmModule();
  if (!mod) return null;
  try {
    const bytes = getAuroraChoirWasmBytes();
    const instance = new WebAssembly.Instance(mod);
    const exports = instance.exports as unknown as AuroraChoirWasmExports;
    if (!exports.mem || typeof exports.renderBlock !== 'function') return null;

    const buf = exports.mem.buffer;
    if (buf.byteLength > AURORA_CHOIR_WASM_MAX_PAGES * 65_536 || buf.byteLength < 33_792) {
      return null;
    }

    const stateF64 = new Float64Array(buf, 0, AURORA_CHOIR_STATE_F64_LEN);
    const vPhase = new Float64Array(buf, 320, AURORA_CHOIR_WASM_MAX_VOICES);
    const vPhase2 = new Float64Array(buf, 368, AURORA_CHOIR_WASM_MAX_VOICES);
    const vFreq = new Float32Array(buf, 416, AURORA_CHOIR_WASM_MAX_VOICES);
    const vEnv = new Float32Array(buf, 440, AURORA_CHOIR_WASM_MAX_VOICES);
    const vDecay = new Float32Array(buf, 464, AURORA_CHOIR_WASM_MAX_VOICES);
    const vGainL = new Float32Array(buf, 488, AURORA_CHOIR_WASM_MAX_VOICES);
    const vGainR = new Float32Array(buf, 512, AURORA_CHOIR_WASM_MAX_VOICES);
    const stateI32 = new Int32Array(buf, 544, AURORA_CHOIR_STATE_I32_LEN);
    const stateU32 = new Uint32Array(buf, 544, AURORA_CHOIR_STATE_I32_LEN);
    const outL4096 = new Float32Array(buf, 1024, AURORA_CHOIR_WASM_MAX_FRAMES);
    const outR4096 = new Float32Array(buf, 17408, AURORA_CHOIR_WASM_MAX_FRAMES);
    const outL128 = new Float32Array(buf, 1024, 128);
    const outR128 = new Float32Array(buf, 17408, 128);

    return {
      wasmByteLength: bytes.byteLength,
      stateF64,
      stateI32,
      stateU32,
      vPhase,
      vPhase2,
      vFreq,
      vEnv,
      vDecay,
      vGainL,
      vGainR,
      outL128,
      outR128,
      outL4096,
      outR4096,
      renderBlock: exports.renderBlock,
      copyOutputs(left, right, offset, chunk) {
        if (chunk === 128) {
          left.set(outL128, offset);
          right.set(outR128, offset);
          return;
        }
        if (chunk === AURORA_CHOIR_WASM_MAX_FRAMES) {
          left.set(outL4096, offset);
          right.set(outR4096, offset);
          return;
        }
        for (let k = 0; k < chunk; k++) {
          left[offset + k] = outL4096[k] ?? 0;
          right[offset + k] = outR4096[k] ?? 0;
        }
      },
    };
  } catch {
    return null;
  }
}

export function getAuroraChoirWasmKernel(): AuroraChoirWasmKernel | null {
  if (!wasmEnabled) return null;
  if (cachedKernel === undefined) {
    cachedKernel = initAuroraChoirWasmKernel();
  }
  return cachedKernel;
}

/** True when synchronous WebAssembly compilation/instantiation is supported on this runtime. */
export function isAuroraChoirWasmAvailable(): boolean {
  if (cachedKernel === undefined) {
    cachedKernel = initAuroraChoirWasmKernel();
  }
  return cachedKernel !== null;
}

/** True when the Aurora Choir WASM fast path is enabled. */
export function isAuroraChoirWasmEnabled(): boolean {
  return wasmEnabled;
}

/** Enables or disables the Aurora Choir WASM fast path (for testing / fallback verification). */
export function setAuroraChoirWasmEnabled(enabled: boolean): void {
  wasmEnabled = Boolean(enabled);
}

/** Resets cached WASM module & kernel state for isolated unit tests. */
export function resetAuroraChoirWasmForTests(): void {
  wasmEnabled = true;
  cachedModule = undefined;
  cachedKernel = undefined;
}

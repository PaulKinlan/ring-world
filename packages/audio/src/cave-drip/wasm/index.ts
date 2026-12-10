// Lazy synchronous WebAssembly DSP runtime for `packages/audio/src/cave-drip/engine.ts`.
// Zero external imports, zero `atob`/`Buffer` dependency (`AudioWorkletGlobalScope` safe),
// static 1-page (65,536 B) linear memory, and zero heap allocations in the hot `renderBlock` path.
import { AUDIO_CAVE_DRIP_KERNEL_WASM_B64 } from './bytes.ts';

export const CAVE_DRIP_WASM_MAX_FRAMES = 4096;
export const CAVE_DRIP_WASM_MAX_BYTES = 4096;
export const CAVE_DRIP_WASM_MAX_PAGES = 1;
export const CAVE_DRIP_WASM_STATE_F64_LEN = 32;
export const CAVE_DRIP_WASM_STATE_I32_LEN = 4;
export const CAVE_DRIP_WASM_VOICES = 6;

interface CaveDripWasmExports {
  readonly mem: WebAssembly.Memory;
  renderBlock(frames: number, flushEnd: number): void;
}

export interface CaveDripWasmKernel {
  readonly wasmByteLength: number;
  readonly stateF64: Float64Array;
  readonly stateI32: Int32Array;
  readonly voiceKindI32: Int32Array;
  readonly voiceAmpF32: Float32Array;
  readonly voiceDecayF32: Float32Array;
  readonly voicePanLF32: Float32Array;
  readonly voicePanRF32: Float32Array;
  readonly voicePhaseF64: Float64Array;
  readonly voiceFreqF64: Float64Array;
  readonly voiceSweepF64: Float64Array;
  readonly outL128: Float32Array;
  readonly outR128: Float32Array;
  readonly outL4096: Float32Array;
  readonly outR4096: Float32Array;
  renderBlock(frames: number, flushEnd: number): void;
  copyOutputs(
    left: Float32Array,
    right: Float32Array | null | undefined,
    offset: number,
    chunk: number,
  ): void;
}

let wasmEnabled = true;
let cachedModule: WebAssembly.Module | null | undefined;
let cachedKernel: CaveDripWasmKernel | null | undefined;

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
export function decodeCaveDripWasmBase64(b64: string): Uint8Array<ArrayBuffer> {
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

export function getCaveDripWasmBytes(): Uint8Array<ArrayBuffer> {
  return decodeCaveDripWasmBase64(AUDIO_CAVE_DRIP_KERNEL_WASM_B64);
}

export function getCaveDripWasmModule(): WebAssembly.Module | null {
  if (!wasmEnabled) return null;
  if (cachedModule !== undefined) return cachedModule;
  if (typeof WebAssembly === 'undefined' || typeof WebAssembly.Module !== 'function') {
    cachedModule = null;
    return null;
  }
  try {
    const bytes = getCaveDripWasmBytes();
    if (bytes.byteLength === 0 || bytes.byteLength > CAVE_DRIP_WASM_MAX_BYTES) {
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

function initCaveDripWasmKernel(): CaveDripWasmKernel | null {
  const mod = getCaveDripWasmModule();
  if (!mod) return null;
  try {
    const bytes = getCaveDripWasmBytes();
    const instance = new WebAssembly.Instance(mod);
    const exports = instance.exports as unknown as CaveDripWasmExports;
    if (!exports.mem || typeof exports.renderBlock !== 'function') return null;

    const buf = exports.mem.buffer;
    if (buf.byteLength > CAVE_DRIP_WASM_MAX_PAGES * 65_536) return null;

    const stateF64 = new Float64Array(buf, 0, CAVE_DRIP_WASM_STATE_F64_LEN);
    const voiceKindI32 = new Int32Array(buf, 320, CAVE_DRIP_WASM_VOICES);
    const voiceAmpF32 = new Float32Array(buf, 352, CAVE_DRIP_WASM_VOICES);
    const voiceDecayF32 = new Float32Array(buf, 384, CAVE_DRIP_WASM_VOICES);
    const voicePanLF32 = new Float32Array(buf, 416, CAVE_DRIP_WASM_VOICES);
    const voicePanRF32 = new Float32Array(buf, 448, CAVE_DRIP_WASM_VOICES);
    const voicePhaseF64 = new Float64Array(buf, 480, CAVE_DRIP_WASM_VOICES);
    const voiceFreqF64 = new Float64Array(buf, 528, CAVE_DRIP_WASM_VOICES);
    const voiceSweepF64 = new Float64Array(buf, 576, CAVE_DRIP_WASM_VOICES);
    const stateI32 = new Int32Array(buf, 640, CAVE_DRIP_WASM_STATE_I32_LEN);
    const outL4096 = new Float32Array(buf, 1024, CAVE_DRIP_WASM_MAX_FRAMES);
    const outR4096 = new Float32Array(buf, 17408, CAVE_DRIP_WASM_MAX_FRAMES);
    const outL128 = new Float32Array(buf, 1024, 128);
    const outR128 = new Float32Array(buf, 17408, 128);

    return {
      wasmByteLength: bytes.byteLength,
      stateF64,
      stateI32,
      voiceKindI32,
      voiceAmpF32,
      voiceDecayF32,
      voicePanLF32,
      voicePanRF32,
      voicePhaseF64,
      voiceFreqF64,
      voiceSweepF64,
      outL128,
      outR128,
      outL4096,
      outR4096,
      renderBlock: exports.renderBlock,
      copyOutputs(left, right, offset, chunk) {
        if (chunk === 128) {
          left.set(outL128, offset);
          if (right) right.set(outR128, offset);
          return;
        }
        if (chunk === CAVE_DRIP_WASM_MAX_FRAMES) {
          left.set(outL4096, offset);
          if (right) right.set(outR4096, offset);
          return;
        }
        for (let k = 0; k < chunk; k++) {
          left[offset + k] = outL4096[k] ?? 0;
          if (right) right[offset + k] = outR4096[k] ?? 0;
        }
      },
    };
  } catch {
    return null;
  }
}

export function getCaveDripWasmKernel(): CaveDripWasmKernel | null {
  if (!wasmEnabled) return null;
  if (cachedKernel === undefined) {
    cachedKernel = initCaveDripWasmKernel();
  }
  return cachedKernel;
}

/** Returns true when the hand-written WAT/WASM cave-drip DSP kernel compiled and is active. */
export function isCaveDripWasmAvailable(): boolean {
  return getCaveDripWasmKernel() !== null;
}

/** Returns whether WASM acceleration is currently enabled for `CaveDripEngine`. */
export function isCaveDripWasmEnabled(): boolean {
  return wasmEnabled;
}

/** Enables or disables WASM acceleration (when false, `CaveDripEngine` uses its pure-TS path). */
export function setCaveDripWasmEnabled(enabled: boolean): void {
  wasmEnabled = Boolean(enabled);
}

/** Resets cached WASM module/kernel state (for fallback/error unit tests). */
export function resetCaveDripWasmForTests(): void {
  wasmEnabled = true;
  cachedModule = undefined;
  cachedKernel = undefined;
}

// Lazy synchronous WebAssembly DSP runtime for `packages/audio/src/excavation-bed/engine.ts`.
// Zero external imports, zero `atob`/`Buffer` dependency (`AudioWorkletGlobalScope` safe),
// static 1-page memory, and zero heap allocations in the hot `render` path.
import { decodeWasmBase64 } from '../../dsp-wasm/runtime.ts';
import { AUDIO_EXCAVATION_BED_KERNEL_WASM_B64 } from './bytes.ts';

export const EXCAVATION_BED_WASM_MAX_FRAMES = 4096;
export const EXCAVATION_BED_WASM_MAX_BYTES = 4096;
export const EXCAVATION_BED_WASM_MAX_PAGES = 1;
export const EXCAVATION_BED_STATE_F64_LEN = 60;
export const EXCAVATION_BED_STATE_I32_LEN = 4;
export const EXCAVATION_BED_VOICE_I32_LEN = 8;
export const EXCAVATION_BED_VOICE_F64_LEN = 56;

interface ExcavationBedWasmExports {
  readonly mem: WebAssembly.Memory;
  renderBlock(frames: number, flushEnd: number): void;
}

export interface ExcavationBedWasmKernel {
  readonly wasmByteLength: number;
  readonly stateF64: Float64Array;
  readonly stateI32: Int32Array;
  readonly voiceI32: Int32Array;
  readonly voiceF64: Float64Array;
  readonly outL128: Float32Array;
  readonly outR128: Float32Array;
  readonly outL4096: Float32Array;
  readonly outR4096: Float32Array;
  renderBlock(frames: number, flushEnd: number): void;
  copyOutputs(left: Float32Array, right: Float32Array, offset: number, chunk: number): void;
}

let wasmEnabled = true;
let cachedModule: WebAssembly.Module | null | undefined;
let cachedKernel: ExcavationBedWasmKernel | null | undefined;

/**
 * Pure-JS `atob`-free base64 decoder safe inside `AudioWorkletGlobalScope`, Web Workers, and Node.
 */
export function decodeExcavationBedWasmBase64(b64: string): Uint8Array<ArrayBuffer> {
  if (!b64 || (b64.replace(/=+$/, '').length & 3) === 1) {
    return new Uint8Array(new ArrayBuffer(0));
  }
  try {
    return decodeWasmBase64(b64);
  } catch {
    return new Uint8Array(new ArrayBuffer(0));
  }
}

export function getExcavationBedWasmBytes(): Uint8Array<ArrayBuffer> {
  return decodeExcavationBedWasmBase64(AUDIO_EXCAVATION_BED_KERNEL_WASM_B64);
}

export function getExcavationBedWasmModule(): WebAssembly.Module | null {
  if (
    typeof WebAssembly === 'undefined' ||
    typeof WebAssembly.Module !== 'function' ||
    typeof WebAssembly.Instance !== 'function'
  ) {
    return null;
  }
  if (cachedModule !== undefined) return cachedModule;
  try {
    const bytes = getExcavationBedWasmBytes();
    if (bytes.byteLength === 0 || bytes.byteLength > EXCAVATION_BED_WASM_MAX_BYTES) {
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

function initExcavationBedWasmKernel(): ExcavationBedWasmKernel | null {
  const mod = getExcavationBedWasmModule();
  if (!mod) return null;
  try {
    const bytes = getExcavationBedWasmBytes();
    const instance = new WebAssembly.Instance(mod);
    const exports = instance.exports as unknown as ExcavationBedWasmExports;
    if (!exports.mem || typeof exports.renderBlock !== 'function') return null;

    const buf = exports.mem.buffer;
    if (buf.byteLength > EXCAVATION_BED_WASM_MAX_PAGES * 65_536) return null;
    if (buf.byteLength < 17408 + EXCAVATION_BED_WASM_MAX_FRAMES * 4) return null;

    const stateF64 = new Float64Array(buf, 0, EXCAVATION_BED_STATE_F64_LEN);
    const stateI32 = new Int32Array(buf, 512, EXCAVATION_BED_STATE_I32_LEN);
    const voiceI32 = new Int32Array(buf, 544, EXCAVATION_BED_VOICE_I32_LEN);
    const voiceF64 = new Float64Array(buf, 576, EXCAVATION_BED_VOICE_F64_LEN);
    const outL4096 = new Float32Array(buf, 1024, EXCAVATION_BED_WASM_MAX_FRAMES);
    const outR4096 = new Float32Array(buf, 17408, EXCAVATION_BED_WASM_MAX_FRAMES);
    const outL128 = new Float32Array(buf, 1024, 128);
    const outR128 = new Float32Array(buf, 17408, 128);

    return {
      wasmByteLength: bytes.byteLength,
      stateF64,
      stateI32,
      voiceI32,
      voiceF64,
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
        if (chunk === EXCAVATION_BED_WASM_MAX_FRAMES) {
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

function getOrInitKernel(): ExcavationBedWasmKernel | null {
  if (
    typeof WebAssembly === 'undefined' ||
    typeof WebAssembly.Module !== 'function' ||
    typeof WebAssembly.Instance !== 'function'
  ) {
    return null;
  }
  if (cachedKernel === undefined) {
    cachedKernel = initExcavationBedWasmKernel();
  }
  return cachedKernel;
}

export function getExcavationBedWasmKernel(): ExcavationBedWasmKernel | null {
  if (!wasmEnabled) return null;
  return getOrInitKernel();
}

export function isExcavationBedWasmAvailable(): boolean {
  return getOrInitKernel() !== null;
}

export function isExcavationBedWasmEnabled(): boolean {
  return wasmEnabled;
}

export function setExcavationBedWasmEnabled(enabled: boolean): void {
  wasmEnabled = Boolean(enabled);
}

export function resetExcavationBedWasmForTests(): void {
  wasmEnabled = true;
  cachedModule = undefined;
  cachedKernel = undefined;
}

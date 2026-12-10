// Lazy synchronous WebAssembly DSP runtime for `packages/audio/src/obsidian-steppe/engine.ts`.
// Zero external imports, zero `atob`/`Buffer` dependency (`AudioWorkletGlobalScope` safe),
// static 1-page memory, and zero heap allocations in the hot `process` path.
import { AUDIO_OBSIDIAN_STEPPE_KERNEL_WASM_B64 } from './bytes.ts';

export const OBSIDIAN_STEPPE_WASM_MAX_FRAMES = 4096;
export const OBSIDIAN_STEPPE_WASM_MAX_BYTES = 4096;
export const OBSIDIAN_STEPPE_WASM_MAX_PAGES = 1;
export const OBSIDIAN_STEPPE_STATE_F64_LEN = 41;
export const OBSIDIAN_STEPPE_STATE_I32_LEN = 10;
export const OBSIDIAN_STEPPE_WASM_MAX_VOICES = 6;

const OBSIDIAN_STEPPE_MIN_MEM_BYTES = 33_792;

interface ObsidianSteppeWasmExports {
  readonly mem: WebAssembly.Memory;
  renderBlock(frames: number, flushEnd: number): void;
}

export interface ObsidianSteppeWasmKernel {
  readonly wasmByteLength: number;
  readonly stateF64: Float64Array;
  readonly stateI32: Int32Array;
  readonly vActive: Uint8Array;
  readonly vKind: Uint8Array;
  readonly vPhase: Float32Array;
  readonly vFreq: Float32Array;
  readonly vSweep: Float32Array;
  readonly vEnv: Float32Array;
  readonly vDecay: Float32Array;
  readonly vGainL: Float32Array;
  readonly vGainR: Float32Array;
  readonly vOvertoneRatio: Float32Array;
  readonly outL128: Float32Array;
  readonly outR128: Float32Array;
  readonly outL4096: Float32Array;
  readonly outR4096: Float32Array;
  renderBlock(frames: number, flushEnd: number): void;
  copyOutputs(left: Float32Array, right: Float32Array, offset: number, chunk: number): void;
}

let forceTsFallback = false;
let cachedModule: WebAssembly.Module | null | undefined;
let cachedKernel: ObsidianSteppeWasmKernel | null | undefined;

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
export function decodeObsidianSteppeWasmBase64(b64: string): Uint8Array<ArrayBuffer> {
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

export function getObsidianSteppeWasmBytes(): Uint8Array<ArrayBuffer> {
  return decodeObsidianSteppeWasmBase64(AUDIO_OBSIDIAN_STEPPE_KERNEL_WASM_B64);
}

export function getObsidianSteppeWasmModule(): WebAssembly.Module | null {
  if (forceTsFallback) return null;
  if (cachedModule !== undefined) return cachedModule;
  if (typeof WebAssembly === 'undefined' || typeof WebAssembly.Module !== 'function') {
    cachedModule = null;
    return null;
  }
  try {
    const bytes = getObsidianSteppeWasmBytes();
    if (bytes.byteLength === 0 || bytes.byteLength > OBSIDIAN_STEPPE_WASM_MAX_BYTES) {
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

function initObsidianSteppeWasmKernel(): ObsidianSteppeWasmKernel | null {
  const mod = getObsidianSteppeWasmModule();
  if (!mod) return null;
  try {
    const bytes = getObsidianSteppeWasmBytes();
    const instance = new WebAssembly.Instance(mod);
    const exports = instance.exports as unknown as ObsidianSteppeWasmExports;
    if (!exports.mem || typeof exports.renderBlock !== 'function') return null;

    const buf = exports.mem.buffer;
    if (
      buf.byteLength < OBSIDIAN_STEPPE_MIN_MEM_BYTES ||
      buf.byteLength > OBSIDIAN_STEPPE_WASM_MAX_PAGES * 65_536
    ) {
      return null;
    }

    const stateF64 = new Float64Array(buf, 0, OBSIDIAN_STEPPE_STATE_F64_LEN);
    const stateI32 = new Int32Array(buf, 512, OBSIDIAN_STEPPE_STATE_I32_LEN);
    const vActive = new Uint8Array(buf, 640, OBSIDIAN_STEPPE_WASM_MAX_VOICES);
    const vKind = new Uint8Array(buf, 648, OBSIDIAN_STEPPE_WASM_MAX_VOICES);
    const vPhase = new Float32Array(buf, 656, OBSIDIAN_STEPPE_WASM_MAX_VOICES);
    const vFreq = new Float32Array(buf, 680, OBSIDIAN_STEPPE_WASM_MAX_VOICES);
    const vSweep = new Float32Array(buf, 704, OBSIDIAN_STEPPE_WASM_MAX_VOICES);
    const vEnv = new Float32Array(buf, 728, OBSIDIAN_STEPPE_WASM_MAX_VOICES);
    const vDecay = new Float32Array(buf, 752, OBSIDIAN_STEPPE_WASM_MAX_VOICES);
    const vGainL = new Float32Array(buf, 776, OBSIDIAN_STEPPE_WASM_MAX_VOICES);
    const vGainR = new Float32Array(buf, 800, OBSIDIAN_STEPPE_WASM_MAX_VOICES);
    const vOvertoneRatio = new Float32Array(buf, 824, OBSIDIAN_STEPPE_WASM_MAX_VOICES);

    const outL4096 = new Float32Array(buf, 1024, OBSIDIAN_STEPPE_WASM_MAX_FRAMES);
    const outR4096 = new Float32Array(buf, 17408, OBSIDIAN_STEPPE_WASM_MAX_FRAMES);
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
      vOvertoneRatio,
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
        if (chunk === OBSIDIAN_STEPPE_WASM_MAX_FRAMES) {
          left.set(outL4096, offset);
          if (right !== left) right.set(outR4096, offset);
          return;
        }
        if (right !== left) {
          for (let k = 0; k < chunk; k++) {
            left[offset + k] = outL4096[k] ?? 0;
            right[offset + k] = outR4096[k] ?? 0;
          }
        } else {
          for (let k = 0; k < chunk; k++) {
            left[offset + k] = outL4096[k] ?? 0;
          }
        }
      },
    };
  } catch {
    return null;
  }
}

export function getObsidianSteppeWasmKernel(): ObsidianSteppeWasmKernel | null {
  if (forceTsFallback) return null;
  if (cachedKernel === undefined) {
    cachedKernel = initObsidianSteppeWasmKernel();
  }
  return cachedKernel;
}

export function isObsidianSteppeWasmActive(): boolean {
  return getObsidianSteppeWasmKernel() !== null;
}

export function isObsidianSteppeWasmEnabled(): boolean {
  return !forceTsFallback;
}

export function setObsidianSteppeWasmEnabled(enabled: boolean): void {
  forceTsFallback = !enabled;
}

export function resetObsidianSteppeWasmForTests(): void {
  forceTsFallback = false;
  cachedModule = undefined;
  cachedKernel = undefined;
}

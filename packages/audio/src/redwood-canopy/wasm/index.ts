// Lazy synchronous WebAssembly DSP runtime for `packages/audio/src/redwood-canopy/engine.ts`.
// Zero external imports, zero `atob`/`Buffer` dependency (`AudioWorkletGlobalScope`-safe),
// static 1-page (65,536 B) memory, and zero heap allocations in the hot `process` path.
import {
  AUDIO_REDWOOD_CANOPY_KERNEL_WASM_B64,
  AUDIO_REDWOOD_CANOPY_KERNEL_WASM_BYTES,
} from './bytes.ts';

export const REDWOOD_CANOPY_WASM_MAX_FRAMES = 4096;
export const REDWOOD_CANOPY_WASM_MAX_BYTES = 4096;
export const REDWOOD_CANOPY_WASM_PAGE_BYTES = 65_536;
export const REDWOOD_CANOPY_STATE_F64_LEN = 42;
export const REDWOOD_CANOPY_STATE_I32_LEN = 9;
export const REDWOOD_CANOPY_VOICE_COUNT = 6;
export const REDWOOD_CANOPY_WASM_BYTE_LENGTH = AUDIO_REDWOOD_CANOPY_KERNEL_WASM_BYTES;

interface RedwoodCanopyWasmExports {
  readonly mem: WebAssembly.Memory;
  renderBlock(frames: number, flushEnd: number): void;
}

export interface RedwoodCanopyWasmKernel {
  readonly wasmByteLength: number;
  readonly mem: WebAssembly.Memory;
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
let cachedKernel: RedwoodCanopyWasmKernel | null | undefined;

const B64_LUT = new Int16Array(128).fill(-1);
{
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < alphabet.length; i++) {
    B64_LUT[alphabet.charCodeAt(i)] = i;
  }
}

/**
 * Pure-JS `atob`/`Buffer`-free base64 decoder safe inside `AudioWorkletGlobalScope`,
 * Web Workers, browsers, and Node.
 */
export function decodeRedwoodCanopyWasmBase64(b64: string): Uint8Array<ArrayBuffer> {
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

export function getRedwoodCanopyWasmBytes(): Uint8Array<ArrayBuffer> {
  return decodeRedwoodCanopyWasmBase64(AUDIO_REDWOOD_CANOPY_KERNEL_WASM_B64);
}

function ensureRedwoodCanopyWasmModule(): WebAssembly.Module | null {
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
    const bytes = getRedwoodCanopyWasmBytes();
    if (bytes.byteLength === 0 || bytes.byteLength > REDWOOD_CANOPY_WASM_MAX_BYTES) {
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

function initRedwoodCanopyWasmKernel(): RedwoodCanopyWasmKernel | null {
  const mod = ensureRedwoodCanopyWasmModule();
  if (!mod) return null;
  try {
    const bytes = getRedwoodCanopyWasmBytes();
    const instance = new WebAssembly.Instance(mod);
    const exports = instance.exports as unknown as Partial<RedwoodCanopyWasmExports>;
    if (!exports.mem || typeof exports.renderBlock !== 'function') return null;

    const buf = exports.mem.buffer;
    if (buf.byteLength !== REDWOOD_CANOPY_WASM_PAGE_BYTES) return null;

    const stateF64 = new Float64Array(buf, 0, REDWOOD_CANOPY_STATE_F64_LEN);
    const stateI32 = new Int32Array(buf, 512, REDWOOD_CANOPY_STATE_I32_LEN);
    const vActive = new Int32Array(buf, 640, REDWOOD_CANOPY_VOICE_COUNT);
    const vKind = new Int32Array(buf, 664, REDWOOD_CANOPY_VOICE_COUNT);
    const vPhase = new Float32Array(buf, 688, REDWOOD_CANOPY_VOICE_COUNT);
    const vFreq = new Float32Array(buf, 712, REDWOOD_CANOPY_VOICE_COUNT);
    const vSweep = new Float32Array(buf, 736, REDWOOD_CANOPY_VOICE_COUNT);
    const vEnv = new Float32Array(buf, 760, REDWOOD_CANOPY_VOICE_COUNT);
    const vDecay = new Float32Array(buf, 784, REDWOOD_CANOPY_VOICE_COUNT);
    const vGainL = new Float32Array(buf, 808, REDWOOD_CANOPY_VOICE_COUNT);
    const vGainR = new Float32Array(buf, 832, REDWOOD_CANOPY_VOICE_COUNT);
    const vModPhase = new Float32Array(buf, 856, REDWOOD_CANOPY_VOICE_COUNT);
    const vModRate = new Float32Array(buf, 880, REDWOOD_CANOPY_VOICE_COUNT);
    const outL4096 = new Float32Array(buf, 1024, REDWOOD_CANOPY_WASM_MAX_FRAMES);
    const outR4096 = new Float32Array(buf, 17408, REDWOOD_CANOPY_WASM_MAX_FRAMES);
    const outL128 = new Float32Array(buf, 1024, 128);
    const outR128 = new Float32Array(buf, 17408, 128);

    return {
      wasmByteLength: bytes.byteLength,
      mem: exports.mem,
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
        const sameBuf = right === left;
        if (chunk === 128) {
          left.set(outL128, offset);
          if (!sameBuf) right.set(outR128, offset);
          return;
        }
        if (chunk === REDWOOD_CANOPY_WASM_MAX_FRAMES) {
          left.set(outL4096, offset);
          if (!sameBuf) right.set(outR4096, offset);
          return;
        }
        for (let k = 0; k < chunk; k++) {
          left[offset + k] = outL4096[k] ?? 0;
          if (!sameBuf) right[offset + k] = outR4096[k] ?? 0;
        }
      },
    };
  } catch {
    return null;
  }
}

function ensureRedwoodCanopyWasmKernel(): RedwoodCanopyWasmKernel | null {
  if (cachedKernel === undefined) {
    cachedKernel = initRedwoodCanopyWasmKernel();
  }
  return cachedKernel;
}

/** Returns the active WASM DSP kernel when enabled and compiled, or `null` for pure-TS fallback. */
export function getRedwoodCanopyWasmKernel(): RedwoodCanopyWasmKernel | null {
  if (!wasmEnabled) return null;
  return ensureRedwoodCanopyWasmKernel();
}

/** Returns true when the zero-import redwood-canopy WASM kernel compiled cleanly and is ready. */
export function isRedwoodCanopyWasmAvailable(): boolean {
  return ensureRedwoodCanopyWasmKernel() !== null;
}

/** Enables or disables WASM DSP acceleration for `RedwoodCanopyEngine` (disabling forces pure-TS). */
export function setRedwoodCanopyWasmEnabled(enabled: boolean): void {
  wasmEnabled = Boolean(enabled);
}

/** Returns whether WASM DSP acceleration is currently enabled for `RedwoodCanopyEngine`. */
export function isRedwoodCanopyWasmEnabled(): boolean {
  return wasmEnabled;
}

/** Internal test helper to clear cached compilation state when testing fallback error paths. */
export function resetRedwoodCanopyWasmForTests(): void {
  wasmEnabled = true;
  cachedModule = undefined;
  cachedKernel = undefined;
}

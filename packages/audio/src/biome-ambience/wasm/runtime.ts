// Synchronous WebAssembly runtime & pure-TS backing fallback for `BiomeAmbienceEngine` DSP
// (`packages/audio/src/biome-ambience/wasm/runtime.ts`, Refs #736, #2219).
//
// `biome-ambience-kernel.wasm` is <= 4,096 B with zero imports so `new WebAssembly.Module`
// compiles synchronously without fetches or Node/DOM globals (safe in AudioWorkletGlobalScope).
// Environments that disallow runtime Wasm compilation fall back cleanly to TypeScript.
import { BIOME_AMBIENCE_KERNEL_WASM_B64 } from './bytes.ts';

export const BIOME_AMBIENCE_WASM_MAX_BYTES = 4096;
export const BIOME_AMBIENCE_KERNEL_MAX_BLOCK = 4096;
export const BIOME_AMBIENCE_BACKING_BYTES = 1024;
export const BIOME_AMBIENCE_OUT_L_OFFSET = 2048;
export const BIOME_AMBIENCE_OUT_R_OFFSET = 18432;

// scalI32 / rngU32 indices (byte offset 0..63)
export const I32_RNG = 0;
export const I32_MONO = 1;
export const I32_REDUCED_MOTION = 2;
export const I32_ANY_CHIRP_ACTIVE = 3;
export const I32_CHIRP0_ACTIVE = 4;
export const I32_CHIRP0_LEFT = 5;
export const I32_CHIRP0_TOTAL = 6;
export const I32_CHIRP1_ACTIVE = 7;
export const I32_CHIRP1_LEFT = 8;
export const I32_CHIRP1_TOTAL = 9;

// scalF64 indices (byte offset 64..575)
export const F64_SAMPLE_RATE = 0;
export const F64_INV_SR = 1;
export const F64_COASTAL_ENV = 2;
export const F64_CANOPY_ENV = 3;
export const F64_ALPINE_ENV = 4;
export const F64_AVIAN_ENV = 5;
export const F64_CRICKET_ENV = 6;
export const F64_AXIAL_ENV = 7;
export const F64_OUT_SCALE = 8;
export const F64_SURF_LP_L1 = 9;
export const F64_SURF_LP_L2 = 10;
export const F64_SURF_LP_R1 = 11;
export const F64_SURF_LP_R2 = 12;
export const F64_SURF_PHASE_L = 13;
export const F64_SURF_PHASE_R = 14;
export const F64_CANOPY_LOW_L = 15;
export const F64_CANOPY_BAND_L = 16;
export const F64_CANOPY_LOW_R = 17;
export const F64_CANOPY_BAND_R = 18;
export const F64_ALPINE_LOW_L = 19;
export const F64_ALPINE_BAND_L = 20;
export const F64_ALPINE_LOW_R = 21;
export const F64_ALPINE_BAND_R = 22;
export const F64_CRICKET_PHASE_A = 23;
export const F64_CRICKET_PHASE_B = 24;
export const F64_CRICKET_MOD_PHASE = 25;
export const F64_AXIAL_PHASE_1 = 26;
export const F64_AXIAL_PHASE_2 = 27;
export const F64_AXIAL_PHASE_3 = 28;
export const F64_BLOCK_PEAK = 29;

// Chirp slot float bases (stride 5: phase, incStart, incEnd, ampL, ampR)
export const F64_CHIRP0_BASE = 30;
export const F64_CHIRP1_BASE = 35;

// Block targets & coeffs
export const F64_T_COASTAL = 40;
export const F64_T_CANOPY = 41;
export const F64_T_ALPINE = 42;
export const F64_T_AVIAN = 43;
export const F64_T_CRICKET = 44;
export const F64_T_AXIAL = 45;
export const F64_T_OUT_SCALE = 46;
export const F64_RAMP_ALPHA = 47;
export const F64_SURF_LP_COEFF = 48;
export const F64_SURF_LFO_INC_L = 49;
export const F64_SURF_LFO_INC_R = 50;
export const F64_CANOPY_F = 51;
export const F64_ALPINE_F = 52;
export const F64_CRICKET_INC_A = 53;
export const F64_CRICKET_INC_B = 54;
export const F64_CRICKET_MOD_INC = 55;
export const F64_AXIAL_INC_1 = 56;
export const F64_AXIAL_INC_2 = 57;
export const F64_AXIAL_INC_3 = 58;
export const F64_CHIRP_PROB = 59;

interface BiomeAmbienceKernelExports {
  readonly mem: WebAssembly.Memory;
  renderBlock(count: number, resetPeak: number, finalize: number): void;
}

export interface BiomeAmbienceKernelViews {
  readonly mem: ArrayBuffer;
  readonly byteLength: number;
  readonly usesWasm: boolean;
  readonly renderBlock: ((count: number, resetPeak: number, finalize: number) => void) | null;
  readonly scalI32: Int32Array;
  readonly rngU32: Uint32Array;
  readonly scalF64: Float64Array;
  readonly outL128: Float32Array | null;
  readonly outR128: Float32Array | null;
  readonly outL4096: Float32Array | null;
  readonly outR4096: Float32Array | null;
}

interface CompiledBiomeAmbienceKernel {
  readonly module: WebAssembly.Module;
  readonly byteLength: number;
}

const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_LUT = (() => {
  const lut = new Int16Array(128).fill(-1);
  for (let i = 0; i < B64_ALPHABET.length; i++) {
    lut[B64_ALPHABET.charCodeAt(i)] = i;
  }
  return lut;
})();

/** Pure-JS base64 decoder safe in AudioWorkletGlobalScope (zero `atob`/`Buffer` dependency). */
export function decodeBiomeAmbienceBase64(b64: string): Uint8Array<ArrayBuffer> {
  if (typeof b64 !== 'string' || b64.length === 0 || (b64.length & 3) !== 0) {
    return new Uint8Array(new ArrayBuffer(0));
  }
  let pad = 0;
  if (b64.endsWith('==')) pad = 2;
  else if (b64.endsWith('=')) pad = 1;
  const outLen = ((b64.length * 3) >> 2) - pad;
  if (outLen <= 0) return new Uint8Array(new ArrayBuffer(0));
  const out = new Uint8Array(new ArrayBuffer(outLen));
  let o = 0;
  for (let i = 0; i < b64.length; i += 4) {
    const c0 = b64.charCodeAt(i);
    const c1 = b64.charCodeAt(i + 1);
    const c2 = b64.charCodeAt(i + 2);
    const c3 = b64.charCodeAt(i + 3);
    const a = c0 < 128 ? (B64_LUT[c0] ?? -1) : -1;
    const b = c1 < 128 ? (B64_LUT[c1] ?? -1) : -1;
    const isPad2 = c2 === 61 && i + 4 === b64.length && pad === 2;
    const isPad3 = c3 === 61 && i + 4 === b64.length && pad >= 1;
    const c = isPad2 ? 0 : c2 < 128 ? (B64_LUT[c2] ?? -1) : -1;
    const d = isPad3 ? 0 : c3 < 128 ? (B64_LUT[c3] ?? -1) : -1;
    if (a < 0 || b < 0 || c < 0 || d < 0) {
      return new Uint8Array(new ArrayBuffer(0));
    }
    const n = (a << 18) | (b << 12) | (c << 6) | d;
    if (o < outLen) out[o++] = (n >>> 16) & 0xff;
    if (o < outLen) out[o++] = (n >>> 8) & 0xff;
    if (o < outLen) out[o++] = n & 0xff;
  }
  return out;
}

let cachedModule: CompiledBiomeAmbienceKernel | null | undefined;
let forceTsFallback = false;

export function setForceBiomeAmbienceTsFallback(disabled: boolean): void {
  forceTsFallback = Boolean(disabled);
}

export function resetBiomeAmbienceWasmCacheForTest(): void {
  cachedModule = undefined;
}

function getCompiledBiomeAmbienceModule(): CompiledBiomeAmbienceKernel | null {
  if (
    typeof WebAssembly !== 'object' ||
    typeof WebAssembly.Module !== 'function' ||
    typeof WebAssembly.Instance !== 'function'
  ) {
    return null;
  }
  if (cachedModule !== undefined) return cachedModule;
  try {
    const bytes = decodeBiomeAmbienceBase64(BIOME_AMBIENCE_KERNEL_WASM_B64);
    if (bytes.byteLength === 0 || bytes.byteLength > BIOME_AMBIENCE_WASM_MAX_BYTES) {
      cachedModule = null;
      return null;
    }
    const module = new WebAssembly.Module(bytes);
    cachedModule = { module, byteLength: bytes.byteLength };
    return cachedModule;
  } catch {
    cachedModule = null;
    return null;
  }
}

export function isBiomeAmbienceWasmAvailable(): boolean {
  return !forceTsFallback && getCompiledBiomeAmbienceModule() !== null;
}

export function isBiomeAmbienceTsFallbackForced(): boolean {
  return forceTsFallback;
}

function bindViews(
  mem: ArrayBuffer,
  byteLength: number,
  renderBlock: ((count: number, resetPeak: number, finalize: number) => void) | null,
): BiomeAmbienceKernelViews {
  const hasOutputs =
    renderBlock !== null &&
    mem.byteLength >= BIOME_AMBIENCE_OUT_R_OFFSET + BIOME_AMBIENCE_KERNEL_MAX_BLOCK * 4;
  return {
    mem,
    byteLength,
    usesWasm: hasOutputs,
    renderBlock: hasOutputs ? renderBlock : null,
    scalI32: new Int32Array(mem, 0, 16),
    rngU32: new Uint32Array(mem, 0, 16),
    scalF64: new Float64Array(mem, 64, 64),
    outL128: hasOutputs ? new Float32Array(mem, BIOME_AMBIENCE_OUT_L_OFFSET, 128) : null,
    outR128: hasOutputs ? new Float32Array(mem, BIOME_AMBIENCE_OUT_R_OFFSET, 128) : null,
    outL4096: hasOutputs
      ? new Float32Array(mem, BIOME_AMBIENCE_OUT_L_OFFSET, BIOME_AMBIENCE_KERNEL_MAX_BLOCK)
      : null,
    outR4096: hasOutputs
      ? new Float32Array(mem, BIOME_AMBIENCE_OUT_R_OFFSET, BIOME_AMBIENCE_KERNEL_MAX_BLOCK)
      : null,
  };
}

/** Instantiates a fresh per-engine 1-page Wasm kernel, or a 1,024 B ArrayBuffer pure-TS fallback. */
export function createBiomeAmbienceKernel(): BiomeAmbienceKernelViews {
  if (!forceTsFallback) {
    const compiled = getCompiledBiomeAmbienceModule();
    if (compiled) {
      try {
        const inst = new WebAssembly.Instance(compiled.module);
        const exports = inst.exports as unknown as BiomeAmbienceKernelExports;
        if (
          exports.mem instanceof WebAssembly.Memory &&
          typeof exports.renderBlock === 'function'
        ) {
          return bindViews(exports.mem.buffer, compiled.byteLength, exports.renderBlock);
        }
      } catch {
        // Fall back to pure-TS backing store cleanly.
      }
    }
  }
  return bindViews(new ArrayBuffer(BIOME_AMBIENCE_BACKING_BYTES), 0, null);
}

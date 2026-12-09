// Zero-dependency linear-memory WASM runtime & view builder for `DesertCanyonEngine`.
// AudioWorklet-safe: decodes base64 via pure-JS lookup table without browser or Node helpers
// and degrades cleanly to pure-TS typed-array fallback when `WebAssembly` is unavailable.
import { DESERT_CANYON_MAX_CRACKLES } from '../types.ts';
import { DESERT_CANYON_KERNEL_WASM_B64 } from './bytes.ts';

export const DESERT_CANYON_WASM_MAX_BLOCK = 4_096;
const DESERT_CANYON_BACKING_BYTES = 512;

export const I32_CRK_COOLDOWN = 0;
export const I32_CRK_COUNT = 1;
export const I32_RNG_STATE = 2;
export const I32_REDUCED = 3;
export const I32_MONO = 4;

export const F64_SR = 0;
export const F64_INV_SR = 1;
export const F64_ALPHA = 2;
export const F64_ENV_DUNE = 3;
export const F64_ENV_WHISTLE = 4;
export const F64_ENV_CRACKLE = 5;
export const F64_ENV_SALTATION = 6;
export const F64_ENV_GAIN = 7;
export const F64_ENV_WIND = 8;
export const F64_DUNE_PHASE_A = 9;
export const F64_DUNE_PHASE_B = 10;
export const F64_DUNE_LFO_PHASE = 11;
export const F64_DUNE_LP_L = 12;
export const F64_DUNE_LP_R = 13;
export const F64_SLOT_LOW_L = 14;
export const F64_SLOT_BAND_L = 15;
export const F64_SLOT_LOW_R = 16;
export const F64_SLOT_BAND_R = 17;
export const F64_SLOT_LFO_L = 18;
export const F64_SLOT_LFO_R = 19;
export const F64_SALT_PREV_L = 20;
export const F64_SALT_PREV_R = 21;
export const F64_SALT_LP_L = 22;
export const F64_SALT_LP_R = 23;
export const F64_SALT_GRAIN_PHASE = 24;
export const F64_PEAK_ABS = 25;
export const F64_TGT_DUNE = 26;
export const F64_TGT_WHISTLE = 27;
export const F64_TGT_CRACKLE = 28;
export const F64_TGT_SALTATION = 29;
export const F64_TGT_GAIN = 30;
export const F64_TGT_WIND = 31;

const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_LOOKUP = new Int16Array(128).fill(-1);
for (let i = 0; i < B64_ALPHABET.length; i++) {
  B64_LOOKUP[B64_ALPHABET.charCodeAt(i)] = i;
}

export function decodeDesertCanyonKernelBytes(
  b64 = DESERT_CANYON_KERNEL_WASM_B64,
): Uint8Array<ArrayBuffer> {
  let len = b64.length;
  while (len > 0 && b64.charCodeAt(len - 1) === 61) len--;
  if (len === 0 || (len & 3) === 1) return new Uint8Array(0);
  const outLen = (len * 3) >> 2;
  const out = new Uint8Array(outLen);
  let i = 0;
  let j = 0;
  while (i + 3 < len) {
    const c0 = b64.charCodeAt(i++);
    const c1 = b64.charCodeAt(i++);
    const c2 = b64.charCodeAt(i++);
    const c3 = b64.charCodeAt(i++);
    const v0 = c0 < 128 ? (B64_LOOKUP[c0] ?? -1) : -1;
    const v1 = c1 < 128 ? (B64_LOOKUP[c1] ?? -1) : -1;
    const v2 = c2 < 128 ? (B64_LOOKUP[c2] ?? -1) : -1;
    const v3 = c3 < 128 ? (B64_LOOKUP[c3] ?? -1) : -1;
    if (v0 < 0 || v1 < 0 || v2 < 0 || v3 < 0) return new Uint8Array(0);
    const n = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3;
    out[j++] = (n >> 16) & 255;
    out[j++] = (n >> 8) & 255;
    out[j++] = n & 255;
  }
  const rem = len - i;
  if (rem === 2) {
    const c0 = b64.charCodeAt(i++);
    const c1 = b64.charCodeAt(i);
    const v0 = c0 < 128 ? (B64_LOOKUP[c0] ?? -1) : -1;
    const v1 = c1 < 128 ? (B64_LOOKUP[c1] ?? -1) : -1;
    if (v0 < 0 || v1 < 0) return new Uint8Array(0);
    out[j] = ((v0 << 2) | (v1 >> 4)) & 255;
  } else if (rem === 3) {
    const c0 = b64.charCodeAt(i++);
    const c1 = b64.charCodeAt(i++);
    const c2 = b64.charCodeAt(i);
    const v0 = c0 < 128 ? (B64_LOOKUP[c0] ?? -1) : -1;
    const v1 = c1 < 128 ? (B64_LOOKUP[c1] ?? -1) : -1;
    const v2 = c2 < 128 ? (B64_LOOKUP[c2] ?? -1) : -1;
    if (v0 < 0 || v1 < 0 || v2 < 0) return new Uint8Array(0);
    const n = (v0 << 10) | (v1 << 4) | (v2 >> 2);
    out[j++] = (n >> 8) & 255;
    out[j] = n & 255;
  }
  return out;
}

export interface DesertCanyonWasmViews {
  readonly hasWasm: boolean;
  readonly renderBlock: ((n: number) => void) | null;
  readonly scalI32: Int32Array;
  readonly rngU32: Uint32Array;
  readonly scalF64: Float64Array;
  readonly crkActive: Int32Array;
  readonly crkPhase: Float32Array;
  readonly crkPhaseInc: Float32Array;
  readonly crkAmp: Float32Array;
  readonly crkDecay: Float32Array;
  readonly crkPanL: Float32Array;
  readonly crkPanR: Float32Array;
  readonly outL: Float32Array | null;
  readonly outR: Float32Array | null;
  readonly outL128: Float32Array | null;
  readonly outR128: Float32Array | null;
}

let cachedModule: WebAssembly.Module | null | undefined;
let forcedTsFallback = false;

export function setForceDesertCanyonTsFallback(forced: boolean): void {
  forcedTsFallback = forced;
}

export function isDesertCanyonTsFallbackForced(): boolean {
  return forcedTsFallback;
}

export function resetDesertCanyonWasmModuleCache(): void {
  cachedModule = undefined;
}

function getCompiledModule(): WebAssembly.Module | null {
  if (cachedModule !== undefined) return cachedModule;
  try {
    if (typeof WebAssembly === 'undefined' || typeof WebAssembly.Module !== 'function') {
      cachedModule = null;
      return null;
    }
    const bytes = decodeDesertCanyonKernelBytes();
    if (bytes.byteLength === 0) {
      cachedModule = null;
      return null;
    }
    cachedModule = new WebAssembly.Module(bytes);
    return cachedModule;
  } catch {
    cachedModule = null;
    return null;
  }
}

function bindViews(
  buffer: ArrayBuffer,
  renderBlock: ((n: number) => void) | null,
  hasOutputs: boolean,
): DesertCanyonWasmViews {
  return {
    hasWasm: renderBlock !== null,
    renderBlock,
    scalI32: new Int32Array(buffer, 0, 16),
    rngU32: new Uint32Array(buffer, I32_RNG_STATE * 4, 1),
    scalF64: new Float64Array(buffer, 64, 32),
    crkActive: new Int32Array(buffer, 320, DESERT_CANYON_MAX_CRACKLES),
    crkPhase: new Float32Array(buffer, 344, DESERT_CANYON_MAX_CRACKLES),
    crkPhaseInc: new Float32Array(buffer, 368, DESERT_CANYON_MAX_CRACKLES),
    crkAmp: new Float32Array(buffer, 392, DESERT_CANYON_MAX_CRACKLES),
    crkDecay: new Float32Array(buffer, 416, DESERT_CANYON_MAX_CRACKLES),
    crkPanL: new Float32Array(buffer, 440, DESERT_CANYON_MAX_CRACKLES),
    crkPanR: new Float32Array(buffer, 464, DESERT_CANYON_MAX_CRACKLES),
    outL: hasOutputs ? new Float32Array(buffer, 1024, DESERT_CANYON_WASM_MAX_BLOCK) : null,
    outR: hasOutputs ? new Float32Array(buffer, 17_408, DESERT_CANYON_WASM_MAX_BLOCK) : null,
    outL128: hasOutputs ? new Float32Array(buffer, 1024, 128) : null,
    outR128: hasOutputs ? new Float32Array(buffer, 17_408, 128) : null,
  };
}

export function createDesertCanyonWasmViews(): DesertCanyonWasmViews {
  const mod = getCompiledModule();
  if (mod !== null) {
    try {
      const instance = new WebAssembly.Instance(mod, {});
      const mem = instance.exports.mem;
      const renderBlock = instance.exports.renderBlock;
      if (
        mem instanceof WebAssembly.Memory &&
        typeof renderBlock === 'function' &&
        mem.buffer.byteLength >= 33_792
      ) {
        return bindViews(mem.buffer, renderBlock as (n: number) => void, true);
      }
    } catch {
      // Fall through to pure-TS typed-array backing buffer.
    }
  }
  return bindViews(new ArrayBuffer(DESERT_CANYON_BACKING_BYTES), null, false);
}

export function copyDesertCanyonOutputs(
  v: DesertCanyonWasmViews,
  outL: Float32Array,
  outR: Float32Array,
  offset: number,
  chunk: number,
): void {
  const srcL = v.outL;
  const srcR = v.outR;
  if (srcL === null || srcR === null) return;
  if (chunk === 128 && offset === 0 && v.outL128 !== null && v.outR128 !== null) {
    outL.set(v.outL128);
    outR.set(v.outR128);
    return;
  }
  if (chunk === DESERT_CANYON_WASM_MAX_BLOCK) {
    outL.set(srcL, offset);
    outR.set(srcR, offset);
    return;
  }
  for (let i = 0; i < chunk; i++) {
    outL[offset + i] = srcL[i] ?? 0;
    outR[offset + i] = srcR[i] ?? 0;
  }
}

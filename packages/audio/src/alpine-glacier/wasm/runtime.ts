// Zero-import synchronous WebAssembly DSP runtime & pure-TS backing fallback for
// `AlpineGlacierEngine` (`packages/audio/src/alpine-glacier/engine.ts`).
//
// `alpine-glacier-kernel.wasm` is <= 4,096 bytes with static 1-page memory and zero imports so
// `new WebAssembly.Module` compiles synchronously inside AudioWorkletGlobalScope, Web Workers,
// browsers, and Node without `atob`, `Buffer`, or network fetches. Environments that disallow
// runtime Wasm compilation (e.g. Cloudflare `workerd`) fall back cleanly to pure TypeScript.
import { ALPINE_GLACIER_MAX_RIVULETS } from '../types.ts';
import { ALPINE_GLACIER_KERNEL_WASM_B64 } from './bytes.ts';

export const ALPINE_GLACIER_WASM_MAX_FRAMES = 4096;
export const ALPINE_GLACIER_WASM_MAX_BYTES = 4096;
export const ALPINE_GLACIER_BACKING_BYTES = 512;

// `scalI32` (and `rngU32` at slot 0) indices at byte 0.
export const I32_RNG = 0;
export const I32_CALVING_COUNT = 1;
export const I32_STRAIN_COUNTDOWN = 2;
export const I32_CALVE_COUNTDOWN = 3;
export const I32_RIV_COUNTDOWN = 4;
export const I32_REDUCED = 5;
export const I32_MONO = 6;

// `scalF64` indices at byte 64.
export const F64_SAMPLE_RATE = 0;
export const F64_INV_SR = 1;
export const F64_SMOOTH_ALPHA = 2;
export const F64_SPIN_HP_ALPHA = 3;
export const F64_SPIN_BP_F = 4;
export const F64_CALVE_LP_ALPHA = 5;
export const F64_CRACK_DECAY = 6;
export const F64_RUMBLE_DECAY = 7;
export const F64_STRAIN_DECAY = 8;

export const F64_TGT_CREAK = 10;
export const F64_TGT_CALVE = 11;
export const F64_TGT_SPIN = 12;
export const F64_TGT_MELT = 13;
export const F64_TGT_GAIN = 14;

export const F64_CREAK_ENV = 15;
export const F64_SPIN_ENV = 16;
export const F64_MELT_ENV = 17;
export const F64_GAIN_ENV = 18;
export const F64_CREAK_PHASE_L = 19;
export const F64_CREAK_PHASE_R = 20;
export const F64_GROAN_LFO_PHASE = 21;
export const F64_STRAIN_ENV = 22;
export const F64_STRAIN_FREQ = 23;
export const F64_STRAIN_PHASE = 24;
export const F64_CALVE_CRACK_ENV = 25;
export const F64_CALVE_RUMBLE_ENV = 26;
export const F64_CALVE_PAN_L = 27;
export const F64_CALVE_PAN_R = 28;
export const F64_CALVE_LP1 = 29;
export const F64_CALVE_LP2 = 30;
export const F64_PREV_NOISE_L = 31;
export const F64_PREV_NOISE_R = 32;
export const F64_SPIN_LP_L = 33;
export const F64_SPIN_BP_L = 34;
export const F64_SPIN_LP_R = 35;
export const F64_SPIN_BP_R = 36;
export const F64_GUST_PHASE_L = 37;
export const F64_GUST_PHASE_R = 38;
export const F64_PEAK_ABS = 39;

interface AlpineGlacierWasmExports {
  readonly mem: WebAssembly.Memory;
  renderBlock(count: number): void;
}

export interface AlpineGlacierKernelViews {
  readonly mem: ArrayBuffer;
  readonly wasmByteLength: number;
  readonly renderBlock: ((count: number) => void) | null;
  readonly scalI32: Int32Array;
  readonly rngU32: Uint32Array;
  readonly scalF64: Float64Array;
  readonly rivActive: Uint8Array;
  readonly rivPhase: Float32Array;
  readonly rivFreq: Float32Array;
  readonly rivEnv: Float32Array;
  readonly rivDecay: Float32Array;
  readonly rivPanL: Float32Array;
  readonly rivPanR: Float32Array;
  copyOutputs(outL: Float32Array, outR: Float32Array, offset: number, chunk: number): void;
}

interface CompiledAlpineGlacierKernel {
  readonly module: WebAssembly.Module;
  readonly byteLength: number;
}

const B64_LOOKUP = new Int16Array(128).fill(-1);
{
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < alphabet.length; i++) {
    B64_LOOKUP[alphabet.charCodeAt(i)] = i;
  }
}

let forceTsFallback = false;
let cachedModule: CompiledAlpineGlacierKernel | null | undefined;

/**
 * Pure-JS `atob`-free base64 decoder safe inside `AudioWorkletGlobalScope`, Web Workers, and Node.
 */
export function decodeAlpineGlacierWasmBase64(b64: string): Uint8Array<ArrayBuffer> {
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
    const a = c0 < 128 ? (B64_LOOKUP[c0] ?? -1) : -1;
    const b = c1 < 128 ? (B64_LOOKUP[c1] ?? -1) : -1;
    const c2 = i + 2 < cleanLen ? b64.charCodeAt(i + 2) : 65;
    const c3 = i + 3 < cleanLen ? b64.charCodeAt(i + 3) : 65;
    const c = i + 2 < cleanLen ? (c2 < 128 ? (B64_LOOKUP[c2] ?? -1) : -1) : 0;
    const d = i + 3 < cleanLen ? (c3 < 128 ? (B64_LOOKUP[c3] ?? -1) : -1) : 0;
    if (a < 0 || b < 0 || c < 0 || d < 0) return new Uint8Array(new ArrayBuffer(0));
    out[p++] = (a << 2) | (b >> 4);
    if (i + 2 < cleanLen) out[p++] = ((b & 15) << 4) | (c >> 2);
    if (i + 3 < cleanLen) out[p++] = ((c & 3) << 6) | d;
  }
  return out;
}

function getCompiledAlpineGlacierModule(): CompiledAlpineGlacierKernel | null {
  if (
    typeof WebAssembly !== 'object' ||
    typeof WebAssembly.Module !== 'function' ||
    typeof WebAssembly.Instance !== 'function'
  ) {
    return null;
  }
  if (cachedModule !== undefined) return cachedModule;
  try {
    const bytes = decodeAlpineGlacierWasmBase64(ALPINE_GLACIER_KERNEL_WASM_B64);
    if (bytes.byteLength === 0 || bytes.byteLength > ALPINE_GLACIER_WASM_MAX_BYTES) {
      cachedModule = null;
      return null;
    }
    const module = new WebAssembly.Module(bytes);
    if (WebAssembly.Module.imports(module).length !== 0) {
      cachedModule = null;
      return null;
    }
    cachedModule = { module, byteLength: bytes.byteLength };
    return cachedModule;
  } catch {
    cachedModule = null;
    return null;
  }
}

export function isAlpineGlacierWasmActive(): boolean {
  return !forceTsFallback && getCompiledAlpineGlacierModule() !== null;
}

export function isAlpineGlacierTsFallbackForced(): boolean {
  return forceTsFallback;
}

export function setForceAlpineGlacierTsFallback(force: boolean): void {
  forceTsFallback = force;
}

export function resetAlpineGlacierWasmForTests(): void {
  forceTsFallback = false;
  cachedModule = undefined;
}

function noopCopyOutputs(): void {}

function bindViews(
  mem: ArrayBuffer,
  wasmByteLength: number,
  renderBlock: ((count: number) => void) | null,
): AlpineGlacierKernelViews {
  const scalI32 = new Int32Array(mem, 0, 16);
  const rngU32 = new Uint32Array(mem, 0, 1);
  const scalF64 = new Float64Array(mem, 64, 40);
  const rivActive = new Uint8Array(mem, 384, ALPINE_GLACIER_MAX_RIVULETS);
  const rivPhase = new Float32Array(mem, 400, ALPINE_GLACIER_MAX_RIVULETS);
  const rivFreq = new Float32Array(mem, 416, ALPINE_GLACIER_MAX_RIVULETS);
  const rivEnv = new Float32Array(mem, 432, ALPINE_GLACIER_MAX_RIVULETS);
  const rivDecay = new Float32Array(mem, 448, ALPINE_GLACIER_MAX_RIVULETS);
  const rivPanL = new Float32Array(mem, 464, ALPINE_GLACIER_MAX_RIVULETS);
  const rivPanR = new Float32Array(mem, 480, ALPINE_GLACIER_MAX_RIVULETS);

  if (!renderBlock) {
    return {
      mem,
      wasmByteLength,
      renderBlock: null,
      scalI32,
      rngU32,
      scalF64,
      rivActive,
      rivPhase,
      rivFreq,
      rivEnv,
      rivDecay,
      rivPanL,
      rivPanR,
      copyOutputs: noopCopyOutputs,
    };
  }

  const outL4096 = new Float32Array(mem, 1024, ALPINE_GLACIER_WASM_MAX_FRAMES);
  const outR4096 = new Float32Array(mem, 17408, ALPINE_GLACIER_WASM_MAX_FRAMES);
  const outL128 = new Float32Array(mem, 1024, 128);
  const outR128 = new Float32Array(mem, 17408, 128);

  return {
    mem,
    wasmByteLength,
    renderBlock,
    scalI32,
    rngU32,
    scalF64,
    rivActive,
    rivPhase,
    rivFreq,
    rivEnv,
    rivDecay,
    rivPanL,
    rivPanR,
    copyOutputs(outL, outR, offset, chunk) {
      if (chunk === 128 && offset === 0 && outL.length >= 128 && outR.length >= 128) {
        outL.set(outL128);
        outR.set(outR128);
        return;
      }
      if (
        chunk === ALPINE_GLACIER_WASM_MAX_FRAMES &&
        offset + ALPINE_GLACIER_WASM_MAX_FRAMES <= outL.length &&
        offset + ALPINE_GLACIER_WASM_MAX_FRAMES <= outR.length
      ) {
        outL.set(outL4096, offset);
        outR.set(outR4096, offset);
        return;
      }
      for (let k = 0; k < chunk; k++) {
        outL[offset + k] = outL4096[k] ?? 0;
        outR[offset + k] = outR4096[k] ?? 0;
      }
    },
  };
}

/**
 * Instantiates isolated per-engine Wasm linear memory + views, or allocates a 512 B pure-TS
 * fallback buffer when `WebAssembly` is missing or compilation throws.
 */
export function createAlpineGlacierWasmViews(): AlpineGlacierKernelViews {
  if (!forceTsFallback) {
    const compiled = getCompiledAlpineGlacierModule();
    if (compiled) {
      try {
        const inst = new WebAssembly.Instance(compiled.module);
        const exports = inst.exports as unknown as AlpineGlacierWasmExports;
        if (
          exports.mem &&
          exports.mem.buffer.byteLength >= 33_792 &&
          typeof exports.renderBlock === 'function'
        ) {
          return bindViews(exports.mem.buffer, compiled.byteLength, exports.renderBlock);
        }
      } catch {
        // Fall back transparently to pure TypeScript buffer.
      }
    }
  }
  return bindViews(new ArrayBuffer(ALPINE_GLACIER_BACKING_BYTES), 0, null);
}

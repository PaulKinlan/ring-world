// Zero-import synchronous WebAssembly DSP runtime & pure-TS backing fallback for
// `WeatherAudioEngine` (`packages/audio/src/storm-audio/engine.ts`).
//
// `storm-audio-kernel.wasm` is <= 4,096 bytes with static 1-page memory and zero imports so
// `new WebAssembly.Module` compiles synchronously inside AudioWorkletGlobalScope, Web Workers,
// browsers, and Node without `atob`, `Buffer`, or network fetches. Environments that disallow
// runtime Wasm compilation (e.g. Cloudflare `workerd`) fall back cleanly to pure TypeScript.
import { STORM_AUDIO_KERNEL_WASM_B64 } from './bytes.ts';

export const STORM_AUDIO_WASM_MAX_FRAMES = 4096;
export const STORM_AUDIO_WASM_MAX_BYTES = 4096;
export const STORM_AUDIO_BACKING_BYTES = 1024;
export const STORM_AUDIO_MAX_THUNDER_SLOTS = 4;

// `scalI32` (and `rngU32` at slot 0) indices at byte 0.
export const I32_RNG = 0;
export const I32_PRECIP_ACTIVE = 1;
export const I32_ANY_THUNDER = 2;
export const I32_MONO = 3;

// `scalF64` indices at byte 64.
export const F64_INV_SR = 0;
export const F64_PRECIP_ENV = 1;
export const F64_RAIN_WEIGHT = 2;
export const F64_SNOW_WEIGHT = 3;
export const F64_DUST_WEIGHT = 4;
export const F64_LP_COEFF = 5;
export const F64_HP_COEFF = 6;
export const F64_HOWL_F = 7;
export const F64_GUST_INC = 8;
export const F64_DROP_RATE = 9;
export const F64_DROP_DECAY = 10;
export const F64_OUT_SCALE = 11;
export const F64_BLOCK_PEAK = 12;

export const F64_BED_LP_L1 = 16;
export const F64_BED_LP_L2 = 17;
export const F64_BED_HP_L = 18;
export const F64_BED_LP_R1 = 19;
export const F64_BED_LP_R2 = 20;
export const F64_BED_HP_R = 21;
export const F64_HOWL_BAND_L = 22;
export const F64_HOWL_LOW_L = 23;
export const F64_HOWL_BAND_R = 24;
export const F64_HOWL_LOW_R = 25;
export const F64_DROP_ENV_L = 26;
export const F64_DROP_ENV_R = 27;
export const F64_DROP_PHASE_L = 28;
export const F64_DROP_PHASE_R = 29;
export const F64_DROP_INC_L = 30;
export const F64_DROP_INC_R = 31;
export const F64_GUST_PHASE = 32;

// 4 x 128-byte ThunderSlot structs starting at byte 512.
export const TH_I32_SHIFT = 5; // 32 i32s per slot (128 B)
export const TH_F64_SHIFT = 4; // 16 f64s per slot (128 B)

export const TH_I32_ACTIVE = 0;
export const TH_I32_AGE = 1;
export const TH_I32_DELAY_SAMPLES = 2;
export const TH_I32_SAMPLES_LEFT = 3;
export const TH_I32_TOTAL_SAMPLES = 4;

export const TH_F64_GAIN_L = 3;
export const TH_F64_GAIN_R = 4;
export const TH_F64_CRACK_ENV = 5;
export const TH_F64_CRACK_DECAY = 6;
export const TH_F64_LP_COEFF = 7;
export const TH_F64_LP1 = 8;
export const TH_F64_LP2 = 9;
export const TH_F64_SUB_PHASE = 10;
export const TH_F64_SUB_INC = 11;
export const TH_F64_BOUNCE_PHASE = 12;
export const TH_F64_BOUNCE_INC = 13;
export const TH_F64_RUMBLE_AMP = 14;

interface StormAudioWasmExports {
  readonly mem: WebAssembly.Memory;
  renderBlock(count: number): void;
}

export interface StormAudioKernelViews {
  readonly mem: ArrayBuffer;
  readonly wasmByteLength: number;
  readonly renderBlock: ((count: number) => void) | null;
  readonly scalI32: Int32Array;
  readonly rngU32: Uint32Array;
  readonly scalF64: Float64Array;
  readonly thI32: Int32Array;
  readonly thF64: Float64Array;
  copyOutputs(outL: Float32Array, outR: Float32Array, offset: number, chunk: number): void;
}

interface CompiledStormAudioKernel {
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
let cachedModule: CompiledStormAudioKernel | null | undefined;

/**
 * Pure-JS `atob`-free base64 decoder safe inside `AudioWorkletGlobalScope`, Web Workers, and Node.
 */
export function decodeStormAudioWasmBase64(b64: string): Uint8Array<ArrayBuffer> {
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

function getCompiledStormAudioModule(): CompiledStormAudioKernel | null {
  if (
    typeof WebAssembly !== 'object' ||
    typeof WebAssembly.Module !== 'function' ||
    typeof WebAssembly.Instance !== 'function'
  ) {
    return null;
  }
  if (cachedModule !== undefined) return cachedModule;
  try {
    const bytes = decodeStormAudioWasmBase64(STORM_AUDIO_KERNEL_WASM_B64);
    if (bytes.byteLength === 0 || bytes.byteLength > STORM_AUDIO_WASM_MAX_BYTES) {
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

export function isStormAudioWasmActive(): boolean {
  return !forceTsFallback && getCompiledStormAudioModule() !== null;
}

export function isStormAudioTsFallbackForced(): boolean {
  return forceTsFallback;
}

export function setForceStormAudioTsFallback(force: boolean): void {
  forceTsFallback = force;
}

export function resetStormAudioWasmForTests(): void {
  forceTsFallback = false;
  cachedModule = undefined;
}

function noopCopyOutputs(): void {}

function bindViews(
  mem: ArrayBuffer,
  wasmByteLength: number,
  renderBlock: ((count: number) => void) | null,
): StormAudioKernelViews {
  const scalI32 = new Int32Array(mem, 0, 16);
  const rngU32 = new Uint32Array(mem, 0, 1);
  const scalF64 = new Float64Array(mem, 64, 40);
  const thI32 = new Int32Array(mem, 512, 128);
  const thF64 = new Float64Array(mem, 512, 64);

  if (!renderBlock) {
    return {
      mem,
      wasmByteLength,
      renderBlock: null,
      scalI32,
      rngU32,
      scalF64,
      thI32,
      thF64,
      copyOutputs: noopCopyOutputs,
    };
  }

  const outL4096 = new Float32Array(mem, 1024, STORM_AUDIO_WASM_MAX_FRAMES);
  const outR4096 = new Float32Array(mem, 17408, STORM_AUDIO_WASM_MAX_FRAMES);
  const outL128 = new Float32Array(mem, 1024, 128);
  const outR128 = new Float32Array(mem, 17408, 128);

  return {
    mem,
    wasmByteLength,
    renderBlock,
    scalI32,
    rngU32,
    scalF64,
    thI32,
    thF64,
    copyOutputs(outL, outR, offset, chunk) {
      if (chunk === 128 && offset === 0 && outL.length >= 128 && outR.length >= 128) {
        outL.set(outL128);
        outR.set(outR128);
        return;
      }
      if (
        chunk === STORM_AUDIO_WASM_MAX_FRAMES &&
        offset + STORM_AUDIO_WASM_MAX_FRAMES <= outL.length &&
        offset + STORM_AUDIO_WASM_MAX_FRAMES <= outR.length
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
 * Instantiates isolated per-engine Wasm linear memory + views, or allocates a 1 KiB pure-TS
 * fallback buffer when `WebAssembly` is missing or compilation throws.
 */
export function createStormAudioWasmViews(): StormAudioKernelViews {
  if (!forceTsFallback) {
    const compiled = getCompiledStormAudioModule();
    if (compiled) {
      try {
        const inst = new WebAssembly.Instance(compiled.module);
        const exports = inst.exports as unknown as StormAudioWasmExports;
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
  return bindViews(new ArrayBuffer(STORM_AUDIO_BACKING_BYTES), 0, null);
}

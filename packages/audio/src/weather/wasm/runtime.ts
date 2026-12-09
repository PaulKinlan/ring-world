// Synchronous WebAssembly runtime & pure-TS backing fallback for `WeatherVoice` DSP
// (`packages/audio/src/weather/wasm/runtime.ts`, #736).
//
// `weather-kernel.wasm` is <= 4,096 B with zero imports so `new WebAssembly.Module` compiles
// synchronously without network fetches or Node/DOM globals (safe inside AudioWorkletGlobalScope).
// Environments that disallow runtime Wasm compilation fall back cleanly to TypeScript.
import { WEATHER_KERNEL_WASM_B64 } from './bytes.ts';

export const WEATHER_KERNEL_MAX_BLOCK = 512;
export const WEATHER_KERNEL_BACKING_BYTES = 1024;
export const WEATHER_WASM_MAX_BYTES = 4096;

// `scalI32` (and `rngU32` for slots 0..3) indices at byte 0.
export const I32_RNG = 0;
export const I32_RAIN_NOISE_L = 1;
export const I32_RAIN_NOISE_R = 2;
export const I32_THUNDER_RNG = 3;
export const I32_NEXT_DROP_SAMPLES = 4;
export const I32_ACTIVE_DROPS = 5;
export const I32_TOTAL_DROPS = 6;
export const I32_ACTIVE_THUNDER = 7;
export const I32_RAIN_ACTIVE = 8;
export const I32_THUNDER_ACTIVE = 9;
export const I32_MONO = 10;
export const I32_HAS_RIGHT = 11;

// `scalF64` indices at byte 64.
export const F64_RAIN_GAIN = 0;
export const F64_TARGET_RAIN_GAIN = 1;
export const F64_SMOOTH_RATE = 2;
export const F64_OPEN_RAIN_ENV = 3;
export const F64_RAIN_GAIN_PARAM = 4;
export const F64_RAIN_INTENSITY = 5;
export const F64_DROP_RATE = 6;
export const F64_SAMPLE_RATE = 7;

// 8 TptSvf structs starting at byte 128, each 5 x f64 = 40 bytes.
export const SVF_STRIDE_F64 = 5;
export const SVF_RAIN_BAND_L = 0;
export const SVF_RAIN_BAND_R = 1;
export const SVF_RAIN_SHELTER_L = 2;
export const SVF_RAIN_SHELTER_R = 3;
export const SVF_TH_SUB_0 = 4;
export const SVF_TH_AIR_0 = 6;

const DROP_SLOTS = 6;
const THUNDER_VOICES = 2;

export interface WeatherKernelExports {
  mem: WebAssembly.Memory;
  renderBlock(count: number, flushEnd: number): void;
}

export interface WeatherKernelViews {
  readonly mem: ArrayBuffer;
  readonly byteLength: number;
  readonly renderBlock: ((count: number, flushEnd: number) => void) | null;
  readonly scalI32: Int32Array;
  readonly rngU32: Uint32Array;
  readonly scalF64: Float64Array;
  readonly svfF64: Float64Array;
  readonly dropActive: Uint8Array;
  readonly dropGainL: Float32Array;
  readonly dropGainR: Float32Array;
  readonly dropPhase: Float64Array;
  readonly dropFreqHz: Float64Array;
  readonly dropEnv: Float64Array;
  readonly dropDecay: Float64Array;
  readonly thActive: Uint8Array;
  readonly thAge: Int32Array;
  readonly thTotal: Int32Array;
  readonly thPanL: Float32Array;
  readonly thPanR: Float32Array;
  readonly thCrackEnv: Float64Array;
  readonly thCrackDecay: Float64Array;
  readonly thRumbleGain: Float64Array;
  readonly thModPhaseA: Float64Array;
  readonly thModPhaseB: Float64Array;
  readonly thModIncA: Float64Array;
  readonly thModIncB: Float64Array;
  readonly outL: Float32Array | null;
  readonly outR: Float32Array | null;
}

interface CompiledWeatherKernel {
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

/** Pure-JS base64 decoder so AudioWorkletGlobalScope (no `atob`/`Buffer`) can compile Wasm synchronously. */
export function decodeWeatherBase64(b64: string): Uint8Array<ArrayBuffer> {
  let pad = 0;
  if (b64.endsWith('==')) pad = 2;
  else if (b64.endsWith('=')) pad = 1;
  const outLen = ((b64.length * 3) >> 2) - pad;
  const out = new Uint8Array(new ArrayBuffer(outLen));
  let o = 0;
  for (let i = 0; i < b64.length; i += 4) {
    const a = Math.max(0, B64_LUT[b64.charCodeAt(i)] ?? 0);
    const b = Math.max(0, B64_LUT[b64.charCodeAt(i + 1)] ?? 0);
    const c = Math.max(0, B64_LUT[b64.charCodeAt(i + 2)] ?? 0);
    const d = Math.max(0, B64_LUT[b64.charCodeAt(i + 3)] ?? 0);
    const n = (a << 18) | (b << 12) | (c << 6) | d;
    if (o < outLen) out[o++] = (n >>> 16) & 0xff;
    if (o < outLen) out[o++] = (n >>> 8) & 0xff;
    if (o < outLen) out[o++] = n & 0xff;
  }
  return out;
}

let cachedModule: CompiledWeatherKernel | null | undefined;
let forceDisabled = false;

export function setWeatherWasmDisabled(disabled: boolean): void {
  forceDisabled = disabled;
}

function getCompiledWeatherModule(): CompiledWeatherKernel | null {
  if (
    typeof WebAssembly !== 'object' ||
    typeof WebAssembly.Module !== 'function' ||
    typeof WebAssembly.Instance !== 'function'
  ) {
    return null;
  }
  if (cachedModule !== undefined) return cachedModule;
  try {
    const bytes = decodeWeatherBase64(WEATHER_KERNEL_WASM_B64);
    if (bytes.byteLength > WEATHER_WASM_MAX_BYTES) {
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

export function isWeatherWasmActive(): boolean {
  return !forceDisabled && getCompiledWeatherModule() !== null;
}

function bindViews(
  mem: ArrayBuffer,
  byteLength: number,
  renderBlock: ((count: number, flushEnd: number) => void) | null,
): WeatherKernelViews {
  return {
    mem,
    byteLength,
    renderBlock,
    scalI32: new Int32Array(mem, 0, 12),
    rngU32: new Uint32Array(mem, 0, 4),
    scalF64: new Float64Array(mem, 64, 8),
    svfF64: new Float64Array(mem, 128, 8 * SVF_STRIDE_F64),
    dropActive: new Uint8Array(mem, 512, DROP_SLOTS),
    dropGainL: new Float32Array(mem, 520, DROP_SLOTS),
    dropGainR: new Float32Array(mem, 544, DROP_SLOTS),
    dropPhase: new Float64Array(mem, 576, DROP_SLOTS),
    dropFreqHz: new Float64Array(mem, 624, DROP_SLOTS),
    dropEnv: new Float64Array(mem, 672, DROP_SLOTS),
    dropDecay: new Float64Array(mem, 720, DROP_SLOTS),
    thActive: new Uint8Array(mem, 768, THUNDER_VOICES),
    thAge: new Int32Array(mem, 776, THUNDER_VOICES),
    thTotal: new Int32Array(mem, 784, THUNDER_VOICES),
    thPanL: new Float32Array(mem, 792, THUNDER_VOICES),
    thPanR: new Float32Array(mem, 800, THUNDER_VOICES),
    thCrackEnv: new Float64Array(mem, 808, THUNDER_VOICES),
    thCrackDecay: new Float64Array(mem, 824, THUNDER_VOICES),
    thRumbleGain: new Float64Array(mem, 840, THUNDER_VOICES),
    thModPhaseA: new Float64Array(mem, 856, THUNDER_VOICES),
    thModPhaseB: new Float64Array(mem, 872, THUNDER_VOICES),
    thModIncA: new Float64Array(mem, 888, THUNDER_VOICES),
    thModIncB: new Float64Array(mem, 904, THUNDER_VOICES),
    outL: renderBlock ? new Float32Array(mem, 1024, WEATHER_KERNEL_MAX_BLOCK) : null,
    outR: renderBlock ? new Float32Array(mem, 3072, WEATHER_KERNEL_MAX_BLOCK) : null,
  };
}

/** Instantiates isolated per-voice Wasm linear memory + views, or allocates 1 KiB TS fallback buffer. */
export function createWeatherKernelViews(): WeatherKernelViews {
  if (!forceDisabled) {
    const compiled = getCompiledWeatherModule();
    if (compiled) {
      try {
        const inst = new WebAssembly.Instance(compiled.module);
        const exports = inst.exports as unknown as WeatherKernelExports;
        return bindViews(exports.mem.buffer, compiled.byteLength, exports.renderBlock);
      } catch {
        // Fall back transparently to pure TypeScript buffer.
      }
    }
  }
  return bindViews(new ArrayBuffer(WEATHER_KERNEL_BACKING_BYTES), 0, null);
}

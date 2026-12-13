// Lazy synchronous WebAssembly runtime and TS fallback control for `@arcward/audio`
// procedural survival DSP (`packages/audio/src/survival/voice.ts`).
//
// `survival-kernel.wasm` is strictly <= 4,096 B with zero imports so
// `new WebAssembly.Module(bytes)` compiles synchronously in AudioWorklet, Worker, and Node.
import { decodeWasmBase64 } from '../../dsp-wasm/runtime.ts';
import { SURVIVAL_KERNEL_WASM_B64 } from './bytes.ts';

export const SURVIVAL_WASM_MAX_CHUNK = 4096;
export const SURVIVAL_WASM_POOL_SIZE = 8;

interface SurvivalKernelExports {
  readonly mem: WebAssembly.Memory;
  renderBlock(count: number): number;
}

export interface SurvivalWasmRuntime {
  readonly exports: SurvivalKernelExports;
  /** Length-1 Uint32 view for XorShift32 RNG state at byte 0. */
  readonly rng: Uint32Array;
  /** Length-4 Int32 header view at bytes 0..15: [rng_bits, hasAir, mono, anyCue]. */
  readonly i32: Int32Array;
  /** Length-27 Float64 scalars & SVF state view starting at byte 16. */
  readonly f64: Float64Array;
  /** Length-30 Float64 view for 6 cue profiles (5 doubles each) starting at byte 272. */
  readonly cueTable: Float64Array;
  readonly slotCode: Uint8Array;
  readonly slotInternal: Uint8Array;
  readonly slotAgeS: Float32Array;
  readonly slotDecayS: Float32Array;
  readonly slotAmp: Float32Array;
  readonly slotLeftGain: Float32Array;
  readonly slotRightGain: Float32Array;
  readonly slotPhaseA: Float64Array;
  readonly slotPhaseB: Float64Array;
  readonly outL: Float32Array;
  readonly outR: Float32Array;
  readonly outL128: Float32Array;
  readonly outR128: Float32Array;
  cueTableReady: boolean;
}

/** Pure-JS base64 decoder (`atob`-free, safe inside `AudioWorkletGlobalScope`). */
export function decodeSurvivalWasmBase64(b64: string): Uint8Array<ArrayBuffer> {
  return decodeWasmBase64(b64);
}

let cachedRuntime: SurvivalWasmRuntime | null | undefined;
let forceTsFallback = false;

export function setForceSurvivalTsFallback(fallback: boolean): void {
  forceTsFallback = fallback;
}

export function getSurvivalWasmRuntime(): SurvivalWasmRuntime | null {
  if (forceTsFallback) return null;
  if (cachedRuntime !== undefined) return cachedRuntime;
  if (typeof WebAssembly !== 'object') {
    cachedRuntime = null;
    return null;
  }
  try {
    const bytes = decodeSurvivalWasmBase64(SURVIVAL_KERNEL_WASM_B64);
    const mod = new WebAssembly.Module(bytes);
    const instance = new WebAssembly.Instance(mod);
    const exports = instance.exports as unknown as SurvivalKernelExports;
    if (!exports.mem || typeof exports.renderBlock !== 'function') {
      cachedRuntime = null;
      return null;
    }
    const buf = exports.mem.buffer;
    cachedRuntime = {
      exports,
      rng: new Uint32Array(buf, 0, 1),
      i32: new Int32Array(buf, 0, 4),
      f64: new Float64Array(buf, 16, 27),
      cueTable: new Float64Array(buf, 272, 30),
      slotCode: new Uint8Array(buf, 512, SURVIVAL_WASM_POOL_SIZE),
      slotInternal: new Uint8Array(buf, 520, SURVIVAL_WASM_POOL_SIZE),
      slotAgeS: new Float32Array(buf, 528, SURVIVAL_WASM_POOL_SIZE),
      slotDecayS: new Float32Array(buf, 560, SURVIVAL_WASM_POOL_SIZE),
      slotAmp: new Float32Array(buf, 592, SURVIVAL_WASM_POOL_SIZE),
      slotLeftGain: new Float32Array(buf, 624, SURVIVAL_WASM_POOL_SIZE),
      slotRightGain: new Float32Array(buf, 656, SURVIVAL_WASM_POOL_SIZE),
      slotPhaseA: new Float64Array(buf, 688, SURVIVAL_WASM_POOL_SIZE),
      slotPhaseB: new Float64Array(buf, 752, SURVIVAL_WASM_POOL_SIZE),
      outL: new Float32Array(buf, 1024, SURVIVAL_WASM_MAX_CHUNK),
      outR: new Float32Array(buf, 17408, SURVIVAL_WASM_MAX_CHUNK),
      outL128: new Float32Array(buf, 1024, 128),
      outR128: new Float32Array(buf, 17408, 128),
      cueTableReady: false,
    };
    return cachedRuntime;
  } catch {
    cachedRuntime = null;
    return null;
  }
}

export function isSurvivalWasmActive(): boolean {
  return getSurvivalWasmRuntime() !== null;
}

/** Resets cached runtime handle (for unit testing unavailable/faulty WebAssembly paths). */
export function resetSurvivalWasmCacheForTest(): void {
  cachedRuntime = undefined;
}

// Lazy synchronous WebAssembly runtime and TS fallback control for `@arcward/audio`
// modular building DSP (`packages/audio/src/building/voice.ts`).
//
// `building-kernel.wasm` is strictly <= 4,096 B with zero imports so
// `new WebAssembly.Module(bytes)` compiles synchronously in AudioWorklet, Worker, and Node.
import { BUILDING_KERNEL_WASM_B64 } from './bytes.ts';

export const BUILDING_WASM_MAX_CHUNK = 4096;
export const BUILDING_WASM_POOL_SIZE = 8;

interface BuildingKernelExports {
  readonly mem: WebAssembly.Memory;
  renderBlock(count: number): number;
}

export interface BuildingWasmRuntime {
  readonly exports: BuildingKernelExports;
  /** Length-1 Uint32 view for XorShift32 RNG state at byte 0. */
  readonly rng: Uint32Array;
  /** Length-4 Int32 header view at bytes 0..15: [rng_bits, mono, anySlot, reserved]. */
  readonly i32: Int32Array;
  /** Length-18 Float64 scalars & SVF state view starting at byte 16. */
  readonly f64: Float64Array;
  /** Length-25 Float64 view for 5 cue profiles (5 doubles each) starting at byte 256. */
  readonly profileTable: Float64Array;
  readonly slotKind: Uint8Array;
  readonly slotAction: Uint8Array;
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
  profileTableReady: boolean;
}

const B64_LUT = (() => {
  const lut = new Uint8Array(128).fill(255);
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < chars.length; i++) lut[chars.charCodeAt(i)] = i;
  return lut;
})();

/** Pure-JS base64 decoder (`atob`-free, safe inside `AudioWorkletGlobalScope`). */
export function decodeBuildingWasmBase64(b64: string): Uint8Array<ArrayBuffer> {
  let pad = 0;
  if (b64.endsWith('==')) pad = 2;
  else if (b64.endsWith('=')) pad = 1;
  const len = (b64.length >> 2) * 3 - pad;
  const out = new Uint8Array(new ArrayBuffer(len));
  let o = 0;
  for (let i = 0; i < b64.length; i += 4) {
    const a = B64_LUT[b64.charCodeAt(i) & 127] ?? 0;
    const b = B64_LUT[b64.charCodeAt(i + 1) & 127] ?? 0;
    const c = B64_LUT[b64.charCodeAt(i + 2) & 127] ?? 0;
    const d = B64_LUT[b64.charCodeAt(i + 3) & 127] ?? 0;
    const n = (a << 18) | (b << 12) | (c << 6) | d;
    if (o < len) out[o++] = (n >>> 16) & 0xff;
    if (o < len) out[o++] = (n >>> 8) & 0xff;
    if (o < len) out[o++] = n & 0xff;
  }
  return out;
}

let cachedRuntime: BuildingWasmRuntime | null | undefined;
let forceTsFallback = false;

export function setForceBuildingTsFallback(fallback: boolean): void {
  forceTsFallback = fallback;
}

export function getBuildingWasmRuntime(): BuildingWasmRuntime | null {
  if (forceTsFallback) return null;
  if (cachedRuntime !== undefined) return cachedRuntime;
  if (typeof WebAssembly !== 'object') {
    cachedRuntime = null;
    return null;
  }
  try {
    const bytes = decodeBuildingWasmBase64(BUILDING_KERNEL_WASM_B64);
    const mod = new WebAssembly.Module(bytes);
    const instance = new WebAssembly.Instance(mod);
    const exports = instance.exports as unknown as BuildingKernelExports;
    if (!exports.mem || typeof exports.renderBlock !== 'function') {
      cachedRuntime = null;
      return null;
    }
    const buf = exports.mem.buffer;
    cachedRuntime = {
      exports,
      rng: new Uint32Array(buf, 0, 1),
      i32: new Int32Array(buf, 0, 4),
      f64: new Float64Array(buf, 16, 18),
      profileTable: new Float64Array(buf, 256, 25),
      slotKind: new Uint8Array(buf, 512, BUILDING_WASM_POOL_SIZE),
      slotAction: new Uint8Array(buf, 520, BUILDING_WASM_POOL_SIZE),
      slotAgeS: new Float32Array(buf, 528, BUILDING_WASM_POOL_SIZE),
      slotDecayS: new Float32Array(buf, 560, BUILDING_WASM_POOL_SIZE),
      slotAmp: new Float32Array(buf, 592, BUILDING_WASM_POOL_SIZE),
      slotLeftGain: new Float32Array(buf, 624, BUILDING_WASM_POOL_SIZE),
      slotRightGain: new Float32Array(buf, 656, BUILDING_WASM_POOL_SIZE),
      slotPhaseA: new Float64Array(buf, 688, BUILDING_WASM_POOL_SIZE),
      slotPhaseB: new Float64Array(buf, 752, BUILDING_WASM_POOL_SIZE),
      outL: new Float32Array(buf, 1024, BUILDING_WASM_MAX_CHUNK),
      outR: new Float32Array(buf, 17408, BUILDING_WASM_MAX_CHUNK),
      outL128: new Float32Array(buf, 1024, 128),
      outR128: new Float32Array(buf, 17408, 128),
      profileTableReady: false,
    };
    return cachedRuntime;
  } catch {
    cachedRuntime = null;
    return null;
  }
}

export function isBuildingWasmActive(): boolean {
  return getBuildingWasmRuntime() !== null;
}

/** Resets cached runtime handle (for unit testing unavailable/faulty WebAssembly paths). */
export function resetBuildingWasmCacheForTest(): void {
  cachedRuntime = undefined;
}

// Synchronous WebAssembly runtime for `packages/render/src/sky-delighters/{bounds.ts,schedule.ts}`.
// `delighters-kernel.wasm` is strictly <= 4,096 bytes with 0 imports and a fixed 1-page static
// linear memory (65,536 bytes, zero memory.grow), so `new WebAssembly.Module(bytes)` compiles
// synchronously on browser main threads, Web Workers, and Node, with graceful fallback to pure TS
// when WebAssembly is unavailable or restricted.
import { DELIGHTERS_KERNEL_WASM_B64 } from './bytes.ts';

export const DELIGHTERS_WASM_PAGE_BYTES = 65_536;
export const DELIGHTERS_MAX_SYNC_WASM_BYTES = 4_096;

/** Static f64/f32/u8 index offsets matching `delighters-kernel.wat`. */
export const BASIS_F64_OFFSET = 0; // byte 0x0000: 13 f64s
export const CORONA_OUT_F64_OFFSET = 20; // byte 0x00A0: 13 f64s
export const SISTER_RINGS_F64_OFFSET = 36; // byte 0x0120: 2 * 12 f64s
export const SISTER_RING_STRIDE_F64 = 12;
export const METEORS_F64_OFFSET = 64; // byte 0x0200: 4 * 13 f64s
export const METEOR_SLOT_STRIDE_F64 = 13;
export const STORMS_F64_OFFSET = 128; // byte 0x0400: 2 * 8 f64s
export const STORM_SLOT_STRIDE_F64 = 8;

export const MAX_BATCH_CONES = 1024;
export const BATCH_CONES_IN_F64_OFFSET = 160; // byte 0x0500: 1024 * 4 f64s
export const BATCH_CONES_OUT_F32_OFFSET = 8512; // byte 0x8500: 1024 * 4 f32s
export const BATCH_CONES_MASK_U8_OFFSET = 50_432; // byte 0xC500: 1024 u8s

export const MAX_BATCH_METEOR_STEPS = 128;
export const MAX_BATCH_STORM_STEPS = 256;
export const BATCH_SCHEDULE_OUT_F64_OFFSET = 160; // byte 0x0500 (shared batch scratch)
export const BATCH_TIMES_IN_F64_OFFSET = 6816; // byte 0xD500: 256 f64s
export const BATCH_COUNTS_OUT_U8_OFFSET = 56_576; // byte 0xDD00: 256 u8s

export interface DelightersWasmExports {
  readonly mem: WebAssembly.Memory;
  mix(x: number): number;
  fb(yaw: number, pitch: number, fov: number, width: number, height: number): number;
  pcb(count: number, basisValid: number): number;
  ng(skyLight: number): number;
  es(dayFrac: number): number;
  sr(s32: number): number;
  em(s32: number, timeS: number, nightGain: number, maxSlots: number, batchCount: number): number;
  ec(
    isSquares: number,
    sunVisible: number,
    sx: number,
    sy: number,
    sz: number,
    rawAlpha: number,
    tr: number,
    tg: number,
    tb: number,
    rawEdgeSign: number,
  ): number;
  as(
    s32: number,
    atmDensity: number,
    circM: number,
    radiusM: number,
    widthM: number,
    ts0: number,
    s: number,
    timeS: number,
    nightGain: number,
    maxSlots: number,
    batchCount: number,
  ): number;
}

export interface DelightersWasmKernel {
  readonly exports: DelightersWasmExports;
  readonly f64: Float64Array;
  readonly f32: Float32Array;
  readonly u8: Uint8Array;
}

const B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_LUT = new Int8Array(128).fill(-1);
for (let i = 0; i < B64_CHARS.length; i++) {
  B64_LUT[B64_CHARS.charCodeAt(i)] = i;
}

/** Pure-JS `atob`-free base64 decoder safe in browsers, Workers, and Node. */
export function decodeBase64(b64: string): Uint8Array<ArrayBuffer> {
  const len = b64.length;
  if (len === 0) return new Uint8Array(new ArrayBuffer(0));
  let pad = 0;
  if (b64.charCodeAt(len - 1) === 61) pad++;
  if (len >= 2 && b64.charCodeAt(len - 2) === 61) pad++;
  const outLen = ((len * 3) >>> 2) - pad;
  const out = new Uint8Array(new ArrayBuffer(outLen));
  let oi = 0;
  for (let i = 0; i < len; i += 4) {
    const a = Math.max(B64_LUT[b64.charCodeAt(i)] ?? -1, 0);
    const b = Math.max(B64_LUT[b64.charCodeAt(i + 1)] ?? -1, 0);
    const c = Math.max(B64_LUT[b64.charCodeAt(i + 2)] ?? -1, 0);
    const d = Math.max(B64_LUT[b64.charCodeAt(i + 3)] ?? -1, 0);
    const triple = (a << 18) | (b << 12) | (c << 6) | d;
    if (oi < outLen) out[oi++] = (triple >>> 16) & 0xff;
    if (oi < outLen) out[oi++] = (triple >>> 8) & 0xff;
    if (oi < outLen) out[oi++] = triple & 0xff;
  }
  return out;
}

/** Decodes the embedded base64 WASM payload into raw bytes. */
export function decodeDelightersWasmBytes(): Uint8Array<ArrayBuffer> {
  return decodeBase64(DELIGHTERS_KERNEL_WASM_B64);
}

let cachedKernel: DelightersWasmKernel | null = null;
let wasmUnavailable = false;
let testDisabled = false;

/** Returns the lazily compiled synchronous WASM kernel, or `null` when unavailable/disabled. */
export function getDelightersWasmKernel(): DelightersWasmKernel | null {
  if (testDisabled) return null;
  if (cachedKernel !== null) return cachedKernel;
  if (wasmUnavailable) return null;
  if (
    typeof WebAssembly !== 'object' ||
    WebAssembly === null ||
    typeof WebAssembly.Module !== 'function' ||
    typeof WebAssembly.Instance !== 'function'
  ) {
    wasmUnavailable = true;
    return null;
  }
  try {
    const bytes = decodeDelightersWasmBytes();
    if (bytes.byteLength === 0 || bytes.byteLength > DELIGHTERS_MAX_SYNC_WASM_BYTES) {
      wasmUnavailable = true;
      return null;
    }
    const mod = new WebAssembly.Module(bytes);
    if (WebAssembly.Module.imports(mod).length !== 0) {
      wasmUnavailable = true;
      return null;
    }
    const inst = new WebAssembly.Instance(mod);
    const exp = inst.exports as unknown as DelightersWasmExports;
    if (
      !(exp.mem instanceof WebAssembly.Memory) ||
      exp.mem.buffer.byteLength !== DELIGHTERS_WASM_PAGE_BYTES ||
      typeof exp.mix !== 'function' ||
      typeof exp.fb !== 'function' ||
      typeof exp.pcb !== 'function' ||
      typeof exp.ng !== 'function' ||
      typeof exp.es !== 'function' ||
      typeof exp.sr !== 'function' ||
      typeof exp.em !== 'function' ||
      typeof exp.ec !== 'function' ||
      typeof exp.as !== 'function'
    ) {
      wasmUnavailable = true;
      return null;
    }
    const buf = exp.mem.buffer;
    cachedKernel = {
      exports: exp,
      f64: new Float64Array(buf),
      f32: new Float32Array(buf),
      u8: new Uint8Array(buf),
    };
    return cachedKernel;
  } catch {
    wasmUnavailable = true;
    return null;
  }
}

/** Returns true when the synchronous sky-delighters WASM kernel is active. */
export function isDelightersWasmAvailable(): boolean {
  return getDelightersWasmKernel() !== null;
}

/** Test-only toggle to force pure-TS fallback without mutating `globalThis.WebAssembly`. */
export function setDelightersWasmDisabledForTest(disabled: boolean): void {
  testDisabled = disabled;
}

/** Test-only reset of cached WASM module/unavailability state. */
export function resetDelightersWasmForTest(): void {
  cachedKernel = null;
  wasmUnavailable = false;
  testDisabled = false;
}

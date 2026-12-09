// Synchronous WebAssembly runtime & TS fallback bridge for `@arcward/render/chord-arc` (Refs #736).
//
// `arc-kernel.wasm` is 4,073 bytes (<= 4,096 B) with zero external host imports and static
// 1-page linear memory (65,536 B, zero `memory.grow`), so `new WebAssembly.Module` compiles
// synchronously on browser main threads, Web Workers, and Node.
import { CHORD_ARC_KERNEL_WASM_B64 } from './bytes.ts';

export const CHORD_ARC_WASM_MAX_BATCH = 512;

export interface ChordArcKernelExports {
  readonly mem: WebAssembly.Memory;
  packChordArc(
    srcLen: number,
    radiusM: number,
    circumferenceM: number,
    viewTs0: number,
    viewS: number,
    viewU: number,
    viewH: number,
    airTopIn: number,
    apexAltIn: number,
    progressIn: number,
    phaseId: number,
    intensityIn: number,
    timeS: number,
    reducedMotion: number,
    hasExplicitApex: number,
    hasExplicitTarget: number,
  ): void;
  evalCylinderFramesBatch(count: number, camH: number, radiusM: number): void;
}

export interface ChordArcWasmRuntime {
  readonly exports: ChordArcKernelExports;
  /** Result metadata `i32[6]` at byte 0: `[instances, segments, hasApex, hasTarget, apexAboveAir, reasonCode]`. */
  readonly outMeta: Int32Array;
  /** Packed uniforms `f32[16]` at byte 64. */
  readonly outUniforms: Float32Array;
  /** Packed storage instances `f32[780]` (65 * 12) at byte 128. */
  readonly outStorage: Float32Array;
  /** Explicit marker positions `f64[8]` at byte 3264: `[apexTs0,S,U,H, targetTs0,S,U,H]`. */
  readonly markerIn: Float64Array;
  /** Batch input channel 0 (`f64[512]` at byte 8192): `ts0` (pack) or `ds` (cylinder). */
  readonly in0: Float64Array;
  /** Batch input channel 1 (`f64[512]` at byte 12288): `s` (pack) or `du` (cylinder). */
  readonly in1: Float64Array;
  /** Batch input channel 2 (`f64[512]` at byte 16384): `u` (pack) or `h` (cylinder). */
  readonly in2: Float64Array;
  /** Batch input channel 3 (`f64[512]` at byte 20480): `h` (pack) or `nx` (cylinder). */
  readonly in3: Float64Array;
  /** Batch input channel 4 (`f64[512]` at byte 24576): `tNorm` (pack) or `ny` (cylinder). */
  readonly in4: Float64Array;
  /** Batch input channel 5 (`f64[512]` at byte 28672): `effectiveG` (pack) or `nz` (cylinder). */
  readonly in5: Float64Array;
  /** Batch output channel 0 (`f64[512]` at byte 32768): `camRelX`. */
  readonly out0: Float64Array;
  /** Batch output channel 1 (`f64[512]` at byte 36864): `camRelY`. */
  readonly out1: Float64Array;
  /** Batch output channel 2 (`f64[512]` at byte 40960): `camRelZ`. */
  readonly out2: Float64Array;
  /** Batch output channel 3 (`f64[512]` at byte 45056): `rotNx`. */
  readonly out3: Float64Array;
  /** Batch output channel 4 (`f64[512]` at byte 49152): `rotNy`. */
  readonly out4: Float64Array;
  /** Batch output channel 5 (`f64[512]` at byte 53248): `rotNz`. */
  readonly out5: Float64Array;
}

const B64_LUT = new Int8Array(128).fill(-1);
const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
for (let i = 0; i < B64_ALPHABET.length; i++) {
  B64_LUT[B64_ALPHABET.charCodeAt(i)] = i;
}

/** Pure-JS base64 decoder (`atob`-free) for deterministic universal WebAssembly loading. */
export function decodeChordArcKernelBase64(b64: string): Uint8Array<ArrayBuffer> {
  const cleanLen = b64.length;
  let pad = 0;
  if (cleanLen >= 1 && b64.charCodeAt(cleanLen - 1) === 61) pad++;
  if (cleanLen >= 2 && b64.charCodeAt(cleanLen - 2) === 61) pad++;
  const outLen = ((cleanLen * 3) >> 2) - pad;
  const out = new Uint8Array(new ArrayBuffer(outLen));
  let o = 0;
  for (let i = 0; i < cleanLen; i += 4) {
    const c0 = b64.charCodeAt(i);
    const c1 = b64.charCodeAt(i + 1);
    const c2 = b64.charCodeAt(i + 2);
    const c3 = b64.charCodeAt(i + 3);
    const v0 = c0 < 128 ? (B64_LUT[c0] ?? -1) : -1;
    const v1 = c1 < 128 ? (B64_LUT[c1] ?? -1) : -1;
    const v2 = c2 === 61 ? 0 : c2 < 128 ? (B64_LUT[c2] ?? -1) : -1;
    const v3 = c3 === 61 ? 0 : c3 < 128 ? (B64_LUT[c3] ?? -1) : -1;
    if (v0 < 0 || v1 < 0 || v2 < 0 || v3 < 0) {
      throw new Error('Invalid base64 character in CHORD_ARC_KERNEL_WASM_B64');
    }
    const triple = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3;
    if (o < outLen) out[o++] = (triple >>> 16) & 0xff;
    if (o < outLen) out[o++] = (triple >>> 8) & 0xff;
    if (o < outLen) out[o++] = triple & 0xff;
  }
  return out;
}

let cachedRuntime: ChordArcWasmRuntime | null | undefined;
let forceTsFallback = false;

function bindViews(exports: ChordArcKernelExports): ChordArcWasmRuntime {
  const { buffer } = exports.mem;
  return {
    exports,
    outMeta: new Int32Array(buffer, 0, 6),
    outUniforms: new Float32Array(buffer, 64, 16),
    outStorage: new Float32Array(buffer, 128, 780),
    markerIn: new Float64Array(buffer, 3264, 8),
    in0: new Float64Array(buffer, 8192, CHORD_ARC_WASM_MAX_BATCH),
    in1: new Float64Array(buffer, 12288, CHORD_ARC_WASM_MAX_BATCH),
    in2: new Float64Array(buffer, 16384, CHORD_ARC_WASM_MAX_BATCH),
    in3: new Float64Array(buffer, 20480, CHORD_ARC_WASM_MAX_BATCH),
    in4: new Float64Array(buffer, 24576, CHORD_ARC_WASM_MAX_BATCH),
    in5: new Float64Array(buffer, 28672, CHORD_ARC_WASM_MAX_BATCH),
    out0: new Float64Array(buffer, 32768, CHORD_ARC_WASM_MAX_BATCH),
    out1: new Float64Array(buffer, 36864, CHORD_ARC_WASM_MAX_BATCH),
    out2: new Float64Array(buffer, 40960, CHORD_ARC_WASM_MAX_BATCH),
    out3: new Float64Array(buffer, 45056, CHORD_ARC_WASM_MAX_BATCH),
    out4: new Float64Array(buffer, 49152, CHORD_ARC_WASM_MAX_BATCH),
    out5: new Float64Array(buffer, 53248, CHORD_ARC_WASM_MAX_BATCH),
  };
}

/** Returns the cached synchronous WASM runtime, or `null` when unavailable or disabled. */
export function getChordArcWasmRuntime(): ChordArcWasmRuntime | null {
  if (forceTsFallback) return null;
  if (cachedRuntime !== undefined) {
    if (
      cachedRuntime !== null &&
      cachedRuntime.outMeta.buffer !== cachedRuntime.exports.mem.buffer
    ) {
      cachedRuntime = bindViews(cachedRuntime.exports);
    }
    return cachedRuntime;
  }
  if (typeof WebAssembly !== 'object' || typeof WebAssembly.Module !== 'function') {
    cachedRuntime = null;
    return null;
  }
  try {
    const bytes = decodeChordArcKernelBase64(CHORD_ARC_KERNEL_WASM_B64);
    const mod = new WebAssembly.Module(bytes);
    const inst = new WebAssembly.Instance(mod);
    const exports = inst.exports as unknown as ChordArcKernelExports;
    cachedRuntime = bindViews(exports);
  } catch {
    cachedRuntime = null;
  }
  return cachedRuntime;
}

/** Returns true when synchronous `arc-kernel.wasm` is compiled and active. */
export function isChordArcWasmActive(): boolean {
  return getChordArcWasmRuntime() !== null;
}

/** Test-only toggle forcing pure TypeScript fallback paths to verify exact parity. */
export function setForceChordArcTsFallback(force: boolean): void {
  forceTsFallback = force;
}

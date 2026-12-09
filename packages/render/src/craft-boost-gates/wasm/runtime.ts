// Synchronous WAT/WASM runtime bridge & pure-TS fallback support for `@arcward/render`
// craft boost-gate course generation and GPU uniform packing (`packages/render/src/craft-boost-gates`).
//
// `gates-kernel.wasm` is <= 4,096 B with zero external imports and static 1-page (64 KiB)
// linear memory so `new WebAssembly.Module(bytes)` compiles synchronously in browsers, workers,
// and Node, while degrading cleanly to pure TS when WebAssembly is unavailable.
import { GATES_KERNEL_WASM_B64 } from './bytes.ts';

export const GATES_WASM_MAX_PACK_CHUNK = 512;
export const GATES_WASM_MAX_COURSE = 16;
export const GATES_WASM_UNIFORM_FLOATS = 208;
export const GATES_WASM_MAX_TRIG_ARG = 1e9;

export interface GatesKernelExports {
  readonly mem: WebAssembly.Memory;
  planCourseLayout(
    seedLo: number,
    seedHi: number,
    circM: number,
    widthM: number,
    originS: number,
    originU: number,
    seedOffset: number,
  ): number;
  finalizeCourseGates(count: number, circM: number): number;
  filterPackChunk(
    inCount: number,
    curCount: number,
    camTs0: number,
    camS: number,
    camU: number,
    camH: number,
    circM: number,
    radiusM: number,
  ): number;
  finalizePackUniforms(
    count: number,
    yaw: number,
    pitch: number,
    timeS: number,
    sunX: number,
    sunY: number,
    sunZ: number,
    skyLight: number,
    reducedMotion: number,
  ): number;
  packVisibleGates(
    inCount: number,
    camTs0: number,
    camS: number,
    camU: number,
    camH: number,
    circM: number,
    radiusM: number,
    yaw: number,
    pitch: number,
    timeS: number,
    sunX: number,
    sunY: number,
    sunZ: number,
    skyLight: number,
    reducedMotion: number,
  ): number;
}

export interface GatesWasmRuntime {
  readonly byteLength: number;
  readonly exports: GatesKernelExports;
  readonly cRawS: Float64Array;
  readonly cRawU: Float64Array;
  readonly cClearance: Float64Array;
  readonly cRadius: Float64Array;
  readonly cGroundH: Float64Array;
  readonly cOutTs0: Float64Array;
  readonly cOutS: Float64Array;
  readonly cOutH: Float64Array;
  readonly cOutFwdS: Float64Array;
  readonly cOutFwdU: Float64Array;
  readonly outUniforms: Float32Array;
  readonly inTs0: Float64Array;
  readonly inS: Float64Array;
  readonly inU: Float64Array;
  readonly inH: Float64Array;
  readonly inFwdS: Float64Array;
  readonly inFwdU: Float64Array;
  readonly inRad: Float64Array;
  readonly inState: Uint8Array;
}

const B64_LUT = /* @__PURE__ */ (() => {
  const lut = new Int16Array(128).fill(-1);
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < chars.length; i++) {
    lut[chars.charCodeAt(i)] = i;
  }
  return lut;
})();

/** Pure-JS `atob`-free base64 decoder safe in workers, Node, and DOM-less runtimes. */
export function decodeGatesWasmB64(b64: string): Uint8Array<ArrayBuffer> {
  const clean = b64.replace(/=+$/u, '');
  const bytes = new Uint8Array(new ArrayBuffer((clean.length * 3) >> 2));
  let p = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const a = B64_LUT[clean.charCodeAt(i)] ?? 0;
    const b = B64_LUT[clean.charCodeAt(i + 1)] ?? 0;
    const c = i + 2 < clean.length ? (B64_LUT[clean.charCodeAt(i + 2)] ?? 0) : 0;
    const d = i + 3 < clean.length ? (B64_LUT[clean.charCodeAt(i + 3)] ?? 0) : 0;
    const v = (a << 18) | (b << 12) | (c << 6) | d;
    bytes[p++] = (v >>> 16) & 0xff;
    if (i + 2 < clean.length) bytes[p++] = (v >>> 8) & 0xff;
    if (i + 3 < clean.length) bytes[p++] = v & 0xff;
  }
  return bytes;
}

let cachedRuntime: GatesWasmRuntime | null | undefined;
let forceTsFallback = false;

export function setForceGatesTsFallback(fallback: boolean): void {
  forceTsFallback = Boolean(fallback);
}

export function isGatesWasmActive(): boolean {
  return getGatesWasmRuntime() !== null;
}

export function getGatesWasmRuntime(): GatesWasmRuntime | null {
  if (forceTsFallback) return null;
  if (cachedRuntime !== undefined) return cachedRuntime;
  if (
    typeof WebAssembly !== 'object' ||
    WebAssembly === null ||
    typeof WebAssembly.Module !== 'function'
  ) {
    cachedRuntime = null;
    return null;
  }
  try {
    const bytes = decodeGatesWasmB64(GATES_KERNEL_WASM_B64);
    const mod = new WebAssembly.Module(bytes);
    const inst = new WebAssembly.Instance(mod);
    const exports = inst.exports as unknown as GatesKernelExports;
    const buf = exports.mem.buffer;
    cachedRuntime = {
      byteLength: bytes.byteLength,
      exports,
      cRawS: new Float64Array(buf, 0, GATES_WASM_MAX_COURSE),
      cRawU: new Float64Array(buf, 128, GATES_WASM_MAX_COURSE),
      cClearance: new Float64Array(buf, 256, GATES_WASM_MAX_COURSE),
      cRadius: new Float64Array(buf, 384, GATES_WASM_MAX_COURSE),
      cGroundH: new Float64Array(buf, 512, GATES_WASM_MAX_COURSE),
      cOutTs0: new Float64Array(buf, 640, GATES_WASM_MAX_COURSE),
      cOutS: new Float64Array(buf, 768, GATES_WASM_MAX_COURSE),
      cOutH: new Float64Array(buf, 896, GATES_WASM_MAX_COURSE),
      cOutFwdS: new Float64Array(buf, 1024, GATES_WASM_MAX_COURSE),
      cOutFwdU: new Float64Array(buf, 1152, GATES_WASM_MAX_COURSE),
      outUniforms: new Float32Array(buf, 2048, GATES_WASM_UNIFORM_FLOATS),
      inTs0: new Float64Array(buf, 4096, GATES_WASM_MAX_PACK_CHUNK),
      inS: new Float64Array(buf, 8192, GATES_WASM_MAX_PACK_CHUNK),
      inU: new Float64Array(buf, 12288, GATES_WASM_MAX_PACK_CHUNK),
      inH: new Float64Array(buf, 16384, GATES_WASM_MAX_PACK_CHUNK),
      inFwdS: new Float64Array(buf, 20480, GATES_WASM_MAX_PACK_CHUNK),
      inFwdU: new Float64Array(buf, 24576, GATES_WASM_MAX_PACK_CHUNK),
      inRad: new Float64Array(buf, 28672, GATES_WASM_MAX_PACK_CHUNK),
      inState: new Uint8Array(buf, 32768, GATES_WASM_MAX_PACK_CHUNK),
    };
    return cachedRuntime;
  } catch {
    cachedRuntime = null;
    return null;
  }
}

// Lazy synchronous WebAssembly runtime for @arcward/render frame/camera math.
//
// `camera-kernel.wasm` is <= 4,096 bytes with zero WASM imports and fixed 2-page static memory
// (0 `memory.grow`), so `new WebAssembly.Module` and `new WebAssembly.Instance(mod, {})` run
// synchronously in main threads, Web Workers, and Node. When `WebAssembly` is unavailable or
// disallowed (e.g. strict CSP), all camera operations fall back transparently to pure TS.
import { CAMERA_KERNEL_WASM_B64 } from './bytes.ts';

export const MAX_SYNC_CAMERA_WASM_BYTES = 4096;
export const CAMERA_WASM_MEMORY_PAGES = 2;
export const MAX_BATCH_MAT4 = 256;
export const MAX_BATCH_VEC4 = 1024;
export const TRIG_FAST_RANGE = 1e6;

const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_LUT = new Int8Array(128).fill(-1);
for (let i = 0; i < B64_ALPHABET.length; i++) {
  B64_LUT[B64_ALPHABET.charCodeAt(i)] = i;
}

/** Pure-JS `atob`-free base64 decoder matching exact RFC 4648 byte output. */
export function decodeBase64(b64: string): Uint8Array<ArrayBuffer> {
  const len = b64.length;
  if (len === 0) return new Uint8Array(new ArrayBuffer(0));
  let pad = 0;
  if (b64.charCodeAt(len - 1) === 61) pad++;
  if (len > 1 && b64.charCodeAt(len - 2) === 61) pad++;
  const outLen = ((len * 3) >> 2) - pad;
  const out = new Uint8Array(new ArrayBuffer(outLen));
  let o = 0;
  for (let i = 0; i < len; i += 4) {
    const a = B64_LUT[b64.charCodeAt(i) & 127] ?? -1;
    const b = B64_LUT[b64.charCodeAt(i + 1) & 127] ?? -1;
    const cRaw = B64_LUT[b64.charCodeAt(i + 2) & 127] ?? -1;
    const dRaw = B64_LUT[b64.charCodeAt(i + 3) & 127] ?? -1;
    const c = Math.max(cRaw, 0);
    const d = Math.max(dRaw, 0);
    const triplet = (a << 18) | (b << 12) | (c << 6) | d;
    if (o < outLen) out[o++] = (triplet >> 16) & 0xff;
    if (o < outLen) out[o++] = (triplet >> 8) & 0xff;
    if (o < outLen) out[o++] = triplet & 0xff;
  }
  return out;
}

interface CameraKernelWasmExports {
  mem: WebAssembly.Memory;
  view_projection(yaw: number, pitch: number, fovY: number, aspect: number, nearM: number): void;
  invert_mat4(): number;
  transform_vec4(x: number, y: number, z: number, w: number): void;
  apply_jitter(jx: number, jy: number): void;
  build_prev_view_proj(dx: number, dy: number, dz: number, ringRadiusM: number, curH: number): void;
  view_projection_batch(count: number, nearM: number): void;
  invert_mat4_batch(count: number): number;
  transform_batch(count: number): void;
  apply_jitter_batch(count: number, jx: number, jy: number): void;
  build_prev_view_proj_batch(count: number): void;
}

export interface CameraKernel {
  readonly wasmByteLength: number;
  readonly exports: CameraKernelWasmExports;
  readonly scalarInF64: Float64Array;
  readonly scalarOutF64: Float64Array;
  readonly scalarVecOutF64: Float64Array;
  readonly batchSrcF64: Float64Array;
  readonly batchArgsF64: Float64Array;
  readonly batchFlagsI32: Int32Array;
  readonly batchDstF64: Float64Array;
}

let cachedKernel: CameraKernel | null = null;
let compileAttempted = false;
let disabledForTest = false;

/** Compiles and caches the zero-import camera WASM kernel, or returns `null` if unavailable. */
export function getCameraKernel(): CameraKernel | null {
  if (disabledForTest) return null;
  if (compileAttempted) return cachedKernel;
  compileAttempted = true;
  if (typeof WebAssembly === 'undefined') {
    cachedKernel = null;
    return null;
  }
  try {
    const bytes = decodeBase64(CAMERA_KERNEL_WASM_B64);
    if (bytes.byteLength > MAX_SYNC_CAMERA_WASM_BYTES) {
      cachedKernel = null;
      return null;
    }
    const mod = new WebAssembly.Module(bytes);
    if (WebAssembly.Module.imports(mod).length !== 0) {
      cachedKernel = null;
      return null;
    }
    const instance = new WebAssembly.Instance(mod, {});
    const exports = instance.exports as unknown as CameraKernelWasmExports;
    const buf = exports.mem.buffer;
    const f64 = new Float64Array(buf);
    cachedKernel = {
      wasmByteLength: bytes.byteLength,
      exports,
      scalarInF64: f64.subarray(0, 16),
      scalarOutF64: f64.subarray(16, 32),
      scalarVecOutF64: f64.subarray(32, 36),
      batchSrcF64: f64.subarray(128, 128 + MAX_BATCH_MAT4 * 16),
      batchArgsF64: f64.subarray(4224, 4224 + MAX_BATCH_MAT4 * 8),
      batchFlagsI32: new Int32Array(buf, 33792, MAX_BATCH_MAT4),
      batchDstF64: f64.subarray(8192, 8192 + MAX_BATCH_MAT4 * 16),
    };
  } catch {
    cachedKernel = null;
  }
  return cachedKernel;
}

export function writeMat4To(dst: Float64Array, src: Float64Array): void {
  if (src.length === 16) {
    dst.set(src);
    return;
  }
  for (let i = 0; i < 16; i++) dst[i] = src[i] ?? 0;
}

export function readMat4From(src: Float64Array, dst: Float64Array): void {
  if (dst.length === 16) {
    dst.set(src);
    return;
  }
  for (let i = 0; i < 16; i++) dst[i] = src[i] ?? 0;
}

export function isWithinTrigFastRange(x: number): boolean {
  return !Number.isFinite(x) || Math.abs(x) <= TRIG_FAST_RANGE;
}

export function setCameraWasmDisabledForTest(disabled: boolean): void {
  disabledForTest = disabled;
}

export function resetCameraWasmForTest(): void {
  cachedKernel = null;
  compileAttempted = false;
  disabledForTest = false;
}

// Lazy synchronous WebAssembly runtime for @arcward/render vegetation-look CPU mirrors:
// 72-hash 3D foliage clump detail and shared wind gusts, sway offset, and tree flutter
// (issues #162, #736).
//
// `veg-kernel.wasm` is strictly <= 4,096 bytes with zero external imports and fixed 2-page
// (131,072 B) static linear memory (0 memory.grow). Decoded via pure-JS B64_LUT (atob-free)
// with automatic pure-TS fallback when WebAssembly is unavailable or for |angle| >= 1e9.
import type { FoliageClumpResult, ReadonlyVec3 } from '../foliage.ts';
import type { Vec3Tuple, WindUniform } from '../wind.ts';
import { VEG_KERNEL_WASM_B64 } from './bytes.ts';

export const VEG_WASM_BATCH_MAX = 512;

const OFF_BATCH_IN = 1024;
const OFF_BATCH_OUT = 50176;
const OFF_BATCH_STATUS = 82944;

const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_LUT = new Int16Array(128).fill(-1);
for (let i = 0; i < B64_ALPHABET.length; i++) {
  B64_LUT[B64_ALPHABET.charCodeAt(i)] = i;
}

function decodeBase64(b64: string): Uint8Array<ArrayBuffer> {
  let validLen = b64.length;
  while (validLen > 0 && b64.charCodeAt(validLen - 1) === 61) validLen--;
  const out = new Uint8Array(new ArrayBuffer((validLen * 3) >> 2));
  let outIdx = 0;
  let acc = 0;
  let bits = 0;
  for (let i = 0; i < validLen; i++) {
    const code = b64.charCodeAt(i);
    if (code >= 128) continue;
    const val = B64_LUT[code] ?? -1;
    if (val < 0) continue;
    acc = (acc << 6) | val;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[outIdx++] = (acc >> bits) & 0xff;
    }
  }
  return outIdx === out.length ? out : out.subarray(0, outIdx);
}

interface VegKernelExports {
  readonly mem: WebAssembly.Memory;
  clumpBatch(count: number): void;
  windBatch(count: number, w0: number, w1: number, w2: number, w3: number): void;
  windTreeBatch(count: number, mode: number, w0: number, w1: number, w2: number, w3: number): void;
}

interface VegKernelRuntime {
  readonly exports: VegKernelExports;
  readonly f64: Float64Array;
  readonly i32: Int32Array;
}

let cachedBytes: Uint8Array<ArrayBuffer> | null = null;
let cachedModule: WebAssembly.Module | null = null;
let runtime: VegKernelRuntime | null = null;
let wasmUnavailable = false;
let forceFallback = false;

/** Returns the raw compiled `veg-kernel.wasm` bytes (<= 4,096 B). */
export function getVegKernelWasmBytes(): Uint8Array<ArrayBuffer> {
  if (cachedBytes === null) cachedBytes = decodeBase64(VEG_KERNEL_WASM_B64);
  return cachedBytes;
}

/** Compiles and caches the synchronous WebAssembly module, or returns null if unavailable. */
export function getVegKernelWasmModule(): WebAssembly.Module | null {
  if (forceFallback || wasmUnavailable) return null;
  if (cachedModule !== null) return cachedModule;
  try {
    if (typeof WebAssembly !== 'object' || typeof WebAssembly.Module !== 'function') {
      wasmUnavailable = true;
      return null;
    }
    cachedModule = new WebAssembly.Module(getVegKernelWasmBytes());
    return cachedModule;
  } catch {
    wasmUnavailable = true;
    return null;
  }
}

/** Installs a pre-compiled vegetation-look kernel module transferred across workers. */
export function seedVegKernelWasmModule(mod: WebAssembly.Module): void {
  if (cachedModule === null && mod instanceof WebAssembly.Module) {
    cachedModule = mod;
    wasmUnavailable = false;
  }
}

/** Forces pure-TS fallback in unit tests without mutating `globalThis.WebAssembly`. */
export function setVegWasmForceFallbackForTest(force: boolean): void {
  forceFallback = force;
}

/** Resets cached WASM state so unit tests can exercise fresh `WebAssembly === undefined` cold boot. */
export function resetVegWasmRuntimeForTest(): void {
  cachedBytes = null;
  cachedModule = null;
  runtime = null;
  wasmUnavailable = false;
  forceFallback = false;
}

function getRuntime(): VegKernelRuntime | null {
  if (forceFallback || wasmUnavailable) return null;
  if (runtime !== null) return runtime;
  const mod = getVegKernelWasmModule();
  if (mod === null) return null;
  try {
    const instance = new WebAssembly.Instance(mod, {});
    const exports = instance.exports as unknown as VegKernelExports;
    const { buffer } = exports.mem;
    runtime = {
      exports,
      f64: new Float64Array(buffer),
      i32: new Int32Array(buffer),
    };
    return runtime;
  } catch {
    wasmUnavailable = true;
    return null;
  }
}

/** Returns true when the synchronous WAT vegetation-look kernel is active. */
export function isVegWasmAvailable(): boolean {
  return getRuntime() !== null;
}

/** Evaluates a single `foliageClumpDetail` call in WASM, or returns null when unavailable. */
export function foliageClumpDetailWasm(
  baseAlbedo: ReadonlyVec3,
  worldNormal: ReadonlyVec3,
  detailPos: ReadonlyVec3,
  tint: number,
  baseThickness: number,
  distM: number,
): FoliageClumpResult | null {
  const rt = getRuntime();
  if (rt === null) return null;
  const { exports, f64 } = rt;
  const iw = OFF_BATCH_IN >>> 3;
  f64[iw] = baseAlbedo[0];
  f64[iw + 1] = baseAlbedo[1];
  f64[iw + 2] = baseAlbedo[2];
  f64[iw + 3] = worldNormal[0];
  f64[iw + 4] = worldNormal[1];
  f64[iw + 5] = worldNormal[2];
  f64[iw + 6] = detailPos[0];
  f64[iw + 7] = detailPos[1];
  f64[iw + 8] = detailPos[2];
  f64[iw + 9] = tint;
  f64[iw + 10] = baseThickness;
  f64[iw + 11] = distM;
  try {
    exports.clumpBatch(1);
  } catch {
    return null;
  }
  const ow = OFF_BATCH_OUT >>> 3;
  return {
    albedo: [f64[ow] as number, f64[ow + 1] as number, f64[ow + 2] as number],
    normal: [f64[ow + 3] as number, f64[ow + 4] as number, f64[ow + 5] as number],
    clump: f64[ow + 6] as number,
    thickness: f64[ow + 7] as number,
  };
}

/** Chunked batch `foliageClumpDetail` (`<= 512` per call, `in12` = 12 f64/item, `out8` = 8 f64/item). */
export function foliageClumpDetailBatchWasm(
  in12: Float64Array,
  count: number,
  out8: Float64Array,
): boolean {
  if (!Number.isSafeInteger(count) || count <= 0) return false;
  if (in12.length < count * 12 || out8.length < count * 8) return false;
  const rt = getRuntime();
  if (rt === null) return false;
  const { exports, f64 } = rt;
  const inBase = OFF_BATCH_IN >>> 3;
  const outBase = OFF_BATCH_OUT >>> 3;
  try {
    for (let start = 0; start < count; start += VEG_WASM_BATCH_MAX) {
      const chunk = Math.min(VEG_WASM_BATCH_MAX, count - start);
      f64.set(in12.subarray(start * 12, (start + chunk) * 12), inBase);
      exports.clumpBatch(chunk);
      out8.set(f64.subarray(outBase, outBase + chunk * 8), start * 8);
    }
  } catch {
    return false;
  }
  return true;
}

/** Evaluates a single `windAt` call into `out` via WASM, returning false if unavailable. */
export function windAtWasm(
  worldS: number,
  worldU: number,
  wind: WindUniform,
  out: Vec3Tuple,
): boolean {
  const rt = getRuntime();
  if (rt === null) return false;
  const { exports, f64 } = rt;
  const iw = OFF_BATCH_IN >>> 3;
  f64[iw] = worldS;
  f64[iw + 1] = worldU;
  try {
    exports.windBatch(1, wind[0], wind[1], wind[2], wind[3]);
  } catch {
    return false;
  }
  const ow = OFF_BATCH_OUT >>> 3;
  out[0] = f64[ow] as number;
  out[1] = f64[ow + 1] as number;
  out[2] = f64[ow + 2] as number;
  return true;
}

/** Chunked batch `windAt` (`<= 512` per call, `inSU` = 2 f64/item, `out3` = 3 f64/item). */
export function windAtBatchWasm(
  inSU: Float64Array,
  wind: WindUniform,
  count: number,
  out3: Float64Array,
): boolean {
  if (!Number.isSafeInteger(count) || count <= 0) return false;
  if (inSU.length < count * 2 || out3.length < count * 3) return false;
  const rt = getRuntime();
  if (rt === null) return false;
  const { exports, f64 } = rt;
  const inBase = OFF_BATCH_IN >>> 3;
  const outBase = OFF_BATCH_OUT >>> 3;
  const w0 = wind[0];
  const w1 = wind[1];
  const w2 = wind[2];
  const w3 = wind[3];
  try {
    for (let start = 0; start < count; start += VEG_WASM_BATCH_MAX) {
      const chunk = Math.min(VEG_WASM_BATCH_MAX, count - start);
      f64.set(inSU.subarray(start * 2, (start + chunk) * 2), inBase);
      exports.windBatch(chunk, w0, w1, w2, w3);
      out3.set(f64.subarray(outBase, outBase + chunk * 3), start * 3);
    }
  } catch {
    return false;
  }
  return true;
}

/** Evaluates a single `windOffset` call into `out` via WASM, returning false on fallback/unavailable. */
export function windOffsetWasm(
  worldS: number,
  worldU: number,
  worldH: number,
  stiffness: number,
  phase: number,
  wind: WindUniform,
  out: Vec3Tuple,
): boolean {
  const rt = getRuntime();
  if (rt === null) return false;
  const flex = Number.isFinite(stiffness)
    ? stiffness <= 0
      ? 1
      : stiffness >= 1
        ? 0
        : 1 - stiffness
    : 0;
  if (flex <= 0) {
    out[0] = 0;
    out[1] = 0;
    out[2] = 0;
    return true;
  }
  const { exports, f64, i32 } = rt;
  const iw = OFF_BATCH_IN >>> 3;
  f64[iw] = worldS;
  f64[iw + 1] = worldU;
  f64[iw + 4] = worldH;
  f64[iw + 5] = flex;
  f64[iw + 7] = phase;
  try {
    exports.windTreeBatch(1, 1, wind[0], wind[1], wind[2], wind[3]);
  } catch {
    return false;
  }
  if (i32[OFF_BATCH_STATUS >>> 2] === 0) return false;
  const ow = OFF_BATCH_OUT >>> 3;
  out[0] = f64[ow] as number;
  out[1] = f64[ow + 1] as number;
  out[2] = f64[ow + 2] as number;
  return true;
}

/** Evaluates a single `windTreeDisplacement` call into `out` via WASM, returning false on fallback. */
export function windTreeDisplacementWasm(
  worldS: number,
  worldU: number,
  localX: number,
  localY: number,
  localZ: number,
  swayWeight: number,
  isLeaf: number,
  phase: number,
  wind: WindUniform,
  out: Vec3Tuple,
): boolean {
  const rt = getRuntime();
  if (rt === null) return false;
  const { exports, f64, i32 } = rt;
  const iw = OFF_BATCH_IN >>> 3;
  f64[iw] = worldS;
  f64[iw + 1] = worldU;
  f64[iw + 2] = localX;
  f64[iw + 3] = localY;
  f64[iw + 4] = localZ;
  f64[iw + 5] = swayWeight;
  f64[iw + 6] = isLeaf;
  f64[iw + 7] = phase;
  try {
    exports.windTreeBatch(1, 0, wind[0], wind[1], wind[2], wind[3]);
  } catch {
    return false;
  }
  if (i32[OFF_BATCH_STATUS >>> 2] === 0) return false;
  const ow = OFF_BATCH_OUT >>> 3;
  out[0] = f64[ow] as number;
  out[1] = f64[ow + 1] as number;
  out[2] = f64[ow + 2] as number;
  return true;
}

/** Chunked batch `windTreeDisplacement` (`<= 512` per call, `in8` = 8 f64/item, `out3` = 3 f64/item). */
export function windTreeDisplacementBatchWasm(
  in8: Float64Array,
  wind: WindUniform,
  count: number,
  out3: Float64Array,
  fallbackFn?: (
    worldS: number,
    worldU: number,
    lx: number,
    ly: number,
    lz: number,
    sway: number,
    isLeaf: number,
    phase: number,
    wind: WindUniform,
    out: Vec3Tuple,
  ) => Vec3Tuple,
): boolean {
  if (!Number.isSafeInteger(count) || count <= 0) return false;
  if (in8.length < count * 8 || out3.length < count * 3) return false;
  const rt = getRuntime();
  if (rt === null) return false;
  const { exports, f64, i32 } = rt;
  const inBase = OFF_BATCH_IN >>> 3;
  const outBase = OFF_BATCH_OUT >>> 3;
  const stBase = OFF_BATCH_STATUS >>> 2;
  const w0 = wind[0];
  const w1 = wind[1];
  const w2 = wind[2];
  const w3 = wind[3];
  const scratch: Vec3Tuple = [0, 0, 0];

  try {
    for (let start = 0; start < count; start += VEG_WASM_BATCH_MAX) {
      const chunk = Math.min(VEG_WASM_BATCH_MAX, count - start);
      f64.set(in8.subarray(start * 8, (start + chunk) * 8), inBase);
      exports.windTreeBatch(chunk, 0, w0, w1, w2, w3);
      out3.set(f64.subarray(outBase, outBase + chunk * 3), start * 3);
      for (let i = 0; i < chunk; i++) {
        if (i32[stBase + i] === 0) {
          if (!fallbackFn) return false;
          const idx = start + i;
          const b = idx * 8;
          fallbackFn(
            in8[b] as number,
            in8[b + 1] as number,
            in8[b + 2] as number,
            in8[b + 3] as number,
            in8[b + 4] as number,
            in8[b + 5] as number,
            in8[b + 6] as number,
            in8[b + 7] as number,
            wind,
            scratch,
          );
          out3[idx * 3] = scratch[0];
          out3[idx * 3 + 1] = scratch[1];
          out3[idx * 3 + 2] = scratch[2];
        }
      }
    }
  } catch {
    return false;
  }
  return true;
}

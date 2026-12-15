// Lazy synchronous WebAssembly bridge and `atob`-free decoder for `bakeHorizonOcclusionCpu`
// (`packages/render/src/ambient/wasm/horizon-kernel.wat`, #736).
//
// `horizon-kernel.wasm` is 1,185 bytes (<= 4,096 B) with zero external imports so
// `new WebAssembly.Module` compiles synchronously on main threads, Workers, and Node.
// Restricted runtimes (`workerd`, missing `WebAssembly`, or forced test fallback) fall back to TS.
import { createWasmIdleController, RENDER_WASM_TIER1_IDLE_MS } from '../../wasm-idle.ts';
import { HORIZON_KERNEL_WASM_B64 } from './bytes.ts';

interface HorizonKernelExports {
  readonly mem: WebAssembly.Memory;
  bakeHorizon(
    srcW: number,
    srcH: number,
    steps: number,
    border: number,
    outW: number,
    outH: number,
    gain: number,
    isBytes: number,
    offsetsPtr: number,
    rDistPtr: number,
    heightsPtr: number,
    outPtr: number,
  ): void;
}

interface HorizonWasmRuntime {
  readonly exports: HorizonKernelExports;
  buf: ArrayBuffer;
  u8: Uint8Array;
  i32: Int32Array;
  f32: Float32Array;
  f64: Float64Array;
  lastSteps: number;
  lastTexel: number;
}

const OFFSETS_PTR = 0; // 8 * 30 * 2 * 4 = 1,920 bytes
const RDIST_PTR = 2048; // 30 * 8 = 240 bytes
const HEIGHTS_PTR = 4096; // 8-byte aligned
const WASM_PAGE_BYTES = 65_536;
const MAX_WASM_BYTES = 256 * 1024 * 1024;
const HORIZON_DIRECTIONS = 8;

// Pure-JS Base64 LUT (atob-free, safe across Web Workers, Node, and restricted runtimes).
const B64_LUT = /* @__PURE__ */ (() => {
  const lut = new Int16Array(128).fill(-1);
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < chars.length; i++) {
    lut[chars.charCodeAt(i)] = i;
  }
  return lut;
})();

function decodeBase64(b64: string): Uint8Array<ArrayBuffer> {
  const cleanLen = b64.endsWith('==')
    ? b64.length - 2
    : b64.endsWith('=')
      ? b64.length - 1
      : b64.length;
  const outLen = (cleanLen * 3) >> 2;
  const out = new Uint8Array(new ArrayBuffer(outLen));
  let o = 0;
  for (let i = 0; i < cleanLen; i += 4) {
    const c0 = B64_LUT[b64.charCodeAt(i)] ?? 0;
    const c1 = B64_LUT[b64.charCodeAt(i + 1)] ?? 0;
    const has2 = i + 2 < cleanLen;
    const has3 = i + 3 < cleanLen;
    const c2 = has2 ? (B64_LUT[b64.charCodeAt(i + 2)] ?? 0) : 0;
    const c3 = has3 ? (B64_LUT[b64.charCodeAt(i + 3)] ?? 0) : 0;
    out[o++] = (c0 << 2) | (c1 >> 4);
    if (has2 && o < outLen) out[o++] = ((c1 & 15) << 4) | (c2 >> 2);
    if (has3 && o < outLen) out[o++] = ((c2 & 3) << 6) | c3;
  }
  return out;
}

let cachedModule: WebAssembly.Module | null = null;
let cachedRuntime: HorizonWasmRuntime | null | undefined;
let forceFallback = false;

const idleCtrl = createWasmIdleController(() => {
  cachedRuntime = undefined;
}, RENDER_WASM_TIER1_IDLE_MS);

/** Releases the horizon WASM instance while keeping the compiled Module cached. */
export function disposeHorizonWasmInstance(): void {
  idleCtrl.dispose();
}

/** Forces pure-TypeScript fallback (parity testing). */
export function setHorizonWasmFallbackForTest(fallback: boolean): void {
  forceFallback = fallback;
}

/** Clears cached WASM instance (for `WebAssembly = undefined` / `Module`-throw tests). */
export function resetHorizonWasmForTest(): void {
  idleCtrl.clear();
  cachedModule = null;
  cachedRuntime = undefined;
}

/** Reports whether the synchronous WASM horizon kernel compiled and initialized cleanly. */
export function isHorizonWasmActive(): boolean {
  return getRuntime() !== null;
}

function getRuntime(): HorizonWasmRuntime | null {
  if (forceFallback) return null;
  if (cachedRuntime !== undefined) {
    if (cachedRuntime !== null) idleCtrl.touch();
    return cachedRuntime;
  }
  if (typeof WebAssembly !== 'object' || typeof WebAssembly?.Module !== 'function') {
    cachedRuntime = null;
    return null;
  }
  try {
    if (!cachedModule) {
      cachedModule = new WebAssembly.Module(decodeBase64(HORIZON_KERNEL_WASM_B64));
    }
    const inst = new WebAssembly.Instance(cachedModule);
    const exports = inst.exports as unknown as HorizonKernelExports;
    if (!exports?.mem || typeof exports.bakeHorizon !== 'function') {
      cachedRuntime = null;
      return null;
    }
    const buf = exports.mem.buffer;
    cachedRuntime = {
      exports,
      buf,
      u8: new Uint8Array(buf),
      i32: new Int32Array(buf),
      f32: new Float32Array(buf),
      f64: new Float64Array(buf),
      lastSteps: -1,
      lastTexel: Number.NaN,
    };
    idleCtrl.touch();
    return cachedRuntime;
  } catch {
    cachedRuntime = null;
    return null;
  }
}

function refreshViews(rt: HorizonWasmRuntime): void {
  const curBuf = rt.exports.mem.buffer;
  if (curBuf !== rt.buf) {
    rt.buf = curBuf;
    rt.u8 = new Uint8Array(curBuf);
    rt.i32 = new Int32Array(curBuf);
    rt.f32 = new Float32Array(curBuf);
    rt.f64 = new Float64Array(curBuf);
  }
}

function ensureBytes(rt: HorizonWasmRuntime, totalBytes: number): boolean {
  if (!Number.isSafeInteger(totalBytes) || totalBytes < 0 || totalBytes > MAX_WASM_BYTES) {
    return false;
  }
  refreshViews(rt);
  const curBytes = rt.buf.byteLength;
  if (totalBytes <= curBytes) return true;
  const neededPages = Math.ceil((totalBytes - curBytes) / WASM_PAGE_BYTES);
  try {
    rt.exports.mem.grow(neededPages);
  } catch {
    return false;
  }
  refreshViews(rt);
  return rt.buf.byteLength >= totalBytes;
}

function align8(n: number): number {
  return (n + 7) & ~7;
}

/**
 * Executes `bakeHorizonOcclusionCpu` inside the WASM kernel with zero per-call heap allocations.
 * Returns `true` when computed into `target`, or `false` to fall back cleanly to TypeScript.
 */
export function bakeHorizonOcclusionWasm(
  heights: ArrayLike<number>,
  srcW: number,
  srcH: number,
  safeTexel: number,
  steps: number,
  gain: number,
  border: number,
  outW: number,
  outH: number,
  dirCos: Float64Array,
  dirSin: Float64Array,
  target: Float32Array | Uint8Array,
): boolean {
  const rt = getRuntime();
  if (!rt) return false;
  if (!heights || typeof heights.length !== 'number' || heights.length < srcW * srcH) {
    return false;
  }
  const isBytes = target instanceof Uint8Array;
  if (!isBytes && !(target instanceof Float32Array)) return false;

  const gridLen = srcW * srcH;
  const outLen = outW * outH;
  if (!Number.isSafeInteger(gridLen) || !Number.isSafeInteger(outLen) || target.length < outLen) {
    return false;
  }
  if (outLen === 0 || srcW <= 0 || srcH <= 0 || steps <= 0) return true;
  if (steps > 32) return false;

  const heightsBytes = gridLen * 8;
  const outPtr = align8(HEIGHTS_PTR + heightsBytes);
  const outBytes = isBytes ? outLen : outLen * 4;
  const totalBytes = outPtr + outBytes;
  if (!ensureBytes(rt, totalBytes)) return false;

  if (rt.lastSteps !== steps || rt.lastTexel !== safeTexel) {
    const offBaseI32 = OFFSETS_PTR >>> 2;
    const rDistBaseF64 = RDIST_PTR >>> 3;
    const i32 = rt.i32;
    const f64 = rt.f64;
    let p = offBaseI32;
    let r = 1;
    for (let s = 0; s < steps; s++) {
      for (let k = 0; k < HORIZON_DIRECTIONS; k++) {
        i32[p + k] = Math.round((dirCos[k] ?? 1) * r);
        i32[p + HORIZON_DIRECTIONS + k] = Math.round((dirSin[k] ?? 0) * r);
      }
      p += HORIZON_DIRECTIONS * 2;
      f64[rDistBaseF64 + s] = r * safeTexel;
      r *= 2;
    }
    rt.lastSteps = steps;
    rt.lastTexel = safeTexel;
  }

  const hBaseF64 = HEIGHTS_PTR >>> 3;
  if (heights instanceof Float64Array || heights instanceof Float32Array) {
    rt.f64.set(heights.length === gridLen ? heights : heights.subarray(0, gridLen), hBaseF64);
  } else {
    const f64 = rt.f64;
    for (let i = 0; i < gridLen; i++) {
      const v = heights[i];
      f64[hBaseF64 + i] = typeof v === 'number' ? v : Number.NaN;
    }
  }

  rt.exports.bakeHorizon(
    srcW,
    srcH,
    steps,
    border,
    outW,
    outH,
    gain,
    isBytes ? 1 : 0,
    OFFSETS_PTR,
    RDIST_PTR,
    HEIGHTS_PTR,
    outPtr,
  );

  if (isBytes) {
    target.set(rt.u8.subarray(outPtr, outPtr + outLen));
  } else {
    const outF32 = outPtr >>> 2;
    target.set(rt.f32.subarray(outF32, outF32 + outLen));
  }
  return true;
}

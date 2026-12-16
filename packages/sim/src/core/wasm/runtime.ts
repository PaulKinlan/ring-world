// Synchronous zero-import WAT/WASM runtime bridge & base64 decoder for `@arcward/sim/core`
// (`packages/sim/src/core/{pos.ts,path.ts,look.ts}`, Refs #736).
//
// `core-math-kernel.wasm` is <= 4,096 B with zero host imports and static 1-page memory
// (`0` `memory.grow`), compiling synchronously in browser main threads, Web Workers, and Node
// while degrading cleanly to pure TypeScript when Wasm compilation is disabled/unavailable.
import { CORE_MATH_KERNEL_WASM_B64 } from './bytes.ts';

/** Maximum batch size supported inside `core-math-kernel` static 1-page buffers. */
export const CORE_WASM_MAX_BATCH = 512;

export interface CoreMathKernelExports {
  readonly mem: WebAssembly.Memory;
  wrapPos(ts0: number, s: number, C: number): void;
  deltaPosS(aTs0: number, aS: number, bTs0: number, bS: number, C: number): number;
  wrapAngle(a: number): number;
  clampPitch(p: number, limit: number): number;
  evalPathSegment(
    t: number,
    aAtS: number,
    aTs0: number,
    aS: number,
    aU: number,
    aH: number,
    aYaw: number,
    aPitch: number,
    bAtS: number,
    bTs0: number,
    bS: number,
    bU: number,
    bH: number,
    bYaw: number,
    bPitch: number,
    C: number,
    pitchLimit: number,
  ): void;
  wrapPosBatch(count: number, C: number): void;
  wrapAngleBatch(count: number): void;
  integrateLookBatch(
    count: number,
    yaw0: number,
    pitch0: number,
    radPerPx: number,
    pitchLimit: number,
  ): void;
  evalPathTrajectoryBatch(
    kfCount: number,
    tStart: number,
    dtS: number,
    stepCount: number,
    C: number,
    pitchLimit: number,
  ): void;
}

export interface CoreMathWasmRuntime {
  readonly byteLength: number;
  readonly exports: CoreMathKernelExports;
  readonly in0: Float64Array;
  readonly in1: Float64Array;
  readonly in2: Float64Array;
  readonly in3: Float64Array;
  readonly in4: Float64Array;
  readonly in5: Float64Array;
  readonly in6: Float64Array;
  readonly out0: Float64Array;
  readonly out1: Float64Array;
  readonly out2: Float64Array;
  readonly out3: Float64Array;
  readonly out4: Float64Array;
  readonly out5: Float64Array;
}

const B64_LUT = /* @__PURE__ */ (() => {
  const lut = new Int16Array(128).fill(-1);
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < chars.length; i++) {
    lut[chars.charCodeAt(i)] = i;
  }
  return lut;
})();

/** Pure-JS `atob`-free base64 decoder for synchronous Wasm instantiation. */
export function decodeCoreKernelBase64(b64: string): Uint8Array<ArrayBuffer> {
  const clean = b64.replace(/=+$/u, '');
  const out = new Uint8Array(new ArrayBuffer((clean.length * 3) >> 2));
  let p = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const a = B64_LUT[clean.charCodeAt(i)] ?? 0;
    const b = B64_LUT[clean.charCodeAt(i + 1)] ?? 0;
    const c = i + 2 < clean.length ? (B64_LUT[clean.charCodeAt(i + 2)] ?? 0) : 0;
    const d = i + 3 < clean.length ? (B64_LUT[clean.charCodeAt(i + 3)] ?? 0) : 0;
    const v = (a << 18) | (b << 12) | (c << 6) | d;
    out[p++] = (v >>> 16) & 0xff;
    if (i + 2 < clean.length) out[p++] = (v >>> 8) & 0xff;
    if (i + 3 < clean.length) out[p++] = v & 0xff;
  }
  return out;
}

export const CORE_MATH_WASM_IDLE_MS = 1000;

let cachedModule: WebAssembly.Module | null = null;
let cachedRuntime: CoreMathWasmRuntime | null | undefined;
let cachedBuffer: ArrayBufferLike | null = null;
let forceTsFallback = false;
let idleTimer: ReturnType<typeof setTimeout> | null = null;

function clearIdleTimer(): void {
  if (idleTimer !== null) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
}

function touchIdleTimer(): void {
  clearIdleTimer();
  if (typeof setTimeout !== 'function') return;
  const next = setTimeout(() => {
    idleTimer = null;
    disposeCoreMathWasmInstance();
  }, CORE_MATH_WASM_IDLE_MS);
  if (typeof next === 'object' && next !== null && 'unref' in next) {
    (next as { unref?: () => void }).unref?.();
  }
  idleTimer = next;
}

/** Releases the live 64 KiB linear memory instance on idle while retaining the compiled Module. */
export function disposeCoreMathWasmInstance(): void {
  clearIdleTimer();
  cachedRuntime = undefined;
  cachedBuffer = null;
}

/** Clears cached Module and instance state cleanly for unit tests. */
export function resetCoreMathWasmCacheForTests(): void {
  clearIdleTimer();
  forceTsFallback = false;
  cachedModule = null;
  cachedRuntime = undefined;
  cachedBuffer = null;
}

/** Forces pure-TS fallback (used for differential & fallback testing). */
export function setForceCoreTsFallback(fallback: boolean): void {
  forceTsFallback = Boolean(fallback);
}

export function isCoreWasmActive(): boolean {
  return getCoreMathWasmRuntime() !== null;
}

function bindRuntimeViews(exports: CoreMathKernelExports, byteLength: number): CoreMathWasmRuntime {
  const buf = exports.mem.buffer;
  cachedBuffer = buf;
  return {
    byteLength,
    exports,
    in0: new Float64Array(buf, 512, CORE_WASM_MAX_BATCH),
    in1: new Float64Array(buf, 4608, CORE_WASM_MAX_BATCH),
    in2: new Float64Array(buf, 8704, CORE_WASM_MAX_BATCH),
    in3: new Float64Array(buf, 12800, CORE_WASM_MAX_BATCH),
    in4: new Float64Array(buf, 16896, CORE_WASM_MAX_BATCH),
    in5: new Float64Array(buf, 20992, CORE_WASM_MAX_BATCH),
    in6: new Float64Array(buf, 25088, CORE_WASM_MAX_BATCH),
    out0: new Float64Array(buf, 29184, CORE_WASM_MAX_BATCH),
    out1: new Float64Array(buf, 33280, CORE_WASM_MAX_BATCH),
    out2: new Float64Array(buf, 37376, CORE_WASM_MAX_BATCH),
    out3: new Float64Array(buf, 41472, CORE_WASM_MAX_BATCH),
    out4: new Float64Array(buf, 45568, CORE_WASM_MAX_BATCH),
    out5: new Float64Array(buf, 49664, CORE_WASM_MAX_BATCH),
  };
}

/**
 * Returns the cached synchronous `core-math-kernel.wasm` runtime, or `null` if forced off
 * or synchronous Wasm compilation is unavailable in this host environment.
 */
export function getCoreMathWasmRuntime(): CoreMathWasmRuntime | null {
  if (forceTsFallback) return null;
  if (cachedRuntime !== undefined) {
    if (cachedRuntime !== null) {
      if (cachedRuntime.exports.mem.buffer !== cachedBuffer) {
        cachedRuntime = bindRuntimeViews(cachedRuntime.exports, cachedRuntime.byteLength);
      }
      touchIdleTimer();
    }
    return cachedRuntime;
  }
  if (typeof WebAssembly !== 'object' || typeof WebAssembly.Module !== 'function') {
    cachedRuntime = null;
    return null;
  }
  try {
    const bytes = decodeCoreKernelBase64(CORE_MATH_KERNEL_WASM_B64);
    if (!cachedModule) {
      cachedModule = new WebAssembly.Module(bytes);
    }
    const inst = new WebAssembly.Instance(cachedModule);
    const exports = inst.exports as unknown as CoreMathKernelExports;
    cachedRuntime = bindRuntimeViews(exports, bytes.byteLength);
    touchIdleTimer();
    return cachedRuntime;
  } catch {
    cachedRuntime = null;
    return null;
  }
}

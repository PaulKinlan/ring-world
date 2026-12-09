// Synchronous zero-import WAT/WASM runtime bridge & base64 decoder for `@arcward/sim/atlas`
// (`packages/sim/src/atlas/{atlas.ts,snap.ts}`, Refs #736).
//
// `atlas-kernel.wasm` is <= 4,096 B with zero host imports and static 1-page memory
// (`0` `memory.grow`), compiling synchronously in browser main threads, Web Workers, and Node
// while degrading cleanly to pure TypeScript when Wasm compilation is unavailable/disabled.
import { ATLAS_KERNEL_WASM_B64 } from './bytes.ts';

/** Maximum candidate batch size supported inside `atlas-kernel` static 1-page buffers. */
export const ATLAS_WASM_MAX_BATCH = 512;

export interface AtlasKernelExports {
  readonly mem: WebAssembly.Memory;
  surveySnapQueryRadiusM(hitDistM: number): number;
  withinArrivalHeight(footH: number, featH: number, sizeM: number): number;
  surveySnapQueryRadiusBatch(count: number): void;
  withinArrivalHeightBatch(count: number, footH: number): number;
  projectFeaturesBatch(
    count: number,
    oTs0: number,
    oS: number,
    oU: number,
    oH: number,
    C: number,
  ): void;
  snapFeatureBatch(
    count: number,
    oTs0: number,
    oS: number,
    oU: number,
    oH: number,
    dir0: number,
    dir1: number,
    dir2: number,
    C: number,
    hasHitLimit: number,
    hitDistM: number,
    snapRad: number,
  ): number;
}

export interface AtlasWasmRuntime {
  readonly byteLength: number;
  readonly exports: AtlasKernelExports;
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
  readonly outMask: Uint8Array;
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
export function decodeAtlasKernelBase64(b64: string): Uint8Array<ArrayBuffer> {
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

let cachedRuntime: AtlasWasmRuntime | null | undefined;
let cachedBuffer: ArrayBufferLike | null = null;
let forceTsFallback = false;

/** Forces pure-TS fallback (used for differential & fallback testing). */
export function setForceAtlasTsFallback(fallback: boolean): void {
  forceTsFallback = Boolean(fallback);
}

export function isAtlasWasmActive(): boolean {
  return getAtlasWasmRuntime() !== null;
}

function bindRuntimeViews(exports: AtlasKernelExports, byteLength: number): AtlasWasmRuntime {
  const buf = exports.mem.buffer;
  cachedBuffer = buf;
  return {
    byteLength,
    exports,
    in0: new Float64Array(buf, 512, ATLAS_WASM_MAX_BATCH),
    in1: new Float64Array(buf, 4608, ATLAS_WASM_MAX_BATCH),
    in2: new Float64Array(buf, 8704, ATLAS_WASM_MAX_BATCH),
    in3: new Float64Array(buf, 12800, ATLAS_WASM_MAX_BATCH),
    in4: new Float64Array(buf, 16896, ATLAS_WASM_MAX_BATCH),
    in5: new Float64Array(buf, 20992, ATLAS_WASM_MAX_BATCH),
    in6: new Float64Array(buf, 25088, ATLAS_WASM_MAX_BATCH),
    out0: new Float64Array(buf, 29184, ATLAS_WASM_MAX_BATCH),
    out1: new Float64Array(buf, 33280, ATLAS_WASM_MAX_BATCH),
    out2: new Float64Array(buf, 37376, ATLAS_WASM_MAX_BATCH),
    out3: new Float64Array(buf, 41472, ATLAS_WASM_MAX_BATCH),
    out4: new Float64Array(buf, 45568, ATLAS_WASM_MAX_BATCH),
    outMask: new Uint8Array(buf, 49664, ATLAS_WASM_MAX_BATCH),
  };
}

/**
 * Returns the cached synchronous `atlas-kernel.wasm` runtime, or `null` if forced off
 * or synchronous Wasm compilation is unavailable in this host environment.
 */
export function getAtlasWasmRuntime(): AtlasWasmRuntime | null {
  if (forceTsFallback) return null;
  if (cachedRuntime !== undefined) {
    if (cachedRuntime !== null && cachedRuntime.exports.mem.buffer !== cachedBuffer) {
      cachedRuntime = bindRuntimeViews(cachedRuntime.exports, cachedRuntime.byteLength);
    }
    return cachedRuntime;
  }
  if (typeof WebAssembly !== 'object' || typeof WebAssembly.Module !== 'function') {
    cachedRuntime = null;
    return null;
  }
  try {
    const bytes = decodeAtlasKernelBase64(ATLAS_KERNEL_WASM_B64);
    const mod = new WebAssembly.Module(bytes);
    const inst = new WebAssembly.Instance(mod);
    const exports = inst.exports as unknown as AtlasKernelExports;
    cachedRuntime = bindRuntimeViews(exports, bytes.byteLength);
    return cachedRuntime;
  } catch {
    cachedRuntime = null;
    return null;
  }
}

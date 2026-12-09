// Synchronous zero-import WAT/WASM runtime bridge & base64 decoder for `@arcward/sim`
// survey arch geometry & ray-sweep acceleration (`packages/sim/src/survey`).
//
// `arch-kernel.wasm` is <= 4,096 B with zero host imports and static 1-page memory
// (`0` `memory.grow`), so `new WebAssembly.Module` compiles synchronously on browser
// main threads, Web Workers, and Node while falling back cleanly to pure TypeScript
// where WebAssembly compilation is unavailable or disabled.
import { ARCH_KERNEL_WASM_B64 } from './bytes.ts';

/** Maximum ray batch size supported inside `arch-kernel` static 1-page buffers. */
export const ARCH_WASM_MAX_BATCH = 512;

export interface ArchKernelExports {
  readonly mem: WebAssembly.Memory;
  viewDirection(yaw: number, pitch: number): void;
  bandRaySpan(u0: number, du: number, halfW: number, maxDistM: number): number;
  intersectRingArch(
    R: number,
    W: number,
    C: number,
    ts0: number,
    s: number,
    u: number,
    h: number,
    dir0: number,
    dir1: number,
    dir2: number,
    minDistM: number,
  ): number;
  viewDirectionBatch(count: number): void;
  bandRaySpanBatch(count: number, halfW: number, maxDistM: number): number;
  intersectRingArchBatch(count: number, R: number, W: number, C: number, minDistM: number): number;
  sweepArchYawPitchBatch(
    count: number,
    R: number,
    W: number,
    C: number,
    ts0: number,
    s: number,
    u: number,
    h: number,
    minDistM: number,
    sectorSize: number,
    alongCount: number,
    maxAbsJ: number,
  ): number;
}

export interface ArchWasmRuntime {
  readonly byteLength: number;
  readonly exports: ArchKernelExports;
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
  readonly outI: Int32Array;
  readonly outJ: Int32Array;
  readonly outHit: Uint8Array;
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
export function decodeArchKernelBase64(b64: string): Uint8Array<ArrayBuffer> {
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

let cachedRuntime: ArchWasmRuntime | null | undefined;
let cachedBuffer: ArrayBufferLike | null = null;
let forceTsFallback = false;

/** Forces pure-TS fallback (used for differential & fallback testing). */
export function setForceArchTsFallback(fallback: boolean): void {
  forceTsFallback = Boolean(fallback);
}

export function isArchWasmActive(): boolean {
  return getArchWasmRuntime() !== null;
}

function bindRuntimeViews(exports: ArchKernelExports, byteLength: number): ArchWasmRuntime {
  const buf = exports.mem.buffer;
  cachedBuffer = buf;
  return {
    byteLength,
    exports,
    in0: new Float64Array(buf, 512, ARCH_WASM_MAX_BATCH),
    in1: new Float64Array(buf, 4608, ARCH_WASM_MAX_BATCH),
    in2: new Float64Array(buf, 8704, ARCH_WASM_MAX_BATCH),
    in3: new Float64Array(buf, 12800, ARCH_WASM_MAX_BATCH),
    in4: new Float64Array(buf, 16896, ARCH_WASM_MAX_BATCH),
    in5: new Float64Array(buf, 20992, ARCH_WASM_MAX_BATCH),
    in6: new Float64Array(buf, 25088, ARCH_WASM_MAX_BATCH),
    out0: new Float64Array(buf, 29184, ARCH_WASM_MAX_BATCH),
    out1: new Float64Array(buf, 33280, ARCH_WASM_MAX_BATCH),
    out2: new Float64Array(buf, 37376, ARCH_WASM_MAX_BATCH),
    out3: new Float64Array(buf, 41472, ARCH_WASM_MAX_BATCH),
    out4: new Float64Array(buf, 45568, ARCH_WASM_MAX_BATCH),
    out5: new Float64Array(buf, 49664, ARCH_WASM_MAX_BATCH),
    outI: new Int32Array(buf, 53760, ARCH_WASM_MAX_BATCH),
    outJ: new Int32Array(buf, 55808, ARCH_WASM_MAX_BATCH),
    outHit: new Uint8Array(buf, 57856, ARCH_WASM_MAX_BATCH),
  };
}

/**
 * Returns the cached synchronous `arch-kernel.wasm` runtime, or `null` if forced off or
 * synchronous Wasm instantiation is unavailable in this host environment.
 */
export function getArchWasmRuntime(): ArchWasmRuntime | null {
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
    const bytes = decodeArchKernelBase64(ARCH_KERNEL_WASM_B64);
    const mod = new WebAssembly.Module(bytes);
    const inst = new WebAssembly.Instance(mod);
    const exports = inst.exports as unknown as ArchKernelExports;
    cachedRuntime = bindRuntimeViews(exports, bytes.byteLength);
    return cachedRuntime;
  } catch {
    cachedRuntime = null;
    return null;
  }
}

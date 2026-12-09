// Zero-import synchronous WebAssembly runtime bridge for RimMeteorsPass (#736).
// Environments blocking runtime Wasm compilation or disabling WebAssembly fall back cleanly to TS.
import { RIM_METEORS_KERNEL_WASM_B64 } from './bytes.ts';

export const RIM_METEORS_WASM_MAX_ACTIVE = 512;

const OUT_OFFSET = 256;
const OUT_INSTANCE_FLOATS = 12;

interface RimMeteorsKernelExports {
  readonly mem: WebAssembly.Memory;
  packRimMeteors(seedU32: number, safeT: number, skyGain: number, maxActive: number): number;
}

export interface RimMeteorsWasmRuntime {
  readonly exports: RimMeteorsKernelExports;
  readonly outInstances: Float32Array;
}

const B64_LUT = (() => {
  const lut = new Int16Array(128).fill(-1);
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < chars.length; i++) {
    lut[chars.charCodeAt(i)] = i;
  }
  return lut;
})();

export function decodeRimMeteorsWasmBase64(b64: string): Uint8Array<ArrayBuffer> {
  let end = b64.length;
  while (end > 0 && b64.charCodeAt(end - 1) === 61) end--;
  const out = new Uint8Array(new ArrayBuffer((end * 3) >>> 2));
  let p = 0;
  for (let i = 0; i < end; ) {
    const a = B64_LUT[b64.charCodeAt(i++) & 127] ?? -1;
    const b = B64_LUT[b64.charCodeAt(i++) & 127] ?? -1;
    const c = i < end ? (B64_LUT[b64.charCodeAt(i++) & 127] ?? -1) : -1;
    const d = i < end ? (B64_LUT[b64.charCodeAt(i++) & 127] ?? -1) : -1;
    if (a < 0 || b < 0) break;
    out[p++] = (a << 2) | (b >> 4);
    if (c >= 0) out[p++] = ((b & 15) << 4) | (c >> 2);
    if (d >= 0) out[p++] = ((c & 3) << 6) | d;
  }
  return out.subarray(0, p) as Uint8Array<ArrayBuffer>;
}

let cachedBytes: Uint8Array<ArrayBuffer> | null = null;
let cachedRuntime: RimMeteorsWasmRuntime | null | undefined;
let forceTsFallback = false;

export function getRimMeteorsWasmBytes(): Uint8Array<ArrayBuffer> {
  if (!cachedBytes) {
    cachedBytes = decodeRimMeteorsWasmBase64(RIM_METEORS_KERNEL_WASM_B64);
  }
  return cachedBytes;
}

export function setForceRimMeteorsWasmFallback(fallback: boolean): void {
  forceTsFallback = fallback;
}

export function resetRimMeteorsWasmCacheForTests(): void {
  cachedRuntime = undefined;
}

export function getRimMeteorsWasmRuntime(): RimMeteorsWasmRuntime | null {
  if (forceTsFallback) return null;
  if (cachedRuntime !== undefined) return cachedRuntime;
  if (
    typeof WebAssembly !== 'object' ||
    WebAssembly === null ||
    typeof WebAssembly.Module !== 'function' ||
    typeof WebAssembly.Instance !== 'function'
  ) {
    cachedRuntime = null;
    return null;
  }
  try {
    const mod = new WebAssembly.Module(getRimMeteorsWasmBytes());
    const inst = new WebAssembly.Instance(mod);
    const exp = inst.exports as unknown as RimMeteorsKernelExports;
    if (!exp.mem || typeof exp.packRimMeteors !== 'function') {
      cachedRuntime = null;
      return null;
    }
    const buf = exp.mem.buffer;
    cachedRuntime = {
      exports: exp,
      outInstances: new Float32Array(
        buf,
        OUT_OFFSET,
        RIM_METEORS_WASM_MAX_ACTIVE * OUT_INSTANCE_FLOATS,
      ),
    };
    return cachedRuntime;
  } catch {
    cachedRuntime = null;
    return null;
  }
}

// Zero-import synchronous WebAssembly runtime bridge for GeothermalPlumesPass (#736).
// Environments blocking runtime Wasm compilation or disabling WebAssembly fall back cleanly to TS.
import { GEOTHERMAL_PLUMES_KERNEL_WASM_B64 } from './bytes.ts';

export const GEOTHERMAL_PLUMES_WASM_MAX_PUFFS = 1024;

const PARAMS_I32_OFFSET = 128;
const CAND_F64_OFFSET = 160;
const OUT_OFFSET = 256;
const OUT_PUFF_FLOATS = 8;

interface GeothermalPlumesKernelExports {
  readonly mem: WebAssembly.Memory;
  evalVent(cs: number, cu: number): number;
  emitPlume(count: number, maxPuffs: number, cs: number, cu: number, groundH: number): number;
}

export interface GeothermalPlumesWasmRuntime {
  readonly exports: GeothermalPlumesKernelExports;
  readonly paramsF64: Float64Array;
  readonly paramsI32: Int32Array;
  readonly candF64: Float64Array;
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

export function decodeGeothermalPlumesWasmBase64(b64: string): Uint8Array<ArrayBuffer> {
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
let cachedRuntime: GeothermalPlumesWasmRuntime | null | undefined;
let forceTsFallback = false;

export function getGeothermalPlumesWasmBytes(): Uint8Array<ArrayBuffer> {
  if (!cachedBytes) {
    cachedBytes = decodeGeothermalPlumesWasmBase64(GEOTHERMAL_PLUMES_KERNEL_WASM_B64);
  }
  return cachedBytes;
}

export function setForceGeothermalPlumesWasmFallback(fallback: boolean): void {
  forceTsFallback = fallback;
}

export function resetGeothermalPlumesWasmCacheForTests(): void {
  cachedRuntime = undefined;
}

export function getGeothermalPlumesWasmRuntime(): GeothermalPlumesWasmRuntime | null {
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
    const mod = new WebAssembly.Module(getGeothermalPlumesWasmBytes());
    const inst = new WebAssembly.Instance(mod);
    const exp = inst.exports as unknown as GeothermalPlumesKernelExports;
    if (!exp.mem || typeof exp.evalVent !== 'function' || typeof exp.emitPlume !== 'function') {
      cachedRuntime = null;
      return null;
    }
    const buf = exp.mem.buffer;
    cachedRuntime = {
      exports: exp,
      paramsF64: new Float64Array(buf, 0, 16),
      paramsI32: new Int32Array(buf, PARAMS_I32_OFFSET, 8),
      candF64: new Float64Array(buf, CAND_F64_OFFSET, 8),
      outInstances: new Float32Array(
        buf,
        OUT_OFFSET,
        GEOTHERMAL_PLUMES_WASM_MAX_PUFFS * OUT_PUFF_FLOATS,
      ),
    };
    return cachedRuntime;
  } catch {
    cachedRuntime = null;
    return null;
  }
}

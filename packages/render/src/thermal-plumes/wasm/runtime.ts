// Zero-import WebAssembly runtime loader for thermal-plumes seeded generation & GPU packing (`Refs #736`).
import { PLUMES_KERNEL_WASM_B64 } from './bytes.js';

export const PLUMES_WASM_MAX_TRIG_ARG = 1e9;
const MAX_PLUMES = 12;

export interface PlumesWasmExports {
  readonly mem: WebAssembly.Memory;
  readonly generateSeededPlumes: (
    seedLo: number,
    seedHi: number,
    circumferenceM: number,
    widthM: number,
    radiusM: number,
    isCapped: number,
    viewTs0: number,
    viewS: number,
    viewU: number,
    cap: number,
  ) => number;
  readonly packThermalPlumes: (
    inCount: number,
    viewTs0: number,
    viewS: number,
    viewU: number,
    viewH: number,
    circumferenceM: number,
    safeDensity: number,
    safeTime: number,
    safeYaw: number,
    safePitch: number,
    reduced: number,
    sunVisScale: number,
    nearFade: number,
    farFade: number,
    seededFlag: number,
  ) => number;
}

export interface PlumesWasmRuntime {
  readonly exports: PlumesWasmExports;
  /** Interleaved stride-8 f64 output for `generateSeededPlumes`: [s, u, h, rad, height, lift, phase, kind]. */
  readonly genOut: Float64Array;
  readonly outUniforms: Float32Array;
  /** Pre-sliced views of length `0, 8, 16, ..., 96` over `OUT_STORAGE` for zero-alloc memcpy back to callers. */
  readonly outStorageViews: readonly Float32Array[];
  /** Interleaved stride-9 f64 input for `packThermalPlumes`: [ts0, s, u, h, rad, height, lift, phase, kind]. */
  readonly inBuf: Float64Array;
}

// Pure-JS RFC 4648 base64 decoder (zero `atob` / `Buffer` dependency).
const B64_LUT = new Int8Array(128).fill(-1);
{
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < alphabet.length; i++) {
    B64_LUT[alphabet.charCodeAt(i)] = i;
  }
}

export function decodePlumesWasmB64(b64: string): Uint8Array<ArrayBuffer> {
  let len = b64.length;
  while (len > 0 && b64.charCodeAt(len - 1) === 61) len--;
  const out = new Uint8Array(new ArrayBuffer((len * 3) >>> 2));
  let p = 0;
  let acc = 0;
  let bits = 0;
  for (let i = 0; i < len; i++) {
    const code = b64.charCodeAt(i);
    if (code >= 128) continue;
    const val = B64_LUT[code] ?? -1;
    if (val < 0) continue;
    acc = (acc << 6) | val;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[p++] = (acc >>> bits) & 0xff;
    }
  }
  return p === out.length ? out : out.slice(0, p);
}

let cachedRuntime: PlumesWasmRuntime | null | undefined;
let forceTsFallback = false;

export function setForcePlumesTsFallback(force: boolean): void {
  forceTsFallback = force;
}

export function getPlumesWasmRuntime(): PlumesWasmRuntime | null {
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
    const bytes = decodePlumesWasmB64(PLUMES_KERNEL_WASM_B64);
    const mod = new WebAssembly.Module(bytes);
    const inst = new WebAssembly.Instance(mod);
    const exports = inst.exports as unknown as PlumesWasmExports;
    const buf = exports.mem.buffer;
    const outStorageViews: Float32Array[] = [];
    for (let c = 0; c <= MAX_PLUMES; c++) {
      outStorageViews.push(new Float32Array(buf, 1088, c * 8));
    }
    cachedRuntime = {
      exports,
      genOut: new Float64Array(buf, 0, MAX_PLUMES * 8),
      outUniforms: new Float32Array(buf, 1024, 16),
      outStorageViews,
      inBuf: new Float64Array(buf, 2048, MAX_PLUMES * 9),
    };
  } catch {
    cachedRuntime = null;
  }
  return cachedRuntime;
}

export function isPlumesWasmActive(): boolean {
  return getPlumesWasmRuntime() !== null;
}

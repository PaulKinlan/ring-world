// Synchronous zero-import WebAssembly runtime loader for AlpineSpindriftPass placement (#736).
// Environments without synchronous `WebAssembly.Module` (e.g. Cloudflare Workers CSP or test
// fallback verification) return `null` cleanly so callers fall back to `packAlpineSpindriftIntoTs`.
import {
  ALPINE_SPINDRIFT_INSTANCE_FLOATS,
  ALPINE_SPINDRIFT_MAX_BANNERS,
  ALPINE_SPINDRIFT_UNIFORM_FLOATS,
} from '../placement.ts';
import { ALPINE_SPINDRIFT_KERNEL_WASM_B64, ALPINE_SPINDRIFT_KERNEL_WASM_BYTES } from './bytes.ts';

export const ALPINE_SPINDRIFT_WASM_MAX_CELLS = 625;
export const ALPINE_SPINDRIFT_PEAK_F64_STRIDE = 12;

const OFF_CELL = 0x0000;
const OFF_HEIGHTS = 0x7600;
const OFF_PEAKS = 0xd800;
const OFF_PEAK_DIST2 = 0xea00;
const OFF_INST = 0xec00;
const OFF_UNIFORMS = 0xf500;

const CELL_F64_STRIDE = 6; // 48 bytes
const HEIGHT_F64_STRIDE = 5; // 40 bytes

interface AlpineSpindriftWasmExports {
  readonly mem: WebAssembly.Memory;
  collectSpindriftCells(
    C: number,
    halfWidth: number,
    camS: number,
    camU: number,
    centerCellS: number,
    centerCellU: number,
    seed32: number,
    bandPairs: number,
  ): number;
  buildSpindriftPeakCache(
    cellCount: number,
    C: number,
    snowlineM: number,
    seed32: number,
    bandPairs: number,
    globalWindS: number,
    globalWindU: number,
  ): number;
  packSpindriftFrame(
    peakCount: number,
    C: number,
    camS: number,
    camU: number,
    safeTime: number,
    reducedMotion: number,
    airDensity: number,
    sx: number,
    syDir: number,
    sz: number,
    sunVis: number,
    sunR: number,
    sunG: number,
    sunB: number,
    skyLight: number,
  ): number;
}

export interface AlpineSpindriftWasmRuntime {
  readonly exports: AlpineSpindriftWasmExports;
  readonly cellF64: Float64Array;
  readonly heightsF64: Float64Array;
  readonly peaksF64: Float64Array;
  readonly peakDist2F64: Float64Array;
  readonly instF32: Float32Array;
  readonly uniformsF32: Float32Array;
}

const B64_LUT = (() => {
  const lut = new Int16Array(128).fill(-1);
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < chars.length; i++) {
    lut[chars.charCodeAt(i)] = i;
  }
  return lut;
})();

/** Pure-JS `atob`-free / `Buffer`-free base64 decoder safe in Node, browsers, and `workerd`. */
export function decodeAlpineSpindriftWasmB64(b64: string): Uint8Array<ArrayBuffer> {
  const len = b64.length;
  let validLen = len;
  while (validLen > 0 && b64.charCodeAt(validLen - 1) === 61) validLen--;
  const out = new Uint8Array(new ArrayBuffer((validLen * 3) >>> 2));
  let p = 0;
  for (let i = 0; i < validLen; i += 4) {
    const c0 = b64.charCodeAt(i);
    const c1 = i + 1 < validLen ? b64.charCodeAt(i + 1) : 65;
    const c2 = i + 2 < validLen ? b64.charCodeAt(i + 2) : 65;
    const c3 = i + 3 < validLen ? b64.charCodeAt(i + 3) : 65;
    const a = c0 < 128 ? (B64_LUT[c0] ?? -1) : -1;
    const b = c1 < 128 ? (B64_LUT[c1] ?? -1) : -1;
    const c = c2 < 128 ? (B64_LUT[c2] ?? -1) : -1;
    const d = c3 < 128 ? (B64_LUT[c3] ?? -1) : -1;
    if (a < 0 || b < 0) break;
    out[p++] = (a << 2) | (b >> 4);
    if (i + 2 < validLen && c >= 0) out[p++] = ((b & 15) << 4) | (c >> 2);
    if (i + 3 < validLen && d >= 0) out[p++] = ((c & 3) << 6) | d;
  }
  return p === out.length ? out : (out.slice(0, p) as Uint8Array<ArrayBuffer>);
}

let cachedRuntime: AlpineSpindriftWasmRuntime | null | undefined;
let forceTsFallback = false;

export function setForceAlpineSpindriftWasmFallback(fallback: boolean): void {
  forceTsFallback = fallback;
}

export function resetAlpineSpindriftWasmCacheForTests(): void {
  cachedRuntime = undefined;
}

export function getAlpineSpindriftWasmRuntime(): AlpineSpindriftWasmRuntime | null {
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
    const bytes = decodeAlpineSpindriftWasmB64(ALPINE_SPINDRIFT_KERNEL_WASM_B64);
    if (bytes.byteLength !== ALPINE_SPINDRIFT_KERNEL_WASM_BYTES) {
      cachedRuntime = null;
      return null;
    }
    const mod = new WebAssembly.Module(bytes);
    const inst = new WebAssembly.Instance(mod);
    const exp = inst.exports as Partial<AlpineSpindriftWasmExports>;
    if (
      !exp.mem ||
      typeof exp.collectSpindriftCells !== 'function' ||
      typeof exp.buildSpindriftPeakCache !== 'function' ||
      typeof exp.packSpindriftFrame !== 'function'
    ) {
      cachedRuntime = null;
      return null;
    }
    const buf = exp.mem.buffer;
    cachedRuntime = {
      exports: exp as AlpineSpindriftWasmExports,
      cellF64: new Float64Array(buf, OFF_CELL, ALPINE_SPINDRIFT_WASM_MAX_CELLS * CELL_F64_STRIDE),
      heightsF64: new Float64Array(
        buf,
        OFF_HEIGHTS,
        ALPINE_SPINDRIFT_WASM_MAX_CELLS * HEIGHT_F64_STRIDE,
      ),
      peaksF64: new Float64Array(
        buf,
        OFF_PEAKS,
        ALPINE_SPINDRIFT_MAX_BANNERS * ALPINE_SPINDRIFT_PEAK_F64_STRIDE,
      ),
      peakDist2F64: new Float64Array(buf, OFF_PEAK_DIST2, ALPINE_SPINDRIFT_MAX_BANNERS),
      instF32: new Float32Array(
        buf,
        OFF_INST,
        ALPINE_SPINDRIFT_MAX_BANNERS * ALPINE_SPINDRIFT_INSTANCE_FLOATS,
      ),
      uniformsF32: new Float32Array(buf, OFF_UNIFORMS, ALPINE_SPINDRIFT_UNIFORM_FLOATS),
    };
    return cachedRuntime;
  } catch {
    cachedRuntime = null;
    return null;
  }
}

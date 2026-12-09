// Synchronous zero-import WebAssembly runtime loader for CoastalSurfPass placement (#736).
// Environments without synchronous `WebAssembly.Module` (e.g. Cloudflare Workers CSP or test
// fallback verification) return `null` cleanly so callers fall back to `packCoastalSurfIntoTs`.
import {
  COASTAL_SURF_INSTANCE_FLOATS,
  COASTAL_SURF_MAX_ANCHORS,
  COASTAL_SURF_MAX_INSTANCES,
  COASTAL_SURF_UNIFORM_FLOATS,
} from '../placement.ts';
import { COASTAL_SURF_KERNEL_WASM_B64, COASTAL_SURF_KERNEL_WASM_BYTES } from './bytes.ts';

export const COASTAL_SURF_WASM_MAX_CELLS = 961;
export const COASTAL_SURF_ANCHOR_F64_STRIDE = 10;

const OFF_CELL = 0x00000;
const OFF_HEIGHTS = 0x09800;
const OFF_ANCHORS = 0x13000;
const OFF_ANCHOR_DIST2 = 0x16000;
const OFF_INST = 0x16300;
const OFF_UNIFORMS = 0x18700;

const CELL_F64_STRIDE = 5; // 40 bytes
const HEIGHT_F64_STRIDE = 5; // 40 bytes

interface CoastalSurfWasmExports {
  readonly mem: WebAssembly.Memory;
  collectCoastalCells(
    C: number,
    halfWidth: number,
    camS: number,
    camU: number,
    centerCellS: number,
    centerCellU: number,
    bandPairs: number,
  ): number;
  buildCoastalAnchorCache(
    cellCount: number,
    C: number,
    camS: number,
    camU: number,
    halfStepS: number,
    halfStepU: number,
    seed32: number,
    bandPairs: number,
  ): number;
  packCoastalSurfFrame(
    anchorCount: number,
    C: number,
    camS: number,
    camU: number,
    camH: number,
    safeTime: number,
    reducedMotion: number,
    airDensity: number,
    sunVis: number,
    skyLight: number,
    sunDirZ: number,
    sunR: number,
    sunG: number,
    sunB: number,
  ): number;
}

export interface CoastalSurfWasmRuntime {
  readonly exports: CoastalSurfWasmExports;
  readonly cellF64: Float64Array;
  readonly heightsF64: Float64Array;
  readonly anchorsF64: Float64Array;
  readonly anchorDist2F64: Float64Array;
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
export function decodeCoastalSurfWasmB64(b64: string): Uint8Array<ArrayBuffer> {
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

let cachedRuntime: CoastalSurfWasmRuntime | null | undefined;
let forceTsFallback = false;

export function setForceCoastalSurfWasmFallback(fallback: boolean): void {
  forceTsFallback = fallback;
}

export function resetCoastalSurfWasmCacheForTests(): void {
  cachedRuntime = undefined;
}

export function getCoastalSurfWasmRuntime(): CoastalSurfWasmRuntime | null {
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
    const bytes = decodeCoastalSurfWasmB64(COASTAL_SURF_KERNEL_WASM_B64);
    if (bytes.byteLength !== COASTAL_SURF_KERNEL_WASM_BYTES) {
      cachedRuntime = null;
      return null;
    }
    const mod = new WebAssembly.Module(bytes);
    const inst = new WebAssembly.Instance(mod);
    const exp = inst.exports as Partial<CoastalSurfWasmExports>;
    if (
      !exp.mem ||
      typeof exp.collectCoastalCells !== 'function' ||
      typeof exp.buildCoastalAnchorCache !== 'function' ||
      typeof exp.packCoastalSurfFrame !== 'function'
    ) {
      cachedRuntime = null;
      return null;
    }
    const buf = exp.mem.buffer;
    cachedRuntime = {
      exports: exp as CoastalSurfWasmExports,
      cellF64: new Float64Array(buf, OFF_CELL, COASTAL_SURF_WASM_MAX_CELLS * CELL_F64_STRIDE),
      heightsF64: new Float64Array(
        buf,
        OFF_HEIGHTS,
        COASTAL_SURF_WASM_MAX_CELLS * HEIGHT_F64_STRIDE,
      ),
      anchorsF64: new Float64Array(
        buf,
        OFF_ANCHORS,
        COASTAL_SURF_MAX_ANCHORS * COASTAL_SURF_ANCHOR_F64_STRIDE,
      ),
      anchorDist2F64: new Float64Array(buf, OFF_ANCHOR_DIST2, COASTAL_SURF_MAX_ANCHORS),
      instF32: new Float32Array(
        buf,
        OFF_INST,
        COASTAL_SURF_MAX_INSTANCES * COASTAL_SURF_INSTANCE_FLOATS,
      ),
      uniformsF32: new Float32Array(buf, OFF_UNIFORMS, COASTAL_SURF_UNIFORM_FLOATS),
    };
    return cachedRuntime;
  } catch {
    cachedRuntime = null;
    return null;
  }
}

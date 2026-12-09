// Synchronous zero-import WebAssembly runtime loader for CanopyMistPass placement (#736).
// Environments without synchronous `WebAssembly.Module` (e.g. Cloudflare Workers CSP or test
// fallback verification) return `null` cleanly so callers fall back to `packCanopyMistIntoTs`.
import { CANOPY_MIST_INSTANCE_FLOATS, CANOPY_MIST_MAX_WISPS } from '../placement.ts';
import { CANOPY_MIST_KERNEL_WASM_B64, CANOPY_MIST_KERNEL_WASM_BYTES } from './bytes.ts';

export const CANOPY_MIST_WASM_MAX_CELLS = 225;
export const CANOPY_MIST_CAND_F64_STRIDE = 11;
export const CANOPY_MIST_SLOT_F64_STRIDE = 10;

const OFF_CAND = 0x0000;
const OFF_HEIGHTS = 0x5000;
const OFF_SLOTS = 0x5800;
const OFF_OUT = 0x7000;

interface CanopyMistWasmExports {
  readonly mem: WebAssembly.Memory;
  collectCanopyCells(
    circM: number,
    widthM: number,
    camCellS: number,
    camCellU: number,
    seed: number,
    spawnChance: number,
    isCyl: number,
    airDensity: number,
    bandPairs: number,
  ): number;
  buildCanopyCache(usedCells: number, minElevM: number, ceilingM: number, maxOut: number): number;
  packCanopyFrame(
    slotCount: number,
    circM: number,
    camAbsS: number,
    camU: number,
    maxOut: number,
  ): number;
}

export interface CanopyMistWasmRuntime {
  readonly exports: CanopyMistWasmExports;
  readonly candF64: Float64Array;
  readonly heightsF64: Float64Array;
  readonly slotsF64: Float64Array;
  readonly instF32: Float32Array;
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
export function decodeCanopyMistWasmB64(b64: string): Uint8Array<ArrayBuffer> {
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

let cachedRuntime: CanopyMistWasmRuntime | null | undefined;
let forceTsFallback = false;

export function setForceCanopyMistWasmFallback(fallback: boolean): void {
  forceTsFallback = fallback;
}

export function resetCanopyMistWasmCacheForTests(): void {
  cachedRuntime = undefined;
}

export function getCanopyMistWasmRuntime(): CanopyMistWasmRuntime | null {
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
    const bytes = decodeCanopyMistWasmB64(CANOPY_MIST_KERNEL_WASM_B64);
    if (bytes.byteLength !== CANOPY_MIST_KERNEL_WASM_BYTES) {
      cachedRuntime = null;
      return null;
    }
    const mod = new WebAssembly.Module(bytes);
    const inst = new WebAssembly.Instance(mod);
    const exp = inst.exports as Partial<CanopyMistWasmExports>;
    if (
      !exp.mem ||
      typeof exp.collectCanopyCells !== 'function' ||
      typeof exp.buildCanopyCache !== 'function' ||
      typeof exp.packCanopyFrame !== 'function'
    ) {
      cachedRuntime = null;
      return null;
    }
    const buf = exp.mem.buffer;
    cachedRuntime = {
      exports: exp as CanopyMistWasmExports,
      candF64: new Float64Array(
        buf,
        OFF_CAND,
        CANOPY_MIST_WASM_MAX_CELLS * CANOPY_MIST_CAND_F64_STRIDE,
      ),
      heightsF64: new Float64Array(buf, OFF_HEIGHTS, CANOPY_MIST_WASM_MAX_CELLS),
      slotsF64: new Float64Array(
        buf,
        OFF_SLOTS,
        CANOPY_MIST_MAX_WISPS * CANOPY_MIST_SLOT_F64_STRIDE,
      ),
      instF32: new Float32Array(buf, OFF_OUT, CANOPY_MIST_MAX_WISPS * CANOPY_MIST_INSTANCE_FLOATS),
    };
    return cachedRuntime;
  } catch {
    cachedRuntime = null;
    return null;
  }
}

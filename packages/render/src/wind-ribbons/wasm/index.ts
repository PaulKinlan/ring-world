// Synchronous zero-import WebAssembly runtime loader for WindRibbonsPass placement (#736).
// Environments without synchronous `WebAssembly.Module` (e.g. Cloudflare Workers CSP or test
// fallback verification) return `null` cleanly so callers fall back to `packWindRibbonsIntoTs`.
import { WIND_RIBBON_INSTANCE_FLOATS } from '../placement.ts';
import { WIND_RIBBONS_KERNEL_WASM_B64, WIND_RIBBONS_KERNEL_WASM_BYTES } from './bytes.ts';

export const WIND_RIBBONS_WASM_MAX_CANDIDATES = 384;
export const WIND_RIBBONS_WASM_MAX_OUT = 192;

const OFF_SAMPLE = 0x06000;
const OFF_HEIGHTS = 0x0cc00;
const OFF_OUT = 0x15c00;

const SAMPLE_F64_STRIDE = 9;
const HEIGHT_F64_STRIDE = 3;

interface WindRibbonsWasmExports {
  readonly mem: WebAssembly.Memory;
  collectWindCandidates(
    C: number,
    W: number,
    camTs0: number,
    camS: number,
    camU: number,
    camAbsS: number,
    maxDistM: number,
    baseDirS: number,
    baseDirU: number,
    seed32: number,
    bandPairs: number,
    candCap: number,
  ): number;
  packWindCandidates(
    candCount: number,
    maxOut: number,
    camH: number,
    maxDistM: number,
    farFadeStartM: number,
    baseSpeed: number,
    cylMaxAltM: number,
  ): number;
}

export interface WindRibbonsWasmRuntime {
  readonly exports: WindRibbonsWasmExports;
  readonly sampleF64: Float64Array;
  readonly heightsF64: Float64Array;
  readonly outF32: Float32Array;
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
export function decodeWindRibbonsWasmB64(b64: string): Uint8Array<ArrayBuffer> {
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

let cachedRuntime: WindRibbonsWasmRuntime | null | undefined;
let forceTsFallback = false;

export function setForceWindRibbonsWasmFallback(fallback: boolean): void {
  forceTsFallback = fallback;
}

export function resetWindRibbonsWasmCacheForTests(): void {
  cachedRuntime = undefined;
}

export function getWindRibbonsWasmRuntime(): WindRibbonsWasmRuntime | null {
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
    const bytes = decodeWindRibbonsWasmB64(WIND_RIBBONS_KERNEL_WASM_B64);
    if (bytes.byteLength !== WIND_RIBBONS_KERNEL_WASM_BYTES) {
      cachedRuntime = null;
      return null;
    }
    const mod = new WebAssembly.Module(bytes);
    const inst = new WebAssembly.Instance(mod);
    const exp = inst.exports as Partial<WindRibbonsWasmExports>;
    if (
      !exp.mem ||
      typeof exp.collectWindCandidates !== 'function' ||
      typeof exp.packWindCandidates !== 'function'
    ) {
      cachedRuntime = null;
      return null;
    }
    const buf = exp.mem.buffer;
    cachedRuntime = {
      exports: exp as WindRibbonsWasmExports,
      sampleF64: new Float64Array(
        buf,
        OFF_SAMPLE,
        WIND_RIBBONS_WASM_MAX_CANDIDATES * SAMPLE_F64_STRIDE,
      ),
      heightsF64: new Float64Array(
        buf,
        OFF_HEIGHTS,
        WIND_RIBBONS_WASM_MAX_CANDIDATES * HEIGHT_F64_STRIDE,
      ),
      outF32: new Float32Array(
        buf,
        OFF_OUT,
        WIND_RIBBONS_WASM_MAX_OUT * WIND_RIBBON_INSTANCE_FLOATS,
      ),
    };
    return cachedRuntime;
  } catch {
    cachedRuntime = null;
    return null;
  }
}

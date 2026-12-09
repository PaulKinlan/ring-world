// Synchronous zero-import WebAssembly runtime loader for HeroLandmarksPass placement (#736).
// Environments without synchronous `WebAssembly.Module` (e.g. Cloudflare Workers CSP or test
// fallback verification) return `null` cleanly so callers fall back to `packHeroLandmarksIntoTs`.
import { HERO_LANDMARK_INSTANCE_FLOATS } from '../placement.ts';
import { HERO_LANDMARKS_KERNEL_WASM_B64, HERO_LANDMARKS_KERNEL_WASM_BYTES } from './bytes.ts';

export const HERO_LANDMARKS_WASM_MAX_CANDIDATES = 384;
export const HERO_LANDMARKS_WASM_MAX_VISIBLE = 192;

const OFF_BUCKETS = 0x0100;
const OFF_CAND = 0x0200;
const OFF_HEIGHTS = 0x5600;
const OFF_OUT = 0xc200;

const CAND_F64_STRIDE = 7; // 56 bytes (6 f64 + 2 i32)
const HEIGHT_F64_STRIDE = 5; // 40 bytes

interface HeroLandmarksWasmExports {
  readonly mem: WebAssembly.Memory;
  collectHeroCandidates(
    C: number,
    W: number,
    camTs0: number,
    camS: number,
    camU: number,
    camAbsS: number,
    maxDist: number,
    fwdS: number,
    fwdU: number,
    coneCos: number,
    seedU32: number,
    candCap: number,
  ): number;
  packHeroCandidates(
    candCount: number,
    maxVisible: number,
    camH: number,
    maxDist: number,
    fadeStart: number,
    cylScale: number,
    seedU32: number,
  ): number;
}

export interface HeroLandmarksWasmRuntime {
  readonly exports: HeroLandmarksWasmExports;
  readonly bucketsI32: Int32Array;
  readonly candF64: Float64Array;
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
export function decodeHeroLandmarksWasmB64(b64: string): Uint8Array<ArrayBuffer> {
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

let cachedRuntime: HeroLandmarksWasmRuntime | null | undefined;
let forceTsFallback = false;

export function setForceHeroLandmarksWasmFallback(fallback: boolean): void {
  forceTsFallback = fallback;
}

export function resetHeroLandmarksWasmCacheForTests(): void {
  cachedRuntime = undefined;
}

export function getHeroLandmarksWasmRuntime(): HeroLandmarksWasmRuntime | null {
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
    const bytes = decodeHeroLandmarksWasmB64(HERO_LANDMARKS_KERNEL_WASM_B64);
    if (bytes.byteLength !== HERO_LANDMARKS_KERNEL_WASM_BYTES) {
      cachedRuntime = null;
      return null;
    }
    const mod = new WebAssembly.Module(bytes);
    const inst = new WebAssembly.Instance(mod);
    const exp = inst.exports as Partial<HeroLandmarksWasmExports>;
    if (
      !exp.mem ||
      typeof exp.collectHeroCandidates !== 'function' ||
      typeof exp.packHeroCandidates !== 'function'
    ) {
      cachedRuntime = null;
      return null;
    }
    const buf = exp.mem.buffer;
    cachedRuntime = {
      exports: exp as HeroLandmarksWasmExports,
      bucketsI32: new Int32Array(buf, OFF_BUCKETS, 6),
      candF64: new Float64Array(
        buf,
        OFF_CAND,
        HERO_LANDMARKS_WASM_MAX_CANDIDATES * CAND_F64_STRIDE,
      ),
      heightsF64: new Float64Array(
        buf,
        OFF_HEIGHTS,
        HERO_LANDMARKS_WASM_MAX_CANDIDATES * HEIGHT_F64_STRIDE,
      ),
      outF32: new Float32Array(
        buf,
        OFF_OUT,
        HERO_LANDMARKS_WASM_MAX_VISIBLE * HERO_LANDMARK_INSTANCE_FLOATS,
      ),
    };
    return cachedRuntime;
  } catch {
    cachedRuntime = null;
    return null;
  }
}

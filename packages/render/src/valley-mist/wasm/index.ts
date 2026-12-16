// Zero-import synchronous WASM kernel wrapper for `render/valley-mist`
// (`packages/render/src/valley-mist/model.ts`).
// Uses pure-JS Int16Array B64_LUT decoding and fixed 1-page static linear memory
// with transparent TypeScript fallback when WebAssembly compilation is unavailable.
import { createWasmIdleController, RENDER_WASM_TIER1B_IDLE_MS } from '../../wasm-idle.ts';
import { VALLEY_MIST_KERNEL_WASM_B64 } from './bytes.ts';

export const VALLEY_MIST_WASM_UNIFORM_FLOATS = 24;

const OFF_PARAMS_F64 = 0;
const OFF_OUT_F32 = 256;

const B64_LUT = /* @__PURE__ */ (() => {
  const lut = new Int16Array(128).fill(-1);
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < alphabet.length; i++) {
    lut[alphabet.charCodeAt(i)] = i;
  }
  return lut;
})();

function decodeBase64(b64: string): Uint8Array<ArrayBuffer> {
  let validLen = b64.length;
  while (validLen > 0 && b64.charCodeAt(validLen - 1) === 61) validLen--;
  const out = new Uint8Array(new ArrayBuffer((validLen * 3) >>> 2));
  let p = 0;
  for (let i = 0; i < validLen; ) {
    const c0 = b64.charCodeAt(i++);
    const c1 = b64.charCodeAt(i++);
    const c2 = i < validLen ? b64.charCodeAt(i++) : -1;
    const c3 = i < validLen ? b64.charCodeAt(i++) : -1;
    const a = c0 < 128 ? (B64_LUT[c0] ?? -1) : -1;
    const b = c1 < 128 ? (B64_LUT[c1] ?? -1) : -1;
    const c = c2 >= 0 && c2 < 128 ? (B64_LUT[c2] ?? -1) : -1;
    const d = c3 >= 0 && c3 < 128 ? (B64_LUT[c3] ?? -1) : -1;
    if (a < 0 || b < 0) break;
    out[p++] = (a << 2) | (b >> 4);
    if (c >= 0) out[p++] = ((b & 15) << 4) | (c >> 2);
    if (d >= 0) out[p++] = ((c & 3) << 6) | d;
  }
  return p === out.length ? out : (out.subarray(0, p) as Uint8Array<ArrayBuffer>);
}

let cachedBytes: Uint8Array<ArrayBuffer> | null = null;

/** Decoded bytes of the zero-import `valley-mist` WASM kernel (`<= 4,096 B`). */
export function getValleyMistWasmBytes(): Uint8Array<ArrayBuffer> {
  if (cachedBytes === null) {
    cachedBytes = decodeBase64(VALLEY_MIST_KERNEL_WASM_B64);
  }
  return cachedBytes;
}

export interface ValleyMistWasmExports {
  readonly mem: WebAssembly.Memory;
  wrapMistAbsS(ts0: number, s: number, circ: number, tileBaseM: number): number;
  computeMistStrength(
    sunDirZ: number,
    sunVis: number,
    skyLight: number,
    atmosDensity: number,
    minAirDensity: number,
    maxSunZ: number,
  ): number;
  packMistUniforms(): void;
}

export interface ValleyMistWasmKernel {
  readonly exports: ValleyMistWasmExports;
  readonly paramsF64: Float64Array;
  readonly outF32: Float32Array;
}

let cachedModule: WebAssembly.Module | null = null;
let cachedKernel: ValleyMistWasmKernel | null | undefined;
let forceFallback = false;

/** Releases the live 64 KiB linear memory instance on idle while retaining the compiled Module. */
export function disposeValleyMistWasmInstance(): void {
  idleCtrl.clear();
  if (cachedKernel) {
    cachedKernel = undefined;
  }
}

const idleCtrl = createWasmIdleController(
  disposeValleyMistWasmInstance,
  RENDER_WASM_TIER1B_IDLE_MS,
);

function initKernel(): ValleyMistWasmKernel | null {
  try {
    if (
      typeof WebAssembly !== 'object' ||
      WebAssembly === null ||
      typeof WebAssembly.Module !== 'function' ||
      typeof WebAssembly.Instance !== 'function'
    ) {
      return null;
    }
    if (!cachedModule) {
      const bytes = getValleyMistWasmBytes();
      cachedModule = new WebAssembly.Module(bytes);
    }
    const inst = new WebAssembly.Instance(cachedModule);
    const exp = inst.exports as Partial<ValleyMistWasmExports>;
    if (
      !exp.mem ||
      typeof exp.wrapMistAbsS !== 'function' ||
      typeof exp.computeMistStrength !== 'function' ||
      typeof exp.packMistUniforms !== 'function'
    ) {
      return null;
    }
    const buf = exp.mem.buffer;
    return {
      exports: exp as ValleyMistWasmExports,
      paramsF64: new Float64Array(buf, OFF_PARAMS_F64, 24),
      outF32: new Float32Array(buf, OFF_OUT_F32, VALLEY_MIST_WASM_UNIFORM_FLOATS),
    };
  } catch {
    return null;
  }
}

/** Returns the cached zero-import WASM kernel, or `null` when fallback is active or unavailable. */
export function getValleyMistWasmKernel(): ValleyMistWasmKernel | null {
  if (forceFallback) return null;
  if (cachedKernel === undefined) {
    cachedKernel = initKernel();
  }
  if (cachedKernel) {
    idleCtrl.touch();
  }
  return cachedKernel;
}

/** Forces pure TypeScript fallback in tests without mutating globals. */
export function setValleyMistWasmFallbackForTest(disabled: boolean): void {
  forceFallback = disabled;
}

/** Clears cached WASM instance state so runtime availability can be re-tested cleanly. */
export function resetValleyMistWasmCacheForTests(): void {
  idleCtrl.clear();
  cachedModule = null;
  cachedKernel = undefined;
  cachedBytes = null;
}

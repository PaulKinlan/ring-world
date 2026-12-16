// Zero-import synchronous WASM kernel wrapper for `render/canyon-swifts`
// (`packages/render/src/canyon-swifts/placement.ts`).
// Uses pure-JS Int16Array B64_LUT decoding and fixed 2-page static linear memory
// with transparent TypeScript fallback when WebAssembly compilation is unavailable.
import { createWasmIdleController, RENDER_WASM_TIER1B_IDLE_MS } from '../../wasm-idle.ts';
import { CANYON_SWIFTS_KERNEL_WASM_B64 } from './bytes.ts';

export const CANYON_SWIFTS_WASM_MAX_RECORDS = 288;
export const CANYON_SWIFTS_WASM_MAX_OUT = 144;
export const CANYON_SWIFTS_WASM_F64_STRIDE = 12;
export const CANYON_SWIFTS_WASM_OUT_STRIDE = 12;

const OFF_RECORDS_F64 = 0;
const OFF_OUT_F32 = 32_768;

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

/** Decoded bytes of the zero-import `canyon-swifts` WASM kernel (`<= 4,096 B`). */
export function getCanyonSwiftsWasmBytes(): Uint8Array<ArrayBuffer> {
  if (cachedBytes === null) {
    cachedBytes = decodeBase64(CANYON_SWIFTS_KERNEL_WASM_B64);
  }
  return cachedBytes;
}

export interface CanyonSwiftsWasmExports {
  readonly mem: WebAssembly.Memory;
  filterAndPackSwifts(
    recordCount: number,
    camAbsS: number,
    camU: number,
    circM: number,
    maxR: number,
    cap: number,
  ): number;
}

export interface CanyonSwiftsWasmKernel {
  readonly exports: CanyonSwiftsWasmExports;
  readonly recordsF64: Float64Array;
  readonly recordSlices: readonly Float64Array[];
  readonly outF32: Float32Array;
  readonly outSlices: readonly Float32Array[];
}

let cachedModule: WebAssembly.Module | null = null;
let cachedKernel: CanyonSwiftsWasmKernel | null | undefined;
let forceFallback = false;

const idleCtrl = createWasmIdleController(() => {
  cachedKernel = undefined;
}, RENDER_WASM_TIER1B_IDLE_MS);

/** Releases the 2-page canyon-swifts WASM instance while keeping the compiled Module cached. */
export function disposeCanyonSwiftsWasmInstance(): void {
  idleCtrl.dispose();
}

/** Returns live WASM linear memory bytes held by the cached canyon-swifts instance (0 when idle-disposed). */
export function getCanyonSwiftsWasmMemoryBytesForTest(): number {
  return cachedKernel ? cachedKernel.exports.mem.buffer.byteLength : 0;
}

function initKernel(): CanyonSwiftsWasmKernel | null {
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
      cachedModule = new WebAssembly.Module(getCanyonSwiftsWasmBytes());
    }
    const inst = new WebAssembly.Instance(cachedModule);
    const exp = inst.exports as Partial<CanyonSwiftsWasmExports>;
    if (!exp.mem || typeof exp.filterAndPackSwifts !== 'function') {
      return null;
    }
    const buf = exp.mem.buffer;
    const recordsF64 = new Float64Array(
      buf,
      OFF_RECORDS_F64,
      CANYON_SWIFTS_WASM_MAX_RECORDS * CANYON_SWIFTS_WASM_F64_STRIDE,
    );
    const recordSlices: Float64Array[] = new Array(CANYON_SWIFTS_WASM_MAX_RECORDS + 1);
    for (let i = 0; i <= CANYON_SWIFTS_WASM_MAX_RECORDS; i++) {
      recordSlices[i] = recordsF64.subarray(0, i * CANYON_SWIFTS_WASM_F64_STRIDE);
    }
    const outF32 = new Float32Array(
      buf,
      OFF_OUT_F32,
      CANYON_SWIFTS_WASM_MAX_OUT * CANYON_SWIFTS_WASM_OUT_STRIDE,
    );
    const outSlices: Float32Array[] = new Array(CANYON_SWIFTS_WASM_MAX_OUT + 1);
    for (let i = 0; i <= CANYON_SWIFTS_WASM_MAX_OUT; i++) {
      outSlices[i] = outF32.subarray(0, i * CANYON_SWIFTS_WASM_OUT_STRIDE);
    }
    return {
      exports: exp as CanyonSwiftsWasmExports,
      recordsF64,
      recordSlices,
      outF32,
      outSlices,
    };
  } catch {
    return null;
  }
}

/** Returns the cached zero-import WASM kernel, or `null` when fallback is active or unavailable. */
export function getCanyonSwiftsWasmKernel(): CanyonSwiftsWasmKernel | null {
  if (forceFallback) return null;
  if (cachedKernel === undefined) {
    cachedKernel = initKernel();
  }
  if (cachedKernel !== null) idleCtrl.touch();
  return cachedKernel;
}

/** Forces pure TypeScript fallback in tests without mutating globals. */
export function setCanyonSwiftsWasmFallbackForTest(disabled: boolean): void {
  forceFallback = disabled;
}

/** Clears cached WASM instance state so runtime availability can be re-tested cleanly. */
export function resetCanyonSwiftsWasmCacheForTests(): void {
  idleCtrl.clear();
  cachedModule = null;
  cachedKernel = undefined;
  cachedBytes = null;
}

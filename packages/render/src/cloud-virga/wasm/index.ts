// Zero-import synchronous WASM kernel wrapper for `render/cloud-virga`
// (`packages/render/src/cloud-virga/placement.ts`).
// Uses pure-JS Int16Array B64_LUT decoding, cached Module + idle instance disposal (`64 KiB -> 0 B`),
// and fixed 1-page static linear memory with transparent TypeScript fallback.
import { createWasmIdleController, RENDER_WASM_TIER1B_IDLE_MS } from '../../wasm-idle.ts';
import { CLOUD_VIRGA_KERNEL_WASM_B64 } from './bytes.ts';

export const CLOUD_VIRGA_WASM_MAX_SHAFTS = 24;
export const CLOUD_VIRGA_WASM_INSTANCE_FLOATS = 12;

const OFF_PARAMS_F64 = 0;
const OFF_PARAMS_I32 = 96;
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

/** Decoded bytes of the zero-import `cloud-virga` WASM kernel (`<= 4,096 B`). */
export function getCloudVirgaWasmBytes(): Uint8Array<ArrayBuffer> {
  if (cachedBytes === null) {
    cachedBytes = decodeBase64(CLOUD_VIRGA_KERNEL_WASM_B64);
  }
  return cachedBytes;
}

export interface CloudVirgaWasmExports {
  readonly mem: WebAssembly.Memory;
  packCloudVirga(maxOut: number): number;
}

export interface CloudVirgaWasmKernel {
  readonly exports: CloudVirgaWasmExports;
  readonly paramsF64: Float64Array;
  readonly paramsI32: Int32Array;
  readonly outF32: Float32Array;
  readonly outSlices: readonly Float32Array[];
}

let cachedModule: WebAssembly.Module | null = null;
let cachedKernel: CloudVirgaWasmKernel | null | undefined;
let forceFallback = false;

const idleCtrl = createWasmIdleController(() => {
  cachedKernel = undefined;
}, RENDER_WASM_TIER1B_IDLE_MS);

/** Releases the 1-page cloud-virga WASM instance (`64 KiB -> 0 B`) while keeping the Module cached. */
export function disposeCloudVirgaWasmInstance(): void {
  idleCtrl.dispose();
}

function initKernel(): CloudVirgaWasmKernel | null {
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
      const bytes = getCloudVirgaWasmBytes();
      cachedModule = new WebAssembly.Module(bytes);
    }
    const inst = new WebAssembly.Instance(cachedModule);
    const exp = inst.exports as Partial<CloudVirgaWasmExports>;
    if (!exp.mem || typeof exp.packCloudVirga !== 'function') {
      return null;
    }
    const buf = exp.mem.buffer;
    const outF32 = new Float32Array(
      buf,
      OFF_OUT_F32,
      CLOUD_VIRGA_WASM_MAX_SHAFTS * CLOUD_VIRGA_WASM_INSTANCE_FLOATS,
    );
    const outSlices: Float32Array[] = new Array(CLOUD_VIRGA_WASM_MAX_SHAFTS + 1);
    for (let i = 0; i <= CLOUD_VIRGA_WASM_MAX_SHAFTS; i++) {
      outSlices[i] = outF32.subarray(0, i * CLOUD_VIRGA_WASM_INSTANCE_FLOATS);
    }
    return {
      exports: exp as CloudVirgaWasmExports,
      paramsF64: new Float64Array(buf, OFF_PARAMS_F64, 12),
      paramsI32: new Int32Array(buf, OFF_PARAMS_I32, 8),
      outF32,
      outSlices,
    };
  } catch {
    return null;
  }
}

/** Returns the cached zero-import WASM kernel, or `null` when fallback is active or unavailable. */
export function getCloudVirgaWasmKernel(): CloudVirgaWasmKernel | null {
  if (forceFallback) return null;
  if (cachedKernel === undefined) {
    cachedKernel = initKernel();
  }
  if (cachedKernel) idleCtrl.touch();
  return cachedKernel;
}

/** Forces pure TypeScript fallback in tests without mutating globals. */
export function setCloudVirgaWasmFallbackForTest(disabled: boolean): void {
  forceFallback = disabled;
}

/** Clears cached WASM module + instance state so runtime availability can be re-tested cleanly. */
export function resetCloudVirgaWasmCacheForTests(): void {
  idleCtrl.clear();
  cachedModule = null;
  cachedKernel = undefined;
  cachedBytes = null;
}

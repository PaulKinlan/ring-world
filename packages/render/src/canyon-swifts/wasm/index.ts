// Lazy synchronous WebAssembly placement runtime for `packages/render/src/canyon-swifts/placement.ts`.
// Zero WASM imports, zero `atob`/`Buffer` dependency, static 1-page memory (0 memory.grow),
// and zero per-frame heap allocations. Falls back cleanly to pure TS when `WebAssembly` is
// unavailable or runtime compilation is disallowed (e.g. `workerd` CSP).
import { RENDER_CANYON_SWIFTS_KERNEL_WASM_B64 } from './bytes.ts';

export const CANYON_SWIFTS_WASM_MAX_BYTES = 4096;
export const CANYON_SWIFTS_WASM_MAX_PAGES = 1;
export const CANYON_SWIFTS_WASM_MAX_PROBES = 289;
export const CANYON_SWIFTS_WASM_MAX_RECORDS = 288;

interface CanyonSwiftsWasmExports {
  readonly mem: WebAssembly.Memory;
  prepCliffProbes(): number;
  buildSwiftRecords(): number;
  packVisibleSwifts(): number;
}

export interface CanyonSwiftsWasmKernel {
  readonly wasmByteLength: number;
  readonly cfgF64: Float64Array;
  readonly cfgI32: Int32Array;
  readonly probeCliffS: Float64Array;
  readonly probeCliffU: Float64Array;
  readonly probeHC: Float64Array;
  readonly probeHSP: Float64Array;
  readonly probeHSM: Float64Array;
  readonly probeHUP: Float64Array;
  readonly probeHUM: Float64Array;
  readonly probeValid: Uint8Array;
  readonly recAbsS: Float64Array;
  readonly recU: Float64Array;
  readonly recAltHM: Float64Array;
  readonly recOrbitR: Float64Array;
  readonly recWallTanS: Float64Array;
  readonly recWallTanU: Float64Array;
  readonly recWingspan: Float64Array;
  readonly recPhase: Float64Array;
  readonly recCircuitMode: Float64Array;
  readonly recSpeedDir: Float64Array;
  readonly recVariant: Float64Array;
  readonly outPacked: Float32Array;
  activeTag: number;
  activeGen: number;
  prepCliffProbes(): number;
  buildSwiftRecords(): number;
  packVisibleSwifts(): number;
}

let forceTsFallback = false;
let cachedModule: WebAssembly.Module | null | undefined;
let cachedKernel: CanyonSwiftsWasmKernel | null | undefined;

const B64_LUT = new Int16Array(128).fill(-1);
{
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < alphabet.length; i++) {
    B64_LUT[alphabet.charCodeAt(i)] = i;
  }
}

/** Pure-JS `atob`-free base64 decoder safe in Workers, browsers, and Node. */
export function decodeCanyonSwiftsWasmBase64(b64: string): Uint8Array<ArrayBuffer> {
  let cleanLen = b64.length;
  while (cleanLen > 0 && b64.charCodeAt(cleanLen - 1) === 61) cleanLen--;
  if (cleanLen === 0 || (cleanLen & 3) === 1) {
    return new Uint8Array(new ArrayBuffer(0));
  }
  const outLen = (cleanLen * 3) >> 2;
  const out = new Uint8Array(new ArrayBuffer(outLen));
  let p = 0;
  for (let i = 0; i < cleanLen; i += 4) {
    const c0 = b64.charCodeAt(i);
    const c1 = b64.charCodeAt(i + 1);
    const a = c0 < 128 ? (B64_LUT[c0] ?? -1) : -1;
    const b = c1 < 128 ? (B64_LUT[c1] ?? -1) : -1;
    const c2 = i + 2 < cleanLen ? b64.charCodeAt(i + 2) : 65;
    const c3 = i + 3 < cleanLen ? b64.charCodeAt(i + 3) : 65;
    const c = i + 2 < cleanLen ? (c2 < 128 ? (B64_LUT[c2] ?? -1) : -1) : 0;
    const d = i + 3 < cleanLen ? (c3 < 128 ? (B64_LUT[c3] ?? -1) : -1) : 0;
    if (a < 0 || b < 0 || c < 0 || d < 0) return new Uint8Array(new ArrayBuffer(0));
    out[p++] = (a << 2) | (b >> 4);
    if (i + 2 < cleanLen) out[p++] = ((b & 15) << 4) | (c >> 2);
    if (i + 3 < cleanLen) out[p++] = ((c & 3) << 6) | d;
  }
  return out;
}

export function getCanyonSwiftsWasmBytes(): Uint8Array<ArrayBuffer> {
  return decodeCanyonSwiftsWasmBase64(RENDER_CANYON_SWIFTS_KERNEL_WASM_B64);
}

export function getCanyonSwiftsWasmModule(): WebAssembly.Module | null {
  if (forceTsFallback) return null;
  if (cachedModule !== undefined) return cachedModule;
  if (typeof WebAssembly === 'undefined' || typeof WebAssembly.Module !== 'function') {
    cachedModule = null;
    return null;
  }
  try {
    const bytes = getCanyonSwiftsWasmBytes();
    if (bytes.byteLength === 0 || bytes.byteLength > CANYON_SWIFTS_WASM_MAX_BYTES) {
      cachedModule = null;
      return null;
    }
    const mod = new WebAssembly.Module(bytes);
    if (WebAssembly.Module.imports(mod).length !== 0) {
      cachedModule = null;
      return null;
    }
    cachedModule = mod;
    return cachedModule;
  } catch {
    cachedModule = null;
    return null;
  }
}

function initCanyonSwiftsWasmKernel(): CanyonSwiftsWasmKernel | null {
  const mod = getCanyonSwiftsWasmModule();
  if (!mod) return null;
  try {
    const bytes = getCanyonSwiftsWasmBytes();
    const instance = new WebAssembly.Instance(mod);
    const exports = instance.exports as unknown as CanyonSwiftsWasmExports;
    if (
      !exports.mem ||
      typeof exports.prepCliffProbes !== 'function' ||
      typeof exports.buildSwiftRecords !== 'function' ||
      typeof exports.packVisibleSwifts !== 'function'
    ) {
      return null;
    }

    const buf = exports.mem.buffer;
    if (buf.byteLength > CANYON_SWIFTS_WASM_MAX_PAGES * 65_536) return null;

    return {
      wasmByteLength: bytes.byteLength,
      cfgF64: new Float64Array(buf, 0, 16),
      cfgI32: new Int32Array(buf, 128, 16),
      probeCliffS: new Float64Array(buf, 512, 292),
      probeCliffU: new Float64Array(buf, 2848, 292),
      probeHC: new Float64Array(buf, 7520, 292),
      probeHSP: new Float64Array(buf, 9856, 292),
      probeHSM: new Float64Array(buf, 12192, 292),
      probeHUP: new Float64Array(buf, 14528, 292),
      probeHUM: new Float64Array(buf, 16864, 292),
      probeValid: new Uint8Array(buf, 19200, 292),
      recAbsS: new Float64Array(buf, 20480, CANYON_SWIFTS_WASM_MAX_RECORDS),
      recU: new Float64Array(buf, 22784, CANYON_SWIFTS_WASM_MAX_RECORDS),
      recAltHM: new Float64Array(buf, 25088, CANYON_SWIFTS_WASM_MAX_RECORDS),
      recOrbitR: new Float64Array(buf, 27392, CANYON_SWIFTS_WASM_MAX_RECORDS),
      recWallTanS: new Float64Array(buf, 29696, CANYON_SWIFTS_WASM_MAX_RECORDS),
      recWallTanU: new Float64Array(buf, 32000, CANYON_SWIFTS_WASM_MAX_RECORDS),
      recWingspan: new Float64Array(buf, 34304, CANYON_SWIFTS_WASM_MAX_RECORDS),
      recPhase: new Float64Array(buf, 36608, CANYON_SWIFTS_WASM_MAX_RECORDS),
      recCircuitMode: new Float64Array(buf, 38912, CANYON_SWIFTS_WASM_MAX_RECORDS),
      recSpeedDir: new Float64Array(buf, 41216, CANYON_SWIFTS_WASM_MAX_RECORDS),
      recVariant: new Float64Array(buf, 43520, CANYON_SWIFTS_WASM_MAX_RECORDS),
      outPacked: new Float32Array(buf, 49152, 144 * 12),
      activeTag: -1,
      activeGen: -1,
      prepCliffProbes: exports.prepCliffProbes,
      buildSwiftRecords: exports.buildSwiftRecords,
      packVisibleSwifts: exports.packVisibleSwifts,
    };
  } catch {
    return null;
  }
}

export function getCanyonSwiftsWasmKernel(): CanyonSwiftsWasmKernel | null {
  if (forceTsFallback) return null;
  if (cachedKernel === undefined) {
    cachedKernel = initCanyonSwiftsWasmKernel();
  }
  return cachedKernel;
}

export function isCanyonSwiftsWasmActive(): boolean {
  return getCanyonSwiftsWasmKernel() !== null;
}

export function setForceCanyonSwiftsTsFallback(force: boolean): void {
  forceTsFallback = force;
}

export function resetCanyonSwiftsWasmForTests(): void {
  forceTsFallback = false;
  cachedModule = undefined;
  cachedKernel = undefined;
}

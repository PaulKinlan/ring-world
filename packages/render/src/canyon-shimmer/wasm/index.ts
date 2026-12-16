// Zero-import synchronous WASM kernel wrapper for `render/canyon-shimmer`
// (`packages/render/src/canyon-shimmer/placement.ts`).
// Uses pure-JS Int16Array B64_LUT decoding and fixed 2-page static linear memory
// with transparent TypeScript fallback when WebAssembly compilation is unavailable.
import { createWasmIdleController, RENDER_WASM_TIER1B_IDLE_MS } from '../../wasm-idle.ts';
import { CANYON_SHIMMER_KERNEL_WASM_B64 } from './bytes.ts';

export const CANYON_SHIMMER_MAX_WASM_CELLS = 256;
export const CANYON_SHIMMER_F64_STRIDE = 8;
export const CANYON_SHIMMER_F32_STRIDE = 8;

const OFF_OFFSETS = 0;
const OFF_CAND_U = 4096;
const OFF_CAND_TS0 = 6144;
const OFF_CAND_S_OFF = 8192;
const OFF_CAND_H = 14336;
const OFF_NEXT_OFF = 18432;
const OFF_VEILS_F64 = 24576;
const OFF_OUT_F32 = 40960;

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

/** Decoded bytes of the zero-import `canyon-shimmer` WASM kernel (`<= 4,096 B`). */
export function getCanyonShimmerWasmBytes(): Uint8Array<ArrayBuffer> {
  if (cachedBytes === null) {
    cachedBytes = decodeBase64(CANYON_SHIMMER_KERNEL_WASM_B64);
  }
  return cachedBytes;
}

export interface CanyonShimmerWasmExports {
  readonly mem: WebAssembly.Memory;
  prepCanyonCells(
    startOff: number,
    offsetCount: number,
    candBase: number,
    maxBatch: number,
    cellS: number,
    cellU: number,
    totalCellsS: number,
    halfW: number,
    circ: number,
    seedLow: number,
    selectChance: number,
    bands: number,
    tileBaseM: number,
  ): number;
  evalCanyonVeils(probedCount: number, cap: number, seedLow: number): number;
  packCanyonVeils(count: number, camS: number, camU: number, circ: number): void;
}

export interface CanyonShimmerWasmKernel {
  readonly exports: CanyonShimmerWasmExports;
  readonly offsetsI32: Int32Array;
  readonly nextOffI32: Int32Array;
  readonly candU: Float64Array;
  readonly candTs0: Float64Array;
  readonly candSOff: Float64Array;
  readonly candH: Float64Array;
  readonly veilsF64: Float64Array;
  readonly veilSlices: readonly Float64Array[];
  readonly outF32: Float32Array;
  readonly outSlices: readonly Float32Array[];
  offsetsLoaded: boolean;
}

let cachedModule: WebAssembly.Module | null = null;
let cachedKernel: CanyonShimmerWasmKernel | null | undefined;
let forceFallback = false;

const idleCtrl = createWasmIdleController(() => {
  cachedKernel = undefined;
}, RENDER_WASM_TIER1B_IDLE_MS);

/** Releases the 2-page canyon-shimmer WASM instance while keeping the compiled Module cached. */
export function disposeCanyonShimmerWasmInstance(): void {
  idleCtrl.dispose();
}

/** Returns live WASM linear memory bytes held by the cached canyon-shimmer instance (0 when idle-disposed). */
export function getCanyonShimmerWasmMemoryBytesForTest(): number {
  return cachedKernel ? cachedKernel.exports.mem.buffer.byteLength : 0;
}

function initKernel(): CanyonShimmerWasmKernel | null {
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
      cachedModule = new WebAssembly.Module(getCanyonShimmerWasmBytes());
    }
    const inst = new WebAssembly.Instance(cachedModule);
    const exp = inst.exports as Partial<CanyonShimmerWasmExports>;
    if (
      !exp.mem ||
      typeof exp.prepCanyonCells !== 'function' ||
      typeof exp.evalCanyonVeils !== 'function' ||
      typeof exp.packCanyonVeils !== 'function'
    ) {
      return null;
    }
    const buf = exp.mem.buffer;
    const veilsF64 = new Float64Array(
      buf,
      OFF_VEILS_F64,
      CANYON_SHIMMER_MAX_WASM_CELLS * CANYON_SHIMMER_F64_STRIDE,
    );
    const veilSlices: Float64Array[] = new Array(257);
    const outF32 = new Float32Array(
      buf,
      OFF_OUT_F32,
      CANYON_SHIMMER_MAX_WASM_CELLS * CANYON_SHIMMER_F32_STRIDE,
    );
    const outSlices: Float32Array[] = new Array(257);
    for (let i = 0; i <= 256; i += 1) {
      veilSlices[i] = veilsF64.subarray(0, i * CANYON_SHIMMER_F64_STRIDE);
      outSlices[i] = outF32.subarray(0, i * CANYON_SHIMMER_F32_STRIDE);
    }
    return {
      exports: exp as CanyonShimmerWasmExports,
      offsetsI32: new Int32Array(buf, OFF_OFFSETS, CANYON_SHIMMER_MAX_WASM_CELLS * 2),
      nextOffI32: new Int32Array(buf, OFF_NEXT_OFF, 1),
      candU: new Float64Array(buf, OFF_CAND_U, CANYON_SHIMMER_MAX_WASM_CELLS),
      candTs0: new Float64Array(buf, OFF_CAND_TS0, CANYON_SHIMMER_MAX_WASM_CELLS),
      candSOff: new Float64Array(buf, OFF_CAND_S_OFF, CANYON_SHIMMER_MAX_WASM_CELLS),
      candH: new Float64Array(buf, OFF_CAND_H, CANYON_SHIMMER_MAX_WASM_CELLS),
      veilsF64,
      veilSlices,
      outF32,
      outSlices,
      offsetsLoaded: false,
    };
  } catch {
    return null;
  }
}

/** Returns the cached zero-import WASM kernel, or `null` when fallback is active or unavailable. */
export function getCanyonShimmerWasmKernel(): CanyonShimmerWasmKernel | null {
  if (forceFallback) return null;
  if (cachedKernel === undefined) {
    cachedKernel = initKernel();
  }
  if (cachedKernel !== null) idleCtrl.touch();
  return cachedKernel;
}

/** Forces pure TypeScript fallback in tests without mutating globals. */
export function setCanyonShimmerWasmFallbackForTest(disabled: boolean): void {
  forceFallback = disabled;
}

/** Clears cached WASM instance state so runtime availability can be re-tested cleanly. */
export function resetCanyonShimmerWasmCacheForTests(): void {
  idleCtrl.clear();
  cachedModule = null;
  cachedKernel = undefined;
  cachedBytes = null;
}

// Zero-import synchronous WASM kernel wrapper for `render/lagoon-shafts`
// (`packages/render/src/lagoon-shafts/placement.ts`).
// Uses pure-JS Int16Array B64_LUT decoding and fixed 3-page static linear memory
// with transparent TypeScript fallback when WebAssembly compilation is unavailable.
import { createWasmIdleController, RENDER_WASM_TIER1B_IDLE_MS } from '../../wasm-idle.ts';
import { LAGOON_SHAFTS_KERNEL_WASM_B64 } from './bytes.ts';

export const LAGOON_SHAFTS_MAX_WASM_CELLS = 1024;
export const LAGOON_SHAFTS_ANCHOR_F64_STRIDE = 12;
export const LAGOON_SHAFTS_OUT_F32_STRIDE = 12;

const OFF_CAND_ABS_S = 0;
const OFF_CAND_ABS_U = 8192;
const OFF_CAND_HALF_W = 16384;
const OFF_CAND_H = 24576;
const OFF_ANCHORS_F64 = 49152;
const OFF_OUT_F32 = 147456;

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

/** Decoded bytes of the zero-import `lagoon-shafts` WASM kernel (`<= 4,096 B`). */
export function getLagoonShaftsWasmBytes(): Uint8Array<ArrayBuffer> {
  if (cachedBytes === null) {
    cachedBytes = decodeBase64(LAGOON_SHAFTS_KERNEL_WASM_B64);
  }
  return cachedBytes;
}

export interface LagoonShaftsWasmExports {
  readonly mem: WebAssembly.Memory;
  prepLagoonCells(
    seedLo: number,
    centerCellS: number,
    centerCellU: number,
    totalCellsS: number,
    cellSizeM: number,
    circ: number,
    halfWidth: number,
    gridRadius: number,
    effectiveSpawn: number,
    bands: number,
  ): number;
  evalLagoonAnchors(candCount: number, seedLo: number, biomeScale: number): number;
  packLagoonShafts(
    anchorCount: number,
    camS: number,
    camU: number,
    circ: number,
    farDistSq: number,
    sunStrength: number,
    maxInstances: number,
  ): number;
}

export interface LagoonShaftsWasmKernel {
  readonly exports: LagoonShaftsWasmExports;
  readonly candAbsS: Float64Array;
  readonly candAbsU: Float64Array;
  readonly candHalfW: Float64Array;
  readonly candH: Float64Array;
  readonly anchorsF64: Float64Array;
  readonly outF32: Float32Array;
  readonly outSlices: readonly Float32Array[];
}

let cachedModule: WebAssembly.Module | null = null;
let cachedKernel: LagoonShaftsWasmKernel | null | undefined;
let forceFallback = false;

const idleCtrl = createWasmIdleController(() => {
  cachedKernel = undefined;
}, RENDER_WASM_TIER1B_IDLE_MS);

/** Releases the 3-page lagoon-shafts WASM instance while keeping the compiled Module cached. */
export function disposeLagoonShaftsWasmInstance(): void {
  idleCtrl.dispose();
}

/** Returns live WASM linear memory bytes held by the cached lagoon-shafts instance (0 when idle-disposed). */
export function getLagoonShaftsWasmMemoryBytesForTest(): number {
  return cachedKernel ? cachedKernel.exports.mem.buffer.byteLength : 0;
}

function initKernel(): LagoonShaftsWasmKernel | null {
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
      cachedModule = new WebAssembly.Module(getLagoonShaftsWasmBytes());
    }
    const inst = new WebAssembly.Instance(cachedModule);
    const exp = inst.exports as Partial<LagoonShaftsWasmExports>;
    if (
      !exp.mem ||
      typeof exp.prepLagoonCells !== 'function' ||
      typeof exp.evalLagoonAnchors !== 'function' ||
      typeof exp.packLagoonShafts !== 'function'
    ) {
      return null;
    }
    const buf = exp.mem.buffer;
    const outF32 = new Float32Array(
      buf,
      OFF_OUT_F32,
      LAGOON_SHAFTS_MAX_WASM_CELLS * LAGOON_SHAFTS_OUT_F32_STRIDE,
    );
    const outSlices: Float32Array[] = new Array(129);
    for (let i = 0; i <= 128; i += 1) {
      outSlices[i] = outF32.subarray(0, i * LAGOON_SHAFTS_OUT_F32_STRIDE);
    }
    return {
      exports: exp as LagoonShaftsWasmExports,
      candAbsS: new Float64Array(buf, OFF_CAND_ABS_S, LAGOON_SHAFTS_MAX_WASM_CELLS),
      candAbsU: new Float64Array(buf, OFF_CAND_ABS_U, LAGOON_SHAFTS_MAX_WASM_CELLS),
      candHalfW: new Float64Array(buf, OFF_CAND_HALF_W, LAGOON_SHAFTS_MAX_WASM_CELLS),
      candH: new Float64Array(buf, OFF_CAND_H, LAGOON_SHAFTS_MAX_WASM_CELLS),
      anchorsF64: new Float64Array(
        buf,
        OFF_ANCHORS_F64,
        LAGOON_SHAFTS_MAX_WASM_CELLS * LAGOON_SHAFTS_ANCHOR_F64_STRIDE,
      ),
      outF32,
      outSlices,
    };
  } catch {
    return null;
  }
}

/** Returns the cached zero-import WASM kernel, or `null` when fallback is active or unavailable. */
export function getLagoonShaftsWasmKernel(): LagoonShaftsWasmKernel | null {
  if (forceFallback) return null;
  if (cachedKernel === undefined) {
    cachedKernel = initKernel();
  }
  if (cachedKernel !== null) idleCtrl.touch();
  return cachedKernel;
}

/** Forces pure TypeScript fallback in tests without mutating globals. */
export function setLagoonShaftsWasmFallbackForTest(disabled: boolean): void {
  forceFallback = disabled;
}

/** Clears cached WASM instance state so runtime availability can be re-tested cleanly. */
export function resetLagoonShaftsWasmCacheForTests(): void {
  idleCtrl.clear();
  cachedModule = null;
  cachedKernel = undefined;
  cachedBytes = null;
}

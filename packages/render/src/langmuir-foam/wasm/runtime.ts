// Zero-dependency linear-memory WASM runtime & view builder for `render/langmuir-foam`.
// Decodes base64 via pure-JS lookup table without browser/Node helpers and degrades cleanly to
// an identically laid-out pure-TS ArrayBuffer when `WebAssembly` is unavailable.
import { LANGMUIR_FOAM_KERNEL_WASM_B64 } from './bytes.ts';

export const LANGMUIR_FOAM_WASM_MAX_CELLS = 1376;
export const LANGMUIR_FOAM_WASM_MAX_INSTANCES = 128;
export const LANGMUIR_FOAM_WASM_INSTANCE_FLOATS = 12;
export const LANGMUIR_FOAM_WASM_STATIC_F32S = 6;
const LANGMUIR_FOAM_BACKING_BYTES = 131_072;

export const LF_I32_TOTAL_CELLS_S = 0;
export const LF_I32_CENTER_CELL_S = 1;
export const LF_I32_CENTER_CELL_U = 2;
export const LF_I32_SEED_LO = 3;
export const LF_I32_BANDS = 4;
export const LF_I32_GRID_RADIUS = 5;
export const LF_I32_MAX_INSTANCES = 6;
export const LF_I32_ANCHOR_COUNT = 7;

export const LF_F64_CELL_SIZE_M = 0;
export const LF_F64_CIRC = 1;
export const LF_F64_HALF_WIDTH = 2;
export const LF_F64_SPAWN_CHANCE = 3;
export const LF_F64_MAX_WATER_H_M = 4;

export const LF_SF32_BASE_Z = 0;
export const LF_SF32_STREAK_FREQ = 1;
export const LF_SF32_PHASE01 = 2;
export const LF_SF32_DEPTH_WEIGHT = 3;
export const LF_SF32_SEED01 = 4;
export const LF_SF32_YAW_JITTER = 5;

const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_LOOKUP = new Int16Array(128).fill(-1);
for (let i = 0; i < B64_ALPHABET.length; i++) {
  B64_LOOKUP[B64_ALPHABET.charCodeAt(i)] = i;
}

export function decodeLangmuirFoamKernelBytes(
  b64 = LANGMUIR_FOAM_KERNEL_WASM_B64,
): Uint8Array<ArrayBuffer> {
  let len = b64.length;
  while (len > 0 && b64.charCodeAt(len - 1) === 61) len--;
  if (len === 0 || (len & 3) === 1) return new Uint8Array(0);
  const outLen = (len * 3) >> 2;
  const out = new Uint8Array(outLen);
  let i = 0;
  let j = 0;
  while (i + 3 < len) {
    const c0 = b64.charCodeAt(i++);
    const c1 = b64.charCodeAt(i++);
    const c2 = b64.charCodeAt(i++);
    const c3 = b64.charCodeAt(i++);
    const v0 = c0 < 128 ? (B64_LOOKUP[c0] ?? -1) : -1;
    const v1 = c1 < 128 ? (B64_LOOKUP[c1] ?? -1) : -1;
    const v2 = c2 < 128 ? (B64_LOOKUP[c2] ?? -1) : -1;
    const v3 = c3 < 128 ? (B64_LOOKUP[c3] ?? -1) : -1;
    if (v0 < 0 || v1 < 0 || v2 < 0 || v3 < 0) return new Uint8Array(0);
    const n = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3;
    out[j++] = (n >> 16) & 255;
    out[j++] = (n >> 8) & 255;
    out[j++] = n & 255;
  }
  const rem = len - i;
  if (rem === 2) {
    const c0 = b64.charCodeAt(i++);
    const c1 = b64.charCodeAt(i);
    const v0 = c0 < 128 ? (B64_LOOKUP[c0] ?? -1) : -1;
    const v1 = c1 < 128 ? (B64_LOOKUP[c1] ?? -1) : -1;
    if (v0 < 0 || v1 < 0) return new Uint8Array(0);
    out[j] = ((v0 << 2) | (v1 >> 4)) & 255;
  } else if (rem === 3) {
    const c0 = b64.charCodeAt(i++);
    const c1 = b64.charCodeAt(i++);
    const c2 = b64.charCodeAt(i);
    const v0 = c0 < 128 ? (B64_LOOKUP[c0] ?? -1) : -1;
    const v1 = c1 < 128 ? (B64_LOOKUP[c1] ?? -1) : -1;
    const v2 = c2 < 128 ? (B64_LOOKUP[c2] ?? -1) : -1;
    if (v0 < 0 || v1 < 0 || v2 < 0) return new Uint8Array(0);
    const n = (v0 << 10) | (v1 << 4) | (v2 >> 2);
    out[j++] = (n >> 8) & 255;
    out[j] = n & 255;
  }
  return out;
}

export interface LangmuirFoamWasmViews {
  readonly hasWasm: boolean;
  readonly prepFoamCells: (() => number) | null;
  readonly evalFoamAnchor:
    | ((candIdx: number, h: number, maxWaterHM: number, anchorCount: number) => number)
    | null;
  readonly packFoamInstances:
    | ((
        anchorCount: number,
        maxInstances: number,
        camS: number,
        camU: number,
        circ: number,
        farDistSq: number,
        wS: number,
        wU: number,
        windStrength: number,
      ) => number)
    | null;
  readonly cfgI32: Int32Array;
  readonly cfgF64: Float64Array;
  readonly instances: Float32Array;
  readonly candCellS: Int32Array;
  readonly candCellU: Int32Array;
  readonly anchorAbsS: Float64Array;
  readonly anchorAbsU: Float64Array;
  readonly anchorHalfLenM: Float64Array;
  readonly anchorHalfWidthM: Float64Array;
  readonly anchorCosYaw: Float64Array;
  readonly anchorSinYaw: Float64Array;
  readonly anchorIntensity: Float64Array;
  readonly anchorStaticF32: Float32Array;
}

let cachedModule: WebAssembly.Module | null | undefined;
let forcedTsFallback = false;

export function setForceLangmuirFoamTsFallback(forced: boolean): void {
  forcedTsFallback = forced;
}

export function isLangmuirFoamTsFallbackForced(): boolean {
  return forcedTsFallback;
}

export function resetLangmuirFoamWasmModuleCache(): void {
  cachedModule = undefined;
}

function getCompiledModule(): WebAssembly.Module | null {
  if (cachedModule !== undefined) return cachedModule;
  try {
    if (typeof WebAssembly === 'undefined' || typeof WebAssembly.Module !== 'function') {
      cachedModule = null;
      return null;
    }
    const bytes = decodeLangmuirFoamKernelBytes();
    if (bytes.byteLength === 0) {
      cachedModule = null;
      return null;
    }
    cachedModule = new WebAssembly.Module(bytes);
    return cachedModule;
  } catch {
    cachedModule = null;
    return null;
  }
}

function bindViews(
  buffer: ArrayBuffer,
  prepFoamCells: LangmuirFoamWasmViews['prepFoamCells'],
  evalFoamAnchor: LangmuirFoamWasmViews['evalFoamAnchor'],
  packFoamInstances: LangmuirFoamWasmViews['packFoamInstances'],
): LangmuirFoamWasmViews {
  return {
    hasWasm: prepFoamCells !== null && evalFoamAnchor !== null && packFoamInstances !== null,
    prepFoamCells,
    evalFoamAnchor,
    packFoamInstances,
    cfgI32: new Int32Array(buffer, 0, 16),
    cfgF64: new Float64Array(buffer, 64, 16),
    instances: new Float32Array(
      buffer,
      256,
      LANGMUIR_FOAM_WASM_MAX_INSTANCES * LANGMUIR_FOAM_WASM_INSTANCE_FLOATS,
    ),
    candCellS: new Int32Array(buffer, 6400, LANGMUIR_FOAM_WASM_MAX_CELLS),
    candCellU: new Int32Array(buffer, 11904, LANGMUIR_FOAM_WASM_MAX_CELLS),
    anchorAbsS: new Float64Array(buffer, 17408, LANGMUIR_FOAM_WASM_MAX_CELLS),
    anchorAbsU: new Float64Array(buffer, 28416, LANGMUIR_FOAM_WASM_MAX_CELLS),
    anchorHalfLenM: new Float64Array(buffer, 39424, LANGMUIR_FOAM_WASM_MAX_CELLS),
    anchorHalfWidthM: new Float64Array(buffer, 50432, LANGMUIR_FOAM_WASM_MAX_CELLS),
    anchorCosYaw: new Float64Array(buffer, 61440, LANGMUIR_FOAM_WASM_MAX_CELLS),
    anchorSinYaw: new Float64Array(buffer, 72448, LANGMUIR_FOAM_WASM_MAX_CELLS),
    anchorIntensity: new Float64Array(buffer, 83456, LANGMUIR_FOAM_WASM_MAX_CELLS),
    anchorStaticF32: new Float32Array(
      buffer,
      94464,
      LANGMUIR_FOAM_WASM_MAX_CELLS * LANGMUIR_FOAM_WASM_STATIC_F32S,
    ),
  };
}

export function createLangmuirFoamWasmViews(): LangmuirFoamWasmViews {
  const mod = getCompiledModule();
  if (mod !== null) {
    try {
      const instance = new WebAssembly.Instance(mod, {});
      const mem = instance.exports.mem;
      const prepFoamCells = instance.exports.prepFoamCells;
      const evalFoamAnchor = instance.exports.evalFoamAnchor;
      const packFoamInstances = instance.exports.packFoamInstances;
      if (
        mem instanceof WebAssembly.Memory &&
        typeof prepFoamCells === 'function' &&
        typeof evalFoamAnchor === 'function' &&
        typeof packFoamInstances === 'function' &&
        mem.buffer.byteLength >= LANGMUIR_FOAM_BACKING_BYTES
      ) {
        return bindViews(
          mem.buffer,
          prepFoamCells as LangmuirFoamWasmViews['prepFoamCells'],
          evalFoamAnchor as LangmuirFoamWasmViews['evalFoamAnchor'],
          packFoamInstances as LangmuirFoamWasmViews['packFoamInstances'],
        );
      }
    } catch {
      // Fall through to pure-TS linear backing buffer.
    }
  }
  return bindViews(new ArrayBuffer(LANGMUIR_FOAM_BACKING_BYTES), null, null, null);
}

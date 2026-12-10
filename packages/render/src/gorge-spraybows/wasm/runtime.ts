// Zero-dependency linear-memory WASM runtime & view builder for `render/gorge-spraybows`.
// Decodes base64 via pure-JS lookup table without browser/Node helpers and degrades cleanly to
// an identically laid-out pure-TS ArrayBuffer when `WebAssembly` is unavailable.
import { GORGE_SPRAYBOWS_KERNEL_WASM_B64 } from './bytes.ts';

export const GORGE_SPRAYBOWS_WASM_MAX_CELLS = 1104;
export const GORGE_SPRAYBOWS_WASM_MAX_INSTANCES = 128;
export const GORGE_SPRAYBOWS_WASM_INSTANCE_FLOATS = 12;
export const GORGE_SPRAYBOWS_WASM_STATIC_F32S = 8;
const GORGE_SPRAYBOWS_BACKING_BYTES = 131_072;

export const GS_I32_TOTAL_CELLS_S = 0;
export const GS_I32_CENTER_CELL_S = 1;
export const GS_I32_CENTER_CELL_U = 2;
export const GS_I32_SEED_LO = 3;
export const GS_I32_BANDS = 4;
export const GS_I32_GRID_RADIUS = 5;
export const GS_I32_MAX_INSTANCES = 6;
export const GS_I32_ANCHOR_COUNT = 7;

export const GS_F64_CELL_SIZE_M = 0;
export const GS_F64_CIRC = 1;
export const GS_F64_HALF_WIDTH = 2;
export const GS_F64_PROBE_STEP_M = 3;
export const GS_F64_EFFECTIVE_SPAWN = 4;
export const GS_F64_BIOME_SCALE = 5;

export const GS_SF32_BASE_Z = 0;
export const GS_SF32_HEIGHT_M = 1;
export const GS_SF32_DRIFT_S = 2;
export const GS_SF32_DRIFT_U = 3;
export const GS_SF32_ARC_TILT = 4;
export const GS_SF32_PHASE01 = 5;
export const GS_SF32_SHIMMER_FREQ = 6;
export const GS_SF32_SEED01 = 7;

const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_LOOKUP = new Int16Array(128).fill(-1);
for (let i = 0; i < B64_ALPHABET.length; i++) {
  B64_LOOKUP[B64_ALPHABET.charCodeAt(i)] = i;
}

export function decodeGorgeSpraybowsKernelBytes(
  b64 = GORGE_SPRAYBOWS_KERNEL_WASM_B64,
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

export interface GorgeSpraybowsWasmViews {
  readonly hasWasm: boolean;
  readonly prepGorgeCells: (() => number) | null;
  readonly evalGorgeCell:
    | ((
        candIdx: number,
        h0: number,
        hPS: number,
        hMS: number,
        hPU: number,
        hMU: number,
        anchorCount: number,
      ) => number)
    | null;
  readonly packGorgeInstances:
    | ((
        anchorCount: number,
        maxInstances: number,
        camS: number,
        camU: number,
        circ: number,
        farDistSq: number,
        sunStrength: number,
      ) => number)
    | null;
  readonly cfgI32: Int32Array;
  readonly cfgF64: Float64Array;
  readonly instances: Float32Array;
  readonly candCellS: Int32Array;
  readonly candCellU: Int32Array;
  readonly anchorAbsS: Float64Array;
  readonly anchorAbsU: Float64Array;
  readonly anchorHalfWidthM: Float64Array;
  readonly anchorIntensity: Float64Array;
  readonly candSMinus: Float64Array;
  readonly anchorStaticF32: Float32Array;
}

let cachedModule: WebAssembly.Module | null | undefined;
let forcedTsFallback = false;

export function setForceGorgeSpraybowsTsFallback(forced: boolean): void {
  forcedTsFallback = forced;
}

export function isGorgeSpraybowsTsFallbackForced(): boolean {
  return forcedTsFallback;
}

export function resetGorgeSpraybowsWasmModuleCache(): void {
  cachedModule = undefined;
}

function getCompiledModule(): WebAssembly.Module | null {
  if (cachedModule !== undefined) return cachedModule;
  try {
    if (typeof WebAssembly === 'undefined' || typeof WebAssembly.Module !== 'function') {
      cachedModule = null;
      return null;
    }
    const bytes = decodeGorgeSpraybowsKernelBytes();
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
  prepGorgeCells: GorgeSpraybowsWasmViews['prepGorgeCells'],
  evalGorgeCell: GorgeSpraybowsWasmViews['evalGorgeCell'],
  packGorgeInstances: GorgeSpraybowsWasmViews['packGorgeInstances'],
): GorgeSpraybowsWasmViews {
  return {
    hasWasm: prepGorgeCells !== null && evalGorgeCell !== null && packGorgeInstances !== null,
    prepGorgeCells,
    evalGorgeCell,
    packGorgeInstances,
    cfgI32: new Int32Array(buffer, 0, 16),
    cfgF64: new Float64Array(buffer, 64, 16),
    instances: new Float32Array(
      buffer,
      256,
      GORGE_SPRAYBOWS_WASM_MAX_INSTANCES * GORGE_SPRAYBOWS_WASM_INSTANCE_FLOATS,
    ),
    candCellS: new Int32Array(buffer, 6400, GORGE_SPRAYBOWS_WASM_MAX_CELLS),
    candCellU: new Int32Array(buffer, 10816, GORGE_SPRAYBOWS_WASM_MAX_CELLS),
    anchorAbsS: new Float64Array(buffer, 15232, GORGE_SPRAYBOWS_WASM_MAX_CELLS),
    anchorAbsU: new Float64Array(buffer, 24064, GORGE_SPRAYBOWS_WASM_MAX_CELLS),
    anchorHalfWidthM: new Float64Array(buffer, 32896, GORGE_SPRAYBOWS_WASM_MAX_CELLS),
    anchorIntensity: new Float64Array(buffer, 41728, GORGE_SPRAYBOWS_WASM_MAX_CELLS),
    candSMinus: new Float64Array(buffer, 50560, GORGE_SPRAYBOWS_WASM_MAX_CELLS),
    anchorStaticF32: new Float32Array(
      buffer,
      59392,
      GORGE_SPRAYBOWS_WASM_MAX_CELLS * GORGE_SPRAYBOWS_WASM_STATIC_F32S,
    ),
  };
}

export function createGorgeSpraybowsWasmViews(): GorgeSpraybowsWasmViews {
  const mod = getCompiledModule();
  if (mod !== null) {
    try {
      const instance = new WebAssembly.Instance(mod, {});
      const mem = instance.exports.mem;
      const prepGorgeCells = instance.exports.prepGorgeCells;
      const evalGorgeCell = instance.exports.evalGorgeCell;
      const packGorgeInstances = instance.exports.packGorgeInstances;
      if (
        mem instanceof WebAssembly.Memory &&
        typeof prepGorgeCells === 'function' &&
        typeof evalGorgeCell === 'function' &&
        typeof packGorgeInstances === 'function' &&
        mem.buffer.byteLength >= GORGE_SPRAYBOWS_BACKING_BYTES
      ) {
        return bindViews(
          mem.buffer,
          prepGorgeCells as GorgeSpraybowsWasmViews['prepGorgeCells'],
          evalGorgeCell as GorgeSpraybowsWasmViews['evalGorgeCell'],
          packGorgeInstances as GorgeSpraybowsWasmViews['packGorgeInstances'],
        );
      }
    } catch {
      // Fall through to pure-TS linear backing buffer.
    }
  }
  return bindViews(new ArrayBuffer(GORGE_SPRAYBOWS_BACKING_BYTES), null, null, null);
}

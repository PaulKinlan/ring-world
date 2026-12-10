// Zero-dependency linear-memory WASM runtime & view builder for `render/valley-inversion`.
// Decodes base64 via pure-JS lookup table without browser/Node helpers and degrades cleanly to
// an identically laid-out pure-TS ArrayBuffer when `WebAssembly` is unavailable.
import { VALLEY_INVERSION_KERNEL_WASM_B64 } from './bytes.ts';

export const VALLEY_INVERSION_WASM_MAX_CELLS = 640;
export const VALLEY_INVERSION_WASM_MAX_GRID_RADIUS = 12;
export const VALLEY_INVERSION_WASM_MAX_INSTANCES = 128;
export const VALLEY_INVERSION_WASM_INSTANCE_FLOATS = 12;
const VALLEY_INVERSION_BACKING_BYTES = 65_536;

export const VI_I32_TOTAL_CELLS_S = 0;
export const VI_I32_CENTER_CELL_S = 1;
export const VI_I32_CENTER_CELL_U = 2;
export const VI_I32_SEED_LO = 3;
export const VI_I32_BANDS = 4;
export const VI_I32_GRID_RADIUS = 5;
export const VI_I32_MAX_INSTANCES = 6;
export const VI_I32_ANCHOR_COUNT = 7;

export const VI_F64_CELL_SIZE_M = 0;
export const VI_F64_CIRC = 1;
export const VI_F64_HALF_WIDTH = 2;
export const VI_F64_PROBE_STEP_M = 3;
export const VI_F64_SPAWN_CHANCE = 4;

const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_LOOKUP = new Int16Array(128).fill(-1);
for (let i = 0; i < B64_ALPHABET.length; i++) {
  B64_LOOKUP[B64_ALPHABET.charCodeAt(i)] = i;
}

export function decodeValleyInversionKernelBytes(
  b64 = VALLEY_INVERSION_KERNEL_WASM_B64,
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

export interface ValleyInversionWasmViews {
  readonly hasWasm: boolean;
  readonly prepBasinCells: (() => number) | null;
  readonly evalBasinCell:
    | ((
        candIdx: number,
        h: number,
        hSp: number,
        hSm: number,
        hUp: number,
        hUm: number,
        anchorCount: number,
      ) => number)
    | null;
  readonly packBasinInstances:
    | ((
        anchorCount: number,
        maxInstances: number,
        camS: number,
        camU: number,
        circ: number,
        maxDistSq: number,
        maxDistM: number,
        twilightStrength: number,
      ) => number)
    | null;
  readonly cfgI32: Int32Array;
  readonly cfgF64: Float64Array;
  readonly instances: Float32Array;
  readonly candIsWrap: Int32Array;
  readonly candIu: Int32Array;
  readonly anchorAbsS: Float64Array;
  readonly anchorAbsU: Float64Array;
  readonly anchorHalfSpanS: Float64Array;
  readonly anchorHalfSpanU: Float64Array;
  readonly anchorCosYaw: Float64Array;
  readonly anchorSinYaw: Float64Array;
  readonly anchorFogZ: Float64Array;
  readonly anchorIntensity: Float64Array;
  readonly anchorPhase01: Float64Array;
  readonly anchorYawRad: Float64Array;
}

let cachedModule: WebAssembly.Module | null | undefined;
let forcedTsFallback = false;

export function setForceValleyInversionTsFallback(forced: boolean): void {
  forcedTsFallback = forced;
}

export function isValleyInversionTsFallbackForced(): boolean {
  return forcedTsFallback;
}

export function resetValleyInversionWasmModuleCache(): void {
  cachedModule = undefined;
}

function getCompiledModule(): WebAssembly.Module | null {
  if (cachedModule !== undefined) return cachedModule;
  try {
    if (typeof WebAssembly === 'undefined' || typeof WebAssembly.Module !== 'function') {
      cachedModule = null;
      return null;
    }
    const bytes = decodeValleyInversionKernelBytes();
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
  prepBasinCells: ValleyInversionWasmViews['prepBasinCells'],
  evalBasinCell: ValleyInversionWasmViews['evalBasinCell'],
  packBasinInstances: ValleyInversionWasmViews['packBasinInstances'],
): ValleyInversionWasmViews {
  return {
    hasWasm: prepBasinCells !== null && evalBasinCell !== null && packBasinInstances !== null,
    prepBasinCells,
    evalBasinCell,
    packBasinInstances,
    cfgI32: new Int32Array(buffer, 0, 16),
    cfgF64: new Float64Array(buffer, 64, 16),
    instances: new Float32Array(
      buffer,
      256,
      VALLEY_INVERSION_WASM_MAX_INSTANCES * VALLEY_INVERSION_WASM_INSTANCE_FLOATS,
    ),
    candIsWrap: new Int32Array(buffer, 6400, VALLEY_INVERSION_WASM_MAX_CELLS),
    candIu: new Int32Array(buffer, 8960, VALLEY_INVERSION_WASM_MAX_CELLS),
    anchorAbsS: new Float64Array(buffer, 11520, VALLEY_INVERSION_WASM_MAX_CELLS),
    anchorAbsU: new Float64Array(buffer, 16640, VALLEY_INVERSION_WASM_MAX_CELLS),
    anchorHalfSpanS: new Float64Array(buffer, 21760, VALLEY_INVERSION_WASM_MAX_CELLS),
    anchorHalfSpanU: new Float64Array(buffer, 26880, VALLEY_INVERSION_WASM_MAX_CELLS),
    anchorCosYaw: new Float64Array(buffer, 32000, VALLEY_INVERSION_WASM_MAX_CELLS),
    anchorSinYaw: new Float64Array(buffer, 37120, VALLEY_INVERSION_WASM_MAX_CELLS),
    anchorFogZ: new Float64Array(buffer, 42240, VALLEY_INVERSION_WASM_MAX_CELLS),
    anchorIntensity: new Float64Array(buffer, 47360, VALLEY_INVERSION_WASM_MAX_CELLS),
    anchorPhase01: new Float64Array(buffer, 52480, VALLEY_INVERSION_WASM_MAX_CELLS),
    anchorYawRad: new Float64Array(buffer, 57600, VALLEY_INVERSION_WASM_MAX_CELLS),
  };
}

export function createValleyInversionWasmViews(): ValleyInversionWasmViews {
  const mod = getCompiledModule();
  if (mod !== null) {
    try {
      const instance = new WebAssembly.Instance(mod, {});
      const mem = instance.exports.mem;
      const prepBasinCells = instance.exports.prepBasinCells;
      const evalBasinCell = instance.exports.evalBasinCell;
      const packBasinInstances = instance.exports.packBasinInstances;
      if (
        mem instanceof WebAssembly.Memory &&
        typeof prepBasinCells === 'function' &&
        typeof evalBasinCell === 'function' &&
        typeof packBasinInstances === 'function' &&
        mem.buffer.byteLength >= VALLEY_INVERSION_BACKING_BYTES
      ) {
        return bindViews(
          mem.buffer,
          prepBasinCells as ValleyInversionWasmViews['prepBasinCells'],
          evalBasinCell as ValleyInversionWasmViews['evalBasinCell'],
          packBasinInstances as ValleyInversionWasmViews['packBasinInstances'],
        );
      }
    } catch {
      // Fall through to pure-TS linear backing buffer.
    }
  }
  return bindViews(new ArrayBuffer(VALLEY_INVERSION_BACKING_BYTES), null, null, null);
}

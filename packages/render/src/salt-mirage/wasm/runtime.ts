// Zero-dependency linear-memory WASM runtime & view builder for `render/salt-mirage`.
// Decodes base64 via pure-JS lookup table without browser/Node helpers and degrades cleanly to
// an identically laid-out pure-TS ArrayBuffer when `WebAssembly` is unavailable.
import { SALT_MIRAGE_KERNEL_WASM_B64 } from './bytes.ts';

export const SALT_MIRAGE_WASM_MAX_CELLS = 1104;
export const SALT_MIRAGE_WASM_MAX_INSTANCES = 64;
export const SALT_MIRAGE_WASM_INSTANCE_FLOATS = 12;
export const SALT_MIRAGE_WASM_STATIC_F32S = 8;
const SALT_MIRAGE_BACKING_BYTES = 131_072;

export const SM_I32_TOTAL_CELLS_S = 0;
export const SM_I32_CENTER_CELL_S = 1;
export const SM_I32_CENTER_CELL_U = 2;
export const SM_I32_SEED_LO = 3;
export const SM_I32_BAND_PAIRS = 4;
export const SM_I32_GRID_RADIUS = 5;
export const SM_I32_BIOME_RICH = 6;

export const SM_F64_CELL_SIZE_M = 0;
export const SM_F64_CIRC = 1;
export const SM_F64_HALF_WIDTH = 2;
export const SM_F64_EFFECTIVE_SPAWN = 3;
export const SM_F64_MAX_SLOPE = 4;
export const SM_F64_INV_TWO_STEP = 5;

const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_LOOKUP = new Int16Array(128).fill(-1);
for (let i = 0; i < B64_ALPHABET.length; i++) {
  B64_LOOKUP[B64_ALPHABET.charCodeAt(i)] = i;
}

export function decodeSaltMirageKernelBytes(
  b64 = SALT_MIRAGE_KERNEL_WASM_B64,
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

export type PrepSaltMirageCellsFn = () => number;
export type EvalSaltMirageCellsFn = (candCount: number) => number;
export type PackSaltMirageInstancesFn = (
  anchorCount: number,
  maxInstances: number,
  camS: number,
  camU: number,
  circ: number,
) => number;

export interface SaltMirageWasmViews {
  readonly hasWasm: boolean;
  readonly prepSaltMirageCells: PrepSaltMirageCellsFn | null;
  readonly evalSaltMirageCells: EvalSaltMirageCellsFn | null;
  readonly packSaltMirageInstances: PackSaltMirageInstancesFn | null;
  readonly cfgI32: Int32Array;
  readonly cfgF64: Float64Array;
  readonly instances: Float32Array;
  readonly candIsWrap: Int32Array;
  readonly candIU: Int32Array;
  readonly candAbsS: Float64Array;
  readonly candAbsU: Float64Array;
  readonly anchorAbsS: Float64Array;
  readonly anchorAbsU: Float64Array;
  readonly anchorStaticF32: Float32Array;
  readonly probeH: Float64Array;
  readonly probeSp: Float64Array;
  readonly probeSm: Float64Array;
  readonly probeUp: Float64Array;
  readonly probeUm: Float64Array;
}

let cachedModule: WebAssembly.Module | null | undefined;
let forcedTsFallback = false;

export function setForceSaltMirageTsFallback(forced: boolean): void {
  forcedTsFallback = forced;
}

export function isSaltMirageTsFallbackForced(): boolean {
  return forcedTsFallback;
}

export function resetSaltMirageWasmModuleCache(): void {
  cachedModule = undefined;
}

function getCompiledModule(): WebAssembly.Module | null {
  if (cachedModule !== undefined) return cachedModule;
  try {
    if (typeof WebAssembly === 'undefined' || typeof WebAssembly.Module !== 'function') {
      cachedModule = null;
      return null;
    }
    const bytes = decodeSaltMirageKernelBytes();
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
  prepSaltMirageCells: PrepSaltMirageCellsFn | null,
  evalSaltMirageCells: EvalSaltMirageCellsFn | null,
  packSaltMirageInstances: PackSaltMirageInstancesFn | null,
): SaltMirageWasmViews {
  return {
    hasWasm:
      prepSaltMirageCells !== null &&
      evalSaltMirageCells !== null &&
      packSaltMirageInstances !== null,
    prepSaltMirageCells,
    evalSaltMirageCells,
    packSaltMirageInstances,
    cfgI32: new Int32Array(buffer, 0, 16),
    cfgF64: new Float64Array(buffer, 64, 16),
    instances: new Float32Array(
      buffer,
      256,
      SALT_MIRAGE_WASM_MAX_INSTANCES * SALT_MIRAGE_WASM_INSTANCE_FLOATS,
    ),
    candIsWrap: new Int32Array(buffer, 3328, SALT_MIRAGE_WASM_MAX_CELLS),
    candIU: new Int32Array(buffer, 7744, SALT_MIRAGE_WASM_MAX_CELLS),
    candAbsS: new Float64Array(buffer, 12160, SALT_MIRAGE_WASM_MAX_CELLS),
    candAbsU: new Float64Array(buffer, 20992, SALT_MIRAGE_WASM_MAX_CELLS),
    anchorAbsS: new Float64Array(buffer, 29824, SALT_MIRAGE_WASM_MAX_CELLS),
    anchorAbsU: new Float64Array(buffer, 38656, SALT_MIRAGE_WASM_MAX_CELLS),
    anchorStaticF32: new Float32Array(
      buffer,
      47488,
      SALT_MIRAGE_WASM_MAX_CELLS * SALT_MIRAGE_WASM_STATIC_F32S,
    ),
    probeH: new Float64Array(buffer, 82816, SALT_MIRAGE_WASM_MAX_CELLS),
    probeSp: new Float64Array(buffer, 91648, SALT_MIRAGE_WASM_MAX_CELLS),
    probeSm: new Float64Array(buffer, 100480, SALT_MIRAGE_WASM_MAX_CELLS),
    probeUp: new Float64Array(buffer, 109312, SALT_MIRAGE_WASM_MAX_CELLS),
    probeUm: new Float64Array(buffer, 118144, SALT_MIRAGE_WASM_MAX_CELLS),
  };
}

export function createSaltMirageWasmViews(): SaltMirageWasmViews {
  try {
    const mod = getCompiledModule();
    if (mod && typeof WebAssembly.Instance === 'function') {
      const instance = new WebAssembly.Instance(mod);
      const mem = instance.exports.mem;
      const prepSaltMirageCells = instance.exports.prepSaltMirageCells;
      const evalSaltMirageCells = instance.exports.evalSaltMirageCells;
      const packSaltMirageInstances = instance.exports.packSaltMirageInstances;
      if (
        mem instanceof WebAssembly.Memory &&
        mem.buffer.byteLength >= SALT_MIRAGE_BACKING_BYTES &&
        typeof prepSaltMirageCells === 'function' &&
        typeof evalSaltMirageCells === 'function' &&
        typeof packSaltMirageInstances === 'function'
      ) {
        return bindViews(
          mem.buffer,
          prepSaltMirageCells as PrepSaltMirageCellsFn,
          evalSaltMirageCells as EvalSaltMirageCellsFn,
          packSaltMirageInstances as PackSaltMirageInstancesFn,
        );
      }
    }
  } catch {
    // Fall through to pure-TS ArrayBuffer backing.
  }
  return bindViews(new ArrayBuffer(SALT_MIRAGE_BACKING_BYTES), null, null, null);
}

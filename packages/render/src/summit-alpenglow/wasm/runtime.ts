// Zero-dependency linear-memory WASM runtime & view builder for `render/summit-alpenglow`.
// Decodes base64 via pure-JS lookup table without browser/Node helpers and degrades cleanly to
// an identically laid-out pure-TS ArrayBuffer when `WebAssembly` is unavailable.
import { SUMMIT_ALPENGLOW_KERNEL_WASM_B64 } from './bytes.ts';

export const SUMMIT_ALPENGLOW_WASM_MAX_SUMMITS = 48;
export const SUMMIT_ALPENGLOW_WASM_UNIFORM_FLOATS = 16;
export const SUMMIT_ALPENGLOW_WASM_INSTANCE_FLOATS = 12;
export const SUMMIT_ALPENGLOW_WASM_MAX_CANDIDATES = 640;
export const SUMMIT_ALPENGLOW_WASM_PROP_F64S = 6;
const SUMMIT_ALPENGLOW_BACKING_BYTES = 24_064;

export const SA_I32_CELLS_AROUND = 0;
export const SA_I32_CAM_CELL_S = 1;
export const SA_I32_CAM_CELL_U = 2;
export const SA_I32_SEED_LO = 3;
export const SA_I32_MAX_SUMMITS = 4;
export const SA_I32_PAIRS = 5;

export const SA_F64_CELL_M = 0;
export const SA_F64_CIRC_M = 1;
export const SA_F64_HALF_WIDTH_LIMIT = 2;
export const SA_F64_CAM_S = 3;
export const SA_F64_CAM_U = 4;
export const SA_F64_MIN_RANGE2 = 5;
export const SA_F64_MAX_RANGE2 = 6;
export const SA_F64_SNAP_STEP = 7;
export const SA_F64_MIN_ELEV_M = 8;

export const SA_PROP_SUMMIT_H = 0;
export const SA_PROP_HALF_HEIGHT_M = 1;
export const SA_PROP_HALF_WIDTH_M = 2;
export const SA_PROP_PROMINENCE_01 = 3;
export const SA_PROP_PHASE_01 = 4;
export const SA_PROP_CRIMSON_BIAS = 5;

const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_LOOKUP = new Int16Array(128).fill(-1);
for (let i = 0; i < B64_ALPHABET.length; i++) {
  B64_LOOKUP[B64_ALPHABET.charCodeAt(i)] = i;
}

export function decodeSummitAlpenglowKernelBytes(
  b64 = SUMMIT_ALPENGLOW_KERNEL_WASM_B64,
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

export interface SummitAlpenglowWasmViews {
  readonly hasWasm: boolean;
  readonly prepSummitCells: (() => number) | null;
  readonly evalSummitCell:
    | ((
        candIdx: number,
        hC: number,
        hSp: number,
        hSm: number,
        hUp: number,
        hUm: number,
        count: number,
      ) => number)
    | null;
  readonly packSummitHalos:
    | ((
        summitCount: number,
        camS: number,
        camU: number,
        circM: number,
        maxRangeM: number,
      ) => number)
    | null;
  readonly cfgI32: Int32Array;
  readonly cfgF64: Float64Array;
  readonly sumWorldS: Float64Array;
  readonly sumWorldU: Float64Array;
  readonly dist2: Float64Array;
  readonly sumProps: Float64Array;
  readonly uniforms: Float32Array;
  readonly instances: Float32Array;
  readonly candBaseS: Float64Array;
  readonly candBaseU: Float64Array;
  readonly candHalfW: Float64Array;
  readonly candH0: Uint32Array;
}

let cachedModule: WebAssembly.Module | null | undefined;
let forcedTsFallback = false;

export function setForceSummitAlpenglowTsFallback(forced: boolean): void {
  forcedTsFallback = forced;
}

export function isSummitAlpenglowTsFallbackForced(): boolean {
  return forcedTsFallback;
}

export function resetSummitAlpenglowWasmModuleCache(): void {
  cachedModule = undefined;
}

function getCompiledModule(): WebAssembly.Module | null {
  if (cachedModule !== undefined) return cachedModule;
  try {
    if (typeof WebAssembly === 'undefined' || typeof WebAssembly.Module !== 'function') {
      cachedModule = null;
      return null;
    }
    const bytes = decodeSummitAlpenglowKernelBytes();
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
  prepSummitCells: SummitAlpenglowWasmViews['prepSummitCells'],
  evalSummitCell: SummitAlpenglowWasmViews['evalSummitCell'],
  packSummitHalos: SummitAlpenglowWasmViews['packSummitHalos'],
): SummitAlpenglowWasmViews {
  return {
    hasWasm: prepSummitCells !== null && evalSummitCell !== null && packSummitHalos !== null,
    prepSummitCells,
    evalSummitCell,
    packSummitHalos,
    cfgI32: new Int32Array(buffer, 0, 16),
    cfgF64: new Float64Array(buffer, 64, 24),
    sumWorldS: new Float64Array(buffer, 256, SUMMIT_ALPENGLOW_WASM_MAX_SUMMITS),
    sumWorldU: new Float64Array(buffer, 640, SUMMIT_ALPENGLOW_WASM_MAX_SUMMITS),
    dist2: new Float64Array(buffer, 1024, SUMMIT_ALPENGLOW_WASM_MAX_SUMMITS),
    sumProps: new Float64Array(
      buffer,
      1408,
      SUMMIT_ALPENGLOW_WASM_MAX_SUMMITS * SUMMIT_ALPENGLOW_WASM_PROP_F64S,
    ),
    uniforms: new Float32Array(buffer, 3712, SUMMIT_ALPENGLOW_WASM_UNIFORM_FLOATS),
    instances: new Float32Array(
      buffer,
      3776,
      SUMMIT_ALPENGLOW_WASM_MAX_SUMMITS * SUMMIT_ALPENGLOW_WASM_INSTANCE_FLOATS,
    ),
    candBaseS: new Float64Array(buffer, 6144, SUMMIT_ALPENGLOW_WASM_MAX_CANDIDATES),
    candBaseU: new Float64Array(buffer, 11264, SUMMIT_ALPENGLOW_WASM_MAX_CANDIDATES),
    candHalfW: new Float64Array(buffer, 16384, SUMMIT_ALPENGLOW_WASM_MAX_CANDIDATES),
    candH0: new Uint32Array(buffer, 21504, SUMMIT_ALPENGLOW_WASM_MAX_CANDIDATES),
  };
}

export function createSummitAlpenglowWasmViews(): SummitAlpenglowWasmViews {
  const mod = getCompiledModule();
  if (mod !== null) {
    try {
      const instance = new WebAssembly.Instance(mod, {});
      const mem = instance.exports.mem;
      const prepSummitCells = instance.exports.prepSummitCells;
      const evalSummitCell = instance.exports.evalSummitCell;
      const packSummitHalos = instance.exports.packSummitHalos;
      if (
        mem instanceof WebAssembly.Memory &&
        typeof prepSummitCells === 'function' &&
        typeof evalSummitCell === 'function' &&
        typeof packSummitHalos === 'function' &&
        mem.buffer.byteLength >= SUMMIT_ALPENGLOW_BACKING_BYTES
      ) {
        return bindViews(
          mem.buffer,
          prepSummitCells as SummitAlpenglowWasmViews['prepSummitCells'],
          evalSummitCell as SummitAlpenglowWasmViews['evalSummitCell'],
          packSummitHalos as SummitAlpenglowWasmViews['packSummitHalos'],
        );
      }
    } catch {
      // Fall through to pure-TS linear backing buffer.
    }
  }
  return bindViews(new ArrayBuffer(SUMMIT_ALPENGLOW_BACKING_BYTES), null, null, null);
}

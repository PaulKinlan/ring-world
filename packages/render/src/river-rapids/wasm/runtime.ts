// Zero-dependency linear-memory WASM runtime & view builder for `render/river-rapids`.
// Decodes base64 via pure-JS lookup table without browser/Node helpers and degrades cleanly to
// an identically laid-out pure-TS ArrayBuffer when `WebAssembly` is unavailable.
import { RIVER_RAPIDS_KERNEL_WASM_B64 } from './bytes.ts';

export const RIVER_RAPIDS_WASM_MAX_CELLS = 1104;
export const RIVER_RAPIDS_WASM_MAX_INSTANCES = 128;
export const RIVER_RAPIDS_WASM_INSTANCE_FLOATS = 12;
export const RIVER_RAPIDS_WASM_STATIC_F32S = 8;
const RIVER_RAPIDS_BACKING_BYTES = 131_072;

export const RR_I32_TOTAL_CELLS_S = 0;
export const RR_I32_CENTER_CELL_S = 1;
export const RR_I32_CENTER_CELL_U = 2;
export const RR_I32_SEED_LO = 3;
export const RR_I32_BAND_PAIRS = 4;
export const RR_I32_GRID_RADIUS = 5;

export const RR_F64_CELL_SIZE_M = 0;
export const RR_F64_CIRC = 1;
export const RR_F64_HALF_WIDTH = 2;
export const RR_F64_SPAWN_CHANCE = 3;

const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_LOOKUP = new Int16Array(128).fill(-1);
for (let i = 0; i < B64_ALPHABET.length; i++) {
  B64_LOOKUP[B64_ALPHABET.charCodeAt(i)] = i;
}

export function decodeRiverRapidsKernelBytes(
  b64 = RIVER_RAPIDS_KERNEL_WASM_B64,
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

export type PrepRiverRapidsCellsFn = () => number;
export type EvalRiverRapidsCellsFn = (candCount: number) => number;
export type PackRiverRapidsInstancesFn = (
  anchorCount: number,
  maxInstances: number,
  camS: number,
  camU: number,
  circ: number,
  maxDistM: number,
) => number;

export interface RiverRapidsWasmViews {
  readonly hasWasm: boolean;
  readonly prepRiverRapidsCells: PrepRiverRapidsCellsFn | null;
  readonly evalRiverRapidsCells: EvalRiverRapidsCellsFn | null;
  readonly packRiverRapidsInstances: PackRiverRapidsInstancesFn | null;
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

export function setForceRiverRapidsTsFallback(forced: boolean): void {
  forcedTsFallback = forced;
}

export function isRiverRapidsTsFallbackForced(): boolean {
  return forcedTsFallback;
}

export function resetRiverRapidsWasmModuleCache(): void {
  cachedModule = undefined;
}

function getCompiledModule(): WebAssembly.Module | null {
  if (cachedModule !== undefined) return cachedModule;
  try {
    if (typeof WebAssembly === 'undefined' || typeof WebAssembly.Module !== 'function') {
      cachedModule = null;
      return null;
    }
    const bytes = decodeRiverRapidsKernelBytes();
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
  prepRiverRapidsCells: PrepRiverRapidsCellsFn | null,
  evalRiverRapidsCells: EvalRiverRapidsCellsFn | null,
  packRiverRapidsInstances: PackRiverRapidsInstancesFn | null,
): RiverRapidsWasmViews {
  return {
    hasWasm:
      prepRiverRapidsCells !== null &&
      evalRiverRapidsCells !== null &&
      packRiverRapidsInstances !== null,
    prepRiverRapidsCells,
    evalRiverRapidsCells,
    packRiverRapidsInstances,
    cfgI32: new Int32Array(buffer, 0, 16),
    cfgF64: new Float64Array(buffer, 64, 16),
    instances: new Float32Array(
      buffer,
      256,
      RIVER_RAPIDS_WASM_MAX_INSTANCES * RIVER_RAPIDS_WASM_INSTANCE_FLOATS,
    ),
    candIsWrap: new Int32Array(buffer, 6400, RIVER_RAPIDS_WASM_MAX_CELLS),
    candIU: new Int32Array(buffer, 10816, RIVER_RAPIDS_WASM_MAX_CELLS),
    candAbsS: new Float64Array(buffer, 15232, RIVER_RAPIDS_WASM_MAX_CELLS),
    candAbsU: new Float64Array(buffer, 24064, RIVER_RAPIDS_WASM_MAX_CELLS),
    anchorAbsS: new Float64Array(buffer, 32896, RIVER_RAPIDS_WASM_MAX_CELLS),
    anchorAbsU: new Float64Array(buffer, 41728, RIVER_RAPIDS_WASM_MAX_CELLS),
    anchorStaticF32: new Float32Array(
      buffer,
      50560,
      RIVER_RAPIDS_WASM_MAX_CELLS * RIVER_RAPIDS_WASM_STATIC_F32S,
    ),
    probeH: new Float64Array(buffer, 85888, RIVER_RAPIDS_WASM_MAX_CELLS),
    probeSp: new Float64Array(buffer, 94720, RIVER_RAPIDS_WASM_MAX_CELLS),
    probeSm: new Float64Array(buffer, 103552, RIVER_RAPIDS_WASM_MAX_CELLS),
    probeUp: new Float64Array(buffer, 112384, RIVER_RAPIDS_WASM_MAX_CELLS),
    probeUm: new Float64Array(buffer, 121216, RIVER_RAPIDS_WASM_MAX_CELLS),
  };
}

export function createRiverRapidsWasmViews(): RiverRapidsWasmViews {
  try {
    const mod = getCompiledModule();
    if (mod && typeof WebAssembly.Instance === 'function') {
      const instance = new WebAssembly.Instance(mod);
      const mem = instance.exports.mem;
      const prepRiverRapidsCells = instance.exports.prepRiverRapidsCells;
      const evalRiverRapidsCells = instance.exports.evalRiverRapidsCells;
      const packRiverRapidsInstances = instance.exports.packRiverRapidsInstances;
      if (
        mem instanceof WebAssembly.Memory &&
        mem.buffer.byteLength >= RIVER_RAPIDS_BACKING_BYTES &&
        typeof prepRiverRapidsCells === 'function' &&
        typeof evalRiverRapidsCells === 'function' &&
        typeof packRiverRapidsInstances === 'function'
      ) {
        return bindViews(
          mem.buffer,
          prepRiverRapidsCells as PrepRiverRapidsCellsFn,
          evalRiverRapidsCells as EvalRiverRapidsCellsFn,
          packRiverRapidsInstances as PackRiverRapidsInstancesFn,
        );
      }
    }
  } catch {
    // Fall through to pure-TS ArrayBuffer backing.
  }
  return bindViews(new ArrayBuffer(RIVER_RAPIDS_BACKING_BYTES), null, null, null);
}

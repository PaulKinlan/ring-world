// Zero-dependency linear-memory WASM runtime & view builder for `render/dune-saltation`.
// Decodes base64 via pure-JS lookup table without browser/Node helpers and degrades cleanly to
// an identically laid-out pure-TS ArrayBuffer when `WebAssembly` is unavailable.
import { DUNE_SALTATION_KERNEL_WASM_B64 } from './bytes.ts';

export const DUNE_WASM_MAX_STREAMERS = 96;
export const DUNE_WASM_MAX_CANDS = 320;
export const DUNE_WASM_UNIFORM_FLOATS = 16;
export const DUNE_WASM_INSTANCE_FLOATS = 12;
const DUNE_BACKING_BYTES = 65_536;

export const DK_I32_CAM_CELL_S = 0;
export const DK_I32_CAM_CELL_U = 1;
export const DK_I32_SEED_LO = 2;
export const DK_I32_CELLS_AROUND = 3;
export const DK_I32_BAND_PAIRS = 4;
export const DK_I32_GRID_RADIUS = 5;
export const DK_I32_MAX_STREAMERS = 6;
export const DK_I32_GEN_MODE = 7;

export const DK_F64_CAM_S = 0;
export const DK_F64_CAM_U = 1;
export const DK_F64_CIRC_M = 2;
export const DK_F64_WIDTH_M = 3;
export const DK_F64_HALF_WIDTH_LIMIT = 4;
export const DK_F64_CELL_SIZE_M = 5;
export const DK_F64_MAX_RANGE2 = 6;

const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_LOOKUP = new Int16Array(128).fill(-1);
for (let i = 0; i < B64_ALPHABET.length; i++) {
  B64_LOOKUP[B64_ALPHABET.charCodeAt(i)] = i;
}

export function decodeDuneSaltationKernelBytes(
  b64 = DUNE_SALTATION_KERNEL_WASM_B64,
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

export type PrepDuneCellsFn = () => number;
export type EvalDuneCellsFn = (candCount: number, maxStreamers: number) => number;
export type PackDuneSaltationInstancesFn = (
  streamerCount: number,
  camS: number,
  camU: number,
  circM: number,
) => number;

export interface DuneSaltationWasmViews {
  readonly hasWasm: boolean;
  readonly prepDuneCells: PrepDuneCellsFn | null;
  readonly evalDuneCells: EvalDuneCellsFn | null;
  readonly packDuneSaltationInstances: PackDuneSaltationInstancesFn | null;
  readonly cfgI32: Int32Array;
  readonly cfgF64: Float64Array;
  readonly uniforms: Float32Array;
  readonly instances: Float32Array;
  readonly dist2: Float64Array;
  readonly stWorldS: Float64Array;
  readonly stWorldU: Float64Array;
  readonly stBaseH: Float64Array;
  readonly stWindS: Float64Array;
  readonly stWindU: Float64Array;
  readonly stLenM: Float64Array;
  readonly stHeightM: Float64Array;
  readonly stDensity: Float64Array;
  readonly stPhase01: Float64Array;
  readonly stSpeedScale: Float64Array;
  readonly stWarmth: Float64Array;
  readonly candGS: Int32Array;
  readonly candGU: Int32Array;
  readonly candWorldS: Float64Array;
  readonly candWorldU: Float64Array;
  readonly candWindS: Float64Array;
  readonly candWindU: Float64Array;
  readonly candLenM: Float64Array;
  readonly candDist2: Float64Array;
  readonly candCenterH: Float64Array;
  readonly candHDown: Float64Array;
  readonly candHUp: Float64Array;
}

let cachedModule: WebAssembly.Module | null | undefined;
let forcedTsFallback = false;

export function setForceDuneSaltationTsFallback(forced: boolean): void {
  forcedTsFallback = forced;
}

export function isDuneSaltationTsFallbackForced(): boolean {
  return forcedTsFallback;
}

export function resetDuneSaltationWasmModuleCache(): void {
  cachedModule = undefined;
}

function getCompiledModule(): WebAssembly.Module | null {
  if (cachedModule !== undefined) return cachedModule;
  try {
    if (typeof WebAssembly === 'undefined' || typeof WebAssembly.Module !== 'function') {
      cachedModule = null;
      return null;
    }
    const bytes = decodeDuneSaltationKernelBytes();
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
  prepDuneCells: PrepDuneCellsFn | null,
  evalDuneCells: EvalDuneCellsFn | null,
  packDuneSaltationInstances: PackDuneSaltationInstancesFn | null,
): DuneSaltationWasmViews {
  return {
    hasWasm:
      prepDuneCells !== null && evalDuneCells !== null && packDuneSaltationInstances !== null,
    prepDuneCells,
    evalDuneCells,
    packDuneSaltationInstances,
    cfgI32: new Int32Array(buffer, 0, 16),
    cfgF64: new Float64Array(buffer, 64, 24),
    uniforms: new Float32Array(buffer, 256, DUNE_WASM_UNIFORM_FLOATS),
    instances: new Float32Array(buffer, 320, DUNE_WASM_MAX_STREAMERS * DUNE_WASM_INSTANCE_FLOATS),
    dist2: new Float64Array(buffer, 4928, DUNE_WASM_MAX_STREAMERS),
    stWorldS: new Float64Array(buffer, 5696, DUNE_WASM_MAX_STREAMERS),
    stWorldU: new Float64Array(buffer, 6464, DUNE_WASM_MAX_STREAMERS),
    stBaseH: new Float64Array(buffer, 7232, DUNE_WASM_MAX_STREAMERS),
    stWindS: new Float64Array(buffer, 8000, DUNE_WASM_MAX_STREAMERS),
    stWindU: new Float64Array(buffer, 8768, DUNE_WASM_MAX_STREAMERS),
    stLenM: new Float64Array(buffer, 9536, DUNE_WASM_MAX_STREAMERS),
    stHeightM: new Float64Array(buffer, 10304, DUNE_WASM_MAX_STREAMERS),
    stDensity: new Float64Array(buffer, 11072, DUNE_WASM_MAX_STREAMERS),
    stPhase01: new Float64Array(buffer, 11840, DUNE_WASM_MAX_STREAMERS),
    stSpeedScale: new Float64Array(buffer, 12608, DUNE_WASM_MAX_STREAMERS),
    stWarmth: new Float64Array(buffer, 13376, DUNE_WASM_MAX_STREAMERS),
    candGS: new Int32Array(buffer, 14144, DUNE_WASM_MAX_CANDS),
    candGU: new Int32Array(buffer, 15424, DUNE_WASM_MAX_CANDS),
    candWorldS: new Float64Array(buffer, 16704, DUNE_WASM_MAX_CANDS),
    candWorldU: new Float64Array(buffer, 19264, DUNE_WASM_MAX_CANDS),
    candWindS: new Float64Array(buffer, 21824, DUNE_WASM_MAX_CANDS),
    candWindU: new Float64Array(buffer, 24384, DUNE_WASM_MAX_CANDS),
    candLenM: new Float64Array(buffer, 26944, DUNE_WASM_MAX_CANDS),
    candDist2: new Float64Array(buffer, 29504, DUNE_WASM_MAX_CANDS),
    candCenterH: new Float64Array(buffer, 32064, DUNE_WASM_MAX_CANDS),
    candHDown: new Float64Array(buffer, 34624, DUNE_WASM_MAX_CANDS),
    candHUp: new Float64Array(buffer, 37184, DUNE_WASM_MAX_CANDS),
  };
}

export function createDuneSaltationWasmViews(): DuneSaltationWasmViews {
  try {
    const mod = getCompiledModule();
    if (mod && typeof WebAssembly.Instance === 'function') {
      const instance = new WebAssembly.Instance(mod);
      const mem = instance.exports.mem;
      const prepDuneCells = instance.exports.prepDuneCells;
      const evalDuneCells = instance.exports.evalDuneCells;
      const packDuneSaltationInstances = instance.exports.packDuneSaltationInstances;
      if (
        mem instanceof WebAssembly.Memory &&
        mem.buffer.byteLength >= DUNE_BACKING_BYTES &&
        typeof prepDuneCells === 'function' &&
        typeof evalDuneCells === 'function' &&
        typeof packDuneSaltationInstances === 'function'
      ) {
        return bindViews(
          mem.buffer,
          prepDuneCells as PrepDuneCellsFn,
          evalDuneCells as EvalDuneCellsFn,
          packDuneSaltationInstances as PackDuneSaltationInstancesFn,
        );
      }
    }
  } catch {
    // Fall through to pure-TS ArrayBuffer backing.
  }
  return bindViews(new ArrayBuffer(DUNE_BACKING_BYTES), null, null, null);
}

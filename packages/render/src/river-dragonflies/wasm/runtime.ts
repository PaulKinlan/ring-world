// Zero-dependency linear-memory WASM runtime & view builder for `render/river-dragonflies`.
// Decodes base64 via pure-JS lookup table without browser/Node helpers and degrades cleanly to
// an identically laid-out pure-TS ArrayBuffer when `WebAssembly` is unavailable.
import { RIVER_DRAGONFLIES_KERNEL_WASM_B64 } from './bytes.ts';

export const RIVER_DRAGONFLIES_WASM_MAX_INSTANCES = 144;
export const RIVER_DRAGONFLIES_WASM_MAX_RECORDS = 288;
export const RIVER_DRAGONFLIES_WASM_INSTANCE_FLOATS = 12;
export const RIVER_DRAGONFLIES_WASM_MAX_CANDIDATES = 256;
export const RIVER_DRAGONFLIES_WASM_PROP_F64S = 8;
const RIVER_DRAGONFLIES_BACKING_BYTES = 39_680;

export const RD_I32_CELLS_AROUND = 0;
export const RD_I32_CAM_CELL_S = 1;
export const RD_I32_CAM_CELL_U = 2;
export const RD_I32_SEED_LO = 3;
export const RD_I32_SEED_HI = 4;
export const RD_I32_PAIRS = 5;
export const RD_I32_MAX_PER_CELL = 6;

export const RD_F64_ACTUAL_CELL_S = 0;
export const RD_F64_CELL_M = 1;
export const RD_F64_CIRC_M = 2;
export const RD_F64_U_LIMIT = 3;
export const RD_F64_SPAWN_THRESH = 4;
export const RD_F64_INV_TWO_STEP = 5;

export const RD_PROP_HOVER_H = 0;
export const RD_PROP_DART_SPAN = 1;
export const RD_PROP_DART_DIR_S = 2;
export const RD_PROP_DART_DIR_U = 3;
export const RD_PROP_WINGSPAN = 4;
export const RD_PROP_PHASE = 5;
export const RD_PROP_DART_FREQ_HZ = 6;
export const RD_PROP_PALETTE_MIX = 7;

const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_LOOKUP = new Int16Array(128).fill(-1);
for (let i = 0; i < B64_ALPHABET.length; i++) {
  B64_LOOKUP[B64_ALPHABET.charCodeAt(i)] = i;
}

export function decodeRiverDragonfliesKernelBytes(
  b64 = RIVER_DRAGONFLIES_KERNEL_WASM_B64,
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

export interface RiverDragonfliesWasmViews {
  readonly hasWasm: boolean;
  readonly prepDragonflyCells: (() => number) | null;
  readonly evalDragonflyCell:
    | ((
        candIdx: number,
        hC: number,
        hSP: number,
        hSM: number,
        hUP: number,
        hUM: number,
        recordCount: number,
      ) => number)
    | null;
  readonly packDragonflyInstances:
    | ((
        recordCount: number,
        camAbsS: number,
        camU: number,
        circM: number,
        cap: number,
        maxR: number,
      ) => number)
    | null;
  readonly cfgI32: Int32Array;
  readonly cfgF64: Float64Array;
  readonly recAbsS: Float64Array;
  readonly recU: Float64Array;
  readonly recProps: Float64Array;
  readonly sortIdx: Int32Array;
  readonly sortDistSq: Float32Array;
  readonly packed: Float32Array;
  readonly candCellS: Float64Array;
  readonly candCellU: Float64Array;
  readonly candHCell: BigUint64Array;
  readonly candCountIn: Int32Array;
}

let cachedModule: WebAssembly.Module | null | undefined;
let forcedTsFallback = false;

export function setForceRiverDragonfliesTsFallback(forced: boolean): void {
  forcedTsFallback = forced;
}

export function isRiverDragonfliesTsFallbackForced(): boolean {
  return forcedTsFallback;
}

export function resetRiverDragonfliesWasmModuleCache(): void {
  cachedModule = undefined;
}

function getCompiledModule(): WebAssembly.Module | null {
  if (cachedModule !== undefined) return cachedModule;
  try {
    if (typeof WebAssembly === 'undefined' || typeof WebAssembly.Module !== 'function') {
      cachedModule = null;
      return null;
    }
    const bytes = decodeRiverDragonfliesKernelBytes();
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
  prepDragonflyCells: RiverDragonfliesWasmViews['prepDragonflyCells'],
  evalDragonflyCell: RiverDragonfliesWasmViews['evalDragonflyCell'],
  packDragonflyInstances: RiverDragonfliesWasmViews['packDragonflyInstances'],
): RiverDragonfliesWasmViews {
  return {
    hasWasm:
      prepDragonflyCells !== null && evalDragonflyCell !== null && packDragonflyInstances !== null,
    prepDragonflyCells,
    evalDragonflyCell,
    packDragonflyInstances,
    cfgI32: new Int32Array(buffer, 0, 16),
    cfgF64: new Float64Array(buffer, 64, 24),
    recAbsS: new Float64Array(buffer, 256, RIVER_DRAGONFLIES_WASM_MAX_RECORDS),
    recU: new Float64Array(buffer, 2560, RIVER_DRAGONFLIES_WASM_MAX_RECORDS),
    recProps: new Float64Array(
      buffer,
      4864,
      RIVER_DRAGONFLIES_WASM_MAX_RECORDS * RIVER_DRAGONFLIES_WASM_PROP_F64S,
    ),
    sortIdx: new Int32Array(buffer, 23296, RIVER_DRAGONFLIES_WASM_MAX_RECORDS),
    sortDistSq: new Float32Array(buffer, 24448, RIVER_DRAGONFLIES_WASM_MAX_RECORDS),
    packed: new Float32Array(
      buffer,
      25600,
      RIVER_DRAGONFLIES_WASM_MAX_INSTANCES * RIVER_DRAGONFLIES_WASM_INSTANCE_FLOATS,
    ),
    candCellS: new Float64Array(buffer, 32512, RIVER_DRAGONFLIES_WASM_MAX_CANDIDATES),
    candCellU: new Float64Array(buffer, 34560, RIVER_DRAGONFLIES_WASM_MAX_CANDIDATES),
    candHCell: new BigUint64Array(buffer, 36608, RIVER_DRAGONFLIES_WASM_MAX_CANDIDATES),
    candCountIn: new Int32Array(buffer, 38656, RIVER_DRAGONFLIES_WASM_MAX_CANDIDATES),
  };
}

export function createRiverDragonfliesWasmViews(): RiverDragonfliesWasmViews {
  const mod = getCompiledModule();
  if (mod !== null) {
    try {
      const instance = new WebAssembly.Instance(mod, {});
      const mem = instance.exports.mem;
      const prepDragonflyCells = instance.exports.prepDragonflyCells;
      const evalDragonflyCell = instance.exports.evalDragonflyCell;
      const packDragonflyInstances = instance.exports.packDragonflyInstances;
      if (
        mem instanceof WebAssembly.Memory &&
        typeof prepDragonflyCells === 'function' &&
        typeof evalDragonflyCell === 'function' &&
        typeof packDragonflyInstances === 'function' &&
        mem.buffer.byteLength >= RIVER_DRAGONFLIES_BACKING_BYTES
      ) {
        return bindViews(
          mem.buffer,
          prepDragonflyCells as RiverDragonfliesWasmViews['prepDragonflyCells'],
          evalDragonflyCell as RiverDragonfliesWasmViews['evalDragonflyCell'],
          packDragonflyInstances as RiverDragonfliesWasmViews['packDragonflyInstances'],
        );
      }
    } catch {
      // Fall through to pure-TS linear backing buffer.
    }
  }
  return bindViews(new ArrayBuffer(RIVER_DRAGONFLIES_BACKING_BYTES), null, null, null);
}

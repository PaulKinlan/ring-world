// Zero-dependency linear-memory WASM runtime & view builder for `render/ocean-albatross`.
// Decodes base64 via pure-JS lookup table without browser/Node helpers and degrades cleanly to
// an identically laid-out pure-TS ArrayBuffer when `WebAssembly` is unavailable.
import { OCEAN_ALBATROSS_KERNEL_WASM_B64 } from './bytes.ts';

export const OCEAN_ALBATROSS_WASM_MAX_INSTANCES = 80;
export const OCEAN_ALBATROSS_WASM_MAX_RECORDS = 160;
export const OCEAN_ALBATROSS_WASM_INSTANCE_FLOATS = 12;
export const OCEAN_ALBATROSS_WASM_MAX_CANDIDATES = 256;
export const OCEAN_ALBATROSS_WASM_PROP_F64S = 9;
const OCEAN_ALBATROSS_BACKING_BYTES = 33_792;

export const OA_I32_CELLS_AROUND = 0;
export const OA_I32_CAM_CELL_S = 1;
export const OA_I32_CAM_CELL_U = 2;
export const OA_I32_SEED_LO = 3;
export const OA_I32_SEED_HI = 4;
export const OA_I32_PAIRS = 5;
export const OA_I32_MAX_PER_CELL = 6;

export const OA_F64_ACTUAL_CELL_S = 0;
export const OA_F64_CELL_M = 1;
export const OA_F64_CIRC_M = 2;
export const OA_F64_U_LIMIT = 3;
export const OA_F64_SPAWN_THRESH = 4;

export const OA_PROP_MEAN_ALT = 0;
export const OA_PROP_GLIDE_SPAN = 1;
export const OA_PROP_DIVE_AMP = 2;
export const OA_PROP_WINGSPAN = 3;
export const OA_PROP_PHASE = 4;
export const OA_PROP_SOAR_SPEED = 5;
export const OA_PROP_AXIS_S = 6;
export const OA_PROP_AXIS_U = 7;
export const OA_PROP_VARIANT = 8;

const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_LOOKUP = new Int16Array(128).fill(-1);
for (let i = 0; i < B64_ALPHABET.length; i++) {
  B64_LOOKUP[B64_ALPHABET.charCodeAt(i)] = i;
}

export function decodeOceanAlbatrossKernelBytes(
  b64 = OCEAN_ALBATROSS_KERNEL_WASM_B64,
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

export interface OceanAlbatrossWasmViews {
  readonly hasWasm: boolean;
  readonly prepAlbatrossCells: (() => number) | null;
  readonly evalAlbatrossCell:
    | ((candIdx: number, axisS: number, axisU: number, recordCount: number) => number)
    | null;
  readonly packAlbatrossInstances:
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
  readonly candOrbitS: Float64Array;
  readonly candOrbitU: Float64Array;
  readonly candHCell: BigUint64Array;
  readonly candBaseGlide: Float64Array;
  readonly candBaseAngle: Float64Array;
  readonly candBasePhase: Float64Array;
  readonly candCountIn: Int32Array;
  readonly candBaseDir: Int32Array;
}

let cachedModule: WebAssembly.Module | null | undefined;
let forcedTsFallback = false;

export function setForceOceanAlbatrossTsFallback(forced: boolean): void {
  forcedTsFallback = forced;
}

export function isOceanAlbatrossTsFallbackForced(): boolean {
  return forcedTsFallback;
}

export function resetOceanAlbatrossWasmModuleCache(): void {
  cachedModule = undefined;
}

function getCompiledModule(): WebAssembly.Module | null {
  if (cachedModule !== undefined) return cachedModule;
  try {
    if (typeof WebAssembly === 'undefined' || typeof WebAssembly.Module !== 'function') {
      cachedModule = null;
      return null;
    }
    const bytes = decodeOceanAlbatrossKernelBytes();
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
  prepAlbatrossCells: OceanAlbatrossWasmViews['prepAlbatrossCells'],
  evalAlbatrossCell: OceanAlbatrossWasmViews['evalAlbatrossCell'],
  packAlbatrossInstances: OceanAlbatrossWasmViews['packAlbatrossInstances'],
): OceanAlbatrossWasmViews {
  return {
    hasWasm:
      prepAlbatrossCells !== null && evalAlbatrossCell !== null && packAlbatrossInstances !== null,
    prepAlbatrossCells,
    evalAlbatrossCell,
    packAlbatrossInstances,
    cfgI32: new Int32Array(buffer, 0, 16),
    cfgF64: new Float64Array(buffer, 64, 24),
    recAbsS: new Float64Array(buffer, 256, OCEAN_ALBATROSS_WASM_MAX_RECORDS),
    recU: new Float64Array(buffer, 1536, OCEAN_ALBATROSS_WASM_MAX_RECORDS),
    recProps: new Float64Array(
      buffer,
      2816,
      OCEAN_ALBATROSS_WASM_MAX_RECORDS * OCEAN_ALBATROSS_WASM_PROP_F64S,
    ),
    sortIdx: new Int32Array(buffer, 14336, OCEAN_ALBATROSS_WASM_MAX_RECORDS),
    sortDistSq: new Float32Array(buffer, 14976, OCEAN_ALBATROSS_WASM_MAX_RECORDS),
    packed: new Float32Array(
      buffer,
      15616,
      OCEAN_ALBATROSS_WASM_MAX_INSTANCES * OCEAN_ALBATROSS_WASM_INSTANCE_FLOATS,
    ),
    candOrbitS: new Float64Array(buffer, 19456, OCEAN_ALBATROSS_WASM_MAX_CANDIDATES),
    candOrbitU: new Float64Array(buffer, 21504, OCEAN_ALBATROSS_WASM_MAX_CANDIDATES),
    candHCell: new BigUint64Array(buffer, 23552, OCEAN_ALBATROSS_WASM_MAX_CANDIDATES),
    candBaseGlide: new Float64Array(buffer, 25600, OCEAN_ALBATROSS_WASM_MAX_CANDIDATES),
    candBaseAngle: new Float64Array(buffer, 27648, OCEAN_ALBATROSS_WASM_MAX_CANDIDATES),
    candBasePhase: new Float64Array(buffer, 29696, OCEAN_ALBATROSS_WASM_MAX_CANDIDATES),
    candCountIn: new Int32Array(buffer, 31744, OCEAN_ALBATROSS_WASM_MAX_CANDIDATES),
    candBaseDir: new Int32Array(buffer, 32768, OCEAN_ALBATROSS_WASM_MAX_CANDIDATES),
  };
}

export function createOceanAlbatrossWasmViews(): OceanAlbatrossWasmViews {
  const mod = getCompiledModule();
  if (mod !== null) {
    try {
      const instance = new WebAssembly.Instance(mod, {});
      const mem = instance.exports.mem;
      const prepAlbatrossCells = instance.exports.prepAlbatrossCells;
      const evalAlbatrossCell = instance.exports.evalAlbatrossCell;
      const packAlbatrossInstances = instance.exports.packAlbatrossInstances;
      if (
        mem instanceof WebAssembly.Memory &&
        typeof prepAlbatrossCells === 'function' &&
        typeof evalAlbatrossCell === 'function' &&
        typeof packAlbatrossInstances === 'function' &&
        mem.buffer.byteLength >= OCEAN_ALBATROSS_BACKING_BYTES
      ) {
        return bindViews(
          mem.buffer,
          prepAlbatrossCells as OceanAlbatrossWasmViews['prepAlbatrossCells'],
          evalAlbatrossCell as OceanAlbatrossWasmViews['evalAlbatrossCell'],
          packAlbatrossInstances as OceanAlbatrossWasmViews['packAlbatrossInstances'],
        );
      }
    } catch {
      // Fall through to pure-TS linear backing buffer.
    }
  }
  return bindViews(new ArrayBuffer(OCEAN_ALBATROSS_BACKING_BYTES), null, null, null);
}

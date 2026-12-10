// Zero-dependency linear-memory WASM runtime & view builder for `render/snow-squalls`.
// Decodes base64 via pure-JS lookup table without browser/Node helpers and degrades cleanly to
// an identically laid-out pure-TS ArrayBuffer when `WebAssembly` is unavailable.
import { SNOW_SQUALLS_KERNEL_WASM_B64 } from './bytes.ts';

export const SNOW_SQUALLS_WASM_MAX_SQUALLS = 64;
export const SNOW_SQUALLS_WASM_UNIFORM_FLOATS = 16;
export const SNOW_SQUALLS_WASM_INSTANCE_FLOATS = 8;
export const SNOW_SQUALLS_WASM_MAX_CANDIDATES = 256;
export const SNOW_SQUALLS_WASM_PROP_F64S = 6;
const SNOW_SQUALLS_BACKING_BYTES = 18_816;
const SNOW_SQUALLS_WASM_GRID_RADIUS = 8;

export const SS_I32_TOTAL_CELLS_S = 0;
export const SS_I32_CELL_S = 1;
export const SS_I32_CELL_U = 2;
export const SS_I32_SEED_LOW = 3;
export const SS_I32_BANDS = 4;
export const SS_I32_CAP = 5;
export const SS_I32_OFFSET_COUNT = 6;

export const SS_F64_CELL_M = 0;
export const SS_F64_CIRC = 1;
export const SS_F64_HALF_W = 2;
export const SS_F64_SELECT_CHANCE = 3;

export const SS_PROP_BASE_H = 0;
export const SS_PROP_HALF_WIDTH_M = 1;
export const SS_PROP_HEIGHT_M = 2;
export const SS_PROP_SLANT = 3;
export const SS_PROP_PHASE = 4;
export const SS_PROP_FALL_SPEED = 5;

const CONCENTRIC_OFFSETS: ReadonlyArray<{ readonly ds: number; readonly du: number }> = (() => {
  const list: Array<{ readonly ds: number; readonly du: number; readonly r2: number }> = [];
  for (let du = -SNOW_SQUALLS_WASM_GRID_RADIUS; du <= SNOW_SQUALLS_WASM_GRID_RADIUS; du++) {
    for (let ds = -SNOW_SQUALLS_WASM_GRID_RADIUS; ds <= SNOW_SQUALLS_WASM_GRID_RADIUS; ds++) {
      const r2 = ds * ds + du * du;
      if (r2 <= SNOW_SQUALLS_WASM_GRID_RADIUS * SNOW_SQUALLS_WASM_GRID_RADIUS + 1) {
        list.push({ ds, du, r2 });
      }
    }
  }
  list.sort((a, b) => a.r2 - b.r2 || a.ds - b.ds || a.du - b.du);
  return list.map(({ ds, du }) => ({ ds, du }));
})();

const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_LOOKUP = new Int16Array(128).fill(-1);
for (let i = 0; i < B64_ALPHABET.length; i++) {
  B64_LOOKUP[B64_ALPHABET.charCodeAt(i)] = i;
}

export function decodeSnowSquallsKernelBytes(
  b64 = SNOW_SQUALLS_KERNEL_WASM_B64,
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

export interface SnowSquallsWasmViews {
  readonly hasWasm: boolean;
  readonly prepSquallCells: (() => number) | null;
  readonly evalSquallCell:
    | ((candIdx: number, hC: number, minH: number, count: number) => number)
    | null;
  readonly packSquallCurtains:
    | ((
        squallCount: number,
        camS: number,
        camU: number,
        circ: number,
        windShearOverride: number,
      ) => number)
    | null;
  readonly cfgI32: Int32Array;
  readonly cfgF64: Float64Array;
  readonly squallWorldS: Float64Array;
  readonly squallWorldU: Float64Array;
  readonly squallProps: Float64Array;
  readonly uniforms: Float32Array;
  readonly instances: Float32Array;
  readonly offDs: Int32Array;
  readonly offDu: Int32Array;
  readonly candWorldS: Float64Array;
  readonly candWorldU: Float64Array;
  readonly candHalfW: Float64Array;
  readonly candSizeHash: Float64Array;
  readonly candGS: Int32Array;
  readonly candGU: Int32Array;
}

let cachedModule: WebAssembly.Module | null | undefined;
let forcedTsFallback = false;

export function setForceSnowSquallsTsFallback(forced: boolean): void {
  forcedTsFallback = forced;
}

export function isSnowSquallsTsFallbackForced(): boolean {
  return forcedTsFallback;
}

export function resetSnowSquallsWasmModuleCache(): void {
  cachedModule = undefined;
}

function getCompiledModule(): WebAssembly.Module | null {
  if (cachedModule !== undefined) return cachedModule;
  try {
    if (typeof WebAssembly === 'undefined' || typeof WebAssembly.Module !== 'function') {
      cachedModule = null;
      return null;
    }
    const bytes = decodeSnowSquallsKernelBytes();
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
  prepSquallCells: SnowSquallsWasmViews['prepSquallCells'],
  evalSquallCell: SnowSquallsWasmViews['evalSquallCell'],
  packSquallCurtains: SnowSquallsWasmViews['packSquallCurtains'],
): SnowSquallsWasmViews {
  const cfgI32 = new Int32Array(buffer, 0, 16);
  const offDs = new Int32Array(buffer, 6528, SNOW_SQUALLS_WASM_MAX_CANDIDATES);
  const offDu = new Int32Array(buffer, 7552, SNOW_SQUALLS_WASM_MAX_CANDIDATES);
  const count = Math.min(CONCENTRIC_OFFSETS.length, SNOW_SQUALLS_WASM_MAX_CANDIDATES);
  for (let i = 0; i < count; i++) {
    const o = CONCENTRIC_OFFSETS[i];
    if (!o) break;
    offDs[i] = o.ds;
    offDu[i] = o.du;
  }
  cfgI32[SS_I32_OFFSET_COUNT] = count;

  return {
    hasWasm: prepSquallCells !== null && evalSquallCell !== null && packSquallCurtains !== null,
    prepSquallCells,
    evalSquallCell,
    packSquallCurtains,
    cfgI32,
    cfgF64: new Float64Array(buffer, 64, 24),
    squallWorldS: new Float64Array(buffer, 256, SNOW_SQUALLS_WASM_MAX_SQUALLS),
    squallWorldU: new Float64Array(buffer, 768, SNOW_SQUALLS_WASM_MAX_SQUALLS),
    squallProps: new Float64Array(
      buffer,
      1280,
      SNOW_SQUALLS_WASM_MAX_SQUALLS * SNOW_SQUALLS_WASM_PROP_F64S,
    ),
    uniforms: new Float32Array(buffer, 4352, SNOW_SQUALLS_WASM_UNIFORM_FLOATS),
    instances: new Float32Array(
      buffer,
      4416,
      SNOW_SQUALLS_WASM_MAX_SQUALLS * SNOW_SQUALLS_WASM_INSTANCE_FLOATS,
    ),
    offDs,
    offDu,
    candWorldS: new Float64Array(buffer, 8576, SNOW_SQUALLS_WASM_MAX_CANDIDATES),
    candWorldU: new Float64Array(buffer, 10624, SNOW_SQUALLS_WASM_MAX_CANDIDATES),
    candHalfW: new Float64Array(buffer, 12672, SNOW_SQUALLS_WASM_MAX_CANDIDATES),
    candSizeHash: new Float64Array(buffer, 14720, SNOW_SQUALLS_WASM_MAX_CANDIDATES),
    candGS: new Int32Array(buffer, 16768, SNOW_SQUALLS_WASM_MAX_CANDIDATES),
    candGU: new Int32Array(buffer, 17792, SNOW_SQUALLS_WASM_MAX_CANDIDATES),
  };
}

export function createSnowSquallsWasmViews(): SnowSquallsWasmViews {
  const mod = getCompiledModule();
  if (mod !== null) {
    try {
      const instance = new WebAssembly.Instance(mod, {});
      const mem = instance.exports.mem;
      const prepSquallCells = instance.exports.prepSquallCells;
      const evalSquallCell = instance.exports.evalSquallCell;
      const packSquallCurtains = instance.exports.packSquallCurtains;
      if (
        mem instanceof WebAssembly.Memory &&
        typeof prepSquallCells === 'function' &&
        typeof evalSquallCell === 'function' &&
        typeof packSquallCurtains === 'function' &&
        mem.buffer.byteLength >= SNOW_SQUALLS_BACKING_BYTES
      ) {
        return bindViews(
          mem.buffer,
          prepSquallCells as SnowSquallsWasmViews['prepSquallCells'],
          evalSquallCell as SnowSquallsWasmViews['evalSquallCell'],
          packSquallCurtains as SnowSquallsWasmViews['packSquallCurtains'],
        );
      }
    } catch {
      // Fall through to pure-TS linear backing buffer.
    }
  }
  return bindViews(new ArrayBuffer(SNOW_SQUALLS_BACKING_BYTES), null, null, null);
}

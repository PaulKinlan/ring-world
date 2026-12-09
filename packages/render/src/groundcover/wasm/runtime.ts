// Lazy synchronous WebAssembly runtime for @arcward/render groundcover cell kernels
// (`packages/render/src/groundcover/cell.ts`, Refs #736).
//
// `cell-kernel.wasm` is 4,013 bytes (<= 4,096 B) with zero WASM imports and static 5-page
// (327,680 B) memory (0 `memory.grow`) so `new WebAssembly.Module` and `WebAssembly.Instance`
// run synchronously on browser main threads, Web Workers, and Node.
// Environments without dynamic Wasm (e.g. Cloudflare Workers or `WebAssembly === undefined`)
// fall back transparently to pure TypeScript.
import { GROUNDCOVER_CELL_KERNEL_WASM_B64 } from './bytes.ts';

export const CELL_WASM_BATCH_CAP = 2048;
export const FRAME_WASM_BATCH_CAP = 512;

// Memory offsets matching cell-kernel.wat (5 static pages = 327,680 bytes).
const OFF_PARAMS = 0;

// Cell batch (cap = 2,048).
const OFF_IN_CS = 256;
const OFF_IN_CU = 16640;
const OFF_IN_REL_S = 33024;
const OFF_IN_REL_U = 49408;
const OFF_IN_SLOPE_TAN = 65792;
const OFF_IN_HEIGHT_M = 82176;
const OFF_IN_MAT_ALLOWED = 98560;

const OFF_OUT_FADE = 102400;
const OFF_OUT_EFF_DENS = 118784;
const OFF_OUT_CLUMP = 135168;
const OFF_OUT_SPAWN_DRAW = 151552;
const OFF_OUT_WORLD_S = 167936;
const OFF_OUT_WORLD_U = 184320;
const OFF_OUT_ANGLE = 200704;
const OFF_OUT_HEIGHT_U = 217088;
const OFF_OUT_TINT_U = 233472;
const OFF_OUT_JITTER_S = 249856;
const OFF_OUT_JITTER_U = 266240;
const OFF_OUT_SPECIES_U = 282624;
const OFF_OUT_CELL_S = 299008;
const OFF_OUT_CELL_U = 307200;
const OFF_OUT_VISIBLE = 315392;

// Frame batch (cap = 512, shares linear memory >= 256 when active).
const OFF_F_IN_CAM_TS0 = 256;
const OFF_F_IN_CAM_S = 4352;
const OFF_F_IN_CAM_U = 8448;
const OFF_F_IN_ORIG_ABS_S = 12544;
const OFF_F_IN_ORIG_U = 16640;
const OFF_F_IN_CIRC_M = 20736;
const OFF_F_IN_MIN_OFF_S = 24832;
const OFF_F_IN_MAX_OFF_S = 28928;
const OFF_F_IN_MIN_OFF_U = 33024;
const OFF_F_IN_MAX_OFF_U = 37120;
const OFF_F_IN_VALID = 49408;

const OFF_F_OUT_TILE_TS0 = 102400;
const OFF_F_OUT_TILE_TU = 106496;
const OFF_F_OUT_ORIG_DS = 110592;
const OFF_F_OUT_ORIG_DU = 114688;
const OFF_F_OUT_WRAP_CELL_S = 118784;
const OFF_F_OUT_WRAP_CELL_U = 122880;
const OFF_F_OUT_CAM_DS = 126976;
const OFF_F_OUT_CAM_DU = 131072;
const OFF_F_OUT_MIN_CS = 135168;
const OFF_F_OUT_MAX_CS = 139264;
const OFF_F_OUT_MIN_CU = 143360;
const OFF_F_OUT_MAX_CU = 147456;
const OFF_F_OUT_COLS = 151552;
const OFF_F_OUT_ROWS = 155648;
const OFF_F_OUT_INSTANCES = 159744;
const OFF_F_OUT_ENABLED = 163840;

const B64_LUT = (() => {
  const lut = new Uint8Array(128).fill(255);
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < chars.length; i++) lut[chars.charCodeAt(i)] = i;
  return lut;
})();

/** Pure-JS `atob`-free base64 decoder safe across Node, browsers, and Cloudflare Workers. */
export function decodeGroundcoverCellWasmBase64(b64: string): Uint8Array<ArrayBuffer> {
  let pad = 0;
  if (b64.endsWith('==')) pad = 2;
  else if (b64.endsWith('=')) pad = 1;
  const len = (b64.length >> 2) * 3 - pad;
  const out = new Uint8Array(new ArrayBuffer(Math.max(0, len)));
  let o = 0;
  for (let i = 0; i + 3 < b64.length; i += 4) {
    const a = B64_LUT[b64.charCodeAt(i) & 127] ?? 0;
    const b = B64_LUT[b64.charCodeAt(i + 1) & 127] ?? 0;
    const c = B64_LUT[b64.charCodeAt(i + 2) & 127] ?? 0;
    const d = B64_LUT[b64.charCodeAt(i + 3) & 127] ?? 0;
    const n = (a << 18) | (b << 12) | (c << 6) | d;
    if (o < len) out[o++] = (n >>> 16) & 0xff;
    if (o < len) out[o++] = (n >>> 8) & 0xff;
    if (o < len) out[o++] = n & 0xff;
  }
  return out;
}

export interface GroundcoverCellKernelExports {
  readonly mem: WebAssembly.Memory;
  hashU32(x: number): number;
  hashCell2D(cs: number, cu: number, salt: number): number;
  clumpNoise(cs: number, cu: number): number;
  fade(distM: number, maxRangeM: number): number;
  density(densityPerHa: number, clumping: number, clumpNoise01: number): number;
  outCone(toS: number, toU: number, fwdS: number, fwdU: number, coneCos: number): number;
  hashBatch(count: number, salt: number, wrapCoords: number): void;
  coneBatch(count: number, fwdS: number, fwdU: number, coneCos: number): void;
  patchBatch(count: number, densityPerHa: number, clumping: number, maxRangeM: number): void;
  cellBatch(count: number, hasRelS: number, hasRelU: number): void;
  frameBatch(count: number): void;
}

export interface GroundcoverCellWasmRuntime {
  readonly exports: GroundcoverCellKernelExports;
  readonly params: Float64Array;
  readonly inCs: Float64Array;
  readonly inCu: Float64Array;
  readonly inRelS: Float64Array;
  readonly inRelU: Float64Array;
  readonly inSlopeTan: Float64Array;
  readonly inHeightM: Float64Array;
  readonly inMatAllowed: Uint8Array;
  readonly outFade: Float64Array;
  readonly outEffDens: Float64Array;
  readonly outClump: Float64Array;
  readonly outSpawnDraw: Float64Array;
  readonly outWorldS: Float64Array;
  readonly outWorldU: Float64Array;
  readonly outAngle: Float64Array;
  readonly outHeightU: Float64Array;
  readonly outTintU: Float64Array;
  readonly outJitterS: Float64Array;
  readonly outJitterU: Float64Array;
  readonly outSpeciesU: Float64Array;
  readonly outCellS: Int32Array;
  readonly outHashU32: Uint32Array;
  readonly outCellU: Int32Array;
  readonly outVisible: Uint8Array;
  readonly fInCamTs0: Float64Array;
  readonly fInCamS: Float64Array;
  readonly fInCamU: Float64Array;
  readonly fInOrigAbsS: Float64Array;
  readonly fInOrigU: Float64Array;
  readonly fInCircM: Float64Array;
  readonly fInMinOffS: Float64Array;
  readonly fInMaxOffS: Float64Array;
  readonly fInMinOffU: Float64Array;
  readonly fInMaxOffU: Float64Array;
  readonly fInValid: Uint8Array;
  readonly fOutTileTs0: Float64Array;
  readonly fOutTileTu: Float64Array;
  readonly fOutOrigDs: Float64Array;
  readonly fOutOrigDu: Float64Array;
  readonly fOutWrapCellS: Float64Array;
  readonly fOutWrapCellU: Float64Array;
  readonly fOutCamDs: Float64Array;
  readonly fOutCamDu: Float64Array;
  readonly fOutMinCs: Float64Array;
  readonly fOutMaxCs: Float64Array;
  readonly fOutMinCu: Float64Array;
  readonly fOutMaxCu: Float64Array;
  readonly fOutCols: Float64Array;
  readonly fOutRows: Float64Array;
  readonly fOutInstances: Float64Array;
  readonly fOutEnabled: Uint8Array;
}

let cachedBytes: Uint8Array<ArrayBuffer> | null = null;
let cachedModule: WebAssembly.Module | null = null;
let cachedRuntime: GroundcoverCellWasmRuntime | null = null;
let wasmUnavailable = false;
let forceTsFallback = false;

/** Returns the raw compiled `cell-kernel.wasm` bytes (<= 4,096 bytes). */
export function getGroundcoverCellWasmBytes(): Uint8Array<ArrayBuffer> {
  if (cachedBytes === null) {
    cachedBytes = decodeGroundcoverCellWasmBase64(GROUNDCOVER_CELL_KERNEL_WASM_B64);
  }
  return cachedBytes;
}

/** Compiles and caches the synchronous WebAssembly module, or returns null if unavailable. */
export function getGroundcoverCellWasmModule(): WebAssembly.Module | null {
  if (forceTsFallback || wasmUnavailable || typeof WebAssembly === 'undefined') return null;
  if (cachedModule !== null) return cachedModule;
  try {
    cachedModule = new WebAssembly.Module(getGroundcoverCellWasmBytes());
    return cachedModule;
  } catch {
    wasmUnavailable = true;
    return null;
  }
}

/** Forces pure-TypeScript fallback (`true`) or restores default WASM dispatch (`false`). */
export function setGroundcoverCellWasmDisabledForTest(disabled: boolean): void {
  forceTsFallback = disabled;
}

/** Resets cached WASM module and instance state for fallback/init tests. */
export function resetGroundcoverCellWasmForTest(): void {
  cachedBytes = null;
  cachedModule = null;
  cachedRuntime = null;
  wasmUnavailable = false;
}

/** Lazily instantiates the groundcover cell WASM runtime, or returns null when unavailable. */
export function getGroundcoverCellWasmRuntime(): GroundcoverCellWasmRuntime | null {
  if (forceTsFallback || wasmUnavailable || typeof WebAssembly === 'undefined') return null;
  if (cachedRuntime !== null) return cachedRuntime;
  const mod = getGroundcoverCellWasmModule();
  if (mod === null) return null;
  try {
    const inst = new WebAssembly.Instance(mod, {});
    const exports = inst.exports as unknown as GroundcoverCellKernelExports;
    const buf = exports.mem.buffer;
    cachedRuntime = {
      exports,
      params: new Float64Array(buf, OFF_PARAMS, 16),
      inCs: new Float64Array(buf, OFF_IN_CS, CELL_WASM_BATCH_CAP),
      inCu: new Float64Array(buf, OFF_IN_CU, CELL_WASM_BATCH_CAP),
      inRelS: new Float64Array(buf, OFF_IN_REL_S, CELL_WASM_BATCH_CAP),
      inRelU: new Float64Array(buf, OFF_IN_REL_U, CELL_WASM_BATCH_CAP),
      inSlopeTan: new Float64Array(buf, OFF_IN_SLOPE_TAN, CELL_WASM_BATCH_CAP),
      inHeightM: new Float64Array(buf, OFF_IN_HEIGHT_M, CELL_WASM_BATCH_CAP),
      inMatAllowed: new Uint8Array(buf, OFF_IN_MAT_ALLOWED, CELL_WASM_BATCH_CAP),
      outFade: new Float64Array(buf, OFF_OUT_FADE, CELL_WASM_BATCH_CAP),
      outEffDens: new Float64Array(buf, OFF_OUT_EFF_DENS, CELL_WASM_BATCH_CAP),
      outClump: new Float64Array(buf, OFF_OUT_CLUMP, CELL_WASM_BATCH_CAP),
      outSpawnDraw: new Float64Array(buf, OFF_OUT_SPAWN_DRAW, CELL_WASM_BATCH_CAP),
      outWorldS: new Float64Array(buf, OFF_OUT_WORLD_S, CELL_WASM_BATCH_CAP),
      outWorldU: new Float64Array(buf, OFF_OUT_WORLD_U, CELL_WASM_BATCH_CAP),
      outAngle: new Float64Array(buf, OFF_OUT_ANGLE, CELL_WASM_BATCH_CAP),
      outHeightU: new Float64Array(buf, OFF_OUT_HEIGHT_U, CELL_WASM_BATCH_CAP),
      outTintU: new Float64Array(buf, OFF_OUT_TINT_U, CELL_WASM_BATCH_CAP),
      outJitterS: new Float64Array(buf, OFF_OUT_JITTER_S, CELL_WASM_BATCH_CAP),
      outJitterU: new Float64Array(buf, OFF_OUT_JITTER_U, CELL_WASM_BATCH_CAP),
      outSpeciesU: new Float64Array(buf, OFF_OUT_SPECIES_U, CELL_WASM_BATCH_CAP),
      outCellS: new Int32Array(buf, OFF_OUT_CELL_S, CELL_WASM_BATCH_CAP),
      outHashU32: new Uint32Array(buf, OFF_OUT_CELL_S, CELL_WASM_BATCH_CAP),
      outCellU: new Int32Array(buf, OFF_OUT_CELL_U, CELL_WASM_BATCH_CAP),
      outVisible: new Uint8Array(buf, OFF_OUT_VISIBLE, CELL_WASM_BATCH_CAP),
      fInCamTs0: new Float64Array(buf, OFF_F_IN_CAM_TS0, FRAME_WASM_BATCH_CAP),
      fInCamS: new Float64Array(buf, OFF_F_IN_CAM_S, FRAME_WASM_BATCH_CAP),
      fInCamU: new Float64Array(buf, OFF_F_IN_CAM_U, FRAME_WASM_BATCH_CAP),
      fInOrigAbsS: new Float64Array(buf, OFF_F_IN_ORIG_ABS_S, FRAME_WASM_BATCH_CAP),
      fInOrigU: new Float64Array(buf, OFF_F_IN_ORIG_U, FRAME_WASM_BATCH_CAP),
      fInCircM: new Float64Array(buf, OFF_F_IN_CIRC_M, FRAME_WASM_BATCH_CAP),
      fInMinOffS: new Float64Array(buf, OFF_F_IN_MIN_OFF_S, FRAME_WASM_BATCH_CAP),
      fInMaxOffS: new Float64Array(buf, OFF_F_IN_MAX_OFF_S, FRAME_WASM_BATCH_CAP),
      fInMinOffU: new Float64Array(buf, OFF_F_IN_MIN_OFF_U, FRAME_WASM_BATCH_CAP),
      fInMaxOffU: new Float64Array(buf, OFF_F_IN_MAX_OFF_U, FRAME_WASM_BATCH_CAP),
      fInValid: new Uint8Array(buf, OFF_F_IN_VALID, FRAME_WASM_BATCH_CAP),
      fOutTileTs0: new Float64Array(buf, OFF_F_OUT_TILE_TS0, FRAME_WASM_BATCH_CAP),
      fOutTileTu: new Float64Array(buf, OFF_F_OUT_TILE_TU, FRAME_WASM_BATCH_CAP),
      fOutOrigDs: new Float64Array(buf, OFF_F_OUT_ORIG_DS, FRAME_WASM_BATCH_CAP),
      fOutOrigDu: new Float64Array(buf, OFF_F_OUT_ORIG_DU, FRAME_WASM_BATCH_CAP),
      fOutWrapCellS: new Float64Array(buf, OFF_F_OUT_WRAP_CELL_S, FRAME_WASM_BATCH_CAP),
      fOutWrapCellU: new Float64Array(buf, OFF_F_OUT_WRAP_CELL_U, FRAME_WASM_BATCH_CAP),
      fOutCamDs: new Float64Array(buf, OFF_F_OUT_CAM_DS, FRAME_WASM_BATCH_CAP),
      fOutCamDu: new Float64Array(buf, OFF_F_OUT_CAM_DU, FRAME_WASM_BATCH_CAP),
      fOutMinCs: new Float64Array(buf, OFF_F_OUT_MIN_CS, FRAME_WASM_BATCH_CAP),
      fOutMaxCs: new Float64Array(buf, OFF_F_OUT_MAX_CS, FRAME_WASM_BATCH_CAP),
      fOutMinCu: new Float64Array(buf, OFF_F_OUT_MIN_CU, FRAME_WASM_BATCH_CAP),
      fOutMaxCu: new Float64Array(buf, OFF_F_OUT_MAX_CU, FRAME_WASM_BATCH_CAP),
      fOutCols: new Float64Array(buf, OFF_F_OUT_COLS, FRAME_WASM_BATCH_CAP),
      fOutRows: new Float64Array(buf, OFF_F_OUT_ROWS, FRAME_WASM_BATCH_CAP),
      fOutInstances: new Float64Array(buf, OFF_F_OUT_INSTANCES, FRAME_WASM_BATCH_CAP),
      fOutEnabled: new Uint8Array(buf, OFF_F_OUT_ENABLED, FRAME_WASM_BATCH_CAP),
    };
    return cachedRuntime;
  } catch {
    wasmUnavailable = true;
    return null;
  }
}

// Zero-dependency linear-memory WASM runtime & view builder for `render/meadow-butterflies`.
// Decodes base64 via pure-JS lookup table without browser/Node helpers and degrades cleanly to
// an identically laid-out pure-TS ArrayBuffer when `WebAssembly` is unavailable.
import { MEADOW_BUTTERFLIES_KERNEL_WASM_B64 } from './bytes.ts';

export const MEADOW_BUTTERFLIES_WASM_MAX_CACHED = 288;
export const MEADOW_BUTTERFLIES_WASM_MAX_INSTANCES = 144;
export const MEADOW_BUTTERFLIES_WASM_INSTANCE_FLOATS = 12;
export const MEADOW_BUTTERFLIES_PROPS_STRIDE = 8;
const MEADOW_BUTTERFLIES_BACKING_BYTES = 23_296;

export const MB_F32_HOVER_H = 0;
export const MB_F32_WANDER_R = 1;
export const MB_F32_WINGSPAN = 2;
export const MB_F32_PHASE = 3;
export const MB_F32_FLAP_SPEED = 4;
export const MB_F32_SPECIES = 5;
export const MB_F32_HEADING = 6;
export const MB_F32_MEANDER = 7;

const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_LOOKUP = new Int16Array(128).fill(-1);
for (let i = 0; i < B64_ALPHABET.length; i++) {
  B64_LOOKUP[B64_ALPHABET.charCodeAt(i)] = i;
}

export function decodeMeadowButterfliesKernelBytes(
  b64 = MEADOW_BUTTERFLIES_KERNEL_WASM_B64,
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

export interface MeadowButterfliesWasmViews {
  readonly hasWasm: boolean;
  readonly checkButterflyCell: ((cs: number, cu: number) => number) | null;
  readonly evalButterflyCell:
    | ((
        centerS: number,
        centerU: number,
        actualCellS: number,
        circ: number,
        hC: number,
        hSP: number,
        hSM: number,
        hUP: number,
        hUM: number,
      ) => number)
    | null;
  readonly packButterflies:
    | ((recordCount: number, cap: number, camAbsS: number, camU: number, circ: number) => number)
    | null;
  readonly seedBigU64: BigUint64Array;
  readonly curHCellU64: BigUint64Array;
  readonly spawnThresholdF64: Float64Array;
  readonly maxPerCellI32: Int32Array;
  readonly candAbsS: Float64Array;
  readonly candU: Float64Array;
  readonly candProps: Float32Array;
  readonly anchorAbsS: Float64Array;
  readonly anchorU: Float64Array;
  readonly anchorProps: Float32Array;
  readonly sortIdx: Int32Array;
  readonly sortDistSq: Float32Array;
  readonly packed: Float32Array;
}

let cachedModule: WebAssembly.Module | null | undefined;
let forcedTsFallback = false;

export function setForceMeadowButterfliesTsFallback(forced: boolean): void {
  forcedTsFallback = forced;
}

export function isMeadowButterfliesTsFallbackForced(): boolean {
  return forcedTsFallback;
}

export function resetMeadowButterfliesWasmModuleCache(): void {
  cachedModule = undefined;
}

function getCompiledModule(): WebAssembly.Module | null {
  if (cachedModule !== undefined) return cachedModule;
  try {
    if (typeof WebAssembly === 'undefined' || typeof WebAssembly.Module !== 'function') {
      cachedModule = null;
      return null;
    }
    const bytes = decodeMeadowButterfliesKernelBytes();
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
  checkButterflyCell: MeadowButterfliesWasmViews['checkButterflyCell'],
  evalButterflyCell: MeadowButterfliesWasmViews['evalButterflyCell'],
  packButterflies: MeadowButterfliesWasmViews['packButterflies'],
): MeadowButterfliesWasmViews {
  return {
    hasWasm: checkButterflyCell !== null && evalButterflyCell !== null && packButterflies !== null,
    checkButterflyCell,
    evalButterflyCell,
    packButterflies,
    seedBigU64: new BigUint64Array(buffer, 0, 1),
    curHCellU64: new BigUint64Array(buffer, 8, 1),
    spawnThresholdF64: new Float64Array(buffer, 16, 1),
    maxPerCellI32: new Int32Array(buffer, 24, 1),
    candAbsS: new Float64Array(buffer, 32, 4),
    candU: new Float64Array(buffer, 64, 4),
    candProps: new Float32Array(buffer, 96, 4 * MEADOW_BUTTERFLIES_PROPS_STRIDE),
    anchorAbsS: new Float64Array(buffer, 256, MEADOW_BUTTERFLIES_WASM_MAX_CACHED),
    anchorU: new Float64Array(buffer, 2560, MEADOW_BUTTERFLIES_WASM_MAX_CACHED),
    anchorProps: new Float32Array(
      buffer,
      4864,
      MEADOW_BUTTERFLIES_WASM_MAX_CACHED * MEADOW_BUTTERFLIES_PROPS_STRIDE,
    ),
    sortIdx: new Int32Array(buffer, 14_080, MEADOW_BUTTERFLIES_WASM_MAX_CACHED),
    sortDistSq: new Float32Array(buffer, 15_232, MEADOW_BUTTERFLIES_WASM_MAX_CACHED),
    packed: new Float32Array(
      buffer,
      16_384,
      MEADOW_BUTTERFLIES_WASM_MAX_INSTANCES * MEADOW_BUTTERFLIES_WASM_INSTANCE_FLOATS,
    ),
  };
}

export function createMeadowButterfliesWasmViews(): MeadowButterfliesWasmViews {
  const mod = getCompiledModule();
  if (mod !== null) {
    try {
      const instance = new WebAssembly.Instance(mod, {});
      const mem = instance.exports.mem;
      const checkButterflyCell = instance.exports.checkButterflyCell;
      const evalButterflyCell = instance.exports.evalButterflyCell;
      const packButterflies = instance.exports.packButterflies;
      if (
        mem instanceof WebAssembly.Memory &&
        typeof checkButterflyCell === 'function' &&
        typeof evalButterflyCell === 'function' &&
        typeof packButterflies === 'function' &&
        mem.buffer.byteLength >= MEADOW_BUTTERFLIES_BACKING_BYTES
      ) {
        return bindViews(
          mem.buffer,
          checkButterflyCell as MeadowButterfliesWasmViews['checkButterflyCell'],
          evalButterflyCell as MeadowButterfliesWasmViews['evalButterflyCell'],
          packButterflies as MeadowButterfliesWasmViews['packButterflies'],
        );
      }
    } catch {
      // Fall through to pure-TS linear backing buffer.
    }
  }
  return bindViews(new ArrayBuffer(MEADOW_BUTTERFLIES_BACKING_BYTES), null, null, null);
}

// Zero-dependency linear-memory WASM runtime & view builder for `render/glacier-calving`.
// Decodes base64 via pure-JS lookup table without browser/Node helpers and degrades cleanly to
// an identically laid-out pure-TS ArrayBuffer when `WebAssembly` is unavailable.
import { GLACIER_CALVING_KERNEL_WASM_B64 } from './bytes.ts';

export const GLACIER_CALVING_WASM_MAX_ANCHORS = 1024;
export const GLACIER_CALVING_WASM_MAX_INSTANCES = 96;
export const GLACIER_CALVING_WASM_INSTANCE_FLOATS = 12;
export const GLACIER_CALVING_ANCHOR_PROPS_STRIDE = 8;
const GLACIER_CALVING_BACKING_BYTES = 53_824;

export const GC_F32_BASE_Z = 0;
export const GC_F32_INTENSITY = 1;
export const GC_F32_SEA_DIR_S = 2;
export const GC_F32_SEA_DIR_U = 3;
export const GC_F32_HEIGHT_M = 4;
export const GC_F32_WIDTH_M = 5;
export const GC_F32_SURGE_HZ = 6;
export const GC_F32_PHASE01 = 7;

const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_LOOKUP = new Int16Array(128).fill(-1);
for (let i = 0; i < B64_ALPHABET.length; i++) {
  B64_LOOKUP[B64_ALPHABET.charCodeAt(i)] = i;
}

export function decodeGlacierCalvingKernelBytes(
  b64 = GLACIER_CALVING_KERNEL_WASM_B64,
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

export interface GlacierCalvingWasmViews {
  readonly hasWasm: boolean;
  readonly evalGlacierSpawn:
    | ((
        seedLo: number,
        isWrap: number,
        iu: number,
        cellCenterS: number,
        cellCenterU: number,
        cellSizeM: number,
        circ: number,
        effectiveSpawn: number,
      ) => number)
    | null;
  readonly commitGlacierCliff:
    | ((
        anchorIdx: number,
        seedLo: number,
        isWrap: number,
        iu: number,
        absS: number,
        absU: number,
        h: number,
        hSp: number,
        hSm: number,
        hUp: number,
        hUm: number,
        invTwoStep: number,
        minSlope: number,
        baseIntensity: number,
      ) => number)
    | null;
  readonly packGlacierAnchors:
    | ((
        anchorCount: number,
        maxInstances: number,
        camS: number,
        camU: number,
        circ: number,
        maxDistM: number,
      ) => number)
    | null;
  readonly candCoordsF64: Float64Array;
  readonly anchorAbsS: Float64Array;
  readonly anchorAbsU: Float64Array;
  readonly anchorProps: Float32Array;
  readonly out: Float32Array;
}

let cachedModule: WebAssembly.Module | null | undefined;
let forcedTsFallback = false;

export function setForceGlacierCalvingTsFallback(forced: boolean): void {
  forcedTsFallback = forced;
}

export function isGlacierCalvingTsFallbackForced(): boolean {
  return forcedTsFallback;
}

export function resetGlacierCalvingWasmModuleCache(): void {
  cachedModule = undefined;
}

function getCompiledModule(): WebAssembly.Module | null {
  if (cachedModule !== undefined) return cachedModule;
  try {
    if (typeof WebAssembly === 'undefined' || typeof WebAssembly.Module !== 'function') {
      cachedModule = null;
      return null;
    }
    const bytes = decodeGlacierCalvingKernelBytes();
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
  evalGlacierSpawn: GlacierCalvingWasmViews['evalGlacierSpawn'],
  commitGlacierCliff: GlacierCalvingWasmViews['commitGlacierCliff'],
  packGlacierAnchors: GlacierCalvingWasmViews['packGlacierAnchors'],
): GlacierCalvingWasmViews {
  return {
    hasWasm:
      evalGlacierSpawn !== null && commitGlacierCliff !== null && packGlacierAnchors !== null,
    evalGlacierSpawn,
    commitGlacierCliff,
    packGlacierAnchors,
    candCoordsF64: new Float64Array(buffer, 0, 2),
    anchorAbsS: new Float64Array(buffer, 64, GLACIER_CALVING_WASM_MAX_ANCHORS),
    anchorAbsU: new Float64Array(buffer, 8256, GLACIER_CALVING_WASM_MAX_ANCHORS),
    anchorProps: new Float32Array(
      buffer,
      16448,
      GLACIER_CALVING_WASM_MAX_ANCHORS * GLACIER_CALVING_ANCHOR_PROPS_STRIDE,
    ),
    out: new Float32Array(
      buffer,
      49216,
      GLACIER_CALVING_WASM_MAX_INSTANCES * GLACIER_CALVING_WASM_INSTANCE_FLOATS,
    ),
  };
}

export function createGlacierCalvingWasmViews(): GlacierCalvingWasmViews {
  const mod = getCompiledModule();
  if (mod !== null) {
    try {
      const instance = new WebAssembly.Instance(mod, {});
      const mem = instance.exports.mem;
      const evalGlacierSpawn = instance.exports.evalGlacierSpawn;
      const commitGlacierCliff = instance.exports.commitGlacierCliff;
      const packGlacierAnchors = instance.exports.packGlacierAnchors;
      if (
        mem instanceof WebAssembly.Memory &&
        typeof evalGlacierSpawn === 'function' &&
        typeof commitGlacierCliff === 'function' &&
        typeof packGlacierAnchors === 'function' &&
        mem.buffer.byteLength >= GLACIER_CALVING_BACKING_BYTES
      ) {
        return bindViews(
          mem.buffer,
          evalGlacierSpawn as GlacierCalvingWasmViews['evalGlacierSpawn'],
          commitGlacierCliff as GlacierCalvingWasmViews['commitGlacierCliff'],
          packGlacierAnchors as GlacierCalvingWasmViews['packGlacierAnchors'],
        );
      }
    } catch {
      // Fall through to pure-TS linear backing buffer.
    }
  }
  return bindViews(new ArrayBuffer(GLACIER_CALVING_BACKING_BYTES), null, null, null);
}

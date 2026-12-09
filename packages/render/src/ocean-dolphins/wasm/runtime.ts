// Zero-dependency linear-memory WASM runtime & view builder for `render/ocean-dolphins`.
// Decodes base64 via pure-JS lookup table without browser/Node helpers and degrades cleanly to
// an identically laid-out pure-TS ArrayBuffer when `WebAssembly` is unavailable.
import { OCEAN_DOLPHINS_KERNEL_WASM_B64 } from './bytes.ts';

export const OCEAN_DOLPHINS_WASM_MAX_INSTANCES = 128;
export const OCEAN_DOLPHINS_WASM_INSTANCE_FLOATS = 12;
export const OCEAN_DOLPHINS_PROPS_STRIDE = 8;
const OCEAN_DOLPHINS_BACKING_BYTES = 14_336;

export const OD_F32_ARC_H = 0;
export const OD_F32_LEAP_SPAN = 1;
export const OD_F32_DIR_S = 2;
export const OD_F32_DIR_U = 3;
export const OD_F32_BODY_LEN = 4;
export const OD_F32_CYCLE_HZ = 5;
export const OD_F32_PHASE = 6;
export const OD_F32_FACING = 7;

const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_LOOKUP = new Int16Array(128).fill(-1);
for (let i = 0; i < B64_ALPHABET.length; i++) {
  B64_LOOKUP[B64_ALPHABET.charCodeAt(i)] = i;
}

export function decodeOceanDolphinsKernelBytes(
  b64 = OCEAN_DOLPHINS_KERNEL_WASM_B64,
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

export interface OceanDolphinsWasmViews {
  readonly hasWasm: boolean;
  readonly evalDolphinPod:
    | ((cellS: number, cellU: number, centerS: number, centerU: number, circ: number) => number)
    | null;
  readonly packOceanDolphins:
    | ((
        anchorCount: number,
        cappedMax: number,
        wrappedCamS: number,
        camU: number,
        circ: number,
      ) => number)
    | null;
  readonly seedKeyU64: BigUint64Array;
  readonly keepThresholdF64: Float64Array;
  readonly candAbsS: Float64Array;
  readonly candU: Float64Array;
  readonly candProps: Float32Array;
  readonly anchorAbsS: Float64Array;
  readonly anchorU: Float64Array;
  readonly anchorProps: Float32Array;
  readonly packed: Float32Array;
}

let cachedModule: WebAssembly.Module | null | undefined;
let forcedTsFallback = false;

export function setForceOceanDolphinsTsFallback(forced: boolean): void {
  forcedTsFallback = forced;
}

export function isOceanDolphinsTsFallbackForced(): boolean {
  return forcedTsFallback;
}

export function resetOceanDolphinsWasmModuleCache(): void {
  cachedModule = undefined;
}

function getCompiledModule(): WebAssembly.Module | null {
  if (cachedModule !== undefined) return cachedModule;
  try {
    if (typeof WebAssembly === 'undefined' || typeof WebAssembly.Module !== 'function') {
      cachedModule = null;
      return null;
    }
    const bytes = decodeOceanDolphinsKernelBytes();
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
  evalDolphinPod: OceanDolphinsWasmViews['evalDolphinPod'],
  packOceanDolphins: OceanDolphinsWasmViews['packOceanDolphins'],
): OceanDolphinsWasmViews {
  return {
    hasWasm: evalDolphinPod !== null && packOceanDolphins !== null,
    evalDolphinPod,
    packOceanDolphins,
    seedKeyU64: new BigUint64Array(buffer, 0, 1),
    keepThresholdF64: new Float64Array(buffer, 8, 1),
    candAbsS: new Float64Array(buffer, 16, 4),
    candU: new Float64Array(buffer, 48, 4),
    candProps: new Float32Array(buffer, 80, 4 * OCEAN_DOLPHINS_PROPS_STRIDE),
    anchorAbsS: new Float64Array(buffer, 256, OCEAN_DOLPHINS_WASM_MAX_INSTANCES),
    anchorU: new Float64Array(buffer, 1280, OCEAN_DOLPHINS_WASM_MAX_INSTANCES),
    anchorProps: new Float32Array(
      buffer,
      2304,
      OCEAN_DOLPHINS_WASM_MAX_INSTANCES * OCEAN_DOLPHINS_PROPS_STRIDE,
    ),
    packed: new Float32Array(
      buffer,
      8192,
      OCEAN_DOLPHINS_WASM_MAX_INSTANCES * OCEAN_DOLPHINS_WASM_INSTANCE_FLOATS,
    ),
  };
}

export function createOceanDolphinsWasmViews(): OceanDolphinsWasmViews {
  const mod = getCompiledModule();
  if (mod !== null) {
    try {
      const instance = new WebAssembly.Instance(mod, {});
      const mem = instance.exports.mem;
      const evalDolphinPod = instance.exports.evalDolphinPod;
      const packOceanDolphins = instance.exports.packOceanDolphins;
      if (
        mem instanceof WebAssembly.Memory &&
        typeof evalDolphinPod === 'function' &&
        typeof packOceanDolphins === 'function' &&
        mem.buffer.byteLength >= OCEAN_DOLPHINS_BACKING_BYTES
      ) {
        return bindViews(
          mem.buffer,
          evalDolphinPod as OceanDolphinsWasmViews['evalDolphinPod'],
          packOceanDolphins as OceanDolphinsWasmViews['packOceanDolphins'],
        );
      }
    } catch {
      // Fall through to pure-TS linear backing buffer.
    }
  }
  return bindViews(new ArrayBuffer(OCEAN_DOLPHINS_BACKING_BYTES), null, null);
}

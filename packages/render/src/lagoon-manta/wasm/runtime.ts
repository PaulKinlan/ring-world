// Zero-dependency linear-memory WASM runtime & view builder for `render/lagoon-manta`.
// Decodes base64 via pure-JS lookup table without browser/Node decoding helpers and
// degrades cleanly to an identically laid-out pure-TS ArrayBuffer when `WebAssembly` is unavailable.
import { LAGOON_MANTA_KERNEL_WASM_B64 } from './bytes.ts';

export const LAGOON_MANTA_WASM_MAX_INSTANCES = 128;
export const LAGOON_MANTA_WASM_INSTANCE_FLOATS = 12;
export const LAGOON_MANTA_ANCHOR_PROPS_STRIDE = 8;
export const LAGOON_MANTA_CAND_PROPS_STRIDE = 6;
const LAGOON_MANTA_BACKING_BYTES = 14_336;

export const CAND_F32_SIZE = 0;
export const CAND_F32_ORBIT_R = 1;
export const CAND_F32_ANG_SPEED = 2;
export const CAND_F32_PHASE = 3;
export const CAND_F32_FLAP_RATE = 4;
export const CAND_F32_KIND = 5;

export const ANCHOR_F32_SIZE = 0;
export const ANCHOR_F32_ORBIT_R = 1;
export const ANCHOR_F32_ANG_SPEED = 2;
export const ANCHOR_F32_PHASE = 3;
export const ANCHOR_F32_FLAP_RATE = 4;
export const ANCHOR_F32_KIND = 5;
export const ANCHOR_F32_DEPTH_VIS = 6;

const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_LOOKUP = new Int16Array(128).fill(-1);
for (let i = 0; i < B64_ALPHABET.length; i++) {
  B64_LOOKUP[B64_ALPHABET.charCodeAt(i)] = i;
}

export function decodeLagoonMantaKernelBytes(
  b64 = LAGOON_MANTA_KERNEL_WASM_B64,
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

export interface LagoonMantaWasmViews {
  readonly hasWasm: boolean;
  readonly evalLagoonCell:
    | ((
        cellS: number,
        cellU: number,
        centerS: number,
        centerU: number,
        bedCenter: number,
        circ: number,
      ) => number)
    | null;
  readonly packLagoonMantas:
    | ((
        anchorCount: number,
        cappedMax: number,
        wrappedCamS: number,
        camU: number,
        hoverH: number,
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

export function setForceLagoonMantaTsFallback(forced: boolean): void {
  forcedTsFallback = forced;
}

export function isLagoonMantaTsFallbackForced(): boolean {
  return forcedTsFallback;
}

export function resetLagoonMantaWasmModuleCache(): void {
  cachedModule = undefined;
}

function getCompiledModule(): WebAssembly.Module | null {
  if (cachedModule !== undefined) return cachedModule;
  try {
    if (typeof WebAssembly === 'undefined' || typeof WebAssembly.Module !== 'function') {
      cachedModule = null;
      return null;
    }
    const bytes = decodeLagoonMantaKernelBytes();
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
  evalLagoonCell: LagoonMantaWasmViews['evalLagoonCell'],
  packLagoonMantas: LagoonMantaWasmViews['packLagoonMantas'],
): LagoonMantaWasmViews {
  return {
    hasWasm: evalLagoonCell !== null && packLagoonMantas !== null,
    evalLagoonCell,
    packLagoonMantas,
    seedKeyU64: new BigUint64Array(buffer, 0, 1),
    keepThresholdF64: new Float64Array(buffer, 8, 1),
    candAbsS: new Float64Array(buffer, 16, 2),
    candU: new Float64Array(buffer, 32, 2),
    candProps: new Float32Array(buffer, 48, 2 * LAGOON_MANTA_CAND_PROPS_STRIDE),
    anchorAbsS: new Float64Array(buffer, 256, LAGOON_MANTA_WASM_MAX_INSTANCES),
    anchorU: new Float64Array(buffer, 1280, LAGOON_MANTA_WASM_MAX_INSTANCES),
    anchorProps: new Float32Array(
      buffer,
      2304,
      LAGOON_MANTA_WASM_MAX_INSTANCES * LAGOON_MANTA_ANCHOR_PROPS_STRIDE,
    ),
    packed: new Float32Array(
      buffer,
      8192,
      LAGOON_MANTA_WASM_MAX_INSTANCES * LAGOON_MANTA_WASM_INSTANCE_FLOATS,
    ),
  };
}

export function createLagoonMantaWasmViews(): LagoonMantaWasmViews {
  const mod = getCompiledModule();
  if (mod !== null) {
    try {
      const instance = new WebAssembly.Instance(mod, {});
      const mem = instance.exports.mem;
      const evalLagoonCell = instance.exports.evalLagoonCell;
      const packLagoonMantas = instance.exports.packLagoonMantas;
      if (
        mem instanceof WebAssembly.Memory &&
        typeof evalLagoonCell === 'function' &&
        typeof packLagoonMantas === 'function' &&
        mem.buffer.byteLength >= LAGOON_MANTA_BACKING_BYTES
      ) {
        return bindViews(
          mem.buffer,
          evalLagoonCell as LagoonMantaWasmViews['evalLagoonCell'],
          packLagoonMantas as LagoonMantaWasmViews['packLagoonMantas'],
        );
      }
    } catch {
      // Fall through to pure-TS linear backing buffer.
    }
  }
  return bindViews(new ArrayBuffer(LAGOON_MANTA_BACKING_BYTES), null, null);
}

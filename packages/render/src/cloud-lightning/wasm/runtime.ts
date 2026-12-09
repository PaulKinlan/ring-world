// Zero-dependency linear-memory WASM runtime & view builder for `render/cloud-lightning`.
// Decodes base64 via pure-JS lookup table without browser/Node helpers and degrades cleanly to
// an identically laid-out pure-TS ArrayBuffer when `WebAssembly` is unavailable.
import { CLOUD_LIGHTNING_KERNEL_WASM_B64 } from './bytes.ts';

export const CLOUD_LIGHTNING_WASM_MAX_CELLS = 32;
export const CLOUD_LIGHTNING_WASM_UNIFORM_FLOATS = 16;
export const CLOUD_LIGHTNING_WASM_INSTANCE_FLOATS = 12;
const CLOUD_LIGHTNING_BACKING_BYTES = 4_608;

export const CL_I32_CELLS_AROUND = 0;
export const CL_I32_CAM_CELL_S = 1;
export const CL_I32_CAM_CELL_U = 2;
export const CL_I32_SEED_LO = 3;
export const CL_I32_MAX_CELLS = 4;
export const CL_I32_CAPPED = 5;
export const CL_I32_PAIRS = 6;
export const CL_I32_CELLS_SCANNED = 7;

export const CL_F64_CELL_M = 0;
export const CL_F64_CIRC_M = 1;
export const CL_F64_HALF_WIDTH_LIMIT = 2;
export const CL_F64_SPAWN_THRESH = 3;
export const CL_F64_CAM_S = 4;
export const CL_F64_CAM_U = 5;
export const CL_F64_MIN_DIST2 = 6;
export const CL_F64_MAX_DIST2 = 7;
export const CL_F64_RADIUS_M = 8;
export const CL_F64_CEILING_ALT_M = 9;

export const CL_F32_CENTER_ALT = 0;
export const CL_F32_HALF_H = 1;
export const CL_F32_HALF_W = 2;
export const CL_F32_WARM_MIX = 3;
export const CL_F32_FREQ_HZ = 4;
export const CL_F32_PHASE_RAD = 5;
export const CL_F32_INTENSITY = 6;
export const CL_F32_ANVIL_BIAS = 7;
export const CL_F32_LOBE_SKEW = 8;

const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_LOOKUP = new Int16Array(128).fill(-1);
for (let i = 0; i < B64_ALPHABET.length; i++) {
  B64_LOOKUP[B64_ALPHABET.charCodeAt(i)] = i;
}

export function decodeCloudLightningKernelBytes(
  b64 = CLOUD_LIGHTNING_KERNEL_WASM_B64,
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

export interface CloudLightningWasmViews {
  readonly hasWasm: boolean;
  readonly rebuildStormGrid: (() => number) | null;
  readonly packCloudCells:
    | ((
        cellCount: number,
        camS: number,
        camU: number,
        circM: number,
        minDistM: number,
        maxDistM: number,
      ) => number)
    | null;
  readonly cfgI32: Int32Array;
  readonly cfgF64: Float64Array;
  readonly cellWorldS: Float64Array;
  readonly cellWorldU: Float64Array;
  readonly cellDist2: Float64Array;
  readonly cellProps: Float32Array;
  readonly uniforms: Float32Array;
  readonly instances: Float32Array;
}

let cachedModule: WebAssembly.Module | null | undefined;
let forcedTsFallback = false;

export function setForceCloudLightningTsFallback(forced: boolean): void {
  forcedTsFallback = forced;
}

export function isCloudLightningTsFallbackForced(): boolean {
  return forcedTsFallback;
}

export function resetCloudLightningWasmModuleCache(): void {
  cachedModule = undefined;
}

function getCompiledModule(): WebAssembly.Module | null {
  if (cachedModule !== undefined) return cachedModule;
  try {
    if (typeof WebAssembly === 'undefined' || typeof WebAssembly.Module !== 'function') {
      cachedModule = null;
      return null;
    }
    const bytes = decodeCloudLightningKernelBytes();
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
  rebuildStormGrid: CloudLightningWasmViews['rebuildStormGrid'],
  packCloudCells: CloudLightningWasmViews['packCloudCells'],
): CloudLightningWasmViews {
  return {
    hasWasm: rebuildStormGrid !== null && packCloudCells !== null,
    rebuildStormGrid,
    packCloudCells,
    cfgI32: new Int32Array(buffer, 0, 16),
    cfgF64: new Float64Array(buffer, 64, 24),
    cellWorldS: new Float64Array(buffer, 256, CLOUD_LIGHTNING_WASM_MAX_CELLS),
    cellWorldU: new Float64Array(buffer, 512, CLOUD_LIGHTNING_WASM_MAX_CELLS),
    cellDist2: new Float64Array(buffer, 768, CLOUD_LIGHTNING_WASM_MAX_CELLS),
    cellProps: new Float32Array(
      buffer,
      1024,
      CLOUD_LIGHTNING_WASM_MAX_CELLS * CLOUD_LIGHTNING_WASM_INSTANCE_FLOATS,
    ),
    uniforms: new Float32Array(buffer, 2560, CLOUD_LIGHTNING_WASM_UNIFORM_FLOATS),
    instances: new Float32Array(
      buffer,
      2624,
      CLOUD_LIGHTNING_WASM_MAX_CELLS * CLOUD_LIGHTNING_WASM_INSTANCE_FLOATS,
    ),
  };
}

export function createCloudLightningWasmViews(): CloudLightningWasmViews {
  const mod = getCompiledModule();
  if (mod !== null) {
    try {
      const instance = new WebAssembly.Instance(mod, {});
      const mem = instance.exports.mem;
      const rebuildStormGrid = instance.exports.rebuildStormGrid;
      const packCloudCells = instance.exports.packCloudCells;
      if (
        mem instanceof WebAssembly.Memory &&
        typeof rebuildStormGrid === 'function' &&
        typeof packCloudCells === 'function' &&
        mem.buffer.byteLength >= CLOUD_LIGHTNING_BACKING_BYTES
      ) {
        return bindViews(
          mem.buffer,
          rebuildStormGrid as CloudLightningWasmViews['rebuildStormGrid'],
          packCloudCells as CloudLightningWasmViews['packCloudCells'],
        );
      }
    } catch {
      // Fall through to pure-TS linear backing buffer.
    }
  }
  return bindViews(new ArrayBuffer(CLOUD_LIGHTNING_BACKING_BYTES), null, null);
}

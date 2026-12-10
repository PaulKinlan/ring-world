import { SEA_PHOSPHOR_KERNEL_WASM_B64 } from './bytes.ts';

export const SEA_PHOSPHOR_WASM_PAGES = 1;
export const SEA_PHOSPHOR_WASM_MEM_BYTES = 65_536;
export const SEA_PHOSPHOR_MAX_CANDIDATES = 448;
export const SEA_PHOSPHOR_MAX_INSTANCES_CAP = 160;
export const SEA_PHOSPHOR_PACKED_STRIDE = 12;
export const SEA_PHOSPHOR_STATIC_F32_STRIDE = 10;

const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_LOOKUP = new Int16Array(128).fill(-1);
for (let i = 0; i < B64_ALPHABET.length; i++) {
  B64_LOOKUP[B64_ALPHABET.charCodeAt(i)] = i;
}

export function decodeWasmBase64(b64: string): Uint8Array<ArrayBuffer> {
  const cleanLen = b64.length;
  let padding = 0;
  if (cleanLen >= 2 && b64.charCodeAt(cleanLen - 1) === 61) padding++;
  if (cleanLen >= 2 && b64.charCodeAt(cleanLen - 2) === 61) padding++;
  const outLen = ((cleanLen * 3) >> 2) - padding;
  const bytes = new Uint8Array(new ArrayBuffer(outLen));

  let outIdx = 0;
  for (let i = 0; i < cleanLen; i += 4) {
    const c0 = b64.charCodeAt(i);
    const c1 = b64.charCodeAt(i + 1);
    const c2 = b64.charCodeAt(i + 2);
    const c3 = b64.charCodeAt(i + 3);
    const v0 = c0 < 128 ? (B64_LOOKUP[c0] ?? -1) : -1;
    const v1 = c1 < 128 ? (B64_LOOKUP[c1] ?? -1) : -1;
    const v2 = c2 < 128 && c2 !== 61 ? (B64_LOOKUP[c2] ?? -1) : 0;
    const v3 = c3 < 128 && c3 !== 61 ? (B64_LOOKUP[c3] ?? -1) : 0;
    const triple = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3;
    if (outIdx < outLen) bytes[outIdx++] = (triple >> 16) & 0xff;
    if (outIdx < outLen) bytes[outIdx++] = (triple >> 8) & 0xff;
    if (outIdx < outLen) bytes[outIdx++] = triple & 0xff;
  }
  return bytes;
}

export interface SeaPhosphorKernelExports {
  readonly mem: WebAssembly.Memory;
  readonly prepSeaPhosphorCells: () => number;
  readonly evalSeaPhosphorCell0: (
    candIdx: number,
    hCenter: number,
    hSp: number,
    hSm: number,
    hUp: number,
    hUm: number,
    count: number,
  ) => number;
  readonly evalSeaPhosphorCell1: (candIdx: number, hPatch1: number, count: number) => number;
  readonly packSeaPhosphorInstances: (
    anchorCount: number,
    cappedMax: number,
    wrappedCamS: number,
    camU: number,
    circ: number,
    altLift: number,
  ) => number;
}

export interface SeaPhosphorWasmViews {
  readonly wasmEnabled: boolean;
  readonly exports: SeaPhosphorKernelExports | null;
  readonly buffer: ArrayBuffer;
  readonly cfgI32: Int32Array;
  readonly cfgF64: Float64Array;
  readonly cfgU64: BigUint64Array;
  readonly packed: Float32Array;
  readonly anchorAbsS: Float64Array;
  readonly anchorU: Float64Array;
  readonly anchorStaticF32: Float32Array;
  readonly candBaseHash: BigUint64Array;
  readonly candCenterS: Float64Array;
  readonly candCenterU: Float64Array;
  readonly candS0AbsS: Float64Array;
  readonly candS0U: Float64Array;
  readonly candS1AbsS: Float64Array;
  readonly candS1U: Float64Array;
  readonly candS0Valid: Int32Array;
  readonly candS1Valid: Int32Array;
}

let cachedModule: WebAssembly.Module | null = null;
let wasmInitFailed = false;
let forceTsFallback = false;

export function setForceSeaPhosphorTsFallback(force: boolean): void {
  forceTsFallback = force;
}

export function isSeaPhosphorTsFallbackForced(): boolean {
  return forceTsFallback;
}

export function resetSeaPhosphorWasmModuleCache(): void {
  cachedModule = null;
  wasmInitFailed = false;
}

function getCompiledModule(): WebAssembly.Module | null {
  if (wasmInitFailed) return null;
  if (cachedModule) return cachedModule;
  if (
    typeof WebAssembly === 'undefined' ||
    typeof WebAssembly.Module !== 'function' ||
    typeof WebAssembly.Instance !== 'function'
  ) {
    wasmInitFailed = true;
    return null;
  }
  try {
    const bytes = decodeWasmBase64(SEA_PHOSPHOR_KERNEL_WASM_B64);
    cachedModule = new WebAssembly.Module(bytes);
    return cachedModule;
  } catch {
    wasmInitFailed = true;
    return null;
  }
}

function bindViews(
  buffer: ArrayBuffer,
  wasmEnabled: boolean,
  exports: SeaPhosphorKernelExports | null,
): SeaPhosphorWasmViews {
  return {
    wasmEnabled,
    exports,
    buffer,
    cfgI32: new Int32Array(buffer, 0, 16),
    cfgF64: new Float64Array(buffer, 64, 8),
    cfgU64: new BigUint64Array(buffer, 128, 2),
    packed: new Float32Array(
      buffer,
      256,
      SEA_PHOSPHOR_MAX_INSTANCES_CAP * SEA_PHOSPHOR_PACKED_STRIDE,
    ),
    anchorAbsS: new Float64Array(buffer, 7_936, SEA_PHOSPHOR_MAX_INSTANCES_CAP),
    anchorU: new Float64Array(buffer, 9_216, SEA_PHOSPHOR_MAX_INSTANCES_CAP),
    anchorStaticF32: new Float32Array(
      buffer,
      10_496,
      SEA_PHOSPHOR_MAX_INSTANCES_CAP * SEA_PHOSPHOR_STATIC_F32_STRIDE,
    ),
    candBaseHash: new BigUint64Array(buffer, 16_896, SEA_PHOSPHOR_MAX_CANDIDATES),
    candCenterS: new Float64Array(buffer, 20_480, SEA_PHOSPHOR_MAX_CANDIDATES),
    candCenterU: new Float64Array(buffer, 24_064, SEA_PHOSPHOR_MAX_CANDIDATES),
    candS0AbsS: new Float64Array(buffer, 27_648, SEA_PHOSPHOR_MAX_CANDIDATES),
    candS0U: new Float64Array(buffer, 31_232, SEA_PHOSPHOR_MAX_CANDIDATES),
    candS1AbsS: new Float64Array(buffer, 34_816, SEA_PHOSPHOR_MAX_CANDIDATES),
    candS1U: new Float64Array(buffer, 38_400, SEA_PHOSPHOR_MAX_CANDIDATES),
    candS0Valid: new Int32Array(buffer, 41_984, SEA_PHOSPHOR_MAX_CANDIDATES),
    candS1Valid: new Int32Array(buffer, 43_776, SEA_PHOSPHOR_MAX_CANDIDATES),
  };
}

export function createSeaPhosphorWasmViews(): SeaPhosphorWasmViews {
  if (!forceTsFallback) {
    const mod = getCompiledModule();
    if (mod) {
      try {
        const inst = new WebAssembly.Instance(mod);
        const raw = inst.exports as Partial<SeaPhosphorKernelExports>;
        if (
          raw.mem instanceof WebAssembly.Memory &&
          raw.mem.buffer.byteLength >= SEA_PHOSPHOR_WASM_MEM_BYTES &&
          typeof raw.prepSeaPhosphorCells === 'function' &&
          typeof raw.evalSeaPhosphorCell0 === 'function' &&
          typeof raw.evalSeaPhosphorCell1 === 'function' &&
          typeof raw.packSeaPhosphorInstances === 'function'
        ) {
          return bindViews(raw.mem.buffer, true, raw as SeaPhosphorKernelExports);
        }
      } catch {
        // Fall back to pure TS ArrayBuffer below.
      }
    }
  }

  return bindViews(new ArrayBuffer(SEA_PHOSPHOR_WASM_MEM_BYTES), false, null);
}

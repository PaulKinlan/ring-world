import { OCEAN_SPOUTS_KERNEL_WASM_B64 } from './bytes.ts';

export const OCEAN_SPOUTS_WASM_MAX_CELLS = 121;
export const OCEAN_SPOUTS_WASM_MAX_PODS = 32;
export const OCEAN_SPOUTS_WASM_MAX_INSTANCES = 64;
export const OCEAN_SPOUTS_WASM_CAND_F64_STRIDE = 14;
export const OCEAN_SPOUTS_WASM_SLOT_F64_STRIDE = 6;
export const OCEAN_SPOUTS_WASM_SLOT_F32_STRIDE = 12;
export const OCEAN_SPOUTS_WASM_INST_F32_STRIDE = 12;

export const OCEAN_SPOUTS_WASM_OFF_CAND = 0x0000;
export const OCEAN_SPOUTS_WASM_OFF_ACCEPT = 0x3600;
export const OCEAN_SPOUTS_WASM_OFF_SLOTS = 0x3a00;
export const OCEAN_SPOUTS_WASM_OFF_OUT = 0x4000;
export const OCEAN_SPOUTS_WASM_PAGE_BYTES = 65_536;

export interface OceanSpoutsWasmKernel {
  readonly memoryBytes: number;
  readonly candF64: Float64Array;
  readonly acceptF64: Float64Array;
  readonly slotF64: Float64Array;
  readonly slotF32: Float32Array;
  readonly outF32: Float32Array;
  collectSpoutCandidates(
    C: number,
    halfW: number,
    totalCellsS: number,
    cellStepS: number,
    centerCellS: number,
    centerCellU: number,
    seedLo: number,
    seedHi: number,
    bandPairs: number,
  ): number;
  buildSpoutCache(usedCands: number, maxPods: number): number;
  packSpoutFrame(
    podCount: number,
    wrappedCamS: number,
    camU: number,
    simTimeS: number,
    C: number,
    cap: number,
  ): number;
  nextRevision(): number;
}

const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_LUT = /* @__PURE__ */ (() => {
  const lut = new Int16Array(128).fill(-1);
  for (let i = 0; i < B64_ALPHABET.length; i++) {
    lut[B64_ALPHABET.charCodeAt(i)] = i;
  }
  return lut;
})();

/**
 * Pure-JS base64 decoder using a static lookup table so runtime code works in every
 * browser, Web Worker, and Node environment without legacy globals or Node APIs.
 */
export function decodeWasmBase64(b64: string): Uint8Array<ArrayBuffer> {
  let validChars = 0;
  let padChars = 0;
  for (let i = 0; i < b64.length; i++) {
    const code = b64.charCodeAt(i);
    if (code <= 32) continue;
    if (code === 61) {
      padChars++;
      validChars++;
      continue;
    }
    validChars++;
  }
  const outLen = ((validChars * 3) >> 2) - padChars;
  const out = new Uint8Array(new ArrayBuffer(Math.max(0, outLen)));
  let acc = 0;
  let bits = 0;
  let writeIdx = 0;
  for (let i = 0; i < b64.length; i++) {
    const code = b64.charCodeAt(i);
    if (code <= 32 || code === 61) continue;
    const digit = code < 128 ? (B64_LUT[code] ?? -1) : -1;
    if (digit < 0) {
      throw new Error(`ocean-spouts-wasm: invalid base64 char code ${code} at index ${i}`);
    }
    acc = (acc << 6) | digit;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      if (writeIdx < out.length) {
        out[writeIdx++] = (acc >>> bits) & 0xff;
      }
    }
  }
  return writeIdx === out.length ? out : out.slice(0, writeIdx);
}

interface RawKernelExports {
  readonly mem?: unknown;
  readonly collectSpoutCandidates?: unknown;
  readonly buildSpoutCache?: unknown;
  readonly packSpoutFrame?: unknown;
}

/**
 * Synchronously instantiates an isolated zero-import 1-page WebAssembly kernel instance
 * from the embedded <= 4,096 B module, returning `null` if WebAssembly is unavailable.
 */
export function createOceanSpoutsWasmKernel(): OceanSpoutsWasmKernel | null {
  if (typeof WebAssembly === 'undefined') return null;
  try {
    const wasmBytes = decodeWasmBase64(OCEAN_SPOUTS_KERNEL_WASM_B64);
    const mod = new WebAssembly.Module(wasmBytes);
    const instance = new WebAssembly.Instance(mod);
    const exportsObj = instance.exports as RawKernelExports;
    const mem = exportsObj.mem;
    const collectFn = exportsObj.collectSpoutCandidates;
    const buildFn = exportsObj.buildSpoutCache;
    const packFn = exportsObj.packSpoutFrame;
    if (
      !(mem instanceof WebAssembly.Memory) ||
      typeof collectFn !== 'function' ||
      typeof buildFn !== 'function' ||
      typeof packFn !== 'function'
    ) {
      return null;
    }
    const buf = mem.buffer;
    if (buf.byteLength < OCEAN_SPOUTS_WASM_PAGE_BYTES) return null;

    const candF64 = new Float64Array(
      buf,
      OCEAN_SPOUTS_WASM_OFF_CAND,
      OCEAN_SPOUTS_WASM_MAX_CELLS * OCEAN_SPOUTS_WASM_CAND_F64_STRIDE,
    );
    const acceptF64 = new Float64Array(
      buf,
      OCEAN_SPOUTS_WASM_OFF_ACCEPT,
      OCEAN_SPOUTS_WASM_MAX_CELLS,
    );
    const slotF64 = new Float64Array(
      buf,
      OCEAN_SPOUTS_WASM_OFF_SLOTS,
      OCEAN_SPOUTS_WASM_MAX_PODS * OCEAN_SPOUTS_WASM_SLOT_F64_STRIDE,
    );
    const slotF32 = new Float32Array(
      buf,
      OCEAN_SPOUTS_WASM_OFF_SLOTS,
      OCEAN_SPOUTS_WASM_MAX_PODS * OCEAN_SPOUTS_WASM_SLOT_F32_STRIDE,
    );
    const outF32 = new Float32Array(
      buf,
      OCEAN_SPOUTS_WASM_OFF_OUT,
      OCEAN_SPOUTS_WASM_MAX_INSTANCES * OCEAN_SPOUTS_WASM_INST_F32_STRIDE,
    );

    let rev = 1;
    return {
      memoryBytes: buf.byteLength,
      candF64,
      acceptF64,
      slotF64,
      slotF32,
      outF32,
      collectSpoutCandidates: collectFn as OceanSpoutsWasmKernel['collectSpoutCandidates'],
      buildSpoutCache: buildFn as OceanSpoutsWasmKernel['buildSpoutCache'],
      packSpoutFrame: packFn as OceanSpoutsWasmKernel['packSpoutFrame'],
      nextRevision(): number {
        rev += 1;
        return rev;
      },
    };
  } catch {
    return null;
  }
}

let cachedKernel: OceanSpoutsWasmKernel | null = null;
let initAttempted = false;

/** Returns the lazily compiled shared zero-import WASM kernel, or `null` on fallback. */
export function getOceanSpoutsWasmKernel(): OceanSpoutsWasmKernel | null {
  if (typeof WebAssembly === 'undefined') return null;
  if (cachedKernel !== null) return cachedKernel;
  if (initAttempted) return null;
  initAttempted = true;
  cachedKernel = createOceanSpoutsWasmKernel();
  return cachedKernel;
}

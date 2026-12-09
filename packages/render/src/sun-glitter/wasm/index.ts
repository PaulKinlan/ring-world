import { SUN_GLITTER_KERNEL_WASM_B64 } from './bytes.ts';

export const SUN_GLITTER_WASM_MAX_PATCHES = 112;
export const SUN_GLITTER_WASM_CAND_F64_STRIDE = 8;
export const SUN_GLITTER_WASM_SLOT_F64_STRIDE = 7;
export const SUN_GLITTER_WASM_INST_F32_STRIDE = 8;

export const SUN_GLITTER_WASM_OFF_CAND = 0x0000;
export const SUN_GLITTER_WASM_OFF_BEDH = 0x1c00;
export const SUN_GLITTER_WASM_OFF_SLOTS = 0x2000;
export const SUN_GLITTER_WASM_OFF_OUT = 0x4000;
export const SUN_GLITTER_WASM_PAGE_BYTES = 65_536;

export interface SunGlitterWasmKernel {
  readonly memoryBytes: number;
  readonly candF64: Float64Array;
  readonly bedHF64: Float64Array;
  readonly slotF64: Float64Array;
  readonly outF32: Float32Array;
  collectGlitterCandidates(
    circ: number,
    halfW: number,
    cellS: number,
    cellU: number,
    dirS: number,
    dirU: number,
    tileBaseM: number,
    bandPairs: number,
  ): number;
  buildGlitterCache(candCount: number, maxPatches: number, maxBedM: number): number;
  packGlitterFrame(tileCount: number, wrappedCamS: number, camU: number, circ: number): number;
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
      throw new Error(`sun-glitter-wasm: invalid base64 char code ${code} at index ${i}`);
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
  readonly collectGlitterCandidates?: unknown;
  readonly buildGlitterCache?: unknown;
  readonly packGlitterFrame?: unknown;
}

/**
 * Synchronously instantiates an isolated zero-import 1-page WebAssembly kernel instance
 * from the embedded <= 4,096 B module, returning `null` if WebAssembly is unavailable.
 */
export function createSunGlitterWasmKernel(): SunGlitterWasmKernel | null {
  if (typeof WebAssembly === 'undefined') return null;
  try {
    const wasmBytes = decodeWasmBase64(SUN_GLITTER_KERNEL_WASM_B64);
    const mod = new WebAssembly.Module(wasmBytes);
    const instance = new WebAssembly.Instance(mod);
    const exportsObj = instance.exports as RawKernelExports;
    const mem = exportsObj.mem;
    const collectFn = exportsObj.collectGlitterCandidates;
    const buildFn = exportsObj.buildGlitterCache;
    const packFn = exportsObj.packGlitterFrame;
    if (
      !(mem instanceof WebAssembly.Memory) ||
      typeof collectFn !== 'function' ||
      typeof buildFn !== 'function' ||
      typeof packFn !== 'function'
    ) {
      return null;
    }
    const buf = mem.buffer;
    if (buf.byteLength < SUN_GLITTER_WASM_PAGE_BYTES) return null;

    const candF64 = new Float64Array(
      buf,
      SUN_GLITTER_WASM_OFF_CAND,
      SUN_GLITTER_WASM_MAX_PATCHES * SUN_GLITTER_WASM_CAND_F64_STRIDE,
    );
    const bedHF64 = new Float64Array(buf, SUN_GLITTER_WASM_OFF_BEDH, SUN_GLITTER_WASM_MAX_PATCHES);
    const slotF64 = new Float64Array(
      buf,
      SUN_GLITTER_WASM_OFF_SLOTS,
      SUN_GLITTER_WASM_MAX_PATCHES * SUN_GLITTER_WASM_SLOT_F64_STRIDE,
    );
    const outF32 = new Float32Array(
      buf,
      SUN_GLITTER_WASM_OFF_OUT,
      SUN_GLITTER_WASM_MAX_PATCHES * SUN_GLITTER_WASM_INST_F32_STRIDE,
    );

    let rev = 1;
    return {
      memoryBytes: buf.byteLength,
      candF64,
      bedHF64,
      slotF64,
      outF32,
      collectGlitterCandidates: collectFn as SunGlitterWasmKernel['collectGlitterCandidates'],
      buildGlitterCache: buildFn as SunGlitterWasmKernel['buildGlitterCache'],
      packGlitterFrame: packFn as SunGlitterWasmKernel['packGlitterFrame'],
      nextRevision(): number {
        rev += 1;
        return rev;
      },
    };
  } catch {
    return null;
  }
}

let cachedKernel: SunGlitterWasmKernel | null = null;
let initAttempted = false;

/** Returns the lazily compiled shared zero-import WASM kernel, or `null` on fallback. */
export function getSunGlitterWasmKernel(): SunGlitterWasmKernel | null {
  if (typeof WebAssembly === 'undefined') return null;
  if (cachedKernel !== null) return cachedKernel;
  if (initAttempted) return null;
  initAttempted = true;
  cachedKernel = createSunGlitterWasmKernel();
  return cachedKernel;
}

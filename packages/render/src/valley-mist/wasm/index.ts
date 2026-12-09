import { VALLEY_MIST_KERNEL_WASM_B64 } from './bytes.ts';

export const VALLEY_MIST_WASM_UNIFORM_FLOATS = 24;
export const VALLEY_MIST_WASM_OFF_OUT = 0x0000;
export const VALLEY_MIST_WASM_PAGE_BYTES = 65_536;

export interface ValleyMistWasmKernel {
  readonly memoryBytes: number;
  readonly outF32: Float32Array;
  computeValleyMistStrength(
    sunDirZ: number,
    sunVis: number,
    skyLight: number,
    atmosDensity: number,
    minAir: number,
    maxSunZ: number,
  ): number;
  packValleyMistUniforms(
    camAbsS: number,
    camU: number,
    camH: number,
    animTimeS: number,
    mistStrength: number,
    rawSx: number,
    rawSy: number,
    rawSz: number,
    sunVis: number,
    sr: number,
    sg: number,
    sb: number,
    warmth: number,
    tr: number,
    tg: number,
    tb: number,
    skyLight: number,
    windS: number,
    windU: number,
    radiusM: number,
    ceilingM: number,
    scaleHM: number,
    maxAlpha: number,
    reducedMotion: number,
  ): number;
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
      throw new Error(`valley-mist-wasm: invalid base64 char code ${code} at index ${i}`);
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
  readonly computeValleyMistStrength?: unknown;
  readonly packValleyMistUniforms?: unknown;
}

/**
 * Synchronously instantiates an isolated zero-import 1-page WebAssembly kernel instance
 * from the embedded <= 4,096 B module, returning `null` if WebAssembly is unavailable.
 */
export function createValleyMistWasmKernel(): ValleyMistWasmKernel | null {
  if (typeof WebAssembly === 'undefined') return null;
  try {
    const wasmBytes = decodeWasmBase64(VALLEY_MIST_KERNEL_WASM_B64);
    const mod = new WebAssembly.Module(wasmBytes);
    const instance = new WebAssembly.Instance(mod);
    const exportsObj = instance.exports as RawKernelExports;
    const mem = exportsObj.mem;
    const strengthFn = exportsObj.computeValleyMistStrength;
    const packFn = exportsObj.packValleyMistUniforms;
    if (
      !(mem instanceof WebAssembly.Memory) ||
      typeof strengthFn !== 'function' ||
      typeof packFn !== 'function'
    ) {
      return null;
    }
    const buf = mem.buffer;
    if (buf.byteLength < VALLEY_MIST_WASM_PAGE_BYTES) return null;

    const outF32 = new Float32Array(buf, VALLEY_MIST_WASM_OFF_OUT, VALLEY_MIST_WASM_UNIFORM_FLOATS);

    return {
      memoryBytes: buf.byteLength,
      outF32,
      computeValleyMistStrength: strengthFn as ValleyMistWasmKernel['computeValleyMistStrength'],
      packValleyMistUniforms: packFn as ValleyMistWasmKernel['packValleyMistUniforms'],
    };
  } catch {
    return null;
  }
}

let cachedKernel: ValleyMistWasmKernel | null = null;
let initAttempted = false;

/** Returns the lazily compiled shared zero-import WASM kernel, or `null` on fallback. */
export function getValleyMistWasmKernel(): ValleyMistWasmKernel | null {
  if (typeof WebAssembly === 'undefined') return null;
  if (cachedKernel !== null) return cachedKernel;
  if (initAttempted) return null;
  initAttempted = true;
  cachedKernel = createValleyMistWasmKernel();
  return cachedKernel;
}

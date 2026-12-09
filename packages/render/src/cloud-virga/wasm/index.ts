import { CLOUD_VIRGA_KERNEL_WASM_B64 } from './bytes.ts';

export const CLOUD_VIRGA_WASM_MAX_SHAFTS = 24;
export const CLOUD_VIRGA_WASM_INST_F32_STRIDE = 12;
export const CLOUD_VIRGA_WASM_OFF_OUT = 0x0000;
export const CLOUD_VIRGA_WASM_PAGE_BYTES = 65_536;

export interface CloudVirgaWasmKernel {
  readonly memoryBytes: number;
  readonly outF32: Float32Array;
  packCloudVirga(
    circM: number,
    widthM: number,
    radiusM: number,
    camAbsS: number,
    camU: number,
    minDistM: number,
    maxDistM: number,
    spawnChance: number,
    airDensity: number,
    seed: number,
    capped: number,
    bandPairs: number,
    maxOut: number,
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
      throw new Error(`cloud-virga-wasm: invalid base64 char code ${code} at index ${i}`);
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
  readonly packCloudVirga?: unknown;
}

/**
 * Synchronously instantiates an isolated zero-import 1-page WebAssembly kernel instance
 * from the embedded <= 4,096 B module, returning `null` if WebAssembly is unavailable.
 */
export function createCloudVirgaWasmKernel(): CloudVirgaWasmKernel | null {
  if (typeof WebAssembly === 'undefined') return null;
  try {
    const wasmBytes = decodeWasmBase64(CLOUD_VIRGA_KERNEL_WASM_B64);
    const mod = new WebAssembly.Module(wasmBytes);
    const instance = new WebAssembly.Instance(mod);
    const exportsObj = instance.exports as RawKernelExports;
    const mem = exportsObj.mem;
    const packFn = exportsObj.packCloudVirga;
    if (!(mem instanceof WebAssembly.Memory) || typeof packFn !== 'function') {
      return null;
    }
    const buf = mem.buffer;
    if (buf.byteLength < CLOUD_VIRGA_WASM_PAGE_BYTES) return null;

    const outF32 = new Float32Array(
      buf,
      CLOUD_VIRGA_WASM_OFF_OUT,
      CLOUD_VIRGA_WASM_MAX_SHAFTS * CLOUD_VIRGA_WASM_INST_F32_STRIDE,
    );

    return {
      memoryBytes: buf.byteLength,
      outF32,
      packCloudVirga: packFn as CloudVirgaWasmKernel['packCloudVirga'],
    };
  } catch {
    return null;
  }
}

let cachedKernel: CloudVirgaWasmKernel | null = null;
let initAttempted = false;

/** Returns the lazily compiled shared zero-import WASM kernel, or `null` on fallback. */
export function getCloudVirgaWasmKernel(): CloudVirgaWasmKernel | null {
  if (typeof WebAssembly === 'undefined') return null;
  if (cachedKernel !== null) return cachedKernel;
  if (initAttempted) return null;
  initAttempted = true;
  cachedKernel = createCloudVirgaWasmKernel();
  return cachedKernel;
}

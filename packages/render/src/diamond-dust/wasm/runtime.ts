// Zero-import synchronous WebAssembly runtime bridge for `diamond-dust/placement.ts` (#736).
// Environments that disallow synchronous Wasm compilation or lack WebAssembly fall back
// transparently to pure TypeScript reference implementations.
import { DIAMOND_DUST_KERNEL_WASM_B64 } from './bytes.ts';

export const DIAMOND_DUST_WASM_CRYSTAL_STRIDE = 8;
export const DIAMOND_DUST_WASM_MAX_CRYSTALS = 192;
export const DIAMOND_DUST_WASM_INSTANCE_FLOATS = 8;

interface DiamondDustKernelExports {
  readonly mem: WebAssembly.Memory;
  scanSyntheticVolume(): number;
  packInstances(crystalCount: number): number;
}

export interface DiamondDustWasmRuntime {
  readonly exports: DiamondDustKernelExports;
  readonly paramsF64: Float64Array;
  readonly paramsI32: Int32Array;
  readonly crystalsF64: Float64Array;
  readonly outInstancesF32: Float32Array;
  ownerScratch: object | null;
}

const B64_LUT = /* @__PURE__ */ (() => {
  const lut = new Int16Array(128).fill(-1);
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < chars.length; i++) {
    lut[chars.charCodeAt(i)] = i;
  }
  return lut;
})();

function decodeBase64(b64: string): Uint8Array<ArrayBuffer> {
  let end = b64.length;
  while (end > 0 && b64.charCodeAt(end - 1) === 61) end--;
  const out = new Uint8Array(new ArrayBuffer((end * 3) >>> 2));
  let p = 0;
  for (let i = 0; i < end; ) {
    const a = B64_LUT[b64.charCodeAt(i++) & 127] ?? -1;
    const b = B64_LUT[b64.charCodeAt(i++) & 127] ?? -1;
    const c = i < end ? (B64_LUT[b64.charCodeAt(i++) & 127] ?? -1) : -1;
    const d = i < end ? (B64_LUT[b64.charCodeAt(i++) & 127] ?? -1) : -1;
    if (a < 0 || b < 0) break;
    out[p++] = (a << 2) | (b >> 4);
    if (c >= 0) out[p++] = ((b & 15) << 4) | (c >> 2);
    if (d >= 0) out[p++] = ((c & 3) << 6) | d;
  }
  return out.subarray(0, p) as Uint8Array<ArrayBuffer>;
}

let cachedRuntime: DiamondDustWasmRuntime | null | undefined;
let forceTsFallback = false;

/** Forces pure-TypeScript fallback (for differential parity testing & benchmarking). */
export function setDiamondDustWasmFallbackForTest(fallback: boolean): void {
  forceTsFallback = fallback;
}

/** Clears cached Wasm module/instance (for `WebAssembly`-missing / throw fallback tests). */
export function resetDiamondDustWasmForTest(): void {
  cachedRuntime = undefined;
}

/** Compiles and caches the zero-import static-memory Wasm runtime, or null on restricted hosts. */
export function getDiamondDustWasmRuntime(): DiamondDustWasmRuntime | null {
  if (forceTsFallback) return null;
  if (cachedRuntime !== undefined) return cachedRuntime;
  if (
    typeof WebAssembly !== 'object' ||
    WebAssembly === null ||
    typeof WebAssembly.Module !== 'function' ||
    typeof WebAssembly.Instance !== 'function'
  ) {
    cachedRuntime = null;
    return null;
  }
  try {
    const bytes = decodeBase64(DIAMOND_DUST_KERNEL_WASM_B64);
    const mod = new WebAssembly.Module(bytes);
    if (WebAssembly.Module.imports(mod).length !== 0) {
      cachedRuntime = null;
      return null;
    }
    const inst = new WebAssembly.Instance(mod);
    const rawExports = inst.exports as unknown as Partial<DiamondDustKernelExports>;
    if (
      !(rawExports.mem instanceof WebAssembly.Memory) ||
      typeof rawExports.scanSyntheticVolume !== 'function' ||
      typeof rawExports.packInstances !== 'function'
    ) {
      cachedRuntime = null;
      return null;
    }
    const exports = rawExports as DiamondDustKernelExports;
    const buf = exports.mem.buffer;
    cachedRuntime = {
      exports,
      paramsF64: new Float64Array(buf, 608, 12),
      paramsI32: new Int32Array(buf, 704, 8),
      crystalsF64: new Float64Array(
        buf,
        1024,
        DIAMOND_DUST_WASM_MAX_CRYSTALS * DIAMOND_DUST_WASM_CRYSTAL_STRIDE,
      ),
      outInstancesF32: new Float32Array(
        buf,
        14336,
        DIAMOND_DUST_WASM_MAX_CRYSTALS * DIAMOND_DUST_WASM_INSTANCE_FLOATS,
      ),
      ownerScratch: null,
    };
    return cachedRuntime;
  } catch {
    cachedRuntime = null;
    return null;
  }
}

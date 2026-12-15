// Zero-import synchronous WASM kernel wrapper for `render/atmosphere` CPU LUT generation
// (`packages/render/src/atmosphere/lut.ts`). Falls back cleanly to pure TS when
// `WebAssembly` is unavailable or synchronous `WebAssembly.Module` compilation fails.
import { createWasmIdleController, RENDER_WASM_TIER1_IDLE_MS } from '../../wasm-idle.ts';
import { ATMOS_LUT_WIDTH, type AtmosLutTables } from '../lut.ts';
import { ATMOS_LUT_KERNEL_WASM_B64 } from './bytes.ts';

const MAX_TEXELS = 16384; // 256 * 64 RGBA f32 per table (4 WASM pages each, 12 pages total)
const TEXEL_FLOATS = 4;
const OFF_TRANS_FLOATS = 0;
const OFF_DAY_FLOATS = MAX_TEXELS * TEXEL_FLOATS;
const OFF_WARM_FLOATS = MAX_TEXELS * TEXEL_FLOATS * 2;

const B64_LUT = new Uint8Array(128).fill(255);
{
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < alphabet.length; i++) {
    B64_LUT[alphabet.charCodeAt(i)] = i;
  }
}

function decodeBase64(b64: string): Uint8Array<ArrayBuffer> {
  const len = b64.length;
  let validLen = len;
  while (validLen > 0 && b64.charCodeAt(validLen - 1) === 61) validLen--;
  const out = new Uint8Array((validLen * 3) >> 2);
  let p = 0;
  for (let i = 0; i < validLen; i += 4) {
    const c0 = b64.charCodeAt(i);
    const c1 = i + 1 < validLen ? b64.charCodeAt(i + 1) : 65;
    const c2 = i + 2 < validLen ? b64.charCodeAt(i + 2) : 65;
    const c3 = i + 3 < validLen ? b64.charCodeAt(i + 3) : 65;
    const a = c0 < 128 ? (B64_LUT[c0] ?? 255) : 255;
    const b = c1 < 128 ? (B64_LUT[c1] ?? 255) : 255;
    const c = c2 < 128 ? (B64_LUT[c2] ?? 255) : 255;
    const d = c3 < 128 ? (B64_LUT[c3] ?? 255) : 255;
    if (a === 255 || b === 255) break;
    out[p++] = (a << 2) | (b >> 4);
    if (i + 2 < validLen && c !== 255) out[p++] = ((b & 15) << 4) | (c >> 2);
    if (i + 3 < validLen && d !== 255) out[p++] = ((c & 3) << 6) | d;
  }
  return p === out.length ? out : out.slice(0, p);
}

/** Decoded bytes of the zero-import atmosphere LUT WASM kernel. */
export function getAtmosLutWasmBytes(): Uint8Array<ArrayBuffer> {
  return decodeBase64(ATMOS_LUT_KERNEL_WASM_B64);
}

interface AtmosLutWasmExports {
  mem: WebAssembly.Memory;
  buildAtmosLuts(
    width: number,
    height: number,
    verticalTau: number,
    tintR: number,
    tintG: number,
    tintB: number,
    starR: number,
    starG: number,
    starB: number,
  ): number;
}

interface AtmosLutWasmKernel {
  readonly exports: AtmosLutWasmExports;
  readonly memF32: Float32Array;
}

let cachedModule: WebAssembly.Module | null = null;
let cachedKernel: AtmosLutWasmKernel | null | undefined;

const idleCtrl = createWasmIdleController(() => {
  cachedKernel = undefined;
}, RENDER_WASM_TIER1_IDLE_MS);

/** Releases the 12-page atmosphere LUT WASM instance while keeping the compiled Module cached. */
export function disposeAtmosLutWasmInstance(): void {
  idleCtrl.dispose();
}

function initAtmosLutWasmKernel(): AtmosLutWasmKernel | null {
  try {
    if (
      typeof WebAssembly !== 'object' ||
      WebAssembly === null ||
      typeof WebAssembly.Module !== 'function' ||
      typeof WebAssembly.Instance !== 'function'
    ) {
      return null;
    }
    if (!cachedModule) {
      cachedModule = new WebAssembly.Module(getAtmosLutWasmBytes());
    }
    const inst = new WebAssembly.Instance(cachedModule);
    const exports = inst.exports as Partial<AtmosLutWasmExports>;
    if (!exports.mem || typeof exports.buildAtmosLuts !== 'function') {
      return null;
    }
    return {
      exports: exports as AtmosLutWasmExports,
      memF32: new Float32Array(exports.mem.buffer),
    };
  } catch {
    return null;
  }
}

function getAtmosLutWasmKernel(): AtmosLutWasmKernel | null {
  if (cachedKernel === undefined) {
    cachedKernel = initAtmosLutWasmKernel();
  }
  if (cachedKernel !== null) idleCtrl.touch();
  return cachedKernel;
}

/** Clears the cached synchronous WASM instance so runtime fallback can be exercised in tests. */
export function resetAtmosLutWasmCacheForTests(): void {
  idleCtrl.clear();
  cachedModule = null;
  cachedKernel = undefined;
}

function finiteNonNeg(v: number): number {
  return Number.isFinite(v) && v > 0 ? v : 0;
}

/**
 * Generates the three RGBA `Float32Array` atmosphere LUT tables via the synchronous
 * zero-import WASM kernel. Returns `null` when synchronous WASM instantiation is unavailable.
 */
export function tryBuildAtmosLutsWasm(
  width: number,
  height: number,
  verticalTau: number,
  tintRGB: readonly [number, number, number],
  starColor: readonly [number, number, number],
): AtmosLutTables | null {
  const kernel = getAtmosLutWasmKernel();
  if (!kernel) return null;
  const totalTexels = width * height;
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width <= 0 ||
    height <= 0 ||
    totalTexels > MAX_TEXELS
  ) {
    return null;
  }

  const written = kernel.exports.buildAtmosLuts(
    width,
    height,
    finiteNonNeg(verticalTau),
    finiteNonNeg(tintRGB[0]),
    finiteNonNeg(tintRGB[1]),
    finiteNonNeg(tintRGB[2]),
    finiteNonNeg(starColor[0]),
    finiteNonNeg(starColor[1]),
    finiteNonNeg(starColor[2]),
  );
  if (written !== totalTexels) return null;

  const floats = totalTexels * TEXEL_FLOATS;
  const transmittance = new Float32Array(floats);
  const dayScatter = new Float32Array(floats);
  const warmDelta = new Float32Array(floats);

  const memF32 = kernel.memF32;
  transmittance.set(memF32.subarray(OFF_TRANS_FLOATS, OFF_TRANS_FLOATS + floats));
  dayScatter.set(memF32.subarray(OFF_DAY_FLOATS, OFF_DAY_FLOATS + floats));
  warmDelta.set(memF32.subarray(OFF_WARM_FLOATS, OFF_WARM_FLOATS + floats));

  return { width, height, verticalTau, tintRGB, starColor, transmittance, dayScatter, warmDelta };
}

export { ATMOS_LUT_WIDTH };

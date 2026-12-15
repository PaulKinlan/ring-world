// Zero-import synchronous WebAssembly SIMD runtime bridge for atmosphere-hifi CPU LUT builders (#736).
// Environments blocking runtime Wasm compilation (e.g. Cloudflare Workers / CSP) or lacking Wasm SIMD
// fall back cleanly to the pure TypeScript reference implementations.
import { createWasmIdleController, RENDER_WASM_TIER1_IDLE_MS } from '../../wasm-idle.ts';
import type { HifiAtmosParams } from '../model.ts';
import { LUTS_KERNEL_WASM_B64 } from './bytes.ts';

const DESCRIPTORS_BYTE_OFFSET = 256;
const DESCRIPTORS_I32_OFFSET = DESCRIPTORS_BYTE_OFFSET >>> 2;
const V128_F32_OFFSET = 128 >>> 2;
const COL1D_START_OFFSET = 512;
const WASM_PAGE_BYTES = 65536;
const MAX_WASM_MEMORY_BYTES = 256 * WASM_PAGE_BYTES;

export interface Lut2DDescriptor {
  readonly width: number;
  readonly height: number;
  readonly data: Float32Array;
}

interface AtmosHifiLutsExports {
  readonly mem: WebAssembly.Memory;
  buildTransmittanceLut(w: number, h: number, steps: number): void;
  buildMultiScatterLut(size: number, raySteps: number): void;
  buildSkyViewLut(w: number, h: number, steps: number): void;
}

export interface AtmosHifiLutsWasmRuntime {
  readonly exports: AtmosHifiLutsExports;
  buf: ArrayBuffer;
  f64: Float64Array;
  f32: Float32Array;
  i32: Int32Array;
}

const B64_LUT = (() => {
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

let cachedModule: WebAssembly.Module | null = null;
let cachedRuntime: AtmosHifiLutsWasmRuntime | null | undefined;
let forceTsFallback = false;

const idleCtrl = createWasmIdleController(() => {
  cachedRuntime = undefined;
}, RENDER_WASM_TIER1_IDLE_MS);

/** Releases the atmosphere-hifi LUT WASM instance while keeping the compiled Module cached. */
export function disposeAtmosHifiLutsWasmInstance(): void {
  idleCtrl.dispose();
}

export function setForceAtmosHifiLutsWasmFallback(fallback: boolean): void {
  forceTsFallback = fallback;
}

export function resetAtmosHifiLutsWasmCacheForTests(): void {
  idleCtrl.clear();
  cachedModule = null;
  cachedRuntime = undefined;
}

export function hasAtmosHifiLutsWasmRuntime(): boolean {
  return getAtmosHifiLutsWasmRuntime() !== null;
}

function getAtmosHifiLutsWasmRuntime(): AtmosHifiLutsWasmRuntime | null {
  if (forceTsFallback) return null;
  if (cachedRuntime !== undefined) {
    if (cachedRuntime !== null) idleCtrl.touch();
    return cachedRuntime;
  }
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
    if (!cachedModule) {
      cachedModule = new WebAssembly.Module(decodeBase64(LUTS_KERNEL_WASM_B64));
    }
    const inst = new WebAssembly.Instance(cachedModule);
    const exp = inst.exports as unknown as AtmosHifiLutsExports;
    if (
      !exp.mem ||
      typeof exp.buildTransmittanceLut !== 'function' ||
      typeof exp.buildMultiScatterLut !== 'function' ||
      typeof exp.buildSkyViewLut !== 'function'
    ) {
      cachedRuntime = null;
      return null;
    }
    const buf = exp.mem.buffer;
    cachedRuntime = {
      exports: exp,
      buf,
      f64: new Float64Array(buf),
      f32: new Float32Array(buf),
      i32: new Int32Array(buf),
    };
    idleCtrl.touch();
    return cachedRuntime;
  } catch {
    cachedRuntime = null;
    return null;
  }
}

function ensureMemory(rt: AtmosHifiLutsWasmRuntime, neededBytes: number): boolean {
  if (
    !Number.isSafeInteger(neededBytes) ||
    neededBytes < 0 ||
    neededBytes > MAX_WASM_MEMORY_BYTES
  ) {
    return false;
  }
  const curBytes = rt.buf.byteLength;
  if (neededBytes <= curBytes) return true;
  const extraPages = Math.ceil((neededBytes - curBytes) / WASM_PAGE_BYTES);
  try {
    rt.exports.mem.grow(extraPages);
    const buf = rt.exports.mem.buffer;
    rt.buf = buf;
    rt.f64 = new Float64Array(buf);
    rt.f32 = new Float32Array(buf);
    rt.i32 = new Int32Array(buf);
    return true;
  } catch {
    return false;
  }
}

function canUseWasmParams(p: HifiAtmosParams): boolean {
  return (
    !p.isVacuum &&
    Number.isFinite(p.airThicknessM) &&
    p.airThicknessM > 0 &&
    Number.isFinite(p.rayScaleHeightM) &&
    p.rayScaleHeightM > 0 &&
    Number.isFinite(p.mieScaleHeightM) &&
    p.mieScaleHeightM > 0 &&
    Number.isFinite(p.ozoneCenterM) &&
    Number.isFinite(p.ozoneHalfWidthM) &&
    p.ozoneHalfWidthM > 0
  );
}

function packParams(rt: AtmosHifiLutsWasmRuntime, p: HifiAtmosParams): void {
  const f64 = rt.f64;
  f64[0] = p.airThicknessM;
  f64[1] = p.rayScaleHeightM;
  f64[2] = p.mieScaleHeightM;
  f64[3] = p.ozoneCenterM;
  f64[4] = p.ozoneHalfWidthM;
  f64[5] = p.mieScattering;
  f64[6] = p.mieExtinction;
  f64[7] = p.mieG;

  const f32 = rt.f32;
  const v = V128_F32_OFFSET;
  // 128: rayleighBeta
  f32[v + 0] = p.rayleighBeta[0];
  f32[v + 1] = p.rayleighBeta[1];
  f32[v + 2] = p.rayleighBeta[2];
  f32[v + 3] = 0;
  // 144: ozoneExtinction
  f32[v + 4] = p.ozoneExtinction[0];
  f32[v + 5] = p.ozoneExtinction[1];
  f32[v + 6] = p.ozoneExtinction[2];
  f32[v + 7] = 0;
  // 160: groundAlbedo
  f32[v + 8] = p.groundAlbedo[0];
  f32[v + 9] = p.groundAlbedo[1];
  f32[v + 10] = p.groundAlbedo[2];
  f32[v + 11] = 0;
  // 176: starRadiance
  f32[v + 12] = p.starRadiance[0];
  f32[v + 13] = p.starRadiance[1];
  f32[v + 14] = p.starRadiance[2];
  f32[v + 15] = 0;
  // 192: nightTintScaled
  f32[v + 16] = p.tintRGB[0] * 0.004;
  f32[v + 17] = p.tintRGB[1] * 0.0055;
  f32[v + 18] = p.tintRGB[2] * 0.008;
  f32[v + 19] = 0;
}

function isValidLut2D(lut: Lut2DDescriptor): boolean {
  return (
    Number.isInteger(lut.width) &&
    lut.width > 0 &&
    Number.isInteger(lut.height) &&
    lut.height > 0 &&
    lut.data.length >= lut.width * lut.height * 4
  );
}

function aligned16(offset: number): number {
  return (offset + 15) & ~15;
}

export function buildTransmittanceLutWasm(
  params: HifiAtmosParams,
  width: number,
  height: number,
  steps: number,
): Float32Array | null {
  if (
    !Number.isInteger(width) ||
    width <= 0 ||
    !Number.isInteger(height) ||
    height <= 0 ||
    !Number.isInteger(steps) ||
    steps <= 0 ||
    !canUseWasmParams(params)
  ) {
    return null;
  }
  const rt = getAtmosHifiLutsWasmRuntime();
  if (rt === null) return null;
  const outPtr = 1024;
  const outFloats = width * height * 4;
  if (!ensureMemory(rt, outPtr + outFloats * 4)) return null;
  packParams(rt, params);
  rt.i32[DESCRIPTORS_I32_OFFSET + 6] = outPtr;
  rt.exports.buildTransmittanceLut(width, height, steps);
  const out = new Float32Array(outFloats);
  out.set(new Float32Array(rt.buf, outPtr, outFloats));
  return out;
}

export function buildMultiScatterLutWasm(
  params: HifiAtmosParams,
  transLut: Lut2DDescriptor,
  size: number,
  raySteps: number,
): Float32Array | null {
  if (
    !Number.isInteger(size) ||
    size <= 0 ||
    !Number.isInteger(raySteps) ||
    raySteps <= 0 ||
    !canUseWasmParams(params) ||
    !isValidLut2D(transLut)
  ) {
    return null;
  }
  const rt = getAtmosHifiLutsWasmRuntime();
  if (rt === null) return null;
  const trans1DPtr = COL1D_START_OFFSET;
  const transPtr = aligned16(trans1DPtr + transLut.height * 16);
  const transFloats = transLut.width * transLut.height * 4;
  const outPtr = transPtr + transFloats * 4;
  const outFloats = size * size * 4;
  if (!ensureMemory(rt, outPtr + outFloats * 4)) return null;
  new Float32Array(rt.buf, transPtr, transFloats).set(transLut.data.subarray(0, transFloats));
  packParams(rt, params);
  const d = rt.i32;
  d[DESCRIPTORS_I32_OFFSET + 0] = transPtr;
  d[DESCRIPTORS_I32_OFFSET + 1] = transLut.width;
  d[DESCRIPTORS_I32_OFFSET + 2] = transLut.height;
  d[DESCRIPTORS_I32_OFFSET + 6] = outPtr;
  d[DESCRIPTORS_I32_OFFSET + 7] = trans1DPtr;
  rt.exports.buildMultiScatterLut(size, raySteps);
  const out = new Float32Array(outFloats);
  out.set(new Float32Array(rt.buf, outPtr, outFloats));
  return out;
}

export function buildSkyViewLutWasm(
  params: HifiAtmosParams,
  transLut: Lut2DDescriptor,
  msLut: Lut2DDescriptor,
  camHMetres: number,
  sunDir: readonly [number, number, number],
  sunVis: number,
  width: number,
  height: number,
  steps: number,
): Float32Array | null {
  if (
    !Number.isInteger(width) ||
    width <= 0 ||
    !Number.isInteger(height) ||
    height <= 0 ||
    !Number.isInteger(steps) ||
    steps <= 0 ||
    !Number.isFinite(camHMetres) ||
    !Number.isFinite(sunDir[0]) ||
    !Number.isFinite(sunDir[1]) ||
    !Number.isFinite(sunDir[2]) ||
    !Number.isFinite(sunVis) ||
    !canUseWasmParams(params) ||
    !isValidLut2D(transLut) ||
    !isValidLut2D(msLut)
  ) {
    return null;
  }
  const rt = getAtmosHifiLutsWasmRuntime();
  if (rt === null) return null;
  const trans1DPtr = COL1D_START_OFFSET;
  const ms1DPtr = trans1DPtr + transLut.height * 16;
  const transPtr = aligned16(ms1DPtr + msLut.height * 16);
  const transFloats = transLut.width * transLut.height * 4;
  const msPtr = transPtr + transFloats * 4;
  const msFloats = msLut.width * msLut.height * 4;
  const outPtr = msPtr + msFloats * 4;
  const outFloats = width * height * 4;
  if (!ensureMemory(rt, outPtr + outFloats * 4)) return null;
  new Float32Array(rt.buf, transPtr, transFloats).set(transLut.data.subarray(0, transFloats));
  new Float32Array(rt.buf, msPtr, msFloats).set(msLut.data.subarray(0, msFloats));
  packParams(rt, params);
  const f64 = rt.f64;
  f64[8] = sunDir[0];
  f64[9] = sunDir[1];
  f64[10] = sunDir[2];
  f64[11] = camHMetres;
  f64[12] = sunVis;
  const d = rt.i32;
  d[DESCRIPTORS_I32_OFFSET + 0] = transPtr;
  d[DESCRIPTORS_I32_OFFSET + 1] = transLut.width;
  d[DESCRIPTORS_I32_OFFSET + 2] = transLut.height;
  d[DESCRIPTORS_I32_OFFSET + 3] = msPtr;
  d[DESCRIPTORS_I32_OFFSET + 4] = msLut.width;
  d[DESCRIPTORS_I32_OFFSET + 5] = msLut.height;
  d[DESCRIPTORS_I32_OFFSET + 6] = outPtr;
  d[DESCRIPTORS_I32_OFFSET + 7] = trans1DPtr;
  d[DESCRIPTORS_I32_OFFSET + 8] = ms1DPtr;
  rt.exports.buildSkyViewLut(width, height, steps);
  const out = new Float32Array(outFloats);
  out.set(new Float32Array(rt.buf, outPtr, outFloats));
  return out;
}

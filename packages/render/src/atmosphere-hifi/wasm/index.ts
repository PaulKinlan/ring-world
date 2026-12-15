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
const TRANS_COS_MIN = -0.15;
const INV_FOUR_PI = 1 / (4 * Math.PI);
const INV_PI = 1 / Math.PI;
const TWO_PI = Math.PI * 2;
const HALF_PI = Math.PI * 0.5;

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : Math.min(v, hi);
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function lutSlabDistanceM(hMetres: number, cosZ: number, airThicknessM: number): number {
  const h = clamp(hMetres, 0, airThicknessM);
  const horizonCapM = 450_000;
  if (cosZ >= 0) {
    const dh = Math.max(0, airThicknessM - h);
    if (cosZ * horizonCapM > dh) return dh / cosZ;
    return horizonCapM;
  }
  const negCos = -cosZ;
  if (negCos * horizonCapM > h) return h / negCos;
  return horizonCapM;
}

function transCosToUInline(cosZ: number): number {
  const c = clamp(cosZ, TRANS_COS_MIN, 1);
  if (c >= 0) return 0.5 + 0.5 * Math.sqrt(c);
  return 0.5 - 0.5 * Math.sqrt(-c / -TRANS_COS_MIN);
}

export interface Lut2DDescriptor {
  readonly width: number;
  readonly height: number;
  readonly data: Float32Array;
}

interface AtmosHifiLutsExports {
  readonly mem: WebAssembly.Memory;
  buildTransmittanceLut(w: number, h: number, steps: number): void;
  buildMultiScatterLut(size: number, raySteps: number, firstActive: number, firstPos: number): void;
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
  f64[13] = 1 / p.airThicknessM;
  const g2 = p.mieG * p.mieG;
  f64[14] = (1 - g2) / (2 + g2);
  f64[28] = -1 / p.rayScaleHeightM;
  f64[29] = -1 / p.mieScaleHeightM;
  f64[30] = 1 / p.ozoneHalfWidthM;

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
  // 208: [invRayH, invMieH, ozC, invOzW]
  f32[v + 20] = -1 / p.rayScaleHeightM;
  f32[v + 21] = -1 / p.mieScaleHeightM;
  f32[v + 22] = p.ozoneCenterM;
  f32[v + 23] = 1 / p.ozoneHalfWidthM;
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
  const transPtr = COL1D_START_OFFSET;
  const transFloats = transLut.width * transLut.height * 4;
  const outPtr = transPtr + transFloats * 4;
  const outFloats = size * size * 4;
  const scratchPtr = aligned16(outPtr + outFloats * 4);
  const scratchBytes = (transLut.height + 2) * size * 16 + size * 16;
  if (!ensureMemory(rt, scratchPtr + scratchBytes)) return null;
  new Float32Array(rt.buf, transPtr, transFloats).set(transLut.data.subarray(0, transFloats));
  packParams(rt, params);

  const sunVisBaseF32 = (scratchPtr + (transLut.height + 2) * size * 16) >>> 2;
  const gScaleBaseF32 = sunVisBaseF32 + size;
  const transUBaseF64 = (scratchPtr + (transLut.height + 2) * size * 16 + size * 8) >>> 3;
  const f32 = rt.f32;
  const f64 = rt.f64;
  let firstActive = size;
  let firstPos = size;
  for (let i = 0; i < size; i++) {
    const u = size > 1 ? i / (size - 1) : 0;
    const sunCos = u * 2 - 1;
    const sunHVis = smoothstep(-0.12, 0.06, sunCos);
    if (firstActive === size && sunHVis > 0) firstActive = i;
    if (firstPos === size && sunCos >= 0) firstPos = i;
    f32[sunVisBaseF32 + i] = INV_FOUR_PI * sunHVis;
    f32[gScaleBaseF32 + i] = INV_PI * Math.max(0, sunCos) * sunHVis;
    f64[transUBaseF64 + i] = transCosToUInline(sunCos);
  }

  const d = rt.i32;
  d[DESCRIPTORS_I32_OFFSET + 0] = transPtr;
  d[DESCRIPTORS_I32_OFFSET + 1] = transLut.width;
  d[DESCRIPTORS_I32_OFFSET + 2] = transLut.height;
  d[DESCRIPTORS_I32_OFFSET + 6] = outPtr;
  d[DESCRIPTORS_I32_OFFSET + 7] = scratchPtr;
  rt.exports.buildMultiScatterLut(size, raySteps, firstActive, firstPos);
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
  const azPtr = aligned16(ms1DPtr + msLut.height * 16);
  const rowPtr = aligned16(azPtr + width * 16);
  const transPtr = aligned16(rowPtr + height * 24);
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
  f64[12] = smoothstep(-0.12, 0.06, sunDir[2]) * clamp(sunVis, 0, 1);
  f64[15] = transCosToUInline(sunDir[2]);
  const azBaseF64 = azPtr >>> 3;
  for (let i = 0; i < width; i++) {
    const az = width > 1 ? (i / (width - 1)) * TWO_PI : 0;
    f64[azBaseF64 + i * 2] = Math.cos(az);
    f64[azBaseF64 + i * 2 + 1] = Math.sin(az);
  }
  const rowBaseF64 = rowPtr >>> 3;
  for (let j = 0; j < height; j++) {
    const v = height > 1 ? j / (height - 1) : 0.5;
    const dv = v - 0.5;
    const t = 2 * Math.abs(dv);
    const el = (dv < 0 ? -1 : 1) * HALF_PI * t * t;
    const dz = Math.sin(el);
    f64[rowBaseF64 + j * 3] = Math.cos(el);
    f64[rowBaseF64 + j * 3 + 1] = dz;
    f64[rowBaseF64 + j * 3 + 2] = lutSlabDistanceM(camHMetres, dz, params.airThicknessM);
  }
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
  d[DESCRIPTORS_I32_OFFSET + 9] = azPtr;
  d[DESCRIPTORS_I32_OFFSET + 10] = rowPtr;
  rt.exports.buildSkyViewLut(width, height, steps);
  const out = new Float32Array(outFloats);
  out.set(new Float32Array(rt.buf, outPtr, outFloats));
  return out;
}

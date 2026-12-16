// Lazy synchronous WebAssembly runtime for `glacial-icecap-v1` (Refs #736, #2219).
// `glacial-icecap-kernel.wasm` is strictly <= 4,096 bytes with zero imports and a static
// 2-page (128 KiB) memory so synchronous `new WebAssembly.Module` works on main threads,
// Web Workers, and Node without async setup, with transparent fallback to pure TS.
import { floorMod, TILE_BASE_M, TILE_HEIGHT_SAMPLES, TILE_MATERIAL_SAMPLES } from '@arcward/core';
import { clamp, dcos, dsin } from '@arcward/detmath';
import { LOCAL_CELL0_M, type RingContext, SEA_LEVEL_M } from '../../context/ring-context.ts';
import { createWasmIdleController } from '../../context/wasm-idle.ts';
import { GLACIAL_ICECAP_KERNEL_WASM_B64 } from './bytes.ts';

export const GLACIAL_ICECAP_WASM_MAX_BYTES = 4096;
export const GLACIAL_ICECAP_WASM_MAX_PAGES = 2;

const TWO_PI = 2 * Math.PI;
const INV_LOCAL_CELL0 = 1 / LOCAL_CELL0_M;
const GRADIENTS = 256;
const MAX_OCT = 16;
const MAX_WRAP_PERIOD = 0x8000_0000;
const MAX_SAFE_COORD = 1e12;
const MAX_I32_COORD = 1e9;

// Linear memory byte offsets (matching glacial-icecap-kernel.wat).
const OFF_GX = 0;
const OFF_GY = 2048;
const OFF_H0_BUILDER = 4096;
const OFF_H0_LOCAL_FBM = 4160;
const OFF_H0_NUNATAK = 4224;
const OFF_OUT_MINMAX = 4240;
const OFF_COL_SNORM = 4288;
const OFF_COL_MACRO_X = 4832;
const OFF_COL_LX = 5376;
const OFF_COL_NX = 5920;
const OFF_ROW_OUTLET_WARP = 6464;
const OFF_OUT_HEIGHTS = 13568;
const OFF_OUT_MAT = 121472;

const HEIGHT_COUNT = TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES; // 4489
const MAT_COUNT = TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES; // 4225

// xxHash32 two-lane constants matching packages/noise/src/hash.ts & fractal.ts.
const P2 = 0x85eb_ca77;
const P3 = 0xc2b2_ae3d;
const P4 = 0x27d4_eb2f;
const P5 = 0x1656_67b1;
const OCTAVE_TAG = 0x6f63_7476;

const B64_LUT = new Int16Array(128).fill(-1);
{
  const alpha = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < alpha.length; i++) {
    B64_LUT[alpha.charCodeAt(i)] = i;
  }
}

export function decodeGlacialIcecapWasmBase64(b64: string): Uint8Array<ArrayBuffer> {
  let cleanLen = b64.length;
  while (cleanLen > 0 && b64.charCodeAt(cleanLen - 1) === 61) cleanLen--;
  if (cleanLen === 0 || (cleanLen & 3) === 1) {
    return new Uint8Array(new ArrayBuffer(0));
  }
  const outLen = (cleanLen * 3) >> 2;
  const out = new Uint8Array(new ArrayBuffer(outLen));
  let p = 0;
  for (let i = 0; i < cleanLen; i += 4) {
    const c0 = b64.charCodeAt(i);
    const c1 = b64.charCodeAt(i + 1);
    const a = c0 < 128 ? (B64_LUT[c0] ?? -1) : -1;
    const b = c1 < 128 ? (B64_LUT[c1] ?? -1) : -1;
    const c2 = i + 2 < cleanLen ? b64.charCodeAt(i + 2) : 65;
    const c3 = i + 3 < cleanLen ? b64.charCodeAt(i + 3) : 65;
    const c = i + 2 < cleanLen ? (c2 < 128 ? (B64_LUT[c2] ?? -1) : -1) : 0;
    const d = i + 3 < cleanLen ? (c3 < 128 ? (B64_LUT[c3] ?? -1) : -1) : 0;
    if (a < 0 || b < 0 || c < 0 || d < 0) return new Uint8Array(new ArrayBuffer(0));
    out[p++] = (a << 2) | (b >> 4);
    if (i + 2 < cleanLen) out[p++] = ((b & 15) << 4) | (c >> 2);
    if (i + 3 < cleanLen) out[p++] = ((c & 3) << 6) | d;
  }
  return out;
}

function hashSeed(seed32: number): number {
  return (seed32 + P5 + 8) | 0;
}

function hashLane(h: number, v: number): number {
  const t = (h + Math.imul(v, P3)) | 0;
  return Math.imul((t << 17) | (t >>> 15), P4);
}

function hashY(h: number, y: number): number {
  let x = (h + Math.imul(y, P3)) | 0;
  x = Math.imul((x << 17) | (x >>> 15), P4);
  x ^= x >>> 15;
  x = Math.imul(x, P2);
  x ^= x >>> 13;
  x = Math.imul(x, P3);
  x ^= x >>> 16;
  return x >>> 0;
}

function octaveStartH0(seed32: number, octIdx: number): number {
  const octSeed = hashY(hashLane(hashSeed(seed32), octIdx), OCTAVE_TAG) | 0;
  return hashSeed(octSeed);
}

interface GlacialIcecapWasmExports {
  readonly mem: WebAssembly.Memory;
  evalGlacialIcecapTile(
    step: number,
    baseUM: number,
    invHalfWidthM: number,
    amp: number,
    outlets: number,
    nunatakPeriodS: number,
    nunatakScaleU: number,
    bayFloorH: number,
    builderFirstPeriodX: number,
    builderOct: number,
    builderGain: number,
    localFirstPeriodX: number,
    localOct: number,
    localGain: number,
    seaLevelM: number,
    idWater: number,
    idRock: number,
    idSand: number,
    idSnow: number,
  ): void;
}

export interface GlacialIcecapWasmRuntime {
  readonly exports: GlacialIcecapWasmExports;
  readonly colSNorm: Float64Array;
  readonly colMacroX: Float64Array;
  readonly colLx: Float64Array;
  readonly colNx: Float64Array;
  readonly rowOutletWarp: Float64Array;
  readonly outHeightsView: Float32Array;
  readonly outMatView: Uint8Array;
  readonly outMinMaxView: Float64Array;
  readonly h0Builder: Int32Array;
  readonly h0LocalFbm: Int32Array;
  readonly h0Nunatak: Int32Array;
  builderSeed: number | null;
  builderOct: number;
  localFbmSeed: number | null;
  localOct: number;
  nunatakSeed: number | null;
}

export interface GlacialIcecapTileWasmResult {
  readonly heights: Float32Array;
  readonly material: Uint8Array;
  readonly minH: number;
  readonly maxH: number;
}

let cachedBytes: Uint8Array<ArrayBuffer> | null = null;
let cachedModule: WebAssembly.Module | null = null;
let cachedRuntime: GlacialIcecapWasmRuntime | null = null;
let disabledForTest = false;
const idleController = createWasmIdleController(() => {
  cachedRuntime = null;
});

/** Releases the 2-page glacial-icecap WASM instance while keeping the compiled Module cached. */
export function disposeGlacialIcecapWasm(): void {
  idleController.dispose();
}

/** Returns resident WASM linear memory bytes when instantiated, or `0` when idle/disposed. */
export function getGlacialIcecapWasmMemoryBytesForTest(): number {
  return cachedRuntime?.exports.mem.buffer.byteLength ?? 0;
}

export function setGlacialIcecapWasmDisabledForTest(disabled: boolean): void {
  disabledForTest = disabled;
}

export function resetGlacialIcecapWasmForTest(): void {
  idleController.clear();
  cachedBytes = null;
  cachedModule = null;
  cachedRuntime = null;
}

export function getGlacialIcecapWasmBytes(): Uint8Array<ArrayBuffer> {
  if (cachedBytes === null) {
    cachedBytes = decodeGlacialIcecapWasmBase64(GLACIAL_ICECAP_KERNEL_WASM_B64);
  }
  return cachedBytes;
}

export function getGlacialIcecapWasmModule(): WebAssembly.Module | null {
  if (
    disabledForTest ||
    typeof WebAssembly === 'undefined' ||
    typeof WebAssembly.Module !== 'function'
  ) {
    return null;
  }
  if (cachedModule === null) {
    try {
      const bytes = getGlacialIcecapWasmBytes();
      if (bytes.byteLength === 0 || bytes.byteLength > GLACIAL_ICECAP_WASM_MAX_BYTES) {
        return null;
      }
      const mod = new WebAssembly.Module(bytes);
      if (WebAssembly.Module.imports(mod).length !== 0) {
        return null;
      }
      cachedModule = mod;
    } catch {
      return null;
    }
  }
  return cachedModule;
}

function getOrCreateRuntime(): GlacialIcecapWasmRuntime | null {
  if (disabledForTest) return null;
  if (cachedRuntime !== null) return cachedRuntime;
  const mod = getGlacialIcecapWasmModule();
  if (!mod) return null;
  try {
    const inst = new WebAssembly.Instance(mod);
    const exports = inst.exports as unknown as GlacialIcecapWasmExports;
    if (!exports.mem || typeof exports.evalGlacialIcecapTile !== 'function') {
      return null;
    }
    const buf = exports.mem.buffer;
    if (buf.byteLength > GLACIAL_ICECAP_WASM_MAX_PAGES * 65_536) {
      return null;
    }

    const gx = new Float64Array(buf, OFF_GX, GRADIENTS);
    const gy = new Float64Array(buf, OFF_GY, GRADIENTS);
    for (let i = 0; i < GRADIENTS; i++) {
      const a = (i * 2 * Math.PI) / GRADIENTS;
      gx[i] = dcos(a) * Math.SQRT2;
      gy[i] = dsin(a) * Math.SQRT2;
    }

    cachedRuntime = {
      exports,
      colSNorm: new Float64Array(buf, OFF_COL_SNORM, TILE_HEIGHT_SAMPLES),
      colMacroX: new Float64Array(buf, OFF_COL_MACRO_X, TILE_HEIGHT_SAMPLES),
      colLx: new Float64Array(buf, OFF_COL_LX, TILE_HEIGHT_SAMPLES),
      colNx: new Float64Array(buf, OFF_COL_NX, TILE_HEIGHT_SAMPLES),
      rowOutletWarp: new Float64Array(buf, OFF_ROW_OUTLET_WARP, TILE_HEIGHT_SAMPLES),
      outHeightsView: new Float32Array(buf, OFF_OUT_HEIGHTS, HEIGHT_COUNT),
      outMatView: new Uint8Array(buf, OFF_OUT_MAT, MAT_COUNT),
      outMinMaxView: new Float64Array(buf, OFF_OUT_MINMAX, 2),
      h0Builder: new Int32Array(buf, OFF_H0_BUILDER, MAX_OCT),
      h0LocalFbm: new Int32Array(buf, OFF_H0_LOCAL_FBM, MAX_OCT),
      h0Nunatak: new Int32Array(buf, OFF_H0_NUNATAK, 4),
      builderSeed: null,
      builderOct: -1,
      localFbmSeed: null,
      localOct: -1,
      nunatakSeed: null,
    };
    return cachedRuntime;
  } catch {
    return null;
  }
}

export function getGlacialIcecapTileRuntime(
  ctx: RingContext,
  safeOct: number,
): GlacialIcecapWasmRuntime | null {
  const rt = getOrCreateRuntime();
  if (!rt) return null;
  const bOct = ctx.builderOctaves.octaves;
  if (!Number.isInteger(bOct) || bOct < 1 || bOct > MAX_OCT) return null;
  if (!Number.isInteger(safeOct) || safeOct < 0 || safeOct > MAX_OCT) return null;

  const bSeed = ctx.builderSeed | 0;
  if (rt.builderSeed !== bSeed || rt.builderOct !== bOct) {
    for (let i = 0; i < bOct; i++) rt.h0Builder[i] = octaveStartH0(bSeed, i);
    rt.builderSeed = bSeed;
    rt.builderOct = bOct;
  }

  const localFbmSeed = ctx.fbmSeed | 0;
  if (rt.localFbmSeed !== localFbmSeed || rt.localOct !== safeOct) {
    for (let i = 0; i < safeOct; i++) rt.h0LocalFbm[i] = octaveStartH0(localFbmSeed, i);
    rt.localFbmSeed = localFbmSeed;
    rt.localOct = safeOct;
  }

  const nunatakSeed = ctx.ridgedSeed | 0;
  if (rt.nunatakSeed !== nunatakSeed) {
    rt.h0Nunatak[0] = octaveStartH0(nunatakSeed, 0);
    rt.nunatakSeed = nunatakSeed;
  }

  idleController.touch();
  return rt;
}

export function evalGlacialIcecapTileWasm(
  ctx: RingContext,
  step: number,
  wrappedTs: number,
  tu: number,
  safeOct: number,
  amp: number,
  outlets: number,
  nunatakPeriodS: number,
): GlacialIcecapTileWasmResult | null {
  const c = ctx.spec.circumferenceM;
  const bOct = ctx.builderOctaves;
  const lOct = ctx.localOctaves;
  if (
    !Number.isFinite(step) ||
    step <= 0 ||
    !Number.isFinite(wrappedTs) ||
    !Number.isFinite(tu) ||
    !Number.isFinite(c) ||
    c <= 0 ||
    c > MAX_SAFE_COORD ||
    !Number.isFinite(ctx.invHalfWidthM) ||
    !Number.isFinite(amp) ||
    !Number.isFinite(outlets) ||
    !Number.isInteger(nunatakPeriodS) ||
    nunatakPeriodS < 1 ||
    nunatakPeriodS > MAX_WRAP_PERIOD ||
    !Number.isFinite(ctx.builderBandPhase) ||
    !Number.isFinite(ctx.builderPeriodS) ||
    !Number.isInteger(bOct.octaves) ||
    bOct.octaves < 1 ||
    bOct.octaves > MAX_OCT ||
    bOct.lacunarity !== 2 ||
    bOct.firstPeriodY !== 0 ||
    !Number.isInteger(bOct.firstPeriodX) ||
    bOct.firstPeriodX < 0 ||
    bOct.firstPeriodX * (1 << (bOct.octaves - 1)) > MAX_WRAP_PERIOD ||
    !Number.isFinite(bOct.gain) ||
    bOct.gain <= 0 ||
    !Number.isInteger(safeOct) ||
    safeOct < 0 ||
    safeOct > MAX_OCT ||
    lOct.lacunarity !== 2 ||
    lOct.firstPeriodY !== 0 ||
    !Number.isInteger(lOct.firstPeriodX) ||
    lOct.firstPeriodX < 0 ||
    (safeOct > 0 && lOct.firstPeriodX * (1 << (safeOct - 1)) > MAX_WRAP_PERIOD) ||
    !Number.isFinite(lOct.gain) ||
    lOct.gain <= 0
  ) {
    return null;
  }

  const baseSM = wrappedTs * step * TILE_BASE_M;
  const baseUM = tu * step * TILE_BASE_M;
  if (
    !Number.isFinite(baseSM) ||
    !Number.isFinite(baseUM) ||
    Math.abs(baseUM) > MAX_SAFE_COORD ||
    Math.abs(baseSM) > MAX_SAFE_COORD
  ) {
    return null;
  }

  const invC = 1 / c;
  const nunatakScaleU = nunatakPeriodS * invC;
  const maxAbsUM = Math.abs(baseUM) + TILE_HEIGHT_SAMPLES * step;
  if (!Number.isFinite(nunatakScaleU) || maxAbsUM * nunatakScaleU > MAX_I32_COORD) {
    return null;
  }

  const rt = getGlacialIcecapTileRuntime(ctx, safeOct);
  if (!rt) return null;

  const { colSNorm, colMacroX, colLx, colNx, rowOutletWarp } = rt;
  for (let col = 0; col < TILE_HEIGHT_SAMPLES; col++) {
    const sWrapM = floorMod(baseSM + (col - 1) * step, c);
    const sNorm = sWrapM * invC;
    colSNorm[col] = sNorm;
    colMacroX[col] = sNorm * ctx.builderPeriodS;
    colLx[col] = sWrapM * INV_LOCAL_CELL0;
    colNx[col] = sNorm * nunatakPeriodS;
  }
  const bandPhase = ctx.builderBandPhase;
  const invHalfW = ctx.invHalfWidthM;
  for (let row = 0; row < TILE_HEIGHT_SAMPLES; row++) {
    const uM = baseUM + (row - 1) * step;
    const uNorm = clamp(uM * invHalfW, -1, 1);
    rowOutletWarp[row] = 0.24 * dsin(uNorm * TWO_PI * 1.5 + bandPhase);
  }

  const ids = ctx.materialIds;
  rt.exports.evalGlacialIcecapTile(
    step,
    baseUM,
    invHalfW,
    amp,
    outlets,
    nunatakPeriodS,
    nunatakScaleU,
    -0.26 * amp,
    bOct.firstPeriodX,
    bOct.octaves,
    bOct.gain,
    lOct.firstPeriodX,
    safeOct,
    lOct.gain,
    SEA_LEVEL_M,
    ids.water,
    ids.rock,
    ids.sand,
    ids.snow,
  );
  idleController.touch();

  const heights = new Float32Array(HEIGHT_COUNT);
  heights.set(rt.outHeightsView);
  const material = new Uint8Array(MAT_COUNT);
  material.set(rt.outMatView);

  return {
    heights,
    material,
    minH: rt.outMinMaxView[0] ?? 0,
    maxH: rt.outMinMaxView[1] ?? 0,
  };
}

// Lazy synchronous WebAssembly runtime for `salt-flats-v1` (Refs #736, #2219).
// `salt-flats-kernel.wasm` is strictly <= 4,096 bytes with zero imports and a static
// 2-page (128 KiB) memory so synchronous `new WebAssembly.Module` works on main threads,
// Web Workers, and Node without async setup, with transparent fallback to pure TS.
import { floorMod, TILE_HEIGHT_SAMPLES, TILE_MATERIAL_SAMPLES } from '@arcward/core';
import { dcos, dsin } from '@arcward/detmath';
import type { RingContext } from '../../context/ring-context.ts';
import { createWasmIdleController } from '../../context/wasm-idle.ts';
import { SALT_FLATS_KERNEL_WASM_B64 } from './bytes.ts';

export const SALT_FLATS_WASM_MAX_PAGES = 2;

const TWO_PI = 2 * Math.PI;
const INV_LOCAL_CELL0 = 1 / 4096;
const GRADIENTS = 256;
const MAX_OCT = 16;
const MAX_WRAP_PERIOD = 0x8000_0000;
const MAX_SAFE_COORD = 1e14;
const MAX_SAFE_BAND_PHASE = 5_900_000;

// Linear memory byte offsets (matching salt-flats-kernel.wat).
const OFF_GX = 0;
const OFF_GY = 2048;
const OFF_H0_BUILDER = 4096;
const OFF_H0_FBM = 4160;
const OFF_H0_RIDGE = 4224;
const OFF_OUT_MINMAX = 4288;
const OFF_COL_MACRO_X = 4352;
const OFF_COL_LX = 4896;
const OFF_COL_RX = 5440;
const OFF_COL_BPHASE = 5984;
const OFF_COL_BHALFSIN = 6528;
const OFF_OUT_HEIGHTS = 11968;
const OFF_OUT_MAT = 119872;

const HEIGHT_COUNT = TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES; // 4489
const MAT_COUNT = TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES; // 4225

// xxHash32 two-lane constants matching packages/noise/src/hash.ts & fractal.ts.
const P2 = 0x85eb_ca77;
const P3 = 0xc2b2_ae3d;
const P4 = 0x27d4_eb2f;
const P5 = 0x1656_67b1;
const OCTAVE_TAG = 0x6f63_7476;

const B64_LUT = new Int8Array(128).fill(-1);
{
  const alpha = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < alpha.length; i++) {
    B64_LUT[alpha.charCodeAt(i)] = i;
  }
}

export function decodeSaltFlatsWasmBase64(b64: string): Uint8Array<ArrayBuffer> {
  const n = b64.length;
  let pad = 0;
  if (n > 0 && b64.charCodeAt(n - 1) === 61) pad++;
  if (n > 1 && b64.charCodeAt(n - 2) === 61) pad++;
  const outLen = ((n * 3) >> 2) - pad;
  const out = new Uint8Array(new ArrayBuffer(outLen));
  let p = 0;
  for (let i = 0; i < n; i += 4) {
    const c0 = Math.max(B64_LUT[b64.charCodeAt(i)] ?? -1, 0);
    const c1 = Math.max(B64_LUT[b64.charCodeAt(i + 1)] ?? -1, 0);
    const c2 = Math.max(B64_LUT[b64.charCodeAt(i + 2)] ?? -1, 0);
    const c3 = Math.max(B64_LUT[b64.charCodeAt(i + 3)] ?? -1, 0);
    const trip = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3;
    if (p < outLen) out[p++] = (trip >> 16) & 0xff;
    if (p < outLen) out[p++] = (trip >> 8) & 0xff;
    if (p < outLen) out[p++] = trip & 0xff;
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

interface SaltFlatsWasmExports {
  mem: WebAssembly.Memory;
  evalSaltFlatsTile(
    step: number,
    baseUM: number,
    invHalfWidthM: number,
    amp: number,
    ridgeScaleU: number,
    ridgePeriod: number,
    builderPeriodS: number,
    builderOct: number,
    builderGain: number,
    localPeriodS: number,
    localOct: number,
    localGain: number,
    idWater: number,
    idSand: number,
    idRock: number,
    idSnow: number,
  ): void;
}

export interface SaltFlatsWasmRuntime {
  readonly exports: SaltFlatsWasmExports;
  readonly colMacroX: Float64Array;
  readonly colLx: Float64Array;
  readonly colRx: Float64Array;
  readonly colBrinePhase: Float64Array;
  readonly colBrineHalfSin: Float64Array;
  readonly outHeightsView: Float32Array;
  readonly outMatView: Uint8Array;
  readonly outMinMaxView: Float64Array;
  readonly h0BuilderView: Int32Array;
  readonly h0FbmView: Int32Array;
  readonly h0RidgeView: Int32Array;
  cachedBuilderSeed: number;
  cachedBuilderOct: number;
  cachedFbmSeed: number;
  cachedLocalOct: number;
  cachedRidgedSeed: number;
}

export interface SaltFlatsWasmTileOut {
  readonly heights: Float32Array<ArrayBuffer>;
  readonly material: Uint8Array<ArrayBuffer>;
  readonly minH: number;
  readonly maxH: number;
}

let cachedBytes: Uint8Array<ArrayBuffer> | null = null;
let cachedModule: WebAssembly.Module | null = null;
let moduleLoadAttempted = false;
let cachedRuntime: SaltFlatsWasmRuntime | null = null;
let runtimeLoadAttempted = false;
let testDisabled = false;

const idleController = createWasmIdleController(() => {
  cachedRuntime = null;
  runtimeLoadAttempted = false;
});

export function disposeSaltFlatsWasmInstance(): void {
  idleController.dispose();
}

export function getSaltFlatsWasmMemoryBytesForTest(): number {
  return cachedRuntime ? cachedRuntime.exports.mem.buffer.byteLength : 0;
}

export function getSaltFlatsWasmBytes(): Uint8Array<ArrayBuffer> {
  if (!cachedBytes) {
    cachedBytes = decodeSaltFlatsWasmBase64(SALT_FLATS_KERNEL_WASM_B64);
  }
  return cachedBytes;
}

export function getSaltFlatsWasmModule(): WebAssembly.Module | null {
  if (testDisabled || typeof WebAssembly === 'undefined') return null;
  if (cachedModule) return cachedModule;
  if (moduleLoadAttempted) return null;
  moduleLoadAttempted = true;
  try {
    const bytes = getSaltFlatsWasmBytes();
    const mod = new WebAssembly.Module(bytes);
    if (WebAssembly.Module.imports(mod).length !== 0) return null;
    cachedModule = mod;
    return cachedModule;
  } catch {
    return null;
  }
}

export function setSaltFlatsWasmDisabledForTest(disabled: boolean): void {
  testDisabled = disabled;
}

export function resetSaltFlatsWasmForTest(): void {
  idleController.clear();
  cachedBytes = null;
  cachedModule = null;
  moduleLoadAttempted = false;
  cachedRuntime = null;
  runtimeLoadAttempted = false;
}

function initRuntime(): SaltFlatsWasmRuntime | null {
  if (testDisabled || typeof WebAssembly === 'undefined') return null;
  if (cachedRuntime) {
    idleController.touch();
    return cachedRuntime;
  }
  if (runtimeLoadAttempted) return null;
  runtimeLoadAttempted = true;
  const mod = getSaltFlatsWasmModule();
  if (!mod) return null;

  try {
    const instance = new WebAssembly.Instance(mod);
    const exports = instance.exports as unknown as SaltFlatsWasmExports;
    const buf = exports.mem.buffer;
    if (buf.byteLength > SALT_FLATS_WASM_MAX_PAGES * 65_536) return null;

    const gx = new Float64Array(buf, OFF_GX, GRADIENTS);
    const gy = new Float64Array(buf, OFF_GY, GRADIENTS);
    for (let i = 0; i < GRADIENTS; i++) {
      const theta = (i * TWO_PI) / GRADIENTS;
      gx[i] = Math.SQRT2 * dcos(theta);
      gy[i] = Math.SQRT2 * dsin(theta);
    }

    cachedRuntime = {
      exports,
      colMacroX: new Float64Array(buf, OFF_COL_MACRO_X, TILE_HEIGHT_SAMPLES),
      colLx: new Float64Array(buf, OFF_COL_LX, TILE_HEIGHT_SAMPLES),
      colRx: new Float64Array(buf, OFF_COL_RX, TILE_HEIGHT_SAMPLES),
      colBrinePhase: new Float64Array(buf, OFF_COL_BPHASE, TILE_HEIGHT_SAMPLES),
      colBrineHalfSin: new Float64Array(buf, OFF_COL_BHALFSIN, TILE_HEIGHT_SAMPLES),
      outHeightsView: new Float32Array(buf, OFF_OUT_HEIGHTS, HEIGHT_COUNT),
      outMatView: new Uint8Array(buf, OFF_OUT_MAT, MAT_COUNT),
      outMinMaxView: new Float64Array(buf, OFF_OUT_MINMAX, 2),
      h0BuilderView: new Int32Array(buf, OFF_H0_BUILDER, MAX_OCT),
      h0FbmView: new Int32Array(buf, OFF_H0_FBM, MAX_OCT),
      h0RidgeView: new Int32Array(buf, OFF_H0_RIDGE, 2),
      cachedBuilderSeed: Number.NaN,
      cachedBuilderOct: -1,
      cachedFbmSeed: Number.NaN,
      cachedLocalOct: -1,
      cachedRidgedSeed: Number.NaN,
    };
    idleController.touch();
    return cachedRuntime;
  } catch {
    return null;
  }
}

export function getSaltFlatsTileRuntime(
  ctx: RingContext,
  safeOct: number,
): SaltFlatsWasmRuntime | null {
  const rt = initRuntime();
  if (!rt) return null;

  const bSeed = ctx.builderSeed | 0;
  const bOct = ctx.builderOctaves.octaves | 0;
  if (rt.cachedBuilderSeed !== bSeed || rt.cachedBuilderOct !== bOct) {
    for (let o = 0; o < bOct; o++) {
      rt.h0BuilderView[o] = octaveStartH0(bSeed, o);
    }
    rt.h0RidgeView[0] = octaveStartH0((bSeed + 137) >>> 0, 0);
    rt.cachedBuilderSeed = bSeed;
    rt.cachedBuilderOct = bOct;
  }

  const fSeed = ctx.fbmSeed | 0;
  if (rt.cachedFbmSeed !== fSeed || rt.cachedLocalOct !== safeOct) {
    for (let o = 0; o < safeOct; o++) {
      rt.h0FbmView[o] = octaveStartH0(fSeed, o);
    }
    rt.cachedFbmSeed = fSeed;
    rt.cachedLocalOct = safeOct;
  }

  const rSeed = ctx.ridgedSeed | 0;
  if (rt.cachedRidgedSeed !== rSeed) {
    rt.h0RidgeView[1] = octaveStartH0(rSeed, 0);
    rt.cachedRidgedSeed = rSeed;
  }

  return rt;
}

export function evalSaltFlatsTileWasm(
  ctx: RingContext,
  step: number,
  baseSM: number,
  baseUM: number,
  safeOct: number,
  amp: number,
  ridgePeriod: number,
  brineCount: number,
): SaltFlatsWasmTileOut | null {
  if (testDisabled) return null;

  const c = ctx.spec.circumferenceM;
  const bOct = ctx.builderOctaves;
  const lOct = ctx.localOctaves;
  if (
    !Number.isFinite(c) ||
    c <= 0 ||
    !Number.isFinite(ctx.invHalfWidthM) ||
    !Number.isFinite(amp) ||
    !Number.isFinite(brineCount) ||
    !Number.isInteger(ridgePeriod) ||
    ridgePeriod < 0 ||
    ridgePeriod >= MAX_WRAP_PERIOD ||
    !Number.isFinite(ctx.builderBandPhase) ||
    Math.abs(ctx.builderBandPhase) > MAX_SAFE_BAND_PHASE ||
    !Number.isFinite(ctx.builderPeriodS) ||
    bOct.lacunarity !== 2 ||
    bOct.firstPeriodY !== 0 ||
    !Number.isInteger(bOct.firstPeriodX) ||
    bOct.firstPeriodX < 0 ||
    bOct.octaves < 1 ||
    bOct.octaves > MAX_OCT ||
    bOct.firstPeriodX * (1 << (bOct.octaves - 1)) >= MAX_WRAP_PERIOD ||
    !Number.isFinite(bOct.gain) ||
    bOct.gain <= 0 ||
    lOct.lacunarity !== 2 ||
    lOct.firstPeriodY !== 0 ||
    !Number.isInteger(lOct.firstPeriodX) ||
    lOct.firstPeriodX < 0 ||
    safeOct < 0 ||
    safeOct > MAX_OCT ||
    (safeOct > 0 && lOct.firstPeriodX * (1 << (safeOct - 1)) >= MAX_WRAP_PERIOD) ||
    !Number.isFinite(lOct.gain) ||
    lOct.gain <= 0
  ) {
    return null;
  }

  if (
    !Number.isFinite(baseSM) ||
    !Number.isFinite(baseUM) ||
    Math.abs(baseSM) > MAX_SAFE_COORD ||
    Math.abs(baseUM) > MAX_SAFE_COORD
  ) {
    return null;
  }

  const invC = 1 / c;
  const ridgeScaleU = ridgePeriod * invC;
  if (safeOct > 0) {
    const maxAbsU = Math.max(Math.abs(baseUM - step), Math.abs(baseUM + 65 * step));
    const maxAbsLy = maxAbsU * INV_LOCAL_CELL0;
    if (maxAbsLy * (1 << (safeOct - 1)) >= MAX_WRAP_PERIOD - 4) {
      return null;
    }
    if (maxAbsU * ridgeScaleU >= MAX_WRAP_PERIOD - 4) {
      return null;
    }
  }

  const rt = getSaltFlatsTileRuntime(ctx, safeOct);
  if (!rt) return null;

  const { colMacroX, colLx, colRx, colBrinePhase, colBrineHalfSin } = rt;
  for (let col = 0; col < TILE_HEIGHT_SAMPLES; col++) {
    const sWrapM = floorMod(baseSM + (col - 1) * step, c);
    const sNorm = sWrapM * invC;
    const brinePhase = sNorm * TWO_PI * brineCount + ctx.builderBandPhase;
    colMacroX[col] = sNorm * ctx.builderPeriodS;
    colLx[col] = sWrapM * INV_LOCAL_CELL0;
    colRx[col] = sNorm * ridgePeriod;
    colBrinePhase[col] = brinePhase;
    colBrineHalfSin[col] = dsin(brinePhase * 0.5) * 1.1;
  }

  const ids = ctx.materialIds;

  rt.exports.evalSaltFlatsTile(
    step,
    baseUM,
    ctx.invHalfWidthM,
    amp,
    ridgeScaleU,
    ridgePeriod,
    bOct.firstPeriodX,
    bOct.octaves,
    bOct.gain,
    lOct.firstPeriodX,
    safeOct,
    lOct.gain,
    ids.water,
    ids.sand,
    ids.rock,
    ids.snow,
  );

  const heights = new Float32Array(HEIGHT_COUNT);
  heights.set(rt.outHeightsView);
  const material = new Uint8Array(MAT_COUNT);
  material.set(rt.outMatView);

  idleController.touch();
  return {
    heights,
    material,
    minH: rt.outMinMaxView[0] ?? 0,
    maxH: rt.outMinMaxView[1] ?? 0,
  };
}

// Lazy synchronous WebAssembly runtime for `mesa-buttes-v1` (Refs #736, #2219).
// `mesa-buttes-kernel.wasm` is strictly <= 4,096 bytes with zero imports and a static
// 2-page (128 KiB) memory so synchronous `new WebAssembly.Module` works on main threads,
// Web Workers, and Node without async setup, with transparent fallback to pure TS.
import { floorMod, TILE_BASE_M, TILE_HEIGHT_SAMPLES, TILE_MATERIAL_SAMPLES } from '@arcward/core';
import { clamp, dcos, dsin } from '@arcward/detmath';
import { LOCAL_CELL0_M, type RingContext, SEA_LEVEL_M } from '../../context/ring-context.ts';
import { createWasmIdleController } from '../../context/wasm-idle.ts';
import { MESA_BUTTES_KERNEL_WASM_B64 } from './bytes.ts';

export const MESA_BUTTES_WASM_MAX_BYTES = 4096;
export const MESA_BUTTES_WASM_MAX_PAGES = 2;

const TWO_PI = 2 * Math.PI;
const INV_LOCAL_CELL0 = 1 / LOCAL_CELL0_M;
const GRADIENTS = 256;
const MAX_OCT = 16;
const MAX_WRAP_PERIOD = 0x8000_0000;
const MAX_SAFE_COORD = 1e12;
const MAX_I32_COORD = 1e9;

// Linear memory byte offsets (matching mesa-buttes-kernel.wat).
const OFF_GX = 0;
const OFF_GY = 2048;
const OFF_H0_BUILDER = 4096;
const OFF_H0_LOCAL_FBM = 4160;
const OFF_H0_MESA_FBM = 4224;
const OFF_H0_MESA_RIDGE = 4240;
const OFF_OUT_MINMAX = 4256;
const OFF_COL_MACRO_X = 4288;
const OFF_COL_LX = 4832;
const OFF_COL_MX = 5376;
const OFF_COL_WASH_WAVE = 5920;
const OFF_COL_OASIS_SIN = 6464;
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

export function decodeMesaButtesWasmBase64(b64: string): Uint8Array<ArrayBuffer> {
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

interface MesaButtesWasmExports {
  readonly mem: WebAssembly.Memory;
  evalMesaButtesTile(
    step: number,
    baseUM: number,
    invHalfWidthM: number,
    amp: number,
    mesaPeriod: number,
    mesaScaleU: number,
    oasisFloorH: number,
    builderFirstPeriodX: number,
    builderOct: number,
    builderGain: number,
    localFirstPeriodX: number,
    localOct: number,
    localGain: number,
    seaLevelM: number,
    idWater: number,
    idGrass: number,
    idRock: number,
    idSand: number,
  ): void;
}

export interface MesaButtesWasmRuntime {
  readonly exports: MesaButtesWasmExports;
  readonly colMacroX: Float64Array;
  readonly colLx: Float64Array;
  readonly colMx: Float64Array;
  readonly colWashWave: Float64Array;
  readonly colOasisSin: Float64Array;
  readonly outHeightsView: Float32Array;
  readonly outMatView: Uint8Array;
  readonly outMinMaxView: Float64Array;
  readonly h0Builder: Int32Array;
  readonly h0LocalFbm: Int32Array;
  readonly h0MesaFbm: Int32Array;
  readonly h0MesaRidge: Int32Array;
  builderSeed: number | null;
  builderOct: number;
  localFbmSeed: number | null;
  localOct: number;
  mesaRidgeSeed: number | null;
}

export interface MesaButtesTileWasmResult {
  readonly heights: Float32Array;
  readonly material: Uint8Array;
  readonly minH: number;
  readonly maxH: number;
}

let cachedBytes: Uint8Array<ArrayBuffer> | null = null;
let cachedModule: WebAssembly.Module | null = null;
let cachedRuntime: MesaButtesWasmRuntime | null = null;
let disabledForTest = false;

const idleController = createWasmIdleController(() => {
  cachedRuntime = null;
});

/** Releases the resident WASM instance & linear memory when idle; preserves compiled Module. */
export function disposeMesaButtesWasm(): void {
  idleController.dispose();
}

/** Returns resident WASM linear memory bytes when instantiated, or `0` when idle/disposed. */
export function getMesaButtesWasmMemoryBytesForTest(): number {
  return cachedRuntime === null ? 0 : cachedRuntime.exports.mem.buffer.byteLength;
}

export function setMesaButtesWasmDisabledForTest(disabled: boolean): void {
  disabledForTest = disabled;
}

export function resetMesaButtesWasmForTest(): void {
  idleController.clear();
  cachedBytes = null;
  cachedModule = null;
  cachedRuntime = null;
}

export function getMesaButtesWasmBytes(): Uint8Array<ArrayBuffer> {
  if (cachedBytes === null) {
    cachedBytes = decodeMesaButtesWasmBase64(MESA_BUTTES_KERNEL_WASM_B64);
  }
  return cachedBytes;
}

export function getMesaButtesWasmModule(): WebAssembly.Module | null {
  if (
    disabledForTest ||
    typeof WebAssembly === 'undefined' ||
    typeof WebAssembly.Module !== 'function'
  ) {
    return null;
  }
  if (cachedModule === null) {
    try {
      const bytes = getMesaButtesWasmBytes();
      if (bytes.byteLength === 0 || bytes.byteLength > MESA_BUTTES_WASM_MAX_BYTES) {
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

function getOrCreateRuntime(): MesaButtesWasmRuntime | null {
  if (disabledForTest) return null;
  if (cachedRuntime !== null) return cachedRuntime;
  const mod = getMesaButtesWasmModule();
  if (!mod) return null;
  try {
    const inst = new WebAssembly.Instance(mod);
    const exports = inst.exports as unknown as MesaButtesWasmExports;
    if (!exports.mem || typeof exports.evalMesaButtesTile !== 'function') {
      return null;
    }
    const buf = exports.mem.buffer;
    if (buf.byteLength > MESA_BUTTES_WASM_MAX_PAGES * 65_536) {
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
      colMacroX: new Float64Array(buf, OFF_COL_MACRO_X, TILE_HEIGHT_SAMPLES),
      colLx: new Float64Array(buf, OFF_COL_LX, TILE_HEIGHT_SAMPLES),
      colMx: new Float64Array(buf, OFF_COL_MX, TILE_HEIGHT_SAMPLES),
      colWashWave: new Float64Array(buf, OFF_COL_WASH_WAVE, TILE_HEIGHT_SAMPLES),
      colOasisSin: new Float64Array(buf, OFF_COL_OASIS_SIN, TILE_HEIGHT_SAMPLES),
      outHeightsView: new Float32Array(buf, OFF_OUT_HEIGHTS, HEIGHT_COUNT),
      outMatView: new Uint8Array(buf, OFF_OUT_MAT, MAT_COUNT),
      outMinMaxView: new Float64Array(buf, OFF_OUT_MINMAX, 2),
      h0Builder: new Int32Array(buf, OFF_H0_BUILDER, MAX_OCT),
      h0LocalFbm: new Int32Array(buf, OFF_H0_LOCAL_FBM, MAX_OCT),
      h0MesaFbm: new Int32Array(buf, OFF_H0_MESA_FBM, 4),
      h0MesaRidge: new Int32Array(buf, OFF_H0_MESA_RIDGE, 4),
      builderSeed: null,
      builderOct: -1,
      localFbmSeed: null,
      localOct: -1,
      mesaRidgeSeed: null,
    };
    return cachedRuntime;
  } catch {
    return null;
  }
}

export function getMesaButtesTileRuntime(
  ctx: RingContext,
  safeOct: number,
): MesaButtesWasmRuntime | null {
  const rt = getOrCreateRuntime();
  if (!rt) return null;
  const bOct = ctx.builderOctaves.octaves;
  if (!Number.isInteger(bOct) || bOct < 1 || bOct > MAX_OCT) return null;
  if (!Number.isInteger(safeOct) || safeOct < 0 || safeOct > MAX_OCT) return null;

  const bSeed = ctx.builderSeed | 0;
  if (rt.builderSeed !== bSeed || rt.builderOct !== bOct) {
    for (let i = 0; i < bOct; i++) rt.h0Builder[i] = octaveStartH0(bSeed, i);
    const mesaFbmSeed = ((ctx.builderSeed + 101) >>> 0) | 0;
    rt.h0MesaFbm[0] = octaveStartH0(mesaFbmSeed, 0);
    rt.builderSeed = bSeed;
    rt.builderOct = bOct;
  }

  const localFbmSeed = ctx.fbmSeed | 0;
  if (rt.localFbmSeed !== localFbmSeed || rt.localOct !== safeOct) {
    for (let i = 0; i < safeOct; i++) rt.h0LocalFbm[i] = octaveStartH0(localFbmSeed, i);
    rt.localFbmSeed = localFbmSeed;
    rt.localOct = safeOct;
  }

  const mesaRidgeSeed = ctx.ridgedSeed | 0;
  if (rt.mesaRidgeSeed !== mesaRidgeSeed) {
    rt.h0MesaRidge[0] = octaveStartH0(mesaRidgeSeed, 0);
    rt.mesaRidgeSeed = mesaRidgeSeed;
  }

  idleController.touch();
  return rt;
}

export function evalMesaButtesTileWasm(
  ctx: RingContext,
  step: number,
  wrappedTs: number,
  tu: number,
  safeOct: number,
  amp: number,
  mesaPeriod: number,
  arroyoCount: number,
): MesaButtesTileWasmResult | null {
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
    !Number.isInteger(mesaPeriod) ||
    mesaPeriod < 1 ||
    mesaPeriod > MAX_WRAP_PERIOD ||
    !Number.isFinite(arroyoCount) ||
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
  const mesaScaleU = mesaPeriod * invC;
  const maxAbsUM = Math.abs(baseUM) + TILE_HEIGHT_SAMPLES * step;
  if (!Number.isFinite(mesaScaleU) || maxAbsUM * mesaScaleU > MAX_I32_COORD) {
    return null;
  }

  const rt = getMesaButtesTileRuntime(ctx, safeOct);
  if (!rt) return null;

  const bandPhase = ctx.builderBandPhase;
  const { colMacroX, colLx, colMx, colWashWave, colOasisSin } = rt;
  for (let col = 0; col < TILE_HEIGHT_SAMPLES; col++) {
    const sWrapM = floorMod(baseSM + (col - 1) * step, c);
    const sNorm = sWrapM * invC;
    const arroyoPhase = sNorm * TWO_PI * arroyoCount + bandPhase;
    colMacroX[col] = sNorm * ctx.builderPeriodS;
    colLx[col] = sWrapM * INV_LOCAL_CELL0;
    colMx[col] = sNorm * mesaPeriod;
    colWashWave[col] = 0.38 * dsin(arroyoPhase) + 0.2 * dcos(arroyoPhase * 0.5);
    colOasisSin[col] = dsin(arroyoPhase * 0.5 + 0.9);
  }

  const ids = ctx.materialIds;
  rt.exports.evalMesaButtesTile(
    step,
    baseUM,
    ctx.invHalfWidthM,
    amp,
    mesaPeriod,
    mesaScaleU,
    -clamp(amp * 0.018, 3.5, 7.5),
    bOct.firstPeriodX,
    bOct.octaves,
    bOct.gain,
    lOct.firstPeriodX,
    safeOct,
    lOct.gain,
    SEA_LEVEL_M,
    ids.water,
    ids.grass,
    ids.rock,
    ids.sand,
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

// Lazy synchronous WebAssembly runtime for @arcward/worldgen `mesa-buttes-v1`
// tile generator (Paul Request #13, Refs #736, #2219).
//
// `mesa-buttes-kernel.wasm` is <= 4,096 bytes with zero WASM imports and static 2-page
// linear memory (131,072 bytes, zero memory.grow), so `new WebAssembly.Module` and
// `new WebAssembly.Instance(mod, {})` run synchronously on main threads, Web Workers,
// and Node without async public APIs. Environments disallowing dynamic Wasm compilation
// (or missing global `WebAssembly`) fall back transparently to pure TypeScript.
import { floorMod, TILE_BASE_M, TILE_HEIGHT_SAMPLES, TILE_MATERIAL_SAMPLES } from '@arcward/core';
import { clamp, dcos, dsin, smoothstep } from '@arcward/detmath';
import type { RingContext } from '../../context/ring-context.ts';
import { LOCAL_CELL0_M } from '../../context/ring-context.ts';
import { MESA_BUTTES_KERNEL_WASM_B64 } from './bytes.ts';

export const MESA_BUTTES_WASM_MAX_OCTAVES = 32;
export const MESA_BUTTES_WASM_MAX_PAGES = 2;

const TWO_PI = 2 * Math.PI;
const INV_LOCAL_CELL0 = 1 / LOCAL_CELL0_M;

// xxHash32 constants matching packages/noise/src/hash.ts bit-for-bit.
const P2 = 0x85eb_ca77;
const P3 = 0xc2b2_ae3d;
const P4 = 0x27d4_eb2f;
const P5 = 0x1656_67b1;
const OCTAVE_TAG = 0x6f63_7476;

// Memory offsets matching mesa-buttes-kernel.wat (2 pages = 131,072 bytes).
const OFF_GX = 0;
const OFF_GY = 2048;
const OFF_OCT_H0_BUILDER = 4096;
const OFF_OCT_H0_LOCAL = 4224;
const OFF_OCT_H0_MESA_FBM = 4352;
const OFF_OCT_H0_MESA_RIDGED = 4368;
const OFF_OUT_MINMAX = 4480;
const OFF_COL_MACRO_X = 4544;
const OFF_COL_LX = 5080;
const OFF_COL_MX = 5616;
const OFF_COL_WASH_WAVE = 6152;
const OFF_COL_OASIS_SIN = 6688;
const OFF_ROW_UNORM = 7224;
const OFF_ROW_MACRO_Y = 7760;
const OFF_ROW_LY = 8296;
const OFF_ROW_MY = 8832;
const OFF_ROW_RIM_LIFT = 9368;
const OFF_ROW_OASIS_EDGE = 9904;
const OFF_ROW_OASIS_U = 10440;
const OFF_OUT_HEIGHTS = 16384;
const OFF_OUT_MAT = 126464;

const GRID_HEIGHT_COUNT = TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES;
const GRID_MAT_COUNT = TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES;

function hashSeed(seed32: number): number {
  return (seed32 + P5 + 8) | 0;
}

function hashLane(h: number, v: number): number {
  const next = (h + Math.imul(v, P3)) | 0;
  return Math.imul((next << 17) | (next >>> 15), P4);
}

function hashY(h: number, y: number): number {
  let acc = hashLane(h, y);
  acc ^= acc >>> 15;
  acc = Math.imul(acc, P2);
  acc ^= acc >>> 13;
  acc = Math.imul(acc, P3);
  acc ^= acc >>> 16;
  return acc >>> 0;
}

function octaveStartH0(seed32: number, octaveIndex: number): number {
  const octSeed = hashY(hashLane(hashSeed(seed32 | 0), octaveIndex), OCTAVE_TAG) | 0;
  return hashSeed(octSeed);
}

const B64_LUT = (() => {
  const lut = new Uint8Array(128).fill(255);
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < chars.length; i++) lut[chars.charCodeAt(i)] = i;
  return lut;
})();

/** Pure-JS `atob`-free base64 decoder safe across Node, browsers, and Cloudflare Workers. */
export function decodeMesaButtesWasmBase64(b64: string): Uint8Array<ArrayBuffer> {
  let pad = 0;
  if (b64.endsWith('==')) pad = 2;
  else if (b64.endsWith('=')) pad = 1;
  const len = (b64.length >> 2) * 3 - pad;
  const out = new Uint8Array(new ArrayBuffer(Math.max(0, len)));
  let o = 0;
  for (let i = 0; i + 3 < b64.length; i += 4) {
    const a = B64_LUT[b64.charCodeAt(i) & 127] ?? 0;
    const b = B64_LUT[b64.charCodeAt(i + 1) & 127] ?? 0;
    const c = B64_LUT[b64.charCodeAt(i + 2) & 127] ?? 0;
    const d = B64_LUT[b64.charCodeAt(i + 3) & 127] ?? 0;
    const n = (a << 18) | (b << 12) | (c << 6) | d;
    if (o < len) out[o++] = (n >>> 16) & 0xff;
    if (o < len) out[o++] = (n >>> 8) & 0xff;
    if (o < len) out[o++] = n & 0xff;
  }
  return out;
}

export interface MesaButtesKernelExports {
  readonly mem: WebAssembly.Memory;
  evalMesaTile(
    builderPeriodS: number,
    builderOct: number,
    builderGain: number,
    builderNorm: number,
    localPeriodS: number,
    localOct: number,
    localGain: number,
    localNorm: number,
    mesaPeriod: number,
    amp: number,
    oasisFloorH: number,
    idWater: number,
    idSand: number,
    idGrass: number,
    idRock: number,
  ): void;
}

export interface MesaButtesTileRuntime {
  readonly exports: MesaButtesKernelExports;
  readonly octH0Builder: Int32Array;
  readonly octH0Local: Int32Array;
  readonly octH0MesaFbm: Int32Array;
  readonly octH0MesaRidged: Int32Array;
  readonly outMinMax: Float64Array;
  readonly colMacroX: Float64Array;
  readonly colLx: Float64Array;
  readonly colMx: Float64Array;
  readonly colWashWave: Float64Array;
  readonly colOasisSin: Float64Array;
  readonly rowUNorm: Float64Array;
  readonly rowMacroY: Float64Array;
  readonly rowLy: Float64Array;
  readonly rowMy: Float64Array;
  readonly rowRimLift: Float64Array;
  readonly rowOasisEdge: Float64Array;
  readonly rowOasisU: Float64Array;
  readonly outHeights: Float32Array;
  readonly outMat: Uint8Array;
  lastBuilderSeed: number | null;
  lastBuilderOct: number;
  lastFbmSeed: number | null;
  lastLocalOct: number;
  lastMesaFbmSeed: number | null;
  lastRidgedSeed: number | null;
}

let cachedBytes: Uint8Array<ArrayBuffer> | null = null;
let cachedModule: WebAssembly.Module | null = null;
let cachedRuntime: MesaButtesTileRuntime | null = null;
let wasmUnavailable = false;
let forceTsFallback = false;

/** Returns the raw compiled `mesa-buttes-kernel.wasm` bytes (<= 4,096 bytes). */
export function getMesaButtesWasmBytes(): Uint8Array<ArrayBuffer> {
  if (cachedBytes === null) cachedBytes = decodeMesaButtesWasmBase64(MESA_BUTTES_KERNEL_WASM_B64);
  return cachedBytes;
}

/** Compiles and caches the synchronous WebAssembly module, or returns null if unavailable. */
export function getMesaButtesWasmModule(): WebAssembly.Module | null {
  if (forceTsFallback || wasmUnavailable || typeof WebAssembly === 'undefined') return null;
  if (cachedModule !== null) return cachedModule;
  try {
    cachedModule = new WebAssembly.Module(getMesaButtesWasmBytes());
    return cachedModule;
  } catch {
    wasmUnavailable = true;
    return null;
  }
}

/** Forces pure-TypeScript fallback (`true`) or restores default WASM dispatch (`false`). */
export function setMesaButtesWasmDisabledForTest(disabled: boolean): void {
  forceTsFallback = disabled;
}

/** Resets cached WASM module and instance state (for tests verifying fallback and lazy init). */
export function resetMesaButtesWasmForTest(): void {
  cachedBytes = null;
  cachedModule = null;
  cachedRuntime = null;
  wasmUnavailable = false;
}

function sumOctaveNorm(gain: number, octCount: number): number {
  let norm = 0;
  let amp = 1;
  for (let i = 0; i < octCount; i++) {
    norm += amp;
    amp *= gain;
  }
  return norm;
}

/** Lazily constructs and caches the `MesaButtesTileRuntime`, or returns null when unavailable. */
export function getMesaButtesTileRuntime(
  ctx: RingContext,
  safeLocalOct: number,
  mesaPeriod: number,
): MesaButtesTileRuntime | null {
  if (forceTsFallback || wasmUnavailable || typeof WebAssembly === 'undefined') return null;
  const builderOct = ctx.builderOctaves;
  const localOct = ctx.localOctaves;
  if (
    builderOct.firstPeriodY !== 0 ||
    builderOct.lacunarity !== 2 ||
    !Number.isInteger(builderOct.octaves) ||
    builderOct.octaves < 1 ||
    builderOct.octaves > MESA_BUTTES_WASM_MAX_OCTAVES ||
    !Number.isFinite(builderOct.gain) ||
    !(builderOct.gain > 0) ||
    !Number.isInteger(ctx.builderPeriodS) ||
    ctx.builderPeriodS < 1 ||
    ctx.builderPeriodS > 0x7fff_ffff ||
    builderOct.firstPeriodX !== ctx.builderPeriodS ||
    localOct.firstPeriodY !== 0 ||
    localOct.lacunarity !== 2 ||
    !Number.isFinite(localOct.gain) ||
    !(localOct.gain > 0) ||
    !Number.isInteger(ctx.localPeriodS) ||
    ctx.localPeriodS < 1 ||
    ctx.localPeriodS > 0x7fff_ffff ||
    !Number.isInteger(localOct.firstPeriodX) ||
    localOct.firstPeriodX !== ctx.localPeriodS ||
    !Number.isInteger(mesaPeriod) ||
    mesaPeriod < 1 ||
    mesaPeriod > 0x7fff_ffff ||
    safeLocalOct < 0 ||
    safeLocalOct > MESA_BUTTES_WASM_MAX_OCTAVES ||
    !Number.isFinite(ctx.spec.circumferenceM) ||
    !(ctx.spec.circumferenceM > 0) ||
    !Number.isFinite(ctx.invHalfWidthM) ||
    !(ctx.invHalfWidthM > 0) ||
    !Number.isFinite(ctx.builderBandPhase)
  ) {
    return null;
  }

  if (cachedRuntime === null) {
    const mod = getMesaButtesWasmModule();
    if (mod === null) return null;
    try {
      const inst = new WebAssembly.Instance(mod, {});
      const exports = inst.exports as unknown as MesaButtesKernelExports;
      const buf = exports.mem.buffer;
      const gx = new Float64Array(buf, OFF_GX, 256);
      const gy = new Float64Array(buf, OFF_GY, 256);
      const stepAngle = TWO_PI / 256;
      for (let i = 0; i < 256; i++) {
        const a = i * stepAngle;
        gx[i] = dcos(a) * Math.SQRT2;
        gy[i] = dsin(a) * Math.SQRT2;
      }
      cachedRuntime = {
        exports,
        octH0Builder: new Int32Array(buf, OFF_OCT_H0_BUILDER, MESA_BUTTES_WASM_MAX_OCTAVES),
        octH0Local: new Int32Array(buf, OFF_OCT_H0_LOCAL, MESA_BUTTES_WASM_MAX_OCTAVES),
        octH0MesaFbm: new Int32Array(buf, OFF_OCT_H0_MESA_FBM, 4),
        octH0MesaRidged: new Int32Array(buf, OFF_OCT_H0_MESA_RIDGED, 4),
        outMinMax: new Float64Array(buf, OFF_OUT_MINMAX, 2),
        colMacroX: new Float64Array(buf, OFF_COL_MACRO_X, TILE_HEIGHT_SAMPLES),
        colLx: new Float64Array(buf, OFF_COL_LX, TILE_HEIGHT_SAMPLES),
        colMx: new Float64Array(buf, OFF_COL_MX, TILE_HEIGHT_SAMPLES),
        colWashWave: new Float64Array(buf, OFF_COL_WASH_WAVE, TILE_HEIGHT_SAMPLES),
        colOasisSin: new Float64Array(buf, OFF_COL_OASIS_SIN, TILE_HEIGHT_SAMPLES),
        rowUNorm: new Float64Array(buf, OFF_ROW_UNORM, TILE_HEIGHT_SAMPLES),
        rowMacroY: new Float64Array(buf, OFF_ROW_MACRO_Y, TILE_HEIGHT_SAMPLES),
        rowLy: new Float64Array(buf, OFF_ROW_LY, TILE_HEIGHT_SAMPLES),
        rowMy: new Float64Array(buf, OFF_ROW_MY, TILE_HEIGHT_SAMPLES),
        rowRimLift: new Float64Array(buf, OFF_ROW_RIM_LIFT, TILE_HEIGHT_SAMPLES),
        rowOasisEdge: new Float64Array(buf, OFF_ROW_OASIS_EDGE, TILE_HEIGHT_SAMPLES),
        rowOasisU: new Float64Array(buf, OFF_ROW_OASIS_U, TILE_HEIGHT_SAMPLES),
        outHeights: new Float32Array(buf, OFF_OUT_HEIGHTS, GRID_HEIGHT_COUNT),
        outMat: new Uint8Array(buf, OFF_OUT_MAT, GRID_MAT_COUNT),
        lastBuilderSeed: null,
        lastBuilderOct: 0,
        lastFbmSeed: null,
        lastLocalOct: 0,
        lastMesaFbmSeed: null,
        lastRidgedSeed: null,
      };
    } catch {
      wasmUnavailable = true;
      return null;
    }
  }

  const rt = cachedRuntime;
  const bSeed = ctx.builderSeed | 0;
  const bOct = builderOct.octaves;
  if (rt.lastBuilderSeed !== bSeed || rt.lastBuilderOct < bOct) {
    for (let i = 0; i < bOct; i++) {
      rt.octH0Builder[i] = octaveStartH0(bSeed, i);
    }
    rt.lastBuilderSeed = bSeed;
    rt.lastBuilderOct = bOct;
  }
  if (safeLocalOct > 0) {
    const fSeed = ctx.fbmSeed | 0;
    if (rt.lastFbmSeed !== fSeed || rt.lastLocalOct < safeLocalOct) {
      for (let i = 0; i < safeLocalOct; i++) {
        rt.octH0Local[i] = octaveStartH0(fSeed, i);
      }
      rt.lastFbmSeed = fSeed;
      rt.lastLocalOct = safeLocalOct;
    }
    const mFbmSeed = ((ctx.builderSeed + 101) >>> 0) | 0;
    if (rt.lastMesaFbmSeed !== mFbmSeed) {
      rt.octH0MesaFbm[0] = octaveStartH0(mFbmSeed, 0);
      rt.lastMesaFbmSeed = mFbmSeed;
    }
    const rSeed = ctx.ridgedSeed | 0;
    if (rt.lastRidgedSeed !== rSeed) {
      rt.octH0MesaRidged[0] = octaveStartH0(rSeed, 0);
      rt.lastRidgedSeed = rSeed;
    }
  }
  return rt;
}

/**
 * Evaluates a full 67x67 `mesa-buttes-v1` tile heightfield and 65x65 material grid via
 * `mesa-buttes-kernel.wasm`, returning standalone buffers or `null` when falling back to TS.
 */
export function evalMesaButtesTileWasm(
  ctx: RingContext,
  step: number,
  wrappedTs: number,
  tu: number,
  safeOct: number,
  amp: number,
  mesaPeriod: number,
  arroyoCount: number,
  oasisFloorH: number,
): {
  heights: Float32Array;
  material: Uint8Array;
  minH: number;
  maxH: number;
} | null {
  if (!Number.isFinite(amp) || !Number.isFinite(oasisFloorH) || !Number.isFinite(arroyoCount)) {
    return null;
  }
  const baseSM = wrappedTs * step * TILE_BASE_M;
  const baseUM = tu * step * TILE_BASE_M;
  if (
    !Number.isFinite(baseSM) ||
    !Number.isFinite(baseUM) ||
    Math.abs(baseUM) > 1e12 ||
    step * 67 > 1e12
  ) {
    return null;
  }

  const rt = getMesaButtesTileRuntime(ctx, safeOct, mesaPeriod);
  if (rt === null) return null;

  const builderGain = ctx.builderOctaves.gain;
  const builderOctCount = ctx.builderOctaves.octaves;
  const builderNorm = sumOctaveNorm(builderGain, builderOctCount);
  const localGain = ctx.localOctaves.gain;
  const localNorm = safeOct > 0 ? sumOctaveNorm(localGain, safeOct) : 1;
  if (
    !Number.isFinite(builderNorm) ||
    !(builderNorm > 0) ||
    !Number.isFinite(localNorm) ||
    !(localNorm > 0)
  ) {
    return null;
  }

  const c = ctx.spec.circumferenceM;
  const invC = 1 / c;
  const mesaScaleU = mesaPeriod * invC;

  for (let col = 0; col < TILE_HEIGHT_SAMPLES; col++) {
    const sWrapM = floorMod(baseSM + (col - 1) * step, c);
    const sNorm = sWrapM * invC;
    const arroyoPhase = sNorm * TWO_PI * arroyoCount + ctx.builderBandPhase;
    rt.colMacroX[col] = sNorm * ctx.builderPeriodS;
    rt.colLx[col] = sWrapM * INV_LOCAL_CELL0;
    rt.colMx[col] = sNorm * mesaPeriod;
    rt.colWashWave[col] = 0.38 * dsin(arroyoPhase) + 0.2 * dcos(arroyoPhase * 0.5);
    rt.colOasisSin[col] = dsin(arroyoPhase * 0.5 + 0.9);
  }

  for (let row = 0; row < TILE_HEIGHT_SAMPLES; row++) {
    const uM = baseUM + (row - 1) * step;
    const uNorm = clamp(uM * ctx.invHalfWidthM, -1, 1);
    const absU = Math.abs(uNorm);
    rt.rowUNorm[row] = uNorm;
    rt.rowMacroY[row] = uNorm * 2.1;
    rt.rowLy[row] = uM * INV_LOCAL_CELL0;
    rt.rowMy[row] = uM * mesaScaleU;
    rt.rowRimLift[row] = 0.08 * smoothstep(0.76, 0.98, absU);
    rt.rowOasisEdge[row] = 1 - smoothstep(0.65, 0.92, absU);
    rt.rowOasisU[row] = uNorm * 6.0;
  }

  const ids = ctx.materialIds;
  rt.exports.evalMesaTile(
    ctx.builderPeriodS,
    builderOctCount,
    builderGain,
    builderNorm,
    ctx.localPeriodS,
    safeOct,
    localGain,
    localNorm,
    mesaPeriod,
    amp,
    oasisFloorH,
    ids.water,
    ids.sand,
    ids.grass,
    ids.rock,
  );

  const heights = new Float32Array(GRID_HEIGHT_COUNT);
  heights.set(rt.outHeights);
  const material = new Uint8Array(GRID_MAT_COUNT);
  material.set(rt.outMat);
  return {
    heights,
    material,
    minH: rt.outMinMax[0] ?? 0,
    maxH: rt.outMinMax[1] ?? 0,
  };
}

// Lazy synchronous WebAssembly runtime for @arcward/worldgen `terraced-garden-v1`
// tile generator (Paul Request #13, Refs #736, #2219).
//
// `terraced-garden-kernel.wasm` is <= 4,096 bytes with static 2-page linear memory
// (0 `memory.grow`) and zero WASM imports so `new WebAssembly.Module` and
// `new WebAssembly.Instance(mod, {})` run synchronously on main threads, Web Workers,
// and Node without async public APIs. Environments disallowing dynamic Wasm compilation
// (or missing global `WebAssembly`) fall back transparently to pure TypeScript.
import { TILE_HEIGHT_SAMPLES, TILE_MATERIAL_SAMPLES } from '@arcward/core';
import { clamp, dcos, dsin, floorMod, smoothstep } from '@arcward/detmath';
import type { RingContext } from '../../context/ring-context.ts';
import { TERRACED_GARDEN_KERNEL_WASM_B64 } from './bytes.ts';

export const TERRACED_GARDEN_WASM_MAX_OCTAVES = 32;
export const TERRACED_GARDEN_WASM_MAX_PAGES = 2;

const TWO_PI = 2 * Math.PI;
const INV_LOCAL_CELL0 = 1 / 4096;

// xxHash32 constants matching packages/noise/src/hash.ts bit-for-bit.
const P2 = 0x85eb_ca77;
const P3 = 0xc2b2_ae3d;
const P4 = 0x27d4_eb2f;
const P5 = 0x1656_67b1;
const OCTAVE_TAG = 0x6f63_7476;

// Memory offsets matching terraced-garden-kernel.wat (2 static pages = 131,072 bytes).
const OFF_GX = 0;
const OFF_GY = 2048;
const OFF_OCT_H0_BUILDER = 4096;
const OFF_OCT_H0_FBM = 4224;
const OFF_OUT_MINMAX = 4352;
const OFF_COL_MACRO_X = 4400;
const OFF_COL_LX = 4936;
const OFF_COL_ORCHARD_SIN_S = 5472;
const OFF_COL_FEEDER_CUT = 6008;
const OFF_COL_FEEDER_LIP = 6544;
const OFF_ROW_MACRO_Y = 7080;
const OFF_ROW_LY = 7616;
const OFF_ROW_VALLEY_SLOPE = 8152;
const OFF_ROW_ORCHARD_COS_U = 8688;
const OFF_ROW_MAIN_CANAL_CUT = 9224;
const OFF_ROW_FEEDER_REACH = 9760;
const OFF_ROW_MAIN_BANK_LIP = 10296;
const OFF_ROW_IN_ORCHARD = 10832;
const OFF_OUT_HEIGHTS = 89600;
const OFF_OUT_MAT = 107584;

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

function computeFbmNorm(octaves: number, gain: number): number {
  let norm = 0;
  let amp = 1;
  for (let i = 0; i < octaves; i++) {
    norm += amp;
    amp *= gain;
  }
  return norm;
}

const B64_LUT = (() => {
  const lut = new Uint8Array(128).fill(255);
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < chars.length; i++) lut[chars.charCodeAt(i)] = i;
  return lut;
})();

/** Pure-JS `atob`-free base64 decoder safe across Node, browsers, and Cloudflare Workers. */
export function decodeTerracedGardenWasmBase64(b64: string): Uint8Array<ArrayBuffer> {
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

export interface TerracedGardenKernelExports {
  readonly mem: WebAssembly.Memory;
  evalTerracedGardenTile(
    builderPeriodS: number,
    builderOct: number,
    builderGain: number,
    builderNorm: number,
    localPeriodS: number,
    localOct: number,
    localGain: number,
    localNorm: number,
    amp: number,
    canalBedH: number,
    isCaps: number,
    idWater: number,
    idSand: number,
    idGrass: number,
    idRock: number,
    idSnow: number,
  ): void;
}

export interface TerracedGardenTileRuntime {
  readonly exports: TerracedGardenKernelExports;
  readonly octH0Builder: Int32Array;
  readonly octH0Fbm: Int32Array;
  readonly outMinMax: Float64Array;
  readonly colMacroX: Float64Array;
  readonly colLx: Float64Array;
  readonly colOrchardSinS: Float64Array;
  readonly colFeederCut: Float64Array;
  readonly colFeederLip: Float64Array;
  readonly rowMacroY: Float64Array;
  readonly rowLy: Float64Array;
  readonly rowValleySlope: Float64Array;
  readonly rowOrchardCosU: Float64Array;
  readonly rowMainCanalCut: Float64Array;
  readonly rowFeederReach: Float64Array;
  readonly rowMainBankLip: Float64Array;
  readonly rowInOrchard: Uint8Array;
  readonly outHeights: Float32Array;
  readonly outMat: Uint8Array;
  lastBuilderSeed: number | null;
  lastBuilderOct: number;
  lastFbmSeed: number | null;
  lastFbmOct: number;
}

let cachedBytes: Uint8Array<ArrayBuffer> | null = null;
let cachedModule: WebAssembly.Module | null = null;
let cachedRuntime: TerracedGardenTileRuntime | null = null;
let wasmUnavailable = false;
let forceTsFallback = false;

/** Returns the raw compiled `terraced-garden-kernel.wasm` bytes (<= 4,096 bytes). */
export function getTerracedGardenWasmBytes(): Uint8Array<ArrayBuffer> {
  if (cachedBytes === null) {
    cachedBytes = decodeTerracedGardenWasmBase64(TERRACED_GARDEN_KERNEL_WASM_B64);
  }
  return cachedBytes;
}

/** Compiles and caches the synchronous WebAssembly module, or returns null if unavailable. */
export function getTerracedGardenWasmModule(): WebAssembly.Module | null {
  if (forceTsFallback || wasmUnavailable || typeof WebAssembly === 'undefined') return null;
  if (cachedModule !== null) return cachedModule;
  try {
    cachedModule = new WebAssembly.Module(getTerracedGardenWasmBytes());
    return cachedModule;
  } catch {
    wasmUnavailable = true;
    return null;
  }
}

/** Forces pure-TypeScript fallback (`true`) or restores default WASM dispatch (`false`). */
export function setTerracedGardenWasmDisabledForTest(disabled: boolean): void {
  forceTsFallback = disabled;
}

/** Resets cached WASM module and instance state (for tests verifying fallback and lazy init). */
export function resetTerracedGardenWasmForTest(): void {
  cachedBytes = null;
  cachedModule = null;
  cachedRuntime = null;
  wasmUnavailable = false;
}

/** Lazily constructs and caches the `TerracedGardenTileRuntime`, or returns null when unavailable. */
export function getTerracedGardenTileRuntime(
  ctx: RingContext,
  safeLocalOct: number,
): TerracedGardenTileRuntime | null {
  if (forceTsFallback || wasmUnavailable || typeof WebAssembly === 'undefined') return null;
  const builderOct = ctx.builderOctaves;
  const localOct = ctx.localOctaves;
  if (
    builderOct.firstPeriodY !== 0 ||
    localOct.firstPeriodY !== 0 ||
    !Number.isInteger(builderOct.octaves) ||
    builderOct.octaves < 1 ||
    builderOct.octaves > TERRACED_GARDEN_WASM_MAX_OCTAVES ||
    !Number.isFinite(builderOct.gain) ||
    builderOct.gain <= 0 ||
    (builderOct.firstPeriodX !== 0 &&
      (!Number.isInteger(builderOct.firstPeriodX) || builderOct.firstPeriodX < 1)) ||
    safeLocalOct < 0 ||
    safeLocalOct > TERRACED_GARDEN_WASM_MAX_OCTAVES ||
    (safeLocalOct > 0 &&
      (!Number.isFinite(localOct.gain) ||
        localOct.gain <= 0 ||
        (localOct.firstPeriodX !== 0 &&
          (!Number.isInteger(localOct.firstPeriodX) || localOct.firstPeriodX < 1)))) ||
    !Number.isFinite(ctx.spec.circumferenceM) ||
    !(ctx.spec.circumferenceM > 0) ||
    !Number.isFinite(ctx.invHalfWidthM) ||
    !(ctx.invHalfWidthM > 0) ||
    !Number.isFinite(ctx.builderPeriodS)
  ) {
    return null;
  }

  if (cachedRuntime === null) {
    const mod = getTerracedGardenWasmModule();
    if (mod === null) return null;
    try {
      const inst = new WebAssembly.Instance(mod, {});
      const exports = inst.exports as unknown as TerracedGardenKernelExports;
      const buf = exports.mem.buffer;
      if (buf.byteLength > TERRACED_GARDEN_WASM_MAX_PAGES * 65_536) {
        wasmUnavailable = true;
        return null;
      }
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
        octH0Builder: new Int32Array(buf, OFF_OCT_H0_BUILDER, TERRACED_GARDEN_WASM_MAX_OCTAVES),
        octH0Fbm: new Int32Array(buf, OFF_OCT_H0_FBM, TERRACED_GARDEN_WASM_MAX_OCTAVES),
        outMinMax: new Float64Array(buf, OFF_OUT_MINMAX, 2),
        colMacroX: new Float64Array(buf, OFF_COL_MACRO_X, TILE_HEIGHT_SAMPLES),
        colLx: new Float64Array(buf, OFF_COL_LX, TILE_HEIGHT_SAMPLES),
        colOrchardSinS: new Float64Array(buf, OFF_COL_ORCHARD_SIN_S, TILE_HEIGHT_SAMPLES),
        colFeederCut: new Float64Array(buf, OFF_COL_FEEDER_CUT, TILE_HEIGHT_SAMPLES),
        colFeederLip: new Float64Array(buf, OFF_COL_FEEDER_LIP, TILE_HEIGHT_SAMPLES),
        rowMacroY: new Float64Array(buf, OFF_ROW_MACRO_Y, TILE_HEIGHT_SAMPLES),
        rowLy: new Float64Array(buf, OFF_ROW_LY, TILE_HEIGHT_SAMPLES),
        rowValleySlope: new Float64Array(buf, OFF_ROW_VALLEY_SLOPE, TILE_HEIGHT_SAMPLES),
        rowOrchardCosU: new Float64Array(buf, OFF_ROW_ORCHARD_COS_U, TILE_HEIGHT_SAMPLES),
        rowMainCanalCut: new Float64Array(buf, OFF_ROW_MAIN_CANAL_CUT, TILE_HEIGHT_SAMPLES),
        rowFeederReach: new Float64Array(buf, OFF_ROW_FEEDER_REACH, TILE_HEIGHT_SAMPLES),
        rowMainBankLip: new Float64Array(buf, OFF_ROW_MAIN_BANK_LIP, TILE_HEIGHT_SAMPLES),
        rowInOrchard: new Uint8Array(buf, OFF_ROW_IN_ORCHARD, TILE_HEIGHT_SAMPLES),
        outHeights: new Float32Array(buf, OFF_OUT_HEIGHTS, GRID_HEIGHT_COUNT),
        outMat: new Uint8Array(buf, OFF_OUT_MAT, GRID_MAT_COUNT),
        lastBuilderSeed: null,
        lastBuilderOct: 0,
        lastFbmSeed: null,
        lastFbmOct: 0,
      };
    } catch {
      wasmUnavailable = true;
      return null;
    }
  }

  const rt = cachedRuntime;
  const bSeed = ctx.builderSeed | 0;
  if (rt.lastBuilderSeed !== bSeed || rt.lastBuilderOct < builderOct.octaves) {
    for (let i = 0; i < builderOct.octaves; i++) {
      rt.octH0Builder[i] = octaveStartH0(bSeed, i);
    }
    rt.lastBuilderSeed = bSeed;
    rt.lastBuilderOct = builderOct.octaves;
  }
  if (safeLocalOct > 0) {
    const fSeed = ctx.fbmSeed | 0;
    if (rt.lastFbmSeed !== fSeed || rt.lastFbmOct < safeLocalOct) {
      for (let i = 0; i < safeLocalOct; i++) {
        rt.octH0Fbm[i] = octaveStartH0(fSeed, i);
      }
      rt.lastFbmSeed = fSeed;
      rt.lastFbmOct = safeLocalOct;
    }
  }
  return rt;
}

export interface TerracedGardenWasmTileResult {
  readonly heights: Float32Array;
  readonly material: Uint8Array;
  readonly minH: number;
  readonly maxH: number;
}

/**
 * Evaluates a `terraced-garden-v1` tile using the synchronous WASM kernel, or returns
 * `null` so the caller falls back cleanly to pure TypeScript.
 */
export function evalTerracedGardenTileWasm(
  ctx: RingContext,
  baseSM: number,
  baseUM: number,
  step: number,
  safeLocalOct: number,
  amp: number,
  canals: number,
  canalBedH: number,
): TerracedGardenWasmTileResult | null {
  if (
    !Number.isFinite(baseSM) ||
    !Number.isFinite(baseUM) ||
    !Number.isFinite(amp) ||
    !Number.isFinite(canalBedH) ||
    Math.abs(baseUM) > 1e11
  ) {
    return null;
  }
  const rt = getTerracedGardenTileRuntime(ctx, safeLocalOct);
  if (rt === null) return null;

  const builderOct = ctx.builderOctaves;
  const localOct = ctx.localOctaves;
  const builderNorm = computeFbmNorm(builderOct.octaves, builderOct.gain);
  const localNorm = safeLocalOct > 0 ? computeFbmNorm(safeLocalOct, localOct.gain) : 1;
  if (!Number.isFinite(builderNorm) || builderNorm <= 0 || !Number.isFinite(localNorm)) {
    return null;
  }

  const c = ctx.spec.circumferenceM;
  const invC = 1 / c;
  const invHalfW = ctx.invHalfWidthM;
  const builderPeriodS = ctx.builderPeriodS;

  for (let col = 0; col < TILE_HEIGHT_SAMPLES; col++) {
    const sWrapM = floorMod(baseSM + (col - 1) * step, c);
    const sNorm = sWrapM * invC;
    rt.colMacroX[col] = sNorm * builderPeriodS + 0;
    rt.colLx[col] = sWrapM * INV_LOCAL_CELL0 + 0;
    rt.colOrchardSinS[col] = dsin(sNorm * TWO_PI * canals * 0.5 + 0.7);
    const feederDist = Math.abs(floorMod(sNorm * canals, 1) - 0.5) * 2;
    rt.colFeederCut[col] = 1 - smoothstep(0.035, 0.085, feederDist);
    rt.colFeederLip[col] =
      smoothstep(0.03, 0.07, feederDist) * (1 - smoothstep(0.085, 0.12, feederDist));
  }

  for (let row = 0; row < TILE_HEIGHT_SAMPLES; row++) {
    const uM = baseUM + (row - 1) * step;
    const uNorm = clamp(uM * invHalfW, -1, 1);
    const absU = Math.abs(uNorm);
    rt.rowMacroY[row] = uNorm * 2.5 + 0;
    rt.rowLy[row] = uM * INV_LOCAL_CELL0 + 0;
    rt.rowValleySlope[row] = smoothstep(0.06, 0.96, absU);
    rt.rowOrchardCosU[row] = dcos(uNorm * TWO_PI * 3);
    rt.rowInOrchard[row] = absU > 0.2 && absU < 0.82 ? 1 : 0;
    rt.rowMainCanalCut[row] = 1 - smoothstep(0.045, 0.085, absU);
    rt.rowFeederReach[row] = 1 - smoothstep(0.72, 0.86, absU);
    rt.rowMainBankLip[row] = smoothstep(0.04, 0.075, absU) * (1 - smoothstep(0.085, 0.115, absU));
  }

  const ids = ctx.materialIds;
  rt.exports.evalTerracedGardenTile(
    builderOct.firstPeriodX,
    builderOct.octaves,
    builderOct.gain,
    builderNorm,
    localOct.firstPeriodX,
    safeLocalOct,
    localOct.gain,
    localNorm,
    amp,
    canalBedH,
    ctx.spec.ends === 'caps' ? 1 : 0,
    ids.water,
    ids.sand,
    ids.grass,
    ids.rock,
    ids.snow,
  );

  return {
    heights: new Float32Array(rt.outHeights),
    material: new Uint8Array(rt.outMat),
    minH: rt.outMinMax[0] ?? 0,
    maxH: rt.outMinMax[1] ?? 0,
  };
}

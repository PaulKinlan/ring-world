// Lazy synchronous WebAssembly runtime for @arcward/worldgen `volcanic-caldera-v1`
// tile generator (Paul Request #13, Refs #736, #2219).
//
// `volcanic-caldera-kernel.wasm` is <= 4,096 bytes with zero WASM imports and static 2-page
// linear memory (131,072 bytes, zero memory.grow), so `new WebAssembly.Module` and
// `new WebAssembly.Instance(mod, {})` run synchronously on main threads, Web Workers,
// and Node without async public APIs. Environments disallowing dynamic Wasm compilation
// (or missing global `WebAssembly`) fall back transparently to pure TypeScript.
import { floorMod, TILE_BASE_M, TILE_HEIGHT_SAMPLES, TILE_MATERIAL_SAMPLES } from '@arcward/core';
import { clamp, dcos, dsin, smoothstep } from '@arcward/detmath';
import { LOCAL_CELL0_M, type RingContext } from '../../context/ring-context.ts';
import { VOLCANIC_CALDERA_KERNEL_WASM_B64 } from './bytes.ts';

export const VOLCANIC_CALDERA_WASM_MAX_OCTAVES = 32;
export const VOLCANIC_CALDERA_WASM_MAX_PAGES = 2;

const INV_LOCAL_CELL0 = 1 / LOCAL_CELL0_M;
const MAX_CELLS_S = 20;
const CELL_ROWS_U = 6; // cy in [-1..4]

// xxHash32 constants matching packages/rng/src/hash.ts bit-for-bit.
const P2 = 0x85eb_ca77;
const P3 = 0xc2b2_ae3d;
const P4 = 0x27d4_eb2f;
const P5 = 0x1656_67b1;
const OCTAVE_TAG = 0x6f63_7476;

// Memory offsets matching volcanic-caldera-kernel.wat (2 pages = 131,072 bytes).
const OFF_GX = 0;
const OFF_GY = 2048;
const OFF_OCT_H0_MACRO = 4096;
const OFF_OCT_H0_FBM = 4224;
const OFF_OCT_H0_RIDGED = 4352;
const OFF_OUT_MINMAX = 4480;
const OFF_COL_SNORM = 4544;
const OFF_COL_MACRO_X = 5080;
const OFF_COL_LX = 5616;
const OFF_ROW_UNORM = 6152;
const OFF_ROW_MACRO_Y = 6688;
const OFF_ROW_LY = 7224;
const OFF_ROW_EDGELIFT = 7760;
const OFF_CELL_TBL = 11264;
const OFF_OUT_HEIGHTS = 52296;
const OFF_OUT_MAT = 124200;

const GRID_HEIGHT_COUNT = TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES;
const GRID_MAT_COUNT = TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES;
const CELL_TBL_FLOATS = MAX_CELLS_S * CELL_ROWS_U * 3;
const I32_SAFE_FLOOR_LIMIT = 0x7fff_ff00;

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
export function decodeVolcanicCalderaWasmBase64(b64: string): Uint8Array<ArrayBuffer> {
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

export interface VolcanicCalderaKernelExports {
  readonly mem: WebAssembly.Memory;
  evalVolcanicCalderaTile(
    macroPeriodS: number,
    macroOct: number,
    macroGain: number,
    localPeriodS: number,
    safeOct: number,
    localGain: number,
    amp: number,
    cellsS: number,
    riftWaterBias: number,
    lakeSurfaceH: number,
    idWater: number,
    idRock: number,
    idSand: number,
    idGrass: number,
    idSnow: number,
  ): void;
}

export interface VolcanicCalderaTileRuntime {
  readonly exports: VolcanicCalderaKernelExports;
  readonly octH0Macro: Int32Array;
  readonly octH0Fbm: Int32Array;
  readonly octH0Ridged: Int32Array;
  readonly outMinMax: Float64Array;
  readonly colSNorm: Float64Array;
  readonly colMacroX: Float64Array;
  readonly colLx: Float64Array;
  readonly rowUNorm: Float64Array;
  readonly rowMacroY: Float64Array;
  readonly rowLy: Float64Array;
  readonly rowEdgeLift: Float64Array;
  readonly cellTbl: Float64Array;
  readonly outHeights: Float32Array;
  readonly outMat: Uint8Array;
  lastMacroSeed: number | null;
  lastMacroOct: number;
  lastFbmSeed: number | null;
  lastFbmOct: number;
  lastRidgedSeed: number | null;
  lastRidgedOct: number;
  lastCellsS: number;
  lastBandPhase: number;
}

let cachedBytes: Uint8Array<ArrayBuffer> | null = null;
let cachedModule: WebAssembly.Module | null = null;
let cachedRuntime: VolcanicCalderaTileRuntime | null = null;
let wasmUnavailable = false;
let forceTsFallback = false;

/** Returns the raw compiled `volcanic-caldera-kernel.wasm` bytes (<= 4,096 bytes). */
export function getVolcanicCalderaWasmBytes(): Uint8Array<ArrayBuffer> {
  if (cachedBytes === null) {
    cachedBytes = decodeVolcanicCalderaWasmBase64(VOLCANIC_CALDERA_KERNEL_WASM_B64);
  }
  return cachedBytes;
}

/** Compiles and caches the synchronous WebAssembly module, or returns null if unavailable. */
export function getVolcanicCalderaWasmModule(): WebAssembly.Module | null {
  if (forceTsFallback || wasmUnavailable || typeof WebAssembly === 'undefined') return null;
  if (cachedModule !== null) return cachedModule;
  try {
    cachedModule = new WebAssembly.Module(getVolcanicCalderaWasmBytes());
    return cachedModule;
  } catch {
    wasmUnavailable = true;
    return null;
  }
}

/** Forces pure-TypeScript fallback (`true`) or restores default WASM dispatch (`false`). */
export function setVolcanicCalderaWasmDisabledForTest(disabled: boolean): void {
  forceTsFallback = disabled;
}

/** Resets cached WASM module and instance state (for tests verifying fallback and lazy init). */
export function resetVolcanicCalderaWasmForTest(): void {
  cachedBytes = null;
  cachedModule = null;
  cachedRuntime = null;
  wasmUnavailable = false;
}

/** Lazily constructs and caches the `VolcanicCalderaTileRuntime`, or returns null when unavailable. */
export function getVolcanicCalderaTileRuntime(
  ctx: RingContext,
  safeOct: number,
): VolcanicCalderaTileRuntime | null {
  if (forceTsFallback || wasmUnavailable || typeof WebAssembly === 'undefined') return null;
  const macroOct = ctx.builderOctaves;
  const localOct = ctx.localOctaves;
  if (
    macroOct.firstPeriodY !== 0 ||
    macroOct.lacunarity !== 2 ||
    !Number.isInteger(macroOct.octaves) ||
    macroOct.octaves < 1 ||
    macroOct.octaves > VOLCANIC_CALDERA_WASM_MAX_OCTAVES ||
    !Number.isFinite(macroOct.gain) ||
    !(macroOct.gain > 0) ||
    !Number.isInteger(macroOct.firstPeriodX) ||
    macroOct.firstPeriodX < 1 ||
    macroOct.firstPeriodX > 0x7fff_ffff ||
    macroOct.firstPeriodX !== ctx.builderPeriodS ||
    localOct.firstPeriodY !== 0 ||
    localOct.lacunarity !== 2 ||
    !Number.isFinite(localOct.gain) ||
    !(localOct.gain > 0) ||
    !Number.isInteger(localOct.firstPeriodX) ||
    localOct.firstPeriodX < 1 ||
    localOct.firstPeriodX > 0x7fff_ffff ||
    !Number.isInteger(safeOct) ||
    safeOct < 0 ||
    safeOct > VOLCANIC_CALDERA_WASM_MAX_OCTAVES ||
    !Number.isFinite(ctx.spec.circumferenceM) ||
    !(ctx.spec.circumferenceM > 0) ||
    !Number.isFinite(ctx.invHalfWidthM) ||
    !(ctx.invHalfWidthM > 0) ||
    !Number.isFinite(ctx.builderBandPhase)
  ) {
    return null;
  }

  if (cachedRuntime === null) {
    const mod = getVolcanicCalderaWasmModule();
    if (mod === null) return null;
    try {
      const inst = new WebAssembly.Instance(mod, {});
      const exports = inst.exports as unknown as VolcanicCalderaKernelExports;
      const buf = exports.mem.buffer;
      const gx = new Float64Array(buf, OFF_GX, 256);
      const gy = new Float64Array(buf, OFF_GY, 256);
      const stepAngle = (2 * Math.PI) / 256;
      for (let i = 0; i < 256; i++) {
        const angle = i * stepAngle;
        gx[i] = dcos(angle) * Math.SQRT2;
        gy[i] = dsin(angle) * Math.SQRT2;
      }
      cachedRuntime = {
        exports,
        octH0Macro: new Int32Array(buf, OFF_OCT_H0_MACRO, VOLCANIC_CALDERA_WASM_MAX_OCTAVES),
        octH0Fbm: new Int32Array(buf, OFF_OCT_H0_FBM, VOLCANIC_CALDERA_WASM_MAX_OCTAVES),
        octH0Ridged: new Int32Array(buf, OFF_OCT_H0_RIDGED, VOLCANIC_CALDERA_WASM_MAX_OCTAVES),
        outMinMax: new Float64Array(buf, OFF_OUT_MINMAX, 2),
        colSNorm: new Float64Array(buf, OFF_COL_SNORM, TILE_HEIGHT_SAMPLES),
        colMacroX: new Float64Array(buf, OFF_COL_MACRO_X, TILE_HEIGHT_SAMPLES),
        colLx: new Float64Array(buf, OFF_COL_LX, TILE_HEIGHT_SAMPLES),
        rowUNorm: new Float64Array(buf, OFF_ROW_UNORM, TILE_HEIGHT_SAMPLES),
        rowMacroY: new Float64Array(buf, OFF_ROW_MACRO_Y, TILE_HEIGHT_SAMPLES),
        rowLy: new Float64Array(buf, OFF_ROW_LY, TILE_HEIGHT_SAMPLES),
        rowEdgeLift: new Float64Array(buf, OFF_ROW_EDGELIFT, TILE_HEIGHT_SAMPLES),
        cellTbl: new Float64Array(buf, OFF_CELL_TBL, CELL_TBL_FLOATS),
        outHeights: new Float32Array(buf, OFF_OUT_HEIGHTS, GRID_HEIGHT_COUNT),
        outMat: new Uint8Array(buf, OFF_OUT_MAT, GRID_MAT_COUNT),
        lastMacroSeed: null,
        lastMacroOct: 0,
        lastFbmSeed: null,
        lastFbmOct: 0,
        lastRidgedSeed: null,
        lastRidgedOct: 0,
        lastCellsS: -1,
        lastBandPhase: Number.NaN,
      };
    } catch {
      wasmUnavailable = true;
      return null;
    }
  }
  return cachedRuntime;
}

export interface VolcanicCalderaWasmTileOutput {
  readonly heights: Float32Array;
  readonly material: Uint8Array;
  readonly minH: number;
  readonly maxH: number;
}

function pow2Scale(exponent: number): number {
  let v = 1;
  for (let i = 0; i < exponent; i++) v *= 2;
  return v;
}

/**
 * Evaluates a complete `67x67` height + `65x65` material `volcanic-caldera-v1` tile using
 * the cached WAT/WASM kernel, or returns `null` so the caller executes pure TypeScript.
 */
export function evalVolcanicCalderaTileWasm(
  ctx: RingContext,
  step: number,
  wrappedTs: number,
  tu: number,
  safeOct: number,
  amp: number,
  cellsS: number,
): VolcanicCalderaWasmTileOutput | null {
  if (
    !Number.isInteger(cellsS) ||
    cellsS < 4 ||
    cellsS > MAX_CELLS_S ||
    !Number.isFinite(amp) ||
    !Number.isFinite(step) ||
    !Number.isFinite(wrappedTs) ||
    !Number.isFinite(tu)
  ) {
    return null;
  }

  const rt = getVolcanicCalderaTileRuntime(ctx, safeOct);
  if (rt === null) return null;

  const macroCount = ctx.builderOctaves.octaves;
  const macroScale = pow2Scale(Math.max(0, macroCount - 1));
  if (ctx.builderPeriodS * macroScale >= I32_SAFE_FLOOR_LIMIT) {
    return null;
  }

  const c = ctx.spec.circumferenceM;
  const invC = 1 / c;
  const baseSM = wrappedTs * step * TILE_BASE_M;
  const baseUM = tu * step * TILE_BASE_M;
  if (!Number.isFinite(baseSM) || !Number.isFinite(baseUM)) {
    return null;
  }

  const isCaps = ctx.spec.ends === 'caps';
  const radius =
    Number.isFinite(ctx.spec.radiusM) && ctx.spec.radiusM > 0 ? ctx.spec.radiusM : 3_259.5;
  const capEdgeAmp = isCaps ? clamp(radius * 0.036, 55, 240) : amp * 0.28;
  const oceanFrac = clamp(ctx.spec.oceanFraction, 0, 1);
  const riftWaterBias = (0.35 - oceanFrac) * amp * 0.25;
  const lakeSurfaceH = amp * 0.06;
  if (
    !Number.isFinite(capEdgeAmp) ||
    !Number.isFinite(riftWaterBias) ||
    !Number.isFinite(lakeSurfaceH)
  ) {
    return null;
  }

  // Guard i32.trunc_f64_s coordinates across all local octaves before entering WASM.
  if (safeOct > 0) {
    const localScale = pow2Scale(safeOct - 1);
    const maxAbsUM = Math.max(Math.abs(baseUM - step), Math.abs(baseUM + 65 * step));
    if (
      ctx.localOctaves.firstPeriodX * localScale >= I32_SAFE_FLOOR_LIMIT ||
      maxAbsUM * INV_LOCAL_CELL0 * localScale >= I32_SAFE_FLOOR_LIMIT
    ) {
      return null;
    }
  }

  if (rt.lastMacroSeed !== ctx.builderSeed || rt.lastMacroOct < macroCount) {
    for (let i = 0; i < macroCount; i++) {
      rt.octH0Macro[i] = octaveStartH0(ctx.builderSeed, i);
    }
    rt.lastMacroSeed = ctx.builderSeed;
    rt.lastMacroOct = macroCount;
  }
  if (safeOct > 0) {
    if (rt.lastFbmSeed !== ctx.fbmSeed || rt.lastFbmOct < safeOct) {
      for (let i = 0; i < safeOct; i++) {
        rt.octH0Fbm[i] = octaveStartH0(ctx.fbmSeed, i);
      }
      rt.lastFbmSeed = ctx.fbmSeed;
      rt.lastFbmOct = safeOct;
    }
    if (rt.lastRidgedSeed !== ctx.ridgedSeed || rt.lastRidgedOct < safeOct) {
      for (let i = 0; i < safeOct; i++) {
        rt.octH0Ridged[i] = octaveStartH0(ctx.ridgedSeed, i);
      }
      rt.lastRidgedSeed = ctx.ridgedSeed;
      rt.lastRidgedOct = safeOct;
    }
  }

  // Cache per-cell jitter & rimRadius (at most 20 * 6 = 120 cells on the entire ring).
  const bandPhase = ctx.builderBandPhase;
  if (rt.lastCellsS !== cellsS || rt.lastBandPhase !== bandPhase) {
    const cellTbl = rt.cellTbl;
    for (let cy = -1; cy <= 4; cy++) {
      const rowBase = (cy + 1) * cellsS;
      for (let wCx = 0; wCx < cellsS; wCx++) {
        const ptr = (rowBase + wCx) * 3;
        cellTbl[ptr] = 0.5 + 0.15 * dsin(wCx * 2.13 + cy * 3.71 + bandPhase);
        cellTbl[ptr + 1] = 0.5 + 0.15 * dcos(wCx * 1.79 - cy * 2.63 + bandPhase * 0.7);
        cellTbl[ptr + 2] = 0.25 + 0.03 * dsin(wCx * 1.37 + cy * 2.21);
      }
    }
    rt.lastCellsS = cellsS;
    rt.lastBandPhase = bandPhase;
  }

  const colSNorm = rt.colSNorm;
  const colMacroX = rt.colMacroX;
  const colLx = rt.colLx;
  const builderPeriodS = ctx.builderPeriodS;
  for (let col = 0; col < TILE_HEIGHT_SAMPLES; col++) {
    const sWrapM = floorMod(baseSM + (col - 1) * step, c);
    const sNorm = sWrapM * invC;
    colSNorm[col] = sNorm;
    colMacroX[col] = sNorm * builderPeriodS;
    colLx[col] = sWrapM * INV_LOCAL_CELL0;
  }

  const rowUNorm = rt.rowUNorm;
  const rowMacroY = rt.rowMacroY;
  const rowLy = rt.rowLy;
  const rowEdgeLift = rt.rowEdgeLift;
  const invHalfWidthM = ctx.invHalfWidthM;
  for (let row = 0; row < TILE_HEIGHT_SAMPLES; row++) {
    const uM = baseUM + (row - 1) * step;
    const uNorm = clamp(uM * invHalfWidthM, -1, 1);
    rowUNorm[row] = uNorm;
    rowMacroY[row] = uNorm * 2.8;
    rowLy[row] = uM * INV_LOCAL_CELL0;
    const absU = Math.abs(uNorm);
    rowEdgeLift[row] = absU <= 0.86 ? 0 : smoothstep(0.86, 1.0, absU) * capEdgeAmp;
  }

  const ids = ctx.materialIds;
  rt.exports.evalVolcanicCalderaTile(
    ctx.builderPeriodS,
    macroCount,
    ctx.builderOctaves.gain,
    ctx.localOctaves.firstPeriodX,
    safeOct,
    ctx.localOctaves.gain,
    amp,
    cellsS,
    riftWaterBias,
    lakeSurfaceH,
    ids.water,
    ids.rock,
    ids.sand,
    ids.grass,
    ids.snow,
  );

  return {
    heights: new Float32Array(rt.outHeights),
    material: new Uint8Array(rt.outMat),
    minH: rt.outMinMax[0] ?? 0,
    maxH: rt.outMinMax[1] ?? 0,
  };
}

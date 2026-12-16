// Lazy synchronous WebAssembly runtime for `volcanic-caldera-v1` (Refs #736, #2219).
// `volcanic-caldera-kernel.wasm` is strictly <= 4,096 bytes with zero imports and a static
// 2-page (128 KiB) memory so synchronous `new WebAssembly.Module` works on main threads,
// Web Workers, and Node without async setup, with transparent fallback to pure TS.
import { floorMod, TILE_BASE_M, TILE_HEIGHT_SAMPLES, TILE_MATERIAL_SAMPLES } from '@arcward/core';
import { clamp, dcos, dsin } from '@arcward/detmath';
import { LOCAL_CELL0_M, type RingContext, SEA_LEVEL_M } from '../../context/ring-context.ts';
import { createWasmIdleController } from '../../context/wasm-idle.ts';
import { VOLCANIC_CALDERA_KERNEL_WASM_B64 } from './bytes.ts';

export const VOLCANIC_CALDERA_WASM_MAX_BYTES = 4096;
export const VOLCANIC_CALDERA_WASM_MAX_PAGES = 2;

const INV_LOCAL_CELL0 = 1 / LOCAL_CELL0_M;
const GRADIENTS = 256;
const MAX_OCT = 16;
const MAX_CELLS_S = 20;
const CELL_ROWS = 6; // cy in [-1..4]
const MAX_WRAP_PERIOD = 0x8000_0000;
const MAX_SAFE_COORD = 1e12;

// Linear memory byte offsets (matching volcanic-caldera-kernel.wat).
const OFF_GX = 0;
const OFF_GY = 2048;
const OFF_H0_BUILDER = 4096;
const OFF_H0_LOCAL_FBM = 4160;
const OFF_H0_LOCAL_RIDGE = 4224;
const OFF_OUT_MINMAX = 4288;
const OFF_CELL_TBL = 4352;
const OFF_COL_SNORM = 7232;
const OFF_COL_MACRO_X = 7776;
const OFF_COL_LX = 8320;
const OFF_OUT_HEIGHTS = 14336;
const OFF_OUT_MAT = 122240;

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

export function decodeVolcanicCalderaWasmBase64(b64: string): Uint8Array<ArrayBuffer> {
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

interface VolcanicCalderaWasmExports {
  readonly mem: WebAssembly.Memory;
  evalVolcanicCalderaTile(
    step: number,
    baseUM: number,
    invHalfWidthM: number,
    amp: number,
    cellsS: number,
    riftWaterBias: number,
    lakeSurfaceH: number,
    isCaps: number,
    capLift: number,
    builderFirstPeriodX: number,
    builderOct: number,
    builderGain: number,
    localFirstPeriodX: number,
    localOct: number,
    localGain: number,
    seaLevelM: number,
    idWater: number,
    idSnow: number,
    idRock: number,
    idSand: number,
    idGrass: number,
  ): void;
}

export interface VolcanicCalderaWasmRuntime {
  readonly exports: VolcanicCalderaWasmExports;
  readonly cellTbl: Float64Array;
  readonly colSNorm: Float64Array;
  readonly colMacroX: Float64Array;
  readonly colLx: Float64Array;
  readonly outHeightsView: Float32Array;
  readonly outMatView: Uint8Array;
  readonly outMinMaxView: Float64Array;
  readonly h0Builder: Int32Array;
  readonly h0LocalFbm: Int32Array;
  readonly h0LocalRidge: Int32Array;
  builderSeed: number | null;
  builderOct: number;
  localFbmSeed: number | null;
  localRidgeSeed: number | null;
  localOct: number;
  cellCellsS: number;
  cellBandPhase: number;
}

export interface VolcanicCalderaTileWasmResult {
  readonly heights: Float32Array;
  readonly material: Uint8Array;
  readonly minH: number;
  readonly maxH: number;
}

let cachedBytes: Uint8Array<ArrayBuffer> | null = null;
let cachedModule: WebAssembly.Module | null = null;
let cachedRuntime: VolcanicCalderaWasmRuntime | null = null;
let disabledForTest = false;

const idleController = createWasmIdleController(() => {
  cachedRuntime = null;
});

export function disposeVolcanicCalderaWasmInstance(): void {
  idleController.dispose();
}

export function setVolcanicCalderaWasmDisabledForTest(disabled: boolean): void {
  disabledForTest = disabled;
}

export function resetVolcanicCalderaWasmForTest(): void {
  idleController.clear();
  cachedBytes = null;
  cachedModule = null;
  cachedRuntime = null;
}

export function getVolcanicCalderaWasmBytes(): Uint8Array<ArrayBuffer> {
  if (cachedBytes === null) {
    cachedBytes = decodeVolcanicCalderaWasmBase64(VOLCANIC_CALDERA_KERNEL_WASM_B64);
  }
  return cachedBytes;
}

export function getVolcanicCalderaWasmModule(): WebAssembly.Module | null {
  if (
    disabledForTest ||
    typeof WebAssembly === 'undefined' ||
    typeof WebAssembly.Module !== 'function'
  ) {
    return null;
  }
  if (cachedModule === null) {
    try {
      const bytes = getVolcanicCalderaWasmBytes();
      if (bytes.byteLength === 0 || bytes.byteLength > VOLCANIC_CALDERA_WASM_MAX_BYTES) {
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

function getOrCreateRuntime(): VolcanicCalderaWasmRuntime | null {
  if (disabledForTest) return null;
  if (cachedRuntime !== null) return cachedRuntime;
  const mod = getVolcanicCalderaWasmModule();
  if (!mod) return null;
  try {
    const inst = new WebAssembly.Instance(mod);
    const exports = inst.exports as unknown as VolcanicCalderaWasmExports;
    if (!exports.mem || typeof exports.evalVolcanicCalderaTile !== 'function') {
      return null;
    }
    const buf = exports.mem.buffer;
    if (buf.byteLength > VOLCANIC_CALDERA_WASM_MAX_PAGES * 65_536) {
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
      cellTbl: new Float64Array(buf, OFF_CELL_TBL, CELL_ROWS * MAX_CELLS_S * 3),
      colSNorm: new Float64Array(buf, OFF_COL_SNORM, TILE_HEIGHT_SAMPLES),
      colMacroX: new Float64Array(buf, OFF_COL_MACRO_X, TILE_HEIGHT_SAMPLES),
      colLx: new Float64Array(buf, OFF_COL_LX, TILE_HEIGHT_SAMPLES),
      outHeightsView: new Float32Array(buf, OFF_OUT_HEIGHTS, HEIGHT_COUNT),
      outMatView: new Uint8Array(buf, OFF_OUT_MAT, MAT_COUNT),
      outMinMaxView: new Float64Array(buf, OFF_OUT_MINMAX, 2),
      h0Builder: new Int32Array(buf, OFF_H0_BUILDER, MAX_OCT),
      h0LocalFbm: new Int32Array(buf, OFF_H0_LOCAL_FBM, MAX_OCT),
      h0LocalRidge: new Int32Array(buf, OFF_H0_LOCAL_RIDGE, MAX_OCT),
      builderSeed: null,
      builderOct: -1,
      localFbmSeed: null,
      localRidgeSeed: null,
      localOct: -1,
      cellCellsS: -1,
      cellBandPhase: Number.NaN,
    };
    return cachedRuntime;
  } catch {
    return null;
  }
}

export function getVolcanicCalderaTileRuntime(
  ctx: RingContext,
  safeOct: number,
  cellsS: number,
): VolcanicCalderaWasmRuntime | null {
  const rt = getOrCreateRuntime();
  if (!rt) return null;
  const bOct = ctx.builderOctaves.octaves;
  if (!Number.isInteger(bOct) || bOct < 1 || bOct > MAX_OCT) return null;
  if (!Number.isInteger(safeOct) || safeOct < 0 || safeOct > MAX_OCT) return null;
  if (!Number.isInteger(cellsS) || cellsS < 1 || cellsS > MAX_CELLS_S) return null;

  const bSeed = ctx.builderSeed | 0;
  if (rt.builderSeed !== bSeed || rt.builderOct !== bOct) {
    for (let i = 0; i < bOct; i++) rt.h0Builder[i] = octaveStartH0(bSeed, i);
    rt.builderSeed = bSeed;
    rt.builderOct = bOct;
  }

  const localFbmSeed = ctx.fbmSeed | 0;
  const localRidgeSeed = ctx.ridgedSeed | 0;
  if (
    rt.localFbmSeed !== localFbmSeed ||
    rt.localRidgeSeed !== localRidgeSeed ||
    rt.localOct !== safeOct
  ) {
    for (let i = 0; i < safeOct; i++) {
      rt.h0LocalFbm[i] = octaveStartH0(localFbmSeed, i);
      rt.h0LocalRidge[i] = octaveStartH0(localRidgeSeed, i);
    }
    rt.localFbmSeed = localFbmSeed;
    rt.localRidgeSeed = localRidgeSeed;
    rt.localOct = safeOct;
  }

  const bandPhase = ctx.builderBandPhase;
  if (rt.cellCellsS !== cellsS || rt.cellBandPhase !== bandPhase) {
    const tbl = rt.cellTbl;
    for (let cy = -1; cy <= 4; cy++) {
      const rowBase = (cy + 1) * MAX_CELLS_S;
      for (let wCx = 0; wCx < cellsS; wCx++) {
        const off = (rowBase + wCx) * 3;
        tbl[off] = 0.5 + 0.15 * dsin(wCx * 2.13 + cy * 3.71 + bandPhase);
        tbl[off + 1] = 0.5 + 0.15 * dcos(wCx * 1.79 - cy * 2.63 + bandPhase * 0.7);
        tbl[off + 2] = 0.25 + 0.03 * dsin(wCx * 1.37 + cy * 2.21);
      }
    }
    rt.cellCellsS = cellsS;
    rt.cellBandPhase = bandPhase;
  }

  return rt;
}

export function evalVolcanicCalderaTileWasm(
  ctx: RingContext,
  step: number,
  wrappedTs: number,
  tu: number,
  safeOct: number,
  amp: number,
  cellsS: number,
  riftWaterBias: number,
  lakeSurfaceH: number,
): VolcanicCalderaTileWasmResult | null {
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
    !Number.isInteger(cellsS) ||
    cellsS < 1 ||
    cellsS > MAX_CELLS_S ||
    !Number.isFinite(riftWaterBias) ||
    !Number.isFinite(lakeSurfaceH) ||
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

  const isCaps = ctx.spec.ends === 'caps' ? 1 : 0;
  const capLift = isCaps ? clamp(ctx.spec.radiusM * 0.036, 55, 240) : 0;
  if (!Number.isFinite(capLift)) return null;

  const rt = getVolcanicCalderaTileRuntime(ctx, safeOct, cellsS);
  if (!rt) return null;

  const invC = 1 / c;
  const { colSNorm, colMacroX, colLx } = rt;
  for (let col = 0; col < TILE_HEIGHT_SAMPLES; col++) {
    const sWrapM = floorMod(baseSM + (col - 1) * step, c);
    const sNorm = sWrapM * invC;
    colSNorm[col] = sNorm;
    colMacroX[col] = sNorm * ctx.builderPeriodS;
    colLx[col] = sWrapM * INV_LOCAL_CELL0;
  }

  const ids = ctx.materialIds;
  rt.exports.evalVolcanicCalderaTile(
    step,
    baseUM,
    ctx.invHalfWidthM,
    amp,
    cellsS,
    riftWaterBias,
    lakeSurfaceH,
    isCaps,
    capLift,
    bOct.firstPeriodX,
    bOct.octaves,
    bOct.gain,
    lOct.firstPeriodX,
    safeOct,
    lOct.gain,
    SEA_LEVEL_M,
    ids.water,
    ids.snow,
    ids.rock,
    ids.sand,
    ids.grass,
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

// Lazy synchronous WebAssembly runtime for `sea-stacks-v1` (Refs #736, #2219).
// `sea-stacks-kernel.wasm` is strictly <= 4,096 bytes with zero imports and a static
// 2-page (128 KiB) memory so synchronous `new WebAssembly.Module` works on main threads,
// Web Workers, and Node without async setup, with transparent fallback to pure TS.
import { floorMod, TILE_BASE_M, TILE_HEIGHT_SAMPLES, TILE_MATERIAL_SAMPLES } from '@arcward/core';
import { dcos, dsin } from '@arcward/detmath';
import { type RingContext, SEA_LEVEL_M } from '../../context/ring-context.ts';
import { createWasmIdleController } from '../../context/wasm-idle.ts';
import { SEA_STACKS_KERNEL_WASM_B64 } from './bytes.ts';

export const SEA_STACKS_WASM_MAX_BYTES = 4096;
export const SEA_STACKS_WASM_MAX_PAGES = 2;

const TWO_PI = 2 * Math.PI;
const INV_LOCAL_CELL0 = 1 / 4096;
const GRADIENTS = 256;
const MAX_OCT = 16;
const MAX_WRAP_PERIOD = 0x8000_0000;
const MAX_SAFE_COORD = 1e12;

// Linear memory byte offsets (matching sea-stacks-kernel.wat).
const OFF_GX = 0;
const OFF_GY = 2048;
const OFF_H0_BUILDER = 4096;
const OFF_H0_LOCAL = 4160;
const OFF_H0_BROAD = 4224;
const OFF_H0_RIDGE = 4288;
const OFF_OUT_MINMAX = 4352;
const OFF_COL_MACRO_X = 4416;
const OFF_COL_LX = 4960;
const OFF_COL_SX = 5504;
const OFF_COL_CHANNEL_WAVE = 6048;
const OFF_COL_COAST_OFFSET = 6592;
const OFF_OUT_HEIGHTS = 12544;
const OFF_OUT_MAT = 120448;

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

export function decodeSeaStacksWasmBase64(b64: string): Uint8Array<ArrayBuffer> {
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

interface SeaStacksWasmExports {
  mem: WebAssembly.Memory;
  evalSeaStacksTile(
    step: number,
    baseUM: number,
    invHalfWidthM: number,
    amp: number,
    stackPeriod: number,
    stackScaleU: number,
    baseBayBedH: number,
    builderPeriodS: number,
    builderOct: number,
    builderGain: number,
    localPeriodS: number,
    localOct: number,
    localGain: number,
    seaLevelM: number,
    idWater: number,
    idSand: number,
    idRock: number,
    idGrass: number,
  ): void;
}

export interface SeaStacksWasmRuntime {
  readonly exports: SeaStacksWasmExports;
  readonly colMacroX: Float64Array;
  readonly colLx: Float64Array;
  readonly colSx: Float64Array;
  readonly colChannelWave: Float64Array;
  readonly colCoastOffset: Float64Array;
  readonly outHeightsView: Float32Array;
  readonly outMatView: Uint8Array;
  readonly outMinMaxView: Float64Array;
  readonly h0BuilderView: Int32Array;
  readonly h0LocalView: Int32Array;
  readonly h0BroadView: Int32Array;
  readonly h0RidgeView: Int32Array;
  cachedBuilderSeed: number;
  cachedBuilderOct: number;
  cachedFbmSeed: number;
  cachedLocalOct: number;
  cachedRidgedSeed: number;
}

export interface SeaStacksTileWasmResult {
  readonly heights: Float32Array<ArrayBuffer>;
  readonly material: Uint8Array<ArrayBuffer>;
  readonly minH: number;
  readonly maxH: number;
}

let cachedBytes: Uint8Array<ArrayBuffer> | null = null;
let cachedModule: WebAssembly.Module | null = null;
let moduleLoadAttempted = false;
let cachedRuntime: SeaStacksWasmRuntime | null = null;
let runtimeLoadAttempted = false;
let testDisabled = false;
const idleController = createWasmIdleController(() => {
  cachedRuntime = null;
  runtimeLoadAttempted = false;
});

/** Releases the 2-page sea-stacks WASM instance while keeping the compiled Module cached. */
export function disposeSeaStacksWasm(): void {
  idleController.dispose();
}

/** Returns resident WASM linear memory bytes when instantiated, or `0` when idle/disposed. */
export function getSeaStacksWasmMemoryBytesForTest(): number {
  return cachedRuntime?.exports.mem.buffer.byteLength ?? 0;
}

export function getSeaStacksWasmBytes(): Uint8Array<ArrayBuffer> {
  if (!cachedBytes) {
    cachedBytes = decodeSeaStacksWasmBase64(SEA_STACKS_KERNEL_WASM_B64);
  }
  return cachedBytes;
}

export function getSeaStacksWasmModule(): WebAssembly.Module | null {
  if (testDisabled || typeof WebAssembly === 'undefined') return null;
  if (cachedModule) return cachedModule;
  if (moduleLoadAttempted) return null;
  moduleLoadAttempted = true;
  try {
    const bytes = getSeaStacksWasmBytes();
    const mod = new WebAssembly.Module(bytes);
    if (WebAssembly.Module.imports(mod).length !== 0) return null;
    cachedModule = mod;
    return cachedModule;
  } catch {
    return null;
  }
}

export function setSeaStacksWasmDisabledForTest(disabled: boolean): void {
  testDisabled = disabled;
}

export function resetSeaStacksWasmForTest(): void {
  idleController.clear();
  cachedBytes = null;
  cachedModule = null;
  moduleLoadAttempted = false;
  cachedRuntime = null;
  runtimeLoadAttempted = false;
}

function initRuntime(): SeaStacksWasmRuntime | null {
  if (testDisabled || typeof WebAssembly === 'undefined') return null;
  if (cachedRuntime) return cachedRuntime;
  if (runtimeLoadAttempted) return null;
  runtimeLoadAttempted = true;
  const mod = getSeaStacksWasmModule();
  if (!mod) return null;

  try {
    const instance = new WebAssembly.Instance(mod);
    const exports = instance.exports as unknown as SeaStacksWasmExports;
    const buf = exports.mem.buffer;
    if (buf.byteLength > SEA_STACKS_WASM_MAX_PAGES * 65_536) return null;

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
      colSx: new Float64Array(buf, OFF_COL_SX, TILE_HEIGHT_SAMPLES),
      colChannelWave: new Float64Array(buf, OFF_COL_CHANNEL_WAVE, TILE_HEIGHT_SAMPLES),
      colCoastOffset: new Float64Array(buf, OFF_COL_COAST_OFFSET, TILE_HEIGHT_SAMPLES),
      outHeightsView: new Float32Array(buf, OFF_OUT_HEIGHTS, HEIGHT_COUNT),
      outMatView: new Uint8Array(buf, OFF_OUT_MAT, MAT_COUNT),
      outMinMaxView: new Float64Array(buf, OFF_OUT_MINMAX, 2),
      h0BuilderView: new Int32Array(buf, OFF_H0_BUILDER, MAX_OCT),
      h0LocalView: new Int32Array(buf, OFF_H0_LOCAL, MAX_OCT),
      h0BroadView: new Int32Array(buf, OFF_H0_BROAD, MAX_OCT),
      h0RidgeView: new Int32Array(buf, OFF_H0_RIDGE, MAX_OCT),
      cachedBuilderSeed: Number.NaN,
      cachedBuilderOct: -1,
      cachedFbmSeed: Number.NaN,
      cachedLocalOct: -1,
      cachedRidgedSeed: Number.NaN,
    };
    return cachedRuntime;
  } catch {
    return null;
  }
}

export function getSeaStacksTileRuntime(
  ctx: RingContext,
  safeOct: number,
): SeaStacksWasmRuntime | null {
  const rt = initRuntime();
  if (!rt) return null;

  const bSeed = ctx.builderSeed | 0;
  const bOct = ctx.builderOctaves.octaves | 0;
  if (rt.cachedBuilderSeed !== bSeed || rt.cachedBuilderOct !== bOct) {
    for (let o = 0; o < bOct; o++) {
      rt.h0BuilderView[o] = octaveStartH0(bSeed, o);
    }
    rt.h0BroadView[0] = octaveStartH0((bSeed + 311) >>> 0, 0);
    rt.cachedBuilderSeed = bSeed;
    rt.cachedBuilderOct = bOct;
  }

  const fSeed = ctx.fbmSeed | 0;
  if (rt.cachedFbmSeed !== fSeed || rt.cachedLocalOct !== safeOct) {
    for (let o = 0; o < safeOct; o++) {
      rt.h0LocalView[o] = octaveStartH0(fSeed, o);
    }
    rt.cachedFbmSeed = fSeed;
    rt.cachedLocalOct = safeOct;
  }

  const rSeed = ctx.ridgedSeed | 0;
  if (rt.cachedRidgedSeed !== rSeed) {
    rt.h0RidgeView[0] = octaveStartH0(rSeed, 0);
    rt.cachedRidgedSeed = rSeed;
  }

  idleController.touch();
  return rt;
}

export function evalSeaStacksTileWasm(
  ctx: RingContext,
  step: number,
  wrappedTs: number,
  tu: number,
  safeOct: number,
  amp: number,
  stackPeriod: number,
  coveCount: number,
  baseBayBedH: number,
): SeaStacksTileWasmResult | null {
  if (testDisabled) return null;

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
    !Number.isInteger(stackPeriod) ||
    stackPeriod < 0 ||
    stackPeriod >= MAX_WRAP_PERIOD ||
    !Number.isFinite(coveCount) ||
    !Number.isFinite(baseBayBedH) ||
    !Number.isFinite(ctx.builderBandPhase) ||
    !Number.isFinite(ctx.builderPeriodS) ||
    ctx.builderPeriodS !== bOct.firstPeriodX ||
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

  const baseSM = wrappedTs * step * TILE_BASE_M;
  const baseUM = tu * step * TILE_BASE_M;
  if (
    !Number.isFinite(baseSM) ||
    !Number.isFinite(baseUM) ||
    Math.abs(baseSM) > MAX_SAFE_COORD ||
    Math.abs(baseUM) > MAX_SAFE_COORD
  ) {
    return null;
  }

  const invC = 1 / c;
  const stackScaleU = stackPeriod * invC;
  if (safeOct > 0) {
    const maxAbsU = Math.max(Math.abs(baseUM - step), Math.abs(baseUM + 65 * step));
    const maxAbsLy = maxAbsU * INV_LOCAL_CELL0;
    if (maxAbsLy * (1 << (safeOct - 1)) >= MAX_WRAP_PERIOD - 4) {
      return null;
    }
    if (maxAbsU * stackScaleU >= MAX_WRAP_PERIOD - 4) {
      return null;
    }
  }

  const rt = getSeaStacksTileRuntime(ctx, safeOct);
  if (!rt) return null;

  const { colMacroX, colLx, colSx, colChannelWave, colCoastOffset } = rt;
  for (let col = 0; col < TILE_HEIGHT_SAMPLES; col++) {
    const sWrapM = floorMod(baseSM + (col - 1) * step, c);
    const sNorm = sWrapM * invC;
    const covePhase = sNorm * TWO_PI * coveCount + ctx.builderBandPhase;
    colMacroX[col] = sNorm * ctx.builderPeriodS;
    colLx[col] = sWrapM * INV_LOCAL_CELL0;
    colSx[col] = sNorm * stackPeriod;
    colChannelWave[col] = 0.16 * dsin(covePhase) + 0.09 * dcos(covePhase * 0.5);
    colCoastOffset[col] = 0.07 * dcos(covePhase * 0.5 + 0.8) + 0.05 * dsin(covePhase - 0.4);
  }

  const ids = ctx.materialIds;
  rt.exports.evalSeaStacksTile(
    step,
    baseUM,
    ctx.invHalfWidthM,
    amp,
    stackPeriod,
    stackScaleU,
    baseBayBedH,
    bOct.firstPeriodX,
    bOct.octaves,
    bOct.gain,
    lOct.firstPeriodX,
    safeOct,
    lOct.gain,
    SEA_LEVEL_M,
    ids.water,
    ids.sand,
    ids.rock,
    ids.grass,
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

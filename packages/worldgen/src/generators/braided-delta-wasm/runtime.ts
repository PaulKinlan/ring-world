// Lazy synchronous WebAssembly runtime for `braided-delta-v1` (Refs #736).
// `braided-delta-kernel.wasm` is strictly <= 4,096 bytes with zero imports and a static
// 2-page (128 KiB) memory so synchronous `new WebAssembly.Module` works on main threads,
// Web Workers, and Node without async setup, with transparent fallback to pure TS.
import { floorMod, TILE_BASE_M, TILE_HEIGHT_SAMPLES, TILE_MATERIAL_SAMPLES } from '@arcward/core';
import { dcos, dsin } from '@arcward/detmath';
import type { RingContext } from '../../context/ring-context.ts';
import { createWasmIdleController } from '../../context/wasm-idle.ts';
import { BRAIDED_DELTA_KERNEL_WASM_B64 } from './bytes.ts';

export const BRAIDED_DELTA_WASM_MAX_PAGES = 2;

const TWO_PI = 2 * Math.PI;
const INV_LOCAL_CELL0 = 1 / 4096;
const GRADIENTS = 256;
const MAX_OCT = 16;
const MAX_WRAP_PERIOD = 0x8000_0000;
const MAX_SAFE_COORD = 1e14;
const MAX_TRIG_ARG = 1_000_000;

// Linear memory byte offsets (matching braided-delta-kernel.wat).
const OFF_GX = 0;
const OFF_GY = 2048;
const OFF_H0_BUILDER = 4096;
const OFF_H0_LOCAL = 4160;
const OFF_OUT_MINMAX = 4288;
const OFF_COL_MACRO_X = 4352;
const OFF_COL_LX = 4896;
const OFF_COL_PHASEA = 5440;
const OFF_COL_PHASEB = 6528;
const OFF_OUT_HEIGHTS = 85072;
const OFF_OUT_MAT = 103040;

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

export function decodeBraidedDeltaWasmBase64(b64: string): Uint8Array<ArrayBuffer> {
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

interface BraidedDeltaWasmExports {
  mem: WebAssembly.Memory;
  evalBraidedDeltaTile(
    step: number,
    baseUM: number,
    invHalfWidthM: number,
    uplandAmp: number,
    builderBandPhase: number,
    builderPeriodS: number,
    builderOct: number,
    builderGain: number,
    localPeriodS: number,
    localOct: number,
    localGain: number,
    idWater: number,
    idSand: number,
    idGrass: number,
    idRock: number,
  ): void;
}

export interface BraidedDeltaWasmRuntime {
  readonly exports: BraidedDeltaWasmExports;
  readonly colMacroX: Float64Array;
  readonly colLx: Float64Array;
  readonly colPhaseA: Float64Array;
  readonly colPhaseB: Float64Array;
  readonly outHeightsView: Float32Array;
  readonly outMatView: Uint8Array;
  readonly outMinMaxView: Float64Array;
  readonly h0Builder: Int32Array;
  readonly h0Local: Int32Array;
  builderSeed: number;
  builderOct: number;
  localSeed: number;
  localOct: number;
}

export interface BraidedDeltaTileWasmResult {
  readonly heights: Float32Array;
  readonly material: Uint8Array;
  readonly minH: number;
  readonly maxH: number;
}

let cachedBytes: Uint8Array<ArrayBuffer> | null = null;
let cachedModule: WebAssembly.Module | null = null;
let cachedRuntime: BraidedDeltaWasmRuntime | null = null;
let disabledForTest = false;

const idleController = createWasmIdleController(() => {
  cachedRuntime = null;
});

export function disposeBraidedDeltaWasmInstance(): void {
  idleController.dispose();
}

export function getBraidedDeltaWasmMemoryBytesForTest(): number {
  return cachedRuntime ? cachedRuntime.exports.mem.buffer.byteLength : 0;
}

export function setBraidedDeltaWasmDisabledForTest(disabled: boolean): void {
  disabledForTest = disabled;
}

export function resetBraidedDeltaWasmForTest(): void {
  idleController.clear();
  cachedBytes = null;
  cachedModule = null;
  cachedRuntime = null;
}

export function getBraidedDeltaWasmBytes(): Uint8Array<ArrayBuffer> {
  if (cachedBytes === null) {
    cachedBytes = decodeBraidedDeltaWasmBase64(BRAIDED_DELTA_KERNEL_WASM_B64);
  }
  return cachedBytes;
}

export function getBraidedDeltaWasmModule(): WebAssembly.Module | null {
  if (disabledForTest || typeof WebAssembly === 'undefined') return null;
  if (cachedModule === null) {
    try {
      cachedModule = new WebAssembly.Module(getBraidedDeltaWasmBytes());
    } catch {
      return null;
    }
  }
  return cachedModule;
}

function getOrCreateRuntime(): BraidedDeltaWasmRuntime | null {
  if (disabledForTest) return null;
  if (cachedRuntime !== null) {
    idleController.touch();
    return cachedRuntime;
  }
  const mod = getBraidedDeltaWasmModule();
  if (!mod) return null;
  try {
    const inst = new WebAssembly.Instance(mod);
    const exports = inst.exports as unknown as BraidedDeltaWasmExports;
    const buf = exports.mem.buffer;
    if (buf.byteLength > BRAIDED_DELTA_WASM_MAX_PAGES * 65_536) return null;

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
      colPhaseA: new Float64Array(buf, OFF_COL_PHASEA, TILE_HEIGHT_SAMPLES),
      colPhaseB: new Float64Array(buf, OFF_COL_PHASEB, TILE_HEIGHT_SAMPLES),
      outHeightsView: new Float32Array(buf, OFF_OUT_HEIGHTS, HEIGHT_COUNT),
      outMatView: new Uint8Array(buf, OFF_OUT_MAT, MAT_COUNT),
      outMinMaxView: new Float64Array(buf, OFF_OUT_MINMAX, 2),
      h0Builder: new Int32Array(buf, OFF_H0_BUILDER, MAX_OCT),
      h0Local: new Int32Array(buf, OFF_H0_LOCAL, MAX_OCT),
      builderSeed: 0,
      builderOct: -1,
      localSeed: 0,
      localOct: -1,
    };
    idleController.touch();
    return cachedRuntime;
  } catch {
    return null;
  }
}

export function getBraidedDeltaTileRuntime(
  ctx: RingContext,
  safeOct: number,
): BraidedDeltaWasmRuntime | null {
  const rt = getOrCreateRuntime();
  if (!rt) return null;
  const bOct = ctx.builderOctaves.octaves;
  if (!Number.isInteger(bOct) || bOct < 1 || bOct > MAX_OCT) return null;
  if (!Number.isInteger(safeOct) || safeOct < 0 || safeOct > MAX_OCT) return null;

  const bSeed = ctx.builderSeed | 0;
  if (rt.builderSeed !== bSeed || rt.builderOct !== bOct) {
    for (let i = 0; i < bOct; i++) {
      rt.h0Builder[i] = octaveStartH0(bSeed, i);
    }
    rt.builderSeed = bSeed;
    rt.builderOct = bOct;
  }

  const lSeed = ctx.fbmSeed | 0;
  if (rt.localSeed !== lSeed || rt.localOct !== safeOct) {
    for (let i = 0; i < safeOct; i++) {
      rt.h0Local[i] = octaveStartH0(lSeed, i);
    }
    rt.localSeed = lSeed;
    rt.localOct = safeOct;
  }

  return rt;
}

export function evalBraidedDeltaTileWasm(
  ctx: RingContext,
  step: number,
  wrappedTs: number,
  tu: number,
  safeOct: number,
  uplandAmp: number,
  braidCount: number,
): BraidedDeltaTileWasmResult | null {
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
    !Number.isFinite(uplandAmp) ||
    !Number.isFinite(braidCount) ||
    !Number.isFinite(ctx.builderBandPhase) ||
    Math.abs(ctx.builderBandPhase) > MAX_TRIG_ARG ||
    !Number.isFinite(ctx.builderPeriodS) ||
    bOct.lacunarity !== 2 ||
    bOct.firstPeriodY !== 0 ||
    !Number.isInteger(bOct.firstPeriodX) ||
    bOct.firstPeriodX < 0 ||
    bOct.firstPeriodX > MAX_WRAP_PERIOD ||
    !Number.isFinite(bOct.gain) ||
    bOct.gain <= 0 ||
    lOct.lacunarity !== 2 ||
    lOct.firstPeriodY !== 0 ||
    !Number.isInteger(lOct.firstPeriodX) ||
    lOct.firstPeriodX < 0 ||
    lOct.firstPeriodX > MAX_WRAP_PERIOD ||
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

  const rt = getBraidedDeltaTileRuntime(ctx, safeOct);
  if (!rt) return null;

  const invC = 1 / c;
  const { colMacroX, colLx, colPhaseA, colPhaseB } = rt;
  for (let col = 0; col < TILE_HEIGHT_SAMPLES; col++) {
    const sWrapM = floorMod(baseSM + (col - 1) * step, c);
    const sNorm = sWrapM * invC;
    colMacroX[col] = sNorm * ctx.builderPeriodS;
    colLx[col] = sWrapM * INV_LOCAL_CELL0;
    colPhaseA[col] = sNorm * TWO_PI * braidCount + ctx.builderBandPhase;
    colPhaseB[col] = sNorm * TWO_PI * (braidCount + 3) + ctx.builderBandPhase * 1.7 + 1.1;
  }

  const ids = ctx.materialIds;
  rt.exports.evalBraidedDeltaTile(
    step,
    baseUM,
    ctx.invHalfWidthM,
    uplandAmp,
    ctx.builderBandPhase,
    bOct.firstPeriodX,
    bOct.octaves,
    bOct.gain,
    lOct.firstPeriodX,
    safeOct,
    lOct.gain,
    ids.water,
    ids.sand,
    ids.grass,
    ids.rock,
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

// Lazy synchronous WebAssembly runtime for `redwood-calderas-v1` (Refs #736, #2219).
// `redwood-calderas-kernel.wasm` is strictly <= 4,096 bytes with zero imports and a static
// 2-page (128 KiB) memory so synchronous `new WebAssembly.Module` works on main threads,
// Web Workers, and Node without async setup, with transparent fallback to pure TS.
import { floorMod, TILE_BASE_M, TILE_HEIGHT_SAMPLES, TILE_MATERIAL_SAMPLES } from '@arcward/core';
import { dcos, dsin, smoothstep } from '@arcward/detmath';
import { type RingContext, SEA_LEVEL_M } from '../../context/ring-context.ts';
import { createWasmIdleController } from '../../context/wasm-idle.ts';
import { BAND_MULLION_HALF_PHASE, sampleWindowBand } from '../oneill-banded-v1.ts';
import { REDWOOD_CALDERAS_KERNEL_WASM_B64 } from './bytes.ts';

export const REDWOOD_CALDERAS_WASM_MAX_BYTES = 4096;
export const REDWOOD_CALDERAS_WASM_MAX_PAGES = 2;

const TWO_PI = 2 * Math.PI;
const INV_LOCAL_CELL0 = 1 / 4096;
const WINDOW_DECK_HEIGHT_M = -8.0;
const MULLION_RIB_HEIGHT_M = 2.5;
const LAND_SHOULDER_PHASE = 0.065;
const GRADIENTS = 256;
const MAX_OCT = 16;
const MAX_WRAP_PERIOD = 0x8000_0000;
const MAX_SAFE_COORD = 1e12;

// Linear memory byte offsets (matching redwood-calderas-kernel.wat).
const OFF_GX = 0;
const OFF_GY = 2048;
const OFF_H0_BUILDER = 4096;
const OFF_H0_LOCAL = 4160;
const OFF_H0_FLOOR = 4224;
const OFF_H0_RIDGE = 4288;
const OFF_OUT_MINMAX = 4352;
const OFF_COL_MACRO_X = 4416;
const OFF_COL_LX = 4960;
const OFF_COL_CX = 5504;
const OFF_COL_RING_WAVE = 6048;
const OFF_COL_CENTER_WAVE = 6592;
const OFF_COL_OPTB_VAL = 7136;
const OFF_OUT_HEIGHTS = 12544;
const OFF_OUT_MAT = 120448;
const OFF_COL_OPTB_FLAGS = 124736;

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

export function decodeRedwoodCalderasWasmBase64(b64: string): Uint8Array<ArrayBuffer> {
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

interface RedwoodCalderasWasmExports {
  readonly mem: WebAssembly.Memory;
  evalRedwoodCalderasTile(
    step: number,
    baseUM: number,
    invHalfWidthM: number,
    amp: number,
    cPeriod: number,
    cScaleU: number,
    baseLakeBedH: number,
    builderPeriodS: number,
    builderOct: number,
    builderGain: number,
    localPeriodS: number,
    localOct: number,
    localGain: number,
    seaLevelM: number,
    optBActive: number,
    idWater: number,
    idSand: number,
    idRock: number,
    idGrass: number,
    idFoundation: number,
  ): void;
}

export interface RedwoodCalderasWasmRuntime {
  readonly exports: RedwoodCalderasWasmExports;
  readonly colMacroX: Float64Array;
  readonly colLx: Float64Array;
  readonly colCx: Float64Array;
  readonly colRingWave: Float64Array;
  readonly colCenterWave: Float64Array;
  readonly colOptBVal: Float64Array;
  readonly colOptBFlags: Uint8Array;
  readonly h0Builder: Int32Array;
  readonly h0Local: Int32Array;
  readonly h0Floor: Int32Array;
  readonly h0Ridge: Int32Array;
  readonly outHeightsView: Float32Array;
  readonly outMatView: Uint8Array;
  readonly outMinMaxView: Float64Array;
  builderSeed: number;
  builderOct: number;
  localSeed: number;
  localOct: number;
  floorSeed: number;
  ridgedSeed: number;
}

export interface RedwoodCalderasTileWasmResult {
  readonly heights: Float32Array;
  readonly material: Uint8Array;
  readonly minH: number;
  readonly maxH: number;
}

let cachedBytes: Uint8Array<ArrayBuffer> | null = null;
let cachedModule: WebAssembly.Module | null = null;
let cachedRuntime: RedwoodCalderasWasmRuntime | null = null;
let wasmDisabledForTest = false;
let wasmInitFailed = false;

const idleController = createWasmIdleController(() => {
  cachedRuntime = null;
});

/** Releases the resident WASM instance & linear memory when idle; preserves compiled Module. */
export function disposeRedwoodCalderasWasm(): void {
  idleController.dispose();
}

/** Returns resident WASM linear memory bytes when instantiated, or `0` when idle/disposed. */
export function getRedwoodCalderasWasmMemoryBytesForTest(): number {
  return cachedRuntime === null ? 0 : cachedRuntime.exports.mem.buffer.byteLength;
}

export function getRedwoodCalderasWasmBytes(): Uint8Array<ArrayBuffer> {
  if (cachedBytes === null) {
    cachedBytes = decodeRedwoodCalderasWasmBase64(REDWOOD_CALDERAS_KERNEL_WASM_B64);
  }
  return cachedBytes;
}

export function getRedwoodCalderasWasmModule(): WebAssembly.Module | null {
  if (wasmDisabledForTest || wasmInitFailed) return null;
  if (cachedModule === null) {
    try {
      const bytes = getRedwoodCalderasWasmBytes();
      if (bytes.byteLength === 0 || bytes.byteLength > REDWOOD_CALDERAS_WASM_MAX_BYTES) {
        wasmInitFailed = true;
        return null;
      }
      const mod = new WebAssembly.Module(bytes);
      if (WebAssembly.Module.imports(mod).length !== 0) {
        wasmInitFailed = true;
        return null;
      }
      cachedModule = mod;
    } catch {
      wasmInitFailed = true;
      return null;
    }
  }
  return cachedModule;
}

export function setRedwoodCalderasWasmDisabledForTest(disabled: boolean): void {
  wasmDisabledForTest = disabled;
}

export function resetRedwoodCalderasWasmForTest(): void {
  idleController.clear();
  cachedBytes = null;
  cachedModule = null;
  cachedRuntime = null;
  wasmInitFailed = false;
}

function getOrCreateRuntime(): RedwoodCalderasWasmRuntime | null {
  if (wasmDisabledForTest || wasmInitFailed) return null;
  if (cachedRuntime !== null) return cachedRuntime;
  const mod = getRedwoodCalderasWasmModule();
  if (mod === null) return null;
  try {
    const inst = new WebAssembly.Instance(mod);
    const exports = inst.exports as unknown as RedwoodCalderasWasmExports;
    const buf = exports.mem.buffer;
    const gx = new Float64Array(buf, OFF_GX, GRADIENTS);
    const gy = new Float64Array(buf, OFF_GY, GRADIENTS);
    for (let i = 0; i < GRADIENTS; i++) {
      const a = (i / GRADIENTS) * TWO_PI;
      gx[i] = dcos(a) * Math.SQRT2;
      gy[i] = dsin(a) * Math.SQRT2;
    }
    cachedRuntime = {
      exports,
      colMacroX: new Float64Array(buf, OFF_COL_MACRO_X, TILE_HEIGHT_SAMPLES),
      colLx: new Float64Array(buf, OFF_COL_LX, TILE_HEIGHT_SAMPLES),
      colCx: new Float64Array(buf, OFF_COL_CX, TILE_HEIGHT_SAMPLES),
      colRingWave: new Float64Array(buf, OFF_COL_RING_WAVE, TILE_HEIGHT_SAMPLES),
      colCenterWave: new Float64Array(buf, OFF_COL_CENTER_WAVE, TILE_HEIGHT_SAMPLES),
      colOptBVal: new Float64Array(buf, OFF_COL_OPTB_VAL, TILE_HEIGHT_SAMPLES),
      colOptBFlags: new Uint8Array(buf, OFF_COL_OPTB_FLAGS, TILE_HEIGHT_SAMPLES),
      h0Builder: new Int32Array(buf, OFF_H0_BUILDER, MAX_OCT),
      h0Local: new Int32Array(buf, OFF_H0_LOCAL, MAX_OCT),
      h0Floor: new Int32Array(buf, OFF_H0_FLOOR, MAX_OCT),
      h0Ridge: new Int32Array(buf, OFF_H0_RIDGE, MAX_OCT),
      outHeightsView: new Float32Array(buf, OFF_OUT_HEIGHTS, HEIGHT_COUNT),
      outMatView: new Uint8Array(buf, OFF_OUT_MAT, MAT_COUNT),
      outMinMaxView: new Float64Array(buf, OFF_OUT_MINMAX, 2),
      builderSeed: Number.NaN,
      builderOct: -1,
      localSeed: Number.NaN,
      localOct: -1,
      floorSeed: Number.NaN,
      ridgedSeed: Number.NaN,
    };
    return cachedRuntime;
  } catch {
    wasmInitFailed = true;
    return null;
  }
}

export function getRedwoodCalderasTileRuntime(
  ctx: RingContext,
  safeOct: number,
): RedwoodCalderasWasmRuntime | null {
  const rt = getOrCreateRuntime();
  if (rt === null) return null;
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

  const floorSeed = ((ctx.builderSeed + 709) >>> 0) | 0;
  if (rt.floorSeed !== floorSeed) {
    rt.h0Floor[0] = octaveStartH0(floorSeed, 0);
    rt.floorSeed = floorSeed;
  }

  const rSeed = ctx.ridgedSeed | 0;
  if (rt.ridgedSeed !== rSeed) {
    rt.h0Ridge[0] = octaveStartH0(rSeed, 0);
    rt.ridgedSeed = rSeed;
  }

  idleController.touch();
  return rt;
}

export function evalRedwoodCalderasTileWasm(
  ctx: RingContext,
  step: number,
  wrappedTs: number,
  tu: number,
  safeOct: number,
  amp: number,
  cPeriod: number,
  basinCount: number,
  baseLakeBedH: number,
): RedwoodCalderasTileWasmResult | null {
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
    !Number.isInteger(cPeriod) ||
    cPeriod < 0 ||
    cPeriod > MAX_WRAP_PERIOD ||
    !Number.isFinite(basinCount) ||
    !Number.isFinite(baseLakeBedH) ||
    !Number.isFinite(ctx.builderBandPhase) ||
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

  const rt = getRedwoodCalderasTileRuntime(ctx, safeOct);
  if (!rt) return null;

  const invC = 1 / c;
  const cScaleU = cPeriod * invC;
  const { colMacroX, colLx, colCx, colRingWave, colCenterWave, colOptBVal, colOptBFlags } = rt;
  let optBActive = 0;
  for (let col = 0; col < TILE_HEIGHT_SAMPLES; col++) {
    const sWrapM = floorMod(baseSM + (col - 1) * step, c);
    const sNorm = sWrapM * invC;
    const basinPhase = sNorm * TWO_PI * basinCount + ctx.builderBandPhase;
    colMacroX[col] = sNorm * ctx.builderPeriodS;
    colLx[col] = sWrapM * INV_LOCAL_CELL0;
    colCx[col] = sNorm * cPeriod;
    colRingWave[col] = (0.5 - 0.5 * dcos(basinPhase)) * 0.92;
    colCenterWave[col] = 0.2 * dsin(basinPhase * 0.5);
    const wb = sampleWindowBand(ctx.spec, sWrapM);
    if (wb.active) {
      optBActive = 1;
      const mullionMask = 1 - smoothstep(0, BAND_MULLION_HALF_PHASE, wb.edgeDistancePhase);
      if (wb.isWindow) {
        colOptBFlags[col] = 1 | (mullionMask > 0.35 ? 2 : 0);
        colOptBVal[col] =
          WINDOW_DECK_HEIGHT_M + mullionMask * (MULLION_RIB_HEIGHT_M - WINDOW_DECK_HEIGHT_M);
      } else {
        colOptBFlags[col] = mullionMask > 0.45 ? 2 : 0;
        colOptBVal[col] = smoothstep(
          BAND_MULLION_HALF_PHASE,
          LAND_SHOULDER_PHASE,
          wb.edgeDistancePhase,
        );
      }
    } else {
      colOptBFlags[col] = 0;
      colOptBVal[col] = 1;
    }
  }

  const ids = ctx.materialIds;
  rt.exports.evalRedwoodCalderasTile(
    step,
    baseUM,
    ctx.invHalfWidthM,
    amp,
    cPeriod,
    cScaleU,
    baseLakeBedH,
    bOct.firstPeriodX,
    bOct.octaves,
    bOct.gain,
    lOct.firstPeriodX,
    safeOct,
    lOct.gain,
    SEA_LEVEL_M,
    optBActive,
    ids.water,
    ids.sand,
    ids.rock,
    ids.grass,
    ids.foundation,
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

// Lazy synchronous WebAssembly runtime for @arcward/worldgen `alpine-fjord-v1`
// tile generator (Paul Request #13, Refs #736, #2219).
//
// `alpine-fjord-kernel.wasm` is <= 4,096 bytes with zero WASM imports and static 2-page
// linear memory (131,072 bytes, zero memory.grow), so `new WebAssembly.Module` and
// `new WebAssembly.Instance(mod, {})` run synchronously on main threads, Web Workers,
// and Node without async public APIs. Environments disallowing dynamic Wasm compilation
// (or missing global `WebAssembly`) fall back transparently to pure TypeScript.
import { floorMod, TILE_BASE_M, TILE_HEIGHT_SAMPLES, TILE_MATERIAL_SAMPLES } from '@arcward/core';
import { clamp, dcos, dsin, smoothstep } from '@arcward/detmath';
import type { RingContext } from '../../context/ring-context.ts';
import { LOCAL_CELL0_M } from '../../context/ring-context.ts';
import { ALPINE_FJORD_KERNEL_WASM_B64 } from './bytes.ts';

export const ALPINE_FJORD_WASM_MAX_OCTAVES = 32;
export const ALPINE_FJORD_WASM_MAX_PAGES = 2;

const TWO_PI = 2 * Math.PI;
const INV_LOCAL_CELL0 = 1 / LOCAL_CELL0_M;

// xxHash32 constants matching packages/noise/src/hash.ts bit-for-bit.
const P2 = 0x85eb_ca77;
const P3 = 0xc2b2_ae3d;
const P4 = 0x27d4_eb2f;
const P5 = 0x1656_67b1;
const OCTAVE_TAG = 0x6f63_7476;

// Memory offsets matching alpine-fjord-kernel.wat (2 pages = 131,072 bytes).
const OFF_GX = 0;
const OFF_GY = 2048;
const OFF_OCT_H0_BUILDER = 4096;
const OFF_OCT_H0_FBM = 4224;
const OFF_OCT_H0_RIDGED = 4352;
const OFF_OUT_MINMAX = 4480;
const OFF_COL_SINLETS = 4544;
const OFF_COL_MACRO_X = 5080;
const OFF_COL_LX = 5616;
const OFF_COL_SOUND_WAVE = 6152;
const OFF_COL_CIRQUE_COS_S = 6688;
const OFF_ROW_UNORM = 7224;
const OFF_ROW_MACRO_Y = 7760;
const OFF_ROW_LY = 8296;
const OFF_ROW_WARP = 8832;
const OFF_ROW_ARM_REACH = 9368;
const OFF_ROW_EDGE_LIFT = 9904;
const OFF_ROW_CIRQUE_COS_U = 10440;
const OFF_OUT_MAT = 13696;
const OFF_OUT_HEIGHTS = 92160;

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
export function decodeAlpineFjordWasmBase64(b64: string): Uint8Array<ArrayBuffer> {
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

export interface AlpineFjordKernelExports {
  readonly mem: WebAssembly.Memory;
  evalAlpineFjordTile(
    builderPeriodS: number,
    builderOct: number,
    builderGain: number,
    builderNorm: number,
    localPeriodS: number,
    localOct: number,
    localGain: number,
    localNorm: number,
    amp: number,
    invInletHalfWidth: number,
    idWater: number,
    idSand: number,
    idGrass: number,
    idRock: number,
    idSnow: number,
  ): void;
}

export interface AlpineFjordTileRuntime {
  readonly exports: AlpineFjordKernelExports;
  readonly octH0Builder: Int32Array;
  readonly octH0Fbm: Int32Array;
  readonly octH0Ridged: Int32Array;
  readonly outMinMax: Float64Array;
  readonly colSInlets: Float64Array;
  readonly colMacroX: Float64Array;
  readonly colLx: Float64Array;
  readonly colSoundWave: Float64Array;
  readonly colCirqueCosS: Float64Array;
  readonly rowUNorm: Float64Array;
  readonly rowMacroY: Float64Array;
  readonly rowLy: Float64Array;
  readonly rowWarp: Float64Array;
  readonly rowArmReach: Float64Array;
  readonly rowEdgeLift: Float64Array;
  readonly rowCirqueCosU: Float64Array;
  readonly outHeights: Float32Array;
  readonly outMat: Uint8Array;
  lastBuilderSeed: number | null;
  lastBuilderOct: number;
  lastFbmSeed: number | null;
  lastFbmOct: number;
  lastRidgedSeed: number | null;
  lastRidgedOct: number;
}

let cachedBytes: Uint8Array<ArrayBuffer> | null = null;
let cachedModule: WebAssembly.Module | null = null;
let cachedRuntime: AlpineFjordTileRuntime | null = null;
let wasmUnavailable = false;
let forceTsFallback = false;

/** Returns the raw compiled `alpine-fjord-kernel.wasm` bytes (<= 4,096 bytes). */
export function getAlpineFjordWasmBytes(): Uint8Array<ArrayBuffer> {
  if (cachedBytes === null) cachedBytes = decodeAlpineFjordWasmBase64(ALPINE_FJORD_KERNEL_WASM_B64);
  return cachedBytes;
}

/** Compiles and caches the synchronous WebAssembly module, or returns null if unavailable. */
export function getAlpineFjordWasmModule(): WebAssembly.Module | null {
  if (forceTsFallback || wasmUnavailable || typeof WebAssembly === 'undefined') return null;
  if (cachedModule !== null) return cachedModule;
  try {
    cachedModule = new WebAssembly.Module(getAlpineFjordWasmBytes());
    return cachedModule;
  } catch {
    wasmUnavailable = true;
    return null;
  }
}

/** Forces pure-TypeScript fallback (`true`) or restores default WASM dispatch (`false`). */
export function setAlpineFjordWasmDisabledForTest(disabled: boolean): void {
  forceTsFallback = disabled;
}

/** Resets cached WASM module and instance state (for tests verifying fallback and lazy init). */
export function resetAlpineFjordWasmForTest(): void {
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

/** Lazily constructs and caches the `AlpineFjordTileRuntime`, or returns null when unavailable. */
export function getAlpineFjordTileRuntime(
  ctx: RingContext,
  safeLocalOct: number,
): AlpineFjordTileRuntime | null {
  if (forceTsFallback || wasmUnavailable || typeof WebAssembly === 'undefined') return null;
  const builderOct = ctx.builderOctaves;
  const localOct = ctx.localOctaves;
  if (
    builderOct.firstPeriodY !== 0 ||
    builderOct.lacunarity !== 2 ||
    !Number.isInteger(builderOct.octaves) ||
    builderOct.octaves < 1 ||
    builderOct.octaves > ALPINE_FJORD_WASM_MAX_OCTAVES ||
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
    localOct.firstPeriodX !== ctx.localPeriodS ||
    safeLocalOct < 0 ||
    safeLocalOct > ALPINE_FJORD_WASM_MAX_OCTAVES ||
    !Number.isFinite(ctx.spec.circumferenceM) ||
    !(ctx.spec.circumferenceM > 0) ||
    !Number.isFinite(ctx.invHalfWidthM) ||
    !(ctx.invHalfWidthM > 0)
  ) {
    return null;
  }

  if (cachedRuntime === null) {
    const mod = getAlpineFjordWasmModule();
    if (mod === null) return null;
    try {
      const inst = new WebAssembly.Instance(mod, {});
      const exports = inst.exports as unknown as AlpineFjordKernelExports;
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
        octH0Builder: new Int32Array(buf, OFF_OCT_H0_BUILDER, ALPINE_FJORD_WASM_MAX_OCTAVES),
        octH0Fbm: new Int32Array(buf, OFF_OCT_H0_FBM, ALPINE_FJORD_WASM_MAX_OCTAVES),
        octH0Ridged: new Int32Array(buf, OFF_OCT_H0_RIDGED, ALPINE_FJORD_WASM_MAX_OCTAVES),
        outMinMax: new Float64Array(buf, OFF_OUT_MINMAX, 2),
        colSInlets: new Float64Array(buf, OFF_COL_SINLETS, TILE_HEIGHT_SAMPLES),
        colMacroX: new Float64Array(buf, OFF_COL_MACRO_X, TILE_HEIGHT_SAMPLES),
        colLx: new Float64Array(buf, OFF_COL_LX, TILE_HEIGHT_SAMPLES),
        colSoundWave: new Float64Array(buf, OFF_COL_SOUND_WAVE, TILE_HEIGHT_SAMPLES),
        colCirqueCosS: new Float64Array(buf, OFF_COL_CIRQUE_COS_S, TILE_HEIGHT_SAMPLES),
        rowUNorm: new Float64Array(buf, OFF_ROW_UNORM, TILE_HEIGHT_SAMPLES),
        rowMacroY: new Float64Array(buf, OFF_ROW_MACRO_Y, TILE_HEIGHT_SAMPLES),
        rowLy: new Float64Array(buf, OFF_ROW_LY, TILE_HEIGHT_SAMPLES),
        rowWarp: new Float64Array(buf, OFF_ROW_WARP, TILE_HEIGHT_SAMPLES),
        rowArmReach: new Float64Array(buf, OFF_ROW_ARM_REACH, TILE_HEIGHT_SAMPLES),
        rowEdgeLift: new Float64Array(buf, OFF_ROW_EDGE_LIFT, TILE_HEIGHT_SAMPLES),
        rowCirqueCosU: new Float64Array(buf, OFF_ROW_CIRQUE_COS_U, TILE_HEIGHT_SAMPLES),
        outHeights: new Float32Array(buf, OFF_OUT_HEIGHTS, GRID_HEIGHT_COUNT),
        outMat: new Uint8Array(buf, OFF_OUT_MAT, GRID_MAT_COUNT),
        lastBuilderSeed: null,
        lastBuilderOct: 0,
        lastFbmSeed: null,
        lastFbmOct: 0,
        lastRidgedSeed: null,
        lastRidgedOct: 0,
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
    const rSeed = ctx.ridgedSeed | 0;
    if (rt.lastRidgedSeed !== rSeed || rt.lastRidgedOct < safeLocalOct) {
      for (let i = 0; i < safeLocalOct; i++) {
        rt.octH0Ridged[i] = octaveStartH0(rSeed, i);
      }
      rt.lastRidgedSeed = rSeed;
      rt.lastRidgedOct = safeLocalOct;
    }
  }
  return rt;
}

/**
 * Evaluates a full 67x67 `alpine-fjord-v1` tile heightfield and 65x65 material grid via
 * `alpine-fjord-kernel.wasm`, returning standalone buffers or `null` when falling back to TS.
 */
export function evalAlpineFjordTileWasm(
  ctx: RingContext,
  step: number,
  wrappedTs: number,
  tu: number,
  safeLocalOct: number,
  amp: number,
  inlets: number,
  invInletHalfWidth: number,
  edgeLiftFn: (ctx: RingContext, uNorm: number, amp: number) => number,
): {
  heights: Float32Array;
  material: Uint8Array;
  minH: number;
  maxH: number;
} | null {
  if (
    !Number.isFinite(amp) ||
    !Number.isFinite(inlets) ||
    !Number.isFinite(invInletHalfWidth) ||
    !Number.isFinite(ctx.builderBandPhase)
  ) {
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

  const rt = getAlpineFjordTileRuntime(ctx, safeLocalOct);
  if (rt === null) return null;

  const c = ctx.spec.circumferenceM;
  const invC = 1 / c;
  for (let col = 0; col < TILE_HEIGHT_SAMPLES; col++) {
    const sWrapM = floorMod(baseSM + (col - 1) * step, c);
    const sNorm = sWrapM * invC;
    rt.colSInlets[col] = sNorm * inlets;
    rt.colMacroX[col] = sNorm * ctx.builderPeriodS;
    rt.colLx[col] = sWrapM * INV_LOCAL_CELL0;
    rt.colSoundWave[col] = 0.14 * dsin(sNorm * TWO_PI * 3 + ctx.builderBandPhase);
    rt.colCirqueCosS[col] = dcos(sNorm * TWO_PI * inlets * 2 + 1.1);
  }
  for (let row = 0; row < TILE_HEIGHT_SAMPLES; row++) {
    const uM = baseUM + (row - 1) * step;
    const uNorm = clamp(uM * ctx.invHalfWidthM, -1, 1);
    const lift = edgeLiftFn(ctx, uNorm, amp);
    if (!Number.isFinite(lift)) return null;
    rt.rowUNorm[row] = uNorm;
    rt.rowMacroY[row] = uNorm * 3.2;
    rt.rowLy[row] = uM * INV_LOCAL_CELL0;
    rt.rowWarp[row] = 0.36 * dsin(uNorm * TWO_PI * 1.5 + ctx.builderBandPhase);
    rt.rowArmReach[row] = 1 - smoothstep(0.68, 0.94, Math.abs(uNorm));
    rt.rowEdgeLift[row] = lift;
    rt.rowCirqueCosU[row] = dcos(uNorm * TWO_PI * 2.5);
  }

  const builderGain = ctx.builderOctaves.gain;
  const builderNorm = sumOctaveNorm(builderGain, ctx.builderOctaves.octaves);
  const localGain = ctx.localOctaves.gain;
  const localNorm = safeLocalOct > 0 ? sumOctaveNorm(localGain, safeLocalOct) : 1;
  if (
    !Number.isFinite(builderNorm) ||
    !(builderNorm > 0) ||
    !Number.isFinite(localNorm) ||
    !(localNorm > 0)
  ) {
    return null;
  }

  const ids = ctx.materialIds;
  rt.exports.evalAlpineFjordTile(
    ctx.builderPeriodS,
    ctx.builderOctaves.octaves,
    builderGain,
    builderNorm,
    ctx.localPeriodS,
    safeLocalOct,
    localGain,
    localNorm,
    amp,
    invInletHalfWidth,
    ids.water,
    ids.sand,
    ids.grass,
    ids.rock,
    ids.snow,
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

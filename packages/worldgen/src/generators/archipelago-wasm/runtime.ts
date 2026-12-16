// Lazy synchronous WebAssembly runtime for @arcward/worldgen `archipelago-v1`
// tile generator (Paul Request #13, Refs #736, #2219).
//
// `archipelago-kernel.wasm` is <= 4,096 bytes with zero WASM imports and static 2-page
// linear memory (131,072 bytes, zero memory.grow), so `new WebAssembly.Module` and
// `new WebAssembly.Instance(mod, {})` run synchronously on main threads, Web Workers,
// and Node without async public APIs. Environments disallowing dynamic Wasm compilation
// (or missing global `WebAssembly`) fall back transparently to pure TypeScript.
import { floorMod, TILE_BASE_M, TILE_HEIGHT_SAMPLES, TILE_MATERIAL_SAMPLES } from '@arcward/core';
import { clamp, dcos, dsin } from '@arcward/detmath';
import type { RingContext } from '../../context/ring-context.ts';
import { LOCAL_CELL0_M } from '../../context/ring-context.ts';
import { createWasmIdleController } from '../../context/wasm-idle.ts';
import { ARCHIPELAGO_KERNEL_WASM_B64 } from './bytes.ts';

export const ARCHIPELAGO_WASM_MAX_OCTAVES = 32;
export const ARCHIPELAGO_WASM_MAX_PAGES = 2;

const INV_LOCAL_CELL0 = 1 / LOCAL_CELL0_M;
const CHAIN_SEED_XOR = 0x2c1b_3c6d;
const CHAIN_OCTAVES = 3;

// xxHash32 constants matching packages/noise/src/hash.ts bit-for-bit.
const P2 = 0x85eb_ca77;
const P3 = 0xc2b2_ae3d;
const P4 = 0x27d4_eb2f;
const P5 = 0x1656_67b1;
const OCTAVE_TAG = 0x6f63_7476;

// Memory offsets matching archipelago-kernel.wat (2 pages = 131,072 bytes).
const OFF_GX = 0;
const OFF_GY = 2048;
const OFF_OCT_H0_CHAIN = 4096;
const OFF_OCT_H0_FBM = 4224;
const OFF_OCT_H0_RIDGED = 4352;
const OFF_OUT_MINMAX = 4480;
const OFF_COL_SWRAP = 4544;
const OFF_COL_LX = 5080;
const OFF_ROW_UM = 5616;
const OFF_ROW_LY = 6152;
const OFF_ROW_BOUNDRISE = 6688;
const OFF_OUT_HEIGHTS = 86016;
const OFF_OUT_MAT = 104448;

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
export function decodeArchipelagoWasmBase64(b64: string): Uint8Array<ArrayBuffer> {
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

export interface ArchipelagoKernelExports {
  readonly mem: WebAssembly.Memory;
  evalArchipelagoTile(
    localPeriodS: number,
    localOct: number,
    localGain: number,
    localNorm: number,
    peakScaleM: number,
    builderSeed: number,
    idWater: number,
    idSand: number,
    idGrass: number,
    idRock: number,
    idSnow: number,
  ): void;
}

export interface ArchipelagoTileRuntime {
  readonly exports: ArchipelagoKernelExports;
  readonly octH0Chain: Int32Array;
  readonly octH0Fbm: Int32Array;
  readonly octH0Ridged: Int32Array;
  readonly outMinMax: Float64Array;
  readonly colSWrap: Float64Array;
  readonly colLx: Float64Array;
  readonly rowUM: Float64Array;
  readonly rowLy: Float64Array;
  readonly rowBoundRise: Float64Array;
  readonly outHeights: Float32Array;
  readonly outMat: Uint8Array;
  lastChainSeed: number | null;
  lastFbmSeed: number | null;
  lastFbmOct: number;
  lastRidgedSeed: number | null;
  lastRidgedOct: number;
}

let cachedBytes: Uint8Array<ArrayBuffer> | null = null;
let cachedModule: WebAssembly.Module | null = null;
let cachedRuntime: ArchipelagoTileRuntime | null = null;
let wasmUnavailable = false;
let forceTsFallback = false;

const idleController = createWasmIdleController(() => {
  cachedRuntime = null;
});

export function disposeArchipelagoWasmInstance(): void {
  idleController.dispose();
}

/** Returns the raw compiled `archipelago-kernel.wasm` bytes (<= 4,096 bytes). */
export function getArchipelagoWasmBytes(): Uint8Array<ArrayBuffer> {
  if (cachedBytes === null) cachedBytes = decodeArchipelagoWasmBase64(ARCHIPELAGO_KERNEL_WASM_B64);
  return cachedBytes;
}

/** Compiles and caches the synchronous WebAssembly module, or returns null if unavailable. */
export function getArchipelagoWasmModule(): WebAssembly.Module | null {
  if (forceTsFallback || wasmUnavailable || typeof WebAssembly === 'undefined') return null;
  if (cachedModule !== null) return cachedModule;
  try {
    cachedModule = new WebAssembly.Module(getArchipelagoWasmBytes());
    return cachedModule;
  } catch {
    wasmUnavailable = true;
    return null;
  }
}

/** Forces pure-TypeScript fallback (`true`) or restores default WASM dispatch (`false`). */
export function setArchipelagoWasmDisabledForTest(disabled: boolean): void {
  forceTsFallback = disabled;
}

/** Resets cached WASM module and instance state (for tests verifying fallback and lazy init). */
export function resetArchipelagoWasmForTest(): void {
  idleController.clear();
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

/** Lazily constructs and caches the `ArchipelagoTileRuntime`, or returns null when unavailable. */
export function getArchipelagoTileRuntime(
  ctx: RingContext,
  safeLocalOct: number,
): ArchipelagoTileRuntime | null {
  if (forceTsFallback || wasmUnavailable || typeof WebAssembly === 'undefined') return null;
  const localOct = ctx.localOctaves;
  if (
    localOct.firstPeriodY !== 0 ||
    localOct.lacunarity !== 2 ||
    !Number.isFinite(localOct.gain) ||
    !(localOct.gain > 0) ||
    !Number.isInteger(ctx.localPeriodS) ||
    ctx.localPeriodS < 1 ||
    ctx.localPeriodS > 0x7fff_ffff ||
    !Number.isInteger(localOct.firstPeriodX) ||
    localOct.firstPeriodX !== ctx.localPeriodS ||
    safeLocalOct < 0 ||
    safeLocalOct > ARCHIPELAGO_WASM_MAX_OCTAVES ||
    !Number.isFinite(ctx.spec.circumferenceM) ||
    !(ctx.spec.circumferenceM > 0) ||
    !Number.isFinite(ctx.invHalfWidthM) ||
    !(ctx.invHalfWidthM > 0)
  ) {
    return null;
  }

  if (cachedRuntime === null) {
    const mod = getArchipelagoWasmModule();
    if (mod === null) return null;
    try {
      const inst = new WebAssembly.Instance(mod, {});
      const exports = inst.exports as unknown as ArchipelagoKernelExports;
      const buf = exports.mem.buffer;
      const gx = new Float64Array(buf, OFF_GX, 256);
      const gy = new Float64Array(buf, OFF_GY, 256);
      const stepAngle = (2 * Math.PI) / 256;
      for (let i = 0; i < 256; i++) {
        const a = i * stepAngle;
        gx[i] = dcos(a) * Math.SQRT2;
        gy[i] = dsin(a) * Math.SQRT2;
      }
      cachedRuntime = {
        exports,
        octH0Chain: new Int32Array(buf, OFF_OCT_H0_CHAIN, ARCHIPELAGO_WASM_MAX_OCTAVES),
        octH0Fbm: new Int32Array(buf, OFF_OCT_H0_FBM, ARCHIPELAGO_WASM_MAX_OCTAVES),
        octH0Ridged: new Int32Array(buf, OFF_OCT_H0_RIDGED, ARCHIPELAGO_WASM_MAX_OCTAVES),
        outMinMax: new Float64Array(buf, OFF_OUT_MINMAX, 2),
        colSWrap: new Float64Array(buf, OFF_COL_SWRAP, TILE_HEIGHT_SAMPLES),
        colLx: new Float64Array(buf, OFF_COL_LX, TILE_HEIGHT_SAMPLES),
        rowUM: new Float64Array(buf, OFF_ROW_UM, TILE_HEIGHT_SAMPLES),
        rowLy: new Float64Array(buf, OFF_ROW_LY, TILE_HEIGHT_SAMPLES),
        rowBoundRise: new Float64Array(buf, OFF_ROW_BOUNDRISE, TILE_HEIGHT_SAMPLES),
        outHeights: new Float32Array(buf, OFF_OUT_HEIGHTS, GRID_HEIGHT_COUNT),
        outMat: new Uint8Array(buf, OFF_OUT_MAT, GRID_MAT_COUNT),
        lastChainSeed: null,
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
  const chainSeed = (ctx.fbmSeed ^ CHAIN_SEED_XOR) | 0;
  if (rt.lastChainSeed !== chainSeed) {
    for (let i = 0; i < CHAIN_OCTAVES; i++) {
      rt.octH0Chain[i] = octaveStartH0(chainSeed, i);
    }
    rt.lastChainSeed = chainSeed;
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
 * Evaluates a full 67x67 `archipelago-v1` tile heightfield and 65x65 material grid via
 * `archipelago-kernel.wasm`, returning standalone buffers or `null` when falling back to TS.
 */
export function evalArchipelagoTileWasm(
  ctx: RingContext,
  step: number,
  wrappedTs: number,
  tu: number,
  safeLocalOct: number,
  peakScaleM: number,
  boundaryRiseFn: (ctx: RingContext, uNorm: number) => number,
): {
  heights: Float32Array;
  material: Uint8Array;
  minH: number;
  maxH: number;
} | null {
  if (!Number.isFinite(peakScaleM)) return null;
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

  const rt = getArchipelagoTileRuntime(ctx, safeLocalOct);
  if (rt === null) return null;

  const c = ctx.spec.circumferenceM;
  for (let col = 0; col < TILE_HEIGHT_SAMPLES; col++) {
    const sWrapM = floorMod(baseSM + (col - 1) * step, c);
    rt.colSWrap[col] = sWrapM;
    rt.colLx[col] = sWrapM * INV_LOCAL_CELL0;
  }
  for (let row = 0; row < TILE_HEIGHT_SAMPLES; row++) {
    const uM = baseUM + (row - 1) * step;
    const uNorm = clamp(uM * ctx.invHalfWidthM, -1, 1);
    const rise = boundaryRiseFn(ctx, uNorm);
    if (!Number.isFinite(rise)) return null;
    rt.rowUM[row] = uM;
    rt.rowLy[row] = uM * INV_LOCAL_CELL0;
    rt.rowBoundRise[row] = rise;
  }

  const localGain = ctx.localOctaves.gain;
  const localNorm = safeLocalOct > 0 ? sumOctaveNorm(localGain, safeLocalOct) : 1;
  if (!Number.isFinite(localNorm) || !(localNorm > 0)) return null;

  const ids = ctx.materialIds;
  rt.exports.evalArchipelagoTile(
    ctx.localPeriodS,
    safeLocalOct,
    localGain,
    localNorm,
    peakScaleM,
    ctx.builderSeed | 0,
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
  idleController.touch();
  return {
    heights,
    material,
    minH: rt.outMinMax[0] ?? 0,
    maxH: rt.outMinMax[1] ?? 0,
  };
}

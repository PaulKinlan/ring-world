// Lazy synchronous WebAssembly runtime for @arcward/worldgen O'Neill cylinder
// tile generators (`oneill-habitat-v1` and `oneill-banded-v1`, issue #2562, Refs #736).
//
// `oneill-kernel.wasm` is <= 4,096 bytes with zero WASM imports so `new WebAssembly.Module`
// and `new WebAssembly.Instance(mod, {})` run synchronously on main threads, Web Workers,
// and Node without async public APIs. Environments disallowing dynamic Wasm compilation
// (or missing global `WebAssembly`) fall back transparently to pure TypeScript.
import {
  type CapsuleHit,
  deltaPosS,
  floorMod,
  type Ground,
  normalisePos,
  type RingPos,
  TILE_BASE_M,
  TILE_HEIGHT_SAMPLES,
  TILE_MATERIAL_SAMPLES,
} from '@arcward/core';
import { clamp, dcos, dhypot, dsin } from '@arcward/detmath';
import type { Octaves } from '@arcward/noise';
import type { RingContext } from '../../context/ring-context.ts';
import { createWasmIdleController } from '../../context/wasm-idle.ts';
import { ONEILL_KERNEL_WASM_B64 } from './bytes.ts';

export const ONEILL_WASM_MAX_BYTES = 4096;
export const ONEILL_WASM_MAX_PAGES = 3;
export const ONEILL_WASM_MAX_OCTAVES = 32;

// xxHash32 constants matching packages/noise/src/hash.ts bit-for-bit.
const P2 = 0x85eb_ca77;
const P3 = 0xc2b2_ae3d;
const P4 = 0x27d4_eb2f;
const P5 = 0x1656_67b1;
const OCTAVE_TAG = 0x6f63_7476;

// Memory offsets matching oneill-kernel.wat (3 pages = 196,608 bytes).
const OFF_GX = 0;
const OFF_GY = 2048;
const OFF_OCT_H0_BUILDER = 4096;
const OFF_OCT_H0_FBM = 4224;
const OFF_OCT_H0_RIDGED = 4352;
const OFF_OUT_MINMAX = 4480;
const OFF_COL_MACRO_X = 4544;
const OFF_COL_LX = 5080;
const OFF_COL_STREAM_B = 5616;
const OFF_COL_WIN_BASE = 6152;
const OFF_COL_SHOULDER_T = 6688;
const OFF_COL_SHOULDER_SHELF = 7224;
const OFF_COL_WIN = 7760;
const OFF_COL_EDGE_CLASS = 7828;
const OFF_ROW_UNORM = 7936;
const OFF_ROW_MACRO_Y = 8472;
const OFF_ROW_LY = 9008;
const OFF_ROW_BASE_H = 9544;
const OFF_ROW_STREAM_A = 10080;
const OFF_ROW_WIN_SILL = 10616;
// Raw (un-normalised) per-sample octave sums written by `accumMacro` / `accumLocalDual`.
const OFF_BUF_MACRO = 16384;
const OFF_BUF_HILLS = 53248;
const OFF_BUF_RIDGES = 90112;
const OFF_OUT_HEIGHTS = 126976;
const OFF_OUT_MAT = 145408;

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
export function decodeOneillWasmBase64(b64: string): Uint8Array<ArrayBuffer> {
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

export interface OneillKernelExports {
  readonly mem: WebAssembly.Memory;
  evalOneillTile(
    builderPeriodS: number,
    builderOct: number,
    builderGain: number,
    builderNorm: number,
    localPeriodS: number,
    localOct: number,
    localGain: number,
    localNorm: number,
    amp: number,
    macroScale: number,
    waterBias: number,
    edge0: number,
    edge1: number,
    cutMul: number,
    cutScale: number,
    localScale: number,
    rockAmpMul: number,
    capRockAmpMul: number,
    bandedMatOrder: number,
    anyLand: number,
    idWater: number,
    idSand: number,
    idGrass: number,
    idRock: number,
    idSnow: number,
    idFoundation: number,
  ): void;
}

export interface OneillTileRuntime {
  readonly exports: OneillKernelExports;
  readonly octH0Builder: Int32Array;
  readonly octH0Fbm: Int32Array;
  readonly octH0Ridged: Int32Array;
  readonly outMinMax: Float64Array;
  readonly colMacroX: Float64Array;
  readonly colLx: Float64Array;
  readonly colStreamB: Float64Array;
  readonly colWinBase: Float64Array;
  readonly colShoulderT: Float64Array;
  readonly colShoulderShelf: Float64Array;
  readonly colWin: Uint8Array;
  readonly colEdgeClass: Uint8Array;
  readonly rowUNorm: Float64Array;
  readonly rowMacroY: Float64Array;
  readonly rowLy: Float64Array;
  readonly rowBaseH: Float64Array;
  readonly rowStreamA: Float64Array;
  readonly rowWinSill: Float64Array;
  /**
   * Raw `fbm2` octave sums (`builderSeed`, `colMacroX`, `rowMacroY`) after `evalOneillTile`;
   * `clampUnit(rawMacro[i] / builderNorm)` equals `fbm2(...)` bit-for-bit.
   */
  readonly rawMacro: Float64Array;
  /** Raw local `fbm2` octave sums (`fbmSeed`, `colLx`, `rowLy`); valid only when `localOct > 0`. */
  readonly rawHills: Float64Array;
  /** Raw local `ridged2` octave sums (`ridgedSeed`, `colLx`, `rowLy`); valid only when `localOct > 0`. */
  readonly rawRidges: Float64Array;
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
let cachedRuntime: OneillTileRuntime | null = null;
let wasmUnavailable = false;
let forceTsFallback = false;
const idleController = createWasmIdleController(() => {
  cachedRuntime = null;
});

/** Releases the 3-page O'Neill WASM instance while keeping the compiled Module cached. */
export function disposeOneillWasm(): void {
  idleController.dispose();
}

/** Returns resident WASM linear memory bytes when instantiated, or `0` when idle/disposed. */
export function getOneillWasmMemoryBytesForTest(): number {
  return cachedRuntime?.exports.mem.buffer.byteLength ?? 0;
}

/** Returns the raw compiled `oneill-kernel.wasm` bytes (<= 4,096 bytes). */
export function getOneillWasmBytes(): Uint8Array<ArrayBuffer> {
  if (cachedBytes === null) cachedBytes = decodeOneillWasmBase64(ONEILL_KERNEL_WASM_B64);
  return cachedBytes;
}

/** Compiles and caches the synchronous WebAssembly module, or returns null if unavailable. */
export function getOneillWasmModule(): WebAssembly.Module | null {
  if (forceTsFallback || wasmUnavailable || typeof WebAssembly === 'undefined') return null;
  if (cachedModule !== null) return cachedModule;
  try {
    cachedModule = new WebAssembly.Module(getOneillWasmBytes());
    return cachedModule;
  } catch {
    wasmUnavailable = true;
    return null;
  }
}

/** Forces pure-TypeScript fallback (`true`) or restores default WASM dispatch (`false`). */
export function setOneillWasmDisabledForTest(disabled: boolean): void {
  forceTsFallback = disabled;
}

/** Resets cached WASM module and instance state (for tests verifying fallback and lazy init). */
export function resetOneillWasmForTest(): void {
  idleController.clear();
  cachedBytes = null;
  cachedModule = null;
  cachedRuntime = null;
  wasmUnavailable = false;
}

/** Lazily constructs and caches the `OneillTileRuntime`, or returns null when unavailable. */
export function getOneillTileRuntime(
  ctx: RingContext,
  safeLocalOct: number,
): OneillTileRuntime | null {
  if (forceTsFallback || wasmUnavailable || typeof WebAssembly === 'undefined') return null;
  const builderOct = ctx.builderOctaves;
  const localOct = ctx.localOctaves;
  if (
    builderOct.firstPeriodY !== 0 ||
    localOct.firstPeriodY !== 0 ||
    !Number.isInteger(builderOct.octaves) ||
    builderOct.octaves < 1 ||
    builderOct.octaves > ONEILL_WASM_MAX_OCTAVES ||
    safeLocalOct < 0 ||
    safeLocalOct > ONEILL_WASM_MAX_OCTAVES ||
    !Number.isFinite(ctx.spec.circumferenceM) ||
    !(ctx.spec.circumferenceM > 0) ||
    !Number.isFinite(ctx.invHalfWidthM) ||
    !(ctx.invHalfWidthM > 0)
  ) {
    return null;
  }

  if (cachedRuntime === null) {
    const mod = getOneillWasmModule();
    if (mod === null) return null;
    try {
      const inst = new WebAssembly.Instance(mod, {});
      const exports = inst.exports as unknown as OneillKernelExports;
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
        octH0Builder: new Int32Array(buf, OFF_OCT_H0_BUILDER, ONEILL_WASM_MAX_OCTAVES),
        octH0Fbm: new Int32Array(buf, OFF_OCT_H0_FBM, ONEILL_WASM_MAX_OCTAVES),
        octH0Ridged: new Int32Array(buf, OFF_OCT_H0_RIDGED, ONEILL_WASM_MAX_OCTAVES),
        outMinMax: new Float64Array(buf, OFF_OUT_MINMAX, 2),
        colMacroX: new Float64Array(buf, OFF_COL_MACRO_X, TILE_HEIGHT_SAMPLES),
        colLx: new Float64Array(buf, OFF_COL_LX, TILE_HEIGHT_SAMPLES),
        colStreamB: new Float64Array(buf, OFF_COL_STREAM_B, TILE_HEIGHT_SAMPLES),
        colWinBase: new Float64Array(buf, OFF_COL_WIN_BASE, TILE_HEIGHT_SAMPLES),
        colShoulderT: new Float64Array(buf, OFF_COL_SHOULDER_T, TILE_HEIGHT_SAMPLES),
        colShoulderShelf: new Float64Array(buf, OFF_COL_SHOULDER_SHELF, TILE_HEIGHT_SAMPLES),
        colWin: new Uint8Array(buf, OFF_COL_WIN, TILE_HEIGHT_SAMPLES),
        colEdgeClass: new Uint8Array(buf, OFF_COL_EDGE_CLASS, TILE_HEIGHT_SAMPLES),
        rowUNorm: new Float64Array(buf, OFF_ROW_UNORM, TILE_HEIGHT_SAMPLES),
        rowMacroY: new Float64Array(buf, OFF_ROW_MACRO_Y, TILE_HEIGHT_SAMPLES),
        rowLy: new Float64Array(buf, OFF_ROW_LY, TILE_HEIGHT_SAMPLES),
        rowBaseH: new Float64Array(buf, OFF_ROW_BASE_H, TILE_HEIGHT_SAMPLES),
        rowStreamA: new Float64Array(buf, OFF_ROW_STREAM_A, TILE_HEIGHT_SAMPLES),
        rowWinSill: new Float64Array(buf, OFF_ROW_WIN_SILL, TILE_HEIGHT_SAMPLES),
        rawMacro: new Float64Array(buf, OFF_BUF_MACRO, GRID_HEIGHT_COUNT),
        rawHills: new Float64Array(buf, OFF_BUF_HILLS, GRID_HEIGHT_COUNT),
        rawRidges: new Float64Array(buf, OFF_BUF_RIDGES, GRID_HEIGHT_COUNT),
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
  idleController.touch();
  return rt;
}

/** Exact total amplitude sum matching packages/noise/src/fractal.ts `norm` loop order. */
export function sumOctaveNorm(o: Octaves, octCount: number): number {
  let norm = 0;
  let amp = 1;
  const gain = o.gain;
  for (let i = 0; i < octCount; i++) {
    norm += amp;
    amp *= gain;
  }
  return norm;
}

/**
 * Wraps `(ts * step) mod tilesAround0` exactly across both PoT and non-PoT cylinders at any LOD
 * level (`0..12`), avoiding precision loss when `ts` is huge (`>= 2^40`).
 */
export function wrapBaseTileS0(ts: number, step: number, tilesAround0: number): number {
  const mod = tilesAround0;
  if (!Number.isFinite(mod) || mod <= 0) return 0;
  const tsMod = floorMod(ts, mod);
  if (mod <= 1e11) {
    return floorMod(tsMod * floorMod(step, mod), mod);
  }
  let acc = tsMod;
  for (let rem = step; rem > 1; rem >>>= 1) {
    acc = acc >= mod - acc ? acc - (mod - acc) : acc + acc;
  }
  return acc;
}

/**
 * Wraps `(ts0 * TILE_BASE_M + s) mod circumferenceM` without overflowing float64 at huge `ts0` or `s`.
 */
export function wrapCylindricalMeters(
  ts0: number,
  s: number,
  tilesAround0: number,
  circumferenceM: number,
): number {
  const wrappedTs0 = floorMod(ts0, tilesAround0);
  const wrappedS = floorMod(s, circumferenceM);
  return floorMod(wrappedTs0 * TILE_BASE_M + wrappedS, circumferenceM);
}

const CAPSULE_NORMAL_EPS_M = 0.25;
const CAPSULE_MAX_SWEEP_STEPS = 512;
const INV_TILE_BASE_M = 1 / TILE_BASE_M;

/**
 * Builds the shared physics `Ground` interface (finite-safe `heightAt` & `sweepCapsule`) for closed
 * O'Neill cylinder generators.
 */
export function buildCylinderGround(
  ctx: RingContext,
  heightAtFull: (ctx: RingContext, ts0: number, s: number, u: number) => number,
  evalAbsHeightFull: (ctx: RingContext, sAbsM: number, uM: number) => number,
): Ground {
  const c = ctx.spec.circumferenceM;
  const halfW = ctx.halfWidthM;
  const sampleAt = (ts0: number, s: number, u: number): number =>
    heightAtFull(ctx, ts0, s, clamp(Number.isFinite(u) ? u : 0, -halfW, halfW));

  const normalAt = (sAbsM: number, uM: number): readonly [number, number, number] => {
    const e = CAPSULE_NORMAL_EPS_M;
    const dhds =
      (evalAbsHeightFull(ctx, sAbsM + e, uM) - evalAbsHeightFull(ctx, sAbsM - e, uM)) / (2 * e);
    const dhdu =
      (evalAbsHeightFull(ctx, sAbsM, uM + e) - evalAbsHeightFull(ctx, sAbsM, uM - e)) / (2 * e);
    const inv = 1 / dhypot(dhypot(dhds, dhdu), 1);
    return [-dhds * inv, -dhdu * inv, inv];
  };

  return {
    heightAt: sampleAt,
    sweepCapsule(from: RingPos, to: RingPos): CapsuleHit {
      const fU = clamp(Number.isFinite(from.u) ? from.u : 0, -halfW, halfW);
      const tU = clamp(Number.isFinite(to.u) ? to.u : fU, -halfW, halfW);
      const fH = Number.isFinite(from.h) ? from.h : 0;
      const tH = Number.isFinite(to.h) ? to.h : fH;
      const fPos = normalisePos(
        {
          ts0: Number.isFinite(from.ts0) ? floorMod(from.ts0, ctx.tilesAround0) : 0,
          s: Number.isFinite(from.s) ? from.s : 0,
          u: fU,
          h: fH,
        },
        c,
      );
      const tPos = normalisePos(
        {
          ts0: Number.isFinite(to.ts0) ? floorMod(to.ts0, ctx.tilesAround0) : fPos.ts0,
          s: Number.isFinite(to.s) ? to.s : fPos.s,
          u: tU,
          h: tH,
        },
        c,
      );
      const ds = deltaPosS(fPos, tPos, c);
      const du = tU - fU;
      const dh = tH - fH;
      const dist = dhypot(dhypot(ds, du), dh);
      const steps = Math.max(1, Math.min(CAPSULE_MAX_SWEEP_STEPS, Math.ceil(dist * 4)));
      const fromAbsS = fPos.ts0 * TILE_BASE_M + fPos.s;
      for (let i = 1; i <= steps; i++) {
        const t = i / steps;
        const curAbsS = fromAbsS + ds * t;
        const curU = clamp(fU + du * t, -halfW, halfW);
        const curH = fH + dh * t;
        const gH = evalAbsHeightFull(ctx, curAbsS, curU);
        if (curH <= gH) {
          const tileTs0 = Math.floor(curAbsS * INV_TILE_BASE_M);
          const hitPos = normalisePos(
            {
              ts0: tileTs0,
              s: curAbsS - tileTs0 * TILE_BASE_M,
              u: curU,
              h: gH,
            },
            c,
          );
          return { pos: hitPos, hitNormal: normalAt(curAbsS, curU) };
        }
      }
      return { pos: tPos };
    },
  };
}

/** Normalizes overview texture dimensions and `[rowStart, rowEnd)` slice against non-finite inputs. */
export function resolveOverviewBand(
  width: number,
  height: number,
  rows?: readonly [number, number],
): { w: number; h: number; rowStart: number; rowEnd: number } {
  const w = Number.isFinite(width) ? Math.max(1, Math.floor(width)) : 1;
  const h = Number.isFinite(height) ? Math.max(1, Math.floor(height)) : 1;
  const rawStart = rows && Number.isFinite(rows[0]) ? Math.floor(rows[0]) : 0;
  const rawEnd = rows && Number.isFinite(rows[1]) ? Math.floor(rows[1]) : h;
  const rowStart = Math.max(0, Math.min(h, rawStart));
  const rowEnd = Math.max(rowStart, Math.min(h, rawEnd));
  return { w, h, rowStart, rowEnd };
}

/** Copies the finished heightfield and material grid out of WASM memory into standalone buffers. */
export function extractOneillTileOutput(rt: OneillTileRuntime): {
  heights: Float32Array;
  material: Uint8Array;
  minH: number;
  maxH: number;
} {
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

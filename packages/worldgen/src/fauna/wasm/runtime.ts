// Lazy synchronous WebAssembly runtime for @arcward/worldgen `placeFaunaCell`
// (#1412; decision 2026-12-09-wat-wasm-for-hot-algorithms).
//
// `fauna-place-kernel.wasm` is 3,164 bytes (<= 4,096 B) so `new WebAssembly.Module` compiles
// synchronously on main thread, Web Workers, and Node without async public APIs.
// Environments disallowing dynamic Wasm compilation fall back cleanly to scalar TS.
import { floorMod, TILE_BASE_M } from '@arcward/core';
import { dcos, dsin } from '@arcward/detmath';
import {
  evalBuilderRowTerms,
  LOCAL_CELL0_M,
  LOCAL_GAIN,
  LOCAL_TILES_PER_CELL0,
  type RingContext,
  TERRAIN_OCTAVES,
} from '../../context/ring-context.ts';
import { evalRimScale } from '../../terrain/layers.ts';
import { FAUNA_PLACE_KERNEL_WASM_B64 } from './bytes.ts';

export const FAUNA_WASM_MAX_POINTS = 64;

const MAX_PROVINCE_STYLES = 64;
const BUILDER_OCTAVE_COUNT = 3;
const BUILDER_GAIN = 0.5;
const INV_TILE_BASE = 1 / TILE_BASE_M;
const INV_LOCAL_TILES = 1 / LOCAL_TILES_PER_CELL0;
const INV_LOCAL_CELL0 = 1 / LOCAL_CELL0_M;

// xxHash32 constants matching @arcward/rng & @arcward/noise bit-for-bit.
const P2 = 0x85eb_ca77;
const P3 = 0xc2b2_ae3d;
const P4 = 0x27d4_eb2f;
const P5 = 0x1656_67b1;
const OCTAVE_TAG = 0x6f63_7476;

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

const LOCAL_OCTAVE_NORM = (() => {
  let norm = 0;
  let amp = 1;
  for (let i = 0; i < TERRAIN_OCTAVES; i++) {
    norm += amp;
    amp *= LOCAL_GAIN;
  }
  return norm;
})();

function decodeBase64(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

interface FaunaPlaceKernelExports {
  readonly mem: WebAssembly.Memory;
  evalFaunaBasePointsBatch(
    nPts: number,
    builderPeriodS: number,
    builderSeaOffset: number,
    provincePeriodS: number,
    provinceSeed: number,
    styleCount: number,
    localPeriodS: number,
    octaveEnd: number,
    localNorm: number,
  ): void;
}

interface FaunaPlaceKernelRuntime {
  readonly exports: FaunaPlaceKernelExports;
  readonly octH0Builder: Int32Array;
  readonly octH0Fbm: Int32Array;
  readonly octH0Ridged: Int32Array;
  readonly provCdf: Float64Array;
  readonly styleAmp: Float64Array;
  readonly styleRidge: Float64Array;
  readonly styleTerrace: Float64Array;
  readonly ptSNorm: Float64Array;
  readonly ptXB: Float64Array;
  readonly ptXL: Float64Array;
  readonly ptUNorm: Float64Array;
  readonly ptYB: Float64Array;
  readonly ptBands: Float64Array;
  readonly ptRim: Float64Array;
  readonly ptYL: Float64Array;
  readonly outBaseH: Float64Array;
  lastCtx: RingContext | null;
}

let cachedBytes: Uint8Array<ArrayBuffer> | null = null;
let cachedModule: WebAssembly.Module | null = null;
let runtime: FaunaPlaceKernelRuntime | null = null;
let wasmUnavailable = false;
let disabledForTest = false;
const rowBuilderScratch = { yB: 0, bands: 0 };

/** Returns the raw compiled `fauna-place-kernel.wasm` bytes (3,164 bytes <= 4,096). */
export function getFaunaPlaceKernelWasmBytes(): Uint8Array<ArrayBuffer> {
  if (cachedBytes === null) cachedBytes = decodeBase64(FAUNA_PLACE_KERNEL_WASM_B64);
  return cachedBytes;
}

function getWasmModule(): WebAssembly.Module | null {
  if (wasmUnavailable || disabledForTest) return null;
  if (cachedModule !== null) return cachedModule;
  try {
    if (typeof WebAssembly !== 'object' || typeof WebAssembly.Module !== 'function') {
      wasmUnavailable = true;
      return null;
    }
    cachedModule = new WebAssembly.Module(getFaunaPlaceKernelWasmBytes());
    return cachedModule;
  } catch {
    wasmUnavailable = true;
    return null;
  }
}

function getRuntime(): FaunaPlaceKernelRuntime | null {
  if (disabledForTest || wasmUnavailable) return null;
  if (runtime !== null) return runtime;
  const mod = getWasmModule();
  if (mod === null) return null;
  try {
    dsin(0);
    const instance = new WebAssembly.Instance(mod, { env: { dsin } });
    const exports = instance.exports as unknown as FaunaPlaceKernelExports;
    const { buffer } = exports.mem;

    const gx = new Float64Array(buffer, 0, 256);
    const gy = new Float64Array(buffer, 2048, 256);
    const gradLen = Math.SQRT2;
    for (let i = 0; i < 256; i++) {
      const a = (i * 2 * Math.PI) / 256;
      gx[i] = dcos(a) * gradLen;
      gy[i] = dsin(a) * gradLen;
    }

    runtime = {
      exports,
      octH0Builder: new Int32Array(buffer, 4096, 4),
      octH0Fbm: new Int32Array(buffer, 4112, 16),
      octH0Ridged: new Int32Array(buffer, 4176, 16),
      provCdf: new Float64Array(buffer, 4240, MAX_PROVINCE_STYLES),
      styleAmp: new Float64Array(buffer, 4752, MAX_PROVINCE_STYLES),
      styleRidge: new Float64Array(buffer, 5264, MAX_PROVINCE_STYLES),
      styleTerrace: new Float64Array(buffer, 5776, MAX_PROVINCE_STYLES),
      ptSNorm: new Float64Array(buffer, 6400, FAUNA_WASM_MAX_POINTS),
      ptXB: new Float64Array(buffer, 6912, FAUNA_WASM_MAX_POINTS),
      ptXL: new Float64Array(buffer, 7424, FAUNA_WASM_MAX_POINTS),
      ptUNorm: new Float64Array(buffer, 7936, FAUNA_WASM_MAX_POINTS),
      ptYB: new Float64Array(buffer, 8448, FAUNA_WASM_MAX_POINTS),
      ptBands: new Float64Array(buffer, 8960, FAUNA_WASM_MAX_POINTS),
      ptRim: new Float64Array(buffer, 9472, FAUNA_WASM_MAX_POINTS),
      ptYL: new Float64Array(buffer, 9984, FAUNA_WASM_MAX_POINTS),
      outBaseH: new Float64Array(buffer, 10496, FAUNA_WASM_MAX_POINTS),
      lastCtx: null,
    };
    return runtime;
  } catch {
    wasmUnavailable = true;
    return null;
  }
}

function ensureRingTables(rt: FaunaPlaceKernelRuntime, ctx: RingContext): boolean {
  const styleCount = ctx.provinceStyles.length;
  if (
    styleCount === 0 ||
    styleCount > MAX_PROVINCE_STYLES ||
    ctx.provinceCdf.length < styleCount ||
    !Number.isFinite(ctx.tilesAround0) ||
    ctx.tilesAround0 <= 0 ||
    !Number.isFinite(ctx.invTilesAround0) ||
    ctx.invTilesAround0 <= 0 ||
    !Number.isFinite(ctx.halfWidthM) ||
    ctx.halfWidthM <= 0 ||
    !Number.isFinite(ctx.invHalfWidthM) ||
    ctx.invHalfWidthM <= 0 ||
    !Number.isSafeInteger(ctx.builderPeriodS) ||
    ctx.builderPeriodS <= 0 ||
    ctx.builderPeriodS > 0x1fff_ffff ||
    !Number.isSafeInteger(ctx.provincePeriodS) ||
    ctx.provincePeriodS <= 0 ||
    ctx.provincePeriodS > 0x7fff_ffff ||
    !Number.isSafeInteger(ctx.localPeriodS) ||
    ctx.localPeriodS <= 0 ||
    ctx.localPeriodS > 0x1fff_ffff ||
    !Number.isFinite(ctx.builderSeaOffset) ||
    ctx.builderOctaves.octaves !== BUILDER_OCTAVE_COUNT ||
    ctx.builderOctaves.gain !== BUILDER_GAIN ||
    ctx.builderOctaves.firstPeriodY !== 0 ||
    ctx.localOctaves.octaves !== TERRAIN_OCTAVES ||
    ctx.localOctaves.gain !== LOCAL_GAIN ||
    ctx.localOctaves.firstPeriodY !== 0
  ) {
    return false;
  }
  if (rt.lastCtx === ctx) return true;

  // Clear cache marker before mutating shared linear-memory tables so a partial failure never
  // leaves stale tables attributed to a previous RingContext.
  rt.lastCtx = null;
  for (let i = 0; i < BUILDER_OCTAVE_COUNT; i++) {
    rt.octH0Builder[i] = octaveStartH0(ctx.builderSeed, i);
  }
  for (let i = 0; i < TERRAIN_OCTAVES; i++) {
    rt.octH0Fbm[i] = octaveStartH0(ctx.fbmSeed, i);
    rt.octH0Ridged[i] = octaveStartH0(ctx.ridgedSeed, i);
  }
  const styles = ctx.provinceStyles;
  const cdf = ctx.provinceCdf;
  for (let i = 0; i < styleCount; i++) {
    const s = styles[i];
    const cdfVal = cdf[i];
    if (!s || cdfVal === undefined) return false;
    rt.provCdf[i] = cdfVal;
    rt.styleAmp[i] = s.heightAmplitudeM;
    rt.styleRidge[i] = s.ridgeWeight;
    rt.styleTerrace[i] = s.terraceStepM;
  }
  rt.lastCtx = ctx;
  return true;
}

/**
 * Normalises raw `(ts0, s)` matching `terrain/layers.ts` and writes one candidate's base +
 * slope-probe triplet `(c, c+1, c+2)` directly into Wasm buffers without allocation.
 */
export function fillFaunaWasmTriplet(
  rt: FaunaPlaceKernelRuntime,
  basePtIdx: number,
  ctx: RingContext,
  ts0Base: number,
  localS: number,
  worldU: number,
  slopeProbeM: number,
  normTs0Out: Float64Array,
  normSOut: Float64Array,
): void {
  if (
    !Number.isInteger(basePtIdx) ||
    basePtIdx < 0 ||
    basePtIdx + 2 >= FAUNA_WASM_MAX_POINTS ||
    normTs0Out.length < basePtIdx + 3 ||
    normSOut.length < basePtIdx + 3
  ) {
    throw new RangeError(`fillFaunaWasmTriplet: basePtIdx=${basePtIdx} out of bounds`);
  }
  const tilesAround0 = ctx.tilesAround0;
  const invTilesAround0 = ctx.invTilesAround0;
  const builderPeriodS = ctx.builderPeriodS;
  const localPeriodS = ctx.localPeriodS;
  const invHalfW = ctx.invHalfWidthM;
  const builderSkew = ctx.builderSkew;
  const builderBandPhase = ctx.builderBandPhase;
  const builderBandAmp = ctx.builderBandAmp;

  // Point 0: (localS, worldU)
  // Point 1: (localS + slopeProbeM, worldU) -- shares U terms with Point 0!
  // Point 2: (localS, worldU + slopeProbeM) -- shares S terms with Point 0!
  for (let k = 0; k < 2; k++) {
    const pt = basePtIdx + k;
    let nTs0 = Number.isFinite(ts0Base) ? ts0Base : 0;
    let nS = k === 0 ? localS : localS + slopeProbeM;
    if (!Number.isFinite(nS)) {
      nS = 0;
    } else if (nS < 0 || nS >= TILE_BASE_M) {
      let carry = Math.floor(nS / TILE_BASE_M);
      const carryM = carry * TILE_BASE_M;
      if (Number.isFinite(carryM)) {
        nS -= carryM;
        if (nS >= TILE_BASE_M) {
          nS = 0;
          carry += 1;
        } else if (nS < 0) {
          nS = 0;
        }
      } else {
        nS = floorMod(nS, TILE_BASE_M);
      }
      const sum = nTs0 + carry;
      nTs0 = Number.isFinite(sum)
        ? sum
        : floorMod(nTs0, tilesAround0) + floorMod(carry, tilesAround0);
    }
    if (nTs0 < 0 || nTs0 >= tilesAround0) {
      nTs0 = floorMod(nTs0, tilesAround0);
    }
    normTs0Out[pt] = nTs0;
    normSOut[pt] = nS;

    const tilePosS = nTs0 + nS * INV_TILE_BASE;
    let sNorm = tilePosS * invTilesAround0;
    if (sNorm >= 1) sNorm = 0;
    rt.ptSNorm[pt] = sNorm;
    rt.ptXB[pt] = sNorm * builderPeriodS;
    let xL = tilePosS * INV_LOCAL_TILES;
    if (xL >= localPeriodS) xL = 0;
    rt.ptXL[pt] = xL;
  }

  // Point 2 shares normalised S coordinates identically with Point 0.
  const pt2 = basePtIdx + 2;
  normTs0Out[pt2] = normTs0Out[basePtIdx] as number;
  normSOut[pt2] = normSOut[basePtIdx] as number;
  rt.ptSNorm[pt2] = rt.ptSNorm[basePtIdx] as number;
  rt.ptXB[pt2] = rt.ptXB[basePtIdx] as number;
  rt.ptXL[pt2] = rt.ptXL[basePtIdx] as number;

  // Point 0 and Point 1 share worldU.
  const uNorm0 = worldU * invHalfW;
  evalBuilderRowTerms(builderSkew, builderBandPhase, builderBandAmp, uNorm0, rowBuilderScratch);
  const yB0 = rowBuilderScratch.yB;
  const bands0 = rowBuilderScratch.bands;
  const rim0 = evalRimScale(uNorm0 < 0 ? -uNorm0 : uNorm0);
  const yL0 = worldU * INV_LOCAL_CELL0;
  rt.ptUNorm[basePtIdx] = uNorm0;
  rt.ptYB[basePtIdx] = yB0;
  rt.ptBands[basePtIdx] = bands0;
  rt.ptRim[basePtIdx] = rim0;
  rt.ptYL[basePtIdx] = yL0;

  rt.ptUNorm[basePtIdx + 1] = uNorm0;
  rt.ptYB[basePtIdx + 1] = yB0;
  rt.ptBands[basePtIdx + 1] = bands0;
  rt.ptRim[basePtIdx + 1] = rim0;
  rt.ptYL[basePtIdx + 1] = yL0;

  // Point 2: worldU + slopeProbeM.
  const u2 = worldU + slopeProbeM;
  const uNorm2 = u2 * invHalfW;
  evalBuilderRowTerms(builderSkew, builderBandPhase, builderBandAmp, uNorm2, rowBuilderScratch);
  rt.ptUNorm[pt2] = uNorm2;
  rt.ptYB[pt2] = rowBuilderScratch.yB;
  rt.ptBands[pt2] = rowBuilderScratch.bands;
  rt.ptRim[pt2] = evalRimScale(uNorm2 < 0 ? -uNorm2 : uNorm2);
  rt.ptYL[pt2] = u2 * INV_LOCAL_CELL0;
}

/** Acquires initialized fauna Wasm runtime synced to `ctx` (null when unavailable/disabled). */
export function acquireFaunaWasmRuntime(ctx: RingContext): FaunaPlaceKernelRuntime | null {
  const rt = getRuntime();
  if (rt === null || !ensureRingTables(rt, ctx)) return null;
  return rt;
}

/**
 * Executes the batched point base-height kernel for `0..nPts-1`, writing into `rt.outBaseH`.
 * Returns `false` if `nPts` is out of range, `ctx` fails validation, or Wasm traps so callers
 * can fall back cleanly to scalar TypeScript.
 */
export function runFaunaWasmBaseBatch(
  rt: FaunaPlaceKernelRuntime,
  ctx: RingContext,
  nPts: number,
): boolean {
  if (!Number.isInteger(nPts) || nPts < 0 || nPts > FAUNA_WASM_MAX_POINTS) {
    return false;
  }
  if (nPts === 0) return true;
  if (!ensureRingTables(rt, ctx)) return false;
  try {
    rt.exports.evalFaunaBasePointsBatch(
      nPts,
      ctx.builderPeriodS,
      ctx.builderSeaOffset,
      ctx.provincePeriodS,
      ctx.provinceSeed | 0,
      ctx.provinceStyles.length,
      ctx.localPeriodS,
      TERRAIN_OCTAVES,
      LOCAL_OCTAVE_NORM,
    );
    return true;
  } catch {
    return false;
  }
}

/** Test helper forcing scalar TS fallback path to verify parity and `workerd`-style fallback. */
export function setFaunaWasmDisabled(disabled: boolean): void {
  disabledForTest = disabled;
}

/** Returns true when the synchronous fauna WAT/WASM kernel compiled and is active. */
export function isFaunaWasmActive(): boolean {
  return getRuntime() !== null;
}

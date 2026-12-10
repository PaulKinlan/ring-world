// Lazy synchronous WebAssembly runtimes for @arcward/worldgen sparse volume operations
// (issue #1513; decision 2026-12-09-wat-wasm-for-hot-algorithms).
//
// Both `base-kernel.wasm` and `volume-kernel.wasm` are strictly <= 4,096 bytes so
// `new WebAssembly.Module` compiles synchronously on browser main threads, Web Workers,
// and Node without async public APIs. Environments that disallow dynamic Wasm
// compilation (such as Cloudflare Workers) fall back transparently to pure TypeScript.
import type { MaterialId } from '@arcward/core';
import { dcos, dsin } from '@arcward/detmath';
import { LOCAL_GAIN, type RingContext, TERRAIN_OCTAVES } from '../../context/ring-context.ts';
import { resolveNonDefaultGenerator } from '../../generators/dispatch.ts';
import { classifyMaterial, evalBaseHeightNormalised } from '../../terrain/layers.ts';
import { carvePoint, emptyWaterInfo, type WaterInfo } from '../../water/carve/valley.ts';
import { resolveVolumeOptionBBandPairs } from '../profiles.ts';
import { normaliseSU } from '../types.ts';
import { BASE_KERNEL_WASM_B64, VOLUME_KERNEL_WASM_B64 } from './bytes.ts';

const MAX_PROVINCE_STYLES = 64;
const BUILDER_OCTAVE_COUNT = 3;
const BUILDER_NORM = 1.75; // 1 + 0.5 + 0.25
const FOUNDATION_NOISE_SALT = 0x5f3759df;
const FOUNDATION_NOISE_OCTAVES = 3;

export const MAX_SCAN_HEIGHT_SPAN = 1024;
export const MAX_GRID_CELLS = 6656;
export const MAX_PADDED_SIZE = 36;
export const MAX_SLAB_SLOTS = 128;
export const MAX_ACTIVE_SLAB_CHUNKS = 40;
export const SLAB_CHUNK_CELLS = 4096;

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

// Total octave amplitude norm matching packages/noise/src/fractal.ts bit-for-bit.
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

interface BaseKernelExports {
  mem: WebAssembly.Memory;
  resetCaches(): void;
  evalBaseAt(ts0: number, s: number, u: number, octaveEnd: number): number;
  fillBaseGridRect(
    ts0: number,
    s0: number,
    u0: number,
    ns: number,
    nu: number,
    stride: number,
  ): void;
  evalBaseFoundationAt(ts0: number, s: number, u: number, groundH: number): number;
  raycastBaseGround(
    ts0: number,
    s: number,
    u: number,
    h: number,
    ds: number,
    du: number,
    dh: number,
    maxDistM: number,
    maxPossibleH: number,
    octaveEnd: number,
  ): number;
}

interface BaseKernelRuntime {
  readonly exports: BaseKernelExports;
  readonly octH0Builder: Int32Array;
  readonly octH0Fbm: Int32Array;
  readonly octH0Ridged: Int32Array;
  readonly octH0Found: Int32Array;
  readonly provCdf: Float64Array;
  readonly styleAmp: Float64Array;
  readonly styleRidge: Float64Array;
  readonly styleTerrace: Float64Array;
  readonly ctxF64: Float64Array;
  readonly ctxI32: Int32Array;
  readonly outGrid: Float64Array;
  lastRingKey: string;
  lastCtxRef: RingContext | null;
}

export interface VolumeKernelExports {
  mem: WebAssembly.Memory;
  quantiseSdf(d: number): number;
  scanColumnSurface(
    baseH: number,
    foundH: number,
    topH: number,
    botH: number,
    g00: number,
    g10: number,
    g01: number,
    g11: number,
    fs: number,
    fu: number,
    minVh: number,
    lenH: number,
  ): number;
  fillPaddedVoxels(
    size: number,
    originVh: number,
    stride: number,
    sRunCount: number,
    uRunCount: number,
    chBase: number,
    storeHasEdits: number,
    hasFoundBand: number,
    foundationId: number,
    rockId: number,
  ): number;
}

export interface VolumeKernelRuntime {
  readonly exports: VolumeKernelExports;
  readonly scanQ: Int8Array;
  readonly colGround: Float64Array;
  readonly colFound: Float64Array;
  readonly colSurfMat: Uint8Array;
  readonly lsToSRun: Uint8Array;
  readonly luToURun: Uint8Array;
  readonly localS: Uint8Array;
  readonly localU: Uint8Array;
  readonly slabSdfSlot: Int32Array;
  readonly slabMatSlot: Int32Array;
  readonly outSdf: Int8Array;
  readonly outMat: Uint8Array;
  readonly slabSdf: Int8Array;
  readonly slabMat: Uint8Array;
}

let cachedBaseBytes: Uint8Array<ArrayBuffer> | null = null;
let cachedVolBytes: Uint8Array<ArrayBuffer> | null = null;
let cachedBaseMod: WebAssembly.Module | null = null;
let cachedVolMod: WebAssembly.Module | null = null;
let baseRt: BaseKernelRuntime | null = null;
let volRt: VolumeKernelRuntime | null = null;
let wasmUnavailable = false;
let forceTsFallback = false;

/** Returns raw compiled `base-kernel.wasm` bytes (<= 4,096 bytes). */
export function getBaseKernelWasmBytes(): Uint8Array<ArrayBuffer> {
  if (cachedBaseBytes === null) cachedBaseBytes = decodeBase64(BASE_KERNEL_WASM_B64);
  return cachedBaseBytes;
}

/** Returns raw compiled `volume-kernel.wasm` bytes (<= 4,096 bytes). */
export function getVolumeKernelWasmBytes(): Uint8Array<ArrayBuffer> {
  if (cachedVolBytes === null) cachedVolBytes = decodeBase64(VOLUME_KERNEL_WASM_B64);
  return cachedVolBytes;
}

/** Compiles and caches the synchronous base-terrain Wasm module, or null if disallowed. */
export function getBaseKernelWasmModule(): WebAssembly.Module | null {
  if (wasmUnavailable) return null;
  if (cachedBaseMod !== null) return cachedBaseMod;
  try {
    if (typeof WebAssembly !== 'object' || typeof WebAssembly.Module !== 'function') {
      wasmUnavailable = true;
      return null;
    }
    cachedBaseMod = new WebAssembly.Module(getBaseKernelWasmBytes());
    return cachedBaseMod;
  } catch {
    wasmUnavailable = true;
    return null;
  }
}

/** Compiles and caches the synchronous volume Wasm module, or null if disallowed. */
export function getVolumeKernelWasmModule(): WebAssembly.Module | null {
  if (wasmUnavailable) return null;
  if (cachedVolMod !== null) return cachedVolMod;
  try {
    if (typeof WebAssembly !== 'object' || typeof WebAssembly.Module !== 'function') {
      wasmUnavailable = true;
      return null;
    }
    cachedVolMod = new WebAssembly.Module(getVolumeKernelWasmBytes());
    return cachedVolMod;
  } catch {
    wasmUnavailable = true;
    return null;
  }
}

/** Allows deterministic unit tests to toggle pure-TS fallback mode (`workerd` simulation). */
export function setForceVolumeTsFallback(enabled: boolean): void {
  forceTsFallback = enabled;
}

function bindBaseViews(
  exports: BaseKernelExports,
  lastRingKey = '',
  lastCtxRef: RingContext | null = null,
): BaseKernelRuntime {
  const { buffer } = exports.mem;
  return {
    exports,
    octH0Builder: new Int32Array(buffer, 4096, 4),
    octH0Fbm: new Int32Array(buffer, 4112, 16),
    octH0Ridged: new Int32Array(buffer, 4176, 16),
    octH0Found: new Int32Array(buffer, 4240, 16),
    provCdf: new Float64Array(buffer, 4304, MAX_PROVINCE_STYLES),
    styleAmp: new Float64Array(buffer, 4816, MAX_PROVINCE_STYLES),
    styleRidge: new Float64Array(buffer, 5328, MAX_PROVINCE_STYLES),
    styleTerrace: new Float64Array(buffer, 5840, MAX_PROVINCE_STYLES),
    ctxF64: new Float64Array(buffer, 6352, 13),
    ctxI32: new Int32Array(buffer, 6456, 5),
    outGrid: new Float64Array(buffer, 12288, MAX_GRID_CELLS),
    lastRingKey,
    lastCtxRef,
  };
}

function bindVolumeViews(exports: VolumeKernelExports): VolumeKernelRuntime {
  const { buffer } = exports.mem;
  return {
    exports,
    scanQ: new Int8Array(buffer, 0, MAX_SCAN_HEIGHT_SPAN * 4),
    colGround: new Float64Array(buffer, 4096, 2048),
    colFound: new Float64Array(buffer, 20480, 2048),
    colSurfMat: new Uint8Array(buffer, 36864, 2048),
    lsToSRun: new Uint8Array(buffer, 38912, 64),
    luToURun: new Uint8Array(buffer, 38976, 64),
    localS: new Uint8Array(buffer, 39040, 64),
    localU: new Uint8Array(buffer, 39104, 64),
    slabSdfSlot: new Int32Array(buffer, 39168, MAX_SLAB_SLOTS),
    slabMatSlot: new Int32Array(buffer, 39680, MAX_SLAB_SLOTS),
    outSdf: new Int8Array(buffer, 40960, 49152),
    outMat: new Uint8Array(buffer, 90112, 49152),
    slabSdf: new Int8Array(buffer, 139264, MAX_ACTIVE_SLAB_CHUNKS * SLAB_CHUNK_CELLS),
    slabMat: new Uint8Array(buffer, 303104, MAX_ACTIVE_SLAB_CHUNKS * SLAB_CHUNK_CELLS),
  };
}

function getBaseRuntime(): BaseKernelRuntime | null {
  if (forceTsFallback || wasmUnavailable) return null;
  if (baseRt !== null) {
    if (baseRt.ctxF64.buffer !== baseRt.exports.mem.buffer) {
      baseRt = bindBaseViews(baseRt.exports, baseRt.lastRingKey, baseRt.lastCtxRef);
    }
    return baseRt;
  }
  const mod = getBaseKernelWasmModule();
  if (mod === null) return null;
  try {
    // Prime @arcward/detmath live bindings so `env.dsin`/`env.dcos` bind directly to raw Wasm.
    dsin(0);
    dcos(0);
    const instance = new WebAssembly.Instance(mod, { env: { dsin, dcos } });
    const exports = instance.exports as unknown as BaseKernelExports;
    const { buffer } = exports.mem;

    // Populate GX[256] / GY[256] once, matching packages/noise/src/lattice.ts bit-for-bit.
    const gx = new Float64Array(buffer, 0, 256);
    const gy = new Float64Array(buffer, 2048, 256);
    const gradLen = Math.SQRT2;
    for (let i = 0; i < 256; i++) {
      const a = (i * 2 * Math.PI) / 256;
      gx[i] = dcos(a) * gradLen;
      gy[i] = dsin(a) * gradLen;
    }

    baseRt = bindBaseViews(exports);
    return baseRt;
  } catch {
    wasmUnavailable = true;
    return null;
  }
}

/** Returns the lazy synchronous volume-kernel runtime views, or null when Wasm is unavailable. */
export function getVolumeKernelRuntime(): VolumeKernelRuntime | null {
  if (forceTsFallback || wasmUnavailable) return null;
  if (volRt !== null) {
    if (volRt.scanQ.buffer !== volRt.exports.mem.buffer) {
      volRt = bindVolumeViews(volRt.exports);
    }
    return volRt;
  }
  const mod = getVolumeKernelWasmModule();
  if (mod === null) return null;
  try {
    const instance = new WebAssembly.Instance(mod);
    const exports = instance.exports as unknown as VolumeKernelExports;
    volRt = bindVolumeViews(exports);
    return volRt;
  } catch {
    wasmUnavailable = true;
    return null;
  }
}

function syncBaseContext(rt: BaseKernelRuntime, ctx: RingContext): boolean {
  if (!ctx?.provinceStyles || !ctx.provinceCdf || !ctx.builderOctaves) return false;
  if (rt.lastCtxRef === ctx && rt.lastRingKey === ctx.ringKey) return true;
  const styleCount = ctx.provinceStyles.length;
  if (styleCount <= 0 || styleCount > MAX_PROVINCE_STYLES || ctx.provinceCdf.length < styleCount) {
    return false;
  }
  if (
    ctx.builderOctaves.octaves !== BUILDER_OCTAVE_COUNT ||
    ctx.builderOctaves.firstPeriodY !== 0
  ) {
    return false;
  }

  for (let i = 0; i < BUILDER_OCTAVE_COUNT; i++) {
    rt.octH0Builder[i] = octaveStartH0(ctx.builderSeed, i);
  }
  const foundSeed = (ctx.fbmSeed ^ FOUNDATION_NOISE_SALT) >>> 0;
  for (let i = 0; i < FOUNDATION_NOISE_OCTAVES; i++) {
    rt.octH0Found[i] = octaveStartH0(foundSeed, i);
  }
  for (let i = 0; i < TERRAIN_OCTAVES; i++) {
    rt.octH0Fbm[i] = octaveStartH0(ctx.fbmSeed, i);
    rt.octH0Ridged[i] = octaveStartH0(ctx.ridgedSeed, i);
  }

  for (let i = 0; i < styleCount; i++) {
    rt.provCdf[i] = ctx.provinceCdf[i] as number;
    const st = ctx.provinceStyles[i];
    if (!st) return false;
    rt.styleAmp[i] = st.heightAmplitudeM;
    rt.styleRidge[i] = st.ridgeWeight;
    rt.styleTerrace[i] = st.terraceStepM;
  }

  rt.ctxF64[0] = ctx.tilesAround0;
  rt.ctxF64[1] = ctx.invTilesAround0;
  rt.ctxF64[2] = ctx.invHalfWidthM;
  rt.ctxF64[3] = ctx.builderPeriodS;
  rt.ctxF64[4] = ctx.builderSkew;
  rt.ctxF64[5] = ctx.builderBandPhase;
  rt.ctxF64[6] = ctx.builderBandAmp;
  rt.ctxF64[7] = ctx.builderSeaOffset;
  rt.ctxF64[8] = BUILDER_NORM;
  rt.ctxF64[9] = ctx.localPeriodS;
  rt.ctxF64[10] = LOCAL_OCTAVE_NORM;
  rt.ctxF64[11] = ctx.waterLevelM;
  rt.ctxF64[12] = ctx.foundationBandM;

  rt.ctxI32[0] = BUILDER_OCTAVE_COUNT;
  rt.ctxI32[1] = ctx.provincePeriodS;
  rt.ctxI32[2] = hashSeed(ctx.provinceSeed | 0);
  rt.ctxI32[3] = styleCount;
  rt.ctxI32[4] = TERRAIN_OCTAVES;

  try {
    rt.exports.resetCaches();
  } catch {
    return false;
  }
  rt.lastRingKey = ctx.ringKey;
  rt.lastCtxRef = ctx;
  return true;
}

/** True when both synchronous Wasm kernels are compiled and active. */
export function isVolumeWasmActive(): boolean {
  return getBaseRuntime() !== null && getVolumeKernelRuntime() !== null;
}

/** Direct synced Wasm base-height evaluator for hoisting outside per-step loops. */
export type SyncedBaseEvalFn = (ts0: number, s: number, u: number, octaveEnd: number) => number;

/**
 * Acquires the synced raw `evalBaseAt` Wasm export for `ctx`, allowing callers (e.g. raycast
 * loops) to hoist `getBaseRuntime` + `syncBaseContext` + validation outside inner loops.
 */
export function acquireSyncedBaseEval(ctx: RingContext): SyncedBaseEvalFn | null {
  const rt = getBaseRuntime();
  if (rt === null || !syncBaseContext(rt, ctx)) return null;
  return rt.exports.evalBaseAt;
}

/**
 * Executes the full Lipschitz sphere-trace + 28-step bisection against uncarved base terrain
 * inside `base-kernel.wasm` in a single JS->Wasm crossing.
 * Returns hit distance (`>= 0`), `-1` for a verified miss, or `null` when Wasm is disabled,
 * unavailable, or inputs are non-finite so callers can fall back to JS.
 */
export function raycastBaseGroundWasm(
  ctx: RingContext,
  ts0: number,
  s: number,
  u: number,
  h: number,
  ds: number,
  du: number,
  dh: number,
  maxDistM: number,
  octaveEnd = TERRAIN_OCTAVES,
): number | null {
  const rt = getBaseRuntime();
  if (rt === null || !syncBaseContext(rt, ctx)) return null;
  if (
    !Number.isFinite(ts0) ||
    !Number.isFinite(s) ||
    !Number.isFinite(u) ||
    !Number.isFinite(h) ||
    !Number.isFinite(ds) ||
    !Number.isFinite(du) ||
    !Number.isFinite(dh) ||
    !Number.isFinite(maxDistM) ||
    maxDistM <= 0 ||
    !Number.isFinite(ctx.maxPossibleHeightM) ||
    !Number.isInteger(octaveEnd) ||
    octaveEnd < 0 ||
    octaveEnd > TERRAIN_OCTAVES
  ) {
    return null;
  }
  try {
    return rt.exports.raycastBaseGround(
      ts0,
      s,
      u,
      h,
      ds,
      du,
      dh,
      maxDistM,
      ctx.maxPossibleHeightM,
      octaveEnd,
    );
  } catch {
    return null;
  }
}

/**
 * Evaluates uncarved ground elevation via `base-kernel.wasm` bit-exact with
 * `evalBaseHeightNormalised`, returning `null` if Wasm is disabled/unavailable.
 */
export function evalBaseHeightWasm(
  ctx: RingContext,
  ts0: number,
  s: number,
  u: number,
  octaveEnd = TERRAIN_OCTAVES,
): number | null {
  const rt = getBaseRuntime();
  if (rt === null || !syncBaseContext(rt, ctx)) return null;
  if (
    !Number.isFinite(ts0) ||
    !Number.isFinite(s) ||
    !Number.isFinite(u) ||
    !Number.isInteger(octaveEnd) ||
    octaveEnd < 0 ||
    octaveEnd > TERRAIN_OCTAVES
  ) {
    return null;
  }
  try {
    return rt.exports.evalBaseAt(ts0, s, u, octaveEnd);
  } catch {
    return null;
  }
}

/**
 * Fills an `ns x nu` row-major uncarved elevation grid into `out` via `base-kernel.wasm`,
 * returning `false` when Wasm is unavailable or `ns * nu` exceeds `MAX_GRID_CELLS`.
 */
export function fillBaseGridRectWasm(
  ctx: RingContext,
  ts0: number,
  s0: number,
  u0: number,
  ns: number,
  nu: number,
  stride: number,
  out: Float64Array,
): boolean {
  if (
    !out ||
    !Number.isInteger(ns) ||
    !Number.isInteger(nu) ||
    ns <= 0 ||
    nu <= 0 ||
    !Number.isFinite(ts0) ||
    !Number.isFinite(s0) ||
    !Number.isFinite(u0) ||
    !Number.isFinite(stride)
  ) {
    return false;
  }
  const total = ns * nu;
  if (total <= 0 || total > MAX_GRID_CELLS || out.length < total) return false;
  const rt = getBaseRuntime();
  if (rt === null || !syncBaseContext(rt, ctx)) return false;
  try {
    rt.exports.fillBaseGridRect(ts0, s0, u0, ns, nu, stride);
  } catch {
    return false;
  }
  out.set(rt.outGrid.subarray(0, total));
  return true;
}

const scratchWaterInfo: WaterInfo = emptyWaterInfo();

/** Evaluates uncarved ground elevation via Wasm with pure-TS fallback. */
export function evalBaseHeightFast(
  ctx: RingContext,
  ts0: number,
  s: number,
  u: number,
  octaveEnd = TERRAIN_OCTAVES,
): number {
  return (
    evalBaseHeightWasm(ctx, ts0, s, u, octaveEnd) ??
    evalBaseHeightNormalised(ctx, ts0, s, u, octaveEnd)
  );
}

/** Evaluates carved ground elevation for already-normalised `(nTs0, nS, u)`. */
export function evalHeightNormalisedFast(
  ctx: RingContext,
  nTs0: number,
  nS: number,
  u: number,
): number {
  const custom = resolveNonDefaultGenerator(ctx.spec);
  if (custom !== null) return custom.heightAt(ctx, nTs0, nS, u);
  const base =
    evalBaseHeightWasm(ctx, nTs0, nS, u, TERRAIN_OCTAVES) ??
    evalBaseHeightNormalised(ctx, nTs0, nS, u, TERRAIN_OCTAVES);
  return carvePoint(ctx, nTs0, nS, u, base, true, null);
}

/** Evaluates carved ground elevation at arbitrary `(ts0, s, u)` via Wasm base height. */
export function evalHeightFast(ctx: RingContext, ts0: number, s: number, u: number): number {
  const custom = resolveNonDefaultGenerator(ctx.spec);
  if (custom !== null) return custom.heightAt(ctx, ts0, s, u);
  const norm = normaliseSU(ctx.tilesAround0, ts0, s);
  const base =
    evalBaseHeightWasm(ctx, norm.ts0, norm.s, u, TERRAIN_OCTAVES) ??
    evalBaseHeightNormalised(ctx, norm.ts0, norm.s, u, TERRAIN_OCTAVES);
  return carvePoint(ctx, norm.ts0, norm.s, u, base, true, null);
}

/** Evaluates full-detail surface material at `(ts0, s, u)` matching `materialAt` bit-for-bit. */
export function evalMaterialFast(ctx: RingContext, ts0: number, s: number, u: number): MaterialId {
  const custom = resolveNonDefaultGenerator(ctx.spec);
  if (custom !== null) return custom.materialAt(ctx, ts0, s, u);
  const norm = normaliseSU(ctx.tilesAround0, ts0, s);
  const base =
    evalBaseHeightWasm(ctx, norm.ts0, norm.s, u, TERRAIN_OCTAVES) ??
    evalBaseHeightNormalised(ctx, norm.ts0, norm.s, u, TERRAIN_OCTAVES);
  const h = carvePoint(ctx, norm.ts0, norm.s, u, base, true, scratchWaterInfo);
  const surface = scratchWaterInfo.surfaceM;
  const uAbs = Math.abs(u * ctx.invHalfWidthM);
  if (h <= ctx.waterLevelM || h < surface) return ctx.materialIds.water;
  const dhds = (evalHeightFast(ctx, ts0, s + 1, u) - evalHeightFast(ctx, ts0, s - 1, u)) * 0.5;
  const dhdu = (evalHeightFast(ctx, ts0, s, u + 1) - evalHeightFast(ctx, ts0, s, u - 1)) * 0.5;
  const slope = Math.sqrt(dhds * dhds + dhdu * dhdu);
  return classifyMaterial(ctx, h, slope, uAbs, surface);
}

/**
 * Computes `baseFoundationHeightAt` via `base-kernel.wasm`, matching TS `foundation.ts`
 * (returning `null` if Wasm is disabled/unavailable or inputs are non-finite).
 */
export function evalBaseFoundationWasm(
  ctx: RingContext,
  ts0: number,
  s: number,
  u: number,
  groundH: number,
  rawSurfaceMat?: MaterialId,
): number | null {
  const rt = getBaseRuntime();
  if (rt === null || !syncBaseContext(rt, ctx)) return null;
  if (
    !Number.isFinite(ts0) ||
    !Number.isFinite(s) ||
    !Number.isFinite(u) ||
    !Number.isFinite(groundH)
  ) {
    return null;
  }
  const optionB = resolveVolumeOptionBBandPairs(ctx.spec) > 0;
  if (
    (optionB || (ctx.foundationBandM > 0 && groundH <= ctx.foundationBandM)) &&
    (rawSurfaceMat ?? evalMaterialFast(ctx, ts0, s, u)) === ctx.materialIds.foundation
  ) {
    return groundH;
  }
  try {
    return rt.exports.evalBaseFoundationAt(ts0, s, u, groundH);
  } catch {
    return null;
  }
}

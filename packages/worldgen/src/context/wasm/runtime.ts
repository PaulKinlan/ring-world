// Lazy synchronous WebAssembly runtime for @arcward/worldgen RingContext:
// sea-level calibration (`calibrateSeaOffset`) and jittered-grid Voronoi province evaluation.
//
// `context-kernel.wasm` is <= 4,096 bytes with zero WASM imports so `new WebAssembly.Module`
// and `new WebAssembly.Instance(mod, {})` run synchronously on main threads, Web Workers,
// and Node. Environments disallowing dynamic Wasm compilation fall back transparently to TS.
import { dcos, dsin } from '@arcward/detmath';
import { createWasmIdleController } from '../wasm-idle.ts';
import { CONTEXT_KERNEL_WASM_B64 } from './bytes.ts';

const P2 = 0x85eb_ca77;
const P3 = 0xc2b2_ae3d;
const P4 = 0x27d4_eb2f;
const P5 = 0x1656_67b1;
const OCTAVE_TAG = 0x6f63_7476;
const BUILDER_OCTAVES = 3;

export const MAX_CONTEXT_PROVINCE_STYLES = 64;
export const CONTEXT_PROVINCE_BATCH_MAX = 1024;
const MAX_PROVINCE_PERIOD_S = 0x7fff_ffff;

// Offsets matching context-kernel.wat (1 page = 65,536 bytes).
const OFF_GXY = 0;
const OFF_OCT_H0 = 4096;
const OFF_PROV_CDF = 12816;
const OFF_STYLE_AMP = 13328;
const OFF_STYLE_RIDGE = 13840;
const OFF_OUT_WEIGHTS = 14536;
const OFF_OUT_AMP = 14608;
const OFF_OUT_STYLE_IDX = 14624;
const OFF_OUT_DOMINANT = 14660;
const OFF_IN_SNORM = 16384;
const OFF_IN_UNORM = 24576;
const OFF_OUT_DOM_ARR = 32768;
const OFF_OUT_CS_ARR = 36864;
const OFF_OUT_CU_ARR = 40960;
const OFF_OUT_AMP_ARR = 45056;
const OFF_OUT_RIDGE_ARR = 53248;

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

function decodeBase64(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export interface ContextKernelProvinceStyle {
  readonly heightAmplitudeM: number;
  readonly ridgeWeight: number;
}

export interface ContextKernelBlendOut {
  dominantIndex: number;
  cellS: number;
  cellU: number;
  heightAmplitudeM: number;
  ridgeWeight: number;
  count: number;
  readonly weights: Float64Array;
  readonly styleIndices: Int32Array;
}

interface ContextKernelExports {
  mem: WebAssembly.Memory;
  calibrate_sea_offset(
    oceanFraction: number,
    calSeed: number,
    periodS: number,
    skew: number,
    bandPhase: number,
    bandAmp: number,
  ): number;
  sample_province_scalar(
    pSeed: number,
    periodS: number,
    cdfLen: number,
    maxStyleIdx: number,
    sNorm: number,
    uNorm: number,
  ): number;
  sample_province_batch(
    pSeed: number,
    periodS: number,
    cdfLen: number,
    maxStyleIdx: number,
    count: number,
  ): void;
}

interface ContextKernelRuntime {
  readonly exports: ContextKernelExports;
  readonly gxy: Float64Array;
  readonly octH0: Int32Array;
  readonly provCdf: Float64Array;
  readonly styleAmp: Float64Array;
  readonly styleRidge: Float64Array;
  readonly outWeights: Float64Array;
  readonly outScalarF64: Float64Array;
  readonly outStyleIndices: Int32Array;
  readonly outScalarI32: Int32Array;
  readonly inSNorm: Float64Array;
  readonly inUNorm: Float64Array;
  readonly outDomArr: Int32Array;
  readonly outCSArr: Int32Array;
  readonly outCUArr: Int32Array;
  readonly outAmpArr: Float64Array;
  readonly outRidgeArr: Float64Array;
  lastBuilderSeed: number | null;
  lastCdf: Float64Array | null;
  lastStyles: readonly ContextKernelProvinceStyle[] | null;
}

let cachedBytes: Uint8Array<ArrayBuffer> | null = null;
let cachedModule: WebAssembly.Module | null = null;
let runtime: ContextKernelRuntime | null = null;
let wasmUnavailable = false;
let forceTsFallback = false;
const idleController = createWasmIdleController(() => {
  runtime = null;
});

/** Releases the 1-page RingContext WASM instance while keeping the compiled Module cached. */
export function disposeContextWasmInstance(): void {
  idleController.dispose();
}

/** Returns the raw compiled `context-kernel.wasm` bytes (<= 4,096 bytes). */
export function getContextWasmBytes(): Uint8Array<ArrayBuffer> {
  if (cachedBytes === null) cachedBytes = decodeBase64(CONTEXT_KERNEL_WASM_B64);
  return cachedBytes;
}

/** Compiles and caches the synchronous WebAssembly module, or returns null if unavailable. */
export function getContextWasmModule(): WebAssembly.Module | null {
  if (forceTsFallback || wasmUnavailable) return null;
  if (cachedModule !== null) return cachedModule;
  try {
    cachedModule = new WebAssembly.Module(getContextWasmBytes());
    return cachedModule;
  } catch {
    wasmUnavailable = true;
    return null;
  }
}

function getRuntime(): ContextKernelRuntime | null {
  if (forceTsFallback || wasmUnavailable) return null;
  if (runtime !== null) {
    idleController.touch();
    return runtime;
  }
  const mod = getContextWasmModule();
  if (mod === null) return null;
  try {
    const inst = new WebAssembly.Instance(mod, {});
    const exports = inst.exports as unknown as ContextKernelExports;
    const buf = exports.mem.buffer;
    const gxy = new Float64Array(buf, OFF_GXY, 512);
    const twoPiOver256 = (2 * Math.PI) / 256;
    for (let i = 0; i < 256; i++) {
      const a = i * twoPiOver256;
      gxy[i * 2] = dcos(a) * Math.SQRT2;
      gxy[i * 2 + 1] = dsin(a) * Math.SQRT2;
    }
    runtime = {
      exports,
      gxy,
      octH0: new Int32Array(buf, OFF_OCT_H0, BUILDER_OCTAVES),
      provCdf: new Float64Array(buf, OFF_PROV_CDF, MAX_CONTEXT_PROVINCE_STYLES),
      styleAmp: new Float64Array(buf, OFF_STYLE_AMP, MAX_CONTEXT_PROVINCE_STYLES),
      styleRidge: new Float64Array(buf, OFF_STYLE_RIDGE, MAX_CONTEXT_PROVINCE_STYLES),
      outWeights: new Float64Array(buf, OFF_OUT_WEIGHTS, 9),
      outScalarF64: new Float64Array(buf, OFF_OUT_AMP, 2),
      outStyleIndices: new Int32Array(buf, OFF_OUT_STYLE_IDX, 9),
      outScalarI32: new Int32Array(buf, OFF_OUT_DOMINANT, 4),
      inSNorm: new Float64Array(buf, OFF_IN_SNORM, CONTEXT_PROVINCE_BATCH_MAX),
      inUNorm: new Float64Array(buf, OFF_IN_UNORM, CONTEXT_PROVINCE_BATCH_MAX),
      outDomArr: new Int32Array(buf, OFF_OUT_DOM_ARR, CONTEXT_PROVINCE_BATCH_MAX),
      outCSArr: new Int32Array(buf, OFF_OUT_CS_ARR, CONTEXT_PROVINCE_BATCH_MAX),
      outCUArr: new Int32Array(buf, OFF_OUT_CU_ARR, CONTEXT_PROVINCE_BATCH_MAX),
      outAmpArr: new Float64Array(buf, OFF_OUT_AMP_ARR, CONTEXT_PROVINCE_BATCH_MAX),
      outRidgeArr: new Float64Array(buf, OFF_OUT_RIDGE_ARR, CONTEXT_PROVINCE_BATCH_MAX),
      lastBuilderSeed: null,
      lastCdf: null,
      lastStyles: null,
    };
    idleController.touch();
    return runtime;
  } catch {
    wasmUnavailable = true;
    return null;
  }
}

/** Forces pure-TypeScript fallback (for parity testing and environment simulation). */
export function setForceContextTsFallback(force: boolean): void {
  forceTsFallback = force;
}

export function isForceContextTsFallback(): boolean {
  return forceTsFallback;
}

export function hasContextWasmSupport(): boolean {
  return getRuntime() !== null;
}

function syncProvinceTables(
  rt: ContextKernelRuntime,
  cdf: Float64Array,
  styles: readonly ContextKernelProvinceStyle[],
): void {
  if (rt.lastCdf !== cdf) {
    rt.provCdf.set(cdf);
    rt.lastCdf = cdf;
  }
  if (rt.lastStyles !== styles) {
    const n = styles.length;
    for (let i = 0; i < n; i++) {
      const s = styles[i] as ContextKernelProvinceStyle;
      rt.styleAmp[i] = s.heightAmplitudeM;
      rt.styleRidge[i] = s.ridgeWeight;
    }
    rt.lastStyles = styles;
  }
}

/**
 * Evaluates and sorts the 64x17 stratified builder sea-level calibration grid in WASM.
 * Returns `null` when WASM is unavailable or inputs are outside the safe finite domain.
 */
export function calibrateSeaOffsetWasm(
  oceanFraction: number,
  calSeed: number,
  builderSeed: number,
  builderPeriodS: number,
  builderSkew: number,
  builderBandPhase: number,
  builderBandAmp: number,
): number | null {
  const rt = getRuntime();
  if (rt === null) return null;
  if (
    !Number.isFinite(oceanFraction) ||
    !Number.isInteger(builderPeriodS) ||
    builderPeriodS < 1 ||
    builderPeriodS > 4096 ||
    !Number.isFinite(builderSkew) ||
    !Number.isFinite(builderBandPhase) ||
    !Number.isFinite(builderBandAmp) ||
    Math.abs(builderSkew) > 1e6 ||
    Math.abs(builderBandPhase) > 1e6
  ) {
    return null;
  }
  const bSeed = builderSeed | 0;
  if (rt.lastBuilderSeed !== bSeed) {
    for (let i = 0; i < BUILDER_OCTAVES; i++) {
      rt.octH0[i] = octaveStartH0(bSeed, i);
    }
    rt.lastBuilderSeed = bSeed;
  }
  return rt.exports.calibrate_sea_offset(
    oceanFraction,
    calSeed | 0,
    builderPeriodS | 0,
    builderSkew,
    builderBandPhase,
    builderBandAmp,
  );
}

/**
 * Evaluates a single jittered-grid Voronoi province query into `out` via WASM.
 * Returns `false` if WASM is disabled/unavailable or style tables exceed 64 entries.
 */
export function sampleProvinceWasm(
  provinceSeed: number,
  provincePeriodS: number,
  provinceCdf: Float64Array,
  provinceStyles: readonly ContextKernelProvinceStyle[],
  sNorm: number,
  uNorm: number,
  out: ContextKernelBlendOut,
): boolean {
  const rt = getRuntime();
  if (rt === null) return false;
  if (
    !Number.isFinite(provincePeriodS) ||
    provincePeriodS < 1 ||
    provinceStyles.length === 0 ||
    provinceCdf.length === 0 ||
    provinceStyles.length > MAX_CONTEXT_PROVINCE_STYLES ||
    provinceCdf.length > MAX_CONTEXT_PROVINCE_STYLES
  ) {
    return false;
  }
  syncProvinceTables(rt, provinceCdf, provinceStyles);
  const periodS = Math.min(MAX_PROVINCE_PERIOD_S, Math.floor(provincePeriodS));
  const count = rt.exports.sample_province_scalar(
    provinceSeed | 0,
    periodS | 0,
    provinceCdf.length,
    provinceStyles.length - 1,
    sNorm,
    uNorm,
  );
  if (count <= 0) {
    out.dominantIndex = 0;
    out.cellS = 0;
    out.cellU = 0;
    out.heightAmplitudeM = 0;
    out.ridgeWeight = 0;
    out.count = 0;
    out.weights.fill(0);
    out.styleIndices.fill(0);
    return true;
  }
  out.dominantIndex = rt.outScalarI32[0] as number;
  out.cellS = rt.outScalarI32[1] as number;
  out.cellU = rt.outScalarI32[2] as number;
  out.count = count;
  out.heightAmplitudeM = rt.outScalarF64[0] as number;
  out.ridgeWeight = rt.outScalarF64[1] as number;
  for (let i = 0; i < count; i++) {
    out.weights[i] = rt.outWeights[i] as number;
    out.styleIndices[i] = rt.outStyleIndices[i] as number;
  }
  return true;
}

/**
 * Evaluates a batch of `count` `(sNorm, uNorm)` province queries in a single WASM call,
 * chunking internally at `CONTEXT_PROVINCE_BATCH_MAX` (1,024).
 */
export function sampleProvinceBatchWasm(
  provinceSeed: number,
  provincePeriodS: number,
  provinceCdf: Float64Array,
  provinceStyles: readonly ContextKernelProvinceStyle[],
  sNorms: Float64Array,
  uNorms: Float64Array,
  count: number,
  outDominant: Int32Array,
  outCellS: Int32Array,
  outCellU: Int32Array,
  outAmp: Float64Array,
  outRidge: Float64Array,
): boolean {
  const rt = getRuntime();
  if (rt === null) return false;
  if (
    !Number.isFinite(provincePeriodS) ||
    provincePeriodS < 1 ||
    provinceStyles.length === 0 ||
    provinceCdf.length === 0 ||
    provinceStyles.length > MAX_CONTEXT_PROVINCE_STYLES ||
    provinceCdf.length > MAX_CONTEXT_PROVINCE_STYLES
  ) {
    return false;
  }
  syncProvinceTables(rt, provinceCdf, provinceStyles);
  const periodS = Math.min(MAX_PROVINCE_PERIOD_S, Math.floor(provincePeriodS));
  const pSeed = provinceSeed | 0;
  const cdfLen = provinceCdf.length;
  const maxStyleIdx = provinceStyles.length - 1;
  let offset = 0;
  while (offset < count) {
    const chunk = Math.min(CONTEXT_PROVINCE_BATCH_MAX, count - offset);
    rt.inSNorm.set(sNorms.subarray(offset, offset + chunk));
    rt.inUNorm.set(uNorms.subarray(offset, offset + chunk));
    rt.exports.sample_province_batch(pSeed, periodS | 0, cdfLen, maxStyleIdx, chunk);
    outDominant.set(rt.outDomArr.subarray(0, chunk), offset);
    outCellS.set(rt.outCSArr.subarray(0, chunk), offset);
    outCellU.set(rt.outCUArr.subarray(0, chunk), offset);
    outAmp.set(rt.outAmpArr.subarray(0, chunk), offset);
    outRidge.set(rt.outRidgeArr.subarray(0, chunk), offset);
    offset += chunk;
  }
  return true;
}

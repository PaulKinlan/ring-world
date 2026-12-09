// Lazy synchronous WebAssembly runtime for scalar @arcward/worldgen terrain base-height
// queries (issue #1628; decision 2026-12-09-wat-wasm-for-hot-algorithms).
//
// `scalar-kernel.wasm` is strictly <= 4,096 bytes so `new WebAssembly.Module` compiles
// synchronously on browser main threads, Web Workers, and Node without async public APIs.
// Environments that disallow dynamic Wasm compilation (such as Cloudflare Workers) fall
// back transparently to `evalBaseHeightNormalisedTs` in `layers.ts`.
import { dcos, dsin } from '@arcward/detmath';
import { LOCAL_GAIN, type RingContext, TERRAIN_OCTAVES } from '../../context/ring-context.ts';
import { SCALAR_KERNEL_WASM_B64 } from './bytes.ts';

const MAX_PROVINCE_STYLES = 64;
const BUILDER_OCTAVE_COUNT = 3;
const BUILDER_GAIN = 0.5;
const MAX_COORD_S = 1e14;
const MAX_COORD_U = 1e9;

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

interface ScalarKernelExports {
  mem: WebAssembly.Memory;
  resetCache(): void;
  evalBaseHeight(ts0: number, s: number, u: number, octaveEnd: number): number;
}

interface ScalarKernelRuntime {
  readonly exports: ScalarKernelExports;
  readonly octH0Builder: Int32Array;
  readonly octH0Fbm: Int32Array;
  readonly octH0Ridged: Int32Array;
  readonly provCdf: Float64Array;
  readonly styleAmp: Float64Array;
  readonly styleRidge: Float64Array;
  readonly styleTerrace: Float64Array;
  readonly params: Float64Array;
  readonly iparams: Int32Array;
  lastCtx: RingContext | null;
}

let cachedBytes: Uint8Array<ArrayBuffer> | null = null;
let cachedModule: WebAssembly.Module | null = null;
let runtime: ScalarKernelRuntime | null = null;
let wasmUnavailable = false;
let forceTsFallback = false;

/** Returns the raw compiled `scalar-kernel.wasm` bytes (<= 4,096 bytes). */
export function getTerrainScalarWasmBytes(): Uint8Array<ArrayBuffer> {
  if (cachedBytes === null) cachedBytes = decodeBase64(SCALAR_KERNEL_WASM_B64);
  return cachedBytes;
}

/** Compiles and caches the synchronous WebAssembly module, or returns null if unavailable. */
export function getTerrainScalarWasmModule(): WebAssembly.Module | null {
  if (wasmUnavailable) return null;
  if (cachedModule !== null) return cachedModule;
  try {
    if (typeof WebAssembly !== 'object' || typeof WebAssembly.Module !== 'function') {
      wasmUnavailable = true;
      return null;
    }
    cachedModule = new WebAssembly.Module(getTerrainScalarWasmBytes());
    return cachedModule;
  } catch {
    wasmUnavailable = true;
    return null;
  }
}

/**
 * Installs a pre-compiled scalar terrain kernel module (e.g. transferred across workers via
 * `postMessage`) if not yet compiled in this realm.
 */
export function seedTerrainScalarWasmModule(mod: WebAssembly.Module): void {
  if (
    cachedModule === null &&
    typeof WebAssembly === 'object' &&
    typeof WebAssembly.Module === 'function' &&
    mod instanceof WebAssembly.Module
  ) {
    cachedModule = mod;
    wasmUnavailable = false;
  }
}

/** Test-only toggle simulating runtimes without dynamic WASM compilation (e.g. Cloudflare Workers). */
export function setForceTerrainScalarTsFallback(force: boolean): void {
  forceTsFallback = force;
}

function getRuntime(): ScalarKernelRuntime | null {
  if (forceTsFallback || wasmUnavailable) return null;
  if (runtime !== null) return runtime;
  const mod = getTerrainScalarWasmModule();
  if (mod === null) return null;
  try {
    // Prime @arcward/detmath trig live bindings before instantiating so `env.dsin` and
    // `env.dcos` bind directly to raw WebAssembly exports (zero JS trampoline).
    dsin(0);
    dcos(0);
    const instance = new WebAssembly.Instance(mod, { env: { dsin, dcos } });
    const exports = instance.exports as unknown as ScalarKernelExports;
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

    runtime = {
      exports,
      octH0Builder: new Int32Array(buffer, 4096, 4),
      octH0Fbm: new Int32Array(buffer, 4112, 16),
      octH0Ridged: new Int32Array(buffer, 4176, 16),
      provCdf: new Float64Array(buffer, 4240, MAX_PROVINCE_STYLES),
      styleAmp: new Float64Array(buffer, 4752, MAX_PROVINCE_STYLES),
      styleRidge: new Float64Array(buffer, 5264, MAX_PROVINCE_STYLES),
      styleTerrace: new Float64Array(buffer, 5776, MAX_PROVINCE_STYLES),
      params: new Float64Array(buffer, 6784, 9),
      iparams: new Int32Array(buffer, 6912, 3),
      lastCtx: null,
    };
    return runtime;
  } catch {
    wasmUnavailable = true;
    return null;
  }
}

/** Returns true when the synchronous WAT scalar terrain kernel is active in this runtime. */
export function isTerrainScalarWasmAvailable(): boolean {
  return getRuntime() !== null;
}

function ensureRingTables(rt: ScalarKernelRuntime, ctx: RingContext): boolean {
  if (rt.lastCtx === ctx) return true;
  if (
    !ctx ||
    typeof ctx !== 'object' ||
    !Array.isArray(ctx.provinceStyles) ||
    !ctx.provinceCdf ||
    !ctx.builderOctaves ||
    typeof ctx.builderOctaves !== 'object' ||
    !ctx.localOctaves ||
    typeof ctx.localOctaves !== 'object'
  ) {
    return false;
  }
  const styleCount = ctx.provinceStyles.length;
  if (
    styleCount === 0 ||
    styleCount > MAX_PROVINCE_STYLES ||
    ctx.provinceCdf.length < styleCount ||
    !Number.isInteger(ctx.builderPeriodS) ||
    ctx.builderPeriodS <= 0 ||
    !Number.isInteger(ctx.provincePeriodS) ||
    ctx.provincePeriodS <= 0 ||
    !Number.isInteger(ctx.localPeriodS) ||
    ctx.localPeriodS <= 0 ||
    !Number.isFinite(ctx.invTilesAround0) ||
    ctx.invTilesAround0 <= 0 ||
    !Number.isFinite(ctx.invHalfWidthM) ||
    ctx.invHalfWidthM <= 0 ||
    !Number.isFinite(ctx.builderSeaOffset) ||
    !Number.isFinite(ctx.builderSkew) ||
    !Number.isFinite(ctx.builderBandPhase) ||
    !Number.isFinite(ctx.builderBandAmp) ||
    ctx.builderOctaves.octaves !== BUILDER_OCTAVE_COUNT ||
    ctx.builderOctaves.gain !== BUILDER_GAIN ||
    ctx.builderOctaves.firstPeriodY !== 0 ||
    ctx.localOctaves.octaves !== TERRAIN_OCTAVES ||
    ctx.localOctaves.gain !== LOCAL_GAIN ||
    ctx.localOctaves.firstPeriodY !== 0
  ) {
    return false;
  }

  const styles = ctx.provinceStyles;
  const cdf = ctx.provinceCdf;
  for (let i = 0; i < styleCount; i++) {
    const s = styles[i];
    const cVal = cdf[i];
    if (
      !s ||
      typeof s !== 'object' ||
      !Number.isFinite(cVal) ||
      !Number.isFinite(s.heightAmplitudeM) ||
      !Number.isFinite(s.ridgeWeight) ||
      !Number.isFinite(s.terraceStepM)
    ) {
      return false;
    }
  }

  rt.lastCtx = null;
  for (let i = 0; i < BUILDER_OCTAVE_COUNT; i++) {
    rt.octH0Builder[i] = octaveStartH0(ctx.builderSeed, i);
  }
  for (let i = 0; i < TERRAIN_OCTAVES; i++) {
    rt.octH0Fbm[i] = octaveStartH0(ctx.fbmSeed, i);
    rt.octH0Ridged[i] = octaveStartH0(ctx.ridgedSeed, i);
  }
  for (let i = 0; i < styleCount; i++) {
    const s = styles[i] as NonNullable<(typeof styles)[number]>;
    rt.provCdf[i] = cdf[i] as number;
    rt.styleAmp[i] = s.heightAmplitudeM;
    rt.styleRidge[i] = s.ridgeWeight;
    rt.styleTerrace[i] = s.terraceStepM;
  }

  rt.params[0] = ctx.builderPeriodS;
  rt.params[1] = ctx.builderSkew;
  rt.params[2] = ctx.builderBandPhase;
  rt.params[3] = ctx.builderBandAmp;
  rt.params[4] = ctx.builderSeaOffset;
  rt.params[5] = ctx.invTilesAround0;
  rt.params[6] = ctx.invHalfWidthM;
  rt.params[7] = ctx.localPeriodS;
  rt.params[8] = LOCAL_OCTAVE_NORM;

  rt.iparams[0] = ctx.provincePeriodS | 0;
  rt.iparams[1] = hashSeed(ctx.provinceSeed | 0);
  rt.iparams[2] = styleCount | 0;

  rt.exports.resetCache();
  rt.lastCtx = ctx;
  return true;
}

/**
 * Evaluates uncarved ground base height at normalised `(ts0, s, u, octaveEnd)` via synchronous
 * WebAssembly, matching `evalBaseHeightNormalisedTs` bit-for-bit (0-ULP). Returns `null` when
 * WASM is disabled or inputs fall outside i32 lattice range so callers fall back to TS cleanly.
 */
export function evalBaseHeightScalarWasm(
  ctx: RingContext,
  ts0: number,
  s: number,
  u: number,
  octaveEnd: number,
): number | null {
  if (
    forceTsFallback ||
    !Number.isInteger(octaveEnd) ||
    octaveEnd < 0 ||
    octaveEnd > TERRAIN_OCTAVES ||
    !Number.isFinite(ts0) ||
    !Number.isFinite(s) ||
    !Number.isFinite(u) ||
    Math.abs(ts0) >= MAX_COORD_S ||
    Math.abs(s) >= MAX_COORD_S ||
    Math.abs(u) >= MAX_COORD_U
  ) {
    return null;
  }
  const rt = getRuntime();
  if (rt === null || !ensureRingTables(rt, ctx)) return null;
  try {
    return rt.exports.evalBaseHeight(ts0, s, u, octaveEnd);
  } catch {
    rt.lastCtx = null;
    return null;
  }
}

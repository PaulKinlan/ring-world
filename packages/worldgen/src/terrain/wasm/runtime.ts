// Lazy synchronous WebAssembly runtime for @arcward/worldgen terrain tile generation
// (issue #1096; decision 2026-12-09-wat-wasm-for-hot-algorithms).
//
// `terrain-kernel.wasm` is strictly <= 4,096 bytes so `new WebAssembly.Module` compiles
// synchronously on browser main threads, Web Workers, and Node without async public APIs.
// Environments that disallow dynamic Wasm compilation (such as Cloudflare Workers) fall
// back transparently to the pure-TypeScript path in `tile.ts`.
import { TILE_BASE_M, TILE_HEIGHT_SAMPLES, TILE_MATERIAL_SAMPLES } from '@arcward/core';
import { dcos, dsin } from '@arcward/detmath';
import {
  evalBuilderRowTerms,
  LOCAL_CELL0_M,
  LOCAL_GAIN,
  LOCAL_TILES_PER_CELL0,
  type RingContext,
  TERRAIN_OCTAVES,
} from '../../context/ring-context.ts';
import { evalRimScale, snowLineForUAbs } from '../layers.ts';
import { TERRAIN_KERNEL_WASM_B64 } from './bytes.ts';

const MAX_PROVINCE_STYLES = 64;
const BUILDER_OCTAVE_COUNT = 3;
const BUILDER_GAIN = 0.5;
const INV_TILE_BASE = 1 / TILE_BASE_M; // 2^-6, exact
const INV_LOCAL_TILES = 1 / LOCAL_TILES_PER_CELL0; // 2^-6, exact
const INV_LOCAL_CELL0 = 1 / LOCAL_CELL0_M; // 2^-12, exact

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

interface TerrainKernelExports {
  mem: WebAssembly.Memory;
  fillTileBaseHeights(
    builderPeriodS: number,
    builderSeaOffset: number,
    provincePeriodS: number,
    provinceSeed: number,
    styleCount: number,
    localPeriodS: number,
    octaveEnd: number,
    localNorm: number,
  ): void;
  classifyTileMaterials(
    invTwoStep: number,
    waterLevelM: number,
    foundationBandM: number,
    hasWater: number,
    idWater: number,
    idSand: number,
    idGrass: number,
    idRock: number,
    idSnow: number,
    idFoundation: number,
  ): void;
}

interface TerrainKernelRuntime {
  readonly exports: TerrainKernelExports;
  readonly octH0Builder: Int32Array;
  readonly octH0Fbm: Int32Array;
  readonly octH0Ridged: Int32Array;
  readonly provCdf: Float64Array;
  readonly styleAmp: Float64Array;
  readonly styleRidge: Float64Array;
  readonly styleTerrace: Float64Array;
  readonly colSNorm: Float64Array;
  readonly colXB: Float64Array;
  readonly colXL: Float64Array;
  readonly rowUNorm: Float64Array;
  readonly rowYB: Float64Array;
  readonly rowBands: Float64Array;
  readonly rowRimScale: Float64Array;
  readonly rowYL: Float64Array;
  readonly rowSnowLine: Float64Array;
  readonly outBaseH: Float64Array;
  readonly matHeights: Float32Array;
  readonly matWaterSurf: Float32Array;
  readonly matOut: Uint8Array;
  lastCtx: RingContext | null;
}

let cachedBytes: Uint8Array<ArrayBuffer> | null = null;
let cachedModule: WebAssembly.Module | null = null;
let runtime: TerrainKernelRuntime | null = null;
let wasmUnavailable = false;
const rowBuilderScratch = { yB: 0, bands: 0 };

/** Returns the raw compiled `terrain-kernel.wasm` bytes (<= 4,096 bytes). */
export function getTerrainKernelWasmBytes(): Uint8Array<ArrayBuffer> {
  if (cachedBytes === null) cachedBytes = decodeBase64(TERRAIN_KERNEL_WASM_B64);
  return cachedBytes;
}

/** Compiles and caches the synchronous WebAssembly module, or returns null if unavailable. */
export function getTerrainKernelWasmModule(): WebAssembly.Module | null {
  if (wasmUnavailable) return null;
  if (cachedModule !== null) return cachedModule;
  try {
    if (typeof WebAssembly !== 'object' || typeof WebAssembly.Module !== 'function') {
      wasmUnavailable = true;
      return null;
    }
    cachedModule = new WebAssembly.Module(getTerrainKernelWasmBytes());
    return cachedModule;
  } catch {
    wasmUnavailable = true;
    return null;
  }
}

/**
 * Installs a pre-compiled terrain kernel module (e.g. transferred across workers via
 * `postMessage`) if not yet compiled in this realm.
 */
export function seedTerrainKernelWasmModule(mod: WebAssembly.Module): void {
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

function getRuntime(): TerrainKernelRuntime | null {
  if (runtime !== null) return runtime;
  if (wasmUnavailable) return null;
  const mod = getTerrainKernelWasmModule();
  if (mod === null) return null;
  try {
    // Prime @arcward/detmath trig live bindings before instantiating so `env.dsin`
    // binds directly to the raw WebAssembly function export (zero JS trampoline).
    dsin(0);
    const instance = new WebAssembly.Instance(mod, { env: { dsin } });
    const exports = instance.exports as unknown as TerrainKernelExports;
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
      colSNorm: new Float64Array(buffer, 6400, TILE_HEIGHT_SAMPLES),
      colXB: new Float64Array(buffer, 6944, TILE_HEIGHT_SAMPLES),
      colXL: new Float64Array(buffer, 7488, TILE_HEIGHT_SAMPLES),
      rowUNorm: new Float64Array(buffer, 8032, TILE_HEIGHT_SAMPLES),
      rowYB: new Float64Array(buffer, 8576, TILE_HEIGHT_SAMPLES),
      rowBands: new Float64Array(buffer, 9120, TILE_HEIGHT_SAMPLES),
      rowRimScale: new Float64Array(buffer, 9664, TILE_HEIGHT_SAMPLES),
      rowYL: new Float64Array(buffer, 10208, TILE_HEIGHT_SAMPLES),
      rowSnowLine: new Float64Array(buffer, 10752, TILE_HEIGHT_SAMPLES),
      outBaseH: new Float64Array(buffer, 16384, TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES),
      matHeights: new Float32Array(buffer, 200704, TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES),
      matWaterSurf: new Float32Array(buffer, 218688, TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES),
      matOut: new Uint8Array(buffer, 235648, TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES),
      lastCtx: null,
    };
    return runtime;
  } catch {
    wasmUnavailable = true;
    return null;
  }
}

/** Returns true when the synchronous WAT terrain kernel is available in this runtime. */
export function isTerrainWasmAvailable(): boolean {
  return getRuntime() !== null;
}

const HEIGHT_COUNT = TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES;
const MATERIAL_COUNT = TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES;

function ensureRingTables(rt: TerrainKernelRuntime, ctx: RingContext): boolean {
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
  rt.lastCtx = ctx;
  return true;
}

/**
 * Evaluates all 67x67 uncarved tile base heights in WebAssembly linear memory, matching
 * `evalBaseHeightNormalised` bit-for-bit. Returns a persistent `Float64Array` view over the
 * WASM output buffer (overwritten by the next call), or `null` if Wasm is unavailable.
 */
export function fillTileBaseHeightsWasm(
  ctx: RingContext,
  colTs0: Float64Array,
  colS: Float64Array,
  baseTuVert: number,
  step: number,
  octaveEnd: number,
): Float64Array | null {
  if (
    !(colTs0 instanceof Float64Array) ||
    !(colS instanceof Float64Array) ||
    colTs0.length < TILE_HEIGHT_SAMPLES ||
    colS.length < TILE_HEIGHT_SAMPLES ||
    !Number.isInteger(octaveEnd) ||
    octaveEnd < 0 ||
    octaveEnd > TERRAIN_OCTAVES ||
    !Number.isFinite(baseTuVert) ||
    !Number.isFinite(step) ||
    step <= 0
  ) {
    return null;
  }
  const rt = getRuntime();
  if (rt === null || !ensureRingTables(rt, ctx)) return null;

  const invTilesAround0 = ctx.invTilesAround0;
  const builderPeriodS = ctx.builderPeriodS;
  const localPeriodS = ctx.localPeriodS;
  const invHalfW = ctx.invHalfWidthM;
  const builderSkew = ctx.builderSkew;
  const builderBandPhase = ctx.builderBandPhase;
  const builderBandAmp = ctx.builderBandAmp;

  const colSNorm = rt.colSNorm;
  const colXB = rt.colXB;
  const colXL = rt.colXL;
  const rowUNorm = rt.rowUNorm;
  const rowYB = rt.rowYB;
  const rowBands = rt.rowBands;
  const rowRimScale = rt.rowRimScale;
  const rowYL = rt.rowYL;

  for (let col = 0; col < TILE_HEIGHT_SAMPLES; col++) {
    const cTs = colTs0[col] as number;
    const cS = colS[col] as number;
    if (!Number.isFinite(cTs) || cTs < 0 || !Number.isFinite(cS) || cS < 0) return null;
    const tilePosS = cTs + cS * INV_TILE_BASE;
    let sNorm = tilePosS * invTilesAround0;
    if (!Number.isFinite(sNorm)) return null;
    if (sNorm >= 1) sNorm = 0;
    colSNorm[col] = sNorm;
    colXB[col] = sNorm * builderPeriodS;
    let xL = tilePosS * INV_LOCAL_TILES;
    if (xL >= localPeriodS) xL = 0;
    colXL[col] = xL;
  }

  for (let row = 0; row < TILE_HEIGHT_SAMPLES; row++) {
    const u = (baseTuVert + (row - 1)) * step;
    if (!Number.isFinite(u)) return null;
    const uNorm = u * invHalfW;
    rowUNorm[row] = uNorm;
    evalBuilderRowTerms(builderSkew, builderBandPhase, builderBandAmp, uNorm, rowBuilderScratch);
    rowYB[row] = rowBuilderScratch.yB;
    rowBands[row] = rowBuilderScratch.bands;
    rowRimScale[row] = evalRimScale(uNorm < 0 ? -uNorm : uNorm);
    rowYL[row] = u * INV_LOCAL_CELL0;
  }

  try {
    rt.exports.fillTileBaseHeights(
      builderPeriodS,
      ctx.builderSeaOffset,
      ctx.provincePeriodS,
      ctx.provinceSeed | 0,
      ctx.provinceStyles.length,
      localPeriodS,
      octaveEnd,
      LOCAL_OCTAVE_NORM,
    );
  } catch {
    rt.lastCtx = null;
    return null;
  }
  return rt.outBaseH;
}

/**
 * Classifies all 65x65 tile vertex materials via WebAssembly central-difference slopes,
 * matching `classifyMaterialAtSnowLine` bit-for-bit. Returns `false` if Wasm is unavailable.
 */
export function classifyTileMaterialsWasm(
  ctx: RingContext,
  heights: Float32Array,
  waterSurface: Float32Array,
  hasWater: boolean,
  baseTuVert: number,
  step: number,
  outMaterial: Uint8Array,
): boolean {
  if (
    !ctx ||
    typeof ctx !== 'object' ||
    !ctx.materialIds ||
    typeof ctx.materialIds !== 'object' ||
    !(heights instanceof Float32Array) ||
    heights.length < HEIGHT_COUNT ||
    (hasWater &&
      (!(waterSurface instanceof Float32Array) || waterSurface.length < MATERIAL_COUNT)) ||
    !(outMaterial instanceof Uint8Array) ||
    outMaterial.length < MATERIAL_COUNT ||
    !Number.isFinite(step) ||
    step <= 0 ||
    !Number.isFinite(baseTuVert) ||
    !Number.isFinite(ctx.invHalfWidthM) ||
    ctx.invHalfWidthM <= 0 ||
    !Number.isFinite(ctx.waterLevelM) ||
    !Number.isFinite(ctx.foundationBandM)
  ) {
    return false;
  }
  const rt = getRuntime();
  if (rt === null) return false;

  const invHalfW = ctx.invHalfWidthM;
  const rowSnowLine = rt.rowSnowLine;
  for (let vy = 0; vy < TILE_MATERIAL_SAMPLES; vy++) {
    const u = (baseTuVert + vy) * step;
    rowSnowLine[vy] = snowLineForUAbs(Math.abs(u * invHalfW));
  }

  rt.matHeights.set(heights.length === HEIGHT_COUNT ? heights : heights.subarray(0, HEIGHT_COUNT));
  if (hasWater) {
    rt.matWaterSurf.set(
      waterSurface.length === MATERIAL_COUNT
        ? waterSurface
        : waterSurface.subarray(0, MATERIAL_COUNT),
    );
  }

  const ids = ctx.materialIds;
  try {
    rt.exports.classifyTileMaterials(
      0.5 / step,
      ctx.waterLevelM,
      ctx.foundationBandM,
      hasWater ? 1 : 0,
      ids.water,
      ids.sand,
      ids.grass,
      ids.rock,
      ids.snow,
      ids.foundation,
    );
  } catch {
    return false;
  }
  outMaterial.set(rt.matOut);
  return true;
}

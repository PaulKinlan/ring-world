// Runtime instantiation, shared static memory views, and LUT helpers for
// `packages/worldgen/src/telescope/wasm/` (#5268, #6129).
import { dcos, dsin } from '@arcward/detmath';
import { LOCAL_GAIN, type RingContext, TERRAIN_OCTAVES } from '../../context/ring-context.ts';
import { createWasmIdleController } from '../../context/wasm-idle.ts';
import { resolveTerrainVersion } from '../../terrain/v2.ts';
import { TELESCOPE_BASE_KERNEL_WASM_B64, TELESCOPE_COMPOSE_KERNEL_WASM_B64 } from './bytes.ts';

export const TWO_PI = 2 * Math.PI;
export const INV_TWO_PI = 1 / TWO_PI;
export const INV_TILE_BASE = 1 / 64; // 2^-6, exact
export const INV_LOCAL_TILES = 1 / 64; // 2^-6, exact
export const INV_LOCAL_CELL0 = 1 / 4096; // 2^-12, exact

const BUILDER_OCTAVE_COUNT = 3;
const BUILDER_GAIN = 0.5;
const MAX_PROVINCE_STYLES = 64;
const MAX_MATERIALS = 16;
export const MAX_COLS = 258;
export const MAX_BASE_STRIP_ROWS = 32;
export const MAX_TERR_ITEMS = 32768;
export const NODE_STEP = 16;
export const MAX_COMPOSE_N = 256;
const MAX_COMPOSE_NODES = MAX_COMPOSE_N / NODE_STEP + 1; // 17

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
export const LOCAL_OCTAVE_NORM = (() => {
  let norm = 0;
  let amp = 1;
  for (let i = 0; i < TERRAIN_OCTAVES; i++) {
    norm += amp;
    amp *= LOCAL_GAIN;
  }
  return norm;
})();

const B64_LUT = (() => {
  const lut = new Uint8Array(128).fill(255);
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < chars.length; i++) lut[chars.charCodeAt(i)] = i;
  return lut;
})();

function decodeBase64(b64: string): Uint8Array<ArrayBuffer> {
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

interface BaseKernelExports {
  readonly mem: WebAssembly.Memory;
  evalBaseStrip(
    cols: number,
    rows: number,
    builderPeriodS: number,
    builderSeaOffset: number,
    provincePeriodS: number,
    provinceSeed: number,
    styleCount: number,
    localPeriodS: number,
    octaveEnd: number,
    localNorm: number,
  ): number;
  finishTerracedRest(
    cols: number,
    rows: number,
    localPeriodS: number,
    octaveEnd: number,
    localNorm: number,
  ): void;
}

interface ComposeKernelExports {
  readonly mem: WebAssembly.Memory;
  composeStrip(
    N: number,
    rows: number,
    nodes: number,
    materialCount: number,
    stride: number,
    invTwoStep: number,
    waterLevelM: number,
    foundationBandM: number,
    useRawMat: number,
    useInWater: number,
    useF32MinMax: number,
    cloudTopBot: number,
    idWater: number,
    idSand: number,
    idGrass: number,
    idRock: number,
    idSnow: number,
    idFoundation: number,
  ): void;
  fillCloudStrip(N: number, rows: number, nodes: number): void;
}

interface TelescopeWasmRuntime {
  readonly baseExports: BaseKernelExports;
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
  readonly outBaseH: Float64Array;
  readonly terrIdx: Int32Array;
  readonly terrStep: Float64Array;
  readonly terrW: Float64Array;
  lastBaseCtx: RingContext | null;

  readonly composeExports: ComposeKernelExports;
  readonly matBaseRgb: Float64Array;
  readonly rowSnowLine: Float64Array;
  readonly rowOnRing: Uint8Array;
  readonly outMinMax: Float64Array;
  readonly nodeWet: Float64Array;
  readonly nodeCloud: Float64Array;
  readonly nodeOffsets: Float64Array;
  readonly inBorderH: Float64Array;
  readonly inWater: Uint8Array;
  readonly inRawMat: Uint8Array;
  readonly outHeights: Float32Array;
  readonly outAlbedo: Uint8Array;
  readonly outCover: Uint8Array;
  readonly outWater: Uint8Array;
  readonly outCloud: Uint8Array;
  readonly subBaseH32_258: Float64Array;
  readonly subBaseH32_130: Float64Array;
  readonly subH4096: Float32Array;
  readonly subC4096: Uint8Array;
  readonly subW4096: Uint8Array;
  readonly subCl4096: Uint8Array;
  readonly subA4096: Uint8Array;
  readonly subH2048: Float32Array;
  readonly subC2048: Uint8Array;
  readonly subW2048: Uint8Array;
  readonly subCl2048: Uint8Array;
  readonly subA2048: Uint8Array;
  lastComposeCtx: RingContext | null;
}

let cachedBaseBytes: Uint8Array<ArrayBuffer> | null = null;
let cachedComposeBytes: Uint8Array<ArrayBuffer> | null = null;
let cachedBaseMod: WebAssembly.Module | null = null;
let cachedComposeMod: WebAssembly.Module | null = null;
let cachedRuntime: TelescopeWasmRuntime | null | undefined;
let wasmUnavailable = false;
let forceTsFallback = false;
const idleController = createWasmIdleController(() => {
  if (cachedRuntime) cachedRuntime = undefined;
});

/** Releases the 19-page telescope WASM instances while keeping compiled Modules cached. */
export function disposeTelescopeWasmInstances(): void {
  idleController.dispose();
}

/** Returns the raw compiled `telescope-base-kernel.wasm` bytes (`<= 4,096 B`, 0 imports). */
export function getTelescopeBaseKernelWasmBytes(): Uint8Array<ArrayBuffer> {
  if (cachedBaseBytes === null) cachedBaseBytes = decodeBase64(TELESCOPE_BASE_KERNEL_WASM_B64);
  return cachedBaseBytes;
}

/** Returns the raw compiled `telescope-compose-kernel.wasm` bytes (`<= 4,096 B`, 0 imports). */
export function getTelescopeComposeKernelWasmBytes(): Uint8Array<ArrayBuffer> {
  if (cachedComposeBytes === null) {
    cachedComposeBytes = decodeBase64(TELESCOPE_COMPOSE_KERNEL_WASM_B64);
  }
  return cachedComposeBytes;
}

/** Test-only toggle forcing pure-TS paths (disabling telescope WASM kernels). */
export function setForceTelescopeWasmFallback(force: boolean): void {
  forceTsFallback = force;
}

/** Returns true when synchronous telescope WASM kernels are compiled and active. */
export function isTelescopeWasmAvailable(): boolean {
  return getRuntime() !== null;
}

export function getRuntime(): TelescopeWasmRuntime | null {
  if (forceTsFallback || wasmUnavailable) return null;
  if (cachedRuntime !== undefined) {
    if (cachedRuntime !== null) idleController.touch();
    return cachedRuntime;
  }
  if (typeof WebAssembly !== 'object' || typeof WebAssembly.Module !== 'function') {
    wasmUnavailable = true;
    cachedRuntime = null;
    return null;
  }
  try {
    if (cachedBaseMod === null) {
      cachedBaseMod = new WebAssembly.Module(getTelescopeBaseKernelWasmBytes());
    }
    if (cachedComposeMod === null) {
      cachedComposeMod = new WebAssembly.Module(getTelescopeComposeKernelWasmBytes());
    }
    const baseInst = new WebAssembly.Instance(cachedBaseMod, {});
    const composeInst = new WebAssembly.Instance(cachedComposeMod, {});
    const baseExports = baseInst.exports as unknown as BaseKernelExports;
    const composeExports = composeInst.exports as unknown as ComposeKernelExports;
    const bb = baseExports.mem.buffer;
    const cb = composeExports.mem.buffer;

    cachedRuntime = {
      baseExports,
      octH0Builder: new Int32Array(bb, 4096, 4),
      octH0Fbm: new Int32Array(bb, 4112, 16),
      octH0Ridged: new Int32Array(bb, 4176, 16),
      provCdf: new Float64Array(bb, 4240, MAX_PROVINCE_STYLES),
      styleAmp: new Float64Array(bb, 4752, MAX_PROVINCE_STYLES),
      styleRidge: new Float64Array(bb, 5264, MAX_PROVINCE_STYLES),
      styleTerrace: new Float64Array(bb, 5776, MAX_PROVINCE_STYLES),
      colSNorm: new Float64Array(bb, 6400, MAX_COLS),
      colXB: new Float64Array(bb, 8480, MAX_COLS),
      colXL: new Float64Array(bb, 10560, MAX_COLS),
      rowUNorm: new Float64Array(bb, 12640, MAX_BASE_STRIP_ROWS),
      rowYB: new Float64Array(bb, 12896, MAX_BASE_STRIP_ROWS),
      rowBands: new Float64Array(bb, 13152, MAX_BASE_STRIP_ROWS),
      rowRimScale: new Float64Array(bb, 13408, MAX_BASE_STRIP_ROWS),
      rowYL: new Float64Array(bb, 13664, MAX_BASE_STRIP_ROWS),
      outBaseH: new Float64Array(bb, 24672, 8320),
      terrIdx: new Int32Array(bb, 432352, MAX_TERR_ITEMS),
      terrStep: new Float64Array(bb, 563424, MAX_TERR_ITEMS),
      terrW: new Float64Array(bb, 825568, MAX_TERR_ITEMS),
      lastBaseCtx: null,

      composeExports,
      matBaseRgb: new Float64Array(cb, 0, MAX_MATERIALS * 3),
      rowSnowLine: new Float64Array(cb, 384, NODE_STEP),
      rowOnRing: new Uint8Array(cb, 512, NODE_STEP),
      outMinMax: new Float64Array(cb, 528, 2),
      nodeWet: new Float64Array(cb, 544, MAX_COMPOSE_NODES * 2),
      nodeCloud: new Float64Array(cb, 816, MAX_COMPOSE_NODES * 2),
      nodeOffsets: new Float64Array(cb, 1088, MAX_COMPOSE_NODES * 2 * MAX_MATERIALS * 3),
      inBorderH: new Float64Array(cb, 16384, (NODE_STEP + 2) * MAX_COLS),
      inWater: new Uint8Array(cb, 53760, NODE_STEP * MAX_COMPOSE_N),
      inRawMat: new Uint8Array(cb, 57856, NODE_STEP * MAX_COMPOSE_N),
      outHeights: new Float32Array(cb, 65536, NODE_STEP * MAX_COMPOSE_N),
      outAlbedo: new Uint8Array(cb, 81920, NODE_STEP * MAX_COMPOSE_N * 4),
      outCover: new Uint8Array(cb, 98304, NODE_STEP * MAX_COMPOSE_N),
      outWater: new Uint8Array(cb, 102400, NODE_STEP * MAX_COMPOSE_N),
      outCloud: new Uint8Array(cb, 106496, NODE_STEP * MAX_COMPOSE_N),
      subBaseH32_258: new Float64Array(bb, 24672, MAX_BASE_STRIP_ROWS * 258),
      subBaseH32_130: new Float64Array(bb, 24672, MAX_BASE_STRIP_ROWS * 130),
      subH4096: new Float32Array(cb, 65536, NODE_STEP * 256),
      subC4096: new Uint8Array(cb, 98304, NODE_STEP * 256),
      subW4096: new Uint8Array(cb, 102400, NODE_STEP * 256),
      subCl4096: new Uint8Array(cb, 106496, NODE_STEP * 256),
      subA4096: new Uint8Array(cb, 81920, NODE_STEP * 256 * 4),
      subH2048: new Float32Array(cb, 65536, NODE_STEP * 128),
      subC2048: new Uint8Array(cb, 98304, NODE_STEP * 128),
      subW2048: new Uint8Array(cb, 102400, NODE_STEP * 128),
      subCl2048: new Uint8Array(cb, 106496, NODE_STEP * 128),
      subA2048: new Uint8Array(cb, 81920, NODE_STEP * 128 * 4),
      lastComposeCtx: null,
    };
    initGradientTable(bb);
    idleController.touch();
    return cachedRuntime;
  } catch {
    wasmUnavailable = true;
    cachedRuntime = null;
    return null;
  }
}

function initGradientTable(bb: ArrayBuffer): void {
  const gx = new Float64Array(bb, 0, 256);
  const gy = new Float64Array(bb, 2048, 256);
  const gradLen = Math.SQRT2;
  for (let i = 0; i < 256; i++) {
    const a = (i * TWO_PI) / 256;
    gx[i] = dcos(a) * gradLen;
    gy[i] = dsin(a) * gradLen;
  }
}

export function ensureBaseTables(rt: TelescopeWasmRuntime, ctx: RingContext): boolean {
  if (resolveTerrainVersion(ctx) === 2) return false;
  if (rt.lastBaseCtx === ctx) return true;
  if (
    !ctx ||
    typeof ctx !== 'object' ||
    !Array.isArray(ctx.provinceStyles) ||
    !ctx.provinceCdf ||
    !ctx.builderOctaves ||
    !ctx.localOctaves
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
    ctx.builderOctaves.lacunarity !== 2 ||
    ctx.builderOctaves.gain !== BUILDER_GAIN ||
    ctx.builderOctaves.firstPeriodY !== 0 ||
    ctx.localOctaves.octaves !== TERRAIN_OCTAVES ||
    ctx.localOctaves.lacunarity !== 2 ||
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
  rt.lastBaseCtx = null;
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
  rt.lastBaseCtx = ctx;
  return true;
}

export function ensureComposeTables(rt: TelescopeWasmRuntime, ctx: RingContext): boolean {
  if (rt.lastComposeCtx === ctx) return true;
  if (
    !ctx ||
    typeof ctx !== 'object' ||
    !ctx.materialIds ||
    !Array.isArray(ctx.materialsById) ||
    ctx.maxMaterialId < 0 ||
    ctx.maxMaterialId >= MAX_MATERIALS ||
    !Number.isFinite(ctx.invHalfWidthM) ||
    ctx.invHalfWidthM <= 0 ||
    !Number.isFinite(ctx.waterLevelM) ||
    !Number.isFinite(ctx.foundationBandM)
  ) {
    return false;
  }
  rt.lastComposeCtx = null;
  const materialCount = ctx.maxMaterialId + 1;
  const byId = ctx.materialsById;
  for (let m = 0; m < materialCount; m++) {
    const rgb = byId[m]?.baseColorRGB;
    const base = m * 3;
    rt.matBaseRgb[base] = rgb?.[0] ?? 0.5;
    rt.matBaseRgb[base + 1] = rgb?.[1] ?? 0.5;
    rt.matBaseRgb[base + 2] = rgb?.[2] ?? 0.5;
  }
  rt.lastComposeCtx = ctx;
  return true;
}

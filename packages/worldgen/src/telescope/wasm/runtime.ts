// Synchronous zero-import WebAssembly runtime for `@arcward/worldgen` `telescopeView` and
// `telescopePatch` (issue #5268; decision 2026-12-09-wat-wasm-for-hot-algorithms).
//
// Two zero-import <= 4,096 B WAT/WASM kernels with static L1/L2-resident linear memory:
//   1. `telescope-base-kernel.wasm` (<= 4,096 B, 17 pages = 1,088 KiB): strip-batched uncarved
//      `ring-v1` base heightfield (`MAX_COLS = 258`, `MAX_ROWS = 32`), matching
//      `evalBaseHeightNormalisedTs` to 0 ULP across all octaves `0..12`, ridged provinces,
//      terraced provinces (exact `@arcward/detmath` `dsin` on active terraced cells), rims,
//      and `s = 0` wrap seams.
//   2. `telescope-compose-kernel.wasm` (1,858 B, 2 pages = 128 KiB): strip-batched (`16` rows
//      x `N <= 256` cols) finite-difference slope + `classifyMaterialAtSnowLine`, cover classes,
//      3-channel bilinear province RGB offset blending -> RGBA8 albedo, cloud pack, and min/max
//      reduction for both `telescopeView` and `telescopePatch`.
import { dcos, dsin, dsinBatch } from '@arcward/detmath';
import {
  evalBuilderRowTerms,
  LOCAL_GAIN,
  type RingContext,
  TERRACE_STRENGTH,
  TERRAIN_OCTAVES,
} from '../../context/ring-context.ts';
import { evalRimScale, snowLineForUAbs } from '../../terrain/layers.ts';
import { TELESCOPE_BASE_KERNEL_WASM_B64, TELESCOPE_COMPOSE_KERNEL_WASM_B64 } from './bytes.ts';

const TWO_PI = 2 * Math.PI;
const INV_TWO_PI = 1 / TWO_PI;
const INV_TILE_BASE = 1 / 64; // 2^-6, exact
const INV_LOCAL_TILES = 1 / 64; // 2^-6, exact
const INV_LOCAL_CELL0 = 1 / 4096; // 2^-12, exact

const BUILDER_OCTAVE_COUNT = 3;
const BUILDER_GAIN = 0.5;
const MAX_PROVINCE_STYLES = 64;
const MAX_MATERIALS = 16;
const MAX_COLS = 258;
const MAX_BASE_STRIP_ROWS = 32;
const MAX_TERR_ITEMS = 32768;
const NODE_STEP = 16;
const MAX_COMPOSE_N = 256;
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
const LOCAL_OCTAVE_NORM = (() => {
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

const rowBuilderScratch = { yB: 0, bands: 0 };
const terrSinArgs = new Float64Array(MAX_TERR_ITEMS);
const terrSinOut = new Float64Array(MAX_TERR_ITEMS);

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

function getRuntime(): TelescopeWasmRuntime | null {
  if (forceTsFallback || wasmUnavailable) return null;
  if (cachedRuntime !== undefined) return cachedRuntime;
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

function ensureBaseTables(rt: TelescopeWasmRuntime, ctx: RingContext): boolean {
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

function ensureComposeTables(rt: TelescopeWasmRuntime, ctx: RingContext): boolean {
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

/**
 * Batch-evaluates uncarved `ring-v1` base heights on a `(W x W)` rectilinear grid (`W <= 258`)
 * into `outBorder` with exact 0-ULP IEEE-754 parity vs `evalBaseHeightNormalisedTs`.
 * Rows with `rowValid[r] === 0` are zeroed. Returns `false` if WASM is disabled/unavailable
 * or parameters exceed kernel limits so callers can fall back to pure TypeScript.
 */
export function fillTelescopeBaseHeightsWasm(
  ctx: RingContext,
  W: number,
  colTs0: Float64Array,
  colS: Float64Array,
  rowU: Float64Array,
  rowValid: Uint8Array,
  octaveEnd: number,
  outBorder: Float64Array,
): boolean {
  if (
    W <= 0 ||
    W > MAX_COLS ||
    !Number.isInteger(octaveEnd) ||
    octaveEnd < 0 ||
    octaveEnd > TERRAIN_OCTAVES ||
    colTs0.length < W ||
    colS.length < W ||
    rowU.length < W ||
    rowValid.length < W ||
    outBorder.length < W * W
  ) {
    return false;
  }
  const rt = getRuntime();
  if (rt === null || !ensureBaseTables(rt, ctx)) return false;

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
  for (let col = 0; col < W; col++) {
    const cTs = colTs0[col] as number;
    const cS = colS[col] as number;
    if (!Number.isFinite(cTs) || cTs < 0 || !Number.isFinite(cS) || cS < 0) return false;
    const tilePosS = cTs + cS * INV_TILE_BASE;
    let sNorm = tilePosS * invTilesAround0;
    if (!Number.isFinite(sNorm)) return false;
    if (sNorm >= 1) sNorm = 0;
    colSNorm[col] = sNorm;
    colXB[col] = sNorm * builderPeriodS;
    let xL = tilePosS * INV_LOCAL_TILES;
    if (xL >= localPeriodS) xL = 0;
    colXL[col] = xL;
  }

  const rowUNorm = rt.rowUNorm;
  const rowYB = rt.rowYB;
  const rowBands = rt.rowBands;
  const rowRimScale = rt.rowRimScale;
  const rowYL = rt.rowYL;
  const outBaseH = rt.outBaseH;
  const terrIdx = rt.terrIdx;
  const terrStep = rt.terrStep;
  const terrW = rt.terrW;
  const styleCount = ctx.provinceStyles.length;

  for (let r0 = 0; r0 < W; r0 += MAX_BASE_STRIP_ROWS) {
    const stripRows = Math.min(MAX_BASE_STRIP_ROWS, W - r0);
    let anyValid = false;
    let allRowsValid = true;
    for (let j = 0; j < stripRows; j++) {
      if ((rowValid[r0 + j] as number) !== 0) {
        anyValid = true;
        const u = rowU[r0 + j] as number;
        if (!Number.isFinite(u)) return false;
        const uNorm = u * invHalfW;
        rowUNorm[j] = uNorm;
        evalBuilderRowTerms(
          builderSkew,
          builderBandPhase,
          builderBandAmp,
          uNorm,
          rowBuilderScratch,
        );
        rowYB[j] = rowBuilderScratch.yB;
        rowBands[j] = rowBuilderScratch.bands;
        rowRimScale[j] = evalRimScale(uNorm < 0 ? -uNorm : uNorm);
        rowYL[j] = u * INV_LOCAL_CELL0;
      } else {
        allRowsValid = false;
        rowUNorm[j] = 0;
        evalBuilderRowTerms(builderSkew, builderBandPhase, builderBandAmp, 0, rowBuilderScratch);
        rowYB[j] = rowBuilderScratch.yB;
        rowBands[j] = rowBuilderScratch.bands;
        rowRimScale[j] = 0;
        rowYL[j] = 0;
      }
    }

    if (!anyValid) {
      outBorder.fill(0, r0 * W, (r0 + stripRows) * W);
      continue;
    }

    let terrCount = 0;
    try {
      terrCount = rt.baseExports.evalBaseStrip(
        W,
        stripRows,
        builderPeriodS,
        ctx.builderSeaOffset,
        ctx.provincePeriodS,
        ctx.provinceSeed | 0,
        styleCount,
        localPeriodS,
        octaveEnd,
        LOCAL_OCTAVE_NORM,
      );
    } catch {
      rt.lastBaseCtx = null;
      return false;
    }

    if (terrCount < 0) return false;

    if (terrCount > 0) {
      // Exact bit-for-bit accumulation order of terrain/layers.ts: batch `dsin` across the
      // strip via `dsinBatch` (avoiding thousands of scalar JS<->WASM crossings), sum
      // terraceDelta per pixel, then finish remaining local octaves `1..octaveEnd`.
      if (terrCount >= 8) {
        for (let t = 0; t < terrCount; t++) {
          const baseH = outBaseH[terrIdx[t] as number] as number;
          terrSinArgs[t] = (TWO_PI * baseH) / (terrStep[t] as number);
        }
        const sinArgsView = terrSinArgs.subarray(0, terrCount);
        const sinOutView = terrSinOut.subarray(0, terrCount);
        dsinBatch(sinArgsView, sinOutView);
        let t = 0;
        while (t < terrCount) {
          const idx = terrIdx[t] as number;
          const baseH = outBaseH[idx] as number;
          let delta = 0;
          do {
            const step = terrStep[t] as number;
            const w = terrW[t] as number;
            delta += w * (-TERRACE_STRENGTH * (step * INV_TWO_PI) * (sinOutView[t] as number));
            t++;
          } while (t < terrCount && (terrIdx[t] as number) === idx);
          outBaseH[idx] = baseH + delta;
        }
      } else {
        let t = 0;
        while (t < terrCount) {
          const idx = terrIdx[t] as number;
          const baseH = outBaseH[idx] as number;
          let delta = 0;
          do {
            const step = terrStep[t] as number;
            const w = terrW[t] as number;
            delta += w * (-TERRACE_STRENGTH * (step * INV_TWO_PI) * dsin((TWO_PI * baseH) / step));
            t++;
          } while (t < terrCount && (terrIdx[t] as number) === idx);
          outBaseH[idx] = baseH + delta;
        }
      }
      if (octaveEnd > 1) {
        try {
          rt.baseExports.finishTerracedRest(
            W,
            stripRows,
            localPeriodS,
            octaveEnd,
            LOCAL_OCTAVE_NORM,
          );
        } catch {
          rt.lastBaseCtx = null;
          return false;
        }
      }
    }

    if (allRowsValid) {
      const len = stripRows * W;
      const src =
        len === 8256
          ? rt.subBaseH32_258
          : len === 4160
            ? rt.subBaseH32_130
            : outBaseH.subarray(0, len);
      outBorder.set(src, r0 * W);
    } else {
      for (let j = 0; j < stripRows; j++) {
        const dstOff = (r0 + j) * W;
        if ((rowValid[r0 + j] as number) !== 0) {
          const srcOff = j * W;
          outBorder.set(outBaseH.subarray(srcOff, srcOff + W), dstOff);
        } else {
          outBorder.fill(0, dstOff, dstOff + W);
        }
      }
    }
  }

  return true;
}

export interface ComposeTelescopeInput {
  readonly ctx: RingContext;
  readonly N: number;
  readonly u0: number;
  readonly stepM: number;
  readonly borderH: Float64Array | null;
  readonly flatHeights: Float32Array | null;
  readonly borderWater: Uint8Array | null;
  readonly flatWater: Uint8Array | null;
  readonly rawMaterial: Uint8Array | null;
  readonly nodeWetness: Float64Array;
  readonly nodeCloud: Float64Array;
  readonly nodeOffsets: Float64Array;
  readonly useF32MinMax: boolean;
  readonly cloudTopBot: boolean;
  readonly outHeights: Float32Array;
  readonly outCover: Uint8Array;
  readonly outWater: Uint8Array;
  readonly outCloud: Uint8Array | null;
  readonly outAlbedo: Uint8Array;
}

export interface ComposeTelescopeMinMax {
  readonly minHeightM: number;
  readonly maxHeightM: number;
}

/**
 * Strip-batched WebAssembly pixel composition for both `telescopeView` and `telescopePatch`
 * with exact 0-ULP IEEE-754 parity vs pure TypeScript. Returns `null` when WASM is unavailable
 * or inputs fall outside static kernel bounds.
 */
export function composeTelescopeWasm(input: ComposeTelescopeInput): ComposeTelescopeMinMax | null {
  const {
    ctx,
    N,
    u0,
    stepM,
    borderH,
    flatHeights,
    borderWater,
    flatWater,
    rawMaterial,
    nodeWetness,
    nodeCloud,
    nodeOffsets,
    useF32MinMax,
    cloudTopBot,
    outHeights,
    outCover,
    outWater,
    outCloud,
    outAlbedo,
  } = input;

  if (
    N <= 0 ||
    N > MAX_COMPOSE_N ||
    N % NODE_STEP !== 0 ||
    !Number.isFinite(stepM) ||
    stepM <= 0 ||
    !Number.isFinite(u0) ||
    (borderH === null && (flatHeights === null || rawMaterial === null))
  ) {
    return null;
  }

  const rt = getRuntime();
  if (rt === null || !ensureComposeTables(rt, ctx)) return null;

  const W = N + 2;
  const nodes = N / NODE_STEP + 1;
  const materialCount = ctx.maxMaterialId + 1;
  const stride = materialCount * 3;
  const ids = ctx.materialIds;
  const invHalfW = ctx.invHalfWidthM;
  const halfW = ctx.halfWidthM;
  const useRawMat = rawMaterial !== null ? 1 : 0;
  const useInWater = borderWater !== null || flatWater !== null ? 1 : 0;

  rt.outMinMax[0] = Number.POSITIVE_INFINITY;
  rt.outMinMax[1] = Number.NEGATIVE_INFINITY;

  for (let j0 = 0; j0 < N; j0 += NODE_STEP) {
    const stripRows = Math.min(NODE_STEP, N - j0);
    const nodeRow = (j0 / NODE_STEP) * nodes;
    const nodeBase = nodeRow;
    const twoNodeCount = Math.min(nodes * 2, nodeWetness.length - nodeBase);
    rt.nodeWet.set(nodeWetness.subarray(nodeBase, nodeBase + twoNodeCount));
    rt.nodeCloud.set(nodeCloud.subarray(nodeBase, nodeBase + twoNodeCount));
    const offBase = nodeBase * stride;
    rt.nodeOffsets.set(nodeOffsets.subarray(offBase, offBase + twoNodeCount * stride));

    for (let jr = 0; jr < stripRows; jr++) {
      const u = u0 + (j0 + jr) * stepM;
      const onRing = u <= halfW && u >= -halfW;
      rt.rowOnRing[jr] = onRing ? 1 : 0;
      rt.rowSnowLine[jr] = onRing ? snowLineForUAbs(Math.abs(u * invHalfW)) : 0;
    }

    if (borderH !== null) {
      // Copy `(stripRows + 2) * W` height rows into `inBorderH`.
      const borderStart = j0 * W;
      const borderLen = (stripRows + 2) * W;
      rt.inBorderH.set(borderH.subarray(borderStart, borderStart + borderLen));
    } else if (flatHeights !== null) {
      for (let jr = 0; jr < stripRows; jr++) {
        const srcRow = (j0 + jr) * N;
        const dstRow = (jr + 1) * W + 1;
        for (let i = 0; i < N; i++) {
          rt.inBorderH[dstRow + i] = flatHeights[srcRow + i] as number;
        }
      }
    }

    if (flatWater !== null) {
      const srcOff = j0 * N;
      rt.inWater.set(flatWater.subarray(srcOff, srcOff + stripRows * N));
    } else if (borderWater !== null) {
      for (let jr = 0; jr < stripRows; jr++) {
        const bwOff = (j0 + jr + 1) * W + 1;
        rt.inWater.set(borderWater.subarray(bwOff, bwOff + N), jr * N);
      }
    }

    if (rawMaterial !== null) {
      const rmOff = j0 * N;
      rt.inRawMat.set(rawMaterial.subarray(rmOff, rmOff + stripRows * N));
    }

    try {
      rt.composeExports.composeStrip(
        N,
        stripRows,
        nodes,
        materialCount,
        stride,
        0.5 / stepM,
        ctx.waterLevelM,
        ctx.foundationBandM,
        useRawMat,
        useInWater,
        useF32MinMax ? 1 : 0,
        cloudTopBot ? 1 : 0,
        ids.water,
        ids.sand,
        ids.grass,
        ids.rock,
        ids.snow,
        ids.foundation,
      );
    } catch {
      rt.lastComposeCtx = null;
      return null;
    }

    const pixCount = stripRows * N;
    const dstPix = j0 * N;
    if (pixCount === 4096) {
      outHeights.set(rt.subH4096, dstPix);
      outCover.set(rt.subC4096, dstPix);
      outWater.set(rt.subW4096, dstPix);
      if (outCloud !== null) outCloud.set(rt.subCl4096, dstPix);
      outAlbedo.set(rt.subA4096, dstPix * 4);
    } else if (pixCount === 2048) {
      outHeights.set(rt.subH2048, dstPix);
      outCover.set(rt.subC2048, dstPix);
      outWater.set(rt.subW2048, dstPix);
      if (outCloud !== null) outCloud.set(rt.subCl2048, dstPix);
      outAlbedo.set(rt.subA2048, dstPix * 4);
    } else {
      outHeights.set(rt.outHeights.subarray(0, pixCount), dstPix);
      outCover.set(rt.outCover.subarray(0, pixCount), dstPix);
      outWater.set(rt.outWater.subarray(0, pixCount), dstPix);
      if (outCloud !== null) outCloud.set(rt.outCloud.subarray(0, pixCount), dstPix);
      outAlbedo.set(rt.outAlbedo.subarray(0, pixCount * 4), dstPix * 4);
    }
  }

  const minH = rt.outMinMax[0] as number;
  const maxH = rt.outMinMax[1] as number;
  return {
    minHeightM: Number.isFinite(minH) ? minH : 0,
    maxHeightM: Number.isFinite(maxH) ? maxH : 0,
  };
}

/**
 * Strip-batched cloud layer update for cached `telescopePatch` (`patch.ts` `fillCloud` parity).
 * Returns `false` if WASM is disabled/unavailable.
 */
export function fillTelescopeCloudWasm(
  N: number,
  cover: Uint8Array,
  nodeCloud: Float64Array,
  outCloud: Uint8Array,
): boolean {
  if (N <= 0 || N > MAX_COMPOSE_N || N % NODE_STEP !== 0) return false;
  const rt = getRuntime();
  if (rt === null) return false;

  const nodes = N / NODE_STEP + 1;
  for (let j0 = 0; j0 < N; j0 += NODE_STEP) {
    const stripRows = Math.min(NODE_STEP, N - j0);
    const nodeBase = (j0 / NODE_STEP) * nodes;
    const twoNodeCount = Math.min(nodes * 2, nodeCloud.length - nodeBase);
    rt.nodeCloud.set(nodeCloud.subarray(nodeBase, nodeBase + twoNodeCount));
    for (let jr = 0; jr < stripRows; jr++) {
      rt.rowOnRing[jr] = (cover[(j0 + jr) * N] as number) !== 0 ? 1 : 0;
    }
    try {
      rt.composeExports.fillCloudStrip(N, stripRows, nodes);
    } catch {
      return false;
    }
    const pixCount = stripRows * N;
    outCloud.set(
      pixCount === 2048
        ? rt.subCl2048
        : pixCount === 4096
          ? rt.subCl4096
          : rt.outCloud.subarray(0, pixCount),
      j0 * N,
    );
  }
  return true;
}
